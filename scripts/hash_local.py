import hashlib, json, os, sys, time
root = r"C:\Users\sebas\AppData\Local\Comfy-Desktop\ComfyUI-Shared\models"
out = r"C:\Users\sebas\Projects\filmwerk\engine\local_sha256.json"
res = {}
if os.path.exists(out):
    res = json.load(open(out))
for dp, dn, fn in os.walk(root):
    for f in fn:
        if not f.lower().endswith((".safetensors", ".gguf")): continue
        p = os.path.join(dp, f)
        sz = os.path.getsize(p)
        if sz < 100_000_000: continue
        rel = os.path.relpath(p, root).replace("\\", "/")
        if rel in res and res[rel]["size"] == sz: continue
        t = time.time(); h = hashlib.sha256()
        with open(p, "rb") as fh:
            while True:
                b = fh.read(64 * 1024 * 1024)
                if not b: break
                h.update(b)
        res[rel] = {"size": sz, "sha256": h.hexdigest(), "secs": round(time.time() - t, 1)}
        print(rel, res[rel], flush=True)
        json.dump(res, open(out, "w"), indent=1)
print("DONE")
