import { asciiCompare } from './math';
import {
  CombatCommand,
  CombatEngine,
  CombatEvent,
  CombatReplay,
  CommandTarget,
  QueuableCommand,
  ScenarioConfig,
  SimulationOptions,
  TuningConfig,
  VerificationResult,
} from './types';
import { validateContent } from './validation';

/**
 * §24.3 Canonical JSON serializer:
 * - Object keys sorted recursively in ascending ASCII order
 * - Arrays retained in order
 * - Exact integer values, explicit null, standard JSON escaping, no whitespace
 */
export function canonicalStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`Non-finite number in canonical JSON: ${value}`);
    return Object.is(value, -0) ? '0' : String(value);
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    let out = '[';
    for (let i = 0; i < value.length; i++) {
      if (i > 0) out += ',';
      out += canonicalStringify(value[i]);
    }
    return out + ']';
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort(asciiCompare);
    let out = '{';
    let first = true;
    for (const k of keys) {
      if (obj[k] === undefined) continue;
      if (!first) out += ',';
      first = false;
      out += JSON.stringify(k) + ':' + canonicalStringify(obj[k]);
    }
    return out + '}';
  }
  throw new Error(`Unsupported value type in canonical JSON: ${typeof value}`);
}

function escapePtr(k: string): string {
  return k.replace(/~/g, '~0').replace(/\//g, '~1');
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isSafeInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && !Object.is(v, -0);
}

function fail(
  tick: number,
  mismatchPath: string,
  expected: unknown,
  actual: unknown
): VerificationResult {
  return {
    ok: false,
    tick,
    mismatchPath,
    expected: expected === undefined ? null : expected,
    actual: actual === undefined ? null : actual,
  };
}

function checkExactKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  required: ReadonlyArray<string>,
  basePath: string,
  tick: number
): VerificationResult | null {
  for (const k of Object.keys(obj).sort(asciiCompare)) {
    if (!allowed.has(k)) {
      return fail(tick, `${basePath}/${escapePtr(k)}`, 'no extra property', obj[k]);
    }
  }
  for (const k of required) {
    if (!Object.hasOwn(obj, k) || obj[k] === undefined) {
      return fail(tick, `${basePath}/${escapePtr(k)}`, 'required property', null);
    }
  }
  return null;
}

function validateVec2(v: unknown, path: string, tick: number): VerificationResult | null {
  if (!isPlainObject(v)) return fail(tick, path, 'Vec2 object', typeof v);
  const kErr = checkExactKeys(v, new Set(['x', 'z']), ['x', 'z'], path, tick);
  if (kErr) return kErr;
  if (!isSafeInt(v.x)) return fail(tick, `${path}/x`, 'safe integer', v.x);
  if (!isSafeInt(v.z)) return fail(tick, `${path}/z`, 'safe integer', v.z);
  return null;
}

function validateCommandTarget(t: unknown, path: string, tick: number): VerificationResult | null {
  if (!isPlainObject(t)) return fail(tick, path, 'CommandTarget object', typeof t);
  if (t.kind === 'self') {
    return checkExactKeys(t, new Set(['kind']), ['kind'], path, tick);
  }
  if (t.kind === 'unit') {
    const kErr = checkExactKeys(t, new Set(['kind', 'id']), ['kind', 'id'], path, tick);
    if (kErr) return kErr;
    if (typeof t.id !== 'string' || t.id.length === 0) {
      return fail(tick, `${path}/id`, 'nonempty string', t.id);
    }
    return null;
  }
  if (t.kind === 'point') {
    const kErr = checkExactKeys(t, new Set(['kind', 'pos']), ['kind', 'pos'], path, tick);
    if (kErr) return kErr;
    return validateVec2(t.pos, `${path}/pos`, tick);
  }
  return fail(tick, `${path}/kind`, 'unit | point | self', t.kind);
}

export function validateCombatCommandShape(
  cmd: unknown,
  path: string,
  tick: number,
  allowNestedQueue = true
): VerificationResult | null {
  if (!isPlainObject(cmd)) return fail(tick, path, 'CombatCommand object', typeof cmd);
  if (cmd.kind === 'set_team_auto') {
    if (!allowNestedQueue) {
      return fail(tick, `${path}/kind`, 'queuable command', 'set_team_auto');
    }
    const kErr = checkExactKeys(cmd, new Set(['kind', 'enabled']), ['kind', 'enabled'], path, tick);
    if (kErr) return kErr;
    if (typeof cmd.enabled !== 'boolean') {
      return fail(tick, `${path}/enabled`, 'boolean', cmd.enabled);
    }
    return null;
  }
  if (typeof cmd.actorId !== 'string' || cmd.actorId.length === 0) {
    return fail(tick, `${path}/actorId`, 'nonempty actorId', cmd.actorId);
  }
  switch (cmd.kind) {
    case 'set_tactic': {
      if (!allowNestedQueue) {
        return fail(tick, `${path}/kind`, 'queuable command', 'set_tactic');
      }
      const kErr = checkExactKeys(
        cmd,
        new Set(['kind', 'actorId', 'tacticId']),
        ['kind', 'actorId', 'tacticId'],
        path,
        tick
      );
      if (kErr) return kErr;
      if (typeof cmd.tacticId !== 'string' || cmd.tacticId.length === 0) {
        return fail(tick, `${path}/tacticId`, 'nonempty string', cmd.tacticId);
      }
      return null;
    }
    case 'move': {
      const kErr = checkExactKeys(cmd, new Set(['kind', 'actorId', 'pos']), ['kind', 'actorId', 'pos'], path, tick);
      if (kErr) return kErr;
      return validateVec2(cmd.pos, `${path}/pos`, tick);
    }
    case 'focus':
    case 'flank': {
      const kErr = checkExactKeys(
        cmd,
        new Set(['kind', 'actorId', 'targetId']),
        ['kind', 'actorId', 'targetId'],
        path,
        tick
      );
      if (kErr) return kErr;
      if (typeof cmd.targetId !== 'string' || cmd.targetId.length === 0) {
        return fail(tick, `${path}/targetId`, 'nonempty string', cmd.targetId);
      }
      return null;
    }
    case 'kite': {
      const kErr = checkExactKeys(
        cmd,
        new Set(['kind', 'actorId', 'targetId', 'gap']),
        ['kind', 'actorId', 'targetId', 'gap'],
        path,
        tick
      );
      if (kErr) return kErr;
      if (typeof cmd.targetId !== 'string' || cmd.targetId.length === 0) {
        return fail(tick, `${path}/targetId`, 'nonempty string', cmd.targetId);
      }
      if (!isSafeInt(cmd.gap) || cmd.gap < 0) {
        return fail(tick, `${path}/gap`, 'nonnegative safe integer', cmd.gap);
      }
      return null;
    }
    case 'hold':
    case 'stop':
      return checkExactKeys(cmd, new Set(['kind', 'actorId']), ['kind', 'actorId'], path, tick);
    case 'cast': {
      const kErr = checkExactKeys(
        cmd,
        new Set(['kind', 'actorId', 'slot', 'target']),
        ['kind', 'actorId', 'slot', 'target'],
        path,
        tick
      );
      if (kErr) return kErr;
      if (cmd.slot !== 'Q' && cmd.slot !== 'E') {
        return fail(tick, `${path}/slot`, 'Q | E', cmd.slot);
      }
      return validateCommandTarget(cmd.target, `${path}/target`, tick);
    }
    case 'cancel': {
      if (!allowNestedQueue) {
        return fail(tick, `${path}/kind`, 'queuable command', 'cancel');
      }
      const kErr = checkExactKeys(
        cmd,
        new Set(['kind', 'actorId', 'lane']),
        ['kind', 'actorId', 'lane'],
        path,
        tick
      );
      if (kErr) return kErr;
      if (cmd.lane !== 'foreground' && cmd.lane !== 'aura' && cmd.lane !== 'queue') {
        return fail(tick, `${path}/lane`, 'foreground | aura | queue', cmd.lane);
      }
      return null;
    }
    case 'queue': {
      if (!allowNestedQueue) {
        return fail(tick, `${path}/kind`, 'non-nested queuable command', 'queue');
      }
      const kErr = checkExactKeys(
        cmd,
        new Set(['kind', 'actorId', 'command']),
        ['kind', 'actorId', 'command'],
        path,
        tick
      );
      if (kErr) return kErr;
      return validateCombatCommandShape(cmd.command, `${path}/command`, tick, false);
    }
    default:
      return fail(tick, `${path}/kind`, 'valid CombatCommand kind', cmd.kind);
  }
}

export function findFirstCanonicalDiff(
  expected: unknown,
  actual: unknown,
  path = ''
): { path: string; expected: unknown; actual: unknown } | null {
  if (Object.is(expected, actual)) return null;
  if (expected === null || actual === null || typeof expected !== typeof actual) {
    return { path, expected: expected === undefined ? null : expected, actual: actual === undefined ? null : actual };
  }
  if (typeof expected !== 'object') {
    return { path, expected, actual };
  }
  if (Array.isArray(expected) !== Array.isArray(actual)) {
    return { path, expected, actual };
  }
  if (Array.isArray(expected) && Array.isArray(actual)) {
    const maxLen = Math.max(expected.length, actual.length);
    for (let i = 0; i < maxLen; i++) {
      if (i >= expected.length) {
        return { path: `${path}/${i}`, expected: '[missing]', actual: actual[i] };
      }
      if (i >= actual.length) {
        return { path: `${path}/${i}`, expected: expected[i], actual: '[missing]' };
      }
      const sub = findFirstCanonicalDiff(expected[i], actual[i], `${path}/${i}`);
      if (sub) return sub;
    }
    return null;
  }

  const expObj = expected as Record<string, unknown>;
  const actObj = actual as Record<string, unknown>;
  const allKeys = Array.from(new Set([...Object.keys(expObj), ...Object.keys(actObj)])).sort(asciiCompare);
  for (const k of allKeys) {
    const childPath = `${path}/${escapePtr(k)}`;
    if (!Object.hasOwn(expObj, k)) {
      return { path: childPath, expected: '[missing]', actual: actObj[k] };
    }
    if (!Object.hasOwn(actObj, k)) {
      return { path: childPath, expected: expObj[k], actual: '[missing]' };
    }
    const sub = findFirstCanonicalDiff(expObj[k], actObj[k], childPath);
    if (sub) return sub;
  }
  return null;
}

export type EngineFactory = (
  tuning: TuningConfig,
  scenario: ScenarioConfig,
  options?: SimulationOptions
) => CombatEngine;

export interface ReplayExecutionResult {
  verification: VerificationResult;
  engine: CombatEngine | null;
  lastStepEvents: CombatEvent[];
}

/**
 * Shared strict replay validator & playback engine (§24.4, F-02, F-13, F-16, F-42).
 * Used by CLI verify, CLI session restoration, browser verifyReplay/loadReplay, and baselines.
 */
export function executeAndVerifyReplay(
  rawReplay: unknown,
  createEngine: EngineFactory
): ReplayExecutionResult {
  if (!isPlainObject(rawReplay)) {
    return {
      verification: fail(0, '', 'CombatReplay object', typeof rawReplay),
      engine: null,
      lastStepEvents: [],
    };
  }

  const topReq = [
    'schemaVersion',
    'ruleset',
    'replayVersion',
    'tuning',
    'scenario',
    'options',
    'commands',
    'endTick',
    'expectedState',
    'expectedEvents',
  ];
  // Reject legacy v3/v4 replays BEFORE simulation in schemaVersion -> ruleset -> replayVersion order
  if (rawReplay.schemaVersion !== 5 && rawReplay.schemaVersion !== 6) {
    return { verification: fail(0, '/schemaVersion', 5, rawReplay.schemaVersion), engine: null, lastStepEvents: [] };
  }
  const expectedRuleset = rawReplay.schemaVersion === 6 ? 'tactical-lab-v6' : 'tactical-v5';
  if (rawReplay.ruleset !== expectedRuleset) {
    return {
      verification: fail(0, '/ruleset', expectedRuleset, rawReplay.ruleset),
      engine: null,
      lastStepEvents: [],
    };
  }
  if (rawReplay.replayVersion !== 2) {
    return {
      verification: fail(0, '/replayVersion', 2, rawReplay.replayVersion),
      engine: null,
      lastStepEvents: [],
    };
  }

  const topErr = checkExactKeys(rawReplay, new Set(topReq), topReq, '', 0);
  if (topErr) return { verification: topErr, engine: null, lastStepEvents: [] };

  // Validate options strictly (F-13)
  if (!isPlainObject(rawReplay.options)) {
    return {
      verification: fail(0, '/options', 'SimulationOptions object', typeof rawReplay.options),
      engine: null,
      lastStepEvents: [],
    };
  }
  const optKeysErr = checkExactKeys(rawReplay.options, new Set(['disableSkills', 'teamAutoMode']), [], '/options', 0);
  if (optKeysErr) return { verification: optKeysErr, engine: null, lastStepEvents: [] };
  if (
    Object.hasOwn(rawReplay.options, 'disableSkills') &&
    typeof rawReplay.options.disableSkills !== 'boolean'
  ) {
    return {
      verification: fail(0, '/options/disableSkills', 'boolean', rawReplay.options.disableSkills),
      engine: null,
      lastStepEvents: [],
    };
  }
  if (
    Object.hasOwn(rawReplay.options, 'teamAutoMode') &&
    typeof rawReplay.options.teamAutoMode !== 'boolean'
  ) {
    return {
      verification: fail(0, '/options/teamAutoMode', 'boolean', rawReplay.options.teamAutoMode),
      engine: null,
      lastStepEvents: [],
    };
  }

  if (!isSafeInt(rawReplay.endTick) || rawReplay.endTick < 0) {
    return {
      verification: fail(0, '/endTick', 'nonnegative safe integer', rawReplay.endTick),
      engine: null,
      lastStepEvents: [],
    };
  }
  if (!Array.isArray(rawReplay.commands)) {
    return {
      verification: fail(0, '/commands', 'array', typeof rawReplay.commands),
      engine: null,
      lastStepEvents: [],
    };
  }
  if (!isPlainObject(rawReplay.expectedState)) {
    return {
      verification: fail(0, '/expectedState', 'CombatState object', typeof rawReplay.expectedState),
      engine: null,
      lastStepEvents: [],
    };
  }
  if (!Array.isArray(rawReplay.expectedEvents)) {
    return {
      verification: fail(0, '/expectedEvents', 'array', typeof rawReplay.expectedEvents),
      engine: null,
      lastStepEvents: [],
    };
  }

  const contentCheck = validateContent(rawReplay.tuning, rawReplay.scenario);
  if (!contentCheck.ok) {
    const first = contentCheck.tuningIssues[0] ?? contentCheck.scenarioIssues[0];
    const prefix = contentCheck.tuningIssues.length > 0 ? '/tuning' : '/scenario';
    return {
      verification: fail(0, `${prefix}${first?.path ?? ''}`, 'valid content', first ?? 'invalid content'),
      engine: null,
      lastStepEvents: [],
    };
  }

  const tuning = rawReplay.tuning as TuningConfig;
  const scenario = rawReplay.scenario as ScenarioConfig;
  if (tuning.schemaVersion !== rawReplay.schemaVersion || scenario.schemaVersion !== rawReplay.schemaVersion) {
    return {
      verification: fail(0, '/tuning/schemaVersion', rawReplay.schemaVersion, tuning.schemaVersion),
      engine: null,
      lastStepEvents: [],
    };
  }
  const options = rawReplay.options as SimulationOptions;
  const endTick = rawReplay.endTick;

  // F-02: Enforce endTick <= scenario.timeLimitTicks and expectedState.tick === endTick BEFORE stepping
  if (endTick > scenario.timeLimitTicks) {
    return {
      verification: fail(0, '/endTick', `<= ${scenario.timeLimitTicks}`, endTick),
      engine: null,
      lastStepEvents: [],
    };
  }
  if (rawReplay.expectedState.tick !== endTick) {
    return {
      verification: fail(0, '/expectedState/tick', endTick, rawReplay.expectedState.tick),
      engine: null,
      lastStepEvents: [],
    };
  }

  // Strictly validate every ReplayCommand shape & ordering before running (F-13)
  let prevTick = 0;
  let prevSeq = 0;
  for (let i = 0; i < rawReplay.commands.length; i++) {
    const rc = rawReplay.commands[i];
    const cPath = `/commands/${i}`;
    if (!isPlainObject(rc)) {
      return { verification: fail(prevTick, cPath, 'ReplayCommand object', typeof rc), engine: null, lastStepEvents: [] };
    }
    const rcKeys = checkExactKeys(rc, new Set(['tick', 'sequence', 'command']), ['tick', 'sequence', 'command'], cPath, prevTick);
    if (rcKeys) return { verification: rcKeys, engine: null, lastStepEvents: [] };
    if (!isSafeInt(rc.tick) || rc.tick < prevTick || rc.tick > endTick) {
      return {
        verification: fail(prevTick, `${cPath}/tick`, `integer in [${prevTick}, ${endTick}]`, rc.tick),
        engine: null,
        lastStepEvents: [],
      };
    }
    if (!isSafeInt(rc.sequence) || rc.sequence !== prevSeq + 1) {
      return {
        verification: fail(rc.tick, `${cPath}/sequence`, prevSeq + 1, rc.sequence),
        engine: null,
        lastStepEvents: [],
      };
    }
    const cmdErr = validateCombatCommandShape(rc.command, `${cPath}/command`, rc.tick, true);
    if (cmdErr) return { verification: cmdErr, engine: null, lastStepEvents: [] };
    prevTick = rc.tick;
    prevSeq = rc.sequence;
  }

  const replay = rawReplay as unknown as CombatReplay;
  const engine = createEngine(tuning, scenario, options);
  let cmdIdx = 0;
  let lastStepEvents: CombatEvent[] = [];

  for (let t = 0; t <= endTick; t++) {
    while (cmdIdx < replay.commands.length && replay.commands[cmdIdx].tick === t) {
      const rc = replay.commands[cmdIdx];
      const res = engine.issue(rc.command);
      if (!res.ok) {
        return {
          verification: fail(t, `/commands/${cmdIdx}`, 'accepted command', { code: res.code, message: res.message }),
          engine: null,
          lastStepEvents: [],
        };
      }
      if (res.sequence !== rc.sequence) {
        return {
          verification: fail(t, `/commands/${cmdIdx}/sequence`, rc.sequence, res.sequence),
          engine: null,
          lastStepEvents: [],
        };
      }
      cmdIdx++;
    }
    if (t < endTick) {
      const stepRes = engine.step();
      // F-02: Reject attempting to advance past a terminal boundary!
      if (stepRes.tick !== t + 1) {
        return {
          verification: fail(stepRes.tick, '/endTick', endTick, stepRes.tick),
          engine: null,
          lastStepEvents: [],
        };
      }
      lastStepEvents = stepRes.events;
    }
  }

  const actualState = engine.getState();
  if (actualState.tick !== endTick) {
    return {
      verification: fail(actualState.tick, '/endTick', endTick, actualState.tick),
      engine: null,
      lastStepEvents: [],
    };
  }

  const actualEvents = engine.getAllEvents();

  const stateDiff = findFirstCanonicalDiff(replay.expectedState, actualState, '/expectedState');
  if (stateDiff) {
    return {
      verification: fail(actualState.tick, stateDiff.path, stateDiff.expected, stateDiff.actual),
      engine: null,
      lastStepEvents: [],
    };
  }

  const eventsDiff = findFirstCanonicalDiff(replay.expectedEvents, actualEvents, '/expectedEvents');
  if (eventsDiff) {
    const match = /^\/expectedEvents\/([0-9]+)/.exec(eventsDiff.path);
    const evIdx = match ? Number(match[1]) : -1;
    const tick =
      evIdx >= 0 && evIdx < actualEvents.length
        ? actualEvents[evIdx].tick
        : evIdx >= 0 && evIdx < replay.expectedEvents.length
          ? replay.expectedEvents[evIdx].tick
          : actualState.tick;
    return {
      verification: fail(tick, eventsDiff.path, eventsDiff.expected, eventsDiff.actual),
      engine: null,
      lastStepEvents: [],
    };
  }

  const expCanon = canonicalStringify({ expectedState: replay.expectedState, expectedEvents: replay.expectedEvents });
  const actCanon = canonicalStringify({ expectedState: actualState, expectedEvents: actualEvents });
  if (expCanon !== actCanon) {
    return {
      verification: fail(actualState.tick, '', 'canonical byte equality', 'canonical byte mismatch'),
      engine: null,
      lastStepEvents: [],
    };
  }

  return {
    verification: {
      ok: true,
      tick: actualState.tick,
      mismatchPath: null,
      expected: null,
      actual: null,
    },
    engine,
    lastStepEvents,
  };
}

export function verifyReplayWithFactory(
  rawReplay: unknown,
  createEngine: EngineFactory
): VerificationResult {
  return executeAndVerifyReplay(rawReplay, createEngine).verification;
}

export const LEGACY_V3_REPLAY_MESSAGE = 'Legacy tactical-v3/v4 replay · requires schemaVersion 5';

export function isLegacyV3ReplayMismatch(ver: VerificationResult): boolean {
  if (ver.ok) return false;
  if (ver.mismatchPath === '/schemaVersion' && ver.expected === 5 && (ver.actual === 3 || ver.actual === 4)) return true;
  if (
    ver.mismatchPath === '/ruleset' &&
    ver.expected === 'tactical-v5' &&
    (ver.actual === 'tactical-v3' || ver.actual === 'tactical-v4')
  ) {
    return true;
  }
  if (ver.mismatchPath === '/replayVersion' && ver.expected === 2 && ver.actual === 1) return true;
  return false;
}

// Re-export helpers for strict runtime command checks
export type { CombatCommand, CommandTarget, QueuableCommand };
