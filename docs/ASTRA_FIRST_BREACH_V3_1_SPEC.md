# First Breach v3.1 — timing, decisions and terrain

Issue #314 · Astra design handoff to AGY Helium · Step 1, before implementation  
Base `feat/astra-tactical-v2-dsl` at `bbbce108df93be2cad24d0e0c094fd7f9fee46eb`.

**Decision.** Give the player time to read the next hit, make its consequences visible before committing, and make Manami's line to Mortar a choice. Keep the continuous 24 × 16 m arena, autonomous movement and basic actions, persistent taunt, four pilots and all eight skills. Keep the 450-tick objective, deterministic engine, replay format and DSL. No damage changes. No additional encounters, story, 3D, deployment or master merge.

This delta governs the browser exceptions to [v3 §§25, 27, 28 and 33](ASTRA_TACTICAL_V3_AND_DSL_SPEC.md). Other v3 requirements stand. §1 is measured on the base, §5 is a validated content prototype, §§2–4 and §6 are implementation and acceptance contracts. Browser parity, visual review and owner sign-off remain open.

## 1. Baseline problem reproduction

### 1.1 Controls and workload

Node v24.14.1, existing `dist/combat-cli.mjs`, base content and [original results](ASTRA_SCENARIO_01_V3_NOTES.md). Run `node dist/combat-cli.mjs baseline script --script artifacts/combat-v3/tactical-a.dsl --scenario <scenario> --tuning <tuning> --replay-out <file> --json` and repeat for B. Compare fresh runs, changing only `obstacles` to `[]`. Use deep equality on replay `expectedEvents`, `expectedState.units` and `expectedState.metrics`. Embedded scenarios and obstacle arrays necessarily differ. Both scripts passed their original assertions on both maps. All four replays verified.

| Base orders, either map | Win tick | Alive | Team HP / 2,080 | Auto / skill HP dealt | Orders / issue ticks | Events | Sim s / unpaused real s at 0.25× |
|---|---:|---:|---:|---:|---:|---:|---:|
| A, Hound first | 166 | 4 | 1,763 | 518 / 2,112 | 24 / 15 | 562 | 16.6 / 66.4 |
| B, Mortar first | 179 | 4 | 1,687 | 500 / 2,130 | 28 / 19 | 632 | 17.9 / 71.6 |

All three comparisons were identical for each pair. Neither solution needed the four terrain pieces. At the default browser rate B asks for 19 order boundaries in 17.9 seconds. Base idle, rush, spam and spam with skills disabled all lost, respectively at ticks 171, 146, 211, 163 with 2,349, 2,348, 877, 2,329 enemy HP. All verified.

### 1.2 Schedule sensitivity

In a scratch copy of the CLI bundle expose its baseline functions in place of the entry call. In `runBaselineSpam` change only the decision guard to `obs.tick % interval === offset`, with `0 <= offset < interval`. Start every engine at zero and step normally before the first decision. Preserve actor order, targeting, affordability, retries and skill priority. Verify each replay. The two sweeps share (5,0), giving 19 distinct schedules. Reproduced all 15 defeats at offset zero.

| Interval | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| End tick | 196 | 261 | 200 | 200 | 211 | 200 | 301 | 188 | 196 | 196 | 211 | 236 | 243 | 279 | 373 |
| Enemy HP | 936 | 617 | 818 | 838 | 877 | 838 | 460 | 978 | 1,006 | 943 | 1,101 | 740 | 650 | 595 | 107 |

| Interval 5 offset | Result / tick | Alive | Ally / enemy HP | Accepted | Rear / interrupts | First Kurumi E issue → hit |
|---|---|---:|---:|---:|---:|---|
| 0 | Defeat 211 | 0 | 0 / 877 | 33 | 0 / 0 | 10 → 13 |
| 1 | Defeat 200 | 0 | 0 / 1,034 | 30 | 0 / 0 | 11 → 14 |
| 2 | Defeat 196 | 0 | 0 / 1,045 | 30 | 0 / 0 | 12 → 15 |
| 3 | Victory 378 | 2 | 324 / 0 | 41 | 0 / 2 | 13 → 16 |
| 4 | Victory 379 | 2 | 614 / 0 | 41 | 0 / 3 | 14 → 17 |

Cleave starts **during** step 15→16, stamped 15. Even a hit resolving at 15 precedes commitment. At offsets 0–2, Cleave hits Ren and Kurumi for 145 each at 30. At 3/4 the bot issues E before seeing the cast, catches it at 16/17 and saves both hits. Kurumi and Manami survive both wins. Later interrupts include Mortar at 321/322. Timing also changes healing and target selection. Intervals 13 and 14 at offset zero catch the same Cleave and lose. This is an accidental advantage, insufficient alone to explain victory.

### 1.3 Inspection and timing fixtures

- `combat-controller.ts` starts paused. Its loop clamps frame delta to 250 ms, subtracts 100 ms per step, caps at five and discards the return of `advanceWithAutopause(1, null)`. Only terminal state stops the loop after stepping. No speed selector or browser trigger settings exist. The HUD uses `LIVE 10Hz` and ambiguous seconds.
- In both openings Dash, Bomb and Cleave start at 5/10/15. A's Bomb marks Ren's (8279,6454) mm at 10 and hits Kurumi for 160 at 28. At 18 the monitor shows 8t of cast, the canvas infers 9t from null `nextPulseTick` plus a one-tick fallback, and the actual hit is **10t** away. Cast ends at 26. Cleave would end cast at 28 and hit at 30. Kurumi E at 18 interrupts at 21.
- `combat-view.ts` paints aim at layer 5 before footprints, bodies, edges, plates and numbers. Its ten-pass plate separation only considers plates and disks. Telegraph text uses fixed centers, the tooltip clamps to the entire canvas, and numbers cycle three vertical offsets. HUD rectangles, taunt labels and these text groups share no reservations. `index.html` and `src/styles.css` use fixed overlays, a scrolling 282 px monitor and ellipsis on skill/action text. These risks come from code inspection. Browser measurements remain pending.
- `types.ts` and `simulation.ts` already return trajectory class, position, absolute pulse ticks and per-unit predictions. The tooltip reduces them to totals and omits Break, cover and windows. Missing structured evidence includes obstacle identity, demolition, per-victim timing, expiry comparison and interrupt feasibility. `observe()` exposes statuses, action instances, targeting and `threatenedBy`, but only the last ten ticks of events.
- Preserve a **base-content** test using original B up to and including Manami E at 124. Preview then issue Ren Q at 124, or wait two ticks and issue at 126. Both rear hits match prediction. Sentinel is Broken [105,130) and Vulnerable [109,144). At 128 the hit deals 371 HP / 0 BR. At 130 it deals 247 HP / 32 BR. The revised B has a different Break window.

## 2. Pacing, playback speed, time units and opening stagger

### 2.1 Browser clock

Boot paused at **0.25×**. Always show four mutually exclusive buttons with pressed state and accessible names. `[` steps slower and `]` faster, clamped without wrapping. Ignore repeat, modifiers and editable fields. Preserve all §28 controls. Speed changes never toggle pause, submit orders or leave aim. Reset, restart and successful replay load retain this tab's preferences and pause. Fresh page loads use defaults.

| Speed | Real ms per tick | Real s for 10t | Real s for 450t |
|---|---:|---:|---:|
| 0.25× | 400 | 4.0 | 180 |
| 0.5× | 200 | 2.0 | 90 |
| 1× | 100 | 1.0 | 45 |
| 2× | 50 | 0.5 | 22.5 |

Use a monotonic clock. Replace only browser scheduling in §28.2. Keep `tickHz=10`, integer 100 ms simulation steps, DSL ticks, explicit advancement, CLI and replay speed unchanged.

```text
stepIntervalMs = 100 / speed
dtMs = max(0, nowMs - lastFrameMs)
lastFrameMs = nowMs
if running and visible and not paused:
    accumulatorMs += dtMs
    repeat at most 5 times while accumulatorMs >= stepIntervalMs:
        accumulatorMs -= stepIntervalMs
        result = dsl.advanceWithAutopause(1, null)
        evaluate terminal and §3 at this completed boundary
        if stopped: clear accumulator and break
    refresh observation, aim and HUD before painting
```

Retain all excess visible time after five steps. Limit camera delta separately. On actual pause/resume transitions, visibility loss, reset, load or terminal clear credit and rebase the timestamp. Hidden tabs stay paused until resumed. On a speed change between frames, credit visible running time up to that instant at the old rate, multiply accrued ms by `newInterval / oldInterval` and rebase. Consume on the next frame. Never step inside the speed setter. Orders enter the current completed boundary.

Combat effects, including floats, flashes, tracers, UI hit pulses and progress, use simulation age in ticks and freeze on pause. Optional smoothing uses the same fractional clock, capped below the next boundary. Never interpolate authoritative counts or geometry. Camera, input feedback, focus transitions and error-toast dismissal use real time. **Parity** means canonical replay bytes, including commands, complete events and final state, are identical for the same content, options, ordered boundary inputs and end tick at every speed.

### 2.2 Time language and impact model

Use one formatter and one pure action timeline helper. `T=28` is an absolute boundary, `10t` a duration, `1.0 sim s` simulation time, `4.0 real s @0.25×` unpaused equivalent at the selected rate. Compute durations as `d = max(0, absoluteTick - T)`, `sim = d / 10`, `real = d / (10 * speed)`. Show one decimal for sim, one or two for real so 1t at 2× reads 0.05. Never use bare seconds or label elapsed sim time as wall time.

| Surface | Required display |
|---|---|
| Top HUD | Phase, speed, elapsed T and sim s, remaining ticks, sim s and equivalent real s. Persistent legend `10t = 1.0 sim s = 4.0 real s @0.25×` updated on speed change. |
| Action Monitor | Literal skill, phase bar and phase left in t, next impact in t / sim s / real s, count left and absolute remaining ticks. Selected detail includes total time through recovery. |
| Unit plates and cards | Compact `CAST 8t`, `HIT 10t`, `CD 12t`, `BRK 6t`, `VULN 20t`. Exact sim and real equivalents in expanded detail via selection or focus. |
| Canvas telegraphs | Skill, `HIT 10t · 4.0 real s · 1 left`. Show cast separately if included. Use the persistent legend for compact conversions. |
| Aim | Cast end T, first impact T with t / sim s / real s, later T list, count and recovery end T. Status and enemy deadlines use T and remaining t. |
| Outcome | End T and sim s. Only call a value elapsed real time if measured separately. |

For finite skills let `C = startedTick + castTicks`. During cast and channel map tuning `pulseTicks` to `C + p`, drop the first `pulsesCompleted` entries and retain only ticks > T. Use embedded engine tuning. In preview use its already absolute `castEndTick` and `pulseTicks`. Never add cast time twice. Highlight the first unresolved pulse, count it in the remaining total, advance immediately on resolution even on a miss. Phase progress uses `elapsedTicks / totalTicks` and phase remaining only. Remove danger immediately on cancellation, interruption, death, recovery or exhaustion of pulses. Show muted recovery separately. No negative, stale or fabricated hit timer.

Dashes have no scheduled pulses. Show `SWEEP` from C+1 through C+channelTicks inclusive, next remaining contact check and checks left, never promise a hit. Respect stopped displacement, hit deduplication and current threat geometry. Use predicted per-target contact ticks in aim. Taunt shows `CHANNEL ∞` and held names independently of the foreground.

### 2.3 Opening beats

Set readiness per §5. At quarter speed, starts 5, 15, 25, 40 correspond to 2, 6, 10, 16 unpaused real seconds. Readiness is eligibility, never force a cast without a valid target. The two main scripts reproduce the first three starts. B also sees Bite at 40. A kills Hound at 33.

| Skill | Ready / observed start when eligible | First visible boundary | Cast end | Uninterrupted effect |
|---|---:|---:|---:|---|
| Hound Dash | 5 | 6 | 13 | Checks 14–18, Ren hit 14 in A/B |
| Sentinel Cleave | 15 | 16 | 28 | 30, prevented by E at 21 |
| Mortar Bomb | 25 | 26 | 41 | 43 |
| Hound Bite | 40 | 41 | 46 | 47 in B |
| Sentinel Slam | 45 | 46 | 62 | 63 |
| Mortar Triple | 55 | 56 | 73 | 74, 78, 82 in A |

This separates the dodge, interrupt and ground-mark decisions. At T=26 Bomb reads CAST 15t and HIT 17t. At T=56 Triple reads CAST 17t, HIT 18t, 3 left. At 74 and 78 show HIT 4t with 2 and 1 left. At 82 only recovery remains.

## 3. Configurable browser autopause

### 3.1 Rules

Give each row a labeled independent switch, reachable from an always-visible Autopause button showing the enabled count. Expose the skill list and HP threshold in the panel. No implicit speed change, pause or resume on editing. Defaults aim to teach large threats and protect the squad without stopping every offensive window.

| Key | Default | Trigger | Immediate cue |
|---|---|---|---|
| `dangerousCasts` | ON | New enemy `hound_dash`, `sentinel_cleave`, `sentinel_slam`, `mortar_bomb` or `mortar_triple` still threatening an unresolved sweep or pulse in cast/channel | Dash → step off lane. Cleave/Slam → check Kurumi E or leave area. Bomb/Triple → move out of marked ground. |
| `enemyBreak` | OFF | Enemy enters Broken | Strike before expiry, show remaining window. |
| `alliedBreak` | ON | Ally enters Broken | Cover that pilot, check taunt and heal. |
| `criticalHp` | ON | A living ally crosses from above 35% to `100 * hp <= 35 * maxHp` | Show HP/max and threshold, suggest Simone Q or withdrawal. |

Bite remains visible and interruptible. Exclude it, basics and allied casts from dangerous-cast stops. Require an active commitment even when nobody is currently inside.

Evaluate **only real-time gameplay** after each individual step. Use the returned step events and adjacent completed states. For danger use enemy `skill_start` matched to the still-active foreground by actor and `actionId === instanceId`. For Break use `break_start.targetId` (the victim), keyed by event ID, requiring a living Broken victim at the boundary. For HP use final living HP at consecutive boundaries, no pause for death or an intra-step dip fully healed by its end. Re-arm on a new action instance, a new Break after recovery, or strictly above 35%, respectively. Consume edges even when disabled. Never rescan recent history on resume, toggle or redraw.

Terminal wins priority and suppresses a new banner. Otherwise, union enabled edges with DSL `reason === 'autopause'` and its trigger IDs. Stop exactly once at `endTick`, clear accumulated time, exit the frame loop, sync all panels and render the paused boundary. Sort by allied Break, critical HP, dangerous cast, enemy Break, DSL, then canonical unit order and ascending event/trigger ID. Record and consume **all** simultaneous causes. A cast stamped n is visible at n+1. Keep both timestamps. A new instance of the same skill can pause again.

Show a high-contrast persistent `AUTO-PAUSED` status region beside the pause control with primary actor, skill or status/threshold, time to hit or expiry when applicable, one specific cue and `Space / Tab / Resume`. Example at T=16, `Sentinel · Frontal Cleave Attack · HIT 14t · Check Kurumi E or leave cone`. Show +N and expandable secondary causes, including DSL IDs. Keep banner visible while inspecting or aiming. Manual pause has no stale reason. Space, Tab in combat focus, Resume button or API resume dismisses the banner without issuing an order or re-triggering old events. Retain the last record until the next trigger or reset/load. Ignore auto-repeat and prevent double toggling from native button activation.

### 3.2 Additive browser API

Keep every §25 member and signature on `window.__ROBOT_RPG__`, including `version: '3.0.0'` and `ruleset: 'tactical-v3'`. Add the following synchronous methods and types. All returned objects are defensive copies.

```ts
type PlaybackSpeed = 0.25 | 0.5 | 1 | 2
interface BrowserAutopause {
  dangerousCasts: boolean
  enemyBreak: boolean
  alliedBreak: boolean
  criticalHp: boolean
}
interface PauseCause {
  rule: keyof BrowserAutopause | 'dsl'
  actorId: string | null
  skillId: string | null
  actionId: number | null
  eventId: number | null
  eventTick: number
  triggerId: number | null
  thresholdPct: 35 | null
  cue: string
}
interface BrowserPauseEvent {
  tick: number
  causes: PauseCause[]
}
interface RobotRpgApi {
  getPlaybackSpeed(): PlaybackSpeed
  setPlaybackSpeed(speed: PlaybackSpeed): void
  getAutopauseConfig(): BrowserAutopause
  setAutopauseConfig(patch: Partial<BrowserAutopause>): void
  getLastAutopauseEvent(): BrowserPauseEvent | null
}
```

`tick` is the stopped boundary. Use caster for danger, affected unit for HP/Break, null actor for DSL. Copy source event ID/tick for cast and Break. HP and DSL use boundary tick and null event ID. Only danger has skill/action IDs, only critical HP has a threshold, only DSL has a trigger ID (one cause per ID). Other inapplicable values are null. `cue` matches visible advice. First cause is primary. The last-event getter initially returns null. Invalid speed throws RangeError. Invalid patch (non-object, null, array, unknown key or nonboolean value) throws TypeError atomically. Merge valid keys only and immediately update UI.

Keep browser rules outside DSL triggers, observation, session, replay and core state. `advance(n)` and DSL advancement via `exec` remain synchronous and honor existing DSL stop semantics, without browser rules cutting a script short. Explicit advancement leaves the browser paused. Pure commands do not advance. Rebase edge detection after explicit advancement without generating browser events. Honor an explicit DSL autopause result, recording its IDs once at its own endTick. Preserve multi-statement DSL execution. If several advances trigger, keep the last trigger and show its banner only if still at that boundary. On reset (including DSL reset) or verified load clear history, targeting, pending effects and consumed IDs, seed previous state from the resulting observation and pause. Failed load and verification cannot mutate live state. Do not retro-trigger an active cast or low HP on load.

## 4. Three-mode readability, aiming and overlap prevention

### 4.1 Hierarchy

Mode priority is aiming whenever a targeted skill is armed, otherwise paused if stopped, otherwise live. Aiming inherits the underlying clock state. Preserve §27 colors, patterns, true radii, top-down camera and §28 selection, queue, immediate self-casts and explicit click confirmation. Never move bodies to arrange UI.

- **Live.** Make heading obvious with a 120° forward sector and solid pointer above effects. Show pilot number/enemy letter, compact name, numeric HP, HP and Break bars, Broken/Vulnerable, active gold dashed taunt ring, danger shapes with high-contrast boundaries, threatened halos and next impact. Emphasize skill hits, Break, Interrupt and death. Keep selected/inspected connections, committed skill and forced aggro clear. Hide other routine edges and paths. Preserve basic slashes, tracers and heal beams, with smaller muted routine numbers subject to §4.4. Keep full details in monitor/cards.
- **Paused.** Freeze effects. Show all §27.6 edges, active movement paths, destinations, focus/flank targets, numbered queue including cast targets in FIFO order. Distinguish active solid paths from dotted queued intents. Never imply a future path is guaranteed. Provide exact HP/EN/BR current/max, cooldown ticks, affordability, readiness, status remaining and until T, phase bar and remaining time, next impact and recovery for every unit via plates, cards and inspector. Show taunt membership even during Kurumi E. Display forced target before ordinary aggro, then distinguish the committed unit, locked direction or stationary ground point from current victims. Use `threatenedBy` for exposure. Label original mark separately via action or matching start event. Do not move a locked point with the marked pilot.
- **Aiming.** Keep actor, hovered legal or invalid target, predicted victims, intersected terrain and committed enemy danger at full contrast. Dim unrelated bodies, plates and paths to 30% opacity, hide unrelated edges and routine numbers. Retain HP, facing and deadlines needed to decide. Show correct range geometry, line, endpoint, footprint, valid/invalid pattern and §4.3 tooltip on top. Recompute on every step, hover, camera or selection change, including paused movement of the camera. Use identical team-aware hit testing for hover and confirmation. Clear stale hover on exit. Right-click/Esc cancels without order. Shift queue validates submission separately and labels any immediate prediction `IF CAST NOW`.

For shared endpoints group by unordered IDs. Compute one screen normal from the lower canonical index to the higher, including reversed arrows. Sort by skill, forced aggro, taunt, focus, heal, aggro, auto, then source index, destination index and action ID. Offset by `5 * (i - (count - 1)/2)` CSS px. Paint highest priority last. Use arrowheads at victims, labeled offset loops for coincident centers, full opacity for selected/inspected edges, skill and forced aggro, 45% for other paused edges. Expose both directions and names on inspection.

### 4.2 Authoritative preview additions

In `src/combat/core/types.ts` extend the existing interface with these optional fields. Populate in `simulation.ts` from the same validated target, exact integer geometry and cloned per-effect calculations as the existing preview. Do not change any existing result fields, command errors or resolution order.

```ts
interface PreviewResult {
  terrain?: {
    trajectoryKind: Trajectory
    blockedBy: string | null
    coveredBy: string[]
    arcOverWalls: string[]
    coverDamageBps: number
    obstacles: { id: string, hpBefore: number, hpAfter: number,
                 destroyedTick: number | null }[]
  }
  impacts?: {
    targetId: string
    effectTicks: number[]
    firstImpactTick: number
    breakTick: number | null
    lethalTick: number | null
    windows: { id: StatusId, untilTick: number,
               activeAtFirstImpact: boolean, activeEffectTicks: number[] }[]
  }[]
  interrupt?: {
    actionId: number | null
    skillId: string | null
    hitTick: number
    channelEndTick: number | null
    nextEnemyImpactTick: number | null
    preventedTicks: number[]
    verdict: 'none' | 'tooLate' | 'interrupt' | 'break' | 'kill'
  }
}
```

- Return `terrain` whenever cast geometry can be evaluated, including invalid casts with a valid geometric diagnostic. Preserve the original primary error. Use scenario order, intact obstacles only, no duplicates. `blockedBy` is the first blocking ID in that order under the exact trajectory test, else null. `coveredBy` lists low-cover XZ crossings for a covered direct line only. A 3D collision wins over cover. `arcOverWalls` lists high walls crossed in XZ by a clear arc where a direct trace to the same endpoint is blocked by that wall. Test actual arc clearance and landing separately from blast ground LOS. Use unit height for unit endpoints and directGroundHeight for ground. `coverDamageBps` is the configured retained fraction (7000). `obstacles` lists destructibles taking predicted damage, from cloned pulse geometry, including surviving HP and first destruction T. Other lists default empty.
- For valid finite casts return `impacts` in canonical unit order, one row per predicted affected unit with at least one eligible effect, including heal and vulnerability. Use ascending absolute effect ticks through death, first entry as first impact. Dash uses first eligible segment per victim. An empty area has scheduled pulses and no victims. At each pulse expire statuses first, reset expired Break, clamp HP/BR, record surviving transition to Broken or lethal hit, never both on the same hit. Use null for absent transitions. Include each currently active Broken/Vulnerable window in observation order. Membership requires `startTick <= hitTick < untilTick`. Include all qualifying ticks and compare the **victim's** first effect. Include new predicted Break via `breakTick`, without treating it as a prior buff. Area victims use pre-pulse obstacles, destruction affects subsequent pulses. No impacts or interrupt projections on invalid, queue-only or non-cast results.
- Return `interrupt` only for valid Kurumi E. Hit is T+3 here. Examine only the target's committed foreground cast/channel. If absent or recovering, verdict `none`, nullable fields null and no prevented ticks. Otherwise report IDs, last interruptible tick `C + channelTicks` inclusive, and first outstanding enemy tick per §2 or null. Candidate prevented ticks are unresolved impacts at or after E's hit through channel end. Use remaining contact checks for dash, with a sweep label. Allied effects resolve before enemy effects on a tie. Dash displacement already committed that step cannot be undone. Set `preventedTicks` to those candidate ticks, empty if none. If no remaining preventable effect, verdict `tooLate` even if the tail can be interrupted. Otherwise classify lethal damage first, then Break, then actual interrupt. Never credit a Break or kill as `skill_interrupt`. Distinguish partial prevention of later pulses from stopping the next one.
- All predictions assume current geometry, current statuses and this skill alone. Use shared pure helpers, copied arrays, safe ID-keyed maps and no live stepping, commands, event or sequence allocation. Repeated previews, mutating returned data and invalid inputs must leave observation and canonical replay bytes unchanged. Preserve existing DSL formatting and old callers. If optional data is absent, omit unsupported conclusions.

### 4.3 Decision text and fixtures

Show exact rejection code first on failure. When geometrically available show `CLEAR`, `COVERED -30% DMG` with names, `BLOCKED by <id>` or `ARC OVER WALL` with IDs. Label covered non-damaging support lines without a damage penalty. For trajectory none show movement/sweep geometry. Include gap / range, affected names, low-cover HP before → after and destruction T. Read damage/healing and BR per target from existing predictions, including zero. Show `WILL BREAK T=…` only on a predicted surviving Break. Show `REAR`, `FLANK` or `FRONT` when classified. Ren Q base HP/BR is 165/32 (2.75× front HP), 105/20 (1.75×), 60/12 (1×), respectively. Read tuning, apply no positional bonus to other kits. Explain active ×1.5 windows alongside final capped numbers. Show Simone E's duration and multiplier, healing capped to missing HP. Label estimates `current positions · other actions excluded`.

- For each active window show expiry T versus first effect T and `HITS DURING BROKEN` or `HITS DURING VULN`, otherwise `BROKEN EXPIRES BEFORE IMPACT` or equivalent VULN text. At equality add `same tick · expires first`. Identify which later pulses still benefit. Require §1.3's 371 vs 247 fixture. Revised B's Sentinel Break ends at 121, so its T=124 Q correctly predicts 247 at 128.
- Kurumi E at A18 reads `INTERRUPTS Frontal Cleave Attack · E hits in 3t · enemy impact in 12t`. Without a committed action show `NO INTERRUPTIBLE CAST`. If too late for the next pulse, lead with `TOO LATE` and name any later pulses stopped. Show `BREAK CANCELS` or `LETHAL` where appropriate. Show both deadlines and how many impacts are prevented.
- Replay A without E at 18, keep Manami's cast. In separate runs issue E at 27, 28, 29. Hit 30 prevents Cleave on the tie. Hit 31 logs an interrupt after Kurumi took 145 at 30. Hit 32 reaches recovery. Both latter previews warn TOO LATE for damage. Test these independently of event-count certification.

### 4.4 Layout and collision contract

Paint ground, obstacles, paths, committed fills and boundaries, taunt, edges, bodies and facing, effects, plates, telegraph labels, reserved combat text, then **aim geometry and tooltip last on canvas**. Protect text and facing under translucent aim fills, clip line strokes around reserved text. HUD occupies separate safe regions. Keep the §27 camera fit with 5% padding using measured panel bounds on boot, refit, resize and restart.

1. Work in CSS px before device-pixel scaling. Measure wrapped glyphs, strokes, bars and padding with the actual font. Exclude visible DOM rectangles (including banner, toast, hints and settings), viewport margin 8 px, body disks plus 8 px for facing, cursor hotspot and telegraph center/endpoint markers. Keep danger outlines legible. Hide decorative anchor text first.
2. Reserve in order of aim tooltip, enemy deadlines by next impact then action ID, allied telegraphs, selected/hovered/threatened plates, remaining plates in unit order, taunt/terrain labels, Break/Interrupt/skill text, then routine floats by event ID. Use one occupancy list, 4 px minimum box gap. Paint order is independent of reservation priority.
3. Starting 8 px beyond the anchor bounds try N, NE, E, SE, S, SW, W, NW at additional radii 0, 12, 24, 36, 48, 60, 72 px. First legal placement wins. Then search the safe area on an 8 px grid ordered by squared distance, y, x. Add a leader to displaced labels. Use deterministic compact plates and a reserved side list with linked IDs if necessary. Preserve aim verdict, enemy deadlines, HP/BR and decisive alerts. Suppress routine floats within 12 px of a telegraph or aim label or with no legal space. Keep recorded values accessible in a recent-hit list. Never let routine text evict higher priorities.
4. At **1440×900 and 1280×720** at 100% zoom require four visible cards, eight full Q/E names, cost/readiness, visible Flank button naming the inspected living enemy, speed group, Autopause access and pause control. Flank mirrors F including Shift queue and disables without a living target, clearing stale inspection. Wrap long names, reserve numeric columns, collapse the help legend before shrinking play space. No ellipsis on essential data, clipped buttons, obscured hit targets, horizontal scroll or document scroll. Only secondary inspector/history detail may scroll. Keep all active enemy deadlines visible. Check settings open, banner plus aim and dense melee. Support keyboard focus and accessible labels. Preserve existing data-testid values. Add playback-speed-0.25, playback-speed-0.5, playback-speed-1, playback-speed-2, autopause-settings, `autopause-<key>` (use the exact §3 keys), autopause-banner and flank-button test IDs.

## 5. Revised First Breach layout and proof

### 5.1 Exact content delta

Apply these RFC 6902 operations to `content/combat/scenario.json` at the base commit. Coordinates are mm. Preserve array order and IDs. Move the south route clear of the relocated wall for body clearance. Give the firing anchor a deliberate over-wall shot. No spawn, facing, objective, arena or deadline edits.

```json
[
  {"op":"replace","path":"/obstacles/1/minZ","value":9650},
  {"op":"replace","path":"/obstacles/1/maxZ","value":11950},
  {"op":"replace","path":"/obstacles/2/minZ","value":8100},
  {"op":"replace","path":"/obstacles/2/maxZ","value":9000},
  {"op":"replace","path":"/anchors/south_route/x","value":11500},
  {"op":"replace","path":"/anchors/firing_position/x","value":8000}
]
```

| ID | X interval | Z interval | Height / HP |
|---|---|---|---|
| wall_north | 9200–10500 | 1600–3900 | 2600 / indestructible |
| wall_south | 9200–10500 | 9650–11950 | 2600 / indestructible |
| cover_north | 14500–16400 | 8100–9000 | 800 / 105 |
| cover_south | 12600–14400 | 9600–10500 | 800 / 105 |

Apply to `content/combat/tuning.json`. Only Bomb (10 → 25) and Bite (15 → 40) change. Keeping Dash at 5 and Cleave at 15 preserves the existing approach and interrupt. Delaying Bite separates it from the new Bomb start. Leave Slam at 45 and Triple at 55 to reward the early artillery kill.

```json
[
  {"op":"replace","path":"/skills/mortar_bomb/initialReadyTick","value":25},
  {"op":"replace","path":"/skills/hound_bite/initialReadyTick","value":40}
]
```

### 5.2 Executable order recipes

Start from the **bbbce10** `artifacts/combat-v3/tactical-a.dsl` and `tactical-b.dsl`. Convert advances to absolute issue ticks before editing, omit old assertions and comments, preserve same-tick order and every unmentioned gameplay order. Recompute advance differences. Run CLI `baseline script` through terminal. Reinstate assertions against the new traces when authoring certification scripts. All full-map rows below had zero rejected orders and verified Node replays.

- **A, frontline then arc.** In original A replace T=101 `manami focus mortar` with `manami move @firing_position`. Keep T=118 `manami cast E 17.2 8`. Insert T=138 `manami move 8 7.5` (split the 39t advance into 20+19). Q at 157 closes the fight. Assert Hound dead at 34, Sentinel Broken at 63 and dead at 118, victory at 166.
- **M, positional mistake.** Original B gameplay unchanged. Manami focuses Mortar from T=0 and spends Q through low cover before demolishing it. Continue following the original orders even if Mortar lives. This measures the cost of sticking to the plan. An adapting player can still finish Mortar.
- **B, angle recovery.** From M replace only T=0 `manami focus mortar` with `manami move 8 7.5`. This one-change control wins with 28 commands. For certification also drop the redundant T=156 `kurumi channel Q` (aura still up), retaining her E. This 27-order B has the same finish and HP. Assert Mortar dead at 55, Sentinel Broken at 104, Hound dead at 156 and victory at 179. Remove the obsolete Broken assertion at 124.
- **D, demolition recovery.** From M keep focus. At 24 after Simone E use `manami cast E 17.8 8` instead of Q. Replace the T=39 Manami E with T=44 `manami cast Q mortar`. Keep Ren Q at 45. Omit T=67 Manami Q against Hound because Q is cooling down. Retain the T=156 reactivation here. Let pilots finish after the final command.

| Prototype | Result T | Alive | Allied / enemy HP | Accepted | Auto / skill HP | Rear Q / enemy Break / interrupts |
|---|---|---:|---:|---:|---:|---:|
| Idle | Defeat 171 | 0 | 0 / 2342 | 0 | 288 / 0 | 0 / 0 / 0 |
| Rush | Defeat 161 | 0 | 0 / 2300 | 4 | 330 / 0 | 0 / 0 / 0 |
| Spam 5,0 | Defeat 188 | 0 | 0 / 918 | 29 | 248 / 1464 | 0 / 2 / 0 |
| Spam skills disabled | Defeat 147 | 0 | 0 / 2318 | 11 | 312 / 0 | 0 / 0 / 0 |
| A | Victory 166 | 4 | 1783 / 0 | 25 | 478 / 2152 | 4 / 2 / 2 |
| M | Defeat 255 | 0 | 0 / 173 | 28 | 513 / 1944 | 4 / 2 / 3 |
| B | Victory 179 | 4 | 1677 / 0 | 27 | 524 / 2106 | 4 / 3 / 3 |
| D | Victory 262 | 4 | 1279 / 0 | 27 | 687 / 1943 | 4 / 3 / 3 |

A uses 16 issue ticks, B 19. Both activate taunt once. A kills Hound at 33, interrupts at 21/94, breaks Sentinel at 62 and Mortar at 160, lands rear Q at 38/75/112/165. B kills Mortar at 54, interrupts at 21/87/159, breaks enemies at 96/136/167, lands rear Q at 49/90/128/167. Skill shares are 2152/2630 and 2106/2630. Ren, Kurumi and Manami deal skill damage and Simone heals 101/273 HP by skill respectively. Both meet the numerical targets without increased damage.

### 5.3 Matched controls to reproduce

For every removal start a fresh simulation with §5.1 tuning and identical orders. Delete only the named obstacle, or set `obstacles=[]` for the empty control. Do not reuse a replay with different embedded content. Record both preview and resolved hit, including coordinates, tick, damage, HP after and trajectory.

**Angle and cost.** M at 24 puts Manami at (8388,8844) and Mortar at (17800,8000). A direct shot crosses the low rectangle, retaining 70%. B at (8000,7500) clears it. Before Simone's mark resolves, previews read 94 covered versus 135 clear. Vulnerability lands at 29, so resolved Q at 33 is 141 versus 202. Predictions exclude other actions. M also takes a two-pilot Bomb at 43. Do not attribute all route differences to Q alone.

| Orders | Terrain | Q hit at 33 | Mortar after 54 | Triple at 55 | Terminal / ally HP |
|---|---|---|---|---|---|
| M | Full or remove only wall_south | Covered 141 | 28 HP | Starts | Defeat 255 / 0 |
| M | Remove only cover_north or remove all | Clear 202 | Dead | No | Victory 209 / 1240 |
| One-change B | Full or remove all | Clear 202 | Dead | No | Victory 179 / 1677 |

**Demolition.** D deals 63 per Barrage pulse to marked Mortar at 33/36/39. Each pulse removes 35 cover HP, 105 → 70 → 35 → 0, with `obstacle_destroyed` at 39. With identical shooter and target positions at 44, Q now previews CLEAR 202. Ren hits for 247 at 49, so Q at 53 takes the remaining 180. Omit only D's T=24 Barrage through this checkpoint and Q at 44 previews COVERED 141, hits for 141 at 53 and leaves 218 HP. Without cover_north from the start D's Q takes 176 at 53. Earlier autos differ. This distinguishes opening the line from merely dealing splash damage.

**Wall and arc.** Take M's first six commands through Kurumi E at 18, replacing Manami's opening focus with `manami move @firing_position`. Issue no Simone mark. At 24 Manami is at (8000,10200) and Mortar at (17800,8000) on each map. Q gap is 9044 mm within 10000. Preview Q and E separately and fork for actual issue. E is `manami cast E 17.8 8`.

| Terrain | Q at 24 → 33 | E at 24 → 33/36/39 |
|---|---|---|
| Full | BLOCKED by wall_south, rejection | ARC OVER WALL, 42 + 42 + 42 |
| Only cover_north removed | Still BLOCKED | Same 126 |
| Only wall_south removed | COVERED, 94 | Same 126 |
| All removed | CLEAR, 135 | Same 126 |

The line at X=9200 has Z≈9931 inside the wall. The direct ray rises from 900 to 1100 mm, below 2600. The 4000 mm arc clears the roof and the landing point has ground LOS to Mortar. Full-map E also destroys cover_north. A uses this lane in the winning route. At 118 Q is still cooling down with a blocked trace, E hits at 127/130/133 for 42 each and removes cover at 133. Omit A's move at 138 and inspect before orders at 157. Gap 8436, Q is BLOCKED on full terrain and CLEAR 135 with just wall_south removed. With the move Q is clear and finishes for 118 at 166. A's empty-map finish is also 166 / 1783. Good positioning can neutralize a terrain penalty. The matched mistakes and line tests establish the effect.

## 6. Balance policy and acceptance

### Part A — mandatory certification gates

Use v3 §33.1 numbering exactly. Only the canonical policies decide P4-01–04. Require the two designated deliberate wins and replay parity for both. Designate A in advance for all P4-07–15 together, and report B against every row too. Preserve §33.2's minimum of one complete quantitative pass. Do not combine results across scripts.

| Gate | Pass condition |
|---|---|
| P4-01 | Idle loses. |
| P4-02 | Rush loses. |
| P4-03 | Unmodified spam, interval 5 offset 0, loses. |
| P4-04 | Same spam with skills disabled loses with zero allied skill damage. |
| P4-05 | Deliberate tactical DSL wins with legal commands and assertions. |
| P4-06 | Winning replay verifies in Node and browser. |
| P4-07 | Win by T=420 inclusive. |
| P4-08 | At least two allies alive. |
| P4-09 | At most 36 accepted manual gameplay commands, excluding time, selection, queries and assertions. |
| P4-10 | At most two actual Kurumi taunt activations, counted by skill_start. |
| P4-11 | At least two successful rear Ren Q hits. |
| P4-12 | At least one enemy Break. |
| P4-13 | At least two distinct committed enemy actions successfully interrupted or spatially avoided under the rule below. |
| P4-14 | Allied skill HP damage / (skill + auto HP damage) ≥60%, excluding BR, healing and overkill. |
| P4-15 | At least three distinct pilots complete a meaningful skill effect under §33.1. |
| P4-16 | All required information readable in ordinary UI without console, debug output or API. |
| P4-17 | Human owner identifies enemy targets and commitments while paused. Record owner, build, frames, response and verdict. Pending until personally assessed. |
| P4-18 | No repeated basic orders required. Demonstrate autonomous attack, pursuit within intent, auto-heal and sustained taunt without refreshing commands. |
| §33.2 | Attempt frontline, artillery and Break-coordination approaches. A and B must win with distinct first kills or ≥4 different normalized commands among the first ten, stripping tick/sequence. Report the third attempt even on loss. |

Count a successful interrupt by distinct interrupted action ID. Report damage prevented separately. For avoidance prove the same ally was in the footprint at commitment, received a subsequent manual movement order, was outside or validly occluded at impact and took no damage from that pulse. Count once per action across pulses and methods. No free credit for misses, death or Break cancellations. Meaningful effects are positive skill HP damage/healing, successful interrupt, vulnerability followed by increased damage or ≥10 enemy-ticks of forced aggro.

| Additional gate | Required verification |
|---|---|
| Clock | Playwright controlled monotonic frames at each speed, browser rules off. From reset, one ms short of ten intervals gives 9 ticks, the last ms gives 10. Feed frames ≤50 ms. Test five-step cap, carry, half-interval speed switch, pause/hidden freeze and no catch-up on resume. |
| Parity | Run A and B via actual browser clock with commands injected at exact completed ticks at all four rates. Compare canonical replay bytes to Node per route. Verify reset/load, explicit DSL and old embedded replays. Repeat with pauses and speed changes. |
| Autopause | Assert defaults, edits via UI/API, invalid setters, disabled cases and individual rules. With A opening, stop at 6, 16, 26, never 5/15/25. Test each resume path, another instance, Break recovery, exact 35% equality, healing above and recrossing, death, simultaneous events, terminal priority, DSL triggers, reset/load and a five-step frame interrupted at its first trigger. |
| Readability | Capture live, paused and aiming at both viewports. Include base A18/28 and B53/124, revised A16/26/56/74/78/82 and B41/53/124, plus §5 probes. At revised B41 Mortar's current target is Manami, original mark Ren, threatened ally Simone. Check by eye and instrument measured boxes for zero forbidden overlaps, clipping or off-HUD controls. Test pan, zoom, refit, pause, Shift queue, cancellation and dead targets. |
| Preview | Pass §§1.3, 2.2, 4.2–4.3 fixtures, including tie, tail, expiry equality, Break vs lethal, multi-pulse, heal cap, blocked and dash cases. Match live effects in controlled snapshots. Prove purity and unchanged replay format. |
| Terrain | Validate JSON. Reproduce §5 full-map A/B, M cost, both recoveries, isolated wall and demolition controls plus empty-map runs. Require the measured trajectory and HP changes. Some successful routes keep the same outcome. |

Record pass/fail/pending with evidence per row. An automated or Astra review cannot close P4-17. Preserve §33.4 artifacts and report fields, including exact embedded content, victory margins, command counts, contribution by pilot, taunt uptime, timestamps, avoided attacks and unresolved usability issues.

### Part B — diagnostic stress and sensitivity suite

**Running and reporting the suite is required. Its win/loss distribution is diagnostic.** Use public commands only. No baseline-aware engine code. Preserve absolute issue times and stable intra-tick order. Never silently repair a rejected order. Record the first rejection, continue later scheduled attempts where legal in a separately labeled continuation, and verify the accepted-command replay. Distinguish script invalidation from a clean mechanical loss. Skip assertions tied to an unperturbed trace.

| Family | Minimum reproducible cases |
|---|---|
| Spam | §1.2 both sweeps with the shared row referenced twice or deduplicated. Record all wins, near misses, decisive casts, healing, casualties and interrupts. |
| Competent but imperfect | A and B without manual Simone Q, retaining auto-heal. Also run each without its first deliberate interrupt. |
| Single missed or late order | For each accepted A/B gameplay order separately omit it, then independently delay it by 2t. Re-sort by tick and original sequence, preserving all other issue times. Mark unissued orders after terminal. |
| Intentional sacrifice | From B leave Kurumi in Slam by omitting her retreat at 54, hold her there at 54 and withhold subsequent heals on her. Continue the artillery plan. Record whether she actually dies and the benefit or cost. |
| Terrain exploitation | Beyond mandatory probes, try a late angle correction from M at 24 and a wall-side Barrage followed by rotation. Record travel, lost firing time, damage and clearance. |
| Lower workload | Seek a win at ≤18 accepted orders, at least 28% below A. Start from both routes, prune redundant actions and try a redesigned low-input plan. Report best victory and best capped attempt even if unsuccessful. |

Prototype context for investigation only. With §5 content, interval 7 offset 0 won at 368 with Kurumi and Manami, 171 HP, 38 commands, four enemy Breaks, zero interrupts and zero rear hits. Ren died to Slam at 63. Break cancelled Cleave at 101, Sentinel fell at 171 and Simone at 173. Every other distinct schedule lost, including 5/3 at 334 and 5/4 at 338. A reverse-order deletion pass also found a 20-order A win at 425 with three survivors and 803 HP (omit T=63 and all orders after 118). It misses P4-07. The first 18 orders alone lost at 388. The minimum winning order count remains unknown.

Add `artifacts/combat-v3/sensitivity.json` and `sensitivity.md` during implementation. JSON root fields are `commit, ruleset, contentPaths, cases`. Pin exact content by embedding tuning/scenario in the referenced replays. Each case must contain the following fields, using null for inapplicable scalars and empty arrays for no events.

```text
id, family, parentId, scriptPath, interval, offset, mutations[{sequence,fromTick,toTick,order,change}],
result, endTick, survivors[], allyHp, enemyHp, firstKill{id,tick}, deaths[{id,tick}],
acceptedCommands, movementCommands, skillCommands, distinctIssueTicks, unissuedSequences[],
rejections[{tick,sequence,order,code}], firstRejectionTick, assertionFailures[], continuation,
autoDamage, skillDamage, skillShare, healing, byPilot, tauntStarts[], tauntActiveTicks,
rearHitTicks[], breaks[{tick,targetId}], interrupts[{tick,actionId,skillId,preventedTicks}],
avoids[{actionId,allyId,moveTick,impactTick}], terrain[{tick,actorId,targetId,obstacleId,
trajectory,damage,hpAfter,destroyedTick}], replayPath, replayVerified, classification, notes
```

Use engine IDs and integer ticks. `byPilot` maps IDs to unit metrics, share is a fraction or null for zero total, `continuation` is boolean. Classify as clean win, clean defeat, timeout, invalidated script or replay mismatch. Record normal spam fallback rejections as policy attempts and keep the run valid. Markdown must index every case by ID with parent/change, result/tick, survivors/HP, orders/issue ticks, first rejection, classification, replay link and verification. Summarize outliers with event evidence and differences in finish time, HP and orders against both routes.

Investigate every incidental win against neighboring schedules. Identify the first decisive divergence and check whether it survives a small timing change. Escalate repeatable low-effort wins competitive with deliberate play, unavoidable damage, misleading previews or widespread collapse after small errors. A costly isolated win warrants documentation. Never infer player win rates, move the canonical schedule, raise damage or tune a bot-specific counter just to erase an outlier. Fix correctness and readability first, then positioning and timing. Any further balance delta requires evidence, updated spec and a complete rerun.

## 7. Implementation checklist for AGY Helium

1. Preserve base fixtures and replays before replacing artifacts. Pin the baseline commit and run existing validation and regression tests.
2. Implement the shared timeline, pure preview diagnostics and boundary tests. Keep deterministic state and replay schemas intact.
3. Wire speed, real-time accumulator, per-step autopause, additive API, controls and pause reasons. Cover explicit advancement and replay compatibility.
4. Build the three modes, target/mark/exposure monitor, aim feedback, Flank control and shared collision layout. Verify both viewport sizes.
5. Apply only §5.1 content edits. Regenerate A/B and matched controls from §5.2. Validate all variants, assertions and replay parity.
6. Run §6 certification and diagnostic cases. Publish the §33.4 evidence and sensitivity reports in the repository handoff. Keep P4-17 pending for the owner and flag unresolved issues for Astra's audit and playtest. Neon handles commits. No deployment or merge.
