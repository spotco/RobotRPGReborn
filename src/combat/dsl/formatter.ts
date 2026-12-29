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
  Observation,
  ScenarioConfig,
  TuningConfig,
  UnitObservation,
  Vec2,
} from '../core/types';

function pad(s: string, w: number): string {
  return s.length >= w ? s : s + ' '.repeat(w - s.length);
}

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

  lines.push(
    `${pad('ALLY', 11)}${pad('HP', 10)}${pad('EN', 6)}${pad('BR', 9)}${pad('POSITION', 14)}${pad('TARGET', 11)}ACTION`
  );
  for (const u of allies) {
    const sh = (u.shieldHp ?? 0) > 0 ? `+${u.shieldHp}` : '';
    const hp = `${u.resources.hp}/${u.resources.maxHp}${sh}`;
    const en = String(u.resources.energy);
    const br = `${u.resources.break}/${u.resources.maxBreak}`;
    const elev = (u.elevationMm ?? 0) > 0 ? `@${formatMm(u.elevationMm!)}m` : '';
    const pos = `${formatMm(u.body.x)},${formatMm(u.body.z)}${elev}`;
    const tgt = u.targetId ? unitShortName(obs, u.targetId) : '-';
    lines.push(
      `${pad(u.displayName, 11)}${pad(hp, 10)}${pad(en, 6)}${pad(br, 9)}${pad(pos, 14)}${pad(tgt, 11)}${formatActionSummary(obs, u)}`
    );
  }

  lines.push('');
  lines.push(
    `${pad('ENEMY', 11)}${pad('HP', 11)}${pad('EN', 5)}${pad('BR', 9)}${pad('POSITION', 14)}${pad('TARGET', 11)}ACTION`
  );
  for (const u of enemies) {
    const sh = (u.shieldHp ?? 0) > 0 ? `+${u.shieldHp}` : '';
    const hp = `${u.resources.hp}/${u.resources.maxHp}${sh}`;
    const en = String(u.resources.energy);
    const br = `${u.resources.break}/${u.resources.maxBreak}`;
    const elev = (u.elevationMm ?? 0) > 0 ? `@${formatMm(u.elevationMm!)}m` : '';
    const pos = `${formatMm(u.body.x)},${formatMm(u.body.z)}${elev}`;
    const tgt = u.forcedTargetId
      ? `${unitShortName(obs, u.forcedTargetId)}*`
      : u.targetId
        ? unitShortName(obs, u.targetId)
        : '-';
    lines.push(
      `${pad(u.displayName, 11)}${pad(hp, 11)}${pad(en, 5)}${pad(br, 9)}${pad(pos, 14)}${pad(tgt, 11)}${formatActionSummary(obs, u)}`
    );
  }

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
  for (const u of obs.units.filter((x) => x.team === 'enemy')) {
    if (u.role === 'sentinel') unitSymbols.set(u.id, 'S');
    else if (u.role === 'mortar') unitSymbols.set(u.id, 'M');
    else if (u.role === 'hound') unitSymbols.set(u.id, 'H');
    else unitSymbols.set(u.id, (u.displayName[0] ?? 'E').toUpperCase());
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

export function formatObjectives(obs: Observation): string {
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
      const extra =
        z.kind === 'hazard'
          ? ` phase=${z.phase} dmg=${z.damagePerPulse} brk=${z.breakPerPulse} teams=${z.affectsTeams}`
          : z.kind === 'capture'
            ? ` owner=${z.owner} cap=${z.captureProgressTicks}t breach=${z.breachProgressTicks}t`
            : ` moveCostBps=${z.moveCostBps}`;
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
    const timing =
      w.status === 'telegraphing'
        ? ` spawnAt=T${w.spawnTick}`
        : w.status === 'spawned'
          ? ` spawnedAt=T${w.spawnTick}`
          : '';
    lines.push(
      `  ${w.id} "${w.label}" status=${w.status.toUpperCase()}${timing} spawns=[${w.spawnPoints.map((s) => `${s.id}:${s.unit}@(${formatMm(s.x)},${formatMm(s.z)})`).join(', ')}]`
    );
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
    const aiStr = uCfg?.aiProfile ? ` ai=${uCfg.aiProfile.behavior}/${uCfg.aiProfile.aggroMode ?? 'threat'}` : '';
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

export function formatLoadout(
  obs: Observation,
  tuning: Readonly<TuningConfig>,
  unitId: string | null = null
): string {
  const units = unitId ? obs.units.filter((u) => u.id === unitId) : obs.units;
  const lines: string[] = ['LOADOUTS:'];
  for (const u of units) {
    const uCfg = tuning.units[u.unit];
    lines.push(
      `  ${u.id} [${u.team}/${u.role}] ${u.displayName} (${u.frame}) HP=${u.resources.maxHp} EN=${u.resources.maxEnergy} BRK=${u.resources.maxBreak} SPD=${uCfg.speed} WT=${uCfg.weight} R=${uCfg.radius}mm`
    );
    lines.push(
      `    Auto: ${uCfg.auto.displayName} (${uCfg.auto.delivery.type}) range=${formatMm(uCfg.auto.range)}m dmg=${uCfg.auto.damage} brk=${uCfg.auto.break} iv=${uCfg.auto.intervalTicks}t`
    );
    for (const slot of ['Q', 'E'] as const) {
      const sid = uCfg.skills[slot];
      const sk = tuning.skills[sid];
      lines.push(
        `    ${slot}: ${sk.displayName} [${sid}] kind=${sk.kind} tgt=${sk.target} del=${sk.delivery.type} range=${formatMm(sk.range)}m cost=${sk.energy} cd=${sk.cooldownTicks}t cast=${sk.castTicks}t ch=${sk.channelTicks}t`
      );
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
  lines.push(formatObjectives(obs));
  lines.push('');
  lines.push(formatTerrain(obs));
  lines.push('');
  lines.push(formatLoadout(obs, tuning));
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
