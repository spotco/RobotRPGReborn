# Independent AGY Neon Code Review — Round 1 (`ec36719..c6b1bea`)

- **Reviewer:** Fresh Independent AGY Neon Code Reviewer (`Gemini Neon (High)`)
- **Subagent Conversation ID:** `d3fb6476-1658-494a-a785-682cc00840c8`
- **Commit Reviewed:** `c6b1bea`
- **Verdict:** **`CHANGES REQUESTED`**

## Findings

### CRITICAL / HIGH
- **H1:** DOM XSS via unescaped `visual.accentColor` (`combat-controller.ts:2822`, `validation.ts:1463`) and `entry.category` (`lab-menu.ts:214, 431, 443`).
- **H2:** WebGL / Three.js geometry & material leak in `UnitVisualAdapter` (`unit-visual-adapter.ts:231-233, 339-343, 437-443`) on rebuild, level switch, and `dispose()`.
- **H3:** Async race condition in `loadLevelById` / `loadVariantById` (`combat-controller.ts:548-566`, `lab-menu.ts:468-482`).
- **H4:** v6 `autoHeal` ignores `u.elevationMm` & `aimY` (`simulation.ts:6420-6458`).
- **H5:** Prototype chain manipulation in `deepMergeOverlay` (`resolver.ts:29-45`) — missing `__proto__`/`constructor`/`prototype` block.
- **H6:** Path-prefix traversal gap in CLI `serve` static handler (`cli/main.ts:551`).

### MEDIUM
- **M1:** `TelegraphRenderer.sync` stale cache key on level switch at T=0 + missing 3D platform elevation offsets.
- **M2:** Missing `terrainContext` in `flank`, dash/lunge previews, `computeCurrentPathForObservation`, and `generateRingCandidates`.
- **M3:** `loadReplay()` does not update `activeLevel` metadata or refresh `labMenu`.
- **M4:** Environmental hazard break drops active cast without `skill_cancel` or resetting movement/chase/relentless fields.
- **M5:** `preview.ts` Aegis fallback bps / `effBaseDmg === 0` guard and missing `getOutgoingDamageBps` on v6 heal previews.
- **M6:** CLI `compare` unsafe `pb.engine!` deref & `baseline` enemy totals omitting wave-spawned enemies.

### LOW / NIT
- **L1:** Knockback cone-telegraph shift hardcodes `degrees: 90` instead of `vSkill.coneDegrees ?? 90`.
- **L2:** Ranged basic `intendedTo.y` uses `directGroundHeight` instead of `autoAimY ?? directGroundHeight`.
- **L3:** Hardcoded absolute baseline path in `tests/lab-core.test.ts:99`.
