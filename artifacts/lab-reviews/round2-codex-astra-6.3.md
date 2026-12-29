# Round 2 — Independent Level Designer Re-Verification

**Commit:** `2db8f6b`  
**Ruleset:** `tactical-lab-v6`  
**Live CLI invocations:** 178

## VERDICT: CHANGES REQUESTED

Both original functional blockers are fixed in their exact Round 1 reproduction scenarios. The Lab is substantially improved.

However, additional controlled testing revealed a **false victory involving compound capture objectives** and an **incorrect objective-child failure display**. These prevent unconditional approval.

[Complete Round 2 CLI transcript](./tmp/review-astra/round2/transcript.txt)

## 1. Mandatory findings

| Finding | Round 2 result |
|---|---|
| B1 — Contested capture parity | **PASS** on original repro |
| B2 — Checkpoint policy execution | **PASS** |
| I1 — Reinforcement schedule | **PASS** |
| I2 — Compound objective inspection | **PARTIAL** |
| I5 — Compact column separation | **PASS** |

### B1 — Contested capture parity

I reused both original fixtures without modification.

| At T10 | Standalone | Compound `all` |
|---|---:|---:|
| Validation | PASS | PASS |
| Owner | Contested | Contested |
| Capture | 10/10 | 10/10 |
| Objective | 100% | 100% |
| Result | Victory | Victory |
| Victory assertion exit | 0 | 0 |

Additional coverage also passed.

- Compound `any` achieved victory at T10.
- Nested `all` containing `any` achieved victory at T10.
- `requireUncontested=true` correctly remained running at 50%, with zero capture progress.
- Conflicting `requireUncontested` values returned exit `2` and `CONFLICTING_CAPTURE_RULE`.

**The original B1 bug is resolved.**

### B2 — Checkpoint policy execution

I initialized a new checkpoint from the original evaluation fixture and executed all four policies.

| Policy | Result | Tick | Commands | Allied HP | Hash |
|---|---|---:|---:|---:|---|
| Idle | Timeout | 900 | 0 | 815 | `2d1234dae88c` |
| Rush | Defeat | 857 | 4 | 0 | `f28df6934561` |
| Spam | Timeout | 900 | 42 | 1,287 | `e597fd298888` |
| Team Auto | Victory | 575 | 1 | 1,858 | `08e80a98c805` |

Fresh-level comparisons matched the first three hashes exactly. Fresh Team Auto produced identical combat outcomes, with zero commands and hash `cfd078a13463`, consistent with enabling automation during initialization.

I also tested an actual T34 branch.

| Policy | Result | Tick | Total commands | Allied HP |
|---|---|---:|---:|---:|
| Idle | Timeout | 900 | 6 | 1,131 |
| Rush | Timeout | 900 | 10 | 566 |
| Spam | Victory | 414 | 30 | 1,863 |
| Team Auto | Victory | 623 | 7 | 2,131 |

Unknown policies were rejected with exit `1` in both comparison modes.

```text
Unknown compare policy "bogus" (expected idle|rush|spam|team-auto)
```

`fast_capture` now displays in full.

**B2 is resolved.**

### I1 — Reinforcement schedule

Both `inspect` and `exec "waves"` returned the following at T0.

```text
status=PENDING trigger=tick@180 warn=20t expectedSpawn=T200
```

Runtime transitions were correct.

```text
T180  status=TELEGRAPHING trigger=tick@180 warn=20t spawnAt=T200
T200  status=SPAWNED trigger=tick@180 warn=20t spawnedAt=T200
```

JSON inspection also exposed the configured trigger, warning duration and expected spawn tick.

### I2 — Compound objective inspection

The original compound fixture now renders correctly.

```text
Tree:
  - compound (mode=all, minAllies=1):
    - captureZone [DONE] zones=[zone_cap=10/10t] requireUncontested=false
    - survive [DONE] 10/10t
```

Nested indentation, target counters and contested settings work. The remaining failure-state issue is documented below.

### I5 — Compact observations

Actual T11 output, abbreviated after the target column.

```text
ALLY        HP       SHD  EN   BR     POSITION    ELEV   TARGET
Warden      911/920  160  78   5/170  3.45,8.00   0.00m  -
Striker     490/490  160  100  0/110  4.61,5.85   0.00m  -

ENEMY     HP       SHD  EN   BR    POSITION    ELEV   TARGET
Marksman  440/440  -    100  0/85  17.73,4.66  1.00m  Engineer
```

No column fusion observed. T180 also correctly separated Striker's `0.81m` elevation from its Marksman target.

## 2. Recommended improvements

| Test | Exact observed result |
|---|---|
| `preview striker move @overlook` | `ok=true`, `pathReachable=false`, `pathReason=DESTINATION_OCCUPIED` |
| `preview striker move @ramp_entry` | `pathReachable=true`, arrival 106 ticks |
| Destination across an impassable wall | `pathReason=BLOCKED_BY_TERRAIN` |
| Warden shield | `predictedShield=160` for all four allies |
| Gravity Vortex | 40 damage, 20 Break, 1,312 mm pull from `(13500,8000)` to `(12197,8145)` |
| Engineer mine at T34 | Impact T65, active T75, expiry T175, radius 1,800 mm, 35 damage, 14 Break |
| Piercing Rail at T37 | 125 damage, 32 Break, `predictedObstacleDamage.cover_mid=60` |
| Striker buff | Haste magnitude 13,500 bps until T106 on three allies |
| Terrain hazard | `delay=40t warn=20t active=40t rest=60t pulse=20t` |
| Unspawned Stalker loadout | HP 450, EN 100, BRK 90, SPD 108, WT 95, radius 450 mm |

The Stalker loadout also correctly exposed Razor Talons, Dash Forward Attack and Cryo Slow Pulse before spawning.

The shield preview estimated T10. Actual application occurred at T11 because the Sapper inflicted one tick of cast pushback at T7. All four shields applied successfully and expired at T111.

The mine produced actual pulses at T75, T95, T115, T135 and T155.

**Remaining preview refinements:** Shield expiry, pull stopping reason, and mine pulse schedule and slow status are still absent from their respective preview summaries.

### Documentation and bounded primitives

- **Auto-continuation confirmed.** `run strat_push.dsl` stopped running at T200. `compare` continued it to victory at T373.
- **Cumulative capture confirmed.** An unoccupied zone retained 43 ticks at T75 and T85, increasing to 81 after re-entry at T150.
- **Individual `unitIds` filters passed.** Warden eligibility permitted capture and triggered the wave at T3. Striker-only eligibility prevented both.
- **Per-spawn AI profiles passed.** Two otherwise identical Stalkers pursued separate zones, reaching Z coordinates 3.53 m and 10.46 m at T60.
- **Hazard activation passed.** A T5 activation trigger produced `dormant` at T0 and `idle(rem=35t)` at T10.
- Targeted zone and objective-child DSL predicates remain unavailable.

## 3. Ridge strategy and replay

I executed the unchanged [Round 1 ridge.dsl](./tmp/review-astra/ridge.dsl).

| Metric | Default | Fast capture |
|---|---:|---:|
| Result | Victory | Victory |
| Tick | 354 | 314 |
| Survivors | 4/4 | 4/4 |
| Allied HP | 2,080 | 2,080 |
| Commands | 10 | 10 |
| Hash | `2bb3b333ed07` | `2bd0da6860c9` |

```text
Exported replay to tmp/review-astra/round2/ridge.replay.json (tick 354, 10 commands)
REPLAY VERIFIED (tick 354)
```

[Verified Round 2 replay](./tmp/review-astra/round2/ridge.replay.json)

**Compatibility finding:** The original saved Round 1 checkpoint returned exit `5` because `expectedSpawnTick` was missing. The archived manual replay also returned exit `5`, reporting projectile `aimY` expected 600, got 1000. Newly generated sessions and replays worked correctly.

## 4. Remaining approval issues

### R2-B1 — Different capture whitelists can produce false victory

**Severity — Blocker**

I created a compound `all` objective containing two capture requirements for the same zone.

- Child A requires `ally_warden`.
- Child B requires `ally_striker`.
- Both require ten ticks.

Only the Warden occupied the capture zone. Striker remained at `(3.50,6.00)`.

Validation succeeded. At T10 the engine awarded victory.

```text
- compound (mode=all, minAllies=1):
  - captureZone [DONE] zones=[zone_cap=10/10t] requireUncontested=false units=[ally_warden]
  - captureZone [DONE] zones=[zone_cap=10/10t] requireUncontested=false units=[ally_striker]
```

The implementation combines eligible unit sets into a shared zone counter. Consequently, the Warden satisfies the Striker-only requirement.

**Required fix:** Reject conflicting capture whitelists for a shared zone, or maintain independent progress per objective child.

[Reproduction fixture](./tmp/review-astra/round2/different/scenario.json) · [Actual objective output](./tmp/review-astra/round2/different-end.txt)

### R2-I2 — Failed objective child displayed as active

**Severity — Important**

I configured a compound objective with a root minimum of one surviving ally and a survival child requiring four.

The Warden died at T34. The engine correctly declared defeat.

```text
Kind: compound | Progress: 33% | Completed: false | Failed: true

Tree:
  - compound (mode=all, minAllies=1):
    - captureZone [ACTIVE] zones=[zone_cap=33/100t] requireUncontested=false
    - survive [ACTIVE] 34/100t
```

The JSON observation explicitly reports `subObjectives[1].failed=true`.

The text formatter hides the child's four-survivor requirement and incorrectly labels that failed child `[ACTIVE]`.

**Required fix:** Render each child's runtime completion and failure state, including its individual `minimumSurvivingAllies`.

[Reproduction fixture](./tmp/review-astra/round2/minimum/scenario.json) · [Text output](./tmp/review-astra/round2/minimum-end.txt) · [JSON evidence](./tmp/review-astra/round2/minimum-json.txt)

## 5. Final designer judgment

The original contested-capture and checkpoint-comparison defects are resolved. Reinforcement inspection, compact observations, tactical previews and loadout discovery are substantially better. The manual ridge strategy remains deterministic and successful.

I would approve after resolving the two remaining compound-objective issues. The false victory is particularly consequential because it can invalidate an encounter designer's acceptance criteria.

**Repository integrity confirmed.** No tracked files were modified. All new evidence is under [tmp/review-astra/round2/](./tmp/review-astra/round2/). The original review fixtures remain intact.

# VERDICT: CHANGES REQUESTED