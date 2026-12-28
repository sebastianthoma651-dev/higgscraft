import { FULL_MODE, InputRef, RecipeView, VariantView } from "./api";

export const variantReady = (v: VariantView) => v.status === "ready" && v.nodes_missing.length === 0;
export const variantSupports = (v: VariantView, mode: string) => v.modes.includes(FULL_MODE[mode] ?? mode);
/** True when nothing extra is missing for this mode (e.g. the reference LoRA / plugin of LTX 2.5). */
export const modeReady = (r: RecipeView, mode: string) => {
  const m = r.mode_missing?.[FULL_MODE[mode] ?? mode];
  return !m || (m.files.length === 0 && m.nodes.length === 0);
};
/** Number of reference inputs a recipe accepts for pictures / videos / audio in "ref" mode. */
export const refCaps = (r: RecipeView) => r.ref_caps ?? { images: 6, videos: 3, audios: 2 };

export function pickVariant(r: RecipeView, mode: string): VariantView | undefined {
  const ok = r.variants.filter((v) => variantSupports(v, mode) && variantReady(v));
  return ok.find((v) => v.recommended) ?? ok.find((v) => v.fits) ?? ok[0] ?? r.variants.find((v) => variantSupports(v, mode));
}

export function snap(v: number) { return Math.max(64, Math.round(v / 32) * 32); }
export function dimsFor(mp: number, aspect: string): [number, number] {
  const [aw, ah] = aspect === "9:16" ? [9, 16] : aspect === "1:1" ? [1, 1] : aspect === "4:3" ? [4, 3] : aspect === "3:4" ? [3, 4]
    : aspect === "3:2" ? [3, 2] : aspect === "2:3" ? [2, 3] : aspect === "4:5" ? [4, 5] : aspect === "5:4" ? [5, 4] : [16, 9];
  const px = mp * 1_000_000;
  const h = Math.sqrt(px / (aw / ah));
  return [snap(h * aw / ah), snap(h)];
}

export const ART: Record<string, string> = {
  "ltx-2.5-distilled": "art-ltx",
  "minimax-h3": "art-h3",
  "pika-h3-flex": "art-pika",
  "z-image-turbo": "art-zimg",
  "flux2-klein": "art-flux2",
  "flux2-klein-base": "art-flux2base",
  "krea-2-turbo": "art-krea2",
  "sdxl-base": "art-sdxl",
};
export const artOf = (id: string | undefined, userImported?: boolean) => (userImported ? "art-user" : (id && ART[id]) || "art-user");

/** Short looping clip shown on the model card / model overlay. Files live in public/hero. */
export const MODEL_VIDEO: Record<string, string> = {
  "ltx-2.5-distilled": "/hero/time-freeze.mp4",
  "minimax-h3": "/hero/portal.mp4",
  "pika-h3-flex": "/hero/explosion.mp4",
  "z-image-turbo": "/hero/anime.mp4",
};
export const modelVideo = (id: string | undefined) => (id && MODEL_VIDEO[id]) || "";

/** Still artwork per model, shown while no clip is available yet. Files live in public/art. */
export const MODEL_ART: Record<string, string> = {
  "ltx-2.5-distilled": "/art/ltx.jpg",
  "minimax-h3": "/art/h3.jpg",
  "pika-h3-flex": "/art/pika.jpg",
  "z-image-turbo": "/art/zimg.jpg",
  "flux2-klein": "/art/flux2.jpg",
  "flux2-klein-base": "/art/flux2base.jpg",
  "krea-2-turbo": "/art/krea2.jpg",
  "sdxl-base": "/art/sdxl.jpg",
};
export const modelArt = (id: string | undefined, userImported?: boolean) => (userImported ? "/art/user.jpg" : (id && MODEL_ART[id]) || "/art/user.jpg");

export function heroSrc(hero: string | null | undefined): string {
  if (!hero) return "";
  if (hero.startsWith("/") || hero.startsWith("http")) return hero;
  return "/hero/" + hero;
}

export const aspectLabel = (a: string) =>
  a === "16:9" ? "Querformat" : a === "9:16" ? "Hochformat" : a === "1:1" ? "Quadrat" : a;

/** Hand-off between screens ("Als Startbild für Video", "Als Referenz"). Consumed once by the target screen. */
export const handoff: { startImage: InputRef | null; refImages: InputRef[] } = { startImage: null, refImages: [] };

/** Hidden prompt wrapper of the character-sheet mode: sent to the model, never shown in the UI. */
export const CHARACTER_SHEET_PROMPT = "Create a photorealistic character reference sheet of the exact person in the reference image. Keep the face, hair, skin details, body proportions, clothing and accessories identical in every view. Layout on one wide canvas with a plain light grey background: Top row: four full-body views, head to toe, same height and same scale: front, three-quarter, side profile, back. Relaxed standing pose, arms slightly away from the body. Bottom row: four head close-ups: front neutral, side profile, smiling, surprised.\nSoft even studio lighting, sharp focus, real photograph look with natural skin texture. No text, no labels, no extra people, no changes to the outfit.";
/** Prompt text as shown in job lists/details (the character-sheet wrapper is replaced by its mode name). */
export const visiblePrompt = (p: string | null | undefined) => (p === CHARACTER_SHEET_PROMPT ? "Charakterbogen" : (p ?? ""));

/** Pending "Nachmachen" request consumed once when the target screen mounts. */
export const pending: {
  remake: string | null; reuseJob: unknown | null; imageReuseJob: unknown | null;
  screenMode: { screen: "video" | "image"; mode: string } | null;
  pickModel: { screen: "video" | "image"; recipeId: string } | null;
} = { remake: null, reuseJob: null, imageReuseJob: null, screenMode: null, pickModel: null };
