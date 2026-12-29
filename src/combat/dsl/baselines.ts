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

export function runBaselineIdle(
  tuning: TuningConfig,
  scenario: ScenarioConfig,
  options: SimulationOptions = {}
): BaselineRunResult {
  const engine = createCombat(tuning, scenario, options);
  engine.advance(scenario.timeLimitTicks);
  return buildBaselineReport('idle', engine, Boolean(options.disableSkills));
}

export function runBaselineRush(
  tuning: TuningConfig,
  scenario: ScenarioConfig,
  options: SimulationOptions = {}
): BaselineRunResult {
  const engine = createCombat(tuning, scenario, options);
  let currentCommonTargetId: string | null = null;

  while (engine.getState().result === 'running') {
    const st = engine.getState();
    const aliveEnemies = st.units.filter((u) => u.team === 'enemy' && u.alive);
    const aliveAllies = st.units.filter((u) => u.team === 'ally' && u.alive);
    if (aliveEnemies.length === 0 || aliveAllies.length === 0) break;

    const targetStillAlive =
      currentCommonTargetId !== null && aliveEnemies.some((e) => e.id === currentCommonTargetId);

    if (!targetStillAlive) {
      const obs = engine.observe();
      const obsEnemies = obs.units.filter((u) => u.team === 'enemy' && u.alive);
      const obsAllies = obs.units.filter((u) => u.team === 'ally' && u.alive);
      const kurumi = obsAllies.find((a) => a.id === 'ally_kurumi');
      const refAlly = kurumi ?? obsAllies[0];
      const nextTarget = nearestEnemyByCenter(refAlly, obsEnemies);
      if (nextTarget) {
        currentCommonTargetId = nextTarget.id;
        for (const ally of obsAllies) {
          engine.issue({ kind: 'focus', actorId: ally.id, targetId: nextTarget.id });
        }
      }
    }
    engine.step();
  }

  return buildBaselineReport('rush', engine, Boolean(options.disableSkills));
}

export function runBaselineSpam(
  tuning: TuningConfig,
  scenario: ScenarioConfig,
  options: SimulationOptions = {}
): BaselineRunResult {
  const engine = createCombat(tuning, scenario, options);
  const skillsDisabled = Boolean(options.disableSkills);

  while (engine.getState().result === 'running') {
    if (engine.getState().tick % 5 === 0) {
      const obs = engine.observe();
      const allies = obs.units.filter((u) => u.team === 'ally' && u.alive);
      const enemies = obs.units.filter((u) => u.team === 'enemy' && u.alive);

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
        } else if (tuning.schemaVersion === 6) {
          // Generic v6 skill spam for custom non-canonical ally roles
          const uCfg = tuning.units[ally.unit];
          for (const slot of ['Q', 'E'] as const) {
            const sk = tuning.skills[uCfg.skills[slot]];
            if (!sk) continue;
            let res;
            if (sk.target === 'self') {
              res = engine.issue({ kind: 'cast', actorId: ally.id, slot, target: { kind: 'self' } });
            } else if (sk.target === 'ally') {
              res = engine.issue({ kind: 'cast', actorId: ally.id, slot, target: { kind: 'unit', id: ally.id } });
            } else if (sk.target === 'point' || sk.target === 'direction') {
              const isSupport =
                sk.kind === 'shield' || sk.kind === 'buff' || sk.kind === 'cleanse' || sk.kind === 'areaHeal';
              const pos = isSupport ? { x: ally.body.x, z: ally.body.z } : { x: nearest.body.x, z: nearest.body.z };
              res = engine.issue({ kind: 'cast', actorId: ally.id, slot, target: { kind: 'point', pos } });
            } else {
              res = engine.issue({ kind: 'cast', actorId: ally.id, slot, target: { kind: 'unit', id: nearest.id } });
            }
            if (res.ok) break;
          }
        }
      }
    }

    engine.step();
  }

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
