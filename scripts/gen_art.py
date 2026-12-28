"""Generates model card artwork (public/art/<name>.jpg, 640x344) for the image-model recipes
locally with Z-Image Turbo through the running ComfyUI. Usage: python scripts/gen_art.py [name[,name]]"""
import os, sys, time, json, shutil
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import try_workflow as tw
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "public", "art")
RAW = os.path.join(ROOT, "engine", "art_raw")
COMFY_OUT = r"C:\Users\sebas\AppData\Local\Comfy-Desktop\ComfyUI-Installs\ComfyUI (1)\ComfyUI\output"

ART = {
    "flux2": ("flux2.jpg", 4101, "An origami fox folded from glowing translucent paper, sitting on a dark studio table, warm amber and teal rim light, shallow depth of field, photorealistic product photography, ultra detailed."),
    "flux2base": ("flux2base.jpg", 4102, "A paper crane made of brushed aluminium hovering above a dark slate surface, soft blue and silver studio lighting, crisp reflections, photorealistic macro photography."),
    "krea2": ("krea2.jpg", 4103, "Surreal dreamlike portrait of a woman whose hair dissolves into iridescent liquid ribbons, painterly digital art, rich magenta, violet and cyan palette, dramatic soft light."),
    "sdxl": ("sdxl.jpg", 4104, "Vibrant fantasy landscape: a floating castle above misty mountains at sunrise, epic concept art, warm golden light, vast scale, ultra detailed."),
}


def render(prompt, seed):
    recipe = json.load(open(os.path.join(ROOT, "recipes", "z-image-turbo.json"), encoding="utf-8"))
    w = tw.build(recipe, "t2i", "safetensors", {"prompt": prompt, "seed": seed, "aspect": "16:9", "resolution": "1.0"})
    vids = os.path.join(COMFY_OUT, "images")
    before = set(os.listdir(vids)) if os.path.isdir(vids) else set()
    r = tw.http("/api/prompt", json.dumps({"prompt": w, "client_id": "filmwerk-art"}).encode(), {"Content-Type": "application/json"})
    pid = r["prompt_id"]
    while True:
        time.sleep(3)
        h = tw.http("/api/history/" + pid)
        if pid in h:
            e = h[pid]
            if e.get("status", {}).get("status_str") != "success":
                raise RuntimeError(str(e.get("status"))[:300])
            for nid, out in e.get("outputs", {}).items():
                for item in out.get("images", []):
                    cand = os.path.join(COMFY_OUT, item.get("subfolder", ""), item["filename"])
                    if os.path.isfile(cand):
                        return cand
            new = sorted(set(os.listdir(vids)) - before, key=lambda f: os.path.getmtime(os.path.join(vids, f)))
            if new:
                return os.path.join(vids, new[-1])
            raise RuntimeError("no image output")


def main():
    only = set(sys.argv[1].split(",")) if len(sys.argv) > 1 else None
    os.makedirs(RAW, exist_ok=True)
    os.makedirs(OUT, exist_ok=True)
    for key, (fname, seed, prompt) in ART.items():
        if only and key not in only:
            continue
        t0 = time.time()
        src = render(prompt, seed)
        raw = os.path.join(RAW, fname)
        shutil.copyfile(src, raw)
        im = Image.open(raw).convert("RGB")
        w, h = im.size
        tw_, th = (w, round(w * 344 / 640)) if w / h > 640 / 344 else (round(h * 640 / 344), h)
        im = im.crop(((w - tw_) // 2, (h - th) // 2, (w + tw_) // 2, (h + th) // 2)).resize((640, 344), Image.LANCZOS)
        dst = os.path.join(OUT, fname)
        im.save(dst, "JPEG", quality=84)
        print(f"{fname}: {os.path.getsize(dst) // 1024} KB in {time.time() - t0:.0f}s", flush=True)


if __name__ == "__main__":
    main()
