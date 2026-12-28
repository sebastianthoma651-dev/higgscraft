use crate::state::AppState;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;

pub fn load_recipes(state: &AppState) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    let mut dirs: Vec<PathBuf> = vec![state.data_dir.join("recipes"), state.resources_dir.join("recipes")];
    // dev fallback: project recipes folder next to src-tauri
    dirs.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("recipes"));
    for d in dirs {
        let rd = match std::fs::read_dir(&d) {
            Ok(r) => r,
            Err(_) => continue,
        };
        let mut files: Vec<PathBuf> = rd.flatten().map(|e| e.path()).filter(|p| p.extension().map(|e| e == "json").is_some()).collect();
        files.sort();
        for f in files {
            if f.file_name().map(|n| n == "index.json").unwrap_or(false) {
                continue;
            }
            let text = match std::fs::read_to_string(&f) {
                Ok(t) => t,
                Err(_) => continue,
            };
            let v: Value = match serde_json::from_str(&text) {
                Ok(v) => v,
                Err(e) => {
                    state.push_log(format!("Recipe {} ungültig: {}", f.display(), e));
                    continue;
                }
            };
            let id = v.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string();
            if id.is_empty() || v.get("workflows").is_none() || v.get("files").is_none() {
                continue;
            }
            if seen.contains(&id) {
                continue;
            }
            seen.push(id);
            out.push(v);
        }
    }
    out
}

pub fn find_file_in_dirs(dirs: &[PathBuf], folder: &str, filename: &str) -> Option<PathBuf> {
    for d in dirs {
        let p = d.join(folder).join(filename);
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

pub fn mode_key(mode: &str) -> &str {
    match mode {
        "text-to-video" => "t2v",
        "image-to-video" => "i2v",
        "first-last-frame" => "flf2v",
        "reference" => "ref",
        other => other,
    }
}

#[derive(Serialize, Clone)]
pub struct FileView {
    pub key: String,
    pub title: String,
    pub kind: String,
    pub size: u64,
    pub sha256: String,
    pub folder: String,
    pub filename: String,
    pub url: String,
    /// "present" | "size_mismatch" | "missing"
    pub state: String,
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
}

#[derive(Serialize, Clone)]
pub struct VariantView {
    pub id: String,
    pub label: String,
    pub quality: i64,
    pub min_vram_gb: f64,
    pub min_ram_gb: f64,
    pub note: String,
    pub modes: Vec<String>,
    pub workflow_key: String,
    pub workflow_set: Option<String>,
    /// "ready" | "partial" | "missing"
    pub status: String,
    pub present: Vec<String>,
    pub missing: Vec<String>,
    pub requires_nodes: Vec<String>,
    pub nodes_missing: Vec<String>,
    pub download_bytes: u64,
    pub recommended: bool,
    pub fits: bool,
}

#[derive(Serialize, Clone)]
pub struct RecipeView {
    pub id: String,
    pub name: String,
    pub tagline: String,
    pub description: String,
    pub license: Value,
    pub modes: Vec<String>,
    pub fps: u32,
    pub duration: Value,
    pub resolution: Value,
    pub defaults: Value,
    pub files: Vec<FileView>,
    pub variants: Vec<VariantView>,
    pub ready: bool,
    pub recommended_variant: Option<String>,
    pub installed_bytes: u64,
    pub total_bytes: u64,
    pub custom_nodes: Vec<Value>,
    pub user_imported: bool,
    /// "video" | "image"
    pub kind: String,
    /// For image recipes: which extra features the model supports ("inpaint", "i2i", "upscale", "ref")
    pub supports: Vec<String>,
    /// True when at least one workflow binds a "negative" role (model accepts a negative prompt).
    pub supports_negative: bool,
    /// Per mode (full mode name, e.g. "reference"): what is still missing to use it ("files", "nodes").
    pub mode_missing: Value,
    /// How many reference inputs the "ref" workflow accepts ("images", "videos", "audios").
    pub ref_caps: Value,
}

pub fn overview(state: &AppState, info: &crate::env::SystemInfo, obj_info: Option<&Value>) -> Vec<RecipeView> {
    let dirs = state.model_dirs();
    let recipes = state.recipes.lock().unwrap().clone();
    let mut out = Vec::new();
    for r in recipes {
        let id = r["id"].as_str().unwrap_or("").to_string();
        let mut files: Vec<FileView> = Vec::new();
        let mut file_states: HashMap<String, (String, u64)> = HashMap::new();
        if let Some(map) = r["files"].as_object() {
            for (k, f) in map {
                let folder = f["folder"].as_str().unwrap_or("").to_string();
                let filename = f["filename"].as_str().unwrap_or("").to_string();
                let size = f["size"].as_u64().unwrap_or(0);
                let (st, path) = match find_file_in_dirs(&dirs, &folder, &filename) {
                    Some(p) => {
                        let actual = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                        if size == 0 || actual == size {
                            ("present".to_string(), Some(p.to_string_lossy().to_string()))
                        } else {
                            ("size_mismatch".to_string(), Some(p.to_string_lossy().to_string()))
                        }
                    }
                    None => ("missing".to_string(), None),
                };
                file_states.insert(k.clone(), (st.clone(), size));
                files.push(FileView {
                    key: k.clone(),
                    title: f["title"].as_str().unwrap_or(k).to_string(),
                    kind: f["kind"].as_str().unwrap_or("").to_string(),
                    size,
                    sha256: f["sha256"].as_str().unwrap_or("").to_string(),
                    folder,
                    filename,
                    url: f["url"].as_str().unwrap_or("").to_string(),
                    state: st,
                    path,
                    role: None,
                });
            }
        }
        let mut variants: Vec<VariantView> = Vec::new();
        let mut best_rec: Option<(i64, String)> = None;
        if let Some(arr) = r["variants"].as_array() {
            for v in arr {
                let mut present = Vec::new();
                let mut missing = Vec::new();
                let mut dl_bytes = 0u64;
                if let Some(roles) = v["roles"].as_object() {
                    for (fk, role) in roles {
                        if role.is_null() {
                            continue;
                        }
                        if let Some((st, size)) = file_states.get(fk) {
                            if st == "present" {
                                present.push(fk.clone());
                            } else {
                                missing.push(fk.clone());
                                dl_bytes += size;
                            }
                        }
                    }
                }
                let status = if missing.is_empty() {
                    "ready".to_string()
                } else if present.is_empty() {
                    "missing".to_string()
                } else {
                    "partial".to_string()
                };
                let requires_nodes: Vec<String> = v["requires_nodes"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
                let nodes_missing: Vec<String> = match obj_info {
                    Some(o) => requires_nodes.iter().filter(|n| o.get(n.as_str()).is_none()).cloned().collect(),
                    None => Vec::new(),
                };
                let min_vram = v["min_vram_gb"].as_f64().unwrap_or(0.0);
                let min_ram = v["min_ram_gb"].as_f64().unwrap_or(0.0);
                let fits = info.vram_gb + 0.05 >= min_vram && info.ram_gb + 0.05 >= min_ram;
                let quality = v["quality"].as_i64().unwrap_or(0);
                let modes: Vec<String> = if let Some(m) = v["modes"].as_array() {
                    m.iter().filter_map(|x| x.as_str().map(String::from)).collect()
                } else {
                    r["modes"].as_array().map(|m| m.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default()
                };
                if nodes_missing.is_empty() && fits {
                    if best_rec.as_ref().map(|b| quality > b.0).unwrap_or(true) {
                        best_rec = Some((quality, v["id"].as_str().unwrap_or("").to_string()));
                    }
                }
                variants.push(VariantView {
                    id: v["id"].as_str().unwrap_or("").to_string(),
                    label: v["label"].as_str().unwrap_or("").to_string(),
                    quality,
                    min_vram_gb: min_vram,
                    min_ram_gb: min_ram,
                    note: v["note"].as_str().unwrap_or("").to_string(),
                    modes,
                    workflow_key: v["workflow_key"].as_str().unwrap_or("safetensors").to_string(),
                    workflow_set: v.get("workflow_set").and_then(|x| x.as_str()).map(String::from),
                    status,
                    present,
                    missing,
                    requires_nodes,
                    nodes_missing,
                    download_bytes: dl_bytes,
                    recommended: false,
                    fits,
                });
            }
        }
        let rec_id = best_rec.map(|b| b.1).or_else(|| variants.first().map(|v| v.id.clone()));
        for v in variants.iter_mut() {
            v.recommended = Some(&v.id) == rec_id.as_ref();
        }
        let ready = variants.iter().any(|v| v.status == "ready" && v.nodes_missing.is_empty());
        let total_bytes: u64 = files.iter().map(|f| f.size).sum();
        let installed_bytes: u64 = files.iter().filter(|f| f.state == "present").map(|f| f.size).sum();
        let custom_nodes: Vec<Value> = r.get("custom_nodes").and_then(|c| c.as_array()).cloned().unwrap_or_default().into_iter().map(|mut n| {
            let name = n["name"].as_str().unwrap_or("").to_string();
            if let Some(o) = n.as_object_mut() {
                o.insert("installed".into(), Value::Bool(crate::install::is_node_installed(state, &name)));
            }
            n
        }).collect();
        // modes that need extra files or custom nodes (e.g. "reference" needs the MSR LoRA and plugin)
        let mut mode_missing = serde_json::Map::new();
        if let Some(mr) = r.get("mode_requirements").and_then(|x| x.as_object()) {
            for (mode, req) in mr {
                let mut mf: Vec<Value> = Vec::new();
                for fk in req["files"].as_array().into_iter().flatten().filter_map(|x| x.as_str()) {
                    if file_states.get(fk).map(|(st, _)| st != "present").unwrap_or(true) {
                        mf.push(Value::String(fk.to_string()));
                    }
                }
                let mut mn: Vec<Value> = Vec::new();
                if let Some(o) = obj_info {
                    for n in req["nodes"].as_array().into_iter().flatten().filter_map(|x| x.as_str()) {
                        if o.get(n).is_none() {
                            mn.push(Value::String(n.to_string()));
                        }
                    }
                }
                mode_missing.insert(mode.clone(), serde_json::json!({"files": mf, "nodes": mn}));
            }
        }
        // reference input limits declared by the "ref" workflow bindings
        let mut ref_caps = serde_json::json!({"images": 0, "videos": 0, "audios": 0});
        if let Some(b) = r.pointer("/workflows/ref/bindings") {
            for (role, key, dflt) in [("ref_images", "images", 6), ("ref_videos", "videos", 3), ("ref_audios", "audios", 2)] {
                if let Some(spec) = b.get(role).and_then(|x| x.as_array()).and_then(|a| a.first()) {
                    let max = spec["max"].as_u64().unwrap_or(dflt);
                    ref_caps[key] = Value::from(max);
                }
            }
        }
        out.push(RecipeView {
            id,
            name: r["name"].as_str().unwrap_or("").to_string(),
            tagline: r["tagline"].as_str().unwrap_or("").to_string(),
            description: r["description"].as_str().unwrap_or("").to_string(),
            license: r.get("license").cloned().unwrap_or(Value::Null),
            modes: r["modes"].as_array().map(|m| m.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default(),
            fps: r["fps"].as_u64().unwrap_or(24) as u32,
            duration: r.get("duration").cloned().unwrap_or(Value::Null),
            resolution: r.get("resolution").cloned().unwrap_or(Value::Null),
            defaults: r.get("defaults").cloned().unwrap_or(Value::Null),
            files,
            variants,
            ready,
            recommended_variant: rec_id,
            installed_bytes,
            total_bytes,
            custom_nodes,
            user_imported: r.get("user_imported").and_then(|x| x.as_bool()).unwrap_or(false),
            kind: r.get("kind").and_then(|x| x.as_str()).unwrap_or("video").to_string(),
            supports: r.get("supports").and_then(|x| x.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default(),
            mode_missing: Value::Object(mode_missing),
            ref_caps,
            supports_negative: r.get("workflows").and_then(|w| w.as_object()).map(|sets| sets.values().any(|set| {
                set.get("bindings").and_then(|b| b.as_object()).map(|b| b.contains_key("negative")).unwrap_or(false)
                    || set.as_object().map(|s| s.iter().any(|(k, v)| k != "bindings" && v.get("bindings").and_then(|b| b.as_object()).map(|b| b.contains_key("negative")).unwrap_or(false))).unwrap_or(false)
            })).unwrap_or(false),
        });
    }
    out
}

// --------------------------------------------------------------------------- generation params

#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct InputRef {
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct LoraSel {
    pub filename: String,
    pub strength: f64,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct GenParams {
    pub recipe_id: String,
    pub variant_id: String,
    /// "t2v" | "i2v" | "flf2v" | "ref"
    pub mode: String,
    pub prompt: String,
    #[serde(default)]
    pub negative: Option<String>,
    pub aspect: String,
    pub resolution: String,
    pub duration: f64,
    #[serde(default)]
    pub seed: Option<i64>,
    #[serde(default)]
    pub steps: Option<i64>,
    #[serde(default)]
    pub loras: Vec<LoraSel>,
    #[serde(default)]
    pub image: Option<InputRef>,
    #[serde(default)]
    pub last_frame: Option<InputRef>,
    #[serde(default)]
    pub ref_images: Vec<InputRef>,
    #[serde(default)]
    pub ref_videos: Vec<InputRef>,
    #[serde(default)]
    pub ref_audios: Vec<InputRef>,
    /// Image models: number of images per run (1-4)
    #[serde(default)]
    pub count: Option<i64>,
    /// Inpainting: brush mask (white = repaint)
    #[serde(default)]
    pub mask: Option<InputRef>,
    /// Literal overrides "nodeId.input": value (used for imported workflows and advanced tuning)
    #[serde(default)]
    pub extra: HashMap<String, Value>,
}

pub fn dims(mp: f64, aspect: &str) -> Result<(u32, u32), String> {
    let (aw, ah) = match aspect {
        "16:9" => (16.0, 9.0),
        "9:16" => (9.0, 16.0),
        "1:1" => (1.0, 1.0),
        "4:3" => (4.0, 3.0),
        "3:4" => (3.0, 4.0),
        "3:2" => (3.0, 2.0),
        "2:3" => (2.0, 3.0),
        "4:5" => (4.0, 5.0),
        "5:4" => (5.0, 4.0),
        other => return Err(format!("Unbekanntes Seitenverhältnis: {}", other)),
    };
    let px = mp * 1_000_000.0;
    let h = (px / (aw / ah)).sqrt();
    let w = h * aw / ah;
    let snap = |v: f64| -> u32 { (((v / 32.0).round() as u32) * 32).max(64) };
    Ok((snap(w), snap(h)))
}

pub fn frames_for(rule: &str, fps: u32, duration: f64) -> u32 {
    match rule {
        "ltx" => (duration * fps as f64).round() as u32 + 1,
        "linear" => ((duration * fps as f64).round() as u32).max(1),
        _ => {
            let f = (duration * fps as f64).round() as u32;
            f + (5 + 17 - (f % 17)) % 17
        }
    }
}

pub fn find_recipe(state: &AppState, id: &str) -> Option<Value> {
    state.recipes.lock().unwrap().iter().find(|r| r["id"].as_str() == Some(id)).cloned()
}

/// Normalised parameters after clamping to the recipe limits.
pub struct Planned {
    pub width: u32,
    pub height: u32,
    pub frames: u32,
    pub fps: u32,
    pub seed: i64,
    pub steps: Option<i64>,
    pub loader_key: String,
    pub workflow_set: String,
}

pub fn plan(recipe: &Value, params: &GenParams, variant_id: &str) -> Result<Planned, String> {
    let fps = recipe["fps"].as_u64().unwrap_or(24) as u32;
    let dur = &recipe["duration"];
    let dmin = dur["min"].as_f64().unwrap_or(1.0);
    let dmax = dur["max"].as_f64().unwrap_or(10.0);
    let mut duration = params.duration.clamp(dmin, dmax);
    // snap to allowed options if defined and close
    if let Some(opts) = dur["options"].as_array() {
        let vals: Vec<f64> = opts.iter().filter_map(|o| o.as_f64()).collect();
        if !vals.contains(&duration) {
            if let Some(best) = vals.iter().min_by(|a, b| ((**a - duration).abs()).partial_cmp(&((**b - duration).abs())).unwrap()) {
                duration = *best;
            }
        }
    }
    let variant = recipe["variants"].as_array().and_then(|a| a.iter().find(|v| v["id"].as_str() == Some(variant_id))).ok_or_else(|| format!("Variante {} nicht gefunden", variant_id))?;
    let modes: Vec<String> = variant["modes"].as_array().map(|m| m.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_else(|| recipe["modes"].as_array().map(|m| m.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default());
    let full_mode = match params.mode.as_str() {
        "t2v" => "text-to-video",
        "i2v" => "image-to-video",
        "flf2v" => "first-last-frame",
        "ref" => "reference",
        o => o,
    };
    if !modes.iter().any(|m| m == full_mode) {
        return Err(format!("Die Variante „{}“ unterstützt den Modus „{}“ nicht.", variant["label"].as_str().unwrap_or(variant_id), params.mode));
    }
    let wset = variant.get("workflow_set").and_then(|x| x.as_str()).map(String::from).unwrap_or_else(|| params.mode.clone());
    let loader_key = variant["workflow_key"].as_str().unwrap_or("safetensors").to_string();
    if recipe["workflows"].get(wset.as_str()).and_then(|m| m.get(loader_key.as_str())).is_none() {
        return Err(format!("Kein Workflow für Modus {} / {}", params.mode, loader_key));
    }
    let mp = recipe["resolution"]["resolutions"].as_array().and_then(|arr| arr.iter().find(|r| r["id"].as_str() == Some(params.resolution.as_str()))).map(|r| r["megapixels"].as_f64().unwrap_or(0.4147)).ok_or_else(|| format!("Auflösung {} nicht verfügbar", params.resolution))?;
    let (width, height) = dims(mp, &params.aspect)?;
    let frames = frames_for(recipe["frame_rule"].as_str().unwrap_or("ltx"), fps, duration);
    let seed = match params.seed {
        Some(s) if s >= 0 => s,
        _ => (chrono::Utc::now().timestamp_millis() % 9_000_000_000_000_000) + 1,
    };
    let steps = params.steps.or_else(|| recipe["defaults"].get("steps").and_then(|x| x.as_i64()));
    Ok(Planned { width, height, frames, fps, seed, steps, loader_key, workflow_set: wset })
}

/// Builds the API-format workflow with all bindings applied. `inputs` maps InputRef key -> uploaded name.
pub fn build_workflow(recipe: &Value, params: &GenParams, plan: &Planned, uploaded: &HashMap<String, String>) -> Result<Value, String> {
    let mut w = recipe["workflows"][&plan.workflow_set][&plan.loader_key].clone();
    if !w.is_object() {
        return Err("Workflow fehlt in Recipe.".into());
    }
    let b = &recipe["workflows"][&plan.workflow_set]["bindings"];
    let apply_role = |w: &mut Value, role: &str, value: Value| {
        if let Some(arr) = b.get(role).and_then(|x| x.as_array()) {
            for t in arr {
                let node = t["node"].as_str().unwrap_or("");
                let input = t["input"].as_str().unwrap_or("");
                let scale = t.get("scale").and_then(|s| s.as_f64()).unwrap_or(1.0);
                if let Some(nv) = w.get_mut(node).and_then(|n| n.get_mut("inputs")).and_then(|i| i.get_mut(input)) {
                    let v = match (&value, scale) {
                        (Value::Number(n), s) if s != 1.0 => Value::from((n.as_f64().unwrap_or(0.0) * s).round() as i64),
                        _ => value.clone(),
                    };
                    *nv = v;
                }
            }
        }
    };
    let mut prompt = params.prompt.clone();
    if prompt.trim().is_empty() && plan.workflow_set != "ref" {
        return Err("Bitte einen Prompt eingeben.".into());
    }
    if prompt.trim().is_empty() {
        prompt = " ".into();
    }
    apply_role(&mut w, "prompt", Value::String(prompt));
    if let Some(neg) = &params.negative {
        if !neg.trim().is_empty() {
            apply_role(&mut w, "negative", Value::String(neg.clone()));
        }
    }
    apply_role(&mut w, "seed", Value::from(plan.seed));
    apply_role(&mut w, "width", Value::from(plan.width));
    apply_role(&mut w, "height", Value::from(plan.height));
    apply_role(&mut w, "frames", Value::from(plan.frames));
    if let Some(steps) = plan.steps {
        apply_role(&mut w, "steps", Value::from(steps));
    }
    if let Some(count) = params.count {
        apply_role(&mut w, "count", Value::from(count.clamp(1, 8)));
    }
    // images
    let mut set_image_role = |role: &str, input: &Option<InputRef>| -> Result<(), String> {
        if let Some(ir) = input {
            if ir.path.is_none() && ir.name.is_none() {
                return Ok(());
            }
            let name = uploaded.get(role).ok_or_else(|| format!("Eingabebild {} wurde nicht hochgeladen.", role))?;
            apply_role(&mut w, role, Value::String(name.clone()));
        }
        Ok(())
    };
    set_image_role("image", &params.image)?;
    set_image_role("mask", &params.mask)?;
    if params.mode == "i2v" && params.image.as_ref().map(|i| i.path.is_none() && i.name.is_none()).unwrap_or(true) && plan.workflow_set != "ref" {
        return Err("Bitte ein Startbild auswählen.".into());
    }
    set_image_role("first_frame", &params.image)?;
    set_image_role("last_frame", &params.last_frame)?;
    if params.mode == "flf2v" && plan.workflow_set != "ref" {
        if params.image.is_none() || params.last_frame.is_none() {
            return Err("Bitte Erst- und Letztes-Bild auswählen.".into());
        }
    }
    if plan.workflow_set == "ref" {
        let sets: [(&str, &Vec<InputRef>); 3] = [("ref_images", &params.ref_images), ("ref_videos", &params.ref_videos), ("ref_audios", &params.ref_audios)];
        for (role, list) in sets {
            let spec = b.get(role).and_then(|x| x.as_array()).and_then(|a| a.first()).cloned();
            if let Some(spec) = spec {
                let slot_tpl = spec["slot"].as_str().unwrap_or("").to_string();
                // named slots (e.g. ["pic1", "pic2", ...]) win over the "slot_%d" template
                let slots: Vec<String> = spec["slots"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
                let prefix = spec["prefix"].as_str().unwrap_or("input_").to_string();
                // nodes that receive the slot links ("cond" for MiniMax, ["guide1","guide2"] for LTX MSR)
                let targets: Vec<String> = spec["nodes"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_else(|| vec!["cond".to_string()]);
                let max = spec["max"].as_u64().map(|m| m as usize).unwrap_or(64);
                for (i, ir) in list.iter().enumerate().take(max) {
                    if ir.path.is_none() && ir.name.is_none() {
                        continue;
                    }
                    let key = format!("{}:{}", role, i);
                    if let Some(name) = uploaded.get(&key) {
                        let slot = if i < slots.len() { slots[i].clone() } else { slot_tpl.replace("%d", &i.to_string()) };
                        if slot.is_empty() && slots.is_empty() && slot_tpl.is_empty() {
                            continue;
                        }
                        let nid = format!("{}{}", prefix, i);
                        let cls = if role == "ref_images" { "LoadImage" } else if role == "ref_videos" { "LoadVideo" } else { "LoadAudio" };
                        let input_name = if cls == "LoadImage" { "image" } else if cls == "LoadVideo" { "file" } else { "audio" };
                        w[nid.clone()] = serde_json::json!({"class_type": cls, "inputs": {input_name: name.clone()}});
                        // optionally route the loaded file through an encoder node (e.g. LTXVAudioVAEEncode)
                        let link = if let Some(via) = spec.get("via") {
                            let vid = via["node"].as_str().unwrap_or("").replace("%d", &i.to_string());
                            let mut ins = via.get("extra").cloned().unwrap_or_else(|| serde_json::json!({}));
                            if let Some(o) = ins.as_object_mut() {
                                o.insert(via["input"].as_str().unwrap_or("audio").to_string(), Value::Array(vec![Value::String(nid.clone()), Value::from(0)]));
                            }
                            if !vid.is_empty() {
                                w[vid.as_str()] = serde_json::json!({"class_type": via["class_type"], "inputs": ins});
                            }
                            Value::Array(vec![Value::String(vid), Value::from(0)])
                        } else {
                            Value::Array(vec![Value::String(nid.clone()), Value::from(0)])
                        };
                        for t in &targets {
                            if let Some(cond) = w.get_mut(t.as_str()).and_then(|c| c.get_mut("inputs")).and_then(|x| x.as_object_mut()) {
                                cond.insert(slot.clone(), link.clone());
                            }
                        }
                    }
                }
            }
        }
    }
    // LoRA slots
    let slots: Vec<String> = b.get("lora_slots").and_then(|x| x.as_array()).map(|a| a.iter().filter_map(|s| s.as_str().map(String::from)).collect()).unwrap_or_default();
    for s in &slots {
        if let Some(n) = w.get_mut(s).and_then(|n| n.get_mut("inputs")) {
            n["lora_name"] = Value::String(String::new());
        }
    }
    for (i, l) in params.loras.iter().enumerate() {
        if i < slots.len() {
            if let Some(n) = w.get_mut(&slots[i]).and_then(|n| n.get_mut("inputs")) {
                n["lora_name"] = Value::String(l.filename.clone());
                n["strength_model"] = Value::from(l.strength);
            }
        }
    }
    if b.get("lora_chain_source").is_some() && b.get("lora_chain_consumer").is_some() {
        let mut src = b["lora_chain_source"].clone();
        for s in &slots {
            let used = w.get(s).and_then(|n| n.pointer("/inputs/lora_name")).and_then(|x| x.as_str()).map(|x| !x.is_empty()).unwrap_or(false);
            if used {
                if let Some(n) = w.get_mut(s).and_then(|n| n.get_mut("inputs")) {
                    n["model"] = src.clone();
                }
                src = Value::Array(vec![Value::String(s.clone()), Value::from(0)]);
            } else {
                w.as_object_mut().map(|o| o.remove(s));
                for node in w.as_object_mut().unwrap().values_mut() {
                    if let Some(inputs) = node.get_mut("inputs").and_then(|i| i.as_object_mut()) {
                        for v in inputs.values_mut() {
                            if v.is_array() && v.as_array().map(|a| a.len() == 2 && a[0].as_str() == Some(s.as_str())).unwrap_or(false) {
                                *v = src.clone();
                            }
                        }
                    }
                }
            }
        }
        let cons_node = b["lora_chain_consumer"]["node"].as_str().unwrap_or("");
        let cons_input = b["lora_chain_consumer"]["input"].as_str().unwrap_or("");
        if let Some(n) = w.get_mut(cons_node).and_then(|n| n.get_mut("inputs")) {
            n[cons_input] = src;
        }
    } else {
        // no chain declared: drop empty LoRA nodes (imported workflows)
        for s in &slots {
            w.as_object_mut().map(|o| o.remove(s));
        }
    }
    // literal overrides
    for (k, v) in &params.extra {
        let mut it = k.splitn(2, '.');
        let (nid, inp) = match (it.next(), it.next()) {
            (Some(a), Some(b)) => (a, b),
            _ => continue,
        };
        if let Some(inputs) = w.get_mut(nid).and_then(|n| n.get_mut("inputs")).and_then(|i| i.as_object_mut()) {
            let cur = inputs.get(inp).cloned().unwrap_or(Value::Null);
            let newv = match (&cur, v) {
                (Value::Number(_), Value::String(s)) => s.parse::<i64>().map(Value::from).or_else(|_| s.parse::<f64>().map(Value::from)).unwrap_or_else(|_| v.clone()),
                (Value::Bool(_), Value::String(s)) => Value::Bool(s == "true" || s == "1"),
                _ => v.clone(),
            };
            inputs.insert(inp.to_string(), newv);
        }
    }
    Ok(w)
}

/// Validate an imported API-format workflow: every class_type must exist in object_info.
pub fn validate_workflow(w: &Value, obj: &Value) -> (Vec<String>, Vec<String>) {
    let mut missing_nodes: Vec<String> = Vec::new();
    let mut problems: Vec<String> = Vec::new();
    let map = match w.as_object() {
        Some(m) => m,
        None => {
            problems.push("Workflow ist kein JSON-Objekt im API-Format.".into());
            return (missing_nodes, problems);
        }
    };
    if map.is_empty() {
        problems.push("Workflow enthält keine Knoten.".into());
        return (missing_nodes, problems);
    }
    for (nid, node) in map {
        let ct = match node.get("class_type").and_then(|x| x.as_str()) {
            Some(c) => c,
            None => {
                problems.push(format!("Knoten {} hat kein class_type-Feld (API-Format erwartet).", nid));
                continue;
            }
        };
        let spec = match obj.get(ct) {
            Some(s) => s,
            None => {
                if !missing_nodes.iter().any(|m| m == ct) {
                    missing_nodes.push(ct.to_string());
                }
                continue;
            }
        };
        let inputs = match node.get("inputs").and_then(|x| x.as_object()) {
            Some(i) => i,
            None => {
                problems.push(format!("Knoten {} ({}) hat kein inputs-Objekt.", nid, ct));
                continue;
            }
        };
        let mut known: Vec<String> = Vec::new();
        for sec in ["required", "optional"] {
            if let Some(o) = spec["input"].get(sec).and_then(|x| x.as_object()) {
                known.extend(o.keys().cloned());
            }
        }
        for k in inputs.keys() {
            if known.contains(k) {
                continue;
            }
            let base = k.split('.').next().unwrap_or(k);
            if known.iter().any(|x| x == base) {
                continue;
            }
            problems.push(format!("Knoten {} ({}): Eingabe „{}“ existiert nicht.", nid, ct, k));
        }
        for (k, v) in inputs {
            if let Some(arr) = v.as_array() {
                if arr.len() == 2 && arr[0].is_string() && arr[1].is_number() {
                    let target = arr[0].as_str().unwrap();
                    if !map.contains_key(target) {
                        problems.push(format!("Knoten {} ({}): Eingabe „{}“ verweist auf fehlenden Knoten {}.", nid, ct, k, target));
                    }
                }
            }
        }
    }
    (missing_nodes, problems)
}
