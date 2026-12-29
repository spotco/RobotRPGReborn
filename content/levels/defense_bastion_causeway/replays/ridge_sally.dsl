# Strategy B: Early North Rail Ridge Sally (Bastion Causeway)
# Split-squad macro:
# - Diverges during Wave 1 (T285): Ren intercepts hasted Breacher_n2 and backstabs Stalker_1 early,
#   then launches the North Boost Rail sally at T417 down ramp_north_flank across zone_north_boost,
#   climbing ramp_west_ridge onto plat_west_ridge (800mm) by T735 to decapitate enemy_mortar_1!
# - Kurumi, Arc Sniper, and Bastion Engineer hold plat_citadel, interrupt Juggernaut, and clear the Sanctum.

ally_kurumi move @west_ramp_top
ally_sniper move 16.8 9.8
ally_ren move @north_ramp_top
ally_engineer move 18.4 7.8
advance 60

# T60: Cycle 1 Courtyard Vent pull + Aegis facing courtyard
ally_sniper cast E @courtyard_vent
ally_kurumi channel Q @courtyard_vent
advance 45

# T105: Piercing Rail through west gate and Sentinel; mine North Flank Ramp
ally_sniper cast Q 10.8 8.0
ally_engineer cast E @north_ramp_top
advance 60

# T165: Ren executes Breacher_n1; Kurumi shifts to South Flank Ramp
ally_ren focus enemy_breacher_n1
ally_kurumi move @south_ramp_top
advance 75

# T240: Diverge early: sustain Citadel while Ren positions to intercept hasted Breacher_n2
ally_engineer cast Q 17.8 9.0
ally_kurumi focus enemy_sentinel_1
ally_ren move @north_ramp_top
advance 45

# T285: Ren intercepts hasted Breacher_n2 early
ally_ren focus enemy_breacher_n2
advance 20

# T305: Cycle 3 Courtyard Vent pull + Aegis south ramp
ally_sniper cast E @courtyard_vent
ally_kurumi channel Q 17.5 13.4
advance 45

# T350: Piercing Rail + mine south ramp + Ren intercepts Stalker_1
ally_sniper cast Q 10.6 9.2
ally_engineer cast E @south_ramp_top
ally_engineer move 20.4 8.4
ally_ren focus enemy_stalker_1
advance 30

# T380: Ren Back Melee executes Stalker_1; T385 Kurumi Counter-Bashes Sentinel
ally_ren cast Q enemy_stalker_1
advance 5
ally_kurumi cast E enemy_sentinel_1
advance 32

# T417: Early North Boost Rail Ridge Sally onto plat_west_ridge (800mm)
ally_ren move @north_ramp_top
queue ally_ren move @north_boost_entry
queue ally_ren move 6.8 1.6
queue ally_ren move 4.2 6.0
queue ally_ren move @west_ridge_ramp
queue ally_ren move @west_ridge_top
ally_kurumi focus enemy_sentinel_1
advance 45

# T462: Nano Repair Field sustains Citadel trio while Ren sprints west
ally_engineer cast Q 19.4 8.6
advance 58

# T520: Reform Citadel trio at West Main Ramp
ally_kurumi move @west_ramp_top
ally_sniper move 16.8 9.8
advance 30

# T550: Cycle 5 Courtyard Vent pull + Kurumi Aegis at West Main Ramp
ally_sniper cast E @courtyard_vent
ally_kurumi channel Q @west_ramp_foot
advance 63

# T613: Thermal Minefield on West Main Ramp + T633 Piercing Rail blasts Juggernaut
ally_engineer cast E @west_ramp_top
advance 20
ally_sniper cast Q enemy_juggernaut_boss
advance 12

# T645: Engineer repositions north of Sanctum; Kurumi engages Juggernaut
ally_engineer move 20.4 6.2
advance 38
ally_kurumi focus enemy_juggernaut_boss
advance 52

# T735: Confirmed ON plat_west_ridge (elev=800mm)! Kurumi Counter-Bashes Juggernaut; Ren ambushes Mortar
assert elevation ally_ren >= 800
ally_ren flank enemy_mortar_1
advance 30

# T765: Engineer Nano Repair Field heals Citadel; T775 Ren Back Melee hits Mortar
ally_engineer cast Q 19.6 8.2
advance 10
ally_ren cast Q enemy_mortar_1
advance 15

# T790: Kurumi closes on Sentinel; T813 Ren Dash executes Mortar
ally_kurumi focus enemy_sentinel_1
advance 23
ally_ren cast E 10.5 10.0
advance 42

# T855: Ren returns up West Main Ramp; Engineer mines Breacher_n3; Kurumi Counter-Bashes Sentinel cleave (skill_interrupt)
ally_ren move 14.5 8.0
queue ally_ren move 19.0 7.0
ally_engineer cast E 20.6 6.2
ally_kurumi cast E enemy_sentinel_1
advance 10
ally_sniper focus enemy_stalker_2
advance 40
ally_kurumi focus enemy_breacher_n3
ally_sniper cast Q enemy_stalker_2
advance 35
ally_ren flank enemy_breacher_n3
advance 19
ally_sniper focus enemy_stalker_2
ally_ren cast Q enemy_juggernaut_boss
ally_kurumi focus enemy_juggernaut_boss
advance 24
ally_kurumi focus enemy_stalker_2
ally_ren focus enemy_juggernaut_boss
advance 15
ally_ren focus enemy_stalker_2
advance until result = victory max 52
assert result = victory
assert alive ally_relay_core
observe compact
