# Strategy A: Citadel Hold (Bastion Causeway)
# High-ground fortress defense on plat_citadel (1000mm):
# - Kurumi plugs ramp chokepoints with Aegis Bulwark + Counter-Bash interrupts
# - Arc Sniper holds elevated parapet cover, pulling courtyard enemies into zone_courtyard_vent
#   and firing Piercing Rail Beam through obs_west_gate_barricade & clustered hostiles
# - Bastion Engineer mines ramp chokepoints and sustains the squad + Relay Core
# - Ren executes flanking Breach Runners, Stalkers, and Broken bruisers on the Citadel

ally_kurumi move @west_ramp_top
ally_sniper move 16.8 9.8
ally_ren move @north_ramp_top
ally_engineer move 18.4 7.8
advance 60

# T60: Cycle 1 Courtyard Vent (T75-105): Vortex Pull + Aegis facing courtyard
ally_sniper cast E @courtyard_vent
ally_kurumi channel Q @courtyard_vent
advance 45

# T105: Piercing Rail through west gate barricade & Sentinel; mine North Flank Ramp for Breacher_n1
ally_sniper cast Q 10.8 8.0
ally_engineer cast E @north_ramp_top
advance 60

# T165: Breacher_n1 hits north ramp mines; Ren finishes it & Kurumi shifts to South Flank Ramp
ally_ren focus enemy_breacher_n1
ally_kurumi move @south_ramp_top
advance 75

# T240: Sustain Citadel squad, Kurumi engages Sentinel, Ren guards north/west ramps
ally_engineer cast Q 17.8 9.0
ally_kurumi focus enemy_sentinel_1
ally_ren move @north_ramp_top
advance 65

# T305: Cycle 3 Courtyard Vent (T315-345): Vortex Pull Marksman/Sapper into vent + Aegis south ramp
ally_sniper cast E @courtyard_vent
ally_kurumi channel Q 17.5 13.4
advance 45

# T350: Piercing Rail through courtyard + mine south ramp + Engineer anchors Sanctum
ally_sniper cast Q 10.6 9.2
ally_engineer cast E @south_ramp_top
ally_engineer move 20.4 8.4
ally_ren focus enemy_stalker_1
advance 35

# T385: Ren backstabs Stalker_1 + Kurumi Counter-Bashes Sentinel
ally_ren cast Q enemy_stalker_1
ally_kurumi cast E enemy_sentinel_1
advance 65

# T450: Finish Breacher_n2 & Sentinel before Wave 3
ally_ren flank enemy_breacher_n2
ally_kurumi focus enemy_sentinel_1
advance 12

# T462: Nano Repair Field sustains Citadel squad; Ren dashes through Breacher_n2
ally_engineer cast Q 19.4 8.6
ally_ren cast E 19.2 8.4
advance 58

# T520: Wave 3 arrives! Reform at West Main Ramp
ally_kurumi move @west_ramp_top
ally_sniper move 16.8 9.8
ally_ren move @west_ramp_top
advance 30

# T550: Cycle 5 Courtyard Vent (T555-585): Vortex Pull + Aegis facing ramp foot
ally_sniper cast E @courtyard_vent
ally_kurumi channel Q @west_ramp_foot
advance 35

# T585: Clean up remaining Breacher_n2 & Sentinel; wait for Sniper energy & Engineer recovery
ally_ren focus enemy_breacher_n2
ally_kurumi focus enemy_sentinel_1
advance 28

# T613: Thermal Minefield on West Main Ramp
ally_engineer cast E @west_ramp_top
advance 20

# T633: Piercing Rail executes Warden Drone
ally_sniper cast Q enemy_warden_1
advance 50

# T683: Nano Repair Field + Kurumi engages Juggernaut + Ren intercepts Stalker_2
ally_engineer cast Q 19.6 8.4
ally_ren focus enemy_stalker_2
ally_kurumi focus enemy_juggernaut_boss
advance 60

# T743: Ren backstabs Sentinel + shifts north away from Mortar bomb
ally_ren cast Q enemy_sentinel_1
ally_engineer move 20.4 6.6
advance 20
ally_ren move 18.4 6.6
advance 30

# T793: Kurumi Aegis + Counter-Bash interrupts Juggernaut!
ally_kurumi channel Q @courtyard_vent
ally_kurumi cast E enemy_juggernaut_boss
ally_ren focus enemy_stalker_2
advance 15

# T808: Sniper finishes Sentinel while Ren recovers
ally_sniper focus enemy_sentinel_1
advance 90

# T898: Ren flanks & executes Stalker_2; Sniper Piercing Rail executes Juggernaut; Kurumi engages Mortar!
ally_ren flank enemy_stalker_2
advance 20
ally_ren cast Q enemy_stalker_2
ally_sniper cast Q enemy_juggernaut_boss
ally_kurumi flank enemy_mortar_1
advance 35

# T953: Final push on last enemy (Mortar): Sniper holds high-ground west ramp, Ren dodges south of Mortar bomb then routes north of obs_pillar_sw and dashes in!
ally_sniper move @west_ramp_top
ally_ren move 21.0 11.2
advance 15
ally_ren move 10.4 9.4
advance 67
ally_kurumi channel Q 9.0 11.5
ally_kurumi cast E enemy_mortar_1
advance 35
ally_ren cast E 9.1 11.4
advance until result = victory max 28
assert result = victory
assert alive ally_relay_core
observe compact
