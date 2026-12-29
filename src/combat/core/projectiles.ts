import {
  ArenaDims,
  boxOverlaps120DegSector,
  boxOverlaps150DegSector,
  boxOverlaps90DegSector,
  capsuleIntersectsObstacleXZ,
  circleIntersectsObstacleXZ,
  classifyPosition,
  compareRadical,
  diskOverlaps120DegSector,
  diskOverlaps150DegSector,
  diskOverlaps90DegSector,
  ExactRadical,
  hasGroundLOS,
  isInCircleEffect,
  makeRadical,
  makeRational,
  pointCloserThanSegment,
  roundInterpolatedCoord,
  segmentEntersRectStrictInteriorXZ,
  segmentIntersectsAABB3D,
  segmentIntersectsRectXZ,
  signOneRadical,
} from './geometry';
import {
  asciiCompare,
  ceilDiv,
  ceilSqrt,
  clampInt,
  distSqBig,
  roundDiv,
  roundDivBig,
  roundDivSqrtBig,
  toSafeInt,
} from './math';
import { getObstacleBaseElevation } from './terrain';
import {
  ContactKind,
  DeliveryFilter,
  Footprint,
  Heading,
  ObstacleState,
  PlatformConfig,
  ProjectileState,
  RampConfig,
  SkillConfig,
  Team,
  TrajectoryResult,
  TuningConfig,
  UnitState,
  Vec2,
  Vec3,
} from './types';

export function getLungeLegalGap(skill: SkillConfig): number {
  if (skill.delivery.type === 'lunge') {
    return skill.range + skill.delivery.stepMm * (skill.pulseTicks[0] ?? 4);
  }
  return skill.range;
}

export function getSkillAcquisitionRange(skill: SkillConfig): number {
  if (skill.delivery.type === 'lunge') {
    return getLungeLegalGap(skill);
  }
  return skill.range;
}

export function isUnitCollisionEligible(
  shooterId: string,
  shooterTeam: Team,
  filter: DeliveryFilter,
  unit: UnitState
): boolean {
  if (!unit.alive || unit.id === shooterId) return false;
  if (filter === 'all_bodies') return true;
  if (filter === 'ally_only') return unit.team === shooterTeam;
  return unit.team !== shooterTeam;
}

export function isUnitRecipientEligible(
  shooterTeam: Team,
  filter: DeliveryFilter,
  unit: UnitState
): boolean {
  if (!unit.alive) return false;
  if (filter === 'ally_only') return unit.team === shooterTeam;
  return unit.team !== shooterTeam;
}

export function computeDirectFlightParams(
  startXZ: Vec2,
  aim: Vec2,
  actorRadius: number,
  range: number,
  speedMmPerTick: number,
  directGroundHeight: number,
  elevationMm = 0
): { start: Vec3; maxDistance: number; flightTicks: number } {
  const start: Vec3 = { x: startXZ.x, y: elevationMm + directGroundHeight, z: startXZ.z };
  if (aim.x === startXZ.x && aim.z === startXZ.z) {
    return { start, maxDistance: 0, flightTicks: 1 };
  }
  const maxDistance = actorRadius + range;
  const flightTicks = ceilDiv(maxDistance, speedMmPerTick);
  return { start, maxDistance, flightTicks };
}

export function sampleDirectPosition(
  start: Vec3,
  aim: Vec2,
  speedMmPerTick: number,
  maxDistance: number,
  k: number,
  aimY?: number
): Vec3 {
  if (k <= 0) return { x: start.x, y: start.y, z: start.z };
  const dx = BigInt(aim.x - start.x);
  const dz = BigInt(aim.z - start.z);
  const d2 = dx * dx + dz * dz;
  if (d2 === 0n) {
    // §6.1 Zero-XZ self-heal / vertical drop from directGroundHeight to 0 in 1 interval
    return { x: start.x, y: 0, z: start.z };
  }
  const s = BigInt(Math.min(maxDistance, k * speedMmPerTick));
  const x = start.x + toSafeInt(roundDivSqrtBig(dx * s, d2));
  const z = start.z + toSafeInt(roundDivSqrtBig(dz * s, d2));
  let y = start.y;
  if (aimY !== undefined && aimY !== start.y) {
    const dy = BigInt(aimY - start.y);
    y = start.y + toSafeInt(roundDivSqrtBig(dy * s, d2));
  }
  return { x, y, z };
}

export function computeArcFlightParams(
  startXZ: Vec2,
  aim: Vec2,
  speedMmPerTick: number,
  arcHeight: number
): { start: Vec3; maxDistance: number; flightTicks: number } {
  const m = ceilSqrt(distSqBig(startXZ, aim));
  const flightTicks = 7 * Math.max(1, ceilDiv(m, 7 * speedMmPerTick));
  const startY = arcHeight - toSafeInt(roundDivBig(BigInt(arcHeight) * 9n, 16n));
  return {
    start: { x: startXZ.x, y: startY, z: startXZ.z },
    maxDistance: m,
    flightTicks,
  };
}

export function sampleArcPosition(
  start: Vec3,
  aim: Vec2,
  arcHeight: number,
  flightTicks: number,
  k: number
): Vec3 {
  if (k <= 0) return { x: start.x, y: start.y, z: start.z };
  const kk = k >= flightTicks ? flightTicks : k;
  const dx = BigInt(aim.x - start.x);
  const dz = BigInt(aim.z - start.z);
  const F = BigInt(flightTicks);
  const K = BigInt(kk);
  const x = start.x + toSafeInt(roundDivBig(dx * K, F));
  const z = start.z + toSafeInt(roundDivBig(dz * K, F));
  const term = 7n * K - 3n * F;
  const y = arcHeight - toSafeInt(roundDivBig(BigInt(arcHeight) * term * term, 16n * F * F));
  return { x, y, z };
}

export function sampleProjectilePosition(
  proj: Pick<ProjectileState, 'type' | 'start' | 'aim' | 'aimY' | 'speedMmPerTick' | 'maxDistance' | 'flightTicks'>,
  arcHeight: number,
  k: number
): Vec3 {
  if (proj.type === 'direct') {
    return sampleDirectPosition(proj.start, proj.aim, proj.speedMmPerTick, proj.maxDistance, k, proj.aimY);
  }
  return sampleArcPosition(proj.start, proj.aim, arcHeight, proj.flightTicks, k);
}

const RAT_ZERO: ExactRadical = { p: 0n, q: 0n, d: 0n, s: 1n };
const RAT_ONE: ExactRadical = { p: 1n, q: 0n, d: 0n, s: 1n };

function intersectAxisSlab(
  a: bigint,
  b: bigint,
  minV: bigint,
  maxV: bigint,
  curMin: ExactRadical,
  curMax: ExactRadical
): { min: ExactRadical; max: ExactRadical } | null {
  const delta = b - a;
  if (delta === 0n) {
    if (a < minV || a > maxV) return null;
    return { min: curMin, max: curMax };
  }
  let t1: ExactRadical;
  let t2: ExactRadical;
  if (delta > 0n) {
    t1 = makeRational(minV - a, delta);
    t2 = makeRational(maxV - a, delta);
  } else {
    const negD = -delta;
    t1 = makeRational(a - maxV, negD);
    t2 = makeRational(a - minV, negD);
  }
  const nextMin = compareRadical(t1, curMin) > 0 ? t1 : curMin;
  const nextMax = compareRadical(t2, curMax) < 0 ? t2 : curMax;
  if (compareRadical(nextMin, nextMax) > 0) return null;
  return { min: nextMin, max: nextMax };
}

function segmentAABBInterval3D(
  a: Vec3,
  b: Vec3,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  minZ: number,
  maxZ: number
): { min: ExactRadical; max: ExactRadical } | null {
  if ((a.x < minX && b.x < minX) || (a.x > maxX && b.x > maxX)) return null;
  if ((a.y < minY && b.y < minY) || (a.y > maxY && b.y > maxY)) return null;
  if ((a.z < minZ && b.z < minZ) || (a.z > maxZ && b.z > maxZ)) return null;

  let iv = intersectAxisSlab(BigInt(a.x), BigInt(b.x), BigInt(minX), BigInt(maxX), RAT_ZERO, RAT_ONE);
  if (!iv) return null;
  iv = intersectAxisSlab(BigInt(a.y), BigInt(b.y), BigInt(minY), BigInt(maxY), iv.min, iv.max);
  if (!iv) return null;
  iv = intersectAxisSlab(BigInt(a.z), BigInt(b.z), BigInt(minZ), BigInt(maxZ), iv.min, iv.max);
  return iv;
}

function segmentRectIntervalXZ(
  a: Vec3,
  b: Vec3,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number
): { min: ExactRadical; max: ExactRadical } | null {
  if ((a.x < minX && b.x < minX) || (a.x > maxX && b.x > maxX)) return null;
  if ((a.z < minZ && b.z < minZ) || (a.z > maxZ && b.z > maxZ)) return null;
  let iv = intersectAxisSlab(BigInt(a.x), BigInt(b.x), BigInt(minX), BigInt(maxX), RAT_ZERO, RAT_ONE);
  if (!iv) return null;
  iv = intersectAxisSlab(BigInt(a.z), BigInt(b.z), BigInt(minZ), BigInt(maxZ), iv.min, iv.max);
  return iv;
}

function cylinderEntryTime(
  a: Vec3,
  b: Vec3,
  projRadius: number,
  centerX: number,
  centerZ: number,
  cylRadius: number,
  cylHeight: number,
  baseY = 0
): ExactRadical | null {
  const r = projRadius;
  const yMinBound = baseY - r;
  const yMaxBound = baseY + cylHeight + r;
  if ((a.y < yMinBound && b.y < yMinBound) || (a.y > yMaxBound && b.y > yMaxBound)) {
    return null;
  }

  const sumR = cylRadius + r;
  const minSegX = a.x < b.x ? a.x : b.x;
  const maxSegX = a.x > b.x ? a.x : b.x;
  if (centerX < minSegX - sumR || centerX > maxSegX + sumR) return null;
  const minSegZ = a.z < b.z ? a.z : b.z;
  const maxSegZ = a.z > b.z ? a.z : b.z;
  if (centerZ < minSegZ - sumR || centerZ > maxSegZ + sumR) return null;

  const yIv =
    a.y === b.y
      ? { min: RAT_ZERO, max: RAT_ONE }
      : intersectAxisSlab(BigInt(a.y), BigInt(b.y), BigInt(yMinBound), BigInt(yMaxBound), RAT_ZERO, RAT_ONE);
  if (!yIv) return null;

  const vx = BigInt(a.x - centerX);
  const vz = BigInt(a.z - centerZ);
  const wx = BigInt(b.x - a.x);
  const wz = BigInt(b.z - a.z);
  const qa = wx * wx + wz * wz;
  const qh = vx * wx + vz * wz;
  const sumRBig = BigInt(sumR);
  const qc = vx * vx + vz * vz - sumRBig * sumRBig;

  let hMin: ExactRadical;
  let hMax: ExactRadical;
  if (qa === 0n) {
    if (qc > 0n) return null;
    hMin = RAT_ZERO;
    hMax = RAT_ONE;
  } else {
    if (qc > 0n && qh >= 0n) return null;
    const disc = qh * qh - qa * qc;
    if (disc < 0n) return null;
    if (qc > 0n && -qh > qa && (-qh - qa) * (-qh - qa) > disc) return null;
    hMin = qc <= 0n ? RAT_ZERO : makeRadical(-qh, -1n, disc, qa);
    hMax = makeRadical(-qh, 1n, disc, qa);
  }

  const enter = compareRadical(yIv.min, hMin) >= 0 ? yIv.min : hMin;
  const exit = compareRadical(yIv.max, hMax) <= 0 ? yIv.max : hMax;
  if (compareRadical(enter, exit) > 0) return null;
  return enter;
}

function unitCylinderEntryTime(
  a: Vec3,
  b: Vec3,
  projRadius: number,
  unit: UnitState
): ExactRadical | null {
  return cylinderEntryTime(
    a,
    b,
    projRadius,
    unit.body.x,
    unit.body.z,
    unit.body.radius,
    unit.body.height,
    unit.elevationMm ?? 0
  );
}

function arenaBoundaryExitTime(a: Vec3, b: Vec3, arena: ArenaDims): ExactRadical | null {
  if (b.x >= 0 && b.x <= arena.width && b.z >= 0 && b.z <= arena.depth) {
    return null;
  }
  let best: ExactRadical | null = null;
  const consider = (cand: ExactRadical): void => {
    const clamped = compareRadical(cand, RAT_ZERO) < 0 ? RAT_ZERO : cand;
    if (best === null || compareRadical(clamped, best) < 0) {
      best = clamped;
    }
  };
  if (b.x < 0) {
    if (a.x <= 0) consider(RAT_ZERO);
    else consider(makeRational(BigInt(a.x), BigInt(a.x - b.x)));
  } else if (b.x > arena.width) {
    if (a.x >= arena.width) consider(RAT_ZERO);
    else consider(makeRational(BigInt(arena.width - a.x), BigInt(b.x - a.x)));
  }
  if (b.z < 0) {
    if (a.z <= 0) consider(RAT_ZERO);
    else consider(makeRational(BigInt(a.z), BigInt(a.z - b.z)));
  } else if (b.z > arena.depth) {
    if (a.z >= arena.depth) consider(RAT_ZERO);
    else consider(makeRational(BigInt(arena.depth - a.z), BigInt(b.z - a.z)));
  }
  return best;
}

function isHeightStrictlyAboveAt(aY: number, bY: number, u: ExactRadical, threshold: number): boolean {
  const diff = BigInt(bY - aY);
  const P = BigInt(aY - threshold) * u.s + diff * u.p;
  const Q = diff * u.q;
  return signOneRadical(P, Q, u.d) > 0;
}

function addUniqueAscii(list: string[], id: string): string[] {
  if (list.includes(id)) return list;
  const next = [...list, id];
  next.sort(asciiCompare);
  return next;
}

export interface ChordStepResult {
  impacted: boolean;
  nextPos: Vec3;
  contact: ContactKind | null;
  contactId: string | null;
  coveredBy: string[];
  arcOverWalls: string[];
}

const CONTACT_RANK: Record<ContactKind, number> = {
  obstacle: 0,
  shield: 1,
  unit: 2,
  ground: 3,
  boundary: 4,
  range: 5,
};

/**
 * §6.3 Shared swept solver for one chord A -> B at elapsed interval k.
 */
export function solveProjectileChord(
  proj: Pick<
    ProjectileState,
    | 'actorId'
    | 'team'
    | 'type'
    | 'filter'
    | 'start'
    | 'aim'
    | 'radius'
    | 'flightTicks'
    | 'coveredBy'
    | 'arcOverWalls'
  >,
  a: Vec3,
  b: Vec3,
  k: number,
  arena: ArenaDims,
  obstacles: ReadonlyArray<ObstacleState>,
  units: ReadonlyArray<UnitState>,
  directGroundHeight: number,
  platforms?: ReadonlyArray<PlatformConfig>,
  ramps?: ReadonlyArray<RampConfig>
): ChordStepResult {
  interface Candidate {
    u: ExactRadical;
    rank: number;
    idx: number;
    contact: ContactKind;
    contactId: string | null;
  }

  let best: Candidate | null = null;
  const consider = (u: ExactRadical, contact: ContactKind, idx: number, contactId: string | null): void => {
    const rank = CONTACT_RANK[contact];
    if (best === null) {
      best = { u, rank, idx, contact, contactId };
      return;
    }
    const cmp = compareRadical(u, best.u);
    if (cmp < 0 || (cmp === 0 && (rank < best.rank || (rank === best.rank && idx < best.idx)))) {
      best = { u, rank, idx, contact, contactId };
    }
  };

  const r = proj.radius;
  const hasElevationTerrain = Boolean((platforms && platforms.length > 0) || (ramps && ramps.length > 0));

  // 1. Intact obstacles (already sorted by ascending ASCII ID)
  for (let i = 0; i < obstacles.length; i++) {
    const obs = obstacles[i];
    if (obs.destroyed) continue;
    const obsBaseY = hasElevationTerrain ? getObstacleBaseElevation(obs, platforms, ramps) : 0;
    const iv = segmentAABBInterval3D(
      a,
      b,
      obs.minX - r,
      obs.maxX + r,
      obsBaseY - r,
      obsBaseY + obs.height + r,
      obs.minZ - r,
      obs.maxZ + r
    );
    if (iv) {
      consider(iv.min, 'obstacle', i, obs.id);
    }
  }

  // 2. Eligible living units & active opposing Aegis frontal 120° shields (canonical order)
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (!u.alive || u.id === proj.actorId) continue;

    // Directional Aegis frontal shield intercepts opposing direct rounds (all_bodies / enemy_only)
    if (
      proj.type === 'direct' &&
      proj.filter !== 'ally_only' &&
      u.team !== proj.team &&
      u.actions.aura &&
      u.actions.aura.phase === 'channel' &&
      u.actions.aura.footprint.kind === 'aura' &&
      u.actions.aura.footprint.shieldRadius !== undefined
    ) {
      const shieldRadius = u.actions.aura.footprint.shieldRadius;
      const shieldHeading = u.actions.aura.lockedHeading ?? u.actions.aura.footprint.heading ?? u.heading;
      const shieldHeight = Math.max(u.body.height, 1400);
      const enter = cylinderEntryTime(a, b, r, u.body.x, u.body.z, shieldRadius, shieldHeight, u.elevationMm ?? 0);
      if (enter) {
        const hitXZ: Vec2 = {
          x: roundInterpolatedCoord(a.x, b.x, enter),
          z: roundInterpolatedCoord(a.z, b.z, enter),
        };
        if (classifyPosition(u.body, shieldHeading, hitXZ) === 'front') {
          consider(enter, 'shield', i, u.id);
        }
      }
    }

    if (!isUnitCollisionEligible(proj.actorId, proj.team, proj.filter, u)) continue;
    const enter = unitCylinderEntryTime(a, b, r, u);
    if (enter) {
      consider(enter, 'unit', i, u.id);
    }
  }

  // 3. Ground (first y <= 0 of center)
  if (a.y <= 0) {
    consider(RAT_ZERO, 'ground', 0, null);
  } else if (b.y <= 0) {
    consider(makeRational(BigInt(a.y), BigInt(a.y - b.y)), 'ground', 0, null);
  }

  // 4. Arena boundary exit (when B is outside closed [0,W]x[0,D])
  const bnd = arenaBoundaryExitTime(a, b, arena);
  if (bnd) {
    consider(bnd, 'boundary', 0, null);
  }

  // 5. Horizontal direct range end at k >= flightTicks
  const isHorizontalDirect =
    proj.type === 'direct' && (proj.aim.x !== proj.start.x || proj.aim.z !== proj.start.z);
  if (isHorizontalDirect && k >= proj.flightTicks) {
    consider(RAT_ONE, 'range', 0, null);
  }

  const winning = best as Candidate | null;
  const uLimit = winning ? winning.u : RAT_ONE;

  // §6.3.5 Terrain evidence up to and including uLimit
  let coveredBy = [...proj.coveredBy];
  let arcOverWalls = [...proj.arcOverWalls];

  if (isHorizontalDirect && proj.filter === 'all_bodies') {
    const bottom = directGroundHeight - proj.radius;
    for (const obs of obstacles) {
      if (obs.destroyed || obs.kind !== 'low') continue;
      if (!hasElevationTerrain) {
        if (obs.height >= bottom) continue;
      } else {
        const obsBaseY = getObstacleBaseElevation(obs, platforms, ramps);
        const obsTop = obsBaseY + obs.height;
        if (obs.height >= bottom) continue;
        if (obsTop >= Math.max(a.y, b.y) - proj.radius) continue;
        if (obsTop + 600 < Math.min(a.y, b.y) - proj.radius) continue;
      }
      const iv = segmentRectIntervalXZ(a, b, obs.minX, obs.maxX, obs.minZ, obs.maxZ);
      if (iv && compareRadical(iv.min, uLimit) <= 0) {
        coveredBy = addUniqueAscii(coveredBy, obs.id);
      }
    }
  } else if (proj.type === 'arc') {
    const blockerId = winning && winning.contact === 'obstacle' ? winning.contactId : null;
    if (blockerId !== null && arcOverWalls.includes(blockerId)) {
      arcOverWalls = arcOverWalls.filter((id) => id !== blockerId);
    }
    for (const obs of obstacles) {
      if (obs.destroyed || obs.kind !== 'high' || obs.id === blockerId) continue;
      const obsBaseY = hasElevationTerrain ? getObstacleBaseElevation(obs, platforms, ramps) : 0;
      const iv = segmentRectIntervalXZ(a, b, obs.minX, obs.maxX, obs.minZ, obs.maxZ);
      if (!iv || compareRadical(iv.min, uLimit) > 0) continue;
      const u0 = iv.min;
      const u1 = compareRadical(iv.max, uLimit) <= 0 ? iv.max : uLimit;
      if (
        isHeightStrictlyAboveAt(a.y, b.y, u0, obsBaseY + obs.height) &&
        isHeightStrictlyAboveAt(a.y, b.y, u1, obsBaseY + obs.height)
      ) {
        arcOverWalls = addUniqueAscii(arcOverWalls, obs.id);
      }
    }
  }

  if (!winning) {
    return {
      impacted: false,
      nextPos: { x: b.x, y: b.y, z: b.z },
      contact: null,
      contactId: null,
      coveredBy,
      arcOverWalls,
    };
  }

  const impactPos: Vec3 = {
    x: roundInterpolatedCoord(a.x, b.x, winning.u),
    y: roundInterpolatedCoord(a.y, b.y, winning.u),
    z: roundInterpolatedCoord(a.z, b.z, winning.u),
  };

  return {
    impacted: true,
    nextPos: impactPos,
    contact: winning.contact,
    contactId: winning.contactId,
    coveredBy,
    arcOverWalls,
  };
}

/**
 * §8.2 Burst line-of-effect occlusion check from impact XZ to target point.
 */
export function hasBurstLineOfEffect(
  origin: Vec2,
  targetPoint: Vec2,
  burstKind: 'direct' | 'arc',
  directBottomHeight: number,
  contactedBoxId: string | null,
  excludeBoxId: string | null,
  obstacles: ReadonlyArray<ObstacleState>
): boolean {
  for (const obs of obstacles) {
    if (obs.destroyed) continue;
    if (obs.id === excludeBoxId) continue;
    if (burstKind === 'direct' && !(obs.kind === 'high' || obs.height >= directBottomHeight)) {
      continue;
    }
    if (obs.id === contactedBoxId) {
      // Roof hit: contact projects strictly inside contacted box -> ignore that box alone
      if (origin.x > obs.minX && origin.x < obs.maxX && origin.z > obs.minZ && origin.z < obs.maxZ) {
        continue;
      }
      // Wall/cover face hit: block only if open segment after origin enters strict XZ interior
      if (segmentEntersRectStrictInteriorXZ(origin, targetPoint, obs.minX, obs.maxX, obs.minZ, obs.maxZ)) {
        return false;
      }
    } else {
      if (segmentIntersectsRectXZ(origin, targetPoint, obs.minX, obs.maxX, obs.minZ, obs.maxZ)) {
        return false;
      }
    }
  }
  return true;
}

/**
 * §8.1–8.2 Collect all unit and destructible-obstacle recipients of a circular burst.
 */
export function collectBurstRecipients(
  impactXZ: Vec2,
  splashRadius: number,
  burstKind: 'direct' | 'arc',
  filter: DeliveryFilter,
  shooterTeam: Team,
  directBottomHeight: number,
  contactedBoxId: string | null,
  canDamageObstacles: boolean,
  units: ReadonlyArray<UnitState>,
  obstacles: ReadonlyArray<ObstacleState>,
  occludingShieldUnit?: UnitState | null
): { units: UnitState[]; obstacles: ObstacleState[] } {
  const shieldHeading =
    occludingShieldUnit?.actions.aura?.lockedHeading ??
    (occludingShieldUnit?.actions.aura?.footprint.kind === 'aura'
      ? occludingShieldUnit.actions.aura.footprint.heading
      : undefined) ??
    occludingShieldUnit?.heading ??
    null;

  const hitUnits: UnitState[] = [];
  for (const u of units) {
    if (!isUnitRecipientEligible(shooterTeam, filter, u)) continue;
    if (
      occludingShieldUnit &&
      shieldHeading &&
      u.id !== occludingShieldUnit.id &&
      u.team === occludingShieldUnit.team
    ) {
      // Occlude allies positioned strictly behind Kurumi's active shield plane
      const dx = BigInt(u.body.x - occludingShieldUnit.body.x);
      const dz = BigInt(u.body.z - occludingShieldUnit.body.z);
      if (BigInt(shieldHeading.x) * dx + BigInt(shieldHeading.z) * dz < 0n) {
        continue;
      }
    }
    if (!isInCircleEffect(impactXZ, splashRadius, u.body)) continue;
    if (
      !hasBurstLineOfEffect(
        impactXZ,
        u.body,
        burstKind,
        directBottomHeight,
        contactedBoxId,
        null,
        obstacles
      )
    ) {
      continue;
    }
    hitUnits.push(u);
  }

  const hitObstacles: ObstacleState[] = [];
  if (canDamageObstacles) {
    for (const obs of obstacles) {
      if (obs.destroyed || obs.maxHp <= 0) continue;
      if (!circleIntersectsObstacleXZ(impactXZ, splashRadius, obs)) continue;
      const clamped: Vec2 = {
        x: clampInt(impactXZ.x, obs.minX, obs.maxX),
        z: clampInt(impactXZ.z, obs.minZ, obs.maxZ),
      };
      if (
        !hasBurstLineOfEffect(
          impactXZ,
          clamped,
          burstKind,
          directBottomHeight,
          contactedBoxId,
          obs.id,
          obstacles
        )
      ) {
        continue;
      }
      hitObstacles.push(obs);
    }
  }

  return { units: hitUnits, obstacles: hitObstacles };
}

/**
 * §5.2.4 Ground LOS from origin to closest clamped box point, excluding that box itself.
 */
export function hasGroundLOSToBox(
  origin: Vec2,
  targetBox: ObstacleState,
  obstacles: ReadonlyArray<ObstacleState>
): boolean {
  const clamped: Vec2 = {
    x: clampInt(origin.x, targetBox.minX, targetBox.maxX),
    z: clampInt(origin.z, targetBox.minZ, targetBox.maxZ),
  };
  for (const obs of obstacles) {
    if (obs.destroyed || obs.id === targetBox.id) continue;
    if (segmentIntersectsRectXZ(origin, clamped, obs.minX, obs.maxX, obs.minZ, obs.maxZ)) {
      return false;
    }
  }
  return true;
}

/**
 * Resolve exact capsule beam corridor for v6 `line` skills (both `wave` and `direct` deliveries).
 * When `pierceCover !== true`, truncates beam length at the earliest intact obstacle intersected.
 */
export function resolveLineBeamCorridor(
  from: Vec2,
  heading: Heading,
  range: number,
  halfWidth: number,
  pierceCover: boolean,
  obstacles: ReadonlyArray<ObstacleState>
): { to: Vec2; blockedBy: string | null } {
  const fullTo: Vec2 = {
    x: from.x + roundDiv(heading.x * range, 10000),
    z: from.z + roundDiv(heading.z * range, 10000),
  };
  if (pierceCover) {
    return { to: fullTo, blockedBy: null };
  }
  const a3: Vec3 = { x: from.x, y: 0, z: from.z };
  const b3: Vec3 = { x: fullTo.x, y: 0, z: fullTo.z };
  let bestU: ExactRadical | null = null;
  let bestId: string | null = null;
  for (const obs of obstacles) {
    if (obs.destroyed) continue;
    const iv = segmentRectIntervalXZ(
      a3,
      b3,
      obs.minX - halfWidth,
      obs.maxX + halfWidth,
      obs.minZ - halfWidth,
      obs.maxZ + halfWidth
    );
    if (!iv) continue;
    if (bestU === null || compareRadical(iv.min, bestU) < 0) {
      bestU = iv.min;
      bestId = obs.id;
    }
  }
  if (bestU !== null && bestId !== null) {
    return {
      to: {
        x: roundInterpolatedCoord(from.x, fullTo.x, bestU),
        z: roundInterpolatedCoord(from.z, fullTo.z, bestU),
      },
      blockedBy: bestId,
    };
  }
  return { to: fullTo, blockedBy: null };
}

/**
 * §5.2 Collect newly affected units & destructible obstacles for one active zone sweep.
 */
export function collectZoneSweepRecipients(
  footprint: Extract<Footprint, { kind: 'cone' | 'circle' | 'capsule' }>,
  shooterTeam: Team,
  canDamageObstacles: boolean,
  existingHitIds: ReadonlyArray<string>,
  units: ReadonlyArray<UnitState>,
  obstacles: ReadonlyArray<ObstacleState>,
  options?: {
    targetTeam?: 'enemy' | 'ally' | 'all';
    ignoreLOS?: boolean;
    pierceUnits?: boolean;
    originElevationMm?: number;
    maxElevationDiffMm?: number;
  }
): { units: UnitState[]; obstacles: ObstacleState[] } {
  const targetTeam = options?.targetTeam ?? 'enemy';
  const ignoreLOS = Boolean(options?.ignoreLOS);
  const origin: Vec2 =
    footprint.kind === 'cone'
      ? footprint.origin
      : footprint.kind === 'capsule'
        ? footprint.from
        : footprint.center;
  const fullRadius =
    footprint.kind === 'cone'
      ? footprint.originRadius + footprint.range
      : footprint.kind === 'capsule'
        ? footprint.radius
        : footprint.originRadius + footprint.radius;

  let hitUnits: UnitState[] = [];
  for (const u of units) {
    if (!u.alive) continue;
    if (targetTeam === 'enemy' && u.team === shooterTeam) continue;
    if (targetTeam === 'ally' && u.team !== shooterTeam) continue;
    if (existingHitIds.includes(`u:${u.id}`)) continue;
    if (
      options?.originElevationMm !== undefined &&
      options?.maxElevationDiffMm !== undefined &&
      Math.abs((u.elevationMm ?? 0) - options.originElevationMm) > options.maxElevationDiffMm
    ) {
      continue;
    }
    const overlaps =
      footprint.kind === 'cone'
        ? footprint.degrees === 150
          ? diskOverlaps150DegSector(origin, footprint.heading, fullRadius, u.body, u.body.radius)
          : footprint.degrees === 120
            ? diskOverlaps120DegSector(origin, footprint.heading, fullRadius, u.body, u.body.radius)
            : diskOverlaps90DegSector(origin, footprint.heading, fullRadius, u.body, u.body.radius)
        : footprint.kind === 'capsule'
          ? pointCloserThanSegment(footprint.from, footprint.to, u.body, footprint.radius + u.body.radius, true)
          : isInCircleEffect(origin, fullRadius, u.body);
    if (!overlaps) continue;
    if (!ignoreLOS && !hasGroundLOS(origin, u.body, obstacles)) continue;
    hitUnits.push(u);
  }

  if (footprint.kind === 'capsule' && options?.pierceUnits === false) {
    if (existingHitIds.some((id) => id.startsWith('u:'))) {
      hitUnits = [];
    } else if (hitUnits.length > 1) {
      const dx = BigInt(footprint.to.x - footprint.from.x);
      const dz = BigInt(footprint.to.z - footprint.from.z);
      const indexed = hitUnits.map((u, idx) => ({
        u,
        idx,
        proj: BigInt(u.body.x - footprint.from.x) * dx + BigInt(u.body.z - footprint.from.z) * dz,
      }));
      indexed.sort((a, b) => (a.proj < b.proj ? -1 : a.proj > b.proj ? 1 : a.idx - b.idx));
      hitUnits = [indexed[0].u];
    }
  }

  const hitObstacles: ObstacleState[] = [];
  if (canDamageObstacles) {
    for (const obs of obstacles) {
      if (obs.destroyed || obs.maxHp <= 0) continue;
      if (existingHitIds.includes(`o:${obs.id}`)) continue;
      const overlaps =
        footprint.kind === 'cone'
          ? footprint.degrees === 150
            ? boxOverlaps150DegSector(origin, footprint.heading, fullRadius, obs)
            : footprint.degrees === 120
              ? boxOverlaps120DegSector(origin, footprint.heading, fullRadius, obs)
              : boxOverlaps90DegSector(origin, footprint.heading, fullRadius, obs)
          : footprint.kind === 'capsule'
            ? capsuleIntersectsObstacleXZ(footprint.from, footprint.to, footprint.radius, obs)
            : circleIntersectsObstacleXZ(origin, fullRadius, obs);
      if (!overlaps) continue;
      if (!ignoreLOS && !hasGroundLOSToBox(origin, obs, obstacles)) continue;
      hitObstacles.push(obs);
    }
  }

  return { units: hitUnits, obstacles: hitObstacles };
}

/**
 * Sort canonical zone hitIds: `u:<id>` in scenario unit order, then `o:<id>` in ASCII order (§3).
 */
export function sortZoneHitIds(hitIds: Iterable<string>, units: ReadonlyArray<UnitState>): string[] {
  const unitOrder = new Map<string, number>();
  units.forEach((u, idx) => unitOrder.set(u.id, idx));
  const uIds: string[] = [];
  const oIds: string[] = [];
  const seen = new Set<string>();
  for (const id of hitIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (id.startsWith('u:')) uIds.push(id);
    else if (id.startsWith('o:')) oIds.push(id);
  }
  uIds.sort((a, b) => {
    const ia = unitOrder.get(a.slice(2)) ?? Number.MAX_SAFE_INTEGER;
    const ib = unitOrder.get(b.slice(2)) ?? Number.MAX_SAFE_INTEGER;
    if (ia !== ib) return ia - ib;
    return asciiCompare(a, b);
  });
  oIds.sort(asciiCompare);
  return [...uIds, ...oIds];
}

export interface StaticTraceSpec {
  actorId: string;
  team: Team;
  type: 'direct' | 'arc';
  filter: DeliveryFilter;
  startXZ: Vec2;
  aim: Vec2;
  actorRadius: number;
  range: number;
  speedMmPerTick: number;
  radius: number;
  splashRadius: number;
  canDamageObstacles: boolean;
  elevationMm?: number;
  aimElevationMm?: number;
  platforms?: ReadonlyArray<PlatformConfig>;
  ramps?: ReadonlyArray<RampConfig>;
}

export interface StaticTraceResult {
  path3: Vec3[];
  flightIntervals: number;
  impactPos: Vec3;
  contact: ContactKind;
  contactId: string | null;
  coveredBy: string[];
  arcOverWalls: string[];
  unitIds: string[];
  obstacleIds: string[];
  trajectory: TrajectoryResult;
}

/**
 * Pure static trace of one direct or arc projectile against the current frozen board.
 * Shared by AI, targeting, navigation ring candidates, and preview (§6.1, §9.1).
 */
export function traceProjectileStatic(
  spec: StaticTraceSpec,
  arena: ArenaDims,
  obstacles: ReadonlyArray<ObstacleState>,
  units: ReadonlyArray<UnitState>,
  tuning: Readonly<TuningConfig>
): StaticTraceResult {
  const params =
    spec.type === 'direct'
      ? computeDirectFlightParams(
          spec.startXZ,
          spec.aim,
          spec.actorRadius,
          spec.range,
          spec.speedMmPerTick,
          tuning.constants.directGroundHeight,
          spec.elevationMm ?? 0
        )
      : computeArcFlightParams(
          spec.startXZ,
          spec.aim,
          spec.speedMmPerTick,
          tuning.constants.arcHeight
        );

  const proj: Pick<
    ProjectileState,
    | 'actorId'
    | 'team'
    | 'type'
    | 'filter'
    | 'start'
    | 'aim'
    | 'radius'
    | 'flightTicks'
    | 'coveredBy'
    | 'arcOverWalls'
  > = {
    actorId: spec.actorId,
    team: spec.team,
    type: spec.type,
    filter: spec.filter,
    start: params.start,
    aim: { x: spec.aim.x, z: spec.aim.z },
    radius: spec.type === 'direct' ? spec.radius : 0,
    flightTicks: params.flightTicks,
    coveredBy: [],
    arcOverWalls: [],
  };

  const path3: Vec3[] = [{ ...params.start }];
  let curPos: Vec3 = { ...params.start };
  let contact: ContactKind = spec.type === 'arc' ? 'ground' : 'range';
  let contactId: string | null = null;
  let flightIntervals = params.flightTicks;

  const startElev = spec.elevationMm ?? 0;
  const aimElev = spec.aimElevationMm ?? startElev;
  const aimY =
    spec.type === 'direct' && aimElev !== startElev
      ? aimElev + tuning.constants.directGroundHeight
      : undefined;

  for (let k = 1; k <= params.flightTicks; k++) {
    const nextSample = sampleProjectilePosition(
      {
        type: spec.type,
        start: params.start,
        aim: proj.aim,
        aimY,
        speedMmPerTick: spec.speedMmPerTick,
        maxDistance: params.maxDistance,
        flightTicks: params.flightTicks,
      },
      tuning.constants.arcHeight,
      k
    );
    const step = solveProjectileChord(
      proj,
      curPos,
      nextSample,
      k,
      arena,
      obstacles,
      units,
      tuning.constants.directGroundHeight,
      spec.platforms,
      spec.ramps
    );
    proj.coveredBy = step.coveredBy;
    proj.arcOverWalls = step.arcOverWalls;
    curPos = step.nextPos;
    path3.push({ ...curPos });
    if (step.impacted) {
      contact = step.contact!;
      contactId = step.contactId;
      flightIntervals = k;
      break;
    }
  }

  const directBottomHeight = tuning.constants.directGroundHeight - proj.radius;
  const contactedBoxId = contact === 'obstacle' ? contactId : null;
  const occludingShieldUnit =
    contact === 'shield' && contactId ? (units.find((u) => u.id === contactId) ?? null) : null;
  const recipients = collectBurstRecipients(
    { x: curPos.x, z: curPos.z },
    spec.splashRadius,
    spec.type,
    spec.filter,
    spec.team,
    directBottomHeight,
    contactedBoxId,
    spec.canDamageObstacles,
    units,
    obstacles,
    occludingShieldUnit
  );

  const trajectory: TrajectoryResult =
    contact === 'obstacle'
      ? 'blocked'
      : proj.coveredBy.length > 0
        ? 'covered'
        : 'clear';

  return {
    path3,
    flightIntervals,
    impactPos: curPos,
    contact,
    contactId,
    coveredBy: proj.coveredBy,
    arcOverWalls: proj.arcOverWalls,
    unitIds: recipients.units.map((u) => u.id),
    obstacleIds: recipients.obstacles.map((o) => o.id),
    trajectory,
  };
}

/**
 * §9.3 Terrain-only direct center trace between units at y=directGroundHeight with r=125,
 * ignoring bodies; blocked takes precedence over covered.
 */
export function evaluateTerrainOnlyDirectLOS(
  a: Vec2,
  b: Vec2,
  directGroundHeight: number,
  directRadius: number,
  obstacles: ReadonlyArray<ObstacleState>,
  aElevMm = 0,
  bElevMm = 0,
  platforms?: ReadonlyArray<PlatformConfig>,
  ramps?: ReadonlyArray<RampConfig>
): TrajectoryResult {
  const hasElevation = aElevMm !== 0 || bElevMm !== 0 || Boolean((platforms && platforms.length > 0) || (ramps && ramps.length > 0));
  const a3: Vec3 = { x: a.x, y: aElevMm + directGroundHeight, z: a.z };
  const b3: Vec3 = { x: b.x, y: bElevMm + directGroundHeight, z: b.z };
  for (const obs of obstacles) {
    if (obs.destroyed) continue;
    const obsBaseY = hasElevation ? getObstacleBaseElevation(obs, platforms, ramps) : 0;
    if (
      segmentIntersectsAABB3D(
        a3,
        b3,
        obs.minX - directRadius,
        obs.maxX + directRadius,
        obsBaseY - directRadius,
        obsBaseY + obs.height + directRadius,
        obs.minZ - directRadius,
        obs.maxZ + directRadius
      )
    ) {
      return 'blocked';
    }
  }
  const bottom = directGroundHeight - directRadius;
  for (const obs of obstacles) {
    if (obs.destroyed || obs.kind !== 'low') continue;
    if (!hasElevation) {
      if (obs.height >= bottom) continue;
    } else {
      const obsBaseY = getObstacleBaseElevation(obs, platforms, ramps);
      const obsTop = obsBaseY + obs.height;
      if (obs.height >= bottom) continue;
      if (obsTop >= Math.max(a3.y, b3.y) - directRadius) continue;
      if (obsTop + 600 < Math.min(a3.y, b3.y) - directRadius) continue;
    }
    if (segmentIntersectsRectXZ(a, b, obs.minX, obs.maxX, obs.minZ, obs.maxZ)) {
      return 'covered';
    }
  }
  return 'clear';
}
