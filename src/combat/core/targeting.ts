import {
  ArenaDims,
  classifyPosition,
  diskOverlaps120DegSector,
  hasGroundLOS,
  isPointInRange,
  isUnitInRange,
} from './geometry';
import { asciiCompare, distSqBig, roundDiv } from './math';
import { getSkillAcquisitionRange, traceProjectileStatic } from './projectiles';
import { getHighGroundBonus, getMaxMeleeElevationDiffMm } from './terrain';
import {
  Body,
  CombatState,
  Heading,
  ObstacleState,
  PlatformConfig,
  RampConfig,
  SkillConfig,
  StatusId,
  TargetingEdge,
  TrajectoryResult,
  TuningConfig,
  UnitAiProfile,
  UnitConfig,
  UnitState,
  Vec2,
} from './types';

export function getEffectiveUnitAiProfile(
  unit: UnitState,
  tuning: Readonly<TuningConfig>
): UnitAiProfile | undefined {
  if (tuning.schemaVersion !== 6) return undefined;
  const base = tuning.units[unit.unit]?.aiProfile;
  if (!unit.aiProfile) return base;
  return base ? { ...base, ...unit.aiProfile } : unit.aiProfile;
}

export function isStatusActiveAt(status: { startTick: number; untilTick: number }, tick: number): boolean {
  return status.startTick <= tick && tick < status.untilTick;
}

export function isUnitBroken(unit: UnitState): boolean {
  return unit.statuses.some((s) => s.id === 'broken');
}

export function isUnitBrokenAt(unit: UnitState, tick: number): boolean {
  return unit.statuses.some((s) => s.id === 'broken' && isStatusActiveAt(s, tick));
}

export function getStatusBps(unit: UnitState, statusId: StatusId): number {
  const s = unit.statuses.find((st) => st.id === statusId);
  return s ? s.magnitudeBps : 10000;
}

export function getStatusBpsAt(unit: UnitState, statusId: StatusId, tick: number): number {
  const s = unit.statuses.find((st) => st.id === statusId && isStatusActiveAt(st, tick));
  return s ? s.magnitudeBps : 10000;
}

export function getVulnerabilityBps(unit: UnitState): number {
  return getStatusBps(unit, 'vulnerable');
}

export function getVulnerabilityBpsAt(unit: UnitState, tick: number): number {
  return getStatusBpsAt(unit, 'vulnerable', tick);
}

export function getMoveSpeedStatusBps(unit: UnitState, tick?: number): number {
  const haste = tick !== undefined ? getStatusBpsAt(unit, 'haste', tick) : getStatusBps(unit, 'haste');
  const slow = tick !== undefined ? getStatusBpsAt(unit, 'slow', tick) : getStatusBps(unit, 'slow');
  if (haste === 10000 && slow === 10000) return 10000;
  return Math.max(2000, roundDiv(haste * slow, 10000));
}

export function getOutgoingDamageBps(unit: UnitState, tick?: number): number {
  const emp = tick !== undefined ? getStatusBpsAt(unit, 'empower', tick) : getStatusBps(unit, 'empower');
  const weak = tick !== undefined ? getStatusBpsAt(unit, 'weaken', tick) : getStatusBps(unit, 'weaken');
  if (emp === 10000 && weak === 10000) return 10000;
  return Math.max(1000, roundDiv(emp * weak, 10000));
}

export function getIncomingDamageBps(unit: UnitState, tick?: number): number {
  return tick !== undefined ? getStatusBpsAt(unit, 'fortify', tick) : getStatusBps(unit, 'fortify');
}

export function getIncomingBreakBps(unit: UnitState, tick?: number): number {
  return tick !== undefined ? getStatusBpsAt(unit, 'marked', tick) : getStatusBps(unit, 'marked');
}

/**
 * Pure geometric directional Aegis taunt cone predicate (120° frontal cone within skill.range + ground LOS).
 */
export function isInsideTauntArea(
  taunter: UnitState,
  enemy: UnitState,
  tauntSkill: SkillConfig,
  obstacles: ReadonlyArray<ObstacleState>,
  overrideHeading?: Heading,
  maxElevDiffMm?: number
): boolean {
  if (!taunter.alive || !enemy.alive || enemy.team === taunter.team) return false;
  if (
    maxElevDiffMm !== undefined &&
    Math.abs((taunter.elevationMm ?? 0) - (enemy.elevationMm ?? 0)) > maxElevDiffMm
  ) {
    return false;
  }
  const heading =
    overrideHeading ?? taunter.actions.aura?.lockedHeading ?? taunter.heading;
  if (tauntSkill.kind === 'aegis') {
    if (
      !diskOverlaps120DegSector(
        taunter.body,
        heading,
        taunter.body.radius + tauntSkill.range,
        enemy.body,
        enemy.body.radius
      )
    ) {
      return false;
    }
    return hasGroundLOS(taunter.body, enemy.body, obstacles);
  }
  if (!isUnitInRange(taunter.body, enemy.body, tauntSkill.range)) return false;
  return hasGroundLOS(taunter.body, enemy.body, obstacles);
}

/**
 * 360° initial taunt activation burst area (within skill.range + ground LOS).
 */
export function getAegisActivationAffectedEnemyIds(
  taunter: UnitState,
  units: ReadonlyArray<UnitState>,
  aegisSkill: SkillConfig,
  obstacles: ReadonlyArray<ObstacleState>,
  maxElevDiffMm?: number
): string[] {
  const affected: string[] = [];
  for (const u of units) {
    if (!u.alive || u.team === taunter.team) continue;
    if (
      maxElevDiffMm !== undefined &&
      Math.abs((taunter.elevationMm ?? 0) - (u.elevationMm ?? 0)) > maxElevDiffMm
    ) {
      continue;
    }
    if (!isUnitInRange(taunter.body, u.body, aegisSkill.range)) continue;
    if (!hasGroundLOS(taunter.body, u.body, obstacles)) continue;
    affected.push(u.id);
  }
  return affected;
}

export function isAttackBlockedByAegis(
  victim: UnitState,
  attackOriginXZ: Vec2,
  tuning: Readonly<TuningConfig>
): { blocked: boolean; skill: SkillConfig | null } {
  const aura = victim.actions.aura;
  if (!victim.alive || !aura || aura.phase !== 'channel') {
    return { blocked: false, skill: null };
  }
  const skill = tuning.skills[aura.skillId];
  if (!skill || skill.kind !== 'aegis') {
    return { blocked: false, skill: null };
  }
  const heading = aura.lockedHeading ?? victim.heading;
  const cls = classifyPosition(victim.body, heading, attackOriginXZ);
  return { blocked: cls === 'front', skill };
}

export function getPotentialTauntAffectedEnemyIds(
  taunter: UnitState,
  units: ReadonlyArray<UnitState>,
  tauntSkill: SkillConfig,
  obstacles: ReadonlyArray<ObstacleState>,
  overrideHeading?: Heading,
  maxElevDiffMm?: number
): string[] {
  const affected: string[] = [];
  for (const u of units) {
    if (isInsideTauntArea(taunter, u, tauntSkill, obstacles, overrideHeading, maxElevDiffMm)) {
      affected.push(u.id);
    }
  }
  return affected;
}

export function isTauntAffecting(
  taunter: UnitState,
  enemy: UnitState,
  tauntSkill: SkillConfig,
  obstacles: ReadonlyArray<ObstacleState>,
  maxElevDiffMm?: number
): boolean {
  if (!taunter.actions.aura || taunter.actions.aura.phase !== 'channel') return false;
  return isInsideTauntArea(
    taunter,
    enemy,
    tauntSkill,
    obstacles,
    taunter.actions.aura.lockedHeading ?? taunter.heading,
    maxElevDiffMm
  );
}

export function getTauntAffectedEnemyIds(
  taunter: UnitState,
  units: ReadonlyArray<UnitState>,
  tauntSkill: SkillConfig,
  obstacles: ReadonlyArray<ObstacleState>,
  maxElevDiffMm?: number
): string[] {
  const affected: string[] = [];
  for (const u of units) {
    if (isTauntAffecting(taunter, u, tauntSkill, obstacles, maxElevDiffMm)) {
      affected.push(u.id);
    }
  }
  return affected;
}

export function checkBasicAttackEligibility(
  attacker: UnitState,
  target: UnitState,
  unitCfg: UnitConfig,
  tuning: TuningConfig,
  arena: ArenaDims,
  obstacles: ReadonlyArray<ObstacleState>,
  units: ReadonlyArray<UnitState>,
  overrideBody?: Body,
  terrain?: { platforms?: ReadonlyArray<PlatformConfig>; ramps?: ReadonlyArray<RampConfig> },
  overrideAttackerElevMm?: number
): { eligible: boolean; inRange: boolean; trajectory: TrajectoryResult } {
  if (!attacker.alive || !target.alive || attacker.team === target.team) {
    return { eligible: false, inRange: false, trajectory: 'blocked' };
  }
  const actorBody = overrideBody ?? attacker.body;
  const del = unitCfg.auto.delivery;
  const attackerElev = overrideAttackerElevMm ?? attacker.elevationMm ?? 0;
  const targetElev = target.elevationMm ?? 0;
  const rangeBonus =
    tuning.schemaVersion === 6 && del.type === 'direct'
      ? getHighGroundBonus(attackerElev, targetElev, tuning.constants).rangeBonusMm
      : 0;
  const effectiveRange = unitCfg.auto.range + rangeBonus;
  const inRange = isUnitInRange(actorBody, target.body, effectiveRange);

  if (del.type === 'swing') {
    if (
      tuning.schemaVersion === 6 &&
      Math.abs(attackerElev - targetElev) > getMaxMeleeElevationDiffMm(tuning.constants)
    ) {
      return { eligible: false, inRange: false, trajectory: 'blocked' };
    }
    const los = hasGroundLOS(actorBody, target.body, obstacles);
    return {
      eligible: inRange && los,
      inRange,
      trajectory: los ? 'clear' : 'blocked',
    };
  }

  // Direct basic attack (§6.1): require range and static trace whose burst hits >= 1 eligible opponent
  const trace = traceProjectileStatic(
    {
      actorId: attacker.id,
      team: attacker.team,
      type: 'direct',
      filter: del.filter,
      startXZ: { x: actorBody.x, z: actorBody.z },
      aim: { x: target.body.x, z: target.body.z },
      actorRadius: actorBody.radius,
      range: effectiveRange,
      speedMmPerTick: del.speedMmPerTick,
      radius: del.radius,
      splashRadius: del.splashRadius,
      canDamageObstacles: del.obstacleDamage > 0,
      ...(attackerElev > 0 || targetElev > 0 ? { elevationMm: attackerElev, aimElevationMm: targetElev } : {}),
      ...(terrain ? { platforms: terrain.platforms, ramps: terrain.ramps } : {}),
    },
    arena,
    obstacles,
    units,
    tuning
  );

  return {
    eligible: inRange && trace.unitIds.length > 0,
    inRange,
    trajectory: trace.trajectory,
  };
}

/**
 * §9.3 & §9.4 Enemy aggro resolution (forced taunt overrides ordinary threat).
 * In v6, respects optional UnitConfig.aiProfile & SpawnConfig.aiProfile.aggroMode when present.
 */
export function selectEnemyAggroTarget(
  enemy: UnitState,
  units: ReadonlyArray<UnitState>,
  tuning: TuningConfig,
  obstacles: ReadonlyArray<ObstacleState>
): { targetId: string | null; forcedTargetId: string | null } {
  if (!enemy.alive) return { targetId: null, forcedTargetId: null };

  const maxElevDiff =
    tuning.schemaVersion === 6 ? getMaxMeleeElevationDiffMm(tuning.constants) : undefined;

  // Check forced taunt first (in canonical ally declaration order)
  for (const ally of units) {
    if (ally.team !== 'ally' || !ally.alive || !ally.actions.aura) continue;
    const auraSkill = tuning.skills[ally.actions.aura.skillId];
    if (auraSkill && auraSkill.kind === 'aegis' && isTauntAffecting(ally, enemy, auraSkill, obstacles, maxElevDiff)) {
      return { targetId: ally.id, forcedTargetId: ally.id };
    }
  }

  const aiProfile = getEffectiveUnitAiProfile(enemy, tuning);
  const aggroMode = aiProfile?.aggroMode ?? 'threat';

  if (aggroMode === 'vip_target' && aiProfile?.targetUnitId) {
    const vip = units.find((u) => u.id === aiProfile.targetUnitId && u.alive && u.team === 'ally');
    if (vip) return { targetId: vip.id, forcedTargetId: null };
  }

  const allies = units.filter((u) => u.team === 'ally' && u.alive);
  if (allies.length === 0) return { targetId: null, forcedTargetId: null };

  if (aggroMode === 'nearest') {
    let best = allies[0];
    let bestD = distSqBig(enemy.body, best.body);
    for (let i = 1; i < allies.length; i++) {
      const d = distSqBig(enemy.body, allies[i].body);
      if (d < bestD) {
        best = allies[i];
        bestD = d;
      }
    }
    return { targetId: best.id, forcedTargetId: null };
  }

  if (aggroMode === 'lowest_hp') {
    let best = allies[0];
    for (let i = 1; i < allies.length; i++) {
      const cur = allies[i];
      const lhs = BigInt(cur.resources.hp) * BigInt(best.resources.maxHp);
      const rhs = BigInt(best.resources.hp) * BigInt(cur.resources.maxHp);
      if (lhs < rhs || (lhs === rhs && distSqBig(enemy.body, cur.body) < distSqBig(enemy.body, best.body))) {
        best = cur;
      }
    }
    return { targetId: best.id, forcedTargetId: null };
  }

  if (aggroMode === 'backline') {
    const rank = (u: UnitState): number => {
      const cfg = tuning.units[u.unit];
      if (u.role === 'support' || cfg?.autoHeal) return 0;
      if (u.role === 'ranged' || cfg?.auto.delivery.type === 'direct') return 1;
      return 2;
    };
    let best = allies[0];
    for (let i = 1; i < allies.length; i++) {
      const cur = allies[i];
      const rCur = rank(cur);
      const rBest = rank(best);
      if (rCur < rBest || (rCur === rBest && distSqBig(enemy.body, cur.body) < distSqBig(enemy.body, best.body))) {
        best = cur;
      }
    }
    return { targetId: best.id, forcedTargetId: null };
  }

  // Ordinary enemy selection: 1) highest threat, 2) lowest distSq, 3) earliest ally declaration order
  let bestAlly: UnitState | null = null;
  let bestThreat = -1;
  let bestDistSq = 0n;

  for (const ally of allies) {
    const th = enemy.threat[ally.id] ?? 0;
    const d2 = distSqBig(enemy.body, ally.body);
    if (
      bestAlly === null ||
      th > bestThreat ||
      (th === bestThreat && d2 < bestDistSq)
    ) {
      bestAlly = ally;
      bestThreat = th;
      bestDistSq = d2;
    }
  }

  return { targetId: bestAlly ? bestAlly.id : null, forcedTargetId: null };
}

/**
 * §11.4 Simone's automatic triage selection.
 */
export function selectSimoneAutoHealTarget(
  simone: UnitState,
  units: ReadonlyArray<UnitState>,
  unitCfg: UnitConfig,
  tuning: TuningConfig,
  arena: ArenaDims,
  obstacles: ReadonlyArray<ObstacleState>,
  terrain?: { platforms?: ReadonlyArray<PlatformConfig>; ramps?: ReadonlyArray<RampConfig> }
): UnitState | null {
  const autoHeal = unitCfg.autoHeal;
  if (!simone.alive || !autoHeal) return null;

  let best: UnitState | null = null;
  const thresh = BigInt(autoHeal.thresholdBps);
  const del = autoHeal.delivery;

  for (const ally of units) {
    if (ally.team !== 'ally' || !ally.alive) continue;
    if (BigInt(ally.resources.hp) * 10000n > BigInt(ally.resources.maxHp) * thresh) continue;
    if (ally.resources.hp >= ally.resources.maxHp) continue;
    if (!isUnitInRange(simone.body, ally.body, autoHeal.range)) continue;

    // §6.1 AutoHeal requires the intended injured ally in the predicted splash
    const trace = traceProjectileStatic(
      {
        actorId: simone.id,
        team: simone.team,
        type: 'direct',
        filter: del.filter,
        startXZ: { x: simone.body.x, z: simone.body.z },
        aim: { x: ally.body.x, z: ally.body.z },
        actorRadius: simone.body.radius,
        range: autoHeal.range,
        speedMmPerTick: del.speedMmPerTick,
        radius: del.radius,
        splashRadius: del.splashRadius,
        canDamageObstacles: false,
        ...(simone.elevationMm || ally.elevationMm
          ? { elevationMm: simone.elevationMm ?? 0, aimElevationMm: ally.elevationMm ?? 0 }
          : {}),
        ...(terrain ? { platforms: terrain.platforms, ramps: terrain.ramps } : {}),
      },
      arena,
      obstacles,
      units,
      tuning
    );
    if (!trace.unitIds.includes(ally.id)) continue;

    if (best === null) {
      best = ally;
      continue;
    }
    // 1) Lowest HP percentage (cross multiplication)
    const lhs = BigInt(ally.resources.hp) * BigInt(best.resources.maxHp);
    const rhs = BigInt(best.resources.hp) * BigInt(ally.resources.maxHp);
    if (lhs < rhs) {
      best = ally;
      continue;
    }
    if (lhs > rhs) continue;
    // 2) Greatest missing HP
    const missA = ally.resources.maxHp - ally.resources.hp;
    const missB = best.resources.maxHp - best.resources.hp;
    if (missA > missB) {
      best = ally;
    }
    // 3) Earliest ally declaration order (already iterating in declaration order)
  }
  return best;
}

function compareHpPct(a: UnitState, b: UnitState): number {
  const lhs = BigInt(a.resources.hp) * BigInt(b.resources.maxHp);
  const rhs = BigInt(b.resources.hp) * BigInt(a.resources.maxHp);
  if (lhs < rhs) return -1;
  if (lhs > rhs) return 1;
  return 0;
}

/**
 * §11.3 Allied autonomous target selection.
 */
export function selectAllyAutonomousAction(
  ally: UnitState,
  units: ReadonlyArray<UnitState>,
  tuning: TuningConfig,
  arena: ArenaDims,
  obstacles: ReadonlyArray<ObstacleState>,
  terrain?: { platforms?: ReadonlyArray<PlatformConfig>; ramps?: ReadonlyArray<RampConfig> }
): { targetId: string | null; basicAction: 'attack' | 'heal' | null; attackableIds: string[] } {
  if (!ally.alive) {
    return { targetId: null, basicAction: null, attackableIds: [] };
  }
  const unitCfg = tuning.units[ally.unit];

  // Collect all currently attackable living enemies in canonical order
  const attackable: UnitState[] = [];
  for (const other of units) {
    if (other.team !== 'enemy' || !other.alive) continue;
    const chk = checkBasicAttackEligibility(ally, other, unitCfg, tuning, arena, obstacles, units, undefined, terrain);
    if (chk.eligible) attackable.push(other);
  }
  const attackableIds = attackable.map((u) => u.id);

  // Support auto-heal triage takes priority for basic action (§11.4; any role in v6 with autoHeal)
  if ((unitCfg.role === 'support' || tuning.schemaVersion === 6) && unitCfg.autoHeal) {
    const healTarget = selectSimoneAutoHealTarget(ally, units, unitCfg, tuning, arena, obstacles, terrain);
    if (healTarget) {
      return { targetId: healTarget.id, basicAction: 'heal', attackableIds };
    }
  }

  // Explicit focus target has priority when attackable (§11.3)
  if (ally.movement.kind === 'focus') {
    const focusTargetId = ally.movement.targetId;
    const focusTarget = attackable.find((u) => u.id === focusTargetId);
    if (focusTarget) {
      return { targetId: focusTarget.id, basicAction: 'attack', attackableIds };
    }
  }

  if (attackable.length === 0) {
    return { targetId: null, basicAction: null, attackableIds };
  }

  // Rank attackable enemies by role priority
  const sorted = [...attackable].sort((a, b) => {
    const da = distSqBig(ally.body, a.body);
    const db = distSqBig(ally.body, b.body);
    if (unitCfg.role === 'attacker') {
      // Ren: 1) Broken, 2) Rear, 3) Flank, 4) Lowest HP%, 5) Shortest dist, 6) Declaration order
      const brA = isUnitBroken(a) ? 0 : 1;
      const brB = isUnitBroken(b) ? 0 : 1;
      if (brA !== brB) return brA - brB;

      const clsRank = (u: UnitState): number => {
        const cls = classifyPosition(u.body, u.heading, ally.body);
        return cls === 'rear' ? 0 : cls === 'flank' ? 1 : 2;
      };
      const cA = clsRank(a);
      const cB = clsRank(b);
      if (cA !== cB) return cA - cB;

      const hpCmp = compareHpPct(a, b);
      if (hpCmp !== 0) return hpCmp;
      if (da !== db) return da < db ? -1 : 1;
      return 0;
    }
    if (unitCfg.role === 'defender') {
      // Kurumi: 1) Targeting another ally, 2) Currently casting, 3) Shortest dist, 4) Decl order
      const tOtherA = a.targetId !== null && a.targetId !== ally.id ? 0 : 1;
      const tOtherB = b.targetId !== null && b.targetId !== ally.id ? 0 : 1;
      if (tOtherA !== tOtherB) return tOtherA - tOtherB;

      const castA = a.actions.foreground?.phase === 'cast' ? 0 : 1;
      const castB = b.actions.foreground?.phase === 'cast' ? 0 : 1;
      if (castA !== castB) return castA - castB;

      if (da !== db) return da < db ? -1 : 1;
      return 0;
    }
    if (unitCfg.role === 'ranged') {
      // Manami: 1) Broken, 2) Mortar, 3) Lowest HP%, 4) Shortest dist, 5) Decl order
      const brA = isUnitBroken(a) ? 0 : 1;
      const brB = isUnitBroken(b) ? 0 : 1;
      if (brA !== brB) return brA - brB;

      const mA = a.role === 'mortar' ? 0 : 1;
      const mB = b.role === 'mortar' ? 0 : 1;
      if (mA !== mB) return mA - mB;

      const hpCmp = compareHpPct(a, b);
      if (hpCmp !== 0) return hpCmp;
      if (da !== db) return da < db ? -1 : 1;
      return 0;
    }
    // Simone offensive fallback: 1) Lowest HP%, 2) Shortest dist, 3) Decl order
    const hpCmp = compareHpPct(a, b);
    if (hpCmp !== 0) return hpCmp;
    if (da !== db) return da < db ? -1 : 1;
    return 0;
  });

  return { targetId: sorted[0].id, basicAction: 'attack', attackableIds };
}

/**
 * §6.1 & §7 Mortar ground targeting candidate selection using actual parabolic arc trace.
 */
export function selectMortarGroundCandidate(
  mortar: UnitState,
  skillCfg: SkillConfig,
  units: ReadonlyArray<UnitState>,
  tuning: TuningConfig,
  arena: ArenaDims,
  obstacles: ReadonlyArray<ObstacleState>,
  terrain?: { platforms?: ReadonlyArray<PlatformConfig>; ramps?: ReadonlyArray<RampConfig> }
): { targetPos: Vec2; primaryTargetId: string } | null {
  const areaRadius = skillCfg.radius ?? 0;
  const speed = skillCfg.delivery.type === 'arc' ? skillCfg.delivery.speedMmPerTick : 800;

  const evalCandidate = (pos: Vec2): number => {
    const trace = traceProjectileStatic(
      {
        actorId: mortar.id,
        team: mortar.team,
        type: 'arc',
        filter: 'all_bodies',
        startXZ: { x: mortar.body.x, z: mortar.body.z },
        aim: pos,
        actorRadius: mortar.body.radius,
        range: skillCfg.range,
        speedMmPerTick: speed,
        radius: 0,
        splashRadius: areaRadius,
        canDamageObstacles: (skillCfg.obstacleDamage ?? 0) > 0,
        ...(terrain ? { platforms: terrain.platforms, ramps: terrain.ramps } : {}),
      },
      arena,
      obstacles,
      units,
      tuning
    );
    return trace.unitIds.length;
  };

  if (mortar.forcedTargetId !== null) {
    const forced = units.find((u) => u.id === mortar.forcedTargetId && u.alive);
    if (!forced) return null;
    const pos: Vec2 = { x: forced.body.x, z: forced.body.z };
    if (!isPointInRange(mortar.body, pos, skillCfg.range)) return null;
    if (evalCandidate(pos) <= 0) return null;
    return { targetPos: pos, primaryTargetId: forced.id };
  }

  let bestPos: Vec2 | null = null;
  let bestId: string | null = null;
  let bestVictims = 0;
  let bestThreat = -1;

  for (const ally of units) {
    if (ally.team !== 'ally' || !ally.alive) continue;
    const pos: Vec2 = { x: ally.body.x, z: ally.body.z };
    if (!isPointInRange(mortar.body, pos, skillCfg.range)) continue;
    const victims = evalCandidate(pos);
    if (victims <= 0) continue;

    const th = mortar.threat[ally.id] ?? 0;
    if (
      bestPos === null ||
      victims > bestVictims ||
      (victims === bestVictims && th > bestThreat)
    ) {
      bestPos = pos;
      bestId = ally.id;
      bestVictims = victims;
      bestThreat = th;
    }
  }

  return bestPos && bestId ? { targetPos: bestPos, primaryTargetId: bestId } : null;
}

/**
 * §9.1 Build authoritative targeting edges sorted by source canonical order,
 * kind ASCII order, then destination canonical order.
 */
export function buildTargetingEdges(
  state: CombatState,
  tuning: TuningConfig,
  arena: ArenaDims,
  terrain?: { platforms?: ReadonlyArray<PlatformConfig>; ramps?: ReadonlyArray<RampConfig> }
): TargetingEdge[] {
  const unitIndex = new Map<string, number>();
  const unitById = new Map<string, UnitState>();
  state.units.forEach((u, idx) => {
    unitIndex.set(u.id, idx);
    unitById.set(u.id, u);
  });

  const edges: TargetingEdge[] = [];

  for (const u of state.units) {
    if (!u.alive) continue;
    const uCfg = tuning.units[u.unit];

    // 1. Basic attack or basic heal edge
    if (u.basicAction === 'heal' && u.targetId && uCfg.autoHeal) {
      const tgt = unitById.get(u.targetId);
      if (tgt && tgt.alive) {
        const inRange = isUnitInRange(u.body, tgt.body, uCfg.autoHeal.range);
        const del = uCfg.autoHeal.delivery;
        const trace = traceProjectileStatic(
          {
            actorId: u.id,
            team: u.team,
            type: 'direct',
            filter: del.filter,
            startXZ: { x: u.body.x, z: u.body.z },
            aim: { x: tgt.body.x, z: tgt.body.z },
            actorRadius: u.body.radius,
            range: uCfg.autoHeal.range,
            speedMmPerTick: del.speedMmPerTick,
            radius: del.radius,
            splashRadius: del.splashRadius,
            canDamageObstacles: false,
            ...(u.elevationMm || tgt.elevationMm
              ? { elevationMm: u.elevationMm ?? 0, aimElevationMm: tgt.elevationMm ?? 0 }
              : {}),
            ...(terrain ? { platforms: terrain.platforms, ramps: terrain.ramps } : {}),
          },
          arena,
          state.obstacles,
          state.units,
          tuning
        );
        edges.push({
          fromId: u.id,
          toId: tgt.id,
          kind: 'heal',
          skillId: null,
          actionId: null,
          inRange,
          trajectory: trace.trajectory,
        });
      }
    } else if (u.basicAction === 'attack' && u.targetId) {
      const tgt = unitById.get(u.targetId);
      if (tgt && tgt.alive) {
        const chk = checkBasicAttackEligibility(u, tgt, uCfg, tuning, arena, state.obstacles, state.units, undefined, terrain);
        edges.push({
          fromId: u.id,
          toId: tgt.id,
          kind: 'auto',
          skillId: null,
          actionId: null,
          inRange: chk.inRange,
          trajectory: chk.trajectory,
        });
      }
    }

    // 2. Enemy aggro / forcedAggro edge (always visible during movement & casting)
    if (u.team === 'enemy') {
      const aggroId = u.forcedTargetId ?? u.targetId;
      if (aggroId) {
        const tgt = unitById.get(aggroId);
        if (tgt && tgt.alive) {
          const chk = checkBasicAttackEligibility(u, tgt, uCfg, tuning, arena, state.obstacles, state.units, undefined, terrain);
          edges.push({
            fromId: u.id,
            toId: tgt.id,
            kind: u.forcedTargetId ? 'forcedAggro' : 'aggro',
            skillId: null,
            actionId: null,
            inRange: chk.inRange,
            trajectory: chk.trajectory,
          });
        }
      }
    }

    // 3. Ally focus edge (even when out of range)
    if (u.team === 'ally' && u.movement.kind === 'focus') {
      const tgt = unitById.get(u.movement.targetId);
      if (tgt && tgt.alive) {
        const chk = checkBasicAttackEligibility(u, tgt, uCfg, tuning, arena, state.obstacles, state.units, undefined, terrain);
        edges.push({
          fromId: u.id,
          toId: tgt.id,
          kind: 'focus',
          skillId: null,
          actionId: null,
          inRange: chk.inRange,
          trajectory: chk.trajectory,
        });
      }
    }

    // 4. Active unit-bound foreground skill edge
    const fg = u.actions.foreground;
    if (fg && (fg.phase === 'cast' || fg.phase === 'channel') && fg.footprint.kind === 'unit' && fg.targetId) {
      const tgt = unitById.get(fg.targetId);
      if (tgt && tgt.alive) {
        const sCfg = tuning.skills[fg.skillId];
        const acqRange = getSkillAcquisitionRange(sCfg);
        const inRange = isUnitInRange(u.body, tgt.body, acqRange);
        let traj: TrajectoryResult;
        if (sCfg.delivery.type === 'direct') {
          const del = sCfg.delivery;
          traj = traceProjectileStatic(
            {
              actorId: u.id,
              team: u.team,
              type: 'direct',
              filter: del.filter,
              startXZ: { x: u.body.x, z: u.body.z },
              aim: { x: tgt.body.x, z: tgt.body.z },
              actorRadius: u.body.radius,
              range: sCfg.range,
              speedMmPerTick: del.speedMmPerTick,
              radius: del.radius,
              splashRadius: del.splashRadius,
              canDamageObstacles: del.obstacleDamage > 0,
              ...(u.elevationMm || tgt.elevationMm
                ? { elevationMm: u.elevationMm ?? 0, aimElevationMm: tgt.elevationMm ?? 0 }
                : {}),
              ...(terrain ? { platforms: terrain.platforms, ramps: terrain.ramps } : {}),
            },
            arena,
            state.obstacles,
            state.units,
            tuning
          ).trajectory;
        } else {
          traj = hasGroundLOS(u.body, tgt.body, state.obstacles) ? 'clear' : 'blocked';
        }
        edges.push({
          fromId: u.id,
          toId: tgt.id,
          kind: 'skill',
          skillId: fg.skillId,
          actionId: fg.instanceId,
          inRange,
          trajectory: traj,
        });
      }
    }

    // 5. Taunt membership edges
    const aura = u.actions.aura;
    if (aura && aura.phase === 'channel' && aura.footprint.kind === 'aura') {
      const sCfg = tuning.skills[aura.skillId];
      for (const affId of aura.footprint.affectedIds) {
        const tgt = unitById.get(affId);
        if (!tgt || !tgt.alive) continue;
        const inRange = isUnitInRange(u.body, tgt.body, sCfg.range);
        const traj: TrajectoryResult = hasGroundLOS(u.body, tgt.body, state.obstacles) ? 'clear' : 'blocked';
        edges.push({
          fromId: u.id,
          toId: tgt.id,
          kind: 'taunt',
          skillId: aura.skillId,
          actionId: aura.instanceId,
          inRange,
          trajectory: traj,
        });
      }
    }
  }

  edges.sort((a, b) => {
    const sA = unitIndex.get(a.fromId) ?? 0;
    const sB = unitIndex.get(b.fromId) ?? 0;
    if (sA !== sB) return sA - sB;
    const kCmp = asciiCompare(a.kind, b.kind);
    if (kCmp !== 0) return kCmp;
    const tA = unitIndex.get(a.toId) ?? 0;
    const tB = unitIndex.get(b.toId) ?? 0;
    return tA - tB;
  });

  return edges;
}
