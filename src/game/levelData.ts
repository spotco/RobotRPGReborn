import defaultScenarioRaw from '../../content/combat/scenario.json';
import defaultTuningRaw from '../../content/combat/tuning.json';
import { validateScenario, validateTuning } from './combatConfig';
import { Scenario, Tuning } from './types';

export function loadDefaultTuning(): Tuning {
  const res = validateTuning(defaultTuningRaw);
  if (!res.ok || !res.value) {
    throw new Error(`Invalid default tuning.json: ${res.errors.map((e) => `${e.path}: ${e.message}`).join('; ')}`);
  }
  return res.value;
}

export function loadDefaultScenario(tuning?: Tuning): Scenario {
  const t = tuning ?? loadDefaultTuning();
  const res = validateScenario(defaultScenarioRaw, t);
  if (!res.ok || !res.value) {
    throw new Error(`Invalid default scenario.json: ${res.errors.map((e) => `${e.path}: ${e.message}`).join('; ')}`);
  }
  return res.value;
}

export const DEFAULT_TUNING: Tuning = loadDefaultTuning();
export const DEFAULT_SCENARIO: Scenario = loadDefaultScenario(DEFAULT_TUNING);

// Legacy visual constants for sceneBuilder.ts compatibility
export const ARENA_HALF_W = Math.max(Math.abs(DEFAULT_SCENARIO.arena.minX), Math.abs(DEFAULT_SCENARIO.arena.maxX)) + 0.5;
export const ARENA_HALF_D = Math.max(Math.abs(DEFAULT_SCENARIO.arena.minZ), Math.abs(DEFAULT_SCENARIO.arena.maxZ)) + 0.5;
