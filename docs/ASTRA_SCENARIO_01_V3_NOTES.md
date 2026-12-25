# First Breach v3 · Phase 4 balance certification

**Pass — P4-01 through P4-15 and §33.2.** Both routes won with four survivors and verified replays. All four baseline policies lost. Tactical A cleared in 16.6 seconds with 24 commands. Tactical B took 17.9 seconds and eliminated Mortar before its first triple volley.

## Advice for players

Open with Kurumi's taunt and keep Sentinel facing her. Send Ren around the back while Manami and Simone concentrate on the same target. Save Kurumi's E for the Cleave windup. When Mortar marks the ground, move everyone inside the circle clear before the first pulse. If you rush Mortar, pull the team out of Sentinel's Slam as soon as the artillery falls. Time Ren's rear Q for the overlap between Break and Simone's E.

## Final tuning

Only two damage values changed in `content/combat/tuning.json`. The scenario, 450-tick clock, objective, unit stats, cast times, radii and cooldowns are unchanged. The engine is unchanged.

| Skill field | Original | Final | Design reason |
|---|---:|---:|---|
| `skills.mortar_bomb.damage` | 110 | 160 | Increase the cost of standing together on a marked point. The 18 ticks from cast start to impact still allow a sidestep. |
| `skills.mortar_triple.damage` | 55 | 80 | Three pulses total 240 instead of 165 before modifiers. Moving once can avoid the entire volley. |

Original spam won at tick 324 with 1,316 allied HP and no rear hits. It also won at tick 324 with damage pairs of 150/75, 160/55 and 110/85 (single/triple per pulse). At 160/80, spam left Mortar untouched and took 1,428 skill damage from it. Each winning team took just 160 Mortar skill damage. A dodged the later shots and B eliminated their source. Both kept over 80% of the team's starting 2,080 HP.

## Final baseline results

All six CLI reports record `replayVerified = true`. HP columns are team totals at battle end. Damage columns show allied Health damage only.

| Policy | Result | Tick | Allies alive | Ally HP | Enemy HP | Auto damage | Skill damage |
|---|---|---:|---:|---:|---:|---:|---:|
| Idle | Defeat | 171 | 0 | 0 | 2,349 | 281 | 0 |
| Rush | Defeat | 146 | 0 | 0 | 2,348 | 282 | 0 |
| Spam | Defeat | 211 | 0 | 0 | 877 | 289 | 1,464 |
| Spam with skills disabled | Defeat | 163 | 0 | 0 | 2,329 | 301 | 0 |
| [Tactical A](tactical-a.dsl) | Victory | 166 | 4 | 1,763 | 0 | 518 | 2,112 |
| [Tactical B](tactical-b.dsl) | Victory | 179 | 4 | 1,687 | 0 | 500 | 2,130 |

## Tactical A · Clear the melee group

[Report](tactical-a.report.json) · [Verified replay](tactical-a.replay.json) · 7 movement orders and 17 skill commands

- **Ticks 0–33.** Taunt Sentinel and Hound. Simone marks Hound for Manami's Q. Kurumi interrupts Cleave at 21. Manami's barrage hits both enemies on all three pulses and kills Hound at 33.
- **Ticks 34–112.** Heal Kurumi, then stack Break on Sentinel. Break cancels Slam at 62. Simone leaves the triple volley at 63 and moves toward Mortar at 91, dodging the next bomb too. Kurumi stops Cleave at 94. Ren hits from behind at 38, 75 and 112, killing Sentinel on the third strike.
- **Ticks 118–166.** Kurumi closes from the front while Ren flanks Mortar. Kurumi's E breaks Mortar at 160 and cancels its bomb. Ren's rear hit at 165 and Manami's shot at 166 finish the fight.

## Tactical B · Rush the artillery

[Report](tactical-b.report.json) · [Verified replay](tactical-b.replay.json) · 9 movement orders and 19 skill commands

- **Ticks 0–54.** Kurumi holds the center and interrupts Cleave at 21. Ren flanks Mortar while Simone applies vulnerability and Manami fires Q then E. Ren's rear strike lands at 49. The last barrage pulse kills Mortar at 54, one tick before triple bombs become available.
- **Ticks 55–136.** Complete the retreat from Slam, which hits nobody at 63. Stop Cleave at 87. Sentinel breaks at 105. Simone's E lands at 109, setting up Ren's 371-damage rear strike at 128. Hound breaks Kurumi at 130, ending taunt. Manami's barrage kills Hound at 136.
- **Ticks 156–179.** Restart taunt after Kurumi recovers. Interrupt Slam at 159, land another rear hit at 167 and finish Sentinel with Manami's Q at 179.

## Gate audit

The first six rows use the specified policy or script. A is the designated run for P4-07 through P4-15. B independently meets the same thresholds. Ticks below refer to resolved effects unless labeled otherwise.

| Gate | Requirement | Observed evidence | Verdict |
|---|---|---|---|
| P4-01 | Idle loses | Defeat at 171 | Pass |
| P4-02 | Rush loses | Defeat at 146 | Pass |
| P4-03 | Spam loses | Defeat at 211 | Pass |
| P4-04 | Spam with skills disabled loses | Defeat at 163, zero skill damage | Pass |
| P4-05 | A wins and replay verifies | Victory, CLI verified tick 166 | Pass |
| P4-06 | B wins and replay verifies | Victory, CLI verified tick 179 | Pass |
| P4-07 | Finish by tick 420 | A 166, B 179 | Pass |
| P4-08 | At least 2 allies survive | A 4, B 4 | Pass |
| P4-09 | At most 36 accepted commands | A 24, B 28 | Pass |
| P4-10 | At most 2 taunt activations | A 1 at tick 0, B 2 at ticks 0 and 156 | Pass |
| P4-11 | At least 2 Ren rear Q hits | A 4 at 38/75/112/165, B 4 at 49/90/128/167 | Pass |
| P4-12 | At least 1 enemy Break | A 2 at 62/160, B 1 at 105 | Pass |
| P4-13 | Interrupt or dodge at least 2 committed attacks | A 2 interrupts at 21/94, B 3 at 21/87/159 | Pass |
| P4-14 | At least 60% allied skill damage | A 2,112 / 2,630 = 80.30%, B 2,130 / 2,630 = 80.99% | Pass |
| P4-15 | At least 3 pilots contribute skill effects | Both 4. See contributions below. | Pass |
| §33.2 | Different first kill or at least 4 different opening commands | A Hound at 33, B Mortar at 54. Eight of ten command positions differ. | Pass |

### Skill contributions

| Pilot | A | B |
|---|---:|---:|
| Ren | 839 skill damage | 948 skill damage |
| Kurumi | 192 skill damage, 2 interrupts | 165 skill damage, 3 interrupts |
| Manami | 1,081 skill damage | 1,017 skill damage |
| Simone | 170 skill healing, 2 vulnerabilities | 340 skill healing, 2 vulnerabilities |

### Verification method

- Validated both content files and ran all six policies against the final values. Both exported replays passed `node combat-cli.mjs verify` and embed the final content.
- Used report totals for commands, rear hits, enemy Breaks and interrupts. Counted only `skill_start` events for `kurumi_taunt`. P4-13 uses recorded interrupts alone, excluding misses and Break cancellations.
- Divided allied skill damage by allied skill plus auto damage. Excluded healing, Break damage and enemy attacks. Matched vulnerability applications and enemy deaths to replay events.
- Compared the first ten accepted replay command objects without sequence numbers or ticks. Positions 1–5, 7, 8 and 10 differ. Six commands per opening are unique even when order is ignored.
