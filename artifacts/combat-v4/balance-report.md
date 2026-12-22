# First Breach v4 — Certification & Balance Report

- **Commit:** `11cb435edda4aa71ad9fa8ab3f50969d0a34bf57`
- **Ruleset / Schema:** `tactical-v4` / `schemaVersion: 4`
- **Protected v3 Base Equality (`9a95bc1`):** PASS (all legacy HP, damage, Break, heal, energy, cooldown, phase, range, spawn, anchor, and obstacle numbers preserved)
- **v3 Artifacts Immutability:** PASS (`artifacts/combat-v3/` byte-identical; owner blob `1e04596e5c9d4f8d44067120b5b79015c19ede53` rejected pre-simulation at `/schemaVersion`)
- **Owner Playtest Readability (P4-17):** PENDING Shiny playtest

## Baselines (All 4 Actual Defeats)

| Policy | Result | End Tick | Verified | Skill Damage | Replay SHA-256 (prefix) |
|---|---|---:|:---:|---:|---|
| idle | defeat | T=689 | true | 0 | `166d783e9369` |
| rush | defeat | T=654 | true | 0 | `1085856f4645` |
| spam | defeat | T=1566 | true | 1567 | `64be72fb0c5e` |
| no-skills | defeat | T=673 | true | 0 | `c10c99b8dead` |

## Tactical Routes (A–D Victories & M Diagnostic)

| Route | Result | End Tick | Survivors | Cmds | Skill Share | Rear Q | Interrupts | Key v4 Proof |
|---|---|---:|---:|---:|---:|---:|---:|---|
| tactical-a | victory | T=841 | 4/4 | 28 | 83.1% | 5 | 3 | Hound 1st (T=113), lunge gap 1331mm, Barrage over wall_south (3 shells) |
| tactical-b | victory | T=1109 | 4/4 | 32 | 76.3% | 5 | 2 | Mortar 1st (T=249), repositioned clear shot (202@T=155), 2 interrupts |
| tactical-c | victory | T=1161 | 4/4 | 31 | 77.5% | 5 | 2 | Break+Vuln stack amplified hit: 22@T=356, 371@T=373, 20@T=378, 22@T=394 |
| tactical-d | victory | T=954 | 4/4 | 28 | 70.5% | 3 | 2 | Destroyed cover_north@T=170, then clear Q 202@T=230 through former footprint |
| tactical-m | diagnostic | T=135 | 4/4 | 8 | — | — | 1 | Low-cover diagnostic: covered 141@T=135 through intact cover_north |

## Shared-ID Multi-Target Delivery Evidence (A–D Combined)

- **Melee auto cleave (2+ opponents, shared `zoneId`):** tactical-a zone#6 -> [enemy_sentinel, enemy_hound]; tactical-b zone#6 -> [enemy_sentinel, enemy_hound]; tactical-b zone#10 -> [enemy_sentinel, enemy_hound]
- **Offensive direct burst (2+ opponents, shared `projectileId`):** tactical-a proj#4 -> [enemy_sentinel, enemy_hound]; tactical-b proj#6 -> [enemy_sentinel, enemy_hound]; tactical-d proj#30 -> [enemy_sentinel, enemy_hound]
- **Heal burst (2+ allies positive HP, shared `projectileId`):** tactical-a proj#17 -> [ally_manami, ally_simone]; tactical-a proj#20 -> [ally_manami, ally_simone]; tactical-a proj#33 -> [ally_ren, ally_kurumi]
- **Vulnerability burst (2+ enemies, shared `projectileId`):** tactical-a proj#3 -> [enemy_sentinel, enemy_hound]; tactical-d proj#26 -> [enemy_sentinel, enemy_hound]

## Unchanged v3 Script Divergence on v4

| v3 Script | Earliest Divergence on v4 |
|---|---|
| `artifacts/combat-v3/tactical-a.dsl` | T=136: ASSERTION_FAILED (line 14: Assertion failed: dead hound) |
| `artifacts/combat-v3/tactical-b.dsl` | T=220: ASSERTION_FAILED (line 25: Assertion failed: dead mortar) |
| `artifacts/combat-v3/tactical-c.dsl` | T=496: ACTOR_DEAD (line 42: Actor "ally_manami" is dead) |
| `artifacts/combat-v3/tactical-d.dsl` | T=624: ACTOR_BROKEN (line 40: Actor "ally_kurumi" is broken) |
| `artifacts/combat-v3/tactical-m.dsl` | T=680: TARGET_DEAD (line 47: Target "enemy_sentinel" is dead) |
