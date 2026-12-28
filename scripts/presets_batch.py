"""One-time, resumable batch: generates every preset preview clip (9:16, 480p, 3 s) and hero clip
(16:9, 720p, 3 s) locally with LTX 2.5 through the running ComfyUI, web-optimizes them with ffmpeg
and writes presets.json. Raw renders are kept in engine/presets_raw so re-encoding is free.
Preset definitions (lead / scene / tail) live in scripts/presets_def.py.
Usage: python scripts/presets_batch.py [--force id[,id]] [--only id[,id]] [--no-hero] [--no-video]"""
import json, os, shutil, subprocess, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import try_workflow as tw
import presets_def as pd

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "engine", "presets_raw")
OUT = os.path.join(ROOT, "presets")
HERO = os.path.join(ROOT, "public", "hero")
COMFY_OUT = r"C:\Users\sebas\AppData\Local\Comfy-Desktop\ComfyUI-Installs\ComfyUI (1)\ComfyUI\output"
FFMPEG = r"C:\Users\sebas\AppData\Local\Programs\Ultimate Vocal Remover 6\ffmpeg.exe"
RECIPE = pd.RECIPE
LOADER = "safetensors"
P = pd.P


def full_prompt(p):
    """lead + scene + tail as one paragraph (same composition the app does)."""
    def end(s):
        s = s.strip().rstrip(",;:")
        return s if (not s or s[-1] in ".!?\"") else s + "."
    return " ".join(end(x) for x in (p.get("lead") or "", p["scene"], p.get("tail") or "") if (x or "").strip())


def run_job(prompt, seed, aspect, res, out_raw, duration):
    recipe = json.load(open(os.path.join(ROOT, "recipes", RECIPE + ".json"), encoding="utf-8"))
    w = tw.build(recipe, "t2v", LOADER, {"prompt": prompt, "seed": seed, "aspect": aspect, "resolution": res, "duration": duration})
    before = set(os.listdir(os.path.join(COMFY_OUT, "video"))) if os.path.isdir(os.path.join(COMFY_OUT, "video")) else set()
    r = tw.http("/api/prompt", json.dumps({"prompt": w, "client_id": "filmwerk-presets"}).encode(), {"Content-Type": "application/json"})
    pid = r["prompt_id"]
    while True:
        time.sleep(4)
        h = tw.http("/api/history/" + pid)
        if pid in h:
            entry = h[pid]
            st = entry.get("status", {})
            if st.get("status_str") != "success":
                msgs = [m for m in st.get("messages", []) if m[0] == "execution_error"]
                raise RuntimeError(str(msgs)[:400] if msgs else "status " + str(st.get("status_str")))
            src = None
            for nid, out in entry.get("outputs", {}).items():
                for k, v in out.items():
                    for item in (v if isinstance(v, list) else []):
                        if isinstance(item, dict) and "filename" in item:
                            cand = os.path.join(COMFY_OUT, item.get("subfolder", ""), item["filename"])
                            if os.path.isfile(cand):
                                src = cand
            if not src:
                vids = os.path.join(COMFY_OUT, "video")
                new = [f for f in os.listdir(vids) if f not in before and f.lower().endswith(".mp4")]
                if new:
                    new.sort(key=lambda f: os.path.getmtime(os.path.join(vids, f)))
                    src = os.path.join(vids, new[-1])
            if not src:
                raise RuntimeError("no output video found")
            os.makedirs(os.path.dirname(out_raw), exist_ok=True)
            shutil.copyfile(src, out_raw)
            return


def encode(src, dest, w, h, crf):
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    # this ffmpeg build (UVR) has no libx264; its NVENC encoder does the same job on the RTX card
    subprocess.run([FFMPEG, "-y", "-loglevel", "error", "-i", src, "-vf", f"scale={w}:{h}:flags=lanczos", "-c:v", "h264_nvenc",
                    "-preset", "slow", "-rc", "vbr", "-cq", str(crf), "-b:v", "0", "-pix_fmt", "yuv420p", "-an", "-movflags", "+faststart", dest], check=True)


def write_json():
    out = []
    for p in P:
        if not os.path.isfile(os.path.join(OUT, p["id"] + ".mp4")):
            continue  # only presets that really have a preview clip
        out.append({
            "id": p["id"], "title": p["title"], "subtitle": p["subtitle"], "category": p["category"], "badge": p.get("badge"),
            "preview": p["id"] + ".mp4", "hero_preview": (p["id"] + ".mp4") if p.get("hero") and os.path.isfile(os.path.join(HERO, p["id"] + ".mp4")) else None,
            "prompt_prefix": p.get("lead") or "", "scene": p["scene"], "append_prompt": True, "negative": None,
            "recipe_id": RECIPE, "mode": "t2v",
            "extra": {"tail": p.get("tail") or ""},
        })
    json.dump(out, open(os.path.join(ROOT, "presets.json"), "w", encoding="utf-8"), indent=1, ensure_ascii=False)
    print("wrote presets.json with", len(out), "presets", flush=True)


def main():
    args = sys.argv[1:]
    force = set(args[args.index("--force") + 1].split(",")) if "--force" in args else set()
    only = set(args[args.index("--only") + 1].split(",")) if "--only" in args else None
    no_hero = "--no-hero" in args
    no_video = "--no-video" in args
    write_json()
    failures = []
    for i, p in enumerate(P):
        pid = p["id"]
        if only and pid not in only:
            continue
        # stale clips from an older preset line-up that no longer exists
        try:
            if not no_video:
                dst = os.path.join(OUT, pid + ".mp4")
                raw = os.path.join(RAW, pid + ".mp4")
                if not os.path.isfile(dst) or pid in force:
                    if not os.path.isfile(raw) or pid in force:
                        print(f"[{i+1}/{len(P)}] {pid} …", flush=True)
                        t0 = time.time()
                        run_job(full_prompt(p), 2000 + i * 13, pd.PREVIEW_ASPECT, pd.PREVIEW_RESOLUTION, raw, pd.PREVIEW_DURATION)
                        print(f"   rendered in {time.time() - t0:.0f}s", flush=True)
                    encode(raw, dst, 432, 768, 30)
                    print("   ->", dst, os.path.getsize(dst) // 1024, "KB", flush=True)
            if p.get("hero") and not no_hero:
                hdst = os.path.join(HERO, pid + ".mp4")
                hraw = os.path.join(RAW, pid + "_hero.mp4")
                if not os.path.isfile(hdst) or pid in force:
                    if not os.path.isfile(hraw) or pid in force:
                        print(f"[{i+1}/{len(P)}] {pid} HERO …", flush=True)
                        t0 = time.time()
                        run_job(full_prompt(p), 2100 + i * 13, pd.HERO_ASPECT, pd.HERO_RESOLUTION, hraw, pd.PREVIEW_DURATION)
                        print(f"   rendered in {time.time() - t0:.0f}s", flush=True)
                    encode(hraw, hdst, 1280, 720, 28)
                    print("   ->", hdst, os.path.getsize(hdst) // 1024, "KB", flush=True)
        except Exception as e:  # keep going; rerun resumes
            print("   FAILED", pid, str(e)[:300], flush=True)
            failures.append(pid)
        write_json()
    print("DONE, failures:", failures, flush=True)


if __name__ == "__main__":
    main()
