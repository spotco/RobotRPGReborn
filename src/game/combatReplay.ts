import { asciiCompare } from './combatPathfinding';
import { Replay, Snapshot, VerificationResult } from './types';

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`Non-finite number in canonical serialization: ${String(value)}`);
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    const keys = Object.keys(obj).sort(asciiCompare);
    for (const k of keys) {
      const v = obj[k];
      if (v === undefined) {
        throw new Error(`Undefined value at key '${k}' in canonical serialization`);
      }
      sorted[k] = canonicalizeValue(v);
    }
    return sorted;
  }
  throw new Error(`Unsupported type in canonical serialization: ${typeof value}`);
}

export function canonicalStringify(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

export function canonicalEquals(a: unknown, b: unknown): boolean {
  return canonicalStringify(a) === canonicalStringify(b);
}

export function findFirstMismatch(
  expected: unknown,
  actual: unknown,
  path = ''
): { path: string; expected: unknown; actual: unknown } | null {
  if (expected === actual) {
    if (typeof expected === 'number' && typeof actual === 'number') {
      if (Object.is(expected, actual)) return null;
      if (Object.is(expected, -0) && Object.is(actual, 0)) return null;
      if (Object.is(expected, 0) && Object.is(actual, -0)) return null;
    } else {
      return null;
    }
  }
  if (
    expected === null ||
    actual === null ||
    typeof expected !== 'object' ||
    typeof actual !== 'object'
  ) {
    return { path: path || '$', expected, actual };
  }
  if (Array.isArray(expected) !== Array.isArray(actual)) {
    return { path: path || '$', expected, actual };
  }
  if (Array.isArray(expected) && Array.isArray(actual)) {
    const len = Math.max(expected.length, actual.length);
    for (let i = 0; i < len; i++) {
      if (i >= expected.length) return { path: `${path}[${i}]`, expected: undefined, actual: actual[i] };
      if (i >= actual.length) return { path: `${path}[${i}]`, expected: expected[i], actual: undefined };
      const diff = findFirstMismatch(expected[i], actual[i], `${path}[${i}]`);
      if (diff) return diff;
    }
    return null;
  }
  const eObj = expected as Record<string, unknown>;
  const aObj = actual as Record<string, unknown>;
  const keys = Array.from(new Set([...Object.keys(eObj), ...Object.keys(aObj)])).sort(asciiCompare);
  for (const k of keys) {
    const childPath = path ? `${path}.${k}` : k;
    if (!(k in eObj)) return { path: childPath, expected: undefined, actual: aObj[k] };
    if (!(k in aObj)) return { path: childPath, expected: eObj[k], actual: undefined };
    const diff = findFirstMismatch(eObj[k], aObj[k], childPath);
    if (diff) return diff;
  }
  return null;
}

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isValidCell(v: unknown): boolean {
  return isPlainObj(v) && Number.isSafeInteger(v.x) && Number.isSafeInteger(v.z);
}

const VALID_FACINGS = new Set(['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']);
const VALID_CAST_MODES = new Set(['now', 'hold', 'seek', 'rear', 'rear_left', 'rear_right']);
const VALID_FLANK_SIDES = new Set(['either', 'left', 'right']);
const VALID_AUTO_MODES = new Set(['free', 'off', 'focus']);

function validateReplayOrder(o: unknown): boolean {
  if (!isPlainObj(o) || typeof o.kind !== 'string') return false;
  switch (o.kind) {
    case 'move':
      return isValidCell(o.destination);
    case 'zone':
      return typeof o.zoneId === 'string';
    case 'engage':
      return typeof o.targetId === 'string';
    case 'flank':
      return typeof o.targetId === 'string' && typeof o.side === 'string' && VALID_FLANK_SIDES.has(o.side);
    case 'wait':
      return Number.isSafeInteger(o.remainingTicks);
    case 'face':
      return typeof o.facing === 'string' && VALID_FACINGS.has(o.facing);
    case 'cast':
      return (
        typeof o.skillId === 'string' &&
        (o.targetId === null || typeof o.targetId === 'string') &&
        (o.center === null || isValidCell(o.center)) &&
        typeof o.mode === 'string' &&
        VALID_CAST_MODES.has(o.mode)
      );
    default:
      return false;
  }
}

function validateReplayControl(cmd: unknown): boolean {
  if (!isPlainObj(cmd) || typeof cmd.kind !== 'string' || typeof cmd.actorId !== 'string') return false;
  if (cmd.kind === 'stop' || cmd.kind === 'cancel') return true;
  if (cmd.kind === 'auto') {
    return (
      typeof cmd.mode === 'string' &&
      VALID_AUTO_MODES.has(cmd.mode) &&
      (cmd.targetId === null || typeof cmd.targetId === 'string')
    );
  }
  if (cmd.kind === 'replace' || cmd.kind === 'append') {
    return Array.isArray(cmd.orders) && cmd.orders.length > 0 && cmd.orders.every(validateReplayOrder);
  }
  return false;
}

export function normalizeCheckpointSnapshot(snap: Snapshot): Snapshot {
  const copy = structuredClone(snap);
  if (copy.phase === 'live') {
    copy.phase = 'paused';
  }
  return copy;
}

export function verifyReplayWithFactory(
  replay: unknown,
  createSim: (tuning: Replay['tuning'], scenario: Replay['scenario']) => {
    getSnapshot(): Snapshot;
    submit(cmd: Extract<Replay['operations'][number], { kind: 'control' }>['command']): { ok: boolean; error: unknown };
    advance(ticks: number): { ok: boolean; events: unknown[]; executedTicks: number; error: unknown };
  },
  validateConfigs: (tuning: unknown, scenario: unknown) => {
    ok: boolean;
    tuning: Replay['tuning'] | null;
    scenario: Replay['scenario'] | null;
    message: string;
  }
): VerificationResult {
  if (typeof replay !== 'object' || replay === null || Array.isArray(replay)) {
    return {
      ok: false,
      operationsVerified: 0,
      ticksVerified: 0,
      firstMismatch: { operation: -1, tick: 0, path: '$', expected: 'object', actual: typeof replay },
    };
  }
  const r = replay as Record<string, unknown>;
  if (r.format !== 'robot-rpg-replay' || r.version !== 2 || r.ruleset !== 'tactical-v2') {
    return {
      ok: false,
      operationsVerified: 0,
      ticksVerified: 0,
      firstMismatch: {
        operation: -1,
        tick: 0,
        path: 'format/version/ruleset',
        expected: 'robot-rpg-replay/2/tactical-v2',
        actual: `${String(r.format)}/${String(r.version)}/${String(r.ruleset)}`,
      },
    };
  }
  if (!Array.isArray(r.operations)) {
    return {
      ok: false,
      operationsVerified: 0,
      ticksVerified: 0,
      firstMismatch: { operation: -1, tick: 0, path: 'operations', expected: 'array', actual: typeof r.operations },
    };
  }
  const cfg = validateConfigs(r.tuning, r.scenario);
  if (!cfg.ok || !cfg.tuning || !cfg.scenario) {
    return {
      ok: false,
      operationsVerified: 0,
      ticksVerified: 0,
      firstMismatch: { operation: -1, tick: 0, path: 'config', expected: 'valid', actual: cfg.message },
    };
  }

  const sim = createSim(cfg.tuning, cfg.scenario);
  let opsVerified = 0;
  let ticksVerified = 0;

  if (!isPlainObj(r.finalSnapshot)) {
    return {
      ok: false,
      operationsVerified: 0,
      ticksVerified: 0,
      firstMismatch: { operation: -1, tick: 0, path: 'finalSnapshot', expected: 'object', actual: typeof r.finalSnapshot },
    };
  }

  for (let i = 0; i < r.operations.length; i++) {
    const rawOp = r.operations[i];
    if (!isPlainObj(rawOp) || !Number.isSafeInteger(rawOp.tick)) {
      return {
        ok: false,
        operationsVerified: opsVerified,
        ticksVerified,
        firstMismatch: { operation: i, tick: 0, path: 'operation', expected: 'object with integer tick', actual: rawOp },
      };
    }
    const op = rawOp as unknown as Replay['operations'][number];
    const snap = sim.getSnapshot();
    if (snap.tick !== op.tick) {
      return {
        ok: false,
        operationsVerified: opsVerified,
        ticksVerified,
        firstMismatch: {
          operation: i,
          tick: snap.tick,
          path: 'tick',
          expected: op.tick,
          actual: snap.tick,
        },
      };
    }

    if (op.kind === 'control') {
      if (!validateReplayControl(rawOp.command)) {
        return {
          ok: false,
          operationsVerified: opsVerified,
          ticksVerified,
          firstMismatch: { operation: i, tick: snap.tick, path: 'control.command', expected: 'valid ControlCommand', actual: rawOp.command },
        };
      }
      const res = sim.submit(op.command);
      if (!res.ok) {
        return {
          ok: false,
          operationsVerified: opsVerified,
          ticksVerified,
          firstMismatch: {
            operation: i,
            tick: snap.tick,
            path: 'control.ok',
            expected: true,
            actual: res.error,
          },
        };
      }
      opsVerified++;
    } else if (op.kind === 'advance') {
      if (!Number.isSafeInteger(rawOp.ticks) || (rawOp.ticks as number) < 1 || !Array.isArray(rawOp.expectedEvents) || !isPlainObj(rawOp.expectedSnapshot)) {
        return {
          ok: false,
          operationsVerified: opsVerified,
          ticksVerified,
          firstMismatch: { operation: i, tick: snap.tick, path: 'advance', expected: 'valid advance op', actual: rawOp },
        };
      }
      const adv = sim.advance(op.ticks);
      if (!adv.ok || adv.executedTicks !== op.ticks) {
        return {
          ok: false,
          operationsVerified: opsVerified,
          ticksVerified,
          firstMismatch: {
            operation: i,
            tick: snap.tick,
            path: 'advance.executedTicks',
            expected: op.ticks,
            actual: adv.executedTicks,
          },
        };
      }
      const evDiff = findFirstMismatch(op.expectedEvents, adv.events, 'expectedEvents');
      if (evDiff) {
        return {
          ok: false,
          operationsVerified: opsVerified,
          ticksVerified,
          firstMismatch: { operation: i, tick: snap.tick, ...evDiff },
        };
      }
      const afterSnap = normalizeCheckpointSnapshot(sim.getSnapshot());
      const expSnap = normalizeCheckpointSnapshot(op.expectedSnapshot);
      const snapDiff = findFirstMismatch(expSnap, afterSnap, 'expectedSnapshot');
      if (snapDiff) {
        return {
          ok: false,
          operationsVerified: opsVerified,
          ticksVerified,
          firstMismatch: { operation: i, tick: afterSnap.tick, ...snapDiff },
        };
      }
      ticksVerified += adv.executedTicks;
      opsVerified++;
    } else {
      return {
        ok: false,
        operationsVerified: opsVerified,
        ticksVerified,
        firstMismatch: {
          operation: i,
          tick: snap.tick,
          path: 'kind',
          expected: 'control | advance',
          actual: (op as { kind?: unknown }).kind,
        },
      };
    }
  }

  const finalActual = normalizeCheckpointSnapshot(sim.getSnapshot());
  const finalExpected = normalizeCheckpointSnapshot(r.finalSnapshot as unknown as Snapshot);
  const finalDiff = findFirstMismatch(finalExpected, finalActual, 'finalSnapshot');
  if (finalDiff) {
    return {
      ok: false,
      operationsVerified: opsVerified,
      ticksVerified,
      firstMismatch: { operation: r.operations.length, tick: finalActual.tick, ...finalDiff },
    };
  }

  return {
    ok: true,
    operationsVerified: opsVerified,
    ticksVerified,
    firstMismatch: null,
  };
}
