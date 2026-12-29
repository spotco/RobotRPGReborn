I'll start by reading the Round 1 review and checking the current lab state, then re-run every live CLI check against the fixture and concept tests.

Round 1 is loaded. Next I’ll confirm the commit, docs contract, and CLI binary, then run the live re-verification against the fixture and concept packages.

Docs now describe path loading and the new CLI columns. I’ll smoke-check the binary, then run the full Round 2 live suite into `tmp/review-grok/`.

I’ll write a Round 2 runner under `tmp/review-grok/` and execute the full live CLI sequence from there.

The suite finished. I’m reading the live outputs next, including the failed pull-alias and mine casts.

Overlook pull preview resolved the hound alias and predicted a 2.2 m pull toward the caster. I’ll retest fixture on-body pull in range, then confirm JSON wave fields.

Round 2 re-verification ran live against commit `2db8f6b` and `dist/combat-cli.mjs`. Session files stayed under `tmp/review-grok/`. Tracked repository files were not modified.

**VERDICT: APPROVED**

All seven Round 1 approval items passed on the eval fixture and on the defend, compound-breach, and pull+elevation concepts.

## Item results

### 1. Wave schedule — PASS
`inspect` and `exec "waves"` now print trigger, telegraph, and expected spawn.

```text
WAVES (1):
  wave_flank "Flank Reinforcements" status=PENDING trigger=tick@180 warn=20t expectedSpawn=T200 spawns=[enemy_stalker_w1:flank_stalker@(20.00,12.50)]
```

Telegraph and spawn states:

```text
wave_flank "Flank Reinforcements" status=TELEGRAPHING trigger=tick@180 warn=20t spawnAt=T200 ...
wave_flank "Flank Reinforcements" status=SPAWNED trigger=tick@180 warn=20t spawnedAt=T200 ...
```

`advance until event wave_telegraph max 25s` stopped at tick 180. Observation JSON includes `"trigger":{"atTick":180,"kind":"tick"}`, `"telegraphTicks":20`, `"expectedSpawnTick":200`.

### 2. Compact observe columns — PASS
T0 table is aligned, with dedicated `SHD` and `ELEV` columns:

```text
ALLY        HP       SHD  EN   BR     POSITION    ELEV   TARGET  ACTION
Warden      920/920  -    100  0/170  3.50,8.00   0.00m  -       Hold
...
Marksman  440/440  -    100  0/85  18.50,4.50  1.00m  Engineer  Idle
```

After shield:

```text
Warden      911/920  160  80   5/170  3.45,8.00   0.00m  -       Aegis Barrier Dome | RECOVER 7/8 | 0.1s left
```

After elevation:

```text
Striker     441/490  -    100  17/110  16.31,4.26  0.90m  Marksman  Move (18.50,4.50)
```

HP, shield, EN, Break, position, elevation, and target stay in separate columns.

### 3. Point-target unit aliases — PASS
After closing range, `preview sniper cast E sapper` resolved to live sapper coordinates:

```text
"ok":true ... "targetPos":{"x":13500,"z":8000}
```

`sniper cast E sapper` then cast toward `(13.50,8.00)`.

Bad and unspawned aliases fail with `INVALID_POINT`:

```text
Line 1 [INVALID_POINT]: Invalid point target "not_a_unit"; expected "x z", "@anchor", or a living unit alias
Line 1 [INVALID_POINT]: Target unit "stalker" (enemy_stalker_w1) is not alive on the battlefield; supply "x z", "@anchor", or a living unit alias
```

Out-of-arena preview returns `"code":"INVALID_POINT"`. Incomplete `13.5` returns `SYNTAX_ERROR`.

### 4. On-body arc pull — PASS
Unit-alias and coordinate on-body aims both produced a real pull toward the caster:

```text
#90 t=105 projectile_impact ... contact=unit(enemy_sapper)
#92 t=105 pull actor=ally_sniper target=enemy_sapper skill=lab_vortex_pull proj=#6 pulse=0 amt=1692
```

Sapper moved `13.50,8.00` → `11.81,8.18`. Preview `predictedPull` was `distanceMm:1692` from `(13500,8000)` to `(11820,8193)`.

Off-body aim `11.0 8.0` still pulled toward the vortex: `amt=1692`, sapper `13.50,8.00` → `11.81,8.06`.

Overlook `sniper cast E hound` previewed `predictedPull.distanceMm:2200` toward the caster; live event `pull ... amt=1944`.

### 5. Hazard timings and loadouts — PASS
Terrain:

```text
haz_center (hazard) circle (12.50,6.20) r=1.40m phase=idle(rem=40t) dmg=35 brk=12 teams=all delay=40t warn=20t active=40t rest=60t pulse=20t
```

Overlook well also prints `kb=200mm status=slow(7000bps,30t)`.

Loadout shows skill punch and non-zero opening readiness; unspawned wave units resolve:

```text
Q: Piercing Rail Beam [lab_piercing_rail] ... dmg=125 brk=32 width=0.90m kb=240mm obsDmg=60 pierceCover=true pierceUnits=true
E: Gravity Vortex [lab_vortex_pull] ... dmg=40 brk=20 rad=2.60m pull=2.20m
E: Cryo Slow Pulse ... init=40t dmg=35 brk=15 ...
enemy_stalker_w1 ... [WAVE:wave_flank] ...
    Q: Dash Forward Attack ... init=20t dmg=65 ...
```

T0 `sniper cast Q sapper` succeeded. After closing, `engineer cast E 12.5 8.0` spawned a mine and `hazard_hit` the sapper. `init=0` is omitted from the loadout line; rail and mine are ready at tick 0.

### 6. Catalog vs path contract — PASS
Live catalog and path loading match the Deliverable 3 contract: Lab review uses package paths while `content/levels/index.json` is still empty.

```text
LEVEL CATALOG (0 levels registered)
VALID: tuning + scenario (eval_smoke_v6, v6)
```

`--level tmp/designer-eval-fixture/manifest.json` and `--level tmp/designer-eval-fixture` both validate. `--level eval_smoke_v6` exits 6:

```text
"code": "LEVEL_NOT_FOUND",
"error": "Could not locate level package \"eval_smoke_v6\" in catalog or filesystem"
```

Docs state `--level <id|path>` accepts catalog ID, package directory, or `manifest.json` path. Catalog registration remains the later implementor step in the Designer Brief.

### 7. Fixture loop and concept packages — PASS
Fixture loop:

| Check | Live result |
|---|---|
| `validate` default / `fast_capture` | Exit 0 |
| unknown variant | Exit 2, `UNKNOWN_VARIANT` |
| `init` / `observe compact\|full\|json` | Exit 0, readable tables |
| shield cast + 2s | `assert shield warden >= 1` passed, SHD `160` |
| elevation climb | `assert elevation striker >= 900` passed |
| `branch` | Hold vs team-auto diverged at tick 30 |
| `export-replay` + `verify` | `REPLAY VERIFIED (tick 30)` |
| `reset` | Back to tick 0 |
| `compare` | `fast_capture` labels untruncated |
| `compare --from-state --policy idle,team-auto` | 2-run table, exit 0 |
| `--help` / `help` | Full usage, exit 0 |

Fixture compare:

```text
idle       default       TIMEOUT  900   0%    4/4
team-auto  default       VICTORY  575  100%   4/4
push       default       VICTORY  373  100%   4/4
idle       fast_capture  TIMEOUT  900   0%    4/4
team-auto  fast_capture  VICTORY  535  100%   4/4
push       fast_capture  VICTORY  333  100%   4/4
```

**Cinder Relay (defend):** validated, including `short_hold`. Waves print `trigger=tick@80 warn=25t expectedSpawn=T105` and `trigger=zone_entered(zone_core,enemy)`. Intent shows `Hound ai=objective_hunter/vip_target,zone=zone_core,vip=ally_relay -> ally_relay`. Compact tables stay readable with five allies. Wave 1 spawned by T120. Idle still wins this concept (`VICTORY 600`); that is concept tuning, not a Lab CLI failure.

**Twin-Lock Drydock (compound breach):** indented objective tree with `requireUncontested=true`. After 40s team-auto, `gate_south` is `DESTROYED`, objective `50%`, both waves spawned (`obstacle_destroyed` at T198, `objective_progress>=40%` at T189). Team-auto now attacks the structure win condition. Full compare: idle `DEFEAT 811 0%`, team-auto `DEFEAT 912 50%`.

**Gravity Overlook (pull+elevation):** striker reached `ELEV 1.20m` on the ridge. Hazard timings and pull-into-well tools are inspectable. Compare: idle `TIMEOUT 1000 50%`, team-auto `VICTORY 846 100%`. Depth-3 compound still rejected: `MAX_DEPTH_EXCEEDED`.

ASCII maps now have a meter ruler and distinct glyphs (`S`/`M` on the fixture; `H`/`M`/`A` on Cinder; `S`/`M`/`A` on Drydock).

## Remaining non-blocking notes
These do not reopen the Round 1 approval bar:

- Fixture marksman still leaves the ridge: T0 `18.50,4.50 1.00m`, T40 `15.70,5.02 0.60m`, T120 `15.63,5.03 0.56m`. Overlook marksman was at `14.20,5.41 0.00m` by T151.
- Immediate `move` still cancels an in-progress shield; docs now state that rule. Isolated cast+advance still applied `+160`.
- `preview` remains raw JSON, and `ok:false` previews still exit 0.
- `COORDINATES:` map headers are still blank; the ruler and legend carry the positions.
- DSL docs still lead examples with `--level <levelId>` while the catalog is empty; path loading is documented and works.

The Lab CLI designer loop is usable for authoring, inspecting, and deterministically playtesting v6 packages from a manifest path.
