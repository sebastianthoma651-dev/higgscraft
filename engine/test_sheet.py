"""Test Z-Image i2i character-sheet prompt at different denoise strengths directly on ComfyUI."""
import json, sys, time, uuid, urllib.request, urllib.parse, os, shutil, io

COMFY = "http://127.0.0.1:8188"
RECIPE = r"C:\Users\sebas\Projects\filmwerk\recipes\z-image-turbo.json"
SRC = sys.argv[1] if len(sys.argv) > 1 else r"C:\Users\sebas\Downloads\OIP-4075083841.jpg"
DENOISES = [float(x) for x in (sys.argv[2].split(",") if len(sys.argv) > 2 else ["0.85", "0.95", "1.0"])]
OUT = r"C:\Users\sebas\Projects\filmwerk\engine\shots"
PROMPT = ("Create a photorealistic character reference sheet of the exact person in the reference image. "
          "Keep the face, hair, skin details, body proportions, clothing and accessories identical in every view. "
          "Layout on one wide canvas with a plain light grey background: Top row: four full-body views, head to toe, "
          "same height and same scale: front, three-quarter, side profile, back. Relaxed standing pose, arms slightly "
          "away from the body. Bottom row: four head close-ups: front neutral, side profile, smiling, surprised. "
          "Soft even studio lighting, sharp focus, real photograph look with natural skin texture. No text, no labels, "
          "no extra people, no changes to the outfit.")


def post_json(path, obj):
    req = urllib.request.Request(COMFY + path, data=json.dumps(obj).encode(), headers={"Content-Type": "application/json"})
    try:
        return json.load(urllib.request.urlopen(req, timeout=30))
    except urllib.error.HTTPError as e:
        print("HTTP", e.code, e.read().decode("utf-8", "replace")[:2000])
        raise


def upload(path):
    boundary = uuid.uuid4().hex
    name = os.path.basename(path)
    data = open(path, "rb").read()
    body = io.BytesIO()
    body.write(f"--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{name}\"\r\nContent-Type: image/jpeg\r\n\r\n".encode())
    body.write(data)
    body.write(f"\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"overwrite\"\r\n\r\ntrue\r\n--{boundary}--\r\n".encode())
    req = urllib.request.Request(COMFY + "/upload/image", data=body.getvalue(), headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
    return json.load(urllib.request.urlopen(req, timeout=60))["name"]


recipe = json.load(open(RECIPE, encoding="utf-8"))
base = recipe["workflows"]["i2i"]["safetensors"]
bindings = recipe["workflows"]["i2i"]["bindings"]
img_name = upload(SRC)
print("uploaded as", img_name)

for d in DENOISES:
    w = json.loads(json.dumps(base))
    w["pos"]["inputs"]["text"] = PROMPT
    w["ks"]["inputs"]["seed"] = int(time.time() * 1000) % 9_000_000_000_000_000
    w["ks"]["inputs"]["steps"] = 8
    w["ks"]["inputs"]["denoise"] = d
    for k in ("lora_1", "lora_2", "lora_3"):
        w.pop(k, None)
    w["ks"]["inputs"]["model"] = ["model", 0]
    w["src"]["inputs"]["image"] = img_name
    w["scale"]["inputs"]["width"] = 1376
    w["scale"]["inputs"]["height"] = 768
    w["save"]["inputs"]["filename_prefix"] = f"Higgscraft/sheet_test_{str(d).replace('.', '_')}"
    r = post_json("/prompt", {"prompt": w, "client_id": "sheet-test"})
    pid = r["prompt_id"]
    t0 = time.time()
    while True:
        time.sleep(1.5)
        h = json.load(urllib.request.urlopen(f"{COMFY}/history/{pid}", timeout=30))
        if pid in h:
            break
        if time.time() - t0 > 180:
            print("timeout", d); break
    entry = h.get(pid, {})
    outs = entry.get("outputs", {})
    for nid, o in outs.items():
        for im in o.get("images", []):
            q = urllib.parse.urlencode({"filename": im["filename"], "subfolder": im.get("subfolder", ""), "type": im.get("type", "output")})
            raw = urllib.request.urlopen(f"{COMFY}/view?{q}", timeout=60).read()
            dest = os.path.join(OUT, f"sheettest_d{str(d).replace('.', '')}.png")
            open(dest, "wb").write(raw)
            print(f"denoise {d}: {time.time()-t0:.1f}s -> {dest}")
    if entry.get("status", {}).get("status_str") == "error":
        print("error", json.dumps(entry.get("status"))[:500])
