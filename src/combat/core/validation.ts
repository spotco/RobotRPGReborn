import { bodyPenetratesObstacle, isBodyInArena, isPointInArena, pointInObstacleXZ } from './geometry';
import { asciiCompare, distSqBig } from './math';
import {
  DeliveryConfig,
  DeliveryFilter,
  ObstacleConfig,
  ObstacleState,
  PlatformConfig,
  RampConfig,
  Role,
  SkillConfig,
  SkillKind,
  Slot,
  SpawnConfig,
  TargetMode,
  Team,
  TerrainZoneConfig,
  TerrainZoneKind,
  TuningConfig,
  UnitConfig,
  ValidationIssue,
} from './types';

const ID_RE = /^[a-z][a-z0-9_]{0,47}$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;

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

const VALID_DELIVERY_TYPES_V5 = new Set<string>(['swing', 'lunge', 'wave', 'direct', 'arc', 'dash', 'aegis']);
const VALID_DELIVERY_TYPES_V6 = new Set<string>(['swing', 'lunge', 'wave', 'direct', 'arc', 'dash', 'aegis', 'instant']);
const VALID_DELIVERY_FILTERS = new Set<string>(['all_bodies', 'ally_only', 'enemy_only']);
const VALID_TACTIC_PRIORITIES = new Set<string>([
  'nearest',
  'lowest_hp',
  'broken_then_nearest',
  'backline_first',
  'threat_to_allies',
]);
const VALID_TACTIC_POSITIONS_V5 = new Set<string>([
  'advance_front',
  'flank_sides',
  'ranged_line',
  'follow_frontline',
  'hold_ground',
]);
const VALID_TACTIC_POSITIONS_V6 = new Set<string>([
  'advance_front',
  'flank_sides',
  'ranged_line',
  'follow_frontline',
  'hold_ground',
  'objective',
]);

const VALID_BUFF_STATUSES = new Set<string>(['haste', 'fortify', 'empower']);
const VALID_DEBUFF_STATUSES = new Set<string>(['slow', 'weaken', 'vulnerable', 'marked']);
const VALID_AI_BEHAVIORS = new Set<string>([
  'melee_bruiser',
  'flanker',
  'ranged_sniper',
  'artillery',
  'warden',
  'objective_hunter',
  'boss',
  'sentinel',
  'mortar',
  'hound',
]);
const VALID_AI_AGGRO_MODES = new Set<string>(['threat', 'nearest', 'lowest_hp', 'backline', 'vip_target']);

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
  // v6 composable primitives
  shield: ['shieldAmount', 'durationTicks'],
  buff: ['statusId', 'magnitudeBps', 'durationTicks'],
  debuff: ['statusId', 'magnitudeBps', 'durationTicks'],
  pull: ['pullMm'],
  line: ['lineWidthMm', 'damage', 'break'],
  placeHazard: ['radius', 'durationTicks', 'pulseIntervalTicks', 'damage', 'break'],
  cleanse: [],
  areaHeal: ['radius', 'heal'],
};

const SKILL_KIND_OPTIONAL_FIELDS: Partial<Record<SkillKind, readonly string[]>> = {
  positionalMelee: ['rearKnockbackMm', 'rearCastPushbackTicks'],
  interrupt: ['chargeBonusDamage', 'chargeBonusBreak', 'chargeBonusKnockbackMm'],
  shield: ['radius'],
  buff: ['radius'],
  debuff: ['damage', 'break', 'radius', 'obstacleDamage'],
  pull: ['damage', 'break', 'radius'],
  line: ['obstacleDamage', 'pierceCover', 'pierceUnits'],
  placeHazard: ['telegraphTicks', 'statusId', 'statusDurationTicks', 'statusMagnitudeBps', 'affectsTeams'],
  cleanse: ['breakCleanse', 'heal', 'radius'],
  areaHeal: ['shieldAmount', 'durationTicks'],
};

const VALID_SKILL_KINDS_V5 = new Set<string>([
  'positionalMelee',
  'dash',
  'aegis',
  'interrupt',
  'damage',
  'area',
  'heal',
  'vulnerability',
  'cone',
  'selfArea',
]);
const VALID_SKILL_KINDS_V6 = new Set<string>(Object.keys(SKILL_KIND_EXTRA_FIELDS));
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
  isLabV6: boolean,
  issues: ValidationIssue[]
): DeliveryConfig | null {
  if (!isPlainObject(val)) {
    issues.push({ path, code: 'INVALID_TYPE', message: 'delivery must be an object' });
    return null;
  }
  const type = val.type;
  const allowedTypes = isLabV6 ? VALID_DELIVERY_TYPES_V6 : VALID_DELIVERY_TYPES_V5;
  if (typeof type !== 'string' || !allowedTypes.has(type)) {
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
    checkIntRange(val.obstacleDamage, isLabV6 && isSupport ? 0 : 1, 1000, joinPointer(path, 'obstacleDamage'), issues);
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
      checkIntRange(val.obstacleDamage, 0, isLabV6 ? 1000 : 0, joinPointer(path, 'obstacleDamage'), issues);
    } else {
      checkIntRange(val.obstacleDamage, isLabV6 ? 0 : 1, 1000, joinPointer(path, 'obstacleDamage'), issues);
    }
  } else if (type === 'arc') {
    const req = ['type', 'speedMmPerTick'];
    checkAllowedKeys(val, new Set(req), req, path, issues);
    checkIntRange(val.speedMmPerTick, 1, 10000, joinPointer(path, 'speedMmPerTick'), issues);
  } else if (type === 'dash' || type === 'aegis' || type === 'instant') {
    const req = ['type'];
    checkAllowedKeys(val, new Set(req), req, path, issues);
  }

  return val as unknown as DeliveryConfig;
}

function validateAiProfileObject(
  val: unknown,
  ap: string,
  requireBehavior: boolean,
  issues: ValidationIssue[]
): void {
  if (!isPlainObject(val)) {
    issues.push({ path: ap, code: 'INVALID_TYPE', message: 'aiProfile must be an object' });
    return;
  }
  checkAllowedKeys(
    val,
    new Set([
      'behavior',
      'aggroMode',
      'preferredRangeMm',
      'kiteGapMm',
      'targetUnitId',
      'targetZoneId',
      'skillPriority',
    ]),
    requireBehavior ? ['behavior'] : [],
    ap,
    issues
  );
  if (
    val.behavior !== undefined &&
    (typeof val.behavior !== 'string' || !VALID_AI_BEHAVIORS.has(val.behavior))
  ) {
    issues.push({ path: joinPointer(ap, 'behavior'), code: 'INVALID_ENUM', message: 'Invalid aiProfile.behavior' });
  }
  if (
    val.aggroMode !== undefined &&
    (typeof val.aggroMode !== 'string' || !VALID_AI_AGGRO_MODES.has(val.aggroMode))
  ) {
    issues.push({ path: joinPointer(ap, 'aggroMode'), code: 'INVALID_ENUM', message: 'Invalid aiProfile.aggroMode' });
  }
  if (val.preferredRangeMm !== undefined) {
    checkIntRange(val.preferredRangeMm, 0, 50000, joinPointer(ap, 'preferredRangeMm'), issues);
  }
  if (val.kiteGapMm !== undefined) {
    checkIntRange(val.kiteGapMm, 0, 50000, joinPointer(ap, 'kiteGapMm'), issues);
  }
  if (
    val.targetUnitId !== undefined &&
    (typeof val.targetUnitId !== 'string' || !ID_RE.test(val.targetUnitId))
  ) {
    issues.push({ path: joinPointer(ap, 'targetUnitId'), code: 'INVALID_ID', message: 'Invalid aiProfile.targetUnitId' });
  }
  if (
    val.targetZoneId !== undefined &&
    (typeof val.targetZoneId !== 'string' || !ID_RE.test(val.targetZoneId))
  ) {
    issues.push({ path: joinPointer(ap, 'targetZoneId'), code: 'INVALID_ID', message: 'Invalid aiProfile.targetZoneId' });
  }
  if (val.skillPriority !== undefined) {
    if (
      !Array.isArray(val.skillPriority) ||
      val.skillPriority.length === 0 ||
      val.skillPriority.length > 2 ||
      !val.skillPriority.every((s) => s === 'Q' || s === 'E')
    ) {
      issues.push({ path: joinPointer(ap, 'skillPriority'), code: 'INVALID_ENUM', message: 'skillPriority must be an array of Q/E' });
    }
  }
}

function validateTriggerObject(
  tr: Record<string, unknown>,
  tp: string,
  allUnitIds: ReadonlySet<string>,
  validZoneIds: ReadonlySet<string>,
  validObstacleIds: ReadonlySet<string>,
  issues: ValidationIssue[]
): void {
  const k = tr.kind;
  if (k === 'tick') {
    checkAllowedKeys(tr, new Set(['kind', 'atTick']), ['kind', 'atTick'], tp, issues);
    checkIntRange(tr.atTick, 1, 36000, joinPointer(tp, 'atTick'), issues);
  } else if (k === 'enemies_remaining') {
    checkAllowedKeys(tr, new Set(['kind', 'count']), ['kind', 'count'], tp, issues);
    checkIntRange(tr.count, 0, 24, joinPointer(tp, 'count'), issues);
  } else if (k === 'unit_dead') {
    checkAllowedKeys(tr, new Set(['kind', 'unitId']), ['kind', 'unitId'], tp, issues);
    if (typeof tr.unitId !== 'string' || !allUnitIds.has(tr.unitId)) {
      issues.push({ path: joinPointer(tp, 'unitId'), code: 'UNKNOWN_UNIT_REF', message: `Unknown trigger unitId "${String(tr.unitId)}"` });
    }
  } else if (k === 'unit_hp_pct') {
    checkAllowedKeys(tr, new Set(['kind', 'unitId', 'maxBps']), ['kind', 'unitId', 'maxBps'], tp, issues);
    if (typeof tr.unitId !== 'string' || !allUnitIds.has(tr.unitId)) {
      issues.push({ path: joinPointer(tp, 'unitId'), code: 'UNKNOWN_UNIT_REF', message: `Unknown trigger unitId "${String(tr.unitId)}"` });
    }
    checkIntRange(tr.maxBps, 0, 10000, joinPointer(tp, 'maxBps'), issues);
  } else if (k === 'zone_entered') {
    checkAllowedKeys(tr, new Set(['kind', 'zoneId', 'team', 'unitIds']), ['kind', 'zoneId', 'team'], tp, issues);
    if (typeof tr.zoneId !== 'string' || !validZoneIds.has(tr.zoneId)) {
      issues.push({ path: joinPointer(tp, 'zoneId'), code: 'UNKNOWN_ZONE_REF', message: `Unknown trigger zoneId "${String(tr.zoneId)}"` });
    }
    if (tr.team !== 'ally' && tr.team !== 'enemy') {
      issues.push({ path: joinPointer(tp, 'team'), code: 'INVALID_ENUM', message: 'trigger team must be ally or enemy' });
    }
    if (tr.unitIds !== undefined) {
      if (!Array.isArray(tr.unitIds) || tr.unitIds.length === 0) {
        issues.push({ path: joinPointer(tp, 'unitIds'), code: 'INVALID_TYPE', message: 'zone_entered unitIds must be a non-empty array' });
      } else {
        for (let i = 0; i < tr.unitIds.length; i++) {
          const uid = tr.unitIds[i];
          if (typeof uid !== 'string' || !allUnitIds.has(uid)) {
            issues.push({
              path: joinPointer(joinPointer(tp, 'unitIds'), i),
              code: 'UNKNOWN_UNIT_REF',
              message: `Unknown trigger unitId "${String(uid)}"`,
            });
          }
        }
      }
    }
  } else if (k === 'obstacle_destroyed') {
    checkAllowedKeys(tr, new Set(['kind', 'obstacleId']), ['kind', 'obstacleId'], tp, issues);
    if (typeof tr.obstacleId !== 'string' || !validObstacleIds.has(tr.obstacleId)) {
      issues.push({ path: joinPointer(tp, 'obstacleId'), code: 'UNKNOWN_OBSTACLE_REF', message: `Unknown trigger obstacleId "${String(tr.obstacleId)}"` });
    }
  } else if (k === 'objective_progress') {
    checkAllowedKeys(tr, new Set(['kind', 'minPct']), ['kind', 'minPct'], tp, issues);
    checkIntRange(tr.minPct, 1, 100, joinPointer(tp, 'minPct'), issues);
  } else {
    issues.push({ path: joinPointer(tp, 'kind'), code: 'INVALID_ENUM', message: `Invalid wave trigger kind "${String(k)}"` });
  }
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

  const isLabV6 = raw.schemaVersion === 6;
  if (raw.schemaVersion !== 5 && raw.schemaVersion !== 6) {
    issues.push({ path: '/schemaVersion', code: 'INVALID_VERSION', message: 'schemaVersion must be 5 or 6' });
  }
  const expectedRuleset = isLabV6 ? 'tactical-lab-v6' : 'tactical-v5';
  if (raw.ruleset !== expectedRuleset) {
    issues.push({ path: '/ruleset', code: 'INVALID_RULESET', message: `ruleset must be "${expectedRuleset}"` });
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
  const constOptionalV6 = [
    'maxStepHeightMm',
    'highGroundThresholdMm',
    'highGroundDamageBps',
    'highGroundRangeBonusMm',
  ];
  const allowedConstKeys = isLabV6 ? new Set([...constKeys, ...constOptionalV6]) : new Set(constKeys);
  let directGroundHeight: number | null = null;
  if (!isPlainObject(raw.constants)) {
    issues.push({ path: '/constants', code: 'INVALID_TYPE', message: 'constants must be an object' });
  } else {
    const c = raw.constants;
    checkAllowedKeys(c, allowedConstKeys, constKeys, '/constants', issues);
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
    if (isLabV6) {
      if (c.maxStepHeightMm !== undefined) {
        checkIntRange(c.maxStepHeightMm, 100, 2000, '/constants/maxStepHeightMm', issues);
      }
      if (c.highGroundThresholdMm !== undefined) {
        checkIntRange(c.highGroundThresholdMm, 100, 6000, '/constants/highGroundThresholdMm', issues);
      }
      if (c.highGroundDamageBps !== undefined) {
        checkIntRange(c.highGroundDamageBps, 10000, 25000, '/constants/highGroundDamageBps', issues);
      }
      if (c.highGroundRangeBonusMm !== undefined) {
        checkIntRange(c.highGroundRangeBonusMm, 0, 10000, '/constants/highGroundRangeBonusMm', issues);
      }
    }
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
  const validTacticPositions = isLabV6 ? VALID_TACTIC_POSITIONS_V6 : VALID_TACTIC_POSITIONS_V5;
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
      if (typeof tVal.positionMode !== 'string' || !validTacticPositions.has(tVal.positionMode)) {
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
  const validSkillKinds = isLabV6 ? VALID_SKILL_KINDS_V6 : VALID_SKILL_KINDS_V5;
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
      if (typeof kind !== 'string' || !validSkillKinds.has(kind)) {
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
        const validAngles = isLabV6 ? [90, 120, 150] : [90];
        if (typeof skillVal.coneDegrees !== 'number' || !validAngles.includes(skillVal.coneDegrees)) {
          issues.push({
            path: joinPointer(sp, 'coneDegrees'),
            code: 'INVALID_CONE_ANGLE',
            message: isLabV6 ? 'coneDegrees must be 90, 120, or 150' : 'coneDegrees must be 90',
          });
        }
        checkIntRange(skillVal.effectRange, 0, 100000, joinPointer(sp, 'effectRange'), issues);
      } else if (skillKind === 'selfArea') {
        checkIntRange(skillVal.damage, 1, 100000, joinPointer(sp, 'damage'), issues);
        checkIntRange(skillVal.break, 0, 100000, joinPointer(sp, 'break'), issues);
        checkIntRange(skillVal.radius, 0, 100000, joinPointer(sp, 'radius'), issues);
        checkIntRange(skillVal.minVictims, 1, 12, joinPointer(sp, 'minVictims'), issues);
      } else if (skillKind === 'shield') {
        checkIntRange(skillVal.shieldAmount, 1, 100000, joinPointer(sp, 'shieldAmount'), issues);
        checkIntRange(skillVal.durationTicks, 1, 6000, joinPointer(sp, 'durationTicks'), issues);
        if (skillVal.radius !== undefined) {
          checkIntRange(skillVal.radius, 0, 100000, joinPointer(sp, 'radius'), issues);
        }
        if (skillVal.target !== 'self' && skillVal.target !== 'ally' && skillVal.target !== 'point') {
          issues.push({ path: joinPointer(sp, 'target'), code: 'INVALID_ENUM', message: 'shield target must be self, ally, or point' });
        }
      } else if (skillKind === 'buff') {
        if (typeof skillVal.statusId !== 'string' || !VALID_BUFF_STATUSES.has(skillVal.statusId)) {
          issues.push({ path: joinPointer(sp, 'statusId'), code: 'INVALID_ENUM', message: 'buff statusId must be haste, fortify, or empower' });
        }
        checkIntRange(skillVal.magnitudeBps, 1000, 50000, joinPointer(sp, 'magnitudeBps'), issues);
        checkIntRange(skillVal.durationTicks, 1, 6000, joinPointer(sp, 'durationTicks'), issues);
        if (skillVal.radius !== undefined) {
          checkIntRange(skillVal.radius, 0, 100000, joinPointer(sp, 'radius'), issues);
        }
        if (skillVal.target !== 'self' && skillVal.target !== 'ally' && skillVal.target !== 'point') {
          issues.push({ path: joinPointer(sp, 'target'), code: 'INVALID_ENUM', message: 'buff target must be self, ally, or point' });
        }
      } else if (skillKind === 'debuff') {
        if (typeof skillVal.statusId !== 'string' || !VALID_DEBUFF_STATUSES.has(skillVal.statusId)) {
          issues.push({ path: joinPointer(sp, 'statusId'), code: 'INVALID_ENUM', message: 'debuff statusId must be slow, weaken, vulnerable, or marked' });
        }
        checkIntRange(skillVal.magnitudeBps, 1000, 50000, joinPointer(sp, 'magnitudeBps'), issues);
        checkIntRange(skillVal.durationTicks, 1, 6000, joinPointer(sp, 'durationTicks'), issues);
        if (skillVal.damage !== undefined) {
          checkIntRange(skillVal.damage, 0, 100000, joinPointer(sp, 'damage'), issues);
        }
        if (skillVal.break !== undefined) {
          checkIntRange(skillVal.break, 0, 100000, joinPointer(sp, 'break'), issues);
        }
        if (skillVal.radius !== undefined) {
          checkIntRange(skillVal.radius, 0, 100000, joinPointer(sp, 'radius'), issues);
        }
        if (skillVal.obstacleDamage !== undefined) {
          checkIntRange(skillVal.obstacleDamage, 0, 100000, joinPointer(sp, 'obstacleDamage'), issues);
        }
        if (skillVal.target !== 'enemy' && skillVal.target !== 'point') {
          issues.push({ path: joinPointer(sp, 'target'), code: 'INVALID_ENUM', message: 'debuff target must be enemy or point' });
        }
      } else if (skillKind === 'pull') {
        checkIntRange(skillVal.pullMm, 100, 10000, joinPointer(sp, 'pullMm'), issues);
        if (skillVal.damage !== undefined) {
          checkIntRange(skillVal.damage, 0, 100000, joinPointer(sp, 'damage'), issues);
        }
        if (skillVal.break !== undefined) {
          checkIntRange(skillVal.break, 0, 100000, joinPointer(sp, 'break'), issues);
        }
        if (skillVal.radius !== undefined) {
          checkIntRange(skillVal.radius, 0, 100000, joinPointer(sp, 'radius'), issues);
        }
        if (skillVal.target !== 'enemy' && skillVal.target !== 'point' && skillVal.target !== 'self') {
          issues.push({ path: joinPointer(sp, 'target'), code: 'INVALID_ENUM', message: 'pull target must be enemy, point, or self' });
        }
      } else if (skillKind === 'line') {
        checkIntRange(skillVal.lineWidthMm, 100, 6000, joinPointer(sp, 'lineWidthMm'), issues);
        checkIntRange(skillVal.damage, 1, 100000, joinPointer(sp, 'damage'), issues);
        checkIntRange(skillVal.break, 0, 100000, joinPointer(sp, 'break'), issues);
        if (skillVal.obstacleDamage !== undefined) {
          checkIntRange(skillVal.obstacleDamage, 0, 100000, joinPointer(sp, 'obstacleDamage'), issues);
        }
        if (skillVal.pierceCover !== undefined && typeof skillVal.pierceCover !== 'boolean') {
          issues.push({ path: joinPointer(sp, 'pierceCover'), code: 'INVALID_TYPE', message: 'pierceCover must be a boolean' });
        }
        if (skillVal.pierceUnits !== undefined && typeof skillVal.pierceUnits !== 'boolean') {
          issues.push({ path: joinPointer(sp, 'pierceUnits'), code: 'INVALID_TYPE', message: 'pierceUnits must be a boolean' });
        }
        if (skillVal.target !== 'direction' && skillVal.target !== 'point' && skillVal.target !== 'enemy') {
          issues.push({ path: joinPointer(sp, 'target'), code: 'INVALID_ENUM', message: 'line target must be direction, point, or enemy' });
        }
      } else if (skillKind === 'placeHazard') {
        checkIntRange(skillVal.radius, 200, 10000, joinPointer(sp, 'radius'), issues);
        checkIntRange(skillVal.durationTicks, 10, 6000, joinPointer(sp, 'durationTicks'), issues);
        checkIntRange(skillVal.pulseIntervalTicks, 1, 600, joinPointer(sp, 'pulseIntervalTicks'), issues);
        checkIntRange(skillVal.damage, 0, 100000, joinPointer(sp, 'damage'), issues);
        checkIntRange(skillVal.break, 0, 100000, joinPointer(sp, 'break'), issues);
        if (skillVal.telegraphTicks !== undefined) {
          checkIntRange(skillVal.telegraphTicks, 0, 600, joinPointer(sp, 'telegraphTicks'), issues);
        }
        if (skillVal.statusId !== undefined) {
          if (typeof skillVal.statusId !== 'string' || !VALID_DEBUFF_STATUSES.has(skillVal.statusId)) {
            issues.push({ path: joinPointer(sp, 'statusId'), code: 'INVALID_ENUM', message: 'placeHazard statusId must be slow, weaken, vulnerable, or marked' });
          }
          checkIntRange(skillVal.statusDurationTicks, 1, 6000, joinPointer(sp, 'statusDurationTicks'), issues);
          checkIntRange(skillVal.statusMagnitudeBps, 1000, 50000, joinPointer(sp, 'statusMagnitudeBps'), issues);
        }
        if (
          skillVal.affectsTeams !== undefined &&
          skillVal.affectsTeams !== 'enemy' &&
          skillVal.affectsTeams !== 'all' &&
          skillVal.affectsTeams !== 'ally'
        ) {
          issues.push({ path: joinPointer(sp, 'affectsTeams'), code: 'INVALID_ENUM', message: 'affectsTeams must be enemy, ally, or all' });
        }
        if (skillVal.target !== 'point' && skillVal.target !== 'self') {
          issues.push({ path: joinPointer(sp, 'target'), code: 'INVALID_ENUM', message: 'placeHazard target must be point or self' });
        }
      } else if (skillKind === 'cleanse') {
        if (skillVal.breakCleanse !== undefined) {
          checkIntRange(skillVal.breakCleanse, 0, 100000, joinPointer(sp, 'breakCleanse'), issues);
        }
        if (skillVal.heal !== undefined) {
          checkIntRange(skillVal.heal, 0, 100000, joinPointer(sp, 'heal'), issues);
        }
        if (skillVal.radius !== undefined) {
          checkIntRange(skillVal.radius, 0, 100000, joinPointer(sp, 'radius'), issues);
        }
        if (skillVal.target !== 'self' && skillVal.target !== 'ally' && skillVal.target !== 'point') {
          issues.push({ path: joinPointer(sp, 'target'), code: 'INVALID_ENUM', message: 'cleanse target must be self, ally, or point' });
        }
      } else if (skillKind === 'areaHeal') {
        checkIntRange(skillVal.radius, 100, 10000, joinPointer(sp, 'radius'), issues);
        checkIntRange(skillVal.heal, 1, 100000, joinPointer(sp, 'heal'), issues);
        if (skillVal.shieldAmount !== undefined) {
          checkIntRange(skillVal.shieldAmount, 0, 100000, joinPointer(sp, 'shieldAmount'), issues);
        }
        if (skillVal.durationTicks !== undefined) {
          checkIntRange(skillVal.durationTicks, 1, 6000, joinPointer(sp, 'durationTicks'), issues);
        }
        if (skillVal.target !== 'point' && skillVal.target !== 'self') {
          issues.push({ path: joinPointer(sp, 'target'), code: 'INVALID_ENUM', message: 'areaHeal target must be point or self' });
        }
      }

      const isSupportSkill =
        skillKind === 'heal' ||
        skillKind === 'vulnerability' ||
        skillKind === 'shield' ||
        skillKind === 'buff' ||
        skillKind === 'cleanse' ||
        skillKind === 'areaHeal' ||
        skillKind === 'placeHazard' ||
        skillKind === 'debuff' ||
        skillKind === 'pull';
      const del = validateDeliveryObject(
        skillVal.delivery,
        joinPointer(sp, 'delivery'),
        directGroundHeight,
        isSupportSkill,
        isLabV6,
        issues
      );
      if (del && del.type === 'lunge') {
        if (!isLabV6) {
          if (!Array.isArray(skillVal.pulseTicks) || skillVal.pulseTicks.length !== 1 || skillVal.pulseTicks[0] !== 4) {
            issues.push({
              path: joinPointer(sp, 'pulseTicks'),
              code: 'INVALID_LUNGE_PULSE',
              message: 'Lunge skills require pulseTicks to be [4]',
            });
          }
        } else if (!Array.isArray(skillVal.pulseTicks) || skillVal.pulseTicks.length !== 1) {
          issues.push({
            path: joinPointer(sp, 'pulseTicks'),
            code: 'INVALID_LUNGE_PULSE',
            message: 'Lunge skills require exactly one pulse tick',
          });
        }
      }
      if (del && skillKind === 'line' && del.type !== 'wave' && del.type !== 'direct') {
        issues.push({
          path: joinPointer(joinPointer(sp, 'delivery'), 'type'),
          code: 'INVALID_DELIVERY_FOR_KIND',
          message: 'line skills require delivery.type "wave" or "direct"',
        });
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
  const unitAllowed = new Set(
    isLabV6
      ? [...unitRequired, 'autoHeal', 'defaultTactic', 'visual', 'aiProfile']
      : [...unitRequired, 'autoHeal', 'defaultTactic']
  );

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
      if (isLabV6) {
        if (typeof role !== 'string' || !ID_RE.test(role)) {
          issues.push({ path: joinPointer(up, 'role'), code: 'INVALID_ID', message: 'Invalid unit role id' });
        }
      } else {
        if (!ALLY_ROLES.has(role) && !ENEMY_ROLES.has(role)) {
          issues.push({ path: joinPointer(up, 'role'), code: 'INVALID_ENUM', message: 'Invalid unit role' });
        } else if ((team === 'ally' && !ALLY_ROLES.has(role)) || (team === 'enemy' && !ENEMY_ROLES.has(role))) {
          issues.push({
            path: joinPointer(up, 'role'),
            code: 'ROLE_TEAM_MISMATCH',
            message: `Role "${role}" does not match team "${team}"`,
          });
        }
      }

      if (isLabV6 && unitVal.visual !== undefined) {
        const vp = joinPointer(up, 'visual');
        if (!isPlainObject(unitVal.visual)) {
          issues.push({ path: vp, code: 'INVALID_TYPE', message: 'visual must be an object' });
        } else {
          checkAllowedKeys(
            unitVal.visual,
            new Set(['model', 'portrait', 'accentColor', 'roleIcon']),
            [],
            vp,
            issues
          );
          for (const vk of ['model', 'portrait', 'accentColor', 'roleIcon'] as const) {
            const v = unitVal.visual[vk];
            if (v !== undefined && (typeof v !== 'string' || v.length === 0 || v.length > 160)) {
              issues.push({ path: joinPointer(vp, vk), code: 'INVALID_LABEL', message: `Invalid visual.${vk}` });
            } else if (vk === 'accentColor' && v !== undefined && !HEX_COLOR_RE.test(v)) {
              issues.push({
                path: joinPointer(vp, vk),
                code: 'INVALID_COLOR',
                message: 'visual.accentColor must be a hex color (#RGB to #RRGGBBAA)',
              });
            }
          }
        }
      }

      if (isLabV6 && unitVal.aiProfile !== undefined) {
        validateAiProfileObject(unitVal.aiProfile, joinPointer(up, 'aiProfile'), true, issues);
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
          isLabV6,
          issues
        );
        if (!isLabV6) {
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
        } else if (autoDelivery && autoDelivery.type !== 'swing' && autoDelivery.type !== 'direct') {
          issues.push({
            path: joinPointer(joinPointer(autoPath, 'delivery'), 'type'),
            code: 'ROLE_DELIVERY_MISMATCH',
            message: 'auto.delivery.type must be "swing" or "direct"',
          });
        }
        checkIntRange(unitVal.auto.range, 0, 100000, joinPointer(autoPath, 'range'), issues);
        checkIntRange(unitVal.auto.intervalTicks, 1, 6000, joinPointer(autoPath, 'intervalTicks'), issues);
        checkIntRange(unitVal.auto.damage, isLabV6 ? 0 : 1, 100000, joinPointer(autoPath, 'damage'), issues);
        checkIntRange(unitVal.auto.break, 0, 100000, joinPointer(autoPath, 'break'), issues);
        checkIntRange(unitVal.auto.knockbackMm, 0, 1500, joinPointer(autoPath, 'knockbackMm'), issues);
        checkIntRange(unitVal.auto.castPushbackTicks, 0, 30, joinPointer(autoPath, 'castPushbackTicks'), issues);
      }

      // autoHeal
      if (unitVal.autoHeal !== undefined) {
        const ahPath = joinPointer(up, 'autoHeal');
        if (!isLabV6 && role !== 'support') {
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
            isLabV6,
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
          if (!isLabV6) {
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
  }

  // Reject unreferenced skills in strict v5 mode
  if (!isLabV6 && isPlainObject(raw.skills)) {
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

function validateObjectiveObject(
  obj: unknown,
  path: string,
  isLabV6: boolean,
  allyCount: number,
  allUnitIds: ReadonlySet<string>,
  validZoneKinds: ReadonlyMap<string, TerrainZoneKind>,
  validObstaclesById: ReadonlyMap<string, ObstacleState>,
  captureZoneUncontestedMap: Map<string, { value: boolean; unitIdsKey: string; path: string }>,
  depth: number,
  issues: ValidationIssue[]
): void {
  if (!isPlainObject(obj)) {
    issues.push({ path, code: 'INVALID_TYPE', message: 'objective must be an object' });
    return;
  }
  const minAllyMax = Math.max(1, isLabV6 ? allyCount : 4);
  if (!isLabV6) {
    checkAllowedKeys(
      obj,
      new Set(['kind', 'minimumSurvivingAllies']),
      ['kind', 'minimumSurvivingAllies'],
      path,
      issues
    );
    if (obj.kind !== 'eliminateAll') {
      issues.push({
        path: joinPointer(path, 'kind'),
        code: 'INVALID_ENUM',
        message: 'objective.kind must be "eliminateAll"',
      });
    }
    checkIntRange(obj.minimumSurvivingAllies, 1, 4, joinPointer(path, 'minimumSurvivingAllies'), issues);
    return;
  }

  const kind = obj.kind;
  if (kind === 'eliminateAll') {
    checkAllowedKeys(
      obj,
      new Set(['kind', 'minimumSurvivingAllies', 'requireClearWaves']),
      ['kind', 'minimumSurvivingAllies'],
      path,
      issues
    );
    checkIntRange(obj.minimumSurvivingAllies, 1, minAllyMax, joinPointer(path, 'minimumSurvivingAllies'), issues);
    if (obj.requireClearWaves !== undefined && typeof obj.requireClearWaves !== 'boolean') {
      issues.push({ path: joinPointer(path, 'requireClearWaves'), code: 'INVALID_TYPE', message: 'requireClearWaves must be boolean' });
    }
  } else if (kind === 'defeatTargets') {
    checkAllowedKeys(
      obj,
      new Set(['kind', 'targetIds', 'minimumSurvivingAllies']),
      ['kind', 'targetIds', 'minimumSurvivingAllies'],
      path,
      issues
    );
    checkIntRange(obj.minimumSurvivingAllies, 1, minAllyMax, joinPointer(path, 'minimumSurvivingAllies'), issues);
    if (!Array.isArray(obj.targetIds) || obj.targetIds.length === 0) {
      issues.push({ path: joinPointer(path, 'targetIds'), code: 'INVALID_TYPE', message: 'targetIds must be a non-empty array' });
    } else {
      for (let i = 0; i < obj.targetIds.length; i++) {
        const tid = obj.targetIds[i];
        if (typeof tid !== 'string' || !allUnitIds.has(tid)) {
          issues.push({
            path: joinPointer(joinPointer(path, 'targetIds'), i),
            code: 'UNKNOWN_UNIT_REF',
            message: `Unknown target unit "${String(tid)}"`,
          });
        }
      }
    }
  } else if (kind === 'captureZone') {
    checkAllowedKeys(
      obj,
      new Set(['kind', 'zoneIds', 'holdTicks', 'requireUncontested', 'unitIds', 'minimumSurvivingAllies']),
      ['kind', 'zoneIds', 'holdTicks', 'minimumSurvivingAllies'],
      path,
      issues
    );
    checkIntRange(obj.minimumSurvivingAllies, 1, minAllyMax, joinPointer(path, 'minimumSurvivingAllies'), issues);
    checkIntRange(obj.holdTicks, 1, 36000, joinPointer(path, 'holdTicks'), issues);
    if (obj.requireUncontested !== undefined && typeof obj.requireUncontested !== 'boolean') {
      issues.push({ path: joinPointer(path, 'requireUncontested'), code: 'INVALID_TYPE', message: 'requireUncontested must be boolean' });
    }
    if (obj.unitIds !== undefined) {
      if (!Array.isArray(obj.unitIds) || obj.unitIds.length === 0) {
        issues.push({ path: joinPointer(path, 'unitIds'), code: 'INVALID_TYPE', message: 'captureZone unitIds must be a non-empty array' });
      } else {
        for (let i = 0; i < obj.unitIds.length; i++) {
          const uid = obj.unitIds[i];
          if (typeof uid !== 'string' || !allUnitIds.has(uid)) {
            issues.push({
              path: joinPointer(joinPointer(path, 'unitIds'), i),
              code: 'UNKNOWN_UNIT_REF',
              message: `Unknown captureZone unitId "${String(uid)}"`,
            });
          }
        }
      }
    }
    const effUncontested = typeof obj.requireUncontested === 'boolean' ? obj.requireUncontested : true;
    const effUnitIdsKey =
      Array.isArray(obj.unitIds) && obj.unitIds.length > 0
        ? Array.from(new Set(obj.unitIds.filter((u): u is string => typeof u === 'string'))).sort(asciiCompare).join(',')
        : '*';
    if (!Array.isArray(obj.zoneIds) || obj.zoneIds.length === 0) {
      issues.push({ path: joinPointer(path, 'zoneIds'), code: 'INVALID_TYPE', message: 'zoneIds must be a non-empty array' });
    } else {
      for (let i = 0; i < obj.zoneIds.length; i++) {
        const zid = obj.zoneIds[i];
        const zPtr = joinPointer(joinPointer(path, 'zoneIds'), i);
        if (typeof zid !== 'string' || !validZoneKinds.has(zid)) {
          issues.push({
            path: zPtr,
            code: 'UNKNOWN_ZONE_REF',
            message: `Unknown capture zone "${String(zid)}"`,
          });
        } else if (validZoneKinds.get(zid) !== 'capture') {
          issues.push({
            path: zPtr,
            code: 'INVALID_OBJECTIVE_ZONE',
            message: `Zone "${zid}" has kind "${validZoneKinds.get(zid)}", expected "capture"`,
          });
        } else {
          const prev = captureZoneUncontestedMap.get(zid);
          if (prev) {
            if (prev.value !== effUncontested) {
              issues.push({
                path: joinPointer(path, 'requireUncontested'),
                code: 'CONFLICTING_CAPTURE_RULE',
                message: `Conflicting requireUncontested (${effUncontested} vs ${prev.value} at ${prev.path}) for capture zone "${zid}"`,
              });
            }
            if (prev.unitIdsKey !== effUnitIdsKey) {
              issues.push({
                path: joinPointer(path, 'unitIds'),
                code: 'CONFLICTING_CAPTURE_RULE',
                message: `Conflicting unitIds whitelist ([${effUnitIdsKey}] vs [${prev.unitIdsKey}] at ${prev.path}) for capture zone "${zid}"`,
              });
            }
          } else {
            captureZoneUncontestedMap.set(zid, { value: effUncontested, unitIdsKey: effUnitIdsKey, path });
          }
        }
      }
    }
  } else if (kind === 'defendTarget') {
    checkAllowedKeys(
      obj,
      new Set([
        'kind',
        'targetUnitId',
        'zoneId',
        'surviveTicks',
        'breachTicks',
        'requireClearWaves',
        'minimumSurvivingAllies',
      ]),
      ['kind', 'surviveTicks', 'minimumSurvivingAllies'],
      path,
      issues
    );
    checkIntRange(obj.minimumSurvivingAllies, 1, minAllyMax, joinPointer(path, 'minimumSurvivingAllies'), issues);
    checkIntRange(obj.surviveTicks, 1, 36000, joinPointer(path, 'surviveTicks'), issues);
    if (obj.breachTicks !== undefined) {
      checkIntRange(obj.breachTicks, 1, 36000, joinPointer(path, 'breachTicks'), issues);
    }
    if (obj.requireClearWaves !== undefined && typeof obj.requireClearWaves !== 'boolean') {
      issues.push({ path: joinPointer(path, 'requireClearWaves'), code: 'INVALID_TYPE', message: 'requireClearWaves must be boolean' });
    }
    if (obj.targetUnitId === undefined && obj.zoneId === undefined) {
      issues.push({ path, code: 'MISSING_FIELD', message: 'defendTarget requires targetUnitId or zoneId' });
    }
    if (obj.targetUnitId !== undefined && (typeof obj.targetUnitId !== 'string' || !allUnitIds.has(obj.targetUnitId))) {
      issues.push({
        path: joinPointer(path, 'targetUnitId'),
        code: 'UNKNOWN_UNIT_REF',
        message: `Unknown defend targetUnitId "${String(obj.targetUnitId)}"`,
      });
    }
    if (obj.zoneId !== undefined) {
      if (typeof obj.zoneId !== 'string' || !validZoneKinds.has(obj.zoneId)) {
        issues.push({
          path: joinPointer(path, 'zoneId'),
          code: 'UNKNOWN_ZONE_REF',
          message: `Unknown defend zoneId "${String(obj.zoneId)}"`,
        });
      } else if (validZoneKinds.get(obj.zoneId) !== 'capture') {
        issues.push({
          path: joinPointer(path, 'zoneId'),
          code: 'INVALID_OBJECTIVE_ZONE',
          message: `Defend zone "${obj.zoneId}" has kind "${validZoneKinds.get(obj.zoneId)}", expected "capture"`,
        });
      }
    }
  } else if (kind === 'survive') {
    checkAllowedKeys(
      obj,
      new Set(['kind', 'surviveTicks', 'minimumSurvivingAllies']),
      ['kind', 'surviveTicks', 'minimumSurvivingAllies'],
      path,
      issues
    );
    checkIntRange(obj.minimumSurvivingAllies, 1, minAllyMax, joinPointer(path, 'minimumSurvivingAllies'), issues);
    checkIntRange(obj.surviveTicks, 1, 36000, joinPointer(path, 'surviveTicks'), issues);
  } else if (kind === 'destroyObstacles') {
    checkAllowedKeys(
      obj,
      new Set(['kind', 'obstacleIds', 'minimumSurvivingAllies']),
      ['kind', 'obstacleIds', 'minimumSurvivingAllies'],
      path,
      issues
    );
    checkIntRange(obj.minimumSurvivingAllies, 1, minAllyMax, joinPointer(path, 'minimumSurvivingAllies'), issues);
    if (!Array.isArray(obj.obstacleIds) || obj.obstacleIds.length === 0) {
      issues.push({ path: joinPointer(path, 'obstacleIds'), code: 'INVALID_TYPE', message: 'obstacleIds must be a non-empty array' });
    } else {
      for (let i = 0; i < obj.obstacleIds.length; i++) {
        const oid = obj.obstacleIds[i];
        const oPtr = joinPointer(joinPointer(path, 'obstacleIds'), i);
        if (typeof oid !== 'string' || !validObstaclesById.has(oid)) {
          issues.push({
            path: oPtr,
            code: 'UNKNOWN_OBSTACLE_REF',
            message: `Unknown obstacle "${String(oid)}"`,
          });
        } else if (validObstaclesById.get(oid)!.maxHp <= 0) {
          issues.push({
            path: oPtr,
            code: 'INVALID_OBJECTIVE_OBSTACLE',
            message: `Obstacle "${oid}" is indestructible (maxHp === 0) and cannot be a destroyObstacles target`,
          });
        }
      }
    }
  } else if (kind === 'compound') {
    checkAllowedKeys(
      obj,
      new Set(['kind', 'mode', 'subObjectives', 'minimumSurvivingAllies']),
      ['kind', 'mode', 'subObjectives', 'minimumSurvivingAllies'],
      path,
      issues
    );
    checkIntRange(obj.minimumSurvivingAllies, 1, minAllyMax, joinPointer(path, 'minimumSurvivingAllies'), issues);
    if (obj.mode !== 'all' && obj.mode !== 'any') {
      issues.push({ path: joinPointer(path, 'mode'), code: 'INVALID_ENUM', message: 'compound mode must be all or any' });
    }
    if (depth >= 2) {
      issues.push({ path, code: 'MAX_DEPTH_EXCEEDED', message: 'compound objective nesting exceeds maximum depth 2' });
    } else if (!Array.isArray(obj.subObjectives) || obj.subObjectives.length === 0) {
      issues.push({ path: joinPointer(path, 'subObjectives'), code: 'INVALID_TYPE', message: 'subObjectives must be a non-empty array' });
    } else {
      for (let i = 0; i < obj.subObjectives.length; i++) {
        validateObjectiveObject(
          obj.subObjectives[i],
          joinPointer(joinPointer(path, 'subObjectives'), i),
          isLabV6,
          allyCount,
          allUnitIds,
          validZoneKinds,
          validObstaclesById,
          captureZoneUncontestedMap,
          depth + 1,
          issues
        );
      }
    }
  } else {
    issues.push({ path: joinPointer(path, 'kind'), code: 'INVALID_ENUM', message: `Invalid objective kind "${String(kind)}"` });
  }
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

  const isLabV6 = tuning.schemaVersion === 6;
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
  const rootAllowed = isLabV6
    ? new Set([...rootReq, 'platforms', 'ramps', 'terrainZones', 'waves'])
    : new Set(rootReq);
  checkAllowedKeys(raw, rootAllowed, rootReq, '', issues);

  if (raw.schemaVersion !== tuning.schemaVersion) {
    issues.push({
      path: '/schemaVersion',
      code: 'INVALID_VERSION',
      message: `schemaVersion must be ${tuning.schemaVersion}`,
    });
  }
  if (raw.ruleset !== tuning.ruleset) {
    issues.push({
      path: '/ruleset',
      code: 'INVALID_RULESET',
      message: `ruleset must be "${tuning.ruleset}"`,
    });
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

  let maxUnitRadius = 200;
  for (const u of Object.values(tuning.units)) {
    if (u.radius > maxUnitRadius) maxUnitRadius = u.radius;
  }

  const globalIds = new Set<string>();
  const validObstacles: ObstacleState[] = [];
  const validObstacleIds = new Set<string>();
  const validObstaclesById = new Map<string, ObstacleState>();
  const validPlatforms: PlatformConfig[] = [];
  const validRamps: RampConfig[] = [];
  const validZoneIds = new Set<string>();
  const validZoneKinds = new Map<string, TerrainZoneKind>();
  const deferredTriggerChecks: Array<{ trigger: Record<string, unknown>; path: string }> = [];
  const spawnAiProfileChecks: Array<{ path: string; targetZoneId?: string; targetUnitId?: string }> = [];

  // Validate obstacles first so spawn & anchor checks can use them
  const maxObstacles = isLabV6 ? 48 : 24;
  if (!Array.isArray(raw.obstacles)) {
    issues.push({ path: '/obstacles', code: 'INVALID_TYPE', message: 'obstacles must be an array' });
  } else {
    if (raw.obstacles.length > maxObstacles) {
      issues.push({
        path: '/obstacles',
        code: 'TOO_MANY_OBSTACLES',
        message: `At most ${maxObstacles} obstacles allowed`,
      });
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
        validObstacleIds.add(obs.id);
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
        validObstaclesById.set(obsState.id, obsState);
      }
    }
  }

  // Validate v6 greybox platforms, ramps, and terrainZones
  if (isLabV6 && raw.platforms !== undefined) {
    if (!Array.isArray(raw.platforms)) {
      issues.push({ path: '/platforms', code: 'INVALID_TYPE', message: 'platforms must be an array' });
    } else {
      if (raw.platforms.length > 32) {
        issues.push({ path: '/platforms', code: 'TOO_MANY_PLATFORMS', message: 'At most 32 platforms allowed' });
      }
      const pReq = ['id', 'minX', 'maxX', 'minZ', 'maxZ', 'elevationMm'];
      const pAllowed = new Set([...pReq, 'label']);
      for (let i = 0; i < raw.platforms.length; i++) {
        const p = raw.platforms[i];
        const pp = joinPointer('/platforms', i);
        if (!isPlainObject(p)) {
          issues.push({ path: pp, code: 'INVALID_TYPE', message: 'Platform must be an object' });
          continue;
        }
        checkAllowedKeys(p, pAllowed, pReq, pp, issues);
        if (typeof p.id !== 'string' || !ID_RE.test(p.id)) {
          issues.push({ path: joinPointer(pp, 'id'), code: 'INVALID_ID', message: 'Invalid platform id' });
        } else if (globalIds.has(p.id)) {
          issues.push({ path: joinPointer(pp, 'id'), code: 'DUPLICATE_ID', message: `Duplicate id "${p.id}"` });
        } else {
          globalIds.add(p.id);
        }
        if (p.label !== undefined && !isValidLabel(p.label)) {
          issues.push({ path: joinPointer(pp, 'label'), code: 'INVALID_LABEL', message: 'Invalid platform label' });
        }
        const minXOk = checkIntRange(p.minX, 0, arenaOk ? arenaWidth : 100000, joinPointer(pp, 'minX'), issues);
        const maxXOk = checkIntRange(p.maxX, 0, arenaOk ? arenaWidth : 100000, joinPointer(pp, 'maxX'), issues);
        const minZOk = checkIntRange(p.minZ, 0, arenaOk ? arenaDepth : 100000, joinPointer(pp, 'minZ'), issues);
        const maxZOk = checkIntRange(p.maxZ, 0, arenaOk ? arenaDepth : 100000, joinPointer(pp, 'maxZ'), issues);
        const elOk = checkIntRange(p.elevationMm, 200, 6000, joinPointer(pp, 'elevationMm'), issues);
        if (minXOk && maxXOk && (p.minX as number) >= (p.maxX as number)) {
          issues.push({ path: joinPointer(pp, 'maxX'), code: 'INVALID_BOUNDS', message: 'maxX must be > minX' });
        }
        if (minZOk && maxZOk && (p.minZ as number) >= (p.maxZ as number)) {
          issues.push({ path: joinPointer(pp, 'maxZ'), code: 'INVALID_BOUNDS', message: 'maxZ must be > minZ' });
        }
        if (minXOk && maxXOk && minZOk && maxZOk && elOk && typeof p.id === 'string') {
          const pc = p as unknown as PlatformConfig;
          for (const prev of validPlatforms) {
            if (pc.minX < prev.maxX && prev.minX < pc.maxX && pc.minZ < prev.maxZ && prev.minZ < pc.maxZ) {
              issues.push({
                path: pp,
                code: 'OVERLAPPING_PLATFORM',
                message: `Platform "${pc.id}" overlaps platform "${prev.id}"`,
              });
            }
          }
          validPlatforms.push(pc);
        }
      }
    }
  }

  if (isLabV6 && raw.ramps !== undefined) {
    if (!Array.isArray(raw.ramps)) {
      issues.push({ path: '/ramps', code: 'INVALID_TYPE', message: 'ramps must be an array' });
    } else {
      if (raw.ramps.length > 32) {
        issues.push({ path: '/ramps', code: 'TOO_MANY_RAMPS', message: 'At most 32 ramps allowed' });
      }
      const rReq = ['id', 'minX', 'maxX', 'minZ', 'maxZ', 'fromElevationMm', 'toElevationMm', 'axis', 'ascendingDir'];
      const rAllowed = new Set([...rReq, 'label']);
      for (let i = 0; i < raw.ramps.length; i++) {
        const r = raw.ramps[i];
        const rp = joinPointer('/ramps', i);
        if (!isPlainObject(r)) {
          issues.push({ path: rp, code: 'INVALID_TYPE', message: 'Ramp must be an object' });
          continue;
        }
        checkAllowedKeys(r, rAllowed, rReq, rp, issues);
        if (typeof r.id !== 'string' || !ID_RE.test(r.id)) {
          issues.push({ path: joinPointer(rp, 'id'), code: 'INVALID_ID', message: 'Invalid ramp id' });
        } else if (globalIds.has(r.id)) {
          issues.push({ path: joinPointer(rp, 'id'), code: 'DUPLICATE_ID', message: `Duplicate id "${r.id}"` });
        } else {
          globalIds.add(r.id);
        }
        if (r.label !== undefined && !isValidLabel(r.label)) {
          issues.push({ path: joinPointer(rp, 'label'), code: 'INVALID_LABEL', message: 'Invalid ramp label' });
        }
        const minXOk = checkIntRange(r.minX, 0, arenaOk ? arenaWidth : 100000, joinPointer(rp, 'minX'), issues);
        const maxXOk = checkIntRange(r.maxX, 0, arenaOk ? arenaWidth : 100000, joinPointer(rp, 'maxX'), issues);
        const minZOk = checkIntRange(r.minZ, 0, arenaOk ? arenaDepth : 100000, joinPointer(rp, 'minZ'), issues);
        const maxZOk = checkIntRange(r.maxZ, 0, arenaOk ? arenaDepth : 100000, joinPointer(rp, 'maxZ'), issues);
        const fOk = checkIntRange(r.fromElevationMm, 0, 6000, joinPointer(rp, 'fromElevationMm'), issues);
        const tOk = checkIntRange(r.toElevationMm, 0, 6000, joinPointer(rp, 'toElevationMm'), issues);
        if (fOk && tOk && r.fromElevationMm === r.toElevationMm) {
          issues.push({
            path: joinPointer(rp, 'toElevationMm'),
            code: 'INVALID_RAMP_ELEVATION',
            message: 'Ramp fromElevationMm and toElevationMm must differ',
          });
        }
        if (r.axis !== 'x' && r.axis !== 'z') {
          issues.push({ path: joinPointer(rp, 'axis'), code: 'INVALID_ENUM', message: 'Ramp axis must be x or z' });
        }
        if (r.ascendingDir !== 1 && r.ascendingDir !== -1) {
          issues.push({
            path: joinPointer(rp, 'ascendingDir'),
            code: 'INVALID_ENUM',
            message: 'Ramp ascendingDir must be 1 or -1',
          });
        }
        if (minXOk && maxXOk && (r.minX as number) >= (r.maxX as number)) {
          issues.push({ path: joinPointer(rp, 'maxX'), code: 'INVALID_BOUNDS', message: 'maxX must be > minX' });
        }
        if (minZOk && maxZOk && (r.minZ as number) >= (r.maxZ as number)) {
          issues.push({ path: joinPointer(rp, 'maxZ'), code: 'INVALID_BOUNDS', message: 'maxZ must be > minZ' });
        }
        if (minXOk && maxXOk && minZOk && maxZOk && typeof r.id === 'string') {
          const rc = r as unknown as RampConfig;
          for (const prev of validRamps) {
            if (rc.minX < prev.maxX && prev.minX < rc.maxX && rc.minZ < prev.maxZ && prev.minZ < rc.maxZ) {
              issues.push({
                path: rp,
                code: 'OVERLAPPING_RAMP',
                message: `Ramp "${rc.id}" overlaps ramp "${prev.id}"`,
              });
            }
          }
          validRamps.push(rc);
        }
      }
    }
  }

  if (isLabV6 && raw.terrainZones !== undefined) {
    if (!Array.isArray(raw.terrainZones)) {
      issues.push({ path: '/terrainZones', code: 'INVALID_TYPE', message: 'terrainZones must be an array' });
    } else {
      if (raw.terrainZones.length > 48) {
        issues.push({ path: '/terrainZones', code: 'TOO_MANY_ZONES', message: 'At most 48 terrainZones allowed' });
      }
      for (let i = 0; i < raw.terrainZones.length; i++) {
        const z = raw.terrainZones[i];
        const zp = joinPointer('/terrainZones', i);
        if (!isPlainObject(z)) {
          issues.push({ path: zp, code: 'INVALID_TYPE', message: 'Terrain zone must be an object' });
          continue;
        }
        const kind = z.kind;
        const shape = z.shape;
        if (kind !== 'slow' && kind !== 'boost' && kind !== 'hazard' && kind !== 'capture') {
          issues.push({ path: joinPointer(zp, 'kind'), code: 'INVALID_ENUM', message: 'Invalid terrain zone kind' });
          continue;
        }
        if (shape !== 'rect' && shape !== 'circle') {
          issues.push({ path: joinPointer(zp, 'shape'), code: 'INVALID_ENUM', message: 'Invalid terrain zone shape' });
          continue;
        }
        const geomReq = shape === 'rect' ? ['minX', 'maxX', 'minZ', 'maxZ'] : ['x', 'z', 'radius'];
        const kindReq =
          kind === 'slow' || kind === 'boost'
            ? ['moveCostBps']
            : kind === 'hazard'
              ? [
                  'damagePerPulse',
                  'breakPerPulse',
                  'pulseIntervalTicks',
                  'initialDelayTicks',
                  'activeDurationTicks',
                  'inactiveDurationTicks',
                  'telegraphTicks',
                  'affectsTeams',
                ]
              : [];
        const kindOpt =
          kind === 'hazard'
            ? ['statusId', 'statusDurationTicks', 'statusMagnitudeBps', 'knockbackMm', 'activationTrigger', 'label']
            : ['label'];
        const req = ['id', 'kind', 'shape', ...geomReq, ...kindReq];
        checkAllowedKeys(z, new Set([...req, ...kindOpt]), req, zp, issues);

        if (typeof z.id !== 'string' || !ID_RE.test(z.id)) {
          issues.push({ path: joinPointer(zp, 'id'), code: 'INVALID_ID', message: 'Invalid terrain zone id' });
        } else if (globalIds.has(z.id)) {
          issues.push({ path: joinPointer(zp, 'id'), code: 'DUPLICATE_ID', message: `Duplicate id "${z.id}"` });
        } else {
          globalIds.add(z.id);
          validZoneIds.add(z.id);
          validZoneKinds.set(z.id, kind);
        }
        if (z.label !== undefined && !isValidLabel(z.label)) {
          issues.push({ path: joinPointer(zp, 'label'), code: 'INVALID_LABEL', message: 'Invalid terrain zone label' });
        }
        if (shape === 'rect') {
          const minXOk = checkIntRange(z.minX, 0, arenaOk ? arenaWidth : 100000, joinPointer(zp, 'minX'), issues);
          const maxXOk = checkIntRange(z.maxX, 0, arenaOk ? arenaWidth : 100000, joinPointer(zp, 'maxX'), issues);
          const minZOk = checkIntRange(z.minZ, 0, arenaOk ? arenaDepth : 100000, joinPointer(zp, 'minZ'), issues);
          const maxZOk = checkIntRange(z.maxZ, 0, arenaOk ? arenaDepth : 100000, joinPointer(zp, 'maxZ'), issues);
          if (minXOk && maxXOk && (z.minX as number) >= (z.maxX as number)) {
            issues.push({ path: joinPointer(zp, 'maxX'), code: 'INVALID_BOUNDS', message: 'maxX must be > minX' });
          }
          if (minZOk && maxZOk && (z.minZ as number) >= (z.maxZ as number)) {
            issues.push({ path: joinPointer(zp, 'maxZ'), code: 'INVALID_BOUNDS', message: 'maxZ must be > minZ' });
          }
        } else {
          checkIntRange(z.x, 0, arenaOk ? arenaWidth : 100000, joinPointer(zp, 'x'), issues);
          checkIntRange(z.z, 0, arenaOk ? arenaDepth : 100000, joinPointer(zp, 'z'), issues);
          checkIntRange(z.radius, 200, 30000, joinPointer(zp, 'radius'), issues);
        }

        if (kind === 'slow') {
          checkIntRange(z.moveCostBps, 2000, 9999, joinPointer(zp, 'moveCostBps'), issues);
        } else if (kind === 'boost') {
          checkIntRange(z.moveCostBps, 10001, 25000, joinPointer(zp, 'moveCostBps'), issues);
        } else if (kind === 'hazard') {
          checkIntRange(z.damagePerPulse, 0, 100000, joinPointer(zp, 'damagePerPulse'), issues);
          checkIntRange(z.breakPerPulse, 0, 100000, joinPointer(zp, 'breakPerPulse'), issues);
          checkIntRange(z.pulseIntervalTicks, 1, 600, joinPointer(zp, 'pulseIntervalTicks'), issues);
          checkIntRange(z.initialDelayTicks, 0, 6000, joinPointer(zp, 'initialDelayTicks'), issues);
          checkIntRange(z.activeDurationTicks, 1, 6000, joinPointer(zp, 'activeDurationTicks'), issues);
          checkIntRange(z.inactiveDurationTicks, 0, 6000, joinPointer(zp, 'inactiveDurationTicks'), issues);
          checkIntRange(z.telegraphTicks, 0, 600, joinPointer(zp, 'telegraphTicks'), issues);
          if (z.affectsTeams !== 'all' && z.affectsTeams !== 'ally' && z.affectsTeams !== 'enemy') {
            issues.push({ path: joinPointer(zp, 'affectsTeams'), code: 'INVALID_ENUM', message: 'affectsTeams must be all, ally, or enemy' });
          }
          if (z.statusId !== undefined) {
            if (typeof z.statusId !== 'string' || !VALID_DEBUFF_STATUSES.has(z.statusId)) {
              issues.push({ path: joinPointer(zp, 'statusId'), code: 'INVALID_ENUM', message: 'Invalid hazard statusId' });
            }
            checkIntRange(z.statusDurationTicks, 1, 6000, joinPointer(zp, 'statusDurationTicks'), issues);
            checkIntRange(z.statusMagnitudeBps, 1000, 50000, joinPointer(zp, 'statusMagnitudeBps'), issues);
          }
          if (z.knockbackMm !== undefined) {
            checkIntRange(z.knockbackMm, 0, 1500, joinPointer(zp, 'knockbackMm'), issues);
          }
          if (z.activationTrigger !== undefined) {
            const atp = joinPointer(zp, 'activationTrigger');
            if (!isPlainObject(z.activationTrigger)) {
              issues.push({ path: atp, code: 'INVALID_TYPE', message: 'activationTrigger must be an object' });
            } else {
              deferredTriggerChecks.push({ trigger: z.activationTrigger, path: atp });
            }
          }
        }
        void (z as unknown as TerrainZoneConfig);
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
  const allUnitIds = new Set<string>();
  const spawnReq = ['id', 'unit', 'x', 'z', 'facing'];
  const spawnAllowed = new Set(
    isLabV6
      ? [...spawnReq, 'startHp', 'startEnergy', 'startBreak', 'tactic', 'aiControlled', 'aiProfile']
      : [...spawnReq, 'startHp', 'startEnergy', 'startBreak', 'tactic', 'aiControlled']
  );

  const validateSingleSpawn = (
    sp: unknown,
    spPath: string,
    expectedTeam: Team | null,
    idx: number,
    out: ParsedSpawn[]
  ): void => {
    if (!isPlainObject(sp)) {
      issues.push({ path: spPath, code: 'INVALID_TYPE', message: 'Spawn must be an object' });
      return;
    }
    checkAllowedKeys(sp, spawnAllowed, spawnReq, spPath, issues);
    if (typeof sp.id !== 'string' || !ID_RE.test(sp.id)) {
      issues.push({ path: joinPointer(spPath, 'id'), code: 'INVALID_ID', message: 'Invalid spawn id' });
    } else {
      if (globalIds.has(sp.id)) {
        issues.push({ path: joinPointer(spPath, 'id'), code: 'DUPLICATE_ID', message: `Duplicate id "${sp.id}"` });
      } else {
        globalIds.add(sp.id);
        allUnitIds.add(sp.id);
      }
      if (!isLabV6 && expectedTeam === 'ally' && idx < CANONICAL_ALLY_IDS.length) {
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
      if (expectedTeam !== null && unitCfg.team !== expectedTeam) {
        issues.push({
          path: joinPointer(spPath, 'unit'),
          code: 'TEAM_MISMATCH',
          message: `Unit "${sp.unit}" belongs to team "${unitCfg.team}", expected "${expectedTeam}"`,
        });
      }
      if (
        !isLabV6 &&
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
      if (isLabV6 && sp.aiProfile !== undefined) {
        const ap = joinPointer(spPath, 'aiProfile');
        validateAiProfileObject(sp.aiProfile, ap, !unitCfg.aiProfile?.behavior, issues);
        if (isPlainObject(sp.aiProfile)) {
          spawnAiProfileChecks.push({
            path: ap,
            ...(typeof sp.aiProfile.targetZoneId === 'string' ? { targetZoneId: sp.aiProfile.targetZoneId } : {}),
            ...(typeof sp.aiProfile.targetUnitId === 'string' ? { targetUnitId: sp.aiProfile.targetUnitId } : {}),
          });
        }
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
  };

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
    if (expectedTeam === 'ally') {
      if (!isLabV6 && list.length !== 4) {
        issues.push({ path: basePath, code: 'INVALID_ALLY_COUNT', message: 'Scenario must define exactly 4 allies' });
      } else if (isLabV6 && (list.length < 1 || list.length > 12)) {
        issues.push({ path: basePath, code: 'INVALID_ALLY_COUNT', message: 'Scenario must define 1..12 allies' });
      }
    }
    if (expectedTeam === 'enemy') {
      if (!isLabV6 && (list.length < 1 || list.length > 12)) {
        issues.push({ path: basePath, code: 'INVALID_ENEMY_COUNT', message: 'Scenario must define 1..12 enemies' });
      } else if (isLabV6 && list.length > 24) {
        issues.push({ path: basePath, code: 'INVALID_ENEMY_COUNT', message: 'Scenario must define at most 24 initial enemies' });
      }
    }
    for (let idx = 0; idx < list.length; idx++) {
      validateSingleSpawn(list[idx], joinPointer(basePath, idx), expectedTeam, idx, out);
    }
  };

  validateSpawnList(raw.allies, 'ally', '/allies', allySpawns);
  validateSpawnList(raw.enemies, 'enemy', '/enemies', enemySpawns);

  // Validate v6 waves (first collect wave spawn IDs so triggers/objectives can reference them)
  if (isLabV6 && raw.waves !== undefined) {
    if (!Array.isArray(raw.waves)) {
      issues.push({ path: '/waves', code: 'INVALID_TYPE', message: 'waves must be an array' });
    } else {
      if (raw.waves.length > 32) {
        issues.push({ path: '/waves', code: 'TOO_MANY_WAVES', message: 'At most 32 waves allowed' });
      }
      const wReq = ['id', 'trigger', 'spawns'];
      const wAllowed = new Set([...wReq, 'label', 'telegraphTicks']);
      for (let wi = 0; wi < raw.waves.length; wi++) {
        const w = raw.waves[wi];
        const wp = joinPointer('/waves', wi);
        if (!isPlainObject(w)) {
          issues.push({ path: wp, code: 'INVALID_TYPE', message: 'Wave must be an object' });
          continue;
        }
        checkAllowedKeys(w, wAllowed, wReq, wp, issues);
        if (typeof w.id !== 'string' || !ID_RE.test(w.id)) {
          issues.push({ path: joinPointer(wp, 'id'), code: 'INVALID_ID', message: 'Invalid wave id' });
        } else if (globalIds.has(w.id)) {
          issues.push({ path: joinPointer(wp, 'id'), code: 'DUPLICATE_ID', message: `Duplicate id "${w.id}"` });
        } else {
          globalIds.add(w.id);
        }
        if (w.label !== undefined && !isValidLabel(w.label)) {
          issues.push({ path: joinPointer(wp, 'label'), code: 'INVALID_LABEL', message: 'Invalid wave label' });
        }
        if (w.telegraphTicks !== undefined) {
          checkIntRange(w.telegraphTicks, 0, 600, joinPointer(wp, 'telegraphTicks'), issues);
        }
        const tp = joinPointer(wp, 'trigger');
        if (!isPlainObject(w.trigger)) {
          issues.push({ path: tp, code: 'INVALID_TYPE', message: 'Wave trigger must be an object' });
        } else {
          deferredTriggerChecks.push({ trigger: w.trigger, path: tp });
        }
        const wsp = joinPointer(wp, 'spawns');
        if (!Array.isArray(w.spawns) || w.spawns.length === 0 || w.spawns.length > 16) {
          issues.push({ path: wsp, code: 'INVALID_WAVE_SPAWNS', message: 'Wave spawns must contain 1..16 entries' });
        } else {
          const waveParsed: ParsedSpawn[] = [];
          for (let si = 0; si < w.spawns.length; si++) {
            validateSingleSpawn(w.spawns[si], joinPointer(wsp, si), null, si, waveParsed);
          }
        }
      }
    }
  }

  // Validate wave & hazard trigger references now that all unit/zone/obstacle IDs are registered
  for (const { trigger: tr, path: tp } of deferredTriggerChecks) {
    validateTriggerObject(tr, tp, allUnitIds, validZoneIds, validObstacleIds, issues);
  }

  // Validate aiProfile.targetZoneId and aiProfile.targetUnitId references (both UnitConfig & SpawnConfig overrides)
  if (isLabV6) {
    for (const [unitId, uCfg] of Object.entries(tuning.units)) {
      if (!uCfg.aiProfile) continue;
      const ap = joinPointer(joinPointer('/units', unitId), 'aiProfile');
      if (uCfg.aiProfile.targetZoneId !== undefined && !validZoneIds.has(uCfg.aiProfile.targetZoneId)) {
        issues.push({
          path: joinPointer(ap, 'targetZoneId'),
          code: 'UNKNOWN_ZONE_REF',
          message: `Unit "${unitId}" aiProfile.targetZoneId "${uCfg.aiProfile.targetZoneId}" does not match any scenario terrainZone`,
        });
      }
      if (uCfg.aiProfile.targetUnitId !== undefined && !allUnitIds.has(uCfg.aiProfile.targetUnitId)) {
        issues.push({
          path: joinPointer(ap, 'targetUnitId'),
          code: 'UNKNOWN_UNIT_REF',
          message: `Unit "${unitId}" aiProfile.targetUnitId "${uCfg.aiProfile.targetUnitId}" does not match any scenario unit`,
        });
      }
    }
    for (const check of spawnAiProfileChecks) {
      if (check.targetZoneId !== undefined && !validZoneIds.has(check.targetZoneId)) {
        issues.push({
          path: joinPointer(check.path, 'targetZoneId'),
          code: 'UNKNOWN_ZONE_REF',
          message: `Spawn aiProfile.targetZoneId "${check.targetZoneId}" does not match any scenario terrainZone`,
        });
      }
      if (check.targetUnitId !== undefined && !allUnitIds.has(check.targetUnitId)) {
        issues.push({
          path: joinPointer(check.path, 'targetUnitId'),
          code: 'UNKNOWN_UNIT_REF',
          message: `Spawn aiProfile.targetUnitId "${check.targetUnitId}" does not match any scenario unit`,
        });
      }
    }
  }

  // Validate objective now that all unit/zone/obstacle IDs are known
  const captureZoneUncontestedMap = new Map<string, { value: boolean; unitIdsKey: string; path: string }>();
  validateObjectiveObject(
    raw.objective,
    '/objective',
    isLabV6,
    Array.isArray(raw.allies) ? raw.allies.length : 4,
    allUnitIds,
    validZoneKinds,
    validObstaclesById,
    captureZoneUncontestedMap,
    0,
    issues
  );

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
