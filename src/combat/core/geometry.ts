import { ceilSqrt, clampInt, distSqBig, dotBig } from './math';
import {
  Body,
  Heading,
  ObstacleState,
  PositionClass,
  Trajectory,
  TrajectoryResult,
  Vec2,
  Vec3,
} from './types';

export interface ArenaDims {
  width: number;
  depth: number;
}

export function surfaceGap(a: Body, b: Body): number {
  const d = ceilSqrt(distSqBig(a, b));
  const r = a.radius + b.radius;
  return d > r ? d - r : 0;
}

export function isUnitInRange(a: Body, b: Body, range: number): boolean {
  const limit = BigInt(a.radius + b.radius + range);
  return distSqBig(a, b) <= limit * limit;
}

export function isPointInRange(actor: Body, point: Vec2, range: number): boolean {
  const limit = BigInt(actor.radius + range);
  return distSqBig(actor, point) <= limit * limit;
}

export function isInCircleEffect(center: Vec2, effectRadius: number, target: Body): boolean {
  const limit = BigInt(effectRadius + target.radius);
  return distSqBig(center, target) <= limit * limit;
}

export function isBodyInArena(pos: Vec2, radius: number, arena: ArenaDims): boolean {
  return (
    pos.x >= radius &&
    pos.x <= arena.width - radius &&
    pos.z >= radius &&
    pos.z <= arena.depth - radius
  );
}

export function isPointInArena(pos: Vec2, arena: ArenaDims): boolean {
  return pos.x >= 0 && pos.x <= arena.width && pos.z >= 0 && pos.z <= arena.depth;
}

export function bodyPenetratesObstacle(pos: Vec2, radius: number, obs: ObstacleState): boolean {
  if (obs.destroyed) return false;
  const qx = clampInt(pos.x, obs.minX, obs.maxX);
  const qz = clampInt(pos.z, obs.minZ, obs.maxZ);
  const dx = BigInt(pos.x - qx);
  const dz = BigInt(pos.z - qz);
  const r = BigInt(radius);
  return dx * dx + dz * dz < r * r;
}

export function pointInObstacleXZ(pos: Vec2, obs: ObstacleState): boolean {
  if (obs.destroyed) return false;
  return pos.x >= obs.minX && pos.x <= obs.maxX && pos.z >= obs.minZ && pos.z <= obs.maxZ;
}

export function circleIntersectsObstacleXZ(center: Vec2, radius: number, obs: ObstacleState): boolean {
  if (obs.destroyed) return false;
  const qx = clampInt(center.x, obs.minX, obs.maxX);
  const qz = clampInt(center.z, obs.minZ, obs.maxZ);
  const dx = BigInt(center.x - qx);
  const dz = BigInt(center.z - qz);
  const r = BigInt(radius);
  return dx * dx + dz * dz <= r * r;
}

export function classifyPosition(
  defenderPos: Vec2,
  defenderHeading: Heading,
  attackerPos: Vec2
): PositionClass {
  const vx = attackerPos.x - defenderPos.x;
  const vz = attackerPos.z - defenderPos.z;
  if (vx === 0 && vz === 0) return 'front';
  const f = defenderHeading;
  const s = BigInt(f.x) * BigInt(vx) + BigInt(f.z) * BigInt(vz);
  const ff = BigInt(f.x) * BigInt(f.x) + BigInt(f.z) * BigInt(f.z);
  const vv = BigInt(vx) * BigInt(vx) + BigInt(vz) * BigInt(vz);
  const m = ff * vv;
  if (s < 0n && 4n * s * s >= m) return 'rear';
  if (s > 0n && 4n * s * s >= m) return 'front';
  return 'flank';
}

export function isIn90DegCone(
  origin: Vec2,
  heading: Heading,
  originRadius: number,
  effectRange: number,
  target: Body
): boolean {
  // Radial surface range check
  const limit = BigInt(originRadius + target.radius + effectRange);
  if (distSqBig(origin, target) > limit * limit) return false;
  const vx = target.x - origin.x;
  const vz = target.z - origin.z;
  if (vx === 0 && vz === 0) return true;
  const s = BigInt(heading.x) * BigInt(vx) + BigInt(heading.z) * BigInt(vz);
  if (s < 0n) return false;
  const ff = BigInt(heading.x) * BigInt(heading.x) + BigInt(heading.z) * BigInt(heading.z);
  const vv = BigInt(vx) * BigInt(vx) + BigInt(vz) * BigInt(vz);
  return 2n * s * s >= ff * vv;
}

/**
 * Exact rational slab intersection for a 3D closed segment P(t) = A + t*(B-A), t in [0,1],
 * against closed AABB [minX,maxX] x [minY,maxY] x [minZ,maxZ]. Touching counts as intersection!
 */
/**
 * Exact BigInt rational slab intersection for a 3D closed segment P(t) = A + t*(B-A), t in [0,1],
 * against closed AABB [minX,maxX] x [minY,maxY] x [minZ,maxZ]. Touching counts as intersection (§3.3, §5.4).
 */
export function segmentIntersectsAABB3DBig(
  ax: bigint,
  ay: bigint,
  az: bigint,
  bx: bigint,
  by: bigint,
  bz: bigint,
  minX: bigint,
  maxX: bigint,
  minY: bigint,
  maxY: bigint,
  minZ: bigint,
  maxZ: bigint
): boolean {
  if ((ax < minX && bx < minX) || (ax > maxX && bx > maxX)) return false;
  if ((az < minZ && bz < minZ) || (az > maxZ && bz > maxZ)) return false;
  if ((ay < minY && by < minY) || (ay > maxY && by > maxY)) return false;

  let tMinNum = 0n;
  let tMinDen = 1n;
  let tMaxNum = 1n;
  let tMaxDen = 1n;

  const dx = bx - ax;
  if (dx === 0n) {
    if (ax < minX || ax > maxX) return false;
  } else {
    const n1 = dx > 0n ? minX - ax : ax - maxX;
    const n2 = dx > 0n ? maxX - ax : ax - minX;
    const den = dx > 0n ? dx : -dx;
    if (n1 * tMinDen > tMinNum * den) {
      tMinNum = n1;
      tMinDen = den;
    }
    if (n2 * tMaxDen < tMaxNum * den) {
      tMaxNum = n2;
      tMaxDen = den;
    }
    if (tMinNum * tMaxDen > tMaxNum * tMinDen) return false;
  }

  const dy = by - ay;
  if (dy === 0n) {
    if (ay < minY || ay > maxY) return false;
  } else {
    const n1 = dy > 0n ? minY - ay : ay - maxY;
    const n2 = dy > 0n ? maxY - ay : ay - minY;
    const den = dy > 0n ? dy : -dy;
    if (n1 * tMinDen > tMinNum * den) {
      tMinNum = n1;
      tMinDen = den;
    }
    if (n2 * tMaxDen < tMaxNum * den) {
      tMaxNum = n2;
      tMaxDen = den;
    }
    if (tMinNum * tMaxDen > tMaxNum * tMinDen) return false;
  }

  const dz = bz - az;
  if (dz === 0n) {
    if (az < minZ || az > maxZ) return false;
  } else {
    const n1 = dz > 0n ? minZ - az : az - maxZ;
    const n2 = dz > 0n ? maxZ - az : az - minZ;
    const den = dz > 0n ? dz : -dz;
    if (n1 * tMinDen > tMinNum * den) {
      tMinNum = n1;
      tMinDen = den;
    }
    if (n2 * tMaxDen < tMaxNum * den) {
      tMaxNum = n2;
      tMaxDen = den;
    }
    if (tMinNum * tMaxDen > tMaxNum * tMinDen) return false;
  }

  return true;
}

export function segmentIntersectsAABB3D(
  a: Vec3,
  b: Vec3,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  minZ: number,
  maxZ: number
): boolean {
  // Exact AABB reject before BigInt slab math
  if ((a.x < minX && b.x < minX) || (a.x > maxX && b.x > maxX)) return false;
  if ((a.z < minZ && b.z < minZ) || (a.z > maxZ && b.z > maxZ)) return false;
  if ((a.y < minY && b.y < minY) || (a.y > maxY && b.y > maxY)) return false;
  return segmentIntersectsAABB3DBig(
    BigInt(a.x),
    BigInt(a.y),
    BigInt(a.z),
    BigInt(b.x),
    BigInt(b.y),
    BigInt(b.z),
    BigInt(minX),
    BigInt(maxX),
    BigInt(minY),
    BigInt(maxY),
    BigInt(minZ),
    BigInt(maxZ)
  );
}

export function segmentIntersectsRectXZ(
  a: Vec2,
  b: Vec2,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number
): boolean {
  if ((a.x < minX && b.x < minX) || (a.x > maxX && b.x > maxX)) return false;
  if ((a.z < minZ && b.z < minZ) || (a.z > maxZ && b.z > maxZ)) return false;
  return segmentIntersectsAABB3DBig(
    BigInt(a.x),
    0n,
    BigInt(a.z),
    BigInt(b.x),
    0n,
    BigInt(b.z),
    BigInt(minX),
    BigInt(maxX),
    0n,
    0n,
    BigInt(minZ),
    BigInt(maxZ)
  );
}

export function hasGroundLOS(a: Vec2, b: Vec2, obstacles: ReadonlyArray<ObstacleState>): boolean {
  for (const obs of obstacles) {
    if (obs.destroyed) continue;
    if (segmentIntersectsRectXZ(a, b, obs.minX, obs.maxX, obs.minZ, obs.maxZ)) return false;
  }
  return true;
}

export interface TrajectoryEvidence {
  result: TrajectoryResult;
  blockedBy: string | null;
  coveredBy: string[];
  arcOverWalls: string[];
}

export function evaluateDirectTrajectoryEvidence(
  a: Vec3,
  b: Vec3,
  obstacles: ReadonlyArray<ObstacleState>
): TrajectoryEvidence {
  // 3D collision wins over low cover; evaluate in caller/scenario order.
  for (const obs of obstacles) {
    if (obs.destroyed) continue;
    if (segmentIntersectsAABB3D(a, b, obs.minX, obs.maxX, 0, obs.height, obs.minZ, obs.maxZ)) {
      return { result: 'blocked', blockedBy: obs.id, coveredBy: [], arcOverWalls: [] };
    }
  }
  const coveredBy: string[] = [];
  for (const obs of obstacles) {
    if (obs.destroyed || obs.kind !== 'low') continue;
    if (segmentIntersectsRectXZ(a, b, obs.minX, obs.maxX, obs.minZ, obs.maxZ)) {
      coveredBy.push(obs.id);
    }
  }
  return {
    result: coveredBy.length > 0 ? 'covered' : 'clear',
    blockedBy: null,
    coveredBy,
    arcOverWalls: [],
  };
}

export function evaluateDirectTrajectory(
  a: Vec3,
  b: Vec3,
  obstacles: ReadonlyArray<ObstacleState>
): TrajectoryResult {
  return evaluateDirectTrajectoryEvidence(a, b, obstacles).result;
}

export function evaluateArcTrajectoryEvidence(
  from: Vec3,
  targetGround: Vec2,
  arcHeight: number,
  directGroundHeight: number,
  obstacles: ReadonlyArray<ObstacleState>
): TrajectoryEvidence {
  const p1: Vec3 = { x: from.x, y: arcHeight, z: from.z };
  const p2: Vec3 = { x: targetGround.x, y: arcHeight, z: targetGround.z };
  const p3: Vec3 = { x: targetGround.x, y: 0, z: targetGround.z };

  // Evaluate landing AND all three flight segments per obstacle in scenario order
  // so the first blocker in scenario order wins across every check.
  for (const obs of obstacles) {
    if (obs.destroyed) continue;
    if (
      pointInObstacleXZ(targetGround, obs) ||
      segmentIntersectsAABB3D(from, p1, obs.minX, obs.maxX, 0, obs.height, obs.minZ, obs.maxZ) ||
      segmentIntersectsAABB3D(p1, p2, obs.minX, obs.maxX, 0, obs.height, obs.minZ, obs.maxZ) ||
      segmentIntersectsAABB3D(p2, p3, obs.minX, obs.maxX, 0, obs.height, obs.minZ, obs.maxZ)
    ) {
      return { result: 'blocked', blockedBy: obs.id, coveredBy: [], arcOverWalls: [] };
    }
  }

  // Clear arc crossing a high wall whose direct trace to the same endpoint is blocked by that wall.
  const tgt3: Vec3 = { x: targetGround.x, y: directGroundHeight, z: targetGround.z };
  const arcOverWalls: string[] = [];
  for (const obs of obstacles) {
    if (obs.destroyed || obs.kind !== 'high') continue;
    if (
      segmentIntersectsRectXZ(from, tgt3, obs.minX, obs.maxX, obs.minZ, obs.maxZ) &&
      segmentIntersectsAABB3D(from, tgt3, obs.minX, obs.maxX, 0, obs.height, obs.minZ, obs.maxZ)
    ) {
      arcOverWalls.push(obs.id);
    }
  }
  return { result: 'clear', blockedBy: null, coveredBy: [], arcOverWalls };
}

export function evaluateArcTrajectory(
  from: Vec3,
  targetGround: Vec2,
  arcHeight: number,
  obstacles: ReadonlyArray<ObstacleState>
): TrajectoryResult {
  return evaluateArcTrajectoryEvidence(from, targetGround, arcHeight, 0, obstacles).result;
}

export function evaluateTrajectoryEvidence(
  trajectory: Trajectory,
  sourceBody: Body,
  targetBodyOrPoint: Body | Vec2,
  isTargetUnit: boolean,
  directGroundHeight: number,
  arcHeight: number,
  obstacles: ReadonlyArray<ObstacleState>
): TrajectoryEvidence {
  if (trajectory === 'none') {
    return { result: 'none', blockedBy: null, coveredBy: [], arcOverWalls: [] };
  }
  if (trajectory === 'ground') {
    for (const obs of obstacles) {
      if (obs.destroyed) continue;
      if (segmentIntersectsRectXZ(sourceBody, targetBodyOrPoint, obs.minX, obs.maxX, obs.minZ, obs.maxZ)) {
        return { result: 'blocked', blockedBy: obs.id, coveredBy: [], arcOverWalls: [] };
      }
    }
    return { result: 'clear', blockedBy: null, coveredBy: [], arcOverWalls: [] };
  }
  const src3: Vec3 = { x: sourceBody.x, y: sourceBody.height, z: sourceBody.z };
  if (trajectory === 'direct') {
    const tgtY = isTargetUnit ? (targetBodyOrPoint as Body).height : directGroundHeight;
    const tgt3: Vec3 = { x: targetBodyOrPoint.x, y: tgtY, z: targetBodyOrPoint.z };
    return evaluateDirectTrajectoryEvidence(src3, tgt3, obstacles);
  }
  return evaluateArcTrajectoryEvidence(src3, targetBodyOrPoint, arcHeight, directGroundHeight, obstacles);
}

export function evaluateTrajectory(
  trajectory: Trajectory,
  sourceBody: Body,
  targetBodyOrPoint: Body | Vec2,
  isTargetUnit: boolean,
  directGroundHeight: number,
  arcHeight: number,
  obstacles: ReadonlyArray<ObstacleState>
): TrajectoryResult {
  return evaluateTrajectoryEvidence(
    trajectory,
    sourceBody,
    targetBodyOrPoint,
    isTargetUnit,
    directGroundHeight,
    arcHeight,
    obstacles
  ).result;
}

/**
 * Exact swept point-to-segment squared distance test:
 * returns true if minDist(C, seg(A, B)) < radius (strict) or <= radius (inclusive).
 */
export function pointCloserThanSegment(
  a: Vec2,
  b: Vec2,
  c: Vec2,
  radius: number,
  inclusive: boolean
): boolean {
  // Exact bounding-box reject (zero BigInt allocations when clearly outside)
  const minX = a.x < b.x ? a.x : b.x;
  const maxX = a.x > b.x ? a.x : b.x;
  if (c.x < minX - radius || c.x > maxX + radius) return false;
  const minZ = a.z < b.z ? a.z : b.z;
  const maxZ = a.z > b.z ? a.z : b.z;
  if (c.z < minZ - radius || c.z > maxZ + radius) return false;

  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const vx = c.x - a.x;
  const vz = c.z - a.z;
  const q = dx * dx + dz * dz;
  const r2 = radius * radius;

  if (q === 0) {
    const d2 = vx * vx + vz * vz;
    return inclusive ? d2 <= r2 : d2 < r2;
  }
  const p = vx * dx + vz * dz;
  if (p <= 0) {
    const d2 = vx * vx + vz * vz;
    return inclusive ? d2 <= r2 : d2 < r2;
  }
  if (p >= q) {
    const ex = c.x - b.x;
    const ez = c.z - b.z;
    const d2 = ex * ex + ez * ez;
    return inclusive ? d2 <= r2 : d2 < r2;
  }
  const cr = BigInt(dx) * BigInt(vz) - BigInt(dz) * BigInt(vx);
  const lhs = cr * cr;
  const rhs = BigInt(r2) * BigInt(q);
  return inclusive ? lhs <= rhs : lhs < rhs;
}

/**
 * Exact rational ground LOS from the true nearest point on segment A->B to point C (F-04).
 * Never rounds or truncates the projected point before slab intersection.
 */
export function hasRationalGroundLOSFromSegment(
  a: Vec2,
  b: Vec2,
  c: Vec2,
  obstacles: ReadonlyArray<ObstacleState>
): boolean {
  const dx = BigInt(b.x - a.x);
  const dz = BigInt(b.z - a.z);
  const vx = BigInt(c.x - a.x);
  const vz = BigInt(c.z - a.z);
  const q = dx * dx + dz * dz;

  let qxNum: bigint;
  let qzNum: bigint;
  let den: bigint;

  if (q === 0n) {
    qxNum = BigInt(a.x);
    qzNum = BigInt(a.z);
    den = 1n;
  } else {
    const p = vx * dx + vz * dz;
    if (p <= 0n) {
      qxNum = BigInt(a.x);
      qzNum = BigInt(a.z);
      den = 1n;
    } else if (p >= q) {
      qxNum = BigInt(b.x);
      qzNum = BigInt(b.z);
      den = 1n;
    } else {
      qxNum = BigInt(a.x) * q + dx * p;
      qzNum = BigInt(a.z) * q + dz * p;
      den = q;
    }
  }

  const cxScaled = BigInt(c.x) * den;
  const czScaled = BigInt(c.z) * den;

  for (const obs of obstacles) {
    if (obs.destroyed) continue;
    if (
      segmentIntersectsAABB3DBig(
        qxNum,
        0n,
        qzNum,
        cxScaled,
        0n,
        czScaled,
        BigInt(obs.minX) * den,
        BigInt(obs.maxX) * den,
        0n,
        0n,
        BigInt(obs.minZ) * den,
        BigInt(obs.maxZ) * den
      )
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Nearest integer point on segment A->B to point C.
 */
export function nearestPointOnSegment(a: Vec2, b: Vec2, c: Vec2): Vec2 {
  const d: Vec2 = { x: b.x - a.x, z: b.z - a.z };
  const v: Vec2 = { x: c.x - a.x, z: c.z - a.z };
  const q = dotBig(d, d);
  if (q === 0n) return { x: a.x, z: a.z };
  const p = dotBig(v, d);
  if (p <= 0n) return { x: a.x, z: a.z };
  if (p >= q) return { x: b.x, z: b.z };
  const nx = a.x + Number((BigInt(d.x) * p) / q);
  const nz = a.z + Number((BigInt(d.z) * p) / q);
  return { x: nx, z: nz };
}

export function sweptSegmentPenetratesObstacle(
  a: Vec2,
  b: Vec2,
  radius: number,
  obs: ObstacleState
): boolean {
  if (obs.destroyed) return false;
  // Exact bounding-box reject
  const minX = a.x < b.x ? a.x : b.x;
  const maxX = a.x > b.x ? a.x : b.x;
  if (maxX + radius <= obs.minX || minX - radius >= obs.maxX) return false;
  const minZ = a.z < b.z ? a.z : b.z;
  const maxZ = a.z > b.z ? a.z : b.z;
  if (maxZ + radius <= obs.minZ || minZ - radius >= obs.maxZ) return false;

  // Minimum distance is 0 if segment intersects rectangle
  if (segmentIntersectsRectXZ(a, b, obs.minX, obs.maxX, obs.minZ, obs.maxZ)) return true;
  // Check both endpoints against rectangle
  if (bodyPenetratesObstacle(a, radius, obs)) return true;
  if (bodyPenetratesObstacle(b, radius, obs)) return true;
  // Check all 4 rectangle corners against movement segment
  if (pointCloserThanSegment(a, b, { x: obs.minX, z: obs.minZ }, radius, false)) return true;
  if (pointCloserThanSegment(a, b, { x: obs.maxX, z: obs.minZ }, radius, false)) return true;
  if (pointCloserThanSegment(a, b, { x: obs.maxX, z: obs.maxZ }, radius, false)) return true;
  if (pointCloserThanSegment(a, b, { x: obs.minX, z: obs.maxZ }, radius, false)) return true;
  return false;
}

export function isSweptMoveLegal(
  a: Vec2,
  b: Vec2,
  movingRadius: number,
  arena: ArenaDims,
  obstacles: ReadonlyArray<ObstacleState>,
  solidBodies: ReadonlyArray<Body>
): boolean {
  if (!isBodyInArena(a, movingRadius, arena) || !isBodyInArena(b, movingRadius, arena)) {
    return false;
  }
  for (const obs of obstacles) {
    if (sweptSegmentPenetratesObstacle(a, b, movingRadius, obs)) return false;
  }
  for (const other of solidBodies) {
    if (pointCloserThanSegment(a, b, other, movingRadius + other.radius, false)) return false;
  }
  return true;
}

export function isPositionStaticLegal(
  pos: Vec2,
  radius: number,
  arena: ArenaDims,
  obstacles: ReadonlyArray<ObstacleState>
): boolean {
  if (!isBodyInArena(pos, radius, arena)) return false;
  for (const obs of obstacles) {
    if (bodyPenetratesObstacle(pos, radius, obs)) return false;
  }
  return true;
}

export function isPositionLegal(
  pos: Vec2,
  radius: number,
  arena: ArenaDims,
  obstacles: ReadonlyArray<ObstacleState>,
  solidBodies: ReadonlyArray<Body>
): boolean {
  if (!isPositionStaticLegal(pos, radius, arena, obstacles)) return false;
  for (const other of solidBodies) {
    const r = BigInt(radius + other.radius);
    if (distSqBig(pos, other) < r * r) return false;
  }
  return true;
}
