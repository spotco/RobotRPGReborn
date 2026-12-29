# Strategy B: North Slipstream Catwalk Seizure (v21 — Clean Marksman + Stalker + Hound Sweep!)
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

# Burst Catwalk Marksman (260 HP) on High Ground!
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
observe compact

# Phase 2: Queue Repair Field (never BUSY!) + delete Stalker (310 HP) cleanly!
queue breacher cast Q 13.0 1.8
sniper cast E enemy_catwalk_stalker_1
kurumi cast E enemy_catwalk_stalker_1
ren focus enemy_catwalk_stalker_1
advance until dead enemy_catwalk_stalker_1 max 8s
observe compact

# Phase 3: Delete chasing Hound (300 HP) right here on catwalk so ZERO flankers follow us down ramp_north_east!
kurumi focus enemy_hound_patrol
ren focus enemy_hound_patrol
sniper move 14.4 2.2
breacher move 14.2 1.6
advance 3s
ren cast E 13.2 2.2
advance until dead enemy_hound_patrol max 9s
observe compact
intent
