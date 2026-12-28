import React, { useMemo, useState } from "react";
import { api, assetUrl, bus, fmtDur, isImageFile, Job, modeLabel } from "../api";
import { handoff, pending, visiblePrompt } from "../recipe";
import { Empty, IconExternal, IconGrid, IconImage, IconPlay, IconRefresh, IconTrash, IconWarning, IconX, Modal, Spinner, useToast } from "../ui";
import { useApp } from "../App";

import { T, TB } from "../i18n";

type Filter = "all" | "done" | "error" | "cancelled";

export default function GalleryScreen() {
  const { jobs, reloadJobs, navigate } = useApp();
  const toast = useToast();
  const [filter, setFilter] = useState<Filter>("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState<Job | null>(null);
  const [busy, setBusy] = useState(false);

  const finished = useMemo(() => {
    const list = jobs.filter((j) => j.status === "done" || j.status === "error" || j.status === "cancelled");
    list.sort((a, b) => (b.finished_at || b.created_at).localeCompare(a.finished_at || a.created_at));
    return list;
  }, [jobs]);
  const shown = finished.filter((j) => filter === "all" || filter === j.status);
  const open = openId ? jobs.find((j) => j.id === openId) ?? null : null;

  async function del(j: Job) {
    setBusy(true);
    try {
      await api.jobDelete(j.id);
      setConfirmDel(null);
      if (openId === j.id) setOpenId(null);
      reloadJobs();
      toast("ok", T("Clip aus der Galerie gelöscht."));
    } catch (e) { toast("error", String(e)); }
    setBusy(false);
  }

  return (
    <div className="screen gallery-screen">
      <div className="page-head">
        <div>
          <h1>{T("Galerie")}</h1>
          <p className="muted">{T("Alle fertigen Clips mit ihren vollständigen Einstellungen. Bewege den Mauszeiger über eine Kachel, um sie abzuspielen.")}</p>
        </div>
        <div className="seg">
          {([["all", T(`Alle (${finished.length})`, `All (${finished.length})`)], ["done", T("Fertig")], ["error", T("Fehler")], ["cancelled", T("Abgebrochen")]] as [Filter, string][]).map(([f, l]) => (
            <button key={f} className={`seg-btn ${filter === f ? "active" : ""}`} onClick={() => setFilter(f)}>{l}</button>
          ))}
        </div>
      </div>

      {shown.length === 0 ? (
        <Empty icon={<IconGrid size={40} />} title={finished.length === 0 ? T("Noch keine Clips") : T("Nichts in dieser Auswahl", "Nothing in this selection")} text={finished.length === 0 ? T("Generiere deinen ersten Clip – er erscheint hier automatisch mit allen Einstellungen.") : T("Wähle einen anderen Filter.")}>
          {finished.length === 0 && <button className="btn btn-primary" onClick={() => navigate("video")}><IconPlay size={15} /> {" "}{T("Zum Video-Bildschirm")}</button>}
        </Empty>
      ) : (
        <div className="gallery-grid">
          {shown.map((j) => (
            <div key={j.id} className={`g-card ${j.status}`} onClick={() => setOpenId(j.id)}>
              <div className="g-media">
                {j.status === "done" && j.files[0] ? (
                  isImageFile(j.files[0])
                    ? <img className="g-img" src={assetUrl(j.files[0].path)} alt="" loading="lazy" />
                    : <video src={assetUrl(j.files[0].path)} muted loop playsInline preload="metadata" poster=""
                        onMouseEnter={(e) => { void e.currentTarget.play().catch(() => {}); }}
                        onMouseLeave={(e) => { e.currentTarget.pause(); try { e.currentTarget.currentTime = 0; } catch { /* */ } }} />
                ) : j.status === "error" ? (
                  <div className="g-fallback err"><IconWarning size={26} /><span>{j.error ? TB(j.error.title) : T("Fehler")}</span></div>
                ) : (
                  <div className="g-fallback"><IconX size={26} /><span>{T("Abgebrochen")}</span></div>
                )}
                <span className="g-dur">{j.status === "done" ? (j.files[0] && isImageFile(j.files[0]) ? T("Bild") : `${j.duration.toLocaleString("de-DE")} s`) : j.status === "error" ? T("Fehler") : T("Abgebrochen")}</span>
                {j.status === "done" && j.files[0] && !isImageFile(j.files[0]) && <span className="g-play"><IconPlay size={22} /></span>}
              </div>
              <div className="g-info">
                <b>{T(j.recipe_name)}</b>
                <span className="muted small clamp">{T(visiblePrompt(j.prompt)) || "(ohne Prompt)"}</span>
                <span className="muted tiny">{modeLabel(j.mode)} · {j.width}×{j.height} · {fmtDur(j.duration_ms)}</span>
              </div>
            </div>
          ))}
        </div>
      )}

      {open && (
        <Modal title={`${T(open.recipe_name)} · ${modeLabel(open.mode)}`} onClose={() => setOpenId(null)} wide>
          <div className="detail">
            <div className="detail-video">
              {open.files[0] ? (isImageFile(open.files[0])
                ? <img key={open.files[0].path} className="detail-img" src={assetUrl(open.files[0].path)} alt={T(visiblePrompt(open.prompt))} />
                : <video key={open.files[0].path} src={assetUrl(open.files[0].path)} controls autoPlay loop playsInline />)
                : <div className="g-fallback err"><IconWarning size={26} /><span>{open.error ? TB(open.error.title) : T("Kein Ergebnis", "No result")}</span></div>}
            </div>
            <div className="detail-side">
              <div className="detail-kv">
                <span>{T("Modell")}</span><b>{T(open.recipe_name)} · {open.variant_id}</b>
                <span>{T("Prompt")}</span><b className="pre">{T(visiblePrompt(open.prompt)) || "–"}</b>
                {open.negative && <><span>{T("Negativ")}</span><b className="pre">{open.negative}</b></>}
                <span>{T("Auflösung")}</span><b>{open.width}×{open.height} ({open.aspect}) · {open.resolution}</b>
                <span>{T("Dauer")}</span><b>{open.duration.toLocaleString("de-DE")} {" "}{T("s ·")}{" "}{open.frames} {" "}{T("Bilder ·")}{" "}{open.fps} {" "}{T("fps")}</b>
                <span>{T("Seed")}</span><b>{open.seed}</b>
                <span>{T("Schritte")}</span><b>{open.steps ?? "Standard"}</b>
                {open.loras.length > 0 && <><span>{T("LoRAs")}</span><b>{open.loras.map((l) => `${l.filename} (${l.strength.toFixed(2)})`).join(", ")}</b></>}
                {open.preset && <><span>{T("Preset")}</span><b>{open.preset}</b></>}
                <span>{T("Erstellt")}</span><b>{new Date(open.created_at).toLocaleString("de-DE")}</b>
                <span>{T("Rechenzeit")}</span><b>{fmtDur(open.duration_ms)}</b>
                <span>{T("Status")}</span><b>{open.status === "done" ? T("Fertig") : open.status === "error" ? T("Fehler") : T("Abgebrochen")}</b>
              </div>
              {open.error && (
                <div className="detail-error">
                  <b>{TB(open.error.title)}</b>
                  <p>{TB(open.error.message)}</p>
                  <p className="muted small">{T("Tipp:")}{" "}{TB(open.error.fix)}</p>
                </div>
              )}
              <div className="detail-actions">
                {open.status === "done" && open.files[0] && (isImageFile(open.files[0]) ? (
                  <>
                    <button className="btn btn-primary btn-sm" onClick={() => { pending.imageReuseJob = open; navigate("image"); }}><IconRefresh size={15} /> {" "}{T("Einstellungen übernehmen")}</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => { handoff.startImage = { path: open.files[0].path, preview: assetUrl(open.files[0].path) }; navigate("video"); }}><IconPlay size={15} /> {" "}{T("Als Startbild fürs Video")}</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => void api.openExternal(open.files[0].path)}><IconExternal size={15} /> {" "}{T("In Bildanzeige öffnen")}</button>
                  </>
                ) : (
                  <>
                    <button className="btn btn-primary btn-sm" onClick={() => { bus.dispatchEvent(new CustomEvent("reuse-job", { detail: open })); navigate("video"); }}><IconRefresh size={15} /> {" "}{T("Einstellungen übernehmen")}</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => { bus.dispatchEvent(new CustomEvent("last-frame", { detail: open })); navigate("video"); }}><IconImage size={15} /> {" "}{T("Letztes Bild als Startbild")}</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => void api.openExternal(open.files[0].path)}><IconExternal size={15} /> {" "}{T("Mit Player öffnen")}</button>
                  </>
                ))}
                {open.workflow != null && <button className="btn btn-ghost btn-sm" onClick={() => void api.openInComfyui(open.workflow, `${open.recipe_name} ${open.id.slice(0, 6)}`).then((r) => toast("ok", T(`Workflow gespeichert: ${r.path}`, `Workflow saved: ${r.path}`))).catch((e) => toast("error", String(e)))}><IconExternal size={15} /> {" "}{T("In ComfyUI öffnen")}</button>}
                <button className="btn btn-ghost btn-sm danger" onClick={() => setConfirmDel(open)}><IconTrash size={15} /> {" "}{T("Löschen")}</button>
              </div>
            </div>
          </div>
        </Modal>
      )}

      {confirmDel && (
        <Modal title={T("Clip löschen?")} onClose={() => setConfirmDel(null)}>
          <p>{T("Der Eintrag und die Kopie in der Galerie werden gelöscht")}{confirmDel.files[0] ? ` (${confirmDel.files[0].filename})` : ""}{T(". Die Originaldatei im ComfyUI-Ausgabeordner bleibt bestehen.")}</p>
          <div className="row end">
            <button className="btn btn-ghost" onClick={() => setConfirmDel(null)}>{T("Abbrechen")}</button>
            <button className="btn btn-danger" disabled={busy} onClick={() => void del(confirmDel)}>{busy ? <Spinner size={15} /> : <IconTrash size={15} />} {" "}{T("Löschen")}</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
