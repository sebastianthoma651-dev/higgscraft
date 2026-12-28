import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { T, TB } from "./i18n";

/* ---------------------------------------------------------------- icons */
type IconProps = { size?: number; className?: string };
const S = ({ size = 18, className, children }: IconProps & { children: React.ReactNode }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className={className}>{children}</svg>
);
export const IconVideo = (p: IconProps) => <S {...p}><rect x="2.5" y="5" width="14" height="14" rx="3" /><path d="M16.5 10l5-3v10l-5-3z" /></S>;
export const IconCube = (p: IconProps) => <S {...p}><path d="M12 2.5l8.5 4.7v9.6L12 21.5l-8.5-4.7V7.2z" /><path d="M12 12l8.5-4.8M12 12v9.5M12 12L3.5 7.2" /></S>;
export const IconGrid = (p: IconProps) => <S {...p}><rect x="3" y="3" width="7.5" height="7.5" rx="2" /><rect x="13.5" y="3" width="7.5" height="7.5" rx="2" /><rect x="3" y="13.5" width="7.5" height="7.5" rx="2" /><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2" /></S>;
export const IconQueue = (p: IconProps) => <S {...p}><path d="M4 6h16M4 12h16M4 18h10" /></S>;
export const IconGear = (p: IconProps) => <S {...p}><circle cx="12" cy="12" r="3.2" /><path d="M19.4 15a1.7 1.7 0 00.34 1.87l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.7 1.7 0 00-1.87-.34 1.7 1.7 0 00-1 1.55V21a2 2 0 11-4 0v-.09a1.7 1.7 0 00-1.1-1.55 1.7 1.7 0 00-1.87.34l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.7 1.7 0 00.34-1.87 1.7 1.7 0 00-1.55-1H3a2 2 0 110-4h.09a1.7 1.7 0 001.55-1.1 1.7 1.7 0 00-.34-1.87l-.06-.06a2 2 0 112.83-2.83l.06.06a1.7 1.7 0 001.87.34h.02a1.7 1.7 0 001-1.55V3a2 2 0 114 0v.09a1.7 1.7 0 001 1.55 1.7 1.7 0 001.87-.34l.06-.06a2 2 0 112.83 2.83l-.06.06a1.7 1.7 0 00-.34 1.87v.02a1.7 1.7 0 001.55 1H21a2 2 0 110 4h-.09a1.7 1.7 0 00-1.55 1z" /></S>;
export const IconPlay = (p: IconProps) => <S {...p}><path d="M7 4.5l12 7.5-12 7.5z" fill="currentColor" stroke="none" /></S>;
export const IconSpark = (p: IconProps) => <S {...p}><path d="M12 2.5l1.9 5.6 5.6 1.9-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.9z" /><path d="M19 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" /></S>;
export const IconDownload = (p: IconProps) => <S {...p}><path d="M12 3v12m0 0l-4.5-4.5M12 15l4.5-4.5M4 19.5h16" /></S>;
export const IconCheck = (p: IconProps) => <S {...p}><path d="M4.5 12.5l5 5 10-11" /></S>;
export const IconX = (p: IconProps) => <S {...p}><path d="M6 6l12 12M18 6L6 18" /></S>;
export const IconPlus = (p: IconProps) => <S {...p}><path d="M12 5v14M5 12h14" /></S>;
export const IconImage = (p: IconProps) => <S {...p}><rect x="3" y="4" width="18" height="16" rx="3" /><circle cx="8.5" cy="9.5" r="1.6" /><path d="M21 16l-5-5-8 8" /></S>;
export const IconTrash = (p: IconProps) => <S {...p}><path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5" /></S>;
export const IconFolder = (p: IconProps) => <S {...p}><path d="M3 6.5a2 2 0 012-2h4l2 2.5h8a2 2 0 012 2V18a2 2 0 01-2 2H5a2 2 0 01-2-2z" /></S>;
export const IconExternal = (p: IconProps) => <S {...p}><path d="M14 4h6v6M20 4l-9 9M18 14v4.5a1.5 1.5 0 01-1.5 1.5h-11A1.5 1.5 0 014 18.5v-11A1.5 1.5 0 015.5 6H10" /></S>;
export const IconRefresh = (p: IconProps) => <S {...p}><path d="M20 11a8 8 0 00-14.5-4M4 4v4h4M4 13a8 8 0 0014.5 4M20 20v-4h-4" /></S>;
export const IconCompare = (p: IconProps) => <S {...p}><rect x="3" y="5" width="7.5" height="14" rx="2" /><rect x="13.5" y="5" width="7.5" height="14" rx="2" /></S>;
export const IconChevron = (p: IconProps) => <S {...p}><path d="M6 9l6 6 6-6" /></S>;
export const IconPause = (p: IconProps) => <S {...p}><path d="M8 5v14M16 5v14" /></S>;
export const IconStop = (p: IconProps) => <S {...p}><rect x="6" y="6" width="12" height="12" rx="2" /></S>;
export const IconWarning = (p: IconProps) => <S {...p}><path d="M12 3.5l9.5 16.5h-19z" /><path d="M12 10v4.5M12 17.3v.2" /></S>;
export const IconCopy = (p: IconProps) => <S {...p}><rect x="8.5" y="8.5" width="12" height="12" rx="2.5" /><path d="M15.5 8.5V6a2.5 2.5 0 00-2.5-2.5H6A2.5 2.5 0 003.5 6v7A2.5 2.5 0 006 15.5h2.5" /></S>;
export const IconUpload = (p: IconProps) => <S {...p}><path d="M12 16V4m0 0l-4.5 4.5M12 4l4.5 4.5M4 20h16" /></S>;
export const IconAudio = (p: IconProps) => <S {...p}><path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 10v4" /></S>;
export const IconFilter = (p: IconProps) => <S {...p}><path d="M4 6h16M7 12h10M10 18h4" /></S>;
export const IconSearch = (p: IconProps) => <S {...p}><circle cx="11" cy="11" r="7" /><path d="M16.5 16.5L21 21" /></S>;
export const IconMusic = (p: IconProps) => <S {...p}><path d="M9 18V5l11-2v13" /><circle cx="6.5" cy="18" r="2.5" /><circle cx="17.5" cy="16" r="2.5" /></S>;

export const Logo = ({ size = 34 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 64 64" aria-label={T("Higgscraft")}>
    <rect x="2" y="2" width="60" height="60" rx="18" fill="#d6ff3f" />
    <path d="M25 20l20 12-20 12z" fill="#0b0c0a" />
    <path d="M14 14h6M14 14v6M50 50h-6M50 50v-6" stroke="#0b0c0a" strokeWidth="4" strokeLinecap="round" fill="none" />
  </svg>
);

/* ---------------------------------------------------------------- toasts */
export type ToastKind = "info" | "ok" | "error";
export interface Toast { id: number; kind: ToastKind; text: string }
const ToastCtx = createContext<(kind: ToastKind, text: string) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastHost({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((kind: ToastKind, text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, kind, text: TB(text) }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 9000 : 4500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`} onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))}>
            {t.kind === "ok" ? <IconCheck size={16} /> : t.kind === "error" ? <IconWarning size={16} /> : <IconSpark size={16} />}
            <span>{t.text}</span>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/* ---------------------------------------------------------------- basics */
export const Spinner = ({ size = 18 }: { size?: number }) => (
  <span className="spinner" style={{ width: size, height: size }} />
);

export const Bar = ({ value, className = "" }: { value: number; className?: string }) => (
  <div className={`bar ${className}`}><div className="bar-fill" style={{ width: `${Math.max(0, Math.min(100, value * 100))}%` }} /></div>
);

export function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <button type="button" className={`toggle ${on ? "on" : ""}`} onClick={() => onChange(!on)} aria-pressed={on} aria-label={label}>
      <span className="toggle-knob" />
    </button>
  );
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal ${wide ? "modal-wide" : ""}`}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose}><IconX /></button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

/** Click-to-open popover with outside-click closing. */
export function Popover({ trigger, children, align = "left", width = 320 }: { trigger: (open: boolean) => React.ReactNode; children: (close: () => void) => React.ReactNode; align?: "left" | "right" | "up" | "down"; width?: number }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<React.CSSProperties>({});
  const ref = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const toggle = () => {
    if (open) { setOpen(false); return; }
    const r = ref.current?.getBoundingClientRect();
    if (r) {
      const vw = window.innerWidth, vh = window.innerHeight;
      const left = Math.max(8, Math.min(r.left, vw - width - 8));
      const style: React.CSSProperties = { position: "fixed", width, left, zIndex: 80 };
      if (align === "up") style.bottom = vh - r.top + 8;
      else style.top = r.bottom + 8;
      if (align === "up" || align === "down") { style.maxHeight = Math.max(160, Math.min(380, (align === "up" ? r.top : vh - r.bottom) - 24)); }
      setPos(style);
    }
    setOpen(true);
  };
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || popRef.current?.contains(t)) return;
      setOpen(false);
    };
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", h);
    window.addEventListener("keydown", k);
    return () => { window.removeEventListener("mousedown", h); window.removeEventListener("keydown", k); };
  }, [open]);
  return (
    <div className="pop-wrap" ref={ref}>
      <div onClick={toggle}>{trigger(open)}</div>
      {open && createPortal(
        <div className={`popover pop-${align}`} style={pos} ref={popRef}>{children(() => setOpen(false))}</div>,
        document.body,
      )}
    </div>
  );
}

export const Empty = ({ icon, title, text, children }: { icon: React.ReactNode; title: string; text: string; children?: React.ReactNode }) => (
  <div className="empty">
    <div className="empty-icon">{icon}</div>
    <h3>{title}</h3>
    <p>{text}</p>
    {children}
  </div>
);
