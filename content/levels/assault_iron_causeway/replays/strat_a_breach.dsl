# Strategy A: Center Blast-Gate Breach (v53 - Thermite Breach -> Kill-Lane -> Regroup Heal -> Breacher Overwatch + 3-Pilot Deck Capture!)
# Phase 1: Soften obs_blast_gate (180 + 60 = 240/260) while setting up Hound ambush west of Mortar range
breacher cast E 11.4 8.0
queue breacher move 4.0 8.2
sniper cast Q 11.8 8.0
queue sniper move 4.0 7.2
kurumi move 6.0 8.2
ren move 5.8 8.8
advance 6s

# Intercept & burst enemy_hound_patrol (300 HP) fast with Back Melee + Dash Attack + Counter-Bash!
kurumi channel Q 6.5 10.5
sniper cast E enemy_hound_patrol
ren focus enemy_hound_patrol
advance 2.5s
ren cast Q enemy_hound_patrol
queue ren cast E 7.4 11.4
kurumi cast E enemy_hound_patrol
queue kurumi focus enemy_hound_patrol
advance until dead enemy_hound_patrol max 10s
assert dead enemy_hound_patrol

# Phase 2: Advance to gate, heal stacked squad with Nano Repair Field, shatter obs_blast_gate with Thermite #2!
kurumi move 10.6 8.0
ren move 9.8 7.4
sniper move 9.2 7.0
breacher move 9.0 7.8
advance 4s
breacher cast Q 9.8 7.6
advance 3.5s
advance until ready ally_breacher E max 12s
breacher cast E 11.4 8.0
advance until wave wave_breach_alarm max 10s
assert wave wave_breach_alarm
assert not wave wave_catwalk_scramble
observe compact

# Phase 3: Anchor Kill-Lane WEST of Mortar range (>13.2m!) and weaponize the shattered gate + Courtyard Steam Vent!
kurumi move 8.0 7.6
ren move 7.8 8.4
sniper move 6.4 7.4
breacher move 6.6 8.0
advance 5.5s
kurumi channel Q 13.5 8.0
sniper cast E 13.6 8.0
queue sniper cast Q 14.0 8.0
advance 4s

# Phase 4: Hold the Kill-Lane to shred Breach Stalker, Breach Hound & Bastion Commander (0 Boss dmg dealt!)
team_auto on
kurumi tactic defensive_hold
ren tactic flank_striker
sniper tactic defensive_hold
breacher tactic defensive_hold
advance until dead enemy_bastion_cmdr max 65s
assert dead enemy_bastion_cmdr
assert not wave wave_catwalk_scramble
observe compact

# Phase 5a: Pull Ren west out of Mortar range (14.0m > 13.0m), face Kurumi Aegis toward Catwalk Marksman, and top off ALL 4 with Nano Repair Field!
team_auto off
kurumi move 7.2 7.6
ren move 6.8 7.6
sniper move 6.2 7.6
breacher move 6.4 8.0
advance 2s
kurumi channel Q 12.3 1.8
advance until (ready ally_breacher Q and not broken ally_breacher) max 11s
breacher cast Q 6.8 7.8
advance 2.5s
observe compact

# Phase 5b: Breacher anchors rear-guard out of Mortar/Vent range (soaking Catwalk Marksman aggro with Repair Field!) while Kurumi + Ren + Sniper seize Command Deck!
team_auto on
kurumi tactic objective_push
ren tactic objective_push
sniper tactic objective_push
breacher tactic defensive_hold
assert wave wave_citadel_reserve
advance until result = victory max 72s
assert wave wave_breach_alarm
assert not wave wave_catwalk_scramble
assert result = victory
observe compact