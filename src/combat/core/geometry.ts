import { absBig, ceilSqrt, clampInt, distSqBig, dotBig, gcdBig, roundDivBig, toSafeInt } from './math';
import {
  Body,
  Heading,
  ObstacleState,
  PositionClass,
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

const SAFE_GEOM_COORD = 45_000_000;

export function bodyPenetratesObstacle(pos: Vec2, radius: number, obs: ObstacleState): boolean {
  if (obs.destroyed) return false;
  const qx = clampInt(pos.x, obs.minX, obs.maxX);
  const qz = clampInt(pos.z, obs.minZ, obs.maxZ);
  const dx = pos.x - qx;
  const dz = pos.z - qz;
  if (
    dx >= -SAFE_GEOM_COORD &&
    dx <= SAFE_GEOM_COORD &&
    dz >= -SAFE_GEOM_COORD &&
    dz <= SAFE_GEOM_COORD &&
    radius >= -SAFE_GEOM_COORD &&
    radius <= SAFE_GEOM_COORD
  ) {
    return dx * dx + dz * dz < radius * radius;
  }
  const bdx = BigInt(dx);
  const bdz = BigInt(dz);
  const r = BigInt(radius);
  return bdx * bdx + bdz * bdz < r * r;
}

export function pointInObstacleXZ(pos: Vec2, obs: ObstacleState): boolean {
  if (obs.destroyed) return false;
  return pos.x >= obs.minX && pos.x <= obs.maxX && pos.z >= obs.minZ && pos.z <= obs.maxZ;
}

export function circleIntersectsObstacleXZ(center: Vec2, radius: number, obs: ObstacleState): boolean {
  if (obs.destroyed) return false;
  const qx = clampInt(center.x, obs.minX, obs.maxX);
  const qz = clampInt(center.z, obs.minZ, obs.maxZ);
  const dx = center.x - qx;
  const dz = center.z - qz;
  if (
    dx >= -SAFE_GEOM_COORD &&
    dx <= SAFE_GEOM_COORD &&
    dz >= -SAFE_GEOM_COORD &&
    dz <= SAFE_GEOM_COORD &&
    radius >= -SAFE_GEOM_COORD &&
    radius <= SAFE_GEOM_COORD
  ) {
    return dx * dx + dz * dz <= radius * radius;
  }
  const bdx = BigInt(dx);
  const bdz = BigInt(dz);
  const r = BigInt(radius);
  return bdx * bdx + bdz * bdz <= r * r;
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
  return diskOverlaps90DegSector(origin, heading, originRadius + effectRange, target, target.radius);
}

/**
 * Exact BigInt disk-vs-120°-sector overlap test (for Kurumi Aegis Bulwark taunt & kinetic pulse).
 * Sector has apex `origin`, direction `heading`, full radius `fullRadius` (= originRadius + range),
 * half-angle 60° (cos 60° = 1/2, sin 60° ≈ 17321/20000).
 */
export function diskOverlaps120DegSector(
  origin: Vec2,
  heading: Heading,
  fullRadius: number,
  diskCenter: Vec2,
  diskRadius: number
): boolean {
  const vx = BigInt(diskCenter.x - origin.x);
  const vz = BigInt(diskCenter.z - origin.z);
  const v2 = vx * vx + vz * vz;
  const R = BigInt(fullRadius);
  const r = BigInt(diskRadius);
  const sumR = R + r;
  if (v2 > sumR * sumR) return false;
  if (v2 <= r * r) return true;

  const hx = BigInt(heading.x);
  const hz = BigInt(heading.z);
  const dotHV = hx * vx + hz * vz;
  const h2 = hx * hx + hz * hz;
  // Center inside the exact 120° angular wedge: dot >= 0 && 4*dot^2 >= h2*v2
  if (dotHV >= 0n && 4n * dotHV * dotHV >= h2 * v2) return true;

  // Otherwise test distance <= r to either finite ±60° boundary edge E1, E2 of length R.
  // E(+60°) = (hx*10000 - hz*17321, hz*10000 + hx*17321)
  // E(-60°) = (hx*10000 + hz*17321, hz*10000 - hx*17321)
  const C60 = 10000n;
  const S60 = 17321n;
  const edges: readonly [bigint, bigint][] = [
    [hx * C60 - hz * S60, hz * C60 + hx * S60],
    [hx * C60 + hz * S60, hz * C60 - hx * S60],
  ];
  const r2 = r * r;
  const R2 = R * R;

  for (const [ex, ez] of edges) {
    const q = ex * ex + ez * ez;
    if (q === 0n) continue;
    const d = ex * vx + ez * vz;
    if (d <= 0n) {
      if (v2 <= r2) return true;
    } else if (d * d <= R2 * q) {
      if (v2 * q - d * d <= r2 * q) return true;
    } else {
      const w = v2 + R2 - r2;
      if (w <= 0n) return true;
      if (w * w * q <= 4n * R2 * d * d) return true;
    }
  }
  return false;
}

export function isIn120DegCone(
  origin: Vec2,
  heading: Heading,
  originRadius: number,
  effectRange: number,
  target: Body
): boolean {
  return diskOverlaps120DegSector(origin, heading, originRadius + effectRange, target, target.radius);
}

/**
 * Exact rational Sutherland-Hodgman box-vs-120°-sector overlap test.
 */
export function boxOverlaps120DegSector(
  origin: Vec2,
  heading: Heading,
  fullRadius: number,
  obs: ObstacleState
): boolean {
  if (obs.destroyed) return false;
  if (origin.x >= obs.minX && origin.x <= obs.maxX && origin.z >= obs.minZ && origin.z <= obs.maxZ) {
    return true;
  }
  if (!circleIntersectsObstacleXZ(origin, fullRadius, obs)) {
    return false;
  }

  const ox = BigInt(origin.x);
  const oz = BigInt(origin.z);
  const minX = BigInt(obs.minX) - ox;
  const maxX = BigInt(obs.maxX) - ox;
  const minZ = BigInt(obs.minZ) - oz;
  const maxZ = BigInt(obs.maxZ) - oz;

  let poly: RatVec2[] = [
    { xn: minX, zn: minZ, d: 1n },
    { xn: maxX, zn: minZ, d: 1n },
    { xn: maxX, zn: maxZ, d: 1n },
    { xn: minX, zn: maxZ, d: 1n },
  ];

  const hx = BigInt(heading.x);
  const hz = BigInt(heading.z);
  const C60 = 10000n;
  const S60 = 17321n;
  // Inward normal to +60° ray (hx*C - hz*S, hz*C + hx*S) is (hz*C + hx*S, -(hx*C - hz*S))? Check dot(N, H):
  // Let ray+ = (hx*C - hz*S, hz*C + hx*S); inward normal N+ = (hx*S + hz*C, hz*S - hx*C):
  // dot(N+, H) = (hx^2 + hz^2)*S > 0, dot(N+, ray+) = 0!
  poly = clipPolygonHalfPlane(poly, hx * S60 + hz * C60, hz * S60 - hx * C60);
  if (poly.length === 0) return false;
  // Inward normal to -60° ray (hx*C + hz*S, hz*C - hx*S): N- = (hx*S - hz*C, hz*S + hx*C):
  // dot(N-, H) = (hx^2 + hz^2)*S > 0, dot(N-, ray-) = 0!
  poly = clipPolygonHalfPlane(poly, hx * S60 - hz * C60, hz * S60 + hx * C60);
  if (poly.length === 0) return false;

  const R = BigInt(fullRadius);
  const R2 = R * R;

  for (const p of poly) {
    if (p.xn * p.xn + p.zn * p.zn <= R2 * p.d * p.d) {
      return true;
    }
  }

  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const P = poly[i];
    const Q = poly[(i + 1) % n];
    const D = P.d * Q.d;
    const px = P.xn * Q.d;
    const pz = P.zn * Q.d;
    const qx = Q.xn * P.d;
    const qz = Q.zn * P.d;
    const dx = qx - px;
    const dz = qz - pz;
    const lenSq = dx * dx + dz * dz;
    if (lenSq === 0n) continue;
    const proj = -(px * dx + pz * dz);
    if (proj <= 0n || proj >= lenSq) continue;
    const cr = px * dz - pz * dx;
    const RD = R * D;
    if (cr * cr <= RD * RD * lenSq) {
      return true;
    }
  }

  return false;
}

/**
 * Exact BigInt disk-vs-150°-sector overlap test (for Kurumi wide-but-not-deep melee sweep autoattack).
 * Sector has apex `origin`, direction `heading`, full radius `fullRadius` (= originRadius + range),
 * half-angle 75° (cos 75° ≈ 2588/10000, sin 75° ≈ 9659/10000).
 */
export function diskOverlaps150DegSector(
  origin: Vec2,
  heading: Heading,
  fullRadius: number,
  diskCenter: Vec2,
  diskRadius: number
): boolean {
  const vx = BigInt(diskCenter.x - origin.x);
  const vz = BigInt(diskCenter.z - origin.z);
  const v2 = vx * vx + vz * vz;
  const R = BigInt(fullRadius);
  const r = BigInt(diskRadius);
  const sumR = R + r;
  if (v2 > sumR * sumR) return false;
  if (v2 <= r * r) return true;

  const hx = BigInt(heading.x);
  const hz = BigInt(heading.z);
  const dotHV = hx * vx + hz * vz;
  const h2 = hx * hx + hz * hz;
  const C75 = 2588n;
  const S75 = 9659n;
  // Center inside the 150° angular wedge: dot >= 0 && (10000 * dot)^2 >= C75^2 * h2 * v2
  const scale2 = 100000000n;
  const c2 = C75 * C75;
  if (dotHV >= 0n && scale2 * dotHV * dotHV >= c2 * h2 * v2) return true;

  // Otherwise test distance <= r to either finite ±75° boundary edge E1, E2 of length R.
  const edges: readonly [bigint, bigint][] = [
    [hx * C75 - hz * S75, hz * C75 + hx * S75],
    [hx * C75 + hz * S75, hz * C75 - hx * S75],
  ];
  const r2 = r * r;
  const R2 = R * R;

  for (const [ex, ez] of edges) {
    const q = ex * ex + ez * ez;
    if (q === 0n) continue;
    const d = ex * vx + ez * vz;
    if (d <= 0n) {
      if (v2 <= r2) return true;
    } else if (d * d <= R2 * q) {
      if (v2 * q - d * d <= r2 * q) return true;
    } else {
      const w = v2 + R2 - r2;
      if (w <= 0n) return true;
      if (w * w * q <= 4n * R2 * d * d) return true;
    }
  }
  return false;
}

/**
 * Exact rational Sutherland-Hodgman box-vs-150°-sector overlap test.
 */
export function boxOverlaps150DegSector(
  origin: Vec2,
  heading: Heading,
  fullRadius: number,
  obs: ObstacleState
): boolean {
  if (obs.destroyed) return false;
  if (origin.x >= obs.minX && origin.x <= obs.maxX && origin.z >= obs.minZ && origin.z <= obs.maxZ) {
    return true;
  }
  if (!circleIntersectsObstacleXZ(origin, fullRadius, obs)) {
    return false;
  }

  const ox = BigInt(origin.x);
  const oz = BigInt(origin.z);
  const minX = BigInt(obs.minX) - ox;
  const maxX = BigInt(obs.maxX) - ox;
  const minZ = BigInt(obs.minZ) - oz;
  const maxZ = BigInt(obs.maxZ) - oz;

  let poly: RatVec2[] = [
    { xn: minX, zn: minZ, d: 1n },
    { xn: maxX, zn: minZ, d: 1n },
    { xn: maxX, zn: maxZ, d: 1n },
    { xn: minX, zn: maxZ, d: 1n },
  ];

  const hx = BigInt(heading.x);
  const hz = BigInt(heading.z);
  const C75 = 2588n;
  const S75 = 9659n;
  poly = clipPolygonHalfPlane(poly, hx * S75 + hz * C75, hz * S75 - hx * C75);
  if (poly.length === 0) return false;
  poly = clipPolygonHalfPlane(poly, hx * S75 - hz * C75, hz * S75 + hx * C75);
  if (poly.length === 0) return false;

  const R = BigInt(fullRadius);
  const R2 = R * R;

  for (const p of poly) {
    if (p.xn * p.xn + p.zn * p.zn <= R2 * p.d * p.d) {
      return true;
    }
  }

  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const P = poly[i];
    const Q = poly[(i + 1) % n];
    const D = P.d * Q.d;
    const px = P.xn * Q.d;
    const pz = P.zn * Q.d;
    const qx = Q.xn * P.d;
    const qz = Q.zn * P.d;
    const dx = qx - px;
    const dz = qz - pz;
    const lenSq = dx * dx + dz * dz;
    if (lenSq === 0n) continue;
    const proj = -(px * dx + pz * dz);
    if (proj <= 0n || proj >= lenSq) continue;
    const cr = px * dz - pz * dx;
    const RD = R * D;
    if (cr * cr <= RD * RD * lenSq) {
      return true;
    }
  }

  return false;
}

/**
 * §5.2.2 Exact BigInt disk-vs-90°-sector overlap test.
 * Sector has apex `origin`, direction `heading`, full radius `fullRadius` (= originRadius + range).
 * Disk has center `diskCenter` and radius `diskRadius`.
 */
export function diskOverlaps90DegSector(
  origin: Vec2,
  heading: Heading,
  fullRadius: number,
  diskCenter: Vec2,
  diskRadius: number
): boolean {
  const vx = BigInt(diskCenter.x - origin.x);
  const vz = BigInt(diskCenter.z - origin.z);
  const v2 = vx * vx + vz * vz;
  const R = BigInt(fullRadius);
  const r = BigInt(diskRadius);
  const sumR = R + r;
  if (v2 > sumR * sumR) return false;
  if (v2 <= r * r) return true;

  const hx = BigInt(heading.x);
  const hz = BigInt(heading.z);
  const dotHV = hx * vx + hz * vz;
  const crossHV = hx * vz - hz * vx;
  const absCross = crossHV < 0n ? -crossHV : crossHV;

  // Center inside the 90° angular wedge: expanded radial check already passed.
  if (dotHV >= absCross) return true;

  // Otherwise test distance <= r to either finite radial edge E1, E2 of length R.
  const edges: readonly [bigint, bigint][] = [
    [hx - hz, hz + hx],
    [hx + hz, hz - hx],
  ];
  const r2 = r * r;
  const R2 = R * R;

  for (const [ex, ez] of edges) {
    const q = ex * ex + ez * ez;
    if (q === 0n) continue;
    const d = ex * vx + ez * vz;
    if (d <= 0n) {
      if (v2 <= r2) return true;
    } else if (d * d <= R2 * q) {
      if (v2 * q - d * d <= r2 * q) return true;
    } else {
      const w = v2 + R2 - r2;
      if (w <= 0n) return true;
      if (w * w * q <= 4n * R2 * d * d) return true;
    }
  }
  return false;
}

interface RatVec2 {
  xn: bigint;
  zn: bigint;
  d: bigint; // > 0n
}

function reduceRatVec2(xn: bigint, zn: bigint, d: bigint): RatVec2 {
  if (d < 0n) {
    xn = -xn;
    zn = -zn;
    d = -d;
  }
  const g = gcdBig(gcdBig(absBig(xn), absBig(zn)), d);
  return { xn: xn / g, zn: zn / g, d: d / g };
}

function clipPolygonHalfPlane(poly: RatVec2[], a: bigint, b: bigint): RatVec2[] {
  const n = poly.length;
  if (n === 0) return [];
  const out: RatVec2[] = [];
  for (let i = 0; i < n; i++) {
    const A = poly[i];
    const B = poly[(i + 1) % n];
    const fA = a * A.xn + b * A.zn;
    const fB = a * B.xn + b * B.zn;
    const inA = fA >= 0n;
    const inB = fB >= 0n;

    if (inA && inB) {
      out.push(B);
    } else if (inA && !inB) {
      if (fA === 0n) {
        out.push(A);
      } else {
        const sA = fA * B.d;
        const sB = fB * A.d;
        const den = sA - sB; // > 0
        const num = sA; // > 0
        const rem = den - num;
        out.push(
          reduceRatVec2(
            rem * A.xn * B.d + num * B.xn * A.d,
            rem * A.zn * B.d + num * B.zn * A.d,
            den * A.d * B.d
          )
        );
      }
    } else if (!inA && inB) {
      if (fB === 0n) {
        out.push(B);
      } else {
        const sA = fA * B.d;
        const sB = fB * A.d;
        const den = sB - sA; // > 0
        const num = -sA; // > 0
        const rem = den - num;
        out.push(
          reduceRatVec2(
            rem * A.xn * B.d + num * B.xn * A.d,
            rem * A.zn * B.d + num * B.zn * A.d,
            den * A.d * B.d
          )
        );
        out.push(B);
      }
    }
  }
  return out;
}

/**
 * §5.2.3 Exact rational Sutherland-Hodgman box-vs-90°-sector overlap test.
 */
export function boxOverlaps90DegSector(
  origin: Vec2,
  heading: Heading,
  fullRadius: number,
  obs: ObstacleState
): boolean {
  if (obs.destroyed) return false;
  if (origin.x >= obs.minX && origin.x <= obs.maxX && origin.z >= obs.minZ && origin.z <= obs.maxZ) {
    return true;
  }
  if (!circleIntersectsObstacleXZ(origin, fullRadius, obs)) {
    return false;
  }

  const ox = BigInt(origin.x);
  const oz = BigInt(origin.z);
  const minX = BigInt(obs.minX) - ox;
  const maxX = BigInt(obs.maxX) - ox;
  const minZ = BigInt(obs.minZ) - oz;
  const maxZ = BigInt(obs.maxZ) - oz;

  let poly: RatVec2[] = [
    { xn: minX, zn: minZ, d: 1n },
    { xn: maxX, zn: minZ, d: 1n },
    { xn: maxX, zn: maxZ, d: 1n },
    { xn: minX, zn: maxZ, d: 1n },
  ];

  const hx = BigInt(heading.x);
  const hz = BigInt(heading.z);
  // Half-plane 1: dot(H, V) + cross(H, V) = (hx - hz)*x + (hx + hz)*z >= 0
  poly = clipPolygonHalfPlane(poly, hx - hz, hx + hz);
  if (poly.length === 0) return false;
  // Half-plane 2: dot(H, V) - cross(H, V) = (hx + hz)*x + (hz - hx)*z >= 0
  poly = clipPolygonHalfPlane(poly, hx + hz, hz - hx);
  if (poly.length === 0) return false;

  const R = BigInt(fullRadius);
  const R2 = R * R;

  for (const p of poly) {
    if (p.xn * p.xn + p.zn * p.zn <= R2 * p.d * p.d) {
      return true;
    }
  }

  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const P = poly[i];
    const Q = poly[(i + 1) % n];
    const D = P.d * Q.d;
    const px = P.xn * Q.d;
    const pz = P.zn * Q.d;
    const qx = Q.xn * P.d;
    const qz = Q.zn * P.d;
    const dx = qx - px;
    const dz = qz - pz;
    const lenSq = dx * dx + dz * dz;
    if (lenSq === 0n) continue;
    // t = dot(-P, Q - P) / lenSq
    const proj = -(px * dx + pz * dz);
    if (proj <= 0n || proj >= lenSq) continue;
    const cr = px * dz - pz * dx;
    const RD = R * D;
    if (cr * cr <= RD * RD * lenSq) {
      return true;
    }
  }

  return false;
}

/**
 * §8.2 Test whether the open segment (0, 1) of A -> B enters the strict XZ interior
 * (minX, maxX) x (minZ, maxZ) of a box. Used for contacted-box splash occlusion.
 */
export function segmentEntersRectStrictInteriorXZ(
  a: Vec2,
  b: Vec2,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number
): boolean {
  let tMinNum = 0n;
  let tMinDen = 1n;
  let tMaxNum = 1n;
  let tMaxDen = 1n;

  const dx = BigInt(b.x - a.x);
  if (dx === 0n) {
    if (a.x <= minX || a.x >= maxX) return false;
  } else {
    const ax = BigInt(a.x);
    const n1 = dx > 0n ? BigInt(minX) - ax : ax - BigInt(maxX);
    const n2 = dx > 0n ? BigInt(maxX) - ax : ax - BigInt(minX);
    const den = dx > 0n ? dx : -dx;
    if (n1 * tMinDen > tMinNum * den) {
      tMinNum = n1;
      tMinDen = den;
    }
    if (n2 * tMaxDen < tMaxNum * den) {
      tMaxNum = n2;
      tMaxDen = den;
    }
    if (tMinNum * tMaxDen >= tMaxNum * tMinDen) return false;
  }

  const dz = BigInt(b.z - a.z);
  if (dz === 0n) {
    if (a.z <= minZ || a.z >= maxZ) return false;
  } else {
    const az = BigInt(a.z);
    const n1 = dz > 0n ? BigInt(minZ) - az : az - BigInt(maxZ);
    const n2 = dz > 0n ? BigInt(maxZ) - az : az - BigInt(minZ);
    const den = dz > 0n ? dz : -dz;
    if (n1 * tMinDen > tMinNum * den) {
      tMinNum = n1;
      tMinDen = den;
    }
    if (n2 * tMaxDen < tMaxNum * den) {
      tMaxNum = n2;
      tMaxDen = den;
    }
    if (tMinNum * tMaxDen >= tMaxNum * tMinDen) return false;
  }

  return tMinNum * tMaxDen < tMaxNum * tMinDen;
}

/**
 * §6.3.4 Exact radical number (p + q * sqrt(d)) / s with d >= 0, s > 0.
 */
export interface ExactRadical {
  p: bigint;
  q: bigint;
  d: bigint;
  s: bigint;
}

export function makeRational(num: bigint, den = 1n): ExactRadical {
  if (den === 0n) throw new Error('Zero denominator in ExactRadical');
  if (num === 0n) return { p: 0n, q: 0n, d: 0n, s: 1n };
  if (den < 0n) {
    num = -num;
    den = -den;
  }
  return { p: num, q: 0n, d: 0n, s: den };
}

export function makeRadical(p: bigint, q: bigint, d: bigint, s: bigint): ExactRadical {
  if (s === 0n) throw new Error('Zero denominator in ExactRadical');
  if (d < 0n) throw new Error('Negative radicand in ExactRadical');
  if (s < 0n) {
    p = -p;
    q = -q;
    s = -s;
  }
  if (q === 0n || d === 0n) {
    return { p, q: 0n, d: 0n, s };
  }
  return { p, q, d, s };
}

export function signOneRadical(a: bigint, b: bigint, d: bigint): -1 | 0 | 1 {
  if (b === 0n || d === 0n) {
    return a > 0n ? 1 : a < 0n ? -1 : 0;
  }
  if (a === 0n) {
    return b > 0n ? 1 : -1;
  }
  if ((a > 0n && b > 0n) || (a < 0n && b < 0n)) {
    return a > 0n ? 1 : -1;
  }
  const a2 = a * a;
  const b2d = b * b * d;
  if (a2 === b2d) return 0;
  if (a2 > b2d) return a > 0n ? 1 : -1;
  return b > 0n ? 1 : -1;
}

export function compareRadical(u: ExactRadical, v: ExactRadical): -1 | 0 | 1 {
  const a = u.p * v.s - v.p * u.s;
  const b = u.q * v.s;
  const c = -v.q * u.s;
  const d = u.d;
  const e = v.d;

  if (b !== 0n && c !== 0n && d === e) {
    return signOneRadical(a, b + c, d);
  }
  if (c === 0n || e === 0n) {
    return signOneRadical(a, b, d);
  }
  if (b === 0n || d === 0n) {
    return signOneRadical(a, c, e);
  }

  const sx = signOneRadical(a, b, d);
  const sc: -1 | 1 = c > 0n ? 1 : -1;
  if (sx === 0) return sc;
  if (sx === sc) return sx;

  // X = a + b*sqrt(d) and c*sqrt(e) have strictly opposite signs.
  // Compare X^2 - c^2*e = (a^2 + b^2*d - c^2*e) + (2*a*b)*sqrt(d).
  const sd = signOneRadical(a * a + b * b * d - c * c * e, 2n * a * b, d);
  if (sd === 0) return 0;
  return sd > 0 ? sx : sc;
}

/**
 * §6.3.4 Round linear interpolation a + (b - a) * u to nearest safe integer (halves away from zero),
 * for u in [0, 1], via exact radical binary search between segment bounds.
 */
export function roundInterpolatedCoord(a: number, b: number, u: ExactRadical): number {
  if (a === b) return a;
  const diff = BigInt(b - a);
  const P = BigInt(a) * u.s + diff * u.p;
  const Q = diff * u.q;
  const d = u.d;
  const s = u.s;

  if (Q === 0n || d === 0n) {
    return toSafeInt(roundDivBig(P, s));
  }

  const sgn = signOneRadical(P, Q, d);
  if (sgn === 0) return 0;

  const minBound = a < b ? a : b;
  const maxBound = a > b ? a : b;

  if (sgn > 0) {
    let lo = BigInt(minBound > 0 ? minBound : 0);
    let hi = BigInt(maxBound);
    while (lo < hi) {
      const mid = (lo + hi + 1n) >> 1n;
      if (signOneRadical(P - mid * s, Q, d) >= 0) {
        lo = mid;
      } else {
        hi = mid - 1n;
      }
    }
    const halfCheck = signOneRadical(2n * P - (2n * lo + 1n) * s, 2n * Q, d);
    return toSafeInt(halfCheck >= 0 ? lo + 1n : lo);
  } else {
    const Pn = -P;
    const Qn = -Q;
    let lo = BigInt(maxBound < 0 ? -maxBound : 0);
    let hi = BigInt(-minBound);
    while (lo < hi) {
      const mid = (lo + hi + 1n) >> 1n;
      if (signOneRadical(Pn - mid * s, Qn, d) >= 0) {
        lo = mid;
      } else {
        hi = mid - 1n;
      }
    }
    const halfCheck = signOneRadical(2n * Pn - (2n * lo + 1n) * s, 2n * Qn, d);
    return toSafeInt(-(halfCheck >= 0 ? lo + 1n : lo));
  }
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

  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const adx = dx < 0 ? -dx : dx;
  const adz = dz < 0 ? -dz : dz;
  if (
    adx <= 60_000_000 &&
    adz <= 60_000_000 &&
    Math.abs(minX - a.x) <= 60_000_000 &&
    Math.abs(maxX - a.x) <= 60_000_000 &&
    Math.abs(minZ - a.z) <= 60_000_000 &&
    Math.abs(maxZ - a.z) <= 60_000_000
  ) {
    let tMinNum = 0;
    let tMinDen = 1;
    let tMaxNum = 1;
    let tMaxDen = 1;
    if (dx === 0) {
      if (a.x < minX || a.x > maxX) return false;
    } else {
      const n1 = dx > 0 ? minX - a.x : a.x - maxX;
      const n2 = dx > 0 ? maxX - a.x : a.x - minX;
      if (n1 * tMinDen > tMinNum * adx) {
        tMinNum = n1;
        tMinDen = adx;
      }
      if (n2 * tMaxDen < tMaxNum * adx) {
        tMaxNum = n2;
        tMaxDen = adx;
      }
      if (tMinNum * tMaxDen > tMaxNum * tMinDen) return false;
    }
    if (dz === 0) {
      if (a.z < minZ || a.z > maxZ) return false;
    } else {
      const n1 = dz > 0 ? minZ - a.z : a.z - maxZ;
      const n2 = dz > 0 ? maxZ - a.z : a.z - minZ;
      if (n1 * tMinDen > tMinNum * adz) {
        tMinNum = n1;
        tMinDen = adz;
      }
      if (n2 * tMaxDen < tMaxNum * adz) {
        tMaxNum = n2;
        tMaxDen = adz;
      }
      if (tMinNum * tMaxDen > tMaxNum * tMinDen) return false;
    }
    return true;
  }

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



/**
 * Exact swept point-to-segment squared distance test:
 * returns true if minDist(C, seg(A, B)) < radius (strict) or <= radius (inclusive).
 */
export function pointCloserThanSegmentXY(
  a: Vec2,
  b: Vec2,
  cx: number,
  cz: number,
  radius: number,
  inclusive: boolean
): boolean {
  // Exact bounding-box reject (zero BigInt allocations when clearly outside)
  const minX = a.x < b.x ? a.x : b.x;
  const maxX = a.x > b.x ? a.x : b.x;
  if (cx < minX - radius || cx > maxX + radius) return false;
  const minZ = a.z < b.z ? a.z : b.z;
  const maxZ = a.z > b.z ? a.z : b.z;
  if (cz < minZ - radius || cz > maxZ + radius) return false;

  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const vx = cx - a.x;
  const vz = cz - a.z;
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
    const ex = cx - b.x;
    const ez = cz - b.z;
    const d2 = ex * ex + ez * ez;
    return inclusive ? d2 <= r2 : d2 < r2;
  }
  // Safe exact integer fast-path when cr^2 and r2*q are guaranteed < MAX_SAFE_INTEGER,
  // plus provably-sound float-band pre-reject (1e-9 margin >> 1e-15 double ULP) with exact BigInt tie-break.
  const adx = dx < 0 ? -dx : dx;
  const adz = dz < 0 ? -dz : dz;
  const avx = vx < 0 ? -vx : vx;
  const avz = vz < 0 ? -vz : vz;
  if (adx <= 4000 && adz <= 4000 && avx <= 4000 && avz <= 4000 && radius >= 0 && radius <= 4000) {
    const cr = dx * vz - dz * vx;
    const lhs = cr * cr;
    const rhs = r2 * q;
    return inclusive ? lhs <= rhs : lhs < rhs;
  }
  if (
    adx <= 60_000_000 &&
    adz <= 60_000_000 &&
    avx <= 60_000_000 &&
    avz <= 60_000_000 &&
    radius >= 0 &&
    radius <= 60_000_000
  ) {
    const cr = dx * vz - dz * vx;
    const lhsApprox = cr * cr;
    const rhsApprox = r2 * q;
    if (lhsApprox < rhsApprox * 0.999999999) return true;
    if (lhsApprox > rhsApprox * 1.000000001) return false;
  }
  const cr = BigInt(dx) * BigInt(vz) - BigInt(dz) * BigInt(vx);
  const lhs = cr * cr;
  const rhs = BigInt(r2) * BigInt(q);
  return inclusive ? lhs <= rhs : lhs < rhs;
}

export function pointCloserThanSegment(
  a: Vec2,
  b: Vec2,
  c: Vec2,
  radius: number,
  inclusive: boolean
): boolean {
  return pointCloserThanSegmentXY(a, b, c.x, c.z, radius, inclusive);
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
  // Check all 4 rectangle corners against movement segment (zero object allocations)
  if (pointCloserThanSegmentXY(a, b, obs.minX, obs.minZ, radius, false)) return true;
  if (pointCloserThanSegmentXY(a, b, obs.maxX, obs.minZ, radius, false)) return true;
  if (pointCloserThanSegmentXY(a, b, obs.maxX, obs.maxZ, radius, false)) return true;
  if (pointCloserThanSegmentXY(a, b, obs.minX, obs.maxZ, radius, false)) return true;
  return false;
}

export function capsuleIntersectsObstacleXZ(
  a: Vec2,
  b: Vec2,
  radius: number,
  obs: ObstacleState
): boolean {
  if (obs.destroyed) return false;
  const minX = a.x < b.x ? a.x : b.x;
  const maxX = a.x > b.x ? a.x : b.x;
  if (maxX + radius < obs.minX || minX - radius > obs.maxX) return false;
  const minZ = a.z < b.z ? a.z : b.z;
  const maxZ = a.z > b.z ? a.z : b.z;
  if (maxZ + radius < obs.minZ || minZ - radius > obs.maxZ) return false;

  if (segmentIntersectsRectXZ(a, b, obs.minX, obs.maxX, obs.minZ, obs.maxZ)) return true;
  if (circleIntersectsObstacleXZ(a, radius, obs)) return true;
  if (circleIntersectsObstacleXZ(b, radius, obs)) return true;
  if (pointCloserThanSegmentXY(a, b, obs.minX, obs.minZ, radius, true)) return true;
  if (pointCloserThanSegmentXY(a, b, obs.maxX, obs.minZ, radius, true)) return true;
  if (pointCloserThanSegmentXY(a, b, obs.maxX, obs.maxZ, radius, true)) return true;
  if (pointCloserThanSegmentXY(a, b, obs.minX, obs.maxZ, radius, true)) return true;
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
    const dx = pos.x - other.x;
    const dz = pos.z - other.z;
    const sumR = radius + other.radius;
    if (
      dx >= -SAFE_GEOM_COORD &&
      dx <= SAFE_GEOM_COORD &&
      dz >= -SAFE_GEOM_COORD &&
      dz <= SAFE_GEOM_COORD &&
      sumR <= SAFE_GEOM_COORD
    ) {
      if (dx * dx + dz * dz < sumR * sumR) return false;
    } else {
      const r = BigInt(sumR);
      if (distSqBig(pos, other) < r * r) return false;
    }
  }
  return true;
}
