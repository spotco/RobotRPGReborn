# Level Design Spec Template (`tactical-lab-v6`)

> Copy this file to author a new encounter brief for the **RobotRPGReborn Level Design Lab**.  
> Consult [Designer Brief](./DESIGNER_BRIEF.md) for quality standards, [Mechanics Catalog](./MECHANICS_CATALOG.md) for exact primitives and shared asset IDs, and [DSL Playtest Workflow](./DSL_PLAYTEST_WORKFLOW.md) for playtesting commands.

---

## 1. Level Identity & Core Tactical Question

- **Level ID:** `<snake_case_id>` *(e.g., `citadel_ramp_assault` — matches `/^[a-z][a-z0-9_-]{0,63}$/`)*
- **Display Name & Subtitle:** `<Title>` — `<Short evocative subtitle>`
- **Category:** `assault` | `defense` | `reference` | `custom`
- **Tags:** `["high_ground", "waves", "capture", ...]`
- **Author:** `<Designer Name / Model>`
- **Version:** `1.0.0` (pinned `sharedAssetsVersion: 1`)
- **Time Limit:** `<ticks>` ticks (`<seconds>` sim s; valid range `10..36000`)

### Core Tactical Question
> *In 2–3 sentences, what is the defining player decision of this encounter? What tension forces the player to read the battlefield rather than spam abilities?*

*(Example: "Can the squad seize the eastern overlook ramp before the enemy Marksmen lock down the capture zone, or breach the destructible southern bunker wall to flank under cover while dodging timed thermal vents?")*

---

## 2. Arena Dimensions & Coordinate Sketch

- **Arena Size:** `<width>` mm × `<depth>` mm (`<W>m × <D>m`; valid `5000..100000` mm)
- **Coordinate System:** Origin `(0, 0)` at top-left (West-North); `+X` = East, `+Z` = South.

### ASCII Layout Sketch
Use the CLI `map` legend so implementors can verify geometry 1:1:  
`#` high wall · `=` low cover · `^` platform · `/` ramp · `~` slow zone · `>` boost zone · `X` hazard · `Z` capture zone · `1-4` allies · `S/M/H/E` enemies

```text
  0m                 10m                 20m
0m+---------------------------------------+
  |  . . . . . . . # # . . . . ^ ^ ^ ^ ^  |
  |  . 1 . = . . . . . . / / / ^ ^ M ^ ^  |
  |  . 2 . = . ~ ~ . X . . . . ^ ^ ^ ^ ^  |
  |  . 3 . . . ~ ~ . Z Z . . . . . S . .  |
  |  . 4 . = . . . . Z Z . = . . . . H .  |
12m+--------------------------------------+
```

### Terrain Features Table

| ID | Feature Type | Bounds / Circle (mm) | Key Properties | Tactical Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `obs_west_cover` | Obstacle (`low`) | `x:[4000..4800], z:[2000..5000]` | `height: 750`, `maxHp: 220` | Destructible opening cover (`-30%` direct damage) |
| `obs_mid_wall` | Obstacle (`high`) | `x:[9000..10200], z:[0..3500]` | `height: 2800`, `maxHp: 0` | Indestructible LOS blocker (arc-over only) |
| `plat_east_ridge` | Platform | `x:[14000..20000], z:[1000..6500]` | `elevationMm: 1200` | High ground (`+15%` dmg, `+1.0m` auto range) |
| `ramp_mid_east` | Ramp | `x:[11500..14000], z:[2500..4500]` | `0 -> 1200`, `axis: "x"`, `ascendingDir: 1` | Only walkable ascent onto east ridge |
| `zone_mud_mid` | TerrainZone (`slow`) | `rect x:[6500..9000], z:[4500..7500]` | `moveCostBps: 6000` | Slows direct center rush; encourages flanking |
| `zone_vent_a` | TerrainZone (`hazard`) | `circle (10500, 5500) r: 1600` | `init: 40t, tele: 25t, act: 30t, cd: 60t, dmg: 45, brk: 20` | Periodic lane denial; rewards knockback/pull combos |
| `zone_cap_alpha` | TerrainZone (`capture`) | `rect x:[9500..12500], z:[7000..10000]` | `kind: "capture"` | Primary objective zone |

### Named Anchors (`anchors`)
List key `@anchor` coordinates (must not sit inside obstacles) for readable DSL playtest scripts:
- `@ally_rally`: `(3500, 6000)`
- `@ramp_entry`: `(11000, 3500)`
- `@ridge_top`: `(15500, 3500)`
- `@cap_alpha`: `(11000, 8500)`

---

## 3. Objective & Failure Conditions

- **Objective Kind:** `eliminateAll` | `defeatTargets` | `captureZone` | `defendTarget` | `survive` | `destroyObstacles` | `compound`
- **Exact Parameters:**
  ```json
  {
    "kind": "captureZone",
    "zoneIds": ["zone_cap_alpha"],
    "holdTicks": 200,
    "requireUncontested": true,
    "minimumSurvivingAllies": 2
  }
  ```
- **Win Condition:** `<Plain-English summary>`
- **Defeat Condition:** `<minimumSurvivingAllies, VIP death, or zone breachTicks>`
- **Timeout Behavior:** `<What happens at timeLimitTicks>`
- **Softlock Prevention Check:**
  - [ ] Every required target/zone/obstacle is reachable via ground/ramps (`step <= maxStepHeightMm`).
  - [ ] Every wave required by `requireClearWaves` has a trigger that cannot become impossible.
  - [ ] Destructible objective obstacles have `maxHp > 0` and are hittable by the squad's loadout.

---

## 4. Squad Loadout (Allies)

Specify the squad (typically 4 pilots; engine supports `1..12`). Note whether each unit reuses a pinned shared ID from `content/shared/assets.json` verbatim, applies local stat/skill overrides, or defines a new level-local unit/skill.

| Spawn ID | Unit Key (Shared or Custom) | Spawn `(x, z)` & Facing | Default Tactic | Q / E Skills | Why This Kit Earns Its Slot |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `ally_kurumi` | `kurumi` *(shared)* | `(3000, 5000)` east | `vanguard_shield` | `kurumi_aegis` / `kurumi_interrupt` | Anchors choke, blocks Marksman rail fire, interrupts boss Slam |
| `ally_ren` | `ren` *(shared)* | `(2500, 3000)` east | `flank_striker` | `ren_back_melee` / `ren_dash_attack` | Climbs ramp to assassinate ridge snipers or backstab Sentinel |
| `ally_sniper` | `arc_sniper` *(shared)* | `(2000, 7000)` east | `ranged_fire` | `lab_piercing_rail` / `lab_vortex_pull` | Pulls enemies into `zone_vent_a` or pierces bunker cover |
| `ally_engineer` | `field_engineer` *(shared)* | `(1800, 9000)` east | `triage_support` | `lab_repair_field` / `lab_proximity_mine` | Sustains zone hold and mines flank approaches |

### Custom Local Units / Skills (if any)
> *List any new units/skills or shared overrides, citing exact `SkillKind`, target mode, delivery type, and key numbers from [Mechanics Catalog](./MECHANICS_CATALOG.md).*

---

## 5. Enemy Roster, Archetypes & Wave Schedule

### 5.1 Initial Spawns (`enemies[]`)

| Spawn ID | Unit Key | Spawn `(x, z)` & Facing | Role & `aiProfile` | Tactical Threat & Counterplay |
| :--- | :--- | :--- | :--- | :--- |
| `enemy_sentinel_1` | `sentinel` | `(15000, 8000)` west | Canonical sentinel | Holds center; counter with Aegis + Counter-Bash on Slam + flank |
| `enemy_marksman_1` | `arc_marksman` | `(17500, 3500)` west | `ranged_sniper` / `backline` | Controls ridge high ground; counter with smoke/cover, dash climb, or pull |

### 5.2 Reinforcement Waves (`waves[]`)

| Wave ID | Label | Trigger (`kind` + params) | `telegraphTicks` | Spawns (`id: unit @ (x, z)`) | Pacing Intent |
| :--- | :--- | :--- | :---: | :--- | :--- |
| `wave_flankers` | North Flankers | `objective_progress` `minPct: 40` | `30` | `enemy_stalker_1: flank_stalker @ (18500, 1500)` | Pressures backline once player starts capturing |
| `wave_breach` | Siege Relief | `unit_dead` `enemy_sentinel_1` | `40` | `enemy_sapper_1: breach_sapper @ (18500, 10500)` | Forces reposition with mines & cryo slow |

---

## 6. Intended Strategies & Counterplay

Describe at least **two distinct viable winning approaches**, plus expected baseline/auto behavior:

### Strategy A: `<Name, e.g., Ridge Seizure & Overlook Control>`
- **Opening (T0–T150):** `<Key moves, skills, targets>`
- **Mid-Fight (T150–T400):** `<Wave reaction, interrupts, hazard/terrain usage>`
- **Closing:** `<How objective completes cleanly>`

### Strategy B: `<Name, e.g., South Bunker Breach & Zone Lock>`
- **Opening (T0–T150):** `<Distinct positioning/skill sequence>`
- **Mid-Fight (T150–T400):** `<Different win condition leverage>`
- **Closing:** `<How objective completes cleanly>`

### Baseline & Team Auto Expectations
- **`idle`:** Expected `DEFEAT` or `TIMEOUT` (enemies/objective punish doing nothing).
- **`rush` / `spam`:** Expected `DEFEAT` or pyrrhic/slow outcome (running straight through mud/hazards without interrupts or cover is punished).
- **`team-auto`:** Expected `<reasonable fight / narrow win or close loss depending on difficulty target>`, leaving clear HP/time/survivor upside for manual tactical play.

---

## 7. Local Tuning Variants (`manifest.json` -> `variants`)

Optional A/B variants to compare during playtesting without touching the base level:

| Variant ID | Display Name | Overrides Summary | Hypothesis Being Tested |
| :--- | :--- | :--- | :--- |
| `hard` | Hard Mode | Enemy HP `+20%`, shorter wave telegraph (`20t`) | Does Strategy A/B stay winnable under tighter margins? |
| `low_cover` | Exposed Lanes | Remove/weaken western cover obstacles | Does cover meaningfully change ranged pressure? |

---

## 8. DSL Playtest Acceptance Checklist

Define the concrete verification checks the designer will run before approving the implemented level package:

1. **Package Validation**
   - [ ] `node dist/combat-cli.mjs validate --level <levelId>` exits `0`
   - [ ] `node dist/combat-cli.mjs validate --level <levelId> --variant <variantId>` exits `0` for every variant
2. **Inspection & Silhouette Readability**
   - [ ] `node dist/combat-cli.mjs inspect --level <levelId>` shows clean ASCII `map`, accurate `objectives`, `terrain`, `waves`, `loadout`, and `anchors`
   - [ ] Browser preview (`2D` and `3D` + `90° Overhead`) renders terrain, ramps, zones, and spawns cleanly
3. **Key Mechanical Assertions (DSL)**
   - [ ] Elevation / ramp traversal verified: `assert elevation <allyId> >= <elevationMm>`
   - [ ] Wave trigger verified: `assert wave <waveId>`
   - [ ] Objective completion verified: `assert objective = 100 and result = victory`
   - [ ] Counterplay events occur (e.g., `skill_interrupt`, `wall_slam`, `shield_absorbed`, `pull`, `cleanse`, or `obstacle_destroyed`)
4. **Side-by-Side Strategy Comparison (`compare`)**
   - [ ] `compare --level <levelId> --policy idle,rush,spam,team-auto --script stratA:... --script stratB:...` confirms:
     - `idle` fails
     - `stratA` and `stratB` both achieve `VICTORY` with meaningfully better survival/HP/time than `rush`/`spam`
     - Reference replays export and pass `node dist/combat-cli.mjs verify <replay.json>`
