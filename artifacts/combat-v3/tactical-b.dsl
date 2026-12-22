# B - Angle recovery (v3.1, 4x pacing). Mortar first; Manami moves to (8, 7.5) to clear cover_north.
kurumi focus sentinel
kurumi channel Q
ren flank mortar
manami move 8 7.5
simone move 11.5 5.3
advance 72
kurumi cast E sentinel
advance 24
simone cast E mortar
manami cast Q mortar
advance 48
simone cast Q kurumi
advance 12
manami cast E 17.8 8
advance 24
ren cast Q mortar

# Ticks 204-220 - Clear the Slam radius and send Ren back.
advance 24
simone move 5.8 5.3
advance 12
kurumi move 5.8 8
advance 4
assert dead mortar
manami move 6 10.5
ren flank sentinel
advance 48
manami cast Q hound
advance 40
kurumi focus sentinel

# Tick 336 - Stop Cleave and build Break from the rear.
advance 28
kurumi cast E sentinel
simone cast Q kurumi
advance 8
ren cast Q sentinel

# Tick 416 - Punish Sentinel Break with Vulnerability.
advance 72
assert broken sentinel
simone cast E sentinel
advance 16
manami cast Q hound

# Tick 496 - Follow up against Sentinel and finish Hound with splash.
advance 64
manami cast E 8 8
ren cast Q sentinel

# Tick 624 - Recover from Bite and stop Slam (taunt aura still active).
advance 128
assert dead hound
kurumi cast E sentinel
advance 28
ren cast Q sentinel
advance 28
manami cast Q sentinel
advance 36
assert result = victory
