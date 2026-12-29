# Independent Level Designer Fidelity Review — Defense (`defense_bastion_causeway`)

- **Designer Provenance:** Independent AGY Neon High subagent (`Level Designer — Defense`, conversation `58661fa0-f8ca-49b3-a525-679655e0cc07`)
- **Creative Keyword:** `defense`
- **Specification:** `artifacts/level-specs/defense_bastion_causeway.spec.md`
- **Implementor Provenance:** Separate AGY Neon High subagent (`Level Implementor — Defense (SB3)`, conversation `a36de0b6-8c92-4bb2-9cc3-3479f7179468`)

---

## Round 1 Playtest Review (Commit `0b51411` on `lab/level-defense`)

**FIDELITY VERDICT: REFINEMENTS REQUESTED**

All validation, inspection, replay verification, replay event audits, interactive mid-battle branching (`tmp/designer-defense-playtest/`), and variant baseline comparisons were executed remotely on `surfacebook3` against commit `0b51411` (`lab/level-defense`).

### 1. What Passed & Earned High Praise
1. **Strict Validation (`validate`) — PASS across all 3 variants:**
   - `default`: `VALID: tuning + scenario (defense_bastion_causeway, v6)`
   - `iron_siege`: `VALID: tuning + scenario (defense_bastion_causeway, v6)`
   - `collapsed_parapets`: `VALID: tuning + scenario (defense_bastion_causeway, v6)`
2. **Terrain Silhouette & Fidelity (`inspect` + interactive `map 0.5`) — EXCELLENT:**
   - All `8` obstacles, `2` platforms (`plat_citadel` `1000mm`, `plat_west_ridge` `800mm`), `4` ramps (`ramp_west_main`, `ramp_north_flank`, `ramp_south_flank`, `ramp_west_ridge`), `5` terrain zones (`zone_core_sanctum`, `zone_courtyard_vent`, dormant `zone_breach_furnace` triggered by `obs_west_gate_barricade`, `zone_north_boost`, `zone_south_sludge`), and all `10` `@anchors` match the spec cleanly and read unmistakably in ASCII `map 0.5`.
   - Interactive T0→T150 branching (`branch_hold` vs `branch_sally`) confirmed smooth ramp pathing in both directions, `breach_runner` racing down `zone_north_boost` onto `ramp_north_flank` into Engineer's minefield, and zero softlocks.
3. **Accepted Implementor Deltas:**
   - **Enemy HP/Break scaling (~40% of initial spec)** (`breach_runner: 150/60`, `sentinel: 410`, `arc_marksman: 170`, `breach_sapper: 180`, `flank_stalker: 170`, `mortar: 210`, `warden_drone: 175`, `siege_juggernaut: 565/130`) is **APPROVED** — pragmatic calibration to real squad DPS across 12 enemies.
   - **`ally_relay_core` at `(22500, 8000)`** (`+900mm` deeper inside `zone_core_sanctum`, `maxHp: 900`) is **APPROVED**.
4. **Verified Replays & Counterplay Events (`verify` + event audit):**
   - `citadel_hold.replay.json`: `REPLAY VERIFIED (tick 1088)` — `skill_interrupt: 1`, `pull: 2`, `hazard_hit: 41`, `shield_absorbed: 18`, `aegis_block: 5`, `auto_heal: 12`, `obstacle_destroyed: 2` (`obs_west_gate_barricade` destroyed → `zone_breach_furnace` activated!), `wave_spawn: 3`, `alive ally_relay_core`.
   - `ridge_sally.replay.json`: `REPLAY VERIFIED (tick 1098)` — `wall_slam: 1`, `skill_interrupt: 1`, `pull: 2`, `hazard_hit: 30`, `shield_absorbed: 13`, `aegis_block: 6`, `auto_heal: 9`, `obstacle_destroyed: 2` (`zone_breach_furnace` activated!), `assert elevation ally_ren >= 800` passed on `plat_west_ridge`, `wave_spawn: 3`, `alive ally_relay_core`.
5. **Variant Differentiation (`compare`):**
   - On `iron_siege`, all 4 automated baselines (`idle`, `rush`, `spam`, `team-auto`) cleanly lose (`DEFEAT`).
   - On `collapsed_parapets`, losing parapet cover collapses `spam` from `5/5` survival down to `DEFEAT` at `T638` (`1278 EN_HP` left), proving the elevated parapet cover is genuinely load-bearing!

### 2. Observed `compare` Evidence Driving Refinements

```text
COMPARE (default, 6 runs):
LABEL         VARIANT  RESULT   TICK  OBJ%  SURV  ALLY_HP  EN_HP  DMG(A/S)  HEAL  BRK/INT  OBS/HAZ  CMD  HASH
idle          default  DEFEAT   399   66%   2/5   1106     1568   107/0     168   0/0      0/15     0    acb42ea5b1f0
rush          default  DEFEAT   541   90%   2/5   743      2032   326/0     72    0/0      0/23     6    bfa4289bada4
spam          default  TIMEOUT  1100  99%   5/5   1626     108    614/1153  995   4/0      1/63     90   2d4dc4a03b0d
team-auto     default  TIMEOUT  1100  99%   4/5   1117     883    467/1258  962   1/0      1/14     0    345736519ca9
citadel_hold  default  VICTORY  1088  100%  4/5   779      0      481/1434  1348  2/1      2/41     54   e0af49cd93be
ridge_sally   default  VICTORY  1098  100%  4/5   732      0      505/1717  841   3/1      2/30     55   e30a1cf94c66
```

### 3. Requested Bounded Refinements
1. **Trim Late-Wave Walk-In Dead Time & Add Healthy Finish Margin (`scenario.json`):** `timeLimitTicks` `1100` → `1200`; `wave_artillery_battery` `atTick: 330` → `300`; `wave_juggernaut_breach` `atTick: 480` → `420` + `enemy_juggernaut_boss` spawn `(2000, 8000)` → `(3400, 8000)`; target clears `<= T1050`.
2. **Widen Tactical Skill Gap Over Mindless `spam` on `default` (`tuning.json` + `scenario.json`):** restore `breach_runner.aiProfile.skillPriority` to `["E", "Q"]`; lower `obs_citadel_parapet_n`/`s` `maxHp` `300` → `180`; tighten `objective.breachTicks` `60` → `50` (`iron_siege` `40` → `35`).
3. **Update Both Reference DSL Scripts & Verified Replays (`citadel_hold`, `ridge_sally`):** both `VICTORY` `<= T1050`, `>= 4/5` alive including `alive ally_relay_core`, earlier North Boost Rail sally divergence (`T240–T420`) in `ridge_sally.dsl`.
4. **Align `iron_siege` Variant Wave Telegraphs (`manifest.json`):** telegraphs `20 / 20 / 30` with triggers `140 / 260 / 380`.

---

## Round 2 Playtest Verification & Final Sign-Off (Commit `597f7c8` on `lab/level-defense`)

**`FIDELITY VERDICT: APPROVED`**

All Round 2 checks were executed directly on **`surfacebook3`** against commit **`597f7c8`** (`lab/level-defense`) using the optimized CLI binary (`C:\Users\mooto\dev\RobotRPGReborn\dist\combat-cli.mjs`), and temporary playtest directories (`tmp/designer-defense-playtest`, `tmp/designer-defense-r2`) have been cleaned up.

### 1. Verification Summary (`commit 597f7c8`)
- **Schema & Variant Validation (`validate`) — ALL PASS (`EC=0`):**
  - `default`: `VALID: tuning + scenario (defense_bastion_causeway, v6)`
  - `iron_siege`: `VALID: tuning + scenario (defense_bastion_causeway, v6)` — confirmed `timeLimitTicks: 1200`, `breachTicks: 35`, `obs_citadel_parapet_n/s` `180 HP`, wave triggers `140 / 260 / 380` with telegraphs `20t / 20t / 30t`, and `enemy_juggernaut_boss` at `(3.40, 8.00)`.
  - `collapsed_parapets`: `VALID: tuning + scenario (defense_bastion_causeway, v6)`
- **Deterministic Replay Verification (`verify`) — ALL PASS (`EC=0`):**
  - `replays/citadel_hold.replay.json`: `REPLAY VERIFIED (tick 1014)` — **`VICTORY`**, `5/5` alive (`2018 ALLY_HP`), `alive ally_relay_core`, `0` Sanctum breach ticks, `186` ticks (`18.6 s`) spare margin; events confirmed: `aegis_block: 9`, `auto_heal: 15`, `hazard_hit: 33`, `obstacle_destroyed: 1`, `pull: 2`, `shield_absorbed: 18`, `wave_spawn: 3`.
  - `replays/ridge_sally.replay.json`: `REPLAY VERIFIED (tick 1043)` — **`VICTORY`**, `5/5` alive (`1627 ALLY_HP`), `alive ally_relay_core`, `0` Sanctum breach ticks, `157` ticks (`15.7 s`) spare margin; early divergence confirmed (`T285` hasted Breacher intercept → `T417` North Boost Rail sally → `T735` `assert elevation ally_ren >= 800` on `plat_west_ridge` to decapitate `enemy_mortar_1`); events confirmed: `skill_interrupt: 1`, `aegis_block: 6`, `auto_heal: 15`, `hazard_hit: 37`, `obstacle_destroyed: 2` (`obs_west_gate_barricade` destroyed → `zone_breach_furnace` activated!), `pull: 2`, `shield_absorbed: 16`, `wave_spawn: 3`.

### 2. Confirmed `compare` Skill Curve (`default`, 6 Runs)
```text
LABEL         VARIANT  RESULT   TICK  OBJ%  SURV  ALLY_HP  EN_HP  DMG(A/S)  HEAL  BRK/INT  OBS/HAZ  CMD  HASH
idle          default  DEFEAT   399   66%   2/5   1106     1568   107/0     168   0/0      0/15     0    33fdb25d8038
rush          default  DEFEAT   387   64%   2/5   1039     1339   230/0     72    0/0      0/23     6    27163cbf62bf
spam          default  DEFEAT   1056  99%   2/5   938      187    574/767   701   0/0      2/67     78   8d27a33f39fc
team-auto     default  TIMEOUT  1200  99%   3/5   1516     57     273/1302  1449  0/0      1/35     0    1fb44af4c7e8
citadel_hold  default  VICTORY  1014  100%  5/5   2018     0      482/1351  1613  3/0      1/33     46   9986c89443ed
ridge_sally   default  VICTORY  1043  100%  5/5   1627     0      553/1419  1327  3/1      2/37     57   d1e9143e7c3e
```

### 3. Designer Sign-Off Notes
- **Textbook difficulty & skill curve:** `idle`, `rush`, and mindless `spam` are all cleanly defeated; `team-auto` fights coherently down to the wire (`3/5` alive, `57 EN_HP` remaining); both manual strategies achieve clean **`5/5` VICTORY** with `15.7–18.6 s` of finish margin and strong remaining HP.
- **Genuine dual-strategy contrast:** `citadel_hold` preserves the outer gate barricade (`zone_breach_furnace` dormant) for maximum fortress sustain (`2018 HP`), whereas `ridge_sally` splits Ren early across `zone_north_boost` to climb `plat_west_ridge` (`800 mm`) and decapitate enemy artillery while the breached outer gate arms the fallback `zone_breach_furnace` killbox.
- **Sign-off:** `defense_bastion_causeway` (`commit 597f7c8`) is **APPROVED** for integration into the Level Design Lab catalog.
