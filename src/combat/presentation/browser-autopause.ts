import { computeActionTimeline } from '../core/timeline';
import {
  AdvanceResult,
  CombatEvent,
  Observation,
  TuningConfig,
  UnitObservation,
} from '../core/types';

export interface BrowserAutopause {
  dangerousCasts: boolean;
  enemyBreak: boolean;
  alliedBreak: boolean;
  criticalHp: boolean;
}

export type PauseRule = keyof BrowserAutopause | 'dsl';

export interface PauseCause {
  rule: PauseRule;
  actorId: string | null;
  skillId: string | null;
  actionId: number | null;
  eventId: number | null;
  eventTick: number;
  triggerId: number | null;
  thresholdPct: 35 | null;
  cue: string;
}

export interface BrowserPauseEvent {
  tick: number;
  causes: PauseCause[];
}

export const CRITICAL_HP_THRESHOLD_PCT = 35 as const;

export const DEFAULT_BROWSER_AUTOPAUSE: Readonly<BrowserAutopause> = Object.freeze({
  dangerousCasts: false,
  enemyBreak: false,
  alliedBreak: false,
  criticalHp: false,
});

export const AUTOPAUSE_KEYS: readonly (keyof BrowserAutopause)[] = Object.freeze([
  'dangerousCasts',
  'enemyBreak',
  'alliedBreak',
  'criticalHp',
]);

export const DANGEROUS_ENEMY_SKILLS: ReadonlySet<string> = new Set([
  'hound_dash',
  'sentinel_cleave',
  'sentinel_slam',
  'mortar_bomb',
  'mortar_triple',
]);

export const DANGEROUS_ENEMY_SKILL_LIST: readonly string[] = Object.freeze([
  'hound_dash',
  'sentinel_cleave',
  'sentinel_slam',
  'mortar_bomb',
  'mortar_triple',
]);

const RULE_PRIORITY: Readonly<Record<PauseRule, number>> = Object.freeze({
  alliedBreak: 0,
  criticalHp: 1,
  dangerousCasts: 2,
  enemyBreak: 3,
  dsl: 4,
});

export function isCriticalHp(hp: number, maxHp: number): boolean {
  if (maxHp <= 0) return false;
  return BigInt(hp) * 100n <= BigInt(maxHp) * BigInt(CRITICAL_HP_THRESHOLD_PCT);
}

export function dangerousCastCue(skillId: string, skillKind?: string): string {
  switch (skillId) {
    case 'hound_dash':
      return 'Step off lane';
    case 'sentinel_cleave':
      return 'Check Kurumi E or leave cone';
    case 'sentinel_slam':
      return 'Check Kurumi E or leave area';
    case 'mortar_bomb':
    case 'mortar_triple':
      return 'Move out of marked ground';
    default:
      switch (skillKind) {
        case 'dash':
        case 'line':
          return 'Step off line';
        case 'area':
        case 'selfArea':
        case 'placeHazard':
          return 'Move out of marked area';
        case 'cone':
          return 'Leave cone or interrupt';
        case 'pull':
          return 'Watch pull telegraph';
        default:
          return 'Threatening cast started';
      }
  }
}

export function cloneAutopauseConfig(cfg: BrowserAutopause): BrowserAutopause {
  return {
    dangerousCasts: cfg.dangerousCasts,
    enemyBreak: cfg.enemyBreak,
    alliedBreak: cfg.alliedBreak,
    criticalHp: cfg.criticalHp,
  };
}

export function clonePauseCause(c: PauseCause): PauseCause {
  return {
    rule: c.rule,
    actorId: c.actorId,
    skillId: c.skillId,
    actionId: c.actionId,
    eventId: c.eventId,
    eventTick: c.eventTick,
    triggerId: c.triggerId,
    thresholdPct: c.thresholdPct,
    cue: c.cue,
  };
}

export function clonePauseEvent(ev: BrowserPauseEvent | null): BrowserPauseEvent | null {
  if (!ev) return null;
  return {
    tick: ev.tick,
    causes: ev.causes.map(clonePauseCause),
  };
}

/**
 * Atomic validation for `setAutopauseConfig(patch)` (§3.2).
 * Throws `TypeError` for non-object, null, array, unknown key, or non-boolean value.
 */
export function validateAutopausePatch(patch: unknown): Partial<BrowserAutopause> {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
    throw new TypeError('Autopause config patch must be a plain object');
  }
  const src = patch as Record<string, unknown>;
  const out: Partial<BrowserAutopause> = {};
  for (const key of Reflect.ownKeys(src)) {
    if (typeof key !== 'string' || !(AUTOPAUSE_KEYS as readonly string[]).includes(key)) {
      throw new TypeError(`Unknown autopause config key: "${String(key)}"`);
    }
    const val = src[key];
    if (typeof val !== 'boolean') {
      throw new TypeError(`Autopause config "${key}" must be a boolean`);
    }
    out[key as keyof BrowserAutopause] = val;
  }
  return out;
}

/**
 * Pure browser-only autopause evaluator (§3.1, §3.2).
 * Evaluates real-time step edges without modifying core state, observation, or replays.
 */
export class BrowserAutopauseEvaluator {
  private config: BrowserAutopause = cloneAutopauseConfig(DEFAULT_BROWSER_AUTOPAUSE);
  private seenActionIds = new Set<number>();
  private seenBreakEventIds = new Set<number>();
  private prevAllyCritical = new Map<string, boolean>();
  private lastEvent: BrowserPauseEvent | null = null;

  constructor(initialObs?: Observation) {
    if (initialObs) {
      this.rebase(initialObs, true);
    }
  }

  getConfig(): BrowserAutopause {
    return cloneAutopauseConfig(this.config);
  }

  setConfig(patch: unknown): BrowserAutopause {
    const valid = validateAutopausePatch(patch);
    this.config = {
      ...this.config,
      ...valid,
    };
    return this.getConfig();
  }

  getEnabledCount(): number {
    let n = 0;
    if (this.config.dangerousCasts) n++;
    if (this.config.enemyBreak) n++;
    if (this.config.alliedBreak) n++;
    if (this.config.criticalHp) n++;
    return n;
  }

  getLastEvent(): BrowserPauseEvent | null {
    return clonePauseEvent(this.lastEvent);
  }

  clearLastEvent(): void {
    this.lastEvent = null;
  }

  /**
   * Rebase edge detection from a completed observation without emitting any pause event.
   * Used after explicit advance/exec, reset, or verified replay load.
   */
  rebase(obs: Observation, clearLastEvent = false): void {
    this.seenActionIds.clear();
    this.seenBreakEventIds.clear();
    this.prevAllyCritical.clear();
    for (const u of obs.units) {
      if (u.team === 'ally') {
        this.prevAllyCritical.set(
          u.id,
          u.alive && isCriticalHp(u.resources.hp, u.resources.maxHp)
        );
      }
    }
    if (clearLastEvent) {
      this.lastEvent = null;
    }
  }

  /**
   * Record an explicit DSL autopause result (from `advance()` / `exec()`),
   * keeping one cause per trigger ID sorted by ascending ID.
   */
  recordDslAutopause(dslResult: AdvanceResult): BrowserPauseEvent | null {
    if (dslResult.reason !== 'autopause' || dslResult.triggerIds.length === 0) {
      return null;
    }
    const ids = [...dslResult.triggerIds].sort((a, b) => a - b);
    const causes: PauseCause[] = ids.map((id) => ({
      rule: 'dsl',
      actorId: null,
      skillId: null,
      actionId: null,
      eventId: null,
      eventTick: dslResult.endTick,
      triggerId: id,
      thresholdPct: null,
      cue: `DSL autopause trigger #${id}`,
    }));
    this.lastEvent = { tick: dslResult.endTick, causes };
    return this.getLastEvent();
  }

  /**
   * Evaluate a single completed real-time step boundary against browser rules and DSL triggers.
   * Always consumes edges even when a rule is disabled.
   * Terminal state wins priority and suppresses any new autopause banner.
   */
  evaluateStep(
    obs: Observation,
    stepEvents: ReadonlyArray<CombatEvent>,
    tuning: Readonly<TuningConfig>,
    dslResult: AdvanceResult
  ): BrowserPauseEvent | null {
    const unitById = new Map<string, UnitObservation>();
    const unitIndex = new Map<string, number>();
    obs.units.forEach((u, idx) => {
      unitById.set(u.id, u);
      unitIndex.set(u.id, idx);
    });

    const causes: PauseCause[] = [];

    // 1. Dangerous enemy casts (new skill_start matched to still-active foreground)
    for (const ev of stepEvents) {
      if (
        ev.type !== 'skill_start' ||
        !ev.actorId ||
        !ev.skillId ||
        ev.actionId === null
      ) {
        continue;
      }
      if (this.seenActionIds.has(ev.actionId)) continue;
      this.seenActionIds.add(ev.actionId);

      const actor = unitById.get(ev.actorId);
      if (!actor || !actor.alive || actor.team !== 'enemy') continue;
      const skillCfg = tuning.skills[ev.skillId];
      const isDangerous =
        obs.schemaVersion === 5
          ? DANGEROUS_ENEMY_SKILLS.has(ev.skillId)
          : DANGEROUS_ENEMY_SKILLS.has(ev.skillId) ||
            (skillCfg !== undefined &&
              (skillCfg.castTicks >= 20 ||
                skillCfg.kind === 'area' ||
                skillCfg.kind === 'line' ||
                skillCfg.kind === 'dash' ||
                skillCfg.kind === 'cone' ||
                skillCfg.kind === 'selfArea' ||
                skillCfg.kind === 'placeHazard' ||
                (skillCfg.damage ?? 0) >= 40));
      if (!isDangerous) continue;

      const fg = actor.actions.foreground;
      if (!fg || fg.instanceId !== ev.actionId) continue;
      if (fg.phase !== 'cast' && fg.phase !== 'channel') continue;

      const tl = computeActionTimeline(fg, obs.tick, tuning, obs.deliveries);
      if (tl.isRecovering || tl.remainingImpactCount <= 0) continue;

      if (this.config.dangerousCasts) {
        causes.push({
          rule: 'dangerousCasts',
          actorId: ev.actorId,
          skillId: ev.skillId,
          actionId: ev.actionId,
          eventId: ev.id,
          eventTick: ev.tick,
          triggerId: null,
          thresholdPct: null,
          cue: dangerousCastCue(ev.skillId, skillCfg?.kind),
        });
      }
    }

    // 2. Break starts (living Broken victim at completed boundary, keyed by event ID)
    for (const ev of stepEvents) {
      if (ev.type !== 'break_start' || !ev.targetId) continue;
      if (this.seenBreakEventIds.has(ev.id)) continue;
      this.seenBreakEventIds.add(ev.id);

      const victim = unitById.get(ev.targetId);
      if (!victim || !victim.alive) continue;
      const isBroken = victim.statuses.some(
        (s) => s.id === 'broken' && s.startTick <= obs.tick && obs.tick < s.untilTick
      );
      if (!isBroken) continue;

      if (victim.team === 'ally' && this.config.alliedBreak) {
        causes.push({
          rule: 'alliedBreak',
          actorId: victim.id,
          skillId: null,
          actionId: null,
          eventId: ev.id,
          eventTick: ev.tick,
          triggerId: null,
          thresholdPct: null,
          cue: 'Cover pilot · check taunt and heal',
        });
      } else if (victim.team === 'enemy' && this.config.enemyBreak) {
        causes.push({
          rule: 'enemyBreak',
          actorId: victim.id,
          skillId: null,
          actionId: null,
          eventId: ev.id,
          eventTick: ev.tick,
          triggerId: null,
          thresholdPct: null,
          cue: 'Strike before expiry',
        });
      }
    }

    // 3. Critical HP crossing (strictly above 35% to <= 35% for living allies)
    for (const u of obs.units) {
      if (u.team !== 'ally') continue;
      const prevCrit = this.prevAllyCritical.get(u.id) ?? false;
      if (!u.alive) {
        // Death never triggers critical HP pause; reset arming state
        this.prevAllyCritical.set(u.id, false);
        continue;
      }
      const currCrit = isCriticalHp(u.resources.hp, u.resources.maxHp);
      this.prevAllyCritical.set(u.id, currCrit);

      if (!prevCrit && currCrit && this.config.criticalHp) {
        causes.push({
          rule: 'criticalHp',
          actorId: u.id,
          skillId: null,
          actionId: null,
          eventId: null,
          eventTick: obs.tick,
          triggerId: null,
          thresholdPct: CRITICAL_HP_THRESHOLD_PCT,
          cue: `${u.resources.hp}/${u.resources.maxHp} HP (≤35%) · check Simone Q or withdraw`,
        });
      }
    }

    // Terminal wins priority and suppresses any new banner (§3.1)
    if (obs.result !== 'running' || dslResult.reason === 'terminal') {
      return null;
    }

    // 4. DSL autopause triggers
    if (dslResult.reason === 'autopause' && dslResult.triggerIds.length > 0) {
      for (const triggerId of dslResult.triggerIds) {
        causes.push({
          rule: 'dsl',
          actorId: null,
          skillId: null,
          actionId: null,
          eventId: null,
          eventTick: dslResult.endTick,
          triggerId,
          thresholdPct: null,
          cue: `DSL autopause trigger #${triggerId}`,
        });
      }
    }

    if (causes.length === 0) return null;

    // Sort by rule priority, canonical unit order, then ascending event/trigger ID
    causes.sort((a, b) => {
      const rp = RULE_PRIORITY[a.rule] - RULE_PRIORITY[b.rule];
      if (rp !== 0) return rp;
      const ua = a.actorId !== null ? (unitIndex.get(a.actorId) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
      const ub = b.actorId !== null ? (unitIndex.get(b.actorId) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
      if (ua !== ub) return ua - ub;
      const ia = a.eventId ?? a.triggerId ?? 0;
      const ib = b.eventId ?? b.triggerId ?? 0;
      return ia - ib;
    });

    this.lastEvent = { tick: obs.tick, causes };
    return this.getLastEvent();
  }
}
