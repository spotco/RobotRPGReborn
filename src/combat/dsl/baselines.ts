import { surfaceGap } from '../core/geometry';
import { distSqBig } from '../core/math';
import { stepTowardPoint } from '../core/navigation';
import { createCombat, verifyReplay } from '../core/simulation';
import {
  BaselineReport,
  CombatEngine,
  CombatReplay,
  ScenarioConfig,
  SimulationOptions,
  TuningConfig,
  UnitObservation,
  Vec2,
} from '../core/types';
import { DslController } from './executor';

export interface BaselineRunResult {
  report: BaselineReport;
  replay: CombatReplay;
}

function buildBaselineReport(
  policy: BaselineReport['policy'],
  engine: CombatEngine,
  skillsDisabled: boolean
): BaselineRunResult {
  const obs = engine.observe();
  const replay = engine.exportReplay();
  const ver = verifyReplay(replay);

  const allies = obs.units.filter((u) => u.team === 'ally');
  const enemies = obs.units.filter((u) => u.team === 'enemy');

  let totalAutoDamage = 0;
  let totalSkillDamage = 0;
  let totalHealing = 0;
  let totalInterrupts = 0;
  let totalBreaks = 0;
  let totalRearHits = 0;

  for (const a of allies) {
    const m = obs.metrics.units[a.id];
    totalAutoDamage += m.autoDamage;
    totalSkillDamage += m.skillDamage;
    totalHealing += m.healingDone;
    totalInterrupts += m.interrupts;
    totalBreaks += m.breaksCaused;
    totalRearHits += m.rearHits;
  }

  return {
    report: {
      policy,
      skillsDisabled,
      scenarioId: obs.scenarioId,
      result: obs.result,
      endTick: obs.tick,
      survivingAllies: allies.filter((u) => u.alive).map((u) => u.id),
      survivingEnemies: enemies.filter((u) => u.alive).map((u) => u.id),
      remainingAllyHp: allies.reduce((s, u) => s + (u.alive ? u.resources.hp : 0), 0),
      remainingEnemyHp: enemies.reduce((s, u) => s + (u.alive ? u.resources.hp : 0), 0),
      totalAutoDamage,
      totalSkillDamage,
      totalHealing,
      totalInterrupts,
      totalBreaks,
      totalRearHits,
      metrics: obs.metrics,
      replayVerified: ver.ok,
    },
    replay,
  };
}

function nearestEnemyByCenter(ref: UnitObservation, enemies: UnitObservation[]): UnitObservation | null {
  let best: UnitObservation | null = null;
  let bestD = 0n;
  for (const e of enemies) {
    if (!e.alive) continue;
    const d = distSqBig(ref.body, e.body);
    if (best === null || d < bestD) {
      best = e;
      bestD = d;
    }
  }
  return best;
}

function nearestEnemyByGap(ref: UnitObservation, enemies: UnitObservation[]): UnitObservation | null {
  let best: UnitObservation | null = null;
  let bestGap = Number.MAX_SAFE_INTEGER;
  for (const e of enemies) {
    if (!e.alive) continue;
    const g = surfaceGap(ref.body, e.body);
    if (best === null || g < bestGap) {
      best = e;
      bestGap = g;
    }
  }
  return best;
}

export type BaselinePolicyName = 'idle' | 'rush' | 'spam' | 'team-auto';
export const VALID_BASELINE_POLICIES: ReadonlyArray<BaselinePolicyName> = [
  'idle',
  'rush',
  'spam',
  'team-auto',
];

function runSpamDecisionV6(
  engine: CombatEngine,
  obs: ReturnType<CombatEngine['observe']>,
  allies: UnitObservation[],
  enemies: UnitObservation[],
  skillsDisabled: boolean
): void {
  const tuning = engine.tuning;
  for (const ally of allies) {
    if (ally.aiControlled) continue;
    const nearest = nearestEnemyByGap(ally, enemies);

    if (
      nearest &&
      ally.movement.kind !== 'move' &&
      ally.movement.kind !== 'flank' &&
      ally.actions.foreground === null &&
      !(ally.movement.kind === 'focus' && ally.movement.targetId === nearest.id)
    ) {
      engine.issue({ kind: 'focus', actorId: ally.id, targetId: nearest.id });
    }

    if (skillsDisabled) continue;

    const uCfg = tuning.units[ally.unit];
    if (!uCfg) continue;

    for (const slot of ['Q', 'E'] as const) {
      const sk = tuning.skills[uCfg.skills[slot]];
      if (!sk) continue;

      let res: { ok: boolean } = { ok: false };
      if (sk.kind === 'aegis') {
        if (ally.actions.aura !== null) continue;
        res = nearest
          ? engine.issue({
              kind: 'cast',
              actorId: ally.id,
              slot,
              target: { kind: 'point', pos: { x: nearest.body.x, z: nearest.body.z } },
            })
          : engine.issue({ kind: 'cast', actorId: ally.id, slot, target: { kind: 'self' } });
      } else if (sk.kind === 'heal' || sk.kind === 'areaHeal') {
        const injured = allies.filter((a) => a.resources.hp < a.resources.maxHp);
        if (injured.length === 0) continue;
        injured.sort((a, b) => {
          const lhs = BigInt(a.resources.hp) * BigInt(b.resources.maxHp);
          const rhs = BigInt(b.resources.hp) * BigInt(a.resources.maxHp);
          return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
        });
        const best = injured[0];
        if (sk.target === 'self') {
          res = engine.issue({ kind: 'cast', actorId: ally.id, slot, target: { kind: 'self' } });
        } else if (sk.target === 'ally') {
          res = engine.issue({ kind: 'cast', actorId: ally.id, slot, target: { kind: 'unit', id: best.id } });
        } else {
          res = engine.issue({
            kind: 'cast',
            actorId: ally.id,
            slot,
            target: { kind: 'point', pos: { x: best.body.x, z: best.body.z } },
          });
        }
      } else if (sk.kind === 'cleanse') {
        const needy =
          allies.find((a) =>
            a.statuses.some((s) => s.id === 'vulnerable' || s.id === 'slow' || s.id === 'weaken' || s.id === 'marked')
          ) ??
          allies.find((a) => a.resources.break > 0 || a.resources.hp < a.resources.maxHp);
        if (!needy) continue;
        if (sk.target === 'self') {
          res = engine.issue({ kind: 'cast', actorId: ally.id, slot, target: { kind: 'self' } });
        } else if (sk.target === 'ally') {
          res = engine.issue({ kind: 'cast', actorId: ally.id, slot, target: { kind: 'unit', id: needy.id } });
        } else {
          res = engine.issue({
            kind: 'cast',
            actorId: ally.id,
            slot,
            target: { kind: 'point', pos: { x: needy.body.x, z: needy.body.z } },
          });
        }
      } else if (sk.kind === 'shield' || sk.kind === 'buff') {
        if (sk.target === 'self') {
          res = engine.issue({ kind: 'cast', actorId: ally.id, slot, target: { kind: 'self' } });
        } else if (sk.target === 'ally') {
          res = engine.issue({ kind: 'cast', actorId: ally.id, slot, target: { kind: 'unit', id: ally.id } });
        } else {
          res = engine.issue({
            kind: 'cast',
            actorId: ally.id,
            slot,
            target: { kind: 'point', pos: { x: ally.body.x, z: ally.body.z } },
          });
        }
      } else if (sk.kind === 'dash') {
        if (!nearest) continue;
        const maxDisp = sk.maxDisplacement ?? sk.range;
        const targetCenter: Vec2 = { x: nearest.body.x, z: nearest.body.z };
        const clamped =
          distSqBig(ally.body, targetCenter) <= BigInt(maxDisp) * BigInt(maxDisp)
            ? targetCenter
            : stepTowardPoint(ally.body, targetCenter, maxDisp, ally.body.radius, obs.arena, [], []);
        res = engine.issue({ kind: 'cast', actorId: ally.id, slot, target: { kind: 'point', pos: clamped } });
      } else {
        // Offensive skill (damage, positionalMelee, interrupt, vulnerability, debuff, area, pull, line, cone, selfArea, placeHazard)
        if (!nearest) continue;
        if (sk.target === 'self') {
          res = engine.issue({ kind: 'cast', actorId: ally.id, slot, target: { kind: 'self' } });
        } else if (sk.target === 'enemy') {
          res = engine.issue({ kind: 'cast', actorId: ally.id, slot, target: { kind: 'unit', id: nearest.id } });
        } else {
          res = engine.issue({
            kind: 'cast',
            actorId: ally.id,
            slot,
            target: { kind: 'point', pos: { x: nearest.body.x, z: nearest.body.z } },
          });
        }
      }

      if (res.ok) break;
    }
  }
}

/**
 * Execute a deterministic baseline policy on an existing CombatEngine starting from its current tick
 * (tick 0 or any mid-battle checkpoint) until terminal or time limit.
 */
export function runPolicyOnEngine(
  engine: CombatEngine,
  policy: BaselinePolicyName,
  opts: { skillsDisabled?: boolean } = {}
): void {
  const tuning = engine.tuning;
  const scenario = engine.scenario;
  const skillsDisabled = Boolean(opts.skillsDisabled);

  if (policy === 'idle') {
    const rem = Math.max(0, scenario.timeLimitTicks - engine.getState().tick);
    if (rem > 0) engine.advance(rem);
    return;
  }

  if (policy === 'team-auto') {
    if (!engine.getState().teamAutoMode) {
      engine.issue({ kind: 'set_team_auto', enabled: true });
    }
    const rem = Math.max(0, scenario.timeLimitTicks - engine.getState().tick);
    if (rem > 0) engine.advance(rem);
    return;
  }

  if (policy === 'rush') {
    let currentCommonTargetId: string | null = null;
    while (engine.getState().result === 'running') {
      const st = engine.getState();
      const aliveEnemies = st.units.filter((u) => u.team === 'enemy' && u.alive);
      const aliveAllies = st.units.filter((u) => u.team === 'ally' && u.alive);
      if (aliveAllies.length === 0) break;

      if (aliveEnemies.length > 0) {
        const targetStillAlive =
          currentCommonTargetId !== null && aliveEnemies.some((e) => e.id === currentCommonTargetId);

        if (!targetStillAlive) {
          const obs = engine.observe({ includePaths: false });
          const obsEnemies = obs.units.filter((u) => u.team === 'enemy' && u.alive);
          const obsAllies = obs.units.filter((u) => u.team === 'ally' && u.alive);
          const kurumi = obsAllies.find((a) => a.id === 'ally_kurumi');
          const refAlly = kurumi ?? obsAllies[0];
          const nextTarget = nearestEnemyByCenter(refAlly, obsEnemies);
          if (nextTarget) {
            currentCommonTargetId = nextTarget.id;
            for (const ally of obsAllies) {
              if (ally.aiControlled) continue;
              engine.issue({ kind: 'focus', actorId: ally.id, targetId: nextTarget.id });
            }
          }
        }
      } else {
        currentCommonTargetId = null;
      }
      engine.step();
    }
    return;
  }

  // policy === 'spam'
  while (engine.getState().result === 'running') {
    if (engine.getState().tick % 5 === 0) {
      const obs = engine.observe({ includePaths: false });
      const allies = obs.units.filter((u) => u.team === 'ally' && u.alive);
      const enemies = obs.units.filter((u) => u.team === 'enemy' && u.alive);

      if (tuning.schemaVersion === 6) {
        runSpamDecisionV6(engine, obs, allies, enemies, skillsDisabled);
      } else {
        for (const ally of allies) {
          const nearest = nearestEnemyByGap(ally, enemies);
          if (!nearest) continue;

          // If no active finite movement intent and enemy differs from focus target, issue focus when foreground lane is free
          if (
            ally.movement.kind !== 'move' &&
            ally.movement.kind !== 'flank' &&
            ally.actions.foreground === null &&
            !(ally.movement.kind === 'focus' && ally.movement.targetId === nearest.id)
          ) {
            engine.issue({ kind: 'focus', actorId: ally.id, targetId: nearest.id });
          }

          if (skillsDisabled) continue;

          // Attempt skills in §26.3 order; stop after one successful activation per pilot per decision
          if (ally.role === 'attacker') {
            const rQ = engine.issue({
              kind: 'cast',
              actorId: ally.id,
              slot: 'Q',
              target: { kind: 'unit', id: nearest.id },
            });
            if (!rQ.ok) {
              const dashSkill = tuning.skills[tuning.units[ally.unit].skills.E];
              const maxDisp = dashSkill.maxDisplacement ?? dashSkill.range;
              const targetCenter: Vec2 = { x: nearest.body.x, z: nearest.body.z };
              const clamped =
                distSqBig(ally.body, targetCenter) <= BigInt(maxDisp) * BigInt(maxDisp)
                  ? targetCenter
                  : stepTowardPoint(ally.body, targetCenter, maxDisp, ally.body.radius, obs.arena, [], []);
              engine.issue({
                kind: 'cast',
                actorId: ally.id,
                slot: 'E',
                target: { kind: 'point', pos: clamped },
              });
            }
          } else if (ally.role === 'defender') {
            let activated = false;
            if (ally.actions.aura === null) {
              const rQ = engine.issue({
                kind: 'cast',
                actorId: ally.id,
                slot: 'Q',
                target: { kind: 'self' },
              });
              activated = rQ.ok;
            }
            if (!activated) {
              engine.issue({
                kind: 'cast',
                actorId: ally.id,
                slot: 'E',
                target: { kind: 'unit', id: nearest.id },
              });
            }
          } else if (ally.role === 'ranged') {
            const rQ = engine.issue({
              kind: 'cast',
              actorId: ally.id,
              slot: 'Q',
              target: { kind: 'unit', id: nearest.id },
            });
            if (!rQ.ok) {
              engine.issue({
                kind: 'cast',
                actorId: ally.id,
                slot: 'E',
                target: { kind: 'point', pos: { x: nearest.body.x, z: nearest.body.z } },
              });
            }
          } else if (ally.role === 'support') {
            // Q on lowest-HP-percentage ally missing at least 1 HP
            const injured = allies.filter((a) => a.resources.hp < a.resources.maxHp);
            let activated = false;
            if (injured.length > 0) {
              injured.sort((a, b) => {
                const lhs = BigInt(a.resources.hp) * BigInt(b.resources.maxHp);
                const rhs = BigInt(b.resources.hp) * BigInt(a.resources.maxHp);
                if (lhs < rhs) return -1;
                if (lhs > rhs) return 1;
                return 0;
              });
              const rQ = engine.issue({
                kind: 'cast',
                actorId: ally.id,
                slot: 'Q',
                target: { kind: 'unit', id: injured[0].id },
              });
              activated = rQ.ok;
            }
            if (!activated) {
              engine.issue({
                kind: 'cast',
                actorId: ally.id,
                slot: 'E',
                target: { kind: 'unit', id: nearest.id },
              });
            }
          }
        }
      }
    }

    engine.step();
  }
}

export function runBaselineIdle(
  tuning: TuningConfig,
  scenario: ScenarioConfig,
  options: SimulationOptions = {}
): BaselineRunResult {
  const engine = createCombat(tuning, scenario, options);
  runPolicyOnEngine(engine, 'idle', { skillsDisabled: Boolean(options.disableSkills) });
  return buildBaselineReport('idle', engine, Boolean(options.disableSkills));
}

export function runBaselineRush(
  tuning: TuningConfig,
  scenario: ScenarioConfig,
  options: SimulationOptions = {}
): BaselineRunResult {
  const engine = createCombat(tuning, scenario, options);
  runPolicyOnEngine(engine, 'rush', { skillsDisabled: Boolean(options.disableSkills) });
  return buildBaselineReport('rush', engine, Boolean(options.disableSkills));
}

export function runBaselineSpam(
  tuning: TuningConfig,
  scenario: ScenarioConfig,
  options: SimulationOptions = {}
): BaselineRunResult {
  const engine = createCombat(tuning, scenario, options);
  const skillsDisabled = Boolean(options.disableSkills);
  runPolicyOnEngine(engine, 'spam', { skillsDisabled });
  return buildBaselineReport('spam', engine, skillsDisabled);
}

export function runBaselineTeamAuto(
  tuning: TuningConfig,
  scenario: ScenarioConfig,
  options: SimulationOptions = {}
): BaselineRunResult {
  const engine = createCombat(tuning, scenario, { ...options, teamAutoMode: true });
  engine.advance(scenario.timeLimitTicks);
  return buildBaselineReport('team-auto', engine, Boolean(options.disableSkills));
}

export function runBaselineScript(
  tuning: TuningConfig,
  scenario: ScenarioConfig,
  scriptSource: string,
  options: SimulationOptions = {}
):
  | { ok: true; data: BaselineRunResult }
  | { ok: false; error: { line: number; code: string; message: string }; observation: ReturnType<CombatEngine['observe']> } {
  const engine = createCombat(tuning, scenario, options);
  const controller = new DslController(engine);
  const res = controller.exec(scriptSource);
  if (!res.ok) {
    return {
      ok: false,
      error: res.error ?? { line: 0, code: 'SYNTAX_ERROR', message: 'Script execution failed' },
      observation: engine.observe(),
    };
  }
  // Continue until terminal unless already ended (§26.4)
  if (engine.getState().result === 'running') {
    engine.advance(scenario.timeLimitTicks - engine.getState().tick);
  }
  return {
    ok: true,
    data: buildBaselineReport('script', engine, Boolean(options.disableSkills)),
  };
}
