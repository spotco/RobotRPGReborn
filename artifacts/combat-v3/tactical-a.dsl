# A - Frontline then arc (v3.1). Hound first; arc over wall_south, clear shot on Mortar.
kurumi channel Q
kurumi focus sentinel
ren flank sentinel
advance 3
simone cast E hound
manami cast Q hound
advance 15
kurumi cast E sentinel
manami cast E 9.6 7.6

# Tick 34 - Heal Kurumi before Bomb and strike from behind.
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

# Tick 91 - Stop the second Cleave. Reposition Manami to firing position for arc over wall_south.
advance 6
kurumi cast E sentinel
simone focus mortar
advance 10
manami move @firing_position
advance 7
ren cast Q sentinel

# Tick 118 - Pin Mortar from opposite sides and arc Barrage over wall_south.
advance 10
assert dead sentinel
kurumi focus mortar
ren flank mortar
manami cast E 17.2 8

# Tick 138 - Slide clear of wall_south for the closing direct Q.
advance 20
manami move 8 7.5

# Tick 157 - E causes Break at 160 and finish.
advance 19
kurumi cast E mortar
manami cast Q mortar
advance 4
ren cast Q mortar
advance 5
assert result = victory
