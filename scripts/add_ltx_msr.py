"""Adds the Licon MSR V2 multi-reference LoRA (workflow set "ref") to the LTX 2.5 recipe."""
import json, copy, os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
P = os.path.join(ROOT, "recipes", "ltx-2.5-distilled.json")
d = json.load(open(P, encoding="utf-8"))

MSR_NODE = "ComfyUILTX25MSRICLoRALoader"
GUIDE_NODE = "ComfyUILTX25MSRMultiReferenceGuide"
MSR_LORA = "LTX-2.5-Licon-MSR-V2.safetensors"

# --- modes / files / custom nodes ------------------------------------------------
if "reference" not in d["modes"]:
    d["modes"].append("reference")

d["files"]["msr_lora"] = {
    "title": "Multi-Referenz-LoRA (Licon MSR V2)",
    "kind": "lora",
    "url": "https://huggingface.co/LiconStudio/LTX-2.5-Multiple-Subject-Reference/resolve/main/LTX-2.5-Licon-MSR-V2.safetensors",
    "size": 2215094328,
    "sha256": "7cf982168d4f77f44b02943fb458f937f90c89335dcf7cf71b2f425e78bab713",
    "folder": "loras",
    "filename": MSR_LORA,
}

d["custom_nodes"] = [c for c in d.get("custom_nodes", []) if c.get("name") != "ComfyUI-LTX2.5-MSR"]
d["custom_nodes"].append({
    "name": "ComfyUI-LTX2.5-MSR",
    "title": "LTX 2.5 Multi-Referenz (Licon MSR)",
    "repo": "https://github.com/liconstudio/ComfyUI-LTX2.5-MSR",
    "commit": "03061c18f8a79d26f3c63931dd8e28f5e5d872a6",
    "note": "Erweitert LTX 2.5 um den Referenz-Modus mit bis zu fünf Bildern.",
})

d["mode_requirements"] = {
    "reference": {
        "files": ["msr_lora"],
        "nodes": [MSR_NODE, GUIDE_NODE],
        "custom_node": "ComfyUI-LTX2.5-MSR",
    }
}

# --- ref workflow, built from the tested t2v pipeline -----------------------------
bindings = {
    "prompt": [{"node": "pos", "input": "text"}],
    "negative": [{"node": "neg", "input": "text"}],
    "seed": [{"node": "noise1", "input": "noise_seed"}, {"node": "noise2", "input": "noise_seed"}],
    "width": [{"node": "latent1", "input": "width", "scale": 0.5}],
    "height": [{"node": "latent1", "input": "height", "scale": 0.5}],
    "frames": [{"node": "latent1", "input": "length"}, {"node": "audio_latent", "input": "frames_number"}],
    "lora_slots": ["lora_1", "lora_2", "lora_3"],
    "lora_chain_source": ["unet", 0],
    "lora_chain_consumer": {"node": "msr", "input": "model"},
    "ref_images": [{"slots": ["pic1", "pic2", "pic3", "pic4", "background"], "prefix": "ref_img_", "max": 5, "nodes": ["guide1", "guide2"]}],
    "ref_audios": [{"slots": ["audio_ref1", "audio_ref2"], "prefix": "ref_aud_", "max": 2, "nodes": ["guide1", "guide2"],
                    "via": {"class_type": "LTXVAudioVAEEncode", "node": "ref_aud_enc_%d", "input": "audio", "extra": {"audio_vae": ["audio_vae", 0]}}}],
}

# User LoRA slots (lora_1..3) sit between the unet and the MSR loader: unet -> lora_1.. -> msr -> ctx
ref = {}
for key in ["safetensors", "gguf"]:
    w = copy.deepcopy(d["workflows"]["t2v"][key])
    w["msr"] = {"class_type": MSR_NODE, "inputs": {"model": ["unet", 0], "lora_name": MSR_LORA, "strength_model": 1.0}}
    w["ctx"]["inputs"]["model"] = ["msr", 0]
    w["guider"]["inputs"]["positive"] = ["guide1", 0]
    w["guider"]["inputs"]["negative"] = ["guide1", 1]
    w["guide1"] = {"class_type": GUIDE_NODE, "inputs": {
        "positive": ["cond", 0], "negative": ["cond", 1], "vae": ["vae", 0], "latent": ["latent1", 0],
        "msr_parameters": ["msr", 1], "strength": 1.0, "reference_frames": "33",
        "use_tiled_encode": False, "tile_size": 256, "tile_overlap": 64}}
    w["guide2"] = {"class_type": GUIDE_NODE, "inputs": {
        "positive": ["cond", 0], "negative": ["cond", 1], "vae": ["vae", 0], "latent": ["up", 0],
        "msr_parameters": ["msr", 1], "strength": 1.0, "reference_frames": "33",
        "use_tiled_encode": False, "tile_size": 256, "tile_overlap": 64}}
    w["av1"]["inputs"]["video_latent"] = ["guide1", 2]
    w["av2"]["inputs"]["video_latent"] = ["guide2", 2]
    w["latent_main"] = {"class_type": "LTXVCropGuides", "inputs": {
        "positive": ["guide2", 0], "negative": ["guide2", 1], "latent": ["sep2", 0]}}
    w["decode"]["inputs"]["samples"] = ["latent_main", 2]
    w["audio_decode"]["inputs"]["samples"] = ["sep2", 1]
    ref[key] = w
ref["bindings"] = bindings

d["workflows"]["ref"] = ref

json.dump(d, open(P, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
print("ok", d["modes"], list(d["workflows"].keys()), list(d["workflows"]["ref"]["safetensors"].keys()))
