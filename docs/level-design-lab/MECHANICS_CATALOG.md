# RobotRPGReborn Level Design Lab — Mechanics Catalog (`tactical-lab-v6`)

> **Source of Truth:** `schemaVersion: 6`, `ruleset: "tactical-lab-v6"`, `assetLibraryVersion: 1`  
> **Related Docs:** [Designer Brief](./DESIGNER_BRIEF.md) · [Level Spec Template](./LEVEL_SPEC_TEMPLATE.md) · [DSL Playtest Workflow](./DSL_PLAYTEST_WORKFLOW.md)

Every field name, enum value, integer domain, and asset ID in this catalog matches the strict validator (`src/combat/core/validation.ts`), simulation (`src/combat/core/simulation.ts`), terrain solver (`src/combat/core/terrain.ts`), and pinned library (`content/shared/assets.json`).

**Strict JSON Rule:** All numeric values across `tuning.json`, `scenario.json`, and `manifest.json` MUST be exact safe integers (no floats, no `-0`, no duplicate keys). Units of measure: **millimeters (`mm`)**, **ticks (`10 ticks = 1.0 s`)**, and **basis points (`10000 bps = 100%`)**.

---

## 1. Scenario & Arena Limits (`tactical-lab-v6`)

| Scope | Field | Allowed Domain / Rule |
| :--- | :--- | :--- |
| Root | `schemaVersion`, `ruleset` | `6`, `"tactical-lab-v6"` |
| IDs | unit, skill, tactic, obstacle, platform, ramp, zone, wave, anchor IDs | Regex `/^[a-z][a-z0-9_]{0,47}$/`; all scenario entity IDs (obstacles, platforms, ramps, zones, spawns, waves) must be globally unique |
| Labels | `displayName`, `frame`, `label` | Trimmed non-empty string, `1..64` chars |
| Arena | `arena.width`, `arena.depth` | `5000..100000` mm each |
| Match Time | `timeLimitTicks` | `10..36000` ticks (`1.0 s` to `60 min`) |
| Rosters | `allies`, `enemies` | `1..12` allies; `0..24` initial enemies (enemy-enemy and enemy-ally spawn overlap illegal; ally-ally overlap legal) |
| Geometry | `obstacles`, `platforms`, `ramps`, `terrainZones`, `anchors` | Max `48` obstacles, `32` platforms, `32` ramps, `48` terrainZones, `64` anchors |
| Waves | `waves` | Max `32` waves; each wave has `1..16` spawns |

---

## 2. Units, Stats & Core Constants

### 2.1 `UnitConfig` Schema (`tuning.json` -> `units.<unitKey>`)

| Field | Required | Domain / Type | Notes |
| :--- | :---: | :--- | :--- |
| `displayName`, `frame` | Yes | String (`1..64`) | UI display name and mecha frame designation |
| `team` | Yes | `"ally"` \| `"enemy"` | Unit faction |
| `role` | Yes | ID string (`/^[a-z][a-z0-9_]{0,47}$/`) | Any valid ID in v6 (e.g., `attacker`, `warden`, `sniper`, `boss`, `vip_objective`) |
| `maxHp`, `maxEnergy`, `maxBreak` | Yes | `1..100000` | Resource pools |
| `radius`, `height` | Yes | `radius: 200..1500`, `height: 400..3000` | **Strict invariant:** `height === radius * 2` |
| `weight` | Yes | `50..500` | Knockback, pull, wall-slam, and cast pushback scale by `baseWeight / weight` (`baseWeight = 100`) |
| `speed` | Yes | `1..2000` | Movement speed in mm/tick (`100` = `1.0 m/s`) |
| `leash` | Yes | `0..100000` | `0` = no leash |
| `auto` | Yes | `AutoAttackConfig` | Basic attack (`visual: "slash"\|"shot"`, `trajectory: "ground"\|"direct"`, `range: 0..100000`, optional `coneDegrees: 90\|120\|150`, `intervalTicks: 1..6000`, `damage: 0..100000` in v6, `break: 0..100000`, `knockbackMm: 0..1500`, `castPushbackTicks: 0..30`, `delivery`: `swing` or `direct`) |
| `skills` | Yes | `{ Q: string, E: string }` | Must reference two **distinct** skills in `tuning.skills`; each skill's `energy` must be `<= maxEnergy` |
| `defaultTactic` | Allies: Yes; Enemies: Opt | Tactic ID in `tuning.tactics` | Used by Team Auto Mode and `aiControlled: true` allies |
| `autoHeal` | Opt | `AutoHealConfig` | Allowed on **any role** in v6 (`displayName`, `range`, `heal: 1..100000`, `thresholdBps: 1..10000`, `delivery`: `direct` with `filter: "ally_only"`). Fires automatically instead of basic attack when an ally in range is at or below `thresholdBps`. |
| `visual` | Opt (v6) | `{ model?, portrait?, accentColor?, roleIcon? }` | Visual asset paths/colors (each `1..160` chars) |
| `aiProfile` | Opt (v6) | `UnitAiProfile` | Enemy AI behavior, aggro mode, range/kiting, VIP/zone targeting, skill priority (see §8.1) |

### 2.2 `SpawnConfig` Schema (`scenario.json` -> `allies[]`, `enemies[]`, `waves[].spawns[]`)

Required: `id`, `unit` (key in `tuning.units`), `x`, `z` (inside arena, body clear of obstacles), `facing: { x, z }` (`-10000..10000`, nonzero).  
Optional: `startHp` (`1..maxHp`), `startEnergy` (`0..maxEnergy`), `startBreak` (`0..maxBreak-1`), `tactic` (override tactic ID), `aiControlled` (boolean — allied NPC controlled by allied AI even when Team Auto is off; not player-commandable), `aiProfile` *(v6 optional)* (`Partial<UnitAiProfile>` — merges onto the unit's base `aiProfile` at spawn time so multi-lane `objective_hunter` or `vip_target` waves can assign distinct `targetZoneId`/`targetUnitId` without duplicating `UnitConfig` in `tuning.json`).

### 2.3 Key Tuning Constants (`constants` Defaults in `content/shared/assets.json`)

| Constant | Default | Gameplay Meaning |
| :--- | :---: | :--- |
| `tickHz` / `headingScale` | `10` / `10000` | Fixed engine rate and unit-vector scale |
| `energyRegenInterval` / `energyRegenAmount` | `20` / `2` | `+2` Energy every `20` ticks (`+1` EN/sec) |
| `brokenDurationTicks` / `brokenDamageBps` | `100` / `15000` | `10.0 s` stun, `1.5×` damage taken |
| `breakDecayDelayTicks` / `Interval` / `RateBps` | `60` / `10` / `300` | After `6.0 s` without Break damage, decays `3%` of `maxBreak` per `1.0 s` |
| `coverDamageBps` | `7000` | Low cover reduces direct `all_bodies` damage to `70%` (`-30%`) |
| `directGroundHeight` / `arcHeight` | `1000` / `4000` | Direct shot flight height (`1.0 m`) and arc apex (`4.0 m`) |
| `baseWeight` / `brokenKnockbackBps` | `100` / `15000` | Knockback/pull reference weight & `1.5×` knockback while Broken |
| `knockbackDrThresholdMm` / `WindowTicks` | `150` / `60` | Heavy knockback DR window (`6.0 s`) |
| `wallSlamMinRawKbMm` / `MinStoppedMm` | `200` / `50` | Thresholds to trigger Wall-Slam |
| `wallSlamDamageBase` / `BreakBase` / `ObstacleDamage` | `35` / `18` / `15` | Wall-Slam base damage/break (weight-scaled) + obstacle damage |
| `castPushbackCapBps` | `3500` | Cast pushback max extension (`+35%` of `castTicks`), with `[100%, 50%, 25%, 0%]` per-hit DR |
| `relentlessAdvanceTicks` / `SpeedBps` / `KbBps` | `20` / `13500` / `5000` | Sustained chase bonus (`1.35×` speed, `50%` KB taken) |
| `maxStepHeightMm` *(v6 optional)* | `450` | Max walkable elevation step without a ramp (`100..2000` mm) |
| `highGroundThresholdMm` *(v6 optional)* | `500` | Elevation lead required for high-ground bonus (`100..6000` mm) |
| `highGroundDamageBps` *(v6 optional)* | `11500` | High-ground damage multiplier (`10000..25000` bps; default `+15%`) |
| `highGroundRangeBonusMm` *(v6 optional)* | `1000` | High-ground direct auto-attack range bonus (`0..10000` mm; default `+1.0 m`) |

---

## 3. Pinned Shared Asset Library (`content/shared/assets.json`)

The shared library is pinned at `"assetLibraryVersion": 1`.

### How to Reference & Override Shared Assets
1. In `manifest.json`, pin `"sharedAssetsVersion": 1`.
2. In `tuning.json`, include `"extendsShared": true` to inherit `constants`, `tactics`, `units`, `skills`, and auto-attach matching `visuals`.
3. Optionally include `"sharedRefs": { "units": [...], "skills": [...], "tactics": [...] }` to import only a subset (omitted arrays import all entries of that category).
4. Any keys you define in `tuning.json` (or in `manifest.json`'s `overrides` / `variants`) are **deep-merged** on top of the imported base: plain objects merge recursively, while arrays and primitives replace.
5. `extendsShared` and `sharedRefs` are stripped automatically during package resolution before strict v6 validation.

```json
{
  "extendsShared": true,
  "sharedRefs": {
    "units": ["ren", "kurumi", "manami", "simone", "sentinel", "arc_marksman"],
    "skills": ["ren_back_melee", "ren_dash_attack", "kurumi_aegis", "kurumi_interrupt", "manami_ranged", "manami_barrage", "simone_heal", "simone_vulnerability", "sentinel_cleave", "sentinel_slam", "lab_piercing_rail", "lab_mark_target"],
    "tactics": ["vanguard_shield", "flank_striker", "ranged_fire", "triage_support", "objective_push"]
  },
  "units": {
    "sentinel": { "maxHp": 1350 }
  }
}
```

### 3.1 Shared Ally Units (`units.*`, `team: "ally"`)

| Unit ID | Display / Frame | Role | HP / EN / BRK | SPD / WT / R(mm) | Auto (Type / Rng / Dmg / Brk / Iv) | Skills (`Q` / `E`) | Default Tactic |
| :--- | :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| `ren` | Ren (`KESTREL-01`) | `attacker` | 460 / 100 / 100 | 100 / 100 / 450 | `swing` 0.65m · 10 dmg · 3 brk · 36t | `ren_back_melee` / `ren_dash_attack` | `flank_striker` |
| `kurumi` | Kurumi (`BASTION-04`) | `defender` | 860 / 100 / 160 | 70 / 160 / 650 | `swing` 1.05m (150°) · 7 dmg · 6 brk · 40t | `kurumi_aegis` / `kurumi_interrupt` | `vanguard_shield` |
| `manami` | Manami (`VALKYRIE-07`) | `ranged` | 370 / 100 / 85 | 80 / 100 / 450 | `direct` 8.5m · 11 dmg · 3 brk · 40t | `manami_ranged` / `manami_barrage` | `ranged_fire` |
| `simone` | Simone (`SERAPH-09`) | `support` | 390 / 100 / 90 | 82 / 100 / 450 | `direct` 7.5m · 8 dmg · 3 brk · 44t | `simone_heal` / `simone_vulnerability` | `triage_support` |
| `vanguard_warden` | Warden (`BASTION-MK2`) | `warden` | 920 / 100 / 170 | 68 / 170 / 650 | `swing` 1.0m (150°) · 9 dmg · 7 brk · 42t | `lab_barrier_dome` / `kurumi_interrupt` | `vanguard_shield` |
| `arc_sniper` | Arc Sniper (`VALKYRIE-RAIL`) | `sniper` | 360 / 100 / 80 | 82 / 95 / 450 | `direct` 9.5m · 14 dmg · 4 brk · 44t | `lab_piercing_rail` / `lab_vortex_pull` | `ranged_fire` |
| `field_engineer` | Engineer (`SERAPH-ENG`) | `engineer` | 420 / 100 / 95 | 80 / 105 / 450 | `direct` 7.5m · 9 dmg · 3 brk · 42t | `lab_repair_field` / `lab_proximity_mine` | `triage_support` |
| `assault_striker` | Striker (`KESTREL-OD`) | `striker` | 490 / 100 / 110 | 102 / 105 / 450 | `swing` 0.7m · 12 dmg · 4 brk · 34t | `lab_overdrive_buff` / `lab_cleanse_surge` | `flank_striker` |
| `relay_beacon` | Relay Core (`RELAY-NODE`) | `vip_objective` | 1200 / 100 / 250 | 1 / 400 / 600 | `direct` 3.5m (`enemy_only`) · 4 dmg · 1 brk · 60t | `lab_barrier_dome` / `lab_cleanse_surge` | `hold_fire` |

### 3.2 Shared Enemy Units (`units.*`, `team: "enemy"`)

| Unit ID | Display / Frame | Role | HP / EN / BRK | SPD / WT / R(mm) | Auto (Type / Rng / Dmg / Brk / Iv) | Skills (`Q` / `E`) | AI Profile |
| :--- | :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| `sentinel` | Sentinel (`SENTINEL`) | `sentinel` | 1550 / 100 / 180 | 52 / 250 / 750 | `swing` 0.9m · 24 dmg · 8 brk · 48t | `sentinel_cleave` / `sentinel_slam` | Canonical sentinel AI |
| `mortar` | Mortar (`MORTAR`) | `mortar` | 650 / 100 / 105 | 40 / 150 / 550 | `direct` 13.0m · 16 dmg · 4 brk · 72t | `mortar_bomb` / `mortar_triple` | Canonical mortar AI |
| `hound` | Hound (`HOUND`) | `hound` | 430 / 100 / 90 | 105 / 100 / 450 | `swing` 0.6m · 13 dmg · 4 brk · 36t | `hound_dash` / `hound_bite` | Canonical hound AI |
| `breach_sapper` | Sapper (`SAPPER-01`) | `sapper` | 560 / 100 / 95 | 58 / 130 / 500 | `direct` 9.5m · 14 dmg · 5 brk · 58t | `lab_proximity_mine` / `lab_cripple_pulse` | `artillery` / `nearest` / pref 7.5m / `[Q,E]` |
| `siege_juggernaut` | Juggernaut (`GOLIATH-SIEGE`) | `boss` | 1900 / 100 / 220 | 48 / 280 / 750 | `swing` 0.95m · 26 dmg · 10 brk · 50t | `lab_piercing_rail` / `sentinel_slam` | `boss` / `threat` / `[E,Q]` |
| `arc_marksman` | Marksman (`WEAVER-SNIPER`) | `sniper` | 440 / 100 / 85 | 72 / 100 / 450 | `direct` 11.5m · 17 dmg · 5 brk · 54t | `lab_piercing_rail` / `lab_mark_target` | `ranged_sniper` / `backline` / pref 9.5m / kite 4.0m / `[Q,E]` |
| `flank_stalker` | Stalker (`MANTIS-FLANK`) | `flanker` | 450 / 100 / 90 | 108 / 95 / 450 | `swing` 0.65m · 14 dmg · 4 brk · 34t | `hound_dash` / `lab_cripple_pulse` | `flanker` / `lowest_hp` / `[Q,E]` |
| `warden_drone` | Warden Drone (`AEGIS-DRONE`) | `warden` | 520 / 100 / 100 | 74 / 110 / 450 | `direct` 7.5m · 10 dmg · 3 brk · 50t | `lab_barrier_dome` / `lab_repair_field` | `warden` / `threat` / pref 6.5m / `[Q,E]` |

### 3.3 Shared Skills (`skills.*`)

| Skill ID | Display Name | Kind | Target / Delivery | Range | Cost / CD / Init | Cast / Ch / Rec | Key Numbers |
| :--- | :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| `ren_back_melee` | Back Melee Attack | `positionalMelee` | `enemy` / `lunge` | 0.85m (+2.4m lunge) | 22 / 144t / 0 | 12 / 8 / 16 | Front 60/12, Flank 105/20, Rear 165/32, Rear KB 520 |
| `ren_dash_attack` | Dash Forward Attack | `dash` | `point` / `dash` | 3.5m | 16 / 180t / 0 | 8 / 20 / 12 | 65 dmg, 18 brk, KB 360, `dashStep: 175`, `hitRadius: 250` |
| `kurumi_aegis` | Aegis Bulwark | `aegis` | `point` / `aegis` | 3.6m (pulse 2.8m) | 18 (re 6) / 120t / 0 | 0 / 120 / 0 | 120° shield (`r=1150`), `70%` front dmg/brk, `55%` spd, max 3 charges |
| `kurumi_interrupt` | Counter-Bash | `interrupt` | `enemy` / `lunge` | 1.0m (+1.5m lunge) | 24 / 240t / 0 | 8 / 8 / 20 | 55 dmg, 48 brk, KB 520; `+15 dmg/+10 brk/+100 KB` per Aegis charge |
| `manami_ranged` | Single Target Ranged Attack | `damage` | `enemy` / `direct` | 10.0m | 24 / 160t / 0 | 28 / 12 / 16 | 135 dmg, 25 brk, spd 2500, splash 1.0m, obsDmg 35 |
| `manami_barrage` | Arcing Area Barrage | `area` | `point` / `arc` | 11.0m | 32 / 340t / 0 | 32 / 28 / 20 | 3 pulses `[4,16,28]` × 42 dmg / 9 brk, `r=1.8m`, obsDmg 35 |
| `simone_heal` | Heal Target | `heal` | `ally` / `direct` (`ally_only`) | 8.0m | 25 / 180t / 0 | 12 / 16 / 12 | 2 pulses `[4,16]` × 85 heal, splash 1.25m |
| `simone_vulnerability` | Increase Damage Taken | `vulnerability` | `enemy` / `direct` (`enemy_only`) | 8.5m | 25 / 320t / 0 | 16 / 8 / 12 | `vulnerable` `15000 bps` (`1.5×`) for 140t |
| `sentinel_cleave` | Frontal Cleave Attack | `cone` | `direction` / `wave` | 2.8m (eff 3.0m) | 20 / 260t / 60t | 52 / 12 / 24 | 90° cone, 145 dmg, 40 brk, KB 480, obsDmg 45 |
| `sentinel_slam` | Area Slam Attack | `selfArea` | `self` / `wave` | 2.6m (`r=2.6m`) | 30 / 400t / 180t | 68 / 12 / 32 | 115 dmg, 65 brk, KB 580, `minVictims: 2` |
| `mortar_bomb` | Arcing Area Bomb | `area` | `point` / `arc` | 15.0m | 22 / 260t / 100t | 64 / 12 / 20 | 160 dmg, 28 brk, `r=1.7m`, KB 360, obsDmg 45 |
| `mortar_triple` | Three Arcing Area Bombs | `area` | `point` / `arc` | 15.0m | 35 / 440t / 220t | 72 / 36 / 24 | 3 pulses `[4,20,36]` × 80 dmg / 16 brk, `r=1.5m` |
| `hound_dash` | Dash Forward Attack | `dash` | `point` / `dash` | 4.5m (max 5.0m) | 20 / 300t / 20t | 32 / 20 / 20 | 65 dmg, 20 brk, KB 260, `minGap: 1.2m` |
| `hound_bite` | Melee Bite Attack | `damage` | `enemy` / `lunge` | 0.8m (+1.2m lunge) | 18 / 200t / 160t | 24 / 8 / 16 | 70 dmg, 22 brk, KB 160 |
| `lab_barrier_dome` | Aegis Barrier Dome | `shield` | `point` / `instant` | 6.0m | 22 / 200t / 0 | 8 / 4 / 8 | `160` shield for 100t, `r=2.8m` |
| `lab_overdrive_buff` | Overdrive Surge | `buff` | `self` / `instant` | 0m | 20 / 180t / 0 | 4 / 4 / 6 | `haste` `13500 bps` (`1.35×` spd) for 100t, `r=2.5m` |
| `lab_cripple_pulse` | Cryo Slow Pulse | `debuff` | `point` / `arc` | 8.5m | 20 / 220t / 40t | 16 / 8 / 12 | `slow` `6000 bps` (`0.6×` spd) 80t + 35 dmg / 15 brk, `r=2.0m` |
| `lab_mark_target` | Breaker Mark | `debuff` | `enemy` / `direct` (`enemy_only`) | 10.5m | 18 / 200t / 40t | 14 / 6 / 10 | `marked` `14000 bps` (`1.4×` Break taken) 120t + 25 dmg / 18 brk |
| `lab_vortex_pull` | Gravity Vortex | `pull` | `point` / `arc` | 9.5m | 24 / 240t / 0 | 16 / 8 / 12 | Pulls `2.2m` toward center + 40 dmg / 20 brk, `r=2.6m` |
| `lab_piercing_rail` | Piercing Rail Beam | `line` | `direction` / `wave` | 11.0m | 28 / 220t / 0 | 24 / 8 / 16 | Width 0.9m, 125 dmg, 32 brk, obsDmg 60, `pierceCover & pierceUnits` |
| `lab_proximity_mine` | Thermal Minefield | `placeHazard` | `point` / `arc` | 9.0m | 24 / 240t / 0 | 14 / 6 / 10 | `r=1.8m`, 10t telegraph, 100t active, 20t pulse: 35 dmg / 14 brk + `slow` `7000` (30t), KB 100, `enemy` |
| `lab_cleanse_surge` | Purify Pulse | `cleanse` | `point` / `instant` | 6.5m | 18 / 180t / 0 | 6 / 4 / 6 | Removes debuffs, `-60` Break, `+55` heal, `r=2.6m` |
| `lab_repair_field` | Nano Repair Field | `areaHeal` | `point` / `arc` | 8.5m | 26 / 220t / 0 | 12 / 12 / 10 | 2 pulses `[4,12]` × 75 heal + `50` shield (60t), `r=2.6m` |

### 3.4 Shared Tactics (`tactics.*`)

| Tactic ID | Position Mode | Preferred Gap | Target Priority | Q / E Min EN | Heal Thresh | Interrupt Cast Only |
| :--- | :--- | :---: | :--- | :---: | :---: | :---: |
| `vanguard_shield` | `advance_front` | 600 mm | `threat_to_allies` | 14 / 24 | 75% | `true` |
| `flank_striker` | `flank_sides` | 500 mm | `broken_then_nearest` | 22 / 16 | 75% | `false` |
| `ranged_fire` | `ranged_line` | 6800 mm | `backline_first` | 24 / 40 | 75% | `false` |
| `triage_support` | `follow_frontline` | 5800 mm | `nearest` | 25 / 25 | 75% | `false` |
| `aggressive` | `advance_front` | 600 mm | `lowest_hp` | 14 / 16 | 65% | `false` |
| `defensive_hold` | `hold_ground` | 0 mm | `nearest` | 14 / 24 | 80% | `true` |
| `hold_fire` | `hold_ground` | 0 mm | `nearest` | Q/E disabled | 70% | `true` |
| `objective_push` | `objective` | 1000 mm | `nearest` | 15 / 20 | 75% | `false` |

### 3.5 Shared Visual Presets (`visuals.*`)

| Preset Keys | 3D Model (`.glb`) | Portrait / Role Icon | Accent Color |
| :--- | :--- | :--- | :--- |
| `ren`, `assault_striker` | `/assets/models/kestrel_01.glb` | `/assets/pilots/ren.png` · `role_attack.png` | `#38bdf8` |
| `kurumi`, `vanguard_warden` | `/assets/models/bastion_04.glb` | `/assets/pilots/kurumi.png` · `role_defense.png` | `#f59e0b` |
| `manami`, `arc_sniper` | `/assets/models/valkyrie_07.glb` | `/assets/pilots/manami.png` · `role_ranged.png` | `#a855f7` / `#818cf8` |
| `simone`, `field_engineer` | `/assets/models/seraph_09.glb` | `/assets/pilots/simone.png` · `role_support.png` | `#10b981` / `#34d399` |
| `relay_beacon` | `/assets/models/seraph_09.glb` | *(no portrait)* · `role_support.png` | `#22d3ee` |
| `sentinel`, `siege_juggernaut` | `/assets/models/goliath.glb` | — | `#ef4444` / `#dc2626` |
| `mortar`, `breach_sapper` | `/assets/models/weaver_mortar.glb` | — | `#f97316` / `#fb923c` |
| `hound`, `flank_stalker` | `/assets/models/razor_mantis.glb` | — | `#ec4899` / `#f43f5e` |
| `arc_marksman`, `warden_drone` | `/assets/models/weaver_sniper.glb` | — | `#c084fc` / `#eab308` |

---

## 4. Complete Skill Primitives Reference (All 18 `SkillKind`s)

### 4.1 Common Required Fields on Every `SkillConfig`
`displayName`, `kind`, `target` (`"enemy"|"ally"|"point"|"direction"|"self"`), `trajectory` (`"ground"|"direct"|"arc"|"none"`), `range` (`0..100000`), `energy` (`0..100000`), `cooldownTicks` (`1..6000`), `initialReadyTick` (`0..6000`), `castTicks` (`0..600`), `channelTicks` (`1..600`), `recoverTicks` (`0..600`), `pulseTicks` (empty `[]` for `aegis`/`dash`; strictly increasing 1-based ints in `[1, channelTicks]` for all other kinds; exactly 1 pulse for `lunge`), `knockbackMm` (`0..1500`), `castPushbackTicks` (`0..30`), `delivery`.

### 4.2 Delivery Types (`delivery`)

| `delivery.type` | Required Fields | Constraints & Behavior |
| :--- | :--- | :--- |
| `swing` | `travelTicks` (`1..4`), `activeTicks` (`1..4`), `obstacleDamage` (`1..1000`, `0` ok on v6 support) | `travelTicks + activeTicks <= 5`. Sweeps a frontal cone zone. |
| `lunge` | `stepMm` (`1..10000`), `travelTicks` (`1..4`), `activeTicks` (`1..4`), `obstacleDamage` (`1..1000`) | Steps forward up to `pulseTicks[0]` ticks (`legalGap = range + stepMm * pulseTicks[0]`), then spawns a 90° cone zone. `pulseTicks` must have length `1`. |
| `wave` | `travelTicks` (`1..4`), `activeTicks` (`1..4`), `obstacleDamage` (`1..1000`, `0` ok on v6 support) | Spawns a timed cone, circle, or capsule (`line`) active zone. |
| `direct` | `speedMmPerTick` (`1..10000`), `radius` (`1..min(500, directGroundHeight-1)`), `filter` (`all_bodies\|ally_only\|enemy_only`), `splashRadius` (`radius..5000`), `obstacleDamage` (`0..1000`) | 3D linear projectile starting at `elevationMm + directGroundHeight`; slopes toward target elevation in v6. |
| `arc` | `speedMmPerTick` (`1..10000`) | Parabolic projectile peaking at `arcHeight` (`4000 mm`); clears high walls below its arc. |
| `dash` | *(none)* | Moves `dashStep` mm/tick during `channelTicks`, hitting enemies along the swept capsule once per cast. |
| `aegis` | *(none)* | Runs in the parallel `aura` lane (`castTicks: 0`, `recoverTicks: 0`, `pulseTicks: []`). |
| `instant` *(v6)* | *(none)* | Applies immediately on each pulse tick at the target unit/point/circle (no projectile flight). |

### 4.3 All 18 `SkillKind`s (10 Canonical + 8 Lab v6 Primitives)

| # | `kind` | Origin | Required Extra Fields | Optional Fields | Valid `target` | Delivery Notes & Gameplay Behavior |
| :-: | :--- | :---: | :--- | :--- | :--- | :--- |
| 1 | `positionalMelee` | Canon | `damage`, `break`, `flankDamage`, `flankBreak`, `rearDamage`, `rearBreak` | `rearKnockbackMm`, `rearCastPushbackTicks` | `enemy` | Uses `front`/`flank`/`rear` damage, Break, KB & cast pushback based on target facing. |
| 2 | `dash` | Canon | `damage`, `break`, `dashStep` (`1..2000`), `maxDisplacement`, `minGap` (`<=range`), `hitRadius` | — | `point` | `delivery: dash`, `pulseTicks: []`, `dashStep * channelTicks >= maxDisplacement`. Sweeps capsule hitting enemies once each. |
| 3 | `aegis` | Canon | `pulseRange`, `shieldRadius` (`200..5000`), `shieldHeight` (`200..5000`), `coneDegrees` (`120`), `reorientEnergy`, `reorientCooldownTicks`, `activationThreat`, `pulseThreat`, `pulseIntervalTicks`, `damage`, `break`, `obstacleDamage`, `moveSpeedBps`, `frontDamageBps`, `frontBreakBps`, `blockReduceECooldownTicks`, `maxAegisCharges` (`1..10`) | — | `point` (or `self` cast) | `delivery: aegis`, `castTicks: 0`, `recoverTicks: 0`, `pulseTicks: []`. 360° initial taunt burst + 120° sustained directional taunt/shield + periodic kinetic cone pulse; re-orientable mid-channel. |
| 4 | `interrupt` | Canon | `damage`, `break` | `chargeBonusDamage`, `chargeBonusBreak`, `chargeBonusKnockbackMm` | `enemy` | Deals damage/Break (consuming `aegisCharges` for bonuses) and immediately interrupts active `cast`/`channel` and `aura` if victim survives and is not Broken. |
| 5 | `damage` | Canon | `damage`, `break` | — | `enemy` (or `point`/`direction` in v6) | Standard single-target or projectile damage + Break hit. |
| 6 | `area` | Canon | `damage`, `break`, `radius`, `obstacleDamage` | — | `point` | Ground-targeted circular AoE (typically `arc` delivery); damages units and destructible obstacles in radius. |
| 7 | `heal` | Canon | `heal` (`1..100000`) | — | `ally` | Restores HP to allied target (scales with caster's `empower`/`weaken` in v6); generates `ceil(heal / healThreatDivisor)` global threat. |
| 8 | `vulnerability` | Canon | `durationTicks`, `magnitudeBps` (`1..50000`) | — | `enemy` | Applies `vulnerable` status multiplying incoming damage (e.g. `15000` = `1.5×`). |
| 9 | `cone` | Canon | `damage`, `break`, `coneDegrees` (`90\|120\|150` in v6), `effectRange` | — | `direction` | Locks heading at cast start; sweeps cone of `effectRange` via `wave` delivery. |
| 10 | `selfArea` | Canon | `damage`, `break`, `radius`, `minVictims` (`1..12`) | — | `self` | Centered on caster; enemy AI requires `>= minVictims` enemies in range with ground LOS before casting. |
| 11 | `shield` | **v6** | `shieldAmount` (`1..100000`), `durationTicks` (`1..6000`) | `radius` | `self`, `ally`, `point` | Grants temporary damage-absorbing shield pool (`shieldHp`) to caster, single ally, or all allies within `radius`. |
| 12 | `buff` | **v6** | `statusId` (`haste\|fortify\|empower`), `magnitudeBps` (`1000..50000`), `durationTicks` | `radius` | `self`, `ally`, `point` | Applies a positive status to caster, ally, or allies in `radius`. |
| 13 | `debuff` | **v6** | `statusId` (`slow\|weaken\|vulnerable\|marked`), `magnitudeBps` (`1000..50000`), `durationTicks` | `damage`, `break`, `radius`, `obstacleDamage` | `enemy`, `point` | Applies a negative status (with optional damage/Break/AoE radius) to enemy target(s). |
| 14 | `pull` | **v6** | `pullMm` (`100..10000`) | `damage`, `break`, `radius` | `enemy`, `point`, `self` | Pulls affected enemy(s) toward impact center (or toward caster if `target: "self"` OR when aimed directly onto a victim's body within `< 150 mm` so on-body vortex casts reliably pull enemies toward the caster), weight-scaled by `baseWeight / victim.weight`, stopping at obstacles/cliffs/bodies. |
| 15 | `line` | **v6** | `lineWidthMm` (`100..6000`), `damage`, `break` | `obstacleDamage`, `pierceCover`, `pierceUnits` | `direction`, `point`, `enemy` | **Requires `delivery.type: "wave"` or `"direct"`.** Resolves as an exact capsule beam of width `lineWidthMm` and length `range`. When `pierceCover !== true`, the beam truncates at the first intact obstacle it intersects (applying `obstacleDamage`). When `pierceUnits === false`, hits only the nearest intersected unit along the beam axis; when `pierceUnits !== false`, pierces all units in the corridor. |
| 16 | `placeHazard` | **v6** | `radius` (`200..10000`), `durationTicks` (`10..6000`), `pulseIntervalTicks` (`1..600`), `damage`, `break` | `telegraphTicks`, `statusId` (`slow\|weaken\|vulnerable\|marked`), `statusDurationTicks`, `statusMagnitudeBps`, `affectsTeams` (`enemy\|ally\|all`) | `point`, `self` | Spawns a persistent `DynamicHazardState` at target point (after `instant` or `arc` arrival). Arms after `telegraphTicks`, pulses every `pulseIntervalTicks` for `durationTicks`, applying damage, Break, optional debuff, and `knockbackMm`. |
| 17 | `cleanse` | **v6** | *(none)* | `breakCleanse`, `heal`, `radius` | `self`, `ally`, `point` | Strips all active `vulnerable`, `slow`, `weaken`, and `marked` debuffs (does not clear `broken`); optionally lowers current Break gauge (if not Broken) and heals. |
| 18 | `areaHeal` | **v6** | `radius` (`100..10000`), `heal` (`1..100000`) | `shieldAmount`, `durationTicks` | `point`, `self` | Heals all living allies within `radius` (and optionally grants a temporary shield if both `shieldAmount > 0` and `durationTicks > 0`). |

---

## 5. Statuses & Shields

| Status / Pool | Category | Direction (`magnitudeBps`) | Exact Effect & Stacking |
| :--- | :--- | :--- | :--- |
| `broken` | Hard CC | `brokenDamageBps` (default `15000`) | Stuns unit (blocks orders, skills, movement, autos), cancels active skills/auras/queue, amplifies incoming damage (`1.5×`) & knockback (`1.5×`). Not removable by `cleanse`. |
| `vulnerable` | Debuff | `> 10000` (e.g., `15000` = `+50%`) | Multiplies incoming HP damage. Cleansable. |
| `haste` | Buff | `> 10000` (e.g., `13500` = `+35%`) | Multiplies movement speed. Combines multiplicatively with `slow`: `max(2000, round(haste * slow / 10000))`. |
| `fortify` | Buff | `< 10000` (e.g., `7500` = `-25%` dmg taken) | Multiplies incoming HP damage taken (`getIncomingDamageBps`). |
| `empower` | Buff | `> 10000` (e.g., `12500` = `+25%`) | Multiplies outgoing damage **and** outgoing healing in v6. Combines multiplicatively with `weaken`: `max(1000, round(empower * weaken / 10000))`. |
| `slow` | Debuff | `< 10000` (e.g., `6000` = `-40%` speed) | Multiplies movement speed. Cleansable. |
| `weaken` | Debuff | `< 10000` (e.g., `7500` = `-25%` dmg/heal) | Multiplies outgoing damage and healing. Cleansable. |
| `marked` | Debuff | `> 10000` (e.g., `14000` = `+40%` Break) | Multiplies incoming Break damage (`getIncomingBreakBps`). Cleansable. |
| **Shield** (`shieldHp`) | Temp HP Pool | Integer HP (`shieldAmount`) | Not a `StatusId` entry; tracked on unit as `shieldHp` / `shieldUntilTick`. Absorbs raw damage (attacks & hazards) before HP; does **not** block Break buildup. Reapplying sets `shieldHp = max(cur, new)` and `shieldUntilTick = max(cur, tick + duration)`. |

**Status Refresh Rule:** Reapplying the same `StatusId` extends `untilTick = max(existing.untilTick, tick + durationTicks)` and updates `magnitudeBps` and `sourceId`.

**Exact v6 Damage Multiplier Pipeline:**
```text
extraMultBps = max(1000, floor((outgoingBps * fortifyBps * highGroundBps) / 10000^2))
finalDamage  = max(1, floor((baseDmg * coverBps * brokenBps * vulnBps * extraMultBps) / 10000^4))
```

---

## 6. Greybox Terrain Catalog (`scenario.json`)

### 6.1 Obstacles (`obstacles[]`, max `48`)
Fields: `id`, `kind` (`"low" | "high"`), `minX`, `maxX`, `minZ`, `maxZ`, `height` (`>= maxUnitRadius`, up to `20000`), `maxHp` (`0` = indestructible; `1..100000` = destructible).
- **Non-overlapping:** Obstacles must not overlap each other.
- **Cover Mitigation:** `low` obstacles whose `height < directGroundHeight - projectile.radius` (default `< 875 mm`) allow direct `all_bodies` shots to pass over them while applying `coverDamageBps` (`7000` = `-30%` damage) and tagging `coveredBy`.
- **Wall Blocking & Arcing:** `high` obstacles (and tall `low` obstacles) block ground LOS and direct shots. `arc` projectiles clear `high` walls whenever their parabolic height stays strictly above `obs.height` across the wall span (tagging `arcOverWalls`).

### 6.2 Platforms & Ramps (`platforms[]`, `ramps[]`, max `32` each)
- **Platform:** `{ id, minX, maxX, minZ, maxZ, elevationMm (200..6000), label? }` (non-overlapping with other platforms).
- **Ramp:** `{ id, minX, maxX, minZ, maxZ, fromElevationMm (0..6000), toElevationMm (0..6000, != from), axis ("x"|"z"), ascendingDir (1|-1), label? }` (non-overlapping with other ramps).
- **Elevation Sampling:** Ramps take priority over platforms and linearly interpolate elevation along `axis` (`ascendingDir: 1` rises from `min` to `max`; `-1` rises from `max` to `min`). Ground outside platforms/ramps is `0 mm`.
- **Cliff Blocking:** Movement, dashes, lunges, and knockback/pulls reject any step where `|elev(b) - elev(a)| > maxStepHeightMm` (default `450 mm`). Pathfinding automatically inserts waypoints at ramp entries/exits and platform corners.
- **3D Elevated LOS, Platform Obstacles & Vertical Reach:**
  - Direct shots launch from `elevationMm + directGroundHeight` and slope toward target elevation (including ground-point casts, which sample `getGroundElevationAt(aim) + directGroundHeight`).
  - Obstacles placed atop platforms/ramps inherit their center base elevation `obsBaseY` for both 3D projectile AABB collision (`[obsBaseY, obsBaseY + height]`), low-cover graze checks, and 3D battlefield rendering.
  - Melee attacks (`swing`/`lunge`) and ground-plane zones (`cone`, `selfArea`, `aegis`, non-`line` ground `wave`) enforce a vertical elevation reach cap of `max(900, maxStepHeightMm * 2)` (`900 mm` default), preventing ground units from melee-hitting targets atop sheer cliffs.
  - If `attackerElev - targetElev >= highGroundThresholdMm` (`500 mm`), attacks gain `highGroundDamageBps` (`+15%`) and direct basic attacks gain `highGroundRangeBonusMm` (`+1.0 m`).
  - Enemy `ranged_sniper` and `artillery` profiles hold elevated ground (`elevationMm > 0`) whenever they already have an eligible shot instead of stepping off the platform.

### 6.3 Terrain Zones (`terrainZones[]`, max `48`)
All zones specify `id`, `kind`, `shape` (`"rect"` with `minX, maxX, minZ, maxZ` OR `"circle"` with `x, z, radius: 200..30000`), and optional `label`.

| `kind` | Extra Required Fields | Optional Fields | Runtime Behavior |
| :--- | :--- | :--- | :--- |
| `slow` | `moveCostBps` (`2000..9999`) | `label` | Scales unit speed down while inside; Dijkstra pathfinding weights segments by `10000 / moveCostBps` so units route around mud/rubble when faster. |
| `boost` | `moveCostBps` (`10001..25000`) | `label` | Scales unit speed up while inside (e.g., `13500` = `+35%` speed); Dijkstra favors boost lanes. |
| `hazard` | `damagePerPulse`, `breakPerPulse`, `pulseIntervalTicks` (`1..600`), `initialDelayTicks` (`0..6000`), `activeDurationTicks` (`1..6000`), `inactiveDurationTicks` (`0..6000`), `telegraphTicks` (`0..600`), `affectsTeams` (`"all"\|"ally"\|"enemy"`) | `statusId` (`slow\|weaken\|vulnerable\|marked`), `statusDurationTicks`, `statusMagnitudeBps`, `knockbackMm` (`0..1500`), `activationTrigger` (`WaveTriggerConfig`), `label` | Cycles `idle` (`initialDelayTicks`) → `telegraph` (`telegraphTicks`, emits `hazard_telegraph`) → `active` (`activeDurationTicks`, pulses every `pulseIntervalTicks`) → `cooldown` (`inactiveDurationTicks`) → `telegraph`... When `activationTrigger` is set, starts in `dormant` phase until the trigger condition becomes true, then begins its cycle. Overlaps unit disks (`dist <= r + unit.radius`). Both static terrain hazards and `placeHazard` mines push victims radially outward from zone center when `knockbackMm > 0` (weight-scaled). |
| `capture` | *(none)* | `label` | Tracks `owner` (`none`, `ally`, `enemy`, `contested`), cumulatively increments `captureProgressTicks` (progress does not decay when vacated) while ally-controlled (or contested if `requireUncontested: false`, including inside `compound` objectives), and increments `breachProgressTicks` when enemy-only. |

---

## 7. Objectives & Waves

### 7.1 All 7 `ObjectiveConfig` Kinds (`scenario.json` -> `objective`)

Every objective requires `minimumSurvivingAllies` (`1..allies.length`). Falling below `minimumSurvivingAllies` causes immediate **Defeat**. Reaching `timeLimitTicks` without victory or defeat causes **Timeout**.

| `kind` | Required Fields | Optional Fields | Win / Fail Conditions |
| :--- | :--- | :--- | :--- |
| `eliminateAll` | `minimumSurvivingAllies` | `requireClearWaves` (default `true`) | **Win:** `0` living enemies AND (if `requireClearWaves !== false`) no pending/telegraphing enemy waves. |
| `defeatTargets` | `targetIds` (non-empty unit IDs, may include wave spawns), `minimumSurvivingAllies` | — | **Win:** Every unit in `targetIds` has spawned and died. |
| `captureZone` | `zoneIds` (non-empty `capture`-kind zone IDs), `holdTicks` (`1..36000`), `minimumSurvivingAllies` | `requireUncontested` (default `true`), `unitIds` (optional whitelist of unit IDs allowed to count for capture) | **Win:** Every zone in `zoneIds` reaches cumulative `captureProgressTicks >= holdTicks` (works identically standalone or inside `compound`; conflicting `requireUncontested` across compound sub-objectives on the same `zoneId` is rejected by validation). |
| `defendTarget` | `surviveTicks` (`1..36000`), `minimumSurvivingAllies`, AND at least one of `targetUnitId` or `zoneId` (`capture`-kind zone) | `breachTicks` (default `50`), `requireClearWaves` (default `false`) | **Win:** `tick >= surviveTicks` (and if `requireClearWaves: true`, all enemies & enemy waves cleared). **Fail:** `targetUnitId` dies OR `zoneId` reaches `breachProgressTicks >= breachTicks`. |
| `survive` | `surviveTicks` (`1..36000`), `minimumSurvivingAllies` | — | **Win:** `tick >= surviveTicks` with enough allies alive. |
| `destroyObstacles` | `obstacleIds` (non-empty **destructible** `maxHp > 0` obstacle IDs), `minimumSurvivingAllies` | — | **Win:** Every obstacle in `obstacleIds` is destroyed. Indestructible (`maxHp: 0`) obstacle references are rejected by validation. |
| `compound` | `mode` (`"all" \| "any"`), `subObjectives` (non-empty array, max nesting depth `2`), `minimumSurvivingAllies` | — | **mode `"all"`:** Win when all sub-objectives complete; fail if any fails. **mode `"any"`:** Win when any sub-objective completes; fail if all fail. |

### 7.2 Waves & All 7 `WaveTriggerConfig` Kinds (`scenario.json` -> `waves[]`)

Each wave entry: `{ id, label?, trigger, telegraphTicks? (0..600), spawns: SpawnConfig[] (1..16) }`.

| `trigger.kind` | Fields | Fires When |
| :--- | :--- | :--- |
| `tick` | `atTick` (`1..36000`) | `tick >= atTick` |
| `enemies_remaining` | `count` (`0..24`) | Living enemies `<= count` |
| `unit_dead` | `unitId` | Referenced unit is dead |
| `unit_hp_pct` | `unitId`, `maxBps` (`0..10000`) | Referenced unit is dead or `hp / maxHp <= maxBps / 10000` |
| `zone_entered` | `zoneId`, `team` (`"ally"\|"enemy"`), optional `unitIds` | Any living unit of `team` (whose `id` is in `unitIds` when specified) overlaps `zoneId` |
| `obstacle_destroyed` | `obstacleId` | Referenced obstacle is destroyed |
| `objective_progress` | `minPct` (`1..100`) | Current `objectiveState.progressPct >= minPct` |

**Wave Spawn Semantics:**
- When triggered with `telegraphTicks > 0`, wave status becomes `telegraphing`, emits `wave_telegraph`, and spawns at `triggeredTick + telegraphTicks`.
- **Safe Placement:** If a spawn coordinate is occupied by a solid body or obstacle, the engine runs a deterministic 6-ring spiral search (`600 mm` steps) to place the unit legally without overlapping.
- **Skill Cooldowns:** Wave-spawned units offset their `initialReadyTick` from their actual spawn tick (`nextTick + skill.initialReadyTick`).
- Wave spawns can include **allies** (reinforcements) or **enemies**.

---

## 8. Enemy AI Profiles & Allied Tactics

### 8.1 Enemy `aiProfile` (`UnitAiProfile`, v6 optional)

Enemies without `aiProfile` use canonical role AI (`sentinel`, `mortar`, `hound`) or the v6 generic skill dispatcher. Adding `aiProfile` unlocks full behavioral customization:

| Field | Values / Domain | Behavior |
| :--- | :--- | :--- |
| `behavior` *(required)* | `melee_bruiser`, `flanker`, `ranged_sniper`, `artillery`, `warden`, `objective_hunter`, `boss`, `sentinel`, `mortar`, `hound` | Drives movement & role identity. Notably `objective_hunter` marches toward `targetZoneId` whenever not forced-taunted by Aegis. |
| `aggroMode` | `threat` (default), `nearest`, `lowest_hp`, `backline`, `vip_target` | Target selection when not forced-taunted. `backline` prioritizes supports/healers, then ranged, then melee. `vip_target` locks onto `targetUnitId` while alive. |
| `preferredRangeMm` | `0..50000` | Desired engagement gap (`min(auto.range - 150, preferredRangeMm)`). |
| `kiteGapMm` | `0..50000` | If target closes below `kiteGapMm`, enemy kites back toward `preferredRangeMm` (or `kiteGapMm + 1500`). |
| `targetUnitId` | Unit ID (validated against scenario + wave spawns) | VIP unit targeted by `aggroMode: "vip_target"`. Can be overridden per-spawn via `SpawnConfig.aiProfile`. |
| `targetZoneId` | Zone ID (validated against scenario zones) | Capture/defense zone pursued by `behavior: "objective_hunter"`. Can be overridden per-spawn via `SpawnConfig.aiProfile`. |
| `skillPriority` | Array of 1–2 slots, e.g. `["Q", "E"]` or `["E", "Q"]` | Order in which the v6 generic enemy skill dispatcher evaluates ready skills (default `["E", "Q"]`). |

### 8.2 Allied `TacticProfile` (`tuning.json` -> `tactics.<tacticId>`)

Used by **Team Auto Mode** and `aiControlled: true` allies (respecting a `50`-tick grace window after manual player orders):

| Field | Domain / Enum | Notes |
| :--- | :--- | :--- |
| `displayName`, `description` | `1..64` / `1..200` chars | Displayed in HUD tactic selector |
| `decisionIntervalTicks` | `5..40` | Re-evaluation cadence (e.g. `10` = `1.0 s`) |
| `positionMode` | `advance_front`, `flank_sides`, `ranged_line`, `follow_frontline`, `hold_ground`, `objective` *(v6)* | Arena- and orientation-agnostic in v6 (works across wide arenas, East-to-West, and 360° central layouts). `objective` stays inside incomplete `capture` zones until `holdTicks` is met, advances to attack `destroyObstacles` targets, and protects `defendTarget` VIPs/zones. |
| `preferredGapMm` | `0..12000` | Target spacing for movement modes |
| `targetPriority` | `nearest`, `lowest_hp`, `broken_then_nearest`, `backline_first`, `threat_to_allies` | Enemy ranking order for skills and focus |
| `useQ`, `useE` | boolean | Enable/disable automatic Q/E skill casting |
| `qMinEnergy`, `eMinEnergy` | `0..100` | Minimum Energy threshold before spending Q/E |
| `healHpThresholdBps` | `0..10000` | HP% threshold to trigger `heal`/`areaHeal` skills |
| `interruptOnlyOnCast` | boolean | When `true`, saves `interrupt` skills for enemy casts/channels (or when `aegisCharges >= 2`) |
| `dodgeTelegraphs` | boolean | Schema flag reserved for telegraph avoidance tuning |
