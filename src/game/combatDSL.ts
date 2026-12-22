import { isSkillId, isValidFacing } from './combatConfig';
import { isBroken } from './combatEffects';
import { formatAsciiMap, formatCompact, formatFull } from './combatObservation';
import { expandMacro, previewCast, previewFlank, previewMove } from './combatOrders';
import { TacticalSimulation } from './tacticalSim';
import {
  AllyId,
  CastMode,
  Cell,
  CommandError,
  FlankSide,
  Observation,
  Order,
  OutputFormat,
  Preview,
  Replay,
  ScriptFile,
  SkillId,
  StopCondition,
} from './types';

const ALLY_ALIAS: Record<string, AllyId> = {
  ren: 'ally_ren',
  kurumi: 'ally_kurumi',
  manami: 'ally_manami',
  simone: 'ally_simone',
  ally_ren: 'ally_ren',
  ally_kurumi: 'ally_kurumi',
  ally_manami: 'ally_manami',
  ally_simone: 'ally_simone',
};

const STOP_CONDITIONS = new Set<StopCondition>([
  'telegraph',
  'enemy_cast',
  'ally_cast',
  'break',
  'ally_broken',
  'enemy_broken',
  'death',
  'ally_death',
  'enemy_death',
  'interrupt',
  'skill_ready',
  'order_done',
  'impact',
]);

const CAST_MODES = new Set<CastMode>(['now', 'hold', 'seek', 'rear', 'rear_left', 'rear_right']);
const FLANK_SIDES = new Set<FlankSide>(['either', 'left', 'right']);

function dslErr(
  code: CommandError['code'],
  message: string,
  line: number | null = null,
  commandIndex: number | null = null
): CommandError {
  return { code, message, commandIndex, line, path: null };
}

const hasOwn = (obj: object, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key);

export function tokenizeDslLineRich(
  raw: string
): { ok: true; tokens: Array<{ value: string; quoted: boolean }> } | { ok: false; message: string } {
  const tokens: Array<{ value: string; quoted: boolean }> = [];
  let i = 0;
  const n = raw.length;
  while (i < n) {
    while (i < n && (raw[i] === ' ' || raw[i] === '\t' || raw[i] === '\r')) i++;
    if (i >= n || raw[i] === '#') break;
    if (raw[i] === '"') {
      let j = i + 1;
      let escaped = false;
      while (j < n) {
        const ch = raw[j];
        if (escaped) {
          escaped = false;
          j++;
          continue;
        }
        if (ch === '\\') {
          escaped = true;
          j++;
          continue;
        }
        if (ch === '"') break;
        j++;
      }
      if (j >= n || raw[j] !== '"') {
        return { ok: false, message: 'Unterminated double-quoted string' };
      }
      try {
        tokens.push({ value: JSON.parse(raw.slice(i, j + 1)) as string, quoted: true });
      } catch {
        return { ok: false, message: 'Invalid JSON string escape' };
      }
      i = j + 1;
    } else {
      let j = i;
      while (j < n && raw[j] !== ' ' && raw[j] !== '\t' && raw[j] !== '\r' && raw[j] !== '#') {
        j++;
      }
      tokens.push({ value: raw.slice(i, j), quoted: false });
      i = j;
    }
  }
  return { ok: true, tokens };
}

export function tokenizeDslLine(raw: string): { ok: true; tokens: string[] } | { ok: false; message: string } {
  const res = tokenizeDslLineRich(raw);
  if (!res.ok) return res;
  return { ok: true, tokens: res.tokens.map((t) => t.value) };
}

export function parseDurationTicks(token: string): number | null {
  if (/^[1-9][0-9]*t$/.test(token)) {
    const val = Number(token.slice(0, -1));
    if (Number.isSafeInteger(val) && val >= 1 && val <= 36000) return val;
    return null;
  }
  const m = token.match(/^([0-9]+)(?:\.([0-9]))?s$/);
  if (m) {
    const whole = Number(m[1]);
    const tenths = m[2] ? Number(m[2]) : 0;
    const total = whole * 10 + tenths;
    if (Number.isSafeInteger(total) && total >= 1 && total <= 36000) return total;
    return null;
  }
  return null;
}

function parseIntToken(tok: string): number | null {
  if (!/^-?[0-9]+$/.test(tok)) return null;
  const n = Number(tok);
  return Number.isSafeInteger(n) ? n : null;
}

function resolveActor(tok: string): AllyId | null {
  return hasOwn(ALLY_ALIAS, tok) ? ALLY_ALIAS[tok] : null;
}

function resolveUnitId(tok: string): string {
  return hasOwn(ALLY_ALIAS, tok) ? ALLY_ALIAS[tok] : tok;
}

function resolveSkill(actorId: AllyId, tok: string, sim: TacticalSimulation): SkillId | null {
  const unit = sim.getSnapshot().units.find((u) => u.id === actorId);
  if (!unit) return null;
  if (tok === 'Q') return unit.skills[0] ?? null;
  if (tok === 'E') return unit.skills[1] ?? null;
  if (tok === 'F') return unit.skills[2] ?? null;
  if (isSkillId(tok)) return tok;
  return null;
}

function parsePoint(
  tokens: string[],
  idx: number,
  sim: TacticalSimulation
): { ok: true; cell: Cell; consumed: number } | { ok: false; error: CommandError } {
  const tok = tokens[idx];
  if (!tok) return { ok: false, error: dslErr('E_PARSE', 'Expected coordinate or @anchor') };
  if (tok.startsWith('@')) {
    const name = tok.slice(1);
    if (!hasOwn(sim.scenario.anchors, name)) {
      return { ok: false, error: dslErr('E_REFERENCE', `Unknown anchor '@${name}'`) };
    }
    const anchor = sim.scenario.anchors[name];
    return { ok: true, cell: { x: anchor.x, z: anchor.z }, consumed: 1 };
  }
  const x = parseIntToken(tok);
  const zTok = tokens[idx + 1];
  const z = zTok !== undefined ? parseIntToken(zTok) : null;
  if (x === null || z === null) {
    return { ok: false, error: dslErr('E_PARSE', `Expected integer pair (x z), got '${tok}' '${zTok ?? ''}'`) };
  }
  return { ok: true, cell: { x, z }, consumed: 2 };
}

export interface DslExecutionResult {
  ok: boolean;
  command: string;
  kind: string;
  text: string | null;
  observation: Observation | null;
  preview: Preview | null;
  replay: Replay | null;
  exportPath: string | null;
  error: CommandError | null;
  triggeredStops: StopCondition[];
  executedTicks: number;
}

export interface DslOptions {
  disabledSkills?: AllyId[];
  defaultFormat?: OutputFormat;
  line?: number | null;
  commandIndex?: number | null;
}

export function executeDslCommand(
  sim: TacticalSimulation,
  rawLine: string,
  options?: DslOptions
): DslExecutionResult {
  const line = options?.line ?? null;
  const cmdIdx = options?.commandIndex ?? null;
  const defaultFmt = options?.defaultFormat ?? 'compact';
  const disabledSet = new Set<AllyId>(options?.disabledSkills ?? []);

  const wrapErr = (err: CommandError): DslExecutionResult => ({
    ok: false,
    command: rawLine,
    kind: 'error',
    text: null,
    observation: null,
    preview: null,
    replay: null,
    exportPath: null,
    error: { ...err, line: err.line ?? line, commandIndex: err.commandIndex ?? cmdIdx },
    triggeredStops: [],
    executedTicks: 0,
  });

  const tokRes = tokenizeDslLineRich(rawLine);
  if (!tokRes.ok) return wrapErr(dslErr('E_PARSE', tokRes.message, line, cmdIdx));
  const richTokens = tokRes.tokens;
  const tokens = richTokens.map((t) => t.value);
  if (tokens.length === 0) {
    return {
      ok: true,
      command: rawLine,
      kind: 'noop',
      text: null,
      observation: null,
      preview: null,
      replay: null,
      exportPath: null,
      error: null,
      triggeredStops: [],
      executedTicks: 0,
    };
  }

  const verb = tokens[0];

  if (verb === 'observe') {
    const fmt = (tokens[1] ?? defaultFmt) as string;
    if (tokens.length > 2 || (fmt !== 'compact' && fmt !== 'json' && fmt !== 'full')) {
      return wrapErr(dslErr('E_PARSE', `Usage: observe [compact|json|full]`));
    }
    const obs = sim.observe();
    const text = fmt === 'compact' ? formatCompact(obs) : fmt === 'full' ? formatFull(obs) : JSON.stringify(obs);
    return {
      ok: true,
      command: rawLine,
      kind: 'observe',
      text,
      observation: obs,
      preview: null,
      replay: null,
      exportPath: null,
      error: null,
      triggeredStops: [],
      executedTicks: 0,
    };
  }

  if (verb === 'inspect') {
    if (tokens.length !== 2) return wrapErr(dslErr('E_PARSE', 'Usage: inspect <unit_id|map|metrics|rules>'));
    const what = tokens[1];
    const snap = sim.getSnapshot();
    if (what === 'map') {
      return {
        ok: true,
        command: rawLine,
        kind: 'inspect',
        text: formatAsciiMap(snap, sim.scenario, sim.tuning),
        observation: null,
        preview: null,
        replay: null,
        exportPath: null,
        error: null,
        triggeredStops: [],
        executedTicks: 0,
      };
    }
    if (what === 'metrics') {
      return {
        ok: true,
        command: rawLine,
        kind: 'inspect',
        text: JSON.stringify(snap.metrics, null, 2),
        observation: null,
        preview: null,
        replay: null,
        exportPath: null,
        error: null,
        triggeredStops: [],
        executedTicks: 0,
      };
    }
    if (what === 'rules') {
      return {
        ok: true,
        command: rawLine,
        kind: 'inspect',
        text: JSON.stringify({ global: sim.tuning.global, units: sim.tuning.units, skills: sim.tuning.skills, ai: sim.tuning.ai }, null, 2),
        observation: null,
        preview: null,
        replay: null,
        exportPath: null,
        error: null,
        triggeredStops: [],
        executedTicks: 0,
      };
    }
    const uid = resolveUnitId(what);
    const unit = snap.units.find((u) => u.id === uid);
    if (!unit) return wrapErr(dslErr('E_REFERENCE', `Unknown unit '${what}'`));
    return {
      ok: true,
      command: rawLine,
      kind: 'inspect',
      text: JSON.stringify(unit, null, 2),
      observation: null,
      preview: null,
      replay: null,
      exportPath: null,
      error: null,
      triggeredStops: [],
      executedTicks: 0,
    };
  }

  if (verb === 'preview') {
    if (tokens.length < 4) return wrapErr(dslErr('E_PARSE', 'Usage: preview <actor> <move|flank|cast> ...'));
    const actorId = resolveActor(tokens[1]);
    if (!actorId) return wrapErr(dslErr('E_ACTOR', `Unknown actor '${tokens[1]}'`));
    const snap = sim.getSnapshot();
    const actor = snap.units.find((u) => u.id === actorId)!;
    const sub = tokens[2];
    let pv: Preview;
    if (sub === 'move') {
      const pt = parsePoint(tokens, 3, sim);
      if (!pt.ok) return wrapErr(pt.error);
      if (3 + pt.consumed !== tokens.length) return wrapErr(dslErr('E_PARSE', 'Unexpected extra tokens in preview move'));
      pv = previewMove(actor, pt.cell, snap.units, sim.scenario.arena, snap.obstacles, snap.tick);
    } else if (sub === 'flank') {
      if (tokens.length !== 5) return wrapErr(dslErr('E_PARSE', 'Usage: preview <actor> flank <enemy_id> <either|left|right>'));
      const tgt = snap.units.find((u) => u.id === tokens[3] && u.team === 'enemy');
      if (!tgt) return wrapErr(dslErr('E_TARGET', `Unknown enemy '${tokens[3]}'`));
      const side = tokens[4] as FlankSide;
      if (!FLANK_SIDES.has(side)) return wrapErr(dslErr('E_PARSE', `Invalid flank side '${tokens[4]}'`));
      pv = previewFlank(actor, tgt, side, snap.units, sim.scenario.arena, snap.obstacles, snap.tick);
    } else if (sub === 'cast') {
      const sid = resolveSkill(actorId, tokens[3], sim);
      if (!sid) return wrapErr(dslErr('E_SKILL', `Invalid skill '${tokens[3]}' for ${actorId}`));
      if (!actor.skills.includes(sid)) return wrapErr(dslErr('E_SKILL', `${actorId} does not own '${sid}'`));
      const targetTok = tokens[4];
      if (!targetTok) return wrapErr(dslErr('E_PARSE', 'Expected target for preview cast'));
      let tgt = null;
      let center: Cell | null = null;
      if (targetTok === 'self') {
        if (tokens.length !== 5) return wrapErr(dslErr('E_PARSE', 'Unexpected tokens after self'));
        tgt = actor;
        center = { x: actor.x, z: actor.z };
      } else if (targetTok.startsWith('@') || /^-?[0-9]+$/.test(targetTok)) {
        const pt = parsePoint(tokens, 4, sim);
        if (!pt.ok) return wrapErr(pt.error);
        if (4 + pt.consumed !== tokens.length) return wrapErr(dslErr('E_PARSE', 'Unexpected tokens after target point'));
        center = pt.cell;
      } else {
        if (tokens.length !== 5) return wrapErr(dslErr('E_PARSE', 'Unexpected tokens after target unit'));
        const uid = resolveUnitId(targetTok);
        tgt = snap.units.find((u) => u.id === uid) ?? null;
        if (!tgt) return wrapErr(dslErr('E_TARGET', `Unknown target '${targetTok}'`));
      }
      pv = previewCast(actor, sid, tgt, center, snap.units, sim.scenario.arena, snap.obstacles, sim.tuning, snap.tick);
    } else {
      return wrapErr(dslErr('E_PARSE', `Unknown preview subcommand '${sub}'`));
    }
    return {
      ok: true,
      command: rawLine,
      kind: 'preview',
      text: JSON.stringify(pv, null, 2),
      observation: null,
      preview: pv,
      replay: null,
      exportPath: null,
      error: null,
      triggeredStops: [],
      executedTicks: 0,
    };
  }

  if (verb === 'reset') {
    if (tokens.length !== 1) return wrapErr(dslErr('E_PARSE', 'Usage: reset'));
    sim.reset();
    return {
      ok: true,
      command: rawLine,
      kind: 'reset',
      text: formatCompact(sim.observe()),
      observation: sim.observe(),
      preview: null,
      replay: null,
      exportPath: null,
      error: null,
      triggeredStops: [],
      executedTicks: 0,
    };
  }

  if (verb === 'export-replay') {
    if (tokens.length !== 2) return wrapErr(dslErr('E_PARSE', 'Usage: export-replay "<path>"'));
    return {
      ok: true,
      command: rawLine,
      kind: 'export-replay',
      text: null,
      observation: null,
      preview: null,
      replay: sim.exportReplay(),
      exportPath: tokens[1],
      error: null,
      triggeredStops: [],
      executedTicks: 0,
    };
  }

  if (verb === 'assert') {
    if (tokens.length !== 4) return wrapErr(dslErr('E_PARSE', 'Usage: assert <field> <op> <literal>'));
    const res = evaluateAssertion(sim, tokens[1], tokens[2], richTokens[3]);
    if (!res.ok) return wrapErr(dslErr('E_ASSERT', res.message));
    return {
      ok: true,
      command: rawLine,
      kind: 'assert',
      text: 'ok',
      observation: null,
      preview: null,
      replay: null,
      exportPath: null,
      error: null,
      triggeredStops: [],
      executedTicks: 0,
    };
  }

  if (verb === 'advance') {
    if (tokens.length !== 2 && tokens.length !== 4) {
      return wrapErr(dslErr('E_PARSE', 'Usage: advance <duration> [on <stop_list>]'));
    }
    const ticks = parseDurationTicks(tokens[1]);
    if (ticks === null) return wrapErr(dslErr('E_DURATION', `Invalid duration '${tokens[1]}'`));
    let stops: StopCondition[] | undefined;
    if (tokens.length === 4) {
      if (tokens[2] !== 'on') return wrapErr(dslErr('E_PARSE', `Expected 'on', got '${tokens[2]}'`));
      const parts = tokens[3].split(',').filter(Boolean);
      if (parts.length === 0) return wrapErr(dslErr('E_PARSE', 'Empty stop condition list'));
      stops = [];
      for (const p of parts) {
        if (!STOP_CONDITIONS.has(p as StopCondition)) {
          return wrapErr(dslErr('E_PARSE', `Unknown stop condition '${p}'`));
        }
        stops.push(p as StopCondition);
      }
    }
    const adv = sim.advance(ticks, stops);
    if (!adv.ok) return wrapErr(adv.error!);
    const obs = sim.observe();
    return {
      ok: true,
      command: rawLine,
      kind: 'advance',
      text: defaultFmt === 'compact' ? formatCompact(obs) : defaultFmt === 'full' ? formatFull(obs) : JSON.stringify(obs),
      observation: obs,
      preview: null,
      replay: null,
      exportPath: null,
      error: null,
      triggeredStops: adv.triggeredStops,
      executedTicks: adv.executedTicks,
    };
  }

  if (verb === 'stop' || verb === 'cancel') {
    if (tokens.length !== 2) return wrapErr(dslErr('E_PARSE', `Usage: ${verb} <actor>`));
    const actorId = resolveActor(tokens[1]);
    if (!actorId) return wrapErr(dslErr('E_ACTOR', `Unknown actor '${tokens[1]}'`));
    const res = sim.submit({ kind: verb, actorId });
    if (!res.ok) return wrapErr(res.error!);
    return {
      ok: true,
      command: rawLine,
      kind: verb,
      text: null,
      observation: sim.observe(),
      preview: null,
      replay: null,
      exportPath: null,
      error: null,
      triggeredStops: [],
      executedTicks: 0,
    };
  }

  if (verb === 'auto') {
    if (tokens.length !== 3 && tokens.length !== 4) {
      return wrapErr(dslErr('E_PARSE', 'Usage: auto <actor> <off|free|focus <enemy_id>>'));
    }
    const actorId = resolveActor(tokens[1]);
    if (!actorId) return wrapErr(dslErr('E_ACTOR', `Unknown actor '${tokens[1]}'`));
    const mode = tokens[2];
    if (mode === 'off' || mode === 'free') {
      if (tokens.length !== 3) return wrapErr(dslErr('E_PARSE', `Unexpected argument after '${mode}'`));
      const res = sim.submit({ kind: 'auto', actorId, mode, targetId: null });
      if (!res.ok) return wrapErr(res.error!);
    } else if (mode === 'focus') {
      if (tokens.length !== 4) return wrapErr(dslErr('E_PARSE', 'Usage: auto <actor> focus <enemy_id>'));
      const res = sim.submit({ kind: 'auto', actorId, mode: 'focus', targetId: tokens[3] });
      if (!res.ok) return wrapErr(res.error!);
    } else {
      return wrapErr(dslErr('E_PARSE', `Invalid auto mode '${mode}'`));
    }
    return {
      ok: true,
      command: rawLine,
      kind: 'auto',
      text: null,
      observation: sim.observe(),
      preview: null,
      replay: null,
      exportPath: null,
      error: null,
      triggeredStops: [],
      executedTicks: 0,
    };
  }

  if (verb === 'plan') {
    if (tokens.length < 4) return wrapErr(dslErr('E_PARSE', 'Invalid plan command'));
    const actorId = resolveActor(tokens[1]);
    if (!actorId) return wrapErr(dslErr('E_ACTOR', `Unknown actor '${tokens[1]}'`));
    const macro = tokens[2];
    let orders: Order[] | null = null;
    if (macro === 'assault') {
      if (tokens.length !== 5) return wrapErr(dslErr('E_PARSE', 'Usage: plan ren assault <enemy_id> <either|left|right>'));
      const side = tokens[4] as FlankSide;
      if (!FLANK_SIDES.has(side)) return wrapErr(dslErr('E_PARSE', `Invalid flank side '${tokens[4]}'`));
      orders = expandMacro('assault', actorId, tokens[3], { side });
      if (!orders) return wrapErr(dslErr('E_ACTOR', `'assault' macro is only valid for ren`));
    } else if (macro === 'draw') {
      if (tokens.length !== 4) return wrapErr(dslErr('E_PARSE', 'Usage: plan kurumi draw <enemy_id>'));
      orders = expandMacro('draw', actorId, tokens[3]);
      if (!orders) return wrapErr(dslErr('E_ACTOR', `'draw' macro is only valid for kurumi`));
    } else if (macro === 'suppress') {
      if (tokens.length !== 4) return wrapErr(dslErr('E_PARSE', 'Usage: plan manami suppress <enemy_id>'));
      orders = expandMacro('suppress', actorId, tokens[3]);
      if (!orders) return wrapErr(dslErr('E_ACTOR', `'suppress' macro is only valid for manami`));
    } else if (macro === 'enable') {
      if (tokens.length !== 5) return wrapErr(dslErr('E_PARSE', 'Usage: plan simone enable <ally> <enemy_id>'));
      const allyTarget = resolveActor(tokens[3]);
      if (!allyTarget) return wrapErr(dslErr('E_TARGET', `Unknown ally '${tokens[3]}'`));
      orders = expandMacro('enable', actorId, allyTarget, { enemyId: tokens[4] });
      if (!orders) return wrapErr(dslErr('E_ACTOR', `'enable' macro is only valid for simone`));
    } else {
      return wrapErr(dslErr('E_PARSE', `Unknown plan macro '${macro}'`));
    }

    if (disabledSet.has(actorId)) {
      orders = orders.map((o) => (o.kind === 'cast' ? { kind: 'wait', remainingTicks: 1 } : o));
    }

    const res = sim.submit({ kind: 'replace', actorId, orders });
    if (!res.ok) return wrapErr(res.error!);
    return {
      ok: true,
      command: rawLine,
      kind: 'plan',
      text: null,
      observation: sim.observe(),
      preview: null,
      replay: null,
      exportPath: null,
      error: null,
      triggeredStops: [],
      executedTicks: 0,
    };
  }

  if (verb === 'order' || verb === 'then') {
    if (tokens.length < 3) return wrapErr(dslErr('E_PARSE', `Usage: ${verb} <actor> <instruction>`));
    const actorId = resolveActor(tokens[1]);
    if (!actorId) return wrapErr(dslErr('E_ACTOR', `Unknown actor '${tokens[1]}'`));
    const inst = tokens[2];
    let order: Order;

    if (inst === 'move') {
      const pt = parsePoint(tokens, 3, sim);
      if (!pt.ok) return wrapErr(pt.error);
      if (3 + pt.consumed !== tokens.length) return wrapErr(dslErr('E_PARSE', 'Unexpected extra tokens in move'));
      order = { kind: 'move', destination: pt.cell };
    } else if (inst === 'zone') {
      if (tokens.length !== 4) return wrapErr(dslErr('E_PARSE', 'Usage: order <actor> zone <zone_id>'));
      order = { kind: 'zone', zoneId: tokens[3] };
    } else if (inst === 'engage') {
      if (tokens.length !== 4) return wrapErr(dslErr('E_PARSE', 'Usage: order <actor> engage <enemy_id>'));
      order = { kind: 'engage', targetId: tokens[3] };
    } else if (inst === 'flank') {
      if (tokens.length !== 5) return wrapErr(dslErr('E_PARSE', 'Usage: order <actor> flank <enemy_id> <either|left|right>'));
      const side = tokens[4] as FlankSide;
      if (!FLANK_SIDES.has(side)) return wrapErr(dslErr('E_PARSE', `Invalid flank side '${tokens[4]}'`));
      order = { kind: 'flank', targetId: tokens[3], side };
    } else if (inst === 'wait') {
      if (tokens.length !== 4) return wrapErr(dslErr('E_PARSE', 'Usage: order <actor> wait <duration>'));
      const ticks = parseDurationTicks(tokens[3]);
      if (ticks === null) return wrapErr(dslErr('E_DURATION', `Invalid wait duration '${tokens[3]}'`));
      order = { kind: 'wait', remainingTicks: ticks };
    } else if (inst === 'face') {
      if (tokens.length !== 4 || !isValidFacing(tokens[3])) {
        return wrapErr(dslErr('E_PARSE', `Invalid facing '${tokens[3] ?? ''}'`));
      }
      order = { kind: 'face', facing: tokens[3] };
    } else if (inst === 'cast') {
      if (tokens.length < 6) return wrapErr(dslErr('E_PARSE', 'Usage: order <actor> cast <skill> <target> <mode>'));
      const sid = resolveSkill(actorId, tokens[3], sim);
      if (!sid) return wrapErr(dslErr('E_SKILL', `Invalid skill '${tokens[3]}' for ${actorId}`));
      const targetTok = tokens[4];
      let targetId: string | null = null;
      let center: Cell | null = null;
      let modeIdx = 5;

      if (targetTok === 'self') {
        targetId = actorId;
      } else if (targetTok.startsWith('@') || /^-?[0-9]+$/.test(targetTok)) {
        const pt = parsePoint(tokens, 4, sim);
        if (!pt.ok) return wrapErr(pt.error);
        center = pt.cell;
        modeIdx = 4 + pt.consumed;
      } else {
        targetId = resolveUnitId(targetTok);
      }

      if (modeIdx + 1 !== tokens.length) {
        return wrapErr(dslErr('E_PARSE', 'Usage: order <actor> cast <skill> <target> <mode>'));
      }
      const mode = tokens[modeIdx] as CastMode;
      if (!CAST_MODES.has(mode)) return wrapErr(dslErr('E_MODE', `Invalid cast mode '${tokens[modeIdx]}'`));
      order = { kind: 'cast', skillId: sid, targetId, center, mode };
    } else {
      return wrapErr(dslErr('E_PARSE', `Unknown instruction '${inst}'`));
    }

    if (disabledSet.has(actorId) && order.kind === 'cast') {
      order = { kind: 'wait', remainingTicks: 1 };
    }

    const res = sim.submit({ kind: verb === 'order' ? 'replace' : 'append', actorId, orders: [order] });
    if (!res.ok) return wrapErr(res.error!);
    return {
      ok: true,
      command: rawLine,
      kind: verb,
      text: null,
      observation: sim.observe(),
      preview: null,
      replay: null,
      exportPath: null,
      error: null,
      triggeredStops: [],
      executedTicks: 0,
    };
  }

  return wrapErr(dslErr('E_PARSE', `Unknown command '${verb}'`));
}

function parseLiteral(tok: { value: string; quoted: boolean }): unknown {
  if (tok.quoted) return tok.value;
  if (tok.value === 'true') return true;
  if (tok.value === 'false') return false;
  if (tok.value === 'null') return null;
  if (/^-?[0-9]+$/.test(tok.value)) return Number(tok.value);
  return tok.value;
}

function evaluateAssertion(
  sim: TacticalSimulation,
  fieldPath: string,
  op: string,
  litTok: { value: string; quoted: boolean }
): { ok: boolean; message: string } {
  const snap = sim.getSnapshot();
  const parts = fieldPath.split('.');
  // Reject numeric path components / array traversal (F-26)
  for (const p of parts) {
    if (!p || /^[0-9]+$/.test(p)) {
      return { ok: false, message: `Invalid assertion field path '${fieldPath}'` };
    }
  }
  let actual: unknown;

  if (parts[0] === 'tick' && parts.length === 1) {
    actual = snap.tick;
  } else if (parts[0] === 'phase' && parts.length === 1) {
    actual = snap.phase;
  } else if (parts[0] === 'outcome' && parts.length === 1) {
    actual = snap.outcome ? snap.outcome.result : 'none';
  } else if (parts[0] === 'metrics') {
    let cur: unknown = snap.metrics;
    for (let i = 1; i < parts.length; i++) {
      if (cur && typeof cur === 'object' && !Array.isArray(cur) && hasOwn(cur, parts[i])) {
        cur = (cur as Record<string, unknown>)[parts[i]];
      } else {
        return { ok: false, message: `Unknown field '${fieldPath}'` };
      }
    }
    actual = cur;
  } else {
    const uid = resolveUnitId(parts[0]);
    const unit = snap.units.find((u) => u.id === uid);
    if (!unit) return { ok: false, message: `Unknown assertion root '${parts[0]}'` };
    if (parts.length === 2 && parts[1] === 'broken') {
      actual = isBroken(unit, snap.tick);
    } else if (parts.length === 2 && parts[1] === 'casting') {
      actual = unit.cast !== null;
    } else if (parts.length === 2 && parts[1] === 'queueLength') {
      actual = unit.queue.length;
    } else {
      let cur: unknown = unit;
      for (let i = 1; i < parts.length; i++) {
        if (cur && typeof cur === 'object' && !Array.isArray(cur) && hasOwn(cur, parts[i])) {
          cur = (cur as Record<string, unknown>)[parts[i]];
        } else {
          return { ok: false, message: `Unknown field '${fieldPath}'` };
        }
      }
      actual = cur;
    }
  }

  const expected = parseLiteral(litTok);
  let pass = false;
  switch (op) {
    case '==':
      pass = actual === expected;
      break;
    case '!=':
      pass = actual !== expected;
      break;
    case '<':
    case '<=':
    case '>':
    case '>=':
      if (typeof actual !== 'number' || typeof expected !== 'number') {
        return { ok: false, message: `Relational operator '${op}' requires numbers (got ${typeof actual} and ${typeof expected})` };
      }
      pass = op === '<' ? actual < expected : op === '<=' ? actual <= expected : op === '>' ? actual > expected : actual >= expected;
      break;
    default:
      return { ok: false, message: `Unknown comparator '${op}'` };
  }
  if (!pass) {
    const disp = litTok.quoted ? JSON.stringify(litTok.value) : litTok.value;
    return { ok: false, message: `Assertion failed: ${fieldPath} ${op} ${disp} (actual: ${JSON.stringify(actual)})` };
  }
  return { ok: true, message: '' };
}

export interface ParsedScriptLine {
  line: number;
  text: string;
}

export function parseScriptContent(content: string, isJson: boolean): { ok: true; lines: ParsedScriptLine[] } | { ok: false; error: CommandError } {
  if (isJson) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      return { ok: false, error: dslErr('E_JSON', 'Invalid JSON script') };
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { ok: false, error: dslErr('E_SCHEMA', 'JSON script must be an object') };
    }
    const obj = parsed as Partial<ScriptFile> & Record<string, unknown>;
    if (obj.format !== 'robot-rpg-script' || obj.version !== 2) {
      return { ok: false, error: dslErr('E_VERSION', 'Expected format robot-rpg-script version 2') };
    }
    if (!Array.isArray(obj.commands) || !obj.commands.every((c) => typeof c === 'string')) {
      return { ok: false, error: dslErr('E_SCHEMA', 'commands must be an array of strings') };
    }
    return {
      ok: true,
      lines: obj.commands.map((text, idx) => ({ line: idx + 1, text })),
    };
  }
  const rawLines = content.split(/\r?\n/);
  const lines: ParsedScriptLine[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = rawLines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    lines.push({ line: i + 1, text: trimmed });
  }
  return { ok: true, lines };
}

export interface RunScriptResult {
  ok: boolean;
  completed: boolean;
  results: DslExecutionResult[];
  error: CommandError | null;
  outputs: string[];
}

export function runScript(
  sim: TacticalSimulation,
  lines: ParsedScriptLine[],
  options?: { disabledSkills?: AllyId[]; defaultFormat?: OutputFormat }
): RunScriptResult {
  const results: DslExecutionResult[] = [];
  const outputs: string[] = [];
  const mutatingVerbs = new Set(['order', 'then', 'plan', 'auto', 'stop', 'cancel', 'advance', 'reset']);
  for (let i = 0; i < lines.length; i++) {
    const entry = lines[i];
    const tRes = tokenizeDslLineRich(entry.text);
    const firstVerb = tRes.ok && tRes.tokens.length > 0 ? tRes.tokens[0].value : '';
    if (sim.getSnapshot().outcome !== null && mutatingVerbs.has(firstVerb)) {
      const err = dslErr('E_TERMINAL', `Cannot run mutating command '${firstVerb}' after terminal outcome`, entry.line, i);
      return { ok: false, completed: true, results, error: err, outputs };
    }
    const res = executeDslCommand(sim, entry.text, {
      disabledSkills: options?.disabledSkills,
      defaultFormat: options?.defaultFormat ?? 'compact',
      line: entry.line,
      commandIndex: i,
    });
    results.push(res);
    if (!res.ok) {
      return { ok: false, completed: false, results, error: res.error, outputs };
    }
    if (res.kind === 'observe' || res.kind === 'inspect' || res.kind === 'preview') {
      if (res.text !== null) outputs.push(res.text);
    }
  }
  const snap = sim.getSnapshot();
  return {
    ok: true,
    completed: snap.outcome !== null,
    results,
    error: null,
    outputs,
  };
}
