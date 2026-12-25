import { bodyPenetratesObstacle, isBodyInArena, isPointInArena, pointInObstacleXZ } from './geometry';
import { asciiCompare, distSqBig } from './math';
import {
  DeliveryConfig,
  DeliveryFilter,
  ObstacleConfig,
  ObstacleState,
  Role,
  SkillConfig,
  SkillKind,
  Slot,
  SpawnConfig,
  TargetMode,
  Team,
  TuningConfig,
  UnitConfig,
  ValidationIssue,
} from './types';

const ID_RE = /^[a-z][a-z0-9_]{0,47}$/;

const CANONICAL_ALLY_IDS = ['ally_ren', 'ally_kurumi', 'ally_manami', 'ally_simone'] as const;
const CANONICAL_ALLY_ROLES: Record<(typeof CANONICAL_ALLY_IDS)[number], Role> = {
  ally_ren: 'attacker',
  ally_kurumi: 'defender',
  ally_manami: 'ranged',
  ally_simone: 'support',
};

const ALLY_ROLES = new Set<Role>(['attacker', 'defender', 'ranged', 'support']);
const ENEMY_ROLES = new Set<Role>(['sentinel', 'mortar', 'hound']);

interface DeliveryContract {
  type: DeliveryConfig['type'];
  filter?: DeliveryFilter;
  support?: boolean;
  lungePulse4?: boolean;
}

const ROLE_SKILL_CONTRACT: Record<
  Role,
  Record<
    Slot,
    {
      kind: SkillKind;
      target: TargetMode;
      trajectory: 'ground' | 'direct' | 'arc' | 'none';
      delivery: DeliveryContract;
    }
  >
> = {
  attacker: {
    Q: { kind: 'positionalMelee', target: 'enemy', trajectory: 'ground', delivery: { type: 'lunge', lungePulse4: true } },
    E: { kind: 'dash', target: 'point', trajectory: 'none', delivery: { type: 'dash' } },
  },
  defender: {
    Q: { kind: 'aegis', target: 'point', trajectory: 'ground', delivery: { type: 'aegis' } },
    E: { kind: 'interrupt', target: 'enemy', trajectory: 'ground', delivery: { type: 'lunge', lungePulse4: true } },
  },
  ranged: {
    Q: { kind: 'damage', target: 'enemy', trajectory: 'direct', delivery: { type: 'direct', filter: 'all_bodies' } },
    E: { kind: 'area', target: 'point', trajectory: 'arc', delivery: { type: 'arc' } },
  },
  support: {
    Q: { kind: 'heal', target: 'ally', trajectory: 'direct', delivery: { type: 'direct', filter: 'ally_only', support: true } },
    E: { kind: 'vulnerability', target: 'enemy', trajectory: 'direct', delivery: { type: 'direct', filter: 'enemy_only', support: true } },
  },
  sentinel: {
    Q: { kind: 'cone', target: 'direction', trajectory: 'ground', delivery: { type: 'wave' } },
    E: { kind: 'selfArea', target: 'self', trajectory: 'ground', delivery: { type: 'wave' } },
  },
  mortar: {
    Q: { kind: 'area', target: 'point', trajectory: 'arc', delivery: { type: 'arc' } },
    E: { kind: 'area', target: 'point', trajectory: 'arc', delivery: { type: 'arc' } },
  },
  hound: {
    Q: { kind: 'dash', target: 'point', trajectory: 'ground', delivery: { type: 'dash' } },
    E: { kind: 'damage', target: 'enemy', trajectory: 'ground', delivery: { type: 'lunge', lungePulse4: true } },
  },
};

const ROLE_AUTO_CONTRACT: Record<
  Role,
  { visual: 'slash' | 'shot'; trajectory: 'ground' | 'direct'; delivery: DeliveryContract }
> = {
  attacker: { visual: 'slash', trajectory: 'ground', delivery: { type: 'swing' } },
  defender: { visual: 'slash', trajectory: 'ground', delivery: { type: 'swing' } },
  ranged: { visual: 'shot', trajectory: 'direct', delivery: { type: 'direct', filter: 'all_bodies' } },
  support: { visual: 'shot', trajectory: 'direct', delivery: { type: 'direct', filter: 'all_bodies' } },
  sentinel: { visual: 'slash', trajectory: 'ground', delivery: { type: 'swing' } },
  mortar: { visual: 'shot', trajectory: 'direct', delivery: { type: 'direct', filter: 'all_bodies' } },
  hound: { visual: 'slash', trajectory: 'ground', delivery: { type: 'swing' } },
};

const CANONICAL_SKILL_OWNERSHIP: Record<string, { role: Role; slot: Slot }> = {
  ren_back_melee: { role: 'attacker', slot: 'Q' },
  ren_dash_attack: { role: 'attacker', slot: 'E' },
  kurumi_aegis: { role: 'defender', slot: 'Q' },
  kurumi_interrupt: { role: 'defender', slot: 'E' },
  manami_ranged: { role: 'ranged', slot: 'Q' },
  manami_barrage: { role: 'ranged', slot: 'E' },
  simone_heal: { role: 'support', slot: 'Q' },
  simone_vulnerability: { role: 'support', slot: 'E' },
  sentinel_cleave: { role: 'sentinel', slot: 'Q' },
  sentinel_slam: { role: 'sentinel', slot: 'E' },
  mortar_bomb: { role: 'mortar', slot: 'Q' },
  mortar_triple: { role: 'mortar', slot: 'E' },
  hound_dash: { role: 'hound', slot: 'Q' },
  hound_bite: { role: 'hound', slot: 'E' },
};

const SKILL_COMMON_FIELDS = [
  'displayName',
  'kind',
  'target',
  'trajectory',
  'range',
  'energy',
  'cooldownTicks',
  'initialReadyTick',
  'castTicks',
  'channelTicks',
  'recoverTicks',
  'pulseTicks',
  'knockbackMm',
  'castPushbackTicks',
  'delivery',
] as const;

const VALID_DELIVERY_TYPES = new Set<string>(['swing', 'lunge', 'wave', 'direct', 'arc', 'dash', 'aegis']);
const VALID_DELIVERY_FILTERS = new Set<string>(['all_bodies', 'ally_only', 'enemy_only']);
const VALID_TACTIC_PRIORITIES = new Set<string>([
  'nearest',
  'lowest_hp',
  'broken_then_nearest',
  'backline_first',
  'threat_to_allies',
]);
const VALID_TACTIC_POSITIONS = new Set<string>([
  'advance_front',
  'flank_sides',
  'ranged_line',
  'follow_frontline',
  'hold_ground',
]);

const SKILL_KIND_EXTRA_FIELDS: Record<SkillKind, readonly string[]> = {
  positionalMelee: ['damage', 'break', 'flankDamage', 'flankBreak', 'rearDamage', 'rearBreak'],
  dash: ['damage', 'break', 'dashStep', 'maxDisplacement', 'minGap', 'hitRadius'],
  aegis: [
    'pulseRange',
    'shieldRadius',
    'shieldHeight',
    'coneDegrees',
    'reorientEnergy',
    'reorientCooldownTicks',
    'activationThreat',
    'pulseThreat',
    'pulseIntervalTicks',
    'damage',
    'break',
    'obstacleDamage',
    'moveSpeedBps',
    'frontDamageBps',
    'frontBreakBps',
    'blockReduceECooldownTicks',
    'maxAegisCharges',
  ],
  interrupt: ['damage', 'break'],
  damage: ['damage', 'break'],
  area: ['damage', 'break', 'radius', 'obstacleDamage'],
  heal: ['heal'],
  vulnerability: ['durationTicks', 'magnitudeBps'],
  cone: ['damage', 'break', 'coneDegrees', 'effectRange'],
  selfArea: ['damage', 'break', 'radius', 'minVictims'],
};

const SKILL_KIND_OPTIONAL_FIELDS: Partial<Record<SkillKind, readonly string[]>> = {
  positionalMelee: ['rearKnockbackMm', 'rearCastPushbackTicks'],
  interrupt: ['chargeBonusDamage', 'chargeBonusBreak', 'chargeBonusKnockbackMm'],
};

const VALID_SKILL_KINDS = new Set<string>(Object.keys(SKILL_KIND_EXTRA_FIELDS));
const VALID_TARGET_MODES = new Set<string>(['enemy', 'ally', 'point', 'direction', 'self']);
const VALID_TRAJECTORIES = new Set<string>(['ground', 'direct', 'arc', 'none']);

function escapePointer(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}

function joinPointer(base: string, key: string | number): string {
  return `${base}/${escapePointer(String(key))}`;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isValidInt(v: unknown): v is number {
  return (
    typeof v === 'number' &&
    Number.isSafeInteger(v) &&
    !Object.is(v, -0)
  );
}

function isValidLabel(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= 64 && v === v.trim();
}

function sortIssues(issues: ValidationIssue[]): ValidationIssue[] {
  return [...issues].sort((a, b) => {
    const p = asciiCompare(a.path, b.path);
    if (p !== 0) return p;
    return asciiCompare(a.code, b.code);
  });
}

function isExactSafeIntegerLexeme(rawNum: string): boolean {
  const m = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/.exec(rawNum);
  if (!m) return false;
  const neg = m[1] === '-';
  const intPart = m[2];
  const fracPart = m[3] ?? '';
  const exp = m[4] ? Number(m[4]) : 0;
  if (!Number.isSafeInteger(exp)) return false;

  // Reject negative zero (already flagged separately, also non-integer-clean)
  let digits = (intPart + fracPart).replace(/^0+/, '');
  if (digits.length === 0) return !neg;

  // Effective decimal shift after all digits: exp - fracPart.length
  const shift = exp - fracPart.length;
  if (shift < 0) {
    // Check whether all digits after the decimal point are zero
    const keepLen = digits.length + shift;
    if (keepLen <= 0) return false; // non-zero fraction strictly between -1 and 1
    const fracDigits = digits.slice(keepLen);
    if (/[1-9]/.test(fracDigits)) return false;
    digits = digits.slice(0, keepLen);
  } else if (shift > 20) {
    return false; // far exceeds MAX_SAFE_INTEGER
  } else if (shift > 0) {
    digits = digits + '0'.repeat(shift);
  }

  try {
    const val = BigInt(neg ? '-' + digits : digits);
    const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
    return val >= -maxSafe && val <= maxSafe;
  } catch {
    return false;
  }
}

/**
 * Scan raw JSON text for duplicate object keys, negative-zero literals, and
 * non-integer / lossy numeric lexemes before JSON.parse (F-33, F-42).
 */
export function scanRawJsonStrict(rawJson: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  let i = 0;
  const n = rawJson.length;

  const skipWs = (): void => {
    while (i < n) {
      const c = rawJson.charCodeAt(i);
      if (c === 32 || c === 9 || c === 10 || c === 13) i++;
      else break;
    }
  };

  const parseString = (): string | null => {
    if (rawJson[i] !== '"') return null;
    const start = i;
    i++;
    while (i < n) {
      const ch = rawJson[i];
      if (ch === '\\') {
        i += 2;
      } else if (ch === '"') {
        i++;
        try {
          return JSON.parse(rawJson.slice(start, i)) as string;
        } catch {
          return null;
        }
      } else {
        i++;
      }
    }
    return null;
  };

  const parseValue = (ptr: string): boolean => {
    skipWs();
    if (i >= n) return false;
    const ch = rawJson[i];
    if (ch === '{') {
      i++;
      skipWs();
      const seen = new Set<string>();
      if (rawJson[i] === '}') {
        i++;
        return true;
      }
      while (i < n) {
        skipWs();
        const key = parseString();
        if (key === null) return false;
        const childPtr = joinPointer(ptr, key);
        if (seen.has(key)) {
          issues.push({
            path: childPtr,
            code: 'DUPLICATE_KEY',
            message: `Duplicate JSON key "${key}"`,
          });
        } else {
          seen.add(key);
        }
        skipWs();
        if (rawJson[i] !== ':') return false;
        i++;
        if (!parseValue(childPtr)) return false;
        skipWs();
        if (rawJson[i] === ',') {
          i++;
          continue;
        }
        if (rawJson[i] === '}') {
          i++;
          return true;
        }
        return false;
      }
      return false;
    }
    if (ch === '[') {
      i++;
      skipWs();
      if (rawJson[i] === ']') {
        i++;
        return true;
      }
      let idx = 0;
      while (i < n) {
        if (!parseValue(joinPointer(ptr, idx))) return false;
        idx++;
        skipWs();
        if (rawJson[i] === ',') {
          i++;
          continue;
        }
        if (rawJson[i] === ']') {
          i++;
          return true;
        }
        return false;
      }
      return false;
    }
    if (ch === '"') {
      return parseString() !== null;
    }
    if (ch === 't' && rawJson.startsWith('true', i)) {
      i += 4;
      return true;
    }
    if (ch === 'f' && rawJson.startsWith('false', i)) {
      i += 5;
      return true;
    }
    if (ch === 'n' && rawJson.startsWith('null', i)) {
      i += 4;
      return true;
    }
    // Number
    const numMatch = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(rawJson.slice(i));
    if (!numMatch) return false;
    const rawNum = numMatch[0];
    if (/^-0(?:\.0+)?(?:[eE][+-]?[0-9]+)?$/.test(rawNum)) {
      issues.push({
        path: ptr,
        code: 'NEGATIVE_ZERO',
        message: 'Negative zero is not permitted',
      });
    } else if (!isExactSafeIntegerLexeme(rawNum)) {
      issues.push({
        path: ptr,
        code: 'INVALID_INTEGER',
        message: `Numeric literal "${rawNum}" is not an exact safe integer`,
      });
    }
    i += rawNum.length;
    return true;
  };

  const ok = parseValue('');
  skipWs();
  if (!ok || i !== n) {
    issues.push({
      path: '',
      code: 'INVALID_JSON',
      message: 'Malformed JSON document',
    });
  }
  return sortIssues(issues);
}

export function parseStrictJson<T = unknown>(rawJson: string): { value: T | null; issues: ValidationIssue[] } {
  const issues = scanRawJsonStrict(rawJson);
  if (issues.length > 0) {
    return { value: null, issues };
  }
  try {
    return { value: JSON.parse(rawJson) as T, issues: [] };
  } catch (err) {
    return {
      value: null,
      issues: [
        {
          path: '',
          code: 'INVALID_JSON',
          message: err instanceof Error ? err.message : 'Invalid JSON',
        },
      ],
    };
  }
}

function checkAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  required: ReadonlyArray<string>,
  basePath: string,
  issues: ValidationIssue[]
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      issues.push({
        path: joinPointer(basePath, key),
        code: 'UNKNOWN_FIELD',
        message: `Unknown field "${key}"`,
      });
    }
  }
  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(obj, key) || obj[key] === undefined) {
      issues.push({
        path: joinPointer(basePath, key),
        code: 'MISSING_FIELD',
        message: `Missing required field "${key}"`,
      });
    }
  }
}

function checkIntRange(
  val: unknown,
  min: number,
  max: number,
  path: string,
  issues: ValidationIssue[]
): val is number {
  if (typeof val === 'number' && Object.is(val, -0)) {
    issues.push({ path, code: 'NEGATIVE_ZERO', message: 'Negative zero is not permitted' });
    return false;
  }
  if (!isValidInt(val)) {
    issues.push({ path, code: 'INVALID_INTEGER', message: 'Expected a safe integer' });
    return false;
  }
  if (val < min || val > max) {
    issues.push({
      path,
      code: 'OUT_OF_RANGE',
      message: `Expected integer in [${min}, ${max}], got ${val}`,
    });
    return false;
  }
  return true;
}

function validateDeliveryObject(
  val: unknown,
  path: string,
  directGroundHeight: number | null,
  isSupport: boolean,
  issues: ValidationIssue[]
): DeliveryConfig | null {
  if (!isPlainObject(val)) {
    issues.push({ path, code: 'INVALID_TYPE', message: 'delivery must be an object' });
    return null;
  }
  const type = val.type;
  if (typeof type !== 'string' || !VALID_DELIVERY_TYPES.has(type)) {
    issues.push({ path: joinPointer(path, 'type'), code: 'INVALID_ENUM', message: 'Invalid delivery type' });
    return null;
  }

  if (type === 'swing' || type === 'wave') {
    const req = ['type', 'travelTicks', 'activeTicks', 'obstacleDamage'];
    checkAllowedKeys(val, new Set(req), req, path, issues);
    const trOk = checkIntRange(val.travelTicks, 1, 4, joinPointer(path, 'travelTicks'), issues);
    const acOk = checkIntRange(val.activeTicks, 1, 4, joinPointer(path, 'activeTicks'), issues);
    if (trOk && acOk && (val.travelTicks as number) + (val.activeTicks as number) > 5) {
      issues.push({
        path,
        code: 'INVALID_ZONE_TIMING',
        message: 'travelTicks + activeTicks must be <= 5',
      });
    }
    checkIntRange(val.obstacleDamage, 1, 1000, joinPointer(path, 'obstacleDamage'), issues);
  } else if (type === 'lunge') {
    const req = ['type', 'stepMm', 'travelTicks', 'activeTicks', 'obstacleDamage'];
    checkAllowedKeys(val, new Set(req), req, path, issues);
    checkIntRange(val.stepMm, 1, 10000, joinPointer(path, 'stepMm'), issues);
    const trOk = checkIntRange(val.travelTicks, 1, 4, joinPointer(path, 'travelTicks'), issues);
    const acOk = checkIntRange(val.activeTicks, 1, 4, joinPointer(path, 'activeTicks'), issues);
    if (trOk && acOk && (val.travelTicks as number) + (val.activeTicks as number) > 5) {
      issues.push({
        path,
        code: 'INVALID_ZONE_TIMING',
        message: 'travelTicks + activeTicks must be <= 5',
      });
    }
    checkIntRange(val.obstacleDamage, 1, 1000, joinPointer(path, 'obstacleDamage'), issues);
  } else if (type === 'direct') {
    const req = ['type', 'speedMmPerTick', 'radius', 'filter', 'splashRadius', 'obstacleDamage'];
    checkAllowedKeys(val, new Set(req), req, path, issues);
    checkIntRange(val.speedMmPerTick, 1, 10000, joinPointer(path, 'speedMmPerTick'), issues);
    const rOk = checkIntRange(val.radius, 1, 500, joinPointer(path, 'radius'), issues);
    if (rOk && directGroundHeight !== null && (val.radius as number) >= directGroundHeight) {
      issues.push({
        path: joinPointer(path, 'radius'),
        code: 'OUT_OF_RANGE',
        message: `direct radius must be < directGroundHeight (${directGroundHeight})`,
      });
    }
    if (typeof val.filter !== 'string' || !VALID_DELIVERY_FILTERS.has(val.filter)) {
      issues.push({ path: joinPointer(path, 'filter'), code: 'INVALID_ENUM', message: 'Invalid delivery filter' });
    }
    const sOk = checkIntRange(val.splashRadius, 1, 5000, joinPointer(path, 'splashRadius'), issues);
    if (rOk && sOk && (val.splashRadius as number) < (val.radius as number)) {
      issues.push({
        path: joinPointer(path, 'splashRadius'),
        code: 'OUT_OF_RANGE',
        message: 'splashRadius must be >= radius',
      });
    }
    if (isSupport) {
      checkIntRange(val.obstacleDamage, 0, 0, joinPointer(path, 'obstacleDamage'), issues);
    } else {
      checkIntRange(val.obstacleDamage, 1, 1000, joinPointer(path, 'obstacleDamage'), issues);
    }
  } else if (type === 'arc') {
    const req = ['type', 'speedMmPerTick'];
    checkAllowedKeys(val, new Set(req), req, path, issues);
    checkIntRange(val.speedMmPerTick, 1, 10000, joinPointer(path, 'speedMmPerTick'), issues);
  } else if (type === 'dash' || type === 'aegis') {
    const req = ['type'];
    checkAllowedKeys(val, new Set(req), req, path, issues);
  }

  return val as unknown as DeliveryConfig;
}

export function validateTuning(raw: unknown, rawJsonText?: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (rawJsonText !== undefined) {
    const rawIssues = scanRawJsonStrict(rawJsonText);
    if (rawIssues.length > 0) return rawIssues;
  }
  if (!isPlainObject(raw)) {
    return [{ path: '', code: 'INVALID_TYPE', message: 'Tuning root must be an object' }];
  }

  const rootRequired = ['schemaVersion', 'ruleset', 'constants', 'tactics', 'units', 'skills'];
  checkAllowedKeys(raw, new Set(rootRequired), rootRequired, '', issues);

  if (raw.schemaVersion !== 5) {
    issues.push({ path: '/schemaVersion', code: 'INVALID_VERSION', message: 'schemaVersion must be 5' });
  }
  if (raw.ruleset !== 'tactical-v5') {
    issues.push({ path: '/ruleset', code: 'INVALID_RULESET', message: 'ruleset must be "tactical-v5"' });
  }

  // Validate constants
  const constKeys = [
    'tickHz',
    'headingScale',
    'navigationClearance',
    'movementFailureTicks',
    'kiteTolerance',
    'energyRegenInterval',
    'energyRegenAmount',
    'brokenDurationTicks',
    'brokenDamageBps',
    'breakDecayDelayTicks',
    'breakDecayIntervalTicks',
    'breakDecayRateBps',
    'coverDamageBps',
    'directGroundHeight',
    'arcHeight',
    'healThreatDivisor',
    'maxQueue',
    'baseWeight',
    'brokenKnockbackBps',
    'knockbackDrThresholdMm',
    'knockbackDrWindowTicks',
    'wallSlamMinRawKbMm',
    'wallSlamMinStoppedMm',
    'wallSlamDamageBase',
    'wallSlamBreakBase',
    'wallSlamObstacleDamage',
    'castPushbackCapBps',
    'relentlessAdvanceTicks',
    'relentlessAdvanceSpeedBps',
    'relentlessAdvanceKbBps',
  ];
  let directGroundHeight: number | null = null;
  if (!isPlainObject(raw.constants)) {
    issues.push({ path: '/constants', code: 'INVALID_TYPE', message: 'constants must be an object' });
  } else {
    const c = raw.constants;
    checkAllowedKeys(c, new Set(constKeys), constKeys, '/constants', issues);
    if (c.tickHz !== 10) {
      issues.push({ path: '/constants/tickHz', code: 'INVALID_CONSTANT', message: 'tickHz must be 10' });
    }
    if (c.headingScale !== 10000) {
      issues.push({
        path: '/constants/headingScale',
        code: 'INVALID_CONSTANT',
        message: 'headingScale must be 10000',
      });
    }
    checkIntRange(c.navigationClearance, 1, 200, '/constants/navigationClearance', issues);
    checkIntRange(c.movementFailureTicks, 1, 100, '/constants/movementFailureTicks', issues);
    checkIntRange(c.kiteTolerance, 0, 100000, '/constants/kiteTolerance', issues);
    checkIntRange(c.energyRegenInterval, 1, 6000, '/constants/energyRegenInterval', issues);
    checkIntRange(c.energyRegenAmount, 1, 1000, '/constants/energyRegenAmount', issues);
    checkIntRange(c.brokenDurationTicks, 1, 6000, '/constants/brokenDurationTicks', issues);
    checkIntRange(c.brokenDamageBps, 1, 50000, '/constants/brokenDamageBps', issues);
    checkIntRange(c.breakDecayDelayTicks, 0, 6000, '/constants/breakDecayDelayTicks', issues);
    checkIntRange(c.breakDecayIntervalTicks, 1, 6000, '/constants/breakDecayIntervalTicks', issues);
    checkIntRange(c.breakDecayRateBps, 0, 10000, '/constants/breakDecayRateBps', issues);
    checkIntRange(c.coverDamageBps, 1, 50000, '/constants/coverDamageBps', issues);
    if (checkIntRange(c.directGroundHeight, 0, 20000, '/constants/directGroundHeight', issues)) {
      directGroundHeight = c.directGroundHeight as number;
    }
    checkIntRange(c.arcHeight, 1, 20000, '/constants/arcHeight', issues);
    checkIntRange(c.healThreatDivisor, 1, 1000, '/constants/healThreatDivisor', issues);
    checkIntRange(c.maxQueue, 1, 32, '/constants/maxQueue', issues);
    checkIntRange(c.baseWeight, 1, 1000, '/constants/baseWeight', issues);
    checkIntRange(c.brokenKnockbackBps, 10000, 50000, '/constants/brokenKnockbackBps', issues);
    checkIntRange(c.knockbackDrThresholdMm, 1, 5000, '/constants/knockbackDrThresholdMm', issues);
    checkIntRange(c.knockbackDrWindowTicks, 1, 600, '/constants/knockbackDrWindowTicks', issues);
    checkIntRange(c.wallSlamMinRawKbMm, 1, 5000, '/constants/wallSlamMinRawKbMm', issues);
    checkIntRange(c.wallSlamMinStoppedMm, 1, 5000, '/constants/wallSlamMinStoppedMm', issues);
    checkIntRange(c.wallSlamDamageBase, 0, 1000, '/constants/wallSlamDamageBase', issues);
    checkIntRange(c.wallSlamBreakBase, 0, 1000, '/constants/wallSlamBreakBase', issues);
    checkIntRange(c.wallSlamObstacleDamage, 0, 1000, '/constants/wallSlamObstacleDamage', issues);
    checkIntRange(c.castPushbackCapBps, 0, 10000, '/constants/castPushbackCapBps', issues);
    checkIntRange(c.relentlessAdvanceTicks, 1, 600, '/constants/relentlessAdvanceTicks', issues);
    checkIntRange(c.relentlessAdvanceSpeedBps, 10000, 30000, '/constants/relentlessAdvanceSpeedBps', issues);
    checkIntRange(c.relentlessAdvanceKbBps, 0, 10000, '/constants/relentlessAdvanceKbBps', issues);
  }

  // Validate tactics
  const validTacticIds = new Set<string>();
  const tacticReq = [
    'displayName',
    'description',
    'decisionIntervalTicks',
    'positionMode',
    'preferredGapMm',
    'targetPriority',
    'useQ',
    'useE',
    'qMinEnergy',
    'eMinEnergy',
    'healHpThresholdBps',
    'interruptOnlyOnCast',
    'dodgeTelegraphs',
  ];
  if (!isPlainObject(raw.tactics)) {
    issues.push({ path: '/tactics', code: 'INVALID_TYPE', message: 'tactics must be an object' });
  } else {
    const tEntries = Object.entries(raw.tactics);
    if (tEntries.length === 0) {
      issues.push({ path: '/tactics', code: 'EMPTY_TACTICS', message: 'At least one tactic profile is required' });
    }
    for (const [tid, tVal] of tEntries) {
      const tp = joinPointer('/tactics', tid);
      if (!ID_RE.test(tid)) {
        issues.push({ path: tp, code: 'INVALID_ID', message: `Invalid tactic id "${tid}"` });
      }
      if (!isPlainObject(tVal)) {
        issues.push({ path: tp, code: 'INVALID_TYPE', message: 'Tactic must be an object' });
        continue;
      }
      checkAllowedKeys(tVal, new Set(tacticReq), tacticReq, tp, issues);
      if (!isValidLabel(tVal.displayName)) {
        issues.push({ path: joinPointer(tp, 'displayName'), code: 'INVALID_LABEL', message: 'Invalid tactic displayName' });
      }
      if (typeof tVal.description !== 'string' || tVal.description.length === 0 || tVal.description.length > 200) {
        issues.push({ path: joinPointer(tp, 'description'), code: 'INVALID_LABEL', message: 'Invalid tactic description' });
      }
      checkIntRange(tVal.decisionIntervalTicks, 5, 40, joinPointer(tp, 'decisionIntervalTicks'), issues);
      if (typeof tVal.positionMode !== 'string' || !VALID_TACTIC_POSITIONS.has(tVal.positionMode)) {
        issues.push({ path: joinPointer(tp, 'positionMode'), code: 'INVALID_ENUM', message: 'Invalid positionMode' });
      }
      checkIntRange(tVal.preferredGapMm, 0, 12000, joinPointer(tp, 'preferredGapMm'), issues);
      if (typeof tVal.targetPriority !== 'string' || !VALID_TACTIC_PRIORITIES.has(tVal.targetPriority)) {
        issues.push({ path: joinPointer(tp, 'targetPriority'), code: 'INVALID_ENUM', message: 'Invalid targetPriority' });
      }
      for (const bKey of ['useQ', 'useE', 'interruptOnlyOnCast', 'dodgeTelegraphs'] as const) {
        if (typeof tVal[bKey] !== 'boolean') {
          issues.push({ path: joinPointer(tp, bKey), code: 'INVALID_TYPE', message: `${bKey} must be a boolean` });
        }
      }
      checkIntRange(tVal.qMinEnergy, 0, 100, joinPointer(tp, 'qMinEnergy'), issues);
      checkIntRange(tVal.eMinEnergy, 0, 100, joinPointer(tp, 'eMinEnergy'), issues);
      checkIntRange(tVal.healHpThresholdBps, 0, 10000, joinPointer(tp, 'healHpThresholdBps'), issues);
      validTacticIds.add(tid);
    }
  }

  // Validate skills first so unit cross-checks have typed skill metadata
  const validSkills = new Map<string, SkillConfig>();
  if (!isPlainObject(raw.skills)) {
    issues.push({ path: '/skills', code: 'INVALID_TYPE', message: 'skills must be an object' });
  } else {
    for (const [skillId, skillVal] of Object.entries(raw.skills)) {
      const sp = joinPointer('/skills', skillId);
      if (!ID_RE.test(skillId)) {
        issues.push({ path: sp, code: 'INVALID_ID', message: `Invalid skill id "${skillId}"` });
      }
      if (!isPlainObject(skillVal)) {
        issues.push({ path: sp, code: 'INVALID_TYPE', message: 'Skill must be an object' });
        continue;
      }
      const kind = skillVal.kind;
      if (typeof kind !== 'string' || !VALID_SKILL_KINDS.has(kind)) {
        issues.push({ path: joinPointer(sp, 'kind'), code: 'INVALID_ENUM', message: `Invalid skill kind` });
        continue;
      }
      const skillKind = kind as SkillKind;
      const requiredFields = [...SKILL_COMMON_FIELDS, ...SKILL_KIND_EXTRA_FIELDS[skillKind]];
      const optionalFields = SKILL_KIND_OPTIONAL_FIELDS[skillKind] ?? [];
      checkAllowedKeys(skillVal, new Set([...requiredFields, ...optionalFields]), requiredFields, sp, issues);

      if (!isValidLabel(skillVal.displayName)) {
        issues.push({ path: joinPointer(sp, 'displayName'), code: 'INVALID_LABEL', message: 'Invalid displayName' });
      }
      if (typeof skillVal.target !== 'string' || !VALID_TARGET_MODES.has(skillVal.target)) {
        issues.push({ path: joinPointer(sp, 'target'), code: 'INVALID_ENUM', message: 'Invalid target mode' });
      }
      if (typeof skillVal.trajectory !== 'string' || !VALID_TRAJECTORIES.has(skillVal.trajectory)) {
        issues.push({ path: joinPointer(sp, 'trajectory'), code: 'INVALID_ENUM', message: 'Invalid trajectory' });
      }

      checkIntRange(skillVal.range, 0, 100000, joinPointer(sp, 'range'), issues);
      checkIntRange(skillVal.energy, 0, 100000, joinPointer(sp, 'energy'), issues);
      checkIntRange(skillVal.cooldownTicks, 1, 6000, joinPointer(sp, 'cooldownTicks'), issues);
      checkIntRange(skillVal.initialReadyTick, 0, 6000, joinPointer(sp, 'initialReadyTick'), issues);
      checkIntRange(skillVal.castTicks, 0, 600, joinPointer(sp, 'castTicks'), issues);
      checkIntRange(skillVal.recoverTicks, 0, 600, joinPointer(sp, 'recoverTicks'), issues);
      checkIntRange(skillVal.knockbackMm, 0, 1500, joinPointer(sp, 'knockbackMm'), issues);
      checkIntRange(skillVal.castPushbackTicks, 0, 30, joinPointer(sp, 'castPushbackTicks'), issues);

      // channelTicks rules
      if (skillKind === 'aegis') {
        if (skillVal.castTicks !== 0) {
          issues.push({
            path: joinPointer(sp, 'castTicks'),
            code: 'INVALID_AEGIS_TIMING',
            message: 'Aegis castTicks must be 0',
          });
        }
        if (skillVal.recoverTicks !== 0) {
          issues.push({
            path: joinPointer(sp, 'recoverTicks'),
            code: 'INVALID_AEGIS_TIMING',
            message: 'Aegis recoverTicks must be 0',
          });
        }
        checkIntRange(skillVal.channelTicks, 1, 600, joinPointer(sp, 'channelTicks'), issues);
      } else {
        if (skillVal.channelTicks === null) {
          issues.push({
            path: joinPointer(sp, 'channelTicks'),
            code: 'INVALID_NULL',
            message: 'Finite skills cannot have null channelTicks',
          });
        } else {
          checkIntRange(skillVal.channelTicks, 1, 600, joinPointer(sp, 'channelTicks'), issues);
        }
      }

      // pulseTicks rules
      if (!Array.isArray(skillVal.pulseTicks)) {
        issues.push({ path: joinPointer(sp, 'pulseTicks'), code: 'INVALID_TYPE', message: 'pulseTicks must be an array' });
      } else {
        const pulses = skillVal.pulseTicks;
        if (skillKind === 'aegis' || skillKind === 'dash') {
          if (pulses.length !== 0) {
            issues.push({
              path: joinPointer(sp, 'pulseTicks'),
              code: 'INVALID_PULSES',
              message: `${skillKind} skills must have an empty pulseTicks array`,
            });
          }
        } else {
          if (pulses.length === 0) {
            issues.push({
              path: joinPointer(sp, 'pulseTicks'),
              code: 'INVALID_PULSES',
              message: 'Non-dash finite skills require at least one pulse tick',
            });
          }
          let prev = 0;
          const chMax = isValidInt(skillVal.channelTicks) ? skillVal.channelTicks : 0;
          for (let idx = 0; idx < pulses.length; idx++) {
            const pv = pulses[idx];
            const pp = joinPointer(joinPointer(sp, 'pulseTicks'), idx);
            if (!isValidInt(pv) || pv < 1 || (chMax > 0 && pv > chMax)) {
              issues.push({
                path: pp,
                code: 'INVALID_PULSE_TICK',
                message: `Pulse tick must be an integer in [1, ${chMax}]`,
              });
            } else if (pv <= prev) {
              issues.push({
                path: pp,
                code: 'INVALID_PULSE_ORDER',
                message: 'pulseTicks must be strictly increasing and unique',
              });
            } else {
              prev = pv;
            }
          }
        }
      }

      // Kind-specific numeric domains
      if (skillKind === 'positionalMelee') {
        checkIntRange(skillVal.damage, 1, 100000, joinPointer(sp, 'damage'), issues);
        checkIntRange(skillVal.break, 0, 100000, joinPointer(sp, 'break'), issues);
        checkIntRange(skillVal.flankDamage, 1, 100000, joinPointer(sp, 'flankDamage'), issues);
        checkIntRange(skillVal.flankBreak, 0, 100000, joinPointer(sp, 'flankBreak'), issues);
        checkIntRange(skillVal.rearDamage, 1, 100000, joinPointer(sp, 'rearDamage'), issues);
        checkIntRange(skillVal.rearBreak, 0, 100000, joinPointer(sp, 'rearBreak'), issues);
        if (skillVal.rearKnockbackMm !== undefined) {
          checkIntRange(skillVal.rearKnockbackMm, 0, 1500, joinPointer(sp, 'rearKnockbackMm'), issues);
        }
        if (skillVal.rearCastPushbackTicks !== undefined) {
          checkIntRange(skillVal.rearCastPushbackTicks, 0, 30, joinPointer(sp, 'rearCastPushbackTicks'), issues);
        }
      } else if (skillKind === 'dash') {
        checkIntRange(skillVal.damage, 1, 100000, joinPointer(sp, 'damage'), issues);
        checkIntRange(skillVal.break, 0, 100000, joinPointer(sp, 'break'), issues);
        checkIntRange(skillVal.dashStep, 1, 2000, joinPointer(sp, 'dashStep'), issues);
        checkIntRange(skillVal.maxDisplacement, 1, 100000, joinPointer(sp, 'maxDisplacement'), issues);
        checkIntRange(skillVal.minGap, 0, 100000, joinPointer(sp, 'minGap'), issues);
        checkIntRange(skillVal.hitRadius, 0, 100000, joinPointer(sp, 'hitRadius'), issues);
        if (
          isValidInt(skillVal.dashStep) &&
          isValidInt(skillVal.channelTicks) &&
          isValidInt(skillVal.maxDisplacement) &&
          skillVal.dashStep * skillVal.channelTicks < skillVal.maxDisplacement
        ) {
          issues.push({
            path: joinPointer(sp, 'maxDisplacement'),
            code: 'DASH_UNREACHABLE',
            message: 'dashStep * channelTicks must be >= maxDisplacement',
          });
        }
        if (
          isValidInt(skillVal.minGap) &&
          isValidInt(skillVal.range) &&
          skillVal.minGap > skillVal.range
        ) {
          issues.push({
            path: joinPointer(sp, 'minGap'),
            code: 'INVALID_MIN_GAP',
            message: 'minGap must be <= range',
          });
        }
      } else if (skillKind === 'aegis') {
        checkIntRange(skillVal.pulseRange, 1, 100000, joinPointer(sp, 'pulseRange'), issues);
        checkIntRange(skillVal.shieldRadius, 200, 5000, joinPointer(sp, 'shieldRadius'), issues);
        checkIntRange(skillVal.shieldHeight, 200, 5000, joinPointer(sp, 'shieldHeight'), issues);
        if (skillVal.coneDegrees !== 120) {
          issues.push({
            path: joinPointer(sp, 'coneDegrees'),
            code: 'INVALID_CONE_ANGLE',
            message: 'Aegis coneDegrees must be 120',
          });
        }
        checkIntRange(skillVal.reorientEnergy, 0, 1000, joinPointer(sp, 'reorientEnergy'), issues);
        checkIntRange(skillVal.reorientCooldownTicks, 1, 600, joinPointer(sp, 'reorientCooldownTicks'), issues);
        checkIntRange(skillVal.activationThreat, 1, 100000, joinPointer(sp, 'activationThreat'), issues);
        checkIntRange(skillVal.pulseThreat, 1, 100000, joinPointer(sp, 'pulseThreat'), issues);
        checkIntRange(skillVal.pulseIntervalTicks, 1, 6000, joinPointer(sp, 'pulseIntervalTicks'), issues);
        checkIntRange(skillVal.damage, 0, 100000, joinPointer(sp, 'damage'), issues);
        checkIntRange(skillVal.break, 0, 100000, joinPointer(sp, 'break'), issues);
        checkIntRange(skillVal.obstacleDamage, 0, 100000, joinPointer(sp, 'obstacleDamage'), issues);
        checkIntRange(skillVal.moveSpeedBps, 0, 10000, joinPointer(sp, 'moveSpeedBps'), issues);
        checkIntRange(skillVal.frontDamageBps, 0, 10000, joinPointer(sp, 'frontDamageBps'), issues);
        checkIntRange(skillVal.frontBreakBps, 0, 10000, joinPointer(sp, 'frontBreakBps'), issues);
        checkIntRange(skillVal.blockReduceECooldownTicks, 0, 600, joinPointer(sp, 'blockReduceECooldownTicks'), issues);
        checkIntRange(skillVal.maxAegisCharges, 1, 10, joinPointer(sp, 'maxAegisCharges'), issues);
      } else if (skillKind === 'interrupt' || skillKind === 'damage') {
        checkIntRange(skillVal.damage, 1, 100000, joinPointer(sp, 'damage'), issues);
        checkIntRange(skillVal.break, 0, 100000, joinPointer(sp, 'break'), issues);
        if (skillKind === 'interrupt') {
          if (skillVal.chargeBonusDamage !== undefined) {
            checkIntRange(skillVal.chargeBonusDamage, 0, 1000, joinPointer(sp, 'chargeBonusDamage'), issues);
          }
          if (skillVal.chargeBonusBreak !== undefined) {
            checkIntRange(skillVal.chargeBonusBreak, 0, 1000, joinPointer(sp, 'chargeBonusBreak'), issues);
          }
          if (skillVal.chargeBonusKnockbackMm !== undefined) {
            checkIntRange(skillVal.chargeBonusKnockbackMm, 0, 1000, joinPointer(sp, 'chargeBonusKnockbackMm'), issues);
          }
        }
      } else if (skillKind === 'area') {
        checkIntRange(skillVal.damage, 1, 100000, joinPointer(sp, 'damage'), issues);
        checkIntRange(skillVal.break, 0, 100000, joinPointer(sp, 'break'), issues);
        checkIntRange(skillVal.radius, 0, 100000, joinPointer(sp, 'radius'), issues);
        checkIntRange(skillVal.obstacleDamage, 0, 100000, joinPointer(sp, 'obstacleDamage'), issues);
      } else if (skillKind === 'heal') {
        checkIntRange(skillVal.heal, 1, 100000, joinPointer(sp, 'heal'), issues);
      } else if (skillKind === 'vulnerability') {
        checkIntRange(skillVal.durationTicks, 1, 6000, joinPointer(sp, 'durationTicks'), issues);
        checkIntRange(skillVal.magnitudeBps, 1, 50000, joinPointer(sp, 'magnitudeBps'), issues);
      } else if (skillKind === 'cone') {
        checkIntRange(skillVal.damage, 1, 100000, joinPointer(sp, 'damage'), issues);
        checkIntRange(skillVal.break, 0, 100000, joinPointer(sp, 'break'), issues);
        if (skillVal.coneDegrees !== 90) {
          issues.push({
            path: joinPointer(sp, 'coneDegrees'),
            code: 'INVALID_CONE_ANGLE',
            message: 'coneDegrees must be 90',
          });
        }
        checkIntRange(skillVal.effectRange, 0, 100000, joinPointer(sp, 'effectRange'), issues);
      } else if (skillKind === 'selfArea') {
        checkIntRange(skillVal.damage, 1, 100000, joinPointer(sp, 'damage'), issues);
        checkIntRange(skillVal.break, 0, 100000, joinPointer(sp, 'break'), issues);
        checkIntRange(skillVal.radius, 0, 100000, joinPointer(sp, 'radius'), issues);
        checkIntRange(skillVal.minVictims, 1, 12, joinPointer(sp, 'minVictims'), issues);
      }

      const isSupportSkill = skillKind === 'heal' || skillKind === 'vulnerability';
      const del = validateDeliveryObject(
        skillVal.delivery,
        joinPointer(sp, 'delivery'),
        directGroundHeight,
        isSupportSkill,
        issues
      );
      if (del && del.type === 'lunge') {
        if (!Array.isArray(skillVal.pulseTicks) || skillVal.pulseTicks.length !== 1 || skillVal.pulseTicks[0] !== 4) {
          issues.push({
            path: joinPointer(sp, 'pulseTicks'),
            code: 'INVALID_LUNGE_PULSE',
            message: 'Lunge skills require pulseTicks to be [4]',
          });
        }
      }

      validSkills.set(skillId, skillVal as unknown as SkillConfig);
    }
  }

  // Validate units
  const referencedSkills = new Set<string>();
  const skillOwnerRole = new Map<string, Role>();
  const unitRequired = [
    'displayName',
    'frame',
    'team',
    'role',
    'maxHp',
    'maxEnergy',
    'maxBreak',
    'radius',
    'height',
    'weight',
    'speed',
    'leash',
    'auto',
    'skills',
  ];
  const unitAllowed = new Set([...unitRequired, 'autoHeal', 'defaultTactic']);

  if (!isPlainObject(raw.units)) {
    issues.push({ path: '/units', code: 'INVALID_TYPE', message: 'units must be an object' });
  } else {
    for (const [unitId, unitVal] of Object.entries(raw.units)) {
      const up = joinPointer('/units', unitId);
      if (!ID_RE.test(unitId)) {
        issues.push({ path: up, code: 'INVALID_ID', message: `Invalid unit id "${unitId}"` });
      }
      if (!isPlainObject(unitVal)) {
        issues.push({ path: up, code: 'INVALID_TYPE', message: 'Unit must be an object' });
        continue;
      }
      checkAllowedKeys(unitVal, unitAllowed, unitRequired, up, issues);

      if (!isValidLabel(unitVal.displayName)) {
        issues.push({ path: joinPointer(up, 'displayName'), code: 'INVALID_LABEL', message: 'Invalid displayName' });
      }
      if (!isValidLabel(unitVal.frame)) {
        issues.push({ path: joinPointer(up, 'frame'), code: 'INVALID_LABEL', message: 'Invalid frame' });
      }

      const team = unitVal.team as Team;
      const role = unitVal.role as Role;
      if (team !== 'ally' && team !== 'enemy') {
        issues.push({ path: joinPointer(up, 'team'), code: 'INVALID_ENUM', message: 'team must be ally or enemy' });
      }
      if (!ALLY_ROLES.has(role) && !ENEMY_ROLES.has(role)) {
        issues.push({ path: joinPointer(up, 'role'), code: 'INVALID_ENUM', message: 'Invalid unit role' });
      } else if ((team === 'ally' && !ALLY_ROLES.has(role)) || (team === 'enemy' && !ENEMY_ROLES.has(role))) {
        issues.push({
          path: joinPointer(up, 'role'),
          code: 'ROLE_TEAM_MISMATCH',
          message: `Role "${role}" does not match team "${team}"`,
        });
      }

      checkIntRange(unitVal.maxHp, 1, 100000, joinPointer(up, 'maxHp'), issues);
      const energyOk = checkIntRange(unitVal.maxEnergy, 1, 100000, joinPointer(up, 'maxEnergy'), issues);
      checkIntRange(unitVal.maxBreak, 1, 100000, joinPointer(up, 'maxBreak'), issues);
      const radOk = checkIntRange(unitVal.radius, 200, 1500, joinPointer(up, 'radius'), issues);
      const htOk = checkIntRange(unitVal.height, 400, 3000, joinPointer(up, 'height'), issues);
      if (radOk && htOk && (unitVal.height as number) !== (unitVal.radius as number) * 2) {
        issues.push({
          path: joinPointer(up, 'height'),
          code: 'INVALID_HEIGHT',
          message: 'Unit height must be exactly twice radius',
        });
      }
      checkIntRange(unitVal.weight, 50, 500, joinPointer(up, 'weight'), issues);
      checkIntRange(unitVal.speed, 1, 2000, joinPointer(up, 'speed'), issues);
      checkIntRange(unitVal.leash, 0, 100000, joinPointer(up, 'leash'), issues);
      if (team === 'ally') {
        if (typeof unitVal.defaultTactic !== 'string' || !validTacticIds.has(unitVal.defaultTactic)) {
          issues.push({
            path: joinPointer(up, 'defaultTactic'),
            code: 'UNKNOWN_TACTIC_REF',
            message: `Ally unit must specify a valid defaultTactic`,
          });
        }
      } else if (unitVal.defaultTactic !== undefined && (typeof unitVal.defaultTactic !== 'string' || !validTacticIds.has(unitVal.defaultTactic))) {
        issues.push({
          path: joinPointer(up, 'defaultTactic'),
          code: 'UNKNOWN_TACTIC_REF',
          message: `Unknown defaultTactic "${String(unitVal.defaultTactic)}"`,
        });
      }

      // auto attack
      const autoPath = joinPointer(up, 'auto');
      if (!isPlainObject(unitVal.auto)) {
        issues.push({ path: autoPath, code: 'INVALID_TYPE', message: 'auto must be an object' });
      } else {
        const autoReq = [
          'displayName',
          'visual',
          'trajectory',
          'range',
          'intervalTicks',
          'damage',
          'break',
          'knockbackMm',
          'castPushbackTicks',
          'delivery',
        ];
        const autoAllowed = new Set([...autoReq, 'coneDegrees']);
        checkAllowedKeys(unitVal.auto, autoAllowed, autoReq, autoPath, issues);
        if (unitVal.auto.coneDegrees !== undefined) {
          if (
            unitVal.auto.coneDegrees !== 90 &&
            unitVal.auto.coneDegrees !== 120 &&
            unitVal.auto.coneDegrees !== 150
          ) {
            issues.push({
              path: joinPointer(autoPath, 'coneDegrees'),
              code: 'INVALID_ENUM',
              message: 'auto.coneDegrees must be 90, 120, or 150',
            });
          }
        }
        if (!isValidLabel(unitVal.auto.displayName)) {
          issues.push({ path: joinPointer(autoPath, 'displayName'), code: 'INVALID_LABEL', message: 'Invalid auto displayName' });
        }
        if (unitVal.auto.visual !== 'slash' && unitVal.auto.visual !== 'shot') {
          issues.push({ path: joinPointer(autoPath, 'visual'), code: 'INVALID_ENUM', message: 'Invalid auto visual' });
        }
        if (unitVal.auto.trajectory !== 'ground' && unitVal.auto.trajectory !== 'direct') {
          issues.push({ path: joinPointer(autoPath, 'trajectory'), code: 'INVALID_ENUM', message: 'Invalid auto trajectory' });
        }
        const autoDelivery = validateDeliveryObject(
          unitVal.auto.delivery,
          joinPointer(autoPath, 'delivery'),
          directGroundHeight,
          false,
          issues
        );
        const autoContract = ROLE_AUTO_CONTRACT[role];
        if (autoContract) {
          if (unitVal.auto.visual !== autoContract.visual) {
            issues.push({
              path: joinPointer(autoPath, 'visual'),
              code: 'ROLE_AUTO_MISMATCH',
              message: `Role "${role}" requires auto.visual="${autoContract.visual}"`,
            });
          }
          if (unitVal.auto.trajectory !== autoContract.trajectory) {
            issues.push({
              path: joinPointer(autoPath, 'trajectory'),
              code: 'ROLE_AUTO_MISMATCH',
              message: `Role "${role}" requires auto.trajectory="${autoContract.trajectory}"`,
            });
          }
          if (autoDelivery) {
            if (autoDelivery.type !== autoContract.delivery.type) {
              issues.push({
                path: joinPointer(joinPointer(autoPath, 'delivery'), 'type'),
                code: 'ROLE_DELIVERY_MISMATCH',
                message: `Role "${role}" requires auto.delivery.type="${autoContract.delivery.type}"`,
              });
            } else if (
              autoContract.delivery.filter &&
              autoDelivery.type === 'direct' &&
              autoDelivery.filter !== autoContract.delivery.filter
            ) {
              issues.push({
                path: joinPointer(joinPointer(autoPath, 'delivery'), 'filter'),
                code: 'ROLE_DELIVERY_MISMATCH',
                message: `Role "${role}" requires auto.delivery.filter="${autoContract.delivery.filter}"`,
              });
            }
          }
        }
        checkIntRange(unitVal.auto.range, 0, 100000, joinPointer(autoPath, 'range'), issues);
        checkIntRange(unitVal.auto.intervalTicks, 1, 6000, joinPointer(autoPath, 'intervalTicks'), issues);
        checkIntRange(unitVal.auto.damage, 1, 100000, joinPointer(autoPath, 'damage'), issues);
        checkIntRange(unitVal.auto.break, 0, 100000, joinPointer(autoPath, 'break'), issues);
        checkIntRange(unitVal.auto.knockbackMm, 0, 1500, joinPointer(autoPath, 'knockbackMm'), issues);
        checkIntRange(unitVal.auto.castPushbackTicks, 0, 30, joinPointer(autoPath, 'castPushbackTicks'), issues);
      }

      // autoHeal
      if (unitVal.autoHeal !== undefined) {
        const ahPath = joinPointer(up, 'autoHeal');
        if (role !== 'support') {
          issues.push({
            path: ahPath,
            code: 'INVALID_AUTO_HEAL',
            message: 'autoHeal is only supported on the support role',
          });
        } else if (!isPlainObject(unitVal.autoHeal)) {
          issues.push({ path: ahPath, code: 'INVALID_TYPE', message: 'autoHeal must be an object' });
        } else {
          const ahReq = ['displayName', 'range', 'heal', 'thresholdBps', 'delivery'];
          checkAllowedKeys(unitVal.autoHeal, new Set(ahReq), ahReq, ahPath, issues);
          if (!isValidLabel(unitVal.autoHeal.displayName)) {
            issues.push({ path: joinPointer(ahPath, 'displayName'), code: 'INVALID_LABEL', message: 'Invalid autoHeal displayName' });
          }
          checkIntRange(unitVal.autoHeal.range, 0, 100000, joinPointer(ahPath, 'range'), issues);
          checkIntRange(unitVal.autoHeal.heal, 1, 100000, joinPointer(ahPath, 'heal'), issues);
          checkIntRange(unitVal.autoHeal.thresholdBps, 1, 10000, joinPointer(ahPath, 'thresholdBps'), issues);
          const ahDel = validateDeliveryObject(
            unitVal.autoHeal.delivery,
            joinPointer(ahPath, 'delivery'),
            directGroundHeight,
            true,
            issues
          );
          if (ahDel) {
            if (ahDel.type !== 'direct') {
              issues.push({
                path: joinPointer(joinPointer(ahPath, 'delivery'), 'type'),
                code: 'ROLE_DELIVERY_MISMATCH',
                message: 'autoHeal requires delivery.type="direct"',
              });
            } else if (ahDel.filter !== 'ally_only') {
              issues.push({
                path: joinPointer(joinPointer(ahPath, 'delivery'), 'filter'),
                code: 'ROLE_DELIVERY_MISMATCH',
                message: 'autoHeal requires delivery.filter="ally_only"',
              });
            }
          }
        }
      }

      // skills binding (strictly Q and E)
      const skPath = joinPointer(up, 'skills');
      if (!isPlainObject(unitVal.skills)) {
        issues.push({ path: skPath, code: 'INVALID_TYPE', message: 'skills must be an object' });
      } else {
        checkAllowedKeys(unitVal.skills, new Set(['Q', 'E']), ['Q', 'E'], skPath, issues);
        const qId = unitVal.skills.Q;
        const eId = unitVal.skills.E;
        if (typeof qId === 'string' && typeof eId === 'string' && qId === eId) {
          issues.push({
            path: joinPointer(skPath, 'E'),
            code: 'DUPLICATE_SKILL_BINDING',
            message: 'Unit Q and E skills must be distinct',
          });
        }
        for (const slot of ['Q', 'E'] as const) {
          const sid = unitVal.skills[slot];
          const slotPtr = joinPointer(skPath, slot);
          if (typeof sid !== 'string' || !validSkills.has(sid)) {
            issues.push({
              path: slotPtr,
              code: 'UNKNOWN_SKILL_REF',
              message: `Unknown skill reference "${String(sid)}"`,
            });
            continue;
          }
          referencedSkills.add(sid);
          const sCfg = validSkills.get(sid)!;
          if (energyOk && isValidInt(sCfg.energy) && sCfg.energy > (unitVal.maxEnergy as number)) {
            issues.push({
              path: slotPtr,
              code: 'UNAFFORDABLE_SKILL',
              message: `Skill "${sid}" cost (${sCfg.energy}) exceeds unit maxEnergy (${unitVal.maxEnergy})`,
            });
          }
          const contract = ROLE_SKILL_CONTRACT[role]?.[slot];
          if (contract) {
            if (
              sCfg.kind !== contract.kind ||
              sCfg.target !== contract.target ||
              sCfg.trajectory !== contract.trajectory
            ) {
              issues.push({
                path: slotPtr,
                code: 'ROLE_SKILL_MISMATCH',
                message: `Role "${role}" slot ${slot} requires kind="${contract.kind}" target="${contract.target}" trajectory="${contract.trajectory}"`,
              });
            }
            const sDel = sCfg.delivery;
            if (sDel) {
              const skillDelPath = joinPointer(joinPointer('/skills', sid), 'delivery');
              if (sDel.type !== contract.delivery.type) {
                issues.push({
                  path: joinPointer(skillDelPath, 'type'),
                  code: 'ROLE_DELIVERY_MISMATCH',
                  message: `Role "${role}" slot ${slot} requires delivery.type="${contract.delivery.type}"`,
                });
              } else if (
                contract.delivery.filter &&
                sDel.type === 'direct' &&
                sDel.filter !== contract.delivery.filter
              ) {
                issues.push({
                  path: joinPointer(skillDelPath, 'filter'),
                  code: 'ROLE_DELIVERY_MISMATCH',
                  message: `Role "${role}" slot ${slot} requires delivery.filter="${contract.delivery.filter}"`,
                });
              }
            }
          }
          if (Object.hasOwn(CANONICAL_SKILL_OWNERSHIP, sid)) {
            const owner = CANONICAL_SKILL_OWNERSHIP[sid];
            if (owner.role !== role || owner.slot !== slot) {
              issues.push({
                path: slotPtr,
                code: 'SKILL_OWNERSHIP_MISMATCH',
                message: `Canonical skill "${sid}" belongs to role="${owner.role}" slot="${owner.slot}"`,
              });
            }
          }
          const prevRole = skillOwnerRole.get(sid);
          if (prevRole !== undefined && prevRole !== role) {
            issues.push({
              path: slotPtr,
              code: 'SKILL_OWNERSHIP_MISMATCH',
              message: `Skill "${sid}" cannot be shared across roles "${prevRole}" and "${role}"`,
            });
          } else {
            skillOwnerRole.set(sid, role);
          }
        }
      }
    }
  }

  // Reject unreferenced skills
  if (isPlainObject(raw.skills)) {
    for (const skillId of Object.keys(raw.skills)) {
      if (!referencedSkills.has(skillId)) {
        issues.push({
          path: joinPointer('/skills', skillId),
          code: 'UNREFERENCED_SKILL',
          message: `Skill "${skillId}" is not referenced by any unit`,
        });
      }
    }
  }

  return sortIssues(issues);
}

export function validateScenario(
  raw: unknown,
  tuning: TuningConfig,
  rawJsonText?: string
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (rawJsonText !== undefined) {
    const rawIssues = scanRawJsonStrict(rawJsonText);
    if (rawIssues.length > 0) return rawIssues;
  }
  if (!isPlainObject(raw)) {
    return [{ path: '', code: 'INVALID_TYPE', message: 'Scenario root must be an object' }];
  }

  const rootReq = [
    'schemaVersion',
    'ruleset',
    'id',
    'displayName',
    'arena',
    'timeLimitTicks',
    'objective',
    'allies',
    'enemies',
    'obstacles',
    'anchors',
  ];
  checkAllowedKeys(raw, new Set(rootReq), rootReq, '', issues);

  if (raw.schemaVersion !== 5) {
    issues.push({ path: '/schemaVersion', code: 'INVALID_VERSION', message: 'schemaVersion must be 5' });
  }
  if (raw.ruleset !== 'tactical-v5') {
    issues.push({ path: '/ruleset', code: 'INVALID_RULESET', message: 'ruleset must be "tactical-v5"' });
  }
  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) {
    issues.push({ path: '/id', code: 'INVALID_ID', message: 'Invalid scenario id' });
  }
  if (!isValidLabel(raw.displayName)) {
    issues.push({ path: '/displayName', code: 'INVALID_LABEL', message: 'Invalid scenario displayName' });
  }

  let arenaWidth = 0;
  let arenaDepth = 0;
  let arenaOk = false;
  if (!isPlainObject(raw.arena)) {
    issues.push({ path: '/arena', code: 'INVALID_TYPE', message: 'arena must be an object' });
  } else {
    checkAllowedKeys(raw.arena, new Set(['width', 'depth']), ['width', 'depth'], '/arena', issues);
    const wOk = checkIntRange(raw.arena.width, 5000, 100000, '/arena/width', issues);
    const dOk = checkIntRange(raw.arena.depth, 5000, 100000, '/arena/depth', issues);
    if (wOk && dOk) {
      arenaWidth = raw.arena.width as number;
      arenaDepth = raw.arena.depth as number;
      arenaOk = true;
    }
  }

  checkIntRange(raw.timeLimitTicks, 10, 36000, '/timeLimitTicks', issues);

  if (!isPlainObject(raw.objective)) {
    issues.push({ path: '/objective', code: 'INVALID_TYPE', message: 'objective must be an object' });
  } else {
    checkAllowedKeys(
      raw.objective,
      new Set(['kind', 'minimumSurvivingAllies']),
      ['kind', 'minimumSurvivingAllies'],
      '/objective',
      issues
    );
    if (raw.objective.kind !== 'eliminateAll') {
      issues.push({
        path: '/objective/kind',
        code: 'INVALID_ENUM',
        message: 'objective.kind must be "eliminateAll"',
      });
    }
    checkIntRange(
      raw.objective.minimumSurvivingAllies,
      1,
      4,
      '/objective/minimumSurvivingAllies',
      issues
    );
  }

  let maxUnitRadius = 200;
  for (const u of Object.values(tuning.units)) {
    if (u.radius > maxUnitRadius) maxUnitRadius = u.radius;
  }

  const globalIds = new Set<string>();
  const validObstacles: ObstacleState[] = [];

  // Validate obstacles first so spawn & anchor checks can use them
  if (!Array.isArray(raw.obstacles)) {
    issues.push({ path: '/obstacles', code: 'INVALID_TYPE', message: 'obstacles must be an array' });
  } else {
    if (raw.obstacles.length > 24) {
      issues.push({ path: '/obstacles', code: 'TOO_MANY_OBSTACLES', message: 'At most 24 obstacles allowed' });
    }
    const obsReq = ['id', 'kind', 'minX', 'maxX', 'minZ', 'maxZ', 'height', 'maxHp'];
    for (let idx = 0; idx < raw.obstacles.length; idx++) {
      const obs = raw.obstacles[idx];
      const op = joinPointer('/obstacles', idx);
      if (!isPlainObject(obs)) {
        issues.push({ path: op, code: 'INVALID_TYPE', message: 'Obstacle must be an object' });
        continue;
      }
      checkAllowedKeys(obs, new Set(obsReq), obsReq, op, issues);
      if (typeof obs.id !== 'string' || !ID_RE.test(obs.id)) {
        issues.push({ path: joinPointer(op, 'id'), code: 'INVALID_ID', message: 'Invalid obstacle id' });
      } else if (globalIds.has(obs.id)) {
        issues.push({ path: joinPointer(op, 'id'), code: 'DUPLICATE_ID', message: `Duplicate id "${obs.id}"` });
      } else {
        globalIds.add(obs.id);
      }
      if (obs.kind !== 'low' && obs.kind !== 'high') {
        issues.push({ path: joinPointer(op, 'kind'), code: 'INVALID_ENUM', message: 'kind must be low or high' });
      }
      const minXOk = checkIntRange(obs.minX, 0, arenaOk ? arenaWidth : 100000, joinPointer(op, 'minX'), issues);
      const maxXOk = checkIntRange(obs.maxX, 0, arenaOk ? arenaWidth : 100000, joinPointer(op, 'maxX'), issues);
      const minZOk = checkIntRange(obs.minZ, 0, arenaOk ? arenaDepth : 100000, joinPointer(op, 'minZ'), issues);
      const maxZOk = checkIntRange(obs.maxZ, 0, arenaOk ? arenaDepth : 100000, joinPointer(op, 'maxZ'), issues);
      const hOk = checkIntRange(obs.height, maxUnitRadius, 20000, joinPointer(op, 'height'), issues);
      const hpOk = checkIntRange(obs.maxHp, 0, 100000, joinPointer(op, 'maxHp'), issues);

      if (minXOk && maxXOk && (obs.minX as number) >= (obs.maxX as number)) {
        issues.push({ path: joinPointer(op, 'maxX'), code: 'INVALID_BOUNDS', message: 'maxX must be > minX' });
      }
      if (minZOk && maxZOk && (obs.minZ as number) >= (obs.maxZ as number)) {
        issues.push({ path: joinPointer(op, 'maxZ'), code: 'INVALID_BOUNDS', message: 'maxZ must be > minZ' });
      }
      if (minXOk && maxXOk && minZOk && maxZOk && hOk && hpOk && typeof obs.id === 'string') {
        const obsState: ObstacleState = {
          ...(obs as unknown as ObstacleConfig),
          hp: obs.maxHp as number,
          destroyed: false,
        };
        // Check disjoint interiors with prior obstacles
        for (const prev of validObstacles) {
          if (
            obsState.minX < prev.maxX &&
            prev.minX < obsState.maxX &&
            obsState.minZ < prev.maxZ &&
            prev.minZ < obsState.maxZ
          ) {
            issues.push({
              path: op,
              code: 'OVERLAPPING_OBSTACLE',
              message: `Obstacle "${obsState.id}" overlaps obstacle "${prev.id}"`,
            });
          }
        }
        validObstacles.push(obsState);
      }
    }
  }

  // Validate spawns
  interface ParsedSpawn {
    path: string;
    spawn: SpawnConfig;
    unitCfg: UnitConfig;
  }
  const allySpawns: ParsedSpawn[] = [];
  const enemySpawns: ParsedSpawn[] = [];
  const spawnReq = ['id', 'unit', 'x', 'z', 'facing'];
  const spawnAllowed = new Set([...spawnReq, 'startHp', 'startEnergy', 'startBreak', 'tactic', 'aiControlled']);

  const validateSpawnList = (
    list: unknown,
    expectedTeam: Team,
    basePath: string,
    out: ParsedSpawn[]
  ): void => {
    if (!Array.isArray(list)) {
      issues.push({ path: basePath, code: 'INVALID_TYPE', message: `${basePath} must be an array` });
      return;
    }
    if (expectedTeam === 'ally' && list.length !== 4) {
      issues.push({ path: basePath, code: 'INVALID_ALLY_COUNT', message: 'Scenario must define exactly 4 allies' });
    }
    if (expectedTeam === 'enemy' && (list.length < 1 || list.length > 12)) {
      issues.push({ path: basePath, code: 'INVALID_ENEMY_COUNT', message: 'Scenario must define 1..12 enemies' });
    }
    for (let idx = 0; idx < list.length; idx++) {
      const sp = list[idx];
      const spPath = joinPointer(basePath, idx);
      if (!isPlainObject(sp)) {
        issues.push({ path: spPath, code: 'INVALID_TYPE', message: 'Spawn must be an object' });
        continue;
      }
      checkAllowedKeys(sp, spawnAllowed, spawnReq, spPath, issues);
      if (typeof sp.id !== 'string' || !ID_RE.test(sp.id)) {
        issues.push({ path: joinPointer(spPath, 'id'), code: 'INVALID_ID', message: 'Invalid spawn id' });
      } else {
        if (globalIds.has(sp.id)) {
          issues.push({ path: joinPointer(spPath, 'id'), code: 'DUPLICATE_ID', message: `Duplicate id "${sp.id}"` });
        } else {
          globalIds.add(sp.id);
        }
        if (expectedTeam === 'ally' && idx < CANONICAL_ALLY_IDS.length) {
          if (sp.id !== CANONICAL_ALLY_IDS[idx]) {
            issues.push({
              path: joinPointer(spPath, 'id'),
              code: 'INVALID_ALLY_ORDER',
              message: `Ally at index ${idx} must have id "${CANONICAL_ALLY_IDS[idx]}"`,
            });
          }
        }
      }

      const unitCfg =
        typeof sp.unit === 'string' && Object.hasOwn(tuning.units, sp.unit)
          ? tuning.units[sp.unit]
          : undefined;
      if (!unitCfg) {
        issues.push({
          path: joinPointer(spPath, 'unit'),
          code: 'UNKNOWN_UNIT_REF',
          message: `Unknown unit "${String(sp.unit)}"`,
        });
      } else {
        if (unitCfg.team !== expectedTeam) {
          issues.push({
            path: joinPointer(spPath, 'unit'),
            code: 'TEAM_MISMATCH',
            message: `Unit "${sp.unit}" belongs to team "${unitCfg.team}", expected "${expectedTeam}"`,
          });
        }
        if (
          expectedTeam === 'ally' &&
          typeof sp.id === 'string' &&
          sp.id in CANONICAL_ALLY_ROLES &&
          unitCfg.role !== CANONICAL_ALLY_ROLES[sp.id as (typeof CANONICAL_ALLY_IDS)[number]]
        ) {
          issues.push({
            path: joinPointer(spPath, 'unit'),
            code: 'ROLE_ORDER_MISMATCH',
            message: `Ally "${sp.id}" must reference role "${CANONICAL_ALLY_ROLES[sp.id as (typeof CANONICAL_ALLY_IDS)[number]]}"`,
          });
        }
      }

      const xOk = checkIntRange(sp.x, 0, arenaOk ? arenaWidth : 100000, joinPointer(spPath, 'x'), issues);
      const zOk = checkIntRange(sp.z, 0, arenaOk ? arenaDepth : 100000, joinPointer(spPath, 'z'), issues);

      const facePath = joinPointer(spPath, 'facing');
      if (!isPlainObject(sp.facing)) {
        issues.push({ path: facePath, code: 'INVALID_TYPE', message: 'facing must be an object' });
      } else {
        checkAllowedKeys(sp.facing, new Set(['x', 'z']), ['x', 'z'], facePath, issues);
        const fxOk = checkIntRange(sp.facing.x, -10000, 10000, joinPointer(facePath, 'x'), issues);
        const fzOk = checkIntRange(sp.facing.z, -10000, 10000, joinPointer(facePath, 'z'), issues);
        if (fxOk && fzOk && sp.facing.x === 0 && sp.facing.z === 0) {
          issues.push({ path: facePath, code: 'ZERO_HEADING', message: 'facing vector must be nonzero' });
        }
      }

      if (unitCfg) {
        if (sp.startHp !== undefined) {
          checkIntRange(sp.startHp, 1, unitCfg.maxHp, joinPointer(spPath, 'startHp'), issues);
        }
        if (sp.startEnergy !== undefined) {
          checkIntRange(sp.startEnergy, 0, unitCfg.maxEnergy, joinPointer(spPath, 'startEnergy'), issues);
        }
        if (sp.startBreak !== undefined) {
          checkIntRange(sp.startBreak, 0, unitCfg.maxBreak - 1, joinPointer(spPath, 'startBreak'), issues);
        }
        if (sp.tactic !== undefined) {
          if (typeof sp.tactic !== 'string' || !Object.hasOwn(tuning.tactics, sp.tactic)) {
            issues.push({
              path: joinPointer(spPath, 'tactic'),
              code: 'UNKNOWN_TACTIC_REF',
              message: `Unknown tactic "${String(sp.tactic)}"`,
            });
          }
        }
        if (sp.aiControlled !== undefined && typeof sp.aiControlled !== 'boolean') {
          issues.push({
            path: joinPointer(spPath, 'aiControlled'),
            code: 'INVALID_TYPE',
            message: 'aiControlled must be a boolean',
          });
        }
      }

      if (unitCfg && xOk && zOk && arenaOk) {
        const pos = { x: sp.x as number, z: sp.z as number };
        if (!isBodyInArena(pos, unitCfg.radius, { width: arenaWidth, depth: arenaDepth })) {
          issues.push({
            path: spPath,
            code: 'OUT_OF_ARENA_BOUNDS',
            message: `Spawn "${String(sp.id)}" body extends outside arena bounds`,
          });
        }
        for (const obs of validObstacles) {
          if (bodyPenetratesObstacle(pos, unitCfg.radius, obs)) {
            issues.push({
              path: spPath,
              code: 'SPAWN_IN_OBSTACLE',
              message: `Spawn "${String(sp.id)}" penetrates obstacle "${obs.id}"`,
            });
          }
        }
        out.push({ path: spPath, spawn: sp as unknown as SpawnConfig, unitCfg });
      }
    }
  };

  validateSpawnList(raw.allies, 'ally', '/allies', allySpawns);
  validateSpawnList(raw.enemies, 'enemy', '/enemies', enemySpawns);

  // Check spawn overlaps: enemy-enemy and enemy-ally illegal; ally-ally legal
  for (let i = 0; i < enemySpawns.length; i++) {
    const a = enemySpawns[i];
    for (let j = i + 1; j < enemySpawns.length; j++) {
      const b = enemySpawns[j];
      const minDist = BigInt(a.unitCfg.radius + b.unitCfg.radius);
      if (distSqBig(a.spawn, b.spawn) < minDist * minDist) {
        issues.push({
          path: b.path,
          code: 'OVERLAPPING_SPAWN',
          message: `Enemy "${b.spawn.id}" overlaps enemy "${a.spawn.id}"`,
        });
      }
    }
    for (const ally of allySpawns) {
      const minDist = BigInt(a.unitCfg.radius + ally.unitCfg.radius);
      if (distSqBig(a.spawn, ally.spawn) < minDist * minDist) {
        issues.push({
          path: a.path,
          code: 'OVERLAPPING_SPAWN',
          message: `Enemy "${a.spawn.id}" overlaps ally "${ally.spawn.id}"`,
        });
      }
    }
  }

  // Validate anchors
  if (!isPlainObject(raw.anchors)) {
    issues.push({ path: '/anchors', code: 'INVALID_TYPE', message: 'anchors must be an object' });
  } else {
    const entries = Object.entries(raw.anchors);
    if (entries.length > 64) {
      issues.push({ path: '/anchors', code: 'TOO_MANY_ANCHORS', message: 'At most 64 anchors allowed' });
    }
    for (const [aId, aVal] of entries) {
      const ap = joinPointer('/anchors', aId);
      if (!ID_RE.test(aId)) {
        issues.push({ path: ap, code: 'INVALID_ID', message: `Invalid anchor id "${aId}"` });
      }
      if (!isPlainObject(aVal)) {
        issues.push({ path: ap, code: 'INVALID_TYPE', message: 'Anchor must be an object' });
        continue;
      }
      checkAllowedKeys(aVal, new Set(['x', 'z']), ['x', 'z'], ap, issues);
      const axOk = checkIntRange(aVal.x, 0, arenaOk ? arenaWidth : 100000, joinPointer(ap, 'x'), issues);
      const azOk = checkIntRange(aVal.z, 0, arenaOk ? arenaDepth : 100000, joinPointer(ap, 'z'), issues);
      if (axOk && azOk && arenaOk) {
        const pt = { x: aVal.x as number, z: aVal.z as number };
        if (!isPointInArena(pt, { width: arenaWidth, depth: arenaDepth })) {
          issues.push({ path: ap, code: 'OUT_OF_ARENA_BOUNDS', message: 'Anchor outside arena' });
        }
        for (const obs of validObstacles) {
          if (pointInObstacleXZ(pt, obs)) {
            issues.push({
              path: ap,
              code: 'ANCHOR_IN_OBSTACLE',
              message: `Anchor "${aId}" lies inside obstacle "${obs.id}"`,
            });
          }
        }
      }
    }
  }

  return sortIssues(issues);
}

export function validateContent(
  tuning: unknown,
  scenario: unknown,
  rawTuningText?: string,
  rawScenarioText?: string
): { ok: boolean; tuningIssues: ValidationIssue[]; scenarioIssues: ValidationIssue[] } {
  const tuningIssues = validateTuning(tuning, rawTuningText);
  if (tuningIssues.length > 0) {
    return { ok: false, tuningIssues, scenarioIssues: [] };
  }
  const scenarioIssues = validateScenario(scenario, tuning as TuningConfig, rawScenarioText);
  return {
    ok: scenarioIssues.length === 0,
    tuningIssues: [],
    scenarioIssues,
  };
}
