# RobotRPGReborn — Tactical Combat v2 & Agent Text-DSL

**Design specification · Version 2.0.0 · Phase 1**

**Status:** Implementation contract  
**Simulation frequency:** 10 Hz  
**Randomness:** None  
**Primary game mode:** Real-time tactical combat with unrestricted tactical pause  
**Reference implementation:** Pure TypeScript shared by browser and headless CLI

---

# 1. Design direction

## 1.1 Combat thesis

Combat revolves around creating and exploiting short windows of vulnerability.

The player commands four complementary pilots against enemies whose positioning, intended attacks, resource availability, and vulnerabilities are completely observable.

The central tactical sequence is:

1. **Kurumi** establishes a frontline and controls enemy attention.
2. **Manami** applies ranged pressure and contributes Break.
3. **Ren** maneuvers into the enemy's rear arc.
4. **Simone** supplies resources, amplifies damage, or protects the squad from disruption.
5. The squad coordinates a Break and spends its strongest attacks during the resulting vulnerability.

Enemy attacks create competing priorities. The player must decide whether to interrupt an attack, evade it, absorb it defensively, rescue a pilot, or commit to an offensive opportunity.

A successful battle should reward reasoning about the next several seconds.

## 1.2 Role commitments

| Pilot | Primary responsibility | Secondary responsibility | Deliberate limitation |
|---|---|---|---|
| Ren | Melee execution and rear attacks | Rapid repositioning | No ranged attacks or self-healing |
| Kurumi | Threat control and frontline survival | Melee Break application | Low personal damage and limited mobility |
| Manami | Ranged damage | Ranged Break and area pressure | Fragile, vulnerable during committed attacks |
| Simone | Healing and resource redistribution | Break recovery and damage amplification | Very low personal damage |

Each pilot has one automatic weapon and exactly three manually activated skills.

## 1.3 Fundamental design decisions

- Use a discrete square battlefield.
- Resolve combat at deterministic 100 ms intervals.
- Use integer resources and integer coordinates.
- Allow simultaneous player orders.
- Allow unrestricted pausing without simulation advancement.
- Make enemy attacks visibly committed and interruptible.
- Make all damage deterministic.
- Give every living combatant Health, Energy, and Break.
- Give the player complete information.
- Make all encounter content and numerical balancing externally configurable.

The grid is a deliberate tabletop design choice. It makes movement costs, chokepoints, flanking positions, collision arbitration, cover, and agent instructions exactly reproducible.

Rendering may interpolate positions continuously without affecting combat.

---

# 2. Implementation architecture

## 2.1 Module boundaries

```text
src/game/
  types.ts
  combatConfig.ts
  combatGeometry.ts
  combatPathfinding.ts
  combatAI.ts
  combatOrders.ts
  combatEffects.ts
  tacticalSim.ts
  combatObservation.ts
  combatReplay.ts
  combatDSL.ts
  levelData.ts
  gameController.ts

tools/
  combat-cli.ts
  combat-baselines.ts
  validate-combat-config.ts

content/combat/
  tuning.json
  scenario.json
```

Responsibilities:

| Module | Responsibility |
|---|---|
| `types.ts` | Serializable interfaces and discriminated unions |
| `combatConfig.ts` | Validation, default expansion, normalization |
| `combatGeometry.ts` | Range, facing, LOS, cover, area footprints |
| `combatPathfinding.ts` | Deterministic BFS and movement proposals |
| `combatAI.ts` | Threat evaluation and enemy decisions |
| `combatOrders.ts` | Player orders, queues, tactical intent compilation |
| `combatEffects.ts` | Damage, Break, healing, resources, statuses |
| `tacticalSim.ts` | Authoritative state and ordered tick execution |
| `combatObservation.ts` | JSON observations and compact text |
| `combatReplay.ts` | Canonical serialization, recording, verification |
| `combatDSL.ts` | Parsing and executing text commands |
| `levelData.ts` | Browser-facing scenario loading |
| `gameController.ts` | Input, clock accumulation, rendering integration |
| `combat-cli.ts` | Node process and filesystem adapter |

Everything under `src/game/` listed above except `gameController.ts` and the file-loading adapter must operate without:

- Three.js imports.
- DOM or browser globals.
- Node-specific imports.
- Real-time clock access.
- Filesystem access.
- `Math.random()`.
- Mutable module-level simulation state.

## 2.2 Authoritative API

```ts
type Phase = "paused" | "live" | "victory" | "defeat";

interface TacticalSim {
  reset(): void;

  getSnapshot(): Snapshot;
  observe(): Observation;

  submit(command: ControlCommand): CommandResult;

  setPaused(paused: boolean): void;
  stepTick(): TickResult;

  advance(
    ticks: number,
    stop?: StopCondition[]
  ): AdvanceResult;

  exportReplay(): Replay;
}
```

Construction:

```ts
const sim = new TacticalSimulation(
  normalizedTuning,
  normalizedScenario
);
```

Construction produces a paused simulation at tick `0`.

`getSnapshot()` and `observe()` return detached serializable values. Mutating either result must have no effect on the simulation.

---

# 3. Time and determinism

## 3.1 Units

| Quantity | Representation |
|---|---|
| Time | Nonnegative integer ticks |
| Tick duration | 100 ms |
| Coordinates | Integer cells |
| Health | Integer HP |
| Energy | Integer EN |
| Break | Integer BR |
| Percentage | Integer percent |
| Facing | One of eight named directions |
| Distance comparison | Integer squared Euclidean distance |
| Navigation cost | Number of cardinal cell transitions |

Conversions:

```ts
seconds = ticks / 10
ticks = seconds * 10
```

A duration expressed in seconds must convert exactly to an integer number of ticks.

## 3.2 Tick convention

State at tick `t` represents the boundary immediately before executing tick `t`.

Executing tick `t` produces state at tick `t + 1`.

Examples:

- A skill started during tick `10` with windup `4` resolves during tick `14`.
- A resource pulse at boundary `20` is included in the observation at tick `20`.
- A status with `until = 30` is inactive at boundary `30`.

All timer fields use absolute tick indices.

## 3.3 Stable ordering

All identifiers must match:

```regex
^[a-z][a-z0-9_]{0,47}$
```

Compare identifiers by ascending ASCII code-unit order.

Never use locale-dependent sorting.

Canonical allied order for tactical resolution:

```text
ally_kurumi
ally_manami
ally_ren
ally_simone
```

Canonical enemy order is ascending ID.

Canonical all-unit order is allied order followed by enemy order.

Use this ordering whenever a later rule does not specify a different ordering.

## 3.4 Arithmetic

- Use integers throughout authoritative simulation.
- Use `Math.floor` only where specified.
- Never use floating-point trigonometry for tactical geometry.
- Perform multiplicative damage calculations using exact integer arithmetic.
- Use `BigInt` for intermediate damage products if required.
- Convert final values back to safe integer numbers before storing state.
- All JSON values must be representable without precision loss.

There is no RNG, seed, hit chance, critical-hit chance, random targeting, or random damage spread.

## 3.5 Browser clock

The browser accumulates elapsed real time.

```ts
accumulatorMs += elapsedMs;

while (accumulatorMs >= 100 && phase === "live") {
  sim.stepTick();
  accumulatorMs -= 100;
}
```

Maximum browser processing per rendered frame is 20 simulation ticks. Preserve any unprocessed accumulator time.

On entering tactical pause, clear the accumulator.

Resuming begins with accumulator `0`.

The simulation itself never receives a variable delta time.

---

# 4. Battlefield and geometry

## 4.1 Arena

Default arena:

```json
{
  "minX": -17,
  "maxX": 17,
  "minZ": -13,
  "maxZ": 13
}
```

This produces 35 × 27 playable cells.

The center of cell `(x,z)` is the world coordinate `(x,z)`.

The outer physical edges are:

```text
[minX - 0.5, maxX + 0.5]
[minZ - 0.5, maxZ + 0.5]
```

A cell is inside the arena iff:

```ts
minX <= x && x <= maxX &&
minZ <= z && z <= maxZ
```

Every unit occupies exactly one cell.

No two living units may occupy the same cell.

Dead units occupy no cells.

## 4.2 Direction convention

| Direction | `dx` | `dz` |
|---|---:|---:|
| N | 0 | 1 |
| NE | 1 | 1 |
| E | 1 | 0 |
| SE | 1 | -1 |
| S | 0 | -1 |
| SW | -1 | -1 |
| W | -1 | 0 |
| NW | -1 | 1 |

Facing is independent of pathfinding.

Cardinal movement expansion order is always:

```text
N, E, S, W
```

## 4.3 Facing a position

Given displacement `(dx,dz)`:

```ts
ax = Math.abs(dx);
az = Math.abs(dz);
```

If both are zero, retain existing facing.

Otherwise:

1. If `ax > 0` and `ax * ax >= 2 * ax * az + az * az`, use horizontal facing determined by `dx`.
2. Else if `az > 0` and `az * az >= 2 * ax * az + ax * ax`, use vertical facing determined by `dz`.
3. Otherwise use the diagonal determined by the signs of both components.

This implements nearest-eight-direction facing without trigonometric calculations.

## 4.4 Distance

```ts
dx = b.x - a.x;
dz = b.z - a.z;

distanceSquared = dx * dx + dz * dz;
manhattan = Math.abs(dx) + Math.abs(dz);
chebyshev = Math.max(Math.abs(dx), Math.abs(dz));
```

Range checks:

```ts
inRange = distanceSquared <= range * range;
```

Range boundaries are inclusive.

## 4.5 Melee reach

A melee attack with reach `r` is legal iff:

```ts
1 <= chebyshev && chebyshev <= r
```

Additionally, the center-to-center segment must intersect no intact obstacle, including low cover.

Default melee reach is `1`.

Diagonal melee is allowed across an unobstructed corner.

Diagonal melee through a corner touched by an obstacle is forbidden.

## 4.6 Facing arcs

For defender facing vector `f`, define:

```ts
d = attacker.position - defender.position;

forward = f.x * d.x + f.z * d.z;
right   = f.z * d.x - f.x * d.z;
```

Classify the attacker relative to the defender:

```ts
if (forward < 0 && Math.abs(right) <= -forward)
  arc = "rear";
else if (forward > 0 && Math.abs(right) <= forward)
  arc = "front";
else
  arc = "side";
```

When both positions coincide, return `"front"`.

Rear-side classification:

```ts
rearLeft  = arc === "rear" && right < 0;
rearRight = arc === "rear" && right > 0;
rearCenter = arc === "rear" && right === 0;
```

For a north-facing defender:

```text
          N
     F    F    F

     S    D    S

     R    R    R
```

`F`, `S`, and `R` mean front, side, and rear.

Flanking uses the defender's facing at impact.

## 4.7 Obstacles

An obstacle is an inclusive integer-cell rectangle:

```ts
interface ObstacleConfig {
  id: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  kind: "low" | "high";
  maxHp: number | null;
}
```

`maxHp: null` means indestructible.

| Property | Low | High |
|---|---|---|
| Blocks walking | Yes | Yes |
| Blocks melee | Yes | Yes |
| Blocks direct LOS | No | Yes |
| Grants ranged cover | Yes | No |
| Blocks vault | No | Yes |
| Blocks blast propagation | No | Yes |

A destroyed obstacle immediately loses every gameplay effect.

## 4.8 Exact segment intersection

A cell `(x,z)` occupies the closed rectangle:

```text
[x - 0.5, x + 0.5] × [z - 0.5, z + 0.5]
```

To eliminate floating-point ambiguity, double all coordinates before intersection tests.

For obstacle `o`, the doubled rectangle is:

```ts
[
  2 * o.minX - 1,
  2 * o.maxX + 1,
  2 * o.minZ - 1,
  2 * o.maxZ + 1
]
```

A segment intersects a rectangle iff at least one is true:

1. Either endpoint lies inside or on the rectangle.
2. The closed segment intersects any of the four closed rectangle edges.

Implement segment intersection using integer orientation cross-products and inclusive collinear bounding-box checks.

Touching a corner counts as intersection.

## 4.9 Line of sight

```ts
hasLOS(a, b) =
  no intact high obstacle intersects segment(a, b)
```

Living and dead units do not block LOS.

Low obstacles do not block direct ranged LOS.

Direct-target healing, buffs, and debuffs require LOS unless explicitly identified as self-centered effects.

## 4.10 Directional cover

A direct ranged impact receives cover reduction iff there exists an intact low obstacle satisfying both:

1. Its rectangle intersects the segment from attacker to defender.
2. At least one of its occupied cells has Chebyshev distance `1` from the defender.

Cover is evaluated at impact.

Multiple qualifying obstacles never stack.

Default damage multiplier:

```text
60%
```

Cover does not reduce:

- Break application.
- Melee damage.
- Blast damage.
- Healing.
- Status application.

## 4.11 Area effects

For center `c` and radius `r`:

```ts
inside = distanceSquared(c, position) <= r * r;
```

A unit inside the area is affected only if `hasLOS(c, unit.position)`.

This propagation check applies to offensive blasts and friendly area skills.

A lobbed skill bypasses launch LOS but still obeys area propagation.

Ground-targeted skills require a center inside the arena that is not occupied by an intact obstacle. Unit occupancy is allowed.

---

# 5. Movement and navigation

## 5.1 Movement model

Movement is discrete and cardinal.

Each unit has a `stride` value, the number of ticks between successful cell transitions.

A unit can move during tick `t` iff:

```ts
alive &&
!broken &&
cast === null &&
t >= actionReadyAt &&
t >= moveReadyAt
```

After moving:

```ts
moveReadyAt = t + stride;
```

The first movement is available immediately at tick `0`.

Movement does not consume Energy.

Walking does not trigger attacks of opportunity.

A movement and an auto-attack may occur during the same tick.

A unit starting a manual skill cannot walk during that tick.

## 5.2 Walkable cells

A cell is statically walkable iff:

- It lies inside the arena.
- It contains no intact obstacle.

A cell is dynamically walkable for actor `u` iff:

- It is statically walkable.
- No other living unit occupies it at the beginning of the movement proposal phase.

The actor's own current cell is always a valid pathfinding start.

## 5.3 Pathfinding

Use breadth-first search with unit edge costs.

Algorithm:

1. Insert the actor's current cell.
2. Dequeue a cell.
3. Test the goal predicate.
4. If satisfied, return the reconstructed path.
5. Expand neighbors in `N,E,S,W` order.
6. Skip visited or dynamically unwalkable cells.
7. Continue until a goal is found or the queue is empty.

Mark cells visited when enqueued.

A returned path includes the start and destination.

If no path exists, return `null`.

Recompute paths on every eligible movement tick. Paths are derived information and never authoritative commitments.

## 5.4 Movement arbitration

All eligible walkers propose at most one transition using the same starting occupancy.

A unit may not propose moving into a currently occupied cell, even if that occupant is also planning to move.

For competing proposals to the same empty cell:

1. Higher `blockedTicks` wins.
2. Allied actor wins over enemy actor.
3. Ascending actor ID wins.

Apply winners simultaneously.

A successful mover:

```ts
position = destination;
facing = directionOfMovement;
moveReadyAt = t + stride;
blockedTicks = 0;
```

A unit with an active movement request that cannot find a path or loses arbitration increments:

```ts
blockedTicks = Math.min(1000000, blockedTicks + 1);
```

Only increment on movement-eligible ticks.

Clear `blockedTicks` when:

- An order is replaced.
- A movement goal completes.
- A movement succeeds.
- The unit has no movement intent.

There are no swaps, pushing, overlap resolution, or forced displacement from normal movement.

## 5.5 Vault movement

Ren's Vault is a special movement skill.

Requirements:

- Destination is statically walkable.
- Destination is currently unoccupied.
- Squared distance is within the configured range.
- Origin and destination differ.
- No high obstacle intersects the travel segment.

Vault may cross:

- Living units.
- Low obstacles.
- Empty intervening cells.

Vault resolves in skill-impact priority order and is unaffected by walking arbitration.

Revalidate its destination at impact.

After a successful Vault:

```ts
position = destination;
facing = facingFromMovementVector;
moveReadyAt = Math.max(moveReadyAt, t + stride);
blockedTicks = 0;
```

A failed Vault consumes its normal cost and cooldown.

---

# 6. Health, Energy, and Break

These rules apply equally to allies and enemies.

## 6.1 Health

```ts
0 <= hp && hp <= maxHp
```

Damage:

```ts
actualDamage = Math.min(hp, calculatedDamage);
hp -= actualDamage;
```

Healing:

```ts
actualHeal = Math.min(maxHp - hp, requestedHeal);
hp += actualHeal;
```

At `hp === 0`, immediately execute death processing.

There are no revives, passive Health regeneration, overhealing, armor points, or temporary HP in this version.

## 6.2 Energy

```ts
0 <= energy && energy <= maxEnergy
```

Skills require:

```ts
energy >= skill.cost
```

Pay the full cost at cast start.

```ts
energy -= skill.cost;
```

Every `10` ticks by default, each living unit receives its configured `energyRegen`.

```ts
energy = Math.min(maxEnergy, energy + energyRegen);
```

Energy regeneration continues while:

- Broken.
- Casting.
- Recovering.
- Moving.
- Taunted.

Automatic attacks neither consume nor restore Energy.

Interrupted and failed skills provide no Energy refund.

## 6.3 Break accumulation

Normal state:

```ts
0 <= breakValue && breakValue < maxBreak
```

When receiving positive Break while unbroken:

```ts
acceptedBreak = Math.min(
  incomingBreak,
  maxBreak - breakValue
);

breakValue += acceptedBreak;
lastBreakAt = t;
```

At:

```ts
breakValue === maxBreak
```

immediately enter Broken state.

Excess Break is discarded.

Break is applied after HP damage from the same packet, provided the target survives.

## 6.4 Broken state

On entering Broken during tick `t`:

```ts
breakValue = maxBreak;
brokenUntil = t + 1 + breakDuration;
```

Immediately:

- Interrupt the active skill, if any.
- Cancel any unresolved automatic attack committed for this tick.
- Prevent movement.
- Prevent skill activation.
- Prevent automatic attacks.
- Freeze facing.
- Preserve queued tactical orders.
- Preserve existing cooldowns and recovery timers.

A unit entering Broken during tick `10` with duration `20` remains Broken through tick `30` and recovers at boundary `31`.

This guarantees 20 complete subsequent ticks of incapacitation.

Broken effects:

| Effect | Rule |
|---|---|
| Incoming HP damage | ×150% |
| Frontal armor | Disabled |
| Incoming Break | Ignored |
| Movement | Disabled |
| Casts | Interrupted and disabled |
| Auto-attacks | Disabled |
| Facing changes | Disabled |
| Energy regeneration | Continues |
| Other statuses | Continue normally |

The hit that causes Break does not receive the Broken damage multiplier.

Subsequent impacts during the same tick do receive it.

## 6.5 Break recovery

At the boundary where:

```ts
newTick >= brokenUntil
```

set:

```ts
brokenUntil = 0;
breakValue = 0;
lastBreakAt = null;
```

There is no post-Break immunity.

Simone's Relay may perform this recovery immediately.

## 6.6 Break decay

Default:

```text
Quiet period = 20 ticks
Decay = 2 BR per tick
```

At boundary `b`, for each living unbroken unit:

```ts
if (
  breakValue > 0 &&
  lastBreakAt !== null &&
  b - lastBreakAt >= breakQuietTicks
) {
  breakValue = Math.max(0, breakValue - breakDecay);
}
```

When Break reaches zero, set `lastBreakAt = null`.

Example:

- Receive 42 BR during tick `5`.
- Boundary `24` still has 42 BR.
- Boundary `25` has 40 BR.
- Boundary `26` has 38 BR.

The decay mechanic rewards concentrated Break application.

---

# 7. Attacks, damage, and statuses

## 7.1 Attack types

```ts
type AttackKind =
  | "melee"
  | "direct"
  | "blast";
```

| Kind | Launch requirement | Impact requirement | Cover |
|---|---|---|---|
| Melee | Melee reach | Melee reach | No |
| Direct | Range and LOS | Range and LOS | Yes |
| Blast | Ground or self targeting | Area propagation | No |

A direct attack tracks its target's identity during windup. Range and LOS must still be valid at impact.

A ground attack retains its exact committed center. It never follows the original target.

## 7.2 Damage formula

For each damaging packet:

```ts
base =
  skillOrAuto.hpDamage +
  applicableRearBonus;
```

Determine modifiers:

```ts
armorPct =
  targetIsUnbroken &&
  arc === "front" &&
  attackKind !== "blast"
    ? target.frontDamagePct
    : 100;

coverPct =
  attackKind === "direct" &&
  targetHasCover &&
  !ignoresCover
    ? tuning.global.coverDamagePct
    : 100;

bracePct =
  targetHasBrace
    ? tuning.global.braceDamagePct
    : 100;

exposePct =
  targetHasExpose
    ? tuning.global.exposeDamagePct
    : 100;

brokenPct =
  targetIsBroken
    ? tuning.global.brokenDamagePct
    : 100;
```

Final damage:

```ts
if (base === 0) return 0;

damage = Math.max(
  1,
  floor(
    base *
    armorPct *
    coverPct *
    bracePct *
    exposePct *
    brokenPct /
    10000000000
  )
);
```

All five modifiers multiply before floor division.

Use exact integer arithmetic.

Default modifiers:

| Modifier | Percentage |
|---|---:|
| Directional cover | 60 |
| Brace | 55 |
| Exposed | 125 |
| Broken | 150 |

Rear attacks have no universal damage multiplier. Ren's skills explicitly receive rear bonuses.

Armor and cover do not reduce Break.

## 7.3 Automatic attacks

Automatic weapons fire when all conditions hold:

```ts
alive &&
!broken &&
cast === null &&
t >= actionReadyAt &&
t >= autoReadyAt &&
autoMode !== "off" &&
legalTargetExists
```

Automatic attacks have:

- Zero windup.
- No Energy cost.
- No manual-skill recovery.
- No movement restriction.
- Independent cooldowns.

Upon commitment:

```ts
autoReadyAt = t + auto.period;
```

An automatic attack committed this tick may subsequently be cancelled by death or Break before impact.

Its timer remains spent.

### Allied automatic targeting

`autoMode` is one of:

```ts
"free" | "off" | "focus"
```

Selection:

1. If `"off"`, do nothing.
2. If `"focus"`, select only `focusId` when legal. Otherwise do nothing.
3. If `"free"` and the active order has a legal hostile target, use that target.
4. Otherwise choose the legal enemy with smallest squared distance.
5. Resolve equal distance by lowest current HP.
6. Resolve remaining ties by ascending ID.

### Enemy automatic targeting

Enemies automatically attack only their currently selected aggro target.

They do not shoot a different available enemy merely because their selected target is temporarily out of range.

## 7.4 Status model

```ts
interface Status {
  kind: "brace" | "expose" | "taunt";
  sourceId: string;
  until: number;
}
```

Broken is represented separately by `brokenUntil`.

A status applied during tick `t` with duration `D` has:

```ts
until = t + D;
```

It becomes effective immediately upon application.

At boundary `until`, it expires.

### Brace

- Reduces incoming HP damage to 55%.
- Does not reduce Break.
- Does not stack.
- Reapplication retains the greater expiration tick.
- On equal expiration, retain the lexicographically smaller source ID.

### Expose

- Increases incoming HP damage to 125%.
- Does not affect Break.
- Does not stack.
- Refresh semantics match Brace.

### Taunt

- Valid only on enemies.
- Forces the configured source as the enemy's aggro target.
- Does not redirect an already committed attack.
- Reapplication replaces source and expiration.
- Removed immediately when its source dies.
- Can exist while the target is Broken.

Brace and Expose persist after the source dies.

## 7.5 Death processing

Immediately on lethal damage:

```ts
hp = 0;
alive = false;
cast = null;
queue = [];
statuses = [];
breakValue = 0;
brokenUntil = 0;
lastBreakAt = null;
blockedTicks = 0;
```

Additionally:

- Remove occupancy.
- Cancel unresolved auto-attacks.
- Emit `death`.
- Remove taunts sourced by the dead unit.
- Remove the dead ally from enemy threat tables.
- Invalidate AI selections referencing the dead unit.
- Preserve numerical cooldowns, Energy, facing, and final position for inspection.

Dead units never regenerate or act.

If a dying unit was casting, emit an interruption before its death event.

---

# 8. Threat and enemy attention

## 8.1 Threat tables

Each living enemy maintains:

```ts
threat: Record<AllyId, number>
```

Initialize every living ally at `0`.

Threat is personal to each enemy.

## 8.2 Threat generation

For an allied attack against an enemy:

```ts
delta =
  actualHpDamage * threatPerDamage +
  acceptedBreak * threatPerBreak;
```

Defaults:

```text
threatPerDamage = 1
threatPerBreak  = 2
```

For effective allied healing:

```ts
delta = floor(actualHeal * healThreatPct / 100);
```

Default:

```text
healThreatPct = 50
```

Every living enemy receives this healing threat toward the healer.

Energy transfers, status application, movement, and overhealing generate no general threat.

Kurumi's Challenge has an explicit flat threat addition.

Clamp every entry to:

```ts
[0, 1000000]
```

## 8.3 Threat decay

At each resource pulse boundary:

```ts
threat[ally] = Math.max(
  0,
  threat[ally] - threatDecay
);
```

Default:

```text
threatDecay = 4
```

## 8.4 Aggro selection

If an enemy has a valid active Taunt, select its living source.

Otherwise score every living ally:

```ts
score =
  threat[ally] -
  manhattan(enemy, ally) * distanceThreatPenalty;
```

Default:

```text
distanceThreatPenalty = 6
```

Choose by:

1. Highest score.
2. Smallest squared distance.
3. Lowest current HP.
4. Ascending ally ID.

LOS is irrelevant to threat score.

An enemy can pursue a target behind cover.

## 8.5 Facing commitment

At the beginning of an enemy's eligible decision tick, face its selected aggro target.

During a committed cast or recovery, facing remains locked.

Walking enemies face their aggro target again after successful walking.

A newly applied Taunt sets the selected target immediately. An enemy that is neither Broken, casting, nor recovering also immediately turns toward the taunter.

Committed casts and committed automatic attacks retain their original targets.

This allows Kurumi to establish a reliable direction for Ren's flanking attacks while preserving the tactical significance of existing enemy telegraphs.

---

# 9. Skill execution and telegraphs

## 9.1 Skill lifecycle

Every skill follows:

```text
Requested
→ Eligible
→ Cost paid
→ Committed
→ Windup
→ Impact or interruption
→ Recovery
→ Ready
```

## 9.2 Start requirements

A skill may begin if:

```ts
actor.alive &&
!actor.broken &&
actor.cast === null &&
t >= actor.actionReadyAt &&
t >= actor.cooldowns[skillId] &&
actor.energy >= skill.cost &&
validTarget &&
legalLaunchGeometry
```

At cast start:

```ts
actor.energy -= skill.cost;
actor.cooldowns[skillId] = t + skill.cooldown;

actor.cast = {
  skillId,
  startAt: t,
  resolveAt: t + skill.windup,
  targetId,
  center,
  origin: actor.position,
  facing: actor.facing
};
```

Face the selected target or ground center before recording cast facing.

Self-centered skills retain current facing.

Set:

```ts
actionReadyAt = resolveAt + skill.recovery;
```

The cast becomes publicly observable immediately.

## 9.3 Windup

A windup of `0` resolves during the same tick.

A windup of `4` allows four tick intervals between commitment and impact.

The caster:

- Cannot walk.
- Cannot start another skill.
- Cannot auto-attack.
- Cannot change facing.
- Can be damaged.
- Can be Broken.
- Can be explicitly cancelled through a player command.

## 9.4 Resolution

When `resolveAt === t`:

1. Confirm the actor is alive and unbroken.
2. Confirm the cast still exists.
3. Revalidate required impact geometry.
4. Apply the result or emit `fizzle`.
5. Clear the cast.
6. Preserve the recovery timer.

If a direct target dies before impact, the cast fizzles.

If a ground attack's original target dies, the attack still resolves at its committed center.

If a ground center becomes obstructed before impact, the cast fizzles.

## 9.5 Interruption

Break, death, and explicit cancellation interrupt casts.

Interruption:

```ts
cast = null;
```

Retain:

- Energy spent.
- Skill cooldown.
- Original `actionReadyAt`.

No impact occurs.

## 9.6 Telegraph information

Every active cast exposes:

```ts
interface Telegraph {
  actorId: string;
  skillId: string;
  startAt: number;
  resolveAt: number;
  remainingTicks: number;
  targetId: string | null;
  origin: Cell;
  center: Cell | null;
  tracking: "unit" | "ground" | "self";
  footprint: Cell[];
  hpDamage: number;
  breakDamage: number;
  interruptible: true;
}
```

For tracking attacks, the footprint is the target's current occupied cell if alive.

For area attacks, the footprint contains all currently applicable cells within the configured radius and propagation rules.

Sort footprint cells by ascending `z`, then ascending `x`.

Footprints are predictions using current terrain and current positions.

---

# 10. Canonical tick-resolution order

This section overrides any implementation-order assumption elsewhere.

For current boundary `t`, execute exactly these phases.

## Phase 1 — Prepare

1. Reject advancement if terminal.
2. Clear tick-local events.
3. Clear temporary auto-attack commitments.
4. Retain all authoritative timers and active statuses.

Boundary expirations have already occurred.

## Phase 2 — Validate orders and choose aggro

In canonical unit order:

1. Remove active orders whose required target is dead.
2. Remove already-completed movement goals.
3. Process the first remaining allied queue entry.
4. Recompute each enemy's selected aggro target.

Order removal continues until the head requires execution, waiting, or no orders remain.

At most one executable order per allied unit is processed during a tick.

## Phase 3 — Choose actions and commit skills

First process allies in canonical allied order, then enemies by ID.

For each eligible actor:

1. Evaluate immediate manual or AI skill choice.
2. If a skill begins, commit its cost, cooldown, facing, and cast.
3. Otherwise generate a movement intent, wait action, facing action, or idle action.

No skill impacts occur during this phase, including zero-windup abilities.

## Phase 4 — Walking movement

1. Snapshot living-unit occupancy.
2. Generate pathfinding proposals.
3. Arbitrate contested cells.
4. Apply winning moves simultaneously.
5. Update movement timers and facing.
6. Complete movement orders that reached their goal.

Enemy facing is updated toward the selected aggro target after walking.

## Phase 5 — Commit automatic attacks

In canonical unit order:

1. Find legal automatic attacks.
2. Record selected target.
3. Face that target.
4. Spend the automatic attack timer.

Actors executing a `face` order this tick suppress their auto-attack.

An actor beginning a skill this tick cannot commit an automatic attack.

## Phase 6 — Resolve skill impacts

Collect active casts with `resolveAt === t`.

Resolve in the following exact priority order:

| Priority | Skill |
|---:|---|
| 10 | `ren_vault` |
| 20 | `kurumi_challenge` |
| 30 | `kurumi_bulwark` |
| 40 | `simone_mend` |
| 50 | `simone_relay` |
| 60 | `simone_expose` |
| 70 | `manami_spike` |
| 80 | `kurumi_ram` |
| 90 | `manami_salvo` |
| 100 | `manami_lance` |
| 110 | `ren_cut` |
| 120 | `ren_sever` |
| 200 | `sentinel_hammer` |
| 210 | `sentinel_quake` |
| 220 | `mortar_shell` |
| 230 | `hound_rend` |

Resolve identical priorities by ascending caster ID.

Recheck cast existence before each resolution.

This ordering explicitly permits allied Break skills to interrupt an enemy attack on its scheduled impact tick.

For each area skill:

1. Compute the complete recipient list from terrain at the beginning of that skill's impact.
2. Apply unit effects in canonical unit order.
3. Apply obstacle damage in ascending obstacle ID order.

## Phase 7 — Resolve automatic attacks

Resolve committed autos in canonical unit order.

Before each impact, confirm:

- Actor remains alive.
- Actor remains unbroken.
- Target remains alive.
- Attack geometry remains legal.

Failed revalidation produces a `fizzle` event.

A cancelled commitment produces no second interruption event.

## Phase 8 — Advance boundary and resources

Set:

```ts
tick = t + 1;
```

Then, in canonical unit order:

1. Expire statuses whose `until <= tick`.
2. Recover Broken units whose `brokenUntil <= tick`.
3. Apply Break decay.

If:

```ts
tick % resourcePulseTicks === 0
```

then:

1. Regenerate Energy for all living units.
2. Decay threat for all living enemies.

## Phase 9 — Evaluate outcome

Resolve victory or defeat according to Section 15.

## Phase 10 — Publish

1. Finalize metrics.
2. Publish tick events.
3. Evaluate requested automatic pause conditions.
4. Return `TickResult`.

No command may modify the authoritative state during an executing tick.

Browser commands received mid-tick are buffered for the next tick boundary.

---

# 11. Squad specification

## 11.1 Base statistics

All durations are ticks.

| Stat | Ren | Kurumi | Manami | Simone |
|---|---:|---:|---:|---:|
| ID | `ally_ren` | `ally_kurumi` | `ally_manami` | `ally_simone` |
| Frame | KESTREL-01 | BASTION-04 | VALKYRIE-07 | SERAPH-09 |
| Max HP | 180 | 300 | 145 | 155 |
| Max EN | 100 | 100 | 100 | 100 |
| Initial EN | 65 | 70 | 70 | 80 |
| EN per pulse | 6 | 5 | 5 | 6 |
| Max BR | 80 | 120 | 70 | 75 |
| Broken duration | 18 | 16 | 20 | 18 |
| Stride | 2 | 3 | 3 | 3 |
| Front damage % | 100 | 100 | 100 | 100 |

## 11.2 Automatic weapons

| Pilot | Weapon | Kind | Reach | HP | BR | Period |
|---|---|---|---:|---:|---:|---:|
| Ren | Edge | Melee | 1 | 5 | 3 | 10 |
| Kurumi | Shield Strike | Melee | 1 | 4 | 5 | 12 |
| Manami | Autocannon | Direct | 9 | 5 | 2 | 12 |
| Simone | Pulse Pistol | Direct | 7 | 3 | 2 | 13 |

At uninterrupted maximum firing frequency, the squad's combined base auto-attack damage is approximately 14.81 HP per second.

This is an intentionally low baseline.

---

## 11.3 Ren — Attacker

Ren earns his highest damage by reaching a vulnerable rear position before the squad's Break window.

### Q — Arc Cut

```text
ID        ren_cut
Target    Enemy unit
Kind      Melee
Energy    20
Cooldown  20
Windup    2
Recovery  3
Reach     1
Damage    32
Break     12
Rear      +32 damage
```

Damage before general modifiers:

| Arc | Damage |
|---|---:|
| Front | 32 |
| Side | 32 |
| Rear | 64 |

A rear Arc Cut against a Broken target deals 96 HP before other modifiers.

### E — Vault

```text
ID        ren_vault
Target    Ground cell
Energy    15
Cooldown  35
Windup    0
Recovery  2
Range     4
```

Apply the Vault movement rules from Section 5.5.

No damage, Break, invulnerability, or immunity.

### F — Sever

```text
ID        ren_sever
Target    Enemy unit
Kind      Melee
Energy    40
Cooldown  50
Windup    4
Recovery  5
Reach     1
Damage    55
Break     10
Rear      +45 damage
```

Examples:

| Target condition | Damage |
|---|---:|
| Ordinary side attack | 55 |
| Ordinary rear attack | 100 |
| Broken rear attack | 150 |
| Broken, Exposed rear attack | 187 |

Sever's windup makes premature activation a meaningful risk.

Ren has no ranged weapon.

---

## 11.4 Kurumi — Defender

Kurumi establishes a predictable enemy facing, absorbs pressure, and creates offensive openings with heavy Break application.

### Q — Challenge

```text
ID              kurumi_challenge
Target          Enemy unit
Energy          15
Cooldown        45
Windup          0
Recovery        2
Range           7
Taunt duration  35
Brace duration  25
Flat threat     100
```

Requires direct LOS.

On impact:

1. Add 100 threat toward Kurumi on the target.
2. Apply Taunt to the target.
3. Apply Brace to Kurumi.
4. Update aggro and facing according to Section 8.5.

Deals no HP damage or Break.

### E — Breaker Ram

```text
ID        kurumi_ram
Target    Enemy unit
Kind      Melee
Energy    25
Cooldown  32
Windup    3
Recovery  4
Reach     1
Damage    18
Break     50
```

The strongest single allied Break application.

No displacement occurs.

### F — Bulwark

```text
ID              kurumi_bulwark
Target          Self
Energy          30
Cooldown        55
Windup          1
Recovery        3
Radius          3
Brace duration  26
```

At impact, apply Brace to all living allies inside the propagated area, including Kurumi.

The effect is applied once. Moving outside the area afterward does not remove Brace.

Kurumi has no damaging ranged attack.

---

## 11.5 Manami — Ranged Damage

Manami provides flexible ranged pressure, reliable Break setup, and the ability to defeat static defensive positions.

### Q — Rail Lance

```text
ID        manami_lance
Target    Enemy unit
Kind      Direct
Energy    25
Cooldown  25
Windup    3
Recovery  4
Range     11
Damage    46
Break     8
```

Rail Lance ignores low-cover damage reduction.

It still respects high-obstacle LOS, frontal armor, and other damage modifiers.

### E — Disruption Spike

```text
ID        manami_spike
Target    Enemy unit
Kind      Direct
Energy    25
Cooldown  35
Windup    2
Recovery  3
Range     10
Damage    12
Break     42
```

Normal directional cover applies to HP damage.

Break application remains 42.

Its impact priority precedes Kurumi's Ram.

### F — Saturation Salvo

```text
ID               manami_salvo
Target           Ground cell
Kind             Blast
Energy           40
Cooldown         55
Windup           6
Recovery         5
Range            9
Radius           2
Damage           40
Break            20
Obstacle damage  60
```

Launch ignores LOS.

On impact:

1. Damage living enemies within the propagated area.
2. Damage qualifying destructible obstacles.
3. Never damage allies.

An obstacle qualifies when at least one of its occupied cells lies within squared distance `radius²` of the center and is reachable by a segment that intersects no other intact high obstacle. Ignore the tested obstacle itself when evaluating this segment.

Each obstacle receives damage once per Salvo.

---

## 11.6 Simone — Support

Simone controls the squad's ability to survive and maintain coordinated skill usage.

### Q — Mend

```text
ID        simone_mend
Target    Living ally, including self
Energy    25
Cooldown  22
Windup    2
Recovery  3
Range     8
Healing   64
```

Requires direct LOS at start and impact.

Healing is permitted at full HP and may produce zero effective healing.

### E — Relay

```text
ID             simone_relay
Target         Another living ally
Energy         25
Cooldown       38
Windup         1
Recovery       3
Range          7
Energy grant   35
```

Requires direct LOS.

On impact:

1. If the recipient is Broken, perform immediate Break recovery.
2. Otherwise reduce its Break to zero.
3. Set `lastBreakAt = null`.
4. Grant 35 Energy, clamped to maximum.

Relay never restores an interrupted skill.

The recipient may make decisions again starting on the next tick. Its existing recovery and cooldown timers remain intact.

### F — Expose

```text
ID               simone_expose
Target           Enemy unit
Energy           20
Cooldown         45
Windup           1
Recovery         3
Range            9
Expose duration  32
```

Requires direct LOS.

Applies Expose, increasing incoming HP damage to 125%.

Deals no damage and no Break.

---

# 12. Enemy archetypes

The foundational roster contains three enemy roles.

| Archetype | Tactical purpose |
|---|---|
| `sentinel` | Frontal armor, frontline pressure, Break coordination |
| `mortar` | Punish stationary formations and passive play |
| `hound` | Threaten exposed backline units and support positioning |

## 12.1 Enemy base statistics

| Stat | Sentinel | Mortar | Hound |
|---|---:|---:|---:|
| Max HP | 540 | 235 | 210 |
| Max EN | 100 | 100 | 100 |
| Initial EN | 70 | 60 | 50 |
| EN per pulse | 8 | 7 | 7 |
| Max BR | 110 | 75 | 65 |
| Broken duration | 26 | 20 | 18 |
| Stride | 4 | 4 | 2 |
| Front damage % | 55 | 100 | 100 |

## 12.2 Enemy automatic weapons

| Archetype | Kind | Reach | HP | BR | Period |
|---|---|---:|---:|---:|---:|
| Sentinel | Melee | 1 | 8 | 8 | 12 |
| Mortar | Direct | 10 | 6 | 4 | 14 |
| Hound | Melee | 1 | 7 | 5 | 10 |

## 12.3 Sentinel

### Passive — Frontal Plating

While unbroken, frontal melee and direct damage are multiplied by 55%.

Side and rear attacks bypass plating.

Blast damage bypasses plating.

Break disables plating.

### Hammer

```text
ID        sentinel_hammer
Target    Ground cell locked to current aggro position
Kind      Blast
Energy    30
Cooldown  42
Windup    11
Recovery  5
Range     3
Radius    1
Damage    58
Break     38
```

Requires launch LOS.

The committed center does not track moving units.

Damages all living allies within the propagated area.

### Quake

```text
ID        sentinel_quake
Target    Self-centered ground area
Kind      Blast
Energy    45
Cooldown  65
Windup    15
Recovery  7
Radius    2
Damage    72
Break     48
```

Quake is eligible when at least two living allies occupy its propagated area.

Its center is the Sentinel's position at commitment.

It damages all living allies within the propagated area at impact.

### Decision priority

```text
1. Quake
2. Hammer
3. Approach or hold
4. Automatic attack
```

The player can exploit the long windups, redirect the Sentinel, or coordinate an interrupt.

---

## 12.4 Mortar

### Shell

```text
ID        mortar_shell
Target    Ground cell locked to current aggro position
Kind      Blast
Energy    35
Cooldown  48
Windup    17
Recovery  6
Range     14
Radius    2
Damage    65
Break     32
```

Launch ignores LOS.

Impact propagation follows normal blast rules.

Damages living allies only.

### Decision priority

```text
1. Shell
2. Approach or hold
3. Automatic attack
```

The Mortar does not retreat automatically. Its purpose is to force the squad to relocate or commit resources to removing a distant threat.

---

## 12.5 Hound

### Rend

```text
ID        hound_rend
Target    Enemy unit
Kind      Melee
Energy    25
Cooldown  30
Windup    6
Recovery  4
Reach     1
Damage    40
Break     28
```

Tracks its selected unit during windup.

Impact requires melee reach.

A target can avoid Rend by leaving melee reach before impact.

### Decision priority

```text
1. Rend
2. Approach or hold
3. Automatic attack
```

Hounds use the normal threat formula with an archetype-specific distance penalty of `10` instead of `6`.

This makes nearby exposed pilots especially attractive.

---

# 13. Exact enemy AI

## 13.1 Eligibility

An enemy makes a decision only when:

```ts
alive &&
!broken &&
cast === null &&
t >= actionReadyAt
```

Its selected aggro target may still update while it is unable to act.

## 13.2 Skill decision

For each enemy during Phase 3:

```ts
const target = selectAggroTarget(enemy);

if (!target) return idle;

faceTarget(enemy, target);

for (const skillId of enemy.ai.priority) {
  if (!energyAndCooldownReady(enemy, skillId)) continue;
  if (!specialConditionSatisfied(enemy, skillId)) continue;
  if (!launchGeometryLegal(enemy, skillId, target)) continue;

  return commitSkill(enemy, skillId, target);
}

return chooseMovement(enemy, target);
```

Special conditions:

| Skill | Additional condition |
|---|---|
| `sentinel_quake` | At least configured `minTargets` in propagated area |
| `sentinel_hammer` | Aggro target in range and LOS |
| `mortar_shell` | Aggro target in range |
| `hound_rend` | Aggro target in melee reach |

## 13.3 Approach behavior

When no skill is committed:

### Sentinel and Hound

If the current aggro target is in melee reach, hold.

Otherwise BFS toward any cell from which a normal melee auto-attack against the target would be legal.

### Mortar

If its normal auto-attack is legal, hold.

Otherwise, if Shell is Energy-ready and cooldown-ready, BFS toward any cell within Shell range of the target.

Otherwise BFS toward any cell from which its normal direct auto-attack would be legal.

When no path exists, hold and increment `blockedTicks` on movement-eligible ticks.

## 13.4 Visibility and fairness

Enemy AI:

- Has complete battlefield knowledge.
- Uses no hidden randomness.
- Never reads future player commands.
- Never predicts future movement.
- Never chooses a different target after committing an attack.
- Never ignores its own Energy or cooldown requirements.
- Uses the same navigation and collision rules as allies.

---

# 14. External configuration

## 14.1 Configuration policy

Two independently editable JSON files define an encounter:

```text
tuning.json
scenario.json
```

`tuning.json` defines combat economics and numerical archetype balancing.

`scenario.json` defines the battlefield, combatants, initial states, and objective.

Both use JSON schema version `2`.

Reject:

- Unknown properties.
- Missing required properties.
- Duplicate identifiers.
- Invalid references.
- Noninteger numerical values.
- Values outside specified domains.
- Unsupported enum values.
- Explicit `null` where the schema does not allow it.

No silent numeric coercion.

No fallback to legacy content.

## 14.2 Shared types

```ts
type Cell = {
  x: number;
  z: number;
};

type Facing =
  | "N" | "NE" | "E" | "SE"
  | "S" | "SW" | "W" | "NW";

type AllyId =
  | "ally_ren"
  | "ally_kurumi"
  | "ally_manami"
  | "ally_simone";

type EnemyArchetype =
  | "sentinel"
  | "mortar"
  | "hound";

type Archetype = AllyId | EnemyArchetype;

type SkillId =
  | "ren_cut"
  | "ren_vault"
  | "ren_sever"
  | "kurumi_challenge"
  | "kurumi_ram"
  | "kurumi_bulwark"
  | "manami_lance"
  | "manami_spike"
  | "manami_salvo"
  | "simone_mend"
  | "simone_relay"
  | "simone_expose"
  | "sentinel_hammer"
  | "sentinel_quake"
  | "mortar_shell"
  | "hound_rend";
```

## 14.3 Tuning schema

```ts
interface Tuning {
  schemaVersion: 2;
  ruleset: "tactical-v2";
  global: GlobalTuning;
  units: Record<Archetype, UnitTuning>;
  skills: Record<SkillId, SkillTuning>;
  ai: Record<EnemyArchetype, EnemyAITuning>;
}

interface GlobalTuning {
  ticksPerSecond: 10;
  movementTopology: "cardinal4";
  losCornerPolicy: "closed";

  resourcePulseTicks: number;
  breakQuietTicks: number;
  breakDecay: number;

  coverDamagePct: number;
  braceDamagePct: number;
  exposeDamagePct: number;
  brokenDamagePct: number;

  threatPerDamage: number;
  threatPerBreak: number;
  healThreatPct: number;
  threatDecay: number;
  distanceThreatPenalty: number;
}

interface UnitTuning {
  maxHp: number;
  maxEnergy: number;
  initialEnergy: number;
  energyRegen: number;
  maxBreak: number;
  breakDuration: number;
  stride: number;
  frontDamagePct: number;
  auto: AutoTuning;
  skills: SkillId[];
}

interface AutoTuning {
  kind: "melee" | "direct";
  range: number;
  damage: number;
  break: number;
  period: number;
}

interface EnemyAITuning {
  priority: SkillId[];
  approach: "melee" | "ranged";
  distanceThreatPenalty: number | null;
}
```

The following common properties are required on every skill:

```ts
interface SkillCommon {
  cost: number;
  cooldown: number;
  windup: number;
  recovery: number;
  range: number;
}
```

`SkillTuning` consists of `SkillCommon` plus exactly the additional properties listed below.

| Skill ID | Additional required properties |
|---|---|
| `ren_cut` | `damage`, `break`, `rearBonus` |
| `ren_vault` | None |
| `ren_sever` | `damage`, `break`, `rearBonus` |
| `kurumi_challenge` | `tauntTicks`, `braceTicks`, `threat` |
| `kurumi_ram` | `damage`, `break` |
| `kurumi_bulwark` | `radius`, `braceTicks` |
| `manami_lance` | `damage`, `break` |
| `manami_spike` | `damage`, `break` |
| `manami_salvo` | `damage`, `break`, `radius`, `obstacleDamage` |
| `simone_mend` | `heal` |
| `simone_relay` | `energyGrant` |
| `simone_expose` | `exposeTicks` |
| `sentinel_hammer` | `damage`, `break`, `radius` |
| `sentinel_quake` | `damage`, `break`, `radius`, `minTargets` |
| `mortar_shell` | `damage`, `break`, `radius` |
| `hound_rend` | `damage`, `break` |

All additional properties are integers.

Gameplay behavior, target kind, impact priority, and status semantics are defined by skill ID. They cannot be replaced through arbitrary executable JSON.

## 14.4 Canonical default `tuning.json`

The following is a complete valid baseline tuning file.

```json
{
  "schemaVersion": 2,
  "ruleset": "tactical-v2",
  "global": {
    "ticksPerSecond": 10,
    "movementTopology": "cardinal4",
    "losCornerPolicy": "closed",
    "resourcePulseTicks": 10,
    "breakQuietTicks": 20,
    "breakDecay": 2,
    "coverDamagePct": 60,
    "braceDamagePct": 55,
    "exposeDamagePct": 125,
    "brokenDamagePct": 150,
    "threatPerDamage": 1,
    "threatPerBreak": 2,
    "healThreatPct": 50,
    "threatDecay": 4,
    "distanceThreatPenalty": 6
  },
  "units": {
    "ally_ren": {
      "maxHp": 180,
      "maxEnergy": 100,
      "initialEnergy": 65,
      "energyRegen": 6,
      "maxBreak": 80,
      "breakDuration": 18,
      "stride": 2,
      "frontDamagePct": 100,
      "auto": {
        "kind": "melee",
        "range": 1,
        "damage": 5,
        "break": 3,
        "period": 10
      },
      "skills": [
        "ren_cut",
        "ren_vault",
        "ren_sever"
      ]
    },
    "ally_kurumi": {
      "maxHp": 300,
      "maxEnergy": 100,
      "initialEnergy": 70,
      "energyRegen": 5,
      "maxBreak": 120,
      "breakDuration": 16,
      "stride": 3,
      "frontDamagePct": 100,
      "auto": {
        "kind": "melee",
        "range": 1,
        "damage": 4,
        "break": 5,
        "period": 12
      },
      "skills": [
        "kurumi_challenge",
        "kurumi_ram",
        "kurumi_bulwark"
      ]
    },
    "ally_manami": {
      "maxHp": 145,
      "maxEnergy": 100,
      "initialEnergy": 70,
      "energyRegen": 5,
      "maxBreak": 70,
      "breakDuration": 20,
      "stride": 3,
      "frontDamagePct": 100,
      "auto": {
        "kind": "direct",
        "range": 9,
        "damage": 5,
        "break": 2,
        "period": 12
      },
      "skills": [
        "manami_lance",
        "manami_spike",
        "manami_salvo"
      ]
    },
    "ally_simone": {
      "maxHp": 155,
      "maxEnergy": 100,
      "initialEnergy": 80,
      "energyRegen": 6,
      "maxBreak": 75,
      "breakDuration": 18,
      "stride": 3,
      "frontDamagePct": 100,
      "auto": {
        "kind": "direct",
        "range": 7,
        "damage": 3,
        "break": 2,
        "period": 13
      },
      "skills": [
        "simone_mend",
        "simone_relay",
        "simone_expose"
      ]
    },
    "sentinel": {
      "maxHp": 540,
      "maxEnergy": 100,
      "initialEnergy": 70,
      "energyRegen": 8,
      "maxBreak": 110,
      "breakDuration": 26,
      "stride": 4,
      "frontDamagePct": 55,
      "auto": {
        "kind": "melee",
        "range": 1,
        "damage": 8,
        "break": 8,
        "period": 12
      },
      "skills": [
        "sentinel_quake",
        "sentinel_hammer"
      ]
    },
    "mortar": {
      "maxHp": 235,
      "maxEnergy": 100,
      "initialEnergy": 60,
      "energyRegen": 7,
      "maxBreak": 75,
      "breakDuration": 20,
      "stride": 4,
      "frontDamagePct": 100,
      "auto": {
        "kind": "direct",
        "range": 10,
        "damage": 6,
        "break": 4,
        "period": 14
      },
      "skills": [
        "mortar_shell"
      ]
    },
    "hound": {
      "maxHp": 210,
      "maxEnergy": 100,
      "initialEnergy": 50,
      "energyRegen": 7,
      "maxBreak": 65,
      "breakDuration": 18,
      "stride": 2,
      "frontDamagePct": 100,
      "auto": {
        "kind": "melee",
        "range": 1,
        "damage": 7,
        "break": 5,
        "period": 10
      },
      "skills": [
        "hound_rend"
      ]
    }
  },
  "skills": {
    "ren_cut": {
      "cost": 20,
      "cooldown": 20,
      "windup": 2,
      "recovery": 3,
      "range": 1,
      "damage": 32,
      "break": 12,
      "rearBonus": 32
    },
    "ren_vault": {
      "cost": 15,
      "cooldown": 35,
      "windup": 0,
      "recovery": 2,
      "range": 4
    },
    "ren_sever": {
      "cost": 40,
      "cooldown": 50,
      "windup": 4,
      "recovery": 5,
      "range": 1,
      "damage": 55,
      "break": 10,
      "rearBonus": 45
    },
    "kurumi_challenge": {
      "cost": 15,
      "cooldown": 45,
      "windup": 0,
      "recovery": 2,
      "range": 7,
      "tauntTicks": 35,
      "braceTicks": 25,
      "threat": 100
    },
    "kurumi_ram": {
      "cost": 25,
      "cooldown": 32,
      "windup": 3,
      "recovery": 4,
      "range": 1,
      "damage": 18,
      "break": 50
    },
    "kurumi_bulwark": {
      "cost": 30,
      "cooldown": 55,
      "windup": 1,
      "recovery": 3,
      "range": 0,
      "radius": 3,
      "braceTicks": 26
    },
    "manami_lance": {
      "cost": 25,
      "cooldown": 25,
      "windup": 3,
      "recovery": 4,
      "range": 11,
      "damage": 46,
      "break": 8
    },
    "manami_spike": {
      "cost": 25,
      "cooldown": 35,
      "windup": 2,
      "recovery": 3,
      "range": 10,
      "damage": 12,
      "break": 42
    },
    "manami_salvo": {
      "cost": 40,
      "cooldown": 55,
      "windup": 6,
      "recovery": 5,
      "range": 9,
      "damage": 40,
      "break": 20,
      "radius": 2,
      "obstacleDamage": 60
    },
    "simone_mend": {
      "cost": 25,
      "cooldown": 22,
      "windup": 2,
      "recovery": 3,
      "range": 8,
      "heal": 64
    },
    "simone_relay": {
      "cost": 25,
      "cooldown": 38,
      "windup": 1,
      "recovery": 3,
      "range": 7,
      "energyGrant": 35
    },
    "simone_expose": {
      "cost": 20,
      "cooldown": 45,
      "windup": 1,
      "recovery": 3,
      "range": 9,
      "exposeTicks": 32
    },
    "sentinel_hammer": {
      "cost": 30,
      "cooldown": 42,
      "windup": 11,
      "recovery": 5,
      "range": 3,
      "damage": 58,
      "break": 38,
      "radius": 1
    },
    "sentinel_quake": {
      "cost": 45,
      "cooldown": 65,
      "windup": 15,
      "recovery": 7,
      "range": 0,
      "damage": 72,
      "break": 48,
      "radius": 2,
      "minTargets": 2
    },
    "mortar_shell": {
      "cost": 35,
      "cooldown": 48,
      "windup": 17,
      "recovery": 6,
      "range": 14,
      "damage": 65,
      "break": 32,
      "radius": 2
    },
    "hound_rend": {
      "cost": 25,
      "cooldown": 30,
      "windup": 6,
      "recovery": 4,
      "range": 1,
      "damage": 40,
      "break": 28
    }
  },
  "ai": {
    "sentinel": {
      "priority": [
        "sentinel_quake",
        "sentinel_hammer"
      ],
      "approach": "melee",
      "distanceThreatPenalty": null
    },
    "mortar": {
      "priority": [
        "mortar_shell"
      ],
      "approach": "ranged",
      "distanceThreatPenalty": null
    },
    "hound": {
      "priority": [
        "hound_rend"
      ],
      "approach": "melee",
      "distanceThreatPenalty": 10
    }
  }
}
```

## 14.5 Tuning validation domains

| Property | Permitted range |
|---|---|
| `maxHp` | 1–100,000 |
| `maxEnergy` | 1–1,000 |
| `initialEnergy` | 0–`maxEnergy` |
| `energyRegen` | 0–1,000 |
| `maxBreak` | 1–10,000 |
| `breakDuration` | 1–600 |
| `stride` | 1–100 |
| `frontDamagePct` | 1–100 |
| `cost` | 0–owner's `maxEnergy` |
| `cooldown` | 1–3,600 |
| `windup` | 0–600 |
| `recovery` | 1–600 |
| `range` | 0–64 |
| `radius` | 0–32 |
| `damage`, `heal`, `rearBonus` | 0–100,000 |
| `break`, `obstacleDamage` | 0–100,000 |
| `energyGrant` | 0–1,000 |
| Status durations | 1–3,600 |
| `minTargets` | 1–4 |
| Threat coefficients | 0–1,000 |
| Flat threat | 0–1,000,000 |
| Global damage percentages | 1–500 |
| `resourcePulseTicks` | 1–600 |
| `breakQuietTicks` | 1–600 |
| `breakDecay` | 0–10,000 |
| Auto `period` | 1–600 |
| Auto `range` | 1–64 |

Further constraints:

- Non-self skills require range ≥ 1.
- Self-centered skills require range `0`.
- Allied skill arrays must preserve their canonical Q/E/F identities and order.
- Enemy skill arrays must contain their canonical skills exactly once.
- Enemy AI priority arrays must be permutations of their archetype's skill array.
- `approach` may be changed between the two supported behaviors. Ranged behavior uses normal auto geometry and, for Mortar, the Shell exception specified above.
- Every numerical property must be a safe integer.

---

# 15. Scenario schema and outcome rules

## 15.1 Scenario schema

```ts
interface Scenario {
  schemaVersion: 2;

  id: string;
  name: string;
  description: string;

  arena: {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  };

  obstacles: ObstacleConfig[];

  anchors: Record<string, Cell>;

  zones: ZoneConfig[];

  allies: AllySpawn[];
  enemies: EnemySpawn[];

  objective: {
    type: "eliminate";
    timeLimitTicks: number;
    minSurvivingAllies: number;
    requiredSurvivors: AllyId[];
  };
}

interface ZoneConfig {
  id: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface SpawnInitial {
  hp?: number;
  energy?: number;
  breakValue?: number;

  autoReadyAt?: number;
  moveReadyAt?: number;
  actionReadyAt?: number;

  cooldowns?: Partial<Record<SkillId, number>>;
}

interface SpawnOverrides {
  maxHp?: number;
  maxEnergy?: number;
  initialEnergy?: number;
  energyRegen?: number;
  maxBreak?: number;
  breakDuration?: number;
  stride?: number;
  frontDamagePct?: number;
  auto?: Partial<AutoTuning>;
}

interface AllySpawn {
  id: AllyId;
  x: number;
  z: number;
  facing: Facing;
  overrides?: SpawnOverrides;
  initial?: SpawnInitial;
}

interface EnemySpawn {
  id: string;
  archetype: EnemyArchetype;
  x: number;
  z: number;
  facing: Facing;
  overrides?: SpawnOverrides;
  initial?: SpawnInitial;
  initialThreat?: Partial<Record<AllyId, number>>;
}
```

Zones are informational named rectangles used by the DSL and tactical observation. They have no intrinsic combat effects.

## 15.2 Spawn normalization

Resolve each spawn by:

1. Copy archetype tuning.
2. Apply scalar `overrides`.
3. Merge nested `auto` fields.
4. Validate the resulting unit tuning.
5. Apply `initial` runtime values.

Omitted runtime values default to:

```ts
hp = maxHp;
energy = initialEnergy;
breakValue = 0;

autoReadyAt = 0;
moveReadyAt = 0;
actionReadyAt = 0;

cooldowns = allOwnedSkillsMappedToZero;

brokenUntil = 0;
lastBreakAt = breakValue > 0 ? 0 : null;

cast = null;
statuses = [];
queue = [];

blockedTicks = 0;

autoMode = "free";
focusId = null;
```

Enemy `initialThreat` defaults to zero for all four allies.

Spawn overrides cannot alter skill identities or AI decision logic.

## 15.3 Scenario validation

- Arena width and depth must each be 5–64 cells.
- Every coordinate must be between `-128` and `128`.
- Exactly four allied spawns are required.
- Each allied ID must occur exactly once.
- Enemy count must be 1–64.
- Enemy IDs must begin with `enemy_`.
- All unit IDs must be globally unique.
- Obstacle count must be 0–256.
- Obstacle rectangles must be ordered, inside the arena, and mutually nonoverlapping.
- Destructible obstacles require `maxHp` in 1–100,000.
- Every spawn must occupy a unique statically walkable cell.
- Anchors must be inside the arena and statically walkable.
- Zones must be ordered rectangles inside the arena.
- Anchor and zone names must be unique across both namespaces.
- `initial.hp` must be between 1 and effective maximum HP.
- `initial.energy` must be between 0 and effective maximum Energy.
- `initial.breakValue` must be between 0 and `maxBreak - 1`.
- Initial timers must be between 0 and 36,000.
- Initial cooldown keys must belong to the unit.
- Initial threat entries must be between 0 and 1,000,000.
- `timeLimitTicks` must be between 10 and 36,000.
- `minSurvivingAllies` must be 1–4.
- `requiredSurvivors` must contain unique valid ally IDs.
- `name` length is 1–100 Unicode code points.
- `description` length is 0–2,000 Unicode code points.

Disconnected maps are allowed. Validation reports a nonfatal `W_DISCONNECTED` warning when a spawn is outside the cardinal static connected component of all opposing spawns.

## 15.4 Victory and defeat

At the end of each tick, evaluate in this exact order:

1. If a required survivor is dead, defeat with `required_ally_dead`.
2. If living allied count is below `minSurvivingAllies`, defeat with `insufficient_survivors`.
3. If no living enemies remain, victory with `eliminated`.
4. If `tick >= timeLimitTicks`, defeat with `timeout`.
5. Otherwise continue.

Eliminating the final enemy on the final permitted tick is a victory if survival requirements are satisfied.

Terminal state is immutable except for observation, replay export, and reset.

## 15.5 Starter scenario

This is the initial Phase 4 test fixture. Its difficulty has deliberately not been certified through playtesting yet.

```json
{
  "schemaVersion": 2,
  "id": "first_breach",
  "name": "First Breach",
  "description": "Defeat a plated Sentinel and its supporting Mortar. Use the open flank, manage the frontline, and avoid committed impact zones.",
  "arena": {
    "minX": -8,
    "maxX": 8,
    "minZ": -6,
    "maxZ": 6
  },
  "obstacles": [
    {
      "id": "west_wall",
      "minX": -4,
      "maxX": -4,
      "minZ": -1,
      "maxZ": 2,
      "kind": "high",
      "maxHp": null
    },
    {
      "id": "east_cover",
      "minX": 3,
      "maxX": 4,
      "minZ": 0,
      "maxZ": 0,
      "kind": "low",
      "maxHp": 60
    }
  ],
  "anchors": {
    "front": {
      "x": 0,
      "z": 0
    },
    "west_route": {
      "x": -2,
      "z": 3
    },
    "east_route": {
      "x": 5,
      "z": 2
    },
    "rear": {
      "x": 0,
      "z": 4
    },
    "support": {
      "x": 1,
      "z": -3
    }
  },
  "zones": [
    {
      "id": "west_lane",
      "minX": -3,
      "maxX": -1,
      "minZ": 0,
      "maxZ": 5
    },
    {
      "id": "east_lane",
      "minX": 5,
      "maxX": 7,
      "minZ": -1,
      "maxZ": 5
    }
  ],
  "allies": [
    {
      "id": "ally_ren",
      "x": -2,
      "z": -3,
      "facing": "N"
    },
    {
      "id": "ally_kurumi",
      "x": 0,
      "z": -2,
      "facing": "N"
    },
    {
      "id": "ally_manami",
      "x": 2,
      "z": -4,
      "facing": "N"
    },
    {
      "id": "ally_simone",
      "x": 0,
      "z": -4,
      "facing": "N"
    }
  ],
  "enemies": [
    {
      "id": "enemy_guard",
      "archetype": "sentinel",
      "x": 0,
      "z": 2,
      "facing": "S"
    },
    {
      "id": "enemy_gun",
      "archetype": "mortar",
      "x": 3,
      "z": 5,
      "facing": "S"
    }
  ],
  "objective": {
    "type": "eliminate",
    "timeLimitTicks": 450,
    "minSurvivingAllies": 3,
    "requiredSurvivors": []
  }
}
```

### Tactical intent of First Breach

The scenario tests five decisions:

1. Can Kurumi stabilize the Sentinel's attention?
2. Can Ren move around its frontal plating?
3. Can the player coordinate Break before a dangerous impact?
4. Can the squad avoid Mortar damage while maintaining pressure?
5. Can Simone's limited Energy be allocated between recovery and offense?

There are no reinforcements, capture objectives, environmental damage tiles, scripted encounter stages, or hidden mechanics.

---

# 16. Metrics and evaluation

## 16.1 Per-unit metrics

```ts
interface UnitMetrics {
  damageDealt: number;
  autoDamage: number;
  skillDamage: number;
  damageTaken: number;

  breakDealt: number;
  breakTaken: number;
  breaksCaused: number;
  timesBroken: number;

  healingDone: number;
  healingReceived: number;

  energySpent: number;
  energyGranted: number;

  autosCommitted: number;
  autosHit: number;

  skillsStarted: number;
  skillsResolved: number;
  skillsInterrupted: number;
  skillsFizzled: number;

  rearSkillHits: number;
  damageAgainstBroken: number;

  cellsWalked: number;
  vaults: number;

  blockedTicks: number;
  brokenTicks: number;

  kills: number;
  deathAt: number | null;
}
```

## 16.2 Global metrics

```ts
interface Metrics {
  elapsedTicks: number;

  alliedDamage: number;
  alliedAutoDamage: number;
  alliedSkillDamage: number;

  enemyDamage: number;

  enemyBreaks: number;
  alliedBreaks: number;

  enemyCastsInterruptedByBreak: number;

  survivingAllies: number;
  survivingEnemies: number;

  units: Record<string, UnitMetrics>;
}
```

Metric semantics:

- Damage counts actual HP removed.
- Break counts accepted Break.
- Healing counts actual HP restored.
- Energy grants count effective Energy added by Relay, excluding regeneration.
- `skillsResolved` counts successful skill resolutions, including a legal ground blast hitting no units.
- An uninterrupted miss due to invalid geometry increments `skillsFizzled`.
- `rearSkillHits` counts successful damaging skill packets with a rear bonus applied.
- `damageAgainstBroken` uses the target's pre-packet Broken state.
- `cellsWalked` excludes Vault.
- `blockedTicks` metric counts failed movement-eligible attempts cumulatively.
- `brokenTicks` increments once per tick in which the unit was Broken at Phase 2.
- `deathAt` is the executing tick of death.
- Kills credit the source of the lethal packet.
- `elapsedTicks` equals the current boundary tick.

## 16.3 Rank

Assign only upon victory.

```ts
hpBasisPoints = floor(
  10000 * sumRemainingAlliedHp /
  sumInitialAlliedMaxHp
);

timeBasisPoints = floor(
  10000 * elapsedTicks /
  timeLimitTicks
);
```

| Rank | Conditions |
|---|---|
| S | Four survivors, HP ≥ 70%, elapsed time ≤ 60% |
| A | Four survivors, HP ≥ 45%, elapsed time ≤ 80% |
| B | At least three survivors |
| C | Any other victory |
| F | Defeat |

Apply the first qualifying rank.

Rank has no simulation effects.

---

# 17. Agent control model

## 17.1 Principle

The text interface exposes orders at two levels:

- **Tactical intent:** Reach an objective, flank an enemy, engage, defend, or execute a sequence.
- **Micro-management:** Move to a specific cell, face a direction, wait an exact duration, or commit a skill at an exact tick.

All orders use the same underlying simulation as human controls.

Agents receive no privileged combat effects.

## 17.2 Order representation

```ts
type CastMode =
  | "now"
  | "hold"
  | "seek"
  | "rear"
  | "rear_left"
  | "rear_right";

type FlankSide =
  | "either"
  | "left"
  | "right";

type Order =
  | {
      kind: "move";
      destination: Cell;
    }
  | {
      kind: "zone";
      zoneId: string;
    }
  | {
      kind: "engage";
      targetId: string;
    }
  | {
      kind: "flank";
      targetId: string;
      side: FlankSide;
    }
  | {
      kind: "cast";
      skillId: SkillId;
      targetId: string | null;
      center: Cell | null;
      mode: CastMode;
    }
  | {
      kind: "wait";
      remainingTicks: number;
    }
  | {
      kind: "face";
      facing: Facing;
    };
```

Per ally:

```ts
queue: Order[]
```

Maximum queue length is `32`.

## 17.3 Replacement and appending

```text
order <actor> <instruction>
then  <actor> <instruction>
```

`order` replaces the actor's entire pending queue.

`then` appends an instruction.

Neither affects an already committed cast.

Both operate immediately at the current paused boundary.

A successfully committed skill removes its cast order immediately. The next queue entry may begin when the actor becomes action-ready.

## 17.4 Move

```text
order ren move -2 3
order ren move @west_route
```

BFS toward the exact destination cell.

Completion occurs upon reaching it.

If temporarily occupied or inaccessible, wait and re-evaluate on eligible movement ticks.

Automatic attacks remain enabled according to the actor's auto mode.

## 17.5 Zone

```text
order ren zone west_lane
```

BFS toward any statically walkable, dynamically available cell inside the named zone.

Complete upon occupying any qualifying cell.

## 17.6 Engage

```text
order kurumi engage enemy_guard
```

Persistent behavior:

1. If target dies, complete.
2. If a normal automatic attack is legal, hold position.
3. Otherwise BFS toward any position from which that attack would be legal.

Engage never activates manual skills.

It never retreats.

The engaged target receives priority under free automatic targeting.

## 17.7 Flank

```text
order ren flank enemy_guard either
order ren flank enemy_guard left
order ren flank enemy_guard right
```

BFS toward a cell satisfying:

- Legal melee reach `1` against the target.
- Rear arc relative to the target.
- Requested side, if specified.

For `"either"`, rear-center and either rear-side are valid.

For `"left"` and `"right"`, rear-center is excluded.

Re-evaluate target position and facing every eligible movement tick.

Complete upon occupying a qualifying cell.

If no qualifying path exists, remain pending.

## 17.8 Skill orders

```text
order ren cast Q enemy_guard now
order ren cast F enemy_guard rear
order kurumi cast Q enemy_guard seek
order manami cast F 0 2 hold
order simone cast Q kurumi hold
order kurumi cast F self now
```

Skills may be identified by Q/E/F or canonical skill ID.

Slots map to the actor's configured skill array.

### `now`

Validate the entire start condition when submitted.

Reject without mutating state if currently illegal.

A `now` order must be a replacement order and cannot be appended.

At execution, if another earlier action has invalidated its start condition, remove it and emit `order_failed`.

### `hold`

Remain stationary until the cast becomes legal.

Do not reposition.

### `seek`

If launch geometry is invalid, BFS toward the nearest cell that would satisfy the skill's launch geometry against its current target.

If geometry is already valid, hold until cooldown, Energy, and recovery requirements are satisfied.

`seek` may reposition while waiting for skill Energy or cooldown.

### `rear`

Available only for targeted melee skills against hostile units.

Require a legal rear attack position before starting the cast.

If necessary, use the same dynamic movement predicate as `flank ... either`.

### `rear_left` and `rear_right`

As above, with the corresponding strict rear-side predicate.

Rear modes constrain launch position. Impact still evaluates the actual current arc.

### Ground and self restrictions

- Ground-targeted skills accept `now`, `hold`, and `seek`.
- Vault accepts `now` and `hold`.
- Self-centered skills accept `now` and `hold`.
- Unit-targeted support skills accept `now`, `hold`, and `seek`.
- Melee rear modes never apply to support or ranged skills.

## 17.9 Wait

```text
order ren wait 8t
then ren wait 1.5s
```

A wait order consumes one tick each execution tick when the actor is alive, unbroken, and action-ready.

It does not consume ticks while casting, recovering, or Broken.

It permits automatic attacks.

After consuming the last requested tick, remove the order.

The next queued instruction begins no earlier than the next tick.

## 17.10 Face

```text
order kurumi face NW
```

On the next action-ready tick:

1. Set facing.
2. Suppress walking and auto-attack for that tick.
3. Remove the order.

Facing persists until another action changes it.

## 17.11 Auto control

```text
auto ren off
auto ren free
auto manami focus enemy_gun
```

These modify automatic targeting immediately without replacing queued orders.

If a focus target dies, retain `autoMode = "focus"` and the dead target reference. The actor fires no automatic attacks until retargeted or set to free.

## 17.12 Stop and cancel

```text
stop ren
cancel ren
```

`stop`:

- Clears pending queue.
- Clears current blocked counter.
- Leaves active casts intact.
- Preserves auto mode.

`cancel`:

- Performs `stop`.
- Interrupts any active cast.
- Preserves spent Energy, cooldowns, and recovery.
- Emits an interruption with cause `"cancel"`.

Both commands are valid if the actor currently has nothing to stop.

## 17.13 High-level tactical macros

Macros expand into ordinary queue entries at submission time.

They have no hidden execution privileges.

### Assault

```text
plan ren assault enemy_guard left
```

Expansion:

```text
order ren flank enemy_guard left
then ren cast Q enemy_guard rear
then ren cast F enemy_guard rear
then ren engage enemy_guard
```

The final two cast orders use unrestricted rear orientation after the initial route.

### Draw

```text
plan kurumi draw enemy_guard
```

Expansion:

```text
order kurumi cast Q enemy_guard seek
then kurumi cast E enemy_guard seek
then kurumi engage enemy_guard
```

### Suppress

```text
plan manami suppress enemy_guard
```

Expansion:

```text
order manami cast E enemy_guard seek
then manami cast Q enemy_guard seek
then manami engage enemy_guard
```

### Enable

```text
plan simone enable ren enemy_guard
```

Expansion:

```text
order simone cast F enemy_guard seek
then simone cast E ren seek
```

Macros reject inappropriate actors.

Expansion is atomic. Partial macro submission is forbidden.

---

# 18. Text DSL

## 18.1 Lexical rules

- UTF-8 input.
- One command per line.
- Leading and trailing whitespace ignored.
- Runs of spaces and tabs separate arguments.
- Empty lines ignored.
- `#` begins a comment outside double quotes.
- Double-quoted strings use JSON string escaping.
- Keywords are lowercase and case-sensitive.
- Direction tokens and Q/E/F are uppercase.
- Coordinates are signed decimal integers.
- Unit IDs may use canonical names or aliases.

Aliases:

| Alias | Canonical ID |
|---|---|
| `ren` | `ally_ren` |
| `kurumi` | `ally_kurumi` |
| `manami` | `ally_manami` |
| `simone` | `ally_simone` |

Enemy IDs must always be canonical.

## 18.2 Duration grammar

```ebnf
ticks    = positive_integer, "t" ;
seconds  = integer, [ ".", digit ], "s" ;
duration = ticks | seconds ;
```

Valid:

```text
1t
25t
0.1s
1s
2.5s
```

Invalid:

```text
0t
0s
0.05s
1.25s
-1s
```

Parse decimal durations using string splitting into whole seconds and tenths. Do not multiply a parsed floating-point value.

Maximum single advancement is 36,000 ticks.

## 18.3 Command grammar

```ebnf
command =
    observe
  | order
  | append
  | plan
  | auto
  | stop
  | cancel
  | advance
  | reset
  | inspect
  | preview
  | export_replay
  | assert_command
  ;

observe =
  "observe", [ "compact" | "json" | "full" ] ;

order =
  "order", actor, instruction ;

append =
  "then", actor, instruction ;

instruction =
    "move", point
  | "zone", zone_id
  | "engage", enemy_id
  | "flank", enemy_id, flank_side
  | "cast", skill, target, cast_mode
  | "wait", duration
  | "face", direction ;

plan =
    "plan", "ren", "assault", enemy_id, flank_side
  | "plan", "kurumi", "draw", enemy_id
  | "plan", "manami", "suppress", enemy_id
  | "plan", "simone", "enable", actor, enemy_id ;

auto =
    "auto", actor, "off"
  | "auto", actor, "free"
  | "auto", actor, "focus", enemy_id ;

stop = "stop", actor ;
cancel = "cancel", actor ;

advance =
  "advance", duration,
  [ "on", stop_list ] ;

reset = "reset" ;

inspect =
    "inspect", unit_id
  | "inspect", "map"
  | "inspect", "metrics"
  | "inspect", "rules" ;

preview =
    "preview", actor, "move", point
  | "preview", actor, "flank", enemy_id, flank_side
  | "preview", actor, "cast", skill, target ;

export_replay =
  "export-replay", quoted_path ;

target =
    unit_id
  | point
  | "self" ;

point =
    integer, integer
  | "@", anchor_id ;

cast_mode =
    "now"
  | "hold"
  | "seek"
  | "rear"
  | "rear_left"
  | "rear_right" ;

flank_side = "either" | "left" | "right" ;

skill = "Q" | "E" | "F" | skill_id ;
```

The canonical actor IDs are accepted wherever aliases appear in `plan`.

## 18.4 Advance

```text
advance 1.5s
advance 20t
```

Behavior:

1. Require paused nonterminal state.
2. Temporarily enter live phase.
3. Execute the requested number of complete ticks, unless terminal or a stop condition is met.
4. Return to paused phase unless terminal.
5. Return the resulting observation and all events from the advancement.

The agent's response latency has no effect on gameplay.

## 18.5 Conditional auto-pause

```text
advance 5s on telegraph,break,death
advance 10s on enemy_cast
advance 4s on ally_broken,skill_ready
```

Supported stop tokens:

| Token | Trigger |
|---|---|
| `telegraph` | Any skill commitment with positive windup |
| `enemy_cast` | Any enemy skill commitment |
| `ally_cast` | Any allied skill commitment |
| `break` | Any new Broken state |
| `ally_broken` | Any ally becomes Broken |
| `enemy_broken` | Any enemy becomes Broken |
| `death` | Any death |
| `ally_death` | Any allied death |
| `enemy_death` | Any enemy death |
| `interrupt` | Any cast interruption |
| `skill_ready` | Any living allied skill transitions from resource/cooldown unavailable to available |
| `order_done` | Any queued allied order completes |
| `impact` | Any successful skill impact |

`skill_ready` checks only cooldown and Energy, comparing adjacent boundaries. It ignores range, recovery, casting, and Broken state.

Stop conditions are OR-combined.

Evaluate after Phase 9 of each completed tick.

Existing events from previous ticks never retrigger automatic pause.

Terminal outcome takes precedence over all requested stop conditions.

## 18.6 Preview commands

Preview is pure and does not advance time.

```text
preview ren move @west_route
preview ren flank enemy_guard left
preview manami cast E enemy_guard
```

Return:

```ts
interface Preview {
  legalNow: boolean;
  reasons: ErrorCode[];

  path: Cell[] | null;
  destination: Cell | null;

  earliestMoveAt: number;
  earliestActionAt: number;

  distanceSquared: number | null;
  los: boolean | null;
  cover: boolean | null;
  arc: "front" | "side" | "rear" | null;

  predictedImpactAt: number | null;
  predictedDamage: number | null;
  predictedBreak: number | null;

  footprint: Cell[];
}
```

Prediction assumes all other positions, statuses, and terrain remain frozen at their current values.

`predictedImpactAt` is populated only for currently legal skill starts.

No preview mutation, RNG consumption, or hidden AI progression is permitted.

## 18.7 Assertion commands

For deterministic test scripts:

```text
assert tick == 20
assert phase == paused
assert ren.hp >= 100
assert enemy_guard.broken == true
assert enemy_guard.energy == 40
assert metrics.enemyBreaks >= 1
assert outcome == victory
```

Grammar:

```ebnf
assert_command =
  "assert", field_path, comparator, literal ;

comparator =
  "==" | "!=" | "<" | "<=" | ">" | ">=" ;
```

Supported field roots:

```text
tick
phase
outcome
metrics
unit_id
```

Unit aliases resolve to unit runtime fields.

Additional derived unit assertions:

```text
alive
broken
casting
queueLength
```

`outcome` resolves to `"victory"`, `"defeat"`, or `"none"`.

Nested paths use `.` and no array indexing.

Numeric relational operators require numbers. Equality uses strict type-aware equality.

---

# 19. CLI and session lifecycle

## 19.1 Build

The standalone CLI entry point is:

```text
tools/combat-cli.ts
```

Bundle as a Node-compatible ESM file:

```text
dist/combat-cli.mjs
```

The CLI must not depend on `tsx`.

## 19.2 Subcommands

```text
node dist/combat-cli.mjs validate \
  --scenario scenario.json \
  --tuning tuning.json

node dist/combat-cli.mjs init \
  --scenario scenario.json \
  --tuning tuning.json \
  --out session.json

node dist/combat-cli.mjs observe \
  --session session.json \
  --format compact

node dist/combat-cli.mjs exec \
  --session session.json \
  --command "order ren flank enemy_guard left"

node dist/combat-cli.mjs advance \
  --session session.json \
  --duration 2s \
  --on enemy_cast,break

node dist/combat-cli.mjs reset \
  --session session.json

node dist/combat-cli.mjs run \
  --scenario scenario.json \
  --tuning tuning.json \
  --script strategy.txt \
  --replay run.replay.json

node dist/combat-cli.mjs export-replay \
  --session session.json \
  --out run.replay.json

node dist/combat-cli.mjs verify \
  --replay run.replay.json

node dist/combat-cli.mjs baseline \
  --scenario scenario.json \
  --tuning tuning.json \
  --policy spam

node dist/combat-cli.mjs serve \
  --scenario scenario.json \
  --tuning tuning.json
```

Line continuations above are illustrative. The CLI receives normal argument arrays.

## 19.3 Session persistence

```ts
interface SessionFile {
  format: "robot-rpg-session";
  version: 2;

  tuning: Tuning;
  scenario: Scenario;

  replay: Replay;
  snapshot: Snapshot;
}
```

Loading a session:

1. Validate embedded configuration.
2. Reconstruct the session by replay.
3. Compare the reconstructed boundary snapshot with the stored snapshot.
4. Reject divergence.

Write modified sessions atomically using a temporary adjacent file followed by replacement.

Do not silently load changed external JSON into an existing session.

A new configuration requires a new session.

## 19.4 Execution behavior

- `validate` loads both files and returns errors and warnings.
- `init` creates a fresh paused session.
- `observe` never writes the session.
- `exec` runs one DSL command.
- `advance` is a convenience wrapper for its DSL equivalent.
- `reset` rebuilds from embedded configurations and clears replay history.
- `run` starts a fresh session and executes the supplied script.
- `verify` reconstructs a recorded playthrough.
- `baseline` runs an automated policy to terminal state.
- `serve` maintains an in-memory, paused-between-requests session.

`--format` accepts:

```text
compact
json
full
```

Default is `compact` for interactive CLI and `json` for `serve`.

## 19.5 Batch scripts

Text script example:

```text
# Establish the frontline.
plan kurumi draw enemy_guard

# Establish Ren's route.
order ren move @west_route
then ren flank enemy_guard either

# Prepare coordinated Break.
order manami cast E enemy_guard hold
order simone cast F enemy_guard hold

advance 1.0s on enemy_cast
observe compact

advance 1.5s on enemy_broken
observe compact
```

A script ends when:

- All commands complete.
- An assertion fails.
- A command fails.
- Terminal state is reached and another mutating command is requested.

A script reaching its end while paused is a valid incomplete playthrough. Return `completed: false`.

Read-only commands remain valid after terminal state.

## 19.6 JSON batch format

```json
{
  "format": "robot-rpg-script",
  "version": 2,
  "commands": [
    "plan kurumi draw enemy_guard",
    "order ren flank enemy_guard left",
    "order manami cast E enemy_guard hold",
    "advance 1.5s on enemy_cast,break",
    "observe json"
  ]
}
```

A `.json` script must follow that schema.

All other script filenames use the text DSL.

## 19.7 MCP-style line protocol

`serve` consumes one JSON request per input line and emits one JSON response per request.

```json
{
  "id": 1,
  "method": "execute",
  "params": {
    "commands": [
      "order ren flank enemy_guard either",
      "advance 1s"
    ],
    "format": "json"
  }
}
```

Supported methods:

```text
observe
execute
preview
reset
exportReplay
```

Parameters:

```ts
type Request =
  | {
      id: number | string;
      method: "observe";
      params: { format?: OutputFormat };
    }
  | {
      id: number | string;
      method: "execute";
      params: {
        commands: string[];
        format?: OutputFormat;
      };
    }
  | {
      id: number | string;
      method: "preview";
      params: { command: string };
    }
  | {
      id: number | string;
      method: "reset";
      params: {};
    }
  | {
      id: number | string;
      method: "exportReplay";
      params: {};
    };
```

Commands execute sequentially.

Stop at the first command error. Earlier successful commands remain applied.

Response:

```ts
interface RPCResponse {
  id: number | string;
  ok: boolean;
  result: unknown | null;
  error: CommandError | null;
}
```

No unsolicited simulation advancement is allowed.

---

# 20. Validation and error contract

## 20.1 Errors

```ts
interface CommandError {
  code: ErrorCode;
  message: string;
  commandIndex: number | null;
  line: number | null;
  path: string | null;
}
```

`line` uses one-based source lines.

`commandIndex` uses zero-based parsed command positions.

`path` is a JSON Pointer for configuration errors.

## 20.2 Required error codes

| Code | Meaning |
|---|---|
| `E_PARSE` | Invalid text or grammar |
| `E_JSON` | Invalid JSON |
| `E_VERSION` | Unsupported schema, session, or replay version |
| `E_SCHEMA` | Missing or unknown property, wrong type |
| `E_RANGE` | Numeric domain violation |
| `E_DUPLICATE` | Duplicate ID or conflicting declaration |
| `E_REFERENCE` | Invalid referenced ID |
| `E_ACTOR` | Unknown or uncontrollable actor |
| `E_DEAD` | Required actor or target is dead |
| `E_TARGET` | Invalid target type or team |
| `E_SKILL` | Unknown or unowned skill |
| `E_MODE` | Unsupported mode for this instruction |
| `E_BOUNDS` | Cell outside arena |
| `E_BLOCKED` | Statically obstructed destination |
| `E_OCCUPIED` | Immediate Vault destination occupied |
| `E_DISTANCE` | Outside required range |
| `E_LOS` | Required LOS blocked |
| `E_ENERGY` | Insufficient Energy |
| `E_COOLDOWN` | Skill cooldown active |
| `E_BUSY` | Active cast or recovery |
| `E_BROKEN` | Actor is Broken |
| `E_QUEUE_FULL` | Queue would exceed 32 entries |
| `E_DURATION` | Invalid time syntax or duration |
| `E_PHASE` | Command unavailable in current phase |
| `E_TERMINAL` | Attempted terminal-state mutation |
| `E_ASSERT` | Assertion failure |
| `E_IO` | File access failure |
| `E_REPLAY` | Replay divergence or corruption |
| `E_INTERNAL` | Broken simulation invariant |

## 20.3 Validation order

For player commands, return the first applicable error:

1. Grammar.
2. Phase.
3. Actor existence and controllability.
4. Actor alive.
5. Skill ownership.
6. Target identity and type.
7. Target alive.
8. Bounds and static geometry.
9. Mode compatibility.
10. Queue capacity.
11. Immediate start conditions, when applicable.

For immediate skill starts, use this order:

```text
Broken
Busy
Cooldown
Energy
Distance
LOS
Destination occupancy
```

A rejected individual command must perform zero mutation.

Deferred orders may wait for legal geometry, cooldown, or resources. They still reject malformed or permanently invalid references.

## 20.4 Process exit codes

| Exit | Meaning |
|---:|---|
| 0 | Successful operation, including a valid simulated defeat |
| 1 | Internal invariant failure |
| 2 | Invalid arguments, configuration, or DSL |
| 3 | Assertion failure |
| 4 | Replay mismatch |
| 5 | Filesystem failure |

---

# 21. Complete observation contract

## 21.1 Authoritative state

```ts
interface CastState {
  skillId: SkillId;
  startAt: number;
  resolveAt: number;

  targetId: string | null;
  center: Cell | null;

  origin: Cell;
  facing: Facing;
}

interface RuntimeUnit {
  id: string;
  archetype: Archetype;
  team: "ally" | "enemy";

  alive: boolean;

  x: number;
  z: number;
  facing: Facing;

  hp: number;
  maxHp: number;

  energy: number;
  maxEnergy: number;
  energyRegen: number;

  breakValue: number;
  maxBreak: number;
  breakDuration: number;
  brokenUntil: number;
  lastBreakAt: number | null;

  stride: number;
  frontDamagePct: number;

  auto: AutoTuning;
  skills: SkillId[];

  moveReadyAt: number;
  actionReadyAt: number;
  autoReadyAt: number;

  cooldowns: Partial<Record<SkillId, number>>;

  cast: CastState | null;

  statuses: Status[];

  queue: Order[];

  autoMode: "free" | "off" | "focus";
  focusId: string | null;

  blockedTicks: number;

  aggroTargetId: string | null;

  threat: Partial<Record<AllyId, number>>;
}

interface RuntimeObstacle extends ObstacleConfig {
  hp: number | null;
  destroyed: boolean;
}

interface Outcome {
  result: "victory" | "defeat";
  reason:
    | "eliminated"
    | "required_ally_dead"
    | "insufficient_survivors"
    | "timeout";

  atTick: number;
  rank: "S" | "A" | "B" | "C" | "F";
}

interface Snapshot {
  schemaVersion: 2;
  ruleset: "tactical-v2";

  tick: number;
  phase: Phase;

  units: RuntimeUnit[];
  obstacles: RuntimeObstacle[];

  metrics: Metrics;
  outcome: Outcome | null;
}
```

All allied units have `aggroTargetId: null` and `threat: {}`.

Enemy units have `queue: []`, `autoMode: "free"`, and `focusId: null`.

Cooldown records contain exactly the unit's owned skills.

Runtime arrays are canonically sorted.

## 21.2 Derived tactical observation

```ts
interface SkillObservation {
  skillId: SkillId;

  energyCost: number;
  cooldownRemaining: number;

  energyReady: boolean;
  cooldownReady: boolean;
  actionReady: boolean;

  earliestCooldownTick: number;
  energyDeficit: number;

  readyExceptTarget: boolean;
}

interface UnitObservation {
  id: string;

  broken: boolean;
  brokenRemaining: number;

  actionRemaining: number;
  moveRemaining: number;
  autoRemaining: number;

  nextBreakDecayAt: number | null;

  skillStates: SkillObservation[];

  occupiedZones: string[];

  nextPath: Cell[] | null;
  nextGoal: Cell | null;

  nextEnemyDecision: EnemyDecisionPreview | null;
}

interface Relation {
  from: string;
  to: string;

  dx: number;
  dz: number;
  distanceSquared: number;
  manhattan: number;

  los: boolean;
  meleeAdjacent: boolean;
  targetCovered: boolean;

  attackerArc: "front" | "side" | "rear";
  rearSide: "left" | "right" | "center" | null;

  autoLegal: boolean;

  legalSkillIds: SkillId[];
}

interface EnemyDecisionPreview {
  targetId: string | null;

  action:
    | "cast"
    | "approach"
    | "hold"
    | "locked"
    | "broken";

  skillId: SkillId | null;
  destination: Cell | null;

  scores: Partial<Record<AllyId, number>>;
}

interface Observation {
  snapshot: Snapshot;

  scenario: Scenario;
  tuning: Tuning;

  timeRemainingTicks: number;
  nextResourcePulseAt: number;

  units: UnitObservation[];
  relations: Relation[];

  telegraphs: Telegraph[];

  events: CombatEvent[];

  warnings: string[];
}
```

Derived fields:

```ts
remaining = Math.max(0, readyAt - tick);
```

```ts
nextResourcePulseAt =
  (Math.floor(tick / resourcePulseTicks) + 1) *
  resourcePulseTicks;
```

For an unbroken unit with positive Break:

```ts
nextBreakDecayAt = Math.max(
  tick + 1,
  lastBreakAt + breakQuietTicks
);
```

Otherwise `null`.

Generate relations for every ordered pair of distinct living units.

`legalSkillIds` includes owned unit-targeted skills that can start against that specific unit at the current boundary. Exclude self-centered and ground-targeted skills.

`autoLegal` is geometry and faction legality only. Timers remain independently observable.

`nextPath` and `nextGoal` use the current decision's movement predicate and existing occupancy, ignoring future changes.

`nextEnemyDecision` is a pure preview of what the enemy would choose assuming no intervening allied action.

## 21.3 Event schema

```ts
type EventType =
  | "move"
  | "vault"
  | "cast_start"
  | "cast_impact"
  | "interrupt"
  | "fizzle"
  | "auto_commit"
  | "damage"
  | "heal"
  | "energy"
  | "break_gain"
  | "broken"
  | "recover"
  | "status_apply"
  | "status_expire"
  | "obstacle_damage"
  | "obstacle_destroy"
  | "death"
  | "order_done"
  | "order_failed"
  | "outcome";

interface CombatEvent {
  tick: number;
  sequence: number;
  type: EventType;

  actorId: string | null;
  targetId: string | null;
  skillId: SkillId | null;

  amount: number | null;

  from: Cell | null;
  to: Cell | null;

  detail: string | null;
}
```

`sequence` is zero-based across events emitted during the same executing tick.

Use `null` for irrelevant fields.

`amount` means:

| Event | Value |
|---|---|
| `damage` | Actual HP removed |
| `heal` | Actual HP restored |
| `energy` | Signed effective Energy change |
| `break_gain` | Accepted Break |
| `obstacle_damage` | Actual obstacle HP removed |

`detail` semantics:

- `interrupt`: `break`, `death`, or `cancel`.
- `fizzle`: applicable validation error code.
- `damage`: `auto`, `skill`, `rear`, or `rear_broken`. Use `rear` variants only for actual applied rear bonuses.
- `status_apply`, `status_expire`: status kind.
- `order_done`: order kind.
- `order_failed`: error code.
- `recover`: `natural` or `relay`.
- `outcome`: outcome reason.

For status expiration, the affected unit is `targetId`.

For obstacle events, use the obstacle ID as `targetId`.

Events emitted by immediate paused commands use the current boundary tick and continue that tick's event sequence.

`observe` reports the most recent mutating command's events. `advance` aggregates its entire executed tick range.

## 21.4 Compact text format

`observe compact` is the default agent representation.

It must include:

1. Tick, time, phase, objective, surviving counts.
2. Every living and dead unit.
3. HP, Energy, Break, facing and location.
4. Status durations.
5. Skill cooldowns and Energy costs.
6. Casts and recovery.
7. Current and queued orders.
8. Enemy aggro and threat.
9. Active telegraphs.
10. Obstacles and meaningful terrain changes.
11. Allied-to-enemy distance, LOS, cover, and arc.
12. Relevant recent events.

Example layout:

```text
T=0  TIME=0.0/45.0  PAUSED
OBJ eliminate  ENEMIES=2  ALLIES=4  MIN=3
PULSE=10

ALLY
ren      (-2,-3) N  HP180/180 EN65/100 BR0/80
         move0 act0 auto0 free
         Q20:0 E15:0 F40:0 queue=[]

kurumi   (0,-2) N   HP300/300 EN70/100 BR0/120
         move0 act0 auto0 free
         Q15:0 E25:0 F30:0 queue=[]

manami   (2,-4) N   HP145/145 EN70/100 BR0/70
         move0 act0 auto0 free
         Q25:0 E25:0 F40:0 queue=[]

simone   (0,-4) N   HP155/155 EN80/100 BR0/75
         move0 act0 auto0 free
         Q25:0 E25:0 F20:0 queue=[]

ENEMY
enemy_guard sentinel (0,2) S
  HP540/540 EN70/100 BR0/110 armor55
  aggro=- threat={kurumi:0,manami:0,ren:0,simone:0}
  quake45:0 hammer30:0

enemy_gun mortar (3,5) S
  HP235/235 EN60/100 BR0/75
  aggro=- threat={kurumi:0,manami:0,ren:0,simone:0}
  shell35:0

TELEGRAPHS none

TERRAIN
west_wall high x[-4,-4] z[-1,2] permanent
east_cover low x[3,4] z[0,0] HP60/60

RELATIONS
ren>enemy_guard d2=29 LOS=1 cover=0 arc=front
kurumi>enemy_guard d2=16 LOS=1 cover=0 arc=front

EVENTS none
```

The relation lines above illustrate the format. The implementation emits every living allied-to-enemy pair.

Skill notation:

```text
Q20:7
```

means:

```text
Q costs 20 EN, cooldown remaining 7 ticks.
```

When an actor lacks sufficient Energy, append `!`.

Example:

```text
F40!:0
```

Use compact text for repeated observation.

`observe full` additionally emits complete static unit definitions, skill definitions, anchors, zones, map, and all derived relations.

`observe json` returns the complete `Observation` structure.

## 21.5 ASCII map

```text
inspect map
```

Map symbols:

| Symbol | Meaning |
|---|---|
| `.` | Empty |
| `#` | High obstacle |
| `=` | Low obstacle |
| `R` | Ren |
| `K` | Kurumi |
| `M` | Manami |
| `S` | Simone |
| `G` | Sentinel |
| `A` | Mortar |
| `H` | Hound |
| `!` | Empty cell inside an enemy impact footprint |

Draw highest `z` first and lowest `x` first.

Symbol precedence:

```text
unit > obstacle > telegraph > empty
```

Include coordinates and an enemy ID legend whenever multiple enemies share a symbol.

---

# 22. Deterministic replay

## 22.1 Replay format

Record normalized commands and exact execution boundaries.

```ts
interface Replay {
  format: "robot-rpg-replay";
  version: 2;
  ruleset: "tactical-v2";

  tuning: Tuning;
  scenario: Scenario;

  operations: ReplayOperation[];

  finalSnapshot: Snapshot;
}

type ReplayOperation =
  | {
      kind: "control";
      tick: number;
      command: ControlCommand;
    }
  | {
      kind: "advance";
      tick: number;
      ticks: number;
      expectedEvents: CombatEvent[];
      expectedSnapshot: Snapshot;
    };
```

`ControlCommand` contains fully expanded canonical control mutations:

```ts
type ControlCommand =
  | {
      kind: "replace" | "append";
      actorId: AllyId;
      orders: Order[];
    }
  | {
      kind: "auto";
      actorId: AllyId;
      mode: "free" | "off" | "focus";
      targetId: string | null;
    }
  | {
      kind: "stop" | "cancel";
      actorId: AllyId;
    };
```

Macros are recorded as normalized replacement orders.

Anchors are recorded as resolved coordinates.

Slots are recorded as canonical skill IDs.

Observe, preview, inspect, and assertions are excluded from replay.

Rejected commands are excluded.

An advance interrupted by an automatic pause records the actual number of executed ticks.

## 22.2 Canonical serialization

For equality:

1. Recursively sort object keys by ascending ASCII order.
2. Preserve array order.
3. Reject undefined, nonfinite numbers, functions, and unsupported values.
4. Serialize to JSON with no whitespace.
5. Compare serialized strings exactly.

No checksum collision is accepted in place of actual state equality.

## 22.3 Verification

For each replay:

1. Validate format and version.
2. Validate embedded configurations.
3. Construct fresh paused simulation.
4. For each operation, verify current tick equals recorded tick.
5. Apply normalized control operations.
6. Execute recorded advancement counts.
7. Compare emitted events.
8. Compare canonical boundary snapshots.
9. Compare final snapshot.

Return:

```ts
interface VerificationResult {
  ok: boolean;
  operationsVerified: number;
  ticksVerified: number;

  firstMismatch: {
    operation: number;
    tick: number;
    path: string;
    expected: unknown;
    actual: unknown;
  } | null;
}
```

Report the first difference in canonical traversal order.

## 22.4 Browser compatibility

Expose the following handle:

```ts
window.__ROBOT_RPG__ = {
  version: "2.0.0",

  pause(): void,
  resume(): void,

  reset(): void,

  observe(): Observation,
  snapshot(): Snapshot,

  execute(command: string): CommandResult,
  executeBatch(commands: string[]): CommandResult[],

  advance(ticks: number, stop?: StopCondition[]): AdvanceResult,

  exportReplay(): Replay,
  verifyReplay(replay: Replay): VerificationResult
};
```

The browser records human input through the same normalized command representation.

For live play, record a contiguous run of ticks as one advancement segment whenever:

- A control command is submitted.
- Tactical pause occurs.
- Terminal state occurs.
- The replay is exported.
- The segment reaches 100 ticks.

Replay checkpoint snapshots normalize transient `"live"` phase to `"paused"` at the segment boundary. Terminal phases are preserved.

The authoritative combat state and resulting event stream must otherwise match exactly.

Browser replay verification must run in an isolated simulation and must not alter the active battle.

---

# 23. Automated balance baselines

## 23.1 Purpose

The CLI must distinguish:

- Encounters that win through passive automatic behavior.
- Encounters beaten by indiscriminate skill usage.
- Encounters that reward deliberate tactics.
- Encounters where no verified winning strategy has yet been found.

A finite collection of unsuccessful policies cannot prove mathematical unwinnability. Report that distinction explicitly.

## 23.2 Common policy execution

Every policy:

1. Starts with a fresh simulation from the supplied configs.
2. Runs a policy decision at each eligible boundary.
3. Submits ordinary control commands only.
4. Executes one tick.
5. Repeats until terminal.

No baseline may mutate simulation state directly.

Select an ally's nearest enemy by:

1. Squared distance.
2. Lowest current HP.
3. Ascending ID.

## 23.3 `idle`

```text
--policy idle
```

Issue no orders.

All pilots use default free automatic targeting.

This checks whether the battle can win without input.

## 23.4 `rush`

```text
--policy rush
```

At boundaries divisible by `10`:

- Every living ally receives an `engage` order targeting its nearest enemy.

No manual skills.

This measures whether basic movement and automatic attacks are sufficient.

## 23.5 `spam`

```text
--policy spam
```

At every boundary where an ally is alive, unbroken, action-ready, and not casting:

1. Select nearest enemy.
2. Evaluate owned skills in Q, E, F slot order.
3. Choose the first immediately legal skill according to the targeting rules below.
4. If none is legal, issue `engage` against the nearest enemy.

Targeting rules:

| Skill | Selection |
|---|---|
| Offensive unit skill | Nearest enemy |
| Offensive ground skill | Nearest enemy's current cell |
| Challenge | Nearest enemy |
| Bulwark | Self |
| Vault | Skip |
| Mend | Living ally with lowest HP percentage, only if below 80% |
| Relay | Other living ally with lowest Energy, only if Energy ≤ 40 |
| Expose | Nearest enemy |

Resolve equal HP percentages using exact cross multiplication, then ascending ID.

Resolve equal Energy using ascending ID.

Use `now` for immediate casts.

This policy does not:

- Plan around Break timing.
- Reserve Energy deliberately.
- Flank intentionally.
- Evade telegraphs.
- Coordinate attacks between pilots.

## 23.6 Reference strategy

```text
--policy script --script reference.txt
```

Execute an authored DSL script with no simulation privileges.

The script must reach terminal state to qualify as a certification run.

## 23.7 Ablations

Support:

```text
--disable-skills ally_ren
--disable-skills ally_kurumi
--disable-skills ally_manami
--disable-skills ally_simone
--disable-all-skills
```

For an ablated ally:

- Replace each manual cast order with a one-tick wait.
- Preserve movement, automatic attacks, and other orders.
- Expand macros before applying ablation.
- Skip the ablated pilot's `now` start validation when performing this transformation.
- Preserve all other input timing.

Record the ablation configuration in the baseline report.

Ablation is performed by the control adapter, leaving the simulation rules unchanged.

## 23.8 Baseline result

```ts
interface BaselineReport {
  policy: "idle" | "rush" | "spam" | "script";

  disabledSkills: AllyId[];

  outcome: Outcome | null;

  elapsedTicks: number;
  survivingAllies: number;
  survivingEnemies: number;

  remainingAlliedHp: number;
  remainingEnemyHp: number;

  alliedSkillDamagePct: number;

  metrics: Metrics;

  completed: boolean;
  replayVerified: boolean;
}
```

Calculate:

```ts
alliedSkillDamagePct =
  alliedDamage === 0
    ? 0
    : floor(100 * alliedSkillDamage / alliedDamage);
```

## 23.9 Phase 4 certification gates

The first human-playtest scenario is certified only when all mandatory conditions pass.

| Gate | Requirement |
|---|---|
| Configuration | Valid with no fatal errors |
| Determinism | Reference replay verifies exactly |
| Passive resistance | `idle` loses |
| Auto resistance | `rush` loses |
| Skill-spam resistance | `spam` loses |
| Winnability | At least one verified reference victory |
| Survival | Reference victory preserves all four pilots |
| Skill emphasis | Reference allied skill damage ≥ 70% |
| Break relevance | At least one enemy Break |
| Attacker relevance | At least one Ren rear skill hit |
| Defender relevance | At least one successful Challenge or Bulwark |
| Ranged relevance | Manami contributes at least 15% of allied damage |
| Support relevance | At least one effective Mend, Relay, or Expose-amplified damage packet |
| Duration | Reference victory between 150 and 400 ticks inclusive |
| Robustness | A second distinct winning command sequence verifies |

Two winning sequences are distinct when at least one pilot's normalized cast target, skill choice, movement destination, or cast-start tick differs.

Effective support contribution is established through event inspection and damage modifier records. The implementation must expose the applied modifier values in detailed damage inspection if requested.

Additional recommended diagnostic:

- At least two individual pilot skill ablations should cause defeat or reduce the reference rank by at least one grade.

Ablations are evidence of role dependence. They are not a mathematical proof that alternative strategies cannot compensate.

## 23.10 Classification

| Condition | Classification |
|---|---|
| Idle, rush, or spam wins | `too_easy` |
| No verified reference victory | `no_verified_solution` |
| Reference wins but mandatory tactical or robustness gates fail | `needs_tuning` |
| All mandatory gates pass | `human_playtest_ready` |

Do not label an encounter conclusively unwinnable unless an exhaustive reachable-state analysis proves it.

---

# 24. Human control mapping

The browser controls are an adapter over the same command system.

| Input | Behavior |
|---|---|
| `SPACE` / `TAB` | Toggle tactical pause |
| `1` | Select Ren |
| `2` | Select Kurumi |
| `3` | Select Manami |
| `4` | Select Simone |
| Right-click ground | Replace with move |
| Right-click enemy | Replace with engage |
| `Q` / `E` / `F` | Select corresponding skill |
| Left-click target | Submit selected skill |
| `SHIFT` + order | Append instead of replace |
| `ESC` | Clear targeting selection |
| `X` | Stop selected pilot |
| `SHIFT+X` | Cancel selected pilot |
| `R` | Restart current scenario |
| `WASD` / arrows | Camera movement only |

A human-issued targeted skill defaults to:

- `hold` if currently within launch geometry.
- `seek` if outside geometry and the skill supports seeking.
- `hold` for Vault and self-centered skills.

Target previews use the shared `preview` implementation.

Camera movement, rendering interpolation, selection, targeting cursor position, and visual effects never enter authoritative replay state.

---

# 25. Deterministic invariants

Run invariant checks after scenario initialization, after each successful immediate control mutation, and after every completed tick in development and test builds.

## I-01 — Integer state

Every authoritative numeric field must be a finite safe integer.

## I-02 — Health bounds

```ts
0 <= hp && hp <= maxHp
alive === (hp > 0)
```

## I-03 — Energy bounds

```ts
0 <= energy && energy <= maxEnergy
```

## I-04 — Break consistency

For living units:

```ts
brokenUntil > tick
  ? breakValue === maxBreak
  : breakValue < maxBreak
```

## I-05 — Unique living occupancy

No pair of living units shares a cell.

## I-06 — Legal position

Every living unit occupies a statically walkable in-bounds cell.

## I-07 — Cast consistency

Every active cast satisfies:

```ts
alive &&
brokenUntil === 0 &&
resolveAt >= tick &&
actionReadyAt >= resolveAt + 1
```

## I-08 — Valid ownership

Every queued skill, cooldown key, and active cast belongs to the owning unit.

## I-09 — Status uniqueness

At most one active status of each kind exists on a unit.

Every active status has:

```ts
until > tick
```

## I-10 — Dead-unit inactivity

Dead units have no cast, queue, Broken state, or statuses.

## I-11 — Obstacle consistency

For destructible obstacles:

```ts
0 <= hp && hp <= maxHp
destroyed === (hp === 0)
```

For indestructible obstacles:

```ts
hp === null
destroyed === false
```

## I-12 — Queue capacity

```ts
queue.length <= 32
```

## I-13 — Threat validity

Threat entries reference living allies and remain within 0–1,000,000.

## I-14 — Metric conservation

```ts
alliedDamage === alliedAutoDamage + alliedSkillDamage
```

The same conservation applies independently to each unit.

## I-15 — Phase consistency

```ts
outcome === null
  ? phase === "paused" || phase === "live"
  : phase === outcome.result
```

## I-16 — Pause purity

Repeated calls to observation, preview, map inspection, and rejected commands leave the authoritative snapshot unchanged.

## I-17 — Replay equivalence

Equivalent normalized input sequences produce identical canonical snapshots and event sequences at every common boundary.

---

# 26. Implementor acceptance tests

Use canonical defaults unless a test explicitly overrides them.

Geometry and effect tests may directly exercise exported pure functions.

Integration tests must use the real tick pipeline.

For isolated integration fixtures:

- Include exactly four pilots.
- Place uninvolved pilots on distinct remote cells.
- Disable their automatic attacks.
- Give uninvolved enemy units `actionReadyAt`, `autoReadyAt`, and `moveReadyAt` of `1000` where necessary.
- Use an arena large enough for all stated positions.
- Set the objective time limit to `1000` and minimum survivors to `1`.
- Use one living enemy whenever terminal-state prevention is required.

These fixture conditions are test setup only.

## Geometry and movement

### AT-01 — Arena boundaries

Arena:

```text
x[-17,17], z[-13,13]
```

Expected:

```text
(17,13)   legal
(-17,-13) legal
(18,0)    illegal
(0,-14)   illegal
```

### AT-02 — Squared range

From `(0,0)` with range `5`:

```text
(3,4)  legal
(4,4)  illegal
(0,-5) legal
```

### AT-03 — Diagonal melee

Actor `(0,0)`, target `(1,1)`.

Without obstacles, melee reach `1` is legal.

Add a low obstacle at `(1,0)`.

Expected melee legality becomes false because the segment touches its corner.

### AT-04 — High versus low LOS

Source `(-2,0)`, target `(2,0)`, obstacle `(0,0)`.

```text
high → LOS false
low  → LOS true
```

### AT-05 — Directional cover

Low obstacle at `(0,0)`.

Defender `(1,0)`.

```text
Attacker (-3,0) → covered
Attacker (3,0)  → uncovered
```

Move defender to `(2,0)`.

Attacker `(-3,0)` now grants no cover because defender is not adjacent.

### AT-06 — Rear classification

Defender `(0,0)` facing N.

| Attacker | Expected |
|---|---|
| `(0,1)` | Front |
| `(1,1)` | Front |
| `(1,0)` | Side |
| `(0,-1)` | Rear-center |
| `(-1,-1)` | Rear-left |
| `(1,-1)` | Rear-right |

### AT-07 — Facing quantization

From `(0,0)`:

```text
(1,3) → N
(2,3) → NE
(3,1) → E
(-3,-1) → W
(-2,-3) → SW
```

### AT-08 — BFS tie resolution

Start `(0,0)`, destination `(1,1)`.

No obstacles.

Expected path:

```text
(0,0) → (0,1) → (1,1)
```

### AT-09 — Obstacle detour

Start `(0,0)`, destination `(2,0)`.

Obstacle `(1,0)`.

Expected path:

```text
(0,0)
(0,1)
(1,1)
(2,1)
(2,0)
```

### AT-10 — Stride timing

Ren at `(0,0)`, destination `(0,4)`, stride `2`.

After:

| Boundary | Position |
|---:|---|
| 0 | `(0,0)` |
| 1 | `(0,1)` |
| 2 | `(0,1)` |
| 3 | `(0,2)` |
| 5 | `(0,3)` |
| 7 | `(0,4)` |

### AT-11 — Contested movement

Kurumi at `(-1,0)`, Ren at `(1,0)`.

Both request `(0,0)` during tick `0`.

Equal `blockedTicks`.

Expected:

```text
Kurumi → (0,0)
Ren    → (1,0)
Ren.blockedTicks = 1
```

### AT-12 — No swaps

Ren at `(0,0)` and Kurumi at `(1,0)`.

Block every neighboring cell except the two occupied cells.

Order each to the other's position.

After five ticks:

```text
Both positions unchanged.
No overlapping occupancy.
```

### AT-13 — Vault crossing

Ren `(0,0)`, low obstacle `(1,0)`, destination `(3,0)`.

Commit Vault at tick `0`.

After `advance 1t`:

```text
Ren.position = (3,0)
Ren.energy = 50
Ren.cooldowns.ren_vault = 35
Ren.actionReadyAt = 2
```

Change the obstacle to high.

Immediate `now` Vault must return `E_LOS` with no mutation.

---

## Resources and skill timing

### AT-14 — Energy pulse

Ren starts at 65 EN with no actions.

```text
Boundary 9  → 65
Boundary 10 → 71
Boundary 20 → 77
Boundary 60 → 100
```

### AT-15 — Energy saturation

Simone starts at 98 EN.

At boundary `10`, expected Energy is exactly `100`.

### AT-16 — Skill commitment

Ren has 65 EN and a legal Arc Cut target.

Submit:

```text
order ren cast Q enemy_guard now
advance 1t
```

Expected boundary `1`:

```text
energy = 45
cast.skillId = ren_cut
cast.startAt = 0
cast.resolveAt = 2
cooldowns.ren_cut = 20
actionReadyAt = 5
```

### AT-17 — Exact impact boundary

Continue AT-16.

At boundary `2`, target HP remains unchanged.

At boundary `3`, Arc Cut damage has resolved and Ren's cast is null.

### AT-18 — Cooldown boundary

Ren starts Arc Cut at tick `0`.

At boundary `19`, immediate Arc Cut returns `E_COOLDOWN`.

At boundary `20`, it is cooldown-ready.

### AT-19 — Insufficient Energy

Set Ren Energy to `19`.

Attempt Arc Cut against a legal adjacent enemy.

Expected:

```text
E_ENERGY
energy remains 19
queue unchanged
cooldowns unchanged
```

### AT-20 — Interrupted cost retention

Start Sever at tick `0`.

Apply enough Break during tick `1` to Break Ren.

Expected:

```text
cast = null
energy = 25
cooldowns.ren_sever = 50
actionReadyAt = 9
```

No Sever damage occurs during tick `4`.

---

## Damage and Break

### AT-21 — Frontal plating

Direct or melee base damage `46` against unbroken frontal Sentinel:

```text
floor(46 × 55 / 100) = 25
```

Expected HP damage is `25`.

### AT-22 — Cover and plating multiplication

Direct base damage `46`, ordinary non-piercing attack, frontal Sentinel in cover:

```text
floor(46 × 0.55 × 0.60) = 15
```

Expected damage is `15`.

### AT-23 — Rail Lance ignores low cover

Rail Lance against the same target:

```text
floor(46 × 0.55) = 25
```

Expected damage is `25`.

### AT-24 — No intermediate rounding

Base damage `46`, frontal armor `55%`, cover `60%`, Expose `125%`:

```text
floor(46 × 0.55 × 0.60 × 1.25) = 18
```

Expected damage is `18`.

### AT-25 — Minimum positive damage

A base damage `1` packet with armor `55%`, cover `60%`, and Brace `55%` deals exactly `1`.

A base damage `0` packet deals exactly `0`.

### AT-26 — Rear Arc Cut

Ren attacks a north-facing target from `(0,-1)` relative to it.

Expected:

```text
damage = 64
break = 12
```

### AT-27 — Broken rear Sever

Broken enemy, rear Sever, no Expose.

Expected:

```text
damage = 150
acceptedBreak = 0
```

### AT-28 — Broken and Exposed rear Sever

Expected:

```text
floor((55 + 45) × 1.50 × 1.25) = 187
```

### AT-29 — Break threshold

Sentinel:

```text
breakValue = 68
maxBreak = 110
```

Receive 42 BR during tick `7`.

Expected:

```text
breakValue = 110
brokenUntil = 34
acceptedBreak = 42
```

At boundary `33`, still Broken.

At boundary `34`:

```text
breakValue = 0
brokenUntil = 0
lastBreakAt = null
```

### AT-30 — Break overfill

Sentinel starts at 100 BR.

Receive 50 BR.

Expected:

```text
acceptedBreak = 10
breakValue = 110
```

No carry-over after recovery.

### AT-31 — Break decay

Receive 42 BR at tick `5`.

Expect:

```text
boundary 24 → 42
boundary 25 → 40
boundary 26 → 38
boundary 45 → 0
```

### AT-32 — Break-causing hit

An unarmored target at `maxBreak - 1` receives:

```text
damage = 40
break = 1
```

Expected HP reduction is `40`.

An immediately subsequent base-40 hit deals `60`.

### AT-33 — Coordinated impact priority

Construct a Sentinel with:

```text
HP = 540
BR = 18
Facing = S
```

Schedule the following impacts for the same tick:

- Simone Expose.
- Manami Spike from its front.
- Kurumi Ram from its front.
- Ren Sever from its rear.

Expected calculations:

```text
Spike = floor(12 × 0.55 × 1.25) = 8
BR = 18 + 42 = 60

Ram = floor(18 × 0.55 × 1.25) = 12
BR = 60 + 50 = 110
Sentinel becomes Broken.

Sever = floor(100 × 1.25 × 1.50) = 187
```

Final state:

```text
HP = 540 - 8 - 12 - 187 = 333
BR = 110
Broken = true
```

### AT-34 — Last-tick interrupt

Sentinel Hammer is scheduled to resolve during tick `11`.

Manami Spike is also scheduled for tick `11`.

Sentinel starts the tick at 68 BR.

Expected:

- Spike resolves first.
- Sentinel enters Broken.
- Hammer is interrupted.
- No Hammer damage occurs.
- `enemyCastsInterruptedByBreak` increments by one.

### AT-35 — Brace refresh

Brace applied at tick `5` with duration `25`.

Existing expiration is `30`.

Reapply at tick `10` with duration `26`.

New expiration is `36`.

Reapply at tick `15` with duration `5`.

Expiration remains `36`.

### AT-36 — Brace mitigation

Hammer base damage `58` against a Braced ally.

Expected:

```text
HP damage = floor(58 × 0.55) = 31
Break = 38
```

### AT-37 — Relay recovery

Ren:

```text
energy = 80
brokenUntil = 40
breakValue = 80
```

Relay resolves during tick `12`.

Expected immediately:

```text
energy = 100
breakValue = 0
brokenUntil = 0
lastBreakAt = null
effectiveEnergyGranted = 20
```

No interrupted Ren skill is restored.

### AT-38 — Healing cap

Kurumi has 280/300 HP.

Mend resolves.

Expected:

```text
HP = 300
actualHeal = 20
healingThreat = 10 per living enemy
```

---

## Threat and enemy AI

### AT-39 — Initial aggro

Enemy `(0,0)`.

```text
Kurumi (0,2), threat 0
Ren    (0,4), threat 0
```

With default penalty `6`:

```text
Kurumi score = -12
Ren score = -24
```

Expected target is Kurumi.

### AT-40 — Aggro transfer

Same positions.

Ren deals 20 HP and 10 accepted BR.

Expected:

```text
Ren threat = 40
Ren score = 16
```

Enemy now selects Ren.

### AT-41 — Taunt override

Ren has threat `500`.

Kurumi applies Challenge to a legal noncommitted Sentinel.

Expected:

```text
aggroTargetId = ally_kurumi
Kurumi threat increases by 100
Taunt expiration = t + 35
Brace expiration = t + 25
```

The enemy must face Kurumi.

### AT-42 — Taunt cannot redirect committed attack

Sentinel commits Hammer at `(2,1)`.

Challenge resolves afterward.

Expected:

```text
aggroTargetId = ally_kurumi
cast.center = (2,1)
```

The existing Hammer retains its center and facing lock.

### AT-43 — Sentinel chooses Quake

Two living allies occupy propagated cells within radius `2`.

Sentinel has 70 EN, both skills ready.

Expected:

```text
skillId = sentinel_quake
energy = 25
resolveAt = t + 15
```

### AT-44 — Sentinel chooses Hammer

Only one ally is inside radius `2` and the aggro target is within Hammer range.

Expected:

```text
skillId = sentinel_hammer
energy = 40
resolveAt = t + 11
```

### AT-45 — Mortar ground lock

Mortar commits Shell against ally `(0,0)` at tick `0`.

Move that ally to `(3,0)` before tick `17`.

Assuming no other affected units:

```text
Shell resolves at (0,0).
Original target takes 0 damage.
```

### AT-46 — Hound tracking

Hound commits Rend against an adjacent ally.

Move the target two cardinal cells away before impact.

Expected:

```text
fizzle reason = E_DISTANCE
HP damage = 0
Break = 0
Energy remains spent
```

---

## Obstacles and areas

### AT-47 — Salvo destruction

A 60 HP low obstacle has an occupied cell inside the unobstructed Salvo radius.

After one Salvo:

```text
hp = 0
destroyed = true
```

The occupied cell becomes walkable immediately.

### AT-48 — Blast propagation

Ground impact center `(0,0)`, radius `2`.

High obstacle at `(1,0)`.

Target `(2,0)`.

Expected:

```text
inside radius = true
propagation = false
damage = 0
```

Replace obstacle with low cover.

Expected full configured blast damage.

### AT-49 — No friendly fire

Place Ren and an enemy inside the same Salvo area.

Expected:

```text
Ren HP unchanged.
Enemy receives configured damage and Break.
```

---

## DSL and replay

### AT-50 — Pause purity

Initialize a session.

Call `observe`, `inspect`, and `preview` 100 times.

Expected:

```text
tick = 0
phase = paused
canonical snapshot unchanged
```

### AT-51 — Exact advancement

```text
advance 2.5s
```

Expected:

```text
tick = 25
phase = paused
```

### AT-52 — Invalid duration

```text
advance 0.15s
```

Expected:

```text
E_DURATION
tick unchanged
```

### AT-53 — Conditional pause

Enemy begins a positive-windup attack during tick `0`.

Execute:

```text
advance 5s on enemy_cast
```

Expected:

```text
tick = 1
phase = paused
executedTicks = 1
```

The attack remains observable and unresolved.

### AT-54 — Queue replacement

```text
order ren move 0 1
then ren move 0 2
order ren move 1 0
```

Expected before advancing:

```text
queue.length = 1
queue[0].destination = (1,0)
```

### AT-55 — Queue capacity

Append 32 valid wait orders.

Attempt a 33rd.

Expected:

```text
E_QUEUE_FULL
queue.length = 32
```

### AT-56 — Deferred skill approach

Ren `(0,0)`, stationary enemy `(0,3)`.

Auto off.

```text
order ren cast Q enemy_guard seek
```

Expected:

```text
tick 0 → Ren moves to (0,1)
tick 2 → Ren moves to (0,2)
tick 3 → Arc Cut starts
tick 5 → Arc Cut resolves
```

The cast begins on the next decision tick after reaching legal geometry.

### AT-57 — Wait duration

```text
order ren wait 3t
then ren move 0 1
```

Starting `(0,0)` with no other restrictions:

```text
boundary 3 → position (0,0)
boundary 4 → position (0,1)
```

### AT-58 — Macro equivalence

Run:

```text
plan kurumi draw enemy_guard
```

Separately run its three expanded order commands.

Expected normalized queues and resulting snapshots are identical.

### AT-59 — Replay exactness

Execute an arbitrary legal 100-tick sequence.

Export replay and verify in a fresh simulation.

Expected:

```text
ok = true
ticksVerified = 100
firstMismatch = null
```

### AT-60 — Replay mutation detection

Modify a recorded expected snapshot's HP by `1`.

Expected:

```text
E_REPLAY
firstMismatch.path identifies the modified HP field
```

### AT-61 — Chunk independence

Execute the same initial orders in two sessions.

Session A:

```text
advance 50t
```

Session B:

```text
advance 10t
advance 10t
advance 10t
advance 10t
advance 10t
```

Expected final canonical snapshots are identical.

The concatenated event streams are identical.

### AT-62 — Rejected order atomicity

Start with a pending movement queue.

Submit an illegal immediate skill.

Expected:

- Relevant validation error.
- Original queue preserved.
- Energy preserved.
- All timers preserved.
- Canonical snapshot unchanged.

---

## Outcome and integration

### AT-63 — Final-tick victory

Time limit `20`.

Final enemy dies during tick `19`.

At boundary `20`:

```text
phase = victory
reason = eliminated
```

### AT-64 — Timeout

Time limit `20`.

At least one enemy remains alive after tick `19`.

At boundary `20`:

```text
phase = defeat
reason = timeout
```

### AT-65 — Required survivor priority

Required survivor Ren dies during the same tick the final enemy dies.

Expected:

```text
phase = defeat
reason = required_ally_dead
```

### AT-66 — Terminal immutability

Following victory, attempt:

```text
advance 1t
```

Expected `E_TERMINAL`.

Observation and replay export remain legal.

### AT-67 — Config override

Override one Sentinel:

```json
{
  "maxHp": 700,
  "stride": 5
}
```

Expected:

```text
That Sentinel hp = 700
That Sentinel maxHp = 700
That Sentinel stride = 5
All other Sentinels retain canonical defaults.
```

### AT-68 — Unknown configuration property

Add:

```json
{
  "criticalChance": 10
}
```

to a unit definition.

Expected `E_SCHEMA` pointing to the unknown property.

### AT-69 — Baseline reproducibility

Run the same baseline policy twice against the same normalized configs.

Expect identical:

- Outcome.
- Metrics.
- Event stream.
- Final snapshot.
- Normalized control sequence.

### AT-70 — Browser and Node parity

Replay the same canonical replay through:

1. Browser debug handle.
2. Headless Node CLI.

Expected canonical equality at every recorded boundary, including metrics, timers, geometry, ordering, and generated events.

---

# 27. Detailed implementation clarifications

These rules close remaining edge cases that could otherwise produce divergent implementations.

## 27.1 Event and queue completion

- A movement order reaching its destination during Phase 4 emits `order_done` during Phase 4.
- A skill order emits `order_done` when committed, independently of eventual impact.
- A wait emits `order_done` after consuming its last eligible tick.
- An engage order completes when its target dies, during the next queue validation.
- A dead target removes all currently exposed consecutive queue entries requiring that target.
- A dead actor's queue is immediately discarded without individual completion events.

## 27.2 Movement versus skill interaction

- A unit cannot start a skill after walking during the same tick.
- A unit can start a skill while its walking timer is unavailable.
- A movement timer never delays a stationary legal cast.
- An auto-attack does not delay movement or manual casts.
- Recovery blocks movement, casting, and automatic attacks.

## 27.3 Immediate skill orders

A `now` command accepted at a paused boundary is still represented as a pending normalized cast order until the next tick.

If multiple `now` commands replace the same pilot's queue before advancing, only the final one executes.

Energy is paid during simulation commitment, never during DSL parsing.

## 27.4 Dynamic rear opportunities

A rear-mode order is permitted to wait indefinitely for a qualifying position.

If the enemy turns during the skill windup, use the actual impact arc.

No rear bonus is guaranteed merely because the order requested one.

## 27.5 Simultaneous resolution

There is no snapshot-based simultaneous HP subtraction.

All damage packets resolve sequentially according to the canonical priority table.

Consequences:

- Earlier Break can interrupt later attacks.
- Earlier healing can prevent later death.
- Earlier death cancels later actions.
- Earlier terrain destruction affects later skill propagation checks.

Within a single area impact, determine its full affected set before applying any terrain damage.

## 27.6 Cast centers

- Direct unit casts store a non-null `targetId` and null `center`.
- Ground casts store a non-null `center`.
- Enemy ground casts additionally retain the original tracked unit's ID for diagnostics.
- Player ground casts use `targetId: null`.
- Self-centered casts store the caster's ID and commitment position.
- Ground and self-centered attack centers remain fixed.

## 27.7 Observation event lifetime

The canonical snapshot excludes presentation-only effects and recent observation event buffers.

Event equality is verified separately from snapshot equality.

`observe` itself does not clear events.

## 27.8 Damage inspection

For auditability, attach the following optional diagnostic record to each damaging `CombatEvent` as `damageDetails`.

```ts
interface DamageDetails {
  attackKind: AttackKind;
  baseDamage: number;
  rearBonus: number;

  armorPct: number;
  coverPct: number;
  bracePct: number;
  exposePct: number;
  brokenPct: number;

  calculatedDamage: number;
  actualDamage: number;

  arc: "front" | "side" | "rear";
}
```

`damageDetails` is required on `damage` events and absent on all other events.

This permits precise verification of Expose contribution, plating bypass, overkill, and damage multiplication.

---

# 28. Key Design Decisions & Anti-Guesswork Notes

| Decision | Final rule |
|---|---|
| Battlefield | Integer square cells with cardinal walking |
| Timing | Exactly 10 simulation ticks per second |
| RNG | None |
| Resource model | Independent Health, Energy, and Break on every unit |
| Automatic damage | Intentionally low, with independent attack timers |
| Ren | Exclusively melee, exceptional rear-attack payoff |
| Kurumi | Exclusively melee damage, Taunt, Brace, heavy Break |
| Manami | Ranged damage, ranged Break, cover penetration, terrain destruction |
| Simone | Healing, Energy transfer, Break recovery, Expose |
| Flanking | Determined from defender facing at impact |
| Cover | Directional, adjacent low obstacles, direct HP damage only |
| Break | Immediate cast interruption and 150% incoming HP damage |
| Break overflow | Discarded |
| Energy refunds | None |
| Cooldowns | Begin at cast commitment |
| Telegraph interruption | Allied setup skills may interrupt on the impact tick |
| Enemy targeting | Deterministic threat minus Manhattan distance penalty |
| Collision | Unique-cell occupancy with deterministic arbitration |
| Player commands | Replaceable FIFO queues |
| Tactical pause | No advancement without explicit time progression |
| Agent planning | High-level intent plus exact micro-orders |
| Configuration | Two external JSON files |
| Replay | Fully embedded configurations and exact state checkpoints |
| Victory | Eliminate enemies while satisfying survivor and time conditions |
| Initial scenario | First Breach, one Sentinel and one Mortar |
| Certification | Deterministic baseline and verified reference-strategy gates |

The implementation must not introduce unspecified random variation, movement smoothing into authoritative state, automatic manual-skill activation for allies, implicit dodge chances, hidden enemy bonuses, unrecorded state mutations, or renderer-dependent tactical geometry.

The core rules, kits, config schemas, DSL semantics, resolution priorities, and acceptance criteria are fixed by this specification.

**The remaining empirical work belongs to Phase 4:** play the implemented scenario through the DSL, measure its tactical difficulty, tune its external numerical configuration, and produce verified winning replays before certifying it for human playtesting. The proposed baseline numbers are design defaults, not measured balance results.