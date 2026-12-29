# Strategy A: Citadel Hold (Bastion Causeway)
# High-ground fortress defense on plat_citadel (1000mm):
# - Kurumi plugs ramp chokepoints with Aegis Bulwark + Counter-Bash interrupts
# - Arc Sniper holds elevated parapet cover, pulling enemies into zone_courtyard_vent and firing Piercing Rail Beam
# - Bastion Engineer mines ramp chokepoints and sustains the squad + Relay Core
# - Ren executes flanking Breach Runners, Stalkers, and Mortar once the Citadel is secure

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

# T165: Ren finishes Breacher_n1; Kurumi shifts to South Flank Ramp
ally_ren focus enemy_breacher_n1
ally_kurumi move @south_ramp_top
advance 75

# T240: Sustain Citadel, Kurumi engages Sentinel, Ren guards north ramp
ally_engineer cast Q 17.8 9.0
ally_kurumi focus enemy_sentinel_1
ally_ren move @north_ramp_top
advance 65

# T305: Cycle 3 Courtyard Vent pull + Aegis south ramp
ally_sniper cast E @courtyard_vent
ally_kurumi channel Q 17.5 13.4
advance 45

# T350: Piercing Rail + mine south ramp + Engineer anchors Sanctum
ally_sniper cast Q 10.6 9.2
ally_engineer cast E @south_ramp_top
ally_engineer move 20.4 8.4
ally_ren focus enemy_stalker_1
advance 35

# T385: Ren backstabs Stalker_1 + Kurumi Counter-Bashes Sentinel
ally_ren cast Q enemy_stalker_1
ally_kurumi cast E enemy_sentinel_1
advance 65

# T450: Flank and finish Breacher_n2
ally_ren flank enemy_breacher_n2
ally_kurumi focus enemy_sentinel_1
advance 12
ally_engineer cast Q 19.4 8.6
ally_ren cast E 19.2 8.4
advance 58

# T520: Reform at West Main Ramp as Wave 3 Juggernaut advances
ally_kurumi move @west_ramp_top
ally_sniper move 16.8 9.8
ally_ren move @west_ramp_top
advance 30

# T550: Cycle 5 Courtyard Vent pull + Kurumi Aegis
ally_sniper cast E @courtyard_vent
ally_kurumi channel Q @west_ramp_foot
advance 83

# T633: Piercing Rail blasts Juggernaut after Warden falls to Vent/Furnace
ally_sniper cast Q enemy_juggernaut_boss
advance 50

# T683: Nano Repair Field + Kurumi engages Juggernaut
ally_engineer cast Q 19.6 8.4
ally_kurumi focus enemy_juggernaut_boss
advance 35

# T718: Thermal Minefield on West Ramp + Ren intercepts Stalker_2
ally_engineer cast E @west_ramp_top
ally_ren focus enemy_stalker_2
advance 17

# T735: Kurumi Counter-Bash breaks Juggernaut
ally_kurumi cast E enemy_juggernaut_boss
advance 20

# T755: Engineer shifts north; Ren executes Stalker_2
ally_engineer move 20.4 6.4
ally_ren cast Q enemy_stalker_2
advance 37

# T792: Kurumi raises west-facing Aegis at West Ramp; Ren sprints around Vent to decapitate Mortar
ally_kurumi channel Q @courtyard_vent
ally_ren move 11.5 10.6
queue ally_ren move 9.8 10.5
advance 63

# T855: Ren flanks Mortar in southwest courtyard
ally_ren flank enemy_mortar_1
advance 50

# T905: Nano Repair Field sustains Citadel; Ren Back Melee finishes Mortar
ally_engineer cast Q 19.2 8.4
ally_ren cast Q enemy_mortar_1
advance 40

# T945: Juggernaut down; Sniper Piercing Rail executes final Breacher_n3 for 5/5 victory!
ally_sniper focus enemy_breacher_n3
advance 40
ally_sniper cast Q enemy_breacher_n3
advance until result = victory max 45
assert result = victory
assert alive ally_relay_core
observe compact
