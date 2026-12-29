import fs from 'node:fs';
import path from 'node:path';
import { parseStrictJson } from '../core/validation';
import { LevelPackageError, resolveLevelPackage, validateLevelCatalog, validateLevelManifest } from './resolver';
import {
  LevelCatalog,
  LevelCatalogEntry,
  LevelPackageManifest,
  ResolvedLevelPackage,
  SharedAssetLibrary,
} from './types';

function readStrictJsonFile<T>(filePath: string): T {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new LevelPackageError('FS_READ_ERROR', `Failed to read "${filePath}": ${String(err)}`);
  }
  const parsed = parseStrictJson<T>(raw);
  if (parsed.issues.length > 0 || !parsed.value) {
    throw new LevelPackageError('INVALID_JSON', `Strict JSON parse failed for "${filePath}"`, parsed.issues);
  }
  return parsed.value;
}

export function loadSharedAssetLibrary(rootDir = process.cwd()): SharedAssetLibrary {
  const filePath = path.resolve(rootDir, 'content/shared/assets.json');
  const lib = readStrictJsonFile<SharedAssetLibrary>(filePath);
  if (lib.assetLibraryVersion !== 1) {
    throw new LevelPackageError(
      'INVALID_SHARED_ASSETS',
      `Unsupported shared asset library version: ${String(lib.assetLibraryVersion)}`
    );
  }
  return lib;
}

export function loadLevelCatalog(rootDir = process.cwd()): LevelCatalog {
  const indexPath = path.resolve(rootDir, 'content/levels/index.json');
  if (!fs.existsSync(indexPath)) {
    return { catalogVersion: 1, levels: [] };
  }
  const cat = readStrictJsonFile<LevelCatalog>(indexPath);
  const issues = validateLevelCatalog(cat);
  if (issues.length > 0) {
    throw new LevelPackageError('INVALID_CATALOG', `Invalid level catalog at "${indexPath}"`, issues);
  }
  return cat;
}

export function listLevelPackages(rootDir = process.cwd()): LevelCatalogEntry[] {
  return loadLevelCatalog(rootDir).levels;
}

export interface LoadLevelOptions {
  rootDir?: string;
  variantId?: string | null;
}

export function resolveManifestPath(levelIdOrPath: string, rootDir = process.cwd()): string {
  // 1. Check catalog by ID first
  const catalog = loadLevelCatalog(rootDir);
  const entry = catalog.levels.find((l) => l.id === levelIdOrPath);
  if (entry) {
    return path.resolve(rootDir, entry.manifestPath);
  }

  // 2. Direct file or directory path
  const direct = path.resolve(rootDir, levelIdOrPath);
  if (fs.existsSync(direct)) {
    const stat = fs.statSync(direct);
    if (stat.isDirectory()) {
      return path.join(direct, 'manifest.json');
    }
    return direct;
  }

  // 3. Fallback: content/levels/<id>/manifest.json
  const byDir = path.resolve(rootDir, 'content/levels', levelIdOrPath, 'manifest.json');
  if (fs.existsSync(byDir)) {
    return byDir;
  }

  throw new LevelPackageError(
    'LEVEL_NOT_FOUND',
    `Could not locate level package "${levelIdOrPath}" in catalog or filesystem`
  );
}

export function loadLevelPackage(
  levelIdOrPath: string,
  opts: LoadLevelOptions = {}
): ResolvedLevelPackage & { manifestPath: string; packageDir: string } {
  const rootDir = opts.rootDir ?? process.cwd();
  const manifestPath = resolveManifestPath(levelIdOrPath, rootDir);
  const packageDir = path.dirname(manifestPath);

  const manifest = readStrictJsonFile<LevelPackageManifest>(manifestPath);
  const mIssues = validateLevelManifest(manifest);
  if (mIssues.length > 0) {
    throw new LevelPackageError('INVALID_MANIFEST', `Invalid manifest "${manifestPath}"`, mIssues);
  }

  const tuningPath = path.resolve(packageDir, manifest.tuningFile);
  const scenarioPath = path.resolve(packageDir, manifest.scenarioFile);

  const rawTuning = readStrictJsonFile<unknown>(tuningPath);
  const rawScenario = readStrictJsonFile<unknown>(scenarioPath);

  let sharedAssets: SharedAssetLibrary | null = null;
  const sharedPath = path.resolve(rootDir, 'content/shared/assets.json');
  if (fs.existsSync(sharedPath)) {
    sharedAssets = loadSharedAssetLibrary(rootDir);
  }

  const resolved = resolveLevelPackage({
    manifest,
    rawTuning,
    rawScenario,
    sharedAssets,
    variantId: opts.variantId ?? null,
  });

  return {
    ...resolved,
    manifestPath,
    packageDir,
  };
}
