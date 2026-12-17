export type Faction = 'ally' | 'enemy';

export type AllyRole = 'striker' | 'guardian' | 'support';
export type EnemyRole = 'bulwark' | 'stalker' | 'needler';

export type OrderType = 'idle' | 'move' | 'attack_move' | 'overdrive';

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
  kind: 'barrier' | 'bus' | 'pylon' | 'checkpoint';
  rotationY?: number;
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
  arcHeight: number; // > 0 ignores cover and frontal shields!
  splashRadius: number;
  color: number;
  staggerChance: number;
}

export interface UnitOrder {
  type: OrderType;
  moveTarget: Vec2 | null;
  waypoints: Vec2[];
  focusTargetId: string | null;
  coverSpotId: string | null;
}

export interface UnitState {
  id: string;
  name: string;
  callsign: string;
  pilotName: string;
  portraitUrl: string;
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
  staggerTimer: number;
  // Tactical status
  inCover: boolean;
  coverType: 'none' | 'low' | 'high';
  coverNormalX: number;
  coverNormalZ: number;
  hasFrontalShield: boolean;
  shieldArcCos: number; // cosine of half-angle of frontal shield
  shieldMitigation: number;
  // Overdrive / Abilities
  overdriveCharge: number; // 0..100
  overdriveActiveTimer: number;
  overdriveName: string;
  overdriveDesc: string;
  // Support repair beam (Mika)
  repairRange: number;
  repairPerSec: number;
  repairTargetId: string | null;
  // Orders & AI
  order: UnitOrder;
  aiState: 'advance' | 'hold_cover' | 'flank' | 'suppress' | 'kite' | 'execute_order';
  aiTimer: number;
  currentTargetId: string | null;
  telegraphTimer: number; // Needler laser lock-on telegraph
  telegraphTargetId: string | null;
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
  isMissile: boolean;
  isRail: boolean;
  isOverdrive: boolean;
  staggerChance: number;
  alive: boolean;
}

export interface FloatingPopup {
  id: string;
  x: number;
  y: number;
  z: number;
  text: string;
  kind: 'normal' | 'flank' | 'blocked' | 'heal' | 'overdrive' | 'enemy_hit';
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

export interface CombatMetrics {
  elapsedSec: number;
  pausesUsed: number;
  ordersIssued: number;
  flankCrits: number;
  shieldedBlocks: number;
  coverMitigations: number;
  hpRepaired: number;
  overdrivesUsed: number;
}

export type GamePhase = 'briefing' | 'live' | 'paused' | 'victory' | 'defeat';

export interface SimSnapshot {
  phase: GamePhase;
  selectedUnitId: string | null;
  aliveAllies: number;
  aliveEnemies: number;
  totalEnemies: number;
  metrics: CombatMetrics;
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
    orderType: OrderType;
    moveTarget: Vec2 | null;
    focusTargetId: string | null;
    overdriveCharge: number;
  }>;
}
