import { floorDivBig, toSafeInt } from './math';
import {
  ActionPhase,
  CombatEvent,
  CombatEventType,
  CombatState,
  ContactKind,
  Footprint,
  PositionClass,
  StatusId,
  TrajectoryResult,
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
  shield_flash: 4,
  buff_pulse: 4,
  hazard_pulse: 4,
  wave_spawn: 5,
});

/**
 * §8.1 Exact BigInt damage calculation.
 * Optional v6 extraMultiplierBps (empower, weaken, fortify, high ground) is ONLY applied when !== 10000,
 * preserving 100% exact v5 BigInt division semantics when omitted or 10000.
 */
export function calculateDamage(
  baseDamage: number,
  isCovered: boolean,
  isBroken: boolean,
  vulnerabilityBps: number,
  constants: TuningConstants,
  extraMultiplierBps = 10000
): number {
  if (baseDamage <= 0) return 0;
  const coverBps = isCovered ? BigInt(constants.coverDamageBps) : 10000n;
  const brokenBps = isBroken ? BigInt(constants.brokenDamageBps) : 10000n;
  const vulnBps = BigInt(vulnerabilityBps);
  if (extraMultiplierBps === 10000) {
    const denom = 10000n * 10000n * 10000n;
    const num = BigInt(baseDamage) * coverBps * brokenBps * vulnBps;
    const res = floorDivBig(num, denom);
    return res < 1n ? 1 : toSafeInt(res);
  }
  const denom = 10000n * 10000n * 10000n * 10000n;
  const num = BigInt(baseDamage) * coverBps * brokenBps * vulnBps * BigInt(extraMultiplierBps);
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
        degrees: fp.degrees,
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
        ...(fp.heading ? { heading: { x: fp.heading.x, z: fp.heading.z } } : {}),
        ...(fp.shieldRadius !== undefined ? { shieldRadius: fp.shieldRadius } : {}),
        ...(fp.pulseRange !== undefined ? { pulseRange: fp.pulseRange } : {}),
        ...(fp.degrees !== undefined ? { degrees: fp.degrees } : {}),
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
        actionId: ev.actionId,
        pulseIndex: ev.pulseIndex,
        projectileId: ev.projectileId,
        zoneId: ev.zoneId,
        contact: ev.contact,
        contactId: ev.contactId,
        coveredBy: [...ev.coveredBy],
        arcOverWalls: [...ev.arcOverWalls],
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

export function unitCenter3(u: UnitState): Vec3 {
  return { x: u.body.x, y: u.body.height, z: u.body.z };
}
