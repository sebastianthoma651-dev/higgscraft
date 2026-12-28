//! Higgscraft MCP server (Model Context Protocol over stdio).
//!
//! Lets MCP clients such as Claude generate images and videos with the local
//! Higgscraft recipes on the local ComfyUI instance. Uses the very same recipe
//! JSON files, workflow builder and ComfyUI client as the desktop app; the app
//! does not need to be open. ComfyUI is started automatically when it is not
//! running and a ComfyUI directory is configured in Higgscraft.

use higgscraft_lib::comfy;
use higgscraft_lib::recipes::{build_workflow, find_file_in_dirs, find_recipe, plan, GenParams, InputRef, LoraSel, Planned};
use higgscraft_lib::settings::Settings;
use higgscraft_lib::state::{AppState, ComfyState, ComfyStatus};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const SERVER_NAME: &str = "higgscraft";
const SERVER_VERSION: &str = env!("CARGO_PKG_VERSION");
const KNOWN_PROTOCOLS: [&str; 4] = ["2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07"];

type Out = Arc<Mutex<std::io::Stdout>>;

fn log(msg: impl AsRef<str>) {
    eprintln!("[higgscraft-mcp] {}", msg.as_ref());
}

fn send(out: &Out, v: Value) {
    let mut o = out.lock().unwrap();
    let _ = writeln!(o, "{}", v);
    let _ = o.flush();
}

fn send_result(out: &Out, id: &Value, result: Value) {
    send(out, json!({"jsonrpc": "2.0", "id": id, "result": result}));
}

fn send_error(out: &Out, id: &Value, code: i64, message: &str) {
    send(out, json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}}));
}

struct Progress {
    token: Value,
    out: Out,
}

impl Progress {
    fn report(&self, progress: f64, message: &str) {
        send(
            &self.out,
            json!({"jsonrpc": "2.0", "method": "notifications/progress", "params": {"progressToken": self.token, "progress": progress, "message": message}}),
        );
    }
}

/* ------------------------------------------------------------------ state */

fn build_state() -> Arc<AppState> {
    let exe_dir = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)).unwrap_or_else(|| PathBuf::from("."));
    // same app data folder Tauri uses (identifier from tauri.conf.json)
    let data_dir = match std::env::var("APPDATA") {
        Ok(a) if !a.is_empty() => PathBuf::from(a).join("de.filmwerk.studio"),
        _ => exe_dir.join("data"),
    };
    let _ = std::fs::create_dir_all(&data_dir);
    let media_dir = data_dir.join("media");
    let _ = std::fs::create_dir_all(&media_dir);
    let settings_path = data_dir.join("settings.json");
    let mut settings = Settings::load(&settings_path);
    if settings.port == 0 {
        settings.port = 8188;
    }
    let port = settings.port;
    let client = reqwest::Client::builder().user_agent("Higgscraft-MCP/1.0").build().unwrap_or_default();
    let state = Arc::new(AppState {
        settings_path,
        data_dir: data_dir.clone(),
        media_dir,
        // the MCP executable sits next to the app executable; recipes live in ./recipes there
        resources_dir: exe_dir,
        install_log: data_dir.join("install.log"),
        engine_log: data_dir.join("engine.log"),
        history_path: data_dir.join("history.json"),
        custom_path: data_dir.join("custom.json"),
        settings: Mutex::new(settings),
        client,
        comfy: ComfyState {
            child: Mutex::new(None),
            status: Mutex::new(ComfyStatus { state: "stopped".into(), message: "Nicht verbunden".into(), managed: false, port }),
        },
        recipes: Mutex::new(Vec::new()),
        jobs: Mutex::new(Vec::new()),
        downloads: Mutex::new(Vec::new()),
        dl_controls: Mutex::new(HashMap::new()),
        custom: Mutex::new(Vec::new()),
        log: Mutex::new(std::collections::VecDeque::new()),
        install_running: std::sync::atomic::AtomicBool::new(false),
        app: Mutex::new(None),
    });
    let list = higgscraft_lib::recipes::load_recipes(&state);
    log(format!("loaded {} recipes from {}", list.len(), state.resources_dir.display()));
    *state.recipes.lock().unwrap() = list;
    state
}

/* ------------------------------------------------------------------ helpers */

fn arg_str(args: &Value, key: &str) -> Option<String> {
    args.get(key).and_then(|v| v.as_str()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn arg_f64(args: &Value, key: &str) -> Option<f64> {
    args.get(key).and_then(|v| v.as_f64().or_else(|| v.as_str().and_then(|s| s.trim().parse::<f64>().ok())))
}

fn arg_i64(args: &Value, key: &str) -> Option<i64> {
    args.get(key).and_then(|v| v.as_i64().or_else(|| v.as_str().and_then(|s| s.trim().parse::<i64>().ok())))
}

fn arg_bool(args: &Value, key: &str, default: bool) -> bool {
    args.get(key).and_then(|v| v.as_bool().or_else(|| v.as_str().map(|s| s.eq_ignore_ascii_case("true")))).unwrap_or(default)
}

fn arg_str_list(args: &Value, key: &str) -> Vec<String> {
    match args.get(key) {
        Some(Value::Array(a)) => a.iter().filter_map(|x| x.as_str().map(|s| s.trim().to_string())).filter(|s| !s.is_empty()).collect(),
        Some(Value::String(s)) if !s.trim().is_empty() => vec![s.trim().to_string()],
        _ => Vec::new(),
    }
}

fn input_ref(path: &str, what: &str) -> Result<InputRef, String> {
    let p = Path::new(path);
    if !p.is_file() {
        return Err(format!("{} file not found: {}", what, path));
    }
    let abs = p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
    Ok(InputRef { path: Some(abs.to_string_lossy().to_string()), name: None })
}

fn recipe_kind(r: &Value) -> String {
    r.get("kind").and_then(|x| x.as_str()).unwrap_or("video").to_string()
}

fn mode_full(m: &str) -> String {
    match m.trim().to_ascii_lowercase().as_str() {
        "t2v" | "text-to-video" => "text-to-video".into(),
        "i2v" | "image-to-video" => "image-to-video".into(),
        "flf2v" | "first-last-frame" => "first-last-frame".into(),
        "ref" | "reference" => "reference".into(),
        "t2i" | "text-to-image" => "text-to-image".into(),
        "i2i" | "image-to-image" => "image-to-image".into(),
        "sheet" | "character-sheet" => "sheet".into(),
        "inpaint" => "inpaint".into(),
        "upscale" => "upscale".into(),
        other => other.to_string(),
    }
}

/// Image recipes use short mode ids ("t2i", "i2i", "inpaint", "upscale").
fn mode_image(m: &str) -> String {
    match m.trim().to_ascii_lowercase().as_str() {
        "t2i" | "text-to-image" => "t2i".into(),
        "i2i" | "image-to-image" => "i2i".into(),
        "sheet" | "character-sheet" => "sheet".into(),
        "inpaint" => "inpaint".into(),
        "upscale" => "upscale".into(),
        other => other.to_string(),
    }
}

fn variant_modes(r: &Value, v: &Value) -> Vec<String> {
    v["modes"]
        .as_array()
        .map(|m| m.iter().filter_map(|x| x.as_str().map(String::from)).collect())
        .unwrap_or_else(|| r["modes"].as_array().map(|m| m.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default())
}

fn file_exists(state: &AppState, dirs: &[PathBuf], r: &Value, key: &str) -> bool {
    let f = &r["files"][key];
    let folder = f["folder"].as_str().unwrap_or("");
    let filename = f["filename"].as_str().unwrap_or("");
    !filename.is_empty() && find_file_in_dirs(dirs, folder, filename).is_some()
}

fn missing_files(state: &AppState, dirs: &[PathBuf], r: &Value, v: &Value) -> Vec<String> {
    let mut miss = Vec::new();
    if let Some(roles) = v["roles"].as_object() {
        for (fk, role) in roles {
            if role.is_null() {
                continue;
            }
            if !file_exists(state, dirs, r, fk) {
                miss.push(fk.clone());
            }
        }
    }
    miss
}

fn ref_caps(r: &Value) -> serde_json::Map<String, Value> {
    let mut caps = serde_json::Map::new();
    caps.insert("images".into(), json!(0));
    caps.insert("videos".into(), json!(0));
    caps.insert("audios".into(), json!(0));
    if let Some(b) = r.pointer("/workflows/ref/bindings") {
        for (role, key, dflt) in [("ref_images", "images", 6), ("ref_videos", "videos", 3), ("ref_audios", "audios", 2)] {
            if let Some(spec) = b.get(role).and_then(|x| x.as_array()).and_then(|a| a.first()) {
                let max = spec["max"].as_u64().unwrap_or(dflt);
                caps.insert(key.into(), json!(max));
            }
        }
    }
    caps
}

fn pick_recipe(state: &AppState, kind: &str, wanted: Option<&str>, mode: &str) -> Result<Value, String> {
    if let Some(w) = wanted {
        let r = find_recipe(state, w).ok_or_else(|| {
            let ids: Vec<String> = state.recipes.lock().unwrap().iter().filter_map(|r| r["id"].as_str().map(String::from)).collect();
            format!("Unknown model '{}'. Available models: {}", w, ids.join(", "))
        })?;
        if recipe_kind(&r) != kind {
            return Err(format!("Model '{}' is a {} model, not a {} model.", w, recipe_kind(&r), kind));
        }
        return Ok(r);
    }
    let all = state.recipes.lock().unwrap().clone();
    let pref: &[&str] = if kind == "image" {
        &["flux2-klein", "krea-2-turbo", "z-image-turbo", "flux2-klein-base", "sdxl-base"]
    } else {
        &["ltx-2.5-distilled", "minimax-h3", "pika-h3-flex"]
    };
    let mut ordered: Vec<Value> = Vec::new();
    for id in pref {
        if let Some(r) = all.iter().find(|r| r["id"].as_str() == Some(id) && recipe_kind(r) == kind) {
            if !ordered.iter().any(|x| x["id"] == r["id"]) {
                ordered.push(r.clone());
            }
        }
    }
    for r in &all {
        if recipe_kind(r) == kind && !ordered.iter().any(|x| x["id"] == r["id"]) {
            ordered.push(r.clone());
        }
    }
    let dirs = state.model_dirs();
    let supports = |r: &Value| r["variants"].as_array().map(|vs| vs.iter().any(|v| variant_modes(r, v).iter().any(|m| m == mode))).unwrap_or(false);
    for r in &ordered {
        if !supports(r) {
            continue;
        }
        let ready = r["variants"].as_array().map(|vs| vs.iter().any(|v| variant_modes(r, v).iter().any(|m| m == mode) && missing_files(state, &dirs, r, v).is_empty())).unwrap_or(false);
        if ready {
            return Ok(r.clone());
        }
    }
    if let Some(r) = ordered.iter().find(|r| supports(r)) {
        return Ok(r.clone()); // pick_variant will explain the missing files
    }
    Err(format!(
        "No {} model supports mode '{}'. Available: {}",
        kind,
        mode,
        ordered.iter().filter_map(|r| r["id"].as_str()).collect::<Vec<_>>().join(", ")
    ))
}

fn pick_variant(state: &AppState, r: &Value, mode: &str, wanted: Option<&str>) -> Result<Value, String> {
    let dirs = state.model_dirs();
    let variants = r["variants"].as_array().cloned().unwrap_or_default();
    if let Some(w) = wanted {
        let v = variants.iter().find(|v| v["id"].as_str() == Some(w)).ok_or_else(|| {
            let ids: Vec<String> = variants.iter().filter_map(|v| v["id"].as_str().map(String::from)).collect();
            format!("Unknown variant '{}' for model '{}'. Available variants: {}", w, r["id"].as_str().unwrap_or(""), ids.join(", "))
        })?;
        if !variant_modes(r, v).iter().any(|m| m == mode) {
            return Err(format!("Variant '{}' does not support mode '{}'. Supported: {}", w, mode, variant_modes(r, v).join(", ")));
        }
        let miss = missing_files(state, &dirs, r, v);
        if !miss.is_empty() {
            let titles: Vec<String> = miss.iter().map(|k| r["files"][k]["title"].as_str().unwrap_or(k).to_string()).collect();
            return Err(format!("Variant '{}' is not installed yet. Missing files: {}. Download them in Higgscraft → Models.", w, titles.join(", ")));
        }
        return Ok(v.clone());
    }
    let mut notes: Vec<String> = Vec::new();
    for v in &variants {
        if !variant_modes(r, v).iter().any(|m| m == mode) {
            continue;
        }
        let miss = missing_files(state, &dirs, r, v);
        if miss.is_empty() {
            return Ok(v.clone());
        }
        let titles: Vec<String> = miss.iter().map(|k| r["files"][k]["title"].as_str().unwrap_or(k).to_string()).collect();
        notes.push(format!("{} (missing: {})", v["label"].as_str().unwrap_or(v["id"].as_str().unwrap_or("?")), titles.join(", ")));
    }
    if notes.is_empty() {
        Err(format!("Model '{}' has no variant supporting mode '{}'.", r["id"].as_str().unwrap_or(""), mode))
    } else {
        Err(format!(
            "No installed variant of '{}' supports mode '{}'. Variants: {}. Download the files in Higgscraft → Models, or choose another model.",
            r["id"].as_str().unwrap_or(""),
            mode,
            notes.join("; ")
        ))
    }
}

async fn ensure_engine(state: &Arc<AppState>) -> Result<(), String> {
    let port = state.port();
    if comfy::stats_ok(&state.client, port).await {
        return Ok(());
    }
    log("ComfyUI not reachable, trying to start it");
    comfy::start_engine(state.clone()).await.map(|_| ()).map_err(|e| {
        format!(
            "ComfyUI is not reachable on 127.0.0.1:{} and could not be started ({}). Open Higgscraft once (it starts the engine) or configure the ComfyUI folder in Higgscraft → Settings.",
            port, e
        )
    })
}

fn media_type_of(path: &str) -> &'static str {
    let ext = Path::new(path).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    match ext.as_str() {
        "mp4" | "webm" | "mov" | "mkv" | "gif" => "video",
        "wav" | "mp3" | "flac" | "ogg" | "m4a" => "audio",
        _ => "image",
    }
}

/* ------------------------------------------------------------------ generation */

struct Prepared {
    workflow: Value,
    planned: Planned,
    recipe_id: String,
    variant_id: String,
    mode: String,
}

async fn prepare(state: &Arc<AppState>, params: &GenParams, variant_id: &str) -> Result<Prepared, String> {
    let recipe = find_recipe(state, &params.recipe_id).ok_or_else(|| format!("Model '{}' not found", params.recipe_id))?;
    let planned = plan(&recipe, params, variant_id)?;
    // required files + mode specific files
    let dirs = state.model_dirs();
    let variant = recipe["variants"].as_array().and_then(|a| a.iter().find(|v| v["id"].as_str() == Some(variant_id))).cloned().ok_or("Variant not found")?;
    let miss = missing_files(state, &dirs, &recipe, &variant);
    if !miss.is_empty() {
        let titles: Vec<String> = miss.iter().map(|k| recipe["files"][k]["title"].as_str().unwrap_or(k).to_string()).collect();
        return Err(format!("Missing model files for this variant: {}. Download them in Higgscraft → Models.", titles.join(", ")));
    }
    let full = mode_full(&params.mode);
    if let Some(req) = recipe.get("mode_requirements").and_then(|m| m.get(full.as_str())) {
        let mut m: Vec<String> = Vec::new();
        for fk in req["files"].as_array().into_iter().flatten().filter_map(|x| x.as_str()) {
            if !file_exists(state, &dirs, &recipe, fk) {
                m.push(recipe["files"][fk]["title"].as_str().unwrap_or(fk).to_string());
            }
        }
        if !m.is_empty() {
            return Err(format!("Mode '{}' needs additional files: {}. Download them in Higgscraft → Models.", params.mode, m.join(", ")));
        }
    }
    // upload inputs
    let mut uploaded: HashMap<String, String> = HashMap::new();
    if planned.workflow_set == "ref" {
        for (i, ir) in params.ref_images.iter().enumerate() {
            if let Some(n) = upload_input(state, ir).await? {
                uploaded.insert(format!("ref_images:{}", i), n);
            }
        }
        for (i, ir) in params.ref_videos.iter().enumerate() {
            if let Some(n) = upload_input(state, ir).await? {
                uploaded.insert(format!("ref_videos:{}", i), n);
            }
        }
        for (i, ir) in params.ref_audios.iter().enumerate() {
            if let Some(n) = upload_input(state, ir).await? {
                uploaded.insert(format!("ref_audios:{}", i), n);
            }
        }
    } else {
        if let Some(ir) = &params.image {
            if let Some(n) = upload_input(state, ir).await? {
                uploaded.insert("first_frame".into(), n.clone());
                uploaded.insert("image".into(), n);
            }
        }
        if let Some(ir) = &params.last_frame {
            if let Some(n) = upload_input(state, ir).await? {
                uploaded.insert("last_frame".into(), n);
            }
        }
        if let Some(ir) = &params.mask {
            if let Some(n) = upload_input(state, ir).await? {
                uploaded.insert("mask".into(), n);
            }
        }
    }
    let workflow = build_workflow(&recipe, params, &planned, &uploaded)?;
    // check custom nodes against the running ComfyUI
    let obj = comfy::object_info(&state.client, state.port()).await.map_err(|e| format!("ComfyUI did not return its node list: {}", e))?;
    let mut missing_nodes: Vec<String> = Vec::new();
    if let Some(map) = workflow.as_object() {
        for node in map.values() {
            if let Some(cls) = node.get("class_type").and_then(|x| x.as_str()) {
                if obj.get(cls).is_none() && !missing_nodes.iter().any(|n| n == cls) {
                    missing_nodes.push(cls.to_string());
                }
            }
        }
    }
    if !missing_nodes.is_empty() {
        return Err(format!("ComfyUI is missing node types: {}. Install the custom node pack via Higgscraft → Models.", missing_nodes.join(", ")));
    }
    Ok(Prepared { workflow, planned, recipe_id: params.recipe_id.clone(), variant_id: variant_id.to_string(), mode: params.mode.clone() })
}

async fn upload_input(state: &Arc<AppState>, ir: &InputRef) -> Result<Option<String>, String> {
    match &ir.path {
        Some(p) if !p.is_empty() => Ok(Some(comfy::upload_image_file(state, p).await?)),
        _ => match &ir.name {
            Some(n) if !n.is_empty() => Ok(Some(n.clone())),
            _ => Ok(None),
        },
    }
}

fn extract_error(entry: &Value) -> Option<String> {
    let msgs = entry.pointer("/status/messages").and_then(|m| m.as_array())?;
    for m in msgs {
        if m.get(0).and_then(|x| x.as_str()) == Some("execution_error") {
            let d = &m[1];
            let node = d.get("node_type").and_then(|x| x.as_str()).unwrap_or("");
            let ty = d.get("exception_type").and_then(|x| x.as_str()).unwrap_or("");
            let msg = d.get("exception_message").and_then(|x| x.as_str()).unwrap_or("");
            return Some(format!("ComfyUI error in node {} ({}): {}", node, ty, msg.trim()));
        }
    }
    None
}

async fn collect_outputs(state: &AppState, prefix: &str, entry: &Value) -> Vec<Value> {
    let port = state.port();
    let mut files: Vec<Value> = Vec::new();
    let mut n = 0usize;
    if let Some(outputs) = entry.get("outputs").and_then(|o| o.as_object()) {
        let _ = std::fs::create_dir_all(&state.media_dir);
        for (_nid, out) in outputs {
            let mut collect: Vec<(String, String, String)> = Vec::new();
            for key in ["images", "gifs", "videos", "audio"] {
                if let Some(arr) = out.get(key).and_then(|a| a.as_array()) {
                    for f in arr {
                        let filename = f.get("filename").and_then(|x| x.as_str()).unwrap_or("").to_string();
                        let subfolder = f.get("subfolder").and_then(|x| x.as_str()).unwrap_or("").to_string();
                        let kind = f.get("type").and_then(|x| x.as_str()).unwrap_or("output").to_string();
                        if !filename.is_empty() {
                            collect.push((filename, subfolder, kind));
                        }
                    }
                }
            }
            for (filename, subfolder, kind) in collect {
                match comfy::fetch_view(&state.client, port, &filename, &subfolder, &kind).await {
                    Ok(bytes) => {
                        let ext = higgscraft_lib::util::media_ext(&filename);
                        let dest = state.media_dir.join(format!("{}_{}.{}", prefix, n, ext));
                        if std::fs::write(&dest, &bytes).is_ok() {
                            let p = dest.to_string_lossy().to_string();
                            files.push(json!({"path": p, "type": media_type_of(&p), "filename": filename}));
                            n += 1;
                        }
                    }
                    Err(e) => log(format!("could not fetch output {}: {}", filename, e)),
                }
            }
        }
    }
    files
}

async fn wait_for_prompt(state: &Arc<AppState>, pid: &str, timeout: Duration, progress: Option<&Progress>) -> Result<Value, String> {
    let port = state.port();
    let t0 = Instant::now();
    let mut last_msg = String::new();
    loop {
        if let Ok(hist) = comfy::get_json(&state.client, port, &format!("/api/history/{}", pid)).await {
            if let Some(entry) = hist.get(pid) {
                let status_str = entry.pointer("/status/status_str").and_then(|x| x.as_str()).unwrap_or("success");
                if status_str == "error" {
                    return Err(extract_error(entry).unwrap_or_else(|| "ComfyUI reported an unknown error".into()));
                }
                let files = collect_outputs(state, pid, entry).await;
                if files.is_empty() {
                    return Err("ComfyUI finished the job but returned no output files".into());
                }
                return Ok(json!({"status": "completed", "prompt_id": pid, "elapsed_seconds": t0.elapsed().as_secs(), "files": files}));
            }
        } else if comfy::stats_ok(&state.client, port).await {
            // transient
        }
        if t0.elapsed() > timeout {
            return Err(format!(
                "Timed out after {} s waiting for generation {}. It may still be running in ComfyUI (check engine_status / wait_for_generation), or cancel it with cancel_generation.",
                timeout.as_secs(),
                pid
            ));
        }
        // queue position for progress messages
        let mut msg = format!("Generating… {} s", t0.elapsed().as_secs());
        if let Ok(q) = comfy::get_json(&state.client, port, "/api/queue").await {
            let running = q.get("queue_running").and_then(|x| x.as_array()).map(|a| a.len()).unwrap_or(0);
            let pending = q.get("queue_pending").and_then(|x| x.as_array()).map(|a| a.len()).unwrap_or(0);
            msg = format!("Generating… {} s (running: {}, queued: {})", t0.elapsed().as_secs(), running, pending);
        }
        if let Some(p) = progress {
            p.report(t0.elapsed().as_secs_f64(), &msg);
        } else if msg != last_msg {
            log(&msg);
        }
        last_msg = msg;
        tokio::time::sleep(Duration::from_millis(1500)).await;
    }
}

async fn submit(state: &Arc<AppState>, prepared: &Prepared, params: &GenParams, wait: bool, timeout: Duration, progress: Option<&Progress>) -> Result<Value, String> {
    let port = state.port();
    let body = json!({"prompt": prepared.workflow, "client_id": "higgscraft-mcp"});
    let (code, resp) = comfy::post_json(&state.client, port, "/api/prompt", &body).await?;
    if code >= 400 {
        let detail = resp.get("error").cloned().unwrap_or(resp.clone());
        let mut text = detail.get("message").and_then(|x| x.as_str()).unwrap_or("ComfyUI rejected the workflow").to_string();
        if let Some(nd) = detail.get("node_errors").filter(|v| !v.is_null()) {
            if let Some(o) = nd.as_object() {
                for (nid, e) in o {
                    let cls = e.get("class_type").and_then(|x| x.as_str()).unwrap_or("");
                    let errs: Vec<String> = e
                        .get("errors")
                        .and_then(|x| x.as_array())
                        .map(|a| a.iter().map(|er| format!("{}: {}", er.get("message").and_then(|x| x.as_str()).unwrap_or(""), er.get("details").and_then(|x| x.as_str()).unwrap_or(""))).collect())
                        .unwrap_or_default();
                    text.push_str(&format!(" | node {} {}: {}", nid, cls, errs.join("; ")));
                }
            }
        }
        return Err(format!("ComfyUI rejected the workflow: {}", text));
    }
    let pid = resp["prompt_id"].as_str().ok_or_else(|| format!("ComfyUI returned no prompt_id: {}", resp))?.to_string();
    let meta = json!({
        "prompt_id": pid,
        "model": prepared.recipe_id,
        "variant": prepared.variant_id,
        "mode": prepared.mode,
        "width": prepared.planned.width,
        "height": prepared.planned.height,
        "fps": prepared.planned.fps,
        "frames": prepared.planned.frames,
        "duration_seconds": (prepared.planned.frames.saturating_sub(1)) as f64 / prepared.planned.fps.max(1) as f64,
        "seed": prepared.planned.seed,
        "steps": prepared.planned.steps,
        "prompt": params.prompt,
    });
    if !wait {
        return Ok(json!({"status": "queued", "generation": meta}));
    }
    if let Some(p) = progress {
        p.report(0.0, &format!("Queued {} ({} / {})", pid, prepared.recipe_id, prepared.variant_id));
    }
    let mut res = wait_for_prompt(state, &pid, timeout, progress).await?;
    if let Some(o) = res.as_object_mut() {
        o.insert("generation".into(), meta);
    }
    Ok(res)
}

/* ------------------------------------------------------------------ tools */

fn list_models(state: &AppState, args: &Value) -> Result<Value, String> {
    let filter = arg_str(args, "kind").map(|k| k.to_ascii_lowercase());
    let dirs = state.model_dirs();
    let recipes = state.recipes.lock().unwrap().clone();
    let mut models = Vec::new();
    for r in &recipes {
        let kind = recipe_kind(r);
        if let Some(f) = &filter {
            if f != &kind {
                continue;
            }
        }
        let variants: Vec<Value> = r["variants"].as_array().into_iter().flatten().map(|v| {
            let miss = missing_files(state, &dirs, r, v);
            json!({
                "id": v["id"],
                "label": v["label"],
                "installed": miss.is_empty(),
                "missing_files": miss.iter().map(|k| json!({"key": k, "title": r["files"][k]["title"], "size_gb": r["files"][k]["size"].as_f64().map(|s| (s / 1e9 * 100.0).round() / 100.0)})).collect::<Vec<_>>(),
                "modes": variant_modes(r, v),
                "min_vram_gb": v.get("min_vram_gb").cloned().unwrap_or(Value::Null),
                "note": v.get("note").cloned().unwrap_or(Value::Null),
            })
        }).collect();
        let any_ready = variants.iter().any(|v| v["installed"].as_bool().unwrap_or(false));
        models.push(json!({
            "id": r["id"],
            "name": r["name"],
            "kind": kind,
            "installed": any_ready,
            "tagline": r["tagline"],
            "modes": r["modes"],
            "defaults": r["defaults"],
            "duration": r["duration"],
            "aspects": r["resolution"]["aspects"],
            "resolutions": r["resolution"]["resolutions"],
            "resolutions_note": if kind == "video" { "resolution ids are quality tiers (e.g. 480p, 720p); the actual pixel size is computed from the tier and aspect ratio and returned by the generation result" } else { "resolution ids are megapixel tiers (e.g. 1.0); actual pixel size is computed from tier and aspect ratio" },
            "reference_limits": if r.pointer("/workflows/ref").is_some() { Value::Object(ref_caps(r)) } else { Value::Null },
            "variants": variants,
        }));
    }
    Ok(json!({
        "models": models,
        "usage": "Pass the model id as 'model' to generate_image / generate_video. Pick a variant id as 'variant' or omit it to use the first installed one. Aspect ratios and durations are validated/clamped to the values shown per model.",
    }))
}

fn build_image_params(args: &Value, recipe: &Value, variant_id: &str) -> Result<GenParams, String> {
    let prompt = arg_str(args, "prompt").unwrap_or_default();
    let mode_in = arg_str(args, "mode").map(|m| mode_image(&m)).unwrap_or_else(|| "t2i".into());
    if mode_in == "t2i" && prompt.is_empty() {
        return Err("'prompt' is required for t2i (text-to-image)".into());
    }
    let image = match arg_str(args, "image") {
        Some(p) => Some(input_ref(&p, "image")?),
        None => None,
    };
    let mask = match arg_str(args, "mask") {
        Some(p) => Some(input_ref(&p, "mask")?),
        None => None,
    };
    if mode_in != "t2i" && image.is_none() {
        return Err(format!("Mode '{}' needs an 'image' path", mode_in));
    }
    if mode_in == "inpaint" && mask.is_none() {
        return Err("Mode 'inpaint' needs a 'mask' path (white = repaint area, same size as the image)".into());
    }
    let d = &recipe["defaults"];
    let count = arg_i64(args, "count").unwrap_or(1).clamp(1, 4);
    Ok(GenParams {
        recipe_id: recipe["id"].as_str().unwrap_or("").to_string(),
        variant_id: variant_id.to_string(),
        mode: mode_in,
        prompt,
        negative: arg_str(args, "negative"),
        aspect: arg_str(args, "aspect").unwrap_or_else(|| d["aspect"].as_str().unwrap_or("1:1").into()),
        resolution: arg_str(args, "resolution").unwrap_or_else(|| d["resolution"].as_str().unwrap_or("1.0").into()),
        duration: 1.0,
        seed: arg_i64(args, "seed"),
        steps: arg_i64(args, "steps"),
        loras: parse_loras(args)?,
        image,
        last_frame: None,
        ref_images: vec![],
        ref_videos: vec![],
        ref_audios: vec![],
        count: Some(count),
        mask,
        extra: HashMap::new(),
    })
}

fn parse_loras(args: &Value) -> Result<Vec<LoraSel>, String> {
    let mut out = Vec::new();
    if let Some(arr) = args.get("loras").and_then(|x| x.as_array()) {
        for l in arr {
            let filename = arg_str(l, "filename").ok_or("each lora needs a 'filename'")?;
            let strength = l.get("strength").and_then(|x| x.as_f64()).unwrap_or(1.0);
            out.push(LoraSel { filename, strength });
        }
    }
    Ok(out)
}

fn build_video_params(args: &Value, recipe: &Value, variant_id: &str, mode: &str) -> Result<GenParams, String> {
    let prompt = arg_str(args, "prompt").unwrap_or_default();
    if prompt.is_empty() {
        return Err("'prompt' is required".into());
    }
    let ref_images_s = arg_str_list(args, "ref_images");
    let ref_videos_s = arg_str_list(args, "ref_videos");
    let ref_audios_s = arg_str_list(args, "ref_audios");
    if mode == "reference" {
        if ref_images_s.is_empty() && ref_videos_s.is_empty() && ref_audios_s.is_empty() {
            return Err("Mode 'ref' needs at least one of ref_images, ref_videos or ref_audios (file paths)".into());
        }
        let caps = ref_caps(recipe);
        for (key, n, label) in [("images", ref_images_s.len(), "ref_images"), ("videos", ref_videos_s.len(), "ref_videos"), ("audios", ref_audios_s.len(), "ref_audios")] {
            let max = caps.get(key).and_then(|x| x.as_u64()).unwrap_or(0) as usize;
            if n > max {
                return Err(format!("Model '{}' accepts at most {} {} in reference mode (got {})", recipe["id"].as_str().unwrap_or(""), max, label, n));
            }
        }
    }
    let image = match arg_str(args, "image") {
        Some(p) => Some(input_ref(&p, "image")?),
        None => None,
    };
    let last_frame = match arg_str(args, "last_frame") {
        Some(p) => Some(input_ref(&p, "last_frame")?),
        None => None,
    };
    match mode {
        "image-to-video" if image.is_none() => return Err("Mode 'i2v' needs an 'image' path (first frame)".into()),
        "first-last-frame" => {
            if image.is_none() || last_frame.is_none() {
                return Err("Mode 'flf2v' needs both 'image' (first frame) and 'last_frame' paths".into());
            }
        }
        "reference" => {}
        _ => {}
    }
    let mut refs_img = Vec::new();
    for p in &ref_images_s {
        refs_img.push(input_ref(p, "ref_images")?);
    }
    let mut refs_vid = Vec::new();
    for p in &ref_videos_s {
        refs_vid.push(input_ref(p, "ref_videos")?);
    }
    let mut refs_aud = Vec::new();
    for p in &ref_audios_s {
        refs_aud.push(input_ref(p, "ref_audios")?);
    }
    let d = &recipe["defaults"];
    let raw_mode = match mode {
        "text-to-video" => "t2v",
        "image-to-video" => "i2v",
        "first-last-frame" => "flf2v",
        "reference" => "ref",
        o => o,
    };
    Ok(GenParams {
        recipe_id: recipe["id"].as_str().unwrap_or("").to_string(),
        variant_id: variant_id.to_string(),
        mode: raw_mode.to_string(),
        prompt,
        negative: arg_str(args, "negative"),
        aspect: arg_str(args, "aspect").unwrap_or_else(|| d["aspect"].as_str().unwrap_or("16:9").into()),
        resolution: arg_str(args, "resolution").unwrap_or_else(|| d["resolution"].as_str().unwrap_or("480p").into()),
        duration: arg_f64(args, "duration").unwrap_or_else(|| d["duration"].as_f64().unwrap_or(5.0)),
        seed: arg_i64(args, "seed"),
        steps: arg_i64(args, "steps"),
        loras: parse_loras(args)?,
        image,
        last_frame,
        ref_images: if mode == "reference" { refs_img } else { vec![] },
        ref_videos: if mode == "reference" { refs_vid } else { vec![] },
        ref_audios: if mode == "reference" { refs_aud } else { vec![] },
        count: None,
        mask: None,
        extra: HashMap::new(),
    })
}

async fn tool_generate_image(state: &Arc<AppState>, args: &Value, progress: Option<&Progress>) -> Result<Value, String> {
    ensure_engine(state).await?;
    let mode = arg_str(args, "mode").map(|m| mode_image(&m)).unwrap_or_else(|| {
        if arg_str(args, "image").is_some() {
            "i2i".into()
        } else {
            "t2i".into()
        }
    });
    let recipe = pick_recipe(state, "image", arg_str(args, "model").as_deref(), &mode)?;
    let variant = pick_variant(state, &recipe, &mode, arg_str(args, "variant").as_deref())?;
    let variant_id = variant["id"].as_str().unwrap_or("").to_string();
    let params = build_image_params(args, &recipe, &variant_id)?;
    let prepared = prepare(state, &params, &variant_id).await?;
    let wait = arg_bool(args, "wait", true);
    let timeout = Duration::from_secs(arg_f64(args, "timeout_seconds").unwrap_or(900.0).clamp(10.0, 7200.0) as u64);
    submit(state, &prepared, &params, wait, timeout, progress).await
}

async fn tool_generate_video(state: &Arc<AppState>, args: &Value, progress: Option<&Progress>) -> Result<Value, String> {
    ensure_engine(state).await?;
    let has_refs = !arg_str_list(args, "ref_images").is_empty() || !arg_str_list(args, "ref_videos").is_empty() || !arg_str_list(args, "ref_audios").is_empty();
    let mode_in = match arg_str(args, "mode") {
        Some(m) => mode_full(&m),
        None => {
            if has_refs {
                "reference".into()
            } else if arg_str(args, "last_frame").is_some() {
                "first-last-frame".into()
            } else if arg_str(args, "image").is_some() {
                "image-to-video".into()
            } else {
                "text-to-video".into()
            }
        }
    };
    let recipe = pick_recipe(state, "video", arg_str(args, "model").as_deref(), &mode_in)?;
    let variant = pick_variant(state, &recipe, &mode_in, arg_str(args, "variant").as_deref())?;
    let variant_id = variant["id"].as_str().unwrap_or("").to_string();
    let params = build_video_params(args, &recipe, &variant_id, &mode_in)?;
    let prepared = prepare(state, &params, &variant_id).await?;
    let wait = arg_bool(args, "wait", true);
    let timeout = Duration::from_secs(arg_f64(args, "timeout_seconds").unwrap_or(2400.0).clamp(10.0, 14400.0) as u64);
    submit(state, &prepared, &params, wait, timeout, progress).await
}

async fn tool_engine_status(state: &Arc<AppState>) -> Result<Value, String> {
    let port = state.port();
    let reachable = comfy::stats_ok(&state.client, port).await;
    let (mut running, mut pending) = (0usize, 0usize);
    if reachable {
        if let Ok(q) = comfy::get_json(&state.client, port, "/api/queue").await {
            running = q.get("queue_running").and_then(|x| x.as_array()).map(|a| a.len()).unwrap_or(0);
            pending = q.get("queue_pending").and_then(|x| x.as_array()).map(|a| a.len()).unwrap_or(0);
        }
    }
    let s = state.settings.lock().unwrap().clone();
    Ok(json!({
        "comfyui_reachable": reachable,
        "port": port,
        "comfyui_dir_configured": s.comfy_dir.as_deref().map(|d| Path::new(d).join("main.py").is_file()).unwrap_or(false),
        "comfyui_autostart_available": s.comfy_dir.is_some(),
        "queue_running": running,
        "queue_pending": pending,
        "media_dir": state.media_dir.to_string_lossy(),
        "data_dir": state.data_dir.to_string_lossy(),
        "recipe_ids": state.recipes.lock().unwrap().iter().filter_map(|r| r["id"].as_str().map(String::from)).collect::<Vec<_>>(),
    }))
}

async fn tool_cancel_generation(state: &Arc<AppState>, args: &Value) -> Result<Value, String> {
    let port = state.port();
    if !comfy::stats_ok(&state.client, port).await {
        return Err("ComfyUI is not reachable; nothing to cancel".into());
    }
    let mut ids: Vec<String> = Vec::new();
    if let Some(pid) = arg_str(args, "prompt_id") {
        ids.push(pid);
    } else if arg_bool(args, "all", false) {
        if let Ok(q) = comfy::get_json(&state.client, port, "/api/queue").await {
            for key in ["queue_running", "queue_pending"] {
                for item in q.get(key).and_then(|x| x.as_array()).into_iter().flatten() {
                    if let Some(pid) = item.get(1).and_then(|x| x.as_str()) {
                        ids.push(pid.to_string());
                    }
                }
            }
        }
    } else {
        return Err("Pass 'prompt_id' or all=true".into());
    }
    comfy::interrupt(&state.client, port).await?;
    comfy::queue_delete(&state.client, port, ids.clone()).await?;
    Ok(json!({"cancelled": ids, "interrupted": true}))
}

async fn tool_wait_for_generation(state: &Arc<AppState>, args: &Value, progress: Option<&Progress>) -> Result<Value, String> {
    let pid = arg_str(args, "prompt_id").ok_or("'prompt_id' is required")?;
    let timeout = Duration::from_secs(arg_f64(args, "timeout_seconds").unwrap_or(2400.0).clamp(5.0, 14400.0) as u64);
    wait_for_prompt(state, &pid, timeout, progress).await
}

/* ------------------------------------------------------------------ schemas */

fn tools() -> Value {
    json!([
        {
            "name": "list_models",
            "description": "List the image and video models (recipes) installed in Higgscraft with their supported modes, installed variants, missing files, allowed aspect ratios, resolutions and durations. Call this before generating if unsure which model id to use.",
            "inputSchema": {"type": "object", "properties": {"kind": {"type": "string", "enum": ["image", "video"], "description": "Only list image or video models"}}, "additionalProperties": false}
        },
        {
            "name": "generate_image",
            "description": "Generate one or more images locally with Higgscraft (e.g. Flux 2 Klein, Krea 2 Turbo, Z-Image Turbo, SDXL) on the local ComfyUI. Returns the saved file paths when wait=true (default).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "prompt": {"type": "string", "description": "Positive prompt"},
                    "model": {"type": "string", "description": "Model id from list_models (defaults to the best installed image model)"},
                    "variant": {"type": "string", "description": "Variant id from list_models (defaults to the first installed variant)"},
                    "mode": {"type": "string", "enum": ["t2i", "i2i", "sheet", "inpaint", "upscale"], "description": "Default t2i (text-to-image), or i2i (image-to-image) when 'image' is given. sheet = character reference sheet from one image"},
                    "image": {"type": "string", "description": "Absolute path of an input image (image-to-image, inpaint, upscale)"},
                    "mask": {"type": "string", "description": "Absolute path of a mask image for inpaint (white = repaint)"},
                    "aspect": {"type": "string", "description": "Aspect ratio such as 1:1, 16:9, 9:16, 4:3, 3:4"},
                    "resolution": {"type": "string", "description": "Resolution tier id from list_models (e.g. 1.0 or 1.5)"},
                    "count": {"type": "integer", "minimum": 1, "maximum": 4, "description": "Number of images (default 1)"},
                    "seed": {"type": "integer", "description": "Seed; omit for random"},
                    "steps": {"type": "integer", "description": "Sampling steps; omit for model default"},
                    "negative": {"type": "string", "description": "Negative prompt (only if the model supports it)"},
                    "loras": {"type": "array", "items": {"type": "object", "properties": {"filename": {"type": "string"}, "strength": {"type": "number"}}, "required": ["filename"]}},
                    "wait": {"type": "boolean", "description": "Wait for the result (default true). If false returns a prompt_id for wait_for_generation."},
                    "timeout_seconds": {"type": "number", "description": "Max wait time (default 900)"}
                },
                "required": ["prompt"],
                "additionalProperties": false
            }
        },
        {
            "name": "generate_video",
            "description": "Generate a video with sound locally with Higgscraft (LTX-2.5 Distilled, MiniMax H3, Pika H3 Flex) on the local ComfyUI. Modes: text-to-video (t2v), image-to-video (i2v, first frame), first-last-frame (flf2v), reference (ref, character/object/scene/audio references). Returns the saved mp4 path when wait=true (default).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "prompt": {"type": "string", "description": "Prose description of the shot: subject, action, camera, lighting and sound/music. For reference mode, describe references as 'Image 1', 'Image 2', …"},
                    "model": {"type": "string", "description": "Model id from list_models (defaults to LTX-2.5 Distilled)"},
                    "variant": {"type": "string", "description": "Variant id from list_models (defaults to the first installed variant supporting the mode)"},
                    "mode": {"type": "string", "enum": ["t2v", "i2v", "flf2v", "ref"], "description": "Defaults from the given inputs: ref_images/videos/audios → ref, last_frame → flf2v, image → i2v, otherwise t2v"},
                    "image": {"type": "string", "description": "Absolute path of the first-frame image (i2v, flf2v)"},
                    "last_frame": {"type": "string", "description": "Absolute path of the last-frame image (flf2v)"},
                    "ref_images": {"type": "array", "items": {"type": "string"}, "description": "Absolute paths of reference images (ref mode)"},
                    "ref_videos": {"type": "array", "items": {"type": "string"}, "description": "Absolute paths of reference videos (ref mode)"},
                    "ref_audios": {"type": "array", "items": {"type": "string"}, "description": "Absolute paths of reference audio files (ref mode)"},
                    "aspect": {"type": "string", "description": "16:9, 9:16 or 1:1"},
                    "resolution": {"type": "string", "description": "Resolution tier id from list_models (e.g. 480p, 720p)"},
                    "duration": {"type": "number", "description": "Clip length in seconds (clamped/snapped to the model's allowed values, e.g. LTX 3-20 s, MiniMax 5/8/10/15 s)"},
                    "seed": {"type": "integer", "description": "Seed; omit for random"},
                    "steps": {"type": "integer", "description": "Sampling steps; omit for model default"},
                    "negative": {"type": "string", "description": "Negative prompt (only if the model supports it)"},
                    "loras": {"type": "array", "items": {"type": "object", "properties": {"filename": {"type": "string"}, "strength": {"type": "number"}}, "required": ["filename"]}},
                    "wait": {"type": "boolean", "description": "Wait for the result (default true). If false returns a prompt_id for wait_for_generation."},
                    "timeout_seconds": {"type": "number", "description": "Max wait time (default 2400)"}
                },
                "required": ["prompt"],
                "additionalProperties": false
            }
        },
        {
            "name": "engine_status",
            "description": "Check whether the local ComfyUI engine is reachable, how many jobs are running/queued, and which models are available.",
            "inputSchema": {"type": "object", "properties": {}, "additionalProperties": false}
        },
        {
            "name": "wait_for_generation",
            "description": "Wait for a previously started generation (prompt_id) to finish and return its output file paths.",
            "inputSchema": {"type": "object", "properties": {"prompt_id": {"type": "string"}, "timeout_seconds": {"type": "number"}}, "required": ["prompt_id"], "additionalProperties": false}
        },
        {
            "name": "cancel_generation",
            "description": "Interrupt the running ComfyUI generation and/or remove queued prompts.",
            "inputSchema": {"type": "object", "properties": {"prompt_id": {"type": "string", "description": "Prompt id to cancel"}, "all": {"type": "boolean", "description": "Cancel everything running and queued"}}, "additionalProperties": false}
        }
    ])
}

async fn run_tool(state: &Arc<AppState>, name: &str, args: &Value, progress: Option<Progress>) -> Result<Value, String> {
    match name {
        "list_models" => list_models(state, args),
        "generate_image" => tool_generate_image(state, args, progress.as_ref()).await,
        "generate_video" => tool_generate_video(state, args, progress.as_ref()).await,
        "engine_status" => tool_engine_status(state).await,
        "wait_for_generation" => tool_wait_for_generation(state, args, progress.as_ref()).await,
        "cancel_generation" => tool_cancel_generation(state, args).await,
        other => Err(format!("Unknown tool: {}", other)),
    }
}

/* ------------------------------------------------------------------ main loop */

#[tokio::main]
async fn main() {
    let state = build_state();
    let out: Out = Arc::new(Mutex::new(std::io::stdout()));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    std::thread::spawn(move || {
        let stdin = std::io::stdin();
        for line in stdin.lock().lines() {
            match line {
                Ok(l) => {
                    if !l.trim().is_empty() && tx.send(l).is_err() {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    });
    log(format!("{} {} ready (stdio)", SERVER_NAME, SERVER_VERSION));
    while let Some(line) = rx.recv().await {
        let msg: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(e) => {
                send(&out, json!({"jsonrpc": "2.0", "id": Value::Null, "error": {"code": -32700, "message": format!("Parse error: {}", e)}}));
                continue;
            }
        };
        let id = msg.get("id").cloned();
        let method = msg.get("method").and_then(|m| m.as_str()).unwrap_or("").to_string();
        let params = msg.get("params").cloned().unwrap_or_else(|| json!({}));
        // notifications (no id) never get a response
        let Some(id) = id else {
            if method == "notifications/cancelled" {
                log("client cancelled a request");
            }
            continue;
        };
        match method.as_str() {
            "initialize" => {
                let requested = params.get("protocolVersion").and_then(|x| x.as_str()).unwrap_or("");
                let version = if KNOWN_PROTOCOLS.contains(&requested) { requested } else { KNOWN_PROTOCOLS[0] };
                send_result(
                    &out,
                    &id,
                    json!({
                        "protocolVersion": version,
                        "capabilities": {"tools": {"listChanged": false}},
                        "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
                        "instructions": "Higgscraft generates images and videos locally on this PC with ComfyUI. Call list_models to see installed models, then generate_image or generate_video with a prose prompt. Output files are saved to the Higgscraft media folder and their absolute paths are returned. Reference images/videos/audios and start/last frames take absolute file paths."
                    }),
                );
            }
            "ping" => send_result(&out, &id, json!({})),
            "tools/list" => send_result(&out, &id, json!({"tools": tools()})),
            "tools/call" => {
                let tool_name = params.get("name").and_then(|x| x.as_str()).unwrap_or("").to_string();
                let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
                let token = params.pointer("/_meta/progressToken").cloned();
                let out2 = out.clone();
                let state2 = state.clone();
                tokio::spawn(async move {
                    let progress = token.map(|t| Progress { token: t, out: out2.clone() });
                    match run_tool(&state2, &tool_name, &args, progress).await {
                        Ok(v) => {
                            let text = serde_json::to_string_pretty(&v).unwrap_or_else(|_| v.to_string());
                            send_result(&out2, &id, json!({"content": [{"type": "text", "text": text}], "structuredContent": v, "isError": false}));
                        }
                        Err(e) => {
                            log(format!("tool {} failed: {}", tool_name, e));
                            send_result(&out2, &id, json!({"content": [{"type": "text", "text": format!("Error: {}", e)}], "isError": true}));
                        }
                    }
                });
            }
            other => send_error(&out, &id, -32601, &format!("Method not found: {}", other)),
        }
    }
}
