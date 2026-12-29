import { classifyPosition, surfaceGap } from '../core/geometry';
import { distSqBig } from '../core/math';
import { evaluateTerrainOnlyDirectLOS } from '../core/projectiles';
import { canonicalStringify } from '../core/replay';
import {
  AdvanceResult,
  CombatEngine,
  CombatEvent,
  DslExecutionResult,
  Observation,
  PreviewResult,
} from '../core/types';
import {
  formatAnchors,
  formatAsciiMap,
  formatCompact,
  formatForecasts,
  formatFull,
  formatIntent,
  formatLoadout,
  formatObjectives,
  formatRecentEvents,
  formatTargets,
  formatTerrain,
  formatWaves,
} from './formatter';
import {
  ComparisonOp,
  containsEventAtom,
  DslContext,
  DslParseError,
  parseDslStatement,
  parsePredicate,
  PredicateAst,
} from './parser';

export interface AutopauseTrigger {
  id: number;
  predicate: string;
  ast: PredicateAst;
  isEventBased: boolean;
  previousValue: boolean;
}

export interface ControllerSnapshot {
  selectedActorId: string;
  autopause: {
    id: number;
    predicate: string;
    previousValue: boolean;
  }[];
  nextTriggerId: number;
}

function compareInts(a: number | bigint, op: ComparisonOp, b: number | bigint): boolean {
  const ba = typeof a === 'bigint' ? a : BigInt(a);
  const bb = typeof b === 'bigint' ? b : BigInt(b);
  switch (op) {
    case '=':
      return ba === bb;
    case '!=':
      return ba !== bb;
    case '<':
      return ba < bb;
    case '<=':
      return ba <= bb;
    case '>':
      return ba > bb;
    case '>=':
      return ba >= bb;
  }
}

export function evaluatePredicate(
  ast: PredicateAst,
  obs: Observation,
  lastStepEvents: ReadonlyArray<CombatEvent>,
  directGroundHeight: number,
  arcHeight: number
): boolean {
  const unit = (id: string) => obs.units.find((u) => u.id === id);

  switch (ast.kind) {
    case 'and':
      return (
        evaluatePredicate(ast.left, obs, lastStepEvents, directGroundHeight, arcHeight) &&
        evaluatePredicate(ast.right, obs, lastStepEvents, directGroundHeight, arcHeight)
      );
    case 'or':
      return (
        evaluatePredicate(ast.left, obs, lastStepEvents, directGroundHeight, arcHeight) ||
        evaluatePredicate(ast.right, obs, lastStepEvents, directGroundHeight, arcHeight)
      );
    case 'not':
      return !evaluatePredicate(ast.inner, obs, lastStepEvents, directGroundHeight, arcHeight);
    case 'tick':
      return compareInts(obs.tick, ast.op, ast.value);
    case 'result':
      return ast.op === '=' ? obs.result === ast.value : obs.result !== ast.value;
    case 'alive':
      return Boolean(unit(ast.unitId)?.alive);
    case 'dead':
      return !unit(ast.unitId)?.alive;
    case 'broken': {
      const u = unit(ast.unitId);
      return Boolean(u && u.alive && u.statuses.some((s) => s.id === 'broken'));
    }
    case 'vulnerable': {
      const u = unit(ast.unitId);
      return Boolean(u && u.alive && u.statuses.some((s) => s.id === 'vulnerable'));
    }
    case 'casting': {
      const u = unit(ast.unitId);
      const fg = u?.actions.foreground;
      if (!u || !u.alive || !fg || fg.phase !== 'cast') return false;
      return ast.skillId === null || fg.skillId === ast.skillId;
    }
    case 'channeling': {
      const u = unit(ast.unitId);
      if (!u || !u.alive) return false;
      const fg = u.actions.foreground;
      const aura = u.actions.aura;
      const fgMatch =
        fg !== null &&
        fg.phase === 'channel' &&
        (ast.skillId === null || fg.skillId === ast.skillId);
      const auraMatch =
        aura !== null &&
        aura.phase === 'channel' &&
        (ast.skillId === null || aura.skillId === ast.skillId);
      return fgMatch || auraMatch;
    }
    case 'recovering': {
      const u = unit(ast.unitId);
      return Boolean(u && u.alive && u.actions.foreground?.phase === 'recover');
    }
    case 'ready': {
      const u = unit(ast.actorId);
      return Boolean(u && u.skills[ast.slot].ready);
    }
    case 'target': {
      const u = unit(ast.unitId);
      const currentTgt = u ? (u.forcedTargetId ?? u.targetId) : null;
      return ast.op === '=' ? currentTgt === ast.otherId : currentTgt !== ast.otherId;
    }
    case 'taunted': {
      const u = unit(ast.unitId);
      return Boolean(u && u.alive && u.forcedTargetId !== null);
    }
    case 'threatened': {
      const u = unit(ast.unitId);
      return Boolean(u && u.alive && u.threatenedBy.length > 0);
    }
    case 'hp': {
      const u = unit(ast.unitId);
      return u ? compareInts(u.resources.hp, ast.op, ast.value) : false;
    }
    case 'hpPct': {
      const u = unit(ast.unitId);
      if (!u) return false;
      const lhs = BigInt(u.resources.hp) * 10000n;
      const rhs = BigInt(u.resources.maxHp) * BigInt(ast.bps);
      return compareInts(lhs, ast.op, rhs);
    }
    case 'energy': {
      const u = unit(ast.unitId);
      return u ? compareInts(u.resources.energy, ast.op, ast.value) : false;
    }
    case 'break': {
      const u = unit(ast.unitId);
      return u ? compareInts(u.resources.break, ast.op, ast.value) : false;
    }
    case 'distance': {
      const a = unit(ast.aId);
      const b = unit(ast.bId);
      if (!a || !b) return false;
      return compareInts(surfaceGap(a.body, b.body), ast.op, ast.mm);
    }
    case 'at': {
      const u = unit(ast.unitId);
      if (!u) return false;
      const tol = BigInt(ast.toleranceMm);
      return distSqBig(u.body, ast.pos) <= tol * tol;
    }
    case 'rear': {
      const a = unit(ast.attackerId);
      const d = unit(ast.defenderId);
      if (!a || !d || !a.alive || !d.alive) return false;
      return classifyPosition(d.body, d.heading, a.body) === 'rear';
    }
    case 'flank': {
      const a = unit(ast.attackerId);
      const d = unit(ast.defenderId);
      if (!a || !d || !a.alive || !d.alive) return false;
      return classifyPosition(d.body, d.heading, a.body) === 'flank';
    }
    case 'los': {
      const a = unit(ast.aId);
      const b = unit(ast.bId);
      if (!a || !b) return false;
      // §9.3 Terrain-only direct center trace at y=directGroundHeight with r=125 (3D elevated on v6)
      const traj =
        obs.schemaVersion === 6
          ? evaluateTerrainOnlyDirectLOS(
              a.body,
              b.body,
              directGroundHeight,
              125,
              obs.obstacles,
              a.elevationMm ?? 0,
              b.elevationMm ?? 0,
              obs.platforms,
              obs.ramps
            )
          : evaluateTerrainOnlyDirectLOS(a.body, b.body, directGroundHeight, 125, obs.obstacles);
      return ast.op === '=' ? traj === ast.value : traj !== ast.value;
    }
    case 'event': {
      return lastStepEvents.some(
        (ev) =>
          ev.type === ast.eventType &&
          (ast.unitId === null || ev.actorId === ast.unitId || ev.targetId === ast.unitId)
      );
    }
    case 'objective': {
      const pct = obs.objectiveState?.progressPct ?? (obs.result === 'victory' ? 100 : 0);
      return compareInts(pct, ast.op, ast.pct);
    }
    case 'wave': {
      const w = (obs.waves ?? []).find((x) => x.id === ast.waveId);
      return Boolean(w && w.status === 'spawned');
    }
    case 'status': {
      const u = unit(ast.unitId);
      return Boolean(u && u.alive && u.statuses.some((s) => s.id === ast.statusId));
    }
    case 'shield': {
      const u = unit(ast.unitId);
      return u ? compareInts(u.shieldHp ?? 0, ast.op, ast.value) : false;
    }
    case 'elevation': {
      const u = unit(ast.unitId);
      return u ? compareInts(u.elevationMm ?? 0, ast.op, ast.value) : false;
    }
  }
}

export class DslController {
  selectedActorId: string;
  private triggers: AutopauseTrigger[] = [];
  private nextTriggerId = 1;
  private lastStepEvents: CombatEvent[] = [];

  constructor(readonly engine: CombatEngine, initialLastStepEvents: ReadonlyArray<CombatEvent> = []) {
    this.selectedActorId = engine.scenario.allies[0]?.id ?? 'ally_ren';
    this.lastStepEvents = [...initialLastStepEvents];
  }

  private context(): DslContext {
    return {
      tuning: this.engine.tuning,
      scenario: this.engine.scenario,
      selectedActorId: this.selectedActorId,
      getUnitPosition: (id: string) => {
        const u = this.engine.getState().units.find((x) => x.id === id);
        return u && u.alive ? { x: u.body.x, z: u.body.z } : null;
      },
    };
  }

  exportState(): ControllerSnapshot {
    return {
      selectedActorId: this.selectedActorId,
      autopause: this.triggers.map((t) => ({
        id: t.id,
        predicate: t.predicate,
        previousValue: t.previousValue,
      })),
      nextTriggerId: this.nextTriggerId,
    };
  }

  importState(snap: ControllerSnapshot, lastStepEvents: ReadonlyArray<CombatEvent> = []): void {
    this.selectedActorId = snap.selectedActorId;
    this.nextTriggerId = snap.nextTriggerId;
    this.triggers = snap.autopause.map((t) => {
      const ast = parsePredicate(t.predicate, this.context());
      return {
        id: t.id,
        predicate: t.predicate,
        ast,
        isEventBased: containsEventAtom(ast),
        previousValue: t.previousValue,
      };
    });
    this.lastStepEvents = [...lastStepEvents];
  }

  reset(): void {
    this.engine.reset();
    this.selectedActorId = this.engine.scenario.allies[0]?.id ?? 'ally_ren';
    this.triggers = [];
    this.nextTriggerId = 1;
    this.lastStepEvents = [];
  }

  advanceWithAutopause(ticks: number, until: PredicateAst | null = null): AdvanceResult {
    const startTick = this.engine.getState().tick;
    const collected: CombatEvent[] = [];
    const { directGroundHeight, arcHeight } = this.engine.tuning.constants;

    if (this.engine.getState().result !== 'running') {
      return {
        startTick,
        endTick: startTick,
        advancedTicks: 0,
        reason: 'terminal',
        triggerIds: [],
        events: [],
      };
    }

    // Check explicit until predicate immediately before the first step (§21.3)
    if (until) {
      const obs0 = this.engine.observe({ includePaths: false });
      if (evaluatePredicate(until, obs0, this.lastStepEvents, directGroundHeight, arcHeight)) {
        return {
          startTick,
          endTick: startTick,
          advancedTicks: 0,
          reason: 'condition',
          triggerIds: [],
          events: [],
        };
      }
    }

    const needsObservePerTick = this.triggers.length > 0 || until !== null;
    let advanced = 0;
    for (let i = 0; i < ticks; i++) {
      const stepRes = this.engine.step();
      advanced++;
      this.lastStepEvents = stepRes.events;
      for (const e of stepRes.events) collected.push(e);

      if (!needsObservePerTick) {
        if (stepRes.result !== 'running') {
          return {
            startTick,
            endTick: stepRes.tick,
            advancedTicks: advanced,
            reason: 'terminal',
            triggerIds: [],
            events: collected,
          };
        }
        continue;
      }

      const obs = this.engine.observe({ includePaths: false });

      // Update autopause trigger states & detect fired triggers
      const firedTriggerIds: number[] = [];
      for (const trig of this.triggers) {
        const curr = evaluatePredicate(trig.ast, obs, stepRes.events, directGroundHeight, arcHeight);
        if (trig.isEventBased) {
          if (curr) firedTriggerIds.push(trig.id);
          trig.previousValue = curr;
        } else {
          if (!trig.previousValue && curr) {
            firedTriggerIds.push(trig.id);
          }
          trig.previousValue = curr;
        }
      }

      // Stopping priorities (§21.3): 1) terminal, 2) explicit until, 3) autopause, 4) budget
      if (stepRes.result !== 'running') {
        return {
          startTick,
          endTick: stepRes.tick,
          advancedTicks: advanced,
          reason: 'terminal',
          triggerIds: firedTriggerIds,
          events: collected,
        };
      }

      if (until && evaluatePredicate(until, obs, stepRes.events, directGroundHeight, arcHeight)) {
        return {
          startTick,
          endTick: stepRes.tick,
          advancedTicks: advanced,
          reason: 'condition',
          triggerIds: firedTriggerIds,
          events: collected,
        };
      }

      if (firedTriggerIds.length > 0) {
        return {
          startTick,
          endTick: stepRes.tick,
          advancedTicks: advanced,
          reason: 'autopause',
          triggerIds: firedTriggerIds,
          events: collected,
        };
      }
    }

    return {
      startTick,
      endTick: this.engine.getState().tick,
      advancedTicks: advanced,
      reason: 'budget',
      triggerIds: [],
      events: collected,
    };
  }

  previewSource(source: string): PreviewResult {
    const trimmed = source.trim();
    const withPrefix = trimmed.toLowerCase().startsWith('preview ') ? trimmed : `preview ${trimmed}`;
    const stmt = parseDslStatement(withPrefix, this.context(), 1);
    if (!stmt || stmt.kind !== 'preview') {
      throw new DslParseError('SYNTAX_ERROR', 'Expected previewable command', 1);
    }
    return this.engine.preview(stmt.command);
  }

  exec(source: string, opts: { continueOnError?: boolean } = {}): DslExecutionResult & { mutated: boolean } {
    const lines = source.split(/\r?\n/);
    const outputs: string[] = [];
    const results: unknown[] = [];
    let firstError: DslExecutionResult['error'] = null;
    let mutated = false;
    const { directGroundHeight, arcHeight } = this.engine.tuning.constants;

    for (let i = 0; i < lines.length; i++) {
      const lineNum = i + 1;
      const rawLine = lines[i];

      let stmt;
      try {
        stmt = parseDslStatement(rawLine, this.context(), lineNum);
      } catch (err) {
        const code = err instanceof DslParseError ? err.code : 'SYNTAX_ERROR';
        const message = err instanceof Error ? err.message : String(err);
        if (!firstError) firstError = { line: lineNum, code, message };
        if (!opts.continueOnError) {
          return {
            ok: false,
            tick: this.engine.getState().tick,
            output: outputs.join('\n'),
            results,
            error: firstError,
            mutated,
          };
        }
        continue;
      }

      if (!stmt) continue;

      switch (stmt.kind) {
        case 'select': {
          this.selectedActorId = stmt.actorId;
          mutated = true;
          results.push({ kind: 'select', actorId: stmt.actorId });
          break;
        }
        case 'command': {
          const res = this.engine.issue(stmt.command);
          results.push(res);
          if (res.ok) {
            mutated = true;
          } else {
            const errObj = {
              line: lineNum,
              code: res.code ?? 'SYNTAX_ERROR',
              message: res.message,
            };
            if (!firstError) firstError = errObj;
            if (!opts.continueOnError) {
              return {
                ok: false,
                tick: this.engine.getState().tick,
                output: outputs.join('\n'),
                results,
                error: firstError,
                mutated,
              };
            }
          }
          break;
        }
        case 'advance': {
          const res = this.advanceWithAutopause(stmt.ticks, stmt.until);
          if (res.advancedTicks > 0) mutated = true;
          results.push(res);
          break;
        }
        case 'observe': {
          const obs = this.engine.observe();
          results.push(obs);
          if (stmt.mode === 'json') {
            outputs.push(canonicalStringify(obs));
          } else if (stmt.mode === 'full') {
            outputs.push(formatFull(obs));
          } else {
            outputs.push(formatCompact(obs));
          }
          break;
        }
        case 'preview': {
          const prev = this.engine.preview(stmt.command);
          results.push(prev);
          if (prev.arrivalTicks !== null) {
            // F-40: Identify movement timings as estimates subject to dynamic bodies
            outputs.push(
              `${canonicalStringify(prev)}\n# Note: movement arrivalTicks (${prev.arrivalTicks}) is a static-snapshot estimate; dynamic bodies may alter the path.`
            );
          } else {
            outputs.push(canonicalStringify(prev));
          }
          break;
        }
        case 'assert': {
          const obs = this.engine.observe();
          const pass = evaluatePredicate(stmt.predicate, obs, this.lastStepEvents, directGroundHeight, arcHeight);
          results.push({ kind: 'assert', ok: pass, predicate: stmt.raw });
          if (!pass) {
            const errObj = {
              line: lineNum,
              code: 'ASSERTION_FAILED',
              message: `Assertion failed: ${stmt.raw}`,
            };
            if (!firstError) firstError = errObj;
            if (!opts.continueOnError) {
              return {
                ok: false,
                tick: this.engine.getState().tick,
                output: outputs.join('\n'),
                results,
                error: firstError,
                mutated,
              };
            }
          }
          break;
        }
        case 'autopause_add': {
          const obs = this.engine.observe();
          const isEventBased = containsEventAtom(stmt.predicate);
          const initVal = isEventBased
            ? false
            : evaluatePredicate(stmt.predicate, obs, this.lastStepEvents, directGroundHeight, arcHeight);
          const id = this.nextTriggerId++;
          this.triggers.push({
            id,
            predicate: stmt.raw,
            ast: stmt.predicate,
            isEventBased,
            previousValue: initVal,
          });
          mutated = true;
          results.push({ kind: 'autopause_add', id, predicate: stmt.raw });
          outputs.push(`autopause #${id}: ${stmt.raw}`);
          break;
        }
        case 'autopause_remove': {
          const idx = this.triggers.findIndex((t) => t.id === stmt.id);
          if (idx >= 0) {
            this.triggers.splice(idx, 1);
            mutated = true;
          }
          results.push({ kind: 'autopause_remove', id: stmt.id, removed: idx >= 0 });
          break;
        }
        case 'autopause_clear': {
          if (this.triggers.length > 0) mutated = true;
          this.triggers = [];
          results.push({ kind: 'autopause_clear' });
          break;
        }
        case 'autopause_list': {
          const list = this.triggers.map((t) => ({ id: t.id, predicate: t.predicate }));
          results.push(list);
          outputs.push(
            list.length === 0
              ? 'AUTOPAUSE: (none)'
              : 'AUTOPAUSE:\n' + list.map((t) => `  #${t.id}: ${t.predicate}`).join('\n')
          );
          break;
        }
        case 'map': {
          const obs = this.engine.observe();
          const m = formatAsciiMap(obs, stmt.resolutionMm);
          if (!m.ok) {
            const errObj = { line: lineNum, code: 'SYNTAX_ERROR', message: m.message };
            if (!firstError) firstError = errObj;
            if (!opts.continueOnError) {
              return {
                ok: false,
                tick: this.engine.getState().tick,
                output: outputs.join('\n'),
                results,
                error: firstError,
                mutated,
              };
            }
          } else {
            results.push({ kind: 'map', resolutionMm: stmt.resolutionMm });
            outputs.push(m.text);
          }
          break;
        }
        case 'anchors': {
          const obs = this.engine.observe();
          results.push(obs.anchors);
          outputs.push(formatAnchors(obs));
          break;
        }
        case 'targets': {
          const obs = this.engine.observe();
          results.push(obs.targeting);
          outputs.push(formatTargets(obs));
          break;
        }
        case 'events': {
          const obs = this.engine.observe();
          const evs = stmt.count ? obs.events.slice(-stmt.count) : obs.events;
          results.push(evs);
          outputs.push(formatRecentEvents(obs, stmt.count));
          break;
        }
        case 'objectives': {
          const obs = this.engine.observe();
          results.push(obs.objectiveState ?? { kind: 'eliminateAll', result: obs.result });
          outputs.push(formatObjectives(obs, this.engine.scenario.objective));
          break;
        }
        case 'terrain': {
          const obs = this.engine.observe();
          results.push({
            obstacles: obs.obstacles,
            platforms: obs.platforms ?? [],
            ramps: obs.ramps ?? [],
            terrainZones: obs.terrainZones ?? [],
            dynamicHazards: obs.dynamicHazards ?? [],
          });
          outputs.push(formatTerrain(obs));
          break;
        }
        case 'waves': {
          const obs = this.engine.observe();
          results.push(obs.waves ?? []);
          outputs.push(formatWaves(obs));
          break;
        }
        case 'intent': {
          const obs = this.engine.observe();
          results.push(
            obs.units
              .filter((u) => u.team === 'enemy' && u.alive)
              .map((u) => ({
                id: u.id,
                targetId: u.targetId,
                forcedTargetId: u.forcedTargetId,
                foreground: u.actions.foreground,
                readyQ: u.skills.Q.ready,
                readyE: u.skills.E.ready,
              }))
          );
          outputs.push(formatIntent(obs, this.engine.tuning));
          break;
        }
        case 'loadout': {
          const obs = this.engine.observe();
          const matchedUnit = stmt.unitId
            ? obs.units.find((u) => u.id === stmt.unitId) ??
              (this.engine.scenario.waves ?? [])
                .flatMap((w) => w.spawns)
                .find((s) => s.id === stmt.unitId) ??
              null
            : obs.units;
          results.push(matchedUnit);
          outputs.push(formatLoadout(obs, this.engine.tuning, stmt.unitId, this.engine.scenario));
          break;
        }
        case 'forecasts': {
          const obs = this.engine.observe();
          results.push(obs.deliveries);
          outputs.push(formatForecasts(obs));
          break;
        }
        case 'reset': {
          this.reset();
          mutated = true;
          results.push({ kind: 'reset' });
          break;
        }
      }
    }

    return {
      ok: firstError === null,
      tick: this.engine.getState().tick,
      output: outputs.join('\n'),
      results,
      error: firstError,
      mutated,
    };
  }
}
