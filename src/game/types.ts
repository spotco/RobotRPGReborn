export type Faction = 'ally' | 'enemy';

export type AllyRole = 'striker' | 'guardian' | 'ranged' | 'support';
export type EnemyRole = 'goliath' | 'mantis' | 'weaver';

export type AbilityTargetMode = 'none' | 'point' | 'enemy' | 'self';

export interface Vec2 {
  x: number;
  z: number;
}

export interface CoverObstacle {
  id: string;
  label: string;
  x: number;
  z: number;
  width: number;
  depth: number;
  height: number;
  coverType: 'low' | 'high';
  kind: 'midrise' | 'tower' | 'arcade' | 'konbini' | 'shopblock';
  destructible: boolean;
  hp: number;
  maxHp: number;
  destroyed: boolean;
}

export interface CoverSpot {
  id: string;
  x: number;
  z: number;
  obstacleId: string;
  normalX: number;
  normalZ: number;
  coverType: 'low' | 'high';
}

export interface WeaponSpec {
  name: string;
  range: number;
  damage: number;
  fireInterval: number;
  burstCount: number;
  burstGap: number;
  projectileSpeed: number;
  arcHeight: number; // > 0 arcs over cover & frontal shields
  splashRadius: number;
  color: number;
}

export interface AbilitySpec {
  id: 'booster_dash' | 'aegis_intercept' | 'starfall_emp' | 'grace_bloom';
  name: string;
  shortDesc: string;
  cooldown: number;
  range: number;
  radius: number;
  targetMode: AbilityTargetMode;
}

export interface QueuedAbility {
  specId: AbilitySpec['id'];
  targetX: number;
  targetZ: number;
  targetUnitId: string | null;
}

export interface UnitOrder {
  moveTarget: Vec2 | null;
  waypoints: Vec2[];
  focusTargetId: string | null;
  coverSpotId: string | null;
  queuedAbility: QueuedAbility | null;
}

export type TelegraphKind = 'siege_beam' | 'pounce' | 'sniper_lock' | 'mortar_ring';

export interface TelegraphState {
  id: string;
  ownerId: string;
  kind: TelegraphKind;
  originX: number;
  originZ: number;
  targetX: number;
  targetZ: number;
  targetUnitId: string | null;
  angle: number;
  width: number;
  length: number;
  radius: number;
  elapsed: number;
  duration: number;
  damage: number;
  shattersCover: boolean;
}

export interface UnitState {
  id: string;
  name: string;
  callsign: string;
  pilotName: string;
  portraitUrl: string;
  actionPortraitUrl: string;
  faction: Faction;
  role: AllyRole | EnemyRole;
  accentHex: string;
  x: number;
  z: number;
  vx: number;
  vz: number;
  facing: number; // radians, 0 = +Z, Math.PI/2 = +X
  radius: number;
  maxHp: number;
  hp: number;
  speed: number;
  alive: boolean;
  weapon: WeaponSpec;
  fireCooldown: number;
  burstRemaining: number;
  burstTimer: number;
  hitFlash: number;
  recoil: number;
  walkPhase: number;
  // Status effects
  stunTimer: number;
  exposedTimer: number; // Takes +50% damage (from EMP or Core Shatter)
  shieldDownTimer: number; // Goliath frontal shield shattered!
  aegisWallTimer: number; // Sora's deployed directional team shield wall
  dashTimer: number; // Renji invulnerable booster dash
  dashFrom: Vec2 | null;
  dashTo: Vec2 | null;
  // Tactical cover & shield
  inCover: boolean;
  coverType: 'none' | 'low' | 'high';
  coverNormalX: number;
  coverNormalZ: number;
  hasFrontalShield: boolean;
  shieldArcCos: number;
  // Deliberate Signature Ability
  ability: AbilitySpec | null;
  abilityCooldown: number;
  // Orders & AI
  order: UnitOrder;
  currentTargetId: string | null;
  aiTimer: number;
  specialCooldown: number;
  telegraph: TelegraphState | null;
}

export interface ProjectileState {
  id: string;
  ownerId: string;
  faction: Faction;
  startX: number;
  startY: number;
  startZ: number;
  x: number;
  y: number;
  z: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  targetUnitId: string | null;
  progress: number;
  duration: number;
  arcHeight: number;
  damage: number;
  splashRadius: number;
  color: number;
  kind: 'bullet' | 'rail' | 'mortar' | 'emp_starfall' | 'sniper' | 'plasma' | 'crescent';
  isInterrupt?: boolean;
  isCoreBreaker?: boolean;
}

export interface BeamFlash {
  id: string;
  x1: number;
  y1: number;
  z1: number;
  x2: number;
  y2: number;
  z2: number;
  color: number;
  width: number;
  age: number;
  maxAge: number;
}

export interface ShockwaveRing {
  id: string;
  x: number;
  y: number;
  z: number;
  maxRadius: number;
  color: number;
  age: number;
  maxAge: number;
}

/** Simone's Grace Bloom: ground-targeted repair field (burst + HoT, no stacking). */
export interface RepairFieldState {
  id: string;
  ownerId: string;
  x: number;
  z: number;
  radius: number;
  /** Seconds of HoT remaining (burst heal is applied on creation). */
  remaining: number;
  duration: number;
  /** HP/s applied to each living ally inside; capped at 15 HP/s per ally across fields. */
  healPerSec: number;
}

export interface FloatingPopup {
  id: string;
  x: number;
  y: number;
  z: number;
  text: string;
  kind: 'normal' | 'crit' | 'ricochet' | 'interrupt' | 'heal' | 'danger' | 'cover';
  age: number;
  maxAge: number;
}

export interface RadioMessage {
  pilotName: string;
  callsign: string;
  portraitUrl: string;
  accentHex: string;
  text: string;
  duration: number;
}

export interface CutInEvent {
  unitId: string;
  pilotName: string;
  callsign: string;
  skillLabel: string;
  subLabel: string;
  portraitUrl: string;
  accentHex: string;
}

export interface CombatMetrics {
  elapsedSec: number;
  pausesUsed: number;
  ordersIssued: number;
  abilitiesUsed: number;
  coreShatters: number;
  interrupts: number;
  telegraphsDodged: number;
  shieldRicochets: number;
  coverSaves: number;
  damageBlockedByAegis: number;
}

export type GamePhase = 'briefing' | 'live' | 'paused' | 'victory' | 'defeat';

export interface PreviewAssessment {
  enemyId: string;
  outcome: 'backstab' | 'clear' | 'arc_bypass' | 'ricochet' | 'blocked_los' | 'out_of_range';
  label: string;
  inRange: boolean;
}

export interface SimSnapshot {
  phase: GamePhase;
  selectedUnitId: string | null;
  targetingAbilityForUnitId: string | null;
  aliveAllies: number;
  aliveEnemies: number;
  totalEnemies: number;
  activeTelegraphs: Array<{
    ownerId: string;
    kind: TelegraphKind;
    progress: number;
    targetX: number;
    targetZ: number;
  }>;
  metrics: CombatMetrics;
  rank: 'S' | 'A' | 'B' | 'C';
  /** Active Grace Bloom repair fields (empty when none). */
  repairFields: Array<{ id: string; x: number; z: number; radius: number; remaining: number }>;
  units: Array<{
    id: string;
    name: string;
    faction: Faction;
    x: number;
    z: number;
    hp: number;
    maxHp: number;
    alive: boolean;
    inCover: boolean;
    stunned: boolean;
    shieldDown: boolean;
    abilityReady: boolean;
    moveTarget: Vec2 | null;
    focusTargetId: string | null;
    hasQueuedAbility: boolean;
  }>;
}
