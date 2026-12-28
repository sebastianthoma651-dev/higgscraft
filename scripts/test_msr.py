"""Manual end-to-end test: builds the recipe's ref workflow for the LTX int8 variant and runs it on local ComfyUI."""
import json, sys, time, copy, urllib.request, urllib.parse, os, uuid

BASE = "http://127.0.0.1:8188"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REC = json.load(open(os.path.join(ROOT, "recipes", "ltx-2.5-distilled.json"), encoding="utf-8"))

def post(path, data, headers=None):
    req = urllib.request.Request(BASE + path, data=data, headers=headers or {})
    return json.load(urllib.request.urlopen(req, timeout=60))

def upload(path, kind="image"):
    boundary = uuid.uuid4().hex
    name = os.path.basename(path)
    body = b""
    body += f"--{boundary}\r\nContent-Disposition: form-data; name=\"overwrite\"\r\n\r\ntrue\r\n".encode()
    body += f"--{boundary}\r\nContent-Disposition: form-data; name=\"type\"\r\n\r\ninput\r\n".encode()
    body += f"--{boundary}\r\nContent-Disposition: form-data; name=\"{kind}\"; filename=\"{name}\"\r\nContent-Type: application/octet-stream\r\n\r\n".encode()
    body += open(path, "rb").read()
    body += f"\r\n--{boundary}--\r\n".encode()
    r = post(f"/upload/{kind}", body, {"Content-Type": f"multipart/form-data; boundary={boundary}"})
    return r["name"]

def apply_role(w, role, value, bindings):
    for t in bindings.get(role, []):
        n = w[t["node"]]["inputs"]
        s = t.get("scale", 1.0)
        if s != 1.0 and isinstance(value, (int, float)):
            value = int(round(value * s))
        n[t["input"]] = value

args = sys.argv[1:]
images = [a for a in args if not a.startswith("--")]
opt = dict(a[2:].split("=", 1) for a in args if a.startswith("--"))
prompt = opt.get("prompt", "Image 1 is a young woman with curly red hair wearing a yellow raincoat. Image 2 is a small grey cat with green eyes. Image 3 is a sunlit cobblestone street in a coastal town. The woman walks down the street, picks up the cat and smiles at the camera. Natural movement, handheld camera slowly following her.")
dur = float(opt.get("dur", "4"))
w = copy.deepcopy(REC["workflows"]["ref"]["safetensors"])
b = REC["workflows"]["ref"]["bindings"]
frames = int((round(dur * 24) // 8) * 8 + 1)
W, H = 1344, 768
apply_role(w, "prompt", prompt, b)
apply_role(w, "seed", int(opt.get("seed", "12345")), b)
apply_role(w, "width", W * 0.5, b)
apply_role(w, "height", H * 0.5, b)
apply_role(w, "frames", frames, b)
# user lora slots empty -> drop them and connect msr straight to the unet
for s in b.get("lora_slots", []):
    w.pop(s, None)
w["msr"]["inputs"]["model"] = ["unet", 0]
# references
spec = b["ref_images"][0]
for i, p in enumerate(images[:spec["max"]]):
    name = upload(p)
    nid = f"{spec['prefix']}{i}"
    w[nid] = {"class_type": "LoadImage", "inputs": {"image": name}}
    for t in spec["nodes"]:
        w[t]["inputs"][spec["slots"][i]] = [nid, 0]
for i, p in enumerate([a for a in opt.get("audios", "").split(",") if a]):
    aspec = b["ref_audios"][0]
    name = upload(p, "audio")
    nid = f"{aspec['prefix']}{i}"
    w[nid] = {"class_type": "LoadAudio", "inputs": {"audio": name}}
    vid = aspec["via"]["node"].replace("%d", str(i))
    ins = dict(aspec["via"]["extra"])
    ins[aspec["via"]["input"]] = [nid, 0]
    w[vid] = {"class_type": aspec["via"]["class_type"], "inputs": ins}
    for t in aspec["nodes"]:
        w[t]["inputs"][aspec["slots"][i]] = [vid, 0]

print("nodes:", len(w), "frames:", frames)
r = post("/prompt", json.dumps({"prompt": w, "client_id": "msr-test"}).encode(), {"Content-Type": "application/json"})
print("queued:", r)
pid = r["prompt_id"]
t0 = time.time()
while time.time() - t0 < 2400:
    time.sleep(5)
    hist = json.load(urllib.request.urlopen(f"{BASE}/history/{pid}"))
    if pid in hist:
        h = hist[pid]
        st = h.get("status", {})
        print("status:", st.get("status_str"), "completed:", st.get("completed"))
        if st.get("status_str") == "error":
            for m in st.get("messages", []):
                if m[0] == "execution_error":
                    print("ERROR:", json.dumps(m[1], ensure_ascii=False)[:2000])
        for nid, out in h.get("outputs", {}).items():
            print("output node", nid, json.dumps(out)[:400])
        break
    q = json.load(urllib.request.urlopen(f"{BASE}/queue"))
    run = q.get("queue_running", [])
    if run:
        print(f"[{int(time.time()-t0)}s] running node", run[0][2], flush=True)
