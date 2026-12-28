import React, { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, SettingsView, SystemInfo } from "../api";
import { IconCheck, IconDownload, IconFolder, IconGear, IconPlay, IconRefresh, IconSpark, IconStop, IconTrash, IconWarning, Spinner, Toggle, useToast } from "../ui";
import { useApp } from "../App";

import { T, TB } from "../i18n";

const DEFAULT_INSTALL_DIR = "C:\\Higgscraft\\ComfyUI";

export default function SettingsScreen() {
  const app = useApp();
  const toast = useToast();
  const { info, settings, comfy } = app;
  const [installLog, setInstallLog] = useState<string[]>([]);
  const [installing, setInstalling] = useState(false);
  const [installDir, setInstallDir] = useState(DEFAULT_INSTALL_DIR);
  const logRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    const subs: Promise<() => void>[] = [];
    subs.push(listen<{ line: string; step: string }>("install-log", (e) => {
      setInstallLog((l) => [...l.slice(-400), `[${e.payload.step}] ${e.payload.line}`]);
    }));
    subs.push(listen<{ ok: boolean; message: string }>("install-done", (e) => {
      setInstalling(false);
      app.reloadSettings();
      app.reloadInfo();
      if (e.payload.ok) {
        toast("ok", T("ComfyUI wurde installiert. Du kannst die Engine jetzt starten."));
      } else {
        toast("error", "Installation fehlgeschlagen: " + e.payload.message);
      }
    }));
    api.installRunning().then((r) => { if (r) setInstalling(true); }).catch(() => {});
    api.engineLog(120).then((t) => { if (t) setInstallLog((l) => l.length ? l : t.split("\n").slice(-120)); }).catch(() => {});
    return () => { subs.forEach((p) => p.then((un) => un()).catch(() => {})); };
  }, []);

  useEffect(() => { logRef.current?.scrollTo(0, logRef.current.scrollHeight); }, [installLog]);

  const save = async (patch: Partial<SettingsView>) => {
    try {
      // Always merge onto the latest saved settings so earlier changes (e.g. the folder just connected) are not overwritten.
      const cur = await api.settingsGet();
      const s = await api.settingsSave({ ...cur, ...patch });
      app.reloadSettings();
      app.reloadInfo();
      return s;
    } catch (e) { toast("error", String(e)); }
  };

  if (!settings || !info) {
    return <div className="screen"><div className="card pad"><Spinner /> {" "}{T("Lade Systeminformationen …")}</div></div>;
  }

  const firstRun = !settings.first_run_done;

  const connect = async (dir: string) => {
    try {
      await api.comfyConnect(dir);
      app.reloadSettings();
      app.reloadRecipes();
      toast("ok", "ComfyUI-Installation verbunden.");
      await save({ first_run_done: true });
    } catch (e) { toast("error", String(e)); }
  };
  const pickAndConnect = async () => {
    const dir = await open({ directory: true, multiple: false, title: T("ComfyUI-Ordner wählen (enthält main.py)") });
    if (typeof dir === "string") await connect(dir);
  };
  const pickDownloadDir = async () => {
    const dir = await open({ directory: true, multiple: false, title: T("Download-Ordner wählen") });
    if (typeof dir === "string") await save({ download_dir: dir });
  };
  const addModelDir = async () => {
    const dir = await open({ directory: true, multiple: false, title: T("Modellordner wählen (enthält diffusion_models, loras, …)") });
    if (typeof dir === "string" && !settings.model_dirs.includes(dir)) await save({ model_dirs: [...settings.model_dirs, dir] });
  };
  const startInstall = async () => {
    const dir = await open({ directory: true, multiple: false, title: T("Zielordner für die neue ComfyUI-Installation wählen (leer oder neu)") });
    if (typeof dir !== "string") return;
    setInstallLog([]);
    setInstalling(true);
    try { await api.installComfy(dir, info.python ?? (info.git ? "python" : null)); }
    catch (e) { setInstalling(false); toast("error", String(e)); }
  };

  return (
    <div className="screen settings-screen">
      <div className="page-head">
        <div>
          <h1>{T("Einstellungen")}</h1>
          <p className="muted">{T("Hardware, ComfyUI-Engine, Ordner und Zugangsdaten. Alles bleibt auf diesem Computer.")}</p>
        </div>
      </div>

      {firstRun && (
        <section className="card firstrun">
          <div className="firstrun-head">
            <span className="step-n">1</span>
            <div>
              <h2>{T("Willkommen bei Higgscraft")}</h2>
              <p className="muted">{T("Higgscraft nutzt ComfyUI als Engine. Verbinde eine vorhandene Installation oder installiere eine neue – die vorhandenen Modelle werden danach automatisch erkannt.")}</p>
            </div>
          </div>
          <div className="firstrun-grid">
            <div className="fr-box">
              <h4><IconCheck size={16} /> {" "}{T("Hardware erkannt")}</h4>
              <div className="hw-list">
                <span>{T("Grafikkarte")}</span><b>{info.gpu_name ?? T("nicht erkannt", "not detected")}{info.vram_gb ? ` · ${info.vram_gb.toFixed(0)} GB VRAM` : ""}</b>
                <span>{T("Arbeitsspeicher")}</span><b>{info.ram_gb.toFixed(1)} {" "}{T("GB")}</b>
                <span>{T("Prozessor")}</span><b>{info.cpu}</b>
                <span>{T("System")}</span><b>{info.os}</b>
                {info.disks.slice(0, 5).map((d) => (
                  <React.Fragment key={d.mount}><span>{T("Datenträger")}{" "}{d.mount}</span><b>{d.free_gb.toFixed(0)} {" "}{T("GB frei von")}{" "}{d.total_gb.toFixed(0)} {" "}{T("GB")}</b></React.Fragment>
                ))}
              </div>
            </div>
            <div className="fr-box">
              <h4><IconGear size={16} /> {" "}{T("ComfyUI verbinden")}</h4>
              {info.comfy_installs.filter((c) => c.dir.toLowerCase().includes("comfyui-installs") || c.dir.toLowerCase().includes("comfyui_windows") || !c.dir.toLowerCase().includes("filmwerk")).slice(0, 4).map((c) => (
                <div key={c.dir} className="found-row">
                  <div><b>{c.label}</b><span className="muted tiny">{c.dir}</span></div>
                  <button className="btn btn-primary btn-sm" onClick={() => void connect(c.dir)}>{T("Verbinden")}</button>
                </div>
              ))}
              <div className="row wrap">
                <button className="btn btn-ghost" onClick={() => void pickAndConnect()}><IconFolder size={16} /> {" "}{T("Anderen Ordner wählen …")}</button>
              </div>
              <h4 style={{ marginTop: 18 }}><IconDownload size={16} /> {" "}{T("Oder neu installieren")}</h4>
              <p className="muted small">{T("Lädt ComfyUI von GitHub, legt eine Python-Umgebung an und installiert PyTorch (CUDA 12.8). Braucht")}{" "}{info.git ? "" : T("Git (fehlt!) und ", "Git (missing!) and ")}{T("Python 3.10+")}{" "}{info.python ? `(${info.python})` : T("(nicht gefunden)")}{T(". Rechne mit 15–30 Minuten und ca. 7 GB.")}</p>
              <div className="row wrap">
                <button className="btn btn-ghost" onClick={() => void startInstall()} disabled={installing || !info.git || !info.python}><IconDownload size={16} /> {" "}{T("Neu installieren (Zielordner wählen) …")}</button>
              </div>
              {!info.git && <div className="note warn"><IconWarning size={15} /> {" "}{T("Git wurde nicht gefunden – bitte Git für Windows installieren, um ComfyUI herunterzuladen.")}</div>}
            </div>
          </div>
          <div className="row end">
            <button className="btn btn-ghost" onClick={() => void save({ first_run_done: true })}>{T("Später einrichten")}</button>
          </div>
        </section>
      )}

      <div className="settings-grid">
        <section className="card">
          <h3><IconPlay size={18} /> {" "}{T("ComfyUI-Engine")}</h3>
          <div className="engine-state">
            <span className={`dot ${comfy?.state === "running" || comfy?.state === "external" ? "ok" : comfy?.state === "starting" ? "warn" : comfy?.state === "error" ? "err" : "off"}`} />
            <div>
              <b>{comfy?.state === "running" ? T("Läuft (von Higgscraft gestartet)") : comfy?.state === "external" ? "Verbunden (extern gestartet)" : comfy?.state === "starting" ? "Startet …" : comfy?.state === "error" ? T("Fehler") : "Aus"}</b>
              <span className="muted small">{TB(comfy?.message ?? "")}</span>
            </div>
          </div>
          <div className="kv">
            <span>{T("Installationsordner")}</span><b className="mono small">{settings.comfy_dir ?? T("nicht eingerichtet", "not set up")}</b>
            <span>{T("Port")}</span><b>{settings.port}</b>
            <span>{T("Adresse")}</span><b className="mono small">{T("http://127.0.0.1:")}{settings.port}</b>
          </div>
          <div className="row wrap">
            <button className="btn btn-primary" disabled={comfy?.state === "running" || comfy?.state === "starting" || comfy?.state === "external"} onClick={() => void api.comfyStart().then(() => app.reloadComfy()).catch((e) => toast("error", String(e)))}><IconPlay size={15} /> {" "}{T("Starten")}</button>
            <button className="btn btn-ghost" disabled={!comfy?.managed} onClick={() => void api.comfyStop().then(() => { app.reloadComfy(); toast("ok", "ComfyUI gestoppt."); }).catch((e) => toast("error", String(e)))}><IconStop size={15} /> {" "}{T("Stoppen")}</button>
            <button className="btn btn-ghost" onClick={() => app.reloadComfy()}><IconRefresh size={15} /> {" "}{T("Status prüfen")}</button>
            <button className="btn btn-ghost" onClick={() => void pickAndConnect()}><IconFolder size={15} /> {" "}{T("Andere Installation verbinden …")}</button>
            {settings.comfy_dir && <button className="btn btn-ghost" onClick={() => void save({ autostart: !settings.autostart })} title="Beim App-Start automatisch starten">{T("Autostart:")}{" "}{settings.autostart ? "an" : "aus"}</button>}
          </div>
          <details className="logbox" open={installing}>
            <summary>{T("Installationsprotokoll / Engine-Protokoll")}</summary>
            <pre ref={logRef} className="raw-log">{installLog.length ? installLog.join("\n") : "Kein Protokoll vorhanden."}</pre>
            <button className="btn btn-ghost btn-sm" onClick={() => void api.engineLog(200).then((t) => setInstallLog(t.split("\n")))}><IconRefresh size={14} /> {" "}{T("Engine-Protokoll laden")}</button>
          </details>
          {installing && <div className="note"><Spinner size={15} /> {" "}{T("Installation läuft … Zielordner:")}{" "}{installDir}{T(". Fortschritt erscheint im Protokoll.")}</div>}
        </section>

        <section className="card">
          <h3><IconGear size={18} /> {" "}{T("Hardware")}</h3>
          <div className="kv">
            <span>{T("Grafikkarte")}</span><b>{info.gpu_name ?? T("nicht erkannt", "not detected")}</b>
            <span>{T("Videospeicher")}</span><b>{info.vram_gb.toFixed(1)} {" "}{T("GB")}</b>
            <span>{T("Arbeitsspeicher")}</span><b>{info.ram_gb.toFixed(1)} {" "}{T("GB")}</b>
            <span>{T("Prozessor")}</span><b>{info.cpu}</b>
            <span>{T("System")}</span><b>{info.os}</b>
            <span>{T("Git")}</span><b>{info.git ? T("vorhanden") : T("fehlt", "missing")}</b>
            <span>{T("Python")}</span><b>{info.python ?? T("nicht gefunden", "not found")}</b>
          </div>
          <div className="disks">
            {info.disks.map((d) => (
              <div key={d.mount} className="disk-row">
                <span className="mono">{d.mount}</span>
                <div className="disk-bar"><div className={`disk-fill ${d.free_gb < 20 ? "low" : ""}`} style={{ width: `${Math.max(2, Math.min(100, ((d.total_gb - d.free_gb) / Math.max(1, d.total_gb)) * 100))}%` }} /></div>
                <span className="small muted">{d.free_gb.toFixed(0)} {" "}{T("GB frei")}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="card">
          <h3><IconFolder size={18} /> {" "}{T("Ordner")}</h3>
          <div className="kv">
            <span>{T("Downloads landen in")}</span><b className="mono small">{settings.download_dir}</b>
          </div>
          <div className="row wrap">
            <button className="btn btn-ghost btn-sm" onClick={() => void pickDownloadDir()}><IconFolder size={14} /> {" "}{T("Download-Ordner ändern …")}</button>
          </div>
          <p className="muted small">{T("Dateien werden nach")}{" "}<span className="mono">{T("<Ordner>/<Unterordner>/<Dateiname>")}</span> {" "}{T("geladen (z. B.")}{" "}<span className="mono">{T("diffusion_models/")}</span>{T("). Vorhandene Dateien in den Modellordnern werden nie verschoben, überschrieben oder gelöscht.")}</p>
          <h4>{T("Modellordner (durchsucht)")}</h4>
          <div className="dir-list">
            {Array.from(new Set([...settings.auto_model_dirs, ...settings.model_dirs])).map((d) => (
              <div key={d} className="dir-row"><span className="mono small">{d}</span>{settings.model_dirs.includes(d) && !settings.auto_model_dirs.includes(d) && <button className="icon-btn" onClick={() => void save({ model_dirs: settings.model_dirs.filter((x) => x !== d) })}><IconTrash size={14} /></button>}</div>
            ))}
          </div>
          <button className="btn btn-ghost btn-sm" onClick={() => void addModelDir()}><IconFolder size={14} /> {" "}{T("Modellordner hinzufügen …")}</button>
        </section>

        <section className="card">
          <h3><IconGear size={18} /> {" "}{T("Sprache", "Language")}</h3>
          <div className="row wrap" style={{ gap: 8 }}>
            {([["en", "English"], ["de", "Deutsch"]] as const).map(([code, label]) => (
              <button key={code} className={`btn btn-sm ${settings.language === code ? "btn-primary" : "btn-ghost"}`} onClick={() => void save({ language: code })}>{label}</button>
            ))}
          </div>
          <p className="muted small">{T("Sprache der Oberfläche. Standard ist Englisch.", "Interface language. Default is English.")}</p>
        </section>

        <section className="card">
          <h3><IconSpark size={18} /> {" "}{T("Zugangsdaten")}</h3>
          <TokenRow title="Hugging Face Token" hint={T("Für gated Modelle (z. B. LTX 2.5). Wird im Windows-Anmeldeinformationsmanager gespeichert.")} set={settings.hf_token_set}
            link="https://huggingface.co/settings/tokens/new?tokenType=read&name=Higgscraft" linkLabel={T("Token auf huggingface.co erstellen")}
            onSave={async (t) => { const s = await api.tokensSet({ hf: t }); app.reloadSettings(); return s; }} onClear={async () => { await api.tokensSet({ clear_hf: true }); app.reloadSettings(); }} />
          <TokenRow title={T("Civitai API-Schlüssel")} hint={T("Für Downloads von Civitai (LoRAs). Ebenfalls im Anmeldeinformationsmanager gespeichert.")} set={settings.civitai_token_set}
            link="https://civitai.com/user/account" linkLabel={T("Schlüssel auf civitai.com holen")}
            onSave={async (t) => { const s = await api.tokensSet({ civitai: t }); app.reloadSettings(); return s; }} onClear={async () => { await api.tokensSet({ clear_civitai: true }); app.reloadSettings(); }} />
          <div className="kv">
            <span>{T("App-Daten")}</span><b className="mono tiny">{settings.data_dir}</b>
            <span>{T("Medien")}</span><b className="mono tiny">{settings.media_dir}</b>
          </div>
        </section>
      </div>
    </div>
  );
}

function TokenRow({ title, hint, set, onSave, onClear, link, linkLabel }: { title: string; hint: string; set: boolean; onSave: (t: string) => Promise<unknown>; onClear: () => Promise<void>; link?: string; linkLabel?: string }) {
  const [val, setVal] = useState("");
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  return (
    <div className="token-row">
      <div className="row between">
        <b>{title}</b>
        <span className={`tag ${set ? "tag-ok" : ""}`}>{set ? T("hinterlegt", "stored") : T("nicht hinterlegt")}</span>
      </div>
      <p className="muted small">{hint}</p>
      {link && (
        <button className="link-btn" onClick={() => { openUrl(link).catch((e) => toast("error", T("Browser konnte nicht geöffnet werden:", "Could not open browser:") + " " + e)); }}>
          {linkLabel ? T(linkLabel) : T("Im Browser öffnen")} <span aria-hidden>↗</span>
        </button>
      )}
      <div className="row">
        <input className="input" type="password" value={val} onChange={(e) => setVal(e.target.value)} placeholder={set ? T("Neuer Token (leer lassen = unverändert)") : T("hf_… oder Token einfügen")} autoComplete="off" />
        <button className="btn btn-primary btn-sm" disabled={busy || !val.trim()} onClick={async () => { setBusy(true); try { await onSave(val.trim()); setVal(""); toast("ok", `${title} gespeichert.`); } catch (e) { toast("error", String(e)); } setBusy(false); }}>{T("Speichern")}</button>
        {set && <button className="btn btn-ghost btn-sm" disabled={busy} onClick={async () => { setBusy(true); try { await onClear(); toast("ok", `${title} entfernt.`); } catch (e) { toast("error", String(e)); } setBusy(false); }}>{T("Entfernen")}</button>}
      </div>
    </div>
  );
}
