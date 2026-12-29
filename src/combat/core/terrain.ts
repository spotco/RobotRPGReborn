import { ceilDist, ceilDiv, clampInt, distSqBig, roundDiv } from './math';
import {
  ObstacleConfig,
  PlatformConfig,
  RampConfig,
  TerrainZoneConfig,
  TuningConstants,
  Vec2,
} from './types';

export const DEFAULT_MAX_STEP_HEIGHT_MM = 450;
export const DEFAULT_HIGH_GROUND_THRESHOLD_MM = 500;
export const DEFAULT_HIGH_GROUND_DAMAGE_BPS = 11500;
export const DEFAULT_HIGH_GROUND_RANGE_BONUS_MM = 1000;

export interface TerrainGeometryContext {
  platforms: ReadonlyArray<PlatformConfig>;
  ramps: ReadonlyArray<RampConfig>;
  terrainZones: ReadonlyArray<TerrainZoneConfig>;
  maxStepHeightMm: number;
}

export function pointInRectInclusive(
  pt: Vec2,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number
): boolean {
  return pt.x >= minX && pt.x <= maxX && pt.z >= minZ && pt.z <= maxZ;
}

export function pointInTerrainZone(pt: Vec2, zone: TerrainZoneConfig): boolean {
  if (zone.shape === 'circle') {
    const cx = zone.x ?? 0;
    const cz = zone.z ?? 0;
    const r = BigInt(zone.radius ?? 0);
    return distSqBig(pt, { x: cx, z: cz }) <= r * r;
  }
  return pointInRectInclusive(pt, zone.minX ?? 0, zone.maxX ?? 0, zone.minZ ?? 0, zone.maxZ ?? 0);
}

export function diskOverlapsTerrainZone(center: Vec2, radius: number, zone: TerrainZoneConfig): boolean {
  if (zone.shape === 'circle') {
    const cx = zone.x ?? 0;
    const cz = zone.z ?? 0;
    const sumR = BigInt((zone.radius ?? 0) + radius);
    return distSqBig(center, { x: cx, z: cz }) <= sumR * sumR;
  }
  const minX = zone.minX ?? 0;
  const maxX = zone.maxX ?? 0;
  const minZ = zone.minZ ?? 0;
  const maxZ = zone.maxZ ?? 0;
  const qx = clampInt(center.x, minX, maxX);
  const qz = clampInt(center.z, minZ, maxZ);
  const dx = BigInt(center.x - qx);
  const dz = BigInt(center.z - qz);
  const r = BigInt(radius);
  return dx * dx + dz * dz <= r * r;
}

export function getTerrainZoneCenter(zone: TerrainZoneConfig): Vec2 {
  if (zone.shape === 'circle') {
    return { x: zone.x ?? 0, z: zone.z ?? 0 };
  }
  return {
    x: Math.floor(((zone.minX ?? 0) + (zone.maxX ?? 0)) / 2),
    z: Math.floor(((zone.minZ ?? 0) + (zone.maxZ ?? 0)) / 2),
  };
}

export interface PreparedModZone {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  moveCostBps: number;
  isCircle: boolean;
  cx: number;
  cz: number;
  radius: number;
  rSq: number;
}

export function prepareCostModZones(
  terrainZones: ReadonlyArray<TerrainZoneConfig>
): PreparedModZone[] {
  const out: PreparedModZone[] = [];
  for (const z of terrainZones) {
    if ((z.kind !== 'slow' && z.kind !== 'boost') || z.moveCostBps === undefined) continue;
    if (z.shape === 'circle') {
      const cx = z.x ?? 0;
      const cz = z.z ?? 0;
      const radius = z.radius ?? 0;
      out.push({
        minX: cx - radius,
        maxX: cx + radius,
        minZ: cz - radius,
        maxZ: cz + radius,
        moveCostBps: z.moveCostBps,
        isCircle: true,
        cx,
        cz,
        radius,
        rSq: radius <= 45_000_000 ? radius * radius : -1,
      });
    } else {
      out.push({
        minX: z.minX ?? 0,
        maxX: z.maxX ?? 0,
        minZ: z.minZ ?? 0,
        maxZ: z.maxZ ?? 0,
        moveCostBps: z.moveCostBps,
        isCircle: false,
        cx: 0,
        cz: 0,
        radius: 0,
        rSq: 0,
      });
    }
  }
  return out;
}

export function getGroundElevationAtXY(
  px: number,
  pz: number,
  platforms: ReadonlyArray<PlatformConfig>,
  ramps: ReadonlyArray<RampConfig>
): number {
  if (ramps.length > 0) {
    for (let i = 0; i < ramps.length; i++) {
      const ramp = ramps[i];
      if (px < ramp.minX || px > ramp.maxX || pz < ramp.minZ || pz > ramp.maxZ) continue;
      const span = ramp.axis === 'x' ? ramp.maxX - ramp.minX : ramp.maxZ - ramp.minZ;
      if (span <= 0) return ramp.fromElevationMm;
      const pos = ramp.axis === 'x' ? px - ramp.minX : pz - ramp.minZ;
      const tNum = ramp.ascendingDir === 1 ? pos : span - pos;
      const delta = ramp.toElevationMm - ramp.fromElevationMm;
      return ramp.fromElevationMm + roundDiv(delta * tNum, span);
    }
  }
  if (platforms.length > 0) {
    for (let i = 0; i < platforms.length; i++) {
      const plat = platforms[i];
      if (px >= plat.minX && px <= plat.maxX && pz >= plat.minZ && pz <= plat.maxZ) {
        return plat.elevationMm;
      }
    }
  }
  return 0;
}

/**
 * Deterministic integer millimeter elevation sampling.
 * Ramps linearly interpolate along their axis; platforms return flat elevationMm; default ground is 0.
 */
export function getGroundElevationAt(
  pt: Vec2,
  platforms: ReadonlyArray<PlatformConfig>,
  ramps: ReadonlyArray<RampConfig>
): number {
  return getGroundElevationAtXY(pt.x, pt.z, platforms, ramps);
}

/**
 * Compute deterministic movement speed multiplier in bps from slow/boost terrain zones.
 * Returns 10000 when no slow/boost zones apply.
 */
export function getMovementCostBpsAt(
  pt: Vec2,
  terrainZones: ReadonlyArray<TerrainZoneConfig>
): number {
  if (terrainZones.length === 0) return 10000;
  let bps = 10000;
  for (const z of terrainZones) {
    if (z.kind !== 'slow' && z.kind !== 'boost') continue;
    if (z.moveCostBps === undefined) continue;
    if (!pointInTerrainZone(pt, z)) continue;
    bps = roundDiv(bps * z.moveCostBps, 10000);
  }
  return clampInt(bps, 2000, 25000);
}

/**
 * Verify that moving from a to b never crosses an elevation drop/step > maxStepHeightMm
 * without traversing a smooth ramp.
 */
export function isSegmentElevationLegal(
  a: Vec2,
  b: Vec2,
  platforms: ReadonlyArray<PlatformConfig>,
  ramps: ReadonlyArray<RampConfig>,
  maxStepHeightMm = DEFAULT_MAX_STEP_HEIGHT_MM
): boolean {
  if (platforms.length === 0 && ramps.length === 0) return true;
  if (a.x === b.x && a.z === b.z) return true;

  const segMinX = a.x < b.x ? a.x : b.x;
  const segMaxX = a.x > b.x ? a.x : b.x;
  const segMinZ = a.z < b.z ? a.z : b.z;
  const segMaxZ = a.z > b.z ? a.z : b.z;

  // Exact O(1) AABB reject: if segment bbox touches no platform or ramp, elevation is identically 0 everywhere
  let anyRamp = false;
  for (let i = 0; i < ramps.length; i++) {
    const r = ramps[i];
    if (segMaxX >= r.minX && segMinX <= r.maxX && segMaxZ >= r.minZ && segMinZ <= r.maxZ) {
      anyRamp = true;
      break;
    }
  }
  let overlapPlatCount = 0;
  let allInsideSamePlat = false;
  for (let i = 0; i < platforms.length; i++) {
    const p = platforms[i];
    if (segMaxX >= p.minX && segMinX <= p.maxX && segMaxZ >= p.minZ && segMinZ <= p.maxZ) {
      overlapPlatCount++;
      if (
        !anyRamp &&
        a.x >= p.minX &&
        a.x <= p.maxX &&
        a.z >= p.minZ &&
        a.z <= p.maxZ &&
        b.x >= p.minX &&
        b.x <= p.maxX &&
        b.z >= p.minZ &&
        b.z <= p.maxZ
      ) {
        allInsideSamePlat = true;
      }
    }
  }
  if (!anyRamp && overlapPlatCount === 0) return true;
  if (!anyRamp && overlapPlatCount === 1 && allInsideSamePlat) return true;

  const dist = ceilDist(a, b);
  // Fine integer sampling (~150mm steps) ensures no thin cliff or ramp edge is skipped
  const steps = Math.max(2, ceilDiv(dist, 150));
  const dx = b.x - a.x;
  const dz = b.z - a.z;

  let prevElev = getGroundElevationAtXY(a.x, a.z, platforms, ramps);
  for (let i = 1; i <= steps; i++) {
    const px = a.x + roundDiv(dx * i, steps);
    const pz = a.z + roundDiv(dz * i, steps);
    const curElev = getGroundElevationAtXY(px, pz, platforms, ramps);
    const diff = curElev - prevElev;
    if (diff > maxStepHeightMm || diff < -maxStepHeightMm) {
      return false;
    }
    prevElev = curElev;
  }
  return true;
}

/**
 * Exact bit-identical fast path for computeSegmentTraversalCost using pre-extracted slow/boost zones.
 */
export function computeSegmentTraversalCostFast(
  a: Vec2,
  b: Vec2,
  len: number,
  modZones: ReadonlyArray<PreparedModZone>
): number {
  if (len === 0 || modZones.length === 0) return len;

  const samples = Math.max(1, Math.min(16, ceilDiv(len, 500)));
  const segLen = ceilDiv(len, samples);

  const segMinX = a.x < b.x ? a.x : b.x;
  const segMaxX = a.x > b.x ? a.x : b.x;
  const segMinZ = a.z < b.z ? a.z : b.z;
  const segMaxZ = a.z > b.z ? a.z : b.z;

  // Check if any slow/boost zone AABB overlaps the segment AABB
  let overlapCount = 0;
  let singleZone: PreparedModZone | null = null;
  for (let i = 0; i < modZones.length; i++) {
    const z = modZones[i];
    if (segMaxX >= z.minX && segMinX <= z.maxX && segMaxZ >= z.minZ && segMinZ <= z.maxZ) {
      overlapCount++;
      singleZone = z;
    }
  }

  // Exact O(1) fast path: when no slow/boost zone AABB overlaps, every sample has bps = 10000
  // -> each iteration adds Math.max(1, roundDiv(segLen * 10000, 10000)) = Math.max(1, segLen) = segLen
  if (overlapCount === 0) {
    return samples * segLen;
  }

  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const den = 2 * samples;
  let totalCost = 0;

  if (overlapCount === 1 && singleZone !== null) {
    const z = singleZone;
    const zBps = clampInt(z.moveCostBps, 2000, 25000);
    const modSegCost = Math.max(1, roundDiv(segLen * 10000, zBps));
    for (let i = 0; i < samples; i++) {
      const num = 2 * i + 1;
      const px = a.x + roundDiv(dx * num, den);
      const pz = a.z + roundDiv(dz * num, den);
      let hit = false;
      if (px >= z.minX && px <= z.maxX && pz >= z.minZ && pz <= z.maxZ) {
        if (z.isCircle) {
          const cdx = px - z.cx;
          const cdz = pz - z.cz;
          if (z.rSq >= 0 && Math.abs(cdx) <= 45_000_000 && Math.abs(cdz) <= 45_000_000) {
            hit = cdx * cdx + cdz * cdz <= z.rSq;
          } else {
            const r = BigInt(z.radius);
            hit = BigInt(cdx) * BigInt(cdx) + BigInt(cdz) * BigInt(cdz) <= r * r;
          }
        } else {
          hit = true;
        }
      }
      totalCost += hit ? modSegCost : segLen;
    }
    return totalCost;
  }

  // General case: 2+ overlapping slow/boost zones
  for (let i = 0; i < samples; i++) {
    const num = 2 * i + 1;
    const px = a.x + roundDiv(dx * num, den);
    const pz = a.z + roundDiv(dz * num, den);
    let bps = 10000;
    for (let j = 0; j < modZones.length; j++) {
      const z = modZones[j];
      if (px < z.minX || px > z.maxX || pz < z.minZ || pz > z.maxZ) continue;
      if (z.isCircle) {
        const cdx = px - z.cx;
        const cdz = pz - z.cz;
        if (z.rSq >= 0 && Math.abs(cdx) <= 45_000_000 && Math.abs(cdz) <= 45_000_000) {
          if (cdx * cdx + cdz * cdz > z.rSq) continue;
        } else {
          const r = BigInt(z.radius);
          if (BigInt(cdx) * BigInt(cdx) + BigInt(cdz) * BigInt(cdz) > r * r) continue;
        }
      }
      bps = roundDiv(bps * z.moveCostBps, 10000);
    }
    bps = clampInt(bps, 2000, 25000);
    totalCost += bps === 10000 ? segLen : Math.max(1, roundDiv(segLen * 10000, bps));
  }
  return totalCost;
}

/**
 * Compute Dijkstra traversal cost for segment a->b factoring in slow/boost terrain zones.
 * When no slow/boost zones exist, returns exact Euclidean ceiling length (identical to v5).
 */
export function computeSegmentTraversalCost(
  a: Vec2,
  b: Vec2,
  terrainZones: ReadonlyArray<TerrainZoneConfig>
): number {
  const len = ceilDist(a, b);
  if (len === 0 || terrainZones.length === 0) return len;
  const modZones = prepareCostModZones(terrainZones);
  if (modZones.length === 0) return len;
  return computeSegmentTraversalCostFast(a, b, len, modZones);
}

/**
 * Generate visibility-graph waypoints around ramps, platforms, and slow/hazard zones
 * so continuous pathfinding routes cleanly up/down ramps and around cliffs/mud.
 */
export function collectTerrainWaypoints(
  platforms: ReadonlyArray<PlatformConfig>,
  ramps: ReadonlyArray<RampConfig>,
  terrainZones: ReadonlyArray<TerrainZoneConfig>,
  movingRadius: number,
  clearance: number
): Vec2[] {
  const pts: Vec2[] = [];
  const pad = movingRadius + clearance;
  const smallPad = Math.max(80, Math.min(250, clearance + 80));

  for (const r of ramps) {
    const midX = Math.floor((r.minX + r.maxX) / 2);
    const midZ = Math.floor((r.minZ + r.maxZ) / 2);
    pts.push({ x: midX, z: midZ });
    if (r.axis === 'x') {
      pts.push({ x: r.minX + smallPad, z: midZ });
      pts.push({ x: r.maxX - smallPad, z: midZ });
      pts.push({ x: r.minX - smallPad, z: midZ });
      pts.push({ x: r.maxX + smallPad, z: midZ });
      pts.push({ x: r.minX - pad, z: midZ });
      pts.push({ x: r.maxX + pad, z: midZ });
    } else {
      pts.push({ x: midX, z: r.minZ + smallPad });
      pts.push({ x: midX, z: r.maxZ - smallPad });
      pts.push({ x: midX, z: r.minZ - smallPad });
      pts.push({ x: midX, z: r.maxZ + smallPad });
      pts.push({ x: midX, z: r.minZ - pad });
      pts.push({ x: midX, z: r.maxZ + pad });
    }
  }

  for (const p of platforms) {
    // Outer corners (ground routing around cliff)
    pts.push({ x: p.minX - pad, z: p.minZ - pad });
    pts.push({ x: p.maxX + pad, z: p.minZ - pad });
    pts.push({ x: p.maxX + pad, z: p.maxZ + pad });
    pts.push({ x: p.minX - pad, z: p.maxZ + pad });
    // Inner corners & center (routing on top of platform)
    const inPad = Math.min(smallPad, Math.floor((p.maxX - p.minX) / 3), Math.floor((p.maxZ - p.minZ) / 3));
    if (inPad > 0) {
      pts.push({ x: p.minX + inPad, z: p.minZ + inPad });
      pts.push({ x: p.maxX - inPad, z: p.minZ + inPad });
      pts.push({ x: p.maxX - inPad, z: p.maxZ - inPad });
      pts.push({ x: p.minX + inPad, z: p.maxZ - inPad });
    }
    pts.push({ x: Math.floor((p.minX + p.maxX) / 2), z: Math.floor((p.minZ + p.maxZ) / 2) });
  }

  // Slow zone corners so Dijkstra can cleanly skirt around mud/rubble
  for (const z of terrainZones) {
    if (z.kind !== 'slow') continue;
    if (z.shape === 'rect') {
      const minX = z.minX ?? 0;
      const maxX = z.maxX ?? 0;
      const minZ = z.minZ ?? 0;
      const maxZ = z.maxZ ?? 0;
      pts.push({ x: minX - smallPad, z: minZ - smallPad });
      pts.push({ x: maxX + smallPad, z: minZ - smallPad });
      pts.push({ x: maxX + smallPad, z: maxZ + smallPad });
      pts.push({ x: minX - smallPad, z: maxZ + smallPad });
    } else {
      const cx = z.x ?? 0;
      const cz = z.z ?? 0;
      const r = (z.radius ?? 0) + smallPad;
      pts.push({ x: cx + r, z: cz });
      pts.push({ x: cx - r, z: cz });
      pts.push({ x: cx, z: cz + r });
      pts.push({ x: cx, z: cz - r });
    }
  }

  return pts;
}

export function getObstacleBaseElevation(
  obs: Pick<ObstacleConfig, 'minX' | 'maxX' | 'minZ' | 'maxZ'>,
  platforms?: ReadonlyArray<PlatformConfig>,
  ramps?: ReadonlyArray<RampConfig>
): number {
  if ((!platforms || platforms.length === 0) && (!ramps || ramps.length === 0)) {
    return 0;
  }
  return getGroundElevationAt(
    {
      x: Math.trunc((obs.minX + obs.maxX) / 2),
      z: Math.trunc((obs.minZ + obs.maxZ) / 2),
    },
    platforms ?? [],
    ramps ?? []
  );
}

export function getMaxMeleeElevationDiffMm(constants: TuningConstants): number {
  return Math.max(900, (constants.maxStepHeightMm ?? DEFAULT_MAX_STEP_HEIGHT_MM) * 2);
}

export function getHighGroundBonus(
  attackerElevMm: number,
  targetElevMm: number,
  constants: TuningConstants
): { hasHighGround: boolean; damageBps: number; rangeBonusMm: number } {
  const thresh = constants.highGroundThresholdMm ?? DEFAULT_HIGH_GROUND_THRESHOLD_MM;
  if (attackerElevMm - targetElevMm >= thresh) {
    return {
      hasHighGround: true,
      damageBps: constants.highGroundDamageBps ?? DEFAULT_HIGH_GROUND_DAMAGE_BPS,
      rangeBonusMm: constants.highGroundRangeBonusMm ?? DEFAULT_HIGH_GROUND_RANGE_BONUS_MM,
    };
  }
  return { hasHighGround: false, damageBps: 10000, rangeBonusMm: 0 };
}
