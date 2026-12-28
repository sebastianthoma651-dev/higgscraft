"""Writes recipes/z-image-turbo.json. Node names, loader types, sampler settings and file names follow the
official ComfyUI template image_z_image_turbo_int8.json (ComfyUI 0.50.0 workflow templates)."""
import json, os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HF = "https://huggingface.co/Comfy-Org/Z-Image-Turbo/resolve/main/split_files"

BASE = {
    "unet": {"class_type": "UNETLoader", "inputs": {"unet_name": "z_image_turbo_int8_convrot.safetensors", "weight_dtype": "default"}},
    "te": {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen_3_4b_fp8_mixed.safetensors", "type": "lumina2", "device": "default"}},
    "vae": {"class_type": "VAELoader", "inputs": {"vae_name": "ae.safetensors"}},
    "pos": {"class_type": "CLIPTextEncode", "inputs": {"clip": ["te", 0], "text": ""}},
    "neg": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["pos", 0]}},
    "model": {"class_type": "ModelSamplingAuraFlow", "inputs": {"model": ["unet", 0], "shift": 3}},
    "lora_1": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["model", 0], "lora_name": "", "strength_model": 1.0}},
    "lora_2": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["lora_1", 0], "lora_name": "", "strength_model": 1.0}},
    "lora_3": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["lora_2", 0], "lora_name": "", "strength_model": 1.0}},
    "ks": {"class_type": "KSampler", "inputs": {"model": ["lora_3", 0], "positive": ["pos", 0], "negative": ["neg", 0], "latent_image": ["latent", 0], "seed": 0, "steps": 8, "cfg": 1, "sampler_name": "res_multistep", "scheduler": "simple", "denoise": 1.0}},
    "dec": {"class_type": "VAEDecode", "inputs": {"samples": ["ks", 0], "vae": ["vae", 0]}},
    "save": {"class_type": "SaveImage", "inputs": {"images": ["dec", 0], "filename_prefix": "Filmwerk/ZImage"}},
}
COMMON_BINDINGS = {
    "prompt": [{"node": "pos", "input": "text"}],
    "seed": [{"node": "ks", "input": "seed"}],
    "steps": [{"node": "ks", "input": "steps"}],
    "lora_slots": ["lora_1", "lora_2", "lora_3"],
    "lora_chain_source": ["model", 0],
    "lora_chain_consumer": {"node": "ks", "input": "model"},
}


def wf(extra, bindings):
    w = json.loads(json.dumps(BASE))
    w.update(extra)
    b = json.loads(json.dumps(COMMON_BINDINGS))
    b.update(bindings)
    return w, b


# text to image: official int8 template (EmptySD3LatentImage -> KSampler, 8 steps, cfg 1, res_multistep/simple)
t2i = wf({"latent": {"class_type": "EmptySD3LatentImage", "inputs": {"width": 1024, "height": 1024, "batch_size": 1}}},
         {"width": [{"node": "latent", "input": "width"}], "height": [{"node": "latent", "input": "height"}], "count": [{"node": "latent", "input": "batch_size"}]})
# image to image: LoadImage -> ImageScale -> VAEEncode -> RepeatLatentBatch, denoise 0.55
i2i = wf({
    "src": {"class_type": "LoadImage", "inputs": {"image": ""}},
    "scale": {"class_type": "ImageScale", "inputs": {"image": ["src", 0], "upscale_method": "lanczos", "width": 1024, "height": 1024, "crop": "center"}},
    "enc": {"class_type": "VAEEncode", "inputs": {"pixels": ["scale", 0], "vae": ["vae", 0]}},
    "rep": {"class_type": "RepeatLatentBatch", "inputs": {"samples": ["enc", 0], "amount": 1}},
    "ks": {"class_type": "KSampler", "inputs": {"model": ["lora_3", 0], "positive": ["pos", 0], "negative": ["neg", 0], "latent_image": ["rep", 0], "seed": 0, "steps": 8, "cfg": 1, "sampler_name": "res_multistep", "scheduler": "simple", "denoise": 0.55}},
    "save": {"class_type": "SaveImage", "inputs": {"images": ["dec", 0], "filename_prefix": "Filmwerk/ZImage_i2i"}},
}, {"image": [{"node": "src", "input": "image"}], "width": [{"node": "scale", "input": "width"}], "height": [{"node": "scale", "input": "height"}], "count": [{"node": "rep", "input": "amount"}]})
# inpainting: LoadImage + LoadImageMask (channel red) -> VAEEncode -> SetLatentNoiseMask -> RepeatLatentBatch, denoise 1.0
inpaint = wf({
    "src": {"class_type": "LoadImage", "inputs": {"image": ""}},
    "scale": {"class_type": "ImageScale", "inputs": {"image": ["src", 0], "upscale_method": "lanczos", "width": 1024, "height": 1024, "crop": "center"}},
    "enc": {"class_type": "VAEEncode", "inputs": {"pixels": ["scale", 0], "vae": ["vae", 0]}},
    "mask": {"class_type": "LoadImageMask", "inputs": {"image": "", "channel": "red"}},
    "snm": {"class_type": "SetLatentNoiseMask", "inputs": {"samples": ["enc", 0], "mask": ["mask", 0]}},
    "rep": {"class_type": "RepeatLatentBatch", "inputs": {"samples": ["snm", 0], "amount": 1}},
    "ks": {"class_type": "KSampler", "inputs": {"model": ["lora_3", 0], "positive": ["pos", 0], "negative": ["neg", 0], "latent_image": ["rep", 0], "seed": 0, "steps": 8, "cfg": 1, "sampler_name": "res_multistep", "scheduler": "simple", "denoise": 1.0}},
    "save": {"class_type": "SaveImage", "inputs": {"images": ["dec", 0], "filename_prefix": "Filmwerk/ZImage_inpaint"}},
}, {"image": [{"node": "src", "input": "image"}], "mask": [{"node": "mask", "input": "image"}], "width": [{"node": "scale", "input": "width"}], "height": [{"node": "scale", "input": "height"}], "count": [{"node": "rep", "input": "amount"}]})
# upscale: ImageScaleBy 1.5x -> VAEEncode -> KSampler (denoise 0.35, 5 steps, dpmpp_2m_sde/beta as in the official 2k upscaler template)
upscale = wf({
    "src": {"class_type": "LoadImage", "inputs": {"image": ""}},
    "scale": {"class_type": "ImageScaleBy", "inputs": {"image": ["src", 0], "upscale_method": "lanczos", "scale_by": 1.5}},
    "enc": {"class_type": "VAEEncode", "inputs": {"pixels": ["scale", 0], "vae": ["vae", 0]}},
    "ks": {"class_type": "KSampler", "inputs": {"model": ["lora_3", 0], "positive": ["pos", 0], "negative": ["neg", 0], "latent_image": ["enc", 0], "seed": 0, "steps": 5, "cfg": 1, "sampler_name": "dpmpp_2m_sde", "scheduler": "beta", "denoise": 0.35}},
    "save": {"class_type": "SaveImage", "inputs": {"images": ["dec", 0], "filename_prefix": "Filmwerk/ZImage_up"}},
}, {"image": [{"node": "src", "input": "image"}]})

recipe = {
    "id": "z-image-turbo",
    "kind": "image",
    "name": "Z-Image Turbo",
    "tagline": "Blitzschnelle Bilder in 8 Schritten, passt auf 12 GB",
    "description": "Tongyi-MAIs offenes 6B-Bildmodell, destilliert für 8 Schritte ohne CFG. Läuft in INT8 auf 12 GB VRAM, versteht Deutsch und Englisch, auch Text im Bild. Ihr könnt tippen (Text zu Bild), ein Bild vorgeben (Bild zu Bild), Bereiche mit dem Pinsel neu malen (Inpainting) oder ein Bild 1,5-fach verfeinern (Hochskalieren).",
    "license": {"name": "Apache-2.0", "url": "https://huggingface.co/Comfy-Org/Z-Image-Turbo", "gated": False, "note": "Frei nutzbar, auch kommerziell."},
    "modes": ["t2i", "i2i", "inpaint", "upscale"],
    "supports": ["i2i", "inpaint", "upscale"],
    "fps": 24,
    "frame_rule": "ltx",
    "duration": {"min": 1, "max": 1, "default": 1},
    "resolution": {"default": "1.0", "aspects": ["1:1", "16:9", "9:16", "4:3", "3:4"], "resolutions": [
        {"id": "0.5", "label": "Klein (0,3 MP)", "megapixels": 0.262},
        {"id": "1.0", "label": "Standard (1 MP)", "megapixels": 1.05},
        {"id": "1.5", "label": "Groß (1,5 MP)", "megapixels": 1.48},
    ]},
    "defaults": {"aspect": "1:1", "resolution": "1.0", "duration": 1, "steps": 8, "seed": -1, "loras": []},
    "min_comfyui": "0.50.0",
    "custom_nodes": [],
    "files": {
        "zimg_unet_int8": {"title": "Diffusionsmodell Z-Image-Turbo (INT8)", "kind": "diffusion", "url": HF + "/diffusion_models/z_image_turbo_int8_convrot.safetensors", "size": 6201001296, "sha256": "be517ebd47c912a5626a588e1aeea43e6be4a43c0cdcd2b48a2a780d9f358635", "folder": "diffusion_models", "filename": "z_image_turbo_int8_convrot.safetensors"},
        "zimg_te_qwen3": {"title": "Text-Encoder Qwen3-4B (FP8)", "kind": "text_encoder", "url": HF + "/text_encoders/qwen_3_4b_fp8_mixed.safetensors", "size": 5631994051, "sha256": "72450b19758172c5a7273cf7de729d1c17e7f434a104a00167624cba94f68f15", "folder": "text_encoders", "filename": "qwen_3_4b_fp8_mixed.safetensors"},
        "zimg_vae_ae": {"title": "VAE (FLUX ae)", "kind": "vae", "url": HF + "/vae/ae.safetensors", "size": 335304388, "sha256": "afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38", "folder": "vae", "filename": "ae.safetensors"},
    },
    "variants": [
        {"id": "int8", "label": "INT8", "quality": 3, "min_vram_gb": 12, "min_ram_gb": 32, "workflow_key": "safetensors", "note": "Empfohlen ab 12 GB VRAM und 32 GB RAM.", "roles": {"zimg_unet_int8": "diffusion", "zimg_te_qwen3": "text_encoder", "zimg_vae_ae": "vae"}},
    ],
    "workflows": {
        "t2i": {"safetensors": t2i[0], "bindings": t2i[1]},
        "i2i": {"safetensors": i2i[0], "bindings": i2i[1]},
        "inpaint": {"safetensors": inpaint[0], "bindings": inpaint[1]},
        "upscale": {"safetensors": upscale[0], "bindings": upscale[1]},
    },
}

path = os.path.join(ROOT, "recipes", "z-image-turbo.json")
json.dump(recipe, open(path, "w", encoding="utf-8"), indent=1, ensure_ascii=False)
idx_path = os.path.join(ROOT, "recipes", "index.json")
idx = json.load(open(idx_path, encoding="utf-8"))
if "z-image-turbo" not in idx["recipes"]:
    idx["recipes"].append("z-image-turbo")
json.dump(idx, open(idx_path, "w", encoding="utf-8"), indent=1)
print("wrote", path)
