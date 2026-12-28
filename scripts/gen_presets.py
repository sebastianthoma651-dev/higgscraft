"""Generates the preset preview clips locally with LTX 2.5 (through the running ComfyUI)
and writes presets.json + presets/<id>.mp4 into the project root."""
import json
import os
import shutil
import subprocess
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "presets")
COMFY_OUT = r"C:\Users\sebas\AppData\Local\Comfy-Desktop\ComfyUI-Installs\ComfyUI (1)\ComfyUI\output\video"
BASE = "a woman in a red coat walking through a rainy city street at night"
RECIPE = "ltx-2.5-distilled"

PRESETS = [
    {
        "id": "push-in",
        "title": "Push-in",
        "subtitle": "Langsame Kamerafahrt auf das Motiv zu",
        "category": "Kamerafahrt",
        "prompt_prefix": "The camera slowly pushes in toward the subject with a smooth dolly move, ",
        "scene": "a vintage red motorcycle parked in a narrow rain-soaked alley at dusk, warm light glowing in the windows, reflections on the wet cobblestones",
    },
    {
        "id": "orbit",
        "title": "Orbit",
        "subtitle": "Die Kamera umkreist das Motiv",
        "category": "Kamerafahrt",
        "prompt_prefix": "The camera slowly orbits around the subject, revealing it from every side, ",
        "scene": "a glass perfume bottle standing on a marble pedestal in a bright studio, soft shadows moving across the floor",
    },
    {
        "id": "drone",
        "title": "Drohnenflug",
        "subtitle": "Ruhiger Vorwärtsflug über die Landschaft",
        "category": "Kamerafahrt",
        "prompt_prefix": "An aerial drone shot flies smoothly forward over the landscape, ",
        "scene": "dramatic coastal cliffs at sunrise, golden light over the sea, waves crashing against the rocks far below",
    },
    {
        "id": "golden-hour",
        "title": "Goldene Stunde",
        "subtitle": "Warmes Gegenlicht und lange Schatten",
        "category": "Licht",
        "prompt_prefix": "Warm golden hour sunlight, long shadows, soft backlight and a gentle lens flare, ",
        "scene": "a young woman in a light linen dress walking through a golden wheat field, wind moving the stalks",
    },
    {
        "id": "neon-night",
        "title": "Neon bei Nacht",
        "subtitle": "Pinkes und türkises Neon auf nasser Straße",
        "category": "Licht",
        "prompt_prefix": "Night scene lit by vivid pink and cyan neon signs, wet streets reflecting the glowing colors, cinematic, ",
        "scene": "a lone man in a long coat walking down a narrow alley in a big city, steam rising from vents",
    },
    {
        "id": "macro-product",
        "title": "Produktmakro",
        "subtitle": "Nahaufnahme auf drehendem Podest",
        "category": "Look",
        "prompt_prefix": "Extreme macro product shot, shallow depth of field, slow rotating turntable motion, soft studio lighting, ",
        "scene": "a luxury wristwatch with a dark dial on a glossy black reflective surface, tiny dust particles floating in the light",
    },
]

DURATION = 3
ASPECT = "16:9"
RESOLUTION = "480p"


def newest_video(before):
    files = [f for f in os.listdir(COMFY_OUT) if f.lower().endswith(".mp4")]
    files = [f for f in files if f not in before]
    if not files:
        return None
    files.sort(key=lambda f: os.path.getmtime(os.path.join(COMFY_OUT, f)))
    return os.path.join(COMFY_OUT, files[-1])


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    out_json = []
    for i, p in enumerate(PRESETS):
        dest = os.path.join(OUT_DIR, p["id"] + ".mp4")
        prompt = p["prompt_prefix"] + p["scene"]
        if not os.path.isfile(dest) or "--force" in sys.argv:
            existing = set(os.listdir(COMFY_OUT)) if os.path.isdir(COMFY_OUT) else set()
            print(f"[{i+1}/{len(PRESETS)}] {p['id']} …", flush=True)
            cmd = [sys.executable, "-I", os.path.join(ROOT, "scripts", "try_workflow.py"), RECIPE, "t2v", "safetensors",
                   f"prompt={prompt}", f"resolution={RESOLUTION}", f"aspect={ASPECT}", f"duration={DURATION}", f"seed={1000 + i * 7}"]
            r = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True)
            if r.returncode != 0:
                print(r.stdout[-1500:], r.stderr[-1500:], flush=True)
                raise SystemExit(f"preset {p['id']} failed")
            time.sleep(0.5)
            src = newest_video(existing)
            if not src:
                raise SystemExit(f"preset {p['id']}: no output video found")
            shutil.copyfile(src, dest)
            print("   ->", dest, os.path.getsize(dest) // 1024, "KB", flush=True)
        out_json.append({
            "id": p["id"],
            "title": p["title"],
            "subtitle": p["subtitle"],
            "category": p["category"],
            "preview": p["id"] + ".mp4",
            "prompt_prefix": p["prompt_prefix"],
            "append_prompt": True,
            "negative": None,
            "recipe_id": RECIPE,
            "mode": "t2v",
            "aspect": ASPECT,
            "duration": DURATION,
        })
    json.dump(out_json, open(os.path.join(ROOT, "presets.json"), "w", encoding="utf-8"), indent=1, ensure_ascii=False)
    print("wrote presets.json with", len(out_json), "presets")


if __name__ == "__main__":
    main()
