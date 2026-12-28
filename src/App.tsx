import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, bus, ComfyStatus, CustomModel, DownloadItem, Job, Preset, RecipeView, SettingsView, SystemInfo } from "./api";
import { IconChevron, IconCompare, IconCopy, IconCube, IconGear, IconGrid, IconImage, IconQueue, IconVideo, Logo, ToastHost, useToast } from "./ui";
import { pending } from "./recipe";
import { SmartVideo } from "./video";
import DiscoverScreen from "./screens/DiscoverScreen";
import VideoScreen from "./screens/VideoScreen";
import BildScreen from "./screens/BildScreen";
import { PresetDetail, requestRemake } from "./presets";
import { emitPreview, setPreviewsPaused } from "./video";
import ModelsScreen from "./screens/ModelsScreen";
import GalleryScreen from "./screens/GalleryScreen";
import QueueScreen from "./screens/QueueScreen";
import SettingsScreen from "./screens/SettingsScreen";

import { onLang, setLang, T, TB } from "./i18n";

export type Screen = "discover" | "video" | "image" | "models" | "gallery" | "queue" | "settings";

export interface AppCtx {
  info: SystemInfo | null;
  settings: SettingsView | null;
  comfy: ComfyStatus | null;
  recipes: RecipeView[];
  jobs: Job[];
  downloads: DownloadItem[];
  custom: CustomModel[];
  presets: Preset[];
  navigate: (s: Screen) => void;
  reloadInfo: () => void;
  reloadSettings: () => void;
  reloadRecipes: () => void;
  reloadJobs: () => void;
  reloadDownloads: () => void;
  reloadCustom: () => void;
  reloadComfy: () => void;
}
const Ctx = createContext<AppCtx | null>(null);
export function useApp(): AppCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("ctx");
  return c;
}

const IconCompass = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9" /><path d="M15.5 8.5l-2.2 5.2-5.3 2.3 2.2-5.2z" /></svg>
);

const NAV: { id: Screen; label: string; icon: React.ReactNode }[] = [
  { id: "discover", label: "Entdecken", icon: <IconCompass /> },
  { id: "video", label: "Video", icon: <IconVideo /> },
  { id: "image", label: "Bild", icon: <IconImage /> },
  { id: "models", label: "Modelle", icon: <IconCube /> },
  { id: "gallery", label: "Galerie", icon: <IconGrid /> },
  { id: "queue", label: "Warteschlange", icon: <IconQueue /> },
  { id: "settings", label: "Einstellungen", icon: <IconGear /> },
];

/* ---------- hover menus of the "Video" and "Bild" tabs: mode cards + functions + models ---------- */
const IconText = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M4 6h16M4 12h11M4 18h7" /></svg>
);
const IconSheet = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5" /><path d="M9 4v16M15 4v16M3 12h18" /></svg>
);
const IconExpand = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>
);
const MODE_ICON: Record<string, React.ReactNode> = {
  t2v: <IconText />, ref: <IconCopy size={15} />, i2v: <IconImage size={15} />, flf2v: <IconCompare size={15} />,
  t2i: <IconText />, i2i: <IconImage size={15} />, sheet: <IconSheet />, upscale: <IconExpand />,
};
type NavEntry = { mode: string; label: string };
type NavMenuCfg = { cards: { mode: string; label: string; image: string; video?: string }[]; funcs: NavEntry[] };
const NAV_MENUS: Partial<Record<Screen, NavMenuCfg>> = {
  video: {
    cards: [
      { mode: "t2v", label: "Text zu Video", image: "/art/ltx.jpg", video: "/hero/time-freeze.mp4" },
      { mode: "ref", label: "Referenz zu Video", image: "/art/pika.jpg", video: "/hero/explosion.mp4" },
      { mode: "i2v", label: "Bild zu Video", image: "/art/h3.jpg", video: "/hero/portal.mp4" },
      { mode: "flf2v", label: "Erstes & letztes Bild", image: "/art/zimg.jpg", video: "/hero/anime.mp4" },
    ],
    funcs: [
      { mode: "t2v", label: "Text zu Video" },
      { mode: "ref", label: "Referenz zu Video" },
      { mode: "i2v", label: "Bild zu Video" },
      { mode: "flf2v", label: "Erstes & letztes Bild" },
    ],
  },
  image: {
    cards: [
      { mode: "t2i", label: "Text zu Bild", image: "/art/zimg.jpg" },
      { mode: "i2i", label: "Bild zu Bild", image: "/art/flux2.jpg" },
      { mode: "sheet", label: "Charakterbogen", image: "/art/krea2.jpg" },
      { mode: "upscale", label: "Hochskalieren", image: "/art/sdxl.jpg" },
    ],
    funcs: [
      { mode: "t2i", label: "Text zu Bild" },
      { mode: "i2i", label: "Bild zu Bild" },
      { mode: "sheet", label: "Charakterbogen" },
      { mode: "upscale", label: "Hochskalieren" },
    ],
  },
};

function Shell() {
  const toast = useToast();
  const [screen, setScreen] = useState<Screen>("discover");
  const [hoverNav, setHoverNav] = useState<string | null>(null);
  const [detailPreset, setDetailPreset] = useState<string | null>(null);
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [comfy, setComfy] = useState<ComfyStatus | null>(null);
  const [recipes, setRecipes] = useState<RecipeView[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [downloads, setDownloads] = useState<DownloadItem[]>([]);
  const [custom, setCustom] = useState<CustomModel[]>([]);
  const [presets, setPresets] = useState<Preset[]>([]);
  const comfyRef = useRef<ComfyStatus | null>(null);
  const dlRef = useRef<Record<string, string>>({});
  const curScreen = useRef<Screen>("discover");
  curScreen.current = screen;
  // re-render the whole tree when the language changes
  const [, setLangTick] = useState(0);
  useEffect(() => onLang(() => setLangTick((x) => x + 1)), []);
  // language comes from the saved settings (default English)
  useEffect(() => { setLang(settings?.language); }, [settings?.language]);

  const reloadInfo = useCallback(() => { api.systemInfo().then(setInfo).catch(() => {}); }, []);
  const reloadSettings = useCallback(() => { api.settingsGet().then(setSettings).catch(() => {}); }, []);
  const reloadRecipes = useCallback(() => { api.recipesList().then(setRecipes).catch((e) => toast("error", T("Modelle konnten nicht geladen werden:") + " " + e)); }, [toast]);
  const reloadJobs = useCallback(() => { api.jobsList().then(setJobs).catch(() => {}); }, []);
  const reloadDownloads = useCallback(() => { api.downloadsList().then(setDownloads).catch(() => {}); }, []);
  const reloadCustom = useCallback(() => { api.customList().then(setCustom).catch(() => {}); }, []);
  const reloadComfy = useCallback(() => { api.comfyStatus().then((s) => { comfyRef.current = s; setComfy(s); }).catch(() => {}); }, []);

  useEffect(() => {
    reloadInfo();
    reloadSettings();
    reloadJobs();
    reloadDownloads();
    reloadCustom();
    api.presetsList().then(setPresets).catch(() => {});
    api.comfyStatus().then((s) => {
      comfyRef.current = s;
      setComfy(s);
      reloadRecipes();
      if (!s || s.state === "stopped") { /* recipes loaded without node info */ }
      if (s.state !== "running" && s.state !== "external") reloadRecipes();
    }).catch(() => reloadRecipes());
  }, []);

  // engine polling
  useEffect(() => {
    const t = window.setInterval(async () => {
      try {
        const s = await api.comfyStatus();
        const prev = comfyRef.current;
        comfyRef.current = s;
        setComfy(s);
        const upNow = s.state === "running" || s.state === "external";
        const upBefore = prev && (prev.state === "running" || prev.state === "external");
        if (upNow !== !!upBefore) {
          reloadRecipes();
          if (upNow && prev && prev.state === "starting") toast("ok", T("ComfyUI ist bereit."));
        }
      } catch { /* ignore */ }
    }, 2500);
    return () => window.clearInterval(t);
  }, [reloadRecipes, toast]);

  // events
  useEffect(() => {
    const subs: Promise<() => void>[] = [];
    subs.push(listen<Job>("job-update", (e) => {
      const j = e.payload;
      setJobs((list) => {
        const i = list.findIndex((x) => x.id === j.id);
        if (i === -1) return [...list, j];
        const copy = list.slice();
        copy[i] = j;
        return copy;
      });
      if (j.status === "done") {
        toast("ok", T(`Fertig: ${T(j.recipe_name)} (${j.width}×${j.height}, ${j.frames} Bilder)`, `Done: ${T(j.recipe_name)} (${j.width}×${j.height}, ${j.frames} frames)`));
        reloadDownloads();
      } else if (j.status === "error" && j.error) {
        toast("error", `${TB(j.error.title)}: ${TB(j.error.message)}`);
      }
    }));
    subs.push(listen<Job[]>("jobs-changed", (e) => setJobs(e.payload)));
    subs.push(listen<{ data: string; ts: number }>("job-preview", (e) => { if (e.payload?.data) emitPreview(e.payload.data); }));
    subs.push(listen<DownloadItem[]>("downloads-update", (e) => {
      const list = e.payload;
      let finished = false;
      for (const it of list) {
        const before = dlRef.current[it.id];
        if (before !== it.status && (it.status === "done" || it.status === "skipped" || it.status === "error")) {
          if (it.status === "done" || it.status === "skipped") finished = true;
          else toast("error", T("Download fehlgeschlagen: ", "Download failed: ") + `${it.title}${it.error ? " – " + TB(it.error) : ""}`);
        }
        if (before && before !== it.status && it.status === "done") toast("ok", T("Heruntergeladen und geprüft: ", "Downloaded and verified: ") + it.title);
      }
      dlRef.current = Object.fromEntries(list.map((i) => [i.id, i.status]));
      setDownloads(list);
      if (finished) { reloadRecipes(); reloadCustom(); }
    }));
    return () => { subs.forEach((p) => p.then((un) => un()).catch(() => {})); };
  }, [reloadCustom, reloadDownloads, reloadRecipes, toast]);

  // jump to settings on very first start
  const jumped = useRef(false);
  useEffect(() => {
    if (!jumped.current && settings && comfy) {
      jumped.current = true;
      if (!settings.first_run_done) setScreen("settings");
    }
  }, [settings, comfy]);

  const ctx: AppCtx = useMemo(() => ({
    info, settings, comfy, recipes, jobs, downloads, custom, presets,
    navigate: setScreen, reloadInfo, reloadSettings, reloadRecipes, reloadJobs, reloadDownloads, reloadCustom, reloadComfy,
  }), [info, settings, comfy, recipes, jobs, downloads, custom, presets, reloadInfo, reloadSettings, reloadRecipes, reloadJobs, reloadDownloads, reloadCustom, reloadComfy]);

  const activeJobs = jobs.filter((j) => j.status === "running" || j.status === "queued" || j.status === "submitting").length;
  // pause all preview videos while something is generating
  useEffect(() => { setPreviewsPaused(activeJobs > 0); }, [activeJobs]);
  const activeDownloads = downloads.filter((d) => d.status === "running" || d.status === "queued" || d.status === "verifying").length;
  const engineLabel = !comfy ? T("prüfe …") : comfy.state === "running" ? T("ComfyUI läuft") : comfy.state === "external" ? T("ComfyUI verbunden", "ComfyUI connected") : comfy.state === "starting" ? T("ComfyUI startet …", "ComfyUI starting …") : comfy.state === "error" ? T("ComfyUI-Fehler") : T("ComfyUI aus");
  const engineClass = !comfy ? "" : comfy.state === "running" || comfy.state === "external" ? "ok" : comfy.state === "starting" ? "warn" : comfy.state === "error" ? "err" : "off";

  return (
    <Ctx.Provider value={ctx}>
      <div className="app">
        <header className="topbar" data-tauri-drag-region>
          <div className="brand" onClick={() => setScreen("discover")}>
            <Logo size={30} />
            <span className="brand-name">{T("Higgscraft")}</span>
          </div>
          <nav className="nav">
            {NAV.map((n) => {
              const menu = NAV_MENUS[n.id];
              const target = n.id as "video" | "image";
              const openMode = (mode: string) => {
                const req = { screen: target, mode };
                if (screen !== target) pending.screenMode = req;
                bus.dispatchEvent(new CustomEvent("set-mode", { detail: req }));
                setScreen(target);
                (document.activeElement as HTMLElement | null)?.blur();
                setHoverNav(null);
              };
              const openModel = (recipeId: string) => {
                if (screen !== target) pending.pickModel = { screen: target, recipeId };
                bus.dispatchEvent(new CustomEvent("pick-model", { detail: { recipeId } }));
                setScreen(target);
                (document.activeElement as HTMLElement | null)?.blur();
                setHoverNav(null);
              };
              const models = menu ? recipes.filter((r) => r.kind === target) : [];
              return (
                <div key={n.id} className="nav-item" onMouseEnter={() => setHoverNav(n.id)} onMouseLeave={() => setHoverNav((h) => (h === n.id ? null : h))}>
                  <button className={`nav-btn ${screen === n.id ? "active" : ""}`} onClick={() => setScreen(n.id)}>
                    <span>{T(n.label)}</span>
                    {n.id === "queue" && activeJobs > 0 && <span className="badge">{activeJobs}</span>}
                    {n.id === "models" && activeDownloads > 0 && <span className="badge">{activeDownloads}</span>}
                    {menu && <span className="nav-caret"><IconChevron size={12} /></span>}
                  </button>
                  {menu && (
                    <div className="nav-menu mega" role="menu">
                      <div className="nm-cards">
                        {menu.cards.map((c) => (
                          <button key={c.mode} role="menuitem" className="nm-card" onClick={() => openMode(c.mode)}>
                            <span className="nm-card-art">
                              <img src={c.image} alt="" loading="lazy" draggable={false} />
                              {c.video && <SmartVideo src={c.video} className="nm-card-video" poster={c.image} priority={2} enabled={hoverNav === n.id} />}
                            </span>
                            <span className="nm-card-label">{T(c.label)}</span>
                          </button>
                        ))}
                      </div>
                      <div className="nm-divider" />
                      <div className="nm-cols">
                        <div className="nm-col">
                          <span className="nm-col-title">{T("Funktionen", "Features")}</span>
                          {menu.funcs.map((f) => (
                            <button key={f.mode} role="menuitem" className="nm-row" onClick={() => openMode(f.mode)}>
                              <span className="nm-ico">{MODE_ICON[f.mode]}</span><span>{T(f.label)}</span>
                            </button>
                          ))}
                        </div>
                        <div className="nm-col">
                          <span className="nm-col-title">{T("Modelle")}</span>
                          {models.map((r) => (
                            <button key={r.id} role="menuitem" className="nm-row" onClick={() => openModel(r.id)}>
                              <span className="nm-ico"><IconCube size={15} /></span><span>{T(r.name)}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </nav>
          <div className="chip-spacer" data-tauri-drag-region />
          <button className={`engine-pill ${engineClass}`} onClick={() => setScreen("settings")} title={TB(comfy?.message || "")}>
            <span className="dot" />
            <span>{engineLabel}</span>
          </button>
          <WindowControls />
        </header>
        <main className="main" key={screen}>
          {screen === "discover" && <DiscoverScreen onDetail={(p) => setDetailPreset(p.id)} />}
          {screen === "video" && <VideoScreen />}
          {screen === "image" && <BildScreen />}
          {screen === "models" && <ModelsScreen />}
          {screen === "gallery" && <GalleryScreen />}
          {screen === "queue" && <QueueScreen />}
          {screen === "settings" && <SettingsScreen />}
        </main>
        {detailPreset && (() => {
          const p = presets.find((x) => x.id === detailPreset);
          return p ? <PresetDetail p={p} recipes={recipes} onClose={() => setDetailPreset(null)} onRemake={() => { setDetailPreset(null); requestRemake(p); setScreen("video"); }} /> : null;
        })()}
      </div>
    </Ctx.Provider>
  );
}

function WindowControls() {
  const [max, setMax] = useState(false);
  const win = useMemo(() => getCurrentWindow(), []);
  useEffect(() => {
    let alive = true;
    const sync = () => { win.isMaximized().then((m) => { if (alive) setMax(m); }).catch(() => {}); };
    sync();
    const un = win.onResized(sync);
    return () => { alive = false; void un.then((f) => f()); };
  }, [win]);
  return (
    <div className="win-ctl">
      <button className="win-btn" onClick={() => void win.minimize()} title="Minimieren" aria-label="Minimieren">
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden><path d="M2 6.5h8" stroke="currentColor" strokeWidth="1.2" fill="none" /></svg>
      </button>
      <button className="win-btn" onClick={() => void win.toggleMaximize()} title={max ? "Wiederherstellen" : "Maximieren"} aria-label={max ? "Wiederherstellen" : "Maximieren"}>
        {max
          ? <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.1"><rect x="1.6" y="3.6" width="6.8" height="6.8" rx="0.6" /><path d="M3.6 3.4V2.2c0-.33.27-.6.6-.6h5.6c.33 0 .6.27.6.6v5.6c0 .33-.27.6-.6.6H8.6" /></svg>
          : <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.1"><rect x="1.8" y="1.8" width="8.4" height="8.4" rx="0.8" /></svg>}
      </button>
      <button className="win-btn win-close" onClick={() => void win.close()} title={T("Schließen")} aria-label={T("Schließen")}>
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.2"><path d="M2.2 2.2l7.6 7.6M9.8 2.2l-7.6 7.6" /></svg>
      </button>
    </div>
  );
}

export default function App() {
  return (
    <ToastHost>
      <Shell />
    </ToastHost>
  );
}
