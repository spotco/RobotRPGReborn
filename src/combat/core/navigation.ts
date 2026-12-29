import {
  ArenaDims,
  hasGroundLOS,
  isPositionLegal,
  isSweptMoveLegal,
  isUnitInRange,
} from './geometry';
import { ceilDist, ceilDiv, clampInt, distSqBig, normalize, roundDiv } from './math';
import { evaluateTerrainOnlyDirectLOS } from './projectiles';
import { checkBasicAttackEligibility } from './targeting';
import {
  collectTerrainWaypoints,
  computeSegmentTraversalCostFast,
  getGroundElevationAt,
  isSegmentElevationLegal,
  prepareCostModZones,
  TerrainGeometryContext,
} from './terrain';
import {
  Body,
  Heading,
  ObstacleState,
  PlatformConfig,
  RampConfig,
  Trajectory,
  TuningConfig,
  UnitState,
  Vec2,
} from './types';

const FLANK_ROTATIONS: ReadonlyArray<readonly [number, number]> = [
  [10000, 0],
  [8660, 5000],
  [8660, -5000],
  [5000, 8660],
  [5000, -8660],
];

const RING_FIXED_DIRECTIONS: ReadonlyArray<Heading> = [
  { x: 10000, z: 0 },
  { x: 9239, z: 3827 },
  { x: 7071, z: 7071 },
  { x: 3827, z: 9239 },
  { x: 0, z: 10000 },
  { x: -3827, z: 9239 },
  { x: -7071, z: 7071 },
  { x: -9239, z: 3827 },
  { x: -10000, z: 0 },
  { x: -9239, z: -3827 },
  { x: -7071, z: -7071 },
  { x: -3827, z: -9239 },
  { x: 0, z: -10000 },
  { x: 3827, z: -9239 },
  { x: 7071, z: -7071 },
  { x: 9239, z: -3827 },
];

export function getSolidBodiesForActor(
  actor: UnitState,
  units: ReadonlyArray<UnitState>
): Body[] {
  const solid: Body[] = [];
  for (const other of units) {
    if (!other.alive || other.id === actor.id) continue;
    if (actor.team === 'ally' && other.team === 'ally') continue;
    solid.push(other.body);
  }
  return solid;
}

function isSweptMoveLegalTerrain(
  a: Vec2,
  b: Vec2,
  movingRadius: number,
  arena: ArenaDims,
  obstacles: ReadonlyArray<ObstacleState>,
  solidBodies: ReadonlyArray<Body>,
  terrain?: TerrainGeometryContext
): boolean {
  if (!isSweptMoveLegal(a, b, movingRadius, arena, obstacles, solidBodies)) return false;
  if (terrain && (terrain.platforms.length > 0 || terrain.ramps.length > 0)) {
    if (!isSegmentElevationLegal(a, b, terrain.platforms, terrain.ramps, terrain.maxStepHeightMm)) {
      return false;
    }
  }
  return true;
}

/**
 * §6.4 Exact integer movement toward a point with descending k search.
 */
export function stepTowardPoint(
  current: Vec2,
  destination: Vec2,
  movementBudget: number,
  movingRadius: number,
  arena: ArenaDims,
  obstacles: ReadonlyArray<ObstacleState>,
  solidBodies: ReadonlyArray<Body>,
  terrain?: TerrainGeometryContext
): Vec2 {
  if (movementBudget <= 0) return { x: current.x, z: current.z };
  const dx = destination.x - current.x;
  const dz = destination.z - current.z;
  if (dx === 0 && dz === 0) return { x: current.x, z: current.z };

  const budgetSq = BigInt(movementBudget) * BigInt(movementBudget);
  if (
    distSqBig(current, destination) <= budgetSq &&
    isSweptMoveLegalTerrain(current, destination, movingRadius, arena, obstacles, solidBodies, terrain)
  ) {
    return { x: destination.x, z: destination.z };
  }

  const M = Math.max(Math.abs(dx), Math.abs(dz));
  const maxK = Math.min(M, movementBudget);
  const budgetSqNum = movementBudget * movementBudget;
  for (let k = maxK; k >= 1; k--) {
    const offX = dx >= 0 ? Math.floor((dx * k + Math.floor(M / 2)) / M) : -Math.floor((-dx * k + Math.floor(M / 2)) / M);
    const offZ = dz >= 0 ? Math.floor((dz * k + Math.floor(M / 2)) / M) : -Math.floor((-dz * k + Math.floor(M / 2)) / M);
    if (offX === 0 && offZ === 0) continue;
    if (offX * offX + offZ * offZ > budgetSqNum) continue;
    const cand: Vec2 = { x: current.x + offX, z: current.z + offZ };
    if (isSweptMoveLegalTerrain(current, cand, movingRadius, arena, obstacles, solidBodies, terrain)) {
      return cand;
    }
  }
  return { x: current.x, z: current.z };
}

export interface PathResult {
  reachable: boolean;
  path: Vec2[];
  length: number;
  destinationIndex: number;
}

/**
 * Pure unconstrained integer displacement toward destination using §6.4 descending k search (F-05).
 */
export function computeIdealStepTowardPoint(
  current: Vec2,
  destination: Vec2,
  movementBudget: number
): Vec2 {
  if (movementBudget <= 0) return { x: current.x, z: current.z };
  const dx = destination.x - current.x;
  const dz = destination.z - current.z;
  if (dx === 0 && dz === 0) return { x: current.x, z: current.z };

  const budgetSq = BigInt(movementBudget) * BigInt(movementBudget);
  if (distSqBig(current, destination) <= budgetSq) {
    return { x: destination.x, z: destination.z };
  }

  const M = Math.max(Math.abs(dx), Math.abs(dz));
  const maxK = Math.min(M, movementBudget);
  const budgetSqNum = movementBudget * movementBudget;
  for (let k = maxK; k >= 1; k--) {
    const offX =
      dx >= 0
        ? Math.floor((dx * k + Math.floor(M / 2)) / M)
        : -Math.floor((-dx * k + Math.floor(M / 2)) / M);
    const offZ =
      dz >= 0
        ? Math.floor((dz * k + Math.floor(M / 2)) / M)
        : -Math.floor((-dz * k + Math.floor(M / 2)) / M);
    if (offX === 0 && offZ === 0) continue;
    if (offX * offX + offZ * offZ <= budgetSqNum) {
      return { x: current.x + offX, z: current.z + offZ };
    }
  }
  return { x: current.x, z: current.z };
}

/**
 * Shared single-tick dash movement with exact obstruction detection against arena, obstacles, and solid bodies (F-05).
 */
export function computeDashStep(
  current: Vec2,
  targetPos: Vec2,
  dashStep: number,
  movingRadius: number,
  arena: ArenaDims,
  obstacles: ReadonlyArray<ObstacleState>,
  solidBodies: ReadonlyArray<Body>,
  terrain?: TerrainGeometryContext
): { next: Vec2; obstructed: boolean } {
  const ideal = computeIdealStepTowardPoint(current, targetPos, dashStep);
  const legal = stepTowardPoint(current, targetPos, dashStep, movingRadius, arena, obstacles, solidBodies, terrain);
  return {
    next: legal,
    obstructed: legal.x !== ideal.x || legal.z !== ideal.z,
  };
}

/**
 * §6.5 Continuous visibility graph + Dijkstra with canonical tie-breaking.
 * Optional leash constrains all intermediate and destination nodes to the allowed leash disk (F-22).
 */
export function findContinuousPath(
  start: Vec2,
  movingRadius: number,
  destinations: ReadonlyArray<Vec2>,
  arena: ArenaDims,
  obstacles: ReadonlyArray<ObstacleState>,
  solidBodies: ReadonlyArray<Body>,
  clearance: number,
  leash?: { post: Vec2; radius: number },
  terrain?: TerrainGeometryContext
): PathResult {
  if (destinations.length === 0) {
    return { reachable: false, path: [start], length: 0, destinationIndex: -1 };
  }

  const leashSq = leash ? BigInt(leash.radius) * BigInt(leash.radius) : null;
  const inLeash = (pt: Vec2): boolean =>
    !leash || leashSq === null || distSqBig(leash.post, pt) <= leashSq;

  const modZones = terrain ? prepareCostModZones(terrain.terrainZones) : [];
  const hasCostModZones = modZones.length > 0;
  let maxCombinedBoostBps = 10000;
  for (let i = 0; i < modZones.length; i++) {
    if (modZones[i].moveCostBps > 10000) {
      maxCombinedBoostBps = clampInt(roundDiv(maxCombinedBoostBps * modZones[i].moveCostBps, 10000), 10000, 25000);
    }
  }
  const intactObstacles = obstacles.some((o) => o.destroyed) ? obstacles.filter((o) => !o.destroyed) : obstacles;

  // Fast path for single destination with direct unobstructed segment (optimal by triangle inequality when uniform cost)
  if (destinations.length === 1 && !hasCostModZones) {
    const d0 = destinations[0];
    if (d0.x === start.x && d0.z === start.z) {
      return { reachable: true, path: [{ x: start.x, z: start.z }], length: 0, destinationIndex: 0 };
    }
    if (
      inLeash(d0) &&
      isPositionLegal(d0, movingRadius, arena, intactObstacles, solidBodies) &&
      isSweptMoveLegalTerrain(start, d0, movingRadius, arena, intactObstacles, solidBodies, terrain)
    ) {
      return {
        reachable: true,
        path: [
          { x: start.x, z: start.z },
          { x: d0.x, z: d0.z },
        ],
        length: ceilDist(start, d0),
        destinationIndex: 0,
      };
    }
  }

  const nodes: Vec2[] = [];
  const nodeKeyMap = new Map<string, number>();

  const addNode = (pt: Vec2, skipLegalCheck = false): number => {
    const key = `${pt.x},${pt.z}`;
    const existing = nodeKeyMap.get(key);
    if (existing !== undefined) return existing;
    if (!skipLegalCheck) {
      if (!inLeash(pt)) return -1;
      if (!isPositionLegal(pt, movingRadius, arena, intactObstacles, solidBodies)) {
        return -1;
      }
    }
    const idx = nodes.length;
    nodes.push({ x: pt.x, z: pt.z });
    nodeKeyMap.set(key, idx);
    return idx;
  };

  // 1. Current actor position (index 0)
  addNode(start, true);

  // 2. Valid destination candidates
  const destNodeIndices: Array<{ candIndex: number; nodeIndex: number }> = [];
  for (let ci = 0; ci < destinations.length; ci++) {
    const dest = destinations[ci];
    if (dest.x === start.x && dest.z === start.z) {
      // Already at a valid destination with cost 0!
      return { reachable: true, path: [{ x: start.x, z: start.z }], length: 0, destinationIndex: ci };
    }
    const ni = addNode(dest, false);
    if (ni !== -1) {
      destNodeIndices.push({ candIndex: ci, nodeIndex: ni });
    }
  }

  if (destNodeIndices.length === 0) {
    return { reachable: false, path: [{ x: start.x, z: start.z }], length: 0, destinationIndex: -1 };
  }

  // 3. Four clearance points around each intact obstacle
  const cObs = movingRadius + clearance;
  for (const obs of obstacles) {
    if (obs.destroyed) continue;
    addNode({ x: obs.minX - cObs, z: obs.minZ - cObs });
    addNode({ x: obs.maxX + cObs, z: obs.minZ - cObs });
    addNode({ x: obs.maxX + cObs, z: obs.maxZ + cObs });
    addNode({ x: obs.minX - cObs, z: obs.maxZ + cObs });
  }

  // 4. Eight clearance points around each solid living unit
  for (const body of solidBodies) {
    const R = movingRadius + body.radius + clearance;
    const a = ceilDiv(110 * R, 100);
    const b = ceilDiv(78 * R, 100);
    addNode({ x: body.x + a, z: body.z });
    addNode({ x: body.x + b, z: body.z + b });
    addNode({ x: body.x, z: body.z + a });
    addNode({ x: body.x - b, z: body.z + b });
    addNode({ x: body.x - a, z: body.z });
    addNode({ x: body.x - b, z: body.z - b });
    addNode({ x: body.x, z: body.z - a });
    addNode({ x: body.x + b, z: body.z - b });
  }

  // 5. v6 terrain waypoints (ramp entries/exits, platform corners, slow-zone corners)
  if (
    terrain &&
    (terrain.platforms.length > 0 || terrain.ramps.length > 0 || terrain.terrainZones.length > 0)
  ) {
    for (const wp of collectTerrainWaypoints(
      terrain.platforms,
      terrain.ramps,
      terrain.terrainZones,
      movingRadius,
      clearance
    )) {
      addNode(wp);
    }
  }

  const N = nodes.length;
  const INF = Number.MAX_SAFE_INTEGER;
  const dist = new Float64Array(N);
  dist.fill(INF);
  const pred = new Int32Array(N);
  pred.fill(-1);
  const visited = new Uint8Array(N);
  const isDest = new Uint8Array(N);
  for (let i = 0; i < destNodeIndices.length; i++) {
    isDest[destNodeIndices[i].nodeIndex] = 1;
  }
  dist[0] = 0;

  // Precompute sound admissible lower bound h[v] = min_{d in dests} lowerBound(v, d).
  // Any node u with dist[u] + h[u] > bestDestUpperBound (or edge with bestD + lb + h[v] > bestDestUpperBound)
  // can NEVER lie on an optimal or tied-optimal path to any destination, preserving 100% exact Dijkstra tie-breaking.
  const h = new Float64Array(N);
  const destCount = destNodeIndices.length;
  for (let i = 0; i < N; i++) {
    if (isDest[i]) {
      h[i] = 0;
      continue;
    }
    const ni = nodes[i];
    let minD = INF;
    for (let j = 0; j < destCount; j++) {
      const nd = nodes[destNodeIndices[j].nodeIndex];
      const d = ceilDist(ni, nd);
      if (d < minD) minD = d;
    }
    if (hasCostModZones && maxCombinedBoostBps > 10000) {
      // Provably hop-count-independent lower bound: each sub-segment rounds down by at most 0.5
      // so integer cost c >= 1 satisfies c / (c + 0.5) >= 2/3 for any number of hops.
      h[i] = Math.floor((minD * 20000) / (3 * maxCombinedBoostBps));
    } else {
      h[i] = minD;
    }
  }

  let bestDestUpperBound = INF;

  // Lazy visibility edge evaluation inside Dijkstra with exact upper-bound & admissible lower-bound pruning
  for (let step = 0; step < N; step++) {
    // Select unvisited node with lowest (dist, nodeIndex)
    let u = -1;
    let bestD = INF;
    for (let i = 0; i < N; i++) {
      if (visited[i]) continue;
      if (dist[i] < bestD) {
        bestD = dist[i];
        u = i;
      }
    }
    if (u === -1 || bestD === INF || bestD > bestDestUpperBound) break;
    visited[u] = 1;

    if (isDest[u]) {
      if (bestD < bestDestUpperBound) bestDestUpperBound = bestD;
      // Destinations do not need outgoing expansion to beat bestDestUpperBound (non-negative weights),
      // except strictly zero-length edges which cannot exist between distinct deduplicated nodes.
      continue;
    }

    // If even the admissible lower bound from u exceeds a known legal destination path, u cannot improve any optimal path
    if (bestD + h[u] > bestDestUpperBound) continue;

    const nu = nodes[u];
    for (let v = 0; v < N; v++) {
      if (visited[v] || v === u) continue;
      const nv = nodes[v];
      const len = ceilDist(nu, nv);
      let w: number;
      if (hasCostModZones) {
        const lb =
          maxCombinedBoostBps <= 10000
            ? len
            : Math.floor((len * 10000) / maxCombinedBoostBps) - 16;
        if (bestD + lb > dist[v] || bestD + lb + h[v] > bestDestUpperBound) continue;
        w = computeSegmentTraversalCostFast(nu, nv, len, modZones);
      } else {
        if (bestD + len > dist[v] || bestD + len + h[v] > bestDestUpperBound) continue;
        w = len;
      }
      const alt = bestD + w;
      if (alt > dist[v] || alt + h[v] > bestDestUpperBound) continue;
      if (alt === dist[v] && pred[v] !== -1 && u >= pred[v]) continue;
      if (!isSweptMoveLegalTerrain(nu, nv, movingRadius, arena, intactObstacles, solidBodies, terrain)) continue;
      dist[v] = alt;
      pred[v] = u;
      if (isDest[v] && alt < bestDestUpperBound) {
        bestDestUpperBound = alt;
      }
    }
  }

  let bestDestNode = -1;
  let bestCandIdx = -1;
  let bestLen = INF;
  for (const d of destNodeIndices) {
    const dl = dist[d.nodeIndex];
    if (dl < bestLen || (dl === bestLen && d.candIndex < bestCandIdx)) {
      bestLen = dl;
      bestDestNode = d.nodeIndex;
      bestCandIdx = d.candIndex;
    }
  }

  if (bestDestNode === -1 || bestLen === INF) {
    return { reachable: false, path: [{ x: start.x, z: start.z }], length: 0, destinationIndex: -1 };
  }

  const revPath: Vec2[] = [];
  let cur = bestDestNode;
  while (cur !== -1) {
    revPath.push({ x: nodes[cur].x, z: nodes[cur].z });
    cur = pred[cur];
  }
  revPath.reverse();
  return {
    reachable: true,
    path: revPath,
    length: bestLen,
    destinationIndex: bestCandIdx,
  };
}

export interface MoveAdvanceResult {
  position: Vec2;
  distanceMoved: number;
  reachedGoal: boolean;
}

/**
 * §6.5 Traverse multiple complete path segments up to movementBudget, subtracting ceiling distances.
 */
export function advanceAlongPath(
  start: Vec2,
  path: ReadonlyArray<Vec2>,
  movementBudget: number,
  movingRadius: number,
  arena: ArenaDims,
  obstacles: ReadonlyArray<ObstacleState>,
  solidBodies: ReadonlyArray<Body>,
  terrain?: TerrainGeometryContext
): MoveAdvanceResult {
  let cur: Vec2 = { x: start.x, z: start.z };
  let rem = movementBudget;
  let distanceMoved = 0;

  if (path.length <= 1) {
    return { position: cur, distanceMoved: 0, reachedGoal: true };
  }

  for (let i = 1; i < path.length; i++) {
    const wp = path[i];
    if (wp.x === cur.x && wp.z === cur.z) continue;
    const segLen = ceilDist(cur, wp);
    if (segLen <= rem && isSweptMoveLegalTerrain(cur, wp, movingRadius, arena, obstacles, solidBodies, terrain)) {
      cur = { x: wp.x, z: wp.z };
      distanceMoved += segLen;
      rem -= segLen;
      if (rem === 0) break;
    } else {
      const next = stepTowardPoint(cur, wp, rem, movingRadius, arena, obstacles, solidBodies, terrain);
      if (next.x !== cur.x || next.z !== cur.z) {
        distanceMoved += ceilDist(cur, next);
        cur = next;
      }
      break;
    }
  }

  const finalGoal = path[path.length - 1];
  const reachedGoal = cur.x === finalGoal.x && cur.z === finalGoal.z;
  return { position: cur, distanceMoved, reachedGoal };
}

/**
 * §6.6 Flank destination generation using target reverse heading and integer rotations.
 */
export function computeFlankDestination(
  actor: UnitState,
  target: UnitState,
  arena: ArenaDims,
  obstacles: ReadonlyArray<ObstacleState>,
  solidBodies: ReadonlyArray<Body>,
  clearance: number,
  terrain?: TerrainGeometryContext
): { destination: Vec2; path: Vec2[]; length: number } | null {
  const distance = actor.body.radius + target.body.radius + 300;
  const h = target.heading;

  for (const [cos, sin] of FLANK_ROTATIONS) {
    const rx = roundDiv(h.x * cos - h.z * sin, 10000);
    const rz = roundDiv(h.x * sin + h.z * cos, 10000);
    const dest: Vec2 = {
      x: target.body.x - roundDiv(rx * distance, 10000),
      z: target.body.z - roundDiv(rz * distance, 10000),
    };
    if (!isPositionLegal(dest, actor.body.radius, arena, obstacles, solidBodies)) continue;
    const res = findContinuousPath(
      actor.body,
      actor.body.radius,
      [dest],
      arena,
      obstacles,
      solidBodies,
      clearance,
      undefined,
      terrain
    );
    if (res.reachable) {
      return { destination: dest, path: res.path, length: res.length };
    }
  }
  return null;
}

/**
 * §6.7 Ring candidate generation for pursuit, focus, kite, and enemy engagement.
 */
export function generateRingCandidates(
  actor: UnitState,
  target: UnitState,
  desiredGap: number,
  _requiredTrajectory: Trajectory,
  maxAttackRange: number | null,
  tuning: TuningConfig,
  arena: ArenaDims,
  obstacles: ReadonlyArray<ObstacleState>,
  solidBodies: ReadonlyArray<Body>,
  units: ReadonlyArray<UnitState>,
  leash?: { post: Vec2; radius: number },
  terrain?: { platforms?: ReadonlyArray<PlatformConfig>; ramps?: ReadonlyArray<RampConfig> }
): Vec2[] {
  const ringRadius = actor.body.radius + target.body.radius + desiredGap;
  const toActorDir = normalize(
    { x: actor.body.x - target.body.x, z: actor.body.z - target.body.z },
    { x: -10000, z: 0 }
  );

  const dirs: Heading[] = [toActorDir, ...RING_FIXED_DIRECTIONS];
  const candidates: Vec2[] = [];
  const seen = new Set<string>();
  const uCfg = tuning.units[actor.unit];

  for (const dir of dirs) {
    const cx = target.body.x + roundDiv(dir.x * ringRadius, 10000);
    const cz = target.body.z + roundDiv(dir.z * ringRadius, 10000);
    const key = `${cx},${cz}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const candPos: Vec2 = { x: cx, z: cz };
    if (!isPositionLegal(candPos, actor.body.radius, arena, obstacles, solidBodies)) continue;

    if (leash && leash.radius > 0) {
      const leashLimit = BigInt(leash.radius);
      if (distSqBig(leash.post, candPos) > leashLimit * leashLimit) continue;
    }

    const candBody: Body = {
      x: cx,
      z: cz,
      y: actor.body.y,
      radius: actor.body.radius,
      height: actor.body.height,
    };
    const candElev =
      tuning.schemaVersion === 6 &&
      terrain &&
      ((terrain.platforms?.length ?? 0) > 0 || (terrain.ramps?.length ?? 0) > 0)
        ? getGroundElevationAt(candPos, terrain.platforms ?? [], terrain.ramps ?? [])
        : (actor.elevationMm ?? 0);

    if (maxAttackRange !== null) {
      if (!isUnitInRange(candBody, target.body, maxAttackRange)) {
        continue;
      }
      // §6.1 Use shared v4 eligibility from hypothetical center (excluding actor at old position)
      const chk = checkBasicAttackEligibility(
        actor,
        target,
        uCfg,
        tuning,
        arena,
        obstacles,
        units,
        candBody,
        terrain,
        candElev
      );
      if (!chk.eligible) continue;
    } else {
      // Kite candidate: if within auto range use full eligibility, else require unobstructed direct/ground LOS
      if (uCfg.auto.delivery.type === 'direct') {
        if (isUnitInRange(candBody, target.body, uCfg.auto.range)) {
          const chk = checkBasicAttackEligibility(
            actor,
            target,
            uCfg,
            tuning,
            arena,
            obstacles,
            units,
            candBody,
            terrain,
            candElev
          );
          if (!chk.eligible) continue;
        } else {
          const los = evaluateTerrainOnlyDirectLOS(
            candBody,
            target.body,
            tuning.constants.directGroundHeight,
            uCfg.auto.delivery.radius,
            obstacles,
            candElev,
            target.elevationMm ?? 0,
            terrain?.platforms,
            terrain?.ramps
          );
          if (los === 'blocked') continue;
        }
      } else {
        if (!hasGroundLOS(candBody, target.body, obstacles)) continue;
      }
    }

    candidates.push(candPos);
  }
  return candidates;
}

/**
 * Predict consecutive integer dash segments using shared obstruction logic (F-05, F-30).
 */
export function predictDashSegments(
  origin: Vec2,
  targetPos: Vec2,
  movingRadius: number,
  dashStep: number,
  remainingActiveTicks: number,
  arena: ArenaDims,
  obstacles: ReadonlyArray<ObstacleState>,
  solidBodies: ReadonlyArray<Body>,
  terrain?: TerrainGeometryContext
): Array<{ from: Vec2; to: Vec2 }> {
  const segs: Array<{ from: Vec2; to: Vec2 }> = [];
  let cur: Vec2 = { x: origin.x, z: origin.z };
  let stopped = false;
  for (let i = 0; i < remainingActiveTicks; i++) {
    if (stopped || (cur.x === targetPos.x && cur.z === targetPos.z)) {
      segs.push({ from: { ...cur }, to: { ...cur } });
      continue;
    }
    const step = computeDashStep(cur, targetPos, dashStep, movingRadius, arena, obstacles, solidBodies, terrain);
    segs.push({ from: { ...cur }, to: { ...step.next } });
    cur = step.next;
    if (step.obstructed) stopped = true;
  }
  return segs;
}

/**
 * Predict dash endpoint for capsule footprint display (§19.2, F-05).
 */
export function predictDashEndpoint(
  origin: Vec2,
  targetPos: Vec2,
  movingRadius: number,
  dashStep: number,
  remainingActiveTicks: number,
  arena: ArenaDims,
  obstacles: ReadonlyArray<ObstacleState>,
  solidBodies: ReadonlyArray<Body>,
  terrain?: TerrainGeometryContext
): Vec2 {
  const segs = predictDashSegments(
    origin,
    targetPos,
    movingRadius,
    dashStep,
    remainingActiveTicks,
    arena,
    obstacles,
    solidBodies,
    terrain
  );
  return segs.length > 0 ? segs[segs.length - 1].to : { x: origin.x, z: origin.z };
}
