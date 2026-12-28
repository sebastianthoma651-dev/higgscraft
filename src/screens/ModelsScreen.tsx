import React, { useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, bus, CustomModel, DownloadItem, fmtGB, fmtSpeed, FULL_MODE, ImportResult, MODE_KEY, modeLabel, RecipeView, VariantView } from "../api";
import { Bar, IconCheck, IconChevron, IconDownload, IconExternal, IconFolder, IconPause, IconPlus, IconSpark, IconStop, IconTrash, IconUpload, IconWarning, IconX, Modal, Spinner, useToast } from "../ui";
import { useApp } from "../App";

import { T, TB } from "../i18n";

const variantReady = (v: VariantView) => v.status === "ready" && v.nodes_missing.length === 0;

export default function ModelsScreen() {
  const app = useApp();
  const { recipes, downloads, custom } = app;
  const [kind, setKind] = useState<"all" | "video" | "image">("all");
  const shown = useMemo(() => (kind === "all" ? recipes : recipes.filter((r) => r.kind === kind)), [recipes, kind]);
  const counts = useMemo(() => ({ all: recipes.length, video: recipes.filter((r) => r.kind === "video").length, image: recipes.filter((r) => r.kind === "image").length }), [recipes]);
  return (
    <div className="screen models-screen">
      <div className="page-head">
        <div>
          <h1>{T("Modelle")}</h1>
          <p className="muted">{T("Jedes Modell ist ein Recipe (JSON) mit Dateien, Varianten, Lizenz und Workflow. Vorhandene Modelldateien werden erkannt und nie doppelt heruntergeladen.")}</p>
        </div>
        <button className="btn btn-ghost" onClick={() => { app.reloadRecipes(); app.reloadDownloads(); }}><IconFolder size={16} /> {" "}{T("Neu einlesen")}</button>
      </div>

      <div className="seg kind-filter">
        {([["all", T("Alle")], ["video", T("Video")], ["image", T("Bild")]] as const).map(([k, label]) => (
          <button key={k} className={`seg-btn ${kind === k ? "active" : ""}`} onClick={() => setKind(k)}>{label} <span className="muted">{counts[k]}</span></button>
        ))}
      </div>

      <DownloadsPanel items={downloads} />

      <div className="recipe-list">
        {shown.length === 0 && <div className="card pad muted">{recipes.length === 0 ? T("Noch keine Recipes geladen.") : T("Keine Modelle in diesem Filter.")}</div>}
        {shown.map((r) => <RecipeCard key={r.id} r={r} downloads={downloads} />)}
      </div>

      <CustomSection custom={custom} />
      <WorkflowImport />
    </div>
  );
}

/* ================================================================ downloads */
function DownloadsPanel({ items }: { items: DownloadItem[] }) {
  const app = useApp();
  const toast = useToast();
  if (items.length === 0) return null;
  const active = items.filter((d) => ["running", "queued", "verifying", "paused"].includes(d.status));
  const finished = items.filter((d) => !["running", "queued", "verifying", "paused"].includes(d.status));
  const order = [...active, ...finished].slice(0, 30);
  const act = async (fn: () => Promise<void>) => { try { await fn(); } catch (e) { toast("error", String(e)); } };
  return (
    <section className="card downloads-panel">
      <div className="row between">
        <h3><IconDownload size={18} /> {" "}{T("Downloads")}{" "}<span className="muted small">{active.length} {" "}{T("aktiv")}</span></h3>
        <button className="btn btn-ghost btn-sm" onClick={() => void act(api.downloadsClear)}>{T("Abgeschlossene entfernen")}</button>
      </div>
      <div className="dl-list">
        {order.map((d) => {
          const pct = d.size > 0 ? Math.min(1, d.downloaded / d.size) : d.status === "done" || d.status === "skipped" ? 1 : 0;
          return (
            <div key={d.id} className={`dl-row ${d.status}`}>
              <div className="dl-main">
                <div className="dl-title">
                  <b>{T(d.title)}</b>
                  <span className="muted small">{d.folder}/{d.filename}</span>
                </div>
                <Bar value={pct} />
                <div className="dl-meta muted small">
                  {d.status === "running" && <><span>{fmtGB(d.downloaded)} / {d.size ? fmtGB(d.size) : "?"}</span><span>{fmtSpeed(d.speed_bps)}</span><span>{Math.round(pct * 100)} %</span></>
                    || d.status === "verifying" && <span>{T("Prüfsumme (SHA-256) wird berechnet …")}</span>
                    || d.status === "queued" && <span>{T("Wartet …")}</span>
                    || d.status === "paused" && <span>{T("Pausiert bei")}{" "}{Math.round(pct * 100)} {" "}{T("% – wird fortgesetzt, nichts wird doppelt geladen.")}</span>
                    || d.status === "done" && <span><IconCheck size={12} /> {" "}{T("Fertig und geprüft →")}{" "}{d.target}</span>
                    || d.status === "skipped" && <span><IconCheck size={12} /> {" "}{T("Datei war schon vorhanden (nicht erneut geladen) →")}{" "}{d.target}</span>
                    || d.status === "cancelled" && <span>{T("Abgebrochen")}</span>
                    || d.status === "error" && <span className="err-text">{TB(d.error ?? "")}</span>}
                </div>
              </div>
              <div className="row">
                {d.status === "running" && <button className="icon-btn" title="Pausieren" onClick={() => void act(() => api.downloadPause(d.id))}><IconPause size={16} /></button>}
                {d.status === "paused" && <button className="btn btn-ghost btn-sm" onClick={() => void act(() => api.downloadResume(d.id))}>{T("Fortsetzen")}</button>}
                {(d.status === "running" || d.status === "queued" || d.status === "paused") && <button className="icon-btn danger" title={T("Abbrechen")} onClick={() => void act(() => api.downloadCancel(d.id))}><IconStop size={15} /></button>}
                {["done", "skipped", "cancelled", "error"].includes(d.status) && <button className="icon-btn" title={T("Aus Liste entfernen", "Remove from list")} onClick={() => void act(() => api.downloadRemove(d.id))}><IconX size={15} /></button>}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/* ================================================================ recipe card */
const ART: Record<string, string> = {
  "ltx-2.5-distilled": "art-ltx",
  "minimax-h3": "art-h3",
  "pika-h3-flex": "art-pika",
};

function RecipeCard({ r, downloads }: { r: RecipeView; downloads: DownloadItem[] }) {
  const app = useApp();
  const toast = useToast();
  const [sel, setSel] = useState<string>(r.recommended_variant ?? r.variants[0]?.id ?? "");
  const [showFiles, setShowFiles] = useState(false);
  const [installing, setInstalling] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<{ title: string; keys: string[] } | null>(null);
  const [removing, setRemoving] = useState(false);
  const variant = r.variants.find((v) => v.id === sel) ?? r.variants[0];
  // files only this variant needs (shared files stay as long as another variant lists them)
  const exclusiveFiles = (v: VariantView) => v.present.filter((k) => !r.variants.some((o) => o.id !== v.id && (o.present.includes(k) || o.missing.includes(k))));
  const doRemove = async () => {
    if (!confirmRemove) return;
    setRemoving(true);
    try {
      const deleted = await api.modelUninstall(r.id, confirmRemove.keys);
      toast("ok", T(`${deleted.length} Datei(en) gelöscht.`, `${deleted.length} file(s) deleted.`));
      app.reloadRecipes();
    } catch (e) { toast("error", String(e)); }
    setRemoving(false);
    setConfirmRemove(null);
  };
  const dlFor = (key: string, filename: string) => downloads.find((d) => d.recipe_id === r.id && (d.file_key === key || d.filename === filename) && ["queued", "running", "verifying", "paused"].includes(d.status));

  const act = async (fn: () => Promise<unknown>, okMsg?: string) => {
    try { await fn(); if (okMsg) toast("ok", okMsg); app.reloadDownloads(); }
    catch (e) { toast("error", String(e)); }
  };

  const downloadVariant = (v: VariantView) => act(() => api.downloadVariant(r.id, v.id), T(`Download für „${r.name} · ${T(v.label)}“ eingeplant.`, `Download of “${r.name} · ${T(v.label)}” queued.`));
  const downloadFile = (key: string) => act(() => api.downloadFile(r.id, key));
  const installNode = async (name: string, title: string) => {
    const node = r.custom_nodes.find((n) => n.name === name) ?? r.custom_nodes[0];
    if (!node) return;
    setInstalling(name);
    try { const msg = await api.installNode(node); toast("ok", msg); app.reloadRecipes(); }
    catch (e) { toast("error", String(e)); }
    setInstalling(null);
  };
  const useInVideo = (v: VariantView) => {
    const mode = (Object.keys(MODE_KEY).find((full) => v.modes.includes(full)) && MODE_KEY[Object.keys(MODE_KEY).find((full) => v.modes.includes(full))!]) ?? "t2v";
    bus.dispatchEvent(new CustomEvent("pick-model", { detail: { recipeId: r.id, variantId: v.id, mode } }));
    app.navigate("video");
  };

  const recommended = r.variants.find((v) => v.recommended);
  return (
    <article className="card recipe-card">
      <div className={`recipe-art ${ART[r.id] ?? "art-user"}`}>
        {r.ready ? <em className="art-badge ok">{T("Bereit")}</em> : <em className="art-badge">{T("Setup nötig")}</em>}
        <div className="recipe-art-inner">
          <div>
            <span className="recipe-art-kicker">{T("Modell")}</span>
            <h3>{T(r.name)}</h3>
            <span className="recipe-art-sub">{T(r.tagline)}</span>
          </div>
        </div>
      </div>
      <div className="recipe-body">
        <div className="recipe-head">
          <div>
            <h2>{T(r.name)} <span className="recipe-tagline">{T(r.tagline)}</span></h2>
            <p>{T(r.description)}</p>
          </div>
          <div className="recipe-license">
            <span className="tag">{r.license?.name ?? "Lizenz unbekannt"}</span>
            {r.license?.gated && <span className="tag tag-warn" title={T("Zugriff muss beim Anbieter angefragt werden")}>{T("Gated")}</span>}
            {r.license?.url && <button className="btn btn-ghost btn-sm" onClick={() => void api.openExternal(r.license.url!)}><IconExternal size={14} /> {" "}{T("Lizenzseite")}</button>}
          </div>
        </div>
        {r.license?.gated && r.license?.note && <div className="note"><IconWarning size={15} /> {T(r.license.note)}</div>}
        <div className="recipe-stats">
          <span><b>{fmtGB(r.installed_bytes)}</b> {" "}{T("von")}{" "}{fmtGB(r.total_bytes)} {" "}{T("vorhanden")}</span>
          <span className="sep" />
          <span>{r.fps} {" "}{T("fps")}</span>
          <span className="sep" />
          <span>{T("Modi:")}{" "}{r.modes.map((m) => modeLabel(MODE_KEY[m] ?? m)).join(" · ")}</span>
          {r.user_imported && <><span className="sep" /><span className="tag">{T("Importierter Workflow")}</span></>}
        </div>

        {r.custom_nodes.filter((n) => !n.installed).map((n) => (
          <div key={n.name} className="note warn">
            <IconWarning size={15} />
            <span>{T("Für einige Varianten oder Modi fehlt das Custom-Node-Paket")}{" "}<b>{n.title ?? n.name}</b> {" "}{T("in ComfyUI.")}</span>
            <button className="btn btn-sm btn-primary" disabled={installing !== null} onClick={() => void installNode(n.name, n.title ?? n.name)}>
              {installing ? <Spinner size={14} /> : <IconDownload size={14} />} {" "}{T("Custom Nodes installieren")}</button>
          </div>
        ))}
        {Object.entries(r.mode_missing ?? {}).map(([mode, mm]) => {
          const showNodes = mm.nodes.length > 0 && r.custom_nodes.every((n) => n.installed);
          if (mm.files.length === 0 && !showNodes) return null;
          return (
            <div key={mode} className="note warn">
              <IconWarning size={15} />
              <span>{T(`Für den Modus „${modeLabel(MODE_KEY[mode] ?? mode)}“ fehlt noch:`, `Still missing for “${modeLabel(MODE_KEY[mode] ?? mode)}” mode:`)}</span>
              {mm.files.map((fk) => {
                const f = r.files.find((x) => x.key === fk);
                if (!f) return null;
                const d = downloads.find((x) => x.recipe_id === r.id && x.file_key === fk && ["queued", "running", "verifying", "paused"].includes(x.status));
                return d ? <span key={fk} className="muted small">{T(f.title)} · {Math.round(d.size ? (d.downloaded / d.size) * 100 : 0)} %</span>
                  : <button key={fk} className="btn btn-sm btn-primary" onClick={() => void downloadFile(fk)}><IconDownload size={14} /> {" "}{T(f.title)} ({fmtGB(f.size)})</button>;
              })}
            </div>
          );
        })}

        <div className="variants">
          {r.variants.map((v) => {
            const ready = variantReady(v);
            const dl = dlFor(v.id, `__variant__${v.id}`);
            const dlOther = downloads.find((d) => d.recipe_id === r.id && ["queued", "running", "verifying", "paused"].includes(d.status) && v.missing.includes(d.file_key));
            const missingFiles = v.missing.map((k) => r.files.find((f) => f.key === k)).filter(Boolean);
            return (
              <div key={v.id} className={`variant ${sel === v.id ? "sel" : ""} ${ready ? "ready" : ""}`} onClick={() => setSel(v.id)}>
                <div className="variant-main">
                  <div className="variant-title">
                    <b>{T(v.label)}</b>
                    {v.recommended && <span className="tag tag-ok">{T("Empfohlen für deine Grafikkarte")}</span>}
                    {!v.fits && <span className="tag tag-warn" title={`Braucht mind. ${v.min_vram_gb} GB VRAM / ${v.min_ram_gb} GB RAM`}>{T("Zu groß für diesen PC (")}{v.min_vram_gb} {" "}{T("GB VRAM)")}</span>}
                    {ready ? <span className="tag tag-ok"><IconCheck size={12} /> {" "}{T("bereit")}</span> : v.status === "partial" ? <span className="tag tag-warn">{T("teilweise vorhanden")}</span> : <span className="tag tag-warn">{T("Dateien fehlen")}</span>}
                  </div>
                  <div className="variant-note muted small">{T(v.note)} {" "}{T("· braucht ab")}{" "}{v.min_vram_gb} {" "}{T("GB VRAM,")}{" "}{v.min_ram_gb} {" "}{T("GB RAM")}{v.requires_nodes.length ? ` · Knoten: ${v.requires_nodes.join(", ")}` : ""}</div>
                  {!ready && (
                    <div className="variant-missing small">
                      {v.nodes_missing.length > 0 && <span className="err-text">{T("Fehlender Knoten:")}{" "}{v.nodes_missing.join(", ")}</span>}
                      {missingFiles.length > 0 && <span>{T("Fehlende Dateien:")}{" "}{missingFiles.map((f) => `${T(f!.title)} (${fmtGB(f!.size)})`).join(", ")}</span>}
                    </div>
                  )}
                  {dlOther && <div className="variant-dl small"><Bar value={dlOther.size ? dlOther.downloaded / dlOther.size : 0} /><span className="muted">{dlOther.status === "paused" ? T("pausiert", "paused") : dlOther.status === "verifying" ? T("wird geprüft") : T("lädt … ", "loading … ") + fmtSpeed(dlOther.speed_bps)}</span></div>}
                </div>
                <div className="variant-actions">
                  {ready ? (
                    <>
                      <button className="btn btn-primary btn-sm" onClick={(e) => { e.stopPropagation(); useInVideo(v); }}><IconSpark size={14} /> {" "}{T("Verwenden")}</button>
                      {exclusiveFiles(v).length > 0 && (
                        <button className="btn btn-ghost btn-sm danger" title={T("Variante deinstallieren (Dateien löschen)", "Uninstall variant (delete files)")} onClick={(e) => { e.stopPropagation(); setConfirmRemove({ title: `${r.name} · ${T(v.label)}`, keys: exclusiveFiles(v) }); }}><IconTrash size={14} /></button>
                      )}
                    </>
                  ) : v.nodes_missing.length > 0 && r.custom_nodes.length > 0 && v.missing.length === 0 ? (
                    <button className="btn btn-primary btn-sm" disabled={installing !== null} onClick={(e) => { e.stopPropagation(); void installNode(v.nodes_missing[0], v.nodes_missing[0]); }}>{installing ? <Spinner size={14} /> : <IconDownload size={14} />} {" "}{T("Knoten installieren")}</button>
                  ) : (
                    <button className="btn btn-primary btn-sm" disabled={!!dlOther} onClick={(e) => { e.stopPropagation(); void downloadVariant(v); }}>
                      <IconDownload size={14} /> {v.status === "partial" ? T("Fehlende laden", "Download missing") : T("Herunterladen", "Download")} ({fmtGB(v.download_bytes)})
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <div className="recipe-foot">
          <button className="link" onClick={() => setShowFiles((s) => !s)}><IconChevron size={14} className={showFiles ? "rot" : ""} /> {showFiles ? T("Dateiliste ausblenden", "Hide file list") : T(`Dateiliste anzeigen (${r.files.length} Dateien)`, `Show file list (${r.files.length} files)`)}</button>
          {recommended && !variantReady(recommended) && (
            <button className="btn btn-ghost btn-sm" onClick={() => void downloadVariant(recommended)}><IconDownload size={14} /> {" "}{T("Empfohlene Variante komplett laden (")}{fmtGB(recommended.download_bytes)})</button>
          )}
          {r.user_imported && (
            <button className="btn btn-ghost btn-sm danger" onClick={() => void act(async () => { await api.deleteUserRecipe(r.id); app.reloadRecipes(); }, T("Workflow gelöscht."))}><IconTrash size={14} /> {" "}{T("Workflow löschen")}</button>
          )}
        </div>
        {showFiles && (
          <div className="file-list">
            {r.files.length === 0 && <div className="muted small">{T("Dieses Recipe verwendet keine eigenen Dateien (importierter Workflow).")}</div>}
            {r.files.map((f) => {
              const d = downloads.find((x) => x.recipe_id === r.id && (x.file_key === f.key) && ["queued", "running", "verifying", "paused"].includes(x.status));
              return (
                <div key={f.key} className={`file-row ${f.state}`}>
                  <span className={`file-state ${f.state}`}>{f.state === "present" ? <IconCheck size={14} /> : <IconWarning size={14} />}</span>
                  <div className="file-main">
                    <b>{T(f.title)}</b>
                    <span className="muted small">{f.folder}/{f.filename} · {fmtGB(f.size)} · {f.kind}</span>
                    {f.path && <span className="muted tiny" title={f.path}>{f.path}</span>}
                    {f.state === "size_mismatch" && <span className="err-text small">{T("Vorhandene Datei hat eine andere Größe als erwartet – sie wird nicht angerührt. Bitte prüfen:")}{" "}{f.path}</span>}
                  </div>
                  {f.state !== "present" && (d ? <span className="muted small">{d.status === "paused" ? "pausiert" : `${Math.round(d.size ? (d.downloaded / d.size) * 100 : 0)} %`}</span>
                    : <button className="btn btn-ghost btn-sm" onClick={() => void downloadFile(f.key)}><IconDownload size={14} /> {fmtGB(f.size)}</button>)}
                  {f.state === "present" && (
                    <button className="btn btn-ghost btn-sm danger" title={T("Datei löschen (Modell deinstallieren)", "Delete file (uninstall model)")} onClick={() => setConfirmRemove({ title: T(f.title), keys: [f.key] })}><IconTrash size={14} /></button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
      {confirmRemove && (
        <Modal title={T("Modell deinstallieren?")} onClose={() => { if (!removing) setConfirmRemove(null); }}>
          <p>{T("Diese Dateien werden endgültig von der Festplatte gelöscht und müssen bei Bedarf erneut heruntergeladen werden:")}</p>
          <div className="file-list">
            {confirmRemove.keys.map((k) => {
              const f = r.files.find((x) => x.key === k);
              return f ? (
                <div key={k} className="file-row present">
                  <div className="file-main">
                    <b>{T(f.title)}</b>
                    <span className="muted small">{fmtGB(f.size)} · {f.path}</span>
                  </div>
                </div>
              ) : null;
            })}
          </div>
          <p className="muted small">{T("Die Modellkarte bleibt erhalten, du kannst sie jederzeit wieder herunterladen.", "The model card stays; you can download it again at any time.")}</p>
          <div className="row end">
            <button className="btn btn-ghost" disabled={removing} onClick={() => setConfirmRemove(null)}>{T("Abbrechen")}</button>
            <button className="btn btn-danger" disabled={removing} onClick={() => void doRemove()}>{removing ? <Spinner size={15} /> : <IconTrash size={15} />} {" "}{T("Endgültig löschen")}</button>
          </div>
        </Modal>
      )}
    </article>
  );
}

/* ================================================================ custom LoRAs */
function CustomSection({ custom }: { custom: CustomModel[] }) {
  const app = useApp();
  const toast = useToast();
  const { recipes } = app;
  const [pending, setPending] = useState<{ kind: "local"; path: string; inspect: Awaited<ReturnType<typeof api.customInspect>> } | null>(null);
  const [urlInfo, setUrlInfo] = useState<Record<string, unknown> | null>(null);
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [base, setBase] = useState("");
  const [busy, setBusy] = useState(false);
  const [askBase, setAskBase] = useState(false);

  const baseOptions = recipes.filter((r) => !r.user_imported);

  async function inspectLocal() {
    const sel = await open({ multiple: false, filters: [{ name: T("LoRA / Modell"), extensions: ["safetensors", "gguf"] }] });
    if (!sel || Array.isArray(sel)) return;
    setBusy(true);
    try {
      const ins = await api.customInspect(sel);
      setPending({ kind: "local", path: sel, inspect: ins });
      setTitle(ins.suggested_title);
      setBase(ins.confident && ins.base_guess ? ins.base_guess : "");
      setAskBase(!ins.confident);
      setUrlInfo(null);
    } catch (e) { toast("error", String(e)); }
    setBusy(false);
  }

  async function confirmLocal() {
    if (!pending) return;
    if (!base) { toast("error", T("Bitte das Basismodell wählen (oder „Kein Basismodell“).")); return; }
    setBusy(true);
    try {
      const m = await api.customImportLocal(pending.path, title.trim() || null, base === "none" ? null : base);
      toast("ok", T(`„${m.title}“ wurde als eigene LoRA übernommen und liegt im LoRA-Ordner.`, `“${m.title}” was added as your own LoRA and is in the LoRA folder.`));
      app.reloadCustom();
      setPending(null);
    } catch (e) { toast("error", String(e)); }
    setBusy(false);
  }

  async function checkUrl() {
    if (!url.trim()) { toast("error", T("Bitte einen Hugging-Face- oder Civitai-Link einfügen.")); return; }
    setBusy(true);
    setUrlInfo(null);
    try {
      let res = await api.customInspectUrl(url.trim(), null, title.trim() || null);
      setUrlInfo(res);
      const conf = !!res.base_confident;
      const guess = (res.base_guess as string | null) ?? null;
      if (conf) setBase(guess ?? "none");
      else { setBase(""); setAskBase(true); }
      if (conf) {
        const dl = res.download as DownloadItem;
        await api.customConfirmDownload(dl.id, guess, title.trim() || null);
        toast("info", T(`Download von „${res.filename}“ eingeplant (${fmtGB(Number(res.size) || 0)}).`, `Download of “${res.filename}” queued (${fmtGB(Number(res.size) || 0)}).`));
        app.reloadDownloads();
        setUrl("");
        setTitle("");
        setUrlInfo(null);
      } else {
        toast("info", T("Der Download ist vorbereitet – bitte bestätige das Basismodell."));
      }
    } catch (e) { toast("error", String(e)); }
    setBusy(false);
  }

  async function confirmUrl() {
    if (!urlInfo) return;
    if (!base) { toast("error", T("Bitte das Basismodell wählen.")); return; }
    const dl = urlInfo.download as DownloadItem;
    try {
      await api.customConfirmDownload(dl.id, base === "none" ? null : base, title.trim() || null);
      toast("ok", T(`Download von „${urlInfo.filename}“ läuft. Nach dem Prüfen erscheint die LoRA hier.`, `Download of “${urlInfo.filename}” is running. The LoRA appears here after verification.`));
      app.reloadDownloads();
      setUrlInfo(null); setAskBase(false); setUrl(""); setTitle("");
    } catch (e) { toast("error", String(e)); }
  }

  const baseName = (id: string | null) => recipes.find((r) => r.id === id)?.name ?? "Kein Basismodell zugeordnet";

  return (
    <section className="card custom-section">
      <div className="row between">
        <h3><IconUpload size={18} /> {" "}{T("Eigene Modelle & LoRAs")}</h3>
        <span className="muted small">{T("LoRAs werden in den LoRA-Ordner kopiert bzw. geladen und unter „Erweitert“ im Video-Bildschirm gestapelt.")}</span>
      </div>

      <div className="custom-import">
        <div className="import-box">
          <h4>{T("Lokale Datei importieren")}</h4>
          <p className="muted small">{T("Kopf der Datei (.safetensors / .gguf) wird gelesen: Architektur, Rang und Hinweise auf das Basismodell.")}</p>
          <button className="btn btn-ghost" onClick={() => void inspectLocal()} disabled={busy}><IconFolder size={16} /> {" "}{T("Datei wählen & prüfen …")}</button>
        </div>
        <div className="import-box">
          <h4>{T("Link importieren (Hugging Face / Civitai)")}</h4>
          <p className="muted small">{T("Direktlink auf eine .safetensors-Datei oder Civitai-Modell-Link. Downloads werden fortgesetzt und per SHA-256 geprüft.")}</p>
          <div className="row">
            <input className="input" placeholder="https://huggingface.co/…/resolve/main/mein-lora.safetensors" value={url} onChange={(e) => setUrl(e.target.value)} />
            <button className="btn btn-ghost" onClick={() => void checkUrl()} disabled={busy}>{busy ? <Spinner size={15} /> : <IconDownload size={15} />} {" "}{T("Prüfen")}</button>
          </div>
        </div>
      </div>

      {(pending || urlInfo) && (
        <div className="inspect-panel">
          {pending && (
            <>
              <h4>{T("Prüfergebnis:")}{" "}{pending.path.split(/[\\/]/).pop()}</h4>
              <div className="kv">
                <span>{T("Format")}</span><b>{pending.inspect.format}</b>
                <span>{T("Tensoren")}</span><b>{pending.inspect.tensors}</b>
                <span>{T("Architektur")}</span><b>{pending.inspect.architecture ?? "unbekannt"}</b>
                <span>{T("Rang")}</span><b>{pending.inspect.rank ?? "–"}</b>
                <span>{T("Erkennung")}</span><b>{pending.inspect.confident ? `passt zu ${baseName(pending.inspect.base_guess)}` : "unsicher"} – {pending.inspect.reason}</b>
              </div>
            </>
          )}
          {urlInfo && (
            <>
              <h4>{T("Gefunden:")}{" "}{String(urlInfo.filename)} <span className="muted small">({fmtGB(Number(urlInfo.size) || 0)}, {String(urlInfo.provider)})</span></h4>
              <div className="kv">
                <span>{T("SHA-256")}</span><b className="mono">{String(urlInfo.sha256 || "–")}</b>
                <span>{T("Basismodell")}</span><b>{urlInfo.base_confident ? baseName(urlInfo.base_guess as string) : "unsicher"} – {String(urlInfo.reason)}</b>
              </div>
            </>
          )}
          <div className="row wrap">
            <label className="field">
              <span>{T("Anzeigename")}</span>
              <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="z. B. Pika H3 Flex Ref2VA LoRA" />
            </label>
            <label className="field">
              <span>{T("Basismodell")}{" "}{askBase && <em className="warn-text">{T("– bitte bestätigen")}</em>}</span>
              <select className="input" value={base} onChange={(e) => setBase(e.target.value)}>
                <option value="">{T("Bitte wählen …")}</option>
                {baseOptions.map((r) => <option key={r.id} value={r.id}>{T(r.name)}</option>)}
                <option value="none">{T("Kein Basismodell (nur speichern)")}</option>
              </select>
            </label>
            {pending && <button className="btn btn-primary" disabled={busy || !base} onClick={() => void confirmLocal()}>{busy ? <Spinner size={15} /> : <IconCheck size={15} />} {" "}{T("Importieren")}</button>}
            {urlInfo && !urlInfo.base_confident && <button className="btn btn-primary" disabled={busy || !base} onClick={() => void confirmUrl()}><IconDownload size={15} /> {" "}{T("Basismodell bestätigen & laden")}</button>}
            <button className="btn btn-ghost" onClick={() => { setPending(null); setUrlInfo(null); setAskBase(false); }}>{T("Verwerfen")}</button>
          </div>
        </div>
      )}

      <div className="custom-list">
        {custom.length === 0 && <div className="muted small">{T("Noch keine eigenen LoRAs importiert.")}</div>}
        {custom.map((c) => (
          <div key={c.id} className="custom-row">
            <div className="custom-main">
              <b>{c.title}</b>
              <span className="muted small">{c.filename} · {fmtGB(c.size)} · {c.architecture ?? "?"}{c.rank ? ` · Rang ${c.rank}` : ""} · {c.source}{c.sha256 ? ` · SHA ${c.sha256.slice(0, 12)}…` : ""}</span>
            </div>
            <select className="input small-input" value={c.base ?? ""} onChange={(e) => void api.customSetBase(c.id, e.target.value || null).then(() => app.reloadCustom())} title={T("Basismodell")}>
              <option value="">{T("Kein Basismodell")}</option>
              {baseOptions.map((r) => <option key={r.id} value={r.id}>{T(r.name)}</option>)}
            </select>
            <button className="icon-btn danger" title={T("Aus Liste entfernen (Datei bleibt im LoRA-Ordner)")} onClick={() => void api.customRemove(c.id).then(() => { app.reloadCustom(); toast("ok", T("Registrierung entfernt – die Datei bleibt erhalten.")); })}><IconTrash size={15} /></button>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ================================================================ workflow import */
function WorkflowImport() {
  const app = useApp();
  const toast = useToast();
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<ImportResult | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [show, setShow] = useState(false);

  async function run() {
    if (!text.trim()) { toast("error", T("Bitte eine Workflow-JSON-Datei wählen oder einfügen.")); return; }
    if (!name.trim()) { toast("error", T("Bitte einen Namen für den Workflow angeben.")); return; }
    setBusy(true);
    try {
      const r = await api.importWorkflow(text, name.trim());
      setRes(r);
      app.reloadRecipes();
      toast("ok", T(`„${r.name}“ wurde als Recipe importiert.`, `“${r.name}” was imported as a recipe.`));
      setText("");
    } catch (e) { toast("error", String(e)); }
    setBusy(false);
  }
  const onFile = (f: File | undefined) => {
    if (!f) return;
    const rd = new FileReader();
    rd.onload = () => { setText(String(rd.result || "")); if (!name) setName(f.name.replace(/\.json$/i, "")); };
    rd.readAsText(f);
  };
  return (
    <section className="card import-section">
      <div className="row between">
        <h3><IconSpark size={18} /> {" "}{T("Eigenen Workflow importieren")}</h3>
        <button className="btn btn-ghost btn-sm" onClick={() => setShow((s) => !s)}>{show ? T("Schließen") : "Workflow importieren …"}</button>
      </div>
      {!show && <p className="muted small">{T("Nimm einen Workflow im")}{" "}<b>{T("API-Format")}</b> {" "}{T("(ComfyUI: „Export (API)“) als neues Modell auf. Prompt, Seed, Größe, Frames und Schritte werden automatisch gebunden.")}</p>}
      {show && (
        <>
          <div className="row wrap">
            <button className="btn btn-ghost" onClick={() => fileRef.current?.click()}><IconFolder size={16} /> {" "}{T("JSON-Datei wählen …")}</button>
            <input ref={fileRef} type="file" accept=".json,application/json" style={{ display: "none" }} onChange={(e) => onFile(e.target.files?.[0])} />
            <label className="field">
              <span>{T("Name des Modells")}</span>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="z. B. Mein I2V-Workflow" />
            </label>
            <button className="btn btn-primary" disabled={busy} onClick={() => void run()}>{busy ? <Spinner size={15} /> : <IconCheck size={15} />} {" "}{T("Importieren")}</button>
          </div>
          <textarea className="input mono json-area" rows={8} value={text} onChange={(e) => setText(e.target.value)} placeholder='{ "1": { "class_type": "…", "inputs": { … } }, … }' />
          {res && (
            <div className="inspect-panel">
              <h4><IconCheck size={16} /> „{res.name}{T("“ ist jetzt als Modell verfügbar")}</h4>
              <div className="kv">
                <span>{T("Gebundene Steuerungen")}</span><b>{Object.keys(res.bindings).length ? Object.keys(res.bindings).join(", ") : T("keine erkannt")}</b>
              </div>
              {res.bindings && Object.keys(res.bindings).length === 0 && <div className="note"><IconWarning size={15} /> {" "}{T("Es wurden keine Steuerungen erkannt (z. B. weil Prompt/Seed über Links statt fester Werte angebunden sind). Der Workflow läuft mit seinen festen Werten.")}</div>}
              {res.missing_nodes.length > 0 && <div className="note warn"><IconWarning size={15} /> {" "}{T("Diese Knotentypen kennt dein ComfyUI nicht:")}{" "}{res.missing_nodes.join(", ")}{T(". Installiere die passenden Custom Nodes, bevor du generierst.")}</div>}
              {res.problems.length > 0 && <pre className="raw-log">{res.problems.join("\n")}</pre>}
            </div>
          )}
        </>
      )}
    </section>
  );
}
