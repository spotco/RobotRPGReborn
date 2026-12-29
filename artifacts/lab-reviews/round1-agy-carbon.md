# RobotRPGReborn Level Design Lab (`tactical-lab-v6`) — Independent Level Designer Review (AGY Carbon)

- **Reviewer:** AGY Carbon (`Gemini Carbon (High)`)
- **Subagent Conversation ID:** `aa8d4d79-2bf1-4aa1-969a-1aa682476f3c`
- **Round:** 1 (2026-12-29 UTC)

## Executive Summary

The **Level Design Lab** architecture, documentation suite, deterministic integer simulation (`mm` / `ticks` / `bps`), isolated versioned package resolver (`extendsShared` + `sharedRefs` + deep-merged `variants`), and rich CLI/DSL playtest loop (`inspect`, `exec`, `preview`, `autopause`, `branch`, `compare`, `export-replay` + `verify`) form a genuinely exciting tactical sandbox. The separation of **Creative Encounter Spec** vs. **Package Implementation** and the 17-unit / 23-skill pinned library (`content/shared/assets.json`) give a designer strong immediate building blocks.

However, hands-on live CLI playtesting of `tmp/designer-eval-fixture` and empirical stress-testing of vertical siege, wide-arena convoy, and compound-objective prototypes under `tmp/review-carbon/` uncovered **5 BLOCKER issues**, **5 IMPORTANT issues**, and **4 NICE-TO-HAVE improvements** that currently break documented v6 mechanics, baseline calibration (`team-auto` and `rush`), and vertical 3D combat fidelity.

---

## 1. Documentation & Shared Asset Library Review

Reviewed in full:
- `docs/level-design-lab/DESIGNER_BRIEF.md`
- `docs/level-design-lab/MECHANICS_CATALOG.md`
- `docs/level-design-lab/LEVEL_SPEC_TEMPLATE.md`
- `docs/level-design-lab/DSL_PLAYTEST_WORKFLOW.md`
- `content/shared/assets.json`

### Doc / Schema / Runtime Discrepancies Found
1. **`line` skill `delivery.type: "direct"` & `pierceUnits` (`MECHANICS_CATALOG.md` §4.3 #15):** `pierceUnits` is never read anywhere in `simulation.ts`, `projectiles.ts`, or `preview.ts`.
2. **`destroyObstacles` & `captureZone` validation (`MECHANICS_CATALOG.md` §7.1):** `validation.ts` accepts `maxHp: 0` indestructible obstacles in `destroyObstacles` and `slow`/`boost`/`hazard` zones in `captureZone` / `defendTarget.zoneId`.
3. **Static `hazard` `knockbackMm` (`MECHANICS_CATALOG.md` §6.3 vs `validation.ts:2180`):** `simulation.ts:6515` silently drops knockback when `sourceUnit` is undefined.
4. **Shared ally skills with hidden nonzero `initialReadyTick` (`content/shared/assets.json`):** `lab_piercing_rail` (`20`) and `lab_proximity_mine` (`30`) start on cooldown at T0 without surfacing `initialReadyTick` in `inspect`/`loadout`.
5. **`preview <actor> move` arrival estimate:** targeting an occupied anchor returns `ok: true, path: [], arrivalTicks: null` with no diagnostic explanation.

---

## 2. Live CLI & DSL Playtest Exercise Summary

Exercised live against `node dist/combat-cli.mjs` under `tmp/review-carbon/`:
- `levels`, `validate` (default + `fast_capture`), `inspect`, `init`, `observe compact|full`, `exec` (`objectives`, `terrain`, `waves`, `intent`, `loadout`, `forecasts`, `anchors`, `targets`, `events`, `map 1.0`), `preview`, ramp climb + `autopause add elevation ally_striker >= 500`, v6 skills (`lab_overdrive_buff`, `lab_barrier_dome`, `lab_piercing_rail`, `lab_proximity_mine`, `lab_repair_field`, `lab_vortex_pull`), `branch`, `export-replay` + `verify` (`REPLAY VERIFIED (tick 600)`), `reset`, and `compare`.

---

## 3. Stress-Testing 3 Ambitious RTwP Mecha Level Concepts

1. **Skybridge Bastion Siege** (multi-tier vertical choke siege & dual-win breach)
2. **Slag Furnace Convoy** (shifting-hazard foundry escort across 36m arena)
3. **Tri-Front Reactor Meltdown** (360° central defense & multi-phase boss)

---

## 4. Categorized Issues

### BLOCKER Issues
- **B-1:** `Team Auto` (`src/combat/core/ally-ai.ts`) hardcodes v5 `16m×14m` West-to-East coordinates (`x <= 8500`, `z = 6800|7800`) and v5 role strings (`defender`/`attacker`/`mortar`/`hound`), breaking `team-auto` on custom v6 arenas. `findObjectiveFocusPoint` ping-pongs between capture zones and ignores `destroyObstacles`.
- **B-2:** `rush` baseline exits early with `RESULT: RUNNING` at T=0 whenever `aliveEnemies === 0` mid-encounter (waves); `spam` baseline hardcodes v5 role target modes instead of inspecting `sk.target` in v6.
- **B-3:** 3D Elevation breaks point-aimed/AI direct shots from high ground, allows melee/zones across sheer 3m cliffs, and buries obstacles placed on platforms.
- **B-4:** `kind: "line"` with `delivery.type: "direct"` and `pierceUnits` do not work as documented (`pierceUnits` is a dead schema field).
- **B-5:** `compound` objectives ignore `requireUncontested: false` on `captureZone` sub-objectives, and `validate` misses softlocking objective/AI references (`destroyObstacles` `maxHp: 0`, non-`capture` zone in `captureZone`/`defendTarget.zoneId`, unknown `aiProfile.targetZoneId`/`targetUnitId`).

### IMPORTANT Issues
- **I-1:** `observe compact` column collisions corrupt shield, energy, elevation, and unit name readouts.
- **I-2:** `inspect`, `waves`, and `loadout` hide wave triggers, `telegraphTicks`, wave unit kits, and `initialReadyTick`.
- **I-3:** `preview` & `los` predicate usability and accuracy gaps (`pierceCover` ignored on cooldown preview, occupied move preview has no reason, `los` predicate ignores elevation, preview omits `predictedShield`/`predictedStatuses`).
- **I-4:** Static `terrainZones` (`kind: "hazard"`) accept `knockbackMm` in schema validation but silently ignore it at runtime.
- **I-5:** Level-design expressiveness gaps: optional `unitIds` filter on `captureZone`/`zone_entered`, per-spawn `aiProfile` (`targetZoneId`/`targetUnitId`) override, optional trigger-gated static `hazard` activation.

### NICE-TO-HAVE Improvements
- **N-1:** Support `--help` / `-h` / `help` in `combat-cli.mjs`.
- **N-2:** ASCII `map` meter rulers, `@anchor` markers, and unique enemy symbols.
- **N-3:** Progress indicator / faster `compare`.
- **N-4:** Multi-line `exec` same-actor overwrite warning / doc note.

---

## 5. Verdict

**`VERDICT: CHANGES REQUESTED`**

Required for approval: B-1, B-2, B-3, B-4, B-5, I-1, I-2.
