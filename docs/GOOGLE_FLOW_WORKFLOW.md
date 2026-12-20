# Google Flow / Nano Banana Asset Workflow (`spzeni`)

This repo uses the browser-based **Google Flow (Nano Banana)** generation workflow originally documented in [`spotco/roblox_ads_analysis`](https://github.com/spotco/roblox_ads_analysis/tree/main/GoogleFlow):

- Upstream reference docs: [`GoogleFlow/README.md`](https://github.com/spotco/roblox_ads_analysis/blob/main/GoogleFlow/README.md)
- Upstream scripts: [`GoogleFlow/flow_client.py`](https://github.com/spotco/roblox_ads_analysis/blob/main/GoogleFlow/flow_client.py), [`GoogleFlow/run_batch.py`](https://github.com/spotco/roblox_ads_analysis/blob/main/GoogleFlow/run_batch.py), [`GoogleFlow/make_sheets.py`](https://github.com/spotco/roblox_ads_analysis/blob/main/GoogleFlow/make_sheets.py)
- Browser session convention: [`NOTES.md`](https://github.com/spotco/roblox_ads_analysis/blob/main/NOTES.md) (authenticated browser session driven via `brave-devtools` / `brave-devtools-mcp`, with zero cookie/token export).

## Local Setup on `spzeni1`

Everything is installed user-local (no `sudo` required):

| Component | Location | Notes |
| --- | --- | --- |
| Browser | `/usr/bin/chromium` (Chromium 152) | Dedicated profile at `~/.local/share/robotrpg-tools/flow-chrome-profile` (required by Chromium 136+ for `--remote-debugging-port`) |
| `brave-devtools` / `brave-devtools-mcp` | Global npm via mise (`brave-mcp@1.15.0`) | Connects to `http://127.0.0.1:9222` |
| Python tools venv | `~/.local/share/robotrpg-tools/venv/bin/python` | Includes `pillow` and `requests` |
| Repo scripts | [`scripts/google_flow/`](../scripts/google_flow/) | Linux-adapted copy of `roblox_ads_analysis/GoogleFlow/` |
| Blender | `~/.local/bin/blender` (`5.3.1`) | User-local official Linux tarball in `~/.local/opt/blender-5.3.1-linux-x64` |
| Blender MCP | `~/.local/bin/mcp-for-blender` (`2.6.7`) | Addon installed & enabled at `~/.config/blender/5.3/scripts/addons/blender_mcp.py` (port `9876`) |
| Codex MCP servers | `~/.codex/config.toml` | `blender` and `brave-devtools` registered via `codex mcp add` |

## Running Google Flow Asset Generation

1. **Start the dedicated Flow browser window** (once; sign into your Google account if prompted):
   ```bash
   ./scripts/start_flow_browser.sh
   ```
   Open `https://flow.google.com/` and click **New project** to isolate the batch.

2. **Connect `brave-devtools` to it**:
   ```bash
   brave-devtools start --browserUrl http://127.0.0.1:9222 --workspace="$(pwd)"
   brave-devtools list_pages --output-format=json
   ```

3. **Dry-run and run a batch manifest**:
   ```bash
   PY="$HOME/.local/share/robotrpg-tools/venv/bin/python"
   "$PY" scripts/google_flow/run_batch.py --jobs path/to/jobs.json --out tmp/flow_run/raw --dry-run
   "$PY" scripts/google_flow/run_batch.py \
     --jobs path/to/jobs.json \
     --out tmp/flow_run/raw \
     --configure \
     --model "Nano Banana 3" \
     --resolution 2k \
     --thinking High \
     --count-per-prompt 2 \
     --wave-size 3
   ```

4. **Review and export**:
   - Inspect generated PNGs alongside existing pilots (`public/assets/pilots/`) and archived references (`archive/mbmf/`).
   - For transparent pilot cutouts, verify alpha background removal and resize cleanly to `512x512` RGBA PNGs matching `public/assets/pilots/*.png`.

## Key Gotchas (from `roblox_ads_analysis`)

1. **Ingredient chips reset on submit**: `submit_prompt()` re-attaches the reference asset before every prompt.
2. **DOM virtualization**: Flow keeps ~18 newest tiles mounted; download after each wave (`--wave-size 3` with `x2`).
3. **Progress regex**: Match `/\b\d{1,3}%/` (no trailing `\b` after `%`).
4. **Full 2K downloads (`=s0`)**: Fetch `=s0` URLs inside the authenticated page context (`{ credentials: 'include' }`) instead of touching browser download dialogs.
5. **Chromium 136+ remote debugging**: `--remote-debugging-port` is ignored on the default `~/.config/chromium` profile; always use a dedicated `--user-data-dir` (handled by `scripts/start_flow_browser.sh`).

## Running Blender + MCP

- **Interactive GUI mode (for `mcp-for-blender` on port `9876`)**:
  ```bash
  ./scripts/start_blender_mcp.sh
  ```
- **Headless batch build / render / `.glb` export**:
  ```bash
  ~/.local/bin/blender --background --python scripts/blender/<script>.py
  ```
  Note: `blender_mcp` only starts its socket server in GUI mode (`bpy.app.background == False`). For deterministic CI/agent asset builds and multi-angle orthographic renders, headless Blender Python scripts are also supported.

## Multi-Agent Roles on `spzeni1`

- **Coordinator**: Antigravity (Gemini Helium)
- **Design Director & Reviewer (code, images, 3D renders)**: `codex exec -m gpt-6.3-astra ...` (supports `-i <image>` for visual review and MCP servers `blender` / `brave-devtools`)
- **Implementor (evaluated)**: `/home/spotco/dev/local_llm/run/unix/opencode-glimmer15-g4.sh --no-mcp run ...` (pinned to `spotco-glimmer15/glimmer_1_5` at `http://127.0.0.1:18102/v1`)
