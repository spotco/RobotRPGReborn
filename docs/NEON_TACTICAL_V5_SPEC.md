# First Breach v5 · Tactical Control, Kinetic Impact, Aegis Bulwark & Tunable Allied AI

**Implementation contract** · target branch `feat/neon-tactical-v5`

---

## 1. Scope, Versioning & Compatibility Policy

1. **Five core pillars of v5:**
   - **Hold-by-Default Ally Movement:** Eliminate autonomous ally leash pursuit; explicit `focus`/`kite` pursue, ground `move` cancels chase and ends in `hold`, auto-facing and auto-attack remain automatic.
   - **Deterministic Knockback, Wall-Slam, Cast Pushback & Anti-Kiting:** Weight-scaled integer knockback and cast-phase delay with hard diminishing returns, wall-slam bonus damage/Break, stationary ranged firing, and enemy Relentless Advance anti-kiting.
   - **Kurumi Rework (Aegis Bulwark + Counter-Bash):** Replace passive 360° taunt toggle with a directional `120°` frontal shield channel with periodic kinetic pulses, mobile projectile interception, flank/rear vulnerability, and Q→E cooldown/empower synergy.
   - **Procedural Canvas2D Role Icons:** High-contrast vector silhouettes inside expanded unit disks for all 4 allies and 3 enemies, preserving `1–4` hotkey identity cleanly.
   - **Tunable "Team Auto Mode" & Allied AI Engine:** Deterministic, replayable in-core allied AI with JSON-defined customizable tactic profiles, manual override grace windows, HUD toggle + per-unit tactic selector, designed to power future allied NPCs directly.
2. **Version gate:**
   - Bump `schemaVersion: 5`, `ruleset: "tactical-v5"` on `tuning.json`, `scenario.json`, `Observation`, `CombatReplay`, and CLI metadata.
   - Set `scenario.id: "first_breach_v5"`, `replayVersion: 2`, `CombatSession.version: 5`, browser API `version: "5.0.0"`, `ruleset: "tactical-v5"`, default CLI session path `.combat/session-v5.json`.
   - Reject v3 and v4 replays before simulation in `schemaVersion → ruleset → replayVersion` order, surfacing `"Legacy tactical-v3/v4 replay · requires schemaVersion 5"` without touching live session state.
3. **Artifact preservation & balance retuning:**
   - Keep `artifacts/combat-v3/` and `artifacts/combat-v4/` **byte-identical**.
   - Publish all v5 DSL scripts, reports, canonical replays, screenshots, and certification outputs under `artifacts/combat-v5/`.
   - Balance numbers and DSL scripts may be retuned as specified below to satisfy v5 certification gates while maintaining the `10 Hz` integer millimeter clock (`4×` slow tactical pacing, zero floats/RNG/wall-clock in simulation).

---

## 2. Movement & Hold-by-Default Contract

### 2.1 Ally Movement State Machine
1. **No autonomous ally pursuit by default:**
   - All allies spawn with `movement: { kind: 'hold' }` (enemies continue spawning with `{ kind: 'guard', post: spawn }` and keep existing enemy pursuit AI).
   - Remove allied `guard` leash pursuit from `planMovement` (`simulation.ts`). Set `leash: 0` on all units in `tuning.json`.
   - Whenever an ally's finite order (`move`, `flank`) completes or fails (`movementFailureTicks`), whenever a `focus`/`kite` target dies, or whenever an ally enters `Broken`, set `actor.movement = { kind: 'hold' }` (never `guard`).
2. **Explicit pursuit vs. AoE dodge:**
   - **Right-click enemy (`focus`):** Issues `{ kind: 'focus', actorId, targetId }`. The ally actively chases until in eligible auto-attack range & LOS, showing the `focus` targeting edge in `combat-view.ts`.
   - **Right-click ground (`move`):** Cancels any active `focus`, `kite`, or foreground cast/channel, clears queue (unless Shift-queued), moves to destination, and transitions to `hold` on arrival. Moving out of an enemy AoE **always** cancels chase and keeps the unit safely planted.
   - **`flank` / `kite` / `hold` / `stop`:** Retain existing explicit semantics (`flank` ends in `hold`; `kite` maintains gap until overridden or target dies → `hold`).
3. **Auto-facing priority (`updateFacings` in `simulation.ts`):**
   Resolve in exact descending order:
   1. Active foreground `lockedHeading` (cone, dash, committed lunge).
   2. Active foreground unit-bound target (`footprint.kind === 'unit'`).
   3. **Active directional aura `lockedHeading`** (Kurumi Aegis Bulwark — prevents auto-attacks or flanking Hounds from twisting her shield!).
   4. Eligible current basic target (`basicAction !== null`).
   5. Nonzero movement velocity (`velocity.x !== 0 || velocity.z !== 0`).
   6. **Idle ally threat-facing (NEW):** If `u.team === 'ally' && u.movement.kind === 'hold' && u.basicAction === null`, face the nearest living enemy (ties: canonical unit order) so holding allies do not leave their rear arc exposed to approaching threats.
   7. Previous heading.

---

## 3. Deterministic Knockback, Wall-Slam, Cast Pushback & Anti-Kiting

### 3.1 New Constants & Unit Fields (`content/combat/tuning.json`)

Add to `tuning.constants`:
```json
"baseWeight": 100,
"brokenKnockbackBps": 15000,
"knockbackDrThresholdMm": 150,
"knockbackDrWindowTicks": 60,
"wallSlamMinRawKbMm": 200,
"wallSlamMinStoppedMm": 50,
"wallSlamDamageBase": 35,
"wallSlamBreakBase": 18,
"wallSlamObstacleDamage": 15,
"castPushbackCapBps": 3500,
"relentlessAdvanceTicks": 20,
"relentlessAdvanceSpeedBps": 13500,
"relentlessAdvanceKbBps": 5000
```

Add required integer `weight` (bounds `50..500`) to every `units.*`:
| Unit | `weight` | Class | Base Speed (v5) | Notes |
|---|---:|---|---:|---|
| `ren` | `100` | Light | `100` | Sticky assassin |
| `manami` | `100` | Light | `80` | Ranged DPS |
| `simone` | `100` | Light | `82` | Support |
| `hound` | `100` | Light | `105` | Vulnerable to heavy wall-slams! |
| `mortar` | `150` | Medium | `40` | Moderately anchored |
| `kurumi` | `160` | Medium | `70` (`38` in Aegis) | Immune to frontal KB in Aegis |
| `sentinel` | `250` | Heavy | `52` *(bumped from 45)* | Juggernaut; 40% KB unless Broken |

### 3.2 Per-Attack Knockback & Cast Pushback Table
Add required integer fields `knockbackMm` (`0..1500`) and `castPushbackTicks` (`0..30`) to every `units.*.auto` and `skills.*` (plus optional `rearKnockbackMm` and `rearCastPushbackTicks` on `ren_back_melee`, and `empoweredBonus*` on `kurumi_interrupt`):

| Owner | `knockbackMm` | `castPushbackTicks` | Design Role |
|---|---:|---:|---|
| `ren.auto` | `60` | `2` | Micro-jolt; never self-kites out of `650 mm` reach |
| `kurumi.auto` | `140` | `3` | Weighty melee strike; stays inside `750 mm` reach |
| `manami.auto` | `50` | `2` | Ballistic recoil; too small to kite enemies |
| `simone.auto` | `40` | `1` | Light disruptor tap |
| `sentinel.auto` | `200` | `4` | Heavy blow; can wall-slam Light allies |
| `mortar.auto` | `80` | `2` | Concussive round |
| `hound.auto` | `70` | `2` | Snappy bite |
| `ren_back_melee` (Q) | `120` (rear: `180`) | `4` (rear: `8`) | Sticky stab; rear hit heavily staggers casts |
| `ren_dash_attack` (E) | `260` | `5` | High-momentum cleave; wall-slams Hound/Mortar |
| `kurumi_aegis` (Q pulse) | `220` | `4` | Frontal kinetic pulse shoves frontline threats |
| `kurumi_interrupt` (E) | `520` (+`100`/charge) | `0` (hard interrupts) | Signature heavy shove into walls or Manami E |
| `manami_ranged` (Q) | `320` | `8` | Railgun punch; shoves Mortar out of cover |
| `manami_barrage` (E) | `220` / shell | `4` / shell | Radial concussive scatter |
| `simone_heal` (Q) | `0` | `0` | Support heal |
| `simone_vulnerability` (E) | `0` | `3` | Disruptor ping (no unwanted displacement) |
| `sentinel_cleave` (Q) | `480` | `8` | Brutal frontal sweep |
| `sentinel_slam` (E) | `580` | `10` | Radial shockwave |
| `mortar_bomb` (Q) | `360` | `7` | Heavy artillery crater |
| `mortar_triple` (E) | `240` / shell | `4` / shell | Rolling scatter |
| `hound_dash` (Q) | `260` | `5` | Pounce knock-aside |
| `hound_bite` (E) | `160` | `5` | Snapping lunge |

### 3.3 Exact Integer Knockback & Wall-Slam Resolution
Applied immediately after `applyDamageToTarget` if `victim.alive && rawKb > 0`:
1. **State fields on `UnitState`:**
   - `knockbackStacks: number` (reset to `0` when `tick >= knockbackWindowUntilTick`, checked at impact and in Phase 2 boundary housekeeping)
   - `knockbackWindowUntilTick: number` (default `0`)
2. **Frontal Aegis Immunity:** If victim is channeling `kurumi_aegis` and `classifyPosition(victim.body, aura.lockedHeading, knockbackOrigin) === 'front'`, effective knockback = `0` (no DR stack consumed).
3. **Effective Knockback Distance (`BigInt` single division, floored):**
   - `brokenBps = victimBrokenBefore ? constants.brokenKnockbackBps : 10000`
   - `relentlessBps = victim.relentlessActive ? constants.relentlessAdvanceKbBps : 10000`
   - `drTable = [10000, 5000, 2500, 0]`
   - `usesDr = rawKb >= constants.knockbackDrThresholdMm` (`150`)
   - `drBps = usesDr ? drTable[Math.min(3, victim.knockbackStacks)] : 10000`
   - `effKb = Number((BigInt(rawKb) * BigInt(constants.baseWeight) * BigInt(brokenBps) * BigInt(relentlessBps) * BigInt(drBps)) / (BigInt(victim.weight) * 10000n * 10000n * 10000n))`
   - If `usesDr`: increment `victim.knockbackStacks = Math.min(3, victim.knockbackStacks + 1)` and set `victim.knockbackWindowUntilTick = tick + constants.knockbackDrWindowTicks`.
4. **Direction Vector (`Heading` scale `10000`):**
   - `swing` / `lunge` / `dash` / `wave` (`cone`) / `aegis` pulse: `normalize(victim.body - zoneOrAttackerOrigin, fallbackHeading)`.
   - `direct` projectile: `normalize(proj.aim - proj.start.xz, victim.body - impactPos)`.
   - `arc` / `selfArea` radial bursts: `normalize(victim.body - impactPosOrCenter, attackerHeading)`.
5. **Discrete Swept Displacement:**
   - Compute `dest = { x: victim.body.x + roundDiv(dir.x * effKb, 10000), z: victim.body.z + roundDiv(dir.z * effKb, 10000) }`.
   - Step along `victim.body → dest` using the existing deterministic integer swept legality solver (`stepTowardPoint` against arena bounds, intact obstacles, and `getSolidBodiesForActor`).
   - Move `victim.body` to the farthest legal integer position `stopPos`. Let `actualMm = ceilSqrt(distSqBig(startPos, stopPos))`.
   - If `actualMm > 0`, emit `knockback` event (`from`, `to`, `amount: actualMm`, `reason: rawKb >= 150 ? 'heavy' : 'jolt'`).
   - **Dynamic Telegraph Shift:** If victim has an active foreground `selfArea` or `cone` action (`sentinel_slam` / `sentinel_cleave`), immediately update its `footprint` center/origin to `stopPos` so shoving a casting enemy physically shifts its danger zone!
6. **Wall-Slam Bonus (Obstacles & Arena Boundary):**
   - Trigger condition: `rawKb >= constants.wallSlamMinRawKbMm (200)` AND `effKb - actualMm >= constants.wallSlamMinStoppedMm (50)` AND probing `1 mm` further along `dir` fails due to an **intact obstacle or arena boundary** (not a unit body).
   - Bonus base payload:
     - `slamDmg = Math.max(1, Math.floor((constants.wallSlamDamageBase * constants.baseWeight) / victim.weight))` (Light `35`, Medium `23`, Heavy `14`)
     - `slamBrk = Math.max(1, Math.floor((constants.wallSlamBreakBase * constants.baseWeight) / victim.weight))` (Light `18`, Medium `12`, Heavy `7`)
   - Emit `wall_slam` event (`obstacleId` if obstacle else `null`, `contact: obstacle ? 'obstacle' : 'boundary'`, `visual: 'area_impact'`).
   - Apply `slamDmg` / `slamBrk` via `applyDamageToTarget` (affected by pre-hit Broken and Vulnerability, never covered; does not re-trigger knockback).
   - If stopped by a destructible low-cover obstacle (`maxHp > 0`), also apply `constants.wallSlamObstacleDamage (15)` via `applyObstacleDamage`.

### 3.4 Exact Cast Bar Pushback Rules
Add `castPushbackHits: number` and `castPushbackTotal: number` (initialized `0`) to `ActionState`.
Applied after knockback/wall-slam if `victim.alive && !killed && !broke && rawPb > 0 && victim.actions.foreground?.phase === 'cast'`:
1. **Cast phase ONLY:** Never delays `channel` or `recover`.
2. **Frontal Aegis Immunity:** If victim is channeling `kurumi_aegis` and attack originates from front `120°`, pushback = `0`.
3. **Weight + DR + Hard Cap:**
   - `scaledPb = Math.floor((rawPb * constants.baseWeight) / victim.weight)`
   - `drBps = [10000, 5000, 2500, 0][Math.min(3, fg.castPushbackHits)]`
   - `baseCast = tuning.skills[fg.skillId].castTicks`
   - `cap = Math.floor((baseCast * constants.castPushbackCapBps) / 10000)` (max `+35%` of base cast time, e.g., Sentinel Cleave `52t → +18t`, Slam `68t → +23t`, Mortar Bomb `64t → +22t`, Manami Q `28t → +9t`)
   - `applied = Math.min(Math.max(0, cap - fg.castPushbackTotal), Math.floor((scaledPb * drBps) / 10000))`
4. **State Mutation:**
   - If `applied > 0`:
     - `fg.totalTicks += applied`
     - `fg.remainingTicks += applied`
     - `fg.castPushbackTotal += applied`
     - `fg.castPushbackHits += 1`
     - Emit `cast_pushback` event (`actorId: attacker.id`, `targetId: victim.id`, `actionId: fg.instanceId`, `amount: applied`).
   - Cooldown (`readyTicks`) remains `startedTick + cooldownTicks`. `computeActionTimeline` and `preview.ts` automatically read the updated `totalTicks`/`remainingTicks`, keeping all HUD countdowns exact.

### 3.5 Anti-Kiting Guardrails
Four interlocking rules prevent ranged/knockback kiting from trivializing melee threats without hurting tactical AoE dodging:
1. **Stationary Ranged Basic Fire:** In Phase 7 (`resolveBasicActions`), units with `auto.delivery.type === 'direct'` (and `autoHeal`) may only fire a basic attack/heal on tick `b` if they did **not** move during Phase 3 (`u.velocity.x === 0 && u.velocity.z === 0`). Moving out of an AoE remains 100% full speed, but zero-cost shoot-while-running kiting is impossible.
2. **Relentless Advance (Enemy Melee Pursuit Surge):** Track `chaseTicks: number` and `relentlessActive: boolean` on `UnitState`.
   - For enemy melee units (`sentinel`, `hound`), each tick they move in Phase 3 without landing a hit or starting a foreground skill increments `chaseTicks`.
   - Once `chaseTicks >= constants.relentlessAdvanceTicks (20)`, set `relentlessActive = true`: **+35% movement speed** (`roundDiv(speed * 13500, 10000)`: Sentinel `52 → 70 mm/t`, Hound `105 → 142 mm/t`) and **50% knockback resistance** (`5000 bps`).
   - Resets (`chaseTicks = 0`, `relentlessActive = false`) when the enemy lands any attack, starts any skill, or enters `Broken`.
3. **Knockback DR & Poise (`100% → 50% → 25% → 0%` over `60t`):** Prevents infinite shove chains.
4. **Micro Ranged-Auto Knockback (`40–50 mm`):** Ranged autos feel tactile without pushing enemies back faster than they walk.

---

## 4. Kurumi Rework: Directional Aegis Bulwark + Pulse + Counter-Bash

### 4.1 Skill Configuration (`tuning.json`)

**Q — `kurumi_aegis` ("Aegis Bulwark", replaces `kurumi_taunt`):**
- `kind: 'aegis'`, `target: 'point'`, `trajectory: 'ground'`, `delivery: { type: 'aegis' }`
- `range: 3600` (sustained frontal taunt cone reach; total from center `4250 mm`)
- `pulseRange: 2800` (frontal kinetic pulse cone reach; total from center `3450 mm`)
- `shieldRadius: 1150` (frontal `120°` mobile projectile interception arc — `500 mm` wider than Kurumi's `650 mm` body)
- `shieldHeight: 1400` (blocks all direct ground rounds at `y = 1000 ± 125`)
- `coneDegrees: 120` (exact integer check: `dot(H, V) >= 0 && 4 * dot(H, V)² >= H² * V²`)
- `energy: 18`, `reorientEnergy: 6`, `cooldownTicks: 120` (applied on Aegis end/cancel so active 12s window has a real 12s recharge cycle), `reorientCooldownTicks: 30`
- `castTicks: 0`, `channelTicks: 120` (12.0 sim s finite duration; runs in **aura lane**), `recoverTicks: 0`
- `activationThreat: 100` (**360° initial taunt burst** within `3600 mm` ground LOS on activation)
- `pulseIntervalTicks: 40` (pulses at elapsed `40, 80, 120` — **3 kinetic pulses** over full duration)
- `pulseThreat: 35`, `damage: 10`, `break: 6`, `knockbackMm: 220`, `castPushbackTicks: 4`, `obstacleDamage: 12`
- `moveSpeedBps: 5500` (Kurumi moves at `39 mm/t` while Aegis is active)
- `frontDamageBps: 7000`, `frontBreakBps: 7000` (30% HP dmg & Break mitigation, 0% knockback, 0 cast pushback from horizontal front `120°`; overhead `arc` shells bypass horizontal shield)
- `blockReduceECooldownTicks: 15`, `maxAegisCharges: 3`

**E — `kurumi_interrupt` ("Counter-Bash", tuned from v4):**
- `cooldownTicks: 240` *(down from 260)*, `energy: 24`, `range: 1000`, `stepMm: 375` (max lunge gap `2500 mm`)
- Base payload: `damage: 55`, `break: 48`, `knockbackMm: 520`, `castPushbackTicks: 0` + hard Interrupt
- **Aegis Charge Empower (consumes all `aegisCharges`, `0..3`, on release):**
  - Per charge: **`+15` damage, `+10` Break, `+100 mm` knockback** (`max 3 charges → 100 dmg / 78 BR / 820 mm knockback` + Interrupt + Wall-Slam!).

### 4.2 Exact Aegis Mechanics & Edge Cases
1. **Activation & Re-orientation:**
   - Casting Q with `{ kind: 'point', pos }` sets `lockedHeading = normalize(pos - kurumi.body, kurumi.heading)`.
   - If `pos === kurumi.body`, fallback to `kurumi.heading` (also supported by convenience DSL `kurumi channel Q` without coordinates!).
   - **While already channeling Aegis:** Casting Q again (when `tick >= readyTicks.Q` and `energy >= 6`) **re-orients** `aura.lockedHeading` immediately without cancelling the channel, spends `6` energy, sets `readyTicks.Q = tick + 30`, and emits `aegis_reorient`.
2. **Frontal Projectile Interception (`projectiles.ts`):**
   - In `solveProjectileChord`, for any opposing `direct` projectile (`filter === 'all_bodies' || filter === 'enemy_only'`), test collision against an active Aegis caster's **frontal `120°` shield cylinder** (`radius = shieldRadius = 1150`, `height = shieldHeight = 1400`, restricted to offsets where `classifyPosition(kurumi.body, aura.lockedHeading, contactXZ) === 'front'`).
   - If the shield is hit earlier than the unit's core body (or instead of a shot passing past her toward an ally), record `contact = 'shield'`, `contactId = kurumi.id`, detonate at the shield contact point, apply 70% damage/Break (30% mitigation) + 0 KB to Kurumi, and **occlude the burst splash for all allies located behind Kurumi's shield plane** (`dot(aura.lockedHeading, ally.body - kurumi.body) < 0`).
   - Overhead `arc` shells (`mortar_bomb`, `mortar_triple`, `manami_barrage`) fly over the `1.4 m` horizontal shield from `4.0 m` apex and bypass Aegis mitigation/occlusion (requiring players to dodge ground telegraphs).
3. **Flank / Rear Counterplay:**
   - Any attack whose origin/impact center classifies as `flank` or `rear` relative to `aura.lockedHeading` bypasses Aegis completely (100% damage, 100% Break, 100% knockback, zero Aegis Charge gained).
4. **Block-Triggers-Charge & Cooldown Reduction:**
   - Any opposing attack mitigated by Kurumi's frontal Aegis (melee, wave, direct, or shield-intercept) emits `aegis_block`, increments `kurumi.aegisCharges = Math.min(3, kurumi.aegisCharges + 1)`, and reduces `kurumi.readyTicks.E = Math.max(tick, kurumi.readyTicks.E - 15)`.
   - Aegis Charges persist on Kurumi until consumed by E release or until death.
5. **Canvas & HUD Representation:**
   - Render Aegis on `combat-view.ts` as a bright cyan-gold `120°` frontal arc at `shieldRadius` (`1150 mm`) with radial shield ribs + dashed translucent `120°` taunt/pulse cone outline (`2800 mm` pulse inner arc, `3600 mm` taunt outer arc).
   - Show active Aegis Charge pips (`⚡ 0–3`) on Kurumi's squad card and E button tooltip (`Counter-Bash [3x EMPOWERED]`).

---

## 5. Procedural Canvas2D Vector Role Icons & Hotkey Presentation

In `src/combat/presentation/combat-view.ts`:
1. **Expanded Protected Inner Disk:**
   - Update `drawProtectedIdentityAndFacing` from `innerR = Math.max(7, r * 0.62)` to **`innerR = Math.max(8.5, r * 0.76)`**.
2. **Synchronous Canvas2D Vector Paths (`drawRoleIcon(ctx, role, cx, cy, size, fillColor)`):**
   - Zero async SVG/image loads; normalized `[-1, 1]` coordinates scaled by `s = innerR * 0.66`, bold filled primitives for crisp DPR rendering:
     - **`defender` (Kurumi — Heater Shield):** 5-vertex filled shield (`(-0.72,-0.78) → (0.72,-0.78) → (0.72,0.05) → (0,0.88) → (-0.72,0.05)`).
     - **`attacker` (Ren — Diagonal Sword):** Bold 45° tapered blade (`(0.75,-0.75)` tip to `(-0.35,0.35)`) + thick perpendicular crossguard bar + short hilt (`(-0.70,0.70)`).
     - **`ranged` (Manami — Minimal Bow & Arrow):** Thick curved D-arc (`lineWidth = Math.max(1.8, 0.24 * s)`, **no string line**) + bold diagonal arrow shaft (`(-0.72,0.72) → (0.68,-0.68)`) + solid chevron arrowhead triangle.
     - **`support` (Simone — Medical Plus Cross):** Equal-arm cross (`+`), arm half-length `0.78*s`, bar thickness `0.44*s`.
     - **`sentinel` (Enemy Heavy — Fortress Bastion):** Wide battlemented hexagon/tower block (`3` top crenellations, broad base).
     - **`hound` (Enemy Rusher — Twin Claws / Chevrons `>>`):** Two crisp nested forward chevrons (`lineWidth = Math.max(1.8, 0.24 * s)`).
     - **`mortar` (Enemy Artillery — Target Reticle / Shell):** Thick outer ring (`r = 0.72*s`, `lineWidth = Math.max(1.8, 0.22 * s)`) + solid center dot (`r = 0.26*s`).
   - **Ink Contrast:** `#081018` on normal team fill (`#58B9FF` / `#FF665F`); `#fff7d6` on darkened Broken fill (`#2a5f8a` / `#7f3330`).
3. **Hotkey Identity (`1 / 2 / 3 / 4`) Without Clutter:**
   - Prefix ally unit nameplates with `[1] REN`, `[2] KURUMI`, `[3] MANAMI`, `[4] SIMONE`.
   - When `r >= 13`, draw a `5.5 px` circular badge pip (`#081018` fill, `1px` team stroke, `8px` bold white `1/2/3/4`) at the NW (`-135°`) rim (automatically flipped to SW `+135°` if the white facing pointer is within `40°` of NW).
   - Keep `unitGlyph(u)` returning `1/2/3/4` and `S/M/H` for text-only labels (queue markers, edge tags, overflow drawer).

---

## 6. Tunable "Team Auto Mode" Toggle & Allied AI Engine

### 6.1 Core Deterministic Architecture (Shared With Future Allied NPCs)
1. **In-Core Simulation Module (`src/combat/core/ally-ai.ts`):**
   - Runs deterministically inside `CombatSimulation.step()` Phase 1 (after queued player commands, before `startEligibleEnemySkills`).
   - Zero browser/RAF dependencies — Node CLI, headless tests, and browser RAF execute bit-identical decisions and verify cleanly through `verifyReplay`.
2. **State & Config Fields:**
   - `SimulationOptions`: `{ disableSkills?: boolean; teamAutoMode?: boolean }`
   - `CombatState` & `Observation`: `teamAutoMode: boolean` (default `false`)
   - `SpawnConfig` (`scenario.json`): optional `tactic?: string` (defaults to `units[unit].defaultTactic`) and `aiControlled?: boolean` (default `false`; when `true`, marks a future allied NPC whose AI always runs regardless of `teamAutoMode` and rejects player commands with `NOT_CONTROLLABLE`).
   - `UnitState` & `UnitObservation`:
     - `tacticId: string`
     - `aiControlled: boolean`
     - `manualOverrideUntilTick: number` (default `0`)
3. **Replayable Commands & DSL:**
   - Add two non-queuable `CombatCommand` variants:
     - `{ kind: 'set_team_auto'; enabled: boolean }`
     - `{ kind: 'set_tactic'; actorId: string; tacticId: string }`
   - DSL verbs:
     - `team_auto on` / `team_auto off` (alias `auto on` / `auto off`)
     - `<actor> tactic <tacticId>`
   - Emits `team_auto_changed` (`reason: 'on' | 'off'`) and `tactic_changed` (`actorId`, `reason: tacticId`).

### 6.2 Tunable Tactic Schema (`tuning.tactics` in `content/combat/tuning.json`)

```ts
export type TacticTargetPriority =
  | 'nearest'
  | 'lowest_hp'
  | 'broken_then_nearest'
  | 'backline_first'
  | 'threat_to_allies';

export type TacticPositionMode =
  | 'advance_front'
  | 'flank_sides'
  | 'ranged_line'
  | 'follow_frontline'
  | 'hold_ground';

export interface TacticProfile {
  displayName: string;
  description: string;
  decisionIntervalTicks: number;     // 5..40 (default 10 = 1.0 sim s)
  positionMode: TacticPositionMode;
  preferredGapMm: number;            // 0..12000
  targetPriority: TacticTargetPriority;
  useQ: boolean;
  useE: boolean;
  qMinEnergy: number;                // 0..100
  eMinEnergy: number;                // 0..100
  healHpThresholdBps: number;        // 0..10000
  interruptOnlyOnCast: boolean;
  dodgeTelegraphs: boolean;          // false on defaults ("nothing too smart")
}
```

Add `defaultTactic: string` to every ally `units.*` and define **7 built-in customizable presets** in `tuning.tactics`:
| Tactic ID | Default For | `positionMode` | `preferredGapMm` | `targetPriority` | Skill Rules |
|---|---|---|---:|---|---|
| `vanguard_shield` | `kurumi` | `advance_front` | `600` | `threat_to_allies` | Q: raise/re-angle Aegis toward primary enemy when gap `≤ 5000 mm` & angle off `> 45°`; E: cast if enemy in lunge range is casting OR `aegisCharges >= 2` |
| `flank_striker` | `ren` | `flank_sides` | `500` | `broken_then_nearest` | Q: cast in lunge range; E: dash toward primary when gap `1500..3400 mm` |
| `ranged_fire` | `manami` | `ranged_line` | `6800` | `backline_first` | Q: cast on clear/covered line; E: cast Barrage on primary enemy when `energy >= 40` |
| `triage_support` | `simone` | `follow_frontline` | `5800` | `nearest` | Q: heal lowest-HP% ally below `7500 bps`; E: Vulnerability on highest-HP or Broken enemy |
| `aggressive` | *(custom)* | `advance_front` | `600` | `lowest_hp` | Casts Q and E whenever ready & affordable (`interruptOnlyOnCast: false`) |
| `defensive_hold` | *(custom)* | `hold_ground` | `0` | `nearest` | Never moves; casts Q/E defensively when targets enter range |
| `hold_fire` | *(custom)* | `hold_ground` | `0` | `nearest` | Never moves; `useQ: false`, `useE: false` (autos & auto-heal only) |

### 6.3 AI Evaluation Loop & Manual Override Rules
For each living, unbroken ally in canonical order:
1. **Eligibility:** Runs only if `u.aiControlled || state.teamAutoMode`.
2. **Manual Override Protection:** Skip unit if ANY of the following holds:
   - `tick < u.manualOverrideUntilTick` (set to `tick + 50` whenever a player issues any manual command to `u` while `teamAutoMode === true`),
   - `u.queue.length > 0`,
   - `u.actions.foreground !== null`,
   - `u.movement.kind === 'move' || u.movement.kind === 'flank'`.
3. **Cadence:** Evaluate only when `tick % tactic.decisionIntervalTicks === 0`.
4. **Target Selection:** Rank living enemies by `tactic.targetPriority` (deterministic tie-break: shortest surface gap, canonical unit order).
5. **Skill Selection (unless `options.disableSkills`):** Check Q and E per role/tactic rules using `validateCast` / `traceProjectileStatic`. Stop after issuing at most 1 skill per tick.
6. **Reasonable Forward Positioning ("Nothing Too Smart"):**
   - `hold_ground`: stay in `hold`.
   - `advance_front`: if gap `> preferredGapMm + 250` or no LOS, issue `focus` on primary enemy; else `hold`.
   - `flank_sides`: if gap `> preferredGapMm + 400`, move toward a simple lateral offset (`±1200 mm` Z from enemy toward open lane) or `focus` when close.
   - `ranged_line`: advance toward `min(enemy.x - preferredGapMm, 8500)` until primary is within `auto.range - 500` with unobstructed direct LOS, then `hold`.
   - `follow_frontline`: move to stay `~2500 mm` behind the furthest-forward living melee ally (clamped inside arena & static-legal), then `hold`.
   - `dodgeTelegraphs: false`: Team Auto Mode intentionally does not dodge Sentinel Slam/Cleave or Mortar Bombs.

### 6.4 Browser HUD Integration (`index.html` & `combat-controller.ts`)
- Add **`TEAM AUTO: OFF / ON`** toggle button (`id="btn-team-auto"`, `data-testid="team-auto-toggle"`, `aria-pressed`, hotkey **`T`**) to `#hud-top` right beside `AUTOPAUSE`.
- Add a compact **Tactic selector** (`<select>`, `data-testid="tactic-select-<unit>"`) inside each ally's squad card / unit inspector so players can live-swap tactics mid-battle.
- Add `TEAM AUTO` indicator badge on ally unit plates when active (and `MANUAL X.Xs` countdown when overridden).

---

## 7. Verification, Unit Tests (`V5-*`), Browser & DSL Certification Gates

### 7.1 Unit Test Suite (`tests/combat-v5.test.ts`, extending existing suite)
- `V5-01`: Schema v5 validation, weights, knockback/pushback, Aegis fields, tactics, rejection of v3/v4 replays, v3/v4 artifact immutability.
- `V5-02`: Hold-by-default movement, `move` cancels `focus` & holds, idle auto-facing.
- `V5-03`: Weight-scaled knockback, Broken `1.5×`, DR ladder (`100/50/25/0%`), micro autos don't self-kite.
- `V5-04`: Wall-slam damage/Break on obstacles & boundary, destructible cover damage, unit-stop exclusion.
- `V5-05`: Cast pushback cast-only, weight scaling, DR, `+35%` cap, timeline updates, casting Sentinel footprint shift on knockback.
- `V5-06`: Anti-kiting stationary ranged basic fire + Relentless Advance (`+35%` speed, `50%` KB resist after `20t` chase).
- `V5-07`: Kurumi Aegis Bulwark (360° initial taunt, 120° frontal pulses, 55% move speed, 50% dmg/Break, 0% KB, flank/rear bypass, reorient, projectile shield intercept & rear ally occlusion, block → `-25t` E CD + Aegis Charges → empowered E bash).
- `V5-08`: Team Auto Mode & Tactics (deterministic replay, role positioning & skills, 50t manual override grace, `aiControlled: true` NPC behavior + `NOT_CONTROLLABLE`).

### 7.2 Browser E2E Gates (`tests/tactical.spec.ts`)
1. Visual regression & layout verification at `1280×720` and `1440×900` (role icons, `[1]–[4]` prefixes, Aegis shield arc, `TEAM AUTO` button + tactic selectors).
2. Right-click enemy chases (`focus` edge visible); right-click ground immediately cancels chase and holds after arrival.
3. Node-vs-browser canonical replay parity across speeds (`0.25×..4×`), including a `team_auto` replay and a mid-flight reload.

### 7.3 First Breach v5 DSL & Baseline Certification (`artifacts/combat-v5/`)
- **Baselines (`idle`, `rush`, `spam`, `no-skills`):** All 4 Defeat.
- **`team-auto` Baseline:** Deterministic, verified replay, all 4 pilots advance into role positions, cast skills, and Kurumi blocks attacks with Aegis.
- **Tactical Routes (`tactical-a`..`tactical-d` + `tactical-e-auto-assist`):** Clean Victories with zero rejected/failed orders, proving hold-after-move dodge, Aegis shield intercept + pulse + charged Counter-Bash, wall-slam, cast pushback, and Team Auto + manual assist victory.
