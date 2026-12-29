# First Breach Isolated Reference Package — Differential Parity Report

**Branch:** `lab/first-breach`  
**Pinned Reference Commit:** `ec36719569cf5fa5f758167ddb758ea437e526b4` (`master` v5 `tactical-v5`)  
**Package Path:** `content/levels/first-breach/` (`id: "first_breach"`, `version: "5.0.0"`, `category: "reference"`)  
**Catalog Entry:** `content/levels/index.json` → `content/levels/first-breach/manifest.json`  
**Verdict:** **PASS — 0 differences across files, state, events, metrics, CLI, and 3D/2D browser runtime**

---

## 1. Byte-Level File Integrity (SHA-256)

Legacy paths `content/combat/tuning.json` and `content/combat/scenario.json` remain untouched (`git diff ec367195 -- content/combat/tuning.json content/combat/scenario.json` is empty). The migrated package copies are 100% byte-identical:

| Artifact | Legacy / Source Path | Migrated Package Path | Size (B) | SHA-256 | Diff |
|---|---|---|---:|---|---|
| Tuning (`schemaVersion: 5`) | `content/combat/tuning.json` | `content/levels/first-breach/tuning.json` | 19,839 | `953444fe05dd2030bfef58e95ec9bc3a2627d8264d3b41ced20148f24529e2c3` | **0 bytes** |
| Scenario (`first_breach_v5`) | `content/combat/scenario.json` | `content/levels/first-breach/scenario.json` | 2,700 | `82f67613e044cba1a5446134d3d41997914ad45fdef2c98d34c9ec544ebdae34` | **0 bytes** |
| Replay Script D | `artifacts/combat-v5/tactical-d.dsl` | `content/levels/first-breach/replays/tactical-d.dsl` | 754 | `410d463783c6ad6b5861fec3d1ef7f7bc33ba6402814cee1de783ce04171b0ae` | **0 bytes** |
| Replay Script E | `artifacts/combat-v5/tactical-e-auto-assist.dsl` | `content/levels/first-breach/replays/tactical-e-auto-assist.dsl` | 283 | `295fa1096f33dcd2ebbe61b6877df945cd0cf7faf0cf752fc573e4ba1ae10413` | **0 bytes** |

Optional non-mutating local variant `high_tempo` (`energyRegenInterval: 10`, `energyRegenAmount: 3`) validates cleanly via `--variant high_tempo` while leaving `default` and legacy `content/combat/*` untouched.

---

## 2. Differential Replay Parity (All 7 Pinned `ec36719` Baselines)

Every workload was executed through `loadLevelPackage('first_breach')` (`content/levels/first-breach/manifest.json`) and compared byte-for-byte against `artifacts/baseline-ec36719/*.replay.json` and `*.json` (`tests/first-breach-parity.test.ts` → `FB-PARITY-02`):

| # | Workload | Result | End Tick | Allies (HP) | Enemy HP | Events | Obs. Destr. | Canonical State SHA-256 (12-char) | Canonical Events SHA-256 (12-char) | Diffs (State / Events / Metrics) | `verifyReplay` |
|---:|---|---|---:|---|---:|---:|---:|---|---|---|---|
| 1 | `idle` | `defeat` | 520 | 0/4 (`0`) | 2346 | 561 | 0 | `7db9a41dc00a` | `1f679e1eae4b` | **0 / 0 / 0** | PASS |
| 2 | `no-skills` | `defeat` | 520 | 0/4 (`0`) | 2346 | 561 | 0 | `ebd9a8eb1cd9` | `1f679e1eae4b` | **0 / 0 / 0** | PASS |
| 3 | `rush` | `defeat` | 657 | 0/4 (`0`) | 2253 | 641 | 0 | `c51e4227e5e8` | `4b6801204c59` | **0 / 0 / 0** | PASS |
| 4 | `spam` | `defeat` | 1566 | 0/4 (`0`) | 286 | 1698 | 1 | `37dbb76770e5` | `bb18659c5158` | **0 / 0 / 0** | PASS |
| 5 | `team-auto` | `defeat` | 459 | 0/4 (`0`) | 1494 | 672 | 0 | `faa8f5e105af` | `d9e9d2b562e8` | **0 / 0 / 0** | PASS |
| 6 | `tactical-d.dsl` | `victory` | 707 | 4/4 (`552`) | 0 | 993 | 1 (`cover_north`) | `6d98342ecc1a` | `b1c6191b7b60` | **0 / 0 / 0** | PASS |
| 7 | `tactical-e-auto-assist.dsl` | `victory` | 880 | 4/4 (`1105`) | 0 | 1302 | 1 | `d5dbdfc75092` | `89540c27ce79` | **0 / 0 / 0** | PASS |

---

## 3. CLI & Browser Parity Verification

| Verification Layer | Command / Test | Result |
|---|---|---|
| Build (`tsc` + Vite + CLI bundle) | `npm run build` | **PASS** |
| Unit + Differential + CLI Parity | `npm run test:unit` (includes `FB-PARITY-01`, `FB-PARITY-02`, `FB-PARITY-03`) | **131/131 PASS** (0 failures) |
| CLI Package Commands | `levels`, `validate --level first_breach`, `inspect --level first_breach`, `validate --level first_breach --variant high_tempo`, `compare --level first_breach --policy idle,team-auto --script tactical_d:... --script tactical_e:...` | **ALL PASS** (exact ticks, HP, and hashes) |
| 3D Tokyo Combat Regression Suite | `npx playwright test tests/three-combat.spec.ts --workers=1` | **3/3 PASS** (Gates C/D/E/F, 7 GLBs, <=1 mm Box3, zero overflow/overlap) |
| Lab Browser & First Breach Parity E2E | `npx playwright test tests/lab-browser.spec.ts --workers=1` | **3/3 PASS** (`?level=first_breach`, zero duplicate gallery cards, `launch-level-first_breach`, 3D↔2D parity, `tactical-e-auto-assist.dsl` victory @ T=880, 4/4 allies, 1105 HP, `verifyReplay === true`, victory outcome modal) |
| Legacy Path Immutability | `git diff ec367195 -- content/combat/tuning.json content/combat/scenario.json` | **EMPTY (0 diffs)** |
