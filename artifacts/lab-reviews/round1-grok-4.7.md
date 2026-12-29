I'll start by reading the four designer docs, the asset catalog, and the eval fixture so the live CLI session is grounded in the Lab's actual contract.

The docs are in place; next I’ll confirm the CLI binary, eval fixture, and remaining catalog so the live session can start.

A prior session left files in `tmp/review-grok/`; I’ll re-run the Lab CLI independently and log every command so the review is based on live results.

Previous logs are only a hint; I’ll re-run the full CLI sequence myself, then validate three concept packages against the Lab schema.

Pull needs point coordinates, and the shield cast was likely cancelled by the follow-up move. I’ll retest those two skills cleanly, then validate three concept packages against the Lab schema.

The Lab can author and deterministically playtest v6 encounters from a package path, but the CLI designer loop still hides wave schedules, garbles live unit readouts, and makes pull/point-skill targeting easy to misuse. Those gaps are enough to withhold approval.

## Commands exercised

All session files stayed under `tmp/review-grok/`. Tracked repo files were not modified.

| Command | Result |
|---|---|
| `node dist/combat-cli.mjs` | Usage printed; `--help` / `help` rejected |
| `levels` | `LEVEL CATALOG (0 levels registered)` |
| `validate --level tmp/designer-eval-fixture/manifest.json` | Exit 0, `VALID ... eval_smoke_v6, v6` |
| `validate ... --variant fast_capture` | Exit 0; hold target became 40t |
| `validate ... --variant does_not_exist` | Exit 2, `UNKNOWN_VARIANT` |
| `inspect` default / `fast_capture` / package dir | Exit 0; map, terrain, loadouts, anchors present |
| `inspect --level eval_smoke_v6` | Exit 6, `LEVEL_NOT_FOUND` because catalog is empty |
| `init --state tmp/review-grok/s1.json` | Exit 0 |
| `observe compact\|full\|json` | Exit 0 |
| `exec` `objectives`, `terrain`, `waves`, `intent`, `loadout`, `forecasts`, `map 0.5`, `anchors` | Exit 0 |
| `preview` shield / ramp move / relay move / line / mine | Exit 0, raw JSON |
| `preview sniper cast E sapper` | Exit 1, `Invalid X coordinate "sapper"` |
| `warden cast Q @start` then `advance 2s` then `assert shield warden >= 1` | Shield applied (`+160`) |
| Same shield cast, then `warden move @relay` | Cast dropped; no shield after 2s |
| `striker move @ramp_entry` then `@overlook` | Elevation reached; `assert elevation striker >= 900` passed |
| `sniper cast Q sapper` | Line fired; `cover_mid` 120→60 |
| `engineer cast E 12.5 8.0` | Mine spawned; `hazard_hit` on sapper |
| `sniper cast E 13.5 8.0` (aim on sapper) | Hit, but `pull ... amt=1` |
| `sniper cast E 11.0 8.0` (aim off-body) | `pull ... amt=1692`; sapper 13.50→11.81 |
| `branch s1.json s2.json` | Independent sessions; hold vs push diverged |
| `export-replay` + `verify` | `REPLAY VERIFIED (tick 260)` |
| `reset` | Returned to tick 0 |
| `compare --policy idle,team-auto --script push:... --variants default,fast_capture` | 6-run table; idle TIMEOUT, team-auto/push VICTORY |
| `run strat_push.dsl` | Script completed; shield HUD unreadable |
| `advance until wave wave_flank` | Stopped at spawn T200, not telegraph |

Fixture compare:

```text
idle       default      TIMEOUT  900  0%  4/4
team-auto  default      VICTORY  420 100%  2/4
push       default      VICTORY  870 100%  3/4
```

`fast_capture` only shortened hold time. Its manifest text still claims “slightly lower enemy HP.”

## Proposed level concepts

### 1. Cinder Relay — VIP defense vs objective hunters
Hold a nearly immobile Relay Core while hounds/stalkers path the core pad, mortar arcs over cover, and a timed vent splits the approach.

**Expressiveness:** After moving `@aegis_gate` out of cover, the package validated, including `short_hold`. `defendTarget`, `aiControlled` VIP, `objective_hunter` + `vip_target`, capture-as-breach-zone, hazard/slow, and `zone_entered` wave all loaded. Intent showed `Hound ai=objective_hunter/vip_target -> ally_relay`. Wave 1 spawned at T105 after T80 trigger + 25t telegraph.

**Playtest note:** `idle` still won default and `short_hold`. That is a tuning miss on a long approach, and it shows `defendTarget` will not punish passivity unless hunters actually threaten the VIP inside `surviveTicks`.

### 2. Twin-Lock Drydock — breach, then hold two pads
Compound `all`: destroy `gate_south`, then capture north ridge pad and south lock. Juggernaut wave on `obstacle_destroyed`; drone wave at 40% objective.

**Expressiveness:** Validated and inspected. Compound summary, two capture shapes, boost lane, destructible gate, ridge/ramp, and both wave kinds all appeared. After 40s team-auto, gate was 165/220 and objective still 0%. Cover died; the gate did not. Team Auto fought the Sentinel and never treated the structure as the win condition.

### 3. Gravity Overlook — pull into a well, then take high ground
Capture a ridge pad, kill the marksman, pull light frames into an enemy-only well at the ramp, then spawn Ren when the marksman hits 50% HP.

**Expressiveness:** Validated. Capture-on-platform, compound capture+defeatTargets, ally reinforcement wave, and `unit_hp_pct` all loaded. Striker climbed the ramp. `idle` TIMEOUT at 50% with 2/5 alive after Ren spawned; `team-auto` VICTORY at T826 with 5/5. The pull-into-well fantasy works only if the designer aims at empty ground: aiming at the sapper’s body produced `amt=1`.

Compound nesting deeper than 2 is correctly rejected (`depth3_probe`).

## Findings

### BLOCKER

1. **CLI wave schedule omits triggers and telegraphs.**  
   Docs say `inspect` prints the wave schedule. Live `inspect` and `exec "waves"` only print id/label/status/spawns:
   `wave_flank "Flank Reinforcements" status=PENDING spawns=[...]`  
   Trigger `tick/atTick:180` and `telegraphTicks:20` never appear. Same for Cinder, Drydock, and Overlook. Browser Lab has `formatWaveTrigger`; CLI `formatWaves` in `src/combat/dsl/formatter.ts` does not. Observation JSON waves also omit `trigger`. A designer cannot verify pacing from the documented CLI loop.

2. **Compact observe columns overflow and become unreadable.**  
   `formatCompact` pads HP to 10 and position to 14. Live shield/elevation lines:
   - `Warden 911/920+16080 5/170`
   - `Striker 441/490 100 17/110 16.37,4.36@0.93m-`
   - `Marksman ... 18.50,4.50@1.00mEngineer`  
   HP, shield, EN, elevation, and target run together during the exact playtest view designers are told to use.

### IMPORTANT

3. **Point skills reject unit aliases with a coordinate error.**  
   `lab_vortex_pull` is `tgt=point`. `preview/cast sniper cast E sapper` exits 1: `Invalid X coordinate "sapper"` (`src/combat/dsl/parser.ts` calls `expectPoint()` for point skills). Direction skills accept `sapper`. Designers will try the unit name first.

4. **Arc pull aimed at a body barely moves that body.**  
   Aim `13.5 8.0` on the sapper: impact `contact=unit`, `pull amt=1`. Aim `11.0 8.0` off-body: `amt=1692`, sapper displaced ~1.7m. Pull origin is projectile `impactXZ`, so a unit-contact hit pulls the victim toward itself. The Overlook well combo is expressible only with empty-ground aim, and preview does not warn about that collapse.

5. **Move silently cancels an in-progress shield.**  
   Isolated cast+advance applied `+160`. Cast then `warden move @relay` spent 22 EN, then after 2s Warden was moving with no shield. Easy to lose the opener during CLI playtest.

6. **Level catalog is empty.**  
   `content/levels/index.json` has `"levels": []`. `levels` lists nothing; `--level eval_smoke_v6` fails. Path loading works, but the documented catalog workflow does not.

7. **Hazard cycle timings missing from CLI terrain.**  
   `terrain` shows `phase=idle dmg=35 brk=12 teams=all` and omits delay/telegraph/active/inactive/pulse. JSON observation still has those fields.

8. **Loadout omits opening readiness and skill punch.**  
   Inspect/loadout show cost/CD/cast/channel, not `initialReadyTick`, damage, Break, radius, or pull distance. T0 line/mine preview returned `COOLDOWN` because rail readyTick is 20 and mine is 30.

9. **Preview is machine JSON, and can say blocked while still succeeding.**  
   Pull preview to `11.0 8.0` reported `trajectory:"blocked"` / `blockedBy:"cover_mid"` and `ok:true`; the cast still pulled the sapper. Designers cannot trust the blocked flag for arc skills.

10. **ASCII map glyphs collide.**  
    Sapper and Stalker both `[S]`; Mortar and Marksman both `[M]`; Sentinel and Sapper both `[S]`. Legend coordinates save this, but the silhouette does not.

11. **Elevation fantasy leaks through sniper AI.**  
    Fixture marksman starts at `elev=1.000m` and later sits at `0.03–0.63m` while kiting. High-ground encounters need AI that actually holds the ridge.

12. **Team Auto does not pursue `destroyObstacles`.**  
    Drydock team-auto chipped `gate_south` to 165/220 in 40s and stayed at 0% compound progress. Breach maps need a manual script or a tactic that attacks objective structures.

13. **`event` predicates only see the last step.**  
    After pull at T81 and `advance 3s`, `assert event pull` failed even though `events` still listed the pull. Acceptance scripts must autopause or assert on the impact tick.

14. **`wave <id>` is true only after spawn.**  
    `advance until wave wave_flank` stopped at T200 spawn, after the 20t telegraph. Telegraph pause needs `event wave_telegraph`.

15. **Compare truncates variant labels** (`fast_captur`) and `strat_push.dsl` is only `team_auto` + two moves, so the fixture never shows manual upside over auto.

### NICE-TO-HAVE

16. `inspect`/`terrain` print `COORDINATES:` with no axis ticks.  
17. `dodgeTelegraphs` is schema-only; catalog already calls it reserved.  
18. No sequential objective primitive; compound `all` is simultaneous. Physical gating still works.  
19. `fast_capture` description claims lower enemy HP that the variant does not apply.  
20. CLI `--help` is unknown; bare invocation is the only usage text.  
21. Intent omits `targetZoneId` for hunters.  
22. Browser 2D/3D readability was outside this CLI pass.

## Verdict

**VERDICT: CHANGES REQUESTED**

Approval needs all of the following, then a repeat of this CLI pass:

1. `inspect` and `exec "waves"` print each wave’s trigger kind/parameters and `telegraphTicks`, matching the documented wave schedule.
2. Compact observe keeps HP, shield, EN, Break, position, elevation, and target in non-overlapping columns.
3. Point-target casts accept a unit alias as “aim at that unit,” or fail with a target-kind error instead of `Invalid X coordinate`.
4. Arc `pull` produces meaningful displacement when the aim point is occupied by the victim, or preview/docs make empty-ground aim mandatory and obvious.
5. Hazard terrain lines include cycle timings; loadouts include `initialReadyTick` and the skill numbers designers tune.
6. Either register usable packages in `content/levels/index.json`, or make `levels` / catalog IDs match the documented entry path.
7. Re-run fixture `validate`/`inspect`/`init`/`exec` skills/`branch`/`compare`/`verify`, plus one defend, one compound-breach, and one pull+elevation concept, with readable CLI output at each step.
