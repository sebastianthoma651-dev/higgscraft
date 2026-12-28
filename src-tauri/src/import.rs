//! Import of a user's own API-format ComfyUI workflow as a new recipe.
use crate::recipes::{mode_key, validate_workflow};
use crate::state::AppState;
use serde::Serialize;
use serde_json::Value;

#[derive(Serialize, Clone)]
pub struct ImportResult {
    pub recipe_id: String,
    pub name: String,
    pub problems: Vec<String>,
    pub missing_nodes: Vec<String>,
    pub bindings: Value,
}

fn is_linked(v: &Value) -> bool {
    v.as_array().map(|a| a.len() == 2 && a[0].is_string() && a[1].is_number()).unwrap_or(false)
}

pub fn slugify(s: &str) -> String {
    let mut out = String::new();
    let mut last_dash = true;
    for c in s.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
            last_dash = false;
        } else if !last_dash {
            out.push('-');
            last_dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.len() > 40 {
        out.truncate(40);
        while out.ends_with('-') {
            out.pop();
        }
    }
    if out.is_empty() {
        out = format!("wf-{}", chrono::Utc::now().timestamp());
    }
    out
}

/// Creates a user recipe from an API-format workflow. Bindings are detected from the graph and
/// the live object_info (prompt, negative, seed, width, height, frames, steps, image inputs).
pub fn import_workflow(state: &AppState, json_text: &str, name: String, obj: Option<&Value>) -> Result<ImportResult, String> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err("Bitte einen Namen für den Workflow angeben.".into());
    }
    let w: Value = serde_json::from_str(json_text.trim()).map_err(|e| format!("Kein gültiges JSON: {}", e))?;
    let map = w.as_object().ok_or("Der Workflow muss ein JSON-Objekt im API-Format sein ({ \"1\": { \"class_type\": …, \"inputs\": { … } } }).")?;
    if map.contains_key("nodes") && map.contains_key("links") {
        return Err("Das ist ein Workflow im Oberflächen-Format von ComfyUI. Bitte in ComfyUI über „Export (API)“ exportieren.".into());
    }
    if map.is_empty() {
        return Err("Der Workflow enthält keine Knoten.".into());
    }
    for (nid, node) in map {
        if node.get("class_type").is_none() || node.get("inputs").is_none() {
            return Err(format!("Knoten {} hat nicht das API-Format (class_type/inputs fehlen).", nid));
        }
    }
    let (missing_nodes, problems) = match obj {
        Some(o) => validate_workflow(&w, o),
        None => (Vec::new(), Vec::new()),
    };
    let mut b = serde_json::Map::new();
    let mut prompts: Vec<(String, String, usize)> = Vec::new();
    let mut negatives: Vec<(String, String)> = Vec::new();
    let mut seed_b: Vec<Value> = Vec::new();
    let mut steps_b: Vec<Value> = Vec::new();
    let mut width_b: Vec<Value> = Vec::new();
    let mut height_b: Vec<Value> = Vec::new();
    let mut frames_b: Vec<Value> = Vec::new();
    let mut images: Vec<String> = Vec::new();
    let mut original: Option<(u32, u32)> = None;
    let neg_words = regex::Regex::new(r"(?i)blurry|out of focus|overexposed|low quality|childish|cartoon|ugly|deformed|watermark|static|jittery").unwrap();
    for (nid, node) in map {
        let ct = node["class_type"].as_str().unwrap_or("");
        let inputs = node["inputs"].as_object().cloned().unwrap_or_default();
        if let Some(t) = inputs.get("text").and_then(|x| x.as_str()) {
            if ct == "CLIPTextEncode" || ct == "BNK_CLIPTextEncodeAdvanced" {
                if neg_words.is_match(t) {
                    negatives.push((nid.clone(), "text".into()));
                } else {
                    prompts.push((nid.clone(), "text".into(), t.len()));
                }
            }
        }
        if let Some(p) = inputs.get("prompt").and_then(|x| x.as_str()) {
            if ct.starts_with("MiniMaxH3") || ct == "CLIPTextEncode" {
                prompts.push((nid.clone(), "prompt".into(), p.len().max(1)));
            }
        }
        if ct == "LoadImage" {
            images.push(nid.clone());
        }
        for (k, v) in &inputs {
            if is_linked(v) {
                continue;
            }
            match k.as_str() {
                "noise_seed" | "seed" | "seed_value" => seed_b.push(serde_json::json!({"node": nid, "input": k})),
                "steps" => steps_b.push(serde_json::json!({"node": nid, "input": k})),
                "width" => {
                    if v.as_u64().map(|n| n >= 64).unwrap_or(false) {
                        width_b.push(serde_json::json!({"node": nid, "input": k}));
                        if let Some(h) = inputs.get("height").and_then(|x| x.as_u64()) {
                            if original.is_none() && h >= 64 && ct != "ImageScale" {
                                original = Some((v.as_u64().unwrap() as u32, h as u32));
                            }
                        }
                    }
                }
                "height" => {
                    if v.as_u64().map(|n| n >= 64).unwrap_or(false) {
                        height_b.push(serde_json::json!({"node": nid, "input": k}));
                    }
                }
                "length" | "frames_number" | "frame_count" | "video_frames" | "num_frames" | "max_frames" => {
                    if v.as_u64().map(|n| n >= 9).unwrap_or(false) {
                        frames_b.push(serde_json::json!({"node": nid, "input": k}));
                    }
                }
                _ => {}
            }
        }
        if original.is_none() {
            if let (Some(ww), Some(hh)) = (inputs.get("width").and_then(|x| x.as_u64()), inputs.get("height").and_then(|x| x.as_u64())) {
                if ww >= 64 && hh >= 64 && (ct.starts_with("Empty") || ct.starts_with("MiniMaxH3")) {
                    original = Some((ww as u32, hh as u32));
                }
            }
        }
    }
    prompts.sort_by(|a, b| b.2.cmp(&a.2));
    if let Some((nid, inp, _)) = prompts.first() {
        b.insert("prompt".into(), serde_json::json!([{"node": nid, "input": inp}]));
    }
    if let Some((nid, inp)) = negatives.into_iter().find(|(n, _)| prompts.first().map(|p| p.0 != *n).unwrap_or(true)) {
        b.insert("negative".into(), serde_json::json!([{"node": nid, "input": inp}]));
    }
    if !seed_b.is_empty() {
        b.insert("seed".into(), Value::Array(seed_b));
    }
    if !steps_b.is_empty() {
        b.insert("steps".into(), Value::Array(steps_b));
    }
    if !width_b.is_empty() {
        b.insert("width".into(), Value::Array(width_b));
    }
    if !height_b.is_empty() {
        b.insert("height".into(), Value::Array(height_b));
    }
    if !frames_b.is_empty() {
        b.insert("frames".into(), Value::Array(frames_b));
    }
    images.sort_by_key(|a| a.parse::<u64>().unwrap_or(u64::MAX));
    let mut modes: Vec<&str> = vec!["text-to-video"];
    if !images.is_empty() {
        b.insert("image".into(), serde_json::json!([{"node": images[0], "input": "image"}]));
        modes.push("image-to-video");
    }
    if images.len() >= 2 {
        b.insert("last_frame".into(), serde_json::json!([{"node": images[1], "input": "image"}]));
        modes.push("first-last-frame");
    }
    let (w0, h0) = original.unwrap_or((1280, 720));
    let mp = ((w0 as f64 * h0 as f64) / 1e6 * 10000.0).round() / 10000.0;
    let r0 = w0 as f64 / h0 as f64;
    let aspect = if (r0 - 16.0 / 9.0).abs() < 0.03 {
        "16:9"
    } else if (r0 - 9.0 / 16.0).abs() < 0.03 {
        "9:16"
    } else if (r0 - 1.0).abs() < 0.03 {
        "1:1"
    } else {
        "16:9"
    };
    let id = format!("user-{}", slugify(&name));
    let bindings_val = Value::Object(b.clone());
    let wf = serde_json::json!({"api": w, "bindings": bindings_val});
    let mut workflows = serde_json::Map::new();
    for m in &modes {
        workflows.insert(mode_key(m).to_string(), wf.clone());
    }
    let aspect_list: Vec<&str> = if aspect == "16:9" { vec!["16:9", "9:16", "1:1"] } else if aspect == "9:16" { vec!["9:16", "16:9", "1:1"] } else { vec!["1:1", "16:9", "9:16"] };
    let recipe = serde_json::json!({
        "id": id,
        "name": name,
        "tagline": "Eigener Workflow",
        "description": "Aus einem ComfyUI-Workflow im API-Format importiert. Prompt, Seed, Breite/Höhe, Frames und Schritte werden automatisch an die erkannten Knoten gebunden.",
        "license": {"name": "Eigener Workflow", "url": "", "gated": false},
        "modes": modes,
        "fps": 24,
        "frame_rule": "linear",
        "duration": {"min": 1, "max": 20, "default": 5, "options": []},
        "resolution": {"default": "original", "aspects": aspect_list, "resolutions": [{"id": "original", "label": format!("Original ({}×{})", w0, h0), "megapixels": mp}]},
        "defaults": {"aspect": aspect, "resolution": "original", "duration": 5, "seed": -1, "loras": []},
        "custom_nodes": [],
        "files": {},
        "variants": [{"id": "default", "label": "Standard", "quality": 1, "min_vram_gb": 0, "min_ram_gb": 0, "workflow_key": "api", "note": "Importierter Workflow – Dateien und Custom Nodes verwaltest du selbst.", "roles": {}}],
        "workflows": Value::Object(workflows),
        "user_imported": true,
    });
    let dir = state.data_dir.join("recipes");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(format!("{}.json", id)), serde_json::to_string_pretty(&recipe).unwrap_or_default()).map_err(|e| e.to_string())?;
    Ok(ImportResult { recipe_id: id, name, problems, missing_nodes, bindings: bindings_val })
}
