import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { api, assetUrl, bus, fmtDur, GenParams, IMG_EXT, InputRef, Job, LoraSel, RecipeView, VariantView } from "../api";
import { Bar, IconCheck, IconChevron, IconExternal, IconImage, IconPlus, IconRefresh, IconSpark, IconTrash, IconUpload, IconWarning, IconX, Modal, Popover, Spinner, useToast } from "../ui";
import { useApp } from "../App";
import { CHARACTER_SHEET_PROMPT, dimsFor, handoff, pending, pickVariant, variantReady, variantSupports, visiblePrompt } from "../recipe";
import { fmtRemaining, ResultPlayer, useJobPreview, useNow } from "../video";
import { ModelPicker } from "../ModelPicker";
import { isPreviewsPaused } from "../video";

import { T, TB } from "../i18n";

const extOf = (p: string) => (p.split(".").pop() || "").toLowerCase();
/** Character-sheet mode: one image in, a reference sheet out. Runs on the image-to-image workflow with a hidden prompt. */
const SHEET_MODE = "sheet";
const IMG_MODE_LABEL: Record<string, string> = { t2i: "Text zu Bild", i2i: "Bild zu Bild", inpaint: "Inpainting", sheet: "Charakterbogen", upscale: "Hochskalieren" };
const IMG_MODE_HINT: Record<string, string> = {
  t2i: "Beschreibe das Bild – das Modell malt es in wenigen Schritten.",
  i2i: "Ein Ausgangsbild vorgeben und mit einem Prompt verändern.",
  sheet: "Ein Bild ablegen – daraus entsteht ein Charakterbogen mit Ganzkörper- und Porträtansichten.",
  upscale: "Ein Bild 1,5-fach vergrößern und Details nachschärfen.",
};

export default function BildScreen() {
  const app = useApp();
  const toast = useToast();
  const { recipes: allRecipes, jobs, comfy, navigate } = app;
  const recipes = useMemo(() => allRecipes.filter((r) => r.kind === "image"), [allRecipes]);

  const [mode, setMode] = useState("t2i");
  const [recipeId, setRecipeId] = useState("");
  const [variantId, setVariantId] = useState("");
  const [prompt, setPrompt] = useState("");
  const [negative, setNegative] = useState("");
  const [aspect, setAspect] = useState("1:1");
  const [resolution, setResolution] = useState("");
  const [count, setCount] = useState(1);
  const [seed, setSeed] = useState("-1");
  const [steps, setSteps] = useState("");
  const [loras, setLoras] = useState<LoraSel[]>([]);
  const [availableLoras, setAvailableLoras] = useState<string[]>([]);
  const [image, setImage] = useState<InputRef | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [trackId, setTrackId] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [openIdx, setOpenIdx] = useState<number | null>(null);
  const [zoom, setZoom] = useState(false);

  const recipe = allRecipes.find((r) => r.id === recipeId) ?? recipes.find((r) => { const v = pickVariant(r, mode); return v && variantReady(v); }) ?? recipes[0];
  const variant = recipe ? (recipe.variants.find((v) => v.id === variantId) ?? pickVariant(recipe, mode)) : undefined;

  useEffect(() => {
    if (!recipeId && recipes.length) {
      const r = recipes.find((x) => x.variants.some((v) => variantReady(v))) ?? recipes[0];
      setRecipeId(r.id);
      setVariantId(pickVariant(r, "t2i")?.id ?? "");
      setAspect(r.defaults.aspect ?? "1:1");
      setResolution(r.defaults.resolution ?? r.resolution.default);
      setSteps(r.defaults.steps ? String(r.defaults.steps) : "");
    }
  }, [recipes, recipeId]);

  useEffect(() => {
    const h = (e: Event) => {
      const d = (e as CustomEvent).detail as { recipeId: string; variantId?: string; mode?: string };
      const r = recipes.find((x) => x.id === d.recipeId);
      if (!r) return;
      const has = (m: string) => m === "t2i" || (r.modes.includes(m) && r.supports.includes(m));
      const m = d.mode && has(d.mode) ? d.mode : has(mode) ? mode : "t2i";
      setMode(m);
      setRecipeId(r.id); setVariantId(d.variantId ?? pickVariant(r, m)?.id ?? "");
      setAspect(m === SHEET_MODE && r.resolution.aspects.includes("16:9") ? "16:9" : (r.defaults.aspect ?? "1:1")); setResolution(r.defaults.resolution ?? r.resolution.default);
      setSteps(r.defaults.steps ? String(r.defaults.steps) : ""); setLoras([]); setTrackId(null);
    };
    bus.addEventListener("pick-model", h);
    return () => bus.removeEventListener("pick-model", h);
  }, [recipes, mode]);

  const reuseRef = useRef<(j: Job) => void>(() => {});
  reuseRef.current = (j: Job) => { applyFromJob(j); setTrackId(null); };
  useEffect(() => {
    const h = (e: Event) => reuseRef.current((e as CustomEvent).detail as Job);
    bus.addEventListener("reuse-job", h);
    return () => bus.removeEventListener("reuse-job", h);
  }, []);

  useEffect(() => {
    if (recipe) api.lorasAvailable(recipe.id).then(setAvailableLoras).catch(() => setAvailableLoras([]));
  }, [recipe?.id, jobs.length]);

  // hand-off from the video screen ("Bearbeiten" isn't offered there, but the image screen accepts a mask-less image hand-off too)
  useEffect(() => {
    if (pending.imageReuseJob) { const j = pending.imageReuseJob as Job; pending.imageReuseJob = null; applyFromJob(j); setTrackId(null); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function applyFromJob(job: Job) {
    const p = job.params_json;
    const r = recipes.find((x) => x.id === job.recipe_id);
    if (!r) { toast("error", T("Dieses Bildmodell gibt es nicht mehr.")); return; }
    const v = r.variants.find((x) => x.id === job.variant_id);
    const sheet = job.mode === SHEET_MODE || (job.mode === "i2i" && job.prompt === CHARACTER_SHEET_PROMPT);
    const oldInpaint = job.mode === "inpaint"; // jobs from older versions: the result becomes the new source image
    setMode(sheet ? SHEET_MODE : oldInpaint ? "i2i" : job.mode);
    setRecipeId(r.id);
    setVariantId(v?.id ?? pickVariant(r, job.mode)?.id ?? "");
    setPrompt(sheet ? "" : job.prompt);
    setNegative(job.negative || "");
    setAspect(job.aspect);
    setResolution(job.resolution);
    setCount(job.params_json?.count && job.params_json.count > 0 ? Math.min(4, job.params_json.count) : Math.max(1, job.files.length));
    setSeed(String(job.seed ?? -1));
    setSteps(job.steps != null ? String(job.steps) : "");
    setLoras(job.loras ?? []);
    const img = p?.image ? { path: p.image.path ?? null, name: p.image.name ?? null, preview: p.image.path ? assetUrl(p.image.path) : undefined } : null;
    setImage(oldInpaint && job.files[0] ? { path: job.files[0].path, preview: assetUrl(job.files[0].path) } : img);
    toast("ok", T("Einstellungen übernommen."));
  }

  // mode requests from the top nav menu ("Charakterbogen", "Bild zu Bild", …)
  const requestModeRef = useRef<(m: string) => void>(() => {});
  requestModeRef.current = (m: string) => {
    if (!recipes.length) return;
    const wm = m;
    const usable = (r: RecipeView) => (m === "t2i" || r.supports.includes(wm)) && r.variants.some((v) => variantSupports(v, wm) && variantReady(v));
    const r = recipes.find(usable) ?? recipes.find((x) => !!pickVariant(x, wm));
    if (!r) { toast("error", T("Kein Bildmodell mit diesem Modus verfügbar.")); return; }
    const v = pickVariant(r, wm);
    setRecipeId(r.id); setVariantId(v?.id ?? "");
    setMode(m);
    setAspect(m === SHEET_MODE && r.resolution.aspects.includes("16:9") ? "16:9" : (r.defaults.aspect ?? "1:1"));
    setResolution(r.defaults.resolution ?? r.resolution.default);
    setSteps(r.defaults.steps ? String(r.defaults.steps) : "");
    setLoras([]); setTrackId(null);
  };
  useEffect(() => {
    const h = (e: Event) => {
      const d = (e as CustomEvent).detail as { screen?: string; mode?: string };
      if (d.screen === "image" && d.mode) requestModeRef.current(d.mode);
    };
    bus.addEventListener("set-mode", h);
    return () => bus.removeEventListener("set-mode", h);
  }, []);
  useEffect(() => {
    if (pending.screenMode?.screen === "image" && recipes.length) {
      const m = pending.screenMode.mode; pending.screenMode = null;
      requestModeRef.current(m);
    }
  }, [recipes]);
  useEffect(() => {
    if (pending.pickModel?.screen === "image" && recipes.length) {
      const id = pending.pickModel.recipeId; pending.pickModel = null;
      const r = recipes.find((x) => x.id === id);
      if (!r) return;
      const m = r.modes.includes("t2i") && r.supports.includes("t2i") ? "t2i" : r.modes.includes("i2i") && r.supports.includes("i2i") ? "i2i" : null;
      if (!m) { toast("error", T("Für dieses Modell sind noch keine Dateien installiert.")); return; }
      setMode(m); setRecipeId(r.id); setVariantId(pickVariant(r, m)?.id ?? "");
      setAspect(r.defaults.aspect ?? "1:1"); setResolution(r.defaults.resolution ?? r.resolution.default);
      setSteps(r.defaults.steps ? String(r.defaults.steps) : ""); setLoras([]); setTrackId(null);
    }
  }, [recipes, toast]);

  // ------------------------------------------------------------ inputs
  const setSourcePath = useCallback((p: string) => {
    setImage({ path: p, preview: assetUrl(p) });
  }, []);

  const addPaths = useCallback((paths: string[]) => {
    const img = paths.find((p) => IMG_EXT.includes(extOf(p)));
    if (!img) { toast("error", T("Bitte eine Bilddatei (PNG, JPG, WEBP) wählen.")); return; }
    setSourcePath(img);
  }, [setSourcePath, toast]);
  const addRef = useRef(addPaths); addRef.current = addPaths;
  useEffect(() => {
    let un: (() => void) | undefined;
    getCurrentWebview().onDragDropEvent((ev) => {
      const p = ev.payload as { type: string; paths?: string[] };
      if (p.type === "enter" || p.type === "over") setDragOver(true);
      else if (p.type === "leave") setDragOver(false);
      else if (p.type === "drop") { setDragOver(false); if (p.paths?.length) addRef.current(p.paths); }
    }).then((f) => { un = f; }).catch(() => {});
    return () => { un?.(); };
  }, []);

  const pickImage = async () => {
    const sel = await open({ multiple: false, filters: [{ name: T("Bilder"), extensions: IMG_EXT }] });
    if (typeof sel === "string" && sel) addPaths([sel]);
  };

  const selectRecipe = (r: RecipeView, keepMode: boolean) => {
    const wm = mode;
    const m = keepMode && r.modes.includes(wm) ? mode : "t2i";
    const v = pickVariant(r, m);
    setRecipeId(r.id); setVariantId(v?.id ?? "");
    setMode(m);
    setAspect(m === SHEET_MODE && r.resolution.aspects.includes("16:9") ? "16:9" : (r.defaults.aspect ?? "1:1"));
    setResolution(r.defaults.resolution ?? r.resolution.default);
    setSteps(r.defaults.steps ? String(r.defaults.steps) : "");
    setLoras([]);
  };

  const changeMode = (m: string) => {
    if (!recipe) return;
    setMode(m);
    const v = pickVariant(recipe, m);
    if (v) setVariantId(v.id);
    if (m === SHEET_MODE && recipe.resolution.aspects.includes("16:9")) setAspect("16:9");
  };

  // ------------------------------------------------------------ generation
  function seedVal(): number | null {
    const s = seed.trim();
    if (s === "" || s === "-1") return -1;
    const n = Number(s);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : -1;
  }

  const buildParams = (r: RecipeView, v: VariantView, m: string, img: InputRef | null, pr: string, neg: string, sd: number | null): GenParams => ({
    recipe_id: r.id, variant_id: v.id, mode: m, prompt: pr.trim(), negative: r.supports_negative ? (neg.trim() || null) : null,
    aspect: r.resolution.aspects.includes(aspect) ? aspect : (r.defaults.aspect ?? r.resolution.aspects[0]),
    resolution: r.resolution.resolutions.some((x) => x.id === resolution) ? resolution : r.resolution.default,
    duration: 1, seed: sd, steps: steps.trim() === "" ? null : Number(steps), loras: r.id === recipeId ? loras : [],
    image: m === "i2i" || m === "upscale" ? img : null, last_frame: null,
    mask: null,
    ref_images: [], ref_videos: [], ref_audios: [], extra: {},
    count: m === "upscale" ? null : r.id === recipeId ? count : 1,
  });

  const recipeModes = (r: RecipeView | undefined) => {
    if (!r) return [];
    const list = (r.modes ?? []).filter((m) => (m === "t2i" || r.supports.includes(m)) && m !== "inpaint");
    if (r.supports.includes("i2i") && !list.includes(SHEET_MODE)) {
      const i = list.indexOf("i2i");
      list.splice(i >= 0 ? i + 1 : list.length, 0, SHEET_MODE);
    }
    return list;
  };
  const effMode = mode;
  const canGenerate = !!recipe && !!variant && variantReady(variant) && variantSupports(variant, effMode)
    && (mode !== "t2i" || prompt.trim().length > 0)
    && (mode === "t2i" || !!image)
    && !submitting && (comfy?.state === "running" || comfy?.state === "external");
  const reason = !comfy || (comfy.state !== "running" && comfy.state !== "external") ? T("ComfyUI ist nicht verbunden.")
    : !recipe || !variant ? T("Kein Bildmodell ausgewählt.")
      : !variantReady(variant) ? T(`Modell-Dateien fehlen noch${variant.missing.length ? ` (${variant.missing.length})` : ""}.`, `Model files are still missing${variant.missing.length ? ` (${variant.missing.length})` : ""}.`)
        : !variantSupports(variant, effMode) ? T("Dieses Modell kann diesen Modus nicht.")
          : mode === "t2i" && !prompt.trim() ? T("Bitte einen Prompt eingeben.")
            : mode !== "t2i" && !image ? T("Bitte ein Bild wählen oder ablegen.")
              : submitting ? "Wird gesendet …" : "";

  async function generate(override?: { variation?: boolean; job?: Job }) {
    if (!recipe || !variant) return;
    setSubmitting(true);
    try {
      if (override?.variation && override.job) {
        const p = override.job.params_json;
        const r = allRecipes.find((x) => x.id === override.job!.recipe_id) ?? recipe;
        const v = r.variants.find((x) => x.id === override.job!.variant_id) ?? variant;
        const base = p ? { ...p, loras: p.loras ?? [] } : buildParams(r, v, override.job.mode, image, prompt, negative, -1);
        const params: GenParams = { ...base, seed: -1, count: base.count ?? 1 };
        const j = await api.submitJob(params, override.job.preset ?? null, null);
        setTrackId(j.id);
        toast("info", T("Variationen werden erzeugt – gleicher Prompt, neuer Zufalls-Seed."));
        return;
      }
      const params = buildParams(recipe, variant, effMode, image, mode === SHEET_MODE ? CHARACTER_SHEET_PROMPT : prompt, negative, seedVal());
      if (mode === SHEET_MODE) params.count = 1;
      const j = await api.submitJob(params, null, null);
      setTrackId(j.id);
      setOpenIdx(null);
    } catch (e) {
      toast("error", String(e));
    } finally { setSubmitting(false); }
  }

  async function saveImage(job: Job, idx: number) {
    const f = job.files[idx];
    if (!f) return;
    try {
      const dest = await save({ defaultPath: f.filename, filters: [{ name: T("Bild"), extensions: [extOf(f.filename) || "png"] }] });
      if (!dest) return;
      await api.saveCopy(f.path, dest);
      toast("ok", `Gespeichert: ${dest}`);
    } catch (e) { toast("error", String(e)); }
  }

  // ------------------------------------------------------------ derived
  const imageRecipes = useMemo(() => new Set(recipes.map((r) => r.id)), [recipes]);
  const tracked = trackId ? jobs.find((j) => j.id === trackId) : undefined;
  const lastDone = useMemo(() => {
    const done = jobs.filter((j) => j.status === "done" && j.files.length > 0 && imageRecipes.has(j.recipe_id) && !j.compare_group);
    done.sort((a, b) => (b.finished_at || "").localeCompare(a.finished_at || ""));
    return done[0];
  }, [jobs, imageRecipes]);
  const shown = tracked ?? lastDone;
  const resOptions = recipe?.resolution.resolutions ?? [];
  const aspectOptions = recipe?.resolution.aspects ?? ["1:1"];
  const loraChoices = availableLoras.filter((f) => !loras.some((l) => l.filename === f));
  const modes = recipeModes(recipe);
  const [w, h] = recipe ? dimsFor(resOptions.find((r) => r.id === resolution)?.megapixels ?? 1.05, aspect) : [1024, 1024];

  return (
    <div className="studio bild" onDragOver={(e) => e.preventDefault()}>
      {dragOver && <div className="drop-overlay"><IconUpload size={36} /><h2>{T("Bild hier ablegen")}</h2></div>}

      {/* ================= left: settings ================= */}
      <aside className="studio-left">
        <div className="studio-tabs single"><button className="on" onClick={() => navigate("video")}>{T("Bild erstellen")}</button></div>

        <ModelPicker
          recipes={recipes} recipe={recipe} variant={variant} mode={effMode} kindLabel="Bildmodell"
          hint={T("Bildmodell wählen")}
          onPick={(r, v) => { selectRecipe(r, true); if (v) setVariantId(v.id); }}
          onModels={() => navigate("models")}
        />

        <div className={`mode-row cols-${Math.max(1, modes.length)}`}>
          {modes.map((m) => (
            <button key={m} className={`mode-btn ${mode === m ? "on" : ""}`} onClick={() => changeMode(m)} title={T(IMG_MODE_HINT[m])}>
              {m === "t2i" ? T("Text→Bild") : m === "i2i" ? T("Bild→Bild") : m === SHEET_MODE ? T("Charakterbogen", "Character Sheet") : "Upscale"}
            </button>
          ))}
        </div>
        <p className="mode-hint muted small">{T(IMG_MODE_HINT[mode])}</p>

        {mode !== "t2i" && (
          <div className="slot-row one">
            <DropSlot
              label={mode === SHEET_MODE ? T("Bild der Person", "Image of the person") : T("Ausgangsbild", "Source image")}
              value={image} onPick={() => void pickImage()} onClear={() => setImage(null)}
            />
          </div>
        )}

        {mode !== SHEET_MODE && (
          <div className="prompt-box">
            <label htmlFor="fw-img-prompt">{T("Prompt")}</label>
            <textarea
              id="fw-img-prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={mode === "t2i" ? 4 : 3}
              placeholder={mode === "upscale" ? "Optional: Details betonen (z. B. scharfe Texturen)" : T("Beschreibe das Bild, das du sehen willst")}
              onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (canGenerate) void generate(); } }}
            />
          </div>
        )}

        <div className={`opt-row ${mode === "upscale" || mode === SHEET_MODE ? "two" : "three"}`}>
          {mode !== "upscale" && (
            <PopChip label={aspect} title={T("Format")}>
              {(close) => aspectOptions.map((a) => (
                <button key={a} className={`pop-item ${aspect === a ? "sel" : ""}`} onClick={() => { setAspect(a); close(); }}>
                  <span className={`aspect-glyph a-${a.replace(":", "-")}`} /><span>{a}</span>
                </button>
              ))}
            </PopChip>
          )}
          {mode !== "upscale" && mode !== SHEET_MODE && (
            <PopChip label={`${count} ${count === 1 ? T("Bild") : T("Bilder")}`} title="Anzahl">
              {(close) => [1, 2, 3, 4].map((n) => (
                <button key={n} className={`pop-item ${count === n ? "sel" : ""}`} onClick={() => { setCount(n); close(); }}>
                  <span>{n} {n === 1 ? T("Bild") : T("Bilder")}</span>
                </button>
              ))}
            </PopChip>
          )}
          <PopChip label={resOptions.find((r) => r.id === resolution)?.label ?? resolution} title={T("Auflösung")}>
            {(close) => resOptions.map((r) => {
              const [rw, rh] = dimsFor(r.megapixels, aspect);
              return (
                <button key={r.id} className={`pop-item ${resolution === r.id ? "sel" : ""}`} onClick={() => { setResolution(r.id); close(); }}>
                  <span>{r.label}</span><span className="muted small">{rw}×{rh}</span>
                </button>
              );
            })}
          </PopChip>
        </div>
        {mode !== "upscale" && <p className="muted tiny size-hint">{w}×{h} {" "}{T("Pixel pro Bild")}{mode === "upscale" ? "" : count > 1 ? T(` · ${count} Bilder in einem Lauf`, ` · ${count} images per run`) : ""}</p>}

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
            {recipe?.supports_negative && (
              <label className="field">
                <span>{T("Negativ-Prompt")}</span>
                <input className="input" value={negative} onChange={(e) => setNegative(e.target.value)} placeholder={T("was nicht im Bild sein soll")} />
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
          </div>
        </details>

        <div className="studio-foot">
          <button className="gen-btn shine" disabled={!canGenerate} onClick={() => void generate()} title={reason || "Strg+Enter"}>
            {submitting ? <Spinner size={18} /> : <IconSpark size={18} />}
            {mode === "upscale" ? "Hochskalieren" : mode === SHEET_MODE ? T("Charakterbogen erstellen", "Create character sheet") : T("Bild generieren")}
          </button>
          {!canGenerate && reason && <span className="gen-why">{reason}</span>}
        </div>
      </aside>

      {/* ================= center: results ================= */}
      <section className="studio-center bild-center">
        <div className="center-head">
          <span className="ctab on"><IconImage size={15} /> {" "}{T("Meine Bilder")}</span>
          <div className="row">
            {shown && (shown.status === "running" || shown.status === "queued" || shown.status === "submitting") && (
              <button className="btn btn-ghost btn-sm" onClick={() => void api.jobCancel(shown.id).catch((e) => toast("error", String(e)))}><IconX size={15} /> {" "}{T("Abbrechen")}</button>
            )}
            <button className="btn btn-ghost btn-sm" onClick={() => navigate("gallery")}>{T("Galerie")}</button>
          </div>
        </div>
        <div className="center-body bild-body">
          {shown ? (
            <BildStage
              key={shown.id}
              job={shown}
              onOpen={(i) => { setOpenIdx(i); setZoom(false); }}
              onInstall={() => {
                const r = allRecipes.find((x) => x.id === shown.recipe_id);
                const node = r?.custom_nodes?.[0];
                if (!node) { toast("error", T("Für dieses Modell ist kein Custom-Node-Paket hinterlegt.")); return; }
                api.installNode(node).then((m) => toast("ok", m)).catch((e) => toast("error", String(e)));
              }}
              onModels={() => navigate("models")}
              onVariation={() => void generate({ variation: true, job: shown })}
              canVariation={!!shown.params_json}
            />
          ) : (
            <div className="stage-empty">
              <div className="stage-empty-art"><IconImage size={34} /></div>
              <h2>{T("Deine Bilder erscheinen hier")}</h2>
              <p>{recipe && !recipe.ready ? T("Das Bildmodell ist noch nicht heruntergeladen.") : T("Prompt schreiben, Format wählen, generieren.")}</p>
              {recipe && !recipe.ready && (
                <button className="btn btn-primary" onClick={() => navigate("models")}><IconSpark size={16} /> {" "}{T("Modell herunterladen")}</button>
              )}
              {recipe?.ready && (
                <div className="idea-list">
                  <span className="idea-head">{T("Ideen ausprobieren")}</span>
                  {[T("Ein roter Fuchskopf aus Papier, Studio-Licht, minimalistisch"), T("Neonregen über einer Tokioter Gasse, Filmfoto, 35 mm"), "Eine Tasse Kaffee in Form eines Planeten, schwebend im All"].map((s) => (
                    <button key={s} className="idea-chip" onClick={() => setPrompt(s)}><IconSpark size={13} /><span>{s}</span></button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* ================= right: details ================= */}
      <aside className="studio-right">
        <h4>{T("Aktuelles Bild")}</h4>
        {shown && shown.status === "done" ? (
          <div className="result-panel">
            <div className="rp-head">
              <span className="rp-icon"><IconImage size={16} /></span>
              <div>
                <b>{T(shown.recipe_name)}</b>
                <span className="muted small">{T(IMG_MODE_LABEL[shown.mode] ?? shown.mode)} · {fmtDur(shown.duration_ms)}</span>
              </div>
            </div>
            <p className="rp-prompt clamp">{T(visiblePrompt(shown.prompt)) || "–"}</p>
            <div className="rp-chips">
              <span className="rp-chip">{shown.width}×{shown.height}</span>
              <span className="rp-chip">{shown.aspect}</span>
              <span className="rp-chip">{shown.files.length} {shown.files.length === 1 ? T("Bild") : T("Bilder")}</span>
              <span className="rp-chip">{T("Seed")}{" "}{shown.seed}</span>
            </div>
            {shown.files.length > 0 && (
              <div className="rp-actions">
                <button className="rp-btn" onClick={() => { const f = shown.files[0]; handoff.startImage = { path: f.path, preview: assetUrl(f.path) }; navigate("video"); }}><IconImage size={15} /> {" "}{T("Als Startbild für Video")}</button>
                <button className="rp-btn" onClick={() => { handoff.refImages = shown.files.slice(0, 6).map((f) => ({ path: f.path, preview: assetUrl(f.path) })); navigate("video"); }}><IconPlus size={15} /> {" "}{T("Als Referenz")}</button>
                <button className="rp-btn" onClick={() => void generate({ variation: true, job: shown })}><IconRefresh size={15} /> {" "}{T("Variationen")}</button>
                <button className="rp-btn" onClick={() => applyFromJob(shown)}><IconCheck size={15} /> {" "}{T("Nachmachen")}</button>
                <button className="rp-btn" onClick={() => void saveImage(shown, 0)}><IconDownload size={15} /> {" "}{T("Speichern")}</button>
                {shown.workflow != null && <button className="rp-btn" onClick={() => void api.openInComfyui(shown.workflow, `${shown.recipe_name} ${shown.id.slice(0, 6)}`).then((r) => toast("ok", `Workflow gespeichert: ${r.path}`)).catch((e) => toast("error", String(e)))}><IconExternal size={15} /> {" "}{T("In ComfyUI öffnen")}</button>}
              </div>
            )}
          </div>
        ) : shown && (shown.status === "running" || shown.status === "queued" || shown.status === "submitting") ? (
          <div className="side-note"><Spinner size={16} /><div><b>{T("Läuft …")}</b><span className="muted small">{shown.stage ? TB(shown.stage) : T("In der Warteschlange")}</span></div></div>
        ) : shown && shown.status === "error" ? (
          <div className="side-note"><IconWarning size={16} /><div><b>{shown.error ? TB(shown.error.title) : T("Fehler")}</b><span className="muted small">{TB(shown.error?.message ?? "")}</span></div></div>
        ) : (
          <p className="muted small">{T("Noch kein Bild. Generiere links dein erstes Bild.")}</p>
        )}
      </aside>

      {openIdx != null && shown && shown.files[openIdx] && (
        <FullscreenImage
          job={shown} idx={openIdx} zoom={zoom} setZoom={setZoom}
          onClose={() => setOpenIdx(null)}
          onStep={(d) => setOpenIdx((i) => i == null ? null : (i + d + shown.files.length) % shown.files.length)}
          onSave={() => void saveImage(shown, openIdx)}
          onStart={() => { const f = shown.files[openIdx]; handoff.startImage = { path: f.path, preview: assetUrl(f.path) }; setOpenIdx(null); navigate("video"); }}
          onRef={() => { handoff.refImages = [shown.files[openIdx]].map((f) => ({ path: f.path, preview: assetUrl(f.path) })); setOpenIdx(null); navigate("video"); }}
          onVariation={() => { setOpenIdx(null); void generate({ variation: true, job: shown }); }}
        />
      )}
    </div>
  );
}

/* ================================================================ stage for the tracked/last image job */
function BildStage({ job, onOpen, onInstall, onModels, onVariation, canVariation }: {
  job: Job; onOpen: (i: number) => void; onInstall: () => void; onModels: () => void; onVariation: () => void; canVariation: boolean;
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
        <div className="run-preview square">
          {preview ? <img src={preview.data} alt="Live-Vorschau" className="run-live" /> : <div className="run-skeleton"><div className="sk-shimmer" /><span className="muted small">{job.status === "queued" || job.status === "submitting" ? T("Wartet in der Warteschlange …") : T("Modell wird geladen …")}</span></div>}
          <div className="run-ring" style={{ ["--p" as string]: `${Math.round(pct * 100)}%` }}><span>{Math.round(pct * 100)}<i>%</i></span></div>
        </div>
        <div className="run-info">
          <h3>{job.stage ? TB(job.stage) : job.status === "queued" ? T("Wartet in der Warteschlange") : T("Läuft …")}</h3>
          <Bar value={pct} className="bar-lg" />
          <div className="run-meta">
            <span>{step && totalSteps ? <>{T("Schritt")}{" "}<b>{step}</b> {" "}{T("von")}{" "}{totalSteps}</> : T("Schritt läuft")}</span>
            <span>{remain != null ? fmtRemaining(remain) : elapsed > 0 ? T(`läuft seit ${Math.round(elapsed)} s`, `running for ${Math.round(elapsed)} s`) : T("startet …", "starting …")}</span>
          </div>
          <div className="run-meta muted small"><span>{job.width}×{job.height} · {job.files.length || job.params_json?.count || 1} {(job.params_json?.count ?? 1) === 1 ? T("Bild") : T("Bilder")} {" "}{T("· Seed")}{" "}{job.seed}</span>{preview && <span>{T("Live-Vorschau aus ComfyUI")}</span>}</div>
        </div>
      </div>
    );
  }
  if (job.status === "error" && job.error) {
    return (
      <div className="stage-error">
        <div className="err-icon"><IconWarning size={26} /></div>
        <h3>{TB(job.error.title)}</h3>
        <p className="err-msg">{TB(job.error.message)}</p>
        <p className="err-fix">{TB(job.error.fix)}</p>
        <div className="row wrap center">
          {job.error.kind === "missing_node" && <button className="btn btn-primary" onClick={onInstall}><IconSpark size={16} /> {" "}{T("Custom Nodes installieren")}</button>}
          {job.error.kind === "missing_model" && <button className="btn btn-primary" onClick={onModels}>{T("Zu den Modellen")}</button>}
        </div>
      </div>
    );
  }
  if (job.status === "cancelled") return <div className="stage-empty"><div className="stage-empty-art dim"><IconX size={36} /></div><h2>{T("Abgebrochen")}</h2></div>;
  if (!job.files.length) return <div className="stage-empty"><div className="stage-empty-art"><IconImage size={34} /></div><h2>{T("Kein Bild zurückgeliefert")}</h2></div>;
  const n = job.files.length;
  return (
    <div className={`bild-grid n-${Math.min(4, n)}`}>
      {job.files.map((f, i) => (
        <button key={f.path} className="bild-tile" onClick={() => onOpen(i)} title={T("Groß ansehen")}>
          <img src={assetUrl(f.path)} alt={job.prompt} loading="lazy" />
          <span className="bild-zoom"><IconZoom /></span>
        </button>
      ))}
    </div>
  );
}

const IconZoom = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5M11 8.5v5M8.5 11h5" /></svg>
);
const IconDownload = ({ size = 15 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v12m0 0l-4.5-4.5M12 15l4.5-4.5M4 19.5h16" /></svg>
);

/* ================================================================ fullscreen image viewer */
function FullscreenImage({ job, idx, zoom, setZoom, onClose, onStep, onSave, onStart, onRef, onVariation }: {
  job: Job; idx: number; zoom: boolean; setZoom: (z: boolean) => void; onClose: () => void; onStep: (d: number) => void;
  onSave: () => void; onStart: () => void; onRef: () => void; onVariation: () => void;
}) {
  const f = job.files[idx];
  const promptText = T(visiblePrompt(job.prompt));
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight") onStep(1);
      else if (e.key === "ArrowLeft") onStep(-1);
      else if (e.key === " ") { e.preventDefault(); setZoom(!zoom); }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose, onStep, zoom, setZoom]);
  return (
    <div className="fs-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="fs-top">
        <span className="fs-title">{T(job.recipe_name)} · {idx + 1} / {job.files.length} · {job.width}×{job.height}</span>
        <button className="icon-btn fs-x" onClick={onClose} title={T("Schließen (Esc)")}><IconX /></button>
      </div>
      <div className={`fs-media ${zoom ? "zoom" : ""}`} onClick={() => setZoom(!zoom)} title={zoom ? "Verkleinern" : T("Vergrößern")}>
        <img src={assetUrl(f.path)} alt={promptText} />
      </div>
      {job.files.length > 1 && (
        <>
          <button className="fs-nav prev" onClick={() => onStep(-1)} title={T("Vorheriges Bild (←)")}><IconChevron size={26} /></button>
          <button className="fs-nav next" onClick={() => onStep(1)} title={T("Nächstes Bild (→)")}><IconChevron size={26} /></button>
        </>
      )}
      <div className="fs-prompt" title={promptText}>{promptText}</div>
      <div className="fs-actions">
        <button className="btn btn-primary btn-sm" onClick={onStart}><IconImage size={15} /> {" "}{T("Als Startbild für Video")}</button>
        <button className="btn btn-ghost btn-sm" onClick={onRef}><IconPlus size={15} /> {" "}{T("Als Referenz")}</button>
        <button className="btn btn-ghost btn-sm" onClick={onVariation}><IconRefresh size={15} /> {" "}{T("Variationen")}</button>
        <button className="btn btn-ghost btn-sm" onClick={onSave}><IconDownload size={15} /> {" "}{T("Speichern")}</button>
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
          <span className="muted tiny">{T("Bild wählen oder ablegen")}</span>
        </button>
      )}
    </div>
  );
}
