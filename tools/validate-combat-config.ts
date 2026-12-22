import fs from 'node:fs';
import { validateScenario, validateTuning } from '../src/game/combatConfig';

const [tuningPath, scenarioPath] = process.argv.slice(2);
if (!tuningPath || !scenarioPath) {
  console.error('Usage: validate-combat-config <tuning.json> <scenario.json>');
  process.exit(2);
}

const tRaw = JSON.parse(fs.readFileSync(tuningPath, 'utf8'));
const sRaw = JSON.parse(fs.readFileSync(scenarioPath, 'utf8'));
const tv = validateTuning(tRaw);
if (!tv.ok || !tv.value) {
  console.error(JSON.stringify({ ok: false, errors: tv.errors }, null, 2));
  process.exit(2);
}
const sv = validateScenario(sRaw, tv.value);
if (!sv.ok || !sv.value) {
  console.error(JSON.stringify({ ok: false, errors: sv.errors }, null, 2));
  process.exit(2);
}
console.log(JSON.stringify({ ok: true, warnings: sv.warnings }, null, 2));
