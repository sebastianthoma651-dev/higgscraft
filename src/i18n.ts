/* Language handling. The UI source text is German; T(de) looks the string up in the English
   dictionary (keyed by the German text) unless the language is "de". Default language: English. */
import EN from "./i18n_en.json";

export type Lang = "en" | "de";

let lang: Lang = "en";
const listeners = new Set<() => void>();

export function getLang(): Lang {
  return lang;
}

export function setLang(l: string | null | undefined) {
  const n: Lang = l === "de" ? "de" : "en";
  if (n === lang) return;
  lang = n;
  document.documentElement.lang = n;
  listeners.forEach((f) => f());
}

export function onLang(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

const UI = (EN as Record<string, Record<string, string>>).ui ?? {};
const BE = (EN as Record<string, Record<string, string>>).backend ?? {};

/** Translate a UI string. `de` is the German source text, `en` an optional explicit English text. */
export function T(de: string, en?: string): string {
  if (lang === "de") return de;
  return en ?? UI[de] ?? de;
}

/* ---- backend messages: German templates with {} / {:.1} / {:.2} placeholders ---- */
type Rule = { re: RegExp; parts: string[] };
let rules: Rule[] | null = null;

function buildRules(): Rule[] {
  const out: Rule[] = [];
  for (const [src, dst] of Object.entries(BE)) {
    const parts = dst.split(/\{[^{}]*\}/);
    let rx = "";
    src.split(/(\{[^{}]*\})/).forEach((tok, i) => {
      if (i % 2 === 1) rx += "(.+?)";
      else rx += tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    });
    try {
      out.push({ re: new RegExp("^" + rx + "$"), parts });
    } catch {
      /* skip malformed rule */
    }
  }
  // longest templates first so specific messages win over generic ones
  out.sort((a, b) => b.re.source.length - a.re.source.length);
  return out;
}

/** Translate a message coming from the Rust backend (returns it unchanged in German mode). */
export function TB(msg: string): string {
  if (lang === "de" || !msg) return msg;
  if (!rules) rules = buildRules();
  const m = msg.match(/^(.+?)(\n[\s\S]*)$/);
  const head = m ? m[1] : msg;
  const tail = m ? m[2] : "";
  for (const r of rules) {
    const x = head.match(r.re);
    if (x) {
      let s = r.parts[0];
      for (let i = 1; i < r.parts.length; i++) s += (x[i] ?? "") + r.parts[i];
      return s + tail;
    }
  }
  return msg;
}

/** Error message from an invoke() rejection: strip the Tauri prefix and translate. */
export function errText(e: unknown): string {
  const s = typeof e === "string" ? e : e instanceof Error ? e.message : String(e);
  return TB(s);
}
