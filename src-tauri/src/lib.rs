//! Higgscraft – local AI video studio on top of an unmodified ComfyUI.
pub mod comfy;
pub mod custom;
pub mod downloads;
pub mod env;
pub mod errors;
pub mod import;
pub mod install;
pub mod jobs;
pub mod recipes;
pub mod settings;
pub mod state;
pub mod util;

use base64::Engine as _;
use recipes::{GenParams, InputRef, RecipeView};
use serde_json::{json, Value};
use state::{AppState, ComfyStatus};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tauri::{Manager, State};
use tauri_plugin_opener::OpenerExt;

type St<'a> = State<'a, Arc<AppState>>;

fn settings_json(state: &AppState) -> Value {
    let s = state.settings.lock().unwrap().clone();
    let mut v = serde_json::to_value(&s).unwrap_or(json!({}));
    v["hf_token_set"] = json!(settings::hf_has());
    v["civitai_token_set"] = json!(settings::civitai_has());
    v["data_dir"] = json!(state.data_dir.to_string_lossy());
    v["media_dir"] = json!(state.media_dir.to_string_lossy());
    v["auto_model_dirs"] = json!(state.model_dirs().iter().map(|p| p.to_string_lossy().to_string()).collect::<Vec<_>>());
    v
}

#[tauri::command]
fn system_info() -> env::SystemInfo {
    env::system_info()
}

#[tauri::command]
fn settings_get(state: St<'_>) -> Value {
    settings_json(&state)
}

#[tauri::command]
fn settings_save(state: St<'_>, mut s: settings::Settings) -> Value {
    if s.port < 1024 {
        s.port = 8188;
    }
    if s.download_dir.trim().is_empty() {
        s.download_dir = settings::Settings::default().download_dir;
    }
    s.model_dirs.retain(|d| !d.trim().is_empty());
    s.save(&state.settings_path);
    *state.settings.lock().unwrap() = s;
    settings_json(&state)
}

#[tauri::command]
fn tokens_set(state: St<'_>, hf: Option<String>, civitai: Option<String>, clear_hf: Option<bool>, clear_civitai: Option<bool>) -> Result<Value, String> {
    if clear_hf.unwrap_or(false) {
        settings::hf_set("")?;
    } else if let Some(t) = hf {
        settings::hf_set(&t)?;
    }
    if clear_civitai.unwrap_or(false) {
        settings::civitai_set("")?;
    } else if let Some(t) = civitai {
        settings::civitai_set(&t)?;
    }
    Ok(settings_json(&state))
}

#[tauri::command]
async fn comfy_status(state: St<'_>) -> Result<ComfyStatus, String> {
    Ok(comfy::refresh_status(state.inner().clone()).await)
}

#[tauri::command]
async fn comfy_start(state: St<'_>) -> Result<ComfyStatus, String> {
    comfy::start_engine(state.inner().clone()).await
}

#[tauri::command]
fn comfy_stop(state: St<'_>) -> Result<(), String> {
    comfy::stop_engine(&state)
}

#[tauri::command]
fn comfy_connect(state: St<'_>, dir: String) -> Result<Value, String> {
    let p = PathBuf::from(dir.trim());
    if !p.join("main.py").is_file() {
        return Err(format!("In {} liegt keine ComfyUI-Installation (main.py fehlt).", p.display()));
    }
    {
        let mut s = state.settings.lock().unwrap();
        s.comfy_dir = Some(p.to_string_lossy().to_string());
        let own = p.join("models");
        let own_s = own.to_string_lossy().to_string();
        if own.is_dir() && !s.model_dirs.contains(&own_s) {
            s.model_dirs.push(own_s);
        }
    }
    // pull in model folders that a ComfyUI Desktop installation shares with this install
    for f in env::find_comfy_installs() {
        if f.dir.eq_ignore_ascii_case(&p.to_string_lossy()) {
            let mut s = state.settings.lock().unwrap();
            for m in f.model_dirs {
                if !s.model_dirs.contains(&m) {
                    s.model_dirs.push(m);
                }
            }
        }
    }
    state.settings.lock().unwrap().save(&state.settings_path);
    Ok(settings_json(&state))
}

#[tauri::command]
fn engine_log(state: St<'_>, lines: Option<usize>) -> String {
    comfy::tail_engine_log(&state.engine_log, lines.unwrap_or(200))
}

#[tauri::command]
fn app_log(state: St<'_>) -> Vec<String> {
    state.log.lock().unwrap().iter().cloned().collect()
}

// ---------------------------------------------------------------- recipes / generation

#[tauri::command]
async fn recipes_list(state: St<'_>) -> Result<Vec<RecipeView>, String> {
    let s = state.inner().clone();
    let info = tauri::async_runtime::spawn_blocking(env::system_info).await.map_err(|e| e.to_string())?;
    let obj = comfy::object_info(&s.client, s.port()).await.ok();
    Ok(recipes::overview(&s, &info, obj.as_ref()))
}

#[tauri::command]
fn recipes_reload(state: St<'_>) {
    let list = recipes::load_recipes(&state);
    *state.recipes.lock().unwrap() = list;
}

#[tauri::command]
async fn submit_job(state: St<'_>, params: GenParams, preset: Option<String>, compare_group: Option<String>) -> Result<jobs::Job, String> {
    jobs::create_job(state.inner().clone(), params, preset, compare_group).await
}

#[tauri::command]
fn jobs_list(state: St<'_>) -> Vec<jobs::Job> {
    state.jobs.lock().unwrap().clone()
}

#[tauri::command]
async fn job_cancel(state: St<'_>, id: String) -> Result<(), String> {
    jobs::cancel_job(state.inner().clone(), &id).await
}

#[tauri::command]
fn job_delete(state: St<'_>, id: String) -> Result<(), String> {
    let media = state.media_dir.to_string_lossy().to_string();
    {
        let mut js = state.jobs.lock().unwrap();
        if let Some(pos) = js.iter().position(|j| j.id == id) {
            let j = js.remove(pos);
            for f in &j.files {
                if f.path.starts_with(&media) {
                    let _ = std::fs::remove_file(&f.path);
                }
            }
            if let Some(p) = &j.input_preview {
                if p.starts_with(&media) {
                    let _ = std::fs::remove_file(p);
                }
            }
        }
    }
    jobs::save_history(&state);
    jobs::emit_jobs(&state);
    Ok(())
}

async fn prepare_workflow(state: &Arc<AppState>, params: &GenParams) -> Result<Value, String> {
    let recipe = recipes::find_recipe(state, &params.recipe_id).ok_or_else(|| format!("Modell {} nicht gefunden", params.recipe_id))?;
    let planned = recipes::plan(&recipe, params, &params.variant_id)?;
    let mut uploaded: HashMap<String, String> = HashMap::new();
    let up = |ir: &InputRef| {
        let st = state.clone();
        let ir = ir.clone();
        async move {
            if let Some(n) = &ir.name {
                if !n.is_empty() {
                    return Ok::<Option<String>, String>(Some(n.clone()));
                }
            }
            if let Some(p) = &ir.path {
                if !p.is_empty() {
                    return Ok(Some(comfy::upload_image_file(&st, p).await?));
                }
            }
            Ok(None)
        }
    };
    if planned.workflow_set == "ref" {
        for (i, ir) in params.ref_images.iter().enumerate() {
            if let Some(n) = up(ir).await? {
                uploaded.insert(format!("ref_images:{}", i), n);
            }
        }
        for (i, ir) in params.ref_videos.iter().enumerate() {
            if let Some(n) = up(ir).await? {
                uploaded.insert(format!("ref_videos:{}", i), n);
            }
        }
        for (i, ir) in params.ref_audios.iter().enumerate() {
            if let Some(n) = up(ir).await? {
                uploaded.insert(format!("ref_audios:{}", i), n);
            }
        }
    } else {
        if let Some(ir) = &params.image {
            if let Some(n) = up(ir).await? {
                uploaded.insert("first_frame".into(), n.clone());
                uploaded.insert("image".into(), n);
            }
        }
        if let Some(ir) = &params.last_frame {
            if let Some(n) = up(ir).await? {
                uploaded.insert("last_frame".into(), n);
            }
        }
        if let Some(ir) = &params.mask {
            if let Some(n) = up(ir).await? {
                uploaded.insert("mask".into(), n);
            }
        }
    }
    recipes::build_workflow(&recipe, params, &planned, &uploaded)
}

#[tauri::command]
async fn preview_workflow(state: St<'_>, params: GenParams) -> Result<Value, String> {
    prepare_workflow(state.inner(), &params).await
}

fn write_workflow_file(state: &AppState, workflow: &Value, name: &str) -> Result<PathBuf, String> {
    let ts = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let fname = format!("Higgscraft_{}_{}.json", import::slugify(name), ts);
    let dir = match state.settings.lock().unwrap().comfy_dir.clone() {
        Some(c) => PathBuf::from(c).join("user").join("default").join("workflows").join("Higgscraft"),
        None => state.data_dir.join("workflows"),
    };
    std::fs::create_dir_all(&dir).map_err(|e| format!("Ordner {} nicht anlegbar: {}", dir.display(), e))?;
    let path = dir.join(fname);
    std::fs::write(&path, serde_json::to_string_pretty(workflow).unwrap_or_default()).map_err(|e| e.to_string())?;
    Ok(path)
}

#[tauri::command]
fn open_in_comfyui(app: tauri::AppHandle, state: St<'_>, workflow: Value, name: String) -> Result<Value, String> {
    let path = write_workflow_file(&state, &workflow, &name)?;
    let url = state.base_url();
    let opened = app.opener().open_url(url.clone(), None::<&str>).is_ok();
    Ok(json!({"path": path.to_string_lossy(), "url": url, "opened": opened}))
}

#[tauri::command]
fn open_external(app: tauri::AppHandle, target: String) -> Result<(), String> {
    if target.starts_with("http://") || target.starts_with("https://") {
        app.opener().open_url(target, None::<&str>).map_err(|e| e.to_string())
    } else {
        app.opener().open_path(target, None::<&str>).map_err(|e| e.to_string())
    }
}

#[tauri::command]
fn upload_temp_image(state: St<'_>, data_base64: String, filename: String) -> Result<String, String> {
    let b64 = data_base64.split_once(',').map(|(_, b)| b).unwrap_or(&data_base64);
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64.trim()).map_err(|e| format!("Bilddaten ungültig: {}", e))?;
    let fname = format!("fw_{}_{}", &uuid::Uuid::new_v4().to_string()[..8], filename);
    tauri::async_runtime::block_on(comfy::upload_image_bytes(&state, fname, bytes))
}

#[tauri::command]
fn save_copy(src: String, dest: String) -> Result<(), String> {
    let s = std::path::Path::new(&src);
    if !s.is_file() {
        return Err("Die Quelldatei existiert nicht mehr.".into());
    }
    std::fs::copy(s, &dest).map_err(|e| format!("Speichern fehlgeschlagen: {}", e))?;
    Ok(())
}

// ---------------------------------------------------------------- downloads

#[tauri::command]
fn downloads_list(state: St<'_>) -> Vec<downloads::DownloadItem> {
    downloads::list(&state)
}

#[tauri::command]
fn download_file(state: St<'_>, recipe_id: String, file_key: String) -> Result<downloads::DownloadItem, String> {
    downloads::enqueue_recipe_file(state.inner(), &recipe_id, &file_key)
}

#[tauri::command]
fn download_variant(state: St<'_>, recipe_id: String, variant_id: String) -> Result<Vec<downloads::DownloadItem>, String> {
    downloads::enqueue_recipe_variant(state.inner(), &recipe_id, &variant_id)
}

#[tauri::command]
fn download_pause(state: St<'_>, id: String) {
    downloads::pause(state.inner(), &id);
}

#[tauri::command]
fn download_resume(state: St<'_>, id: String) {
    downloads::resume(state.inner(), &id);
}

#[tauri::command]
fn download_cancel(state: St<'_>, id: String) {
    downloads::cancel(state.inner(), &id);
}

#[tauri::command]
fn download_remove(state: St<'_>, id: String) {
    downloads::remove_item(state.inner(), &id);
}

#[tauri::command]
fn downloads_clear(state: St<'_>) {
    downloads::clear_finished(state.inner());
}

// ---------------------------------------------------------------- custom LoRAs

#[tauri::command]
fn custom_list(state: St<'_>) -> Vec<custom::CustomModel> {
    custom::list(&state)
}

#[tauri::command]
async fn custom_inspect(path: String) -> Result<custom::InspectResult, String> {
    tauri::async_runtime::spawn_blocking(move || custom::inspect_file(&path)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn custom_import_local(state: St<'_>, path: String, title: Option<String>, base: Option<String>) -> Result<custom::CustomModel, String> {
    let s = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || custom::import_local(&s, path, title, base)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn custom_inspect_url(state: St<'_>, url: String, base: Option<String>, title: Option<String>) -> Result<Value, String> {
    custom::inspect_lora_url(state.inner(), url, base, title).await
}

#[tauri::command]
fn custom_confirm_download(state: St<'_>, id: String, base: Option<String>, title: Option<String>) -> Result<(), String> {
    let mut filename = String::new();
    let mut done = false;
    {
        let mut dls = state.downloads.lock().unwrap();
        if let Some(it) = dls.iter_mut().find(|d| d.id == id) {
            filename = it.filename.clone();
            done = it.status == "done";
            if let Some(m) = it.meta.as_mut() {
                m["base"] = json!(base);
                if let Some(t) = &title {
                    if !t.trim().is_empty() {
                        m["title"] = json!(t);
                        it.title = t.clone();
                    }
                }
            }
        }
    }
    if done && !filename.is_empty() {
        let id_opt = state.custom.lock().unwrap().iter().find(|c| c.filename.eq_ignore_ascii_case(&filename)).map(|c| c.id.clone());
        if let Some(cid) = id_opt {
            custom::set_base(state.inner(), &cid, base)?;
        }
    }
    Ok(())
}

#[tauri::command]
fn custom_set_base(state: St<'_>, id: String, base: Option<String>) -> Result<(), String> {
    custom::set_base(state.inner(), &id, base)
}

#[tauri::command]
fn custom_remove(state: St<'_>, id: String) -> Result<(), String> {
    custom::remove_registration(state.inner(), &id)
}

#[tauri::command]
fn loras_available(state: St<'_>, recipe_id: String) -> Vec<String> {
    custom::available_loras(&state, &recipe_id)
}

// ---------------------------------------------------------------- installer

#[tauri::command]
fn install_comfy(app: tauri::AppHandle, state: St<'_>, dir: String, python: Option<String>) -> Result<(), String> {
    if state.install_running.load(Ordering::SeqCst) {
        return Err("Eine Installation läuft bereits.".into());
    }
    install::start_install(app, state.inner().clone(), dir, python);
    Ok(())
}

#[tauri::command]
fn install_running(state: St<'_>) -> bool {
    state.install_running.load(Ordering::SeqCst)
}

#[tauri::command]
async fn install_node(state: St<'_>, node: Value) -> Result<String, String> {
    let s = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || install::install_custom_node(&s, &node)).await.map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------- presets / import

#[tauri::command]
fn presets_list(state: St<'_>) -> Vec<Value> {
    let presets = install::load_presets(&state);
    let mut out = Vec::new();
    for p in presets {
        let mut v = serde_json::to_value(&p).unwrap_or(json!({}));
        let rel = PathBuf::from("presets").join(&p.preview);
        let candidates = vec![state.resources_dir.join(&rel), PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join(&rel)];
        let abs = candidates.into_iter().find(|c| c.is_file());
        v["preview_path"] = json!(abs.map(|a| a.to_string_lossy().to_string()).unwrap_or_default());
        out.push(v);
    }
    out
}

#[tauri::command]
async fn import_workflow(state: St<'_>, json_text: String, name: String) -> Result<import::ImportResult, String> {
    let s = state.inner().clone();
    let obj = comfy::object_info(&s.client, s.port()).await.ok();
    let res = import::import_workflow(&s, &json_text, name, obj.as_ref())?;
    let list = recipes::load_recipes(&s);
    *s.recipes.lock().unwrap() = list;
    Ok(res)
}

/// Removes model files belonging to a recipe from the model folders (explicit user confirmation happens in the UI).
#[tauri::command]
fn model_uninstall(state: St<'_>, recipe_id: String, file_keys: Vec<String>) -> Result<Vec<String>, String> {
    let recipe = recipes::find_recipe(&state, &recipe_id).ok_or("Modell nicht gefunden")?;
    if state.jobs.lock().unwrap().iter().any(|j| j.recipe_id == recipe_id && matches!(j.status.as_str(), "queued" | "submitting" | "running")) {
        return Err("Für dieses Modell läuft noch ein Auftrag – bitte warten oder abbrechen.".into());
    }
    let dirs = state.model_dirs();
    let canonical_dirs: Vec<PathBuf> = dirs.iter().filter_map(|d| d.canonicalize().ok()).collect();
    let mut deleted: Vec<String> = Vec::new();
    for key in file_keys {
        let f = match recipe["files"].get(&key) {
            Some(f) => f,
            None => return Err(format!("Unbekannte Datei: {}", key)),
        };
        let folder = f["folder"].as_str().unwrap_or("");
        let filename = f["filename"].as_str().unwrap_or("");
        if filename.is_empty() {
            continue;
        }
        let path = match recipes::find_file_in_dirs(&dirs, folder, filename) {
            Some(p) => p,
            None => continue,
        };
        // only ever delete the exact file inside one of the configured model folders
        let canon = path.canonicalize().map_err(|e| e.to_string())?;
        if !canonical_dirs.iter().any(|d| canon.starts_with(d)) || canon.file_name().map(|n| n != std::ffi::OsStr::new(filename)).unwrap_or(true) {
            return Err(format!("Datei liegt nicht in einem Modellordner: {}", path.display()));
        }
        std::fs::remove_file(&canon).map_err(|e| format!("{} konnte nicht gelöscht werden: {}", canon.display(), e))?;
        deleted.push(canon.to_string_lossy().to_string());
    }
    Ok(deleted)
}

#[tauri::command]
fn delete_user_recipe(state: St<'_>, id: String) -> Result<(), String> {
    if !id.starts_with("user-") {
        return Err("Nur importierte Workflows können gelöscht werden.".into());
    }
    let path = state.data_dir.join("recipes").join(format!("{}.json", id));
    if path.is_file() {
        std::fs::remove_file(&path).map_err(|e| e.to_string())?;
    }
    let list = recipes::load_recipes(&state);
    *state.recipes.lock().unwrap() = list;
    Ok(())
}

// ---------------------------------------------------------------- entry point

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let handle = app.handle().clone();
            let data_dir = handle.path().app_data_dir().unwrap_or_else(|_| PathBuf::from("."));
            let _ = std::fs::create_dir_all(&data_dir);
            let media_dir = data_dir.join("media");
            let _ = std::fs::create_dir_all(&media_dir);
            let resources_dir = handle.path().resource_dir().unwrap_or_else(|_| data_dir.clone());
            let settings_path = data_dir.join("settings.json");
            let defaults = settings::Settings::default();
            let settings = settings::Settings::load(&settings_path);
            // first run defaults: adopt the best-guess download dir when the stored one is the default placeholder
            let _ = &defaults;
            let client = reqwest::Client::builder().user_agent("Higgscraft/1.0").build().unwrap_or_default();
            let state = Arc::new(AppState {
                settings_path: settings_path.clone(),
                data_dir: data_dir.clone(),
                media_dir,
                resources_dir,
                install_log: data_dir.join("install.log"),
                engine_log: data_dir.join("engine.log"),
                history_path: data_dir.join("history.json"),
                custom_path: data_dir.join("custom.json"),
                settings: std::sync::Mutex::new(settings.clone()),
                client,
                comfy: state::ComfyState {
                    child: std::sync::Mutex::new(None),
                    status: std::sync::Mutex::new(ComfyStatus { state: "stopped".into(), message: "Nicht verbunden".into(), managed: false, port: settings.port }),
                },
                recipes: std::sync::Mutex::new(Vec::new()),
                jobs: std::sync::Mutex::new(Vec::new()),
                downloads: std::sync::Mutex::new(Vec::new()),
                dl_controls: std::sync::Mutex::new(HashMap::new()),
                custom: std::sync::Mutex::new(Vec::new()),
                log: std::sync::Mutex::new(std::collections::VecDeque::new()),
                install_running: std::sync::atomic::AtomicBool::new(false),
                app: std::sync::Mutex::new(Some(handle.clone())),
            });
            *state.recipes.lock().unwrap() = recipes::load_recipes(&state);
            jobs::load_history(&state);
            custom::load_custom(&state);
            app.manage(state.clone());

            jobs::spawn_dispatcher(state.clone());
            jobs::spawn_ws(state.clone());
            downloads::spawn_pump(state.clone());

            // engine: start the managed ComfyUI or detect an already running server
            let st = state.clone();
            std::thread::spawn(move || {
                let rt = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
                    Ok(r) => r,
                    Err(_) => return,
                };
                rt.block_on(async {
                    let s = st.settings.lock().unwrap().clone();
                    if s.autostart && s.comfy_dir.is_some() {
                        if let Err(e) = comfy::start_engine(st.clone()).await {
                            st.push_log(format!("Engine-Start: {}", e));
                            comfy::refresh_status(st.clone()).await;
                        }
                    } else {
                        comfy::refresh_status(st.clone()).await;
                    }
                });
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            system_info,
            settings_get,
            settings_save,
            tokens_set,
            comfy_status,
            comfy_start,
            comfy_stop,
            comfy_connect,
            engine_log,
            app_log,
            recipes_list,
            recipes_reload,
            submit_job,
            jobs_list,
            job_cancel,
            job_delete,
            preview_workflow,
            open_in_comfyui,
            open_external,
            upload_temp_image,
            downloads_list,
            download_file,
            download_variant,
            download_pause,
            download_resume,
            download_cancel,
            download_remove,
            downloads_clear,
            custom_list,
            custom_inspect,
            custom_import_local,
            custom_inspect_url,
            custom_confirm_download,
            custom_set_base,
            custom_remove,
            loras_available,
            install_comfy,
            install_running,
            install_node,
            presets_list,
            save_copy,
            import_workflow,
            delete_user_recipe,
            model_uninstall
        ])
        .build(tauri::generate_context!())
        .expect("Higgscraft konnte nicht gestartet werden")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(state) = app_handle.try_state::<Arc<AppState>>() {
                    let _ = comfy::stop_engine(&state);
                    jobs::save_history(&state);
                }
            }
        });
}
