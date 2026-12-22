# A - Frontline then arc (v3.1, 4x pacing). Hound first; arc over wall_south, clear shot on Mortar.
kurumi channel Q
kurumi focus sentinel
ren flank sentinel
advance 12
simone cast E hound
manami cast Q hound
advance 60
kurumi cast E sentinel
manami cast E 9.6 7.6

# Tick 136 - Heal Kurumi before Bomb and strike from behind.
advance 64
assert dead hound
ren cast Q sentinel
simone cast Q kurumi
advance 40
manami cast Q sentinel

# Tick 252 - Step out of the triple blast and punish the Break.
advance 76
assert broken sentinel
simone move @support_position
advance 32
ren cast Q sentinel
advance 48
simone cast E sentinel
advance 8
manami cast Q sentinel

# Tick 364 - Stop the second Cleave. Reposition Manami to firing position for arc over wall_south.
advance 24
kurumi cast E sentinel
simone focus mortar
advance 40
manami move @firing_position
advance 28
ren cast Q sentinel

# Tick 472 - Pin Mortar from opposite sides and arc Barrage over wall_south.
advance 40
assert dead sentinel
kurumi focus mortar
ren flank mortar
manami cast E 17.2 8

# Tick 552 - Slide clear of wall_south for the closing direct Q.
advance 80
manami move 8 7.5

# Tick 628 - E causes Break at 640 and finish.
advance 76
kurumi cast E mortar
manami cast Q mortar
advance 16
ren cast Q mortar
advance 20
assert result = victory
