import {
  ArenaDims,
  hasGroundLOS,
  isPointInRange,
  isPositionStaticLegal,
  isUnitInRange,
  surfaceGap,
} from './geometry';
import { clampInt, distSqBig, normalize, roundDiv } from './math';
import { getSkillAcquisitionRange, traceProjectileStatic } from './projectiles';
import { checkBasicAttackEligibility, getEffectiveUnitAiProfile, isUnitBroken, isUnitBrokenAt } from './targeting';
import { diskOverlapsTerrainZone, getTerrainZoneCenter } from './terrain';
import {
  CombatState,
  Heading,
  ObjectiveConfig,
  ObjectiveRuntimeState,
  ObstacleState,
  PlatformConfig,
  QueuableCommand,
  RampConfig,
  SkillConfig,
  Slot,
  TacticProfile,
  TuningConfig,
  UnitState,
  Vec2,
} from './types';

function rankEnemiesForTactic(
  actor: UnitState,
  enemies: ReadonlyArray<UnitState>,
  tactic: TacticProfile,
  tuning: Readonly<TuningConfig>
): UnitState[] {
  const living = enemies.filter((u) => u.team === 'enemy' && u.alive);
  if (living.length <= 1) return living;

  const backlineRankV6 = (u: UnitState): number => {
    const uCfg = tuning.units[u.unit];
    const ai = getEffectiveUnitAiProfile(u, tuning);
    if (
      ai?.behavior === 'artillery' ||
      ai?.behavior === 'ranged_sniper' ||
      ai?.behavior === 'mortar' ||
      u.role === 'mortar' ||
      u.role === 'sniper' ||
      u.role === 'sapper' ||
      u.role === 'support' ||
      u.role === 'warden' ||
      uCfg?.autoHeal !== undefined ||
      uCfg?.auto.delivery.type === 'direct'
    ) {
      return 0;
    }
    if (ai?.behavior === 'flanker' || u.role === 'hound' || u.role === 'flanker') {
      return 1;
    }
    return 2;
  };

  return [...living].sort((a, b) => {
    const gapA = surfaceGap(actor.body, a.body);
    const gapB = surfaceGap(actor.body, b.body);
    switch (tactic.targetPriority) {
      case 'lowest_hp': {
        const lhs = BigInt(a.resources.hp) * BigInt(b.resources.maxHp);
        const rhs = BigInt(b.resources.hp) * BigInt(a.resources.maxHp);
        if (lhs !== rhs) return lhs < rhs ? -1 : 1;
        return gapA - gapB;
      }
      case 'broken_then_nearest': {
        const brA = isUnitBroken(a) ? 0 : 1;
        const brB = isUnitBroken(b) ? 0 : 1;
        if (brA !== brB) return brA - brB;
        return gapA - gapB;
      }
      case 'backline_first': {
        if (tuning.schemaVersion === 6) {
          const rA = backlineRankV6(a);
          const rB = backlineRankV6(b);
          if (rA !== rB) return rA - rB;
          return gapA - gapB;
        }
        const rA = a.role === 'mortar' ? 0 : a.role === 'hound' ? 1 : 2;
        const rB = b.role === 'mortar' ? 0 : b.role === 'hound' ? 1 : 2;
        if (rA !== rB) return rA - rB;
        return gapA - gapB;
      }
      case 'threat_to_allies': {
        const otherA = a.targetId !== null && a.targetId !== actor.id ? 0 : 1;
        const otherB = b.targetId !== null && b.targetId !== actor.id ? 0 : 1;
        if (otherA !== otherB) return otherA - otherB;
        const castA = a.actions.foreground?.phase === 'cast' ? 0 : 1;
        const castB = b.actions.foreground?.phase === 'cast' ? 0 : 1;
        if (castA !== castB) return castA - castB;
        return gapA - gapB;
      }
      case 'nearest':
      default:
        return gapA - gapB;
    }
  });
}

function headingDiffExceeds45Deg(a: Heading, b: Heading): boolean {
  const dot = BigInt(a.x) * BigInt(b.x) + BigInt(a.z) * BigInt(b.z);
  if (dot <= 0n) return true;
  const a2 = BigInt(a.x) * BigInt(a.x) + BigInt(a.z) * BigInt(a.z);
  const b2 = BigInt(b.x) * BigInt(b.x) + BigInt(b.z) * BigInt(b.z);
  // cos(45°) = 1/sqrt(2) -> angle > 45° iff 2 * dot^2 < a2 * b2
  return 2n * dot * dot < a2 * b2;
}

function findNearestLegalPoint(
  desired: Vec2,
  radius: number,
  arena: ArenaDims,
  obstacles: CombatState['obstacles']
): Vec2 | null {
  const base: Vec2 = {
    x: clampInt(desired.x, radius, arena.width - radius),
    z: clampInt(desired.z, radius, arena.depth - radius),
  };
  if (isPositionStaticLegal(base, radius, arena, obstacles)) return base;
  const offsets: readonly [number, number][] = [
    [0, -900],
    [0, 900],
    [-900, 0],
    [900, 0],
    [-900, -900],
    [-900, 900],
    [0, -1800],
    [0, 1800],
  ];
  for (const [ox, oz] of offsets) {
    const pt: Vec2 = {
      x: clampInt(base.x + ox, radius, arena.width - radius),
      z: clampInt(base.z + oz, radius, arena.depth - radius),
    };
    if (isPositionStaticLegal(pt, radius, arena, obstacles)) return pt;
  }
  return null;
}

/**
 * Deterministic in-core allied AI decision engine (§6 of NEON_TACTICAL_V5_SPEC.md).
 * Shared by Team Auto Mode AND future `aiControlled: true` allied NPCs.
 * Returns at most one `QueuableCommand` for `actor` at tick `n`, or `null` if no action is needed.
 */
export function decideAlliedAiCommand(
  actor: UnitState,
  state: CombatState,
  tuning: Readonly<TuningConfig>,
  arena: ArenaDims,
  objective?: ObjectiveConfig,
  terrain?: { platforms?: ReadonlyArray<PlatformConfig>; ramps?: ReadonlyArray<RampConfig> }
): QueuableCommand | null {
  const n = state.tick;
  if (!actor.alive || actor.team !== 'ally' || isUnitBrokenAt(actor, n)) return null;
  if (!actor.aiControlled && !state.teamAutoMode) return null;

  // Respect manual override grace window, queued orders, active foreground action, or in-flight manual move/flank
  if (!actor.aiControlled && n < actor.manualOverrideUntilTick) return null;
  if (actor.queue.length > 0) return null;
  if (actor.actions.foreground !== null) return null;
  if (actor.movement.kind === 'move' || actor.movement.kind === 'flank') return null;

  const uCfg = tuning.units[actor.unit];
  const tacticId = actor.tacticId ?? uCfg.defaultTactic;
  if (!tacticId || !Object.hasOwn(tuning.tactics, tacticId)) return null;
  const tactic = tuning.tactics[tacticId];

  if (n % tactic.decisionIntervalTicks !== 0) return null;

  const rankedEnemies = rankEnemiesForTactic(actor, state.units, tactic, tuning);

  const canTrySkill = (slot: Slot): SkillConfig | null => {
    if (state.options.disableSkills) return null;
    if (slot === 'Q' && !tactic.useQ) return null;
    if (slot === 'E' && !tactic.useE) return null;
    const sId = uCfg.skills[slot];
    const sCfg = tuning.skills[sId];
    if (!sCfg) return null;
    if (n < actor.readyTicks[slot]) return null;
    const minEn = slot === 'Q' ? Math.max(sCfg.energy, tactic.qMinEnergy) : Math.max(sCfg.energy, tactic.eMinEnergy);
    if (sCfg.kind === 'aegis' && actor.actions.aura !== null) {
      const reEn = sCfg.reorientEnergy ?? 6;
      if (actor.resources.energy < reEn) return null;
      return sCfg;
    }
    if (actor.resources.energy < minEn) return null;
    return sCfg;
  };

  // ==================== 1. SKILL SELECTION ====================
  if (tuning.schemaVersion === 6) {
    const v6Cmd = decideLabV6Skill(actor, state, tuning, arena, tactic, rankedEnemies, canTrySkill, terrain);
    if (v6Cmd) return v6Cmd;
    // Objective-aware positioning & obstacle-destruction for v6
    const objCmd = decideObjectiveFocusV6(actor, state, tuning, arena, tactic, rankedEnemies, canTrySkill, objective);
    if (objCmd !== undefined) {
      return objCmd;
    }
    if (rankedEnemies.length === 0) return null;
  }

  if (rankedEnemies.length === 0) return null;
  const primary = rankedEnemies[0];

  // v5 exact role-based skill selection (preserved byte-for-byte on v5!)
  if (tuning.schemaVersion === 5 && actor.role === 'defender') {
    // Check E (Counter-Bash) first if an enemy is casting or Kurumi has >= 2 charges (or !interruptOnlyOnCast)
    const eSkill = canTrySkill('E');
    if (eSkill) {
      const eRange = getSkillAcquisitionRange(eSkill);
      const castTarget = rankedEnemies.find(
        (e) =>
          (e.actions.foreground?.phase === 'cast' || e.actions.foreground?.phase === 'channel') &&
          isUnitInRange(actor.body, e.body, eRange) &&
          hasGroundLOS(actor.body, e.body, state.obstacles)
      );
      if (castTarget) {
        return { kind: 'cast', actorId: actor.id, slot: 'E', target: { kind: 'unit', id: castTarget.id } };
      }
      if (!tactic.interruptOnlyOnCast || actor.aegisCharges >= 2) {
        const bashTarget = rankedEnemies.find(
          (e) => isUnitInRange(actor.body, e.body, eRange) && hasGroundLOS(actor.body, e.body, state.obstacles)
        );
        if (bashTarget) {
          return { kind: 'cast', actorId: actor.id, slot: 'E', target: { kind: 'unit', id: bashTarget.id } };
        }
      }
    }

    // Check Q (Aegis Bulwark): raise when gap <= 5000 mm, or re-angle when enemy > 45° off current heading
    const qSkill = canTrySkill('Q');
    if (qSkill && surfaceGap(actor.body, primary.body) <= 5000) {
      const aimPt: Vec2 = { x: primary.body.x, z: primary.body.z };
      if (!actor.actions.aura) {
        return { kind: 'cast', actorId: actor.id, slot: 'Q', target: { kind: 'point', pos: aimPt } };
      }
      const curH = actor.actions.aura.lockedHeading ?? actor.heading;
      const wantH = normalize({ x: aimPt.x - actor.body.x, z: aimPt.z - actor.body.z }, curH);
      if (headingDiffExceeds45Deg(curH, wantH)) {
        return { kind: 'cast', actorId: actor.id, slot: 'Q', target: { kind: 'point', pos: aimPt } };
      }
    }
  } else if (tuning.schemaVersion === 5 && actor.role === 'attacker') {
    const qSkill = canTrySkill('Q');
    if (qSkill) {
      const qRange = getSkillAcquisitionRange(qSkill);
      const qTarget = rankedEnemies.find(
        (e) => isUnitInRange(actor.body, e.body, qRange) && hasGroundLOS(actor.body, e.body, state.obstacles)
      );
      if (qTarget) {
        return { kind: 'cast', actorId: actor.id, slot: 'Q', target: { kind: 'unit', id: qTarget.id } };
      }
    }
    const eSkill = canTrySkill('E');
    if (eSkill) {
      const gap = surfaceGap(actor.body, primary.body);
      const maxDisp = eSkill.maxDisplacement ?? eSkill.range;
      if (gap >= 1400 && gap <= maxDisp) {
        const dSq = distSqBig(actor.body, primary.body);
        const dest: Vec2 =
          dSq <= BigInt(maxDisp) * BigInt(maxDisp)
            ? { x: primary.body.x, z: primary.body.z }
            : {
                x: clampInt(
                  actor.body.x + Math.trunc(((primary.body.x - actor.body.x) * (maxDisp - 100)) / (gap + actor.body.radius + primary.body.radius)),
                  0,
                  arena.width
                ),
                z: clampInt(
                  actor.body.z + Math.trunc(((primary.body.z - actor.body.z) * (maxDisp - 100)) / (gap + actor.body.radius + primary.body.radius)),
                  0,
                  arena.depth
                ),
              };
        if (dest.x !== actor.body.x || dest.z !== actor.body.z) {
          return { kind: 'cast', actorId: actor.id, slot: 'E', target: { kind: 'point', pos: dest } };
        }
      }
    }
  } else if (tuning.schemaVersion === 5 && actor.role === 'ranged') {
    const eSkill = canTrySkill('E');
    if (eSkill && isPointInRange(actor.body, primary.body, eSkill.range)) {
      return {
        kind: 'cast',
        actorId: actor.id,
        slot: 'E',
        target: { kind: 'point', pos: { x: primary.body.x, z: primary.body.z } },
      };
    }
    const qSkill = canTrySkill('Q');
    if (qSkill && qSkill.delivery.type === 'direct') {
      const del = qSkill.delivery;
      const qTarget = rankedEnemies.find((e) => {
        if (!isUnitInRange(actor.body, e.body, qSkill.range)) return false;
        const tr = traceProjectileStatic(
          {
            actorId: actor.id,
            team: actor.team,
            type: 'direct',
            filter: del.filter,
            startXZ: { x: actor.body.x, z: actor.body.z },
            aim: { x: e.body.x, z: e.body.z },
            actorRadius: actor.body.radius,
            range: qSkill.range,
            speedMmPerTick: del.speedMmPerTick,
            radius: del.radius,
            splashRadius: del.splashRadius,
            canDamageObstacles: del.obstacleDamage > 0,
          },
          arena,
          state.obstacles,
          state.units,
          tuning
        );
        return tr.unitIds.length > 0 && tr.contact !== 'obstacle';
      });
      if (qTarget) {
        return { kind: 'cast', actorId: actor.id, slot: 'Q', target: { kind: 'unit', id: qTarget.id } };
      }
    }
  } else if (tuning.schemaVersion === 5 && actor.role === 'support') {
    const qSkill = canTrySkill('Q');
    if (qSkill && qSkill.delivery.type === 'direct') {
      const thresh = BigInt(tactic.healHpThresholdBps);
      const injured = state.units
        .filter(
          (u) =>
            u.team === 'ally' &&
            u.alive &&
            u.resources.hp < u.resources.maxHp &&
            BigInt(u.resources.hp) * 10000n <= BigInt(u.resources.maxHp) * thresh &&
            isUnitInRange(actor.body, u.body, qSkill.range)
        )
        .sort((a, b) => {
          const lhs = BigInt(a.resources.hp) * BigInt(b.resources.maxHp);
          const rhs = BigInt(b.resources.hp) * BigInt(a.resources.maxHp);
          if (lhs !== rhs) return lhs < rhs ? -1 : 1;
          return 0;
        });
      if (injured.length > 0) {
        return { kind: 'cast', actorId: actor.id, slot: 'Q', target: { kind: 'unit', id: injured[0].id } };
      }
    }
    const eSkill = canTrySkill('E');
    if (eSkill && eSkill.delivery.type === 'direct') {
      const del = eSkill.delivery;
      // Prefer highest-HP or Broken enemy without Vulnerability
      const vulnCandidates = [...rankedEnemies].sort((a, b) => {
        const vA = a.statuses.some((s) => s.id === 'vulnerable') ? 1 : 0;
        const vB = b.statuses.some((s) => s.id === 'vulnerable') ? 1 : 0;
        if (vA !== vB) return vA - vB;
        const brA = isUnitBroken(a) ? 0 : 1;
        const brB = isUnitBroken(b) ? 0 : 1;
        if (brA !== brB) return brA - brB;
        return b.resources.hp - a.resources.hp;
      });
      const eTarget = vulnCandidates.find((e) => {
        if (!isUnitInRange(actor.body, e.body, eSkill.range)) return false;
        const tr = traceProjectileStatic(
          {
            actorId: actor.id,
            team: actor.team,
            type: 'direct',
            filter: del.filter,
            startXZ: { x: actor.body.x, z: actor.body.z },
            aim: { x: e.body.x, z: e.body.z },
            actorRadius: actor.body.radius,
            range: eSkill.range,
            speedMmPerTick: del.speedMmPerTick,
            radius: del.radius,
            splashRadius: del.splashRadius,
            canDamageObstacles: false,
          },
          arena,
          state.obstacles,
          state.units,
          tuning
        );
        return tr.unitIds.includes(e.id);
      });
      if (eTarget) {
        return { kind: 'cast', actorId: actor.id, slot: 'E', target: { kind: 'unit', id: eTarget.id } };
      }
    }
  }

  // ==================== 2. REASONABLE FORWARD POSITIONING ====================
  if (tactic.positionMode === 'hold_ground') {
    if (actor.movement.kind !== 'hold') {
      return { kind: 'hold', actorId: actor.id };
    }
    return null;
  }

  const gapToPrimary = surfaceGap(actor.body, primary.body);

  if (tactic.positionMode === 'advance_front') {
    const chk = checkBasicAttackEligibility(
      actor,
      primary,
      uCfg,
      tuning,
      arena,
      state.obstacles,
      state.units
    );
    if (gapToPrimary > tactic.preferredGapMm + 250 || !chk.eligible) {
      if (actor.movement.kind !== 'focus' || actor.movement.targetId !== primary.id) {
        return { kind: 'focus', actorId: actor.id, targetId: primary.id };
      }
    } else if (actor.movement.kind !== 'hold') {
      return { kind: 'hold', actorId: actor.id };
    }
    return null;
  }

  if (tactic.positionMode === 'flank_sides') {
    if (gapToPrimary > tactic.preferredGapMm + 1600) {
      let desired: Vec2 | null;
      if (tuning.schemaVersion === 6) {
        const awayDir = normalize(
          { x: actor.body.x - primary.body.x, z: actor.body.z - primary.body.z },
          { x: -10000, z: 0 }
        );
        const perp = { x: -awayDir.z, z: awayDir.x };
        const sideSign = actor.body.z <= primary.body.z ? -1 : 1;
        desired = findNearestLegalPoint(
          {
            x: primary.body.x + roundDiv(awayDir.x * 400 + perp.x * sideSign * 1200, 10000),
            z: primary.body.z + roundDiv(awayDir.z * 400 + perp.z * sideSign * 1200, 10000),
          },
          actor.body.radius,
          arena,
          state.obstacles
        );
      } else {
        const sideSign = actor.body.z <= primary.body.z ? -1 : 1;
        desired = findNearestLegalPoint(
          { x: primary.body.x - 400, z: primary.body.z + sideSign * 1200 },
          actor.body.radius,
          arena,
          state.obstacles
        );
      }
      if (desired && distSqBig(actor.body, desired) > 500n * 500n) {
        return { kind: 'move', actorId: actor.id, pos: desired };
      }
    }
    if (gapToPrimary > tactic.preferredGapMm + 250) {
      if (actor.movement.kind !== 'focus' || actor.movement.targetId !== primary.id) {
        return { kind: 'focus', actorId: actor.id, targetId: primary.id };
      }
    } else if (actor.movement.kind !== 'hold') {
      return { kind: 'hold', actorId: actor.id };
    }
    return null;
  }

  if (tactic.positionMode === 'ranged_line') {
    // Check if we can already hit primary cleanly within auto.range - 500
    const chk = checkBasicAttackEligibility(
      actor,
      primary,
      uCfg,
      tuning,
      arena,
      state.obstacles,
      state.units,
      undefined,
      terrain
    );
    const maxPreferredRange = Math.max(1000, uCfg.auto.range - 500);
    if (chk.eligible && gapToPrimary <= maxPreferredRange) {
      if (actor.movement.kind !== 'hold') {
        return { kind: 'hold', actorId: actor.id };
      }
      return null;
    }

    if (tuning.schemaVersion === 6) {
      const awayDir = normalize(
        { x: actor.body.x - primary.body.x, z: actor.body.z - primary.body.z },
        { x: -10000, z: 0 }
      );
      const wantGap = Math.min(maxPreferredRange, Math.max(1500, tactic.preferredGapMm));
      const wantDist = actor.body.radius + primary.body.radius + wantGap;
      const basePt: Vec2 = {
        x: primary.body.x + roundDiv(awayDir.x * wantDist, 10000),
        z: primary.body.z + roundDiv(awayDir.z * wantDist, 10000),
      };
      const perp = { x: -awayDir.z, z: awayDir.x };
      const candidates: Vec2[] = [basePt];
      // If within range but LOS is blocked, try lateral sidesteps perpendicular to actor->primary
      if (!chk.eligible) {
        for (const offset of [1600, -1600, 3200, -3200]) {
          const refPt = gapToPrimary <= maxPreferredRange ? actor.body : basePt;
          candidates.push({
            x: refPt.x + roundDiv(perp.x * offset, 10000),
            z: refPt.z + roundDiv(perp.z * offset, 10000),
          });
        }
      }
      let bestDesired: Vec2 | null = null;
      for (const cPt of candidates) {
        const legal = findNearestLegalPoint(cPt, actor.body.radius, arena, state.obstacles);
        if (!legal) continue;
        const candBody = { ...actor.body, x: legal.x, z: legal.z };
        const candChk = checkBasicAttackEligibility(
          actor,
          primary,
          uCfg,
          tuning,
          arena,
          state.obstacles,
          state.units,
          candBody,
          terrain
        );
        if (candChk.eligible) {
          bestDesired = legal;
          break;
        }
        if (bestDesired === null) bestDesired = legal;
      }
      if (bestDesired && distSqBig(actor.body, bestDesired) > 400n * 400n) {
        return { kind: 'move', actorId: actor.id, pos: bestDesired };
      }
      if (!chk.eligible && (actor.movement.kind !== 'focus' || actor.movement.targetId !== primary.id)) {
        return { kind: 'focus', actorId: actor.id, targetId: primary.id };
      }
      return null;
    }

    const targetX = Math.min(8500, Math.max(actor.body.x, primary.body.x - tactic.preferredGapMm));
    const desired = findNearestLegalPoint(
      { x: targetX, z: primary.body.z >= 8000 ? 7800 : 6800 },
      actor.body.radius,
      arena,
      state.obstacles
    );
    if (desired && distSqBig(actor.body, desired) > 400n * 400n) {
      return { kind: 'move', actorId: actor.id, pos: desired };
    }
    return null;
  }

  if (tactic.positionMode === 'follow_frontline') {
    if (tuning.schemaVersion === 6) {
      const meleeAllies = state.units.filter(
        (u) =>
          u.team === 'ally' &&
          u.alive &&
          u.id !== actor.id &&
          (tuning.units[u.unit]?.auto.delivery.type === 'swing' ||
            u.role === 'defender' ||
            u.role === 'warden' ||
            u.role === 'attacker' ||
            u.role === 'striker')
      );
      const frontAlly =
        meleeAllies.length > 0
          ? meleeAllies.reduce(
              (best, cur) =>
                distSqBig(cur.body, primary.body) < distSqBig(best.body, primary.body) ? cur : best,
              meleeAllies[0]
            )
          : null;
      const refPos = frontAlly ? frontAlly.body : primary.body;
      const awayDir = normalize(
        { x: refPos.x - primary.body.x, z: refPos.z - primary.body.z },
        normalize(
          { x: actor.body.x - primary.body.x, z: actor.body.z - primary.body.z },
          { x: -10000, z: 0 }
        )
      );
      const offsetDist = frontAlly ? 2500 : Math.max(1500, Math.min(uCfg.auto.range - 500, tactic.preferredGapMm));
      const desired = findNearestLegalPoint(
        {
          x: refPos.x + roundDiv(awayDir.x * offsetDist, 10000),
          z: refPos.z + roundDiv(awayDir.z * offsetDist, 10000),
        },
        actor.body.radius,
        arena,
        state.obstacles
      );
      if (desired && distSqBig(actor.body, desired) > 650n * 650n) {
        return { kind: 'move', actorId: actor.id, pos: desired };
      }
      if (actor.movement.kind !== 'hold') {
        return { kind: 'hold', actorId: actor.id };
      }
      return null;
    }

    const meleeAllies = state.units.filter(
      (u) => u.team === 'ally' && u.alive && u.id !== actor.id && (u.role === 'defender' || u.role === 'attacker')
    );
    const frontAlly =
      meleeAllies.length > 0
        ? meleeAllies.reduce((best, cur) => (cur.body.x > best.body.x ? cur : best), meleeAllies[0])
        : null;
    const anchorX = frontAlly ? Math.max(2500, frontAlly.body.x - 2500) : Math.max(2500, primary.body.x - tactic.preferredGapMm);
    const anchorZ = frontAlly ? frontAlly.body.z : actor.body.z;
    const desired = findNearestLegalPoint(
      { x: anchorX, z: anchorZ },
      actor.body.radius,
      arena,
      state.obstacles
    );
    if (desired && distSqBig(actor.body, desired) > 650n * 650n) {
      return { kind: 'move', actorId: actor.id, pos: desired };
    }
    if (actor.movement.kind !== 'hold') {
      return { kind: 'hold', actorId: actor.id };
    }
    return null;
  }

  return null;
}

interface CollectedObjectiveGoals {
  incompleteCaptureZones: Array<{ zoneId: string; unitIds?: string[] }>;
  remainingObstacleIds: string[];
  defendUnitIds: string[];
  defendZoneIds: string[];
}

function collectObjectiveGoals(
  objState: ObjectiveRuntimeState | undefined,
  objCfg: ObjectiveConfig | undefined,
  out: CollectedObjectiveGoals
): void {
  if (objCfg) {
    if (objCfg.kind === 'captureZone') {
      const targetTicks = objCfg.holdTicks;
      const zp = objState?.zoneProgressTicks ?? {};
      for (const zid of objCfg.zoneIds) {
        if ((zp[zid] ?? 0) < targetTicks) {
          out.incompleteCaptureZones.push({ zoneId: zid, unitIds: objCfg.unitIds });
        }
      }
      return;
    }
    if (objCfg.kind === 'destroyObstacles') {
      const rem = objState?.remainingObstacleIds ?? objCfg.obstacleIds;
      for (const oid of rem) out.remainingObstacleIds.push(oid);
      return;
    }
    if (objCfg.kind === 'defendTarget') {
      if (objCfg.targetUnitId) out.defendUnitIds.push(objCfg.targetUnitId);
      if (objCfg.zoneId) out.defendZoneIds.push(objCfg.zoneId);
      return;
    }
    if (objCfg.kind === 'compound') {
      for (let i = 0; i < objCfg.subObjectives.length; i++) {
        collectObjectiveGoals(objState?.subObjectives?.[i], objCfg.subObjectives[i], out);
      }
      return;
    }
    return;
  }
  if (!objState) return;
  if (objState.kind === 'captureZone') {
    for (const [zid, prog] of Object.entries(objState.zoneProgressTicks)) {
      if (prog < objState.zoneTargetTicks) {
        out.incompleteCaptureZones.push({ zoneId: zid });
      }
    }
  } else if (objState.kind === 'destroyObstacles') {
    for (const oid of objState.remainingObstacleIds) out.remainingObstacleIds.push(oid);
  } else if (objState.kind === 'compound' && objState.subObjectives) {
    for (const sub of objState.subObjectives) collectObjectiveGoals(sub, undefined, out);
  }
}

function findNearestAttackPointForObstacle(
  actor: UnitState,
  obs: ObstacleState,
  desiredRange: number,
  arena: ArenaDims,
  obstacles: CombatState['obstacles']
): Vec2 | null {
  const obsCenter: Vec2 = {
    x: Math.trunc((obs.minX + obs.maxX) / 2),
    z: Math.trunc((obs.minZ + obs.maxZ) / 2),
  };
  const clamped: Vec2 = {
    x: clampInt(actor.body.x, obs.minX, obs.maxX),
    z: clampInt(actor.body.z, obs.minZ, obs.maxZ),
  };
  const away = normalize(
    { x: actor.body.x - obsCenter.x, z: actor.body.z - obsCenter.z },
    { x: -10000, z: 0 }
  );
  const standDist = actor.body.radius + Math.max(150, Math.min(desiredRange - 150, 2500));
  const cand: Vec2 = {
    x: clamped.x + roundDiv(away.x * standDist, 10000),
    z: clamped.z + roundDiv(away.z * standDist, 10000),
  };
  return findNearestLegalPoint(cand, actor.body.radius, arena, obstacles);
}

/**
 * Returns:
 * - `QueuableCommand` if objective logic wants to issue an order/skill now
 * - `null` if unit should hold where it is (e.g., holding an incomplete capture zone or firing at objective obstacle)
 * - `undefined` to fall through to normal combat positioning
 */
function decideObjectiveFocusV6(
  actor: UnitState,
  state: CombatState,
  tuning: Readonly<TuningConfig>,
  arena: ArenaDims,
  tactic: TacticProfile,
  rankedEnemies: ReadonlyArray<UnitState>,
  canTrySkill: (slot: Slot) => SkillConfig | null,
  objective?: ObjectiveConfig
): QueuableCommand | null | undefined {
  const goals: CollectedObjectiveGoals = {
    incompleteCaptureZones: [],
    remainingObstacleIds: [],
    defendUnitIds: [],
    defendZoneIds: [],
  };
  collectObjectiveGoals(state.objectiveState, objective, goals);

  const zones = state.terrainZones ?? [];
  const uCfg = tuning.units[actor.unit];

  // 1. Destroy-obstacles objective (act whenever tactic is 'objective', no enemies alive, or no enemy is close)
  const intactObjObstacles = goals.remainingObstacleIds
    .map((id) => state.obstacles.find((o) => o.id === id && !o.destroyed))
    .filter((o): o is ObstacleState => Boolean(o));

  if (intactObjObstacles.length > 0) {
    const nearestEnemyGap =
      rankedEnemies.length > 0 ? surfaceGap(actor.body, rankedEnemies[0].body) : Number.MAX_SAFE_INTEGER;
    const shouldFocusObstacle =
      tactic.positionMode === 'objective' ||
      rankedEnemies.length === 0 ||
      nearestEnemyGap > Math.max(3500, uCfg.auto.range);

    if (shouldFocusObstacle) {
      intactObjObstacles.sort((a, b) => {
        const ca = { x: Math.trunc((a.minX + a.maxX) / 2), z: Math.trunc((a.minZ + a.maxZ) / 2) };
        const cb = { x: Math.trunc((b.minX + b.maxX) / 2), z: Math.trunc((b.minZ + b.maxZ) / 2) };
        const da = distSqBig(actor.body, ca);
        const db = distSqBig(actor.body, cb);
        return da < db ? -1 : da > db ? 1 : 0;
      });
      const targetObs = intactObjObstacles[0];
      const obsCenter: Vec2 = {
        x: Math.trunc((targetObs.minX + targetObs.maxX) / 2),
        z: Math.trunc((targetObs.minZ + targetObs.maxZ) / 2),
      };

      // Try an obstacle-damaging point/direction skill if ready and in range
      for (const slot of ['Q', 'E'] as const) {
        const sk = canTrySkill(slot);
        if (!sk) continue;
        const obsDmg =
          sk.obstacleDamage ??
          (sk.delivery.type === 'wave' || sk.delivery.type === 'direct' ? sk.delivery.obstacleDamage : 0);
        if (obsDmg <= 0) continue;
        if ((sk.target === 'point' || sk.target === 'direction') && isPointInRange(actor.body, obsCenter, sk.range)) {
          return { kind: 'cast', actorId: actor.id, slot, target: { kind: 'point', pos: obsCenter } };
        }
      }

      // Check if within basic attack range of the obstacle surface
      const clamped: Vec2 = {
        x: clampInt(actor.body.x, targetObs.minX, targetObs.maxX),
        z: clampInt(actor.body.z, targetObs.minZ, targetObs.maxZ),
      };
      const maxReach = BigInt(actor.body.radius + uCfg.auto.range);
      if (distSqBig(actor.body, clamped) <= maxReach * maxReach) {
        if (actor.movement.kind !== 'hold') {
          return { kind: 'hold', actorId: actor.id };
        }
        return null;
      }

      const approachPt = findNearestAttackPointForObstacle(actor, targetObs, uCfg.auto.range, arena, state.obstacles);
      if (approachPt && distSqBig(actor.body, approachPt) > 400n * 400n) {
        return { kind: 'move', actorId: actor.id, pos: approachPt };
      }
      return null;
    }
  }

  // 2. Capture-zone objective: stay inside incomplete capture zone until captureProgressTicks >= holdTicks!
  if (tactic.positionMode === 'objective' || rankedEnemies.length === 0) {
    const eligibleIncomplete = goals.incompleteCaptureZones.filter(
      (g) => !g.unitIds || g.unitIds.includes(actor.id)
    );
    const candidateZones =
      eligibleIncomplete.length > 0
        ? eligibleIncomplete
            .map((g) => zones.find((z) => z.id === g.zoneId))
            .filter((z): z is NonNullable<typeof z> => Boolean(z))
        : zones.filter((z) => z.kind === 'capture');

    if (candidateZones.length > 0) {
      // If already standing inside an incomplete capture zone, STAY INSIDE IT!
      const alreadyInside = candidateZones.find((z) => diskOverlapsTerrainZone(actor.body, actor.body.radius, z));
      if (alreadyInside) {
        if (actor.movement.kind !== 'hold') {
          return { kind: 'hold', actorId: actor.id };
        }
        return null;
      }
      // Otherwise pick the nearest incomplete capture zone
      candidateZones.sort((a, b) => {
        const da = distSqBig(actor.body, getTerrainZoneCenter(a));
        const db = distSqBig(actor.body, getTerrainZoneCenter(b));
        return da < db ? -1 : da > db ? 1 : 0;
      });
      const dest = findNearestLegalPoint(getTerrainZoneCenter(candidateZones[0]), actor.body.radius, arena, state.obstacles);
      if (dest && distSqBig(actor.body, dest) > 400n * 400n) {
        return { kind: 'move', actorId: actor.id, pos: dest };
      }
      return null;
    }

    // 3. Defend-target objective: stay near protected VIP unit or protected zone
    if (goals.defendUnitIds.length > 0) {
      const vip = state.units.find((u) => goals.defendUnitIds.includes(u.id) && u.alive && u.id !== actor.id);
      if (vip && distSqBig(actor.body, vip.body) > 2500n * 2500n) {
        const dest = findNearestLegalPoint(vip.body, actor.body.radius, arena, state.obstacles);
        if (dest) return { kind: 'move', actorId: actor.id, pos: dest };
      }
    }
    if (goals.defendZoneIds.length > 0) {
      const dz = zones.find((z) => goals.defendZoneIds.includes(z.id));
      if (dz && !diskOverlapsTerrainZone(actor.body, actor.body.radius, dz)) {
        const dest = findNearestLegalPoint(getTerrainZoneCenter(dz), actor.body.radius, arena, state.obstacles);
        if (dest && distSqBig(actor.body, dest) > 500n * 500n) {
          return { kind: 'move', actorId: actor.id, pos: dest };
        }
      }
    }
  }

  return undefined;
}

function decideLabV6Skill(
  actor: UnitState,
  state: CombatState,
  tuning: Readonly<TuningConfig>,
  arena: ArenaDims,
  tactic: TacticProfile,
  rankedEnemies: ReadonlyArray<UnitState>,
  canTrySkill: (slot: Slot) => SkillConfig | null,
  terrain?: { platforms?: ReadonlyArray<PlatformConfig>; ramps?: ReadonlyArray<RampConfig> }
): QueuableCommand | null {
  const livingAllies = state.units.filter((u) => u.team === 'ally' && u.alive);
  const primary = rankedEnemies[0] ?? null;

  const trySlot = (slot: Slot): QueuableCommand | null => {
    const sCfg = canTrySkill(slot);
    if (!sCfg) return null;

    if (sCfg.kind === 'heal' || sCfg.kind === 'areaHeal') {
      const thresh = BigInt(tactic.healHpThresholdBps);
      const injured = livingAllies
        .filter(
          (u) =>
            u.resources.hp < u.resources.maxHp &&
            BigInt(u.resources.hp) * 10000n <= BigInt(u.resources.maxHp) * thresh &&
            isUnitInRange(actor.body, u.body, sCfg.range)
        )
        .sort((a, b) => {
          const lhs = BigInt(a.resources.hp) * BigInt(b.resources.maxHp);
          const rhs = BigInt(b.resources.hp) * BigInt(a.resources.maxHp);
          return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
        });
      if (injured.length === 0) return null;
      if (sCfg.target === 'ally') {
        return { kind: 'cast', actorId: actor.id, slot, target: { kind: 'unit', id: injured[0].id } };
      }
      if (sCfg.target === 'self') {
        return { kind: 'cast', actorId: actor.id, slot, target: { kind: 'self' } };
      }
      return {
        kind: 'cast',
        actorId: actor.id,
        slot,
        target: { kind: 'point', pos: { x: injured[0].body.x, z: injured[0].body.z } },
      };
    }

    if (sCfg.kind === 'cleanse') {
      const debuffed = livingAllies.find(
        (u) =>
          isUnitInRange(actor.body, u.body, sCfg.range) &&
          (u.statuses.some(
            (st) => st.id === 'vulnerable' || st.id === 'slow' || st.id === 'weaken' || st.id === 'marked'
          ) ||
            u.resources.break * 2 >= u.resources.maxBreak)
      );
      if (!debuffed) return null;
      if (sCfg.target === 'self') return { kind: 'cast', actorId: actor.id, slot, target: { kind: 'self' } };
      if (sCfg.target === 'ally') return { kind: 'cast', actorId: actor.id, slot, target: { kind: 'unit', id: debuffed.id } };
      return {
        kind: 'cast',
        actorId: actor.id,
        slot,
        target: { kind: 'point', pos: { x: debuffed.body.x, z: debuffed.body.z } },
      };
    }

    if (sCfg.kind === 'shield' || sCfg.kind === 'buff') {
      if (!primary) return null;
      const cand = livingAllies.find(
        (u) =>
          isUnitInRange(actor.body, u.body, sCfg.range) &&
          (sCfg.kind === 'shield' ? (u.shieldHp ?? 0) === 0 : !u.statuses.some((st) => st.id === sCfg.statusId))
      );
      if (!cand) return null;
      if (sCfg.target === 'self') {
        if (sCfg.kind === 'shield' && (actor.shieldHp ?? 0) > 0) return null;
        if (sCfg.kind === 'buff' && actor.statuses.some((st) => st.id === sCfg.statusId)) return null;
        return { kind: 'cast', actorId: actor.id, slot, target: { kind: 'self' } };
      }
      if (sCfg.target === 'ally') {
        return { kind: 'cast', actorId: actor.id, slot, target: { kind: 'unit', id: cand.id } };
      }
      return {
        kind: 'cast',
        actorId: actor.id,
        slot,
        target: { kind: 'point', pos: { x: cand.body.x, z: cand.body.z } },
      };
    }

    if (!primary) return null;

    if (sCfg.kind === 'aegis') {
      if (surfaceGap(actor.body, primary.body) <= Math.max(5000, sCfg.range)) {
        const aimPt: Vec2 = { x: primary.body.x, z: primary.body.z };
        if (!actor.actions.aura) {
          return { kind: 'cast', actorId: actor.id, slot, target: { kind: 'point', pos: aimPt } };
        }
        const curH = actor.actions.aura.lockedHeading ?? actor.heading;
        const wantH = normalize({ x: aimPt.x - actor.body.x, z: aimPt.z - actor.body.z }, curH);
        if (headingDiffExceeds45Deg(curH, wantH)) {
          return { kind: 'cast', actorId: actor.id, slot, target: { kind: 'point', pos: aimPt } };
        }
      }
      return null;
    }

    if (sCfg.kind === 'interrupt') {
      const eRange = getSkillAcquisitionRange(sCfg);
      const castTarget = rankedEnemies.find(
        (e) =>
          (e.actions.foreground?.phase === 'cast' || e.actions.foreground?.phase === 'channel') &&
          isUnitInRange(actor.body, e.body, eRange) &&
          hasGroundLOS(actor.body, e.body, state.obstacles)
      );
      if (castTarget) {
        return { kind: 'cast', actorId: actor.id, slot, target: { kind: 'unit', id: castTarget.id } };
      }
      if (!tactic.interruptOnlyOnCast || actor.aegisCharges >= 2) {
        const bashTarget = rankedEnemies.find(
          (e) => isUnitInRange(actor.body, e.body, eRange) && hasGroundLOS(actor.body, e.body, state.obstacles)
        );
        if (bashTarget) {
          return { kind: 'cast', actorId: actor.id, slot, target: { kind: 'unit', id: bashTarget.id } };
        }
      }
      return null;
    }

    if (sCfg.kind === 'dash') {
      const gap = surfaceGap(actor.body, primary.body);
      const maxDisp = sCfg.maxDisplacement ?? sCfg.range;
      if (gap >= Math.max(1200, sCfg.minGap ?? 0) && gap <= maxDisp) {
        const dSq = distSqBig(actor.body, primary.body);
        const dest: Vec2 =
          dSq <= BigInt(maxDisp) * BigInt(maxDisp)
            ? { x: primary.body.x, z: primary.body.z }
            : {
                x: clampInt(
                  actor.body.x + Math.trunc(((primary.body.x - actor.body.x) * (maxDisp - 100)) / (gap + actor.body.radius + primary.body.radius)),
                  0,
                  arena.width
                ),
                z: clampInt(
                  actor.body.z + Math.trunc(((primary.body.z - actor.body.z) * (maxDisp - 100)) / (gap + actor.body.radius + primary.body.radius)),
                  0,
                  arena.depth
                ),
              };
        if (dest.x !== actor.body.x || dest.z !== actor.body.z) {
          return { kind: 'cast', actorId: actor.id, slot, target: { kind: 'point', pos: dest } };
        }
      }
      return null;
    }

    if (sCfg.kind === 'selfArea') {
      const inRange = rankedEnemies.filter(
        (e) => isUnitInRange(actor.body, e.body, sCfg.radius ?? sCfg.range) && hasGroundLOS(actor.body, e.body, state.obstacles)
      );
      if (inRange.length >= (sCfg.minVictims ?? 1)) {
        return { kind: 'cast', actorId: actor.id, slot, target: { kind: 'self' } };
      }
      return null;
    }

    if (sCfg.target === 'self') {
      if (isUnitInRange(actor.body, primary.body, sCfg.radius ?? sCfg.range)) {
        return { kind: 'cast', actorId: actor.id, slot, target: { kind: 'self' } };
      }
      return null;
    }

    if (sCfg.target === 'point' || sCfg.target === 'direction') {
      const tgt = rankedEnemies.find((e) => isPointInRange(actor.body, e.body, sCfg.range));
      if (tgt) {
        return { kind: 'cast', actorId: actor.id, slot, target: { kind: 'point', pos: { x: tgt.body.x, z: tgt.body.z } } };
      }
      return null;
    }

    if (sCfg.target === 'enemy') {
      const acqRange = getSkillAcquisitionRange(sCfg);
      const tgt = rankedEnemies.find((e) => {
        if (!isUnitInRange(actor.body, e.body, acqRange)) return false;
        if (sCfg.delivery.type === 'direct') {
          const del = sCfg.delivery;
          const tr = traceProjectileStatic(
            {
              actorId: actor.id,
              team: actor.team,
              type: 'direct',
              filter: del.filter,
              startXZ: { x: actor.body.x, z: actor.body.z },
              aim: { x: e.body.x, z: e.body.z },
              actorRadius: actor.body.radius,
              range: sCfg.range,
              speedMmPerTick: del.speedMmPerTick,
              radius: del.radius,
              splashRadius: del.splashRadius,
              canDamageObstacles: del.obstacleDamage > 0,
              ...(actor.elevationMm || e.elevationMm
                ? { elevationMm: actor.elevationMm ?? 0, aimElevationMm: e.elevationMm ?? 0 }
                : {}),
              ...(terrain ? { platforms: terrain.platforms, ramps: terrain.ramps } : {}),
            },
            arena,
            state.obstacles,
            state.units,
            tuning
          );
          return tr.unitIds.length > 0 && tr.contact !== 'obstacle';
        }
        return hasGroundLOS(actor.body, e.body, state.obstacles);
      });
      if (tgt) {
        return { kind: 'cast', actorId: actor.id, slot, target: { kind: 'unit', id: tgt.id } };
      }
    }

    return null;
  };

  // Prefer support/interrupt/defensive E or Q first
  const qCfg = tuning.skills[tuning.units[actor.unit].skills.Q];
  const eCfg = tuning.skills[tuning.units[actor.unit].skills.E];
  const order: Slot[] =
    eCfg?.kind === 'interrupt' || eCfg?.kind === 'area' || eCfg?.kind === 'heal'
      ? ['E', 'Q']
      : qCfg?.kind === 'heal' || qCfg?.kind === 'cleanse' || qCfg?.kind === 'shield'
        ? ['Q', 'E']
        : ['Q', 'E'];

  for (const slot of order) {
    const cmd = trySlot(slot);
    if (cmd) return cmd;
  }
  return null;
}
