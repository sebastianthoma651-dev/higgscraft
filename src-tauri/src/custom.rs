use crate::state::AppState;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::Arc;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CustomModel {
    pub id: String,
    /// file name inside the loras folder
    pub filename: String,
    pub title: String,
    pub kind: String, // "lora"
    /// recipe id this LoRA is meant for, None = unknown (user decides)
    pub base: Option<String>,
    pub size: u64,
    pub sha256: String,
    pub source: String,
    pub added_at: String,
    pub architecture: Option<String>,
    pub rank: Option<u64>,
}

#[derive(Serialize, Clone, Debug)]
pub struct InspectResult {
    pub format: String,
    pub tensors: usize,
    pub metadata: HashMap<String, String>,
    pub architecture: Option<String>,
    pub rank: Option<u64>,
    /// guessed base model recipe id
    pub base_guess: Option<String>,
    pub confident: bool,
    pub reason: String,
    pub suggested_title: String,
}

const BASE_KEYWORDS: &[(&str, &[&str])] = &[
    ("ltx-2.5-distilled", &["ltx-2.5", "ltx2.5", "ltx_2_5", "ltxv", "ltx-video", "ltx2", "ltx-2"]),
    ("minimax-h3", &["minimax", "minimax_h3", "minimax-h3", "h3_fl2v", "h3_ref2v", "pika_h3", "pika-h3"]),
];

fn guess_base(haystacks: &[String], tensor_prefixes: &[String]) -> (Option<String>, bool, String) {
    let lower: Vec<String> = haystacks.iter().map(|s| s.to_lowercase()).collect();
    let mut scores: HashMap<&str, i32> = HashMap::new();
    let mut reasons: HashMap<&str, Vec<String>> = HashMap::new();
    for (base, kws) in BASE_KEYWORDS {
        for kw in *kws {
            for h in &lower {
                if h.contains(kw) {
                    *scores.entry(base).or_insert(0) += 3;
                    reasons.entry(base).or_default().push(format!("Metadaten/Name enthält „{}“", kw));
                    break;
                }
            }
        }
    }
    // tensor name heuristics
    for p in tensor_prefixes {
        let pl = p.to_lowercase();
        if pl.contains("ltx") || pl.contains("transformer_blocks") && !pl.contains("blocks.0") {
            // LTX uses transformer_blocks; MiniMax uses blocks / double_blocks
        }
        if pl.contains("minimax") || pl.contains("h3") {
            *scores.entry("minimax-h3").or_insert(0) += 4;
            reasons.entry("minimax-h3").or_default().push("Tensor-Namen enthalten „minimax/h3“".into());
        }
        if pl.contains("ltx") {
            *scores.entry("ltx-2.5-distilled").or_insert(0) += 4;
            reasons.entry("ltx-2.5-distilled").or_default().push("Tensor-Namen enthalten „ltx“".into());
        }
    }
    let mut ranked: Vec<(&str, i32)> = scores.into_iter().collect();
    ranked.sort_by(|a, b| b.1.cmp(&a.1));
    match ranked.first() {
        Some((b, s)) if *s >= 3 => {
            let second = ranked.get(1).map(|x| x.1).unwrap_or(0);
            let confident = *s - second >= 3;
            let r = reasons.get(b).cloned().unwrap_or_default().into_iter().next().unwrap_or_default();
            (Some(b.to_string()), confident, r)
        }
        _ => (None, false, "Keine eindeutigen Hinweise auf ein Basismodell gefunden.".into()),
    }
}

fn inspect_safetensors(path: &Path, file_name: &str) -> Result<InspectResult, String> {
    let mut f = File::open(path).map_err(|e| format!("Datei nicht lesbar: {}", e))?;
    let mut len_bytes = [0u8; 8];
    f.read_exact(&mut len_bytes).map_err(|_| "Datei ist zu kurz für ein Safetensors-Format.".to_string())?;
    let header_len = u64::from_le_bytes(len_bytes);
    if header_len == 0 || header_len > 200 * 1024 * 1024 {
        return Err("Das ist keine gültige Safetensors-Datei (Header-Länge unplausibel).".into());
    }
    let mut buf = vec![0u8; header_len as usize];
    f.read_exact(&mut buf).map_err(|_| "Header der Safetensors-Datei unvollständig.".to_string())?;
    let header: Value = serde_json::from_slice(&buf).map_err(|_| "Header der Safetensors-Datei ist kein gültiges JSON.".to_string())?;
    let obj = header.as_object().ok_or("Ungültiger Safetensors-Header.")?;
    let mut metadata: HashMap<String, String> = HashMap::new();
    let mut tensors: Vec<String> = Vec::new();
    let mut rank: Option<u64> = None;
    for (k, v) in obj {
        if k == "__metadata__" {
            if let Some(m) = v.as_object() {
                for (mk, mv) in m {
                    metadata.insert(mk.clone(), mv.as_str().map(String::from).unwrap_or_else(|| mv.to_string()));
                }
            }
            continue;
        }
        tensors.push(k.clone());
        if rank.is_none() {
            if let Some(shape) = v.get("shape").and_then(|s| s.as_array()) {
                // LoRA A matrix is [rank, in]; look for tensor names containing lora_A / lora_down / .A
                let kl = k.to_lowercase();
                if kl.contains("lora_a") || kl.contains("lora_down") || kl.contains("lora.up") || kl.ends_with(".a.weight") {
                    if let Some(first) = shape.first().and_then(|x| x.as_u64()) {
                        if first > 0 && first <= 4096 {
                            rank = Some(first);
                        }
                    }
                }
            }
        }
    }
    let prefixes: Vec<String> = tensors.iter().take(64).cloned().collect();
    let mut haystacks: Vec<String> = vec![file_name.to_string()];
    haystacks.extend(metadata.values().cloned());
    let (base_guess, confident, reason) = guess_base(&haystacks, &prefixes);
    let arch = metadata.get("architecture").cloned().or_else(|| metadata.get("modelspec.architecture").cloned()).or_else(|| metadata.get("ss_base_model_version").cloned());
    Ok(InspectResult {
        format: "safetensors".into(),
        tensors: tensors.len(),
        metadata,
        architecture: arch,
        rank,
        base_guess,
        confident,
        reason: if tensors.is_empty() {
            "Die Datei enthält keine Tensoren – kein LoRA. ".to_string() + &reason
        } else if confident {
            reason
        } else {
            "Erkennung unsicher: ".to_string() + &reason
        },
        suggested_title: title_from_filename(file_name),
    })
}

fn read_gguf_string<R: Read>(r: &mut R) -> Result<String, String> {
    let mut l = [0u8; 8];
    r.read_exact(&mut l).map_err(|e| e.to_string())?;
    let n = u64::from_le_bytes(l) as usize;
    if n > 1_000_000 {
        return Err("GGUF-String unplausibel lang".into());
    }
    let mut b = vec![0u8; n];
    r.read_exact(&mut b).map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&b).to_string())
}

fn skip_gguf_value<R: Read>(r: &mut R, ty: u32) -> Result<(), String> {
    let size: u64 = match ty {
        0 | 1 | 7 => 1,
        2 | 3 => 2,
        4 | 5 | 6 => 4,
        10 | 11 | 12 => 8,
        8 => return Ok(()), // string
        9 => {
            let mut et = [0u8; 4];
            r.read_exact(&mut et).map_err(|e| e.to_string())?;
            let et = u32::from_le_bytes(et);
            let mut cnt = [0u8; 8];
            r.read_exact(&mut cnt).map_err(|e| e.to_string())?;
            let n = u64::from_le_bytes(cnt);
            if n > 10_000 {
                return Err("GGUF-Array zu groß".into());
            }
            for _ in 0..n {
                skip_gguf_value(r, et)?;
            }
            return Ok(());
        }
        _ => return Err("Unbekannter GGUF-Werttyp".into()),
    };
    let mut buf = vec![0u8; size as usize];
    r.read_exact(&mut buf).map_err(|e| e.to_string())?;
    Ok(())
}

fn inspect_gguf(path: &Path, file_name: &str) -> Result<InspectResult, String> {
    let mut f = File::open(path).map_err(|e| format!("Datei nicht lesbar: {}", e))?;
    let mut magic = [0u8; 4];
    f.read_exact(&mut magic).map_err(|_| "Datei zu kurz.".to_string())?;
    if &magic != b"GGUF" {
        return Err("Kein GGUF-Format.".into());
    }
    let mut b4 = [0u8; 4];
    f.read_exact(&mut b4).map_err(|e| e.to_string())?;
    let version = u32::from_le_bytes(b4);
    let mut b8 = [0u8; 8];
    f.read_exact(&mut b8).map_err(|e| e.to_string())?;
    let tensor_count = u64::from_le_bytes(b8);
    f.read_exact(&mut b8).map_err(|e| e.to_string())?;
    let kv_count = u64::from_le_bytes(b8);
    let mut metadata: HashMap<String, String> = HashMap::new();
    for _ in 0..kv_count.min(4000) {
        let key = match read_gguf_string(&mut f) {
            Ok(k) => k,
            Err(_) => break,
        };
        let mut t = [0u8; 4];
        if f.read_exact(&mut t).is_err() {
            break;
        }
        let ty = u32::from_le_bytes(t);
        match ty {
            8 => {
                if let Ok(s) = read_gguf_string(&mut f) {
                    metadata.insert(key, s);
                }
            }
            0 => {
                let mut b = [0u8; 1];
                f.read_exact(&mut b).map_err(|e| e.to_string())?;
                metadata.insert(key, (b[0] != 0).to_string());
            }
            4 => {
                let mut b = [0u8; 4];
                f.read_exact(&mut b).map_err(|e| e.to_string())?;
                metadata.insert(key, i32::from_le_bytes(b).to_string());
            }
            5 => {
                let mut b = [0u8; 4];
                f.read_exact(&mut b).map_err(|e| e.to_string())?;
                metadata.insert(key, u32::from_le_bytes(b).to_string());
            }
            6 => {
                let mut b = [0u8; 4];
                f.read_exact(&mut b).map_err(|e| e.to_string())?;
                metadata.insert(key, f32::from_le_bytes(b).to_string());
            }
            10 | 12 => {
                let mut b = [0u8; 8];
                f.read_exact(&mut b).map_err(|e| e.to_string())?;
                metadata.insert(key, u64::from_le_bytes(b).to_string());
            }
            _ => {
                if skip_gguf_value(&mut f, ty).is_err() {
                    break;
                }
            }
        }
    }
    let name_meta = metadata.get("general.name").cloned().unwrap_or_default();
    let arch_meta = metadata.get("general.architecture").cloned();
    let hay = vec![file_name.to_string(), name_meta.clone(), arch_meta.clone().unwrap_or_default(), metadata.get("general.base_model.0.name").cloned().unwrap_or_default(), metadata.get("general.basename").cloned().unwrap_or_default()];
    let (base_guess, confident, reason) = guess_base(&hay, &[]);
    Ok(InspectResult {
        format: format!("gguf v{}", version),
        tensors: tensor_count as usize,
        metadata,
        architecture: arch_meta,
        rank: None,
        base_guess,
        confident,
        reason,
        suggested_title: title_from_filename(file_name),
    })
}

fn title_from_filename(name: &str) -> String {
    let stem = name.rsplit('/').next().unwrap_or(name);
    let stem = stem.trim_end_matches(".safetensors").trim_end_matches(".gguf").trim_end_matches(".ckpt").trim_end_matches(".pt");
    let t = stem.replace(['_', '-'], " ");
    let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
    if t.is_empty() { name.to_string() } else { t }
}

pub fn inspect_file(path: &str) -> Result<InspectResult, String> {
    let p = Path::new(path);
    let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let mut f = File::open(p).map_err(|e| format!("Datei nicht lesbar: {}", e))?;
    let mut head = [0u8; 8];
    let n = f.read(&mut head).map_err(|e| e.to_string())?;
    let _ = f.seek(SeekFrom::Start(0));
    if n >= 4 && &head[..4] == b"GGUF" {
        inspect_gguf(p, &name)
    } else if name.to_lowercase().ends_with(".gguf") {
        Err("Die Datei endet auf .gguf, hat aber keinen GGUF-Header.".into())
    } else if name.to_lowercase().ends_with(".safetensors") || n >= 8 {
        inspect_safetensors(p, &name).or_else(|e| {
            if name.to_lowercase().ends_with(".safetensors") { Err(e) } else { Err(format!("Unbekanntes Dateiformat (weder Safetensors noch GGUF): {}", e)) }
        })
    } else {
        Err("Unbekanntes Dateiformat. Unterstützt werden .safetensors und .gguf.".into())
    }
}

pub fn load_custom(state: &AppState) {
    if let Ok(text) = std::fs::read_to_string(&state.custom_path) {
        if let Ok(list) = serde_json::from_str::<Vec<CustomModel>>(&text) {
            *state.custom.lock().unwrap() = list;
        }
    }
}

pub fn save_custom(state: &AppState) {
    let list = state.custom.lock().unwrap().clone();
    let _ = std::fs::write(&state.custom_path, serde_json::to_string_pretty(&list).unwrap_or_default());
}

pub fn list(state: &AppState) -> Vec<CustomModel> {
    state.custom.lock().unwrap().clone()
}

fn add_registration(state: &AppState, m: CustomModel) -> CustomModel {
    let mut list = state.custom.lock().unwrap();
    if let Some(prev) = list.iter_mut().find(|c| c.filename.eq_ignore_ascii_case(&m.filename)) {
        prev.base = m.base.clone();
        prev.title = m.title.clone();
        prev.architecture = m.architecture.clone();
        prev.size = m.size;
        let out = prev.clone();
        drop(list);
        save_custom(state);
        return out;
    }
    list.insert(0, m.clone());
    drop(list);
    save_custom(state);
    m
}

fn loras_dir(state: &AppState) -> std::path::PathBuf {
    let dir = state.download_dir().join("loras");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn sha256_file(path: &Path) -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    if let Ok(mut f) = File::open(path) {
        let mut buf = vec![0u8; 4 * 1024 * 1024];
        loop {
            match f.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => h.update(&buf[..n]),
                Err(_) => break,
            }
        }
    }
    hex::encode(h.finalize())
}

/// Inspect a local file and copy it into the LoRA folder; registers it as a custom LoRA.
pub fn import_local(state: &Arc<AppState>, path: String, title: Option<String>, base: Option<String>) -> Result<CustomModel, String> {
    let info = inspect_file(&path)?;
    let p = Path::new(&path);
    let name = p.file_name().map(|n| n.to_string_lossy().to_string()).ok_or("Ungültiger Dateipfad")?;
    let lower = name.to_lowercase();
    if !(lower.ends_with(".safetensors") || lower.ends_with(".gguf")) {
        return Err("Nur .safetensors- und .gguf-Dateien können importiert werden.".into());
    }
    let dest_dir = loras_dir(state);
    let dest = dest_dir.join(&name);
    let src_abs = std::fs::canonicalize(p).map_err(|e| format!("Datei nicht gefunden: {}", e))?;
    let dest_abs = std::fs::canonicalize(&dest_dir).map(|d| d.join(&name)).unwrap_or(dest.clone());
    let size = std::fs::metadata(&src_abs).map(|m| m.len()).unwrap_or(0);
    if src_abs != dest_abs {
        if dest.exists() {
            let existing = std::fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
            if existing != size {
                return Err(format!("Im LoRA-Ordner liegt bereits eine Datei „{}“ mit anderer Größe. Sie wird nicht überschrieben – benenne deine Datei um und versuche es erneut.", name));
            }
        } else {
            let free = crate::env::free_gb_for(&dest_dir).unwrap_or(999.0);
            if free < size as f64 / 1e9 + 0.3 {
                return Err("Nicht genug Speicherplatz im LoRA-Ordner für eine Kopie der Datei.".into());
            }
            std::fs::copy(&src_abs, &dest).map_err(|e| format!("Kopieren fehlgeschlagen: {}", e))?;
        }
    }
    let chosen_base = base.or_else(|| if info.confident { info.base_guess.clone() } else { None });
    let m = CustomModel {
        id: uuid::Uuid::new_v4().to_string(),
        filename: name,
        title: title.filter(|t| !t.trim().is_empty()).unwrap_or(info.suggested_title),
        kind: "lora".into(),
        base: chosen_base,
        size,
        sha256: sha256_file(&src_abs),
        source: "local".into(),
        added_at: crate::util::now_iso(),
        architecture: info.architecture,
        rank: info.rank,
    };
    Ok(add_registration(state, m))
}

/// Called by the download manager after a "custom" download finished.
pub fn register_downloaded_lora(state: &Arc<AppState>, target: &str, filename: &str, sha: &str, meta: Value) -> Result<CustomModel, String> {
    let info = inspect_file(target)?;
    let base = meta.get("base").and_then(|b| b.as_str()).map(String::from).or_else(|| if info.confident { info.base_guess.clone() } else { None });
    let title = meta.get("title").and_then(|t| t.as_str()).map(String::from).filter(|t| !t.is_empty()).unwrap_or(info.suggested_title.clone());
    let m = CustomModel {
        id: uuid::Uuid::new_v4().to_string(),
        filename: filename.to_string(),
        title,
        kind: "lora".into(),
        base,
        size: std::fs::metadata(target).map(|x| x.len()).unwrap_or(0),
        sha256: sha.to_string(),
        source: meta.get("source").and_then(|t| t.as_str()).unwrap_or("download").to_string(),
        added_at: crate::util::now_iso(),
        architecture: info.architecture,
        rank: info.rank,
    };
    Ok(add_registration(state, m))
}

pub fn set_base(state: &Arc<AppState>, id: &str, base: Option<String>) -> Result<(), String> {
    let mut list = state.custom.lock().unwrap();
    if let Some(c) = list.iter_mut().find(|c| c.id == id) {
        c.base = base;
    }
    drop(list);
    save_custom(state);
    Ok(())
}

pub fn remove_registration(state: &Arc<AppState>, id: &str) -> Result<(), String> {
    state.custom.lock().unwrap().retain(|c| c.id != id);
    save_custom(state);
    Ok(())
}

/// LoRA files the user can stack: everything in the loras folders, minus the files a recipe uses as part of its own graph.
pub fn available_loras(state: &AppState, recipe_id: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    if let Some(recipe) = crate::recipes::find_recipe(state, recipe_id) {
        // files the recipe itself wires into its graph (e.g. the Pika LoRA) are not offered as extra slots
        let mut builtin: Vec<String> = Vec::new();
        if let Some(files) = recipe["files"].as_object() {
            for (k, f) in files {
                if f["kind"].as_str() == Some("lora") {
                    let wired = recipe["variants"].as_array().map(|vs| vs.iter().any(|v| v["roles"].get(k).map(|x| !x.is_null()).unwrap_or(false))).unwrap_or(false);
                    if wired {
                        builtin.push(f["filename"].as_str().unwrap_or("").to_string());
                    }
                }
            }
        }
        let dirs = state.model_dirs();
        for d in dirs {
            let ldir = d.join("loras");
            if let Ok(rd) = std::fs::read_dir(&ldir) {
                for e in rd.flatten() {
                    let n = e.file_name().to_string_lossy().to_string();
                    let lower = n.to_lowercase();
                    if !(lower.ends_with(".safetensors") || lower.ends_with(".gguf")) {
                        continue;
                    }
                    if builtin.iter().any(|b| b == &n) || out.contains(&n) {
                        continue;
                    }
                    if lower.starts_with("put_") {
                        continue;
                    }
                    out.push(n);
                }
            }
        }
        // custom LoRAs selected for another base belong to their base; keep only compatible ones
        let custom = state.custom.lock().unwrap().clone();
        out.retain(|n| match custom.iter().find(|c| c.filename == *n) {
            Some(c) => c.base.as_deref().map(|b| b == recipe_id || b == "__any__").unwrap_or(true),
            None => true,
        });
    }
    out.sort();
    out
}

// --------------------------------------------------------------------------- URL import

pub fn parse_hf_url(url: &str) -> Option<(String, String)> {
    // https://huggingface.co/<repo>/resolve/<rev>/<path> | /blob/<rev>/<path> | /tree/<rev>/<path>
    let re = regex::Regex::new(r"^https?://huggingface\.co/([^/]+/[^/]+)/(?:resolve|blob|tree)/[^/]+/(.+?)(?:\?.*)?$").ok()?;
    let c = re.captures(url.trim())?;
    Some((c[1].to_string(), c[2].to_string()))
}

pub fn parse_civitai_url(url: &str) -> Option<(Option<String>, Option<String>)> {
    // -> (model_id, version_id)
    let u = url.trim();
    let ver_re = regex::Regex::new(r"modelVersionId=(\d+)").ok()?;
    let model_re = regex::Regex::new(r"civitai\.com/models/(\d+)").ok()?;
    let dl_re = regex::Regex::new(r"civitai\.com/api/download/models/(\d+)").ok()?;
    if let Some(c) = dl_re.captures(u) {
        return Some((None, Some(c[1].to_string())));
    }
    let mid = model_re.captures(u).map(|c| c[1].to_string());
    let vid = ver_re.captures(u).map(|c| c[1].to_string());
    if mid.is_some() || vid.is_some() {
        Some((mid, vid))
    } else {
        None
    }
}

fn map_civitai_base(s: &str) -> Option<String> {
    let l = s.to_lowercase();
    if l.contains("ltx") {
        Some("ltx-2.5-distilled".into())
    } else if l.contains("minimax") || l.contains("h3") {
        Some("minimax-h3".into())
    } else {
        None
    }
}

pub struct PendingImport {
    pub item: crate::downloads::DownloadItem,
    pub inspect: Option<InspectResult>,
}

pub async fn inspect_lora_url(state: &Arc<AppState>, url: String, base: Option<String>, title: Option<String>) -> Result<Value, String> {
    let url = url.trim().to_string();
    if let Some((repo, path)) = parse_hf_url(&url) {
        let filename = path.rsplit('/').next().unwrap_or("lora.safetensors").to_string();
        let lower = filename.to_lowercase();
        if !(lower.ends_with(".safetensors") || lower.ends_with(".gguf")) {
            return Err("Der Link muss auf eine .safetensors- oder .gguf-Datei zeigen (z. B. …/resolve/main/loras/mein-lora.safetensors).".into());
        }
        // Ask the HF API for size + sha256 (works for public repos; gated repos need a token)
        let api_url = format!("https://huggingface.co/api/models/{}/tree/main/{}", repo, path.rsplitn(2, '/').nth(1).unwrap_or(""));
        let mut size = 0u64;
        let mut sha = String::new();
        let mut req = state.client.get(&api_url).timeout(std::time::Duration::from_secs(20));
        if let Some(t) = crate::settings::hf_token() {
            req = req.header("Authorization", format!("Bearer {}", t));
        }
        if let Ok(resp) = req.send().await {
            if resp.status().is_success() {
                if let Ok(v) = resp.json::<Value>().await {
                    if let Some(arr) = v.as_array() {
                        if let Some(entry) = arr.iter().find(|e| e.get("path").and_then(|p| p.as_str()) == Some(path.as_str())) {
                            size = entry.pointer("/lfs/size").and_then(|x| x.as_u64()).or_else(|| entry.get("size").and_then(|x| x.as_u64())).unwrap_or(0);
                            sha = entry.pointer("/lfs/oid").and_then(|x| x.as_str()).filter(|s| !s.contains('*')).unwrap_or("").to_string();
                        }
                    }
                }
            }
        }
        let resolve_url = if url.contains("/blob/") { url.replace("/blob/", "/resolve/") } else { url.clone() };
        let base_guess = guess_from_name(&filename);
        let item = crate::downloads::DownloadItem {
            id: uuid::Uuid::new_v4().to_string(),
            file_key: "custom".into(),
            recipe_id: String::new(),
            title: title.clone().unwrap_or_else(|| title_from_filename(&filename)),
            url: resolve_url,
            sha256: sha.clone(),
            size,
            folder: "loras".into(),
            filename: filename.clone(),
            status: "queued".into(),
            downloaded: 0,
            speed_bps: 0.0,
            error: None,
            target: String::new(),
            tag: Some("custom".into()),
            meta: Some(serde_json::json!({"source": "huggingface", "base": base, "title": title, "repo": repo, "size_known": size > 0})),
            connections: 8,
        };
        let enq = crate::downloads::enqueue(state, item);
        return Ok(serde_json::json!({
            "provider": "huggingface", "filename": filename, "size": size, "sha256": sha.clone(),
            "base_guess": base_guess, "base_confident": base_guess.is_some(), "reason": "Dateiname/Repo enthält Hinweise auf das Basismodell.",
            "download": enq,
        }));
    }
    if let Some((model_id, version_id)) = parse_civitai_url(&url) {
        let vid = match version_id {
            Some(v) => v,
            None => {
                let mid = model_id.ok_or("Civitai-Link nicht erkannt. Erwartet: https://civitai.com/models/<id>?modelVersionId=<id>")?;
                let v: Value = state.client.get(format!("https://civitai.com/api/v1/models/{}", mid)).timeout(std::time::Duration::from_secs(25)).send().await.map_err(|e| format!("Civitai nicht erreichbar: {}", e))?.json().await.map_err(|e| e.to_string())?;
                v.pointer("/modelVersions/0/id").and_then(|x| x.as_u64()).map(|x| x.to_string()).ok_or("Dieses Civitai-Modell hat keine Versionen.")?
            }
        };
        let mut req = state.client.get(format!("https://civitai.com/api/v1/model-versions/{}", vid)).timeout(std::time::Duration::from_secs(25));
        if let Some(t) = crate::settings::civitai_token() {
            req = req.header("Authorization", format!("Bearer {}", t));
        }
        let resp = req.send().await.map_err(|e| format!("Civitai nicht erreichbar: {}", e))?;
        if !resp.status().is_success() {
            return Err(format!("Civitai antwortet mit HTTP {}.", resp.status().as_u16()));
        }
        let v: Value = resp.json().await.map_err(|e| e.to_string())?;
        let files = v.get("files").and_then(|f| f.as_array()).cloned().unwrap_or_default();
        let file = files.iter().find(|f| f.get("primary").and_then(|p| p.as_bool()).unwrap_or(false)).or_else(|| files.first()).ok_or("Diese Civitai-Version enthält keine Dateien.")?;
        let dl_url = file.get("downloadUrl").and_then(|x| x.as_str()).ok_or("Civitai liefert keine Download-URL.")?.to_string();
        let fname = std::path::Path::new(file.get("name").and_then(|x| x.as_str()).unwrap_or("lora.safetensors")).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "lora.safetensors".into());
        let size = (file.get("sizeKB").and_then(|x| x.as_f64()).unwrap_or(0.0) * 1024.0) as u64;
        let sha = file.pointer("/hashes/SHA256").and_then(|x| x.as_str()).unwrap_or("").to_string();
        let civitai_base = v.get("baseModel").and_then(|x| x.as_str()).unwrap_or("");
        let base_guess = map_civitai_base(civitai_base);
        let item = crate::downloads::DownloadItem {
            id: uuid::Uuid::new_v4().to_string(),
            file_key: "custom".into(),
            recipe_id: String::new(),
            title: title.clone().unwrap_or_else(|| title_from_filename(&fname)),
            url: dl_url,
            sha256: sha.clone(),
            size,
            folder: "loras".into(),
            filename: fname.clone(),
            status: "queued".into(),
            downloaded: 0,
            speed_bps: 0.0,
            error: None,
            target: String::new(),
            tag: Some("custom".into()),
            meta: Some(serde_json::json!({"source": "civitai", "base": base, "title": title, "civitai_base_model": civitai_base, "size_known": size > 0})),
            connections: 8,
        };
        let enq = crate::downloads::enqueue(state, item);
        return Ok(serde_json::json!({
            "provider": "civitai", "filename": fname, "size": size, "sha256": sha,
            "civitai_base_model": civitai_base,
            "base_guess": base_guess, "base_confident": base_guess.is_some() && !civitai_base.is_empty(),
            "reason": if civitai_base.is_empty() { "Civitai nennt kein Basismodell.".to_string() } else { format!("Civitai-Basismodell: {}", civitai_base) },
            "download": enq,
        }));
    }
    Err("Link nicht erkannt. Unterstützt werden Links zu huggingface.co (…/resolve/main/<datei>.safetensors) und civitai.com (…/models/<id>?modelVersionId=<id>).".into())
}

pub fn guess_from_name(name: &str) -> Option<String> {
    let (b, conf, _) = guess_base(&[name.to_string()], &[]);
    if conf { b } else { None }
}
