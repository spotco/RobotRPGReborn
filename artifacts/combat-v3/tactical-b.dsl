# B - Angle recovery (v3.1). Mortar first; Manami moves to (8, 7.5) to clear cover_north.
kurumi focus sentinel
kurumi channel Q
ren flank mortar
manami move 8 7.5
simone move 11.5 5.3
advance 18
kurumi cast E sentinel
advance 6
simone cast E mortar
manami cast Q mortar
advance 12
simone cast Q kurumi
advance 3
manami cast E 17.8 8
advance 6
ren cast Q mortar

# Ticks 51-55 - Clear the Slam radius and send Ren back.
advance 6
simone move 5.8 5.3
advance 3
kurumi move 5.8 8
advance 1
assert dead mortar
manami move 6 10.5
ren flank sentinel
advance 12
manami cast Q hound
advance 10
kurumi focus sentinel

# Tick 84 - Stop Cleave and build Break from the rear.
advance 7
kurumi cast E sentinel
simone cast Q kurumi
advance 2
ren cast Q sentinel

# Tick 104 - Punish Sentinel Break with Vulnerability.
advance 18
assert broken sentinel
simone cast E sentinel
advance 4
manami cast Q hound

# Tick 124 - Follow up against Sentinel and finish Hound with splash.
advance 16
manami cast E 8 8
ren cast Q sentinel

# Tick 156 - Recover from Bite and stop Slam (taunt aura still active).
advance 32
assert dead hound
kurumi cast E sentinel
advance 7
ren cast Q sentinel
advance 7
manami cast Q sentinel
advance 9
assert result = victory
