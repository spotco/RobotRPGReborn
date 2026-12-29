import { calculateDamage, cloneFootprint } from './effects';
import {
  ArenaDims,
  classifyPosition,
  hasRationalGroundLOSFromSegment,
  isUnitInRange,
  pointCloserThanSegment,
} from './geometry';
import { asciiCompare, ceilDiv, ceilSqrt, distSqBig, normalize, roundDiv } from './math';
import { computeDashStep, getSolidBodiesForActor, stepTowardPoint } from './navigation';
import {
  collectBurstRecipients,
  collectZoneSweepRecipients,
  computeArcFlightParams,
  computeDirectFlightParams,
  resolveLineBeamCorridor,
  sampleProjectilePosition,
  solveProjectileChord,
  sortZoneHitIds,
} from './projectiles';
import {
  getIncomingBreakBps,
  getIncomingDamageBps,
  getOutgoingDamageBps,
  getVulnerabilityBpsAt,
  isAttackBlockedByAegis,
  isStatusActiveAt,
  isUnitBrokenAt,
} from './targeting';
import {
  DEFAULT_MAX_STEP_HEIGHT_MM,
  getGroundElevationAt,
  getHighGroundBonus,
  getMaxMeleeElevationDiffMm,
  TerrainGeometryContext,
} from './terrain';
import { computeActionTimeline } from './timeline';
import {
  ActionState,
  ActiveZoneState,
  CombatState,
  ContactKind,
  DeliveryConfig,
  DeliveryForecast,
  Footprint,
  Heading,
  ObstacleState,
  PlatformConfig,
  PositionClass,
  PreviewImpact,
  PreviewImpactWindow,
  PreviewInterrupt,
  PreviewResult,
  PreviewTerrainObstacle,
  ProjectileState,
  RampConfig,
  SkillConfig,
  StatusId,
  StatusState,
  TuningConfig,
  UnitState,
  Vec2,
  Vec3,
} from './types';

function toPlainRecord<T>(map: Map<string, T>): Record<string, T> {
  const out: Record<string, T> = Object.create(null);
  for (const [k, v] of map.entries()) out[k] = v;
  return Object.assign({}, out);
}

function cloneUnitForForecast(u: UnitState): UnitState {
  return {
    ...u,
    body: { ...u.body },
    heading: { ...u.heading },
    resources: { ...u.resources },
    velocity: { ...u.velocity },
    readyTicks: { ...u.readyTicks },
    actions: {
      foreground: u.actions.foreground
        ? {
            ...u.actions.foreground,
            targetPos: u.actions.foreground.targetPos ? { ...u.actions.foreground.targetPos } : null,
            lockedHeading: u.actions.foreground.lockedHeading ? { ...u.actions.foreground.lockedHeading } : null,
            footprint: cloneFootprint(u.actions.foreground.footprint),
            hitIds: [...u.actions.foreground.hitIds],
          }
        : null,
      aura: u.actions.aura
        ? {
            ...u.actions.aura,
            targetPos: u.actions.aura.targetPos ? { ...u.actions.aura.targetPos } : null,
            lockedHeading: u.actions.aura.lockedHeading ? { ...u.actions.aura.lockedHeading } : null,
            footprint: cloneFootprint(u.actions.aura.footprint),
            hitIds: [...u.actions.aura.hitIds],
          }
        : null,
    },
    statuses: u.statuses.map((s) => ({ ...s })),
    threat: {},
    queue: [],
  };
}

function cloneProjectile(p: ProjectileState): ProjectileState {
  return {
    ...p,
    start: { ...p.start },
    aim: { ...p.aim },
    prevPos: { ...p.prevPos },
    pos: { ...p.pos },
    coveredBy: [...p.coveredBy],
    arcOverWalls: [...p.arcOverWalls],
  };
}

function cloneZone(z: ActiveZoneState): ActiveZoneState {
  return {
    ...z,
    footprint: cloneFootprint(z.footprint) as Extract<Footprint, { kind: 'cone' | 'circle' | 'capsule' }>,
    hitIds: [...z.hitIds],
  };
}

function expireStatusesAt(u: UnitState, tick: number): void {
  if (!u.alive) return;
  if (u.shieldHp !== undefined && u.shieldHp > 0 && (u.shieldUntilTick ?? 0) <= tick) {
    u.shieldHp = 0;
    u.shieldUntilTick = 0;
  }
  if (u.statuses.length === 0) return;
  const rem: StatusState[] = [];
  for (const st of u.statuses) {
    if (st.untilTick <= tick) {
      if (st.id === 'broken') u.resources.break = 0;
    } else {
      rem.push(st);
    }
  }
  u.statuses = rem;
}

function deliveryPhaseRank(type: DeliveryConfig['type']): number {
  if (type === 'dash') return 0;
  if (type === 'direct' || type === 'arc') return 1;
  return 2;
}

export function sortDeliveryForecasts(
  rows: DeliveryForecast[],
  units: ReadonlyArray<UnitState>
): DeliveryForecast[] {
  const unitOrder = new Map<string, number>();
  units.forEach((u, idx) => unitOrder.set(u.id, idx));

  return [...rows].sort((a, b) => {
    if (a.impactTick !== b.impactTick) return a.impactTick - b.impactTick;
    const pa = deliveryPhaseRank(a.type);
    const pb = deliveryPhaseRank(b.type);
    if (pa !== pb) return pa - pb;

    const aId = a.projectileId ?? a.zoneId;
    const bId = b.projectileId ?? b.zoneId;
    if (aId !== null && bId === null) return -1;
    if (aId === null && bId !== null) return 1;
    if (aId !== null && bId !== null && aId !== bId) return aId - bId;

    const uA = unitOrder.get(a.actorId) ?? Number.MAX_SAFE_INTEGER;
    const uB = unitOrder.get(b.actorId) ?? Number.MAX_SAFE_INTEGER;
    if (uA !== uB) return uA - uB;

    if (a.actionId !== b.actionId) {
      if (a.actionId === null) return -1;
      if (b.actionId === null) return 1;
      return a.actionId - b.actionId;
    }

    if (a.pulseIndex !== b.pulseIndex) {
      if (a.pulseIndex === null) return -1;
      if (b.pulseIndex === null) return 1;
      return a.pulseIndex - b.pulseIndex;
    }

    return 0;
  });
}

interface SimProjectile {
  proj: ProjectileState;
  isLive: boolean;
  path3: Vec3[];
}

interface SimZone {
  zone: ActiveZoneState;
  isLive: boolean;
  deliveryType: 'swing' | 'lunge' | 'wave';
  path3: Vec3[];
  firstCheckTick: number;
  affectedSet: Set<string>;
  obstacleSet: Set<string>;
  positionClasses: Map<string, PositionClass>;
  damage: Map<string, number>;
  brk: Map<string, number>;
  healing: Map<string, number>;
  vulnerableUntil: Map<string, number>;
}

export interface CommitmentSimulationOutput {
  deliveries: DeliveryForecast[];
  lungePath: Vec2[];
  stopPos: Vec2 | null;
  recoverEndTick: number | null;
  predictedDamage: Record<string, number>;
  predictedBreak: Record<string, number>;
  predictedHealing: Record<string, number>;
  predictedShield: Record<string, number>;
  predictedStatuses: Record<string, Array<{ id: StatusId; untilTick: number; magnitudeBps: number }>>;
  predictedPull: Record<string, { from: Vec2; to: Vec2; distanceMm: number }>;
  predictedHazard: PreviewResult['predictedHazard'] | null;
  predictedObstacleDamage: Record<string, number>;
  positionClasses: Record<string, PositionClass>;
  affectedIds: string[];
  impacts: PreviewImpact[];
  obstacleImpacts: PreviewTerrainObstacle[];
  interrupts: Record<string, PreviewInterrupt>;
  firstReleaseTrajectory: 'clear' | 'covered' | 'blocked' | 'none';
  firstReleaseBlockedBy: string | null;
  firstReleaseCoveredBy: string[];
  firstReleaseArcOverWalls: string[];
}

export interface ProposedCommitment {
  kind: 'proposed';
  actorId: string;
  skillId: string;
  targetUnitId: string | null;
  targetPos: Vec2 | null;
  lockedHeading: Heading | null;
  boardDeliveries?: ReadonlyArray<DeliveryForecast>;
}

export interface LiveCommitment {
  kind: 'live';
  actorId: string;
  action: ActionState | null;
  projectiles: ProjectileState[];
  zones: ActiveZoneState[];
}

function getPayloadInfo(
  actorUnitKey: string,
  source: 'auto' | 'autoHeal' | 'skill',
  skillId: string | null,
  tuning: Readonly<TuningConfig>,
  actorAegisCharges = 0
): {
  deliveryType: DeliveryConfig['type'];
  baseDamage: number;
  baseBreak: number;
  flankDamage: number;
  flankBreak: number;
  rearDamage: number;
  rearBreak: number;
  healAmount: number;
  vulnDuration: number;
  vulnBps: number;
  obstacleDamage: number;
  isPositional: boolean;
  isInterrupt: boolean;
  isHeal: boolean;
  isVulnerability: boolean;
  isSupportOnly?: boolean;
  skillKind?: SkillConfig['kind'];
  pierceCover?: boolean;
  pierceUnits?: boolean;
  shieldAmount?: number;
  statusId?: StatusId;
  statusDurationTicks?: number;
  statusMagnitudeBps?: number;
  pullMm?: number;
  skill?: SkillConfig;
} {
  const uCfg = tuning.units[actorUnitKey];
  if (source === 'autoHeal' && uCfg.autoHeal) {
    return {
      deliveryType: 'direct',
      baseDamage: 0,
      baseBreak: 0,
      flankDamage: 0,
      flankBreak: 0,
      rearDamage: 0,
      rearBreak: 0,
      healAmount: uCfg.autoHeal.heal,
      vulnDuration: 0,
      vulnBps: 10000,
      obstacleDamage: 0,
      isPositional: false,
      isInterrupt: false,
      isHeal: true,
      isVulnerability: false,
    };
  }
  if (source === 'auto') {
    const d = uCfg.auto.delivery;
    return {
      deliveryType: d.type,
      baseDamage: uCfg.auto.damage,
      baseBreak: uCfg.auto.break,
      flankDamage: uCfg.auto.damage,
      flankBreak: uCfg.auto.break,
      rearDamage: uCfg.auto.damage,
      rearBreak: uCfg.auto.break,
      healAmount: 0,
      vulnDuration: 0,
      vulnBps: 10000,
      obstacleDamage: d.obstacleDamage,
      isPositional: false,
      isInterrupt: false,
      isHeal: false,
      isVulnerability: false,
    };
  }
  const sCfg = tuning.skills[skillId!];
  const d = sCfg.delivery;
  const obsDmg =
    sCfg.kind === 'line'
      ? (sCfg.obstacleDamage ?? (d.type === 'wave' || d.type === 'direct' ? d.obstacleDamage : 0))
      : d.type === 'arc'
        ? (sCfg.obstacleDamage ?? 0)
        : d.type === 'direct' || d.type === 'swing' || d.type === 'lunge' || d.type === 'wave'
          ? d.obstacleDamage
          : 0;
  const chargeDmg = sCfg.kind === 'interrupt' ? (sCfg.chargeBonusDamage ?? 0) * actorAegisCharges : 0;
  const chargeBrk = sCfg.kind === 'interrupt' ? (sCfg.chargeBonusBreak ?? 0) * actorAegisCharges : 0;
    const isSupportTeam =
      sCfg.kind === 'heal' ||
      sCfg.kind === 'areaHeal' ||
      sCfg.kind === 'shield' ||
      sCfg.kind === 'buff' ||
      sCfg.kind === 'cleanse';
    return {
      deliveryType: d.type,
      baseDamage: (sCfg.damage ?? 0) + chargeDmg,
      baseBreak: (sCfg.break ?? 0) + chargeBrk,
      flankDamage: (sCfg.flankDamage ?? sCfg.damage ?? 0) + chargeDmg,
      flankBreak: (sCfg.flankBreak ?? sCfg.break ?? 0) + chargeBrk,
      rearDamage: (sCfg.rearDamage ?? sCfg.damage ?? 0) + chargeDmg,
      rearBreak: (sCfg.rearBreak ?? sCfg.break ?? 0) + chargeBrk,
      healAmount: sCfg.heal ?? 0,
      vulnDuration: sCfg.durationTicks ?? 0,
      vulnBps: sCfg.magnitudeBps ?? 10000,
      obstacleDamage: obsDmg,
      isPositional: sCfg.kind === 'positionalMelee',
      isInterrupt: sCfg.kind === 'interrupt',
      isHeal: sCfg.kind === 'heal' || sCfg.kind === 'areaHeal',
      isVulnerability: sCfg.kind === 'vulnerability' || (sCfg.kind === 'debuff' && sCfg.statusId === 'vulnerable'),
      isSupportOnly: isSupportTeam && (sCfg.damage ?? 0) === 0,
      skillKind: sCfg.kind,
      pierceCover: Boolean(sCfg.pierceCover),
      pierceUnits: sCfg.pierceUnits !== false,
      shieldAmount: sCfg.shieldAmount,
      statusId: sCfg.statusId,
      statusDurationTicks: sCfg.statusDurationTicks ?? sCfg.durationTicks,
      statusMagnitudeBps: sCfg.statusMagnitudeBps ?? sCfg.magnitudeBps,
      pullMm: sCfg.pullMm,
      skill: sCfg,
    };
}

/**
 * §9.1 Unified exact micro-simulator for both proposed casts (preview) and live commitments (Observation.deliveries).
 */
export function simulateCommitmentForecast(
  baseState: CombatState,
  tuning: Readonly<TuningConfig>,
  arena: ArenaDims,
  scenarioObstacleOrder: ReadonlyArray<string>,
  subject: ProposedCommitment | LiveCommitment,
  terrain?: { platforms?: ReadonlyArray<PlatformConfig>; ramps?: ReadonlyArray<RampConfig> }
): CommitmentSimulationOutput {
  const T = baseState.tick;
  const units = baseState.units.map(cloneUnitForForecast);
  const obstacles = baseState.obstacles.map((o) => ({ ...o }));
  const unitById = new Map<string, UnitState>();
  const origUnitById = new Map<string, UnitState>();
  for (let i = 0; i < units.length; i++) {
    unitById.set(units[i].id, units[i]);
    origUnitById.set(baseState.units[i].id, baseState.units[i]);
  }

  const obsHpBefore = new Map<string, number>();
  const obsDestroyedTick = new Map<string, number>();
  for (const o of obstacles) {
    if (!o.destroyed && o.maxHp > 0) obsHpBefore.set(o.id, o.hp);
  }

  const actor = unitById.get(subject.actorId);
  let fg: ActionState | null = null;
  let fgSkill: SkillConfig | null = null;
  let isProposed = false;
  let outputActionId: number | null = null;
  let recoverEndTick: number | null = null;

  const simProjectiles: SimProjectile[] = [];
  const simZones: SimZone[] = [];
  let nextSyntheticProjId = 1_000_000;
  let nextSyntheticZoneId = 1_000_000;

  const lungePath: Vec2[] = [];
  let stopPos: Vec2 | null = null;

  if (subject.kind === 'proposed') {
    isProposed = true;
    outputActionId = null;
    fgSkill = tuning.skills[subject.skillId];
    if (actor && fgSkill && fgSkill.delivery.type !== 'aegis') {
      const startPhase: 'cast' | 'channel' = fgSkill.castTicks > 0 ? 'cast' : 'channel';
      const totalTicks = startPhase === 'cast' ? fgSkill.castTicks : fgSkill.channelTicks!;
      let effLockedHeading = subject.lockedHeading ? { ...subject.lockedHeading } : null;
      if (!effLockedHeading && fgSkill.delivery.type === 'dash' && subject.targetPos) {
        effLockedHeading = normalize(
          { x: subject.targetPos.x - actor.body.x, z: subject.targetPos.z - actor.body.z },
          actor.heading
        );
      }
      if (effLockedHeading) {
        actor.heading = { ...effLockedHeading };
      } else if (subject.targetUnitId && subject.targetUnitId !== actor.id) {
        const tgt = unitById.get(subject.targetUnitId);
        if (tgt) {
          actor.heading = normalize(
            { x: tgt.body.x - actor.body.x, z: tgt.body.z - actor.body.z },
            actor.heading
          );
        }
      } else if (subject.targetPos && (subject.targetPos.x !== actor.body.x || subject.targetPos.z !== actor.body.z)) {
        actor.heading = normalize(
          { x: subject.targetPos.x - actor.body.x, z: subject.targetPos.z - actor.body.z },
          actor.heading
        );
      }

      fg = {
        instanceId: 0,
        skillId: subject.skillId,
        displayName: fgSkill.displayName,
        phase: startPhase,
        startedTick: T,
        phaseStartedTick: T,
        elapsedTicks: 0,
        totalTicks,
        remainingTicks: totalTicks,
        targetId: subject.targetUnitId,
        targetPos: subject.targetPos ? { ...subject.targetPos } : null,
        lockedHeading: effLockedHeading,
        footprint: { kind: 'none' },
        nextPulseTick: startPhase === 'channel' && fgSkill.pulseTicks.length > 0 ? fgSkill.pulseTicks[0] : null,
        pulsesCompleted: 0,
        hitIds: [],
        dashStopped: false,
        castPushbackHits: 0,
        castPushbackTotal: 0,
      };
      recoverEndTick =
        fgSkill.channelTicks === null
          ? null
          : T + fgSkill.castTicks + fgSkill.channelTicks + fgSkill.recoverTicks;

      if (fgSkill.delivery.type === 'lunge') {
        lungePath.push({ x: actor.body.x, z: actor.body.z });
      }
    }
  } else {
    if (subject.action) {
      fg = {
        ...subject.action,
        targetPos: subject.action.targetPos ? { ...subject.action.targetPos } : null,
        lockedHeading: subject.action.lockedHeading ? { ...subject.action.lockedHeading } : null,
        footprint: cloneFootprint(subject.action.footprint),
        hitIds: [...subject.action.hitIds],
      };
      fgSkill = tuning.skills[fg.skillId] ?? null;
      outputActionId = fg.instanceId;
      if (actor && fgSkill && fgSkill.delivery.type === 'lunge') {
        lungePath.push({ x: actor.body.x, z: actor.body.z });
      }
    }
    for (const p of subject.projectiles) {
      simProjectiles.push({
        proj: cloneProjectile(p),
        isLive: true,
        path3: [{ ...p.pos }],
      });
    }
    for (const z of subject.zones) {
      // §9.1 Omit a zone once its final check has run, even while its last visual interval remains
      if (z.endTick - 1 <= T) continue;
      const zActor = unitById.get(z.actorId);
      const pInfo = zActor ? getPayloadInfo(zActor.unit, z.source, z.skillId, tuning) : null;
      const dType =
        pInfo && (pInfo.deliveryType === 'swing' || pInfo.deliveryType === 'lunge' || pInfo.deliveryType === 'wave')
          ? pInfo.deliveryType
          : 'swing';
      const orig =
    z.footprint.kind === 'cone'
      ? z.footprint.origin
      : z.footprint.kind === 'capsule'
        ? z.footprint.from
        : z.footprint.center;
      simZones.push({
        zone: cloneZone(z),
        isLive: true,
        deliveryType: dType,
        path3: [{ x: orig.x, y: 0, z: orig.z }],
        firstCheckTick: Math.max(T + 1, z.activeTick),
        affectedSet: new Set<string>(),
        obstacleSet: new Set<string>(),
        positionClasses: new Map<string, PositionClass>(),
        damage: new Map<string, number>(),
        brk: new Map<string, number>(),
        healing: new Map<string, number>(),
        vulnerableUntil: new Map<string, number>(),
      });
    }
  }

  const deliveries: DeliveryForecast[] = [];
  const totalDmg = new Map<string, number>();
  const totalBrk = new Map<string, number>();
  const totalHeal = new Map<string, number>();
  const totalShield = new Map<string, number>();
  const predictedStatusesMap = new Map<string, Array<{ id: StatusId; untilTick: number; magnitudeBps: number }>>();
  const predictedPullMap = new Map<string, { from: Vec2; to: Vec2; distanceMm: number }>();
  let predictedHazard: PreviewResult['predictedHazard'] | null = null;
  const totalObsDmg = new Map<string, number>();
  const allAffectedSet = new Set<string>();
  const allPosClasses = new Map<string, PositionClass>();
  const effectTicksMap = new Map<string, number[]>();
  const breakTickMap = new Map<string, number | null>();
  const lethalTickMap = new Map<string, number | null>();
  const interruptsMap = new Map<string, PreviewInterrupt>();

  const terrainCtx: TerrainGeometryContext | undefined =
    tuning.schemaVersion === 6 && terrain && ((terrain.platforms?.length ?? 0) > 0 || (terrain.ramps?.length ?? 0) > 0)
      ? {
          platforms: terrain.platforms ?? [],
          ramps: terrain.ramps ?? [],
          terrainZones: [],
          maxStepHeightMm: tuning.constants.maxStepHeightMm ?? DEFAULT_MAX_STEP_HEIGHT_MM,
        }
      : undefined;

  const recordStatusPrediction = (uid: string, id: StatusId, untilTick: number, magnitudeBps: number): void => {
    if (tuning.schemaVersion !== 6) return;
    let arr = predictedStatusesMap.get(uid);
    if (!arr) {
      arr = [];
      predictedStatusesMap.set(uid, arr);
    }
    const ex = arr.find((s) => s.id === id);
    if (ex) {
      ex.untilTick = Math.max(ex.untilTick, untilTick);
      ex.magnitudeBps = magnitudeBps;
    } else {
      arr.push({ id, untilTick, magnitudeBps });
    }
  };

  const simulatePullPrediction = (caster: UnitState, victim: UnitState, impactCenter: Vec2, rawPullMm: number): void => {
    if (tuning.schemaVersion !== 6 || !victim.alive || rawPullMm <= 0) return;
    const onBodyThresh = BigInt(victim.body.radius + 150);
    const pullCenter =
      distSqBig(victim.body, impactCenter) <= onBodyThresh * onBodyThresh
        ? { x: caster.body.x, z: caster.body.z }
        : impactCenter;
    const dx = pullCenter.x - victim.body.x;
    const dz = pullCenter.z - victim.body.z;
    if (dx === 0 && dz === 0) return;
    const effPull = Math.max(0, Math.floor((rawPullMm * tuning.constants.baseWeight) / victim.weight));
    if (effPull <= 0) return;
    const dir = normalize({ x: dx, z: dz }, { x: 10000, z: 0 });
    const distToCenter = ceilSqrt(distSqBig(victim.body, pullCenter));
    const maxPull = Math.min(effPull, Math.max(0, distToCenter - victim.body.radius));
    if (maxPull <= 0) return;
    const startPos: Vec2 = { x: victim.body.x, z: victim.body.z };
    const dest: Vec2 = {
      x: startPos.x + roundDiv(dir.x * maxPull, 10000),
      z: startPos.z + roundDiv(dir.z * maxPull, 10000),
    };
    const solid = getSolidBodiesForActor(victim, units);
    const stopP = stepTowardPoint(startPos, dest, maxPull, victim.body.radius, arena, obstacles, solid, terrainCtx);
    const moved = ceilSqrt(distSqBig(startPos, stopP));
    if (moved > 0) {
      victim.body.x = stopP.x;
      victim.body.z = stopP.z;
      predictedPullMap.set(victim.id, { from: startPos, to: stopP, distanceMm: moved });
    }
  };

  let firstReleaseCaptured = false;
  let firstReleaseTrajectory: 'clear' | 'covered' | 'blocked' | 'none' = 'none';
  let firstReleaseBlockedBy: string | null = null;
  let firstReleaseCoveredBy: string[] = [];
  let firstReleaseArcOverWalls: string[] = [];

  const recordEffectTick = (uid: string, tick: number): void => {
    let arr = effectTicksMap.get(uid);
    if (!arr) {
      arr = [];
      effectTicksMap.set(uid, arr);
    }
    arr.push(tick);
  };

  const computeSimHeal = (healerId: string, configuredHeal: number, tick: number): number => {
    let effHeal = configuredHeal;
    if (tuning.schemaVersion === 6 && effHeal > 0) {
      const healer = unitById.get(healerId);
      const outBps = healer ? getOutgoingDamageBps(healer, tick) : 10000;
      if (outBps !== 10000) {
        effHeal = Math.max(1, roundDiv(effHeal * outBps, 10000));
      }
    }
    return effHeal;
  };

  const applySimDamage = (
    attackerId: string,
    victim: UnitState,
    baseDamage: number,
    baseBreak: number,
    isCovered: boolean,
    posClass: PositionClass | null,
    tick: number,
    rowDmg: Map<string, number>,
    rowBrk: Map<string, number>,
    attackOriginXZ?: Vec2,
    forceAegisBlocked = false
  ): { killed: boolean; broke: boolean } => {
    if (!victim.alive) return { killed: false, broke: false };
    let effBaseDmg = baseDamage;
    let effBaseBrk = baseBreak;
    if (forceAegisBlocked || attackOriginXZ) {
      const auraSkill =
        victim.actions.aura && victim.actions.aura.phase === 'channel'
          ? tuning.skills[victim.actions.aura.skillId]
          : undefined;
      const aegisBlocked =
        auraSkill &&
        auraSkill.kind === 'aegis' &&
        (forceAegisBlocked || (attackOriginXZ !== undefined && isAttackBlockedByAegis(victim, attackOriginXZ, tuning).blocked));
      if (aegisBlocked && auraSkill) {
        effBaseDmg =
          effBaseDmg > 0
            ? Math.max(1, Math.floor((effBaseDmg * (auraSkill.frontDamageBps ?? 5000)) / 10000))
            : 0;
        effBaseBrk = Math.floor((effBaseBrk * (auraSkill.frontBreakBps ?? 5000)) / 10000);
      }
    }
    const brokenBefore = isUnitBrokenAt(victim, tick);
    const vulnBps = getVulnerabilityBpsAt(victim, tick);
    let extraMultBps = 10000;
    if (tuning.schemaVersion === 6) {
      const att = unitById.get(attackerId);
      const outBps = att ? getOutgoingDamageBps(att, tick) : 10000;
      const inBps = getIncomingDamageBps(victim, tick);
      const hgBps = att
        ? getHighGroundBonus(att.elevationMm ?? 0, victim.elevationMm ?? 0, tuning.constants).damageBps
        : 10000;
      if (outBps !== 10000 || inBps !== 10000 || hgBps !== 10000) {
        extraMultBps = Math.max(1000, Number((BigInt(outBps) * BigInt(inBps) * BigInt(hgBps)) / (10000n * 10000n)));
      }
      const markBps = getIncomingBreakBps(victim, tick);
      if (markBps !== 10000 && effBaseBrk > 0) {
        effBaseBrk = Math.max(1, roundDiv(effBaseBrk * markBps, 10000));
      }
    }
    const raw = calculateDamage(effBaseDmg, isCovered, brokenBefore, vulnBps, tuning.constants, extraMultBps);
    let hpRaw = raw;
    if (tuning.schemaVersion === 6 && (victim.shieldHp ?? 0) > 0) {
      const absorbed = Math.min(victim.shieldHp!, hpRaw);
      victim.shieldHp! -= absorbed;
      hpRaw -= absorbed;
    }
    const dmg = Math.min(victim.resources.hp, hpRaw);
    const brk = brokenBefore ? 0 : Math.min(victim.resources.maxBreak - victim.resources.break, effBaseBrk);
    victim.resources.hp -= dmg;
    victim.resources.break += brk;
    if (brk > 0) {
      victim.lastBreakDamageTick = tick;
    }

    allAffectedSet.add(victim.id);
    recordEffectTick(victim.id, tick);
    totalDmg.set(victim.id, (totalDmg.get(victim.id) ?? 0) + dmg);
    totalBrk.set(victim.id, (totalBrk.get(victim.id) ?? 0) + brk);
    rowDmg.set(victim.id, (rowDmg.get(victim.id) ?? 0) + dmg);
    rowBrk.set(victim.id, (rowBrk.get(victim.id) ?? 0) + brk);
    if (posClass !== null) {
      allPosClasses.set(victim.id, posClass);
    }

    if (victim.resources.hp <= 0) {
      victim.alive = false;
      victim.resources.hp = 0;
      victim.statuses = [];
      if (!lethalTickMap.has(victim.id)) lethalTickMap.set(victim.id, tick);
      return { killed: true, broke: false };
    }
    if (!brokenBefore && victim.resources.break >= victim.resources.maxBreak) {
      victim.resources.break = victim.resources.maxBreak;
      victim.statuses.push({
        id: 'broken',
        sourceId: attackerId,
        startTick: tick,
        untilTick: tick + tuning.constants.brokenDurationTicks,
        magnitudeBps: tuning.constants.brokenDamageBps,
      });
      if (!breakTickMap.has(victim.id)) breakTickMap.set(victim.id, tick);
      return { killed: false, broke: true };
    }
    return { killed: false, broke: false };
  };

  const applySimObstacleDamage = (obs: ObstacleState, dmg: number, tick: number): void => {
    if (dmg <= 0 || obs.destroyed || obs.maxHp <= 0) return;
    const applied = Math.min(obs.hp, dmg);
    obs.hp = Math.max(0, obs.hp - dmg);
    totalObsDmg.set(obs.id, (totalObsDmg.get(obs.id) ?? 0) + applied);
    if (obs.hp <= 0) {
      obs.destroyed = true;
      obs.hp = 0;
      if (!obsDestroyedTick.has(obs.id)) obsDestroyedTick.set(obs.id, tick);
    }
  };

  const computeInterruptVerdict = (
    victimId: string,
    hitTick: number,
    killed: boolean,
    broke: boolean
  ): PreviewInterrupt => {
    const origVictim = origUnitById.get(victimId);
    const vFg = origVictim?.actions.foreground ?? null;
    if (!vFg || (vFg.phase !== 'cast' && vFg.phase !== 'channel')) {
      return {
        actionId: null,
        skillId: null,
        hitTick,
        channelEndTick: null,
        nextEnemyImpactTick: null,
        preventedTicks: [],
        verdict: 'none',
      };
    }
    const vSkill = tuning.skills[vFg.skillId];
    const vRows =
      subject.kind === 'proposed' && subject.boardDeliveries
        ? subject.boardDeliveries.filter((d) => d.actionId === vFg.instanceId)
        : [];
    const tl = computeActionTimeline(vFg, T, tuning, vRows.length > 0 ? vRows : undefined);
    const channelEndTick = tl.channelEndTick;
    const nextEnemyImpactTick = tl.nextImpactTick;

    let preventedTicks: number[] = [];
    if (vSkill.delivery.type === 'dash') {
      // Dash steps at b > hitTick are prevented (step at hitTick already executed in phase 3/4 before phase 6 zone)
      if (vRows.length > 0) {
        preventedTicks = vRows
          .filter((r) => r.impactTick > hitTick)
          .map((r) => r.impactTick)
          .sort((a, b) => a - b);
      } else {
        preventedTicks = tl.remainingImpactTicks.filter((t) => t > hitTick);
      }
    } else {
      // §9.1 Prevented release requires L > I and the same interruptible action
      const vCastEnd = vFg.startedTick + vSkill.castTicks + (vFg.castPushbackTotal ?? 0);
      const preventedLaunches = new Set<number>(
        vSkill.pulseTicks
          .map((p) => vCastEnd + p)
          .slice(vFg.pulsesCompleted)
          .filter((L) => L > hitTick)
      );
      if (preventedLaunches.size > 0) {
        if (vRows.length > 0) {
          preventedTicks = vRows
            .filter(
              (r) =>
                r.projectileId === null &&
                r.zoneId === null &&
                preventedLaunches.has(r.launchTick)
            )
            .map((r) => r.impactTick)
            .sort((a, b) => a - b);
        } else {
          preventedTicks = Array.from(preventedLaunches)
            .map((L) => {
              const del = vSkill.delivery;
              return del.type === 'swing' || del.type === 'lunge' || del.type === 'wave'
                ? L + del.travelTicks
                : L + 1;
            })
            .sort((a, b) => a - b);
        }
      }
    }

    let verdict: PreviewInterrupt['verdict'];
    if (preventedTicks.length === 0) {
      verdict = 'tooLate';
    } else if (killed) {
      verdict = 'kill';
    } else if (broke) {
      verdict = 'break';
    } else {
      verdict = 'interrupt';
    }

    return {
      actionId: vFg.instanceId,
      skillId: vFg.skillId,
      hitTick,
      channelEndTick,
      nextEnemyImpactTick,
      preventedTicks,
      verdict,
    };
  };

  const hasRemainingWork = (): boolean => {
    if (simProjectiles.length > 0 || simZones.length > 0) return true;
    if (fg && fgSkill && (fg.phase === 'cast' || fg.phase === 'channel')) {
      if (fgSkill.delivery.type === 'dash') return true;
      const hasFuturePulse =
        fg.phase === 'cast'
          ? fgSkill.pulseTicks.length > 0
          : fgSkill.pulseTicks.some((p) => p > fg!.elapsedTicks);
      if (hasFuturePulse) return true;
    }
    return false;
  };

  const finalizeZoneForecast = (sz: SimZone): void => {
    const affectedIds = units
      .filter((u) => sz.affectedSet.has(u.id))
      .map((u) => u.id);
    const obstacleIds = Array.from(sz.obstacleSet).sort(asciiCompare);
    const orig =
      sz.zone.footprint.kind === 'cone'
        ? sz.zone.footprint.origin
        : sz.zone.footprint.kind === 'capsule'
          ? sz.zone.footprint.from
          : sz.zone.footprint.center;
    deliveries.push({
      actorId: sz.zone.actorId,
      team: sz.zone.team,
      source: sz.zone.source,
      skillId: sz.zone.skillId,
      actionId: isProposed ? null : sz.zone.actionId,
      pulseIndex: sz.zone.pulseIndex,
      targetId: sz.zone.targetId,
      launchTick: sz.zone.launchTick,
      type: sz.deliveryType,
      projectileId: null,
      zoneId: sz.isLive ? sz.zone.id : null,
      path3: sz.path3.map((p) => ({ ...p })),
      impactTick: sz.firstCheckTick,
      lastCheckTick: sz.zone.endTick - 1,
      impactPos: { x: orig.x, y: 0, z: orig.z },
      contact: null,
      contactId: null,
      footprint: cloneFootprint(sz.zone.footprint),
      coveredBy: [],
      arcOverWalls: [],
      affectedIds,
      obstacleIds,
      positionClasses: toPlainRecord(sz.positionClasses),
      damage: toPlainRecord(sz.damage),
      break: toPlainRecord(sz.brk),
      healing: toPlainRecord(sz.healing),
      vulnerableUntil: toPlainRecord(sz.vulnerableUntil),
    });
  };

  // Dynamic finite horizon derived purely from exact integer flight parameters (zero floating point, §9.1)
  const wBig = BigInt(arena.width);
  const dBig = BigInt(arena.depth);
  const arenaDiag = ceilSqrt(wBig * wBig + dBig * dBig) + 2000;
  let maxSimSteps = 64;
  if (fg && fgSkill) {
    const remCast = fg.phase === 'cast' ? Math.max(0, (fg.totalTicks ?? 0) - fg.elapsedTicks) : 0;
    const remChan =
      fg.phase === 'cast'
        ? (fgSkill.channelTicks ?? 0)
        : fg.phase === 'channel'
          ? Math.max(0, (fg.totalTicks ?? 0) - fg.elapsedTicks)
          : 0;
    let delSpan = 16;
    const dCfg = fgSkill.delivery;
    if (dCfg.type === 'direct') {
      const maxFlightDist = Math.max(arenaDiag, fgSkill.range + 4000);
      delSpan = ceilDiv(maxFlightDist, Math.max(1, dCfg.speedMmPerTick)) + 8;
    } else if (dCfg.type === 'arc') {
      const qUnit = Math.max(1, dCfg.speedMmPerTick * 7);
      delSpan = ceilDiv(arenaDiag, qUnit) * 7 + 16;
    } else if (dCfg.type === 'swing' || dCfg.type === 'lunge' || dCfg.type === 'wave') {
      delSpan = dCfg.travelTicks + dCfg.activeTicks + 4;
    }
    maxSimSteps = Math.max(maxSimSteps, remCast + remChan + delSpan);
  }
  for (const sp of simProjectiles) {
    const p = sp.proj;
    const span =
      p.type === 'arc'
        ? Math.max(0, p.remainingTicks) + 4
        : ceilDiv(Math.max(arenaDiag, p.maxDistance + 4000), Math.max(1, p.speedMmPerTick)) + 8;
    maxSimSteps = Math.max(maxSimSteps, span);
  }
  for (const sz of simZones) {
    maxSimSteps = Math.max(maxSimSteps, Math.max(0, sz.zone.endTick - T) + 4);
  }

  for (let stepIdx = 0; stepIdx < maxSimSteps && hasRemainingWork(); stepIdx++) {
    const n = T + stepIdx;
    const b = n + 1;

    // 1. Boundary housekeeping: expire statuses due at b, then apply break decay
    const decayRateBps = tuning.constants.breakDecayRateBps;
    const decayDelay = tuning.constants.breakDecayDelayTicks;
    const decayInterval = tuning.constants.breakDecayIntervalTicks;
    for (const u of units) {
      expireStatusesAt(u, b);
      if (decayRateBps > 0 && u.alive && u.resources.break > 0 && !isUnitBrokenAt(u, b)) {
        const elapsed = b - u.lastBreakDamageTick;
        if (elapsed >= decayDelay && (elapsed - decayDelay) % decayInterval === 0) {
          const stepAmt = Math.max(1, roundDiv(u.resources.maxBreak * decayRateBps, 10000));
          u.resources.break = Math.max(0, u.resources.break - stepAmt);
        }
      }
    }

    // 2. Movement for subject action only (dash or lunge)
    let dashStepData: { from: Vec2; to: Vec2; victimIds: string[] } | null = null;
    if (actor && actor.alive && fg && fgSkill) {
      const del = fgSkill.delivery;
      if (fg.phase === 'channel' && del.type === 'dash') {
        const startPos: Vec2 = { x: actor.body.x, z: actor.body.z };
        let endPos: Vec2 = { ...startPos };
        if (!fg.dashStopped && fg.targetPos && (startPos.x !== fg.targetPos.x || startPos.z !== fg.targetPos.z)) {
          const solid = getSolidBodiesForActor(actor, units);
          const stepRes = computeDashStep(
            startPos,
            fg.targetPos,
            fgSkill.dashStep!,
            actor.body.radius,
            arena,
            obstacles,
            solid,
            terrainCtx
          );
          endPos = stepRes.next;
          actor.body.x = endPos.x;
          actor.body.z = endPos.z;
          if (terrainCtx) {
            actor.elevationMm = getGroundElevationAt(endPos, terrainCtx.platforms, terrainCtx.ramps);
          }
          if (stepRes.obstructed) fg.dashStopped = true;
        }
        const hitExtra = fgSkill.hitRadius ?? 0;
        const victimIds: string[] = [];
        for (const v of units) {
          if (!v.alive || v.team === actor.team) continue;
          if (fg.hitIds.includes(v.id)) continue;
          const hitDist = actor.body.radius + v.body.radius + hitExtra;
          if (!pointCloserThanSegment(startPos, endPos, v.body, hitDist, true)) continue;
          if (!hasRationalGroundLOSFromSegment(startPos, endPos, v.body, obstacles)) continue;
          victimIds.push(v.id);
        }
        dashStepData = { from: startPos, to: endPos, victimIds };
      } else if (fg.phase === 'channel' && del.type === 'lunge') {
        const lungeStepsEnd = fgSkill.pulseTicks[0] ?? 4;
        if (fg.elapsedTicks + 1 <= lungeStepsEnd) {
          const startPos: Vec2 = { x: actor.body.x, z: actor.body.z };
          let endPos: Vec2 = { ...startPos };
          if (!fg.dashStopped && fg.targetPos) {
            if (startPos.x === fg.targetPos.x && startPos.z === fg.targetPos.z) {
              fg.dashStopped = true;
            } else {
              const solid = getSolidBodiesForActor(actor, units);
              const stepRes = computeDashStep(
                startPos,
                fg.targetPos,
                del.stepMm,
                actor.body.radius,
                arena,
                obstacles,
                solid,
                terrainCtx
              );
              endPos = stepRes.next;
              actor.body.x = endPos.x;
              actor.body.z = endPos.z;
              if (terrainCtx) {
                actor.elevationMm = getGroundElevationAt(endPos, terrainCtx.platforms, terrainCtx.ramps);
              }
              if (stepRes.obstructed || (endPos.x === fg.targetPos.x && endPos.z === fg.targetPos.z)) {
                fg.dashStopped = true;
              }
            }
          }
          lungePath.push({ ...endPos });
          stopPos = { ...endPos };
        }
      }

      // Lunge lock at b === C (after movement, before phase 4)
      if (fg.phase === 'cast' && del.type === 'lunge' && fg.elapsedTicks + 1 === fg.totalTicks) {
        const tgt = fg.targetId ? unitById.get(fg.targetId) : undefined;
        if (tgt && tgt.alive) {
          fg.targetPos = { x: tgt.body.x, z: tgt.body.z };
          fg.lockedHeading = normalize(
            { x: tgt.body.x - actor.body.x, z: tgt.body.z - actor.body.z },
            actor.heading
          );
          actor.heading = { ...fg.lockedHeading };
        }
      }
    }

    // 3. Actions (dash hits or pulse release)
    if (actor && actor.alive && fg && fgSkill && fg.phase === 'channel') {
      const del = fgSkill.delivery;
      if (del.type === 'dash' && dashStepData) {
        const rowDmg = new Map<string, number>();
        const rowBrk = new Map<string, number>();
        const hitVictims: string[] = [];
        for (const vid of dashStepData.victimIds) {
          const v = unitById.get(vid);
          if (!v || !v.alive || fg.hitIds.includes(v.id)) continue;
          fg.hitIds.push(v.id);
          hitVictims.push(v.id);
          applySimDamage(actor.id, v, fgSkill.damage!, fgSkill.break!, false, null, b, rowDmg, rowBrk);
        }
        const castEnd = fg.startedTick + fgSkill.castTicks + (fg.castPushbackTotal ?? 0);
        deliveries.push({
          actorId: actor.id,
          team: actor.team,
          source: 'skill',
          skillId: fg.skillId,
          actionId: outputActionId,
          pulseIndex: null,
          targetId: fg.targetId,
          launchTick: castEnd,
          type: 'dash',
          projectileId: null,
          zoneId: null,
          path3: [
            { x: dashStepData.from.x, y: 0, z: dashStepData.from.z },
            { x: dashStepData.to.x, y: 0, z: dashStepData.to.z },
          ],
          impactTick: b,
          lastCheckTick: b,
          impactPos: { x: dashStepData.to.x, y: 0, z: dashStepData.to.z },
          contact: null,
          contactId: null,
          footprint: {
            kind: 'capsule',
            from: { ...dashStepData.from },
            to: { ...dashStepData.to },
            radius: actor.body.radius + (fgSkill.hitRadius ?? 0),
          },
          coveredBy: [],
          arcOverWalls: [],
          affectedIds: hitVictims,
          obstacleIds: [],
          positionClasses: {},
          damage: toPlainRecord(rowDmg),
          break: toPlainRecord(rowBrk),
          healing: {},
          vulnerableUntil: {},
        });
      } else {
        const activeTick = fg.elapsedTicks + 1;
        const pulseIdx = fgSkill.pulseTicks.indexOf(activeTick);
        if (pulseIdx !== -1) {
          if (del.type === 'lunge') {
            const heading = fg.lockedHeading ?? actor.heading;
            const fp: Extract<Footprint, { kind: 'cone' }> = {
              kind: 'cone',
              origin: { x: actor.body.x, z: actor.body.z },
              heading: { ...heading },
              range: fgSkill.range,
              originRadius: actor.body.radius,
              degrees: 90,
            };
            const zone: ActiveZoneState = {
              id: nextSyntheticZoneId++,
              actorId: actor.id,
              team: actor.team,
              source: 'skill',
              skillId: fg.skillId,
              actionId: outputActionId,
              pulseIndex: pulseIdx,
              targetId: fg.targetId,
              launchTick: b,
              footprint: fp,
              activeTick: b + del.travelTicks,
              endTick: b + del.travelTicks + del.activeTicks,
              remainingTicks: del.travelTicks + del.activeTicks,
              hitIds: [],
            };
            const zPath =
              lungePath.length > 0
                ? lungePath.map((p) => ({ x: p.x, y: 0, z: p.z }))
                : [{ x: actor.body.x, y: 0, z: actor.body.z }];
            simZones.push({
              zone,
              isLive: false,
              deliveryType: 'lunge',
              path3: zPath,
              firstCheckTick: zone.activeTick,
              affectedSet: new Set<string>(),
              obstacleSet: new Set<string>(),
              positionClasses: new Map<string, PositionClass>(),
              damage: new Map<string, number>(),
              brk: new Map<string, number>(),
              healing: new Map<string, number>(),
              vulnerableUntil: new Map<string, number>(),
            });
            stopPos = { x: actor.body.x, z: actor.body.z };
            if (!firstReleaseCaptured) {
              firstReleaseCaptured = true;
              firstReleaseTrajectory = 'clear';
            }
          } else if (fgSkill.kind === 'line' && (del.type === 'wave' || del.type === 'direct')) {
            const h =
              fg.lockedHeading ??
              (fg.targetPos && (fg.targetPos.x !== actor.body.x || fg.targetPos.z !== actor.body.z)
                ? normalize({ x: fg.targetPos.x - actor.body.x, z: fg.targetPos.z - actor.body.z }, actor.heading)
                : actor.heading);
            const halfW = Math.max(50, Math.floor((fgSkill.lineWidthMm ?? 600) / 2));
            const beam = resolveLineBeamCorridor(
              actor.body,
              h,
              fgSkill.range,
              halfW,
              Boolean(fgSkill.pierceCover),
              obstacles
            );
            const fp: Extract<Footprint, { kind: 'capsule' }> = {
              kind: 'capsule',
              from: { x: actor.body.x, z: actor.body.z },
              to: beam.to,
              radius: halfW,
            };
            const travelTicks =
              del.type === 'wave'
                ? del.travelTicks
                : Math.max(
                    1,
                    Math.min(4, ceilDiv(ceilSqrt(distSqBig(actor.body, beam.to)), Math.max(1, del.speedMmPerTick)))
                  );
            const activeTicks = del.type === 'wave' ? del.activeTicks : 1;
            const zone: ActiveZoneState = {
              id: nextSyntheticZoneId++,
              actorId: actor.id,
              team: actor.team,
              source: 'skill',
              skillId: fg.skillId,
              actionId: outputActionId,
              pulseIndex: pulseIdx,
              targetId: fg.targetId,
              launchTick: b,
              footprint: fp,
              activeTick: b + travelTicks,
              endTick: b + travelTicks + activeTicks,
              remainingTicks: travelTicks + activeTicks,
              hitIds: [],
            };
            simZones.push({
              zone,
              isLive: false,
              deliveryType: 'wave',
              path3: [{ x: actor.body.x, y: 0, z: actor.body.z }],
              firstCheckTick: zone.activeTick,
              affectedSet: new Set<string>(),
              obstacleSet: new Set<string>(),
              positionClasses: new Map<string, PositionClass>(),
              damage: new Map<string, number>(),
              brk: new Map<string, number>(),
              healing: new Map<string, number>(),
              vulnerableUntil: new Map<string, number>(),
            });
            if (!firstReleaseCaptured) {
              firstReleaseCaptured = true;
              firstReleaseTrajectory = fgSkill.pierceCover ? 'clear' : beam.blockedBy ? 'blocked' : 'clear';
              firstReleaseBlockedBy = fgSkill.pierceCover ? null : beam.blockedBy;
            }
          } else if (del.type === 'wave') {
            let fp: Extract<Footprint, { kind: 'cone' | 'circle' | 'capsule' }>;
            if (fgSkill.kind === 'cone') {
              fp = {
                kind: 'cone',
                origin: { x: actor.body.x, z: actor.body.z },
                heading: { ...(fg.lockedHeading ?? actor.heading) },
                range: fgSkill.effectRange!,
                originRadius: actor.body.radius,
                degrees: fgSkill.coneDegrees ?? 90,
              };
            } else if (fgSkill.target === 'point' && fg.targetPos) {
              fp = {
                kind: 'circle',
                center: { x: fg.targetPos.x, z: fg.targetPos.z },
                radius: fgSkill.radius ?? fgSkill.range,
                originRadius: 0,
              };
            } else {
              fp = {
                kind: 'circle',
                center: { x: actor.body.x, z: actor.body.z },
                radius: fgSkill.radius ?? fgSkill.range,
                originRadius: actor.body.radius,
              };
            }
            const zone: ActiveZoneState = {
              id: nextSyntheticZoneId++,
              actorId: actor.id,
              team: actor.team,
              source: 'skill',
              skillId: fg.skillId,
              actionId: outputActionId,
              pulseIndex: pulseIdx,
              targetId: fg.targetId,
              launchTick: b,
              footprint: fp,
              activeTick: b + del.travelTicks,
              endTick: b + del.travelTicks + del.activeTicks,
              remainingTicks: del.travelTicks + del.activeTicks,
              hitIds: [],
            };
            simZones.push({
              zone,
              isLive: false,
              deliveryType: 'wave',
              path3: [{ x: actor.body.x, y: 0, z: actor.body.z }],
              firstCheckTick: zone.activeTick,
              affectedSet: new Set<string>(),
              obstacleSet: new Set<string>(),
              positionClasses: new Map<string, PositionClass>(),
              damage: new Map<string, number>(),
              brk: new Map<string, number>(),
              healing: new Map<string, number>(),
              vulnerableUntil: new Map<string, number>(),
            });
            if (!firstReleaseCaptured) {
              firstReleaseCaptured = true;
              firstReleaseTrajectory = 'clear';
            }
          } else if (del.type === 'direct') {
            const tgt = fg.targetId ? unitById.get(fg.targetId) : undefined;
            const aimPt: Vec2 | null =
              tgt && tgt.alive && isUnitInRange(actor.body, tgt.body, fgSkill.range)
                ? { x: tgt.body.x, z: tgt.body.z }
                : fg.targetPos
                  ? { x: fg.targetPos.x, z: fg.targetPos.z }
                  : null;
            if (aimPt) {
              const params = computeDirectFlightParams(
                actor.body,
                aimPt,
                actor.body.radius,
                fgSkill.range,
                del.speedMmPerTick,
                tuning.constants.directGroundHeight,
                actor.elevationMm ?? 0
              );
              const actorElev = actor.elevationMm ?? 0;
              const tgtElev = tgt
                ? (tgt.elevationMm ?? 0)
                : tuning.schemaVersion === 6
                  ? getGroundElevationAt(aimPt, terrain?.platforms ?? [], terrain?.ramps ?? [])
                  : actorElev;
              const aimY =
                tuning.schemaVersion === 6 && tgtElev !== actorElev
                  ? tgtElev + tuning.constants.directGroundHeight
                  : undefined;
              const proj: ProjectileState = {
                id: nextSyntheticProjId++,
                actorId: actor.id,
                team: actor.team,
                source: 'skill',
                skillId: fg.skillId,
                actionId: outputActionId,
                pulseIndex: pulseIdx,
                targetId: fg.targetId,
                launchTick: b,
                type: 'direct',
                filter: del.filter,
                start: params.start,
                aim: aimPt,
                ...(aimY !== undefined ? { aimY } : {}),
                prevPos: { ...params.start },
                pos: { ...params.start },
                radius: del.radius,
                splashRadius: del.splashRadius,
                speedMmPerTick: del.speedMmPerTick,
                maxDistance: params.maxDistance,
                flightTicks: params.flightTicks,
                remainingTicks: params.flightTicks,
                coveredBy: [],
                arcOverWalls: [],
              };
              simProjectiles.push({ proj, isLive: false, path3: [{ ...params.start }] });
            }
          } else if (del.type === 'instant') {
            const center = fg.targetPos ?? { x: actor.body.x, z: actor.body.z };
            const rad = fgSkill.radius ?? 0;
            const fp: Footprint =
              rad > 0
                ? { kind: 'circle', center: { ...center }, radius: rad, originRadius: 0 }
                : fg.targetId
                  ? { kind: 'unit', targetId: fg.targetId, range: fgSkill.range }
                  : { kind: 'circle', center: { ...center }, radius: actor.body.radius, originRadius: 0 };
            const isAllyTarget =
              fgSkill.kind === 'shield' ||
              fgSkill.kind === 'buff' ||
              fgSkill.kind === 'cleanse' ||
              fgSkill.kind === 'areaHeal' ||
              fgSkill.kind === 'heal';
            const rowAffected: string[] = [];
            const rowDmg = new Map<string, number>();
            const rowBrk = new Map<string, number>();
            const rowHeal = new Map<string, number>();
            const rowVuln = new Map<string, number>();
            if (fgSkill.kind === 'placeHazard' && tuning.schemaVersion === 6) {
              const activeT = b + (fgSkill.telegraphTicks ?? 0);
              predictedHazard = {
                center: { ...center },
                radius: fgSkill.radius ?? 1500,
                activeTick: activeT,
                expireTick: activeT + (fgSkill.durationTicks ?? 60),
                damage: fgSkill.damage ?? 0,
                break: fgSkill.break ?? 0,
                affectsTeams: fgSkill.affectsTeams ?? 'enemy',
              };
            } else {
              for (const v of units) {
                if (!v.alive) continue;
                const teamOk = isAllyTarget ? v.team === actor.team : v.team !== actor.team;
                if (!teamOk) continue;
                const hit =
                  rad > 0
                    ? (BigInt(v.body.x - center.x) ** 2n + BigInt(v.body.z - center.z) ** 2n) <= BigInt(rad + v.body.radius) ** 2n
                    : fg.targetId
                      ? v.id === fg.targetId
                      : v.id === actor.id;
                if (!hit) continue;
                rowAffected.push(v.id);
                allAffectedSet.add(v.id);
                recordEffectTick(v.id, b);
                if (fgSkill.heal && fgSkill.heal > 0) {
                  const effH = computeSimHeal(actor.id, fgSkill.heal, b);
                  const h = Math.min(v.resources.maxHp - v.resources.hp, effH);
                  v.resources.hp += h;
                  totalHeal.set(v.id, (totalHeal.get(v.id) ?? 0) + h);
                  rowHeal.set(v.id, (rowHeal.get(v.id) ?? 0) + h);
                }
                if (fgSkill.shieldAmount && fgSkill.shieldAmount > 0 && tuning.schemaVersion === 6) {
                  totalShield.set(v.id, Math.max(totalShield.get(v.id) ?? 0, fgSkill.shieldAmount));
                }
                if ((fgSkill.kind === 'buff' || fgSkill.kind === 'debuff') && fgSkill.statusId && fgSkill.durationTicks) {
                  recordStatusPrediction(v.id, fgSkill.statusId, b + fgSkill.durationTicks, fgSkill.magnitudeBps ?? 10000);
                }
                if (fgSkill.damage && fgSkill.damage > 0 && !isAllyTarget) {
                  applySimDamage(actor.id, v, fgSkill.damage, fgSkill.break ?? 0, false, null, b, rowDmg, rowBrk);
                }
                if (fgSkill.kind === 'pull' && fgSkill.pullMm && v.alive) {
                  simulatePullPrediction(actor, v, fgSkill.target === 'self' ? actor.body : center, fgSkill.pullMm);
                }
              }
            }
            if (!firstReleaseCaptured) {
              firstReleaseCaptured = true;
              firstReleaseTrajectory = 'clear';
            }
            deliveries.push({
              actorId: actor.id,
              team: actor.team,
              source: 'skill',
              skillId: fg.skillId,
              actionId: outputActionId,
              pulseIndex: pulseIdx,
              targetId: fg.targetId,
              launchTick: b,
              type: 'instant',
              projectileId: null,
              zoneId: null,
              path3: [{ x: center.x, y: 0, z: center.z }],
              impactTick: b,
              lastCheckTick: b,
              impactPos: { x: center.x, y: 0, z: center.z },
              contact: null,
              contactId: null,
              footprint: fp,
              coveredBy: [],
              arcOverWalls: [],
              affectedIds: rowAffected,
              obstacleIds: [],
              positionClasses: {},
              damage: toPlainRecord(rowDmg),
              break: toPlainRecord(rowBrk),
              healing: toPlainRecord(rowHeal),
              vulnerableUntil: toPlainRecord(rowVuln),
            });
          } else if (del.type === 'arc' && fg.targetPos) {
            const aim: Vec2 = { x: fg.targetPos.x, z: fg.targetPos.z };
            const params = computeArcFlightParams(
              actor.body,
              aim,
              del.speedMmPerTick,
              tuning.constants.arcHeight
            );
            const arcFilter =
              fgSkill.kind === 'areaHeal' ||
              fgSkill.kind === 'shield' ||
              fgSkill.kind === 'buff' ||
              fgSkill.kind === 'cleanse'
                ? 'ally_only'
                : 'all_bodies';
            const proj: ProjectileState = {
              id: nextSyntheticProjId++,
              actorId: actor.id,
              team: actor.team,
              source: 'skill',
              skillId: fg.skillId,
              actionId: outputActionId,
              pulseIndex: pulseIdx,
              targetId: fg.targetId,
              launchTick: b,
              type: 'arc',
              filter: arcFilter,
              start: params.start,
              aim,
              prevPos: { ...params.start },
              pos: { ...params.start },
              radius: 0,
              splashRadius: fgSkill.radius ?? 0,
              speedMmPerTick: del.speedMmPerTick,
              maxDistance: params.maxDistance,
              flightTicks: params.flightTicks,
              remainingTicks: params.flightTicks,
              coveredBy: [],
              arcOverWalls: [],
            };
            simProjectiles.push({ proj, isLive: false, path3: [{ ...params.start }] });
          }

          fg.pulsesCompleted += 1;
        }
      }
    }

    // 4. Flight (projectiles launched < b, ascending ID)
    simProjectiles.sort((a, b2) => a.proj.id - b2.proj.id);
    const remainingProjs: SimProjectile[] = [];
    for (const sp of simProjectiles) {
      if (sp.proj.launchTick >= b) {
        remainingProjs.push(sp);
        continue;
      }
      const k = b - sp.proj.launchTick;
      const nextSample = sampleProjectilePosition(sp.proj, tuning.constants.arcHeight, k);
      const step = solveProjectileChord(
        sp.proj,
        sp.proj.pos,
        nextSample,
        k,
        arena,
        obstacles,
        units,
        tuning.constants.directGroundHeight,
        terrain?.platforms,
        terrain?.ramps
      );
      sp.proj.prevPos = { ...sp.proj.pos };
      sp.proj.pos = { ...step.nextPos };
      sp.proj.coveredBy = step.coveredBy;
      sp.proj.arcOverWalls = step.arcOverWalls;
      sp.proj.remainingTicks = Math.max(0, sp.proj.launchTick + sp.proj.flightTicks - b);
      sp.path3.push({ ...step.nextPos });

      if (!step.impacted) {
        remainingProjs.push(sp);
        continue;
      }

      const pActor = unitById.get(sp.proj.actorId);
      const pInfo = pActor
        ? getPayloadInfo(pActor.unit, sp.proj.source, sp.proj.skillId, tuning, pActor.aegisCharges)
        : null;
      const directBottom = tuning.constants.directGroundHeight - sp.proj.radius;
      const contactedBoxId = step.contact === 'obstacle' ? step.contactId : null;
      const occludingShieldUnit =
        step.contact === 'shield' && step.contactId ? (unitById.get(step.contactId) ?? null) : null;
      const impactXZ: Vec2 = { x: step.nextPos.x, z: step.nextPos.z };

      const recipients = collectBurstRecipients(
        impactXZ,
        sp.proj.splashRadius,
        sp.proj.type,
        sp.proj.filter,
        sp.proj.team,
        directBottom,
        contactedBoxId,
        (pInfo?.obstacleDamage ?? 0) > 0,
        units,
        obstacles,
        occludingShieldUnit
      );

      if (!firstReleaseCaptured) {
        firstReleaseCaptured = true;
        const hitObs =
          step.contact === 'obstacle' && step.contactId
            ? obstacles.find((o) => o.id === step.contactId)
            : undefined;
        const isBenignArcLowCoverLanding =
          tuning.schemaVersion === 6 &&
          sp.proj.type === 'arc' &&
          hitObs?.kind === 'low' &&
          (recipients.units.length > 0 ||
            distSqBig(impactXZ, sp.proj.aim) <= BigInt(Math.max(1000, sp.proj.splashRadius)) ** 2n);
        firstReleaseTrajectory =
          step.contact === 'obstacle' && !isBenignArcLowCoverLanding
            ? 'blocked'
            : step.coveredBy.length > 0
              ? 'covered'
              : 'clear';
        firstReleaseBlockedBy =
          step.contact === 'obstacle' && !isBenignArcLowCoverLanding ? step.contactId : null;
        firstReleaseCoveredBy = [...step.coveredBy];
        firstReleaseArcOverWalls = [...step.arcOverWalls];
      }

      const rowDmg = new Map<string, number>();
      const rowBrk = new Map<string, number>();
      const rowHeal = new Map<string, number>();
      const rowVuln = new Map<string, number>();
      const rowAffected: string[] = [];
      const rowObsIds: string[] = [];

      if (pInfo) {
        if (pInfo.skillKind === 'placeHazard' && pInfo.skill && tuning.schemaVersion === 6) {
          const activeT = b + (pInfo.skill.telegraphTicks ?? 0);
          predictedHazard = {
            center: { ...impactXZ },
            radius: pInfo.skill.radius ?? 1500,
            activeTick: activeT,
            expireTick: activeT + (pInfo.skill.durationTicks ?? 60),
            damage: pInfo.skill.damage ?? 0,
            break: pInfo.skill.break ?? 0,
            affectsTeams: pInfo.skill.affectsTeams ?? 'enemy',
          };
        }
        const isCovered = sp.proj.type === 'direct' && sp.proj.coveredBy.length > 0;
        for (const v of recipients.units) {
          if (!v.alive) continue;
          rowAffected.push(v.id);
          if (pInfo.isHeal) {
            const effH = computeSimHeal(sp.proj.actorId, pInfo.healAmount, b);
            const h = Math.min(v.resources.maxHp - v.resources.hp, effH);
            v.resources.hp += h;
            allAffectedSet.add(v.id);
            recordEffectTick(v.id, b);
            totalHeal.set(v.id, (totalHeal.get(v.id) ?? 0) + h);
            rowHeal.set(v.id, (rowHeal.get(v.id) ?? 0) + h);
            if ((pInfo.shieldAmount ?? 0) > 0 && tuning.schemaVersion === 6) {
              totalShield.set(v.id, Math.max(totalShield.get(v.id) ?? 0, pInfo.shieldAmount!));
            }
          } else if (pInfo.isVulnerability) {
            const until = b + pInfo.vulnDuration;
            const existing = v.statuses.find((s) => s.id === 'vulnerable');
            let finalUntil = until;
            if (existing) {
              existing.untilTick = Math.max(existing.untilTick, until);
              existing.sourceId = sp.proj.actorId;
              existing.magnitudeBps = pInfo.vulnBps;
              finalUntil = existing.untilTick;
            } else {
              v.statuses.push({
                id: 'vulnerable',
                sourceId: sp.proj.actorId,
                startTick: b,
                untilTick: until,
                magnitudeBps: pInfo.vulnBps,
              });
            }
            allAffectedSet.add(v.id);
            recordEffectTick(v.id, b);
            rowVuln.set(v.id, finalUntil);
            recordStatusPrediction(v.id, 'vulnerable', finalUntil, pInfo.vulnBps);
          } else if (pInfo.isSupportOnly || pInfo.skillKind === 'placeHazard') {
            allAffectedSet.add(v.id);
            recordEffectTick(v.id, b);
            if ((pInfo.shieldAmount ?? 0) > 0 && tuning.schemaVersion === 6) {
              totalShield.set(v.id, Math.max(totalShield.get(v.id) ?? 0, pInfo.shieldAmount!));
            }
            if (pInfo.skillKind === 'buff' && pInfo.statusId && pInfo.statusDurationTicks) {
              recordStatusPrediction(v.id, pInfo.statusId, b + pInfo.statusDurationTicks, pInfo.statusMagnitudeBps ?? 10000);
            }
          } else {
            if (pInfo.baseDamage > 0 || pInfo.baseBreak > 0) {
              const originXZ: Vec2 | undefined =
                sp.proj.type === 'direct' ? { x: sp.proj.start.x, z: sp.proj.start.z } : undefined;
              const res = applySimDamage(
                sp.proj.actorId,
                v,
                pInfo.baseDamage,
                pInfo.baseBreak,
                isCovered,
                null,
                b,
                rowDmg,
                rowBrk,
                originXZ,
                step.contact === 'shield' && step.contactId === v.id
              );
              // If primary unit died and fg is still unit-bound with unreleased pulses -> transition fg to recover
              if (res.killed && fg && fgSkill && fg.targetId === v.id) {
                const unitDep =
                  (fgSkill.delivery.type === 'direct' && fg.phase !== 'recover') ||
                  (fgSkill.delivery.type === 'lunge' && fg.phase === 'cast');
                if (unitDep) {
                  fg.phase = 'recover';
                  fg.phaseStartedTick = b;
                  fg.elapsedTicks = 0;
                  fg.totalTicks = fgSkill.recoverTicks;
                  fg.remainingTicks = fgSkill.recoverTicks;
                  recoverEndTick = b + fgSkill.recoverTicks;
                }
              }
            } else {
              allAffectedSet.add(v.id);
              recordEffectTick(v.id, b);
            }
            if (pInfo.skillKind === 'debuff' && pInfo.statusId && pInfo.statusDurationTicks && v.alive) {
              recordStatusPrediction(v.id, pInfo.statusId, b + pInfo.statusDurationTicks, pInfo.statusMagnitudeBps ?? 10000);
            }
            if (pInfo.skillKind === 'pull' && pInfo.pullMm && pActor && v.alive) {
              simulatePullPrediction(pActor, v, impactXZ, pInfo.pullMm);
            }
          }
        }

        for (const obs of recipients.obstacles) {
          rowObsIds.push(obs.id);
          applySimObstacleDamage(obs, pInfo.obstacleDamage, b);
        }
      }

      deliveries.push({
        actorId: sp.proj.actorId,
        team: sp.proj.team,
        source: sp.proj.source,
        skillId: sp.proj.skillId,
        actionId: isProposed ? null : sp.proj.actionId,
        pulseIndex: sp.proj.pulseIndex,
        targetId: sp.proj.targetId,
        launchTick: sp.proj.launchTick,
        type: sp.proj.type,
        projectileId: sp.isLive ? sp.proj.id : null,
        zoneId: null,
        path3: sp.path3.map((p) => ({ ...p })),
        impactTick: b,
        lastCheckTick: b,
        impactPos: { ...step.nextPos },
        contact: step.contact as ContactKind,
        contactId: step.contactId,
        footprint: {
          kind: 'circle',
          center: impactXZ,
          radius: sp.proj.splashRadius,
          originRadius: 0,
        },
        coveredBy: [...step.coveredBy],
        arcOverWalls: [...step.arcOverWalls],
        affectedIds: rowAffected,
        obstacleIds: rowObsIds,
        positionClasses: {},
        damage: toPlainRecord(rowDmg),
        break: toPlainRecord(rowBrk),
        healing: toPlainRecord(rowHeal),
        vulnerableUntil: toPlainRecord(rowVuln),
      });
    }
    simProjectiles.length = 0;
    simProjectiles.push(...remainingProjs);

    // 5. Zones (ascending ID)
    simZones.sort((a, b2) => a.zone.id - b2.zone.id);
    const remainingZones: SimZone[] = [];
    for (const sz of simZones) {
      if (b >= sz.zone.endTick) {
        finalizeZoneForecast(sz);
        continue;
      }
      if (b < sz.zone.activeTick) {
        remainingZones.push(sz);
        continue;
      }

      const zActor = unitById.get(sz.zone.actorId);
      const pInfo = zActor
        ? getPayloadInfo(zActor.unit, sz.zone.source, sz.zone.skillId, tuning, zActor.aegisCharges)
        : null;
      const enforceMeleeElev =
        tuning.schemaVersion === 6 &&
        zActor !== undefined &&
        pInfo?.skillKind !== 'line';
      const recipients = collectZoneSweepRecipients(
        sz.zone.footprint,
        sz.zone.team,
        (pInfo?.obstacleDamage ?? 0) > 0,
        sz.zone.hitIds,
        units,
        obstacles,
        pInfo
          ? {
              targetTeam: pInfo.isSupportOnly ? 'ally' : 'enemy',
              ignoreLOS: pInfo.skillKind === 'line' ? true : Boolean(pInfo.pierceCover),
              pierceUnits: pInfo.pierceUnits,
              ...(enforceMeleeElev
                ? {
                    originElevationMm: zActor!.elevationMm ?? 0,
                    maxElevationDiffMm: getMaxMeleeElevationDiffMm(tuning.constants),
                  }
                : {}),
            }
          : enforceMeleeElev
            ? {
                originElevationMm: zActor!.elevationMm ?? 0,
                maxElevationDiffMm: getMaxMeleeElevationDiffMm(tuning.constants),
              }
            : undefined
      );

      if (recipients.units.length > 0 || recipients.obstacles.length > 0) {
        const added = [
          ...sz.zone.hitIds,
          ...recipients.units.map((u) => `u:${u.id}`),
          ...recipients.obstacles.map((o) => `o:${o.id}`),
        ];
        sz.zone.hitIds = sortZoneHitIds(added, units);

        const zoneOrigin =
          sz.zone.footprint.kind === 'cone'
            ? sz.zone.footprint.origin
            : sz.zone.footprint.kind === 'capsule'
              ? sz.zone.footprint.from
              : sz.zone.footprint.center;

        if (pInfo) {
          for (const v of recipients.units) {
            if (!v.alive) continue;
            sz.affectedSet.add(v.id);
            if (pInfo.isHeal && pInfo.healAmount > 0) {
              const effH = computeSimHeal(sz.zone.actorId, pInfo.healAmount, b);
              const h = Math.min(v.resources.maxHp - v.resources.hp, effH);
              v.resources.hp += h;
              allAffectedSet.add(v.id);
              recordEffectTick(v.id, b);
              totalHeal.set(v.id, (totalHeal.get(v.id) ?? 0) + h);
              sz.healing.set(v.id, (sz.healing.get(v.id) ?? 0) + h);
              continue;
            }
            if (pInfo.isSupportOnly) {
              allAffectedSet.add(v.id);
              recordEffectTick(v.id, b);
              continue;
            }
            let cls: PositionClass | null = null;
            let dmgVal = pInfo.baseDamage;
            let brkVal = pInfo.baseBreak;
            if (pInfo.isPositional) {
              cls = classifyPosition(v.body, v.heading, zoneOrigin);
              sz.positionClasses.set(v.id, cls);
              dmgVal = cls === 'rear' ? pInfo.rearDamage : cls === 'flank' ? pInfo.flankDamage : pInfo.baseDamage;
              brkVal = cls === 'rear' ? pInfo.rearBreak : cls === 'flank' ? pInfo.flankBreak : pInfo.baseBreak;
            }
            const res = applySimDamage(
              sz.zone.actorId,
              v,
              dmgVal,
              brkVal,
              false,
              cls,
              b,
              sz.damage,
              sz.brk,
              zoneOrigin
            );
            if (pInfo.isInterrupt && isProposed) {
              interruptsMap.set(v.id, computeInterruptVerdict(v.id, b, res.killed, res.broke));
            }
          }

          for (const obs of recipients.obstacles) {
            sz.obstacleSet.add(obs.id);
            applySimObstacleDamage(obs, pInfo.obstacleDamage, b);
          }
        }
      }

      if (b === sz.zone.endTick - 1) {
        // Final check just ran; emit forecast now
        finalizeZoneForecast(sz);
      } else {
        remainingZones.push(sz);
      }
    }
    simZones.length = 0;
    simZones.push(...remainingZones);

    // 6. Advance action phase clock
    if (fg && fgSkill && fg.phase !== 'recover') {
      fg.elapsedTicks += 1;
      if (fg.totalTicks !== null) {
        fg.remainingTicks = Math.max(0, fg.totalTicks - fg.elapsedTicks);
      }
      if (fg.totalTicks !== null && fg.elapsedTicks >= fg.totalTicks) {
        if (fg.phase === 'cast') {
          fg.phase = 'channel';
          fg.phaseStartedTick = b;
          fg.elapsedTicks = 0;
          fg.totalTicks = fgSkill.channelTicks!;
          fg.remainingTicks = fgSkill.channelTicks!;
        } else if (fg.phase === 'channel') {
          fg.phase = 'recover';
          fg.phaseStartedTick = b;
          fg.elapsedTicks = 0;
          fg.totalTicks = fgSkill.recoverTicks;
          fg.remainingTicks = fgSkill.recoverTicks;
        }
      }
    }
  }

  // Finalize any leftover zones (safety)
  for (const sz of simZones) {
    finalizeZoneForecast(sz);
  }

  const affectedIds = baseState.units.filter((u) => allAffectedSet.has(u.id)).map((u) => u.id);

  // Build PreviewImpact[] in canonical unit order
  const impacts: PreviewImpact[] = [];
  for (const origU of baseState.units) {
    const effTicks = effectTicksMap.get(origU.id);
    if (!effTicks || effTicks.length === 0) continue;
    const firstImpactTick = effTicks[0];
    const windows: PreviewImpactWindow[] = [];
    for (const st of origU.statuses) {
      if (st.id !== 'broken' && st.id !== 'vulnerable') continue;
      if (!isStatusActiveAt(st, T)) continue;
      const activeEffectTicks = effTicks.filter((ht) => st.startTick <= ht && ht < st.untilTick);
      windows.push({
        id: st.id,
        untilTick: st.untilTick,
        activeAtFirstImpact: st.startTick <= firstImpactTick && firstImpactTick < st.untilTick,
        activeEffectTicks,
      });
    }
    impacts.push({
      targetId: origU.id,
      effectTicks: [...effTicks],
      firstImpactTick,
      breakTick: breakTickMap.get(origU.id) ?? null,
      lethalTick: lethalTickMap.get(origU.id) ?? null,
      windows,
    });
  }

  // Build PreviewTerrainObstacle[] in scenario order
  const afterObsById = new Map<string, ObstacleState>();
  for (const o of obstacles) afterObsById.set(o.id, o);
  const obstacleImpacts: PreviewTerrainObstacle[] = [];
  for (const id of scenarioObstacleOrder) {
    const before = obsHpBefore.get(id);
    if (before === undefined) continue;
    const after = afterObsById.get(id);
    if (!after || after.hp >= before) continue;
    obstacleImpacts.push({
      id,
      hpBefore: before,
      hpAfter: after.hp,
      destroyedTick: obsDestroyedTick.get(id) ?? null,
    });
  }

  return {
    deliveries: sortDeliveryForecasts(deliveries, baseState.units),
    lungePath,
    stopPos,
    recoverEndTick,
    predictedDamage: toPlainRecord(totalDmg),
    predictedBreak: toPlainRecord(totalBrk),
    predictedHealing: toPlainRecord(totalHeal),
    predictedShield: toPlainRecord(totalShield),
    predictedStatuses: toPlainRecord(predictedStatusesMap),
    predictedPull: toPlainRecord(predictedPullMap),
    predictedHazard,
    predictedObstacleDamage: toPlainRecord(totalObsDmg),
    positionClasses: toPlainRecord(allPosClasses),
    affectedIds,
    impacts,
    obstacleImpacts,
    interrupts: toPlainRecord(interruptsMap),
    firstReleaseTrajectory,
    firstReleaseBlockedBy,
    firstReleaseCoveredBy,
    firstReleaseArcOverWalls,
  };
}

/**
 * §9.1 Forecast all pending and live deliveries on the current board for Observation.deliveries.
 */
export function forecastBoardDeliveries(
  state: CombatState,
  tuning: Readonly<TuningConfig>,
  arena: ArenaDims,
  scenarioObstacleOrder: ReadonlyArray<string>,
  terrain?: { platforms?: ReadonlyArray<PlatformConfig>; ramps?: ReadonlyArray<RampConfig> }
): DeliveryForecast[] {
  // Forecast no future rows after terminal (§9.1)
  if (state.result !== 'running') return [];

  const allRows: DeliveryForecast[] = [];
  const handledProjIds = new Set<number>();
  const handledZoneIds = new Set<number>();

  // 1. Live foreground actions (paired with their already-released projectiles & zones)
  for (const u of state.units) {
    if (!u.alive) continue;
    const fg = u.actions.foreground;
    if (!fg) continue;
    const sCfg = tuning.skills[fg.skillId];
    if (!sCfg || sCfg.delivery.type === 'aegis') continue;

    const projs = state.projectiles.filter((p) => p.actionId === fg.instanceId);
    const zones = state.activeZones.filter((z) => z.actionId === fg.instanceId && z.endTick - 1 > state.tick);
    for (const p of projs) handledProjIds.add(p.id);
    for (const z of zones) handledZoneIds.add(z.id);

    // Check if foreground still has pending work or released work
    const hasPendingAction =
      (fg.phase === 'cast' || fg.phase === 'channel') &&
      (sCfg.delivery.type === 'dash' ||
        (fg.phase === 'cast'
          ? sCfg.pulseTicks.length > 0
          : sCfg.pulseTicks.some((p) => p > fg.elapsedTicks)));

    if (!hasPendingAction && projs.length === 0 && zones.length === 0) continue;

    const out = simulateCommitmentForecast(
      state,
      tuning,
      arena,
      scenarioObstacleOrder,
      {
        kind: 'live',
        actorId: u.id,
        action: fg,
        projectiles: projs,
        zones,
      },
      terrain
    );
    for (const r of out.deliveries) allRows.push(r);
  }

  // 2. Detached skill deliveries grouped by actionId (caster recovered, cancelled, or died)
  const detachedByAction = new Map<number, { actorId: string; projs: ProjectileState[]; zones: ActiveZoneState[] }>();
  for (const p of state.projectiles) {
    if (handledProjIds.has(p.id) || p.actionId === null) continue;
    handledProjIds.add(p.id);
    let grp = detachedByAction.get(p.actionId);
    if (!grp) {
      grp = { actorId: p.actorId, projs: [], zones: [] };
      detachedByAction.set(p.actionId, grp);
    }
    grp.projs.push(p);
  }
  for (const z of state.activeZones) {
    if (handledZoneIds.has(z.id) || z.actionId === null || z.endTick - 1 <= state.tick) continue;
    handledZoneIds.add(z.id);
    let grp = detachedByAction.get(z.actionId);
    if (!grp) {
      grp = { actorId: z.actorId, projs: [], zones: [] };
      detachedByAction.set(z.actionId, grp);
    }
    grp.zones.push(z);
  }
  for (const grp of detachedByAction.values()) {
    const out = simulateCommitmentForecast(
      state,
      tuning,
      arena,
      scenarioObstacleOrder,
      {
        kind: 'live',
        actorId: grp.actorId,
        action: null,
        projectiles: grp.projs,
        zones: grp.zones,
      },
      terrain
    );
    for (const r of out.deliveries) allRows.push(r);
  }

  // 3. Standalone basic projectiles (each projected separately per §9.1)
  for (const p of state.projectiles) {
    if (handledProjIds.has(p.id)) continue;
    const out = simulateCommitmentForecast(
      state,
      tuning,
      arena,
      scenarioObstacleOrder,
      {
        kind: 'live',
        actorId: p.actorId,
        action: null,
        projectiles: [p],
        zones: [],
      },
      terrain
    );
    for (const r of out.deliveries) allRows.push(r);
  }

  // 4. Standalone basic active zones (each projected separately per §9.1)
  for (const z of state.activeZones) {
    if (handledZoneIds.has(z.id) || z.endTick - 1 <= state.tick) continue;
    const out = simulateCommitmentForecast(
      state,
      tuning,
      arena,
      scenarioObstacleOrder,
      {
        kind: 'live',
        actorId: z.actorId,
        action: null,
        projectiles: [],
        zones: [z],
      },
      terrain
    );
    for (const r of out.deliveries) allRows.push(r);
  }

  return sortDeliveryForecasts(allRows, state.units);
}

/**
 * §9.1 Compute canonical unique threatenedBy source IDs for a unit from board DeliveryForecast rows.
 */
export function computeThreatenedByFromDeliveries(
  unit: UnitState,
  deliveries: ReadonlyArray<DeliveryForecast>,
  units: ReadonlyArray<UnitState>
): string[] {
  if (!unit.alive) return [];
  const threats = new Set<string>();
  for (const row of deliveries) {
    if (row.team === unit.team) continue;
    if (row.affectedIds.includes(unit.id)) {
      threats.add(row.actorId);
    }
  }
  return units.filter((u) => threats.has(u.id)).map((u) => u.id);
}
