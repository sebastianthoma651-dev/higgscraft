import io
p = r"C:\Users\sebas\Projects\filmwerk\src\screens\VideoScreen.tsx"
s = open(p, encoding="utf-8").read()


def rep(old, new, cnt=1):
    global s
    assert old in s, old[:80]
    s = s.replace(old, new, cnt)


# 1. module helpers
rep('''export function expandRefMentions(text: string): string {''', '''/** Prompt text with "@image1" / "@video2" / "@audio1" reference mentions highlighted. */
export function renderPromptHighlight(text: string): React.ReactNode {
  const parts = text.split(/(@(?:image|video|audio)\\d+)/gi);
  return parts.map((part, i) => (/^@(?:image|video|audio)\\d+$/i.test(part) ? <span key={i} className="mention-chip">{part}</span> : part));
}
/** Appends a reference mention like "@image2" to the prompt unless it is already there. */
export function addRefMention(prompt: string, kind: "image" | "video" | "audio", n: number): string {
  if (new RegExp(`@${kind}${n}(?!\\\\d)`, "i").test(prompt)) return prompt;
  const token = `@${kind}${n}`;
  const trimmed = prompt.replace(/\\s+$/, "");
  return trimmed ? `${trimmed} ${token} ` : `${token} `;
}
/** Removes the mention of a removed reference and renumbers the mentions of the ones after it. */
export function removeRefMention(prompt: string, kind: "image" | "video" | "audio", n: number): string {
  let out = prompt.replace(new RegExp(`@${kind}${n}(?!\\\\d)[ \\\\t]?`, "gi"), "");
  out = out.replace(new RegExp(`@(${kind})(\\\\d+)`, "gi"), (m, k: string, d: string) => (Number(d) > n ? `@${k}${Number(d) - 1}` : m));
  return out.replace(/[ \\t]{2,}/g, " ");
}

export function expandRefMentions(text: string): string {''')

# 2. refOptions tokens
rep('''    ...refImages.map((r, i) => ({ token: `@${T("Bild", "Image")} ${i + 1}`, label: `${T("Bild", "Image")} ${i + 1}`, kind: "image" as const, preview: r.preview || assetUrl(r.path) })),
    ...refVideos.map((r, i) => ({ token: `@Video ${i + 1}`, label: `Video ${i + 1}`, kind: "video" as const, preview: r.preview || assetUrl(r.path) })),
    ...refAudios.map((r, i) => ({ token: `@Audio ${i + 1}`, label: `Audio ${i + 1}`, kind: "audio" as const, preview: "" })),''', '''    ...refImages.map((r, i) => ({ token: `@image${i + 1}`, label: `${T("Bild", "Image")} ${i + 1}`, kind: "image" as const, preview: r.preview || assetUrl(r.path) })),
    ...refVideos.map((r, i) => ({ token: `@video${i + 1}`, label: `Video ${i + 1}`, kind: "video" as const, preview: r.preview || assetUrl(r.path) })),
    ...refAudios.map((r, i) => ({ token: `@audio${i + 1}`, label: `Audio ${i + 1}`, kind: "audio" as const, preview: "" })),''')

# 3. shared prompt sync helper + removeRef, placed after taRef declaration
rep('''  const taRef = useRef<HTMLTextAreaElement | null>(null);''', '''  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const hlRef = useRef<HTMLDivElement | null>(null);
  /** Applies a text change to the prompt (and to the user's own text when a preset wraps it). */
  const editPrompt = (fn: (p: string) => string) => {
    setPrompt(fn);
    const pid = presetIdRef.current;
    if (pid) {
      const p = presets.find((x) => x.id === pid);
      if (p) presetBaseRef.current = fn(presetBaseRef.current);
    }
  };
  const removeRef = (kind: "image" | "video" | "audio", i: number) => {
    if (kind === "image") setRefImages(refImages.filter((_, x) => x !== i));
    else if (kind === "video") setRefVideos(refVideos.filter((_, x) => x !== i));
    else setRefAudios(refAudios.filter((_, x) => x !== i));
    editPrompt((p) => removeRefMention(p, kind, i + 1));
  };''')

# 4. addPaths ref-mode mentions
rep('''      if (imgs.length && caps.images > 0) setRefImages((l) => [...l, ...imgs.map(mk)].slice(0, caps.images));
      if (vids.length && caps.videos > 0) setRefVideos((l) => [...l, ...vids.map(mk)].slice(0, caps.videos));
      if (auds.length && caps.audios > 0) setRefAudios((l) => [...l, ...auds.map(mk)].slice(0, caps.audios));''', '''      if (imgs.length && caps.images > 0) {
        const added = imgs.slice(0, Math.max(0, caps.images - refImages.length));
        setRefImages((l) => [...l, ...imgs.map(mk)].slice(0, caps.images));
        added.forEach((_, i) => editPrompt((p) => addRefMention(p, "image", refImages.length + i + 1)));
      }
      if (vids.length && caps.videos > 0) {
        const added = vids.slice(0, Math.max(0, caps.videos - refVideos.length));
        setRefVideos((l) => [...l, ...vids.map(mk)].slice(0, caps.videos));
        added.forEach((_, i) => editPrompt((p) => addRefMention(p, "video", refVideos.length + i + 1)));
      }
      if (auds.length && caps.audios > 0) {
        const added = auds.slice(0, Math.max(0, caps.audios - refAudios.length));
        setRefAudios((l) => [...l, ...auds.map(mk)].slice(0, caps.audios));
        added.forEach((_, i) => editPrompt((p) => addRefMention(p, "audio", refAudios.length + i + 1)));
      }''')
rep('''  }, [mode, image, lastFrame, toast, recipe, refImages, refAudios]);''', '''  }, [mode, image, lastFrame, toast, recipe, refImages, refVideos, refAudios]);''')

# 5. toggleRef add/remove mentions
rep('''    if (list.some((x) => key(x) === key(ref))) { setList(list.filter((x) => key(x) !== key(ref))); return; }''', '''    const existing = list.findIndex((x) => key(x) === key(ref));
    if (existing >= 0) {
      setList(list.filter((_, i) => i !== existing));
      editPrompt((p) => removeRefMention(p, kind, existing + 1));
      return;
    }''')
rep('''    setList([...list, ref]);
  };''', '''    setList([...list, ref]);
    editPrompt((p) => addRefMention(p, kind, list.length + 1));
  };''')

# presetIdRef (keeps editPrompt closures current)
rep('''  const presetBaseRef = useRef("");''', '''  const presetBaseRef = useRef("");
  const presetIdRef = useRef<string | null>(null);
  presetIdRef.current = presetId;''')

# 6. RefBox removeAt uses removeRef
rep('''          const removeAt = (kind: "image" | "video" | "audio", i: number) =>
            kind === "image" ? setRefImages(refImages.filter((_, x) => x !== i)) : kind === "video" ? setRefVideos(refVideos.filter((_, x) => x !== i)) : setRefAudios(refAudios.filter((_, x) => x !== i));''', '''          const removeAt = (kind: "image" | "video" | "audio", i: number) => removeRef(kind, i);''')

# 7. prompt overlay markup
rep('''          <textarea
            id="fw-prompt"
            ref={taRef}
            value={prompt}''', '''          <div className="prompt-field">
            <div className="prompt-hl" aria-hidden="true" ref={hlRef}>{renderPromptHighlight(prompt)}{"\\u200b"}</div>
            <textarea
            id="fw-prompt"
            className="prompt-input"
            ref={taRef}
            value={prompt}''')
rep('''            onKeyDown={(e) => {
              if (mention && e.key === "Escape") { e.preventDefault(); setMention(null); return; }
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (canGenerate) void generate(); }
            }}
          />''', '''            onScroll={(e) => { if (hlRef.current) hlRef.current.scrollTop = e.currentTarget.scrollTop; }}
            onKeyDown={(e) => {
              if (mention && e.key === "Escape") { e.preventDefault(); setMention(null); return; }
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (canGenerate) void generate(); }
            }}
          />
          </div>''')
open(p, "w", encoding="utf-8").write(s)

p = r"C:\Users\sebas\Projects\filmwerk\src\styles.css"
s = open(p, encoding="utf-8").read()
old = '''.prompt-box textarea { width: 100%; background: transparent; border: 0; outline: none; resize: none; font-size: 13.5px; line-height: 1.55; color: var(--text); padding: 0; }
.prompt-box textarea::placeholder { color: #5a5e66; }'''
new = '''.prompt-box textarea { width: 100%; background: transparent; border: 0; outline: none; resize: none; font-size: 13.5px; line-height: 1.55; color: var(--text); padding: 0; }
.prompt-box textarea::placeholder { color: #5a5e66; }
/* mirrored layer under the prompt textarea so @image1 mentions get the accent gradient; textarea text stays transparent */
.prompt-field { position: relative; }
.prompt-hl, .prompt-box textarea.prompt-input { font-family: inherit; font-size: 13.5px; line-height: 1.55; letter-spacing: normal; white-space: pre-wrap; overflow-wrap: break-word; word-break: break-word; }
.prompt-hl { position: absolute; inset: 0; pointer-events: none; color: var(--text); overflow: hidden; z-index: 0; }
.prompt-box textarea.prompt-input { position: relative; z-index: 1; color: transparent; caret-color: var(--text); }
.prompt-box textarea.prompt-input::selection { background: rgba(214, 255, 63, 0.28); }
.mention-chip { background: linear-gradient(180deg, var(--accent-2), var(--accent)); color: var(--accent-ink); border-radius: 5px; box-shadow: 0 0 0 1px rgba(214, 255, 63, 0.35), 2px 0 10px -4px var(--accent-glow); }'''
assert old in s
s = s.replace(old, new, 1)
open(p, "w", encoding="utf-8").write(s)
print("ok")
