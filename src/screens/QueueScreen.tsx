import React, { useEffect, useMemo, useState } from "react";
import { isImageFile, api, assetUrl, bus, fmtDur, Job, modeLabel } from "../api";
import { Bar, Empty, IconCheck, IconImage, IconPlay, IconQueue, IconRefresh, IconTrash, IconWarning, IconX, Spinner, useToast } from "../ui";
import { useApp } from "../App";
import { visiblePrompt } from "../recipe";

import { T, TB } from "../i18n";

function elapsed(j: Job, now: number): number | null {
  if (!j.started_at) return null;
  if (j.duration_ms != null) return j.duration_ms;
  const t = Date.parse(j.started_at);
  if (Number.isNaN(t)) return null;
  return Math.max(0, now - t);
}

export default function QueueScreen() {
  const { jobs, reloadJobs, navigate } = useApp();
  const toast = useToast();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const { active, recent } = useMemo(() => {
    const a = jobs.filter((j) => j.status === "running" || j.status === "queued" || j.status === "submitting");
    const r = jobs.filter((j) => !a.includes(j));
    r.sort((x, y) => (y.finished_at || y.created_at).localeCompare(x.finished_at || x.created_at));
    return { active: a, recent: r.slice(0, 40) };
  }, [jobs]);

  const cancel = async (j: Job) => {
    try { await api.jobCancel(j.id); } catch (e) { toast("error", String(e)); }
  };
  const remove = async (j: Job) => {
    try { await api.jobDelete(j.id); reloadJobs(); } catch (e) { toast("error", String(e)); }
  };

  return (
    <div className="screen queue-screen">
      <div className="page-head">
        <div>
          <h1>{T("Warteschlange")}</h1>
          <p className="muted">{T("Aufträge laufen nacheinander auf deiner Grafikkarte. Der Fortschritt kommt direkt aus ComfyUI.")}</p>
        </div>
        <span className="tag">{active.length} {" "}{T("aktiv")}</span>
      </div>

      {jobs.length === 0 ? (
        <Empty icon={<IconQueue size={40} />} title={T("Die Warteschlange ist leer")} text={T("Starte auf dem Video-Bildschirm einen Auftrag – hier siehst du Fortschritt, Stufe und Abbruch.")}>
          <button className="btn btn-primary" onClick={() => navigate("video")}><IconPlay size={15} /> {" "}{T("Clip generieren")}</button>
        </Empty>
      ) : (
        <>
          {active.length > 0 && (
            <section className="q-section">
              <h3>{T("Aktiv")}</h3>
              {active.map((j) => {
                const t = elapsed(j, now);
                return (
                  <div key={j.id} className="card q-row active">
                    <div className="q-main">
                      <div className="q-title">
                        {j.status === "running" ? <Spinner size={18} /> : <span className="q-wait" />}
                        <b>{T(j.recipe_name)}</b>
                        <span className="tag">{modeLabel(j.mode)}</span>
                        <span className="muted small">{j.variant_id} · {j.width}×{j.height} · {j.duration.toLocaleString("de-DE")} {" "}{T("s")}</span>
                      </div>
                      <div className="q-prompt muted clamp">{T(visiblePrompt(j.prompt)) || "(ohne Prompt)"}</div>
                      <Bar value={j.progress} />
                      <div className="row between small muted">
                        <span>{j.stage ? TB(j.stage) : j.status === "queued" ? T("Wartet …") : T("Läuft …")}</span>
                        <span>{Math.round(j.progress * 100)} %{t != null ? ` · ${fmtDur(t)}` : ""} {" "}{T("· Seed")}{" "}{j.seed}</span>
                      </div>
                    </div>
                    <button className="btn btn-ghost" onClick={() => void cancel(j)}><IconX size={16} /> {" "}{T("Abbrechen")}</button>
                  </div>
                );
              })}
            </section>
          )}

          <section className="q-section">
            <h3>{T("Verlauf")}</h3>
            {recent.length === 0 && <div className="muted small">{T("Noch keine abgeschlossenen Aufträge.")}</div>}
            {recent.map((j) => (
              <div key={j.id} className={`card q-row ${j.status}`}>
                <div className="q-thumb">
                  {j.status === "done" && j.files[0] ? (isImageFile(j.files[0])
                      ? <img className="q-img" src={assetUrl(j.files[0].path)} alt="" loading="lazy" />
                      : <video src={assetUrl(j.files[0].path)} muted loop playsInline preload="metadata" onMouseEnter={(e) => { void e.currentTarget.play().catch(() => {}); }} onMouseLeave={(e) => { e.currentTarget.pause(); }} />)
                    : j.status === "error" ? <IconWarning size={20} /> : <IconX size={20} />}
                </div>
                <div className="q-main">
                  <div className="q-title">
                    {j.status === "done" ? <span className="ok-ico"><IconCheck size={15} /></span> : j.status === "error" ? <span className="err-ico"><IconWarning size={15} /></span> : <span className="muted"><IconX size={15} /></span>}
                    <b>{T(j.recipe_name)}</b>
                    <span className="tag">{modeLabel(j.mode)}</span>
                    <span className="muted small">{j.width}×{j.height} · {j.files[0] && isImageFile(j.files[0]) ? T("Bild") : `${j.duration.toLocaleString("de-DE")} s`} · {j.status === "done" ? fmtDur(j.duration_ms) : j.status === "error" ? T("Fehler") : T("Abgebrochen")}</span>
                  </div>
                  <div className="q-prompt muted clamp">{j.status === "error" && j.error ? `${TB(j.error.title)} – ${TB(j.error.message)}` : (T(visiblePrompt(j.prompt)) || "(ohne Prompt)")}</div>
                </div>
                <div className="row q-actions">
                  {j.status === "done" && (
                    <>
                      <button className="btn btn-ghost btn-sm" title={T("Einstellungen übernehmen")} onClick={() => { bus.dispatchEvent(new CustomEvent("reuse-job", { detail: j })); navigate("video"); }}><IconRefresh size={15} /> {" "}{T("Übernehmen")}</button>
                      <button className="btn btn-ghost btn-sm" title={T("Letztes Bild als Startbild")} onClick={() => { bus.dispatchEvent(new CustomEvent("last-frame", { detail: j })); navigate("video"); }}><IconImage size={15} /></button>
                    </>
                  )}
                  {j.status === "error" && (
                    <button className="btn btn-ghost btn-sm" onClick={() => { bus.dispatchEvent(new CustomEvent("reuse-job", { detail: j })); navigate("video"); }}><IconRefresh size={15} /> {" "}{T("Übernehmen")}</button>
                  )}
                  <button className="icon-btn danger" title="Aus Verlauf entfernen" onClick={() => void remove(j)}><IconTrash size={15} /></button>
                </div>
              </div>
            ))}
          </section>
        </>
      )}
    </div>
  );
}
