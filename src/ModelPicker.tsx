import React, { useEffect, useState } from "react";
import { RecipeView, VariantView } from "./api";
import { IconChevron, IconPlus, IconWarning, IconX } from "./ui";
import { artOf, modelArt, modelVideo, pickVariant, variantReady, variantSupports } from "./recipe";
import { SmartVideo } from "./video";

import { T } from "./i18n";

/** Full-width model card with looping video; opens a visual overlay with one card per model. */
export function ModelPicker({ recipes, recipe, variant, mode, onPick, onModels, kindLabel, hint }: {
  recipes: RecipeView[]; recipe?: RecipeView; variant?: VariantView; mode: string;
  onPick: (r: RecipeView, v?: VariantView) => void; onModels: () => void; kindLabel?: string; hint?: string;
}) {
  const [open, setOpen] = useState(false);
  const ok = variant && variantReady(variant) && variantSupports(variant, mode);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open]);
  return (
    <>
      <button className={`model-card ${open ? "open" : ""}`} onClick={() => setOpen(true)} type="button">
        <div className={`model-art ${artOf(recipe?.id, recipe?.user_imported)}`}>
          {modelVideo(recipe?.id) && <SmartVideo src={modelVideo(recipe?.id)} className="model-art-video" priority={2} enabled={!open} />}
          <span className="model-art-name">{recipe ? T(recipe.name) : T("Modell wählen")}</span>
          <span className="model-art-sub">{variant ? T(variant.label) : hint ?? ""}</span>
        </div>
        <div className="model-card-row">
          <span className="muted">{kindLabel ?? T("Modell")}</span>
          <b>{recipe ? T(recipe.name) : "–"}</b>
          {!ok && <IconWarning size={14} className="warn-text" />}
          <IconChevron size={15} />
        </div>
      </button>

      {open && (
        <div className="mo-back" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="mo-panel">
            <div className="mo-head">
              <div>
                <h3>{T("Modell wählen")}</h3>
                <p className="muted small">{T("Ein Klick wechselt das Modell. Nicht geladene Modelle zeigen, was fehlt.")}</p>
              </div>
              <button className="icon-btn" onClick={() => setOpen(false)} title={T("Schließen")}><IconX /></button>
            </div>
            <div className="mo-grid">
              {recipes.map((r) => {
                const v = pickVariant(r, mode);
                const ready = r.variants.some((x) => variantReady(x));
                const sel = recipe?.id === r.id;
                return (
                  <button
                    key={r.id} type="button" className={`mo-tile ${sel ? "sel" : ""} ${ready ? "" : "notready"}`}
                    onClick={() => { onPick(r, v); setOpen(false); }}
                  >
                    <div className={`mo-media ${artOf(r.id, r.user_imported)}`}>
                      <img className="mo-art" src={modelArt(r.id, r.user_imported)} alt="" loading="lazy" draggable={false} />
                      {modelVideo(r.id)
                        ? <SmartVideo src={modelVideo(r.id)} className="mo-video" priority={3} />
                        : <div className="mo-video mo-video-art" />}
                      <div className="mo-scrim" />
                      <span className={`mo-kind ${r.kind === "image" ? "img" : ""}`}>{r.kind === "image" ? T("Bild") : T("Video")}</span>
                      <span className={`mo-state ${ready ? "ok" : ""}`}>{ready ? T("Bereit") : T("Setup nötig")}</span>
                      {sel && <span className="mo-sel">{T("Ausgewählt")}</span>}
                      <span className="mo-name">{T(r.name)}</span>
                    </div>
                    <div className="mo-info">
                      <span className="mo-tagline clamp">{T(r.tagline)}</span>
                      <span className="muted tiny">{v ? T(v.label) : "–"} · {v ? v.modes.map((m) => m.replace(/-/g, " ")).join(", ") : ""}</span>
                    </div>
                  </button>
                );
              })}
            </div>
            <div className="mo-foot">
              <button className="btn btn-ghost btn-sm" onClick={() => { setOpen(false); onModels(); }}><IconPlus size={15} /> {" "}{T("Modelle verwalten")}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
