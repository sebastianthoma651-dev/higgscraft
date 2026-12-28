use crate::env::CREATE_NO_WINDOW;
use crate::state::{AppState, ComfyStatus};
use serde_json::Value;
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::Duration;
use tauri::Emitter;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

pub fn emit_status(state: &AppState) {
    let st = state.comfy.status.lock().unwrap().clone();
    if let Some(app) = state.app.lock().unwrap().as_ref() {
        let _ = app.emit("comfy-status", st);
    }
}

pub fn set_status(state: &AppState, st: ComfyStatus) {
    *state.comfy.status.lock().unwrap() = st;
    emit_status(state);
}

fn write_extra_paths(state: &AppState) -> Option<PathBuf> {
    let dirs = state.model_dirs();
    if dirs.is_empty() {
        return None;
    }
    let mut yaml = String::new();
    for (i, d) in dirs.iter().enumerate() {
        let base = d.to_string_lossy().replace('\\', "/");
        yaml.push_str(&format!("higgscraft_{}:\n    base_path: {}\n    is_default: true\n", i, base));
        for f in crate::util::MODEL_FOLDERS {
            yaml.push_str(&format!("    {}: {}\n", f, f));
        }
    }
    let path = state.data_dir.join("extra_model_paths.yaml");
    let _ = std::fs::write(&path, yaml);
    Some(path)
}

pub async fn stats_ok(client: &reqwest::Client, port: u16) -> bool {
    client
        .get(format!("http://127.0.0.1:{}/api/system_stats", port))
        .timeout(Duration::from_secs(3))
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false)
}

/// Starts the managed ComfyUI process (or detects an external server on the port).
pub async fn start_engine(state: Arc<AppState>) -> Result<ComfyStatus, String> {
    let port = state.port();
    {
        let st = state.comfy.status.lock().unwrap().clone();
        if st.state == "running" || st.state == "external" || st.state == "starting" {
            if stats_ok(&state.client, port).await {
                return Ok(st);
            }
        }
    }
    if stats_ok(&state.client, port).await {
        set_status(&state, ComfyStatus { state: "external".into(), message: "Verbundene ComfyUI-Instanz läuft bereits.".into(), managed: false, port });
        return Ok(state.comfy.status.lock().unwrap().clone());
    }
    let (comfy_dir, python) = {
        let s = state.settings.lock().unwrap();
        (s.comfy_dir.clone(), crate::env::find_comfy_installs().into_iter().find(|f| Some(&f.dir) == s.comfy_dir.as_ref()).and_then(|f| f.python))
    };
    let comfy_dir = match comfy_dir {
        Some(d) if PathBuf::from(&d).join("main.py").is_file() => d,
        _ => {
            set_status(&state, ComfyStatus { state: "stopped".into(), message: "Keine ComfyUI-Installation eingerichtet.".into(), managed: false, port });
            return Err("Keine ComfyUI-Installation eingerichtet.".into());
        }
    };
    let python = python.ok_or_else(|| "Keine Python-Umgebung (.venv) in der ComfyUI-Installation gefunden.".to_string())?;
    set_status(&state, ComfyStatus { state: "starting".into(), message: "ComfyUI startet …".into(), managed: true, port });

    let log = OpenOptions::new().create(true).append(true).open(&state.engine_log).map_err(|e| e.to_string())?;
    let log2 = log.try_clone().map_err(|e| e.to_string())?;
    let mut cmd = Command::new(&python);
    cmd.current_dir(&comfy_dir)
        .arg("main.py")
        .arg("--listen")
        .arg("127.0.0.1")
        .arg("--port")
        .arg(port.to_string())
        .arg("--disable-auto-launch")
        .stdin(Stdio::null())
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(log2));
    if let Some(yaml) = write_extra_paths(&state) {
        cmd.arg("--extra-model-paths-config").arg(yaml);
    }
    cmd.creation_flags(CREATE_NO_WINDOW);
    state.push_log(format!("Starte ComfyUI: {} {}", python, comfy_dir));
    let child = cmd.spawn().map_err(|e| {
        set_status(&state, ComfyStatus { state: "error".into(), message: format!("ComfyUI konnte nicht gestartet werden: {}", e), managed: false, port });
        e.to_string()
    })?;
    *state.comfy.child.lock().unwrap() = Some(child);

    // wait until the API answers (model list load can take a while)
    for i in 0..240 {
        tokio::time::sleep(Duration::from_millis(1000)).await;
        // has the process exited?
        if let Some(child) = state.comfy.child.lock().unwrap().as_mut() {
            if let Ok(Some(code)) = child.try_wait() {
                let msg = format!("ComfyUI wurde beendet (Code {}). Siehe Protokoll.", code);
                set_status(&state, ComfyStatus { state: "error".into(), message: msg.clone(), managed: false, port });
                return Err(msg);
            }
        }
        if stats_ok(&state.client, port).await {
            set_status(&state, ComfyStatus { state: "running".into(), message: "ComfyUI läuft.".into(), managed: true, port });
            return Ok(state.comfy.status.lock().unwrap().clone());
        }
        if i % 5 == 4 {
            set_status(&state, ComfyStatus { state: "starting".into(), message: format!("ComfyUI startet … ({} s)", i + 1), managed: true, port });
        }
    }
    let msg = "ComfyUI ist nach 4 Minuten nicht bereit geworden.".to_string();
    set_status(&state, ComfyStatus { state: "error".into(), message: msg.clone(), managed: true, port });
    Err(msg)
}

pub fn stop_engine(state: &AppState) -> Result<(), String> {
    let mut guard = state.comfy.child.lock().unwrap();
    if let Some(mut child) = guard.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    let port = state.port();
    set_status(state, ComfyStatus { state: "stopped".into(), message: "ComfyUI gestoppt.".into(), managed: false, port });
    Ok(())
}

/// Quick synchronous check whether the managed child is alive or an external server answers.
pub async fn refresh_status(state: Arc<AppState>) -> ComfyStatus {
    let port = state.port();
    let alive = {
        let mut g = state.comfy.child.lock().unwrap();
        match g.as_mut() {
            Some(c) => match c.try_wait() {
                Ok(Some(code)) => {
                    *g = None;
                    Some(code)
                }
                _ => None,
            },
            None => None,
        }
    };
    if let Some(code) = alive {
        set_status(&state, ComfyStatus { state: "error".into(), message: format!("ComfyUI wurde unerwartet beendet (Code {}).", code), managed: false, port });
        return state.comfy.status.lock().unwrap().clone();
    }
    if stats_ok(&state.client, port).await {
        let cur = state.comfy.status.lock().unwrap().clone();
        if cur.state != "running" && cur.state != "external" && cur.state != "starting" {
            let managed = state.comfy.child.lock().unwrap().is_some();
            set_status(&state, ComfyStatus { state: if managed { "running".into() } else { "external".into() }, message: "ComfyUI läuft.".into(), managed, port });
        }
    } else {
        let cur = state.comfy.status.lock().unwrap().clone();
        if cur.state == "running" || cur.state == "external" {
            let managed = state.comfy.child.lock().unwrap().is_some();
            set_status(&state, ComfyStatus { state: if managed { "starting".into() } else { "stopped".into() }, message: if managed { "ComfyUI antwortet nicht …".into() } else { "ComfyUI ist nicht erreichbar.".into() }, managed, port });
        }
    }
    state.comfy.status.lock().unwrap().clone()
}

// ---------------------------------------------------------------- HTTP API

pub async fn get_json(client: &reqwest::Client, port: u16, path: &str) -> Result<Value, String> {
    let url = format!("http://127.0.0.1:{}{}", port, path);
    let resp = client.get(&url).timeout(Duration::from_secs(60)).send().await.map_err(|e| format!("ComfyUI nicht erreichbar: {}", e))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(format!("ComfyUI antwortet mit HTTP {}: {}", status.as_u16(), text.chars().take(400).collect::<String>()));
    }
    serde_json::from_str(&text).map_err(|e| format!("Ungültige Antwort von ComfyUI: {}", e))
}

pub async fn post_json(client: &reqwest::Client, port: u16, path: &str, body: &Value) -> Result<(u16, Value), String> {
    let url = format!("http://127.0.0.1:{}{}", port, path);
    let resp = client.post(&url).json(body).timeout(Duration::from_secs(60)).send().await.map_err(|e| format!("ComfyUI nicht erreichbar: {}", e))?;
    let status = resp.status().as_u16();
    let text = resp.text().await.map_err(|e| e.to_string())?;
    let val: Value = serde_json::from_str(&text).unwrap_or(Value::String(text));
    Ok((status, val))
}

pub async fn object_info(client: &reqwest::Client, port: u16) -> Result<Value, String> {
    get_json(client, port, "/api/object_info").await
}

/// Uploads a local image file to ComfyUI's input folder; returns the name to put into LoadImage.
pub async fn upload_image_file(state: &AppState, path: &str) -> Result<String, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("Bilddatei nicht lesbar: {}", e))?;
    let name = PathBuf::from(path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "image.png".into());
    upload_image_bytes(state, name, bytes).await
}

pub async fn upload_image_bytes(state: &AppState, name: String, bytes: Vec<u8>) -> Result<String, String> {
    let port = state.port();
    let part = reqwest::multipart::Part::bytes(bytes)
        .file_name(name.clone())
        .mime_str("application/octet-stream")
        .map_err(|e| e.to_string())?;
    let form = reqwest::multipart::Form::new().part("image", part).text("overwrite", "true").text("type", "input");
    let url = format!("http://127.0.0.1:{}/api/upload/image", port);
    let resp = state.client.post(&url).multipart(form).timeout(Duration::from_secs(120)).send().await.map_err(|e| format!("Upload fehlgeschlagen: {}", e))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(format!("Upload fehlgeschlagen (HTTP {}): {}", status.as_u16(), text.chars().take(300).collect::<String>()));
    }
    let v: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    let sub = v.get("subfolder").and_then(|s| s.as_str()).unwrap_or("");
    let n = v.get("name").and_then(|s| s.as_str()).unwrap_or(&name).to_string();
    Ok(if sub.is_empty() { n } else { format!("{}/{}", sub, n) })
}

pub async fn fetch_view(client: &reqwest::Client, port: u16, filename: &str, subfolder: &str, kind: &str) -> Result<Vec<u8>, String> {
    let url = format!(
        "http://127.0.0.1:{}/api/view?filename={}&subfolder={}&type={}",
        port,
        urlencoding::encode(filename),
        urlencoding::encode(subfolder),
        urlencoding::encode(kind)
    );
    let resp = client.get(&url).timeout(Duration::from_secs(300)).send().await.map_err(|e| format!("Datei konnte nicht geladen werden: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Datei konnte nicht geladen werden (HTTP {})", resp.status().as_u16()));
    }
    Ok(resp.bytes().await.map_err(|e| e.to_string())?.to_vec())
}

pub async fn interrupt(client: &reqwest::Client, port: u16) -> Result<(), String> {
    let (st, _) = post_json(client, port, "/api/interrupt", &serde_json::json!({})).await?;
    if st >= 400 {
        return Err(format!("Abbruch fehlgeschlagen (HTTP {})", st));
    }
    Ok(())
}

pub async fn queue_delete(client: &reqwest::Client, port: u16, prompt_ids: Vec<String>) -> Result<(), String> {
    let (st, _) = post_json(client, port, "/api/queue", &serde_json::json!({"delete": prompt_ids})).await?;
    if st >= 400 {
        return Err(format!("Entfernen aus der Warteschlange fehlgeschlagen (HTTP {})", st));
    }
    Ok(())
}

pub fn tail_engine_log(path: &PathBuf, lines: usize) -> String {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    let all: Vec<&str> = text.lines().collect();
    let start = all.len().saturating_sub(lines);
    all[start..].join("\n")
}

pub fn append_log(state: &AppState, line: &str) {
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&state.install_log) {
        let _ = writeln!(f, "{}", line);
    }
}
