# A - Hound first. Keep both melee enemies in the barrage.
kurumi channel Q
kurumi focus sentinel
ren flank sentinel
advance 3
simone cast E hound
manami cast Q hound
advance 15
kurumi cast E sentinel
manami cast E 9.6 7.6

# Tick 34 - Heal the bomb hit and strike from behind.
advance 16
assert dead hound
ren cast Q sentinel
simone cast Q kurumi
advance 10
manami cast Q sentinel

# Tick 63 - Step out of the triple blast and punish the Break.
advance 19
assert broken sentinel
simone move @support_position
advance 8
ren cast Q sentinel
advance 12
simone cast E sentinel
advance 2
manami cast Q sentinel

# Tick 91 - Stop the second Cleave. Move Simone out of the bomb.
advance 6
kurumi cast E sentinel
simone focus mortar
advance 10
manami focus mortar
advance 7
ren cast Q sentinel

# Tick 118 - Pin Mortar from opposite sides and break its cast.
advance 10
assert dead sentinel
kurumi focus mortar
ren flank mortar
manami cast E 17.2 8
advance 39
kurumi cast E mortar
manami cast Q mortar
advance 4
ren cast Q mortar
advance 5
assert result = victory
