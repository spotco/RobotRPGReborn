import { SKILL_META, checkLaunchGeometryFromCell } from '../src/game/combatAI';
import { CANONICAL_ALLY_ORDER } from '../src/game/combatConfig';
import { parseScriptContent, runScript } from '../src/game/combatDSL';
import { isBroken } from '../src/game/combatEffects';
import { distanceSquared } from '../src/game/combatGeometry';
import { asciiCompare } from '../src/game/combatPathfinding';
import { TacticalSimulation } from '../src/game/tacticalSim';
import {
  AllyId,
  BaselineReport,
  Order,
  RuntimeUnit,
  Scenario,
  SkillId,
  Snapshot,
  Tuning,
} from '../src/game/types';

function selectNearestEnemy(ally: RuntimeUnit, snap: Snapshot): RuntimeUnit | null {
  const enemies = snap.units.filter((u) => u.team === 'enemy' && u.alive);
  if (enemies.length === 0) return null;
  enemies.sort((a, b) => {
    const d2a = distanceSquared(ally, a);
    const d2b = distanceSquared(ally, b);
    if (d2a !== d2b) return d2a - d2b;
    if (a.hp !== b.hp) return a.hp - b.hp;
    return asciiCompare(a.id, b.id);
  });
  return enemies[0];
}

function selectLowestHpPctAlly(snap: Snapshot): RuntimeUnit | null {
  const allies = snap.units.filter((u) => u.team === 'ally' && u.alive);
  // Strictly below 80%: hp * 100 < maxHp * 80
  const injured = allies.filter((a) => a.hp * 100 < a.maxHp * 80);
  if (injured.length === 0) return null;
  injured.sort((a, b) => {
    // Compare a.hp / a.maxHp vs b.hp / b.maxHp via BigInt cross multiplication
    const lhs = BigInt(a.hp) * BigInt(b.maxHp);
    const rhs = BigInt(b.hp) * BigInt(a.maxHp);
    if (lhs !== rhs) return lhs < rhs ? -1 : 1;
    return asciiCompare(a.id, b.id);
  });
  return injured[0];
}

function selectLowestEnergyOtherAlly(selfId: string, snap: Snapshot): RuntimeUnit | null {
  const candidates = snap.units.filter(
    (u) => u.team === 'ally' && u.alive && u.id !== selfId && u.energy <= 40
  );
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    if (a.energy !== b.energy) return a.energy - b.energy;
    return asciiCompare(a.id, b.id);
  });
  return candidates[0];
}

function buildReport(
  sim: TacticalSimulation,
  policy: BaselineReport['policy'],
  disabledSkills: AllyId[]
): BaselineReport {
  const snap = sim.getSnapshot();
  const livingAllies = snap.units.filter((u) => u.team === 'ally' && u.alive);
  const livingEnemies = snap.units.filter((u) => u.team === 'enemy' && u.alive);
  const replay = sim.exportReplay();
  const verify = TacticalSimulation.verifyReplay(replay);
  const skillPct =
    snap.metrics.alliedDamage === 0
      ? 0
      : Math.floor((100 * snap.metrics.alliedSkillDamage) / snap.metrics.alliedDamage);

  return {
    policy,
    disabledSkills: [...disabledSkills],
    outcome: snap.outcome,
    elapsedTicks: snap.tick,
    survivingAllies: livingAllies.length,
    survivingEnemies: livingEnemies.length,
    remainingAlliedHp: livingAllies.reduce((acc, u) => acc + u.hp, 0),
    remainingEnemyHp: livingEnemies.reduce((acc, u) => acc + u.hp, 0),
    alliedSkillDamagePct: skillPct,
    metrics: snap.metrics,
    completed: snap.outcome !== null,
    replayVerified: verify.ok,
  };
}

export function runBaseline(
  tuning: Tuning,
  scenario: Scenario,
  policy: 'idle' | 'rush' | 'spam' | 'script',
  options?: {
    scriptContent?: string;
    scriptIsJson?: boolean;
    disabledSkills?: AllyId[];
  }
): {
  ok: boolean;
  report: BaselineReport | null;
  error: string | null;
  commandError: import('../src/game/types').CommandError | null;
  sim: TacticalSimulation;
} {
  const disabledSkills = options?.disabledSkills ?? [];
  const disabledSet = new Set<AllyId>(disabledSkills);
  const sim = new TacticalSimulation(tuning, scenario);

  if (policy === 'script') {
    if (!options?.scriptContent) {
      return { ok: false, report: null, error: 'Missing script content for script policy', commandError: null, sim };
    }
    const parsed = parseScriptContent(options.scriptContent, Boolean(options.scriptIsJson));
    if (!parsed.ok) {
      return { ok: false, report: null, error: parsed.error.message, commandError: parsed.error, sim };
    }
    const run = runScript(sim, parsed.lines, { disabledSkills });
    if (!run.ok) {
      return {
        ok: false,
        report: buildReport(sim, 'script', disabledSkills),
        error: run.error?.message ?? 'Script failed',
        commandError: run.error,
        sim,
      };
    }
    return { ok: true, report: buildReport(sim, 'script', disabledSkills), error: null, commandError: null, sim };
  }

  const maxTicks = scenario.objective.timeLimitTicks + 5;
  for (let iter = 0; iter < maxTicks; iter++) {
    const snap = sim.getSnapshot();
    if (snap.outcome !== null) break;

    if (policy === 'rush' && snap.tick % 10 === 0) {
      for (const allyId of CANONICAL_ALLY_ORDER) {
        const ally = snap.units.find((u) => u.id === allyId);
        if (!ally || !ally.alive) continue;
        const nearest = selectNearestEnemy(ally, snap);
        if (!nearest) continue;
        sim.submit({
          kind: 'replace',
          actorId: allyId,
          orders: [{ kind: 'engage', targetId: nearest.id }],
        });
      }
    } else if (policy === 'spam') {
      for (const allyId of CANONICAL_ALLY_ORDER) {
        const ally = snap.units.find((u) => u.id === allyId);
        if (!ally || !ally.alive || isBroken(ally, snap.tick)) continue;
        if (ally.cast !== null || snap.tick < ally.actionReadyAt) continue;

        const nearest = selectNearestEnemy(ally, snap);
        if (!nearest) continue;

        let chosenOrder: Order | null = null;
        // F-15: Run normal spam skill selection first; replace cast with wait(1t) if ablated
        for (const sid of ally.skills as SkillId[]) {
          const sk = tuning.skills[sid];
          if (ally.energy < sk.cost) continue;
          if (snap.tick < (ally.cooldowns[sid] ?? 0)) continue;
          const meta = SKILL_META[sid];
          if (meta.isVault) continue;

          let targetUnit: RuntimeUnit | null = null;
          let center: { x: number; z: number } | null = null;

          if (sid === 'simone_mend') {
            targetUnit = selectLowestHpPctAlly(snap);
            if (!targetUnit) continue;
          } else if (sid === 'simone_relay') {
            targetUnit = selectLowestEnergyOtherAlly(ally.id, snap);
            if (!targetUnit) continue;
          } else if (sid === 'kurumi_bulwark') {
            targetUnit = ally;
            center = { x: ally.x, z: ally.z };
          } else if (meta.targetType === 'ground') {
            center = { x: nearest.x, z: nearest.z };
          } else {
            targetUnit = nearest;
          }

          const geoErr = checkLaunchGeometryFromCell(
            ally,
            ally.id,
            sid,
            targetUnit,
            center,
            snap.units,
            scenario.arena,
            snap.obstacles,
            tuning
          );
          if (geoErr !== null) continue;

          chosenOrder = disabledSet.has(allyId)
            ? { kind: 'wait', remainingTicks: 1 }
            : {
                kind: 'cast',
                skillId: sid,
                targetId: meta.targetType === 'ground' ? null : targetUnit!.id,
                center: meta.targetType === 'ground' || meta.targetType === 'self' ? center : null,
                mode: 'now',
              };
          break;
        }

        if (!chosenOrder) {
          chosenOrder = { kind: 'engage', targetId: nearest.id };
        }
        sim.submit({ kind: 'replace', actorId: allyId, orders: [chosenOrder] });
      }
    }

    const adv = sim.advance(1);
    if (!adv.ok) break;
  }

  return { ok: true, report: buildReport(sim, policy, disabledSkills), error: null, commandError: null, sim };
}
