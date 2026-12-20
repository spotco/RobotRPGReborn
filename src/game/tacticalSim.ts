import {
  ARENA_HALF_D,
  ARENA_HALF_W,
  buildCoverSpots,
  createInitialObstacles,
  createInitialUnits,
} from './levelData';
import {
  BeamFlash,
  CombatMetrics,
  CoverObstacle,
  CoverSpot,
  CutInEvent,
  FloatingPopup,
  GamePhase,
  PreviewAssessment,
  ProjectileState,
  RadioMessage,
  RepairFieldState,
  ShockwaveRing,
  SimSnapshot,
  TelegraphState,
  UnitState,
  Vec2,
} from './types';

export interface SimCallbacks {
  onShot?: (kind: 'autocannon' | 'railgun' | 'mortar' | 'alien', x: number, y: number, z: number, color: number) => void;
  onExplosion?: (x: number, y: number, z: number, color: number, big: boolean) => void;
  onCrit?: (x: number, y: number, z: number, shatter: boolean) => void;
  onRicochet?: (x: number, y: number, z: number) => void;
  onInterrupt?: (x: number, y: number, z: number) => void;
  onDash?: (x: number, y: number, z: number) => void;
  onTelegraphStart?: (t: TelegraphState) => void;
  onCoverDestroyed?: (obs: CoverObstacle) => void;
  onHitstop?: (durationSec: number, shake: number) => void;
  onRadio?: (msg: RadioMessage) => void;
  onCutIn?: (ev: CutInEvent) => void;
  onOutcome?: (phase: 'victory' | 'defeat') => void;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function dist2D(ax: number, az: number, bx: number, bz: number): number {
  return Math.hypot(bx - ax, bz - az);
}

function angleLerp(cur: number, target: number, t: number): number {
  let diff = target - cur;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return cur + diff * clamp(t, 0, 1);
}

function segmentIntersectsRect(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  obs: CoverObstacle,
  pad = 0
): boolean {
  if (obs.destroyed) return false;
  const minX = obs.x - obs.width * 0.5 - pad;
  const maxX = obs.x + obs.width * 0.5 + pad;
  const minZ = obs.z - obs.depth * 0.5 - pad;
  const maxZ = obs.z + obs.depth * 0.5 + pad;

  let tmin = 0;
  let tmax = 1;
  const dx = bx - ax;
  const dz = bz - az;

  if (Math.abs(dx) < 1e-6) {
    if (ax < minX || ax > maxX) return false;
  } else {
    const inv = 1 / dx;
    let t1 = (minX - ax) * inv;
    let t2 = (maxX - ax) * inv;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return false;
  }

  if (Math.abs(dz) < 1e-6) {
    if (az < minZ || az > maxZ) return false;
  } else {
    const inv = 1 / dz;
    let t1 = (minZ - az) * inv;
    let t2 = (maxZ - az) * inv;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return false;
  }
  return true;
}

function pointInCorridor(
  px: number,
  pz: number,
  ox: number,
  oz: number,
  angle: number,
  halfWidth: number,
  length: number
): boolean {
  const fx = Math.sin(angle);
  const fz = Math.cos(angle);
  const rx = fz;
  const rz = -fx;
  const dx = px - ox;
  const dz = pz - oz;
  const along = dx * fx + dz * fz;
  const across = Math.abs(dx * rx + dz * rz);
  return along >= 0 && along <= length && across <= halfWidth;
}

function pointToSegmentDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const vx = bx - ax;
  const vz = bz - az;
  const lenSq = vx * vx + vz * vz;
  if (lenSq < 1e-6) return dist2D(px, pz, ax, az);
  const t = clamp(((px - ax) * vx + (pz - az) * vz) / lenSq, 0, 1);
  return dist2D(px, pz, ax + vx * t, az + vz * t);
}

export class TacticalSim {
  public phase: GamePhase = 'paused';
  public units: UnitState[] = [];
  public obstacles: CoverObstacle[] = [];
  public coverSpots: CoverSpot[] = [];
  public projectiles: ProjectileState[] = [];
  /** Active Grace Bloom repair fields (Simone's support ability). */
  public repairFields: RepairFieldState[] = [];
  public beams: BeamFlash[] = [];
  public shockwaves: ShockwaveRing[] = [];
  public popups: FloatingPopup[] = [];
  public selectedUnitId: string | null = 'ally_ren';
  public targetingAbilityForUnitId: string | null = null;
  public metrics: CombatMetrics = this.emptyMetrics();

  private seq = 1;
  private radioCooldown = 0;
  private callbacks: SimCallbacks;
  private announcedSiege = false;
  private announcedRicochet = false;

  constructor(callbacks: SimCallbacks = {}) {
    this.callbacks = callbacks;
    this.reset('briefing');
  }

  private emptyMetrics(): CombatMetrics {
    return {
      elapsedSec: 0,
      pausesUsed: 0,
      ordersIssued: 0,
      abilitiesUsed: 0,
      coreShatters: 0,
      interrupts: 0,
      telegraphsDodged: 0,
      shieldRicochets: 0,
      coverSaves: 0,
      damageBlockedByAegis: 0,
    };
  }

  public reset(startPhase: GamePhase = 'paused'): void {
    this.phase = startPhase;
    this.obstacles = createInitialObstacles();
    this.coverSpots = buildCoverSpots(this.obstacles);
    this.units = createInitialUnits();
    this.projectiles = [];
    this.repairFields = [];
    this.beams = [];
    this.shockwaves = [];
    this.popups = [];
    this.selectedUnitId = 'ally_ren';
    this.targetingAbilityForUnitId = null;
    this.metrics = this.emptyMetrics();
    this.radioCooldown = 0;
    this.announcedSiege = false;
    this.announcedRicochet = false;

    for (const u of this.units) {
      this.updateUnitCoverStatus(u);
    }
  }

  public getUnit(id: string | null): UnitState | undefined {
    if (!id) return undefined;
    return this.units.find((u) => u.id === id);
  }

  public getAllies(): UnitState[] {
    return this.units.filter((u) => u.faction === 'ally');
  }

  public getEnemies(): UnitState[] {
    return this.units.filter((u) => u.faction === 'enemy');
  }

  public getActiveTelegraphs(): TelegraphState[] {
    const out: TelegraphState[] = [];
    for (const u of this.units) {
      if (u.alive && u.telegraph) out.push(u.telegraph);
    }
    return out;
  }

  public setPhase(next: GamePhase): void {
    if (this.phase === next) return;
    if (next === 'paused' && this.phase === 'live') {
      this.metrics.pausesUsed++;
    }
    if (next !== 'paused') {
      this.targetingAbilityForUnitId = null;
    }
    this.phase = next;
  }

  public selectUnit(unitId: string): UnitState | null {
    const unit = this.getUnit(unitId);
    if (!unit || unit.faction !== 'ally' || !unit.alive) return null;
    this.selectedUnitId = unit.id;
    this.targetingAbilityForUnitId = null;
    return unit;
  }

  public beginAbilityTargeting(unitId: string): boolean {
    const unit = this.getUnit(unitId);
    if (!unit || !unit.alive || !unit.ability || unit.abilityCooldown > 0) return false;
    this.selectedUnitId = unit.id;
    this.targetingAbilityForUnitId = this.targetingAbilityForUnitId === unit.id ? null : unit.id;
    return this.targetingAbilityForUnitId !== null;
  }

  public cancelAbilityTargeting(): void {
    this.targetingAbilityForUnitId = null;
  }

  public findSnapCoverSpot(x: number, z: number, maxSnapDist = 2.2): CoverSpot | null {
    let best: CoverSpot | null = null;
    let bestDist = maxSnapDist;
    for (const spot of this.coverSpots) {
      const d = dist2D(x, z, spot.x, spot.z);
      if (d < bestDist) {
        bestDist = d;
        best = spot;
      }
    }
    return best;
  }

  public computeWaypoints(start: Vec2, goal: Vec2, radius: number): Vec2[] {
    const clampedGoal: Vec2 = {
      x: clamp(goal.x, -ARENA_HALF_W + 1.4, ARENA_HALF_W - 1.4),
      z: clamp(goal.z, -ARENA_HALF_D + 1.4, ARENA_HALF_D - 1.4),
    };
    const resolved = this.pushOutOfObstacles(clampedGoal.x, clampedGoal.z, radius + 0.25);

    let blocking: CoverObstacle | null = null;
    let nearestD = Infinity;
    for (const obs of this.obstacles) {
      if (obs.destroyed) continue;
      if (segmentIntersectsRect(start.x, start.z, resolved.x, resolved.z, obs, radius * 0.72)) {
        const d = dist2D(start.x, start.z, obs.x, obs.z);
        if (d < nearestD) {
          nearestD = d;
          blocking = obs;
        }
      }
    }
    if (!blocking) return [resolved];

    const padX = blocking.width * 0.5 + radius + 0.95;
    const padZ = blocking.depth * 0.5 + radius + 0.95;
    const corners: Vec2[] = [
      { x: blocking.x - padX, z: blocking.z - padZ },
      { x: blocking.x + padX, z: blocking.z - padZ },
      { x: blocking.x - padX, z: blocking.z + padZ },
      { x: blocking.x + padX, z: blocking.z + padZ },
    ];
    let bestCorner = corners[0];
    let bestScore = Infinity;
    for (const c of corners) {
      if (Math.abs(c.x) > ARENA_HALF_W - 1.2 || Math.abs(c.z) > ARENA_HALF_D - 1.2) continue;
      const score = dist2D(start.x, start.z, c.x, c.z) + dist2D(c.x, c.z, resolved.x, resolved.z);
      if (score < bestScore) {
        bestScore = score;
        bestCorner = c;
      }
    }
    return [bestCorner, resolved];
  }

  public issueMoveOrder(unitId: string, worldX: number, worldZ: number): boolean {
    const unit = this.getUnit(unitId);
    if (!unit || !unit.alive || unit.faction !== 'ally') return false;

    const snap = this.findSnapCoverSpot(worldX, worldZ, 2.2);
    const tx = snap ? snap.x : worldX;
    const tz = snap ? snap.z : worldZ;
    const waypoints = this.computeWaypoints({ x: unit.x, z: unit.z }, { x: tx, z: tz }, unit.radius);
    const finalPt = waypoints[waypoints.length - 1];

    unit.order.moveTarget = finalPt;
    unit.order.waypoints = waypoints;
    unit.order.coverSpotId = snap ? snap.id : null;
    this.metrics.ordersIssued++;
    return true;
  }

  public issueFocusOrder(unitId: string, enemyId: string): boolean {
    const unit = this.getUnit(unitId);
    const enemy = this.getUnit(enemyId);
    if (!unit || !unit.alive || unit.faction !== 'ally' || !enemy || !enemy.alive || enemy.faction !== 'enemy') {
      return false;
    }
    unit.order.focusTargetId = enemy.id;
    unit.currentTargetId = enemy.id;
    this.metrics.ordersIssued++;
    return true;
  }

  public queueOrCastAbility(unitId: string, targetX: number, targetZ: number, targetUnitId: string | null): boolean {
    const unit = this.getUnit(unitId);
    if (!unit || !unit.alive || !unit.ability || unit.abilityCooldown > 0) return false;

    const spec = unit.ability;
    // Clamp destination to ability range
    const dx = targetX - unit.x;
    const dz = targetZ - unit.z;
    const d = Math.hypot(dx, dz);
    let tx = targetX;
    let tz = targetZ;
    if (d > spec.range && d > 0.01) {
      tx = unit.x + (dx / d) * spec.range;
      tz = unit.z + (dz / d) * spec.range;
    }
    tx = clamp(tx, -ARENA_HALF_W + 1.4, ARENA_HALF_W - 1.4);
    tz = clamp(tz, -ARENA_HALF_D + 1.4, ARENA_HALF_D - 1.4);

    if (spec.id === 'booster_dash') {
      const safe = this.pushOutOfObstacles(tx, tz, unit.radius + 0.25);
      tx = safe.x;
      tz = safe.z;
    }

    unit.order.queuedAbility = {
      specId: spec.id,
      targetX: tx,
      targetZ: tz,
      targetUnitId,
    };
    this.targetingAbilityForUnitId = null;
    this.metrics.ordersIssued++;

    if (this.phase === 'live') {
      this.executeQueuedAbility(unit);
    }
    return true;
  }

  public evaluatePositionPreviews(unit: UnitState, fromX: number, fromZ: number): PreviewAssessment[] {
    const out: PreviewAssessment[] = [];
    for (const enemy of this.getEnemies()) {
      if (!enemy.alive) continue;
      const d = dist2D(fromX, fromZ, enemy.x, enemy.z);
      if (d > unit.weapon.range) {
        out.push({ enemyId: enemy.id, outcome: 'out_of_range', label: 'OUT OF RANGE', inRange: false });
        continue;
      }
      if (unit.weapon.arcHeight > 0) {
        out.push({ enemyId: enemy.id, outcome: 'arc_bypass', label: 'ARC BYPASS', inRange: true });
        continue;
      }
      if (!this.hasLineOfSightPoints(fromX, fromZ, enemy.x, enemy.z)) {
        out.push({ enemyId: enemy.id, outcome: 'blocked_los', label: 'BLOCKED', inRange: true });
        continue;
      }
      const rel = this.evaluateAttackRelation(unit, enemy, fromX, fromZ);
      if (rel.isRicochet) {
        out.push({ enemyId: enemy.id, outcome: 'ricochet', label: 'SHIELD IMMUNE', inRange: true });
      } else if (rel.isBackstab) {
        out.push({
          enemyId: enemy.id,
          outcome: 'backstab',
          label: enemy.role === 'goliath' ? 'CORE 2.5×!' : 'FLANK 1.7×!',
          inRange: true,
        });
      } else {
        out.push({ enemyId: enemy.id, outcome: 'clear', label: 'CLEAR SHOT', inRange: true });
      }
    }
    return out;
  }

  public evaluateAttackRelation(
    attacker: UnitState,
    defender: UnitState,
    fromX = attacker.x,
    fromZ = attacker.z
  ): { isBackstab: boolean; isRicochet: boolean; isCovered: boolean; multiplier: number } {
    const toAtkX = fromX - defender.x;
    const toAtkZ = fromZ - defender.z;
    const len = Math.hypot(toAtkX, toAtkZ) || 1;
    const nx = toAtkX / len;
    const nz = toAtkZ / len;

    const fx = Math.sin(defender.facing);
    const fz = Math.cos(defender.facing);
    const frontDot = nx * fx + nz * fz;

    const ignoresShieldAndCover = attacker.weapon.arcHeight > 0;
    const activeShield = defender.hasFrontalShield && defender.shieldDownTimer <= 0;

    // Goliath has a binary IMMUNE frontal shield (clean, unforgettable tactical rule!)
    const isRicochet =
      !ignoresShieldAndCover &&
      defender.role === 'goliath' &&
      activeShield &&
      frontDot >= defender.shieldArcCos;

    const isBackstab = !isRicochet && defender.faction === 'enemy' && frontDot < 0.25;

    let isCovered = false;
    if (!ignoresShieldAndCover && defender.inCover) {
      const coverDot = nx * defender.coverNormalX + nz * defender.coverNormalZ;
      if (coverDot > 0.3) isCovered = true;
    }

    let multiplier = 1.0;
    if (isRicochet) {
      multiplier = 0;
    } else {
      if (isBackstab) {
        multiplier *= defender.role === 'goliath' ? 2.5 : attacker.role === 'striker' ? 1.85 : 1.45;
      }
      if (defender.exposedTimer > 0) {
        multiplier *= 1.5;
      }
      if (defender.role === 'guardian' && activeShield && frontDot >= defender.shieldArcCos) {
        multiplier *= defender.aegisWallTimer > 0 ? 0.25 : 0.45;
      }
      if (isCovered) {
        multiplier *= defender.coverType === 'high' ? 0.3 : 0.4;
      }
    }
    return { isBackstab, isRicochet, isCovered, multiplier };
  }

  public hasLineOfSightPoints(ax: number, az: number, bx: number, bz: number): boolean {
    for (const obs of this.obstacles) {
      if (obs.destroyed || obs.coverType !== 'high') continue;
      if (segmentIntersectsRect(ax, az, bx, bz, obs, -0.05)) return false;
    }
    return true;
  }

  public step(dt: number): void {
    if (this.phase !== 'live') return;

    const stepDt = Math.min(dt, 0.05);
    this.metrics.elapsedSec += stepDt;
    this.radioCooldown = Math.max(0, this.radioCooldown - stepDt);

    for (const unit of this.units) {
      if (!unit.alive) continue;
      unit.hitFlash = Math.max(0, unit.hitFlash - stepDt * 4.5);
      unit.recoil = Math.max(0, unit.recoil - stepDt * 5.0);
      unit.stunTimer = Math.max(0, unit.stunTimer - stepDt);
      unit.exposedTimer = Math.max(0, unit.exposedTimer - stepDt);
      unit.shieldDownTimer = Math.max(0, unit.shieldDownTimer - stepDt);
      unit.aegisWallTimer = Math.max(0, unit.aegisWallTimer - stepDt);
      unit.abilityCooldown = Math.max(0, unit.abilityCooldown - stepDt);

      // Execute queued ability immediately upon entering live!
      if (unit.faction === 'ally' && unit.order.queuedAbility && unit.stunTimer <= 0) {
        this.executeQueuedAbility(unit);
      }

      if (unit.dashTimer > 0 && unit.dashFrom && unit.dashTo) {
        this.updateDash(unit, stepDt);
        continue;
      }

      if (unit.stunTimer > 0) {
        unit.vx *= 0.8;
        unit.vz *= 0.8;
        continue;
      }

      if (unit.faction === 'ally') {
        this.updateAllyMovement(unit, stepDt);
        this.updateUnitCoverStatus(unit);
        this.updateStandardCombat(unit, stepDt);
      } else {
        this.updateEnemyBehavior(unit, stepDt);
        this.updateUnitCoverStatus(unit);
      }
    }

    this.updateRepairFields(stepDt);
    this.updateProjectiles(stepDt);

    for (let i = this.beams.length - 1; i >= 0; i--) {
      this.beams[i].age += stepDt;
      if (this.beams[i].age >= this.beams[i].maxAge) this.beams.splice(i, 1);
    }
    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      this.shockwaves[i].age += stepDt;
      if (this.shockwaves[i].age >= this.shockwaves[i].maxAge) this.shockwaves.splice(i, 1);
    }
    for (let i = this.popups.length - 1; i >= 0; i--) {
      const p = this.popups[i];
      p.age += stepDt;
      p.y += stepDt * 1.4;
      if (p.age >= p.maxAge) this.popups.splice(i, 1);
    }

    const aliveAllies = this.getAllies().filter((u) => u.alive).length;
    const aliveEnemies = this.getEnemies().filter((u) => u.alive).length;
    if (aliveEnemies === 0) {
      this.phase = 'victory';
      this.callbacks.onOutcome?.('victory');
    } else if (aliveAllies === 0) {
      this.phase = 'defeat';
      this.callbacks.onOutcome?.('defeat');
    }
  }

  private executeQueuedAbility(unit: UnitState): void {
    const q = unit.order.queuedAbility;
    if (!q || !unit.ability) return;
    unit.order.queuedAbility = null;
    unit.abilityCooldown = unit.ability.cooldown;
    this.metrics.abilitiesUsed++;

    if (q.specId === 'booster_dash') {
      unit.dashFrom = { x: unit.x, z: unit.z };
      unit.dashTo = { x: q.targetX, z: q.targetZ };
      unit.dashTimer = 0.28;
      unit.facing = Math.atan2(q.targetX - unit.x, q.targetZ - unit.z);
      unit.order.waypoints = [];
      unit.order.moveTarget = null;
      this.spawnPopup(unit.x, 2.5, unit.z, 'BOOSTER DASH!', 'crit');
      this.callbacks.onDash?.(unit.x, 1.2, unit.z);
      this.emitCutIn(unit, 'BOOSTER DASH', 'FLANK VECTOR LOCKED');
      this.emitRadio(unit, 'Full burn — cutting around the block behind their shield!', false, true);
    } else if (q.specId === 'aegis_intercept') {
      // Raise Kurumi's Team Aegis Shield Wall (5.2s) AND fire Disruptor Interrupt Rail!
      unit.aegisWallTimer = 5.2;
      this.spawnShockwave(unit.x, 0.25, unit.z, 3.8, 0x38e6d0, 0.55);
      const target =
        this.getUnit(q.targetUnitId) ||
        this.getEnemies().find((e) => e.alive && e.telegraph !== null) ||
        this.findBestTarget(unit);

      if (target && target.alive) {
        unit.facing = Math.atan2(target.x - unit.x, target.z - unit.z);
        unit.recoil = 1.0;
        this.spawnBeam(unit.x, 1.65, unit.z, target.x, 1.6, target.z, 0x38e6d0, 0.26, 0.45);
        this.callbacks.onShot?.('railgun', unit.x, 1.65, unit.z, 0x38e6d0);

        if (target.telegraph) {
          this.interruptUnit(target, unit, 'INTERCEPTED!');
        } else {
          this.applyDamage(unit, target, 65, unit.x, unit.z, true, false);
        }
      }
      this.emitCutIn(unit, 'INTERCEPT RAIL', 'AEGIS WALL DEPLOYED');
      this.emitRadio(unit, 'Stay behind me — Aegis Wall up and firing disruptor rail!', false, true);
    } else if (q.specId === 'starfall_emp') {
      // Launch 3 high-arcing EMP Starfall shells onto target zone!
      unit.facing = Math.atan2(q.targetX - unit.x, q.targetZ - unit.z);
      unit.recoil = 1.0;
      const offsets: Vec2[] = [
        { x: 0, z: 0 },
        { x: -1.1, z: 0.7 },
        { x: 1.1, z: -0.7 },
      ];
      for (const off of offsets) {
        this.projectiles.push({
          id: `p_${this.seq++}`,
          ownerId: unit.id,
          faction: 'ally',
          startX: unit.x,
          startY: 2.1,
          startZ: unit.z,
          x: unit.x,
          y: 2.1,
          z: unit.z,
          targetX: q.targetX + off.x,
          targetY: 0.4,
          targetZ: q.targetZ + off.z,
          targetUnitId: null,
          progress: 0,
          duration: 0.85,
          arcHeight: 7.4,
          damage: 22,
          splashRadius: unit.ability.radius,
          color: 0xff6ca8,
          kind: 'emp_starfall',
        });
      }
      this.callbacks.onShot?.('mortar', unit.x, 2.1, unit.z, 0xff6ca8);
      this.spawnPopup(unit.x, 2.5, unit.z, 'STARFALL EMP!', 'interrupt');
      this.emitCutIn(unit, 'STARFALL EMP', 'SHIELD BREAKER SALVO');
      this.emitRadio(unit, 'Dropping Starfall EMP over the rooftops — shields down, hostiles stunned!', false, true);
    } else if (q.specId === 'grace_bloom') {
      // Simone's Grace Bloom: ground-targeted repair field (burst + HoT, no stacking).
      unit.facing = Math.atan2(q.targetX - unit.x, q.targetZ - unit.z);
      unit.recoil = 1.0;
      const radius = unit.ability.radius;
      const field: RepairFieldState = {
        id: `rf_${this.seq++}`,
        ownerId: unit.id,
        x: q.targetX,
        z: q.targetZ,
        radius,
        remaining: 3.0,
        duration: 3.0,
        healPerSec: 15,
      };
      this.repairFields.push(field);
      this.spawnShockwave(q.targetX, 0.25, q.targetZ, radius, 0xcdb4ff, 0.6);
      this.spawnPopup(q.targetX, 2.4, q.targetZ, 'GRACE BLOOM!', 'heal');
      // Immediate burst: +45 HP to every living ally inside (including Simone), capped at maxHp.
      for (const ally of this.getAllies()) {
        if (!ally.alive) continue;
        if (dist2D(q.targetX, q.targetZ, ally.x, ally.z) <= radius + ally.radius * 0.5) {
          const heal = Math.min(ally.maxHp - ally.hp, 45);
          if (heal > 0) {
            ally.hp += heal;
            this.spawnPopup(ally.x, 2.3, ally.z, `+${Math.round(heal)} HP`, 'heal');
          }
        }
      }
      this.emitCutIn(unit, 'GRACE BLOOM', 'NANITE FIELD ACTIVE');
      this.emitRadio(unit, "Leave it to Simone-sama! You're all under my protection!", false, true);
    }
  }

  private updateRepairFields(dt: number): void {
    // One heal per ally per tick across ALL fields: overlapping fields never stack.
    const healedThisTick = new Set<string>();
    for (let i = this.repairFields.length - 1; i >= 0; i--) {
      const field = this.repairFields[i];
      field.remaining = Math.max(0, field.remaining - dt);
      if (field.remaining <= 0) {
        this.repairFields.splice(i, 1);
        continue;
      }
      for (const ally of this.getAllies()) {
        if (!ally.alive || healedThisTick.has(ally.id)) continue;
        if (dist2D(field.x, field.z, ally.x, ally.z) > field.radius + ally.radius * 0.5) continue;
        healedThisTick.add(ally.id);
        const heal = Math.min(ally.maxHp - ally.hp, field.healPerSec * dt);
        if (heal > 0) ally.hp += heal;
      }
    }
  }

  private updateDash(unit: UnitState, dt: number): void {
    if (!unit.dashFrom || !unit.dashTo) return;
    unit.dashTimer = Math.max(0, unit.dashTimer - dt);
    const t = 1 - unit.dashTimer / 0.28;
    const ease = 1 - Math.pow(1 - t, 3);
    unit.x = unit.dashFrom.x + (unit.dashTo.x - unit.dashFrom.x) * ease;
    unit.z = unit.dashFrom.z + (unit.dashTo.z - unit.dashFrom.z) * ease;
    if (unit.dashTimer <= 0) {
      unit.dashFrom = null;
      unit.dashTo = null;
      this.spawnShockwave(unit.x, 0.2, unit.z, 2.6, 0x4fe6ff, 0.35);
      // Point-blank Core Breaker burst on arrival!
      const nearestEnemy = this.getEnemies()
        .filter((e) => e.alive && dist2D(unit.x, unit.z, e.x, e.z) <= 7.5)
        .sort((a, b) => dist2D(unit.x, unit.z, a.x, a.z) - dist2D(unit.x, unit.z, b.x, b.z))[0];
      if (nearestEnemy) {
        unit.facing = Math.atan2(nearestEnemy.x - unit.x, nearestEnemy.z - unit.z);
        this.spawnBeam(unit.x, 1.5, unit.z, nearestEnemy.x, 1.5, nearestEnemy.z, 0xffc64b, 0.18, 0.28);
        this.callbacks.onShot?.('autocannon', unit.x, 1.5, unit.z, 0xffc64b);
        this.applyDamage(unit, nearestEnemy, 56, unit.x, unit.z, false, true);
      }
    }
  }

  private updateAllyMovement(unit: UnitState, dt: number): void {
    let desiredVx = 0;
    let desiredVz = 0;
    if (unit.order.waypoints.length > 0) {
      const wp = unit.order.waypoints[0];
      const dx = wp.x - unit.x;
      const dz = wp.z - unit.z;
      const d = Math.hypot(dx, dz);
      if (d < 0.45) {
        unit.order.waypoints.shift();
        if (unit.order.waypoints.length === 0) {
          unit.order.moveTarget = null;
        }
      } else {
        const arriveSpd = Math.min(unit.speed, (d / 0.5) * unit.speed);
        desiredVx = (dx / d) * arriveSpd;
        desiredVz = (dz / d) * arriveSpd;
      }
    }
    this.applySteeringAndCollisions(unit, desiredVx, desiredVz, unit.speed, dt);
  }

  private updateEnemyBehavior(unit: UnitState, dt: number): void {
    // 1. If currently charging a telegraph, advance it!
    if (unit.telegraph) {
      const tg = unit.telegraph;
      tg.elapsed += dt;

      // Sniper lock tracks its target smoothly UNTIL final 0.55s lock-in, unless LOS is broken by high cover!
      if (tg.kind === 'sniper_lock' && tg.targetUnitId) {
        const tgt = this.getUnit(tg.targetUnitId);
        if (!tgt || !tgt.alive) {
          unit.telegraph = null;
          return;
        }
        tg.originX = unit.x;
        tg.originZ = unit.z;
        if (tg.duration - tg.elapsed > 0.5) {
          tg.targetX = tgt.x;
          tg.targetZ = tgt.z;
          tg.angle = Math.atan2(tgt.x - unit.x, tgt.z - unit.z);
          unit.facing = tg.angle;
        }
        // Check if target broke LOS behind high cover!
        if (!this.hasLineOfSightPoints(unit.x, unit.z, tgt.x, tgt.z)) {
          unit.telegraph = null;
          unit.specialCooldown = 4.2;
          this.metrics.telegraphsDodged++;
          this.spawnPopup(tgt.x, 2.5, tgt.z, 'LOS BROKEN!', 'cover');
          return;
        }
      }

      // Goliath's Siege Beam locks facing completely while charging (so flanking behind it is ALWAYS readable & fair!)
      if (tg.kind === 'siege_beam') {
        unit.facing = tg.angle;
        unit.vx = 0;
        unit.vz = 0;
      }

      if (tg.elapsed >= tg.duration) {
        this.resolveTelegraph(unit, tg);
        unit.telegraph = null;
      }
      return;
    }

    // 2. Movement & Positioning per enemy archetype
    const target = this.findBestTarget(unit);
    unit.currentTargetId = target ? target.id : null;
    if (!target) return;

    let desiredVx = 0;
    let desiredVz = 0;
    const d = dist2D(unit.x, unit.z, target.x, target.z);

    if (unit.role === 'goliath') {
      // Advances deliberately down main highway toward z = -2.2 while keeping frontal shield toward center threat
      const anchorZ = -2.4;
      if (unit.z < anchorZ - 0.5) {
        const gx = clamp(target.x * 0.35, -2.5, 4.0);
        const dx = gx - unit.x;
        const dz = anchorZ - unit.z;
        const len = Math.hypot(dx, dz) || 1;
        desiredVx = (dx / len) * unit.speed;
        desiredVz = (dz / len) * unit.speed;
      }
      // Deliberate slow turn rate so flanking stays super rewarding!
      const desiredFacing = Math.atan2(target.x - unit.x, target.z - unit.z);
      unit.facing = angleLerp(unit.facing, desiredFacing, dt * 0.72);
    } else if (unit.role === 'mantis') {
      // Stalks west alley to pressure Mika/flankers
      const desiredFacing = Math.atan2(target.x - unit.x, target.z - unit.z);
      unit.facing = angleLerp(unit.facing, desiredFacing, dt * 5.2);
      if (d > 6.5) {
        const gx = unit.z < -2 ? -11.5 : target.x;
        const gz = unit.z < -2 ? 1.5 : target.z;
        const dx = gx - unit.x;
        const dz = gz - unit.z;
        const len = Math.hypot(dx, dz) || 1;
        desiredVx = (dx / len) * unit.speed;
        desiredVz = (dz / len) * unit.speed;
      }
    } else {
      // Weavers hover along the north ridge with gentle lateral drift
      const desiredFacing = Math.atan2(target.x - unit.x, target.z - unit.z);
      unit.facing = angleLerp(unit.facing, desiredFacing, dt * 4.5);
      const isSniper = unit.id === 'enemy_weaver_sniper';
      const baseX = isSniper ? 10.6 : -4.2;
      const gx = baseX + Math.sin(this.metrics.elapsedSec * 0.65 + (isSniper ? 0 : 2)) * 2.4;
      const gz = isSniper ? -9.0 : -10.2;
      if (dist2D(unit.x, unit.z, gx, gz) > 0.7) {
        const dx = gx - unit.x;
        const dz = gz - unit.z;
        const len = Math.hypot(dx, dz) || 1;
        desiredVx = (dx / len) * unit.speed;
        desiredVz = (dz / len) * unit.speed;
      }
    }

    this.applySteeringAndCollisions(unit, desiredVx, desiredVz, unit.speed, dt);

    // 3. Signature Telegraph Trigger (the core tactical loop!)
    unit.specialCooldown -= dt;
    if (unit.specialCooldown <= 0) {
      if (this.tryStartEnemyTelegraph(unit, target)) {
        return;
      }
    }

    // 4. Slow deliberate baseline weapon fire between telegraphs
    this.updateStandardCombat(unit, dt);
  }

  private tryStartEnemyTelegraph(unit: UnitState, primaryTarget: UnitState): boolean {
    if (unit.role === 'goliath' && unit.shieldDownTimer <= 0) {
      // Lock onto Kurumi (or closest ally) and project the massive crimson Siege Beam corridor!
      const kurumi = this.getUnit('ally_kurumi');
      const tgt = kurumi && kurumi.alive ? kurumi : primaryTarget;
      const angle = Math.atan2(tgt.x - unit.x, tgt.z - unit.z);
      unit.facing = angle;
      const tg: TelegraphState = {
        id: `tg_${this.seq++}`,
        ownerId: unit.id,
        kind: 'siege_beam',
        originX: unit.x,
        originZ: unit.z,
        targetX: unit.x + Math.sin(angle) * 22,
        targetZ: unit.z + Math.cos(angle) * 22,
        targetUnitId: tgt.id,
        angle,
        width: 3.6,
        length: 22,
        radius: 0,
        elapsed: 0,
        duration: 3.3,
        damage: 130,
        shattersCover: true,
      };
      unit.telegraph = tg;
      unit.specialCooldown = 8.5;
      this.callbacks.onTelegraphStart?.(tg);
      if (!this.announcedSiege) {
        this.announcedSiege = true;
        const kurumiUnit = this.getUnit('ally_kurumi');
        if (kurumiUnit && kurumiUnit.alive) {
          this.emitRadio(
            kurumiUnit,
            'Goliath locked its beam right down the avenue! Hit SPACE — Ren, dash behind its core to shatter it!',
            true,
            true
          );
        }
      }
      return true;
    }

    if (unit.role === 'mantis') {
      // Pressure the support (Simone) first, then Manami, else nearest ally within 15m for telegraphed Pounce!
      const simone = this.getUnit('ally_simone');
      const manami = this.getUnit('ally_manami');
      const tgt =
        simone && simone.alive && dist2D(unit.x, unit.z, simone.x, simone.z) <= 15
          ? simone
          : manami && manami.alive && dist2D(unit.x, unit.z, manami.x, manami.z) <= 15
            ? manami
            : primaryTarget;
      if (dist2D(unit.x, unit.z, tgt.x, tgt.z) > 15) return false;
      const tg: TelegraphState = {
        id: `tg_${this.seq++}`,
        ownerId: unit.id,
        kind: 'pounce',
        originX: unit.x,
        originZ: unit.z,
        targetX: tgt.x,
        targetZ: tgt.z,
        targetUnitId: tgt.id,
        angle: Math.atan2(tgt.x - unit.x, tgt.z - unit.z),
        width: 0,
        length: 0,
        radius: 3.2,
        elapsed: 0,
        duration: 2.35,
        damage: 85,
        shattersCover: false,
      };
      unit.telegraph = tg;
      unit.specialCooldown = 7.5;
      this.callbacks.onTelegraphStart?.(tg);
      this.emitRadio(tgt, `Mantis locking pounce on me! Dodging the circle or need an Interrupt!`);
      return true;
    }

    if (unit.role === 'weaver') {
      if (unit.id === 'enemy_weaver_sniper') {
        // Sniper Lock on an ally with clear LOS!
        const candidates = this.getAllies().filter(
          (a) => a.alive && this.hasLineOfSightPoints(unit.x, unit.z, a.x, a.z)
        );
        if (candidates.length === 0) return false;
        const tgt = candidates.sort((a, b) => a.hp - b.hp)[0];
        const tg: TelegraphState = {
          id: `tg_${this.seq++}`,
          ownerId: unit.id,
          kind: 'sniper_lock',
          originX: unit.x,
          originZ: unit.z,
          targetX: tgt.x,
          targetZ: tgt.z,
          targetUnitId: tgt.id,
          angle: Math.atan2(tgt.x - unit.x, tgt.z - unit.z),
          width: 0.4,
          length: 26,
          radius: 0,
          elapsed: 0,
          duration: 2.85,
          damage: 95,
          shattersCover: false,
        };
        unit.telegraph = tg;
        unit.specialCooldown = 7.2;
        this.callbacks.onTelegraphStart?.(tg);
        return true;
      } else {
        // Mortar Ring on an ally sitting in cover (flushes campers!)
        const inCoverAllies = this.getAllies().filter((a) => a.alive && a.inCover);
        const tgt = inCoverAllies.length > 0 ? inCoverAllies[0] : primaryTarget;
        const tg: TelegraphState = {
          id: `tg_${this.seq++}`,
          ownerId: unit.id,
          kind: 'mortar_ring',
          originX: unit.x,
          originZ: unit.z,
          targetX: tgt.x,
          targetZ: tgt.z,
          targetUnitId: tgt.id,
          angle: 0,
          width: 0,
          length: 0,
          radius: 3.5,
          elapsed: 0,
          duration: 2.55,
          damage: 78,
          shattersCover: false,
        };
        unit.telegraph = tg;
        unit.specialCooldown = 6.8;
        this.callbacks.onTelegraphStart?.(tg);
        return true;
      }
    }
    return false;
  }

  private resolveTelegraph(owner: UnitState, tg: TelegraphState): void {
    if (tg.kind === 'siege_beam') {
      const endX = tg.originX + Math.sin(tg.angle) * tg.length;
      const endZ = tg.originZ + Math.cos(tg.angle) * tg.length;
      this.spawnBeam(tg.originX, 1.85, tg.originZ, endX, 1.4, endZ, 0xff3ca6, 1.05, 0.55);
      this.callbacks.onExplosion?.(endX * 0.5 + tg.originX * 0.5, 1.5, endZ * 0.5 + tg.originZ * 0.5, 0xff3ca6, true);
      this.callbacks.onHitstop?.(0.055, 0.48);

      // Shatter any destructible cover barricades inside the beam corridor!
      for (const obs of this.obstacles) {
        if (!obs.destructible || obs.destroyed) continue;
        if (pointInCorridor(obs.x, obs.z, tg.originX, tg.originZ, tg.angle, tg.width * 0.5 + obs.width * 0.35, tg.length)) {
          obs.destroyed = true;
          this.coverSpots = buildCoverSpots(this.obstacles);
          this.spawnShockwave(obs.x, 0.4, obs.z, 4.0, 0xff8a47, 0.5);
          this.spawnPopup(obs.x, 2.2, obs.z, 'COVER SHATTERED!', 'danger');
          this.callbacks.onCoverDestroyed?.(obs);
        }
      }

      let hitAny = false;
      for (const ally of this.getAllies()) {
        if (!ally.alive || ally.dashTimer > 0) continue;
        if (pointInCorridor(ally.x, ally.z, tg.originX, tg.originZ, tg.angle, tg.width * 0.5 + ally.radius * 0.5, tg.length)) {
          hitAny = true;
          const mult = ally.role === 'guardian' && ally.aegisWallTimer > 0 ? 0.35 : 1.0;
          const dmg = Math.round(tg.damage * mult);
          if (mult < 1) {
            this.metrics.damageBlockedByAegis += tg.damage - dmg;
            this.spawnPopup(ally.x, 2.5, ally.z, `AEGIS HELD! -${dmg}`, 'cover');
          } else {
            this.spawnPopup(ally.x, 2.5, ally.z, `SIEGE HIT! -${dmg}`, 'danger');
          }
          this.damageUnitDirect(ally, dmg);
        }
      }
      if (!hitAny) {
        this.metrics.telegraphsDodged++;
      }
    } else if (tg.kind === 'pounce') {
      // Leap Mantis to landing ring!
      const safe = this.pushOutOfObstacles(tg.targetX, tg.targetZ, owner.radius + 0.1);
      owner.x = safe.x;
      owner.z = safe.z;
      this.spawnShockwave(owner.x, 0.2, owner.z, tg.radius, 0xff4275, 0.45);
      this.callbacks.onExplosion?.(owner.x, 0.9, owner.z, 0xff4275, true);

      let hitAny = false;
      for (const ally of this.getAllies()) {
        if (!ally.alive || ally.dashTimer > 0) continue;
        if (dist2D(ally.x, ally.z, tg.targetX, tg.targetZ) <= tg.radius + ally.radius * 0.5) {
          hitAny = true;
          this.damageUnitDirect(ally, tg.damage);
          this.spawnPopup(ally.x, 2.4, ally.z, `SLASH! -${tg.damage}`, 'danger');
        }
      }
      if (!hitAny) {
        this.metrics.telegraphsDodged++;
        owner.exposedTimer = 3.0; // Whiffed pounce exposes Mantis!
        this.spawnPopup(owner.x, 2.6, owner.z, 'WHIFFED · EXPOSED!', 'crit');
      }
    } else if (tg.kind === 'sniper_lock') {
      const tgt = this.getUnit(tg.targetUnitId);
      const tx = tgt && tgt.alive ? tgt.x : tg.targetX;
      const tz = tgt && tgt.alive ? tgt.z : tg.targetZ;

      // Check if Kurumi's Aegis Wall intercepts the beam line!
      const kurumi = this.getUnit('ally_kurumi');
      if (
        kurumi &&
        kurumi.alive &&
        kurumi.aegisWallTimer > 0 &&
        tgt &&
        tgt.id !== kurumi.id &&
        pointToSegmentDist(kurumi.x, kurumi.z, tg.originX, tg.originZ, tx, tz) <= 2.9
      ) {
        this.spawnBeam(tg.originX, 2.1, tg.originZ, kurumi.x, 1.5, kurumi.z, 0xd06bff, 0.22, 0.4);
        this.spawnShockwave(kurumi.x, 1.3, kurumi.z, 2.4, 0x38e6d0, 0.4);
        this.callbacks.onRicochet?.(kurumi.x, 1.5, kurumi.z);
        this.metrics.damageBlockedByAegis += tg.damage;
        this.metrics.telegraphsDodged++;
        this.spawnPopup(kurumi.x, 2.6, kurumi.z, 'BLOCKED BY AEGIS!', 'cover');
        return;
      }

      this.spawnBeam(tg.originX, 2.1, tg.originZ, tx, 1.4, tz, 0xd06bff, 0.24, 0.42);
      this.callbacks.onShot?.('alien', tg.originX, 2.1, tg.originZ, 0xd06bff);

      if (tgt && tgt.alive && tgt.dashTimer <= 0 && this.hasLineOfSightPoints(tg.originX, tg.originZ, tgt.x, tgt.z)) {
        const mult = tgt.role === 'guardian' && tgt.aegisWallTimer > 0 ? 0.25 : 1.0;
        const dmg = Math.round(tg.damage * mult);
        this.damageUnitDirect(tgt, dmg);
        this.spawnPopup(tgt.x, 2.5, tgt.z, mult < 1 ? `AEGIS -${dmg}` : `SNIPED! -${dmg}`, mult < 1 ? 'cover' : 'danger');
      } else {
        this.metrics.telegraphsDodged++;
      }
    } else if (tg.kind === 'mortar_ring') {
      this.spawnShockwave(tg.targetX, 0.25, tg.targetZ, tg.radius, 0xff7a45, 0.45);
      this.callbacks.onExplosion?.(tg.targetX, 0.8, tg.targetZ, 0xff7a45, true);
      let hitAny = false;
      for (const ally of this.getAllies()) {
        if (!ally.alive || ally.dashTimer > 0) continue;
        if (dist2D(ally.x, ally.z, tg.targetX, tg.targetZ) <= tg.radius + ally.radius * 0.4) {
          hitAny = true;
          this.damageUnitDirect(ally, tg.damage);
          this.spawnPopup(ally.x, 2.4, ally.z, `BLAST! -${tg.damage}`, 'danger');
        }
      }
      if (!hitAny) {
        this.metrics.telegraphsDodged++;
        this.spawnPopup(tg.targetX, 2.1, tg.targetZ, 'DODGED!', 'cover');
      }
    }
  }

  private interruptUnit(victim: UnitState, _attacker: UnitState, label: string): void {
    victim.telegraph = null;
    victim.stunTimer = Math.max(victim.stunTimer, 3.5);
    victim.exposedTimer = Math.max(victim.exposedTimer, 4.5);
    if (victim.role === 'goliath') {
      victim.shieldDownTimer = Math.max(victim.shieldDownTimer, 4.8);
      this.metrics.coreShatters++;
    }
    this.metrics.interrupts++;
    this.spawnShockwave(victim.x, 1.3, victim.z, 3.8, 0xffd24c, 0.55);
    this.spawnPopup(victim.x, 3.0, victim.z, `${label} STUNNED!`, 'interrupt');
    this.callbacks.onInterrupt?.(victim.x, 1.6, victim.z);
    this.callbacks.onHitstop?.(0.065, 0.42);
  }

  private updateStandardCombat(unit: UnitState, dt: number): void {
    const target = this.findBestTarget(unit);
    unit.currentTargetId = target ? target.id : null;
    if (!target) return;

    if (unit.faction === 'ally') {
      const desiredFacing = Math.atan2(target.x - unit.x, target.z - unit.z);
      unit.facing = angleLerp(unit.facing, desiredFacing, dt * 6.5);
    }

    const d = dist2D(unit.x, unit.z, target.x, target.z);
    const inRange = d <= unit.weapon.range;
    const hasLos = unit.weapon.arcHeight > 0 || this.hasLineOfSightPoints(unit.x, unit.z, target.x, target.z);

    if (unit.burstRemaining > 0) {
      unit.burstTimer -= dt;
      if (unit.burstTimer <= 0) {
        this.spawnWeaponShot(unit, target);
        unit.burstRemaining--;
        unit.burstTimer = unit.weapon.burstGap;
      }
      return;
    }

    unit.fireCooldown = Math.max(0, unit.fireCooldown - dt);
    if (unit.fireCooldown <= 0 && inRange && hasLos) {
      this.spawnWeaponShot(unit, target);
      unit.burstRemaining = Math.max(0, unit.weapon.burstCount - 1);
      unit.burstTimer = unit.weapon.burstGap;
      unit.fireCooldown = unit.weapon.fireInterval;
    }
  }

  private spawnWeaponShot(owner: UnitState, target: UnitState): void {
    owner.recoil = 1.0;
    const startY = owner.role === 'weaver' ? 2.2 : owner.role === 'goliath' ? 2.0 : 1.55;
    const targetY = target.role === 'weaver' ? 2.1 : 1.35;
    const dist = Math.max(1.5, dist2D(owner.x, owner.z, target.x, target.z));
    const duration = clamp(dist / owner.weapon.projectileSpeed, 0.11, 1.25);

    const kind: ProjectileState['kind'] =
      owner.faction === 'enemy'
        ? 'plasma'
        : owner.role === 'guardian'
          ? 'rail'
          : owner.role === 'ranged'
            ? 'mortar'
            : owner.role === 'support'
              ? 'crescent'
              : 'bullet';

    if (kind === 'rail') {
      // Instant lingering cyan rail trail for Sora's punchy magnetic railgun!
      this.spawnBeam(owner.x, startY, owner.z, target.x, targetY, target.z, 0x54f0ff, 0.14, 0.24);
    }

    this.projectiles.push({
      id: `p_${this.seq++}`,
      ownerId: owner.id,
      faction: owner.faction,
      startX: owner.x + Math.sin(owner.facing) * 0.85,
      startY,
      startZ: owner.z + Math.cos(owner.facing) * 0.85,
      x: owner.x,
      y: startY,
      z: owner.z,
      targetX: target.x,
      targetY,
      targetZ: target.z,
      targetUnitId: target.id,
      progress: 0,
      duration,
      arcHeight: owner.weapon.arcHeight,
      damage: owner.weapon.damage,
      splashRadius: owner.weapon.splashRadius,
      color: owner.weapon.color,
      kind,
    });

    const soundKind =
      owner.faction === 'enemy'
        ? 'alien'
        : owner.role === 'guardian'
          ? 'railgun'
          : owner.role === 'ranged'
            ? 'mortar'
            : 'autocannon';
    this.callbacks.onShot?.(soundKind, owner.x, startY, owner.z, owner.weapon.color);
  }

  private updateProjectiles(dt: number): void {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.progress += dt / p.duration;

      if ((p.kind === 'bullet' || p.kind === 'rail' || p.kind === 'plasma' || p.kind === 'crescent') && p.targetUnitId) {
        const tgt = this.getUnit(p.targetUnitId);
        if (tgt && tgt.alive) {
          p.targetX = tgt.x;
          p.targetZ = tgt.z;
        }
      }

      const u = clamp(p.progress, 0, 1);
      p.x = p.startX + (p.targetX - p.startX) * u;
      p.z = p.startZ + (p.targetZ - p.startZ) * u;
      p.y = p.startY + (p.targetY - p.startY) * u + (p.arcHeight > 0 ? Math.sin(u * Math.PI) * p.arcHeight : 0);

      if (p.progress >= 1) {
        this.resolveProjectileImpact(p);
        this.projectiles.splice(i, 1);
      }
    }
  }

  private resolveProjectileImpact(p: ProjectileState): void {
    const owner = this.getUnit(p.ownerId);

    if (p.kind === 'emp_starfall') {
      this.spawnShockwave(p.targetX, 0.25, p.targetZ, p.splashRadius, 0x4fe6ff, 0.55);
      this.callbacks.onExplosion?.(p.targetX, 0.8, p.targetZ, 0x4fe6ff, true);
      this.callbacks.onHitstop?.(0.045, 0.28);

      // Shatter enemy shields + stun + expose enemies in EMP radius
      for (const e of this.getEnemies()) {
        if (!e.alive) continue;
        if (dist2D(p.targetX, p.targetZ, e.x, e.z) <= p.splashRadius + e.radius) {
          e.stunTimer = Math.max(e.stunTimer, 2.8);
          e.exposedTimer = Math.max(e.exposedTimer, 5.5);
          if (e.role === 'goliath' && e.shieldDownTimer <= 0) {
            e.shieldDownTimer = 5.5;
            e.telegraph = null;
            this.metrics.coreShatters++;
            this.spawnPopup(e.x, 3.0, e.z, 'SHIELD SHATTERED!', 'interrupt');
          } else if (e.telegraph) {
            this.interruptUnit(e, owner!, 'EMP INTERRUPT!');
          } else {
            this.spawnPopup(e.x, 2.4, e.z, 'EMP STUN!', 'interrupt');
          }
          this.damageUnitDirect(e, Math.round(p.damage));
        }
      }
      // Healing was transferred to Simone's Grace Bloom — Starfall EMP is purely offensive.
      return;
    }

    const foes = this.units.filter((u) => u.alive && u.faction !== p.faction);
    const hits: UnitState[] = [];
    if (p.splashRadius > 0) {
      for (const f of foes) {
        if (dist2D(p.targetX, p.targetZ, f.x, f.z) <= p.splashRadius + f.radius) hits.push(f);
      }
      this.spawnShockwave(p.targetX, 0.2, p.targetZ, p.splashRadius, p.color, 0.35);
    } else if (p.targetUnitId) {
      const direct = this.getUnit(p.targetUnitId);
      if (direct && direct.alive && direct.dashTimer <= 0 && dist2D(p.targetX, p.targetZ, direct.x, direct.z) <= direct.radius + 1.9) {
        hits.push(direct);
      }
    }

    this.callbacks.onExplosion?.(p.targetX, p.targetY, p.targetZ, p.color, p.kind === 'mortar' || p.kind === 'rail');

    for (const victim of hits) {
      if (owner) {
        this.applyDamage(owner, victim, p.damage, p.startX, p.startZ, false, false);
      } else {
        this.damageUnitDirect(victim, p.damage);
      }
    }
  }

  private applyDamage(
    attacker: UnitState,
    victim: UnitState,
    baseDamage: number,
    fromX: number,
    fromZ: number,
    ignoreShield: boolean,
    isCoreBreaker: boolean
  ): void {
    const rel = this.evaluateAttackRelation(attacker, victim, fromX, fromZ);

    if (rel.isRicochet && !ignoreShield) {
      this.metrics.shieldRicochets++;
      this.callbacks.onRicochet?.(victim.x, 1.7, victim.z);
      this.spawnPopup(victim.x, 2.4, victim.z, 'RICOCHET!', 'ricochet');
      if (!this.announcedRicochet && attacker.faction === 'ally') {
        this.announcedRicochet = true;
        const manami = this.getUnit('ally_manami');
        if (manami && manami.alive) {
          this.emitRadio(
            manami,
            'That front shield is solid — flank its back core with Ren or let me crack it with Starfall EMP.',
            true
          );
        }
      }
      return;
    }

    const mult = ignoreShield ? Math.max(1, rel.multiplier) : rel.multiplier;
    const dmg = Math.max(4, Math.round(baseDamage * mult));
    this.damageUnitDirect(victim, dmg);

    // Core Shatter mechanic: hitting Goliath's rear core while it charges Siege Beam OR with Ren's Core Breaker!
    if (
      victim.role === 'goliath' &&
      rel.isBackstab &&
      (victim.telegraph !== null || (isCoreBreaker && victim.shieldDownTimer <= 0))
    ) {
      victim.telegraph = null;
      victim.shieldDownTimer = 5.0;
      victim.stunTimer = Math.max(victim.stunTimer, 3.0);
      victim.exposedTimer = Math.max(victim.exposedTimer, 5.0);
      this.metrics.coreShatters++;
      this.spawnShockwave(victim.x, 1.4, victim.z, 4.4, 0xffd24c, 0.55);
      this.spawnPopup(victim.x, 3.1, victim.z, `CORE SHATTER! ${dmg}`, 'crit');
      this.callbacks.onCrit?.(victim.x, 1.7, victim.z, true);
      this.callbacks.onHitstop?.(0.07, 0.45);
      if (attacker.faction === 'ally') {
        this.emitCutIn(attacker, 'CORE SHATTER!', 'GOLIATH SHIELD OFFLINE');
      }
      this.emitRadio(attacker, 'Core shattered! Goliath shield is down — focus fire now!', true, true);
      return;
    }

    if (rel.isBackstab && victim.faction === 'enemy') {
      this.spawnPopup(victim.x, 2.6, victim.z, `CRIT ${dmg}!`, 'crit');
      this.callbacks.onCrit?.(victim.x, 1.6, victim.z, false);
    } else if (rel.isCovered) {
      this.metrics.coverSaves++;
      this.spawnPopup(victim.x, 2.1, victim.z, `${dmg} COVER`, 'cover');
    } else if (dmg >= 40) {
      this.spawnPopup(victim.x, 2.2, victim.z, `${dmg}`, victim.faction === 'ally' ? 'danger' : 'normal');
    }
  }

  private damageUnitDirect(victim: UnitState, dmg: number): void {
    victim.hp = Math.max(0, victim.hp - dmg);
    victim.hitFlash = 1.0;
    if (victim.hp <= 0 && victim.alive) {
      victim.alive = false;
      victim.telegraph = null;
      this.spawnShockwave(victim.x, 1.2, victim.z, 4.5, 0xff8a47, 0.6);
      this.callbacks.onExplosion?.(victim.x, 1.4, victim.z, 0xff8a47, true);
      this.callbacks.onHitstop?.(0.06, 0.42);
      this.spawnPopup(victim.x, 2.9, victim.z, `${victim.name} DESTROYED`, 'crit');
      if (victim.faction === 'enemy') {
        const speaker = this.getAllies().find((a) => a.alive);
        if (speaker) {
          this.emitRadio(
            speaker,
            victim.role === 'goliath'
              ? 'Goliath is down! Sweep the remaining hostiles!'
              : `${victim.name} neutralized! Keep moving!`,
            victim.role === 'goliath'
          );
        }
      }
    }
  }

  private applySteeringAndCollisions(
    unit: UnitState,
    desiredVx: number,
    desiredVz: number,
    maxSpeed: number,
    dt: number
  ): void {
    let sepX = 0;
    let sepZ = 0;
    for (const other of this.units) {
      if (other === unit || !other.alive) continue;
      const dx = unit.x - other.x;
      const dz = unit.z - other.z;
      const d = Math.hypot(dx, dz);
      const minSep = unit.radius + other.radius + 0.55;
      if (d > 0.001 && d < minSep) {
        const push = ((minSep - d) / minSep) * 7.5;
        sepX += (dx / d) * push;
        sepZ += (dz / d) * push;
      }
    }

    const blend = clamp(dt * 9, 0, 1);
    unit.vx += (desiredVx + sepX - unit.vx) * blend;
    unit.vz += (desiredVz + sepZ - unit.vz) * blend;

    const spd = Math.hypot(unit.vx, unit.vz);
    if (spd > maxSpeed * 1.15) {
      unit.vx = (unit.vx / spd) * maxSpeed * 1.15;
      unit.vz = (unit.vz / spd) * maxSpeed * 1.15;
    }

    const nx = clamp(unit.x + unit.vx * dt, -ARENA_HALF_W + 1.2, ARENA_HALF_W - 1.2);
    const nz = clamp(unit.z + unit.vz * dt, -ARENA_HALF_D + 1.2, ARENA_HALF_D - 1.2);
    const pushed = this.pushOutOfObstacles(nx, nz, unit.radius);
    unit.x = pushed.x;
    unit.z = pushed.z;

    if (spd > 0.45) {
      unit.walkPhase += spd * dt * 2.1;
    }
  }

  private pushOutOfObstacles(x: number, z: number, radius: number): Vec2 {
    let rx = x;
    let rz = z;
    for (const obs of this.obstacles) {
      if (obs.destroyed) continue;
      const halfW = obs.width * 0.5 + radius;
      const halfD = obs.depth * 0.5 + radius;
      const dx = rx - obs.x;
      const dz = rz - obs.z;
      if (Math.abs(dx) < halfW && Math.abs(dz) < halfD) {
        const penX = halfW - Math.abs(dx);
        const penZ = halfD - Math.abs(dz);
        if (penX < penZ) rx += dx >= 0 ? penX : -penX;
        else rz += dz >= 0 ? penZ : -penZ;
      }
    }
    return { x: rx, z: rz };
  }

  private updateUnitCoverStatus(unit: UnitState): void {
    if (unit.role === 'goliath' || unit.role === 'weaver') {
      unit.inCover = false;
      unit.coverType = 'none';
      return;
    }
    let best: CoverSpot | null = null;
    let bestD = 1.65;
    for (const spot of this.coverSpots) {
      const d = dist2D(unit.x, unit.z, spot.x, spot.z);
      if (d < bestD) {
        bestD = d;
        best = spot;
      }
    }
    if (best) {
      unit.inCover = true;
      unit.coverType = best.coverType;
      unit.coverNormalX = best.normalX;
      unit.coverNormalZ = best.normalZ;
    } else {
      unit.inCover = false;
      unit.coverType = 'none';
    }
  }

  private findBestTarget(unit: UnitState): UnitState | null {
    if (unit.faction === 'ally' && unit.order.focusTargetId) {
      const f = this.getUnit(unit.order.focusTargetId);
      if (f && f.alive) return f;
      unit.order.focusTargetId = null;
    }

    const foes = this.units.filter((u) => u.alive && u.faction !== unit.faction);
    if (foes.length === 0) return null;

    let best: UnitState | null = null;
    let bestScore = -Infinity;
    for (const foe of foes) {
      const d = dist2D(unit.x, unit.z, foe.x, foe.z);
      const los = unit.weapon.arcHeight > 0 || this.hasLineOfSightPoints(unit.x, unit.z, foe.x, foe.z);
      let score = -d;
      if (d <= unit.weapon.range) score += 20;
      if (los) score += 16;
      if (unit.role === 'goliath' && foe.role === 'guardian') score += 12;
      if (unit.faction === 'ally') {
        const rel = this.evaluateAttackRelation(unit, foe);
        if (rel.isBackstab) score += 18;
        if (rel.isRicochet) score -= 22; // Allies smartly prefer non-ricochet targets unless explicitly focused!
      }
      if (score > bestScore) {
        bestScore = score;
        best = foe;
      }
    }
    return best;
  }

  private spawnBeam(
    x1: number,
    y1: number,
    z1: number,
    x2: number,
    y2: number,
    z2: number,
    color: number,
    width: number,
    maxAge: number
  ): void {
    this.beams.push({ id: `bm_${this.seq++}`, x1, y1, z1, x2, y2, z2, color, width, age: 0, maxAge });
  }

  private spawnShockwave(x: number, y: number, z: number, maxRadius: number, color: number, maxAge: number): void {
    this.shockwaves.push({ id: `sw_${this.seq++}`, x, y, z, maxRadius, color, age: 0, maxAge });
  }

  private spawnPopup(x: number, y: number, z: number, text: string, kind: FloatingPopup['kind']): void {
    this.popups.push({
      id: `pop_${this.seq++}`,
      x,
      y,
      z,
      text,
      kind,
      age: 0,
      maxAge: kind === 'crit' || kind === 'interrupt' ? 1.35 : 0.95,
    });
  }

  public emitCutIn(unit: UnitState, skillLabel: string, subLabel: string): void {
    const portraitUrl = unit.actionPortraitUrl || unit.portraitUrl;
    if (!portraitUrl) return;
    this.callbacks.onCutIn?.({
      unitId: unit.id,
      pilotName: unit.pilotName,
      callsign: unit.name,
      skillLabel,
      subLabel,
      portraitUrl,
      accentHex: unit.accentHex,
    });
  }

  public emitRadio(unit: UnitState, text: string, force = false, intense = false): void {
    if (!force && this.radioCooldown > 0) return;
    this.radioCooldown = 4.6;
    this.callbacks.onRadio?.({
      pilotName: unit.pilotName,
      callsign: unit.name,
      portraitUrl: intense && unit.actionPortraitUrl ? unit.actionPortraitUrl : unit.portraitUrl,
      accentHex: unit.accentHex,
      text,
      duration: 4.6,
    });
  }

  public computeRank(): 'S' | 'A' | 'B' | 'C' {
    const aliveAllies = this.getAllies().filter((u) => u.alive).length;
    const stylePoints =
      this.metrics.coreShatters * 2 + this.metrics.interrupts * 2 + this.metrics.telegraphsDodged;
    if (aliveAllies === 4 && stylePoints >= 3) return 'S';
    if (aliveAllies >= 2 && stylePoints >= 1) return 'A';
    if (aliveAllies >= 1) return 'B';
    return 'C';
  }

  public getSnapshot(): SimSnapshot {
    return {
      phase: this.phase,
      selectedUnitId: this.selectedUnitId,
      targetingAbilityForUnitId: this.targetingAbilityForUnitId,
      aliveAllies: this.getAllies().filter((u) => u.alive).length,
      aliveEnemies: this.getEnemies().filter((u) => u.alive).length,
      totalEnemies: this.getEnemies().length,
      activeTelegraphs: this.getActiveTelegraphs().map((t) => ({
        ownerId: t.ownerId,
        kind: t.kind,
        progress: Number((t.elapsed / t.duration).toFixed(2)),
        targetX: Number(t.targetX.toFixed(2)),
        targetZ: Number(t.targetZ.toFixed(2)),
      })),
      metrics: { ...this.metrics },
      rank: this.computeRank(),
      repairFields: this.repairFields.map((f) => ({
        id: f.id,
        x: Number(f.x.toFixed(2)),
        z: Number(f.z.toFixed(2)),
        radius: f.radius,
        remaining: Number(f.remaining.toFixed(2)),
      })),
      units: this.units.map((u) => ({
        id: u.id,
        name: u.name,
        faction: u.faction,
        x: Number(u.x.toFixed(2)),
        z: Number(u.z.toFixed(2)),
        hp: Math.round(u.hp),
        maxHp: u.maxHp,
        alive: u.alive,
        inCover: u.inCover,
        stunned: u.stunTimer > 0,
        shieldDown: u.shieldDownTimer > 0,
        abilityReady: u.ability !== null && u.abilityCooldown <= 0,
        moveTarget: u.order.moveTarget
          ? { x: Number(u.order.moveTarget.x.toFixed(2)), z: Number(u.order.moveTarget.z.toFixed(2)) }
          : null,
        focusTargetId: u.order.focusTargetId,
        hasQueuedAbility: u.order.queuedAbility !== null,
      })),
    };
  }
}
