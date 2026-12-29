# Level Design Specification — `assault_iron_causeway` (`tactical-lab-v6`)

- **Designer:** Independent Level Designer — Assault (AGY Neon High, conversation `c81397ea-739b-45df-9806-e3cc6c87f105`)
- **Creative Keyword:** `assault`
- **Target Ruleset:** `tactical-lab-v6` (`schemaVersion: 6`, `assetLibraryVersion: 1`)

## 1. Level Identity & Core Tactical Question
- **Level ID:** `assault_iron_causeway`
- **Display Name & Subtitle:** **Iron Causeway Breach** — *Shatter the turbine blast gate or storm the elevated catwalk to seize the Citadel Command Deck*
- **Category:** `assault`
- **Tags:** `["assault", "high_ground", "destructible_cover", "hazards", "compound_objective", "reactive_waves", "boost_slow"]`
- **Time Limit:** `1500` ticks (`150.0` sim s)
- **Core Tactical Question:** Crack a three-lane fortified spillway — either blow open the Armored Blast Gate (`obs_blast_gate`, 260 HP) with Thermite & Piercing Rail to carve a direct kill-lane (fighting Coolant Runoff, weaponizing `zone_vent_courtyard`, and countering `wave_breach_alarm`), OR bypass via the high-speed North Slipstream Catwalk (`zone_north_slipstream` -> `plat_north_catwalk`) to take High Ground from the elevated Marksman before descending behind the Bastion Commander!

## 2. Arena & Terrain (`24000 x 16000`)
- **Platforms:** `plat_north_catwalk` (`x:[9000..16500], z:[500..4000], elev:1000`), `plat_se_battery` (`x:[19500..23500], z:[10500..15500], elev:1000`).
- **Ramps:** `ramp_north_west` (`x:[6500..9000], z:[1000..3500], 0->1000, x, +1`), `ramp_north_east` (`x:[16500..19000], z:[1000..3500], 0->1000, x, -1`), `ramp_se_ascent` (`x:[17000..19500], z:[11500..14000], 0->1000, x, +1`).
- **Obstacles:** `obs_west_cover_n` (low `x:[4800..5600], z:[5200..7000], h:800, maxHp:240`), `obs_west_cover_s` (low `x:[4800..5600], z:[9400..11200], h:800, maxHp:240`), `obs_catwalk_cover` (low `x:[12600..13400], z:[2400..3800], h:800, maxHp:200`), `obs_wall_north` (high `x:[11200..12400], z:[4200..6500], h:2600, maxHp:0`), `obs_blast_gate` (high `x:[11400..12200], z:[6600..9400], h:2200, maxHp:260`), `obs_wall_south` (high `x:[11200..12400], z:[9500..12400], h:2600, maxHp:0`), `obs_south_bulkhead` (low `x:[11400..12200], z:[12600..13800], h:800, maxHp:180`), `obs_court_bunker_n` (low `x:[15600..16400], z:[5000..6800], h:800, maxHp:220`), `obs_court_bunker_s` (low `x:[15600..16400], z:[9200..11000], h:800, maxHp:220`), `obs_battery_parapet` (low `x:[20600..22600], z:[10600..11200], h:800, maxHp:180`).
- **Terrain Zones:** `zone_north_slipstream` (boost rect `x:[5500..9000], z:[1200..3400], moveCostBps:13500`), `zone_causeway_sludge` (slow rect `x:[8000..11100], z:[6400..9600], moveCostBps:6500`), `zone_vent_courtyard` (hazard circle `(14000,8000) r:1700`, init 40, tele 30, act 30, cd 70, pulse 15, dmg 42, brk 18, kb 180, status `vulnerable` 12500/40t, teams `all`), `zone_trench_vent` (hazard circle `(13800,14400) r:1400`, init 90, tele 30, act 30, cd 80, pulse 15, dmg 38, brk 16, kb 150, status `slow` 6500/40t, teams `all`), `zone_command_deck` (capture rect `x:[18200..21600], z:[6000..9400]`).
- **Anchors:** `@west_cover_n` `(4000,6100)`, `@west_cover_s` `(4000,10300)`, `@slipstream_entry` `(6200,2200)`, `@catwalk_mid` `(11800,1600)`, `@catwalk_overlook` `(15000,2200)`, `@catwalk_exit` `(19600,2200)`, `@gate_breach_west` `(11000,8000)`, `@gate_breach_east` `(12600,8000)`, `@vent_courtyard` `(14000,8000)`, `@trench_entry` `(10400,14800)`, `@vent_trench` `(13800,14400)`, `@se_ramp_foot` `(16600,12800)`, `@se_battery_top` `(20800,13000)`, `@court_bunker_n` `(17200,5800)`, `@command_deck` `(19800,7700)`.

## 3. Objective
`compound` (`mode: "all"`, `minimumSurvivingAllies: 2`):
1. `defeatTargets`: `targetIds: ["enemy_bastion_cmdr"]`, `minimumSurvivingAllies: 2`
2. `captureZone`: `zoneIds: ["zone_command_deck"]`, `holdTicks: 140`, `requireUncontested: true`, `minimumSurvivingAllies: 2`

## 4. Squad (4 Playable Pilots)
- `ally_kurumi` (`kurumi`, `(3400,6200)`, East, tactic `vanguard_assault`: `positionMode: "objective"`, `preferredGapMm: 800`, `targetPriority: "threat_to_allies"`, `interruptOnlyOnCast: true`)
- `ally_ren` (`ren`, `(3000,3800)`, East, tactic `flank_striker`)
- `ally_sniper` (`arc_sniper`, `(2400,8200)`, East, tactic `ranged_fire`)
- `ally_breacher` (`assault_engineer`: 430 HP, 95 BRK, spd 82, wt 105, `Pulse Carbine`, `autoHeal` Field Med-Drone range 7000 heal 22 thresholdBps 7500, Q `lab_repair_field`, E `breach_thermite_charge` [area arc range 9500 rad 2000 cost 24 cd 220 cast 16 ch 8 rec 12 pulse [4] dmg 55 brk 26 kb 220 push 4 obsDmg 180], `(2600,10200)`, East, tactic `triage_support`)

## 5. Enemies & Waves
- Custom Boss `bastion_commander`: 1750 HP, 200 BRK, r 750, h 1500, wt 260, spd 50, leash 5000, `Siege Hammer` swing (950 range, 50t, 24 dmg, 9 brk, 220 kb, 4 push, 30 obsDmg), Q `sentinel_cleave`, E `bastion_shock_slam` (`selfArea` r 2800 minVictims 1 cost 28 cd 340 init 140 cast 64 ch 12 rec 30 pulse [4] dmg 120 brk 60 kb 560 push 10 obsDmg 45), `aiProfile: { behavior: "boss", aggroMode: "threat", skillPriority: ["E","Q"] }`.
- Initial: `enemy_hound_patrol` (`hound` leash 0 `(9400,13400)`), `enemy_marksman_catwalk` (`catwalk_marksman` / `arc_marksman` leash 3200 `(14400,2200)`), `enemy_sapper_trench` (`trench_sapper` / `breach_sapper` leash 4500 `(15800,14400)`), `enemy_mortar_battery` (`battery_mortar` / `mortar` leash 2200 `(21400,13000)`), `enemy_bastion_cmdr` (`bastion_commander` `(18400,8000)`), `enemy_warden_1` (`bastion_warden` / `warden_drone` leash 5500 `(21200,7600)`).
- Waves:
  1. `wave_breach_alarm`: `obstacle_destroyed(obs_blast_gate)`, `telegraphTicks: 30` -> `enemy_breach_stalker_1` `(19600,4800)`, `enemy_breach_hound_1` `(18000,10600)`
  2. `wave_catwalk_scramble`: `zone_entered(zone_north_slipstream, ally)`, `telegraphTicks: 35` -> `enemy_catwalk_stalker_1` `(19600,2200)`, `enemy_catwalk_marksman_2` `(22200,4600)`
  3. `wave_citadel_reserve`: `objective_progress(minPct: 45)`, `telegraphTicks: 40` -> `enemy_reserve_hunter` (`hound`, `(22800,6200)`, spawn `aiProfile: objective_hunter -> zone_command_deck`), `enemy_reserve_sapper` (`trench_sapper`, `(22800,9200)`, spawn `aiProfile: objective_hunter -> zone_command_deck, preferredRangeMm: 5000`)

## 6. Strategies & Variants
- Strategy A (`strat_a_breach`): Hammer & Vent Center Blast-Gate Breach (blow `obs_blast_gate`, pull into `zone_vent_courtyard`, Counter-Bash boss, hold deck).
- Strategy B (`strat_b_catwalk`): High-Ground Thunder North Slipstream Catwalk Seizure (leave gate intact, seize `plat_north_catwalk`, rain high-ground fire, dive Warden + Boss, hold deck).
- Variants: `fortified` (gate 420 HP, boss 2050 HP, courtyard vent rest 45t, reserve telegraph 25t) and `rapid_assault` (timeLimit 1000t, slipstream 15000 bps, gate 180 HP, holdTicks 100).
