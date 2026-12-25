# First Breach v4 · Projectile travel and area attacks

**Implementation contract for AGY Neon** · `feat/astra-tactical-v4-projectiles-aoe` · base `9a95bc18817a1516b308d2d6d3ef59fbee4c5ab0`

**Status** · Design for implementation and subsequent Astra review. Section 11 defines the release gates. No v4 balance result is assumed.

## 1. Player contract and compatibility

1. **Aim, commit, arrive.** A pulse releases an attack. Every damaging, healing or vulnerability effect travels for at least one simulation interval before contact. A round bursts once, a swing can catch a late entrant, and a moving dash sweeps its lane. No separate single-target hit. The intended target can dodge, another body can intercept and a cluster can share the full effect.
2. **Read the first contact.** Show where the attack will actually burst, who will be hit and when. A wall can take the shot. Low cover still reduces direct damage. A lunge closes distance without granting free rear damage. Movement, facing and interrupt timing remain decisions.
3. **Support selects a faction.** The intended faction alone can intercept a support bullet. Heal and auto-heal collide with and affect only the shooter's team. Increase Damage Taken collides with and affects only opponents. Both cross low cover at full strength and stop at high walls. No friendly damage, friendly vulnerability or enemy healing.
4. **Freeze the base.** Preserve every existing tuning value, including all HP, radii, heights, movement, ranges, attack intervals, damage, Break, heal, status, threat, energy, initial readiness, cooldown, phase lengths, pulse offsets, dash values and obstacle damage. Keep all scenario gameplay fields, spawns, anchors, obstacle boxes, objective and 1800t limit. Only version metadata and the additions in §2 change content. Keep queue semantics, lanes, autonomous role priorities, taunt, movement intents, navigation, selection, controls, pause rules and telemetry except for explicit delivery changes here.
5. **One clock.** Integer mm, 10 Hz, 100 ms per tick at default 1×. Keep the checked-in 4× slower pacing exactly. Never multiply tick counts again. Preserve 0.25× / 0.5× / 1× / 2× / 4×, 5 steps per RAF with carried credit, fractional rate switching, hidden-tab freeze, pause/reset behavior, smooth 60 FPS rendering and existing HUD/layout guarantees. No wall-clock time, randomness, graphics, input-device or frame data in simulation.
6. **Version gate.** Use `schemaVersion: 4`, `ruleset: "tactical-v4"` on tuning, scenario, observation, replay and CLI metadata, `scenario.id: "first_breach_v4"`, `replayVersion: 2`, `CombatSession.version: 4`. Set the browser API version to `4.0.0` and ruleset to `tactical-v4`. Default CLI state path is `.combat/session-v4.json`. Require matching embedded versions. Use embedded tuning/scenario, options, commands ordered by (tick, sequence), endTick, expectedState and expectedEvents. Keep strict JSON, canonical serialization and first differing JSON pointer. Verify by re-execution in Node and browser, including mid-flight saves. Restore only after full verification.
7. Reject legacy replays before simulation in schema, ruleset, replayVersion order. For the owner fixture return `{ok:false,tick:0,mismatchPath:"/schemaVersion",expected:4,actual:3}`, no engine or step events. Surface “Legacy tactical-v3 replay · verify with 9a95bc1” in CLI/browser, use existing mismatch exit status. Reject v3 sessions at `/version`. Failed loads leave the live session untouched. Keep `artifacts/combat-v3/` byte-identical. The owner replay has Git blob `1e04596e5c9d4f8d44067120b5b79015c19ede53` and verifies at T=338 using the base checkout's `node dist/combat-cli.mjs verify artifacts/combat-v3/owner-first-play.replay.json --json`. Never relabel its commands or expected results as v4.

## 2. Content delta and tuning

Add exactly one required object `delivery` under every `units.*.auto`, `units.simone.autoHeal` and `skills.*`. These are the complete JSON keys per variant. Keep legacy `kind`, `trajectory`, `visual` and `target` for identification and input defaults. Dispatch effects by delivery. No new global constants.

```ts
type Filter = 'all_bodies' | 'ally_only' | 'enemy_only'
type Delivery =
  | { type: 'swing', travelTicks: number, activeTicks: number, obstacleDamage: number }
  | { type: 'lunge', stepMm: number, travelTicks: number, activeTicks: number, obstacleDamage: number }
  | { type: 'wave', travelTicks: number, activeTicks: number, obstacleDamage: number }
  | { type: 'direct', speedMmPerTick: number, radius: number, filter: Filter,
      splashRadius: number, obstacleDamage: number }
  | { type: 'arc', speedMmPerTick: number }
  | { type: 'dash' }
  | { type: 'aura' }
```

**Table notation.** Swing, lunge and wave columns give travel / active / obstacleDamage. Only lunge has stepMm. Direct columns give speedMmPerTick / radius / filter / splashRadius / obstacleDamage. Arc has speedMmPerTick alone, a point collider (radius 0), all_bodies and existing skill radius and obstacleDamage. Last column is an audit of existing values, never duplicate them in delivery. All timings in ticks. A slash between HP and BR means damage and Break per victim.

| Config owner | type | New fields in order above | Existing payload and reach |
|---|---|---|---|
| ren.auto | swing | 1 / 3 / 10 | 10/3 · 650 |
| kurumi.auto | swing | 1 / 3 / 9 | 9/5 · 750 |
| manami.auto | direct | 2200 / 125 / all_bodies / 700 / 11 | 11/3 · 8500 |
| simone.auto | direct | 2000 / 125 / all_bodies / 700 / 8 | 8/2 · 7000 |
| simone.autoHeal | direct | 1800 / 125 / ally_only / 1000 / 0 | heal 12 · 7000 · threshold 7000 bps |
| sentinel.auto | swing | 1 / 3 / 24 | 24/8 · 900 |
| mortar.auto | direct | 2000 / 125 / all_bodies / 800 / 16 | 16/4 · 13000 |
| hound.auto | swing | 1 / 3 / 13 | 13/4 · 600 |
| ren_back_melee | lunge | stepMm 600 · 1 / 3 / 60 | 60/12, 105/20, 165/32 · 850 |
| ren_dash_attack | dash | — | 65/18 · 175 step · 3500 max · +250 |
| kurumi_taunt | aura | — | 4500 · 100 then 25 every 40t |
| kurumi_interrupt | lunge | stepMm 375 · 1 / 3 / 55 | 55/48 · 1000 |
| manami_ranged | direct | 2500 / 125 / all_bodies / 1000 / 35 | 135/25 · 10000 |
| manami_barrage | arc | 800 | 42/9 · 11000 · radius 1800 · terrain 35 |
| simone_heal | direct | 1800 / 125 / ally_only / 1250 / 0 | heal 85 · 8000 |
| simone_vulnerability | direct | 2000 / 125 / enemy_only / 1100 / 0 | 15000 bps for 140t · 8500 |
| sentinel_cleave | wave | 2 / 3 / 45 | 145/40 · acquire 2800 · effect 3000 · 90° |
| sentinel_slam | wave | 2 / 3 / 45 | 115/65 · 2600 · minVictims 2 |
| mortar_bomb | arc | 800 | 160/28 · 15000 · radius 1700 · terrain 45 |
| mortar_triple | arc | 800 | 80/16 · 15000 · radius 1500 · terrain 25 |
| hound_dash | dash | — | 65/20 · 250 step · 5000 max · +150 · gap 1200–4500 |
| hound_bite | lunge | stepMm 300 · 1 / 3 / 70 | 70/22 · 800 |

Extend strict key sets in `validation.ts`, including nested auto and autoHeal. Require the listed variant and filter for each role/slot, exactly one pulse at offset 4 for lunges, 90° for cleave. Reject missing/extra keys, fractions, negative zero, non-safe integers, invalid enum combinations and out-of-bounds values at their JSON pointers. Enforce these inclusive bounds for new fields. Speed and step must be 1–10000. Direct radius must be 1–500 and below directGroundHeight, splashRadius 1–5000 and ≥ radius. Require travelTicks and activeTicks each 1–4 with sum ≤5. Require obstacleDamage 0 on support and 1–1000 on damaging variants that add the field. Preserve v3 validation elsewhere. Add a content equality test stripping delivery and normalizing version metadata and scenario ID against the pinned base.

## 3. Authoritative state and events

Use the existing Vec2 (x,z), Vec3 (x,y,z), Heading and Footprint types. Squaring a vector means its dot product with itself. Add the following in `core/types.ts`. All numbers in state are safe integers. Use null for absence, plain JSON arrays and records. Units remain indexed after death.

```ts
type Origin = {
  actorId: string, team: Team, source: 'auto' | 'autoHeal' | 'skill',
  skillId: string | null, actionId: number | null, pulseIndex: number | null,
  targetId: string | null, launchTick: number
}
type ProjectileState = Origin & {
  id: number, type: 'direct' | 'arc', filter: Filter,
  start: Vec3, aim: Vec2, prevPos: Vec3, pos: Vec3,
  radius: number, splashRadius: number, speedMmPerTick: number,
  maxDistance: number, flightTicks: number, remainingTicks: number,
  coveredBy: string[], arcOverWalls: string[]
}
type ActiveZoneState = Origin & {
  id: number, footprint: Extract<Footprint, {kind:'cone' | 'circle'}>,
  activeTick: number, endTick: number, remainingTicks: number, hitIds: string[]
}
type DeliveryState = {
  nextProjectileId: number, nextZoneId: number,
  projectiles: ProjectileState[], activeZones: ActiveZoneState[]
}
type Contact = 'unit' | 'obstacle' | 'ground' | 'boundary' | 'range'
```

- Extend CombatState and Observation with DeliveryState. Reset counters to 1 and arrays to empty. Allocate by post-increment at spawn, never recycle or share counters. Store ascending numeric IDs. Unit order is scenario allies then enemies, each in declaration order. Terrain order is ASCII ID. All set-like lists are unique in canonical order. For zone hitIds use `u:<id>` then `o:<id>`, sorted within kind as above. Retain dash action.hitIds as raw unit IDs in first-hit order. Clone nested fields on all read, export and reset paths.
- For skills, actionId = instanceId and pulseIndex is zero-based in pulseTicks. Autos use null for all three skill/action/pulse fields. targetId identifies the intended unit if supplied, including AI primary, never controls damage. Snapshot team, geometry and provenance at launch. Read payload from immutable embedded config by actor.unit and source or skillId. Once released, every round and zone survives retarget, movement, interrupt, Break, cancellation, recovery, target loss and source death. No independent expiry on owner state. Never respawn on replay load.
- Keep action.footprint as the intent. Direct shots and lunges use unit with acquisition range, artillery uses the locked ground circle, other skills retain their v3 shapes. For unit-bound actions update targetPos to the live center until lock or final release. Render projected effects from §9 rows. Preserve action.footprint=none in recovery. Do not draw spent intentions as danger.
- A new projectile starts with prevPos = pos = start. aim is the committed XZ point. maxDistance is the direct center travel budget or arc horizontal ceiling distance. flightTicks counts intervals to the unobstructed, unbounded endpoint. At boundary T store remainingTicks = launchTick + flightTicks − T. Early detonation removes it immediately. A round cannot pierce or hit twice, so it needs no hit list. Circular bursts are instantaneous single sweeps, never stored as persistent zones.
- Zone origin, heading and final reach are immutable. activeTick = launchTick + travelTicks, endTick = activeTick + activeTicks (exclusive), remainingTicks = endTick − T. Present for launchTick ≤ T < endTick. Expire at endTick before checking contacts. Travel has zero hits. Each active tick tests the full locked shape. Add each newly affected ID before applying effects. A previously occluded or absent body can enter later.
- Extend CombatEvent, drafts, clone paths and visual mapping with `projectileId, zoneId, pulseIndex` (number|null), `contact` (Contact|null), `contactId` (raw string|null), `coveredBy, arcOverWalls` (string[], default []). Unused scalar fields default null. Keep existing action IDs on their own events. Tag delivery events and consequent hit/heal/status/obstacle events with the originating delivery IDs. Keep `skill_interrupt.actionId` identifying the interrupted action.
- In emission order, `skill_pulse` or `auto_attack` / `auto_heal` records release intent, then `projectile_launch` (from start, to intended point at nominal y, ground y for arc) or `zone_spawn` (final footprint, durationTicks = travel + active). On contact emit `projectile_impact` with from = last segment start, to = rounded contact, contact kind/ID, accumulated terrain evidence and circle. Emit `zone_hit` once per nonempty sweep with footprint, then `zone_expire` at endTick. Both impact and zone_hit carry relatedIds of this sweep's unit victims. Use contactId for the collider even if friendly, targetId for intended target on delivery events and actual recipient on effect events. Emit normal per-recipient events after the sweep header. An empty burst still emits impact. Render flights and zones from state. Use visual=null on release and zone events, and visual=area_impact with durationTicks=3 on projectile_impact for the single shockwave. Suppress duplicate v3 tracers, beams and pulse visuals. Register new names for DSL event predicates and formatting.

## 4. Tick contract

Use `simulation.ts` as the sole effects authority. For one step from n to b = n+1, return unchanged if terminal. The following list defines precedence even on simultaneous releases. All step effects are stamped b except commands and enemy starts explicitly stamped n. Active statuses use [startTick, untilTick).

1. **Commands at n.** External issue stays synchronous and in sequence order. Zero velocities. Execute at most one eligible queued head per ally as in v3. Refresh aggro and basic selection, start eligible enemy skills at n in canonical order using readiness and energy at n. Preserve the existing AI decision boundary so first warnings and cooldowns do not drift. Record foreground and Broken suppression at n, including new starts.
2. **Boundary housekeeping.** Expire statuses due at b in unit order, resetting Break as before. Then on b divisible by 20 grant 2 energy capped by max to each living unit and emit only positive gains. Do not run these phases again at step end. Suppression at n still blocks movement and autos during this interval. Impact modifiers use b.
3. **Body movement.** Snapshot movement intents. In unit order commit one normal, dash or lunge step against already committed earlier bodies and still-current later bodies. Cast and nonmoving channel hold. Preserve recovery movement. Capture dash contacts at each dash commit per §5. Refresh taunt, selections, facings and dynamic footprints. At b=C capture lunge locks now, before phase 4. Freeze these positions and headings for projectile and zone tests at b. Death removes a collider immediately. This is ordered movement then flight, with no simultaneous extrapolation of unit velocity.
4. **Actions.** In unit order recheck life, Broken and same active instance. Apply captured dash hits or release scheduled pulses at b. Increment pulsesCompleted once per reached pulse, including a miss. Recompute nextPulseTick only if still channeling. A dash can cancel a later actor's unreleased pulse. A release already performed stands.
5. **Flight.** Step projectiles launched before b, lowest ID first, one swept segment each. Resolve each burst fully before the next ID. Earlier destruction, deaths, Break, vulnerability and healing affect later IDs. Fractional collision times order candidates only inside one segment.
6. **Zones.** Visit ascending zone IDs, expire due zones, skip travel, resolve active sweeps. An interrupt here cannot recall a projectile or zone released in phase 4, including at b. It can prevent a pulse at b+1.
7. **Autonomy.** Reselect targets on the current board. For each surviving, unbroken unit with no foreground now or at n, no Broken at n and n ≥ nextAutoTick, perform at most one eligible basic release stamped b. Set nextAutoTick = n + auto.intervalTicks. Simone shares this timer across both basics. No target means no timer spend. New objects first step at b+1.
8. **Phases and terminal.** Advance existing action and aura clocks once, including taunt membership before pulse. Do not decrement recovery entered at b. Set tick = b. Death and cancellation were immediate per hit. Now test insufficient allies → defeat, zero enemies → victory, b ≥ limit → timeout, in that order. Rebuild final taunt membership, targets, headings, footprints and observation even on terminal. Freeze remaining objects on terminal, no post-battle drain. Preserve completed velocity. Deliver step events in append order, never re-sort by timestamp.

For start S, cast end C = S + castTicks, channel end H = C + channelTicks, normal recovery end R = H + recoverTicks. Pulse offset p releases at L = C + p including p = channelTicks. Newly released projectiles and zones wait one interval before contact. Dash and lunge movement intervals begin at C, first commit C+1. Travel never extends action locks or delays cooldown, which remains S + cooldownTicks. A cancelled action loses only future releases and movement. Preserve v3 recovery, cost and refund rules.

## 5. Melee, dashes and aura

### 5.1 Acquisition and commitment

Use squared XZ distance ≤ (caster radius + target radius + allowed gap)² for a unit and ≤ (caster radius + range)² for a ground point. Require a living target of the proper team, arena bounds, current v3 actor/lane/energy/ready checks and order of error codes. Keep static queue checks and revalidate on execution.

- **Swing.** Basic melee requires v3 auto range and ground LOS. At release lock the caster center and normalize target center minus origin with actor heading fallback and headingScale 10000. Spend the interval once, spawn the 90° swing. At L show windup, at L+1, L+2 and L+3 sweep the sector, remove at L+4. No follow or turning. Its visible life is 0.4 sim s.
- **Lunge.** Unit-target an enemy. Keep the existing enemy input mode. Extend the legal surface gap to `skill.range + stepMm × pulseTicks[0]`. Require ground LOS to the intended center at acquisition. Show the extended ring and the short cone separately. Use the same acquisition for Hound E, retaining E before Q. During cast track the live target. At C after movement lock its current center in action.targetPos and direction in lockedHeading. Preserve that heading until release. Losing the target before lock triggers v3 target_lost and recovery. From C onward even a dead or departing target leaves a committed point. Never recompute the lock during channel.
- For C+1 through C+4 inclusive run `computeDashStep` toward the locked center with budget stepMm, the caster radius, arena, intact obstacles and `getSolidBodiesForActor`. Allies may overlap allies as in v3. Every opponent is solid. Use the farthest legal discrete prefix from `stepTowardPoint`, including its continuous swept legality check. Tangency is legal, penetration forbidden. On obstruction or reaching the point latch dashStopped for all later steps. No sliding, re-path, crossing a body or damage along a lunge. Even when already in short reach, advance toward contact. Record actual velocity, distance and dash_step trail exactly as dash movement. At L = C+4 spawn a swing at the actual stop with locked heading even on a blocked or zero displacement. No second range/LOS gate against the primary. Resolve actual overlaps only.
- `killUnit` must test pending unit dependence explicitly instead of testing footprint.kind. Only a still-tracking lunge or unit-bound shot with unreleased pulses loses its target. A point lock, Cleave, dash, committed lunge or released object never does. Use the existing target_lost transition without a refund. Do not replace an expired primary with a new unit.

| Attack | Max approach | Legal gap | Full sector radius from center | First check from S |
|---|---:|---:|---:|---:|
| Ren Q | 2400 | 3250 | 1300 | 17t |
| Kurumi E | 1500 | 2500 | 1650 | 13t |
| Hound E | 1200 | 2000 | 1250 | 29t |

These are upper bounds on movement. Integer stepping, obstructions and target motion can leave an admitted cast short. Use actual steps in preview.

### 5.2 Exact footprints

All swing and lunge footprints are closed 90° sectors, originRadius = caster radius, range = the **original** auto or skill range. Cleave locks heading at skill_start and uses effectRange 3000 with originRadius 750. Slam locks the release center, radius 2600 plus originRadius 750. Both Sentinel waves start at the release center, travel for 2t and sweep at L+2..L+4 inclusive, disappearing at L+5. First possible contact is S+62 for Cleave, S+74 for Slam. Keep Cleave acquisition gap 2800 and Slam's requirement for two visible opponents in radius. No hit on entering a telegraph.

Define O = origin, H = locked heading, R = originRadius + range (or + radius). A sector contains offsets V with `dot(H,V) ≥ abs(cross(H,V))` and `V² ≤ R²`. Use **shape overlap**, including a body whose center lies outside the angle. Replace the center-only cone helper for every v4 effect, preview, AI victim count and danger check.

1. Disk versus circle uses `|center−O|² ≤ (R+r)²`. Circle versus box uses closest point clamped to the closed XZ rectangle.
2. Disk versus sector, with V = disk center − O, first accept the expanded radial check above if V is in the angular wedge. Otherwise test distance ≤ r to either finite radial edge. Edge vectors E are `(Hx−Hz,Hz+Hx)` and `(Hx+Hz,Hz−Hx)`. Set q = E², d = dot(E,V). If d ≤ 0 use V² ≤ r². If d² ≤ R²q and d > 0 use `V²q − d² ≤ r²q`. Otherwise the closest point is the arc endpoint. Set w = V² + R² − r² and accept if w ≤ 0 or `w²q ≤ 4R²d²`.
3. Box versus sector, translate corners by −O, clip the rectangle in perimeter order to both closed half-planes `dot(H,V) ± cross(H,V) ≥ 0`. On an edge A→B crossing linear boundary f=0 insert `A + (B−A) f(A)/(f(A)−f(B))` using exact rational coordinates. Empty fails. Accept if original box contains O, any clipped vertex has squared length ≤ R², or distance from zero to any clipped edge ≤ R. Use clamped dot projection, degenerate edges as points. Include corner and line tangencies. No center or corner sampling shortcuts.
4. Swing, lunge and Sentinel wave unit victims also require `hasGroundLOS(O,center)` against every intact box. For destructible box victims test overlap and LOS from O to the closest clamped box point, excluding that box. Walls shield but never take HP damage. Apply §8 once per new victim with the table's fixed obstacleDamage.

For **Ren Q**, classify each victim at first contact using `classifyPosition(victim.body,victim.heading,O)`. Let V = O − victim center, d = facing·V, m = facing² V². Coincident is front. For 4d² ≥ m use rear when d < 0, front when d > 0, otherwise flank. Remaining angles are flank. Apply rear 165/32, flank 105/20 or front 60/12 independently. Never use pre-lunge position, primary class or the cursor angle as a shared bonus. **Kurumi E** deals 55/48 first, then calls applyInterruptToTarget once on each surviving, unbroken victim. Kill or Break takes precedence. **Hound E** delivers 70/22 with no control effect.

### 5.3 Moving attacks and non-attack aura

Ren E and Hound Q are traveling capsule attacks. The actor is the projectile. Preserve current point, nonzero direction, displacement and trajectory validations (Ren uses `none`, Hound AI requires clear ground lane). Lock direction at S. Commit 20 steps C+1..C+20 using the existing dash solver and hit list. At each movement commit capture living opponents within caster.radius + hitRadius + victim.radius of the closed actual segment, including a stationary segment after stopping. Require rational ground LOS from closest projection. In phase 4 apply once per surviving victim for the whole action if the same instance is still active. No terrain damage or terminal second burst. Dashes do not create autonomous zones.

Kurumi Q remains the indefinite, mobile, ground-LOS taunt in its separate aura lane. Preserve activation, idempotent recast, entry/exit, forced targeting, pulses, cancellation and cooldown. It changes threat and deals no attack, healing or vulnerability, so it has no projectile.

## 6. Direct fire, support and first contact

### 6.1 Selection and line of fire

| Source | Intention | Bodies that stop flight | Unit recipients |
|---|---|---|---|
| Offensive direct or artillery | Enemy or configured ground point | Every living body except shooter, including a friendly screen | Living opponents only |
| Heal or autoHeal | Living teammate including self | Living teammates except shooter, even at full HP | Living teammates including shooter |
| Vulnerability | Living opponent | Living opponents only | Living opponents only |

Team comparisons are relative to the launch team. Exclude shooter for the entire flight. Bodies already intersecting at the start of a swept interval count at fraction zero, including overlapping teammates if eligible. A friendly impact can splash nearby opponents. No piercing. Never reapply collision filters as a “primary only” victim rule.

- Manami Q, Simone Q/E and all direct basics retain unit targeting. Manual casts validate team and range at S. Each pulse aims anew at the live target center at L, with range rechecked. If out of range emit skill_pulse then miss(reason=out_of_range), no round. Handle death per §5. After release aim never homes. A terrain interception is a legal manual shot, with a prominent intercept warning and actual burst preview. A blocked shot never deals guaranteed damage to the designated unit.
- Manami E and enemy artillery commit an in-arena point at S. Allow manual arcs onto or beyond obstacles within point range. Keep the lock for every pulse even after primary death. Player point casts have targetId=null. Eliminate v3's up/across/down arc admission test.
- For autonomous direct selection, keep v3 priorities, focus, thresholds and tie rules. Require range and a static trace whose burst includes the intended unit or at least one other eligible opponent for offense. AutoHeal requires the intended injured ally in the predicted splash. Maintain the ≤7000 bps triage test, lowest HP fraction, greatest missing HP, then declaration order, including self. No autonomous firing into a harmless wall or friendly screen. Use the same eligibility for attackableIds, chase stopping, navigation ring candidates and basic readouts. Evaluate a ring candidate from its hypothetical center, excluding the actor at its old position. For Mortar evaluate one shell per in-range candidate using §7, count actual projected opposing victims, discard zero. Honor a forced target as the only candidate, otherwise maximize count, then threat, then earliest declaration. Preserve E before Q. Pure traces never recurse into AI or observe().
- `directGroundHeight = 1000` is the constant center y for all horizontal direct rounds. With radius 125 the bottom is 875. A 900-high pilot is hittable, 800-high cover is cleared and 2600-high walls stop the shot. Use this height from launch through max range, independent of body.y. A self-heal or other zero-XZ aim instead travels straight down from 1000 to ground at the same XZ in one interval, with ordinary contacts and a single splash. No instant special heal.

### 6.2 Integer flight samples

Use BigInt intermediates, `roundDivBig` (nearest, half away from zero), `ceilSqrtBig` and safe conversion. No incremental rounding, epsilon, trig, floats or frame deltas in authoritative geometry. Write D = aim − start.xz and d² = D·D.

For direct nonzero D, set M = maxDistance = actor.radius + configured range. The target's radius already participates in collision. F = flightTicks = ceil(M / speedMmPerTick). At elapsed k = 0..F, s = min(M,k × speedMmPerTick). XZ = start.xz + round(D × s / √d²) componentwise. To round N/√q exactly use a = isqrt(floor(N²/q)), increment a if 4N² ≥ (2a+1)²q, then apply sign(N). A miss continues through the aim point. For zero D set M=0, F=1 and use the vertical rule. Clip an outgoing centerline to the arena in §6.3.

### 6.3 Shared swept solver

At b = L+k take A = old pos, B = sample(k), set prevPos = A. Test the **entire closed chord** P(u)=A+u(B−A), 0≤u≤1 against the post-movement board. If clear, set pos=B and update remainingTicks. Otherwise resolve only the earliest contact, round each absolute P coordinate to nearest mm (halves away from zero), burst at its XZ and remove. Event tick is b even at u=0. The exact fraction decides collision, never a rounded position or ID iteration alone.

1. **Obstacle.** For each intact box use closed slabs [minX−r,maxX+r], [−r,height+r], [minZ−r,maxZ+r]. r is projectile.radius. This defines square expanded corners. Intersect per-axis intervals with [0,1]. For zero delta require containment, otherwise sort the two rational crossing times. Candidate = largest lower bound if ≤ smallest upper. Include indestructible walls with maxHp=0.
2. **Unit.** Filter by §6.1. Intersect vertical slab [−r,body.height+r] with the horizontal cylinder interval. For V = A.xz − body.xz, W = B.xz − A.xz, a = W², h = V·W, c = V² − (body.radius+r)², require `a u² + 2h u + c ≤ 0`. If a=0 use all times when c≤0, else empty. For a>0 reject Δ=h²−ac<0, else take [(-h−√Δ)/a,(-h+√Δ)/a]. Intersect with [0,1] and y slab, keeping the first time. A descending shell may enter from the roof after entering XZ.
3. **Ground, edge, range.** First y≤0 of the center is ground. First exit from closed arena XZ uses the boundary crossing when B is outside (outward from an edge gives u=0). At k=F add range u=1 for horizontal direct. Ground ends arcs and vertical shots. Ties in exact u resolve obstacle → unit → ground → boundary → range, then canonical order within kind.
4. **Exact comparisons.** Represent endpoints as (p + q√d)/s with integer coefficients, d≥0, s>0, rationals q=0. Cross-multiply positive denominators. For sign of A+B√d+C√e first find sign of X=A+B√d. For one radical with opposite signs compare squared magnitudes A² and B²d, equal gives zero. If X and C√e oppose, compare X²−C²e = (A²+B²d−C²e)+2AB√d by the same one-radical rule, choosing the sign of the larger term or zero. Ignore zero terms. Round coordinates by comparing the resulting expression with half-integers by binary search between segment bounds. Never serialize radicals or BigInt.
5. **Terrain evidence.** Up to and including the winning fraction, intersect the unexpanded XZ center trace with intact boxes. A horizontal damaging direct round records each crossed low box in coveredBy if its bottom exceeds that height. One or many apply 7000 bps exactly once to all HP damage in that burst. Preserve crossings even if the cover is later destroyed. No BR reduction or terrain damage merely for crossing. Support has empty coveredBy. Arc records each high box crossed entirely above its height on the traversed portion, excluding the actual blocker (remove it if previously recorded). Use the actual chords for both lists. Never credit a box beyond impact.

## 7. Artillery height and the First Breach proof

Use an elevated muzzle and a single asymmetric parabola. A ground-origin symmetric 4000 mm arc would still be too low at the near edge of wall_south. This curve reaches exactly 4000 mm on an integer boundary and falls all the way to ground.

For each release take XZ from the shooter, aim from the locked point, A = arcHeight, v = speedMmPerTick, D = aim − start.xz, m = ceilSqrt(D²). Define the smallest positive multiple of seven that respects the nominal horizontal speed budget. This groups short, medium and long shots into 7t, 14t and 21t on this map. The quantization is intentional.

```text
F = flightTicks = 7 × max(1, ceilDiv(m, 7 × v))
maxDistance = m
k = 0..F
x(k) = start.x + roundDiv(D.x × k, F)
z(k) = start.z + roundDiv(D.z × k, F)
y(k) = A − roundDiv(A × (7k − 3F)², 16 × F²)
```

Set start.y = y(0) = 1750 for A=4000. Subtract the rounded term exactly as written. Apex k = 3F/7, landing sample (aim.x,0,aim.z). Even a zero-distance arc flies for 7t. Use chords between samples for **all** physics and preview. No analytical extrapolation at collision time. §6.3 tests y against ground, boxes and cylinders concurrently. On early contact explode immediately at the projected contact, using the full configured XZ radius at any height. Never continue to a second landing or explode on a clear overflight.

**Reproducible probe.** Hold Manami at `@firing_position` (8000,10200), aim at (17800,8000), keep terrain intact and other bodies clear of the path. In this paragraph triples are (x,y,z).

| Check | Exact result |
|---|---|
| m, F, apex | 10044, 14, k=6 at (12200,4000,9257) |
| Near wall edge | k=1 (8700,2437,10043) to k=2 (9400,3000,9886). x=9200 at u=5/7, y=19874/7, z=69516/7. Inside wall_south XZ, more than 239 mm above 2600. Height increases until well after exit. |
| Normal wall | Include wall_south in arcOverWalls. k=12 at (16400,1750,8314) is still clear of cover_north. |
| Stationary Mortar | k=13 (17100,937,8157) to k=14 (17800,0,8000). Cylinder entry at u=1−550/√(700²+157²), rounded contact (17263,718,8120), victim enemy_mortar. |
| Empty target | Remove Mortar. Ground contact at (17800,0,8000) on k=14. |
| Taller wall | Change only wall_south.height to 4000 or greater. Intercept at k=2 at (9200,2839,9931), exclude wall_south from cleared list, no hit on Mortar. |
| Barrage at S=0 | C=32, L=[36,48,60], unobstructed arrival=[50,62,74], channel end=60, R=80. Tall wall intercepts at [38,50,62]. |

## 8. Bursts, mitigation and deterministic application

1. Center a closed circle at rounded impact XZ with originRadius=0. Disk/box overlap uses §5.2. For direct and arc damage consider opponents and destructibles. For support consider only units allowed by §6.1. Use the same overlap test for every victim including the collider. No bonus hit, falloff, splitting, proximity cap, per-frame damage, healing of dead units or friendly fire.
2. **Occlusion.** From the burst center trace to each candidate unit center or closest clamped point on each candidate destructible box, ignoring the candidate box itself. Use intact terrain before this sweep. Direct and support splashes are blocked by high boxes and by any box reaching the direct bottom height. Arc blasts use ground LOS against high and low boxes. Bodies never shield an area effect. For a contacted box, block only if the open segment after the origin enters its strict XZ interior, so a wall face can splash back toward the shooter. If contact projects strictly inside that box (roof hit), ignore that box alone for occlusion. Other occluders use closed segment/box intersection. Exact slab checks, no offset nudge. A wall cannot shield itself from a valid terrain hit. The two 2600 mm walls have maxHp=0 and are always indestructible.
3. **One sweep.** Collect all eligible living units and destructibles first. Resolve units in canonical order, then obstacles in ASCII order, exactly once each. Recheck life before mutation. A shield destroyed here opens the lane for subsequent sweeps, including the next ID at this tick. Terrain takes min(currentHP, obstacleDamage) without modifiers. Emit obstacle_damage, then on reaching zero set destroyed, increment obstaclesDestroyed and emit obstacle_destroyed once. Ignore destroyed boxes in all future collision, path, LOS and evidence checks.
4. **Damage.** Reuse calculateDamage and applyDamageToTarget. For positive base B use `max(1,floor(B × cover × broken × vuln / 10000³))` with one BigInt division. Neutral factors are 10000. Use 7000 for an offensive direct graze, 15000 for pre-hit Broken, active vulnerability magnitude 15000. Clamp HP and BR to remaining capacity. Already Broken takes zero BR. A lethal hit kills immediately, otherwise reaching maxBreak cancels as in v3 and gives Broken for [b,b+100). The breaking hit itself gets no new multiplier. Credit actual HP, BR and existing ally threat/metrics to the source even after its death. Dead sources cannot become aggro targets.
5. **Support.** Heal by min(missing HP, configured amount) independently per living ally. Emit heal even when zero, with no threat from zero. Add ceil(actual/2) per recipient to every living enemy's threat toward the healer. Vulnerability applies or refreshes one vulnerable status per opponent with source, magnitude 15000 and untilTick=max(existing end,b+140). Retain startTick on refresh. Emit status_applied per recipient. Later IDs at b see it. Expiry at b prevents it from modifying any impact at b. No HP, BR, terrain or threat effect from application itself.

## 9. Prediction, timeline and DSL

### 9.1 One model for preview and live warnings

Implement pure sample, trace, overlap, delivery scheduling and resolution helpers in core. `CombatSimulation.preview()` currently lives in `simulation.ts`. Factor the new logic into `core/preview.ts` and `core/projectiles.ts` and export via `core/index.ts`. Use these helpers from targeting, effects, timeline, AI and simulation. Remove duplicate v3 path approximations from these paths. No DOM, camera or private engine queries from the view.

**Forecast contract.** Label predictions “Current positions”. Deep-clone the board at T. Validate the proposed cast with the same checks as issue. Simulate that action's scheduled movement, locks, launches, contacts, sweeps, expiry, deaths, terrain changes and statuses through its last effect. Freeze other body positions and headings, preserve their current action timestamps for interrupt analysis, exclude unrelated attacks, movements, future commands, AI and regeneration. For a live commitment project one action and its already released objects together from their current state, including hit lists. Project each standalone basic separately. Process overlapping pulses of the same action chronologically, with the real tie rules. Stop forecasting a dead target's future unit-bound releases. Never stop an already launched burst. The forecast is exact under these assumptions. Refresh each boundary and after any same-tick command or reset. Use a per-observation cache outside authoritative state. No recursive calls to observe/preview from traces.

Add these fields to PreviewResult and expose the same forecast rows on Observation as `deliveries: DeliveryForecast[]` for pending and live attacks. Arrays default empty, nullable values default null. Forecast IDs remain null until allocated in the real simulation.

```ts
type DeliveryForecast = Origin & {
  type: Delivery['type'], projectileId: number | null, zoneId: number | null,
  path3: Vec3[], impactTick: number, lastCheckTick: number,
  impactPos: Vec3, contact: Contact | null, contactId: string | null,
  footprint: Footprint, coveredBy: string[], arcOverWalls: string[],
  affectedIds: string[], obstacleIds: string[],
  positionClasses: Record<string, PositionClass>,
  damage: Record<string, number>, break: Record<string, number>,
  healing: Record<string, number>, vulnerableUntil: Record<string, number>
}
type PreviewAdditions = {
  deliveries: DeliveryForecast[], stopPos: Vec2 | null,
  positionClasses: Record<string, PositionClass>,
  interrupts: Record<string, PreviewInterrupt>
}
```

- One row per pending or flying round, one per pending or active zone. impactTick = first contact boundary or next active check, lastCheckTick = same for bursts or endTick−1 for zones. Include empty shapes. For dashes give one row per remaining segment with launchTick=C, pulseIndex=null and impactTick=lastCheckTick=step boundary. Aura has no rows. Use actual instance ID for live actions and null for a proposed cast. Sort by impactTick, phase order (§4), actual ID before future IDs within phase, then canonical actor, actionId and pulseIndex (null first). Omit a zone once its final check has run, even while its last visual interval remains. Forecast no future rows after terminal.
- path3 lists sample positions from launch (current pos if airborne) through the rounded contact inclusive. For lunge/dash use actual body path at y=0 with a sample per step, including stops. Stationary waves use just the origin at y=0. Non-round impactPos is zone origin or segment end at y=0, contact and contactId null. Footprint is the actual projected area, capsule for each dash step. Include only newly affected IDs per sweep/row and actual changes, keyed by raw ID. Record vulnerableUntil as absolute ticks, class only for Ren Q. Aggregate a zone's future new hits over its remaining checks.
- Retain PreviewResult.pulseTicks as absolute **release** ticks. Existing impacts[].effectTicks, status windows, lethalTick, breakTick and terrain destroyedTick use actual contact boundaries. Sum capped values into predictedDamage/Break/Healing by recipient. Include the canonical union of victim IDs, first predicted footprint (whole swept capsule for dash), primary class or null, class map per victim, actual lunge path in path, final stopPos and first release's terrain evidence. For lunge range report legal gap, keep base range visible in the footprint. Use trajectory=blocked for terrain interception, covered for an offensive graze, clear for other successful traces. An interception can be ok=true. Preserve invalid preview codes, partial fields, terrain where computable and v3 movement/queue diagnostics. Unit interception is identified by contactId.
- `threatenedBy` is the canonical unique list of opposing source IDs with a remaining projected harmful contact on this unit, including detached rounds and active zones. Exclude already hit IDs, spent pulses and occluded victims. Keep targeting edges for intentions and show actual contact separately. For lunge targeting edges and SkillObservation.range use the extended acquisition gap. In targeting.ts use the same trace for heal, cast and basic edge trajectory fields. Source death or recovery does not erase a flying threat.
- For each Kurumi E victim compare hit tick I against the victim's remaining releases and dash steps. A prevented release requires **L > I** and the same interruptible action. Already released objects remain dangerous even with impactTick > I. Populate preventedTicks with the corresponding projected impacts or sweep checks. Keep enemy channel end, first pending enemy impact, and separate released count in the UI derived from rows. Verdict for preventable work uses kill, then break, then interrupt. Otherwise use tooLate for a commitment with no preventable work and none for no commitment. Report actual interrupt events independently of prevented work. Use interrupts[targetId] for each and existing interrupt for the primary. Show partial prevention explicitly.

### 9.2 Absolute deadlines and autopause

Extend `computeActionTimeline(action,currentTick,tuning,deliveries)` with the observation rows, filtered by action.instanceId. Keep phase, recovery and indefinite calculations. Add `remainingLaunchTicks: number[]` for scheduled unreleased pulses and `inFlightCount: number` for live projectiles. remainingImpactTicks = sorted impactTick values > currentTick including duplicates, one next check per zone and all remaining dash checks. Count = array length, next = first or null. Keep a separate visible end for active zones. Recompute even during recovery. Group detached rows by actionId or basic delivery ID when there is no action. Never count a forecast and its live object twice.

For a new pulse `arrival = startedTick + castTicks + p + predictedFlightIntervals`. Use the earliest swept contact interval, zone travelTicks or dash schedule, never sum cast time again. For a flying object use currentTick + remaining traced intervals. Countdown = max(0,arrival−currentTick). Label future values as estimates, update when the board changes. Recovery remains its own deadline. A Bomb starting at T=100 with p=8, cast=64 and a clear 14t flight releases at T=172 and lands at T=186. At T=101 show 85t, 8.5 sim s, 8.5 real s at 1×. Recovery starts T=176.

Keep `browser-autopause.ts` dangerousCasts on a new still-active enemy skill_start for Hound Dash, Sentinel Cleave/Slam and Mortar Bomb/Triple only. Stamp n, pause at n+1. One edge per instance. No repeat on release, new pulse, flight, impact, resume or loading a mid-cast replay. Preserve all other rules, simultaneous cause ordering, terminal priority, DSL isolation and defaults. Show lock, launch deadline, first impact and whether an interrupt can still prevent it.

### 9.3 DSL and CLI

Preserve parser syntax, meters-to-mm conversion, aliases, selection, queue, triggers and rejection behavior. Enemy-unit Q/E remains enemy-unit input. No point synonym for a tracking skill. Ground point skills take x z or an anchor. A click on a body in point mode commits cursor coordinates. Self-heal uses `simone cast Q simone`. Direction for Cleave is enemy AI only. Representative independent inputs follow.

```text
preview ren cast Q sentinel
preview kurumi cast E hound
preview manami cast Q mortar
preview manami cast E 17.8 8
preview simone cast Q kurumi
preview simone cast E sentinel
ren cast E 6.5 6.1
kurumi channel Q
observe full
observe json
```

Update parser event allowlists, executor, formatter, session restore, `src/combat/cli/main.ts` and browser API together. `observe json` exposes complete arrays. Compact adds live counts. Full prints ID, source, mm position including y, contact forecast, remaining ticks, zone window and hit IDs. Preview text lists launch → arrival, blocker, grazing/clearance, shape, affected IDs, per-victim values and statuses. `threatened` uses §9.1. `los` remains a terrain-only query using the direct center trace between units at y=1000 with r=125, ignoring bodies, blocked taking precedence over covered. Existing `event hit` means actual damage contact. Step-event predicates inspect only the last step, with no preview events. Preserve verify, replay export, CLI serve and disabled-skills policy.

## 10. Targeting, rendering and HUD

### 10.1 What the player sees

Use the same preview rows for hover, keyboard targeting, paused inspection, selected action detail and confirmed telegraphs. Keep Q/E, aim cancel, click confirmation, Shift queue, enemy inspection, Flank button/F, target cycling and current camera controls. Use projected world XZ for input. Height never changes picking. A wrong faction or invalid range shows the existing rejection and keeps aim active. For an intercepted legal shot keep confirm enabled and show **Intercepted** with the contact name, landing outline and recipients, including “No eligible hits” if empty.

| Mode | Mandatory canvas cues | Mandatory detail |
|---|---|---|
| Direct | Range ring, thin lane to contact, contact cross, actual splash circle. Dotted continuation to intended target only when intercepted short. | Intended and actual target, wall or max range, crossed low cover, 70% HP modifier, HP and BR by victim. |
| Artillery | Ground track, elevated curve through projected samples, ground LOCK cross, shadow-to-shell stem and actual burst circle. If intercepted, ghost intended circle, end solid curve at blocker. | Apex, cleared wall names, impact height, blocker, flight ticks, arrival per shell, obstacle HP before/after and destruction T. |
| Lunge | Extended legal range, sampled path, stop disk, locked 90° sector, badges at affected bodies. Distinguish cast tracking and locked direction. | Gap, actual displacement, stop position, first and last checks, each Ren positional tier or each Kurumi prevention verdict. |
| Support | Distinct medical cross or split diamond, matching beam path to contact, ring and highlighted eligible bodies. | “Allies only” or “Enemies only”, intercept name, per-recipient applied heal and overheal or 150% taken and expiry T. |
| Dash, wave, aura | Preserve swept lane, facing, locked cone, slam disk and moving aura. Remove hit victims from danger readouts. | Remaining checks, stopped state, active dates or current taunt membership. |

In `aim-tooltip.ts` lead with verdict, target and first arrival. Then show cost/readiness, launch T, flight duration, total ETA from now, later arrivals, recovery end, terrain, predicted totals and status windows. Include victim names and classes in the accessible detail even when badges fit. Preserve absolute T versus duration t. Use timeline.ts formatting for sim and real seconds and current rate. Recompute real seconds when rate changes, including while paused. No early reward numbers at release.

In `combat-controller.ts` group action-monitor rows by commitment, include phase/time left, launch and arrival as separate fields, remaining count, independent **In flight** or **Active through T** state and next deadline. Keep all hostile skill deadlines visible in chronological order, tie by canonical actor then action ID. Keep the released group visible through recovery, interruption or death until the last delivery resolves. Group basics by source with count and soonest deadline. Never mark a flight interruptible. Use selected detail for the full list. Recent history prioritizes actual contacts and decisive effects over repetitive launches. Preserve causal event IDs in expanded history.

### 10.2 Smooth flight and final frames

- Keep `prevObs` from immediately before the **last** completed step in a frame. Interpolate only while running with adjacent observations of the same session. Set a = clamp(subTickAlpha,0,0.9999), displayTime = obs.tick−1+a. At a=0 use the previous position. Paused, explicit step, hidden, load, reset, discontinuity and terminal use exact obs, displayTime = obs.tick. Clear interpolation history on session changes. Hit tests, clocks, labels, simulation and command validation always use authoritative state.
- Join by numeric ID, never array index. For a surviving round interpolate prevPos → pos componentwise with a. Newborns appear at start when displayTime reaches launchTick, including if they impact in the next interval. For an ID present only in prevObs with projectile_impact at obs.tick, draw its last segment from event.from → event.to through the interpolation interval, then switch to the shockwave. Hold detonation and its associated floating numbers until displayTime reaches the impact tick. Read recent events across both observations so effects neither vanish on the last interval nor play twice. A frame that consumes several ticks renders the latest pair and any still-live shockwaves. No invented simulation samples.
- In `combat-view.ts` draw in CSS pixels before device scaling. Project ground G = worldToScreen(x,z). For arcs draw shell at (G.x, G.y−0.55 × y × camera.pxPerMm), shadow at G, 1 px stem and dashed elevated chord path. Use a 4 px shell, filled 3 px direct round and tracer along the last 400 mm of traveled line, 5 px cross for heal and outlined 5 px diamond for vulnerability. Use existing ally/hostile outlines, gold offensive cores, green heal and violet vulnerability, with distinct glyphs and dash patterns independent of color. Direct icons sit on G. Bound elevated paths to the playfield with clipping and an edge indicator for an offscreen tracked shell.
- Draw terrain, shadows and low-opacity shapes first, units and trails next, moving cores and impact rings next, solver labels last. Telegraph the full final shape with dashed outline. While traveling, expand its solid front linearly by clamp((displayTime−L)/travelTicks,0,1). At activation retain the full perimeter and fade fill with opacity `0.32 × clamp((endTick−displayTime)/activeTicks,0,1)`. Remove at endTick. Retain expiring shapes from prevObs for the last fraction. Burst shockwave lasts 3t, expands from 20% to 100% of splashRadius with normalized age f in [0,1), alpha = 0.65 × (1−f). Exactly one visual per delivery. Neither travel nor afterglow creates extra contacts.
- `layout-solver.ts` stays the sole label placer. Register new circles, cones and capsules as danger contours, projectile cores as disk exclusions and all new badges, impact labels and deadlines in shared occupancy. Reuse priority, N-first ring search, safe grid, painted bounds including strokes, 8 px margin, 4 px box gap, 3 px contour gap and stricter existing routine exclusions. Protect unit disks, intact obstacle rectangles, DOM panels, cursor, LOCK and FIFO badges. No unchecked fallback. Move unplaceable essential text into the collision-checked overflow panel or accessible DOM fallback with the complete verdict and numbers. Cull routine floats first. No essential ellipses.
- At 1440×900 and 1280×720, 100% zoom, preserve four cards, eight full skill names, cost and readiness, Flank, speed controls, legend, pause, autopause settings, banners, enemy deadlines and inspector. Zero monitorOverflow and recentOverflow on the certification frames. No panel, label or control overlaps, clipping, lost focus, obscured click targets or page scroll. Preserve test IDs, keyboard focus and accessible names. At 520×340 forced overflow keep all essential information reachable in the DOM fallback with internal scrolling. World effects may intentionally overlap their targets.

## 11. Verification and handoff

### 11.1 Core and integration gates

Extend the unit bundle currently built from `tests/combat-v3.test.ts` and the browser suite in `tests/tactical.spec.ts`. Keep unaffected regressions. Replace instant-hit, three-leg arc, blocked-cast and legacy-version expectations with explicit v4 tests. For each test use fixed fixtures with unrelated AI, autos, body movement and statuses isolated unless being tested. Helpers can construct these boards in tests. No gameplay switches for certification.

| ID | Fixture and required assertion |
|---|---|
| V4-01 | Validate all 22 table rows, protected content equality, strict schema errors and reset. Exercise invalid filter, unknown key, zero speed, fractional radius, sum of zone timings >5 and mixed versions. |
| V4-02 | Ren auto from (4000,8000) aimed at the first of two enemy disks r450 at (5200,7500) and (5200,8500), destructible box [4750,4900] × [7900,8100]. Both center rays clear the box. Release L does zero, L+1 each takes 10/3 and box loses 10, L+2..3 no repeats, L+4 absent. Move a fresh body in at L+3 and hit it once. Ally and screened disk untouched. |
| V4-03 | Sector edge, tip and box tangency, one mm misses, center outside but radius crossing, box crossing with no corner inside. Test all headings by quarter-turn rotation. Enter, exit and re-enter with same ID. Occlusion removed during a sweep changes only later sweeps. |
| V4-04 | At S=0 Ren (4000,8000) targets r450 enemy (8000,8000), facing +X. No movement through 12. Steps 13–16 to x=6400. Release 16, rear 165/32 at 17, last check 19, absent 20, recovery ends 36. Legal gap 3250, reject 3251. Repeat facing −X and +Z for 60/12 and 105/20. Put two differently facing bodies in one cone and check independent badges, metrics and values. |
| V4-05 | Target moves during cast then sidesteps after C. Lock exactly at C. Put a body in the lane or a wall corner grazing the caster disk on a center-clear line. Assert no tunneling, no repeated advance after obstruction, stop path equals preview and no through-wall cone. Test death before/after lock, cancellation before/after release and Break. |
| V4-06 | Kurumi E at S=0 checks first at 13. Enemy releases at 12 and 13 persist, release at 14 is prevented. Test two casting victims, lethal, breaking and already Broken outcomes. Hound E first checks at S+29. Cleave/Slam check at +62/+74, no repeated hits. Both dashes retain 20 checks including stopped ones. Taunt remains indefinite and idempotent. |
| V4-07 | Manami Q at (2000,6000) toward r450 enemy (9000,6000), S=0. L=36, hit x=8425 at T=39, 135/25 on primary and second enemy (9000,7000). No hit at 36. Low box [5000,5100] × [5500,6500] height 800 gives 94/25 on each, no damage to distant box. Two grazes still 94. At height 875 equality intercepts. High wall at same XZ stops x=4875 at T=38. No damage behind it. |
| V4-08 | Test crossing a 1 mm box between endpoints, tangent cylinder, starting inside, zero XZ delta, nearer higher-ID victim, exact unit/terrain tie, equal body tie, allied screen, missed target moving aside, boundary and range detonation. For a clear Manami Q miss along +X from x=2000 in open space end x=12450 at L+5. Exactly one burst. |
| V4-09 | Run every §7 numeric probe. Verify a descending chord with XZ already inside a tall cylinder enters through its roof, a rising exit misses, apex equality at 4000 intercepts and an overhead chord never triggers a lower body. Test F=7,14,21 at m=5600,5601,11201. Triple releases at S+[76,92,108] and empty 14t landings at S+[90,106,122]. |
| V4-10 | Barrage with untouched 105 HP cover inside each blast gives 105→70→35→0 once each. Use 35 HP shielding a victim to show pulse one destroys it and later bursts expose the victim. Confirm preview and live paths, damage, events, terrain order and destruction ticks match. |
| V4-11 | Simone Q releases at S+16 and S+28, autoHeal shares the 52t basic timer. Interpose an enemy, then two wounded allies in splash. Verify first ally interception and 85 each, capped by missing HP, or 12 each for autoHeal. Test full-HP interceptor, self-heal earliest L+1, wrong faction, low cover, high wall and no resurrection. E at S+20 ignores allies, hits two opponents, each 15000 for [impact,impact+140). No friendly status. |
| V4-12 | Same-tick vulnerability then Q versus reverse ID order gives 202 versus 135. Broken plus vulnerability gives 303 for Q, 371 for rear. Expiry at contact excludes a multiplier. Test earlier kill or terrain destruction alters later traces, source killed after launch, status expiry on regen boundary, mutual elimination defeat and frozen terminal objects. |
| V4-13 | Deep compare state, observation, all events, counters, commands and exported replay before and after repeated preview/observe. Test live forecast while airborne, source recovering/dead, active-zone late entry, already-hit suppression, predicted blocker moving, all skill deliveries versus static execution and simultaneous interrupt deadlines. |
| V4-14 | Save mid-flight and mid-zone, verify and continue in Node, CLI session and browser, compare canonical bytes with uninterrupted execution. Tamper pos, hitIds, counters, event order and embedded schema individually. Assert exact mismatch pointers and no partial load. Check the archived owner blob and both v3 gate and base verification. |

### 11.2 Browser gates

1. In Playwright exercise direct graze, friendly intercept, high wall, clear arc and tall-wall intercept, stopped and full lunges with different classes, support pass-through and shared splash. Compare canvas layout snapshots, tooltip lines, typed preview and live events. Inspect normal, hover, aimed, queued, paused and resumed views. Include a detached incoming shell after the caster has left channel.
2. Use controlled RAF at 0, ¼, ½ and ¾ of an interval. Assert centers and arc shadow/height within 1 CSS px of §10, continuous final segment, no duplicate burst, no teleport at alpha zero and no changes under pause/hidden. Verify a half-interval rate switch, five-step cap with carry, reset/load, no stale ghosts and no simulation mutation from rendering.
3. Confirm first Hound Dash warning on the base opening at skill_start T=20, paused T=21 when eligible. Repeat for each dangerous skill in controlled fixtures. No Bite edge. Check repeated instances, simultaneous causes, no launch/arrival pause, DSL triggers, zero-step advance, explicit stepping, mid-flight reload and terminal priority.
4. At both required viewports capture crowded melee, three shells, low cover, aim plus autopause banner, settings, LOCK and FIFO badges, vulnerability and healing. Assert every placed box and exclusion using painted bounds, DOM hit tests via elementFromPoint, keyboard navigation, no clipping, zero panel overflows and zero browser errors. Force a nonempty 520×340 overflow case and read its full semantic contents. Inspect screenshots as well as assertions.
5. For tactical A–D compare canonical Node replay bytes with browser re-execution via actual RAF at each of five rates and one mixed pause/rate run per route (24 comparisons). Feed commands at their recorded boundaries, including same-tick order. Resume after browser-only pauses without injecting gameplay commands. Include a mid-flight verified load. Report build commit, content and replay hashes and first mismatch if any.

### 11.3 First Breach DSL gates

**Measured v3 reference.** The CLI bundle matched a fresh build of the pinned source. Idle, rush, spam and disabled spam ended in defeat at T=621, 644, 752 and 588 respectively. Tactical A/B/C/D/M won at T=664, 716, 897, 1017 and 833 respectively, each with four survivors. All nine reported replayVerified=true. These ticks are comparison data only.

Start by running unchanged v3 A/B/C/D/M inputs on v4 and record the first failed assertion, rejection or changed decisive impact. Preserve the old files. Create `artifacts/combat-v4/` with revised tactical-a through tactical-d scripts. Adjust legal orders, positions and timing for the new mechanics. Use real commands and explicit assertions including final victory. Add the missing terminal advance and assertion to D. Keep M as a low-cover diagnostic. No branch by script, policy, actor ID or replay in physics.

| Run | Required evidence |
|---|---|
| idle, rush, spam, spam with --disable-skills | Four actual defeats. Timeout fails. Unmodified policy and decision cadence, spam interval 5 offset 0. Disabled run has zero allied skill starts and skill damage. |
| tactical-a | Victory. Hound dies first. Show Ren Q lunge from beyond old gap, actual rear hit, and Barrage clearing wall_south from @firing_position to hit Mortar. |
| tactical-b | Victory. Mortar dies first. Show deliberate angle change for a clear direct shot and a prevented enemy release or avoided marked area. |
| tactical-c | Victory. Stack Break and vulnerability at impact, record the amplified HP hit. |
| tactical-d | Victory. Destroy low cover, then send a clear direct round through its former footprint. |
| A–D combined | Demonstrate one melee auto zone hitting two opponents, one offensive direct burst damaging two opponents, one heal burst restoring positive HP to two allies and one vulnerability burst marking two enemies. Prove each with a shared delivery ID and distinct recipients. Include a melee swing damaging destructible terrain in the core fixtures. |

All four wins require ≥1 surviving ally by T=1800, no rejected commands or failed queued orders, no disabled skills, no hand-edited replay and full verification. Keep v3.1 quality checks on A and report B–D alongside it. Use the paced equivalent T≤1680 of the old T≤420 benchmark, ≥2 survivors, ≤36 accepted manual gameplay orders, ≤2 actual taunt starts, ≥2 rear Q hits, ≥1 enemy Break, ≥2 distinct enemy commitments interrupted before release or spatially avoided, ≥60% allied skill share of actual HP damage and ≥3 pilots contributing a meaningful skill. For avoidance require the ally initially projected in danger to receive a subsequent manual movement order, move clear or behind shielding and take zero hits from that action. Count each action once. No credit for death or Break cancellation. Meaningful skill effects are positive HP damage or healing, a successful interrupt, vulnerability that increases a later hit or ≥10 enemy-ticks of forced aggro. Show pursuit, basics, auto-heal and sustained taunt without repeated orders. Owner readability sign-off stays pending Shiny's playtest.

Run from the repo root with the revised scripts in place. Use the existing CLI policy names.

```bash
set -eu
npm run build
npm run test:unit
npm run test:e2e
out=artifacts/combat-v4
cli=dist/combat-cli.mjs
node "$cli" validate --json
for policy in idle rush spam
do
  node "$cli" baseline "$policy" --json --replay-out "$out/$policy.replay.json" > "$out/$policy.json"
done
node "$cli" baseline spam --disable-skills --json --replay-out "$out/no-skills.replay.json" > "$out/no-skills.json"
for route in tactical-a tactical-b tactical-c tactical-d
do
  node "$cli" baseline script --script "$out/$route.dsl" --json --replay-out "$out/$route.replay.json" > "$out/$route.json"
done
for run in idle rush spam no-skills tactical-a tactical-b tactical-c tactical-d
do
  node "$cli" verify "$out/$run.replay.json" --json
done
```

CLI success proves execution. Assert outcomes and shared-ID evidence separately in a v4 certification runner. Keep the old certification script and evidence intact. Publish the new scripts, reports, canonical replays, tick/event evidence, screenshots, layout snapshots, browser parity results and protected-content diff under the new artifact directory. If any gate fails, report the earliest divergence, revise tactics first, then propose only delivery-parameter changes with before/after evidence for Astra review. Repeat all gates after each change. Never mask failure by weakening a baseline, changing legacy combat values or dropping an assertion.
