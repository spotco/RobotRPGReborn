import { getStatus, isBroken } from './combatEffects';
import {
  cellKey,
  computeAreaFootprint,
  distanceSquared,
  facingBetween,
  hasLOS,
  inRange,
  isInArena,
  isMeleeLegal,
  isStaticallyWalkable,
  manhattanDistance,
} from './combatGeometry';
import { ArenaBounds, asciiCompare, buildOccupancySet, findPathBFS } from './combatPathfinding';
import {
  AllyId,
  AttackKind,
  Cell,
  EnemyArchetype,
  EnemyDecisionPreview,
  ErrorCode,
  Facing,
  RuntimeObstacle,
  RuntimeUnit,
  SkillId,
  Tuning,
} from './types';

export interface SkillMeta {
  id: SkillId;
  targetType: 'enemy' | 'ally' | 'other_ally' | 'ground' | 'self';
  attackKind: AttackKind | null;
  tracking: 'unit' | 'ground' | 'self';
  requiresLaunchLOS: boolean;
  ignoresCover: boolean;
  isVault: boolean;
  isSupport: boolean;
}

export const SKILL_META: Record<SkillId, SkillMeta> = {
  ren_cut: { id: 'ren_cut', targetType: 'enemy', attackKind: 'melee', tracking: 'unit', requiresLaunchLOS: true, ignoresCover: true, isVault: false, isSupport: false },
  ren_vault: { id: 'ren_vault', targetType: 'ground', attackKind: null, tracking: 'ground', requiresLaunchLOS: true, ignoresCover: true, isVault: true, isSupport: false },
  ren_sever: { id: 'ren_sever', targetType: 'enemy', attackKind: 'melee', tracking: 'unit', requiresLaunchLOS: true, ignoresCover: true, isVault: false, isSupport: false },
  kurumi_challenge: { id: 'kurumi_challenge', targetType: 'enemy', attackKind: 'direct', tracking: 'unit', requiresLaunchLOS: true, ignoresCover: true, isVault: false, isSupport: false },
  kurumi_ram: { id: 'kurumi_ram', targetType: 'enemy', attackKind: 'melee', tracking: 'unit', requiresLaunchLOS: true, ignoresCover: true, isVault: false, isSupport: false },
  kurumi_bulwark: { id: 'kurumi_bulwark', targetType: 'self', attackKind: null, tracking: 'self', requiresLaunchLOS: false, ignoresCover: true, isVault: false, isSupport: true },
  manami_lance: { id: 'manami_lance', targetType: 'enemy', attackKind: 'direct', tracking: 'unit', requiresLaunchLOS: true, ignoresCover: true, isVault: false, isSupport: false },
  manami_spike: { id: 'manami_spike', targetType: 'enemy', attackKind: 'direct', tracking: 'unit', requiresLaunchLOS: true, ignoresCover: false, isVault: false, isSupport: false },
  manami_salvo: { id: 'manami_salvo', targetType: 'ground', attackKind: 'blast', tracking: 'ground', requiresLaunchLOS: false, ignoresCover: true, isVault: false, isSupport: false },
  simone_mend: { id: 'simone_mend', targetType: 'ally', attackKind: null, tracking: 'unit', requiresLaunchLOS: true, ignoresCover: true, isVault: false, isSupport: true },
  simone_relay: { id: 'simone_relay', targetType: 'other_ally', attackKind: null, tracking: 'unit', requiresLaunchLOS: true, ignoresCover: true, isVault: false, isSupport: true },
  simone_expose: { id: 'simone_expose', targetType: 'enemy', attackKind: 'direct', tracking: 'unit', requiresLaunchLOS: true, ignoresCover: true, isVault: false, isSupport: false },
  sentinel_hammer: { id: 'sentinel_hammer', targetType: 'ground', attackKind: 'blast', tracking: 'ground', requiresLaunchLOS: true, ignoresCover: true, isVault: false, isSupport: false },
  sentinel_quake: { id: 'sentinel_quake', targetType: 'self', attackKind: 'blast', tracking: 'self', requiresLaunchLOS: false, ignoresCover: true, isVault: false, isSupport: false },
  mortar_shell: { id: 'mortar_shell', targetType: 'ground', attackKind: 'blast', tracking: 'ground', requiresLaunchLOS: false, ignoresCover: true, isVault: false, isSupport: false },
  hound_rend: { id: 'hound_rend', targetType: 'enemy', attackKind: 'melee', tracking: 'unit', requiresLaunchLOS: true, ignoresCover: true, isVault: false, isSupport: false },
};

export function getSkillRadius(skillId: SkillId, tuning: Tuning): number {
  const sk = tuning.skills[skillId] as unknown as Record<string, number>;
  return typeof sk.radius === 'number' ? sk.radius : 0;
}

export function getSkillDamageBreak(skillId: SkillId, tuning: Tuning): { hpDamage: number; breakDamage: number } {
  const sk = tuning.skills[skillId] as unknown as Record<string, number>;
  return {
    hpDamage: typeof sk.damage === 'number' ? sk.damage : 0,
    breakDamage: typeof sk.break === 'number' ? sk.break : 0,
  };
}

export function computeThreatScores(
  enemy: RuntimeUnit,
  units: ReadonlyArray<RuntimeUnit>,
  tuning: Tuning
): Partial<Record<AllyId, number>> {
  const aiCfg = tuning.ai[enemy.archetype as EnemyArchetype];
  const penalty =
    aiCfg && aiCfg.distanceThreatPenalty !== null
      ? aiCfg.distanceThreatPenalty
      : tuning.global.distanceThreatPenalty;
  const scores: Partial<Record<AllyId, number>> = {};
  for (const u of units) {
    if (!u.alive || u.team !== 'ally') continue;
    const aid = u.id as AllyId;
    const thr = enemy.threat[aid] ?? 0;
    const dist = manhattanDistance(enemy, u);
    scores[aid] = thr - dist * penalty;
  }
  return scores;
}

export function selectAggroTarget(
  enemy: RuntimeUnit,
  units: ReadonlyArray<RuntimeUnit>,
  tuning: Tuning,
  tick: number
): RuntimeUnit | null {
  const livingAllies = units.filter((u) => u.alive && u.team === 'ally');
  if (livingAllies.length === 0) return null;

  const taunt = getStatus(enemy, 'taunt', tick);
  if (taunt) {
    const src = livingAllies.find((a) => a.id === taunt.sourceId);
    if (src) return src;
  }

  const scores = computeThreatScores(enemy, units, tuning);
  let best: RuntimeUnit = livingAllies[0];
  let bestScore = scores[best.id as AllyId] ?? -Infinity;
  let bestD2 = distanceSquared(enemy, best);

  for (let i = 1; i < livingAllies.length; i++) {
    const cand = livingAllies[i];
    const cs = scores[cand.id as AllyId] ?? -Infinity;
    const cd2 = distanceSquared(enemy, cand);
    if (
      cs > bestScore ||
      (cs === bestScore && cd2 < bestD2) ||
      (cs === bestScore && cd2 === bestD2 && cand.hp < best.hp) ||
      (cs === bestScore && cd2 === bestD2 && cand.hp === best.hp && asciiCompare(cand.id, best.id) < 0)
    ) {
      best = cand;
      bestScore = cs;
      bestD2 = cd2;
    }
  }
  return best;
}

export function checkLaunchGeometryFromCell(
  actorPos: Cell,
  actorId: string,
  skillId: SkillId,
  target: RuntimeUnit | null,
  center: Cell | null,
  units: ReadonlyArray<RuntimeUnit>,
  arena: ArenaBounds,
  obstacles: ReadonlyArray<RuntimeObstacle>,
  tuning: Tuning
): ErrorCode | null {
  const meta = SKILL_META[skillId];
  const sk = tuning.skills[skillId];

  if (meta.targetType === 'self') {
    return null;
  }

  if (meta.targetType === 'ground') {
    if (!center) return 'E_TARGET';
    if (!isInArena(center, arena)) return 'E_BOUNDS';
    if (!isStaticallyWalkable(center, arena, obstacles)) return 'E_BLOCKED';
    if (meta.isVault) {
      if (actorPos.x === center.x && actorPos.z === center.z) return 'E_DISTANCE';
      if (!inRange(actorPos, center, sk.range)) return 'E_DISTANCE';
      if (!hasLOS(actorPos, center, obstacles)) return 'E_LOS';
      const occ = units.some((u) => u.alive && u.id !== actorId && u.x === center.x && u.z === center.z);
      if (occ) return 'E_OCCUPIED';
      return null;
    }
    if (!inRange(actorPos, center, sk.range)) return 'E_DISTANCE';
    if (meta.requiresLaunchLOS && !hasLOS(actorPos, center, obstacles)) return 'E_LOS';
    return null;
  }

  // Unit target
  if (!target) return 'E_TARGET';
  if (!target.alive) return 'E_DEAD';
  if (meta.attackKind === 'melee') {
    if (!isMeleeLegal(actorPos, target, sk.range, obstacles)) return 'E_DISTANCE';
    return null;
  }
  if (!inRange(actorPos, target, sk.range)) return 'E_DISTANCE';
  if (meta.requiresLaunchLOS && !hasLOS(actorPos, target, obstacles)) return 'E_LOS';
  return null;
}

export function isAutoAttackLegalFromCell(
  actorPos: Cell,
  actorAuto: { kind: 'melee' | 'direct'; range: number },
  target: RuntimeUnit,
  obstacles: ReadonlyArray<RuntimeObstacle>
): boolean {
  if (!target.alive) return false;
  if (actorAuto.kind === 'melee') {
    return isMeleeLegal(actorPos, target, actorAuto.range, obstacles);
  }
  return inRange(actorPos, target, actorAuto.range) && hasLOS(actorPos, target, obstacles);
}

export function enemySpecialConditionOk(
  enemy: RuntimeUnit,
  skillId: SkillId,
  units: ReadonlyArray<RuntimeUnit>,
  arena: ArenaBounds,
  obstacles: ReadonlyArray<RuntimeObstacle>,
  tuning: Tuning
): boolean {
  if (skillId === 'sentinel_quake') {
    const q = tuning.skills.sentinel_quake;
    const fp = computeAreaFootprint(enemy, q.radius, arena, obstacles);
    const fpSet = new Set(fp.map((c) => cellKey(c.x, c.z)));
    let count = 0;
    for (const u of units) {
      if (u.alive && u.team === 'ally' && fpSet.has(cellKey(u.x, u.z))) count++;
    }
    return count >= q.minTargets;
  }
  return true;
}

export interface EnemyDecision {
  action: 'cast' | 'approach' | 'hold' | 'locked' | 'broken';
  skillId: SkillId | null;
  targetId: string | null;
  center: Cell | null;
  path: Cell[] | null;
  destination: Cell | null;
  facing: Facing | null;
}

export function decideEnemyAction(
  enemy: RuntimeUnit,
  units: ReadonlyArray<RuntimeUnit>,
  arena: ArenaBounds,
  obstacles: ReadonlyArray<RuntimeObstacle>,
  tuning: Tuning,
  tick: number,
  target: RuntimeUnit | null
): EnemyDecision {
  if (!enemy.alive) {
    return { action: 'locked', skillId: null, targetId: null, center: null, path: null, destination: null, facing: null };
  }
  if (isBroken(enemy, tick)) {
    return { action: 'broken', skillId: null, targetId: target?.id ?? null, center: null, path: null, destination: null, facing: null };
  }
  if (enemy.cast !== null || tick < enemy.actionReadyAt) {
    return {
      action: 'locked',
      skillId: enemy.cast?.skillId ?? null,
      targetId: target?.id ?? null,
      center: enemy.cast?.center ?? null,
      path: null,
      destination: null,
      facing: null,
    };
  }
  if (!target) {
    return { action: 'hold', skillId: null, targetId: null, center: null, path: null, destination: null, facing: null };
  }

  const aiCfg = tuning.ai[enemy.archetype as EnemyArchetype];
  const desiredFacing = facingBetween(enemy, target, enemy.facing);

  for (const skillId of aiCfg.priority) {
    const sk = tuning.skills[skillId];
    const cdAt = enemy.cooldowns[skillId] ?? 0;
    if (enemy.energy < sk.cost || tick < cdAt) continue;
    if (!enemySpecialConditionOk(enemy, skillId, units, arena, obstacles, tuning)) continue;
    const meta = SKILL_META[skillId];
    const center = meta.targetType === 'ground' ? { x: target.x, z: target.z } : meta.targetType === 'self' ? { x: enemy.x, z: enemy.z } : null;
    const geoErr = checkLaunchGeometryFromCell(
      enemy,
      enemy.id,
      skillId,
      meta.targetType === 'self' ? enemy : target,
      center,
      units,
      arena,
      obstacles,
      tuning
    );
    if (geoErr !== null) continue;
    return {
      action: 'cast',
      skillId,
      targetId: meta.targetType === 'self' ? enemy.id : target.id,
      center,
      path: null,
      destination: null,
      facing: desiredFacing,
    };
  }

  // Approach or hold (honor configured approach behavior — F-20)
  const useMeleeApproach = aiCfg.approach === 'melee';
  const meleeAutoReach = enemy.auto.kind === 'melee' ? enemy.auto.range : 1;
  const holdPred = useMeleeApproach
    ? (c: Cell) => isMeleeLegal(c, target, meleeAutoReach, obstacles)
    : (c: Cell) => isAutoAttackLegalFromCell(c, enemy.auto, target, obstacles);

  if (holdPred(enemy)) {
    return {
      action: 'hold',
      skillId: null,
      targetId: target.id,
      center: null,
      path: null,
      destination: null,
      facing: desiredFacing,
    };
  }

  const occupied = buildOccupancySet(units, enemy.id);
  let goalPred: (c: Cell) => boolean = holdPred;

  if (!useMeleeApproach && enemy.archetype === 'mortar') {
    const shell = tuning.skills.mortar_shell;
    const shellReady = enemy.energy >= shell.cost && tick >= (enemy.cooldowns.mortar_shell ?? 0);
    if (shellReady) {
      goalPred = (c) => inRange(c, target, shell.range);
    }
  }

  if (goalPred(enemy)) {
    return {
      action: 'hold',
      skillId: null,
      targetId: target.id,
      center: null,
      path: null,
      destination: null,
      facing: desiredFacing,
    };
  }

  const path = findPathBFS(enemy, goalPred, arena, obstacles, occupied);
  if (path && path.length >= 2) {
    return {
      action: 'approach',
      skillId: null,
      targetId: target.id,
      center: null,
      path,
      destination: path[1],
      facing: desiredFacing,
    };
  }

  return {
    action: 'approach',
    skillId: null,
    targetId: target.id,
    center: null,
    path: null,
    destination: null,
    facing: desiredFacing,
  };
}

export function buildEnemyDecisionPreview(
  enemy: RuntimeUnit,
  units: ReadonlyArray<RuntimeUnit>,
  arena: ArenaBounds,
  obstacles: ReadonlyArray<RuntimeObstacle>,
  tuning: Tuning,
  tick: number
): EnemyDecisionPreview & { path: Cell[] | null } {
  const scores = computeThreatScores(enemy, units, tuning);
  const target = selectAggroTarget(enemy, units, tuning, tick);
  const dec = decideEnemyAction(enemy, units, arena, obstacles, tuning, tick, target);
  return {
    targetId: target?.id ?? null,
    action: dec.action,
    skillId: dec.skillId,
    destination: dec.destination,
    scores,
    path: dec.path,
  };
}
