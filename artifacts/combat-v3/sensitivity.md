# First Breach sensitivity study

Build 19732f17bff7cf86af5c214d63d53ecd1f961fe6 · tactical-v3 · 145 verified cases. Run npm run build, node scripts/build-test.mjs and node scripts/certify-v31.mjs from the repository root. Each linked replay embeds exact content and accepted commands. See [the full dataset](sensitivity.json) for mutations, all rejected attempts, events and pilot metrics.

Parent sequences are one-based gameplay orders. Each edit starts from its parent. Later commands retain absolute ticks and ties use original sequence. An invalidated script reports the terminal result of continuing later attempts unchanged, even on victory. An accepted cast can subsequently be canceled. No parent assertions run on mutations. Spam fallback failures are expected policy attempts. All other rejections invalidate the schedule. 0 cases had unissued orders after terminal.

## Timing of automatic decisions

One win in 19 distinct schedules. Interval 5 offset 0 belongs to both sweeps. The closest defeat by remaining enemy HP was 13/0 at T=338 with 406 HP. The previous 5/3 and 5/4 wins now lose at 334 and 338 with 493 HP, despite catching the first Cleave. No player success rates follow from these schedules.

| Interval / offset | Result T | HP allies / enemies | Healing | Rear hits | Interrupt T | Breaks on enemies | Deaths in order |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 / 0 | defeat 188 | 0 / 947 | 512 | 0 | — | 49, 114 | hound 55, ren 78, kurumi 82, simone 173, manami 188 |
| 2 / 0 | defeat 220 | 0 / 756 | 526 | 0 | — | 50, 109 | hound 56, ren 78, kurumi 82, simone 198, manami 220 |
| 3 / 0 | defeat 188 | 0 / 840 | 512 | 0 | — | 51, 111 | hound 57, ren 78, kurumi 82, simone 173, manami 188 |
| 4 / 0 | defeat 188 | 0 / 860 | 306 | 0 | — | 56, 113 | hound 63, ren 63, kurumi 82, simone 173, manami 188 |
| 5 / 0 | defeat 188 | 0 / 918 | 427 | 0 | — | 49, 112 | hound 59, ren 78, kurumi 82, simone 163, manami 188 |
| 5 / 1 | defeat 188 | 0 / 1056 | 476 | 0 | — | 56, 110 | hound 60, ren 78, kurumi 82, simone 173, manami 188 |
| 5 / 2 | defeat 188 | 0 / 1056 | 476 | 0 | — | 57, 111 | hound 61, ren 78, kurumi 82, simone 173, manami 188 |
| 5 / 3 | defeat 334 | 0 / 493 | 610 | 0 | 16, 176 | 52, 111 | hound 62, ren 82, simone 173, sentinel 222, kurumi 245, manami 334 |
| 5 / 4 | defeat 338 | 0 / 493 | 634 | 0 | 17 | 53, 107 | hound 63, ren 82, simone 173, kurumi 206, sentinel 223, manami 338 |
| 6 / 0 | defeat 188 | 0 / 860 | 306 | 0 | — | 58, 117 | hound 63, ren 63, kurumi 82, simone 173, manami 188 |
| 7 / 0 | victory 368 | 171 / 0 | 658 | 0 | — | 53, 101, 245, 318 | ren 63, hound 77, sentinel 171, simone 173, mortar 368 |
| 8 / 0 | defeat 188 | 0 / 966 | 493 | 0 | — | 116 | hound 51, ren 78, kurumi 82, simone 173, manami 188 |
| 9 / 0 | defeat 188 | 0 / 1006 | 512 | 0 | — | 120 | hound 54, ren 78, kurumi 82, simone 173, manami 188 |
| 10 / 0 | defeat 190 | 0 / 954 | 306 | 0 | — | 56, 122 | hound 63, ren 63, kurumi 82, simone 173, manami 190 |
| 11 / 0 | defeat 190 | 0 / 925 | 464 | 0 | — | 59, 122 | ren 78, hound 79, kurumi 82, simone 173, manami 190 |
| 12 / 0 | defeat 197 | 0 / 916 | 306 | 0 | — | 58, 129 | hound 63, ren 63, kurumi 82, simone 173, manami 197 |
| 13 / 0 | defeat 338 | 0 / 406 | 488 | 0 | 16, 185 | 61, 113 | hound 71, ren 82, simone 173, kurumi 206, sentinel 221, manami 338 |
| 14 / 0 | defeat 303 | 0 / 514 | 476 | 0 | 17 | 60, 121 | hound 77, ren 82, simone 164, kurumi 189, sentinel 219, manami 303 |
| 15 / 0 | defeat 238 | 0 / 701 | 501 | 0 | 18 | 30, 123 | hound 49, ren 78, simone 166, kurumi 191, manami 238 |

The first decisive split is who receives the second heal around Slam. All three neighbors take Cleave at 30 and Bomb at 43. At 6/0 Simone commits Q to Ren at 60, then Slam kills him at 63 before the heal. At 7/0 Ren also dies at 63 but the decision comes after resolution. Simone picks Kurumi at 63, restores 85 twice at 67 and 70 and Kurumi survives Triple at 82 with 129. At 8/0 the earlier Q healed Ren at 20, leaving him alive with 64 after Slam. He draws Q again at 64. Both neighbors lose Kurumi at 82 and wipe at 188.

At 7/0 Kurumi E causes Break at 101, canceling Cleave. Sentinel dies at 171, Simone at 173 and a further Break cancels Triple at 318. Kurumi and Manami finish with 171 HP at 368 after 38 orders and 658 healing. Four enemy Breaks, no rear hits or interrupts. This costs 202t / 189t more than A / B and 13 / 11 more commands. Changing the interval by one destroys the win. Keep the canonical policy and damage unchanged.

## Imperfect play

| Case | Result T | Survivors | Team / enemy HP | Orders / boundaries | Auto / skill HP | Heal | Class |
| --- | --- | --- | --- | --- | --- | --- | --- |
| a-no-heal | defeat 318 | — | 0 / 218 | 21 / 14 | 694 / 1718 | 120 | invalidated script |
| a-no-interrupt | victory 167 | ren, kurumi, manami, simone | 1477 / 0 | 23 / 15 | 510 / 2120 | 218 | invalidated script |
| b-no-heal | victory 182 | ren, kurumi, manami, simone | 1488 / 0 | 25 / 18 | 495 / 2135 | 132 | clean win |
| b-no-interrupt | victory 265 | ren, kurumi, manami, simone | 1159 / 0 | 26 / 18 | 684 / 1946 | 544 | clean win |

A without manual healing loses Ren and first rejects Q at 108 (ACTOR_DEAD). Without the opening interrupt, Ren is Broken at 71 and Q fails. Only the continuation wins. Both B omissions remain legal wins, with auto-heal retained.

| Parent | Edit | Runs | Clean W | Clean L | Timeout | Invalid | Then W | Then L | Then timeout |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | omit | 25 | 11 | 0 | 0 | 14 | 7 | 7 | 0 |
| a | late | 25 | 19 | 0 | 0 | 6 | 5 | 1 | 0 |
| b | omit | 27 | 13 | 3 | 2 | 9 | 4 | 3 | 2 |
| b | late | 27 | 20 | 0 | 0 | 7 | 5 | 2 | 0 |

Across 104 changes, 63 legal wins, three legal defeats, two legal timeouts and 36 invalid schedules. All legal +2t trials win. B omissions #2, #8 and #10 lose cleanly, #7 and #11 time out. Separate failures of a fixed follow-up script from combat collapse. Expose the reason and next valid tick so a human can adapt.

## Holding through Slam

| Case | Result T | Survivors | Team / enemy HP | Orders / boundaries | Auto / skill HP | Heal | Class |
| --- | --- | --- | --- | --- | --- | --- | --- |
| b | victory 179 | ren, kurumi, manami, simone | 1677 / 0 | 27 / 19 | 524 / 2106 | 321 | clean win |
| sacrifice | victory 250 | ren, kurumi, manami, simone | 1243 / 0 | 26 / 19 | 685 / 1945 | 306 | clean win |
| sacrifice-strict | victory 250 | ren, kurumi, manami, simone | 1099 / 0 | 27 / 19 | 709 / 1921 | 162 | clean win |

Hold replaces the retreat at T=54. Slam deals 115 at 63, leaving Kurumi at 649. Omitting manual Q at 84 saves one order, leaves her at 485 and costs 71t and 434 team HP. Mortar and Hound still die at 54 and 139. For zero subsequent healing, Simone moves to (5, 0.5) at 84 instead and retains her mark. Kurumi still survives at 353 HP. Hound falls three ticks earlier but the finish costs 578 HP versus B and saves no orders. This is a failed sacrifice, with repositioning a separate variable.

## Terrain beyond the controls

| Case | Result T | Survivors | Team / enemy HP | Orders / boundaries | Auto / skill HP | Heal | Class |
| --- | --- | --- | --- | --- | --- | --- | --- |
| late-angle | defeat 248 | — | 0 / 553 | 27 / 19 | 501 / 1576 | 464 | invalidated script |
| rotate | defeat 388 | — | 0 / 172 | 28 / 19 | 695 / 1763 | 584 | clean defeat |
| late-fire | victory 263 | ren, kurumi, manami, simone | 1203 / 0 | 28 / 20 | 731 / 1899 | 476 | invalidated script |
| rotate-fire | victory 254 | ren, kurumi, manami, simone | 770 / 0 | 26 / 19 | 750 / 1880 | 417 | invalidated script |
| rotate-early | victory 269 | ren, kurumi, manami, simone | 1082 / 0 | 26 / 17 | 735 / 1895 | 429 | clean win |
| late-plan | victory 216 | ren, kurumi, manami, simone | 1431 / 0 | 28 / 20 | 568 / 2062 | 428 | clean win |

**late-angle** Rotate T=24 to 29, 1401 mm. First clear T=26. Q delayed 5t. Mortar skill hits 38/-202 clear, 52/-63 clear, 55/-63 clear. Cancellations manami_barrage 55 manual_move.

**rotate** Rotate T=44 to 53, 2700 mm. First clear T=45. Q delayed 9t. Mortar skill hits 33/-63 clear, 36/-63 clear, 39/-63 clear. Cancellations manami_ranged 55 manual_move.

**late-fire** Rotate T=24 to 26, 640 mm. First clear T=26. Q delayed 2t. Mortar skill hits 35/-202 clear, 49/-63 clear, 52/-63 clear, 55/-53 clear. Cancellations none.

**rotate-fire** Rotate T=44 to 53, 2700 mm. First clear T=45. Q delayed 9t. Mortar skill hits 33/-63 clear, 36/-63 clear, 39/-63 clear, 62/-172 clear. Cancellations none.

**rotate-early** Rotate T=44 to 45, 320 mm. First clear T=45. Q delayed 1t. Mortar skill hits 33/-63 clear, 36/-63 clear, 39/-63 clear, 54/-187 clear. Cancellations none.

**late-plan** Rotate T=24 to 26, 640 mm. First clear T=26. Q delayed 2t. Mortar skill hits 35/-202 clear, 49/-63 clear, 52/-63 clear, 55/-53 clear. Cancellations none.

The unchanged retreat at 55 cancels the late Barrage or the rotating Q. The fire variants protect the shot but later orders fail. The separately planned late-plan retimes the second Barrage to 125 and drops the final Q. Rotate-early fires as soon as clear and removes both T=156 orders. Compare all mutations in JSON. A clean clear line alone does not ensure a kill before Triple.

## Lower workload

| Case | Result T | Survivors | Team / enemy HP | Orders / boundaries | Auto / skill HP | Heal | Class |
| --- | --- | --- | --- | --- | --- | --- | --- |
| prune-a | victory 393 | manami | 178 / 0 | 17 / 11 | 1063 / 1567 | 125 | clean win |
| prune-b | victory 441 | manami, simone | 282 / 0 | 19 / 12 | 942 / 1688 | 372 | clean win |
| cap-b | timeout 450 | simone | 49 / 244 | 18 / 11 | 753 / 1633 | 336 | timeout |
| cap-a | defeat 388 | — | 0 / 650 | 18 / 12 | 374 / 1606 | 221 | clean defeat |
| redesign | victory 335 | ren, manami | 458 / 0 | 16 / 11 | 1058 / 1572 | 194 | clean win |

The strongest capped result and lowest observed win was redesign with 16 orders (36% fewer than A). Keep A sequences 1–5, 7–10, 13–15 and 17–20. Send Manami directly to (8, 7.5) at 101 and rely on basic attacks after the T=118 orders. Simone dies at 108 and Kurumi at 334, one tick before victory. The best overall finish remains A. The workload search tested deletions from both routes and a new approach to the Mortar. No global minimum is claimed.

## Complete case index

Deltas are terminal tick / team HP / accepted orders relative to A and B. First failure shows sequence at tick and reason. Spam uses attempt numbers. Detailed changes follow parent sequences in JSON.

| ID | Parent and change | Result T | Survivors | HP ally / enemy | Orders / ticks | First failure | Classification | Δ A | Δ B | Replay |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | root | victory 166 | ren, kurumi, manami, simone | 1783 / 0 | 25 / 16 | — | clean win | 0 / 0 / 0 | -13 / +106 / -2 | [verified](tactical-a.replay.json) |
| b | root | victory 179 | ren, kurumi, manami, simone | 1677 / 0 | 27 / 19 | — | clean win | +13 / -106 / +2 | 0 / 0 / 0 | [verified](tactical-b.replay.json) |
| m | root | defeat 255 | — | 0 / 173 | 28 / 19 | — | clean defeat | +89 / -1783 / +3 | +76 / -1677 / +1 | [verified](tactical-m.replay.json) |
| d | root | victory 262 | ren, kurumi, manami, simone | 1279 / 0 | 27 / 18 | — | clean win | +96 / -504 / +2 | +83 / -398 / 0 | [verified](tactical-d.replay.json) |
| c | root | victory 225 | ren, kurumi, manami, simone | 907 / 0 | 24 / 18 | — | clean win | +59 / -876 / -1 | +46 / -770 / -3 | [verified](tactical-c.replay.json) |
| spam-1-0 | 1 / 0 | defeat 188 | — | 0 / 947 | 30 / 17 | #2 @0 OUT_OF_RANGE | clean defeat | +22 / -1783 / +5 | +9 / -1677 / +3 | [verified](sensitivity/spam-1-0.replay.json) |
| spam-2-0 | 2 / 0 | defeat 220 | — | 0 / 756 | 34 / 18 | #2 @0 OUT_OF_RANGE | clean defeat | +54 / -1783 / +9 | +41 / -1677 / +7 | [verified](sensitivity/spam-2-0.replay.json) |
| spam-3-0 | 3 / 0 | defeat 188 | — | 0 / 840 | 30 / 17 | #2 @0 OUT_OF_RANGE | clean defeat | +22 / -1783 / +5 | +9 / -1677 / +3 | [verified](sensitivity/spam-3-0.replay.json) |
| spam-4-0 | 4 / 0 | defeat 188 | — | 0 / 860 | 27 / 15 | #2 @0 OUT_OF_RANGE | clean defeat | +22 / -1783 / +2 | +9 / -1677 / 0 | [verified](sensitivity/spam-4-0.replay.json) |
| spam-5-0 | 5 / 0 | defeat 188 | — | 0 / 918 | 29 / 13 | #2 @0 OUT_OF_RANGE | clean defeat | +22 / -1783 / +4 | +9 / -1677 / +2 | [verified](sensitivity/spam-5-0.replay.json) |
| spam-5-1 | 5 / 1 | defeat 188 | — | 0 / 1056 | 29 / 13 | #2 @1 OUT_OF_RANGE | clean defeat | +22 / -1783 / +4 | +9 / -1677 / +2 | [verified](sensitivity/spam-5-1.replay.json) |
| spam-5-2 | 5 / 2 | defeat 188 | — | 0 / 1056 | 29 / 13 | #2 @2 OUT_OF_RANGE | clean defeat | +22 / -1783 / +4 | +9 / -1677 / +2 | [verified](sensitivity/spam-5-2.replay.json) |
| spam-5-3 | 5 / 3 | defeat 334 | — | 0 / 493 | 38 / 20 | #2 @3 OUT_OF_RANGE | clean defeat | +168 / -1783 / +13 | +155 / -1677 / +11 | [verified](sensitivity/spam-5-3.replay.json) |
| spam-5-4 | 5 / 4 | defeat 338 | — | 0 / 493 | 37 / 19 | #2 @4 OUT_OF_RANGE | clean defeat | +172 / -1783 / +12 | +159 / -1677 / +10 | [verified](sensitivity/spam-5-4.replay.json) |
| spam-6-0 | 6 / 0 | defeat 188 | — | 0 / 860 | 27 / 11 | #2 @0 OUT_OF_RANGE | clean defeat | +22 / -1783 / +2 | +9 / -1677 / 0 | [verified](sensitivity/spam-6-0.replay.json) |
| spam-7-0 | 7 / 0 | victory 368 | kurumi, manami | 171 / 0 | 38 / 25 | #2 @0 OUT_OF_RANGE | clean win | +202 / -1612 / +13 | +189 / -1506 / +11 | [verified](sensitivity/spam-7-0.replay.json) |
| spam-8-0 | 8 / 0 | defeat 188 | — | 0 / 966 | 28 / 13 | #2 @0 OUT_OF_RANGE | clean defeat | +22 / -1783 / +3 | +9 / -1677 / +1 | [verified](sensitivity/spam-8-0.replay.json) |
| spam-9-0 | 9 / 0 | defeat 188 | — | 0 / 1006 | 28 / 13 | #2 @0 OUT_OF_RANGE | clean defeat | +22 / -1783 / +3 | +9 / -1677 / +1 | [verified](sensitivity/spam-9-0.replay.json) |
| spam-10-0 | 10 / 0 | defeat 190 | — | 0 / 954 | 27 / 10 | #2 @0 OUT_OF_RANGE | clean defeat | +24 / -1783 / +2 | +11 / -1677 / 0 | [verified](sensitivity/spam-10-0.replay.json) |
| spam-11-0 | 11 / 0 | defeat 190 | — | 0 / 925 | 26 / 10 | #2 @0 OUT_OF_RANGE | clean defeat | +24 / -1783 / +1 | +11 / -1677 / -1 | [verified](sensitivity/spam-11-0.replay.json) |
| spam-12-0 | 12 / 0 | defeat 197 | — | 0 / 916 | 27 / 11 | #2 @0 OUT_OF_RANGE | clean defeat | +31 / -1783 / +2 | +18 / -1677 / 0 | [verified](sensitivity/spam-12-0.replay.json) |
| spam-13-0 | 13 / 0 | defeat 338 | — | 0 / 406 | 33 / 15 | #2 @0 OUT_OF_RANGE | clean defeat | +172 / -1783 / +8 | +159 / -1677 / +6 | [verified](sensitivity/spam-13-0.replay.json) |
| spam-14-0 | 14 / 0 | defeat 303 | — | 0 / 514 | 32 / 13 | #2 @0 OUT_OF_RANGE | clean defeat | +137 / -1783 / +7 | +124 / -1677 / +5 | [verified](sensitivity/spam-14-0.replay.json) |
| spam-15-0 | 15 / 0 | defeat 238 | — | 0 / 701 | 34 / 9 | #2 @0 OUT_OF_RANGE | clean defeat | +72 / -1783 / +9 | +59 / -1677 / +7 | [verified](sensitivity/spam-15-0.replay.json) |
| a-no-heal | a · no-heal | defeat 318 | — | 0 / 218 | 21 / 14 | #18 @108 ACTOR_DEAD | invalidated script (continuation) | +152 / -1783 / -4 | +139 / -1677 / -6 | [verified](sensitivity/a-no-heal.replay.json) |
| a-no-interrupt | a · no-interrupt | victory 167 | ren, kurumi, manami, simone | 1477 / 0 | 23 / 15 | #12 @71 ACTOR_BROKEN | invalidated script (continuation) | +1 / -306 / -2 | -12 / -200 / -4 | [verified](sensitivity/a-no-interrupt.replay.json) |
| a-omit-1 | a · omit #1 T=0 kurumi channel Q | defeat 294 | — | 0 / 924 | 19 / 13 | #8 @34 OUT_OF_RANGE | invalidated script (continuation) | +128 / -1783 / -6 | +115 / -1677 / -8 | [verified](sensitivity/a-omit-1.replay.json) |
| a-late-1 | a · late #1 T=0 kurumi channel Q | victory 166 | ren, kurumi, manami, simone | 1783 / 0 | 25 / 17 | — | clean win | 0 / 0 / 0 | -13 / +106 / -2 | [verified](sensitivity/a-late-1.replay.json) |
| a-omit-2 | a · omit #2 T=0 kurumi focus sentinel | defeat 206 | — | 0 / 592 | 21 / 15 | #18 @108 OUT_OF_RANGE | invalidated script (continuation) | +40 / -1783 / -4 | +27 / -1677 / -6 | [verified](sensitivity/a-omit-2.replay.json) |
| a-late-2 | a · late #2 T=0 kurumi focus sentinel | victory 166 | ren, kurumi, manami, simone | 1783 / 0 | 25 / 17 | — | clean win | 0 / 0 / 0 | -13 / +106 / -2 | [verified](sensitivity/a-late-2.replay.json) |
| a-omit-3 | a · omit #3 T=0 ren flank sentinel | defeat 300 | — | 0 / 711 | 19 / 13 | #8 @34 OUT_OF_RANGE | invalidated script (continuation) | +134 / -1783 / -6 | +121 / -1677 / -8 | [verified](sensitivity/a-omit-3.replay.json) |
| a-late-3 | a · late #3 T=0 ren flank sentinel | victory 166 | ren, kurumi, manami, simone | 1783 / 0 | 25 / 17 | — | clean win | 0 / 0 / 0 | -13 / +106 / -2 | [verified](sensitivity/a-late-3.replay.json) |
| a-omit-4 | a · omit #4 T=3 simone cast E hound | defeat 297 | — | 0 / 475 | 21 / 15 | #12 @71 ACTOR_BROKEN | invalidated script (continuation) | +131 / -1783 / -4 | +118 / -1677 / -6 | [verified](sensitivity/a-omit-4.replay.json) |
| a-late-4 | a · late #4 T=3 simone cast E hound | victory 241 | ren, kurumi, manami, simone | 1324 / 0 | 24 / 16 | #13 @83 COOLDOWN | invalidated script (continuation) | +75 / -459 / -1 | +62 / -353 / -3 | [verified](sensitivity/a-late-4.replay.json) |
| a-omit-5 | a · omit #5 T=3 manami cast Q hound | defeat 280 | — | 0 / 489 | 21 / 15 | #12 @71 ACTOR_BROKEN | invalidated script (continuation) | +114 / -1783 / -4 | +101 / -1677 / -6 | [verified](sensitivity/a-omit-5.replay.json) |
| a-late-5 | a · late #5 T=3 manami cast Q hound | defeat 257 | — | 0 / 417 | 20 / 15 | #7 @18 BUSY | invalidated script (continuation) | +91 / -1783 / -5 | +78 / -1677 / -7 | [verified](sensitivity/a-late-5.replay.json) |
| a-omit-6 | a · omit #6 T=18 kurumi cast E sentinel | victory 167 | ren, kurumi, manami, simone | 1477 / 0 | 23 / 15 | #12 @71 ACTOR_BROKEN | invalidated script (continuation) | +1 / -306 / -2 | -12 / -200 / -4 | [verified](sensitivity/a-omit-6.replay.json) |
| a-late-6 | a · late #6 T=18 kurumi cast E sentinel | victory 166 | ren, kurumi, manami, simone | 1759 / 0 | 25 / 17 | — | clean win | 0 / -24 / 0 | -13 / +82 / -2 | [verified](sensitivity/a-late-6.replay.json) |
| a-omit-7 | a · omit #7 T=18 manami cast E 9.6 7.6 | defeat 257 | — | 0 / 293 | 21 / 15 | #12 @71 ACTOR_BROKEN | invalidated script (continuation) | +91 / -1783 / -4 | +78 / -1677 / -6 | [verified](sensitivity/a-omit-7.replay.json) |
| a-late-7 | a · late #7 T=18 manami cast E 9.6 7.6 | victory 166 | ren, kurumi, manami, simone | 1783 / 0 | 25 / 17 | — | clean win | 0 / 0 / 0 | -13 / +106 / -2 | [verified](sensitivity/a-late-7.replay.json) |
| a-omit-8 | a · omit #8 T=34 ren cast Q sentinel | victory 231 | ren, kurumi, manami, simone | 1118 / 0 | 23 / 15 | #12 @71 ACTOR_BROKEN | invalidated script (continuation) | +65 / -665 / -2 | +52 / -559 / -4 | [verified](sensitivity/a-omit-8.replay.json) |
| a-late-8 | a · late #8 T=34 ren cast Q sentinel | victory 271 | ren, kurumi, manami, simone | 1106 / 0 | 24 / 16 | #12 @71 ACTOR_BROKEN | invalidated script (continuation) | +105 / -677 / -1 | +92 / -571 / -3 | [verified](sensitivity/a-late-8.replay.json) |
| a-omit-9 | a · omit #9 T=34 simone cast Q kurumi | defeat 318 | — | 0 / 218 | 21 / 14 | #18 @108 ACTOR_DEAD | invalidated script (continuation) | +152 / -1783 / -4 | +139 / -1677 / -6 | [verified](sensitivity/a-omit-9.replay.json) |
| a-late-9 | a · late #9 T=34 simone cast Q kurumi | victory 166 | ren, kurumi, manami, simone | 1783 / 0 | 25 / 17 | — | clean win | 0 / 0 / 0 | -13 / +106 / -2 | [verified](sensitivity/a-late-9.replay.json) |
| a-omit-10 | a · omit #10 T=44 manami cast Q sentinel | victory 189 | ren, kurumi, manami, simone | 1130 / 0 | 23 / 14 | #12 @71 ACTOR_BROKEN | invalidated script (continuation) | +23 / -653 / -2 | +10 / -547 / -4 | [verified](sensitivity/a-omit-10.replay.json) |
| a-late-10 | a · late #10 T=44 manami cast Q sentinel | victory 231 | ren, kurumi, manami, simone | 1300 / 0 | 24 / 15 | #14 @85 COOLDOWN | invalidated script (continuation) | +65 / -483 / -1 | +52 / -377 / -3 | [verified](sensitivity/a-late-10.replay.json) |
| a-omit-11 | a · omit #11 T=63 simone move @support_position | victory 171 | ren, kurumi, manami, simone | 1579 / 0 | 24 / 15 | — | clean win | +5 / -204 / -1 | -8 / -98 / -3 | [verified](sensitivity/a-omit-11.replay.json) |
| a-late-11 | a · late #11 T=63 simone move @support_position | victory 166 | ren, kurumi, manami, simone | 1783 / 0 | 25 / 16 | — | clean win | 0 / 0 / 0 | -13 / +106 / -2 | [verified](sensitivity/a-late-11.replay.json) |
| a-omit-12 | a · omit #12 T=71 ren cast Q sentinel | victory 251 | ren, kurumi, manami, simone | 1324 / 0 | 24 / 15 | — | clean win | +85 / -459 / -1 | +72 / -353 / -3 | [verified](sensitivity/a-omit-12.replay.json) |
| a-late-12 | a · late #12 T=71 ren cast Q sentinel | victory 271 | ren, kurumi, manami, simone | 1167 / 0 | 24 / 15 | #18 @108 COOLDOWN | invalidated script (continuation) | +105 / -616 / -1 | +92 / -510 / -3 | [verified](sensitivity/a-late-12.replay.json) |
| a-omit-13 | a · omit #13 T=83 simone cast E sentinel | victory 241 | ren, kurumi, manami, simone | 1324 / 0 | 24 / 15 | — | clean win | +75 / -459 / -1 | +62 / -353 / -3 | [verified](sensitivity/a-omit-13.replay.json) |
| a-late-13 | a · late #13 T=83 simone cast E sentinel | victory 166 | ren, kurumi, manami, simone | 1795 / 0 | 25 / 15 | — | clean win | 0 / +12 / 0 | -13 / +118 / -2 | [verified](sensitivity/a-late-13.replay.json) |
| a-omit-14 | a · omit #14 T=85 manami cast Q sentinel | victory 231 | ren, kurumi, manami, simone | 1300 / 0 | 24 / 15 | — | clean win | +65 / -483 / -1 | +52 / -377 / -3 | [verified](sensitivity/a-omit-14.replay.json) |
| a-late-14 | a · late #14 T=85 manami cast Q sentinel | victory 166 | ren, kurumi, manami, simone | 1783 / 0 | 25 / 16 | — | clean win | 0 / 0 / 0 | -13 / +106 / -2 | [verified](sensitivity/a-late-14.replay.json) |
| a-omit-15 | a · omit #15 T=91 kurumi cast E sentinel | victory 171 | ren, kurumi, manami, simone | 1372 / 0 | 24 / 16 | — | clean win | +5 / -411 / -1 | -8 / -305 / -3 | [verified](sensitivity/a-omit-15.replay.json) |
| a-late-15 | a · late #15 T=91 kurumi cast E sentinel | victory 189 | ren, kurumi, manami, simone | 1783 / 0 | 24 / 17 | #23 @157 COOLDOWN | invalidated script (continuation) | +23 / 0 / -1 | +10 / +106 / -3 | [verified](sensitivity/a-late-15.replay.json) |
| a-omit-16 | a · omit #16 T=91 simone focus mortar | victory 171 | ren, kurumi, manami, simone | 1671 / 0 | 24 / 16 | — | clean win | +5 / -112 / -1 | -8 / -6 / -3 | [verified](sensitivity/a-omit-16.replay.json) |
| a-late-16 | a · late #16 T=91 simone focus mortar | victory 166 | ren, kurumi, manami, simone | 1783 / 0 | 25 / 17 | — | clean win | 0 / 0 / 0 | -13 / +106 / -2 | [verified](sensitivity/a-late-16.replay.json) |
| a-omit-17 | a · omit #17 T=101 manami move @firing_position | victory 192 | ren, kurumi, manami, simone | 1783 / 0 | 23 / 15 | #21 @118 OUT_OF_RANGE | invalidated script (continuation) | +26 / 0 / -2 | +13 / +106 / -4 | [verified](sensitivity/a-omit-17.replay.json) |
| a-late-17 | a · late #17 T=101 manami move @firing_position | victory 166 | ren, kurumi, manami, simone | 1783 / 0 | 25 / 16 | — | clean win | 0 / 0 / 0 | -13 / +106 / -2 | [verified](sensitivity/a-late-17.replay.json) |
| a-omit-18 | a · omit #18 T=108 ren cast Q sentinel | victory 262 | ren, kurumi, manami, simone | 1167 / 0 | 24 / 15 | — | clean win | +96 / -616 / -1 | +83 / -510 / -3 | [verified](sensitivity/a-omit-18.replay.json) |
| a-late-18 | a · late #18 T=108 ren cast Q sentinel | victory 166 | ren, kurumi, manami, simone | 1759 / 0 | 25 / 16 | — | clean win | 0 / -24 / 0 | -13 / +82 / -2 | [verified](sensitivity/a-late-18.replay.json) |
| a-omit-19 | a · omit #19 T=118 kurumi focus mortar | victory 202 | ren, kurumi, manami, simone | 1799 / 0 | 23 / 16 | #23 @157 OUT_OF_RANGE | invalidated script (continuation) | +36 / +16 / -2 | +23 / +122 / -4 | [verified](sensitivity/a-omit-19.replay.json) |
| a-late-19 | a · late #19 T=118 kurumi focus mortar | victory 166 | ren, kurumi, manami, simone | 1783 / 0 | 25 / 17 | — | clean win | 0 / 0 / 0 | -13 / +106 / -2 | [verified](sensitivity/a-late-19.replay.json) |
| a-omit-20 | a · omit #20 T=118 ren flank mortar | victory 288 | ren, kurumi, manami, simone | 1643 / 0 | 23 / 15 | #25 @161 OUT_OF_RANGE | invalidated script (continuation) | +122 / -140 / -2 | +109 / -34 / -4 | [verified](sensitivity/a-omit-20.replay.json) |
| a-late-20 | a · late #20 T=118 ren flank mortar | victory 166 | ren, kurumi, manami, simone | 1795 / 0 | 25 / 17 | — | clean win | 0 / +12 / 0 | -13 / +118 / -2 | [verified](sensitivity/a-late-20.replay.json) |
| a-omit-21 | a · omit #21 T=118 manami cast E 17.2 8 | victory 192 | ren, kurumi, manami, simone | 1783 / 0 | 24 / 16 | — | clean win | +26 / 0 / -1 | +13 / +106 / -3 | [verified](sensitivity/a-omit-21.replay.json) |
| a-late-21 | a · late #21 T=118 manami cast E 17.2 8 | victory 166 | ren, kurumi, manami, simone | 1783 / 0 | 25 / 17 | — | clean win | 0 / 0 / 0 | -13 / +106 / -2 | [verified](sensitivity/a-late-21.replay.json) |
| a-omit-22 | a · omit #22 T=138 manami move 8 7.5 | victory 252 | ren, kurumi, manami, simone | 1403 / 0 | 23 / 15 | #24 @157 BLOCKED | invalidated script (continuation) | +86 / -380 / -2 | +73 / -274 / -4 | [verified](sensitivity/a-omit-22.replay.json) |
| a-late-22 | a · late #22 T=138 manami move 8 7.5 | victory 166 | ren, kurumi, manami, simone | 1783 / 0 | 25 / 16 | — | clean win | 0 / 0 / 0 | -13 / +106 / -2 | [verified](sensitivity/a-late-22.replay.json) |
| a-omit-23 | a · omit #23 T=157 kurumi cast E mortar | victory 189 | ren, kurumi, manami, simone | 1783 / 0 | 24 / 16 | — | clean win | +23 / 0 / -1 | +10 / +106 / -3 | [verified](sensitivity/a-omit-23.replay.json) |
| a-late-23 | a · late #23 T=157 kurumi cast E mortar | victory 166 | ren, kurumi, manami, simone | 1783 / 0 | 25 / 17 | — | clean win | 0 / 0 / 0 | -13 / +106 / -2 | [verified](sensitivity/a-late-23.replay.json) |
| a-omit-24 | a · omit #24 T=157 manami cast Q mortar | victory 184 | ren, kurumi, manami, simone | 1783 / 0 | 24 / 16 | — | clean win | +18 / 0 / -1 | +5 / +106 / -3 | [verified](sensitivity/a-omit-24.replay.json) |
| a-late-24 | a · late #24 T=157 manami cast Q mortar | victory 168 | ren, kurumi, manami, simone | 1783 / 0 | 25 / 17 | — | clean win | +2 / 0 / 0 | -11 / +106 / -2 | [verified](sensitivity/a-late-24.replay.json) |
| a-omit-25 | a · omit #25 T=161 ren cast Q mortar | victory 197 | ren, kurumi, manami, simone | 1783 / 0 | 24 / 15 | — | clean win | +31 / 0 / -1 | +18 / +106 / -3 | [verified](sensitivity/a-omit-25.replay.json) |
| a-late-25 | a · late #25 T=161 ren cast Q mortar | victory 167 | ren, kurumi, manami, simone | 1783 / 0 | 25 / 16 | — | clean win | +1 / 0 / 0 | -12 / +106 / -2 | [verified](sensitivity/a-late-25.replay.json) |
| b-no-heal | b · no-heal | victory 182 | ren, kurumi, manami, simone | 1488 / 0 | 25 / 18 | — | clean win | +16 / -295 / 0 | +3 / -189 / -2 | [verified](sensitivity/b-no-heal.replay.json) |
| b-no-interrupt | b · no-interrupt | victory 265 | ren, kurumi, manami, simone | 1159 / 0 | 26 / 18 | — | clean win | +99 / -624 / +1 | +86 / -518 / -1 | [verified](sensitivity/b-no-interrupt.replay.json) |
| b-omit-1 | b · omit #1 T=0 kurumi focus sentinel | defeat 334 | — | 0 / 199 | 23 / 17 | #16 @67 ACTOR_BROKEN | invalidated script (continuation) | +168 / -1783 / -2 | +155 / -1677 / -4 | [verified](sensitivity/b-omit-1.replay.json) |
| b-late-1 | b · late #1 T=0 kurumi focus sentinel | victory 182 | ren, kurumi, manami, simone | 1475 / 0 | 26 / 20 | #19 @84 ACTOR_BROKEN | invalidated script (continuation) | +16 / -308 / +1 | +3 / -202 / -1 | [verified](sensitivity/b-late-1.replay.json) |
| b-omit-2 | b · omit #2 T=0 kurumi channel Q | defeat 377 | — | 0 / 201 | 26 / 19 | — | clean defeat | +211 / -1783 / +1 | +198 / -1677 / -1 | [verified](sensitivity/b-omit-2.replay.json) |
| b-late-2 | b · late #2 T=0 kurumi channel Q | victory 179 | ren, kurumi, manami, simone | 1677 / 0 | 27 / 20 | — | clean win | +13 / -106 / +2 | 0 / 0 / 0 | [verified](sensitivity/b-late-2.replay.json) |
| b-omit-3 | b · omit #3 T=0 ren flank mortar | defeat 239 | — | 0 / 882 | 23 / 17 | #11 @45 OUT_OF_RANGE | invalidated script (continuation) | +73 / -1783 / -2 | +60 / -1677 / -4 | [verified](sensitivity/b-omit-3.replay.json) |
| b-late-3 | b · late #3 T=0 ren flank mortar | victory 179 | ren, kurumi, manami, simone | 1677 / 0 | 27 / 20 | — | clean win | +13 / -106 / +2 | 0 / 0 / 0 | [verified](sensitivity/b-late-3.replay.json) |
| b-omit-4 | b · omit #4 T=0 manami move 8 7.5 | timeout 450 | kurumi | 192 / 373 | 24 / 18 | #8 @24 OUT_OF_RANGE | invalidated script (continuation) | +284 / -1591 / -1 | +271 / -1485 / -3 | [verified](sensitivity/b-omit-4.replay.json) |
| b-late-4 | b · late #4 T=0 manami move 8 7.5 | victory 179 | ren, kurumi, manami, simone | 1677 / 0 | 27 / 20 | — | clean win | +13 / -106 / +2 | 0 / 0 / 0 | [verified](sensitivity/b-late-4.replay.json) |
| b-omit-5 | b · omit #5 T=0 simone move 11.5 5.3 | defeat 247 | — | 0 / 574 | 25 / 19 | #7 @24 OUT_OF_RANGE | invalidated script (continuation) | +81 / -1783 / 0 | +68 / -1677 / -2 | [verified](sensitivity/b-omit-5.replay.json) |
| b-late-5 | b · late #5 T=0 simone move 11.5 5.3 | victory 179 | ren, kurumi, manami, simone | 1677 / 0 | 27 / 20 | — | clean win | +13 / -106 / +2 | 0 / 0 / 0 | [verified](sensitivity/b-late-5.replay.json) |
| b-omit-6 | b · omit #6 T=18 kurumi cast E sentinel | victory 265 | ren, kurumi, manami, simone | 1159 / 0 | 26 / 18 | — | clean win | +99 / -624 / +1 | +86 / -518 / -1 | [verified](sensitivity/b-omit-6.replay.json) |
| b-late-6 | b · late #6 T=18 kurumi cast E sentinel | victory 274 | ren, kurumi, manami, simone | 1165 / 0 | 26 / 19 | #18 @84 COOLDOWN | invalidated script (continuation) | +108 / -618 / +1 | +95 / -512 / -1 | [verified](sensitivity/b-late-6.replay.json) |
| b-omit-7 | b · omit #7 T=24 simone cast E mortar | timeout 450 | kurumi | 28 / 204 | 26 / 19 | — | timeout | +284 / -1755 / +1 | +271 / -1649 / -1 | [verified](sensitivity/b-omit-7.replay.json) |
| b-late-7 | b · late #7 T=24 simone cast E mortar | victory 227 | ren, kurumi, manami, simone | 1520 / 0 | 26 / 19 | #21 @104 COOLDOWN | invalidated script (continuation) | +61 / -263 / +1 | +48 / -157 / -1 | [verified](sensitivity/b-late-7.replay.json) |
| b-omit-8 | b · omit #8 T=24 manami cast Q mortar | defeat 310 | — | 0 / 185 | 26 / 19 | — | clean defeat | +144 / -1783 / +1 | +131 / -1677 / -1 | [verified](sensitivity/b-omit-8.replay.json) |
| b-late-8 | b · late #8 T=24 manami cast Q mortar | defeat 388 | — | 0 / 171 | 26 / 19 | #10 @39 BUSY | invalidated script (continuation) | +222 / -1783 / +1 | +209 / -1677 / -1 | [verified](sensitivity/b-late-8.replay.json) |
| b-omit-9 | b · omit #9 T=36 simone cast Q kurumi | victory 182 | ren, kurumi, manami, simone | 1622 / 0 | 26 / 18 | — | clean win | +16 / -161 / +1 | +3 / -55 / -1 | [verified](sensitivity/b-omit-9.replay.json) |
| b-late-9 | b · late #9 T=36 simone cast Q kurumi | victory 179 | ren, kurumi, manami, simone | 1677 / 0 | 27 / 19 | — | clean win | +13 / -106 / +2 | 0 / 0 / 0 | [verified](sensitivity/b-late-9.replay.json) |
| b-omit-10 | b · omit #10 T=39 manami cast E 17.8 8 | defeat 388 | — | 0 / 159 | 26 / 18 | — | clean defeat | +222 / -1783 / +1 | +209 / -1677 / -1 | [verified](sensitivity/b-omit-10.replay.json) |
| b-late-10 | b · late #10 T=39 manami cast E 17.8 8 | defeat 263 | — | 0 / 504 | 26 / 19 | #23 @124 COOLDOWN | invalidated script (continuation) | +97 / -1783 / +1 | +84 / -1677 / -1 | [verified](sensitivity/b-late-10.replay.json) |
| b-omit-11 | b · omit #11 T=45 ren cast Q mortar | timeout 450 | kurumi | 8 / 202 | 26 / 18 | — | timeout | +284 / -1775 / +1 | +271 / -1669 / -1 | [verified](sensitivity/b-omit-11.replay.json) |
| b-late-11 | b · late #11 T=45 ren cast Q mortar | victory 179 | ren, kurumi, manami, simone | 1677 / 0 | 27 / 19 | — | clean win | +13 / -106 / +2 | 0 / 0 / 0 | [verified](sensitivity/b-late-11.replay.json) |
| b-omit-12 | b · omit #12 T=51 simone move 5.8 5.3 | victory 182 | ren, kurumi, manami, simone | 1475 / 0 | 25 / 18 | #19 @84 ACTOR_BROKEN | invalidated script (continuation) | +16 / -308 / 0 | +3 / -202 / -2 | [verified](sensitivity/b-omit-12.replay.json) |
| b-late-12 | b · late #12 T=51 simone move 5.8 5.3 | victory 182 | ren, kurumi, manami, simone | 1475 / 0 | 26 / 19 | #19 @84 ACTOR_BROKEN | invalidated script (continuation) | +16 / -308 / +1 | +3 / -202 / -1 | [verified](sensitivity/b-late-12.replay.json) |
| b-omit-13 | b · omit #13 T=54 kurumi move 5.8 8 | victory 182 | ren, kurumi, manami, simone | 1570 / 0 | 26 / 18 | — | clean win | +16 / -213 / +1 | +3 / -107 / -1 | [verified](sensitivity/b-omit-13.replay.json) |
| b-late-13 | b · late #13 T=54 kurumi move 5.8 8 | victory 179 | ren, kurumi, manami, simone | 1677 / 0 | 27 / 19 | — | clean win | +13 / -106 / +2 | 0 / 0 / 0 | [verified](sensitivity/b-late-13.replay.json) |
| b-omit-14 | b · omit #14 T=55 manami move 6 10.5 | victory 179 | ren, kurumi, manami, simone | 1586 / 0 | 26 / 19 | — | clean win | +13 / -197 / +1 | 0 / -91 / -1 | [verified](sensitivity/b-omit-14.replay.json) |
| b-late-14 | b · late #14 T=55 manami move 6 10.5 | victory 179 | ren, kurumi, manami, simone | 1586 / 0 | 27 / 20 | — | clean win | +13 / -197 / +2 | 0 / -91 / 0 | [verified](sensitivity/b-late-14.replay.json) |
| b-omit-15 | b · omit #15 T=55 ren flank sentinel | timeout 450 | ren, simone | 609 / 415 | 23 / 17 | #20 @86 OUT_OF_RANGE | invalidated script (continuation) | +284 / -1174 / -2 | +271 / -1068 / -4 | [verified](sensitivity/b-omit-15.replay.json) |
| b-late-15 | b · late #15 T=55 ren flank sentinel | victory 179 | ren, kurumi, manami, simone | 1677 / 0 | 27 / 20 | — | clean win | +13 / -106 / +2 | 0 / 0 / 0 | [verified](sensitivity/b-late-15.replay.json) |
| b-omit-16 | b · omit #16 T=67 manami cast Q hound | victory 269 | ren, kurumi, manami, simone | 1082 / 0 | 25 / 17 | #25 @156 ACTOR_BROKEN | invalidated script (continuation) | +103 / -701 / 0 | +90 / -595 / -2 | [verified](sensitivity/b-omit-16.replay.json) |
| b-late-16 | b · late #16 T=67 manami cast Q hound | victory 255 | ren, kurumi, manami, simone | 853 / 0 | 25 / 17 | #22 @108 COOLDOWN | invalidated script (continuation) | +89 / -930 / 0 | +76 / -824 / -2 | [verified](sensitivity/b-late-16.replay.json) |
| b-omit-17 | b · omit #17 T=77 kurumi focus sentinel | victory 179 | ren, kurumi, manami, simone | 1677 / 0 | 26 / 18 | — | clean win | +13 / -106 / +1 | 0 / 0 / -1 | [verified](sensitivity/b-omit-17.replay.json) |
| b-late-17 | b · late #17 T=77 kurumi focus sentinel | victory 179 | ren, kurumi, manami, simone | 1677 / 0 | 27 / 19 | — | clean win | +13 / -106 / +2 | 0 / 0 / 0 | [verified](sensitivity/b-late-17.replay.json) |
| b-omit-18 | b · omit #18 T=84 kurumi cast E sentinel | victory 274 | ren, kurumi, manami, simone | 1165 / 0 | 26 / 19 | — | clean win | +108 / -618 / +1 | +95 / -512 / -1 | [verified](sensitivity/b-omit-18.replay.json) |
| b-late-18 | b · late #18 T=84 kurumi cast E sentinel | victory 179 | ren, kurumi, manami, simone | 1677 / 0 | 27 / 19 | — | clean win | +13 / -106 / +2 | 0 / 0 / 0 | [verified](sensitivity/b-late-18.replay.json) |
| b-omit-19 | b · omit #19 T=84 simone cast Q kurumi | victory 182 | ren, kurumi, manami, simone | 1590 / 0 | 26 / 19 | — | clean win | +16 / -193 / +1 | +3 / -87 / -1 | [verified](sensitivity/b-omit-19.replay.json) |
| b-late-19 | b · late #19 T=84 simone cast Q kurumi | victory 179 | ren, kurumi, manami, simone | 1677 / 0 | 27 / 19 | — | clean win | +13 / -106 / +2 | 0 / 0 / 0 | [verified](sensitivity/b-late-19.replay.json) |
| b-omit-20 | b · omit #20 T=86 ren cast Q sentinel | victory 220 | ren, kurumi, manami, simone | 1472 / 0 | 26 / 18 | — | clean win | +54 / -311 / +1 | +41 / -205 / -1 | [verified](sensitivity/b-omit-20.replay.json) |
| b-late-20 | b · late #20 T=86 ren cast Q sentinel | victory 179 | ren, kurumi, manami, simone | 1653 / 0 | 27 / 19 | — | clean win | +13 / -130 / +2 | 0 / -24 / 0 | [verified](sensitivity/b-late-20.replay.json) |
| b-omit-21 | b · omit #21 T=104 simone cast E sentinel | victory 227 | ren, kurumi, manami, simone | 1520 / 0 | 26 / 18 | — | clean win | +61 / -263 / +1 | +48 / -157 / -1 | [verified](sensitivity/b-omit-21.replay.json) |
| b-late-21 | b · late #21 T=104 simone cast E sentinel | victory 179 | ren, kurumi, manami, simone | 1677 / 0 | 27 / 19 | — | clean win | +13 / -106 / +2 | 0 / 0 / 0 | [verified](sensitivity/b-late-21.replay.json) |
| b-omit-22 | b · omit #22 T=108 manami cast Q hound | victory 255 | ren, kurumi, manami, simone | 853 / 0 | 25 / 17 | #25 @156 ACTOR_BROKEN | invalidated script (continuation) | +89 / -930 / 0 | +76 / -824 / -2 | [verified](sensitivity/b-omit-22.replay.json) |
| b-late-22 | b · late #22 T=108 manami cast Q hound | victory 179 | ren, kurumi, manami, simone | 1677 / 0 | 27 / 19 | — | clean win | +13 / -106 / +2 | 0 / 0 / 0 | [verified](sensitivity/b-late-22.replay.json) |
| b-omit-23 | b · omit #23 T=124 manami cast E 8 8 | victory 377 | kurumi, manami, simone | 543 / 0 | 25 / 18 | #25 @156 ACTOR_BROKEN | invalidated script (continuation) | +211 / -1240 / 0 | +198 / -1134 / -2 | [verified](sensitivity/b-omit-23.replay.json) |
| b-late-23 | b · late #23 T=124 manami cast E 8 8 | victory 179 | ren, kurumi, manami, simone | 1677 / 0 | 27 / 20 | — | clean win | +13 / -106 / +2 | 0 / 0 / 0 | [verified](sensitivity/b-late-23.replay.json) |
| b-omit-24 | b · omit #24 T=124 ren cast Q sentinel | victory 265 | ren, kurumi, manami, simone | 1484 / 0 | 26 / 19 | — | clean win | +99 / -299 / +1 | +86 / -193 / -1 | [verified](sensitivity/b-omit-24.replay.json) |
| b-late-24 | b · late #24 T=124 ren cast Q sentinel | victory 179 | ren, kurumi, manami, simone | 1677 / 0 | 27 / 20 | — | clean win | +13 / -106 / +2 | 0 / 0 / 0 | [verified](sensitivity/b-late-24.replay.json) |
| b-omit-25 | b · omit #25 T=156 kurumi cast E sentinel | victory 218 | ren, kurumi, manami, simone | 1223 / 0 | 26 / 18 | — | clean win | +52 / -560 / +1 | +39 / -454 / -1 | [verified](sensitivity/b-omit-25.replay.json) |
| b-late-25 | b · late #25 T=156 kurumi cast E sentinel | victory 179 | ren, kurumi, manami, simone | 1677 / 0 | 27 / 19 | — | clean win | +13 / -106 / +2 | 0 / 0 / 0 | [verified](sensitivity/b-late-25.replay.json) |
| b-omit-26 | b · omit #26 T=163 ren cast Q sentinel | victory 235 | ren, kurumi, manami, simone | 1605 / 0 | 26 / 18 | — | clean win | +69 / -178 / +1 | +56 / -72 / -1 | [verified](sensitivity/b-omit-26.replay.json) |
| b-late-26 | b · late #26 T=163 ren cast Q sentinel | victory 179 | ren, kurumi, manami, simone | 1677 / 0 | 27 / 19 | — | clean win | +13 / -106 / +2 | 0 / 0 / 0 | [verified](sensitivity/b-late-26.replay.json) |
| b-omit-27 | b · omit #27 T=170 manami cast Q sentinel | victory 227 | ren, kurumi, manami, simone | 1508 / 0 | 26 / 18 | — | clean win | +61 / -275 / +1 | +48 / -169 / -1 | [verified](sensitivity/b-omit-27.replay.json) |
| b-late-27 | b · late #27 T=170 manami cast Q sentinel | victory 181 | ren, kurumi, manami, simone | 1677 / 0 | 27 / 19 | — | clean win | +15 / -106 / +2 | +2 / 0 / 0 | [verified](sensitivity/b-late-27.replay.json) |
| sacrifice | b · #13 kurumi hold, #19 drop | victory 250 | ren, kurumi, manami, simone | 1243 / 0 | 26 / 19 | — | clean win | +84 / -540 / +1 | +71 / -434 / -1 | [verified](sensitivity/sacrifice.replay.json) |
| prune-a | a · #11 drop, #15 drop, #16 drop, #17 drop, #21 drop, #23 drop, #24 drop, #25 drop | victory 393 | manami | 178 / 0 | 17 / 11 | — | clean win | +227 / -1605 / -8 | +214 / -1499 / -10 | [verified](sensitivity/prune-a.replay.json) |
| prune-b | b · #9 drop, #13 drop, #17 drop, #18 drop, #19 drop, #22 drop, #26 drop, #27 drop | victory 441 | manami, simone | 282 / 0 | 19 / 12 | — | clean win | +275 / -1501 / -6 | +262 / -1395 / -8 | [verified](sensitivity/prune-b.replay.json) |
| cap-b | b · #9 drop, #13 drop, #17 drop, #18 drop, #19 drop, #22 drop, #25 drop, #26 drop, #27 drop | timeout 450 | simone | 49 / 244 | 18 / 11 | — | timeout | +284 / -1734 / -7 | +271 / -1628 / -9 | [verified](sensitivity/cap-b.replay.json) |
| cap-a | a · #19 drop, #20 drop, #21 drop, #22 drop, #23 drop, #24 drop, #25 drop | defeat 388 | — | 0 / 650 | 18 / 12 | — | clean defeat | +222 / -1783 / -7 | +209 / -1677 / -9 | [verified](sensitivity/cap-a.replay.json) |
| redesign | a · #6 drop, #11 drop, #12 drop, #16 drop, #17 manami move 8 7.5, #21 drop, #22 drop, #23 drop, #24 drop, #25 drop | victory 335 | ren, manami | 458 / 0 | 16 / 11 | — | clean win | +169 / -1325 / -9 | +156 / -1219 / -11 | [verified](sensitivity/redesign.replay.json) |
| late-angle | m · #8 T=29, #10 T=43, #16 T=69, #29 manami move 8 7.5 | defeat 248 | — | 0 / 553 | 27 / 19 | #22 @108 COOLDOWN | invalidated script (continuation) | +82 / -1783 / +2 | +69 / -1677 / 0 | [verified](sensitivity/late-angle.replay.json) |
| rotate | d · #4 manami move @firing_position, #10 T=53, #29 manami move 8 7.5 | defeat 388 | — | 0 / 172 | 28 / 19 | — | clean defeat | +222 / -1783 / +3 | +209 / -1677 / +1 | [verified](sensitivity/rotate.replay.json) |
| late-fire | m · #8 T=26, #10 T=40, #29 manami move 8 7.5 | victory 263 | ren, kurumi, manami, simone | 1203 / 0 | 28 / 20 | #23 @124 COOLDOWN | invalidated script (continuation) | +97 / -580 / +3 | +84 / -474 / +1 | [verified](sensitivity/late-fire.replay.json) |
| rotate-fire | d · #4 manami move @firing_position, #10 T=53, #14 T=62, #29 manami move 8 7.5 | victory 254 | ren, kurumi, manami, simone | 770 / 0 | 26 / 19 | #25 @156 ACTOR_BROKEN | invalidated script (continuation) | +88 / -1013 / +1 | +75 / -907 / -1 | [verified](sensitivity/rotate-fire.replay.json) |
| rotate-early | d · #4 manami move @firing_position, #10 T=45, #25 drop, #26 drop, #29 manami move 8 7.5 | victory 269 | ren, kurumi, manami, simone | 1082 / 0 | 26 / 17 | — | clean win | +103 / -701 / +1 | +90 / -595 / -1 | [verified](sensitivity/rotate-early.replay.json) |
| late-plan | m · #8 T=26, #10 T=40, #23 T=125, #28 drop, #29 manami move 8 7.5 | victory 216 | ren, kurumi, manami, simone | 1431 / 0 | 28 / 20 | — | clean win | +50 / -352 / +3 | +37 / -246 / +1 | [verified](sensitivity/late-plan.replay.json) |
| sacrifice-strict | b · #13 kurumi hold, #19 simone move 5 0.5 | victory 250 | ren, kurumi, manami, simone | 1099 / 0 | 27 / 19 | — | clean win | +84 / -684 / +2 | +71 / -578 / 0 | [verified](sensitivity/sacrifice-strict.replay.json) |
