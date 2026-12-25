# RobotRPGReborn — In-Game Combat UI & Camera Style Guide

**Status:** Approved design reference for 3D/2D unified combat UI & camera implementation.  
**Interactive Reference Implementation:** [`design-lab.html`](./design-lab.html) *(open directly or serve `design/ingame-ui/` over HTTP; bundles its portrait assets in [`assets/pilots/`](./assets/pilots/)).*

> **Single Source of Truth Policy:** This guide documents the **high-level design decisions, interaction rules, and visual hierarchy**. For exact CSS tokens, hex colors, pixel dimensions, easing constants, and rendering math, defer directly to [`design-lab.html`](./design-lab.html) (see [Reference Map](#7-reference-map-to-design-labhtml)) rather than duplicating numbers here.

---

## 1. Architecture & Performance Strategy

- **Unified 2D & 3D Experience:** Both the 3D real game view and the 2D debug view share one visual language, one popup/medallion data model, and one set of interaction rules.
- **Hybrid Option 4A UI Architecture** *(no full 3D WebGL UI rewrite)*:
  - **Event-Driven HTML/CSS** for edge chrome (Dynamic Bottom Dock, Floating Target Inspector, Top Bar): dirty-checked updates, GPU-composited `scaleX()` bar fills, and `10Hz` countdown text updates.
  - **Retained Canvas2D** for all in-world overlays (frameless medallions, pre-baked rimmed transparent portraits, skill cast bars, crowd clusters): zero pan skew, trivial deterministic painter's Z-order, and reverse draw-order hit-testing.
- **Phase 1 Performance Rescue (Paired Prerequisite):** Per-tick `engine.observe()` memoization, rAF pointer coalescing, cached static `Box3` bounds, pooled Three.js telegraph/projectile/VFX geometries, `ResizeObserver`-only measurements, and `InstancedMesh`/merged static scene batching.

---

## 2. Camera & Autopause Rules

- **Default Perspective:** `48°` pitch, `39°` vertical FOV, free-scrolling world-space focus `(fx, fy, fz)` built for large multi-elevation maps (smooth terrain height tracking, foreground high-wall occlusion fade, cursor-anchored zoom, optional yaw orbit via `, / .` or `Alt+Drag`, `Home` refit).
- **Pause-in-Place (`Space`):** Freezes and resumes simulation immediately with **zero camera movement** (`0ms`, `0°`, `0px`).
- **Intentional Tactical Overhead (`Tab`):** Transitions in `100ms` (smoothstep pitch + perspective-to-ortho glide, matched center-plane scale, yaw preserved) to `90°` orthographic top-down.
  - **Tap `<220ms`:** Toggles and stays in overhead view.
  - **Hold `>220ms`:** Momentary Quick-Peek that returns smoothly on release (begins transitioning immediately on keydown).
- **Autopause:** **All autopause flags default to OFF.**
- **Team Auto Mode:** Uses the exact same camera by default; optional *Follow Squad* yields immediately to manual pan.

---

## 3. Frameless World Medallions & Unified Attenuation

### Core Visual Language
- **No Enclosing Box/Frame:** World medallions consist strictly of the transparent pop-out character bust (with a dark silhouette rim; swaps to `*_action.png` while casting/channeling), a bottom-left circular role badge, a stroked floating unit name above the bars, and the floating bar stack. Non-portrait units collapse the portrait gutter cleanly with no placeholder box.
- **Bar Hierarchy & Terminology (`HP` / `NRG` / `BRK`):**
  - Combined bar stack sits at roughly half the portrait height: **HP** is the dominant tall bar (with centered current HP when expanded), followed by thin **NRG** (energy) and **BRK** (break) bars with small right-aligned micro-readouts on expanded medallions.
  - **Faction HP Colors (Consistent Everywhere):** **Green** for players and allied NPCs; **Red** for enemies and bosses—applied uniformly across world medallions, clusters, bottom dock, and Target Inspector.
  - **Break Direction (`0% → 100%`):** Starts empty at `0%`, grows amber toward Break, **flashes red near `100%` (`≥80%`)** (steady hatched red in reduced-motion mode), and locks solid crimson + `BROKEN` at `100%`.
- **Frameless Skill Cast/Channel Bar:** Renders directly below HP/NRG/BRK with no outer box—just the skill icon and a single progress bar containing both the skill name and remaining time (`CAST` fills left→right; `CHAN` drains right→left with diagonal stripes).
- **Always-Visible Action & Danger Signals:** All active allied and enemy cast/channel bars (with full name and timer) and all emergency badges (`⚠` incoming danger, `BROKEN`) render at **`100%` alpha** even when their unit's medallion is attenuated.

### Unified Attenuation, Stacking & Zoom Scaling
Applied consistently across **all encounter sizes (4v3 through 72-unit battles)**:
- **Full Bar Only for Selected + Single Hovered:**
  - Only the **actively selected player** stays at `1.00×` scale / `100%` alpha.
  - **No emergency full-bar blowups and no resting enemy/boss full bars**—enemies stay minified at rest and only expand when hovered.
  - Hovering expands **strictly one unit at a time** in-place by a subtle **`1.25×`** over its resting translucent minified bar (never circular dots—always horizontal bars!), revealing full name, HP digits, `NRG`/`BRK` values, and a cyan bar rim.
  - **Zero Anchor Displacement & Zero Neighbor Cascade:** Every unit stays pinned to its own world anchor (`0px` movement on mouseover or state transitions). Selection never unexpectedly enlarges neighboring characters.
- **Intentional Z-Order Stacking:**
  1. **Top:** Single mouse-overed unit (peeks above selected so tucked units stay readable and clickable).
  2. **Second:** Actively selected player (always above all non-hovered medallions, distinguished by electric cyan silhouette glow, floating `▼` caret, cyan `▶ #slot NAME`, cyan bar outline, and white corner L-brackets).
  3. **Base:** Resting translucent minified bar medallions (players above enemies).
- **Sub-Linear Zoom Scaling:** Medallion scale and vertical anchor offset contract gently via a clamped sub-linear curve as the camera zooms out (and cap cleanly when zoomed in), keeping medallions hugged to their mechs without swallowing neighbors at strategic zoom.
- **High-Density Crowd Clustering:** Ordinary non-urgent enemies (`◆ ×N`) and allied NPCs (`◇ ×N`) aggregate into world-grid clusters with average faction HP bars in large battles.

---

## 4. 3D Highlighting, Click Priority & Skill Targeting

- **3D Silhouette Highlight Brightness Ladder:**
  1. **Brightest:** Actively selected player (bright electric cyan silhouette outline + luminous double ground ring).
  2. **Much Fainter:** Mouse-overed player/ally (soft low-alpha cyan outline).
  3. **Most Subtle:** Enemy mouse-over or inspected target (restrained low-alpha warm coral outline).
- **Strict Hover & Click Priority:**
  1. **Medallion bars** (reverse draw order — highest priority)
  2. **World cluster badges**
  3. **3D character/enemy bodies** (lowest priority — never steals hover/click from any overlapping medallion bar; clicking a 3D body is equivalent to clicking its medallion).
- **Skill Targeting Lock:** While aiming any armed skill (`Q` / `E`), **all medallion hovers and clicks are disabled** so world plates never block aiming. `LMB` confirms/fires the skill, `RMB` or `Esc` cancels, and live 3D ground geometry previews the exact skill archetype (lunge melee cone, dash corridor, 120° directional shield, ground projectile + impact splash, high-arc 3D lob + AoE, or ally-only heal splash).

---

## 5. Always-Visible Dynamic Bottom Dock & Target Inspector

- **Permanent Full-Info Party Dock (No Player Selection Drawer):**
  - Every player card permanently shows its transparent pop-out portrait (swapping to `*_action.png` on cast), bottom-left role circle, in-bar `HP` / `NRG` / `BRK` stats, and clickable `Q` / `E` skill rows with icon, skill name, `NRG` cost, and countdown/readiness—no need to focus a character first.
  - **Unmistakable Selected Card:** Bright cyan top accent bar, cyan header gradient tint, glowing cyan portrait rim, and `▶` name highlight (`0px` size change on selection).
- **Five Distinct Skill Row States (Scannable Without Color Alone):**
  1. **Available + Have NRG:** Deep teal fill, mint border, `READY` + check.
  2. **Casting / Channeling (or Armed `AIMING`):** Vivid cyan solid fill (`CAST`), mint striped drain (`CHAN`), or bright cyan outline (`AIMING`).
  3. **On Cooldown + Have NRG:** Cool slate track with recovery sweep + timer + clock.
  4. **On Cooldown + No NRG:** Plum-slate recovery sweep + diagonal hatching + dashed border + timer + crossed bolt `⚡✕`.
  5. **Available + No NRG:** Deep crimson track + diagonal hatching + solid coral border + `NO NRG ⚡✕`.
- **Dynamic `1–12` Character Layout:** Scales smoothly from centered `1×1..4` spacious cards, to `1×5..6` compact row, to `2×4` (`7–8`), `2×5` (`9–10`), and squad-grouped `2×6` (`11–12`, color-accented by squad) with zero horizontal overflow and safe bottom clearance at `1280×720`. Hovering ellipsized skill names reveals a full-name tooltip.
- **Floating Top-Right Target Inspector:** Opens only when clicking an enemy, boss, or allied NPC (`PIN` to hold while commanding players; `×` or `Esc` to close), consuming `0px` of bottom dock height.

---

## 6. Approved Control Map

| Input | Action |
|---|---|
| `Space` | Instant Pause / Resume (`0ms`, zero camera motion) |
| `Tab` (tap `<220ms` / hold `>220ms`) | Toggle `90°` Tactical Overhead (`100ms` glide) / Momentary Quick-Peek |
| `WASD` / `RMB-drag` / `Wheel` | Free-scroll pan & cursor-anchored zoom |
| `, / .` or `Alt+Drag` / `Home` | Camera yaw orbit / Refit |
| `1–9 / 0 / - / =` | Select pilot slot `#1–#12` |
| `Q` / `E` (or click any dock skill row) | Arm skill targeting (locks medallions); `LMB` confirm, `RMB`/`Esc` cancel |
| `V` / `T` / `F` | Preserved existing bindings (3D/2D toggle, Team Auto, Flank) |

---

## 7. Reference Map to `design-lab.html`

Look up exact pixel dimensions, colors, CSS rules, and math directly in [`design-lab.html`](./design-lab.html):

| Topic | Where in [`design-lab.html`](./design-lab.html) |
|---|---|
| Palette tokens, bar typography, selected dock card glow, 5-state skill CSS | `<style>` (`:root`, `.dock-card`, `.inbar`, `.sk-row`) |
| Portrait alpha normalization & cached silhouette rims (dark + active cyan aura) | `computeAlphaBounds()`, `getRimmedPortrait()` |
| Camera `48°` / `39°` FOV / `100ms` smoothstep `Tab` glide & `screenToGround()` | `setOverhead()`, `getCameraBasis()`, `screenToGround()` |
| 6 skill targeting 3D overlays & hit counters | `renderSkillTargetingOverlay()` |
| 3-tier 3D mech highlight brightness ladder & lowest-priority body hitboxes | `renderBattlefield()` |
| Unified attenuation, `1.25×` hover, `100%` alpha casts/alerts, sub-linear zoom scaling, Z-order | `solveBaseAnchors()`, `renderHudOverlay()`, `drawFramelessCastBar()`, `drawMicroReadout()` |
| Dynamic `1–12` bottom dock grid, 5-state skill classifier & Target Inspector | `classifySkillState()`, `renderSkillRowHtml()`, `renderPartyDock()`, `renderTargetInspector()` |
| Targeting lock, priority click resolution & keyboard bindings | `triggerDockSkill()`, `confirmTargetedSkill()`, `hudCanvas` pointer listeners |
