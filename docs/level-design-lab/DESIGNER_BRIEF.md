# RobotRPGReborn Level Design Lab — Designer Brief

> **Target Ruleset:** `tactical-lab-v6` (`schemaVersion: 6`)  
> **Related Docs:** [Mechanics Catalog](./MECHANICS_CATALOG.md) · [Level Spec Template](./LEVEL_SPEC_TEMPLATE.md) · [DSL Playtest Workflow](./DSL_PLAYTEST_WORKFLOW.md)

---

## 1. Purpose of the Level Design Lab

The **Level Design Lab** is a deterministic, data-driven encounter sandbox for authoring, playtesting, balancing, and verifying tactical squad battles in **RobotRPGReborn**.

It is designed around two core principles:
1. **Creative Design First, Deterministic Verification Always:** Designers define encounter identity, terrain topology, squad/enemy kits, waves, objectives, and intended counterplay without writing simulation code. Every encounter is then validated by strict schema rules and playtested deterministically via CLI/DSL and the browser Lab preview.
2. **Complete Package Isolation:** Every level lives in its own versioned directory under `content/levels/<levelId>/`, referencing a pinned shared asset library (`content/shared/assets.json`) with pure local overrides and named tuning variants. Iterating on one level never breaks or mutates another level.

---

## 2. Core Tactical Feel (`tactical-lab-v6`)

Every encounter runs on a **10 Hz deterministic Real-Time with Pause (RTwP)** simulation using exact integer math:
- **Space:** Integer millimeters (`1000 mm = 1.0 m`). Arena bounds range from `5000` to `100000` mm per axis.
- **Time:** Integer ticks at `tickHz: 10` (`10 ticks = 1.0 sim second`).
- **Multipliers:** Integer basis points (`10000 bps = 100%`, `15000 bps = 1.5×`, `7000 bps = 0.7×`).
- **Determinism:** Zero floating-point drift. Every replay verifies bit-identically across runs.

### Tactical Pillars to Design Around

| Pillar | How It Plays | Design Leverage |
| :--- | :--- | :--- |
| **Hold-by-Default Squads** | Allies start in `hold` and never charge blindly without orders (unless **Team Auto** is enabled). Direct ranged basic attacks require the unit to be stationary for that tick. | Creates deliberate positioning puzzles: players choose when to move, hold cover, or plant ranged fire lanes. |
| **Break & Interrupts** | Attacks build target **Break** (`break / maxBreak`). After `60` idle ticks (`breakDecayDelayTicks`), Break decays every `10` ticks (`300 bps` of `maxBreak`). Reaching `maxBreak` triggers **Broken** (`100` ticks stunned, `1.5×` damage taken, `1.5×` knockback taken, active casts/auras canceled). `interrupt` skills cancel active casts/channels immediately. | Give enemies telegraphed high-impact casts so players must decide between interrupting, breaking, dodging, or mitigating. |
| **Positional Facing (Front / Flank / Rear)** | Unit facing divides incoming melee/skill geometry into `front`, `flank`, and `rear` arcs. Positional skills (like Ren's Back Melee) deal drastically higher damage, Break, knockback, and cast pushback from flank/rear. | Reward tank-and-flank teamwork, kiting turns, and multi-lane arenas where flankers can slip behind armored enemies. |
| **Directional Aegis** | `aegis` channels a `120°` frontal shield & taunt cone (`shieldRadius`, `frontDamageBps`, `frontBreakBps`), intercepts enemy direct shots from the front, reduces `E` cooldown and stores `aegisCharges` on blocks, and pulses threat/knockback. Can be re-oriented mid-channel for a small Energy cost. | Forces directional positioning: Aegis dominates a choke from the front, while flanking enemies or arcing artillery punish tunnel vision. |
| **Weight-Scaled Knockback, Wall-Slams & Cast Pushback** | Knockback scales by `baseWeight / victim.weight` (`baseWeight: 100`) with diminishing returns (`knockbackDrWindowTicks: 60`). Slamming a unit into an obstacle or arena edge deals bonus **Wall-Slam** damage, Break, and obstacle damage. Hits during a `cast` extend cast time via **Cast Pushback** (capped at `+35%`). | Place walls, pillars, and hazards so knockback and `pull` create environmental combos; tune enemy `weight` to differentiate light skirmishers (`95–100`) from heavy bosses (`250–280`). |
| **3D Elevation & High Ground** | Flat `platforms` connected by linear `ramps` (`maxStepHeightMm: 450` mm). Units ≥ `500` mm higher than their target gain `+15%` damage (`highGroundDamageBps: 11500`) and `+1.0 m` direct basic-attack range (`highGroundRangeBonusMm: 1000`), plus elevated 3D line of sight over lower cover. | Create contested overlooks, ramp bottlenecks, and assault/defense elevation asymmetry. |
| **Destructible Cover & Greybox Terrain** | `low` cover mitigates direct `all_bodies` shots by `30%` (`coverDamageBps: 7000`); `high` walls block direct LOS unless arced over (`arc` trajectory). Obstacles with `maxHp > 0` can be breached. `slow`/`boost` zones weight Dijkstra pathfinding; periodic `hazard` zones and `placeHazard` mines deny space; `capture` zones drive territorial play. | Let players choose between using cover, destroying cover to open sightlines, or routing around slow mud and timed hazard cycles. |
| **Waves & Objectives** | 7 objective kinds (including `compound` `all`/`any` trees) and 7 event-driven wave trigger kinds with optional spawn telegraphs. | Pace encounters dynamically: escalate on objective progress, cover breach, boss HP thresholds, or zone entry—not only fixed timers. |

---

## 3. Isolated Versioned Level Packages

Each Lab level is a self-contained package under `content/levels/<levelId>/` and registered in `content/levels/index.json`:

```text
content/
  shared/
    assets.json                  # Pinned shared asset library (assetLibraryVersion: 1)
  levels/
    index.json                   # Level catalog (catalogVersion: 1)
    <levelId>/
      manifest.json              # Package metadata, version, sharedAssetsVersion, overrides, variants, replays
      tuning.json                # Extends shared assets (optional) + level-local constants/tactics/units/skills
      scenario.json              # Arena, objective, spawns, obstacles, platforms, ramps, zones, waves, anchors
      replays/                   # Optional reference DSL scripts (.dsl / .txt) and verified .replay.json files
```

### How Shared Assets, Local Overrides & Variants Work
- **Pinning:** `manifest.json` declares `"sharedAssetsVersion": 1` to pin the shared library contract.
- **Selective Reuse:** `tuning.json` can set `"extendsShared": true` (and optionally `"sharedRefs": { "units": [...], "skills": [...], "tactics": [...] }`) to pull only the shared definitions it needs, then add custom units/skills or patch individual fields via deep merge.
- **Local Variants:** `manifest.json` can define named `"variants"` (e.g., `hard`, `low_cover`, `tight_timer`) with `tuningOverrides` and/or `scenarioOverrides`. Variants resolve purely at load time without modifying the base package or any other level.
- **Strict Immutability:** Resolving a level package deep-clones and freezes every output object. No edit inside `content/levels/<levelId>/` can leak into `content/shared/assets.json` or sibling packages.

See [Mechanics Catalog §3](./MECHANICS_CATALOG.md#3-pinned-shared-asset-library-contentsharedassetsjson) for the complete list of pinned shared IDs.

---

## 4. Designer vs. Implementor Workflow

The Lab cleanly separates **Encounter Design** from **JSON/Package Implementation**, while giving designers full hands-on control over playtesting and sign-off:

```text
  [1. Designer]                    [2. Implementor]                 [3. Designer Playtest]            [4. Approval]
  Author Creative Spec    --->     Build Level Package     --->     CLI / DSL + Browser Review  --->  Verify & Lock
  (LEVEL_SPEC_TEMPLATE)            manifest/tuning/scenario         inspect, exec, preview,           export-replay,
  + Tactical Goals                 + index.json entry               branch, compare, variants         verify, approve
                                   + validate --level <id>                  |
                                                                            +--- Iterate tuning/layout until fidelity passes
```

### Role Responsibilities

| Phase | Owner | Concrete Deliverables |
| :--- | :--- | :--- |
| **1. Encounter Spec** | **Level Designer** | Completed [Level Spec Template](./LEVEL_SPEC_TEMPLATE.md): core tactical question, ASCII map with coordinates/anchors, objective & failure logic, squad loadout rationale, enemy roster & wave schedule, ≥ 2 intended winning strategies, counterplay loops, optional variants, and DSL acceptance checks. |
| **2. Package Build** | **Implementor** | Isolated `content/levels/<levelId>/` package (`manifest.json`, `tuning.json`, `scenario.json`), catalog entry in `content/levels/index.json`, passing `node dist/combat-cli.mjs validate --level <id>` across `default` and all named variants. |
| **3. Interactive Playtest** | **Level Designer** | Hands-on verification via [DSL Playtest Workflow](./DSL_PLAYTEST_WORKFLOW.md): inspect map/loadouts/terrain/waves (`inspect`), playtest step-by-step (`init`, `exec`, `preview`, `advance`), branch mid-fight (`branch`), compare policies/scripts/variants (`compare`), and review 2D/3D readability in the browser Lab. |
| **4. Iteration & Sign-Off** | **Designer + Implementor** | Request targeted layout, timing, or stat adjustments (or spin up a `variant` to A/B test). Approve once intended strategies win cleanly, mindless baselines fail or underperform, zero softlocks occur, and reference replays pass `verify`. |

---

## 5. Design Quality Rubric

Every Lab encounter is evaluated against five concrete quality bars before approval:

1. **Reachable Objectives & Zero Softlocks**
   - Every required unit, obstacle, platform, or capture zone is legally reachable by pathfinding (elevated platforms must have ramps with step deltas ≤ `maxStepHeightMm`; spawns and anchors must never sit inside obstacles).
   - Wave triggers cannot deadlock an objective (e.g., an `eliminateAll` encounter with `requireClearWaves: true` must not gate a wave behind an unreachable `zone_entered` or an indestructible `obstacle_destroyed` trigger).
   - `timeLimitTicks` gives a comfortable margin for intended strategies while still punishing passive stalling.
2. **Meaningful Counterplay**
   - Dangerous enemy actions have readable cast telegraphs (`castTicks`) or hazard/wave `telegraphTicks` so players can react with interrupts, Aegis re-orientation, movement, shields, cleanses, or focus fire.
   - Terrain features actively matter: cover changes incoming damage/LOS, elevation grants real tactical advantage, hazards and slow zones create risk-reward routing choices.
3. **Multiple Viable Strategies (No Single Brittle Script)**
   - At least **two distinct manual strategies** (e.g., aggressive flank/breach vs. high-ground control/kiting, or frontline Aegis hold vs. zone-denial/pull combo) can achieve Victory reliably without pixel- or tick-perfect exploits.
4. **Calibrated Baseline & Team Auto Viability**
   - **`idle`** must clearly fail (unless the encounter is explicitly a passive tutorial, which should not be the norm).
   - Mindless **`rush`** or **`spam`** should either lose or suffer heavy casualties compared to tactical play—validating that positioning, target priority, and timing actually matter.
   - **`team-auto`** should behave coherently (using appropriate `defaultTactic` profiles such as `objective_push`, `vanguard_shield`, `ranged_fire`, `triage_support`) so designers can clearly measure **manual tactical upside** over AI play.
5. **Readable Terrain Silhouettes (ASCII / 2D / 3D)**
   - The arena must read immediately at a glance in CLI ASCII `map`, 2D tactical top-down, and 3D perspective/overhead views: distinct lanes, clear choke points, obvious cover vs. impassable high walls, unmistakable platform/ramp ramps, and clean anchor naming (`@north_ramp`, `@cap_alpha`, `@west_cover`).

---

## 6. Architectural Boundary: Composable Primitives, Not Arbitrary Scripting

The Level Design Lab is strictly **data-driven**:
- Encounters are composed from validated, deterministic JSON primitives: **18 `SkillKind`s**, **8 `StatusId`s + Shields**, **4 `TerrainZoneKind`s + Obstacles/Platforms/Ramps**, **7 `ObjectiveConfig` kinds**, **7 `WaveTriggerConfig` kinds**, **10 `EnemyAiBehavior`s**, and **6 allied `TacticPositionMode`s**.
- There is **no embedded JavaScript/Lua level scripting**—this guarantees strict validation, deterministic replays, safe browser/CLI parity, and zero cross-level regressions.

### Proposing a New Primitive
If a genuinely compelling encounter concept cannot be expressed by combining existing primitives (e.g., a new wave trigger, objective rule, or composable skill primitive):
1. First check [Mechanics Catalog](./MECHANICS_CATALOG.md) to confirm it cannot be approximated cleanly via existing fields (such as `compound` objectives, `placeHazard` + debuffs, `pull` + hazards, or `aiProfile` overrides).
2. If a new primitive is truly warranted, document a **Bounded Primitive Proposal** in your Level Spec specifying:
   - **Exact schema fields & integer domains** (no floats, no arbitrary callbacks)
   - **Deterministic tick-phase execution rule** (how it interacts with Break, Aegis, LOS, shields, and replay verification)
   - **CLI/DSL observation & predicate visibility** (how a designer inspects and asserts on it)
   - **Why it generalizes** beyond a single encounter.
