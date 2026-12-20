r"""Build Roblox dark-feed 192x108 thumbnail review sheets, contact sheets, and HD exports.

Usage:
    # 1) Build 192x108 Roblox dark-feed review sheet + labeled contact sheet
    python make_sheets.py --input-dir ..\temp\2026-12-16\generated ^
        --benchmark ..\temp\2026-12-16\references\classic_guitar_4track_fix__18bd342461906dcd.png ^
        --out-dir ..\temp\2026-12-16\review

    # 2) Export selected finalists to crisp 1920x1080 16:9 PNGs
    python make_sheets.py --export-hd ..\temp\my_run\selected --out-dir ..\temp\my_run\finalists
"""

from __future__ import annotations

import argparse
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROBLOX_DARK_BG = (25, 27, 29)  # #191B1D


def load_font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = [
        "/usr/share/fonts/TTF/DejaVuSans-Bold.ttf" if bold else "/usr/share/fonts/TTF/DejaVuSans.ttf",
        "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf" if bold else "/usr/share/fonts/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/liberation/LiberationSans-Bold.ttf" if bold else "/usr/share/fonts/liberation/LiberationSans-Regular.ttf",
        r"C:\Windows\Fonts\segoeuib.ttf" if bold else r"C:\Windows\Fonts\segoeui.ttf",
        r"C:\Windows\Fonts\arialbd.ttf" if bold else r"C:\Windows\Fonts\arial.ttf",
    ]
    for path in candidates:
        if Path(path).exists():
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def build_grid(
    entries: list[tuple[str, Path, tuple[int, int, int]]],
    out_path: Path,
    tile_size: tuple[int, int],
    cols: int,
    title: str,
    bg_color: tuple[int, int, int] = ROBLOX_DARK_BG,
) -> None:
    tw, th = tile_size
    px, py = 18, 42
    top_h = 56
    rows = max(1, (len(entries) + cols - 1) // cols)
    canvas = Image.new("RGB", (cols * (tw + px) + px, top_h + rows * (th + py) + 16), bg_color)
    draw = ImageDraw.Draw(canvas)
    f_title = load_font(20 if tw >= 300 else 15, bold=True)
    f_lbl = load_font(12 if tw >= 300 else 10, bold=True)

    draw.text((px, 16), title, font=f_title, fill=(242, 244, 248))

    for idx, (label, path, border_col) in enumerate(entries):
        r, c = divmod(idx, cols)
        x = px + c * (tw + px)
        y = top_h + r * (th + py)
        im = Image.open(path).convert("RGB").resize((tw, th), Image.Resampling.LANCZOS)
        canvas.paste(im, (x, y))
        draw.rectangle([x - 2, y - 2, x + tw + 1, y + th + 1], outline=border_col, width=2)
        max_chars = max(20, tw // 6)
        draw.text((x, y + th + 6), label[:max_chars], font=f_lbl, fill=border_col)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out_path, format="PNG", optimize=True)
    print(f"Saved {out_path} ({canvas.size[0]}x{canvas.size[1]}, {len(entries)} tiles)")


def export_hd(src_dir: Path, out_dir: Path, width: int = 1920, height: int = 1080) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    files = sorted(src_dir.glob("*.png"))
    for p in files:
        im = Image.open(p).convert("RGB").resize((width, height), Image.Resampling.LANCZOS)
        dst = out_dir / p.name
        im.save(dst, format="PNG", optimize=True)
        print(f"Exported {dst.name} ({width}x{height}, {dst.stat().st_size / 1e6:.2f} MB)")


def main() -> None:
    parser = argparse.ArgumentParser(description="Build 192x108 thumbnail review & contact sheets.")
    parser.add_argument("--input-dir", help="Directory containing candidate PNGs to review.")
    parser.add_argument("--benchmark", help="Optional benchmark PNG to pin as tile #1.")
    parser.add_argument("--out-dir", required=True, help="Output directory for generated sheets or HD exports.")
    parser.add_argument("--cols", type=int, default=4, help="Grid columns (default: 4).")
    parser.add_argument("--export-hd", help="Optional directory of images to export cleanly as 1920x1080 PNGs.")
    args = parser.parse_args()

    out_dir = Path(args.out_dir).resolve()
    if args.export_hd:
        export_hd(Path(args.export_hd).resolve(), out_dir)
        return

    if not args.input_dir:
        parser.error("Provide --input-dir (or --export-hd).")

    entries: list[tuple[str, Path, tuple[int, int, int]]] = []
    if args.benchmark:
        bench = Path(args.benchmark).resolve()
        entries.append((f"BENCHMARK: {bench.stem}", bench, (255, 205, 60)))

    for p in sorted(Path(args.input_dir).resolve().glob("*.png")):
        entries.append((p.stem, p, (120, 225, 165)))

    build_grid(
        entries,
        out_dir / "thumbnail_review_192x108.png",
        tile_size=(192, 108),
        cols=args.cols,
        title="True 192x108 Roblox Dark-Feed Thumbnail Review (#191B1D)",
    )
    build_grid(
        entries,
        out_dir / "contact_sheet_352x198.png",
        tile_size=(352, 198),
        cols=args.cols,
        title="Creative Experiment Contact Sheet (352x198 Detail Preview)",
        bg_color=(20, 22, 27),
    )


if __name__ == "__main__":
    main()
