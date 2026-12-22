import { CARDINAL_DIRS, cellKey, isStaticallyWalkable } from './combatGeometry';
import { Cell, Facing, RuntimeObstacle, RuntimeUnit } from './types';

export interface ArenaBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export function buildOccupancySet(
  units: ReadonlyArray<RuntimeUnit>,
  excludeUnitId?: string
): Set<string> {
  const occupied = new Set<string>();
  for (const u of units) {
    if (!u.alive) continue;
    if (excludeUnitId && u.id === excludeUnitId) continue;
    occupied.add(cellKey(u.x, u.z));
  }
  return occupied;
}

export function findPathBFS(
  start: Cell,
  goalPredicate: (cell: Cell) => boolean,
  arena: ArenaBounds,
  obstacles: ReadonlyArray<RuntimeObstacle>,
  occupiedByOthers: ReadonlySet<string>
): Cell[] | null {
  const startKey = cellKey(start.x, start.z);
  const visited = new Set<string>([startKey]);
  const parent = new Map<string, string | null>([[startKey, null]]);
  const cellMap = new Map<string, Cell>([[startKey, { x: start.x, z: start.z }]]);
  const queue: Cell[] = [{ x: start.x, z: start.z }];
  let head = 0;

  while (head < queue.length) {
    const cur = queue[head++];
    if (goalPredicate(cur)) {
      const path: Cell[] = [];
      let k: string | null = cellKey(cur.x, cur.z);
      while (k !== null) {
        path.push(cellMap.get(k)!);
        k = parent.get(k) ?? null;
      }
      path.reverse();
      return path;
    }

    const curKey = cellKey(cur.x, cur.z);
    for (const dir of CARDINAL_DIRS) {
      const nx = cur.x + dir.dx;
      const nz = cur.z + dir.dz;
      const nk = cellKey(nx, nz);
      if (visited.has(nk)) continue;
      const next: Cell = { x: nx, z: nz };
      if (!isStaticallyWalkable(next, arena, obstacles)) continue;
      if (occupiedByOthers.has(nk)) continue;
      visited.add(nk);
      parent.set(nk, curKey);
      cellMap.set(nk, next);
      queue.push(next);
    }
  }
  return null;
}

export interface MoveProposal {
  unitId: string;
  team: 'ally' | 'enemy';
  blockedTicks: number;
  from: Cell;
  to: Cell;
  facing: Facing;
}

export function arbitrateMoves(proposals: ReadonlyArray<MoveProposal>): {
  winners: MoveProposal[];
  losers: MoveProposal[];
} {
  const byDest = new Map<string, MoveProposal[]>();
  for (const p of proposals) {
    const k = cellKey(p.to.x, p.to.z);
    let list = byDest.get(k);
    if (!list) {
      list = [];
      byDest.set(k, list);
    }
    list.push(p);
  }

  const winners: MoveProposal[] = [];
  const losers: MoveProposal[] = [];
  for (const list of byDest.values()) {
    list.sort((a, b) => {
      if (a.blockedTicks !== b.blockedTicks) return b.blockedTicks - a.blockedTicks;
      if (a.team !== b.team) return a.team === 'ally' ? -1 : 1;
      return asciiCompare(a.unitId, b.unitId);
    });
    winners.push(list[0]);
    for (let i = 1; i < list.length; i++) losers.push(list[i]);
  }
  return { winners, losers };
}

export function asciiCompare(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}
