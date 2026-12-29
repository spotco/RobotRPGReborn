# RobotRPGReborn Level Design Lab — DSL Playtest Workflow

> **CLI Binary:** `node dist/combat-cli.mjs` (build first with `npm run dsl:build`)  
> **Related Docs:** [Designer Brief](./DESIGNER_BRIEF.md) · [Mechanics Catalog](./MECHANICS_CATALOG.md) · [Level Spec Template](./LEVEL_SPEC_TEMPLATE.md)

---

## 1. Quick Start & CLI Exit Codes

Build the CLI bundle once (or after engine edits):
```bash
npm run dsl:build
```

Every CLI subcommand returns deterministic exit codes suitable for scripts and CI:

| Exit Code | Meaning |
| :---: | :--- |
| `0` | Success |
| `1` | Syntax / CLI argument error |
| `2` | Content / schema validation error |
| `3` | Combat command rejected (`OUT_OF_RANGE`, `COOLDOWN`, `NO_ENERGY`, `BLOCKED`, etc.) |
| `4` | DSL `assert` failed |
| `5` | Replay verification mismatch |
| `6` | Session / file I/O error |

### Common Global Flags & Help
- `help` / `--help` / `-h`: Print full CLI usage, subcommands, and flags, then exit `0`.
- `--level <id|path>`: Load a level package by catalog ID (in `content/levels/index.json`), package directory, or `manifest.json` path.
- `--variant <variantId>`: Apply a named variant from `manifest.json` (use `default` or omit for base).
- `--state <path>`: Session file path (default `.combat/session-v5.json`).
- `--tuning <path>` / `--scenario <path>`: Load standalone JSON files instead of `--level` (defaults to `content/combat/tuning.json` and `content/combat/scenario.json`).
- `--json`: Emit canonical machine-readable JSON to stdout/stderr.
- `--disable-skills`: Disable allied Q/E skills for auto-attack-only tests.
- `--continue-on-error`: Continue executing remaining DSL lines in `exec`/`run` after an error.

---

## 2. Discovering, Validating & Inspecting Levels

### List Registered Level Packages
```bash
node dist/combat-cli.mjs levels
```

### Validate a Level Package (Base & Variants)
```bash
node dist/combat-cli.mjs validate --level <levelId>
node dist/combat-cli.mjs validate --level <levelId> --variant hard
```

### Inspect Full Level Brief (Before Playing a Single Tick)
```bash
node dist/combat-cli.mjs inspect --level <levelId>
node dist/combat-cli.mjs inspect --level <levelId> --variant hard
```
`inspect` outputs manifest metadata, designer notes, available variants, objective tree, terrain geometry (obstacles, platforms, ramps, zones), complete unit loadouts (stats + auto + Q/E), wave schedule, named `@anchors`, and an auto-fitted ASCII map.

---

## 3. Interactive Playtest Session (`init`, `observe`, `exec`, `advance`, `reset`)

### 3.1 Initialize a Playtest Session
```bash
node dist/combat-cli.mjs init --level <levelId> --state .combat/playtest.json
```

### 3.2 Observe the Battlefield
```bash
node dist/combat-cli.mjs observe compact --state .combat/playtest.json
node dist/combat-cli.mjs observe full --state .combat/playtest.json
node dist/combat-cli.mjs observe json --state .combat/playtest.json
```
- `compact`: Header (tick, sim time, result, projectiles/zones), active objective summary & wave count, and dynamically-sized ally/enemy status tables with dedicated `HP`, `SHD` (v6/shielded), `EN`, `BR`, `POSITION`, `ELEV` (v6/elevated), `TARGET`, and `ACTION` columns.
- `full`: Adds detailed unit queues, skill cooldowns, active statuses, facing classes, threat tables, live projectiles/zones, targeting edges, obstacles, recent events, complete metrics, and ASCII map.

### 3.3 Issue Commands, Inspect Subsystems & Preview Outcomes (`exec`)
```bash
# Inspect map, terrain, objectives, waves, enemy intent, loadouts, and forecasts
node dist/combat-cli.mjs exec "map 0.5" --state .combat/playtest.json
node dist/combat-cli.mjs exec "objectives" --state .combat/playtest.json
node dist/combat-cli.mjs exec "terrain" --state .combat/playtest.json
node dist/combat-cli.mjs exec "waves" --state .combat/playtest.json
node dist/combat-cli.mjs exec "intent" --state .combat/playtest.json
node dist/combat-cli.mjs exec "loadout" --state .combat/playtest.json
node dist/combat-cli.mjs exec "forecasts" --state .combat/playtest.json

# Preview a command WITHOUT advancing or mutating state
node dist/combat-cli.mjs exec "preview kurumi cast Q @cap_alpha" --state .combat/playtest.json
node dist/combat-cli.mjs exec "preview ren move @ramp_entry" --state .combat/playtest.json

# Issue orders (coordinates are in meters; @anchor resolves scenario.anchors)
node dist/combat-cli.mjs exec "kurumi move @cap_alpha" --state .combat/playtest.json
node dist/combat-cli.mjs exec "ren flank sentinel" --state .combat/playtest.json
node dist/combat-cli.mjs exec "manami cast E 14.5 3.5" --state .combat/playtest.json
node dist/combat-cli.mjs exec "queue ren cast Q sentinel" --state .combat/playtest.json
```

### 3.4 Advance Time (`advance` or `exec "advance ..."`)
Time tokens accept integer ticks (`50`) or seconds with optional tenths (`5s`, `2.5s` = `25` ticks):
```bash
# Step forward by fixed time
node dist/combat-cli.mjs advance 3s --state .combat/playtest.json

# Step until a condition is met (with a safety cap)
node dist/combat-cli.mjs exec "advance until casting sentinel or wave wave_flankers max 20s" --state .combat/playtest.json
node dist/combat-cli.mjs exec "advance 15s until objective >= 50" --state .combat/playtest.json
```

### 3.5 Reset an Existing Session Back to Tick 0
```bash
node dist/combat-cli.mjs reset --state .combat/playtest.json
```

### 3.6 Run a Multi-Line DSL Script File (`run`)
```bash
# Fresh run from tick 0
node dist/combat-cli.mjs run content/levels/<levelId>/replays/strat_a.dsl --level <levelId> --state .combat/strat_a.json

# Continue from an existing session checkpoint
node dist/combat-cli.mjs run followup.dsl --resume --state .combat/strat_a.json
```

---

## 4. Complete DSL Reference

### 4.1 Unit Aliases & Syntax Conventions
- **Comments:** `#` to end of line.
- **Coordinates & Point Aiming:** Decimal meters with up to 3 fractional digits (`12.5 4.25` = `12500 mm, 4250 mm`), `@<anchorId>`, OR (for `point`/`direction` skills in `cast`/`preview`) a **living unit alias** (e.g. `sniper cast E sapper` resolves to `sapper`'s current `(x, z)` coordinates).
- **Unit Aliases:** Exact spawn ID (`ally_ren`, `enemy_sentinel_1`), ally slot number (`1`..`N`), stripped prefix (`ren`, `sentinel_1`), unique `displayName`, or unique `unit`/`role` name.
- **Explicit vs Selected Actor:** Prefix any action verb with a unit alias (`kurumi cast E sentinel`), or call `select <ally>` to set the default actor.
- **Important — `move` Cancels Active `cast`/`channel`:** Issuing an immediate `move` order cancels any in-progress foreground `cast`/`channel` on that actor! Use `queue <actor> move ...` if you want the unit to finish its current skill first before moving.

### 4.2 All DSL Statements

| Category | Statement | Effect |
| :--- | :--- | :--- |
| **Selection & Orders** | `select <ally>` | Set default selected actor |
| | `[actor] move <x z \| @anchor>` | Move to point via continuous pathfinding (respects ramps & slow/boost costs) |
| | `[actor] focus <enemy>` | Close to basic-attack range and prioritize `<enemy>` |
| | `[actor] flank <enemy>` | Path to best legal rear/flank pocket behind `<enemy>` |
| | `[actor] kite <enemy> <distM>` | Maintain `<distM>` meters surface gap with clear LOS |
| | `[actor] hold` | Cancel foreground cast/channel and hold current position |
| | `[actor] stop` | Clear queue, cancel foreground & aura, and hold position |
| | `[actor] cast <Q\|E> [target \| x z \| @anchor \| self]` | Cast skill slot `Q` or `E` |
| | `[actor] channel <Q\|E> [x z \| @anchor]` | Activate or re-orient an `aegis` channel aura |
| | `[actor] cancel [skill\|channel\|queue]` | Cancel foreground skill (default), aura channel, or queued orders |
| | `queue <action statement>` | Append a queuable command (up to `maxQueue`, default `8`) |
| **Allied AI** | `team_auto <on\|off>` (or `auto <on\|off>`) | Toggle deterministic Team Auto Mode |
| | `[actor] tactic <tacticId>` | Change an ally's active tactic profile |
| **Time & Preview** | `advance <time> [until <predicate>]` | Advance up to `<time>`, stopping on terminal, `until`, or autopause |
| | `advance until <predicate> max <time>` | Equivalent `until`-first syntax |
| | `preview <action statement>` | Pure dry-run: returns trajectory, affected units, predicted damage/break/heal (plus v6 `predictedShield`, `predictedStatuses`, `predictedPull`, `predictedHazard`, `predictedObstacleDamage`), interrupt verdict, delivery forecasts, and static path `arrivalTicks` (or `pathReachable: false` + `pathReason` when unreachable) |
| **Inspection** | `observe [compact\|full\|json]` | Print battlefield observation |
| | `objectives` | Print objective kind, progress %, zone capture/breach ticks, remaining targets/obstacles, waves, and full recursive compound objective tree |
| | `terrain` | Print obstacles, platforms, ramps, terrain zones (with hazard cycle timings `delay`/`warn`/`active`/`rest`/`pulse`, `rem`, `kb`, `trigger`), and active dynamic hazards |
| | `waves` | Print every wave's status (`PENDING`/`TELEGRAPHING`/`SPAWNED`), trigger rule, `warn` telegraph ticks, expected/actual spawn tick, and spawn points |
| | `intent` | Print every living enemy's effective AI profile (including per-spawn `zone`/`vip`), current target (or TAUNTED), active cast/channel, and ready skills |
| | `loadout [unit]` | Print stats, auto-attack, and Q/E skill details (`init`, `dmg`, `brk`, `heal`, `shd`, `rad`, `pull`, `width`, `dur`, `status`, `pierce`) — works for both active and unspawned wave units |
| | `forecasts` | Print all in-flight projectile/zone `DeliveryForecast` entries |
| | `map [resolutionM]` | Render ASCII battlefield map (default `0.5` m/cell; max `200×100` grid; v6 maps include a meter ruler header and collision-free enemy glyphs) |
| | `targets` / `anchors` / `events [N]` | Print targeting edges, named `@anchors`, or recent combat events |
| **Verification** | `assert <predicate>` | Fail immediately with exit code `4` if predicate is false |
| | `autopause add <predicate>` | Register a persistent autopause trigger (`#id`) |
| | `autopause remove <id>` / `clear` / `list` | Manage active autopause triggers |
| | `reset` | Reset session back to tick 0 |

### 4.3 Predicates (`assert`, `advance until`, `autopause add`)

Boolean operators follow standard precedence: **`()` > `not` > `and` > `or`**.  
Comparison operators `<op>`: `=`, `!=`, `<`, `<=`, `>`, `>=`. Equality operators `<eq>`: `=`, `!=`.

| Predicate Atom | Meaning |
| :--- | :--- |
| `tick <op> <int>` | Current simulation tick |
| `result <eq> <running\|victory\|defeat\|timeout>` | Current battle outcome |
| `alive <unit>` / `dead <unit>` | Unit life state |
| `broken <unit>` / `vulnerable <unit>` | Has `broken` or `vulnerable` status |
| `casting <unit> [skillId]` / `channeling <unit> [skillId]` / `recovering <unit>` | Foreground (or aura for `channeling`) action phase |
| `ready <actor> <Q\|E>` | Skill slot is off cooldown, affordable, and lane-free |
| `target <unit> <eq> <other>` | Unit's effective target (`forcedTargetId ?? targetId`) |
| `taunted <unit>` / `threatened <unit>` | Forced-taunted by Aegis / inside an incoming delivery forecast |
| `hp <unit> <op> <int>` / `hpPct <unit> <op> <pct>` | Current HP or HP% (`0..100`, up to 2 decimals) |
| `energy <unit> <op> <int>` / `break <unit> <op> <int>` | Current Energy or Break gauge |
| `distance <a> <b> <op> <meters>` | Surface gap between `a` and `b` |
| `at <unit> <x z \| @anchor> <toleranceM>` | Unit center within `<toleranceM>` of point |
| `rear <attacker> <defender>` / `flank <attacker> <defender>` | Positional arc check |
| `los <a> <b> <eq> <clear\|covered\|blocked>` | Terrain-only direct line of sight (3D elevated against elevated obstacle AABBs on v6) |
| `event <eventType> [unit]` | Event occurred in the last step (e.g., `skill_interrupt`, `wall_slam`, `wave_spawn`, `hazard_hit`, `shield_absorbed`, `pull`, `cleanse`, `objective_progress`) |
| **`objective <op> <0..100>`** *(v6)* | Current `objectiveState.progressPct` |
| **`wave <waveId>`** *(v6)* | True once `<waveId>` has status `spawned` |
| **`status <unit> <statusId>`** *(v6)* | Unit has active status (`broken`, `vulnerable`, `haste`, `fortify`, `empower`, `slow`, `weaken`, `marked`) |
| **`shield <unit> <op> <int>`** *(v6)* | Unit's current `shieldHp` pool |
| **`elevation <unit> <op> <mm>`** *(v6)* | Unit's current ground `elevationMm` in integer millimeters |

> **Autopause Semantics:** State-based autopauses fire on a rising edge (`false → true`); `event ...` autopauses fire on every tick where a matching event occurs. Stopping priority during `advance`: `1) terminal` → `2) explicit until` → `3) autopause` → `4) time budget`.

---

## 5. Mid-Battle Branching (`branch`)

Branching lets you playtest up to a key decision point (e.g., right when Wave 2 telegraphs or when a boss starts casting), save that verified checkpoint, and test two different tactical responses without replaying the opening:

```bash
# 1. Play to a pivotal mid-battle checkpoint
node dist/combat-cli.mjs init --level <levelId> --state .combat/mid.json
node dist/combat-cli.mjs exec "advance until wave wave_flankers max 30s" --state .combat/mid.json

# 2. Branch into two independent verified sessions
node dist/combat-cli.mjs branch .combat/mid.json .combat/branch_hold.json
node dist/combat-cli.mjs branch .combat/mid.json .combat/branch_push.json

# 3. Play out each branch independently
node dist/combat-cli.mjs exec "kurumi channel Q @north_lane" --state .combat/branch_hold.json
node dist/combat-cli.mjs exec "ren cast E @ridge_top" --state .combat/branch_push.json
```

---

## 6. Side-by-Side Comparison (`compare`) & Baselines (`baseline`)

Use `compare` to evaluate policies, custom DSL strategy scripts, and named level variants in a single table with deterministic state hashes:

```bash
# Compare default baselines + two manual strategy scripts across two variants
node dist/combat-cli.mjs compare \
  --level <levelId> \
  --policy idle,rush,spam,team-auto \
  --script stratA:content/levels/<levelId>/replays/strat_a.dsl \
  --script stratB:content/levels/<levelId>/replays/strat_b.dsl \
  --variants default,hard
```

You can also branch-compare multiple scripts/policies (`idle`, `rush`, `spam`, `team-auto`) directly from a saved mid-battle checkpoint:
```bash
node dist/combat-cli.mjs compare \
  --from-state .combat/mid.json \
  --policy idle,rush,spam,team-auto \
  --script hold:hold_plan.dsl \
  --script push:push_plan.dsl
```

> **Auto-Continuation Note:** Both `compare` and `baseline script` automatically advance any still-`running` script to terminal (`victory`, `defeat`, or `timeout`) after its last DSL statement so every row reflects a full battle outcome. Invalid `--policy` values are strictly rejected with exit code `1`.

`compare` prints a dynamically-aligned (non-truncated) side-by-side table with: `LABEL`, `VARIANT`, `RESULT`, `TICK`, `OBJ%`, `SURV`, `ALLY_HP`, `EN_HP`, `DMG(A/S)`, `HEAL`, `BRK/INT`, `OBS/HAZ`, `CMD`, and `HASH` (12-char SHA-256 of final `CombatState`).

For single-policy runs with full replay verification and optional replay export:
```bash
node dist/combat-cli.mjs baseline team-auto --level <levelId> --replay-out tmp/auto.replay.json
node dist/combat-cli.mjs baseline script --level <levelId> --script strat_a.dsl --replay-out tmp/strat_a.replay.json
```

---

## 7. Exporting & Verifying Deterministic Replays

Once a playtest session achieves a clean victory or reproduces an important edge case, export and verify its replay:

```bash
node dist/combat-cli.mjs export-replay content/levels/<levelId>/replays/strat_a.replay.json --state .combat/strat_a.json
node dist/combat-cli.mjs verify content/levels/<levelId>/replays/strat_a.replay.json
```
`verify` re-simulates every command from tick `0` and checks the entire final `CombatState` and full event stream for bit-identical determinism (`REPLAY VERIFIED`).

---

## 8. Browser Lab Preview

To inspect terrain silhouettes, elevation ramps, telegraphs, and tactical pacing visually:

### Launching the Preview
```bash
# Development server with hot reload (recommended during iteration)
npm run dev

# Or serve the built dist/ bundle with the CLI server
npm run build
node dist/combat-cli.mjs serve --port 4173 --host 127.0.0.1
```
*(When previewing standalone files outside the Lab Menu, `serve` also accepts `--tuning <path> --scenario <path>`.)*

### Browser Lab Workflow & Controls
- **Lab Menu & Inspector Panels:** Open the **Lab Menu** to browse registered `content/levels/index.json` packages, inspect squad/enemy kits in the **Loadouts** tab, and switch named tuning presets or load saved replays in the **Variants & Replays** tab.
- **2D / 3D & Camera Readability:**
  - `V`: Toggle **3D Battlefield** vs **2D Tactical Overview** (check silhouette clarity in both views).
  - `Tab`: Tap to toggle **90° Tactical Overhead**; hold for quick-peek.
  - `WASD` / `RMB-Drag`: Pan · `Scroll`: Zoom · `,` / `.` or `Alt+Drag`: Orbit · `Home`: Refit arena.
- **Tactical Controls:**
  - `Space`: Pause / resume · `[` / `]`: Playback speed (`0.25×`–`4×`).
  - `1–9`, `0`, `-`, `=`: Select pilot · `Q` / `E`: Aim & cast skill · `R-Click`: Move / Focus · `Shift`: Queue order · `F`: Flank · `H` / `X`: Hold / Stop · `C`: Cancel aura · `T`: Toggle **Team Auto** · `R`: Restart encounter.
- **Browser Autopause:** Toggle `Dangerous enemy casts`, `Enemy Break`, `Allied Break`, and `Critical ally HP (<=35%)` from the top HUD bar while manually playtesting timings.
