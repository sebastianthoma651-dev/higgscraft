import React, { useMemo, useState } from "react";
import { assetUrl, Preset, RecipeView } from "./api";
import { IconCheck, IconPlay, IconSpark, IconX, Modal } from "./ui";
import { ResultPlayer, SmartVideo } from "./video";
import { pending } from "./recipe";

import { T } from "./i18n";

export function requestRemake(p: Preset) { pending.remake = p.id; }

export const PRESET_CATEGORIES = ["Effekte", "Kamerabewegungen", "Stile"];

/** A preset is a prompt modifier: lead (before the user's scene), tail (camera/effect/sound after it).
 *  The example prompt = lead + example scene + tail, written as LTX-2.5 prose. */
const endSentence = (s: string) => {
  const t = s.trim().replace(/[,;:\s]+$/, "");
  return !t || /[.!?"]$/.test(t) ? t : t + ".";
};
export function joinParts(parts: (string | null | undefined)[]): string {
  return parts.map((x) => (x ?? "").trim()).filter(Boolean).map(endSentence).join(" ");
}
export const presetTail = (p: Preset) => ((p.extra as { tail?: string } | null | undefined)?.tail ?? "");
export const hasPresetParts = (p: Preset) => !!(p.extra && typeof p.extra === "object" && "tail" in p.extra);
export const fullPresetPrompt = (p: Preset) =>
  hasPresetParts(p) ? joinParts([p.prompt_prefix, p.scene, presetTail(p)]) : (p.append_prompt ? p.prompt_prefix + (p.scene ?? "") : p.prompt_prefix);
/** Wraps the user's own scene text into the preset: lead + text + tail. */
export const applyPresetText = (p: Preset, text: string) =>
  hasPresetParts(p) ? joinParts([p.prompt_prefix, text.replace(/[.\s]+$/, ""), presetTail(p)]) : p.prompt_prefix + text.trimStart();
/** Removes the preset's lead and tail again (used when the user edits a preset-filled prompt). */
export function stripPreset(p: Preset, text: string): string {
  if (!hasPresetParts(p)) return text;
  let t = text.trim();
  const lead = (p.prompt_prefix ?? "").trim();
  if (lead && t.toLowerCase().startsWith(lead.toLowerCase())) t = t.slice(lead.length).trim();
  const tail = presetTail(p).trim();
  if (tail && t.toLowerCase().endsWith(tail.toLowerCase())) t = t.slice(0, t.length - tail.length).trim();
  return t.replace(/^[.\s]+/, "");
}

export function PresetBadge({ badge }: { badge?: string | null }) {
  if (!badge) return null;
  const cls = badge === "NEU" ? "neu" : badge === "TOP" ? "top" : "preset";
  return <span className={`pbadge ${cls}`}>{T(badge)}</span>;
}

/** Large 9:16 card that plays its clip while visible. */
export function PresetCard({ p, selected, onClick, onInfo, className = "", priority = 1, showText = true }: {
  p: Preset; selected?: boolean; onClick?: () => void; onInfo?: () => void; className?: string; priority?: number; showText?: boolean;
}) {
  return (
    <div className={`pcard ${selected ? "on" : ""} ${className}`}>
      <button className="pcard-btn" onClick={onClick} title={T(p.subtitle || p.title)} type="button">
        <div className="pcard-media">
          {p.preview_path
            ? <SmartVideo src={assetUrl(p.preview_path)} className="pcard-video" priority={priority} />
            : <div className="pcard-noimg"><IconPlay size={22} /></div>}
          <div className="pcard-scrim" />
          <PresetBadge badge={p.badge} />
          {selected && <span className="pcard-check"><IconCheck size={12} /></span>}
          {showText && (
            <div className="pcard-text">
              <span className="pcard-title">{T(p.title)}</span>
              {p.subtitle && <span className="pcard-sub">{T(p.subtitle)}</span>}
            </div>
          )}
        </div>
      </button>
      {onInfo && <button className="pcard-info" type="button" onClick={onInfo} title="Details ansehen"><IconSpark size={13} /></button>}
    </div>
  );
}

/** Full preset browser: category tabs + search + playing cards. */
export function PresetBrowser({ presets, onClose, onPick, onInfo, initialCategory = T("Alle") }: {
  presets: Preset[]; onClose: () => void; onPick: (p: Preset) => void; onInfo?: (p: Preset) => void; initialCategory?: string;
}) {
  const [cat, setCat] = useState(initialCategory);
  const [q, setQ] = useState("");
  const cats = [T("Alle"), ...PRESET_CATEGORIES];
  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return presets.filter((p) => (cat === "Alle" || p.category === cat)
      && (!needle || `${p.title} ${p.subtitle ?? ""} ${p.scene ?? ""} ${p.category}`.toLowerCase().includes(needle)));
  }, [presets, cat, q]);
  return (
    <Modal title={T("Presets")} onClose={onClose} wide>
      <div className="pb-tools">
        <div className="seg">
          {cats.map((c) => <button key={c} className={`seg-btn ${cat === c ? "active" : ""}`} onClick={() => setCat(c)}>{c}</button>)}
        </div>
        <input className="input pb-search" placeholder="Presets durchsuchen …" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      </div>
      {list.length === 0 ? (
        <p className="muted" style={{ padding: "24px 0" }}>{T("Keine Presets gefunden.")}</p>
      ) : (
        <div className="pb-grid">
          {list.map((p, i) => (
            <PresetCard key={p.id} p={p} priority={i < 6 ? 2 : 1} onClick={() => onPick(p)} onInfo={onInfo ? () => onInfo(p) : undefined} />
          ))}
        </div>
      )}
    </Modal>
  );
}

/** Detail view of one preset clip with "Nachmachen". */
export function PresetDetail({ p, recipes, onClose, onRemake }: { p: Preset; recipes: RecipeView[]; onClose: () => void; onRemake: () => void }) {
  const recipe = recipes.find((r) => r.id === p.recipe_id);
  const full = fullPresetPrompt(p);
  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="pd-card">
        <button className="icon-btn pd-close" onClick={onClose} title={T("Schließen")}><IconX /></button>
        <div className="pd-media">
          {p.preview_path
            ? <ResultPlayer src={assetUrl(p.preview_path)} />
            : <div className="pcard-noimg"><IconPlay size={22} /></div>}
        </div>
        <div className="pd-side">
          <div className="row" style={{ gap: 8 }}>
            <span className="pd-cat">{T(p.category)}</span>
            <PresetBadge badge={p.badge} />
          </div>
          <h2 className="pd-title">{T(p.title)}</h2>
          {p.subtitle && <p className="pd-sub">{T(p.subtitle)}</p>}
          <div className="pd-label">{T("Prompt")}</div>
          <p className="pd-prompt">{full}</p>
          <div className="pd-chips">
            <span className="rp-chip">{recipe?.name ?? p.recipe_id ?? T("Modell")}</span>
            <span className="rp-chip">{T(p.category)}</span>
          </div>
          <div className="pd-actions">
            <button className="gen-btn" onClick={onRemake}><IconSpark size={17} /> {" "}{T("Nachmachen")}</button>
            <p className="muted small">{T("Lädt den Beispiel-Prompt ins Video-Studio. Bildformat, Auflösung und Länge bleiben wie eingestellt.")}</p>
          </div>
        </div>
      </div>
    </div>
  );
}


