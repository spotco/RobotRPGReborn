import { ArcKind, Cell, Facing, RearSide, RuntimeObstacle } from './types';

export const FACING_VECTORS: Record<Facing, Cell> = {
  N: { x: 0, z: 1 },
  NE: { x: 1, z: 1 },
  E: { x: 1, z: 0 },
  SE: { x: 1, z: -1 },
  S: { x: 0, z: -1 },
  SW: { x: -1, z: -1 },
  W: { x: -1, z: 0 },
  NW: { x: -1, z: 1 },
};

export const CARDINAL_DIRS: ReadonlyArray<{ facing: Facing; dx: number; dz: number }> = [
  { facing: 'N', dx: 0, dz: 1 },
  { facing: 'E', dx: 1, dz: 0 },
  { facing: 'S', dx: 0, dz: -1 },
  { facing: 'W', dx: -1, dz: 0 },
];

export const ALL_FACINGS: ReadonlyArray<Facing> = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

export function cellKey(x: number, z: number): string {
  return `${x},${z}`;
}

export function sameCell(a: Cell, b: Cell): boolean {
  return a.x === b.x && a.z === b.z;
}

export function distanceSquared(a: Cell, b: Cell): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  return dx * dx + dz * dz;
}

export function manhattanDistance(a: Cell, b: Cell): number {
  return Math.abs(b.x - a.x) + Math.abs(b.z - a.z);
}

export function chebyshevDistance(a: Cell, b: Cell): number {
  return Math.max(Math.abs(b.x - a.x), Math.abs(b.z - a.z));
}

export function inRange(a: Cell, b: Cell, range: number): boolean {
  return distanceSquared(a, b) <= range * range;
}

export function facingFromDelta(dx: number, dz: number, current: Facing): Facing {
  const ax = Math.abs(dx);
  const az = Math.abs(dz);
  if (ax === 0 && az === 0) return current;
  if (ax > 0 && ax * ax >= 2 * ax * az + az * az) {
    return dx > 0 ? 'E' : 'W';
  }
  if (az > 0 && az * az >= 2 * ax * az + ax * ax) {
    return dz > 0 ? 'N' : 'S';
  }
  if (dx > 0 && dz > 0) return 'NE';
  if (dx > 0 && dz < 0) return 'SE';
  if (dx < 0 && dz < 0) return 'SW';
  return 'NW';
}

export function facingBetween(from: Cell, to: Cell, current: Facing): Facing {
  return facingFromDelta(to.x - from.x, to.z - from.z, current);
}

export function classifyArc(
  defenderFacing: Facing,
  defenderPos: Cell,
  attackerPos: Cell
): { arc: ArcKind; rearSide: RearSide | null } {
  const dx = attackerPos.x - defenderPos.x;
  const dz = attackerPos.z - defenderPos.z;
  if (dx === 0 && dz === 0) return { arc: 'front', rearSide: null };
  const f = FACING_VECTORS[defenderFacing];
  const forward = f.x * dx + f.z * dz;
  const right = f.z * dx - f.x * dz;
  if (forward < 0 && Math.abs(right) <= -forward) {
    const rearSide: RearSide = right < 0 ? 'left' : right > 0 ? 'right' : 'center';
    return { arc: 'rear', rearSide };
  }
  if (forward > 0 && Math.abs(right) <= forward) {
    return { arc: 'front', rearSide: null };
  }
  return { arc: 'side', rearSide: null };
}

function orient(ax: number, az: number, bx: number, bz: number, cx: number, cz: number): number {
  return (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
}

function onSegment(ax: number, az: number, bx: number, bz: number, px: number, pz: number): boolean {
  return (
    Math.min(ax, bx) <= px &&
    px <= Math.max(ax, bx) &&
    Math.min(az, bz) <= pz &&
    pz <= Math.max(az, bz)
  );
}

function segmentsIntersect(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number
): boolean {
  const o1 = orient(ax, az, bx, bz, cx, cz);
  const o2 = orient(ax, az, bx, bz, dx, dz);
  const o3 = orient(cx, cz, dx, dz, ax, az);
  const o4 = orient(cx, cz, dx, dz, bx, bz);

  if ((o1 > 0 && o2 < 0 || o1 < 0 && o2 > 0) && (o3 > 0 && o4 < 0 || o3 < 0 && o4 > 0)) {
    return true;
  }
  if (o1 === 0 && onSegment(ax, az, bx, bz, cx, cz)) return true;
  if (o2 === 0 && onSegment(ax, az, bx, bz, dx, dz)) return true;
  if (o3 === 0 && onSegment(cx, cz, dx, dz, ax, az)) return true;
  if (o4 === 0 && onSegment(cx, cz, dx, dz, bx, bz)) return true;
  return false;
}

export function segmentIntersectsObstacle(a: Cell, b: Cell, obs: RuntimeObstacle): boolean {
  if (obs.destroyed) return false;
  const x1 = 2 * a.x;
  const z1 = 2 * a.z;
  const x2 = 2 * b.x;
  const z2 = 2 * b.z;

  const minX = 2 * obs.minX - 1;
  const maxX = 2 * obs.maxX + 1;
  const minZ = 2 * obs.minZ - 1;
  const maxZ = 2 * obs.maxZ + 1;

  // Endpoint inside or on closed rectangle
  if (x1 >= minX && x1 <= maxX && z1 >= minZ && z1 <= maxZ) return true;
  if (x2 >= minX && x2 <= maxX && z2 >= minZ && z2 <= maxZ) return true;

  // Test all 4 closed edges
  if (segmentsIntersect(x1, z1, x2, z2, minX, minZ, maxX, minZ)) return true;
  if (segmentsIntersect(x1, z1, x2, z2, maxX, minZ, maxX, maxZ)) return true;
  if (segmentsIntersect(x1, z1, x2, z2, maxX, maxZ, minX, maxZ)) return true;
  if (segmentsIntersect(x1, z1, x2, z2, minX, maxZ, minX, minZ)) return true;
  return false;
}

export function hasLOS(
  a: Cell,
  b: Cell,
  obstacles: ReadonlyArray<RuntimeObstacle>,
  ignoreObstacleId?: string
): boolean {
  for (const obs of obstacles) {
    if (obs.destroyed || obs.kind !== 'high') continue;
    if (ignoreObstacleId && obs.id === ignoreObstacleId) continue;
    if (segmentIntersectsObstacle(a, b, obs)) return false;
  }
  return true;
}

export function isMeleeLegal(
  a: Cell,
  b: Cell,
  reach: number,
  obstacles: ReadonlyArray<RuntimeObstacle>
): boolean {
  const ch = chebyshevDistance(a, b);
  if (ch < 1 || ch > reach) return false;
  for (const obs of obstacles) {
    if (obs.destroyed) continue;
    if (segmentIntersectsObstacle(a, b, obs)) return false;
  }
  return true;
}

export function isObstacleAdjacentChebyshev(obs: RuntimeObstacle, pos: Cell): boolean {
  // Exists an occupied cell (ox, oz) in [minX..maxX]x[minZ..maxZ] with chebyshev == 1 from pos
  const cx = Math.max(obs.minX, Math.min(obs.maxX, pos.x));
  const cz = Math.max(obs.minZ, Math.min(obs.maxZ, pos.z));
  return chebyshevDistance({ x: cx, z: cz }, pos) === 1;
}

export function isTargetCovered(
  attackerPos: Cell,
  defenderPos: Cell,
  obstacles: ReadonlyArray<RuntimeObstacle>
): boolean {
  for (const obs of obstacles) {
    if (obs.destroyed || obs.kind !== 'low') continue;
    if (!isObstacleAdjacentChebyshev(obs, defenderPos)) continue;
    if (segmentIntersectsObstacle(attackerPos, defenderPos, obs)) return true;
  }
  return false;
}

export function isInArena(
  pos: Cell,
  arena: { minX: number; maxX: number; minZ: number; maxZ: number }
): boolean {
  return pos.x >= arena.minX && pos.x <= arena.maxX && pos.z >= arena.minZ && pos.z <= arena.maxZ;
}

export function isCellInObstacle(pos: Cell, obs: RuntimeObstacle): boolean {
  if (obs.destroyed) return false;
  return pos.x >= obs.minX && pos.x <= obs.maxX && pos.z >= obs.minZ && pos.z <= obs.maxZ;
}

export function isStaticallyWalkable(
  pos: Cell,
  arena: { minX: number; maxX: number; minZ: number; maxZ: number },
  obstacles: ReadonlyArray<RuntimeObstacle>
): boolean {
  if (!isInArena(pos, arena)) return false;
  for (const obs of obstacles) {
    if (isCellInObstacle(pos, obs)) return false;
  }
  return true;
}

export function computeAreaFootprint(
  center: Cell,
  radius: number,
  arena: { minX: number; maxX: number; minZ: number; maxZ: number },
  obstacles: ReadonlyArray<RuntimeObstacle>
): Cell[] {
  const cells: Cell[] = [];
  const minZ = Math.max(arena.minZ, center.z - radius);
  const maxZ = Math.min(arena.maxZ, center.z + radius);
  const minX = Math.max(arena.minX, center.x - radius);
  const maxX = Math.min(arena.maxX, center.x + radius);
  const r2 = radius * radius;
  for (let z = minZ; z <= maxZ; z++) {
    for (let x = minX; x <= maxX; x++) {
      const dx = x - center.x;
      const dz = z - center.z;
      if (dx * dx + dz * dz > r2) continue;
      if (hasLOS(center, { x, z }, obstacles)) {
        cells.push({ x, z });
      }
    }
  }
  return cells;
}

export function obstacleQualifiesForBlast(
  center: Cell,
  radius: number,
  obs: RuntimeObstacle,
  obstacles: ReadonlyArray<RuntimeObstacle>
): boolean {
  if (obs.destroyed) return false;
  const r2 = radius * radius;
  for (let z = obs.minZ; z <= obs.maxZ; z++) {
    for (let x = obs.minX; x <= obs.maxX; x++) {
      const cell = { x, z };
      if (distanceSquared(center, cell) > r2) continue;
      if (hasLOS(center, cell, obstacles, obs.id)) return true;
    }
  }
  return false;
}
