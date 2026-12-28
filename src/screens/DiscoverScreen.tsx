import React, { useEffect, useMemo, useRef, useState } from "react";
import { api, assetUrl, bus, fmtDur, isImageFile, Job, modeLabel, Preset, RecipeView } from "../api";
import { IconChevron, IconPlay, IconSpark, IconX } from "../ui";
import { artOf, heroSrc, modelArt, modelVideo, pending, visiblePrompt } from "../recipe";
import { PresetBrowser, PresetCard, PresetDetail, PresetBadge, PRESET_CATEGORIES } from "../presets";
import { ResultPlayer, SmartVideo } from "../video";
import { useApp } from "../App";

import { T } from "../i18n";

interface JournalCard { aspect?: string; children: React.ReactNode; onClick: () => void; label: string; badge?: string | null; sub?: string }

export default function DiscoverScreen({ onDetail }: { onDetail: (p: Preset) => void }) {
  const { presets, recipes, jobs, navigate, reloadRecipes } = useApp();
  const [browser, setBrowser] = useState<string | null>(null);
  const [detailJob, setDetailJob] = useState<Job | null>(null);

  useEffect(() => { reloadRecipes(); }, [reloadRecipes]);

  const highlights = useMemo(() => {
    const withHero = presets.filter((p) => p.hero_preview && p.preview_path);
    return (withHero.length ? withHero : presets.filter((p) => p.preview_path)).slice(0, 5);
  }, [presets]);

  const recent = useMemo(() => {
    const done = jobs.filter((j) => j.status === "done" && j.files.length > 0);
    done.sort((a, b) => (b.finished_at || b.created_at).localeCompare(a.finished_at || a.created_at));
    return done.slice(0, 14);
  }, [jobs]);

  const byCat = (c: string) => presets.filter((p) => p.category === c);

  const wall = useMemo(() => {
    const items: { key: string; kind: "preset" | "job"; preset?: Preset; job?: Job }[] = [];
    presets.forEach((p, i) => items.push({ key: "p-" + p.id, kind: "preset", preset: p }));
    recent.forEach((j, i) => items.splice((i * 3 + 1) % (presets.length + 1), 0, { key: "j-" + j.id, kind: "job", job: j }));
    return items;
  }, [presets, recent]);

  return (
    <div className="screen discover">
      {highlights.length > 0 && (
        <section className="dx-top">
          {highlights.slice(0, 3).map((p, i) => (
            <button key={p.id} className={`dx-top-card ${i === 0 ? "first" : ""}`} onClick={() => onDetail(p)} title={T(p.title)}>
              <span className="dx-top-media">
                {p.hero_preview
                  ? <SmartVideo src={heroSrc(p.hero_preview)} priority={3} />
                  : <img src={assetUrl(p.preview_path!)} alt="" loading="lazy" />}
                {i === 0 && <span className="dx-top-badge"><IconSpark size={12} /> {" "}{T("Vorgestellt", "Featured")}</span>}
              </span>
              <span className="dx-top-title">{T(p.title)}</span>
            </button>
          ))}
        </section>
      )}

      {recipes.length > 0 && (
        <section className="dx-bento">
          {highlights[0] ? (
            <button className="dx-bento-big" onClick={() => onDetail(highlights[0])}>
              {highlights[0].hero_preview
                ? <SmartVideo src={heroSrc(highlights[0].hero_preview)} className="dx-bento-video" priority={2} />
                : <img className="dx-bento-video" src={assetUrl(highlights[0].preview_path!)} alt="" />}
              <span className="dx-bento-scrim" />
              <span className="dx-bento-copy">
                <span className="dx-bento-kicker">{T("Preset der Woche", "Preset of the week")}</span>
                <span className="dx-bento-title">{T(highlights[0].title)}</span>
                <span className="dx-bento-cta"><IconPlay size={13} /> {" "}{T("Clip ansehen", "View clip")}</span>
              </span>
            </button>
          ) : <span />}
          <div className="dx-bento-grid">
            {recipes.slice(0, 6).map((r) => (
              <button key={r.id} className="dx-mcard" onClick={() => { bus.dispatchEvent(new CustomEvent("pick-model", { detail: { recipeId: r.id } })); navigate(r.kind === "image" ? "image" : "video"); }} title={T(r.tagline)}>
                <span className={`dx-mcard-icon ${artOf(r.id, r.user_imported)}`}>
                  <img src={modelArt(r.id, r.user_imported)} alt="" loading="lazy" draggable={false} />
                </span>
                <span className={`dx-mcard-badge ${r.ready ? "ok" : ""}`}>{r.ready ? T("Bereit", "Ready") : T("Setup", "Setup")}</span>
                <span className="dx-mcard-name">{T(r.name)}</span>
                <span className="dx-mcard-sub">{T(r.tagline)}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      <PresetRow title="Effekte" sub={T("Spektakuläre Momente, die man sonst nur mit großem Budget dreht.")} items={byCat("Effekte")} onDetail={onDetail} onAll={() => setBrowser("Effekte")} />
      <PresetRow title="Kamerabewegungen" sub={T("Wie eine echte Kamera – vom langsamen Push-in bis zur Drohnenfahrt.")} items={byCat("Kamerabewegungen")} onDetail={onDetail} onAll={() => setBrowser("Kamerabewegungen")} />
      <PresetRow title="Stile" sub={T("Looks, die deinem Clip sofort eine Richtung geben.")} items={byCat("Stile")} onDetail={onDetail} onAll={() => setBrowser("Stile")} />

      <section className="d-section">
        <SectionHead title={T("Modelle")} sub={T("Alles läuft lokal auf deinem Rechner.")} action={T("Modelle verwalten")} onAction={() => navigate("models")} />
        <div className="rail">
          {recipes.map((r) => <ModelTile key={r.id} r={r} onOpen={() => navigate("models")} onUse={() => { bus.dispatchEvent(new CustomEvent("pick-model", { detail: { recipeId: r.id } })); navigate(r.kind === "image" ? "image" : "video"); }} />)}
        </div>
      </section>

      <section className="d-section">
        <SectionHead title="Zuletzt erstellt" sub={recent.length ? T("Deine letzten Ergebnisse – klick für Details.") : T("Noch nichts erstellt.", "Nothing created yet.")} action={recent.length ? T("Zur Galerie") : undefined} onAction={() => navigate("gallery")} />
        {recent.length ? (
          <div className="rail">
            {recent.map((j) => <RecentCard key={j.id} job={j} onClick={() => setDetailJob(j)} />)}
          </div>
        ) : (
          <div className="recent-empty card">
            <div>
              <b>{T("Dein erster Clip wartet.")}</b>
              <p className="muted small">{T("Wähle ein Preset oder beschreibe eine Szene – das Ergebnis erscheint hier.")}</p>
            </div>
            <button className="btn btn-primary" onClick={() => navigate("video")}><IconSpark size={16} /> {" "}{T("Jetzt erstellen")}</button>
          </div>
        )}
      </section>

      {wall.length > 0 && (
        <section className="d-section">
          <SectionHead title="Ideenwand" sub={T("Jeder Clip ist ein Beispiel – anklicken und nachmachen.")} />
          <div className="masonry">
            {wall.map((it, i) => it.kind === "preset" && it.preset ? (
              <div key={it.key} className="wall-item" style={{ aspectRatio: ["9 / 16", "3 / 4", "1 / 1", "4 / 5", "9 / 16", "5 / 4"][i % 6] }}>
                <PresetCard p={it.preset} onClick={() => onDetail(it.preset!)} showText={false} priority={i < 8 ? 2 : 1} />
              </div>
            ) : it.job ? (
              <div key={it.key} className="wall-item wall-job" style={{ aspectRatio: it.job.width && it.job.height ? `${it.job.width} / ${it.job.height}` : "9 / 16" }} onClick={() => setDetailJob(it.job!)}>
                {isImageFile(it.job.files[0])
                  ? <img src={assetUrl(it.job.files[0].path)} alt="" loading="lazy" />
                  : <SmartVideo src={assetUrl(it.job.files[0].path)} priority={i < 8 ? 2 : 1} />}
                <div className="pcard-scrim" />
                <span className="wall-label">{T(it.job.recipe_name)}</span>
              </div>
            ) : null)}
          </div>
        </section>
      )}

      {browser && (
        <PresetBrowser
          presets={presets} initialCategory={browser}
          onClose={() => setBrowser(null)}
          onPick={(p) => { setBrowser(null); onDetail(p); }}
          onInfo={(p) => { setBrowser(null); onDetail(p); }}
        />
      )}
      {detailJob && <JobDetail job={detailJob} onClose={() => setDetailJob(null)} onRemake={() => {
        const j = detailJob; setDetailJob(null);
        if (itIsImageJob(j)) { pending.imageReuseJob = j; navigate("image"); }
        else { pending.reuseJob = j; navigate("video"); }
      }} onGallery={() => { setDetailJob(null); navigate("gallery"); }} />}
    </div>
  );
}

const itIsImageJob = (j: Job) => ["t2i", "i2i", "sheet", "inpaint", "upscale"].includes(j.mode);

/* ---------------------------------------------------------------- sections */
function SectionHead({ title, sub, action, onAction }: { title: string; sub?: string; action?: string; onAction?: () => void }) {
  return (
    <div className="d-head">
      <div>
        <h2>{T(title)}</h2>
        {sub && <p className="muted small">{sub}</p>}
      </div>
      {action && onAction && <button className="btn btn-ghost btn-sm" onClick={onAction}>{T(action)} <IconChevron size={14} /></button>}
    </div>
  );
}

function PresetRow({ title, sub, items, onDetail, onAll }: { title: string; sub: string; items: Preset[]; onDetail: (p: Preset) => void; onAll: () => void }) {
  if (items.length === 0) return null;
  return (
    <section className="d-section">
      <SectionHead title={title} sub={sub} action="Alle anzeigen" onAction={onAll} />
      <div className="rail">
        {items.map((p) => <PresetCard key={p.id} p={p} onClick={() => onDetail(p)} className="rail-item" priority={2} />)}
      </div>
    </section>
  );
}

function ModelTile({ r, onOpen, onUse }: { r: RecipeView; onOpen: () => void; onUse: () => void }) {
  return (
    <div className={`mrail ${artOf(r.id, r.user_imported)}`}>
      <button className="mrail-media" onClick={onUse} title={T(`Mit ${r.name} erstellen`, `Create with ${r.name}`)}>
        <img className="mrail-art" src={modelArt(r.id, r.user_imported)} alt="" loading="lazy" draggable={false} />
        {modelVideo(r.id) && <SmartVideo src={modelVideo(r.id)} className="mrail-video" priority={2} />}
        <div className="mrail-scrim" />
        <span className={`mo-kind ${r.kind === "image" ? "img" : ""}`}>{r.kind === "image" ? T("Bild") : T("Video")}</span>
        <span className={`mo-state ${r.ready ? "ok" : ""}`}>{r.ready ? T("Bereit") : T("Setup nötig")}</span>
        <span className="mrail-name">{T(r.name)}</span>
      </button>
      <div className="mrail-info">
        <p className="muted small clamp">{T(r.tagline)}</p>
        <div className="row">
          <button className="btn btn-primary btn-sm" onClick={onUse}><IconSpark size={14} /> {" "}{T("Erstellen")}</button>
          <button className="btn btn-ghost btn-sm" onClick={onOpen}>{T("Details")}</button>
        </div>
      </div>
    </div>
  );
}

function RecentCard({ job, onClick }: { job: Job; onClick: () => void }) {
  const f = job.files[0];
  const isImg = isImageFile(f);
  const ar = job.width && job.height ? job.width / job.height : 9 / 16;
  return (
    <div className="rail-item recent-card" onClick={onClick}>
      <div className="recent-media" style={{ aspectRatio: ar < 1 ? "3 / 4" : "4 / 3" }}>
        {isImg ? <img src={assetUrl(f.path)} alt="" loading="lazy" /> : <SmartVideo src={assetUrl(f.path)} priority={2} />}
        <div className="pcard-scrim" />
        <span className="recent-kind">{isImg ? T("Bild") : T("Video")}</span>
        {job.preset && <PresetBadge badge={T("Preset")} />}
      </div>
      <div className="recent-info">
        <b>{T(job.recipe_name)}</b>
        <span className="muted tiny clamp">{T(visiblePrompt(job.prompt)) || "(ohne Prompt)"}</span>
        <span className="muted tiny">{modeLabel(job.mode)} · {job.width}×{job.height}{!isImg && job.duration_ms ? ` · ${fmtDur(job.duration_ms)}` : ""}</span>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- job detail */
function JobDetail({ job, onClose, onRemake, onGallery }: { job: Job; onClose: () => void; onRemake: () => void; onGallery: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  const f = job.files[0];
  const isImg = f && isImageFile(f);
  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="pd-card">
        <button className="icon-btn pd-close" onClick={onClose} title={T("Schließen")}><IconX /></button>
        <div className={`pd-media ${isImg ? "is-img" : ""}`}>
          {f ? (isImg
            ? <img className="jd-img" src={assetUrl(f.path)} alt={T(visiblePrompt(job.prompt))} />
            : <ResultPlayer src={assetUrl(f.path)} />)
            : <div className="pcard-noimg"><IconPlay size={22} /></div>}
        </div>
        <div className="pd-side">
          <span className="pd-cat">{isImg ? T("Bild") : T("Video")} · {modeLabel(job.mode)}</span>
          <h2 className="pd-title">{T(job.recipe_name)}</h2>
          <div className="pd-label">{T("Prompt")}</div>
          <p className="pd-prompt">{T(visiblePrompt(job.prompt)) || "–"}</p>
          <div className="pd-chips">
            <span className="rp-chip">{job.aspect}</span>
            <span className="rp-chip">{job.width}×{job.height}</span>
            {!isImg && <span className="rp-chip">{job.duration.toLocaleString("de-DE")} {" "}{T("s")}</span>}
            <span className="rp-chip">{T("Seed")}{" "}{job.seed}</span>
          </div>
          <div className="pd-actions">
            <button className="gen-btn" onClick={onRemake}><IconSpark size={17} /> {" "}{T("Nachmachen")}</button>
            <div className="row wrap">
              <button className="btn btn-ghost btn-sm" onClick={onGallery}>{T("Zur Galerie")}</button>
              {f && <button className="btn btn-ghost btn-sm" onClick={() => void api.openExternal(f.path)}>{T("Datei öffnen")}</button>}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
