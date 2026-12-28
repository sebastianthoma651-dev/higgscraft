"""API-format workflow builders (ComfyUI /prompt format) for the Filmwerk recipes.

Every node type, input name and default below was taken from the installed
ComfyUI v0.50.0 /api/object_info and the official workflow templates
(comfyui-workflow-templates-json 0.11.145). gen_recipes.py validates every
generated workflow against object_info before writing it.
"""
import copy


def n(class_type, **inputs):
    return {"class_type": class_type, "inputs": inputs}


def ltx(mode, loader="safetensors"):
    """LTX 2.5 (distilled) two-stage workflow: half-res -> latent x2 upscale -> refine."""
    unet = n("UNETLoader", unet_name="ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors", weight_dtype="default") \
        if loader == "safetensors" else n("UnetLoaderGGUF", unet_name="ltx-2.5-22b-distilled-Q4_K_M.gguf")
    g = {
        "unet": unet,
        "ctx": n("LTXVContextWindows", model=["unet", 0], context_length=145, context_overlap=40,
                 context_schedule="standard_uniform", context_stride=1, closed_loop=False,
                 fuse_method="pyramid", freenoise=True, retain_first_frame=False, split_conds_to_windows=False),
        "lora_1": n("LoraLoaderModelOnly", model=["unet", 0], lora_name="", strength_model=1.0),
        "lora_2": n("LoraLoaderModelOnly", model=["lora_1", 0], lora_name="", strength_model=1.0),
        "lora_3": n("LoraLoaderModelOnly", model=["lora_2", 0], lora_name="", strength_model=1.0),
        "te": n("CLIPLoader", clip_name="gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors", type="ltxv", device="default"),
        "vae": n("VAELoader", vae_name="ltx-2.5-video-vae-bf16.safetensors"),
        "audio_vae": n("VAELoader", vae_name="ltx-2.5-audio-vae-bf16.safetensors"),
        "upscaler": n("LatentUpscaleModelLoader", model_name="ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors"),
        "pos": n("CLIPTextEncode", text="", clip=["te", 0]),
        "neg": n("CLIPTextEncode", text="blurry, out of focus, overexposed, underexposed, low contrast, washed out colors, excessive noise, grainy texture, poor lighting, flickering, distorted proportions, deformed",
                 clip=["te", 0]),
        "cond": n("LTXVConditioning", positive=["pos", 0], negative=["neg", 0], frame_rate=24.0),
        "guider": n("LTXVDualCFGGuider", model=["ctx", 0], positive=["cond", 0], negative=["cond", 1], video_cfg=1.0, audio_cfg=1.0),
        "noise1": n("RandomNoise", noise_seed=42),
        "noise2": n("RandomNoise", noise_seed=42),
        "sampler": n("KSamplerSelect", sampler_name="euler_ancestral"),
        "sigmas1": n("ManualSigmas", sigmas="1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0"),
        "sigmas2": n("ManualSigmas", sigmas="0.85, 0.7250, 0.4219, 0.0"),
        "latent1": n("EmptyLTXVLatentVideo", width=672, height=384, length=97, batch_size=1),
        "audio_latent": n("LTXVEmptyLatentAudio", audio_vae=["audio_vae", 0], frames_number=97, frame_rate=24, batch_size=1),
        "sample1": n("SamplerCustomAdvanced", noise=["noise1", 0], guider=["guider", 0], sampler=["sampler", 0],
                     sigmas=["sigmas1", 0], latent_image=["av1", 0]),
        "sep1": n("LTXVSeparateAVLatent", av_latent=["sample1", 0]),
        "up": n("LTXVLatentUpsampler", samples=["sep1", 0], upscale_model=["upscaler", 0], vae=["vae", 0]),
        "sample2": n("SamplerCustomAdvanced", noise=["noise2", 0], guider=["guider", 0], sampler=["sampler", 0],
                     sigmas=["sigmas2", 0], latent_image=["av2", 0]),
        "sep2": n("LTXVSeparateAVLatent", av_latent=["sample2", 0]),
        "decode": n("VAEDecodeTiled", samples=["sep2", 0], vae=["vae", 0], tile_size=512, overlap=64, temporal_size=64, temporal_overlap=16),
        "audio_decode": n("LTXVAudioVAEDecode", samples=["sep2", 1], audio_vae=["audio_vae", 0]),
        "video": n("CreateVideo", images=["decode", 0], audio=["audio_decode", 0], fps=24.0),
        "save": n("SaveVideo", video=["video", 0], filename_prefix="video/Filmwerk_LTX", format="auto", codec="auto", **{"format.codec": "auto"}),
    }
    if mode == "t2v":
        g["av1"] = n("LTXVConcatAVLatent", video_latent=["latent1", 0], audio_latent=["audio_latent", 0])
        g["av2"] = n("LTXVConcatAVLatent", video_latent=["up", 0], audio_latent=["sep1", 1])
    elif mode == "i2v":
        g["img"] = n("LoadImage", image="example.png")
        g["scale"] = n("ImageScale", image=["img", 0], upscale_method="lanczos", width=1344, height=768, crop="center")
        g["prep"] = n("LTXVPreprocess", image=["scale", 0], img_compression=18)
        g["i2v1"] = n("LTXVImgToVideoInplace", vae=["vae", 0], image=["prep", 0], latent=["latent1", 0], strength=0.7, bypass=False)
        g["i2v2"] = n("LTXVImgToVideoInplace", vae=["vae", 0], image=["prep", 0], latent=["up", 0], strength=1.0, bypass=False)
        g["av1"] = n("LTXVConcatAVLatent", video_latent=["i2v1", 0], audio_latent=["audio_latent", 0])
        g["av2"] = n("LTXVConcatAVLatent", video_latent=["i2v2", 0], audio_latent=["sep1", 1])
    elif mode == "flf2v":
        # First/last frame exactly like the official "First & Last Frame to Video (LTX-2.5)"
        # template: single pass, LTXVAddGuide at frame 0 and -1, then LTXVCropGuides on the
        # video latent after sampling. Runs at full target resolution (no upscaler stage).
        g["img"] = n("LoadImage", image="example.png")
        g["img_last"] = n("LoadImage", image="example.png")
        g["scale"] = n("ImageScale", image=["img", 0], upscale_method="lanczos", width=672, height=384, crop="center")
        g["scale_last"] = n("ImageScale", image=["img_last", 0], upscale_method="lanczos", width=672, height=384, crop="center")
        g["prep"] = n("LTXVPreprocess", image=["scale", 0], img_compression=18)
        g["prep_last"] = n("LTXVPreprocess", image=["scale_last", 0], img_compression=18)
        g["guide1"] = n("LTXVAddGuide", positive=["cond", 0], negative=["cond", 1], vae=["vae", 0], latent=["latent1", 0],
                        image=["prep", 0], frame_idx=0, strength=0.7)
        g["guide2"] = n("LTXVAddGuide", positive=["guide1", 0], negative=["guide1", 1], vae=["vae", 0], latent=["guide1", 2],
                        image=["prep_last", 0], frame_idx=-1, strength=0.7)
        g["guider"]["inputs"]["positive"] = ["guide2", 0]
        g["guider"]["inputs"]["negative"] = ["guide2", 1]
        g["av1"] = n("LTXVConcatAVLatent", video_latent=["guide2", 2], audio_latent=["audio_latent", 0])
        g["latent_main"] = n("LTXVCropGuides", positive=["guide2", 0], negative=["guide2", 1], latent=["sep1", 0])
        g["decode"]["inputs"]["samples"] = ["latent_main", 2]
        g["audio_decode"]["inputs"]["samples"] = ["sep1", 1]
        for k in ("up", "sample2", "sep2"):
            g.pop(k, None)
    else:
        raise ValueError(mode)
    return g


def h3(mode, loader="safetensors", pika=False, ref=False):
    """MiniMax H3 (fl2va / ref2va) workflow; `pika=True` produces the Pika H3 Flex variant
    (same base, built-in Pika LoRA, LCM sampler + official manual sigmas)."""
    if pika:
        unet = n("UNETLoader", unet_name="minimax_h3_fl2va_pruned_int8_convrot.safetensors", weight_dtype="default") \
            if loader == "safetensors" else n("UnetLoaderGGUF", unet_name="minimax_h3_fl2va_pruned-Q4_K.gguf")
    elif ref:
        unet = n("UNETLoader", unet_name="minimax_h3_ref2va_pruned_int8_convrot.safetensors", weight_dtype="default") \
            if loader == "safetensors" else n("UnetLoaderGGUF", unet_name="minimax_h3_ref2va_pruned-Q4_K.gguf")
    else:
        unet = n("UNETLoader", unet_name="minimax_h3_fl2va_pruned_int8_convrot.safetensors", weight_dtype="default") \
            if loader == "safetensors" else n("UnetLoaderGGUF", unet_name="minimax_h3_fl2va_pruned-Q4_K.gguf")
    lora1 = n("LoraLoaderModelOnly", model=["unet", 0],
              lora_name="pika_h3_flex_fl2va_v1_bf16.safetensors" if pika else "", strength_model=1.0)
    g = {
        "unet": unet,
        "lora_1": lora1,
        "lora_2": n("LoraLoaderModelOnly", model=["lora_1", 0], lora_name="", strength_model=1.0),
        "lora_3": n("LoraLoaderModelOnly", model=["lora_2", 0], lora_name="", strength_model=1.0),
        "lora_4": n("LoraLoaderModelOnly", model=["lora_3", 0], lora_name="", strength_model=1.0),
        "ctx": n("MiniMaxH3ContextWindows", model=None, context_length=124, context_overlap=39,
                 fuse_method="pyramid", freenoise=True, split_conds_to_windows=False, sequential_steps=0, carry_frames=5),
        "clip": n("CLIPLoader", clip_name="qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors", type="minimax", device="default"),
        "vae": n("VAELoader", vae_name="minimax_h3_video_vae_int8_convrot.safetensors"),
        "audio_vae": n("VAELoader", vae_name="minimax_h3_audio_vae_fp32.safetensors"),
        "noise": n("RandomNoise", noise_seed=42),
        "guider": n("BasicGuider", model=["ctx", 0], conditioning=["cond", 0]),
        "pick": n("KSamplerSelect", sampler_name="lcm" if pika else "res_multistep"),
        "sigmas": (n("ManualSigmas", sigmas="1.0, 0.972973, 0.923077, 0.8, 0.571429, 0.333333, 0.0") if pika
                   else n("BasicScheduler", model=["ctx", 0], scheduler="simple", steps=20, denoise=1.0)),
        "sample": n("SamplerCustomAdvanced", noise=["noise", 0], guider=["guider", 0], sampler=["pick", 0],
                    sigmas=["sigmas", 0], latent_image=["cond", 1]),
        "frames": n("VAEDecode", samples=["sample", 0], vae=["vae", 0]),
        "sound": n("VAEDecodeAudio", samples=["sample", 0], vae=["audio_vae", 0]),
        "video": n("CreateVideo", images=["frames", 0], audio=["sound", 0], fps=24.0),
        "save": n("SaveVideo", video=["video", 0],
                  filename_prefix="video/Filmwerk_Pika" if pika else "video/Filmwerk_MiniMaxH3",
                  format="auto", codec="auto", **{"format.codec": "auto"}),
    }
    # optional LoRA slots sit between the built-in (or unet) and ctx
    if pika:
        g.pop("lora_4")
        chain_order = ["lora_1", "lora_2", "lora_3"]
    else:
        chain_order = ["lora_1", "lora_2", "lora_3", "lora_4"]
    src = ["unet", 0]
    for lid in chain_order:
        g[lid]["inputs"]["model"] = src
        src = [lid, 0]
    g["ctx"]["inputs"]["model"] = src
    if ref:
        g["cond"] = n("MiniMaxH3ReferenceToVideo", clip=["clip", 0], prompt="", width=864, height=480, length=124,
                      ref_image_size="match", vae=["vae", 0], audio_vae=["audio_vae", 0])
        g["ref_img_0"] = n("LoadImage", image="example.png")
        g["cond"]["inputs"]["ref_images.ref_image_0"] = ["ref_img_0", 0]
    else:
        g["cond"] = n("MiniMaxH3ImageToVideo", clip=["clip", 0], vae=["vae", 0], prompt="", width=864, height=480, length=124)
        if mode in ("i2v", "flf2v"):
            g["first_frame"] = n("LoadImage", image="example.png")
            g["cond"]["inputs"]["first_frame"] = ["first_frame", 0]
        if mode == "flf2v":
            g["last_frame"] = n("LoadImage", image="example.png")
            g["cond"]["inputs"]["last_frame"] = ["last_frame", 0]
    return g


# ---------------------------------------------------------------------------
# Bindings: UI control -> node inputs
# ---------------------------------------------------------------------------

def ltx_bindings(mode):
    b = {
        "prompt": [{"node": "pos", "input": "text"}],
        "negative": [{"node": "neg", "input": "text"}],
        "seed": [{"node": "noise1", "input": "noise_seed"}, {"node": "noise2", "input": "noise_seed"}],
        "width": [{"node": "latent1", "input": "width", "scale": 0.5 if mode != "flf2v" else 1.0}],
        "height": [{"node": "latent1", "input": "height", "scale": 0.5 if mode != "flf2v" else 1.0}],
        "frames": [{"node": "latent1", "input": "length"}, {"node": "audio_latent", "input": "frames_number"}],
        "lora_slots": ["lora_1", "lora_2", "lora_3"] if mode != "flf2v" else ["lora_1", "lora_2", "lora_3"],
        "lora_chain_source": ["unet", 0],
        "lora_chain_consumer": {"node": "ctx", "input": "model"},
    }
    if mode == "i2v":
        b["image"] = [{"node": "img", "input": "image"}]
        b["width"].append({"node": "scale", "input": "width"})
        b["height"].append({"node": "scale", "input": "height"})
    if mode == "flf2v":
        b["first_frame"] = [{"node": "img", "input": "image"}]
        b["last_frame"] = [{"node": "img_last", "input": "image"}]
        b["width"] += [{"node": "scale", "input": "width"}, {"node": "scale_last", "input": "width"}]
        b["height"] += [{"node": "scale", "input": "height"}, {"node": "scale_last", "input": "height"}]
    return b


def h3_bindings(mode, pika=False, ref=False):
    b = {
        "prompt": [{"node": "cond", "input": "prompt"}],
        "negative": [],
        "seed": [{"node": "noise", "input": "noise_seed"}],
        "width": [{"node": "cond", "input": "width"}],
        "height": [{"node": "cond", "input": "height"}],
        "frames": [{"node": "cond", "input": "length"}],
        "lora_slots": ["lora_1", "lora_2", "lora_3"] if pika else ["lora_1", "lora_2", "lora_3", "lora_4"],
        "lora_chain_source": ["unet", 0],
        "lora_chain_consumer": {"node": "ctx", "input": "model"},
    }
    if pika:
        b["builtin_lora"] = {"node": "lora_1", "name": "pika_h3_flex_fl2va_v1_bf16.safetensors"}
        b["lora_slots"] = ["lora_2", "lora_3"]
    else:
        b["steps"] = [{"node": "sigmas", "input": "steps"}]
    if mode in ("i2v", "flf2v"):
        b["image"] = [{"node": "first_frame", "input": "image"}]
        b["first_frame"] = [{"node": "first_frame", "input": "image"}]
    if mode == "flf2v":
        b["last_frame"] = [{"node": "last_frame", "input": "image"}]
    if ref:
        b["ref_images"] = [{"slot": "ref_images.ref_image_%d", "prefix": "ref_img_"}]
        b["ref_videos"] = [{"slot": "ref_videos.ref_video_%d", "prefix": "ref_vid_"}]
        b["ref_audios"] = [{"slot": "ref_audios.ref_audio_%d", "prefix": "ref_aud_"}]
    return b
