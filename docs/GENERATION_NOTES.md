# MBMF Returning Pilots & Daytime Tokyo Reskin — Asset & Generation Notes

This note records the historical MBMF reference ingredients, character reinterpretations, and environment assets produced for the **AEGIS LINE: Sector 07 — Minato District** daytime Tokyo reskin (`feat/mbmf-tokyo-reskin`).

## 1. Historical Archive (`archive/mbmf/`)
- Preserved outside `src/` and `public/` so zero archived bytes enter the Vite runtime bundle (`dist/`).
- **Art & Layered Assets**: 223 unique files from `spotco/MBMF_VN@53396b47297963a36b22ec92aa9b51f198ef872f` plus 28 earlier byte-distinct historical recoveries under `archive/mbmf/art_historical/`.
- **December 2015 Script Snapshot**: 48 unchanged `.txt` nodescripts from `spotco/MBMF_VN@df23e922844659d7df9b86fb45205507f5a7a836` (`archive/mbmf/script_2015_12/nodescripts/`).
- Full SHA-256 inventory and rights notice in [`archive/mbmf/PROVENANCE.md`](../archive/mbmf/PROVENANCE.md) and [`archive/mbmf/inventory.json`](../archive/mbmf/inventory.json).

## 2. Returning Pilot Reinterpretations (`public/assets/pilots/`)
All six transparent pilot portraits (neutral HUD/briefing + dynamic action cut-in expressions) were freshly generated as cohesive anime cel-shaded mecha-pilot artwork using the archived MBMF commissioned title illustrations as visual reference ingredients:

| In-Game Pilot | Mech / Role | Primary MBMF Reference Ingredients | Defining Retained Traits | Runtime Files |
| --- | --- | --- | --- | --- |
| **Kurumi** *(retained name)* | `BASTION-04` (Defense / Aegis) | `archive/mbmf/art/img/title/title_kurumi.png`, `archive/mbmf/art/img/character/kurumi/` | Warm chestnut-brown short bob, golden hairclip accent, warm amber eyes, green/white/gold Aegis pilot suit palette | `kurumi.png`, `kurumi_action.png` |
| **Ren** | `KESTREL-01` (Attack / Flanker) | `archive/mbmf/art/img/title/title_raichi.png`, `archive/mbmf/art/img/character/old/char_raichi_*.png` | Silver-slate layered hair, rectangular glasses, composed tactical gaze, white/cobalt/crimson flight suit | `ren.png`, `ren_action.png` |
| **Manami** | `VALKYRIE-07` (Ranged / Artillery) | `archive/mbmf/art/img/title/title_mana.png`, `archive/mbmf/art/img/character/mana_hero/` | Long flowing rose-pink hair, magenta/amber gaze, sleek obsidian-and-magenta-gold tactical plugsuit | `manami.png`, `manami_action.png` |
| **Simone** *(retained name)* | `SERAPH-09` (Support / Grace) | `archive/mbmf/art/img/title/title_simone.png`, `archive/mbmf/art/img/character/simone_hero/normal_nomask.png` | Warm medium-deep golden-brown skin, sapphire-blue eyes, champagne-blonde spiral drill-curls + curled ahoge, rose-pink bow, lavender/ivory/gold flight suit w/ crescent brooch | `simone.png`, `simone_action.png` |

*(Simone's portraits were generated on `spzeni1` via Google Flow — Nano Banana 3, 1:1, 2K, High thinking — using a combined MBMF identity + AEGIS LINE style reference sheet, then edge flood-fill cut out to `512×512` transparent RGBA PNGs. See [`GOOGLE_FLOW_WORKFLOW.md`](./GOOGLE_FLOW_WORKFLOW.md).)*

## 2b. Blender 5.3 Low-Poly PS1/N64 × 90s Gundam Mecha (`public/assets/models/`)
- Built parametrically via [`scripts/blender/build_mecha.py`](../scripts/blender/build_mecha.py) (4 Astra-directed iterations, flat-shaded hard normals, zero floating parts, Y-up GLB with `root/body/{head,leftArm,rightArm,weaponPivot,thruster,rearCore},leftLeg,rightLeg` hierarchy).
- Total cast size: **~952 KB** across all 8 GLBs (`kestrel_01`: 1,656 tris, `bastion_04`: 1,744 tris, `valkyrie_07`: 2,360 tris, `seraph_09`: 2,168 tris, `goliath`: 1,492 tris, `razor_mantis`: 876 tris, `weaver_sniper`: 920 tris, `weaver_mortar`: 660 tris).
- Rendered in Three.js with `GLTFLoader` + smooth position-averaged `#182338` inverted-hull outlines (`src/game/mechBuilder.ts`) and authored rest-transform recoil/bobbing (`src/game/gameController.ts`).
- Full design brief: [`DESIGN_BRIEF_SIMONE_AND_MECHA.md`](./DESIGN_BRIEF_SIMONE_AND_MECHA.md).

### Generation Prompt Direction (Pilot Portraits)
- **Style**: Crisp modern Japanese anime cel-shaded mecha RPG bust portrait (inspired by *13 Sentinels* / *Super Robot Wars* / *MBMF* commissioned title art), transparent alpha background, clean inked linework, bright daylight rim light.
- **Neutral set** (`*.png`): Confident composed half-body/bust briefing stance tailored to HUD cards and briefing modal.
- **Action set** (`*_action.png`): Dynamic shouting/focused combat callout pose framed for the diagonal anime combat cut-in ribbon (`#pilot-cutin`) and active ability HUD portrait swap.

## 3. Daytime Tokyo Environment Assets (`public/assets/` & `src/game/sceneBuilder.ts`)
- **Pixel-Textured Daytime City Tiles (`public/assets/`)**:
  - `tex_tokyo_asphalt.png` — Sunlit Japanese avenue asphalt texture (nearest-neighbor low-poly aesthetic).
  - `tex_tokyo_office.png` — Crisp daylight Tokyo tile-and-sky-glass office facade.
  - `tex_tokyo_shop.png` — Warm Japanese mixed-use commercial/apartment facade with balconies, AC units, and ground-floor shop awnings.
  - `tex_mech_armor.png` — Brightened daytime mecha panel-line armor texture.
- **Multi-Layered Daytime Tokyo Battlefield (`src/game/sceneBuilder.ts`)**:
  - **Arena & Street Props**: Minato Avenue scramble intersection with zebra crosswalks, stop bars, tenji tactile sidewalk strips, utility poles with overhead cables, traffic lights, vending machines, ankle-high yellow Tokyo taxis, kei vans, Tokyo city bus, and giant-mech-scale 2F–6F buildings (4F commercial block with rooftop garden terrace, 6F office tower, destructible corner konbini & shopping arcades).
  - **Urban Greenery**: Tree-lined East/West sidewalks with boxwood hedges and alternating multi-crown Keyaki (zelkova) & pink Sakura trees; expansive midground **Shiba Park** (vermilion Torii gate, stone walkways, dense emerald/pine/sakura groves & undergrowth) and **East Minato Park** (reflection pond & grove) plus a planted central avenue median and drifting sakura breeze petals.
  - **Distant Skyline & Landmarks**: Elevated Shuto/Yurikamome viaduct with an animated gliding 5-car commuter train (which freezes during Tactical Pause), clean low-noise procedural glass/ivory/steel skyline towers with varied stepped/slanted/twin/spire silhouettes, linear cerulean summer aerial haze, fully framed red-and-white **Tokyo Tower**, distant Kanto hills, and snow-capped **Mt. Fuji** beneath Makoto Shinkai-inspired sunlit cumulus clouds.

## 4. Before / After Visual Verification
- **Before (original nighttime/sci-fi Sector 07)**: `docs/screenshots/01_briefing.png` through `05_core_shatter_execution.png`
- **After (Daytime Tokyo + Returning Pilots)**: `docs/screenshots/tokyo_after/01_briefing_tokyo.png` through `06_daytime_battle_aftermath.png`
