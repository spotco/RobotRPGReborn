# Strategy B: North Rail Ridge Sally (Bastion Causeway)
# Split-squad macro:
# - Core squad clears Wave 1 flankers on plat_citadel while Arc Sniper pulls courtyard hostiles into Courtyard Vent.
# - Once Wave 2 Artillery Battery deploys and Wave 3 arrives, Ren splits off down ramp_north_flank across zone_north_boost (135 pct speed),
#   climbs ramp_west_ridge onto plat_west_ridge (800mm) to decapitate enemy_mortar_1, then hammer-and-anvil flanks enemy_juggernaut_boss.
# - Kurumi, Arc Sniper, and Bastion Engineer anchor plat_citadel and Relay Core Sanctum.

ally_kurumi move @west_ramp_top
ally_sniper move 16.8 9.8
ally_ren move @north_ramp_top
ally_engineer move 18.4 7.8
advance 60

# T60: Cycle 1 Courtyard Vent pull + Aegis facing courtyard
ally_sniper cast E @courtyard_vent
ally_kurumi channel Q @courtyard_vent
advance 45

# T105: Piercing Rail through west gate and Sentinel; mine North Flank Ramp for Breacher_n1
ally_sniper cast Q 10.8 8.0
ally_engineer cast E @north_ramp_top
advance 60

# T165: Ren executes Breacher_n1; Kurumi shifts to South Flank Ramp
ally_ren focus enemy_breacher_n1
ally_kurumi move @south_ramp_top
advance 75

# T240: Nano Repair Field sustains Citadel; Kurumi engages Sentinel; Ren guards north ramp
ally_engineer cast Q 17.8 9.0
ally_kurumi focus enemy_sentinel_1
ally_ren move @north_ramp_top
advance 65

# T305: Cycle 3 Courtyard Vent pull + Aegis south ramp
ally_sniper cast E @courtyard_vent
ally_kurumi channel Q 17.5 13.4
advance 45

# T350: Piercing Rail through courtyard + mine south ramp + Ren intercepts Stalker_1
ally_sniper cast Q 10.6 9.2
ally_engineer cast E @south_ramp_top
ally_engineer move 20.4 8.4
ally_ren focus enemy_stalker_1
advance 35

# T385: Ren backstabs Stalker_1; Kurumi Counter-Bashes Sentinel
ally_ren cast Q enemy_stalker_1
ally_kurumi cast E enemy_sentinel_1
advance 65

# T450: Flank and finish Breacher_n2 before launching North Boost Rail sally
ally_ren flank enemy_breacher_n2
ally_kurumi focus enemy_sentinel_1
advance 12
ally_engineer cast Q 19.4 8.6
ally_ren cast E 19.2 8.4
advance 58

# T520: Wave 3 arrives; Ren executes Breacher_n2 cleanly before sallying north
ally_kurumi move @west_ramp_top
ally_sniper move 16.8 9.8
ally_ren focus enemy_breacher_n2
advance 10
ally_ren cast Q enemy_breacher_n2
advance 20

# T550: Cycle 5 Courtyard Vent pull + Kurumi Aegis at West Main Ramp
ally_sniper cast E @courtyard_vent
ally_kurumi channel Q @west_ramp_foot
advance 18

# T568: Ren launches North Boost Rail Ridge Sally onto plat_west_ridge (800mm)
ally_ren move @north_ramp_top
queue ally_ren move @north_boost_entry
queue ally_ren move 6.8 1.6
queue ally_ren move 4.2 6.0
queue ally_ren move @west_ridge_ramp
queue ally_ren move @west_ridge_top
advance 45

# T613: Thermal Minefield on West Main Ramp + Sniper Piercing Rail executes Warden Drone
ally_engineer cast E @west_ramp_top
advance 20
ally_sniper cast Q enemy_warden_1
advance 50

# T683: Nano Repair Field + Kurumi engages Juggernaut while Ren sprints west across boost rail
ally_engineer cast Q 19.6 8.4
ally_kurumi focus enemy_juggernaut_boss
advance 110

# T793: Kurumi Aegis + Counter-Bash interrupts Juggernaut
ally_kurumi channel Q @courtyard_vent
ally_kurumi cast E enemy_juggernaut_boss
advance 67

# T860: Kurumi steps NE onto Citadel to dodge Juggernaut Area Slam; Sniper pre-chips Breacher_n3
ally_kurumi move 15.0 6.8
advance 3
ally_sniper focus enemy_breacher_n3
advance 11

# T874: Confirmed ON plat_west_ridge (elev=800mm)! Ren decapitates Mortar from the ridge
assert elevation ally_ren >= 800
ally_ren flank enemy_mortar_1
advance 24
ally_ren cast Q enemy_mortar_1
advance 12

# T910: Sniper Piercing Rail insta-kills Breacher_n3 and pierces Stalker_2; Ren dashes onto Juggernaut
ally_sniper cast Q enemy_stalker_2
advance 26
ally_ren cast E 10.5 10.0
advance 24

# T960: Sniper finishes Stalker_2 protecting Relay Core; Ren flanks Juggernaut
ally_sniper focus enemy_stalker_2
advance 18
ally_ren flank enemy_juggernaut_boss
advance 40

# T1018: Kurumi Counter-Bashes Sentinel; Ren Back Melee executes Juggernaut; Kurumi Aegis and Ren finish Sentinel
ally_kurumi cast E enemy_sentinel_1
advance 24
ally_ren cast Q enemy_juggernaut_boss
advance 13
ally_kurumi channel Q 14.9 9.0
advance 24
ally_ren focus enemy_sentinel_1
advance until result = victory max 21
assert result = victory
assert alive ally_relay_core
observe compact
