import {
  isIn120DegCone,
  isIn90DegCone,
  isInCircleEffect,
  pointCloserThanSegment,
  pointInObstacleXZ,
} from '../core/geometry';
import { formatMm, formatMmExact, formatTicksSec } from '../core/math';
import { pointInRectInclusive, pointInTerrainZone } from '../core/terrain';
import {
  ActionState,
  CombatCommand,
  Footprint,
  ObjectiveConfig,
  Observation,
  ScenarioConfig,
  SkillConfig,
  TuningConfig,
  UnitObservation,
  Vec2,
  WaveTriggerConfig,
} from '../core/types';

function unitShortName(obs: Observation, id: string | null): string {
  if (!id) return '-';
  const u = obs.units.find((x) => x.id === id);
  return u ? u.displayName : id;
}

function formatActionSummary(obs: Observation, u: UnitObservation): string {
  if (!u.alive) return 'DEAD';
  const parts: string[] = [];
  if (u.statuses.some((s) => s.id === 'broken')) {
    const st = u.statuses.find((s) => s.id === 'broken')!;
    parts.push(`BROKEN (${formatTicksSec(Math.max(0, st.untilTick - obs.tick))} left)`);
  }
  if (u.actions.aura) {
    const a = u.actions.aura;
    const aff =
      a.footprint.kind === 'aura' && a.footprint.affectedIds.length > 0
        ? a.footprint.affectedIds.map((id) => unitShortName(obs, id)).join(', ')
        : 'none';
    const remStr = a.totalTicks === null ? '∞' : `${formatTicksSec(a.remainingTicks ?? 0)} left`;
    parts.push(`${a.displayName} | CHANNEL ${remStr} | ${aff}`);
  }
  if (u.actions.foreground) {
    parts.push(formatForegroundAction(obs, u.actions.foreground));
  }
  if (parts.length > 0) return parts.join(' ; ');

  switch (u.movement.kind) {
    case 'guard':
      return u.team === 'ally' ? 'Guard' : 'Idle';
    case 'hold':
      return 'Hold';
    case 'move':
      return `Move (${formatMm(u.movement.destination.x)},${formatMm(u.movement.destination.z)})`;
    case 'flank':
      return `Flank ${unitShortName(obs, u.movement.targetId)}`;
    case 'focus':
      return `Focus ${unitShortName(obs, u.movement.targetId)}`;
    case 'kite':
      return `Kite ${unitShortName(obs, u.movement.targetId)} ${formatMm(u.movement.gap)}m`;
  }
}

export function formatForegroundAction(obs: Observation, a: ActionState): string {
  const phaseLabel = a.phase.toUpperCase();
  const timing =
    a.totalTicks === null
      ? '∞'
      : `${a.elapsedTicks}/${a.totalTicks} | ${formatTicksSec(a.remainingTicks ?? 0)} left`;
  let targetStr = '';
  if (a.phase !== 'recover') {
    if (a.footprint.kind === 'unit' && a.targetId) {
      targetStr = ` | → ${unitShortName(obs, a.targetId)}`;
    } else if (a.footprint.kind === 'circle' && a.footprint.originRadius === 0) {
      targetStr = ` | → (${formatMm(a.footprint.center.x)},${formatMm(a.footprint.center.z)})`;
    } else if (a.footprint.kind === 'cone' && a.targetId) {
      targetStr = ` | → ${unitShortName(obs, a.targetId)}`;
    } else if (a.footprint.kind === 'capsule') {
      targetStr = ` | → (${formatMm(a.footprint.to.x)},${formatMm(a.footprint.to.z)})`;
    } else if (a.targetId) {
      targetStr = ` | → ${unitShortName(obs, a.targetId)}`;
    }
  }
  return `${a.displayName} | ${phaseLabel} ${timing}${targetStr}`;
}

function formatDynamicTable(headers: string[], rows: string[][], minWidths?: number[]): string[] {
  const widths = headers.map((h, i) => {
    let w = Math.max(h.length, minWidths?.[i] ?? 0);
    for (const r of rows) {
      if (r[i].length > w) w = r[i].length;
    }
    return w + 2;
  });
  const renderRow = (cells: string[]): string =>
    cells
      .map((c, i) => (i === cells.length - 1 ? c : c + ' '.repeat(Math.max(2, widths[i] - c.length))))
      .join('');
  return [renderRow(headers), ...rows.map(renderRow)];
}

export function formatTriggerSummary(t: WaveTriggerConfig): string {
  switch (t.kind) {
    case 'tick':
      return `tick@${t.atTick}`;
    case 'enemies_remaining':
      return `enemies_remaining<=${t.count}`;
    case 'unit_dead':
      return `unit_dead(${t.unitId})`;
    case 'unit_hp_pct':
      return `unit_hp_pct(${t.unitId}<=${Math.round((t.maxBps ?? 0) / 100)}%)`;
    case 'zone_entered':
      return `zone_entered(${t.zoneId},${t.team}${t.unitIds && t.unitIds.length > 0 ? `,units=[${t.unitIds.join(',')}]` : ''})`;
    case 'obstacle_destroyed':
      return `obstacle_destroyed(${t.obstacleId})`;
    case 'objective_progress':
      return `objective_progress>=${t.minPct}%`;
  }
}

export function formatCompact(obs: Observation): string {
  const lines: string[] = [];
  lines.push(
    `${obs.scenarioName.toUpperCase()} | tick ${obs.tick}/${obs.timeLimitTicks} | ${formatTicksSec(obs.tick)} | ${obs.result.toUpperCase()} | projectiles=${obs.projectiles.length} zones=${obs.activeZones.length}`
  );
  if (obs.objectiveState) {
    lines.push(
      `OBJECTIVE: ${obs.objectiveState.summary} [${obs.objectiveState.progressPct}%]${obs.waves && obs.waves.length > 0 ? ` | waves ${obs.objectiveState.wavesSpawned}/${obs.objectiveState.wavesTotal}` : ''}`
    );
  }
  lines.push('');

  const allies = obs.units.filter((u) => u.team === 'ally');
  const enemies = obs.units.filter((u) => u.team === 'enemy');
  const showShieldCol = obs.schemaVersion === 6 || obs.units.some((u) => (u.shieldHp ?? 0) > 0);
  const showElevCol = obs.schemaVersion === 6 || obs.units.some((u) => (u.elevationMm ?? 0) > 0);

  const buildUnitRows = (list: UnitObservation[], isEnemy: boolean): string[][] =>
    list.map((u) => {
      const hp = `${u.resources.hp}/${u.resources.maxHp}`;
      const shd = (u.shieldHp ?? 0) > 0 ? String(u.shieldHp) : '-';
      const en = String(u.resources.energy);
      const br = `${u.resources.break}/${u.resources.maxBreak}`;
      const pos = `${formatMm(u.body.x)},${formatMm(u.body.z)}`;
      const elev = `${formatMm(u.elevationMm ?? 0)}m`;
      const tgt = isEnemy
        ? u.forcedTargetId
          ? `${unitShortName(obs, u.forcedTargetId)}*`
          : u.targetId
            ? unitShortName(obs, u.targetId)
            : '-'
        : u.targetId
          ? unitShortName(obs, u.targetId)
          : '-';
      const cells: string[] = [u.displayName, hp];
      if (showShieldCol) cells.push(shd);
      cells.push(en, br, pos);
      if (showElevCol) cells.push(elev);
      cells.push(tgt, formatActionSummary(obs, u));
      return cells;
    });

  const allyHeaders = ['ALLY', 'HP'];
  if (showShieldCol) allyHeaders.push('SHD');
  allyHeaders.push('EN', 'BR', 'POSITION');
  if (showElevCol) allyHeaders.push('ELEV');
  allyHeaders.push('TARGET', 'ACTION');

  const enemyHeaders = ['ENEMY', 'HP'];
  if (showShieldCol) enemyHeaders.push('SHD');
  enemyHeaders.push('EN', 'BR', 'POSITION');
  if (showElevCol) enemyHeaders.push('ELEV');
  enemyHeaders.push('TARGET', 'ACTION');

  lines.push(...formatDynamicTable(allyHeaders, buildUnitRows(allies, false)));
  lines.push('');
  lines.push(...formatDynamicTable(enemyHeaders, buildUnitRows(enemies, true)));

  return lines.join('\n');
}

function pointInFootprintSample(pt: Vec2, fp: Footprint): boolean {
  const sampleBody = { x: pt.x, z: pt.z, y: 0, radius: 0, height: 0 };
  switch (fp.kind) {
    case 'none':
    case 'unit':
      return false;
    case 'circle':
      return isInCircleEffect(fp.center, fp.radius + fp.originRadius, sampleBody);
    case 'aura':
      return isInCircleEffect(fp.center, fp.radius + fp.originRadius, sampleBody);
    case 'cone':
      return fp.degrees === 120
        ? isIn120DegCone(fp.origin, fp.heading, fp.originRadius, fp.range, sampleBody)
        : isIn90DegCone(fp.origin, fp.heading, fp.originRadius, fp.range, sampleBody);
    case 'capsule':
      return pointCloserThanSegment(fp.from, fp.to, pt, fp.radius, true);
  }
}

export function formatAsciiMap(obs: Observation, resolutionMm = 500): { ok: true; text: string } | { ok: false; message: string } {
  if (!Number.isSafeInteger(resolutionMm) || resolutionMm <= 0) {
    return { ok: false, message: 'Map resolution must be a positive integer in mm' };
  }
  const cols = Math.ceil(obs.arena.width / resolutionMm);
  const rows = Math.ceil(obs.arena.depth / resolutionMm);
  if (cols > 200 || rows > 100) {
    return {
      ok: false,
      message: `Display resolution ${formatMm(resolutionMm)}m exceeds limit (${cols}x${rows}, max 200x100)`,
    };
  }

  const unitSymbols = new Map<string, string>();
  const allies = obs.units.filter((u) => u.team === 'ally');
  allies.forEach((u, idx) => unitSymbols.set(u.id, idx < 9 ? String(idx + 1) : 'A'));
  const enemies = obs.units.filter((x) => x.team === 'enemy');
  if (obs.schemaVersion === 6) {
    // Assign distinct uppercase enemy glyphs avoiding terrain symbols X (hazard) and Z (capture) first
    const used = new Set<string>(['X', 'Z']);
    const fallbackPool = 'ABCDEFGHIJKLMNOPQRSTUVWYZabcdefghijklmnopqrstuvwxyz'.split('');
    for (const u of enemies) {
      const preferred =
        u.role === 'sentinel'
          ? 'S'
          : u.role === 'mortar'
            ? 'M'
            : u.role === 'hound'
              ? 'H'
              : (u.displayName[0] ?? 'E').toUpperCase();
      let glyph = preferred;
      if (used.has(glyph) || !/^[A-Za-z]$/.test(glyph)) {
        glyph = fallbackPool.find((ch) => !used.has(ch)) ?? 'E';
      }
      used.add(glyph);
      unitSymbols.set(u.id, glyph);
    }
  } else {
    for (const u of enemies) {
      if (u.role === 'sentinel') unitSymbols.set(u.id, 'S');
      else if (u.role === 'mortar') unitSymbols.set(u.id, 'M');
      else if (u.role === 'hound') unitSymbols.set(u.id, 'H');
      else unitSymbols.set(u.id, (u.displayName[0] ?? 'E').toUpperCase());
    }
  }

  // Assign living unit centers by integer floor division (§22.4)
  const cellUnits = new Map<string, string[]>();
  for (const u of obs.units) {
    if (!u.alive) continue;
    const c = Math.min(cols - 1, Math.max(0, Math.floor(u.body.x / resolutionMm)));
    const r = Math.min(rows - 1, Math.max(0, Math.floor(u.body.z / resolutionMm)));
    const key = `${c},${r}`;
    const arr = cellUnits.get(key) ?? [];
    arr.push(unitSymbols.get(u.id) ?? '?');
    cellUnits.set(key, arr);
  }

  const enemyFootprints: Footprint[] = [];
  const allyFootprints: Footprint[] = [];
  for (const u of obs.units) {
    if (!u.alive) continue;
    const fg = u.actions.foreground;
    if (fg && (fg.phase === 'cast' || fg.phase === 'channel') && fg.footprint.kind !== 'none' && fg.footprint.kind !== 'unit') {
      if (u.team === 'enemy') enemyFootprints.push(fg.footprint);
      else allyFootprints.push(fg.footprint);
    }
    if (u.actions.aura && u.actions.aura.footprint.kind === 'aura') {
      allyFootprints.push(u.actions.aura.footprint);
    }
  }

  const lines: string[] = [];
  lines.push(`MAP (${formatMm(obs.arena.width)}m x ${formatMm(obs.arena.depth)}m @ ${formatMm(resolutionMm)}m)`);
  if (obs.schemaVersion === 6 && cols >= 4) {
    // Compact meter ruler header aligned to cell columns
    const stepM = obs.arena.width >= 30000 ? 10 : obs.arena.width >= 12000 ? 5 : 2;
    const rulerChars = new Array<string>(cols).fill(' ');
    for (let m = 0; m * 1000 <= obs.arena.width; m += stepM) {
      const col = Math.min(cols - 1, Math.floor((m * 1000) / resolutionMm));
      const lbl = `${m}m`;
      if (col + lbl.length <= cols) {
        let canPlace = true;
        for (let k = 0; k < lbl.length; k++) {
          if (rulerChars[col + k] !== ' ') {
            canPlace = false;
            break;
          }
        }
        if (canPlace) {
          for (let k = 0; k < lbl.length; k++) rulerChars[col + k] = lbl[k];
        }
      }
    }
    lines.push(rulerChars.join('').trimEnd());
  }
  for (let r = 0; r < rows; r++) {
    let rowStr = '';
    const sampleZ = r * resolutionMm + Math.floor(resolutionMm / 2);
    for (let c = 0; c < cols; c++) {
      const key = `${c},${r}`;
      const uList = cellUnits.get(key);
      if (uList && uList.length > 1) {
        rowStr += '*';
        continue;
      }
      if (uList && uList.length === 1) {
        rowStr += uList[0];
        continue;
      }
      const samplePt: Vec2 = { x: c * resolutionMm + Math.floor(resolutionMm / 2), z: sampleZ };
      let sym = '.';
      let hitObs = false;
      for (const obsRect of obs.obstacles) {
        if (obsRect.destroyed) continue;
        if (pointInObstacleXZ(samplePt, obsRect)) {
          sym = obsRect.kind === 'high' ? '#' : '=';
          hitObs = true;
          break;
        }
      }
      if (!hitObs) {
        if (enemyFootprints.some((fp) => pointInFootprintSample(samplePt, fp))) {
          sym = '!';
        } else if (allyFootprints.some((fp) => pointInFootprintSample(samplePt, fp))) {
          sym = '+';
        } else {
          // v6 greybox terrain layer (hazards, capture, ramps, platforms, slow/boost zones)
          const dynHaz = (obs.dynamicHazards ?? []).some(
            (h) => (samplePt.x - h.center.x) ** 2 + (samplePt.z - h.center.z) ** 2 <= h.radius * h.radius
          );
          if (dynHaz) {
            sym = 'X';
          } else {
            const zones = obs.terrainZones ?? [];
            const hazZ = zones.find((z) => z.kind === 'hazard' && pointInTerrainZone(samplePt, z));
            const capZ = zones.find((z) => z.kind === 'capture' && pointInTerrainZone(samplePt, z));
            const ramp = (obs.ramps ?? []).find((rm) => pointInRectInclusive(samplePt, rm.minX, rm.maxX, rm.minZ, rm.maxZ));
            const plat = (obs.platforms ?? []).find((pl) => pointInRectInclusive(samplePt, pl.minX, pl.maxX, pl.minZ, pl.maxZ));
            const slowZ = zones.find((z) => z.kind === 'slow' && pointInTerrainZone(samplePt, z));
            const boostZ = zones.find((z) => z.kind === 'boost' && pointInTerrainZone(samplePt, z));
            if (hazZ) sym = 'X';
            else if (capZ) sym = 'Z';
            else if (ramp) sym = '/';
            else if (plat) sym = '^';
            else if (slowZ) sym = '~';
            else if (boostZ) sym = '>';
          }
        }
      }
      rowStr += sym;
    }
    lines.push(rowStr);
  }

  lines.push('COORDINATES:');
  if (obs.schemaVersion === 6) {
    lines.push('LEGEND: #=high-wall ==low-cover ^=platform /=ramp ~=slow >=boost X=hazard Z=capture !=enemy-aoe +=ally-aoe');
  }
  for (const u of obs.units) {
    const sym = unitSymbols.get(u.id) ?? '?';
    const elevStr = (u.elevationMm ?? 0) > 0 ? ` elev=${formatMmExact(u.elevationMm!)}m` : '';
    const stateStr = u.alive
      ? `(${formatMmExact(u.body.x)}, ${formatMmExact(u.body.z)}) r=${formatMmExact(u.body.radius)}m${elevStr}`
      : 'DEAD';
    lines.push(`  [${sym}] ${u.id} (${u.displayName}): ${stateStr}`);
  }

  return { ok: true, text: lines.join('\n') };
}

function formatObjectiveTreeLines(
  cfg: Readonly<ObjectiveConfig>,
  obs: Observation,
  indent = '    ',
  stateNode?: Observation['objectiveState']
): string[] {
  const outLines: string[] = [];
  const oState = stateNode ?? obs.objectiveState;
  const zones = obs.terrainZones ?? [];
  const waves = obs.waves ?? [];
  const aliveAllies = obs.units.filter((u) => u.team === 'ally' && u.alive).length;
  const aliveEnemies = obs.units.filter((u) => u.team === 'enemy' && u.alive).length;
  const pendingEnemyWaves = waves.filter(
    (w) => w.status !== 'spawned' && w.spawnPoints.length > 0
  ).length;
  const minAllies = cfg.minimumSurvivingAllies ?? 1;
  const resolveStatus = (localDone: boolean, localFailed = false): 'FAILED' | 'DONE' | 'ACTIVE' => {
    const failed = Boolean(stateNode?.failed) || localFailed || aliveAllies < minAllies;
    if (failed) return 'FAILED';
    const done = stateNode ? stateNode.completed : localDone;
    return done ? 'DONE' : 'ACTIVE';
  };

  switch (cfg.kind) {
    case 'compound': {
      const mode = cfg.mode ?? 'all';
      const statusTag = stateNode
        ? stateNode.failed
          ? ' [FAILED]'
          : stateNode.completed
            ? ' [DONE]'
            : ' [ACTIVE]'
        : '';
      outLines.push(`${indent}- compound${statusTag} (mode=${mode}, minAllies=${minAllies}):`);
      const subs = cfg.subObjectives ?? [];
      for (let i = 0; i < subs.length; i++) {
        outLines.push(...formatObjectiveTreeLines(subs[i], obs, indent + '  ', stateNode?.subObjectives?.[i]));
      }
      break;
    }
    case 'captureZone': {
      const zIds = cfg.zoneIds ?? [];
      const hold = cfg.holdTicks ?? 1;
      const reqUnc = cfg.requireUncontested !== false;
      const unitFilter = cfg.unitIds && cfg.unitIds.length > 0 ? ` units=[${cfg.unitIds.join(',')}]` : '';
      const zParts = zIds.map((zid) => {
        const z = zones.find((x) => x.id === zid);
        const p = z?.captureProgressTicks ?? oState?.zoneProgressTicks?.[zid] ?? 0;
        return `${zid}=${p}/${hold}t`;
      });
      const done = zIds.length > 0 && zIds.every((zid) => (zones.find((x) => x.id === zid)?.captureProgressTicks ?? 0) >= hold);
      const st = resolveStatus(done);
      outLines.push(
        `${indent}- captureZone [${st}] zones=[${zParts.join(', ')}] requireUncontested=${reqUnc}${unitFilter} minAllies=${minAllies}`
      );
      break;
    }
    case 'defeatTargets': {
      const tIds = cfg.targetIds ?? [];
      const deadCount = tIds.filter((id) => {
        const u = obs.units.find((x) => x.id === id);
        return Boolean(u && !u.alive);
      }).length;
      const done = tIds.length > 0 && deadCount === tIds.length;
      const st = resolveStatus(done);
      outLines.push(
        `${indent}- defeatTargets [${st}] targets=[${tIds.join(', ')}] (${deadCount}/${tIds.length}) minAllies=${minAllies}`
      );
      break;
    }
    case 'destroyObstacles': {
      const oIds = cfg.obstacleIds ?? [];
      const destCount = oIds.filter((id) => Boolean(obs.obstacles.find((x) => x.id === id)?.destroyed)).length;
      const done = oIds.length > 0 && destCount === oIds.length;
      const st = resolveStatus(done);
      outLines.push(
        `${indent}- destroyObstacles [${st}] obstacles=[${oIds.join(', ')}] (${destCount}/${oIds.length}) minAllies=${minAllies}`
      );
      break;
    }
    case 'defendTarget': {
      const targetTicks = cfg.surviveTicks ?? obs.timeLimitTicks;
      const breachLim = cfg.breachTicks ?? 50;
      const vip = cfg.targetUnitId ? obs.units.find((u) => u.id === cfg.targetUnitId) : null;
      const z = cfg.zoneId ? zones.find((x) => x.id === cfg.zoneId) : null;
      const vipDead = Boolean(cfg.targetUnitId && vip && !vip.alive);
      const breached = Boolean(cfg.zoneId && (z?.breachProgressTicks ?? 0) >= breachLim);
      const clearOk = cfg.requireClearWaves ? aliveEnemies === 0 && pendingEnemyWaves === 0 : true;
      const done = !vipDead && !breached && obs.tick >= targetTicks && clearOk;
      const st = resolveStatus(done, vipDead || breached);
      const bits: string[] = [`survive=${Math.min(obs.tick, targetTicks)}/${targetTicks}t`];
      if (cfg.targetUnitId) bits.push(`vip=${cfg.targetUnitId}(${vip && !vip.alive ? 'DEAD' : `${vip?.resources.hp ?? '?'}hp`})`);
      if (cfg.zoneId) bits.push(`zone=${cfg.zoneId}(breach=${z?.breachProgressTicks ?? 0}/${breachLim}t)`);
      if (cfg.requireClearWaves) bits.push(`requireClearWaves=true`);
      bits.push(`minAllies=${minAllies}`);
      outLines.push(`${indent}- defendTarget [${st}] ${bits.join(' ')}`);
      break;
    }
    case 'survive': {
      const targetTicks = cfg.surviveTicks ?? obs.timeLimitTicks;
      const done = obs.tick >= targetTicks;
      const st = resolveStatus(done);
      outLines.push(
        `${indent}- survive [${st}] ${Math.min(obs.tick, targetTicks)}/${targetTicks}t minAllies=${minAllies}`
      );
      break;
    }
    case 'eliminateAll': {
      const reqWaves = cfg.requireClearWaves !== false;
      const done = aliveEnemies === 0 && (!reqWaves || pendingEnemyWaves === 0);
      const st = resolveStatus(done);
      outLines.push(
        `${indent}- eliminateAll [${st}] aliveEnemies=${aliveEnemies} requireClearWaves=${reqWaves} minAllies=${minAllies}`
      );
      break;
    }
  }
  return outLines;
}

export function formatObjectives(obs: Observation, objCfg?: Readonly<ObjectiveConfig>): string {
  const lines: string[] = ['OBJECTIVES:'];
  if (!obs.objectiveState) {
    lines.push(`  Eliminate all hostiles | result=${obs.result}`);
    return lines.join('\n');
  }
  const o = obs.objectiveState;
  lines.push(`  Kind: ${o.kind} | Progress: ${o.progressPct}% | Completed: ${o.completed} | Failed: ${o.failed}`);
  lines.push(`  Summary: ${o.summary}`);
  if (o.surviveTicksTarget > 0) {
    lines.push(`  Survive: ${o.surviveTicksElapsed}/${o.surviveTicksTarget} ticks`);
  }
  if (Object.keys(o.zoneProgressTicks).length > 0) {
    lines.push(
      `  Zone Capture (target ${o.zoneTargetTicks}t): ${Object.entries(o.zoneProgressTicks)
        .map(([k, v]) => `${k}=${v}/${o.zoneTargetTicks}t`)
        .join(', ')}`
    );
  }
  if (Object.keys(o.zoneBreachTicks).length > 0) {
    lines.push(
      `  Zone Breach: ${Object.entries(o.zoneBreachTicks)
        .map(([k, v]) => `${k}=${v}t`)
        .join(', ')}`
    );
  }
  if (o.remainingTargetIds.length > 0) {
    lines.push(`  Remaining Targets: ${o.remainingTargetIds.join(', ')}`);
  }
  if (o.remainingObstacleIds.length > 0) {
    lines.push(`  Remaining Obstacles: ${o.remainingObstacleIds.join(', ')}`);
  }
  if (o.wavesTotal > 0) {
    lines.push(`  Waves Spawned: ${o.wavesSpawned}/${o.wavesTotal}`);
  }
  if (objCfg) {
    lines.push('  Tree:');
    lines.push(...formatObjectiveTreeLines(objCfg, obs, '    ', o));
  }
  return lines.join('\n');
}

export function formatTerrain(obs: Observation): string {
  const lines: string[] = [
    `TERRAIN (${formatMm(obs.arena.width)}m x ${formatMm(obs.arena.depth)}m):`,
    `  Obstacles (${obs.obstacles.length}):`,
  ];
  for (const o of obs.obstacles) {
    lines.push(
      `    ${o.id} (${o.kind}) [${formatMm(o.minX)}..${formatMm(o.maxX)}, ${formatMm(o.minZ)}..${formatMm(o.maxZ)}] h=${formatMm(o.height)}m hp=${o.maxHp > 0 ? `${o.hp}/${o.maxHp}` : 'indestructible'}${o.destroyed ? ' DESTROYED' : ''}`
    );
  }
  const plats = obs.platforms ?? [];
  if (plats.length > 0) {
    lines.push(`  Platforms (${plats.length}):`);
    for (const p of plats) {
      lines.push(
        `    ${p.id}${p.label ? ` "${p.label}"` : ''} [${formatMm(p.minX)}..${formatMm(p.maxX)}, ${formatMm(p.minZ)}..${formatMm(p.maxZ)}] elev=${formatMm(p.elevationMm)}m`
      );
    }
  }
  const ramps = obs.ramps ?? [];
  if (ramps.length > 0) {
    lines.push(`  Ramps (${ramps.length}):`);
    for (const r of ramps) {
      lines.push(
        `    ${r.id}${r.label ? ` "${r.label}"` : ''} [${formatMm(r.minX)}..${formatMm(r.maxX)}, ${formatMm(r.minZ)}..${formatMm(r.maxZ)}] ${formatMm(r.fromElevationMm)}m->${formatMm(r.toElevationMm)}m axis=${r.axis} dir=${r.ascendingDir}`
      );
    }
  }
  const zones = obs.terrainZones ?? [];
  if (zones.length > 0) {
    lines.push(`  Terrain Zones (${zones.length}):`);
    for (const z of zones) {
      const geom =
        z.shape === 'circle'
          ? `circle (${formatMm(z.x ?? 0)},${formatMm(z.z ?? 0)}) r=${formatMm(z.radius ?? 0)}m`
          : `rect [${formatMm(z.minX ?? 0)}..${formatMm(z.maxX ?? 0)}, ${formatMm(z.minZ ?? 0)}..${formatMm(z.maxZ ?? 0)}]`;
      let extra: string;
      if (z.kind === 'hazard') {
        const remTicks =
          z.phase === 'dormant' || z.phaseEndsTick === null
            ? null
            : Math.max(0, z.phaseEndsTick - obs.tick);
        const hParts = [
          `phase=${z.phase}${remTicks !== null ? `(rem=${remTicks}t)` : ''}`,
          `dmg=${z.damagePerPulse}`,
          `brk=${z.breakPerPulse}`,
          `teams=${z.affectsTeams}`,
          `delay=${z.initialDelayTicks}t`,
          `warn=${z.telegraphTicks}t`,
          `active=${z.activeDurationTicks}t`,
          `rest=${z.inactiveDurationTicks}t`,
          `pulse=${z.pulseIntervalTicks}t`,
        ];
        if ((z.knockbackMm ?? 0) > 0) hParts.push(`kb=${z.knockbackMm}mm`);
        if (z.statusId) hParts.push(`status=${z.statusId}(${z.statusMagnitudeBps ?? 10000}bps,${z.statusDurationTicks ?? 0}t)`);
        if (z.activationTrigger) hParts.push(`trigger=${formatTriggerSummary(z.activationTrigger)}`);
        extra = ' ' + hParts.join(' ');
      } else if (z.kind === 'capture') {
        extra = ` owner=${z.owner} cap=${z.captureProgressTicks}t breach=${z.breachProgressTicks}t`;
      } else {
        extra = ` moveCostBps=${z.moveCostBps}`;
      }
      lines.push(`    ${z.id} (${z.kind}) ${geom}${extra}`);
    }
  }
  const dyn = obs.dynamicHazards ?? [];
  if (dyn.length > 0) {
    lines.push(`  Dynamic Hazards (${dyn.length}):`);
    for (const h of dyn) {
      lines.push(
        `    #${h.id} ${h.displayName} (${h.actorId}) at (${formatMm(h.center.x)},${formatMm(h.center.z)}) r=${formatMm(h.radius)}m active=T${h.activeTick}..T${h.expireTick}`
      );
    }
  }
  return lines.join('\n');
}

export function formatWaves(obs: Observation): string {
  const waves = obs.waves ?? [];
  const lines: string[] = [`WAVES (${waves.length}):`];
  if (waves.length === 0) {
    lines.push('  (none)');
    return lines.join('\n');
  }
  for (const w of waves) {
    const parts: string[] = [`${w.id} "${w.label}" status=${w.status.toUpperCase()}`];
    if (w.trigger) parts.push(`trigger=${formatTriggerSummary(w.trigger)}`);
    if (w.telegraphTicks !== undefined && w.telegraphTicks > 0) parts.push(`warn=${w.telegraphTicks}t`);
    if (w.status === 'telegraphing') {
      parts.push(`spawnAt=T${w.spawnTick}`);
    } else if (w.status === 'spawned') {
      parts.push(`spawnedAt=T${w.spawnTick}`);
    } else if (w.expectedSpawnTick !== null && w.expectedSpawnTick !== undefined) {
      parts.push(`expectedSpawn=T${w.expectedSpawnTick}`);
    }
    parts.push(
      `spawns=[${w.spawnPoints.map((s) => `${s.id}:${s.unit}@(${formatMm(s.x)},${formatMm(s.z)})`).join(', ')}]`
    );
    lines.push(`  ${parts.join(' ')}`);
  }
  return lines.join('\n');
}

export function formatIntent(obs: Observation, tuning: Readonly<TuningConfig>): string {
  const lines: string[] = ['ENEMY INTENT:'];
  const enemies = obs.units.filter((u) => u.team === 'enemy' && u.alive);
  if (enemies.length === 0) {
    lines.push('  (no living enemies)');
    return lines.join('\n');
  }
  for (const e of enemies) {
    const uCfg = tuning.units[e.unit];
    const prof = e.aiProfile ?? uCfg?.aiProfile;
    const profExtra = prof
      ? `${prof.targetZoneId ? `,zone=${prof.targetZoneId}` : ''}${prof.targetUnitId ? `,vip=${prof.targetUnitId}` : ''}`
      : '';
    const aiStr = prof ? ` ai=${prof.behavior}/${prof.aggroMode ?? 'threat'}${profExtra}` : '';
    const tgtStr = e.forcedTargetId ? `${e.forcedTargetId} (TAUNTED)` : (e.targetId ?? 'none');
    const fg = e.actions.foreground;
    const castStr = fg
      ? `ACTIVE=${fg.displayName}(${fg.phase.toUpperCase()} ${fg.elapsedTicks}/${fg.totalTicks})`
      : 'idle';
    const readySkills = (['Q', 'E'] as const)
      .filter((s) => e.skills[s].ready)
      .map((s) => `${s}:${e.skills[s].displayName}`)
      .join(', ');
    lines.push(`  ${e.id} (${e.displayName}${aiStr}) -> ${tgtStr} | ${castStr} | ready=[${readySkills || 'none'}]`);
  }
  return lines.join('\n');
}

function formatSkillStatsSummary(sk: SkillConfig): string {
  const stats: string[] = [];
  if (sk.initialReadyTick > 0) stats.push(`init=${sk.initialReadyTick}t`);
  if ((sk.damage ?? 0) > 0) stats.push(`dmg=${sk.damage}`);
  if (sk.rearDamage !== undefined) stats.push(`rear=${sk.rearDamage}`);
  if ((sk.break ?? 0) > 0) stats.push(`brk=${sk.break}`);
  if ((sk.heal ?? 0) > 0) stats.push(`heal=${sk.heal}`);
  if ((sk.shieldAmount ?? 0) > 0) stats.push(`shd=${sk.shieldAmount}`);
  if ((sk.radius ?? 0) > 0) stats.push(`rad=${formatMm(sk.radius!)}m`);
  if ((sk.pullMm ?? 0) > 0) stats.push(`pull=${formatMm(sk.pullMm!)}m`);
  if ((sk.lineWidthMm ?? 0) > 0) stats.push(`width=${formatMm(sk.lineWidthMm!)}m`);
  if ((sk.durationTicks ?? 0) > 0) stats.push(`dur=${sk.durationTicks}t`);
  if (sk.statusId) stats.push(`status=${sk.statusId}`);
  if (sk.kind === 'vulnerability') stats.push(`status=vulnerable(${sk.magnitudeBps ?? 15000}bps)`);
  if (sk.knockbackMm > 0) stats.push(`kb=${sk.knockbackMm}mm`);
  const obsDmg =
    sk.obstacleDamage ??
    ('obstacleDamage' in sk.delivery ? sk.delivery.obstacleDamage : 0) ??
    0;
  if (obsDmg > 0) stats.push(`obsDmg=${obsDmg}`);
  if (sk.pierceCover) stats.push('pierceCover=true');
  if (sk.pierceUnits !== undefined) stats.push(`pierceUnits=${sk.pierceUnits}`);
  return stats.length > 0 ? ' ' + stats.join(' ') : '';
}

function appendUnitLoadoutLines(
  lines: string[],
  id: string,
  unitKey: string,
  tuning: Readonly<TuningConfig>,
  tag = ''
): void {
  const uCfg = tuning.units[unitKey];
  if (!uCfg) return;
  lines.push(
    `  ${id} [${uCfg.team}/${uCfg.role}] ${uCfg.displayName} (${uCfg.frame})${tag} HP=${uCfg.maxHp} EN=${uCfg.maxEnergy} BRK=${uCfg.maxBreak} SPD=${uCfg.speed} WT=${uCfg.weight} R=${uCfg.radius}mm`
  );
  lines.push(
    `    Auto: ${uCfg.auto.displayName} (${uCfg.auto.delivery.type}) range=${formatMm(uCfg.auto.range)}m dmg=${uCfg.auto.damage} brk=${uCfg.auto.break} iv=${uCfg.auto.intervalTicks}t`
  );
  for (const slot of ['Q', 'E'] as const) {
    const sid = uCfg.skills[slot];
    const sk = tuning.skills[sid];
    if (!sk) continue;
    lines.push(
      `    ${slot}: ${sk.displayName} [${sid}] kind=${sk.kind} tgt=${sk.target} del=${sk.delivery.type} range=${formatMm(sk.range)}m cost=${sk.energy} cd=${sk.cooldownTicks}t cast=${sk.castTicks}t ch=${sk.channelTicks}t${formatSkillStatsSummary(sk)}`
    );
  }
}

export function formatLoadout(
  obs: Observation,
  tuning: Readonly<TuningConfig>,
  unitId: string | null = null,
  scenario?: Readonly<ScenarioConfig>
): string {
  const units = unitId ? obs.units.filter((u) => u.id === unitId) : obs.units;
  const lines: string[] = ['LOADOUTS:'];
  const shownIds = new Set<string>();
  for (const u of units) {
    shownIds.add(u.id);
    appendUnitLoadoutLines(lines, u.id, u.unit, tuning);
  }
  if (scenario?.waves && scenario.waves.length > 0) {
    const unspawned: Array<{ waveId: string; id: string; unit: string }> = [];
    for (const w of scenario.waves) {
      for (const sp of w.spawns) {
        if (shownIds.has(sp.id)) continue;
        if (unitId && sp.id !== unitId) continue;
        shownIds.add(sp.id);
        unspawned.push({ waveId: w.id, id: sp.id, unit: sp.unit });
      }
    }
    if (unspawned.length > 0) {
      if (!unitId) lines.push('  WAVE REINFORCEMENTS (UNSPAWNED):');
      for (const entry of unspawned) {
        appendUnitLoadoutLines(lines, entry.id, entry.unit, tuning, ` [WAVE:${entry.waveId}]`);
      }
    }
  }
  return lines.join('\n');
}

export function formatForecasts(obs: Observation): string {
  const lines: string[] = [`DELIVERY FORECASTS (${obs.deliveries.length}):`];
  if (obs.deliveries.length === 0) {
    lines.push('  (none)');
    return lines.join('\n');
  }
  for (const d of obs.deliveries) {
    lines.push(
      `  T${d.impactTick} ${d.actorId}/${d.source}${d.skillId ? `:${d.skillId}` : ''} (${d.type}) impact=(${formatMm(d.impactPos.x)},${formatMm(d.impactPos.z)}) contact=${d.contact ?? 'none'} hits=[${d.affectedIds.join(',')}] obs=[${d.obstacleIds.join(',')}]`
    );
  }
  return lines.join('\n');
}

export function formatLevelInspection(
  tuning: Readonly<TuningConfig>,
  scenario: Readonly<ScenarioConfig>,
  obs: Observation,
  meta?: {
    id?: string;
    displayName?: string;
    version?: string;
    subtitle?: string;
    category?: string;
    tags?: ReadonlyArray<string>;
    author?: string;
    description?: string;
    designerNotes?: string;
    variantId?: string | null;
    variants?: Record<string, { displayName: string; description: string }>;
  }
): string {
  const lines: string[] = [];
  const title = meta?.displayName ?? scenario.displayName;
  lines.push(`=== LEVEL INSPECT: ${title} (${scenario.id}) ===`);
  lines.push(`Schema: v${tuning.schemaVersion} (${tuning.ruleset}) | Time Limit: ${scenario.timeLimitTicks}t (${formatTicksSec(scenario.timeLimitTicks)})`);
  if (meta) {
    if (meta.version || meta.category) {
      lines.push(`Package: ${meta.id ?? scenario.id} v${meta.version ?? '1.0.0'} [${meta.category ?? 'custom'}]${meta.variantId ? ` | Variant: ${meta.variantId}` : ''}`);
    }
    if (meta.subtitle) lines.push(`Subtitle: ${meta.subtitle}`);
    if (meta.description) lines.push(`Description: ${meta.description}`);
    if (meta.tags && meta.tags.length > 0) lines.push(`Tags: ${meta.tags.join(', ')}`);
    if (meta.designerNotes) lines.push(`Designer Notes: ${meta.designerNotes}`);
    if (meta.variants && Object.keys(meta.variants).length > 0) {
      lines.push('Variants:');
      for (const [vid, v] of Object.entries(meta.variants)) {
        lines.push(`  - ${vid}: ${v.displayName} — ${v.description}`);
      }
    }
  }
  lines.push('');
  lines.push(formatObjectives(obs, scenario.objective));
  lines.push('');
  lines.push(formatTerrain(obs));
  lines.push('');
  lines.push(formatLoadout(obs, tuning, null, scenario));
  lines.push('');
  lines.push(formatWaves(obs));
  lines.push('');
  lines.push(formatAnchors(obs));
  const fitRes = Math.max(500, Math.ceil(obs.arena.width / 200), Math.ceil(obs.arena.depth / 100));
  const mapRes = formatAsciiMap(obs, fitRes);
  if (mapRes.ok) {
    lines.push('');
    lines.push(mapRes.text);
  }
  return lines.join('\n');
}

export function formatTargets(obs: Observation): string {
  const lines: string[] = ['TARGETING EDGES:'];
  if (obs.targeting.length === 0) {
    lines.push('  (none)');
  } else {
    for (const e of obs.targeting) {
      const sk = e.skillId ? ` [${e.skillId}]` : '';
      lines.push(
        `  ${e.fromId} --(${e.kind}${sk})--> ${e.toId} | inRange=${e.inRange} traj=${e.trajectory}`
      );
    }
  }
  return lines.join('\n');
}

export function formatAnchors(obs: Observation): string {
  const lines: string[] = ['ANCHORS:'];
  for (const [k, v] of Object.entries(obs.anchors)) {
    lines.push(`  @${k}: (${formatMm(v.x)}, ${formatMm(v.z)})`);
  }
  return lines.join('\n');
}

export function formatRecentEvents(obs: Observation, limit?: number | null): string {
  const evs = limit ? obs.events.slice(-limit) : obs.events;
  const lines: string[] = [`EVENTS (${evs.length}):`];
  for (const e of evs) {
    const parts: string[] = [`#${e.id} t=${e.tick} ${e.type}`];
    if (e.actorId) parts.push(`actor=${e.actorId}`);
    if (e.targetId) parts.push(`target=${e.targetId}`);
    if (e.obstacleId) parts.push(`obs=${e.obstacleId}`);
    if (e.skillId) parts.push(`skill=${e.skillId}`);
    if (e.projectileId !== null) parts.push(`proj=#${e.projectileId}`);
    if (e.zoneId !== null) parts.push(`zone=#${e.zoneId}`);
    if (e.pulseIndex !== null) parts.push(`pulse=${e.pulseIndex}`);
    if (e.contact) parts.push(`contact=${e.contact}${e.contactId ? `(${e.contactId})` : ''}`);
    if (e.coveredBy.length > 0) parts.push(`covered=[${e.coveredBy.join(',')}]`);
    if (e.arcOverWalls.length > 0) parts.push(`over=[${e.arcOverWalls.join(',')}]`);
    if (e.damage !== null) parts.push(`dmg=${e.damage}`);
    if (e.breakDamage !== null && e.breakDamage > 0) parts.push(`brk=${e.breakDamage}`);
    if (e.healing !== null) parts.push(`heal=${e.healing}`);
    if (e.amount !== null) parts.push(`amt=${e.amount}`);
    if (e.positionClass) parts.push(`pos=${e.positionClass}`);
    if (e.reason) parts.push(`reason=${e.reason}`);
    lines.push('  ' + parts.join(' '));
  }
  return lines.join('\n');
}

function formatNormalizedCommand(cmd: CombatCommand): string {
  switch (cmd.kind) {
    case 'move':
      return `move (${formatMmExact(cmd.pos.x)},${formatMmExact(cmd.pos.z)})`;
    case 'focus':
      return `focus ${cmd.targetId}`;
    case 'flank':
      return `flank ${cmd.targetId}`;
    case 'kite':
      return `kite ${cmd.targetId} ${formatMmExact(cmd.gap)}m`;
    case 'hold':
      return 'hold';
    case 'stop':
      return 'stop';
    case 'cast':
      return cmd.target.kind === 'self'
        ? `cast ${cmd.slot} self`
        : cmd.target.kind === 'unit'
          ? `cast ${cmd.slot} ${cmd.target.id}`
          : `cast ${cmd.slot} (${formatMmExact(cmd.target.pos.x)},${formatMmExact(cmd.target.pos.z)})`;
    case 'cancel':
      return `cancel ${cmd.lane}`;
    case 'queue':
      return `queue ${formatNormalizedCommand(cmd.command)}`;
    case 'set_team_auto':
      return `team_auto ${cmd.enabled ? 'on' : 'off'}`;
    case 'set_tactic':
      return `tactic ${cmd.tacticId}`;
  }
}

export function formatFull(obs: Observation): string {
  const sections: string[] = [];
  sections.push(formatCompact(obs));

  // Detailed units
  const unitLines: string[] = ['', 'UNIT DETAILS:'];
  for (const u of obs.units) {
    unitLines.push(
      `  ${u.id} (${u.displayName} / ${u.frame}) alive=${u.alive} pos=(${formatMmExact(u.body.x)},${formatMmExact(u.body.z)}) heading=(${u.heading.x},${u.heading.z}) intent=${JSON.stringify(u.movement)}`
    );
    if (u.currentPath.length > 0) {
      unitLines.push(
        `    path: ${u.currentPath.map((p) => `(${formatMmExact(p.x)},${formatMmExact(p.z)})`).join(' -> ')}`
      );
    }
    if (u.queue.length > 0) {
      unitLines.push(`    queue(${u.queue.length}): ${u.queue.map(formatNormalizedCommand).join(' ; ')}`);
    }
    for (const slot of ['Q', 'E'] as const) {
      const sk = u.skills[slot];
      unitLines.push(
        `    ${slot}: ${sk.displayName} (${sk.skillId}) cost=${sk.energyCost} ready=${sk.ready} cdRem=${sk.cooldownRemainingTicks} active=${sk.active}`
      );
    }
    if (u.actions.foreground) {
      unitLines.push(`    foreground: ${formatForegroundAction(obs, u.actions.foreground)}`);
    }
    if (u.actions.aura) {
      const aff = u.actions.aura.footprint.kind === 'aura' ? u.actions.aura.footprint.affectedIds.join(',') : '';
      unitLines.push(`    aura: ${u.actions.aura.displayName} elapsed=${u.actions.aura.elapsedTicks} affected=[${aff}]`);
    }
    if (u.statuses.length > 0) {
      unitLines.push(
        `    statuses: ${u.statuses.map((s) => `${s.id}(until=${s.untilTick},bps=${s.magnitudeBps})`).join(', ')}`
      );
    }
    if (u.team === 'ally' && Object.keys(u.positionClasses).length > 0) {
      const pcs = Object.entries(u.positionClasses)
        .map(([k, v]) => `${k}=${v}`)
        .join(', ');
      unitLines.push(`    facingVsEnemies: ${pcs}`);
    }
    if (u.threatenedBy.length > 0) {
      unitLines.push(`    threatenedBy: ${u.threatenedBy.join(', ')}`);
    }
    if (u.team === 'enemy') {
      const th = Object.entries(u.threat)
        .map(([k, v]) => `${k}:${v}`)
        .join(', ');
      unitLines.push(`    threat: { ${th} }`);
    }
  }
  sections.push(unitLines.join('\n'));

  // Live projectiles & active zones (§9.3)
  const projLines: string[] = ['', `PROJECTILES (${obs.projectiles.length}):`];
  if (obs.projectiles.length === 0) {
    projLines.push('  (none)');
  } else {
    for (const p of obs.projectiles) {
      const fc = obs.deliveries.find((d) => d.projectileId === p.id);
      const fcStr = fc
        ? `impact=T${fc.impactTick} contact=${fc.contact ?? 'none'}${fc.contactId ? `(${fc.contactId})` : ''} hits=[${fc.affectedIds.join(',')}]`
        : 'no-forecast';
      projLines.push(
        `  #${p.id} ${p.type} src=${p.actorId}/${p.source}${p.skillId ? `:${p.skillId}` : ''} pos=(${p.pos.x},${p.pos.y},${p.pos.z})mm rem=${p.remainingTicks}t ${fcStr}`
      );
    }
  }
  sections.push(projLines.join('\n'));

  const zoneLines: string[] = ['', `ACTIVE ZONES (${obs.activeZones.length}):`];
  if (obs.activeZones.length === 0) {
    zoneLines.push('  (none)');
  } else {
    for (const z of obs.activeZones) {
      const orig =
        z.footprint.kind === 'cone'
          ? z.footprint.origin
          : z.footprint.kind === 'capsule'
            ? z.footprint.from
            : z.footprint.center;
      zoneLines.push(
        `  #${z.id} ${z.footprint.kind} src=${z.actorId}/${z.source}${z.skillId ? `:${z.skillId}` : ''} origin=(${orig.x},0,${orig.z})mm window=[T${z.activeTick},T${z.endTick}) rem=${z.remainingTicks}t hitIds=[${z.hitIds.join(',')}]`
      );
    }
  }
  sections.push(zoneLines.join('\n'));

  // Targeting
  sections.push('');
  sections.push(formatTargets(obs));

  // Obstacles
  const obsLines: string[] = ['', 'OBSTACLES:'];
  for (const o of obs.obstacles) {
    obsLines.push(
      `  ${o.id} (${o.kind}) [${formatMmExact(o.minX)}..${formatMmExact(o.maxX)}, ${formatMmExact(o.minZ)}..${formatMmExact(o.maxZ)}] h=${formatMmExact(o.height)}m hp=${o.maxHp > 0 ? `${o.hp}/${o.maxHp}` : 'indestructible'} destroyed=${o.destroyed}`
    );
  }
  sections.push(obsLines.join('\n'));

  // Complete recent event window (§22.2, F-39)
  sections.push('');
  sections.push(formatRecentEvents(obs, null));

  // Complete metrics (§22.2, F-39)
  const mLines: string[] = [
    '',
    `METRICS: commands=${obs.metrics.acceptedCommands} moveCmds=${obs.metrics.manualMovementCommands} skillCmds=${obs.metrics.manualSkillCommands} obsDestroyed=${obs.metrics.obstaclesDestroyed}`,
  ];
  for (const [uid, m] of Object.entries(obs.metrics.units)) {
    mLines.push(
      `  ${uid}: dmg=${m.damageDealt} (auto=${m.autoDamage},skill=${m.skillDamage}) taken=${m.damageTaken} heal=${m.healingDone} (auto=${m.autoHealing},skill=${m.skillHealing}) brk=${m.breakDealt} breaks=${m.breaksCaused} int=${m.interrupts} skillStarts=${m.skillStarts} autoAttacks=${m.autoAttacks} rear=${m.rearHits} flank=${m.flankHits} dist=${formatMmExact(m.distanceMoved)}m tauntTicks=${m.tauntActiveTicks} forcedEnemyTicks=${m.forcedAggroEnemyTicks} enSpent=${m.energySpent} deaths=${m.deaths}`
    );
  }
  sections.push(mLines.join('\n'));

  // ASCII map with automatic resolution fallback for large arenas (F-39)
  const fitRes = Math.max(500, Math.ceil(obs.arena.width / 200), Math.ceil(obs.arena.depth / 100));
  const mapRes = formatAsciiMap(obs, fitRes);
  if (mapRes.ok) {
    sections.push('');
    sections.push(mapRes.text);
  }

  return sections.join('\n');
}
