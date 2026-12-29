# Level Design Lab — Independent Designer Review

**Issue #386 · Deliverable 3 · `tactical-lab-v6`**

## VERDICT: CHANGES REQUESTED

The Lab is already expressive enough to design genuinely interesting tactical mecha encounters. I was able to plan an opening, execute a coordinated four-pilot maneuver, react to reinforcements, branch the battle, and verify two victories.

However, I reproduced **two functional blockers** that could invalidate a designer's conclusions about encounter mechanics and balance.

| Evaluation area | Assessment |
|---|---|
| Designer documentation | Strong |
| Tactical expressiveness | Excellent, with composition limitations |
| Interactive DSL workflow | Good |
| Encounter inspection | Needs improvement |
| Objective composition | **Blocked** |
| Strategy comparison | **Blocked** |
| Replay verification | Passed |

I read all four requested designer documents, inspected `content/shared/assets.json` and the evaluation fixture, and exercised the existing CLI bundle directly.

**Repository integrity confirmed.** No tracked files were modified. All temporary files are under `tmp/review-astra/`.

---

## 1. Live playtest results

I recorded **110 CLI invocations**, including their exact arguments, exit codes, and captured outputs.

- [Complete CLI transcript](./tmp/review-astra/cli-transcript.txt)
- [My winning manual strategy](./tmp/review-astra/ridge.dsl)
- [Verified manual replay](./tmp/review-astra/s1.replay.json)
- [Verified Team Auto branch replay](./tmp/review-astra/s2.replay.json)

### Validation and discovery

| Command | Actual result |
|---|---|
| `levels` | `LEVEL CATALOG (0 levels registered)` |
| `validate` | `VALID: tuning + scenario (eval_smoke_v6, v6)` |
| `validate --variant fast_capture` | Same validation success |
| `inspect` | Correct 24 × 16 m battlefield, four allies, two initial enemies, terrain, anchors and capture objective |
| `inspect --variant fast_capture` | Capture requirement reduced from 80 to 40 ticks |
| `init` | Running at tick 0/900 |
| `observe compact`, `full`, `json` | All succeeded |

The empty catalog is consistent with `content/levels/index.json`. Loading the unregistered fixture through its manifest path worked correctly.

### Actual tactical playthrough

I designed a maneuver around splitting the squad between the northern overlook and the relay.

- **Warden** shields the opening formation before moving onto the relay.
- **Striker** takes the northern ramp to pressure the elevated Marksman.
- **Arc Sniper** pulls the Sapper toward the western cover, then fires a piercing rail.
- **Engineer** deploys a minefield around the displaced Sapper.

This produced a satisfying sequence of interacting mechanics.

| Tick | Observed result |
|---:|---|
| 0 | Shield preview identified all four allies. |
| 11 | Shield autopause fired. `assert shield warden = 160` passed. |
| 21 | Forecast predicted Gravity Vortex impact at T34. |
| 34 | Vortex landed for 40 damage, 20 Break and 1,312 mm displacement. |
| 34 | Successfully branched into `s2.json`. |
| 57 | Forecast showed mine impact at T65 and rail impact at T66. |
| 66 | Rail dealt 125 damage and removed 60 HP from `cover_mid`. |
| 75 | Mine pulse dealt 35 damage, 14 Break and applied slow. |
| 180 | Wave telegraph autopause fired. Striker was approximately 0.81 m up the ramp. |
| 200 | Flank reinforcement spawned. Wave assertion passed. |
| 214 | Sapper dead. Relay capture began. |
| 354 | **Victory. All four allies survived.** |

The Striker initially encountered the Marksman near the ramp exit. Redirecting the Striker to `(17, 3.85)` successfully completed the ascent.

Both final assertions passed:

```text
assert elevation striker >= 1000
assert objective = 100 and result = victory
```

### Branch and replay verification

| Strategy | Victory tick | Survivors | Remaining allied HP |
|---|---:|---:|---:|
| Manual ridge maneuver | 354 | 4/4 | 2,080 |
| Team Auto enabled from T34 | 617 | 4/4 | 1,942 |

Actual CLI output:

```text
Branched verified session from tmp/review-astra/s1.json to tmp/review-astra/s2.json at tick 34

Exported replay to tmp/review-astra/s1.replay.json (tick 354, 10 commands)
REPLAY VERIFIED (tick 354)

Exported replay to tmp/review-astra/s2.replay.json (tick 617, 7 commands)
REPLAY VERIFIED (tick 617)
```

This is the strongest part of the workflow. I could establish a decision point and measure the consequences of changing tactics without replaying the opening manually.

---

## 2. Strategy and variant comparison

I ran the requested command exactly:

```powershell
node dist/combat-cli.mjs compare --level tmp/designer-eval-fixture/manifest.json --policy idle,team-auto --script push:tmp/designer-eval-fixture/strat_push.dsl --variants default,fast_capture
```

I also compared my own manual strategy across both variants and exercised the rush and spam baselines separately.

| Strategy | Variant | Result | Tick | Survivors | Allied HP | State hash |
|---|---|---|---:|---:|---:|---|
| Idle | Default | Timeout | 900 | 4/4 | 815 | `c8a0ee0bea13` |
| Team Auto | Default | Victory | 420 | 2/4 | 1,132 | `054abc50040a` |
| Supplied push | Default | Victory | 870 | 3/4 | 1,154 | `d302adbde9cf` |
| **Manual ridge** | **Default** | **Victory** | **354** | **4/4** | **2,080** | `6de8e7c657a0` |
| Rush | Default | Defeat | 814 | 0/4 | 0 | `93cfb38937bf` |
| Spam | Default | Victory | 556 | 3/4 | 1,046 | `19234e73e2cc` |
| Idle | Fast capture | Timeout | 900 | 4/4 | 815 | `87adb69d6402` |
| Team Auto | Fast capture | Victory | 380 | 2/4 | 1,188 | `6638cfb01a07` |
| Supplied push | Fast capture | Victory | 830 | 3/4 | 1,154 | `7e059c84a7d9` |
| **Manual ridge** | **Fast capture** | **Victory** | **314** | **4/4** | **2,080** | `5cf4d10cc7d6` |

### Designer interpretation

The fixture demonstrates meaningful manual tactical upside.

My manual approach finished **6.6 seconds earlier than fresh Team Auto**, preserved two additional pilots, and retained 948 more allied HP.

The supplied `push` strategy was particularly interesting. It eventually eliminated every enemy but completed the default objective with only three seconds remaining. My manual strategy won while enemies still had 774 combined HP.

That is a desirable outcome for a territorial encounter. The objective rewards controlling space independently of maximizing enemy casualties.

The fast variant consistently reduced successful completion times by exactly 40 ticks.

---

## 3. Exact commands exercised

The [complete transcript](./tmp/review-astra/cli-transcript.txt) contains every recorded command in expanded form. The following is the principal workflow, using PowerShell variables for readability.

### Package and session

```powershell
$level = "tmp/designer-eval-fixture/manifest.json"
$s1 = "tmp/review-astra/s1.json"
$s2 = "tmp/review-astra/s2.json"

node dist/combat-cli.mjs levels
node dist/combat-cli.mjs validate --level $level
node dist/combat-cli.mjs validate --level $level --variant fast_capture
node dist/combat-cli.mjs inspect --level $level
node dist/combat-cli.mjs inspect --level $level --variant fast_capture
node dist/combat-cli.mjs inspect --level $level --json

node dist/combat-cli.mjs init --level $level --state $s1
node dist/combat-cli.mjs observe compact --state $s1
node dist/combat-cli.mjs observe full --state $s1
node dist/combat-cli.mjs observe json --state $s1
```

### DSL inspection and previews

Each statement below was executed through `node dist/combat-cli.mjs exec "<statement>" --state $s1`.

```text
objectives
terrain
waves
intent
loadout
forecasts
map 0.5
anchors

preview warden cast Q @start
preview striker move @ramp_entry
preview striker move @overlook
preview sniper cast E 11.7 8.2
preview engineer cast E @mid_cover
preview warden cast Q @relay
preview engineer cast E 12.2 8.2
preview sniper cast Q 12.2 8.2
```

The negative tests behaved appropriately:

- Premature Engineer mine preview returned `COOLDOWN`.
- Out-of-range Warden shield preview returned `OUT_OF_RANGE`.
- Actually issuing `warden cast Q @relay` returned exit code `3` with `Target point is out of range`.

### Manual combat and autopause

```text
warden cast Q @start
striker move @ramp_entry
queue striker move 17.2 4.6
sniper cast E 11.7 8.2
engineer move 5 9.5
autopause add shield warden > 0
autopause add event wave_telegraph
autopause list
advance 3s
assert shield warden = 160
advance 10
forecasts
warden move @relay
advance until event pull max 3s
events 12
```

At tick 34:

```powershell
node dist/combat-cli.mjs branch $s1 $s2
```

I continued the original session with:

```text
engineer cast E 12.2 8.2
advance 3
sniper cast Q 12.2 8.2
advance 20
forecasts
terrain
advance 21
terrain
events 18
advance until elevation striker >= 1000 max 15s
waves
assert elevation striker >= 800
advance until wave wave_flank max 5s
assert wave wave_flank
warden cast E sapper
advance until objective >= 1 max 20s
objectives
striker move 17 3.85
advance 50s
assert elevation striker >= 1000
assert objective = 100 and result = victory
```

On the independent branch:

```text
autopause list
team_auto on
advance 90s
advance 90s
autopause clear
advance 90s
```

### Replay, comparison and reset

```powershell
node dist/combat-cli.mjs export-replay tmp/review-astra/s1.replay.json --state $s1
node dist/combat-cli.mjs verify tmp/review-astra/s1.replay.json

node dist/combat-cli.mjs export-replay tmp/review-astra/s2.replay.json --state $s2
node dist/combat-cli.mjs verify tmp/review-astra/s2.replay.json

node dist/combat-cli.mjs exec "reset" --state $s1
node dist/combat-cli.mjs exec "assert tick = 0" --state $s1

node dist/combat-cli.mjs compare --from-state $s1 --policy idle,rush,spam
node dist/combat-cli.mjs compare --level $level --policy rush,spam

node dist/combat-cli.mjs compare --level $level --script ridge:tmp/review-astra/ridge.dsl --variants default,fast_capture --json

node dist/combat-cli.mjs run tmp/designer-eval-fixture/strat_push.dsl --level $level --state tmp/review-astra/push.json

node dist/combat-cli.mjs reset --state $s1
```

---

# 4. Proposed tactical level concepts

These are original encounter proposals and assessments against the available primitives. I have not implemented or balance-tested the full encounters.

## Concept A — Furnace Cathedral

**Assault · 36 × 24 m · 120 seconds**

*Can the player turn an industrial reactor's cooling cycle into a weapon while fighting a heavily armored siege machine?*

```text
      NORTH — elevated firing gallery

  +------------------------------------+
  |       =====     ////^^^^^^M^^^^    |
  |  A            ##    ^^^^^^^^^^^    |
  |  A      X     ##                   |
  |  A   =====         J        D      |
  |  A      X     ##                   |
  |       ~~~~~   ##    X       C      |
  |                    =====           |
  +------------------------------------+

  J Juggernaut    D Warden Drone
  M Marksman      C Coolant structure
  X Thermal vent
```

### Tactical structure

The Juggernaut occupies the center of a reactor complex. Two directional approaches expose the squad to different dangers.

- Northern ramps lead to a Marksman-controlled firing gallery.
- The southern lane contains slowing coolant spills and destructible cover.
- Cyclic furnace vents punish static formations.
- A Warden Drone sustains the Juggernaut.
- Destroying a coolant structure triggers emergency reinforcements.

### Intended strategies

**Precision assault:** Capture the gallery, eliminate the repair drone, then exploit the Juggernaut's facing and Break windows.

**Industrial sabotage:** Breach the southern lane, manipulate lighter enemies into furnace vents, and use sustained environmental pressure while destroying the coolant structures.

### Expressiveness assessment

| Requirement | Support |
|---|---|
| Elevated firing gallery | Native platforms and ramps |
| Timed furnace vents | Native periodic hazards |
| Gravity displacement | `lab_vortex_pull` |
| Heavy boss resistance | Weight-scaled displacement |
| Repair escort | `warden_drone` |
| Breach reinforcements | `obstacle_destroyed` |
| Alternative victory routes | `compound` with `any` |
| Coolant destruction disables vents | Unsupported directly |

**Assessment — Highly feasible.**

The core encounter can be authored with the current Lab. My live rail, mine, and pull experiments give me confidence in its environmental combat foundation.

The main missing interaction is changing an existing terrain hazard when an obstacle is destroyed. A bounded terrain activation/deactivation primitive would make the industrial sabotage route substantially richer.

---

## Concept B — Twin Hearts, One Shield

**Defense · 32 × 28 m · 150 seconds**

*Can three mobile pilots protect two separated power relays when the enemy deliberately attacks whichever relay the squad abandons?*

```text
  +--------------------------------+
  |    N        >>>>>>        N    |
  |           [RELAY A]            |
  |       ====    A    ====        |
  |                                |
  |  W       ####   ####        W  |
  |             A A                |
  |       ====         ====        |
  |           [RELAY B]            |
  |    S        >>>>>>        S    |
  +--------------------------------+
```

### Tactical structure

Both relays are allied `relay_beacon` units. The squad must maintain their survival while accumulating emergency stabilization progress around them.

Enemies include objective hunters, VIP attackers, and artillery that punishes clustering.

A Juggernaut reinforcement arrives when one relay reaches critical HP.

### Intended strategies

**Mobile defense:** Rotate a Warden and Engineer between relays using boost corridors, leaving the Striker to intercept flankers.

**Forward interception:** Establish a defensive line near the enemy approaches and divert VIP hunters through taunt, displacement, and focused Break.

### Expressiveness assessment

| Requirement | Support |
|---|---|
| Two protected VIPs | Multiple `defendTarget` children |
| Emergency stabilization | `captureZone` |
| Simultaneous defensive requirements | `compound` with `all` |
| Reinforcement at critical relay HP | `unit_hp_pct` |
| Objective-specific enemy pressure | `objective_hunter`, `vip_target` |
| Stabilization while contested | **Reproduced functional blocker** |
| Dynamically attack the weaker relay | Limited targeting support |

**Assessment — Excellent concept, currently blocked in its intended form.**

The distinction between beating enemies back and maintaining a stabilization channel under fire is essential to this encounter.

The compound capture bug described below removes that distinction.

A second limitation is dynamic enemy targeting. I can author separate waves targeting each relay, but expressing “attack the currently weakest relay” would require additional targeting behavior.

---

## Concept C — The Last Train Through Blackglass

**Extraction · 50 × 18 m · 180 seconds**

*Can a squad escort a damaged reactor carrier through three kill zones while deciding when to spend limited defensive resources?*

```text
  +------------------------------------------------+
  |     ^^^M^^       X X        ^^^M^^              |
  |        /          #            /               |
  | A A   VIP --> Z1 ---> Z2 ---> Z3 ---> EXIT     |
  | A A               #                            |
  |      ~~~~~       S S       =====      J        |
  +------------------------------------------------+
```

### Tactical structure

A slow reactor carrier must cross an exposed transport corridor.

Each checkpoint introduces a different tactical test:

1. Breach a guarded barricade.
2. Protect the carrier through periodic artillery fire.
3. Choose between destroying a pursuing Juggernaut or escaping under shield cover.

### Expressiveness assessment

| Requirement | Support |
|---|---|
| Carrier represented as allied NPC | Available |
| VIP failure condition | `defendTarget` |
| Checkpoint ambushes | `zone_entered` |
| Cover destruction | Native |
| Artillery and defensive abilities | Native |
| Ordered NPC waypoint movement | Missing |
| Specific carrier entering extraction zone | Missing |
| Sequentially activated checkpoints | Missing |

**Assessment — Partial approximation only.**

The current Lab can create the battlefield and combat encounters. It cannot cleanly express the escort contract.

A team-level `zone_entered` trigger allows a fast Striker to activate a checkpoint while the carrier remains behind. Accumulating capture progress across several zones also does not guarantee the intended order of arrival.

### Recommended future bounded primitives

| Primitive | Proposed behavior |
|---|---|
| `followRoute` | AI-controlled unit follows an ordered list of named anchors. |
| `unit_entered` | Wave trigger requires a specified living unit to overlap a specified zone. |
| `extractUnit` | Objective succeeds when a specified living unit occupies the extraction zone for a defined number of ticks. |

These would generalize to convoy missions, civilian evacuation, retreat encounters, rescue operations, and moving defensive objectives.

I would treat these as future expansion work, outside the immediate approval requirements.

---

# 5. Findings

## BLOCKER B1 — Compound objectives silently ignore contested capture settings

**Severity:** BLOCKER  
**Confidence:** Reproduced with matched, independently validated fixtures.

The Mechanics Catalog documents `requireUncontested: false` as permitting capture progress while both teams occupy the zone.

I created two temporary packages:

- [Control scenario](./tmp/review-astra/control/scenario.json)
- [Compound scenario](./tmp/review-astra/compound/scenario.json)

Both position the Warden directly on the relay alongside the enemy Sapper. Both use a 10-tick hold with `requireUncontested: false`.

The control uses a standalone capture objective. The compound version combines the same capture objective with `survive` for 10 ticks.

### Reproduction

```powershell
node dist/combat-cli.mjs validate --level tmp/review-astra/control/manifest.json
node dist/combat-cli.mjs init --level tmp/review-astra/control/manifest.json --state tmp/review-astra/control.json
node dist/combat-cli.mjs advance 10 --state tmp/review-astra/control.json
node dist/combat-cli.mjs exec "terrain" --state tmp/review-astra/control.json

node dist/combat-cli.mjs validate --level tmp/review-astra/compound/manifest.json
node dist/combat-cli.mjs init --level tmp/review-astra/compound/manifest.json --state tmp/review-astra/compound.json
node dist/combat-cli.mjs advance 10 --state tmp/review-astra/compound.json
node dist/combat-cli.mjs exec "terrain" --state tmp/review-astra/compound.json
```

### Actual results

| At tick 10 | Standalone | Compound |
|---|---:|---:|
| Validation | Passed | Passed |
| Owner | Contested | Contested |
| Capture progress | 10/10 | **0/10** |
| Objective progress | 100% | 50% |
| Result | Victory | **Running** |

Compound output:

```text
Summary: Capture zone_cap (0%) + Survive (10/10t)
```

The victory assertion returned exit code `4`.

### Root cause

[simulation.ts, lines 6677–6681](./src/combat/core/simulation.ts#L6677) checks the root objective kind when resolving contested capture. It defaults to requiring uncontested control whenever the root is compound.

This conflicts with [MECHANICS_CATALOG.md, lines 275–293](./docs/level-design-lab/MECHANICS_CATALOG.md#L275).

**Required fix:** Resolve contested capture rules from the applicable objective children. Define or reject conflicting capture rules referencing the same zone. Add regression coverage for standalone, `all`, `any`, and nested objectives.

---

## BLOCKER B2 — Checkpoint comparison silently substitutes idle behavior for rush and spam

**Severity:** BLOCKER  
**Confidence:** Reproduced and confirmed in implementation.

After resetting `s1.json` to tick zero, I ran:

```powershell
node dist/combat-cli.mjs compare --from-state tmp/review-astra/s1.json --policy idle,rush,spam
```

Actual results:

| Label | Result | Commands | Hash |
|---|---|---:|---|
| idle | Timeout T900 | 0 | `c8a0ee0bea13` |
| rush | Timeout T900 | 0 | `c8a0ee0bea13` |
| spam | Timeout T900 | 0 | `c8a0ee0bea13` |

I then ran:

```powershell
node dist/combat-cli.mjs compare --level tmp/designer-eval-fixture/manifest.json --policy rush,spam
```

| Label | Result | Commands | Hash |
|---|---|---:|---|
| rush | Defeat T814 | 4 | `93cfb38937bf` |
| spam | Victory T556 | 31 | `19234e73e2cc` |

### Root cause

[main.ts, lines 1102–1113](./src/combat/cli/main.ts#L1102) only explicitly enables `team-auto` in the checkpoint policy loop. Other policy labels advance the loaded engine without running the corresponding baseline behavior.

Fresh comparisons dispatch distinct policies at [lines 1129–1149](./src/combat/cli/main.ts#L1129).

This is dangerous for encounter balancing. A designer could conclude that aggressive play is ineffective because the comparison table silently measured three passive simulations.

**Required fix:** Implement genuine checkpoint policy execution, or explicitly reject unsupported checkpoint policies. Unknown policy names must also fail. Never return a successful, mislabeled comparison.

---

## IMPORTANT I1 — Inspection hides the reinforcement schedule

At tick zero, `inspect` and `exec "waves"` returned:

```text
wave_flank "Flank Reinforcements" status=PENDING
spawns=[enemy_stalker_w1:flank_stalker@(20.00,12.50)]
```

The fixture defines a trigger at tick 180 and a 20-tick warning.

Neither timing value was visible in the pending-wave text. The JSON observation also lacked the configured trigger.

At tick 180, the command finally showed:

```text
status=TELEGRAPHING spawnAt=T200
```

The [DSL workflow, lines 56 and 156](./docs/level-design-lab/DSL_PLAYTEST_WORKFLOW.md#L56) promises wave schedule and trigger information.

Implementation evidence — [formatter.ts, lines 386–404](./src/combat/dsl/formatter.ts#L386).

**Recommendation:** Display the configured trigger, telegraph duration, expected spawn time when calculable, and runtime status.

```text
wave_flank | PENDING
Trigger: tick >= 180
Warning: 20t
Expected spawn: T200
```

The same principle applies to HP, objective progress, and obstacle destruction triggers.

---

## IMPORTANT I2 — Compound objective inspection loses actionable detail

The compound test displayed:

```text
Kind: compound | Progress: 50%
Summary: Capture zone_cap (0%) + Survive (10/10t)
```

It did not expose the child capture target, contested rule, individual completion flags, or minimum-survivor requirements.

[formatter.ts, lines 291–326](./src/combat/dsl/formatter.ts#L291) formats the root objective fields without recursively displaying its children.

This makes debugging a complex encounter considerably harder.

**Recommendation:** Render an indented objective tree with per-child counters, requirements, completion, and failure state.

The DSL would also benefit from predicates for individual zone progress, ownership, and objective children.

---

## IMPORTANT I3 — Unreachable movement previews look successful

At tick zero:

```text
preview striker move @overlook
```

Returned:

```json
{
  "ok": true,
  "code": null,
  "arrivalTicks": null,
  "path": [],
  "pathLength": null
}
```

The overlook anchor coincides with the enemy Marksman's initial location.

Nearby alternative destinations returned valid paths:

| Destination | Estimated arrival |
|---|---:|
| `@ramp_entry` | 106 ticks |
| `17 3.85` | 135 ticks |
| `17.2 4.6` | 136 ticks |
| `@overlook` | Unknown |

[simulation.ts, lines 7406–7424](./src/combat/core/simulation.ts#L7406) returns a successful movement preview even when the planner supplies no path.

The command may be legally issuable, but a designer needs to distinguish legal coordinates from a currently reachable destination.

**Recommendation:** Add explicit path availability and a reason such as `DESTINATION_OCCUPIED` or `NO_CURRENT_PATH`.

---

## IMPORTANT I4 — V6 ability previews omit key tactical effects

The shield preview correctly identified four affected allies and the impact timing, but provided no predicted shield amount or expiry.

The pull preview correctly exposed damage and Break, but omitted the predicted displacement and destination.

The mine preview exposed impact geometry without clearly summarizing its activation window and future pulse effects.

I had to consult asset JSON and advance the simulation to establish these values.

**Evidence:** [CLI transcript entries 017, 020, 044 and 047](./tmp/review-astra/cli-transcript.txt).

**Recommendation:** Extend previews with optional effect-specific fields.

- Predicted shield grant and expiry.
- Predicted displacement and stopping reason.
- Hazard activation, expiration and pulse schedule.
- Applied statuses and durations.
- Predicted obstacle damage.

These would materially improve the designer's ability to construct environmental combinations.

---

## IMPORTANT I5 — Compact observations merge unrelated values

Actual output:

```text
Warden     911/920+16078    5/170
Striker    490/490+160100   0/110
Marksman   440/440    100  0/85     18.50,4.50@1.00mEngineer
```

`911/920+16078` represents 911 HP, 160 shield, and 78 energy. The formatting visually combines shield and energy into one number.

The same problem joins elevation and target names.

Implementation evidence — [formatter.ts, lines 110–139](./src/combat/dsl/formatter.ts#L110).

**Recommendation:** Guarantee delimiters between columns and calculate widths from the displayed data. Give shields their own column.

---

## NICE-TO-HAVE findings

| Finding | Evidence | Recommendation |
|---|---|---|
| Variant names truncated | `fast_capture` displayed as `fast_captur` | Use dynamic column widths. [main.ts:1182](./src/combat/cli/main.ts#L1182) |
| Fixture description inaccurate | Manifest claims reduced enemy HP, but both variants retain 560/440 HP | Correct the temporary fixture description or add the intended override. |
| Missing future reinforcement loadouts | `loadout enemy_stalker_w1` returned only `LOADOUTS:` with exit 0 | Resolve future wave units from tuning or explain why unavailable. |
| Static hazard timing difficult to read | `terrain` shows phase and damage but omits cycle timing | Display remaining phase duration and next pulse. JSON already exposes useful timing. |
| Script comparison continuation is implicit | `run strat_push.dsl` stopped at T200 while `compare` continued to T870 | Document automatic continuation to terminal outcome. [main.ts:1167](./src/combat/cli/main.ts#L1167) |
| Limited map annotation | Terrain symbols are readable, but anchors and future spawn points require separate lookup | Add optional anchor and wave overlays. |
| No registered sample level | `levels` returned zero registered levels | Consider shipping a small reference package when the catalog is populated. |

---

## 6. Documentation assessment

| Document | Designer assessment |
|---|---|
| [DESIGNER_BRIEF.md](./docs/level-design-lab/DESIGNER_BRIEF.md) | Excellent articulation of tactical goals, designer ownership and approval criteria. |
| [MECHANICS_CATALOG.md](./docs/level-design-lab/MECHANICS_CATALOG.md) | Valuable reference with concrete IDs and numerical domains. Needs clearer composition semantics and alignment with observed behavior. |
| [LEVEL_SPEC_TEMPLATE.md](./docs/level-design-lab/LEVEL_SPEC_TEMPLATE.md) | Strong implementor handoff. The requirement for two strategies and acceptance checks is particularly useful. |
| [DSL_PLAYTEST_WORKFLOW.md](./docs/level-design-lab/DSL_PLAYTEST_WORKFLOW.md) | Effective onboarding guide. Some inspection and comparison capabilities are overstated. |
| [assets.json](./content/shared/assets.json) | Good reusable design vocabulary. Nine allied units, eight enemy units, 23 skill definitions and eight tactics provide substantial encounter variety. |

I would be comfortable handing the documentation to another experienced level designer. I would currently caution them against trusting compound contested objectives and checkpoint baseline comparisons.

---

## 7. Approval requirements

I would approve Deliverable 3 once the following items are resolved and verified.

### Mandatory

- [ ] **B1:** Contested capture behaves consistently inside standalone and compound objectives.
- [ ] **B2:** Checkpoint comparisons execute the requested policy correctly or reject unsupported policies explicitly.
- [ ] **I1:** Pending reinforcement triggers and telegraph durations are inspectable.
- [ ] **I2:** Compound objective children and their actual requirements are inspectable.
- [ ] **I5:** Compact observation columns remain unambiguous with shields and elevation.

### Recommended before broader designer adoption

- [ ] Distinguish accepted movement commands from available movement paths.
- [ ] Extend v6 previews with displacement, shield, hazard and status information.
- [ ] Add targeted zone and objective-child predicates.
- [ ] Document script continuation behavior and cumulative capture semantics.

The proposed escort and terrain-switching primitives are future enhancements and do not gate approval.

### Review scope

This assessment covers the requested live CLI workflow, designer documentation, shared assets, source inspection, and two additional controlled objective tests. Browser 2D/3D readability was outside this review. The proposed encounters remain design assessments.

All evidence is retained in [tmp/review-astra/](./tmp/review-astra/). The original fixture and tracked repository files remain unchanged.

---

**Final designer judgment:** The Lab successfully supports meaningful tactical experimentation. The verified manual victory demonstrates that its existing primitives can produce measurable positioning, timing, and coordination advantages. The remaining approval issues concern whether designers can reliably interpret and trust their experiments.

**VERDICT: CHANGES REQUESTED**