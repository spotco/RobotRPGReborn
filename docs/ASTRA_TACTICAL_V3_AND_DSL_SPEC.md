# RobotRPGReborn — Tactical Combat v3 & Continuous-Space Text-DSL
## Implementation Specification

| Property | Value |
|---|---|
| Design authority | `gpt-6.3-astra` — Design Director |
| Specification revision | `3.0.0` |
| Ruleset | `tactical-v3` |
| Content schema | `3` |
| Initial scenario | `first_breach_v3` |
| Simulation frequency | 10 Hz |
| Simulation language | Pure TypeScript |
| Presentation | Orthographic, full top-down |
| Determinism | Integer simulation, fixed ticks, zero RNG |
| Implementation status | Design complete, ready for Phase 2 implementation |
| Balance status | Initial values specified, certification pending Phase 4 playtesting |

---

# 1. Design direction

The central experience of Tactical Combat v3 is **commanding a competent squad through positioning, timing, and decisive intervention**.

The player should be watching the battlefield, reading enemy intentions, identifying opportunities, and issuing meaningful orders. Pilots independently handle routine combat responsibilities.

A successful encounter should feel approximately like this:

1. Kurumi establishes a frontline and activates her persistent taunt.
2. Ren moves around the occupied enemy to exploit its rear.
3. Manami establishes a clear firing position.
4. Simone maintains basic squad survivability.
5. The enemy signals a dangerous attack.
6. The player pauses, evaluates its footprint, and chooses whether to interrupt, reposition, heal, or commit to a damage opportunity.
7. A coordinated Break creates a short damage window.
8. The squad capitalizes on that window.

The player should never need to repeatedly press a basic attack button, constantly refresh an ordinary taunt, or untangle friendly characters from one another.

## 1.1 Owner feedback resolution

| Owner feedback | Binding v3 decision |
|---|---|
| Free-roaming space | Continuous integer-millimeter coordinates with spherical bodies |
| Height | Explicit vertical geometry, obstacle height, direct and arcing trajectories |
| Friendly blocking | Allies completely ignore friendly collision |
| Allies block enemies | Opposing bodies are solid, including during dashes |
| Excessive micromanagement | Autonomous targeting, basic attacks, limited pursuit, and support triage |
| Taunt maintenance | Persistent, mobile AoE channel with immediate aggro control |
| Visible attacks | Authoritative shot, slash, impact, heal, and damage events |
| Real skill duration | Tick-based cast, active channel, and recovery phases |
| Two skills per character | Exactly two active skills per pilot, bound to Q and E |
| Camera | Orthographic directly overhead |
| Target clarity | Persistent targeting edges, target labels, ground footprints, and progress bars |
| Skill naming | Literal descriptions throughout content, observations, and UI |

## 1.2 Design boundaries

The following mechanics are intentionally excluded from v3:

- Navigation grids and movement cells.
- Random critical hits, accuracy rolls, evasion rolls, and damage variance.
- Friendly body obstruction.
- Friendly fire.
- Manual basic attack activation.
- Automatic use of Q or E by allied pilots.
- Automatic dodging of enemy telegraphs.
- Equipment, progression, loot, and character builds.
- Vertical flight, jumping, and traversable elevated platforms.
- Camera rotation and perspective projection.
- Networked multiplayer.

These exclusions keep the prototype focused on tactical combat quality.

---

# 2. Architecture

## 2.1 Required project structure

```text
content/
  combat/
    tuning.json
    scenario.json

src/
  combat/
    core/
      types.ts
      math.ts
      geometry.ts
      navigation.ts
      targeting.ts
      threat.ts
      movement.ts
      actions.ts
      effects.ts
      autonomy.ts
      simulation.ts
      observation.ts
      replay.ts
      validation.ts

    dsl/
      lexer.ts
      parser.ts
      executor.ts
      assertions.ts
      formatter.ts
      baselines.ts

    cli/
      main.ts
      server.ts
      storage.ts

    presentation/
      combat-view.ts
      combat-hud.ts
      combat-input.ts
      combat-api.ts

tests/
  combat/
    geometry.test.ts
    movement.test.ts
    abilities.test.ts
    autonomy.test.ts
    simulation.test.ts
    dsl.test.ts
    replay.test.ts
    content.test.ts

dist/
  combat-cli.mjs
```

Equivalent internal subdivision is permitted. The dependency boundaries are mandatory.

## 2.2 Dependency direction

```text
JSON content
     |
     v
Validation
     |
     v
Pure simulation core
     |
     +----> Observation / Replay
     |
     +----> Text-DSL
                 |
                 +----> Node CLI
                 |
                 +----> Browser API
                            |
                            +----> Presentation
```

The simulation core must contain zero dependencies on:

```text
three
window
document
performance
Date
requestAnimationFrame
setTimeout
setInterval
process
node:*
Math.random
```

The core must also avoid mutable module-level simulation state.

Multiple simulations must be independently executable within the same JavaScript runtime.

## 2.3 Core API

```ts
interface CombatEngine {
  readonly tuning: Readonly<TuningConfig>;
  readonly scenario: Readonly<ScenarioConfig>;

  getState(): Readonly<CombatState>;

  issue(command: CombatCommand): CommandResult;
  step(): StepResult;
  advance(ticks: number): AdvanceResult;

  observe(): Observation;
  preview(command: CombatCommand): PreviewResult;

  exportReplay(): CombatReplay;
  reset(): void;
}

function createCombat(
  tuning: TuningConfig,
  scenario: ScenarioConfig,
  options?: SimulationOptions
): CombatEngine;
```

```ts
interface SimulationOptions {
  disableSkills?: boolean;
}
```

`disableSkills` disables allied Q/E skills, including Kurumi's taunt. Enemy skills and all autonomous basic actions remain enabled.

`getState()` must expose a deep immutable snapshot or an immutable view that cannot be used to mutate simulation state externally.

`preview()` must never modify the original engine.

---

# 3. Deterministic numerical model

## 3.1 Units and time

| Quantity | Representation |
|---|---|
| Position | Integer millimeters |
| Radius | Integer millimeters |
| Height | Integer millimeters |
| Speed | Integer millimeters per tick |
| Time | Integer ticks |
| Tick duration | 100 ms |
| Health | Integer points |
| Energy | Integer points |
| Break | Integer points |
| Threat | Integer points |
| Multipliers | Integer basis points |
| Heading | Integer normalized vector with scale 10,000 |

One meter equals `1000` simulation units.

One second equals `10` simulation ticks.

Example:

```text
DSL position           6.25 8
Simulation position    x=6250 z=8000
```

Coordinates remain continuous within millimeter precision. No coordinate is snapped to a navigation cell.

## 3.2 Coordinate system

```text
                      -Z
                       ↑
                       |
              -X ←-----+-----→ +X
                       |
                       ↓
                      +Z
```

- `x` increases toward screen right.
- `z` increases toward screen bottom.
- `y` increases vertically upward.
- Ground elevation is `0`.
- Arena origin is its northwest corner.

```ts
interface Vec2 {
  x: number;
  z: number;
}

interface Vec3 extends Vec2 {
  y: number;
}

interface Heading {
  x: number;
  z: number;
}
```

Heading examples:

```text
East       { x: 10000, z: 0 }
West       { x: -10000, z: 0 }
North      { x: 0, z: -10000 }
South      { x: 0, z: 10000 }
Southeast  { x: 7071, z: 7071 }
```

## 3.3 Arithmetic

Simulation fields are JavaScript safe integers.

Use exact `bigint` intermediates whenever multiplication or geometric comparison could exceed `Number.MAX_SAFE_INTEGER`.

Convert back to `number` only after checking the result is a safe integer.

No simulation decisions may depend on:

```text
Math.sin
Math.cos
Math.atan2
Math.acos
Math.hypot
floating-point epsilon comparisons
```

### Required primitives

```ts
floorDiv(a, b)
ceilDiv(a, b)
roundDiv(a, b)
isqrt(n)
ceilSqrt(n)
dot(a, b)
cross(a, b)
distSq(a, b)
normalize(v)
```

Rules:

- Divisors must be positive.
- `floorDiv` rounds toward negative infinity.
- `ceilDiv` rounds toward positive infinity.
- `roundDiv` rounds to nearest integer, with exact halves away from zero.
- `isqrt` returns the greatest integer `k` satisfying `k² ≤ n`.
- `ceilSqrt` returns the least integer `k` satisfying `k² ≥ n`.
- Integer square roots must use an exact integer algorithm.

Vector normalization:

```text
d = ceilSqrt(x² + z²)

normalized.x = roundDiv(x × 10000, d)
normalized.z = roundDiv(z × 10000, d)
```

For a zero-length direction, retain the previous heading.

Geometry comparisons involving a normalized heading must use its actual squared magnitude. Do not assume normalization produces a magnitude of exactly `10000`.

## 3.4 Deterministic ordering

All ID comparisons use ascending ASCII code-unit order.

Never use locale-dependent comparison.

Unless a rule specifies another ordering:

1. Allied units in scenario declaration order.
2. Enemy units in scenario declaration order.
3. Obstacles in ascending ID order.
4. Simultaneous effects in source order, then target order.
5. Commands at the same tick in submission sequence.

The initial scenario's ally order is Ren, Kurumi, Manami, Simone.

## 3.5 Simulation clock

The initial state is boundary `tick=0`.

`step()` advances the simulation from boundary `n` to boundary `n+1`.

Commands issued at boundary `n` are applied immediately before the next simulation step.

A skill started at boundary `0` with five cast ticks completes casting at boundary `5`.

Pausing prevents all tick progression, including:

- Casting.
- Performing.
- Recovery.
- Movement.
- Enemy decisions.
- Energy regeneration.
- Status expiration.
- Cooldowns.
- Battle deadline.

The browser may interpolate graphics between completed ticks. Interpolation must never feed positions back into the simulation.

---

# 4. Continuous geometry

## 4.1 Unit bodies

Every living unit occupies a bounding sphere.

```ts
interface Body {
  x: number;
  z: number;
  y: number;
  radius: number;
  height: number;
}
```

For v3 grounded units:

```text
y = radius
height = 2 × radius
```

The sphere touches the ground and its highest point is `height`.

The authoritative navigation footprint is the horizontal disk centered at `(x,z)` with radius `radius`.

This provides conservative grounded collision for differently sized bodies.

The rendered model must never obscure the authoritative footprint.

## 4.2 Distance and reach

Let:

```text
d² = (ax - bx)² + (az - bz)²
R  = a.radius + b.radius
```

Surface distance:

```text
gap(a,b) = max(0, ceilSqrt(d²) - R)
```

A unit-target action with range `L` is in range exactly when:

```text
d² ≤ (R + L)²
```

A ground-point action with range `L` is in range exactly when:

```text
distSq(actor, point) ≤ (actor.radius + L)²
```

A circular effect centered at point `p` with radius `L` hits target `b` when:

```text
distSq(p,b) ≤ (L + b.radius)²
```

Range boundaries are inclusive.

## 4.3 Arena bounds

A body is inside the arena when:

```text
radius ≤ x ≤ arena.width - radius
radius ≤ z ≤ arena.depth - radius
```

An arena boundary is solid.

Ground targeting points may lie anywhere within the closed arena rectangle, subject to the skill's range and trajectory restrictions.

## 4.4 Obstacles

```ts
interface ObstacleConfig {
  id: string;
  kind: "low" | "high";
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  height: number;
  maxHp: number;
}
```

Obstacles occupy the closed 3D volume:

```text
[minX,maxX] × [0,height] × [minZ,maxZ]
```

`maxHp=0` means indestructible.

For destructible obstacles:

```text
initialHp = maxHp
destroyed = hp === 0
```

Destroyed obstacles immediately cease affecting movement, trajectories, cover, and future effects.

Their destruction is permanent.

## 4.5 Body versus obstacle collision

Let the nearest point on the obstacle's XZ rectangle be:

```text
qx = clamp(x,minX,maxX)
qz = clamp(z,minZ,maxZ)
```

A body penetrates the obstacle when:

```text
(x-qx)² + (z-qz)² < radius²
```

Tangency is legal.

All v3 obstacle heights must be at least the maximum configured unit radius. Consequently, a grounded body cannot pass over an obstacle.

This is equivalent to expanding the rectangle by a disk of the unit's radius, producing rounded corners.

Do not approximate the expanded corners with square corners for collision tests.

---

# 5. Facing, flanking, visibility, and cover

## 5.1 Facing

Every unit maintains its own heading.

Facing priorities, highest first:

1. Locked skill direction.
2. Current active unit-target skill victim.
3. Current valid basic attack target.
4. Current movement direction.
5. Previous heading.

An enemy's committed directional telegraph locks facing for the full cast and active phase.

Recovery permits turning.

An indefinite taunt does not lock facing.

Unit-target offensive skill tracking updates facing while the target is alive. The attacker must still satisfy impact requirements.

## 5.2 Rear and flank arcs

For defender `D` and attacker `A`:

```text
v = A.position - D.position
f = D.heading
s = dot(f,v)
m = dot(f,f) × dot(v,v)
```

Classification:

```text
REAR:
  s < 0 and 4 × s² ≥ m

FRONT:
  s > 0 and 4 × s² ≥ m

FLANK:
  otherwise
```

The rear arc spans 120° centered on the reverse facing direction.

The front arc spans 120° centered on the forward direction.

The two remaining 60° side arcs are flanks.

If both centers coincide, classify as `FRONT`.

Rear and flank bonuses are evaluated at impact unless explicitly locked by the skill.

## 5.3 Directional cones

A 90° forward cone includes a target when:

```text
dot(f,v) ≥ 0
2 × dot(f,v)² ≥ dot(f,f) × dot(v,v)
```

Its radial reach uses the ordinary sphere surface range rule.

The target's center determines angular inclusion.

A coincident target is inside every cone.

## 5.4 Trajectory classes

```ts
type Trajectory = "ground" | "direct" | "arc" | "none";
```

| Trajectory | Rule |
|---|---|
| `ground` | Any intact obstacle intersecting the XZ center segment blocks the action |
| `direct` | Test the 3D line between firing and receiving heights |
| `arc` | Use the elevated trajectory described below |
| `none` | No trajectory requirement |

### Ground

Used for melee, taunt propagation, and radial blast occlusion.

Ground-level attacks cannot pass through low or high cover.

### Direct

Firing point:

```text
(source.x, source.height, source.z)
```

Receiving point:

```text
(target.x, target.height, target.z)
```

For a ground point, receiving height is the configured direct ground-target height, `1000 mm`.

Evaluate the exact segment against each obstacle's closed 3D volume.

If the segment intersects any obstacle volume, the trajectory is `BLOCKED`.

If the XZ projection intersects a low obstacle and the 3D segment clears its top, the trajectory is `COVERED`.

Otherwise, it is `CLEAR`.

Multiple low obstacles do not stack cover.

High obstacles that are cleared vertically do not confer cover.

### Arc

An arc consists of three connected segments:

```text
source firing point
    ↓
(source.x, arcHeight, source.z)
    ↓
(target.x, arcHeight, target.z)
    ↓
target ground point
```

Default `arcHeight=4000`.

Test all three segments against intact obstacle volumes.

An arc cannot land inside an intact obstacle.

Arcing attacks ignore low-cover damage reduction.

### Exact segment intersection

Use rational slab intersection for segments against axis-aligned boxes.

Maintain closed parameter bounds using integer numerator/denominator comparisons with `bigint`.

A trajectory touching an obstacle boundary is blocked.

This rule differs intentionally from movement tangency, which is legal.

## 5.5 Cover effect

Default covered direct damage multiplier:

```text
7000 basis points = 70% damage
```

Cover affects:

- Direct basic attack health damage.
- Direct skill health damage.

Cover does not reduce:

- Break.
- Healing.
- Debuff duration.
- Arcing damage.
- Ground damage.

## 5.6 Body occlusion

Units never obstruct projectile trajectories.

Bodies affect movement and dash collision only.

This prevents stacked allies from invalidating ranged targeting.

---

# 6. Navigation and collision

## 6.1 Collision matrix

| Moving body | Allied body | Enemy body | Obstacle |
|---|---:|---:|---:|
| Ally | Pass through | Solid | Solid |
| Enemy | Solid | Solid | Solid |

Friendly allies can occupy identical coordinates.

Friendly overlap must never create:

- Push forces.
- Separation displacement.
- Movement penalties.
- Navigation detours.
- Targeting penalties.

Enemies cannot pass through another enemy or through any living allied body.

Dead bodies have no collision.

## 6.2 Ordered movement

Movement is resolved sequentially using the canonical actor order.

For each actor:

1. Read all current body positions, including earlier movement this tick.
2. Determine requested direction and movement distance.
3. Compute a legal swept movement.
4. Commit its final position.
5. Continue to the next actor.

An actor may never push another actor.

Earlier actors gain movement priority for that tick.

## 6.3 Swept collision

Movement must check the entire center segment, preventing tunneling.

### Against a solid unit

For movement segment `A→B` and stationary center `C`:

```text
d = B-A
v = C-A
q = dot(d,d)
p = dot(v,d)
R = moving.radius + stationary.radius
```

If `q=0`, test the starting position.

Otherwise:

- If `p≤0`, test `distSq(A,C)`.
- If `p≥q`, test `distSq(B,C)`.
- Otherwise test:

```text
cross(d,v)² < R² × q
```

Strict inequality means penetration.

### Against an obstacle

Compute the minimum squared distance between the movement segment and the XZ rectangle.

The minimum is zero if the segment intersects the rectangle.

Otherwise, take the minimum of:

- Each movement endpoint to the rectangle.
- Each rectangle corner to the movement segment.

Apply exact rational comparison against `radius²`.

Movement is illegal when the minimum distance is strictly less than `radius`.

## 6.4 Integer movement toward a point

Let:

```text
delta = destination - current
M = max(abs(delta.x), abs(delta.z))
```

If the destination is within movement budget and the segment is legal, move directly to it.

Otherwise define candidate position:

```text
P(k).x = current.x + roundDiv(delta.x × k, M)
P(k).z = current.z + roundDiv(delta.z × k, M)
```

Search descending integer `k` from `min(M,movementBudget)` to `0`.

Accept the first candidate satisfying:

```text
distSq(current,P(k)) ≤ movementBudget²
```

and all applicable swept collision tests.

The search is bounded by the maximum permitted movement distance per tick.

Optimizations are permitted only when they produce identical results.

## 6.5 Continuous navigation graph

Navigation must not use a grid.

Use a dynamically rebuilt visibility graph when direct movement to the desired goal is obstructed.

Each actor uses its own radius and collision matrix.

### Nodes

Include:

1. Current actor position.
2. Valid destination candidates.
3. Four clearance points around each intact obstacle.
4. Eight clearance points around each solid living unit.

For obstacle clearance:

```text
c = actor.radius + navigationClearance

(minX-c,minZ-c)
(maxX+c,minZ-c)
(maxX+c,maxZ+c)
(minX-c,maxZ+c)
```

For body clearance:

```text
R = actor.radius + other.radius + navigationClearance
a = ceilDiv(110 × R,100)
b = ceilDiv(78 × R,100)
```

Relative offsets:

```text
(+a, 0)
(+b,+b)
( 0,+a)
(-b,+b)
(-a, 0)
(-b,-b)
( 0,-a)
(+b,-b)
```

Default `navigationClearance=25`.

Ignore invalid nodes, including nodes outside bounds or penetrating a solid body or obstacle.

Deduplicate identical positions, retaining the earliest generated node.

### Edges

Two nodes share an undirected edge when the complete swept segment is legal.

Edge cost:

```text
ceilSqrt(distSq(a,b))
```

### Search

Use Dijkstra's algorithm.

Tie-breaking:

1. Lowest accumulated distance.
2. Lowest node creation index.
3. Lowest predecessor creation index.

For multiple destination candidates, select the lowest total path length, then lowest candidate index.

Movement follows the first non-current node in the resulting path.

A single tick may traverse multiple complete path segments until its movement budget is consumed. Subtract each completed segment's ceiling distance from the remaining budget.

Rebuild navigation from current geometry on every tick that requires movement.

### Unreachable destinations

If no route exists:

- Attempt a legal partial movement toward the destination.
- If no movement is possible, remain stationary.
- Increment `blockedTicks`.
- Emit `movement_blocked` on the first blocked tick and every tenth consecutive blocked tick.

Reset `blockedTicks` after any actual movement.

A finite manual movement order terminates with `order_failed` after 20 consecutive blocked ticks.

Autonomous pursuit and persistent focus/kite orders retry indefinitely.

## 6.6 Movement intents

```ts
type MovementIntent =
  | { kind: "guard"; post: Vec2 }
  | { kind: "hold" }
  | { kind: "move"; destination: Vec2 }
  | { kind: "focus"; targetId: string }
  | { kind: "flank"; targetId: string; destination: Vec2 }
  | { kind: "kite"; targetId: string; gap: number };
```

### Move

Navigate to an absolute point.

The destination must be within arena body bounds and outside intact obstacle collision volumes.

A temporarily occupied destination is legal to issue.

Completion occurs when the exact destination is reached.

On completion, transition to `guard` at the final position.

### Hold

Remain stationary while continuing legal autonomous targeting and basic attacks.

### Focus

Prioritize the named living enemy.

If outside basic attack range or without the required trajectory, navigate toward a legal basic attack position.

Focus persists until canceled or the target dies.

### Flank

At issue time, snapshot the target's reverse heading.

Generate a destination behind the target:

```text
distance = actor.radius + target.radius + 300

destination =
  target.position - roundDiv(target.heading × distance,10000)
```

If invalid, test rear offsets in this order:

```text
0°, +30°, -30°, +60°, -60°
```

Use the following integer rotation coefficients:

```text
0°     (10000,    0)
+30°   ( 8660, 5000)
-30°   ( 8660,-5000)
+60°   ( 5000, 8660)
-60°   ( 5000,-8660)
```

Rotate with integer multiplication and `roundDiv(...,10000)`.

Use the first legal, reachable candidate. Reject the command if none exists.

The destination remains fixed after issue.

The player must account for enemy turning or moving.

Upon arrival, establish `guard` at that location.

### Kite

Maintain a surface gap within:

```text
requestedGap ± 250 mm
```

If already inside that interval with a valid basic trajectory, hold position.

Otherwise generate legal ring destinations around the target at the requested gap.

Prioritize nearest reachable path.

Kite never predicts incoming damage, changes its preferred distance, or automatically dodges telegraphs.

## 6.7 Ring destination generation

For pursuit, focus, kite, and enemy engagement:

```text
ringRadius = actor.radius + target.radius + desiredGap
```

Candidate directions:

1. Normalized target-to-actor direction.
2. The following fixed directions in listed order:

```text
(10000,0)
(9239,3827)
(7071,7071)
(3827,9239)
(0,10000)
(-3827,9239)
(-7071,7071)
(-9239,3827)
(-10000,0)
(-9239,-3827)
(-7071,-7071)
(-3827,-9239)
(0,-10000)
(3827,-9239)
(7071,-7071)
(9239,-3827)
```

Calculate candidate coordinates with integer rounding.

Reject candidates with illegal collision, bounds, or required attack trajectory.

Engagement desired gap is:

```text
max(50, basicRange - 150)
```

For a unit already in legal attack range, no engagement reposition is required.

## 6.8 Dash movement

Dashes use swept collision.

They:

- Ignore allied bodies when performed by an ally.
- Respect enemy bodies.
- Respect intact obstacles.
- Respect arena boundaries.
- Never teleport through solid geometry.
- Do not navigate around obstacles.
- Stop moving after their first obstructed movement tick.

A dash's active duration continues after movement stops.

A dash can hit each eligible victim at most once per activation.

---

# 7. Combat resources

Every living unit has Health, Energy, and Break.

```ts
interface Resources {
  hp: number;
  maxHp: number;
  energy: number;
  maxEnergy: number;
  break: number;
  maxBreak: number;
}
```

## 7.1 Health

```text
0 ≤ hp ≤ maxHp
```

At zero Health:

- Immediately mark dead.
- Remove collision.
- Cancel all actions and orders.
- Remove all statuses.
- End any taunt channel.
- Remove outgoing targeting edges.
- Prevent future regeneration and attacks.
- Emit exactly one `death` event.

No resurrection exists in v3.

## 7.2 Energy

Energy is spent at successful skill activation.

A failed activation spends nothing.

An interrupted skill receives no refund.

At the end of every completed interval:

```text
if (newTick % energyRegenInterval === 0)
    energy = min(maxEnergy, energy + energyRegenAmount)
```

Default interval is five ticks.

Default regeneration is two Energy.

This produces four Energy per second.

Living broken units regenerate Energy normally.

## 7.3 Break

Break starts at zero.

Break accumulates from damaging attacks according to their configured Break value.

Break does not naturally decay.

When:

```text
break ≥ maxBreak
```

immediately:

1. Set Break to `maxBreak`.
2. Apply `broken` for the configured duration.
3. Cancel the current cast, active skill, and taunt.
4. Clear queued commands.
5. End manual movement and establish guard at the current position.
6. Emit `break_start`.

While broken:

- Movement is disabled.
- Basic attacks are disabled.
- Skills are disabled.
- Facing remains fixed.
- Additional Break is ignored.
- Incoming Health damage is multiplied by `15000` basis points.

The hit that triggers Break uses the pre-Break damage multiplier.

At expiration:

```text
break = 0
```

Emit `break_end`.

Default duration is 25 ticks, or 2.5 seconds.

---

# 8. Damage, healing, and statuses

## 8.1 Damage formula

Every damaging effect has:

```text
baseDamage
baseBreak
```

For positional melee attacks, select the configured damage and Break pair for the current facing classification first.

Then calculate:

```text
damage = floor(
  baseDamage
  × coverMultiplier
  × brokenMultiplier
  × vulnerabilityMultiplier
  / 10000³
)
```

Use `bigint` multiplication and one final floor operation.

Default multipliers:

| Condition | Basis points |
|---|---:|
| Normal | 10000 |
| Covered direct hit | 7000 |
| Broken victim | 15000 |
| Vulnerable victim | 15000 |

A positive base damage value always produces at least one damage after multiplication.

Actual Health damage:

```text
appliedDamage = min(target.hp, damage)
```

Actual Break application:

```text
appliedBreak =
  broken ? 0 :
  min(target.maxBreak - target.break, baseBreak)
```

Break receives no damage multiplier.

Resolve damage before checking death and Break.

If damage kills the target, death takes priority over Break.

## 8.2 Healing

```text
appliedHeal = min(maxHp - hp, configuredHeal)
```

Healing cannot:

- Revive.
- Restore Break.
- Overheal.
- Receive damage multipliers.

Healing through cover is permitted when the direct trajectory is clear or covered.

## 8.3 Status schema

```ts
type StatusId = "broken" | "vulnerable";

interface StatusState {
  id: StatusId;
  sourceId: string;
  startTick: number;
  untilTick: number;
  magnitudeBps: number;
}
```

A status applied during resolution into boundary `T` with duration `D` is active over:

```text
[T,T+D)
```

The status expires at boundary `T+D`.

Repeated vulnerability applications refresh the expiration to the later of the existing and new expiration.

Vulnerability does not stack with itself.

Break and vulnerability multiply together.

## 8.4 Interrupts

An interrupt effect terminates a victim's current interruptible `cast` or `channel`.

Interrupting an indefinite taunt terminates that taunt.

Interrupting a normal skill:

- Prevents all remaining pulses.
- Preserves already applied effects.
- Preserves the existing cooldown.
- Starts the interrupted skill's configured recovery.

An interrupt against an idle or recovering target has no additional effect.

The interrupting attack still deals its normal damage and Break.

Death and Break cancel actions without adding recovery.

---

# 9. Threat and aggro

## 9.1 Threat storage

Every enemy maintains an independent table:

```ts
type ThreatTable = Record<string, number>;
```

Each allied unit starts with zero threat.

Threat never decays during the encounter.

Threat is removed from target consideration when the corresponding ally dies.

## 9.2 Threat generation

| Source | Threat |
|---|---:|
| Health damage to an enemy | Applied damage × 1 |
| Healing | `ceilDiv(appliedHeal,2)` to every living enemy |
| Taunt activation | 100 to each affected enemy |
| Taunt pulse | 25 to each affected enemy |

Break damage alone produces no extra threat.

## 9.3 Ordinary enemy selection

An enemy selects the highest-ranked living ally:

1. Highest threat.
2. Lowest squared center distance.
3. Earliest ally declaration order.

No aggro hysteresis is used.

Enemy basic targeting is recomputed every tick.

## 9.4 AoE Taunt Channel

Kurumi's Q establishes a persistent auxiliary action.

On activation:

- Spend the configured Energy once.
- Begin channeling immediately.
- Apply the activation threat to affected enemies.
- Establish forced aggro immediately.
- Begin its activation cooldown.

An enemy is affected when:

```text
gap(Kurumi,enemy) ≤ tauntRange
```

and ground LOS is clear.

While affected, that enemy must select Kurumi for its ordinary attack and any new aggro-targeted skill.

Forced aggro overrides ordinary threat values.

Every ten channel ticks, affected enemies gain the configured pulse threat.

The affected set is recomputed after movement each tick.

An enemy leaving the area immediately returns to its ordinary threat selection.

Taunt:

- Has no repeating Energy expenditure.
- Permits walking.
- Permits basic attacks.
- Permits Kurumi's E.
- Persists while paused.
- Continues indefinitely until canceled, interrupted, broken, or killed.

Reissuing Q while active succeeds as an idempotent no-op. It does not spend Energy, add threat, or restart the cooldown.

Taunt never redirects a previously committed enemy skill.

This preserves the tactical importance of reading telegraphs.

---

# 10. Unified skill lifecycle

## 10.1 Action lanes

Each unit has:

```ts
interface ActionLanes {
  foreground: ActionState | null;
  aura: ActionState | null;
}
```

`foreground` holds ordinary skills.

`aura` holds Kurumi's persistent taunt.

A maximum of one action occupies each lane.

## 10.2 Observable action state

```ts
type ActionPhase = "cast" | "channel" | "recover";

interface ActionState {
  instanceId: number;
  skillId: string;
  displayName: string;
  phase: ActionPhase;

  startedTick: number;
  phaseStartedTick: number;
  elapsedTicks: number;
  totalTicks: number | null;
  remainingTicks: number | null;

  targetId: string | null;
  targetPos: Vec2 | null;
  lockedHeading: Heading | null;
  footprint: Footprint;

  nextPulseTick: number | null;
  pulsesCompleted: number;

  hitIds: string[];
  dashStopped: boolean;
}
```

`totalTicks=null` and `remainingTicks=null` identify an indefinite channel.

All finite phases satisfy:

```text
elapsedTicks + remainingTicks = totalTicks
```

## 10.3 Lifecycle

```text
Activation
    |
    v
Cast
    |
    v
Channel / Perform
    |
    v
Recovery
    |
    v
Ready
```

A zero-duration phase is skipped immediately.

Every non-aura skill must have at least one active tick.

### Cast

- Windup.
- Rooted.
- Cannot basic attack.
- No damage unless an effect is explicitly scheduled in the active phase.
- Targeting and footprint are visible.
- Interruptible.

### Channel / Perform

- Executes active effects.
- Pulses occur at configured 1-based active ticks.
- Rooted unless performing a dash or mobile aura.
- Cannot basic attack, except during the auxiliary aura.
- Interruptible.

### Recovery

- Movement permitted.
- Facing updates normally.
- Basic attacks disabled.
- A new foreground skill cannot start.
- The current skill's display name remains visible.
- No outgoing skill effects remain.

## 10.4 Tick timing example

For a skill configured as:

```text
castTicks     3
channelTicks  4
pulseTicks    [1,4]
recoverTicks  2
```

started at tick `10`:

| Boundary | State |
|---:|---|
| 10 | Cast 0/3 |
| 11 | Cast 1/3 |
| 12 | Cast 2/3 |
| 13 | Channel 0/4 |
| 14 | Channel 1/4, first pulse |
| 15 | Channel 2/4 |
| 16 | Channel 3/4 |
| 17 | Recovery 0/2, second pulse applied |
| 18 | Recovery 1/2 |
| 19 | Ready |

## 10.5 Activation validation

Evaluate in this order:

1. Battle is running.
2. Actor exists and is alive.
3. Actor is not broken.
4. Skill is enabled.
5. Skill belongs to actor.
6. Persistent aura idempotence.
7. Required lane is free.
8. Cooldown is ready.
9. Sufficient Energy.
10. Target type and faction are legal.
11. Target is alive when applicable.
12. Target is in activation range.
13. Activation trajectory is valid.
14. Direction is nonzero for a dash.

Failure produces a stable error code and no gameplay mutation.

## 10.6 Cooldowns

```text
readyTick = activationTick + cooldownTicks
```

A skill is ready when:

```text
currentTick ≥ readyTick
```

Cooldown runs during casting, channeling, recovery, and Break.

## 10.7 Target binding

| Binding | Behavior |
|---|---|
| `unit` | Track the named unit, recheck range and trajectory at each pulse |
| `point` | Snapshot an absolute ground position at activation |
| `direction` | Snapshot direction and origin at activation |
| `self` | Follow the caster's current center |
| `aura` | Continuously recompute affected enemies |

A unit-bound skill loses its target immediately when the target dies.

Any remaining foreground execution transitions to recovery with `target_lost`.

A living target moving out of impact range causes that pulse to miss. Later pulses remain eligible.

Ground-targeted effects never home after activation.

## 10.8 Cancellation

Voluntary cancellation of a foreground cast or channel:

- Ends all future pulses.
- Preserves cost and cooldown.
- Starts recovery.
- Emits `skill_cancel`.

Recovery cannot be voluntarily skipped.

An unshifted manual movement order cancels an active foreground cast or channel before beginning movement.

An aura remains active during ordinary movement.

`stop` explicitly cancels both lanes and enters `hold`.

---

# 11. Autonomous pilot behavior

## 11.1 Universal rules

Living allied pilots automatically:

- Identify attackable targets.
- Face their current targets.
- Perform basic attacks when ready.
- Continue basic fighting while a manual movement order is active if a target is in range.
- Resume ordinary guard behavior after a completed finite order.

Allied autonomy never:

- Spends Q/E Energy.
- Activates taunt.
- Interrupts enemy casts with a skill.
- Evades a telegraph.
- Chooses a rear attack position.
- Predicts future damage.
- Abandons an explicit hold command.
- Cancels a player-issued skill to improve its own behavior.

## 11.2 Guard behavior

Every ally possesses a guard post initially equal to its spawn position.

When guarding:

- Ren and Kurumi may pursue enemies within their configured leash.
- Manami and Simone remain at the guard post.
- An actor outside its leash returns toward its post when no eligible pursuit exists.

A pursuit destination must remain within the configured leash radius of the post.

A legal enemy already within attack range can be attacked regardless of the guard leash.

## 11.3 Allied attack priority

When a valid explicit focus target is available, it has priority.

Otherwise select attackable enemies by the pilot's role priority.

### Ren

1. Broken target.
2. Enemy presenting rear.
3. Enemy presenting flank.
4. Lowest Health percentage.
5. Shortest distance.
6. Enemy declaration order.

### Kurumi

1. Enemy currently targeting another ally.
2. Enemy currently casting.
3. Shortest distance.
4. Enemy declaration order.

### Manami

1. Broken target.
2. Mortar.
3. Lowest Health percentage.
4. Shortest distance.
5. Enemy declaration order.

### Simone

1. Perform automatic healing when eligible.
2. Otherwise attack the lowest-Health-percentage enemy.
3. Shortest distance.
4. Enemy declaration order.

Health percentages are compared using cross multiplication.

## 11.4 Simone's automatic triage

At basic attack readiness, Simone evaluates living allies, including herself.

An ally qualifies when:

```text
hp × 10000 ≤ maxHp × autoHealThresholdBps
```

and it is within healing range with an unblocked direct trajectory.

Select:

1. Lowest Health percentage.
2. Greatest missing Health.
3. Ally declaration order.

Perform the configured automatic heal.

The heal shares Simone's normal basic attack timer.

When no qualifying ally exists, Simone uses her ranged basic attack.

This passive behavior provides ordinary sustain. Her Q remains necessary for severe incoming damage.

---

# 12. Complete squad roster

All distances in the following design tables are meters for readability. Canonical JSON uses millimeters.

## 12.1 Base statistics

| Pilot | Role | HP | Energy | Break | Radius | Height | Speed |
|---|---|---:|---:|---:|---:|---:|---:|
| Ren | Attacker | 460 | 100 | 100 | 0.45 | 0.90 | 4.0 m/s |
| Kurumi | Defender | 860 | 100 | 160 | 0.65 | 1.30 | 2.8 m/s |
| Manami | Ranged Damage | 370 | 100 | 85 | 0.45 | 0.90 | 3.2 m/s |
| Simone | Support | 390 | 100 | 90 | 0.45 | 0.90 | 3.3 m/s |

All four begin with full Health and Energy and zero Break.

## 12.2 Basic attacks

| Pilot | Display name | Range | Interval | Damage | Break |
|---|---|---:|---:|---:|---:|
| Ren | Basic Melee Attack | 0.65 | 9 ticks | 10 | 3 |
| Kurumi | Basic Melee Attack | 0.75 | 12 ticks | 9 | 5 |
| Manami | Basic Ranged Attack | 8.5 | 10 ticks | 11 | 3 |
| Simone | Basic Ranged Attack | 7.0 | 13 ticks | 8 | 2 |
| Simone | Basic Auto Heal | 7.0 | Shared | 12 heal | 0 |

Basic attacks:

- Resolve instantly at their action tick.
- Always produce visible attack events.
- Spend no Energy.
- Do not use the foreground skill lane.
- Cannot attack while broken or executing a foreground skill.

Initial basic readiness is tick `0`.

After a successful basic action at tick `n`:

```text
nextAutoTick = n + intervalTicks
```

If no legal target exists, readiness remains available.

---

## 12.3 Ren — KESTREL-01

**Role:** Mobile melee attacker.

Ren receives his strongest damage payoff from reaching the rear of enemies whose attention is controlled by Kurumi.

### Q — Back Melee Attack

```text
skillId: ren_back_melee
displayName: Back Melee Attack
```

| Property | Value |
|---|---|
| Target | Enemy unit |
| Range | 0.85 m |
| Energy | 22 |
| Cooldown | 36 ticks |
| Cast | 3 ticks |
| Channel | 2 ticks |
| Pulse | Active tick 1 |
| Recovery | 4 ticks |
| Trajectory | Ground |

| Position at impact | Damage | Break |
|---|---:|---:|
| Front | 60 | 12 |
| Flank | 105 | 20 |
| Rear | 165 | 32 |

Facing classification must be visible in preview.

### E — Dash Forward Attack

```text
skillId: ren_dash_attack
displayName: Dash Forward Attack
```

| Property | Value |
|---|---|
| Target | Ground point |
| Maximum distance | 3.5 m center displacement |
| Energy | 16 |
| Cooldown | 45 ticks |
| Cast | 2 ticks |
| Channel | 5 ticks |
| Recovery | 3 ticks |
| Movement per active tick | 0.70 m |
| Additional hit radius | 0.25 m |
| Damage per victim | 65 |
| Break per victim | 18 |

The selected point defines direction and desired endpoint.

Each active tick moves toward the fixed endpoint up to the configured dash step.

Every enemy whose disk intersects the actual swept path expanded by Ren's radius and the additional hit radius receives one hit during that activation.

An opposing body that blocks the dash is eligible for damage.

Ren cannot pass through an enemy to reach its rear. Proper positioning remains necessary.

---

## 12.4 Kurumi — BASTION-04

**Role:** Frontline defender and interruption specialist.

### Q — AoE Taunt Channel

```text
skillId: kurumi_taunt
displayName: AoE Taunt Channel
```

| Property | Value |
|---|---|
| Target | Self |
| Surface range | 4.5 m |
| Energy | 12 once |
| Cooldown | 15 ticks |
| Cast | Immediate |
| Channel | Indefinite |
| Recovery | None |
| Activation threat | 100 |
| Pulse interval | 10 ticks |
| Pulse threat | 25 |
| Mobility | Full |
| Basic attacks | Enabled |
| E skill | Enabled |

Display an always-visible dashed circle around Kurumi while active.

Affected enemies display a taunt marker and an authoritative forced-target edge.

### E — Interrupt Melee Attack

```text
skillId: kurumi_interrupt
displayName: Interrupt Melee Attack
```

| Property | Value |
|---|---|
| Target | Enemy unit |
| Range | 1.0 m |
| Energy | 24 |
| Cooldown | 65 ticks |
| Cast | 2 ticks |
| Channel | 2 ticks |
| Pulse | Active tick 1 |
| Recovery | 5 ticks |
| Damage | 55 |
| Break | 48 |
| Additional effect | Interrupt |

Apply damage and Break first.

If the target remains alive and unbroken, apply the interrupt.

The taunt channel continues throughout this action.

---

## 12.5 Manami — VALKYRIE-07

**Role:** Deliberate ranged burst and area damage.

### Q — Single Target Ranged Attack

```text
skillId: manami_ranged
displayName: Single Target Ranged Attack
```

| Property | Value |
|---|---|
| Target | Enemy unit |
| Range | 10.0 m |
| Energy | 24 |
| Cooldown | 40 ticks |
| Cast | 7 ticks |
| Channel | 3 ticks |
| Pulse | Active tick 2 |
| Recovery | 4 ticks |
| Damage | 135 |
| Break | 25 |
| Trajectory | Direct |

Low cover reduces damage.

A target moving behind high cover before impact causes a miss.

### E — Arcing Area Barrage

```text
skillId: manami_barrage
displayName: Arcing Area Barrage
```

| Property | Value |
|---|---|
| Target | Ground point |
| Range | 11.0 m |
| Energy | 32 |
| Cooldown | 85 ticks |
| Cast | 8 ticks |
| Channel | 7 ticks |
| Pulses | Active ticks 1, 4, 7 |
| Recovery | 5 ticks |
| Area radius | 1.8 m |
| Damage per pulse | 42 |
| Break per pulse | 9 |
| Obstacle damage per pulse | 35 |
| Trajectory | Arc |

The impact point remains fixed.

Each pulse independently determines current victims.

The area can hit the same enemy three times.

---

## 12.6 Simone — SERAPH-09

**Role:** Autonomous sustain, reactive healing, and coordinated offensive support.

### Q — Heal Target

```text
skillId: simone_heal
displayName: Heal Target
```

| Property | Value |
|---|---|
| Target | Living ally, including self |
| Range | 8.0 m |
| Energy | 25 |
| Cooldown | 45 ticks |
| Cast | 3 ticks |
| Channel | 4 ticks |
| Pulses | Active ticks 1, 4 |
| Recovery | 3 ticks |
| Healing per pulse | 85 |
| Total possible healing | 170 |
| Trajectory | Direct |

Each pulse independently checks eligibility.

### E — Increase Damage Taken

```text
skillId: simone_vulnerability
displayName: Increase Damage Taken
```

| Property | Value |
|---|---|
| Target | Enemy unit |
| Range | 8.5 m |
| Energy | 25 |
| Cooldown | 80 ticks |
| Cast | 4 ticks |
| Channel | 2 ticks |
| Pulse | Active tick 1 |
| Recovery | 3 ticks |
| Effect | +50% incoming Health damage |
| Duration | 35 ticks |
| Trajectory | Direct |

This skill deals zero immediate damage.

Its synergy with Break and Ren's rear attack is deliberate.

A rear attack against a broken, vulnerable target deals:

```text
floor(165 × 1.5 × 1.5) = 371
```

---

# 13. Enemy archetypes

## 13.1 Base statistics

| Archetype | HP | Energy | Break | Radius | Height | Speed |
|---|---:|---:|---:|---:|---:|---:|
| Sentinel | 1550 | 100 | 180 | 0.75 m | 1.50 m | 1.8 m/s |
| Mortar | 650 | 100 | 105 | 0.55 m | 1.10 m | 1.6 m/s |
| Hound | 430 | 100 | 90 | 0.45 m | 0.90 m | 4.2 m/s |

## 13.2 Basic attacks

| Enemy | Display name | Range | Interval | Damage | Break |
|---|---|---:|---:|---:|---:|
| Sentinel | Basic Melee Attack | 0.90 m | 12 ticks | 24 | 8 |
| Mortar | Basic Ranged Attack | 13.0 m | 18 ticks | 16 | 4 |
| Hound | Basic Melee Attack | 0.60 m | 9 ticks | 13 | 4 |

---

## 13.3 Sentinel

The Sentinel is the primary frontline threat.

It should be straightforward to hold with Kurumi and dangerous to ignore.

### Q — Frontal Cleave Attack

```text
skillId: sentinel_cleave
displayName: Frontal Cleave Attack
```

| Property | Value |
|---|---|
| Target | Locked direction toward aggro target |
| Activation range | 2.8 m |
| Cone reach | 3.0 m |
| Cone angle | 90° |
| Energy | 20 |
| Cooldown | 65 ticks |
| Initial ready tick | 15 |
| Cast | 13 ticks |
| Channel | 3 ticks |
| Pulse | Active tick 2 |
| Recovery | 6 ticks |
| Damage | 145 |
| Break | 40 |

Ground LOS is required for each victim.

The footprint remains fixed from activation.

### E — Area Slam Attack

```text
skillId: sentinel_slam
displayName: Area Slam Attack
```

| Property | Value |
|---|---|
| Target | Self |
| Activation condition | At least two allies within area |
| Surface radius | 2.6 m |
| Energy | 30 |
| Cooldown | 100 ticks |
| Initial ready tick | 45 |
| Cast | 17 ticks |
| Channel | 3 ticks |
| Pulse | Active tick 1 |
| Recovery | 8 ticks |
| Damage | 115 |
| Break | 65 |

A player may interrupt the Slam or move vulnerable units outside its circle.

### Sentinel AI

When free:

1. Resolve aggro target.
2. If E is ready and two or more legal victims are present, cast E.
3. Otherwise, if Q is ready and the aggro target qualifies, cast Q.
4. Otherwise, engage the aggro target in melee.
5. Perform basic attacks when available.

An unaffordable skill is skipped.

---

## 13.4 Mortar

The Mortar pressures stationary formations and encourages the player to manage the backline.

### Q — Arcing Area Bomb

```text
skillId: mortar_bomb
displayName: Arcing Area Bomb
```

| Property | Value |
|---|---|
| Target | Ground point |
| Range | 15.0 m |
| Radius | 1.7 m |
| Energy | 22 |
| Cooldown | 65 ticks |
| Initial ready tick | 10 |
| Cast | 16 ticks |
| Channel | 3 ticks |
| Pulse | Active tick 2 |
| Recovery | 5 ticks |
| Damage | 110 |
| Break | 28 |
| Obstacle damage | 45 |

### E — Three Arcing Area Bombs

```text
skillId: mortar_triple
displayName: Three Arcing Area Bombs
```

| Property | Value |
|---|---|
| Target | Ground point |
| Range | 15.0 m |
| Radius | 1.5 m |
| Energy | 35 |
| Cooldown | 110 ticks |
| Initial ready tick | 55 |
| Cast | 18 ticks |
| Channel | 9 ticks |
| Pulses | Active ticks 1, 5, 9 |
| Recovery | 6 ticks |
| Damage per pulse | 55 |
| Break per pulse | 16 |
| Obstacle damage per pulse | 25 |

All three impacts use the same locked center.

### Mortar targeting

When taunted, center new ground attacks on Kurumi's current position.

Otherwise, evaluate each living ally's current center as a candidate:

1. Require arc range and legal arc trajectory.
2. Count living allies intersecting the candidate's blast area with ground LOS.
3. Prefer highest victim count.
4. Prefer highest threat of the candidate ally.
5. Prefer lowest ally declaration order.

No movement prediction is used.

### Mortar AI

When free:

1. Cast E if ready with a legal candidate.
2. Otherwise cast Q if ready with a legal candidate.
3. Otherwise use a ranged basic attack against its aggro target.
4. Approach a legal basic firing position if the target is out of range or blocked.

The Mortar never automatically retreats from melee.

---

## 13.5 Hound

The Hound creates fast pressure and punishes unsupported positioning.

### Q — Dash Forward Attack

```text
skillId: hound_dash
displayName: Dash Forward Attack
```

| Property | Value |
|---|---|
| Target | Locked ground point |
| Minimum activation gap | 1.2 m |
| Maximum activation gap | 4.5 m |
| Maximum displacement | 5.0 m |
| Energy | 20 |
| Cooldown | 75 ticks |
| Initial ready tick | 5 |
| Cast | 8 ticks |
| Channel | 5 ticks |
| Recovery | 5 ticks |
| Movement per active tick | 1.0 m |
| Additional hit radius | 0.15 m |
| Damage | 65 |
| Break | 20 |

The endpoint is the aggro target's current center, clamped to maximum displacement.

The direction and endpoint remain fixed.

### E — Melee Bite Attack

```text
skillId: hound_bite
displayName: Melee Bite Attack
```

| Property | Value |
|---|---|
| Target | Enemy unit relative to caster |
| Range | 0.8 m |
| Energy | 18 |
| Cooldown | 50 ticks |
| Initial ready tick | 15 |
| Cast | 6 ticks |
| Channel | 2 ticks |
| Pulse | Active tick 1 |
| Recovery | 4 ticks |
| Damage | 70 |
| Break | 22 |

### Hound AI

When free:

1. Resolve aggro target.
2. Cast Bite when eligible.
3. Otherwise cast Dash when eligible and ground LOS to the intended endpoint is clear.
4. Otherwise pursue the aggro target.
5. Perform basic melee attacks when possible.

The Hound respects all opposing body collision during its dash.

---

# 14. Effect resolution details

## 14.1 Pulse evaluation

An active pulse:

1. Captures its current eligible target set.
2. Sorts targets canonically.
3. Applies effects in order.
4. Emits pulse and individual effect events.
5. Applies configured obstacle damage after all unit effects.

If a previous effect kills or breaks the acting source before its own scheduled action, its pending action is skipped.

## 14.2 Area occlusion

For a circular damaging area:

1. Evaluate sphere-circle overlap.
2. Test ground LOS from the impact center to victim center.
3. Apply damage when clear.

For a self-originating area, use the caster's current center.

A blast cannot damage a unit through an intact obstacle.

## 14.3 Destructible obstacles

For configured obstacle damage, test whether the impact circle intersects the obstacle's XZ rectangle.

Apply the configured damage once per pulse to each intersecting destructible obstacle.

Obstacle damage receives no multipliers.

All unit eligibility for a pulse uses geometry existing at the beginning of that pulse.

A destroyed obstacle therefore opens trajectories for later pulses.

## 14.4 Dash hits

For every dash movement segment, test each eligible opposing center against the swept segment using inclusive segment-distance comparison:

```text
hitDistance =
  caster.radius + target.radius + additionalHitRadius
```

A dash effect is eligible when the squared minimum distance is at most `hitDistance²`.

Hit eligibility also requires ground LOS from the nearest swept point to the victim center.

Record hit IDs in the action state.

A stationary blocked dash tests the final stationary position until the active phase ends, permitting newly arriving victims to be hit once.

---

# 15. Exact simulation tick order

The following order is binding.

```text
Boundary n
    |
    |  Previously submitted player commands already applied
    v
1. Process eligible queued player commands
2. Refresh aggro and autonomous target selection
3. Start eligible enemy skills
4. Capture movement intentions
5. Resolve normal movement and dash movement
6. Refresh taunt membership, targets, and facing
7. Resolve active skill effects
8. Resolve automatic basic attacks and automatic healing
9. Advance action phases and process aura pulses
10. Advance clock to n+1
11. Expire statuses and regenerate Energy
12. Evaluate victory, defeat, and deadline
13. Rebuild authoritative targeting and observation
14. Evaluate autopause triggers
    |
    v
Boundary n+1
```

Additional ordering rules:

- All effects during the step carry resolution timestamp `n+1`.
- Enemy skill activation events carry timestamp `n`.
- Immediate player command events carry their submission boundary.
- Newly started skills may consume their first cast tick during the same step.
- A cast transitioning to active at the end of a step first performs during the following step.
- A skill active at the beginning of a step performs its next scheduled pulse before advancing its phase.
- Dashes execute during movement and apply their collected hits during skill-effect resolution.
- Action lanes existing at step start, including newly activated enemy skills, determine basic attack suppression for that step.
- An action canceled during the step cannot grant an additional basic attack that step.
- Recovery introduced by an interrupt or cancellation does not consume a recovery tick until the next step.
- An aura activated at tick `n` pulses after exactly ten completed ticks when its interval is ten.
- Status expiration at a boundary occurs before commands can be submitted at that boundary.

The event counter increases monotonically across all emitted events.

---

# 16. External content schemas

## 16.1 TypeScript definitions

```ts
type Team = "ally" | "enemy";

type Role =
  | "attacker"
  | "defender"
  | "ranged"
  | "support"
  | "sentinel"
  | "mortar"
  | "hound";

type Slot = "Q" | "E";

type TargetMode =
  | "enemy"
  | "ally"
  | "point"
  | "direction"
  | "self";

type SkillKind =
  | "positionalMelee"
  | "dash"
  | "taunt"
  | "interrupt"
  | "damage"
  | "area"
  | "heal"
  | "vulnerability"
  | "cone"
  | "selfArea";

interface AutoAttackConfig {
  displayName: string;
  visual: "slash" | "shot";
  trajectory: "ground" | "direct";
  range: number;
  intervalTicks: number;
  damage: number;
  break: number;
}

interface AutoHealConfig {
  displayName: string;
  range: number;
  heal: number;
  thresholdBps: number;
}

interface UnitConfig {
  displayName: string;
  frame: string;
  team: Team;
  role: Role;
  maxHp: number;
  maxEnergy: number;
  maxBreak: number;
  radius: number;
  height: number;
  speed: number;
  leash: number;
  auto: AutoAttackConfig;
  autoHeal?: AutoHealConfig;
  skills: Record<Slot, string>;
}

interface SkillConfig {
  displayName: string;
  kind: SkillKind;
  target: TargetMode;
  trajectory: Trajectory;

  range: number;
  energy: number;
  cooldownTicks: number;
  initialReadyTick: number;

  castTicks: number;
  channelTicks: number | null;
  recoverTicks: number;
  pulseTicks: number[];

  damage?: number;
  break?: number;
  flankDamage?: number;
  flankBreak?: number;
  rearDamage?: number;
  rearBreak?: number;

  heal?: number;
  radius?: number;
  obstacleDamage?: number;

  durationTicks?: number;
  magnitudeBps?: number;

  dashStep?: number;
  maxDisplacement?: number;
  minGap?: number;
  hitRadius?: number;

  activationThreat?: number;
  pulseThreat?: number;
  pulseIntervalTicks?: number;

  coneDegrees?: 90;
  effectRange?: number;
  minVictims?: number;
}

interface TuningConfig {
  schemaVersion: 3;
  ruleset: "tactical-v3";

  constants: {
    tickHz: 10;
    headingScale: 10000;
    navigationClearance: number;
    movementFailureTicks: number;
    kiteTolerance: number;
    energyRegenInterval: number;
    energyRegenAmount: number;
    brokenDurationTicks: number;
    brokenDamageBps: number;
    coverDamageBps: number;
    directGroundHeight: number;
    arcHeight: number;
    healThreatDivisor: number;
    maxQueue: number;
  };

  units: Record<string, UnitConfig>;
  skills: Record<string, SkillConfig>;
}

interface SpawnConfig {
  id: string;
  unit: string;
  x: number;
  z: number;
  facing: Heading;
  startHp?: number;
  startEnergy?: number;
  startBreak?: number;
}

interface ScenarioConfig {
  schemaVersion: 3;
  ruleset: "tactical-v3";
  id: string;
  displayName: string;

  arena: {
    width: number;
    depth: number;
  };

  timeLimitTicks: number;

  objective: {
    kind: "eliminateAll";
    minimumSurvivingAllies: number;
  };

  allies: SpawnConfig[];
  enemies: SpawnConfig[];
  obstacles: ObstacleConfig[];
  anchors: Record<string, Vec2>;
}
```

## 16.2 Skill-specific required fields

Common fields on `SkillConfig` are always required.

The following additional fields are mandatory for each kind.

| Kind | Additional fields |
|---|---|
| `positionalMelee` | `damage`, `break`, `flankDamage`, `flankBreak`, `rearDamage`, `rearBreak` |
| `dash` | `damage`, `break`, `dashStep`, `maxDisplacement`, `minGap`, `hitRadius` |
| `taunt` | `activationThreat`, `pulseThreat`, `pulseIntervalTicks` |
| `interrupt` | `damage`, `break` |
| `damage` | `damage`, `break` |
| `area` | `damage`, `break`, `radius`, `obstacleDamage` |
| `heal` | `heal` |
| `vulnerability` | `durationTicks`, `magnitudeBps` |
| `cone` | `damage`, `break`, `coneDegrees`, `effectRange` |
| `selfArea` | `damage`, `break`, `radius`, `minVictims` |

Fields specific to other kinds must be rejected.

## 16.3 Strict validation

Validation occurs before engine creation or replay verification.

### Structural rules

- Reject unknown fields at every object level.
- Reject duplicate JSON object keys.
- Reject missing required properties.
- Reject null except where explicitly permitted.
- Reject non-integer numerical content.
- Reject negative zero.
- Reject unsafe integers.
- Reject invalid enum values.
- Reject malformed references.
- Reject additional skills beyond Q and E.
- Reject identical Q and E skill IDs for a unit.
- Reject unreferenced skills.
- Reject incorrect skill ownership, role, and kind combinations for the seven supported archetypes.

### Identifier rules

All IDs and record keys representing identifiers must match:

```regex
^[a-z][a-z0-9_]{0,47}$
```

Display names and frame names must be nonempty trimmed strings of at most 64 characters.

### Numerical domains

| Field | Domain |
|---|---|
| Arena dimensions | 5,000–100,000 |
| Radius | 200–1,500 |
| Height | Exactly twice radius |
| Speed | 1–2,000 |
| HP, Energy, Break maximum | 1–100,000 |
| Damage, healing, Break effect | 0–100,000 |
| Range, effect radius, leash | 0–100,000 |
| Cast, recovery duration | 0–600 ticks |
| Finite active duration | 1–600 ticks |
| Interval, cooldown | 1–6,000 ticks |
| Initial ready tick | 0–6,000 |
| Status duration | 1–6,000 ticks |
| Multipliers | 1–50,000 basis points |
| Healing threshold | 1–10,000 basis points |
| Obstacle HP | 0–100,000 |
| Obstacle height | Maximum unit radius through 20,000 |
| Time limit | 10–36,000 ticks |
| Queue size | 1–32 |
| Navigation clearance | 1–200 |
| Movement failure duration | 1–100 |
| Dash step | 1–2,000 |
| Threat values | 0–100,000 |
| Regeneration amount | 1–1,000 |
| Healing threat divisor | 1–1,000 |

Additional requirements:

- `tickHz=10` and `headingScale=10000` are structural constants.
- Exactly four allies, in prescribed roster order and with prescribed canonical IDs.
- One to twelve enemy instances.
- Zero to twenty-four obstacles.
- Zero to sixty-four anchors.
- Spawn and obstacle IDs globally unique.
- Every spawn references a unit of the correct team.
- Initial Health must be positive and within maximum.
- Initial Energy must be within maximum.
- Initial Break must be below maximum.
- Heading must be nonzero, with each component in `[-10000,10000]`.
- Normalize spawn headings on load.
- Every body must begin within bounds and outside obstacle interiors.
- Allied overlap is valid.
- Opposing overlap and enemy-enemy overlap are invalid.
- Obstacle horizontal dimensions must be positive, inside bounds, and have disjoint interiors.
- Anchors must lie inside the arena and outside intact obstacle footprints.
- Every configured skill cost must be affordable at maximum Energy.
- All pulse lists must be strictly increasing, unique, and within the active duration.
- Non-dash finite actions require at least one pulse.
- Dashes require an empty pulse list.
- Taunt requires zero cast, null channel duration, zero recovery, and an empty pulse list.
- Only taunt may have null channel duration.
- `dashStep × channelTicks` must be at least `maxDisplacement`.
- `minGap ≤ range`.
- `minimumSurvivingAllies` must be between one and four.
- Positive damaging, healing, and threat configurations must be used for their corresponding effect types.

Validation errors are returned as:

```ts
interface ValidationIssue {
  path: string;
  code: string;
  message: string;
}
```

Use JSON Pointer paths.

Sort issues by path, then code.

Reject the complete document when any error exists.

---

# 17. Canonical `content/combat/tuning.json`

The following is the complete default content.

```json
{
  "schemaVersion": 3,
  "ruleset": "tactical-v3",
  "constants": {
    "tickHz": 10,
    "headingScale": 10000,
    "navigationClearance": 25,
    "movementFailureTicks": 20,
    "kiteTolerance": 250,
    "energyRegenInterval": 5,
    "energyRegenAmount": 2,
    "brokenDurationTicks": 25,
    "brokenDamageBps": 15000,
    "coverDamageBps": 7000,
    "directGroundHeight": 1000,
    "arcHeight": 4000,
    "healThreatDivisor": 2,
    "maxQueue": 8
  },
  "units": {
    "ren": {
      "displayName": "Ren",
      "frame": "KESTREL-01",
      "team": "ally",
      "role": "attacker",
      "maxHp": 460,
      "maxEnergy": 100,
      "maxBreak": 100,
      "radius": 450,
      "height": 900,
      "speed": 400,
      "leash": 2500,
      "auto": {
        "displayName": "Basic Melee Attack",
        "visual": "slash",
        "trajectory": "ground",
        "range": 650,
        "intervalTicks": 9,
        "damage": 10,
        "break": 3
      },
      "skills": {
        "Q": "ren_back_melee",
        "E": "ren_dash_attack"
      }
    },
    "kurumi": {
      "displayName": "Kurumi",
      "frame": "BASTION-04",
      "team": "ally",
      "role": "defender",
      "maxHp": 860,
      "maxEnergy": 100,
      "maxBreak": 160,
      "radius": 650,
      "height": 1300,
      "speed": 280,
      "leash": 1800,
      "auto": {
        "displayName": "Basic Melee Attack",
        "visual": "slash",
        "trajectory": "ground",
        "range": 750,
        "intervalTicks": 12,
        "damage": 9,
        "break": 5
      },
      "skills": {
        "Q": "kurumi_taunt",
        "E": "kurumi_interrupt"
      }
    },
    "manami": {
      "displayName": "Manami",
      "frame": "VALKYRIE-07",
      "team": "ally",
      "role": "ranged",
      "maxHp": 370,
      "maxEnergy": 100,
      "maxBreak": 85,
      "radius": 450,
      "height": 900,
      "speed": 320,
      "leash": 0,
      "auto": {
        "displayName": "Basic Ranged Attack",
        "visual": "shot",
        "trajectory": "direct",
        "range": 8500,
        "intervalTicks": 10,
        "damage": 11,
        "break": 3
      },
      "skills": {
        "Q": "manami_ranged",
        "E": "manami_barrage"
      }
    },
    "simone": {
      "displayName": "Simone",
      "frame": "SERAPH-09",
      "team": "ally",
      "role": "support",
      "maxHp": 390,
      "maxEnergy": 100,
      "maxBreak": 90,
      "radius": 450,
      "height": 900,
      "speed": 330,
      "leash": 0,
      "auto": {
        "displayName": "Basic Ranged Attack",
        "visual": "shot",
        "trajectory": "direct",
        "range": 7000,
        "intervalTicks": 13,
        "damage": 8,
        "break": 2
      },
      "autoHeal": {
        "displayName": "Basic Auto Heal",
        "range": 7000,
        "heal": 12,
        "thresholdBps": 7000
      },
      "skills": {
        "Q": "simone_heal",
        "E": "simone_vulnerability"
      }
    },
    "sentinel": {
      "displayName": "Sentinel",
      "frame": "SENTINEL",
      "team": "enemy",
      "role": "sentinel",
      "maxHp": 1550,
      "maxEnergy": 100,
      "maxBreak": 180,
      "radius": 750,
      "height": 1500,
      "speed": 180,
      "leash": 0,
      "auto": {
        "displayName": "Basic Melee Attack",
        "visual": "slash",
        "trajectory": "ground",
        "range": 900,
        "intervalTicks": 12,
        "damage": 24,
        "break": 8
      },
      "skills": {
        "Q": "sentinel_cleave",
        "E": "sentinel_slam"
      }
    },
    "mortar": {
      "displayName": "Mortar",
      "frame": "MORTAR",
      "team": "enemy",
      "role": "mortar",
      "maxHp": 650,
      "maxEnergy": 100,
      "maxBreak": 105,
      "radius": 550,
      "height": 1100,
      "speed": 160,
      "leash": 0,
      "auto": {
        "displayName": "Basic Ranged Attack",
        "visual": "shot",
        "trajectory": "direct",
        "range": 13000,
        "intervalTicks": 18,
        "damage": 16,
        "break": 4
      },
      "skills": {
        "Q": "mortar_bomb",
        "E": "mortar_triple"
      }
    },
    "hound": {
      "displayName": "Hound",
      "frame": "HOUND",
      "team": "enemy",
      "role": "hound",
      "maxHp": 430,
      "maxEnergy": 100,
      "maxBreak": 90,
      "radius": 450,
      "height": 900,
      "speed": 420,
      "leash": 0,
      "auto": {
        "displayName": "Basic Melee Attack",
        "visual": "slash",
        "trajectory": "ground",
        "range": 600,
        "intervalTicks": 9,
        "damage": 13,
        "break": 4
      },
      "skills": {
        "Q": "hound_dash",
        "E": "hound_bite"
      }
    }
  },
  "skills": {
    "ren_back_melee": {
      "displayName": "Back Melee Attack",
      "kind": "positionalMelee",
      "target": "enemy",
      "trajectory": "ground",
      "range": 850,
      "energy": 22,
      "cooldownTicks": 36,
      "initialReadyTick": 0,
      "castTicks": 3,
      "channelTicks": 2,
      "recoverTicks": 4,
      "pulseTicks": [1],
      "damage": 60,
      "break": 12,
      "flankDamage": 105,
      "flankBreak": 20,
      "rearDamage": 165,
      "rearBreak": 32
    },
    "ren_dash_attack": {
      "displayName": "Dash Forward Attack",
      "kind": "dash",
      "target": "point",
      "trajectory": "none",
      "range": 3500,
      "energy": 16,
      "cooldownTicks": 45,
      "initialReadyTick": 0,
      "castTicks": 2,
      "channelTicks": 5,
      "recoverTicks": 3,
      "pulseTicks": [],
      "damage": 65,
      "break": 18,
      "dashStep": 700,
      "maxDisplacement": 3500,
      "minGap": 0,
      "hitRadius": 250
    },
    "kurumi_taunt": {
      "displayName": "AoE Taunt Channel",
      "kind": "taunt",
      "target": "self",
      "trajectory": "ground",
      "range": 4500,
      "energy": 12,
      "cooldownTicks": 15,
      "initialReadyTick": 0,
      "castTicks": 0,
      "channelTicks": null,
      "recoverTicks": 0,
      "pulseTicks": [],
      "activationThreat": 100,
      "pulseThreat": 25,
      "pulseIntervalTicks": 10
    },
    "kurumi_interrupt": {
      "displayName": "Interrupt Melee Attack",
      "kind": "interrupt",
      "target": "enemy",
      "trajectory": "ground",
      "range": 1000,
      "energy": 24,
      "cooldownTicks": 65,
      "initialReadyTick": 0,
      "castTicks": 2,
      "channelTicks": 2,
      "recoverTicks": 5,
      "pulseTicks": [1],
      "damage": 55,
      "break": 48
    },
    "manami_ranged": {
      "displayName": "Single Target Ranged Attack",
      "kind": "damage",
      "target": "enemy",
      "trajectory": "direct",
      "range": 10000,
      "energy": 24,
      "cooldownTicks": 40,
      "initialReadyTick": 0,
      "castTicks": 7,
      "channelTicks": 3,
      "recoverTicks": 4,
      "pulseTicks": [2],
      "damage": 135,
      "break": 25
    },
    "manami_barrage": {
      "displayName": "Arcing Area Barrage",
      "kind": "area",
      "target": "point",
      "trajectory": "arc",
      "range": 11000,
      "energy": 32,
      "cooldownTicks": 85,
      "initialReadyTick": 0,
      "castTicks": 8,
      "channelTicks": 7,
      "recoverTicks": 5,
      "pulseTicks": [1, 4, 7],
      "damage": 42,
      "break": 9,
      "radius": 1800,
      "obstacleDamage": 35
    },
    "simone_heal": {
      "displayName": "Heal Target",
      "kind": "heal",
      "target": "ally",
      "trajectory": "direct",
      "range": 8000,
      "energy": 25,
      "cooldownTicks": 45,
      "initialReadyTick": 0,
      "castTicks": 3,
      "channelTicks": 4,
      "recoverTicks": 3,
      "pulseTicks": [1, 4],
      "heal": 85
    },
    "simone_vulnerability": {
      "displayName": "Increase Damage Taken",
      "kind": "vulnerability",
      "target": "enemy",
      "trajectory": "direct",
      "range": 8500,
      "energy": 25,
      "cooldownTicks": 80,
      "initialReadyTick": 0,
      "castTicks": 4,
      "channelTicks": 2,
      "recoverTicks": 3,
      "pulseTicks": [1],
      "durationTicks": 35,
      "magnitudeBps": 15000
    },
    "sentinel_cleave": {
      "displayName": "Frontal Cleave Attack",
      "kind": "cone",
      "target": "direction",
      "trajectory": "ground",
      "range": 2800,
      "energy": 20,
      "cooldownTicks": 65,
      "initialReadyTick": 15,
      "castTicks": 13,
      "channelTicks": 3,
      "recoverTicks": 6,
      "pulseTicks": [2],
      "damage": 145,
      "break": 40,
      "coneDegrees": 90,
      "effectRange": 3000
    },
    "sentinel_slam": {
      "displayName": "Area Slam Attack",
      "kind": "selfArea",
      "target": "self",
      "trajectory": "ground",
      "range": 2600,
      "energy": 30,
      "cooldownTicks": 100,
      "initialReadyTick": 45,
      "castTicks": 17,
      "channelTicks": 3,
      "recoverTicks": 8,
      "pulseTicks": [1],
      "damage": 115,
      "break": 65,
      "radius": 2600,
      "minVictims": 2
    },
    "mortar_bomb": {
      "displayName": "Arcing Area Bomb",
      "kind": "area",
      "target": "point",
      "trajectory": "arc",
      "range": 15000,
      "energy": 22,
      "cooldownTicks": 65,
      "initialReadyTick": 10,
      "castTicks": 16,
      "channelTicks": 3,
      "recoverTicks": 5,
      "pulseTicks": [2],
      "damage": 110,
      "break": 28,
      "radius": 1700,
      "obstacleDamage": 45
    },
    "mortar_triple": {
      "displayName": "Three Arcing Area Bombs",
      "kind": "area",
      "target": "point",
      "trajectory": "arc",
      "range": 15000,
      "energy": 35,
      "cooldownTicks": 110,
      "initialReadyTick": 55,
      "castTicks": 18,
      "channelTicks": 9,
      "recoverTicks": 6,
      "pulseTicks": [1, 5, 9],
      "damage": 55,
      "break": 16,
      "radius": 1500,
      "obstacleDamage": 25
    },
    "hound_dash": {
      "displayName": "Dash Forward Attack",
      "kind": "dash",
      "target": "point",
      "trajectory": "ground",
      "range": 4500,
      "energy": 20,
      "cooldownTicks": 75,
      "initialReadyTick": 5,
      "castTicks": 8,
      "channelTicks": 5,
      "recoverTicks": 5,
      "pulseTicks": [],
      "damage": 65,
      "break": 20,
      "dashStep": 1000,
      "maxDisplacement": 5000,
      "minGap": 1200,
      "hitRadius": 150
    },
    "hound_bite": {
      "displayName": "Melee Bite Attack",
      "kind": "damage",
      "target": "enemy",
      "trajectory": "ground",
      "range": 800,
      "energy": 18,
      "cooldownTicks": 50,
      "initialReadyTick": 15,
      "castTicks": 6,
      "channelTicks": 2,
      "recoverTicks": 4,
      "pulseTicks": [1],
      "damage": 70,
      "break": 22
    }
  }
}
```

### Configuration interpretation

The role-to-skill-kind mapping in this default document is structural.

Numerical values are tunable through JSON.

The Ren dash uses center displacement rather than ordinary ground-target surface range. Ground points beyond `maxDisplacement` are rejected.

The Hound uses its aggro target's surface gap for activation and clamps its dash endpoint to `maxDisplacement`.

A dash's active ticks define the amount of time available to reach its endpoint. Early arrival leaves it stationary for the remaining active ticks.

---

# 18. Canonical initial scenario

## 18.1 First Breach v3

**Scenario intent:** Establish a frontline, exploit the Sentinel's rear, respond to artillery pressure, and prevent the Hound from disrupting the squad.

| Property | Value |
|---|---|
| Arena | 24 × 16 m |
| Time limit | 45 seconds |
| Allies | Four |
| Enemies | Sentinel, Mortar, Hound |
| Victory | Eliminate all enemies with at least one surviving ally |
| Defeat | No surviving allies or expiration of time limit |

The encounter begins paused in the browser.

## 18.2 Canonical `content/combat/scenario.json`

```json
{
  "schemaVersion": 3,
  "ruleset": "tactical-v3",
  "id": "first_breach_v3",
  "displayName": "First Breach",
  "arena": {
    "width": 24000,
    "depth": 16000
  },
  "timeLimitTicks": 450,
  "objective": {
    "kind": "eliminateAll",
    "minimumSurvivingAllies": 1
  },
  "allies": [
    {
      "id": "ally_ren",
      "unit": "ren",
      "x": 4300,
      "z": 6100,
      "facing": {
        "x": 10000,
        "z": 0
      }
    },
    {
      "id": "ally_kurumi",
      "unit": "kurumi",
      "x": 6000,
      "z": 8000,
      "facing": {
        "x": 10000,
        "z": 0
      }
    },
    {
      "id": "ally_manami",
      "unit": "manami",
      "x": 3300,
      "z": 9300,
      "facing": {
        "x": 10000,
        "z": 0
      }
    },
    {
      "id": "ally_simone",
      "unit": "simone",
      "x": 3300,
      "z": 6900,
      "facing": {
        "x": 10000,
        "z": 0
      }
    }
  ],
  "enemies": [
    {
      "id": "enemy_sentinel",
      "unit": "sentinel",
      "x": 11600,
      "z": 8000,
      "facing": {
        "x": -10000,
        "z": 0
      }
    },
    {
      "id": "enemy_mortar",
      "unit": "mortar",
      "x": 17800,
      "z": 8000,
      "facing": {
        "x": -10000,
        "z": 0
      }
    },
    {
      "id": "enemy_hound",
      "unit": "hound",
      "x": 13000,
      "z": 4800,
      "facing": {
        "x": -10000,
        "z": 0
      }
    }
  ],
  "obstacles": [
    {
      "id": "wall_north",
      "kind": "high",
      "minX": 9200,
      "maxX": 10500,
      "minZ": 1600,
      "maxZ": 3900,
      "height": 2600,
      "maxHp": 0
    },
    {
      "id": "wall_south",
      "kind": "high",
      "minX": 9200,
      "maxX": 10500,
      "minZ": 12100,
      "maxZ": 14400,
      "height": 2600,
      "maxHp": 0
    },
    {
      "id": "cover_north",
      "kind": "low",
      "minX": 14500,
      "maxX": 16400,
      "minZ": 4000,
      "maxZ": 4900,
      "height": 800,
      "maxHp": 105
    },
    {
      "id": "cover_south",
      "kind": "low",
      "minX": 12600,
      "maxX": 14400,
      "minZ": 9600,
      "maxZ": 10500,
      "height": 800,
      "maxHp": 105
    }
  ],
  "anchors": {
    "start": {
      "x": 4300,
      "z": 8000
    },
    "front": {
      "x": 8700,
      "z": 8000
    },
    "north_route": {
      "x": 10900,
      "z": 5000
    },
    "south_route": {
      "x": 10900,
      "z": 11000
    },
    "firing_position": {
      "x": 6800,
      "z": 10200
    },
    "support_position": {
      "x": 6100,
      "z": 6400
    },
    "rear_approach": {
      "x": 13100,
      "z": 8000
    },
    "mortar_approach": {
      "x": 16200,
      "z": 8000
    }
  }
}
```

## 18.3 Battle completion

Evaluate only after completing a simulation step.

Priority:

1. If surviving allies are below the objective minimum, defeat.
2. Otherwise, if all enemies are dead, victory.
3. Otherwise, if `tick >= timeLimitTicks`, timeout defeat.
4. Otherwise, continue.

A victory on tick `450` is valid.

A simultaneous squad wipe and enemy wipe is defeat.

After terminal resolution:

- Emit one `battle_end`.
- Freeze the simulation.
- Permit observation, export, verification, and reset.
- Reject further gameplay commands with `BATTLE_ENDED`.

---

# 19. Authoritative state and observation

## 19.1 Simulation state

```ts
type BattleResult =
  | "running"
  | "victory"
  | "defeat"
  | "timeout";

interface UnitState {
  id: string;
  unit: string;
  team: Team;
  role: Role;
  alive: boolean;

  body: Body;
  heading: Heading;
  resources: Resources;

  movement: MovementIntent;
  velocity: Vec2;
  blockedTicks: number;

  targetId: string | null;
  forcedTargetId: string | null;
  basicAction: "attack" | "heal" | null;

  nextAutoTick: number;
  readyTicks: Record<Slot, number>;
  actions: ActionLanes;
  statuses: StatusState[];

  threat: Record<string, number>;
  queue: CombatCommand[];
}

interface ObstacleState extends ObstacleConfig {
  hp: number;
  destroyed: boolean;
}

interface CombatState {
  tick: number;
  result: BattleResult;

  units: UnitState[];
  obstacles: ObstacleState[];

  nextActionId: number;
  nextEventId: number;
  nextCommandSequence: number;

  options: SimulationOptions;
  metrics: CombatMetrics;
}
```

`velocity` is the actual integer displacement during the last completed tick.

An allied unit's `threat` record is empty.

## 19.2 Footprints

```ts
type Footprint =
  | {
      kind: "none";
    }
  | {
      kind: "unit";
      targetId: string;
      range: number;
    }
  | {
      kind: "circle";
      center: Vec2;
      radius: number;
      originRadius: number;
    }
  | {
      kind: "cone";
      origin: Vec2;
      heading: Heading;
      range: number;
      originRadius: number;
      degrees: 90;
    }
  | {
      kind: "capsule";
      from: Vec2;
      to: Vec2;
      radius: number;
    }
  | {
      kind: "aura";
      center: Vec2;
      radius: number;
      originRadius: number;
      affectedIds: string[];
    };
```

For ground circles, `originRadius=0`.

For self circles and auras, `originRadius` equals caster radius.

The nominal outer radius is:

```text
radius + originRadius
```

The simulation separately evaluates target body intersection.

Dash footprints extend from the current position toward the remaining endpoint, limited by known static collision. Dynamic bodies are included in current predicted collision.

Recovery displays `kind:"none"`.

## 19.3 Targeting edges

```ts
type TargetingKind =
  | "auto"
  | "heal"
  | "focus"
  | "aggro"
  | "forcedAggro"
  | "skill"
  | "taunt";

interface TargetingEdge {
  fromId: string;
  toId: string;
  kind: TargetingKind;
  skillId: string | null;
  actionId: number | null;
  inRange: boolean;
  trajectory: "clear" | "covered" | "blocked" | "none";
}
```

Rules:

- One current basic attack or heal edge per actor with an eligible basic target.
- Enemy aggro edges remain visible during movement and casting.
- Forced aggro replaces ordinary aggro.
- A focus order supplies a focus edge even when out of range.
- Every active unit-bound skill supplies a skill edge.
- Every affected taunt enemy receives a Kurumi-to-enemy taunt edge.
- Point and directional actions use their ground footprint and primary target metadata.
- No edge may point to a dead unit.

Sort by source canonical order, kind ASCII order, then destination canonical order.

## 19.4 Complete combat event schema

```ts
type CombatEventType =
  | "command"
  | "order_started"
  | "order_completed"
  | "order_failed"
  | "movement_blocked"
  | "target_changed"
  | "taunt_enter"
  | "taunt_exit"
  | "taunt_pulse"
  | "skill_start"
  | "phase_changed"
  | "skill_pulse"
  | "skill_cancel"
  | "skill_interrupt"
  | "skill_end"
  | "target_lost"
  | "auto_attack"
  | "auto_heal"
  | "dash_step"
  | "hit"
  | "miss"
  | "heal"
  | "energy_spent"
  | "energy_regen"
  | "status_applied"
  | "status_expired"
  | "break_start"
  | "break_end"
  | "obstacle_damage"
  | "obstacle_destroyed"
  | "death"
  | "battle_end";

interface CombatEvent {
  id: number;
  tick: number;
  type: CombatEventType;

  actorId: string | null;
  targetId: string | null;
  obstacleId: string | null;

  skillId: string | null;
  displayName: string | null;
  actionId: number | null;
  phase: ActionPhase | null;

  from: Vec3 | null;
  to: Vec3 | null;
  footprint: Footprint | null;

  amount: number | null;
  damage: number | null;
  breakDamage: number | null;
  healing: number | null;

  hpAfter: number | null;
  breakAfter: number | null;
  energyAfter: number | null;

  statusId: StatusId | null;
  untilTick: number | null;

  positionClass: "front" | "flank" | "rear" | null;
  trajectory: "clear" | "covered" | "blocked" | "none" | null;

  visual: VisualKind | null;
  durationTicks: number | null;
  reason: string | null;
  relatedIds: string[];
}
```

All fields must be present.

Fields irrelevant to the particular event use `null`, or `[]` for `relatedIds`.

`amount` represents an Energy change, threat change, or obstacle damage when appropriate.

Health damage events record actual applied damage.

## 19.5 Visual event schema

```ts
type VisualKind =
  | "melee_slash"
  | "ranged_tracer"
  | "heal_beam"
  | "dash_trail"
  | "area_impact"
  | "cone_impact"
  | "damage_number"
  | "heal_number"
  | "break_flash"
  | "death_burst"
  | "taunt_ring"
  | "interrupt_flash";

interface VisualEvent {
  eventId: number;
  tick: number;
  kind: VisualKind;

  actorId: string | null;
  targetId: string | null;
  skillId: string | null;

  from: Vec3 | null;
  to: Vec3 | null;
  footprint: Footprint | null;

  amount: number | null;
  durationTicks: number;
}
```

Visual events are derived directly from combat events having a non-null visual kind.

| Visual | Duration |
|---|---:|
| Melee slash | 3 ticks |
| Ranged tracer | 3 ticks |
| Heal beam | 4 ticks |
| Dash trail | 2 ticks |
| Area impact | 4 ticks |
| Cone impact | 4 ticks |
| Damage number | 8 ticks |
| Heal number | 8 ticks |
| Break flash | 5 ticks |
| Death burst | 5 ticks |
| Taunt ring | 4 ticks |
| Interrupt flash | 4 ticks |

Every basic attack produces an `auto_attack` event with its slash or tracer, followed by a `hit` event with a damage-number visual.

Every automatic heal produces an `auto_heal` beam followed by a `heal` event.

The presentation must never infer an attack solely from cooldown movement.

## 19.6 Skill observation

```ts
interface SkillObservation {
  slot: Slot;
  skillId: string;
  displayName: string;
  readyTick: number;
  cooldownRemainingTicks: number;
  energyCost: number;
  affordable: boolean;
  ready: boolean;
  active: boolean;
  range: number;
  castTicks: number;
  channelTicks: number | null;
  recoverTicks: number;
  trajectory: Trajectory;
}
```

## 19.7 Unit observation

```ts
interface UnitObservation extends UnitState {
  displayName: string;
  frame: string;
  auto: AutoAttackConfig;
  autoHeal: AutoHealConfig | null;

  autoRemainingTicks: number;
  skills: Record<Slot, SkillObservation>;

  currentPath: Vec2[];
  attackableIds: string[];
  threatenedBy: string[];
  positionClasses: Record<string, "front" | "flank" | "rear">;
}
```

`positionClasses[targetId]` describes this actor's current position relative to the target's facing.

`threatenedBy` contains hostile action sources whose current committed footprints would hit the actor if resolved at the observed position.

## 19.8 Metrics

```ts
interface UnitMetrics {
  damageDealt: number;
  autoDamage: number;
  skillDamage: number;
  damageTaken: number;

  healingDone: number;
  autoHealing: number;
  skillHealing: number;

  breakDealt: number;
  breaksCaused: number;
  interrupts: number;

  skillStarts: number;
  autoAttacks: number;
  rearHits: number;
  flankHits: number;

  distanceMoved: number;
  tauntActiveTicks: number;
  forcedAggroEnemyTicks: number;

  energySpent: number;
  deaths: number;
}

interface CombatMetrics {
  units: Record<string, UnitMetrics>;
  acceptedCommands: number;
  manualMovementCommands: number;
  manualSkillCommands: number;
  obstaclesDestroyed: number;
}
```

Distance moved sums ceiling distances of actual movement segments.

`forcedAggroEnemyTicks` counts each enemy controlled by a taunt on each completed tick.

## 19.9 Complete observation

```ts
interface Observation {
  schemaVersion: 3;
  ruleset: "tactical-v3";

  scenarioId: string;
  scenarioName: string;

  tick: number;
  tickHz: 10;
  timeLimitTicks: number;
  remainingTicks: number;
  result: BattleResult;

  arena: {
    width: number;
    depth: number;
  };

  anchors: Record<string, Vec2>;
  obstacles: ObstacleState[];
  units: UnitObservation[];

  targeting: TargetingEdge[];
  events: CombatEvent[];
  visualEvents: VisualEvent[];

  metrics: CombatMetrics;
  options: SimulationOptions;
}
```

`events` contains all events within the latest ten completed ticks, including events at the current boundary.

At tick `T`, include timestamps:

```text
max(0,T-9) through T
```

`visualEvents` contains every event for which:

```text
event.tick ≤ T < event.tick + durationTicks
```

The complete historical event stream remains available for replay verification and external analysis.

Observation generation is side-effect free.

---

# 20. Continuous-Space Text-DSL

## 20.1 Purpose

The Text-DSL is a first-class control surface for:

- Headless playtesting.
- Design Director tactical planning.
- Balance investigation.
- Reproducible combat scripts.
- Regression tests.
- Browser/CLI parity.
- Human-readable spatial diagnosis.

Every gameplay action available through the browser must be expressible through the DSL.

## 20.2 Lexical conventions

- One statement per line.
- `#` begins a comment outside quoted strings.
- Keywords are ASCII case-insensitive.
- IDs are case-sensitive.
- Blank lines are ignored.
- Coordinates use decimal meters.
- Decimal values permit up to three fractional digits.
- Scientific notation is rejected.
- Coordinate conversion uses decimal string parsing, never floating-point multiplication.
- Time defaults to ticks.
- A suffix `s` indicates seconds with at most one fractional digit.

Examples:

```text
6       → 6000 mm
6.25    → 6250 mm
6.025   → 6025 mm
12      → 12 ticks in a time argument
1.2s    → 12 ticks
```

## 20.3 Actor aliases

| Alias | ID |
|---|---|
| `1`, `ren` | `ally_ren` |
| `2`, `kurumi` | `ally_kurumi` |
| `3`, `manami` | `ally_manami` |
| `4`, `simone` | `ally_simone` |
| `sentinel` | `enemy_sentinel` in the default scenario |
| `mortar` | `enemy_mortar` in the default scenario |
| `hound` | `enemy_hound` in the default scenario |

Enemy shorthand resolves only when exactly one enemy of that archetype exists.

Otherwise require a complete ID.

## 20.4 Grammar

```ebnf
statement      = select
               | order
               | queuedOrder
               | cast
               | channel
               | cancel
               | advance
               | observe
               | preview
               | assertion
               | autopause
               | spatial
               | reset ;

select         = "select" actor ;

order          = [actor] "move" point
               | [actor] "focus" target
               | [actor] "flank" target
               | [actor] "kite" target distance
               | [actor] "kit" target distance
               | [actor] "hold"
               | [actor] "stop" ;

queuedOrder    = "queue" (order | cast | channel) ;

cast           = [actor] "cast" slot [target | point | "self"] ;

channel        = [actor] "channel" slot ;

cancel         = [actor] "cancel" ["skill" | "channel" | "queue"] ;

advance        = "advance" time ["until" predicate]
               | "advance" "until" predicate "max" time ;

observe        = "observe" ["compact" | "json" | "full"] ;

preview        = "preview" (order | cast | channel) ;

assertion      = "assert" predicate ;

autopause      = "autopause" "add" predicate
               | "autopause" "remove" integer
               | "autopause" "clear"
               | "autopause" "list" ;

spatial        = "map" [distance]
               | "anchors"
               | "targets"
               | "events" [integer] ;

reset          = "reset" ;

point          = decimal decimal | "@" identifier ;
slot           = "Q" | "E" ;
actor          = identifier | integer ;
target         = identifier | integer ;
```

`kit` aliases `kite`.

A selected actor defaults to Ren.

Actor omission uses the current selection.

Only allied actors may receive gameplay commands.

Selection is a control-surface property and has no simulation effect.

## 20.5 Examples

```text
select kurumi
channel Q
move @front

ren move @north_route
queue ren flank sentinel

manami move @firing_position
simone move @support_position

advance 10
observe compact
```

```text
ren cast Q sentinel
manami cast E 11.6 8
simone cast E sentinel
kurumi cast E sentinel
```

```text
ren kite hound 2.5
manami focus mortar
simone hold
kurumi cancel channel
```

## 20.6 Command representation

```ts
type CommandTarget =
  | { kind: "unit"; id: string }
  | { kind: "point"; pos: Vec2 }
  | { kind: "self" };

type CombatCommand =
  | {
      kind: "move";
      actorId: string;
      pos: Vec2;
    }
  | {
      kind: "focus" | "flank";
      actorId: string;
      targetId: string;
    }
  | {
      kind: "kite";
      actorId: string;
      targetId: string;
      gap: number;
    }
  | {
      kind: "hold" | "stop";
      actorId: string;
    }
  | {
      kind: "cast";
      actorId: string;
      slot: Slot;
      target: CommandTarget;
    }
  | {
      kind: "cancel";
      actorId: string;
      lane: "foreground" | "aura" | "queue";
    }
  | {
      kind: "queue";
      actorId: string;
      command: QueuableCommand;
    };

type QueuableCommand = Exclude<
  CombatCommand,
  { kind: "queue" | "cancel" }
>;
```

Nested queues are prohibited.

`channel Q` resolves to the appropriate self-target cast command and requires a taunt skill.

## 20.7 Order replacement and queue behavior

Unqueued movement:

- Clears pending queued commands.
- Replaces the current movement intent.
- Cancels a foreground cast or perform.
- Preserves active taunt.
- Does not skip recovery.

Unqueued foreground cast:

- Requires the foreground lane to be free.
- Clears pending queued commands on successful activation.
- Suspends movement during cast and perform.
- Restores the previous movement intent during recovery.

A successful unqueued aura activation preserves the current movement intent and queue.

`hold` follows ordinary movement replacement rules.

`stop`:

- Clears all queued commands.
- Cancels foreground casting or performing.
- Cancels the aura.
- Sets movement to `hold`.

`cancel` without an argument targets the foreground lane.

### Queue processing

A queued action is eligible when:

- Actor is alive.
- Actor is not broken.
- Foreground lane is empty.
- No finite `move` or `flank` order remains active.

Persistent `focus`, `kite`, `guard`, `hold`, and taunt do not prevent queued execution.

At most one queued command per actor may start per simulation tick.

On execution:

- Remove the head.
- Resolve the command normally, preserving the remaining queue.
- If invalid, emit `order_failed` and discard that command.

Queued commands do not reserve Energy, targets, or cooldowns.

Queue validation at submission checks syntax, actor ownership, static references, target type, and capacity. Dynamic eligibility is checked at execution.

## 20.8 Stable command results

```ts
type CommandError =
  | "BATTLE_ENDED"
  | "UNKNOWN_ACTOR"
  | "NOT_CONTROLLABLE"
  | "ACTOR_DEAD"
  | "ACTOR_BROKEN"
  | "SKILLS_DISABLED"
  | "UNKNOWN_SKILL"
  | "NOT_CHANNEL"
  | "BUSY"
  | "COOLDOWN"
  | "NO_ENERGY"
  | "INVALID_TARGET"
  | "TARGET_DEAD"
  | "OUT_OF_RANGE"
  | "BLOCKED"
  | "INVALID_POINT"
  | "ZERO_DIRECTION"
  | "NO_FLANK_POSITION"
  | "QUEUE_FULL"
  | "NOT_ACTIVE"
  | "SYNTAX_ERROR"
  | "ASSERTION_FAILED";

interface CommandResult {
  ok: boolean;
  tick: number;
  sequence: number | null;
  code: CommandError | null;
  message: string;
  events: CombatEvent[];
}
```

Rejected commands do not alter gameplay state, command sequence counters, metrics, event IDs, or replay streams.

---

# 21. Predicates, assertions, and automatic pause

## 21.1 Predicate grammar

```ebnf
predicate      = term { ("and" | "or") term } ;

term           = ["not"] atom
               | ["not"] "(" predicate ")" ;

atom           = "tick" comparison integer
               | "result" equality result
               | "alive" unit
               | "dead" unit
               | "broken" unit
               | "vulnerable" unit
               | "casting" unit [skillId]
               | "channeling" unit [skillId]
               | "recovering" unit
               | "ready" actor slot
               | "target" unit equality unit
               | "taunted" unit
               | "threatened" unit
               | "hp" unit comparison integer
               | "hpPct" unit comparison decimal
               | "energy" unit comparison integer
               | "break" unit comparison integer
               | "distance" unit unit comparison distance
               | "at" unit point distance
               | "rear" unit unit
               | "flank" unit unit
               | "los" unit unit equality losState
               | "event" eventType [unit] ;

comparison     = "=" | "!=" | "<" | "<=" | ">" | ">=" ;
equality       = "=" | "!=" ;
losState       = "clear" | "covered" | "blocked" ;
```

Precedence:

```text
parentheses
not
and
or
```

`distance` uses surface gap.

`at` checks center distance against the supplied tolerance.

`hpPct` uses exact comparison against a percentage from `0` through `100`, permitting two decimal places.

`los` evaluates the direct trajectory.

`event` matches events emitted by the most recent completed step, with the optional unit matching actor or target.

`ready` tests lane, cooldown, Energy, actor availability, and skill enablement. It does not require a specific target.

## 21.2 Examples

```text
assert alive kurumi
assert energy ren >= 22
assert target sentinel = kurumi
assert channeling kurumi kurumi_taunt
assert rear ren sentinel
assert distance ren sentinel <= 0.85
assert los manami sentinel = clear
assert not broken simone
```

```text
advance until casting sentinel sentinel_cleave max 80
advance until threatened manami max 50
advance 30 until hpPct kurumi < 45
```

## 21.3 Automatic pause

```text
autopause add casting sentinel
autopause add casting mortar
autopause add broken sentinel
autopause add hpPct kurumi <= 40
autopause add threatened simone
autopause add event death
```

Each trigger receives a monotonically increasing controller-local ID.

Persistent predicates trigger on a false-to-true transition.

Event predicates trigger once for each matching completed step.

Evaluate predicates after each completed step.

When multiple triggers activate:

- Pause once.
- Return all matching trigger IDs in ascending order.
- Preserve their current truth state.

`advance N until predicate` checks its predicate immediately before the first step and after every completed step.

Stopping priorities:

1. Battle ends.
2. Explicit `until` condition.
3. Automatic pause trigger.
4. Requested tick budget exhausted.

```ts
interface AdvanceResult {
  startTick: number;
  endTick: number;
  advancedTicks: number;
  reason: "terminal" | "condition" | "autopause" | "budget";
  triggerIds: number[];
  events: CombatEvent[];
}
```

Autopause configuration belongs to the controller. It must not alter combat rules or replay state.

---

# 22. Observation formats and preview

## 22.1 Compact observation

Required human-readable fields:

```text
FIRST BREACH | tick 0/450 | 0.0s | RUNNING

ALLY       HP       EN    BR       POSITION      TARGET    ACTION
Ren        460/460  100   0/100    4.30,6.10     -         Guard
Kurumi     860/860  100   0/160    6.00,8.00     -         Guard
Manami     370/370  100   0/85     3.30,9.30     Sentinel  Guard
Simone     390/390  100   0/90     3.30,6.90     -         Guard

ENEMY      HP         EN   BR       POSITION      TARGET    ACTION
Sentinel   1550/1550  100  0/180    11.60,8.00    Kurumi   Idle
Mortar     650/650    100  0/105    17.80,8.00    Kurumi   Idle
Hound      430/430    100  0/90     13.00,4.80    Kurumi   Idle
```

The example illustrates the format. Actual rows must always come from simulation state.

Active executions use explicit timing:

```text
Sentinel  Frontal Cleave Attack | CAST 5/13 | 0.8s left | → Kurumi
Kurumi    AoE Taunt Channel     | CHANNEL ∞ | Sentinel, Hound
Manami    Arcing Area Barrage   | CHANNEL 3/7 | → (11.60,8.00)
Ren       Back Melee Attack     | RECOVER 2/4 | 0.2s left
```

## 22.2 Full observation

`observe full` must include:

- Compact table.
- Facing vectors.
- Current navigation intent.
- Path waypoints.
- Queue contents.
- Q/E name, Energy cost, readiness, and cooldown.
- Active phase details for both lanes.
- Current status effects.
- Current facing classification against every enemy.
- Every targeting edge.
- Enemy threat tables.
- Obstacle Health.
- Recent events.
- Combat metrics.
- ASCII map.

## 22.3 JSON observation

`observe json` emits exactly one serialized `Observation`.

No informal explanatory text may surround JSON output in machine-readable mode.

## 22.4 ASCII spatial map

```text
map
map 0.5
map 1
```

The optional argument specifies display sampling resolution in meters.

Default resolution is `0.5 m`.

This is a display-only rasterization.

Symbols:

| Symbol | Meaning |
|---|---|
| `1` | Ren |
| `2` | Kurumi |
| `3` | Manami |
| `4` | Simone |
| `S` | Sentinel |
| `M` | Mortar |
| `H` | Hound |
| `#` | High obstacle |
| `=` | Low obstacle |
| `!` | Enemy committed footprint |
| `+` | Allied committed footprint |
| `*` | Multiple unit centers in the same display sample |
| `.` | Empty ground |

Display precedence:

```text
unit overlap
unit
obstacle
enemy footprint
allied footprint
empty
```

Unit centers are assigned to a display sample by integer floor division.

Obstacle and footprint samples use cell-center testing.

Print exact coordinates below the map so overlapping symbols remain individually identifiable.

If resolution would exceed 200 columns or 100 rows, reject it with a display-resolution error.

## 22.5 Preview

```text
preview ren flank sentinel
preview ren cast Q sentinel
preview manami cast E 11.6 8
preview kurumi channel Q
preview simone cast Q kurumi
```

```ts
interface PreviewResult {
  ok: boolean;
  code: CommandError | null;
  actorId: string;
  skillId: string | null;

  targetId: string | null;
  targetPos: Vec2 | null;

  range: number | null;
  currentGap: number | null;
  trajectory: "clear" | "covered" | "blocked" | "none";

  footprint: Footprint;
  affectedIds: string[];

  positionClass: "front" | "flank" | "rear" | null;

  energyAfter: number | null;
  readyTick: number | null;
  castEndTick: number | null;
  pulseTicks: number[];
  recoverEndTick: number | null;

  predictedDamage: Record<string, number>;
  predictedBreak: Record<string, number>;
  predictedHealing: Record<string, number>;

  path: Vec2[];
  pathLength: number | null;
  arrivalTicks: number | null;
}
```

Preview uses the current static snapshot.

For multiple pulses, calculate sequential effects against cloned current resources, including Break, death, and vulnerability consequences.

The preview assumes stationary bodies, unchanged external actions, and no intervening enemy decisions.

For movement:

```text
arrivalTicks = ceilDiv(pathLength, actor.speed)
```

The preview must identify these timings as estimates whenever dynamic bodies could invalidate the path.

---

# 23. CLI specification

## 23.1 Build

Produce an ESM bundle:

```text
dist/combat-cli.mjs
```

The implementation may use `esbuild` for bundling.

The bundled CLI and browser must import the same simulation core source.

## 23.2 Global options

```text
--tuning <path>
--scenario <path>
--state <path>
--json
--disable-skills
```

Defaults:

```text
--tuning    content/combat/tuning.json
--scenario  content/combat/scenario.json
--state     .combat/session-v3.json
```

The CLI must use the working directory as the default content root.

## 23.3 Subcommands

| Subcommand | Contract |
|---|---|
| `validate` | Validate both content documents and all cross-references |
| `init` | Create a new paused session at tick zero |
| `observe` | Read observation without advancing |
| `exec` | Execute one DSL statement or multiline DSL string |
| `advance` | Advance a specified tick/time budget |
| `reset` | Recreate the session from its initial content |
| `run` | Execute a DSL file from a fresh engine unless `--resume` |
| `export-replay` | Write a complete replay document |
| `verify` | Re-execute a replay and verify deterministic equality |
| `baseline` | Run a specified baseline strategy |
| `serve` | Serve the browser prototype and content locally |

## 23.4 Invocation examples

```text
node dist/combat-cli.mjs validate

node dist/combat-cli.mjs init

node dist/combat-cli.mjs observe compact

node dist/combat-cli.mjs exec "kurumi channel Q"

node dist/combat-cli.mjs exec "kurumi move @front"

node dist/combat-cli.mjs advance 20

node dist/combat-cli.mjs observe full

node dist/combat-cli.mjs run scripts/first-breach.dsl

node dist/combat-cli.mjs export-replay replay.json

node dist/combat-cli.mjs verify replay.json

node dist/combat-cli.mjs baseline idle

node dist/combat-cli.mjs baseline rush

node dist/combat-cli.mjs baseline spam

node dist/combat-cli.mjs baseline script --script scripts/tactical.dsl

node dist/combat-cli.mjs baseline spam --disable-skills

node dist/combat-cli.mjs serve --port 4173
```

## 23.5 Session persistence

```ts
interface CombatSession {
  version: 3;
  replay: CombatReplay;
  controller: {
    selectedActorId: string;
    autopause: {
      id: number;
      predicate: string;
      previousValue: boolean;
    }[];
    nextTriggerId: number;
  };
}
```

Session restoration replays accepted commands to the stored tick.

A cached state snapshot may accelerate restoration only when verified against its replay.

Persist session updates atomically after successful mutating operations.

A failed assertion returns an error with its line number and current observation.

Batch scripts stop at the first error unless `--continue-on-error` is explicitly supplied.

## 23.6 Exit codes

| Code | Meaning |
|---:|---|
| 0 | Command completed successfully |
| 1 | Invocation or DSL syntax error |
| 2 | Content validation error |
| 3 | Rejected gameplay command |
| 4 | Failed assertion |
| 5 | Replay mismatch |
| 6 | Session or filesystem error |

A completed defeat or timeout is a valid simulation result and returns exit code zero.

Winning expectations must be enforced with assertions or certification checks.

## 23.7 Local server

Default address:

```text
http://127.0.0.1:4173/
```

Bind to loopback by default.

Serve the prototype and both JSON content documents.

Support direct browser reload into a fresh paused encounter.

No server-side simulation authority is required.

---

# 24. Replay format and parity

## 24.1 Replay schema

```ts
interface ReplayCommand {
  tick: number;
  sequence: number;
  command: CombatCommand;
}

interface CombatReplay {
  schemaVersion: 3;
  ruleset: "tactical-v3";
  replayVersion: 1;

  tuning: TuningConfig;
  scenario: ScenarioConfig;
  options: SimulationOptions;

  commands: ReplayCommand[];
  endTick: number;

  expectedState: CombatState;
  expectedEvents: CombatEvent[];
}
```

Replays embed their complete content snapshots.

Changing external tuning files must never alter an existing replay's outcome.

## 24.2 Recorded inputs

Record:

- Every accepted gameplay command.
- Command submission tick.
- Submission sequence.
- Simulation options.
- Final observed simulation tick.

Do not record as gameplay inputs:

- Camera motion.
- Selection.
- Hover state.
- Observation requests.
- Preview requests.
- Pauses.
- Autopause definitions.
- Wall-clock timing.
- Rejected commands.

A queued command is recorded at submission, and its later execution is generated by simulation.

## 24.3 Canonical serialization

Canonical equality uses:

1. Object keys sorted recursively in ascending ASCII order.
2. Arrays retained in their defined order.
3. Exact integer values.
4. Explicit null values.
5. Standard JSON string escaping.
6. No insignificant whitespace.
7. No omitted fields in defined runtime schemas.
8. No timestamps or environment metadata.

The resulting UTF-8 JSON must be byte-identical across Node and browser.

## 24.4 Verification

`verify` must:

1. Validate replay structure and embedded content.
2. Create a clean engine.
3. Submit commands at exact recorded boundaries and sequence.
4. Advance to `endTick`.
5. Include any commands recorded at that final boundary.
6. Compare canonical final state.
7. Compare the complete canonical event stream.
8. Report the first mismatch with JSON Pointer, expected value, actual value, and tick when available.

Rejected or impossible replay commands fail verification.

A replay may end before the battle finishes.

---

# 25. Browser API

Expose the following API on the prototype page:

```ts
interface RobotRpgApi {
  readonly version: "3.0.0";
  readonly ruleset: "tactical-v3";

  observe(): Observation;
  observeText(mode?: "compact" | "full"): string;

  exec(source: string): DslExecutionResult;
  advance(ticks: number): AdvanceResult;
  preview(source: string): PreviewResult;

  pause(): void;
  resume(): void;
  isPaused(): boolean;

  reset(): Observation;
  exportReplay(): CombatReplay;

  verifyReplay(replay: CombatReplay): VerificationResult;
  loadReplay(replay: CombatReplay): Observation;

  getContent(): {
    tuning: TuningConfig;
    scenario: ScenarioConfig;
  };
}

declare global {
  interface Window {
    __ROBOT_RPG__: RobotRpgApi;
  }
}
```

```ts
interface DslExecutionResult {
  ok: boolean;
  tick: number;
  output: string;
  results: unknown[];
  error: {
    line: number;
    code: string;
    message: string;
  } | null;
}

interface VerificationResult {
  ok: boolean;
  tick: number;
  mismatchPath: string | null;
  expected: unknown;
  actual: unknown;
}
```

Browser examples:

```ts
window.__ROBOT_RPG__.pause();

window.__ROBOT_RPG__.exec(`
  kurumi channel Q
  kurumi move @front
  ren move @north_route
`);

window.__ROBOT_RPG__.advance(15);

window.__ROBOT_RPG__.observe();

window.__ROBOT_RPG__.preview(
  "manami cast E 11.6 8"
);

window.__ROBOT_RPG__.exportReplay();
```

Explicit API advancement executes synchronously and leaves the browser paused.

`exec()` does not implicitly advance time except through DSL `advance` statements.

`loadReplay()` must validate and verify before replacing the live engine, then pause at the replay's final boundary.

`verifyReplay()` must leave the live engine unchanged.

---

# 26. Baseline policies

Baselines are deterministic reference players used to audit scenario balance.

The simulation must never receive a baseline identifier. Baselines operate exclusively through ordinary commands and public observations.

## 26.1 Idle

```text
Issue no commands.
Allow all autonomous behaviors.
Advance until terminal.
```

Measures ordinary squad competence without tactical intervention.

## 26.2 Rush

At tick zero and whenever the current common target dies:

1. Select the nearest living enemy to Kurumi.
2. Break ties by enemy declaration order.
3. Issue `focus` against that enemy to every living allied pilot.
4. Use no skills.

If Kurumi dies, use the first surviving ally in declaration order as the distance reference.

Advance until terminal.

## 26.3 Spam

Every five ticks, including tick zero, process living pilots in declaration order.

Choose the nearest living enemy to each pilot by surface gap, then enemy declaration order.

If the pilot has no active finite movement intent and the enemy differs from its focus target, issue focus when the foreground lane is free.

Then attempt skills in the following order:

| Pilot | First attempt | Second attempt |
|---|---|---|
| Ren | Q against nearest enemy | E toward nearest enemy |
| Kurumi | Q if inactive | E against nearest enemy |
| Manami | Q against nearest enemy | E centered on nearest enemy |
| Simone | Q on lowest-HP-percentage ally missing at least 1 HP | E against nearest enemy |

Rules:

- Stop after one successful skill activation per pilot per decision.
- Skip invalid attempts.
- Clamp Ren's dash endpoint to maximum displacement.
- No deliberate flanking.
- No threat analysis.
- No telegraph avoidance.
- No interrupt timing.
- No coordinated vulnerability timing.
- No Energy reservation.
- No intentional positioning beyond focus.

Run until terminal.

## 26.4 Script

```text
baseline script --script <file>
```

Execute a supplied DSL script from a fresh engine.

After its final statement, continue the simulation without additional commands until terminal unless the script has already ended the battle.

Fail the run when the script contains a rejected command or failed assertion.

## 26.5 Disable skills

```text
--disable-skills
```

All allied Q/E activations must fail with `SKILLS_DISABLED`.

For a baseline, suppress attempted allied skill commands in its policy to avoid unnecessary error output.

Autonomous basic healing and attacks remain active.

## 26.6 Baseline report

```ts
interface BaselineReport {
  policy: "idle" | "rush" | "spam" | "script";
  skillsDisabled: boolean;
  scenarioId: string;
  result: BattleResult;
  endTick: number;

  survivingAllies: string[];
  survivingEnemies: string[];

  remainingAllyHp: number;
  remainingEnemyHp: number;

  totalAutoDamage: number;
  totalSkillDamage: number;
  totalHealing: number;
  totalInterrupts: number;
  totalBreaks: number;
  totalRearHits: number;

  metrics: CombatMetrics;
  replayVerified: boolean;
}
```

Report allied offensive totals separately from enemy totals.

All baseline results must support replay export and verification.

---

# 27. Top-down presentation specification

## 27.1 Camera

Use a full orthographic overhead camera.

If implemented using Three.js:

```text
camera.position = (arenaCenterX, cameraHeight, arenaCenterZ)
camera.up       = (0,0,-1)
camera.lookAt   = (arenaCenterX,0,arenaCenterZ)
```

World X maps to screen right.

World positive Z maps to screen down.

Requirements:

- Exact vertical viewing axis.
- No perspective.
- No camera tilt.
- No automatic camera rotation.
- No screen shake.
- No cinematic zoom during actions.
- Entire arena visible at initial zoom.
- Initial fit includes 5% padding.
- Camera remains controllable while paused.

A Canvas 2D renderer is also compliant when it implements identical authoritative geometry and controls.

## 27.2 Battlefield hierarchy

Render back to front:

1. Ground plane.
2. Arena boundaries.
3. Obstacles and cover.
4. Planned movement paths.
5. Skill ranges.
6. Enemy danger footprints.
7. Allied skill footprints.
8. Taunt radius.
9. Unit body circles.
10. Facing indicators.
11. Targeting lines and arrowheads.
12. Attack tracers, slashes, and impacts.
13. Unit nameplates and resource bars.
14. Cast/channel/recovery labels.
15. Floating damage and healing numbers.
16. Screen-space HUD.

Decorative artwork must not compete with combat information.

## 27.3 Visual language

| Element | Default color |
|---|---|
| Allied units | `#58B9FF` |
| Selected ally | `#FFFFFF` outer ring |
| Enemy units | `#FF665F` |
| Health | `#55D68B` |
| Energy | `#53BFFF` |
| Break | `#FFB84D` |
| Broken state | `#FFE16B` |
| Healing | `#68EFAD` |
| Vulnerability | `#D886FF` |
| Enemy danger | `#FF4B55` |
| Allied action area | `#55DFFF` |
| Taunt | `#FFCA58` |
| Low obstacle | `#778391` |
| High obstacle | `#394654` |

Color must be reinforced with labels, line patterns, and shapes.

## 27.4 Unit representations

Each living unit displays:

- Its true body radius.
- A filled team-colored center.
- A distinct pilot number or enemy letter.
- A directional triangle.
- A visible 120° forward arc.
- Name.
- Health bar and numeric Health.
- Energy bar.
- Break bar.
- Current target label.
- Current action and timer when present.

Example:

```text
KURUMI   712/860
HP ███████████░░
EN ████████░░░░
BR █████░░░░░░░
→ Sentinel
AoE Taunt Channel ∞
Interrupt Melee Attack
CAST █████░░░ 0.1s
```

When friendly bodies overlap, separate their UI labels using screen-space offsets and leader lines.

Never move their authoritative world positions for visual convenience.

## 27.5 Casting and performance readability

Every finite skill must display:

```text
[Literal skill name]
[Phase] [progress bar] [remaining seconds]
[Target name or ground coordinates]
```

Example:

```text
FRONTAL CLEAVE ATTACK
CAST ██████░░░░ 0.5s
→ Kurumi
```

Example:

```text
THREE ARCING AREA BOMBS
CHANNEL ████░░░░ 0.4s
→ (6.10, 6.40)
2 impacts remaining
```

For indefinite channels:

```text
AoE Taunt Channel ∞
Holding Sentinel, Hound
```

Display phase-specific progress.

Also expose total active execution remaining in the expanded selected-unit panel.

Recovery must use a visually distinct muted bar.

## 27.6 Targeting lines

All current targeting edges must be renderable simultaneously.

| Edge kind | Rendering |
|---|---|
| Allied basic attack | Thin blue arrow |
| Enemy basic attack | Thin red arrow |
| Healing | Green arrow |
| Focus | Blue dashed arrow |
| Ordinary aggro | Red dashed arrow |
| Forced aggro | Thick gold/red alternating arrow |
| Skill target | Thick solid arrow |
| Taunt membership | Gold dotted connection |

When multiple edges share endpoints:

- Offset parallel edges in screen space.
- Prefer skill edges visually.
- Preserve the arrowhead identifying the victim.
- Display a text target name on hover or selection.

When bodies overlap completely, draw a small labeled loop in screen space.

The selected actor's outgoing and incoming edges render at full opacity.

Other edges remain visible at reduced opacity.

## 27.7 Ground telegraphs

A committed area attack displays:

- High-contrast boundary.
- Semi-transparent interior.
- Literal skill name.
- Remaining time to first unresolved impact.
- Count of remaining impacts.
- Current caster-to-center targeting line.
- Highlighted threatened units.

Committed ground positions remain stationary.

Directional attacks display their complete cone or dash capsule.

An enemy attack that is interrupted must immediately remove its telegraph.

## 27.8 Basic attack visibility

Melee attacks:

- Draw a bright swept arc oriented toward the victim.
- Display a short impact flash.
- Display actual damage number.

Ranged attacks:

- Draw a tracer between recorded firing and receiving positions.
- Display a visible impact.
- Display damage.

Healing:

- Draw a green beam.
- Display actual restored Health using a `+` prefix.

Enemy attack effects must be equally readable.

Damage effects freeze with the simulation during tactical pause.

## 27.9 Persistent HUD

Top bar:

```text
FIRST BREACH       PAUSED       32.4s LEFT
Eliminate all enemies                       2 remaining
```

Bottom squad cards:

```text
1 REN             2 KURUMI          3 MANAMI          4 SIMONE
Health            Health            Health            Health
Energy            Energy            Energy            Energy
Break             Break             Break             Break
Target            Target            Target            Target
Q Back Melee...   Q AoE Taunt...    Q Single...       Q Heal Target
E Dash Forward... E Interrupt...    E Arcing...       E Increase...
```

The selected card expands to show complete skill names and exact numbers.

Maintain an optional right-side action monitor showing every current enemy and allied skill:

```text
ENEMY ACTIONS
Sentinel → Kurumi
Frontal Cleave Attack | 0.8s

Mortar → Ground (6.1,6.4)
Arcing Area Bomb | 1.2s

ALLY ACTIONS
Kurumi → Sentinel, Hound
AoE Taunt Channel | ∞
```

This monitor remains available when units overlap or lie outside the current camera viewport.

---

# 28. Human controls

| Control | Behavior |
|---|---|
| `1` | Select Ren |
| `2` | Select Kurumi |
| `3` | Select Manami |
| `4` | Select Simone |
| Left-click ally | Select |
| Left-click enemy | Inspect enemy |
| Right-click ground | Move selected ally |
| Right-click enemy | Focus enemy |
| `Q` | Activate or enter targeting mode for Q |
| `E` | Activate or enter targeting mode for E |
| Left-click valid target | Confirm targeted skill |
| Left-click valid ground | Confirm ground skill |
| `SHIFT` + command | Queue command |
| `X` | Stop movement, clear queue, cancel actions |
| `ESC` | Exit targeting mode |
| `SPACE` | Toggle pause |
| `TAB` | Toggle pause |
| `R` | Immediately restart encounter paused |
| `WASD` / Arrows | Pan camera |
| Mouse wheel | Zoom around cursor |
| `F` | Flank inspected enemy with selected ally |
| `H` | Hold position |
| `C` | Cancel active aura |
| `Home` | Refit arena |

Additional rules:

- Self skills activate immediately upon pressing their binding.
- A valid selected enemy does not cause a unit-target skill to auto-confirm. The player confirms the victim by clicking.
- During targeting mode, right-click cancels targeting.
- Suppress browser context menus on the combat viewport.
- Suppress browser focus traversal for TAB while the viewport owns keyboard focus.
- Ignore combat hotkeys while typing in text input.
- A rejected skill displays its exact reason.
- The active skill preview shows range, blocked targeting, footprint, and expected initial impact time.
- Dead squad members remain inspectable but cannot receive orders.

## 28.1 Overlapping unit selection

When multiple selectable bodies intersect the pointer:

1. Prefer the currently selected unit if present on the first click.
2. Otherwise choose nearest center.
3. Break ties using canonical actor order.
4. Repeated clicks at the same screen location cycle the candidates.

Squad number keys must always allow direct ally selection.

## 28.2 Real-time stepping

The browser controller maintains a real-time accumulator outside the core.

- Fixed simulation step is `100 ms`.
- Never execute fractional simulation steps.
- Process at most five steps per render frame.
- Retain excess accumulator time for later frames.
- On pause or resume, clear fractional accumulation.
- Suspend and pause on document visibility loss.
- Never advance while a tab is hidden.
- Initial state is paused.

All browser-issued orders enter the simulation at its current completed boundary.

---

# 29. Example tactical DSL session

The following is an illustrative opening sequence for the canonical scenario.

```text
# Establish the frontline.
kurumi channel Q
kurumi move @front

# Establish separate routes and firing positions.
ren move @north_route
manami move @firing_position
simone move @support_position

# Watch important enemy decisions.
autopause add casting sentinel
autopause add casting mortar
autopause add broken sentinel
autopause add hpPct kurumi <= 40

advance 30
observe full
map 0.5
```

Possible follow-up decisions:

```text
preview kurumi cast E sentinel
preview ren flank sentinel
preview manami cast E 11.6 8
preview simone cast E sentinel
```

A coordinated damage window might use:

```text
assert channeling kurumi kurumi_taunt
assert rear ren sentinel
assert distance ren sentinel <= 0.85

simone cast E sentinel
advance until vulnerable sentinel max 10

ren cast Q sentinel
manami cast Q sentinel

advance 15
observe compact
```

This example demonstrates the intended interaction model. It is not a certified winning replay. A winning script must be established against the implemented engine during Phase 4.

---

# 30. Required deterministic invariants

The engine must preserve these invariants after every accepted command and completed step.

1. **Integer state:** Every simulation numerical state field is a finite safe integer.
2. **Fixed clock:** A step advances exactly one tick.
3. **Pause integrity:** Pausing advances no gameplay timers or resources.
4. **Replay integrity:** Identical content and accepted inputs produce byte-identical canonical state and events.
5. **Health bounds:** Health always remains between zero and maximum.
6. **Energy bounds:** Energy always remains between zero and maximum.
7. **Break bounds:** Break always remains between zero and maximum.
8. **Death uniqueness:** A unit dies at most once.
9. **Dead-unit inactivity:** Dead units cannot move, attack, cast, regenerate, or block.
10. **Friendly freedom:** Allied bodies never collide or push one another.
11. **Hostile solidity:** Living opposing bodies never penetrate after movement.
12. **Enemy separation:** Living enemy bodies never penetrate one another.
13. **Obstacle integrity:** Living bodies never penetrate intact static obstacles.
14. **Arena integrity:** All living body footprints remain within bounds.
15. **Continuous motion:** No movement depends on grid coordinates or display samples.
16. **No tunneling:** All ordinary and dash movements are swept.
17. **Action exclusivity:** At most one foreground and one aura action exist per unit.
18. **Energy accounting:** Every successful skill charges exactly once.
19. **No refund:** Interrupting a skill never restores its Energy.
20. **Single dash hit:** Each dash activation hits each victim at most once.
21. **Pulse integrity:** A pulse executes only on its configured active tick.
22. **Taunt persistence:** Active taunt requires no repeated command or recurring cost.
23. **Telegraph integrity:** Committed ground and direction targets never home.
24. **Attack visibility:** Every successful basic action produces authoritative visual events.
25. **Observation purity:** Repeated observation and preview do not alter future behavior.
26. **Terminal freeze:** Finished battles cannot advance.
27. **Content isolation:** Tuning and scenario edits require no simulation source edits within supported mechanics.
28. **Command rejection purity:** Invalid commands have no gameplay side effects.
29. **Ordering integrity:** Target and effect ties are resolved exclusively by specified canonical rules.
30. **Controller separation:** Camera, pause UI, selection, and wall-clock state cannot affect combat calculations.

---

# 31. Acceptance test suite

Each test uses an isolated valid fixture with irrelevant threats moved out of range or placed into sufficiently long recovery.

Fixture setup may directly construct validated initial test states. Gameplay test actions must then run through the public simulation API.

## A. Continuous geometry and collision

### T01 — Exact decimal coordinates

Issue:

```text
ren move 6.125 7.375
```

With an unobstructed route, Ren must finish exactly at:

```text
x=6125
z=7375
```

No grid snapping is permitted.

### T02 — Diagonal speed bound

Move Ren toward a destination displaced by `10000,10000`.

After one tick:

```text
displacement² ≤ 400²
```

The position must advance along both axes.

### T03 — Allied pass-through

Place Ren at `(3000,5000)` and Kurumi at `(5000,5000)`.

Command Ren to `(7000,5000)`.

Ren must pass directly through Kurumi without a detour.

Kurumi's position must remain unchanged.

### T04 — Identical allied positions

Spawn all four allies at `(5000,5000)`.

Validation must accept the scenario.

After twenty stationary ticks, all four positions must remain identical.

### T05 — Ally blocks enemy

Place a stationary Kurumi at `(5000,5000)`.

Move a Hound along a constrained corridor directly toward her.

The Hound's final center distance must remain at least:

```text
650 + 450 = 1100 mm
```

Kurumi must receive zero collision displacement.

### T06 — Enemy blocks enemy

Place two Hounds on intersecting paths inside a corridor.

After each step:

```text
distSq(hound1,hound2) ≥ 900²
```

### T07 — Swept dash collision

Place an enemy between Ren and his dash endpoint.

Ren must stop at legal contact or the last legal integer position.

The enemy must receive exactly one dash hit.

### T08 — Rounded obstacle corner

Use an obstacle beginning at `(5000,5000)`.

A unit of radius `450` centered at `(4670,4670)` must be legal because:

```text
330² + 330² > 450²
```

A center at `(4700,4700)` must be illegal.

### T09 — Visibility graph routing

Place a high obstacle directly between Ren and a reachable destination.

Ren must navigate around the obstacle, remain within bounds, and arrive at the exact destination without penetration.

### T10 — Surface reach boundary

Place Ren and a Sentinel exactly `2050 mm` apart.

Their summed radii are `1200`.

Ren's Q range is `850`.

The attack must be legal at `2050` and illegal at `2051`.

---

## B. Height, trajectories, and facing

### T11 — Low-cover direct attack

Place an `800 mm` low obstacle between Manami and a target with both firing heights exceeding `800`.

Manami's direct attack must be `COVERED`.

Her Q must deal:

```text
floor(135 × 0.70) = 94
```

and exactly 25 Break.

### T12 — High-cover blocking

Replace the low obstacle with a `2600 mm` high obstacle.

Manami's Q must reject activation with `BLOCKED`.

Energy must remain unchanged.

### T13 — Arcing trajectory

With the same high obstacle, preview and activate Manami's E at a legal point behind it.

The arc must be clear using `arcHeight=4000`.

The initial cast must succeed.

### T14 — High arc obstruction

Increase the intervening obstacle height to `4000`.

The horizontal arc segment touches its top.

The arc must be blocked.

### T15 — Melee obstruction

Place an intact low obstacle between two otherwise in-range melee units.

A ground melee attack must be blocked.

### T16 — Rear and flank classification

For a Sentinel facing east:

- Ren west of Sentinel must be `rear`.
- Ren east of Sentinel must be `front`.
- Ren directly north of Sentinel must be `flank`.

The three corresponding Q damage values must be `165`, `60`, and `105`.

### T17 — Directional lock

Start Sentinel Cleave toward Kurumi.

Move Kurumi outside the cone during the cast.

The cone heading must remain unchanged.

The pulse must miss Kurumi if her new center is outside the footprint.

---

## C. Skill timing, resources, and interruptions

### T18 — Exact cast timing

Start Manami's Q at tick zero.

Expected:

- Tick 6 has no damage.
- Tick 7 begins channeling.
- Tick 8 has no damage.
- Tick 9 deals 135 damage before multipliers.
- Tick 10 begins recovery.
- Tick 14 is ready for a new foreground action, subject to cooldown.

### T19 — Pause freezes skill progress

Start a skill.

Advance two ticks and pause.

Repeated observations and presentation frames must produce unchanged action timing, Energy, position, and cooldowns.

### T20 — Persistent immediate taunt

Place Sentinel inside Kurumi's taunt range.

Issue:

```text
kurumi channel Q
```

At the same boundary:

```text
energy = 88
phase = channel
totalTicks = null
forcedTargetId = ally_kurumi
```

No advancement is required.

### T21 — No taunt maintenance

Maintain taunt for thirty ticks with one affected enemy and no other threat generation.

Expected:

```text
activation threat = 100
pulse threat = 3 × 25
total threat = 175
```

Energy must reflect only the initial cost and ordinary regeneration.

### T22 — Taunt and interrupt coexistence

With taunt active, use Kurumi E.

Both lanes must remain observable.

The enemy cast must be interrupted on E's first active pulse.

The aura must remain active.

### T23 — Previously committed enemy target

Begin a Mortar ground attack against Simone.

Activate Kurumi's taunt while the Mortar is within range.

The Mortar's aggro target must change immediately.

Its committed ground point must remain unchanged.

### T24 — Interrupt cost and cooldown

Interrupt Manami's Q after five cast ticks.

Her Q must deal zero damage.

The activation cost must remain spent.

The original cooldown ready tick must remain unchanged.

### T25 — Exact Break timing

Give an unbroken victim:

```text
break = 95
maxBreak = 100
```

Apply an attack with ten Break.

Expected:

- Triggering hit receives no broken multiplier.
- Break becomes 100.
- Victim cannot act for exactly 25 subsequent ticks.
- Additional Break is ignored.
- Break resets to zero at expiry.

### T26 — Combined damage multipliers

Apply Ren's rear Q to a sufficiently healthy, broken, vulnerable target.

Expected Health damage:

```text
371
```

Break application must be zero because the target is already broken.

### T27 — Energy regeneration boundaries

Spend 22 Energy at tick zero from a full 100-Energy Ren.

Expected Energy:

| Tick | Energy |
|---:|---:|
| 0 | 78 |
| 4 | 78 |
| 5 | 80 |
| 10 | 82 |

### T28 — Multi-pulse area

Keep one target inside Manami's E for all pulses.

With no multipliers or Break transition:

```text
Health damage = 126
Break = 27
```

A victim entering after pulse one must receive only the remaining eligible pulses.

### T29 — Destructible cover

Apply all three Manami E pulses to a low obstacle with 105 HP.

Expected obstacle Health:

```text
105 → 70 → 35 → 0
```

The obstacle must immediately disappear from subsequent movement and trajectory tests.

---

## D. Autonomous behavior and targeting

### T30 — Autonomous visible basic attack

Place Ren inside melee range with Q/E unused.

After one tick:

- Enemy loses ten Health.
- Enemy gains three Break.
- An `auto_attack` event exists.
- A `melee_slash` visual exists.
- A damage-number visual exists.
- Ren has a targeting edge to the victim.

### T31 — Ranged autonomous attack

Place Manami within clear basic range.

She must fire automatically without movement input.

A `ranged_tracer` event must contain the exact firing and receiving positions.

### T32 — Automatic support triage

Give Ren 50% HP and Kurumi 60% HP.

Place both within Simone's automatic healing range.

At Simone's basic readiness, Ren must receive 12 healing.

No offensive attack may occur on that same automatic action.

### T33 — Autonomous leash

Place a stationary enemy beyond Ren's basic attack range and outside his configured guard leash.

Ren must not pursue outside his allowed area.

An explicit `focus` command must permit pursuit beyond the leash.

### T34 — Manual override

Start Ren's Q and issue a normal move before its pulse.

Expected:

- Q is canceled.
- Energy remains spent.
- Recovery starts.
- Movement is permitted.
- Q produces no damage.

### T35 — Enemy threat ordering

Give two allies identical threat against an enemy.

The nearest must be selected.

At identical distances, the earlier ally declaration must win.

Active valid taunt must override both results.

---

## E. DSL, observations, validation, and replay

### T36 — Queue semantics

Issue:

```text
ren move 6 5
queue ren move 8 5
```

Ren must complete the first destination before beginning the second.

The second order cannot start more than once.

### T37 — Autopause edge triggering

Configure:

```text
autopause add casting sentinel
```

Advance through a Sentinel activation.

The controller must stop after its first completed casting step.

Resuming without a state transition must not immediately pause again on the same cast.

### T38 — Preview purity

Capture canonical state and complete events.

Run 100 previews and 100 observations.

Canonical state and events must remain identical.

The next ten simulation ticks must match an unobserved control engine.

### T39 — Invalid configuration rejection

Independently introduce:

- Unknown skill reference.
- Duplicate JSON key.
- Third skill binding.
- Non-integer speed.
- Invalid pulse tick.
- Overlapping enemies.
- Body inside high obstacle.
- A null duration on an ordinary attack.

Each mutation must fail validation with a stable JSON Pointer error.

### T40 — Replay round trip

Execute at least fifty accepted mixed commands across multiple ticks.

Export and verify the replay.

Final state and complete events must match canonical bytes exactly.

Changing a replay command must produce a verification error when it changes the expected result.

### T41 — Browser and Node parity

Run the same replay through:

```text
dist/combat-cli.mjs
window.__ROBOT_RPG__
```

Compare canonical state, complete event stream, action timing, body positions, targeting edges, and all metrics.

There must be zero differences.

### T42 — Terminal freeze

Arrange the death of the last enemy on the final permitted tick.

With one living ally, the result must be victory.

Subsequent `step()` and `advance()` calls must leave state unchanged.

Gameplay commands must return `BATTLE_ENDED`.

### T43 — External tuning effectiveness

Modify only Manami's Q base damage in a copied tuning document.

Repeat a fixed, unobstructed Q fixture.

The observed damage must change by exactly the configured amount without modifying simulation TypeScript.

### T44 — Full targeting and visual audit

Construct a simultaneous state containing:

- Active Kurumi taunt.
- Sentinel locked cone.
- Mortar ground attack.
- Manami ranged basic attack.
- Simone automatic healing.
- Ren manual movement.

Assert that the observation supplies every target, footprint, action name, applicable phase timer, attack visual, and affected taunt ID without querying renderer internals.

---

# 32. Phase 3 engineering audit gates

Phase 3 establishes mechanical correctness before tuning the encounter.

All gates must pass.

| Gate | Requirement |
|---|---|
| P3-01 | Both canonical JSON documents validate |
| P3-02 | All 44 acceptance tests pass |
| P3-03 | Simulation core has no prohibited runtime imports |
| P3-04 | All replay comparisons are byte-identical |
| P3-05 | Browser and Node execute identical simulations |
| P3-06 | All eight pilot skills and six enemy skills implement their specified timings |
| P3-07 | Allied overlap produces no movement or targeting defects |
| P3-08 | Swept collision prevents tunneling |
| P3-09 | All attacks and healing have observable visual events |
| P3-10 | Every targeted action displays a victim or fixed ground footprint |
| P3-11 | Indefinite taunt operates without repeated commands |
| P3-12 | Paused simulation is completely stationary |
| P3-13 | All CLI subcommands operate |
| P3-14 | Browser control mappings are functional |
| P3-15 | Numerical content can be tuned exclusively through JSON |

Additional required stress run:

- Execute each baseline ten times.
- Require identical outcomes, terminal ticks, metrics, and event streams across repetitions.
- Run at least 10,000 aggregate simulation ticks across valid fixtures.
- Check the deterministic invariants after every step.
- Require zero invariant failures.

Performance target on the development machine:

- Default encounter should sustain 10 Hz interactive simulation comfortably.
- A complete 450-tick headless encounter should execute in under two seconds after bundle startup.
- Performance optimizations may cache validated static geometry and equivalent visibility calculations.
- Optimizations must preserve canonical outputs.

A performance miss is an engineering optimization issue. It must never justify changing combat outcomes.

---

# 33. Phase 4 playtesting and balance certification

The canonical scenario is an initial tuning proposal. Its actual win conditions and tactical difficulty must be measured with the completed engine.

## 33.1 Certification gates

| Gate | Required result |
|---|---|
| P4-01 | `idle` loses |
| P4-02 | `rush` loses |
| P4-03 | `spam` loses |
| P4-04 | `spam --disable-skills` loses |
| P4-05 | A deliberate tactical DSL script wins |
| P4-06 | The winning script verifies in Node and browser |
| P4-07 | Winning script finishes by tick 420 |
| P4-08 | Winning script retains at least two living allies |
| P4-09 | Winning script uses no more than 36 accepted manual gameplay commands |
| P4-10 | Winning script activates Kurumi's taunt no more than twice |
| P4-11 | Winning script produces at least two successful Ren rear Q hits |
| P4-12 | Winning script causes at least one enemy Break |
| P4-13 | Winning script successfully interrupts or spatially avoids at least two committed enemy attacks |
| P4-14 | Allied deliberate skills account for at least 60% of total allied Health damage in the winning run |
| P4-15 | At least three different pilots contribute meaningful skill effects |
| P4-16 | No required visual information is hidden solely in debug output |
| P4-17 | The human owner can identify current enemy targets and committed attacks while paused |
| P4-18 | No ordinary combat responsibility requires repeated manual basic commands |

### Tactical avoidance measurement

A committed enemy attack counts as intentionally avoided when:

1. At least one ally intersects its footprint at activation.
2. That ally receives a subsequent manual movement command.
3. The ally is outside the footprint or behind valid occlusion at impact.
4. The ally takes no damage from that pulse.

Count at most one avoidance per enemy action instance.

Interrupts count once per successfully terminated enemy action.

### Meaningful pilot contribution

A pilot qualifies by completing at least one skill that:

- Deals positive damage.
- Restores positive Health.
- Successfully interrupts.
- Applies vulnerability followed by increased damage.
- Maintains forced aggro for at least ten enemy-ticks.

## 33.2 Tactical strategy diversity

After the first winning script is established, attempt two further approaches:

### Strategy A — Frontline control

- Kurumi establishes and maintains taunt.
- Ren exploits rear attacks.
- Simone coordinates vulnerability.
- Manami focuses priority targets.

### Strategy B — Artillery elimination

- Ren maneuvers toward the Mortar.
- Kurumi anchors the Sentinel.
- Manami pressures the Hound or Mortar.
- Simone supports separated positioning.

### Strategy C — Break coordination

- Time Kurumi's interrupt for Break accumulation.
- Concentrate Manami's burst and Ren's rear attack during Break.
- Use vulnerability to maximize the window.

Certification requires at least two distinct successful tactical scripts. Both must satisfy replay parity. At least one must satisfy every quantitative winning-script gate.

A strategy is distinct when its first eliminated enemy differs or its first ten accepted commands contain at least four different normalized gameplay commands.

## 33.3 Tuning priorities

Tune in this order:

1. Remove unavoidable, unreadable, or mechanically incorrect damage.
2. Ensure idle play loses.
3. Ensure uncontrolled skill spam loses.
4. Establish at least one satisfying tactical victory.
5. Reduce unnecessary command count.
6. Confirm the value of flanking and interruption.
7. Confirm survival substantially improves with good positioning.
8. Establish a second viable strategy.
9. Refine encounter duration.
10. Re-run all baselines, replay verification, and acceptance tests.

### Permitted Phase 4 tuning

Edit only:

```text
content/combat/tuning.json
content/combat/scenario.json
```

Permitted numerical changes include:

- Health.
- Energy.
- Break limits.
- Damage.
- Healing.
- Cooldowns.
- Skill timings.
- Movement speeds.
- Ranges.
- Taunt size.
- Threat values.
- Regeneration.
- Cover reduction.
- Spawn positions.
- Obstacles.
- Enemy composition.
- Encounter time limit.

If a desired playing style requires changing the mechanics themselves, classify it explicitly as a subsequent ruleset revision. Preserve the current replay contract for v3.

## 33.4 Required Phase 4 evidence

Produce:

```text
artifacts/combat-v3/
  validation.json
  acceptance-results.json
  baseline-idle.json
  baseline-rush.json
  baseline-spam.json
  baseline-no-skills.json
  tactical-a.dsl
  tactical-a.replay.json
  tactical-a.report.json
  tactical-b.dsl
  tactical-b.replay.json
  tactical-b.report.json
  parity-report.json
  balance-report.md
```

The balance report must include:

- Exact final content.
- Baseline results.
- Tactical outcomes.
- Victory margins.
- Manual command count.
- Auto versus skill damage contribution.
- Damage and healing by pilot.
- Taunt uptime.
- Enemy Break timestamps.
- Interrupts.
- Rear attacks.
- Avoided telegraphs.
- Remaining observed usability problems.

---

# 34. Definition of done

Tactical Combat v3 is complete when the human owner can:

1. Open First Breach in a browser and immediately understand the battlefield.
2. Move every pilot freely through continuous space.
3. Overlap friendly pilots without obstruction.
4. Physically intercept enemies with Kurumi.
5. Activate AoE Taunt Channel once and maintain frontline control through positioning.
6. Watch all four pilots fight autonomously at a modest baseline.
7. Identify every enemy's current victim and committed skill.
8. Pause during a real cast and inspect its remaining time and footprint.
9. Counter an enemy attack through movement, interruption, or healing.
10. Maneuver Ren behind a distracted enemy for substantial melee damage.
11. Exploit coordinated Break and vulnerability windows.
12. Win through deliberate tactical commands at a manageable command rate.
13. Reproduce the encounter exactly through the Text-DSL.
14. Replay it identically in Node and the browser.
15. Adjust encounter balance exclusively through external JSON.

**The defining quality of v3 is that routine competence belongs to the pilots, while consequential tactical decisions belong to the player.**

The specification is ready for implementation. The numerical balance and Phase 4 victory gates remain explicitly unverified until the engine is implemented and the prescribed playtests are executed.