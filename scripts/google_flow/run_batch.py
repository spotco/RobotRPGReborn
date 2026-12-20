r"""Batch runner for Google Flow (Nano Banana 3) creative experiments.

Reads a JSON jobs manifest, uploads any referenced local images into the open
Google Flow project, submits prompts in parallel waves, waits for completion,
downloads native 2K (`=s0`) PNGs, and writes a structured `run_log.json`.

Usage:
    python run_batch.py --jobs example_jobs.json --out ..\temp\my_run\raw
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from flow_client import GoogleFlowClient


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Run a batch of Google Flow image generation jobs.")
    p.add_argument("--jobs", required=True, help="Path to JSON batch manifest.")
    p.add_argument("--out", required=True, help="Output directory for downloaded PNGs and run_log.json.")
    p.add_argument("--wave-size", type=int, default=3, help="Prompts to submit concurrently per wave (default: 3).")
    p.add_argument("--count-per-prompt", type=int, default=2, help="Expected outputs per prompt (x1..x4, default: 2).")
    p.add_argument("--configure", action="store_true", help="Apply model/resolution/thinking settings before running.")
    p.add_argument("--model", default="Nano Banana 3", help="Model family label (default: 'Nano Banana 3').")
    p.add_argument("--resolution", default="2k", choices=("1k", "2k"), help="Resolution radio option (default: 2k).")
    p.add_argument("--thinking", default="High", choices=("Low", "Medium", "High"), help="Thinking level (default: High).")
    p.add_argument("--skip-upload", action="store_true", help="Skip uploading reference images (assume already in project).")
    p.add_argument("--dry-run", action="store_true", help="Validate manifest and print execution plan without running.")
    return p.parse_args()


def main() -> None:
    args = parse_args()
    jobs_path = Path(args.jobs).resolve()
    manifest = json.loads(jobs_path.read_text(encoding="utf-8"))
    jobs = manifest["jobs"] if isinstance(manifest, dict) else manifest

    out_dir = Path(args.out).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    ref_files: list[Path] = []
    for job in jobs:
        if job.get("reference"):
            ref_path = Path(job["reference"])
            if not ref_path.is_absolute():
                ref_path = (jobs_path.parent / ref_path).resolve()
            if not ref_path.exists():
                raise FileNotFoundError(f"Job '{job['id']}' reference not found: {ref_path}")
            job["_resolved_ref"] = ref_path
            ref_files.append(ref_path)

    print(f"Loaded {len(jobs)} jobs from {jobs_path} (wave_size={args.wave_size}, x{args.count_per_prompt})")
    if args.dry_run:
        for i, j in enumerate(jobs, 1):
            ref_name = j["_resolved_ref"].name if "_resolved_ref" in j else "(text-only)"
            print(f"  [{i:02d}] {j['id']} | ref={ref_name} | match='{j['match']}' | len={len(j['prompt'])} chars")
        return

    client = GoogleFlowClient()
    tab = client.select_flow_tab()
    print(f"Connected to Flow tab: {tab.get('url')}")

    if args.configure:
        print(f"Configuring settings: {args.model}, {args.resolution}, Thinking={args.thinking}, x{args.count_per_prompt}")
        client.configure_settings(
            model=args.model,
            resolution=args.resolution,
            thinking=args.thinking,
            count=f"x{args.count_per_prompt}",
        )

    if ref_files and not args.skip_upload:
        print(f"Uploading {len(set(ref_files))} unique reference image(s)...")
        client.upload_references(ref_files)

    all_downloads = []
    for start in range(0, len(jobs), args.wave_size):
        wave = jobs[start : start + args.wave_size]
        wave_num = start // args.wave_size + 1
        print(f"\n--- Wave {wave_num}: {[j['id'] for j in wave]} ---")

        for job in wave:
            ref_substr = job["_resolved_ref"].stem if "_resolved_ref" in job else job.get("ref_substr")
            print(f"  Submitting {job['id']} (ref={ref_substr or 'none'})...")
            client.submit_prompt(job["prompt"], ref_substr=ref_substr)

        wait_info = client.wait_for_completion()
        print(f"  Wave {wave_num} finished in {wait_info['elapsed_sec']}s (complete={wait_info['complete']})")

        tag_rules = [(j["id"], j.get("match") or j["prompt"][:60]) for j in wave]
        expected_tiles = len(wave) * args.count_per_prompt
        saved = client.download_latest_tiles(expected_tiles, out_dir, tag_rules=tag_rules, full_res=True)
        for item in saved:
            print(f"    Saved {Path(item['file']).name} ({item['width']}x{item['height']})")
        all_downloads.extend(saved)

    log_path = out_dir / "run_log.json"
    log_path.write_text(
        json.dumps(
            {
                "jobs_file": str(jobs_path),
                "settings": {
                    "model": args.model,
                    "resolution": args.resolution,
                    "thinking": args.thinking,
                    "count_per_prompt": args.count_per_prompt,
                },
                "downloads": all_downloads,
            },
            indent=2,
        ),
        encoding="utf-8",
    )
    print(f"\nDone! Saved {len(all_downloads)} images and log -> {log_path}")


if __name__ == "__main__":
    main()
