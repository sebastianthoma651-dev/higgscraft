use std::path::{Path, PathBuf};

/// ComfyUI model folder names we manage (matches folder_paths naming).
pub const MODEL_FOLDERS: &[&str] = &[
    "checkpoints",
    "diffusion_models",
    "text_encoders",
    "clip",
    "vae",
    "loras",
    "latent_upscale_models",
    "upscale_models",
    "model_patches",
    "embeddings",
    "audio_encoders",
    "clip_vision",
];

pub fn dir_size_bytes(path: &Path) -> Option<u64> {
    let md = std::fs::metadata(path).ok()?;
    if md.is_file() {
        Some(md.len())
    } else {
        None
    }
}

pub fn human_gb(bytes: u64) -> f64 {
    bytes as f64 / 1024.0 / 1024.0 / 1024.0
}

/// Extension for media outputs we copy into the app media folder.
pub fn media_ext(filename: &str) -> String {
    Path::new(filename)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_else(|| "mp4".into())
}

pub fn now_iso() -> String {
    chrono::Local::now().to_rfc3339()
}
