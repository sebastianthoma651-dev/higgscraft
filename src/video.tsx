import React, { useEffect, useRef, useState } from "react";
import { IconPause, IconPlay } from "./ui";

import { T } from "./i18n";

/* ================================================================ global playback manager
   Only videos that are visible on screen play (top-most visible first, capped), everything else is paused.
   While a generation is running all preview videos pause (setPreviewsPaused). Reduced motion = never autoplay. */
type Entry = { el: HTMLVideoElement; ratio: number; priority: number; enabled: boolean };
const entries = new Set<Entry>();
const byEl = new Map<HTMLVideoElement, Entry>();
let pausedAll = false;
let timer: number | null = null;
let io: IntersectionObserver | null = null;
const pauseListeners = new Set<(p: boolean) => void>();
const MAX_PLAYING = 6;
const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function isPreviewsPaused() { return pausedAll; }
export function onPreviewsPaused(fn: (p: boolean) => void) { pauseListeners.add(fn); return () => { pauseListeners.delete(fn); }; }
export function setPreviewsPaused(p: boolean) {
  if (pausedAll === p) return;
  pausedAll = p;
  schedule();
  pauseListeners.forEach((fn) => fn(p));
}

function schedule() {
  if (timer != null) return;
  timer = window.setTimeout(() => { timer = null; run(); }, 70);
}

function run() {
  const cands = [...entries].filter((e) => e.enabled && e.ratio >= 0.2 && e.el.isConnected);
  const want = new Set<HTMLVideoElement>();
  if (!pausedAll && !reduced) {
    cands.sort((a, b) => (b.priority - a.priority) || (b.ratio - a.ratio));
    for (const e of cands.slice(0, MAX_PLAYING)) want.add(e.el);
  }
  for (const e of entries) {
    if (want.has(e.el)) {
      if (e.el.paused) { const p = e.el.play(); if (p) p.catch(() => { /* autoplay blocked or not loaded yet */ }); }
    } else if (!e.el.paused) {
      e.el.pause();
    }
  }
}

function register(entry: Entry) {
  entries.add(entry);
  byEl.set(entry.el, entry);
  if (!io) {
    io = new IntersectionObserver((list) => {
      for (const it of list) {
        const e = byEl.get(it.target as HTMLVideoElement);
        if (e) e.ratio = it.isIntersecting ? it.intersectionRatio : 0;
      }
      schedule();
    }, { threshold: [0, 0.2, 0.5, 0.8, 1] });
  }
  io.observe(entry.el);
  schedule();
}

function unregister(entry: Entry) {
  entries.delete(entry);
  byEl.delete(entry.el);
  io?.unobserve(entry.el);
  entry.el.pause();
  schedule();
}

/** A <video> that plays muted+looping while visible and pauses when scrolled away or while generating. */
export function SmartVideo({ src, className, style, priority = 1, enabled = true, onClick, poster }: {
  src: string; className?: string; style?: React.CSSProperties; priority?: number; enabled?: boolean; onClick?: (e: React.MouseEvent) => void; poster?: string;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const entryRef = useRef<Entry | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !src) return;
    el.muted = true;
    const entry: Entry = { el, ratio: 0, priority, enabled };
    entryRef.current = entry;
    const onReady = () => schedule();
    el.addEventListener("loadeddata", onReady);
    el.addEventListener("canplay", onReady);
    register(entry);
    return () => {
      el.removeEventListener("loadeddata", onReady);
      el.removeEventListener("canplay", onReady);
      unregister(entry);
      entryRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);
  useEffect(() => {
    if (entryRef.current) { entryRef.current.enabled = enabled; entryRef.current.priority = priority; schedule(); }
  }, [enabled, priority]);
  if (!src) return null;
  return <video ref={ref} className={className} style={style} src={src} muted loop playsInline preload="metadata" poster={poster || undefined} onClick={onClick} />;
}

/* ================================================================ result player
   Autoplaying, looping, sound off. No native controls – minimal own controls appear on hover/focus.
   A blurred copy of the clip fills the area around it. */
export function ResultPlayer({ src, className = "", badge }: { src: string; className?: string; badge?: React.ReactNode }) {
  const wrap = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLVideoElement>(null);
  const bg = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(true);
  const [muted, setMuted] = useState(true);
  const [t, setT] = useState(0);
  const [dur, setDur] = useState(0);

  useEffect(() => {
    setT(0); setDur(0); setPlaying(true);
    const el = main.current; const b = bg.current;
    if (!el) return;
    el.muted = muted;
    if (!isPreviewsPaused()) { void el.play().catch(() => {}); const p = b?.play(); if (p) p.catch(() => {}); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);

  useEffect(() => onPreviewsPaused((p) => {
    const el = main.current; const b = bg.current;
    if (!el) return;
    if (p) { el.pause(); b?.pause(); }
    else { void el.play().catch(() => {}); const pr = b?.play(); if (pr) pr.catch(() => {}); }
  }), []);

  const syncBg = () => {
    const el = main.current; const b = bg.current;
    if (el && b && Math.abs(b.currentTime - el.currentTime) > 0.35) { try { b.currentTime = el.currentTime; } catch { /* not seekable yet */ } }
  };
  const toggle = () => {
    const el = main.current; const b = bg.current;
    if (!el) return;
    if (el.paused) { void el.play().catch(() => {}); const p = b?.play(); if (p) p.catch(() => {}); }
    else { el.pause(); b?.pause(); }
  };
  const seek = (v: number) => {
    const el = main.current; const b = bg.current;
    if (!el) return;
    el.currentTime = v; if (b) { try { b.currentTime = v; } catch { /* */ } }
    setT(v);
  };
  const toggleMute = () => {
    const el = main.current;
    if (!el) return;
    el.muted = !el.muted;
    setMuted(el.muted);
  };
  const fullscreen = () => {
    const w = wrap.current;
    if (!w) return;
    if (document.fullscreenElement === w) void document.exitFullscreen();
    else void w.requestFullscreen?.().catch(() => {});
  };
  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

  return (
    <div
      ref={wrap} className={`rp-wrap ${className}`} tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === " " || e.key === "k") { e.preventDefault(); toggle(); }
        else if (e.key === "m") toggleMute();
        else if (e.key === "f") fullscreen();
        else if (e.key === "ArrowRight") seek(Math.min(dur || 0, (main.current?.currentTime ?? 0) + 1));
        else if (e.key === "ArrowLeft") seek(Math.max(0, (main.current?.currentTime ?? 0) - 1));
      }}
    >
      <video ref={bg} className="rp-bg" src={src} muted loop playsInline preload="auto" aria-hidden tabIndex={-1} />
      <video
        ref={main} className="rp-main" src={src} muted loop playsInline preload="auto"
        onClick={toggle}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onLoadedMetadata={(e) => setDur(e.currentTarget.duration || 0)}
        onDurationChange={(e) => setDur(e.currentTarget.duration || 0)}
        onTimeUpdate={(e) => { setT(e.currentTarget.currentTime); syncBg(); }}
      />
      {badge && <div className="rp-badge">{badge}</div>}
      <div className="rp-ctl" onMouseDown={(e) => e.stopPropagation()}>
        <button className="rp-ctl-btn" onClick={toggle} title={playing ? "Pause (Leertaste)" : "Abspielen (Leertaste)"}>
          {playing ? <IconPause size={16} /> : <IconPlay size={16} />}
        </button>
        <span className="rp-ctl-time">{fmt(t)}</span>
        <input
          className="rp-ctl-range" type="range" min={0} max={dur || 0} step={0.05} value={Math.min(t, dur || 0)}
          onChange={(e) => seek(Number(e.target.value))} aria-label="Zeitleiste"
        />
        <span className="rp-ctl-time">{fmt(dur)}</span>
        <button className={`rp-ctl-btn ${muted ? "" : "on"}`} onClick={toggleMute} title={muted ? "Ton an" : T("Ton aus")}>
          {muted ? <IconMute size={16} /> : <IconVol size={16} />}
        </button>
        <button className="rp-ctl-btn" onClick={fullscreen} title="Vollbild">
          <IconFull size={16} />
        </button>
      </div>
    </div>
  );
}

const IconMute = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" /><path d="M16 9.5l5 5M21 9.5l-5 5" /></svg>
);
const IconVol = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" /><path d="M15.5 9a4.2 4.2 0 010 6M18 6.5a7.6 7.6 0 010 11" /></svg>
);
const IconFull = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>
);

/* ================================================================ live preview channel (ComfyUI binary preview frames) */
const previewListeners = new Set<(d: string) => void>();
export function onPreview(fn: (d: string) => void) { previewListeners.add(fn); return () => { previewListeners.delete(fn); }; }
export function emitPreview(d: string) { previewListeners.forEach((f) => f(d)); }

export function useJobPreview(jobId: string | undefined): { data: string; ts: number } | null {
  const [p, setP] = useState<{ data: string; ts: number } | null>(null);
  useEffect(() => {
    setP(null);
    if (!jobId) return;
    return onPreview((data) => setP({ data, ts: Date.now() }));
  }, [jobId]);
  return p;
}

export function useNow(intervalMs = 500) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(t);
  }, [intervalMs]);
  return now;
}

export function fmtRemaining(sec: number): string {
  if (sec < 1) return T("gleich fertig", "almost done");
  if (sec < 60) return T(`noch ca. ${Math.ceil(sec)} s`, `about ${Math.ceil(sec)} s left`);
  return T(`noch ca. ${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")} min`, `about ${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")} min left`);
}
