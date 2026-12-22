import {
  SKILL_META,
  buildEnemyDecisionPreview,
  checkLaunchGeometryFromCell,
  getSkillDamageBreak,
  getSkillRadius,
  isAutoAttackLegalFromCell,
} from './combatAI';
import { isBroken } from './combatEffects';
import {
  cellKey,
  chebyshevDistance,
  classifyArc,
  computeAreaFootprint,
  distanceSquared,
  hasLOS,
  isMeleeLegal,
  isTargetCovered,
  manhattanDistance,
} from './combatGeometry';
import { castModeToFlankSide, isCellInZone, isRearCastMode, isRearPosition } from './combatOrders';
import { buildOccupancySet, findPathBFS } from './combatPathfinding';
import {
  AllyId,
  Cell,
  CombatEvent,
  Observation,
  Order,
  Relation,
  RuntimeUnit,
  Scenario,
  SkillId,
  SkillObservation,
  Snapshot,
  Telegraph,
  Tuning,
  UnitObservation,
} from './types';

function shortAllyName(id: string): string {
  return id.startsWith('ally_') ? id.slice(5) : id;
}

export function buildTelegraphs(
  snapshot: Snapshot,
  scenario: Scenario,
  tuning: Tuning
): Telegraph[] {
  const out: Telegraph[] = [];
  for (const u of snapshot.units) {
    if (!u.alive || !u.cast) continue;
    const c = u.cast;
    const meta = SKILL_META[c.skillId];
    const db = getSkillDamageBreak(c.skillId, tuning);
    let footprint: Cell[] = [];
    if (meta.tracking === 'unit' && c.targetId) {
      const tgt = snapshot.units.find((x) => x.id === c.targetId && x.alive);
      if (tgt) footprint = [{ x: tgt.x, z: tgt.z }];
    } else if ((meta.tracking === 'ground' || meta.tracking === 'self') && c.center) {
      const r = getSkillRadius(c.skillId, tuning);
      footprint = meta.isVault
        ? [{ x: c.center.x, z: c.center.z }]
        : computeAreaFootprint(c.center, r, scenario.arena, snapshot.obstacles);
    }
    out.push({
      actorId: u.id,
      skillId: c.skillId,
      startAt: c.startAt,
      resolveAt: c.resolveAt,
      remainingTicks: Math.max(0, c.resolveAt - snapshot.tick),
      targetId: c.targetId,
      origin: { x: c.origin.x, z: c.origin.z },
      center: c.center ? { x: c.center.x, z: c.center.z } : null,
      tracking: meta.tracking,
      footprint,
      hpDamage: db.hpDamage,
      breakDamage: db.breakDamage,
      interruptible: true,
    });
  }
  return out;
}

function computeNextPath(
  unit: RuntimeUnit,
  snapshot: Snapshot,
  scenario: Scenario,
  tuning: Tuning
): { path: Cell[] | null; goal: Cell | null } {
  if (!unit.alive) return { path: null, goal: null };
  if (unit.team === 'enemy') {
    const prev = buildEnemyDecisionPreview(
      unit,
      snapshot.units,
      scenario.arena,
      snapshot.obstacles,
      tuning,
      snapshot.tick
    );
    if (prev.action === 'approach' && prev.path && prev.path.length >= 2) {
      return { path: prev.path, goal: prev.path[prev.path.length - 1] };
    }
    return { path: null, goal: null };
  }
  if (unit.queue.length === 0) return { path: null, goal: null };
  const head = unit.queue[0];
  const occ = buildOccupancySet(snapshot.units, unit.id);

  if (head.kind === 'move') {
    const p = findPathBFS(
      unit,
      (c) => c.x === head.destination.x && c.z === head.destination.z,
      scenario.arena,
      snapshot.obstacles,
      occ
    );
    return { path: p, goal: head.destination };
  }
  if (head.kind === 'zone') {
    const z = scenario.zones.find((zn) => zn.id === head.zoneId);
    if (!z) return { path: null, goal: null };
    const p = findPathBFS(unit, (c) => isCellInZone(c, z), scenario.arena, snapshot.obstacles, occ);
    return { path: p, goal: p && p.length > 0 ? p[p.length - 1] : null };
  }
  if (head.kind === 'engage') {
    const tgt = snapshot.units.find((u) => u.id === head.targetId && u.alive);
    if (!tgt) return { path: null, goal: null };
    if (isAutoAttackLegalFromCell(unit, unit.auto, tgt, snapshot.obstacles)) {
      return { path: null, goal: { x: unit.x, z: unit.z } };
    }
    const p = findPathBFS(
      unit,
      (c) => isAutoAttackLegalFromCell(c, unit.auto, tgt, snapshot.obstacles),
      scenario.arena,
      snapshot.obstacles,
      occ
    );
    return { path: p, goal: p && p.length > 0 ? p[p.length - 1] : null };
  }
  if (head.kind === 'flank') {
    const tgt = snapshot.units.find((u) => u.id === head.targetId && u.alive);
    if (!tgt) return { path: null, goal: null };
    const p = findPathBFS(
      unit,
      (c) => isRearPosition(c, tgt, head.side, snapshot.obstacles),
      scenario.arena,
      snapshot.obstacles,
      occ
    );
    return { path: p, goal: p && p.length > 0 ? p[p.length - 1] : null };
  }
  if (head.kind === 'cast') {
    const tgt = head.targetId ? snapshot.units.find((u) => u.id === head.targetId && u.alive) ?? null : null;
    if (isRearCastMode(head.mode) && tgt) {
      const side = castModeToFlankSide(head.mode);
      if (isRearPosition(unit, tgt, side, snapshot.obstacles)) {
        return { path: null, goal: { x: unit.x, z: unit.z } };
      }
      const p = findPathBFS(
        unit,
        (c) => isRearPosition(c, tgt, side, snapshot.obstacles),
        scenario.arena,
        snapshot.obstacles,
        occ
      );
      return { path: p, goal: p && p.length > 0 ? p[p.length - 1] : null };
    }
    if (head.mode === 'seek') {
      const geoOk =
        checkLaunchGeometryFromCell(
          unit,
          unit.id,
          head.skillId,
          tgt,
          head.center,
          snapshot.units,
          scenario.arena,
          snapshot.obstacles,
          tuning
        ) === null;
      if (geoOk) return { path: null, goal: { x: unit.x, z: unit.z } };
      const p = findPathBFS(
        unit,
        (c) =>
          checkLaunchGeometryFromCell(
            c,
            unit.id,
            head.skillId,
            tgt,
            head.center,
            snapshot.units,
            scenario.arena,
            snapshot.obstacles,
            tuning
          ) === null,
        scenario.arena,
        snapshot.obstacles,
        occ
      );
      return { path: p, goal: p && p.length > 0 ? p[p.length - 1] : null };
    }
  }
  return { path: null, goal: null };
}

export function buildObservation(
  snapshot: Snapshot,
  scenario: Scenario,
  tuning: Tuning,
  events: CombatEvent[],
  warnings: string[]
): Observation {
  const tick = snapshot.tick;
  const pulse = tuning.global.resourcePulseTicks;
  const nextResourcePulseAt = (Math.floor(tick / pulse) + 1) * pulse;
  const timeRemainingTicks = Math.max(0, scenario.objective.timeLimitTicks - tick);

  const unitObs: UnitObservation[] = snapshot.units.map((u) => {
    const broken = isBroken(u, tick);
    const brokenRemaining = broken ? Math.max(0, u.brokenUntil - tick) : 0;
    const actionRemaining = Math.max(0, u.actionReadyAt - tick);
    const moveRemaining = Math.max(0, u.moveReadyAt - tick);
    const autoRemaining = Math.max(0, u.autoReadyAt - tick);
    const nextBreakDecayAt =
      u.alive && !broken && u.breakValue > 0 && u.lastBreakAt !== null
        ? Math.max(tick + 1, u.lastBreakAt + tuning.global.breakQuietTicks)
        : null;

    const skillStates: SkillObservation[] = u.skills.map((sid) => {
      const sk = tuning.skills[sid];
      const cdAt = u.cooldowns[sid] ?? 0;
      const cdRem = Math.max(0, cdAt - tick);
      const energyReady = u.energy >= sk.cost;
      const cooldownReady = cdRem === 0;
      const actionReady = u.alive && !broken && u.cast === null && tick >= u.actionReadyAt;
      return {
        skillId: sid,
        energyCost: sk.cost,
        cooldownRemaining: cdRem,
        energyReady,
        cooldownReady,
        actionReady,
        earliestCooldownTick: cdAt,
        energyDeficit: Math.max(0, sk.cost - u.energy),
        readyExceptTarget: energyReady && cooldownReady && actionReady,
      };
    });

    const occupiedZones = u.alive
      ? scenario.zones.filter((z) => isCellInZone(u, z)).map((z) => z.id)
      : [];

    const pathInfo = computeNextPath(u, snapshot, scenario, tuning);
    const rawEnemyDec =
      u.alive && u.team === 'enemy'
        ? buildEnemyDecisionPreview(u, snapshot.units, scenario.arena, snapshot.obstacles, tuning, tick)
        : null;
    const nextEnemyDecision = rawEnemyDec
      ? {
          targetId: rawEnemyDec.targetId,
          action: rawEnemyDec.action,
          skillId: rawEnemyDec.skillId,
          destination: rawEnemyDec.destination,
          scores: rawEnemyDec.scores,
        }
      : null;

    return {
      id: u.id,
      broken,
      brokenRemaining,
      actionRemaining,
      moveRemaining,
      autoRemaining,
      nextBreakDecayAt,
      skillStates,
      occupiedZones,
      nextPath: pathInfo.path,
      nextGoal: pathInfo.goal,
      nextEnemyDecision,
    };
  });

  const relations: Relation[] = [];
  const living = snapshot.units.filter((u) => u.alive);
  for (const from of living) {
    for (const to of living) {
      if (from.id === to.id) continue;
      const dx = to.x - from.x;
      const dz = to.z - from.z;
      const d2 = distanceSquared(from, to);
      const man = manhattanDistance(from, to);
      const los = hasLOS(from, to, snapshot.obstacles);
      const adjLegal = isMeleeLegal(from, to, 1, snapshot.obstacles) && chebyshevDistance(from, to) === 1;
      const covered = isTargetCovered(from, to, snapshot.obstacles);
      const arcInfo = classifyArc(to.facing, to, from);
      const autoLegal =
        from.team !== to.team && isAutoAttackLegalFromCell(from, from.auto, to, snapshot.obstacles);

      const legalSkillIds: SkillId[] = [];
      for (const sid of from.skills) {
        const meta = SKILL_META[sid];
        if (meta.targetType === 'ground' || meta.targetType === 'self') continue;
        if (meta.targetType === 'enemy' && from.team === to.team) continue;
        if (meta.targetType === 'ally' && from.team !== to.team) continue;
        if (meta.targetType === 'other_ally' && (from.team !== to.team || from.id === to.id)) continue;
        const sk = tuning.skills[sid];
        const cdAt = from.cooldowns[sid] ?? 0;
        if (isBroken(from, tick) || from.cast !== null || tick < from.actionReadyAt || tick < cdAt || from.energy < sk.cost) {
          continue;
        }
        const geoErr = checkLaunchGeometryFromCell(
          from,
          from.id,
          sid,
          to,
          null,
          snapshot.units,
          scenario.arena,
          snapshot.obstacles,
          tuning
        );
        if (geoErr === null) legalSkillIds.push(sid);
      }

      relations.push({
        from: from.id,
        to: to.id,
        dx,
        dz,
        distanceSquared: d2,
        manhattan: man,
        los,
        meleeAdjacent: adjLegal,
        targetCovered: covered,
        attackerArc: arcInfo.arc,
        rearSide: arcInfo.rearSide,
        autoLegal,
        legalSkillIds,
      });
    }
  }

  return {
    snapshot: structuredClone(snapshot),
    scenario: structuredClone(scenario),
    tuning: structuredClone(tuning),
    timeRemainingTicks,
    nextResourcePulseAt,
    units: unitObs,
    relations,
    telegraphs: buildTelegraphs(snapshot, scenario, tuning),
    events: structuredClone(events),
    warnings: [...warnings],
  };
}

function fmtOrder(o: Order): string {
  switch (o.kind) {
    case 'move':
      return `move(${o.destination.x},${o.destination.z})`;
    case 'zone':
      return `zone(${o.zoneId})`;
    case 'engage':
      return `engage(${o.targetId})`;
    case 'flank':
      return `flank(${o.targetId},${o.side})`;
    case 'cast': {
      const tgt = o.center ? `(${o.center.x},${o.center.z})` : o.targetId ?? 'self';
      return `cast(${o.skillId},${tgt},${o.mode})`;
    }
    case 'wait':
      return `wait(${o.remainingTicks}t)`;
    case 'face':
      return `face(${o.facing})`;
  }
}

export function formatCompact(obs: Observation): string {
  const s = obs.snapshot;
  const lines: string[] = [];
  const tSec = (s.tick / 10).toFixed(1);
  const limSec = (obs.scenario.objective.timeLimitTicks / 10).toFixed(1);
  const livingAllies = s.units.filter((u) => u.team === 'ally' && u.alive).length;
  const livingEnemies = s.units.filter((u) => u.team === 'enemy' && u.alive).length;
  const outStr = s.outcome ? ` OUTCOME=${s.outcome.result}(${s.outcome.reason},${s.outcome.rank})` : '';

  const reqStr =
    obs.scenario.objective.requiredSurvivors.length > 0
      ? `  REQ=${obs.scenario.objective.requiredSurvivors.map(shortAllyName).join(',')}`
      : '';
  lines.push(`T=${s.tick}  TIME=${tSec}/${limSec}  ${s.phase.toUpperCase()}${outStr}`);
  lines.push(
    `OBJ ${obs.scenario.objective.type}  ENEMIES=${livingEnemies}  ALLIES=${livingAllies}  MIN=${obs.scenario.objective.minSurvivingAllies}${reqStr}`
  );
  lines.push(`PULSE=${obs.nextResourcePulseAt}`);
  lines.push('');

  lines.push('ALLY');
  const slots = ['Q', 'E', 'F'];
  for (const u of s.units.filter((x) => x.team === 'ally')) {
    const uo = obs.units.find((x) => x.id === u.id)!;
    const name = shortAllyName(u.id).padEnd(8);
    if (!u.alive) {
      const skText = uo.skillStates
        .map((st, idx) => `${slots[idx]}${st.energyCost}:${st.cooldownRemaining}`)
        .join(' ');
      lines.push(`${name} DEAD (${u.x},${u.z}) ${u.facing.padEnd(2)} HP0/${u.maxHp} EN${u.energy}/${u.maxEnergy} BR${u.breakValue}/${u.maxBreak} ${skText}`);
      continue;
    }
    const statusParts = u.statuses
      .filter((st) => st.until > s.tick)
      .map((st) => `${st.kind}:${st.until - s.tick}`);
    if (uo.broken) statusParts.unshift(`BROKEN:${uo.brokenRemaining}`);
    const statusStr = statusParts.length > 0 ? ` [${statusParts.join(',')}]` : '';
    const castStr = u.cast
      ? ` cast=${u.cast.skillId}@${u.cast.resolveAt}`
      : '';
    lines.push(
      `${name} (${u.x},${u.z}) ${u.facing.padEnd(2)} HP${u.hp}/${u.maxHp} EN${u.energy}/${u.maxEnergy} BR${u.breakValue}/${u.maxBreak}${statusStr}${castStr}`
    );
    const autoLabel = u.autoMode === 'focus' ? `focus:${u.focusId}` : u.autoMode;
    const skText = uo.skillStates
      .map((st, idx) => {
        const flag = st.energyReady ? '' : '!';
        return `${slots[idx]}${st.energyCost}${flag}:${st.cooldownRemaining}`;
      })
      .join(' ');
    const qText = u.queue.map(fmtOrder).join(', ');
    lines.push(`         move${uo.moveRemaining} act${uo.actionRemaining} auto${uo.autoRemaining} ${autoLabel}`);
    lines.push(`         ${skText} queue=[${qText}]`);
  }
  lines.push('');

  lines.push('ENEMY');
  const livingAllyIds = (['ally_kurumi', 'ally_manami', 'ally_ren', 'ally_simone'] as AllyId[]).filter(
    (aid) => s.units.some((x) => x.id === aid && x.alive)
  );
  for (const u of s.units.filter((x) => x.team === 'enemy')) {
    const uo = obs.units.find((x) => x.id === u.id)!;
    if (!u.alive) {
      const skText = uo.skillStates
        .map((st) => {
          const shortName = st.skillId.includes('_') ? st.skillId.split('_').slice(1).join('_') : st.skillId;
          return `${shortName}${st.energyCost}:${st.cooldownRemaining}`;
        })
        .join(' ');
      lines.push(`${u.id} ${u.archetype} DEAD (${u.x},${u.z}) ${u.facing} HP0/${u.maxHp} EN${u.energy}/${u.maxEnergy} BR${u.breakValue}/${u.maxBreak} ${skText}`);
      continue;
    }
    const armorStr = u.frontDamagePct < 100 ? ` armor${u.frontDamagePct}` : '';
    const statusParts = u.statuses
      .filter((st) => st.until > s.tick)
      .map((st) => `${st.kind}:${st.until - s.tick}${st.kind === 'taunt' ? `(${shortAllyName(st.sourceId)})` : ''}`);
    if (uo.broken) statusParts.unshift(`BROKEN:${uo.brokenRemaining}`);
    const statusStr = statusParts.length > 0 ? ` [${statusParts.join(',')}]` : '';
    lines.push(`${u.id} ${u.archetype} (${u.x},${u.z}) ${u.facing}`);
    lines.push(`  HP${u.hp}/${u.maxHp} EN${u.energy}/${u.maxEnergy} BR${u.breakValue}/${u.maxBreak}${armorStr}${statusStr}`);
    lines.push(`  move${uo.moveRemaining} act${uo.actionRemaining} auto${uo.autoRemaining}`);
    const thrEntries = livingAllyIds
      .map((a) => `${shortAllyName(a)}:${u.threat[a] ?? 0}`)
      .join(',');
    const aggro = u.aggroTargetId ? shortAllyName(u.aggroTargetId) : '-';
    const castStr = u.cast ? ` cast=${u.cast.skillId}@${u.cast.resolveAt}` : '';
    lines.push(`  aggro=${aggro} threat={${thrEntries}}${castStr}`);
    const skText = uo.skillStates
      .map((st) => {
        const shortName = st.skillId.includes('_') ? st.skillId.split('_').slice(1).join('_') : st.skillId;
        const flag = st.energyReady ? '' : '!';
        return `${shortName}${st.energyCost}${flag}:${st.cooldownRemaining}`;
      })
      .join(' ');
    lines.push(`  ${skText}`);
  }
  lines.push('');

  if (obs.telegraphs.length === 0) {
    lines.push('TELEGRAPHS none');
  } else {
    lines.push('TELEGRAPHS');
    for (const tg of obs.telegraphs) {
      const tgt = tg.center ? `(${tg.center.x},${tg.center.z})` : tg.targetId ?? 'self';
      const fpSet = new Set(tg.footprint.map((c) => cellKey(c.x, c.z)));
      const owner = s.units.find((x) => x.id === tg.actorId);
      const hitList = s.units
        .filter((x) => x.alive && owner && x.team !== owner.team && fpSet.has(cellKey(x.x, x.z)))
        .map((x) => shortAllyName(x.id));
      const hitStr = hitList.length > 0 ? ` hits=[${hitList.join(',')}]` : '';
      lines.push(
        `  ${tg.actorId} ${tg.skillId} -> ${tgt} resolve@${tg.resolveAt} (rem ${tg.remainingTicks}t) dmg=${tg.hpDamage} brk=${tg.breakDamage} cells=${tg.footprint.length}${hitStr}`
      );
    }
  }
  lines.push('');

  if (s.obstacles.length === 0) {
    lines.push('TERRAIN none');
  } else {
    lines.push('TERRAIN');
    for (const o of s.obstacles) {
      const hpStr = o.destroyed ? 'DESTROYED' : o.maxHp === null ? 'permanent' : `HP${o.hp}/${o.maxHp}`;
      lines.push(`  ${o.id} ${o.kind} x[${o.minX},${o.maxX}] z[${o.minZ},${o.maxZ}] ${hpStr}`);
    }
  }
  lines.push('');

  lines.push('RELATIONS');
  const allyIds = new Set(s.units.filter((u) => u.team === 'ally' && u.alive).map((u) => u.id));
  const enemyIds = new Set(s.units.filter((u) => u.team === 'enemy' && u.alive).map((u) => u.id));
  for (const rel of obs.relations) {
    if (!allyIds.has(rel.from) || !enemyIds.has(rel.to)) continue;
    const arc = rel.rearSide ? `rear_${rel.rearSide}` : rel.attackerArc;
    lines.push(
      `  ${shortAllyName(rel.from)}>${rel.to} d2=${rel.distanceSquared} LOS=${rel.los ? 1 : 0} cover=${rel.targetCovered ? 1 : 0} arc=${arc}`
    );
  }
  lines.push('');

  if (obs.events.length === 0) {
    lines.push('EVENTS none');
  } else {
    lines.push('EVENTS');
    for (const ev of obs.events) {
      const who = ev.actorId ?? '-';
      const tgt = ev.targetId ? `->${ev.targetId}` : '';
      const sk = ev.skillId ? ` ${ev.skillId}` : '';
      const amt = ev.amount !== null ? ` amt=${ev.amount}` : '';
      const coord =
        (ev.type === 'move' || ev.type === 'vault') && ev.from && ev.to
          ? ` (${ev.from.x},${ev.from.z})->(${ev.to.x},${ev.to.z})`
          : '';
      const det = ev.detail ? ` [${ev.detail}]` : '';
      lines.push(`  t${ev.tick}#${ev.sequence} ${ev.type} ${who}${tgt}${sk}${amt}${coord}${det}`);
    }
  }

  return lines.join('\n');
}

export function formatAsciiMap(snapshot: Snapshot, scenario: Scenario, tuning: Tuning): string {
  const { minX, maxX, minZ, maxZ } = scenario.arena;
  const telegraphs = buildTelegraphs(snapshot, scenario, tuning);
  const dangerCells = new Set<string>();
  for (const tg of telegraphs) {
    const owner = snapshot.units.find((u) => u.id === tg.actorId);
    if (!owner || owner.team !== 'enemy') continue;
    for (const c of tg.footprint) dangerCells.add(cellKey(c.x, c.z));
  }

  const unitAt = new Map<string, RuntimeUnit>();
  for (const u of snapshot.units) {
    if (u.alive) unitAt.set(cellKey(u.x, u.z), u);
  }

  const symbolFor = (u: RuntimeUnit): string => {
    if (u.id === 'ally_ren') return 'R';
    if (u.id === 'ally_kurumi') return 'K';
    if (u.id === 'ally_manami') return 'M';
    if (u.id === 'ally_simone') return 'S';
    if (u.archetype === 'sentinel') return 'G';
    if (u.archetype === 'mortar') return 'A';
    return 'H';
  };

  const lines: string[] = [];
  for (let z = maxZ; z >= minZ; z--) {
    const zLabel = String(z).padStart(3);
    let row = '';
    for (let x = minX; x <= maxX; x++) {
      const ck = cellKey(x, z);
      const u = unitAt.get(ck);
      if (u) {
        row += symbolFor(u);
        continue;
      }
      const obs = snapshot.obstacles.find(
        (o) => !o.destroyed && x >= o.minX && x <= o.maxX && z >= o.minZ && z <= o.maxZ
      );
      if (obs) {
        row += obs.kind === 'high' ? '#' : '=';
        continue;
      }
      if (dangerCells.has(ck)) {
        row += '!';
        continue;
      }
      row += '.';
    }
    lines.push(`${zLabel} ${row}`);
  }

  // X axis labels
  let xAxis = '    ';
  for (let x = minX; x <= maxX; x++) {
    xAxis += Math.abs(x) % 10;
  }
  lines.push(xAxis);
  lines.push(`x=[${minX}..${maxX}] z=[${minZ}..${maxZ}]`);

  // Enemy legend if multiple enemies share a symbol
  const bySym = new Map<string, string[]>();
  for (const u of snapshot.units) {
    if (!u.alive || u.team !== 'enemy') continue;
    const sym = symbolFor(u);
    const list = bySym.get(sym) ?? [];
    list.push(`${u.id}(${u.x},${u.z})`);
    bySym.set(sym, list);
  }
  const multi = Array.from(bySym.entries()).filter(([, list]) => list.length > 1);
  if (multi.length > 0) {
    lines.push('LEGEND');
    for (const [sym, list] of multi) {
      lines.push(`  ${sym}: ${list.join(', ')}`);
    }
  }
  return lines.join('\n');
}

export function formatFull(obs: Observation): string {
  const parts: string[] = [];
  parts.push(formatCompact(obs));
  parts.push('');
  parts.push('MAP');
  parts.push(formatAsciiMap(obs.snapshot, obs.scenario, obs.tuning));
  parts.push('');
  parts.push('ANCHORS');
  for (const [k, v] of Object.entries(obs.scenario.anchors)) {
    parts.push(`  @${k}: (${v.x},${v.z})`);
  }
  parts.push('ZONES');
  for (const z of obs.scenario.zones) {
    parts.push(`  ${z.id}: x[${z.minX},${z.maxX}] z[${z.minZ},${z.maxZ}]`);
  }
  parts.push('SKILLS');
  for (const [sid, cfg] of Object.entries(obs.tuning.skills)) {
    parts.push(`  ${sid}: ${JSON.stringify(cfg)}`);
  }
  parts.push('ALL_RELATIONS');
  for (const r of obs.relations) {
    parts.push(`  ${JSON.stringify(r)}`);
  }
  parts.push('UNITS_CONFIG');
  for (const [aid, cfg] of Object.entries(obs.tuning.units)) {
    parts.push(`  ${aid}: ${JSON.stringify(cfg)}`);
  }
  return parts.join('\n');
}
