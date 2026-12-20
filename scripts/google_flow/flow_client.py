"""Reusable Brave DevTools CLI automation client for Google Flow (Nano Banana).

Follows the same `brave-devtools` CLI convention used in `scripts/brave.py`:
- Uses the already-authenticated Brave browser session (no cookies/tokens exported).
- Supports uploading reference images, configuring Nano Banana 3 settings,
  submitting prompts in parallel waves, waiting for completion, and downloading
  full-resolution (`=s0`) PNG images directly from authenticated Flow `/asb/` URLs.
"""

from __future__ import annotations

import base64
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
from io import BytesIO
from pathlib import Path
from typing import Any

from PIL import Image


def _brave_cmd() -> list[str]:
    override = os.environ.get("BRAVE_DEVTOOLS_BIN")
    if override and Path(override).exists():
        return [override]
    for name in ("brave-devtools", "brave-devtools.cmd"):
        path = shutil.which(name)
        if path:
            return [path]
    npm = os.path.join(os.environ.get("APPDATA", ""), "npm", "brave-devtools.cmd")
    if npm and os.path.exists(npm):
        return [npm]
    raise RuntimeError(
        "brave-devtools CLI not found in PATH. Install brave-mcp globally or set "
        "BRAVE_DEVTOOLS_BIN, and connect it to your authenticated Chromium/Brave session."
    )


def _run_cli(*args: str, check: bool = True) -> str:
    result = subprocess.run(
        [*_brave_cmd(), *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if check and result.returncode != 0:
        raise RuntimeError(
            f"brave-devtools {' '.join(args[:2])} failed (exit {result.returncode}):\n"
            f"stdout: {result.stdout}\nstderr: {result.stderr}"
        )
    return result.stdout


def _extract_json(raw_output: str) -> Any:
    text = raw_output.strip()
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass
    for idx, ch in enumerate(text):
        if ch in ("{", "["):
            try:
                return json.loads(text[idx:])
            except json.JSONDecodeError:
                continue
    raise RuntimeError(f"Failed to parse JSON from brave-devtools output:\n{text[:500]}")


def _find_uid(snapshot: str, pattern: str) -> str | None:
    match = re.search(pattern, snapshot)
    return match.group(1) if match else None


class GoogleFlowClient:
    """High-level automation client for an open Google Flow project tab."""

    def __init__(self) -> None:
        self.page_id: str | None = None

    def _require_page_id(self) -> str:
        if not self.page_id:
            self.select_flow_tab()
        assert self.page_id is not None
        return self.page_id

    def select_flow_tab(self, project_substr: str = "flow.google.com/project/") -> dict[str, Any]:
        """Select an open Google Flow project tab (falls back to any flow.google.com tab)."""
        raw = _run_cli("list_pages", "--output-format=json")
        pages = _extract_json(raw).get("pages", [])
        target = next((p for p in pages if project_substr in p.get("url", "")), None)
        if not target:
            target = next((p for p in pages if "flow.google.com" in p.get("url", "")), None)
        if not target:
            raise RuntimeError(
                "No Google Flow tab found. Run ./scripts/start_flow_browser.sh, sign into "
                "https://flow.google.com/, and open a project tab first."
            )
        self.page_id = str(target["id"])
        _run_cli("select_page", self.page_id)
        return target

    def snapshot(self) -> str:
        return _run_cli("take_snapshot", self._require_page_id())

    def click(self, uid: str) -> None:
        _run_cli("click", self._require_page_id(), uid)

    def type_text(self, text: str) -> None:
        _run_cli("type_text", self._require_page_id(), text)

    def upload_file(self, uid: str, file_path: str | Path) -> None:
        _run_cli("upload_file", self._require_page_id(), uid, str(Path(file_path).resolve()))

    def eval_js(self, js_function: str, file_path: str | Path | None = None) -> Any:
        encoded = base64.b64encode(js_function.encode("utf-8")).decode("ascii")
        wrapper = (
            "async () => { const __f = eval(atob('"
            + encoded
            + "')); return await __f(); }"
        )
        cmd = ["evaluate_script", wrapper, "--pageId", self._require_page_id(), "--output-format=json"]
        if file_path is not None:
            cmd.extend(["--filePath", str(Path(file_path).resolve())])
        stdout = _run_cli(*cmd)
        if file_path is not None:
            raw = Path(file_path).read_text(encoding="utf-8")
            return _extract_json(raw)

        payload = _extract_json(stdout)
        if isinstance(payload, list) and payload and "text" in payload[0]:
            text = payload[0]["text"]
        elif isinstance(payload, dict) and "message" in payload:
            text = payload["message"]
        else:
            return payload

        if "Script ran on page and returned:" in text:
            m = re.search(r"```json\s*([\s\S]*?)\s*```", text)
            if m:
                return json.loads(m.group(1))
            m = re.search(r"returned:\n([\s\S]+)", text)
            if m:
                raw_ret = re.sub(r"^```json\s*|\s*```$", "", m.group(1).strip(), flags=re.MULTILINE)
                return json.loads(raw_ret)
        if text.startswith("Error:"):
            raise RuntimeError(text)
        return text

    def configure_settings(
        self,
        model: str = "Nano Banana 3",
        resolution: str = "2k",
        thinking: str = "High",
        count: str = "x2",
    ) -> None:
        """Configure Flow image generation settings via the Settings popover."""
        snap = self.snapshot()
        trig = _find_uid(snap, r'uid=(\S+) button "Settings trigger"')
        if not trig:
            raise RuntimeError("Settings trigger button not found on Flow page.")
        self.click(trig)
        time.sleep(0.5)

        snap = self.snapshot()
        # Ensure Image mode is active
        img_uid = _find_uid(snap, r'uid=(\S+) radio "Image"(?!.*checked)')
        if img_uid:
            self.click(img_uid)
            time.sleep(0.3)
            snap = self.snapshot()

        # Select model family
        model_btn = _find_uid(snap, r'uid=(\S+) button "Select model family"')
        if model_btn:
            self.click(model_btn)
            time.sleep(0.4)
            snap = self.snapshot()
            item_uid = _find_uid(snap, rf'uid=(\S+) menuitem "[^"]*{re.escape(model)}[^"]*"')
            if item_uid:
                self.click(item_uid)
                time.sleep(0.4)
                snap = self.snapshot()

        # Resolution, thinking level, output count
        for label in (resolution, thinking, count):
            uid = _find_uid(snap, rf'uid=(\S+) radio "{re.escape(label)}"(?!.*checked)')
            if uid:
                self.click(uid)
                time.sleep(0.25)
                snap = self.snapshot()

        # Close settings popover reliably via Escape
        _run_cli("press_key", self._require_page_id(), "Escape", check=False)
        time.sleep(0.3)

    def upload_references(self, file_paths: list[str | Path], timeout_sec: int = 45) -> None:
        """Upload one or more local reference images into the current Flow project library."""
        unique_paths = []
        seen = set()
        for fp in file_paths:
            resolved = str(Path(fp).resolve())
            if resolved not in seen:
                seen.add(resolved)
                unique_paths.append(resolved)
        if not unique_paths:
            return

        snap = self.snapshot()
        add_uid = _find_uid(snap, r'uid=(\S+) button "Add ingredients to the prompt box"')
        if not add_uid:
            raise RuntimeError("Add ingredients button not found.")
        self.click(add_uid)
        time.sleep(0.7)

        for fp in unique_paths:
            snap = self.snapshot()
            fname = Path(fp).name
            if f'option "{fname}' in snap:
                continue  # Already present in project asset list
            up_uid = _find_uid(snap, r'uid=(\S+) button "Upload media"')
            if not up_uid:
                raise RuntimeError("Upload media button not found in Add assets dialog.")
            self.upload_file(up_uid, fp)
            time.sleep(1.8)

        # Wait for all uploads to finish
        deadline = time.time() + timeout_sec
        while time.time() < deadline:
            still_uploading = self.eval_js("() => document.body.innerText.includes('Uploading ')")
            if not still_uploading:
                break
            time.sleep(1.0)

        snap = self.snapshot()
        close_uid = _find_uid(snap, r'uid=(\S+) button "Close"')
        if close_uid:
            self.click(close_uid)
            time.sleep(0.4)

    def submit_prompt(self, prompt_text: str, ref_substr: str | None = None) -> None:
        """Attach an optional uploaded reference image, type prompt, and trigger generation."""
        if ref_substr:
            snap = self.snapshot()
            add_uid = _find_uid(snap, r'uid=(\S+) button "Add ingredients to the prompt box"')
            if not add_uid:
                raise RuntimeError("Add ingredients button not found.")
            self.click(add_uid)
            time.sleep(0.6)

            snap = self.snapshot()
            opt_uid = _find_uid(snap, rf'uid=(\S+) option "[^"]*{re.escape(ref_substr)}[^"]*"')
            if not opt_uid:
                raise RuntimeError(
                    f"Reference asset matching '{ref_substr}' not found in Flow asset list. "
                    "Upload it first via upload_references()."
                )
            self.click(opt_uid)
            time.sleep(0.5)

        snap = self.snapshot()
        box_uid = _find_uid(snap, r'uid=(\S+) textbox "What do you want to create\?"')
        if not box_uid:
            raise RuntimeError("Prompt textbox not found.")
        self.click(box_uid)
        self.type_text(prompt_text)
        time.sleep(0.4)

        snap = self.snapshot()
        start_uid = _find_uid(snap, r'uid=(\S+) button "Start generation"(?!.*disabled)')
        if not start_uid:
            raise RuntimeError("Start generation button remained disabled after entering prompt.")
        self.click(start_uid)
        time.sleep(1.5)

    def wait_for_completion(self, initial_delay_sec: float = 6.0, timeout_sec: float = 150.0) -> dict[str, Any]:
        """Wait until all active Flow generation percentage indicators clear.

        NOTE: Matches `\\b\\d{1,3}%` (no trailing `\\b` because `%` is non-word!).
        """
        time.sleep(initial_delay_sec)
        start = time.time()
        while time.time() - start < timeout_sec:
            pct = self.eval_js(r"() => document.body.innerText.match(/\b\d{1,3}%/g)")
            if not pct:
                return {"elapsed_sec": round(time.time() - start, 1), "complete": True}
            time.sleep(2.5)
        return {"elapsed_sec": round(time.time() - start, 1), "complete": False}

    def download_latest_tiles(
        self,
        count: int,
        out_dir: str | Path,
        tag_rules: list[tuple[str, str]] | None = None,
        full_res: bool = True,
    ) -> list[dict[str, Any]]:
        """Download the newest `count` generated tiles from the Flow DOM as local PNGs.

        Uses authenticated in-page `fetch(url, { credentials: 'include' })` and upgrades
        `=s1600-rw` preview URLs to `=s0` for native 2K (2720x1530) downloads.
        """
        out_path = Path(out_dir)
        out_path.mkdir(parents=True, exist_ok=True)
        size_param = "=s0" if full_res else ""

        js = f"""async () => {{
          const tiles = Array.from(document.querySelectorAll('img[alt="Tile displaying a user\\'s image"]'));
          const out = [];
          for (let i = 0; i < {count} && i < tiles.length; i++) {{
            const im = tiles[i];
            let el = im.parentElement;
            let snippet = '';
            for (let depth = 0; depth < 10 && el; depth++) {{
              const t = (el.innerText || '').replace(/\\s+/g, ' ').trim();
              if (t.length > 200 && t.includes('Created ')) {{
                snippet = t.slice(0, 700);
                break;
              }}
              el = el.parentElement;
            }}
            let dlUrl = im.src;
            if ({json.dumps(bool(size_param))}) {{
              dlUrl = dlUrl.replace(/=s\\d+[^&]*/, '{size_param}');
            }}
            let resp = await fetch(dlUrl, {{ credentials: 'include' }});
            if (!resp.ok) {{
              dlUrl = im.src;
              resp = await fetch(dlUrl, {{ credentials: 'include' }});
            }}
            const buf = await resp.arrayBuffer();
            const bytes = new Uint8Array(buf);
            let bin = '';
            const chunk = 0x8000;
            for (let j = 0; j < bytes.length; j += chunk) {{
              bin += String.fromCharCode.apply(null, bytes.subarray(j, j + chunk));
            }}
            out.push({{
              idx: i,
              snippet,
              status: resp.status,
              content_type: resp.headers.get('content-type'),
              bytes: bytes.length,
              b64: btoa(bin)
            }});
          }}
          return out;
        }}"""

        with tempfile.NamedTemporaryFile(suffix=".json", delete=False) as tmp:
            tmp_path = Path(tmp.name)
        try:
            items = self.eval_js(js, file_path=tmp_path)
        finally:
            tmp_path.unlink(missing_ok=True)

        saved: list[dict[str, Any]] = []
        counts: dict[str, int] = {}
        rules = tag_rules or []

        for it in items:
            snippet = it.get("snippet", "")
            tag = None
            for candidate_tag, needle in rules:
                if needle.lower() in snippet.lower():
                    tag = candidate_tag
                    break
            if not tag:
                tag = f"tile_{it.get('idx', 0):02d}"

            counts[tag] = counts.get(tag, 0) + 1
            file_name = f"{tag}_v{counts[tag]}.png"
            dest = out_path / file_name
            img = Image.open(BytesIO(base64.b64decode(it["b64"]))).convert("RGB")
            img.save(dest, format="PNG")

            saved.append(
                {
                    "file": str(dest),
                    "tag": tag,
                    "variant": counts[tag],
                    "width": img.width,
                    "height": img.height,
                    "source_bytes": it["bytes"],
                    "snippet": snippet[:180],
                }
            )
        return saved
