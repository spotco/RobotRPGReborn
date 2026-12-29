# Level Design Specification: Bastion Causeway (`defense_bastion_causeway`)

- **Designer:** Independent Level Designer — Defense (AGY Neon High, conversation `58661fa0-f8ca-49b3-a525-679655e0cc07`)
- **Creative Keyword:** `defense`
- **Target Ruleset:** `tactical-lab-v6` (`schemaVersion: 6`, `assetLibraryVersion: 1`)

## 1. Level Identity & Core Tactical Question
- **Level ID:** `defense_bastion_causeway`
- **Display Name & Subtitle:** **Bastion Causeway** — *Hold the Twin-Ramp Citadel Against a Converging Multi-Vector Siege*
- **Category:** `defense`
- **Tags:** `["defense", "vip_escort", "high_ground", "multi_lane", "destructible_cover", "waves", "hazards", "combo_terrain"]`
- **Time Limit:** `1100` ticks (`110.0` sim s)
- **Core Tactical Question:** Hold an elevated three-ramp citadel (`plat_citadel` `1000mm`) and its Relay Core (`ally_relay_core`, `zone_core_sanctum`, `breachTicks: 60`) against simultaneous frontal bruisers, flanking Sanctum-breachers, and ridge-mounted siege artillery — OR split off a fast strike element down the northern boost rail (`zone_north_boost`) to decapitate the enemy artillery ridge (`plat_west_ridge` `800mm`) before the pincer collapses defenses.

## 2. Arena & Terrain (`24000 x 16000`)
- **Platforms:** `plat_citadel` (`x:[15000..23600], z:[4000..12000], elev:1000`), `plat_west_ridge` (`x:[2400..6000], z:[10800..14200], elev:800`).
- **Ramps:** `ramp_west_main` (`x:[12400..15000], z:[6800..9200], 0->1000, x, +1`), `ramp_north_flank` (`x:[16800..19000], z:[2000..4000], 0->1000, z, +1`), `ramp_south_flank` (`x:[16800..19000], z:[12000..14000], 0->1000, z, -1`), `ramp_west_ridge` (`x:[6000..7600], z:[11600..13400], 0->800, x, -1`).
- **Obstacles:** `obs_mid_bunker` (high `x:[5400..6600], z:[5200..7600], h:2600, maxHp:0`), `obs_pillar_nw` (high `x:[10400..11400], z:[3400..4800], h:2800, maxHp:0`), `obs_pillar_sw` (high `x:[10400..11400], z:[11200..12600], h:2800, maxHp:0`), `obs_west_gate_barricade` (low `x:[10500..11200], z:[6800..9200], h:780, maxHp:280`), `obs_north_bulkhead` (low `x:[12600..13300], z:[1600..3100], h:780, maxHp:200`), `obs_south_barricade` (low `x:[8600..9300], z:[12600..14400], h:780, maxHp:220`), `obs_citadel_parapet_n` (low `x:[15600..16200], z:[4800..6500], h:780, maxHp:300`), `obs_citadel_parapet_s` (low `x:[15600..16200], z:[9500..11200], h:780, maxHp:300`).
- **Terrain Zones:** `zone_core_sanctum` (capture `rect x:[19600..23000], z:[6200..9800]`), `zone_courtyard_vent` (hazard circle `(8800,8000) r:1700`, init 50, tele 25, act 30, cd 65, pulse 15, dmg 45, brk 18, kb 220, status `vulnerable` 12500/40t, teams `all`), `zone_breach_furnace` (hazard circle `(12000,8000) r:1500`, `activationTrigger: obstacle_destroyed(obs_west_gate_barricade)`, init 0, tele 20, act 35, cd 55, pulse 15, dmg 40, brk 16, kb 180, status `slow` 6500/40t, teams `enemy`), `zone_north_boost` (boost rect `x:[6800..11800], z:[600..2800], moveCostBps:13500`), `zone_south_sludge` (slow rect `x:[9800..13800], z:[13000..15400], moveCostBps:6000`).
- **Anchors:** `@citadel_center` `(18000,8000)`, `@west_ramp_top` `(15400,8000)`, `@west_ramp_foot` `(12000,8000)`, `@north_ramp_top` `(17900,4400)`, `@south_ramp_top` `(17900,11600)`, `@core_sanctum` `(20400,8000)`, `@courtyard_vent` `(8800,8000)`, `@north_boost_entry` `(11600,1600)`, `@west_ridge_ramp` `(7800,12500)`, `@west_ridge_top` `(4600,12500)`.

## 3. Objective
`defendTarget`: `targetUnitId: "ally_relay_core"`, `zoneId: "zone_core_sanctum"`, `surviveTicks: 600`, `breachTicks: 60`, `requireClearWaves: true`, `minimumSurvivingAllies: 3`.

## 4. Squad (4 Playable Pilots + 1 AI VIP Core)
- `ally_kurumi` (`kurumi`, `(16600,8000)`, West, tactic `citadel_bulwark`)
- `ally_ren` (`ren`, `(17800,5200)`, West, tactic `flank_striker`)
- `ally_sniper` (`arc_sniper`, `(17000,10200)`, West, tactic `ranged_fire`)
- `ally_engineer` (`bastion_engineer` extending `field_engineer` + `autoHeal` Drone Patch range 7000 heal 24 thresholdBps 8200, `(19200,8000)`, West, tactic `citadel_engineer`)
- `ally_relay_core` (`relay_beacon` override `maxHp: 900`, `aiControlled: true`, `(21600,8000)`, West, tactic `hold_fire`)

## 5. Enemies & Waves
- Custom unit `breach_runner` (360 HP, 75 BRK, wt 90, spd 104, `Breach Claws` swing, Q `hound_dash`, E `lab_overdrive_buff`, `aiProfile: objective_hunter -> zone_core_sanctum`).
- Shared HP overrides: `sentinel: 1050`, `arc_marksman: 400`, `breach_sapper: 460`, `flank_stalker: 420`, `mortar: 560`, `warden_drone: 460`, `siege_juggernaut: 1350 / maxBreak 200`.
- Initial: `enemy_sentinel_1` `(4400,8600)`, `enemy_breacher_n1` `(5400,1800)`, `enemy_marksman_1` `(5200,11800)`, `enemy_sapper_1` `(6800,14800)`.
- Wave 1 `wave_flank_surge` (`tick: 170`, `telegraphTicks: 30`): `enemy_breacher_n2` `(2200,1600)`, `enemy_breacher_s1` `(1400,15000)`, `enemy_stalker_1` `(2400,3800)` (`vip_target -> ally_relay_core`).
- Wave 2 `wave_artillery_battery` (`tick: 330`, `telegraphTicks: 30`): `enemy_mortar_1` `(3600,13200)` (`mortar`/`vip_target -> ally_relay_core`), `enemy_warden_1` `(2200,8200)`.
- Wave 3 `wave_juggernaut_breach` (`tick: 480`, `telegraphTicks: 40`): `enemy_juggernaut_boss` `(2000,8000)`, `enemy_breacher_n3` `(2000,1600)`, `enemy_stalker_2` `(1400,15000)` (`vip_target -> ally_relay_core`).

## 6. Strategies & Variants
- Strategy A (`citadel_hold`): Fortress high-ground hold + Vortex Pull into vents + Aegis Counter-Bash interrupts + ramp mining.
- Strategy B (`ridge_sally`): Split-squad North Boost Rail sally by Ren to decapitate Western Artillery Ridge & hammer-and-anvil boss.
- Variants: `iron_siege` (+15-20% enemy HP, breachTicks 40, faster waves) and `collapsed_parapets` (fragile parapets maxHp 80, fragile outer gate maxHp 120).
