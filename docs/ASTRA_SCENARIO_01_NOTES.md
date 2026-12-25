# First Breach | RobotRPGReborn Tactical Combat v2

**Phase 4 verdict — `human_playtest_ready`**  
All 15 mandatory §23.9 gates passed. Both target orders won S with all four pilots. All three naive policies lost, as did the reference plan with any one pilot's skills disabled. These are deterministic CLI results. Human difficulty and readability still need a live playtest.

## Player brief

Eliminate the Sentinel and Mortar within 450 ticks (45 seconds of simulation). Keep at least three pilots alive. Try to bring all four home. You can pause as long as you like.

The Sentinel takes only 55% of normal frontal damage from non-blast attacks while unbroken. The Mortar commits to a patch of ground before firing. Decide whether to pin the Sentinel and break its casts first or send a team past it to silence the gun. When an enemy is Broken, frontal plating stops helping it and your damage gets a 150% multiplier. Watch its facing and the impact area indicated by the telegraph's center and hit list.

### Starting board

North is +z. Every character is one cell. The center column is x = 0.

```text
 z   -8      0       +8    x
 6   .................
 5   ...........A.....
 4   ........r........
 3   ......w..........
 2   ....#...G....e...
 1   ....#.v..........
 0   ....#...f..==....
-1   ....#............
-2   ........K........
-3   ......R...p......
-4   ........SsM......
-5   .................
-6   .................

R Ren       K Kurumi      M Manami     S Simone
G Sentinel  A Mortar      # high wall  = low cover (60 HP)
. open      lowercase letters mark walkable anchors
```

| Mark | Anchor | (x, z) | Use |
|---|---|---|---|
| f | `@front` | (0, 0) | Meet the advancing guard |
| v | `@vault` | (-2, 1) | Ren's four-cell opening Vault |
| w | `@west_route` | (-2, 3) | Pass inside the high wall |
| r | `@rear` | (0, 4) | Cross behind the initial guard position |
| e | `@east_route` | (5, 2) | Shoot across the guard's flank |
| s | `@support` | (1, -4) | Sidestep the first shell |
| p | `@spotter` | (2, -3) | Move Simone into Expose range of the gun |

The west lane spans x = -3 through -1, z = 0 through 5. The east lane spans x = 5 through 7, z = -1 through 5. The rear arc moves with the target. Use `rear` on a cast to follow it.

## How to play by hand

Open PowerShell in this directory with Node available. For a blind test, play once before reading the solutions below. Run these commands to validate and start paused.

```powershell
node combat-cli.mjs validate --scenario scenario.json --tuning tuning.json
node combat-cli.mjs init --scenario scenario.json --tuning tuning.json --out session.json
function Invoke-BreachOrder([string]$Command) {
    node combat-cli.mjs exec --session session.json --command $Command
}
```

1. Inspect the board with `Invoke-BreachOrder 'inspect map'`. Preview a route with `Invoke-BreachOrder 'preview ren flank enemy_guard either'`. Read the TELEGRAPHS, RELATIONS and queues after each advance.
2. Issue one quoted DSL line per call, for example `Invoke-BreachOrder 'plan kurumi draw enemy_guard'`. Give all four pilots orders before moving time. `order` replaces a queue and `then` appends. Keep free autos enabled. A queued `seek` cast can move into range and wait for energy or cooldown.
3. Use `Invoke-BreachOrder 'advance 3s on enemy_cast,break,death'` to stop for decisions. Use `Invoke-BreachOrder 'advance 1t'` to step. Check who is inside the impact area and how much Break is still needed before committing another attack. Reissue orders as needed.
4. After victory or defeat, run `Invoke-BreachOrder 'inspect metrics'`. Record rank, tick, casualties, the first cast that got through and whether you understood how to avoid it. Save your attempt with `node combat-cli.mjs export-replay --session session.json --out player.replay.json` and verify it with `node combat-cli.mjs verify --replay player.replay.json`.
5. Run `node combat-cli.mjs reset --session session.json` and try the opposite target order. For a guided run, open either strategy file and enter each nonblank, non-comment line using `Invoke-BreachOrder '<line>'`. Use its advances exactly, without extra steps. `observe` is read-only.

| Pilot | Q | E | F |
|---|---|---|---|
| Ren | Cut | Vault | Sever |
| Kurumi | Challenge | Ram | Bulwark |
| Manami | Lance | Spike | Salvo |
| Simone | Mend | Relay | Expose |

## What happened in the final encounter

HP is the team total remaining. Event ticks are zero-based. A kill on tick 165 produces a terminal snapshot at 166.

| Policy | Outcome | Ticks | Allies | Ally HP | Enemy HP | Skill % | Enemy Breaks / interrupts | Ren rear hits |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| idle | Defeat F | 87 | 2 | 241 | 1,185 | 0 | 0 / 0 | 0 |
| rush | Defeat F | 66 | 2 | 235 | 1,180 | 0 | 0 / 0 | 0 |
| spam | Defeat F | 166 | 2 | 294 | 623 | 74 | 2 / 0 | 0 |
| Reference | Victory S | 166 | 4 | 673 | 0 | 82 | 4 / 4 | 6 |
| Alternate | Victory S | 163 | 4 | 731 | 0 | 80 | 4 / 3 | 6 |

All naive defeats were `insufficient_survivors`. Idle lost Kurumi and then Simone. Rush lost both melee pilots on tick 65. Spam matched the reference duration and exceeded the 70% skill threshold, yet neither Break interrupted a cast. Ren fell at 73 and Kurumi at 165. The guard still had 203 HP and the gun all 420.

### Reference — pin, break, turn north

Use `strategy_win.txt`. The four decision points below are paused snapshots.

| Tick | Orders and observations |
|---:|---|
| 0 | Draw the guard with Kurumi, assault its rear with Ren, suppress with Manami and enable Ren with Simone. Append Simone's move to `@support`. The shell centered on (0, -2) misses her by one sidestep. Braced Kurumi takes 35. |
| 38 | Quake is due at 52. Pair Ram and Spike with a fresh rear Cut. Follow with Challenge, Lance, Sever and another Expose / Relay. Quake breaks at 48. Accept the second shell at 65 to finish the guard at 70. |
| 72 | Ren has 97 HP. Mend restores 64 at 74. Send Kurumi toward the gun with Ram, route Ren around it, queue Spike then Lance and have Simone Expose it. Kurumi's auto breaks the shell at 99. |
| 145 | The next shell targets Ren's cell (4, 6) at 161. Ram interrupts at 148. Expose plus Break lifts Lance to 86 damage at 163, leaving 1 HP for Ren's auto. |

The key opening calculation is **42 Spike + 5 Kurumi auto + 8 Lance + 2 Simone auto + 50 Ram + 3 Ren auto = 110 Break**. Hammer stops at 10. Ren's rear Cut and Sever hit for 120 and 187 at 13 and 20. The guard deals zero damage across the fight. Final HP in Ren, Kurumi, Manami, Simone order is 149, 224, 145, 155.

### Alternate — raid the Mortar first

Use `strategy_win_alt.txt`. Kurumi holds center while Ren vaults to `@vault`, Manami opens Lance / Spike / Lance on the gun and Simone advances via `@spotter` to Expose and Relay. Ren's rear Sever deals 187 at 37. At 40, order Kurumi's next Ram and send Manami around the east cover. Hammer breaks at 43 and the gun dies at 44, before its second shell.

At the death stop (45), turn Ren south. Manami reaches (5, 2) at 64. At the Quake stop (71), combine Ram and Spike and give **Manami** the next Relay. Quake breaks at 79. At the Hammer stop (107), Challenge braces Kurumi for a 31-damage hit. The next Spike and Ram stop Quake at 153. Manami finishes at 162. Final HP is 180, 257, 139, 155. Neither solution suffered an allied Break or an interrupted or fizzled allied skill.

## Tuning log

Only the two archetype HP values changed in `tuning.json`. They apply to all instances using this tuning file. The arena, spawns, enemy damage, skill costs, AI, 450-tick clock and three-survivor objective stayed fixed.

| Pass | Change | Measured result and decision |
|---|---|---|
| 0 | Starter guard 540, gun 235 | Idle F87, rush F66, spam B214 with 3 pilots and 418 HP. Spam needed no rear hits or interrupts. |
| 1 | Sentinel 540 → 800 | Spam F166, 2 pilots, 294 HP, 438 enemy HP. The coordinated route won S121 with 685 HP and 3 interrupts. Too short for gate 14. |
| 2 | Mortar 235 → 420 | Spam F166 with 623 enemy HP. The same short script won S244 with 584 HP but left a long auto-attack finish. The gun now lived to telegraph another shell. |
| 3 | Keep 800 / 420. Move `@support` from (1, -3) to (1, -4), add `@vault` and `@spotter`, update the brief. | Named cells reproduce the tested routes. Reference S166, alternate S163, spam F166. No further stat changes. |

### Command experiments

| Trial | Observation | Adjustment |
|---|---|---|
| Opening without a sidestep | Simone took 65 at 17. | One eastward step after Relay kept Simone at full HP. |
| Early second Cut and Lance | At 90, Ren had 16 HP and the guard had 22. Swapping in a delayed Spike left Ren at 28 HP and broke Hammer too late to prevent Quake. | Start the second burst after Quake begins. A move out and back still took the shell at 65. Mend after impact. |
| Additional late rear Cut | S153, 673 HP. Two ablations tried to command a dead Ren. | Let the queued Lance finish the burst. A spare queued Sever never fired and was removed. |
| Event stops throughout the reference | S186, 661 HP. The Manami ablation reached defeat before the last order. | Use fixed advances of 38, 34 and 73 ticks, then advance to outcome. All ablations now complete cleanly. |
| Mortar raid without a finishing Cut | Gun still had 6 HP at 65. Ren fell to 37 HP by 97. | Queue Cut after Sever, kill the gun at 44, then use event stops to react to the guard. S163. |

**Timing check.** For each of the first three reference advances separately, change its duration by −5, −3, −1, +1, +3 or +5 ticks and leave subsequent durations unchanged. All 18 runs won with four survivors in 164–216 ticks. Seventeen earned S. Starting the second burst at 33 instead of 38 earned B with 310 HP and two interrupts. The encounter rewards waiting for Quake while allowing recovery from an early commitment.

## §23.9 certification

| # | Mandatory gate | Status | Final evidence |
|---:|---|---|---|
| 1 | Valid scenario and tuning | PASS | `ok=true`, 0 errors, 0 warnings |
| 2 | Exact reference verification | PASS | `win.replay.json`, 26 operations, 166 ticks, `firstMismatch=null` |
| 3 | Idle loses | PASS | F, 87 ticks, 2 pilots, 1,185 enemy HP |
| 4 | Rush loses | PASS | F, 66 ticks, 2 pilots, 1,180 enemy HP |
| 5 | Spam loses | PASS | F, 166 ticks, 2 pilots, 623 enemy HP. Replay verified 609 operations, 166 ticks, no mismatch |
| 6 | Reference wins | PASS | `victory`, `eliminated`, rank S, 0 enemies |
| 7 | Four survivors | PASS | 4/4, 673/780 HP |
| 8 | Skill damage ≥70% | PASS | CLI 82%, 1,008 skill / 1,220 total, 212 auto |
| 9 | ≥1 enemy Break | PASS | 4 Breaks, 4 interrupts at 10, 48, 99, 148 |
| 10 | ≥1 Ren rear skill hit | PASS | 6 rear hits, 693 skill damage |
| 11 | ≥1 successful Challenge or Bulwark | PASS | 2 Challenges, taunt and brace applied at 0 and 45 |
| 12 | Manami ≥15% of damage | PASS | 285 / 1,220 = 23.36% |
| 13 | ≥1 effective Simone support action | PASS | 2 Relays of 35 energy at 5 and 50, 1 Mend of 64 HP at 74, 4 Expose applications |
| 14 | 150–400 ticks | PASS | 166 ticks, 16.6 seconds |
| 15 | Distinct second verified win | PASS | Mortar first, S, 4/4, 731 HP, 978 / 1,220 skill damage (80%). `win_alt.replay.json`, 32 operations, 163 ticks, `firstMismatch=null` |

### Individual skill ablations

Each row reuses the complete reference script with one `--disable-skills` argument. The CLI substitutes one-tick waits for that pilot's casts, including casts inside macros. Other orders and free autos remain active. All four runs completed, verified and ended in `insufficient_survivors`. No failed DSL command counts as a loss.

| Skills disabled | Grade | Tick | Alive | Ally HP | Enemy HP | Breaks / interrupts | Ren rear hits |
|---|---|---:|---:|---:|---:|---:|---:|
| None | S | 166 | 4 | 673 | 0 | 4 / 4 | 6 |
| `ally_ren` | F | 210 | 2 | 104 | 724 | 3 / 3 | 0 |
| `ally_kurumi` | F | 168 | 2 | 58 | 490 | 1 / 0 | 3 |
| `ally_manami` | F | 152 | 2 | 300 | 295 | 2 / 1 | 6 |
| `ally_simone` | F | 230 | 2 | 300 | 180 | 4 / 3 | 5 |

Ren's burst converts the Break windows into kills. Without Kurumi the team interrupts nothing. Without Manami it still lands six rear hits but interrupts only one cast. Without Simone it still causes four Breaks but leaves 180 HP on the board. **4 of 4** ablations meet the diagnostic minimum of two losses or grade drops. This establishes dependence for this fixed plan. A player could adapt orders after losing a skill.

## Reproduce the evidence

Run from this directory in PowerShell. The first loop reports both scripted wins and the three naive policies. The second loop tests individual ablations. The last loop checks every saved replay against its recorded inputs. The reported skill percentage uses the CLI's integer value.

```powershell
$combat = @('--scenario','scenario.json','--tuning','tuning.json')
node combat-cli.mjs validate @combat
foreach ($policy in 'idle','rush','spam','win','win_alt') {
    if ($policy -like 'win*') {
        node combat-cli.mjs baseline @combat --policy script --script "strategy_$policy.txt"
    } else {
        node combat-cli.mjs baseline @combat --policy $policy
    }
}
foreach ($pilot in 'ally_ren','ally_kurumi','ally_manami','ally_simone') {
    node combat-cli.mjs baseline @combat --policy script --script strategy_win.txt --disable-skills $pilot
}
foreach ($file in Get-ChildItem -File -Filter '*.replay.json') {
    node combat-cli.mjs verify --replay $file.Name
}
```

To regenerate the three artifacts under their original filenames, run the following. These commands overwrite the saved copies.

```powershell
node combat-cli.mjs run --scenario scenario.json --tuning tuning.json --script strategy_win.txt --replay win.replay.json
node combat-cli.mjs run --scenario scenario.json --tuning tuning.json --script strategy_win_alt.txt --replay win_alt.replay.json
node combat-cli.mjs baseline --scenario scenario.json --tuning tuning.json --policy spam --replay naive_spam.replay.json
```
