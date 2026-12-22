# B - Mortar first. Kurumi holds center while the others rush past.
kurumi focus sentinel
kurumi channel Q
ren flank mortar
manami focus mortar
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
advance 18
simone cast E sentinel
advance 4
manami cast Q hound

# Tick 124 - Stack vulnerability and Break, then finish Hound with splash.
advance 16
assert broken sentinel
manami cast E 8 8
ren cast Q sentinel

# Tick 156 - Recover from Bite, restart taunt and stop Slam.
advance 32
assert dead hound
kurumi channel Q
kurumi cast E sentinel
advance 7
ren cast Q sentinel
advance 7
manami cast Q sentinel
advance 9
assert result = victory
