import {
  SKILL_META,
  checkLaunchGeometryFromCell,
  decideEnemyAction,
  isAutoAttackLegalFromCell,
  selectAggroTarget,
} from './combatAI';
import {
  CANONICAL_ALLY_ORDER,
  SKILL_IMPACT_PRIORITY,
  deepFreeze,
  resolveUnitTuning,
  validateScenario,
  validateTuning,
} from './combatConfig';
import {
  addAttackThreat,
  addHealThreat,
  addThreat,
  applyStatus,
  calculateDamage,
  decayThreat,
  isBroken,
} from './combatEffects';
import {
  cellKey,
  classifyArc,
  computeAreaFootprint,
  distanceSquared,
  facingBetween,
  hasLOS,
  isMeleeLegal,
  isTargetCovered,
  obstacleQualifiesForBlast,
} from './combatGeometry';
import { buildObservation } from './combatObservation';
import {
  castModeToFlankSide,
  isCellInZone,
  isRearCastMode,
  isRearPosition,
  validateSkillStart,
} from './combatOrders';
import {
  MoveProposal,
  arbitrateMoves,
  asciiCompare,
  buildOccupancySet,
  findPathBFS,
} from './combatPathfinding';
import { normalizeCheckpointSnapshot, verifyReplayWithFactory } from './combatReplay';
import {
  AdvanceResult,
  AllyId,
  AttackKind,
  Cell,
  CombatEvent,
  CommandError,
  CommandResult,
  ControlCommand,
  DamageDetails,
  ErrorCode,
  EventType,
  Metrics,
  Observation,
  Order,
  Outcome,
  Phase,
  Replay,
  ReplayOperation,
  RuntimeObstacle,
  RuntimeUnit,
  Scenario,
  SkillId,
  Snapshot,
  StopCondition,
  TickResult,
  Tuning,
  UnitMetrics,
  VerificationResult,
} from './types';

export const MAX_QUEUE_LENGTH = 32;

function makeError(code: ErrorCode, message: string, path: string | null = null): CommandError {
  return { code, message, commandIndex: null, line: null, path };
}

function emptyUnitMetrics(): UnitMetrics {
  return {
    damageDealt: 0,
    autoDamage: 0,
    skillDamage: 0,
    damageTaken: 0,
    breakDealt: 0,
    breakTaken: 0,
    breaksCaused: 0,
    timesBroken: 0,
    healingDone: 0,
    healingReceived: 0,
    energySpent: 0,
    energyGranted: 0,
    autosCommitted: 0,
    autosHit: 0,
    skillsStarted: 0,
    skillsResolved: 0,
    skillsInterrupted: 0,
    skillsFizzled: 0,
    rearSkillHits: 0,
    damageAgainstBroken: 0,
    cellsWalked: 0,
    vaults: 0,
    blockedTicks: 0,
    brokenTicks: 0,
    kills: 0,
    deathAt: null,
  };
}

interface PendingAuto {
  actorId: string;
  targetId: string;
  cancelled: boolean;
}

interface PendingLiveSegment {
  startTick: number;
  ticks: number;
  events: CombatEvent[];
}

export class TacticalSimulation {
  public readonly tuning: Tuning;
  public readonly scenario: Scenario;
  public readonly warnings: string[];

  private tick = 0;
  private phase: Phase = 'paused';
  private units: RuntimeUnit[] = [];
  private obstacles: RuntimeObstacle[] = [];
  private metrics!: Metrics;
  private outcome: Outcome | null = null;
  private lastEvents: CombatEvent[] = [];
  private tickEvents: CombatEvent[] = [];
  private eventSeq = 0;
  private eventSeqTick = -1;
  private pendingAutos: PendingAuto[] = [];
  private operations: ReplayOperation[] = [];
  private pendingLiveSegment: PendingLiveSegment | null = null;
  private checkInvariants: boolean;

  constructor(tuning: Tuning, scenario: Scenario, options?: { checkInvariants?: boolean; warnings?: string[] }) {
    this.tuning = deepFreeze(structuredClone(tuning)) as Tuning;
    this.scenario = deepFreeze(structuredClone(scenario)) as Scenario;
    this.warnings = options?.warnings ? [...options.warnings] : [];
    this.checkInvariants = options?.checkInvariants ?? true;
    this.reset();
  }

  public reset(): void {
    this.tick = 0;
    this.phase = 'paused';
    this.outcome = null;
    this.lastEvents = [];
    this.tickEvents = [];
    this.eventSeq = 0;
    this.eventSeqTick = -1;
    this.pendingAutos = [];
    this.operations = [];
    this.pendingLiveSegment = null;

    // F-25: Sort runtime obstacles by ascending ASCII ID
    this.obstacles = this.scenario.obstacles
      .map((o) => ({
        ...o,
        hp: o.maxHp === null ? null : o.maxHp,
        destroyed: false,
      }))
      .sort((a, b) => asciiCompare(a.id, b.id));

    const allies: RuntimeUnit[] = [];
    for (const allyId of CANONICAL_ALLY_ORDER) {
      const sp = this.scenario.allies.find((a) => a.id === allyId);
      if (!sp) throw new Error(`Missing ally spawn ${allyId}`);
      const eff = resolveUnitTuning(
        this.tuning.units[allyId],
        sp.overrides as Record<string, unknown> | undefined
      );
      const init = sp.initial;
      const cooldowns: Partial<Record<SkillId, number>> = {};
      for (const sid of eff.skills) {
        cooldowns[sid] = init?.cooldowns?.[sid] ?? 0;
      }
      const brVal = init?.breakValue ?? 0;
      allies.push({
        id: allyId,
        archetype: allyId,
        team: 'ally',
        alive: true,
        x: sp.x,
        z: sp.z,
        facing: sp.facing,
        hp: init?.hp ?? eff.maxHp,
        maxHp: eff.maxHp,
        energy: init?.energy ?? eff.initialEnergy,
        maxEnergy: eff.maxEnergy,
        energyRegen: eff.energyRegen,
        breakValue: brVal,
        maxBreak: eff.maxBreak,
        breakDuration: eff.breakDuration,
        brokenUntil: 0,
        lastBreakAt: brVal > 0 ? 0 : null,
        stride: eff.stride,
        frontDamagePct: eff.frontDamagePct,
        auto: { ...eff.auto },
        skills: [...eff.skills],
        moveReadyAt: init?.moveReadyAt ?? 0,
        actionReadyAt: init?.actionReadyAt ?? 0,
        autoReadyAt: init?.autoReadyAt ?? 0,
        cooldowns,
        cast: null,
        statuses: [],
        queue: [],
        autoMode: 'free',
        focusId: null,
        blockedTicks: 0,
        aggroTargetId: null,
        threat: {},
      });
    }

    const sortedEnemySpawns = [...this.scenario.enemies].sort((a, b) => asciiCompare(a.id, b.id));
    const enemies: RuntimeUnit[] = sortedEnemySpawns.map((sp) => {
      const eff = resolveUnitTuning(
        this.tuning.units[sp.archetype],
        sp.overrides as Record<string, unknown> | undefined
      );
      const init = sp.initial;
      const cooldowns: Partial<Record<SkillId, number>> = {};
      for (const sid of eff.skills) {
        cooldowns[sid] = init?.cooldowns?.[sid] ?? 0;
      }
      const brVal = init?.breakValue ?? 0;
      const threat: Partial<Record<AllyId, number>> = {};
      for (const aid of CANONICAL_ALLY_ORDER) {
        threat[aid] = sp.initialThreat?.[aid] ?? 0;
      }
      return {
        id: sp.id,
        archetype: sp.archetype,
        team: 'enemy',
        alive: true,
        x: sp.x,
        z: sp.z,
        facing: sp.facing,
        hp: init?.hp ?? eff.maxHp,
        maxHp: eff.maxHp,
        energy: init?.energy ?? eff.initialEnergy,
        maxEnergy: eff.maxEnergy,
        energyRegen: eff.energyRegen,
        breakValue: brVal,
        maxBreak: eff.maxBreak,
        breakDuration: eff.breakDuration,
        brokenUntil: 0,
        lastBreakAt: brVal > 0 ? 0 : null,
        stride: eff.stride,
        frontDamagePct: eff.frontDamagePct,
        auto: { ...eff.auto },
        skills: [...eff.skills],
        moveReadyAt: init?.moveReadyAt ?? 0,
        actionReadyAt: init?.actionReadyAt ?? 0,
        autoReadyAt: init?.autoReadyAt ?? 0,
        cooldowns,
        cast: null,
        statuses: [],
        queue: [],
        autoMode: 'free',
        focusId: null,
        blockedTicks: 0,
        aggroTargetId: null,
        threat,
      };
    });

    this.units = [...allies, ...enemies];
    const unitMetrics: Record<string, UnitMetrics> = {};
    for (const u of this.units) {
      unitMetrics[u.id] = emptyUnitMetrics();
    }
    this.metrics = {
      elapsedTicks: 0,
      alliedDamage: 0,
      alliedAutoDamage: 0,
      alliedSkillDamage: 0,
      enemyDamage: 0,
      enemyBreaks: 0,
      alliedBreaks: 0,
      enemyCastsInterruptedByBreak: 0,
      survivingAllies: allies.length,
      survivingEnemies: enemies.length,
      units: unitMetrics,
    };

    if (this.checkInvariants) this.assertInvariants();
  }

  // F-13: Keep mutable unit lookup private
  private getUnit(id: string | null | undefined): RuntimeUnit | undefined {
    if (!id) return undefined;
    return this.units.find((u) => u.id === id);
  }

  public getUnitSnapshot(id: string | null | undefined): RuntimeUnit | undefined {
    const u = this.getUnit(id);
    return u ? structuredClone(u) : undefined;
  }

  public getSnapshot(): Snapshot {
    return structuredClone({
      schemaVersion: 2 as const,
      ruleset: 'tactical-v2' as const,
      tick: this.tick,
      phase: this.phase,
      units: this.units,
      obstacles: this.obstacles,
      metrics: this.metrics,
      outcome: this.outcome,
    });
  }

  public observe(eventsOverride?: CombatEvent[]): Observation {
    const snap = this.getSnapshot();
    const evs = eventsOverride ?? this.lastEvents;
    return buildObservation(snap, this.scenario, this.tuning, evs, this.warnings);
  }

  private flushLiveSegment(): void {
    if (!this.pendingLiveSegment || this.pendingLiveSegment.ticks <= 0) {
      this.pendingLiveSegment = null;
      return;
    }
    const seg = this.pendingLiveSegment;
    this.pendingLiveSegment = null;
    this.operations.push({
      kind: 'advance',
      tick: seg.startTick,
      ticks: seg.ticks,
      expectedEvents: structuredClone(seg.events),
      expectedSnapshot: normalizeCheckpointSnapshot(this.getSnapshot()),
    });
  }

  public setPaused(paused: boolean): void {
    if (this.outcome !== null) return;
    if (paused) {
      this.flushLiveSegment();
      this.phase = 'paused';
    } else {
      this.phase = 'live';
    }
  }

  public getPhase(): Phase {
    return this.phase;
  }

  public getTick(): number {
    return this.tick;
  }

  public getLastEvents(): CombatEvent[] {
    return structuredClone(this.lastEvents);
  }

  private emit(
    type: EventType,
    actorId: string | null,
    targetId: string | null,
    skillId: SkillId | null,
    amount: number | null,
    from: Cell | null,
    to: Cell | null,
    detail: string | null,
    damageDetails?: DamageDetails
  ): void {
    if (this.eventSeqTick !== this.tick) {
      this.eventSeqTick = this.tick;
      this.eventSeq = 0;
    }
    const ev: CombatEvent = {
      tick: this.tick,
      sequence: this.eventSeq++,
      type,
      actorId,
      targetId,
      skillId,
      amount,
      from: from ? { x: from.x, z: from.z } : null,
      to: to ? { x: to.x, z: to.z } : null,
      detail,
    };
    if (damageDetails !== undefined) {
      ev.damageDetails = damageDetails;
    }
    this.tickEvents.push(ev);
  }

  public submit(command: ControlCommand): CommandResult {
    if (this.outcome !== null) {
      return { ok: false, error: makeError('E_TERMINAL', 'Simulation has already terminated'), events: [] };
    }
    const actor = this.getUnit(command.actorId);
    if (!actor || actor.team !== 'ally') {
      return { ok: false, error: makeError('E_ACTOR', `Unknown or uncontrollable actor '${command.actorId}'`), events: [] };
    }
    if (!actor.alive) {
      return { ok: false, error: makeError('E_DEAD', `Actor '${actor.id}' is dead`), events: [] };
    }

    this.tickEvents = [];

    if (command.kind === 'stop') {
      actor.queue = [];
      actor.blockedTicks = 0;
      this.recordControl(command);
      this.lastEvents = structuredClone(this.tickEvents);
      if (this.checkInvariants) this.assertInvariants();
      return { ok: true, error: null, events: structuredClone(this.tickEvents) };
    }

    if (command.kind === 'cancel') {
      actor.queue = [];
      actor.blockedTicks = 0;
      if (actor.cast !== null) {
        const castSkill = actor.cast.skillId;
        actor.cast = null;
        this.metrics.units[actor.id].skillsInterrupted++;
        this.emit('interrupt', actor.id, actor.id, castSkill, null, { x: actor.x, z: actor.z }, null, 'cancel');
      }
      this.recordControl(command);
      this.lastEvents = structuredClone(this.tickEvents);
      if (this.checkInvariants) this.assertInvariants();
      return { ok: true, error: null, events: structuredClone(this.tickEvents) };
    }

    if (command.kind === 'auto') {
      if (command.mode === 'focus') {
        const tgt = this.getUnit(command.targetId);
        if (!tgt || tgt.team !== 'enemy') {
          return { ok: false, error: makeError('E_TARGET', `Invalid focus target '${String(command.targetId)}'`), events: [] };
        }
        if (!tgt.alive) {
          return { ok: false, error: makeError('E_DEAD', `Focus target '${tgt.id}' is dead`), events: [] };
        }
        actor.autoMode = 'focus';
        actor.focusId = tgt.id;
      } else {
        actor.autoMode = command.mode;
        actor.focusId = null;
      }
      this.recordControl(command);
      this.lastEvents = structuredClone(this.tickEvents);
      if (this.checkInvariants) this.assertInvariants();
      return { ok: true, error: null, events: structuredClone(this.tickEvents) };
    }

    // replace / append orders
    if (command.kind !== 'replace' && command.kind !== 'append') {
      return { ok: false, error: makeError('E_INTERNAL', 'Unhandled command kind'), events: [] };
    }
    const orders = structuredClone(command.orders);
    if (orders.length === 0) {
      return { ok: false, error: makeError('E_PARSE', 'Control command contains no orders'), events: [] };
    }

    // Validate all orders atomically (F-18: reject `now` at any index > 0)
    for (let i = 0; i < orders.length; i++) {
      const o = orders[i];
      if (o.kind === 'cast' && o.mode === 'now' && (command.kind !== 'replace' || i > 0)) {
        return {
          ok: false,
          error: makeError('E_MODE', `Cast mode 'now' must be the first order of a replacement`),
          events: [],
        };
      }
      const err = this.validateOrder(actor, o, command.kind);
      if (err) {
        return { ok: false, error: err, events: [] };
      }
    }

    const newLen = command.kind === 'replace' ? orders.length : actor.queue.length + orders.length;
    if (newLen > MAX_QUEUE_LENGTH) {
      return {
        ok: false,
        error: makeError('E_QUEUE_FULL', `Queue length ${newLen} exceeds maximum ${MAX_QUEUE_LENGTH}`),
        events: [],
      };
    }

    // F-18: Validate immediate start condition whenever orders[0] is `now` regardless of length
    if (command.kind === 'replace' && orders[0].kind === 'cast' && orders[0].mode === 'now') {
      const co = orders[0];
      const tgt = co.targetId ? this.getUnit(co.targetId) ?? null : null;
      const startErr = validateSkillStart(
        actor,
        co.skillId,
        tgt,
        co.center,
        this.units,
        this.scenario.arena,
        this.obstacles,
        this.tuning,
        this.tick
      );
      if (startErr) {
        return {
          ok: false,
          error: makeError(startErr, `Immediate skill '${co.skillId}' illegal: ${startErr}`),
          events: [],
        };
      }
    }

    if (command.kind === 'replace') {
      actor.queue = orders;
      actor.blockedTicks = 0;
    } else {
      actor.queue.push(...orders);
    }

    this.recordControl(command);
    this.lastEvents = structuredClone(this.tickEvents);
    if (this.checkInvariants) this.assertInvariants();
    return { ok: true, error: null, events: structuredClone(this.tickEvents) };
  }

  private recordControl(command: ControlCommand): void {
    // F-02: Flush any pending live ticks before recording a control command at current tick
    this.flushLiveSegment();
    this.operations.push({
      kind: 'control',
      tick: this.tick,
      command: structuredClone(command),
    });
  }

  private validateOrder(actor: RuntimeUnit, order: Order, cmdKind: 'replace' | 'append'): CommandError | null {
    switch (order.kind) {
      case 'move': {
        const d = order.destination;
        // F-27: Verify safe integers before bounds checks
        if (!d || !Number.isSafeInteger(d.x) || !Number.isSafeInteger(d.z)) {
          return makeError('E_PARSE', `Move destination coordinates must be safe integers`);
        }
        if (
          d.x < this.scenario.arena.minX ||
          d.x > this.scenario.arena.maxX ||
          d.z < this.scenario.arena.minZ ||
          d.z > this.scenario.arena.maxZ
        ) {
          return makeError('E_BOUNDS', `Move destination (${d.x},${d.z}) outside arena`);
        }
        if (this.obstacles.some((o) => !o.destroyed && d.x >= o.minX && d.x <= o.maxX && d.z >= o.minZ && d.z <= o.maxZ)) {
          return makeError('E_BLOCKED', `Move destination (${d.x},${d.z}) blocked by obstacle`);
        }
        return null;
      }
      case 'zone': {
        if (!this.scenario.zones.some((z) => z.id === order.zoneId)) {
          return makeError('E_REFERENCE', `Unknown zone '${order.zoneId}'`);
        }
        return null;
      }
      case 'engage': {
        const tgt = this.getUnit(order.targetId);
        if (!tgt || tgt.team !== 'enemy') {
          return makeError('E_TARGET', `Engage target '${order.targetId}' must be an enemy`);
        }
        if (!tgt.alive) return makeError('E_DEAD', `Engage target '${tgt.id}' is dead`);
        return null;
      }
      case 'flank': {
        const tgt = this.getUnit(order.targetId);
        if (!tgt || tgt.team !== 'enemy') {
          return makeError('E_TARGET', `Flank target '${order.targetId}' must be an enemy`);
        }
        if (!tgt.alive) return makeError('E_DEAD', `Flank target '${tgt.id}' is dead`);
        return null;
      }
      case 'wait': {
        if (!Number.isSafeInteger(order.remainingTicks) || order.remainingTicks < 1 || order.remainingTicks > 36000) {
          return makeError('E_DURATION', `Wait duration must be integer in [1, 36000]`);
        }
        return null;
      }
      case 'face':
        return null;
      case 'cast': {
        // F-19: Strict §20.3 validation order: ownership -> target type -> target alive -> bounds/geometry -> mode
        if (!actor.skills.includes(order.skillId)) {
          return makeError('E_SKILL', `Actor '${actor.id}' does not own skill '${order.skillId}'`);
        }
        const meta = SKILL_META[order.skillId];
        if (meta.targetType === 'ground') {
          if (!order.center || !Number.isSafeInteger(order.center.x) || !Number.isSafeInteger(order.center.z)) {
            return makeError('E_TARGET', `Ground skill '${order.skillId}' requires an integer center cell`);
          }
          const c = order.center;
          if (
            c.x < this.scenario.arena.minX ||
            c.x > this.scenario.arena.maxX ||
            c.z < this.scenario.arena.minZ ||
            c.z > this.scenario.arena.maxZ
          ) {
            return makeError('E_BOUNDS', `Cast center (${c.x},${c.z}) outside arena`);
          }
          if (this.obstacles.some((o) => !o.destroyed && c.x >= o.minX && c.x <= o.maxX && c.z >= o.minZ && c.z <= o.maxZ)) {
            return makeError('E_BLOCKED', `Cast center (${c.x},${c.z}) is obstructed`);
          }
        } else if (meta.targetType === 'self') {
          if (order.targetId !== actor.id) {
            return makeError('E_TARGET', `Self-centered skill '${order.skillId}' must target self`);
          }
        } else {
          const tgt = this.getUnit(order.targetId);
          if (!tgt) return makeError('E_TARGET', `Unknown target '${String(order.targetId)}'`);
          if (meta.targetType === 'enemy' && tgt.team !== 'enemy') {
            return makeError('E_TARGET', `Skill '${order.skillId}' must target an enemy`);
          }
          if (meta.targetType === 'ally' && tgt.team !== 'ally') {
            return makeError('E_TARGET', `Skill '${order.skillId}' must target an ally`);
          }
          if (meta.targetType === 'other_ally' && (tgt.team !== 'ally' || tgt.id === actor.id)) {
            return makeError('E_TARGET', `Skill '${order.skillId}' must target another living ally`);
          }
          if (!tgt.alive) return makeError('E_DEAD', `Target '${tgt.id}' is dead`);
        }

        if (order.mode === 'now' && cmdKind !== 'replace') {
          return makeError('E_MODE', `Cast mode 'now' cannot be appended with 'then'`);
        }
        if (isRearCastMode(order.mode)) {
          if (meta.targetType !== 'enemy' || meta.attackKind !== 'melee') {
            return makeError('E_MODE', `Cast mode '${order.mode}' is only valid for hostile melee skills`);
          }
        }
        if (meta.isVault || meta.targetType === 'self') {
          if (order.mode !== 'now' && order.mode !== 'hold') {
            return makeError('E_MODE', `Skill '${order.skillId}' only accepts 'now' or 'hold'`);
          }
        }
        return null;
      }
      default:
        return makeError('E_PARSE', `Unknown order kind`);
    }
  }

  public advance(ticks: number, stop?: StopCondition[]): AdvanceResult {
    if (this.outcome !== null) {
      return {
        ok: false,
        executedTicks: 0,
        tick: this.tick,
        phase: this.phase,
        events: [],
        triggeredStops: [],
        error: makeError('E_TERMINAL', 'Cannot advance terminal simulation'),
      };
    }
    // F-16: advance() strictly requires paused phase
    if (this.phase !== 'paused') {
      return {
        ok: false,
        executedTicks: 0,
        tick: this.tick,
        phase: this.phase,
        events: [],
        triggeredStops: [],
        error: makeError('E_PHASE', 'advance() requires paused phase'),
      };
    }
    if (!Number.isSafeInteger(ticks) || ticks < 1 || ticks > 36000) {
      return {
        ok: false,
        executedTicks: 0,
        tick: this.tick,
        phase: this.phase,
        events: [],
        triggeredStops: [],
        error: makeError('E_DURATION', `Advance ticks must be integer in [1, 36000], got ${ticks}`),
      };
    }

    const startTick = this.tick;
    this.phase = 'live';

    const allEvents: CombatEvent[] = [];
    let executed = 0;
    let triggered: StopCondition[] = [];

    for (let i = 0; i < ticks; i++) {
      const tr = this.executeSingleTick(stop);
      executed++;
      allEvents.push(...tr.events);
      if (tr.phase === 'victory' || tr.phase === 'defeat') {
        triggered = tr.triggeredStops;
        break;
      }
      if (tr.triggeredStops.length > 0) {
        triggered = tr.triggeredStops;
        break;
      }
    }

    if (this.outcome === null) {
      this.phase = 'paused';
    }

    const expectedSnapshot = normalizeCheckpointSnapshot(this.getSnapshot());
    this.operations.push({
      kind: 'advance',
      tick: startTick,
      ticks: executed,
      expectedEvents: structuredClone(allEvents),
      expectedSnapshot,
    });
    this.lastEvents = structuredClone(allEvents);

    return {
      ok: true,
      executedTicks: executed,
      tick: this.tick,
      phase: this.phase,
      events: structuredClone(allEvents),
      triggeredStops: triggered,
      error: null,
    };
  }

  public stepTick(): TickResult {
    if (this.outcome !== null) {
      return {
        ok: false,
        tick: this.tick,
        phase: this.phase,
        events: [],
        triggeredStops: [],
        error: makeError('E_TERMINAL', 'Cannot step terminal simulation'),
      };
    }
    const startTick = this.tick;
    const tr = this.executeSingleTick();
    this.lastEvents = structuredClone(tr.events);

    // F-02: Record live stepTick() execution into pending segment (flush at 100 ticks or terminal)
    if (!this.pendingLiveSegment) {
      this.pendingLiveSegment = { startTick, ticks: 0, events: [] };
    }
    this.pendingLiveSegment.ticks += 1;
    this.pendingLiveSegment.events.push(...structuredClone(tr.events));
    if (this.outcome !== null || this.pendingLiveSegment.ticks >= 100) {
      this.flushLiveSegment();
    }
    return tr;
  }

  private snapshotAllySkillReady(): Map<string, boolean> {
    const map = new Map<string, boolean>();
    for (const u of this.units) {
      if (!u.alive || u.team !== 'ally') continue;
      for (const sid of u.skills) {
        const sk = this.tuning.skills[sid];
        const cdAt = u.cooldowns[sid] ?? 0;
        map.set(`${u.id}:${sid}`, u.energy >= sk.cost && this.tick >= cdAt);
      }
    }
    return map;
  }

  private executeSingleTick(stop?: StopCondition[]): TickResult {
    const t = this.tick;
    const preSkillReady = stop?.includes('skill_ready') ? this.snapshotAllySkillReady() : null;

    // Phase 1 — Prepare (F-08: do NOT reset eventSeq if eventSeqTick already equals t!)
    this.tickEvents = [];
    if (this.eventSeqTick !== t) {
      this.eventSeq = 0;
      this.eventSeqTick = t;
    }
    this.pendingAutos = [];

    const startedSkillThisTick = new Set<string>();
    const facedThisTick = new Set<string>();
    const waitedThisTick = new Set<string>();
    const walkedThisTick = new Set<string>();
    const hasMoveIntent = new Set<string>();
    // F-05: Defer BFS path generation until Phase 4 (after ALL Phase 3 skill commitments & facing updates!)
    const deferredMoveIntents: Array<{ unitId: string; team: 'ally' | 'enemy'; goalPred: (c: Cell) => boolean }> = [];
    const failedMoveNoPath = new Set<string>();

    // Phase 2 — Validate orders and choose aggro (canonical unit order)
    for (const unit of this.units) {
      if (!unit.alive) continue;
      if (isBroken(unit, t)) {
        this.metrics.units[unit.id].brokenTicks++;
      }

      if (unit.team === 'ally') {
        // Loop removing dead-target or already-completed movement goals (F-07: include flank completion inside loop!)
        while (unit.queue.length > 0) {
          const head = unit.queue[0];
          if (head.kind === 'engage') {
            const tgt = this.getUnit(head.targetId);
            if (!tgt || !tgt.alive) {
              unit.queue.shift();
              unit.blockedTicks = 0;
              this.emit('order_done', unit.id, head.targetId, null, null, null, null, head.kind);
              continue;
            }
          } else if (head.kind === 'flank') {
            const tgt = this.getUnit(head.targetId);
            if (!tgt || !tgt.alive) {
              unit.queue.shift();
              unit.blockedTicks = 0;
              this.emit('order_done', unit.id, head.targetId, null, null, null, null, head.kind);
              continue;
            }
            if (isRearPosition(unit, tgt, head.side, this.obstacles)) {
              unit.queue.shift();
              unit.blockedTicks = 0;
              this.emit('order_done', unit.id, tgt.id, null, null, null, { x: unit.x, z: unit.z }, 'flank');
              continue;
            }
          } else if (head.kind === 'cast') {
            const meta = SKILL_META[head.skillId];
            if (meta.targetType !== 'ground' && meta.targetType !== 'self') {
              const tgt = this.getUnit(head.targetId);
              if (!tgt || !tgt.alive) {
                unit.queue.shift();
                unit.blockedTicks = 0;
                this.emit('order_failed', unit.id, head.targetId, head.skillId, null, null, null, 'E_DEAD');
                continue;
              }
            }
          } else if (head.kind === 'move') {
            if (unit.x === head.destination.x && unit.z === head.destination.z) {
              unit.queue.shift();
              unit.blockedTicks = 0;
              this.emit('order_done', unit.id, null, null, null, null, { x: unit.x, z: unit.z }, 'move');
              continue;
            }
          } else if (head.kind === 'zone') {
            const z = this.scenario.zones.find((zn) => zn.id === head.zoneId);
            if (z && isCellInZone(unit, z)) {
              unit.queue.shift();
              unit.blockedTicks = 0;
              this.emit('order_done', unit.id, null, null, null, null, { x: unit.x, z: unit.z }, 'zone');
              continue;
            }
          }
          break;
        }
      } else {
        const aggro = selectAggroTarget(unit, this.units, this.tuning, t);
        unit.aggroTargetId = aggro ? aggro.id : null;
      }
    }

    // Phase 3 — Choose actions and commit skills
    for (const unit of this.units) {
      if (!unit.alive || isBroken(unit, t) || unit.cast !== null || t < unit.actionReadyAt) {
        continue;
      }

      if (unit.team === 'ally') {
        const head = unit.queue[0];
        if (!head) continue;

        if (head.kind === 'wait') {
          waitedThisTick.add(unit.id);
          head.remainingTicks -= 1;
          if (head.remainingTicks <= 0) {
            unit.queue.shift();
            this.emit('order_done', unit.id, null, null, null, null, null, 'wait');
          }
          continue;
        }

        if (head.kind === 'face') {
          unit.facing = head.facing;
          facedThisTick.add(unit.id);
          unit.queue.shift();
          this.emit('order_done', unit.id, null, null, null, null, null, 'face');
          continue;
        }

        if (head.kind === 'cast') {
          const meta = SKILL_META[head.skillId];
          const tgt = head.targetId ? this.getUnit(head.targetId) ?? null : null;
          const startErr = validateSkillStart(
            unit,
            head.skillId,
            tgt,
            head.center,
            this.units,
            this.scenario.arena,
            this.obstacles,
            this.tuning,
            t
          );

          if (head.mode === 'now') {
            if (startErr === null) {
              this.commitSkill(unit, head.skillId, tgt, head.center, t);
              startedSkillThisTick.add(unit.id);
              unit.queue.shift();
              unit.blockedTicks = 0;
              this.emit('order_done', unit.id, head.targetId, head.skillId, null, null, head.center, 'cast');
            } else {
              unit.queue.shift();
              this.emit('order_failed', unit.id, head.targetId, head.skillId, null, null, head.center, startErr);
            }
            continue;
          }

          if (head.mode === 'hold') {
            if (startErr === null) {
              this.commitSkill(unit, head.skillId, tgt, head.center, t);
              startedSkillThisTick.add(unit.id);
              unit.queue.shift();
              unit.blockedTicks = 0;
              this.emit('order_done', unit.id, head.targetId, head.skillId, null, null, head.center, 'cast');
            }
            continue;
          }

          if (isRearCastMode(head.mode)) {
            if (tgt && tgt.alive) {
              const side = castModeToFlankSide(head.mode);
              if (isRearPosition(unit, tgt, side, this.obstacles)) {
                if (startErr === null) {
                  this.commitSkill(unit, head.skillId, tgt, head.center, t);
                  startedSkillThisTick.add(unit.id);
                  unit.queue.shift();
                  unit.blockedTicks = 0;
                  this.emit('order_done', unit.id, head.targetId, head.skillId, null, null, null, 'cast');
                }
              } else {
                hasMoveIntent.add(unit.id);
                if (t >= unit.moveReadyAt) {
                  deferredMoveIntents.push({
                    unitId: unit.id,
                    team: 'ally',
                    goalPred: (c) => isRearPosition(c, tgt, side, this.obstacles),
                  });
                }
              }
            }
            continue;
          }

          if (head.mode === 'seek') {
            const geoErr = checkLaunchGeometryFromCell(
              unit,
              unit.id,
              head.skillId,
              tgt,
              head.center,
              this.units,
              this.scenario.arena,
              this.obstacles,
              this.tuning
            );
            if (geoErr === null) {
              if (startErr === null) {
                this.commitSkill(unit, head.skillId, tgt, head.center, t);
                startedSkillThisTick.add(unit.id);
                unit.queue.shift();
                unit.blockedTicks = 0;
                this.emit('order_done', unit.id, head.targetId, head.skillId, null, null, head.center, 'cast');
              }
            } else if (meta.targetType !== 'self') {
              hasMoveIntent.add(unit.id);
              if (t >= unit.moveReadyAt) {
                deferredMoveIntents.push({
                  unitId: unit.id,
                  team: 'ally',
                  goalPred: (c) =>
                    checkLaunchGeometryFromCell(
                      c,
                      unit.id,
                      head.skillId,
                      tgt,
                      head.center,
                      this.units,
                      this.scenario.arena,
                      this.obstacles,
                      this.tuning
                    ) === null,
                });
              }
            }
            continue;
          }
          continue;
        }

        // Movement orders: move / zone / engage / flank
        let goalPred: ((c: Cell) => boolean) | null = null;
        if (head.kind === 'move') {
          goalPred = (c) => c.x === head.destination.x && c.z === head.destination.z;
        } else if (head.kind === 'zone') {
          const z = this.scenario.zones.find((zn) => zn.id === head.zoneId);
          if (z) goalPred = (c) => isCellInZone(c, z);
        } else if (head.kind === 'engage') {
          const tgt = this.getUnit(head.targetId);
          if (tgt && tgt.alive) {
            if (isAutoAttackLegalFromCell(unit, unit.auto, tgt, this.obstacles)) {
              continue;
            }
            goalPred = (c) => isAutoAttackLegalFromCell(c, unit.auto, tgt, this.obstacles);
          }
        } else if (head.kind === 'flank') {
          const tgt = this.getUnit(head.targetId);
          if (tgt && tgt.alive) {
            goalPred = (c) => isRearPosition(c, tgt, head.side, this.obstacles);
          }
        }

        if (goalPred) {
          hasMoveIntent.add(unit.id);
          if (t >= unit.moveReadyAt) {
            deferredMoveIntents.push({ unitId: unit.id, team: 'ally', goalPred });
          }
        }
      } else {
        // Enemy AI decision
        const target = this.getUnit(unit.aggroTargetId) ?? null;
        const dec = decideEnemyAction(unit, this.units, this.scenario.arena, this.obstacles, this.tuning, t, target);
        if (dec.facing !== null) {
          unit.facing = dec.facing;
        }
        if (dec.action === 'cast' && dec.skillId) {
          const castTgt = dec.targetId ? this.getUnit(dec.targetId) ?? null : null;
          this.commitSkill(unit, dec.skillId, castTgt, dec.center, t);
          startedSkillThisTick.add(unit.id);
        } else if (dec.action === 'approach') {
          hasMoveIntent.add(unit.id);
          if (t >= unit.moveReadyAt) {
            if (dec.path && dec.path.length >= 2) {
              deferredMoveIntents.push({
                unitId: unit.id,
                team: 'enemy',
                goalPred: (c) => c.x === dec.destination!.x && c.z === dec.destination!.z,
              });
            } else {
              failedMoveNoPath.add(unit.id);
            }
          }
        }
      }
    }

    // Phase 4 — Walking movement (F-05: generate BFS proposals NOW after all Phase 3 facings; F-06: 3-pass application!)
    const moveProposals: MoveProposal[] = [];
    for (const intent of deferredMoveIntents) {
      const unit = this.getUnit(intent.unitId)!;
      if (startedSkillThisTick.has(unit.id)) continue;
      const occ = buildOccupancySet(this.units, unit.id);
      const p = findPathBFS(unit, intent.goalPred, this.scenario.arena, this.obstacles, occ);
      if (p && p.length >= 2) {
        moveProposals.push({
          unitId: unit.id,
          team: intent.team,
          blockedTicks: unit.blockedTicks,
          from: { x: unit.x, z: unit.z },
          to: p[1],
          facing: facingBetween(unit, p[1], unit.facing),
        });
      } else {
        failedMoveNoPath.add(unit.id);
      }
    }

    const { winners, losers } = arbitrateMoves(moveProposals);
    const loserIds = new Set(losers.map((l) => l.unitId));

    // Pass 1: Apply all winning positions and timers
    for (const w of winners) {
      const unit = this.getUnit(w.unitId)!;
      const from = { x: unit.x, z: unit.z };
      unit.x = w.to.x;
      unit.z = w.to.z;
      unit.facing = w.facing;
      unit.moveReadyAt = t + unit.stride;
      unit.blockedTicks = 0;
      walkedThisTick.add(unit.id);
      this.metrics.units[unit.id].cellsWalked++;
      this.emit('move', unit.id, null, null, null, from, { x: unit.x, z: unit.z }, null);
    }

    // Pass 2: Update post-walk enemy facing toward aggro target
    for (const w of winners) {
      const unit = this.getUnit(w.unitId)!;
      if (unit.team === 'enemy' && unit.aggroTargetId) {
        const aggro = this.getUnit(unit.aggroTargetId);
        if (aggro && aggro.alive) {
          unit.facing = facingBetween(unit, aggro, unit.facing);
        }
      }
    }

    // Pass 3: Evaluate movement/zone/flank completion against FINAL positions and facings!
    for (const w of winners) {
      const unit = this.getUnit(w.unitId)!;
      if (unit.team === 'ally' && unit.queue.length > 0) {
        const head = unit.queue[0];
        if (head.kind === 'move' && unit.x === head.destination.x && unit.z === head.destination.z) {
          unit.queue.shift();
          this.emit('order_done', unit.id, null, null, null, null, { x: unit.x, z: unit.z }, 'move');
        } else if (head.kind === 'zone') {
          const z = this.scenario.zones.find((zn) => zn.id === head.zoneId);
          if (z && isCellInZone(unit, z)) {
            unit.queue.shift();
            this.emit('order_done', unit.id, null, null, null, null, { x: unit.x, z: unit.z }, 'zone');
          }
        } else if (head.kind === 'flank') {
          const tgt = this.getUnit(head.targetId);
          if (tgt && tgt.alive && isRearPosition(unit, tgt, head.side, this.obstacles)) {
            unit.queue.shift();
            this.emit('order_done', unit.id, tgt.id, null, null, null, { x: unit.x, z: unit.z }, 'flank');
          }
        }
      }
    }

    for (const unit of this.units) {
      if (!unit.alive) continue;
      if (loserIds.has(unit.id) || failedMoveNoPath.has(unit.id)) {
        unit.blockedTicks = Math.min(1000000, unit.blockedTicks + 1);
        this.metrics.units[unit.id].blockedTicks++;
      } else if (!hasMoveIntent.has(unit.id) && !walkedThisTick.has(unit.id)) {
        unit.blockedTicks = 0;
      }
    }

    // Phase 5 — Commit automatic attacks
    for (const unit of this.units) {
      if (!unit.alive || isBroken(unit, t)) continue;
      if (unit.cast !== null || startedSkillThisTick.has(unit.id) || facedThisTick.has(unit.id)) continue;
      if (t < unit.actionReadyAt || t < unit.autoReadyAt) continue;

      let target: RuntimeUnit | null = null;
      if (unit.team === 'ally') {
        target = this.selectAllyAutoTarget(unit);
      } else {
        const aggro = this.getUnit(unit.aggroTargetId);
        if (aggro && aggro.alive && isAutoAttackLegalFromCell(unit, unit.auto, aggro, this.obstacles)) {
          target = aggro;
        }
      }
      if (!target) continue;

      unit.facing = facingBetween(unit, target, unit.facing);
      unit.autoReadyAt = t + unit.auto.period;
      this.metrics.units[unit.id].autosCommitted++;
      this.pendingAutos.push({ actorId: unit.id, targetId: target.id, cancelled: false });
      this.emit('auto_commit', unit.id, target.id, null, null, null, null, null);
    }

    // Phase 6 — Resolve skill impacts
    const readyCasts = this.units
      .filter((u) => u.alive && u.cast !== null && u.cast.resolveAt === t)
      .map((u) => ({ unitId: u.id, skillId: u.cast!.skillId }));

    readyCasts.sort((a, b) => {
      const pa = SKILL_IMPACT_PRIORITY[a.skillId];
      const pb = SKILL_IMPACT_PRIORITY[b.skillId];
      if (pa !== pb) return pa - pb;
      return asciiCompare(a.unitId, b.unitId);
    });

    for (const rc of readyCasts) {
      const caster = this.getUnit(rc.unitId);
      if (!caster || !caster.alive || isBroken(caster, t) || !caster.cast) continue;
      if (caster.cast.resolveAt !== t || caster.cast.skillId !== rc.skillId) continue;
      this.resolveSkillImpact(caster, t);
    }

    // Phase 7 — Resolve automatic attacks
    for (const pa of this.pendingAutos) {
      if (pa.cancelled) continue;
      const actor = this.getUnit(pa.actorId);
      const target = this.getUnit(pa.targetId);
      if (!actor || !actor.alive || isBroken(actor, t)) continue;
      if (!target || !target.alive) {
        this.emit('fizzle', actor.id, pa.targetId, null, null, null, null, 'E_DEAD');
        continue;
      }
      if (!isAutoAttackLegalFromCell(actor, actor.auto, target, this.obstacles)) {
        const reason: ErrorCode = actor.auto.kind === 'melee' || distanceSquared(actor, target) > actor.auto.range * actor.auto.range
          ? 'E_DISTANCE'
          : 'E_LOS';
        this.emit('fizzle', actor.id, target.id, null, null, null, null, reason);
        continue;
      }
      const arcInfo = classifyArc(target.facing, target, actor);
      const covered = actor.auto.kind === 'direct' ? isTargetCovered(actor, target, this.obstacles) : false;
      this.metrics.units[actor.id].autosHit++;
      this.applyDamageAndBreak(
        actor,
        target,
        actor.auto.damage,
        0,
        actor.auto.break,
        actor.auto.kind,
        arcInfo.arc,
        covered,
        false,
        false,
        null,
        t
      );
    }

    // Phase 8 — Advance boundary and resources
    this.tick = t + 1;
    const newTick = this.tick;

    for (const unit of this.units) {
      if (!unit.alive) continue;
      // Expire statuses whose until <= newTick
      for (let i = unit.statuses.length - 1; i >= 0; i--) {
        const st = unit.statuses[i];
        if (st.until <= newTick) {
          unit.statuses.splice(i, 1);
          this.emit('status_expire', st.sourceId, unit.id, null, null, null, null, st.kind);
        }
      }
      // Recover broken units
      if (unit.brokenUntil > 0 && newTick >= unit.brokenUntil) {
        unit.brokenUntil = 0;
        unit.breakValue = 0;
        unit.lastBreakAt = null;
        this.emit('recover', unit.id, unit.id, null, null, null, null, 'natural');
      }
      // Break decay
      if (
        unit.brokenUntil === 0 &&
        unit.breakValue > 0 &&
        unit.lastBreakAt !== null &&
        newTick - unit.lastBreakAt >= this.tuning.global.breakQuietTicks
      ) {
        unit.breakValue = Math.max(0, unit.breakValue - this.tuning.global.breakDecay);
        if (unit.breakValue === 0) unit.lastBreakAt = null;
      }
    }

    if (newTick % this.tuning.global.resourcePulseTicks === 0) {
      for (const unit of this.units) {
        if (!unit.alive) continue;
        const gain = Math.min(unit.maxEnergy - unit.energy, unit.energyRegen);
        if (gain > 0) {
          unit.energy += gain;
          this.emit('energy', unit.id, unit.id, null, gain, null, null, 'pulse');
        }
        if (unit.team === 'enemy') {
          decayThreat(unit, this.tuning.global.threatDecay);
        }
      }
    }

    // Phase 9 — Evaluate outcome
    const livingAllies = this.units.filter((u) => u.team === 'ally' && u.alive);
    const livingEnemies = this.units.filter((u) => u.team === 'enemy' && u.alive);
    this.metrics.elapsedTicks = newTick;
    this.metrics.survivingAllies = livingAllies.length;
    this.metrics.survivingEnemies = livingEnemies.length;

    const reqDead = this.scenario.objective.requiredSurvivors.some((aid) => {
      const u = this.getUnit(aid);
      return !u || !u.alive;
    });

    if (reqDead) {
      this.outcome = { result: 'defeat', reason: 'required_ally_dead', atTick: newTick, rank: 'F' };
      this.phase = 'defeat';
      this.emit('outcome', null, null, null, null, null, null, 'required_ally_dead');
    } else if (livingAllies.length < this.scenario.objective.minSurvivingAllies) {
      this.outcome = { result: 'defeat', reason: 'insufficient_survivors', atTick: newTick, rank: 'F' };
      this.phase = 'defeat';
      this.emit('outcome', null, null, null, null, null, null, 'insufficient_survivors');
    } else if (livingEnemies.length === 0) {
      const rank = this.computeVictoryRank(livingAllies, newTick);
      this.outcome = { result: 'victory', reason: 'eliminated', atTick: newTick, rank };
      this.phase = 'victory';
      this.emit('outcome', null, null, null, null, null, null, 'eliminated');
    } else if (newTick >= this.scenario.objective.timeLimitTicks) {
      this.outcome = { result: 'defeat', reason: 'timeout', atTick: newTick, rank: 'F' };
      this.phase = 'defeat';
      this.emit('outcome', null, null, null, null, null, null, 'timeout');
    }

    // Phase 10 — Stop conditions & invariants
    const triggeredStops: StopCondition[] = [];
    if (stop && stop.length > 0 && this.outcome === null) {
      this.evaluateStopConditions(stop, preSkillReady, triggeredStops);
    }

    if (this.checkInvariants) this.assertInvariants();
    void waitedThisTick;

    return {
      ok: true,
      tick: this.tick,
      phase: this.phase,
      events: structuredClone(this.tickEvents),
      triggeredStops,
      error: null,
    };
  }

  private computeVictoryRank(livingAllies: RuntimeUnit[], elapsedTicks: number): 'S' | 'A' | 'B' | 'C' {
    const sumRemainingHp = livingAllies.reduce((acc, u) => acc + u.hp, 0);
    const sumInitialMaxHp = this.units
      .filter((u) => u.team === 'ally')
      .reduce((acc, u) => acc + u.maxHp, 0);
    const hpBp = Math.floor((10000 * sumRemainingHp) / sumInitialMaxHp);
    const timeBp = Math.floor((10000 * elapsedTicks) / this.scenario.objective.timeLimitTicks);
    if (livingAllies.length === 4 && hpBp >= 7000 && timeBp <= 6000) return 'S';
    if (livingAllies.length === 4 && hpBp >= 4500 && timeBp <= 8000) return 'A';
    if (livingAllies.length >= 3) return 'B';
    return 'C';
  }

  private evaluateStopConditions(
    stop: StopCondition[],
    preSkillReady: Map<string, boolean> | null,
    out: StopCondition[]
  ): void {
    const evs = this.tickEvents;
    for (const cond of stop) {
      let hit = false;
      switch (cond) {
        case 'telegraph':
          hit = evs.some((e) => e.type === 'cast_start' && e.skillId !== null && this.tuning.skills[e.skillId].windup > 0);
          break;
        case 'enemy_cast':
          hit = evs.some((e) => e.type === 'cast_start' && e.actorId !== null && this.getUnit(e.actorId)?.team === 'enemy');
          break;
        case 'ally_cast':
          hit = evs.some((e) => e.type === 'cast_start' && e.actorId !== null && this.getUnit(e.actorId)?.team === 'ally');
          break;
        case 'break':
          hit = evs.some((e) => e.type === 'broken');
          break;
        case 'ally_broken':
          hit = evs.some((e) => e.type === 'broken' && e.targetId !== null && this.getUnit(e.targetId)?.team === 'ally');
          break;
        case 'enemy_broken':
          hit = evs.some((e) => e.type === 'broken' && e.targetId !== null && this.getUnit(e.targetId)?.team === 'enemy');
          break;
        case 'death':
          hit = evs.some((e) => e.type === 'death');
          break;
        case 'ally_death':
          hit = evs.some((e) => e.type === 'death' && e.targetId !== null && this.getUnit(e.targetId)?.team === 'ally');
          break;
        case 'enemy_death':
          hit = evs.some((e) => e.type === 'death' && e.targetId !== null && this.getUnit(e.targetId)?.team === 'enemy');
          break;
        case 'interrupt':
          hit = evs.some((e) => e.type === 'interrupt');
          break;
        case 'order_done':
          hit = evs.some((e) => e.type === 'order_done');
          break;
        case 'impact':
          hit = evs.some((e) => e.type === 'cast_impact');
          break;
        case 'skill_ready':
          if (preSkillReady) {
            for (const u of this.units) {
              if (!u.alive || u.team !== 'ally') continue;
              for (const sid of u.skills) {
                const sk = this.tuning.skills[sid];
                const cdAt = u.cooldowns[sid] ?? 0;
                const nowReady = u.energy >= sk.cost && this.tick >= cdAt;
                const wasReady = preSkillReady.get(`${u.id}:${sid}`) ?? false;
                if (!wasReady && nowReady) {
                  hit = true;
                  break;
                }
              }
              if (hit) break;
            }
          }
          break;
      }
      if (hit && !out.includes(cond)) out.push(cond);
    }
  }

  private selectAllyAutoTarget(ally: RuntimeUnit): RuntimeUnit | null {
    if (ally.autoMode === 'off') return null;
    if (ally.autoMode === 'focus') {
      const f = this.getUnit(ally.focusId);
      if (f && f.alive && f.team === 'enemy' && isAutoAttackLegalFromCell(ally, ally.auto, f, this.obstacles)) {
        return f;
      }
      return null;
    }
    // free mode: prefer active order's hostile target if legal
    const head = ally.queue[0];
    if (head && (head.kind === 'engage' || head.kind === 'flank' || head.kind === 'cast')) {
      const tid = 'targetId' in head ? head.targetId : null;
      const ot = tid ? this.getUnit(tid) : null;
      if (ot && ot.alive && ot.team === 'enemy' && isAutoAttackLegalFromCell(ally, ally.auto, ot, this.obstacles)) {
        return ot;
      }
    }
    const candidates = this.units.filter(
      (u) => u.alive && u.team === 'enemy' && isAutoAttackLegalFromCell(ally, ally.auto, u, this.obstacles)
    );
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => {
      const d2a = distanceSquared(ally, a);
      const d2b = distanceSquared(ally, b);
      if (d2a !== d2b) return d2a - d2b;
      if (a.hp !== b.hp) return a.hp - b.hp;
      return asciiCompare(a.id, b.id);
    });
    return candidates[0];
  }

  private commitSkill(
    actor: RuntimeUnit,
    skillId: SkillId,
    target: RuntimeUnit | null,
    center: Cell | null,
    t: number
  ): void {
    const sk = this.tuning.skills[skillId];
    const meta = SKILL_META[skillId];

    // Face target or center before recording cast facing (self keeps current facing)
    if (meta.targetType === 'ground' && center) {
      actor.facing = facingBetween(actor, center, actor.facing);
    } else if (meta.targetType !== 'self' && target) {
      actor.facing = facingBetween(actor, target, actor.facing);
    }

    actor.energy -= sk.cost;
    this.metrics.units[actor.id].energySpent += sk.cost;
    this.metrics.units[actor.id].skillsStarted++;
    actor.cooldowns[skillId] = t + sk.cooldown;

    const resolveAt = t + sk.windup;
    const storedTargetId =
      meta.targetType === 'self'
        ? actor.id
        : meta.targetType === 'ground'
          ? actor.team === 'enemy' && target
            ? target.id
            : null
          : target?.id ?? null;
    const storedCenter =
      meta.targetType === 'self'
        ? { x: actor.x, z: actor.z }
        : meta.targetType === 'ground' && center
          ? { x: center.x, z: center.z }
          : null;

    actor.cast = {
      skillId,
      startAt: t,
      resolveAt,
      targetId: storedTargetId,
      center: storedCenter,
      origin: { x: actor.x, z: actor.z },
      facing: actor.facing,
    };
    actor.actionReadyAt = resolveAt + sk.recovery;

    this.emit('cast_start', actor.id, storedTargetId, skillId, sk.cost, { x: actor.x, z: actor.z }, storedCenter, null);
  }

  private resolveSkillImpact(caster: RuntimeUnit, t: number): void {
    const cast = caster.cast!;
    const sid = cast.skillId;
    const meta = SKILL_META[sid];
    caster.cast = null;

    const target = cast.targetId ? this.getUnit(cast.targetId) ?? null : null;

    // Revalidate impact geometry
    if (meta.isVault) {
      const geoErr = checkLaunchGeometryFromCell(
        caster,
        caster.id,
        sid,
        null,
        cast.center,
        this.units,
        this.scenario.arena,
        this.obstacles,
        this.tuning
      );
      if (geoErr !== null || !cast.center) {
        this.metrics.units[caster.id].skillsFizzled++;
        this.emit('fizzle', caster.id, null, sid, null, { x: caster.x, z: caster.z }, cast.center, geoErr ?? 'E_BLOCKED');
        return;
      }
      const from = { x: caster.x, z: caster.z };
      caster.facing = facingBetween(from, cast.center, caster.facing);
      caster.x = cast.center.x;
      caster.z = cast.center.z;
      caster.moveReadyAt = Math.max(caster.moveReadyAt, t + caster.stride);
      caster.blockedTicks = 0;
      this.metrics.units[caster.id].vaults++;
      this.metrics.units[caster.id].skillsResolved++;
      this.emit('vault', caster.id, null, sid, null, from, { x: caster.x, z: caster.z }, null);
      this.emit('cast_impact', caster.id, null, sid, null, from, { x: caster.x, z: caster.z }, null);
      return;
    }

    if (meta.targetType === 'ground' && cast.center) {
      const c = cast.center;
      const blocked = this.obstacles.some(
        (o) => !o.destroyed && c.x >= o.minX && c.x <= o.maxX && c.z >= o.minZ && c.z <= o.maxZ
      );
      if (blocked) {
        this.metrics.units[caster.id].skillsFizzled++;
        this.emit('fizzle', caster.id, null, sid, null, { x: caster.x, z: caster.z }, c, 'E_BLOCKED');
        return;
      }
    } else if (meta.targetType !== 'self') {
      if (!target || !target.alive) {
        this.metrics.units[caster.id].skillsFizzled++;
        this.emit('fizzle', caster.id, cast.targetId, sid, null, { x: caster.x, z: caster.z }, null, 'E_DEAD');
        return;
      }
      const sk = this.tuning.skills[sid];
      if (meta.attackKind === 'melee') {
        if (!isMeleeLegal(caster, target, sk.range, this.obstacles)) {
          this.metrics.units[caster.id].skillsFizzled++;
          this.emit('fizzle', caster.id, target.id, sid, null, { x: caster.x, z: caster.z }, null, 'E_DISTANCE');
          return;
        }
      } else {
        if (distanceSquared(caster, target) > sk.range * sk.range) {
          this.metrics.units[caster.id].skillsFizzled++;
          this.emit('fizzle', caster.id, target.id, sid, null, { x: caster.x, z: caster.z }, null, 'E_DISTANCE');
          return;
        }
        if (meta.requiresLaunchLOS && !hasLOS(caster, target, this.obstacles)) {
          this.metrics.units[caster.id].skillsFizzled++;
          this.emit('fizzle', caster.id, target.id, sid, null, { x: caster.x, z: caster.z }, null, 'E_LOS');
          return;
        }
      }
    }

    this.metrics.units[caster.id].skillsResolved++;
    this.emit('cast_impact', caster.id, cast.targetId, sid, null, { x: caster.x, z: caster.z }, cast.center, null);

    switch (sid) {
      case 'ren_cut': {
        const sk = this.tuning.skills.ren_cut;
        const arc = classifyArc(target!.facing, target!, caster).arc;
        const rearBonus = arc === 'rear' ? sk.rearBonus : 0;
        this.applyDamageAndBreak(caster, target!, sk.damage, rearBonus, sk.break, 'melee', arc, false, true, true, sid, t);
        break;
      }
      case 'ren_sever': {
        const sk = this.tuning.skills.ren_sever;
        const arc = classifyArc(target!.facing, target!, caster).arc;
        const rearBonus = arc === 'rear' ? sk.rearBonus : 0;
        this.applyDamageAndBreak(caster, target!, sk.damage, rearBonus, sk.break, 'melee', arc, false, true, true, sid, t);
        break;
      }
      case 'kurumi_challenge': {
        const sk = this.tuning.skills.kurumi_challenge;
        addThreat(target!, 'ally_kurumi', sk.threat);
        applyStatus(target!, 'taunt', caster.id, sk.tauntTicks, t);
        this.emit('status_apply', caster.id, target!.id, sid, sk.tauntTicks, null, null, 'taunt');
        applyStatus(caster, 'brace', caster.id, sk.braceTicks, t);
        this.emit('status_apply', caster.id, caster.id, sid, sk.braceTicks, null, null, 'brace');
        // Update target aggro and facing (if unbroken, not casting, not recovering)
        target!.aggroTargetId = caster.id;
        if (!isBroken(target!, t) && target!.cast === null && t >= target!.actionReadyAt) {
          target!.facing = facingBetween(target!, caster, target!.facing);
        }
        break;
      }
      case 'kurumi_ram': {
        const sk = this.tuning.skills.kurumi_ram;
        const arc = classifyArc(target!.facing, target!, caster).arc;
        this.applyDamageAndBreak(caster, target!, sk.damage, 0, sk.break, 'melee', arc, false, true, true, sid, t);
        break;
      }
      case 'kurumi_bulwark': {
        const sk = this.tuning.skills.kurumi_bulwark;
        const fp = computeAreaFootprint(cast.center!, sk.radius, this.scenario.arena, this.obstacles);
        const fpSet = new Set(fp.map((c) => cellKey(c.x, c.z)));
        for (const u of this.units) {
          if (!u.alive || u.team !== 'ally' || !fpSet.has(cellKey(u.x, u.z))) continue;
          applyStatus(u, 'brace', caster.id, sk.braceTicks, t);
          this.emit('status_apply', caster.id, u.id, sid, sk.braceTicks, null, null, 'brace');
        }
        break;
      }
      case 'manami_lance': {
        const sk = this.tuning.skills.manami_lance;
        const arc = classifyArc(target!.facing, target!, caster).arc;
        this.applyDamageAndBreak(caster, target!, sk.damage, 0, sk.break, 'direct', arc, false, true, true, sid, t);
        break;
      }
      case 'manami_spike': {
        const sk = this.tuning.skills.manami_spike;
        const arc = classifyArc(target!.facing, target!, caster).arc;
        const covered = isTargetCovered(caster, target!, this.obstacles);
        this.applyDamageAndBreak(caster, target!, sk.damage, 0, sk.break, 'direct', arc, covered, false, true, sid, t);
        break;
      }
      case 'manami_salvo': {
        const sk = this.tuning.skills.manami_salvo;
        const center = cast.center!;
        const fp = computeAreaFootprint(center, sk.radius, this.scenario.arena, this.obstacles);
        const fpSet = new Set(fp.map((c) => cellKey(c.x, c.z)));
        const affectedEnemies = this.units.filter(
          (u) => u.alive && u.team === 'enemy' && fpSet.has(cellKey(u.x, u.z))
        );
        const affectedObstacles = this.obstacles
          .filter((o) => !o.destroyed && o.maxHp !== null && obstacleQualifiesForBlast(center, sk.radius, o, this.obstacles))
          .sort((a, b) => asciiCompare(a.id, b.id));

        for (const enemy of affectedEnemies) {
          const arc = classifyArc(enemy.facing, enemy, center).arc;
          this.applyDamageAndBreak(caster, enemy, sk.damage, 0, sk.break, 'blast', arc, false, true, true, sid, t);
        }
        for (const obs of affectedObstacles) {
          if (obs.destroyed || obs.hp === null) continue;
          const dealt = Math.min(obs.hp, sk.obstacleDamage);
          obs.hp -= dealt;
          this.emit('obstacle_damage', caster.id, obs.id, sid, dealt, null, null, null);
          if (obs.hp === 0) {
            obs.destroyed = true;
            this.emit('obstacle_destroy', caster.id, obs.id, sid, null, null, null, null);
          }
        }
        break;
      }
      case 'simone_mend': {
        const sk = this.tuning.skills.simone_mend;
        const actualHeal = Math.min(target!.maxHp - target!.hp, sk.heal);
        target!.hp += actualHeal;
        this.metrics.units[caster.id].healingDone += actualHeal;
        this.metrics.units[target!.id].healingReceived += actualHeal;
        this.emit('heal', caster.id, target!.id, sid, actualHeal, null, null, null);
        addHealThreat(this.units, caster.id as AllyId, actualHeal, this.tuning);
        break;
      }
      case 'simone_relay': {
        const sk = this.tuning.skills.simone_relay;
        const wasBroken = isBroken(target!, t);
        if (wasBroken || target!.breakValue > 0 || target!.lastBreakAt !== null) {
          target!.brokenUntil = 0;
          target!.breakValue = 0;
          target!.lastBreakAt = null;
          if (wasBroken) {
            this.emit('recover', caster.id, target!.id, sid, null, null, null, 'relay');
          }
        }
        const grant = Math.min(target!.maxEnergy - target!.energy, sk.energyGrant);
        target!.energy += grant;
        this.metrics.units[caster.id].energyGranted += grant;
        this.emit('energy', caster.id, target!.id, sid, grant, null, null, 'relay');
        break;
      }
      case 'simone_expose': {
        const sk = this.tuning.skills.simone_expose;
        applyStatus(target!, 'expose', caster.id, sk.exposeTicks, t);
        this.emit('status_apply', caster.id, target!.id, sid, sk.exposeTicks, null, null, 'expose');
        break;
      }
      case 'sentinel_hammer': {
        const sk = this.tuning.skills.sentinel_hammer;
        const center = cast.center!;
        const fp = computeAreaFootprint(center, sk.radius, this.scenario.arena, this.obstacles);
        const fpSet = new Set(fp.map((c) => cellKey(c.x, c.z)));
        const affectedAllies = this.units.filter(
          (u) => u.alive && u.team === 'ally' && fpSet.has(cellKey(u.x, u.z))
        );
        for (const ally of affectedAllies) {
          const arc = classifyArc(ally.facing, ally, center).arc;
          this.applyDamageAndBreak(caster, ally, sk.damage, 0, sk.break, 'blast', arc, false, true, true, sid, t);
        }
        break;
      }
      case 'sentinel_quake': {
        const sk = this.tuning.skills.sentinel_quake;
        const center = cast.center!;
        const fp = computeAreaFootprint(center, sk.radius, this.scenario.arena, this.obstacles);
        const fpSet = new Set(fp.map((c) => cellKey(c.x, c.z)));
        const affectedAllies = this.units.filter(
          (u) => u.alive && u.team === 'ally' && fpSet.has(cellKey(u.x, u.z))
        );
        for (const ally of affectedAllies) {
          const arc = classifyArc(ally.facing, ally, center).arc;
          this.applyDamageAndBreak(caster, ally, sk.damage, 0, sk.break, 'blast', arc, false, true, true, sid, t);
        }
        break;
      }
      case 'mortar_shell': {
        const sk = this.tuning.skills.mortar_shell;
        const center = cast.center!;
        const fp = computeAreaFootprint(center, sk.radius, this.scenario.arena, this.obstacles);
        const fpSet = new Set(fp.map((c) => cellKey(c.x, c.z)));
        const affectedAllies = this.units.filter(
          (u) => u.alive && u.team === 'ally' && fpSet.has(cellKey(u.x, u.z))
        );
        for (const ally of affectedAllies) {
          const arc = classifyArc(ally.facing, ally, center).arc;
          this.applyDamageAndBreak(caster, ally, sk.damage, 0, sk.break, 'blast', arc, false, true, true, sid, t);
        }
        break;
      }
      case 'hound_rend': {
        const sk = this.tuning.skills.hound_rend;
        const arc = classifyArc(target!.facing, target!, caster).arc;
        this.applyDamageAndBreak(caster, target!, sk.damage, 0, sk.break, 'melee', arc, false, true, true, sid, t);
        break;
      }
    }
  }

  private applyDamageAndBreak(
    attacker: RuntimeUnit,
    target: RuntimeUnit,
    baseDamage: number,
    rearBonus: number,
    incomingBreak: number,
    attackKind: AttackKind,
    arc: 'front' | 'side' | 'rear',
    targetCovered: boolean,
    ignoresCover: boolean,
    isSkill: boolean,
    skillId: SkillId | null,
    t: number
  ): void {
    const preBroken = isBroken(target, t);
    const calc = calculateDamage({
      baseDamage,
      rearBonus,
      attackKind,
      arc,
      target,
      tick: t,
      targetCovered,
      ignoresCover,
      global: this.tuning.global,
    });
    const actualDamage = Math.min(target.hp, calc.calculatedDamage);
    target.hp -= actualDamage;
    calc.details.actualDamage = actualDamage;

    const atkM = this.metrics.units[attacker.id];
    const tgtM = this.metrics.units[target.id];
    atkM.damageDealt += actualDamage;
    tgtM.damageTaken += actualDamage;
    if (isSkill) {
      atkM.skillDamage += actualDamage;
      if (rearBonus > 0 && actualDamage > 0) atkM.rearSkillHits++;
      if (attacker.team === 'ally') {
        this.metrics.alliedDamage += actualDamage;
        this.metrics.alliedSkillDamage += actualDamage;
      } else {
        this.metrics.enemyDamage += actualDamage;
      }
    } else {
      atkM.autoDamage += actualDamage;
      if (attacker.team === 'ally') {
        this.metrics.alliedDamage += actualDamage;
        this.metrics.alliedAutoDamage += actualDamage;
      } else {
        this.metrics.enemyDamage += actualDamage;
      }
    }
    if (preBroken) {
      atkM.damageAgainstBroken += actualDamage;
    }

    const dmgDetail = isSkill
      ? rearBonus > 0
        ? preBroken
          ? 'rear_broken'
          : 'rear'
        : 'skill'
      : 'auto';

    this.emit(
      'damage',
      attacker.id,
      target.id,
      skillId,
      actualDamage,
      { x: attacker.x, z: attacker.z },
      { x: target.x, z: target.z },
      dmgDetail,
      calc.details
    );

    if (target.hp === 0) {
      this.processDeath(target, attacker, t);
      return;
    }

    let acceptedBreak = 0;
    if (incomingBreak > 0 && !isBroken(target, t)) {
      acceptedBreak = Math.min(incomingBreak, target.maxBreak - target.breakValue);
      target.breakValue += acceptedBreak;
      target.lastBreakAt = t;
      atkM.breakDealt += acceptedBreak;
      tgtM.breakTaken += acceptedBreak;
      if (acceptedBreak > 0) {
        this.emit('break_gain', attacker.id, target.id, skillId, acceptedBreak, null, null, null);
      }
      if (target.breakValue === target.maxBreak) {
        this.enterBroken(target, attacker, skillId, t);
      }
    }

    if (attacker.team === 'ally' && target.team === 'enemy') {
      addAttackThreat(target, attacker.id as AllyId, actualDamage, acceptedBreak, this.tuning);
    }
  }

  private enterBroken(victim: RuntimeUnit, attacker: RuntimeUnit, skillId: SkillId | null, t: number): void {
    victim.breakValue = victim.maxBreak;
    victim.brokenUntil = t + 1 + victim.breakDuration;
    this.metrics.units[attacker.id].breaksCaused++;
    this.metrics.units[victim.id].timesBroken++;
    if (victim.team === 'enemy') this.metrics.enemyBreaks++;
    else this.metrics.alliedBreaks++;

    this.emit('broken', attacker.id, victim.id, skillId, victim.breakDuration, null, null, null);

    // Cancel pending auto-attacks committed by victim this tick
    for (const pa of this.pendingAutos) {
      if (pa.actorId === victim.id) pa.cancelled = true;
    }

    // Interrupt active cast
    if (victim.cast !== null) {
      const castSkill = victim.cast.skillId;
      victim.cast = null;
      this.metrics.units[victim.id].skillsInterrupted++;
      if (victim.team === 'enemy') this.metrics.enemyCastsInterruptedByBreak++;
      this.emit('interrupt', attacker.id, victim.id, castSkill, null, null, null, 'break');
    }
  }

  private processDeath(victim: RuntimeUnit, killer: RuntimeUnit, t: number): void {
    if (victim.cast !== null) {
      const castSkill = victim.cast.skillId;
      victim.cast = null;
      this.metrics.units[victim.id].skillsInterrupted++;
      this.emit('interrupt', killer.id, victim.id, castSkill, null, null, null, 'death');
    }
    victim.hp = 0;
    victim.alive = false;
    victim.queue = [];
    victim.statuses = [];
    victim.breakValue = 0;
    victim.brokenUntil = 0;
    victim.lastBreakAt = null;
    victim.blockedTicks = 0;

    this.metrics.units[victim.id].deathAt = t;
    this.metrics.units[killer.id].kills++;

    for (const pa of this.pendingAutos) {
      if (pa.actorId === victim.id) pa.cancelled = true;
    }

    // F-01: Remove taunts/threats/aggro referencing dead victim across ALL enemies (including dead enemies!)
    for (const u of this.units) {
      if (u.team === 'enemy') {
        u.statuses = u.statuses.filter((s) => !(s.kind === 'taunt' && s.sourceId === victim.id));
        if (victim.team === 'ally') {
          delete u.threat[victim.id as AllyId];
        }
        if (u.aggroTargetId === victim.id) {
          u.aggroTargetId = null;
        }
      }
    }
    if (victim.team === 'enemy') {
      victim.threat = {};
      victim.aggroTargetId = null;
    }

    this.emit('death', killer.id, victim.id, null, null, { x: victim.x, z: victim.z }, null, null);
  }

  public exportReplay(): Replay {
    // F-02: Flush pending live ticks before exporting replay
    this.flushLiveSegment();
    return structuredClone({
      format: 'robot-rpg-replay' as const,
      version: 2 as const,
      ruleset: 'tactical-v2' as const,
      tuning: this.tuning,
      scenario: this.scenario,
      operations: this.operations,
      finalSnapshot: normalizeCheckpointSnapshot(this.getSnapshot()),
    });
  }

  public static verifyReplay(replay: unknown): VerificationResult {
    return verifyReplayWithFactory(
      replay,
      (tuning, scenario) => new TacticalSimulation(tuning, scenario),
      (tuning, scenario) => {
        const tv = validateTuning(tuning);
        if (!tv.ok || !tv.value) {
          return { ok: false, tuning: null, scenario: null, message: tv.errors.map((e) => e.message).join('; ') };
        }
        const sv = validateScenario(scenario, tv.value);
        if (!sv.ok || !sv.value) {
          return { ok: false, tuning: null, scenario: null, message: sv.errors.map((e) => e.message).join('; ') };
        }
        return { ok: true, tuning: tv.value, scenario: sv.value, message: '' };
      }
    );
  }

  public assertInvariants(): void {
    const seenCells = new Set<string>();
    let allyDmg = 0;
    let allyAuto = 0;
    let allySkill = 0;

    for (const u of this.units) {
      const checkInt = (val: number, name: string) => {
        if (!Number.isSafeInteger(val)) throw new Error(`I-01 failed: ${u.id}.${name} = ${String(val)}`);
      };
      checkInt(u.hp, 'hp');
      checkInt(u.energy, 'energy');
      checkInt(u.breakValue, 'breakValue');
      checkInt(u.x, 'x');
      checkInt(u.z, 'z');
      checkInt(u.moveReadyAt, 'moveReadyAt');
      checkInt(u.actionReadyAt, 'actionReadyAt');
      checkInt(u.autoReadyAt, 'autoReadyAt');
      checkInt(u.brokenUntil, 'brokenUntil');
      checkInt(u.blockedTicks, 'blockedTicks');

      // F-28: Validate exact cooldown key membership and safe integer values
      const ownedSet = new Set<string>(u.skills);
      const cdKeys = Object.keys(u.cooldowns);
      if (cdKeys.length !== u.skills.length) {
        throw new Error(`I-08 cooldown keys mismatch: ${u.id}`);
      }
      for (const ck of cdKeys) {
        if (!ownedSet.has(ck)) throw new Error(`I-08 unowned cooldown key: ${u.id}.${ck}`);
        const cv = u.cooldowns[ck as SkillId];
        if (typeof cv !== 'number' || !Number.isSafeInteger(cv) || cv < 0) {
          throw new Error(`I-01 invalid cooldown value: ${u.id}.${ck}=${String(cv)}`);
        }
      }

      // F-28: Validate queued skill ownership and integer coordinates
      for (const q of u.queue) {
        if (q.kind === 'move') {
          if (!Number.isSafeInteger(q.destination.x) || !Number.isSafeInteger(q.destination.z)) {
            throw new Error(`I-01 invalid queued move destination: ${u.id}`);
          }
        } else if (q.kind === 'cast') {
          if (!ownedSet.has(q.skillId)) {
            throw new Error(`I-08 unowned queued skill: ${u.id}.${q.skillId}`);
          }
          if (q.center && (!Number.isSafeInteger(q.center.x) || !Number.isSafeInteger(q.center.z))) {
            throw new Error(`I-01 invalid queued cast center: ${u.id}`);
          }
        } else if (q.kind === 'wait') {
          if (!Number.isSafeInteger(q.remainingTicks) || q.remainingTicks < 1) {
            throw new Error(`I-01 invalid queued wait ticks: ${u.id}`);
          }
        }
      }

      if (u.hp < 0 || u.hp > u.maxHp) throw new Error(`I-02 hp bounds: ${u.id} hp=${u.hp}`);
      if (u.alive !== (u.hp > 0)) throw new Error(`I-02 alive mismatch: ${u.id}`);
      if (u.energy < 0 || u.energy > u.maxEnergy) throw new Error(`I-03 energy bounds: ${u.id}`);
      if (u.queue.length > MAX_QUEUE_LENGTH) throw new Error(`I-12 queue cap: ${u.id}`);

      if (u.alive) {
        const broken = u.brokenUntil > this.tick;
        if (broken ? u.breakValue !== u.maxBreak : u.breakValue >= u.maxBreak) {
          throw new Error(`I-04 break consistency: ${u.id} br=${u.breakValue} until=${u.brokenUntil} tick=${this.tick}`);
        }
        const ck = cellKey(u.x, u.z);
        if (seenCells.has(ck)) throw new Error(`I-05 duplicate cell: ${ck}`);
        seenCells.add(ck);
        if (
          u.x < this.scenario.arena.minX ||
          u.x > this.scenario.arena.maxX ||
          u.z < this.scenario.arena.minZ ||
          u.z > this.scenario.arena.maxZ ||
          this.obstacles.some((o) => !o.destroyed && u.x >= o.minX && u.x <= o.maxX && u.z >= o.minZ && u.z <= o.maxZ)
        ) {
          throw new Error(`I-06 illegal pos: ${u.id} (${u.x},${u.z})`);
        }
        if (u.cast) {
          if (u.brokenUntil !== 0 || u.cast.resolveAt < this.tick || u.actionReadyAt < u.cast.resolveAt + 1) {
            throw new Error(`I-07 cast consistency: ${u.id}`);
          }
          if (!u.skills.includes(u.cast.skillId)) throw new Error(`I-08 cast ownership: ${u.id}`);
        }
        const seenSt = new Set<string>();
        for (const s of u.statuses) {
          if (seenSt.has(s.kind)) throw new Error(`I-09 duplicate status: ${u.id}.${s.kind}`);
          seenSt.add(s.kind);
          if (s.until <= this.tick) throw new Error(`I-09 expired status: ${u.id}.${s.kind}`);
        }
      } else {
        if (u.cast !== null || u.queue.length !== 0 || u.brokenUntil !== 0 || u.statuses.length !== 0) {
          throw new Error(`I-10 dead unit inactivity: ${u.id}`);
        }
      }

      if (u.team === 'enemy') {
        for (const [aid, val] of Object.entries(u.threat)) {
          if (val === undefined || !Number.isSafeInteger(val) || val < 0 || val > 1000000) {
            throw new Error(`I-13 threat bounds: ${u.id}.${aid}=${String(val)}`);
          }
          const ally = this.getUnit(aid);
          if (!ally || ally.team !== 'ally' || !ally.alive) {
            throw new Error(`I-13 invalid/dead ally in threat: ${u.id}.${aid}`);
          }
        }
      }

      const um = this.metrics.units[u.id];
      if (um.damageDealt !== um.autoDamage + um.skillDamage) {
        throw new Error(`I-14 unit damage conservation: ${u.id}`);
      }
      if (u.team === 'ally') {
        allyDmg += um.damageDealt;
        allyAuto += um.autoDamage;
        allySkill += um.skillDamage;
      }
    }

    for (const o of this.obstacles) {
      if (o.maxHp === null) {
        if (o.hp !== null || o.destroyed) throw new Error(`I-11 indestructible obstacle mismatch: ${o.id}`);
      } else {
        if (o.hp === null || o.hp < 0 || o.hp > o.maxHp || o.destroyed !== (o.hp === 0)) {
          throw new Error(`I-11 destructible obstacle mismatch: ${o.id}`);
        }
      }
    }

    if (
      this.metrics.alliedDamage !== allyDmg ||
      this.metrics.alliedAutoDamage !== allyAuto ||
      this.metrics.alliedSkillDamage !== allySkill ||
      this.metrics.alliedDamage !== this.metrics.alliedAutoDamage + this.metrics.alliedSkillDamage
    ) {
      throw new Error(`I-14 global damage conservation failed`);
    }

    if (this.outcome === null ? this.phase !== 'paused' && this.phase !== 'live' : this.phase !== this.outcome.result) {
      throw new Error(`I-15 phase consistency failed`);
    }
  }
}
