"""Writes recipes/flux2-klein.json, flux2-klein-base.json, krea-2-turbo.json and sdxl-base.json.
Node names, loader types and sampler settings follow the official ComfyUI 0.50.0 workflow templates:
  image_flux2_klein_text_to_image.json, image_flux2_klein_image_edit_4b_distilled.json / _base.json,
  image_krea2_turbo_t2i_int8.json, image_sdxl_simple.json.
File names, sizes, sha256 and licenses were read from the Hugging Face API. Nothing is downloaded here."""
import json, os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KLEIN = "https://huggingface.co/Comfy-Org/flux2-klein/resolve/main/split_files"
KLEIN_VAE = "https://huggingface.co/Comfy-Org/flux2-dev/resolve/main/split_files/vae/flux2-vae.safetensors"
KREA = "https://huggingface.co/Comfy-Org/Krea-2/resolve/main"
SDXL = "https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0/resolve/main/sd_xl_base_1.0.safetensors"

# shared by both Klein recipes (template: Comfy-Org/flux2-klein text encoders + flux2-dev VAE)
KLEIN_TE = {"flux2_te_qwen3": {"title": "Text-Encoder Qwen3-4B", "kind": "text_encoder", "url": KLEIN + "/text_encoders/qwen_3_4b.safetensors", "size": 8044982048, "sha256": "6c671498573ac2f7a5501502ccce8d2b08ea6ca2f661c458e708f36b36edfc5a", "folder": "text_encoders", "filename": "qwen_3_4b.safetensors"}}
KLEIN_VAE_FILE = {"flux2_vae": {"title": "VAE (FLUX.2)", "kind": "vae", "url": KLEIN_VAE, "size": 336213556, "sha256": "d64f3a68e1cc4f9f4e29b6e0da38a0204fe9a49f2d4053f0ec1fa1ca02f9c4b5", "folder": "vae", "filename": "flux2-vae.safetensors"}}
KLEIN_RES = {"default": "1.0", "aspects": ["1:1", "16:9", "9:16", "4:3", "3:4"], "resolutions": [
    {"id": "1.0", "label": "Standard (1 MP)", "megapixels": 1.05},
    {"id": "1.5", "label": "Groß (1,5 MP)", "megapixels": 1.48},
]}
LORA = {
    "lora_slots": ["lora_1", "lora_2", "lora_3"],
    "lora_chain_source": ["unet", 0],
    "lora_chain_consumer": {"node": "guider", "input": "model"},
}


def klein(pid, name, tagline, description, unet_file, cfg, steps, with_negative, license_note):
    """FLUX.2 Klein 4B: distilled (CFG 1, 4 steps, negative = ConditioningZeroOut) or base (CFG 5, 20 steps, real negative)."""
    neg_node = ({"class_type": "CLIPTextEncode", "inputs": {"clip": ["te", 0], "text": ""}} if with_negative
                else {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["pos", 0]}})
    t2i = {
        "unet": {"class_type": "UNETLoader", "inputs": {"unet_name": unet_file, "weight_dtype": "default"}},
        "te": {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen_3_4b.safetensors", "type": "flux2", "device": "default"}},
        "vae": {"class_type": "VAELoader", "inputs": {"vae_name": "flux2-vae.safetensors"}},
        "lora_1": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["unet", 0], "lora_name": "", "strength_model": 1.0}},
        "lora_2": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["lora_1", 0], "lora_name": "", "strength_model": 1.0}},
        "lora_3": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["lora_2", 0], "lora_name": "", "strength_model": 1.0}},
        "pos": {"class_type": "CLIPTextEncode", "inputs": {"clip": ["te", 0], "text": ""}},
        "neg": neg_node,
        "guider": {"class_type": "CFGGuider", "inputs": {"model": ["lora_3", 0], "positive": ["pos", 0], "negative": ["neg", 0], "cfg": cfg}},
        "smp": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "euler"}},
        "sched": {"class_type": "Flux2Scheduler", "inputs": {"steps": steps, "width": 1024, "height": 1024}},
        "noise": {"class_type": "RandomNoise", "inputs": {"noise_seed": 0}},
        "latent": {"class_type": "EmptyFlux2LatentImage", "inputs": {"width": 1024, "height": 1024, "batch_size": 1}},
        "sca": {"class_type": "SamplerCustomAdvanced", "inputs": {"noise": ["noise", 0], "guider": ["guider", 0], "sampler": ["smp", 0], "sigmas": ["sched", 0], "latent_image": ["latent", 0]}},
        "dec": {"class_type": "VAEDecode", "inputs": {"samples": ["sca", 0], "vae": ["vae", 0]}},
        "save": {"class_type": "SaveImage", "inputs": {"images": ["dec", 0], "filename_prefix": "Filmwerk/Flux2Klein"}},
    }
    t2i_b = {
        "prompt": [{"node": "pos", "input": "text"}],
        "seed": [{"node": "noise", "input": "noise_seed"}],
        "steps": [{"node": "sched", "input": "steps"}],
        "width": [{"node": "latent", "input": "width"}, {"node": "sched", "input": "width"}],
        "height": [{"node": "latent", "input": "height"}, {"node": "sched", "input": "height"}],
        "count": [{"node": "latent", "input": "batch_size"}],
    }
    if with_negative:
        t2i_b["negative"] = [{"node": "neg", "input": "text"}]
    t2i_b.update(LORA)
    # image edit (i2i): the official FLUX.2 Klein image-edit graph - image is scaled to 1 MP, VAE encoded and
    # fed into both conditionings as ReferenceLatent; output keeps the shape of the input image.
    neg_edit = ({"class_type": "CLIPTextEncode", "inputs": {"clip": ["te", 0], "text": ""}} if with_negative
                else {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["pos", 0]}})
    i2i = {
        "unet": {"class_type": "UNETLoader", "inputs": {"unet_name": unet_file, "weight_dtype": "default"}},
        "te": {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen_3_4b.safetensors", "type": "flux2", "device": "default"}},
        "vae": {"class_type": "VAELoader", "inputs": {"vae_name": "flux2-vae.safetensors"}},
        "lora_1": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["unet", 0], "lora_name": "", "strength_model": 1.0}},
        "lora_2": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["lora_1", 0], "lora_name": "", "strength_model": 1.0}},
        "lora_3": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["lora_2", 0], "lora_name": "", "strength_model": 1.0}},
        "src": {"class_type": "LoadImage", "inputs": {"image": ""}},
        "scale": {"class_type": "ImageScaleToTotalPixels", "inputs": {"image": ["src", 0], "upscale_method": "nearest-exact", "megapixels": 1, "resolution_steps": 1}},
        "enc": {"class_type": "VAEEncode", "inputs": {"pixels": ["scale", 0], "vae": ["vae", 0]}},
        "gis": {"class_type": "GetImageSize", "inputs": {"image": ["scale", 0]}},
        "pos": {"class_type": "CLIPTextEncode", "inputs": {"clip": ["te", 0], "text": ""}},
        "neg": neg_edit,
        "posr": {"class_type": "ReferenceLatent", "inputs": {"conditioning": ["pos", 0], "latent": ["enc", 0]}},
        "negr": {"class_type": "ReferenceLatent", "inputs": {"conditioning": ["neg", 0], "latent": ["enc", 0]}},
        "guider": {"class_type": "CFGGuider", "inputs": {"model": ["lora_3", 0], "positive": ["posr", 0], "negative": ["negr", 0], "cfg": cfg}},
        "smp": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "euler"}},
        "sched": {"class_type": "Flux2Scheduler", "inputs": {"steps": steps, "width": 1024, "height": 1024}},
        "noise": {"class_type": "RandomNoise", "inputs": {"noise_seed": 0}},
        "latent": {"class_type": "EmptyFlux2LatentImage", "inputs": {"width": 1024, "height": 1024, "batch_size": 1}},
        "sca": {"class_type": "SamplerCustomAdvanced", "inputs": {"noise": ["noise", 0], "guider": ["guider", 0], "sampler": ["smp", 0], "sigmas": ["sched", 0], "latent_image": ["latent", 0]}},
        "dec": {"class_type": "VAEDecode", "inputs": {"samples": ["sca", 0], "vae": ["vae", 0]}},
        "save": {"class_type": "SaveImage", "inputs": {"images": ["dec", 0], "filename_prefix": "Filmwerk/Flux2Klein_edit"}},
    }
    i2i_b = {
        "prompt": [{"node": "pos", "input": "text"}],
        "image": [{"node": "src", "input": "image"}],
        "seed": [{"node": "noise", "input": "noise_seed"}],
        "steps": [{"node": "sched", "input": "steps"}],
        "count": [{"node": "latent", "input": "batch_size"}],
    }
    if with_negative:
        i2i_b["negative"] = [{"node": "neg", "input": "text"}]
    i2i_b.update(LORA)
    files = {"flux2_unet": {"title": "Diffusionsmodell FLUX.2 Klein 4B" + ("" if with_negative else " (destilliert)"), "kind": "diffusion",
                            "url": KLEIN + "/diffusion_models/" + unet_file, "size": 7751105712,
                            "sha256": "9c5fed22b76baea749d88fc2abe3ad53245e7b21a0d353a762665eea00043b92" if with_negative else "ec3d4e733a771f61c052fb4856c48b336c55eaf2c65487c2a1faeb9bbda7a343",
                            "folder": "diffusion_models", "filename": unet_file}}
    files.update(KLEIN_TE)
    files.update(KLEIN_VAE_FILE)
    recipe = {
        "id": pid,
        "kind": "image",
        "name": name,
        "tagline": tagline,
        "description": description,
        "license": {"name": "Apache-2.0", "url": "https://huggingface.co/Comfy-Org/flux2-klein", "gated": False, "note": license_note},
        "modes": ["t2i", "i2i"],
        "supports": ["i2i"],
        "fps": 24,
        "frame_rule": "ltx",
        "duration": {"min": 1, "max": 1, "default": 1},
        "resolution": KLEIN_RES,
        "defaults": {"aspect": "1:1", "resolution": "1.0", "duration": 1, "steps": steps, "seed": -1, "loras": []},
        "min_comfyui": "0.50.0",
        "custom_nodes": [],
        "files": files,
        "variants": [
            {"id": "standard", "label": "Standard", "quality": 3, "min_vram_gb": 12, "min_ram_gb": 32, "workflow_key": "safetensors",
             "note": "Empfohlen ab 12 GB VRAM und 32 GB RAM.", "roles": {"flux2_unet": "diffusion", "flux2_te_qwen3": "text_encoder", "flux2_vae": "vae"}},
        ],
        "workflows": {
            "t2i": {"safetensors": t2i, "bindings": t2i_b},
            "i2i": {"safetensors": i2i, "bindings": i2i_b},
        },
    }
    return recipe


recipes = [
    klein("flux2-klein", "FLUX.2 Klein 4B",
          "Black Forests offenes FLUX.2 in 4 Schritten, 7,2 GB",
          "FLUX.2 Klein 4B von Black Forest Labs, die destillierte Variante für 4 Schritte ohne CFG. Stark bei Fotorealismus, Text im Bild und Deutsch wie Englisch. Ihr könnt tippen (Text zu Bild) oder ein Bild vorgeben und per Beschreibung verändern (Bild zu Bild).",
          "flux-2-klein-4b.safetensors", 1, 4, False,
          "Frei nutzbar, auch kommerziell (Apache-2.0)."),
    klein("flux2-klein-base", "FLUX.2 Klein 4B Basis",
          "Unverfälschte Basis mit Negativ-Prompt, 20 Schritte",
          "Die Basis-Version von FLUX.2 Klein 4B ohne Destillation: 20 Schritte, CFG 5 und ein echter Negativ-Prompt. Etwas langsamer als die Schnell-Variante, dafür genauer steuerbar. Text zu Bild und Bild zu Bild werden unterstützt.",
          "flux-2-klein-base-4b.safetensors", 5, 20, True,
          "Frei nutzbar, auch kommerziell (Apache-2.0)."),
]

# ---------------------------------------------------------------- Krea 2 Turbo (template image_krea2_turbo_t2i_int8.json)
krea = {
    "id": "krea-2-turbo",
    "kind": "image",
    "name": "Krea 2 Turbo",
    "tagline": "Krea 2 Turbo in 8 Schritten, eigenwilliger Look, viel RAM nötig",
    "description": "Krea 2 Turbo ist ein destilliertes Text-zu-Bild-Modell mit sehr eigenständigem, künstlerischem Look. 8 Schritte, CFG 1, Eulersampler. Das Modell ist 12,6 GB groß und passt nicht komplett in 12 GB VRAM, es wird also in den Arbeitsspeicher ausgelagert.",
    "license": {"name": "Krea 2 Community License", "url": "https://huggingface.co/Comfy-Org/Krea-2", "gated": False, "note": "Community-Lizenz von Krea – eigene Bedingungen für kommerzielle Nutzung beachten."},
    "modes": ["t2i"],
    "supports": [],
    "fps": 24,
    "frame_rule": "ltx",
    "duration": {"min": 1, "max": 1, "default": 1},
    "resolution": {"default": "1.0", "aspects": ["1:1", "16:9", "9:16", "4:3", "3:4"], "resolutions": [
        {"id": "1.0", "label": "Standard (1 MP)", "megapixels": 1.05},
        {"id": "1.5", "label": "Groß (1,5 MP)", "megapixels": 1.48},
    ]},
    "defaults": {"aspect": "1:1", "resolution": "1.0", "duration": 1, "steps": 8, "seed": -1, "loras": []},
    "min_comfyui": "0.50.0",
    "custom_nodes": [],
    "files": {
        "krea2_unet_int8": {"title": "Diffusionsmodell Krea 2 Turbo (INT8, 12,6 GB)", "kind": "diffusion", "url": KREA + "/diffusion_models/krea2_turbo_int8_convrot.safetensors", "size": 13492686496, "sha256": "8e4eeda70dd5037ab1ba2bef6b417f9f901e26093117cf397f741fc1fdaaf3f1", "folder": "diffusion_models", "filename": "krea2_turbo_int8_convrot.safetensors"},
        "krea2_te_qwen3vl": {"title": "Text-Encoder Qwen3-VL 4B (FP8)", "kind": "text_encoder", "url": KREA + "/text_encoders/qwen3vl_4b_fp8_scaled.safetensors", "size": 5242467968, "sha256": "54bd5144df0bbc25dd6ccadfcb826b521445a1b06ae5a42570bdd2974ca87094", "folder": "text_encoders", "filename": "qwen3vl_4b_fp8_scaled.safetensors"},
        "krea2_vae": {"title": "VAE (Qwen-Image)", "kind": "vae", "url": KREA + "/vae/qwen_image_vae.safetensors", "size": 253806246, "sha256": "a70580f0213e67967ee9c95f05bb400e8fb08307e017a924bf3441223e023d1f", "folder": "vae", "filename": "qwen_image_vae.safetensors"},
    },
    "variants": [
        {"id": "int8", "label": "INT8", "quality": 3, "min_vram_gb": 12, "min_ram_gb": 32, "workflow_key": "safetensors",
         "note": "Das Modell ist 12,6 GB groß: läuft auf 12 GB VRAM nur mit Auslagerung in den RAM (32 GB RAM nötig).", "roles": {"krea2_unet_int8": "diffusion", "krea2_te_qwen3vl": "text_encoder", "krea2_vae": "vae"}},
    ],
    "workflows": {
        "t2i": {
            "safetensors": {
                "unet": {"class_type": "UNETLoader", "inputs": {"unet_name": "krea2_turbo_int8_convrot.safetensors", "weight_dtype": "default"}},
                "te": {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen3vl_4b_fp8_scaled.safetensors", "type": "krea2", "device": "default"}},
                "vae": {"class_type": "VAELoader", "inputs": {"vae_name": "qwen_image_vae.safetensors"}},
                "lora_1": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["unet", 0], "lora_name": "", "strength_model": 1.0}},
                "lora_2": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["lora_1", 0], "lora_name": "", "strength_model": 1.0}},
                "lora_3": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["lora_2", 0], "lora_name": "", "strength_model": 1.0}},
                "pos": {"class_type": "CLIPTextEncode", "inputs": {"clip": ["te", 0], "text": ""}},
                "neg": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["pos", 0]}},
                "latent": {"class_type": "EmptyLatentImage", "inputs": {"width": 1024, "height": 1024, "batch_size": 1}},
                "ks": {"class_type": "KSampler", "inputs": {"model": ["lora_3", 0], "positive": ["pos", 0], "negative": ["neg", 0], "latent_image": ["latent", 0], "seed": 0, "steps": 8, "cfg": 1, "sampler_name": "euler", "scheduler": "simple", "denoise": 1.0}},
                "dec": {"class_type": "VAEDecode", "inputs": {"samples": ["ks", 0], "vae": ["vae", 0]}},
                "save": {"class_type": "SaveImage", "inputs": {"images": ["dec", 0], "filename_prefix": "Filmwerk/Krea2"}},
            },
            "bindings": {
                "prompt": [{"node": "pos", "input": "text"}],
                "seed": [{"node": "ks", "input": "seed"}],
                "steps": [{"node": "ks", "input": "steps"}],
                "width": [{"node": "latent", "input": "width"}],
                "height": [{"node": "latent", "input": "height"}],
                "count": [{"node": "latent", "input": "batch_size"}],
                "lora_slots": ["lora_1", "lora_2", "lora_3"],
                "lora_chain_source": ["unet", 0],
                "lora_chain_consumer": {"node": "ks", "input": "model"},
            },
        },
    },
}
recipes.append(krea)

# ---------------------------------------------------------------- SDXL Base 1.0 (template image_sdxl_simple.json)
SDXL_NEG = "color, colored, lowres, blurry, out of focus, deformed, bad anatomy, extra limbs, mutated, watermark, text, logo, signature"
recipes.append({
    "id": "sdxl-base",
    "kind": "image",
    "name": "SDXL Base 1.0",
    "tagline": "Der Klassiker: 6,5 GB, Negativ-Prompt, läuft auf jeder Karte",
    "description": "Stability AIs SDXL Base 1.0 als klassisches Checkpoint-Modell: 25 Schritte, CFG 7, mit Negativ-Prompt. Nur 6,5 GB groß und damit auch auf schwächeren Karten schnell. Ideal für alle, die unzählige SDXL-LoRAs aus der Community nutzen wollen.",
    "license": {"name": "CreativeML OpenRAIL++-M", "url": "https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0", "gated": False, "note": "Offene Lizenz mit Nutzungsbedingungen (OpenRAIL++)."},
    "modes": ["t2i"],
    "supports": [],
    "fps": 24,
    "frame_rule": "ltx",
    "duration": {"min": 1, "max": 1, "default": 1},
    "resolution": {"default": "1.0", "aspects": ["1:1", "16:9", "9:16", "4:3", "3:4"], "resolutions": [
        {"id": "1.0", "label": "Standard (1 MP)", "megapixels": 1.05},
    ]},
    "defaults": {"aspect": "1:1", "resolution": "1.0", "duration": 1, "steps": 25, "seed": -1, "loras": []},
    "min_comfyui": "0.50.0",
    "custom_nodes": [],
    "files": {
        "sdxl_checkpoint": {"title": "Checkpoint SDXL Base 1.0", "kind": "checkpoint", "url": SDXL, "size": 6938078334, "sha256": "31e35c80fc4829d14f90153f4c74cd59c90b779f6afe05a74cd6120b893f7e5b", "folder": "checkpoints", "filename": "sd_xl_base_1.0.safetensors"},
    },
    "variants": [
        {"id": "standard", "label": "Standard", "quality": 2, "min_vram_gb": 8, "min_ram_gb": 16, "workflow_key": "safetensors",
         "note": "Läuft ab 8 GB VRAM.", "roles": {"sdxl_checkpoint": "checkpoint"}},
    ],
    "workflows": {
        "t2i": {
            "safetensors": {
                "ckpt": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "sd_xl_base_1.0.safetensors"}},
                "lora_1": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["ckpt", 0], "lora_name": "", "strength_model": 1.0}},
                "lora_2": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["lora_1", 0], "lora_name": "", "strength_model": 1.0}},
                "lora_3": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["lora_2", 0], "lora_name": "", "strength_model": 1.0}},
                "pos": {"class_type": "CLIPTextEncode", "inputs": {"clip": ["ckpt", 1], "text": ""}},
                "neg": {"class_type": "CLIPTextEncode", "inputs": {"clip": ["ckpt", 1], "text": SDXL_NEG}},
                "latent": {"class_type": "EmptyLatentImage", "inputs": {"width": 1024, "height": 1024, "batch_size": 1}},
                "ks": {"class_type": "KSampler", "inputs": {"model": ["lora_3", 0], "positive": ["pos", 0], "negative": ["neg", 0], "latent_image": ["latent", 0], "seed": 0, "steps": 25, "cfg": 7, "sampler_name": "dpmpp_2m", "scheduler": "karras", "denoise": 1.0}},
                "dec": {"class_type": "VAEDecode", "inputs": {"samples": ["ks", 0], "vae": ["ckpt", 2]}},
                "save": {"class_type": "SaveImage", "inputs": {"images": ["dec", 0], "filename_prefix": "Filmwerk/SDXL"}},
            },
            "bindings": {
                "prompt": [{"node": "pos", "input": "text"}],
                "negative": [{"node": "neg", "input": "text"}],
                "seed": [{"node": "ks", "input": "seed"}],
                "steps": [{"node": "ks", "input": "steps"}],
                "width": [{"node": "latent", "input": "width"}],
                "height": [{"node": "latent", "input": "height"}],
                "count": [{"node": "latent", "input": "batch_size"}],
                "lora_slots": ["lora_1", "lora_2", "lora_3"],
                "lora_chain_source": ["ckpt", 0],
                "lora_chain_consumer": {"node": "ks", "input": "model"},
            },
        },
    },
})

idx_path = os.path.join(ROOT, "recipes", "index.json")
idx = json.load(open(idx_path, encoding="utf-8"))
for r in recipes:
    path = os.path.join(ROOT, "recipes", r["id"] + ".json")
    json.dump(r, open(path, "w", encoding="utf-8"), indent=1, ensure_ascii=False)
    if r["id"] not in idx["recipes"]:
        idx["recipes"].append(r["id"])
    print("wrote", path)
json.dump(idx, open(idx_path, "w", encoding="utf-8"), indent=1)
