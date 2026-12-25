import {
  isIn120DegCone,
  isIn90DegCone,
  isInCircleEffect,
  pointCloserThanSegment,
  pointInObstacleXZ,
} from '../core/geometry';
import { formatMm, formatMmExact, formatTicksSec } from '../core/math';
import {
  ActionState,
  CombatCommand,
  Footprint,
  Observation,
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
  lines.push('');

  const allies = obs.units.filter((u) => u.team === 'ally');
  const enemies = obs.units.filter((u) => u.team === 'enemy');

  lines.push(
    `${pad('ALLY', 11)}${pad('HP', 10)}${pad('EN', 6)}${pad('BR', 9)}${pad('POSITION', 14)}${pad('TARGET', 11)}ACTION`
  );
  for (const u of allies) {
    const hp = `${u.resources.hp}/${u.resources.maxHp}`;
    const en = String(u.resources.energy);
    const br = `${u.resources.break}/${u.resources.maxBreak}`;
    const pos = `${formatMm(u.body.x)},${formatMm(u.body.z)}`;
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
    const hp = `${u.resources.hp}/${u.resources.maxHp}`;
    const en = String(u.resources.energy);
    const br = `${u.resources.break}/${u.resources.maxBreak}`;
    const pos = `${formatMm(u.body.x)},${formatMm(u.body.z)}`;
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
  allies.forEach((u, idx) => unitSymbols.set(u.id, String(idx + 1)));
  for (const u of obs.units.filter((x) => x.team === 'enemy')) {
    if (u.role === 'sentinel') unitSymbols.set(u.id, 'S');
    else if (u.role === 'mortar') unitSymbols.set(u.id, 'M');
    else if (u.role === 'hound') unitSymbols.set(u.id, 'H');
    else unitSymbols.set(u.id, 'E');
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
        }
      }
      rowStr += sym;
    }
    lines.push(rowStr);
  }

  lines.push('COORDINATES:');
  for (const u of obs.units) {
    const sym = unitSymbols.get(u.id) ?? '?';
    const stateStr = u.alive
      ? `(${formatMmExact(u.body.x)}, ${formatMmExact(u.body.z)}) r=${formatMmExact(u.body.radius)}m`
      : 'DEAD';
    lines.push(`  [${sym}] ${u.id} (${u.displayName}): ${stateStr}`);
  }

  return { ok: true, text: lines.join('\n') };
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
      const orig = z.footprint.kind === 'cone' ? z.footprint.origin : z.footprint.center;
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
