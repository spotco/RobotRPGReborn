import {
  ActionState,
  computeActionTimeline,
  formatRealSeconds,
  formatTickBoundary,
  formatTickDuration,
  Observation,
  PreviewResult,
  TargetingEdge,
  TimeSpeed,
  TuningConfig,
  UnitObservation,
  Vec2,
  VisualEvent,
} from '../core';
import { formatMm } from '../core/math';
import { buildAimTooltipContent } from './aim-tooltip';
import {
  CircleExclusion,
  computeSafeBounds,
  DomExclusion,
  edgePriorityRank,
  LayoutRect,
  LayoutSnapshot,
  OccupancySolver,
  PlacedLabel,
  rectsOverlap,
} from './layout-solver';

export interface CameraState {
  centerX: number; // world mm
  centerZ: number; // world mm
  pxPerMm: number; // screen pixels per mm
}

export interface OriginalMarkInfo {
  actionId: number;
  skillId: string;
  targetId: string | null;
  targetPos: Vec2 | null;
  startedTick: number;
}

export interface TargetingModeUI {
  actorId: string;
  slot: 'Q' | 'E';
  skillId: string;
  displayName: string;
  targetMode: 'enemy' | 'ally' | 'point' | 'direction' | 'self';
  range: number;
  hoverWorld: Vec2 | null;
  hoverUnitId: string | null;
  preview: PreviewResult | null;
  queuePreview?: PreviewResult | null;
}

export interface ViewRenderState {
  obs: Observation;
  tuning: Readonly<TuningConfig>;
  speed: TimeSpeed;
  selectedActorId: string;
  inspectedUnitId: string | null;
  hoverUnitId: string | null;
  hoverWorld: Vec2 | null;
  cursorScreen: { x: number; y: number } | null;
  targetingMode: TargetingModeUI | null;
  paused: boolean;
  shiftHeld: boolean;
  originalMarks: ReadonlyMap<number, OriginalMarkInfo>;
  domExclusions?: ReadonlyArray<DomExclusion>;
}

const COLORS = {
  bg: '#0d141d',
  arenaFloor: '#141f2c',
  gridLine: 'rgba(130, 165, 205, 0.08)',
  gridMajor: 'rgba(130, 165, 205, 0.16)',
  arenaBorder: '#4f6d8c',
  ally: '#58B9FF',
  selectedRing: '#FFFFFF',
  enemy: '#FF665F',
  hp: '#55D68B',
  energy: '#53BFFF',
  breakBar: '#FFB84D',
  broken: '#FFE16B',
  heal: '#68EFAD',
  vulnerable: '#D886FF',
  danger: '#FF4B55',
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
  fg: ActionState;
  nextImpactTick: number;
  anchorX: number;
  anchorY: number;
  lines: Array<{ text: string; color: string; bold?: boolean }>;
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
    enText: string;
    brText: string;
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

export class TopDownCombatView {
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
  private lastLayoutSnapshot: LayoutSnapshot | null = null;

  constructor(host: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'combat-canvas';
    this.canvas.setAttribute('data-testid', 'combat-canvas');
    host.innerHTML = '';
    host.appendChild(this.canvas);
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('2D Canvas context unavailable');
    this.ctx = ctx;
    this.resize();
  }

  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  getLayoutSnapshot(): LayoutSnapshot | null {
    return this.lastLayoutSnapshot ? JSON.parse(JSON.stringify(this.lastLayoutSnapshot)) : null;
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
    const safe =
      domExclusions && domExclusions.length > 0
        ? computeSafeBounds(this.width, this.height, domExclusions)
        : {
            x: 16,
            y: 62,
            w: Math.max(240, this.width - 304),
            h: Math.max(180, this.height - 252),
          };

    // 5% padding around arena inside unobstructed measured safe area (§27.1, §4.4)
    const scaleX = (safe.w * 0.9) / arenaWidth;
    const scaleZ = (safe.h * 0.9) / arenaDepth;
    this.camera.pxPerMm = Math.min(scaleX, scaleZ);

    const viewCenterX = safe.x + safe.w / 2;
    const viewCenterY = safe.y + safe.h / 2;
    const offsetPxX = this.width / 2 - viewCenterX;
    const offsetPxY = this.height / 2 - viewCenterY;

    this.camera.centerX = arenaWidth / 2 + offsetPxX / this.camera.pxPerMm;
    this.camera.centerZ = arenaDepth / 2 + offsetPxY / this.camera.pxPerMm;
    this.hasFittedOnce = true;
  }

  panByPixels(dxPx: number, dyPx: number): void {
    this.camera.centerX += dxPx / this.camera.pxPerMm;
    this.camera.centerZ += dyPx / this.camera.pxPerMm;
  }

  zoomAtScreenPoint(screenX: number, screenY: number, factor: number): void {
    const before = this.screenToWorld(screenX, screenY);
    const nextScale = Math.max(0.015, Math.min(0.18, this.camera.pxPerMm * factor));
    this.camera.pxPerMm = nextScale;
    const after = this.screenToWorld(screenX, screenY);
    this.camera.centerX += before.x - after.x;
    this.camera.centerZ += before.z - after.z;
  }

  worldToScreen(xMm: number, zMm: number): { x: number; y: number } {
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
    // Keep enemy casters with active committed foreground threats clear for decision context
    for (const u of obs.units) {
      if (u.alive && u.team === 'enemy' && u.actions.foreground && (u.actions.foreground.phase === 'cast' || u.actions.foreground.phase === 'channel')) {
        rel.add(u.id);
      }
    }
    return rel;
  }

  render(state: ViewRenderState): void {
    const { obs, tuning, speed } = state;
    const domExclusions = state.domExclusions ?? [];
    if (!this.hasFittedOnce) {
      this.fitArena(obs.arena.width, obs.arena.depth, domExclusions);
    }

    const mode = this.getMode(state);
    const byId = new Map<string, UnitObservation>();
    const canonIndex = new Map<string, number>();
    obs.units.forEach((u, idx) => {
      byId.set(u.id, u);
      canonIndex.set(u.id, idx);
    });

    const aimRelevant = mode === 'aiming' ? this.getAimRelevantIds(obs, state.targetingMode) : null;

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

    // Meter coordinate ruler marks
    ctx.fillStyle = 'rgba(153, 174, 199, 0.5)';
    ctx.font = `600 9.5px ${FONT_MONO}`;
    ctx.textAlign = 'center';
    for (let x = 0; x <= obs.arena.width; x += 4000) {
      const p = this.worldToScreen(x, 0);
      ctx.fillText(`${x / 1000}m`, p.x, tl.y - 5);
    }
    ctx.textAlign = 'right';
    for (let z = 0; z <= obs.arena.depth; z += 4000) {
      const p = this.worldToScreen(0, z);
      ctx.fillText(`${z / 1000}m`, tl.x - 5, p.y + 3);
    }

    ctx.strokeStyle = COLORS.arenaBorder;
    ctx.lineWidth = 2;
    ctx.strokeRect(tl.x, tl.y, arenaW, arenaH);

    // =========================================================================
    // LAYER 2: Obstacles & destructible cover (highlight intersected in aiming)
    // =========================================================================
    const aimTerrain = mode === 'aiming' ? state.targetingMode?.preview?.terrain : undefined;
    const terrainLabelCandidates: Array<{ id: string; text: string; color: string; x: number; y: number }> = [];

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
        const bw = Math.max(26, Math.min(w - 6, 52));
        const bx = cx - bw / 2;
        const by = cy - 2;
        ctx.fillStyle = 'rgba(0,0,0,0.6)';
        ctx.fillRect(bx, by, bw, 5);
        ctx.fillStyle = '#f0c96e';
        ctx.fillRect(bx, by, bw * (o.hp / o.maxHp), 5);
      }
      // Show compact inside label only when it fits comfortably; otherwise queue for occupancy
      if (o.kind === 'high' && w >= 36 && h >= 28) {
        ctx.fillStyle = '#e8f1fa';
        ctx.font = `700 8.5px ${FONT_MONO}`;
        ctx.textAlign = 'center';
        ctx.fillText('WALL', cx, cy + 3);
      } else if (o.maxHp > 0) {
        terrainLabelCandidates.push({
          id: `obs_${o.id}`,
          text: `${o.id} ${o.hp}/${o.maxHp}`,
          color: '#eef5ff',
          x: cx,
          y: cy - 8,
        });
      }
    }

    // =========================================================================
    // LAYER 3: Planned movement paths (+ dotted queued intents in Paused mode)
    // =========================================================================
    for (const u of obs.units) {
      if (!u.alive) continue;
      const isSelected = u.id === state.selectedActorId;
      const isInspected = u.id === state.inspectedUnitId;
      const isRelevant = !aimRelevant || aimRelevant.has(u.id);

      // Live mode: only selected/inspected if active
      if (mode === 'live' && !isSelected && !isInspected) continue;

      if (u.currentPath.length >= 2) {
        ctx.save();
        ctx.globalAlpha = mode === 'aiming' && !isRelevant ? 0.3 : isSelected ? 0.92 : 0.55;
        ctx.strokeStyle = u.team === 'ally' ? COLORS.ally : COLORS.enemy;
        ctx.lineWidth = isSelected ? 2 : 1.3;
        ctx.beginPath();
        u.currentPath.forEach((wp, idx) => {
          const sp = this.worldToScreen(wp.x, wp.z);
          if (idx === 0) ctx.moveTo(sp.x, sp.y);
          else ctx.lineTo(sp.x, sp.y);
        });
        ctx.stroke();
        const end = u.currentPath[u.currentPath.length - 1];
        const ep = this.worldToScreen(end.x, end.z);
        ctx.fillStyle = ctx.strokeStyle;
        ctx.beginPath();
        ctx.arc(ep.x, ep.y, isSelected ? 3.8 : 2.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Dotted queued intents with FIFO numbered markers in Paused mode
      if (mode === 'paused' && u.queue.length > 0) {
        let prevPt: Vec2 =
          u.currentPath.length > 0 ? u.currentPath[u.currentPath.length - 1] : { x: u.body.x, z: u.body.z };
        u.queue.forEach((qCmd, qIdx) => {
          const raw = qCmd.kind === 'queue' ? qCmd.command : qCmd;
          let dest: Vec2 | null = null;
          let color = COLORS.ally;
          if (raw.kind === 'move') {
            dest = raw.pos;
          } else if (raw.kind === 'focus' || raw.kind === 'flank' || raw.kind === 'kite') {
            const tgt = byId.get(raw.targetId);
            if (tgt) dest = { x: tgt.body.x, z: tgt.body.z };
            color = '#ffd166';
          } else if (raw.kind === 'cast') {
            color = COLORS.allyArea;
            if (raw.target.kind === 'point') dest = raw.target.pos;
            else if (raw.target.kind === 'unit') {
              const tgt = byId.get(raw.target.id);
              if (tgt) dest = { x: tgt.body.x, z: tgt.body.z };
            }
          }
          if (!dest) return;
          const a = this.worldToScreen(prevPt.x, prevPt.z);
          const b = this.worldToScreen(dest.x, dest.z);
          ctx.save();
          ctx.strokeStyle = color;
          ctx.globalAlpha = 0.78;
          ctx.lineWidth = 1.5;
          ctx.setLineDash([2, 4]);
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(b.x, b.y, 7, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#081018';
          ctx.font = `800 8.5px ${FONT_MONO}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(qIdx + 1), b.x, b.y + 0.5);
          ctx.restore();
          prevPt = dest;
        });
      }
    }

    // =========================================================================
    // LAYER 4: Committed enemy & allied danger fills and high-contrast boundaries
    // =========================================================================
    const telegraphJobs: TelegraphJob[] = [];
    const telegraphMarkers: CircleExclusion[] = [];

    const processCommitted = (isEnemy: boolean) => {
      for (const u of obs.units) {
        if (!u.alive || (u.team === 'enemy') !== isEnemy) continue;
        const fg = u.actions.foreground;
        if (!fg || (fg.phase !== 'cast' && fg.phase !== 'channel')) continue;
        const tl = computeActionTimeline(fg, obs.tick, tuning);
        // Remove danger immediately when recovered, interrupted, or exhausted (§2.2, §4.4)
        if (tl.isRecovering || tl.remainingImpactCount <= 0 || tl.nextImpactTick === null) continue;

        const fp = fg.footprint;
        if (fp.kind === 'none' || fp.kind === 'unit' || fp.kind === 'aura') continue;

        const stroke = isEnemy ? COLORS.danger : COLORS.allyArea;
        const fill = isEnemy ? 'rgba(255, 75, 85, 0.20)' : 'rgba(85, 223, 255, 0.16)';
        const casterPt = this.worldToScreen(u.body.x, u.body.z);
        let labelAnchor: { x: number; y: number } | null = null;

        ctx.save();
        if (fp.kind === 'circle') {
          const c = this.worldToScreen(fp.center.x, fp.center.z);
          const r = (fp.radius + fp.originRadius) * this.camera.pxPerMm;
          ctx.fillStyle = fill;
          ctx.strokeStyle = stroke;
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();

          if (fp.originRadius === 0) {
            ctx.strokeStyle = isEnemy ? 'rgba(255, 75, 85, 0.72)' : 'rgba(85, 223, 255, 0.72)';
            ctx.lineWidth = 1.5;
            ctx.setLineDash([5, 4]);
            ctx.beginPath();
            ctx.moveTo(casterPt.x, casterPt.y);
            ctx.lineTo(c.x, c.y);
            ctx.stroke();
            ctx.setLineDash([]);
            // Center marker exclusion
            ctx.fillStyle = stroke;
            ctx.beginPath();
            ctx.arc(c.x, c.y, 4, 0, Math.PI * 2);
            ctx.fill();
            telegraphMarkers.push({ x: c.x, y: c.y, r: 8 });
          }
          labelAnchor = { x: c.x, y: c.y };
        } else if (fp.kind === 'cone') {
          const o = this.worldToScreen(fp.origin.x, fp.origin.z);
          const r = (fp.range + fp.originRadius) * this.camera.pxPerMm;
          const baseAngle = Math.atan2(fp.heading.z, fp.heading.x);
          const half = Math.PI / 4;
          ctx.fillStyle = fill;
          ctx.strokeStyle = stroke;
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.moveTo(o.x, o.y);
          ctx.arc(o.x, o.y, r, baseAngle - half, baseAngle + half);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          labelAnchor = {
            x: o.x + Math.cos(baseAngle) * r * 0.68,
            y: o.y + Math.sin(baseAngle) * r * 0.68,
          };
          telegraphMarkers.push({ x: labelAnchor.x, y: labelAnchor.y, r: 6 });
        } else if (fp.kind === 'capsule') {
          this.drawCapsule(ctx, fp.from, fp.to, fp.radius, fill, stroke);
          const a = this.worldToScreen(fp.from.x, fp.from.z);
          const b = this.worldToScreen(fp.to.x, fp.to.z);
          labelAnchor = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
          telegraphMarkers.push({ x: b.x, y: b.y, r: 8 });
        }
        ctx.restore();

        if (labelAnchor) {
          const d = Math.max(0, tl.nextImpactTick - obs.tick);
          const verb = tl.isSweep ? 'SWEEP' : 'HIT';
          const countLabel = tl.isSweep
            ? `${tl.remainingImpactCount} checks`
            : `${tl.remainingImpactCount} left`;
          const lines: Array<{ text: string; color: string; bold?: boolean }> = [
            { text: `${u.displayName}: ${fg.displayName}`, color: '#ffffff', bold: true },
            {
              text: `${verb} ${formatTickDuration(d)} · ${formatRealSeconds(d, speed)} · ${countLabel}`,
              color: stroke,
            },
          ];
          if (mode === 'paused' && isEnemy) {
            const mark = state.originalMarks.get(fg.instanceId);
            if (mark?.targetId) {
              const markName = byId.get(mark.targetId)?.displayName ?? mark.targetId;
              const ptNote = mark.targetPos
                ? ` → (${formatMm(mark.targetPos.x)}, ${formatMm(mark.targetPos.z)})`
                : '';
              lines.push({ text: `Mark: ${markName}${ptNote}`, color: '#ffd166' });
            }
          }
          ctx.font = `700 9.5px ${FONT_MONO}`;
          let maxW = 0;
          for (const l of lines) maxW = Math.max(maxW, ctx.measureText(l.text).width);
          telegraphJobs.push({
            id: `tg_${u.id}_${fg.instanceId}`,
            isEnemy,
            caster: u,
            fg,
            nextImpactTick: tl.nextImpactTick,
            anchorX: labelAnchor.x,
            anchorY: labelAnchor.y,
            lines,
            stroke,
            w: Math.ceil(maxW + 12),
            h: lines.length * 13 + 7,
          });
        }
      }
    };
    processCommitted(true);
    processCommitted(false);

    // =========================================================================
    // LAYER 5: Active gold dashed taunt ring (label reserved via occupancy)
    // =========================================================================
    const tauntLabelCandidates: Array<{ id: string; text: string; anchorX: number; anchorY: number }> = [];
    for (const u of obs.units) {
      if (!u.alive || !u.actions.aura) continue;
      const fp = u.actions.aura.footprint;
      if (fp.kind !== 'aura') continue;
      const c = this.worldToScreen(fp.center.x, fp.center.z);
      const rPx = (fp.radius + fp.originRadius) * this.camera.pxPerMm;
      ctx.save();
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
      ctx.restore();
      const heldNames =
        mode === 'paused' && fp.affectedIds.length > 0
          ? `: ${fp.affectedIds.map((id) => byId.get(id)?.displayName ?? id).join(', ')}`
          : ` (${fp.affectedIds.length} held)`;
      tauntLabelCandidates.push({
        id: `taunt_${u.id}`,
        text: `TAUNT ∞${heldNames}`,
        anchorX: c.x,
        anchorY: c.y - rPx,
      });
    }

    // =========================================================================
    // PRE-COMPUTE UNIFIED CSS-PX OCCUPANCY PLAN (§4.4)
    // Reservation order:
    //   1. Aim tooltip
    //   2. Enemy deadlines (next impact asc, then actionId)
    //   3. Allied telegraphs
    //   4. Selected / hovered / threatened unit plates
    //   5. Remaining unit plates (canonical unit order)
    //   6. Taunt / terrain labels
    //   7. Decisive Break / Interrupt / skill combat text
    //   8. Routine auto-attack floats by eventId (12 px gap vs telegraph/aim)
    // =========================================================================
    const circleExclusions: CircleExclusion[] = [];
    for (const u of obs.units) {
      if (!u.alive) continue;
      const c = this.worldToScreen(u.body.x, u.body.z);
      const r = Math.max(8, u.body.radius * this.camera.pxPerMm);
      circleExclusions.push({ x: c.x, y: c.y, r: r + 8 }); // +8px facing margin
    }
    if (state.cursorScreen && (state.hoverUnitId || mode === 'aiming')) {
      circleExclusions.push({ x: state.cursorScreen.x, y: state.cursorScreen.y, r: 8 });
    }
    for (const m of telegraphMarkers) circleExclusions.push(m);

    const solver = new OccupancySolver(this.width, this.height, domExclusions, circleExclusions);

    // 1. Aim tooltip
    let aimTooltipPlaced: PlacedLabel | null = null;
    let aimTooltipData: ReturnType<typeof buildAimTooltipContent> | null = null;
    let aimTooltipAnchor: { x: number; y: number } | null = null;
    if (mode === 'aiming' && state.targetingMode?.preview) {
      const tm = state.targetingMode;
      const tmPreview = tm.preview!;
      aimTooltipData = buildAimTooltipContent({
        actorId: tm.actorId,
        slot: tm.slot,
        skillId: tm.skillId,
        displayName: tm.displayName,
        preview: tmPreview,
        obs,
        tuning,
        speed,
        shiftQueue: state.shiftHeld,
      });
      const tipWorld = tmPreview.targetPos ?? tm.hoverWorld;
      if (tipWorld) {
        aimTooltipAnchor = this.worldToScreen(tipWorld.x, tipWorld.z);
      } else if (state.cursorScreen) {
        aimTooltipAnchor = { ...state.cursorScreen };
      }
      if (aimTooltipAnchor && aimTooltipData) {
        ctx.font = `700 10px ${FONT_MONO}`;
        let maxW = 0;
        for (const l of aimTooltipData.lines) {
          maxW = Math.max(maxW, ctx.measureText(l.text).width);
        }
        const tw = Math.min(390, Math.ceil(maxW + 16));
        const th = aimTooltipData.lines.length * 14 + 10;
        aimTooltipPlaced = solver.place({
          kind: 'aim_tooltip',
          id: 'aim_tooltip',
          anchorX: aimTooltipAnchor.x,
          anchorY: aimTooltipAnchor.y,
          anchorRadius: 14,
          w: tw,
          h: th,
          preferredDirOrder: [
            { dx: 1, dy: -1 },
            { dx: 1, dy: 0 },
            { dx: 1, dy: 1 },
            { dx: -1, dy: -1 },
            { dx: -1, dy: 0 },
            { dx: -1, dy: 1 },
            { dx: 0, dy: -1 },
            { dx: 0, dy: 1 },
          ],
        });
      }
    }

    // 2. Enemy deadlines sorted by next impact ascending, then actionId
    const enemyTelegraphs = telegraphJobs
      .filter((t) => t.isEnemy)
      .sort((a, b) =>
        a.nextImpactTick !== b.nextImpactTick
          ? a.nextImpactTick - b.nextImpactTick
          : a.fg.instanceId - b.fg.instanceId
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
        preferredCenter: { x: job.anchorX, y: job.anchorY },
      });
      if (placed) placedTelegraphs.push({ job, rect: placed });
    }

    // 3. Allied telegraphs
    const allyTelegraphs = telegraphJobs
      .filter((t) => !t.isEnemy)
      .sort((a, b) =>
        a.nextImpactTick !== b.nextImpactTick
          ? a.nextImpactTick - b.nextImpactTick
          : a.fg.instanceId - b.fg.instanceId
      );
    for (const job of allyTelegraphs) {
      const placed = solver.place({
        kind: 'ally_telegraph',
        id: job.id,
        anchorX: job.anchorX,
        anchorY: job.anchorY,
        w: job.w,
        h: job.h,
        preferredCenter: { x: job.anchorX, y: job.anchorY },
      });
      if (placed) placedTelegraphs.push({ job, rect: placed });
    }

    // 4 & 5. Build unit plate jobs and reserve priority plates first, then remaining in canonical order
    const plateJobs: PlateJob[] = [];
    const living = obs.units.filter((u) => u.alive);
    for (const u of living) {
      const c = this.worldToScreen(u.body.x, u.body.z);
      const r = Math.max(8, u.body.radius * this.camera.pxPerMm);
      const compact = mode === 'live';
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

      const tgtId = u.forcedTargetId ?? u.targetId;
      const tgtName = tgtId ? byId.get(tgtId)?.displayName ?? tgtId : '-';
      const tgtText = u.forcedTargetId ? `TAUNT→${tgtName}` : `→${tgtName}`;

      let actionLine: string | null = null;
      let actionSub: string | null = null;
      let actionColor = u.team === 'ally' ? COLORS.allyArea : COLORS.danger;
      let actionPct: number | null = null;

      const fg = u.actions.foreground;
      const aura = u.actions.aura;
      if (fg) {
        const tl = computeActionTimeline(fg, obs.tick, tuning);
        const rem = tl.phaseRemainingTicks !== null ? formatTickDuration(tl.phaseRemainingTicks) : '∞';
        actionPct = fg.totalTicks ? Math.max(0, Math.min(1, fg.elapsedTicks / fg.totalTicks)) : 1;
        if (tl.isRecovering) {
          actionColor = COLORS.textMuted;
          actionLine = compact ? `REC ${rem}` : `${fg.displayName} REC ${rem}`;
        } else {
          const hitBit =
            tl.nextImpactTick !== null
              ? ` ${tl.isSweep ? 'SWEEP' : 'HIT'} ${formatTickDuration(Math.max(0, tl.nextImpactTick - obs.tick))}`
              : '';
          actionLine = compact ? `${fg.phase.toUpperCase()} ${rem}${hitBit}` : `${fg.displayName}`;
          if (!compact) {
            actionSub = `${fg.phase.toUpperCase()} ${rem}${hitBit}${tl.recoveryEndTick !== null ? ` · end ${formatTickBoundary(tl.recoveryEndTick)}` : ''}`;
          }
        }
      } else if (aura) {
        actionColor = COLORS.taunt;
        actionLine = 'TAUNT CHANNEL ∞';
      }

      ctx.font = `700 9.5px ${FONT_MONO}`;
      const headerW = ctx.measureText(`${u.displayName.toUpperCase()} ${u.resources.hp}/${u.resources.maxHp}`).width;
      ctx.font = `600 8.5px ${FONT_MONO}`;
      const tagText = statusTags.map((t) => t.text).join(' ');
      const tagW = statusTags.length > 0 ? ctx.measureText(tagText).width : 0;
      const tgtW = compact ? 0 : ctx.measureText(tgtText).width;
      ctx.font = `700 8.5px ${FONT_MONO}`;
      const actW = actionLine ? ctx.measureText(actionLine).width : 0;
      const actSubW = actionSub ? ctx.measureText(actionSub).width : 0;
      const sameRowTagFit = compact || statusTags.length === 0 || tagW + tgtW + 14 <= 190;
      const contentW = Math.max(
        compact ? 94 : 114,
        headerW + 12,
        sameRowTagFit ? tagW + tgtW + 14 : Math.max(tagW, tgtW) + 6,
        actW,
        actSubW
      );
      const w = Math.min(compact ? 142 : 200, Math.ceil(contentW + 10));

      let h = compact ? 29 : 41;
      if (!compact) {
        h += 11; // target row
        if (statusTags.length > 0 && !sameRowTagFit) h += 10; // extra status row so zero internal overlap
      } else if (statusTags.length > 0) {
        h += 11;
      }
      if (actionLine) h += 12;
      if (actionSub) h += 11;
      if (actionPct !== null) h += 4;

      plateJobs.push({
        u,
        priority,
        anchorX: c.x,
        anchorY: c.y,
        anchorRadius: r + 8,
        w,
        h,
        compact,
        dimmed,
        lines: {
          name: u.displayName.toUpperCase(),
          hpText: `${u.resources.hp}/${u.resources.maxHp}`,
          enText: `${u.resources.energy}`,
          brText: `${u.resources.break}/${u.resources.maxBreak}`,
          statusTags,
          targetText: tgtText,
          targetColor: u.forcedTargetId ? COLORS.taunt : COLORS.textMuted,
          actionLine,
          actionColor,
          actionPct,
          actionSub,
        },
      });
    }

    const placedPlates: Array<{ job: PlateJob; rect: PlacedLabel }> = [];
    for (const job of plateJobs.filter((p) => p.priority)) {
      const placed = solver.place({
        kind: 'unit_plate_priority',
        id: `plate_${job.u.id}`,
        anchorX: job.anchorX,
        anchorY: job.anchorY,
        anchorRadius: job.anchorRadius,
        w: job.w,
        h: job.h,
      });
      if (placed) placedPlates.push({ job, rect: placed });
    }
    for (const job of plateJobs.filter((p) => !p.priority)) {
      const placed = solver.place({
        kind: 'unit_plate',
        id: `plate_${job.u.id}`,
        anchorX: job.anchorX,
        anchorY: job.anchorY,
        anchorRadius: job.anchorRadius,
        w: job.w,
        h: job.h,
      });
      if (placed) placedPlates.push({ job, rect: placed });
    }

    // 6. Taunt / terrain labels
    const placedMisc: Array<{ text: string; color: string; rect: PlacedLabel; kind: 'taunt' | 'terrain' }> = [];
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
        preferredCenter: { x: t.anchorX, y: t.anchorY - 12 },
        allowGridFallback: false,
      });
      if (placed) placedMisc.push({ text: t.text, color: COLORS.taunt, rect: placed, kind: 'taunt' });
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
        preferredCenter: { x: t.x, y: t.y },
        allowGridFallback: false,
      });
      if (placed) placedMisc.push({ text: t.text, color: t.color, rect: placed, kind: 'terrain' });
    }

    // 7 & 8. Combat text: decisive first, then routine auto-attack floats by eventId
    const floatJobs: FloatJob[] = [];
    for (const v of obs.visualEvents) {
      if (
        v.kind !== 'damage_number' &&
        v.kind !== 'heal_number' &&
        v.kind !== 'break_flash' &&
        v.kind !== 'interrupt_flash'
      ) {
        continue;
      }
      if (!v.to) continue;
      // In aiming mode hide routine numbers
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
      const age = obs.tick - v.tick;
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
    for (const job of floatJobs
      .filter((f) => f.decisive)
      .sort((a, b) => a.v.eventId - b.v.eventId)) {
      const placed = solver.place({
        kind: 'decisive_text',
        id: job.id,
        anchorX: job.anchorX,
        anchorY: job.anchorY,
        anchorRadius: 8,
        w: job.w,
        h: job.h,
        allowGridFallback: true,
      });
      if (placed) placedFloats.push({ job, rect: placed });
    }
    for (const job of floatJobs
      .filter((f) => !f.decisive)
      .sort((a, b) => a.v.eventId - b.v.eventId)) {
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
      for (const [name, pt] of Object.entries(obs.anchors)) {
        const sp = this.worldToScreen(pt.x, pt.z);
        const label = `@${name}`;
        const w = ctx.measureText(label).width + 6;
        const rect: LayoutRect = { x: sp.x - w / 2, y: sp.y + 4, w, h: 11 };
        const overlapsAny =
          domExclusions.some((d) => rectsOverlap(rect, d, 2)) ||
          solver.placed.some((p) => rectsOverlap(rect, p, 2));
        if (overlapsAny) continue;
        ctx.fillStyle = 'rgba(140, 180, 220, 0.25)';
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(140, 180, 220, 0.42)';
        ctx.fillText(label, sp.x, sp.y + 12);
      }
    }

    // =========================================================================
    // LAYER 6: Targeting edges (clipped around reserved text rects!)
    // =========================================================================
    ctx.save();
    // Build even-odd clip region excluding all reserved label boxes
    ctx.beginPath();
    ctx.rect(0, 0, this.width, this.height);
    for (const r of solver.placed) {
      ctx.rect(r.x - 1, r.y - 1, r.w + 2, r.h + 2);
    }
    ctx.clip('evenodd');
    this.drawTargetingEdges(ctx, obs, state, mode, canonIndex, byId, aimRelevant);
    ctx.restore();

    // =========================================================================
    // LAYER 7: Unit body circles & 120° forward facing arc + solid pointer
    // =========================================================================
    for (const u of living) {
      const dimmed = mode === 'aiming' && aimRelevant !== null && !aimRelevant.has(u.id);
      this.drawUnitBody(ctx, u, state, dimmed);
    }

    // =========================================================================
    // LAYER 8: Combat visual effects (slashes, tracers, heal beams, flashes)
    // =========================================================================
    this.drawVisualEvents(ctx, obs, obs.visualEvents);

    // =========================================================================
    // LAYER 9: Unit plates
    // =========================================================================
    for (const { job, rect } of placedPlates) {
      this.drawUnitPlate(ctx, job, rect, state);
    }

    // =========================================================================
    // LAYER 10: Telegraph labels (+ taunt/terrain labels)
    // =========================================================================
    for (const { job, rect } of placedTelegraphs) {
      if (rect.displaced) {
        ctx.save();
        ctx.strokeStyle = job.stroke;
        ctx.globalAlpha = 0.65;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(job.anchorX, job.anchorY);
        ctx.lineTo(rect.x + rect.w / 2, rect.y + rect.h / 2);
        ctx.stroke();
        ctx.restore();
      }
      ctx.save();
      ctx.fillStyle = 'rgba(10, 16, 24, 0.92)';
      ctx.strokeStyle = job.stroke;
      ctx.lineWidth = 1.4;
      ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
      ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
      ctx.font = `700 9.5px ${FONT_MONO}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      job.lines.forEach((l, i) => {
        ctx.fillStyle = l.color;
        ctx.fillText(l.text, rect.x + 6, rect.y + 4 + i * 13);
      });
      ctx.restore();
    }

    for (const m of placedMisc) {
      ctx.save();
      ctx.fillStyle = 'rgba(10, 16, 24, 0.86)';
      ctx.strokeStyle = m.kind === 'taunt' ? COLORS.taunt : 'rgba(220,235,250,0.45)';
      ctx.lineWidth = 1;
      ctx.fillRect(m.rect.x, m.rect.y, m.rect.w, m.rect.h);
      ctx.strokeRect(m.rect.x, m.rect.y, m.rect.w, m.rect.h);
      ctx.font = m.kind === 'taunt' ? `700 9.5px ${FONT_MONO}` : `700 8.5px ${FONT_MONO}`;
      ctx.fillStyle = m.color;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(m.text, m.rect.x + 4, m.rect.y + m.rect.h / 2 + 0.5);
      ctx.restore();
    }

    // =========================================================================
    // LAYER 11: Reserved combat text (decisive & routine floats)
    // =========================================================================
    for (const { job, rect } of placedFloats) {
      ctx.save();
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
    // LAYER 12: Aim geometry and aim tooltip LAST on canvas! (§4.4)
    // =========================================================================
    if (mode === 'aiming' && state.targetingMode) {
      // Clip aim line/ring strokes around reserved text boxes so labels stay crisp
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, this.width, this.height);
      for (const r of solver.placed) {
        if (r.kind !== 'routine_float') {
          ctx.rect(r.x - 1, r.y - 1, r.w + 2, r.h + 2);
        }
      }
      ctx.clip('evenodd');
      this.drawAimGeometry(ctx, obs, state.targetingMode, byId);
      ctx.restore();
      if (aimTooltipPlaced && aimTooltipData) {
        if (aimTooltipAnchor && aimTooltipPlaced.displaced) {
          ctx.save();
          ctx.strokeStyle = aimTooltipData.accent;
          ctx.globalAlpha = 0.7;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(aimTooltipAnchor.x, aimTooltipAnchor.y);
          ctx.lineTo(aimTooltipPlaced.x + aimTooltipPlaced.w / 2, aimTooltipPlaced.y + aimTooltipPlaced.h / 2);
          ctx.stroke();
          ctx.restore();
        }
        this.drawAimTooltipBox(ctx, aimTooltipPlaced, aimTooltipData);
      }
    }

    ctx.restore();

    // Save read-only layout snapshot for Playwright overlap verification
    this.lastLayoutSnapshot = {
      mode,
      viewport: { width: this.width, height: this.height },
      safeBounds: computeSafeBounds(this.width, this.height, domExclusions),
      domExclusions: domExclusions.map((d) => ({ ...d })),
      placed: solver.placed.map((p) => ({ ...p })),
      suppressed: solver.suppressed.map((s) => ({ ...s })),
    };
  }

  private drawAimGeometry(
    ctx: CanvasRenderingContext2D,
    obs: Observation,
    tm: TargetingModeUI,
    byId: Map<string, UnitObservation>
  ): void {
    const actor = byId.get(tm.actorId);
    if (!actor || !actor.alive) return;
    const ac = this.worldToScreen(actor.body.x, actor.body.z);
    const rangePx =
      (tm.range + (tm.targetMode === 'point' && tm.skillId === 'ren_dash_attack' ? 0 : actor.body.radius)) *
      this.camera.pxPerMm;

    ctx.save();
    // Range ring
    ctx.strokeStyle = 'rgba(85, 223, 255, 0.75)';
    ctx.fillStyle = 'rgba(85, 223, 255, 0.04)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.arc(ac.x, ac.y, rangePx, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);

    const prev = tm.preview;
    const targetPt = prev?.targetPos ?? tm.hoverWorld;
    if (targetPt) {
      const sp = this.worldToScreen(targetPt.x, targetPt.z);
      if (!prev) {
        // Explicit invalid/unselected hover state: never draw a valid-looking cyan aiming line.
        if (tm.targetMode === 'point') {
          ctx.strokeStyle = COLORS.danger;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, 4.5, 0, Math.PI * 2);
          ctx.stroke();
        }
      } else {
        const ok = prev.ok;
        const stroke = ok ? COLORS.allyArea : COLORS.danger;

        // Connecting trajectory line
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 2;
        if (prev.terrain?.trajectoryKind === 'arc') {
          ctx.setLineDash([6, 4]);
        } else if (!ok) {
          ctx.setLineDash([4, 4]);
        }
        ctx.beginPath();
        ctx.moveTo(ac.x, ac.y);
        ctx.lineTo(sp.x, sp.y);
        ctx.stroke();
        ctx.setLineDash([]);

        // Endpoint marker
        ctx.fillStyle = stroke;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 4.5, 0, Math.PI * 2);
        ctx.fill();

        // Footprint with translucent fill so underlying plates/facing stay visible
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
    }
    ctx.restore();
    // Silence unused var warning if obs used elsewhere
    void obs;
  }

  private drawAimTooltipBox(
    ctx: CanvasRenderingContext2D,
    rect: PlacedLabel,
    data: ReturnType<typeof buildAimTooltipContent>
  ): void {
    ctx.save();
    ctx.fillStyle = 'rgba(8, 14, 24, 0.96)';
    ctx.strokeStyle = data.accent;
    ctx.lineWidth = 1.6;
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);

    ctx.font = `700 10px ${FONT_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    data.lines.forEach((l, i) => {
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
      ctx.fillText(l.text, rect.x + 8, rect.y + 6 + i * 14, rect.w - 14);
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

    if (isVuln) {
      ctx.strokeStyle = COLORS.vulnerable;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(c.x, c.y, r + 4, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 120° forward facing arc (§27.4)
    const angle = Math.atan2(u.heading.z, u.heading.x);
    const halfFront = Math.PI / 3;
    ctx.strokeStyle = isAlly ? 'rgba(88, 185, 255, 0.85)' : 'rgba(255, 102, 95, 0.85)';
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.arc(c.x, c.y, r + 3, angle - halfFront, angle + halfFront);
    ctx.stroke();

    // True body circle
    ctx.fillStyle = isBroken ? COLORS.broken : baseColor;
    ctx.globalAlpha = dimmed ? 0.12 : 0.3;
    ctx.beginPath();
    ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = dimmed ? 0.3 : 1;

    ctx.strokeStyle = isBroken ? COLORS.broken : baseColor;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
    ctx.stroke();

    // Solid team center
    ctx.fillStyle = isBroken ? COLORS.broken : baseColor;
    ctx.beginPath();
    ctx.arc(c.x, c.y, Math.max(5, r * 0.52), 0, Math.PI * 2);
    ctx.fill();

    // Solid directional pointer
    const tipDist = r + 7;
    const baseDist = r - 1;
    const spread = 0.35;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(c.x + Math.cos(angle) * tipDist, c.y + Math.sin(angle) * tipDist);
    ctx.lineTo(c.x + Math.cos(angle - spread) * baseDist, c.y + Math.sin(angle - spread) * baseDist);
    ctx.lineTo(c.x + Math.cos(angle + spread) * baseDist, c.y + Math.sin(angle + spread) * baseDist);
    ctx.closePath();
    ctx.fill();

    if (isSelected) {
      ctx.strokeStyle = COLORS.selectedRing;
      ctx.lineWidth = 2.4;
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

    const sym =
      u.id === 'ally_ren'
        ? '1'
        : u.id === 'ally_kurumi'
          ? '2'
          : u.id === 'ally_manami'
            ? '3'
            : u.id === 'ally_simone'
              ? '4'
              : u.role === 'sentinel'
                ? 'S'
                : u.role === 'mortar'
                  ? 'M'
                  : 'H';
    ctx.fillStyle = '#081018';
    ctx.font = `800 11px ${FONT_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(sym, c.x, c.y + 0.5);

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
    // Group by unordered pair of unit IDs (§4.1)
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

    for (const group of pairGroups.values()) {
      // Sort ascending by priority so highest priority paints LAST (§4.1)
      group.edges.sort((a, b) => {
        const pr = edgePriorityRank(a.kind) - edgePriorityRank(b.kind);
        if (pr !== 0) return pr;
        const sa = (canonIndex.get(a.fromId) ?? 0) - (canonIndex.get(b.fromId) ?? 0);
        if (sa !== 0) return sa;
        const da = (canonIndex.get(a.toId) ?? 0) - (canonIndex.get(b.toId) ?? 0);
        if (da !== 0) return da;
        return (a.actionId ?? 0) - (b.actionId ?? 0);
      });

      const loU = byId.get(group.loId);
      const hiU = byId.get(group.hiId);
      if (!loU || !hiU || !loU.alive || !hiU.alive) continue;

      const loPt = this.worldToScreen(loU.body.x, loU.body.z);
      const hiPt = this.worldToScreen(hiU.body.x, hiU.body.z);
      const gdx = hiPt.x - loPt.x;
      const gdy = hiPt.y - loPt.y;
      const gdist = Math.hypot(gdx, gdy);
      // ONE screen normal from lower canonical index to higher
      const nx = gdist >= 1 ? -gdy / gdist : 0;
      const ny = gdist >= 1 ? gdx / gdist : 1;

      const total = group.edges.length;
      group.edges.forEach((edge, idx) => {
        const fromU = byId.get(edge.fromId);
        const toU = byId.get(edge.toId);
        if (!fromU || !toU || !fromU.alive || !toU.alive) return;

        const involved =
          edge.fromId === state.selectedActorId ||
          edge.toId === state.selectedActorId ||
          edge.fromId === state.inspectedUnitId ||
          edge.toId === state.inspectedUnitId ||
          edge.kind === 'forcedAggro' ||
          edge.kind === 'skill';

        // Mode filtering (§4.1)
        if (mode === 'live' && !involved) return;
        if (mode === 'aiming' && aimRelevant) {
          const bothRelevant = aimRelevant.has(edge.fromId) && aimRelevant.has(edge.toId);
          if (!bothRelevant && edge.kind !== 'skill' && edge.kind !== 'forcedAggro') return;
        }

        const alpha = mode === 'paused' ? (involved ? 0.96 : 0.45) : 0.95;

        const p1 = this.worldToScreen(fromU.body.x, fromU.body.z);
        const p2 = this.worldToScreen(toU.body.x, toU.body.z);
        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        const dist = Math.hypot(dx, dy);

        // Coincident center offset loop (§4.1)
        if (dist < 4) {
          ctx.save();
          ctx.globalAlpha = alpha;
          const rLoop = 10 + idx * 4;
          const cx = p1.x + 14;
          const cy = p1.y - 14;
          ctx.strokeStyle =
            edge.kind === 'heal'
              ? COLORS.heal
              : edge.kind === 'taunt'
                ? COLORS.taunt
                : COLORS.ally;
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.arc(cx, cy, rLoop, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
          return;
        }

        const offset = 5 * (idx - (total - 1) / 2);
        const rFrom = Math.max(8, fromU.body.radius * this.camera.pxPerMm) + 2;
        const rTo = Math.max(8, toU.body.radius * this.camera.pxPerMm) + 5;
        const ux = dx / dist;
        const uy = dy / dist;

        const sx = p1.x + ux * rFrom + nx * offset;
        const sy = p1.y + uy * rFrom + ny * offset;
        const ex = p2.x - ux * rTo + nx * offset;
        const ey = p2.y - uy * rTo + ny * offset;

        ctx.save();
        ctx.globalAlpha = alpha;

        let color = COLORS.ally;
        let width = 1.5;
        let dash: number[] = [];

        if (edge.kind === 'auto') {
          color = fromU.team === 'ally' ? COLORS.ally : COLORS.enemy;
          width = 1.5;
        } else if (edge.kind === 'heal') {
          color = COLORS.heal;
          width = 2;
        } else if (edge.kind === 'focus') {
          color = COLORS.ally;
          width = 2;
          dash = [7, 5];
        } else if (edge.kind === 'aggro') {
          color = COLORS.enemy;
          width = 1.8;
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
          color = fromU.team === 'ally' ? COLORS.allyArea : COLORS.danger;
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
      });
    }
  }

  private drawVisualEvents(
    ctx: CanvasRenderingContext2D,
    obs: Observation,
    visuals: ReadonlyArray<VisualEvent>
  ): void {
    for (const v of visuals) {
      const age = obs.tick - v.tick;
      const frac = 1 - age / Math.max(1, v.durationTicks);
      ctx.save();
      ctx.globalAlpha = Math.max(0.22, frac);

      if (v.kind === 'melee_slash' && v.from && v.to) {
        const a = this.worldToScreen(v.from.x, v.from.z);
        const b = this.worldToScreen(v.to.x, v.to.z);
        const ang = Math.atan2(b.y - a.y, b.x - a.x);
        const dist = Math.max(14, Math.hypot(b.x - a.x, b.y - a.y) * 0.72);
        const isEnemy = v.actorId?.startsWith('enemy_');
        ctx.strokeStyle = isEnemy ? '#ff8b85' : '#9ce7ff';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(a.x, a.y, dist, ang - 0.7, ang + 0.7);
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(b.x, b.y, 5 * frac, 0, Math.PI * 2);
        ctx.fill();
      } else if (v.kind === 'ranged_tracer' && v.from && v.to) {
        const a = this.worldToScreen(v.from.x, v.from.z);
        const b = this.worldToScreen(v.to.x, v.to.z);
        const isEnemy = v.actorId?.startsWith('enemy_');
        ctx.strokeStyle = isEnemy ? '#ff8c66' : '#7ae7ff';
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(b.x, b.y, 4.5 * frac, 0, Math.PI * 2);
        ctx.fill();
      } else if (v.kind === 'heal_beam' && v.from && v.to) {
        const a = this.worldToScreen(v.from.x, v.from.z);
        const b = this.worldToScreen(v.to.x, v.to.z);
        ctx.strokeStyle = COLORS.heal;
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      } else if (v.kind === 'dash_trail' && v.from && v.to) {
        const a = this.worldToScreen(v.from.x, v.from.z);
        const b = this.worldToScreen(v.to.x, v.to.z);
        ctx.strokeStyle = v.actorId?.startsWith('enemy_') ? COLORS.danger : COLORS.allyArea;
        ctx.lineWidth = 7;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      } else if (v.kind === 'area_impact' && v.footprint?.kind === 'circle') {
        const c = this.worldToScreen(v.footprint.center.x, v.footprint.center.z);
        const r = (v.footprint.radius + v.footprint.originRadius) * this.camera.pxPerMm;
        const isEnemy = v.actorId?.startsWith('enemy_');
        ctx.fillStyle = isEnemy ? 'rgba(255, 75, 85, 0.30)' : 'rgba(85, 223, 255, 0.28)';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else if (v.kind === 'cone_impact' && v.footprint?.kind === 'cone') {
        const o = this.worldToScreen(v.footprint.origin.x, v.footprint.origin.z);
        const r = (v.footprint.range + v.footprint.originRadius) * this.camera.pxPerMm;
        const ang = Math.atan2(v.footprint.heading.z, v.footprint.heading.x);
        ctx.fillStyle = 'rgba(255, 90, 90, 0.35)';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(o.x, o.y);
        ctx.arc(o.x, o.y, r, ang - Math.PI / 4, ang + Math.PI / 4);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else if (v.kind === 'taunt_ring' && v.from) {
        const c = this.worldToScreen(v.from.x, v.from.z);
        const expand = 16 + (1 - frac) * 90;
        ctx.strokeStyle = COLORS.taunt;
        ctx.lineWidth = 2.8;
        ctx.beginPath();
        ctx.arc(c.x, c.y, expand, 0, Math.PI * 2);
        ctx.stroke();
      } else if (
        (v.kind === 'break_flash' || v.kind === 'interrupt_flash' || v.kind === 'death_burst') &&
        v.to
      ) {
        const c = this.worldToScreen(v.to.x, v.to.z);
        ctx.strokeStyle =
          v.kind === 'break_flash'
            ? COLORS.broken
            : v.kind === 'interrupt_flash'
              ? COLORS.allyArea
              : COLORS.danger;
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.arc(c.x, c.y, 18 + (1 - frac) * 22, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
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

    ctx.save();
    if (dimmed) ctx.globalAlpha = 0.3;

    if (rect.displaced) {
      ctx.strokeStyle = 'rgba(200, 225, 250, 0.5)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(job.anchorX, job.anchorY - Math.min(job.anchorRadius, 14));
      ctx.lineTo(rect.x + rect.w / 2, rect.y + rect.h / 2);
      ctx.stroke();
    }

    ctx.fillStyle = 'rgba(11, 18, 28, 0.90)';
    ctx.strokeStyle = isSelected
      ? COLORS.selectedRing
      : u.forcedTargetId
        ? COLORS.taunt
        : isAlly
          ? 'rgba(88, 185, 255, 0.55)'
          : 'rgba(255, 102, 95, 0.55)';
    ctx.lineWidth = isSelected ? 1.6 : 1;
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);

    const x = rect.x + 5;
    const innerW = rect.w - 10;
    let y = rect.y + 10;

    // Name + HP
    ctx.font = `700 9.5px ${FONT_MONO}`;
    ctx.textAlign = 'left';
    ctx.fillStyle = isAlly ? COLORS.ally : COLORS.enemy;
    ctx.fillText(lines.name, x, y);
    ctx.textAlign = 'right';
    ctx.fillStyle = COLORS.textPrimary;
    ctx.fillText(lines.hpText, rect.x + rect.w - 5, y);

    // Bars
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
          ctx.fillStyle = lines.statusTags[0].color;
          ctx.fillText(tagText, x, y, innerW);
        } else {
          ctx.textAlign = 'right';
          ctx.fillStyle = lines.statusTags[0].color;
          ctx.fillText(tagText, rect.x + rect.w - 5, y);
        }
      }
    }

    if (lines.actionLine) {
      y += 10;
      ctx.textAlign = 'left';
      ctx.font = `700 8.5px ${FONT_MONO}`;
      ctx.fillStyle = lines.actionColor;
      ctx.fillText(lines.actionLine, x, y, innerW);
      if (lines.actionSub) {
        y += 10;
        ctx.fillStyle = COLORS.textPrimary;
        ctx.fillText(lines.actionSub, x, y, innerW);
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
