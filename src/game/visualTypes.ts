/**
 * Minimal adapter types matching existing untouched Three.js render helpers
 * (mechBuilder.ts and sceneBuilder.ts). Not part of authoritative v2 sim state.
 */
export interface VisualVec2 {
  x: number;
  z: number;
}

export interface VisualCoverObstacle {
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

export interface VisualCoverSpot {
  id: string;
  x: number;
  z: number;
  obstacleId: string;
  normalX: number;
  normalZ: number;
  coverType: 'low' | 'high';
}

export interface VisualUnitState {
  id: string;
  name: string;
  callsign: string;
  pilotName: string;
  portraitUrl: string;
  actionPortraitUrl: string;
  faction: 'ally' | 'enemy';
  role: 'striker' | 'guardian' | 'ranged' | 'support' | 'goliath' | 'mantis' | 'weaver';
  modelFileName?: string;
  accentHex: string;
  x: number;
  z: number;
  vx: number;
  vz: number;
  facing: number;
  radius: number;
  height?: number;
  maxHp: number;
  hp: number;
  alive: boolean;
  hasFrontalShield: boolean;
  shieldDownTimer: number;
  aegisWallTimer: number;
  stunTimer: number;
  exposedTimer: number;
  hitFlash: number;
  recoil: number;
  walkPhase: number;
  dashTimer: number;
  inCover: boolean;
}

export interface VisualTelegraphState {
  id: string;
  ownerId: string;
  kind: 'siege_beam' | 'pounce' | 'sniper_lock' | 'mortar_ring';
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
