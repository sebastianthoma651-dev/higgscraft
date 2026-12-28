use crate::downloads::DownloadItem;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ComfyStatus {
    /// "stopped" | "starting" | "running" | "external" | "error"
    pub state: String,
    pub message: String,
    pub managed: bool,
    pub port: u16,
}

pub struct ComfyState {
    pub child: Mutex<Option<std::process::Child>>,
    pub status: Mutex<ComfyStatus>,
}

pub struct DlControl {
    pub cancel: AtomicBool,
    pub paused: AtomicBool,
}

pub struct AppState {
    pub settings_path: PathBuf,
    pub data_dir: PathBuf,
    pub media_dir: PathBuf,
    pub resources_dir: PathBuf,
    pub install_log: PathBuf,
    pub engine_log: PathBuf,
    pub history_path: PathBuf,
    pub custom_path: PathBuf,
    pub settings: Mutex<crate::settings::Settings>,
    pub client: reqwest::Client,
    pub comfy: ComfyState,
    pub recipes: Mutex<Vec<serde_json::Value>>,
    pub jobs: Mutex<Vec<crate::jobs::Job>>,
    pub downloads: Mutex<Vec<DownloadItem>>,
    pub dl_controls: Mutex<HashMap<String, Arc<DlControl>>>,
    pub custom: Mutex<Vec<crate::custom::CustomModel>>,
    pub log: Mutex<VecDeque<String>>,
    pub install_running: AtomicBool,
    pub app: Mutex<Option<tauri::AppHandle>>,
}

impl AppState {
    pub fn port(&self) -> u16 {
        self.settings.lock().unwrap().port
    }
    pub fn base_url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port())
    }
    pub fn model_dirs(&self) -> Vec<PathBuf> {
        let s = self.settings.lock().unwrap();
        let mut v: Vec<PathBuf> = s.model_dirs.iter().map(PathBuf::from).collect();
        if let Some(d) = &s.comfy_dir {
            let own = PathBuf::from(d).join("models");
            if own.is_dir() && !v.contains(&own) {
                v.push(own);
            }
        }
        // downloaded model files land in <download_dir>/<folder>/<filename>; ComfyUI must see them too
        if !s.download_dir.trim().is_empty() {
            let dl = PathBuf::from(&s.download_dir);
            if !v.contains(&dl) {
                v.push(dl);
            }
        }
        v
    }
    pub fn download_dir(&self) -> PathBuf {
        PathBuf::from(&self.settings.lock().unwrap().download_dir)
    }
    pub fn push_log(&self, line: impl Into<String>) {
        let mut l = self.log.lock().unwrap();
        let ts = chrono::Local::now().format("%H:%M:%S");
        l.push_back(format!("[{}] {}", ts, line.into()));
        while l.len() > 400 {
            l.pop_front();
        }
    }
}
