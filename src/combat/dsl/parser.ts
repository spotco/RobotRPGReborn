import { parseMetersToMm, parsePctToBps, parseTimeToTicks } from '../core/math';
import {
  BattleResult,
  CombatCommand,
  CombatEventType,
  QueuableCommand,
  ScenarioConfig,
  Slot,
  TuningConfig,
  Vec2,
} from '../core/types';

export type ComparisonOp = '=' | '!=' | '<' | '<=' | '>' | '>=';
export type EqualityOp = '=' | '!=';

export type PredicateAst =
  | { kind: 'and'; left: PredicateAst; right: PredicateAst }
  | { kind: 'or'; left: PredicateAst; right: PredicateAst }
  | { kind: 'not'; inner: PredicateAst }
  | { kind: 'tick'; op: ComparisonOp; value: number }
  | { kind: 'result'; op: EqualityOp; value: BattleResult }
  | { kind: 'alive'; unitId: string }
  | { kind: 'dead'; unitId: string }
  | { kind: 'broken'; unitId: string }
  | { kind: 'vulnerable'; unitId: string }
  | { kind: 'casting'; unitId: string; skillId: string | null }
  | { kind: 'channeling'; unitId: string; skillId: string | null }
  | { kind: 'recovering'; unitId: string }
  | { kind: 'ready'; actorId: string; slot: Slot }
  | { kind: 'target'; unitId: string; op: EqualityOp; otherId: string }
  | { kind: 'taunted'; unitId: string }
  | { kind: 'threatened'; unitId: string }
  | { kind: 'hp'; unitId: string; op: ComparisonOp; value: number }
  | { kind: 'hpPct'; unitId: string; op: ComparisonOp; bps: number }
  | { kind: 'energy'; unitId: string; op: ComparisonOp; value: number }
  | { kind: 'break'; unitId: string; op: ComparisonOp; value: number }
  | { kind: 'distance'; aId: string; bId: string; op: ComparisonOp; mm: number }
  | { kind: 'at'; unitId: string; pos: Vec2; toleranceMm: number }
  | { kind: 'rear'; attackerId: string; defenderId: string }
  | { kind: 'flank'; attackerId: string; defenderId: string }
  | { kind: 'los'; aId: string; bId: string; op: EqualityOp; value: 'clear' | 'covered' | 'blocked' }
  | { kind: 'event'; eventType: CombatEventType; unitId: string | null }
  | { kind: 'objective'; op: ComparisonOp; pct: number }
  | { kind: 'wave'; waveId: string }
  | { kind: 'status'; unitId: string; statusId: string }
  | { kind: 'shield'; unitId: string; op: ComparisonOp; value: number }
  | { kind: 'elevation'; unitId: string; op: ComparisonOp; value: number };

export type DslStatement =
  | { kind: 'select'; actorId: string }
  | { kind: 'command'; command: CombatCommand }
  | { kind: 'advance'; ticks: number; until: PredicateAst | null }
  | { kind: 'observe'; mode: 'compact' | 'json' | 'full' }
  | { kind: 'preview'; command: CombatCommand }
  | { kind: 'assert'; predicate: PredicateAst; raw: string }
  | { kind: 'autopause_add'; predicate: PredicateAst; raw: string }
  | { kind: 'autopause_remove'; id: number }
  | { kind: 'autopause_clear' }
  | { kind: 'autopause_list' }
  | { kind: 'map'; resolutionMm: number }
  | { kind: 'anchors' }
  | { kind: 'targets' }
  | { kind: 'events'; count: number | null }
  | { kind: 'objectives' }
  | { kind: 'terrain' }
  | { kind: 'waves' }
  | { kind: 'intent' }
  | { kind: 'loadout'; unitId: string | null }
  | { kind: 'forecasts' }
  | { kind: 'reset' };

export class DslParseError extends Error {
  readonly code: 'SYNTAX_ERROR' | 'UNKNOWN_ACTOR' | 'NOT_CHANNEL' | 'INVALID_TARGET' | 'INVALID_POINT';
  readonly line: number;
  constructor(
    code: DslParseError['code'],
    message: string,
    line = 1
  ) {
    super(message);
    this.name = 'DslParseError';
    this.code = code;
    this.line = line;
  }
}

export interface DslContext {
  tuning: Readonly<TuningConfig>;
  scenario: Readonly<ScenarioConfig>;
  selectedActorId: string;
  getUnitPosition?: (id: string) => Vec2 | null;
}

const VALID_EVENT_TYPES = new Set<string>([
  'command',
  'order_started',
  'order_completed',
  'order_failed',
  'movement_blocked',
  'target_changed',
  'taunt_enter',
  'taunt_exit',
  'taunt_pulse',
  'aegis_reorient',
  'aegis_block',
  'aegis_pulse',
  'knockback',
  'wall_slam',
  'cast_pushback',
  'team_auto_changed',
  'tactic_changed',
  'skill_start',
  'phase_changed',
  'skill_pulse',
  'skill_cancel',
  'skill_interrupt',
  'skill_end',
  'target_lost',
  'auto_attack',
  'auto_heal',
  'projectile_launch',
  'projectile_impact',
  'zone_spawn',
  'zone_hit',
  'zone_expire',
  'dash_step',
  'hit',
  'miss',
  'heal',
  'energy_spent',
  'energy_regen',
  'status_applied',
  'status_expired',
  'break_start',
  'break_end',
  'break_decay',
  'obstacle_damage',
  'obstacle_destroyed',
  'death',
  'battle_end',
  'shield_applied',
  'shield_absorbed',
  'shield_expired',
  'pull',
  'cleanse',
  'hazard_telegraph',
  'hazard_pulse',
  'hazard_hit',
  'dynamic_hazard_spawn',
  'dynamic_hazard_expire',
  'wave_telegraph',
  'wave_spawn',
  'objective_progress',
]);

const VALID_STATUS_IDS = new Set<string>([
  'broken',
  'vulnerable',
  'haste',
  'fortify',
  'empower',
  'slow',
  'weaken',
  'marked',
]);

const COMPARISON_OPS = new Set<string>(['=', '!=', '<', '<=', '>', '>=']);
const EQUALITY_OPS = new Set<string>(['=', '!=']);

const STATEMENT_START_VERBS = new Set<string>([
  'select',
  'move',
  'focus',
  'flank',
  'kite',
  'kit',
  'hold',
  'stop',
  'queue',
  'cast',
  'channel',
  'cancel',
  'tactic',
  'team_auto',
  'auto',
  'advance',
  'observe',
  'preview',
  'assert',
  'autopause',
  'map',
  'anchors',
  'targets',
  'events',
  'objectives',
  'terrain',
  'waves',
  'intent',
  'loadout',
  'forecasts',
  'reset',
]);

/**
 * Strip `#` comment outside quoted strings and tokenize including punctuation `(`, `)`, `!=`, `<=`, `>=`, `=`, `<`, `>`.
 */
export function tokenizeLine(line: string, lineNum: number): string[] {
  const tokens: string[] = [];
  let i = 0;
  const n = line.length;

  while (i < n) {
    const ch = line[i];
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      i++;
      continue;
    }
    if (ch === '#') {
      break;
    }
    if (ch === '"') {
      let str = '';
      i++;
      let closed = false;
      while (i < n) {
        if (line[i] === '\\' && i + 1 < n) {
          str += line[i + 1];
          i += 2;
        } else if (line[i] === '"') {
          closed = true;
          i++;
          break;
        } else {
          str += line[i];
          i++;
        }
      }
      if (!closed) {
        throw new DslParseError('SYNTAX_ERROR', 'Unterminated string literal', lineNum);
      }
      tokens.push(str);
      continue;
    }
    if (ch === '(' || ch === ')') {
      tokens.push(ch);
      i++;
      continue;
    }
    if ((ch === '!' || ch === '<' || ch === '>') && line[i + 1] === '=') {
      tokens.push(ch + '=');
      i += 2;
      continue;
    }
    if (ch === '=' || ch === '<' || ch === '>') {
      tokens.push(ch);
      i++;
      continue;
    }
    if (ch === '!') {
      throw new DslParseError('SYNTAX_ERROR', 'Expected !=, found standalone !', lineNum);
    }
    const start = i;
    while (i < n) {
      const c = line[i];
      if (
        c === ' ' ||
        c === '\t' ||
        c === '\r' ||
        c === '#' ||
        c === '(' ||
        c === ')' ||
        c === '=' ||
        c === '<' ||
        c === '>' ||
        c === '!' ||
        c === '"'
      ) {
        break;
      }
      i++;
    }
    if (i === start) {
      throw new DslParseError('SYNTAX_ERROR', `Unexpected character "${line[i]}"`, lineNum);
    }
    tokens.push(line.slice(start, i));
  }

  return tokens;
}

export function resolveUnitAlias(
  token: string,
  scenario: Readonly<ScenarioConfig>,
  tuning: Readonly<TuningConfig>
): string | null {
  const waveSpawns = (scenario.waves ?? []).flatMap((w) => w.spawns);
  const allSpawns = [...scenario.allies, ...scenario.enemies, ...waveSpawns];

  // Exact ID match (case-sensitive)
  for (const s of allSpawns) {
    if (s.id === token) return s.id;
  }

  const lower = token.toLowerCase();

  // Numeric ally slot 1..N (e.g. 1->first ally, 2->second ally)
  if (/^[1-9][0-9]*$/.test(lower)) {
    const idx = Number(lower) - 1;
    if (idx >= 0 && idx < scenario.allies.length) {
      return scenario.allies[idx].id;
    }
  }

  // Canonical v5 shorthand fallback
  if (lower === 'ren' && scenario.allies.some((a) => a.id === 'ally_ren')) return 'ally_ren';
  if (lower === 'kurumi' && scenario.allies.some((a) => a.id === 'ally_kurumi')) return 'ally_kurumi';
  if (lower === 'manami' && scenario.allies.some((a) => a.id === 'ally_manami')) return 'ally_manami';
  if (lower === 'simone' && scenario.allies.some((a) => a.id === 'ally_simone')) return 'ally_simone';

  // Unique match by stripped prefix (ally_ / enemy_), unit key, or displayName
  const stripPrefix = (id: string): string => id.replace(/^(ally_|enemy_)/, '').toLowerCase();
  const bySuffix = allSpawns.filter((s) => stripPrefix(s.id) === lower);
  if (bySuffix.length === 1) return bySuffix[0].id;

  const byDisplay = allSpawns.filter((s) => {
    const uCfg = tuning.units[s.unit];
    return uCfg && uCfg.displayName.toLowerCase() === lower;
  });
  if (byDisplay.length === 1) return byDisplay[0].id;

  // Unique archetype/role match across enemies (and then all spawns)
  const matchingEnemies = [...scenario.enemies, ...waveSpawns].filter((e) => {
    const uCfg = tuning.units[e.unit];
    return e.unit.toLowerCase() === lower || (uCfg && uCfg.role.toLowerCase() === lower);
  });
  if (matchingEnemies.length === 1) {
    return matchingEnemies[0].id;
  }

  const matchingAll = allSpawns.filter((s) => {
    const uCfg = tuning.units[s.unit];
    return s.unit.toLowerCase() === lower || (uCfg && uCfg.role.toLowerCase() === lower);
  });
  if (matchingAll.length === 1) {
    return matchingAll[0].id;
  }

  return null;
}

export function containsEventAtom(ast: PredicateAst): boolean {
  switch (ast.kind) {
    case 'and':
    case 'or':
      return containsEventAtom(ast.left) || containsEventAtom(ast.right);
    case 'not':
      return containsEventAtom(ast.inner);
    case 'event':
      return true;
    default:
      return false;
  }
}

class TokenCursor {
  pos = 0;
  constructor(
    readonly tokens: string[],
    readonly line: number,
    readonly ctx: DslContext
  ) {}

  peek(offset = 0): string | undefined {
    return this.tokens[this.pos + offset];
  }

  eof(): boolean {
    return this.pos >= this.tokens.length;
  }

  next(): string {
    if (this.pos >= this.tokens.length) {
      throw new DslParseError('SYNTAX_ERROR', 'Unexpected end of line', this.line);
    }
    return this.tokens[this.pos++];
  }

  expectUnit(): string {
    const tok = this.next();
    const id = resolveUnitAlias(tok, this.ctx.scenario, this.ctx.tuning);
    if (!id) {
      throw new DslParseError('UNKNOWN_ACTOR', `Unknown unit "${tok}"`, this.line);
    }
    return id;
  }

  expectTarget(): string {
    const tok = this.next();
    const id = resolveUnitAlias(tok, this.ctx.scenario, this.ctx.tuning);
    if (!id) {
      throw new DslParseError('INVALID_TARGET', `Unknown target "${tok}"`, this.line);
    }
    return id;
  }

  expectSlot(): Slot {
    const tok = this.next().toUpperCase();
    if (tok !== 'Q' && tok !== 'E') {
      throw new DslParseError('SYNTAX_ERROR', `Expected skill slot Q or E, got "${tok}"`, this.line);
    }
    return tok;
  }

  expectPoint(): Vec2 {
    const tok = this.next();
    if (tok.startsWith('@')) {
      const anchorName = tok.slice(1);
      if (!Object.hasOwn(this.ctx.scenario.anchors, anchorName)) {
        throw new DslParseError('INVALID_POINT', `Unknown anchor "@${anchorName}"`, this.line);
      }
      const anchor = this.ctx.scenario.anchors[anchorName];
      return { x: anchor.x, z: anchor.z };
    }
    const x = parseMetersToMm(tok);
    if (x === null) {
      throw new DslParseError('SYNTAX_ERROR', `Invalid X coordinate "${tok}"`, this.line);
    }
    const zTok = this.next();
    const z = parseMetersToMm(zTok);
    if (z === null) {
      throw new DslParseError('SYNTAX_ERROR', `Invalid Z coordinate "${zTok}"`, this.line);
    }
    return { x, z };
  }

  expectDistance(): number {
    const tok = this.next();
    const mm = parseMetersToMm(tok);
    if (mm === null || mm < 0) {
      throw new DslParseError('SYNTAX_ERROR', `Invalid distance "${tok}"`, this.line);
    }
    return mm;
  }

  expectTime(): number {
    const tok = this.next();
    const ticks = parseTimeToTicks(tok);
    if (ticks === null) {
      throw new DslParseError('SYNTAX_ERROR', `Invalid time value "${tok}"`, this.line);
    }
    return ticks;
  }

  expectInt(): number {
    const tok = this.next();
    if (!/^-?[0-9]+$/.test(tok)) {
      throw new DslParseError('SYNTAX_ERROR', `Expected integer, got "${tok}"`, this.line);
    }
    const n = Number(tok);
    if (!Number.isSafeInteger(n)) {
      throw new DslParseError('SYNTAX_ERROR', `Unsafe integer "${tok}"`, this.line);
    }
    return n;
  }

  expectComparison(): ComparisonOp {
    const tok = this.next();
    if (!COMPARISON_OPS.has(tok)) {
      throw new DslParseError('SYNTAX_ERROR', `Expected comparison operator, got "${tok}"`, this.line);
    }
    return tok as ComparisonOp;
  }

  expectEquality(): EqualityOp {
    const tok = this.next();
    if (!EQUALITY_OPS.has(tok)) {
      throw new DslParseError('SYNTAX_ERROR', `Expected = or !=, got "${tok}"`, this.line);
    }
    return tok as EqualityOp;
  }
}

// Predicate recursive descent respecting precedence: () > not > and > or
function parseOr(cur: TokenCursor, stopKeywords?: ReadonlySet<string>): PredicateAst {
  let left = parseAnd(cur, stopKeywords);
  while (!cur.eof() && cur.peek()!.toLowerCase() === 'or') {
    cur.next();
    const right = parseAnd(cur, stopKeywords);
    left = { kind: 'or', left, right };
  }
  return left;
}

function parseAnd(cur: TokenCursor, stopKeywords?: ReadonlySet<string>): PredicateAst {
  let left = parseNot(cur, stopKeywords);
  while (!cur.eof() && cur.peek()!.toLowerCase() === 'and') {
    cur.next();
    const right = parseNot(cur, stopKeywords);
    left = { kind: 'and', left, right };
  }
  return left;
}

function parseNot(cur: TokenCursor, stopKeywords?: ReadonlySet<string>): PredicateAst {
  if (!cur.eof() && cur.peek()!.toLowerCase() === 'not') {
    cur.next();
    return { kind: 'not', inner: parseNot(cur, stopKeywords) };
  }
  return parseAtom(cur, stopKeywords);
}

function isPredBoundaryToken(tok: string | undefined, stopKeywords?: ReadonlySet<string>): boolean {
  if (tok === undefined) return true;
  if (tok === ')') return true;
  const low = tok.toLowerCase();
  if (low === 'and' || low === 'or') return true;
  if (stopKeywords && stopKeywords.has(low)) return true;
  return false;
}

function parseAtom(cur: TokenCursor, stopKeywords?: ReadonlySet<string>): PredicateAst {
  const tok = cur.next();
  if (tok === '(') {
    const inner = parseOr(cur, undefined);
    const close = cur.next();
    if (close !== ')') {
      throw new DslParseError('SYNTAX_ERROR', `Expected ")", got "${close}"`, cur.line);
    }
    return inner;
  }

  const kw = tok.toLowerCase();
  switch (kw) {
    case 'tick': {
      const op = cur.expectComparison();
      const value = cur.expectInt();
      return { kind: 'tick', op, value };
    }
    case 'result': {
      const op = cur.expectEquality();
      const val = cur.next().toLowerCase();
      if (val !== 'running' && val !== 'victory' && val !== 'defeat' && val !== 'timeout') {
        throw new DslParseError('SYNTAX_ERROR', `Invalid result "${val}"`, cur.line);
      }
      return { kind: 'result', op, value: val };
    }
    case 'alive':
      return { kind: 'alive', unitId: cur.expectUnit() };
    case 'dead':
      return { kind: 'dead', unitId: cur.expectUnit() };
    case 'broken':
      return { kind: 'broken', unitId: cur.expectUnit() };
    case 'vulnerable':
      return { kind: 'vulnerable', unitId: cur.expectUnit() };
    case 'recovering':
      return { kind: 'recovering', unitId: cur.expectUnit() };
    case 'taunted':
      return { kind: 'taunted', unitId: cur.expectUnit() };
    case 'threatened':
      return { kind: 'threatened', unitId: cur.expectUnit() };
    case 'casting':
    case 'channeling': {
      const unitId = cur.expectUnit();
      let skillId: string | null = null;
      if (!isPredBoundaryToken(cur.peek(), stopKeywords)) {
        const cand = cur.next();
        if (!Object.hasOwn(cur.ctx.tuning.skills, cand)) {
          throw new DslParseError('SYNTAX_ERROR', `Unknown skillId "${cand}"`, cur.line);
        }
        skillId = cand;
      }
      return { kind: kw, unitId, skillId };
    }
    case 'ready': {
      const actorId = cur.expectUnit();
      const slot = cur.expectSlot();
      return { kind: 'ready', actorId, slot };
    }
    case 'target': {
      const unitId = cur.expectUnit();
      const op = cur.expectEquality();
      const otherId = cur.expectUnit();
      return { kind: 'target', unitId, op, otherId };
    }
    case 'hp': {
      const unitId = cur.expectUnit();
      const op = cur.expectComparison();
      const value = cur.expectInt();
      return { kind: 'hp', unitId, op, value };
    }
    case 'hppct': {
      const unitId = cur.expectUnit();
      const op = cur.expectComparison();
      const pctTok = cur.next();
      const bps = parsePctToBps(pctTok);
      if (bps === null) {
        throw new DslParseError('SYNTAX_ERROR', `Invalid percentage "${pctTok}"`, cur.line);
      }
      return { kind: 'hpPct', unitId, op, bps };
    }
    case 'energy': {
      const unitId = cur.expectUnit();
      const op = cur.expectComparison();
      const value = cur.expectInt();
      return { kind: 'energy', unitId, op, value };
    }
    case 'break': {
      const unitId = cur.expectUnit();
      const op = cur.expectComparison();
      const value = cur.expectInt();
      return { kind: 'break', unitId, op, value };
    }
    case 'distance': {
      const aId = cur.expectUnit();
      const bId = cur.expectUnit();
      const op = cur.expectComparison();
      const mm = cur.expectDistance();
      return { kind: 'distance', aId, bId, op, mm };
    }
    case 'at': {
      const unitId = cur.expectUnit();
      const pos = cur.expectPoint();
      const toleranceMm = cur.expectDistance();
      return { kind: 'at', unitId, pos, toleranceMm };
    }
    case 'rear': {
      const attackerId = cur.expectUnit();
      const defenderId = cur.expectUnit();
      return { kind: 'rear', attackerId, defenderId };
    }
    case 'flank': {
      const attackerId = cur.expectUnit();
      const defenderId = cur.expectUnit();
      return { kind: 'flank', attackerId, defenderId };
    }
    case 'los': {
      const aId = cur.expectUnit();
      const bId = cur.expectUnit();
      const op = cur.expectEquality();
      const v = cur.next().toLowerCase();
      if (v !== 'clear' && v !== 'covered' && v !== 'blocked') {
        throw new DslParseError('SYNTAX_ERROR', `Invalid LOS state "${v}"`, cur.line);
      }
      return { kind: 'los', aId, bId, op, value: v };
    }
    case 'event': {
      const evType = cur.next();
      if (!VALID_EVENT_TYPES.has(evType)) {
        throw new DslParseError('SYNTAX_ERROR', `Unknown event type "${evType}"`, cur.line);
      }
      let unitId: string | null = null;
      if (!isPredBoundaryToken(cur.peek(), stopKeywords)) {
        unitId = cur.expectUnit();
      }
      return { kind: 'event', eventType: evType as CombatEventType, unitId };
    }
    case 'objective': {
      const op = cur.expectComparison();
      const pct = cur.expectInt();
      return { kind: 'objective', op, pct };
    }
    case 'wave': {
      const waveId = cur.next();
      return { kind: 'wave', waveId };
    }
    case 'status': {
      const unitId = cur.expectUnit();
      const statusId = cur.next().toLowerCase();
      if (!VALID_STATUS_IDS.has(statusId)) {
        throw new DslParseError('SYNTAX_ERROR', `Unknown status "${statusId}"`, cur.line);
      }
      return { kind: 'status', unitId, statusId };
    }
    case 'shield': {
      const unitId = cur.expectUnit();
      const op = cur.expectComparison();
      const value = cur.expectInt();
      return { kind: 'shield', unitId, op, value };
    }
    case 'elevation': {
      const unitId = cur.expectUnit();
      const op = cur.expectComparison();
      const value = cur.expectInt();
      return { kind: 'elevation', unitId, op, value };
    }
    default:
      throw new DslParseError('SYNTAX_ERROR', `Unknown predicate atom "${tok}"`, cur.line);
  }
}

export function parsePredicate(
  source: string,
  ctx: DslContext,
  line = 1
): PredicateAst {
  const tokens = tokenizeLine(source, line);
  if (tokens.length === 0) {
    throw new DslParseError('SYNTAX_ERROR', 'Empty predicate', line);
  }
  const cur = new TokenCursor(tokens, line, ctx);
  const ast = parseOr(cur);
  if (!cur.eof()) {
    throw new DslParseError('SYNTAX_ERROR', `Unexpected token "${cur.peek()}" in predicate`, line);
  }
  return ast;
}

function parseActionCommand(
  cur: TokenCursor,
  allowCancel: boolean
): CombatCommand {
  let actorId = cur.ctx.selectedActorId;
  const first = cur.peek();
  if (!first) {
    throw new DslParseError('SYNTAX_ERROR', 'Expected command', cur.line);
  }

  // Determine whether first token is a verb or an explicit actor prefix
  const firstLow = first.toLowerCase();
  if (!STATEMENT_START_VERBS.has(firstLow)) {
    const resolved = resolveUnitAlias(first, cur.ctx.scenario, cur.ctx.tuning);
    if (!resolved) {
      throw new DslParseError('UNKNOWN_ACTOR', `Unknown actor or command "${first}"`, cur.line);
    }
    actorId = resolved;
    cur.next();
  }

  const verb = cur.next().toLowerCase();
  switch (verb) {
    case 'move': {
      const pos = cur.expectPoint();
      return { kind: 'move', actorId, pos };
    }
    case 'focus': {
      const targetId = cur.expectTarget();
      return { kind: 'focus', actorId, targetId };
    }
    case 'flank': {
      const targetId = cur.expectTarget();
      return { kind: 'flank', actorId, targetId };
    }
    case 'kite':
    case 'kit': {
      const targetId = cur.expectTarget();
      const gap = cur.expectDistance();
      return { kind: 'kite', actorId, targetId, gap };
    }
    case 'hold':
      return { kind: 'hold', actorId };
    case 'stop':
      return { kind: 'stop', actorId };
    case 'tactic': {
      if (!allowCancel) {
        throw new DslParseError('SYNTAX_ERROR', 'tactic cannot be queued', cur.line);
      }
      const tacticId = cur.next();
      return { kind: 'set_tactic', actorId, tacticId };
    }
    case 'channel': {
      const slot = cur.expectSlot();
      // Validate that this actor's slot is actually an aegis channel skill
      const spawn = cur.ctx.scenario.allies.find((a) => a.id === actorId);
      if (spawn) {
        const uCfg = cur.ctx.tuning.units[spawn.unit];
        const sCfg = cur.ctx.tuning.skills[uCfg.skills[slot]];
        if (!sCfg || sCfg.kind !== 'aegis') {
          throw new DslParseError(
            'NOT_CHANNEL',
            `Skill ${slot} on "${actorId}" is not a channel aura skill`,
            cur.line
          );
        }
      }
      if (!cur.eof()) {
        const pos = cur.expectPoint();
        return { kind: 'cast', actorId, slot, target: { kind: 'point', pos } };
      }
      return { kind: 'cast', actorId, slot, target: { kind: 'self' } };
    }
    case 'cast': {
      const slot = cur.expectSlot();
      const waveSpawns = (cur.ctx.scenario.waves ?? []).flatMap((w) => w.spawns);
      const spawn =
        cur.ctx.scenario.allies.find((a) => a.id === actorId) ??
        cur.ctx.scenario.enemies.find((e) => e.id === actorId) ??
        waveSpawns.find((w) => w.id === actorId);
      const uCfg = spawn ? cur.ctx.tuning.units[spawn.unit] : undefined;
      const skill = uCfg ? cur.ctx.tuning.skills[uCfg.skills[slot]] : undefined;

      if (cur.eof()) {
        return { kind: 'cast', actorId, slot, target: { kind: 'self' } };
      }

      // Parse syntactically valid target alternatives before skill-specific target checks (F-41)
      const nextTok = cur.peek()!;
      if (nextTok.toLowerCase() === 'self') {
        cur.next();
        return { kind: 'cast', actorId, slot, target: { kind: 'self' } };
      }
      if (nextTok.startsWith('@')) {
        const pos = cur.expectPoint();
        return { kind: 'cast', actorId, slot, target: { kind: 'point', pos } };
      }
      if (parseMetersToMm(nextTok) !== null && cur.peek(1) !== undefined && parseMetersToMm(cur.peek(1)!) !== null) {
        const pos = cur.expectPoint();
        return { kind: 'cast', actorId, slot, target: { kind: 'point', pos } };
      }
      if (skill && (skill.target === 'point' || skill.target === 'direction')) {
        // Allow aiming a point/direction skill at a living unit alias (resolves to its current position)
        const resolvedUnitId = resolveUnitAlias(nextTok, cur.ctx.scenario, cur.ctx.tuning);
        if (resolvedUnitId && cur.peek(1) === undefined) {
          if (cur.ctx.getUnitPosition) {
            const livePos = cur.ctx.getUnitPosition(resolvedUnitId);
            if (!livePos) {
              throw new DslParseError(
                'INVALID_POINT',
                `Target unit "${nextTok}" (${resolvedUnitId}) is not alive on the battlefield; supply "x z", "@anchor", or a living unit alias`,
                cur.line
              );
            }
            cur.next();
            return { kind: 'cast', actorId, slot, target: { kind: 'point', pos: livePos } };
          }
          // Static parse fallback when getUnitPosition is unavailable: use spawn coordinates if present
          const tgtSpawn =
            cur.ctx.scenario.enemies.find((e) => e.id === resolvedUnitId) ??
            cur.ctx.scenario.allies.find((a) => a.id === resolvedUnitId) ??
            waveSpawns.find((w) => w.id === resolvedUnitId);
          if (tgtSpawn) {
            cur.next();
            return { kind: 'cast', actorId, slot, target: { kind: 'point', pos: { x: tgtSpawn.x, z: tgtSpawn.z } } };
          }
        }
        if (parseMetersToMm(nextTok) === null) {
          throw new DslParseError(
            'INVALID_POINT',
            `Invalid point target "${nextTok}"; expected "x z", "@anchor", or a living unit alias`,
            cur.line
          );
        }
        const pos = cur.expectPoint();
        return { kind: 'cast', actorId, slot, target: { kind: 'point', pos } };
      }
      const targetId = cur.expectTarget();
      return { kind: 'cast', actorId, slot, target: { kind: 'unit', id: targetId } };
    }
    case 'cancel': {
      if (!allowCancel) {
        throw new DslParseError('SYNTAX_ERROR', 'cancel cannot be used here', cur.line);
      }
      let lane: 'foreground' | 'aura' | 'queue' = 'foreground';
      if (!cur.eof()) {
        const arg = cur.next().toLowerCase();
        if (arg === 'skill') lane = 'foreground';
        else if (arg === 'channel') lane = 'aura';
        else if (arg === 'queue') lane = 'queue';
        else {
          throw new DslParseError('SYNTAX_ERROR', `Invalid cancel target "${arg}"`, cur.line);
        }
      }
      return { kind: 'cancel', actorId, lane };
    }
    default:
      throw new DslParseError('SYNTAX_ERROR', `Unknown action verb "${verb}"`, cur.line);
  }
}

export function parseDslStatement(
  rawLine: string,
  ctx: DslContext,
  lineNum = 1
): DslStatement | null {
  const tokens = tokenizeLine(rawLine, lineNum);
  if (tokens.length === 0) return null;

  const cur = new TokenCursor(tokens, lineNum, ctx);
  const firstLow = cur.peek()!.toLowerCase();

  if (firstLow === 'team_auto' || firstLow === 'auto') {
    cur.next();
    const val = cur.next().toLowerCase();
    if (val !== 'on' && val !== 'off') {
      throw new DslParseError('SYNTAX_ERROR', `Expected "on" or "off" after "${firstLow}", got "${val}"`, lineNum);
    }
    if (!cur.eof()) {
      throw new DslParseError('SYNTAX_ERROR', `Unexpected token "${cur.peek()}"`, lineNum);
    }
    return { kind: 'command', command: { kind: 'set_team_auto', enabled: val === 'on' } };
  }

  if (firstLow === 'select') {
    cur.next();
    const actorId = cur.expectUnit();
    if (!cur.eof()) {
      throw new DslParseError('SYNTAX_ERROR', `Unexpected token "${cur.peek()}"`, lineNum);
    }
    return { kind: 'select', actorId };
  }

  if (firstLow === 'queue') {
    cur.next();
    const inner = parseActionCommand(cur, false);
    if (!cur.eof()) {
      throw new DslParseError('SYNTAX_ERROR', `Unexpected token "${cur.peek()}"`, lineNum);
    }
    if (inner.kind === 'set_team_auto') {
      throw new DslParseError('SYNTAX_ERROR', 'team_auto cannot be queued', lineNum);
    }
    return {
      kind: 'command',
      command: {
        kind: 'queue',
        actorId: inner.actorId,
        command: inner as QueuableCommand,
      },
    };
  }

  if (firstLow === 'preview') {
    cur.next();
    const inner = parseActionCommand(cur, false);
    if (!cur.eof()) {
      throw new DslParseError('SYNTAX_ERROR', `Unexpected token "${cur.peek()}"`, lineNum);
    }
    return { kind: 'preview', command: inner };
  }

  if (firstLow === 'advance') {
    cur.next();
    if (cur.peek()?.toLowerCase() === 'until') {
      cur.next();
      const pred = parseOr(cur, new Set(['max']));
      if (cur.eof() || cur.next().toLowerCase() !== 'max') {
        throw new DslParseError('SYNTAX_ERROR', 'Expected "max <time>" after "advance until <predicate>"', lineNum);
      }
      const ticks = cur.expectTime();
      if (!cur.eof()) {
        throw new DslParseError('SYNTAX_ERROR', `Unexpected token "${cur.peek()}"`, lineNum);
      }
      return { kind: 'advance', ticks, until: pred };
    }
    const ticks = cur.expectTime();
    let until: PredicateAst | null = null;
    if (!cur.eof()) {
      if (cur.next().toLowerCase() !== 'until') {
        throw new DslParseError('SYNTAX_ERROR', 'Expected "until <predicate>"', lineNum);
      }
      until = parseOr(cur);
    }
    if (!cur.eof()) {
      throw new DslParseError('SYNTAX_ERROR', `Unexpected token "${cur.peek()}"`, lineNum);
    }
    return { kind: 'advance', ticks, until };
  }

  if (firstLow === 'observe') {
    cur.next();
    let mode: 'compact' | 'json' | 'full' = 'compact';
    if (!cur.eof()) {
      const m = cur.next().toLowerCase();
      if (m !== 'compact' && m !== 'json' && m !== 'full') {
        throw new DslParseError('SYNTAX_ERROR', `Invalid observe mode "${m}"`, lineNum);
      }
      mode = m;
    }
    if (!cur.eof()) {
      throw new DslParseError('SYNTAX_ERROR', `Unexpected token "${cur.peek()}"`, lineNum);
    }
    return { kind: 'observe', mode };
  }

  if (firstLow === 'assert') {
    cur.next();
    const raw = cur.tokens.slice(cur.pos).join(' ');
    const pred = parseOr(cur);
    if (!cur.eof()) {
      throw new DslParseError('SYNTAX_ERROR', `Unexpected token "${cur.peek()}"`, lineNum);
    }
    return { kind: 'assert', predicate: pred, raw };
  }

  if (firstLow === 'autopause') {
    cur.next();
    const sub = cur.next().toLowerCase();
    if (sub === 'add') {
      const raw = cur.tokens.slice(cur.pos).join(' ');
      const pred = parseOr(cur);
      if (!cur.eof()) {
        throw new DslParseError('SYNTAX_ERROR', `Unexpected token "${cur.peek()}"`, lineNum);
      }
      return { kind: 'autopause_add', predicate: pred, raw };
    }
    if (sub === 'remove') {
      const id = cur.expectInt();
      if (!cur.eof()) {
        throw new DslParseError('SYNTAX_ERROR', `Unexpected token "${cur.peek()}"`, lineNum);
      }
      return { kind: 'autopause_remove', id };
    }
    if (sub === 'clear') {
      if (!cur.eof()) throw new DslParseError('SYNTAX_ERROR', `Unexpected token "${cur.peek()}"`, lineNum);
      return { kind: 'autopause_clear' };
    }
    if (sub === 'list') {
      if (!cur.eof()) throw new DslParseError('SYNTAX_ERROR', `Unexpected token "${cur.peek()}"`, lineNum);
      return { kind: 'autopause_list' };
    }
    throw new DslParseError('SYNTAX_ERROR', `Unknown autopause subcommand "${sub}"`, lineNum);
  }

  if (firstLow === 'map') {
    cur.next();
    let resMm = 500;
    if (!cur.eof()) {
      resMm = cur.expectDistance();
      if (resMm <= 0) {
        throw new DslParseError('SYNTAX_ERROR', 'Map resolution must be positive', lineNum);
      }
    }
    if (!cur.eof()) throw new DslParseError('SYNTAX_ERROR', `Unexpected token "${cur.peek()}"`, lineNum);
    return { kind: 'map', resolutionMm: resMm };
  }

  if (firstLow === 'anchors') {
    cur.next();
    if (!cur.eof()) throw new DslParseError('SYNTAX_ERROR', `Unexpected token "${cur.peek()}"`, lineNum);
    return { kind: 'anchors' };
  }

  if (firstLow === 'targets') {
    cur.next();
    if (!cur.eof()) throw new DslParseError('SYNTAX_ERROR', `Unexpected token "${cur.peek()}"`, lineNum);
    return { kind: 'targets' };
  }

  if (firstLow === 'events') {
    cur.next();
    let count: number | null = null;
    if (!cur.eof()) {
      count = cur.expectInt();
      if (count <= 0) throw new DslParseError('SYNTAX_ERROR', 'Event count must be positive', lineNum);
    }
    if (!cur.eof()) throw new DslParseError('SYNTAX_ERROR', `Unexpected token "${cur.peek()}"`, lineNum);
    return { kind: 'events', count };
  }

  if (firstLow === 'objectives') {
    cur.next();
    if (!cur.eof()) throw new DslParseError('SYNTAX_ERROR', `Unexpected token "${cur.peek()}"`, lineNum);
    return { kind: 'objectives' };
  }

  if (firstLow === 'terrain') {
    cur.next();
    if (!cur.eof()) throw new DslParseError('SYNTAX_ERROR', `Unexpected token "${cur.peek()}"`, lineNum);
    return { kind: 'terrain' };
  }

  if (firstLow === 'waves') {
    cur.next();
    if (!cur.eof()) throw new DslParseError('SYNTAX_ERROR', `Unexpected token "${cur.peek()}"`, lineNum);
    return { kind: 'waves' };
  }

  if (firstLow === 'intent') {
    cur.next();
    if (!cur.eof()) throw new DslParseError('SYNTAX_ERROR', `Unexpected token "${cur.peek()}"`, lineNum);
    return { kind: 'intent' };
  }

  if (firstLow === 'loadout') {
    cur.next();
    let unitId: string | null = null;
    if (!cur.eof()) {
      unitId = cur.expectUnit();
    }
    if (!cur.eof()) throw new DslParseError('SYNTAX_ERROR', `Unexpected token "${cur.peek()}"`, lineNum);
    return { kind: 'loadout', unitId };
  }

  if (firstLow === 'forecasts') {
    cur.next();
    if (!cur.eof()) throw new DslParseError('SYNTAX_ERROR', `Unexpected token "${cur.peek()}"`, lineNum);
    return { kind: 'forecasts' };
  }

  if (firstLow === 'reset') {
    cur.next();
    if (!cur.eof()) throw new DslParseError('SYNTAX_ERROR', `Unexpected token "${cur.peek()}"`, lineNum);
    return { kind: 'reset' };
  }

  // Otherwise parse as an action command (order, cast, channel, cancel)
  const cmd = parseActionCommand(cur, true);
  if (!cur.eof()) {
    throw new DslParseError('SYNTAX_ERROR', `Unexpected token "${cur.peek()}"`, lineNum);
  }
  return { kind: 'command', command: cmd };
}
