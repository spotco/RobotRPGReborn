# Independent Final Review Report — Deliverable 5 Integration & Sim Perf Optimization (`dev` @ `c5ad493`)

- **Reviewer Provenance:** Fresh Independent AGY Neon High Reviewer (`Integrated Levels Independent Reviewer`, conversation `73b1acdd-c5ae-4662-ba87-a6cedfd51ca9`)
- **Mode:** Read-only audit; zero repository files modified by reviewer
- **Target Branch / Commit:** `dev` @ `c5ad493` (covering `06a27e2`, `ef7f51c`, `c5ad493`, and perf commits `e4c7b32` + `62f5a61`)
- **Remote Verification Host:** `surfacebook3` (`C:\Users\mooto\dev\RobotRPGReborn`)

---

## 1. Findings by Severity

### Critical
None.

### High
None.

### Medium

1. **Overlapping/edge-touching platform early-return unsoundness in `isSegmentElevationLegal` (`e4c7b32`)**
   - **File:** `src/combat/core/terrain.ts` (L213–L235)
   - **Detail:** `allInsideSamePlat` was set to `true` whenever both endpoints `a` and `b` fell inside *any* platform `p` (with `!anyRamp`), without checking whether an *earlier* platform also intersected the segment AABB. Edge-touching platforms (`p1.minX === p0.maxX` with differing elevation) are schema-valid.
   - **Impact:** Zero impact on `first_breach`, `assault_iron_causeway`, or `defense_bastion_causeway` (all platforms are strictly disjoint) and 0 failures across all 131 unit tests / 11 verified replays.
   - **Post-Review Resolution:** Fixed immediately on `dev` by requiring `overlapPlatCount === 1 && allInsideSamePlat` + adding a unit regression test in `LAB-18`.

2. **Fixed `-128` heuristic slack in `findContinuousPath` is not universally hop-count-admissible (`62f5a61`)**
   - **File:** `src/combat/core/navigation.ts` (L364–L367)
   - **Detail:** Across `> 16` full-length hops (or `> 256` tiny hops) inside boost zones, cumulative `0.5`-per-sample rounding loss can exceed fixed `128`.
   - **Impact:** Unreachable on current maps; bit-identical across all 131 unit tests and all 11 verified replays.
   - **Post-Review Resolution:** Fixed immediately on `dev` by replacing fixed `- 128` with the provably hop-count-independent lower bound `Math.floor((minD * 20000) / (3 * maxCombinedBoostBps))`.

### Low

1. **Minor defensive/perf polish in `geometry.ts` & `navigation.ts`**
   - `src/combat/core/geometry.ts`: Added `radius >= 0` guards alongside upper bounds in `pointCloserThanSegmentXY`.
   - `src/combat/core/navigation.ts`: Updated `addNode` to pass `intactObstacles` instead of `obstacles`.
2. **Inconsistent JSON indentation in `defense_bastion_causeway`**
   - `manifest.json`, `scenario.json`, and `tuning.json` use PowerShell `ConvertTo-Json` indentation (`":  "`). Strictly valid JSON, zero BOM, zero mojibake.

---

## 2. Scope Audit Summary

### A. Integrated Level Catalog & Packages
- **Catalog (`content/levels/index.json`):** Cleanly registers 3 unique IDs (`first_breach`, `assault_iron_causeway`, `defense_bastion_causeway`) with matching `id`, `version`, `displayName`, `category`, and `tags` against each package's `manifest.json`.
- **Canonical Baseline Pin (`ec367195`):** **0 bytes diff** and identical git blob SHAs across `ec367195`, `HEAD:content/combat/`, and `HEAD:content/levels/first-breach/`:
  - `tuning.json`: `e97c3191fde3df7c5045834ed133e09d5ca51015`
  - `scenario.json`: `85d091daacb1914fd9d0a3442a6f4a57f70c0426`
- **Isolation, Strict JSON & `lab-menu.ts` Compatibility:** All 14 `.json` and 6 `.dsl` files under `content/levels/` parse cleanly with zero BOM and zero mojibake. All 10 bundled replay/DSL references across all 3 manifests use relative `replays/...` paths resolving cleanly under `BrowserLevelRepository.fetchLevelResourceText`.
- **Designer Fidelity & Strategic Divergence:** Live `compare` runs of all bundled DSL scripts match `designer-assault-verdict.md` and `designer-defense-verdict.md` down to exact tick, HP, command count, and state hash (`cc96beab6790`, `7cd408099ed8`, `9986c89443ed`, `d1e9143e7c3e`).

### B. Simulation Performance Optimizations (`e4c7b32` & `62f5a61`)
- Verified mathematically exact safe-integer bounds, `-0` normalization, float-band pre-reject (`~3.3e-16 << 1e-9` guard band with exact BigInt fallback), pure `observe({ includePaths: false })`, and full `verifyReplay` retention in `compare`.

---

## 3. Remote Verification Log (`surfacebook3`)

| Check | Result |
| :--- | :--- |
| Baseline 0-byte diff (`ec367195` vs `content/combat/` & `content/levels/first-breach/`) | **PASS** — 0 chars diff, identical blob SHAs |
| `npm run test:unit` | **PASS** — `131/131` pass, `0` fail (`53.8s`) |
| `node dist/combat-cli.mjs levels` | **PASS** — `LEVEL CATALOG (3)` |
| `validate` across all 3 levels & all variants (8/8) | **PASS** — all 8 valid (`v5` / `v6`) |
| `verify` bundled replays (4/4: Assault A/B, Defense A/B) | **PASS** — `1324`, `1459`, `1014`, `1043` |
| `verify` pinned `ec36719` baseline replays (7/7) | **PASS** — all 7 verified |
| `compare` bundled DSL scripts (6/6) | **PASS** — 6/6 `VICTORY`, exact hash parity |
| Strict JSON, BOM, mojibake & `lab-menu` path audit (20 files) | **PASS** — 14/14 JSON, 20/20 clean, 10/10 isolated refs |

---

**VERDICT: PASS**
