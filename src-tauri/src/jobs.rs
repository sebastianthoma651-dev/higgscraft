use crate::errors::{translate, translate_validation, Translated};
use crate::recipes::{build_workflow, find_file_in_dirs, find_recipe, plan, GenParams, InputRef, LoraSel};
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::Emitter;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct MediaFile {
    pub filename: String,
    pub subfolder: String,
    /// absolute path of the copy inside the app media folder
    pub path: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Job {
    pub id: String,
    pub recipe_id: String,
    pub recipe_name: String,
    pub variant_id: String,
    pub mode: String,
    pub prompt: String,
    pub negative: String,
    pub aspect: String,
    pub resolution: String,
    pub duration: f64,
    pub seed: i64,
    pub steps: Option<i64>,
    pub loras: Vec<LoraSel>,
    pub width: u32,
    pub height: u32,
    pub frames: u32,
    pub fps: u32,
    /// queued | running | done | error | cancelled
    pub status: String,
    pub progress: f64,
    pub stage: String,
    pub prompt_id: Option<String>,
    pub created_at: String,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    pub duration_ms: Option<i64>,
    pub error: Option<Translated>,
    pub files: Vec<MediaFile>,
    /// local preview of the input image, if any
    pub input_preview: Option<String>,
    pub compare_group: Option<String>,
    pub preset: Option<String>,
    /// the exact parameters for "reuse settings"
    pub params_json: Value,
    /// the submitted API workflow (for "open in ComfyUI" / debugging)
    #[serde(default)]
    pub workflow: Option<Value>,
}

pub fn emit_job(state: &AppState, job: &Job) {
    if let Some(app) = state.app.lock().unwrap().as_ref() {
        let _ = app.emit("job-update", job);
    }
}

pub fn emit_jobs(state: &AppState) {
    if let Some(app) = state.app.lock().unwrap().as_ref() {
        let jobs = state.jobs.lock().unwrap().clone();
        let _ = app.emit("jobs-changed", jobs);
    }
}

pub fn save_history(state: &AppState) {
    let jobs = state.jobs.lock().unwrap();
    let mut finished: Vec<&Job> = jobs.iter().filter(|j| j.status != "queued" && j.status != "running").collect();
    finished.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    finished.truncate(300);
    let val: Vec<Job> = finished.into_iter().cloned().collect();
    let _ = std::fs::write(&state.history_path, serde_json::to_string(&val).unwrap_or_default());
}

pub fn load_history(state: &AppState) {
    if let Ok(text) = std::fs::read_to_string(&state.history_path) {
        if let Ok(list) = serde_json::from_str::<Vec<Job>>(&text) {
            let mut jobs = state.jobs.lock().unwrap();
            for mut j in list {
                if j.status == "running" || j.status == "queued" {
                    j.status = "cancelled".into();
                    j.stage = "Durch Neustart unterbrochen".into();
                }
                jobs.push(j);
            }
        }
    }
}

async fn save_input_preview(state: &AppState, job_id: &str, path: &str) -> Option<String> {
    let p = std::path::Path::new(path);
    let ext = p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_else(|| "png".into());
    let lower = ext.as_str();
    if lower == "mp4" || lower == "webm" || lower == "mov" || lower == "wav" || lower == "mp3" || lower == "flac" || lower == "ogg" {
        return None;
    }
    let data = std::fs::read(p).ok()?;
    let _ = std::fs::create_dir_all(&state.media_dir);
    let dest = state.media_dir.join(format!("input_{}.{}", job_id, ext));
    std::fs::write(&dest, data).ok()?;
    Some(dest.to_string_lossy().to_string())
}

/// Creates a job, uploads its input files and queues it. Returns the new job.
pub async fn create_job(state: Arc<AppState>, params: GenParams, preset: Option<String>, compare_group: Option<String>) -> Result<Job, String> {
    let recipe = find_recipe(&state, &params.recipe_id).ok_or_else(|| format!("Modell {} nicht gefunden", params.recipe_id))?;
    let planned = plan(&recipe, &params, &params.variant_id)?;
    // files present?
    let dirs = state.model_dirs();
    let variant = recipe["variants"].as_array().and_then(|a| a.iter().find(|v| v["id"].as_str() == Some(params.variant_id.as_str()))).cloned().ok_or("Variante nicht gefunden")?;
    let mut missing: Vec<String> = Vec::new();
    if let Some(roles) = variant["roles"].as_object() {
        for (fk, role) in roles {
            if role.is_null() {
                continue;
            }
            let f = &recipe["files"][fk];
            let folder = f["folder"].as_str().unwrap_or("");
            let filename = f["filename"].as_str().unwrap_or("");
            if find_file_in_dirs(&dirs, folder, filename).is_none() {
                missing.push(f["title"].as_str().unwrap_or(filename).to_string());
            }
        }
    }
    if !missing.is_empty() {
        return Err(format!("Für diese Variante fehlen noch Dateien: {}. Öffne „Modelle“ und lade sie herunter.", missing.join(", ")));
    }
    let st = state.comfy.status.lock().unwrap().clone();
    if st.state != "running" && st.state != "external" {
        return Err("ComfyUI läuft nicht. Starte die Engine in den Einstellungen oder warte einen Moment.".into());
    }
    let obj = crate::comfy::object_info(&state.client, state.port()).await.ok();

    // required custom nodes
    if let Some(nodes) = variant["requires_nodes"].as_array() {
        if let Some(o) = &obj {
            for n in nodes {
                let name = n.as_str().unwrap_or("");
                if !name.is_empty() && o.get(name).is_none() {
                    return Err(format!("Der Knoten „{}“ fehlt in ComfyUI. Installiere das Custom-Node-Paket auf der Modellseite.", name));
                }
            }
        }
    }
    // extra requirements of the chosen mode (e.g. "reference" needs the MSR LoRA and plugin)
    let full_mode = match params.mode.as_str() {
        "t2v" => "text-to-video",
        "i2v" => "image-to-video",
        "flf2v" => "first-last-frame",
        "ref" => "reference",
        o => o,
    };
    if let Some(req) = recipe.get("mode_requirements").and_then(|m| m.get(full_mode)) {
        let mut missing_mode: Vec<String> = Vec::new();
        for fk in req["files"].as_array().into_iter().flatten().filter_map(|x| x.as_str()) {
            let f = &recipe["files"][fk];
            let folder = f["folder"].as_str().unwrap_or("");
            let filename = f["filename"].as_str().unwrap_or("");
            if find_file_in_dirs(&dirs, folder, filename).is_none() {
                missing_mode.push(f["title"].as_str().unwrap_or(filename).to_string());
            }
        }
        if !missing_mode.is_empty() {
            return Err(format!("Für diesen Modus fehlen noch Dateien: {}. Öffne „Modelle“ und lade sie herunter.", missing_mode.join(", ")));
        }
        if let Some(o) = &obj {
            for n in req["nodes"].as_array().into_iter().flatten().filter_map(|x| x.as_str()) {
                if o.get(n).is_none() {
                    return Err(format!("Der Knoten „{}“ fehlt in ComfyUI. Installiere das Custom-Node-Paket auf der Modellseite.", n));
                }
            }
        }
    }

    // upload inputs
    let mut uploaded: HashMap<String, String> = HashMap::new();
    let mut preview: Option<String> = None;
    let job_id = uuid::Uuid::new_v4().to_string();
    if planned.workflow_set == "ref" {
        for (i, ir) in params.ref_images.iter().enumerate() {
            if let Some(n) = upload_input(&state, ir).await? {
                uploaded.insert(format!("ref_images:{}", i), n);
                if preview.is_none() {
                    if let Some(p) = &ir.path {
                        preview = save_input_preview(&state, &job_id, p).await;
                    }
                }
            }
        }
        for (i, ir) in params.ref_videos.iter().enumerate() {
            if let Some(n) = upload_input(&state, ir).await? {
                uploaded.insert(format!("ref_videos:{}", i), n);
            }
        }
        for (i, ir) in params.ref_audios.iter().enumerate() {
            if let Some(n) = upload_input(&state, ir).await? {
                uploaded.insert(format!("ref_audios:{}", i), n);
            }
        }
    } else {
        if let Some(ir) = &params.image {
            if let Some(n) = upload_input(&state, ir).await? {
                uploaded.insert("first_frame".into(), n.clone());
                if matches!(params.mode.as_str(), "i2v" | "i2i" | "sheet" | "inpaint" | "upscale") {
                    uploaded.insert("image".into(), n);
                }
                if let Some(p) = &ir.path {
                    preview = save_input_preview(&state, &job_id, p).await;
                }
            }
        }
        if let Some(ir) = &params.last_frame {
            if let Some(n) = upload_input(&state, ir).await? {
                uploaded.insert("last_frame".into(), n);
            }
        }
        if let Some(ir) = &params.mask {
            if let Some(n) = upload_input(&state, ir).await? {
                uploaded.insert("mask".into(), n);
            }
        }
    }

    let workflow = build_workflow(&recipe, &params, &planned, &uploaded)?;
    let job = Job {
        id: job_id.clone(),
        recipe_id: params.recipe_id.clone(),
        recipe_name: recipe["name"].as_str().unwrap_or("").to_string(),
        variant_id: params.variant_id.clone(),
        mode: params.mode.clone(),
        prompt: params.prompt.clone(),
        negative: params.negative.clone().unwrap_or_default(),
        aspect: params.aspect.clone(),
        resolution: params.resolution.clone(),
        duration: params.duration,
        seed: planned.seed,
        steps: planned.steps,
        loras: params.loras.clone(),
        width: planned.width,
        height: planned.height,
        frames: planned.frames,
        fps: planned.fps,
        status: "queued".into(),
        progress: 0.0,
        stage: "Wartet in der Warteschlange".into(),
        prompt_id: None,
        created_at: crate::util::now_iso(),
        started_at: None,
        finished_at: None,
        duration_ms: None,
        error: None,
        files: Vec::new(),
        input_preview: preview,
        compare_group,
        preset,
        params_json: serde_json::to_value(&params).unwrap_or(Value::Null),
        workflow: Some(workflow),
    };
    state.jobs.lock().unwrap().push(job.clone());
    emit_jobs(&state);
    Ok(job)
}

async fn upload_input(state: &AppState, ir: &InputRef) -> Result<Option<String>, String> {
    // A local file always gets uploaded to ComfyUI's input folder; `name` alone only refers to a file
    // that is already there (e.g. the inpaint brush mask produced by upload_temp_image).
    if let Some(path) = &ir.path {
        if !path.is_empty() {
            return Ok(Some(crate::comfy::upload_image_file(state, path).await?));
        }
    }
    if let Some(name) = &ir.name {
        if !name.is_empty() {
            return Ok(Some(name.clone()));
        }
    }
    Ok(None)
}

fn finalize_failed(state: &AppState, job_id: &str, err: Translated) {
    let mut jobs = state.jobs.lock().unwrap();
    if let Some(j) = jobs.iter_mut().find(|j| j.id == job_id) {
        if j.status != "running" && j.status != "queued" && j.status != "submitting" {
            return;
        }
        j.status = if err.kind == "interrupted" { "cancelled".into() } else { "error".into() };
        j.stage = if err.kind == "interrupted" { "Abgebrochen".into() } else { "Fehler".into() };
        j.finished_at = Some(crate::util::now_iso());
        j.error = Some(err.clone());
        let jc = j.clone();
        drop(jobs);
        emit_job(state, &jc);
        save_history(state);
        emit_jobs(state);
    }
}

async fn finalize_success(state: &Arc<AppState>, job_id: &str, entry: &Value) {
    let prompt_id = entry.get("prompt_id").or_else(|| entry.pointer("/prompt/1")).and_then(|x| x.as_str());
    let _ = prompt_id;
    let started = {
        let jobs = state.jobs.lock().unwrap();
        jobs.iter().find(|j| j.id == job_id).map(|j| (j.started_at.clone(), j.status.clone()))
    };
    if started.as_ref().map(|(_, s)| s != "running").unwrap_or(true) {
        return;
    }
    let port = state.port();
    let mut files: Vec<MediaFile> = Vec::new();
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
            for (i, (filename, subfolder, kind)) in collect.iter().enumerate() {
                match crate::comfy::fetch_view(&state.client, port, filename, subfolder, kind).await {
                    Ok(bytes) => {
                        let ext = crate::util::media_ext(filename);
                        let dest = state.media_dir.join(format!("{}_{}.{}", job_id, i, ext));
                        if std::fs::write(&dest, &bytes).is_ok() {
                            files.push(MediaFile { filename: filename.clone(), subfolder: subfolder.clone(), path: dest.to_string_lossy().to_string() });
                        }
                    }
                    Err(e) => state.push_log(format!("Ausgabedatei {} konnte nicht geholt werden: {}", filename, e)),
                }
            }
        }
    }
    let mut jobs = state.jobs.lock().unwrap();
    if let Some(j) = jobs.iter_mut().find(|j| j.id == job_id) {
        if j.status != "running" {
            return;
        }
        j.status = "done".into();
        j.progress = 1.0;
        j.stage = "Fertig".into();
        j.finished_at = Some(crate::util::now_iso());
        j.finished_at = Some(crate::util::now_iso());
        if let (Some(s), Some(f)) = (&j.started_at, &j.finished_at) {
            if let (Ok(sd), Ok(fd)) = (chrono::DateTime::parse_from_rfc3339(s), chrono::DateTime::parse_from_rfc3339(f)) {
                j.duration_ms = Some((fd - sd).num_milliseconds().max(0));
            }
        }
        j.files = files;
        if j.files.is_empty() {
            j.status = "error".into();
            j.stage = "Fehler".into();
            j.error = Some(Translated {
                kind: "generic".into(),
                title: "Keine Ausgabedatei erhalten".into(),
                message: "ComfyUI hat den Auftrag abgeschlossen, aber keine Datei zurückgeliefert.".into(),
                fix: "Öffne das Protokoll und prüfe, ob der Speichern-Knoten im Workflow vorhanden ist.".into(),
                raw: String::new(),
                missing_node: None,
            });
        }
        let jc = j.clone();
        drop(jobs);
        emit_job(state, &jc);
        save_history(state);
        emit_jobs(state);
    }
}

fn find_running(state: &AppState) -> Option<Job> {
    let jobs = state.jobs.lock().unwrap();
    jobs.iter().find(|j| j.status == "running").cloned()
}

async fn poll_running(state: &Arc<AppState>) {
    let running = match find_running(state) {
        Some(j) => j,
        None => return,
    };
    let pid = match &running.prompt_id {
        Some(p) => p.clone(),
        None => return,
    };
    let port = state.port();
    match crate::comfy::get_json(&state.client, port, &format!("/api/history/{}", pid)).await {
        Ok(hist) => {
            if let Some(entry) = hist.get(&pid) {
                let status_str = entry.pointer("/status/status_str").and_then(|x| x.as_str()).unwrap_or("success");
                if status_str == "error" {
                    let mut err: Option<Translated> = None;
                    if let Some(msgs) = entry.pointer("/status/messages").and_then(|x| x.as_array()) {
                        for m in msgs {
                            if m.get(0).and_then(|x| x.as_str()) == Some("execution_error") {
                                let d = &m[1];
                                let tb = d.get("traceback").and_then(|x| x.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect::<Vec<_>>().join("")).unwrap_or_default();
                                err = Some(translate(
                                    d.get("node_type").and_then(|x| x.as_str()).unwrap_or(""),
                                    d.get("exception_type").and_then(|x| x.as_str()).unwrap_or(""),
                                    d.get("exception_message").and_then(|x| x.as_str()).unwrap_or(""),
                                    &tb,
                                ));
                            }
                        }
                    }
                    let e = err.unwrap_or_else(|| translate("", "", "Unbekannter Fehler", ""));
                    finalize_failed(state, &running.id, e);
                } else {
                    finalize_success(state, &running.id, entry).await;
                }
            }
        }
        Err(e) => {
            // engine may have been stopped or restarted mid-run
            if crate::comfy::stats_ok(&state.client, port).await {
                return;
            }
            state.push_log(format!("Engine nicht erreichbar während Auftrag: {}", e));
            let _ = e;
        }
    }
}

/// Background dispatcher: submits queued jobs one at a time and polls results.
pub fn spawn_dispatcher(state: Arc<AppState>) {
    tauri::async_runtime::spawn(async move {
        let mut last_poll = Instant::now() - Duration::from_secs(10);
        let mut last_engine_check = Instant::now() - Duration::from_secs(10);
        let mut engine_up = false;
        loop {
            tokio::time::sleep(Duration::from_millis(350)).await;
            if last_engine_check.elapsed() > Duration::from_secs(3) {
                last_engine_check = Instant::now();
                engine_up = crate::comfy::stats_ok(&state.client, state.port()).await;
                if engine_up {
                    match crate::comfy::refresh_status(state.clone()).await {
                        st if st.state == "external" || st.state == "running" => {}
                        _ => {}
                    }
                }
            }
            let running = find_running(&state);
            if let Some(_j) = running {
                if last_poll.elapsed() > Duration::from_millis(1200) {
                    last_poll = Instant::now();
                    if engine_up {
                        poll_running(&state).await;
                    }
                }
                continue;
            }
            if !engine_up {
                continue;
            }
            // start next queued job (FIFO by created_at)
            let next = {
                let mut jobs = state.jobs.lock().unwrap();
                let mut idx: Option<usize> = None;
                for (i, j) in jobs.iter().enumerate() {
                    if j.status == "queued" {
                        if let Some(cur) = idx {
                            if j.created_at < jobs[cur].created_at {
                                idx = Some(i);
                            }
                        } else {
                            idx = Some(i);
                        }
                    }
                }
                idx.map(|i| {
                    jobs[i].status = "submitting".into();
                    jobs[i].clone()
                })
            };
            let job = match next {
                Some(j) => j,
                None => continue,
            };
            let port = state.port();
            let workflow = match &job.workflow {
                Some(w) => w.clone(),
                None => {
                    finalize_failed(&state, &job.id, translate("", "", "Workflow fehlt", ""));
                    continue;
                }
            };
            let body = serde_json::json!({"prompt": workflow, "client_id": "higgscraft"});
            match crate::comfy::post_json(&state.client, port, "/api/prompt", &body).await {
                Ok((code, val)) if code == 200 => {
                    let pid = val.get("prompt_id").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    let mut jobs = state.jobs.lock().unwrap();
                    if let Some(j) = jobs.iter_mut().find(|j| j.id == job.id) {
                        if j.status == "submitting" {
                            j.status = "running".into();
                            j.prompt_id = Some(pid);
                            j.started_at = Some(crate::util::now_iso());
                            j.stage = "Wird vorbereitet …".into();
                        }
                        let jc = j.clone();
                        drop(jobs);
                        emit_job(&state, &jc);
                        emit_jobs(&state);
                    }
                }
                Ok((code, val)) => {
                    let obj = crate::comfy::object_info(&state.client, port).await.ok();
                    let err = translate_validation(&val, &workflow, obj.as_ref());
                    state.push_log(format!("Auftrag abgelehnt (HTTP {}): {}", code, err.message));
                    let _ = code;
                    finalize_failed(&state, &job.id, err);
                }
                Err(e) => {
                    finalize_failed(&state, &job.id, translate("", "Verbindungsfehler", &e, ""));
                }
            }
        }
    });
}

/// Background WebSocket listener for live progress and immediate error events.
pub fn spawn_ws(state: Arc<AppState>) {
    tauri::async_runtime::spawn(async move {
        loop {
            let port = state.port();
            if !crate::comfy::stats_ok(&state.client, port).await {
                tokio::time::sleep(Duration::from_secs(1)).await;
                continue;
            }
            let url = format!("ws://127.0.0.1:{}/ws?clientId=higgscraft", port);
            let conn = tokio_tungstenite::connect_async(url).await;
            let (mut ws, _) = match conn {
                Ok(c) => c,
                Err(_) => {
                    tokio::time::sleep(Duration::from_secs(1)).await;
                    continue;
                }
            };
            use futures_util::StreamExt;
            let mut last_progress_emit = Instant::now() - Duration::from_secs(1);
            let mut progress_val: Option<(String, f64, String)> = None;
            let mut last_progress_store = Instant::now() - Duration::from_secs(1);
            let mut last_preview_emit = Instant::now() - Duration::from_secs(1);
            while let Some(msg) = ws.next().await {
                let msg = match msg {
                    Ok(m) => m,
                    Err(_) => break,
                };
                let text = match msg {
                    tokio_tungstenite::tungstenite::Message::Text(t) => t.to_string(),
                    tokio_tungstenite::tungstenite::Message::Binary(b) => {
                        // ComfyUI binary frame: 4-byte big-endian event type + payload. Type 1 = live preview image (JPEG/PNG).
                        if b.len() > 8 && u32::from_be_bytes([b[0], b[1], b[2], b[3]]) == 1 && last_preview_emit.elapsed() > Duration::from_millis(120) {
                            last_preview_emit = Instant::now();
                            use base64::Engine;
                            let mime = if b[4] == 0x89 { "image/png" } else { "image/jpeg" };
                            let data = format!("data:{};base64,{}", mime, base64::engine::general_purpose::STANDARD.encode(&b[4..]));
                            if let Some(app) = state.app.lock().unwrap().as_ref() {
                                let _ = app.emit("job-preview", serde_json::json!({ "data": data, "ts": chrono::Utc::now().timestamp_millis() }));
                            }
                        }
                        continue;
                    }
                    tokio_tungstenite::tungstenite::Message::Close(_) => break,
                    _ => continue,
                };
                let v: Value = match serde_json::from_str(&text) {
                    Ok(v) => v,
                    Err(_) => continue,
                };
                let ty = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
                let data = v.get("data").cloned().unwrap_or(Value::Null);
                match ty {
                    "progress" => {
                        let pid = data.get("prompt_id").and_then(|x| x.as_str()).unwrap_or("").to_string();
                        let val = data.get("value").and_then(|x| x.as_f64()).unwrap_or(0.0);
                        let max = data.get("max").and_then(|x| x.as_f64()).unwrap_or(1.0).max(1.0);
                        let frac = (val / max).clamp(0.0, 1.0) * 0.97;
                        progress_val = Some((pid, frac, format!("Schritt {}/{}", val as i64, max as i64)));
                        if last_progress_store.elapsed() > Duration::from_millis(250) {
                            last_progress_store = Instant::now();
                            if let Some((pid, frac, stage)) = progress_val.clone() {
                                let mut jobs = state.jobs.lock().unwrap();
                                if let Some(j) = jobs.iter_mut().find(|j| j.status == "running" && j.prompt_id.as_deref() == Some(pid.as_str())) {
                                    j.progress = j.progress.max(frac);
                                    j.stage = stage;
                                }
                            }
                        }
                    }
                    "execution_start" => {
                        let pid = data.get("prompt_id").and_then(|x| x.as_str()).unwrap_or("");
                        let mut jobs = state.jobs.lock().unwrap();
                        if let Some(j) = jobs.iter_mut().find(|j| j.status == "running" && j.prompt_id.as_deref() == Some(pid)) {
                            j.stage = "Modell wird geladen …".into();
                        }
                    }
                    "execution_error" => {
                        let pid = data.get("prompt_id").and_then(|x| x.as_str()).unwrap_or("");
                        let tb = data.get("traceback").and_then(|x| x.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect::<Vec<_>>().join("")).unwrap_or_default();
                        let err = translate(
                            data.get("node_type").and_then(|x| x.as_str()).unwrap_or(""),
                            data.get("exception_type").and_then(|x| x.as_str()).unwrap_or(""),
                            data.get("exception_message").and_then(|x| x.as_str()).unwrap_or(""),
                            &tb,
                        );
                        let jid = { state.jobs.lock().unwrap().iter().find(|j| j.status == "running" && j.prompt_id.as_deref() == Some(pid)).map(|j| j.id.clone()) };
                        if let Some(id) = jid {
                            finalize_failed(&state, &id, err);
                        }
                    }
                    "execution_interrupted" => {
                        let pid = data.get("prompt_id").and_then(|x| x.as_str()).unwrap_or("");
                        let jid = { state.jobs.lock().unwrap().iter().find(|j| j.status == "running" && j.prompt_id.as_deref() == Some(pid)).map(|j| j.id.clone()) };
                        if let Some(id) = jid {
                            finalize_failed(&state, &id, translate("", "InterruptProcessingException", "Der Auftrag wurde abgebrochen.", ""));
                        }
                    }
                    "execution_success" => {
                        let pid = data.get("prompt_id").and_then(|x| x.as_str()).unwrap_or("").to_string();
                        let jid = { state.jobs.lock().unwrap().iter().find(|j| j.status == "running" && j.prompt_id.as_deref() == Some(pid.as_str())).map(|j| j.id.clone()) };
                        if let Some(id) = jid {
                            let st2 = state.clone();
                            tokio::spawn(async move {
                                // give ComfyUI a moment to flush outputs, then finalize
                                tokio::time::sleep(Duration::from_millis(200)).await;
                                let p = st2.port();
                                if let Ok(hist) = crate::comfy::get_json(&st2.client, p, &format!("/api/history/{}", pid)).await {
                                    if let Some(entry) = hist.get(&pid) {
                                        finalize_success(&st2, &id, entry).await;
                                    }
                                }
                            });
                        }
                    }
                    _ => {}
                }
                if let Some((pid, frac, stage)) = progress_val.clone() {
                    if last_progress_emit.elapsed() > Duration::from_millis(150) {
                        last_progress_emit = Instant::now();
                        let jobs = state.jobs.lock().unwrap();
                        if let Some(j) = jobs.iter().find(|j| j.status == "running" && j.prompt_id.as_deref() == Some(pid.as_str())) {
                            let mut jc = j.clone();
                            jc.progress = jc.progress.max(frac);
                            jc.stage = stage;
                            drop(jobs);
                            emit_job(&state, &jc);
                        }
                    }
                }
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    });
}

pub async fn cancel_job(state: Arc<AppState>, job_id: &str) -> Result<(), String> {
    let job = { state.jobs.lock().unwrap().iter().find(|j| j.id == job_id).cloned() };
    let job = match job {
        Some(j) => j,
        None => return Err("Auftrag nicht gefunden".into()),
    };
    let port = state.port();
    match job.status.as_str() {
        "queued" => {
            let mut jobs = state.jobs.lock().unwrap();
            if let Some(j) = jobs.iter_mut().find(|j| j.id == job_id) {
                j.status = "cancelled".into();
                j.stage = "Abgebrochen".into();
                j.finished_at = Some(crate::util::now_iso());
                let jc = j.clone();
                drop(jobs);
                emit_job(&state, &jc);
                save_history(&state);
                emit_jobs(&state);
            }
            Ok(())
        }
        "submitting" => {
            let mut jobs = state.jobs.lock().unwrap();
            if let Some(j) = jobs.iter_mut().find(|j| j.id == job_id) {
                j.status = "cancelled".into();
                j.stage = "Abgebrochen".into();
                j.finished_at = Some(crate::util::now_iso());
                let jc = j.clone();
                drop(jobs);
                emit_job(&state, &jc);
                save_history(&state);
                emit_jobs(&state);
            }
            Ok(())
        }
        "running" => {
            if let Some(pid) = &job.prompt_id {
                // if it is still pending in ComfyUI's queue, delete it there; otherwise interrupt the running one
                let _ = crate::comfy::queue_delete(&state.client, port, vec![pid.clone()]).await;
            }
            match crate::comfy::interrupt(&state.client, port).await {
                Ok(_) => {
                    // mark immediately; the WS "execution_interrupted" event becomes a no-op afterwards
                    tokio::time::sleep(Duration::from_millis(300)).await;
                    let still = find_running(&state).map(|j| j.id == job_id).unwrap_or(false);
                    if still {
                        finalize_failed(&state, job_id, translate("", "InterruptProcessingException", "Der Auftrag wurde abgebrochen.", ""));
                    }
                    Ok(())
                }
                Err(e) => Err(e),
            }
        }
        _ => Err("Dieser Auftrag ist bereits abgeschlossen.".into()),
    }
}
