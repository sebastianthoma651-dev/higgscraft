//! First-run helpers: install ComfyUI (git clone + venv + PyTorch + requirements) and
//! install pinned custom node repositories.
use crate::env::CREATE_NO_WINDOW;
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tauri::Emitter;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

fn emit(state: &AppState, event: &str, payload: serde_json::Value) {
    if let Some(app) = state.app.lock().unwrap().as_ref() {
        let _ = app.emit(event, payload);
    }
}

fn run_logged(state: &AppState, step: &str, program: &str, args: &[&str], cwd: Option<&Path>) -> Result<(), String> {
    emit(state, "install-log", serde_json::json!({"line": format!("$ {} {}", program, args.join(" ")), "step": step}));
    crate::comfy::append_log(state, &format!("[{step}] $ {program} {}", args.join(" ")));
    let mut cmd = Command::new(program);
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    if let Some(d) = cwd {
        cmd.current_dir(d);
    }
    cmd.creation_flags(CREATE_NO_WINDOW);
    let mut child = cmd.spawn().map_err(|e| {
        let msg = format!("{} konnte nicht gestartet werden: {}", program, e);
        emit(state, "install-log", serde_json::json!({"line": msg, "step": step}));
        msg
    })?;
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let app = state.app.lock().unwrap().clone();
    let step_owned = step.to_string();
    let t1 = std::thread::spawn(move || {
        use std::io::{BufRead, BufReader};
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(a) = &app {
                let _ = a.emit("install-log", serde_json::json!({"line": line, "step": step_owned}));
            }
        }
    });
    let app2 = state.app.lock().unwrap().clone();
    let step2 = step.to_string();
    let log_path = state.install_log.clone();
    let t2 = std::thread::spawn(move || {
        use std::io::{BufRead, BufReader, Write};
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            if let Some(a) = &app2 {
                let _ = a.emit("install-log", serde_json::json!({"line": line, "step": step2}));
            }
            if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&log_path) {
                let _ = writeln!(f, "{}", line);
            }
        }
    });
    let status = child.wait().map_err(|e| e.to_string())?;
    let _ = t1.join();
    let _ = t2.join();
    if status.success() {
        Ok(())
    } else {
        Err(format!("Schritt „{}“ fehlgeschlagen (Exit-Code {}). Siehe Protokoll.", step, status.code().unwrap_or(-1)))
    }
}

fn python_cmd(info: &Option<String>) -> Vec<String> {
    match info.as_deref() {
        Some("py") => vec!["py".into(), "-3".into()],
        Some(p) => vec![p.to_string()],
        None => vec!["python".into()],
    }
}

/// Installs ComfyUI into `dir` in a background blocking thread. Emits "install-log" and "install-done".
pub fn start_install(app: tauri::AppHandle, state: Arc<AppState>, dir: String, python: Option<String>) {
    if state.install_running.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        let result = (|| -> Result<(), String> {
            let target = PathBuf::from(&dir);
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent).map_err(|e| format!("Ordner nicht anlegbar: {}", e))?;
            }
            emit(&state, "install-log", serde_json::json!({"line": format!("Installiere ComfyUI nach {}", dir), "step": "Start"}));
            if !target.join("main.py").is_file() {
                if target.exists() && std::fs::read_dir(&target).map(|mut d| d.next().is_some()).unwrap_or(false) {
                    return Err(format!("Der Ordner {} existiert bereits und enthält kein ComfyUI. Bitte einen leeren oder neuen Ordner wählen.", dir));
                }
                std::fs::create_dir_all(&target).map_err(|e| format!("Ordner nicht anlegbar: {}", e))?;
                run_logged(&state, "ComfyUI herunterladen", "git", &["clone", "--depth", "1", "https://github.com/comfyanonymous/ComfyUI.git", &target.to_string_lossy()], None)?;
            } else {
                emit(&state, "install-log", serde_json::json!({"line": "ComfyUI-Quellcode bereits vorhanden – überspringe Klonen.", "step": "ComfyUI herunterladen"}));
            }
            // python venv
            let py = python_cmd(&python);
            let venv = target.join(".venv");
            let vpy = venv.join("Scripts").join("python.exe");
            if !vpy.is_file() {
                let mut args: Vec<String> = py[1..].to_vec();
                args.extend(["-m".into(), "venv".into(), venv.to_string_lossy().to_string()]);
                let argrefs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
                run_logged(&state, "Python-Umgebung anlegen", &py[0], &argrefs, Some(&target))?;
            } else {
                emit(&state, "install-log", serde_json::json!({"line": "Python-Umgebung bereits vorhanden.", "step": "Python-Umgebung anlegen"}));
            }
            let vpy_s = vpy.to_string_lossy().to_string();
            run_logged(&state, "pip aktualisieren", &vpy_s, &["-m", "pip", "install", "--upgrade", "pip"], Some(&target))?;
            // RTX 50 series (Blackwell) needs CUDA 12.8 wheels
            run_logged(&state, "PyTorch (CUDA 12.8) installieren", &vpy_s, &["-m", "pip", "install", "torch", "torchvision", "torchaudio", "--index-url", "https://download.pytorch.org/whl/cu128"], Some(&target))?;
            run_logged(&state, "ComfyUI-Abhängigkeiten installieren", &vpy_s, &["-m", "pip", "install", "-r", "requirements.txt"], Some(&target))?;
            // remember the installation
            {
                let mut s = state.settings.lock().unwrap();
                s.comfy_dir = Some(target.to_string_lossy().to_string());
                let own = target.join("models");
                let own_s = own.to_string_lossy().to_string();
                if !s.model_dirs.contains(&own_s) {
                    s.model_dirs.push(own_s);
                }
                s.save(&state.settings_path);
            }
            Ok(())
        })();
        state.install_running.store(false, Ordering::SeqCst);
        match &result {
            Ok(_) => {
                emit(&state, "install-log", serde_json::json!({"line": "ComfyUI wurde erfolgreich installiert.", "step": "Fertig"}));
                let _ = app.emit("install-done", serde_json::json!({"ok": true, "message": "ComfyUI installiert."}));
            }
            Err(e) => {
                emit(&state, "install-log", serde_json::json!({"line": format!("Fehler: {}", e), "step": "Fehler"}));
                let _ = app.emit("install-done", serde_json::json!({"ok": false, "message": e}));
            }
        }
    });
}

fn custom_nodes_dir(state: &AppState) -> Result<PathBuf, String> {
    let s = state.settings.lock().unwrap();
    let d = s.comfy_dir.clone().ok_or("Keine ComfyUI-Installation eingerichtet.")?;
    Ok(PathBuf::from(d).join("custom_nodes"))
}

pub fn is_node_installed(state: &AppState, name: &str) -> bool {
    match custom_nodes_dir(state) {
        Ok(dir) => dir.join(name).join("__init__.py").is_file(),
        Err(_) => false,
    }
}

/// Installs a pinned custom node repository (git clone or checkout of the pinned commit).
pub fn install_custom_node(state: &Arc<AppState>, node: &serde_json::Value) -> Result<String, String> {
    let name = node["name"].as_str().ok_or("Node-Name fehlt")?;
    let repo = node["repo"].as_str().ok_or("Repo-URL fehlt")?;
    let commit = node["commit"].as_str().unwrap_or("");
    let dir = custom_nodes_dir(state)?.join(name);
    if dir.join("__init__.py").is_file() {
        return Ok(format!("{} ist bereits installiert.", name));
    }
    let dir_s = dir.to_string_lossy().to_string();
    run_logged(state, &format!("{} installieren", name), "git", &["clone", repo, &dir_s], None)?;
    if !commit.is_empty() {
        run_logged(state, &format!("{} auf Commit {} festlegen", name, &commit[..commit.len().min(8)]), "git", &["-C", &dir_s, "checkout", commit], None)?;
    }
    // install python requirements if present
    let req = dir.join("requirements.txt");
    let py = crate::env::find_comfy_installs().into_iter().find(|f| Some(&f.dir) == state.settings.lock().unwrap().comfy_dir.as_ref()).and_then(|f| f.python);
    if req.is_file() {
        if let Some(py) = py {
            run_logged(state, &format!("{} Abhängigkeiten installieren", name), &py, &["-m", "pip", "install", "-r", &req.to_string_lossy()], None)?;
        }
    }
    Ok(format!("{} wurde installiert. ComfyUI muss neu gestartet werden, damit der Knoten verfügbar ist.", name))
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct PresetDef {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub category: String,
    pub preview: String,
    pub prompt_prefix: String,
    #[serde(default)]
    pub append_prompt: bool,
    #[serde(default)]
    pub negative: Option<String>,
    #[serde(default)]
    pub recipe_id: Option<String>,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub aspect: Option<String>,
    #[serde(default)]
    pub duration: Option<f64>,
    #[serde(default)]
    pub badge: Option<String>,
    #[serde(default)]
    pub hero_preview: Option<String>,
    #[serde(default)]
    pub scene: Option<String>,
    #[serde(default)]
    pub resolution: Option<String>,
    #[serde(default)]
    pub extra: Option<serde_json::Value>,
}

pub fn load_presets(state: &AppState) -> Vec<PresetDef> {
    let mut out: Vec<PresetDef> = Vec::new();
    let mut paths = vec![state.resources_dir.join("presets.json"), PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("presets.json")];
    for p in paths.drain(..) {
        if let Ok(text) = std::fs::read_to_string(&p) {
            if let Ok(list) = serde_json::from_str::<Vec<PresetDef>>(&text) {
                out = list;
                break;
            }
        }
    }
    // attach absolute preview clip paths
    out
}

#[allow(dead_code)]
pub fn _node_placeholder() {}
