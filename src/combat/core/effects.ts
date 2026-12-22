import {
  evaluateTrajectory,
  hasGroundLOS,
  hasRationalGroundLOSFromSegment,
  isIn90DegCone,
  isInCircleEffect,
  isUnitInRange,
  pointCloserThanSegment,
} from './geometry';
import { floorDivBig, toSafeInt } from './math';
import {
  ActionPhase,
  ActionState,
  CombatEvent,
  CombatEventType,
  CombatState,
  ContactKind,
  Footprint,
  ObstacleState,
  PositionClass,
  SkillConfig,
  StatusId,
  TrajectoryResult,
  TuningConfig,
  TuningConstants,
  UnitState,
  Vec3,
  VisualEvent,
  VisualKind,
} from './types';

export const VISUAL_DURATIONS: Readonly<Record<VisualKind, number>> = Object.freeze({
  melee_slash: 3,
  ranged_tracer: 3,
  heal_beam: 4,
  dash_trail: 2,
  area_impact: 3,
  cone_impact: 4,
  damage_number: 8,
  heal_number: 8,
  break_flash: 5,
  death_burst: 5,
  taunt_ring: 4,
  interrupt_flash: 4,
});

/**
 * §8.1 Exact BigInt damage calculation.
 */
export function calculateDamage(
  baseDamage: number,
  isCovered: boolean,
  isBroken: boolean,
  vulnerabilityBps: number,
  constants: TuningConstants
): number {
  if (baseDamage <= 0) return 0;
  const coverBps = isCovered ? BigInt(constants.coverDamageBps) : 10000n;
  const brokenBps = isBroken ? BigInt(constants.brokenDamageBps) : 10000n;
  const vulnBps = BigInt(vulnerabilityBps);
  const denom = 10000n * 10000n * 10000n;
  const num = BigInt(baseDamage) * coverBps * brokenBps * vulnBps;
  const res = floorDivBig(num, denom);
  return res < 1n ? 1 : toSafeInt(res);
}

export interface EventDraft {
  actorId?: string | null;
  targetId?: string | null;
  obstacleId?: string | null;
  skillId?: string | null;
  displayName?: string | null;
  actionId?: number | null;
  pulseIndex?: number | null;
  projectileId?: number | null;
  zoneId?: number | null;
  phase?: ActionPhase | null;
  from?: Vec3 | null;
  to?: Vec3 | null;
  footprint?: Footprint | null;
  contact?: ContactKind | null;
  contactId?: string | null;
  coveredBy?: string[];
  arcOverWalls?: string[];
  amount?: number | null;
  damage?: number | null;
  breakDamage?: number | null;
  healing?: number | null;
  hpAfter?: number | null;
  breakAfter?: number | null;
  energyAfter?: number | null;
  statusId?: StatusId | null;
  untilTick?: number | null;
  positionClass?: PositionClass | null;
  trajectory?: TrajectoryResult | null;
  visual?: VisualKind | null;
  durationTicks?: number | null;
  reason?: string | null;
  relatedIds?: string[];
}

export function createCombatEvent(
  state: CombatState,
  tick: number,
  type: CombatEventType,
  draft: EventDraft = {}
): CombatEvent {
  const id = state.nextEventId++;
  const visual = draft.visual ?? null;
  const durationTicks =
    draft.durationTicks !== undefined
      ? draft.durationTicks
      : visual !== null
        ? VISUAL_DURATIONS[visual]
        : null;

  return {
    id,
    tick,
    type,
    actorId: draft.actorId ?? null,
    targetId: draft.targetId ?? null,
    obstacleId: draft.obstacleId ?? null,
    skillId: draft.skillId ?? null,
    displayName: draft.displayName ?? null,
    actionId: draft.actionId ?? null,
    pulseIndex: draft.pulseIndex ?? null,
    projectileId: draft.projectileId ?? null,
    zoneId: draft.zoneId ?? null,
    phase: draft.phase ?? null,
    from: draft.from ? { x: draft.from.x, y: draft.from.y, z: draft.from.z } : null,
    to: draft.to ? { x: draft.to.x, y: draft.to.y, z: draft.to.z } : null,
    footprint: draft.footprint ? cloneFootprint(draft.footprint) : null,
    contact: draft.contact ?? null,
    contactId: draft.contactId ?? null,
    coveredBy: draft.coveredBy ? [...draft.coveredBy] : [],
    arcOverWalls: draft.arcOverWalls ? [...draft.arcOverWalls] : [],
    amount: draft.amount ?? null,
    damage: draft.damage ?? null,
    breakDamage: draft.breakDamage ?? null,
    healing: draft.healing ?? null,
    hpAfter: draft.hpAfter ?? null,
    breakAfter: draft.breakAfter ?? null,
    energyAfter: draft.energyAfter ?? null,
    statusId: draft.statusId ?? null,
    untilTick: draft.untilTick ?? null,
    positionClass: draft.positionClass ?? null,
    trajectory: draft.trajectory ?? null,
    visual,
    durationTicks,
    reason: draft.reason ?? null,
    relatedIds: draft.relatedIds ? [...draft.relatedIds] : [],
  };
}

export function cloneFootprint(fp: Footprint): Footprint {
  switch (fp.kind) {
    case 'none':
      return { kind: 'none' };
    case 'unit':
      return { kind: 'unit', targetId: fp.targetId, range: fp.range };
    case 'circle':
      return {
        kind: 'circle',
        center: { x: fp.center.x, z: fp.center.z },
        radius: fp.radius,
        originRadius: fp.originRadius,
      };
    case 'cone':
      return {
        kind: 'cone',
        origin: { x: fp.origin.x, z: fp.origin.z },
        heading: { x: fp.heading.x, z: fp.heading.z },
        range: fp.range,
        originRadius: fp.originRadius,
        degrees: 90,
      };
    case 'capsule':
      return {
        kind: 'capsule',
        from: { x: fp.from.x, z: fp.from.z },
        to: { x: fp.to.x, z: fp.to.z },
        radius: fp.radius,
      };
    case 'aura':
      return {
        kind: 'aura',
        center: { x: fp.center.x, z: fp.center.z },
        radius: fp.radius,
        originRadius: fp.originRadius,
        affectedIds: [...fp.affectedIds],
      };
  }
}

export function deriveVisualEvents(
  allEvents: ReadonlyArray<CombatEvent>,
  currentTick: number
): VisualEvent[] {
  const visuals: VisualEvent[] = [];
  for (const ev of allEvents) {
    if (ev.visual === null || ev.durationTicks === null) continue;
    if (ev.tick <= currentTick && currentTick < ev.tick + ev.durationTicks) {
      visuals.push({
        eventId: ev.id,
        tick: ev.tick,
        kind: ev.visual,
        actorId: ev.actorId,
        targetId: ev.targetId,
        skillId: ev.skillId,
        from: ev.from ? { x: ev.from.x, y: ev.from.y, z: ev.from.z } : null,
        to: ev.to ? { x: ev.to.x, y: ev.to.y, z: ev.to.z } : null,
        footprint: ev.footprint ? cloneFootprint(ev.footprint) : null,
        amount: ev.damage ?? ev.healing ?? ev.amount,
        durationTicks: ev.durationTicks,
      });
    }
  }
  return visuals;
}

/**
 * Check whether a unit is threatened by a committed hostile action with remaining applicable effects (§19.7, F-09).
 */
export function isUnitThreatenedByAction(
  unit: UnitState,
  source: UnitState,
  action: ActionState,
  skill: SkillConfig,
  tuning: TuningConfig,
  obstacles: ReadonlyArray<ObstacleState>
): boolean {
  if (!unit.alive || !source.alive || unit.team === source.team) return false;
  if (action.phase !== 'cast' && action.phase !== 'channel') return false;

  // Non-dash skills must still have at least one unresolved pulse remaining
  if (skill.kind !== 'dash') {
    const hasFuturePulse =
      action.phase === 'cast'
        ? skill.pulseTicks.length > 0
        : skill.pulseTicks.some((p) => p > action.elapsedTicks);
    if (!hasFuturePulse) return false;
  } else {
    // Dash cannot hit the same victim twice
    if (action.hitIds.includes(unit.id)) return false;
  }

  const footprint = action.footprint;
  switch (footprint.kind) {
    case 'none':
    case 'aura':
      return false;
    case 'unit': {
      if (footprint.targetId !== unit.id) return false;
      if (!isUnitInRange(source.body, unit.body, skill.range)) return false;
      const traj = evaluateTrajectory(
        skill.trajectory,
        source.body,
        unit.body,
        true,
        tuning.constants.directGroundHeight,
        tuning.constants.arcHeight,
        obstacles
      );
      return traj !== 'blocked';
    }
    case 'circle': {
      const effectiveRadius = footprint.radius + footprint.originRadius;
      if (!isInCircleEffect(footprint.center, effectiveRadius, unit.body)) return false;
      return hasGroundLOS(footprint.center, unit.body, obstacles);
    }
    case 'cone': {
      if (!isIn90DegCone(footprint.origin, footprint.heading, footprint.originRadius, footprint.range, unit.body)) {
        return false;
      }
      return hasGroundLOS(footprint.origin, unit.body, obstacles);
    }
    case 'capsule': {
      const hitDist = footprint.radius + unit.body.radius;
      if (!pointCloserThanSegment(footprint.from, footprint.to, unit.body, hitDist, true)) {
        return false;
      }
      return hasRationalGroundLOSFromSegment(footprint.from, footprint.to, unit.body, obstacles);
    }
  }
}

export function unitCenter3(u: UnitState): Vec3 {
  return { x: u.body.x, y: u.body.height, z: u.body.z };
}
