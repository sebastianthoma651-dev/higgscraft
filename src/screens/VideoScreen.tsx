import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { api, assetUrl, AUD_EXT, bus, fmtDur, FULL_MODE, GenParams, IMG_EXT, InputRef, Job, LoraSel, MODE_HINTS, modeLabel, RecipeView, VariantView, VID_EXT } from "../api";
import { Bar, IconAudio, IconCheck, IconChevron, IconCompare, IconExternal, IconFilter, IconImage, IconPlay, IconPlus, IconRefresh, IconSearch, IconSpark, IconTrash, IconUpload, IconVideo, IconWarning, IconX, Modal, Popover, Spinner, useToast } from "../ui";
import { useApp } from "../App";
import { artOf, dimsFor, handoff, modeReady, modelVideo, pending, pickVariant, refCaps, variantReady, variantSupports } from "../recipe";
import { fmtRemaining, ResultPlayer, SmartVideo, useJobPreview, useNow } from "../video";
import { ModelPicker } from "../ModelPicker";
import { PresetBrowser, PresetCard, applyPresetText, fullPresetPrompt, stripPreset } from "../presets";

import { T, TB } from "../i18n";

const extOf = (p: string) => (p.split(".").pop() || "").toLowerCase();

/** Turns "@Bild 1" / "@image1" / "@video2" / "@audio1" mentions into the wording the models expect ("Image 1", ...). */
const UPLOADS_KEY = "higgscraft.uploads.v1";
/** Local list of files the user has added before, so the picker's Uploads tab shows a real library. */
function loadUploads(): InputRef[] {
  try {
    const a = JSON.parse(localStorage.getItem(UPLOADS_KEY) || "[]");
    return Array.isArray(a) ? (a as unknown[]).filter((x): x is string => typeof x === "string").map((x) => ({ path: x, preview: assetUrl(x) })) : [];
  } catch { return []; }
}
function rememberUploads(paths: string[]) {
  try {
    const cur = JSON.parse(localStorage.getItem(UPLOADS_KEY) || "[]") as string[];
    const next = [...paths, ...(Array.isArray(cur) ? cur : []).filter((x) => !paths.includes(x))].slice(0, 60);
    localStorage.setItem(UPLOADS_KEY, JSON.stringify(next));
  } catch { /* storage unavailable: the library just stays empty */ }
}

/** Prompt text with "@image1" / "@video2" / "@audio1" reference mentions highlighted. */
export function renderPromptHighlight(text: string): React.ReactNode {
  const parts = text.split(/(@(?:image|video|audio)\d+)/gi);
  return parts.map((part, i) => (/^@(?:image|video|audio)\d+$/i.test(part) ? <span key={i} className="mention-chip">{part}</span> : part));
}
/** Appends a reference mention like "@image2" to the prompt unless it is already there. */
export function addRefMention(prompt: string, kind: "image" | "video" | "audio", n: number): string {
  if (new RegExp(`@${kind}${n}(?!\\d)`, "i").test(prompt)) return prompt;
  const token = `@${kind}${n}`;
  const trimmed = prompt.replace(/\s+$/, "");
  return trimmed ? `${trimmed} ${token} ` : `${token} `;
}
/** Removes the mention of a removed reference and renumbers the mentions of the ones after it. */
export function removeRefMention(prompt: string, kind: "image" | "video" | "audio", n: number): string {
  let out = prompt.replace(new RegExp(`@${kind}${n}(?!\\d)[ \\t]?`, "gi"), "");
  out = out.replace(new RegExp(`@(${kind})(\\d+)`, "gi"), (m, k: string, d: string) => (Number(d) > n ? `@${k}${Number(d) - 1}` : m));
  return out.replace(/[ \t]{2,}/g, " ");
}

export function expandRefMentions(text: string): string {
  return text.replace(/@\s*(bild|image|img|video|audio)\s*[-_]?\s*(\d+)/gi, (_, k: string, n: string) => {
    const kind = k.toLowerCase();
    return kind.startsWith("v") ? `Video ${n}` : kind === "audio" ? `Audio ${n}` : `Image ${n}`;
  });
}
const SHORT_MODE: Record<string, string> = { t2v: "Text", i2v: "Bild", flf2v: "Frames", ref: "Referenz" };

export default function VideoScreen() {
  const app = useApp();
  const toast = useToast();
  const { recipes: allRecipes, jobs, comfy, presets, navigate } = app;
  const recipes = useMemo(() => allRecipes.filter((r) => r.kind !== "image"), [allRecipes]);

  const [mode, setMode] = useState("t2v");
  const [recipeId, setRecipeId] = useState("");
  const [variantId, setVariantId] = useState("");
  const [prompt, setPrompt] = useState("");
  const [negative, setNegative] = useState("");
  const [aspect, setAspect] = useState("16:9");
  const [resolution, setResolution] = useState("");
  const [duration, setDuration] = useState(4);
  const [seed, setSeed] = useState("-1");
  const [steps, setSteps] = useState("");
  const [loras, setLoras] = useState<LoraSel[]>([]);
  const [availableLoras, setAvailableLoras] = useState<string[]>([]);
  const [image, setImage] = useState<InputRef | null>(null);
  const [lastFrame, setLastFrame] = useState<InputRef | null>(null);
  const [refImages, setRefImages] = useState<InputRef[]>([]);
  const [refVideos, setRefVideos] = useState<InputRef[]>([]);
  const [refAudios, setRefAudios] = useState<InputRef[]>([]);
  // Media picker for reference mode (opened by the "Referenzen" card)
  const [picker, setPicker] = useState<{ kind: "image" | "video" | "audio"; tab: "uploads" | "images" | "videos" } | null>(null);
  const [pickJobs, setPickJobs] = useState<Job[] | null>(null);
  const [uploadLib, setUploadLib] = useState<InputRef[]>(() => loadUploads());
  // "@" mention dropdown in the prompt (reference mode)
  const [mention, setMention] = useState<{ at: number; query: string; sel: number } | null>(null);
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const hlRef = useRef<HTMLDivElement | null>(null);
  /** Applies a text change to the prompt (and to the user's own text when a preset wraps it). */
  const editPrompt = (fn: (p: string) => string) => {
    setPrompt(fn);
    const pid = presetIdRef.current;
    if (pid) {
      const p = presets.find((x) => x.id === pid);
      if (p) presetBaseRef.current = fn(presetBaseRef.current);
    }
  };
  const removeRef = (kind: "image" | "video" | "audio", i: number) => {
    if (kind === "image") setRefImages(refImages.filter((_, x) => x !== i));
    else if (kind === "video") setRefVideos(refVideos.filter((_, x) => x !== i));
    else setRefAudios(refAudios.filter((_, x) => x !== i));
    editPrompt((p) => removeRefMention(p, kind, i + 1));
  };
  const mentionSearchRef = useRef<HTMLInputElement | null>(null);
  const mentionPopRef = useRef<HTMLDivElement | null>(null);
  const promptBoxRef = useRef<HTMLDivElement | null>(null);
  const [mentionPos, setMentionPos] = useState<{ left: number; top: number; width: number }>({ left: 0, top: 0, width: 0 });
  const [compare, setCompare] = useState(false);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [presetId, setPresetId] = useState<string | null>(null);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [trackId, setTrackId] = useState<string | null>(null);
  const [compareGroup, setCompareGroup] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [showRaw, setShowRaw] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [installingNode, setInstallingNode] = useState<string | null>(null);

  const recipe = allRecipes.find((r) => r.id === recipeId) ?? recipes.find((r) => { const v = pickVariant(r, mode); return v && variantReady(v); }) ?? recipes[0];
  const variant = recipe ? (recipe.variants.find((v) => v.id === variantId) ?? pickVariant(recipe, mode)) : undefined;

  useEffect(() => {
    if (!recipeId && recipes.length) {
      const r = recipes.find((x) => x.variants.some((v) => v.recommended && variantReady(v))) ?? recipes[0];
      const v = pickVariant(r, "t2v");
      setRecipeId(r.id);
      setVariantId(v?.id ?? "");
      setAspect(r.defaults.aspect ?? "16:9");
      setResolution(r.defaults.resolution ?? r.resolution.default);
      setDuration(r.defaults.duration ?? r.duration.default);
      setSteps(r.defaults.steps ? String(r.defaults.steps) : "");
    }
  }, [recipes, recipeId]);

  useEffect(() => {
    const h = (e: Event) => {
      const d = (e as CustomEvent).detail as { recipeId: string; variantId?: string; mode?: string };
      const r = recipes.find((x) => x.id === d.recipeId);
      if (!r) return;
      const can = (m: string) => modeReady(r, m) && r.variants.some((v) => variantSupports(v, m) && variantReady(v));
      let m = d.mode && can(d.mode) ? d.mode : mode;
      if (!(d.variantId && r.variants.some((v) => v.id === d.variantId && variantSupports(v, m))) && !can(m)) {
        m = ["t2v", "i2v", "flf2v", "ref"].find((x) => !!pickVariant(r, x)) ?? m;
      }
      if (m !== mode) setMode(m);
      const v = (d.variantId && r.variants.find((x) => x.id === d.variantId)) || pickVariant(r, m) || pickVariant(r, "t2v");
      setRecipeId(r.id); setVariantId(v?.id ?? "");
      setAspect(r.defaults.aspect ?? r.resolution.aspects?.[0] ?? "16:9");
      setResolution(r.defaults.resolution ?? r.resolution.default);
      setDuration(r.defaults.duration ?? r.duration.default);
      setSteps(r.defaults.steps ? String(r.defaults.steps) : "");
      setLoras([]); setPresetId(null); setTrackId(null); setCompareGroup(null);
    };
    bus.addEventListener("pick-model", h);
    return () => bus.removeEventListener("pick-model", h);
  }, [recipes, mode]);

  // hand-off from the image screen ("Als Startbild für Video" / "Als Referenz")
  useEffect(() => {
    if (handoff.startImage) {
      const img = handoff.startImage; handoff.startImage = null;
      const r = recipes.find((x) => x.variants.some((v) => variantSupports(v, "i2v") && variantReady(v)));
      if (r) { setRecipeId(r.id); setVariantId(pickVariant(r, "i2v")?.id ?? ""); setMode("i2v"); setImage(img); setPresetId(null); toast("ok", T("Bild als Startframe übernommen.")); }
      else toast("error", T("Kein Video-Modell mit Bild-zu-Video verfügbar."));
    }
    if (handoff.refImages.length) {
      const imgs = handoff.refImages.slice(); handoff.refImages = [];
      const r = recipes.find((x) => modeReady(x, "ref") && x.variants.some((v) => variantSupports(v, "ref") && variantReady(v)));
      if (r) { setRecipeId(r.id); setVariantId(pickVariant(r, "ref")?.id ?? ""); setMode("ref"); setRefImages(imgs.slice(0, refCaps(r).images)); setPresetId(null); toast("ok", imgs.length > 1 ? T(`${imgs.length} Bilder als Referenz übernommen.`, `${imgs.length} images used as reference.`) : T("Bild als Referenz übernommen.")); }
      else toast("error", T("Kein Video-Modell mit Referenz-Modus verfügbar."));
    }
  }, [recipes, toast]);

  // mode requests coming from the top nav menu ("Text zu Video" / "Referenz zu Video" / …)
  const requestModeRef = useRef<(m: string) => void>(() => {});
  requestModeRef.current = (m: string) => {
    const r = recipes.find((x) => modeReady(x, m) && x.variants.some((v) => variantSupports(v, m) && variantReady(v)));
    if (!r) { toast("error", T("Kein Video-Modell mit diesem Modus verfügbar.")); return; }
    setRecipeId(r.id); setVariantId(pickVariant(r, m)?.id ?? ""); setMode(m);
    setPresetId(null); setTrackId(null); setCompare(false);
  };
  useEffect(() => {
    const h = (e: Event) => {
      const d = (e as CustomEvent).detail as { screen?: string; mode?: string };
      if (d.screen === "video" && d.mode) requestModeRef.current(d.mode);
    };
    bus.addEventListener("set-mode", h);
    return () => bus.removeEventListener("set-mode", h);
  }, []);
  useEffect(() => {
    if (pending.screenMode?.screen === "video" && recipes.length) {
      const m = pending.screenMode.mode; pending.screenMode = null;
      requestModeRef.current(m);
    }
  }, [recipes]);
  useEffect(() => {
    if (pending.pickModel?.screen === "video" && recipes.length) {
      const id = pending.pickModel.recipeId; pending.pickModel = null;
      const r = recipes.find((x) => x.id === id);
      if (!r) return;
      const m = ["t2v", "i2v", "flf2v", "ref"].find((x) => !!pickVariant(r, x));
      if (!m) { toast("error", T("Für dieses Modell sind noch keine Dateien installiert.")); return; }
      setRecipeId(r.id); setVariantId(pickVariant(r, m)?.id ?? ""); setMode(m);
      setPresetId(null); setTrackId(null); setCompare(false);
    }
  }, [recipes, toast]);

  const reuseRef = useRef<(j: Job) => void>(() => {});
  reuseRef.current = (j: Job) => { applyRecipeFromJob(j); setTrackId(null); setCompareGroup(null); setSubmitError(null); setCompare(false); };
  const lastRef = useRef<(j: Job) => void>(() => {});
  lastRef.current = (j: Job) => { void lastFrameAsStart(j); };
  useEffect(() => {
    const h1 = (e: Event) => reuseRef.current((e as CustomEvent).detail as Job);
    const h2 = (e: Event) => lastRef.current((e as CustomEvent).detail as Job);
    bus.addEventListener("reuse-job", h1);
    bus.addEventListener("last-frame", h2);
    return () => { bus.removeEventListener("reuse-job", h1); bus.removeEventListener("last-frame", h2); };
  }, []);

  useEffect(() => {
    if (recipe) api.lorasAvailable(recipe.id).then(setAvailableLoras).catch(() => setAvailableLoras([]));
  }, [recipe?.id, jobs.length]);

  const selectRecipe = useCallback((r: RecipeView, keepMode = true) => {
    const v = pickVariant(r, keepMode ? mode : "t2v");
    setRecipeId(r.id);
    setVariantId(v?.id ?? "");
    setAspect(r.defaults.aspect ?? r.resolution.aspects?.[0] ?? "16:9");
    setResolution(r.defaults.resolution ?? r.resolution.default);
    setDuration(r.defaults.duration ?? r.duration.default);
    setSteps(r.defaults.steps ? String(r.defaults.steps) : "");
    setLoras([]);
    setPresetId(null);
  }, [mode]);

  const changeMode = useCallback((m: string) => {
    // a mode is only selectable when the current model really has a ready variant for it
    if (!recipe || !modeReady(recipe, m) || !recipe.variants.some((x) => variantSupports(x, m) && variantReady(x))) return;
    setMode(m);
    const v = recipe.variants.find((x) => x.id === variantId);
    if (!v || !variantSupports(v, m)) {
      const nv = pickVariant(recipe, m);
      if (nv) setVariantId(nv.id);
    }
  }, [recipe, variantId]);

  // picking a model that cannot do the current mode falls back to a mode it supports
  const pickModel = useCallback((r: RecipeView, v?: VariantView) => {
    let m = mode;
    let vv = v;
    if (!vv || !variantSupports(vv, m)) {
      const fm = ["t2v", "i2v", "flf2v", "ref"].find((x) => !!pickVariant(r, x)) ?? m;
      m = fm;
      vv = pickVariant(r, m);
      setMode(m);
    }
    setRecipeId(r.id);
    setVariantId(vv?.id ?? "");
    setAspect(r.defaults.aspect ?? r.resolution.aspects?.[0] ?? "16:9");
    setResolution(r.defaults.resolution ?? r.resolution.default);
    setDuration(r.defaults.duration ?? r.duration.default);
    setSteps(r.defaults.steps ? String(r.defaults.steps) : "");
    setLoras([]);
    setPresetId(null);
  }, [mode]);

  const applyRecipeFromJob = (job: Job) => {
    const p = job.params_json;
    const r = recipes.find((x) => x.id === job.recipe_id);
    if (!r) { toast("error", T("Dieses Modell gibt es nicht mehr.")); return; }
    const v = r.variants.find((x) => x.id === job.variant_id);
    setMode(job.mode);
    setRecipeId(r.id);
    setVariantId(v?.id ?? pickVariant(r, job.mode)?.id ?? "");
    setPrompt(job.prompt);
    setNegative(job.negative || "");
    setAspect(job.aspect);
    setResolution(job.resolution);
    setDuration(job.duration);
    setSeed(String(job.seed ?? -1));
    setSteps(job.steps != null ? String(job.steps) : "");
    setLoras(job.loras ?? []);
    setImage(p?.image ? { path: p.image.path ?? null, name: p.image.name ?? null } : null);
    setLastFrame(p?.last_frame ? { path: p.last_frame.path ?? null, name: p.last_frame.name ?? null } : null);
    setRefImages(p?.ref_images ?? []);
    setRefVideos(p?.ref_videos ?? []);
    setRefAudios(p?.ref_audios ?? []);
    setPresetId(job.preset);
    toast("ok", T("Einstellungen übernommen."));
  };

  // ------------------------------------------------------------ inputs
  const addPaths = useCallback((paths: string[]) => {
    rememberUploads(paths);
    setUploadLib(loadUploads());
    const imgs = paths.filter((p) => IMG_EXT.includes(extOf(p)));
    const vids = paths.filter((p) => VID_EXT.includes(extOf(p)));
    const auds = paths.filter((p) => AUD_EXT.includes(extOf(p)));
    const mk = (p: string): InputRef => ({ path: p, preview: assetUrl(p) });
    if (mode === "ref") {
      const caps = recipe ? refCaps(recipe) : { images: 6, videos: 3, audios: 2 };
      if (imgs.length && caps.images > 0) {
        const added = imgs.slice(0, Math.max(0, caps.images - refImages.length));
        setRefImages((l) => [...l, ...imgs.map(mk)].slice(0, caps.images));
        added.forEach((_, i) => editPrompt((p) => addRefMention(p, "image", refImages.length + i + 1)));
      }
      if (vids.length && caps.videos > 0) {
        const added = vids.slice(0, Math.max(0, caps.videos - refVideos.length));
        setRefVideos((l) => [...l, ...vids.map(mk)].slice(0, caps.videos));
        added.forEach((_, i) => editPrompt((p) => addRefMention(p, "video", refVideos.length + i + 1)));
      }
      if (auds.length && caps.audios > 0) {
        const added = auds.slice(0, Math.max(0, caps.audios - refAudios.length));
        setRefAudios((l) => [...l, ...auds.map(mk)].slice(0, caps.audios));
        added.forEach((_, i) => editPrompt((p) => addRefMention(p, "audio", refAudios.length + i + 1)));
      }
      if ((!imgs.length || caps.images === 0) && (!vids.length || caps.videos === 0) && (!auds.length || caps.audios === 0)) {
        toast("error", T("Dieses Modell nimmt in diesem Format keine Referenz dieser Art an.", "This model does not accept this kind of reference in this mode."));
      }
      if (caps.images > 0 && refImages.length + imgs.length > caps.images) toast("ok", T(`Höchstens ${caps.images} Bilder als Referenz – der Rest wurde nicht übernommen.`, `At most ${caps.images} reference images – the rest was skipped.`));
      if (caps.audios > 0 && refAudios.length + auds.length > caps.audios) toast("ok", T(`Höchstens ${caps.audios} Audios als Referenz – der Rest wurde nicht übernommen.`, `At most ${caps.audios} reference audios – the rest was skipped.`));
      return;
    }
    if (mode === "i2v") {
      if (imgs[0]) setImage(mk(imgs[0]));
      else toast("error", T("Bitte eine Bilddatei (PNG, JPG, WEBP) ablegen."));
      return;
    }
    if (mode === "flf2v") {
      if (!imgs.length) { toast("error", "Bitte Bilddateien (PNG, JPG, WEBP) ablegen."); return; }
      if (!image) { setImage(mk(imgs[0])); if (imgs[1]) setLastFrame(mk(imgs[1])); }
      else if (!lastFrame) setLastFrame(mk(imgs[0]));
      else setImage(mk(imgs[0]));
    }
  }, [mode, image, lastFrame, toast, recipe, refImages, refVideos, refAudios]);

  const addPathsRef = useRef(addPaths);
  addPathsRef.current = addPaths;
  useEffect(() => {
    let un: (() => void) | undefined;
    getCurrentWebview().onDragDropEvent((ev) => {
      const p = ev.payload as { type: string; paths?: string[] };
      if (p.type === "enter" || p.type === "over") setDragOver(true);
      else if (p.type === "leave") setDragOver(false);
      else if (p.type === "drop") {
        setDragOver(false);
        if (p.paths?.length) addPathsRef.current(p.paths);
      }
    }).then((f) => { un = f; }).catch(() => {});
    return () => { un?.(); };
  }, []);

  const pickFiles = async (kind: "image" | "video" | "audio") => {
    const filters = kind === "image" ? [{ name: T("Bilder"), extensions: IMG_EXT }] : kind === "video" ? [{ name: T("Videos"), extensions: VID_EXT }] : [{ name: "Audio", extensions: AUD_EXT }];
    const sel = await open({ multiple: kind !== "image" || mode === "ref" || (mode === "flf2v" && !!image && !lastFrame), filters });
    if (!sel) return;
    addPaths(Array.isArray(sel) ? sel : [sel]);
  };

  // ------------------------------------------------------------ reference picker
  useEffect(() => {
    if (!picker) return;
    let alive = true;
    setPickJobs(null);
    api.jobsList()
      .then((js) => { if (alive) setPickJobs(js.filter((j) => j.status === "done" && (j.files?.length ?? 0) > 0)); })
      .catch(() => { if (alive) setPickJobs([]); });
    return () => { alive = false; };
  }, [picker?.kind, picker?.tab]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Adds a reference from the picker (or removes it when it is already selected). */
  const toggleRef = (kind: "image" | "video" | "audio", ref: InputRef) => {
    const caps = recipe ? refCaps(recipe) : { images: 6, videos: 3, audios: 2 };
    const key = (r: InputRef) => r.path || r.name || "";
    const max = caps[kind === "image" ? "images" : kind === "video" ? "videos" : "audios"];
    const list = kind === "image" ? refImages : kind === "video" ? refVideos : refAudios;
    const setList = kind === "image" ? setRefImages : kind === "video" ? setRefVideos : setRefAudios;
    const existing = list.findIndex((x) => key(x) === key(ref));
    if (existing >= 0) {
      setList(list.filter((_, i) => i !== existing));
      editPrompt((p) => removeRefMention(p, kind, existing + 1));
      return;
    }
    if (list.length >= max) {
      const what = kind === "image" ? T("Bilder", "images") : kind === "video" ? T("Videos", "videos") : T("Audios", "audios");
      toast("ok", T(`Höchstens ${max} ${what} als Referenz.`, `At most ${max} reference ${what}.`));
      return;
    }
    setList([...list, ref]);
    editPrompt((p) => addRefMention(p, kind, list.length + 1));
  };

  // ------------------------------------------------------------ presets
  // A preset only edits the prompt (see presets.tsx): with own text it wraps the text as lead + text + tail,
  // without text it fills the example prompt. Aspect, resolution, duration and the chosen model stay untouched.
  const presetBaseRef = useRef("");
  const presetIdRef = useRef<string | null>(null);
  presetIdRef.current = presetId;
  const applyPreset = (pid: string, force = false) => {
    const p = presets.find((x) => x.id === pid);
    if (!p) return;
    // clicking the active preset again removes it and restores the user's own text
    if (presetId === pid && !force) {
      setPresetId(null);
      setPrompt(presetBaseRef.current);
      return;
    }
    // text the user typed before any preset was applied
    const base = presetId ? presetBaseRef.current : prompt;
    const hasOwnText = base.trim().length > 0;
    let nextPrompt: string;
    if (force) {
      nextPrompt = fullPresetPrompt(p);           // "Nachmachen": load the example prompt
      presetBaseRef.current = "";
    } else if (p.append_prompt && hasOwnText) {
      nextPrompt = applyPresetText(p, base);      // wrap the user's own scene
      presetBaseRef.current = base;
    } else {
      nextPrompt = fullPresetPrompt(p);           // empty prompt: show a ready-to-use example
      presetBaseRef.current = "";
    }
    setPrompt(nextPrompt);
    if (p.negative) setNegative(p.negative);
    const targetRecipe = allRecipes.find((r) => r.id === p.recipe_id) ?? recipe;
    if (targetRecipe) {
      const wantMode = force && p.mode ? p.mode : mode;
      const fits = targetRecipe.variants.some((v) => variantSupports(v, wantMode) && variantReady(v));
      const useMode = fits ? wantMode : targetRecipe.variants.some((v) => variantSupports(v, mode) && variantReady(v)) ? mode : wantMode;
      if (useMode !== mode) setMode(useMode);
      if (targetRecipe.id !== recipeId || !variant || !variantSupports(variant, useMode) || !variantReady(variant)) {
        const v = pickVariant(targetRecipe, useMode);
        setRecipeId(targetRecipe.id);
        setVariantId(v?.id ?? "");
        if (targetRecipe.id !== recipeId) {
          setAspect(targetRecipe.defaults.aspect ?? targetRecipe.resolution.aspects?.[0] ?? aspect);
          setResolution(targetRecipe.defaults.resolution ?? targetRecipe.resolution.default);
          setDuration(targetRecipe.defaults.duration ?? targetRecipe.duration.default);
          setSteps(targetRecipe.defaults.steps ? String(targetRecipe.defaults.steps) : "");
          setLoras([]);
        }
      }
    }
    setPresetId(pid);
    setCompare(false);
    setCompareGroup(null);
    setTrackId(null);
    toast("info", hasOwnText && !force ? T(`Preset „${p.title}“ auf deinen Prompt angewendet.`, `Preset “${p.title}” applied to your prompt.`) : T(`Preset „${p.title}“ geladen.`, `Preset “${p.title}” loaded.`));
  };
  const applyPresetRef = useRef(applyPreset);
  applyPresetRef.current = applyPreset;
  useEffect(() => {
    if (pending.remake) { const id = pending.remake; pending.remake = null; applyPresetRef.current(id, true); }
    if (pending.reuseJob) { const j = pending.reuseJob as Job; pending.reuseJob = null; applyRecipeFromJob(j); setTrackId(null); setCompare(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reference options offered after typing "@" in the prompt
  const refOptions = useMemo(() => [
    ...refImages.map((r, i) => ({ token: `@image${i + 1}`, label: `${T("Bild", "Image")} ${i + 1}`, kind: "image" as const, preview: r.preview || assetUrl(r.path) })),
    ...refVideos.map((r, i) => ({ token: `@video${i + 1}`, label: `Video ${i + 1}`, kind: "video" as const, preview: r.preview || assetUrl(r.path) })),
    ...refAudios.map((r, i) => ({ token: `@audio${i + 1}`, label: `Audio ${i + 1}`, kind: "audio" as const, preview: "" })),
  ], [refImages, refVideos, refAudios]);
  useEffect(() => { if (mention) mentionSearchRef.current?.focus({ preventScroll: true }); }, [mention !== null]); // eslint-disable-line react-hooks/exhaustive-deps
  // the "@" dropdown is portaled to <body> at a fixed position right under the prompt box
  useEffect(() => {
    if (!mention) return;
    const update = () => {
      const r = promptBoxRef.current?.getBoundingClientRect();
      if (r) setMentionPos({ left: r.left, top: r.bottom - 6, width: r.width });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => { window.removeEventListener("resize", update); window.removeEventListener("scroll", update, true); };
  }, [mention !== null]); // eslint-disable-line react-hooks/exhaustive-deps
  // close the "@" dropdown when clicking anywhere outside the prompt box and dropdown
  useEffect(() => {
    if (!mention) return;
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (promptBoxRef.current?.contains(t) || mentionPopRef.current?.contains(t)) return;
      setMention(null);
    };
    document.addEventListener("mousedown", down);
    return () => document.removeEventListener("mousedown", down);
  }, [mention !== null]); // eslint-disable-line react-hooks/exhaustive-deps
  const mentionMatches = mention ? refOptions.filter((o) => o.label.toLowerCase().replace(/\s+/g, "").includes(mention.query.toLowerCase().replace(/\s+/g, ""))) : [];
  const insertMention = (token: string) => {
    if (!mention) return;
    const el = taRef.current;
    const caret = el?.selectionStart ?? prompt.length;
    const next = prompt.slice(0, mention.at) + token + " " + prompt.slice(caret);
    if (presetId) { const p = presets.find((x) => x.id === presetId); if (p) presetBaseRef.current = stripPreset(p, next); }
    setPrompt(next);
    setMention(null);
    requestAnimationFrame(() => { const pos = mention.at + token.length + 1; el?.focus(); el?.setSelectionRange(pos, pos); });
  };

  // ------------------------------------------------------------ generate
  const buildParams = (r: RecipeView, v: VariantView, m: string, pr: string, neg: string, asp: string, res: string, dur: number): GenParams => ({
    recipe_id: r.id, variant_id: v.id, mode: m, prompt: m === "ref" ? expandRefMentions(pr.trim()) : pr.trim(), negative: neg.trim() || null,
    aspect: r.resolution.aspects.includes(asp) ? asp : (r.defaults.aspect ?? r.resolution.aspects[0]),
    resolution: r.resolution.resolutions.some((x) => x.id === res) ? res : r.resolution.default,
    duration: Math.min(r.duration.max ?? 10, Math.max(r.duration.min ?? 1, dur)),
    seed: seedVal(), steps: steps.trim() === "" ? null : Number(steps), loras: r.id === recipeId ? loras : [],
    image: m === "i2v" || m === "flf2v" ? image : null,
    last_frame: m === "flf2v" ? lastFrame : null,
    ref_images: m === "ref" ? refImages : [], ref_videos: m === "ref" ? refVideos : [], ref_audios: m === "ref" ? refAudios : [],
    extra: {},
  });
  function seedVal(): number | null {
    const s = seed.trim();
    if (s === "" || s === "-1") return -1;
    const n = Number(s);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : -1;
  }

  const canGenerate = !!recipe && !!variant && variantReady(variant) && modeReady(recipe, mode) && variantSupports(variant, mode) && (mode === "t2v" || mode === "ref" ? prompt.trim().length > 0 : true)
    && (mode !== "i2v" || !!image) && (mode !== "flf2v" || (!!image && !!lastFrame)) && (mode !== "ref" || refImages.length + refVideos.length + refAudios.length > 0)
    && !submitting && (comfy?.state === "running" || comfy?.state === "external");
  const reason = disableReason(comfy?.state, recipe, variant, mode, prompt, image, lastFrame, refImages, refVideos, refAudios, submitting);

  async function generate() {
    if (!recipe || !variant) return;
    setSubmitError(null);
    setSubmitting(true);
    try {
      if (compare) {
        const chosen = recipes.filter((r) => compareIds.includes(r.id));
        if (chosen.length < 2) { toast("error", T("Wähle mindestens zwei Modelle für den Vergleich.")); setSubmitting(false); return; }
        const group = crypto.randomUUID();
        setCompareGroup(group);
        let first = true;
        for (const r of chosen) {
          const v = pickVariant(r, "t2v") ?? r.variants.find((x) => variantSupports(x, "t2v"));
          if (!v) continue;
          const pr = { ...buildParams(r, v, "t2v", prompt, negative, aspect, resolution, duration), image: null, last_frame: null, ref_images: [], ref_videos: [], ref_audios: [], loras: [] };
          try {
            const j = await api.submitJob(pr, presetId, group);
            if (first) { setTrackId(j.id); first = false; }
          } catch (e) { toast("error", `${T(r.name)}: ${String(e)}`); }
        }
        toast("info", T("Vergleich gestartet – die Modelle laufen nacheinander."));
      } else {
        const params = buildParams(recipe, variant, mode, prompt, negative, aspect, resolution, duration);
        const j = await api.submitJob(params, presetId, null);
        setTrackId(j.id);
        setCompareGroup(null);
      }
    } catch (e) {
      setSubmitError(String(e));
      toast("error", String(e));
    } finally {
      setSubmitting(false);
    }
  }

  async function cancelJob(job: Job) {
    try { await api.jobCancel(job.id); } catch (e) { toast("error", String(e)); }
  }

  async function openInComfy(job?: Job) {
    try {
      let wf: unknown = job?.workflow;
      const name = job ? `${job.recipe_name} ${job.id.slice(0, 6)}` : `${recipe?.name ?? "Workflow"}`;
      if (!wf) {
        if (!recipe || !variant) return;
        wf = await api.previewWorkflow(buildParams(recipe, variant, mode, prompt, negative, aspect, resolution, duration));
      }
      const res = await api.openInComfyui(wf, name);
      toast("ok", `Workflow gespeichert: ${res.path}`);
    } catch (e) { toast("error", String(e)); }
  }

  async function installMissingNodes(job: Job) {
    const r = allRecipes.find((x) => x.id === job.recipe_id);
    const nodes = (r?.custom_nodes ?? []).filter((n) => !n.installed);
    if (!nodes.length) { toast("error", T("Für dieses Modell ist kein Custom-Node-Paket hinterlegt.")); return; }
    for (const node of nodes) {
      setInstallingNode(node.name);
      try {
        const msg = await api.installNode(node);
        toast("ok", msg);
        setTrackId(null);
      } catch (e) { toast("error", String(e)); break; }
    }
    setInstallingNode(null);
    app.reloadRecipes();
  }

  async function lastFrameAsStart(job: Job) {
    if (!job.files.length) return;
    try {
      const video = document.createElement("video");
      video.muted = true;
      video.preload = "auto";
      video.src = assetUrl(job.files[0].path);
      await new Promise<void>((res, rej) => { video.onloadeddata = () => res(); video.onerror = () => rej(new Error(T("Video konnte nicht gelesen werden"))); });
      video.currentTime = Math.max(0, (video.duration || 1) - 0.06);
      await new Promise<void>((res) => { video.onseeked = () => res(); });
      const c = document.createElement("canvas");
      c.width = video.videoWidth; c.height = video.videoHeight;
      c.getContext("2d")!.drawImage(video, 0, 0);
      const dataUrl = c.toDataURL("image/png");
      const name = await api.uploadTempImage(dataUrl, "lastframe.png");
      const r = recipes.find((x) => x.id === job.recipe_id) ?? recipe;
      if (r) {
        setRecipeId(r.id);
        const v = pickVariant(r, "i2v");
        if (v) setVariantId(v.id);
        if (!r.variants.some((x) => variantSupports(x, "i2v") && variantReady(x))) {
          toast("error", T("Dieses Modell kann im Moment kein Bild-zu-Video (Variante fehlt)."));
        }
      }
      setMode("i2v");
      setImage({ name, preview: dataUrl });
      setAspect(job.aspect);
      setResolution(job.resolution);
      setDuration(job.duration);
      setPresetId(null);
      setTrackId(null);
      setCompare(false);
      toast("ok", T("Letztes Bild als Startbild übernommen."));
    } catch (e) {
      toast("error", T("Letztes Bild konnte nicht übernommen werden: ", "Could not use the last image: ") + String(e));
    }
  }

  // ------------------------------------------------------------ derived
  const tracked = trackId ? jobs.find((j) => j.id === trackId) : undefined;
  const lastDone = useMemo(() => {
    const done = jobs.filter((j) => j.status === "done" && j.files.length > 0 && !j.compare_group && j.recipe_id !== "z-image-turbo");
    done.sort((a, b) => (b.finished_at || "").localeCompare(a.finished_at || ""));
    return done[0];
  }, [jobs]);
  const shown = tracked ?? lastDone;
  const groupJobs = useMemo(() => {
    if (!compareGroup) return [];
    return jobs.filter((j) => j.compare_group === compareGroup);
  }, [jobs, compareGroup]);

  const resOptions = recipe?.resolution.resolutions ?? [];
  const aspectOptions = recipe?.resolution.aspects ?? ["16:9"];
  const durOptions = (recipe?.duration.options && recipe.duration.options.length ? recipe.duration.options.map(Number) : null) ?? Array.from({ length: Math.max(1, (recipe?.duration.max ?? 10) - (recipe?.duration.min ?? 3) + 1) }, (_, i) => (recipe?.duration.min ?? 3) + i);
  const loraChoices = availableLoras.filter((f) => !loras.some((l) => l.filename === f));
  const modeAvail = (m: string) => !!recipe && modeReady(recipe, m) && recipe.variants.some((v) => variantSupports(v, m) && variantReady(v));
  const modeLabels: Record<string, string> = { t2v: T("Text", "Text"), i2v: T("Bild", "Image"), flf2v: T("Frames", "Frames"), ref: T("Referenz", "Reference") };

  // ------------------------------------------------------------ render
  return (
    <div className="studio" onDragOver={(e) => e.preventDefault()}>
      {dragOver && (
        <div className="drop-overlay">
          <IconUpload size={36} />
          <h2>{T("Datei hier ablegen")}</h2>
        </div>
      )}

      {/* ================= left: settings ================= */}
      <aside className="studio-left">
        <div className="studio-tabs">
          <button className={!compare ? "on" : ""} onClick={() => setCompare(false)}>{T("Video erstellen")}</button>
          <button className={compare ? "on" : ""} onClick={() => setCompare(true)}>{T("Vergleich")}</button>
        </div>

        {compare ? (
          <div className="cmp-pick">
            <span className="side-label">{T("Modelle")}</span>
            {recipes.map((r) => {
              const ok = r.variants.some((v) => variantSupports(v, "t2v") && variantReady(v));
              return (
                <label key={r.id} className={`cmp-item ${!ok ? "off" : ""}`}>
                  <input type="checkbox" disabled={!ok} checked={compareIds.includes(r.id)} onChange={(e) => setCompareIds((ids) => e.target.checked ? [...ids, r.id] : ids.filter((x) => x !== r.id))} />
                  <span>{T(r.name)}</span>
                </label>
              );
            })}
          </div>
        ) : (
          <ModelPicker
            recipes={recipes} recipe={recipe} variant={variant} mode={mode}
            onPick={pickModel}
            onModels={() => navigate("models")}
          />
        )}

        <div className="mode-row">
          {["t2v", "i2v", "flf2v", "ref"].map((m) => {
            const miss = recipe?.mode_missing?.[FULL_MODE[m] ?? m];
            const needsSetup = !modeReady(recipe ?? ({} as RecipeView), m) || (!modeAvail(m) && !!miss && (miss.files.length > 0 || miss.nodes.length > 0));
            const tip = modeAvail(m) ? T(MODE_HINTS[m]) : needsSetup
              ? T(`${modeLabels[m]}: Es fehlen noch Dateien oder Custom Nodes – siehe „Modelle“.`, `${modeLabels[m]}: files or custom nodes are still missing – see “Models”.`)
              : T(`${modeLabels[m]}: Für dieses Modell nicht verfügbar`, `${modeLabels[m]}: Not available for this model`);
            return (
              <button key={m} disabled={!modeAvail(m)} className={`mode-btn ${mode === m ? "on" : ""} ${!modeAvail(m) ? "off" : ""}`} onClick={() => changeMode(m)} title={tip}>
                {modeLabels[m]}
              </button>
            );
          })}
        </div>
        {!compare && modeAvail(mode) && <p className="mode-hint muted small">{T(MODE_HINTS[mode])}</p>}

        {mode === "i2v" && (
          <div className="slot-row one">
            <DropSlot label="Startframe" value={image} onPick={() => pickFiles("image")} onClear={() => setImage(null)} />
          </div>
        )}
        {mode === "flf2v" && (
          <div className="slot-row">
            <DropSlot label="Startframe" value={image} onPick={() => pickFiles("image")} onClear={() => setImage(null)} />
            <DropSlot label="Endframe" value={lastFrame} onPick={() => pickFiles("image")} onClear={() => setLastFrame(null)} />
          </div>
        )}
        {mode === "ref" && (() => {
          const caps = recipe ? refCaps(recipe) : { images: 6, videos: 3, audios: 2 };
          const kinds = [caps.images > 0 && T("Bild"), caps.videos > 0 && T("Video"), caps.audios > 0 && "Audio"].filter(Boolean).join(" · ");
          const firstKind: "image" | "video" | "audio" = caps.images > 0 ? "image" : caps.videos > 0 ? "video" : "audio";
          const total = refImages.length + refVideos.length + refAudios.length;
          const maxTotal = caps.images + caps.videos + caps.audios;
          const openPicker = (kind: "image" | "video" | "audio", tab: "uploads" | "images" | "videos" = "uploads") => setPicker({ kind, tab });
          const removeAt = (kind: "image" | "video" | "audio", i: number) => removeRef(kind, i);
          return (
            <>
              <div className="ref-box">
                <div className="ref-box-top">
                  <span className="ref-optional">{T("Optional")}</span>
                  <div className="ref-box-icons">
                    {caps.images > 0 && <button type="button" className="ref-kind" onClick={() => openPicker("image")} title={T("Bild hinzufügen", "Add image")}><IconImage size={17} /></button>}
                    {caps.videos > 0 && <button type="button" className="ref-kind" onClick={() => openPicker("video", "videos")} title={T("Video hinzufügen", "Add video")}><IconVideo size={17} /></button>}
                    {caps.audios > 0 && <button type="button" className="ref-kind" onClick={() => openPicker("audio")} title={T("Audio hinzufügen", "Add audio")}><IconAudio size={17} /></button>}
                  </div>
                </div>
                <button type="button" className="ref-box-main" onClick={() => openPicker(firstKind)} title={T("Referenzen auswählen", "Choose references")}>
                  <b>{T("Referenzen")}</b>
                  <span className="muted small">{kinds}{total > 0 ? ` · ${total}/${maxTotal}` : ""}</span>
                </button>
                {total > 0 && (
                  <div className="ref-selected">
                    {refImages.map((it, i) => (
                      <div key={"i" + (it.path || it.name || "") + i} className="ref-thumb" title={it.path || it.name || ""}>
                        <img src={it.preview || assetUrl(it.path)} alt="" />
                        <span className="ref-thumb-label">{T("Bild", "Image")} {i + 1}</span>
                        <button type="button" onClick={() => removeAt("image", i)} title={T("Entfernen", "Remove")}><IconX size={11} /></button>
                      </div>
                    ))}
                    {refVideos.map((it, i) => (
                      <div key={"v" + (it.path || it.name || "") + i} className="ref-thumb" title={it.path || it.name || ""}>
                        <video src={assetUrl(it.path)} muted playsInline preload="metadata" />
                        <span className="ref-thumb-label">{T("Video", "Video")} {i + 1}</span>
                        <button type="button" onClick={() => removeAt("video", i)} title={T("Entfernen", "Remove")}><IconX size={11} /></button>
                      </div>
                    ))}
                    {refAudios.map((it, i) => (
                      <div key={"a" + (it.path || it.name || "") + i} className="ref-thumb" title={it.path || it.name || ""}>
                        <span className="ref-thumb-icon"><IconAudio size={20} /></span>
                        <span className="ref-thumb-label">Audio {i + 1}</span>
                        <button type="button" onClick={() => removeAt("audio", i)} title={T("Entfernen", "Remove")}><IconX size={11} /></button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              {caps.audios > 0 && <p className="muted small ref-audio-hint">{T("Audio-Referenzen passen zu den ersten beiden Bildern (Bild 1 → Audio 1, Bild 2 → Audio 2).", "Audio references pair with the first two images (image 1 → audio 1, image 2 → audio 2).")}</p>}
              {picker && createPortal(
                <RefPicker
                  kind={picker.kind}
                  tab={picker.tab}
                  setTab={(tab) => setPicker({ ...picker, tab })}
                  caps={caps}
                  images={refImages}
                  videos={refVideos}
                  audios={refAudios}
                  jobs={pickJobs}
                  uploads={uploadLib}
                  onToggle={toggleRef}
                  onUpload={(k) => pickFiles(k)}
                  onClose={() => setPicker(null)}
                />,
                document.body,
              )}
            </>
          );
        })()}

        <div className={`prompt-box ${mention ? "mention-open" : ""}`} ref={promptBoxRef}>
          <label htmlFor="fw-prompt">{T("Prompt")}</label>
          <div className="prompt-field">
            <div className="prompt-hl" aria-hidden="true" ref={hlRef}>{renderPromptHighlight(prompt)}{"\u200b"}</div>
            <textarea
            id="fw-prompt"
            className="prompt-input"
            ref={taRef}
            value={prompt}
            onChange={(e) => {
              const v = e.target.value;
              // keep the user's own text in sync while a preset wraps it, so removing the preset never loses edits
              if (presetId) {
                const p = presets.find((x) => x.id === presetId);
                if (p) presetBaseRef.current = stripPreset(p, v);
              }
              setPrompt(v);
              // "@" opens the reference dropdown
              const caret = e.target.selectionStart ?? v.length;
              const m = mode === "ref" && refOptions.length ? /(^|[\s(])@([\p{L}\p{N}]*)$/u.exec(v.slice(0, caret)) : null;
              if (m) { setMention({ at: caret - m[2].length - 1, query: "", sel: 0 }); }
              else setMention(null);
            }}
            placeholder={mode === "ref" && refOptions.length ? T("Beschreibe die Szene in natürlicher Sprache. Mit @ Referenzen einfügen", "Describe the scene in natural language. Type @ to insert references") : T("Beschreibe die Szene in natürlicher Sprache")}
            rows={mode === "t2v" ? 5 : 3}
            onScroll={(e) => { if (hlRef.current) hlRef.current.scrollTop = e.currentTarget.scrollTop; }}
            onKeyDown={(e) => {
              if (mention && e.key === "Escape") { e.preventDefault(); setMention(null); return; }
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (canGenerate) void generate(); }
            }}
          />
          </div>
          {mention && refOptions.length > 0 && createPortal(
            <div className="mention-pop" ref={mentionPopRef} style={{ left: mentionPos.left, top: mentionPos.top, width: mentionPos.width }}>
              <div className="mention-search">
                <IconSearch size={14} />
                <input
                  ref={mentionSearchRef}
                  value={mention.query}
                  placeholder={T("Suchen", "Search")}
                  onChange={(e) => setMention({ ...mention, query: e.target.value, sel: 0 })}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowDown") { e.preventDefault(); if (mentionMatches.length) setMention({ ...mention, sel: (mention.sel + 1) % mentionMatches.length }); }
                    else if (e.key === "ArrowUp") { e.preventDefault(); if (mentionMatches.length) setMention({ ...mention, sel: (mention.sel - 1 + mentionMatches.length) % mentionMatches.length }); }
                    else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); if (mentionMatches.length) insertMention(mentionMatches[Math.min(mention.sel, mentionMatches.length - 1)].token); }
                    else if (e.key === "Escape") { e.preventDefault(); setMention(null); taRef.current?.focus(); }
                    else if (e.key === "Backspace" && mention.query === "") {
                      // remove the "@" again and go back to the prompt
                      e.preventDefault();
                      const next = prompt.slice(0, mention.at) + prompt.slice(mention.at + 1);
                      setPrompt(next); setMention(null);
                      requestAnimationFrame(() => { taRef.current?.focus(); taRef.current?.setSelectionRange(mention.at, mention.at); });
                    }
                  }}
                />
              </div>
              {mentionMatches.length === 0 && <div className="mention-none muted small">{T("Keine Referenz gefunden.", "No reference found.")}</div>}
              {mentionMatches.map((o, i) => (
                <button key={o.token} type="button" className={`mention-item ${i === Math.min(mention.sel, mentionMatches.length - 1) ? "on" : ""}`}
                  onMouseDown={(e) => { e.preventDefault(); insertMention(o.token); }}>
                  <span className="mention-thumb">
                    {o.kind === "image" && o.preview ? <img src={o.preview} alt="" /> : o.kind === "video" ? <IconVideo size={15} /> : <IconAudio size={15} />}
                  </span>
                  <span>{o.label}</span>
                </button>
              ))}
            </div>,
            document.body,
          )}
        </div>

        <div className="opt-row">
          <PopChip label={`${String(duration).replace(".", ",")} s`} title={T("Dauer")}>
            {(close) => durOptions.map((d) => (
              <button key={d} className={`pop-item ${duration === d ? "sel" : ""}`} onClick={() => { setDuration(d); close(); }}>
                <span>{String(d).replace(".", ",")} {" "}{T("Sekunden")}</span>
              </button>
            ))}
          </PopChip>
          <PopChip label={aspect} title={T("Format")}>
            {(close) => aspectOptions.map((a) => (
              <button key={a} className={`pop-item ${aspect === a ? "sel" : ""}`} onClick={() => { setAspect(a); close(); }}>
                <span className={`aspect-glyph a-${a.replace(":", "-")}`} /><span>{a === "16:9" ? "Querformat" : a === "9:16" ? "Hochformat" : a === "1:1" ? "Quadrat" : a}</span>
              </button>
            ))}
          </PopChip>
          <PopChip label={resOptions.find((r) => r.id === resolution)?.label ?? resolution} title={T("Auflösung")}>
            {(close) => resOptions.map((r) => {
              const [w, h] = dimsFor(r.megapixels, aspect);
              return (
                <button key={r.id} className={`pop-item ${resolution === r.id ? "sel" : ""}`} onClick={() => { setResolution(r.id); close(); }}>
                  <span>{r.label}</span><span className="muted small">{w}×{h}</span>
                </button>
              );
            })}
          </PopChip>
        </div>

        <details className="adv-box">
          <summary>{T("Erweiterte Einstellungen")}</summary>
          <div className="adv-body">
            <label className="field">
              <span>{T("Seed")}</span>
              <div className="row">
                <input className="input" value={seed} onChange={(e) => setSeed(e.target.value.replace(/[^0-9-]/g, ""))} placeholder={T("-1 = zufällig")} />
                <button className="btn btn-ghost btn-sm" onClick={() => setSeed(String(Math.floor(Math.random() * 1_000_000_000)))} title={T("Zufälliger Seed")}><IconRefresh size={15} /></button>
              </div>
            </label>
            <label className="field">
              <span>{T("Schritte")}</span>
              <input className="input" value={steps} onChange={(e) => setSteps(e.target.value.replace(/[^0-9]/g, ""))} placeholder="Standard" />
            </label>
            {recipe?.id === "ltx-2.5-distilled" && (
              <label className="field">
                <span>{T("Negativ-Prompt")}</span>
                <input className="input" value={negative} onChange={(e) => setNegative(e.target.value)} placeholder="verschwommen, unscharf, verzerrt …" />
              </label>
            )}
            <div className="lora-stack">
              <span className="field-label">{T("LoRA")}</span>
              {loras.map((l, i) => (
                <div key={l.filename} className="lora-row">
                  <span className="lora-name" title={l.filename}>{l.filename}</span>
                  <input type="range" min={-1} max={2} step={0.05} value={l.strength} onChange={(e) => setLoras(loras.map((x, j) => j === i ? { ...x, strength: Number(e.target.value) } : x))} />
                  <span className="lora-val">{l.strength.toFixed(2)}</span>
                  <button className="icon-btn danger" onClick={() => setLoras(loras.filter((_, j) => j !== i))} title={T("Entfernen")}><IconTrash size={15} /></button>
                </div>
              ))}
              <div className="row">
                <select className="input" value="" onChange={(e) => { const f = e.target.value; if (f) { const existing = loras.find((x) => x.filename === f); if (existing) setLoras(loras.map((x) => x.filename === f ? { ...x, strength: Math.min(2, existing.strength + 0.25) } : x)); else setLoras([...loras, { filename: f, strength: 1.0 }]); } }}>
                  <option value="">{loraChoices.length ? T("LoRA hinzufügen …") : T("Keine LoRA verfügbar")}</option>
                  {loraChoices.map((f) => <option key={f} value={f}>{f}</option>)}
                </select>
                <button className="btn btn-ghost btn-sm" onClick={() => navigate("models")} title="LoRA importieren"><IconPlus size={15} /></button>
              </div>
            </div>
            <button className="btn btn-ghost btn-sm full" onClick={() => void openInComfy()} title={T("Workflow im API-Format speichern und in ComfyUI öffnen")}>
              <IconExternal size={15} /> {" "}{T("In ComfyUI öffnen")}</button>
          </div>
        </details>

        {submitError && (
          <div className="inline-error"><IconWarning size={16} /><span>{submitError}</span></div>
        )}

        <div className="studio-foot">
          <button className="gen-btn shine" disabled={!canGenerate} onClick={() => void generate()} title={reason || "Strg+Enter"}>
            {submitting ? <Spinner size={18} /> : <IconSpark size={18} />}
            {compare ? T("Vergleich starten") : T("Generieren")}
          </button>
          {!canGenerate && reason && <span className="gen-why">{reason}</span>}
        </div>
      </aside>

      {/* ================= center: canvas ================= */}
      <section className="studio-center">
        <div className="center-head">
          <span className="ctab on"><IconGridClock /> {" "}{T("Meine Generierungen")}</span>
          <div className="row">
            {shown && !compare && (shown.status === "running" || shown.status === "queued" || shown.status === "submitting") && (
              <button className="btn btn-ghost btn-sm" onClick={() => void cancelJob(shown)}><IconX size={15} /> {" "}{T("Abbrechen")}</button>
            )}
            <button className="btn btn-ghost btn-sm" onClick={() => navigate("gallery")}>{T("Galerie")}</button>
          </div>
        </div>

        <div className="center-body">
          {compare ? (
            <CompareView jobs={groupJobs} chosen={compareIds} recipes={recipes} group={compareGroup} onClose={() => { setCompare(false); setCompareGroup(null); }} />
          ) : shown ? (
            <StageJob
              key={shown.id}
              job={shown}
              onInstallNode={() => installMissingNodes(shown)}
              installingNode={installingNode}
              onModels={() => navigate("models")}
              showRaw={showRaw}
              setShowRaw={setShowRaw}
            />
          ) : (
            <div className="stage-empty">
              <div className="stage-empty-art"><IconVideo size={34} /></div>
              <h2>{T("Deine Generierungen erscheinen hier")}</h2>
              <p>{T("Modell wählen, Szene beschreiben, generieren.")}</p>
              {comfy && comfy.state !== "running" && comfy.state !== "external" ? (
                <button className="btn btn-ghost" onClick={() => navigate("settings")}><IconWarning size={16} /> {" "}{T("ComfyUI verbinden")}</button>
              ) : (
                <div className="idea-list">
                  <span className="idea-head">{T("Ideen ausprobieren")}</span>
                  {[T("Eine neongelbe Vespa fährt nachts durch eine regnerische Großstadt, Spiegelungen im Asphalt"), T("Drohnenflug über verschneite Alpen bei Sonnenaufgang, goldene Lichtstrahlen"), T("Makro-Aufnahme: Ein Wassertropfen fällt in eine Tasse Kaffee, Zeitlupe")].map((s) => (
                    <button key={s} className="idea-chip" onClick={() => { setPrompt(s); setPresetId(null); }}>
                      <IconSpark size={13} /><span>{s}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {!compare && presets.length > 0 && (
          <div className="presets-bar">
            <div className="presets-head">
              <span className="side-label">{T("Presets")}</span>
              <span className="muted tiny">{T("Antippen lädt Prompt, Modell und Einstellungen. Klick auf das Bild öffnet die Vorschau.")}</span>
              <button className="btn btn-ghost btn-sm" onClick={() => setBrowserOpen(true)}>{T("Alle")}{" "}{presets.length} {" "}{T("Presets")}</button>
            </div>
            <div className="presets-strip">
              {presets.map((p, i) => (
                <PresetCard
                  key={p.id} p={p} priority={i < 4 ? 3 : 1}
                  selected={presetId === p.id}
                  onClick={() => applyPreset(p.id)}
                  className="pcard-row"
                />
              ))}
            </div>
          </div>
        )}
      </section>

      {/* ================= right: result details ================= */}
      <aside className="studio-right">
        <h4>{T("Aktuelles Ergebnis")}</h4>
        {compare ? (
          <p className="muted small">{T("Der Vergleich zeigt dieselbe Szene in allen gewählten Modellen nebeneinander.")}</p>
        ) : shown && shown.status === "done" ? (
          <ResultPanel
            job={shown}
            resLabel={recipe?.resolution.resolutions.find((r) => r.id === shown.resolution)?.label ?? shown.resolution}
            onReuse={() => applyRecipeFromJob(shown)}
            onLastFrame={() => void lastFrameAsStart(shown)}
            onOpenComfy={() => void openInComfy(shown)}
          />
        ) : shown && (shown.status === "running" || shown.status === "queued" || shown.status === "submitting") ? (
          <div className="side-note">
            <Spinner size={16} />
            <div><b>{T("Läuft …")}</b><span className="muted small">{shown.stage ? TB(shown.stage) : T("In der Warteschlange")}</span></div>
          </div>
        ) : shown && shown.status === "error" ? (
          <div className="side-note"><IconWarning size={16} /><div><b>{shown.error ? TB(shown.error.title) : T("Fehler")}</b><span className="muted small">{TB(shown.error?.message ?? "")}</span></div></div>
        ) : (
          <p className="muted small">{T("Noch kein Clip. Generiere links deinen ersten Clip.")}</p>
        )}
      </aside>

      {browserOpen && (
        <PresetBrowser
          presets={presets}
          onClose={() => setBrowserOpen(false)}
          onPick={(p) => { setBrowserOpen(false); applyPreset(p.id, true); }}
        />
      )}
    </div>
  );
}

/* ================================================================ center stage for one job */
function StageJob({ job, onInstallNode, installingNode, onModels, showRaw, setShowRaw }: {
  job: Job; onInstallNode: () => void; installingNode: string | null; onModels: () => void; showRaw: boolean; setShowRaw: (b: boolean) => void;
}) {
  const active = job.status === "running" || job.status === "queued" || job.status === "submitting";
  const preview = useJobPreview(active ? job.id : undefined);
  const now = useNow(500);
  if (active) {
    const pct = Math.max(0, Math.min(1, job.progress));
    const started = job.started_at ? new Date(job.started_at).getTime() : null;
    const elapsed = started ? Math.max(0, (now - started) / 1000) : 0;
    const remain = pct > 0.04 && pct < 0.99 ? elapsed * (1 - pct) / pct : null;
    const totalSteps = job.steps && job.steps > 0 ? job.steps : null;
    const step = totalSteps ? Math.max(1, Math.min(totalSteps, Math.ceil(pct * totalSteps))) : null;
    return (
      <div className="run-stage">
        <div className="run-preview">
          {preview ? (
            <img src={preview.data} alt="Live-Vorschau" className="run-live" />
          ) : (
            <div className="run-skeleton"><div className="sk-shimmer" /><span className="muted small">{job.status === "queued" || job.status === "submitting" ? T("Wartet in der Warteschlange …") : T("Modell wird geladen …")}</span></div>
          )}
          <div className="run-ring" style={{ ["--p" as string]: `${Math.round(pct * 100)}%` }}>
            <span>{Math.round(pct * 100)}<i>%</i></span>
          </div>
        </div>
        <div className="run-info">
          <h3>{job.stage ? TB(job.stage) : job.status === "queued" ? T("Wartet in der Warteschlange") : T("Läuft …")}</h3>
          <Bar value={pct} className="bar-lg" />
          <div className="run-meta">
            <span>{step && totalSteps ? <>{T("Schritt")}{" "}<b>{step}</b> {" "}{T("von")}{" "}{totalSteps}</> : T("Schritt läuft")}</span>
            <span>{remain != null ? fmtRemaining(remain) : elapsed > 0 ? T(`läuft seit ${Math.round(elapsed)} s`, `running for ${Math.round(elapsed)} s`) : T("startet …", "starting …")}</span>
          </div>
          <div className="run-meta muted small">
            <span>{job.duration.toLocaleString("de-DE")} {" "}{T("s ·")}{" "}{job.aspect} {" "}{T("· Seed")}{" "}{job.seed}</span>
            {preview && <span>{T("Live-Vorschau aus ComfyUI")}</span>}
          </div>
        </div>
      </div>
    );
  }
  if (job.status === "error" && job.error) {
    const missing = job.error.kind === "missing_node";
    return (
      <div className="stage-error">
        <div className="err-icon"><IconWarning size={26} /></div>
        <h3>{TB(job.error.title)}</h3>
        <p className="err-msg">{TB(job.error.message)}</p>
        <p className="err-fix">{TB(job.error.fix)}</p>
        <div className="row wrap center">
          {missing && <button className="btn btn-primary" onClick={onInstallNode} disabled={!!installingNode}>{installingNode ? <Spinner size={15} /> : <IconSpark size={16} />} {" "}{T("Custom Nodes installieren")}</button>}
          {job.error.kind === "missing_model" && <button className="btn btn-primary" onClick={onModels}>{T("Zu den Modellen")}</button>}
          <button className="btn btn-ghost" onClick={() => setShowRaw(!showRaw)}>{showRaw ? "Protokoll ausblenden" : "Protokoll"}</button>
        </div>
        {showRaw && <pre className="raw-log">{job.error.raw}</pre>}
      </div>
    );
  }
  if (job.status === "cancelled") {
    return <div className="stage-empty"><div className="stage-empty-art dim"><IconX size={36} /></div><h2>{T("Abgebrochen")}</h2></div>;
  }
  const file = job.files[0];
  return (
    <div className="stage-result">
      {file ? (
        <>
          <ResultPlayer src={assetUrl(file.path)} className={`stage-player ar-${job.aspect.replace(":", "-")}`} badge={<><span className="rp-dot" /> {T(job.recipe_name)} · {job.width}×{job.height}</>} />
          <div className="celebrate" aria-hidden>
            {Array.from({ length: 14 }).map((_, i) => <i key={i} style={{ ["--i" as string]: i }} />)}
          </div>
        </>
      ) : <div className="stage-empty-art"><IconVideo size={40} /></div>}
    </div>
  );
}

/* ================================================================ compare view */
function CompareView({ jobs, chosen, recipes, group, onClose }: { jobs: Job[]; chosen: string[]; recipes: RecipeView[]; group: string | null; onClose: () => void }) {
  const ids = chosen.length ? chosen : recipes.filter((r) => jobs.some((j) => j.recipe_id === r.id)).map((r) => r.id);
  if (!group || jobs.length === 0) {
    return (
      <div className="stage-empty">
        <div className="stage-empty-art"><IconCompare size={36} /></div>
        <h2>{T("Vergleichsmodus")}</h2>
        <p>{T("Links mindestens zwei Modelle wählen und generieren. Derselbe Prompt läuft nacheinander durch alle Modelle.")}</p>
      </div>
    );
  }
  return (
    <div className="compare-view">
      <div className="compare-grid" style={{ gridTemplateColumns: `repeat(${Math.min(3, Math.max(1, ids.length))}, minmax(0, 1fr))` }}>
        {ids.map((rid) => {
          const j = jobs.find((x) => x.recipe_id === rid);
          const r = recipes.find((x) => x.id === rid);
          if (!j) {
            return (
              <div key={rid} className="compare-card">
                <div className="compare-media placeholder"><span className="muted small">{T("Wartet …")}</span></div>
                <div className="compare-info"><b>{r?.name ?? rid}</b><span className="muted small">{T("noch nicht gestartet")}</span></div>
              </div>
            );
          }
          const active = j.status === "running" || j.status === "queued" || j.status === "submitting";
          return (
            <div key={rid} className={`compare-card ${j.status}`}>
              <div className="compare-media">
                {j.status === "done" && j.files[0] ? (
                  <ResultPlayer src={assetUrl(j.files[0].path)} className="compare-player" />
                ) : active ? (
                  <div className="compare-progress">
                    <Spinner size={22} />
                    <Bar value={j.progress} />
                    <span className="muted small">{Math.round(j.progress * 100)} %</span>
                  </div>
                ) : j.status === "error" ? (
                  <div className="compare-progress err"><IconWarning size={20} /><span className="muted small">{TB(j.error?.title ?? "")}</span></div>
                ) : (
                  <div className="compare-progress"><span className="muted small">{T("Abgebrochen")}</span></div>
                )}
              </div>
              <div className="compare-info">
                <b>{T(j.recipe_name)}</b>
                <span className="muted small">{j.width}×{j.height}</span>
                <span className="compare-time">{j.status === "done" ? fmtDur(j.duration_ms) : j.status === "error" ? T("Fehler") : active ? `${Math.round(j.progress * 100)} %` : "–"}</span>
              </div>
            </div>
          );
        })}
      </div>
      <button className="btn btn-ghost btn-sm compare-close" onClick={onClose}><IconX size={15} /> {" "}{T("Vergleich beenden")}</button>
    </div>
  );
}

function disableReason(engine: string | undefined, recipe: RecipeView | undefined, variant: VariantView | undefined, mode: string, prompt: string, image: InputRef | null, lastFrame: InputRef | null, ri: InputRef[], rv: InputRef[], ra: InputRef[], submitting: boolean): string {
  if (submitting) return "Wird gesendet …";
  if (!engine || (engine !== "running" && engine !== "external")) return T("ComfyUI ist nicht verbunden.");
  if (!recipe || !variant) return T("Kein Modell ausgewählt.");
  if (!variantSupports(variant, mode)) return T("Diese Variante kann den Modus nicht.");
  if (!variantReady(variant)) {
    if (variant.nodes_missing.length) return "Custom Node fehlt: " + variant.nodes_missing.join(", ");
    return T("Modell-Dateien fehlen noch.");
  }
  const mm = recipe.mode_missing?.[FULL_MODE[mode] ?? mode];
  if (mm && (mm.files.length > 0 || mm.nodes.length > 0)) return T("Für diesen Modus fehlen noch Dateien oder Custom Nodes – siehe „Modelle“.", "Files or custom nodes are still missing for this mode – see “Models”.");
  if ((mode === "t2v" || mode === "ref") && !prompt.trim()) return T("Bitte einen Prompt eingeben.");
  if (mode === "i2v" && !image) return T("Bitte ein Startbild wählen.");
  if (mode === "flf2v" && (!image || !lastFrame)) return T("Bitte Start- und Endframe wählen.");
  if (mode === "ref" && ri.length + rv.length + ra.length === 0) return T("Bitte eine Referenz hinzufügen.");
  return "";
}

const IconGridClock = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.2 2" /></svg>
);

/* ================================================================ right panel details */
function ResultPanel({ job, resLabel, onReuse, onLastFrame, onOpenComfy }: { job: Job; resLabel: string; onReuse: () => void; onLastFrame: () => void; onOpenComfy: () => void }) {
  const aspectLabel = job.aspect === "16:9" ? "Querformat" : job.aspect === "9:16" ? "Hochformat" : job.aspect === "1:1" ? "Quadrat" : job.aspect;
  return (
    <div className="result-panel">
      <div className="rp-head">
        <span className="rp-icon"><IconVideo size={16} /></span>
        <div>
          <b>{T(job.recipe_name)}</b>
          <span className="muted small">{modeLabel(job.mode)} · {fmtDur(job.duration_ms)}</span>
        </div>
      </div>
      <p className="rp-prompt clamp">{job.prompt || "–"}</p>
      <div className="rp-chips">
        <span className="rp-chip">{resLabel}</span>
        <span className="rp-chip">{job.duration.toLocaleString("de-DE")} {" "}{T("s")}</span>
        <span className="rp-chip">{job.aspect}</span>
        <span className="rp-chip">{aspectLabel}</span>
      </div>
      <div className="rp-meta muted small">{job.width}×{job.height} · {job.frames} {" "}{T("Bilder · Seed")}{" "}{job.seed}</div>
      <div className="rp-actions">
        <button className="rp-btn" onClick={onReuse}><IconRefresh size={15} /> {" "}{T("Erneut ausführen")}</button>
        <button className="rp-btn" onClick={onLastFrame}><IconImage size={15} /> {" "}{T("Letztes Bild als Startbild")}</button>
        <button className="rp-btn" onClick={onOpenComfy}><IconExternal size={15} /> {" "}{T("In ComfyUI öffnen")}</button>
      </div>
    </div>
  );
}

/* ================================================================ small pieces */
function PopChip({ label, title, children }: { label: string; title: string; children: (close: () => void) => React.ReactNode }) {
  return (
    <Popover align="up" width={210} trigger={(open) => (
      <button className={`opt-chip ${open ? "open" : ""}`} title={title}>
        <span>{label}</span><IconChevron size={14} />
      </button>
    )}>
      {(close) => <div className="pop-list">{children(close)}</div>}
    </Popover>
  );
}

function DropSlot({ label, value, onPick, onClear }: { label: string; value: InputRef | null; onPick: () => void; onClear: () => void }) {
  return (
    <div className={`drop-slot ${value ? "filled" : ""}`}>
      {value ? (
        <>
          <img src={value.preview || assetUrl(value.path)} alt={label} />
          <button className="img-slot-x" onClick={onClear} title={T("Entfernen")}><IconX size={13} /></button>
        </>
      ) : (
        <button className="drop-slot-add" onClick={onPick}>
          <span className="ds-icon"><IconImage size={18} /></span>
          <b>{label}</b>
          <span className="muted tiny">{T("Bild")}</span>
        </button>
      )}
    </div>
  );
}

type PickTab = "uploads" | "images" | "videos";
type RefKind = "image" | "video" | "audio";

/** Media picker for reference mode: uploads, the user's previously generated images/videos, and the current selection. */
function RefPicker({ kind, tab, setTab, caps, images, videos, audios, jobs, uploads, onToggle, onUpload, onClose }: {
  kind: RefKind;
  tab: PickTab;
  setTab: (t: PickTab) => void;
  caps: { images: number; videos: number; audios: number };
  images: InputRef[];
  videos: InputRef[];
  audios: InputRef[];
  jobs: Job[] | null;
  uploads: InputRef[];
  onToggle: (kind: RefKind, ref: InputRef) => void;
  onUpload: (kind: RefKind) => void;
  onClose: () => void;
}) {
  const [filter, setFilter] = useState<"all" | RefKind>("all");
  const [filterOpen, setFilterOpen] = useState(false);
  const key = (r: InputRef) => r.path || r.name || "";
  const isSel = (k: RefKind, ref: InputRef) => (k === "image" ? images : k === "video" ? videos : audios).some((x) => key(x) === key(ref));
  const full = (k: RefKind) => {
    const n = (k === "image" ? images : k === "video" ? videos : audios).length;
    return n >= caps[k === "image" ? "images" : k === "video" ? "videos" : "audios"];
  };
  const tabs: { id: PickTab; label: string }[] = [{ id: "uploads", label: T("Uploads") }];
  if (caps.images > 0) tabs.push({ id: "images", label: T("Generierte Bilder", "Generated images") });
  if (caps.videos > 0) tabs.push({ id: "videos", label: T("Generierte Videos", "Generated videos") });
  const uploadKind: RefKind = tab === "images" ? "image" : tab === "videos" ? "video" : kind;

  // generated media, newest first (jobs come sorted newest first from the backend)
  const gen = (k: "image" | "video"): InputRef[] => (jobs ?? []).flatMap((j) =>
    (j.files ?? []).filter((f) => (k === "image" ? IMG_EXT : VID_EXT).includes(extOf(f.filename)))
      .map((f) => ({ path: f.path, name: f.filename, preview: assetUrl(f.path) })));

  const tile = (k: RefKind, ref: InputRef, label: string, icon?: React.ReactNode) => {
    const sel = isSel(k, ref);
    const off = !sel && full(k);
    return (
      <button
        key={k + key(ref) + label}
        type="button"
        className={`pick-tile ${sel ? "sel" : ""} ${off ? "off" : ""}`}
        disabled={off}
        title={ref.path || ref.name || label}
        onClick={() => onToggle(k, ref)}
      >
        <span className="pick-thumb">
          {k === "image" && ref.preview ? <img src={ref.preview} alt="" loading="lazy" /> :
            k === "video" ? <video src={ref.preview} muted playsInline preload="metadata" /> :
              <span className="pick-icon">{icon ?? <IconAudio size={26} />}</span>}
        </span>
        {sel && <span className="pick-check"><IconCheck size={12} /></span>}
      </button>
    );
  };

  const uploadTile = (k: RefKind) => (
    <button type="button" className="pick-tile pick-upload" onClick={() => onUpload(k)}>
      <span className="pick-thumb">
        <span className="pick-upload-ring"><IconUpload size={17} /></span>
        <span className="pick-upload-label">{T("Datei hochladen", "Upload file")}</span>
      </span>
    </button>
  );

  const matchFilter = (k: RefKind) => filter === "all" || filter === k;
  const kindOfFile = (r: InputRef): RefKind => {
    const e = extOf(r.path || r.name || "");
    return VID_EXT.includes(e) ? "video" : AUD_EXT.includes(e) ? "audio" : "image";
  };
  const libTiles = uploads
    .map((r) => ({ r, k: kindOfFile(r) }))
    .filter(({ k }) => matchFilter(k) && caps[k === "image" ? "images" : k === "video" ? "videos" : "audios"] > 0)
    .map(({ r, k }) => tile(k, r, r.path || r.name || ""));
  const genImgs = gen("image");
  const genVids = gen("video");

  let body: React.ReactNode;
  if (tab === "uploads") {
    body = <>{uploadTile(uploadKind)}{libTiles}</>;
  } else {
    const list = tab === "images" ? genImgs : genVids;
    body = (
      <>
        {uploadTile(tab === "images" ? "image" : "video")}
        {jobs === null && <div className="pick-empty"><Spinner /></div>}
        {jobs !== null && list.length === 0 && (
          <div className="pick-empty muted small">{tab === "images" ? T("Noch keine generierten Bilder.", "No generated images yet.") : T("Noch keine generierten Videos.", "No generated videos yet.")}</div>
        )}
        {list.map((r, i) => tile(tab === "images" ? "image" : "video", r, r.name || String(i)))}
      </>
    );
  }

  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);

  return (
    <div className="pick-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="pick-modal">
        <div className="pick-head">
          {tabs.map((t) => (
            <button key={t.id} type="button" className={`pick-tab ${tab === t.id ? "on" : ""}`} onClick={() => setTab(t.id)}>{t.label}</button>
          ))}
          {tab === "uploads" && (
            <div className="pick-filter-wrap">
              <button type="button" className="pick-filter" onClick={() => setFilterOpen((o) => !o)}><IconFilter size={13} /> {T("Filter")}</button>
              {filterOpen && (
                <div className="pick-filter-pop">
                  {([["all", T("Alle Medien", "All media")], ["image", T("Bilder", "Images")], ["video", T("Videos")], ["audio", "Audio"]] as [typeof filter, string][]).map(([id, label]) => (
                    <button key={id} type="button" className={`pop-item ${filter === id ? "sel" : ""}`} onClick={() => { setFilter(id); setFilterOpen(false); }}><span>{label}</span></button>
                  ))}
                </div>
              )}
            </div>
          )}
          <button type="button" className="pick-close" onClick={onClose} title={T("Schließen", "Close")}><IconX size={18} /></button>
        </div>
        <div className="pick-scroll"><div className="pick-grid">{body}</div></div>
      </div>
    </div>
  );
}

