import { decideAlliedAiCommand } from './ally-ai';
import {
  calculateDamage,
  cloneFootprint,
  createCombatEvent,
  deriveVisualEvents,
  unitCenter3,
} from './effects';
import {
  ArenaDims,
  bodyPenetratesObstacle,
  boxOverlaps120DegSector,
  classifyPosition,
  diskOverlaps120DegSector,
  hasGroundLOS,
  hasRationalGroundLOSFromSegment,
  isBodyInArena,
  isPointInArena,
  isPointInRange,
  isPositionStaticLegal,
  isUnitInRange,
  pointCloserThanSegment,
  surfaceGap,
} from './geometry';
import { asciiCompare, ceilDiv, ceilSqrt, clampInt, deepFreeze, distSqBig, normalize, roundDiv } from './math';
import {
  advanceAlongPath,
  computeDashStep,
  computeFlankDestination,
  computeIdealStepTowardPoint,
  findContinuousPath,
  generateRingCandidates,
  getSolidBodiesForActor,
  predictDashEndpoint,
  stepTowardPoint,
} from './navigation';
import {
  computeThreatenedByFromDeliveries,
  forecastBoardDeliveries,
  simulateCommitmentForecast,
} from './preview';
import {
  collectBurstRecipients,
  collectZoneSweepRecipients,
  computeArcFlightParams,
  computeDirectFlightParams,
  evaluateTerrainOnlyDirectLOS,
  getLungeLegalGap,
  getSkillAcquisitionRange,
  hasGroundLOSToBox,
  resolveLineBeamCorridor,
  sampleProjectilePosition,
  solveProjectileChord,
  sortZoneHitIds,
  traceProjectileStatic,
} from './projectiles';
import {
  executeAndVerifyReplay,
  ReplayExecutionResult,
  validateCombatCommandShape,
  verifyReplayWithFactory,
} from './replay';
import {
  buildTargetingEdges,
  checkBasicAttackEligibility,
  getAegisActivationAffectedEnemyIds,
  getEffectiveUnitAiProfile,
  getIncomingBreakBps,
  getIncomingDamageBps,
  getMoveSpeedStatusBps,
  getOutgoingDamageBps,
  getPotentialTauntAffectedEnemyIds,
  getTauntAffectedEnemyIds,
  getVulnerabilityBpsAt,
  isAttackBlockedByAegis,
  isUnitBrokenAt,
  selectAllyAutonomousAction,
  selectEnemyAggroTarget,
  selectMortarGroundCandidate,
} from './targeting';
import {
  DEFAULT_MAX_STEP_HEIGHT_MM,
  diskOverlapsTerrainZone,
  getGroundElevationAt,
  getHighGroundBonus,
  getMaxMeleeElevationDiffMm,
  getMovementCostBpsAt,
  getTerrainZoneCenter,
  TerrainGeometryContext,
} from './terrain';
import { computeActionTimeline } from './timeline';
import {
  ActionState,
  ActiveZoneState,
  AdvanceResult,
  CombatCommand,
  CombatEngine,
  CombatEvent,
  CombatMetrics,
  CombatReplay,
  CombatState,
  CommandError,
  CommandResult,
  CommandTarget,
  DeliveryForecast,
  DynamicHazardState,
  Footprint,
  Heading,
  MovementIntent,
  ObjectiveConfig,
  ObjectiveRuntimeState,
  Observation,
  ObserveOptions,
  ObstacleState,
  PositionClass,
  PreviewImpact,
  PreviewInterrupt,
  PreviewResult,
  PreviewTerrain,
  ProjectileState,
  QueuableCommand,
  ReplayCommand,
  ScenarioConfig,
  SimulationOptions,
  SkillConfig,
  SkillObservation,
  Slot,
  SpawnConfig,
  StatusId,
  StatusState,
  StepResult,
  TerrainZoneState,
  TrajectoryResult,
  TuningConfig,
  UnitAiProfile,
  UnitMetrics,
  UnitObservation,
  UnitState,
  Vec2,
  Vec3,
  VerificationResult,
  WaveRuntimeState,
  WaveTriggerConfig,
} from './types';
import { validateContent } from './validation';

function cloneCommand(cmd: CombatCommand): CombatCommand {
  switch (cmd.kind) {
    case 'move':
      return { kind: 'move', actorId: cmd.actorId, pos: { x: cmd.pos.x, z: cmd.pos.z } };
    case 'focus':
    case 'flank':
      return { kind: cmd.kind, actorId: cmd.actorId, targetId: cmd.targetId };
    case 'kite':
      return { kind: 'kite', actorId: cmd.actorId, targetId: cmd.targetId, gap: cmd.gap };
    case 'hold':
    case 'stop':
      return { kind: cmd.kind, actorId: cmd.actorId };
    case 'cast':
      return {
        kind: 'cast',
        actorId: cmd.actorId,
        slot: cmd.slot,
        target:
          cmd.target.kind === 'point'
            ? { kind: 'point', pos: { x: cmd.target.pos.x, z: cmd.target.pos.z } }
            : cmd.target.kind === 'unit'
              ? { kind: 'unit', id: cmd.target.id }
              : { kind: 'self' },
      };
    case 'cancel':
      return { kind: 'cancel', actorId: cmd.actorId, lane: cmd.lane };
    case 'queue':
      return {
        kind: 'queue',
        actorId: cmd.actorId,
        command: cloneCommand(cmd.command) as QueuableCommand,
      };
    case 'set_team_auto':
      return { kind: 'set_team_auto', enabled: cmd.enabled };
    case 'set_tactic':
      return { kind: 'set_tactic', actorId: cmd.actorId, tacticId: cmd.tacticId };
  }
}

function cloneAction(a: ActionState | null): ActionState | null {
  if (!a) return null;
  return {
    instanceId: a.instanceId,
    skillId: a.skillId,
    displayName: a.displayName,
    phase: a.phase,
    startedTick: a.startedTick,
    phaseStartedTick: a.phaseStartedTick,
    elapsedTicks: a.elapsedTicks,
    totalTicks: a.totalTicks,
    remainingTicks: a.remainingTicks,
    targetId: a.targetId,
    targetPos: a.targetPos ? { x: a.targetPos.x, z: a.targetPos.z } : null,
    lockedHeading: a.lockedHeading ? { x: a.lockedHeading.x, z: a.lockedHeading.z } : null,
    footprint: cloneFootprint(a.footprint),
    nextPulseTick: a.nextPulseTick,
    pulsesCompleted: a.pulsesCompleted,
    hitIds: [...a.hitIds],
    dashStopped: a.dashStopped,
    castPushbackHits: a.castPushbackHits,
    castPushbackTotal: a.castPushbackTotal,
  };
}

function cloneMovement(m: MovementIntent): MovementIntent {
  switch (m.kind) {
    case 'guard':
      return { kind: 'guard', post: { x: m.post.x, z: m.post.z } };
    case 'hold':
      return { kind: 'hold' };
    case 'move':
      return { kind: 'move', destination: { x: m.destination.x, z: m.destination.z } };
    case 'focus':
      return { kind: 'focus', targetId: m.targetId };
    case 'flank':
      return { kind: 'flank', targetId: m.targetId, destination: { x: m.destination.x, z: m.destination.z } };
    case 'kite':
      return { kind: 'kite', targetId: m.targetId, gap: m.gap };
  }
}

function cloneUnitState(u: UnitState): UnitState {
  const threat: Record<string, number> = {};
  for (const [k, v] of Object.entries(u.threat)) threat[k] = v;
  return {
    id: u.id,
    unit: u.unit,
    team: u.team,
    role: u.role,
    alive: u.alive,
    weight: u.weight,
    tacticId: u.tacticId,
    aiControlled: u.aiControlled,
    manualOverrideUntilTick: u.manualOverrideUntilTick,
    body: { ...u.body },
    heading: { ...u.heading },
    resources: { ...u.resources },
    movement: cloneMovement(u.movement),
    velocity: { ...u.velocity },
    blockedTicks: u.blockedTicks,
    knockbackStacks: u.knockbackStacks,
    knockbackWindowUntilTick: u.knockbackWindowUntilTick,
    chaseTicks: u.chaseTicks,
    relentlessActive: u.relentlessActive,
    aegisCharges: u.aegisCharges,
    lastBreakDamageTick: u.lastBreakDamageTick,
    targetId: u.targetId,
    forcedTargetId: u.forcedTargetId,
    basicAction: u.basicAction,
    nextAutoTick: u.nextAutoTick,
    readyTicks: { Q: u.readyTicks.Q, E: u.readyTicks.E },
    actions: {
      foreground: cloneAction(u.actions.foreground),
      aura: cloneAction(u.actions.aura),
    },
    statuses: u.statuses.map((s) => ({ ...s })),
    threat,
    queue: u.queue.map(cloneCommand),
    ...(u.shieldHp !== undefined ? { shieldHp: u.shieldHp } : {}),
    ...(u.shieldUntilTick !== undefined ? { shieldUntilTick: u.shieldUntilTick } : {}),
    ...(u.elevationMm !== undefined ? { elevationMm: u.elevationMm } : {}),
    ...(u.aiProfile !== undefined ? { aiProfile: { ...u.aiProfile } } : {}),
  };
}

function cloneMetrics(m: CombatMetrics): CombatMetrics {
  const units: Record<string, UnitMetrics> = {};
  for (const [k, v] of Object.entries(m.units)) {
    units[k] = { ...v };
  }
  return {
    units,
    acceptedCommands: m.acceptedCommands,
    manualMovementCommands: m.manualMovementCommands,
    manualSkillCommands: m.manualSkillCommands,
    obstaclesDestroyed: m.obstaclesDestroyed,
    ...(m.hazardHits !== undefined ? { hazardHits: m.hazardHits } : {}),
    ...(m.wavesSpawned !== undefined ? { wavesSpawned: m.wavesSpawned } : {}),
  };
}

function cloneProjectileState(p: ProjectileState): ProjectileState {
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

function cloneZoneState(z: ActiveZoneState): ActiveZoneState {
  return {
    ...z,
    footprint: cloneFootprint(z.footprint) as Extract<Footprint, { kind: 'cone' | 'circle' | 'capsule' }>,
    hitIds: [...z.hitIds],
  };
}

function cloneObjectiveRuntime(o: ObjectiveRuntimeState): ObjectiveRuntimeState {
  return {
    ...o,
    zoneProgressTicks: { ...o.zoneProgressTicks },
    zoneBreachTicks: { ...o.zoneBreachTicks },
    remainingTargetIds: [...o.remainingTargetIds],
    remainingObstacleIds: [...o.remainingObstacleIds],
    ...(o.subObjectives ? { subObjectives: o.subObjectives.map(cloneObjectiveRuntime) } : {}),
  };
}

function cloneCombatState(s: CombatState): CombatState {
  return {
    tick: s.tick,
    result: s.result,
    teamAutoMode: s.teamAutoMode,
    units: s.units.map(cloneUnitState),
    obstacles: s.obstacles.map((o) => ({ ...o })),
    nextActionId: s.nextActionId,
    nextEventId: s.nextEventId,
    nextCommandSequence: s.nextCommandSequence,
    nextProjectileId: s.nextProjectileId,
    nextZoneId: s.nextZoneId,
    projectiles: s.projectiles.map(cloneProjectileState),
    activeZones: s.activeZones.map(cloneZoneState),
    options: {
      disableSkills: Boolean(s.options.disableSkills),
      ...(s.options.teamAutoMode ? { teamAutoMode: true } : {}),
    },
    metrics: cloneMetrics(s.metrics),
    ...(s.terrainZones !== undefined ? { terrainZones: s.terrainZones.map((z) => ({ ...z })) } : {}),
    ...(s.dynamicHazards !== undefined
      ? { dynamicHazards: s.dynamicHazards.map((h) => ({ ...h, center: { ...h.center } })) }
      : {}),
    ...(s.nextDynamicHazardId !== undefined ? { nextDynamicHazardId: s.nextDynamicHazardId } : {}),
    ...(s.waves !== undefined
      ? {
          waves: s.waves.map((w) => ({
            ...w,
            ...(w.trigger ? { trigger: JSON.parse(JSON.stringify(w.trigger)) as WaveTriggerConfig } : {}),
            spawnPoints: w.spawnPoints.map((p) => ({ ...p })),
          })),
        }
      : {}),
    ...(s.objectiveState !== undefined ? { objectiveState: cloneObjectiveRuntime(s.objectiveState) } : {}),
  };
}

function cloneEvent(e: CombatEvent): CombatEvent {
  return {
    ...e,
    from: e.from ? { ...e.from } : null,
    to: e.to ? { ...e.to } : null,
    footprint: e.footprint ? cloneFootprint(e.footprint) : null,
    coveredBy: [...e.coveredBy],
    arcOverWalls: [...e.arcOverWalls],
    relatedIds: [...e.relatedIds],
  };
}

function findCaptureRulesForZone(
  objective: ObjectiveConfig,
  zoneId: string
): Array<Extract<ObjectiveConfig, { kind: 'captureZone' }>> {
  if (objective.kind === 'captureZone') {
    return objective.zoneIds.includes(zoneId) ? [objective] : [];
  }
  if (objective.kind === 'compound') {
    const out: Array<Extract<ObjectiveConfig, { kind: 'captureZone' }>> = [];
    for (const sub of objective.subObjectives) {
      for (const r of findCaptureRulesForZone(sub, zoneId)) out.push(r);
    }
    return out;
  }
  return [];
}

function findDestroyObstacleIds(objective: ObjectiveConfig): string[] {
  if (objective.kind === 'destroyObstacles') {
    return [...objective.obstacleIds];
  }
  if (objective.kind === 'compound') {
    const out: string[] = [];
    for (const sub of objective.subObjectives) {
      for (const id of findDestroyObstacleIds(sub)) {
        if (!out.includes(id)) out.push(id);
      }
    }
    return out;
  }
  return [];
}

function emptyUnitMetrics(isLabV6 = false): UnitMetrics {
  return {
    damageDealt: 0,
    autoDamage: 0,
    skillDamage: 0,
    damageTaken: 0,
    healingDone: 0,
    autoHealing: 0,
    skillHealing: 0,
    breakDealt: 0,
    breaksCaused: 0,
    interrupts: 0,
    knockbacksDealt: 0,
    wallSlamsDealt: 0,
    castPushbackTicksDealt: 0,
    aegisBlocks: 0,
    skillStarts: 0,
    autoAttacks: 0,
    rearHits: 0,
    flankHits: 0,
    distanceMoved: 0,
    tauntActiveTicks: 0,
    forcedAggroEnemyTicks: 0,
    energySpent: 0,
    deaths: 0,
    ...(isLabV6 ? { shieldAbsorbed: 0, hazardHitsTaken: 0 } : {}),
  };
}

function toPlainRecord<T>(map: Map<string, T>): Record<string, T> {
  const out: Record<string, T> = Object.create(null);
  for (const [k, v] of map.entries()) {
    out[k] = v;
  }
  return Object.assign({}, out);
}

interface PendingDashHits {
  actionId: number;
  from: Vec2;
  to: Vec2;
  victimIds: string[];
}

interface MovementPlan {
  holding: boolean;
  path: Vec2[] | null;
  pathLength: number | null;
  fallbackTarget: Vec2 | null;
  isFiniteOrder: boolean;
  alreadyAtGoal: boolean;
}

export class CombatValidationError extends Error {
  readonly tuningIssues;
  readonly scenarioIssues;
  constructor(
    message: string,
    tuningIssues: ReturnType<typeof validateContent>['tuningIssues'],
    scenarioIssues: ReturnType<typeof validateContent>['scenarioIssues']
  ) {
    super(message);
    this.name = 'CombatValidationError';
    this.tuningIssues = tuningIssues;
    this.scenarioIssues = scenarioIssues;
  }
}

export class CombatSimulation implements CombatEngine {
  readonly tuning: Readonly<TuningConfig>;
  readonly scenario: Readonly<ScenarioConfig>;

  private readonly initialOptions: SimulationOptions;
  private readonly scenarioObstacleOrder: ReadonlyArray<string>;
  private state!: CombatState;
  private allEvents!: CombatEvent[];
  private recordedCommands!: ReplayCommand[];
  private cachedDeliveries: DeliveryForecast[] | null = null;

  constructor(
    tuning: TuningConfig,
    scenario: ScenarioConfig,
    options: SimulationOptions = {}
  ) {
    const check = validateContent(tuning, scenario);
    if (!check.ok) {
      throw new CombatValidationError(
        'Invalid combat content configuration',
        check.tuningIssues,
        check.scenarioIssues
      );
    }
    this.tuning = deepFreeze(JSON.parse(JSON.stringify(tuning)) as TuningConfig);
    this.scenario = deepFreeze(JSON.parse(JSON.stringify(scenario)) as ScenarioConfig);
    this.scenarioObstacleOrder = this.scenario.obstacles.map((o) => o.id);
    this.initialOptions = {
      disableSkills: Boolean(options.disableSkills),
      ...(options.teamAutoMode ? { teamAutoMode: true } : {}),
    };
    this.reset();
  }

  private get arena(): ArenaDims {
    return this.scenario.arena;
  }

  private get isLabV6(): boolean {
    return this.tuning.schemaVersion === 6;
  }

  private get terrainContext(): TerrainGeometryContext | undefined {
    if (!this.isLabV6) return undefined;
    const platforms = this.scenario.platforms ?? [];
    const ramps = this.scenario.ramps ?? [];
    const terrainZones = this.scenario.terrainZones ?? [];
    if (platforms.length === 0 && ramps.length === 0 && terrainZones.length === 0) {
      return undefined;
    }
    return {
      platforms,
      ramps,
      terrainZones,
      maxStepHeightMm: this.tuning.constants.maxStepHeightMm ?? DEFAULT_MAX_STEP_HEIGHT_MM,
    };
  }

  private syncUnitElevation(u: UnitState): void {
    if (!this.isLabV6) return;
    const elev = getGroundElevationAt(
      u.body,
      this.scenario.platforms ?? [],
      this.scenario.ramps ?? []
    );
    u.elevationMm = elev;
    u.body.y = elev + u.body.radius;
  }

  private invalidateForecastCache(): void {
    this.cachedDeliveries = null;
  }

  private get terrainElevationRefs():
    | { platforms?: ReadonlyArray<NonNullable<ScenarioConfig['platforms']>[number]>; ramps?: ReadonlyArray<NonNullable<ScenarioConfig['ramps']>[number]> }
    | undefined {
    if (!this.isLabV6) return undefined;
    const platforms = this.scenario.platforms;
    const ramps = this.scenario.ramps;
    if ((!platforms || platforms.length === 0) && (!ramps || ramps.length === 0)) return undefined;
    return { platforms, ramps };
  }

  private get maxMeleeElevationDiffMm(): number | undefined {
    return this.isLabV6 ? getMaxMeleeElevationDiffMm(this.tuning.constants) : undefined;
  }

  private getBoardDeliveries(): DeliveryForecast[] {
    if (this.cachedDeliveries === null) {
      this.cachedDeliveries = forecastBoardDeliveries(
        this.state,
        this.tuning,
        this.arena,
        this.scenarioObstacleOrder,
        this.terrainElevationRefs
      );
    }
    return this.cachedDeliveries;
  }

  private createUnitStateFromSpawn(sp: SpawnConfig, allyIds: ReadonlyArray<string>): UnitState {
    const uCfg = this.tuning.units[sp.unit];
    const qSkill = this.tuning.skills[uCfg.skills.Q];
    const eSkill = this.tuning.skills[uCfg.skills.E];
    const threat: Record<string, number> = Object.create(null);
    if (uCfg.team === 'enemy') {
      for (const aid of allyIds) threat[aid] = 0;
    }
    const elev = this.isLabV6
      ? getGroundElevationAt(
          { x: sp.x, z: sp.z },
          this.scenario.platforms ?? [],
          this.scenario.ramps ?? []
        )
      : 0;
    const mergedAiProfile: UnitAiProfile | undefined =
      this.isLabV6 && sp.aiProfile
        ? ({
            ...(uCfg.aiProfile ?? {}),
            ...sp.aiProfile,
          } as UnitAiProfile)
        : undefined;
    return {
      id: sp.id,
      unit: sp.unit,
      team: uCfg.team,
      role: uCfg.role,
      alive: true,
      weight: uCfg.weight,
      tacticId: sp.tactic ?? uCfg.defaultTactic ?? null,
      aiControlled: Boolean(sp.aiControlled),
      manualOverrideUntilTick: 0,
      body: {
        x: sp.x,
        z: sp.z,
        y: elev + uCfg.radius,
        radius: uCfg.radius,
        height: uCfg.height,
      },
      heading: normalize(sp.facing, { x: uCfg.team === 'ally' ? 10000 : -10000, z: 0 }),
      resources: {
        hp: sp.startHp ?? uCfg.maxHp,
        maxHp: uCfg.maxHp,
        energy: sp.startEnergy ?? uCfg.maxEnergy,
        maxEnergy: uCfg.maxEnergy,
        break: sp.startBreak ?? 0,
        maxBreak: uCfg.maxBreak,
      },
      movement: uCfg.team === 'ally' ? { kind: 'hold' } : { kind: 'guard', post: { x: sp.x, z: sp.z } },
      velocity: { x: 0, z: 0 },
      blockedTicks: 0,
      knockbackStacks: 0,
      knockbackWindowUntilTick: 0,
      chaseTicks: 0,
      relentlessActive: false,
      aegisCharges: 0,
      lastBreakDamageTick: 0,
      targetId: null,
      forcedTargetId: null,
      basicAction: null,
      nextAutoTick: 0,
      readyTicks: {
        Q: qSkill.initialReadyTick,
        E: eSkill.initialReadyTick,
      },
      actions: { foreground: null, aura: null },
      statuses: [],
      threat: Object.assign({}, threat),
      queue: [],
      ...(this.isLabV6 ? { shieldHp: 0, shieldUntilTick: 0, elevationMm: elev } : {}),
      ...(mergedAiProfile ? { aiProfile: mergedAiProfile } : {}),
    };
  }

  reset(): void {
    const allyIds = this.scenario.allies.map((a) => a.id);
    const units: UnitState[] = [];
    const unitMetrics: Record<string, UnitMetrics> = Object.create(null);

    const spawnList = [...this.scenario.allies, ...this.scenario.enemies];
    for (const sp of spawnList) {
      units.push(this.createUnitStateFromSpawn(sp, allyIds));
      unitMetrics[sp.id] = emptyUnitMetrics(this.isLabV6);
    }

    // F-08: Sort runtime obstacles by ascending ASCII ID once at initialization
    const obstacles: ObstacleState[] = this.scenario.obstacles
      .map((o) => ({
        ...o,
        hp: o.maxHp,
        destroyed: false,
      }))
      .sort((a, b) => asciiCompare(a.id, b.id));

    const terrainZones: TerrainZoneState[] | undefined = this.isLabV6
      ? (this.scenario.terrainZones ?? []).map((z) => {
          if (z.kind === 'hazard') {
            if (z.activationTrigger) {
              return {
                ...z,
                phase: 'dormant' as const,
                phaseStartedTick: 0,
                nextPulseTick: null,
                phaseEndsTick: null,
                captureProgressTicks: 0,
                breachProgressTicks: 0,
                owner: 'none' as const,
              };
            }
            const initDelay = z.initialDelayTicks ?? 0;
            const tele = z.telegraphTicks ?? 0;
            const actDur = z.activeDurationTicks ?? 100;
            if (initDelay > 0) {
              return {
                ...z,
                phase: 'idle' as const,
                phaseStartedTick: 0,
                nextPulseTick: null,
                phaseEndsTick: initDelay,
                captureProgressTicks: 0,
                breachProgressTicks: 0,
                owner: 'none' as const,
              };
            }
            if (tele > 0) {
              return {
                ...z,
                phase: 'telegraph' as const,
                phaseStartedTick: 0,
                nextPulseTick: null,
                phaseEndsTick: tele,
                captureProgressTicks: 0,
                breachProgressTicks: 0,
                owner: 'none' as const,
              };
            }
            return {
              ...z,
              phase: 'active' as const,
              phaseStartedTick: 0,
              nextPulseTick: 1,
              phaseEndsTick: actDur,
              captureProgressTicks: 0,
              breachProgressTicks: 0,
              owner: 'none' as const,
            };
          }
          return {
            ...z,
            phase: 'idle' as const,
            phaseStartedTick: 0,
            nextPulseTick: null,
            phaseEndsTick: null,
            captureProgressTicks: 0,
            breachProgressTicks: 0,
            owner: 'none' as const,
          };
        })
      : undefined;

    const waves: WaveRuntimeState[] | undefined = this.isLabV6
      ? (this.scenario.waves ?? []).map((w) => ({
          id: w.id,
          label: w.label ?? w.id,
          status: 'pending' as const,
          triggeredTick: null,
          spawnTick: null,
          trigger: JSON.parse(JSON.stringify(w.trigger)) as WaveTriggerConfig,
          telegraphTicks: w.telegraphTicks ?? 0,
          expectedSpawnTick: w.trigger.kind === 'tick' ? w.trigger.atTick + (w.telegraphTicks ?? 0) : null,
          spawnPoints: w.spawns.map((s) => ({ id: s.id, unit: s.unit, x: s.x, z: s.z })),
        }))
      : undefined;

    this.state = {
      tick: 0,
      result: 'running',
      teamAutoMode: Boolean(this.initialOptions.teamAutoMode),
      units,
      obstacles,
      nextActionId: 1,
      nextEventId: 1,
      nextCommandSequence: 1,
      nextProjectileId: 1,
      nextZoneId: 1,
      projectiles: [],
      activeZones: [],
      options: {
        disableSkills: Boolean(this.initialOptions.disableSkills),
        ...(this.initialOptions.teamAutoMode ? { teamAutoMode: true } : {}),
      },
      metrics: {
        units: Object.assign({}, unitMetrics),
        acceptedCommands: 0,
        manualMovementCommands: 0,
        manualSkillCommands: 0,
        obstaclesDestroyed: 0,
        ...(this.isLabV6 ? { hazardHits: 0, wavesSpawned: 0 } : {}),
      },
      ...(this.isLabV6
        ? {
            terrainZones,
            dynamicHazards: [],
            nextDynamicHazardId: 1,
            waves,
          }
        : {}),
    };
    if (this.isLabV6) {
      this.state.objectiveState = this.evaluateObjectiveTree(this.scenario.objective, 0);
    }
    this.allEvents = [];
    this.recordedCommands = [];
    this.invalidateForecastCache();

    // Establish initial target readouts cleanly without emitting target_changed events
    this.refreshTargetsAndAggro(0, null, false);
  }

  getState(): Readonly<CombatState> {
    // F-43: Deep-freeze returned detached snapshot
    return deepFreeze(cloneCombatState(this.state));
  }

  getAllEvents(): ReadonlyArray<CombatEvent> {
    return this.allEvents.map(cloneEvent);
  }

  private unitById(id: string): UnitState | undefined {
    return this.state.units.find((u) => u.id === id);
  }

  private emit(
    tick: number,
    type: CombatEvent['type'],
    draft: Parameters<typeof createCombatEvent>[3],
    collector: CombatEvent[] | null
  ): CombatEvent {
    const ev = createCombatEvent(this.state, tick, type, draft);
    this.allEvents.push(ev);
    if (collector) collector.push(cloneEvent(ev));
    return ev;
  }

  private reject(code: CommandError, message: string): CommandResult {
    return {
      ok: false,
      tick: this.state.tick,
      sequence: null,
      code,
      message,
      events: [],
    };
  }

  // ==================== COMMAND VALIDATION & ISSUE ====================

  private validateCast(
    actor: UnitState,
    slot: Slot,
    target: CommandTarget,
    isEnemy: boolean
  ):
    | {
        ok: true;
        skillId: string;
        skill: SkillConfig;
        reorientAegis: boolean;
        targetUnit: UnitState | null;
        targetPos: Vec2 | null;
        trajectory: TrajectoryResult;
      }
    | { ok: false; code: CommandError; message: string } {
    if (this.state.result !== 'running') {
      return { ok: false, code: 'BATTLE_ENDED', message: 'Battle has already ended' };
    }
    if (!actor.alive) {
      return { ok: false, code: 'ACTOR_DEAD', message: `Actor "${actor.id}" is dead` };
    }
    if (isUnitBrokenAt(actor, this.state.tick)) {
      return { ok: false, code: 'ACTOR_BROKEN', message: `Actor "${actor.id}" is broken` };
    }
    if (!isEnemy && this.state.options.disableSkills) {
      return { ok: false, code: 'SKILLS_DISABLED', message: 'Allied skills are disabled' };
    }
    const uCfg = this.tuning.units[actor.unit];
    const skillId = Object.hasOwn(uCfg.skills, slot) ? uCfg.skills[slot] : undefined;
    const skill = skillId && Object.hasOwn(this.tuning.skills, skillId) ? this.tuning.skills[skillId] : undefined;
    if (!skillId || !skill) {
      return { ok: false, code: 'UNKNOWN_SKILL', message: `Unknown skill slot "${slot}"` };
    }

    // 6. Directional Aegis Bulwark (fresh activation OR re-orient while active)
    if (skill.kind === 'aegis') {
      let aimPos: Vec2;
      if (target.kind === 'point') {
        if (!Number.isSafeInteger(target.pos.x) || !Number.isSafeInteger(target.pos.z) || !isPointInArena(target.pos, this.arena)) {
          return { ok: false, code: 'INVALID_POINT', message: 'Target point is outside arena bounds' };
        }
        aimPos = { x: target.pos.x, z: target.pos.z };
      } else if (target.kind === 'self') {
        aimPos = { x: actor.body.x, z: actor.body.z };
      } else {
        return { ok: false, code: 'INVALID_TARGET', message: 'Aegis Bulwark requires a direction point or self target' };
      }

      const isReorient = actor.actions.aura !== null;
      if (this.state.tick < actor.readyTicks[slot]) {
        return {
          ok: false,
          code: 'COOLDOWN',
          message: `Skill "${skill.displayName}" is on cooldown (${actor.readyTicks[slot] - this.state.tick} ticks remaining)`,
        };
      }
      const neededEnergy = isReorient ? (skill.reorientEnergy ?? 6) : skill.energy;
      if (actor.resources.energy < neededEnergy) {
        return {
          ok: false,
          code: 'NO_ENERGY',
          message: `Insufficient Energy (${actor.resources.energy}/${neededEnergy})`,
        };
      }
      return {
        ok: true,
        skillId,
        skill,
        reorientAegis: isReorient,
        targetUnit: null,
        targetPos: aimPos,
        trajectory: 'clear',
      };
    }

    // 7. Required lane is free
    const laneOccupied = actor.actions.foreground !== null;
    if (laneOccupied) {
      return { ok: false, code: 'BUSY', message: `Actor "${actor.id}" is busy in that action lane` };
    }

    // 8. Cooldown ready
    if (this.state.tick < actor.readyTicks[slot]) {
      return {
        ok: false,
        code: 'COOLDOWN',
        message: `Skill "${skill.displayName}" is on cooldown (${actor.readyTicks[slot] - this.state.tick} ticks remaining)`,
      };
    }

    // 9. Sufficient Energy
    if (actor.resources.energy < skill.energy) {
      return {
        ok: false,
        code: 'NO_ENERGY',
        message: `Insufficient Energy (${actor.resources.energy}/${skill.energy})`,
      };
    }

    // 10–14. Target legality, alive, range, trajectory, dash direction
    if (skill.target === 'self') {
      if (target.kind !== 'self') {
        return { ok: false, code: 'INVALID_TARGET', message: `Skill "${skill.displayName}" requires self target` };
      }
      return {
        ok: true,
        skillId,
        skill,
        reorientAegis: false,
        targetUnit: null,
        targetPos: { x: actor.body.x, z: actor.body.z },
        trajectory: 'none',
      };
    }

    if (skill.target === 'enemy' || skill.target === 'ally') {
      if (target.kind !== 'unit') {
        return { ok: false, code: 'INVALID_TARGET', message: `Skill "${skill.displayName}" requires a unit target` };
      }
      const tgt = this.unitById(target.id);
      if (!tgt) {
        return { ok: false, code: 'INVALID_TARGET', message: `Unknown target "${target.id}"` };
      }
      const expectedTeam = skill.target === 'ally' ? actor.team : actor.team === 'ally' ? 'enemy' : 'ally';
      if (tgt.team !== expectedTeam) {
        return { ok: false, code: 'INVALID_TARGET', message: `Target "${tgt.id}" has invalid faction` };
      }
      if (!tgt.alive) {
        return { ok: false, code: 'TARGET_DEAD', message: `Target "${tgt.id}" is dead` };
      }
      const acqRange = getSkillAcquisitionRange(skill);
      if (!isUnitInRange(actor.body, tgt.body, acqRange)) {
        return { ok: false, code: 'OUT_OF_RANGE', message: `Target "${tgt.id}" is out of range` };
      }
      if (
        this.isLabV6 &&
        (skill.delivery.type === 'lunge' || skill.delivery.type === 'swing') &&
        Math.abs((actor.elevationMm ?? 0) - (tgt.elevationMm ?? 0)) > this.maxMeleeElevationDiffMm!
      ) {
        return { ok: false, code: 'OUT_OF_RANGE', message: `Target "${tgt.id}" elevation exceeds melee reach` };
      }
      if (skill.delivery.type === 'lunge') {
        if (!hasGroundLOS(actor.body, tgt.body, this.state.obstacles)) {
          return { ok: false, code: 'BLOCKED', message: `Trajectory to "${tgt.id}" is blocked` };
        }
        return {
          ok: true,
          skillId,
          skill,
          reorientAegis: false,
          targetUnit: tgt,
          targetPos: { x: tgt.body.x, z: tgt.body.z },
          trajectory: 'clear',
        };
      }
      if (skill.delivery.type === 'direct') {
        // §6.1 Direct manual shots are legal even when intercepted by terrain or another body
        const del = skill.delivery;
        const trace = traceProjectileStatic(
          {
            actorId: actor.id,
            team: actor.team,
            type: 'direct',
            filter: del.filter,
            startXZ: { x: actor.body.x, z: actor.body.z },
            aim: { x: tgt.body.x, z: tgt.body.z },
            actorRadius: actor.body.radius,
            range: skill.range,
            speedMmPerTick: del.speedMmPerTick,
            radius: del.radius,
            splashRadius: del.splashRadius,
            canDamageObstacles: del.obstacleDamage > 0,
            ...(actor.elevationMm || tgt.elevationMm
              ? { elevationMm: actor.elevationMm ?? 0, aimElevationMm: tgt.elevationMm ?? 0 }
              : {}),
            ...(this.terrainElevationRefs
              ? { platforms: this.terrainElevationRefs.platforms, ramps: this.terrainElevationRefs.ramps }
              : {}),
          },
          this.arena,
          this.state.obstacles,
          this.state.units,
          this.tuning
        );
        return {
          ok: true,
          skillId,
          skill,
          reorientAegis: false,
          targetUnit: tgt,
          targetPos: { x: tgt.body.x, z: tgt.body.z },
          trajectory: trace.trajectory,
        };
      }
      return {
        ok: true,
        skillId,
        skill,
        reorientAegis: false,
        targetUnit: tgt,
        targetPos: { x: tgt.body.x, z: tgt.body.z },
        trajectory: 'clear',
      };
    }

    if (skill.target === 'direction') {
      let pt: Vec2 | null = null;
      let targetUnit: UnitState | null = null;
      if (target.kind === 'point') {
        if (!Number.isSafeInteger(target.pos.x) || !Number.isSafeInteger(target.pos.z) || !isPointInArena(target.pos, this.arena)) {
          return { ok: false, code: 'INVALID_POINT', message: 'Target point is outside arena bounds' };
        }
        pt = { x: target.pos.x, z: target.pos.z };
      } else if (target.kind === 'unit') {
        const tgt = this.unitById(target.id);
        if (!tgt) return { ok: false, code: 'INVALID_TARGET', message: `Unknown target "${target.id}"` };
        if (!tgt.alive) return { ok: false, code: 'TARGET_DEAD', message: `Target "${target.id}" is dead` };
        targetUnit = tgt;
        pt = { x: tgt.body.x, z: tgt.body.z };
      } else {
        return { ok: false, code: 'INVALID_TARGET', message: `Skill "${skill.displayName}" requires a direction point or unit` };
      }
      if (pt.x === actor.body.x && pt.z === actor.body.z) {
        return { ok: false, code: 'ZERO_DIRECTION', message: 'Direction target must differ from caster position' };
      }
      return {
        ok: true,
        skillId,
        skill,
        reorientAegis: false,
        targetUnit,
        targetPos: pt,
        trajectory: 'clear',
      };
    }

    if (skill.target === 'point') {
      if (target.kind !== 'point') {
        return { ok: false, code: 'INVALID_TARGET', message: `Skill "${skill.displayName}" requires a ground point` };
      }
      const pt = target.pos;
      if (!Number.isSafeInteger(pt.x) || !Number.isSafeInteger(pt.z) || !isPointInArena(pt, this.arena)) {
        return { ok: false, code: 'INVALID_POINT', message: 'Target point is outside arena bounds' };
      }
      if (skill.kind === 'dash') {
        const maxDisp = skill.maxDisplacement ?? skill.range;
        if (distSqBig(actor.body, pt) > BigInt(maxDisp) * BigInt(maxDisp)) {
          return { ok: false, code: 'OUT_OF_RANGE', message: 'Dash destination exceeds maximum displacement' };
        }
        if (skill.trajectory === 'ground' && !hasGroundLOS(actor.body, pt, this.state.obstacles)) {
          return { ok: false, code: 'BLOCKED', message: 'Dash trajectory is blocked' };
        }
        if (pt.x === actor.body.x && pt.z === actor.body.z) {
          return { ok: false, code: 'ZERO_DIRECTION', message: 'Dash target must differ from caster position' };
        }
        return {
          ok: true,
          skillId,
          skill,
          reorientAegis: false,
          targetUnit: null,
          targetPos: { x: pt.x, z: pt.z },
          trajectory: skill.trajectory === 'none' ? 'none' : 'clear',
        };
      } else if (skill.kind === 'line') {
        if (pt.x === actor.body.x && pt.z === actor.body.z) {
          return { ok: false, code: 'ZERO_DIRECTION', message: 'Line target must differ from caster position' };
        }
        return {
          ok: true,
          skillId,
          skill,
          reorientAegis: false,
          targetUnit: null,
          targetPos: { x: pt.x, z: pt.z },
          trajectory: 'clear',
        };
      } else {
        if (!isPointInRange(actor.body, pt, skill.range)) {
          return { ok: false, code: 'OUT_OF_RANGE', message: 'Target point is out of range' };
        }
        if (skill.delivery.type === 'arc') {
          const speed = skill.delivery.speedMmPerTick;
          const arcFilter =
            skill.kind === 'areaHeal' ||
            skill.kind === 'shield' ||
            skill.kind === 'buff' ||
            skill.kind === 'cleanse'
              ? 'ally_only'
              : 'all_bodies';
          const trace = traceProjectileStatic(
            {
              actorId: actor.id,
              team: actor.team,
              type: 'arc',
              filter: arcFilter,
              startXZ: { x: actor.body.x, z: actor.body.z },
              aim: pt,
              actorRadius: actor.body.radius,
              range: skill.range,
              speedMmPerTick: speed,
              radius: 0,
              splashRadius: skill.radius ?? 0,
              canDamageObstacles: (skill.obstacleDamage ?? 0) > 0,
              ...(this.terrainElevationRefs
                ? { platforms: this.terrainElevationRefs.platforms, ramps: this.terrainElevationRefs.ramps }
                : {}),
            },
            this.arena,
            this.state.obstacles,
            this.state.units,
            this.tuning
          );
          return {
            ok: true,
            skillId,
            skill,
            reorientAegis: false,
            targetUnit: null,
            targetPos: { x: pt.x, z: pt.z },
            trajectory: trace.trajectory,
          };
        }
        return {
          ok: true,
          skillId,
          skill,
          reorientAegis: false,
          targetUnit: null,
          targetPos: { x: pt.x, z: pt.z },
          trajectory: 'clear',
        };
      }
    }

    return { ok: false, code: 'INVALID_TARGET', message: 'Unsupported target mode for manual cast' };
  }

  private validateQueuedCommandStatic(
    actor: UnitState,
    cmd: QueuableCommand
  ): { ok: true } | { ok: false; code: CommandError; message: string } {
    if (cmd.actorId !== actor.id) {
      return { ok: false, code: 'UNKNOWN_ACTOR', message: 'Queued command actor mismatch' };
    }
    if (cmd.kind === 'move') {
      if (
        !Number.isSafeInteger(cmd.pos.x) ||
        !Number.isSafeInteger(cmd.pos.z) ||
        !isPositionStaticLegal(cmd.pos, actor.body.radius, this.arena, this.state.obstacles)
      ) {
        return { ok: false, code: 'INVALID_POINT', message: 'Destination is outside bounds or inside an obstacle' };
      }
      return { ok: true };
    }
    if (cmd.kind === 'focus' || cmd.kind === 'flank' || cmd.kind === 'kite') {
      const tgt = this.unitById(cmd.targetId);
      if (!tgt || tgt.team === actor.team) {
        return { ok: false, code: 'INVALID_TARGET', message: `Invalid enemy target "${cmd.targetId}"` };
      }
      if (cmd.kind === 'kite' && (!Number.isSafeInteger(cmd.gap) || cmd.gap < 0 || cmd.gap > 100000)) {
        return { ok: false, code: 'INVALID_POINT', message: 'Invalid kite distance' };
      }
      return { ok: true };
    }
    if (cmd.kind === 'hold' || cmd.kind === 'stop') {
      return { ok: true };
    }
    if (cmd.kind === 'cast') {
      if (this.state.options.disableSkills) {
        return { ok: false, code: 'SKILLS_DISABLED', message: 'Allied skills are disabled' };
      }
      const uCfg = this.tuning.units[actor.unit];
      const skillId = Object.hasOwn(uCfg.skills, cmd.slot) ? uCfg.skills[cmd.slot] : undefined;
      const skill = skillId && Object.hasOwn(this.tuning.skills, skillId) ? this.tuning.skills[skillId] : undefined;
      if (!skill) {
        return { ok: false, code: 'UNKNOWN_SKILL', message: `Unknown skill slot "${cmd.slot}"` };
      }
      if (skill.target === 'self') {
        if (cmd.target.kind !== 'self') {
          return { ok: false, code: 'INVALID_TARGET', message: 'Skill requires self target' };
        }
      } else if (skill.target === 'enemy' || skill.target === 'ally') {
        if (cmd.target.kind !== 'unit') {
          return { ok: false, code: 'INVALID_TARGET', message: 'Skill requires unit target' };
        }
        const tgt = this.unitById(cmd.target.id);
        const expectedTeam = skill.target === 'ally' ? actor.team : 'enemy';
        if (!tgt || tgt.team !== expectedTeam) {
          return { ok: false, code: 'INVALID_TARGET', message: `Invalid target "${cmd.target.id}"` };
        }
      } else if (skill.kind === 'aegis') {
        if (cmd.target.kind === 'point') {
          if (
            !Number.isSafeInteger(cmd.target.pos.x) ||
            !Number.isSafeInteger(cmd.target.pos.z) ||
            !isPointInArena(cmd.target.pos, this.arena)
          ) {
            return { ok: false, code: 'INVALID_POINT', message: 'Target point outside arena' };
          }
        } else if (cmd.target.kind !== 'self') {
          return { ok: false, code: 'INVALID_TARGET', message: 'Aegis requires point or self target' };
        }
      } else if (skill.target === 'point' || skill.target === 'direction') {
        if (cmd.target.kind === 'point') {
          if (
            !Number.isSafeInteger(cmd.target.pos.x) ||
            !Number.isSafeInteger(cmd.target.pos.z) ||
            !isPointInArena(cmd.target.pos, this.arena)
          ) {
            return { ok: false, code: 'INVALID_POINT', message: 'Target point outside arena' };
          }
        } else if (skill.target === 'direction' && cmd.target.kind === 'unit') {
          const tgt = this.unitById(cmd.target.id);
          if (!tgt) {
            return { ok: false, code: 'INVALID_TARGET', message: `Invalid target "${cmd.target.id}"` };
          }
        } else {
          return { ok: false, code: 'INVALID_TARGET', message: 'Skill requires point target' };
        }
      } else {
        return { ok: false, code: 'INVALID_TARGET', message: 'Unsupported target mode' };
      }
      return { ok: true };
    }
    return { ok: false, code: 'SYNTAX_ERROR', message: 'Unknown command kind' };
  }

  private cancelForegroundForOrder(
    actor: UnitState,
    tick: number,
    reason: string,
    collector: CombatEvent[] | null
  ): void {
    const fg = actor.actions.foreground;
    if (!fg || fg.phase === 'recover') return;
    const skill = this.tuning.skills[fg.skillId];
    this.emit(
      tick,
      'skill_cancel',
      {
        actorId: actor.id,
        skillId: fg.skillId,
        displayName: fg.displayName,
        actionId: fg.instanceId,
        phase: fg.phase,
        reason,
      },
      collector
    );
    if (skill.recoverTicks > 0) {
      fg.phase = 'recover';
      fg.phaseStartedTick = tick;
      fg.elapsedTicks = 0;
      fg.totalTicks = skill.recoverTicks;
      fg.remainingTicks = skill.recoverTicks;
      fg.footprint = { kind: 'none' };
      fg.nextPulseTick = null;
      this.emit(
        tick,
        'phase_changed',
        {
          actorId: actor.id,
          skillId: fg.skillId,
          displayName: fg.displayName,
          actionId: fg.instanceId,
          phase: 'recover',
        },
        collector
      );
    } else {
      actor.actions.foreground = null;
      this.emit(
        tick,
        'skill_end',
        {
          actorId: actor.id,
          skillId: fg.skillId,
          displayName: fg.displayName,
          actionId: fg.instanceId,
          reason,
        },
        collector
      );
    }
  }

  private cancelAura(
    actor: UnitState,
    tick: number,
    eventType: 'skill_cancel' | 'skill_interrupt' | 'skill_end',
    reason: string,
    collector: CombatEvent[] | null
  ): void {
    const aura = actor.actions.aura;
    if (!aura) return;
    const auraSkill = this.tuning.skills[aura.skillId];
    const prevAffected = aura.footprint.kind === 'aura' ? [...aura.footprint.affectedIds] : [];
    actor.actions.aura = null;
    if (auraSkill?.kind === 'aegis') {
      actor.readyTicks.Q = Math.max(actor.readyTicks.Q, tick + auraSkill.cooldownTicks);
    }

    for (const eid of prevAffected) {
      const enemy = this.unitById(eid);
      if (enemy && enemy.forcedTargetId === actor.id) {
        enemy.forcedTargetId = null;
      }
      this.emit(
        tick,
        'taunt_exit',
        {
          actorId: actor.id,
          targetId: eid,
          skillId: aura.skillId,
          displayName: aura.displayName,
          actionId: aura.instanceId,
          reason,
        },
        collector
      );
    }

    this.emit(
      tick,
      eventType,
      {
        actorId: actor.id,
        skillId: aura.skillId,
        displayName: aura.displayName,
        actionId: aura.instanceId,
        phase: aura.phase,
        reason,
        visual: eventType === 'skill_interrupt' ? 'interrupt_flash' : null,
      },
      collector
    );
  }

  private buildInitialFootprint(
    actor: UnitState,
    skill: SkillConfig,
    targetUnit: UnitState | null,
    targetPos: Vec2 | null,
    lockedHeading: Heading | null,
    isPreview = false
  ): Footprint {
    switch (skill.kind) {
      case 'positionalMelee':
      case 'interrupt':
      case 'damage':
      case 'heal':
      case 'vulnerability':
        if (targetUnit) {
          return { kind: 'unit', targetId: targetUnit.id, range: getSkillAcquisitionRange(skill) };
        }
        if (targetPos) {
          return {
            kind: 'circle',
            center: { x: targetPos.x, z: targetPos.z },
            radius:
              skill.delivery.type === 'direct'
                ? skill.delivery.splashRadius
                : (skill.radius ?? 300),
            originRadius: 0,
          };
        }
        return { kind: 'none' };
      case 'area':
        return {
          kind: 'circle',
          center: { x: targetPos!.x, z: targetPos!.z },
          radius: skill.radius!,
          originRadius: 0,
        };
      case 'selfArea':
        return {
          kind: 'circle',
          center: { x: actor.body.x, z: actor.body.z },
          radius: skill.radius!,
          originRadius: actor.body.radius,
        };
      case 'cone': {
        const heading =
          lockedHeading ??
          (targetPos && (targetPos.x !== actor.body.x || targetPos.z !== actor.body.z)
            ? normalize({ x: targetPos.x - actor.body.x, z: targetPos.z - actor.body.z }, actor.heading)
            : actor.heading);
        return {
          kind: 'cone',
          origin: { x: actor.body.x, z: actor.body.z },
          heading: { x: heading.x, z: heading.z },
          range: skill.effectRange!,
          originRadius: actor.body.radius,
          degrees: skill.coneDegrees ?? 90,
        };
      }
      case 'line': {
        const heading =
          lockedHeading ??
          (targetPos && (targetPos.x !== actor.body.x || targetPos.z !== actor.body.z)
            ? normalize({ x: targetPos.x - actor.body.x, z: targetPos.z - actor.body.z }, actor.heading)
            : actor.heading);
        const halfW = Math.max(50, Math.floor((skill.lineWidthMm ?? 600) / 2));
        const beam = resolveLineBeamCorridor(
          actor.body,
          heading,
          skill.range,
          halfW,
          Boolean(skill.pierceCover),
          this.state.obstacles
        );
        return {
          kind: 'capsule',
          from: { x: actor.body.x, z: actor.body.z },
          to: beam.to,
          radius: halfW,
        };
      }
      case 'shield':
      case 'buff':
      case 'debuff':
      case 'pull':
      case 'cleanse':
      case 'areaHeal':
      case 'placeHazard': {
        if ((skill.radius ?? 0) > 0) {
          const center = targetPos ?? (targetUnit ? { x: targetUnit.body.x, z: targetUnit.body.z } : { x: actor.body.x, z: actor.body.z });
          return {
            kind: 'circle',
            center: { x: center.x, z: center.z },
            radius: skill.radius!,
            originRadius: skill.target === 'self' ? actor.body.radius : 0,
          };
        }
        if (targetUnit) {
          return { kind: 'unit', targetId: targetUnit.id, range: getSkillAcquisitionRange(skill) };
        }
        return {
          kind: 'circle',
          center: { x: actor.body.x, z: actor.body.z },
          radius: actor.body.radius,
          originRadius: 0,
        };
      }
      case 'dash': {
        const solid = getSolidBodiesForActor(actor, this.state.units);
        const end = predictDashEndpoint(
          actor.body,
          targetPos!,
          actor.body.radius,
          skill.dashStep!,
          skill.channelTicks!,
          this.arena,
          this.state.obstacles,
          solid,
          this.terrainContext
        );
        return {
          kind: 'capsule',
          from: { x: actor.body.x, z: actor.body.z },
          to: end,
          radius: actor.body.radius + (skill.hitRadius ?? 0),
        };
      }
      case 'aegis': {
        const heading =
          lockedHeading ??
          (targetPos && (targetPos.x !== actor.body.x || targetPos.z !== actor.body.z)
            ? normalize({ x: targetPos.x - actor.body.x, z: targetPos.z - actor.body.z }, actor.heading)
            : actor.heading);
        const affected = isPreview
          ? getPotentialTauntAffectedEnemyIds(
              actor,
              this.state.units,
              skill,
              this.state.obstacles,
              heading,
              this.maxMeleeElevationDiffMm
            )
          : getTauntAffectedEnemyIds(
              actor,
              this.state.units,
              skill,
              this.state.obstacles,
              this.maxMeleeElevationDiffMm
            );
        return {
          kind: 'aura',
          center: { x: actor.body.x, z: actor.body.z },
          radius: skill.range,
          originRadius: actor.body.radius,
          affectedIds: affected,
          heading: { x: heading.x, z: heading.z },
          shieldRadius: skill.shieldRadius ?? 1150,
          pulseRange: skill.pulseRange ?? 2800,
          degrees: 120,
        };
      }
    }
  }

  private startSkillAction(
    actor: UnitState,
    slot: Slot,
    skillId: string,
    skill: SkillConfig,
    targetUnit: UnitState | null,
    targetPos: Vec2 | null,
    lockedHeading: Heading | null,
    tick: number,
    collector: CombatEvent[] | null
  ): ActionState {
    const instanceId = this.state.nextActionId++;
    actor.resources.energy -= skill.energy;
    actor.readyTicks[slot] =
      skill.kind === 'aegis'
        ? tick + (skill.reorientCooldownTicks ?? 30)
        : tick + skill.cooldownTicks;
    actor.chaseTicks = 0;
    actor.relentlessActive = false;

    const uMetrics = this.state.metrics.units[actor.id];
    uMetrics.skillStarts += 1;
    uMetrics.energySpent += skill.energy;

    // F-06 & §5.1: Lock heading for dashes (both Ren E and Hound Q), cones, lines, and zero-cast lunges (C = S)
    let effectiveLockedHeading = lockedHeading;
    let effectiveTargetPos = targetPos;
    if (!effectiveLockedHeading && (skill.kind === 'dash' || skill.kind === 'cone' || skill.kind === 'line') && targetPos) {
      effectiveLockedHeading = normalize(
        { x: targetPos.x - actor.body.x, z: targetPos.z - actor.body.z },
        actor.heading
      );
    }
    if (skill.delivery.type === 'lunge' && skill.castTicks === 0) {
      const lungePt = targetUnit ? { x: targetUnit.body.x, z: targetUnit.body.z } : targetPos;
      if (lungePt) {
        effectiveTargetPos = { x: lungePt.x, z: lungePt.z };
        effectiveLockedHeading = normalize(
          { x: lungePt.x - actor.body.x, z: lungePt.z - actor.body.z },
          actor.heading
        );
      }
    }

    if (effectiveLockedHeading) {
      actor.heading = { x: effectiveLockedHeading.x, z: effectiveLockedHeading.z };
    } else if (
      (skill.target === 'enemy' || skill.target === 'ally') &&
      targetUnit &&
      targetUnit.id !== actor.id
    ) {
      actor.heading = normalize(
        { x: targetUnit.body.x - actor.body.x, z: targetUnit.body.z - actor.body.z },
        actor.heading
      );
    } else if (targetPos && (targetPos.x !== actor.body.x || targetPos.z !== actor.body.z)) {
      actor.heading = normalize(
        { x: targetPos.x - actor.body.x, z: targetPos.z - actor.body.z },
        actor.heading
      );
    }

    if (skill.kind === 'aegis') {
      const aegisHeading =
        effectiveLockedHeading ??
        (effectiveTargetPos && (effectiveTargetPos.x !== actor.body.x || effectiveTargetPos.z !== actor.body.z)
          ? normalize(
              { x: effectiveTargetPos.x - actor.body.x, z: effectiveTargetPos.z - actor.body.z },
              actor.heading
            )
          : { x: actor.heading.x, z: actor.heading.z });
      actor.heading = { x: aegisHeading.x, z: aegisHeading.z };

      const duration = skill.channelTicks ?? 160;
      const interval = skill.pulseIntervalTicks ?? 40;
      const action: ActionState = {
        instanceId,
        skillId,
        displayName: skill.displayName,
        phase: 'channel',
        startedTick: tick,
        phaseStartedTick: tick,
        elapsedTicks: 0,
        totalTicks: duration,
        remainingTicks: duration,
        targetId: null,
        targetPos: { x: actor.body.x, z: actor.body.z },
        lockedHeading: { x: aegisHeading.x, z: aegisHeading.z },
        footprint: {
          kind: 'aura',
          center: { x: actor.body.x, z: actor.body.z },
          radius: skill.range,
          originRadius: actor.body.radius,
          affectedIds: [],
          heading: { x: aegisHeading.x, z: aegisHeading.z },
          shieldRadius: skill.shieldRadius ?? 1150,
          pulseRange: skill.pulseRange ?? 2800,
          degrees: 120,
        },
        nextPulseTick: tick + interval,
        pulsesCompleted: 0,
        hitIds: [],
        dashStopped: false,
        castPushbackHits: 0,
        castPushbackTotal: 0,
      };
      actor.actions.aura = action;

      // 360° initial taunt activation burst (+100 threat), plus directional 120° sustained cone membership
      const activationAffected = getAegisActivationAffectedEnemyIds(
        actor,
        this.state.units,
        skill,
        this.state.obstacles,
        this.maxMeleeElevationDiffMm
      );
      const coneAffected = getTauntAffectedEnemyIds(
        actor,
        this.state.units,
        skill,
        this.state.obstacles,
        this.maxMeleeElevationDiffMm
      );
      action.footprint = {
        kind: 'aura',
        center: { x: actor.body.x, z: actor.body.z },
        radius: skill.range,
        originRadius: actor.body.radius,
        affectedIds: coneAffected,
        heading: { x: aegisHeading.x, z: aegisHeading.z },
        shieldRadius: skill.shieldRadius ?? 1150,
        pulseRange: skill.pulseRange ?? 2800,
        degrees: 120,
      };

      this.emit(
        tick,
        'energy_spent',
        {
          actorId: actor.id,
          skillId,
          displayName: skill.displayName,
          actionId: instanceId,
          amount: skill.energy,
          energyAfter: actor.resources.energy,
        },
        collector
      );
      this.emit(
        tick,
        'skill_start',
        {
          actorId: actor.id,
          skillId,
          displayName: skill.displayName,
          actionId: instanceId,
          phase: 'channel',
          from: unitCenter3(actor),
          footprint: action.footprint,
          visual: 'taunt_ring',
          relatedIds: activationAffected,
        },
        collector
      );

      for (const eid of activationAffected) {
        const enemy = this.unitById(eid)!;
        enemy.threat[actor.id] = (enemy.threat[actor.id] ?? 0) + (skill.activationThreat ?? 100);
        if (coneAffected.includes(eid)) {
          enemy.forcedTargetId = actor.id;
          const prevTarget = enemy.targetId;
          enemy.targetId = actor.id;
          this.emit(
            tick,
            'taunt_enter',
            {
              actorId: actor.id,
              targetId: eid,
              skillId,
              displayName: skill.displayName,
              actionId: instanceId,
              amount: skill.activationThreat ?? 100,
            },
            collector
          );
          if (prevTarget !== actor.id) {
            this.emit(
              tick,
              'target_changed',
              { actorId: enemy.id, targetId: actor.id, reason: 'taunt' },
              collector
            );
          }
        }
      }
      return action;
    }

    const startPhase: 'cast' | 'channel' = skill.castTicks > 0 ? 'cast' : 'channel';
    const totalTicks = startPhase === 'cast' ? skill.castTicks : skill.channelTicks!;
    const nextPulseTick =
      startPhase === 'channel' && skill.pulseTicks.length > 0 ? skill.pulseTicks[0] : null;
    const fp = this.buildInitialFootprint(actor, skill, targetUnit, effectiveTargetPos, effectiveLockedHeading, false);

    const action: ActionState = {
      instanceId,
      skillId,
      displayName: skill.displayName,
      phase: startPhase,
      startedTick: tick,
      phaseStartedTick: tick,
      elapsedTicks: 0,
      totalTicks,
      remainingTicks: totalTicks,
      targetId: targetUnit ? targetUnit.id : null,
      targetPos: effectiveTargetPos ? { x: effectiveTargetPos.x, z: effectiveTargetPos.z } : null,
      lockedHeading: effectiveLockedHeading ? { x: effectiveLockedHeading.x, z: effectiveLockedHeading.z } : null,
      footprint: fp,
      nextPulseTick,
      pulsesCompleted: 0,
      hitIds: [],
      dashStopped: false,
      castPushbackHits: 0,
      castPushbackTotal: 0,
    };
    actor.actions.foreground = action;

    this.emit(
      tick,
      'energy_spent',
      {
        actorId: actor.id,
        skillId,
        displayName: skill.displayName,
        actionId: instanceId,
        amount: skill.energy,
        energyAfter: actor.resources.energy,
      },
      collector
    );
    this.emit(
      tick,
      'skill_start',
      {
        actorId: actor.id,
        targetId: action.targetId,
        skillId,
        displayName: skill.displayName,
        actionId: instanceId,
        phase: startPhase,
        from: unitCenter3(actor),
        to: targetPos ? { x: targetPos.x, y: targetUnit ? targetUnit.body.height : 0, z: targetPos.z } : null,
        footprint: fp,
      },
      collector
    );
    return action;
  }

  private executeImmediateQueuable(
    actor: UnitState,
    cmd: QueuableCommand,
    tick: number,
    isFromQueue: boolean,
    collector: CombatEvent[] | null
  ): { ok: true } | { ok: false; code: CommandError; message: string } {
    if (cmd.kind === 'move') {
      if (
        !Number.isSafeInteger(cmd.pos.x) ||
        !Number.isSafeInteger(cmd.pos.z) ||
        !isPositionStaticLegal(cmd.pos, actor.body.radius, this.arena, this.state.obstacles)
      ) {
        return { ok: false, code: 'INVALID_POINT', message: 'Destination is outside bounds or inside an obstacle' };
      }
      if (!isFromQueue) actor.queue = [];
      this.cancelForegroundForOrder(actor, tick, 'manual_move', collector);
      actor.movement = { kind: 'move', destination: { x: cmd.pos.x, z: cmd.pos.z } };
      actor.blockedTicks = 0;
      this.emit(
        tick,
        'order_started',
        { actorId: actor.id, to: { x: cmd.pos.x, y: 0, z: cmd.pos.z }, reason: 'move' },
        collector
      );
      return { ok: true };
    }

    if (cmd.kind === 'focus') {
      const tgt = this.unitById(cmd.targetId);
      if (!tgt || tgt.team === actor.team) {
        return { ok: false, code: 'INVALID_TARGET', message: `Invalid enemy target "${cmd.targetId}"` };
      }
      if (!tgt.alive) {
        return { ok: false, code: 'TARGET_DEAD', message: `Target "${cmd.targetId}" is dead` };
      }
      if (!isFromQueue) actor.queue = [];
      this.cancelForegroundForOrder(actor, tick, 'manual_focus', collector);
      actor.movement = { kind: 'focus', targetId: tgt.id };
      actor.blockedTicks = 0;
      this.emit(
        tick,
        'order_started',
        { actorId: actor.id, targetId: tgt.id, reason: 'focus' },
        collector
      );
      return { ok: true };
    }

    if (cmd.kind === 'flank') {
      const tgt = this.unitById(cmd.targetId);
      if (!tgt || tgt.team === actor.team) {
        return { ok: false, code: 'INVALID_TARGET', message: `Invalid enemy target "${cmd.targetId}"` };
      }
      if (!tgt.alive) {
        return { ok: false, code: 'TARGET_DEAD', message: `Target "${cmd.targetId}" is dead` };
      }
      const solid = getSolidBodiesForActor(actor, this.state.units);
      const flankRes = computeFlankDestination(
        actor,
        tgt,
        this.arena,
        this.state.obstacles,
        solid,
        this.tuning.constants.navigationClearance,
        this.terrainContext
      );
      if (!flankRes) {
        return { ok: false, code: 'NO_FLANK_POSITION', message: `No legal reachable flank position behind "${tgt.id}"` };
      }
      if (!isFromQueue) actor.queue = [];
      this.cancelForegroundForOrder(actor, tick, 'manual_flank', collector);
      actor.movement = { kind: 'flank', targetId: tgt.id, destination: flankRes.destination };
      actor.blockedTicks = 0;
      this.emit(
        tick,
        'order_started',
        {
          actorId: actor.id,
          targetId: tgt.id,
          to: { x: flankRes.destination.x, y: 0, z: flankRes.destination.z },
          reason: 'flank',
        },
        collector
      );
      return { ok: true };
    }

    if (cmd.kind === 'kite') {
      const tgt = this.unitById(cmd.targetId);
      if (!tgt || tgt.team === actor.team) {
        return { ok: false, code: 'INVALID_TARGET', message: `Invalid enemy target "${cmd.targetId}"` };
      }
      if (!tgt.alive) {
        return { ok: false, code: 'TARGET_DEAD', message: `Target "${cmd.targetId}" is dead` };
      }
      if (!Number.isSafeInteger(cmd.gap) || cmd.gap < 0 || cmd.gap > 100000) {
        return { ok: false, code: 'INVALID_POINT', message: 'Invalid kite distance' };
      }
      if (!isFromQueue) actor.queue = [];
      this.cancelForegroundForOrder(actor, tick, 'manual_kite', collector);
      actor.movement = { kind: 'kite', targetId: tgt.id, gap: cmd.gap };
      actor.blockedTicks = 0;
      this.emit(
        tick,
        'order_started',
        { actorId: actor.id, targetId: tgt.id, amount: cmd.gap, reason: 'kite' },
        collector
      );
      return { ok: true };
    }

    if (cmd.kind === 'hold') {
      if (!isFromQueue) actor.queue = [];
      this.cancelForegroundForOrder(actor, tick, 'manual_hold', collector);
      actor.movement = { kind: 'hold' };
      actor.blockedTicks = 0;
      this.emit(tick, 'order_started', { actorId: actor.id, reason: 'hold' }, collector);
      return { ok: true };
    }

    if (cmd.kind === 'stop') {
      actor.queue = [];
      this.cancelForegroundForOrder(actor, tick, 'stop', collector);
      if (actor.actions.aura) {
        this.cancelAura(actor, tick, 'skill_cancel', 'stop', collector);
      }
      actor.movement = { kind: 'hold' };
      actor.blockedTicks = 0;
      this.emit(tick, 'order_started', { actorId: actor.id, reason: 'stop' }, collector);
      return { ok: true };
    }

    if (cmd.kind === 'cast') {
      const v = this.validateCast(actor, cmd.slot, cmd.target, false);
      if (!v.ok) return v;
      if (v.reorientAegis && actor.actions.aura) {
        const aura = actor.actions.aura;
        const reEn = v.skill.reorientEnergy ?? 6;
        const reCd = v.skill.reorientCooldownTicks ?? 30;
        actor.resources.energy -= reEn;
        actor.readyTicks[cmd.slot] = tick + reCd;
        this.state.metrics.units[actor.id].energySpent += reEn;
        const newH =
          v.targetPos && (v.targetPos.x !== actor.body.x || v.targetPos.z !== actor.body.z)
            ? normalize({ x: v.targetPos.x - actor.body.x, z: v.targetPos.z - actor.body.z }, actor.heading)
            : { x: actor.heading.x, z: actor.heading.z };
        aura.lockedHeading = { x: newH.x, z: newH.z };
        actor.heading = { x: newH.x, z: newH.z };
        if (aura.footprint.kind === 'aura') {
          aura.footprint.heading = { x: newH.x, z: newH.z };
        }
        this.emit(
          tick,
          'energy_spent',
          {
            actorId: actor.id,
            skillId: v.skillId,
            displayName: v.skill.displayName,
            actionId: aura.instanceId,
            amount: reEn,
            energyAfter: actor.resources.energy,
          },
          collector
        );
        this.emit(
          tick,
          'aegis_reorient',
          {
            actorId: actor.id,
            skillId: v.skillId,
            displayName: v.skill.displayName,
            actionId: aura.instanceId,
            from: unitCenter3(actor),
            footprint: aura.footprint,
            visual: 'taunt_ring',
          },
          collector
        );
        this.refreshTauntMembership(tick, collector);
        return { ok: true };
      }
      if (!isFromQueue && v.skill.kind !== 'aegis') {
        actor.queue = [];
      }
      this.startSkillAction(
        actor,
        cmd.slot,
        v.skillId,
        v.skill,
        v.targetUnit,
        v.targetPos,
        null,
        tick,
        collector
      );
      return { ok: true };
    }

    return { ok: false, code: 'SYNTAX_ERROR', message: 'Unsupported command' };
  }

  issue(rawCommand: CombatCommand): CommandResult {
    // F-13: Defensive runtime validation before cloning/accessing nested fields
    const shapeErr = validateCombatCommandShape(rawCommand, '', this.state.tick, true);
    if (shapeErr) {
      return this.reject('SYNTAX_ERROR', `Malformed command at ${shapeErr.mismatchPath}`);
    }

    const cmd = cloneCommand(rawCommand);
    if (this.state.result !== 'running') {
      return this.reject('BATTLE_ENDED', 'Battle has already ended');
    }

    const tick = this.state.tick;
    const events: CombatEvent[] = [];

    if (cmd.kind === 'set_team_auto') {
      const seq = this.state.nextCommandSequence++;
      this.recordedCommands.push({ tick, sequence: seq, command: cmd });
      this.state.metrics.acceptedCommands += 1;
      this.state.teamAutoMode = cmd.enabled;
      this.emit(tick, 'command', { reason: cmd.enabled ? 'team_auto_on' : 'team_auto_off' }, events);
      this.emit(tick, 'team_auto_changed', { reason: cmd.enabled ? 'on' : 'off' }, events);
      this.invalidateForecastCache();
      return { ok: true, tick, sequence: seq, code: null, message: 'OK', events };
    }

    const actor = this.unitById(cmd.actorId);
    if (!actor) {
      return this.reject('UNKNOWN_ACTOR', `Unknown actor "${cmd.actorId}"`);
    }
    if (actor.team !== 'ally' || actor.aiControlled) {
      return this.reject('NOT_CONTROLLABLE', `Actor "${cmd.actorId}" is not player-controllable`);
    }
    if (!actor.alive) {
      return this.reject('ACTOR_DEAD', `Actor "${cmd.actorId}" is dead`);
    }

    if (cmd.kind === 'set_tactic') {
      if (!Object.hasOwn(this.tuning.tactics, cmd.tacticId)) {
        return this.reject('UNKNOWN_TACTIC', `Unknown tactic "${cmd.tacticId}"`);
      }
      const seq = this.state.nextCommandSequence++;
      this.recordedCommands.push({ tick, sequence: seq, command: cmd });
      this.state.metrics.acceptedCommands += 1;
      actor.tacticId = cmd.tacticId;
      this.emit(tick, 'command', { actorId: actor.id, reason: `tactic_${cmd.tacticId}` }, events);
      this.emit(tick, 'tactic_changed', { actorId: actor.id, reason: cmd.tacticId }, events);
      this.invalidateForecastCache();
      return { ok: true, tick, sequence: seq, code: null, message: 'OK', events };
    }

    if (cmd.kind === 'cancel') {
      if (cmd.lane === 'foreground') {
        if (!actor.actions.foreground || actor.actions.foreground.phase === 'recover') {
          return this.reject('NOT_ACTIVE', 'No cancelable foreground cast or channel is active');
        }
        const seq = this.state.nextCommandSequence++;
        this.recordedCommands.push({ tick, sequence: seq, command: cmd });
        this.state.metrics.acceptedCommands += 1;
        this.emit(tick, 'command', { actorId: actor.id, reason: 'cancel_foreground' }, events);
        this.cancelForegroundForOrder(actor, tick, 'manual_cancel', events);
        this.refreshTargetsAndAggro(tick, events, true);
        this.invalidateForecastCache();
        return { ok: true, tick, sequence: seq, code: null, message: 'OK', events };
      }
      if (cmd.lane === 'aura') {
        if (!actor.actions.aura) {
          return this.reject('NOT_ACTIVE', 'No active aura channel to cancel');
        }
        const seq = this.state.nextCommandSequence++;
        this.recordedCommands.push({ tick, sequence: seq, command: cmd });
        this.state.metrics.acceptedCommands += 1;
        this.emit(tick, 'command', { actorId: actor.id, reason: 'cancel_aura' }, events);
        this.cancelAura(actor, tick, 'skill_cancel', 'manual_cancel', events);
        this.refreshTargetsAndAggro(tick, events, true);
        this.invalidateForecastCache();
        return { ok: true, tick, sequence: seq, code: null, message: 'OK', events };
      }
      if (cmd.lane === 'queue') {
        if (actor.queue.length === 0) {
          return this.reject('NOT_ACTIVE', 'Queue is already empty');
        }
        const seq = this.state.nextCommandSequence++;
        this.recordedCommands.push({ tick, sequence: seq, command: cmd });
        this.state.metrics.acceptedCommands += 1;
        this.emit(tick, 'command', { actorId: actor.id, reason: 'cancel_queue' }, events);
        actor.queue = [];
        this.invalidateForecastCache();
        return { ok: true, tick, sequence: seq, code: null, message: 'OK', events };
      }
      return this.reject('SYNTAX_ERROR', 'Invalid cancel lane');
    }

    if (isUnitBrokenAt(actor, tick)) {
      return this.reject('ACTOR_BROKEN', `Actor "${actor.id}" is broken`);
    }

    if (cmd.kind === 'queue') {
      if (actor.queue.length >= this.tuning.constants.maxQueue) {
        return this.reject('QUEUE_FULL', `Queue limit (${this.tuning.constants.maxQueue}) reached`);
      }
      const st = this.validateQueuedCommandStatic(actor, cmd.command);
      if (!st.ok) return this.reject(st.code, st.message);

      const seq = this.state.nextCommandSequence++;
      this.recordedCommands.push({ tick, sequence: seq, command: cmd });
      this.state.metrics.acceptedCommands += 1;
      if (cmd.command.kind === 'cast') {
        this.state.metrics.manualSkillCommands += 1;
      } else {
        this.state.metrics.manualMovementCommands += 1;
      }
      this.emit(tick, 'command', { actorId: actor.id, reason: `queue_${cmd.command.kind}` }, events);
      actor.queue.push(cloneCommand(cmd.command));
      if (this.state.teamAutoMode) {
        actor.manualOverrideUntilTick = tick + 50;
      }
      return { ok: true, tick, sequence: seq, code: null, message: 'OK', events };
    }

    // Immediate queuable command: pre-validate before mutating any counter/event
    if (cmd.kind === 'cast') {
      const v = this.validateCast(actor, cmd.slot, cmd.target, false);
      if (!v.ok) return this.reject(v.code, v.message);
    } else if (cmd.kind === 'move') {
      if (
        !Number.isSafeInteger(cmd.pos.x) ||
        !Number.isSafeInteger(cmd.pos.z) ||
        !isPositionStaticLegal(cmd.pos, actor.body.radius, this.arena, this.state.obstacles)
      ) {
        return this.reject('INVALID_POINT', 'Destination is outside bounds or inside an obstacle');
      }
    } else if (cmd.kind === 'focus' || cmd.kind === 'flank' || cmd.kind === 'kite') {
      const tgt = this.unitById(cmd.targetId);
      if (!tgt || tgt.team === actor.team) {
        return this.reject('INVALID_TARGET', `Invalid enemy target "${cmd.targetId}"`);
      }
      if (!tgt.alive) {
        return this.reject('TARGET_DEAD', `Target "${cmd.targetId}" is dead`);
      }
      if (cmd.kind === 'kite' && (!Number.isSafeInteger(cmd.gap) || cmd.gap < 0 || cmd.gap > 100000)) {
        return this.reject('INVALID_POINT', 'Invalid kite distance');
      }
      if (cmd.kind === 'flank') {
        const solid = getSolidBodiesForActor(actor, this.state.units);
        const flankRes = computeFlankDestination(
          actor,
          tgt,
          this.arena,
          this.state.obstacles,
          solid,
          this.tuning.constants.navigationClearance,
          this.terrainContext
        );
        if (!flankRes) {
          return this.reject('NO_FLANK_POSITION', `No legal reachable flank position behind "${tgt.id}"`);
        }
      }
    }

    const seq = this.state.nextCommandSequence++;
    this.recordedCommands.push({ tick, sequence: seq, command: cmd });
    this.state.metrics.acceptedCommands += 1;
    if (cmd.kind === 'cast') {
      this.state.metrics.manualSkillCommands += 1;
    } else {
      this.state.metrics.manualMovementCommands += 1;
    }
    this.emit(tick, 'command', { actorId: actor.id, reason: cmd.kind }, events);

    const execRes = this.executeImmediateQueuable(actor, cmd, tick, false, events);
    if (!execRes.ok) {
      return this.reject(execRes.code, execRes.message);
    }

    if (this.state.teamAutoMode) {
      actor.manualOverrideUntilTick = tick + 50;
    }

    this.refreshTargetsAndAggro(tick, events, true);
    this.invalidateForecastCache();
    return { ok: true, tick, sequence: seq, code: null, message: 'OK', events };
  }

  // ==================== EXACT 8-PHASE V4 TICK CONTRACT (§4) ====================

  step(): StepResult {
    if (this.state.result !== 'running') {
      return { tick: this.state.tick, result: this.state.result, events: [] };
    }

    const n = this.state.tick;
    const nextTick = n + 1;
    const stepEvents: CombatEvent[] = [];

    // Phase 1: Commands at n
    for (const u of this.state.units) {
      u.velocity = { x: 0, z: 0 };
    }

    for (const u of this.state.units) {
      if (u.team !== 'ally' || !u.alive || isUnitBrokenAt(u, n)) continue;
      if (u.queue.length === 0) continue;
      if (u.actions.foreground !== null) continue;
      if (u.movement.kind === 'move' || u.movement.kind === 'flank') continue;

      const head = u.queue.shift() as QueuableCommand;
      const res = this.executeImmediateQueuable(u, head, n, true, stepEvents);
      if (!res.ok) {
        this.emit(nextTick, 'order_failed', { actorId: u.id, reason: res.code }, stepEvents);
      }
    }

    this.refreshTargetsAndAggro(nextTick, stepEvents, true);

    // Tunable Allied AI (Team Auto Mode & aiControlled allied NPCs)
    for (const u of this.state.units) {
      if (u.team !== 'ally' || !u.alive || isUnitBrokenAt(u, n)) continue;
      if (!u.aiControlled && !this.state.teamAutoMode) continue;
      const aiCmd = decideAlliedAiCommand(
        u,
        this.state,
        this.tuning,
        this.arena,
        this.scenario.objective,
        this.terrainElevationRefs
      );
      if (aiCmd) {
        this.executeImmediateQueuable(u, aiCmd, n, false, stepEvents);
      }
    }

    this.refreshTargetsAndAggro(nextTick, stepEvents, true);
    this.startEligibleEnemySkills(n, stepEvents);

    // Record foreground and Broken suppression at n (including newly started enemy skills)
    const foregroundActiveAtStepStart = new Set<string>();
    const brokenAtStepStart = new Set<string>();
    for (const u of this.state.units) {
      if (u.actions.foreground !== null) foregroundActiveAtStepStart.add(u.id);
      if (isUnitBrokenAt(u, n)) brokenAtStepStart.add(u.id);
    }

    // Phase 2: Boundary housekeeping at b = n + 1 (expire statuses & regen energy BEFORE movement/actions/flight)
    this.expireStatusesAndRegenEnergy(nextTick, stepEvents);

    // Phase 3: Body movement (normal, dash, or lunge steps C+1..C+4)
    const pendingDashHits = new Map<string, PendingDashHits>();
    const moveIntents = new Map<string, MovementIntent>();
    for (const u of this.state.units) {
      moveIntents.set(u.id, cloneMovement(u.movement));
    }

    for (const u of this.state.units) {
      if (!u.alive || brokenAtStepStart.has(u.id)) continue;
      const fg = u.actions.foreground;
      if (fg && fg.phase === 'channel') {
        const sCfg = this.tuning.skills[fg.skillId];
        if (sCfg.delivery.type === 'dash') {
          this.resolveDashMovement(u, fg, sCfg, nextTick, pendingDashHits, stepEvents);
          continue;
        }
        if (sCfg.delivery.type === 'lunge') {
          const lungeStepsEnd = sCfg.pulseTicks[0] ?? 4;
          if (fg.elapsedTicks + 1 <= lungeStepsEnd) {
            this.resolveLungeMovement(u, fg, sCfg, nextTick, stepEvents);
          }
          continue;
        }
        continue;
      }
      if (fg && fg.phase === 'cast') continue;
      this.resolveNormalMovement(u, moveIntents.get(u.id)!, nextTick, stepEvents);
    }

    this.refreshTauntMembership(nextTick, stepEvents);
    this.refreshTargetsAndAggro(nextTick, stepEvents, true);
    this.updateFacings(n);
    this.refreshDynamicFootprints();

    // Capture lunge locks at b === C after movement and before phase 4 (§4.3, §5.1)
    for (const u of this.state.units) {
      if (!u.alive || brokenAtStepStart.has(u.id)) continue;
      const fg = u.actions.foreground;
      if (!fg || fg.phase !== 'cast') continue;
      const sCfg = this.tuning.skills[fg.skillId];
      if (sCfg.delivery.type === 'lunge' && fg.elapsedTicks + 1 === fg.totalTicks) {
        const tgt = fg.targetId ? this.unitById(fg.targetId) : undefined;
        if (tgt && tgt.alive) {
          fg.targetPos = { x: tgt.body.x, z: tgt.body.z };
          fg.lockedHeading = normalize(
            { x: tgt.body.x - u.body.x, z: tgt.body.z - u.body.z },
            u.heading
          );
          u.heading = { x: fg.lockedHeading.x, z: fg.lockedHeading.z };
        }
      }
    }

    // Phase 4: Actions (apply captured dash hits or release scheduled pulses at b)
    this.resolveActiveSkillEffects(n, nextTick, brokenAtStepStart, pendingDashHits, stepEvents);

    // Phase 5: Flight (step projectiles launched before b, ascending ID)
    this.resolveProjectileFlight(nextTick, stepEvents);

    // Phase 6: Zones (ascending ID, expire due zones, skip travel, resolve active sweeps)
    this.resolveActiveZones(nextTick, stepEvents);

    // Phase 6b (v6 only): Static terrain hazards, dynamic skill hazards & capture/defend zone ticks
    if (this.isLabV6) {
      this.tickTerrainZonesAndHazards(nextTick, stepEvents);
    }

    // Phase 7: Autonomy (reselect targets, perform at most one eligible basic release stamped b)
    this.resolveBasicActions(n, nextTick, foregroundActiveAtStepStart, brokenAtStepStart, stepEvents);

    // Phase 8: Phases, v6 waves, and terminal
    this.advanceActionPhasesAndAuras(nextTick, stepEvents);
    if (this.isLabV6) {
      this.tickWaves(nextTick, stepEvents);
    }
    this.state.tick = nextTick;
    this.evaluateBattleOutcome(nextTick, stepEvents);

    this.refreshTauntMembership(nextTick, stepEvents);
    this.refreshTargetsAndAggro(nextTick, stepEvents, true);
    this.updateFacings(nextTick);
    this.refreshDynamicFootprints();
    this.invalidateForecastCache();

    return {
      tick: this.state.tick,
      result: this.state.result,
      events: stepEvents,
    };
  }

  advance(ticks: number): AdvanceResult {
    const startTick = this.state.tick;
    const collected: CombatEvent[] = [];
    if (!Number.isSafeInteger(ticks) || ticks < 0) {
      throw new Error(`advance() requires a nonnegative safe integer, got ${ticks}`);
    }
    if (this.state.result !== 'running') {
      return {
        startTick,
        endTick: this.state.tick,
        advancedTicks: 0,
        reason: 'terminal',
        triggerIds: [],
        events: [],
      };
    }

    let advanced = 0;
    for (let i = 0; i < ticks; i++) {
      const res = this.step();
      advanced++;
      for (const e of res.events) collected.push(e);
      if (res.result !== 'running') {
        return {
          startTick,
          endTick: this.state.tick,
          advancedTicks: advanced,
          reason: 'terminal',
          triggerIds: [],
          events: collected,
        };
      }
    }
    return {
      startTick,
      endTick: this.state.tick,
      advancedTicks: advanced,
      reason: 'budget',
      triggerIds: [],
      events: collected,
    };
  }

  // ==================== SHARED PURE MOVEMENT PLANNER (F-20, F-21, F-22, F-28, F-31) ====================

  private planMovement(actor: UnitState, intent: MovementIntent): MovementPlan {
    if (intent.kind === 'hold') {
      return { holding: true, path: null, pathLength: 0, fallbackTarget: null, isFiniteOrder: false, alreadyAtGoal: true };
    }

    const uCfg = this.tuning.units[actor.unit];
    const clearance = this.tuning.constants.navigationClearance;
    const solid = getSolidBodiesForActor(actor, this.state.units);
    const startPos: Vec2 = { x: actor.body.x, z: actor.body.z };
    const terrain = this.terrainContext;

    if (intent.kind === 'move' || intent.kind === 'flank') {
      if (startPos.x === intent.destination.x && startPos.z === intent.destination.z) {
        return {
          holding: true,
          path: [startPos],
          pathLength: 0,
          fallbackTarget: intent.destination,
          isFiniteOrder: true,
          alreadyAtGoal: true,
        };
      }
      const res = findContinuousPath(
        startPos,
        actor.body.radius,
        [intent.destination],
        this.arena,
        this.state.obstacles,
        solid,
        clearance,
        undefined,
        terrain
      );
      return {
        holding: false,
        path: res.reachable ? res.path : null,
        pathLength: res.reachable ? res.length : null,
        fallbackTarget: intent.destination,
        isFiniteOrder: true,
        alreadyAtGoal: false,
      };
    }

    if (intent.kind === 'focus') {
      const tgt = this.unitById(intent.targetId);
      if (!tgt || !tgt.alive) {
        return { holding: true, path: null, pathLength: 0, fallbackTarget: null, isFiniteOrder: false, alreadyAtGoal: true };
      }
      const chk = checkBasicAttackEligibility(
        actor,
        tgt,
        uCfg,
        this.tuning,
        this.arena,
        this.state.obstacles,
        this.state.units,
        undefined,
        this.terrainElevationRefs
      );
      if (chk.eligible) {
        return { holding: true, path: [], pathLength: 0, fallbackTarget: null, isFiniteOrder: false, alreadyAtGoal: true };
      }
      const desiredGap = Math.max(50, uCfg.auto.range - 150);
      const cands = generateRingCandidates(
        actor,
        tgt,
        desiredGap,
        uCfg.auto.trajectory,
        uCfg.auto.range,
        this.tuning,
        this.arena,
        this.state.obstacles,
        solid,
        this.state.units,
        undefined,
        this.terrainElevationRefs
      );
      if (cands.length > 0) {
        const res = findContinuousPath(
          startPos,
          actor.body.radius,
          cands,
          this.arena,
          this.state.obstacles,
          solid,
          clearance,
          undefined,
          terrain
        );
        if (res.reachable) {
          return {
            holding: false,
            path: res.path,
            pathLength: res.length,
            fallbackTarget: { x: tgt.body.x, z: tgt.body.z },
            isFiniteOrder: false,
            alreadyAtGoal: false,
          };
        }
      }
      return {
        holding: false,
        path: null,
        pathLength: null,
        fallbackTarget: { x: tgt.body.x, z: tgt.body.z },
        isFiniteOrder: false,
        alreadyAtGoal: false,
      };
    }

    if (intent.kind === 'kite') {
      const tgt = this.unitById(intent.targetId);
      if (!tgt || !tgt.alive) {
        return { holding: true, path: null, pathLength: 0, fallbackTarget: null, isFiniteOrder: false, alreadyAtGoal: true };
      }
      const gap = surfaceGap(actor.body, tgt.body);
      const kiteLineClear =
        uCfg.auto.delivery.type === 'direct'
          ? isUnitInRange(actor.body, tgt.body, uCfg.auto.range)
            ? checkBasicAttackEligibility(
                actor,
                tgt,
                uCfg,
                this.tuning,
                this.arena,
                this.state.obstacles,
                this.state.units,
                undefined,
                this.terrainElevationRefs
              ).eligible
            : evaluateTerrainOnlyDirectLOS(
                actor.body,
                tgt.body,
                this.tuning.constants.directGroundHeight,
                uCfg.auto.delivery.radius,
                this.state.obstacles,
                actor.elevationMm ?? 0,
                tgt.elevationMm ?? 0,
                this.terrainElevationRefs?.platforms,
                this.terrainElevationRefs?.ramps
              ) !== 'blocked'
          : hasGroundLOS(actor.body, tgt.body, this.state.obstacles);
      if (Math.abs(gap - intent.gap) <= this.tuning.constants.kiteTolerance && kiteLineClear) {
        return { holding: true, path: [], pathLength: 0, fallbackTarget: null, isFiniteOrder: false, alreadyAtGoal: true };
      }
      const cands = generateRingCandidates(
        actor,
        tgt,
        intent.gap,
        uCfg.auto.trajectory,
        null,
        this.tuning,
        this.arena,
        this.state.obstacles,
        solid,
        this.state.units,
        undefined,
        this.terrainElevationRefs
      );
      // F-20: Kite fallback moves toward desired ring projection (not toward enemy center!)
      const ringRadius = actor.body.radius + tgt.body.radius + intent.gap;
      const awayDir = normalize(
        { x: actor.body.x - tgt.body.x, z: actor.body.z - tgt.body.z },
        { x: -10000, z: 0 }
      );
      const ringProjection: Vec2 = {
        x: tgt.body.x + roundDiv(awayDir.x * ringRadius, 10000),
        z: tgt.body.z + roundDiv(awayDir.z * ringRadius, 10000),
      };

      if (cands.length > 0) {
        const res = findContinuousPath(
          startPos,
          actor.body.radius,
          cands,
          this.arena,
          this.state.obstacles,
          solid,
          clearance,
          undefined,
          terrain
        );
        if (res.reachable) {
          return {
            holding: false,
            path: res.path,
            pathLength: res.length,
            fallbackTarget: ringProjection,
            isFiniteOrder: false,
            alreadyAtGoal: false,
          };
        }
      }
      return {
        holding: false,
        path: null,
        pathLength: null,
        fallbackTarget: ringProjection,
        isFiniteOrder: false,
        alreadyAtGoal: false,
      };
    }

    // guard
    if (actor.team === 'enemy') {
      const aiProfile = getEffectiveUnitAiProfile(actor, this.tuning);
      // v6 objective_hunter: march toward targetZoneId when not forced-taunted
      if (this.isLabV6 && actor.forcedTargetId === null && aiProfile?.behavior === 'objective_hunter' && aiProfile.targetZoneId) {
        const zone = (this.state.terrainZones ?? []).find((z) => z.id === aiProfile.targetZoneId);
        if (zone && !diskOverlapsTerrainZone(actor.body, actor.body.radius, zone)) {
          const zCenter = getTerrainZoneCenter(zone);
          const res = findContinuousPath(
            startPos,
            actor.body.radius,
            [zCenter],
            this.arena,
            this.state.obstacles,
            solid,
            clearance,
            undefined,
            terrain
          );
          return {
            holding: false,
            path: res.reachable ? res.path : null,
            pathLength: res.reachable ? res.length : null,
            fallbackTarget: zCenter,
            isFiniteOrder: false,
            alreadyAtGoal: false,
          };
        }
      }

      const tgt = actor.targetId ? this.unitById(actor.targetId) : undefined;
      if (!tgt || !tgt.alive) {
        return { holding: true, path: null, pathLength: 0, fallbackTarget: null, isFiniteOrder: false, alreadyAtGoal: true };
      }

      const chk = checkBasicAttackEligibility(
        actor,
        tgt,
        uCfg,
        this.tuning,
        this.arena,
        this.state.obstacles,
        this.state.units,
        undefined,
        this.terrainElevationRefs
      );

      // v6 high-ground discipline: ranged_sniper / artillery holding elevated ground with an eligible shot stay put!
      if (
        this.isLabV6 &&
        (aiProfile?.behavior === 'ranged_sniper' || aiProfile?.behavior === 'artillery') &&
        (actor.elevationMm ?? 0) > 0 &&
        chk.eligible
      ) {
        return { holding: true, path: [], pathLength: 0, fallbackTarget: null, isFiniteOrder: false, alreadyAtGoal: true };
      }

      // v6 ranged_sniper / artillery kiting if target gets closer than kiteGapMm
      if (this.isLabV6 && aiProfile?.kiteGapMm && aiProfile.kiteGapMm > 0) {
        const gap = surfaceGap(actor.body, tgt.body);
        if (gap < aiProfile.kiteGapMm) {
          const desiredKite = aiProfile.preferredRangeMm ?? Math.min(uCfg.auto.range, aiProfile.kiteGapMm + 1500);
          const cands = generateRingCandidates(
            actor,
            tgt,
            desiredKite,
            uCfg.auto.trajectory,
            null,
            this.tuning,
            this.arena,
            this.state.obstacles,
            solid,
            this.state.units,
            undefined,
            this.terrainElevationRefs
          );
          if (cands.length > 0) {
            const res = findContinuousPath(
              startPos,
              actor.body.radius,
              cands,
              this.arena,
              this.state.obstacles,
              solid,
              clearance,
              undefined,
              terrain
            );
            if (res.reachable) {
              return {
                holding: false,
                path: res.path,
                pathLength: res.length,
                fallbackTarget: cands[0],
                isFiniteOrder: false,
                alreadyAtGoal: false,
              };
            }
          }
        }
      }

      if (chk.eligible) {
        return { holding: true, path: [], pathLength: 0, fallbackTarget: null, isFiniteOrder: false, alreadyAtGoal: true };
      }
      const desiredGap =
        this.isLabV6 && aiProfile?.preferredRangeMm !== undefined
          ? Math.max(50, Math.min(uCfg.auto.range - 150, aiProfile.preferredRangeMm))
          : Math.max(50, uCfg.auto.range - 150);
      const cands = generateRingCandidates(
        actor,
        tgt,
        desiredGap,
        uCfg.auto.trajectory,
        uCfg.auto.range,
        this.tuning,
        this.arena,
        this.state.obstacles,
        solid,
        this.state.units,
        undefined,
        this.terrainElevationRefs
      );
      if (cands.length > 0) {
        const res = findContinuousPath(
          startPos,
          actor.body.radius,
          cands,
          this.arena,
          this.state.obstacles,
          solid,
          clearance,
          undefined,
          terrain
        );
        if (res.reachable) {
          return {
            holding: false,
            path: res.path,
            pathLength: res.length,
            fallbackTarget: { x: tgt.body.x, z: tgt.body.z },
            isFiniteOrder: false,
            alreadyAtGoal: false,
          };
        }
      }
      return {
        holding: false,
        path: null,
        pathLength: null,
        fallbackTarget: { x: tgt.body.x, z: tgt.body.z },
        isFiniteOrder: false,
        alreadyAtGoal: false,
      };
    }

    // v5 Hold-by-default: allies never autonomously pursue in guard mode (only enemies guard/pursue)
    return { holding: true, path: null, pathLength: 0, fallbackTarget: null, isFiniteOrder: false, alreadyAtGoal: true };
  }

  // ==================== INTERNAL STEP HELPERS ====================

  private getEffectiveMoveSpeed(u: UnitState): number {
    const uCfg = this.tuning.units[u.unit];
    let speed = uCfg.speed;
    if (u.actions.aura && u.actions.aura.phase === 'channel') {
      const auraSkill = this.tuning.skills[u.actions.aura.skillId];
      if (auraSkill && auraSkill.kind === 'aegis' && auraSkill.moveSpeedBps !== undefined) {
        speed = Math.max(1, roundDiv(speed * auraSkill.moveSpeedBps, 10000));
      }
    }
    if (u.relentlessActive) {
      speed = Math.max(1, roundDiv(speed * this.tuning.constants.relentlessAdvanceSpeedBps, 10000));
    }
    if (this.isLabV6) {
      const statusBps = getMoveSpeedStatusBps(u);
      if (statusBps !== 10000) {
        speed = Math.max(1, roundDiv(speed * statusBps, 10000));
      }
      const zones = this.scenario.terrainZones ?? [];
      if (zones.length > 0) {
        const terrainBps = getMovementCostBpsAt(u.body, zones);
        if (terrainBps !== 10000) {
          speed = Math.max(1, roundDiv(speed * terrainBps, 10000));
        }
      }
    }
    return speed;
  }

  private refreshTauntMembership(tick: number, collector: CombatEvent[] | null): void {
    for (const u of this.state.units) {
      if (!u.alive || !u.actions.aura) continue;
      const aura = u.actions.aura;
      const skill = this.tuning.skills[aura.skillId];
      if (!skill || skill.kind !== 'aegis') continue;
      const prevSet = new Set(aura.footprint.kind === 'aura' ? aura.footprint.affectedIds : []);
      const nextAffected = getTauntAffectedEnemyIds(
        u,
        this.state.units,
        skill,
        this.state.obstacles,
        this.maxMeleeElevationDiffMm
      );
      const nextSet = new Set(nextAffected);

      for (const eid of prevSet) {
        if (!nextSet.has(eid)) {
          const enemy = this.unitById(eid);
          if (enemy && enemy.forcedTargetId === u.id) enemy.forcedTargetId = null;
          this.emit(
            tick,
            'taunt_exit',
            {
              actorId: u.id,
              targetId: eid,
              skillId: aura.skillId,
              displayName: aura.displayName,
              actionId: aura.instanceId,
            },
            collector
          );
        }
      }

      for (const eid of nextAffected) {
        if (!prevSet.has(eid)) {
          this.emit(
            tick,
            'taunt_enter',
            {
              actorId: u.id,
              targetId: eid,
              skillId: aura.skillId,
              displayName: aura.displayName,
              actionId: aura.instanceId,
            },
            collector
          );
        }
      }

      const heading = aura.lockedHeading ?? u.heading;
      aura.targetPos = { x: u.body.x, z: u.body.z };
      aura.footprint = {
        kind: 'aura',
        center: { x: u.body.x, z: u.body.z },
        radius: skill.range,
        originRadius: u.body.radius,
        affectedIds: nextAffected,
        heading: { x: heading.x, z: heading.z },
        shieldRadius: skill.shieldRadius ?? 1150,
        pulseRange: skill.pulseRange ?? 2800,
        degrees: 120,
      };
    }
  }

  private refreshTargetsAndAggro(
    tick: number,
    collector: CombatEvent[] | null,
    emitChanges: boolean
  ): void {
    // 1. Update enemy aggro first so Kurumi's priority reads fresh aggro
    for (const u of this.state.units) {
      if (u.team !== 'enemy') continue;
      if (!u.alive) {
        u.targetId = null;
        u.forcedTargetId = null;
        u.basicAction = null;
        continue;
      }
      const prevTarget = u.targetId;
      const aggro = selectEnemyAggroTarget(u, this.state.units, this.tuning, this.state.obstacles);
      u.targetId = aggro.targetId;
      u.forcedTargetId = aggro.forcedTargetId;

      if (aggro.targetId) {
        const tgt = this.unitById(aggro.targetId)!;
        const uCfg = this.tuning.units[u.unit];
        const chk = checkBasicAttackEligibility(
          u,
          tgt,
          uCfg,
          this.tuning,
          this.arena,
          this.state.obstacles,
          this.state.units,
          undefined,
          this.terrainElevationRefs
        );
        u.basicAction = chk.eligible ? 'attack' : null;
      } else {
        u.basicAction = null;
      }

      if (emitChanges && prevTarget !== u.targetId) {
        this.emit(
          tick,
          'target_changed',
          {
            actorId: u.id,
            targetId: u.targetId,
            reason: u.forcedTargetId ? 'taunt' : 'aggro',
          },
          collector
        );
      }
    }

    // 2. Update allied autonomous targets
    for (const u of this.state.units) {
      if (u.team !== 'ally') continue;
      if (!u.alive) {
        u.targetId = null;
        u.basicAction = null;
        continue;
      }
      if (
        (u.movement.kind === 'focus' || u.movement.kind === 'kite') &&
        !this.unitById(u.movement.targetId)?.alive
      ) {
        u.movement = { kind: 'hold' };
        u.blockedTicks = 0;
        if (emitChanges) {
          this.emit(tick, 'order_completed', { actorId: u.id, reason: 'target_eliminated' }, collector);
        }
      }

      const prevTarget = u.targetId;
      const sel = selectAllyAutonomousAction(
        u,
        this.state.units,
        this.tuning,
        this.arena,
        this.state.obstacles,
        this.terrainElevationRefs
      );
      u.targetId = sel.targetId;
      u.basicAction = sel.basicAction;
      if (emitChanges && prevTarget !== u.targetId) {
        this.emit(
          tick,
          'target_changed',
          {
            actorId: u.id,
            targetId: u.targetId,
            reason: sel.basicAction ?? 'none',
          },
          collector
        );
      }
    }
  }

  private startEligibleEnemySkills(n: number, collector: CombatEvent[] | null): void {
    for (const enemy of this.state.units) {
      if (enemy.team !== 'enemy' || !enemy.alive || isUnitBrokenAt(enemy, n)) continue;
      if (enemy.actions.foreground !== null) continue;

      const uCfg = this.tuning.units[enemy.unit];
      const qId = uCfg.skills.Q;
      const eId = uCfg.skills.E;
      const qSkill = this.tuning.skills[qId];
      const eSkill = this.tuning.skills[eId];

      const canAffordReady = (slot: Slot, s: SkillConfig): boolean =>
        n >= enemy.readyTicks[slot] && enemy.resources.energy >= s.energy;

      const enemyAiProfile = getEffectiveUnitAiProfile(enemy, this.tuning);
      if (!enemyAiProfile && enemy.role === 'sentinel') {
        if (canAffordReady('E', eSkill)) {
          let victims = 0;
          for (const ally of this.state.units) {
            if (ally.team !== 'ally' || !ally.alive) continue;
            if (
              isUnitInRange(enemy.body, ally.body, eSkill.radius!) &&
              hasGroundLOS(enemy.body, ally.body, this.state.obstacles)
            ) {
              victims++;
            }
          }
          if (victims >= (eSkill.minVictims ?? 2)) {
            this.startSkillAction(
              enemy,
              'E',
              eId,
              eSkill,
              null,
              { x: enemy.body.x, z: enemy.body.z },
              null,
              n,
              collector
            );
            continue;
          }
        }
        if (canAffordReady('Q', qSkill) && enemy.targetId) {
          const tgt = this.unitById(enemy.targetId);
          if (
            tgt &&
            tgt.alive &&
            isUnitInRange(enemy.body, tgt.body, qSkill.range) &&
            hasGroundLOS(enemy.body, tgt.body, this.state.obstacles)
          ) {
            const lockedHeading = normalize(
              { x: tgt.body.x - enemy.body.x, z: tgt.body.z - enemy.body.z },
              enemy.heading
            );
            this.startSkillAction(
              enemy,
              'Q',
              qId,
              qSkill,
              tgt,
              { x: tgt.body.x, z: tgt.body.z },
              lockedHeading,
              n,
              collector
            );
            continue;
          }
        }
      } else if (!enemyAiProfile && enemy.role === 'mortar') {
        if (canAffordReady('E', eSkill)) {
          const cand = selectMortarGroundCandidate(
            enemy,
            eSkill,
            this.state.units,
            this.tuning,
            this.arena,
            this.state.obstacles
          );
          if (cand) {
            const primary = this.unitById(cand.primaryTargetId) ?? null;
            this.startSkillAction(enemy, 'E', eId, eSkill, primary, cand.targetPos, null, n, collector);
            continue;
          }
        }
        if (canAffordReady('Q', qSkill)) {
          const cand = selectMortarGroundCandidate(
            enemy,
            qSkill,
            this.state.units,
            this.tuning,
            this.arena,
            this.state.obstacles
          );
          if (cand) {
            const primary = this.unitById(cand.primaryTargetId) ?? null;
            this.startSkillAction(enemy, 'Q', qId, qSkill, primary, cand.targetPos, null, n, collector);
            continue;
          }
        }
      } else if (!enemyAiProfile && enemy.role === 'hound') {
        const tgt = enemy.targetId ? this.unitById(enemy.targetId) : undefined;
        if (
          canAffordReady('E', eSkill) &&
          tgt &&
          tgt.alive &&
          isUnitInRange(enemy.body, tgt.body, getLungeLegalGap(eSkill)) &&
          hasGroundLOS(enemy.body, tgt.body, this.state.obstacles)
        ) {
          this.startSkillAction(enemy, 'E', eId, eSkill, tgt, { x: tgt.body.x, z: tgt.body.z }, null, n, collector);
          continue;
        }
        if (canAffordReady('Q', qSkill) && tgt && tgt.alive) {
          const gap = surfaceGap(enemy.body, tgt.body);
          if (gap >= (qSkill.minGap ?? 0) && gap <= qSkill.range) {
            const maxDisp = qSkill.maxDisplacement ?? qSkill.range;
            const targetCenter: Vec2 = { x: tgt.body.x, z: tgt.body.z };
            const endpoint =
              distSqBig(enemy.body, targetCenter) <= BigInt(maxDisp) * BigInt(maxDisp)
                ? targetCenter
                : computeIdealStepTowardPoint(enemy.body, targetCenter, maxDisp);
            if (
              (endpoint.x !== enemy.body.x || endpoint.z !== enemy.body.z) &&
              hasGroundLOS(enemy.body, endpoint, this.state.obstacles)
            ) {
              const lockedHeading = normalize(
                { x: endpoint.x - enemy.body.x, z: endpoint.z - enemy.body.z },
                enemy.heading
              );
              this.startSkillAction(enemy, 'Q', qId, qSkill, tgt, endpoint, lockedHeading, n, collector);
              continue;
            }
          }
        }
      } else if (this.isLabV6) {
        // Generalized v6 enemy skill dispatcher supporting all 18 skill kinds!
        const slotOrder: Slot[] = enemyAiProfile?.skillPriority ?? ['E', 'Q'];
        const tgt = enemy.targetId ? this.unitById(enemy.targetId) : undefined;
        for (const slot of slotOrder) {
          const sid = uCfg.skills[slot];
          const s = this.tuning.skills[sid];
          if (!s || !canAffordReady(slot, s)) continue;
          if (this.tryStartGenericEnemySkill(enemy, slot, sid, s, tgt ?? null, n, collector)) {
            break;
          }
        }
      }
    }
  }

  private tryStartGenericEnemySkill(
    enemy: UnitState,
    slot: Slot,
    skillId: string,
    skill: SkillConfig,
    tgt: UnitState | null,
    n: number,
    collector: CombatEvent[] | null
  ): boolean {
    const alliesOfEnemy = this.state.units.filter((u) => u.team === enemy.team && u.alive);

    if (skill.kind === 'aegis') {
      if (!tgt || !tgt.alive || enemy.actions.aura !== null) return false;
      if (surfaceGap(enemy.body, tgt.body) > Math.max(4500, skill.range)) return false;
      this.startSkillAction(enemy, slot, skillId, skill, null, { x: tgt.body.x, z: tgt.body.z }, null, n, collector);
      return true;
    }

    if (skill.kind === 'heal' || skill.kind === 'areaHeal') {
      const injured = alliesOfEnemy.find(
        (u) => u.resources.hp * 100 <= u.resources.maxHp * 75 && isUnitInRange(enemy.body, u.body, skill.range)
      );
      if (!injured) return false;
      const pos = skill.target === 'self' ? { x: enemy.body.x, z: enemy.body.z } : { x: injured.body.x, z: injured.body.z };
      this.startSkillAction(enemy, slot, skillId, skill, skill.target === 'ally' ? injured : null, pos, null, n, collector);
      return true;
    }

    if (skill.kind === 'shield' || skill.kind === 'buff' || skill.kind === 'cleanse') {
      if (!tgt || !tgt.alive) return false;
      const cand = alliesOfEnemy.find(
        (u) =>
          isUnitInRange(enemy.body, u.body, skill.range) &&
          (skill.kind === 'shield'
            ? (u.shieldHp ?? 0) === 0
            : skill.kind === 'buff'
              ? !u.statuses.some((st) => st.id === skill.statusId)
              : u.statuses.some((st) => st.id === 'vulnerable' || st.id === 'slow' || st.id === 'weaken' || st.id === 'marked'))
      );
      if (!cand) return false;
      if (skill.target === 'self') {
        if (skill.kind === 'shield' && (enemy.shieldHp ?? 0) > 0) return false;
        if (skill.kind === 'buff' && enemy.statuses.some((st) => st.id === skill.statusId)) return false;
        this.startSkillAction(enemy, slot, skillId, skill, null, { x: enemy.body.x, z: enemy.body.z }, null, n, collector);
        return true;
      }
      this.startSkillAction(
        enemy,
        slot,
        skillId,
        skill,
        skill.target === 'ally' ? cand : null,
        { x: cand.body.x, z: cand.body.z },
        null,
        n,
        collector
      );
      return true;
    }

    if (skill.kind === 'selfArea') {
      let victims = 0;
      for (const opp of this.state.units) {
        if (opp.team === enemy.team || !opp.alive) continue;
        if (
          this.maxMeleeElevationDiffMm !== undefined &&
          Math.abs((enemy.elevationMm ?? 0) - (opp.elevationMm ?? 0)) > this.maxMeleeElevationDiffMm
        ) {
          continue;
        }
        if (isUnitInRange(enemy.body, opp.body, skill.radius ?? skill.range) && hasGroundLOS(enemy.body, opp.body, this.state.obstacles)) {
          victims++;
        }
      }
      if (victims >= (skill.minVictims ?? 1)) {
        this.startSkillAction(enemy, slot, skillId, skill, null, { x: enemy.body.x, z: enemy.body.z }, null, n, collector);
        return true;
      }
      return false;
    }

    if (!tgt || !tgt.alive) return false;

    if (skill.kind === 'cone' || skill.kind === 'line') {
      if (
        skill.kind === 'cone' &&
        this.maxMeleeElevationDiffMm !== undefined &&
        Math.abs((enemy.elevationMm ?? 0) - (tgt.elevationMm ?? 0)) > this.maxMeleeElevationDiffMm
      ) {
        return false;
      }
      const checkRange = skill.kind === 'cone' ? Math.max(skill.range, skill.effectRange ?? skill.range) : skill.range;
      if (!isUnitInRange(enemy.body, tgt.body, checkRange)) return false;
      if (!skill.pierceCover && !hasGroundLOS(enemy.body, tgt.body, this.state.obstacles)) return false;
      const lockedHeading = normalize({ x: tgt.body.x - enemy.body.x, z: tgt.body.z - enemy.body.z }, enemy.heading);
      this.startSkillAction(enemy, slot, skillId, skill, tgt, { x: tgt.body.x, z: tgt.body.z }, lockedHeading, n, collector);
      return true;
    }

    if (skill.kind === 'dash') {
      const gap = surfaceGap(enemy.body, tgt.body);
      if (gap < (skill.minGap ?? 1000) || gap > skill.range) return false;
      const maxDisp = skill.maxDisplacement ?? skill.range;
      const targetCenter: Vec2 = { x: tgt.body.x, z: tgt.body.z };
      const endpoint =
        distSqBig(enemy.body, targetCenter) <= BigInt(maxDisp) * BigInt(maxDisp)
          ? targetCenter
          : computeIdealStepTowardPoint(enemy.body, targetCenter, maxDisp);
      if (endpoint.x === enemy.body.x && endpoint.z === enemy.body.z) return false;
      if (skill.trajectory === 'ground' && !hasGroundLOS(enemy.body, endpoint, this.state.obstacles)) return false;
      const lockedHeading = normalize({ x: endpoint.x - enemy.body.x, z: endpoint.z - enemy.body.z }, enemy.heading);
      this.startSkillAction(enemy, slot, skillId, skill, tgt, endpoint, lockedHeading, n, collector);
      return true;
    }

    if (skill.kind === 'area' && skill.delivery.type === 'arc') {
      const cand = selectMortarGroundCandidate(enemy, skill, this.state.units, this.tuning, this.arena, this.state.obstacles);
      if (!cand) return false;
      const primary = this.unitById(cand.primaryTargetId) ?? null;
      this.startSkillAction(enemy, slot, skillId, skill, primary, cand.targetPos, null, n, collector);
      return true;
    }

    if (skill.target === 'point' || skill.kind === 'placeHazard') {
      const pt: Vec2 = { x: tgt.body.x, z: tgt.body.z };
      if (!isPointInRange(enemy.body, pt, skill.range)) return false;
      this.startSkillAction(enemy, slot, skillId, skill, tgt, pt, null, n, collector);
      return true;
    }

    if (skill.target === 'self') {
      if (!isUnitInRange(enemy.body, tgt.body, skill.radius ?? skill.range)) return false;
      this.startSkillAction(enemy, slot, skillId, skill, null, { x: enemy.body.x, z: enemy.body.z }, null, n, collector);
      return true;
    }

    // Unit-targeted offensive skills (damage, positionalMelee, interrupt, debuff, vulnerability, pull)
    const acqRange = getSkillAcquisitionRange(skill);
    if (!isUnitInRange(enemy.body, tgt.body, acqRange)) return false;
    if (
      (skill.delivery.type === 'lunge' || skill.delivery.type === 'swing') &&
      this.maxMeleeElevationDiffMm !== undefined &&
      Math.abs((enemy.elevationMm ?? 0) - (tgt.elevationMm ?? 0)) > this.maxMeleeElevationDiffMm
    ) {
      return false;
    }
    if (skill.delivery.type === 'lunge' || skill.trajectory === 'ground') {
      if (!hasGroundLOS(enemy.body, tgt.body, this.state.obstacles)) return false;
    }
    this.startSkillAction(enemy, slot, skillId, skill, tgt, { x: tgt.body.x, z: tgt.body.z }, null, n, collector);
    return true;
  }

  private resolveDashMovement(
    actor: UnitState,
    action: ActionState,
    skill: SkillConfig,
    nextTick: number,
    pendingDashHits: Map<string, PendingDashHits>,
    collector: CombatEvent[] | null
  ): void {
    const startPos: Vec2 = { x: actor.body.x, z: actor.body.z };
    let endPos: Vec2 = { x: startPos.x, z: startPos.z };

    if (!action.dashStopped && action.targetPos && (startPos.x !== action.targetPos.x || startPos.z !== action.targetPos.z)) {
      const stepDist = skill.dashStep ?? 700;
      const solid = getSolidBodiesForActor(actor, this.state.units);
      // F-05: Shared dash step with exact obstruction check against arena bounds, obstacles, and solid bodies
      const res = computeDashStep(
        startPos,
        action.targetPos,
        stepDist,
        actor.body.radius,
        this.arena,
        this.state.obstacles,
        solid,
        this.terrainContext
      );
      endPos = res.next;
      actor.body.x = endPos.x;
      actor.body.z = endPos.z;
      this.syncUnitElevation(actor);
      actor.velocity = { x: endPos.x - startPos.x, z: endPos.z - startPos.z };
      if (res.obstructed) {
        action.dashStopped = true;
      }

      const moved = ceilSqrt(distSqBig(startPos, endPos));
      if (moved > 0) {
        // F-23: Reset blockedTicks after any actual dash displacement
        actor.blockedTicks = 0;
        this.state.metrics.units[actor.id].distanceMoved += moved;
        this.emit(
          nextTick,
          'dash_step',
          {
            actorId: actor.id,
            skillId: action.skillId,
            displayName: action.displayName,
            actionId: action.instanceId,
            from: { x: startPos.x, y: actor.body.y, z: startPos.z },
            to: { x: endPos.x, y: actor.body.y, z: endPos.z },
            visual: 'dash_trail',
          },
          collector
        );
      }
    }

    // F-03 & F-04: Collect eligible dash victims IMMEDIATELY at movement commit using exact rational LOS!
    const hitRadiusExtra = skill.hitRadius ?? 0;
    const victimIds: string[] = [];
    for (const victim of this.state.units) {
      if (!victim.alive || victim.team === actor.team) continue;
      if (action.hitIds.includes(victim.id)) continue;
      const hitDist = actor.body.radius + victim.body.radius + hitRadiusExtra;
      if (!pointCloserThanSegment(startPos, endPos, victim.body, hitDist, true)) continue;
      if (!hasRationalGroundLOSFromSegment(startPos, endPos, victim.body, this.state.obstacles)) continue;
      victimIds.push(victim.id);
    }

    pendingDashHits.set(actor.id, {
      actionId: action.instanceId,
      from: startPos,
      to: endPos,
      victimIds,
    });
  }

  private resolveLungeMovement(
    actor: UnitState,
    action: ActionState,
    skill: SkillConfig,
    nextTick: number,
    collector: CombatEvent[] | null
  ): void {
    if (skill.delivery.type !== 'lunge') return;
    if (action.dashStopped || !action.targetPos) return;
    const startPos: Vec2 = { x: actor.body.x, z: actor.body.z };
    if (startPos.x === action.targetPos.x && startPos.z === action.targetPos.z) {
      action.dashStopped = true;
      return;
    }

    const solid = getSolidBodiesForActor(actor, this.state.units);
    const res = computeDashStep(
      startPos,
      action.targetPos,
      skill.delivery.stepMm,
      actor.body.radius,
      this.arena,
      this.state.obstacles,
      solid,
      this.terrainContext
    );
    const endPos = res.next;
    actor.body.x = endPos.x;
    actor.body.z = endPos.z;
    this.syncUnitElevation(actor);
    actor.velocity = { x: endPos.x - startPos.x, z: endPos.z - startPos.z };
    if (res.obstructed || (endPos.x === action.targetPos.x && endPos.z === action.targetPos.z)) {
      action.dashStopped = true;
    }

    const moved = ceilSqrt(distSqBig(startPos, endPos));
    if (moved > 0) {
      actor.blockedTicks = 0;
      this.state.metrics.units[actor.id].distanceMoved += moved;
      this.emit(
        nextTick,
        'dash_step',
        {
          actorId: actor.id,
          skillId: action.skillId,
          displayName: action.displayName,
          actionId: action.instanceId,
          from: { x: startPos.x, y: actor.body.y, z: startPos.z },
          to: { x: endPos.x, y: actor.body.y, z: endPos.z },
          visual: 'dash_trail',
        },
        collector
      );
    }
  }

  private resolveNormalMovement(
    actor: UnitState,
    intent: MovementIntent,
    nextTick: number,
    collector: CombatEvent[] | null
  ): void {
    const plan = this.planMovement(actor, intent);
    if (plan.alreadyAtGoal) {
      if (plan.isFiniteOrder) {
        actor.movement = actor.team === 'ally' ? { kind: 'hold' } : { kind: 'guard', post: { x: actor.body.x, z: actor.body.z } };
        actor.blockedTicks = 0;
        this.emit(nextTick, 'order_completed', { actorId: actor.id, reason: intent.kind }, collector);
      } else {
        actor.blockedTicks = 0;
      }
      return;
    }

    const speed = this.getEffectiveMoveSpeed(actor);
    const solid = getSolidBodiesForActor(actor, this.state.units);
    const startPos: Vec2 = { x: actor.body.x, z: actor.body.z };

    let movedDist = 0;
    let reachedGoal = false;

    if (plan.path && plan.path.length > 1) {
      const adv = advanceAlongPath(
        startPos,
        plan.path,
        speed,
        actor.body.radius,
        this.arena,
        this.state.obstacles,
        solid,
        this.terrainContext
      );
      actor.body.x = adv.position.x;
      actor.body.z = adv.position.z;
      this.syncUnitElevation(actor);
      actor.velocity = { x: adv.position.x - startPos.x, z: adv.position.z - startPos.z };
      movedDist = adv.distanceMoved;
      reachedGoal = adv.reachedGoal;
    } else if (plan.fallbackTarget) {
      const partial = stepTowardPoint(
        startPos,
        plan.fallbackTarget,
        speed,
        actor.body.radius,
        this.arena,
        this.state.obstacles,
        solid,
        this.terrainContext
      );
      actor.body.x = partial.x;
      actor.body.z = partial.z;
      this.syncUnitElevation(actor);
      actor.velocity = { x: partial.x - startPos.x, z: partial.z - startPos.z };
      movedDist = ceilSqrt(distSqBig(startPos, partial));
      if (plan.isFiniteOrder && partial.x === plan.fallbackTarget.x && partial.z === plan.fallbackTarget.z) {
        reachedGoal = true;
      }
    }

    if (movedDist > 0) {
      this.state.metrics.units[actor.id].distanceMoved += movedDist;
      actor.blockedTicks = 0;
      // Anti-kiting Relentless Advance: enemy melee builds pursuit surge when chasing unengaged
      if (actor.team === 'enemy' && (actor.role === 'sentinel' || actor.role === 'hound')) {
        actor.chaseTicks += 1;
        if (actor.chaseTicks >= this.tuning.constants.relentlessAdvanceTicks) {
          actor.relentlessActive = true;
        }
      }
      if (plan.isFiniteOrder && reachedGoal) {
        actor.movement = actor.team === 'ally' ? { kind: 'hold' } : { kind: 'guard', post: { x: actor.body.x, z: actor.body.z } };
        this.emit(nextTick, 'order_completed', { actorId: actor.id, reason: intent.kind }, collector);
      }
    } else if (plan.fallbackTarget !== null || plan.path !== null) {
      actor.blockedTicks += 1;
      if (actor.blockedTicks === 1 || actor.blockedTicks % 10 === 0) {
        this.emit(
          nextTick,
          'movement_blocked',
          { actorId: actor.id, amount: actor.blockedTicks, reason: intent.kind },
          collector
        );
      }
      if (plan.isFiniteOrder && actor.blockedTicks >= this.tuning.constants.movementFailureTicks) {
        actor.movement = actor.team === 'ally' ? { kind: 'hold' } : { kind: 'guard', post: { x: actor.body.x, z: actor.body.z } };
        actor.blockedTicks = 0;
        this.emit(nextTick, 'order_failed', { actorId: actor.id, reason: 'movement_blocked' }, collector);
      }
    }
  }

  /**
   * Exact v5 facing priority (§2.1):
   * 1. Active foreground lockedHeading
   * 2. Active foreground unit-bound target
   * 3. Active directional aura lockedHeading (Kurumi Aegis Bulwark)
   * 4. Eligible current basic target (basicAction !== null)
   * 5. Nonzero movement velocity
   * 6. Idle ally threat-facing (nearest living enemy when holding with no basicAction)
   * 7. Previous heading
   */
  private updateFacings(evalTick: number): void {
    for (const u of this.state.units) {
      if (!u.alive || isUnitBrokenAt(u, evalTick)) continue;
      const fg = u.actions.foreground;
      if (fg && (fg.phase === 'cast' || fg.phase === 'channel')) {
        if (fg.lockedHeading) {
          u.heading = { x: fg.lockedHeading.x, z: fg.lockedHeading.z };
          continue;
        }
        if (fg.footprint.kind === 'unit' && fg.targetId && fg.targetId !== u.id) {
          const tgt = this.unitById(fg.targetId);
          if (tgt && tgt.alive) {
            u.heading = normalize(
              { x: tgt.body.x - u.body.x, z: tgt.body.z - u.body.z },
              u.heading
            );
            continue;
          }
        }
        continue;
      }

      const aura = u.actions.aura;
      if (aura && aura.phase === 'channel' && aura.lockedHeading) {
        u.heading = { x: aura.lockedHeading.x, z: aura.lockedHeading.z };
        continue;
      }

      if (u.basicAction !== null && u.targetId && u.targetId !== u.id) {
        const tgt = this.unitById(u.targetId);
        if (tgt && tgt.alive) {
          u.heading = normalize(
            { x: tgt.body.x - u.body.x, z: tgt.body.z - u.body.z },
            u.heading
          );
          continue;
        }
      }

      if (u.velocity.x !== 0 || u.velocity.z !== 0) {
        u.heading = normalize(u.velocity, u.heading);
        continue;
      }

      if (u.team === 'ally' && u.movement.kind === 'hold' && u.basicAction === null) {
        let nearest: UnitState | null = null;
        let nearestDistSq = 0n;
        for (const other of this.state.units) {
          if (other.team !== 'enemy' || !other.alive) continue;
          const d2 = distSqBig(u.body, other.body);
          if (nearest === null || d2 < nearestDistSq) {
            nearest = other;
            nearestDistSq = d2;
          }
        }
        if (nearest) {
          u.heading = normalize(
            { x: nearest.body.x - u.body.x, z: nearest.body.z - u.body.z },
            u.heading
          );
        }
      }
    }
  }

  private refreshDynamicFootprints(): void {
    for (const u of this.state.units) {
      if (!u.alive) continue;
      const fg = u.actions.foreground;
      if (fg && (fg.phase === 'cast' || fg.phase === 'channel')) {
        const skill = this.tuning.skills[fg.skillId];
        if (fg.footprint.kind === 'unit' && fg.targetId) {
          const shouldTrack =
            skill.delivery.type === 'lunge'
              ? fg.phase === 'cast' && fg.lockedHeading === null
              : fg.phase === 'cast' || fg.pulsesCompleted < skill.pulseTicks.length;
          if (shouldTrack) {
            const tgt = this.unitById(fg.targetId);
            if (tgt && tgt.alive) {
              fg.targetPos = { x: tgt.body.x, z: tgt.body.z };
            }
          }
        } else if (skill.kind === 'selfArea') {
          fg.targetPos = { x: u.body.x, z: u.body.z };
          fg.footprint = {
            kind: 'circle',
            center: { x: u.body.x, z: u.body.z },
            radius: skill.radius!,
            originRadius: u.body.radius,
          };
        } else if (skill.kind === 'cone' && fg.lockedHeading) {
          fg.footprint = {
            kind: 'cone',
            origin: { x: u.body.x, z: u.body.z },
            heading: { x: fg.lockedHeading.x, z: fg.lockedHeading.z },
            range: skill.effectRange!,
            originRadius: u.body.radius,
            degrees: skill.coneDegrees ?? 90,
          };
        } else if (skill.kind === 'line' && fg.lockedHeading) {
          const halfW = Math.max(50, Math.floor((skill.lineWidthMm ?? 600) / 2));
          const beam = resolveLineBeamCorridor(
            u.body,
            fg.lockedHeading,
            skill.range,
            halfW,
            Boolean(skill.pierceCover),
            this.state.obstacles
          );
          fg.footprint = {
            kind: 'capsule',
            from: { x: u.body.x, z: u.body.z },
            to: beam.to,
            radius: halfW,
          };
        } else if (skill.kind === 'dash' && fg.targetPos) {
          const solid = getSolidBodiesForActor(u, this.state.units);
          const remTicks =
            fg.phase === 'cast'
              ? skill.channelTicks!
              : fg.dashStopped
                ? 0
                : fg.remainingTicks ?? 0;
          const end =
            remTicks > 0
              ? predictDashEndpoint(
                  u.body,
                  fg.targetPos,
                  u.body.radius,
                  skill.dashStep!,
                  remTicks,
                  this.arena,
                  this.state.obstacles,
                  solid,
                  this.terrainContext
                )
              : { x: u.body.x, z: u.body.z };
          fg.footprint = {
            kind: 'capsule',
            from: { x: u.body.x, z: u.body.z },
            to: end,
            radius: u.body.radius + (skill.hitRadius ?? 0),
          };
        }
      }
    }
  }

  /**
   * F-07: Expire any statuses on a single unit whose exclusive boundary untilTick <= tick
   * right before applying damage/break at that boundary, emitting exactly one expiration event.
   */
  private expireUnitStatusesAt(unit: UnitState, tick: number, collector: CombatEvent[] | null): void {
    if (!unit.alive) return;
    if (this.isLabV6 && (unit.shieldHp ?? 0) > 0 && (unit.shieldUntilTick ?? 0) <= tick) {
      const expiredAmt = unit.shieldHp!;
      unit.shieldHp = 0;
      unit.shieldUntilTick = 0;
      this.emit(
        tick,
        'shield_expired',
        { actorId: unit.id, targetId: unit.id, amount: expiredAmt },
        collector
      );
    }
    if (unit.statuses.length === 0) return;
    const remaining: StatusState[] = [];
    for (const st of unit.statuses) {
      if (st.untilTick <= tick) {
        if (st.id === 'broken') {
          unit.resources.break = 0;
          this.emit(
            tick,
            'break_end',
            { actorId: unit.id, targetId: unit.id, statusId: 'broken', breakAfter: 0 },
            collector
          );
        } else {
          this.emit(
            tick,
            'status_expired',
            { actorId: unit.id, targetId: unit.id, statusId: st.id },
            collector
          );
        }
      } else {
        remaining.push(st);
      }
    }
    unit.statuses = remaining;
  }

  private applyKnockbackAndWallSlam(
    attacker: UnitState | null,
    victim: UnitState,
    victimBrokenBefore: boolean,
    rawKb: number,
    dir: Heading,
    skillId: string | null,
    displayName: string | null,
    actionId: number | null,
    tick: number,
    collector: CombatEvent[] | null,
    deliveryMeta?: { projectileId?: number | null; zoneId?: number | null; pulseIndex?: number | null }
  ): void {
    if (!victim.alive || rawKb <= 0) return;
    const c = this.tuning.constants;
    if (victim.knockbackStacks > 0 && tick >= victim.knockbackWindowUntilTick) {
      victim.knockbackStacks = 0;
    }

    const brokenBps = victimBrokenBefore ? c.brokenKnockbackBps : 10000;
    const relentlessBps = victim.relentlessActive ? c.relentlessAdvanceKbBps : 10000;
    const drTable = [10000, 5000, 2500, 0] as const;
    const usesDr = rawKb >= c.knockbackDrThresholdMm;
    const drBps = usesDr ? drTable[Math.min(3, victim.knockbackStacks)] : 10000;

    const effKb = Number(
      (BigInt(rawKb) *
        BigInt(c.baseWeight) *
        BigInt(brokenBps) *
        BigInt(relentlessBps) *
        BigInt(drBps)) /
        (BigInt(victim.weight) * 10000n * 10000n * 10000n)
    );

    if (usesDr) {
      victim.knockbackStacks = Math.min(3, victim.knockbackStacks + 1);
      victim.knockbackWindowUntilTick = tick + c.knockbackDrWindowTicks;
    }
    if (effKb <= 0) return;

    const startPos: Vec2 = { x: victim.body.x, z: victim.body.z };
    const dest: Vec2 = {
      x: startPos.x + roundDiv(dir.x * effKb, 10000),
      z: startPos.z + roundDiv(dir.z * effKb, 10000),
    };
    const solid = getSolidBodiesForActor(victim, this.state.units);
    const stopPos = stepTowardPoint(
      startPos,
      dest,
      effKb,
      victim.body.radius,
      this.arena,
      this.state.obstacles,
      solid,
      this.terrainContext
    );
    const actualMm = ceilSqrt(distSqBig(startPos, stopPos));

    if (actualMm > 0) {
      victim.body.x = stopPos.x;
      victim.body.z = stopPos.z;
      this.syncUnitElevation(victim);
      if (attacker) {
        this.state.metrics.units[attacker.id].knockbacksDealt += 1;
      }

      // Dynamic telegraph shift for casting Sentinel Slam / Cleave
      const vFg = victim.actions.foreground;
      if (vFg && (vFg.phase === 'cast' || vFg.phase === 'channel')) {
        const vSkill = this.tuning.skills[vFg.skillId];
        if (vSkill.kind === 'selfArea') {
          vFg.targetPos = { x: stopPos.x, z: stopPos.z };
          vFg.footprint = {
            kind: 'circle',
            center: { x: stopPos.x, z: stopPos.z },
            radius: vSkill.radius!,
            originRadius: victim.body.radius,
          };
        } else if (vSkill.kind === 'cone' && vFg.lockedHeading) {
          vFg.footprint = {
            kind: 'cone',
            origin: { x: stopPos.x, z: stopPos.z },
            heading: { x: vFg.lockedHeading.x, z: vFg.lockedHeading.z },
            range: vSkill.effectRange!,
            originRadius: victim.body.radius,
            degrees: vSkill.coneDegrees ?? 90,
          };
        }
      }

      this.emit(
        tick,
        'knockback',
        {
          actorId: attacker ? attacker.id : null,
          targetId: victim.id,
          skillId,
          displayName,
          actionId,
          pulseIndex: deliveryMeta?.pulseIndex ?? null,
          projectileId: deliveryMeta?.projectileId ?? null,
          zoneId: deliveryMeta?.zoneId ?? null,
          from: { x: startPos.x, y: victim.body.y, z: startPos.z },
          to: { x: stopPos.x, y: victim.body.y, z: stopPos.z },
          amount: actualMm,
          reason: usesDr ? 'heavy' : 'jolt',
        },
        collector
      );
    }

    // Wall-slam bonus: rawKb >= wallSlamMinRawKbMm AND stopped early by >= wallSlamMinStoppedMm against obstacle/boundary
    if (attacker && rawKb >= c.wallSlamMinRawKbMm && effKb - actualMm >= c.wallSlamMinStoppedMm) {
      const probeDist = Math.max(2, Math.min(25, effKb - actualMm));
      const probe: Vec2 = {
        x: stopPos.x + roundDiv(dir.x * probeDist, 10000),
        z: stopPos.z + roundDiv(dir.z * probeDist, 10000),
      };
      if (probe.x === stopPos.x && probe.z === stopPos.z) {
        if (Math.abs(dir.x) >= Math.abs(dir.z)) probe.x += dir.x >= 0 ? 1 : -1;
        else probe.z += dir.z >= 0 ? 1 : -1;
      }

      let hitObstacle: ObstacleState | null = null;
      for (const obs of this.state.obstacles) {
        if (obs.destroyed) continue;
        if (bodyPenetratesObstacle(probe, victim.body.radius, obs)) {
          hitObstacle = obs;
          break;
        }
      }
      const hitBoundary = !hitObstacle && !isBodyInArena(probe, victim.body.radius, this.arena);

      if (hitObstacle || hitBoundary) {
        const slamDmg = Math.max(1, Math.floor((c.wallSlamDamageBase * c.baseWeight) / victim.weight));
        const slamBrk = Math.max(1, Math.floor((c.wallSlamBreakBase * c.baseWeight) / victim.weight));
        this.state.metrics.units[attacker.id].wallSlamsDealt += 1;

        this.emit(
          tick,
          'wall_slam',
          {
            actorId: attacker.id,
            targetId: victim.id,
            obstacleId: hitObstacle ? hitObstacle.id : null,
            skillId,
            displayName: 'Wall Slam',
            actionId,
            pulseIndex: deliveryMeta?.pulseIndex ?? null,
            projectileId: deliveryMeta?.projectileId ?? null,
            zoneId: deliveryMeta?.zoneId ?? null,
            to: unitCenter3(victim),
            contact: hitObstacle ? 'obstacle' : 'boundary',
            contactId: hitObstacle ? hitObstacle.id : null,
            damage: slamDmg,
            breakDamage: slamBrk,
            visual: 'area_impact',
          },
          collector
        );

        this.applyDamageToTarget(
          attacker,
          victim,
          slamDmg,
          slamBrk,
          'clear',
          null,
          true,
          skillId,
          'Wall Slam',
          actionId,
          tick,
          collector,
          deliveryMeta,
          { isWallSlam: true }
        );

        if (hitObstacle && hitObstacle.maxHp > 0 && c.wallSlamObstacleDamage > 0) {
          this.applyObstacleDamage(
            attacker.id,
            hitObstacle,
            c.wallSlamObstacleDamage,
            skillId,
            'Wall Slam',
            actionId,
            tick,
            collector,
            deliveryMeta
          );
        }
      }
    }
  }

  private applyCastPushback(
    attacker: UnitState,
    victim: UnitState,
    rawPb: number,
    skillId: string | null,
    displayName: string | null,
    _actionId: number | null,
    tick: number,
    collector: CombatEvent[] | null,
    deliveryMeta?: { projectileId?: number | null; zoneId?: number | null; pulseIndex?: number | null }
  ): void {
    if (!victim.alive || rawPb <= 0) return;
    const fg = victim.actions.foreground;
    if (!fg || fg.phase !== 'cast' || fg.totalTicks === null || fg.remainingTicks === null) return;

    const c = this.tuning.constants;
    const vSkill = this.tuning.skills[fg.skillId];
    if (!vSkill) return;

    const scaledPb = Math.floor((rawPb * c.baseWeight) / victim.weight);
    const drTable = [10000, 5000, 2500, 0] as const;
    const drBps = drTable[Math.min(3, fg.castPushbackHits)];
    const cap = Math.floor((vSkill.castTicks * c.castPushbackCapBps) / 10000);
    const applied = Math.min(Math.max(0, cap - fg.castPushbackTotal), Math.floor((scaledPb * drBps) / 10000));
    if (applied <= 0) return;

    fg.totalTicks += applied;
    fg.remainingTicks += applied;
    fg.castPushbackTotal += applied;
    fg.castPushbackHits += 1;
    this.state.metrics.units[attacker.id].castPushbackTicksDealt += applied;

    this.emit(
      tick,
      'cast_pushback',
      {
        actorId: attacker.id,
        targetId: victim.id,
        skillId,
        displayName,
        actionId: fg.instanceId,
        pulseIndex: deliveryMeta?.pulseIndex ?? null,
        projectileId: deliveryMeta?.projectileId ?? null,
        zoneId: deliveryMeta?.zoneId ?? null,
        amount: applied,
        reason: fg.skillId,
      },
      collector
    );
  }

  private applyDamageToTarget(
    attacker: UnitState,
    victim: UnitState,
    baseDamage: number,
    baseBreak: number,
    trajectory: TrajectoryResult,
    positionClass: PositionClass | null,
    isSkill: boolean,
    skillId: string | null,
    displayName: string | null,
    actionId: number | null,
    tick: number,
    collector: CombatEvent[] | null,
    deliveryMeta?: { projectileId?: number | null; zoneId?: number | null; pulseIndex?: number | null },
    impactMeta?: {
      attackOriginXZ?: Vec2;
      rawKnockbackMm?: number;
      knockbackDir?: Heading;
      rawCastPushbackTicks?: number;
      isWallSlam?: boolean;
      forceAegisBlocked?: boolean;
    }
  ): { appliedDamage: number; appliedBreak: number; killed: boolean; broke: boolean; aegisBlocked: boolean } {
    // Boundary housekeeping already expired statuses due at `tick` in phase 2
    const victimBrokenBefore = isUnitBrokenAt(victim, tick);
    const vulnBps = getVulnerabilityBpsAt(victim, tick);
    const isCovered = trajectory === 'covered';

    // Directional Aegis Bulwark frontal mitigation & Counter-Bash charge synergy
    let effBaseDamage = baseDamage;
    let effBaseBreak = baseBreak;
    let aegisBlocked = false;
    if (!impactMeta?.isWallSlam && victim.actions.aura && victim.actions.aura.phase === 'channel') {
      const auraSkill = this.tuning.skills[victim.actions.aura.skillId];
      const blockedByFront =
        auraSkill &&
        auraSkill.kind === 'aegis' &&
        (impactMeta?.forceAegisBlocked ||
          (impactMeta?.attackOriginXZ !== undefined &&
            isAttackBlockedByAegis(victim, impactMeta.attackOriginXZ, this.tuning).blocked));
      if (blockedByFront && auraSkill) {
        aegisBlocked = true;
        effBaseDamage =
          effBaseDamage > 0
            ? Math.max(1, Math.floor((effBaseDamage * (auraSkill.frontDamageBps ?? 5000)) / 10000))
            : 0;
        effBaseBreak = Math.floor((effBaseBreak * (auraSkill.frontBreakBps ?? 5000)) / 10000);

        const maxCharges = auraSkill.maxAegisCharges ?? 3;
        victim.aegisCharges = Math.min(maxCharges, victim.aegisCharges + 1);
        const cdRed = auraSkill.blockReduceECooldownTicks ?? 25;
        victim.readyTicks.E = Math.max(tick, victim.readyTicks.E - cdRed);
        this.state.metrics.units[victim.id].aegisBlocks += 1;

        this.emit(
          tick,
          'aegis_block',
          {
            actorId: victim.id,
            targetId: attacker.id,
            skillId: victim.actions.aura.skillId,
            displayName: victim.actions.aura.displayName,
            actionId: victim.actions.aura.instanceId,
            amount: victim.aegisCharges,
            to: unitCenter3(victim),
            visual: 'taunt_ring',
          },
          collector
        );
      }
    }

    let extraMultBps = 10000;
    if (this.isLabV6) {
      const outBps = getOutgoingDamageBps(attacker, tick);
      const inBps = getIncomingDamageBps(victim, tick);
      const hgBps = getHighGroundBonus(
        attacker.elevationMm ?? 0,
        victim.elevationMm ?? 0,
        this.tuning.constants
      ).damageBps;
      if (outBps !== 10000 || inBps !== 10000 || hgBps !== 10000) {
        extraMultBps = Math.max(
          1000,
          Number((BigInt(outBps) * BigInt(inBps) * BigInt(hgBps)) / (10000n * 10000n))
        );
      }
      const markBps = getIncomingBreakBps(victim, tick);
      if (markBps !== 10000 && effBaseBreak > 0) {
        effBaseBreak = Math.max(1, roundDiv(effBaseBreak * markBps, 10000));
      }
    }

    const rawDamage = calculateDamage(
      effBaseDamage,
      isCovered,
      victimBrokenBefore,
      vulnBps,
      this.tuning.constants,
      extraMultBps
    );
    let remainingRawDamage = rawDamage;
    if (this.isLabV6 && remainingRawDamage > 0 && (victim.shieldHp ?? 0) > 0) {
      const absorbed = Math.min(victim.shieldHp!, remainingRawDamage);
      victim.shieldHp = victim.shieldHp! - absorbed;
      remainingRawDamage -= absorbed;
      const vm = this.state.metrics.units[victim.id];
      vm.shieldAbsorbed = (vm.shieldAbsorbed ?? 0) + absorbed;
      this.emit(
        tick,
        'shield_absorbed',
        {
          actorId: attacker.id,
          targetId: victim.id,
          skillId,
          displayName,
          actionId,
          amount: absorbed,
          hpAfter: victim.resources.hp,
          to: unitCenter3(victim),
          visual: 'shield_flash',
        },
        collector
      );
    }

    const appliedDamage = Math.min(victim.resources.hp, remainingRawDamage);
    const appliedBreak = victimBrokenBefore
      ? 0
      : Math.min(victim.resources.maxBreak - victim.resources.break, effBaseBreak);

    victim.resources.hp -= appliedDamage;
    victim.resources.break += appliedBreak;
    if (appliedBreak > 0) {
      victim.lastBreakDamageTick = tick;
    }

    const aMetrics = this.state.metrics.units[attacker.id];
    const vMetrics = this.state.metrics.units[victim.id];
    aMetrics.damageDealt += appliedDamage;
    if (isSkill) aMetrics.skillDamage += appliedDamage;
    else aMetrics.autoDamage += appliedDamage;
    aMetrics.breakDealt += appliedBreak;
    if (positionClass === 'rear') aMetrics.rearHits += 1;
    if (positionClass === 'flank') aMetrics.flankHits += 1;
    vMetrics.damageTaken += appliedDamage;

    if (attacker.team === 'ally' && victim.team === 'enemy' && appliedDamage > 0) {
      victim.threat[attacker.id] = (victim.threat[attacker.id] ?? 0) + appliedDamage;
    }
    if (attacker.team === 'enemy') {
      attacker.chaseTicks = 0;
      attacker.relentlessActive = false;
    }

    this.emit(
      tick,
      'hit',
      {
        actorId: attacker.id,
        targetId: victim.id,
        skillId,
        displayName,
        actionId,
        pulseIndex: deliveryMeta?.pulseIndex ?? null,
        projectileId: deliveryMeta?.projectileId ?? null,
        zoneId: deliveryMeta?.zoneId ?? null,
        from: unitCenter3(attacker),
        to: unitCenter3(victim),
        damage: appliedDamage,
        breakDamage: appliedBreak,
        hpAfter: victim.resources.hp,
        breakAfter: victim.resources.break,
        positionClass,
        trajectory,
        visual: 'damage_number',
      },
      collector
    );

    if (victim.resources.hp <= 0) {
      this.killUnit(victim, attacker.id, tick, collector, {
        skillId,
        displayName,
        actionId,
        pulseIndex: deliveryMeta?.pulseIndex ?? null,
        projectileId: deliveryMeta?.projectileId ?? null,
        zoneId: deliveryMeta?.zoneId ?? null,
      });
      return { appliedDamage, appliedBreak, killed: true, broke: false, aegisBlocked };
    }

    let broke = false;
    if (!victimBrokenBefore && victim.resources.break >= victim.resources.maxBreak) {
      broke = true;
      victim.resources.break = victim.resources.maxBreak;
      const untilTick = tick + this.tuning.constants.brokenDurationTicks;
      victim.statuses.push({
        id: 'broken',
        sourceId: attacker.id,
        startTick: tick,
        untilTick,
        magnitudeBps: this.tuning.constants.brokenDamageBps,
      });
      aMetrics.breaksCaused += 1;

      if (victim.actions.foreground) {
        const fg = victim.actions.foreground;
        victim.actions.foreground = null;
        this.emit(
          tick,
          'skill_cancel',
          {
            actorId: victim.id,
            skillId: fg.skillId,
            displayName: fg.displayName,
            actionId: fg.instanceId,
            phase: fg.phase,
            reason: 'broken',
          },
          collector
        );
      }
      if (victim.actions.aura) {
        this.cancelAura(victim, tick, 'skill_cancel', 'broken', collector);
      }
      victim.queue = [];
      victim.movement =
        victim.team === 'ally'
          ? { kind: 'hold' }
          : { kind: 'guard', post: { x: victim.body.x, z: victim.body.z } };
      victim.blockedTicks = 0;
      victim.chaseTicks = 0;
      victim.relentlessActive = false;

      this.emit(
        tick,
        'break_start',
        {
          actorId: attacker.id,
          targetId: victim.id,
          skillId,
          displayName,
          actionId,
          pulseIndex: deliveryMeta?.pulseIndex ?? null,
          projectileId: deliveryMeta?.projectileId ?? null,
          zoneId: deliveryMeta?.zoneId ?? null,
          statusId: 'broken',
          untilTick,
          breakAfter: victim.resources.break,
          to: unitCenter3(victim),
          visual: 'break_flash',
        },
        collector
      );
    }

    // Apply Knockback + Wall-Slam and Cast Pushback if victim survived & attack was not blocked by frontal Aegis
    if (victim.alive && !aegisBlocked && !impactMeta?.isWallSlam) {
      const rawKb = impactMeta?.rawKnockbackMm ?? 0;
      if (rawKb > 0) {
        const kbOrigin = impactMeta?.attackOriginXZ ?? attacker.body;
        const kbDir =
          impactMeta?.knockbackDir ??
          normalize({ x: victim.body.x - kbOrigin.x, z: victim.body.z - kbOrigin.z }, attacker.heading);
        this.applyKnockbackAndWallSlam(
          attacker,
          victim,
          victimBrokenBefore,
          rawKb,
          kbDir,
          skillId,
          displayName,
          actionId,
          tick,
          collector,
          deliveryMeta
        );
      }
      const rawPb = impactMeta?.rawCastPushbackTicks ?? 0;
      if (victim.alive && !broke && rawPb > 0) {
        this.applyCastPushback(
          attacker,
          victim,
          rawPb,
          skillId,
          displayName,
          actionId,
          tick,
          collector,
          deliveryMeta
        );
      }
    }

    return { appliedDamage, appliedBreak, killed: !victim.alive, broke, aegisBlocked };
  }

  private killUnit(
    victim: UnitState,
    killerId: string,
    tick: number,
    collector: CombatEvent[] | null,
    provenance?: {
      skillId?: string | null;
      displayName?: string | null;
      actionId?: number | null;
      pulseIndex?: number | null;
      projectileId?: number | null;
      zoneId?: number | null;
    }
  ): void {
    if (!victim.alive) return;
    victim.alive = false;
    victim.resources.hp = 0;
    // F-19: Preserve actual velocity completed earlier in this tick (next step resets velocity)
    victim.blockedTicks = 0;
    victim.targetId = null;
    victim.forcedTargetId = null;
    victim.basicAction = null;
    victim.statuses = [];
    victim.queue = [];
    victim.movement = { kind: 'hold' };
    victim.aegisCharges = 0;
    victim.chaseTicks = 0;
    victim.relentlessActive = false;
    this.state.metrics.units[victim.id].deaths += 1;

    if (victim.actions.foreground) {
      victim.actions.foreground = null;
    }
    if (victim.actions.aura) {
      this.cancelAura(victim, tick, 'skill_end', 'death', collector);
    }

    if (victim.team === 'ally') {
      for (const u of this.state.units) {
        if (u.team === 'enemy') {
          if (u.forcedTargetId === victim.id) u.forcedTargetId = null;
          if (u.targetId === victim.id) u.targetId = null;
        }
      }
    }

    for (const u of this.state.units) {
      if (!u.alive || !u.actions.foreground) continue;
      const fg = u.actions.foreground;
      if (fg.targetId !== victim.id) continue;
      const sCfg = this.tuning.skills[fg.skillId];
      // §5.1 Only a still-tracking lunge or unit-bound shot with unreleased pulses loses its target
      const unitDependent =
        (fg.phase === 'cast' || fg.phase === 'channel') &&
        ((sCfg.delivery.type === 'lunge' && fg.phase === 'cast' && fg.lockedHeading === null) ||
          (sCfg.delivery.type === 'direct' && fg.pulsesCompleted < sCfg.pulseTicks.length));
      if (unitDependent) {
        this.emit(
          tick,
          'target_lost',
          {
            actorId: u.id,
            targetId: victim.id,
            skillId: fg.skillId,
            displayName: fg.displayName,
            actionId: fg.instanceId,
          },
          collector
        );
        if (sCfg.recoverTicks > 0) {
          fg.phase = 'recover';
          fg.phaseStartedTick = tick;
          fg.elapsedTicks = 0;
          fg.totalTicks = sCfg.recoverTicks;
          fg.remainingTicks = sCfg.recoverTicks;
          fg.footprint = { kind: 'none' };
          fg.nextPulseTick = null;
          this.emit(
            tick,
            'phase_changed',
            {
              actorId: u.id,
              skillId: fg.skillId,
              displayName: fg.displayName,
              actionId: fg.instanceId,
              phase: 'recover',
              reason: 'target_lost',
            },
            collector
          );
        } else {
          u.actions.foreground = null;
          this.emit(
            tick,
            'skill_end',
            {
              actorId: u.id,
              skillId: fg.skillId,
              displayName: fg.displayName,
              actionId: fg.instanceId,
              reason: 'target_lost',
            },
            collector
          );
        }
      }
    }

    this.emit(
      tick,
      'death',
      {
        actorId: killerId,
        targetId: victim.id,
        skillId: provenance?.skillId ?? null,
        displayName: provenance?.displayName ?? null,
        actionId: provenance?.actionId ?? null,
        pulseIndex: provenance?.pulseIndex ?? null,
        projectileId: provenance?.projectileId ?? null,
        zoneId: provenance?.zoneId ?? null,
        to: unitCenter3(victim),
        hpAfter: 0,
        visual: 'death_burst',
      },
      collector
    );
  }

  private applyHealToTarget(
    healer: UnitState,
    recipient: UnitState,
    configuredHeal: number,
    isSkill: boolean,
    skillId: string | null,
    displayName: string | null,
    actionId: number | null,
    trajectory: TrajectoryResult,
    tick: number,
    collector: CombatEvent[] | null,
    deliveryMeta?: { projectileId?: number | null; zoneId?: number | null; pulseIndex?: number | null }
  ): number {
    if (!recipient.alive) return 0;
    let effHeal = configuredHeal;
    if (this.isLabV6 && effHeal > 0) {
      const outBps = getOutgoingDamageBps(healer, tick);
      if (outBps !== 10000) {
        effHeal = Math.max(1, roundDiv(effHeal * outBps, 10000));
      }
    }
    const appliedHeal = Math.min(recipient.resources.maxHp - recipient.resources.hp, effHeal);
    recipient.resources.hp += appliedHeal;

    const hMetrics = this.state.metrics.units[healer.id];
    hMetrics.healingDone += appliedHeal;
    if (isSkill) hMetrics.skillHealing += appliedHeal;
    else hMetrics.autoHealing += appliedHeal;

    if (healer.team === 'ally' && appliedHeal > 0) {
      const th = ceilDiv(appliedHeal, this.tuning.constants.healThreatDivisor);
      for (const u of this.state.units) {
        if (u.team === 'enemy' && u.alive) {
          u.threat[healer.id] = (u.threat[healer.id] ?? 0) + th;
        }
      }
    }

    this.emit(
      tick,
      'heal',
      {
        actorId: healer.id,
        targetId: recipient.id,
        skillId,
        displayName,
        actionId,
        pulseIndex: deliveryMeta?.pulseIndex ?? null,
        projectileId: deliveryMeta?.projectileId ?? null,
        zoneId: deliveryMeta?.zoneId ?? null,
        from: unitCenter3(healer),
        to: unitCenter3(recipient),
        healing: appliedHeal,
        hpAfter: recipient.resources.hp,
        trajectory,
        visual: 'heal_number',
      },
      collector
    );
    return appliedHeal;
  }

  private applyStatusEffect(
    caster: UnitState,
    recipient: UnitState,
    statusId: StatusId,
    magnitudeBps: number,
    durationTicks: number,
    skillId: string | null,
    displayName: string | null,
    actionId: number | null,
    tick: number,
    collector: CombatEvent[] | null,
    deliveryMeta?: { projectileId?: number | null; zoneId?: number | null; pulseIndex?: number | null }
  ): void {
    if (!recipient.alive || durationTicks <= 0) return;
    const untilTick = tick + durationTicks;
    const existing = recipient.statuses.find((s) => s.id === statusId);
    if (existing) {
      existing.untilTick = Math.max(existing.untilTick, untilTick);
      existing.sourceId = caster.id;
      existing.magnitudeBps = magnitudeBps;
    } else {
      recipient.statuses.push({
        id: statusId,
        sourceId: caster.id,
        startTick: tick,
        untilTick,
        magnitudeBps,
      });
    }
    this.emit(
      tick,
      'status_applied',
      {
        actorId: caster.id,
        targetId: recipient.id,
        skillId,
        displayName,
        actionId,
        pulseIndex: deliveryMeta?.pulseIndex ?? null,
        projectileId: deliveryMeta?.projectileId ?? null,
        zoneId: deliveryMeta?.zoneId ?? null,
        statusId,
        untilTick: existing ? existing.untilTick : untilTick,
        amount: magnitudeBps,
        to: unitCenter3(recipient),
        visual: statusId === 'haste' || statusId === 'fortify' || statusId === 'empower' ? 'buff_pulse' : null,
      },
      collector
    );
  }

  private applyShieldEffect(
    caster: UnitState,
    recipient: UnitState,
    shieldAmount: number,
    durationTicks: number,
    skillId: string | null,
    displayName: string | null,
    actionId: number | null,
    tick: number,
    collector: CombatEvent[] | null,
    deliveryMeta?: { projectileId?: number | null; zoneId?: number | null; pulseIndex?: number | null }
  ): void {
    if (!recipient.alive || !this.isLabV6 || shieldAmount <= 0) return;
    const untilTick = tick + durationTicks;
    recipient.shieldHp = Math.max(recipient.shieldHp ?? 0, shieldAmount);
    recipient.shieldUntilTick = Math.max(recipient.shieldUntilTick ?? 0, untilTick);
    this.emit(
      tick,
      'shield_applied',
      {
        actorId: caster.id,
        targetId: recipient.id,
        skillId,
        displayName,
        actionId,
        pulseIndex: deliveryMeta?.pulseIndex ?? null,
        projectileId: deliveryMeta?.projectileId ?? null,
        zoneId: deliveryMeta?.zoneId ?? null,
        amount: recipient.shieldHp,
        untilTick: recipient.shieldUntilTick,
        to: unitCenter3(recipient),
        visual: 'shield_flash',
      },
      collector
    );
  }

  private applyCleanseEffect(
    caster: UnitState,
    recipient: UnitState,
    breakCleanse: number,
    healAmount: number,
    skillId: string | null,
    displayName: string | null,
    actionId: number | null,
    tick: number,
    collector: CombatEvent[] | null,
    deliveryMeta?: { projectileId?: number | null; zoneId?: number | null; pulseIndex?: number | null }
  ): void {
    if (!recipient.alive) return;
    const removable = new Set<StatusId>(['vulnerable', 'slow', 'weaken', 'marked']);
    const removed: StatusId[] = [];
    recipient.statuses = recipient.statuses.filter((s) => {
      if (removable.has(s.id)) {
        removed.push(s.id);
        return false;
      }
      return true;
    });
    let breakReduced = 0;
    if (breakCleanse > 0 && recipient.resources.break > 0 && !isUnitBrokenAt(recipient, tick)) {
      breakReduced = Math.min(recipient.resources.break, breakCleanse);
      recipient.resources.break -= breakReduced;
    }
    this.emit(
      tick,
      'cleanse',
      {
        actorId: caster.id,
        targetId: recipient.id,
        skillId,
        displayName,
        actionId,
        pulseIndex: deliveryMeta?.pulseIndex ?? null,
        projectileId: deliveryMeta?.projectileId ?? null,
        zoneId: deliveryMeta?.zoneId ?? null,
        amount: breakReduced,
        breakAfter: recipient.resources.break,
        reason: removed.join(',') || 'cleanse',
        to: unitCenter3(recipient),
        visual: 'buff_pulse',
      },
      collector
    );
    if (healAmount > 0) {
      this.applyHealToTarget(
        caster,
        recipient,
        healAmount,
        true,
        skillId,
        displayName,
        actionId,
        'clear',
        tick,
        collector,
        deliveryMeta
      );
    }
  }

  private applyPullEffect(
    caster: UnitState,
    victim: UnitState,
    pullCenter: Vec2,
    rawPullMm: number,
    skillId: string | null,
    displayName: string | null,
    actionId: number | null,
    tick: number,
    collector: CombatEvent[] | null,
    deliveryMeta?: { projectileId?: number | null; zoneId?: number | null; pulseIndex?: number | null }
  ): void {
    if (!victim.alive || rawPullMm <= 0) return;
    const dx = pullCenter.x - victim.body.x;
    const dz = pullCenter.z - victim.body.z;
    if (dx === 0 && dz === 0) return;
    const c = this.tuning.constants;
    const effPull = Math.max(0, Math.floor((rawPullMm * c.baseWeight) / victim.weight));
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
    const solid = getSolidBodiesForActor(victim, this.state.units);
    const stopPos = stepTowardPoint(
      startPos,
      dest,
      maxPull,
      victim.body.radius,
      this.arena,
      this.state.obstacles,
      solid,
      this.terrainContext
    );
    const moved = ceilSqrt(distSqBig(startPos, stopPos));
    if (moved > 0) {
      victim.body.x = stopPos.x;
      victim.body.z = stopPos.z;
      this.syncUnitElevation(victim);
      this.emit(
        tick,
        'pull',
        {
          actorId: caster.id,
          targetId: victim.id,
          skillId,
          displayName,
          actionId,
          pulseIndex: deliveryMeta?.pulseIndex ?? null,
          projectileId: deliveryMeta?.projectileId ?? null,
          zoneId: deliveryMeta?.zoneId ?? null,
          from: { x: startPos.x, y: victim.body.y, z: startPos.z },
          to: { x: stopPos.x, y: victim.body.y, z: stopPos.z },
          amount: moved,
        },
        collector
      );
    }
  }

  private spawnDynamicHazard(
    caster: UnitState,
    skillId: string,
    skill: SkillConfig,
    actionId: number | null,
    center: Vec2,
    tick: number,
    collector: CombatEvent[] | null
  ): void {
    if (!this.isLabV6 || !this.state.dynamicHazards) return;
    const id = this.state.nextDynamicHazardId ?? 1;
    this.state.nextDynamicHazardId = id + 1;
    const tele = skill.telegraphTicks ?? 0;
    const activeTick = tick + tele;
    const expireTick = activeTick + (skill.durationTicks ?? 60);
    const pulseInterval = skill.pulseIntervalTicks ?? 10;
    const haz: DynamicHazardState = {
      id,
      actorId: caster.id,
      team: caster.team,
      skillId,
      displayName: skill.displayName,
      center: { x: center.x, z: center.z },
      radius: skill.radius ?? 1500,
      createdTick: tick,
      activeTick,
      expireTick,
      pulseIntervalTicks: pulseInterval,
      nextPulseTick: activeTick,
      damage: skill.damage ?? 0,
      break: skill.break ?? 0,
      affectsTeams: skill.affectsTeams ?? 'enemy',
      statusId: skill.statusId ?? null,
      statusDurationTicks: skill.statusDurationTicks ?? 0,
      statusMagnitudeBps: skill.statusMagnitudeBps ?? 10000,
      knockbackMm: skill.knockbackMm,
    };
    this.state.dynamicHazards.push(haz);
    this.emit(
      tick,
      'dynamic_hazard_spawn',
      {
        actorId: caster.id,
        skillId,
        displayName: skill.displayName,
        actionId,
        to: { x: center.x, y: 0, z: center.z },
        footprint: { kind: 'circle', center: { ...center }, radius: haz.radius, originRadius: 0 },
        untilTick: expireTick,
        visual: 'hazard_pulse',
      },
      collector
    );
  }

  private applySkillEffectToRecipient(
    attacker: UnitState,
    v: UnitState,
    skillId: string,
    skill: SkillConfig,
    actionId: number | null,
    originXZ: Vec2,
    damageTraj: TrajectoryResult,
    tick: number,
    collector: CombatEvent[] | null,
    meta: { projectileId?: number | null; zoneId?: number | null; pulseIndex?: number | null },
    kbDir?: Heading,
    forceAegisBlocked = false
  ): void {
    if (!v.alive) return;
    if (skill.kind === 'heal') {
      this.applyHealToTarget(attacker, v, skill.heal!, true, skillId, skill.displayName, actionId, 'clear', tick, collector, meta);
      return;
    }
    if (skill.kind === 'areaHeal') {
      this.applyHealToTarget(attacker, v, skill.heal!, true, skillId, skill.displayName, actionId, 'clear', tick, collector, meta);
      if ((skill.shieldAmount ?? 0) > 0 && (skill.durationTicks ?? 0) > 0) {
        this.applyShieldEffect(attacker, v, skill.shieldAmount!, skill.durationTicks!, skillId, skill.displayName, actionId, tick, collector, meta);
      }
      return;
    }
    if (skill.kind === 'shield') {
      this.applyShieldEffect(attacker, v, skill.shieldAmount!, skill.durationTicks!, skillId, skill.displayName, actionId, tick, collector, meta);
      return;
    }
    if (skill.kind === 'buff') {
      this.applyStatusEffect(attacker, v, skill.statusId!, skill.magnitudeBps!, skill.durationTicks!, skillId, skill.displayName, actionId, tick, collector, meta);
      return;
    }
    if (skill.kind === 'cleanse') {
      this.applyCleanseEffect(attacker, v, skill.breakCleanse ?? 0, skill.heal ?? 0, skillId, skill.displayName, actionId, tick, collector, meta);
      return;
    }
    if (skill.kind === 'debuff') {
      if ((skill.damage ?? 0) > 0 || (skill.break ?? 0) > 0) {
        this.applyDamageToTarget(
          attacker,
          v,
          skill.damage ?? 0,
          skill.break ?? 0,
          damageTraj,
          null,
          true,
          skillId,
          skill.displayName,
          actionId,
          tick,
          collector,
          meta,
          {
            attackOriginXZ: originXZ,
            rawKnockbackMm: skill.knockbackMm,
            knockbackDir: kbDir,
            rawCastPushbackTicks: skill.castPushbackTicks,
            forceAegisBlocked,
          }
        );
      }
      if (v.alive) {
        this.applyStatusEffect(attacker, v, skill.statusId!, skill.magnitudeBps!, skill.durationTicks!, skillId, skill.displayName, actionId, tick, collector, meta);
      }
      return;
    }
    if (skill.kind === 'pull') {
      if ((skill.damage ?? 0) > 0 || (skill.break ?? 0) > 0) {
        this.applyDamageToTarget(
          attacker,
          v,
          skill.damage ?? 0,
          skill.break ?? 0,
          damageTraj,
          null,
          true,
          skillId,
          skill.displayName,
          actionId,
          tick,
          collector,
          meta,
          {
            attackOriginXZ: originXZ,
            rawKnockbackMm: 0,
            rawCastPushbackTicks: skill.castPushbackTicks,
            forceAegisBlocked,
          }
        );
      }
      if (v.alive) {
        this.applyPullEffect(attacker, v, originXZ, skill.pullMm ?? 1200, skillId, skill.displayName, actionId, tick, collector, meta);
      }
      return;
    }
    // Default damage skill (line, damage, area, cone, selfArea)
    this.applyDamageToTarget(
      attacker,
      v,
      skill.damage ?? 0,
      skill.break ?? 0,
      damageTraj,
      null,
      true,
      skillId,
      skill.displayName,
      actionId,
      tick,
      collector,
      meta,
      {
        attackOriginXZ: originXZ,
        rawKnockbackMm: skill.knockbackMm,
        knockbackDir: kbDir,
        rawCastPushbackTicks: skill.castPushbackTicks,
        forceAegisBlocked,
      }
    );
  }

  private applyObstacleDamage(
    actorId: string,
    obs: ObstacleState,
    obstacleDamage: number,
    skillId: string | null,
    displayName: string | null,
    actionId: number | null,
    tick: number,
    collector: CombatEvent[] | null,
    deliveryMeta?: { projectileId?: number | null; zoneId?: number | null; pulseIndex?: number | null }
  ): void {
    if (obstacleDamage <= 0 || obs.destroyed || obs.maxHp <= 0) return;
    const applied = Math.min(obs.hp, obstacleDamage);
    obs.hp -= applied;
    this.emit(
      tick,
      'obstacle_damage',
      {
        actorId,
        obstacleId: obs.id,
        skillId,
        displayName,
        actionId,
        pulseIndex: deliveryMeta?.pulseIndex ?? null,
        projectileId: deliveryMeta?.projectileId ?? null,
        zoneId: deliveryMeta?.zoneId ?? null,
        amount: applied,
        hpAfter: obs.hp,
      },
      collector
    );
    if (obs.hp <= 0) {
      obs.destroyed = true;
      obs.hp = 0;
      this.state.metrics.obstaclesDestroyed += 1;
      this.emit(
        tick,
        'obstacle_destroyed',
        {
          actorId,
          obstacleId: obs.id,
          skillId,
          displayName,
          actionId,
          pulseIndex: deliveryMeta?.pulseIndex ?? null,
          projectileId: deliveryMeta?.projectileId ?? null,
          zoneId: deliveryMeta?.zoneId ?? null,
        },
        collector
      );
    }
  }

  private applyInterruptToTarget(
    attacker: UnitState,
    victim: UnitState,
    skillId: string,
    actionId: number,
    tick: number,
    collector: CombatEvent[] | null,
    deliveryMeta?: { projectileId?: number | null; zoneId?: number | null; pulseIndex?: number | null }
  ): void {
    if (!victim.alive || isUnitBrokenAt(victim, tick)) return;

    let interruptedAny = false;
    const fg = victim.actions.foreground;
    if (fg && (fg.phase === 'cast' || fg.phase === 'channel')) {
      interruptedAny = true;
      const vSkill = this.tuning.skills[fg.skillId];
      this.emit(
        tick,
        'skill_interrupt',
        {
          actorId: attacker.id,
          targetId: victim.id,
          skillId: fg.skillId,
          displayName: fg.displayName,
          actionId: fg.instanceId,
          pulseIndex: deliveryMeta?.pulseIndex ?? null,
          projectileId: deliveryMeta?.projectileId ?? null,
          zoneId: deliveryMeta?.zoneId ?? null,
          phase: fg.phase,
          to: unitCenter3(victim),
          visual: 'interrupt_flash',
          reason: skillId,
        },
        collector
      );
      if (vSkill.recoverTicks > 0) {
        fg.phase = 'recover';
        fg.phaseStartedTick = tick;
        fg.elapsedTicks = 0;
        fg.totalTicks = vSkill.recoverTicks;
        fg.remainingTicks = vSkill.recoverTicks;
        fg.footprint = { kind: 'none' };
        fg.nextPulseTick = null;
        this.emit(
          tick,
          'phase_changed',
          {
            actorId: victim.id,
            skillId: fg.skillId,
            displayName: fg.displayName,
            actionId: fg.instanceId,
            phase: 'recover',
            reason: 'interrupted',
          },
          collector
        );
      } else {
        victim.actions.foreground = null;
        this.emit(
          tick,
          'skill_end',
          {
            actorId: victim.id,
            skillId: fg.skillId,
            displayName: fg.displayName,
            actionId: fg.instanceId,
            reason: 'interrupted',
          },
          collector
        );
      }
    }

    if (victim.actions.aura) {
      interruptedAny = true;
      this.cancelAura(victim, tick, 'skill_interrupt', `interrupted_by_${actionId}`, collector);
    }

    if (interruptedAny) {
      this.state.metrics.units[attacker.id].interrupts += 1;
    }
  }

  private resolveActiveSkillEffects(
    _stepStartTick: number,
    nextTick: number,
    brokenAtStepStart: ReadonlySet<string>,
    pendingDashHits: Map<string, PendingDashHits>,
    collector: CombatEvent[] | null
  ): void {
    for (const actor of this.state.units) {
      if (!actor.alive || brokenAtStepStart.has(actor.id) || isUnitBrokenAt(actor, nextTick)) continue;
      const fg = actor.actions.foreground;
      if (!fg || fg.phase !== 'channel') continue;
      const skill = this.tuning.skills[fg.skillId];

      // 1. Apply dash hits collected during phase 3 movement
      if (skill.delivery.type === 'dash') {
        const pending = pendingDashHits.get(actor.id);
        if (!pending || pending.actionId !== fg.instanceId) continue;
        for (const vid of pending.victimIds) {
          const victim = this.unitById(vid);
          if (!victim || !victim.alive) continue;
          if (fg.hitIds.includes(victim.id)) continue;
          fg.hitIds.push(victim.id);
          this.applyDamageToTarget(
            actor,
            victim,
            skill.damage!,
            skill.break!,
            'clear',
            null,
            true,
            fg.skillId,
            fg.displayName,
            fg.instanceId,
            nextTick,
            collector,
            undefined,
            {
              attackOriginXZ: pending.from,
              rawKnockbackMm: skill.knockbackMm,
              knockbackDir: normalize(
                { x: victim.body.x - pending.from.x, z: victim.body.z - pending.from.z },
                fg.lockedHeading ?? actor.heading
              ),
              rawCastPushbackTicks: skill.castPushbackTicks,
            }
          );
        }
        continue;
      }

      // 2. Scheduled pulse ticks (1-based active tick = fg.elapsedTicks + 1)
      const activeTick = fg.elapsedTicks + 1;
      const pulseIndex = skill.pulseTicks.indexOf(activeTick);
      if (pulseIndex === -1) continue;

      this.executeSkillPulse(actor, fg, skill, pulseIndex, nextTick, collector);
      fg.pulsesCompleted += 1;

      if (actor.actions.foreground === fg && fg.phase === 'channel') {
        const nextPulse = skill.pulseTicks.find((p) => p > activeTick) ?? null;
        fg.nextPulseTick = nextPulse;
      } else {
        fg.nextPulseTick = null;
      }
    }
  }

  private executeSkillPulse(
    actor: UnitState,
    fg: ActionState,
    skill: SkillConfig,
    pulseIndex: number,
    nextTick: number,
    collector: CombatEvent[] | null
  ): void {
    const del = skill.delivery;

    if (del.type === 'lunge') {
      const heading = fg.lockedHeading ?? actor.heading;
      const fp: Extract<Footprint, { kind: 'cone' }> = {
        kind: 'cone',
        origin: { x: actor.body.x, z: actor.body.z },
        heading: { x: heading.x, z: heading.z },
        range: skill.range,
        originRadius: actor.body.radius,
        degrees: 90,
      };
      const zoneId = this.state.nextZoneId++;
      const totalDur = del.travelTicks + del.activeTicks;
      const empoweredCharges = skill.kind === 'interrupt' && actor.aegisCharges > 0 ? actor.aegisCharges : 0;
      if (empoweredCharges > 0) {
        actor.aegisCharges = 0;
      }
      const zone: ActiveZoneState = {
        id: zoneId,
        actorId: actor.id,
        team: actor.team,
        source: 'skill',
        skillId: fg.skillId,
        actionId: fg.instanceId,
        pulseIndex,
        targetId: fg.targetId,
        launchTick: nextTick,
        footprint: fp,
        activeTick: nextTick + del.travelTicks,
        endTick: nextTick + totalDur,
        remainingTicks: totalDur,
        hitIds: [],
        ...(empoweredCharges > 0 ? { empoweredCharges } : {}),
      };
      this.state.activeZones.push(zone);

      this.emit(
        nextTick,
        'skill_pulse',
        {
          actorId: actor.id,
          targetId: fg.targetId,
          skillId: fg.skillId,
          displayName: fg.displayName,
          actionId: fg.instanceId,
          pulseIndex,
          zoneId,
          phase: 'channel',
          from: unitCenter3(actor),
          footprint: fp,
          visual: null,
        },
        collector
      );
      this.emit(
        nextTick,
        'zone_spawn',
        {
          actorId: actor.id,
          targetId: fg.targetId,
          skillId: fg.skillId,
          displayName: fg.displayName,
          actionId: fg.instanceId,
          pulseIndex,
          zoneId,
          from: unitCenter3(actor),
          footprint: fp,
          durationTicks: totalDur,
          visual: null,
        },
        collector
      );
      return;
    }

    if (skill.kind === 'line' && (del.type === 'wave' || del.type === 'direct')) {
      const heading =
        fg.lockedHeading ??
        (fg.targetPos && (fg.targetPos.x !== actor.body.x || fg.targetPos.z !== actor.body.z)
          ? normalize({ x: fg.targetPos.x - actor.body.x, z: fg.targetPos.z - actor.body.z }, actor.heading)
          : actor.heading);
      const halfW = Math.max(50, Math.floor((skill.lineWidthMm ?? 600) / 2));
      const beam = resolveLineBeamCorridor(
        actor.body,
        heading,
        skill.range,
        halfW,
        Boolean(skill.pierceCover),
        this.state.obstacles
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
      const zoneId = this.state.nextZoneId++;
      const totalDur = travelTicks + activeTicks;
      const zone: ActiveZoneState = {
        id: zoneId,
        actorId: actor.id,
        team: actor.team,
        source: 'skill',
        skillId: fg.skillId,
        actionId: fg.instanceId,
        pulseIndex,
        targetId: fg.targetId,
        launchTick: nextTick,
        footprint: fp,
        activeTick: nextTick + travelTicks,
        endTick: nextTick + totalDur,
        remainingTicks: totalDur,
        hitIds: [],
      };
      this.state.activeZones.push(zone);

      this.emit(
        nextTick,
        'skill_pulse',
        {
          actorId: actor.id,
          targetId: fg.targetId,
          skillId: fg.skillId,
          displayName: fg.displayName,
          actionId: fg.instanceId,
          pulseIndex,
          zoneId,
          phase: 'channel',
          from: unitCenter3(actor),
          footprint: fp,
          visual: null,
        },
        collector
      );
      this.emit(
        nextTick,
        'zone_spawn',
        {
          actorId: actor.id,
          targetId: fg.targetId,
          skillId: fg.skillId,
          displayName: fg.displayName,
          actionId: fg.instanceId,
          pulseIndex,
          zoneId,
          from: unitCenter3(actor),
          footprint: fp,
          durationTicks: totalDur,
          visual: null,
        },
        collector
      );
      return;
    }

    if (del.type === 'wave') {
      let fp: Extract<Footprint, { kind: 'cone' | 'circle' | 'capsule' }>;
      if (skill.kind === 'cone') {
        fp = {
          kind: 'cone',
          origin: { x: actor.body.x, z: actor.body.z },
          heading: { ...(fg.lockedHeading ?? actor.heading) },
          range: skill.effectRange!,
          originRadius: actor.body.radius,
          degrees: skill.coneDegrees ?? 90,
        };
      } else if (skill.target === 'point' && fg.targetPos) {
        fp = {
          kind: 'circle',
          center: { x: fg.targetPos.x, z: fg.targetPos.z },
          radius: skill.radius ?? skill.range,
          originRadius: 0,
        };
      } else {
        fp = {
          kind: 'circle',
          center: { x: actor.body.x, z: actor.body.z },
          radius: skill.radius ?? skill.range,
          originRadius: actor.body.radius,
        };
      }
      const zoneId = this.state.nextZoneId++;
      const totalDur = del.travelTicks + del.activeTicks;
      const empoweredCharges = skill.kind === 'interrupt' && actor.aegisCharges > 0 ? actor.aegisCharges : 0;
      if (empoweredCharges > 0) {
        actor.aegisCharges = 0;
      }
      const zone: ActiveZoneState = {
        id: zoneId,
        actorId: actor.id,
        team: actor.team,
        source: 'skill',
        skillId: fg.skillId,
        actionId: fg.instanceId,
        pulseIndex,
        targetId: fg.targetId,
        launchTick: nextTick,
        footprint: fp,
        activeTick: nextTick + del.travelTicks,
        endTick: nextTick + totalDur,
        remainingTicks: totalDur,
        hitIds: [],
        ...(empoweredCharges > 0 ? { empoweredCharges } : {}),
      };
      this.state.activeZones.push(zone);

      this.emit(
        nextTick,
        'skill_pulse',
        {
          actorId: actor.id,
          targetId: fg.targetId,
          skillId: fg.skillId,
          displayName: fg.displayName,
          actionId: fg.instanceId,
          pulseIndex,
          zoneId,
          phase: 'channel',
          from: unitCenter3(actor),
          footprint: fp,
          visual: null,
        },
        collector
      );
      this.emit(
        nextTick,
        'zone_spawn',
        {
          actorId: actor.id,
          targetId: fg.targetId,
          skillId: fg.skillId,
          displayName: fg.displayName,
          actionId: fg.instanceId,
          pulseIndex,
          zoneId,
          from: unitCenter3(actor),
          footprint: fp,
          durationTicks: totalDur,
          visual: null,
        },
        collector
      );
      return;
    }

    if (del.type === 'instant') {
      const center: Vec2 = fg.targetPos ?? { x: actor.body.x, z: actor.body.z };
      const rad = skill.radius ?? 0;
      const fp: Footprint =
        rad > 0
          ? { kind: 'circle', center: { ...center }, radius: rad, originRadius: 0 }
          : fg.targetId
            ? { kind: 'unit', targetId: fg.targetId, range: skill.range }
            : { kind: 'circle', center: { ...center }, radius: actor.body.radius, originRadius: 0 };

      this.emit(
        nextTick,
        'skill_pulse',
        {
          actorId: actor.id,
          targetId: fg.targetId,
          skillId: fg.skillId,
          displayName: fg.displayName,
          actionId: fg.instanceId,
          pulseIndex,
          phase: 'channel',
          from: unitCenter3(actor),
          to: { x: center.x, y: 0, z: center.z },
          footprint: fp,
          visual: skill.kind === 'shield' ? 'shield_flash' : skill.kind === 'buff' || skill.kind === 'cleanse' ? 'buff_pulse' : 'area_impact',
        },
        collector
      );

      if (skill.kind === 'placeHazard') {
        this.spawnDynamicHazard(actor, fg.skillId, skill, fg.instanceId, center, nextTick, collector);
        return;
      }

      const isAllySkill =
        skill.kind === 'heal' ||
        skill.kind === 'areaHeal' ||
        skill.kind === 'shield' ||
        skill.kind === 'buff' ||
        skill.kind === 'cleanse';
      const meta = { projectileId: null, zoneId: null, pulseIndex };
      const originXZ: Vec2 = skill.kind === 'pull' && skill.target === 'self' ? { x: actor.body.x, z: actor.body.z } : center;

      for (const v of this.state.units) {
        if (!v.alive) continue;
        const teamOk = isAllySkill ? v.team === actor.team : v.team !== actor.team;
        if (!teamOk) continue;
        const inEffect =
          rad > 0
            ? distSqBig(center, v.body) <= BigInt(rad + v.body.radius) * BigInt(rad + v.body.radius)
            : fg.targetId
              ? v.id === fg.targetId
              : v.id === actor.id;
        if (!inEffect) continue;
        const kbDir = normalize({ x: v.body.x - originXZ.x, z: v.body.z - originXZ.z }, actor.heading);
        this.applySkillEffectToRecipient(
          actor,
          v,
          fg.skillId,
          skill,
          fg.instanceId,
          originXZ,
          'clear',
          nextTick,
          collector,
          meta,
          kbDir
        );
      }
      return;
    }

    if (del.type === 'direct') {
      const tgt = fg.targetId ? this.unitById(fg.targetId) : undefined;
      if (skill.target === 'enemy' || skill.target === 'ally') {
        if (!tgt || !tgt.alive) {
          this.emit(
            nextTick,
            'skill_pulse',
            {
              actorId: actor.id,
              targetId: fg.targetId,
              skillId: fg.skillId,
              displayName: fg.displayName,
              actionId: fg.instanceId,
              pulseIndex,
              phase: 'channel',
              from: unitCenter3(actor),
              trajectory: 'blocked',
              visual: null,
            },
            collector
          );
          this.emit(
            nextTick,
            'miss',
            {
              actorId: actor.id,
              targetId: fg.targetId,
              skillId: fg.skillId,
              displayName: fg.displayName,
              actionId: fg.instanceId,
              pulseIndex,
              reason: 'target_dead',
            },
            collector
          );
          return;
        }

        if (!isUnitInRange(actor.body, tgt.body, skill.range)) {
          this.emit(
            nextTick,
            'skill_pulse',
            {
              actorId: actor.id,
              targetId: tgt.id,
              skillId: fg.skillId,
              displayName: fg.displayName,
              actionId: fg.instanceId,
              pulseIndex,
              phase: 'channel',
              from: unitCenter3(actor),
              to: unitCenter3(tgt),
              visual: null,
            },
            collector
          );
          this.emit(
            nextTick,
            'miss',
            {
              actorId: actor.id,
              targetId: tgt.id,
              skillId: fg.skillId,
              displayName: fg.displayName,
              actionId: fg.instanceId,
              pulseIndex,
              reason: 'out_of_range',
            },
            collector
          );
          return;
        }
      }

      const aim: Vec2 = tgt && tgt.alive ? { x: tgt.body.x, z: tgt.body.z } : (fg.targetPos ?? { x: actor.body.x, z: actor.body.z });
      fg.targetPos = { ...aim };
      if ((tgt && tgt.id !== actor.id) || (aim.x !== actor.body.x || aim.z !== actor.body.z)) {
        actor.heading = normalize(
          { x: aim.x - actor.body.x, z: aim.z - actor.body.z },
          actor.heading
        );
      }

      const params = computeDirectFlightParams(
        actor.body,
        aim,
        actor.body.radius,
        skill.range,
        del.speedMmPerTick,
        this.tuning.constants.directGroundHeight,
        actor.elevationMm ?? 0
      );
      const projId = this.state.nextProjectileId++;
      const actorElev = actor.elevationMm ?? 0;
      const targetElev = tgt
        ? (tgt.elevationMm ?? 0)
        : this.isLabV6
          ? getGroundElevationAt(aim, this.scenario.platforms ?? [], this.scenario.ramps ?? [])
          : actorElev;
      const aimY =
        this.isLabV6 && targetElev !== actorElev
          ? targetElev + this.tuning.constants.directGroundHeight
          : undefined;
      const proj: ProjectileState = {
        id: projId,
        actorId: actor.id,
        team: actor.team,
        source: 'skill',
        skillId: fg.skillId,
        actionId: fg.instanceId,
        pulseIndex,
        targetId: tgt ? tgt.id : fg.targetId,
        launchTick: nextTick,
        type: 'direct',
        filter: del.filter,
        start: params.start,
        aim,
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
      this.state.projectiles.push(proj);

      const intendedTo: Vec3 = {
        x: aim.x,
        y: aim.x === actor.body.x && aim.z === actor.body.z ? 0 : (actor.elevationMm ?? 0) + this.tuning.constants.directGroundHeight,
        z: aim.z,
      };
      this.emit(
        nextTick,
        'skill_pulse',
        {
          actorId: actor.id,
          targetId: tgt ? tgt.id : fg.targetId,
          skillId: fg.skillId,
          displayName: fg.displayName,
          actionId: fg.instanceId,
          pulseIndex,
          projectileId: projId,
          phase: 'channel',
          from: params.start,
          to: intendedTo,
          visual: null,
        },
        collector
      );
      this.emit(
        nextTick,
        'projectile_launch',
        {
          actorId: actor.id,
          targetId: tgt ? tgt.id : fg.targetId,
          skillId: fg.skillId,
          displayName: fg.displayName,
          actionId: fg.instanceId,
          pulseIndex,
          projectileId: projId,
          from: params.start,
          to: intendedTo,
          visual: null,
        },
        collector
      );
      return;
    }

    if (del.type === 'arc' && fg.targetPos) {
      const aim: Vec2 = { x: fg.targetPos.x, z: fg.targetPos.z };
      const params = computeArcFlightParams(
        actor.body,
        aim,
        del.speedMmPerTick,
        this.tuning.constants.arcHeight
      );
      const arcFilter =
        skill.kind === 'areaHeal' ||
        skill.kind === 'shield' ||
        skill.kind === 'buff' ||
        skill.kind === 'cleanse'
          ? 'ally_only'
          : 'all_bodies';
      const projId = this.state.nextProjectileId++;
      const proj: ProjectileState = {
        id: projId,
        actorId: actor.id,
        team: actor.team,
        source: 'skill',
        skillId: fg.skillId,
        actionId: fg.instanceId,
        pulseIndex,
        targetId: fg.targetId,
        launchTick: nextTick,
        type: 'arc',
        filter: arcFilter,
        start: params.start,
        aim,
        prevPos: { ...params.start },
        pos: { ...params.start },
        radius: 0,
        splashRadius: skill.radius ?? 0,
        speedMmPerTick: del.speedMmPerTick,
        maxDistance: params.maxDistance,
        flightTicks: params.flightTicks,
        remainingTicks: params.flightTicks,
        coveredBy: [],
        arcOverWalls: [],
      };
      this.state.projectiles.push(proj);

      const intendedTo: Vec3 = { x: aim.x, y: 0, z: aim.z };
      const intendedFp: Footprint = {
        kind: 'circle',
        center: aim,
        radius: skill.radius!,
        originRadius: 0,
      };
      this.emit(
        nextTick,
        'skill_pulse',
        {
          actorId: actor.id,
          targetId: fg.targetId,
          skillId: fg.skillId,
          displayName: fg.displayName,
          actionId: fg.instanceId,
          pulseIndex,
          projectileId: projId,
          phase: 'channel',
          from: params.start,
          to: intendedTo,
          footprint: intendedFp,
          visual: null,
        },
        collector
      );
      this.emit(
        nextTick,
        'projectile_launch',
        {
          actorId: actor.id,
          targetId: fg.targetId,
          skillId: fg.skillId,
          displayName: fg.displayName,
          actionId: fg.instanceId,
          pulseIndex,
          projectileId: projId,
          from: params.start,
          to: intendedTo,
          visual: null,
        },
        collector
      );
    }
  }

  private resolveProjectileFlight(nextTick: number, collector: CombatEvent[] | null): void {
    if (this.state.projectiles.length === 0) return;
    const active = [...this.state.projectiles].sort((a, b) => a.id - b.id);
    const remaining: ProjectileState[] = [];

    for (const proj of active) {
      if (proj.launchTick >= nextTick) {
        remaining.push(proj);
        continue;
      }
      const k = nextTick - proj.launchTick;
      const nextSample = sampleProjectilePosition(proj, this.tuning.constants.arcHeight, k);
      const segStart: Vec3 = { x: proj.pos.x, y: proj.pos.y, z: proj.pos.z };
      const step = solveProjectileChord(
        proj,
        segStart,
        nextSample,
        k,
        this.arena,
        this.state.obstacles,
        this.state.units,
        this.tuning.constants.directGroundHeight,
        this.terrainElevationRefs?.platforms,
        this.terrainElevationRefs?.ramps
      );

      proj.prevPos = segStart;
      proj.pos = step.nextPos;
      proj.coveredBy = step.coveredBy;
      proj.arcOverWalls = step.arcOverWalls;
      proj.remainingTicks = Math.max(0, proj.launchTick + proj.flightTicks - nextTick);

      if (!step.impacted) {
        remaining.push(proj);
        continue;
      }

      // Remove immediately and resolve burst fully before next projectile ID (§4.5)
      const attacker = this.unitById(proj.actorId)!;
      const uCfg = this.tuning.units[attacker.unit];
      const skill = proj.skillId ? this.tuning.skills[proj.skillId] : null;
      const displayName =
        proj.source === 'skill' && skill
          ? skill.displayName
          : proj.source === 'autoHeal' && uCfg.autoHeal
            ? uCfg.autoHeal.displayName
            : uCfg.auto.displayName;
      const obsDmg =
        proj.source === 'skill' && skill
          ? skill.delivery.type === 'arc'
            ? (skill.obstacleDamage ?? 0)
            : skill.delivery.type === 'direct'
              ? skill.delivery.obstacleDamage
              : 0
          : proj.source === 'auto'
            ? uCfg.auto.delivery.obstacleDamage
            : 0;

      const directBottom = this.tuning.constants.directGroundHeight - proj.radius;
      const contactedBoxId = step.contact === 'obstacle' ? step.contactId : null;
      const occludingShieldUnit =
        step.contact === 'shield' && step.contactId ? (this.unitById(step.contactId) ?? null) : null;
      const impactXZ: Vec2 = { x: step.nextPos.x, z: step.nextPos.z };
      const recipients = collectBurstRecipients(
        impactXZ,
        proj.splashRadius,
        proj.type,
        proj.filter,
        proj.team,
        directBottom,
        contactedBoxId,
        obsDmg > 0,
        this.state.units,
        this.state.obstacles,
        occludingShieldUnit
      );

      const impactTraj: TrajectoryResult =
        step.contact === 'obstacle'
          ? 'blocked'
          : proj.coveredBy.length > 0
            ? 'covered'
            : 'clear';
      const burstFp: Footprint = {
        kind: 'circle',
        center: impactXZ,
        radius: proj.splashRadius,
        originRadius: 0,
      };
      const meta = {
        projectileId: proj.id,
        zoneId: null,
        pulseIndex: proj.pulseIndex,
      };

      this.emit(
        nextTick,
        'projectile_impact',
        {
          actorId: proj.actorId,
          targetId: proj.targetId,
          skillId: proj.skillId,
          displayName,
          actionId: proj.actionId,
          pulseIndex: proj.pulseIndex,
          projectileId: proj.id,
          from: segStart,
          to: step.nextPos,
          footprint: burstFp,
          contact: step.contact,
          contactId: step.contactId,
          coveredBy: proj.coveredBy,
          arcOverWalls: proj.arcOverWalls,
          trajectory: impactTraj,
          relatedIds: recipients.units.map((u) => u.id),
          visual: 'area_impact',
          durationTicks: 3,
        },
        collector
      );

      const damageTraj: TrajectoryResult =
        proj.type === 'direct' && proj.coveredBy.length > 0 ? 'covered' : 'clear';

      // If placeHazard delivered by projectile, spawn the dynamic hazard at impact point!
      if (proj.source === 'skill' && skill && skill.kind === 'placeHazard') {
        this.spawnDynamicHazard(attacker, proj.skillId!, skill, proj.actionId, impactXZ, nextTick, collector);
      } else {
        // Resolve unit recipients in canonical order, then obstacles in ASCII order (§8.3)
        for (const v of recipients.units) {
          if (!v.alive) continue;
          if (proj.source === 'autoHeal' && uCfg.autoHeal) {
            this.applyHealToTarget(
              attacker,
              v,
              uCfg.autoHeal.heal,
              false,
              null,
              displayName,
              null,
              'clear',
              nextTick,
              collector,
              meta
            );
          } else if (proj.source === 'skill' && skill && skill.kind === 'heal') {
            this.applyHealToTarget(
              attacker,
              v,
              skill.heal!,
              true,
              proj.skillId,
              displayName,
              proj.actionId,
              'clear',
              nextTick,
              collector,
              meta
            );
          } else if (proj.source === 'skill' && skill && skill.kind === 'vulnerability') {
            const untilTick = nextTick + skill.durationTicks!;
            const existing = v.statuses.find((s) => s.id === 'vulnerable');
            if (existing) {
              existing.untilTick = Math.max(existing.untilTick, untilTick);
              existing.sourceId = attacker.id;
              existing.magnitudeBps = skill.magnitudeBps!;
            } else {
              v.statuses.push({
                id: 'vulnerable',
                sourceId: attacker.id,
                startTick: nextTick,
                untilTick,
                magnitudeBps: skill.magnitudeBps!,
              });
            }
            this.emit(
              nextTick,
              'status_applied',
              {
                actorId: attacker.id,
                targetId: v.id,
                skillId: proj.skillId,
                displayName,
                actionId: proj.actionId,
                pulseIndex: proj.pulseIndex,
                projectileId: proj.id,
                statusId: 'vulnerable',
                untilTick: existing ? existing.untilTick : untilTick,
                amount: skill.magnitudeBps!,
              },
              collector
            );
            if (skill.castPushbackTicks > 0) {
              const originXZ: Vec2 = { x: proj.start.x, z: proj.start.z };
              const blocked =
                (step.contact === 'shield' && step.contactId === v.id) ||
                isAttackBlockedByAegis(v, originXZ, this.tuning).blocked;
              if (!blocked) {
                this.applyCastPushback(
                  attacker,
                  v,
                  skill.castPushbackTicks,
                  proj.skillId,
                  displayName,
                  proj.actionId,
                  nextTick,
                  collector,
                  meta
                );
              }
            }
          } else if (
            proj.source === 'skill' &&
            skill &&
            (skill.kind === 'shield' ||
              skill.kind === 'buff' ||
              skill.kind === 'debuff' ||
              skill.kind === 'pull' ||
              skill.kind === 'cleanse' ||
              skill.kind === 'areaHeal')
          ) {
            const onBodyThresh = BigInt(v.body.radius + 150);
            const originXZ: Vec2 =
              skill.kind === 'pull'
                ? distSqBig(v.body, impactXZ) <= onBodyThresh * onBodyThresh
                  ? { x: attacker.body.x, z: attacker.body.z }
                  : impactXZ
                : { x: proj.start.x, z: proj.start.z };
            const kbDir = normalize({ x: v.body.x - impactXZ.x, z: v.body.z - impactXZ.z }, attacker.heading);
            this.applySkillEffectToRecipient(
              attacker,
              v,
              proj.skillId!,
              skill,
              proj.actionId,
              originXZ,
              damageTraj,
              nextTick,
              collector,
              meta,
              kbDir,
              step.contact === 'shield' && step.contactId === v.id
            );
          } else {
            const dmg = proj.source === 'skill' && skill ? skill.damage! : uCfg.auto.damage;
            const brk = proj.source === 'skill' && skill ? skill.break! : uCfg.auto.break;
            const rawKb = proj.source === 'skill' && skill ? skill.knockbackMm : uCfg.auto.knockbackMm;
            const rawPb = proj.source === 'skill' && skill ? skill.castPushbackTicks : uCfg.auto.castPushbackTicks;
            const originXZ: Vec2 | undefined =
              proj.type === 'direct' ? { x: proj.start.x, z: proj.start.z } : undefined;
            const kbDir =
              proj.type === 'direct'
                ? normalize(
                    { x: proj.aim.x - proj.start.x, z: proj.aim.z - proj.start.z },
                    normalize({ x: v.body.x - impactXZ.x, z: v.body.z - impactXZ.z }, attacker.heading)
                  )
                : normalize({ x: v.body.x - impactXZ.x, z: v.body.z - impactXZ.z }, attacker.heading);
            this.applyDamageToTarget(
              attacker,
              v,
              dmg,
              brk,
              damageTraj,
              null,
              proj.source === 'skill',
              proj.skillId,
              displayName,
              proj.actionId,
              nextTick,
              collector,
              meta,
              {
                attackOriginXZ: originXZ,
                rawKnockbackMm: rawKb,
                knockbackDir: kbDir,
                rawCastPushbackTicks: rawPb,
                forceAegisBlocked: step.contact === 'shield' && step.contactId === v.id,
              }
            );
          }
        }
      }

      if (obsDmg > 0) {
        for (const obs of recipients.obstacles) {
          this.applyObstacleDamage(
            proj.actorId,
            obs,
            obsDmg,
            proj.skillId,
            displayName,
            proj.actionId,
            nextTick,
            collector,
            meta
          );
        }
      }
    }

    this.state.projectiles = remaining;
  }

  private resolveActiveZones(nextTick: number, collector: CombatEvent[] | null): void {
    if (this.state.activeZones.length === 0) return;
    const ordered = [...this.state.activeZones].sort((a, b) => a.id - b.id);
    const remaining: ActiveZoneState[] = [];

    for (const zone of ordered) {
      const attacker = this.unitById(zone.actorId)!;
      const uCfg = this.tuning.units[attacker.unit];
      const skill = zone.skillId ? this.tuning.skills[zone.skillId] : null;
      const displayName =
        zone.source === 'skill' && skill ? skill.displayName : uCfg.auto.displayName;

      if (nextTick >= zone.endTick) {
        this.emit(
          nextTick,
          'zone_expire',
          {
            actorId: zone.actorId,
            targetId: zone.targetId,
            skillId: zone.skillId,
            displayName,
            actionId: zone.actionId,
            pulseIndex: zone.pulseIndex,
            zoneId: zone.id,
            footprint: zone.footprint,
            visual: null,
          },
          collector
        );
        continue;
      }

      zone.remainingTicks = zone.endTick - nextTick;
      remaining.push(zone);

      if (nextTick < zone.activeTick) {
        continue;
      }

      const obsDmg =
        zone.source === 'skill' && skill
          ? skill.kind === 'line'
            ? (skill.obstacleDamage ??
                (skill.delivery.type === 'wave' || skill.delivery.type === 'direct'
                  ? skill.delivery.obstacleDamage
                  : 0))
            : skill.delivery.type === 'lunge' || skill.delivery.type === 'wave' || skill.delivery.type === 'swing'
              ? skill.delivery.obstacleDamage
              : 0
          : uCfg.auto.delivery.obstacleDamage;

      const isAllyZoneSkill =
        zone.source === 'skill' &&
        skill !== null &&
        (skill.kind === 'shield' ||
          skill.kind === 'buff' ||
          skill.kind === 'cleanse' ||
          skill.kind === 'areaHeal' ||
          skill.kind === 'heal');

      const isLineSkill = zone.source === 'skill' && skill?.kind === 'line';
      const enforceMeleeElev = this.isLabV6 && !isLineSkill;

      const recipients = collectZoneSweepRecipients(
        zone.footprint,
        zone.team,
        obsDmg > 0,
        zone.hitIds,
        this.state.units,
        this.state.obstacles,
        this.isLabV6
          ? {
              targetTeam: isAllyZoneSkill ? 'ally' : 'enemy',
              ignoreLOS: isLineSkill ? true : Boolean(skill?.pierceCover),
              pierceUnits: skill ? skill.pierceUnits !== false : true,
              ...(enforceMeleeElev
                ? {
                    originElevationMm: attacker.elevationMm ?? 0,
                    maxElevationDiffMm: this.maxMeleeElevationDiffMm,
                  }
                : {}),
            }
          : undefined
      );

      if (recipients.units.length === 0 && recipients.obstacles.length === 0) {
        continue;
      }

      // Add newly affected IDs BEFORE applying effects (§3)
      zone.hitIds = sortZoneHitIds(
        [
          ...zone.hitIds,
          ...recipients.units.map((u) => `u:${u.id}`),
          ...recipients.obstacles.map((o) => `o:${o.id}`),
        ],
        this.state.units
      );

      const meta = {
        projectileId: null,
        zoneId: zone.id,
        pulseIndex: zone.pulseIndex,
      };

      this.emit(
        nextTick,
        'zone_hit',
        {
          actorId: zone.actorId,
          targetId: zone.targetId,
          skillId: zone.skillId,
          displayName,
          actionId: zone.actionId,
          pulseIndex: zone.pulseIndex,
          zoneId: zone.id,
          footprint: zone.footprint,
          relatedIds: recipients.units.map((u) => u.id),
          visual: null,
        },
        collector
      );

      const zoneOrigin: Vec2 =
        zone.footprint.kind === 'cone'
          ? zone.footprint.origin
          : zone.footprint.kind === 'capsule'
            ? zone.footprint.from
            : zone.footprint.center;

      for (const v of recipients.units) {
        if (!v.alive) continue;
        const zoneFallbackH =
          zone.footprint.kind === 'cone'
            ? zone.footprint.heading
            : zone.footprint.kind === 'capsule'
              ? normalize({ x: zone.footprint.to.x - zone.footprint.from.x, z: zone.footprint.to.z - zone.footprint.from.z }, attacker.heading)
              : attacker.heading;
        const kbDir = normalize(
          { x: v.body.x - zoneOrigin.x, z: v.body.z - zoneOrigin.z },
          zoneFallbackH
        );
        if (
          zone.source === 'skill' &&
          skill &&
          (skill.kind === 'shield' ||
            skill.kind === 'buff' ||
            skill.kind === 'debuff' ||
            skill.kind === 'pull' ||
            skill.kind === 'cleanse' ||
            skill.kind === 'areaHeal')
        ) {
          this.applySkillEffectToRecipient(
            attacker,
            v,
            zone.skillId!,
            skill,
            zone.actionId,
            zoneOrigin,
            'clear',
            nextTick,
            collector,
            meta,
            kbDir
          );
          continue;
        }
        if (zone.source === 'skill' && skill && skill.kind === 'positionalMelee') {
          const cls = classifyPosition(v.body, v.heading, zoneOrigin);
          const dmg = cls === 'rear' ? skill.rearDamage! : cls === 'flank' ? skill.flankDamage! : skill.damage!;
          const brk = cls === 'rear' ? skill.rearBreak! : cls === 'flank' ? skill.flankBreak! : skill.break!;
          const rawKb = cls === 'rear' ? (skill.rearKnockbackMm ?? skill.knockbackMm) : skill.knockbackMm;
          const rawPb = cls === 'rear' ? (skill.rearCastPushbackTicks ?? skill.castPushbackTicks) : skill.castPushbackTicks;
          this.applyDamageToTarget(
            attacker,
            v,
            dmg,
            brk,
            'clear',
            cls,
            true,
            zone.skillId,
            displayName,
            zone.actionId,
            nextTick,
            collector,
            meta,
            {
              attackOriginXZ: zoneOrigin,
              rawKnockbackMm: rawKb,
              knockbackDir: kbDir,
              rawCastPushbackTicks: rawPb,
            }
          );
        } else if (zone.source === 'skill' && skill && skill.kind === 'interrupt') {
          const charges = zone.empoweredCharges ?? 0;
          const dmg = skill.damage! + charges * (skill.chargeBonusDamage ?? 0);
          const brk = skill.break! + charges * (skill.chargeBonusBreak ?? 0);
          const rawKb = skill.knockbackMm + charges * (skill.chargeBonusKnockbackMm ?? 0);
          const res = this.applyDamageToTarget(
            attacker,
            v,
            dmg,
            brk,
            'clear',
            null,
            true,
            zone.skillId,
            displayName,
            zone.actionId,
            nextTick,
            collector,
            meta,
            {
              attackOriginXZ: zoneOrigin,
              rawKnockbackMm: rawKb,
              knockbackDir: kbDir,
              rawCastPushbackTicks: skill.castPushbackTicks,
            }
          );
          if (!res.killed && !res.broke && v.alive) {
            this.applyInterruptToTarget(attacker, v, zone.skillId!, zone.actionId!, nextTick, collector, meta);
          }
        } else {
          const dmg = zone.source === 'skill' && skill ? skill.damage! : uCfg.auto.damage;
          const brk = zone.source === 'skill' && skill ? skill.break! : uCfg.auto.break;
          const rawKb = zone.source === 'skill' && skill ? skill.knockbackMm : uCfg.auto.knockbackMm;
          const rawPb = zone.source === 'skill' && skill ? skill.castPushbackTicks : uCfg.auto.castPushbackTicks;
          this.applyDamageToTarget(
            attacker,
            v,
            dmg,
            brk,
            'clear',
            null,
            zone.source === 'skill',
            zone.skillId,
            displayName,
            zone.actionId,
            nextTick,
            collector,
            meta,
            {
              attackOriginXZ: zoneOrigin,
              rawKnockbackMm: rawKb,
              knockbackDir: kbDir,
              rawCastPushbackTicks: rawPb,
            }
          );
        }
      }

      if (obsDmg > 0) {
        for (const obs of recipients.obstacles) {
          this.applyObstacleDamage(
            zone.actorId,
            obs,
            obsDmg,
            zone.skillId,
            displayName,
            zone.actionId,
            nextTick,
            collector,
            meta
          );
        }
      }
    }

    this.state.activeZones = remaining;
  }

  private resolveBasicActions(
    stepStartTick: number,
    nextTick: number,
    foregroundActiveAtStepStart: ReadonlySet<string>,
    brokenAtStepStart: ReadonlySet<string>,
    collector: CombatEvent[] | null
  ): void {
    for (const u of this.state.units) {
      if (!u.alive || brokenAtStepStart.has(u.id) || isUnitBrokenAt(u, nextTick)) continue;
      if (u.actions.foreground !== null || foregroundActiveAtStepStart.has(u.id)) continue;
      if (stepStartTick < u.nextAutoTick) continue;

      const uCfg = this.tuning.units[u.unit];

      const prevTarget = u.targetId;
      if (u.team === 'ally') {
        const sel = selectAllyAutonomousAction(
        u,
        this.state.units,
        this.tuning,
        this.arena,
        this.state.obstacles,
        this.terrainElevationRefs
      );
        u.targetId = sel.targetId;
        u.basicAction = sel.basicAction;
        if (prevTarget !== u.targetId) {
          this.emit(
            nextTick,
            'target_changed',
            { actorId: u.id, targetId: u.targetId, reason: sel.basicAction ?? 'none' },
            collector
          );
        }
      } else {
        const aggro = selectEnemyAggroTarget(u, this.state.units, this.tuning, this.state.obstacles);
        u.targetId = aggro.targetId;
        u.forcedTargetId = aggro.forcedTargetId;
        if (aggro.targetId) {
          const tgt = this.unitById(aggro.targetId)!;
          u.basicAction = checkBasicAttackEligibility(
            u,
            tgt,
            uCfg,
            this.tuning,
            this.arena,
            this.state.obstacles,
            this.state.units,
            undefined,
            this.terrainElevationRefs
          ).eligible
            ? 'attack'
            : null;
        } else {
          u.basicAction = null;
        }
        if (prevTarget !== u.targetId) {
          this.emit(
            nextTick,
            'target_changed',
            { actorId: u.id, targetId: u.targetId, reason: u.forcedTargetId ? 'taunt' : 'aggro' },
            collector
          );
        }
      }

      if (!u.targetId || !u.basicAction) {
        // v6 destroyObstacles: allow allies with no living enemy target to basic-attack intact objective obstacles in range
        if (this.isLabV6 && u.team === 'ally' && uCfg.auto.delivery.obstacleDamage > 0) {
          const objObsIds = findDestroyObstacleIds(this.scenario.objective);
          if (objObsIds.length > 0) {
            const del = uCfg.auto.delivery;
            if (del.type === 'direct' && (u.velocity.x !== 0 || u.velocity.z !== 0)) continue;
            let bestObs: ObstacleState | null = null;
            let bestDistSq = 0n;
            const maxReachSq = BigInt(u.body.radius + uCfg.auto.range) ** 2n;
            for (const oid of objObsIds) {
              const obs = this.state.obstacles.find((o) => o.id === oid && !o.destroyed && o.maxHp > 0);
              if (!obs) continue;
              const clamped: Vec2 = {
                x: clampInt(u.body.x, obs.minX, obs.maxX),
                z: clampInt(u.body.z, obs.minZ, obs.maxZ),
              };
              const dSq = distSqBig(u.body, clamped);
              if (dSq > maxReachSq) continue;
              if (!hasGroundLOSToBox(u.body, obs, this.state.obstacles)) continue;
              if (bestObs === null || dSq < bestDistSq) {
                bestObs = obs;
                bestDistSq = dSq;
              }
            }
            if (bestObs) {
              const obsCenter: Vec2 = {
                x: Math.trunc((bestObs.minX + bestObs.maxX) / 2),
                z: Math.trunc((bestObs.minZ + bestObs.maxZ) / 2),
              };
              u.nextAutoTick = stepStartTick + uCfg.auto.intervalTicks;
              const hasLockedAegis = u.actions.aura?.phase === 'channel' && u.actions.aura.lockedHeading !== null;
              const attackHeading = normalize(
                { x: obsCenter.x - u.body.x, z: obsCenter.z - u.body.z },
                u.heading
              );
              if (!hasLockedAegis) u.heading = attackHeading;
              this.state.metrics.units[u.id].autoAttacks += 1;

              if (del.type === 'swing') {
                const fp: Extract<Footprint, { kind: 'cone' }> = {
                  kind: 'cone',
                  origin: { x: u.body.x, z: u.body.z },
                  heading: { x: attackHeading.x, z: attackHeading.z },
                  range: uCfg.auto.range,
                  originRadius: u.body.radius,
                  degrees: uCfg.auto.coneDegrees ?? 90,
                };
                const zoneId = this.state.nextZoneId++;
                const totalDur = del.travelTicks + del.activeTicks;
                this.state.activeZones.push({
                  id: zoneId,
                  actorId: u.id,
                  team: u.team,
                  source: 'auto',
                  skillId: null,
                  actionId: null,
                  pulseIndex: null,
                  targetId: null,
                  launchTick: nextTick,
                  footprint: fp,
                  activeTick: nextTick + del.travelTicks,
                  endTick: nextTick + totalDur,
                  remainingTicks: totalDur,
                  hitIds: [],
                });
                this.emit(
                  nextTick,
                  'auto_attack',
                  {
                    actorId: u.id,
                    obstacleId: bestObs.id,
                    displayName: uCfg.auto.displayName,
                    zoneId,
                    from: unitCenter3(u),
                    to: { x: obsCenter.x, y: 0, z: obsCenter.z },
                    footprint: fp,
                    trajectory: 'clear',
                    visual: null,
                  },
                  collector
                );
                this.emit(
                  nextTick,
                  'zone_spawn',
                  {
                    actorId: u.id,
                    obstacleId: bestObs.id,
                    displayName: uCfg.auto.displayName,
                    zoneId,
                    from: unitCenter3(u),
                    footprint: fp,
                    durationTicks: totalDur,
                    visual: null,
                  },
                  collector
                );
              } else {
                const aim = obsCenter;
                const params = computeDirectFlightParams(
                  u.body,
                  aim,
                  u.body.radius,
                  uCfg.auto.range,
                  del.speedMmPerTick,
                  this.tuning.constants.directGroundHeight,
                  u.elevationMm ?? 0
                );
                const projId = this.state.nextProjectileId++;
                const uElev = u.elevationMm ?? 0;
                const obsElev = getGroundElevationAt(aim, this.scenario.platforms ?? [], this.scenario.ramps ?? []);
                const autoAimY =
                  obsElev !== uElev
                    ? obsElev + this.tuning.constants.directGroundHeight
                    : undefined;
                this.state.projectiles.push({
                  id: projId,
                  actorId: u.id,
                  team: u.team,
                  source: 'auto',
                  skillId: null,
                  actionId: null,
                  pulseIndex: null,
                  targetId: null,
                  launchTick: nextTick,
                  type: 'direct',
                  filter: del.filter,
                  start: params.start,
                  aim,
                  ...(autoAimY !== undefined ? { aimY: autoAimY } : {}),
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
                });
                const intendedTo: Vec3 = {
                  x: aim.x,
                  y: autoAimY ?? this.tuning.constants.directGroundHeight,
                  z: aim.z,
                };
                this.emit(
                  nextTick,
                  'auto_attack',
                  {
                    actorId: u.id,
                    obstacleId: bestObs.id,
                    displayName: uCfg.auto.displayName,
                    projectileId: projId,
                    from: params.start,
                    to: intendedTo,
                    trajectory: 'clear',
                    visual: null,
                  },
                  collector
                );
                this.emit(
                  nextTick,
                  'projectile_launch',
                  {
                    actorId: u.id,
                    obstacleId: bestObs.id,
                    displayName: uCfg.auto.displayName,
                    projectileId: projId,
                    from: params.start,
                    to: intendedTo,
                    visual: null,
                  },
                  collector
                );
              }
            }
          }
        }
        continue;
      }
      const tgt = this.unitById(u.targetId);
      if (!tgt || !tgt.alive) continue;

      if (u.basicAction === 'heal' && uCfg.autoHeal) {
        // Anti-kiting (§3.5): Stationary ranged basic fire — cannot launch while moving in Phase 3
        if (u.velocity.x !== 0 || u.velocity.z !== 0) continue;
        const del = uCfg.autoHeal.delivery;
        u.nextAutoTick = stepStartTick + uCfg.auto.intervalTicks;
        if (tgt.id !== u.id) {
          u.heading = normalize(
            { x: tgt.body.x - u.body.x, z: tgt.body.z - u.body.z },
            u.heading
          );
        }
        const aim: Vec2 = { x: tgt.body.x, z: tgt.body.z };
        const uElev = u.elevationMm ?? 0;
        const tElev = tgt.elevationMm ?? 0;
        const params = computeDirectFlightParams(
          u.body,
          aim,
          u.body.radius,
          uCfg.autoHeal.range,
          del.speedMmPerTick,
          this.tuning.constants.directGroundHeight,
          uElev
        );
        const healAimY =
          this.isLabV6 && tElev !== uElev
            ? tElev + this.tuning.constants.directGroundHeight
            : undefined;
        const projId = this.state.nextProjectileId++;
        const proj: ProjectileState = {
          id: projId,
          actorId: u.id,
          team: u.team,
          source: 'autoHeal',
          skillId: null,
          actionId: null,
          pulseIndex: null,
          targetId: tgt.id,
          launchTick: nextTick,
          type: 'direct',
          filter: del.filter,
          start: params.start,
          aim,
          ...(healAimY !== undefined ? { aimY: healAimY } : {}),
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
        this.state.projectiles.push(proj);
        const intendedTo: Vec3 = {
          x: aim.x,
          y:
            aim.x === u.body.x && aim.z === u.body.z
              ? uElev
              : (healAimY ?? (this.isLabV6 ? tElev + this.tuning.constants.directGroundHeight : this.tuning.constants.directGroundHeight)),
          z: aim.z,
        };
        this.emit(
          nextTick,
          'auto_heal',
          {
            actorId: u.id,
            targetId: tgt.id,
            displayName: uCfg.autoHeal.displayName,
            projectileId: projId,
            from: params.start,
            to: intendedTo,
            visual: null,
          },
          collector
        );
        this.emit(
          nextTick,
          'projectile_launch',
          {
            actorId: u.id,
            targetId: tgt.id,
            displayName: uCfg.autoHeal.displayName,
            projectileId: projId,
            from: params.start,
            to: intendedTo,
            visual: null,
          },
          collector
        );
        continue;
      }

      const chk = checkBasicAttackEligibility(
        u,
        tgt,
        uCfg,
        this.tuning,
        this.arena,
        this.state.obstacles,
        this.state.units,
        undefined,
        this.terrainElevationRefs
      );
      if (!chk.eligible) continue;

      const del = uCfg.auto.delivery;
      // Anti-kiting (§3.5): Direct ranged basics require being stationary in Phase 3
      if (del.type === 'direct' && (u.velocity.x !== 0 || u.velocity.z !== 0)) continue;

      u.nextAutoTick = stepStartTick + uCfg.auto.intervalTicks;
      if (u.team === 'enemy') {
        u.chaseTicks = 0;
        u.relentlessActive = false;
      }
      // Preserve directional Aegis heading on Kurumi even when performing basic melee swings
      const hasLockedAegis = u.actions.aura?.phase === 'channel' && u.actions.aura.lockedHeading !== null;
      const attackHeading = normalize({ x: tgt.body.x - u.body.x, z: tgt.body.z - u.body.z }, u.heading);
      if (!hasLockedAegis) {
        u.heading = attackHeading;
      }
      this.state.metrics.units[u.id].autoAttacks += 1;

      if (del.type === 'swing') {
        const fp: Extract<Footprint, { kind: 'cone' }> = {
          kind: 'cone',
          origin: { x: u.body.x, z: u.body.z },
          heading: { x: attackHeading.x, z: attackHeading.z },
          range: uCfg.auto.range,
          originRadius: u.body.radius,
          degrees: uCfg.auto.coneDegrees ?? 90,
        };
        const zoneId = this.state.nextZoneId++;
        const totalDur = del.travelTicks + del.activeTicks;
        const zone: ActiveZoneState = {
          id: zoneId,
          actorId: u.id,
          team: u.team,
          source: 'auto',
          skillId: null,
          actionId: null,
          pulseIndex: null,
          targetId: tgt.id,
          launchTick: nextTick,
          footprint: fp,
          activeTick: nextTick + del.travelTicks,
          endTick: nextTick + totalDur,
          remainingTicks: totalDur,
          hitIds: [],
        };
        this.state.activeZones.push(zone);

        this.emit(
          nextTick,
          'auto_attack',
          {
            actorId: u.id,
            targetId: tgt.id,
            displayName: uCfg.auto.displayName,
            zoneId,
            from: unitCenter3(u),
            to: unitCenter3(tgt),
            footprint: fp,
            trajectory: chk.trajectory,
            visual: null,
          },
          collector
        );
        this.emit(
          nextTick,
          'zone_spawn',
          {
            actorId: u.id,
            targetId: tgt.id,
            displayName: uCfg.auto.displayName,
            zoneId,
            from: unitCenter3(u),
            footprint: fp,
            durationTicks: totalDur,
            visual: null,
          },
          collector
        );
      } else {
        const aim: Vec2 = { x: tgt.body.x, z: tgt.body.z };
        const rangeBonus = this.isLabV6
          ? getHighGroundBonus(u.elevationMm ?? 0, tgt.elevationMm ?? 0, this.tuning.constants).rangeBonusMm
          : 0;
        const params = computeDirectFlightParams(
          u.body,
          aim,
          u.body.radius,
          uCfg.auto.range + rangeBonus,
          del.speedMmPerTick,
          this.tuning.constants.directGroundHeight,
          u.elevationMm ?? 0
        );
        const projId = this.state.nextProjectileId++;
        const uElev = u.elevationMm ?? 0;
        const tElev = tgt.elevationMm ?? 0;
        const autoAimY =
          this.isLabV6 && tElev !== uElev
            ? tElev + this.tuning.constants.directGroundHeight
            : undefined;
        const proj: ProjectileState = {
          id: projId,
          actorId: u.id,
          team: u.team,
          source: 'auto',
          skillId: null,
          actionId: null,
          pulseIndex: null,
          targetId: tgt.id,
          launchTick: nextTick,
          type: 'direct',
          filter: del.filter,
          start: params.start,
          aim,
          ...(autoAimY !== undefined ? { aimY: autoAimY } : {}),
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
        this.state.projectiles.push(proj);
        const intendedTo: Vec3 = {
          x: aim.x,
          y: this.isLabV6
            ? (autoAimY ?? this.tuning.constants.directGroundHeight)
            : this.tuning.constants.directGroundHeight,
          z: aim.z,
        };
        this.emit(
          nextTick,
          'auto_attack',
          {
            actorId: u.id,
            targetId: tgt.id,
            displayName: uCfg.auto.displayName,
            projectileId: projId,
            from: params.start,
            to: intendedTo,
            trajectory: chk.trajectory,
            visual: null,
          },
          collector
        );
        this.emit(
          nextTick,
          'projectile_launch',
          {
            actorId: u.id,
            targetId: tgt.id,
            displayName: uCfg.auto.displayName,
            projectileId: projId,
            from: params.start,
            to: intendedTo,
            visual: null,
          },
          collector
        );
      }
    }
  }

  private advanceActionPhasesAndAuras(nextTick: number, collector: CombatEvent[] | null): void {
    // F-24: Update taunt membership through the single diff-and-emit helper BEFORE aura pulses
    this.refreshTauntMembership(nextTick, collector);

    for (const u of this.state.units) {
      if (!u.alive) continue;

      const fg = u.actions.foreground;
      if (fg) {
        if (!(fg.phase === 'recover' && fg.phaseStartedTick === nextTick)) {
          const skill = this.tuning.skills[fg.skillId];
          fg.elapsedTicks += 1;
          if (fg.totalTicks !== null) {
            fg.remainingTicks = Math.max(0, fg.totalTicks - fg.elapsedTicks);
          }

          if (fg.totalTicks !== null && fg.elapsedTicks >= fg.totalTicks) {
            if (fg.phase === 'cast') {
              fg.phase = 'channel';
              fg.phaseStartedTick = nextTick;
              fg.elapsedTicks = 0;
              fg.totalTicks = skill.channelTicks!;
              fg.remainingTicks = skill.channelTicks!;
              fg.nextPulseTick = skill.pulseTicks.length > 0 ? skill.pulseTicks[0] : null;
              this.emit(
                nextTick,
                'phase_changed',
                {
                  actorId: u.id,
                  skillId: fg.skillId,
                  displayName: fg.displayName,
                  actionId: fg.instanceId,
                  phase: 'channel',
                },
                collector
              );
            } else if (fg.phase === 'channel') {
              if (skill.recoverTicks > 0) {
                fg.phase = 'recover';
                fg.phaseStartedTick = nextTick;
                fg.elapsedTicks = 0;
                fg.totalTicks = skill.recoverTicks;
                fg.remainingTicks = skill.recoverTicks;
                fg.footprint = { kind: 'none' };
                fg.nextPulseTick = null;
                this.emit(
                  nextTick,
                  'phase_changed',
                  {
                    actorId: u.id,
                    skillId: fg.skillId,
                    displayName: fg.displayName,
                    actionId: fg.instanceId,
                    phase: 'recover',
                  },
                  collector
                );
              } else {
                u.actions.foreground = null;
                this.emit(
                  nextTick,
                  'skill_end',
                  {
                    actorId: u.id,
                    skillId: fg.skillId,
                    displayName: fg.displayName,
                    actionId: fg.instanceId,
                  },
                  collector
                );
              }
            } else if (fg.phase === 'recover') {
              u.actions.foreground = null;
              this.emit(
                nextTick,
                'skill_end',
                {
                  actorId: u.id,
                  skillId: fg.skillId,
                  displayName: fg.displayName,
                  actionId: fg.instanceId,
                },
                collector
              );
            }
          }
        }
      }

      const aura = u.actions.aura;
      if (aura && aura.phase === 'channel') {
        const skill = this.tuning.skills[aura.skillId];
        aura.elapsedTicks += 1;
        if (aura.totalTicks !== null) {
          aura.remainingTicks = Math.max(0, aura.totalTicks - aura.elapsedTicks);
        }
        const affected = aura.footprint.kind === 'aura' ? aura.footprint.affectedIds : [];

        const uMetrics = this.state.metrics.units[u.id];
        uMetrics.tauntActiveTicks += 1;
        uMetrics.forcedAggroEnemyTicks += affected.length;

        const interval = skill.pulseIntervalTicks ?? 40;
        if (aura.elapsedTicks % interval === 0) {
          const pulseThreat = skill.pulseThreat ?? 35;
          for (const eid of affected) {
            const enemy = this.unitById(eid);
            if (enemy && enemy.alive) {
              enemy.threat[u.id] = (enemy.threat[u.id] ?? 0) + pulseThreat;
            }
          }
          aura.pulsesCompleted += 1;
          aura.nextPulseTick =
            aura.totalTicks !== null && aura.elapsedTicks >= aura.totalTicks
              ? null
              : aura.startedTick + (aura.pulsesCompleted + 1) * interval;

          // Directional 120° kinetic pulse (damage, Break, knockback, cast pushback & cover damage)
          const heading = aura.lockedHeading ?? u.heading;
          const pulseRange = skill.pulseRange ?? 2800;
          const pulseFullR = u.body.radius + pulseRange;
          const pulseFp: Footprint = {
            kind: 'cone',
            origin: { x: u.body.x, z: u.body.z },
            heading: { x: heading.x, z: heading.z },
            range: pulseRange,
            originRadius: u.body.radius,
            degrees: 120,
          };
          const pulseVictims: UnitState[] = [];
          for (const enemy of this.state.units) {
            if (!enemy.alive || enemy.team === u.team) continue;
            if (
              this.maxMeleeElevationDiffMm !== undefined &&
              Math.abs((u.elevationMm ?? 0) - (enemy.elevationMm ?? 0)) > this.maxMeleeElevationDiffMm
            ) {
              continue;
            }
            if (!diskOverlaps120DegSector(u.body, heading, pulseFullR, enemy.body, enemy.body.radius)) continue;
            if (!hasGroundLOS(u.body, enemy.body, this.state.obstacles)) continue;
            pulseVictims.push(enemy);
          }

          this.emit(
            nextTick,
            'aegis_pulse',
            {
              actorId: u.id,
              skillId: aura.skillId,
              displayName: aura.displayName,
              actionId: aura.instanceId,
              pulseIndex: aura.pulsesCompleted - 1,
              amount: pulseThreat,
              from: unitCenter3(u),
              footprint: pulseFp,
              visual: 'cone_impact',
              relatedIds: pulseVictims.map((v) => v.id),
            },
            collector
          );
          this.emit(
            nextTick,
            'taunt_pulse',
            {
              actorId: u.id,
              skillId: aura.skillId,
              displayName: aura.displayName,
              actionId: aura.instanceId,
              pulseIndex: aura.pulsesCompleted - 1,
              amount: pulseThreat,
              from: unitCenter3(u),
              footprint: aura.footprint,
              visual: 'taunt_ring',
              relatedIds: affected,
            },
            collector
          );

          for (const v of pulseVictims) {
            if (!v.alive) continue;
            const kbDir = normalize({ x: v.body.x - u.body.x, z: v.body.z - u.body.z }, heading);
            this.applyDamageToTarget(
              u,
              v,
              skill.damage ?? 16,
              skill.break ?? 10,
              'clear',
              null,
              true,
              aura.skillId,
              aura.displayName,
              aura.instanceId,
              nextTick,
              collector,
              { pulseIndex: aura.pulsesCompleted - 1 },
              {
                attackOriginXZ: u.body,
                rawKnockbackMm: skill.knockbackMm,
                knockbackDir: kbDir,
                rawCastPushbackTicks: skill.castPushbackTicks,
              }
            );
          }

          if ((skill.obstacleDamage ?? 0) > 0) {
            for (const obs of this.state.obstacles) {
              if (obs.destroyed || obs.maxHp <= 0) continue;
              if (!boxOverlaps120DegSector(u.body, heading, pulseFullR, obs)) continue;
              if (!hasGroundLOSToBox(u.body, obs, this.state.obstacles)) continue;
              this.applyObstacleDamage(
                u.id,
                obs,
                skill.obstacleDamage!,
                aura.skillId,
                aura.displayName,
                aura.instanceId,
                nextTick,
                collector,
                { pulseIndex: aura.pulsesCompleted - 1 }
              );
            }
          }
        }

        if (aura.totalTicks !== null && aura.elapsedTicks >= aura.totalTicks && u.actions.aura === aura) {
          this.cancelAura(u, nextTick, 'skill_end', 'expired', collector);
        }
      }
    }
  }

  private expireStatusesAndRegenEnergy(newTick: number, collector: CombatEvent[] | null): void {
    // §4 Phase 1: expire all due statuses across all living units BEFORE any energy regeneration
    for (const u of this.state.units) {
      if (!u.alive) continue;
      this.expireUnitStatusesAt(u, newTick, collector);
      if (u.knockbackStacks > 0 && newTick >= u.knockbackWindowUntilTick) {
        u.knockbackStacks = 0;
      }
    }

    const regenDue = newTick % this.tuning.constants.energyRegenInterval === 0;
    if (regenDue) {
      const regenAmt = this.tuning.constants.energyRegenAmount;
      for (const u of this.state.units) {
        if (!u.alive) continue;
        if (u.resources.energy < u.resources.maxEnergy) {
          const gained = Math.min(u.resources.maxEnergy - u.resources.energy, regenAmt);
          u.resources.energy += gained;
          this.emit(
            newTick,
            'energy_regen',
            {
              actorId: u.id,
              amount: gained,
              energyAfter: u.resources.energy,
            },
            collector
          );
        }
      }
    }

    const decayRateBps = this.tuning.constants.breakDecayRateBps;
    if (decayRateBps > 0) {
      const decayDelay = this.tuning.constants.breakDecayDelayTicks;
      const decayInterval = this.tuning.constants.breakDecayIntervalTicks;
      for (const u of this.state.units) {
        if (!u.alive || u.resources.break <= 0) continue;
        if (isUnitBrokenAt(u, newTick)) continue;
        const elapsed = newTick - u.lastBreakDamageTick;
        if (elapsed < decayDelay || (elapsed - decayDelay) % decayInterval !== 0) continue;
        const stepAmt = Math.max(1, roundDiv(u.resources.maxBreak * decayRateBps, 10000));
        const decayed = Math.min(u.resources.break, stepAmt);
        if (decayed > 0) {
          u.resources.break -= decayed;
          this.emit(
            newTick,
            'break_decay',
            {
              actorId: u.id,
              targetId: u.id,
              amount: decayed,
              breakAfter: u.resources.break,
            },
            collector
          );
        }
      }
    }
  }

  private applyEnvironmentalHazardHit(
    victim: UnitState,
    hazardId: string,
    displayName: string,
    center: Vec2,
    damage: number,
    brk: number,
    statusId: StatusId | null,
    statusDurationTicks: number,
    statusMagnitudeBps: number,
    knockbackMm: number,
    tick: number,
    collector: CombatEvent[] | null,
    sourceUnit?: UnitState
  ): void {
    if (!victim.alive) return;
    let remainingRaw = damage;
    if (remainingRaw > 0 && (victim.shieldHp ?? 0) > 0) {
      const absorbed = Math.min(victim.shieldHp!, remainingRaw);
      victim.shieldHp = victim.shieldHp! - absorbed;
      remainingRaw -= absorbed;
      const vm = this.state.metrics.units[victim.id];
      vm.shieldAbsorbed = (vm.shieldAbsorbed ?? 0) + absorbed;
      this.emit(
        tick,
        'shield_absorbed',
        { actorId: sourceUnit?.id ?? null, targetId: victim.id, displayName, amount: absorbed, hpAfter: victim.resources.hp, to: unitCenter3(victim), visual: 'shield_flash' },
        collector
      );
    }
    const brokenBefore = isUnitBrokenAt(victim, tick);
    const appliedDmg = Math.min(victim.resources.hp, remainingRaw);
    const appliedBrk = brokenBefore ? 0 : Math.min(victim.resources.maxBreak - victim.resources.break, brk);
    victim.resources.hp -= appliedDmg;
    victim.resources.break += appliedBrk;
    if (appliedBrk > 0) victim.lastBreakDamageTick = tick;

    const vm = this.state.metrics.units[victim.id];
    vm.damageTaken += appliedDmg;
    vm.hazardHitsTaken = (vm.hazardHitsTaken ?? 0) + 1;
    this.state.metrics.hazardHits = (this.state.metrics.hazardHits ?? 0) + 1;

    this.emit(
      tick,
      'hazard_hit',
      {
        actorId: sourceUnit?.id ?? null,
        targetId: victim.id,
        displayName,
        damage: appliedDmg,
        breakDamage: appliedBrk,
        hpAfter: victim.resources.hp,
        breakAfter: victim.resources.break,
        to: unitCenter3(victim),
        reason: hazardId,
        visual: 'damage_number',
      },
      collector
    );

    if (victim.resources.hp <= 0) {
      this.killUnit(victim, sourceUnit?.id ?? hazardId, tick, collector, { displayName });
      return;
    }

    if (!brokenBefore && victim.resources.break >= victim.resources.maxBreak) {
      victim.resources.break = victim.resources.maxBreak;
      const untilTick = tick + this.tuning.constants.brokenDurationTicks;
      victim.statuses.push({
        id: 'broken',
        sourceId: sourceUnit?.id ?? hazardId,
        startTick: tick,
        untilTick,
        magnitudeBps: this.tuning.constants.brokenDamageBps,
      });
      if (victim.actions.foreground) {
        const fg = victim.actions.foreground;
        victim.actions.foreground = null;
        this.emit(
          tick,
          'skill_cancel',
          {
            actorId: victim.id,
            skillId: fg.skillId,
            displayName: fg.displayName,
            actionId: fg.instanceId,
            phase: fg.phase,
            reason: 'broken',
          },
          collector
        );
      }
      if (victim.actions.aura) this.cancelAura(victim, tick, 'skill_cancel', 'broken', collector);
      victim.queue = [];
      victim.movement =
        victim.team === 'ally'
          ? { kind: 'hold' }
          : { kind: 'guard', post: { x: victim.body.x, z: victim.body.z } };
      victim.blockedTicks = 0;
      victim.chaseTicks = 0;
      victim.relentlessActive = false;
      this.emit(
        tick,
        'break_start',
        {
          actorId: sourceUnit?.id ?? null,
          targetId: victim.id,
          displayName,
          statusId: 'broken',
          untilTick,
          breakAfter: victim.resources.break,
          to: unitCenter3(victim),
          visual: 'break_flash',
        },
        collector
      );
    }

    if (victim.alive && statusId && statusDurationTicks > 0) {
      const dummyCaster = sourceUnit ?? victim;
      this.applyStatusEffect(dummyCaster, victim, statusId, statusMagnitudeBps, statusDurationTicks, null, displayName, null, tick, collector);
    }
    if (victim.alive && knockbackMm > 0) {
      const kbDir = normalize({ x: victim.body.x - center.x, z: victim.body.z - center.z }, { x: 10000, z: 0 });
      this.applyKnockbackAndWallSlam(sourceUnit ?? null, victim, brokenBefore, knockbackMm, kbDir, null, displayName, null, tick, collector);
    }
  }

  private evaluateTrigger(tr: WaveTriggerConfig, nextTick: number, currentObjPct: number): boolean {
    if (tr.kind === 'tick') {
      return nextTick >= tr.atTick;
    }
    if (tr.kind === 'enemies_remaining') {
      const aliveEnemies = this.state.units.filter((u) => u.team === 'enemy' && u.alive).length;
      return aliveEnemies <= tr.count;
    }
    if (tr.kind === 'unit_dead') {
      const u = this.unitById(tr.unitId);
      return Boolean(u && !u.alive);
    }
    if (tr.kind === 'unit_hp_pct') {
      const u = this.unitById(tr.unitId);
      return Boolean(
        u && (!u.alive || BigInt(u.resources.hp) * 10000n <= BigInt(u.resources.maxHp) * BigInt(tr.maxBps))
      );
    }
    if (tr.kind === 'zone_entered') {
      const z = (this.state.terrainZones ?? []).find((tz) => tz.id === tr.zoneId);
      if (!z) return false;
      return this.state.units.some(
        (u) =>
          u.alive &&
          u.team === tr.team &&
          (!tr.unitIds || tr.unitIds.includes(u.id)) &&
          diskOverlapsTerrainZone(u.body, u.body.radius, z)
      );
    }
    if (tr.kind === 'obstacle_destroyed') {
      const obs = this.state.obstacles.find((o) => o.id === tr.obstacleId);
      return Boolean(obs && obs.destroyed);
    }
    if (tr.kind === 'objective_progress') {
      return currentObjPct >= tr.minPct;
    }
    return false;
  }

  private tickTerrainZonesAndHazards(nextTick: number, collector: CombatEvent[] | null): void {
    const zones = this.state.terrainZones ?? [];
    const currentObjPct = this.state.objectiveState?.progressPct ?? 0;
    for (const z of zones) {
      if (z.kind === 'hazard') {
        if (z.phase === 'dormant' && z.activationTrigger) {
          if (this.evaluateTrigger(z.activationTrigger, nextTick, currentObjPct)) {
            const initDelay = z.initialDelayTicks ?? 0;
            const tele = z.telegraphTicks ?? 0;
            if (initDelay > 0) {
              z.phase = 'idle';
              z.phaseStartedTick = nextTick;
              z.phaseEndsTick = nextTick + initDelay;
              z.nextPulseTick = null;
            } else if (tele > 0) {
              z.phase = 'telegraph';
              z.phaseStartedTick = nextTick;
              z.phaseEndsTick = nextTick + tele;
              z.nextPulseTick = null;
              this.emit(
                nextTick,
                'hazard_telegraph',
                {
                  displayName: z.label ?? z.id,
                  to: { x: getTerrainZoneCenter(z).x, y: 0, z: getTerrainZoneCenter(z).z },
                  untilTick: z.phaseEndsTick,
                  reason: z.id,
                  visual: 'hazard_pulse',
                },
                collector
              );
            } else {
              z.phase = 'active';
              z.phaseStartedTick = nextTick;
              z.phaseEndsTick = nextTick + (z.activeDurationTicks ?? 100);
              z.nextPulseTick = nextTick;
            }
          }
        }
        // Advance hazard state machine
        if (z.phase === 'idle' && z.phaseEndsTick !== null && nextTick >= z.phaseEndsTick) {
          const tele = z.telegraphTicks ?? 0;
          if (tele > 0) {
            z.phase = 'telegraph';
            z.phaseStartedTick = nextTick;
            z.phaseEndsTick = nextTick + tele;
            z.nextPulseTick = null;
            this.emit(
              nextTick,
              'hazard_telegraph',
              {
                displayName: z.label ?? z.id,
                to: { x: getTerrainZoneCenter(z).x, y: 0, z: getTerrainZoneCenter(z).z },
                untilTick: z.phaseEndsTick,
                reason: z.id,
                visual: 'hazard_pulse',
              },
              collector
            );
          } else {
            z.phase = 'active';
            z.phaseStartedTick = nextTick;
            z.phaseEndsTick = nextTick + (z.activeDurationTicks ?? 100);
            z.nextPulseTick = nextTick;
          }
        } else if (z.phase === 'telegraph' && z.phaseEndsTick !== null && nextTick >= z.phaseEndsTick) {
          z.phase = 'active';
          z.phaseStartedTick = nextTick;
          z.phaseEndsTick = nextTick + (z.activeDurationTicks ?? 100);
          z.nextPulseTick = nextTick;
        } else if (z.phase === 'cooldown' && z.phaseEndsTick !== null && nextTick >= z.phaseEndsTick) {
          const tele = z.telegraphTicks ?? 0;
          if (tele > 0) {
            z.phase = 'telegraph';
            z.phaseStartedTick = nextTick;
            z.phaseEndsTick = nextTick + tele;
            z.nextPulseTick = null;
            this.emit(
              nextTick,
              'hazard_telegraph',
              {
                displayName: z.label ?? z.id,
                to: { x: getTerrainZoneCenter(z).x, y: 0, z: getTerrainZoneCenter(z).z },
                untilTick: z.phaseEndsTick,
                reason: z.id,
                visual: 'hazard_pulse',
              },
              collector
            );
          } else {
            z.phase = 'active';
            z.phaseStartedTick = nextTick;
            z.phaseEndsTick = nextTick + (z.activeDurationTicks ?? 100);
            z.nextPulseTick = nextTick;
          }
        }

        if (z.phase === 'active') {
          if (z.nextPulseTick !== null && nextTick >= z.nextPulseTick) {
            const center = getTerrainZoneCenter(z);
            const victims: UnitState[] = [];
            for (const u of this.state.units) {
              if (!u.alive) continue;
              if (z.affectsTeams === 'ally' && u.team !== 'ally') continue;
              if (z.affectsTeams === 'enemy' && u.team !== 'enemy') continue;
              if (diskOverlapsTerrainZone(u.body, u.body.radius, z)) {
                victims.push(u);
              }
            }
            this.emit(
              nextTick,
              'hazard_pulse',
              {
                displayName: z.label ?? z.id,
                to: { x: center.x, y: 0, z: center.z },
                reason: z.id,
                relatedIds: victims.map((v) => v.id),
                visual: 'hazard_pulse',
              },
              collector
            );
            for (const v of victims) {
              this.applyEnvironmentalHazardHit(
                v,
                z.id,
                z.label ?? z.id,
                center,
                z.damagePerPulse ?? 0,
                z.breakPerPulse ?? 0,
                z.statusId ?? null,
                z.statusDurationTicks ?? 0,
                z.statusMagnitudeBps ?? 10000,
                z.knockbackMm ?? 0,
                nextTick,
                collector
              );
            }
            z.nextPulseTick = nextTick + (z.pulseIntervalTicks ?? 10);
          }
          if (z.phaseEndsTick !== null && nextTick >= z.phaseEndsTick) {
            const cd = z.inactiveDurationTicks ?? 0;
            if (cd > 0) {
              z.phase = 'cooldown';
              z.phaseStartedTick = nextTick;
              z.phaseEndsTick = nextTick + cd;
              z.nextPulseTick = null;
            } else {
              z.phaseStartedTick = nextTick;
              z.phaseEndsTick = nextTick + (z.activeDurationTicks ?? 100);
            }
          }
        }
      } else if (z.kind === 'capture') {
        const rules = findCaptureRulesForZone(this.scenario.objective, z.id);
        const requireUncontested = rules.length > 0 ? (rules[0].requireUncontested ?? true) : true;
        const allowedUnitIdSets = rules.filter((r) => r.unitIds && r.unitIds.length > 0).map((r) => new Set(r.unitIds!));
        let alliesIn = 0;
        let enemiesIn = 0;
        for (const u of this.state.units) {
          if (!u.alive) continue;
          if (!diskOverlapsTerrainZone(u.body, u.body.radius, z)) continue;
          if (u.team === 'ally') {
            if (allowedUnitIdSets.length === 0 || allowedUnitIdSets.some((set) => set.has(u.id))) {
              alliesIn++;
            }
          } else {
            enemiesIn++;
          }
        }
        if (alliesIn > 0 && enemiesIn > 0) {
          z.owner = 'contested';
          if (!requireUncontested) z.captureProgressTicks += 1;
        } else if (alliesIn > 0) {
          z.owner = 'ally';
          z.captureProgressTicks += 1;
        } else if (enemiesIn > 0) {
          z.owner = 'enemy';
          z.breachProgressTicks += 1;
        } else {
          z.owner = 'none';
        }
      }
    }

    // Dynamic hazards created by placeHazard skills
    if (this.state.dynamicHazards && this.state.dynamicHazards.length > 0) {
      const remaining: DynamicHazardState[] = [];
      for (const h of this.state.dynamicHazards) {
        if (nextTick >= h.expireTick) {
          this.emit(
            nextTick,
            'dynamic_hazard_expire',
            {
              actorId: h.actorId,
              skillId: h.skillId,
              displayName: h.displayName,
              to: { x: h.center.x, y: 0, z: h.center.z },
              reason: `dyn_hazard_${h.id}`,
            },
            collector
          );
          continue;
        }
        remaining.push(h);
        if (nextTick >= h.activeTick && nextTick >= h.nextPulseTick) {
          const victims: UnitState[] = [];
          for (const u of this.state.units) {
            if (!u.alive) continue;
            if (h.affectsTeams === 'enemy' && u.team === h.team) continue;
            if (h.affectsTeams === 'ally' && u.team !== h.team) continue;
            const sumR = BigInt(h.radius + u.body.radius);
            if (distSqBig(h.center, u.body) <= sumR * sumR) {
              victims.push(u);
            }
          }
          const caster = this.unitById(h.actorId);
          this.emit(
            nextTick,
            'hazard_pulse',
            {
              actorId: h.actorId,
              skillId: h.skillId,
              displayName: h.displayName,
              to: { x: h.center.x, y: 0, z: h.center.z },
              footprint: { kind: 'circle', center: { ...h.center }, radius: h.radius, originRadius: 0 },
              relatedIds: victims.map((v) => v.id),
              reason: `dyn_hazard_${h.id}`,
              visual: 'hazard_pulse',
            },
            collector
          );
          for (const v of victims) {
            this.applyEnvironmentalHazardHit(
              v,
              `dyn_hazard_${h.id}`,
              h.displayName,
              h.center,
              h.damage,
              h.break,
              h.statusId,
              h.statusDurationTicks,
              h.statusMagnitudeBps,
              h.knockbackMm,
              nextTick,
              collector,
              caster
            );
          }
          h.nextPulseTick = nextTick + h.pulseIntervalTicks;
        }
      }
      this.state.dynamicHazards = remaining;
    }
  }

  private findSafeSpawnPosition(desired: Vec2, radius: number, team: 'ally' | 'enemy'): Vec2 {
    const solid: Array<{ x: number; z: number; radius: number }> = [];
    for (const u of this.state.units) {
      if (!u.alive) continue;
      if (team === 'ally' && u.team === 'ally') continue;
      solid.push(u.body);
    }
    const isOk = (pt: Vec2): boolean => {
      if (!isPositionStaticLegal(pt, radius, this.arena, this.state.obstacles)) return false;
      for (const s of solid) {
        const minR = BigInt(radius + s.radius);
        if (distSqBig(pt, s) < minR * minR) return false;
      }
      return true;
    };
    if (isOk(desired)) return desired;
    // Deterministic spiral search up to 5 rings
    for (let ring = 1; ring <= 6; ring++) {
      const step = ring * 600;
      const offsets: readonly [number, number][] = [
        [step, 0],
        [-step, 0],
        [0, step],
        [0, -step],
        [step, step],
        [-step, step],
        [step, -step],
        [-step, -step],
      ];
      for (const [ox, oz] of offsets) {
        const cand = { x: desired.x + ox, z: desired.z + oz };
        if (isOk(cand)) return cand;
      }
    }
    return desired;
  }

  private tickWaves(nextTick: number, collector: CombatEvent[] | null): void {
    const waveCfgs = this.scenario.waves ?? [];
    const waveStates = this.state.waves ?? [];
    if (waveCfgs.length === 0) return;

    const currentObjPct = this.state.objectiveState?.progressPct ?? 0;

    for (let i = 0; i < waveCfgs.length; i++) {
      const cfg = waveCfgs[i];
      const ws = waveStates[i];
      if (!ws || ws.status === 'spawned') continue;

      if (ws.status === 'pending') {
        const triggered = this.evaluateTrigger(cfg.trigger, nextTick, currentObjPct);
        if (triggered) {
          const tele = cfg.telegraphTicks ?? 0;
          ws.triggeredTick = nextTick;
          ws.spawnTick = nextTick + tele;
          if (tele > 0) {
            ws.status = 'telegraphing';
            this.emit(
              nextTick,
              'wave_telegraph',
              {
                displayName: ws.label,
                untilTick: ws.spawnTick,
                reason: ws.id,
                relatedIds: cfg.spawns.map((s) => s.id),
                visual: 'wave_spawn',
              },
              collector
            );
            continue;
          }
          // Else fall through to immediate spawn
        } else {
          continue;
        }
      }

      // Spawn now if telegraph finished or zero telegraph
      if (ws.spawnTick !== null && nextTick >= ws.spawnTick) {
        const allyIds = this.state.units.filter((u) => u.team === 'ally').map((u) => u.id);
        const spawnedIds: string[] = [];
        for (const sp of cfg.spawns) {
          const uCfg = this.tuning.units[sp.unit];
          const safePos = this.findSafeSpawnPosition({ x: sp.x, z: sp.z }, uCfg.radius, uCfg.team);
          const adjustedSp: SpawnConfig = { ...sp, x: safePos.x, z: safePos.z };
          const unitState = this.createUnitStateFromSpawn(adjustedSp, allyIds);
          // Adjust readyTicks relative to spawn tick
          const qSkill = this.tuning.skills[uCfg.skills.Q];
          const eSkill = this.tuning.skills[uCfg.skills.E];
          unitState.readyTicks.Q = nextTick + qSkill.initialReadyTick;
          unitState.readyTicks.E = nextTick + eSkill.initialReadyTick;
          this.state.units.push(unitState);
          this.state.metrics.units[unitState.id] = emptyUnitMetrics(true);
          if (unitState.team === 'ally') {
            for (const existing of this.state.units) {
              if (existing.team === 'enemy') existing.threat[unitState.id] = 0;
            }
          }
          spawnedIds.push(unitState.id);
        }
        ws.status = 'spawned';
        this.state.metrics.wavesSpawned = (this.state.metrics.wavesSpawned ?? 0) + 1;
        this.emit(
          nextTick,
          'wave_spawn',
          {
            displayName: ws.label,
            reason: ws.id,
            relatedIds: spawnedIds,
            visual: 'wave_spawn',
          },
          collector
        );
      }
    }
  }

  private hasPendingEnemyWaves(): boolean {
    const waveCfgs = this.scenario.waves ?? [];
    const waveStates = this.state.waves ?? [];
    for (let i = 0; i < waveCfgs.length; i++) {
      const ws = waveStates[i];
      if (!ws || ws.status === 'spawned') continue;
      if (waveCfgs[i].spawns.some((s) => this.tuning.units[s.unit]?.team === 'enemy')) {
        return true;
      }
    }
    return false;
  }

  private evaluateObjectiveTree(obj: ObjectiveConfig, tick: number): ObjectiveRuntimeState {
    const aliveAllies = this.state.units.filter((u) => u.team === 'ally' && u.alive).length;
    const aliveEnemies = this.state.units.filter((u) => u.team === 'enemy' && u.alive).length;
    const wavesTotal = (this.scenario.waves ?? []).length;
    const wavesSpawned = (this.state.waves ?? []).filter((w) => w.status === 'spawned').length;
    const baseFail = aliveAllies < obj.minimumSurvivingAllies;

    const emptyBase = {
      surviveTicksElapsed: 0,
      surviveTicksTarget: 0,
      zoneProgressTicks: {} as Record<string, number>,
      zoneTargetTicks: 0,
      zoneBreachTicks: {} as Record<string, number>,
      remainingTargetIds: [] as string[],
      remainingObstacleIds: [] as string[],
      wavesSpawned,
      wavesTotal,
    };

    if (obj.kind === 'eliminateAll') {
      const requireWaves = obj.requireClearWaves !== false;
      const pendingWaves = requireWaves && this.hasPendingEnemyWaves();
      const totalEnemies =
        this.scenario.enemies.length +
        (this.scenario.waves ?? []).reduce(
          (acc, w) => acc + w.spawns.filter((s) => this.tuning.units[s.unit]?.team === 'enemy').length,
          0
        );
      const deadEnemies = this.state.units.filter((u) => u.team === 'enemy' && !u.alive).length;
      const progressPct = totalEnemies > 0 ? Math.min(100, Math.floor((deadEnemies * 100) / totalEnemies)) : 100;
      const completed = !baseFail && aliveEnemies === 0 && !pendingWaves;
      return {
        ...emptyBase,
        kind: 'eliminateAll',
        summary: `Eliminate all hostiles (${deadEnemies}/${totalEnemies}${wavesTotal > 0 ? `, waves ${wavesSpawned}/${wavesTotal}` : ''})`,
        progressPct: completed ? 100 : progressPct,
        completed,
        failed: baseFail,
      };
    }

    if (obj.kind === 'defeatTargets') {
      const remaining = obj.targetIds.filter((id) => {
        const u = this.unitById(id);
        return !u || u.alive;
      });
      const defeated = obj.targetIds.length - remaining.length;
      const progressPct = Math.floor((defeated * 100) / obj.targetIds.length);
      const completed = !baseFail && remaining.length === 0;
      return {
        ...emptyBase,
        kind: 'defeatTargets',
        summary: `Defeat targets (${defeated}/${obj.targetIds.length})`,
        progressPct,
        completed,
        failed: baseFail,
        remainingTargetIds: remaining,
      };
    }

    if (obj.kind === 'captureZone') {
      const zp: Record<string, number> = {};
      let sumTicks = 0;
      let allCaptured = true;
      for (const zid of obj.zoneIds) {
        const z = (this.state.terrainZones ?? []).find((tz) => tz.id === zid);
        const cur = Math.min(obj.holdTicks, z?.captureProgressTicks ?? 0);
        zp[zid] = cur;
        sumTicks += cur;
        if (cur < obj.holdTicks) allCaptured = false;
      }
      const totalNeed = obj.holdTicks * obj.zoneIds.length;
      const progressPct = Math.min(100, Math.floor((sumTicks * 100) / Math.max(1, totalNeed)));
      return {
        ...emptyBase,
        kind: 'captureZone',
        summary: `Capture ${obj.zoneIds.join(', ')} (${progressPct}%)`,
        progressPct,
        completed: !baseFail && allCaptured,
        failed: baseFail,
        zoneProgressTicks: zp,
        zoneTargetTicks: obj.holdTicks,
      };
    }

    if (obj.kind === 'defendTarget') {
      let targetFailed = baseFail;
      const zb: Record<string, number> = {};
      if (obj.targetUnitId) {
        const vip = this.unitById(obj.targetUnitId);
        if (!vip || !vip.alive) targetFailed = true;
      }
      if (obj.zoneId) {
        const z = (this.state.terrainZones ?? []).find((tz) => tz.id === obj.zoneId);
        const breach = z?.breachProgressTicks ?? 0;
        zb[obj.zoneId] = breach;
        if (breach >= (obj.breachTicks ?? 50)) {
          targetFailed = true;
        }
      }
      const elapsed = Math.min(obj.surviveTicks, tick);
      const requireWaves = Boolean(obj.requireClearWaves);
      const pendingWaves = requireWaves && (this.hasPendingEnemyWaves() || aliveEnemies > 0);
      const completed = !targetFailed && tick >= obj.surviveTicks && !pendingWaves;
      const progressPct = Math.min(100, Math.floor((elapsed * 100) / Math.max(1, obj.surviveTicks)));
      return {
        ...emptyBase,
        kind: 'defendTarget',
        summary: `Defend ${obj.targetUnitId ?? obj.zoneId} (${elapsed}/${obj.surviveTicks}t)`,
        progressPct: completed ? 100 : Math.min(99, progressPct),
        completed,
        failed: targetFailed,
        surviveTicksElapsed: elapsed,
        surviveTicksTarget: obj.surviveTicks,
        zoneBreachTicks: zb,
      };
    }

    if (obj.kind === 'survive') {
      const elapsed = Math.min(obj.surviveTicks, tick);
      const progressPct = Math.min(100, Math.floor((elapsed * 100) / Math.max(1, obj.surviveTicks)));
      return {
        ...emptyBase,
        kind: 'survive',
        summary: `Survive (${elapsed}/${obj.surviveTicks}t)`,
        progressPct,
        completed: !baseFail && tick >= obj.surviveTicks,
        failed: baseFail,
        surviveTicksElapsed: elapsed,
        surviveTicksTarget: obj.surviveTicks,
      };
    }

    if (obj.kind === 'destroyObstacles') {
      const remaining = obj.obstacleIds.filter((oid) => {
        const obs = this.state.obstacles.find((o) => o.id === oid);
        return obs && !obs.destroyed;
      });
      const destroyed = obj.obstacleIds.length - remaining.length;
      const progressPct = Math.floor((destroyed * 100) / obj.obstacleIds.length);
      return {
        ...emptyBase,
        kind: 'destroyObstacles',
        summary: `Destroy structures (${destroyed}/${obj.obstacleIds.length})`,
        progressPct,
        completed: !baseFail && remaining.length === 0,
        failed: baseFail,
        remainingObstacleIds: remaining,
      };
    }

    // compound
    const subs = obj.subObjectives.map((sub) => this.evaluateObjectiveTree(sub, tick));
    const failed = baseFail || (obj.mode === 'all' ? subs.some((s) => s.failed) : subs.every((s) => s.failed));
    const completed = !failed && (obj.mode === 'all' ? subs.every((s) => s.completed) : subs.some((s) => s.completed));
    const progressPct =
      obj.mode === 'all'
        ? Math.floor(subs.reduce((s, x) => s + x.progressPct, 0) / Math.max(1, subs.length))
        : Math.max(...subs.map((x) => x.progressPct));
    return {
      ...emptyBase,
      kind: 'compound',
      summary: subs.map((s) => s.summary).join(obj.mode === 'all' ? ' + ' : ' OR '),
      progressPct,
      completed,
      failed,
      subObjectives: subs,
    };
  }

  private evaluateBattleOutcome(newTick: number, collector: CombatEvent[] | null): void {
    if (!this.isLabV6) {
      let aliveAllies = 0;
      let aliveEnemies = 0;
      for (const u of this.state.units) {
        if (!u.alive) continue;
        if (u.team === 'ally') aliveAllies++;
        else aliveEnemies++;
      }

      let nextResult = this.state.result;
      if (aliveAllies < this.scenario.objective.minimumSurvivingAllies) {
        nextResult = 'defeat';
      } else if (aliveEnemies === 0) {
        nextResult = 'victory';
      } else if (newTick >= this.scenario.timeLimitTicks) {
        nextResult = 'timeout';
      }

      if (nextResult !== 'running') {
        this.state.result = nextResult;
        this.emit(newTick, 'battle_end', { reason: nextResult }, collector);
      }
      return;
    }

    const prevPct = this.state.objectiveState?.progressPct ?? 0;
    const objState = this.evaluateObjectiveTree(this.scenario.objective, newTick);
    this.state.objectiveState = objState;
    if (objState.progressPct > prevPct) {
      this.emit(
        newTick,
        'objective_progress',
        { amount: objState.progressPct, reason: objState.summary },
        collector
      );
    }

    let nextResult = this.state.result;
    if (objState.failed) {
      nextResult = 'defeat';
    } else if (objState.completed) {
      nextResult = 'victory';
    } else if (newTick >= this.scenario.timeLimitTicks) {
      nextResult = 'timeout';
    }

    if (nextResult !== 'running') {
      this.state.result = nextResult;
      this.emit(newTick, 'battle_end', { reason: nextResult }, collector);
    }
  }

  // ==================== OBSERVATION & PREVIEW (PURE) ====================

  private computeCurrentPathForObservation(u: UnitState): Vec2[] {
    if (!u.alive || isUnitBrokenAt(u, this.state.tick)) return [];
    const fg = u.actions.foreground;
    if (fg && (fg.phase === 'cast' || fg.phase === 'channel')) return [];

    // F-31: Share authoritative movement planner with live movement resolution
    const plan = this.planMovement(u, u.movement);
    if (plan.path && plan.path.length > 0) return plan.path;
    if (plan.fallbackTarget) {
      const solid = getSolidBodiesForActor(u, this.state.units);
      const uCfg = this.tuning.units[u.unit];
      const partial = stepTowardPoint(
        u.body,
        plan.fallbackTarget,
        uCfg.speed,
        u.body.radius,
        this.arena,
        this.state.obstacles,
        solid,
        this.terrainContext
      );
      if (partial.x !== u.body.x || partial.z !== u.body.z) {
        return [{ x: u.body.x, z: u.body.z }, partial];
      }
    }
    return [];
  }

  observe(options?: ObserveOptions): Observation {
    const includePaths = options?.includePaths !== false;
    const T = this.state.tick;
    const minEventTick = Math.max(0, T - 9);
    const recentEvents = this.allEvents
      .filter((e) => e.tick >= minEventTick && e.tick <= T)
      .map(cloneEvent);
    const visualEvents = deriveVisualEvents(this.allEvents, T);
    const targeting = buildTargetingEdges(this.state, this.tuning, this.arena, this.terrainElevationRefs);
    const deliveries = this.getBoardDeliveries();

    const units: UnitObservation[] = this.state.units.map((u) => {
      const cloned = cloneUnitState(u);
      const uCfg = this.tuning.units[u.unit];

      const makeSkillObs = (slot: Slot): SkillObservation => {
        const sid = uCfg.skills[slot];
        const sCfg = this.tuning.skills[sid];
        const readyTick = u.readyTicks[slot];
        const cdRem = Math.max(0, readyTick - T);
        const active =
          (sCfg.kind === 'aegis' && u.actions.aura?.skillId === sid) ||
          (sCfg.kind !== 'aegis' && u.actions.foreground?.skillId === sid);
        const energyCost = sCfg.kind === 'aegis' && active ? (sCfg.reorientEnergy ?? 6) : sCfg.energy;
        const affordable = u.resources.energy >= energyCost;
        const laneFree = sCfg.kind === 'aegis' ? true : u.actions.foreground === null;
        const enabled = u.team === 'enemy' || !this.state.options.disableSkills;
        const ready =
          this.state.result === 'running' &&
          u.alive &&
          !isUnitBrokenAt(u, T) &&
          enabled &&
          laneFree &&
          cdRem === 0 &&
          affordable;

        return {
          slot,
          skillId: sid,
          displayName: sCfg.displayName,
          readyTick,
          cooldownRemainingTicks: cdRem,
          energyCost,
          affordable,
          ready,
          active,
          range: getSkillAcquisitionRange(sCfg),
          castTicks: sCfg.castTicks,
          channelTicks: sCfg.channelTicks,
          recoverTicks: sCfg.recoverTicks,
          trajectory: sCfg.trajectory,
        };
      };

      const attackableIds: string[] = [];
      const posMap = new Map<string, PositionClass>();
      if (u.alive) {
        for (const other of this.state.units) {
          if (!other.alive || other.team === u.team) continue;
          posMap.set(other.id, classifyPosition(other.body, other.heading, u.body));
          if (
            checkBasicAttackEligibility(
              u,
              other,
              uCfg,
              this.tuning,
              this.arena,
              this.state.obstacles,
              this.state.units,
              undefined,
              this.terrainElevationRefs
            ).eligible
          ) {
            attackableIds.push(other.id);
          }
        }
      }

      const threatenedBy = computeThreatenedByFromDeliveries(u, deliveries, this.state.units);
      const effAiProfile = getEffectiveUnitAiProfile(u, this.tuning);

      return {
        ...cloned,
        displayName: uCfg.displayName,
        frame: uCfg.frame,
        ...(uCfg.visual ? { visual: { ...uCfg.visual } } : {}),
        ...(effAiProfile ? { aiProfile: { ...effAiProfile } } : {}),
        auto: { ...uCfg.auto, delivery: { ...uCfg.auto.delivery } },
        autoHeal: uCfg.autoHeal ? { ...uCfg.autoHeal, delivery: { ...uCfg.autoHeal.delivery } } : null,
        autoRemainingTicks: Math.max(0, u.nextAutoTick - T),
        skills: {
          Q: makeSkillObs('Q'),
          E: makeSkillObs('E'),
        },
        currentPath: includePaths ? this.computeCurrentPathForObservation(u) : [],
        attackableIds,
        threatenedBy,
        positionClasses: toPlainRecord(posMap),
      };
    });

    return {
      schemaVersion: this.tuning.schemaVersion,
      ruleset: this.tuning.ruleset,
      teamAutoMode: this.state.teamAutoMode,
      scenarioId: this.scenario.id,
      scenarioName: this.scenario.displayName,
      tick: T,
      tickHz: 10,
      timeLimitTicks: this.scenario.timeLimitTicks,
      remainingTicks: Math.max(0, this.scenario.timeLimitTicks - T),
      result: this.state.result,
      arena: { width: this.scenario.arena.width, depth: this.scenario.arena.depth },
      anchors: Object.fromEntries(
        Object.entries(this.scenario.anchors).map(([k, v]) => [k, { x: v.x, z: v.z }])
      ),
      obstacles: this.state.obstacles.map((o) => ({ ...o })),
      units,
      nextProjectileId: this.state.nextProjectileId,
      nextZoneId: this.state.nextZoneId,
      projectiles: this.state.projectiles.map(cloneProjectileState),
      activeZones: this.state.activeZones.map(cloneZoneState),
      deliveries: deliveries.map((d) => ({
        ...d,
        path3: d.path3.map((p) => ({ ...p })),
        impactPos: { ...d.impactPos },
        footprint: cloneFootprint(d.footprint),
        coveredBy: [...d.coveredBy],
        arcOverWalls: [...d.arcOverWalls],
        affectedIds: [...d.affectedIds],
        obstacleIds: [...d.obstacleIds],
        positionClasses: { ...d.positionClasses },
        damage: { ...d.damage },
        break: { ...d.break },
        healing: { ...d.healing },
        vulnerableUntil: { ...d.vulnerableUntil },
      })),
      targeting,
      events: recentEvents,
      visualEvents,
      metrics: cloneMetrics(this.state.metrics),
      options: {
        disableSkills: Boolean(this.state.options.disableSkills),
        ...(this.state.options.teamAutoMode ? { teamAutoMode: true } : {}),
      },
      ...(this.isLabV6
        ? {
            platforms: (this.scenario.platforms ?? []).map((p) => ({ ...p })),
            ramps: (this.scenario.ramps ?? []).map((r) => ({ ...r })),
            terrainZones: (this.state.terrainZones ?? []).map((z) => ({ ...z })),
            dynamicHazards: (this.state.dynamicHazards ?? []).map((h) => ({ ...h, center: { ...h.center } })),
            waves: (this.state.waves ?? []).map((w) => ({
              ...w,
              ...(w.trigger ? { trigger: JSON.parse(JSON.stringify(w.trigger)) as WaveTriggerConfig } : {}),
              spawnPoints: w.spawnPoints.map((p) => ({ ...p })),
            })),
            ...(this.state.objectiveState ? { objectiveState: cloneObjectiveRuntime(this.state.objectiveState) } : {}),
          }
        : {}),
    };
  }

  preview(rawCommand: CombatCommand): PreviewResult {
    const baseFail = (
      code: CommandError,
      actorId = 'actorId' in rawCommand && typeof rawCommand.actorId === 'string' ? rawCommand.actorId : '',
      extra: Partial<PreviewResult> = {}
    ): PreviewResult => ({
      ok: false,
      code,
      actorId,
      skillId: null,
      targetId: null,
      targetPos: null,
      range: null,
      currentGap: null,
      trajectory: 'none',
      footprint: { kind: 'none' },
      affectedIds: [],
      positionClass: null,
      energyAfter: null,
      readyTick: null,
      castEndTick: null,
      pulseTicks: [],
      recoverEndTick: null,
      predictedDamage: {},
      predictedBreak: {},
      predictedHealing: {},
      path: [],
      pathLength: null,
      arrivalTicks: null,
      deliveries: [],
      stopPos: null,
      positionClasses: {},
      interrupts: {},
      ...extra,
    });

    const shapeErr = validateCombatCommandShape(rawCommand, '', this.state.tick, true);
    if (shapeErr) return baseFail('SYNTAX_ERROR');

    if (this.state.result !== 'running') return baseFail('BATTLE_ENDED');
    if (rawCommand.kind === 'set_team_auto') {
      return { ...baseFail('SYNTAX_ERROR', ''), ok: true, code: null };
    }
    const actor = this.unitById(rawCommand.actorId);
    if (!actor) return baseFail('UNKNOWN_ACTOR');
    if (actor.team !== 'ally' || actor.aiControlled) return baseFail('NOT_CONTROLLABLE');
    if (!actor.alive) return baseFail('ACTOR_DEAD');

    if (rawCommand.kind === 'set_tactic') {
      if (!Object.hasOwn(this.tuning.tactics, rawCommand.tacticId)) return baseFail('UNKNOWN_TACTIC');
      return { ...baseFail('SYNTAX_ERROR', actor.id), ok: true, code: null };
    }

    if (rawCommand.kind === 'queue') {
      if (isUnitBrokenAt(actor, this.state.tick)) return baseFail('ACTOR_BROKEN');
      if (actor.queue.length >= this.tuning.constants.maxQueue) return baseFail('QUEUE_FULL');
      const st = this.validateQueuedCommandStatic(actor, rawCommand.command);
      if (!st.ok) return baseFail(st.code);
      return {
        ...baseFail('SYNTAX_ERROR'),
        ok: true,
        code: null,
        actorId: actor.id,
      };
    }

    const cmd = rawCommand;
    if (cmd.kind !== 'cancel' && cmd.kind !== 'cast' && isUnitBrokenAt(actor, this.state.tick)) {
      return baseFail('ACTOR_BROKEN');
    }

    const uCfg = this.tuning.units[actor.unit];
    const T = this.state.tick;
    const solid = getSolidBodiesForActor(actor, this.state.units);
    const clearance = this.tuning.constants.navigationClearance;

    if (cmd.kind === 'move') {
      if (
        !Number.isSafeInteger(cmd.pos.x) ||
        !Number.isSafeInteger(cmd.pos.z) ||
        !isPositionStaticLegal(cmd.pos, actor.body.radius, this.arena, this.state.obstacles)
      ) {
        return baseFail('INVALID_POINT', actor.id, { targetPos: { x: cmd.pos.x, z: cmd.pos.z } });
      }
      const plan = this.planMovement(actor, { kind: 'move', destination: cmd.pos });
      let pathExtra: Partial<PreviewResult> = {};
      if (this.isLabV6) {
        if (plan.path !== null) {
          pathExtra = { pathReachable: true };
        } else {
          const destOccupied = solid.some((s) => {
            const minR = BigInt(actor.body.radius + s.radius);
            return distSqBig(cmd.pos, s) < minR * minR;
          });
          let reason: PreviewResult['pathReason'];
          if (destOccupied) {
            reason = 'DESTINATION_OCCUPIED';
          } else {
            const noBodiesRes = findContinuousPath(
              { x: actor.body.x, z: actor.body.z },
              actor.body.radius,
              [cmd.pos],
              this.arena,
              this.state.obstacles,
              [],
              clearance,
              undefined,
              this.terrainContext
            );
            reason = noBodiesRes.reachable ? 'NO_CURRENT_PATH' : 'BLOCKED_BY_TERRAIN';
          }
          pathExtra = { pathReachable: false, pathReason: reason };
        }
      }
      return {
        ...baseFail('INVALID_POINT'),
        ok: true,
        code: null,
        actorId: actor.id,
        targetPos: { x: cmd.pos.x, z: cmd.pos.z },
        path: plan.path ?? [],
        pathLength: plan.pathLength,
        arrivalTicks: plan.pathLength !== null ? ceilDiv(plan.pathLength, uCfg.speed) : null,
        ...pathExtra,
      };
    }

    if (cmd.kind === 'flank') {
      const tgt = this.unitById(cmd.targetId);
      if (!tgt || tgt.team === actor.team) return baseFail('INVALID_TARGET');
      if (!tgt.alive) return baseFail('TARGET_DEAD');
      const flankRes = computeFlankDestination(
        actor,
        tgt,
        this.arena,
        this.state.obstacles,
        solid,
        clearance,
        this.terrainContext
      );
      if (!flankRes) return baseFail('NO_FLANK_POSITION', actor.id, { targetId: tgt.id });
      return {
        ...baseFail('NO_FLANK_POSITION'),
        ok: true,
        code: null,
        actorId: actor.id,
        targetId: tgt.id,
        targetPos: flankRes.destination,
        currentGap: surfaceGap(actor.body, tgt.body),
        positionClass: classifyPosition(tgt.body, tgt.heading, flankRes.destination),
        path: flankRes.path,
        pathLength: flankRes.length,
        arrivalTicks: ceilDiv(flankRes.length, uCfg.speed),
      };
    }

    if (cmd.kind === 'focus' || cmd.kind === 'kite') {
      const tgt = this.unitById(cmd.targetId);
      if (!tgt || tgt.team === actor.team) return baseFail('INVALID_TARGET');
      if (!tgt.alive) return baseFail('TARGET_DEAD');
      if (cmd.kind === 'kite' && (!Number.isSafeInteger(cmd.gap) || cmd.gap < 0 || cmd.gap > 100000)) {
        return baseFail('INVALID_POINT', actor.id, { targetId: tgt.id });
      }
      const gap = surfaceGap(actor.body, tgt.body);
      const intent: MovementIntent =
        cmd.kind === 'kite'
          ? { kind: 'kite', targetId: tgt.id, gap: cmd.gap }
          : { kind: 'focus', targetId: tgt.id };
      const plan = this.planMovement(actor, intent);
      return {
        ...baseFail('INVALID_TARGET'),
        ok: true,
        code: null,
        actorId: actor.id,
        targetId: tgt.id,
        targetPos:
          plan.path && plan.path.length > 0
            ? plan.path[plan.path.length - 1]
            : { x: actor.body.x, z: actor.body.z },
        currentGap: gap,
        path: plan.path ?? [],
        pathLength: plan.pathLength,
        arrivalTicks: plan.pathLength !== null ? ceilDiv(plan.pathLength, uCfg.speed) : null,
      };
    }

    if (cmd.kind === 'hold' || cmd.kind === 'stop') {
      return {
        ...baseFail('INVALID_TARGET'),
        ok: true,
        code: null,
        actorId: actor.id,
      };
    }

    if (cmd.kind !== 'cast') {
      return baseFail('SYNTAX_ERROR');
    }

    const skillId = Object.hasOwn(uCfg.skills, cmd.slot) ? uCfg.skills[cmd.slot] : null;
    const skill = skillId && Object.hasOwn(this.tuning.skills, skillId) ? this.tuning.skills[skillId] : undefined;

    const evalDiagTerrain = (
      sk: SkillConfig,
      targetPoint: Vec2 | null,
      targetUnit?: UnitState | null
    ): PreviewTerrain => {
      let blockedBy: string | null = null;
      let coveredBy: string[] = [];
      let arcOverWalls: string[] = [];

      if (targetPoint !== null) {
        if (sk.kind === 'line') {
          if (!sk.pierceCover && (targetPoint.x !== actor.body.x || targetPoint.z !== actor.body.z)) {
            const h = normalize(
              { x: targetPoint.x - actor.body.x, z: targetPoint.z - actor.body.z },
              actor.heading
            );
            const halfW = Math.max(50, Math.floor((sk.lineWidthMm ?? 600) / 2));
            const beam = resolveLineBeamCorridor(actor.body, h, sk.range, halfW, false, this.state.obstacles);
            blockedBy = beam.blockedBy;
          }
        } else if (sk.delivery.type === 'direct') {
          const del = sk.delivery;
          const actorElev = actor.elevationMm ?? 0;
          const aimElev = targetUnit
            ? (targetUnit.elevationMm ?? 0)
            : this.isLabV6
              ? getGroundElevationAt(targetPoint, this.scenario.platforms ?? [], this.scenario.ramps ?? [])
              : actorElev;
          const tr = traceProjectileStatic(
            {
              actorId: actor.id,
              team: actor.team,
              type: 'direct',
              filter: del.filter,
              startXZ: { x: actor.body.x, z: actor.body.z },
              aim: targetPoint,
              actorRadius: actor.body.radius,
              range: sk.range,
              speedMmPerTick: del.speedMmPerTick,
              radius: del.radius,
              splashRadius: del.splashRadius,
              canDamageObstacles: del.obstacleDamage > 0,
              ...(actorElev > 0 || aimElev > 0 ? { elevationMm: actorElev, aimElevationMm: aimElev } : {}),
              ...(this.terrainElevationRefs
                ? { platforms: this.terrainElevationRefs.platforms, ramps: this.terrainElevationRefs.ramps }
                : {}),
            },
            this.arena,
            this.state.obstacles,
            this.state.units,
            this.tuning
          );
          blockedBy = sk.pierceCover ? null : tr.contact === 'obstacle' ? tr.contactId : null;
          coveredBy = tr.coveredBy;
        } else if (sk.delivery.type === 'arc') {
          const tr = traceProjectileStatic(
            {
              actorId: actor.id,
              team: actor.team,
              type: 'arc',
              filter: 'all_bodies',
              startXZ: { x: actor.body.x, z: actor.body.z },
              aim: targetPoint,
              actorRadius: actor.body.radius,
              range: sk.range,
              speedMmPerTick: sk.delivery.speedMmPerTick,
              radius: 0,
              splashRadius: sk.radius ?? 0,
              canDamageObstacles: (sk.obstacleDamage ?? 0) > 0,
              ...(this.terrainElevationRefs
                ? { platforms: this.terrainElevationRefs.platforms, ramps: this.terrainElevationRefs.ramps }
                : {}),
            },
            this.arena,
            this.state.obstacles,
            this.state.units,
            this.tuning
          );
          const hitObs =
            tr.contact === 'obstacle' && tr.contactId
              ? this.state.obstacles.find((o) => o.id === tr.contactId)
              : undefined;
          const isBenignArcLowCoverLanding =
            this.isLabV6 &&
            hitObs?.kind === 'low' &&
            (tr.unitIds.length > 0 ||
              distSqBig(tr.impactPos, targetPoint) <= BigInt(Math.max(1000, sk.radius ?? 0)) ** 2n);
          blockedBy =
            sk.pierceCover || isBenignArcLowCoverLanding
              ? null
              : tr.contact === 'obstacle'
                ? tr.contactId
                : null;
          arcOverWalls = tr.arcOverWalls;
        } else if (sk.trajectory === 'ground' && !sk.pierceCover) {
          for (const obs of this.state.obstacles) {
            if (obs.destroyed) continue;
            if (!hasGroundLOS(actor.body, targetPoint, [obs])) {
              blockedBy = obs.id;
              break;
            }
          }
        }
      }

      return {
        trajectoryKind: sk.trajectory,
        blockedBy,
        coveredBy,
        arcOverWalls,
        coverDamageBps: this.tuning.constants.coverDamageBps,
        obstacles: [],
      };
    };

    let geomTargetPos: Vec2 | null = null;
    let canEvalGeometry = false;
    if (skill) {
      if (cmd.target.kind === 'self') {
        geomTargetPos = { x: actor.body.x, z: actor.body.z };
        canEvalGeometry = true;
      } else if (cmd.target.kind === 'unit') {
        const u = this.unitById(cmd.target.id);
        if (u) {
          geomTargetPos = { x: u.body.x, z: u.body.z };
          canEvalGeometry = true;
        }
      } else if (cmd.target.kind === 'point') {
        if (Number.isSafeInteger(cmd.target.pos.x) && Number.isSafeInteger(cmd.target.pos.z)) {
          geomTargetPos = { x: cmd.target.pos.x, z: cmd.target.pos.z };
          canEvalGeometry = true;
        }
      }
    }

    if (isUnitBrokenAt(actor, this.state.tick)) {
      const extra: Partial<PreviewResult> = {};
      if (skill && canEvalGeometry) {
        extra.terrain = evalDiagTerrain(skill, geomTargetPos);
      }
      return baseFail('ACTOR_BROKEN', actor.id, extra);
    }

    const v = this.validateCast(actor, cmd.slot, cmd.target, false);

    let diagTargetId: string | null = null;
    let diagTargetPos: Vec2 | null = null;
    let diagGap: number | null = null;
    let diagTraj: TrajectoryResult = 'none';
    let diagPosClass: PositionClass | null = null;

    if (cmd.target.kind === 'unit') {
      const tgt = this.unitById(cmd.target.id);
      if (tgt) {
        diagTargetId = tgt.id;
        diagTargetPos = { x: tgt.body.x, z: tgt.body.z };
        diagGap = surfaceGap(actor.body, tgt.body);
        if (tgt.team !== actor.team) {
          diagPosClass = classifyPosition(tgt.body, tgt.heading, actor.body);
        }
        if (skill) {
          const dt = evalDiagTerrain(skill, diagTargetPos, tgt);
          diagTraj = dt.blockedBy ? 'blocked' : dt.coveredBy.length > 0 ? 'covered' : 'clear';
        }
      }
    } else if (cmd.target.kind === 'point') {
      diagTargetPos = { x: cmd.target.pos.x, z: cmd.target.pos.z };
      diagGap =
        skill?.kind === 'dash'
          ? ceilSqrt(distSqBig(actor.body, cmd.target.pos))
          : Math.max(0, ceilSqrt(distSqBig(actor.body, cmd.target.pos)) - actor.body.radius);
      if (skill) {
        if (skill.trajectory === 'none') {
          diagTraj = 'none';
        } else {
          const dt = evalDiagTerrain(skill, diagTargetPos);
          diagTraj = dt.blockedBy ? 'blocked' : dt.coveredBy.length > 0 ? 'covered' : 'clear';
        }
      }
    }

    const effectiveRange = skill
      ? skill.kind === 'dash'
        ? (skill.maxDisplacement ?? skill.range)
        : getSkillAcquisitionRange(skill)
      : null;

    if (!v.ok || !skill) {
      const extra: Partial<PreviewResult> = {
        skillId,
        targetId: diagTargetId,
        targetPos: diagTargetPos,
        range: effectiveRange,
        currentGap: diagGap,
        trajectory: diagTraj,
        positionClass: diagPosClass,
      };
      if (skill && canEvalGeometry) {
        extra.terrain = evalDiagTerrain(skill, geomTargetPos);
      }
      return baseFail(v.ok ? 'UNKNOWN_SKILL' : v.code, actor.id, extra);
    }

    const energyCost = v.reorientAegis ? (skill.reorientEnergy ?? 6) : skill.energy;
    const cooldownCost =
      skill.kind === 'aegis'
        ? (skill.reorientCooldownTicks ?? 30)
        : skill.cooldownTicks;
    const energyAfter = actor.resources.energy - energyCost;
    const readyTick = T + cooldownCost;
    const castEndTick = T + skill.castTicks;
    const pulseTicks = skill.kind === 'aegis' ? [] : skill.pulseTicks.map((p) => T + skill.castTicks + p);

    if (skill.delivery.type === 'aegis') {
      const aegisHeading =
        v.targetPos && (v.targetPos.x !== actor.body.x || v.targetPos.z !== actor.body.z)
          ? normalize({ x: v.targetPos.x - actor.body.x, z: v.targetPos.z - actor.body.z }, actor.heading)
          : actor.heading;
      const fp = this.buildInitialFootprint(actor, skill, v.targetUnit, v.targetPos, aegisHeading, true);
      const affectedIds = fp.kind === 'aura' ? [...fp.affectedIds] : [];
      const terrain: PreviewTerrain = {
        trajectoryKind: skill.trajectory,
        blockedBy: null,
        coveredBy: [],
        arcOverWalls: [],
        coverDamageBps: this.tuning.constants.coverDamageBps,
        obstacles: [],
      };
      return {
        ok: true,
        code: null,
        actorId: actor.id,
        skillId: v.skillId,
        targetId: null,
        targetPos: v.targetPos,
        range: effectiveRange,
        currentGap: diagGap,
        trajectory: v.trajectory,
        footprint: fp,
        affectedIds,
        positionClass: null,
        energyAfter,
        readyTick,
        castEndTick,
        pulseTicks: [],
        recoverEndTick: null,
        predictedDamage: {},
        predictedBreak: {},
        predictedHealing: {},
        path: [],
        pathLength: null,
        arrivalTicks: null,
        terrain,
        deliveries: [],
        stopPos: null,
        positionClasses: {},
        interrupts: {},
      };
    }

    const boardDeliveries = skill.kind === 'interrupt' ? this.getBoardDeliveries() : undefined;
    const proposedLockedHeading =
      (skill.kind === 'cone' || skill.kind === 'line') &&
      v.targetPos &&
      (v.targetPos.x !== actor.body.x || v.targetPos.z !== actor.body.z)
        ? normalize({ x: v.targetPos.x - actor.body.x, z: v.targetPos.z - actor.body.z }, actor.heading)
        : null;
    const simOut = simulateCommitmentForecast(
      this.state,
      this.tuning,
      this.arena,
      this.scenarioObstacleOrder,
      {
        kind: 'proposed',
        actorId: actor.id,
        skillId: v.skillId,
        targetUnitId: v.targetUnit ? v.targetUnit.id : null,
        targetPos: v.targetPos,
        lockedHeading: proposedLockedHeading,
        boardDeliveries,
      },
      this.terrainElevationRefs
    );

    // Footprint: whole swept capsule for dash; first predicted delivery footprint otherwise (§9.1)
    let fp: Footprint;
    if (skill.delivery.type === 'dash') {
      const lastSeg = simOut.deliveries[simOut.deliveries.length - 1];
      const endPt = lastSeg
        ? { x: lastSeg.impactPos.x, z: lastSeg.impactPos.z }
        : { x: actor.body.x, z: actor.body.z };
      fp = {
        kind: 'capsule',
        from: { x: actor.body.x, z: actor.body.z },
        to: endPt,
        radius: actor.body.radius + (skill.hitRadius ?? 0),
      };
    } else if (simOut.deliveries.length > 0) {
      fp = cloneFootprint(simOut.deliveries[0].footprint);
    } else {
      fp = this.buildInitialFootprint(actor, skill, v.targetUnit, v.targetPos, null, true);
    }

    const trajectory: TrajectoryResult =
      skill.delivery.type === 'dash'
        ? v.trajectory
        : simOut.firstReleaseTrajectory !== 'none'
          ? simOut.firstReleaseTrajectory
          : v.trajectory;

    const terrain: PreviewTerrain = {
      trajectoryKind: skill.trajectory,
      blockedBy: simOut.firstReleaseBlockedBy,
      coveredBy: simOut.firstReleaseCoveredBy,
      arcOverWalls: simOut.firstReleaseArcOverWalls,
      coverDamageBps: this.tuning.constants.coverDamageBps,
      obstacles: simOut.obstacleImpacts,
    };

    const primaryClass: PositionClass | null =
      skill.kind === 'positionalMelee'
        ? v.targetUnit && Object.hasOwn(simOut.positionClasses, v.targetUnit.id)
          ? simOut.positionClasses[v.targetUnit.id]
          : null
        : diagPosClass;

    let primaryInterrupt: PreviewInterrupt | undefined;
    if (skill.kind === 'interrupt' && v.targetUnit) {
      if (Object.hasOwn(simOut.interrupts, v.targetUnit.id)) {
        primaryInterrupt = simOut.interrupts[v.targetUnit.id];
      } else {
        const hitTick = T + skill.castTicks + (skill.pulseTicks[0] ?? 4) + (skill.delivery.type === 'lunge' ? skill.delivery.travelTicks : 1);
        const tgtFg = v.targetUnit.actions.foreground;
        if (!tgtFg || (tgtFg.phase !== 'cast' && tgtFg.phase !== 'channel')) {
          primaryInterrupt = {
            actionId: null,
            skillId: null,
            hitTick,
            channelEndTick: null,
            nextEnemyImpactTick: null,
            preventedTicks: [],
            verdict: 'none',
          };
        } else {
          const tl = computeActionTimeline(tgtFg, T, this.tuning, boardDeliveries);
          primaryInterrupt = {
            actionId: tgtFg.instanceId,
            skillId: tgtFg.skillId,
            hitTick,
            channelEndTick: tl.channelEndTick,
            nextEnemyImpactTick: tl.nextImpactTick,
            preventedTicks: [],
            verdict: 'tooLate',
          };
        }
      }
    }

    const result: PreviewResult = {
      ok: true,
      code: null,
      actorId: actor.id,
      skillId: v.skillId,
      targetId: v.targetUnit ? v.targetUnit.id : null,
      targetPos: v.targetPos,
      range: effectiveRange,
      currentGap: diagGap,
      trajectory,
      footprint: fp,
      affectedIds: simOut.affectedIds,
      positionClass: primaryClass,
      energyAfter,
      readyTick,
      castEndTick,
      pulseTicks,
      recoverEndTick: simOut.recoverEndTick,
      predictedDamage: simOut.predictedDamage,
      predictedBreak: simOut.predictedBreak,
      predictedHealing: simOut.predictedHealing,
      ...(this.isLabV6 && Object.keys(simOut.predictedShield).length > 0
        ? { predictedShield: simOut.predictedShield }
        : {}),
      ...(this.isLabV6 && Object.keys(simOut.predictedStatuses).length > 0
        ? { predictedStatuses: simOut.predictedStatuses }
        : {}),
      ...(this.isLabV6 && Object.keys(simOut.predictedPull).length > 0
        ? { predictedPull: simOut.predictedPull }
        : {}),
      ...(this.isLabV6 && simOut.predictedHazard !== null ? { predictedHazard: simOut.predictedHazard } : {}),
      ...(this.isLabV6 && Object.keys(simOut.predictedObstacleDamage).length > 0
        ? { predictedObstacleDamage: simOut.predictedObstacleDamage }
        : {}),
      path: skill.delivery.type === 'lunge' ? simOut.lungePath : [],
      pathLength: null,
      arrivalTicks: null,
      terrain,
      impacts: simOut.impacts as PreviewImpact[],
      deliveries: simOut.deliveries,
      stopPos: skill.delivery.type === 'lunge' ? simOut.stopPos : null,
      positionClasses: simOut.positionClasses,
      interrupts: simOut.interrupts,
    };
    if (primaryInterrupt !== undefined) {
      result.interrupt = primaryInterrupt;
    }
    return result;
  }

  exportReplay(): CombatReplay {
    return {
      schemaVersion: this.tuning.schemaVersion,
      ruleset: this.tuning.ruleset,
      replayVersion: 2,
      tuning: JSON.parse(JSON.stringify(this.tuning)) as TuningConfig,
      scenario: JSON.parse(JSON.stringify(this.scenario)) as ScenarioConfig,
      options: {
        disableSkills: Boolean(this.state.options.disableSkills),
        ...(this.state.options.teamAutoMode ? { teamAutoMode: true } : {}),
      },
      commands: this.recordedCommands.map((rc) => ({
        tick: rc.tick,
        sequence: rc.sequence,
        command: cloneCommand(rc.command),
      })),
      endTick: this.state.tick,
      expectedState: cloneCombatState(this.state),
      expectedEvents: this.allEvents.map(cloneEvent),
    };
  }
}

export function createCombat(
  tuning: TuningConfig,
  scenario: ScenarioConfig,
  options: SimulationOptions = {}
): CombatEngine {
  return new CombatSimulation(tuning, scenario, options);
}

export function verifyReplay(replay: unknown): VerificationResult {
  return verifyReplayWithFactory(replay, createCombat);
}

export function runAndVerifyReplay(replay: unknown): ReplayExecutionResult {
  return executeAndVerifyReplay(replay, createCombat);
}
