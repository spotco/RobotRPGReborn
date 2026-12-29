import {
  ScenarioConfig,
  SkillConfig,
  TacticProfile,
  TuningConfig,
  TuningConstants,
  UnitConfig,
  UnitVisualConfig,
} from '../core/types';

export interface SharedAssetLibrary {
  assetLibraryVersion: 1;
  constants: TuningConstants;
  tactics: Record<string, TacticProfile>;
  units: Record<string, UnitConfig>;
  skills: Record<string, SkillConfig>;
  visuals: Record<string, UnitVisualConfig>;
}

export interface LevelSharedRefs {
  units?: string[];
  skills?: string[];
  tactics?: string[];
}

export interface LevelVariantSpec {
  displayName: string;
  description: string;
  tuningOverrides?: Record<string, unknown>;
  scenarioOverrides?: Record<string, unknown>;
}

export interface LevelReplayRef {
  id: string;
  label: string;
  path: string;
  kind: 'dsl' | 'replay';
}

export type LevelCategory = 'reference' | 'assault' | 'defense' | 'custom';

export interface LevelPackageManifest {
  packageVersion: 1;
  id: string;
  version: string;
  displayName: string;
  subtitle: string;
  category: LevelCategory;
  tags: string[];
  author: string;
  description: string;
  designerNotes?: string;
  sharedAssetsVersion?: number;
  tuningFile: string;
  scenarioFile: string;
  overrides?: {
    tuning?: Record<string, unknown>;
    scenario?: Record<string, unknown>;
  };
  variants?: Record<string, LevelVariantSpec>;
  replays?: LevelReplayRef[];
}

export interface LevelCatalogEntry {
  id: string;
  manifestPath: string;
  displayName: string;
  category: LevelCategory;
  version: string;
  tags: string[];
  summary: string;
}

export interface LevelCatalog {
  catalogVersion: 1;
  levels: LevelCatalogEntry[];
}

export interface ResolvedLevelPackage {
  manifest: Readonly<LevelPackageManifest>;
  variantId: string | null;
  tuning: Readonly<TuningConfig>;
  scenario: Readonly<ScenarioConfig>;
  warnings: string[];
}
