import json, urllib.request, os
repos = ["Lightricks/LTX-2.5", "unsloth/LTX-2.5-GGUF", "Comfy-Org/MiniMax-H3", "Pika-Labs/Pika-H3-Flex", "Pika-Labs/Pika-H3-Flex-Turbo-LoRA", "unsloth/MiniMax-H3-GGUF", "Comfy-Org/gemma-4", "lightx2v/Minimax-h3-Turbo"]
out = {}
for r in repos:
    try:
        req = urllib.request.Request(f"https://huggingface.co/api/models/{r}/tree/main?recursive=true", headers={"User-Agent": "filmwerk-build"})
        d = json.load(urllib.request.urlopen(req, timeout=40))
    except Exception as e:
        print("ERR", r, e); continue
    for f in d:
        if f["type"] != "file": continue
        oid = (f.get("lfs") or {}).get("oid") or ""
        if set(oid) == {"*"}: oid = ""
        out[f"{r}::{f['path']}"] = {"size": f["size"], "sha256": oid}
    print(r, len(d))
json.dump(out, open(r"C:\Users\sebas\Projects\filmwerk\engine\hf_hashes.json", "w"), indent=1)
for k, v in out.items():
    if any(s in k.lower() for s in ["pika", "turbo", "q4_k_m", "int8", "nvfp4", "distilled-lora", "common"]):
        print(f"{v['size']/1e9:7.2f}GB {v['sha256'][:16] or 'MASKED':16} {k}")
