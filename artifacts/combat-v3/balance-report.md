# First Breach v3.1 certification

**PASS** (all technical gates; P4-17 PENDING for Shiny) · audited source 19732f17bff7cf86af5c214d63d53ecd1f961fe6 (run at 19732f17bff7cf86af5c214d63d53ecd1f961fe6) · tactical-v3. A is the predesignated quantitative run. A and B independently meet all combat thresholds. Codex gpt-6.3-astra (High) certified all technical gates after Phase B visual/code re-audit ([final verdict](../../docs/ASTRA_FINAL_VERDICT_V3_1.md)). P4-17 remains pending for Shiny.

## Content and reproducibility

Run npm run build, node scripts/build-test.mjs, then node scripts/certify-v31.mjs. The runner verifies the checked-in A/B DSL, reports and replay objects plus four canonical baseline reports. It reruns the Node acceptance bundle. Browser parity uses independent evidence bound to HEAD and canonical hashes. Rerun that measurement after any build change. See [validation and SHA-256](validation.json), [acceptance](acceptance-results.json), [browser parity](parity-report.json) and [the diagnostic suite](sensitivity.md).

Relative to bbbce10, wall_south Z 12100–14400 → 9650–11950, cover_north Z 4000–4900 → 8100–9000, south_route X 10900 → 11500, firing_position X 6800 → 8000 (mm). Initial readiness for mortar_bomb 10 → 25 and hound_bite 15 → 40. No other content changes. Complete final scenario and tuning are embedded in [A](tactical-a.replay.json) and every full-map replay. The untouched owner replay verifies at Git blob 1e04596e5c9d4f8d44067120b5b79015c19ede53.

## Canonical controls

| Policy | Result T | Team / enemy HP | Orders | Auto / skill HP | Healing | Replay |
| --- | --- | --- | --- | --- | --- | --- |
| idle | defeat 171 | 0 / 2342 | 0 | 288 / 0 | 120 | [verified](baseline-idle.replay.json) |
| rush | defeat 161 | 0 / 2300 | 4 | 330 / 0 | 24 | [verified](baseline-rush.replay.json) |
| spam | defeat 188 | 0 / 918 | 29 | 248 / 1464 | 427 | [verified](baseline-spam.replay.json) |
| no-skills | defeat 147 | 0 / 2318 | 11 | 312 / 0 | 36 | [verified](baseline-no-skills.replay.json) |

## Deliberate runs

| Case | Result T | Survivors | Team / enemy HP | Orders / boundaries | Auto / skill HP | Heal | Class |
| --- | --- | --- | --- | --- | --- | --- | --- |
| a | victory 166 | ren, kurumi, manami, simone | 1783 / 0 | 25 / 16 | 478 / 2152 | 149 | clean win |
| b | victory 179 | ren, kurumi, manami, simone | 1677 / 0 | 27 / 19 | 524 / 2106 | 321 | clean win |
| c | victory 225 | ren, kurumi, manami, simone | 907 / 0 | 24 / 18 | 608 / 2022 | 405 | clean win |
| d | victory 262 | ren, kurumi, manami, simone | 1279 / 0 | 27 / 18 | 687 / 1943 | 476 | clean win |
| m | defeat 255 | — | 0 / 173 | 28 / 19 | 513 / 1944 | 440 | clean defeat |

| Route | First kill T | Spare to 450 / 420 | Move / skill | Skill share | Taunt starts T | Active t / elapsed | Forced enemy-ticks | Rear Q ticks | Enemy Breaks | Replay |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | hound 33 | 284 / 254 | 8 / 17 | 81.8% | 0 | 166 / 166 | 176 | 38, 75, 112, 165 | sentinel 62, mortar 160 | [verified](tactical-a.replay.json) |
| b | mortar 54 | 271 / 241 | 9 / 18 | 80.1% | 0 | 179 / 179 | 313 | 49, 90, 128, 167 | sentinel 96, hound 136, sentinel 167 | [verified](tactical-b.replay.json) |
| c | mortar 54 | 225 / 195 | 9 / 15 | 76.9% | 0 | 120 / 225 | 237 | 48, 84, 120 | sentinel 96, hound 207 | [verified](tactical-c.replay.json) |
| d | mortar 53 | 188 / 158 | 9 / 18 | 73.9% | 0, 156 | 225 / 262 | 388 | 49, 90, 128, 167 | sentinel 94, sentinel 179, hound 215 | [verified](tactical-d.replay.json) |
| m | hound 166 | — | 9 / 19 | 79.1% | 0, 156 | 140 / 255 | 253 | 49, 90, 128, 167 | sentinel 106, hound 146 | [verified](tactical-m.replay.json) |

A clears Hound then Sentinel and fires over the wall. B removes Mortar before Triple and avoids Slam. C uses Kurumi E at 93 to push Sentinel into Break at 96, then applies Vulnerability at 109. Manami Q hits for 303 at 117 and Ren rear Q for 371 at 120 before expiry at 121. The Break cancellation earns no interrupt credit. M accepts covered shots. D removes the obstruction first.

## Pilot contribution

HP totals are capped at actual HP lost or restored. Break and healing are excluded from skill share. Each A/B pilot contributes positive skill damage or healing. Focus and flank orders start autonomous pursuit. Ren completes the flank, Kurumi holds one aura throughout and Simone heals automatically without repeated input.

| Route | Pilot | Basic HP | Skill HP | Auto heal | Skill heal | Damage taken | Basic attacks | Distance mm |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | ren | 165 | 863 | 0 | 0 | 241 | 14 | 19927 |
| a | kurumi | 106 | 192 | 0 | 0 | 157 | 10 | 9410 |
| a | manami | 135 | 1097 | 0 | 0 | 0 | 10 | 7490 |
| a | simone | 72 | 0 | 48 | 101 | 48 | 8 | 6151 |
| b | ren | 162 | 824 | 0 | 0 | 81 | 12 | 26541 |
| b | kurumi | 153 | 165 | 0 | 0 | 467 | 14 | 5240 |
| b | manami | 137 | 1117 | 0 | 0 | 16 | 12 | 8658 |
| b | simone | 72 | 0 | 48 | 273 | 160 | 8 | 14099 |
| c | ren | 193 | 783 | 0 | 0 | 389 | 16 | 27741 |
| c | kurumi | 163 | 110 | 0 | 0 | 898 | 16 | 5240 |
| c | manami | 204 | 1129 | 0 | 0 | 131 | 18 | 8658 |
| c | simone | 48 | 0 | 132 | 273 | 160 | 5 | 14099 |
| d | ren | 207 | 824 | 0 | 0 | 97 | 15 | 26541 |
| d | kurumi | 191 | 165 | 0 | 0 | 1020 | 19 | 5240 |
| d | manami | 261 | 954 | 0 | 0 | 160 | 21 | 8032 |
| d | simone | 28 | 0 | 192 | 284 | 0 | 3 | 14099 |
| m | ren | 204 | 948 | 0 | 0 | 496 | 16 | 27100 |
| m | kurumi | 114 | 165 | 0 | 0 | 1156 | 13 | 5240 |
| m | manami | 151 | 831 | 0 | 0 | 466 | 12 | 8032 |
| m | simone | 44 | 0 | 156 | 284 | 402 | 5 | 14099 |

## Stops and movement

Each interrupt counts once. [Counterfactuals](interrupt-controls.json) omit just that E through the last scheduled impact. Shown HP is the measured damage from that action in the fork, separate from interrupted action count. These local differences cannot be added to predict final HP.

| Route | Instance | Skill | Interrupt T | Suppressed T | Damage in omission fork |
| --- | --- | --- | --- | --- | --- |
| a | 5 | sentinel_cleave | 21 | 30 | kurumi 145 |
| a | 17 | sentinel_cleave | 94 | 102 | kurumi 145 |
| b | 3 | sentinel_cleave | 21 | 30 | kurumi 145, manami 145 |
| b | 14 | sentinel_cleave | 87 | 95 | kurumi 145 |
| b | 23 | sentinel_slam | 159 | 163 | ren 115, kurumi 115, manami 115 |
| c | 3 | sentinel_cleave | 21 | 30 | kurumi 145, manami 145 |
| d | 3 | sentinel_cleave | 21 | 30 | kurumi 145, manami 145 |
| d | 13 | sentinel_cleave | 87 | 95 | kurumi 145 |
| d | 23 | sentinel_slam | 159 | 163 | ren 115, kurumi 115, manami 115 |
| m | 3 | sentinel_cleave | 21 | 30 | kurumi 145, manami 145 |
| m | 15 | sentinel_cleave | 87 | 95 | kurumi 145 |
| m | 27 | sentinel_slam | 159 | 163 | ren 115, kurumi 115, manami 70 |

For area avoidance, test the ally against the locked footprint and LOS at the pre-movement commitment boundary. Require a subsequent movement intent, survival, absence from the resolved victim list and zero pulse damage. One example per action, excluding interrupted instances. Focus counts as a movement intent. Spam motion earns no deliberate strategy credit.

| Route | Instance | Commit T | Skill | Exposed ally | Move T | Avoided T |
| --- | --- | --- | --- | --- | --- | --- |
| a | 13 | 55 | mortar_triple | simone | 63 | 74 |
| a | 18 | 90 | mortar_bomb | simone | 91 | 108 |
| b | 12 | 45 | sentinel_slam | simone | 51 | 63 |
| c | 12 | 45 | sentinel_slam | simone | 51 | 63 |
| d | 12 | 45 | sentinel_slam | simone | 51 | 63 |
| m | 12 | 45 | sentinel_slam | simone | 51 | 63 |
| m | 13 | 55 | mortar_triple | kurumi | 77 | 78 |

## Matched terrain controls

Map names denote the piece removed. Empty removes all obstacles. The [complete evidence](terrain-controls.json) includes coordinates, predictions, obstacle HP, actual hit geometry, rejections and replay paths. Partial probes stop at a declared checkpoint. Hit triples give T / damage / remaining Mortar HP.

| Fork | Removal | Cast T | Manami mm | Mortar mm | Line or rejection | Estimate | Resolved triples | Result T / team HP |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| [m](tactical-m.replay.json) | none | Q 24 | 8388,8844 | 17800,8000 |  covered | 94 | 33/141/502 | defeat 255 / 0 |
| [angle-full](sensitivity/angle-full.replay.json) | none | Q 24 | 8000,7500 | 17800,8000 |  clear | 135 | 33/202/448 | victory 179 / 1677 |
| [wall-full-q](sensitivity/wall-full-q.replay.json) | none | Q 24 | 8000,10200 | 17800,8000 | BLOCKED blocked | — | — | running 40 / 1885 |
| [wall-full-e](sensitivity/wall-full-e.replay.json) | none | E 24 | 8000,10200 | 17800,8000 |  clear | 126 | 33/42/608, 36/42/566, 39/42/514 | running 40 / 1885 |
| [m-wall_south](sensitivity/m-wall_south.replay.json) | wall_south | Q 24 | 8388,8844 | 17800,8000 |  covered | 94 | 33/141/502 | defeat 255 / 0 |
| [angle-wall_south](sensitivity/angle-wall_south.replay.json) | wall_south | Q 24 | 8000,7500 | 17800,8000 |  clear | 135 | 33/202/448 | victory 179 / 1677 |
| [wall-wall_south-q](sensitivity/wall-wall_south-q.replay.json) | wall_south | Q 24 | 8000,10200 | 17800,8000 |  covered | 94 | 33/94/556 | running 40 / 1885 |
| [wall-wall_south-e](sensitivity/wall-wall_south-e.replay.json) | wall_south | E 24 | 8000,10200 | 17800,8000 |  clear | 126 | 33/42/608, 36/42/566, 39/42/514 | running 40 / 1885 |
| [m-cover_north](sensitivity/m-cover_north.replay.json) | cover_north | Q 24 | 8388,8844 | 17800,8000 |  clear | 135 | 33/202/437 | victory 209 / 1240 |
| [angle-cover_north](sensitivity/angle-cover_north.replay.json) | cover_north | Q 24 | 8000,7500 | 17800,8000 |  clear | 135 | 33/202/448 | victory 179 / 1677 |
| [wall-cover_north-q](sensitivity/wall-cover_north-q.replay.json) | cover_north | Q 24 | 8000,10200 | 17800,8000 | BLOCKED blocked | — | — | running 40 / 1885 |
| [wall-cover_north-e](sensitivity/wall-cover_north-e.replay.json) | cover_north | E 24 | 8000,10200 | 17800,8000 |  clear | 126 | 33/42/608, 36/42/566, 39/42/514 | running 40 / 1885 |
| [m-empty](sensitivity/m-empty.replay.json) | empty | Q 24 | 8388,8844 | 17800,8000 |  clear | 135 | 33/202/437 | victory 209 / 1240 |
| [angle-empty](sensitivity/angle-empty.replay.json) | empty | Q 24 | 8000,7500 | 17800,8000 |  clear | 135 | 33/202/448 | victory 179 / 1677 |
| [wall-empty-q](sensitivity/wall-empty-q.replay.json) | empty | Q 24 | 8000,10200 | 17800,8000 |  clear | 135 | 33/135/515 | running 40 / 1885 |
| [wall-empty-e](sensitivity/wall-empty-e.replay.json) | empty | E 24 | 8000,10200 | 17800,8000 |  clear | 126 | 33/42/608, 36/42/566, 39/42/514 | running 40 / 1885 |
| [b](tactical-b.replay.json) | none | Q 24 | 8000,7500 | 17800,8000 |  clear | 135 | 33/202/448 | victory 179 / 1677 |
| [d](tactical-d.replay.json) | none | Q 44 | 8388,8844 | 17800,8000 |  clear | 202 | 53/180/0 | victory 262 / 1279 |
| [d](tactical-d.replay.json) | none | E 24 | 8388,8844 | 17800,8000 |  clear | 126 | 33/63/580, 36/63/505, 39/63/427 | victory 262 / 1279 |
| [d-no-barrage](sensitivity/d-no-barrage.replay.json) | none | Q 44 | 8388,8844 | 17800,8000 |  covered | 141 | 53/141/218 | running 53 / 1592 |
| [d-no-cover](sensitivity/d-no-cover.replay.json) | cover_north | Q 44 | 8388,8844 | 17800,8000 |  clear | 202 | 53/176/0 | running 53 / 1592 |
| [a](tactical-a.replay.json) | none | E 118 | 8000,10200 | 17164,7952 |  clear | 126 | 127/42/608, 130/42/556, 133/42/506 | victory 166 / 1783 |
| [a-cooldown](sensitivity/a-cooldown.replay.json) | none | Q 118 | 8000,10200 | 17164,7952 | COOLDOWN blocked | — | — | running 118 / 1803 |
| [a-stay-full](sensitivity/a-stay-full.replay.json) | none | Q 157 | 8000,10200 | 17164,7952 | BLOCKED blocked | — | — | running 166 / 1783 |
| [a-stay-wall_south](sensitivity/a-stay-wall_south.replay.json) | wall_south | Q 157 | 8000,10200 | 17164,7952 |  clear | 135 | 166/202/148 | running 166 / 1783 |
| [a](tactical-a.replay.json) | none | Q 157 | 8000,7500 | 17164,7952 |  clear | 135 | 166/118/0 | victory 166 / 1783 |
| [a-empty](sensitivity/a-empty.replay.json) | empty | Q 157 | 8000,7500 | 17164,7952 |  clear | 135 | 166/118/0 | victory 166 / 1783 |

M and one-change B differ only in the opening Manami order. At 24 Q predicts 94 versus 135. Vulnerability at 29 raises the actual hits to 141 versus 202. M leaves 28 at 54 and permits Triple at 55. Both Kurumi and Manami take Bomb at 43. Removing only wall_south changes none of this. Removing cover_north or all terrain restores the kill and wins M at 209 with 1240 HP. Both B versions win at 179 with 1677 HP.

D pulses at 33/36/39 deal 63 each and strip 35 cover HP per pulse to zero. At identical positions, Q at 44 now predicts 202. After Ren takes 247 at 49, Q takes the last 180. Omit Barrage and covered Q takes 141, leaving 218. Removing cover from the start changes earlier autos and Q takes the final 176.

The wall probes use a 9044 mm gap. Q is blocked until the high wall is removed, then covered for 94 or clear for 135. E totals 126 on all maps. In A the 118 Q diagnostic is COOLDOWN plus a blocked line. E destroys cover at 133. Without rotation Q is blocked at 157 (8436 mm) or clear for a predicted 135 with the wall removed. The actual rotation lets Q finish for 118 at 166. The empty map preserves A’s finish and HP.

## Gates and usability

| Gate | Evidence or requirement | A | B |
| --- | --- | --- | --- |
| P4-01 | idle loses at 171 | PASS | PASS |
| P4-02 | rush loses at 161 | PASS | PASS |
| P4-03 | spam loses at 188 | PASS | PASS |
| P4-04 | no-skills loses at 147 with zero skill damage | PASS | PASS |
| P4-05 | Asserted legal DSL victory | PASS | PASS |
| P4-06 | Node and browser replay verification | PASS | PASS |
| P4-07 | Finish by 420 | PASS | PASS |
| P4-08 | Two survivors | PASS | PASS |
| P4-09 | At most 36 orders | PASS | PASS |
| P4-10 | At most two aura starts | PASS | PASS |
| P4-11 | Two rear Q hits | PASS | PASS |
| P4-12 | Enemy Break | PASS | PASS |
| P4-13 | Two distinct stops or evasions | PASS | PASS |
| P4-14 | Skill HP share at least 60% | PASS | PASS |
| P4-15 | Three meaningful pilots | PASS | PASS |
| P4-16 | All required combat, timing, mark/exposure, and inspector info readable in ordinary UI | PASS | PASS |
| P4-17 | Shiny must identify targets and commitments | PENDING | PENDING |
| P4-18 | Auto attacks, pursuit, auto heal, sustained taunt | PASS | PASS |
| §33.2 | A Hound first, B Mortar first, C Break burst | PASS | PASS |
| Clock | 4-rate pacing, 5-step cap/carry, speed switch, redundant/hidden resume verified | PASS | PASS |
| Parity | All fixed speeds and mixed pause runs | PASS | PASS |
| Autopause | Rules, edges, priority, DSL reset+trigger, zero-step pause, keyboard focus verified | PASS | PASS |
| Readability | 18/18 screenshots + 26/26 live frames (0 monitor overflow), strict contours, DOM hit-test & overflow fallback verified | PASS | PASS |
| Preview | Stopped sweeps, legacy Broken contract, terrain/expiry/interrupt verdicts verified | PASS | PASS |
| Terrain | Exact delta and matched controls | PASS | PASS |

The browser clock matched canonical replays at all rates and with pause/rate changes on the certified build (`19732f1`). All Step 4 and Phase B audit findings—including unit inspection, skill readiness (`BUSY` / `ACTIVE · CD`), keyboard combat-focus scoping and DOM focus persistence, obstacle and analytic danger-contour exclusions, solver-placed ground-lock `LOCK` badges, unclipped DOM overflow fallback with lossless semantic aim verdicts, safe settings popover dock, and legacy `ACTOR_BROKEN` preview compatibility—passed independent Codex `gpt-6.3-astra` High review across all 18/18 inspected screenshots and 26/26 live frames with zero outer monitor overflow. See [final verdict](../../docs/ASTRA_FINAL_VERDICT_V3_1.md) and [live frames](frames/measurements.json). Owner playtest (`P4-17`) remains exclusively pending Shiny.

Only 7/0 won the spam sweep. A 16-order redesign won at 335 with two survivors and 458 HP. Both runs are materially slower and costlier than A/B. See [case-level evidence](sensitivity.md) for the timing split, clean losses, invalid continuations, sacrifice and terrain corrections.
