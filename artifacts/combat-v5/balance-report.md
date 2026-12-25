# First Breach v5 — Certification & Balance Report

- **Commit:** `522aea6ef980eb36a2feec8736255dda36b175f2`
- **Ruleset / Schema:** `tactical-v5` / `schemaVersion: 5`
- **v3/v4 Artifact Immutability:** PASS (`artifacts/combat-v3/`, `artifacts/combat-v4/`, `scripts/certify-v31.mjs`, `scripts/certify-v4.mjs` byte-identical; v3 & v4 replays rejected at `/schemaVersion`)
- **Owner Playtest Readability:** PENDING

## Baselines (4 Mindless Defeats + Tunable Team Auto)

| Policy | Result | End Tick | Verified | Skill Damage | Aegis Blocks | Remaining Enemy HP | Replay SHA-256 (prefix) |
|---|---|---:|:---:|---:|---:|---:|---|
| idle | defeat | T=592 | true | 0 | 0 | 2330 | `9e439c4f3d63` |
| rush | defeat | T=646 | true | 0 | 0 | 2370 | `279fbde42def` |
| spam | defeat | T=965 | true | 1290 | 5 | 943 | `87a882a312d5` |
| no-skills | defeat | T=646 | true | 0 | 0 | 2370 | `b6bbcf8c8bc6` |
| team-auto | defeat | T=619 | true | 1154 | 7 | 1185 | `d70a8ce5ec30` |

## Tactical Routes (A–E Victories & M Diagnostic)

| Route | Result | End Tick | Survivors | Cmds | Skill Share | Aegis Blocks | Pulses | Wall-Slams | Pushbacks | Interrupts | Key v5 Proof |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| tactical-a | victory | T=1150 | 3/4 | 30 | 77.2% | 4 | 6 | 0 | 8 | 2 | Hound 1st (T=113), 2 rear Q, Barrage over wall_south (3) |
| tactical-b | victory | T=779 | 3/4 | 27 | 81.6% | 6 | 6 | 0 | 10 | 1 | Mortar 1st (T=257), angle recovery, 4 rear Q |
| tactical-c | victory | T=1286 | 4/4 | 31 | 73.8% | 4 | 6 | 1 | 9 | 3 | Break+Vuln + Wall-Slam (enemy_mortar:23@T=859) |
| tactical-d | victory | T=695 | 4/4 | 24 | 82.1% | 8 | 6 | 0 | 6 | 1 | Destroyed cover_north@T=170, 4/4 survivors |
| tactical-e-auto-assist | victory | T=866 | 4/4 | 6 | 79.7% | 3 | 10 | 0 | 8 | 0 | Team Auto ON + tactic swap + 4 manual AoE dodges -> 4/4 Victory |
| tactical-m | diagnostic | T=155 | 4/4 | 8 | — | — | — | — | — | 1 | Low-cover diagnostic: covered 141@T=155 |
