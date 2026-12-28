"""Generates recipes/*.json (with embedded API-format workflows) and validates every
workflow against the live ComfyUI /api/object_info."""
import json, os, sys, copy
sys.path.insert(0, os.path.dirname(__file__))
import wf

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENG = os.path.join(ROOT, "engine")
OUT = os.path.join(ROOT, "recipes")
HF = json.load(open(os.path.join(ENG, "hf_hashes.json"), encoding="utf-8"))
LOCAL = json.load(open(os.path.join(ENG, "local_sha256.json"), encoding="utf-8"))
OBJ = json.load(open(os.path.join(ENG, "object_info.json"), encoding="utf-8"))
os.makedirs(OUT, exist_ok=True)

HF_BASE = "https://huggingface.co/{repo}/resolve/main/{path}"


def F(key, title, kind, repo, path, folder, filename=None, sha_from=None, size_from=None, **extra):
    filename = filename or os.path.basename(path)
    local = LOCAL.get(f"{folder}/{filename}") or LOCAL.get(filename, {})
    hf_entry = HF.get(f"{repo}::{path}") or HF.get(sha_from or "", {})
    size = local.get("size") or hf_entry.get("size") or (HF.get(size_from or "", {}).get("size") if size_from else None)
    sha = local.get("sha256") or hf_entry.get("sha256") or (HF.get(sha_from or "", {}).get("sha256") if sha_from else "") or ""
    if not size:
        print("  !! no size for", key)
    if not sha:
        print("  !! no sha256 for", key)
    d = {"title": title, "kind": kind, "url": HF_BASE.format(repo=repo, path=path), "size": size,
         "sha256": sha, "folder": folder, "filename": filename}
    d.update(extra)
    return key, d


def validate(w, name):
    problems = []
    for nid, node in w.items():
        ct = node["class_type"]
        if ct not in OBJ:
            problems.append(f"{name}:{nid}: unknown class_type {ct}")
            continue
        spec = OBJ[ct]["input"]
        known = set()
        for sec in ("required", "optional"):
            known |= set((spec.get(sec) or {}).keys())
        for k, v in node["inputs"].items():
            if k in known:
                continue
            base = k.split(".", 1)[0]
            if base in known:  # dynamic combo / autogrow sub-input
                continue
            problems.append(f"{name}:{nid}.{k}: not an input of {ct}")
        for k, v in node["inputs"].items():
            if isinstance(v, list) and len(v) == 2 and isinstance(v[0], str):
                if v[0] not in w:
                    problems.append(f"{name}:{nid}.{k}: links to missing node {v[0]}")
                else:
                    outs = OBJ[w[v[0]]["class_type"]]["output"]
                    if v[1] >= len(outs):
                        problems.append(f"{name}:{nid}.{k}: slot {v[1]} out of range for {w[v[0]]['class_type']}")
    return problems


COMMON = {
 "aspects": ["16:9", "9:16", "1:1"],
 "resolutions": [
   {"id": "480p", "label": "480p", "megapixels": 0.4147},
   {"id": "720p", "label": "720p", "megapixels": 1.032},
 ],
}

GGUF_NODE = {"name": "ComfyUI-GGUF", "repo": "https://github.com/city96/ComfyUI-GGUF",
             "commit": "6ea2651e7df66d7585f6ffee804b20e92fb38b8a", "provides": ["UnetLoaderGGUF"]}

# --------------------------------------------------------------------------- LTX 2.5
ltx_files = dict([
    F("ltx_unet_int8", "Diffusionsmodell (INT8)", "diffusion", "Lightricks/LTX-2.5",
      "diffusion_models/ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors", "diffusion_models"),
    F("ltx_unet_gguf_q4", "Diffusionsmodell (GGUF Q4_K_M)", "diffusion", "unsloth/LTX-2.5-GGUF",
      "distilled/ltx-2.5-22b-distilled-Q4_K_M.gguf", "diffusion_models"),
    F("ltx_unet_gguf_q3", "Diffusionsmodell (GGUF UD-Q3_K_XL)", "diffusion", "unsloth/LTX-2.5-GGUF",
      "distilled/ltx-2.5-22b-distilled-UD-Q3_K_XL.gguf", "diffusion_models"),
    F("ltx_unet_bf16", "Diffusionsmodell (BF16)", "diffusion", "Lightricks/LTX-2.5",
      "diffusion_models/ltx-2.5-22b-distilled-transformer-bf16.safetensors", "diffusion_models",
      sha_from="unsloth/LTX-2.5-GGUF::diffusion_models/ltx-2.5-22b-distilled-transformer-bf16.safetensors"),
    F("ltx_te_int8", "Text-Encoder Gemma 4 12B (INT8)", "text_encoder", "Lightricks/LTX-2.5",
      "text_encoders/gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors", "text_encoders"),
    F("ltx_te_bf16", "Text-Encoder Gemma 4 12B (BF16)", "text_encoder", "Lightricks/LTX-2.5",
      "text_encoders/gemma4-12b-with-proj-ltx-2.5-bf16.safetensors", "text_encoders",
      sha_from="unsloth/LTX-2.5-GGUF::text_encoders/gemma4-12b-with-proj-ltx-2.5-bf16.safetensors"),
    F("ltx_vae_video", "Video-VAE", "vae", "Lightricks/LTX-2.5", "vae/ltx-2.5-video-vae-bf16.safetensors", "vae"),
    F("ltx_vae_audio", "Audio-VAE", "vae", "Lightricks/LTX-2.5", "vae/ltx-2.5-audio-vae-bf16.safetensors", "vae"),
    F("ltx_upscaler", "Latenter Upscaler x2", "upscaler", "Lightricks/LTX-2.5",
      "latent_upscale_models/ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors", "latent_upscale_models"),
])

def ltx_recipe():
    wfs = {}
    for mode in ("t2v", "i2v", "flf2v"):
        wfs[mode] = {"safetensors": wf.ltx(mode, "safetensors"), "gguf": wf.ltx(mode, "gguf")}
        b = wf.ltx_bindings(mode)
        wfs[mode]["bindings"] = b
    base = {"ltx_unet_int8": "diffusion", "ltx_te_int8": "text_encoder", "ltx_vae_video": "vae",
            "ltx_vae_audio": "audio_vae", "ltx_upscaler": "upscaler"}
    return {
        "id": "ltx-2.5-distilled",
        "name": "LTX 2.5 (Destilliert)",
        "tagline": "Schnell, leichtgewichtig, mit Ton",
        "description": "Lightricks' LTX 2.5 im destillierten 22B-Modus: wenige Schritte, zwei Stufen (halbe Auflösung, latenter x2-Upscaler, Verfeinerung) und synchroner Ton. Gut für schnelle Entwürfe und lange Clips.",
        "license": {"name": "LTX-2.5 Community License", "url": "https://huggingface.co/Lightricks/LTX-2.5",
                    "gated": True, "note": "Zugriff auf Hugging Face beantragen und Token in den Einstellungen hinterlegen."},
        "modes": ["text-to-video", "image-to-video", "first-last-frame"],
        "fps": 24,
        "frame_rule": "ltx",
        "duration": {"min": 3, "max": 20, "default": 4, "options": [3, 4, 5, 6, 8, 10, 12, 15, 20]},
        "resolution": {"default": "720p", **COMMON},
        "defaults": {"aspect": "16:9", "resolution": "720p", "duration": 4, "seed": -1, "loras": []},
        "min_comfyui": "0.50.0",
        "custom_nodes": [GGUF_NODES],
        "files": ltx_files,
        "variants": [
            {"id": "int8", "label": "INT8", "quality": 3, "min_vram_gb": 12, "min_ram_gb": 28, "workflow_key": "safetensors",
             "note": "Empfohlen ab 12 GB VRAM und 28 GB RAM (lädt dynamisch nach).", "roles": base},
            {"id": "gguf-q4", "label": "GGUF Q4", "quality": 2, "min_vram_gb": 10, "min_ram_gb": 24, "workflow_key": "gguf",
             "note": "Kompakt für 10–12 GB VRAM.", "roles": {**base, "ltx_unet_int8": None, "ltx_unet_gguf_q4": "diffusion"},
             "requires_nodes": ["UnetLoaderGGUF"]},
            {"id": "gguf-q3", "label": "GGUF Q3", "quality": 1, "min_vram_gb": 8, "min_ram_gb": 20, "workflow_key": "gguf",
             "note": "Für 8–10 GB VRAM.", "roles": {**base, "ltx_unet_int8": None, "ltx_unet_gguf_q3": "diffusion"},
             "requires_nodes": ["UnetLoaderGGUF"]},
            {"id": "bf16", "label": "BF16", "quality": 4, "min_vram_gb": 40, "min_ram_gb": 96, "workflow_key": "safetensors",
             "note": "Volle Präzision für Workstations.", "roles": {**base, "ltx_unet_int8": None, "ltx_unet_bf16": "diffusion",
                                                                   "ltx_te_int8": None, "ltx_te_bf16": "text_encoder"}},
        ],
        "workflows": wfs,
    }

# --------------------------------------------------------------------------- MiniMax H3
h3_files = dict([
    F("h3_unet_fl2va_int8", "Diffusionsmodell FL2VA (INT8)", "diffusion", "Comfy-Org/MiniMax-H3",
      "diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors", "diffusion_models"),
    F("h3_unet_fl2va_gguf_q4", "Diffusionsmodell FL2VA (GGUF Q4_K)", "diffusion", "unsloth/MiniMax-H3-GGUF",
      "minimax_h3_fl2va_pruned-Q4_K.gguf", "diffusion_models"),
    F("h3_unet_fl2va_bf16", "Diffusionsmodell FL2VA (BF16)", "diffusion", "Comfy-Org/MiniMax-H3",
      "diffusion_models/minimax_h3_fl2va_pruned_bf16.safetensors", "diffusion_models"),
    F("h3_unet_ref2va_int8", "Diffusionsmodell Ref2VA (INT8)", "diffusion", "Comfy-Org/MiniMax-H3",
      "diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors", "diffusion_models"),
    F("h3_unet_ref2va_gguf_q4", "Diffusionsmodell Ref2VA (GGUF Q4_K)", "diffusion", "unsloth/MiniMax-H3-GGUF",
      "minimax_h3_ref2va_pruned-Q4_K.gguf", "diffusion_models"),
    F("h3_te_nvfp4", "Text-Encoder Qwen3-VL 32B (NVFP4 AWQ)", "text_encoder", "Comfy-Org/MiniMax-H3",
      "text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors", "text_encoders"),
    F("h3_vae_video_int8", "Video-VAE (INT8)", "vae", "Comfy-Org/MiniMax-H3",
      "vae/minimax_h3_video_vae_int8_convrot.safetensors", "vae"),
    F("h3_vae_audio", "Audio-VAE", "vae", "Comfy-Org/MiniMax-H3",
      "vae/minimax_h3_audio_vae_fp32.safetensors", "vae"),
    F("h3_turbo_8step", "Turbo-LoRA (8 Schritte, optional)", "lora", "lightx2v/Minimax-h3-Turbo",
      "minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors", "loras",
      title_extra=None) if False else
    F("h3_turbo_8step", "Turbo-LoRA (8 Schritte, optional)", "lora", "lightx2v/Minimax-h3-Turbo",
      "minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors", "loras"),
])

def h3_recipe():
    wfs = {}
    for mode in ("t2v", "i2v", "flf2v", "ref"):
        wfs[mode] = {}
        for lk in ("safetensors", "gguf"):
            wfs[mode][lk] = wf.h3("ref" if mode == "ref" else mode, lk, pika=False, ref=(mode == "ref"))
        wfs[mode]["bindings"] = wf.h3_bindings(mode, pika=False, ref=(mode == "ref"))
    core = {"h3_te_nvfp4": "text_encoder", "h3_vae_video_int8": "vae", "h3_vae_audio": "audio_vae"}
    return {
        "id": "minimax-h3",
        "name": "MiniMax H3",
        "tagline": "Bild + Ton, 4–15 Sekunden",
        "description": "MiniMax H3 erzeugt Video und Stereo-Ton in einem Durchgang. FL2VA für Text, Startbild und Erst-/Letztes-Bild; Ref2VA für Referenzbilder, -videos und -audio.",
        "license": {"name": "MiniMax H3 Community License", "url": "https://huggingface.co/MiniMaxAI/MiniMax-H3",
                    "gated": False},
        "modes": ["text-to-video", "image-to-video", "first-last-frame", "reference"],
        "fps": 24,
        "frame_rule": "h3",
        "duration": {"min": 4, "max": 15, "default": 5, "options": [5, 8, 10, 15]},
        "resolution": {"default": "480p", **COMMON},
        "defaults": {"aspect": "16:9", "resolution": "480p", "duration": 5, "steps": 20, "seed": -1, "loras": []},
        "min_comfyui": "0.50.0",
        "custom_nodes": [GGUF_NODES],
        "files": h3_files,
        "variants": [
            {"id": "fl2va-int8", "label": "FL2VA INT8", "quality": 3, "min_vram_gb": 12, "min_ram_gb": 28,
             "workflow_set": "fl2va", "workflow_key": "safetensors", "modes": ["text-to-video", "image-to-video", "first-last-frame"],
             "note": "Text, Startbild, Erst-/Letztes-Bild. Empfohlen ab 12 GB VRAM und 28 GB RAM.",
             "roles": {"h3_unet_fl2va_int8": "diffusion", **core}},
            {"id": "fl2va-gguf-q4", "label": "FL2VA GGUF Q4", "quality": 2, "min_vram_gb": 8, "min_ram_gb": 20,
             "workflow_set": "fl2va", "workflow_key": "gguf", "modes": ["text-to-video", "image-to-video", "first-last-frame"],
             "note": "Kompakt für 8–12 GB VRAM.",
             "roles": {"h3_unet_fl2va_gguf_q4": "diffusion", **core}, "requires_nodes": ["UnetLoaderGGUF"]},
            {"id": "ref2va-int8", "label": "Ref2VA INT8", "quality": 3, "min_vram_gb": 12, "min_ram_gb": 28,
             "workflow_set": "ref", "workflow_key": "safetensors", "modes": ["reference", "text-to-video"],
             "note": "Referenzen (Bilder, Videos, Audio).",
             "roles": {"h3_unet_ref2va_int8": "diffusion", **core}},
            {"id": "ref2va-gguf-q4", "label": "Ref2VA GGUF Q4", "quality": 2, "min_vram_gb": 8, "min_ram_gb": 20,
             "workflow_set": "ref", "workflow_key": "gguf", "modes": ["reference", "text-to-video"],
             "note": "Referenzen, kompakt.",
             "roles": {"h3_unet_ref2va_gguf_q4": "diffusion", **core}, "requires_nodes": ["UnetLoaderGGUF"]},
            {"id": "fl2va-bf16", "label": "FL2VA BF16", "quality": 4, "min_vram_gb": 40, "min_ram_gb": 64,
             "workflow_set": "fl2va", "workflow_key": "safetensors", "modes": ["text-to-video", "image-to-video", "first-last-frame"],
             "note": "Volle Präzision für Workstations.",
             "roles": {"h3_unet_fl2va_bf16": "diffusion", **core}},
        ],
        "workflows": wfs,
    }

# --------------------------------------------------------------------------- Pika H3 Flex
pika_files = dict([
    F("pika_lora_fl2va", "Pika H3 Flex LoRA (FL2VA)", "lora", "Comfy-Org/MiniMax-H3",
      "loras/pika_h3_flex_fl2va_v1_bf16.safetensors", "loras"),
] + [(k, h3_files[k]) for k in ("h3_unet_fl2va_int8", "h3_unet_fl2va_gguf_q4", "h3_te_nvfp4",
                                 "h3_vae_video_int8", "h3_vae_audio")])

def pika_recipe():
    wfs = {}
    for mode in ("t2v", "i2v", "flf2v"):
        wfs[mode] = {"safetensors": wf.h3(mode, "safetensors", pika=True), "gguf": wf.h3(mode, "gguf", pika=True),
                     "bindings": wf.h3_bindings(mode, pika=True)}
    core = {"h3_te_nvfp4": "text_encoder", "h3_vae_video_int8": "vae", "h3_vae_audio": "audio_vae", "pika_lora_fl2va": "lora"}
    return {
        "id": "pika-h3-flex",
        "name": "Pika H3 Flex",
        "tagline": "Stilisierte Bewegung auf H3-Basis",
        "description": "Pika H3 Flex ist ein LoRA-Adapter auf dem MiniMax-H3-FL2VA-Grundmodell. Er übernimmt Text, Startbild sowie Erst-/Letztes-Bild und tastet mit LCM in 6 Schritten ab. Die Basisdateien werden mit MiniMax H3 geteilt.",
        "license": {"name": "MiniMax H3 Community License + Pika H3 Flex License", "url": "https://huggingface.co/Pika-Labs/Pika-H3-Flex",
                    "gated": False},
        "modes": ["text-to-video", "image-to-video", "first-last-frame"],
        "fps": 24,
        "frame_rule": "h3",
        "duration": {"min": 4, "max": 10, "default": 5, "options": [4, 5, 8, 10]},
        "resolution": {"default": "720p", **COMMON},
        "defaults": {"aspect": "16:9", "resolution": "720p", "duration": 5, "seed": -1, "loras": []},
        "min_comfyui": "0.50.0",
        "custom_nodes": [GGUF_NODES],
        "files": pika_files,
        "variants": [
            {"id": "fl2va-int8", "label": "FL2VA INT8 + Pika LoRA", "quality": 3, "min_vram_gb": 12, "min_ram_gb": 28,
             "workflow_key": "safetensors", "note": "Empfohlen ab 12 GB VRAM und 28 GB RAM.",
             "roles": {"h3_unet_fl2va_int8": "diffusion", **core}},
            {"id": "fl2va-gguf-q4", "label": "FL2VA GGUF Q4 + Pika LoRA", "quality": 2, "min_vram_gb": 8, "min_ram_gb": 20,
             "workflow_key": "gguf", "note": "Kompakt für 8–12 GB VRAM.",
             "roles": {"h3_unet_fl2va_gguf_q4": "diffusion", **core}, "requires_nodes": ["UnetLoaderGGUF"]},
        ],
        "workflows": wfs,
    }

GGUF_NODES = {"name": "ComfyUI-GGUF", "title": "GGUF-Loader (city96)", "repo": "https://github.com/city96/ComfyUI-GGUF",
              "commit": "6ea2651e7df66d7585f6ffee804b20e92fb38b8a",
              "note": "Ermöglicht die GGUF-Varianten (UnetLoaderGGUF)."}
RECIPES = [ltx_recipe(), h3_recipe(), pika_recipe()]
problems = []
warnings = []
FILE_INPUTS = {"unet_name", "lora_name", "clip_name", "vae_name", "model_name", "image"}
for r in RECIPES:
    for mode, variants in r["workflows"].items():
        for key, w in variants.items():
            if key == "bindings":
                continue
            problems += validate(w, f"{r['id']}:{mode}:{key}")
            # sanity: every required input of every node is present
            for nid, node in w.items():
                spec = OBJ[node["class_type"]]["input"]
                req = spec.get("required") or {}
                for k in req:
                    if k not in node["inputs"]:
                        problems.append(f"{r['id']}:{mode}:{key}:{nid}: missing required input {k} of {node['class_type']}")
                    t = req[k][0]
                    if isinstance(t, list) and k in node["inputs"] and not isinstance(node["inputs"][k], list):
                        if node["inputs"][k] not in t:
                            # file-choice combos depend on what is installed locally; everything else is a schema error
                            if k in FILE_INPUTS:
                                warnings.append(f"{r['id']}:{mode}:{key}:{nid}.{k}: {node['inputs'][k]!r} not installed")
                            else:
                                problems.append(f"{r['id']}:{mode}:{key}:{nid}.{k}: value {node['inputs'][k]!r} not in options")
                    if t in ("INT", "FLOAT") and k in node["inputs"] and not isinstance(node["inputs"][k], list):
                        ex = req[k][1] if len(req[k]) > 1 else {}
                        v = node["inputs"][k]
                        if "min" in ex and v < ex["min"]:
                            problems.append(f"{r['id']}:{mode}:{key}:{nid}.{k}: {v} < min {ex['min']}")
                        if "max" in ex and v > ex["max"]:
                            problems.append(f"{r['id']}:{mode}:{key}:{nid}.{k}: {v} > max {ex['max']}")
    json.dump(r, open(os.path.join(OUT, r["id"] + ".json"), "w", encoding="utf-8"), indent=1, ensure_ascii=False)
    print("wrote", r["id"], "files:", len(r["files"]), "variants:", len(r["variants"]))
if problems:
    print("\nPROBLEMS:")
    for p in problems[:60]:
        print(" -", p)
else:
    print("all workflows valid against object_info")
print("not-installed file references (expected for variants that still need downloads):")
for w in sorted(set(x.split(": ", 1)[1] for x in warnings)):
    print("  -", w)
print("   (empty lora_name slots are cleared at build time unless a LoRA is selected)")
json.dump({"recipes": [r["id"] for r in RECIPES]}, open(os.path.join(OUT, "index.json"), "w"), indent=1)
