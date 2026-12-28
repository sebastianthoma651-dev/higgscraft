"""Submits a recipe workflow to the running ComfyUI, mirroring what the app's
binding resolver does. Usage: try_workflow.py <recipe> <mode> <loader> [key=value ...]"""
import json, os, sys, time, copy, urllib.request, uuid

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = "http://127.0.0.1:8188"


def http(path, data=None, headers=None):
    req = urllib.request.Request(BASE + path, data=data, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raise SystemExit(f"HTTP {e.code}: {e.read().decode('utf-8', 'replace')[:3000]}")


def upload(path):
    name = os.path.basename(path)
    boundary = uuid.uuid4().hex
    body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{name}\"\r\n"
            f"Content-Type: application/octet-stream\r\n\r\n").encode() + open(path, "rb").read() + \
           f"\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"overwrite\"\r\n\r\ntrue\r\n--{boundary}--\r\n".encode()
    r = http("/api/upload/image", body, {"Content-Type": f"multipart/form-data; boundary={boundary}"})
    return r["name"]


def dims(mp, aspect):
    aw, ah = {"16:9": (16, 9), "9:16": (9, 16), "1:1": (1, 1)}[aspect]
    px = mp * 1_000_000
    h = (px / (aw / ah)) ** 0.5
    w = h * aw / ah
    snap = lambda v: int(round(v / 32.0)) * 32
    return snap(w), snap(h)


def frames_for(rule, fps, duration):
    if rule == "ltx":
        return duration * fps + 1
    f = duration * fps  # h3: 17k+5
    return f + ((5 - f) % 17)


def build(recipe, mode, loader, params):
    wfs = recipe["workflows"][mode]
    w = copy.deepcopy(wfs[loader])
    b = wfs["bindings"]
    fps = recipe["fps"]

    def setv(control, value):
        for t in b.get(control, []):
            node = w[t["node"]]
            v = value * t.get("scale", 1)
            node["inputs"][t["input"]] = int(round(v))

    if "prompt" in params:
        for t in b.get("prompt", []):
            w[t["node"]]["inputs"][t["input"]] = params["prompt"]
    if "negative" in params:
        for t in b.get("negative", []):
            w[t["node"]]["inputs"][t["input"]] = params["negative"]
    if "seed" in params:
        for t in b.get("seed", []):
            w[t["node"]]["inputs"][t["input"]] = params["seed"]
    if "steps" in params:
        for t in b.get("steps", []):
            w[t["node"]]["inputs"][t["input"]] = params["steps"]
    if "aspect" in params:
        mp = next(r["megapixels"] for r in recipe["resolution"]["resolutions"] if r["id"] == params["resolution"])
        W, H = dims(mp, params["aspect"])
        setv("width", W)
        setv("height", H)
    if "duration" in params:
        setv("frames", frames_for(recipe["frame_rule"], fps, params["duration"]))
    # images
    for ctl in ("image", "first_frame", "last_frame"):
        if params.get(ctl):
            name = upload(params[ctl])
            for t in b.get(ctl, []):
                w[t["node"]]["inputs"][t["input"]] = name
    if params.get("ref_image"):
        name = upload(params["ref_image"])
        spec = b["ref_images"][0]
        w["ref_img_0"] = {"class_type": "LoadImage", "inputs": {"image": name}}
        w["cond"]["inputs"][spec["slot"] % 0] = ["ref_img_0", 0]
    # LoRA slots: chain only slots that carry a file; drop empty ones
    slots = b.get("lora_slots", [])
    for s in slots:
        w[s]["inputs"]["lora_name"] = ""
    for i, (path, strength) in enumerate(params.get("loras", [])):
        if i < len(slots):
            w[slots[i]]["inputs"]["lora_name"] = path
            w[slots[i]]["inputs"]["strength_model"] = strength
    return strip_unused_loras(w, b)


def strip_unused_loras(w, b):
    slots = b.get("lora_slots", [])
    src = list(b["lora_chain_source"])
    for s in slots:
        if w[s]["inputs"]["lora_name"]:
            w[s]["inputs"]["model"] = src
            src = [s, 0]
        else:
            dead = s
            w.pop(dead)
            # remap anything that pointed to the dead node to its input source
            for node in w.values():
                for k, v in node["inputs"].items():
                    if isinstance(v, list) and len(v) == 2 and v[0] == dead:
                        node["inputs"][k] = src
    cons = b["lora_chain_consumer"]
    w[cons["node"]]["inputs"][cons["input"]] = src
    return w


def main():
    args = sys.argv[1:]
    rid, mode, loader = args[:3]
    params = {}
    for a in args[3:]:
        k, v = a.split("=", 1)
        if k in ("duration", "seed", "steps"):
            params[k] = int(v)
        elif k == "loras":
            params[k] = json.loads(v)
        else:
            params[k] = v
    recipe = json.load(open(os.path.join(ROOT, "recipes", rid + ".json"), encoding="utf-8"))
    params.setdefault("resolution", recipe["defaults"].get("resolution", "480p"))
    w = build(recipe, mode, loader, params)
    t0 = time.time()
    r = http("/api/prompt", json.dumps({"prompt": w, "client_id": "filmwerk-test"}).encode(), {"Content-Type": "application/json"})
    pid = r["prompt_id"]
    print("queued", pid, "nodes", len(w))
    while True:
        time.sleep(3)
        h = http("/api/history/" + pid)
        if pid in h:
            entry = h[pid]
            st = entry.get("status", {})
            print("status", st.get("status_str"), "completed", st.get("completed"), f"{time.time()-t0:.1f}s")
            for m in st.get("messages", []):
                if m[0] == "execution_error":
                    print("ERROR", m[1].get("node_type"), m[1].get("exception_type"), m[1].get("exception_message")[:600])
                if m[0] == "execution_interrupted":
                    print("INTERRUPTED")
            for nid, out in entry.get("outputs", {}).items():
                for k, v in out.items():
                    print("  out", nid, k, json.dumps(v)[:300])
            break
        q = http("/api/queue")
        if not any(x[1] == pid for x in q.get("queue_running", []) + q.get("queue_pending", [])):
            print("no longer queued, checking history")
            h = http("/api/history/" + pid)
            if pid not in h:
                print("missing from history")
                break


if __name__ == "__main__":
    main()
