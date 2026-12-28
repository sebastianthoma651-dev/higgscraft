use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Settings {
    /// ComfyUI install directory (contains main.py). None => connect to an already running server only.
    pub comfy_dir: Option<String>,
    pub port: u16,
    /// Extra model search directories (in addition to <comfy_dir>/models).
    pub model_dirs: Vec<String>,
    /// Base folder for all downloads; files land in <download_dir>/<folder>/<filename>.
    pub download_dir: String,
    pub autostart: bool,
    pub first_run_done: bool,
    /// UI language: "en" (default) or "de".
    #[serde(default = "default_language")]
    pub language: String,
}

fn default_language() -> String {
    "en".to_string()
}

fn pick_download_base() -> String {
    // Prefer a non-system drive with the most free space (model files are 10-40 GB each).
    let mut disks = sysinfo::Disks::new_with_refreshed_list();
    disks.refresh(true);
    let mut best: Option<(String, u64)> = None;
    for d in disks.list() {
        let mount = d.mount_point().to_string_lossy().replace('/', "\\");
        let letter = mount.chars().next().unwrap_or('C').to_ascii_uppercase();
        if letter.is_ascii_alphabetic() && letter != 'C' {
            let free = d.available_space();
            if best.as_ref().map(|b| free > b.1).unwrap_or(true) {
                best = Some((format!("{}:", letter), free));
            }
        }
    }
    match best {
        Some((root, _)) => format!("{}\\Higgscraft\\Modelle", root),
        None => "C:\\Higgscraft\\Modelle".to_string(),
    }
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            comfy_dir: None,
            port: 8188,
            model_dirs: Vec::new(),
            download_dir: pick_download_base(),
            autostart: true,
            first_run_done: false,
            language: default_language(),
        }
    }
}

impl Settings {
    pub fn load(path: &PathBuf) -> Settings {
        match fs::read_to_string(path) {
            Ok(s) => serde_json::from_str(&s).unwrap_or_default(),
            Err(_) => Settings::default(),
        }
    }
    pub fn save(&self, path: &PathBuf) {
        if let Some(dir) = path.parent() {
            let _ = fs::create_dir_all(dir);
        }
        let _ = fs::write(path, serde_json::to_string_pretty(self).unwrap_or_default());
    }
}

const SERVICE: &str = "filmwerk";
const USER_HF: &str = "huggingface-token";
const USER_CIVITAI: &str = "civitai-token";

pub fn token_get(user: &str) -> Option<String> {
    keyring::Entry::new(SERVICE, user)
        .ok()
        .and_then(|e| e.get_password().ok())
        .filter(|s| !s.is_empty())
}

pub fn token_set(user: &str, value: &str) -> Result<(), String> {
    let e = keyring::Entry::new(SERVICE, user).map_err(|e| e.to_string())?;
    if value.trim().is_empty() {
        let _ = e.delete_credential();
        return Ok(());
    }
    e.set_password(value.trim()).map_err(|e| e.to_string())
}

pub fn hf_token() -> Option<String> {
    token_get(USER_HF)
}
pub fn civitai_token() -> Option<String> {
    token_get(USER_CIVITAI)
}
pub fn hf_set(token: &str) -> Result<(), String> {
    token_set(USER_HF, token)
}
pub fn civitai_set(token: &str) -> Result<(), String> {
    token_set(USER_CIVITAI, token)
}
pub fn hf_has() -> bool {
    hf_token().is_some()
}
pub fn civitai_has() -> bool {
    civitai_token().is_some()
}
