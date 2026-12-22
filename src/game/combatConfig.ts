import { CARDINAL_DIRS, cellKey, isInArena, isStaticallyWalkable } from './combatGeometry';
import { asciiCompare } from './combatPathfinding';
import {
  AllyId,
  AutoTuning,
  CommandError,
  EnemyArchetype,
  Facing,
  RuntimeObstacle,
  Scenario,
  SkillId,
  Tuning,
  UnitTuning,
} from './types';

export const CANONICAL_ALLY_ORDER: ReadonlyArray<AllyId> = [
  'ally_kurumi',
  'ally_manami',
  'ally_ren',
  'ally_simone',
];

export const ALLY_IDS: ReadonlySet<string> = new Set<string>(CANONICAL_ALLY_ORDER);

export const ENEMY_ARCHETYPES: ReadonlySet<string> = new Set<string>(['sentinel', 'mortar', 'hound']);

export const ALL_FACING_SET: ReadonlySet<string> = new Set<string>(['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']);

export const CANONICAL_UNIT_SKILLS: Record<AllyId | EnemyArchetype, SkillId[]> = {
  ally_ren: ['ren_cut', 'ren_vault', 'ren_sever'],
  ally_kurumi: ['kurumi_challenge', 'kurumi_ram', 'kurumi_bulwark'],
  ally_manami: ['manami_lance', 'manami_spike', 'manami_salvo'],
  ally_simone: ['simone_mend', 'simone_relay', 'simone_expose'],
  sentinel: ['sentinel_quake', 'sentinel_hammer'],
  mortar: ['mortar_shell'],
  hound: ['hound_rend'],
};

export const ALL_SKILL_IDS: ReadonlyArray<SkillId> = [
  'ren_cut',
  'ren_vault',
  'ren_sever',
  'kurumi_challenge',
  'kurumi_ram',
  'kurumi_bulwark',
  'manami_lance',
  'manami_spike',
  'manami_salvo',
  'simone_mend',
  'simone_relay',
  'simone_expose',
  'sentinel_hammer',
  'sentinel_quake',
  'mortar_shell',
  'hound_rend',
];

export const SKILL_EXTRA_FIELDS: Record<SkillId, ReadonlyArray<string>> = {
  ren_cut: ['damage', 'break', 'rearBonus'],
  ren_vault: [],
  ren_sever: ['damage', 'break', 'rearBonus'],
  kurumi_challenge: ['tauntTicks', 'braceTicks', 'threat'],
  kurumi_ram: ['damage', 'break'],
  kurumi_bulwark: ['radius', 'braceTicks'],
  manami_lance: ['damage', 'break'],
  manami_spike: ['damage', 'break'],
  manami_salvo: ['damage', 'break', 'radius', 'obstacleDamage'],
  simone_mend: ['heal'],
  simone_relay: ['energyGrant'],
  simone_expose: ['exposeTicks'],
  sentinel_hammer: ['damage', 'break', 'radius'],
  sentinel_quake: ['damage', 'break', 'radius', 'minTargets'],
  mortar_shell: ['damage', 'break', 'radius'],
  hound_rend: ['damage', 'break'],
};

export const SKILL_OWNER_ARCHETYPE: Record<SkillId, AllyId | EnemyArchetype> = {
  ren_cut: 'ally_ren',
  ren_vault: 'ally_ren',
  ren_sever: 'ally_ren',
  kurumi_challenge: 'ally_kurumi',
  kurumi_ram: 'ally_kurumi',
  kurumi_bulwark: 'ally_kurumi',
  manami_lance: 'ally_manami',
  manami_spike: 'ally_manami',
  manami_salvo: 'ally_manami',
  simone_mend: 'ally_simone',
  simone_relay: 'ally_simone',
  simone_expose: 'ally_simone',
  sentinel_hammer: 'sentinel',
  sentinel_quake: 'sentinel',
  mortar_shell: 'mortar',
  hound_rend: 'hound',
};

export const SKILL_IMPACT_PRIORITY: Record<SkillId, number> = {
  ren_vault: 10,
  kurumi_challenge: 20,
  kurumi_bulwark: 30,
  simone_mend: 40,
  simone_relay: 50,
  simone_expose: 60,
  manami_spike: 70,
  kurumi_ram: 80,
  manami_salvo: 90,
  manami_lance: 100,
  ren_cut: 110,
  ren_sever: 120,
  sentinel_hammer: 200,
  sentinel_quake: 210,
  mortar_shell: 220,
  hound_rend: 230,
};

export const ID_REGEX = /^[a-z][a-z0-9_]{0,47}$/;

const SELF_CENTERED_SKILLS: ReadonlySet<SkillId> = new Set<SkillId>(['kurumi_bulwark', 'sentinel_quake']);

function makeError(code: CommandError['code'], message: string, path: string): CommandError {
  return { code, message, commandIndex: null, line: null, path };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isSafeInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v);
}

function checkExactKeys(
  obj: Record<string, unknown>,
  required: ReadonlyArray<string>,
  optional: ReadonlyArray<string>,
  path: string,
  errors: CommandError[]
): void {
  const allowed = new Set<string>([...required, ...optional]);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      errors.push(makeError('E_SCHEMA', `Unknown property '${key}'`, `${path}/${key}`));
    }
  }
  for (const key of required) {
    if (!(key in obj) || obj[key] === undefined) {
      errors.push(makeError('E_SCHEMA', `Missing required property '${key}'`, `${path}/${key}`));
    }
  }
}

function checkIntRange(
  val: unknown,
  min: number,
  max: number,
  path: string,
  errors: CommandError[]
): val is number {
  if (!isSafeInt(val)) {
    errors.push(makeError('E_SCHEMA', `Expected safe integer`, path));
    return false;
  }
  if (val < min || val > max) {
    errors.push(makeError('E_RANGE', `Expected integer in [${min}, ${max}], got ${val}`, path));
    return false;
  }
  return true;
}

function checkAuto(
  auto: unknown,
  path: string,
  errors: CommandError[]
): void {
  if (!isPlainObject(auto)) {
    errors.push(makeError('E_SCHEMA', 'Expected object for auto tuning', path));
    return;
  }
  checkExactKeys(auto, ['kind', 'range', 'damage', 'break', 'period'], [], path, errors);
  if (auto.kind !== 'melee' && auto.kind !== 'direct') {
    errors.push(makeError('E_SCHEMA', `Invalid auto kind '${String(auto.kind)}'`, `${path}/kind`));
  }
  if ('range' in auto) checkIntRange(auto.range, 1, 64, `${path}/range`, errors);
  if ('damage' in auto) checkIntRange(auto.damage, 0, 100000, `${path}/damage`, errors);
  if ('break' in auto) checkIntRange(auto.break, 0, 100000, `${path}/break`, errors);
  if ('period' in auto) checkIntRange(auto.period, 1, 600, `${path}/period`, errors);
}

function checkUnitTuningValues(
  unit: Record<string, unknown>,
  path: string,
  errors: CommandError[]
): void {
  if ('maxHp' in unit) checkIntRange(unit.maxHp, 1, 100000, `${path}/maxHp`, errors);
  if ('maxEnergy' in unit) checkIntRange(unit.maxEnergy, 1, 1000, `${path}/maxEnergy`, errors);
  if ('initialEnergy' in unit) {
    const maxE = isSafeInt(unit.maxEnergy) ? unit.maxEnergy : 1000;
    checkIntRange(unit.initialEnergy, 0, maxE, `${path}/initialEnergy`, errors);
  }
  if ('energyRegen' in unit) checkIntRange(unit.energyRegen, 0, 1000, `${path}/energyRegen`, errors);
  if ('maxBreak' in unit) checkIntRange(unit.maxBreak, 1, 10000, `${path}/maxBreak`, errors);
  if ('breakDuration' in unit) checkIntRange(unit.breakDuration, 1, 600, `${path}/breakDuration`, errors);
  if ('stride' in unit) checkIntRange(unit.stride, 1, 100, `${path}/stride`, errors);
  if ('frontDamagePct' in unit) checkIntRange(unit.frontDamagePct, 1, 100, `${path}/frontDamagePct`, errors);
  if ('auto' in unit) checkAuto(unit.auto, `${path}/auto`, errors);
}

export interface ConfigValidationResult<T> {
  ok: boolean;
  value: T | null;
  errors: CommandError[];
  warnings: string[];
}

export function validateTuning(raw: unknown): ConfigValidationResult<Tuning> {
  const errors: CommandError[] = [];
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      value: null,
      errors: [makeError('E_SCHEMA', 'Tuning must be a JSON object', '')],
      warnings: [],
    };
  }
  checkExactKeys(raw, ['schemaVersion', 'ruleset', 'global', 'units', 'skills', 'ai'], [], '', errors);
  if (raw.schemaVersion !== 2) {
    errors.push(makeError('E_VERSION', `Expected schemaVersion 2, got ${String(raw.schemaVersion)}`, '/schemaVersion'));
  }
  if (raw.ruleset !== 'tactical-v2') {
    errors.push(makeError('E_VERSION', `Expected ruleset 'tactical-v2', got ${String(raw.ruleset)}`, '/ruleset'));
  }

  // Global
  if (!isPlainObject(raw.global)) {
    errors.push(makeError('E_SCHEMA', 'global must be an object', '/global'));
  } else {
    const g = raw.global;
    checkExactKeys(
      g,
      [
        'ticksPerSecond',
        'movementTopology',
        'losCornerPolicy',
        'resourcePulseTicks',
        'breakQuietTicks',
        'breakDecay',
        'coverDamagePct',
        'braceDamagePct',
        'exposeDamagePct',
        'brokenDamagePct',
        'threatPerDamage',
        'threatPerBreak',
        'healThreatPct',
        'threatDecay',
        'distanceThreatPenalty',
      ],
      [],
      '/global',
      errors
    );
    if (g.ticksPerSecond !== 10) {
      errors.push(makeError('E_RANGE', 'ticksPerSecond must be 10', '/global/ticksPerSecond'));
    }
    if (g.movementTopology !== 'cardinal4') {
      errors.push(makeError('E_SCHEMA', 'movementTopology must be "cardinal4"', '/global/movementTopology'));
    }
    if (g.losCornerPolicy !== 'closed') {
      errors.push(makeError('E_SCHEMA', 'losCornerPolicy must be "closed"', '/global/losCornerPolicy'));
    }
    if ('resourcePulseTicks' in g) checkIntRange(g.resourcePulseTicks, 1, 600, '/global/resourcePulseTicks', errors);
    if ('breakQuietTicks' in g) checkIntRange(g.breakQuietTicks, 1, 600, '/global/breakQuietTicks', errors);
    if ('breakDecay' in g) checkIntRange(g.breakDecay, 0, 10000, '/global/breakDecay', errors);
    if ('coverDamagePct' in g) checkIntRange(g.coverDamagePct, 1, 500, '/global/coverDamagePct', errors);
    if ('braceDamagePct' in g) checkIntRange(g.braceDamagePct, 1, 500, '/global/braceDamagePct', errors);
    if ('exposeDamagePct' in g) checkIntRange(g.exposeDamagePct, 1, 500, '/global/exposeDamagePct', errors);
    if ('brokenDamagePct' in g) checkIntRange(g.brokenDamagePct, 1, 500, '/global/brokenDamagePct', errors);
    if ('threatPerDamage' in g) checkIntRange(g.threatPerDamage, 0, 1000, '/global/threatPerDamage', errors);
    if ('threatPerBreak' in g) checkIntRange(g.threatPerBreak, 0, 1000, '/global/threatPerBreak', errors);
    if ('healThreatPct' in g) checkIntRange(g.healThreatPct, 0, 1000, '/global/healThreatPct', errors);
    if ('threatDecay' in g) checkIntRange(g.threatDecay, 0, 1000, '/global/threatDecay', errors);
    if ('distanceThreatPenalty' in g) checkIntRange(g.distanceThreatPenalty, 0, 1000, '/global/distanceThreatPenalty', errors);
  }

  // Units
  const unitMaxEnergy = new Map<string, number>();
  const archetypes: ReadonlyArray<AllyId | EnemyArchetype> = [
    'ally_ren',
    'ally_kurumi',
    'ally_manami',
    'ally_simone',
    'sentinel',
    'mortar',
    'hound',
  ];
  if (!isPlainObject(raw.units)) {
    errors.push(makeError('E_SCHEMA', 'units must be an object', '/units'));
  } else {
    checkExactKeys(raw.units, archetypes, [], '/units', errors);
    for (const arch of archetypes) {
      const u = raw.units[arch];
      const up = `/units/${arch}`;
      if (!isPlainObject(u)) {
        errors.push(makeError('E_SCHEMA', `Expected object for unit '${arch}'`, up));
        continue;
      }
      checkExactKeys(
        u,
        [
          'maxHp',
          'maxEnergy',
          'initialEnergy',
          'energyRegen',
          'maxBreak',
          'breakDuration',
          'stride',
          'frontDamagePct',
          'auto',
          'skills',
        ],
        [],
        up,
        errors
      );
      checkUnitTuningValues(u, up, errors);
      if (isSafeInt(u.maxEnergy)) unitMaxEnergy.set(arch, u.maxEnergy);
      const expected = CANONICAL_UNIT_SKILLS[arch];
      if (!Array.isArray(u.skills)) {
        errors.push(makeError('E_SCHEMA', 'skills must be an array', `${up}/skills`));
      } else if (u.skills.length !== expected.length) {
        errors.push(
          makeError('E_SCHEMA', `Expected ${expected.length} skills for ${arch}`, `${up}/skills`)
        );
      } else if (ALLY_IDS.has(arch)) {
        for (let i = 0; i < expected.length; i++) {
          if (u.skills[i] !== expected[i]) {
            errors.push(
              makeError(
                'E_SKILL',
                `Allied skill slot ${i} for ${arch} must be '${expected[i]}'`,
                `${up}/skills/${i}`
              )
            );
          }
        }
      } else {
        const seen = new Set<string>();
        const expectedSet = new Set<string>(expected);
        for (let i = 0; i < u.skills.length; i++) {
          const sk = u.skills[i];
          if (typeof sk !== 'string' || !expectedSet.has(sk)) {
            errors.push(makeError('E_SKILL', `Invalid skill '${String(sk)}' for ${arch}`, `${up}/skills/${i}`));
          } else if (seen.has(sk)) {
            errors.push(makeError('E_DUPLICATE', `Duplicate skill '${sk}' for ${arch}`, `${up}/skills/${i}`));
          } else {
            seen.add(sk);
          }
        }
      }
    }
  }

  // Skills
  if (!isPlainObject(raw.skills)) {
    errors.push(makeError('E_SCHEMA', 'skills must be an object', '/skills'));
  } else {
    checkExactKeys(raw.skills, ALL_SKILL_IDS, [], '/skills', errors);
    for (const sid of ALL_SKILL_IDS) {
      const sk = raw.skills[sid];
      const sp = `/skills/${sid}`;
      if (!isPlainObject(sk)) {
        errors.push(makeError('E_SCHEMA', `Expected object for skill '${sid}'`, sp));
        continue;
      }
      const extras = SKILL_EXTRA_FIELDS[sid];
      checkExactKeys(sk, ['cost', 'cooldown', 'windup', 'recovery', 'range', ...extras], [], sp, errors);
      const ownerMaxE = unitMaxEnergy.get(SKILL_OWNER_ARCHETYPE[sid]) ?? 1000;
      if ('cost' in sk) checkIntRange(sk.cost, 0, ownerMaxE, `${sp}/cost`, errors);
      if ('cooldown' in sk) checkIntRange(sk.cooldown, 1, 3600, `${sp}/cooldown`, errors);
      if ('windup' in sk) checkIntRange(sk.windup, 0, 600, `${sp}/windup`, errors);
      if ('recovery' in sk) checkIntRange(sk.recovery, 1, 600, `${sp}/recovery`, errors);
      if ('range' in sk) {
        if (SELF_CENTERED_SKILLS.has(sid)) {
          checkIntRange(sk.range, 0, 0, `${sp}/range`, errors);
        } else {
          checkIntRange(sk.range, 1, 64, `${sp}/range`, errors);
        }
      }
      for (const extra of extras) {
        if (!(extra in sk)) continue;
        const ep = `${sp}/${extra}`;
        if (extra === 'damage' || extra === 'heal' || extra === 'rearBonus' || extra === 'break' || extra === 'obstacleDamage') {
          checkIntRange(sk[extra], 0, 100000, ep, errors);
        } else if (extra === 'radius') {
          checkIntRange(sk[extra], 0, 32, ep, errors);
        } else if (extra === 'energyGrant') {
          checkIntRange(sk[extra], 0, 1000, ep, errors);
        } else if (extra === 'tauntTicks' || extra === 'braceTicks' || extra === 'exposeTicks') {
          checkIntRange(sk[extra], 1, 3600, ep, errors);
        } else if (extra === 'threat') {
          checkIntRange(sk[extra], 0, 1000000, ep, errors);
        } else if (extra === 'minTargets') {
          checkIntRange(sk[extra], 1, 4, ep, errors);
        }
      }
    }
  }

  // AI
  const enemyArchList: ReadonlyArray<EnemyArchetype> = ['sentinel', 'mortar', 'hound'];
  if (!isPlainObject(raw.ai)) {
    errors.push(makeError('E_SCHEMA', 'ai must be an object', '/ai'));
  } else {
    checkExactKeys(raw.ai, enemyArchList, [], '/ai', errors);
    for (const ea of enemyArchList) {
      const a = raw.ai[ea];
      const ap = `/ai/${ea}`;
      if (!isPlainObject(a)) {
        errors.push(makeError('E_SCHEMA', `Expected object for ai '${ea}'`, ap));
        continue;
      }
      checkExactKeys(a, ['priority', 'approach', 'distanceThreatPenalty'], [], ap, errors);
      if (a.approach !== 'melee' && a.approach !== 'ranged') {
        errors.push(makeError('E_SCHEMA', `Invalid approach '${String(a.approach)}'`, `${ap}/approach`));
      }
      if (a.distanceThreatPenalty !== null) {
        checkIntRange(a.distanceThreatPenalty, 0, 1000, `${ap}/distanceThreatPenalty`, errors);
      }
      const expected = CANONICAL_UNIT_SKILLS[ea];
      if (!Array.isArray(a.priority) || a.priority.length !== expected.length) {
        errors.push(makeError('E_SCHEMA', `priority must be a permutation of ${ea} skills`, `${ap}/priority`));
      } else {
        const seen = new Set<string>();
        const expectedSet = new Set<string>(expected);
        for (let i = 0; i < a.priority.length; i++) {
          const sk = a.priority[i];
          if (typeof sk !== 'string' || !expectedSet.has(sk)) {
            errors.push(makeError('E_SKILL', `Invalid priority skill '${String(sk)}'`, `${ap}/priority/${i}`));
          } else if (seen.has(sk)) {
            errors.push(makeError('E_DUPLICATE', `Duplicate priority skill '${sk}'`, `${ap}/priority/${i}`));
          } else {
            seen.add(sk);
          }
        }
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, value: null, errors, warnings: [] };
  }
  return {
    ok: true,
    value: structuredClone(raw) as unknown as Tuning,
    errors: [],
    warnings: [],
  };
}

function checkCodePoints(str: unknown, min: number, max: number, path: string, errors: CommandError[]): void {
  if (typeof str !== 'string') {
    errors.push(makeError('E_SCHEMA', 'Expected string', path));
    return;
  }
  const len = Array.from(str).length;
  if (len < min || len > max) {
    errors.push(makeError('E_RANGE', `Expected string length in [${min}, ${max}], got ${len}`, path));
  }
}

function checkOverrides(
  overrides: unknown,
  path: string,
  errors: CommandError[]
): void {
  if (!isPlainObject(overrides)) {
    errors.push(makeError('E_SCHEMA', 'overrides must be an object', path));
    return;
  }
  checkExactKeys(
    overrides,
    [],
    ['maxHp', 'maxEnergy', 'initialEnergy', 'energyRegen', 'maxBreak', 'breakDuration', 'stride', 'frontDamagePct', 'auto'],
    path,
    errors
  );
  if ('maxHp' in overrides) checkIntRange(overrides.maxHp, 1, 100000, `${path}/maxHp`, errors);
  if ('maxEnergy' in overrides) checkIntRange(overrides.maxEnergy, 1, 1000, `${path}/maxEnergy`, errors);
  if ('initialEnergy' in overrides) checkIntRange(overrides.initialEnergy, 0, 1000, `${path}/initialEnergy`, errors);
  if ('energyRegen' in overrides) checkIntRange(overrides.energyRegen, 0, 1000, `${path}/energyRegen`, errors);
  if ('maxBreak' in overrides) checkIntRange(overrides.maxBreak, 1, 10000, `${path}/maxBreak`, errors);
  if ('breakDuration' in overrides) checkIntRange(overrides.breakDuration, 1, 600, `${path}/breakDuration`, errors);
  if ('stride' in overrides) checkIntRange(overrides.stride, 1, 100, `${path}/stride`, errors);
  if ('frontDamagePct' in overrides) checkIntRange(overrides.frontDamagePct, 1, 100, `${path}/frontDamagePct`, errors);
  if ('auto' in overrides) {
    if (!isPlainObject(overrides.auto)) {
      errors.push(makeError('E_SCHEMA', 'overrides.auto must be an object', `${path}/auto`));
    } else {
      checkExactKeys(overrides.auto, [], ['kind', 'range', 'damage', 'break', 'period'], `${path}/auto`, errors);
      if ('kind' in overrides.auto && overrides.auto.kind !== 'melee' && overrides.auto.kind !== 'direct') {
        errors.push(makeError('E_SCHEMA', `Invalid auto kind`, `${path}/auto/kind`));
      }
      if ('range' in overrides.auto) checkIntRange(overrides.auto.range, 1, 64, `${path}/auto/range`, errors);
      if ('damage' in overrides.auto) checkIntRange(overrides.auto.damage, 0, 100000, `${path}/auto/damage`, errors);
      if ('break' in overrides.auto) checkIntRange(overrides.auto.break, 0, 100000, `${path}/auto/break`, errors);
      if ('period' in overrides.auto) checkIntRange(overrides.auto.period, 1, 600, `${path}/auto/period`, errors);
    }
  }
}

export function resolveUnitTuning(
  base: UnitTuning,
  overrides: Record<string, unknown> | undefined
): UnitTuning {
  if (!overrides) return structuredClone(base);
  const autoBase: AutoTuning = { ...base.auto };
  if (isPlainObject(overrides.auto)) {
    Object.assign(autoBase, overrides.auto);
  }
  const merged: UnitTuning = {
    ...base,
    auto: autoBase,
    skills: [...base.skills],
  };
  for (const key of [
    'maxHp',
    'maxEnergy',
    'initialEnergy',
    'energyRegen',
    'maxBreak',
    'breakDuration',
    'stride',
    'frontDamagePct',
  ] as const) {
    if (key in overrides && overrides[key] !== undefined) {
      (merged[key] as number) = overrides[key] as number;
    }
  }
  return merged;
}

function checkInitial(
  initial: unknown,
  effective: UnitTuning,
  path: string,
  errors: CommandError[]
): void {
  if (!isPlainObject(initial)) {
    errors.push(makeError('E_SCHEMA', 'initial must be an object', path));
    return;
  }
  checkExactKeys(
    initial,
    [],
    ['hp', 'energy', 'breakValue', 'autoReadyAt', 'moveReadyAt', 'actionReadyAt', 'cooldowns'],
    path,
    errors
  );
  if ('hp' in initial) checkIntRange(initial.hp, 1, effective.maxHp, `${path}/hp`, errors);
  if ('energy' in initial) checkIntRange(initial.energy, 0, effective.maxEnergy, `${path}/energy`, errors);
  if ('breakValue' in initial) checkIntRange(initial.breakValue, 0, effective.maxBreak - 1, `${path}/breakValue`, errors);
  if ('autoReadyAt' in initial) checkIntRange(initial.autoReadyAt, 0, 36000, `${path}/autoReadyAt`, errors);
  if ('moveReadyAt' in initial) checkIntRange(initial.moveReadyAt, 0, 36000, `${path}/moveReadyAt`, errors);
  if ('actionReadyAt' in initial) checkIntRange(initial.actionReadyAt, 0, 36000, `${path}/actionReadyAt`, errors);
  if ('cooldowns' in initial) {
    if (!isPlainObject(initial.cooldowns)) {
      errors.push(makeError('E_SCHEMA', 'initial.cooldowns must be an object', `${path}/cooldowns`));
    } else {
      const owned = new Set<string>(effective.skills);
      for (const [k, v] of Object.entries(initial.cooldowns)) {
        if (!owned.has(k)) {
          errors.push(makeError('E_SKILL', `Cooldown skill '${k}' is not owned by this unit`, `${path}/cooldowns/${k}`));
        } else {
          checkIntRange(v, 0, 36000, `${path}/cooldowns/${k}`, errors);
        }
      }
    }
  }
}

export function validateScenario(raw: unknown, tuning: Tuning): ConfigValidationResult<Scenario> {
  const errors: CommandError[] = [];
  const warnings: string[] = [];
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      value: null,
      errors: [makeError('E_SCHEMA', 'Scenario must be a JSON object', '')],
      warnings: [],
    };
  }
  checkExactKeys(
    raw,
    ['schemaVersion', 'id', 'name', 'description', 'arena', 'obstacles', 'anchors', 'zones', 'allies', 'enemies', 'objective'],
    [],
    '',
    errors
  );
  if (raw.schemaVersion !== 2) {
    errors.push(makeError('E_VERSION', `Expected schemaVersion 2`, '/schemaVersion'));
  }
  if (typeof raw.id !== 'string' || !ID_REGEX.test(raw.id)) {
    errors.push(makeError('E_SCHEMA', `Invalid scenario id '${String(raw.id)}'`, '/id'));
  }
  checkCodePoints(raw.name, 1, 100, '/name', errors);
  checkCodePoints(raw.description, 0, 2000, '/description', errors);

  // Arena
  let arena = { minX: 0, maxX: 0, minZ: 0, maxZ: 0 };
  let arenaValid = false;
  if (!isPlainObject(raw.arena)) {
    errors.push(makeError('E_SCHEMA', 'arena must be an object', '/arena'));
  } else {
    checkExactKeys(raw.arena, ['minX', 'maxX', 'minZ', 'maxZ'], [], '/arena', errors);
    const okMinX = checkIntRange(raw.arena.minX, -128, 128, '/arena/minX', errors);
    const okMaxX = checkIntRange(raw.arena.maxX, -128, 128, '/arena/maxX', errors);
    const okMinZ = checkIntRange(raw.arena.minZ, -128, 128, '/arena/minZ', errors);
    const okMaxZ = checkIntRange(raw.arena.maxZ, -128, 128, '/arena/maxZ', errors);
    if (okMinX && okMaxX && okMinZ && okMaxZ) {
      arena = {
        minX: raw.arena.minX as number,
        maxX: raw.arena.maxX as number,
        minZ: raw.arena.minZ as number,
        maxZ: raw.arena.maxZ as number,
      };
      const w = arena.maxX - arena.minX + 1;
      const d = arena.maxZ - arena.minZ + 1;
      if (w < 5 || w > 64) {
        errors.push(makeError('E_RANGE', `Arena width must be in [5, 64], got ${w}`, '/arena'));
      }
      if (d < 5 || d > 64) {
        errors.push(makeError('E_RANGE', `Arena depth must be in [5, 64], got ${d}`, '/arena'));
      }
      arenaValid = w >= 5 && w <= 64 && d >= 5 && d <= 64;
    }
  }

  // Obstacles
  const runtimeObstacles: RuntimeObstacle[] = [];
  const obsIds = new Set<string>();
  if (!Array.isArray(raw.obstacles)) {
    errors.push(makeError('E_SCHEMA', 'obstacles must be an array', '/obstacles'));
  } else if (raw.obstacles.length > 256) {
    errors.push(makeError('E_RANGE', `Too many obstacles: ${raw.obstacles.length} > 256`, '/obstacles'));
  } else {
    for (let i = 0; i < raw.obstacles.length; i++) {
      const o = raw.obstacles[i];
      const op = `/obstacles/${i}`;
      if (!isPlainObject(o)) {
        errors.push(makeError('E_SCHEMA', 'Obstacle must be an object', op));
        continue;
      }
      checkExactKeys(o, ['id', 'minX', 'maxX', 'minZ', 'maxZ', 'kind', 'maxHp'], [], op, errors);
      if (typeof o.id !== 'string' || !ID_REGEX.test(o.id)) {
        errors.push(makeError('E_SCHEMA', `Invalid obstacle id '${String(o.id)}'`, `${op}/id`));
      } else if (obsIds.has(o.id)) {
        errors.push(makeError('E_DUPLICATE', `Duplicate obstacle id '${o.id}'`, `${op}/id`));
      } else {
        obsIds.add(o.id);
      }
      if (o.kind !== 'low' && o.kind !== 'high') {
        errors.push(makeError('E_SCHEMA', `Invalid obstacle kind '${String(o.kind)}'`, `${op}/kind`));
      }
      if (o.maxHp !== null) {
        checkIntRange(o.maxHp, 1, 100000, `${op}/maxHp`, errors);
      }
      const okX1 = checkIntRange(o.minX, -128, 128, `${op}/minX`, errors);
      const okX2 = checkIntRange(o.maxX, -128, 128, `${op}/maxX`, errors);
      const okZ1 = checkIntRange(o.minZ, -128, 128, `${op}/minZ`, errors);
      const okZ2 = checkIntRange(o.maxZ, -128, 128, `${op}/maxZ`, errors);
      if (okX1 && okX2 && okZ1 && okZ2) {
        const minX = o.minX as number;
        const maxX = o.maxX as number;
        const minZ = o.minZ as number;
        const maxZ = o.maxZ as number;
        if (minX > maxX || minZ > maxZ) {
          errors.push(makeError('E_RANGE', 'Obstacle rectangle must satisfy min <= max', op));
        } else if (arenaValid && (!isInArena({ x: minX, z: minZ }, arena) || !isInArena({ x: maxX, z: maxZ }, arena))) {
          errors.push(makeError('E_BOUNDS', 'Obstacle lies outside arena', op));
        } else {
          // Check overlap with previous obstacles
          for (const prev of runtimeObstacles) {
            const overlap =
              minX <= prev.maxX && maxX >= prev.minX && minZ <= prev.maxZ && maxZ >= prev.minZ;
            if (overlap) {
              errors.push(makeError('E_BLOCKED', `Obstacle '${String(o.id)}' overlaps '${prev.id}'`, op));
            }
          }
          runtimeObstacles.push({
            id: String(o.id),
            minX,
            maxX,
            minZ,
            maxZ,
            kind: o.kind === 'high' ? 'high' : 'low',
            maxHp: o.maxHp === null ? null : (o.maxHp as number),
            hp: o.maxHp === null ? null : (o.maxHp as number),
            destroyed: false,
          });
        }
      }
    }
  }

  // Anchors and Zones (shared namespace)
  const geoNames = new Set<string>();
  if (!isPlainObject(raw.anchors)) {
    errors.push(makeError('E_SCHEMA', 'anchors must be an object', '/anchors'));
  } else {
    for (const [name, cell] of Object.entries(raw.anchors)) {
      const ap = `/anchors/${name}`;
      if (!ID_REGEX.test(name)) {
        errors.push(makeError('E_SCHEMA', `Invalid anchor name '${name}'`, ap));
      } else if (geoNames.has(name)) {
        errors.push(makeError('E_DUPLICATE', `Duplicate anchor/zone name '${name}'`, ap));
      } else {
        geoNames.add(name);
      }
      if (!isPlainObject(cell)) {
        errors.push(makeError('E_SCHEMA', 'Anchor must be {x, z}', ap));
        continue;
      }
      checkExactKeys(cell, ['x', 'z'], [], ap, errors);
      const okX = checkIntRange(cell.x, -128, 128, `${ap}/x`, errors);
      const okZ = checkIntRange(cell.z, -128, 128, `${ap}/z`, errors);
      if (okX && okZ && arenaValid) {
        const c = { x: cell.x as number, z: cell.z as number };
        if (!isInArena(c, arena)) {
          errors.push(makeError('E_BOUNDS', `Anchor '${name}' is outside arena`, ap));
        } else if (!isStaticallyWalkable(c, arena, runtimeObstacles)) {
          errors.push(makeError('E_BLOCKED', `Anchor '${name}' is blocked by an obstacle`, ap));
        }
      }
    }
  }

  if (!Array.isArray(raw.zones)) {
    errors.push(makeError('E_SCHEMA', 'zones must be an array', '/zones'));
  } else {
    for (let i = 0; i < raw.zones.length; i++) {
      const z = raw.zones[i];
      const zp = `/zones/${i}`;
      if (!isPlainObject(z)) {
        errors.push(makeError('E_SCHEMA', 'Zone must be an object', zp));
        continue;
      }
      checkExactKeys(z, ['id', 'minX', 'maxX', 'minZ', 'maxZ'], [], zp, errors);
      if (typeof z.id !== 'string' || !ID_REGEX.test(z.id)) {
        errors.push(makeError('E_SCHEMA', `Invalid zone id '${String(z.id)}'`, `${zp}/id`));
      } else if (geoNames.has(z.id)) {
        errors.push(makeError('E_DUPLICATE', `Duplicate anchor/zone name '${z.id}'`, `${zp}/id`));
      } else {
        geoNames.add(z.id);
      }
      const okX1 = checkIntRange(z.minX, -128, 128, `${zp}/minX`, errors);
      const okX2 = checkIntRange(z.maxX, -128, 128, `${zp}/maxX`, errors);
      const okZ1 = checkIntRange(z.minZ, -128, 128, `${zp}/minZ`, errors);
      const okZ2 = checkIntRange(z.maxZ, -128, 128, `${zp}/maxZ`, errors);
      if (okX1 && okX2 && okZ1 && okZ2) {
        if ((z.minX as number) > (z.maxX as number) || (z.minZ as number) > (z.maxZ as number)) {
          errors.push(makeError('E_RANGE', 'Zone must satisfy min <= max', zp));
        } else if (
          arenaValid &&
          (!isInArena({ x: z.minX as number, z: z.minZ as number }, arena) ||
            !isInArena({ x: z.maxX as number, z: z.maxZ as number }, arena))
        ) {
          errors.push(makeError('E_BOUNDS', 'Zone lies outside arena', zp));
        }
      }
    }
  }

  // Spawns
  const unitIds = new Set<string>();
  const usedCells = new Set<string>();
  const allyCells: Array<{ id: string; x: number; z: number }> = [];
  const enemyCells: Array<{ id: string; x: number; z: number }> = [];

  if (!Array.isArray(raw.allies)) {
    errors.push(makeError('E_SCHEMA', 'allies must be an array', '/allies'));
  } else {
    if (raw.allies.length !== 4) {
      errors.push(makeError('E_RANGE', `Expected exactly 4 allies, got ${raw.allies.length}`, '/allies'));
    }
    const seenAllies = new Set<string>();
    for (let i = 0; i < raw.allies.length; i++) {
      const a = raw.allies[i];
      const ap = `/allies/${i}`;
      if (!isPlainObject(a)) {
        errors.push(makeError('E_SCHEMA', 'Ally spawn must be an object', ap));
        continue;
      }
      checkExactKeys(a, ['id', 'x', 'z', 'facing'], ['overrides', 'initial'], ap, errors);
      if (typeof a.id !== 'string' || !ALLY_IDS.has(a.id)) {
        errors.push(makeError('E_ACTOR', `Invalid ally id '${String(a.id)}'`, `${ap}/id`));
      } else if (seenAllies.has(a.id)) {
        errors.push(makeError('E_DUPLICATE', `Duplicate ally id '${a.id}'`, `${ap}/id`));
      } else {
        seenAllies.add(a.id);
        unitIds.add(a.id);
      }
      if (typeof a.facing !== 'string' || !ALL_FACING_SET.has(a.facing)) {
        errors.push(makeError('E_SCHEMA', `Invalid facing '${String(a.facing)}'`, `${ap}/facing`));
      }
      const okX = checkIntRange(a.x, -128, 128, `${ap}/x`, errors);
      const okZ = checkIntRange(a.z, -128, 128, `${ap}/z`, errors);
      if (okX && okZ && arenaValid) {
        const c = { x: a.x as number, z: a.z as number };
        const ck = cellKey(c.x, c.z);
        if (!isInArena(c, arena)) {
          errors.push(makeError('E_BOUNDS', `Ally spawn outside arena`, ap));
        } else if (!isStaticallyWalkable(c, arena, runtimeObstacles)) {
          errors.push(makeError('E_BLOCKED', `Ally spawn blocked by obstacle`, ap));
        } else if (usedCells.has(ck)) {
          errors.push(makeError('E_OCCUPIED', `Duplicate spawn cell (${c.x},${c.z})`, ap));
        } else {
          usedCells.add(ck);
          if (typeof a.id === 'string') allyCells.push({ id: a.id, x: c.x, z: c.z });
        }
      }
      if ('overrides' in a && a.overrides !== undefined) {
        checkOverrides(a.overrides, `${ap}/overrides`, errors);
      }
      if (typeof a.id === 'string' && ALLY_IDS.has(a.id)) {
        const base = tuning.units[a.id as AllyId];
        const eff = resolveUnitTuning(base, isPlainObject(a.overrides) ? a.overrides : undefined);
        // Revalidate merged unit tuning (F-14: owned skill costs vs effective maxEnergy)
        if (eff.initialEnergy > eff.maxEnergy) {
          errors.push(makeError('E_RANGE', `Effective initialEnergy > maxEnergy`, `${ap}/overrides/initialEnergy`));
        }
        for (const sid of eff.skills) {
          const skCost = tuning.skills[sid].cost;
          if (skCost > eff.maxEnergy) {
            errors.push(
              makeError(
                'E_RANGE',
                `Effective maxEnergy (${eff.maxEnergy}) is below owned skill '${sid}' cost (${skCost})`,
                `${ap}/overrides/maxEnergy`
              )
            );
          }
        }
        if ('initial' in a && a.initial !== undefined) {
          checkInitial(a.initial, eff, `${ap}/initial`, errors);
        }
      }
    }
  }

  if (!Array.isArray(raw.enemies)) {
    errors.push(makeError('E_SCHEMA', 'enemies must be an array', '/enemies'));
  } else {
    if (raw.enemies.length < 1 || raw.enemies.length > 64) {
      errors.push(makeError('E_RANGE', `Expected 1-64 enemies, got ${raw.enemies.length}`, '/enemies'));
    }
    for (let i = 0; i < raw.enemies.length; i++) {
      const e = raw.enemies[i];
      const ep = `/enemies/${i}`;
      if (!isPlainObject(e)) {
        errors.push(makeError('E_SCHEMA', 'Enemy spawn must be an object', ep));
        continue;
      }
      checkExactKeys(
        e,
        ['id', 'archetype', 'x', 'z', 'facing'],
        ['overrides', 'initial', 'initialThreat'],
        ep,
        errors
      );
      if (typeof e.id !== 'string' || !ID_REGEX.test(e.id) || !e.id.startsWith('enemy_')) {
        errors.push(makeError('E_SCHEMA', `Enemy id must match regex and start with 'enemy_'`, `${ep}/id`));
      } else if (unitIds.has(e.id)) {
        errors.push(makeError('E_DUPLICATE', `Duplicate unit id '${e.id}'`, `${ep}/id`));
      } else {
        unitIds.add(e.id);
      }
      if (typeof e.archetype !== 'string' || !ENEMY_ARCHETYPES.has(e.archetype)) {
        errors.push(makeError('E_SCHEMA', `Invalid enemy archetype '${String(e.archetype)}'`, `${ep}/archetype`));
      }
      if (typeof e.facing !== 'string' || !ALL_FACING_SET.has(e.facing)) {
        errors.push(makeError('E_SCHEMA', `Invalid facing '${String(e.facing)}'`, `${ep}/facing`));
      }
      const okX = checkIntRange(e.x, -128, 128, `${ep}/x`, errors);
      const okZ = checkIntRange(e.z, -128, 128, `${ep}/z`, errors);
      if (okX && okZ && arenaValid) {
        const c = { x: e.x as number, z: e.z as number };
        const ck = cellKey(c.x, c.z);
        if (!isInArena(c, arena)) {
          errors.push(makeError('E_BOUNDS', `Enemy spawn outside arena`, ep));
        } else if (!isStaticallyWalkable(c, arena, runtimeObstacles)) {
          errors.push(makeError('E_BLOCKED', `Enemy spawn blocked by obstacle`, ep));
        } else if (usedCells.has(ck)) {
          errors.push(makeError('E_OCCUPIED', `Duplicate spawn cell (${c.x},${c.z})`, ep));
        } else {
          usedCells.add(ck);
          if (typeof e.id === 'string') enemyCells.push({ id: e.id, x: c.x, z: c.z });
        }
      }
      if ('overrides' in e && e.overrides !== undefined) {
        checkOverrides(e.overrides, `${ep}/overrides`, errors);
      }
      if (typeof e.archetype === 'string' && ENEMY_ARCHETYPES.has(e.archetype)) {
        const base = tuning.units[e.archetype as EnemyArchetype];
        const eff = resolveUnitTuning(base, isPlainObject(e.overrides) ? e.overrides : undefined);
        if (eff.initialEnergy > eff.maxEnergy) {
          errors.push(makeError('E_RANGE', `Effective initialEnergy > maxEnergy`, `${ep}/overrides/initialEnergy`));
        }
        for (const sid of eff.skills) {
          const skCost = tuning.skills[sid].cost;
          if (skCost > eff.maxEnergy) {
            errors.push(
              makeError(
                'E_RANGE',
                `Effective maxEnergy (${eff.maxEnergy}) is below owned skill '${sid}' cost (${skCost})`,
                `${ep}/overrides/maxEnergy`
              )
            );
          }
        }
        if ('initial' in e && e.initial !== undefined) {
          checkInitial(e.initial, eff, `${ep}/initial`, errors);
        }
      }
      if ('initialThreat' in e && e.initialThreat !== undefined) {
        if (!isPlainObject(e.initialThreat)) {
          errors.push(makeError('E_SCHEMA', 'initialThreat must be an object', `${ep}/initialThreat`));
        } else {
          for (const [aid, val] of Object.entries(e.initialThreat)) {
            if (!ALLY_IDS.has(aid)) {
              errors.push(makeError('E_REFERENCE', `Unknown ally id '${aid}' in initialThreat`, `${ep}/initialThreat/${aid}`));
            } else {
              checkIntRange(val, 0, 1000000, `${ep}/initialThreat/${aid}`, errors);
            }
          }
        }
      }
    }
  }

  // Objective
  if (!isPlainObject(raw.objective)) {
    errors.push(makeError('E_SCHEMA', 'objective must be an object', '/objective'));
  } else {
    const obj = raw.objective;
    checkExactKeys(obj, ['type', 'timeLimitTicks', 'minSurvivingAllies', 'requiredSurvivors'], [], '/objective', errors);
    if (obj.type !== 'eliminate') {
      errors.push(makeError('E_SCHEMA', `Unsupported objective type '${String(obj.type)}'`, '/objective/type'));
    }
    if ('timeLimitTicks' in obj) checkIntRange(obj.timeLimitTicks, 10, 36000, '/objective/timeLimitTicks', errors);
    if ('minSurvivingAllies' in obj) checkIntRange(obj.minSurvivingAllies, 1, 4, '/objective/minSurvivingAllies', errors);
    if (!Array.isArray(obj.requiredSurvivors)) {
      errors.push(makeError('E_SCHEMA', 'requiredSurvivors must be an array', '/objective/requiredSurvivors'));
    } else {
      const seenReq = new Set<string>();
      for (let i = 0; i < obj.requiredSurvivors.length; i++) {
        const rid = obj.requiredSurvivors[i];
        if (typeof rid !== 'string' || !ALLY_IDS.has(rid)) {
          errors.push(makeError('E_REFERENCE', `Invalid required survivor '${String(rid)}'`, `/objective/requiredSurvivors/${i}`));
        } else if (seenReq.has(rid)) {
          errors.push(makeError('E_DUPLICATE', `Duplicate required survivor '${rid}'`, `/objective/requiredSurvivors/${i}`));
        } else {
          seenReq.add(rid);
        }
      }
    }
  }

  // Nonfatal W_DISCONNECTED warning
  if (errors.length === 0 && arenaValid && allyCells.length > 0 && enemyCells.length > 0) {
    const reachFrom = (start: { x: number; z: number }): Set<string> => {
      const vis = new Set<string>([cellKey(start.x, start.z)]);
      const q = [start];
      let head = 0;
      while (head < q.length) {
        const cur = q[head++];
        for (const d of CARDINAL_DIRS) {
          const nc = { x: cur.x + d.dx, z: cur.z + d.dz };
          const nk = cellKey(nc.x, nc.z);
          if (vis.has(nk)) continue;
          if (!isStaticallyWalkable(nc, arena, runtimeObstacles)) continue;
          vis.add(nk);
          q.push(nc);
        }
      }
      return vis;
    };
    const allyReach = new Map(allyCells.map((a) => [a.id, reachFrom(a)]));
    const enemyReach = new Map(enemyCells.map((e) => [e.id, reachFrom(e)]));
    const disconnected: string[] = [];
    for (const a of allyCells) {
      const r = allyReach.get(a.id)!;
      if (enemyCells.every((e) => !r.has(cellKey(e.x, e.z)))) disconnected.push(a.id);
    }
    for (const e of enemyCells) {
      const r = enemyReach.get(e.id)!;
      if (allyCells.every((a) => !r.has(cellKey(a.x, a.z)))) disconnected.push(e.id);
    }
    if (disconnected.length > 0) {
      disconnected.sort(asciiCompare);
      warnings.push(`W_DISCONNECTED: spawns outside opposing connected component: ${disconnected.join(', ')}`);
    }
  }

  if (errors.length > 0) {
    return { ok: false, value: null, errors, warnings };
  }

  return {
    ok: true,
    value: structuredClone(raw) as unknown as Scenario,
    errors: [],
    warnings,
  };
}

export function isValidFacing(s: string): s is Facing {
  return ALL_FACING_SET.has(s);
}

export function isAllyId(s: string): s is AllyId {
  return ALLY_IDS.has(s);
}

export function isSkillId(s: string): s is SkillId {
  return (ALL_SKILL_IDS as ReadonlyArray<string>).includes(s);
}

export function deepFreeze<T>(value: T): Readonly<T> {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const k of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[k]);
    }
  }
  return value;
}
