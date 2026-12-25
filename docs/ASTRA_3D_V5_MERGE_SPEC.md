# RobotRPGReborn — Unified 3D Tactical Combat Specification

**Target:** First Breach · `tactical-v5` · 3D Tokyo integration  
**Destination:** `master`  
**Simulation baseline:** [`0f6f35b`](https://github.com/spotco/RobotRPGReborn/commit/0f6f35b)  
**Visual reference:** [`15eee06`](https://github.com/spotco/RobotRPGReborn/commit/15eee06)  
**Status:** Engineering implementation specification

---

## 0. Merge strategy and invariants

The repository comparison confirms that `15eee06` is the merge base of `0f6f35b`, with the tactical branch 28 commits ahead and zero behind. Build the integration on top of `feat/neon-tactical-v5`.

The v5 branch already contains the Three.js builders, textures, audio engine, and visual adapter types. Reuse those assets while replacing their obsolete simulation dependencies.

### Immutable backend

The following paths must remain byte-identical to `0f6f35b`.

| Path | Responsibility |
|---|---|
| `src/combat/core/**` | Simulation, geometry, navigation, targeting, projectiles, effects, AI, previews, timelines, replay |
| `src/combat/dsl/**` | Commands, scripting, formatting, baselines |
| `content/combat/**` | Scenario, tuning, replay content |
| `src/combat/presentation/playback-clock.ts` | Fixed-step playback and interpolation timing |
| `src/combat/presentation/browser-autopause.ts` | Browser pause policy |
| `artifacts/combat-v3/**` | Historical certification |
| `artifacts/combat-v4/**` | Historical certification |
| `artifacts/combat-v5/**` | Accepted v5 certification |

Preserve the existing unit-test sources and all 109 passing tests.

### Non-negotiable integration rules

- One active `CombatEngine`, one `DslController`, one `PlaybackClock`, one `BrowserAutopauseEvaluator`, one RAF loop.
- Both rendering modes consume the same authoritative observations.
- Switching views preserves the encounter, tick, selection, pending targeting, queues, playback speed, autopause configuration, Team Auto, tactics and replay history.
- Every command and preview passes through existing v5 APIs.
- Rendering never calculates independent damage, collision, movement, targeting eligibility, line of sight, projectile interception or Aegis mechanics.
- GLB loading, camera movement, audio, visual effects and interpolation cannot influence simulation results.
- Default view is `3d`. Preserve v5's initial paused state.

---

# 1. Unified architecture and view interface

## 1.1 Runtime ownership

```text
src/main.ts
    │
    └── CombatBrowserController
          ├── CombatEngine
          ├── DslController
          ├── PlaybackClock
          ├── BrowserAutopauseEvaluator
          ├── CombatAudioBridge
          │     └── TacticalAudio
          ├── Shared HUD / input / selection / preview
          └── Active ICombatView
                ├── ThreeCombatView
                │     ├── Tokyo battlefield
                │     ├── GLB unit visuals
                │     ├── WebGL tactical geometry / VFX
                │     ├── TacticalCamera
                │     └── Canvas2D tactical overlay
                └── TopDownCombatView
                      └── Existing complete Canvas2D renderer
```

Retain `CombatBrowserController.boot()` as the sole application entry point.

Do not instantiate `GameController`, `TacticalSim`, `TacticalSimulation` or another simulation session to support rendering.

### Proposed file structure

```text
src/combat/presentation/
  combat-controller.ts
  combat-view.ts                 Existing TopDownCombatView
  combat-view-interface.ts       Shared view contracts
  combat-frame.ts                Shared display interpolation
  combat-projection.ts           Coordinate conversion
  combat-audio-bridge.ts
  layout-solver.ts
  aim-tooltip.ts
  playback-clock.ts              Unchanged
  browser-autopause.ts           Unchanged

  three/
    three-combat-view.ts
    tactical-camera.ts
    battlefield-adapter.ts
    unit-visual-adapter.ts
    projectile-renderer.ts
    telegraph-renderer.ts
    combat-vfx.ts
    tactical-overlay.ts

src/game/
  sceneBuilder.ts
  mechBuilder.ts
  textures.ts
  visualTypes.ts
  audio.ts
```

## 1.2 `ICombatView`

Move `ViewRenderState`, `TargetingModeUI` and `OriginalMarkInfo` out of `combat-view.ts` into the shared interface module. Preserve their existing fields and semantics.

```ts
export type ViewMode = '3d' | '2d';
export type DisclosureMode = 'live' | 'paused' | 'aiming';

export interface ScreenPoint {
  x: number;
  y: number;
}

export interface UnitHit {
  unitId: string;
  distancePx: number;
  canonicalIndex: number;
}

export interface CameraInspection {
  viewMode: ViewMode;
  projection: 'perspective' | 'orthographic' | 'transition';
  pitchDeg: number;
  fovDeg: number | null;
  zoom: number;
  focusMm: Vec2;
  position: { x: number; y: number; z: number };
  safeBounds: LayoutRect;
  arenaCorners: ScreenPoint[];
  transitionProgress: number;
  transitioning: boolean;
  fitted: boolean;
}

export interface ICombatView {
  readonly mode: ViewMode;

  getCanvas(): HTMLCanvasElement;

  resize(): void;

  fitArena(
    widthMm: number,
    depthMm: number,
    exclusions?: readonly DomExclusion[]
  ): void;

  setPaused(paused: boolean, snap?: boolean): void;
  updateCamera(dtMs: number): boolean;
  snapCamera(): void;

  panByPixels(dx: number, dy: number): void;
  zoomAtScreenPoint(x: number, y: number, factor: number): void;

  worldToScreen(
    xMm: number,
    zMm: number,
    yMm?: number
  ): ScreenPoint;

  screenToWorld(x: number, y: number): Vec2 | null;

  hitTestUnits(
    x: number,
    y: number,
    obs: Observation,
    team?: Team | null
  ): UnitHit[];

  render(state: ViewRenderState): void;

  getLayoutSnapshot(): LayoutSnapshot | null;
  getDomOverflowItems(): OverflowEntry[];
  getCameraInspection(): CameraInspection;

  waitForModels(): Promise<void>;
  dispose(): void;
}
```

`updateCamera()` returns `true` whenever another render is required. The 2D implementation returns `false` when stationary. Its `waitForModels()` resolves immediately.

### Required controller refactor

The current [combat-controller.ts](https://github.com/spotco/RobotRPGReborn/blob/0f6f35b/src/combat/presentation/combat-controller.ts) directly depends on `TopDownCombatView.camera.pxPerMm` for unit selection.

Remove that dependency entirely.

| Existing behavior | Required change |
|---|---|
| `private view: TopDownCombatView` | Use `ICombatView` |
| Controller computes hit radius | Delegate to `view.hitTestUnits()` |
| Canvas listeners bound once to initial canvas | Bind to a stable interaction surface |
| `screenToWorld()` always returns a point | Handle `null` for non-ground rays |
| Render only while running, stepping or panning | Also render during camera transitions and asset swaps |
| View directly owns interpolation logic | Extract reusable display-frame calculation |
| Direct `engine.issue()` calls from multiple handlers | Centralize successful command event consumption |

## 1.3 Canvas and view lifecycle

Use one stable, focusable Canvas2D interaction surface.

```html
<div id="canvas-host">
  <canvas id="combat-webgl" aria-hidden="true"></canvas>
  <canvas
    id="combat-overlay"
    class="combat-canvas"
    data-testid="combat-canvas"
    tabindex="0"
    aria-label="Combat arena"
  ></canvas>
</div>
```

- Both canvases occupy the same CSS rectangle.
- WebGL canvas has `pointer-events: none`.
- In 3D, the upper canvas is transparent and renders tactical overlays.
- In 2D, the upper canvas renders the complete existing tactical view.
- Only the active renderer draws.
- Refactor `TopDownCombatView` to accept the supplied canvas. Remove its destructive `host.innerHTML = ''` behavior.
- Bind mouse, wheel, keyboard focus and context-menu handlers once.
- Lazily initialize Three.js when entering 3D for the first time.
- Cache initialized views across subsequent switches.
- Dispose GPU resources and listeners on application teardown.

If WebGL initialization fails, activate 2D with a visible, dismissible diagnostic. Never reset the encounter.

## 1.4 Coordinate system

Use **one Three.js unit per metre**.

| Axis | v5 | Three.js |
|---|---|---|
| Horizontal | `x = 0…24000` | `X = -12…12` |
| Vertical | `y`, millimetres above ground | `Y`, metres above ground |
| Depth | `z = 0…16000` | `Z = -8…8` |
| North | Decreasing `z` | `-Z` |
| East | Increasing `x` | `+X` |

```ts
function toThree(
  x: number,
  z: number,
  y = 0
): THREE.Vector3 {
  return new THREE.Vector3(
    (x - arena.width / 2) / 1000,
    y / 1000,
    (z - arena.depth / 2) / 1000
  );
}

function toCombat(p: THREE.Vector3): Vec2 {
  return {
    x: Math.round(p.x * 1000 + arena.width / 2),
    z: Math.round(p.z * 1000 + arena.depth / 2),
  };
}
```

Derive arena dimensions from the active observation, including verified replay loads.

The current simulation uses `body.y = radius`. This represents body center height. Place mech feet at ground height and use `body.y` for center anchors.

For GLBs authored facing local `+Z`:

```ts
visual.root.rotation.y = Math.atan2(
  unit.heading.x,
  unit.heading.z
);
```

Apply any asset-specific orientation correction to a child transform.

## 1.5 Picking and hit-testing

### Ground picking

1. Convert pointer coordinates to canvas-local CSS pixels.
2. Convert to normalized device coordinates.
3. Unproject near and far points through the current inverse view-projection matrix.
4. Construct the ray through those points.
5. Intersect with `Y = 0`.
6. Convert to integer millimetres using `toCombat()`.

Use the same procedure during camera transitions.

Reject parallel rays, intersections behind the camera and clicks outside the arena. Do not silently redirect scenery clicks to an arena boundary.

Ignore decorative buildings, trees, roof geometry, projectiles, particles and the oversized asphalt mesh when resolving ground targets.

### Unit selection

For each living candidate:

- Apply the requested team filter first.
- Project the displayed body's foot, center and head.
- Project the body radius using local world offsets.
- Construct a screen-space capsule enclosing the projected body, with a minimum hit radius of 14 CSS pixels and 4 pixels of additional tolerance.
- Accept matching GLB surface hits as additional candidates.
- Resolve overlapping candidates by closest projected body distance, then canonical observation order.

Use the candidate's authoritative unit ID when constructing commands.

Preserve the existing single `resolveTargetingHover()` pathway for hover, confirmation, keyboard modifiers and camera movement.

**Critical:** Interpolated positions are display-only floating-point values. Never pass them into integer geometry, preview, DSL or simulation functions.

---

# 2. 3D world and visual synchronization

## 2.1 Unit mapping

Use `UnitObservation.unit` as the model lookup key. Keep the actual observation ID on every visual root and selectable mesh.

| v5 ID | Visual role | GLB | Radius / height |
|---|---|---|---:|
| `ally_ren` | `striker` | `kestrel_01.glb` | 0.45 / 0.90 m |
| `ally_kurumi` | `guardian` | `bastion_04.glb` | 0.65 / 1.30 m |
| `ally_manami` | `ranged` | `valkyrie_07.glb` | 0.45 / 0.90 m |
| `ally_simone` | `support` | `seraph_09.glb` | 0.45 / 0.90 m |
| `enemy_sentinel` | `goliath` | `goliath.glb` | 0.75 / 1.50 m |
| `enemy_hound` | `mantis` | `razor_mantis.glb` | 0.45 / 0.90 m |
| `enemy_mortar` | `weaver` | `weaver_mortar.glb` | 0.55 / 1.10 m |

Assets resolve under `${import.meta.env.BASE_URL}assets/models/`.

**Required fix:** The existing [mechBuilder.ts](https://github.com/spotco/RobotRPGReborn/blob/0f6f35b/src/game/mechBuilder.ts) selects the mortar model using `enemy_weaver_mortar`. The v5 ID is `enemy_mortar`. Replace this legacy ID check in both the GLB lookup and procedural placeholder builder.

### Model normalization

- Compute the GLB's rest-pose bounds before adding selection and effect geometry.
- Normalize ground contact to local `Y = 0`.
- Uniformly scale to the authoritative body height.
- Preserve authored proportions, materials, outlines, weapon pivots and emissive surfaces.
- Use the authoritative footprint ring to communicate collision radius.
- Preserve procedural placeholders during loading.
- Animate legs, recoil, thrusters and hit flashes using display time.

Never enlarge collision or picking rules to compensate for an oversized weapon or decorative wing.

### Model readiness

The existing `waitForUnitModels()` uses `Promise.allSettled()`, including failed model loads.

Extend the adapter with per-unit readiness tracking. `waitForModels()` must resolve only after every requested model has been mounted, transforms updated and a frame rendered. Reject with failed model IDs if any load failed.

The game remains playable with procedural fallbacks, but the release gate requires seven successful GLBs.

## 2.2 Tokyo battlefield

Retain the [daytime Tokyo scene builder](https://github.com/spotco/RobotRPGReborn/blob/0f6f35b/src/game/sceneBuilder.ts), including:

- Blue sky dome, warm directional sunlight and hemisphere lighting.
- Minato Avenue asphalt, lane markings and sidewalks.
- Shiba Park greenery, sakura, torii and reflection pond.
- Tokyo Tower, skyline, mountains, viaduct and commuter train.
- Retro pixel textures and mech outlines.

### Required dependency correction

`sceneBuilder.ts` currently imports `ARENA_HALF_W` and `ARENA_HALF_D` from `levelData.ts`. That module eagerly loads and validates obsolete scenario structures.

Remove the import before connecting Three.js to the v5 application.

Change the builder signature to accept visual dimensions explicitly.

```ts
buildBattlefield(
  scene: THREE.Scene,
  textures: GameTextures,
  obstacles: readonly VisualCoverObstacle[],
  dimensions: {
    halfWidth: number;
    halfDepth: number;
  }
): BattlefieldScene
```

Remove legacy cover-spot markers and replace the existing 36-unit square pause grid with an exact arena grid.

Keep decorative scenery outside the playable footprint. Maintain continuous asphalt between the resized arena and northern avenue, avoiding exposed gaps in the original city geometry.

## 2.3 Exact obstacle mapping

The [accepted scenario](https://github.com/spotco/RobotRPGReborn/blob/0f6f35b/content/combat/scenario.json) defines four obstacles.

| Obstacle | Appearance | Three.js center X,Z | Width × depth × height | HP |
|---|---|---:|---:|---:|
| `wall_north` | Tokyo midrise | −2.15, −5.25 | 1.30 × 2.30 × 2.60 | Indestructible |
| `wall_south` | Tokyo office tower | −2.15, +2.80 | 1.30 × 2.30 × 2.60 | Indestructible |
| `cover_north` | Konbini | +3.45, +0.55 | 1.90 × 0.90 × 0.80 | 105 |
| `cover_south` | Arcade storefront | +1.50, +2.05 | 1.80 × 0.90 × 0.80 | 105 |

These values are acceptance fixtures. Runtime geometry must be derived from `obs.obstacles`.

```ts
const width = (o.maxX - o.minX) / 1000;
const depth = (o.maxZ - o.minZ) / 1000;
const height = o.height / 1000;

const center = toThree(
  (o.minX + o.maxX) / 2,
  (o.minZ + o.maxZ) / 2
);
```

### Geometry constraints

- Visible structural geometry matches the complete obstacle bounding box.
- Resize the current builder's oversized roof caps, signs, vending machines, aprons and planters.
- No visible solid extension may imply occupied space outside the authoritative footprint.
- Never interpret `maxHp === 0` as destroyed.
- Display cover state and interception outcomes from observations and previews.
- Rebuild obstacle geometry whenever replay content changes, even if arena dimensions remain identical.

### Destruction sequence

On `obstacle_destroyed`:

1. Immediately remove the intact building from tactical visibility and picking.
2. Play a short, deterministic roof collapse with dust and debris.
3. Reveal the existing rubble footprint.
4. Remove HP, cover and intact-obstacle label exclusions.
5. Leave low-profile rubble and a scorch decal.

The rubble is decorative and traversable. Reconstruct it directly from `obstacle.destroyed` on reset, replay load and view switching.

## 2.4 Frame interpolation

Extract the existing interpolation behavior from [combat-view.ts](https://github.com/spotco/RobotRPGReborn/blob/0f6f35b/src/combat/presentation/combat-view.ts) into a shared presentation helper.

```ts
interface CombatDisplayFrame {
  authoritative: Observation;
  displayed: Observation;
  displayTick: number;
  alpha: number;
  projectiles: RenderProjectile[];
  zones: ActiveZoneState[];
}
```

Use interpolation only when:

```ts
!paused &&
prevObs !== null &&
prevObs.tick === obs.tick - 1 &&
obs.result === 'running'
```

```ts
displayTick = obs.tick - 1 + alpha;
```

Otherwise render the current observation exactly.

Preserve:

- Shortest-angle heading interpolation.
- Interpolated body positions and moving aura centers.
- Numeric projectile and zone identity matching.
- Final projectile contact segments.
- Expiring zone retention through the final fractional frame.

Use authoritative observations for resources, statuses, targeting forecasts, timelines and tooltip contents.

## 2.5 Projectiles

| Type | WebGL representation |
|---|---|
| Direct | Bright core, tapered tracer, short luminous trail |
| Direct healing | Green-white bolt with softer trail |
| Arc | Glowing shell, warm tail and projected landing reticle |
| Shadow | Ground-aligned dark ellipse under actual projectile XZ |
| Forecast | Thin dashed trajectory during pause or aiming |

The v5 [projectile implementation](https://github.com/spotco/RobotRPGReborn/blob/0f6f35b/src/combat/core/projectiles.ts) already supplies authoritative three-dimensional positions.

- Direct ground height is normally **1.0 m**.
- Arc launch height is **1.75 m**.
- Arc apex is **4.0 m**, occurring at `3/7` of nominal flight.
- Zero-distance direct healing has its own vertical drop behavior.

Consume `ProjectileState.start`, `prevPos`, `pos`, `DeliveryForecast.path3` and `projectile_impact.from/to`.

Never generate a replacement parabola or assume the apex occurs halfway through flight.

For active projectiles:

```ts
const position = lerpVec3(
  projectile.prevPos,
  projectile.pos,
  alpha
);
```

For a projectile removed during the latest tick, continue interpolating the recorded impact segment until the fractional frame completes.

Render the true world height in WebGL. Preserve the original 2D renderer's `0.55 * height` screen-space lift exclusively in 2D.

In fully orthographic overhead mode, use a distinct hollow shadow ring, altitude indicator and arrival countdown where shell and shadow coincide.

## 2.6 Combat effects

Use `Observation.visualEvents` for transient visual lifetimes and corresponding `CombatEvent` records for additional payloads.

| Event | 3D effect | Tactical overlay |
|---|---|---|
| `hit` | Armor flash, sparks | HP damage and Break gain |
| `heal` | Green upward particles | `+HP` |
| `break_start` | Fracture burst, halo | `BROKEN` |
| `skill_interrupt` | Collapsing cast ring | `INTERRUPTED` |
| `knockback` | Directional skid trail | Displacement cue |
| `wall_slam` | Contact sparks, dust, expanding ring | `WALL SLAM` and applied numbers |
| `cast_pushback` | Brief cast-bar jolt | Added cast delay |
| `projectile_impact` | Contact flash or localized explosion | Contact/impact marker |
| `zone_spawn` | Expanding ground wave | Active footprint and timing |
| `obstacle_destroyed` | Structural collapse | Cover destruction cue |
| `death` | Mech burst and fading wreck | Defeat indicator |

For a shockwave with normalized visual age `u`:

```ts
radius = maxRadius * (1 - (1 - u) ** 3);
opacity = (1 - u) ** 2;
```

Use simulation display ticks for combat VFX lifetime. Freeze effects on pause. Use seeded visual randomness keyed by event ID for deterministic reconstruction.

**Wall-slam accounting:** The engine emits `wall_slam` followed by an applied `hit` named `Wall Slam`. Produce one labeled effect and one set of applied damage/Break numbers. Avoid double counting.

Camera shake must never introduce targeting drift or obscure the arena. Default to local impact animation, screen-edge feedback and constrained visual recoil.

## 2.7 Kurumi — Aegis Bulwark

Render the directional `actions.aura` footprint and its locked heading.

| Feature | Accepted v5 value |
|---|---:|
| Shield angle | 120° |
| Shield radius | 1.15 m |
| Shield height | 1.40 m |
| Pulse range | 2.80 m |
| Taunt range | 3.60 m |
| Kurumi body radius | 0.65 m |
| Maximum charges | 3 |
| Pulse interval | 40 ticks |

All runtime values come from the active footprint and tuning.

### Geometry

- Open cylindrical shield segment spanning ±60° around the locked heading.
- Transparent cyan surface with bright gold rim and vertical ribs.
- Ground-facing shield arc at exactly `shieldRadius`.
- Dashed pulse cone at `originRadius + pulseRange`, normally **3.45 m**.
- Outer taunt cone at `originRadius + radius`, normally **4.25 m**.

The shield radius does not receive the body-radius addition.

### Event behavior

- Initial `skill_start` produces a brief **360° activation burst**.
- Sustained protection and pulses use the directional 120° arc.
- `aegis_reorient` immediately updates the authoritative facing.
- `aegis_block` flashes the shield and charge pips.
- `aegis_pulse` expands a directional kinetic wave.
- Aura termination removes the active shield.

Do not render master’s obsolete omnidirectional or team-wide shield mechanics.

## 2.8 Ground telegraphs

Build reusable ground meshes from the v5 `Footprint` union.

| Footprint | Geometry |
|---|---|
| `circle` | Filled disc and outlined circumference at `radius + originRadius` |
| `cone` | Sector using heading, degrees and `range + originRadius` |
| `capsule` | Strip between endpoints with semicircular caps |
| `aura` | Directional shield, pulse and taunt geometry |
| `unit` | Target ring and acquisition cue |
| `none` | No speculative footprint |

Use low-opacity fills, contrasting outlines and a small render-depth offset to avoid z-fighting.

Recommended visual language:

- Enemy danger — coral/red with diagonal hatching.
- Allied actions — cyan/blue.
- Healing — mint green.
- Aegis and interrupt — gold/cyan.
- Invalid or blocked preview — red dashed boundary and contact cross.
- Intercepted segment — terminate at the forecast contact.
- Arc over cover — dashed elevated path and crossed-obstacle highlight.

Use `currentPath`, `activeZones`, `actions`, `deliveries` and `PreviewResult`. Never derive independent occupancy or hit outcomes from Three.js intersections.

## 2.9 TacticalAudio integration

Keep one controller-owned instance of [`TacticalAudio`](https://github.com/spotco/RobotRPGReborn/blob/15eee06/src/game/audio.ts) across both views.

Preserve the existing Lyria assets, sampled cues and audio character.

| Trigger | Audio call |
|---|---|
| First trusted pointer/keyboard interaction | `unlock()` |
| Initial paused encounter | `setMusicState('briefing')` |
| First resume | `setMusicState('battle')` |
| Pause or autopause | `setPausedMode(true)`, `playPause(true)` |
| Resume | `setPausedMode(false)`, `playPause(false)` |
| Accepted manual order | `playOrderConfirm()` |
| Dangerous enemy cast | `playTelegraphAlert()` |
| Direct/arc launch | `playShot(...)` |
| Dash start | `playDash()` |
| Aegis block | `playRicochet()` |
| Break | `playCrit(true)` |
| Interrupt | `playInterrupt()` |
| Heavy impact, wall slam, destruction | `playExplosion()` |
| Victory | `setMusicState('victory')` |
| Defeat/timeout | `setMusicState('none')` |

Retain master’s pause low-pass behavior:

- Normal cutoff 19,000 Hz.
- Paused cutoff 700 Hz.
- Normal BGM gain 0.22.
- Paused BGM gain 0.15.
- Filter transition constant 0.12 seconds.

### Independent mute controls

The existing `TacticalAudio.toggle()` changes `masterGain`, muting BGM as well as SFX.

Refactor routing:

```text
SFX sources ──────── SFX gain ──┐
                                ├── Master gain ── Output
BGM source ─ Filter ─ BGM gain ─┘
```

Expose independent `setSfxEnabled()` and `setBgmEnabled()` methods.

### Exactly-once event delivery

Extend `CombatBrowserController.consumeNewEvents()` to dispatch fresh events in increasing event-ID order.

Route successful `engine.issue()` results through the same consumption path, including Team Auto, tactics and aura cancellation.

- Silent reconstruction on replay load.
- No historical sound bursts on DSL fast-forward.
- No duplicate cues after renderer switching.
- Clear event tracking on encounter reset.
- Never derive audio triggers by polling visible meshes.

---

# 3. Dual 3D camera contract

## 3.1 Camera states

| Property | Live | Paused |
|---|---|---|
| Projection | Perspective | Orthographic |
| Vertical FOV | 42° | N/A |
| Downward pitch | 14° laptop / 17.5° desktop | Exactly 90° |
| Horizontal orientation | Looking toward −Z | North up |
| Roll | 0° | 0° |
| Near / far | 0.5 / 380 m | 0.5 / 380 m |
| Framing | Arena plus Tokyo skyline | Full arena, centered in safe area |
| Grid | Minimal perimeter | Full tactical grid |
| Ambient animation | Active | Frozen |
| Targeting | Live perspective | Full overhead |

The master controller's original perspective FOV is 42°. Its effective live downward angle is approximately 17.5°. The proposed laptop adjustment reserves space for Tokyo Tower beneath the shorter viewport's HUD.

Aiming maintains the underlying pause state and camera angle. Selecting a skill must never automatically pause, resume or switch views.

## 3.2 HUD-safe framing

Use existing [`computeArenaFitBounds()`](https://github.com/spotco/RobotRPGReborn/blob/0f6f35b/src/combat/presentation/layout-solver.ts) with actual measured DOM rectangles.

```text
┌────────────────────── #hud-top ─────────────────────┐
├──────────────────── Banner lane ────────────────────┤
│                                      ┌──────────────┐
│        Unobstructed camera area      │              │
│                                      │   ACTION     │
│         ┌──────────────────┐         │   MONITOR    │
│         │   24 m × 16 m    │         │              │
│         │      ARENA       │         │              │
│         └──────────────────┘         │              │
│                                      └──────────────┘
├───────────────────── Hint lane ─────────────────────┤
│ REN       │ KURUMI    │ MANAMI     │ SIMONE         │
└──────────────────── #hud-bottom ────────────────────┘
```

Retain existing reservations:

- 8 px viewport margin.
- 8 px separation from permanent HUD.
- 32 px autopause banner lane.
- 28 px context-hint lane.
- 5% fit padding on each side.

Use `ResizeObserver` for all three permanent HUD regions. Refit or reclamp after layout changes, viewport resizing, font readiness and DPR changes.

The camera must use an off-center projection so the arena appears inside the measured safe area.

## 3.3 Exact paused fit

For safe rectangle `S` in CSS pixels:

```ts
const scale = Math.min(
  0.9 * S.w / arenaWidthMetres,
  0.9 * S.h / arenaDepthMetres
);
```

Set the orthographic frustum relative to the full viewport and safe center `(cx, cy)`:

```ts
camera.left   = -cx / scale;
camera.right  = (viewportWidth - cx) / scale;
camera.top    = cy / scale;
camera.bottom = -(viewportHeight - cy) / scale;

camera.position.set(0, 40, 0);
camera.up.set(0, 0, -1);
camera.lookAt(0, 0, 0);
```

This guarantees:

- True 90° overhead geometry.
- Equal X and Z scale.
- No perspective distortion.
- North at the top.
- Entire arena inside the measured safe rectangle.

Show a 1 m tactical grid, stronger 5 m divisions, perimeter and readable coordinates.

## 3.4 Exact live perspective fit

Let:

```text
θ = live pitch
f = viewportHeight / (2 × tan(42° / 2))
a = 0.45 × safeWidth
b = 0.45 × safeHeight
```

For a world point `(x,y,z)` centered on the arena:

```text
q = z cosθ + y sinθ
v = z sinθ − y cosθ

screenX = cx + f x / (D − q)
screenY = cy + f v / (D − q)
```

Fit the eight corners of the arena's visual envelope:

```text
x ∈ {−12, +12}
z ∈ {−8, +8}
y ∈ {0, 4}
```

Derive the envelope height from active tuning and obstacle heights, allowing taller verified replay scenarios.

```text
D = max over corners of
    max(q + near + 0.01,
        q + f × max(|x| / a, |v| / b))
```

Position the camera at:

```ts
camera.position.set(
  0,
  D * Math.sin(theta),
  D * Math.cos(theta)
);
camera.lookAt(0, 0, 0);
```

Use a projection offset to center horizontally on the safe rectangle. Vertically align the nearest arena edge with the bottom of the padded fit area.

This preserves skyline space above the arena while keeping the tactical ground visible.

### Reference geometry

The following values were calculated using proposed 64 px top and 188 px bottom HUD budgets and the existing monitor widths.

| Viewport | Safe rectangle | Paused arena size | Live camera distance |
|---|---|---:|---:|
| 1280×720 | `(8,104)–(990,496)` | 529.2 × 352.8 px | 34.20 m |
| 1440×900 | `(8,104)–(1138,676)` | 772.2 × 514.8 px | 36.50 m |

These are reference calculations. Actual browser layout measurements remain authoritative.

## 3.5 Transition

- Duration: **420 ms**.
- Easing: `smoothstep(t) = t²(3 − 2t)`.
- Use camera wall-clock time from `PlaybackClock.advanceFrame().cameraDtMs`.
- Continue camera animation while simulation is paused.
- Reverse from the current interpolated camera when pause changes mid-transition.
- Respect `prefers-reduced-motion` with immediate transitions.

Use a continuous projection transition from perspective to orthographic. For eased progress `p`, use `k = 1 − p` and a shared projected denominator:

```text
D − k × (z cosθ + y sinθ)
```

Interpolate pitch toward 90°, solve the safe fit for the current projection, and smoothly remove the live vertical composition offset.

Implement this using a consistent custom projection matrix with valid near/far clipping and an updated inverse matrix. At the endpoints, use the exact perspective and orthographic contracts.

Recheck the projected arena corners throughout the transition. Avoid unconstrained position or FOV interpolation that clips the near edge.

### Deterministic snapping

```ts
view.setPaused(true, true);
view.snapCamera();
```

Boot, reset, explicit REFIT and deterministic screenshot setup must complete camera changes synchronously.

## 3.6 Pan, zoom and REFIT

**Hard rule:** The complete arena must remain inside the unobstructed HUD-safe rectangle.

Define zoom relative to the fitted camera.

- Default zoom `1.0`.
- Minimum `0.75`.
- Maximum `1 / 0.9`, further limited by the actual projected bounds.
- Existing wheel factor `1.12` per step.
- Existing pan speed `480 CSS px/s`.
- Ignore non-finite input and horizontal-only wheel events.

For each requested pan or zoom:

1. Calculate the candidate projection.
2. Project the arena boundary and active height envelope.
3. Clamp the requested screen translation to the available safe-area slack.
4. Restrict the ground focus to the arena.
5. Reject or reduce zoom if no valid translation exists.
6. Update hover and targeting preview.

Apply this treatment to the existing 2D renderer as well. Its present ±25% world padding permits unnecessary drift.

### REFIT contract

`Home` and `#btn-refit` must:

- Clear held movement keys and stale Shift state.
- Cancel drag, accumulated pan and zoom input.
- Cancel transition inertia.
- Measure current HUD bounds.
- Restore default zoom and center.
- Snap to the correct live or paused framing.
- Recompute hover and preview.
- Render immediately.

Clear camera input on blur, visibility changes, context menu, pointer cancellation, view switching, reset and replay load.

Suppress repeated movement events from keys held through REFIT until key release.

Retain v5's hidden-tab pause and visible-tab clock rebase.

---

# 4. Progressive information-density specification

## 4.1 Disclosure states

```ts
const mode = targetingMode
  ? 'aiming'
  : paused
    ? 'paused'
    : 'live';
```

Aiming is a disclosure override. Paused aiming retains the overhead camera and expanded tactical information.

## 4.2 Rendering matrix

| Information | WebGL world | Live Canvas2D | Paused Canvas2D | Aiming Canvas2D |
|---|---|---|---|---|
| Mechs | Full GLBs, shadows, animation | Identity glyph | Full identity plate | Relevant units emphasized |
| Facing | Ground wedge | Small directional marker | Complete direction and positional cues | Attack direction and class |
| HP | — | Compact bar for all | Numeric HP and bar | All relevant current values |
| Break | Break flash/halo | Compact bar | Numeric Break and status | Predicted Break |
| Energy | — | Selected ally, deck | All applicable plates | Cost and remaining energy |
| Aegis | Shield mesh and pulse | Charge pips | Charges, duration, held targets | Full sector and preview |
| Damage | Sparks and recoil | Short floating number | Full applied values | Predicted values |
| Healing | Green particles | Green number | Full healing values | Predicted healing |
| Wall slam | Impact ring and debris | Decisive label | Damage and Break details | Existing forecast information |
| Cast | Colored ground progress | Compact phase bar | Complete timeline | Interrupt and impact windows |
| Channel | Aura or active effect | Channel progress | Pulses and remaining ticks | Relevant deadlines |
| Recovery | Subtle dimming | Selected/relevant only | Full recovery bar | Relevant recovery deadlines |
| Targeting | Optional active beam | Selected, inspected and dangerous edges | All v5 edges | Relevant edges and forced threats |
| Movement | Short ground route | Selected/inspected path | All current paths | Preview and stop position |
| Queue | — | Small count | Numbered routes and commands | Shift-queue preview |
| Ground AoE | Filled geometry | Danger outline and imminent impact | Full labels and deadlines | Forecast and affected IDs |
| Arc shells | True elevated projectile | Shadow and imminent landing | Flight path, height, ETA | Full trajectory and interception |
| Cover | Buildings and rubble | Threatened/damaged cover only | IDs, kind, HP and LoS | Highlighted blockers and modifiers |
| Status | Matching world feedback | Compact icons | Full status and expiry | Relevant damage windows |
| Team Auto | — | Small AI/manual indicator | Tactic and override information | Preserve indicators |
| Aim tooltip | — | Hidden | Hidden until targeting | Complete v5 tooltip |

Keep team controls, squad cards, action monitor, inspector, recent hits and autopause controls available in every mode.

## 4.3 Live presentation

The live scene should communicate immediate decisions in under a second.

- Compact identity and HP/Break plate above each visible living unit.
- Team color, numbered ally glyph and role icon.
- Selected mech uses a white outer ring with team-colored interior.
- Show active casts with phase progress and imminent impact.
- Show numeric impact countdowns for incoming danger.
- Keep idle targeting lines hidden unless involving selected or inspected units.
- Preserve skill and forced-aggro edges.
- Show full movement routes only for selected and inspected units.
- Show recent damage, healing, Break and decisive events.
- Keep verbose expiry timestamps in the inspector.

Figures such as `T=174`, complete pulse schedules and unrelated attack forecasts should not occupy the normal live battlefield.

## 4.4 Paused presentation

At the end of the transition, the 3D view must provide complete 2D tactical parity.

Each living unit receives:

- Identity, pilot/hostile name and role.
- Facing and relevant positional class.
- Numeric HP, Break and Energy.
- Aegis charge state where applicable.
- Current target and action.
- Cast/channel/recovery progress.
- Status and expiration.
- Current movement intent and queue badges.
- AI tactic/manual override state.

Display all targeting edges using the existing priority order:

```text
skill > forcedAggro > taunt > focus > heal > aggro > auto
```

Reuse canonical source/destination sorting, parallel-edge offsets, incoming arrowhead separation and clipped leader lines.

Call:

```ts
computeActionTimeline(
  action,
  obs.tick,
  tuning,
  obs.deliveries
);
```

Keep launch, impact, pulse, recovery and detached projectile deadlines synchronized with v5.

## 4.5 Aiming presentation

Use the existing controller preview pathway and [`buildAimTooltipContent()`](https://github.com/spotco/RobotRPGReborn/blob/0f6f35b/src/combat/presentation/aim-tooltip.ts).

```ts
const content = buildAimTooltipContent({
  actorId: tm.actorId,
  slot: tm.slot,
  skillId: tm.skillId,
  displayName: tm.displayName,
  preview: tm.preview!,
  queuePreview: tm.queuePreview,
  obs: state.obs,
  tuning: state.tuning,
  speed: state.speed,
  shiftQueue: state.shiftHeld,
});
```

Preserve every supported v5 diagnostic:

- Validity and rejection reasons.
- Range and gap.
- Energy cost and remaining energy.
- Acquisition and movement path.
- Cover and obstacle modifiers.
- Interception and actual recipients.
- Arc-over-wall information.
- Predicted damage, Break and healing.
- Cast, pulse, arrival, impact and recovery timing.
- Interrupt eligibility and windows.
- Vulnerable and Broken overlap.
- Lunge destination and stop position.
- Shift-queue outcomes.

Use the authoritative `PreviewResult` to construct all WebGL preview geometry.

Dim unrelated world geometry slightly while aiming. Keep enemy danger indications fully legible.

## 4.6 Screen-space layout and contrast

Reuse `OccupancySolver` and its existing overflow infrastructure.

Both rendering layers share CSS width, height, DPR, current camera matrices and display-frame coordinates.

```ts
const dpr = Math.min(window.devicePixelRatio || 1, 2);
```

### Projection-aware exclusions

The existing solver models circles, cones and capsules in screen space. Perspective turns circles into non-circular projected contours.

Extend `DangerContour` with a projected-polyline variant.

```ts
type ProjectedContour = {
  kind: 'polyline';
  points: ScreenPoint[];
  closed: boolean;
};
```

Project ground curves using enough samples to maintain less than 1 CSS pixel of deviation. Include projected building bounds, unit silhouettes, shield boundaries and real DOM exclusions.

Keep the original 2D geometry branches unchanged.

### Placement priority

1. Aim tooltip and decisive aim badges.
2. Enemy telegraphs and imminent impacts.
3. Selected, inspected and threatened plates.
4. Remaining unit plates.
5. Ally telegraphs, ground locks and status labels.
6. Queue, movement and terrain labels.
7. Routine floating numbers.

Preserve existing clearance rules:

| Separation | Minimum |
|---|---:|
| Label to label | 4 px |
| Label to DOM exclusion | 4 px |
| Label to terrain exclusion | 4 px |
| Label to danger contour | 3 px |
| Routine float to telegraph/tooltip | 12 px |

Use deterministic candidate order and displacement leader lines.

At supported desktop sizes, every mandatory label must be placed without collision. Retain the existing DOM overflow fallback for constrained displays.

### Daytime readability

| Element | Treatment |
|---|---|
| Plate background | `rgba(7, 16, 27, 0.92)` |
| Tooltip background | `rgba(6, 13, 23, 0.97)` |
| Primary text | `#F4F8FF` |
| Secondary text | `#BED0E4` |
| Ally | `#65C7FF` |
| Hostile | `#FF8178` |
| Healing | `#70F0B3` |
| Break/Aegis | `#FFD56A` |
| Selection | `#FFFFFF` |
| Free-floating text | 3 px dark outline and soft shadow |

Use 11–13 px readable tactical text wherever practical, with larger damage numbers and prominent danger countdowns. Provide dark outer strokes on world contours so they remain visible over white road markings and bright roofs.

Never encode important state using color alone.

---

# 5. HUD and controls integration

## 5.1 Branding

Update `index.html`:

```html
<title>RobotRPGReborn</title>
```

Use `RobotRPGReborn` as the visible product identity. Retain `FIRST BREACH` as scenario identity and `V5` as a compact version badge.

Remove obsolete product branding from the application shell, boot errors, README and deployment metadata. Preserve historical artifacts unchanged.

## 5.2 Top HUD

```text
RobotRPGReborn  FIRST BREACH   PAUSED   ¼  ½  1×  2×  4×
[3D | 2D]   [SFX] [BGM]   [TEAM AUTO] [AUTOPAUSE]
[CONTROLS] [REFIT] [RESTART]
```

Organize into a responsive two-row grid at laptop widths.

```html
<div class="view-toggle" role="group" aria-label="Rendering mode">
  <button
    type="button"
    data-testid="view-3d"
    data-view="3d"
    aria-pressed="true"
  >3D</button>

  <button
    type="button"
    data-testid="view-2d"
    data-view="2d"
    aria-pressed="false"
  >2D</button>
</div>

<button type="button"
        data-testid="sfx-toggle"
        aria-pressed="true">SFX</button>

<button type="button"
        data-testid="bgm-toggle"
        aria-pressed="true">BGM</button>
```

- Active rendering mode receives a filled cyan treatment.
- Button state reflects the active view immediately.
- Add `V` to the controls popover.
- Preserve all existing buttons, test IDs, keyboard behavior and accessible names.
- Audio preferences may persist independently in local storage.
- View preference follows the URL and defaults to 3D when absent.

## 5.3 URL and keyboard behavior

```ts
const requested = new URL(location.href)
  .searchParams.get('view');

const initialView: ViewMode =
  requested === '2d' ? '2d' : '3d';
```

Update the query through `history.replaceState()` on view changes. Preserve other parameters and the URL fragment.

| Input | Action |
|---|---|
| `V` | Toggle 3D / 2D |
| `Home` | Refit active camera |
| `WASD` / arrows | Bounded camera pan |
| Wheel | Bounded cursor-centered zoom |
| `Space` / `Tab` | Pause/resume |
| `1–4` | Select pilot |
| `Q`, `E` | Skill targeting |
| Right-click | Move/focus or cancel targeting |
| `Shift` | Queue command |
| `F` | Flank |
| `H`, `X`, `C` | Hold, stop, cancel aura |
| `T` | Team Auto |
| `[`, `]` | Playback speed |
| `R` | Reset encounter |
| `Escape` | Existing dismissal hierarchy |

Ignore `V` repeats, modifier combinations, editable controls and open popovers.

Changing views mid-aim retains the skill and recomputes the cursor target through the new projection.

## 5.4 Pilot portraits

Reuse the four existing assets:

```text
assets/pilots/ren.png
assets/pilots/kurumi.png
assets/pilots/manami.png
assets/pilots/simone.png
```

Insert the portrait in each existing `.pilot-card` header or alongside its resource bars.

```text
┌────────────────────────────────────┐
│ ┌────┐ [1] REN         KESTREL-01  │
│ │    │ HP ████████████     180/180 │
│ │IMG │ EN ███████           60/100 │
│ └────┘ BR ██                 12/80 │
│ [Flank Striker              ▾]     │
│ Moving → Sentinel                  │
│ [Q Back Melee]   [E Dash Attack]   │
└────────────────────────────────────┘
```

- Portrait size 36×36 px at 1280 width, 42×42 px at 1440.
- Fixed-size container with `object-fit: cover`.
- Preserve pilot number, tactic selector, target, action, all resource values and skill buttons.
- Retain Kurumi's charge indicator.
- Dim dead pilots.
- Update existing nodes in place to preserve focus and prevent layout shifts.

## 5.5 Responsive layout budgets

| Region | 1280×720 | 1440×900 |
|---|---:|---:|
| Top HUD target maximum | 64 px | 64 px |
| Bottom deck target maximum | 188 px | 188 px |
| Action monitor width | 274 px | 286 px |
| Outer monitor separation | ≥4 px | ≥4 px |
| Viewport horizontal overflow | 0 px | 0 px |
| Outer monitor overflow | ≤1 px | ≤1 px |

Retain the controller's measured monitor positioning:

```ts
const top = Math.ceil(topRect.bottom + 4);
const height = Math.floor(bottomRect.top - top - 4);
```

Only the monitor's intended inner detail panels may scroll.

Preserve the existing skill text, location and monitor information without ellipsis. Reflow secondary timing metadata before reducing essential control sizes.

---

# 6. Window API, cleanup and verification

## 6.1 Public debugging API

Preserve all current `RobotRpgApi` methods, `version: '5.0.0'` and `ruleset: 'tactical-v5'`.

Add:

```ts
interface RobotRpgApi {
  getViewMode(): '3d' | '2d';

  setViewMode(
    mode: '3d' | '2d'
  ): void;

  waitForModels(): Promise<void>;

  getCameraState(): CameraInspection;

  refitCamera(): void;

  snapCamera(): void;

  projectWorld(
    xMm: number,
    zMm: number,
    yMm?: number
  ): ScreenPoint;

  pickGround(
    xCss: number,
    yCss: number
  ): Vec2 | null;

  getAudioState(): {
    unlocked: boolean;
    sfxEnabled: boolean;
    bgmEnabled: boolean;
    paused: boolean;
  };
}
```

`setViewMode()` must be synchronous with respect to interaction ownership and engine state. GPU loading may continue asynchronously.

Invalid mode values throw `TypeError` without changing the current view.

### Layout inspection

Preserve:

```ts
window.__ROBOT_RPG_LAYOUT__()
```

Maintain existing fields for 2D callers. Add optional 3D inspection data.

```ts
interface LayoutSnapshot {
  viewMode?: ViewMode;
  camera3d?: CameraInspection;

  modelStatus?: Array<{
    unitId: string;
    model: string;
    loaded: boolean;
  }>;

  renderedObstacles?: Array<{
    id: string;
    destroyed: boolean;
    rubbleVisible: boolean;
    boundsMm: {
      minX: number;
      maxX: number;
      minZ: number;
      maxZ: number;
      height: number;
    };
  }>;
}
```

Preserve existing rendered projectile, shockwave, ground-lock, tooltip, exclusion, placement and overflow diagnostics.

Three-dimensional tests must use `projectWorld()` instead of assuming a constant `camera.pxPerMm`.

## 6.2 Legacy cleanup

The v5 TypeScript configuration currently excludes `src/game`, allowing obsolete systems to remain outside normal compilation.

Perform cleanup after the visual adapters are connected.

| File or group | Disposition |
|---|---|
| `src/game/gameController.ts` | Remove obsolete controller |
| `src/game/tacticalSim.ts` | Remove obsolete simulation |
| `src/game/combatAI.ts` | Remove |
| `src/game/combatConfig.ts` | Remove |
| `src/game/combatDSL.ts` | Remove |
| `src/game/combatEffects.ts` | Remove |
| `src/game/combatGeometry.ts` | Remove |
| `src/game/combatObservation.ts` | Remove |
| `src/game/combatOrders.ts` | Remove |
| `src/game/combatPathfinding.ts` | Remove |
| `src/game/combatReplay.ts` | Remove |
| `src/game/levelData.ts` | Remove after scene dimension migration |
| `src/game/types.ts` | Remove after visual-type audit |
| `src/game/visualTypes.ts` | Retain simplified visual contracts |
| `sceneBuilder.ts`, `mechBuilder.ts` | Retain and adapt |
| `audio.ts`, `textures.ts` | Retain and integrate |

Audit `tools/combat-cli.ts`, `tools/combat-baselines.ts`, `tools/validate-combat-config.ts` and `tests/combat-v2.test.ts` before deleting their dependencies. These reference the older combat implementation. Retire obsolete tooling or redirect supported entry points to the existing v5 CLI.

Keep legacy v2 sources available through Git history if retired.

Remove the blanket `src/game` TypeScript exclusion once the remaining visual modules compile cleanly.

---

## 6.3 Verification gate A — Backend immutability

Run:

```bash
npm ci
npm run build
npm run test:unit
```

Required result:

```text
109 tests
109 passing
0 failures
0 skipped
```

Additional presentation tests may increase the count. All original tests must remain present.

Enforce protected-path immutability:

```bash
git diff --exit-code 0f6f35b -- \
  src/combat/core \
  src/combat/dsl \
  content/combat \
  src/combat/presentation/playback-clock.ts \
  src/combat/presentation/browser-autopause.ts \
  artifacts/combat-v3 \
  artifacts/combat-v4 \
  artifacts/combat-v5
```

Accepted content SHA-256 values from the existing certification summary:

| Content | SHA-256 |
|---|---|
| Tuning | `e7006531a03475f5a6a26ac2011d59c2f2c038935a70928fc14c31c3c6369fb4` |
| Scenario | `82f67613e044cba1a5446134d3d41997914ad45fdef2c98d34c9ec544ebdae34` |

Continue rejecting incompatible v3 and v4 replays atomically.

## 6.4 Verification gate B — Existing 2D suite

The existing [tests/tactical.spec.ts](https://github.com/spotco/RobotRPGReborn/blob/0f6f35b/tests/tactical.spec.ts) contains seven browser test groups, including controlled RAF interpolation, 30 replay parity comparisons, desktop/laptop screenshots and REFIT regression coverage.

Modify all existing boot navigations to explicitly request:

```ts
await page.goto('/?view=2d');
```

Keep existing assertions, including the 2D projection formulas.

**Artifact protection:** The current suite writes screenshots, layout snapshots and browser parity reports into `artifacts/combat-v5/`. Separate immutable fixture inputs from new test outputs.

```text
Read-only fixtures:
  artifacts/combat-v5/

Generated outputs:
  tmp/integration/2d/
  tmp/integration/3d/
  tmp/integration/parity/
```

Apply the same protection to certification scripts that regenerate historical reports. Run those scripts only in disposable worktrees when needed.

Required 2D gates:

- All seven existing browser test groups pass.
- All 30 canonical replay comparisons pass.
- Autopause occurs at the accepted ticks, including T=21, 61 and 101.
- Mid-flight verified reload continues identically.
- Full 2D aiming diagnostics remain correct.
- Existing 14 desktop/laptop screenshot scenarios remain available.
- The forced 520×340 overflow fallback remains operational.
- Live sub-tick lunge aiming produces no BigInt errors.

## 6.5 Verification gate C — Shared-engine equivalence

Add `tests/unified-combat.spec.ts`.

```ts
test('switching renderer preserves encounter', async ({ page }) => {
  await page.goto('/?view=3d');

  await page.waitForFunction(() => !!window.__ROBOT_RPG__);

  await page.evaluate(async () => {
    const api = window.__ROBOT_RPG__;
    await api.waitForModels();

    api.exec(
      'kurumi channel Q\n' +
      'kurumi focus sentinel\n' +
      'ren flank sentinel\n' +
      'advance 20'
    );
  });

  const before = await page.evaluate(() => {
    const api = window.__ROBOT_RPG__;
    return {
      obs: api.observe(),
      replay: api.exportReplay(),
    };
  });

  await page.keyboard.press('v');

  expect(await page.evaluate(
    () => window.__ROBOT_RPG__.getViewMode()
  )).toBe('2d');

  await page.keyboard.press('v');

  const after = await page.evaluate(() => {
    const api = window.__ROBOT_RPG__;
    return {
      obs: api.observe(),
      replay: api.exportReplay(),
    };
  });

  expect(after).toEqual(before);
});
```

Additional mandatory cases:

1. Switch while actively running at all five playback speeds.
2. Switch during an airborne Manami Barrage.
3. Switch during an active Aegis channel.
4. Switch during an autopause banner.
5. Switch while aiming with Shift held.
6. Switch after cover destruction.
7. Switch after verified replay load.
8. Perform 100 alternating switches and confirm listener counts, audio cues and scene resource counts remain stable.

Add an integration-level test with injected engine creation spies to prove that view changes never construct a replacement engine.

### Replay parity matrix

Run the existing five accepted tactical routes:

```text
tactical-a
tactical-b
tactical-c
tactical-d
tactical-e-auto-assist
```

Against:

```text
0.25×
0.5×
1×
2×
4×
mixed rates and pauses
```

| Rendering policy | Comparisons |
|---|---:|
| 2D only | 30 |
| 3D only | 30 |
| Alternating 3D/2D at predetermined ticks | 30 |
| **Total** | **90** |

Every exported replay must match the accepted canonical replay byte-for-byte.

## 6.6 Verification gate D — Camera and picking

Run on 1280×720 and 1440×900, including DPR 1 and 2.

| Test | Acceptance |
|---|---|
| Default boot | 3D, paused, full overhead |
| `?view=2d` | Complete 2D renderer |
| `?view=3d` | Complete 3D renderer |
| Resume | Perspective camera with visible Tokyo framing |
| Pause | Exact 90° overhead at transition completion |
| Transition | No NaN, clipping, inversion or orientation flips |
| Safe fit | All four arena corners inside safe bounds |
| Projection round-trip | ≤2 mm using floating-point screen coordinates |
| Unit picking | All seven units selectable at their projected body |
| Team filter | Wrong-team candidates cannot win selection |
| Wheel stress | 100 zoom-in/out events remain bounded |
| Pan stress | Ten seconds in each direction remains bounded |
| Blur while moving | No continued drift |
| Hidden tab | Simulation freezes and keys clear |
| REFIT | Exact default fit restored repeatedly |
| Rapid pause/resume | Continuous reversal without camera jumps |
| Replay with taller wall | Updated geometry, occlusion and preview |

Sample the transition at controlled RAF intervals and verify bounds on every frame.

After REFIT, allow at most 0.5 CSS pixels of projected-position error against the initial fit.

## 6.7 Verification gate E — 3D world semantics

Add `tests/three-combat.spec.ts`.

- Seven distinct expected GLBs loaded and mounted.
- No accidental `weaver_sniper.glb` substitution.
- Four exact obstacle footprints with ≤1 mm bounds error.
- High walls remain intact at zero maximum HP.
- Destroyed low cover displays rubble.
- Reset restores intact cover.
- Direct projectile airborne height matches observation.
- Arc shell height, ground shadow and final impact match v5.
- Interpolation verified at `0`, `0.25`, `0.5` and `0.75`.
- Shield angle, radius, height, direction and pulse geometry match tuning.
- Initial 360° taunt and subsequent directional pulses are visually distinct.
- No duplicate wall-slam damage labels.
- Paused frame freezes combat VFX.
- Aim previews match the exact v5 forecast and tooltip lines.
- Independent SFX/BGM toggles work through pause, resume and view changes.
- No unexpected console errors, unhandled rejections or failed asset requests.

Use deterministic fixture replays and existing v5 unit-test scenarios to exercise rare outcomes, including boundary wall slams and cover destruction.

## 6.8 Verification gate F — Visual screenshots

Capture every following state at **both** target resolutions.

| Screenshot | Required evidence |
|---|---|
| `01_boot_paused` | Exact overhead fit, seven units, four obstacles |
| `02_live_tokyo` | Tower, park, clear sky, GLBs and clean live HUD |
| `03_live_combat` | Active movement, shots, impacts and readable plates |
| `04_autopause_cleave_t61` | Enemy cone, banner, complete timeline |
| `05_autopause_mortar_t101` | Ground lock, incoming AoE, impact timing |
| `06_midflight_t160` | Airborne Barrage and ground shadow |
| `07_paused_shells` | Full projectile paths and detached deliveries |
| `08_manami_q_intercept` | Correct wall interception |
| `09_manami_e_arc` | Arc over wall and landing preview |
| `10_manami_q_cover` | `cover_north`, covered trajectory and modifier |
| `11_kurumi_aegis` | 120° shield, two threat boundaries and charges |
| `12_kurumi_interrupt` | Counter-Bash lunge and interrupt window |
| `13_ren_vulnerable_broken` | Positional lunge and overlapping damage windows |
| `14_wall_slam` | Impact, applied HP/Break and decisive label |
| `15_cover_destroyed` | Rubble replacing intact storefront |
| `16_team_auto_live` | AI control and tactic indicators |
| `17_dense_paused` | All paths, targeting edges and complete plates |
| `18_settings_aim_dense` | Popover, aim tooltip and active telegraphs |
| `19_live_to_2d` | Same encounter rendered in tactical mode |
| `20_outcome` | Clean result modal with correct product branding |

Use the existing controlled RAF approach, fixed visual seeds, loaded textures, decoded portraits and `document.fonts.ready`.

Before deterministic captures:

```ts
await page.evaluate(async () => {
  const api = window.__ROBOT_RPG__;
  await api.waitForModels();
  await document.fonts.ready;
  api.snapCamera();
});
```

Use Playwright screenshot comparison against separately reviewed integration baselines. Pin browser version, DPR, viewport, software rendering configuration and visual seed in CI.

### Visual rejection criteria

Reject the build if any supported desktop screenshot contains:

- Arena geometry hidden behind permanent HUD.
- Mandatory tactical labels overlapping one another.
- Labels obscuring intact obstacles or danger boundaries.
- Unreadable white text over daytime scenery.
- Floating numbers covering cast deadlines or aim tooltips.
- Idle targeting webs during live combat.
- Unexplained missing unit information during pause.
- Clipped controls or pilot cards.
- Outer action-monitor scrolling.
- Missing GLBs, portraits or terrain textures.
- Incorrect cover or projectile visualization.

---

# 7. Implementation sequence

| Phase | Deliverable | Exit gate |
|---|---|---|
| 1 | Protect v5 fixtures, extract view interface and stable canvas | Existing 2D suite passes |
| 2 | Shared frame interpolation and controller-owned view switching | Same-engine switching tests pass |
| 3 | Tokyo adapter, GLB normalization and obstacle mapping | Seven models and four exact obstacles |
| 4 | Dual camera, safe framing, picking and REFIT | Camera and projection gates pass |
| 5 | Projectile rendering, telegraphs, Aegis and combat effects | World-semantic tests pass |
| 6 | Shared overlay layout, progressive disclosure and aiming | Dense visual gates pass |
| 7 | Audio bridge, toggle controls, portraits and branding | HUD and audio gates pass |
| 8 | Legacy cleanup, TypeScript coverage and certification | All 109 original tests and 90 parity runs pass |

## Final merge acceptance

- [ ] Protected backend, content and historical artifacts remain byte-identical.
- [ ] All 109 accepted unit tests pass.
- [ ] All seven original 2D browser test groups pass.
- [ ] All 90 canonical replay comparisons match.
- [ ] Both renderers share the same active engine.
- [ ] 3D is the default rendering mode.
- [ ] `V`, HUD buttons and URL selection work seamlessly.
- [ ] Tokyo daytime scenery and all seven GLBs are present.
- [ ] Live camera showcases Tokyo while maintaining tactical visibility.
- [ ] Paused camera is fully overhead and HUD-safe.
- [ ] Full tactical aiming and inspection remain available.
- [ ] Camera controls cannot become permanently stuck.
- [ ] Lyria BGM, independent audio controls and pause muffle work.
- [ ] All four pilot portraits appear in the squad deck.
- [ ] No competing legacy simulation remains in the production application.
- [ ] Product branding reads **RobotRPGReborn**.

---

**Inspection status:** I inspected the pinned repository sources directly through GitHub, including the simulation, projectile mathematics, controller, renderers, layout solver, audio, content, builders and existing browser tests. I also numerically checked the proposed camera geometry through 101 transition samples at each target resolution using the stated HUD budgets. The local execution sandbox failed to initialize, so browser rendering and test execution remain implementation acceptance gates. No repository changes or merge were performed.
