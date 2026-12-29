# Strategy B: North Slipstream Catwalk Seizure (v33 - High-Ground Seizure -> East Ramp Dive -> Citadel Assault)
# Phase 1: Sprint through North Slipstream onto plat_north_catwalk
kurumi move @catwalk_mid
ren move 12.0 1.6
sniper move 11.6 2.0
breacher move 11.2 1.8
advance 11s
assert elevation ally_ren >= 1000
assert elevation ally_kurumi >= 1000
assert wave wave_catwalk_scramble
assert not wave wave_breach_alarm

# Burst Catwalk Marksman (260 HP) on High Ground
kurumi channel Q 15.0 2.0
sniper cast Q enemy_marksman_catwalk
queue sniper move 12.2 1.8
ren focus enemy_marksman_catwalk
advance 3.5s
ren cast Q enemy_marksman_catwalk
breacher cast E enemy_marksman_catwalk
queue breacher move 12.2 2.0
advance until dead enemy_marksman_catwalk max 5s
assert elevation ally_sniper >= 1000
assert elevation ally_breacher >= 1000

# Phase 2: Queue Repair Field + delete Stalker (310 HP) on High Ground
queue breacher cast Q 13.0 1.8
sniper cast E enemy_catwalk_stalker_1
queue sniper focus enemy_catwalk_stalker_1
kurumi cast E enemy_catwalk_stalker_1
queue kurumi focus enemy_catwalk_stalker_1
ren focus enemy_catwalk_stalker_1
advance until dead enemy_catwalk_stalker_1 max 12s
assert dead enemy_catwalk_stalker_1

# Phase 3: Descend ramp_north_east & swing EAST around (20.8, 2.4) to dodge Boss Shock Slam & Mortar Salvo!
kurumi move 20.4 2.4
queue kurumi move 20.2 5.2
ren move 20.8 2.2
queue ren move 20.6 5.2
sniper move 21.0 2.4
queue sniper move 21.4 4.4
breacher move 20.8 2.6
queue breacher move 21.2 4.8
advance 13s

# Open Citadel Dive: Aegis Taunt + Thermite + Back Melee on Bastion Warden, then immediate squad Repair Field!
kurumi channel Q 19.2 6.8
breacher cast E enemy_warden_1
ren focus enemy_warden_1
advance 2.5s
ren cast Q enemy_warden_1
advance until ready ally_breacher Q max 4s
breacher cast Q 20.8 4.8
observe compact

# Phase 4: Engage squad tactics for Citadel Boss fight & Command Deck seizure!
team_auto on
kurumi tactic vanguard_assault
ren tactic flank_striker
sniper tactic ranged_fire
breacher tactic triage_support
advance until dead enemy_bastion_cmdr max 75s
assert dead enemy_bastion_cmdr
observe compact

# Phase 5: Boss down -> wave_citadel_reserve spawns! Push onto zone_command_deck & hold for VICTORY!
advance until wave wave_citadel_reserve max 10s
assert wave wave_citadel_reserve
kurumi tactic objective_push
ren tactic objective_push
advance until result = victory max 75s
assert not wave wave_breach_alarm
assert result = victory
observe compact