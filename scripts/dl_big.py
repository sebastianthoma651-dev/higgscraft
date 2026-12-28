"""Resumable parallel downloader for the Z-Image-Turbo int8 files (ComfyUI-Shared/models).
Usage: python scripts/dl_big.py"""
import hashlib, os, sys, threading, time, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = r"C:\Users\sebas\AppData\Local\Comfy-Desktop\ComfyUI-Shared\models"
FILES = [
    ("vae/ae.safetensors", "ae.safetensors", 335304388, "afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38",
     "https://huggingface.co/Comfy-Org/Z-Image-Turbo/resolve/main/split_files/vae/ae.safetensors"),
    ("text_encoders/qwen_3_4b_fp8_mixed.safetensors", "qwen_3_4b_fp8_mixed.safetensors", 5631994051, "72450b19758172c5a7273cf7de729d1c17e7f434a104a00167624cba94f68f15",
     "https://huggingface.co/Comfy-Org/Z-Image-Turbo/resolve/main/split_files/text_encoders/qwen_3_4b_fp8_mixed.safetensors"),
    ("diffusion_models/z_image_turbo_int8_convrot.safetensors", "z_image_turbo_int8_convrot.safetensors", 6201001296, "be517ebd47c912a5626a588e1aeea43e6be4a43c0cdcd2b48a2a780d9f358635",
     "https://huggingface.co/Comfy-Org/Z-Image-Turbo/resolve/main/split_files/diffusion_models/z_image_turbo_int8_convrot.safetensors"),
]


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(8 << 20), b""):
            h.update(b)
    return h.hexdigest()


def get(url, start, end, out, idx):
    for attempt in range(8):
        try:
            req = urllib.request.Request(url, headers={"Range": f"bytes={start}-{end}", "User-Agent": "Filmwerk/1.0"})
            with urllib.request.urlopen(req, timeout=60) as r, open(out, "r+b") as f:
                f.seek(start)
                while True:
                    chunk = r.read(1 << 20)
                    if not chunk:
                        break
                    f.write(chunk)
            return
        except Exception as e:
            print("retry", idx, e, flush=True)
            time.sleep(2 + attempt)


def download(url, dest, size, sha):
    if os.path.isfile(dest) and os.path.getsize(dest) == size and sha256(dest) == sha:
        print("ok", os.path.basename(dest), flush=True)
        return
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    part = dest + ".part"
    n = 8
    chunk = (size + n - 1) // n
    if not os.path.isfile(part) or os.path.getsize(part) != size:
        with open(part, "wb") as f:
            f.truncate(size)
    t0 = time.time()
    threads = []
    for i in range(n):
        s = i * chunk
        e = min(size, s + chunk) - 1
        t = threading.Thread(target=get, args=(url, s, e, part, i), daemon=True)
        t.start()
        threads.append(t)
    for t in threads:
        t.join()
    got = os.path.getsize(part)
    el = time.time() - t0
    print(f"downloaded {os.path.basename(dest)} {got/1e9:.2f} GB in {el:.0f}s ({got/1e6/max(el,1):.1f} MB/s), verifying …", flush=True)
    actual = sha256(part)
    if actual != sha:
        print("SHA MISMATCH", os.path.basename(dest), actual, flush=True)
        os.remove(part)
        return
    os.replace(part, dest)
    print("verified", os.path.basename(dest), flush=True)


if __name__ == "__main__":
    for folder, name, size, sha, url in FILES:
        download(url, os.path.join(BASE, folder, name), size, sha)
    print("ALL DONE", flush=True)
