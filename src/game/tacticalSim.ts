import {
  ARENA_HALF_D,
  ARENA_HALF_W,
  COVER_OBSTACLES,
  buildCoverSpots,
  createInitialUnits,
} from './levelData';
import {
  CombatMetrics,
  CoverObstacle,
  CoverSpot,
  FloatingPopup,
  GamePhase,
  ProjectileState,
  RadioMessage,
  SimSnapshot,
  UnitState,
  Vec2,
} from './types';

export interface SimCallbacks {
  onShot?: (kind: 'autocannon' | 'railgun' | 'missile' | 'alien', x: number, y: number, z: number, color: number) => void;
  onExplosion?: (x: number, y: number, z: number, color: number, big: boolean) => void;
  onFlankCrit?: (x: number, y: number, z: number) => void;
  onShieldDeflect?: (x: number, y: number, z: number) => void;
  onRadio?: (msg: RadioMessage) => void;
  onOverdrive?: (unit: UnitState) => void;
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

export class TacticalSim {
  public phase: GamePhase = 'briefing';
  public units: UnitState[] = [];
  public obstacles: CoverObstacle[] = COVER_OBSTACLES;
  public coverSpots: CoverSpot[] = buildCoverSpots(COVER_OBSTACLES);
  public projectiles: ProjectileState[] = [];
  public popups: FloatingPopup[] = [];
  public selectedUnitId: string | null = 'ally_renji';
  public enemyTeamMode: 'press' | 'flank' | 'crossfire' = 'press';
  public metrics: CombatMetrics = this.emptyMetrics();

  private projSeq = 1;
  private popupSeq = 1;
  private teamModeTimer = 6.5;
  private radioCooldown = 0;
  private firedFlankHint = false;
  private firedShieldHint = false;
  private firedFirstFlankBark = false;
  private firedRepairBark = false;
  private callbacks: SimCallbacks;

  constructor(callbacks: SimCallbacks = {}) {
    this.callbacks = callbacks;
    this.reset('briefing');
  }

  private emptyMetrics(): CombatMetrics {
    return {
      elapsedSec: 0,
      pausesUsed: 0,
      ordersIssued: 0,
      flankCrits: 0,
      shieldedBlocks: 0,
      coverMitigations: 0,
      hpRepaired: 0,
      overdrivesUsed: 0,
    };
  }

  public reset(startPhase: GamePhase = 'live'): void {
    this.phase = startPhase;
    this.units = createInitialUnits();
    this.projectiles = [];
    this.popups = [];
    this.selectedUnitId = 'ally_renji';
    this.enemyTeamMode = 'press';
    this.teamModeTimer = 6.5;
    this.metrics = this.emptyMetrics();
    this.radioCooldown = 0;
    this.firedFlankHint = false;
    this.firedShieldHint = false;
    this.firedFirstFlankBark = false;
    this.firedRepairBark = false;

    // Initial smart deployment orders: Sora takes center barrier cover, Renji eyes west lane, Mika takes east barrier
    this.issueMoveOrder('ally_sora', 0, 6.2, false);
    this.issueMoveOrder('ally_renji', -7.8, 6.9, false);
    this.issueMoveOrder('ally_mika', 7.8, 6.3, false);
    this.metrics.ordersIssued = 0;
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

  public setPhase(next: GamePhase): void {
    if (this.phase === next) return;
    if (next === 'paused' && this.phase === 'live') {
      this.metrics.pausesUsed++;
    }
    this.phase = next;
  }

  public togglePause(): GamePhase {
    if (this.phase === 'live') {
      this.setPhase('paused');
    } else if (this.phase === 'paused') {
      this.setPhase('live');
    }
    return this.phase;
  }

  public selectUnit(unitId: string): UnitState | null {
    const unit = this.getUnit(unitId);
    if (!unit || unit.faction !== 'ally' || !unit.alive) return null;
    this.selectedUnitId = unit.id;
    return unit;
  }

  public findSnapCoverSpot(x: number, z: number, maxSnapDist = 2.4): CoverSpot | null {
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

  /**
   * Computes simple obstacle-avoiding waypoints so paths smoothly route around
   * the commuter bus, overpass pylon, and barriers.
   */
  public computeWaypoints(start: Vec2, goal: Vec2, radius: number): Vec2[] {
    const clampedGoal: Vec2 = {
      x: clamp(goal.x, -ARENA_HALF_W + 1.5, ARENA_HALF_W - 1.5),
      z: clamp(goal.z, -ARENA_HALF_D + 1.5, ARENA_HALF_D - 1.5),
    };
    const resolvedGoal = this.pushOutOfObstacles(clampedGoal.x, clampedGoal.z, radius + 0.25);

    // Check if straight segment hits any large obstacle
    let blocking: CoverObstacle | null = null;
    let nearestD = Infinity;
    for (const obs of this.obstacles) {
      if (segmentIntersectsRect(start.x, start.z, resolvedGoal.x, resolvedGoal.z, obs, radius * 0.75)) {
        const d = dist2D(start.x, start.z, obs.x, obs.z);
        if (d < nearestD) {
          nearestD = d;
          blocking = obs;
        }
      }
    }

    if (!blocking) {
      return [resolvedGoal];
    }

    const padX = blocking.width * 0.5 + radius + 0.9;
    const padZ = blocking.depth * 0.5 + radius + 0.9;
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
      const score = dist2D(start.x, start.z, c.x, c.z) + dist2D(c.x, c.z, resolvedGoal.x, resolvedGoal.z);
      if (score < bestScore) {
        bestScore = score;
        bestCorner = c;
      }
    }
    return [bestCorner, resolvedGoal];
  }

  public issueMoveOrder(unitId: string, worldX: number, worldZ: number, countMetric = true): boolean {
    const unit = this.getUnit(unitId);
    if (!unit || !unit.alive || unit.faction !== 'ally') return false;

    const snap = this.findSnapCoverSpot(worldX, worldZ, 2.35);
    const targetX = snap ? snap.x : worldX;
    const targetZ = snap ? snap.z : worldZ;
    const waypoints = this.computeWaypoints({ x: unit.x, z: unit.z }, { x: targetX, z: targetZ }, unit.radius);
    const finalPt = waypoints[waypoints.length - 1];

    unit.order = {
      type: 'move',
      moveTarget: finalPt,
      waypoints,
      focusTargetId: unit.order.focusTargetId,
      coverSpotId: snap ? snap.id : null,
    };
    unit.aiState = 'execute_order';
    if (countMetric) {
      this.metrics.ordersIssued++;
      if (snap) {
        this.emitRadio(
          unit,
          unit.role === 'guardian'
            ? 'Taking barrier anchor — raising Aegis shield.'
            : unit.role === 'striker'
              ? 'Moving to cover! Setting up the flank angle.'
              : 'Repositioning to cover — repair beam standing by!'
        );
      } else if (unit.role === 'striker' && finalPt.z < -2.5) {
        this.emitRadio(unit, 'Flanking around the blind spot! Watch that rear core!');
      }
    }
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
    if (unit.order.type === 'idle') {
      unit.order.type = 'attack_move';
    }
    this.metrics.ordersIssued++;

    const relation = this.evaluateAttackRelation(unit, enemy, unit.x, unit.z);
    if (relation.isShielded && unit.weapon.arcHeight === 0) {
      this.emitRadio(unit, `${enemy.name}'s frontal shield is heavy — flank it or use Mika's missiles!`);
    } else if (relation.isFlank) {
      this.emitRadio(unit, `Clear flank angle on ${enemy.name}! Shredding its core!`);
    } else if (unit.weapon.arcHeight > 0) {
      this.emitRadio(unit, `Locking Starfall trajectory over cover onto ${enemy.name}!`);
    } else {
      this.emitRadio(unit, `Focusing fire on ${enemy.name}!`);
    }
    return true;
  }

  public triggerOverdrive(unitId: string): boolean {
    const unit = this.getUnit(unitId);
    if (!unit || !unit.alive || unit.faction !== 'ally' || unit.overdriveCharge < 100) return false;
    unit.overdriveCharge = 0;
    unit.overdriveActiveTimer = 5.5;
    this.metrics.overdrivesUsed++;
    this.spawnPopup(unit.x, 2.8, unit.z, `${unit.overdriveName}!`, 'overdrive');
    this.callbacks.onOverdrive?.(unit);

    if (unit.role === 'striker') {
      this.emitRadio(unit, 'OVERBOOST ENGAGED! Nobody blink — tearing through their flank!', true);
      unit.fireCooldown = 0.05;
    } else if (unit.role === 'guardian') {
      this.emitRadio(unit, 'AEGIS SALVO ONLINE! Holding the line — rail capacitors maxed!', true);
      unit.hp = Math.min(unit.maxHp, unit.hp + 45);
      this.spawnPopup(unit.x, 2.3, unit.z, '+45 SHIELD', 'heal');
      unit.fireCooldown = 0.05;
    } else if (unit.role === 'support') {
      this.emitRadio(unit, 'STARFALL VOLLEY AWAY! Launching 6 shield-breakers + nanite pulse!', true);
      // Immediate heal pulse to all nearby allies
      for (const ally of this.getAllies()) {
        if (!ally.alive) continue;
        const heal = Math.min(ally.maxHp - ally.hp, 45);
        if (heal > 0) {
          ally.hp += heal;
          this.metrics.hpRepaired += Math.round(heal);
          this.spawnPopup(ally.x, 2.2, ally.z, `+${Math.round(heal)} HP`, 'heal');
        }
      }
      // Fire immediate 6-missile cluster at Bulwark or focus target
      const target =
        this.getUnit(unit.order.focusTargetId) ||
        this.getUnit('enemy_bulwark') ||
        this.findBestTarget(unit);
      if (target && target.alive) {
        for (let i = 0; i < 6; i++) {
          this.spawnProjectile(unit, target, true, (i - 2.5) * 0.45);
        }
      }
    }
    return true;
  }

  public evaluateAttackRelation(
    attacker: UnitState,
    defender: UnitState,
    fromX = attacker.x,
    fromZ = attacker.z
  ): { isFlank: boolean; isShielded: boolean; isCovered: boolean; multiplier: number } {
    const toAtkX = fromX - defender.x;
    const toAtkZ = fromZ - defender.z;
    const len = Math.hypot(toAtkX, toAtkZ) || 1;
    const nx = toAtkX / len;
    const nz = toAtkZ / len;

    // Defender facing vector (facing=0 => +Z, Math.PI/2 => +X)
    const fx = Math.sin(defender.facing);
    const fz = Math.cos(defender.facing);
    const frontDot = nx * fx + nz * fz;

    const ignoresCoverAndShield = attacker.weapon.arcHeight > 0;
    const isFlank = frontDot < 0.25; // Attacking from side (>75 deg) or rear!
    const isShielded =
      !ignoresCoverAndShield &&
      defender.hasFrontalShield &&
      frontDot >= defender.shieldArcCos;

    // Directional cover check: attacker must be on the protected side of defender's cover
    let isCovered = false;
    if (!ignoresCoverAndShield && defender.inCover) {
      const coverDot = nx * defender.coverNormalX + nz * defender.coverNormalZ;
      if (coverDot > 0.35) {
        isCovered = true;
      }
    }

    let multiplier = 1.0;
    if (isShielded) {
      multiplier *= 1 - defender.shieldMitigation;
    } else if (isFlank && defender.faction === 'enemy') {
      // Renji gets an even stronger flank crit bonus!
      multiplier *= attacker.role === 'striker' ? 1.65 : 1.35;
    }
    if (isCovered) {
      multiplier *= defender.coverType === 'high' ? 0.42 : 0.52;
    }

    return { isFlank, isShielded, isCovered, multiplier };
  }

  public step(dt: number): void {
    // Always decay visual popups gently even if brief/end, but freeze combat during pause!
    if (this.phase !== 'live') {
      return;
    }

    const stepDt = Math.min(dt, 0.05);
    this.metrics.elapsedSec += stepDt;
    this.radioCooldown = Math.max(0, this.radioCooldown - stepDt);

    // Enemy team-level tactical FSM (inspired by MNM_Mobile TeamStates)
    this.teamModeTimer -= stepDt;
    if (this.teamModeTimer <= 0) {
      this.teamModeTimer = 7.0;
      const aliveStalkers = this.units.filter((u) => u.alive && u.role === 'stalker').length;
      if (aliveStalkers > 0) {
        this.enemyTeamMode = this.enemyTeamMode === 'flank' ? 'crossfire' : 'flank';
      } else {
        this.enemyTeamMode = 'press';
      }
    }

    // Update all units
    for (const unit of this.units) {
      if (!unit.alive) continue;
      unit.hitFlash = Math.max(0, unit.hitFlash - stepDt * 4.5);
      unit.recoil = Math.max(0, unit.recoil - stepDt * 5.0);
      unit.staggerTimer = Math.max(0, unit.staggerTimer - stepDt);
      if (unit.overdriveActiveTimer > 0) {
        unit.overdriveActiveTimer = Math.max(0, unit.overdriveActiveTimer - stepDt);
      } else if (unit.faction === 'ally') {
        unit.overdriveCharge = Math.min(100, unit.overdriveCharge + stepDt * 3.8);
      }

      if (unit.faction === 'ally') {
        this.updateAllyUnit(unit, stepDt);
      } else {
        this.updateEnemyUnit(unit, stepDt);
      }

      this.updateUnitCoverStatus(unit);
      this.updateUnitCombat(unit, stepDt);
    }

    // Update Mika's support repair tether
    this.updateSupportRepairs(stepDt);

    // Update projectiles
    this.updateProjectiles(stepDt);

    // Update floating damage popups
    for (let i = this.popups.length - 1; i >= 0; i--) {
      const p = this.popups[i];
      p.age += stepDt;
      p.y += stepDt * 1.45;
      if (p.age >= p.maxAge) {
        this.popups.splice(i, 1);
      }
    }

    // Check victory / defeat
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

  private updateAllyUnit(unit: UnitState, dt: number): void {
    // Follow queued waypoints if moving
    let desiredVx = 0;
    let desiredVz = 0;
    const speedMult = unit.overdriveActiveTimer > 0 && unit.role === 'striker' ? 1.48 : 1.0;
    const maxSpeed = unit.speed * speedMult;

    if (unit.order.waypoints.length > 0) {
      const wp = unit.order.waypoints[0];
      const dx = wp.x - unit.x;
      const dz = wp.z - unit.z;
      const d = Math.hypot(dx, dz);
      if (d < 0.45) {
        unit.order.waypoints.shift();
        if (unit.order.waypoints.length === 0) {
          unit.order.moveTarget = null;
          unit.order.type = unit.order.focusTargetId ? 'attack_move' : 'idle';
          unit.aiState = 'hold_cover';
        }
      } else {
        // Arrive steering (MNM_Mobile Steering.cs)
        const arriveSpeed = Math.min(maxSpeed, (d / 0.55) * maxSpeed);
        desiredVx = (dx / d) * arriveSpeed;
        desiredVz = (dz / d) * arriveSpeed;
      }
    } else if (unit.order.focusTargetId) {
      const focus = this.getUnit(unit.order.focusTargetId);
      if (focus && focus.alive) {
        const d = dist2D(unit.x, unit.z, focus.x, focus.z);
        if (d > unit.weapon.range * 0.92) {
          const dx = focus.x - unit.x;
          const dz = focus.z - unit.z;
          desiredVx = (dx / d) * maxSpeed;
          desiredVz = (dz / d) * maxSpeed;
        }
      } else {
        unit.order.focusTargetId = null;
      }
    }

    this.applySteeringAndCollisions(unit, desiredVx, desiredVz, maxSpeed, dt);
  }

  private updateEnemyUnit(unit: UnitState, dt: number): void {
    const target = this.findBestTarget(unit);
    unit.currentTargetId = target ? target.id : null;
    if (!target) return;

    let goalX = unit.x;
    let goalZ = unit.z;
    let shouldMove = false;
    const dToTarget = dist2D(unit.x, unit.z, target.x, target.z);

    if (unit.role === 'bulwark') {
      // Advances steadily down center highway toward z = -2.2 while keeping frontal shield angled toward main threat!
      const anchorZ = -3.8;
      if (unit.z < anchorZ - 0.5) {
        goalX = clamp(target.x * 0.35, -3.5, 3.5);
        goalZ = anchorZ;
        shouldMove = true;
      } else if (dToTarget > unit.weapon.range * 0.85) {
        goalX = target.x * 0.5;
        goalZ = unit.z + 2.0;
        shouldMove = true;
      }
    } else if (unit.role === 'stalker') {
      // Aggressive flankers: swing along west/east lanes and try to get around cover!
      const laneSide = unit.id.endsWith('_w') ? -1 : 1;
      if (this.enemyTeamMode === 'flank' && unit.z < 1.5) {
        goalX = laneSide * 13.8;
        goalZ = 3.2;
        shouldMove = true;
      } else if (dToTarget > 9.2) {
        goalX = target.x + laneSide * 3.8;
        goalZ = target.z - 2.2;
        shouldMove = true;
      } else if (dToTarget < 5.2) {
        // Strafe laterally
        goalX = unit.x + laneSide * 2.5;
        goalZ = unit.z - 1.5;
        shouldMove = true;
      }
    } else if (unit.role === 'needler') {
      // Hovering backline rail drones: keep distance 14..19m and drift gently to get clear LOS
      const laneSide = unit.id.endsWith('_w') ? -1 : 1;
      const sway = Math.sin(this.metrics.elapsedSec * 0.8 + (laneSide > 0 ? 1.5 : 0)) * 3.2;
      goalX = laneSide * 7.2 + sway;
      goalZ = -10.8;
      shouldMove = dist2D(unit.x, unit.z, goalX, goalZ) > 0.8;
    }

    let desiredVx = 0;
    let desiredVz = 0;
    if (shouldMove && unit.staggerTimer <= 0) {
      const dx = goalX - unit.x;
      const dz = goalZ - unit.z;
      const d = Math.hypot(dx, dz) || 1;
      desiredVx = (dx / d) * unit.speed;
      desiredVz = (dz / d) * unit.speed;
    }

    this.applySteeringAndCollisions(unit, desiredVx, desiredVz, unit.speed, dt);
  }

  private applySteeringAndCollisions(
    unit: UnitState,
    desiredVx: number,
    desiredVz: number,
    maxSpeed: number,
    dt: number
  ): void {
    // Unit-unit soft separation so mechs never overlap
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

    const targetVx = desiredVx + sepX;
    const targetVz = desiredVz + sepZ;
    const blend = clamp(dt * 8.5, 0, 1);
    unit.vx += (targetVx - unit.vx) * blend;
    unit.vz += (targetVz - unit.vz) * blend;

    const speed = Math.hypot(unit.vx, unit.vz);
    if (speed > maxSpeed * 1.15) {
      unit.vx = (unit.vx / speed) * maxSpeed * 1.15;
      unit.vz = (unit.vz / speed) * maxSpeed * 1.15;
    }

    if (unit.staggerTimer > 0) {
      unit.vx *= 0.4;
      unit.vz *= 0.4;
    }

    let nextX = clamp(unit.x + unit.vx * dt, -ARENA_HALF_W + 1.2, ARENA_HALF_W - 1.2);
    let nextZ = clamp(unit.z + unit.vz * dt, -ARENA_HALF_D + 1.2, ARENA_HALF_D - 1.2);
    const pushed = this.pushOutOfObstacles(nextX, nextZ, unit.radius);
    unit.x = pushed.x;
    unit.z = pushed.z;

    if (speed > 0.45) {
      unit.walkPhase += speed * dt * 2.1;
    }
  }

  private pushOutOfObstacles(x: number, z: number, radius: number): Vec2 {
    let rx = x;
    let rz = z;
    for (const obs of this.obstacles) {
      const halfW = obs.width * 0.5 + radius;
      const halfD = obs.depth * 0.5 + radius;
      const dx = rx - obs.x;
      const dz = rz - obs.z;
      if (Math.abs(dx) < halfW && Math.abs(dz) < halfD) {
        const penX = halfW - Math.abs(dx);
        const penZ = halfD - Math.abs(dz);
        if (penX < penZ) {
          rx += dx >= 0 ? penX : -penX;
        } else {
          rz += dz >= 0 ? penZ : -penZ;
        }
      }
    }
    return { x: rx, z: rz };
  }

  private updateUnitCoverStatus(unit: UnitState): void {
    if (unit.role === 'bulwark' || unit.role === 'needler') {
      unit.inCover = false;
      unit.coverType = 'none';
      return;
    }
    let bestSpot: CoverSpot | null = null;
    let bestDist = 1.65;
    for (const spot of this.coverSpots) {
      const d = dist2D(unit.x, unit.z, spot.x, spot.z);
      if (d < bestDist) {
        bestDist = d;
        bestSpot = spot;
      }
    }
    if (bestSpot) {
      unit.inCover = true;
      unit.coverType = bestSpot.coverType;
      unit.coverNormalX = bestSpot.normalX;
      unit.coverNormalZ = bestSpot.normalZ;
    } else {
      unit.inCover = false;
      unit.coverType = 'none';
    }
  }

  public hasLineOfSight(a: UnitState, b: UnitState): boolean {
    if (a.weapon.arcHeight > 0) return true; // Indirect arcing missiles fire over cover!
    for (const obs of this.obstacles) {
      if (obs.coverType !== 'high') continue;
      if (segmentIntersectsRect(a.x, a.z, b.x, b.z, obs, -0.1)) {
        return false;
      }
    }
    return true;
  }

  private findBestTarget(unit: UnitState): UnitState | null {
    // Respect explicit focus target for player units if alive
    if (unit.faction === 'ally' && unit.order.focusTargetId) {
      const focus = this.getUnit(unit.order.focusTargetId);
      if (focus && focus.alive) return focus;
      unit.order.focusTargetId = null;
    }

    const foes = this.units.filter((u) => u.alive && u.faction !== unit.faction);
    if (foes.length === 0) return null;

    let best: UnitState | null = null;
    let bestScore = -Infinity;
    for (const foe of foes) {
      const d = dist2D(unit.x, unit.z, foe.x, foe.z);
      const los = this.hasLineOfSight(unit, foe);
      let score = -d;
      if (d <= unit.weapon.range) score += 18;
      if (los) score += 14;
      // Bulwark prioritizes Sora (Guardian) when she anchors center!
      if (unit.role === 'bulwark' && foe.role === 'guardian') score += 9;
      // Allies prioritize unshielded flankable targets or closer stalkers
      if (unit.faction === 'ally') {
        const rel = this.evaluateAttackRelation(unit, foe);
        if (rel.isFlank) score += 10;
        if (rel.isShielded) score -= 8;
      }
      if (score > bestScore) {
        bestScore = score;
        best = foe;
      }
    }
    return best;
  }

  private updateUnitCombat(unit: UnitState, dt: number): void {
    const target = this.findBestTarget(unit);
    unit.currentTargetId = target ? target.id : null;

    // Facing rotation: Bulwark turns slowly (so flanking matters!), agile units track crisply
    if (target) {
      const desiredFacing = Math.atan2(target.x - unit.x, target.z - unit.z);
      const turnRate =
        unit.role === 'bulwark'
          ? 0.58 // Slow heavy turn rate -> flanking window is genuinely rewarding!
          : unit.role === 'guardian'
            ? 4.2
            : 6.5;
      unit.facing = angleLerp(unit.facing, desiredFacing, dt * turnRate);
    } else if (Math.hypot(unit.vx, unit.vz) > 0.5) {
      const moveFacing = Math.atan2(unit.vx, unit.vz);
      unit.facing = angleLerp(unit.facing, moveFacing, dt * 6.0);
    }

    if (unit.staggerTimer > 0 || !target) {
      unit.telegraphTimer = 0;
      unit.telegraphTargetId = null;
      return;
    }

    const d = dist2D(unit.x, unit.z, target.x, target.z);
    const inRange = d <= unit.weapon.range;
    const hasLos = this.hasLineOfSight(unit, target);

    // Handle active burst
    if (unit.burstRemaining > 0) {
      unit.burstTimer -= dt;
      if (unit.burstTimer <= 0) {
        this.spawnProjectile(unit, target, unit.overdriveActiveTimer > 0);
        unit.burstRemaining--;
        unit.burstTimer = unit.weapon.burstGap;
      }
      return;
    }

    // Needler drone telegraphed laser lock-on before firing
    if (unit.role === 'needler' && unit.telegraphTimer > 0) {
      unit.telegraphTimer -= dt;
      if (unit.telegraphTimer <= 0) {
        const locked = this.getUnit(unit.telegraphTargetId) || target;
        unit.telegraphTargetId = null;
        if (locked && locked.alive && this.hasLineOfSight(unit, locked)) {
          this.spawnProjectile(unit, locked, false);
        }
        unit.fireCooldown = unit.weapon.fireInterval;
      }
      return;
    }

    const cdSpeed = unit.overdriveActiveTimer > 0 ? 1.8 : 1.0;
    unit.fireCooldown = Math.max(0, unit.fireCooldown - dt * cdSpeed);

    if (unit.fireCooldown <= 0 && inRange && hasLos) {
      if (unit.role === 'needler') {
        unit.telegraphTimer = 1.15;
        unit.telegraphTargetId = target.id;
        return;
      }
      const extraBurst = unit.overdriveActiveTimer > 0 && unit.role === 'striker' ? 2 : 0;
      this.spawnProjectile(unit, target, unit.overdriveActiveTimer > 0);
      unit.burstRemaining = Math.max(0, unit.weapon.burstCount + extraBurst - 1);
      unit.burstTimer = unit.weapon.burstGap;
      unit.fireCooldown = unit.weapon.fireInterval;
    }
  }

  private spawnProjectile(
    owner: UnitState,
    target: UnitState,
    isOverdrive: boolean,
    lateralSpread = 0
  ): void {
    const startY = owner.role === 'needler' ? 2.4 : owner.role === 'bulwark' ? 2.1 : 1.65;
    const targetY = target.role === 'needler' ? 2.2 : 1.35;
    const spread = owner.role === 'striker' ? (Math.random() - 0.5) * 0.45 : lateralSpread;
    const tx = target.x + spread;
    const tz = target.z + (Math.random() - 0.5) * 0.35;
    const dist = Math.max(1.5, dist2D(owner.x, owner.z, tx, tz));
    const duration = clamp(dist / owner.weapon.projectileSpeed, 0.14, 1.35);

    const proj: ProjectileState = {
      id: `p_${this.projSeq++}`,
      ownerId: owner.id,
      faction: owner.faction,
      startX: owner.x + Math.sin(owner.facing) * 0.9,
      startY,
      startZ: owner.z + Math.cos(owner.facing) * 0.9,
      x: owner.x,
      y: startY,
      z: owner.z,
      targetX: tx,
      targetY,
      targetZ: tz,
      targetUnitId: target.id,
      progress: 0,
      duration,
      arcHeight: owner.weapon.arcHeight,
      damage: owner.weapon.damage * (isOverdrive ? 1.35 : 1.0),
      splashRadius: owner.weapon.splashRadius,
      color: owner.weapon.color,
      isMissile: owner.weapon.arcHeight > 0,
      isRail: owner.role === 'guardian' || owner.role === 'needler',
      isOverdrive,
      staggerChance: owner.weapon.staggerChance,
      alive: true,
    };

    owner.recoil = 1.0;
    this.projectiles.push(proj);

    const shotKind =
      owner.faction === 'enemy'
        ? 'alien'
        : owner.role === 'guardian'
          ? 'railgun'
          : owner.role === 'support'
            ? 'missile'
            : 'autocannon';
    this.callbacks.onShot?.(shotKind, proj.startX, proj.startY, proj.startZ, proj.color);
  }

  private updateProjectiles(dt: number): void {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.progress += dt / p.duration;

      // Homing nudge for missiles so arcing salvos feel super crisp
      if (p.isMissile && p.targetUnitId) {
        const t = this.getUnit(p.targetUnitId);
        if (t && t.alive) {
          p.targetX += (t.x - p.targetX) * Math.min(1, dt * 6);
          p.targetZ += (t.z - p.targetZ) * Math.min(1, dt * 6);
        }
      }

      const u = clamp(p.progress, 0, 1);
      p.x = p.startX + (p.targetX - p.startX) * u;
      p.z = p.startZ + (p.targetZ - p.startZ) * u;
      const linearY = p.startY + (p.targetY - p.startY) * u;
      const arc = p.arcHeight > 0 ? Math.sin(u * Math.PI) * p.arcHeight : 0;
      p.y = linearY + arc;

      if (p.progress >= 1) {
        this.resolveProjectileImpact(p);
        this.projectiles.splice(i, 1);
      }
    }
  }

  private resolveProjectileImpact(p: ProjectileState): void {
    const owner = this.getUnit(p.ownerId);
    const foes = this.units.filter((u) => u.alive && u.faction !== p.faction);
    const hitUnits: UnitState[] = [];

    if (p.splashRadius > 0) {
      for (const f of foes) {
        if (dist2D(p.targetX, p.targetZ, f.x, f.z) <= p.splashRadius + f.radius) {
          hitUnits.push(f);
        }
      }
    } else if (p.targetUnitId) {
      const direct = this.getUnit(p.targetUnitId);
      if (direct && direct.alive && dist2D(p.targetX, p.targetZ, direct.x, direct.z) <= direct.radius + 1.8) {
        hitUnits.push(direct);
      }
    }

    this.callbacks.onExplosion?.(p.targetX, p.targetY, p.targetZ, p.color, p.isMissile || p.isRail);

    for (const victim of hitUnits) {
      const rel = owner
        ? this.evaluateAttackRelation(owner, victim, p.startX, p.startZ)
        : { isFlank: false, isShielded: false, isCovered: false, multiplier: 1 };

      // Guard overdrive reinforces Sora's shield even more
      let mult = rel.multiplier;
      if (victim.role === 'guardian' && victim.overdriveActiveTimer > 0) {
        mult *= 0.55;
      }

      const finalDmg = Math.max(3, Math.round(p.damage * mult));
      victim.hp = Math.max(0, victim.hp - finalDmg);
      victim.hitFlash = 1.0;

      if (owner && owner.faction === 'ally') {
        owner.overdriveCharge = Math.min(100, owner.overdriveCharge + (rel.isFlank ? 7.5 : 3.5));
      }

      if (Math.random() < p.staggerChance && !rel.isShielded) {
        victim.staggerTimer = Math.max(victim.staggerTimer, 0.45);
      }

      if (rel.isShielded) {
        this.metrics.shieldedBlocks++;
        this.spawnPopup(victim.x, 2.3, victim.z, `${finalDmg} SHIELDED`, 'blocked');
        this.callbacks.onShieldDeflect?.(victim.x, 1.8, victim.z);
        if (!this.firedShieldHint && victim.role === 'bulwark' && owner?.faction === 'ally') {
          this.firedShieldHint = true;
          const sora = this.getUnit('ally_sora');
          if (sora && sora.alive) {
            this.emitRadio(
              sora,
              'Frontal plasma shield is absorbing 80%! Pause and send Renji around the west bus to flank its core!',
              true
            );
          }
        }
      } else if (rel.isFlank && victim.faction === 'enemy') {
        this.metrics.flankCrits++;
        this.spawnPopup(victim.x, 2.5, victim.z, `${finalDmg} FLANK!`, 'flank');
        this.callbacks.onFlankCrit?.(victim.x, 1.8, victim.z);
        if (!this.firedFirstFlankBark && owner && owner.alive) {
          this.firedFirstFlankBark = true;
          this.emitRadio(owner, 'Direct hit on the unshielded flank! Keep the crossfire rolling!', true);
        }
      } else if (rel.isCovered) {
        this.metrics.coverMitigations++;
        this.spawnPopup(
          victim.x,
          2.1,
          victim.z,
          `${finalDmg} COVER`,
          victim.faction === 'ally' ? 'blocked' : 'normal'
        );
      } else {
        this.spawnPopup(
          victim.x,
          2.1,
          victim.z,
          `${finalDmg}`,
          victim.faction === 'ally' ? 'enemy_hit' : 'normal'
        );
      }

      if (victim.hp <= 0) {
        victim.alive = false;
        victim.telegraphTimer = 0;
        victim.telegraphTargetId = null;
        this.callbacks.onExplosion?.(victim.x, 1.5, victim.z, 0xff8638, true);
        this.spawnPopup(victim.x, 2.9, victim.z, `${victim.name} DOWN!`, 'overdrive');
        if (victim.faction === 'enemy') {
          const speaker = owner && owner.alive ? owner : this.getAllies().find((a) => a.alive);
          if (speaker) {
            this.emitRadio(
              speaker,
              victim.role === 'bulwark'
                ? 'XENO-BULWARK DESTROYED! Clean up the remaining striders!'
                : `Scratch one ${victim.name}! Pressing the advantage!`,
              victim.role === 'bulwark'
            );
          }
        }
      }
    }

    // Gentle tactical prompt after 7s if player hasn't paused yet
    if (!this.firedFlankHint && this.metrics.elapsedSec > 7 && this.metrics.pausesUsed === 0) {
      this.firedFlankHint = true;
      const mika = this.getUnit('ally_mika');
      if (mika && mika.alive) {
        this.emitRadio(
          mika,
          'Tip: Hit SPACE anytime to pause time, drag routes to cover, and coordinate a simultaneous flank!'
        );
      }
    }
  }

  private updateSupportRepairs(dt: number): void {
    const mika = this.getUnit('ally_mika');
    if (!mika || !mika.alive) return;

    let mostInjured: UnitState | null = null;
    let lowestRatio = 0.96;
    for (const ally of this.getAllies()) {
      if (!ally.alive || ally.id === mika.id) continue;
      const d = dist2D(mika.x, mika.z, ally.x, ally.z);
      if (d <= mika.repairRange) {
        const ratio = ally.hp / ally.maxHp;
        if (ratio < lowestRatio) {
          lowestRatio = ratio;
          mostInjured = ally;
        }
      }
    }

    if (mostInjured) {
      mika.repairTargetId = mostInjured.id;
      const healAmount = mika.repairPerSec * dt;
      const prev = Math.floor(mostInjured.hp);
      mostInjured.hp = Math.min(mostInjured.maxHp, mostInjured.hp + healAmount);
      this.metrics.hpRepaired += healAmount;
      if (Math.floor(mostInjured.hp) > prev && Math.floor(mostInjured.hp) % 14 === 0) {
        this.spawnPopup(mostInjured.x, 2.35, mostInjured.z, '+14 REPAIR', 'heal');
      }
      if (!this.firedRepairBark) {
        this.firedRepairBark = true;
        this.emitRadio(mika, `Nanite repair tether locked onto ${mostInjured.pilotName}! Stay near me for heals!`);
      }
    } else {
      mika.repairTargetId = null;
    }
  }

  private spawnPopup(
    x: number,
    y: number,
    z: number,
    text: string,
    kind: FloatingPopup['kind']
  ): void {
    this.popups.push({
      id: `pop_${this.popupSeq++}`,
      x,
      y,
      z,
      text,
      kind,
      age: 0,
      maxAge: kind === 'flank' || kind === 'overdrive' ? 1.25 : 0.85,
    });
  }

  public emitRadio(unit: UnitState, text: string, force = false): void {
    if (!force && this.radioCooldown > 0) return;
    this.radioCooldown = 4.2;
    this.callbacks.onRadio?.({
      pilotName: unit.pilotName,
      callsign: unit.name,
      portraitUrl: unit.portraitUrl,
      accentHex: unit.accentHex,
      text,
      duration: 4.5,
    });
  }

  public getSnapshot(): SimSnapshot {
    return {
      phase: this.phase,
      selectedUnitId: this.selectedUnitId,
      aliveAllies: this.getAllies().filter((u) => u.alive).length,
      aliveEnemies: this.getEnemies().filter((u) => u.alive).length,
      totalEnemies: this.getEnemies().length,
      metrics: { ...this.metrics },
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
        orderType: u.order.type,
        moveTarget: u.order.moveTarget ? { x: Number(u.order.moveTarget.x.toFixed(2)), z: Number(u.order.moveTarget.z.toFixed(2)) } : null,
        focusTargetId: u.order.focusTargetId,
        overdriveCharge: Math.round(u.overdriveCharge),
      })),
    };
  }
}
