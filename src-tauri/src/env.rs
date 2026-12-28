use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Serialize, Clone, Debug)]
pub struct DiskInfo {
    pub mount: String,
    pub total_gb: f64,
    pub free_gb: f64,
}

#[derive(Serialize, Clone, Debug)]
pub struct FoundComfy {
    pub dir: String,
    pub python: Option<String>,
    pub label: String,
    pub model_dirs: Vec<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct SystemInfo {
    pub gpu_name: Option<String>,
    pub vram_gb: f64,
    pub ram_gb: f64,
    pub cpu: String,
    pub os: String,
    pub disks: Vec<DiskInfo>,
    pub comfy_installs: Vec<FoundComfy>,
    pub git: bool,
    pub python: Option<String>,
}

fn nvidia_smi() -> Option<(String, f64)> {
    let mut cmd = Command::new("nvidia-smi");
    cmd.args(["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let line = text.lines().next()?.trim().to_string();
    let mut parts = line.rsplitn(2, ',');
    let mem: f64 = parts.next()?.trim().parse().ok()?;
    let name = parts.next()?.trim().to_string();
    Some((name, mem / 1024.0))
}

fn is_comfy_dir(p: &Path) -> bool {
    p.join("main.py").is_file() && p.join("comfy").is_dir()
}

fn python_for(dir: &Path) -> Option<String> {
    let venv = dir.join(".venv").join("Scripts").join("python.exe");
    if venv.is_file() {
        return Some(venv.to_string_lossy().to_string());
    }
    let embed = dir.join("python_embeded").join("python.exe");
    if embed.is_file() {
        return Some(embed.to_string_lossy().to_string());
    }
    let venv_bin = dir.join("venv").join("Scripts").join("python.exe");
    if venv_bin.is_file() {
        return Some(venv_bin.to_string_lossy().to_string());
    }
    None
}

fn shared_models_for(dir: &Path) -> Vec<String> {
    let mut out = Vec::new();
    // ComfyUI Desktop layout: ...\Comfy-Desktop\ComfyUI-Installs\<name>\ComfyUI
    for anc in dir.ancestors() {
        let cand = anc.join("ComfyUI-Shared").join("models");
        if cand.is_dir() && !out.contains(&cand.to_string_lossy().to_string()) {
            out.push(cand.to_string_lossy().to_string());
        }
        let cand2 = anc.join("ComfyUI-Shared");
        if cand2.join("models").is_dir() {
            let s = cand2.join("models").to_string_lossy().to_string();
            if !out.contains(&s) {
                out.push(s);
            }
        }
        if out.len() >= 1 && anc.file_name().map(|n| n == "Comfy-Desktop").unwrap_or(false) {
            break;
        }
    }
    out
}

pub fn find_comfy_installs() -> Vec<FoundComfy> {
    let mut found: Vec<FoundComfy> = Vec::new();
    let mut cands: Vec<(PathBuf, String)> = Vec::new();
    let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
    if !local.is_empty() {
        let inst = PathBuf::from(&local).join("Comfy-Desktop").join("ComfyUI-Installs");
        if let Ok(rd) = std::fs::read_dir(&inst) {
            for e in rd.flatten() {
                let d = e.path().join("ComfyUI");
                if is_comfy_dir(&d) {
                    cands.push((d, "ComfyUI Desktop".into()));
                }
            }
        }
        let portable = PathBuf::from(&local).join("Programs").join("ComfyUI");
        if is_comfy_dir(&portable) {
            cands.push((portable, "ComfyUI".into()));
        }
    }
    if let Ok(home) = std::env::var("USERPROFILE") {
        for n in ["ComfyUI", "ComfyUI_windows_portable", "Documents\\ComfyUI"] {
            let d = PathBuf::from(&home).join(n);
            if is_comfy_dir(&d) {
                cands.push((d, "ComfyUI".into()));
            }
            let d2 = PathBuf::from(&home).join("ComfyUI_windows_portable").join("ComfyUI");
            if is_comfy_dir(&d2) {
                cands.push((d2, "ComfyUI Portable".into()));
            }
        }
    }
    for root in ["C:", "D:", "E:"] {
        for n in ["ComfyUI", "ComfyUI_portable\\ComfyUI", "AI\\ComfyUI", "Tools\\ComfyUI"] {
            let d = PathBuf::from(format!("{}\\{}", root, n));
            if is_comfy_dir(&d) {
                cands.push((d, "ComfyUI".into()));
            }
        }
    }
    for (d, label) in cands {
        let s = d.to_string_lossy().to_string();
        if found.iter().any(|f| f.dir == s) {
            continue;
        }
        let mut model_dirs = shared_models_for(&d);
        let own = d.join("models");
        if own.is_dir() {
            model_dirs.push(own.to_string_lossy().to_string());
        }
        found.push(FoundComfy {
            dir: s,
            python: python_for(&d),
            label,
            model_dirs,
        });
    }
    found
}

fn detect_python() -> Option<String> {
    for cand in ["python", "py"] {
        let mut cmd = Command::new(cand);
        if cand == "py" {
            cmd.arg("-3");
        }
        cmd.arg("--version");
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);
        if let Ok(o) = cmd.output() {
            if o.status.success() {
                return Some(cand.to_string());
            }
        }
    }
    None
}

fn detect_git() -> bool {
    let mut cmd = Command::new("git");
    cmd.arg("--version");
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.output().map(|o| o.status.success()).unwrap_or(false)
}

pub fn system_info() -> SystemInfo {
    let (gpu_name, vram_gb) = match nvidia_smi() {
        Some((n, v)) => (Some(n), v),
        None => (None, 0.0),
    };
    let mut sys = sysinfo::System::new();
    sys.refresh_memory();
    let ram_gb = sys.total_memory() as f64 / 1024.0 / 1024.0 / 1024.0;
    let cpu = sys.cpus().first().map(|c| c.brand().trim().to_string()).unwrap_or_default();
    let mut disks = sysinfo::Disks::new_with_refreshed_list();
    disks.refresh(true);
    let mut disk_infos: Vec<DiskInfo> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for d in disks.list() {
        let mount = d.mount_point().to_string_lossy().replace('/', "\\");
        let letter = mount.chars().next().unwrap_or('?').to_ascii_uppercase();
        if !letter.is_ascii_alphabetic() || !seen.insert(letter) {
            continue;
        }
        if d.total_space() == 0 {
            continue;
        }
        disk_infos.push(DiskInfo {
            mount: format!("{}:", letter),
            total_gb: d.total_space() as f64 / 1e9,
            free_gb: d.available_space() as f64 / 1e9,
        });
    }
    SystemInfo {
        gpu_name,
        vram_gb: (vram_gb * 10.0).round() / 10.0,
        ram_gb: (ram_gb * 10.0).round() / 10.0,
        cpu,
        os: format!("{} {}", sysinfo::System::name().unwrap_or_default(), sysinfo::System::os_version().unwrap_or_default()),
        disks: disk_infos,
        comfy_installs: find_comfy_installs(),
        git: detect_git(),
        python: detect_python(),
    }
}

/// Free space in GB on the drive that holds `path` (walks up to an existing ancestor).
pub fn free_gb_for(path: &Path) -> Option<f64> {
    let mut p = path.to_path_buf();
    while !p.exists() {
        if !p.pop() {
            return None;
        }
    }
    let prefix = p.components().next()?;
    let mut disks = sysinfo::Disks::new_with_refreshed_list();
    disks.refresh(true);
    for d in disks.list() {
        if d.mount_point().components().next() == Some(prefix.clone()) {
            return Some(d.available_space() as f64 / 1e9);
        }
    }
    None
}
