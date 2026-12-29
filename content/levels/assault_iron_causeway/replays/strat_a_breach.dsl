# Strategy A: Center Blast-Gate Breach (v21 — Clean Vent-Edge Position, Zero Self-Hazard!)
# Phase 1: Soften obs_blast_gate (180 + 60 = 240/260) while setting up Hound ambush west of Mortar range
breacher cast E 11.4 8.0
queue breacher move 4.0 8.2
sniper cast Q 11.8 8.0
queue sniper move 4.0 7.2
kurumi move 6.0 8.2
ren move 5.8 8.8
advance 6s

# Intercept & burst enemy_hound_patrol (300 HP) cleanly!
kurumi channel Q 6.5 10.5
sniper cast E enemy_hound_patrol
ren focus enemy_hound_patrol
advance 2.5s
ren cast Q enemy_hound_patrol
kurumi cast E enemy_hound_patrol
advance until dead enemy_hound_patrol max 7s
observe compact

# Phase 2: Heal squad, advance to gate, shatter obs_blast_gate with Thermite #2!
breacher cast Q 7.4 8.0
kurumi move 10.6 8.0
ren move 9.8 7.4
sniper move 9.2 7.0
breacher move 9.0 7.8
advance until ready ally_breacher E max 12s
breacher cast E 11.4 8.0
advance until wave wave_breach_alarm max 8s
assert wave wave_breach_alarm
assert not wave wave_catwalk_scramble
observe compact

# Phase 3: Skirt NORTH of zone_vent_courtyard (z <= 5.6!) so ONLY enemies eat the Steam Vent!
kurumi move 14.6 5.6
ren move 14.2 5.2
sniper move 13.0 5.6
breacher move 13.4 5.8
advance 5s
observe compact
intent
