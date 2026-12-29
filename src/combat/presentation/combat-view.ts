import {
  ActionState,
  ActiveZoneState,
  computeActionTimeline,
  DeliveryFilter,
  Footprint,
  formatRealSeconds,
  formatSimSeconds,
  formatTickBoundary,
  formatTickDuration,
  Observation,
  ObstacleState,
  Team,
  TargetingEdge,
  TuningConfig,
  UnitObservation,
  Vec2,
  Vec3,
  VisualEvent,
} from '../core';
import { formatMm } from '../core/math';
import { buildAimTooltipContent } from './aim-tooltip';
import { buildCombatDisplayFrame } from './combat-frame';
import { MedallionOverlay, MedallionProjection } from './medallion-overlay';
import {
  CameraInspection,
  ICombatView,
  OriginalMarkInfo,
  ScreenPoint,
  TargetingModeUI,
  UnitHit,
  ViewMode,
  ViewRenderState,
} from './combat-view-interface';
import {
  CircleExclusion,
  computeArenaFitBounds,
  computeSafeBounds,
  DangerContour,
  DomExclusion,
  edgePriorityRank,
  LayoutRect,
  LayoutSnapshot,
  OccupancySolver,
  OverflowEntry,
  PlacedLabel,
  rectsOverlap,
  RenderedGroundLockSnapshot,
  RenderedProjectileSnapshot,
  RenderedShockwaveSnapshot,
} from './layout-solver';

export type { OriginalMarkInfo, TargetingModeUI, ViewRenderState };

export interface CameraState {
  centerX: number; // world mm
  centerZ: number; // world mm
  pxPerMm: number; // screen pixels per mm
}

const COLORS = {
  bg: '#0d141d',
  arenaFloor: '#141f2c',
  gridLine: 'rgba(130, 165, 205, 0.08)',
  gridMajor: 'rgba(130, 165, 205, 0.16)',
  arenaBorder: '#4f6d8c',
  ally: '#58B9FF',
  playerMove: '#3EF0C8',
  playerAttack: '#60A5FF',
  playerAttackSkill: '#4890FF',
  allyBrokenFill: '#2a5f8a',
  selectedRing: '#FFFFFF',
  enemy: '#FF5852',
  enemyMove: '#FF5852',
  enemyAttack: '#FF5852',
  enemyBrokenFill: '#7f3330',
  hp: '#55D68B',
  energy: '#53BFFF',
  breakBar: '#FFB84D',
  broken: '#FFE16B',
  heal: '#68EFAD',
  vulnerable: '#D886FF',
  danger: '#FF3B47',
  allyArea: '#55DFFF',
  taunt: '#FFCA58',
  lowObstacle: '#778391',
  highObstacle: '#394654',
  textPrimary: '#ecf4ff',
  textMuted: '#99aec7',
};

const FONT_MONO = '"JetBrains Mono", Consolas, monospace';

interface TelegraphJob {
  id: string;
  isEnemy: boolean;
  caster: UnitObservation;
  fg: ActionState | null;
  actionId: number;
  nextImpactTick: number;
  anchorX: number;
  anchorY: number;
  wrappedLines: Array<{ text: string; color: string; bold?: boolean }>;
  stroke: string;
  w: number;
  h: number;
}

interface PlateJob {
  u: UnitObservation;
  priority: boolean;
  anchorX: number;
  anchorY: number;
  anchorRadius: number;
  w: number;
  h: number;
  compact: boolean;
  dimmed: boolean;
  lines: {
    name: string;
    hpText: string;
    exposedTag: string | null;
    statusTags: Array<{ text: string; color: string }>;
    targetText: string;
    targetColor: string;
    actionLine: string | null;
    actionColor: string;
    actionPct: number | null;
    actionSub: string | null;
  };
}

interface FloatJob {
  v: VisualEvent;
  id: string;
  decisive: boolean;
  anchorX: number;
  anchorY: number;
  text: string;
  color: string;
  font: string;
  w: number;
  h: number;
}

interface QueueMarkerJob {
  id: string;
  anchorX: number;
  anchorY: number;
  anchorRadius: number;
  color: string;
  label: string;
  summary: string;
  w: number;
  h: number;
}

interface GroundLockMarker {
  id: string;
  x: number;
  y: number;
  color: string;
  isEnemy: boolean;
  summary: string;
}

/**
 * True measured glyph-width word-wrapper. Never relies on `fillText(..., maxWidth)` squishing.
 */
function wrapTextMeasured(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  if (maxWidth <= 20) return [text];
  if (ctx.measureText(text).width <= maxWidth) return [text];

  const indentMatch = text.match(/^(\s+)/);
  const indent = indentMatch ? indentMatch[1] : '';
  const body = text.slice(indent.length);
  const words = body.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [text];

  const lines: string[] = [];
  let current = indent + words[0];

  const pushHardSplit = (token: string, prefix: string): string => {
    let chunk = prefix;
    for (const ch of token) {
      const next = chunk + ch;
      if (ctx.measureText(next).width > maxWidth && chunk.length > prefix.length) {
        lines.push(chunk);
        chunk = indent + ch;
      } else {
        chunk = next;
      }
    }
    return chunk;
  };

  if (ctx.measureText(current).width > maxWidth) {
    current = pushHardSplit(words[0], indent);
  }

  for (let i = 1; i < words.length; i++) {
    const word = words[i];
    const cand = `${current} ${word}`;
    if (ctx.measureText(cand).width <= maxWidth) {
      current = cand;
    } else {
      lines.push(current);
      const start = `${indent}${word}`;
      if (ctx.measureText(start).width > maxWidth) {
        current = pushHardSplit(word, indent);
      } else {
        current = start;
      }
    }
  }
  lines.push(current);
  return lines;
}

/**
 * Compute first exact XZ entry point where segment A->B crosses an intact obstacle AABB.
 */
function firstSegmentObstacleCrossing(a: Vec2, b: Vec2, obs: ObstacleState): Vec2 | null {
  if (obs.destroyed) return null;
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  let tMin = 0;
  let tMax = 1;

  if (dx === 0) {
    if (a.x < obs.minX || a.x > obs.maxX) return null;
  } else {
    const t1 = (obs.minX - a.x) / dx;
    const t2 = (obs.maxX - a.x) / dx;
    const lo = Math.min(t1, t2);
    const hi = Math.max(t1, t2);
    tMin = Math.max(tMin, lo);
    tMax = Math.min(tMax, hi);
    if (tMin > tMax) return null;
  }

  if (dz === 0) {
    if (a.z < obs.minZ || a.z > obs.maxZ) return null;
  } else {
    const t1 = (obs.minZ - a.z) / dz;
    const t2 = (obs.maxZ - a.z) / dz;
    const lo = Math.min(t1, t2);
    const hi = Math.max(t1, t2);
    tMin = Math.max(tMin, lo);
    tMax = Math.min(tMax, hi);
    if (tMin > tMax) return null;
  }

  return {
    x: Math.round(a.x + dx * tMin),
    z: Math.round(a.z + dz * tMin),
  };
}

function unitGlyph(u: UnitObservation, allies?: ReadonlyArray<UnitObservation>): string {
  if (u.team === 'ally') {
    if (allies) {
      const idx = allies.findIndex((a) => a.id === u.id);
      if (idx >= 0) return String(idx + 1);
    }
    if (u.id === 'ally_ren') return '1';
    if (u.id === 'ally_kurumi') return '2';
    if (u.id === 'ally_manami') return '3';
    if (u.id === 'ally_simone') return '4';
    return 'A';
  }
  const ch = u.displayName.trim().charAt(0).toUpperCase();
  return ch || 'E';
}

function normalizeRoleForIcon(role: string): string {
  const r = role.toLowerCase();
  if (r === 'defender' || r.includes('warden') || r.includes('tank')) return 'defender';
  if (r === 'attacker' || r.includes('striker') || r.includes('bruiser')) return 'attacker';
  if (r === 'ranged' || r.includes('sniper') || r.includes('marksman')) return 'ranged';
  if (r === 'support' || r.includes('engineer') || r.includes('vip') || r.includes('healer')) return 'support';
  if (r === 'sentinel' || r.includes('boss') || r.includes('juggernaut')) return 'sentinel';
  if (r === 'hound' || r.includes('stalker') || r.includes('flank')) return 'hound';
  return 'mortar';
}

export function drawRoleIcon(
  ctx: CanvasRenderingContext2D,
  role: string,
  cx: number,
  cy: number,
  size: number,
  color: string
): void {
  const s = Math.max(4.5, size);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  switch (normalizeRoleForIcon(role)) {
    case 'defender': {
      // Heater Shield
      ctx.beginPath();
      ctx.moveTo(-0.72 * s, -0.78 * s);
      ctx.lineTo(0.72 * s, -0.78 * s);
      ctx.lineTo(0.72 * s, 0.05 * s);
      ctx.lineTo(0, 0.88 * s);
      ctx.lineTo(-0.72 * s, 0.05 * s);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'attacker': {
      // Diagonal Sword (45° tapered blade + crossguard + hilt)
      ctx.beginPath();
      ctx.moveTo(0.75 * s, -0.75 * s);
      ctx.lineTo(0.50 * s, -0.20 * s);
      ctx.lineTo(-0.20 * s, 0.50 * s);
      ctx.lineTo(-0.50 * s, 0.20 * s);
      ctx.lineTo(0.20 * s, -0.50 * s);
      ctx.closePath();
      ctx.fill();

      // Crossguard
      ctx.lineWidth = Math.max(1.8, 0.26 * s);
      ctx.beginPath();
      ctx.moveTo(-0.60 * s, -0.02 * s);
      ctx.lineTo(0.02 * s, 0.60 * s);
      ctx.stroke();

      // Hilt
      ctx.lineWidth = Math.max(1.8, 0.24 * s);
      ctx.beginPath();
      ctx.moveTo(-0.32 * s, 0.32 * s);
      ctx.lineTo(-0.72 * s, 0.72 * s);
      ctx.stroke();
      break;
    }
    case 'ranged': {
      // Minimal Bow & Arrow (curved D-arc WITHOUT string + diagonal arrow + solid arrowhead)
      ctx.lineWidth = Math.max(1.8, 0.24 * s);
      ctx.beginPath();
      ctx.arc(-0.18 * s, 0.18 * s, 0.78 * s, -Math.PI * 0.68, Math.PI * 0.18);
      ctx.stroke();

      // Arrow shaft
      ctx.lineWidth = Math.max(1.6, 0.20 * s);
      ctx.beginPath();
      ctx.moveTo(-0.72 * s, 0.72 * s);
      ctx.lineTo(0.56 * s, -0.56 * s);
      ctx.stroke();

      // Solid chevron arrowhead
      ctx.beginPath();
      ctx.moveTo(0.78 * s, -0.78 * s);
      ctx.lineTo(0.20 * s, -0.66 * s);
      ctx.lineTo(0.66 * s, -0.20 * s);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'support': {
      // Medical Plus Cross (+)
      const arm = 0.78 * s;
      const halfThick = 0.22 * s;
      ctx.fillRect(-halfThick, -arm, halfThick * 2, arm * 2);
      ctx.fillRect(-arm, -halfThick, arm * 2, halfThick * 2);
      break;
    }
    case 'sentinel': {
      // Fortress Bastion (3 top crenellations + broad base)
      ctx.beginPath();
      ctx.moveTo(-0.76 * s, 0.72 * s);
      ctx.lineTo(-0.76 * s, -0.68 * s);
      ctx.lineTo(-0.36 * s, -0.68 * s);
      ctx.lineTo(-0.36 * s, -0.32 * s);
      ctx.lineTo(-0.18 * s, -0.32 * s);
      ctx.lineTo(-0.18 * s, -0.68 * s);
      ctx.lineTo(0.18 * s, -0.68 * s);
      ctx.lineTo(0.18 * s, -0.32 * s);
      ctx.lineTo(0.36 * s, -0.32 * s);
      ctx.lineTo(0.36 * s, -0.68 * s);
      ctx.lineTo(0.76 * s, -0.68 * s);
      ctx.lineTo(0.76 * s, 0.72 * s);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'hound': {
      // Twin Chevrons (>>)
      ctx.lineWidth = Math.max(1.8, 0.24 * s);
      ctx.beginPath();
      ctx.moveTo(-0.62 * s, -0.56 * s);
      ctx.lineTo(-0.04 * s, 0);
      ctx.lineTo(-0.62 * s, 0.56 * s);
      ctx.moveTo(0.06 * s, -0.56 * s);
      ctx.lineTo(0.64 * s, 0);
      ctx.lineTo(0.06 * s, 0.56 * s);
      ctx.stroke();
      break;
    }
    case 'mortar':
    default: {
      // Target Reticle / Artillery Shell
      ctx.lineWidth = Math.max(1.8, 0.22 * s);
      ctx.beginPath();
      ctx.arc(0, 0, 0.72 * s, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, 0.26 * s, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
  }
  ctx.restore();
}

export class TopDownCombatView implements ICombatView {
  readonly mode: ViewMode = '2d';
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  readonly camera: CameraState = {
    centerX: 12000,
    centerZ: 8000,
    pxPerMm: 0.04,
  };
  private width = 1280;
  private height = 720;
  private dpr = 1;
  private hasFittedOnce = false;
  private arenaWidth = 24000;
  private arenaDepth = 16000;
  private fittedCamera: CameraState | null = null;
  private lastFitBounds: LayoutRect = { x: 16, y: 94, w: 976, h: 408 };
  private lastLayoutSnapshot: LayoutSnapshot | null = null;
  private lastDomOverflowItems: OverflowEntry[] = [];
  private readonly medallions = new MedallionOverlay();

  hitTestMedallion(x: number, y: number, targetingActive: boolean): string | null {
    return this.medallions.hitTestMedallion(x, y, targetingActive)?.unitId ?? null;
  }

  updateSafeBounds(exclusions?: ReadonlyArray<DomExclusion>): void {
    if (!exclusions || exclusions.length === 0) return;
    this.lastFitBounds = computeArenaFitBounds(this.width, this.height, exclusions);
    this.clampCamera();
  }

  setActive(_active: boolean): void {
    // 2D view renders synchronously only when active
  }

  constructor(target: HTMLCanvasElement | HTMLElement) {
    if (target instanceof HTMLCanvasElement) {
      this.canvas = target;
    } else {
      this.canvas = document.createElement('canvas');
      this.canvas.className = 'combat-canvas';
      this.canvas.tabIndex = 0;
      this.canvas.setAttribute('data-testid', 'combat-canvas');
      this.canvas.setAttribute('aria-label', 'Combat arena canvas');
      target.innerHTML = '';
      target.appendChild(this.canvas);
    }
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('2D Canvas context unavailable');
    this.ctx = ctx;
    this.resize();
  }

  setPaused(_paused: boolean, _snap?: boolean): void {
    // 2D view is always orthographic top-down.
  }

  updateCamera(_dtMs: number): boolean {
    return false;
  }

  snapCamera(): void {
    // No animated camera transitions in 2D view.
  }

  waitForModels(): Promise<void> {
    return Promise.resolve();
  }

  dispose(): void {
    this.medallions.dispose();
  }

  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  getLayoutSnapshot(): LayoutSnapshot | null {
    return this.lastLayoutSnapshot ? JSON.parse(JSON.stringify(this.lastLayoutSnapshot)) : null;
  }

  getDomOverflowItems(): OverflowEntry[] {
    return this.lastDomOverflowItems.map((item) => ({ ...item }));
  }

  resize(): void {
    const parent = this.canvas.parentElement;
    const rect = parent
      ? parent.getBoundingClientRect()
      : { width: window.innerWidth, height: window.innerHeight };
    this.width = Math.max(320, Math.floor(rect.width));
    this.height = Math.max(240, Math.floor(rect.height));
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
  }

  fitArena(
    arenaWidth: number,
    arenaDepth: number,
    domExclusions?: ReadonlyArray<DomExclusion>
  ): void {
    this.arenaWidth = Math.max(1000, arenaWidth);
    this.arenaDepth = Math.max(1000, arenaDepth);
    const safe =
      domExclusions && domExclusions.length > 0
        ? computeArenaFitBounds(this.width, this.height, domExclusions)
        : {
            x: 16,
            y: 94,
            w: Math.max(240, this.width - 304),
            h: Math.max(180, this.height - 312),
          };

    // 5% padding around arena inside unobstructed measured safe area (§27.1, §4.4)
    const scaleX = (safe.w * 0.9) / this.arenaWidth;
    const scaleZ = (safe.h * 0.9) / this.arenaDepth;
    const rawScale = Math.min(scaleX, scaleZ);
    this.camera.pxPerMm = Number.isFinite(rawScale) && rawScale > 0
      ? Math.max(0.015, Math.min(0.18, rawScale))
      : 0.04;

    const viewCenterX = safe.x + safe.w / 2;
    const viewCenterY = safe.y + safe.h / 2;
    const offsetPxX = this.width / 2 - viewCenterX;
    const offsetPxY = this.height / 2 - viewCenterY;

    this.camera.centerX = this.arenaWidth / 2 + offsetPxX / this.camera.pxPerMm;
    this.camera.centerZ = this.arenaDepth / 2 + offsetPxY / this.camera.pxPerMm;
    this.fittedCamera = { ...this.camera };
    this.lastFitBounds = { ...safe };
    this.hasFittedOnce = true;
  }

  private clampCamera(): void {
    const baseScale = this.fittedCamera?.pxPerMm ?? 0.04;
    const minScale = Math.max(0.012, baseScale * 0.45);
    const maxScale = Math.max(baseScale * 2.5, 0.18);

    if (!Number.isFinite(this.camera.pxPerMm) || this.camera.pxPerMm <= 0) {
      this.camera.pxPerMm = baseScale;
    } else {
      this.camera.pxPerMm = Math.max(minScale, Math.min(maxScale, this.camera.pxPerMm));
    }

    // Generous free-scroll bounds matching 3D free-scroll camera
    const padX = Math.max(8000, this.arenaWidth * 0.45);
    const padZ = Math.max(6000, this.arenaDepth * 0.45);
    const fitX = this.fittedCamera?.centerX ?? this.arenaWidth / 2;
    const fitZ = this.fittedCamera?.centerZ ?? this.arenaDepth / 2;
    if (!Number.isFinite(this.camera.centerX)) {
      this.camera.centerX = fitX;
    } else {
      this.camera.centerX = Math.max(-padX, Math.min(this.arenaWidth + padX, this.camera.centerX));
    }
    if (!Number.isFinite(this.camera.centerZ)) {
      this.camera.centerZ = fitZ;
    } else {
      this.camera.centerZ = Math.max(-padZ, Math.min(this.arenaDepth + padZ, this.camera.centerZ));
    }
  }

  panByPixels(dxPx: number, dyPx: number): void {
    if (!Number.isFinite(dxPx) || !Number.isFinite(dyPx)) return;
    this.camera.centerX += dxPx / this.camera.pxPerMm;
    this.camera.centerZ += dyPx / this.camera.pxPerMm;
    this.clampCamera();
  }

  zoomAtScreenPoint(screenX: number, screenY: number, factor: number): void {
    if (!Number.isFinite(factor) || factor <= 0 || factor === 1) return;
    const prevScale = this.camera.pxPerMm;
    const beforeX = this.camera.centerX + (screenX - this.width / 2) / prevScale;
    const beforeZ = this.camera.centerZ + (screenY - this.height / 2) / prevScale;
    this.camera.pxPerMm = prevScale * factor;
    this.clampCamera();
    if (this.camera.pxPerMm === prevScale) {
      return;
    }
    const afterX = this.camera.centerX + (screenX - this.width / 2) / this.camera.pxPerMm;
    const afterZ = this.camera.centerZ + (screenY - this.height / 2) / this.camera.pxPerMm;
    this.camera.centerX += beforeX - afterX;
    this.camera.centerZ += beforeZ - afterZ;
    this.clampCamera();
  }

  worldToScreen(xMm: number, zMm: number, _yMm = 0): ScreenPoint {
    return {
      x: this.width / 2 + (xMm - this.camera.centerX) * this.camera.pxPerMm,
      y: this.height / 2 + (zMm - this.camera.centerZ) * this.camera.pxPerMm,
    };
  }

  screenToWorld(screenX: number, screenY: number): Vec2 {
    return {
      x: Math.round(this.camera.centerX + (screenX - this.width / 2) / this.camera.pxPerMm),
      z: Math.round(this.camera.centerZ + (screenY - this.height / 2) / this.camera.pxPerMm),
    };
  }

  hitTestUnits(
    screenX: number,
    screenY: number,
    obs: Observation,
    teamFilter: Team | null = null
  ): UnitHit[] {
    const hits: UnitHit[] = [];
    obs.units.forEach((u, idx) => {
      if (!u.alive) return;
      if (teamFilter !== null && u.team !== teamFilter) return;
      const sp = this.worldToScreen(u.body.x, u.body.z);
      const rPx = Math.max(14, u.body.radius * this.camera.pxPerMm + 4);
      const d = Math.hypot(screenX - sp.x, screenY - sp.y);
      if (d <= rPx) {
        hits.push({ unitId: u.id, distancePx: d, canonicalIndex: idx });
      }
    });
    hits.sort((a, b) =>
      a.distancePx !== b.distancePx ? a.distancePx - b.distancePx : a.canonicalIndex - b.canonicalIndex
    );
    return hits;
  }

  getCameraInspection(): CameraInspection {
    const baseScale = this.fittedCamera?.pxPerMm ?? this.camera.pxPerMm;
    const corners: ScreenPoint[] = [
      this.worldToScreen(0, 0),
      this.worldToScreen(this.arenaWidth, 0),
      this.worldToScreen(this.arenaWidth, this.arenaDepth),
      this.worldToScreen(0, this.arenaDepth),
    ];
    return {
      viewMode: '2d',
      projection: 'orthographic',
      pitchDeg: 90,
      fovDeg: null,
      zoom: baseScale > 0 ? this.camera.pxPerMm / baseScale : 1,
      focusMm: { x: Math.round(this.camera.centerX), z: Math.round(this.camera.centerZ) },
      position: {
        x: (this.camera.centerX - this.arenaWidth / 2) / 1000,
        y: 40,
        z: (this.camera.centerZ - this.arenaDepth / 2) / 1000,
      },
      safeBounds: { ...this.lastFitBounds },
      arenaCorners: corners,
      transitionProgress: 1,
      transitioning: false,
      fitted: this.hasFittedOnce,
    };
  }

  private getMode(state: ViewRenderState): 'aiming' | 'paused' | 'live' {
    if (state.targetingMode) return 'aiming';
    if (state.paused) return 'paused';
    return 'live';
  }

  private getAimRelevantIds(obs: Observation, tm: TargetingModeUI | null): Set<string> {
    const rel = new Set<string>();
    if (!tm) return rel;
    rel.add(tm.actorId);
    if (tm.hoverUnitId) rel.add(tm.hoverUnitId);
    if (tm.preview) {
      if (tm.preview.targetId) rel.add(tm.preview.targetId);
      for (const id of tm.preview.affectedIds) rel.add(id);
    }
    const actor = obs.units.find((u) => u.id === tm.actorId);
    if (actor) {
      for (const tid of actor.threatenedBy) rel.add(tid);
    }
    for (const u of obs.units) {
      if (
        u.alive &&
        u.team === 'enemy' &&
        u.actions.foreground &&
        (u.actions.foreground.phase === 'cast' || u.actions.foreground.phase === 'channel')
      ) {
        rel.add(u.id);
      }
    }
    return rel;
  }

  private buildPlateJob(
    ctx: CanvasRenderingContext2D,
    u: UnitObservation,
    byId: Map<string, UnitObservation>,
    obs: Observation,
    tuning: Readonly<TuningConfig>,
    mode: 'aiming' | 'paused' | 'live',
    state: ViewRenderState,
    aimRelevant: Set<string> | null,
    forceCompact: boolean
  ): PlateJob {
    const c = this.worldToScreen(u.body.x, u.body.z);
    const r = Math.max(8, u.body.radius * this.camera.pxPerMm);
    const compact = forceCompact || mode === 'live';
    const dimmed = mode === 'aiming' && aimRelevant !== null && !aimRelevant.has(u.id);
    const priority =
      u.id === state.selectedActorId ||
      u.id === state.inspectedUnitId ||
      u.id === state.hoverUnitId ||
      u.threatenedBy.length > 0;

    const brkSt = u.statuses.find((s) => s.id === 'broken');
    const vulnSt = u.statuses.find((s) => s.id === 'vulnerable');
    const statusTags: Array<{ text: string; color: string }> = [];
    if (brkSt) {
      const rem = Math.max(0, brkSt.untilTick - obs.tick);
      statusTags.push({
        text: compact ? `BRK ${formatTickDuration(rem)}` : `BRK ${formatTickDuration(rem)} (${formatTickBoundary(brkSt.untilTick)})`,
        color: COLORS.broken,
      });
    }
    if (vulnSt) {
      const rem = Math.max(0, vulnSt.untilTick - obs.tick);
      statusTags.push({
        text: compact ? `VULN ${formatTickDuration(rem)}` : `VULN ${formatTickDuration(rem)} (${formatTickBoundary(vulnSt.untilTick)})`,
        color: COLORS.vulnerable,
      });
    }
    if (u.aegisCharges > 0) {
      statusTags.push({
        text: `⚡${u.aegisCharges}`,
        color: COLORS.taunt,
      });
    }
    if (u.team === 'enemy' && u.relentlessActive) {
      statusTags.push({
        text: 'REL',
        color: COLORS.danger,
      });
    }
    if (u.team === 'ally' && obs.teamAutoMode) {
      if (obs.tick < u.manualOverrideUntilTick) {
        const remMan = u.manualOverrideUntilTick - obs.tick;
        statusTags.push({
          text: `MAN ${formatSimSeconds(remMan)}`,
          color: COLORS.breakBar,
        });
      } else {
        statusTags.push({
          text: 'AUTO',
          color: COLORS.hp,
        });
      }
    }

    const exposedTag = u.team === 'ally' && u.threatenedBy.length > 0 ? '!DANGER' : null;

    const tgtId = u.forcedTargetId ?? u.targetId;
    const tgtName = tgtId ? byId.get(tgtId)?.displayName ?? tgtId : null;
    const tgtText = u.forcedTargetId ? `TAUNT→${tgtName}` : tgtName ? `→${tgtName}` : 'No target';

    let actionLine: string | null = null;
    let actionSub: string | null = null;
    let actionColor = u.team === 'ally' ? COLORS.allyArea : COLORS.danger;
    let actionPct: number | null = null;

    const fg = u.actions.foreground;
    const aura = u.actions.aura;
    if (fg) {
      const tl = computeActionTimeline(fg, obs.tick, tuning, obs.deliveries);
      const rem = tl.phaseRemainingTicks !== null ? formatTickDuration(tl.phaseRemainingTicks) : '∞';
      const smoothAlpha = !state.paused ? Math.max(0, Math.min(0.9999, state.subTickAlpha ?? 0)) : 0;
      actionPct = fg.totalTicks
        ? Math.max(0, Math.min(1, (fg.elapsedTicks + smoothAlpha) / fg.totalTicks))
        : 1;
      if (tl.isRecovering) {
        actionColor = COLORS.textMuted;
        actionLine = compact ? `REC ${rem}` : `${fg.displayName} REC ${rem}`;
      } else if (tl.remainingImpactCount <= 0) {
        actionColor = COLORS.textMuted;
        actionLine = compact ? `${fg.phase.toUpperCase()} ${rem}` : `${fg.displayName} (done)`;
      } else {
        const hitBit =
          tl.nextImpactTick !== null
            ? ` ${tl.isSweep ? 'SWEEP' : 'HIT'} ${formatTickDuration(Math.max(0, tl.nextImpactTick - obs.tick))}`
            : '';
        actionLine = compact ? `${fg.phase.toUpperCase()} ${rem}${hitBit}` : fg.displayName;
        if (!compact) {
          actionSub = `${fg.phase.toUpperCase()} ${rem}${hitBit}${tl.recoveryEndTick !== null ? ` · end ${formatTickBoundary(tl.recoveryEndTick)}` : ''}`;
        }
      }
    } else if (aura) {
      actionColor = COLORS.taunt;
      if (aura.totalTicks !== null) {
        const remTicks = Math.max(0, aura.totalTicks - aura.elapsedTicks);
        actionLine = `AEGIS ${formatTickDuration(remTicks)}`;
        actionPct = Math.max(0, Math.min(1, aura.elapsedTicks / Math.max(1, aura.totalTicks)));
      } else {
        actionLine = 'AEGIS ∞';
      }
    }

    const displayHeaderName =
      u.team === 'ally'
        ? `[${unitGlyph(u)}] ${u.displayName.toUpperCase()}`
        : u.displayName.toUpperCase();

    ctx.font = `700 9.5px ${FONT_MONO}`;
    const nameStr = exposedTag ? `${displayHeaderName} ${exposedTag}` : displayHeaderName;
    const headerW = ctx.measureText(`${nameStr} ${u.resources.hp}/${u.resources.maxHp}`).width;
    ctx.font = `600 8.5px ${FONT_MONO}`;
    const tagText = statusTags.map((t) => t.text).join(' ');
    const tagW = statusTags.length > 0 ? ctx.measureText(tagText).width : 0;
    const tgtW = compact ? 0 : ctx.measureText(tgtText).width;
    ctx.font = `700 8.5px ${FONT_MONO}`;
    const actW = actionLine ? ctx.measureText(actionLine).width : 0;
    const actSubW = actionSub ? ctx.measureText(actionSub).width : 0;

    const maxAllowedInner = compact ? 136 : 194;
    const sameRowTagFit = compact || statusTags.length === 0 || tagW + tgtW + 14 <= maxAllowedInner;
    const contentW = Math.max(
      compact ? 86 : 112,
      headerW + 10,
      sameRowTagFit ? tagW + tgtW + 12 : Math.max(tagW, tgtW) + 4,
      actW,
      actSubW
    );
    const w = Math.ceil(Math.min(maxAllowedInner + 10, contentW + 10));

    let h = compact ? 28 : 40;
    if (!compact) {
      h += 11; // target row
      if (statusTags.length > 0 && !sameRowTagFit) h += 10;
    } else if (statusTags.length > 0) {
      h += 11;
    }
    if (actionLine) h += 12;
    if (actionSub) h += 11;
    if (actionPct !== null) h += 4;

    return {
      u,
      priority,
      anchorX: c.x,
      anchorY: c.y,
      anchorRadius: r + 9,
      w,
      h,
      compact,
      dimmed,
      lines: {
        name: displayHeaderName,
        hpText: `${u.resources.hp}/${u.resources.maxHp}`,
        exposedTag,
        statusTags,
        targetText: tgtText,
        targetColor: u.forcedTargetId ? COLORS.taunt : COLORS.textMuted,
        actionLine,
        actionColor,
        actionPct,
        actionSub,
      },
    };
  }

  private drawLeaderClipped(
    ctx: CanvasRenderingContext2D,
    bodyMasks: ReadonlyArray<CircleExclusion>,
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    color: string,
    alpha = 0.55
  ): void {
    ctx.save();
    // Clip around protected unit body/facing masks so leader lines never obscure IDs or pointers
    ctx.beginPath();
    ctx.rect(0, 0, this.width, this.height);
    for (const m of bodyMasks) {
      ctx.moveTo(m.x + m.r, m.y);
      ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
    }
    ctx.clip('evenodd');
    ctx.strokeStyle = color;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(fromX, fromY);
    ctx.lineTo(toX, toY);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  render(state: ViewRenderState): void {
    const { tuning, speed } = state;
    const frame = buildCombatDisplayFrame(
      state.obs,
      state.prevObs,
      state.paused,
      state.subTickAlpha ?? 0
    );
    const displayTime = frame.displayTick;
    const obs = frame.displayed;
    this.arenaWidth = Math.max(1000, obs.arena.width);
    this.arenaDepth = Math.max(1000, obs.arena.depth);
    const domExclusions = state.domExclusions ?? [];
    if (!this.hasFittedOnce) {
      this.fitArena(obs.arena.width, obs.arena.depth, domExclusions);
    }

    // Project shared smooth-interpolated projectiles into 2D screen space (§10.2)
    interface RenderProjectile {
      id: number;
      type: 'direct' | 'arc';
      team: 'ally' | 'enemy';
      filter: DeliveryFilter;
      pos: Vec3;
      start: Vec3;
      path3: Vec3[] | null;
      screenX: number;
      screenY: number;
      shadowX: number;
      shadowY: number;
    }
    const renderProjectiles: RenderProjectile[] = frame.projectiles.map((p) => {
      const G = this.worldToScreen(p.pos.x, p.pos.z);
      const sy = p.type === 'arc' ? G.y - 0.55 * p.pos.y * this.camera.pxPerMm : G.y;
      return {
        id: p.id,
        type: p.type,
        team: p.team,
        filter: p.filter,
        pos: p.pos,
        start: p.start,
        path3: p.path3,
        screenX: G.x,
        screenY: sy,
        shadowX: G.x,
        shadowY: G.y,
      };
    });
    const renderZones: ActiveZoneState[] = frame.zones;
    const activeVisualEvents: VisualEvent[] = frame.visualEvents;

    const safeBounds = computeSafeBounds(this.width, this.height, domExclusions);
    const mode = this.getMode(state);
    const byId = new Map<string, UnitObservation>();
    const canonIndex = new Map<string, number>();
    obs.units.forEach((u, idx) => {
      byId.set(u.id, u);
      canonIndex.set(u.id, idx);
    });

    const aimRelevant = mode === 'aiming' ? this.getAimRelevantIds(obs, state.targetingMode) : null;
    const living = obs.units.filter((u) => u.alive);

    const ctx = this.ctx;
    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    // =========================================================================
    // LAYER 1: Ground, grid & arena border
    // =========================================================================
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, this.width, this.height);

    const tl = this.worldToScreen(0, 0);
    const br = this.worldToScreen(obs.arena.width, obs.arena.depth);
    const arenaW = br.x - tl.x;
    const arenaH = br.y - tl.y;

    ctx.fillStyle = COLORS.arenaFloor;
    ctx.fillRect(tl.x, tl.y, arenaW, arenaH);

    ctx.lineWidth = 1;
    for (let x = 0; x <= obs.arena.width; x += 1000) {
      const p = this.worldToScreen(x, 0);
      ctx.strokeStyle = x % 4000 === 0 ? COLORS.gridMajor : COLORS.gridLine;
      ctx.beginPath();
      ctx.moveTo(p.x, tl.y);
      ctx.lineTo(p.x, br.y);
      ctx.stroke();
    }
    for (let z = 0; z <= obs.arena.depth; z += 1000) {
      const p = this.worldToScreen(0, z);
      ctx.strokeStyle = z % 4000 === 0 ? COLORS.gridMajor : COLORS.gridLine;
      ctx.beginPath();
      ctx.moveTo(tl.x, p.y);
      ctx.lineTo(br.x, p.y);
      ctx.stroke();
    }

    // Meter coordinate ruler marks (skip any obscured by visible DOM chrome/banner/popover)
    ctx.fillStyle = 'rgba(153, 174, 199, 0.58)';
    ctx.font = `600 9.5px ${FONT_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    for (let x = 0; x <= obs.arena.width; x += 4000) {
      const p = this.worldToScreen(x, 0);
      const txt = `${x / 1000}m`;
      const rw = ctx.measureText(txt).width + 4;
      const rRect: LayoutRect = { x: p.x - rw / 2, y: tl.y - 14, w: rw, h: 12 };
      if (domExclusions.some((d) => rectsOverlap(rRect, d, 2))) continue;
      ctx.fillText(txt, p.x, tl.y - 5);
    }
    ctx.textAlign = 'right';
    for (let z = 0; z <= obs.arena.depth; z += 4000) {
      const p = this.worldToScreen(0, z);
      const txt = `${z / 1000}m`;
      const rw = ctx.measureText(txt).width + 4;
      const rRect: LayoutRect = { x: tl.x - rw - 3, y: p.y - 6, w: rw, h: 12 };
      if (domExclusions.some((d) => rectsOverlap(rRect, d, 2))) continue;
      ctx.fillText(txt, tl.x - 5, p.y + 3);
    }

    ctx.strokeStyle = COLORS.arenaBorder;
    ctx.lineWidth = 2;
    ctx.strokeRect(tl.x, tl.y, arenaW, arenaH);

    // =========================================================================
    // LAYER 1.5: v6 Greybox Terrain (Platforms, Ramps, Terrain Zones, Dynamic Hazards, Waves)
    // =========================================================================
    const alliesList = obs.units.filter((u) => u.team === 'ally');
    if (
      obs.schemaVersion === 6 ||
      (obs.platforms && obs.platforms.length > 0) ||
      (obs.ramps && obs.ramps.length > 0) ||
      (obs.terrainZones && obs.terrainZones.length > 0) ||
      (obs.dynamicHazards && obs.dynamicHazards.length > 0)
    ) {
      this.drawGreyboxTerrain2D(ctx, obs, displayTime);
    }

    // =========================================================================
    // LAYER 2: Obstacles & destructible cover (reserve intersected in Aiming)
    // =========================================================================
    const aimTerrain = mode === 'aiming' ? state.targetingMode?.preview?.terrain : undefined;
    const terrainLabelCandidates: Array<{ id: string; text: string; color: string; x: number; y: number }> = [];
    const obstacleExclusions: LayoutRect[] = [];

    for (const o of obs.obstacles) {
      if (o.destroyed) continue;
      const p0 = this.worldToScreen(o.minX, o.minZ);
      const p1 = this.worldToScreen(o.maxX, o.maxZ);
      const w = p1.x - p0.x;
      const h = p1.y - p0.y;

      const isBlocked = aimTerrain?.blockedBy === o.id;
      const isCovered = aimTerrain?.coveredBy.includes(o.id) ?? false;
      const isArcOver = aimTerrain?.arcOverWalls.includes(o.id) ?? false;
      const isDamaged = aimTerrain?.obstacles.some((d) => d.id === o.id) ?? false;

      // Reserve ALL intact obstacles across ALL modes so plates/labels never mask walls or cover!
      obstacleExclusions.push({ x: p0.x - 2, y: p0.y - 2, w: w + 4, h: h + 4 });

      ctx.fillStyle = o.kind === 'high' ? COLORS.highObstacle : COLORS.lowObstacle;
      ctx.fillRect(p0.x, p0.y, w, h);

      if (isBlocked) {
        ctx.fillStyle = 'rgba(255, 75, 85, 0.35)';
        ctx.fillRect(p0.x, p0.y, w, h);
        ctx.strokeStyle = COLORS.danger;
        ctx.lineWidth = 3;
      } else if (isArcOver) {
        ctx.fillStyle = 'rgba(85, 223, 255, 0.22)';
        ctx.fillRect(p0.x, p0.y, w, h);
        ctx.strokeStyle = COLORS.allyArea;
        ctx.lineWidth = 2.5;
        ctx.setLineDash([6, 4]);
      } else if (isCovered || isDamaged) {
        ctx.fillStyle = 'rgba(255, 184, 77, 0.26)';
        ctx.fillRect(p0.x, p0.y, w, h);
        ctx.strokeStyle = COLORS.breakBar;
        ctx.lineWidth = 2.5;
        ctx.setLineDash([5, 3]);
      } else {
        ctx.strokeStyle = o.kind === 'high' ? '#9cb2c9' : '#d2dce6';
        ctx.lineWidth = o.kind === 'high' ? 2 : 1.5;
        if (o.kind === 'low') ctx.setLineDash([5, 3]);
      }
      ctx.strokeRect(p0.x, p0.y, w, h);
      ctx.setLineDash([]);

      const cx = p0.x + w / 2;
      const cy = p0.y + h / 2;
      if (o.maxHp > 0) {
        const hpRatio = Math.max(0, Math.min(1, o.hp / o.maxHp));
        const bw = Math.max(26, Math.min(w - 6, 54));
        const bx = cx - bw / 2;
        const by = cy - 3;
        ctx.fillStyle = 'rgba(0,0,0,0.72)';
        ctx.fillRect(bx - 1, by - 1, bw + 2, 7);
        ctx.fillStyle = hpRatio > 0.6 ? '#f0c96e' : hpRatio > 0.3 ? '#ff944d' : '#ff4b55';
        ctx.fillRect(bx, by, Math.round(bw * hpRatio), 5);
      }
      if (o.kind === 'high' && w >= 36 && h >= 28) {
        ctx.fillStyle = '#e8f1fa';
        ctx.font = `700 8.5px ${FONT_MONO}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('WALL', cx, cy);
      } else if (o.maxHp > 0) {
        terrainLabelCandidates.push({
          id: `obs_${o.id}`,
          text: `${o.id} ${o.hp}/${o.maxHp}`,
          color: '#eef5ff',
          x: cx,
          y: p0.y - 6,
        });
      }
    }

    // =========================================================================
    // LAYER 3: Planned movement paths & queued dotted lines (FIFO badges placed by solver!)
    // =========================================================================
    const queueJobs: QueueMarkerJob[] = [];

    for (const u of living) {
      const isSelected = u.id === state.selectedActorId;
      const isInspected = u.id === state.inspectedUnitId;
      const isRelevant = !aimRelevant || aimRelevant.has(u.id);

      if (u.currentPath.length >= 2) {
        const moveColor = u.team === 'ally' ? COLORS.playerMove : COLORS.enemyMove;
        ctx.save();
        ctx.globalAlpha =
          mode === 'aiming' && !isRelevant
            ? 0.25
            : isSelected || isInspected
              ? 0.94
              : mode === 'paused'
                ? u.team === 'ally'
                  ? 0.86
                  : 0.78
                : u.team === 'ally'
                  ? 0.76
                  : 0.58;
        ctx.strokeStyle = moveColor;
        ctx.lineWidth = isSelected ? 2.2 : isInspected ? 1.9 : 1.6;
        ctx.setLineDash([7, 5]);
        ctx.beginPath();
        u.currentPath.forEach((wp, idx) => {
          const sp = this.worldToScreen(wp.x, wp.z);
          if (idx === 0) ctx.moveTo(sp.x, sp.y);
          else ctx.lineTo(sp.x, sp.y);
        });
        ctx.stroke();
        ctx.setLineDash([]);
        const end = u.currentPath[u.currentPath.length - 1];
        const ep = this.worldToScreen(end.x, end.z);
        ctx.strokeStyle = moveColor;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(ep.x, ep.y, isSelected ? 4.5 : 3.2, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      if (mode === 'paused' && u.queue.length > 0) {
        let prevPt: Vec2 =
          u.currentPath.length > 0 ? u.currentPath[u.currentPath.length - 1] : { x: u.body.x, z: u.body.z };
        u.queue.forEach((qCmd, qIdx) => {
          const raw = qCmd.kind === 'queue' ? qCmd.command : qCmd;
          let dest: Vec2 | null = null;
          let color = COLORS.playerMove;
          let isUnitOrSelf = false;
          let targetBodyR = 0;
          let linkedGlyph = '';
          let summaryAction: string = raw.kind.toUpperCase();

          if (raw.kind === 'move') {
            dest = raw.pos;
            color = COLORS.playerMove;
            summaryAction = `MOVE (${formatMm(raw.pos.x)},${formatMm(raw.pos.z)})`;
          } else if (raw.kind === 'focus' || raw.kind === 'flank' || raw.kind === 'kite') {
            const tgt = byId.get(raw.targetId);
            if (tgt) {
              dest = { x: tgt.body.x, z: tgt.body.z };
              isUnitOrSelf = true;
              targetBodyR = Math.max(8, tgt.body.radius * this.camera.pxPerMm);
              linkedGlyph = unitGlyph(tgt, alliesList);
              summaryAction = `${raw.kind.toUpperCase()} ${tgt.displayName}`;
            }
            color = COLORS.playerAttack;
          } else if (raw.kind === 'cast') {
            color = COLORS.playerAttackSkill;
            if (raw.target.kind === 'point') {
              dest = raw.target.pos;
              summaryAction = `CAST ${raw.slot} (${formatMm(raw.target.pos.x)},${formatMm(raw.target.pos.z)})`;
            } else if (raw.target.kind === 'unit') {
              const tgt = byId.get(raw.target.id);
              if (tgt) {
                dest = { x: tgt.body.x, z: tgt.body.z };
                isUnitOrSelf = true;
                targetBodyR = Math.max(8, tgt.body.radius * this.camera.pxPerMm);
                linkedGlyph = unitGlyph(tgt, alliesList);
                summaryAction = `CAST ${raw.slot} ${tgt.displayName}`;
              }
            } else {
              dest = { x: u.body.x, z: u.body.z };
              isUnitOrSelf = true;
              targetBodyR = Math.max(8, u.body.radius * this.camera.pxPerMm);
              summaryAction = `CAST ${raw.slot} self`;
            }
          } else if (raw.kind === 'hold' || raw.kind === 'stop') {
            dest = { x: prevPt.x, z: prevPt.z };
            isUnitOrSelf = true;
            targetBodyR = Math.max(8, u.body.radius * this.camera.pxPerMm);
            color = '#99aec7';
          }

          if (!dest) return;
          const a = this.worldToScreen(prevPt.x, prevPt.z);
          const b = this.worldToScreen(dest.x, dest.z);
          if (Math.hypot(b.x - a.x, b.y - a.y) > 2) {
            ctx.save();
            ctx.strokeStyle = color;
            ctx.globalAlpha = 0.72;
            ctx.lineWidth = 1.5;
            ctx.setLineDash([2, 4]);
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.restore();
          }
          const label = linkedGlyph ? `#${qIdx + 1}→${linkedGlyph}` : `#${qIdx + 1}`;
          ctx.font = `800 8px ${FONT_MONO}`;
          const bw = Math.max(17, Math.ceil(ctx.measureText(label).width + 6));
          const bh = 13;
          queueJobs.push({
            id: `q_${u.id}_${qIdx + 1}`,
            anchorX: b.x,
            anchorY: b.y,
            anchorRadius: isUnitOrSelf ? targetBodyR + 10 : 6,
            color,
            label,
            summary: `${unitGlyph(u, alliesList)} #${qIdx + 1}: ${summaryAction}`,
            w: bw,
            h: bh,
          });
          prevPt = dest;
        });
      }
    }

    // =========================================================================
    // LAYER 4: Committed enemy & allied danger fills and high-contrast boundaries
    // =========================================================================
    const telegraphJobs: TelegraphJob[] = [];
    const telegraphMarkers: CircleExclusion[] = [];
    const dangerContours: DangerContour[] = [];
    const groundLockMarkers: GroundLockMarker[] = [];

    const processCommitted = (isEnemy: boolean) => {
      for (const u of living) {
        if ((u.team === 'enemy') !== isEnemy) continue;
        const fg = u.actions.foreground;
        if (!fg || (fg.phase !== 'cast' && fg.phase !== 'channel')) continue;
        const tl = computeActionTimeline(fg, obs.tick, tuning, obs.deliveries);
        if (tl.isRecovering || tl.remainingImpactCount <= 0 || tl.nextImpactTick === null) continue;

        const actionDeliveries = obs.deliveries.filter((d) => d.actionId === fg.instanceId);
        const firstDel = actionDeliveries.length > 0 ? actionDeliveries[0] : null;
        // For dashes, fg.footprint carries the COMPLETE remaining swept lane (not a single tick slice)!
        const fp =
          fg.footprint.kind === 'capsule' || firstDel?.type === 'dash'
            ? fg.footprint
            : firstDel
              ? firstDel.footprint
              : fg.footprint;
        if (fp.kind === 'none' || fp.kind === 'aura') continue;

        const stroke = isEnemy ? COLORS.danger : COLORS.allyArea;
        const fill = isEnemy ? 'rgba(255, 75, 85, 0.20)' : 'rgba(85, 223, 255, 0.16)';
        const casterPt = this.worldToScreen(u.body.x, u.body.z);
        let labelAnchor: { x: number; y: number } | null = null;
        let markLine: string | null = null;

        if (isEnemy) {
          const mark = state.originalMarks.get(fg.instanceId);
          if (mark?.targetId) {
            const markName = byId.get(mark.targetId)?.displayName ?? mark.targetId;
            if (fg.footprint.kind === 'circle' && fg.footprint.originRadius === 0) {
              markLine = `Mark: ${markName} (${formatMm(fg.footprint.center.x)}, ${formatMm(fg.footprint.center.z)})`;
            } else {
              markLine = `Mark: ${markName}`;
            }
          }
        }

        ctx.save();
        if (firstDel && firstDel.type === 'lunge') {
          // Committed lunge: draw projected lunge path, stop disk, and projected 90° cone from delivery forecast
          if (firstDel.path3.length >= 2) {
            ctx.strokeStyle = stroke;
            ctx.lineWidth = 2;
            ctx.setLineDash([4, 3]);
            ctx.beginPath();
            firstDel.path3.forEach((pt, idx) => {
              const p = this.worldToScreen(pt.x, pt.z);
              if (idx === 0) ctx.moveTo(p.x, p.y);
              else ctx.lineTo(p.x, p.y);
            });
            ctx.stroke();
            ctx.setLineDash([]);
          }
          if (fp.kind === 'cone') {
            const o = this.worldToScreen(fp.origin.x, fp.origin.z);
            const r = (fp.range + fp.originRadius) * this.camera.pxPerMm;
            const baseAngle = Math.atan2(fp.heading.z, fp.heading.x);
            const half = Math.PI / 4;
            ctx.fillStyle = fill;
            ctx.strokeStyle = stroke;
            ctx.lineWidth = 2.2;
            ctx.beginPath();
            ctx.moveTo(o.x, o.y);
            ctx.arc(o.x, o.y, r, baseAngle - half, baseAngle + half);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
            dangerContours.push({
              kind: 'cone',
              ox: o.x,
              oy: o.y,
              r,
              startAngle: baseAngle - half,
              endAngle: baseAngle + half,
            });
            labelAnchor = {
              x: o.x + Math.cos(baseAngle) * r * 0.72,
              y: o.y + Math.sin(baseAngle) * r * 0.72,
            };
            telegraphMarkers.push({ x: o.x, y: o.y, r: 8 });
          } else {
            const imp = this.worldToScreen(firstDel.impactPos.x, firstDel.impactPos.z);
            labelAnchor = { x: imp.x, y: imp.y };
          }
        } else if (firstDel && firstDel.type === 'direct' && fp.kind === 'circle') {
          // Committed direct shot: dashed flight lane + projected splash circle at forecast impact center
          const c = this.worldToScreen(fp.center.x, fp.center.z);
          const r = (fp.radius + fp.originRadius) * this.camera.pxPerMm;
          ctx.strokeStyle = stroke;
          ctx.lineWidth = 1.8;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.moveTo(casterPt.x, casterPt.y);
          ctx.lineTo(c.x, c.y);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = fill;
          ctx.strokeStyle = stroke;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          dangerContours.push({ kind: 'circle', cx: c.x, cy: c.y, r });
          telegraphMarkers.push({ x: c.x, y: c.y, r: 8 });
          labelAnchor = { x: c.x, y: c.y };
        } else if (fp.kind === 'unit') {
          const tgt = byId.get(fp.targetId);
          if (tgt && tgt.alive) {
            const tp = this.worldToScreen(tgt.body.x, tgt.body.z);
            ctx.strokeStyle = stroke;
            ctx.lineWidth = 2;
            ctx.setLineDash([4, 3]);
            ctx.beginPath();
            ctx.moveTo(casterPt.x, casterPt.y);
            ctx.lineTo(tp.x, tp.y);
            ctx.stroke();
            ctx.setLineDash([]);
            labelAnchor = { x: (casterPt.x + tp.x) / 2, y: (casterPt.y + tp.y) / 2 };
          } else {
            labelAnchor = { x: casterPt.x, y: casterPt.y };
          }
        } else if (fp.kind === 'circle') {
          const c = this.worldToScreen(fp.center.x, fp.center.z);
          const r = (fp.radius + fp.originRadius) * this.camera.pxPerMm;
          const intendedLockCenter =
            fg.footprint.kind === 'circle' && fg.footprint.originRadius === 0
              ? fg.footprint.center
              : null;
          const isShortIntercept =
            intendedLockCenter !== null &&
            (intendedLockCenter.x !== fp.center.x || intendedLockCenter.z !== fp.center.z);

          ctx.fillStyle = fill;
          ctx.strokeStyle = stroke;
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          dangerContours.push({ kind: 'circle', cx: c.x, cy: c.y, r });

          if (fp.originRadius === 0) {
            const lockWorld = intendedLockCenter ?? fp.center;
            const lockScr = this.worldToScreen(lockWorld.x, lockWorld.z);

            ctx.strokeStyle = isEnemy ? 'rgba(255, 75, 85, 0.72)' : 'rgba(85, 223, 255, 0.72)';
            ctx.lineWidth = 1.5;
            ctx.setLineDash([5, 4]);
            ctx.beginPath();
            ctx.moveTo(casterPt.x, casterPt.y);
            ctx.lineTo(c.x, c.y);
            ctx.stroke();
            ctx.setLineDash([]);

            if (isShortIntercept) {
              // Separate original ground LOCK from actual early contact burst!
              ctx.strokeStyle = 'rgba(255, 184, 77, 0.82)';
              ctx.lineWidth = 1.5;
              ctx.setLineDash([3, 3]);
              ctx.beginPath();
              ctx.moveTo(c.x, c.y);
              ctx.lineTo(lockScr.x, lockScr.y);
              ctx.stroke();
              ctx.setLineDash([]);
              // Small impact contact cross at actual burst center
              ctx.strokeStyle = COLORS.breakBar;
              ctx.lineWidth = 2;
              ctx.beginPath();
              ctx.moveTo(c.x - 5, c.y - 5);
              ctx.lineTo(c.x + 5, c.y + 5);
              ctx.moveTo(c.x + 5, c.y - 5);
              ctx.lineTo(c.x - 5, c.y + 5);
              ctx.stroke();
            }

            // Ground-lock marker ALWAYS stays at the original intended ground LOCK center!
            groundLockMarkers.push({
              id: `lock_${u.id}_${fg.instanceId}`,
              x: lockScr.x,
              y: lockScr.y,
              color: stroke,
              isEnemy,
              summary: `${u.displayName} (${formatMm(lockWorld.x)}, ${formatMm(lockWorld.z)})`,
            });
            telegraphMarkers.push({ x: lockScr.x, y: lockScr.y, r: 10 });
          }
          labelAnchor = { x: c.x, y: c.y };
        } else if (fp.kind === 'cone') {
          const o = this.worldToScreen(fp.origin.x, fp.origin.z);
          const r = (fp.range + fp.originRadius) * this.camera.pxPerMm;
          const baseAngle = Math.atan2(fp.heading.z, fp.heading.x);
          const half = fp.degrees === 120 ? Math.PI / 3 : Math.PI / 4;
          ctx.fillStyle = fill;
          ctx.strokeStyle = stroke;
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.moveTo(o.x, o.y);
          ctx.arc(o.x, o.y, r, baseAngle - half, baseAngle + half);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          dangerContours.push({
            kind: 'cone',
            ox: o.x,
            oy: o.y,
            r,
            startAngle: baseAngle - half,
            endAngle: baseAngle + half,
          });
          labelAnchor = {
            x: o.x + Math.cos(baseAngle) * r * 0.78,
            y: o.y + Math.sin(baseAngle) * r * 0.78,
          };
          telegraphMarkers.push({ x: labelAnchor.x, y: labelAnchor.y, r: 8 });
        } else if (fp.kind === 'capsule') {
          if (fg.dashStopped) {
            const c = this.worldToScreen(fp.from.x, fp.from.z);
            const r = fp.radius * this.camera.pxPerMm;
            ctx.fillStyle = fill;
            ctx.strokeStyle = stroke;
            ctx.lineWidth = 2.4;
            ctx.setLineDash([4, 3]);
            ctx.beginPath();
            ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.setLineDash([]);
            dangerContours.push({ kind: 'circle', cx: c.x, cy: c.y, r });
            labelAnchor = { x: c.x, y: c.y };
            telegraphMarkers.push({ x: c.x, y: c.y, r: 10 });
          } else {
            this.drawCapsule(ctx, fp.from, fp.to, fp.radius, fill, stroke);
            const a = this.worldToScreen(fp.from.x, fp.from.z);
            const b = this.worldToScreen(fp.to.x, fp.to.z);
            dangerContours.push({
              kind: 'capsule',
              ax: a.x,
              ay: a.y,
              bx: b.x,
              by: b.y,
              r: fp.radius * this.camera.pxPerMm,
            });
            labelAnchor = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
            telegraphMarkers.push({ x: b.x, y: b.y, r: 8 });
          }
        }
        ctx.restore();

        if (labelAnchor) {
          const d = Math.max(0, tl.nextImpactTick - obs.tick);
          let rawLines: Array<{ text: string; color: string; bold?: boolean }>;
          if (tl.isSweep) {
            const firstT = tl.remainingImpactTicks[0];
            const lastT = tl.remainingImpactTicks[tl.remainingImpactTicks.length - 1];
            const stoppedNote = fg.dashStopped ? ' · stopped' : '';
            rawLines = [
              { text: `${u.displayName}: ${fg.displayName}`, color: '#ffffff', bold: true },
              {
                text: `SWEEP ${formatTickBoundary(firstT)}..${formatTickBoundary(lastT)} · ${tl.remainingImpactCount} checks${stoppedNote}`,
                color: stroke,
              },
              {
                text: `Next ${formatTickDuration(d)} · ${formatRealSeconds(d, speed)}`,
                color: COLORS.textMuted,
              },
            ];
          } else {
            rawLines = [
              { text: `${u.displayName}: ${fg.displayName}`, color: '#ffffff', bold: true },
              {
                text: `HIT ${formatTickDuration(d)} · ${formatRealSeconds(d, speed)} · ${tl.remainingImpactCount} left`,
                color: stroke,
              },
            ];
          }
          if (markLine) {
            rawLines.push({ text: markLine, color: '#ffd166' });
          }

          ctx.font = `700 9.5px ${FONT_MONO}`;
          const maxTgW = Math.min(260, Math.max(170, safeBounds.w * 0.34));
          const wrappedLines: Array<{ text: string; color: string; bold?: boolean }> = [];
          let measuredW = 0;
          for (const l of rawLines) {
            const parts = wrapTextMeasured(ctx, l.text, maxTgW);
            for (const p of parts) {
              wrappedLines.push({ text: p, color: l.color, bold: l.bold });
              measuredW = Math.max(measuredW, ctx.measureText(p).width);
            }
          }
          telegraphJobs.push({
            id: `tg_${u.id}_${fg.instanceId}`,
            isEnemy,
            caster: u,
            fg,
            actionId: fg.instanceId,
            nextImpactTick: tl.nextImpactTick,
            anchorX: labelAnchor.x,
            anchorY: labelAnchor.y,
            wrappedLines,
            stroke,
            w: Math.ceil(measuredW + 12),
            h: wrappedLines.length * 13 + 8,
          });
        }
      }
    };
    processCommitted(true);
    processCommitted(false);

    // LAYER 4.5: Live active zones (melee swings, lunges, Sentinel waves) & detached incoming landing zones (§10.2)
    for (const z of renderZones) {
      const isEnemy = z.team === 'enemy';
      const stroke = isEnemy ? COLORS.danger : COLORS.allyArea;
      const fp = z.footprint;
      const travelLen = Math.max(1, z.activeTick - z.launchTick);
      const activeLen = Math.max(1, z.endTick - z.activeTick);
      const isTraveling = displayTime < z.activeTick;
      const travelFrac = isTraveling
        ? Math.max(0, Math.min(1, (displayTime - z.launchTick) / travelLen))
        : 1;
      const fadeAlpha = isTraveling
        ? 0.22
        : 0.32 * Math.max(0, Math.min(1, (z.endTick - displayTime) / activeLen));

      ctx.save();
      if (fp.kind === 'cone') {
        const o = this.worldToScreen(fp.origin.x, fp.origin.z);
        const fullR = (fp.range + fp.originRadius) * this.camera.pxPerMm;
        const baseAngle = Math.atan2(fp.heading.z, fp.heading.x);
        const half = fp.degrees === 120 ? Math.PI / 3 : Math.PI / 4;

        // Full perimeter dashed outline
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.8;
        ctx.setLineDash([5, 3]);
        ctx.beginPath();
        ctx.moveTo(o.x, o.y);
        ctx.arc(o.x, o.y, fullR, baseAngle - half, baseAngle + half);
        ctx.closePath();
        ctx.stroke();
        ctx.setLineDash([]);

        // Expanding / fading fill
        const curR = fullR * travelFrac;
        if (curR > 1 && fadeAlpha > 0.005) {
          ctx.fillStyle = isEnemy ? `rgba(255, 75, 85, ${fadeAlpha.toFixed(3)})` : `rgba(85, 223, 255, ${fadeAlpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.moveTo(o.x, o.y);
          ctx.arc(o.x, o.y, curR, baseAngle - half, baseAngle + half);
          ctx.closePath();
          ctx.fill();
        }
        dangerContours.push({
          kind: 'cone',
          ox: o.x,
          oy: o.y,
          r: fullR,
          startAngle: baseAngle - half,
          endAngle: baseAngle + half,
        });
      } else if (fp.kind === 'capsule') {
        const fill = isEnemy
          ? `rgba(255, 75, 85, ${Math.max(0.16, fadeAlpha).toFixed(3)})`
          : `rgba(85, 223, 255, ${Math.max(0.16, fadeAlpha).toFixed(3)})`;
        this.drawCapsule(ctx, fp.from, fp.to, fp.radius, fill, stroke);
        const a = this.worldToScreen(fp.from.x, fp.from.z);
        const b = this.worldToScreen(fp.to.x, fp.to.z);
        dangerContours.push({
          kind: 'capsule',
          ax: a.x,
          ay: a.y,
          bx: b.x,
          by: b.y,
          r: fp.radius * this.camera.pxPerMm,
        });
      } else {
        const c = this.worldToScreen(fp.center.x, fp.center.z);
        const fullR = (fp.radius + fp.originRadius) * this.camera.pxPerMm;
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.8;
        ctx.setLineDash([5, 3]);
        ctx.beginPath();
        ctx.arc(c.x, c.y, fullR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);

        const curR = fullR * travelFrac;
        if (curR > 1 && fadeAlpha > 0.005) {
          ctx.fillStyle = isEnemy ? `rgba(255, 75, 85, ${fadeAlpha.toFixed(3)})` : `rgba(85, 223, 255, ${fadeAlpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(c.x, c.y, curR, 0, Math.PI * 2);
          ctx.fill();
        }
        dangerContours.push({ kind: 'circle', cx: c.x, cy: c.y, r: fullR });
      }
      ctx.restore();
    }

    // Draw projected burst outlines for ALL detached in-flight skill/basic shells (recovering or dead actors)
    const committedActionIds = new Set<number>();
    for (const u of living) {
      if (u.actions.foreground && (u.actions.foreground.phase === 'cast' || u.actions.foreground.phase === 'channel')) {
        committedActionIds.add(u.actions.foreground.instanceId);
      }
    }
    const detachedSeenActions = new Set<string>();
    for (const d of obs.deliveries) {
      if (d.projectileId === null) continue;
      if (d.actionId !== null && committedActionIds.has(d.actionId)) continue;
      if (d.footprint.kind !== 'circle') continue;
      const isEnemy = d.team === 'enemy';
      const stroke = isEnemy ? COLORS.danger : COLORS.allyArea;
      const c = this.worldToScreen(d.footprint.center.x, d.footprint.center.z);
      const r = (d.footprint.radius + d.footprint.originRadius) * this.camera.pxPerMm;
      ctx.save();
      ctx.fillStyle = isEnemy ? 'rgba(255, 75, 85, 0.16)' : 'rgba(85, 223, 255, 0.14)';
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
      dangerContours.push({ kind: 'circle', cx: c.x, cy: c.y, r });

      const detKey = d.actionId !== null ? `act_${d.actionId}` : `proj_${d.projectileId}`;
      if (d.source === 'skill' && !detachedSeenActions.has(detKey)) {
        detachedSeenActions.add(detKey);
        const caster = byId.get(d.actorId);
        if (caster) {
          // Preserve detached artillery LOCK reticle, badge, and early-contact connector until delivery resolves (§10)
          if (d.type === 'arc') {
            const mark = d.actionId !== null ? state.originalMarks.get(d.actionId) : undefined;
            const liveProj = obs.projectiles.find((p) => p.id === d.projectileId);
            const lockWorld = mark?.targetPos ?? liveProj?.aim ?? d.footprint.center;
            const lockScr = this.worldToScreen(lockWorld.x, lockWorld.z);
            const isShortIntercept =
              lockWorld.x !== d.footprint.center.x || lockWorld.z !== d.footprint.center.z;

            ctx.save();
            if (caster.alive) {
              const casterPt = this.worldToScreen(caster.body.x, caster.body.z);
              ctx.strokeStyle = isEnemy ? 'rgba(255, 75, 85, 0.55)' : 'rgba(85, 223, 255, 0.55)';
              ctx.lineWidth = 1.4;
              ctx.setLineDash([5, 4]);
              ctx.beginPath();
              ctx.moveTo(casterPt.x, casterPt.y);
              ctx.lineTo(c.x, c.y);
              ctx.stroke();
              ctx.setLineDash([]);
            }
            if (isShortIntercept) {
              ctx.strokeStyle = 'rgba(255, 184, 77, 0.82)';
              ctx.lineWidth = 1.5;
              ctx.setLineDash([3, 3]);
              ctx.beginPath();
              ctx.moveTo(c.x, c.y);
              ctx.lineTo(lockScr.x, lockScr.y);
              ctx.stroke();
              ctx.setLineDash([]);
              ctx.strokeStyle = COLORS.breakBar;
              ctx.lineWidth = 2;
              ctx.beginPath();
              ctx.moveTo(c.x - 5, c.y - 5);
              ctx.lineTo(c.x + 5, c.y + 5);
              ctx.moveTo(c.x + 5, c.y - 5);
              ctx.lineTo(c.x - 5, c.y + 5);
              ctx.stroke();
            }
            ctx.restore();

            groundLockMarkers.push({
              id: `lock_${d.actorId}_${d.actionId ?? d.projectileId}`,
              x: lockScr.x,
              y: lockScr.y,
              color: stroke,
              isEnemy,
              summary: `${caster.displayName} (${formatMm(lockWorld.x)}, ${formatMm(lockWorld.z)})`,
            });
            telegraphMarkers.push({ x: lockScr.x, y: lockScr.y, r: 10 });
          }

          const skName = (d.skillId && tuning.skills[d.skillId]?.displayName) || 'Incoming Shell';
          const sameGroup = obs.deliveries.filter(
            (x) => x.projectileId !== null && x.actionId === d.actionId && x.actorId === d.actorId
          );
          const eta = Math.max(0, d.impactTick - obs.tick);
          const rawLines: Array<{ text: string; color: string; bold?: boolean }> = [
            { text: `${caster.displayName}: ${skName}`, color: '#ffffff', bold: true },
            {
              text: `IN FLIGHT · HIT ${formatTickDuration(eta)} · ${formatRealSeconds(eta, speed)} · ${sameGroup.length} left`,
              color: stroke,
            },
          ];
          if (isEnemy && d.actionId !== null) {
            const mark = state.originalMarks.get(d.actionId);
            if (mark?.targetId) {
              const mn = byId.get(mark.targetId)?.displayName ?? mark.targetId;
              const liveProj = obs.projectiles.find((p) => p.id === d.projectileId);
              const lockPt = mark.targetPos ?? liveProj?.aim ?? d.footprint.center;
              rawLines.push({
                text: `Mark: ${mn} (${formatMm(lockPt.x)}, ${formatMm(lockPt.z)})`,
                color: '#ffd166',
              });
            }
          }
          ctx.font = `700 9.5px ${FONT_MONO}`;
          const maxTgW = Math.min(260, Math.max(170, safeBounds.w * 0.34));
          const wrappedLines: Array<{ text: string; color: string; bold?: boolean }> = [];
          let measuredW = 0;
          for (const l of rawLines) {
            const parts = wrapTextMeasured(ctx, l.text, maxTgW);
            for (const p of parts) {
              wrappedLines.push({ text: p, color: l.color, bold: l.bold });
              measuredW = Math.max(measuredW, ctx.measureText(p).width);
            }
          }
          telegraphJobs.push({
            id: `tg_det_${d.actorId}_${d.actionId ?? d.projectileId}`,
            isEnemy,
            caster,
            fg: null,
            actionId: d.actionId ?? d.projectileId,
            nextImpactTick: d.impactTick,
            anchorX: c.x,
            anchorY: c.y,
            wrappedLines,
            stroke,
            w: Math.ceil(measuredW + 12),
            h: wrappedLines.length * 13 + 8,
          });
          telegraphMarkers.push({ x: c.x, y: c.y, r: 10 });
        }
      }
    }

    // =========================================================================
    // LAYER 5: Active Directional Aegis Bulwark / Taunt Aura (clipped to arena!)
    // =========================================================================
    const tauntLabelCandidates: Array<{ id: string; text: string; anchorX: number; anchorY: number }> = [];
    ctx.save();
    ctx.beginPath();
    ctx.rect(tl.x, tl.y, arenaW, arenaH);
    ctx.clip();
    for (const u of living) {
      if (!u.actions.aura) continue;
      const fp = u.actions.aura.footprint;
      if (fp.kind !== 'aura') continue;
      const c = this.worldToScreen(fp.center.x, fp.center.z);
      const remTicks =
        u.actions.aura.totalTicks !== null
          ? Math.max(0, u.actions.aura.totalTicks - u.actions.aura.elapsedTicks)
          : null;
      const remLabel = remTicks !== null ? formatTickDuration(remTicks) : '∞';
      const heldNames =
        mode === 'paused' && fp.affectedIds.length > 0
          ? `: ${fp.affectedIds.map((id) => byId.get(id)?.displayName ?? id).join(', ')}`
          : ` (${fp.affectedIds.length} held)`;

      if (fp.degrees && fp.heading) {
        const baseAng = Math.atan2(fp.heading.z, fp.heading.x);
        const half = (fp.degrees * Math.PI) / 360;
        const tauntR = (fp.radius + fp.originRadius) * this.camera.pxPerMm;
        const pulseR = ((fp.pulseRange ?? fp.radius) + fp.originRadius) * this.camera.pxPerMm;
        const shieldR = (fp.shieldRadius ?? 1150) * this.camera.pxPerMm;

        // Outer 120° taunt cone
        ctx.fillStyle = 'rgba(255, 202, 88, 0.06)';
        ctx.beginPath();
        ctx.moveTo(c.x, c.y);
        ctx.arc(c.x, c.y, tauntR, baseAng - half, baseAng + half);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = 'rgba(255, 202, 88, 0.72)';
        ctx.lineWidth = 1.6;
        ctx.setLineDash([7, 5]);
        ctx.beginPath();
        ctx.moveTo(c.x, c.y);
        ctx.arc(c.x, c.y, tauntR, baseAng - half, baseAng + half);
        ctx.closePath();
        ctx.stroke();

        // Inner 120° kinetic pulse arc
        ctx.strokeStyle = 'rgba(85, 223, 255, 0.55)';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.arc(c.x, c.y, pulseR, baseAng - half, baseAng + half);
        ctx.stroke();
        ctx.setLineDash([]);

        // Bright frontal 120° mobile projectile shield arc + radial ribs
        ctx.fillStyle = 'rgba(85, 223, 255, 0.14)';
        ctx.beginPath();
        ctx.moveTo(c.x, c.y);
        ctx.arc(c.x, c.y, shieldR, baseAng - half, baseAng + half);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = '#6ce3ff';
        ctx.lineWidth = 4.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(c.x, c.y, shieldR, baseAng - half, baseAng + half);
        ctx.stroke();

        ctx.strokeStyle = '#ffdf78';
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.arc(c.x, c.y, shieldR, baseAng - half, baseAng + half);
        ctx.stroke();

        // 5 radial ribs inside shield arc
        const ribInner = Math.max(8, u.body.radius * this.camera.pxPerMm + 4);
        ctx.strokeStyle = 'rgba(130, 236, 255, 0.7)';
        ctx.lineWidth = 1.3;
        for (let rIdx = -2; rIdx <= 2; rIdx++) {
          const ribAng = baseAng + (rIdx / 2) * (half * 0.85);
          ctx.beginPath();
          ctx.moveTo(c.x + Math.cos(ribAng) * ribInner, c.y + Math.sin(ribAng) * ribInner);
          ctx.lineTo(c.x + Math.cos(ribAng) * shieldR, c.y + Math.sin(ribAng) * shieldR);
          ctx.stroke();
        }
        ctx.lineCap = 'butt';

        tauntLabelCandidates.push({
          id: `taunt_${u.id}`,
          text: `AEGIS ${remLabel}${heldNames}`,
          anchorX: c.x + Math.cos(baseAng) * shieldR,
          anchorY: c.y + Math.sin(baseAng) * shieldR,
        });
      } else {
        const rPx = (fp.radius + fp.originRadius) * this.camera.pxPerMm;
        ctx.fillStyle = 'rgba(255, 202, 88, 0.06)';
        ctx.beginPath();
        ctx.arc(c.x, c.y, rPx, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = COLORS.taunt;
        ctx.lineWidth = 2;
        ctx.setLineDash([8, 6]);
        ctx.beginPath();
        ctx.arc(c.x, c.y, rPx, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        tauntLabelCandidates.push({
          id: `taunt_${u.id}`,
          text: `AEGIS ${remLabel}${heldNames}`,
          anchorX: c.x,
          anchorY: c.y - rPx,
        });
      }
    }
    ctx.restore();

    // =========================================================================
    // Compute aiming ray obstacle crossing point (for bright X marker & exclusions)
    // =========================================================================
    let aimCrossing: { pt: Vec2; kind: 'blocked' | 'covered' | 'arc'; id: string } | null = null;
    if (mode === 'aiming' && state.targetingMode?.preview) {
      const tm = state.targetingMode;
      const tmPreview = tm.preview!;
      const actor = byId.get(tm.actorId);
      const tPt = tmPreview.targetPos ?? tm.hoverWorld;
      if (actor && tPt && tmPreview.terrain) {
        const terr = tmPreview.terrain;
        if (terr.blockedBy) {
          const obsObj = obs.obstacles.find((o) => o.id === terr.blockedBy && !o.destroyed);
          if (obsObj) {
            const hit = firstSegmentObstacleCrossing(actor.body, tPt, obsObj);
            if (hit) aimCrossing = { pt: hit, kind: 'blocked', id: obsObj.id };
          }
        } else if (terr.coveredBy.length > 0) {
          const obsObj = obs.obstacles.find((o) => o.id === terr.coveredBy[0] && !o.destroyed);
          if (obsObj) {
            const hit = firstSegmentObstacleCrossing(actor.body, tPt, obsObj);
            if (hit) aimCrossing = { pt: hit, kind: 'covered', id: obsObj.id };
          }
        } else if (terr.arcOverWalls.length > 0) {
          const obsObj = obs.obstacles.find((o) => o.id === terr.arcOverWalls[0] && !o.destroyed);
          if (obsObj) {
            const hit = firstSegmentObstacleCrossing(actor.body, tPt, obsObj);
            if (hit) aimCrossing = { pt: hit, kind: 'arc', id: obsObj.id };
          }
        }
      }
    }

    // =========================================================================
    // PRE-COMPUTE UNIFIED CSS-PX OCCUPANCY PLAN (§4.4)
    // =========================================================================
    const bodyMasks: CircleExclusion[] = [];
    const circleExclusions: CircleExclusion[] = [];
    for (const u of living) {
      const c = this.worldToScreen(u.body.x, u.body.z);
      const r = Math.max(8, u.body.radius * this.camera.pxPerMm);
      const mask = { x: c.x, y: c.y, r: r + 8 };
      bodyMasks.push(mask);
      circleExclusions.push(mask);
    }
    if (state.cursorScreen && (state.hoverUnitId || mode === 'aiming')) {
      circleExclusions.push({ x: state.cursorScreen.x, y: state.cursorScreen.y, r: 9 });
    }
    if (aimCrossing) {
      const cp = this.worldToScreen(aimCrossing.pt.x, aimCrossing.pt.z);
      circleExclusions.push({ x: cp.x, y: cp.y, r: 10 });
    }
    for (const m of telegraphMarkers) circleExclusions.push(m);
    const projectileExclusions: CircleExclusion[] = [];
    for (const rp of renderProjectiles) {
      const coreEx: CircleExclusion = { x: rp.screenX, y: rp.screenY, r: rp.type === 'arc' ? 8 : 7 };
      circleExclusions.push(coreEx);
      projectileExclusions.push(coreEx);
      if (rp.type === 'arc') {
        const shadEx: CircleExclusion = { x: rp.shadowX, y: rp.shadowY, r: 6 };
        circleExclusions.push(shadEx);
        projectileExclusions.push(shadEx);
      }
    }

    // Register ALL projected aim contours BEFORE placement so no plate, obstacle tag, or tooltip crosses them (§10)
    if (mode === 'aiming' && state.targetingMode?.preview?.ok) {
      const prev = state.targetingMode.preview;
      const registerFootprintContour = (fp: Footprint) => {
        if (fp.kind === 'circle') {
          const c = this.worldToScreen(fp.center.x, fp.center.z);
          const r = (fp.radius + fp.originRadius) * this.camera.pxPerMm;
          dangerContours.push({ kind: 'circle', cx: c.x, cy: c.y, r });
        } else if (fp.kind === 'cone') {
          const o = this.worldToScreen(fp.origin.x, fp.origin.z);
          const r = (fp.range + fp.originRadius) * this.camera.pxPerMm;
          const baseAngle = Math.atan2(fp.heading.z, fp.heading.x);
          const half = fp.degrees === 120 ? Math.PI / 3 : Math.PI / 4;
          dangerContours.push({
            kind: 'cone',
            ox: o.x,
            oy: o.y,
            r,
            startAngle: baseAngle - half,
            endAngle: baseAngle + half,
          });
        } else if (fp.kind === 'capsule') {
          const a = this.worldToScreen(fp.from.x, fp.from.z);
          const b = this.worldToScreen(fp.to.x, fp.to.z);
          dangerContours.push({
            kind: 'capsule',
            ax: a.x,
            ay: a.y,
            bx: b.x,
            by: b.y,
            r: fp.radius * this.camera.pxPerMm,
          });
        }
      };
      // For dashes, register the COMPLETE swept lane prev.footprint (not the single first-tick slice!)
      if (prev.footprint.kind === 'capsule') {
        registerFootprintContour(prev.footprint);
      } else if (prev.deliveries.length > 0) {
        registerFootprintContour(prev.deliveries[0].footprint);
      } else {
        registerFootprintContour(prev.footprint);
      }
    }

    const solver = new OccupancySolver(
      this.width,
      this.height,
      domExclusions,
      circleExclusions,
      obstacleExclusions,
      dangerContours
    );

    // 1. Aim tooltip (TRUE measured glyph-width wrapping + explicit invalid unit-target feedback!)
    let aimTooltipPlaced: PlacedLabel | null = null;
    let aimTooltipWrapped: Array<{ text: string; tone: ReturnType<typeof buildAimTooltipContent>['lines'][number]['tone'] }> = [];
    let aimTooltipAccent = '#55DFFF';
    let aimTooltipAnchor: { x: number; y: number } | null = null;
    let aimInvalidTarget = false;
    let wrongTeamHoverUnit: UnitObservation | null = null;
    if (
      mode === 'aiming' &&
      state.targetingMode &&
      !state.targetingMode.preview &&
      state.targetingMode.targetMode !== 'point' &&
      state.targetingMode.targetMode !== 'direction' &&
      state.targetingMode.hoverWorld
    ) {
      aimInvalidTarget = true;
      const probe = state.cursorScreen ?? this.worldToScreen(state.targetingMode.hoverWorld.x, state.targetingMode.hoverWorld.z);
      const wantTeam = state.targetingMode.targetMode === 'ally' ? 'ally' : 'enemy';
      const candidates = living
        .map((u, idx) => {
          const sp = this.worldToScreen(u.body.x, u.body.z);
          const rPx = Math.max(14, u.body.radius * this.camera.pxPerMm + 4);
          const d = Math.hypot(probe.x - sp.x, probe.y - sp.y);
          return { u, d, rPx, idx };
        })
        .filter((item) => item.d <= item.rPx && item.u.team !== wantTeam)
        .sort((a, b) => (a.d !== b.d ? a.d - b.d : a.idx - b.idx));
      wrongTeamHoverUnit = candidates.length > 0 ? candidates[0].u : null;
    }

    if (mode === 'aiming' && state.targetingMode?.preview) {
      const tm = state.targetingMode;
      const tmPreview = tm.preview!;
      const aimTooltipData = buildAimTooltipContent({
        actorId: tm.actorId,
        slot: tm.slot,
        skillId: tm.skillId,
        displayName: tm.displayName,
        preview: tmPreview,
        queuePreview: tm.queuePreview ?? null,
        obs: state.obs,
        tuning,
        speed,
        shiftQueue: state.shiftHeld,
      });
      aimTooltipAccent = aimTooltipData.accent;
      const tipWorld = tmPreview.targetPos ?? tm.hoverWorld;
      if (tipWorld) {
        aimTooltipAnchor = this.worldToScreen(tipWorld.x, tipWorld.z);
      } else if (state.cursorScreen) {
        aimTooltipAnchor = { ...state.cursorScreen };
      }
      if (aimTooltipAnchor) {
        ctx.font = `700 10px ${FONT_MONO}`;
        const maxInnerW = Math.min(400, Math.max(240, Math.floor(safeBounds.w * 0.48)));
        let measuredMaxW = 0;
        aimTooltipWrapped = [];
        for (const l of aimTooltipData.lines) {
          const parts = wrapTextMeasured(ctx, l.text, maxInnerW);
          for (const p of parts) {
            aimTooltipWrapped.push({ text: p, tone: l.tone });
            measuredMaxW = Math.max(measuredMaxW, ctx.measureText(p).width);
          }
        }
        const tw = Math.ceil(measuredMaxW + 16);
        const th = aimTooltipWrapped.length * 14 + 12;
        const aimDecisionSummary = aimTooltipData.lines
          .filter((l) => l.text !== 'current positions · other actions excluded')
          .map((l) => l.text)
          .join(' | ');
        aimTooltipPlaced = solver.place({
          kind: 'aim_tooltip',
          id: 'aim_tooltip',
          anchorX: aimTooltipAnchor.x,
          anchorY: aimTooltipAnchor.y,
          anchorRadius: 14,
          w: tw,
          h: th,
          strokeWidth: 2,
          allowGridFallback: true,
          recordOverflowOnFail: true,
          summary: aimDecisionSummary,
          color: aimTooltipAccent,
        });
      }
    } else if (aimInvalidTarget && state.targetingMode?.hoverWorld) {
      const tm = state.targetingMode;
      const hw = tm.hoverWorld!;
      aimTooltipAccent = COLORS.danger;
      aimTooltipAnchor = this.worldToScreen(hw.x, hw.z);
      const rawLines: Array<{ text: string; tone: ReturnType<typeof buildAimTooltipContent>['lines'][number]['tone'] }> = [
        { text: `[${tm.slot}] ${tm.displayName}`, tone: 'title' },
        { text: 'INVALID TARGET', tone: 'error' },
        wrongTeamHoverUnit
          ? {
              text: `${wrongTeamHoverUnit.displayName} is ${wrongTeamHoverUnit.team} · select a living ${tm.targetMode}`,
              tone: 'warn',
            }
          : {
              text: `No living ${tm.targetMode} under cursor · click a living ${tm.targetMode}`,
              tone: 'muted',
            },
      ];
      ctx.font = `700 10px ${FONT_MONO}`;
      const maxInnerW = Math.min(400, Math.max(240, Math.floor(safeBounds.w * 0.48)));
      let measuredMaxW = 0;
      aimTooltipWrapped = [];
      for (const l of rawLines) {
        const parts = wrapTextMeasured(ctx, l.text, maxInnerW);
        for (const p of parts) {
          aimTooltipWrapped.push({ text: p, tone: l.tone });
          measuredMaxW = Math.max(measuredMaxW, ctx.measureText(p).width);
        }
      }
      const tw = Math.ceil(measuredMaxW + 16);
      const th = aimTooltipWrapped.length * 14 + 12;
      aimTooltipPlaced = solver.place({
        kind: 'aim_tooltip',
        id: 'aim_tooltip',
        anchorX: aimTooltipAnchor.x,
        anchorY: aimTooltipAnchor.y,
        anchorRadius: 14,
        w: tw,
        h: th,
        strokeWidth: 2,
        allowGridFallback: true,
        recordOverflowOnFail: true,
        summary: aimTooltipWrapped.map((l) => l.text).join(' | '),
        color: COLORS.danger,
      });
    }

    // 1.5 Per-victim lunge badges (Ren Q positional tiers & Kurumi E interrupt verdicts, §10.1)
    const placedAimBadges: Array<{
      text: string;
      color: string;
      rect: PlacedLabel;
      anchorX: number;
      anchorY: number;
    }> = [];
    if (mode === 'aiming' && state.targetingMode?.preview?.ok) {
      const prev = state.targetingMode.preview;
      const skillCfg = tuning.skills[state.targetingMode.skillId];
      if (skillCfg?.delivery.type === 'lunge') {
        for (const vid of prev.affectedIds) {
          const vu = byId.get(vid);
          if (!vu || !vu.alive) continue;
          let badgeText = '';
          let badgeColor = COLORS.allyArea;
          if (prev.positionClasses[vid]) {
            const cls = prev.positionClasses[vid];
            badgeText = cls.toUpperCase();
            badgeColor = cls === 'rear' ? '#68EFAD' : cls === 'flank' ? '#FFD166' : '#FF8C66';
          } else if (prev.interrupts[vid]) {
            const iv = prev.interrupts[vid];
            if (iv.verdict === 'kill') {
              badgeText = 'KILL';
              badgeColor = '#68EFAD';
            } else if (iv.verdict === 'break') {
              badgeText = 'BREAK';
              badgeColor = COLORS.broken;
            } else if (iv.verdict === 'interrupt') {
              badgeText = 'INT';
              badgeColor = COLORS.allyArea;
            } else if (iv.verdict === 'tooLate') {
              badgeText = 'LATE';
              badgeColor = COLORS.danger;
            }
          }
          if (!badgeText) continue;
          const vsp = this.worldToScreen(vu.body.x, vu.body.z);
          const vr = Math.max(8, vu.body.radius * this.camera.pxPerMm);
          ctx.font = `800 8px ${FONT_MONO}`;
          const bw = Math.ceil(ctx.measureText(badgeText).width + 8);
          const bh = 13;
          const placed = solver.place({
            kind: 'aim_badge',
            id: `aim_badge_${vid}`,
            anchorX: vsp.x,
            anchorY: vsp.y,
            anchorRadius: vr + 8,
            w: bw,
            h: bh,
            strokeWidth: 1.5,
            allowGridFallback: true,
            recordOverflowOnFail: false,
            summary: `${vu.displayName}: ${badgeText}`,
            color: badgeColor,
          });
          if (placed) {
            placedAimBadges.push({ text: badgeText, color: badgeColor, rect: placed, anchorX: vsp.x, anchorY: vsp.y });
          }
        }
      }
    }

    // 2. Enemy deadlines sorted by next impact ascending, then actionId
    const enemyTelegraphs = telegraphJobs
      .filter((t) => t.isEnemy)
      .sort((a, b) =>
        a.nextImpactTick !== b.nextImpactTick
          ? a.nextImpactTick - b.nextImpactTick
          : a.actionId - b.actionId
      );
    const placedTelegraphs: Array<{ job: TelegraphJob; rect: PlacedLabel }> = [];
    for (const job of enemyTelegraphs) {
      const placed = solver.place({
        kind: 'enemy_telegraph',
        id: job.id,
        anchorX: job.anchorX,
        anchorY: job.anchorY,
        w: job.w,
        h: job.h,
        strokeWidth: 2,
        allowGridFallback: true,
        recordOverflowOnFail: true,
        summary: job.wrappedLines.map((l) => l.text).join(' · '),
        color: job.stroke,
      });
      if (placed) placedTelegraphs.push({ job, rect: placed });
    }

    // 3. Allied telegraphs
    const allyTelegraphs = telegraphJobs
      .filter((t) => !t.isEnemy)
      .sort((a, b) =>
        a.nextImpactTick !== b.nextImpactTick
          ? a.nextImpactTick - b.nextImpactTick
          : a.actionId - b.actionId
      );
    for (const job of allyTelegraphs) {
      const placed = solver.place({
        kind: 'ally_telegraph',
        id: job.id,
        anchorX: job.anchorX,
        anchorY: job.anchorY,
        w: job.w,
        h: job.h,
        strokeWidth: 2,
        allowGridFallback: true,
        recordOverflowOnFail: true,
        summary: job.wrappedLines.map((l) => l.text).join(' · '),
        color: job.stroke,
      });
      if (placed) placedTelegraphs.push({ job, rect: placed });
    }

    // 4 & 5. Unified Frameless Medallions (shared with 3D mode — retires OccupancySolver plate jumping!)
    const placedPlates: Array<{ job: PlateJob; rect: PlacedLabel }> = [];
    void this.buildPlateJob;

    // 5.5. FIFO Queue badges allocated through unified occupancy planning!
    const placedQueueBadges: Array<{ job: QueueMarkerJob; rect: PlacedLabel }> = [];
    for (const job of queueJobs) {
      const placed = solver.place({
        kind: 'queue_badge',
        id: job.id,
        anchorX: job.anchorX,
        anchorY: job.anchorY,
        anchorRadius: job.anchorRadius,
        w: job.w,
        h: job.h,
        strokeWidth: 2,
        allowGridFallback: true,
        recordOverflowOnFail: true,
        summary: job.summary,
        color: job.color,
      });
      if (placed) {
        placedQueueBadges.push({ job, rect: placed });
      }
    }

    // 5.6. Occupied ground-lock LOCK badges allocated through unified occupancy planning!
    const groundLockMeta: Array<{ gm: GroundLockMarker; occupiedR: number; lockR: number }> = [];
    const placedGroundLockBadges: Array<{ gm: GroundLockMarker; rect: PlacedLabel }> = [];
    ctx.font = `800 7.5px ${FONT_MONO}`;
    const lockBadgeW = Math.ceil(ctx.measureText('LOCK').width + 8);
    const lockBadgeH = 13;
    for (const gm of groundLockMarkers) {
      let occupiedR = 0;
      for (const u of living) {
        const uc = this.worldToScreen(u.body.x, u.body.z);
        const ur = Math.max(8, u.body.radius * this.camera.pxPerMm);
        if (Math.hypot(uc.x - gm.x, uc.y - gm.y) <= ur + 6) {
          occupiedR = Math.max(occupiedR, ur);
        }
      }
      const lockR = occupiedR > 0 ? Math.max(20, occupiedR + 10) : 0;
      groundLockMeta.push({ gm, occupiedR, lockR });
      if (occupiedR > 0) {
        const placed = solver.place({
          kind: 'ground_lock_badge',
          id: gm.id,
          anchorX: gm.x,
          anchorY: gm.y,
          anchorRadius: lockR + 4,
          w: lockBadgeW,
          h: lockBadgeH,
          strokeWidth: 2,
          allowGridFallback: true,
          recordOverflowOnFail: true,
          summary: `LOCK ${gm.summary}`,
          color: gm.color,
        });
        if (placed) {
          placedGroundLockBadges.push({ gm, rect: placed });
        }
      }
    }

    // 6. Taunt / terrain labels (with displaced leader lines!)
    const placedMisc: Array<{
      text: string;
      color: string;
      rect: PlacedLabel;
      kind: 'taunt' | 'terrain';
      anchorX: number;
      anchorY: number;
    }> = [];
    for (const t of tauntLabelCandidates) {
      ctx.font = `700 9.5px ${FONT_MONO}`;
      const w = Math.ceil(ctx.measureText(t.text).width + 10);
      const h = 15;
      const placed = solver.place({
        kind: 'taunt_label',
        id: t.id,
        anchorX: t.anchorX,
        anchorY: t.anchorY,
        w,
        h,
        strokeWidth: 1,
        allowGridFallback: true,
      });
      if (placed) {
        placedMisc.push({ text: t.text, color: COLORS.taunt, rect: placed, kind: 'taunt', anchorX: t.anchorX, anchorY: t.anchorY });
      }
    }
    for (const t of terrainLabelCandidates) {
      ctx.font = `700 8.5px ${FONT_MONO}`;
      const w = Math.ceil(ctx.measureText(t.text).width + 8);
      const h = 14;
      const placed = solver.place({
        kind: 'terrain_label',
        id: t.id,
        anchorX: t.x,
        anchorY: t.y,
        w,
        h,
        strokeWidth: 1,
        allowGridFallback: true,
      });
      if (placed) {
        placedMisc.push({ text: t.text, color: t.color, rect: placed, kind: 'terrain', anchorX: t.x, anchorY: t.y });
      }
    }

    // 7 & 8. Combat text: decisive first, then routine auto-attack floats by eventId
    const floatJobs: FloatJob[] = [];
    for (const v of activeVisualEvents) {
      if (
        v.kind !== 'damage_number' &&
        v.kind !== 'heal_number' &&
        v.kind !== 'break_flash' &&
        v.kind !== 'interrupt_flash'
      ) {
        continue;
      }
      if (!v.to) continue;
      const isSkillOrDecisive =
        v.kind === 'break_flash' || v.kind === 'interrupt_flash' || v.skillId !== null;
      if (mode === 'aiming' && !isSkillOrDecisive) continue;

      let text = '';
      let color = '#ffffff';
      if (v.kind === 'damage_number' && v.amount !== null) {
        text = `-${v.amount}`;
        color = v.actorId?.startsWith('enemy_')
          ? isSkillOrDecisive
            ? '#ff6b66'
            : '#ff9e99'
          : isSkillOrDecisive
            ? '#ffe37b'
            : '#d7dbe0';
      } else if (v.kind === 'heal_number' && v.amount !== null) {
        text = `+${v.amount}`;
        color = COLORS.heal;
      } else if (v.kind === 'break_flash') {
        text = 'BROKEN!';
        color = COLORS.broken;
      } else if (v.kind === 'interrupt_flash') {
        text = 'INTERRUPTED!';
        color = COLORS.allyArea;
      }
      if (!text) continue;

      const sp = this.worldToScreen(v.to.x, v.to.z);
      const age = Math.max(0, displayTime - v.tick);
      const font = isSkillOrDecisive ? `800 11.5px ${FONT_MONO}` : `600 9.5px ${FONT_MONO}`;
      ctx.font = font;
      const w = Math.ceil(ctx.measureText(text).width + 6);
      const h = isSkillOrDecisive ? 16 : 13;
      floatJobs.push({
        v,
        id: `ev_${v.eventId}_${v.kind}`,
        decisive: isSkillOrDecisive,
        anchorX: sp.x,
        anchorY: sp.y - 10 - age * 2,
        text,
        color,
        font,
        w,
        h,
      });
    }

    const placedFloats: Array<{ job: FloatJob; rect: PlacedLabel }> = [];
    for (const job of floatJobs.filter((f) => f.decisive).sort((a, b) => a.v.eventId - b.v.eventId)) {
      const placed = solver.place({
        kind: 'decisive_text',
        id: job.id,
        anchorX: job.anchorX,
        anchorY: job.anchorY,
        anchorRadius: 8,
        w: job.w,
        h: job.h,
        allowGridFallback: true,
        recordOverflowOnFail: true,
        summary: job.text,
        color: job.color,
      });
      if (placed) placedFloats.push({ job, rect: placed });
    }
    for (const job of floatJobs.filter((f) => !f.decisive).sort((a, b) => a.v.eventId - b.v.eventId)) {
      const placed = solver.place({
        kind: 'routine_float',
        id: job.id,
        anchorX: job.anchorX,
        anchorY: job.anchorY,
        anchorRadius: 8,
        w: job.w,
        h: job.h,
        allowGridFallback: false,
      });
      if (placed) placedFloats.push({ job, rect: placed });
    }

    // Subtle decorative @anchor indicators — hidden in Live mode or if overlapping any reserved rect!
    if (mode !== 'live') {
      ctx.font = `500 8.5px ${FONT_MONO}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      for (const [name, pt] of Object.entries(obs.anchors)) {
        const sp = this.worldToScreen(pt.x, pt.z);
        const label = `@${name}`;
        const w = ctx.measureText(label).width + 6;
        const rect: LayoutRect = { x: sp.x - w / 2, y: sp.y + 4, w, h: 11 };
        const overlapsAny =
          domExclusions.some((d) => rectsOverlap(rect, d, 2)) ||
          solver.placed.some((p) => rectsOverlap(rect, p, 2)) ||
          obstacleExclusions.some((o) => rectsOverlap(rect, o, 2));
        if (overlapsAny) continue;
        ctx.fillStyle = 'rgba(190, 214, 240, 0.42)';
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(190, 214, 240, 0.56)';
        ctx.fillText(label, sp.x, sp.y + 4);
      }
    }

    // =========================================================================
    // LAYER 6: Targeting edges (clipped around reserved text rects!)
    // =========================================================================
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, this.width, this.height);
    for (const r of solver.placed) {
      ctx.rect(r.x - 1, r.y - 1, r.w + 2, r.h + 2);
    }
    ctx.clip('evenodd');
    this.drawTargetingEdges(ctx, obs, state, mode, canonIndex, byId, aimRelevant);
    ctx.restore();

    // =========================================================================
    // LAYER 7: Unit body circles & 120° forward facing arc
    // =========================================================================
    for (const u of living) {
      const dimmed = mode === 'aiming' && aimRelevant !== null && !aimRelevant.has(u.id);
      this.drawUnitBody(ctx, u, state, dimmed);
    }

    // =========================================================================
    // LAYER 8: Combat visual effects & live moving projectiles (§10.2)
    // =========================================================================
    const renderedShockwaves = this.drawVisualEvents(ctx, obs, activeVisualEvents, byId, displayTime);

    // Draw live moving projectiles (ground rounds, tracers, elevated arc shells, heal cross, vuln diamond)
    ctx.save();
    ctx.beginPath();
    ctx.rect(safeBounds.x, safeBounds.y, safeBounds.w, safeBounds.h);
    ctx.clip();
    for (const rp of renderProjectiles) {
      const teamOutline = rp.team === 'ally' ? COLORS.ally : COLORS.enemy;
      if (rp.type === 'arc') {
        // Dashed elevated chord path
        if (rp.path3 && rp.path3.length >= 2) {
          ctx.save();
          ctx.strokeStyle = rp.team === 'ally' ? 'rgba(85, 223, 255, 0.55)' : 'rgba(255, 102, 95, 0.55)';
          ctx.lineWidth = 1.4;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          rp.path3.forEach((pt, idx) => {
            const g = this.worldToScreen(pt.x, pt.z);
            const ey = g.y - 0.55 * pt.y * this.camera.pxPerMm;
            if (idx === 0) ctx.moveTo(g.x, ey);
            else ctx.lineTo(g.x, ey);
          });
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
        }
        // High-contrast ground shadow ellipse with subtle bright rim
        ctx.fillStyle = 'rgba(0, 0, 0, 0.82)';
        ctx.strokeStyle = rp.team === 'ally' ? 'rgba(85, 223, 255, 0.65)' : 'rgba(255, 132, 120, 0.65)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.ellipse(rp.shadowX, rp.shadowY, 6, 3.4, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Crisp vertical shadow-to-shell stem
        ctx.strokeStyle = 'rgba(236, 244, 255, 0.78)';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([3, 2]);
        ctx.beginPath();
        ctx.moveTo(rp.shadowX, rp.shadowY);
        ctx.lineTo(rp.screenX, rp.screenY);
        ctx.stroke();
        ctx.setLineDash([]);

        // 4 px elevated shell (or offscreen top edge indicator)
        if (rp.screenY < safeBounds.y + 4) {
          const ex = Math.max(safeBounds.x + 8, Math.min(safeBounds.x + safeBounds.w - 8, rp.screenX));
          const ey = safeBounds.y + 8;
          ctx.fillStyle = '#FFE16B';
          ctx.strokeStyle = teamOutline;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(ex, ey - 5);
          ctx.lineTo(ex - 4, ey + 3);
          ctx.lineTo(ex + 4, ey + 3);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        } else {
          ctx.fillStyle = '#FFE16B';
          ctx.strokeStyle = teamOutline;
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.arc(rp.screenX, rp.screenY, 4, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      } else {
        // Direct round: compute last 400mm tracer segment along traveled line
        const dxW = rp.pos.x - rp.start.x;
        const dzW = rp.pos.z - rp.start.z;
        const distW = Math.hypot(dxW, dzW);
        if (distW > 1) {
          const trailLen = Math.min(400, distW);
          const tailX = rp.pos.x - (dxW / distW) * trailLen;
          const tailZ = rp.pos.z - (dzW / distW) * trailLen;
          const tailScr = this.worldToScreen(tailX, tailZ);
          ctx.strokeStyle =
            rp.filter === 'ally_only'
              ? 'rgba(104, 239, 173, 0.78)'
              : rp.filter === 'enemy_only'
                ? 'rgba(216, 134, 255, 0.78)'
                : rp.team === 'ally'
                  ? 'rgba(255, 225, 107, 0.78)'
                  : 'rgba(255, 128, 107, 0.78)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(tailScr.x, tailScr.y);
          ctx.lineTo(rp.screenX, rp.screenY);
          ctx.stroke();
        }

        if (rp.filter === 'ally_only') {
          // 5 px green medical cross
          ctx.strokeStyle = '#081018';
          ctx.lineWidth = 4;
          ctx.beginPath();
          ctx.moveTo(rp.screenX - 5, rp.screenY);
          ctx.lineTo(rp.screenX + 5, rp.screenY);
          ctx.moveTo(rp.screenX, rp.screenY - 5);
          ctx.lineTo(rp.screenX, rp.screenY + 5);
          ctx.stroke();
          ctx.strokeStyle = COLORS.heal;
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.moveTo(rp.screenX - 5, rp.screenY);
          ctx.lineTo(rp.screenX + 5, rp.screenY);
          ctx.moveTo(rp.screenX, rp.screenY - 5);
          ctx.lineTo(rp.screenX, rp.screenY + 5);
          ctx.stroke();
        } else if (rp.filter === 'enemy_only') {
          // Outlined 5 px violet diamond
          ctx.fillStyle = COLORS.vulnerable;
          ctx.strokeStyle = '#081018';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(rp.screenX, rp.screenY - 5);
          ctx.lineTo(rp.screenX + 5, rp.screenY);
          ctx.lineTo(rp.screenX, rp.screenY + 5);
          ctx.lineTo(rp.screenX - 5, rp.screenY);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        } else {
          // Filled 3 px direct round with team outline + gold core
          ctx.fillStyle = '#FFE16B';
          ctx.strokeStyle = teamOutline;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(rp.screenX, rp.screenY, 3, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    }
    ctx.restore();

    // =========================================================================
    // LAYER 8.1: Ground-lock outer reticles & unoccupied crosshairs (BELOW identity!)
    // =========================================================================
    for (const { gm, occupiedR, lockR } of groundLockMeta) {
      ctx.save();
      if (occupiedR > 0) {
        ctx.strokeStyle = '#081018';
        ctx.lineWidth = 4;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.arc(gm.x, gm.y, lockR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = gm.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(gm.x, gm.y, lockR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);

        for (let k = 0; k < 4; k++) {
          const ang = k * (Math.PI / 2);
          const x0 = gm.x + Math.cos(ang) * (lockR - 2);
          const y0 = gm.y + Math.sin(ang) * (lockR - 2);
          const x1 = gm.x + Math.cos(ang) * (lockR + 7);
          const y1 = gm.y + Math.sin(ang) * (lockR + 7);
          ctx.strokeStyle = '#081018';
          ctx.lineWidth = 3.6;
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.stroke();
          ctx.strokeStyle = gm.color;
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.stroke();
        }
      } else {
        ctx.strokeStyle = '#081018';
        ctx.lineWidth = 3.6;
        ctx.beginPath();
        ctx.moveTo(gm.x - 9, gm.y);
        ctx.lineTo(gm.x + 9, gm.y);
        ctx.moveTo(gm.x, gm.y - 9);
        ctx.lineTo(gm.x, gm.y + 9);
        ctx.stroke();
        ctx.strokeStyle = gm.color;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(gm.x - 9, gm.y);
        ctx.lineTo(gm.x + 9, gm.y);
        ctx.moveTo(gm.x, gm.y - 9);
        ctx.lineTo(gm.x, gm.y + 9);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(gm.x, gm.y, 4.5, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // =========================================================================
    // LAYER 8.5: Protected inner unit identity badge & facing pointer pass
    // Guarantees NO slash, tracer, flash, dot, reticle, or line ever obscures IDs/headings!
    // =========================================================================
    for (const u of living) {
      const dimmed = mode === 'aiming' && aimRelevant !== null && !aimRelevant.has(u.id);
      this.drawProtectedIdentityAndFacing(ctx, u, dimmed, alliesList);
    }

    // =========================================================================
    // LAYER 8.6: Occupancy-planned FIFO queue badges & ground-lock LOCK badges
    // =========================================================================
    for (const { gm, rect } of placedGroundLockBadges) {
      if (rect.displaced) {
        this.drawLeaderClipped(
          ctx,
          bodyMasks,
          gm.x,
          gm.y,
          rect.x + rect.w / 2,
          rect.y + rect.h / 2,
          gm.color,
          0.7
        );
      }
      const p = rect.strokePad;
      const ix = rect.x + p;
      const iy = rect.y + p;
      const iw = rect.w - p * 2;
      const ih = rect.h - p * 2;
      ctx.save();
      ctx.fillStyle = 'rgba(8, 16, 24, 0.94)';
      ctx.strokeStyle = gm.color;
      ctx.lineWidth = 1.2;
      ctx.fillRect(ix, iy, iw, ih);
      ctx.strokeRect(ix, iy, iw, ih);
      ctx.font = `800 7.5px ${FONT_MONO}`;
      ctx.fillStyle = gm.color;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('LOCK', ix + iw / 2, iy + ih / 2 + 0.5);
      ctx.restore();
    }

    for (const { job, rect } of placedQueueBadges) {
      if (rect.displaced) {
        this.drawLeaderClipped(
          ctx,
          bodyMasks,
          job.anchorX,
          job.anchorY,
          rect.x + rect.w / 2,
          rect.y + rect.h / 2,
          job.color,
          0.7
        );
      }
      const p = rect.strokePad;
      const ix = rect.x + p;
      const iy = rect.y + p;
      const iw = rect.w - p * 2;
      const ih = rect.h - p * 2;
      ctx.save();
      ctx.fillStyle = job.color;
      ctx.strokeStyle = '#081018';
      ctx.lineWidth = 1.4;
      ctx.fillRect(ix, iy, iw, ih);
      ctx.strokeRect(ix, iy, iw, ih);
      ctx.font = `800 8px ${FONT_MONO}`;
      ctx.fillStyle = '#081018';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(job.label, ix + iw / 2, iy + ih / 2 + 0.5);
      ctx.restore();
    }

    // =========================================================================
    // LAYER 9: Medallions now paint after LAYER 12 unit circles (so circles never overlap medallions!)
    // =========================================================================
    void placedPlates;
    void this.drawUnitPlate;

    // =========================================================================
    // LAYER 10: Detached telegraph labels only (active unit casts now render via frameless 100% alpha medallion cast bars!)
    // =========================================================================
    void placedTelegraphs;
    for (const { job, rect } of [] as typeof placedTelegraphs) {
      if (rect.displaced) {
        this.drawLeaderClipped(
          ctx,
          bodyMasks,
          job.anchorX,
          job.anchorY,
          rect.x + rect.w / 2,
          rect.y + rect.h / 2,
          job.stroke,
          0.65
        );
      }
      const p = rect.strokePad;
      const ix = rect.x + p;
      const iy = rect.y + p;
      const iw = rect.w - p * 2;
      const ih = rect.h - p * 2;
      ctx.save();
      ctx.fillStyle = 'rgba(10, 16, 24, 0.94)';
      ctx.strokeStyle = job.stroke;
      ctx.lineWidth = 1.6;
      ctx.fillRect(ix, iy, iw, ih);
      ctx.strokeRect(ix, iy, iw, ih);
      ctx.font = `700 9.5px ${FONT_MONO}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      job.wrappedLines.forEach((l, i) => {
        ctx.fillStyle = l.color;
        ctx.fillText(l.text, ix + 6, iy + 4 + i * 13);
      });
      ctx.restore();
    }

    for (const m of placedMisc) {
      if (m.rect.displaced) {
        this.drawLeaderClipped(
          ctx,
          bodyMasks,
          m.anchorX,
          m.anchorY,
          m.rect.x + m.rect.w / 2,
          m.rect.y + m.rect.h / 2,
          m.kind === 'taunt' ? COLORS.taunt : 'rgba(220,235,250,0.55)',
          0.55
        );
      }
      const p = m.rect.strokePad;
      const ix = m.rect.x + p;
      const iy = m.rect.y + p;
      const iw = m.rect.w - p * 2;
      const ih = m.rect.h - p * 2;
      ctx.save();
      ctx.fillStyle = 'rgba(10, 16, 24, 0.88)';
      ctx.strokeStyle = m.kind === 'taunt' ? COLORS.taunt : 'rgba(220,235,250,0.5)';
      ctx.lineWidth = 1;
      ctx.fillRect(ix, iy, iw, ih);
      ctx.strokeRect(ix, iy, iw, ih);
      ctx.font = m.kind === 'taunt' ? `700 9.5px ${FONT_MONO}` : `700 8.5px ${FONT_MONO}`;
      ctx.fillStyle = m.color;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(m.text, ix + 4, iy + ih / 2 + 0.5);
      ctx.restore();
    }

    // =========================================================================
    // LAYER 11: Reserved combat text (dimmed during aiming so active aim dominates!)
    // =========================================================================
    for (const { job, rect } of placedFloats) {
      if (rect.displaced && job.decisive) {
        this.drawLeaderClipped(
          ctx,
          bodyMasks,
          job.anchorX,
          job.anchorY,
          rect.x + rect.w / 2,
          rect.y + rect.h / 2,
          job.color,
          mode === 'aiming' ? 0.25 : 0.6
        );
      }
      ctx.save();
      if (mode === 'aiming') ctx.globalAlpha = 0.42;
      ctx.font = job.font;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.88)';
      ctx.strokeText(job.text, rect.x + rect.w / 2, rect.y + rect.h / 2);
      ctx.fillStyle = job.color;
      ctx.fillText(job.text, rect.x + rect.w / 2, rect.y + rect.h / 2);
      ctx.restore();
    }

    // =========================================================================
    // LAYER 12: Aim geometry (clipped around text), final protected identity pass (ALL modes!), tooltip & collision-checked overflow!
    // =========================================================================
    if (mode === 'aiming' && state.targetingMode) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, this.width, this.height);
      for (const r of solver.placed) {
        if (r.kind !== 'routine_float') {
          ctx.rect(r.x - 1, r.y - 1, r.w + 2, r.h + 2);
        }
      }
      ctx.clip('evenodd');
      this.drawAimGeometry(ctx, obs, tuning, state.targetingMode, byId, { tl, arenaW, arenaH }, aimCrossing);
      ctx.restore();
    }

    // Final unit-identity & facing protection pass in ALL modes (live, paused, AND aiming)
    // right before the aim tooltip box so NO badge, leader, ring, or line can obscure IDs/headings!
    for (const u of living) {
      const dimmed = mode === 'aiming' && aimRelevant !== null && !aimRelevant.has(u.id);
      this.drawProtectedIdentityAndFacing(ctx, u, dimmed, alliesList);
    }

    // Unified Frameless Medallions (drawn above 2D unit circles, below aim tooltips — matches 3D Z-order!)
    const medallionProjections = new Map<string, MedallionProjection>();
    for (const u of living) {
      const sp = this.worldToScreen(u.body.x, u.body.z);
      const rPx = Math.max(8, u.body.radius * this.camera.pxPerMm);
      medallionProjections.set(u.id, {
        unitId: u.id,
        top: { x: sp.x, y: sp.y - rPx },
        depth: 20 - u.body.z / 2000,
        visible: true,
      });
    }
    const basePx = this.fittedCamera?.pxPerMm ?? 0.04;
    const equivDistM = 22 * (basePx / Math.max(0.005, this.camera.pxPerMm));
    this.medallions.render({
      ctx,
      width: this.width,
      height: this.height,
      obs,
      authObs: frame.authoritative,
      tuning,
      projections: medallionProjections,
      selectedActorId: state.selectedActorId,
      inspectedUnitId: state.inspectedUnitId,
      hoveredUnitId: state.hoverUnitId,
      targetingActive: state.targetingMode !== null,
      cameraDistanceM: equivDistM,
      dtMs: state.dtMs ?? 16,
      subTickAlpha: state.subTickAlpha ?? 0,
      paused: state.paused,
    });

    if (mode === 'aiming' && state.targetingMode && aimTooltipPlaced && aimTooltipWrapped.length > 0) {
      if (aimTooltipAnchor && aimTooltipPlaced.displaced) {
        this.drawLeaderClipped(
          ctx,
          bodyMasks,
          aimTooltipAnchor.x,
          aimTooltipAnchor.y,
          aimTooltipPlaced.x + aimTooltipPlaced.w / 2,
          aimTooltipPlaced.y + aimTooltipPlaced.h / 2,
          aimTooltipAccent,
          0.7
        );
      }
      this.drawAimTooltipBox(ctx, aimTooltipPlaced, aimTooltipWrapped, aimTooltipAccent);
    }

    for (const b of placedAimBadges) {
      if (b.rect.displaced) {
        this.drawLeaderClipped(
          ctx,
          bodyMasks,
          b.anchorX,
          b.anchorY,
          b.rect.x + b.rect.w / 2,
          b.rect.y + b.rect.h / 2,
          b.color,
          0.7
        );
      }
      const p = b.rect.strokePad;
      const ix = b.rect.x + p;
      const iy = b.rect.y + p;
      const iw = b.rect.w - p * 2;
      const ih = b.rect.h - p * 2;
      ctx.save();
      ctx.fillStyle = 'rgba(8, 16, 24, 0.94)';
      ctx.strokeStyle = b.color;
      ctx.lineWidth = 1.4;
      ctx.fillRect(ix, iy, iw, ih);
      ctx.strokeRect(ix, iy, iw, ih);
      ctx.font = `800 8px ${FONT_MONO}`;
      ctx.fillStyle = b.color;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(b.text, ix + iw / 2, iy + ih / 2 + 0.5);
      ctx.restore();
    }

    // Collision-checked OVERFLOW DETAILS panel (NEVER painted at an unchecked coordinate!)
    // Falls back to the reserved DOM strip (#overflow-fallback-list) if no legal canvas slot exists.
    let overflowRenderTarget: 'none' | 'canvas' | 'dom' = 'none';
    this.lastDomOverflowItems = [];
    if (solver.overflowList.length > 0) {
      ctx.font = `700 9px ${FONT_MONO}`;
      const header = `OVERFLOW DETAILS (${solver.overflowList.length})`;
      const maxInnerW = Math.max(160, Math.min(340, safeBounds.w - 22));
      const rowEntries: Array<{ text: string; color: string }> = [];
      let maxW = ctx.measureText(header).width;
      for (const o of solver.overflowList) {
        const parts = wrapTextMeasured(ctx, `• ${o.summary ?? o.id}`, maxInnerW);
        for (const pt of parts) {
          rowEntries.push({ text: pt, color: o.color ?? COLORS.textPrimary });
          maxW = Math.max(maxW, ctx.measureText(pt).width);
        }
      }
      const pw = Math.ceil(maxW + 14);
      const ph = 18 + rowEntries.length * 12;
      const overflowPlaced = solver.place({
        kind: 'overflow_panel',
        id: 'overflow_panel',
        anchorX: Math.round(safeBounds.x + pw / 2 + 4),
        anchorY: Math.round(safeBounds.y + safeBounds.h - ph / 2 - 4),
        w: pw,
        h: ph,
        strokeWidth: 2,
        allowGridFallback: true,
        recordOverflowOnFail: false,
      });
      if (overflowPlaced) {
        overflowRenderTarget = 'canvas';
        const p = overflowPlaced.strokePad;
        const ix = overflowPlaced.x + p;
        const iy = overflowPlaced.y + p;
        const iw = overflowPlaced.w - p * 2;
        const ih = overflowPlaced.h - p * 2;
        ctx.save();
        ctx.fillStyle = 'rgba(10, 16, 26, 0.96)';
        ctx.strokeStyle = COLORS.taunt;
        ctx.lineWidth = 1.4;
        ctx.fillRect(ix, iy, iw, ih);
        ctx.strokeRect(ix, iy, iw, ih);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillStyle = COLORS.taunt;
        ctx.fillText(header, ix + 6, iy + 4);
        rowEntries.forEach((row, idx) => {
          ctx.fillStyle = row.color;
          ctx.fillText(row.text, ix + 6, iy + 16 + idx * 12);
        });
        ctx.restore();
      } else {
        // Not suppressed — explicitly handed off to reserved DOM fallback strip!
        const supIdx = solver.suppressed.findIndex((s) => s.id === 'overflow_panel');
        if (supIdx >= 0) solver.suppressed.splice(supIdx, 1);
        overflowRenderTarget = 'dom';
        this.lastDomOverflowItems = solver.overflowList.map((o) => ({ ...o }));
      }
    }

    ctx.restore();

    const renderedProjectiles: RenderedProjectileSnapshot[] = renderProjectiles.map((rp) => ({
      id: rp.id,
      type: rp.type,
      x: rp.screenX,
      y: rp.screenY,
      shadowX: rp.shadowX,
      shadowY: rp.shadowY,
      worldY: rp.pos.y,
    }));

    const placedLockIds = new Set(placedGroundLockBadges.map((b) => b.gm.id));
    const renderedGroundLocks: RenderedGroundLockSnapshot[] = groundLockMeta.map(({ gm, occupiedR }) => ({
      id: gm.id,
      x: gm.x,
      y: gm.y,
      occupied: occupiedR > 0,
      hasBadge: placedLockIds.has(gm.id),
    }));

    // Save read-only layout snapshot for Playwright overlap & tooltip verification
    this.lastLayoutSnapshot = {
      mode,
      viewMode: '2d',
      viewport: { width: this.width, height: this.height },
      safeBounds,
      camera: {
        centerX: this.camera.centerX,
        centerZ: this.camera.centerZ,
        pxPerMm: this.camera.pxPerMm,
      },
      domExclusions: domExclusions.map((d) => ({ ...d })),
      diskExclusions: [...bodyMasks, ...projectileExclusions].map((c) => ({ ...c })),
      obstacleExclusions: obstacleExclusions.map((o) => ({ ...o })),
      dangerContours: dangerContours.map((dc) => ({ ...dc })),
      placed: solver.placed.map((p) => ({ ...p })),
      suppressed: solver.suppressed.map((s) => ({ ...s })),
      overflowList: solver.overflowList.map((o) => ({ ...o })),
      overflowRenderTarget,
      renderedProjectiles,
      renderedShockwaves,
      renderedGroundLocks,
      ...(aimTooltipWrapped.length > 0 ? { lastAimTooltipLines: aimTooltipWrapped.map((l) => l.text) } : {}),
      ...(aimInvalidTarget ? { aimInvalidTarget: true } : {}),
    };
  }

  private drawAimGeometry(
    ctx: CanvasRenderingContext2D,
    obs: Observation,
    tuning: Readonly<TuningConfig>,
    tm: TargetingModeUI,
    byId: Map<string, UnitObservation>,
    arenaBounds: { tl: { x: number; y: number }; arenaW: number; arenaH: number },
    aimCrossing: { pt: Vec2; kind: 'blocked' | 'covered' | 'arc'; id: string } | null
  ): void {
    const actor = byId.get(tm.actorId);
    if (!actor || !actor.alive) return;
    const sCfg = tuning.skills[tm.skillId];
    const del = sCfg?.delivery;
    const ac = this.worldToScreen(actor.body.x, actor.body.z);
    const rangePx =
      (tm.range + (tm.targetMode === 'point' && tm.skillId === 'ren_dash_attack' ? 0 : actor.body.radius)) *
      this.camera.pxPerMm;

    // Clip decorative range ring cleanly to arena floor so it never bleeds behind deck/monitor!
    ctx.save();
    ctx.beginPath();
    ctx.rect(arenaBounds.tl.x, arenaBounds.tl.y, arenaBounds.arenaW, arenaBounds.arenaH);
    ctx.clip();
    ctx.strokeStyle = 'rgba(85, 223, 255, 0.72)';
    ctx.fillStyle = 'rgba(85, 223, 255, 0.04)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.arc(ac.x, ac.y, rangePx, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);

    const rangeLabel = `${del?.type === 'lunge' ? 'LUNGE' : 'RANGE'} ${(tm.range / 1000).toFixed(1)}m`;
    ctx.font = `700 8.5px ${FONT_MONO}`;
    const rlw = Math.ceil(ctx.measureText(rangeLabel).width + 8);
    const rlh = 13;
    const minLx = arenaBounds.tl.x + 6;
    const maxLx = arenaBounds.tl.x + arenaBounds.arenaW - rlw - 6;
    const minLy = arenaBounds.tl.y + 6;
    const maxLy = arenaBounds.tl.y + arenaBounds.arenaH - rlh - 6;
    const candAngles = [-Math.PI / 4, -3 * Math.PI / 4, Math.PI / 4, 3 * Math.PI / 4, 0, Math.PI, -Math.PI / 2, Math.PI / 2];
    let bestLabelPos: { x: number; y: number } | null = null;
    for (const a of candAngles) {
      const px = ac.x + Math.cos(a) * rangePx - rlw / 2;
      const py = ac.y + Math.sin(a) * rangePx - rlh / 2;
      if (px >= minLx && px <= maxLx && py >= minLy && py <= maxLy) {
        bestLabelPos = { x: px, y: py };
        break;
      }
    }
    if (!bestLabelPos) {
      bestLabelPos = {
        x: Math.max(minLx, Math.min(maxLx, ac.x + rangePx * 0.5 - rlw / 2)),
        y: Math.max(minLy, Math.min(maxLy, ac.y - rangePx * 0.5 - rlh / 2)),
      };
    }
    ctx.fillStyle = 'rgba(8, 16, 26, 0.86)';
    ctx.strokeStyle = 'rgba(85, 223, 255, 0.65)';
    ctx.lineWidth = 1;
    ctx.fillRect(bestLabelPos.x, bestLabelPos.y, rlw, rlh);
    ctx.strokeRect(bestLabelPos.x, bestLabelPos.y, rlw, rlh);
    ctx.fillStyle = 'rgba(130, 232, 255, 0.94)';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(rangeLabel, bestLabelPos.x + 4, bestLabelPos.y + rlh / 2 + 0.5);
    ctx.restore();

    const rStart = Math.max(8, actor.body.radius * this.camera.pxPerMm) + 4;
    const prev = tm.preview;
    const targetPt = prev?.targetPos ?? tm.hoverWorld;
    if (!targetPt) return;

    const sp = this.worldToScreen(targetPt.x, targetPt.z);
    ctx.save();
    if (!prev) {
      const dx = sp.x - ac.x;
      const dy = sp.y - ac.y;
      const dist = Math.hypot(dx, dy);
      if (tm.targetMode !== 'point' && tm.targetMode !== 'direction' && dist > rStart + 10) {
        ctx.strokeStyle = COLORS.danger;
        ctx.lineWidth = 1.8;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(ac.x + (dx / dist) * rStart, ac.y + (dy / dist) * rStart);
        ctx.lineTo(sp.x - (dx / dist) * 12, sp.y - (dy / dist) * 12);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.strokeStyle = COLORS.danger;
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, tm.targetMode !== 'point' && tm.targetMode !== 'direction' ? 11 : 8, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(sp.x - 6, sp.y - 6);
      ctx.lineTo(sp.x + 6, sp.y + 6);
      ctx.moveTo(sp.x + 6, sp.y - 6);
      ctx.lineTo(sp.x - 6, sp.y + 6);
      ctx.stroke();
      ctx.restore();
      return;
    }

    const ok = prev.ok;
    const firstDel = prev.deliveries.length > 0 ? prev.deliveries[0] : null;
    const isIntercepted =
      ok &&
      firstDel !== null &&
      (firstDel.contact === 'obstacle' ||
        (firstDel.contact === 'unit' &&
          (prev.targetId === null ||
            (firstDel.contactId !== null && firstDel.contactId !== prev.targetId))));
    const isHeal = sCfg?.kind === 'heal';
    const isVuln = sCfg?.kind === 'vulnerability';
    const stroke = !ok
      ? COLORS.danger
      : isHeal
        ? COLORS.heal
        : isVuln
          ? COLORS.vulnerable
          : isIntercepted
            ? COLORS.breakBar
            : COLORS.allyArea;

    // Highlight affected bodies in preview
    if (ok && prev.affectedIds.length > 0) {
      for (const aid of prev.affectedIds) {
        const au = byId.get(aid);
        if (!au || !au.alive) continue;
        const ap = this.worldToScreen(au.body.x, au.body.z);
        const ar = Math.max(10, au.body.radius * this.camera.pxPerMm + 5);
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(ap.x, ap.y, ar, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    if (ok && firstDel && del?.type === 'direct') {
      const impPt = this.worldToScreen(firstDel.impactPos.x, firstDel.impactPos.z);
      // Thin lane from caster to actual first contact
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(ac.x, ac.y);
      ctx.lineTo(impPt.x, impPt.y);
      ctx.stroke();

      // Dotted continuation to intended target ONLY when intercepted short
      if (isIntercepted) {
        ctx.strokeStyle = 'rgba(255, 184, 77, 0.65)';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([3, 4]);
        ctx.beginPath();
        ctx.moveTo(impPt.x, impPt.y);
        ctx.lineTo(sp.x, sp.y);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Contact glyph (cross / diamond / target cross)
      if (isHeal) {
        ctx.strokeStyle = COLORS.heal;
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(impPt.x - 6, impPt.y);
        ctx.lineTo(impPt.x + 6, impPt.y);
        ctx.moveTo(impPt.x, impPt.y - 6);
        ctx.lineTo(impPt.x, impPt.y + 6);
        ctx.stroke();
      } else if (isVuln) {
        ctx.strokeStyle = COLORS.vulnerable;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(impPt.x, impPt.y - 7);
        ctx.lineTo(impPt.x + 7, impPt.y);
        ctx.lineTo(impPt.x, impPt.y + 7);
        ctx.lineTo(impPt.x - 7, impPt.y);
        ctx.closePath();
        ctx.stroke();
      } else {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(impPt.x - 6, impPt.y - 6);
        ctx.lineTo(impPt.x + 6, impPt.y + 6);
        ctx.moveTo(impPt.x + 6, impPt.y - 6);
        ctx.lineTo(impPt.x - 6, impPt.y + 6);
        ctx.stroke();
      }

      // Actual splash circle
      if (firstDel.footprint.kind === 'circle') {
        const sc = this.worldToScreen(firstDel.footprint.center.x, firstDel.footprint.center.z);
        const sr = (firstDel.footprint.radius + firstDel.footprint.originRadius) * this.camera.pxPerMm;
        ctx.fillStyle = isHeal
          ? 'rgba(104, 239, 173, 0.14)'
          : isVuln
            ? 'rgba(216, 134, 255, 0.14)'
            : isIntercepted
              ? 'rgba(255, 184, 77, 0.16)'
              : 'rgba(85, 223, 255, 0.14)';
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(sc.x, sc.y, sr, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    } else if (ok && firstDel && del?.type === 'arc') {
      const impG = this.worldToScreen(firstDel.impactPos.x, firstDel.impactPos.z);
      const impElY = impG.y - 0.55 * firstDel.impactPos.y * this.camera.pxPerMm;

      // Ground track
      ctx.strokeStyle = 'rgba(153, 174, 199, 0.45)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(ac.x, ac.y);
      ctx.lineTo(impG.x, impG.y);
      ctx.stroke();
      ctx.setLineDash([]);

      // Elevated arc curve through projected path3 samples
      if (firstDel.path3.length >= 2) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        let apexPt: { x: number; y: number; gx: number; gy: number } | null = null;
        let maxY = -1;
        firstDel.path3.forEach((pt, idx) => {
          const g = this.worldToScreen(pt.x, pt.z);
          const ey = g.y - 0.55 * pt.y * this.camera.pxPerMm;
          if (idx === 0) ctx.moveTo(g.x, ey);
          else ctx.lineTo(g.x, ey);
          if (pt.y > maxY) {
            maxY = pt.y;
            apexPt = { x: g.x, y: ey, gx: g.x, gy: g.y };
          }
        });
        ctx.stroke();

        // Shadow-to-shell stem at apex and at contact
        if (apexPt) {
          const ap = apexPt as { x: number; y: number; gx: number; gy: number };
          ctx.strokeStyle = 'rgba(236, 244, 255, 0.35)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(ap.gx, ap.gy);
          ctx.lineTo(ap.x, ap.y);
          ctx.stroke();
        }
        if (firstDel.impactPos.y > 0) {
          ctx.strokeStyle = 'rgba(255, 225, 107, 0.65)';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(impG.x, impG.y);
          ctx.lineTo(impG.x, impElY);
          ctx.stroke();
        }
      }

      // Ground LOCK cross at intended point
      ctx.strokeStyle = isIntercepted ? 'rgba(153, 174, 199, 0.7)' : stroke;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(sp.x - 6, sp.y);
      ctx.lineTo(sp.x + 6, sp.y);
      ctx.moveTo(sp.x, sp.y - 6);
      ctx.lineTo(sp.x, sp.y + 6);
      ctx.stroke();

      // Ghost intended circle if intercepted short
      if (isIntercepted && sCfg?.radius) {
        const gr = sCfg.radius * this.camera.pxPerMm;
        ctx.strokeStyle = 'rgba(153, 174, 199, 0.55)';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, gr, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Actual burst circle at impact XZ
      if (firstDel.footprint.kind === 'circle') {
        const bc = this.worldToScreen(firstDel.footprint.center.x, firstDel.footprint.center.z);
        const br = (firstDel.footprint.radius + firstDel.footprint.originRadius) * this.camera.pxPerMm;
        ctx.fillStyle = isIntercepted ? 'rgba(255, 184, 77, 0.16)' : 'rgba(85, 223, 255, 0.14)';
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(bc.x, bc.y, br, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    } else if (ok && del?.type === 'lunge') {
      // Sampled lunge path
      if (prev.path.length >= 2) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 2.4;
        ctx.setLineDash([5, 3]);
        ctx.beginPath();
        prev.path.forEach((pt, idx) => {
          const p = this.worldToScreen(pt.x, pt.z);
          if (idx === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        ctx.stroke();
        ctx.setLineDash([]);
      }
      // Stop disk
      if (prev.stopPos) {
        const stp = this.worldToScreen(prev.stopPos.x, prev.stopPos.z);
        const stR = Math.max(8, actor.body.radius * this.camera.pxPerMm);
        ctx.fillStyle = 'rgba(85, 223, 255, 0.18)';
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.8;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.arc(stp.x, stp.y, stR, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);
      }
      // Locked sector at stop point
      if (prev.footprint.kind === 'cone') {
        const o = this.worldToScreen(prev.footprint.origin.x, prev.footprint.origin.z);
        const r = (prev.footprint.range + prev.footprint.originRadius) * this.camera.pxPerMm;
        const baseAngle = Math.atan2(prev.footprint.heading.z, prev.footprint.heading.x);
        const half = prev.footprint.degrees === 120 ? Math.PI / 3 : Math.PI / 4;
        ctx.fillStyle = 'rgba(85, 223, 255, 0.18)';
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(o.x, o.y);
        ctx.arc(o.x, o.y, r, baseAngle - half, baseAngle + half);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    } else if (ok && del?.type === 'aegis' && prev.footprint.kind === 'aura') {
      const fp = prev.footprint;
      const c = this.worldToScreen(fp.center.x, fp.center.z);
      const heading = fp.heading ?? actor.heading;
      const baseAng = Math.atan2(heading.z, heading.x);
      const half = ((fp.degrees ?? 120) * Math.PI) / 360;
      const tauntR = (fp.radius + fp.originRadius) * this.camera.pxPerMm;
      const pulseR = ((fp.pulseRange ?? 2800) + fp.originRadius) * this.camera.pxPerMm;
      const shieldR = (fp.shieldRadius ?? 1150) * this.camera.pxPerMm;

      ctx.fillStyle = 'rgba(255, 202, 88, 0.08)';
      ctx.beginPath();
      ctx.moveTo(c.x, c.y);
      ctx.arc(c.x, c.y, tauntR, baseAng - half, baseAng + half);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = COLORS.taunt;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(c.x, c.y);
      ctx.arc(c.x, c.y, tauntR, baseAng - half, baseAng + half);
      ctx.closePath();
      ctx.stroke();

      ctx.strokeStyle = COLORS.allyArea;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.arc(c.x, c.y, pulseR, baseAng - half, baseAng + half);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.strokeStyle = '#6ce3ff';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(c.x, c.y, shieldR, baseAng - half, baseAng + half);
      ctx.stroke();

      ctx.strokeStyle = '#ffdf78';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(c.x, c.y, shieldR, baseAng - half, baseAng + half);
      ctx.stroke();
    } else {
      // Dash, invalid preview, or fallback
      const endUnit = prev.targetId ? byId.get(prev.targetId) : undefined;
      const rEnd = endUnit ? Math.max(8, endUnit.body.radius * this.camera.pxPerMm) + 2 : 0;
      const dx = sp.x - ac.x;
      const dy = sp.y - ac.y;
      const dist = Math.hypot(dx, dy);
      if (dist > rStart + rEnd + 2) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 2.2;
        if (!ok) ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(ac.x + (dx / dist) * rStart, ac.y + (dy / dist) * rStart);
        ctx.lineTo(sp.x - (dx / dist) * rEnd, sp.y - (dy / dist) * rEnd);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      const ringR = endUnit ? Math.max(10, endUnit.body.radius * this.camera.pxPerMm + 4) : 7;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, ringR, 0, Math.PI * 2);
      ctx.stroke();

      const fp = prev.footprint;
      if (fp.kind === 'circle') {
        const c = this.worldToScreen(fp.center.x, fp.center.z);
        const r = (fp.radius + fp.originRadius) * this.camera.pxPerMm;
        ctx.fillStyle = ok ? 'rgba(85, 223, 255, 0.14)' : 'rgba(255, 75, 85, 0.16)';
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else if (fp.kind === 'capsule') {
        this.drawCapsule(
          ctx,
          fp.from,
          fp.to,
          fp.radius,
          ok ? 'rgba(85, 223, 255, 0.16)' : 'rgba(255, 75, 85, 0.16)',
          stroke
        );
      }
    }

    // Bright X (blocked/covered) or upward arch chevron (arc clears wall) at first wall/cover crossing
    if (aimCrossing) {
      const cp = this.worldToScreen(aimCrossing.pt.x, aimCrossing.pt.z);
      const col =
        aimCrossing.kind === 'blocked'
          ? '#ff4b55'
          : aimCrossing.kind === 'covered'
            ? '#ffd166'
            : '#55dfff';
      ctx.save();
      if (aimCrossing.kind === 'arc') {
        ctx.strokeStyle = '#081018';
        ctx.lineWidth = 4.2;
        ctx.beginPath();
        ctx.moveTo(cp.x - 8, cp.y + 3);
        ctx.lineTo(cp.x, cp.y - 6);
        ctx.lineTo(cp.x + 8, cp.y + 3);
        ctx.stroke();
        ctx.strokeStyle = col;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(cp.x - 8, cp.y + 3);
        ctx.lineTo(cp.x, cp.y - 6);
        ctx.lineTo(cp.x + 8, cp.y + 3);
        ctx.stroke();
      } else {
        ctx.strokeStyle = '#081018';
        ctx.lineWidth = 4.2;
        ctx.beginPath();
        ctx.moveTo(cp.x - 7, cp.y - 7);
        ctx.lineTo(cp.x + 7, cp.y + 7);
        ctx.moveTo(cp.x + 7, cp.y - 7);
        ctx.lineTo(cp.x - 7, cp.y + 7);
        ctx.stroke();
        ctx.strokeStyle = col;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(cp.x - 7, cp.y - 7);
        ctx.lineTo(cp.x + 7, cp.y + 7);
        ctx.moveTo(cp.x + 7, cp.y - 7);
        ctx.lineTo(cp.x - 7, cp.y + 7);
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.restore();
    void obs;
  }

  private drawAimTooltipBox(
    ctx: CanvasRenderingContext2D,
    rect: PlacedLabel,
    lines: Array<{ text: string; tone: ReturnType<typeof buildAimTooltipContent>['lines'][number]['tone'] }>,
    accent: string
  ): void {
    const p = rect.strokePad;
    const ix = rect.x + p;
    const iy = rect.y + p;
    const iw = rect.w - p * 2;
    const ih = rect.h - p * 2;
    ctx.save();
    ctx.fillStyle = 'rgba(8, 14, 24, 0.96)';
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.6;
    ctx.fillRect(ix, iy, iw, ih);
    ctx.strokeRect(ix, iy, iw, ih);

    ctx.font = `700 10px ${FONT_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    lines.forEach((l, i) => {
      switch (l.tone) {
        case 'title':
          ctx.fillStyle = '#ffffff';
          break;
        case 'error':
          ctx.fillStyle = '#ff6b73';
          break;
        case 'ok':
          ctx.fillStyle = '#68efad';
          break;
        case 'warn':
          ctx.fillStyle = '#ffd166';
          break;
        case 'accent':
          ctx.fillStyle = '#6ce3ff';
          break;
        case 'muted':
        default:
          ctx.fillStyle = '#9db2c9';
          break;
      }
      // ZERO maxWidth parameter -> NEVER horizontally compress glyphs!
      ctx.fillText(l.text, ix + 8, iy + 6 + i * 14);
    });
    ctx.restore();
  }

  private drawCapsule(
    ctx: CanvasRenderingContext2D,
    from: Vec2,
    to: Vec2,
    radiusMm: number,
    fill: string,
    stroke: string
  ): void {
    const a = this.worldToScreen(from.x, from.z);
    const b = this.worldToScreen(to.x, to.z);
    const r = radiusMm * this.camera.pxPerMm;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const angle = Math.atan2(dy, dx);
    const len = Math.hypot(dx, dy);

    ctx.save();
    ctx.translate(a.x, a.y);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.arc(0, 0, r, Math.PI / 2, -Math.PI / 2, false);
    ctx.arc(len, 0, r, -Math.PI / 2, Math.PI / 2, false);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }

  private drawGreyboxTerrain2D(
    ctx: CanvasRenderingContext2D,
    obs: Observation,
    displayTime: number
  ): void {
    const pulse = 0.5 + 0.5 * Math.sin(displayTime * 1.1);

    // 1. Elevated Platforms (greybox slabs with drop shadow, bevel rim & +X.Xm badge)
    for (const p of obs.platforms ?? []) {
      const p0 = this.worldToScreen(p.minX, p.minZ);
      const p1 = this.worldToScreen(p.maxX, p.maxZ);
      const w = p1.x - p0.x;
      const h = p1.y - p0.y;
      ctx.save();
      // Drop shadow for crisp height reading
      ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
      ctx.fillRect(p0.x + 5, p0.y + 5, w, h);
      // Platform surface
      ctx.fillStyle = '#203246';
      ctx.fillRect(p0.x, p0.y, w, h);
      // Inner top bevel highlight
      ctx.strokeStyle = 'rgba(160, 220, 255, 0.35)';
      ctx.lineWidth = 1;
      ctx.strokeRect(p0.x + 2, p0.y + 2, Math.max(1, w - 4), Math.max(1, h - 4));
      // Outer crisp steel-cyan rim
      ctx.strokeStyle = '#7fd4ff';
      ctx.lineWidth = 2;
      ctx.strokeRect(p0.x, p0.y, w, h);

      // Height badge (+1.0m) & optional label
      const elevTxt = `+${(p.elevationMm / 1000).toFixed(1)}m${p.label ? ` · ${p.label}` : ''}`;
      ctx.font = `700 9px ${FONT_MONO}`;
      const tw = ctx.measureText(elevTxt).width + 8;
      if (w >= 40 && h >= 20) {
        ctx.fillStyle = 'rgba(10, 22, 36, 0.85)';
        ctx.fillRect(p0.x + 4, p0.y + 4, Math.min(tw, w - 8), 14);
        ctx.fillStyle = '#a8e6ff';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(elevTxt, p0.x + 8, p0.y + 11.5);
      }
      ctx.restore();
    }

    // 2. Ramps (sloped strip with directional ascending chevrons)
    for (const r of obs.ramps ?? []) {
      const p0 = this.worldToScreen(r.minX, r.minZ);
      const p1 = this.worldToScreen(r.maxX, r.maxZ);
      const w = p1.x - p0.x;
      const h = p1.y - p0.y;
      ctx.save();
      const grad =
        r.axis === 'x'
          ? ctx.createLinearGradient(r.ascendingDir === 1 ? p0.x : p1.x, p0.y, r.ascendingDir === 1 ? p1.x : p0.x, p0.y)
          : ctx.createLinearGradient(p0.x, r.ascendingDir === 1 ? p0.y : p1.y, p0.x, r.ascendingDir === 1 ? p1.y : p0.y);
      grad.addColorStop(0, '#162434');
      grad.addColorStop(1, '#263c54');
      ctx.fillStyle = grad;
      ctx.fillRect(p0.x, p0.y, w, h);
      ctx.strokeStyle = '#6eb8e8';
      ctx.lineWidth = 1.6;
      ctx.strokeRect(p0.x, p0.y, w, h);

      // Ascending directional chevrons
      ctx.strokeStyle = '#a8e6ff';
      ctx.lineWidth = 1.8;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const chevCount = Math.max(2, Math.min(5, Math.floor((r.axis === 'x' ? w : h) / 22)));
      const cxMid = p0.x + w / 2;
      const cyMid = p0.y + h / 2;
      for (let i = 0; i < chevCount; i++) {
        const frac = (i + 0.5) / chevCount;
        ctx.beginPath();
        if (r.axis === 'x') {
          const x = p0.x + w * frac;
          const dir = r.ascendingDir;
          const sz = Math.min(7, h * 0.28);
          ctx.moveTo(x - dir * sz * 0.7, cyMid - sz);
          ctx.lineTo(x + dir * sz * 0.7, cyMid);
          ctx.lineTo(x - dir * sz * 0.7, cyMid + sz);
        } else {
          const y = p0.y + h * frac;
          const dir = r.ascendingDir;
          const sz = Math.min(7, w * 0.28);
          ctx.moveTo(cxMid - sz, y - dir * sz * 0.7);
          ctx.lineTo(cxMid, y + dir * sz * 0.7);
          ctx.lineTo(cxMid + sz, y - dir * sz * 0.7);
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    // Helper for clipping & diagonal hatching
    const drawHatchedZone = (
      shape: 'rect' | 'circle',
      x0: number,
      y0: number,
      w: number,
      h: number,
      cx: number,
      cy: number,
      rad: number,
      fillCol: string,
      hatchCol: string,
      strokeCol: string,
      dashed: boolean
    ) => {
      ctx.save();
      ctx.beginPath();
      if (shape === 'circle') ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      else ctx.rect(x0, y0, w, h);
      ctx.fillStyle = fillCol;
      ctx.fill();
      ctx.save();
      ctx.clip();
      ctx.strokeStyle = hatchCol;
      ctx.lineWidth = 1.3;
      const bx0 = shape === 'circle' ? cx - rad : x0;
      const by0 = shape === 'circle' ? cy - rad : y0;
      const bw = shape === 'circle' ? rad * 2 : w;
      const bh = shape === 'circle' ? rad * 2 : h;
      for (let s = -bh; s < bw + bh; s += 11) {
        ctx.beginPath();
        ctx.moveTo(bx0 + s, by0 + bh);
        ctx.lineTo(bx0 + s + bh, by0);
        ctx.stroke();
      }
      ctx.restore();
      ctx.strokeStyle = strokeCol;
      ctx.lineWidth = 1.8;
      if (dashed) ctx.setLineDash([6, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    };

    // 3. Terrain Zones (slow, boost, hazard, capture)
    for (const z of obs.terrainZones ?? []) {
      const isCircle = z.shape === 'circle';
      let x0 = 0, y0 = 0, w = 0, h = 0, cx = 0, cy = 0, rad = 0;
      if (isCircle) {
        const c = this.worldToScreen(z.x ?? 0, z.z ?? 0);
        cx = c.x;
        cy = c.y;
        rad = Math.max(8, (z.radius ?? 500) * this.camera.pxPerMm);
      } else {
        const p0 = this.worldToScreen(z.minX ?? 0, z.minZ ?? 0);
        const p1 = this.worldToScreen(z.maxX ?? 0, z.maxZ ?? 0);
        x0 = p0.x;
        y0 = p0.y;
        w = p1.x - p0.x;
        h = p1.y - p0.y;
        cx = x0 + w / 2;
        cy = y0 + h / 2;
        rad = Math.min(w, h) * 0.45;
      }

      if (z.kind === 'slow') {
        drawHatchedZone(
          z.shape, x0, y0, w, h, cx, cy, rad,
          'rgba(196, 132, 52, 0.22)',
          'rgba(240, 173, 78, 0.26)',
          '#e09f42',
          false
        );
        this.drawZoneTag2D(ctx, cx, cy, z.label ? `SLOW · ${z.label}` : 'SLOW', '#ffd08a');
      } else if (z.kind === 'boost') {
        drawHatchedZone(
          z.shape, x0, y0, w, h, cx, cy, rad,
          'rgba(45, 224, 198, 0.16)',
          'rgba(98, 245, 223, 0.24)',
          '#3ef0c8',
          false
        );
        this.drawZoneTag2D(ctx, cx, cy, z.label ? `BOOST · ${z.label}` : 'BOOST', '#8bffea');
      } else if (z.kind === 'hazard') {
        if (z.phase === 'active') {
          drawHatchedZone(
            z.shape, x0, y0, w, h, cx, cy, rad,
            `rgba(255, 66, 41, ${(0.28 + pulse * 0.12).toFixed(3)})`,
            'rgba(255, 168, 120, 0.42)',
            '#ff4b36',
            false
          );
          const rem = z.phaseEndsTick !== null ? Math.max(0, z.phaseEndsTick - obs.tick) : null;
          this.drawZoneTag2D(ctx, cx, cy, rem !== null ? `☢ ACTIVE ${formatSimSeconds(rem)}` : '☢ HAZARD', '#ffd6cc');
        } else if (z.phase === 'telegraph') {
          drawHatchedZone(
            z.shape, x0, y0, w, h, cx, cy, rad,
            `rgba(255, 184, 77, ${(0.12 + pulse * 0.1).toFixed(3)})`,
            'rgba(255, 210, 102, 0.28)',
            '#ffd166',
            true
          );
          const rem = z.phaseEndsTick !== null ? Math.max(0, z.phaseEndsTick - obs.tick) : null;
          this.drawZoneTag2D(ctx, cx, cy, rem !== null ? `⚠ HAZARD ${formatSimSeconds(rem)}` : '⚠ HAZARD', '#ffe49e');
        } else {
          ctx.save();
          ctx.strokeStyle = 'rgba(180, 110, 110, 0.45)';
          ctx.lineWidth = 1.2;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          if (isCircle) ctx.arc(cx, cy, rad, 0, Math.PI * 2);
          else ctx.rect(x0, y0, w, h);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
          this.drawZoneTag2D(ctx, cx, cy, z.label ?? 'HAZARD', 'rgba(210, 160, 160, 0.72)');
        }
      } else if (z.kind === 'capture') {
        const col =
          z.owner === 'ally'
            ? '#3ef0c8'
            : z.owner === 'enemy'
              ? '#ff5852'
              : z.owner === 'contested'
                ? '#ffd56a'
                : '#55dfff';
        ctx.save();
        ctx.fillStyle =
          z.owner === 'ally'
            ? 'rgba(62, 240, 200, 0.14)'
            : z.owner === 'enemy'
              ? 'rgba(255, 88, 82, 0.14)'
              : z.owner === 'contested'
                ? 'rgba(255, 213, 106, 0.16)'
                : 'rgba(85, 223, 255, 0.12)';
        ctx.strokeStyle = col;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        if (isCircle) ctx.arc(cx, cy, rad, 0, Math.PI * 2);
        else ctx.rect(x0, y0, w, h);
        ctx.fill();
        ctx.stroke();

        // Live capture progress arc / bar from obs.objectiveState
        const targetTicks = obs.objectiveState?.zoneTargetTicks ?? 0;
        const progTicks = obs.objectiveState?.zoneProgressTicks?.[z.id] ?? z.captureProgressTicks;
        const frac = targetTicks > 0 ? Math.max(0, Math.min(1, progTicks / targetTicks)) : 0;
        if (isCircle) {
          ctx.strokeStyle = '#68efad';
          ctx.lineWidth = 4;
          ctx.beginPath();
          ctx.arc(cx, cy, Math.max(6, rad - 4), -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac);
          ctx.stroke();
        } else {
          const bw = Math.max(24, w - 12);
          const bx = x0 + (w - bw) / 2;
          const by = y0 + h - 10;
          ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
          ctx.fillRect(bx, by, bw, 5);
          ctx.fillStyle = '#68efad';
          ctx.fillRect(bx, by, Math.round(bw * frac), 5);
        }
        ctx.restore();
        const pct = Math.round(frac * 100);
        const capTxt = `${z.label ?? 'OBJ'}${targetTicks > 0 ? ` ${pct}%` : ''}`;
        this.drawZoneTag2D(ctx, cx, cy, capTxt, col);
      }
    }

    // 4. Dynamic Hazards placed by skills
    for (const h of obs.dynamicHazards ?? []) {
      const c = this.worldToScreen(h.center.x, h.center.z);
      const rad = Math.max(8, h.radius * this.camera.pxPerMm);
      const isActive = obs.tick >= h.activeTick;
      if (isActive) {
        drawHatchedZone(
          'circle', 0, 0, 0, 0, c.x, c.y, rad,
          `rgba(255, 66, 41, ${(0.28 + pulse * 0.1).toFixed(3)})`,
          'rgba(255, 160, 120, 0.42)',
          '#ff4b36',
          false
        );
        const rem = Math.max(0, h.expireTick - obs.tick);
        this.drawZoneTag2D(ctx, c.x, c.y, `☢ ${formatSimSeconds(rem)}`, '#ffd6cc');
      } else {
        drawHatchedZone(
          'circle', 0, 0, 0, 0, c.x, c.y, rad,
          `rgba(255, 184, 77, ${(0.14 + pulse * 0.1).toFixed(3)})`,
          'rgba(255, 210, 102, 0.3)',
          '#ffd166',
          true
        );
        const rem = Math.max(0, h.activeTick - obs.tick);
        this.drawZoneTag2D(ctx, c.x, c.y, `⚠ ${formatSimSeconds(rem)}`, '#ffe49e');
      }
    }

    // 5. Telegraphing Wave spawn markers
    for (const w of obs.waves ?? []) {
      if (w.status !== 'telegraphing') continue;
      const rem = w.spawnTick !== null ? Math.max(0, w.spawnTick - obs.tick) : 0;
      for (const sp of w.spawnPoints) {
        const c = this.worldToScreen(sp.x, sp.z);
        ctx.save();
        ctx.strokeStyle = '#ffb84d';
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 3]);
        ctx.beginPath();
        ctx.arc(c.x, c.y, 14 + pulse * 5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
        this.drawZoneTag2D(ctx, c.x, c.y, `⚠ WAVE ${formatSimSeconds(rem)}`, '#ffd166');
      }
    }
  }

  private drawZoneTag2D(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    text: string,
    color: string
  ): void {
    ctx.save();
    ctx.font = `700 8.5px ${FONT_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const tw = ctx.measureText(text).width + 8;
    ctx.fillStyle = 'rgba(8, 16, 26, 0.78)';
    ctx.fillRect(cx - tw / 2, cy - 7, tw, 14);
    ctx.fillStyle = color;
    ctx.fillText(text, cx, cy + 0.5);
    ctx.restore();
  }

  private drawUnitBody(
    ctx: CanvasRenderingContext2D,
    u: UnitObservation,
    state: ViewRenderState,
    dimmed: boolean
  ): void {
    const c = this.worldToScreen(u.body.x, u.body.z);
    const r = Math.max(8, u.body.radius * this.camera.pxPerMm);
    const isAlly = u.team === 'ally';
    const isSelected = u.id === state.selectedActorId;
    const isInspected = u.id === state.inspectedUnitId;
    const isBroken = u.statuses.some((s) => s.id === 'broken');
    const isVuln = u.statuses.some((s) => s.id === 'vulnerable');
    const isThreatened = u.threatenedBy.length > 0;
    const shieldHp = u.shieldHp ?? 0;
    const elevMm = u.elevationMm ?? 0;
    const baseColor = isAlly ? COLORS.ally : COLORS.enemy;

    ctx.save();
    if (dimmed) ctx.globalAlpha = 0.3;

    if (isThreatened) {
      ctx.strokeStyle = COLORS.danger;
      ctx.lineWidth = 3;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(c.x, c.y, r + 7, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (shieldHp > 0) {
      // Luminous cyan barrier ring proportional to shieldHp / maxHp
      const shFrac = Math.max(0.25, Math.min(1, shieldHp / Math.max(1, u.resources.maxHp)));
      ctx.strokeStyle = '#38e6d0';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.arc(c.x, c.y, r + 4.5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * shFrac);
      ctx.stroke();
    }

    if (isVuln) {
      ctx.strokeStyle = COLORS.vulnerable;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(c.x, c.y, r + 4, 0, Math.PI * 2);
      ctx.stroke();
    }

    // v6 status indicator dots around outer perimeter (haste, fortify, empower, slow, weaken, marked)
    const statusColors: Record<string, string> = {
      haste: '#3ef0c8',
      fortify: '#60a5ff',
      empower: '#ffd56a',
      slow: '#e09f42',
      weaken: '#c084fc',
      marked: '#ff588c',
    };
    let stIdx = 0;
    for (const st of u.statuses) {
      const col = statusColors[st.id];
      if (!col) continue;
      const a = Math.PI * 0.75 - stIdx * 0.36;
      ctx.fillStyle = col;
      ctx.strokeStyle = '#081018';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(c.x + Math.cos(a) * (r + 5), c.y + Math.sin(a) * (r + 5), 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      stIdx++;
    }

    // 120° forward facing arc (§27.4)
    const angle = Math.atan2(u.heading.z, u.heading.x);
    const halfFront = Math.PI / 3;
    ctx.strokeStyle = isAlly ? 'rgba(88, 185, 255, 0.85)' : 'rgba(255, 102, 95, 0.85)';
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.arc(c.x, c.y, r + 3, angle - halfFront, angle + halfFront);
    ctx.stroke();

    // True body circle (preserve team-tinted fill even when Broken!)
    ctx.fillStyle = baseColor;
    ctx.globalAlpha = dimmed ? 0.12 : 0.28;
    ctx.beginPath();
    ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = dimmed ? 0.3 : 1;

    ctx.strokeStyle = isBroken ? COLORS.broken : baseColor;
    ctx.lineWidth = isBroken ? 2.8 : 2.4;
    if (isBroken) ctx.setLineDash([5, 3]);
    ctx.beginPath();
    ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    if (isSelected) {
      ctx.strokeStyle = COLORS.selectedRing;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(c.x, c.y, r + 5, 0, Math.PI * 2);
      ctx.stroke();
    } else if (isInspected) {
      ctx.strokeStyle = '#ffd166';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(c.x, c.y, r + 5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (elevMm > 0) {
      const txt = `+${(elevMm / 1000).toFixed(1)}m`;
      ctx.font = `800 8px ${FONT_MONO}`;
      const tw = ctx.measureText(txt).width + 6;
      const ex = c.x + r * 0.5;
      const ey = c.y + r * 0.65;
      ctx.fillStyle = 'rgba(12, 42, 68, 0.92)';
      ctx.strokeStyle = '#7fd4ff';
      ctx.lineWidth = 1;
      ctx.fillRect(ex, ey, tw, 12);
      ctx.strokeRect(ex, ey, tw, 12);
      ctx.fillStyle = '#d6f5ff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(txt, ex + 3, ey + 6.5);
    }

    ctx.restore();
  }

  /**
   * Protected inner identity badge & directional white facing pointer redrawn ABOVE all effects/tracers.
   * Preserves team color identity even when Broken!
   */
  private drawProtectedIdentityAndFacing(
    ctx: CanvasRenderingContext2D,
    u: UnitObservation,
    dimmed: boolean,
    allies?: ReadonlyArray<UnitObservation>
  ): void {
    const c = this.worldToScreen(u.body.x, u.body.z);
    const r = Math.max(8, u.body.radius * this.camera.pxPerMm);
    const isAlly = u.team === 'ally';
    const isBroken = u.statuses.some((s) => s.id === 'broken');
    const innerR = Math.max(8.5, r * 0.76);
    const angle = Math.atan2(u.heading.z, u.heading.x);

    ctx.save();
    if (dimmed) ctx.globalAlpha = 0.35;

    // Solid directional facing pointer (crisp dark outline + bright white fill)
    const tipDist = r + 7;
    const baseDist = r - 1;
    const spread = 0.34;
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#081018';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(c.x + Math.cos(angle) * tipDist, c.y + Math.sin(angle) * tipDist);
    ctx.lineTo(c.x + Math.cos(angle - spread) * baseDist, c.y + Math.sin(angle - spread) * baseDist);
    ctx.lineTo(c.x + Math.cos(angle + spread) * baseDist, c.y + Math.sin(angle + spread) * baseDist);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Inner team-colored identity disk (keeps blue/red identity when Broken with gold ring!)
    ctx.fillStyle = isBroken
      ? isAlly
        ? COLORS.allyBrokenFill
        : COLORS.enemyBrokenFill
      : isAlly
        ? COLORS.ally
        : COLORS.enemy;
    ctx.beginPath();
    ctx.arc(c.x, c.y, innerR, 0, Math.PI * 2);
    ctx.fill();
    if (isBroken) {
      ctx.strokeStyle = COLORS.broken;
      ctx.lineWidth = 1.8;
      ctx.stroke();
    }

    // Procedural Canvas2D vector role icon (§5)
    drawRoleIcon(ctx, u.role, c.x, c.y, innerR * 0.66, isBroken ? '#fff7d6' : '#081018');

    // Non-colliding 5.5px corner hotkey pip (1/2/3/4) on allies when r >= 13
    if (isAlly && r >= 13) {
      const nwAng = (-3 * Math.PI) / 4;
      const diffNw = Math.abs(Math.atan2(Math.sin(angle - nwAng), Math.cos(angle - nwAng)));
      const pipAng = diffNw < (40 * Math.PI) / 180 ? (3 * Math.PI) / 4 : nwAng;
      const px = c.x + Math.cos(pipAng) * (r - 1);
      const py = c.y + Math.sin(pipAng) * (r - 1);
      ctx.fillStyle = '#081018';
      ctx.strokeStyle = isBroken ? COLORS.broken : COLORS.ally;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(px, py, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = `800 8px ${FONT_MONO}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(unitGlyph(u, allies), px, py + 0.5);
    }

    ctx.restore();
  }

  private drawTargetingEdges(
    ctx: CanvasRenderingContext2D,
    obs: Observation,
    state: ViewRenderState,
    mode: 'aiming' | 'paused' | 'live',
    canonIndex: Map<string, number>,
    byId: Map<string, UnitObservation>,
    aimRelevant: Set<string> | null
  ): void {
    // Track how many edges enter each target so we fan incoming arrowheads onto distinct rim ports!
    const incomingBuckets = new Map<string, TargetingEdge[]>();

    const pairGroups = new Map<string, { loId: string; hiId: string; edges: TargetingEdge[] }>();
    for (const edge of obs.targeting) {
      const iA = canonIndex.get(edge.fromId) ?? 0;
      const iB = canonIndex.get(edge.toId) ?? 0;
      const loId = iA <= iB ? edge.fromId : edge.toId;
      const hiId = iA <= iB ? edge.toId : edge.fromId;
      const key = `${loId}|${hiId}`;
      const existing = pairGroups.get(key);
      if (existing) existing.edges.push(edge);
      else pairGroups.set(key, { loId, hiId, edges: [edge] });
    }

    // Collect visible edges first in canonical order for deterministic port allocation
    const isEdgeVisible = (edge: TargetingEdge): boolean => {
      const involved =
        edge.fromId === state.selectedActorId ||
        edge.toId === state.selectedActorId ||
        edge.fromId === state.inspectedUnitId ||
        edge.toId === state.inspectedUnitId ||
        edge.kind === 'focus' ||
        edge.kind === 'forcedAggro' ||
        edge.kind === 'skill';
      if (mode === 'live' && !involved) return false;
      if (mode === 'aiming' && aimRelevant) {
        const bothRelevant = aimRelevant.has(edge.fromId) && aimRelevant.has(edge.toId);
        if (!bothRelevant && edge.kind !== 'skill' && edge.kind !== 'forcedAggro') return false;
      }
      return true;
    };

    // Canonical DESCENDING priority order (§4.1):
    // skill > forcedAggro > taunt > focus > heal > aggro > auto,
    // then ascending source index, destination index, action ID.
    // Offsets use THIS canonical index i; paint order reverses so i=0 (highest priority) paints LAST!
    for (const group of pairGroups.values()) {
      group.edges.sort((a, b) => {
        const pr = edgePriorityRank(b.kind) - edgePriorityRank(a.kind);
        if (pr !== 0) return pr;
        const sa = (canonIndex.get(a.fromId) ?? 0) - (canonIndex.get(b.fromId) ?? 0);
        if (sa !== 0) return sa;
        const da = (canonIndex.get(a.toId) ?? 0) - (canonIndex.get(b.toId) ?? 0);
        if (da !== 0) return da;
        return (a.actionId ?? 0) - (b.actionId ?? 0);
      });
      for (const e of group.edges) {
        if (!isEdgeVisible(e) || e.fromId === e.toId) continue;
        const list = incomingBuckets.get(e.toId) ?? [];
        list.push(e);
        incomingBuckets.set(e.toId, list);
      }
    }

    const getRimPortOffsetAngle = (edge: TargetingEdge): number => {
      const list = incomingBuckets.get(edge.toId);
      if (!list || list.length <= 1) return 0;
      const idx = list.indexOf(edge);
      if (idx < 0) return 0;
      return (idx - (list.length - 1) / 2) * 0.24; // ~14° separation per incoming arrow
    };

    for (const group of pairGroups.values()) {
      const loU = byId.get(group.loId);
      const hiU = byId.get(group.hiId);
      if (!loU || !hiU || !loU.alive || !hiU.alive) continue;

      const loPt = this.worldToScreen(loU.body.x, loU.body.z);
      const hiPt = this.worldToScreen(hiU.body.x, hiU.body.z);
      const gdx = hiPt.x - loPt.x;
      const gdy = hiPt.y - loPt.y;
      const gdist = Math.hypot(gdx, gdy);
      const nx = gdist >= 1 ? -gdy / gdist : 0;
      const ny = gdist >= 1 ? gdx / gdist : 1;

      // Paint in reverse canonical order so idx=0 (highest priority) paints LAST on top
      const total = group.edges.length;
      for (let idx = total - 1; idx >= 0; idx--) {
        const edge = group.edges[idx];
        if (!isEdgeVisible(edge)) continue;
        const fromU = byId.get(edge.fromId);
        const toU = byId.get(edge.toId);
        if (!fromU || !toU || !fromU.alive || !toU.alive) continue;

        const involved =
          edge.fromId === state.selectedActorId ||
          edge.toId === state.selectedActorId ||
          edge.fromId === state.inspectedUnitId ||
          edge.toId === state.inspectedUnitId ||
          edge.kind === 'forcedAggro' ||
          edge.kind === 'skill';
        const alpha = mode === 'paused' ? (involved ? 0.96 : 0.45) : 0.95;

        const p1 = this.worldToScreen(fromU.body.x, fromU.body.z);
        const p2 = this.worldToScreen(toU.body.x, toU.body.z);
        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        const dist = Math.hypot(dx, dy);

        // Coincident center offset loop with directional arrowhead + concise source→dest label!
        if (dist < 4) {
          ctx.save();
          ctx.globalAlpha = alpha;
          const loopColor =
            edge.kind === 'heal'
              ? COLORS.heal
              : edge.kind === 'taunt'
                ? COLORS.taunt
                : COLORS.ally;
          const rLoop = 10 + idx * 5;
          const cx = p1.x + 14;
          const cy = p1.y - 14 - idx * 3;
          ctx.strokeStyle = loopColor;
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.arc(cx, cy, rLoop, 0, Math.PI * 2);
          ctx.stroke();

          // Small directional arrowhead at top-right of loop
          const ax = cx + rLoop;
          const ay = cy;
          ctx.fillStyle = loopColor;
          ctx.beginPath();
          ctx.moveTo(ax, ay + 4);
          ctx.lineTo(ax - 3.5, ay - 3);
          ctx.lineTo(ax + 3.5, ay - 3);
          ctx.closePath();
          ctx.fill();

          ctx.font = `700 8px ${FONT_MONO}`;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = loopColor;
          ctx.fillText(`${edge.kind.toUpperCase()} ${unitGlyph(fromU)}→${unitGlyph(toU)}`, cx + rLoop + 4, cy);
          ctx.restore();
          continue;
        }

        const offset = 5 * (idx - (total - 1) / 2);
        const rFrom = Math.max(8, fromU.body.radius * this.camera.pxPerMm) + 2;
        const rTo = Math.max(8, toU.body.radius * this.camera.pxPerMm) + 6;
        const ux = dx / dist;
        const uy = dy / dist;

        const baseArrivalAng = Math.atan2(p1.y - p2.y, p1.x - p2.x);
        const toHeadingAng = Math.atan2(toU.heading.z, toU.heading.x);
        let arrAng = baseArrivalAng + getRimPortOffsetAngle(edge);
        // Push arrowhead slightly away if colliding straight onto the unit's facing triangle!
        const angDiff = Math.atan2(Math.sin(arrAng - toHeadingAng), Math.cos(arrAng - toHeadingAng));
        if (Math.abs(angDiff) < 0.22) {
          arrAng += angDiff >= 0 ? 0.28 : -0.28;
        }

        const sx = p1.x + ux * rFrom + nx * offset;
        const sy = p1.y + uy * rFrom + ny * offset;
        const ex = p2.x + Math.cos(arrAng) * rTo;
        const ey = p2.y + Math.sin(arrAng) * rTo;

        ctx.save();
        ctx.globalAlpha = alpha;

        let color = COLORS.playerAttack;
        let width = 1.7;
        let dash: number[] = [];

        if (edge.kind === 'auto') {
          color = fromU.team === 'ally' ? COLORS.playerAttack : COLORS.enemyAttack;
          width = 1.7;
        } else if (edge.kind === 'heal') {
          color = COLORS.heal;
          width = 2;
        } else if (edge.kind === 'focus') {
          color = COLORS.playerAttack;
          width = 2.2;
          dash = [7, 5];
        } else if (edge.kind === 'aggro') {
          color = COLORS.enemyAttack;
          width = 1.9;
          dash = [6, 5];
        } else if (edge.kind === 'forcedAggro') {
          ctx.strokeStyle = COLORS.danger;
          ctx.lineWidth = 3.2;
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(ex, ey);
          ctx.stroke();
          color = COLORS.taunt;
          width = 3.2;
          dash = [8, 8];
        } else if (edge.kind === 'skill') {
          color =
            fromU.team === 'ally'
              ? toU.team === 'ally'
                ? COLORS.heal
                : COLORS.playerAttackSkill
              : COLORS.danger;
          width = 3.0;
        } else if (edge.kind === 'taunt') {
          color = COLORS.taunt;
          width = 1.8;
          dash = [2, 5];
        }

        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex, ey);
        ctx.stroke();
        ctx.setLineDash([]);

        const headLen = width >= 3 ? 9 : 7;
        const ang = Math.atan2(ey - sy, ex - sx);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(ex, ey);
        ctx.lineTo(ex - headLen * Math.cos(ang - 0.42), ey - headLen * Math.sin(ang - 0.42));
        ctx.lineTo(ex - headLen * Math.cos(ang + 0.42), ey - headLen * Math.sin(ang + 0.42));
        ctx.closePath();
        ctx.fill();

        ctx.restore();
      }
    }
  }

  private drawVisualEvents(
    ctx: CanvasRenderingContext2D,
    _obs: Observation,
    visuals: ReadonlyArray<VisualEvent>,
    byId: Map<string, UnitObservation>,
    displayTime: number
  ): RenderedShockwaveSnapshot[] {
    const renderedShockwaves: RenderedShockwaveSnapshot[] = [];
    for (const v of visuals) {
      const age = Math.max(0, displayTime - v.tick);
      const normAge = Math.max(0, Math.min(0.9999, age / Math.max(1, v.durationTicks)));
      const frac = Math.max(0, 1 - normAge);
      ctx.save();
      ctx.globalAlpha = Math.max(0.22, frac);

      const tgtUnit = v.targetId ? byId.get(v.targetId) : undefined;
      const tgtRim = tgtUnit ? Math.max(8, tgtUnit.body.radius * this.camera.pxPerMm) + 2 : 0;

      if (v.kind === 'melee_slash' && v.from && v.to) {
        const a = this.worldToScreen(v.from.x, v.from.z);
        const b = this.worldToScreen(v.to.x, v.to.z);
        const ang = Math.atan2(b.y - a.y, b.x - a.x);
        const fullDist = Math.hypot(b.x - a.x, b.y - a.y);
        const rimDist = Math.max(12, fullDist - tgtRim);
        const isEnemy = v.actorId?.startsWith('enemy_');
        ctx.strokeStyle = isEnemy ? '#ff8b85' : '#9ce7ff';
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.arc(a.x, a.y, rimDist, ang - 0.65, ang + 0.65);
        ctx.stroke();

        const rx = b.x - Math.cos(ang) * tgtRim;
        const ry = b.y - Math.sin(ang) * tgtRim;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(rx, ry, 4.5 * frac + 2, 0, Math.PI * 2);
        ctx.stroke();
      } else if (v.kind === 'ranged_tracer' && v.from && v.to) {
        const a = this.worldToScreen(v.from.x, v.from.z);
        const b = this.worldToScreen(v.to.x, v.to.z);
        const ang = Math.atan2(b.y - a.y, b.x - a.x);
        const rx = b.x - Math.cos(ang) * tgtRim;
        const ry = b.y - Math.sin(ang) * tgtRim;
        const isEnemy = v.actorId?.startsWith('enemy_');
        ctx.strokeStyle = isEnemy ? '#ff8c66' : '#7ae7ff';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(rx, ry);
        ctx.stroke();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(rx, ry, 4 * frac + 1.5, 0, Math.PI * 2);
        ctx.stroke();
      } else if (v.kind === 'heal_beam' && v.from && v.to) {
        const a = this.worldToScreen(v.from.x, v.from.z);
        const b = this.worldToScreen(v.to.x, v.to.z);
        const ang = Math.atan2(b.y - a.y, b.x - a.x);
        const rx = b.x - Math.cos(ang) * tgtRim;
        const ry = b.y - Math.sin(ang) * tgtRim;
        ctx.strokeStyle = COLORS.heal;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(rx, ry);
        ctx.stroke();
      } else if (v.kind === 'dash_trail' && v.from && v.to) {
        const a = this.worldToScreen(v.from.x, v.from.z);
        const b = this.worldToScreen(v.to.x, v.to.z);
        ctx.strokeStyle = v.actorId?.startsWith('enemy_') ? COLORS.danger : COLORS.allyArea;
        ctx.lineWidth = 6;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      } else if (v.kind === 'area_impact' && v.footprint?.kind === 'circle') {
        // §10.2 Burst shockwave: lasts 3t, expands from 20% to 100% of splashRadius, alpha = 0.65 * (1 - f)
        const c = this.worldToScreen(v.footprint.center.x, v.footprint.center.z);
        const fullR = (v.footprint.radius + v.footprint.originRadius) * this.camera.pxPerMm;
        const ringR = fullR * (0.2 + 0.8 * normAge);
        const alpha = 0.65 * (1 - normAge);
        const isEnemy = v.actorId?.startsWith('enemy_');
        const isHealSkill = v.skillId === 'simone_heal';
        const isVulnSkill = v.skillId === 'simone_vulnerability';
        ctx.globalAlpha = alpha;
        ctx.fillStyle = isHealSkill
          ? 'rgba(104, 239, 173, 0.20)'
          : isVulnSkill
            ? 'rgba(216, 134, 255, 0.20)'
            : isEnemy
              ? 'rgba(255, 180, 120, 0.20)'
              : 'rgba(155, 240, 255, 0.20)';
        ctx.strokeStyle = isHealSkill
          ? COLORS.heal
          : isVulnSkill
            ? COLORS.vulnerable
            : isEnemy
              ? '#ffd9a0'
              : '#aaf5ff';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(c.x, c.y, ringR, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        renderedShockwaves.push({
          eventId: v.eventId,
          projectileId: v.projectileId,
          radiusPx: ringR,
          alpha,
        });
      } else if (v.kind === 'cone_impact' && v.footprint?.kind === 'cone') {
        // Resolved cone impact flash: warm fading dashed outline distinct from active red cone
        const o = this.worldToScreen(v.footprint.origin.x, v.footprint.origin.z);
        const r = (v.footprint.range + v.footprint.originRadius) * this.camera.pxPerMm;
        const ang = Math.atan2(v.footprint.heading.z, v.footprint.heading.x);
        const half = v.footprint.degrees === 120 ? Math.PI / 3 : Math.PI / 4;
        ctx.fillStyle = 'rgba(255, 235, 190, 0.14)';
        ctx.strokeStyle = 'rgba(255, 232, 175, 0.85)';
        ctx.lineWidth = 2;
        ctx.setLineDash([7, 5]);
        ctx.beginPath();
        ctx.moveTo(o.x, o.y);
        ctx.arc(o.x, o.y, r, ang - half, ang + half);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (v.kind === 'taunt_ring' && v.from) {
        const c = this.worldToScreen(v.from.x, v.from.z);
        const expand = 16 + (1 - frac) * 90;
        ctx.strokeStyle = COLORS.taunt;
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.arc(c.x, c.y, expand, 0, Math.PI * 2);
        ctx.stroke();
      } else if (
        (v.kind === 'break_flash' ||
          v.kind === 'interrupt_flash' ||
          v.kind === 'death_burst' ||
          v.kind === 'shield_flash' ||
          v.kind === 'buff_pulse' ||
          v.kind === 'hazard_pulse' ||
          v.kind === 'wave_spawn') &&
        (v.to || v.from)
      ) {
        const pt = v.to ?? v.from!;
        const c = this.worldToScreen(pt.x, pt.z);
        ctx.strokeStyle =
          v.kind === 'break_flash'
            ? COLORS.broken
            : v.kind === 'interrupt_flash'
              ? COLORS.allyArea
              : v.kind === 'shield_flash'
                ? '#38e6d0'
                : v.kind === 'buff_pulse'
                  ? COLORS.heal
                  : v.kind === 'wave_spawn'
                    ? '#ffb84d'
                    : v.kind === 'hazard_pulse'
                      ? '#ff5238'
                      : COLORS.danger;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(c.x, c.y, 18 + (1 - frac) * 20, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
    return renderedShockwaves;
  }

  private drawUnitPlate(
    ctx: CanvasRenderingContext2D,
    job: PlateJob,
    rect: PlacedLabel,
    state: ViewRenderState
  ): void {
    const { u, lines, compact, dimmed } = job;
    const isSelected = u.id === state.selectedActorId;
    const isAlly = u.team === 'ally';
    const p = rect.strokePad;
    const ix = rect.x + p;
    const iy = rect.y + p;
    const iw = rect.w - p * 2;
    const ih = rect.h - p * 2;

    ctx.save();
    if (dimmed) ctx.globalAlpha = 0.3;

    ctx.fillStyle = 'rgba(11, 18, 28, 0.92)';
    ctx.strokeStyle = isSelected
      ? COLORS.selectedRing
      : lines.exposedTag
        ? COLORS.danger
        : u.forcedTargetId
          ? COLORS.taunt
          : isAlly
            ? 'rgba(88, 185, 255, 0.58)'
            : 'rgba(255, 102, 95, 0.58)';
    ctx.lineWidth = isSelected ? 1.6 : 1;
    ctx.fillRect(ix, iy, iw, ih);
    ctx.strokeRect(ix, iy, iw, ih);

    const x = ix + 5;
    const innerW = iw - 10;
    let y = iy + 10;

    ctx.font = `700 9.5px ${FONT_MONO}`;
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.fillStyle = isAlly ? COLORS.ally : COLORS.enemy;
    ctx.fillText(lines.name, x, y);
    if (lines.exposedTag) {
      const nw = ctx.measureText(lines.name + ' ').width;
      ctx.fillStyle = COLORS.danger;
      ctx.fillText(lines.exposedTag, x + nw, y);
    }
    ctx.textAlign = 'right';
    ctx.fillStyle = COLORS.textPrimary;
    ctx.fillText(lines.hpText, ix + iw - 5, y);

    y += 4;
    this.drawMiniBar(ctx, x, y, innerW, 4, u.resources.hp / u.resources.maxHp, COLORS.hp);
    y += 6;
    if (!compact) {
      this.drawMiniBar(ctx, x, y, innerW, 3, u.resources.energy / u.resources.maxEnergy, COLORS.energy);
      y += 5;
    }
    const isBroken = u.statuses.some((s) => s.id === 'broken');
    this.drawMiniBar(
      ctx,
      x,
      y,
      innerW,
      3,
      u.resources.break / u.resources.maxBreak,
      isBroken ? COLORS.broken : COLORS.breakBar
    );
    y += 4;

    if (!compact || lines.statusTags.length > 0) {
      y += 9;
      ctx.font = `600 8.5px ${FONT_MONO}`;
      const tagText = lines.statusTags.map((t) => t.text).join(' ');
      const tagW = lines.statusTags.length > 0 ? ctx.measureText(tagText).width : 0;
      const tgtW = !compact ? ctx.measureText(lines.targetText).width : 0;
      const separateStatusRow = !compact && lines.statusTags.length > 0 && tagW + tgtW + 10 > innerW;

      if (!compact) {
        ctx.textAlign = 'left';
        ctx.fillStyle = lines.targetColor;
        ctx.fillText(lines.targetText, x, y);
      }
      if (lines.statusTags.length > 0) {
        if (separateStatusRow) {
          y += 10;
          ctx.textAlign = 'left';
          let tx = x;
          for (const t of lines.statusTags) {
            ctx.fillStyle = t.color;
            ctx.fillText(t.text, tx, y);
            tx += ctx.measureText(t.text + ' ').width;
          }
        } else {
          ctx.textAlign = 'right';
          let tx = ix + iw - 5;
          for (let i = lines.statusTags.length - 1; i >= 0; i--) {
            const t = lines.statusTags[i];
            ctx.fillStyle = t.color;
            ctx.fillText(t.text, tx, y);
            tx -= ctx.measureText(t.text + ' ').width;
          }
        }
      }
    }

    if (lines.actionLine) {
      y += 10;
      ctx.textAlign = 'left';
      ctx.font = `700 8.5px ${FONT_MONO}`;
      ctx.fillStyle = lines.actionColor;
      ctx.fillText(lines.actionLine, x, y);
      if (lines.actionSub) {
        y += 10;
        ctx.fillStyle = COLORS.textPrimary;
        ctx.fillText(lines.actionSub, x, y);
      }
      if (lines.actionPct !== null) {
        y += 3;
        this.drawMiniBar(ctx, x, y, innerW, 3, lines.actionPct, lines.actionColor);
      }
    }

    ctx.restore();
  }

  private drawMiniBar(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    ratio: number,
    color: string
  ): void {
    const clamped = Math.max(0, Math.min(1, ratio));
    ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = color;
    ctx.fillRect(x, y, Math.round(w * clamped), h);
  }
}
