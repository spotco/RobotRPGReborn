# Issue #314 — Pause & Resume Handoff (First Breach v3.1)

**Branch:** `feat/astra-tactical-v2-dsl` (base `bbbce10`)  
**Paused at:** End of Step 4 (Astra independent audit, 145-case sensitivity suite, and visual review complete; Codex paused cleanly to preserve remaining usage).  
**Owner playtest (`P4-17`):** Still pending Shiny. No master merge, deployment, kit changes, extra encounters, or 3D restoration.

---

## 1. Completed Milestones (Committed on `feat/astra-tactical-v2-dsl`)

| Step | Owner | Commit | Status | Artifacts / Evidence |
|---|---|---|---|---|
| 1. Design delta & balance policy | Codex `gpt-6.3-astra` (High) | `5381d9f` | **DONE** | [docs/ASTRA_FIRST_BREACH_V3_1_SPEC.md](ASTRA_FIRST_BREACH_V3_1_SPEC.md) |
| 2. Timeline, Preview diagnostics, `0.25×` pacing & autopause | AGY Helium (High) | `4c2513c` | **DONE** | `src/combat/core/timeline.ts`, `PreviewResult.{terrain,impacts,interrupt}`, `playback-clock.ts`, `browser-autopause.ts`, additive `window.__ROBOT_RPG__` API, 82/82 unit tests |
| 3. Three-mode readability, collision layout, §5 terrain/stagger delta & Playwright E2E | AGY Helium (High) | `91af037` | **DONE** | `aim-tooltip.ts`, `layout-solver.ts`, `combat-view.ts`, `combat-controller.ts`, `content/combat/{scenario,tuning}.json`, `tests/tactical.spec.ts` (6/6), 83/83 unit tests |
| 4. Independent audit, 145-case sensitivity suite & visual review | Codex `gpt-6.3-astra` (High) | *this commit* | **DONE (`NEEDS_FIXES`)** | [docs/ASTRA_STEP4_AUDIT.md](ASTRA_STEP4_AUDIT.md), [scripts/certify-v31.mjs](../scripts/certify-v31.mjs), [artifacts/combat-v3/balance-report.md](../artifacts/combat-v3/balance-report.md), [artifacts/combat-v3/sensitivity.md](../artifacts/combat-v3/sensitivity.md), [artifacts/combat-v3/browser-check.md](../artifacts/combat-v3/browser-check.md) |

### Key Verified Results (Already Passing — Do Not Regress)
- **Combat & balance gates (`P4-01`–`P4-15`, `P4-18`, `§33.2`, `Parity`, `Terrain`):** **ALL PASS.** Keep `content/combat/scenario.json`, `content/combat/tuning.json`, damage numbers, and `artifacts/combat-v3/owner-first-play.replay.json` unchanged!
  - Route A (frontline + high-wall arc): Victory `T=166`, 4/4 alive, `1,783` HP, 25 orders, 81.8% skill share.
  - Route B (Mortar angle recovery): Victory `T=179`, 4/4 alive, `1,677` HP, 27 orders, 80.1% skill share.
  - Route C (Break coordination): Victory `T=225`, 4/4 alive, `907` HP, 24 orders (Break at 96 → Manami Q 303 at 117 + Ren rear Q 371 at 120).
  - Route D (cover demolition recovery): Victory `T=262`, 4/4 alive, `1,279` HP, 27 orders.
  - Route M (positional mistake): Defeat `T=255` (`173` enemy HP); removing only `cover_north` flips M to Victory `T=209` (`1,240` HP).
  - Low-workload redesign: Victory `T=335`, 2/4 alive, `458` HP, **16 orders** (36% below A).
  - Spam sensitivity (19 schedules): 18 defeats, 1 isolated costly win (`7/0`, `T=368`, 2/4 alive, `171` HP, 38 orders, 0 rear hits, 0 interrupts); neighbors `6/0` and `8/0` lose at `T=188`.
  - Browser↔Node RAF parity: 10/10 byte-identical canonical matches (A & B across `0.25×`, `0.5×`, `1×`, `2×`, and mixed pauses/rate switches) + untouched `owner-first-play.replay.json` verifies in Node and Chromium.

---

## 2. Exact Remaining Work to Resume

### Phase A — Step 5 Fixes (AGY Helium + Neon — **Zero Codex Usage Needed**)
Delegate every finding in [docs/ASTRA_STEP4_AUDIT.md](ASTRA_STEP4_AUDIT.md) to **AGY Helium**:

1. **7 `MUST_FIX` items** (exact file/line specs in [ASTRA_STEP4_AUDIT.md](ASTRA_STEP4_AUDIT.md)):
   - **#1 Targeting preview vs click mismatch** (`combat-controller.ts`, `combat-view.ts`): single unified screen-to-target resolver filtering living candidates by requested team before distance tie-break; recompute on step/hover/camera/selection/advance; separate Shift-queue validity preview alongside `IF CAST NOW`; never draw valid-looking cyan line on null preview.
   - **#2 Explicit DSL history & marks loss** (`combat-controller.ts`): consume events by monotonically increasing event ID / returned statement events (fixes `ev.tick > tickBefore` dropping same-tick `skill_start` marks); process multi-statement `exec("reset\n...\nadvance ...")` sequentially so post-reset triggers & marks are preserved; pause on explicit `advance` including zero-step `until` matches.
   - **#3 Stopped-dash sweep checks & invalid cast geometry** (`timeline.ts`, `simulation.ts`, `combat-v3.test.ts`): keep `C+1..C+channelTicks` contact checks when `dashStopped=true` (collapsed to stopped position, excluding `hitIds`, never promising damage); compute safe `PreviewResult.terrain` on resolvable invalid casts like `ACTOR_BROKEN` without altering primary error or adding impact/interrupt rows; keep `diagTargetPos` local; choose first blocker in scenario order across all arc checks.
   - **#4 Missing paused unit inspector & monitor overflow** (`combat-controller.ts`, `combat-view.ts`, `index.html`, `styles.css`): add keyboard-accessible detail pane for selected/inspected living unit with exact EN/max, cooldowns, affordability, readiness, absolute status expiries, phase + total through recovery, sim/real equivalents, named inbound/outbound connections; keep cost + readiness together on all 8 skill buttons; pin Flank and active enemy deadlines outside scrollable detail/history; stop red danger styling once pulses are exhausted.
   - **#5 Decision text omissions/overstatements** (`aim-tooltip.ts`, `combat-view.ts`): show primary error + independent `blockedBy` once (e.g. A118 `COOLDOWN` + `wall_south`); add Ren E dash sweep interval & per-victim contact ticks; separate scheduled area pulses from victim hits; lead partial Triple stops with `TOO LATE` for first pulse then list later prevented ticks; read vulnerability/break multiplier from tuning and list qualifying ticks; show surviving `breakTick` even when a later pulse is lethal; wrap at measured glyph widths (no `fillText` horizontal squishing).
   - **#6 Facing/ID/terrain protection, FIFO queue & strict collision fallback** (`combat-view.ts`, `layout-solver.ts`): protect body IDs, facing pointers, and key terrain/danger contours from tracers/hit dots/leaders/plates; offset FIFO queue markers with linked target IDs (handling self/hold/repeated targets); add labeled arrowheads to coincident edge loops; remove unsafe fallback in `layout-solver.ts` that drops disk exclusions or commits unchecked clamped boxes; enforce 4 px and 12 px clearances and measure painted stroke extents.
   - **#7 Keyboard focus, accessibility & clock edge cases** (`combat-controller.ts`, `playback-clock.ts`, `index.html`): scope `Space`/`Tab` combat shortcuts to combat focus (allow normal `Tab` and native `Space` inside popovers/buttons); accessible labels on switches; make banner `Resume` an actual `<button>`; preserve DOM focus/scroll across tick updates; ignore redundant `resume()` while already running (fixes 90ms+10ms lost credit); refuse `resume()` while `document.hidden`; clear stale hover/toast/held keys on reset/load and refit if arena dimensions change.
2. **4 `SHOULD_FIX` items** in [ASTRA_STEP4_AUDIT.md](ASTRA_STEP4_AUDIT.md):
   - Unify preview geometry helper with shared trajectory primitives (`simulation.ts`).
   - Validate all own keys including symbols/non-enumerables atomically in `setAutopauseConfig` (`browser-autopause.ts`).
   - Fix two stale comments in `artifacts/combat-v3/tactical-a.dsl` (T=34 Bomb comment; T=157 Break vs interrupt phrasing — zero gameplay order changes!).
   - Fix `tests/tactical.spec.ts` `desktop_08` to explicitly reload revised content before testing revised banner/aim, and add base-vs-revised B124 + base B126 equality UI assertions.
3. **4 Test Upgrades** in [ASTRA_STEP4_AUDIT.md](ASTRA_STEP4_AUDIT.md) (`tests/tactical.spec.ts` real RAF parity + strict layout assertions; `tests/combat-v3.test.ts` stopped-dash/preview/autopause edge coverage).

### Phase B — Verification & Final Codex Astra Sign-Off (**Needs Codex `gpt-6.3-astra` High Usage**)
Once Phase A is implemented and committed on `feat/astra-tactical-v2-dsl`:
1. **Neon runs full verification**:
   ```powershell
   npm run build
   node scripts/build-test.mjs
   npm run test:unit
   npm run test:e2e
   ```
   Then run the independent browser parity & live-frame measurement script from [artifacts/combat-v3/browser-check.md](../artifacts/combat-v3/browser-check.md) against `npm run preview -- --host 127.0.0.1 --port 4186`, and regenerate Node certification:
   ```powershell
   node scripts/certify-v31.mjs
   ```
2. **One focused Codex `gpt-6.3-astra` High re-audit**:
   - Inspect only the Step 5 git diff (`<step4-commit>..HEAD`) and attach the freshly rendered PNG screenshots (`tmp/screenshots/*.png` + key `artifacts/combat-v3/frames/*.png`).
   - Confirm all 7 `MUST_FIX` + 4 `SHOULD_FIX` + visual inventory items are resolved.
   - Update `scripts/certify-v31.mjs` reviewed commit hash & flip `P4-16`, `Clock`, `Autopause`, `Readability`, `Preview` from `FAIL` → `PASS` (leaving `P4-17` `PENDING` for Shiny), re-run `node scripts/certify-v31.mjs` to update `balance-report.md` verdict to `PASS`.
3. **Commit, push, and publish Comms**:
   - Commit & push final verified state on `feat/astra-tactical-v2-dsl`.
   - Write Comms receipt in `E:\dev\SpotcoAgentComms\robot_rpg\messages\2026-12-22\...`, update `E:\dev\SpotcoAgentComms\robot_rpg\active.md`, commit & push `SpotcoAgentComms`, and comment on `spotco/SpotcoAgentComms#314` with exact ref, launch instructions, repeatable certification commands, verified Comms receipt link, and final Astra verdict.

---

## 3. Quick Resume Commands

```powershell
# Verify current branch and clean status
git status -sb
git log -n 5 --oneline

# Run build, unit tests, and deterministic 145-case certification suite
npm run build
node scripts/build-test.mjs
npm run test:unit
node scripts/certify-v31.mjs

# Run Playwright E2E suite (regenerates tmp/screenshots/*.png)
npm run test:e2e

# Launch locally for Shiny's playtest
npm run dev
```
