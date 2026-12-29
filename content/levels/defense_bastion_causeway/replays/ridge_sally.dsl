# Strategy B: North Rail Ridge Sally (Bastion Causeway)
# Split-squad macro:
# - Ren sprints down ramp_north_flank -> North Boost Rail (zone_north_boost, 135% speed) ->
#   climbs ramp_west_ridge onto plat_west_ridge (800mm) to ambush & decapitate enemy_mortar_1
#   on the ridge, then drops down to assassinate Warden Drone & hammer-and-anvil flank Juggernaut!
# - Kurumi, Arc Sniper, and Bastion Engineer anchor plat_citadel & Relay Core Sanctum.

ally_ren move @north_boost_entry
queue ally_ren move 6.8 1.6
queue ally_ren move 4.2 6.0
queue ally_ren move 7.8 12.8
ally_kurumi move @west_ramp_top
ally_sniper move 16.8 9.8
ally_engineer move 18.4 7.8
advance 60

# T60: Citadel pulls courtyard into Vent Cycle 1 + Aegis while Ren accelerates down North Boost Rail
ally_sniper cast E @courtyard_vent
ally_kurumi channel Q @courtyard_vent
advance 45

# T105: Piercing Rail through west gate & Sentinel; mine North Flank Ramp for Breacher_n1
ally_sniper cast Q 10.8 8.0
ally_engineer cast E @north_ramp_top
advance 135

# T240: Citadel heals; Kurumi shifts to south ramp; Ren circles behind obs_mid_bunker toward ridge ramp
ally_engineer cast Q 17.6 8.6
ally_kurumi move @south_ramp_top
advance 65

# T305: Cycle 3 Courtyard Vent; Ren dashes up ramp_west_ridge past Sapper toward plat_west_ridge!
ally_sniper cast E @courtyard_vent
ally_kurumi channel Q 17.5 13.4
ally_ren cast E 5.4 12.5
advance 40

# T345: Ren climbs to @west_ridge_top (800mm); Sniper Rail; Engineer anchors south Sanctum safely
ally_ren move @west_ridge_top
ally_sniper cast Q 10.6 9.2
ally_engineer cast E @south_ramp_top
ally_engineer move 20.6 9.8
advance 110

# T455: Ren steps onto plat_west_ridge (800mm)! Kurumi engages Sentinel; Engineer prepares heal!
ally_ren move 5.4 11.6
ally_kurumi focus enemy_sentinel_1
advance 18

# T473: Confirmed ON plat_west_ridge (elev=800mm)! Ren ambushes & decapitates Mortar on the ridge!
assert elevation ally_ren >= 800
ally_engineer cast Q 19.2 9.4
ally_ren flank enemy_mortar_1
advance 22
ally_ren cast Q enemy_mortar_1
ally_kurumi cast E enemy_sentinel_1
advance 40

# T535: Ren finishes Mortar on plat_west_ridge with Dash!
ally_ren cast E 5.6 12.7
advance 15

# T550: Cycle 5 Courtyard Vent pull + Kurumi Aegis central Citadel!
ally_sniper cast E @courtyard_vent
ally_kurumi channel Q 17.4 8.6
advance 40

# T590: Mortar is DEAD on plat_west_ridge! Sniper holds high-ground parapet; Ren drops north to kill Warden Drone!
ally_engineer cast E 18.8 9.2
ally_ren move 9.8 6.4
advance 35

# T625: Sniper Piercing Rail from high ground blasts Warden Drone; Engineer shifts north safely
ally_sniper cast Q enemy_warden_1
ally_engineer move 20.4 6.4
advance 25

# T650: Ren finishes Warden Drone with Back Melee!
ally_ren focus enemy_warden_1
advance 45

# T695: Engineer Nano Repair Field heals Citadel; Kurumi Aegis; Ren executes Warden/Breacher_n3/Juggernaut!
ally_engineer cast Q 19.0 9.0
ally_kurumi channel Q 18.8 9.2
observe compact
advance 45
ally_kurumi cast E enemy_sentinel_1
observe compact
