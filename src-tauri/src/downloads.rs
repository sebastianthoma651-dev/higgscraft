use crate::recipes::find_file_in_dirs;
use crate::state::{AppState, DlControl};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::Emitter;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct DownloadItem {
    pub id: String,
    pub file_key: String,
    pub recipe_id: String,
    pub title: String,
    pub url: String,
    pub sha256: String,
    pub size: u64,
    pub folder: String,
    pub filename: String,
    /// queued | running | verifying | done | skipped | paused | cancelled | error
    pub status: String,
    pub downloaded: u64,
    pub speed_bps: f64,
    pub error: Option<String>,
    pub target: String,
    /// marker for post-processing, e.g. "custom" (inspect + register as custom LoRA after download)
    pub tag: Option<String>,
    pub meta: Option<Value>,
    pub connections: u32,
}

fn emit_downloads(state: &AppState) {
    if let Some(app) = state.app.lock().unwrap().as_ref() {
        let list = state.downloads.lock().unwrap().clone();
        let _ = app.emit("downloads-update", list);
    }
}

pub fn list(state: &AppState) -> Vec<DownloadItem> {
    state.downloads.lock().unwrap().clone()
}

fn update<F: FnOnce(&mut DownloadItem)>(state: &AppState, id: &str, f: F) {
    let mut d = state.downloads.lock().unwrap();
    if let Some(it) = d.iter_mut().find(|i| i.id == id) {
        f(it);
    }
}

fn final_exists_elsewhere(state: &AppState, folder: &str, filename: &str, size: u64) -> Option<PathBuf> {
    let dirs = state.model_dirs();
    if let Some(p) = find_file_in_dirs(&dirs, folder, filename) {
        let actual = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
        if size == 0 || actual == size {
            return Some(p);
        }
    }
    let t = state.download_dir().join(folder).join(filename);
    if t.is_file() {
        let actual = std::fs::metadata(&t).map(|m| m.len()).unwrap_or(0);
        if size == 0 || actual == size {
            return Some(t);
        }
    }
    None
}

pub fn enqueue(state: &Arc<AppState>, item: DownloadItem) -> DownloadItem {
    // never download a file twice: skip when the exact file is already in a model folder
    if let Some(existing) = final_exists_elsewhere(state, &item.folder, &item.filename, item.size) {
        let mut it = item.clone();
        it.status = "skipped".into();
        it.downloaded = item.size;
        it.target = existing.to_string_lossy().to_string();
        let mut d = state.downloads.lock().unwrap();
        if let Some(prev) = d.iter().find(|i| i.target == it.target && i.file_key == it.file_key && matches!(i.status.as_str(), "done" | "skipped" | "running" | "queued" | "verifying" | "paused")) {
            return prev.clone();
        }
        d.insert(0, it.clone());
        drop(d);
        emit_downloads(state);
        return it;
    }
    let mut d = state.downloads.lock().unwrap();
    // already tracked (active or finished) with same target?
    if let Some(prev) = d.iter_mut().find(|i| i.folder == item.folder && i.filename == item.filename && i.url == item.url && matches!(i.status.as_str(), "queued" | "running" | "verifying" | "done" | "paused")) {
        return prev.clone();
    }
    let target = state.download_dir().join(&item.folder).join(&item.filename).to_string_lossy().to_string();
    let mut it = item;
    it.target = target;
    it.status = "queued".into();
    it.downloaded = 0;
    it.error = None;
    it.speed_bps = 0.0;
    d.insert(0, it.clone());
    drop(d);
    emit_downloads(state);
    it
}

pub fn enqueue_recipe_file(state: &Arc<AppState>, recipe_id: &str, file_key: &str) -> Result<DownloadItem, String> {
    let recipe = crate::recipes::find_recipe(state, recipe_id).ok_or("Modell nicht gefunden")?;
    let f = recipe["files"].get(file_key).ok_or("Datei nicht im Rezept")?;
    let item = DownloadItem {
        id: uuid::Uuid::new_v4().to_string(),
        file_key: file_key.to_string(),
        recipe_id: recipe_id.to_string(),
        title: f["title"].as_str().unwrap_or(file_key).to_string(),
        url: f["url"].as_str().unwrap_or("").to_string(),
        sha256: f["sha256"].as_str().unwrap_or("").to_string(),
        size: f["size"].as_u64().unwrap_or(0),
        folder: f["folder"].as_str().unwrap_or("").to_string(),
        filename: f["filename"].as_str().unwrap_or("").to_string(),
        status: "queued".into(),
        downloaded: 0,
        speed_bps: 0.0,
        error: None,
        target: String::new(),
        tag: None,
        meta: Some(serde_json::json!({"recipe_name": recipe["name"], "kind": f["kind"]})),
        connections: 8,
    };
    Ok(enqueue(state, item))
}

pub fn enqueue_recipe_variant(state: &Arc<AppState>, recipe_id: &str, variant_id: &str) -> Result<Vec<DownloadItem>, String> {
    let recipe = crate::recipes::find_recipe(state, recipe_id).ok_or("Modell nicht gefunden")?;
    let variant = recipe["variants"].as_array().and_then(|a| a.iter().find(|v| v["id"].as_str() == Some(variant_id))).ok_or("Variante nicht gefunden")?;
    let dirs = state.model_dirs();
    let mut out = Vec::new();
    if let Some(roles) = variant["roles"].as_object() {
        for (fk, role) in roles {
            if role.is_null() {
                continue;
            }
            let f = &recipe["files"][fk];
            if find_file_in_dirs(&dirs, f["folder"].as_str().unwrap_or(""), f["filename"].as_str().unwrap_or("")).is_some() {
                continue;
            }
            out.push(enqueue_recipe_file(state, recipe_id, fk)?);
        }
    }
    Ok(out)
}

pub fn pause(state: &Arc<AppState>, id: &str) {
    let ctl = state.dl_controls.lock().unwrap().get(id).cloned();
    if let Some(c) = ctl {
        c.paused.store(true, Ordering::SeqCst);
    } else {
        update(state, id, |it| {
            if it.status == "queued" {
                it.status = "paused".into();
            }
        });
    }
    emit_downloads(state);
}

pub fn resume(state: &Arc<AppState>, id: &str) {
    let ctl = state.dl_controls.lock().unwrap().get(id).cloned();
    if let Some(c) = ctl {
        c.paused.store(false, Ordering::SeqCst);
    }
    update(state, id, |it| {
        if it.status == "paused" || it.status == "error" {
            it.status = "queued".into();
            it.error = None;
        }
    });
    emit_downloads(state);
}

pub fn cancel(state: &Arc<AppState>, id: &str) {
    let ctl = state.dl_controls.lock().unwrap().get(id).cloned();
    if let Some(c) = ctl {
        c.cancel.store(true, Ordering::SeqCst);
        c.paused.store(false, Ordering::SeqCst);
    } else {
        update(state, id, |it| {
            if matches!(it.status.as_str(), "queued" | "paused" | "error") {
                it.status = "cancelled".into();
            }
        });
    }
}

pub fn clear_finished(state: &Arc<AppState>) {
    state.downloads.lock().unwrap().retain(|i| !matches!(i.status.as_str(), "done" | "skipped" | "cancelled"));
    emit_downloads(state);
}

pub fn remove_item(state: &Arc<AppState>, id: &str) {
    state.downloads.lock().unwrap().retain(|i| i.id != id || matches!(i.status.as_str(), "running" | "queued" | "verifying" | "paused"));
    emit_downloads(state);
}

fn part_path(final_path: &Path, idx: usize) -> PathBuf {
    PathBuf::from(format!("{}.fwpart{}", final_path.to_string_lossy(), idx))
}

pub fn spawn_pump(state: Arc<AppState>) {
    tauri::async_runtime::spawn(async move {
        let mut last_emit = Instant::now() - Duration::from_secs(1);
        let mut last_tick = Instant::now();
        let mut last_bytes: std::collections::HashMap<String, u64> = std::collections::HashMap::new();
        loop {
            tokio::time::sleep(Duration::from_millis(300)).await;
            let (running, next_id) = {
                let d = state.downloads.lock().unwrap();
                let running = d.iter().filter(|i| matches!(i.status.as_str(), "running" | "verifying")).count();
                let next = d.iter().rev().find(|i| i.status == "queued").map(|i| i.id.clone());
                (running, next)
            };
            if running == 0 {
                if let Some(id) = next_id {
                    update(&state, &id, |it| it.status = "running".into());
                    let ctl = Arc::new(DlControl { cancel: std::sync::atomic::AtomicBool::new(false), paused: std::sync::atomic::AtomicBool::new(false) });
                    state.dl_controls.lock().unwrap().insert(id.clone(), ctl);
                    last_bytes.insert(id.clone(), 0);
                    let st = state.clone();
                    tokio::spawn(async move { run_download(st, id).await; });
                }
            }
            // speed tracking
            let dt = last_tick.elapsed().as_secs_f64();
            if dt > 0.3 {
                last_tick = Instant::now();
                let mut d = state.downloads.lock().unwrap();
                for it in d.iter_mut() {
                    if it.status == "running" {
                        let prev = last_bytes.get(&it.id).copied().unwrap_or(0);
                        let delta = it.downloaded.saturating_sub(prev);
                        let sp = delta as f64 / dt;
                        it.speed_bps = if delta == 0 { it.speed_bps * 0.6 } else { it.speed_bps * 0.4 + sp * 0.6 };
                        last_bytes.insert(it.id.clone(), it.downloaded);
                    }
                }
            }
            if last_emit.elapsed() > Duration::from_millis(450) {
                last_emit = Instant::now();
                emit_downloads(&state);
            }
        }
    });
}

struct Part {
    idx: usize,
    start: u64,
    end: Option<u64>, // inclusive; None = open ended
}

enum PartResult {
    Done,
    Paused,
    Cancelled,
    Failed(String),
}

async fn fetch_part(state: Arc<AppState>, id: String, url: String, token: Option<String>, resumable: bool, part: Part) -> PartResult {
    let final_path = state.downloads.lock().unwrap().iter().find(|i| i.id == id).map(|i| i.target.clone()).unwrap_or_default();
    let ppath = part_path(Path::new(&final_path), part.idx);
    let mut have: u64 = std::fs::metadata(&ppath).map(|m| m.len()).unwrap_or(0);
    if let Some(end) = part.end {
        let len = end - part.start + 1;
        if have > len {
            have = len; // truncate corrupted part
            let _ = std::fs::OpenOptions::new().write(true).open(&ppath).and_then(|f| f.set_len(have));
        }
        if have == len {
            return PartResult::Done;
        }
    }
    let mut attempt = 0;
    loop {
        attempt += 1;
        let mut req = state.client.get(&url).timeout(Duration::from_secs(120));
        if let Some(t) = &token {
            req = req.header("Authorization", format!("Bearer {}", t));
        }
        let want_range = resumable && (part.end.is_some() || have > 0);
        if want_range {
            let end_s = part.end.map(|e| e.to_string()).unwrap_or_default();
            req = req.header("Range", format!("bytes={}-{}", part.start + have, end_s));
        }
        let resp = match req.send().await {
            Ok(r) => r,
            Err(e) => {
                if attempt >= 5 {
                    return PartResult::Failed(format!("Netzwerkfehler: {}", e));
                }
                tokio::time::sleep(Duration::from_secs(2 * attempt)).await;
                continue;
            }
        };
        let status = resp.status();
        if status.as_u16() == 401 || status.as_u16() == 403 {
            let code = status.as_u16();
            let body = resp.text().await.unwrap_or_default();
            if url.contains("huggingface.co") {
                let hint = if crate::settings::hf_token().is_none() {
                    "Diese Datei ist zugangsbeschränkt. Hinterlege in den Einstellungen einen Hugging-Face-Token und akzeptiere die Lizenz auf der Modellseite."
                } else {
                    "Zugriff verweigert. Prüfe, ob du die Lizenz auf der Modellseite akzeptiert hast und der Token gültig ist."
                };
                return PartResult::Failed(format!("{} (HTTP {}) {}", hint, code, body.chars().take(120).collect::<String>()));
            }
            return PartResult::Failed(format!("Zugriff verweigert (HTTP {})", code));
        }
        if !status.is_success() {
            if attempt >= 5 {
                return PartResult::Failed(format!("Server-Fehler HTTP {}", status.as_u16()));
            }
            tokio::time::sleep(Duration::from_secs(2 * attempt)).await;
            continue;
        }
        if want_range && status.as_u16() != 206 {
            // Server ignorierte Range: fortsetzen nicht möglich → von vorn (nur wenn have>0 behandeln wir als Neustart)
            if have > 0 {
                let _ = std::fs::remove_file(&ppath);
                have = 0;
                if part.start > 0 {
                    return PartResult::Failed("Der Server unterstützt kein Fortsetzen von Downloads.".into());
                }
            }
        }
        let mut file = match OpenOptions::new().create(true).append(true).open(&ppath) {
            Ok(f) => f,
            Err(e) => return PartResult::Failed(format!("Zieldatei nicht schreibbar: {}", e)),
        };
        if want_range && status.as_u16() != 206 && have == 0 {
            // full body received; start from 0
        }
        let mut stream = resp.bytes_stream();
        use futures_util::StreamExt;
        let mut failed: Option<String> = None;
        loop {
            let ctl = state.dl_controls.lock().unwrap().get(&id).cloned();
            if let Some(c) = &ctl {
                if c.cancel.load(Ordering::SeqCst) {
                    return PartResult::Cancelled;
                }
                if c.paused.load(Ordering::SeqCst) {
                    return PartResult::Paused;
                }
            }
            let chunk = match tokio::time::timeout(Duration::from_secs(60), stream.next()).await {
                Ok(Some(Ok(b))) => b,
                Ok(Some(Err(e))) => {
                    failed = Some(e.to_string());
                    break;
                }
                Ok(None) => break,
                Err(_) => {
                    failed = Some("Zeitüberschreitung".into());
                    break;
                }
            };
            if let Err(e) = file.write_all(&chunk) {
                return PartResult::Failed(format!("Schreiben fehlgeschlagen: {}", e));
            }
            have += chunk.len() as u64;
            update(&state, &id, |it| it.downloaded += chunk.len() as u64);
        }
        drop(file);
        if let Some(f) = failed {
            if attempt >= 6 {
                return PartResult::Failed(format!("Download unterbrochen: {}", f));
            }
            tokio::time::sleep(Duration::from_secs(2 * attempt)).await;
            continue;
        }
        if let Some(end) = part.end {
            let len = end - part.start + 1;
            if have >= len {
                return PartResult::Done;
            }
            // server closed early; continue from where we are
            if attempt >= 6 {
                return PartResult::Failed("Verbindung wurde wiederholt vorzeitig beendet.".into());
            }
            continue;
        }
        return PartResult::Done;
    }
}

async fn run_download(state: Arc<AppState>, id: String) {
    let item = match state.downloads.lock().unwrap().iter().find(|i| i.id == id).cloned() {
        Some(i) => i,
        None => return,
    };
    let result = do_download(&state, &item).await;
    let _ = result;
    state.dl_controls.lock().unwrap().remove(&id);
    emit_downloads(&state);
}

async fn do_download(state: &Arc<AppState>, item0: &DownloadItem) -> Result<(), String> {
    let id = item0.id.clone();
    let folder = state.download_dir().join(&item0.folder);
    if let Err(e) = std::fs::create_dir_all(&folder) {
        update(state, &id, |it| {
            it.status = "error".into();
            it.error = Some(format!("Zielordner nicht anlegbar: {}", e));
        });
        return Ok(());
    }
    let final_path = folder.join(&item0.filename);
    // already present?
    if final_path.is_file() {
        let len = std::fs::metadata(&final_path).map(|m| m.len()).unwrap_or(0);
        if item0.size == 0 || len == item0.size {
            update(state, &id, |it| {
                it.status = "done".into();
                it.downloaded = len;
                it.size = if it.size == 0 { len } else { it.size };
                it.target = final_path.to_string_lossy().to_string();
            });
            return Ok(());
        }
        update(state, &id, |it| {
            it.status = "error".into();
            it.error = Some(format!("Am Zielort liegt bereits eine Datei „{}“ mit anderer Größe ({:.2} GB statt {:.2} GB). Sie wird nicht überschrieben und nicht gelöscht.", it.filename, len as f64 / 1e9, it.size as f64 / 1e9));
        });
        return Ok(());
    }
    // disk space check (with margin)
    let need_gb = (item0.size as f64 / 1e9) + 0.6;
    if let Some(free) = crate::env::free_gb_for(&folder) {
        if free < need_gb {
            update(state, &id, |it| {
                it.status = "error".into();
                it.error = Some(format!("Nicht genug Speicherplatz auf dem Ziellaufwerk: {:.1} GB frei, {:.1} GB werden benötigt. Wähle in den Einstellungen einen anderen Download-Ordner.", free, need_gb));
            });
            return Ok(());
        }
    }
    let token = if item0.url.contains("huggingface.co") || item0.url.contains("hf.co") {
        crate::settings::hf_token()
    } else if item0.url.contains("civitai.com") {
        crate::settings::civitai_token()
    } else {
        None
    };

    // resume accounting from existing part files
    let n_planned: usize = if item0.size >= 64 * 1024 * 1024 { (item0.connections.max(1) as usize).min(8) } else { 1 };
    let mut already: u64 = 0;
    for i in 0..n_planned {
        already += std::fs::metadata(part_path(&final_path, i)).map(|m| m.len()).unwrap_or(0);
    }

    // probe range support with a tiny range request (also detects token errors early)
    let mut resumable = false;
    if item0.size > 0 {
        let mut req = state.client.get(&item0.url).header("Range", "bytes=0-0").timeout(Duration::from_secs(60));
        if let Some(t) = &token {
            req = req.header("Authorization", format!("Bearer {}", t));
        }
        // the preflight probe is the first network contact: retry short hiccups instead of failing the whole download
        let mut probe = req.send().await;
        for attempt in 1..=3u64 {
            if probe.is_ok() { break; }
            tokio::time::sleep(Duration::from_secs(2 * attempt)).await;
            let mut req = state.client.get(&item0.url).header("Range", "bytes=0-0").timeout(Duration::from_secs(60));
            if let Some(t) = &token { req = req.header("Authorization", format!("Bearer {}", t)); }
            probe = req.send().await;
        }
        match probe {
            Ok(r) => {
                let code = r.status().as_u16();
                if code == 206 {
                    resumable = true;
                } else if code == 401 || code == 403 {
                    let msg = if item0.url.contains("huggingface.co") {
                        if crate::settings::hf_token().is_none() {
                            "Diese Datei ist zugangsbeschränkt (HTTP 403). Hinterlege in den Einstellungen einen Hugging-Face-Token und akzeptiere die Lizenz auf der Modellseite.".to_string()
                        } else {
                            "Zugriff verweigert (HTTP 403). Prüfe, ob du die Lizenz auf der Modellseite akzeptiert hast und der Token gültig ist.".to_string()
                        }
                    } else {
                        format!("Zugriff verweigert (HTTP {}).", code)
                    };
                    update(state, &id, |it| {
                        it.status = "error".into();
                        it.error = Some(msg);
                    });
                    return Ok(());
                } else if code >= 400 {
                    update(state, &id, |it| {
                        it.status = "error".into();
                        it.error = Some(format!("Server antwortet mit HTTP {} für diese Datei.", code));
                    });
                    return Ok(());
                }
            }
            Err(e) => {
                update(state, &id, |it| {
                    it.status = "error".into();
                    it.error = Some(format!("Server nicht erreichbar: {}", e));
                });
                return Ok(());
            }
        }
    }
    update(state, &id, |it| it.downloaded = already);

    let mut parts: Vec<Part> = Vec::new();
    if item0.size > 0 {
        let n = if resumable { n_planned } else { 1 };
        let chunk = item0.size / n as u64;
        for i in 0..n {
            let start = chunk * i as u64;
            let end = if i == n - 1 { item0.size - 1 } else { start + chunk - 1 };
            parts.push(Part { idx: i, start, end: Some(end) });
        }
    } else {
        parts.push(Part { idx: 0, start: 0, end: None });
    }

    let mut handles = Vec::new();
    for p in parts {
        let (st, idc, url, tok) = (state.clone(), id.clone(), item0.url.clone(), token.clone());
        let allow_resume = resumable || item0.size == 0;
        handles.push(tokio::spawn(async move {
            // skip complete parts quickly
            fetch_part(st, idc, url, tok, allow_resume, p).await
        }));
    }
    let mut paused = false;
    let mut cancelled = false;
    let mut failed: Option<String> = None;
    for h in handles {
        match h.await.unwrap_or(PartResult::Failed("Download-Task abgebrochen".into())) {
            PartResult::Done => {}
            PartResult::Paused => paused = true,
            PartResult::Cancelled => cancelled = true,
            PartResult::Failed(e) => {
                if failed.is_none() {
                    failed = Some(e)
                }
            }
        }
    }
    let cleanup_parts = |n: usize| {
        for i in 0..n.max(16) {
            let _ = std::fs::remove_file(part_path(&final_path, i));
        }
    };
    if cancelled {
        cleanup_parts(n_planned);
        update(state, &id, |it| {
            it.status = "cancelled".into();
            it.downloaded = 0;
            it.speed_bps = 0.0;
        });
        return Ok(());
    }
    if paused && failed.is_none() {
        update(state, &id, |it| {
            it.status = "paused".into();
            it.speed_bps = 0.0;
        });
        return Ok(());
    }
    if let Some(e) = failed {
        update(state, &id, |it| {
            it.status = "error".into();
            it.error = Some(e);
            it.speed_bps = 0.0;
        });
        return Ok(());
    }

    // verify + assemble
    update(state, &id, |it| {
        it.status = "verifying".into();
        it.speed_bps = 0.0;
    });
    emit_downloads(state);
    let tmp_path = PathBuf::from(format!("{}.fwtmp", final_path.to_string_lossy()));
    let has_sha = !item0.sha256.is_empty();
    let part_files: Vec<PathBuf> = if item0.size > 0 { (0..n_planned).map(|i| part_path(&final_path, i)).collect() } else { vec![part_path(&final_path, 0)] };
    // some parts might not exist when n_planned > actual (small file): filter existing
    let existing_parts: Vec<PathBuf> = part_files.into_iter().filter(|p| p.is_file()).collect();
    let (count, sha_hex) = {
        let mut hasher = Sha256::new();
        let mut out = match File::create(&tmp_path) {
            Ok(f) => f,
            Err(e) => {
                update(state, &id, |it| {
                    it.status = "error".into();
                    it.error = Some(format!("Zieldatei nicht schreibbar: {}", e));
                });
                return Ok(());
            }
        };
        let mut count: u64 = 0;
        let mut buf = vec![0u8; 8 * 1024 * 1024];
        for p in &existing_parts {
            let mut f = match File::open(p) {
                Ok(f) => f,
                Err(_) => continue,
            };
            loop {
                let n = match f.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => n,
                    Err(e) => {
                        update(state, &id, |it| {
                            it.status = "error".into();
                            it.error = Some(format!("Teildatei nicht lesbar: {}", e));
                        });
                        return Ok(());
                    }
                };
                if has_sha {
                    hasher.update(&buf[..n]);
                }
                if out.write_all(&buf[..n]).is_err() {
                    break;
                }
                count += n as u64;
            }
        }
        let _ = out.flush();
        let hex = if has_sha { hex::encode(hasher.finalize()) } else { String::new() };
        (count, hex)
    };
    if has_sha && !sha_hex.eq_ignore_ascii_case(&item0.sha256) {
        let _ = std::fs::remove_file(&tmp_path);
        cleanup_parts(n_planned);
        update(state, &id, |it| {
            it.status = "error".into();
            it.downloaded = 0;
            it.error = Some(format!("Prüfsumme stimmt nicht überein – die Datei ist beschädigt oder unvollständig (erwartet {}, erhalten {}). Der Download wurde verworfen; bitte erneut starten.", &it.sha256[..it.sha256.len().min(16)], &sha_hex[..sha_hex.len().min(16)]));
        });
        return Ok(());
    }
    if item0.size > 0 && count != item0.size {
        let _ = std::fs::remove_file(&tmp_path);
        update(state, &id, |it| {
            it.status = "error".into();
            it.error = Some(format!("Unvollständiger Download: {} von {} Bytes erhalten.", count, item0.size));
        });
        return Ok(());
    }
    if final_path.exists() {
        let _ = std::fs::remove_file(&tmp_path);
        update(state, &id, |it| {
            it.status = "error".into();
            it.error = Some("Am Zielort ist inzwischen eine Datei mit gleichem Namen vorhanden. Sie wird nicht überschrieben.".into());
        });
        return Ok(());
    }
    if let Err(e) = std::fs::rename(&tmp_path, &final_path) {
        let _ = std::fs::remove_file(&tmp_path);
        update(state, &id, |it| {
            it.status = "error".into();
            it.error = Some(format!("Datei konnte nicht an ihren Platz verschoben werden: {}", e));
        });
        return Ok(());
    }
    cleanup_parts(n_planned);
    update(state, &id, |it| {
        it.status = "done".into();
        it.downloaded = count;
        it.size = count;
        it.target = final_path.to_string_lossy().to_string();
        it.error = None;
        it.meta.as_mut().map(|m| {
            if let Some(o) = m.as_object_mut() {
                o.insert("sha256_ok".into(), Value::Bool(has_sha));
                o.insert("actual_sha256".into(), Value::String(sha_hex.clone()));
            }
        });
    });
    emit_downloads(state);
    state.push_log(format!("Download fertig: {} ({} Bytes, Prüfsumme {})", item0.filename, count, if has_sha { "geprüft" } else { "nicht verfügbar" }));
    if item0.tag.as_deref() == Some("custom") {
        let target = final_path.to_string_lossy().to_string();
        let meta = item0.meta.clone().unwrap_or(Value::Null);
        let _ = crate::custom::register_downloaded_lora(state, &target, &item0.filename, &sha_hex, meta);
    }
    Ok(())
}

/// Strip a partially downloaded file's leftovers before a full cancel is confirmed.
pub fn remove_partials_for(state: &Arc<AppState>, id: &str) {
    let item = state.downloads.lock().unwrap().iter().find(|i| i.id == id).cloned();
    if let Some(it) = item {
        let fp = Path::new(&it.target);
        for i in 0..16 {
            let _ = std::fs::remove_file(part_path(fp, i));
        }
    }
}

#[allow(dead_code)]
fn _unused(f: &mut File) {
    let _ = f.seek(SeekFrom::Start(0));
}
