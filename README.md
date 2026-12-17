# AEGIS LINE: SECTOR 07 — RobotRPGReborn

**Play live on GitHub Pages:** https://spotco.github.io/RobotRPGReborn/

A stylized low-poly 3D + 2D anime real-time-with-pause mecha squad tactics combat vignette built in **Three.js + TypeScript**.

## Quickstart

### Prerequisites
- Node.js 20+ and npm

### Run locally (Dev server)
```powershell
cd WebGame
npm install
npm run dev
```
Open **http://localhost:5179/** in your browser and click **DEPLOY SQUAD**.

### Production build & preview
```powershell
cd WebGame
npm run build
npm run preview
```
Preview runs at **http://localhost:4179/**.

### Focused Playwright E2E smoke test (Pause / Orders / Resume / Flanking)
```powershell
cd WebGame
npm run build
npm run test:e2e
```

## Controls & Tactical Loop

This is **pure real-time-with-pause squad tactics** (no direct shooter control, no mandatory turn order):

| Input | Action |
|---|---|
| `SPACE` / `TAB` / Top Phase Pill | Toggle **Tactical Pause** ↔ **Live Simultaneous Execution** |
| `1` / `2` / `3` / Click Mech / Click Pilot Card | Select **Renji (Kestrel-01)**, **Sora (Bastion-04)**, or **Mika (Valkyrie-07)** (auto-pauses if live) |
| **Click or Drag** on Ground | Issue Move order with animated dotted route; snaps automatically to nearby **Low/High Cover** |
| **Click Enemy** | Issue Focus-Fire order (displays projected `SHIELD -80%`, `FLANK +65%!`, or `ARC BYPASS!` preview) |
| `Q` / Glowing Overdrive Button | Fire unit's **Overdrive** special (`Overboost Flank`, `Aegis Salvo`, `Starfall Volley`) |
| `WASD` / Arrow Keys / Right- or Middle-Drag | Pan camera |
| Mouse Wheel | Zoom camera |
| `R` / `M` | Restart encounter / Toggle procedural Web Audio synth & SFX |

## Tactical Mechanics That Matter

1. **Directional Frontal Shield vs. Flanking (`Xeno-Bulwark`)**: The Xeno-Bulwark projects a massive 144° frontal plasma shield blocking **80% frontal damage**. Pin its attention in center cover with **Sora**, then pause and flank Renji around the west transit bus into the glowing amber rear arc for **+65% FLANK CRITS** that shred its exposed magenta core!
2. **Directional Low & High Cover**: Concrete highway barriers (`-48%` incoming damage) and high cover (`-58%` + LOS blocking behind the wrecked bus / overpass pylon) protect your mechs from Stalker crossfire and telegraphed Needler sniper lances.
3. **Cover-Ignoring Arcing Fire & Support Repair (`Mika`)**: Mika's dorsal micro-missiles arc high over barriers and bypass frontal shields, while her automatic cyan **Nanite Repair Tether** heals damaged squadmates within 9.8m.

## Legacy Inspiration & Original Assets

- **Borrowed concepts (no legacy engine dependencies)**:
  - From `robotrpg1`: animated pulse-wave dotted tactical paths (`PathRenderer`), floating enemy telemetry & flying damage popups (`GameUI`, `EnemyFloatingTargetingUI`), urban twilight street setting.
  - From `MNM_Mobile`: instant Tactical Timeout pause/redirect/resume (`LevelController`), drag-to-move (`CommandMoveTo`), rotating ground reticles, lowpass-muffled pause audio (`UiPanelGame`), steering & team/unit FSM AI (`Steering`, `BotStates`, `TeamStates`).
- **Original visual assets**: All 3 teenage anime pilot portraits (`pilot_renji.png`, `pilot_sora.png`, `pilot_mika.png`) and all 5 surface textures (`tex_asphalt_road.png`, `tex_concrete_cover.png`, `tex_building_facade.png`, `tex_mech_armor.png`, `tex_alien_chitin.png`) were freshly generated via **Google Flow (Nano Banana 3)** and processed for crisp nearest-neighbor retro-stylized rendering (`THREE.NearestFilter`, no mipmaps).
