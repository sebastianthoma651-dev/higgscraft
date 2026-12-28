# Higgscraft

Local AI video and image studio for Windows. Higgscraft is a desktop app (Tauri 2 + Rust backend, React 19 + TypeScript frontend) that drives an unmodified [ComfyUI](https://github.com/comfyanonymous/ComfyUI) on your own GPU — no cloud, no accounts.

## Features

- **Video**: Text to Video, Reference to Video, Image to Video, First & Last Frame (LTX 2.5, MiniMax H3, Pika H3 Flex)
- **Image**: Text to Image, Image to Image, Character Sheet, Upscale (Z-Image Turbo, FLUX.2 Klein, Krea 2 Turbo, SDXL)
- **Models**: one-click download of missing model files with checksum verification, resumable downloads, size/VRAM hints, install and remove from the app
- **Gallery, queue and history** of everything you generate
- **Presets** and **Discover** feed for inspiration
- **English and German** UI
- **MCP server** (`higgscraft-mcp.exe`) so AI assistants can generate images and videos through the app

## Requirements

- Windows 10/11 with an NVIDIA GPU (VRAM depends on the model)
- Node.js 20+ and Rust (only for building from source)
- A ComfyUI installation (ComfyUI Desktop or portable). Higgscraft detects it, starts it and connects to it on `127.0.0.1:8188`
- Free disk space for models (models are downloaded separately, not bundled)

## Install

Download the latest release:

- **Installer**: `Higgscraft_1.0.0_x64-setup.exe`
- **Portable**: `Higgscraft_1.0.0_portable.zip` — unzip and run `Higgscraft.exe`

On first start, open **Settings** and point Higgscraft to your ComfyUI folder and a download folder for models. Then open **Models** and download the variants you want.

## How models work

Every model is one JSON file in `recipes/` — prompts, parameters, workflow templates (ComfyUI API format), bindings and file download info. Adding a model or a mode does not require code changes: drop a recipe into `recipes/`, rebuild (or copy it into the portable `recipes/` folder) and it appears in the app.

Recipes define files with URLs and SHA-256 hashes; Higgscraft never moves or deletes existing model files on its own, and tokens for gated downloads are stored in the Windows Credential Manager.

## Build from source

```bash
npm install
npm run tauri build
```

The exe and NSIS installer are written to the Tauri target directory (`D:/filmwerk-target` in `.cargo/config.toml` by default — adjust if you build elsewhere).

Portable package:

```bash
python scripts/pack_portable.py 1.0.0
```

Type check: `npx tsc --noEmit -p .`

## Configuration and data

- Settings, history and generated media: `%APPDATA%\de.filmwerk.studio`
- Download folder: chosen in Settings (default on `D:`/`E:`)
- ComfyUI connection: local, port 8188
