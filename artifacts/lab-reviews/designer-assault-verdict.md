# Independent Level Designer Fidelity Review — Assault (`assault_iron_causeway`)

- **Designer Provenance:** Independent AGY Neon High subagent (`Level Designer — Assault`, conversation `c81397ea-739b-45df-9806-e3cc6c87f105`)
- **Creative Keyword:** `assault`
- **Specification:** `artifacts/level-specs/assault_iron_causeway.spec.md`
- **Implementor Provenance:** Separate AGY Neon High subagent (`Level Implementor — Assault (SB3)`, conversation `c8cba6c9-c38f-4e34-ae6b-212cc71ea621`)
- **Reviewed Commit:** `c6cf1d9` on `lab/level-assault`

---

**`FIDELITY VERDICT: APPROVED`**

All live CLI/DSL verification and interactive playtesting was executed remotely on **`surfacebook3`** inside `C:\Users\mooto\dev\.worktrees\robotrpg-level-assault` (with temporary playtest sessions kept strictly under `tmp/designer-assault-playtest/` and cleaned up afterward; zero repository files modified).

---

## 1. Validation, Inspection & Silhouette Audit

| Check | Command (on `surfacebook3`) | Result |
| :--- | :--- | :--- |
| Base validation | `node dist/combat-cli.mjs validate --level assault_iron_causeway` | **PASS** (`VALID: tuning + scenario (assault_iron_causeway, v6)`) |
| `fortified` variant | `node dist/combat-cli.mjs validate --level assault_iron_causeway --variant fortified` | **PASS** (`VALID: tuning + scenario (assault_iron_causeway, v6)`) |
| `rapid_assault` variant | `node dist/combat-cli.mjs validate --level assault_iron_causeway --variant rapid_assault` | **PASS** (`VALID: tuning + scenario (assault_iron_causeway, v6)`) |
| Full inspection | `node dist/combat-cli.mjs inspect --level assault_iron_causeway` | **PASS** — exact `24.00m × 16.00m` arena, all 10 obstacles, 2 elevated `1.00m` platforms, 3 linear ramps, 5 zones (`boost`, `slow`, 2 `hazard`, `capture`), 15 `@anchors`, `compound` (`all`) objective, and all 3 reactive waves match the spec 1:1. ASCII `map 0.5` silhouette reads cleanly at a glance. |

---

## 2. Deterministic Replay Verification & Event Stream Audit

Both reference replays passed bit-identical `verify` on `surfacebook3` and prove genuine strategic divergence with mutually exclusive route waves:

- **Strategy A — Center Blast-Gate Breach (`replays/strat_a_breach.replay.json`):**
  - `verify`: **`REPLAY VERIFIED (tick 1324)`** · `VICTORY`, `objective: 100%`, **`4/4` allies alive**.
  - **Route exclusivity:** `obs_blast_gate` shattered (`0/260`, `destroyed: true`), `wave_breach_alarm` spawned (`triggeredTick: 247`), `wave_citadel_reserve` spawned (`triggeredTick: 650`), `wave_catwalk_scramble` remained **`pending`**.
  - **Counterplay & tactical events verified:** `obstacle_destroyed: 2`, `pull: 5`, `hazard_hit: 59`, `hazard_telegraph: 19`, `break_start: 12`, `cast_pushback: 8`, `aegis_block: 6`, `aegis_pulse: 12`, `aegis_reorient: 1`, `shield_absorbed: 16`, `auto_heal: 20`, `dynamic_hazard_spawn: 3`. Wins via breach + Commander kill + deck hold even with 3 flanking/overwatch enemies still alive.
- **Strategy B — North Slipstream Catwalk Seizure (`replays/strat_b_catwalk.replay.json`):**
  - `verify`: **`REPLAY VERIFIED (tick 1459)`** · `VICTORY`, `objective: 100%`, **`4/4` allies alive**, `10/10` full garrison wipe.
  - **Route exclusivity:** `obs_blast_gate` completely untouched (`260/260`, `destroyed: false`), all 4 pilots assert `elevation >= 1000` atop `plat_north_catwalk`, `wave_catwalk_scramble` spawned (`triggeredTick: 22`), `wave_citadel_reserve` spawned (`triggeredTick: 1037`), `wave_breach_alarm` remained **`pending`**.
  - **Counterplay & tactical events verified:** `break_start: 13`, `cast_pushback: 22`, `pull: 4`, `hazard_hit: 25`, `aegis_block: 6`, `aegis_pulse: 15`, `aegis_reorient: 3`, `shield_absorbed: 12`, `auto_heal: 16`.

---

## 3. Firsthand Interactive Playtest & Mid-Battle Branching (`tmp/designer-assault-playtest/`)

1. **Reachability & Breach Previews (`tick 0`):**
   - `preview ally_kurumi move @command_deck` returned `pathReachable: true` (`arrivalTicks: 305`), automatically routing up `ramp_north_west` → across `plat_north_catwalk` → down `ramp_north_east` → `@command_deck` even with `obs_blast_gate` closed — confirming **zero softlocks**.
   - `preview ally_breacher cast E @gate_breach_west` confirmed exact `predictedObstacleDamage: { obs_blast_gate: 180 }` (`260 -> 80` HP).
2. **Branch Divergence from T40 Checkpoint (`branch_breach` vs `branch_catwalk`):**
   - **`branch_breach`:** `breach_thermite_charge` (`180` obsDmg) + `lab_piercing_rail` (`60` obsDmg) dropped `obs_blast_gate` to `20/260` on schedule while Kurumi's `kurumi_aegis` forced-taunted `enemy_hound_patrol` (`Kurumi*`) and `enemy_marksman_catwalk` began telegraphing `Marksman Rail Shot` (`CAST 14/26`) from `1.00m` High Ground.
   - **`branch_catwalk`:** Sending Ren and Kurumi via `@slipstream_entry` / `@catwalk_mid` climbed `plat_north_catwalk` cleanly (`ally_ren` at `1.00m` elevation), triggered `wave_catwalk_scramble` (`spawnedAt=T113`), kept `wave_breach_alarm` `PENDING`, and passed `assert elevation ally_ren >= 1000 and wave wave_catwalk_scramble and not wave wave_breach_alarm` — with `enemy_catwalk_stalker_1` visibly sprinting up `ramp_north_east` (`ELEV 0.89m`) to contest the catwalk!

---

## 4. Review of Implementor Tuning Deltas

- **Accepted (`bastion_commander` `950 HP / 140 BRK / spd 38`, `fortified: 1150 HP`; `assault_engineer` `480 HP / 110 BRK / autoHeal 26`; calibrated garrison HP/damage/speeds):**
  - These empirical combat calibrations are completely justified and preserve the exact tactical identity of the encounter. Even at these numbers, the full compound assault runs to T1324 (Strategy A) and T1459 (Strategy B) out of `1500` ticks, while maintaining clean separation against baselines (`idle` `TIMEOUT` 0%, `rush` `DEFEAT` 0%, `spam` `TIMEOUT` 75%, `team-auto` `DEFEAT` 50% @ T1493 vs both manual strategies winning `4/4` alive).
- **Non-blocking Designer Note (for any optional future polish):**
  - Both reference clears finish with crisp dramatic tension near the `1500`-tick clock (`T1324` / `T1459`); if future testing ever benchmarks `rapid_assault` (`1000t`), its tighter `180 HP` gate, `150%` slipstream, and `100t` capture make it a great opt-in speedrun variant without needing any changes to `default`.

---

## Final Verdict

**`FIDELITY VERDICT: APPROVED`** — `assault_iron_causeway` (**Iron Causeway Breach**) is faithful, mechanically rich, softlock-free, deterministically verified, and ready for sign-off.
