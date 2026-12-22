import {
  SKILL_META,
  checkLaunchGeometryFromCell,
  getSkillDamageBreak,
  getSkillRadius,
} from './combatAI';
import { calculateDamage, isBroken } from './combatEffects';
import {
  classifyArc,
  computeAreaFootprint,
  distanceSquared,
  hasLOS,
  isMeleeLegal,
  isStaticallyWalkable,
  isTargetCovered,
} from './combatGeometry';
import { ArenaBounds, buildOccupancySet, findPathBFS } from './combatPathfinding';
import {
  AllyId,
  CastMode,
  Cell,
  ErrorCode,
  FlankSide,
  Order,
  Preview,
  RuntimeObstacle,
  RuntimeUnit,
  SkillId,
  Tuning,
} from './types';

export function isRearPosition(
  pos: Cell,
  target: RuntimeUnit,
  side: FlankSide,
  obstacles: ReadonlyArray<RuntimeObstacle>
): boolean {
  if (!isMeleeLegal(pos, target, 1, obstacles)) return false;
  const { arc, rearSide } = classifyArc(target.facing, target, pos);
  if (arc !== 'rear') return false;
  if (side === 'left') return rearSide === 'left';
  if (side === 'right') return rearSide === 'right';
  return true;
}

export function isCellInZone(
  cell: Cell,
  zone: { minX: number; maxX: number; minZ: number; maxZ: number }
): boolean {
  return cell.x >= zone.minX && cell.x <= zone.maxX && cell.z >= zone.minZ && cell.z <= zone.maxZ;
}

export function isRearCastMode(mode: CastMode): boolean {
  return mode === 'rear' || mode === 'rear_left' || mode === 'rear_right';
}

export function castModeToFlankSide(mode: CastMode): FlankSide {
  if (mode === 'rear_left') return 'left';
  if (mode === 'rear_right') return 'right';
  return 'either';
}

export function validateCastTarget(
  actor: RuntimeUnit,
  skillId: SkillId,
  target: RuntimeUnit | null,
  center: Cell | null,
  arena: ArenaBounds,
  obstacles: ReadonlyArray<RuntimeObstacle>
): ErrorCode | null {
  if (!actor.skills.includes(skillId)) return 'E_SKILL';
  const meta = SKILL_META[skillId];
  if (meta.targetType === 'ground') {
    if (!center || !Number.isSafeInteger(center.x) || !Number.isSafeInteger(center.z)) return 'E_TARGET';
    if (center.x < arena.minX || center.x > arena.maxX || center.z < arena.minZ || center.z > arena.maxZ) {
      return 'E_BOUNDS';
    }
    if (obstacles.some((o) => !o.destroyed && center.x >= o.minX && center.x <= o.maxX && center.z >= o.minZ && center.z <= o.maxZ)) {
      return 'E_BLOCKED';
    }
    return null;
  }
  if (meta.targetType === 'self') {
    if (!target || target.id !== actor.id) return 'E_TARGET';
    return null;
  }
  if (!target) return 'E_TARGET';
  if (meta.targetType === 'enemy' && target.team === actor.team) return 'E_TARGET';
  if (meta.targetType === 'ally' && target.team !== actor.team) return 'E_TARGET';
  if (meta.targetType === 'other_ally' && (target.team !== actor.team || target.id === actor.id)) return 'E_TARGET';
  if (!target.alive) return 'E_DEAD';
  return null;
}

export function validateSkillStart(
  actor: RuntimeUnit,
  skillId: SkillId,
  target: RuntimeUnit | null,
  center: Cell | null,
  units: ReadonlyArray<RuntimeUnit>,
  arena: ArenaBounds,
  obstacles: ReadonlyArray<RuntimeObstacle>,
  tuning: Tuning,
  tick: number
): ErrorCode | null {
  const targetErr = validateCastTarget(actor, skillId, target, center, arena, obstacles);
  if (targetErr) return targetErr;
  // Exact order from Section 20.3: Broken, Busy, Cooldown, Energy, Distance, LOS, Destination occupancy
  if (isBroken(actor, tick)) return 'E_BROKEN';
  if (actor.cast !== null || tick < actor.actionReadyAt) return 'E_BUSY';
  const sk = tuning.skills[skillId];
  const cdAt = actor.cooldowns[skillId] ?? 0;
  if (tick < cdAt) return 'E_COOLDOWN';
  if (actor.energy < sk.cost) return 'E_ENERGY';

  return checkLaunchGeometryFromCell(actor, actor.id, skillId, target, center, units, arena, obstacles, tuning);
}

export function expandMacro(
  macro: 'assault' | 'draw' | 'suppress' | 'enable',
  actorId: AllyId,
  targetId: string,
  extra?: { side?: FlankSide; enemyId?: string }
): Order[] | null {
  if (macro === 'assault') {
    if (actorId !== 'ally_ren') return null;
    const side = extra?.side ?? 'either';
    return [
      { kind: 'flank', targetId, side },
      { kind: 'cast', skillId: 'ren_cut', targetId, center: null, mode: 'rear' },
      { kind: 'cast', skillId: 'ren_sever', targetId, center: null, mode: 'rear' },
      { kind: 'engage', targetId },
    ];
  }
  if (macro === 'draw') {
    if (actorId !== 'ally_kurumi') return null;
    return [
      { kind: 'cast', skillId: 'kurumi_challenge', targetId, center: null, mode: 'seek' },
      { kind: 'cast', skillId: 'kurumi_ram', targetId, center: null, mode: 'seek' },
      { kind: 'engage', targetId },
    ];
  }
  if (macro === 'suppress') {
    if (actorId !== 'ally_manami') return null;
    return [
      { kind: 'cast', skillId: 'manami_spike', targetId, center: null, mode: 'seek' },
      { kind: 'cast', skillId: 'manami_lance', targetId, center: null, mode: 'seek' },
      { kind: 'engage', targetId },
    ];
  }
  if (macro === 'enable') {
    if (actorId !== 'ally_simone' || !extra?.enemyId) return null;
    return [
      { kind: 'cast', skillId: 'simone_expose', targetId: extra.enemyId, center: null, mode: 'seek' },
      { kind: 'cast', skillId: 'simone_relay', targetId, center: null, mode: 'seek' },
    ];
  }
  return null;
}

export function previewMove(
  actor: RuntimeUnit,
  destination: Cell,
  units: ReadonlyArray<RuntimeUnit>,
  arena: ArenaBounds,
  obstacles: ReadonlyArray<RuntimeObstacle>,
  tick: number
): Preview {
  const reasons: ErrorCode[] = [];
  if (!actor.alive) reasons.push('E_DEAD');
  if (isBroken(actor, tick)) reasons.push('E_BROKEN');
  if (actor.cast !== null || tick < actor.actionReadyAt) reasons.push('E_BUSY');
  if (tick < actor.moveReadyAt) reasons.push('E_BUSY');
  if (destination.x < arena.minX || destination.x > arena.maxX || destination.z < arena.minZ || destination.z > arena.maxZ) {
    reasons.push('E_BOUNDS');
  } else if (!isStaticallyWalkable(destination, arena, obstacles)) {
    reasons.push('E_BLOCKED');
  }

  const canPathfind = reasons.every((r) => r === 'E_BROKEN' || r === 'E_BUSY');
  let path: Cell[] | null = null;
  if (canPathfind) {
    const occ = buildOccupancySet(units, actor.id);
    if (actor.x === destination.x && actor.z === destination.z) {
      path = [{ x: actor.x, z: actor.z }];
    } else if (!occ.has(`${destination.x},${destination.z}`)) {
      path = findPathBFS(actor, (c) => c.x === destination.x && c.z === destination.z, arena, obstacles, occ);
    }
    if (!path && reasons.length === 0) {
      const code: ErrorCode = occ.has(`${destination.x},${destination.z}`) ? 'E_OCCUPIED' : 'E_BLOCKED';
      (reasons as ErrorCode[]).push(code);
    }
  }

  return {
    legalNow: reasons.length === 0 && path !== null,
    reasons,
    path,
    destination: { x: destination.x, z: destination.z },
    earliestMoveAt: Math.max(tick, actor.actionReadyAt, actor.moveReadyAt, actor.brokenUntil),
    earliestActionAt: Math.max(tick, actor.actionReadyAt, actor.brokenUntil),
    distanceSquared: distanceSquared(actor, destination),
    los: hasLOS(actor, destination, obstacles),
    cover: null,
    arc: null,
    predictedImpactAt: null,
    predictedDamage: null,
    predictedBreak: null,
    footprint: [],
  };
}

export function previewFlank(
  actor: RuntimeUnit,
  target: RuntimeUnit,
  side: FlankSide,
  units: ReadonlyArray<RuntimeUnit>,
  arena: ArenaBounds,
  obstacles: ReadonlyArray<RuntimeObstacle>,
  tick: number
): Preview {
  const reasons: ErrorCode[] = [];
  if (!actor.alive || !target.alive) reasons.push('E_DEAD');
  if (isBroken(actor, tick)) reasons.push('E_BROKEN');
  if (actor.cast !== null || tick < actor.actionReadyAt || tick < actor.moveReadyAt) reasons.push('E_BUSY');

  const occ = buildOccupancySet(units, actor.id);
  const path = target.alive
    ? findPathBFS(actor, (c) => isRearPosition(c, target, side, obstacles), arena, obstacles, occ)
    : null;
  const dest = path && path.length > 0 ? path[path.length - 1] : null;
  if (!path && reasons.length === 0) reasons.push('E_BLOCKED');

  return {
    legalNow: reasons.length === 0 && path !== null,
    reasons,
    path,
    destination: dest,
    earliestMoveAt: Math.max(tick, actor.actionReadyAt, actor.moveReadyAt, actor.brokenUntil),
    earliestActionAt: Math.max(tick, actor.actionReadyAt, actor.brokenUntil),
    distanceSquared: distanceSquared(actor, target),
    los: hasLOS(actor, target, obstacles),
    cover: null,
    arc: classifyArc(target.facing, target, actor).arc,
    predictedImpactAt: null,
    predictedDamage: null,
    predictedBreak: null,
    footprint: [],
  };
}

export function previewCast(
  actor: RuntimeUnit,
  skillId: SkillId,
  target: RuntimeUnit | null,
  center: Cell | null,
  units: ReadonlyArray<RuntimeUnit>,
  arena: ArenaBounds,
  obstacles: ReadonlyArray<RuntimeObstacle>,
  tuning: Tuning,
  tick: number
): Preview {
  const meta = SKILL_META[skillId];
  const sk = tuning.skills[skillId];
  const reasons: ErrorCode[] = [];

  if (!actor.alive) {
    reasons.push('E_DEAD');
  } else {
    const startErr = validateSkillStart(actor, skillId, target, center, units, arena, obstacles, tuning, tick);
    if (startErr) reasons.push(startErr);
  }

  const effCenter = meta.targetType === 'self' ? { x: actor.x, z: actor.z } : center;
  const refPos = target ?? effCenter;
  const d2 = refPos ? distanceSquared(actor, refPos) : null;
  const los = refPos ? hasLOS(actor, refPos, obstacles) : null;

  let arc: Preview['arc'] = null;
  let cover: boolean | null = null;
  let predictedDamage: number | null = null;
  let predictedBreak: number | null = null;
  let footprint: Cell[] = [];

  if (meta.targetType === 'ground' || meta.targetType === 'self') {
    const r = getSkillRadius(skillId, tuning);
    if (effCenter && !meta.isVault) {
      footprint = computeAreaFootprint(effCenter, r, arena, obstacles);
    } else if (effCenter && meta.isVault) {
      footprint = [{ x: effCenter.x, z: effCenter.z }];
    }
    const db = getSkillDamageBreak(skillId, tuning);
    if (db.hpDamage > 0 || db.breakDamage > 0) {
      predictedDamage = db.hpDamage;
      predictedBreak = db.breakDamage;
    }
  } else if (target) {
    footprint = target.alive ? [{ x: target.x, z: target.z }] : [];
    const arcInfo = classifyArc(target.facing, target, actor);
    arc = arcInfo.arc;
    cover = meta.attackKind === 'direct' ? isTargetCovered(actor, target, obstacles) : false;

    const db = getSkillDamageBreak(skillId, tuning);
    if (meta.attackKind && (db.hpDamage > 0 || db.breakDamage > 0)) {
      const skObj = sk as unknown as Record<string, number>;
      const rearBonus =
        arcInfo.arc === 'rear' && typeof skObj.rearBonus === 'number' ? skObj.rearBonus : 0;
      const calc = calculateDamage({
        baseDamage: db.hpDamage,
        rearBonus,
        attackKind: meta.attackKind,
        arc: arcInfo.arc,
        target,
        tick,
        targetCovered: cover,
        ignoresCover: meta.ignoresCover,
        global: tuning.global,
      });
      const effectiveDamage = Math.min(target.hp, calc.calculatedDamage);
      predictedDamage = effectiveDamage;
      predictedBreak =
        effectiveDamage >= target.hp || isBroken(target, tick)
          ? 0
          : Math.min(db.breakDamage, target.maxBreak - target.breakValue);
    }
  }

  const legalNow = reasons.length === 0;
  return {
    legalNow,
    reasons,
    path: null,
    destination: meta.isVault && effCenter ? { x: effCenter.x, z: effCenter.z } : null,
    earliestMoveAt: Math.max(tick, actor.actionReadyAt, actor.moveReadyAt, actor.brokenUntil),
    earliestActionAt: Math.max(
      tick,
      actor.actionReadyAt,
      actor.cooldowns[skillId] ?? 0,
      actor.brokenUntil
    ),
    distanceSquared: d2,
    los,
    cover,
    arc,
    predictedImpactAt: legalNow ? tick + sk.windup : null,
    predictedDamage,
    predictedBreak,
    footprint,
  };
}
