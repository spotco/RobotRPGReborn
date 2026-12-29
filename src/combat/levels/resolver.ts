import { deepFreeze } from '../core/math';
import { ScenarioConfig, TuningConfig, ValidationIssue } from '../core/types';
import { validateContent } from '../core/validation';
import {
  LevelCatalog,
  LevelPackageManifest,
  LevelSharedRefs,
  ResolvedLevelPackage,
  SharedAssetLibrary,
} from './types';

const ID_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const VALID_CATEGORIES = new Set<string>(['reference', 'assault', 'defense', 'custom']);
const FORBIDDEN_MERGE_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function assertNoForbiddenKeys(val: unknown): void {
  if (Array.isArray(val)) {
    for (const item of val) assertNoForbiddenKeys(item);
    return;
  }
  if (!isPlainObject(val)) return;
  for (const [k, v] of Object.entries(val)) {
    if (FORBIDDEN_MERGE_KEYS.has(k)) {
      throw new LevelPackageError('INVALID_OVERRIDE_KEY', `Forbidden override key "${k}"`);
    }
    assertNoForbiddenKeys(v);
  }
}

export function deepCloneJson<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/**
 * Pure deep merge of plain objects without ever mutating base or overlay.
 * Arrays and primitives in overlay replace base; plain objects merge recursively.
 * Setting a key to `null` in overlay deletes it only if not used as an explicit schema null
 * (here null is preserved as JSON null so fields like channelTicks stay exact).
 */
export function deepMergeOverlay(base: unknown, overlay: unknown): unknown {
  assertNoForbiddenKeys(overlay);
  if (!isPlainObject(base) || !isPlainObject(overlay)) {
    return deepCloneJson(overlay);
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(base)) {
    if (FORBIDDEN_MERGE_KEYS.has(k)) {
      throw new LevelPackageError('INVALID_OVERRIDE_KEY', `Forbidden override key "${k}"`);
    }
    out[k] = deepCloneJson(v);
  }
  for (const [k, v] of Object.entries(overlay)) {
    if (FORBIDDEN_MERGE_KEYS.has(k)) {
      throw new LevelPackageError('INVALID_OVERRIDE_KEY', `Forbidden override key "${k}"`);
    }
    if (v === undefined) continue;
    if (isPlainObject(v) && Object.hasOwn(out, k) && isPlainObject(out[k])) {
      out[k] = deepMergeOverlay(out[k], v);
    } else {
      out[k] = deepCloneJson(v);
    }
  }
  return out;
}

export class LevelPackageError extends Error {
  readonly code: string;
  readonly issues: ValidationIssue[];

  constructor(code: string, message: string, issues: ValidationIssue[] = []) {
    super(message);
    this.name = 'LevelPackageError';
    this.code = code;
    this.issues = issues;
  }
}

export function validateLevelManifest(raw: unknown): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!isPlainObject(raw)) {
    return [{ path: '', code: 'INVALID_TYPE', message: 'Manifest must be an object' }];
  }
  const required = [
    'packageVersion',
    'id',
    'version',
    'displayName',
    'subtitle',
    'category',
    'tags',
    'author',
    'description',
    'tuningFile',
    'scenarioFile',
  ];
  const allowed = new Set([
    ...required,
    'designerNotes',
    'sharedAssetsVersion',
    'overrides',
    'variants',
    'replays',
  ]);
  for (const k of Object.keys(raw)) {
    if (!allowed.has(k)) {
      issues.push({ path: `/${k}`, code: 'UNKNOWN_FIELD', message: `Unknown manifest field "${k}"` });
    }
  }
  for (const k of required) {
    if (!Object.hasOwn(raw, k) || raw[k] === undefined) {
      issues.push({ path: `/${k}`, code: 'MISSING_FIELD', message: `Missing manifest field "${k}"` });
    }
  }
  if (raw.packageVersion !== 1) {
    issues.push({ path: '/packageVersion', code: 'INVALID_VERSION', message: 'packageVersion must be 1' });
  }
  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) {
    issues.push({ path: '/id', code: 'INVALID_ID', message: 'Invalid manifest id' });
  }
  if (typeof raw.version !== 'string' || raw.version.trim().length === 0) {
    issues.push({ path: '/version', code: 'INVALID_LABEL', message: 'Invalid manifest version' });
  }
  if (typeof raw.displayName !== 'string' || raw.displayName.trim().length === 0) {
    issues.push({ path: '/displayName', code: 'INVALID_LABEL', message: 'Invalid manifest displayName' });
  }
  if (typeof raw.category !== 'string' || !VALID_CATEGORIES.has(raw.category)) {
    issues.push({ path: '/category', code: 'INVALID_ENUM', message: 'Invalid manifest category' });
  }
  if (!Array.isArray(raw.tags) || !raw.tags.every((t) => typeof t === 'string' && t.length > 0)) {
    issues.push({ path: '/tags', code: 'INVALID_TYPE', message: 'tags must be an array of non-empty strings' });
  }
  if (typeof raw.tuningFile !== 'string' || raw.tuningFile.trim().length === 0) {
    issues.push({ path: '/tuningFile', code: 'INVALID_LABEL', message: 'tuningFile must be a non-empty string' });
  }
  if (typeof raw.scenarioFile !== 'string' || raw.scenarioFile.trim().length === 0) {
    issues.push({ path: '/scenarioFile', code: 'INVALID_LABEL', message: 'scenarioFile must be a non-empty string' });
  }
  if (
    raw.sharedAssetsVersion !== undefined &&
    (typeof raw.sharedAssetsVersion !== 'number' ||
      !Number.isSafeInteger(raw.sharedAssetsVersion) ||
      raw.sharedAssetsVersion < 1)
  ) {
    issues.push({
      path: '/sharedAssetsVersion',
      code: 'INVALID_INTEGER',
      message: 'sharedAssetsVersion must be a positive integer',
    });
  }
  if (raw.variants !== undefined) {
    if (!isPlainObject(raw.variants)) {
      issues.push({ path: '/variants', code: 'INVALID_TYPE', message: 'variants must be an object' });
    } else {
      for (const [vid, v] of Object.entries(raw.variants)) {
        if (!ID_RE.test(vid)) {
          issues.push({ path: `/variants/${vid}`, code: 'INVALID_ID', message: `Invalid variant id "${vid}"` });
        }
        if (!isPlainObject(v) || typeof v.displayName !== 'string' || typeof v.description !== 'string') {
          issues.push({
            path: `/variants/${vid}`,
            code: 'INVALID_TYPE',
            message: 'Variant must define displayName and description',
          });
        }
      }
    }
  }
  return issues;
}

export function validateLevelCatalog(raw: unknown): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!isPlainObject(raw)) {
    return [{ path: '', code: 'INVALID_TYPE', message: 'Level catalog must be an object' }];
  }
  if (raw.catalogVersion !== 1) {
    issues.push({ path: '/catalogVersion', code: 'INVALID_VERSION', message: 'catalogVersion must be 1' });
  }
  if (!Array.isArray(raw.levels)) {
    issues.push({ path: '/levels', code: 'INVALID_TYPE', message: 'levels must be an array' });
  } else {
    const seen = new Set<string>();
    for (let i = 0; i < raw.levels.length; i++) {
      const entry = raw.levels[i];
      if (!isPlainObject(entry)) {
        issues.push({ path: `/levels/${i}`, code: 'INVALID_TYPE', message: 'Catalog entry must be an object' });
        continue;
      }
      if (typeof entry.id !== 'string' || !ID_RE.test(entry.id)) {
        issues.push({ path: `/levels/${i}/id`, code: 'INVALID_ID', message: 'Invalid catalog level id' });
      } else if (seen.has(entry.id)) {
        issues.push({ path: `/levels/${i}/id`, code: 'DUPLICATE_ID', message: `Duplicate level id "${entry.id}"` });
      } else {
        seen.add(entry.id);
      }
      if (typeof entry.manifestPath !== 'string' || entry.manifestPath.length === 0) {
        issues.push({ path: `/levels/${i}/manifestPath`, code: 'MISSING_FIELD', message: 'Missing manifestPath' });
      }
    }
  }
  return issues;
}

export interface ResolveLevelPackageInput {
  manifest: LevelPackageManifest;
  rawTuning: unknown;
  rawScenario: unknown;
  sharedAssets?: SharedAssetLibrary | null;
  variantId?: string | null;
}

/**
 * Pure, browser-safe & Node-safe isolated level package resolver.
 * Never mutates inputs, shared assets, or sibling level packages.
 */
export function resolveLevelPackage(input: ResolveLevelPackageInput): ResolvedLevelPackage {
  const manifestIssues = validateLevelManifest(input.manifest);
  if (manifestIssues.length > 0) {
    throw new LevelPackageError('INVALID_MANIFEST', 'Invalid level package manifest', manifestIssues);
  }

  const manifest = deepCloneJson(input.manifest);
  const warnings: string[] = [];

  if (!isPlainObject(input.rawTuning)) {
    throw new LevelPackageError('INVALID_TUNING', 'Level tuning must be a JSON object');
  }
  if (!isPlainObject(input.rawScenario)) {
    throw new LevelPackageError('INVALID_SCENARIO', 'Level scenario must be a JSON object');
  }

  const rawT = deepCloneJson(input.rawTuning);
  const extendsShared = rawT.extendsShared === true;
  const sharedRefs = isPlainObject(rawT.sharedRefs) ? (rawT.sharedRefs as LevelSharedRefs) : null;
  delete rawT.extendsShared;
  delete rawT.sharedRefs;

  let resolvedTuningObj: Record<string, unknown>;

  if (extendsShared || sharedRefs !== null) {
    if (!input.sharedAssets) {
      throw new LevelPackageError(
        'MISSING_SHARED_ASSETS',
        `Level "${manifest.id}" references shared assets, but no SharedAssetLibrary was provided`
      );
    }
    if (
      manifest.sharedAssetsVersion !== undefined &&
      input.sharedAssets.assetLibraryVersion !== manifest.sharedAssetsVersion
    ) {
      throw new LevelPackageError(
        'SHARED_ASSETS_VERSION_MISMATCH',
        `Level "${manifest.id}" pins sharedAssetsVersion=${manifest.sharedAssetsVersion}, got ${input.sharedAssets.assetLibraryVersion}`
      );
    }

    const lib = input.sharedAssets;
    const baseTactics: Record<string, unknown> = {};
    const baseUnits: Record<string, unknown> = {};
    const baseSkills: Record<string, unknown> = {};

    const tacticKeys = sharedRefs?.tactics ?? Object.keys(lib.tactics);
    for (const tk of tacticKeys) {
      if (!Object.hasOwn(lib.tactics, tk)) {
        throw new LevelPackageError('UNKNOWN_SHARED_TACTIC', `Unknown shared tactic ref "${tk}"`);
      }
      baseTactics[tk] = deepCloneJson(lib.tactics[tk]);
    }

    const unitKeys = sharedRefs?.units ?? Object.keys(lib.units);
    for (const uk of unitKeys) {
      if (!Object.hasOwn(lib.units, uk)) {
        throw new LevelPackageError('UNKNOWN_SHARED_UNIT', `Unknown shared unit ref "${uk}"`);
      }
      const clonedUnit = deepCloneJson(lib.units[uk]);
      if (!clonedUnit.visual && Object.hasOwn(lib.visuals, uk)) {
        clonedUnit.visual = deepCloneJson(lib.visuals[uk]);
      }
      baseUnits[uk] = clonedUnit;
    }

    const skillKeys = sharedRefs?.skills ?? Object.keys(lib.skills);
    for (const sk of skillKeys) {
      if (!Object.hasOwn(lib.skills, sk)) {
        throw new LevelPackageError('UNKNOWN_SHARED_SKILL', `Unknown shared skill ref "${sk}"`);
      }
      baseSkills[sk] = deepCloneJson(lib.skills[sk]);
    }

    const baseObj: Record<string, unknown> = {
      schemaVersion: rawT.schemaVersion ?? 6,
      ruleset: rawT.ruleset ?? 'tactical-lab-v6',
      constants: deepCloneJson(lib.constants),
      tactics: baseTactics,
      units: baseUnits,
      skills: baseSkills,
    };

    resolvedTuningObj = deepMergeOverlay(baseObj, rawT) as Record<string, unknown>;
  } else {
    resolvedTuningObj = rawT;
  }

  let resolvedScenarioObj: Record<string, unknown> = deepCloneJson(input.rawScenario);

  // Apply manifest-level overrides (if present)
  if (manifest.overrides?.tuning) {
    resolvedTuningObj = deepMergeOverlay(resolvedTuningObj, manifest.overrides.tuning) as Record<string, unknown>;
  }
  if (manifest.overrides?.scenario) {
    resolvedScenarioObj = deepMergeOverlay(resolvedScenarioObj, manifest.overrides.scenario) as Record<string, unknown>;
  }

  // Apply named variant overrides (if requested)
  const variantId = input.variantId ?? null;
  if (variantId !== null && variantId !== 'default') {
    const variants = manifest.variants ?? {};
    if (!Object.hasOwn(variants, variantId)) {
      throw new LevelPackageError(
        'UNKNOWN_VARIANT',
        `Unknown variant "${variantId}" for level "${manifest.id}" (available: ${Object.keys(variants).join(', ') || 'none'})`
      );
    }
    const variant = variants[variantId];
    if (variant.tuningOverrides) {
      resolvedTuningObj = deepMergeOverlay(resolvedTuningObj, variant.tuningOverrides) as Record<string, unknown>;
    }
    if (variant.scenarioOverrides) {
      resolvedScenarioObj = deepMergeOverlay(resolvedScenarioObj, variant.scenarioOverrides) as Record<string, unknown>;
    }
  }

  const check = validateContent(resolvedTuningObj, resolvedScenarioObj);
  if (!check.ok) {
    const allIssues = [
      ...check.tuningIssues.map((i) => ({ ...i, path: `/tuning${i.path}` })),
      ...check.scenarioIssues.map((i) => ({ ...i, path: `/scenario${i.path}` })),
    ];
    throw new LevelPackageError(
      'INVALID_LEVEL_CONTENT',
      `Resolved level "${manifest.id}"${variantId ? ` (variant: ${variantId})` : ''} failed validation (${allIssues.length} issue(s))`,
      allIssues
    );
  }

  return {
    manifest: deepFreeze(manifest),
    variantId: variantId === 'default' ? null : variantId,
    tuning: deepFreeze(resolvedTuningObj as unknown as TuningConfig),
    scenario: deepFreeze(resolvedScenarioObj as unknown as ScenarioConfig),
    warnings,
  };
}

export type { LevelCatalog, LevelPackageManifest, ResolvedLevelPackage, SharedAssetLibrary };
