import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { T } from "./i18n";

export interface DiskInfo { mount: string; total_gb: number; free_gb: number }
export interface FoundComfy { dir: string; python: string | null; label: string; model_dirs: string[] }
export interface SystemInfo {
  gpu_name: string | null; vram_gb: number; ram_gb: number; cpu: string; os: string;
  disks: DiskInfo[]; comfy_installs: FoundComfy[]; git: boolean; python: string | null;
}
export interface SettingsView {
  comfy_dir: string | null; port: number; model_dirs: string[]; download_dir: string; autostart: boolean; first_run_done: boolean; language: string;
  hf_token_set: boolean; civitai_token_set: boolean; data_dir: string; media_dir: string; auto_model_dirs: string[];
}
export interface ComfyStatus { state: string; message: string; managed: boolean; port: number }

export interface FileView {
  key: string; title: string; kind: string; size: number; sha256: string; folder: string; filename: string; url: string;
  state: "present" | "size_mismatch" | "missing"; path: string | null;
}
export interface VariantView {
  id: string; label: string; quality: number; min_vram_gb: number; min_ram_gb: number; note: string; modes: string[];
  workflow_key: string; workflow_set: string | null; status: "ready" | "partial" | "missing"; present: string[]; missing: string[];
  requires_nodes: string[]; nodes_missing: string[]; download_bytes: number; recommended: boolean; fits: boolean;
}
export interface CustomNodeDef { name: string; title?: string; repo: string; commit?: string; note?: string; installed?: boolean }
export interface RecipeView {
  id: string; name: string; tagline: string; description: string; license: { name?: string; url?: string; gated?: boolean; note?: string };
  kind: "video" | "image"; supports: string[]; supports_negative: boolean;
  modes: string[]; fps: number; duration: { min: number; max: number; default: number; options?: number[] };
  resolution: { default: string; aspects: string[]; resolutions: { id: string; label: string; megapixels: number }[] };
  defaults: { aspect?: string; resolution?: string; duration?: number; steps?: number; seed?: number };
  files: FileView[]; variants: VariantView[]; ready: boolean; recommended_variant: string | null;
  installed_bytes: number; total_bytes: number; custom_nodes: CustomNodeDef[]; user_imported: boolean;
  /** Per full mode name (e.g. "reference"): files (file keys) and node types still missing. */
  mode_missing?: Record<string, { files: string[]; nodes: string[] }>;
  /** How many reference inputs the "ref" workflow accepts. */
  ref_caps?: { images: number; videos: number; audios: number };
}

export interface LoraSel { filename: string; strength: number }
export interface InputRef { path?: string | null; name?: string | null; preview?: string }
export interface GenParams {
  recipe_id: string; variant_id: string; mode: string; prompt: string; negative?: string | null;
  aspect: string; resolution: string; duration: number; seed?: number | null; steps?: number | null;
  loras: LoraSel[]; image?: InputRef | null; last_frame?: InputRef | null; mask?: InputRef | null; count?: number | null;
  ref_images: InputRef[]; ref_videos: InputRef[]; ref_audios: InputRef[]; extra: Record<string, unknown>;
}
export interface MediaFile { filename: string; subfolder: string; path: string }
export interface Translated { kind: string; title: string; message: string; fix: string; raw: string; missing_node: string | null }
export interface Job {
  id: string; recipe_id: string; recipe_name: string; variant_id: string; mode: string; prompt: string; negative: string;
  aspect: string; resolution: string; duration: number; seed: number; steps: number | null; loras: LoraSel[];
  width: number; height: number; frames: number; fps: number;
  status: "queued" | "running" | "done" | "error" | "cancelled" | "submitting"; progress: number; stage: string;
  prompt_id: string | null; created_at: string; started_at: string | null; finished_at: string | null; duration_ms: number | null;
  error: Translated | null; files: MediaFile[]; input_preview: string | null; compare_group: string | null; preset: string | null;
  params_json: GenParams | null; workflow: unknown | null;
}

export interface DownloadItem {
  id: string; file_key: string; recipe_id: string; title: string; url: string; sha256: string; size: number; folder: string;
  filename: string; status: "queued" | "running" | "verifying" | "done" | "skipped" | "paused" | "cancelled" | "error";
  downloaded: number; speed_bps: number; error: string | null; target: string; tag: string | null;
  meta: Record<string, unknown> | null; connections: number;
}
export interface CustomModel {
  id: string; filename: string; title: string; kind: string; base: string | null; size: number; sha256: string; source: string;
  added_at: string; architecture: string | null; rank: number | null;
}
export interface InspectResult {
  format: string; tensors: number; metadata: Record<string, string>; architecture: string | null; rank: number | null;
  base_guess: string | null; confident: boolean; reason: string; suggested_title: string;
}
export interface Preset {
  id: string; title: string; subtitle: string; category: string; preview: string; preview_path: string;
  badge?: string | null; hero_preview?: string | null; scene?: string | null; resolution?: string | null;
  prompt_prefix: string; append_prompt: boolean; negative: string | null; recipe_id: string | null; mode: string | null;
  aspect: string | null; duration: number | null; extra?: Record<string, unknown> | null;
}
export interface ImportResult { recipe_id: string; name: string; problems: string[]; missing_nodes: string[]; bindings: Record<string, unknown> }

export const api = {
  systemInfo: () => invoke<SystemInfo>("system_info"),
  settingsGet: () => invoke<SettingsView>("settings_get"),
  settingsSave: (s: SettingsView) => invoke<SettingsView>("settings_save", { s: {
    comfy_dir: s.comfy_dir, port: s.port, model_dirs: s.model_dirs, download_dir: s.download_dir, autostart: s.autostart, first_run_done: true, language: s.language,
  } }),
  tokensSet: (args: { hf?: string; civitai?: string; clear_hf?: boolean; clear_civitai?: boolean }) => invoke<SettingsView>("tokens_set", args),
  comfyStatus: () => invoke<ComfyStatus>("comfy_status"),
  comfyStart: () => invoke<ComfyStatus>("comfy_start"),
  comfyStop: () => invoke<void>("comfy_stop"),
  comfyConnect: (dir: string) => invoke<SettingsView>("comfy_connect", { dir }),
  engineLog: (lines = 200) => invoke<string>("engine_log", { lines }),
  appLog: () => invoke<string[]>("app_log"),

  recipesList: () => invoke<RecipeView[]>("recipes_list"),
  recipesReload: () => invoke<void>("recipes_reload"),
  submitJob: (params: GenParams, preset: string | null, compare_group: string | null) => invoke<Job>("submit_job", { params, preset, compareGroup: compare_group }),
  jobsList: () => invoke<Job[]>("jobs_list"),
  jobCancel: (id: string) => invoke<void>("job_cancel", { id }),
  jobDelete: (id: string) => invoke<void>("job_delete", { id }),
  previewWorkflow: (params: GenParams) => invoke<unknown>("preview_workflow", { params }),
  openInComfyui: (workflow: unknown, name: string) => invoke<{ path: string; url: string; opened: boolean }>("open_in_comfyui", { workflow, name }),
  openExternal: (target: string) => invoke<void>("open_external", { target }),
  uploadTempImage: (data_base64: string, filename: string) => invoke<string>("upload_temp_image", { dataBase64: data_base64, filename }),
  saveCopy: (src: string, dest: string) => invoke<void>("save_copy", { src, dest }),

  downloadsList: () => invoke<DownloadItem[]>("downloads_list"),
  downloadFile: (recipe_id: string, file_key: string) => invoke<DownloadItem>("download_file", { recipeId: recipe_id, fileKey: file_key }),
  downloadVariant: (recipe_id: string, variant_id: string) => invoke<DownloadItem[]>("download_variant", { recipeId: recipe_id, variantId: variant_id }),
  downloadPause: (id: string) => invoke<void>("download_pause", { id }),
  downloadResume: (id: string) => invoke<void>("download_resume", { id }),
  downloadCancel: (id: string) => invoke<void>("download_cancel", { id }),
  downloadRemove: (id: string) => invoke<void>("download_remove", { id }),
  downloadsClear: () => invoke<void>("downloads_clear"),

  customList: () => invoke<CustomModel[]>("custom_list"),
  customInspect: (path: string) => invoke<InspectResult>("custom_inspect", { path }),
  customImportLocal: (path: string, title: string | null, base: string | null) => invoke<CustomModel>("custom_import_local", { path, title, base }),
  customInspectUrl: (url: string, base: string | null, title: string | null) => invoke<Record<string, unknown>>("custom_inspect_url", { url, base, title }),
  customConfirmDownload: (id: string, base: string | null, title: string | null) => invoke<void>("custom_confirm_download", { id, base, title }),
  customSetBase: (id: string, base: string | null) => invoke<void>("custom_set_base", { id, base }),
  customRemove: (id: string) => invoke<void>("custom_remove", { id }),
  lorasAvailable: (recipe_id: string) => invoke<string[]>("loras_available", { recipeId: recipe_id }),

  installComfy: (dir: string, python: string | null) => invoke<void>("install_comfy", { dir, python }),
  installRunning: () => invoke<boolean>("install_running"),
  installNode: (node: CustomNodeDef) => invoke<string>("install_node", { node }),

  presetsList: () => invoke<Preset[]>("presets_list"),
  importWorkflow: (json_text: string, name: string) => invoke<ImportResult>("import_workflow", { jsonText: json_text, name }),
  deleteUserRecipe: (id: string) => invoke<void>("delete_user_recipe", { id }),
  modelUninstall: (recipe_id: string, file_keys: string[]) => invoke<string[]>("model_uninstall", { recipeId: recipe_id, fileKeys: file_keys }),
};

/** Simple in-app event bus (e.g. "pick-model" from the model browser to the video screen). */
export const bus = new EventTarget();

export function assetUrl(path: string | null | undefined): string {
  if (!path) return "";
  return convertFileSrc(path);
}

export function fmtGB(bytes: number): string {
  if (!bytes) return "0 GB";
  const gb = bytes / 1e9;
  if (gb >= 10) return gb.toFixed(1) + " GB";
  if (gb >= 1) return gb.toFixed(2) + " GB";
  return (bytes / 1e6).toFixed(0) + " MB";
}

export function fmtDur(ms: number | null | undefined): string {
  if (ms == null) return "";
  const s = ms / 1000;
  if (s < 60) return s.toFixed(1).replace(".", ",") + " s";
  return Math.floor(s / 60) + ":" + String(Math.floor(s % 60)).padStart(2, "0") + " min";
}

export function fmtSpeed(bps: number): string {
  if (!bps) return "";
  if (bps > 1e6) return (bps / 1e6).toFixed(1) + " MB/s";
  return (bps / 1e3).toFixed(0) + " KB/s";
}

export const MODE_LABELS: Record<string, string> = {
  t2v: "Text zu Video",
  i2v: "Bild zu Video",
  flf2v: "Erstes & letztes Bild",
  ref: "Referenz",
  t2i: "Text zu Bild",
  i2i: "Bild zu Bild",
  inpaint: "Inpainting",
  sheet: "Charakterbogen",
  upscale: "Hochskalieren",
};
export const IMAGE_MODES = ["t2i", "i2i", "sheet", "inpaint", "upscale"];
export const IMG_EXT = ["png", "jpg", "jpeg", "webp", "bmp"];
export const VID_EXT = ["mp4", "webm", "mov", "mkv", "avi"];
export const AUD_EXT = ["wav", "mp3", "flac", "ogg", "m4a"];
export const isImageFile = (f: { filename: string }) => IMG_EXT.includes((f.filename.split(".").pop() || "").toLowerCase());
export const FULL_MODE: Record<string, string> = {
  t2v: "text-to-video",
  i2v: "image-to-video",
  flf2v: "first-last-frame",
  ref: "reference",
};
export const MODE_KEY: Record<string, string> = {
  "text-to-video": "t2v",
  "image-to-video": "i2v",
  "first-last-frame": "flf2v",
  reference: "ref",
};
/** Display label of a mode in the current UI language. */
export function modeLabel(m: string): string {
  return T(MODE_LABELS[m] ?? m);
}
export const MODE_HINTS: Record<string, string> = {
  t2v: "Beschreibe die Szene – das Modell erzeugt Bild und Ton.",
  i2v: "Wähle ein Startbild und beschreibe, was passieren soll.",
  flf2v: "Wähle ein erstes und ein letztes Bild – dazwischen entsteht die Bewegung.",
  ref: "Gib Referenzbilder, -videos oder -audio an, die im Clip vorkommen sollen.",
};
