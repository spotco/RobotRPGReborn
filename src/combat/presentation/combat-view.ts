import { formatTicksSec } from '../core/math';
import {
  ActionState,
  Observation,
  PreviewResult,
  TargetingEdge,
  UnitObservation,
  Vec2,
  VisualEvent,
} from '../core/types';

export interface CameraState {
  centerX: number; // world mm
  centerZ: number; // world mm
  pxPerMm: number; // screen pixels per mm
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
}

export interface ViewRenderState {
  obs: Observation;
  selectedActorId: string;
  inspectedUnitId: string | null;
  hoverUnitId: string | null;
  hoverWorld: Vec2 | null;
  targetingMode: TargetingModeUI | null;
  paused: boolean;
}

const COLORS = {
  bg: '#0d141d',
  arenaFloor: '#141f2c',
  gridLine: 'rgba(130, 165, 205, 0.09)',
  gridMajor: 'rgba(130, 165, 205, 0.17)',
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

  resize(): void {
    const parent = this.canvas.parentElement;
    const rect = parent ? parent.getBoundingClientRect() : { width: window.innerWidth, height: window.innerHeight };
    this.width = Math.max(320, Math.floor(rect.width));
    this.height = Math.max(240, Math.floor(rect.height));
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
  }

  fitArena(arenaWidth: number, arenaDepth: number): void {
    // Reserve space for top bar (56px), bottom squad deck (172px), and right action monitor (288px)
    const padLeft = 24;
    const padRight = 304;
    const padTop = 68;
    const padBottom = 186;
    const availW = Math.max(240, this.width - padLeft - padRight);
    const availH = Math.max(180, this.height - padTop - padBottom);

    // 5% padding around arena (§27.1)
    const scaleX = (availW * 0.90) / arenaWidth;
    const scaleZ = (availH * 0.90) / arenaDepth;
    this.camera.pxPerMm = Math.min(scaleX, scaleZ);

    // Offset center so arena sits centered inside the unobstructed viewport region
    const viewCenterX = padLeft + availW / 2;
    const viewCenterY = padTop + availH / 2;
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

  render(state: ViewRenderState): void {
    const { obs } = state;
    if (!this.hasFittedOnce) {
      this.fitArena(obs.arena.width, obs.arena.depth);
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    // 1. Ground plane & background
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, this.width, this.height);

    const tl = this.worldToScreen(0, 0);
    const br = this.worldToScreen(obs.arena.width, obs.arena.depth);
    const arenaW = br.x - tl.x;
    const arenaH = br.y - tl.y;

    ctx.fillStyle = COLORS.arenaFloor;
    ctx.fillRect(tl.x, tl.y, arenaW, arenaH);

    // Subtle 1m coordinate reference lines (display-only)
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
    ctx.font = '600 10px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    for (let x = 0; x <= obs.arena.width; x += 4000) {
      const p = this.worldToScreen(x, 0);
      ctx.fillText(`${x / 1000}m`, p.x, tl.y - 6);
    }
    ctx.textAlign = 'right';
    for (let z = 0; z <= obs.arena.depth; z += 4000) {
      const p = this.worldToScreen(0, z);
      ctx.fillText(`${z / 1000}m`, tl.x - 6, p.y + 3);
    }

    // 2. Arena boundaries
    ctx.strokeStyle = COLORS.arenaBorder;
    ctx.lineWidth = 2;
    ctx.strokeRect(tl.x, tl.y, arenaW, arenaH);

    // Subtle anchor indicators
    ctx.font = '500 9px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    for (const [name, pt] of Object.entries(obs.anchors)) {
      const sp = this.worldToScreen(pt.x, pt.z);
      ctx.fillStyle = 'rgba(140, 180, 220, 0.25)';
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(140, 180, 220, 0.35)';
      ctx.fillText(`@${name}`, sp.x, sp.y + 11);
    }

    // 3. Obstacles & Cover
    for (const o of obs.obstacles) {
      if (o.destroyed) continue;
      const p0 = this.worldToScreen(o.minX, o.minZ);
      const p1 = this.worldToScreen(o.maxX, o.maxZ);
      const w = p1.x - p0.x;
      const h = p1.y - p0.y;
      ctx.fillStyle = o.kind === 'high' ? COLORS.highObstacle : COLORS.lowObstacle;
      ctx.fillRect(p0.x, p0.y, w, h);
      ctx.strokeStyle = o.kind === 'high' ? '#9cb2c9' : '#d2dce6';
      ctx.lineWidth = o.kind === 'high' ? 2.5 : 1.5;
      if (o.kind === 'low') ctx.setLineDash([5, 3]);
      ctx.strokeRect(p0.x, p0.y, w, h);
      ctx.setLineDash([]);

      // Obstacle label + HP for destructible low cover
      ctx.fillStyle = '#e8f1fa';
      ctx.font = '700 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      const cx = p0.x + w / 2;
      const cy = p0.y + h / 2;
      ctx.fillText(o.kind === 'high' ? 'WALL' : 'COVER', cx, cy + (o.maxHp > 0 ? -2 : 3));
      if (o.maxHp > 0) {
        const bw = Math.max(30, Math.min(w - 8, 56));
        const bx = cx - bw / 2;
        const by = cy + 4;
        ctx.fillStyle = 'rgba(0,0,0,0.55)';
        ctx.fillRect(bx, by, bw, 5);
        ctx.fillStyle = '#f0c96e';
        ctx.fillRect(bx, by, bw * (o.hp / o.maxHp), 5);
        ctx.font = '600 9px "JetBrains Mono", monospace';
        ctx.fillStyle = '#eef5ff';
        ctx.fillText(`${o.hp}/${o.maxHp}`, cx, by + 14);
      }
    }

    // 4. Planned movement paths
    for (const u of obs.units) {
      if (!u.alive || u.currentPath.length < 2) continue;
      const isSelected = u.id === state.selectedActorId;
      ctx.save();
      ctx.strokeStyle = u.team === 'ally' ? (isSelected ? 'rgba(88, 185, 255, 0.9)' : 'rgba(88, 185, 255, 0.45)') : 'rgba(255, 102, 95, 0.35)';
      ctx.lineWidth = isSelected ? 2 : 1.25;
      ctx.setLineDash([6, 4]);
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
      ctx.fillStyle = ctx.strokeStyle;
      ctx.beginPath();
      ctx.arc(ep.x, ep.y, isSelected ? 4 : 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 5. Skill range & targeting mode preview
    if (state.targetingMode) {
      this.drawTargetingPreview(ctx, obs, state.targetingMode);
    }

    // 6. Enemy danger footprints
    for (const u of obs.units) {
      if (!u.alive || u.team !== 'enemy') continue;
      const fg = u.actions.foreground;
      if (!fg || (fg.phase !== 'cast' && fg.phase !== 'channel')) continue;
      this.drawCommittedFootprint(ctx, obs, u, fg, true);
    }

    // 7. Allied skill footprints
    for (const u of obs.units) {
      if (!u.alive || u.team !== 'ally') continue;
      const fg = u.actions.foreground;
      if (!fg || (fg.phase !== 'cast' && fg.phase !== 'channel')) continue;
      this.drawCommittedFootprint(ctx, obs, u, fg, false);
    }

    // 8. Taunt radius (always-visible dashed gold circle while active)
    for (const u of obs.units) {
      if (!u.alive || !u.actions.aura) continue;
      const fp = u.actions.aura.footprint;
      if (fp.kind !== 'aura') continue;
      const c = this.worldToScreen(fp.center.x, fp.center.z);
      const rPx = (fp.radius + fp.originRadius) * this.camera.pxPerMm;
      ctx.save();
      ctx.fillStyle = 'rgba(255, 202, 88, 0.08)';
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
      ctx.fillStyle = COLORS.taunt;
      ctx.font = '700 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(`AOE TAUNT CHANNEL ∞ (${fp.affectedIds.length} held)`, c.x, c.y - rPx - 6);
      ctx.restore();
    }

    // 9 & 10. Unit body circles and facing indicators
    for (const u of obs.units) {
      if (!u.alive) continue;
      this.drawUnitBody(ctx, u, state);
    }

    // 11. Targeting lines and arrowheads (with parallel screen-space offsets)
    this.drawTargetingEdges(ctx, obs, state);

    // 12. Visual events (slashes, tracers, heal beams, dash trails, impacts, flashes)
    this.drawVisualEvents(ctx, obs, obs.visualEvents);

    // 13 & 14. Unit nameplates, resource bars, and cast/channel/recovery labels (with overlap separation)
    this.drawUnitLabels(ctx, obs, state);

    // 15. Floating damage & healing numbers
    this.drawFloatingNumbers(ctx, obs, obs.visualEvents);

    ctx.restore();
  }

  private drawTargetingPreview(ctx: CanvasRenderingContext2D, obs: Observation, tm: TargetingModeUI): void {
    const actor = obs.units.find((u) => u.id === tm.actorId);
    if (!actor || !actor.alive) return;
    const ac = this.worldToScreen(actor.body.x, actor.body.z);
    const rangePx = (tm.range + (tm.targetMode === 'point' && tm.skillId === 'ren_dash_attack' ? 0 : actor.body.radius)) * this.camera.pxPerMm;

    ctx.save();
    ctx.strokeStyle = 'rgba(85, 223, 255, 0.7)';
    ctx.fillStyle = 'rgba(85, 223, 255, 0.05)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.arc(ac.x, ac.y, rangePx, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);

    if (tm.preview) {
      const ok = tm.preview.ok;
      const fp = tm.preview.footprint;
      const color = ok ? COLORS.allyArea : COLORS.danger;
      if (fp.kind === 'circle') {
        const c = this.worldToScreen(fp.center.x, fp.center.z);
        const r = (fp.radius + fp.originRadius) * this.camera.pxPerMm;
        ctx.fillStyle = ok ? 'rgba(85, 223, 255, 0.22)' : 'rgba(255, 75, 85, 0.22)';
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else if (fp.kind === 'capsule') {
        this.drawCapsule(ctx, fp.from, fp.to, fp.radius, ok ? 'rgba(85, 223, 255, 0.24)' : 'rgba(255, 75, 85, 0.24)', color);
      }

      const tipPt = tm.preview.targetPos ?? tm.hoverWorld;
      if (tipPt) {
        const sp = this.worldToScreen(tipPt.x, tipPt.z);
        const lines: string[] = [tm.displayName];
        if (!ok) {
          lines.push(`INVALID: ${tm.preview.code ?? 'BLOCKED'}`);
        } else {
          if (tm.preview.positionClass) lines.push(`POS: ${tm.preview.positionClass.toUpperCase()}`);
          const totDmg = Object.values(tm.preview.predictedDamage).reduce((a, b) => a + b, 0);
          const totHeal = Object.values(tm.preview.predictedHealing).reduce((a, b) => a + b, 0);
          if (totDmg > 0) lines.push(`EST DMG: ${totDmg}`);
          if (totHeal > 0) lines.push(`EST HEAL: +${totHeal}`);
          if (tm.preview.pulseTicks.length > 0) {
            const firstImpact = tm.preview.pulseTicks[0] - obs.tick;
            lines.push(`1ST HIT: ${formatTicksSec(firstImpact)}`);
          }
        }
        this.drawTooltipBox(ctx, sp.x + 14, sp.y - 16, lines, ok ? '#55DFFF' : '#FF4B55');
      }
    }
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

  private drawCommittedFootprint(
    ctx: CanvasRenderingContext2D,
    _obs: Observation,
    caster: UnitObservation,
    fg: ActionState,
    isEnemy: boolean
  ): void {
    const fp = fg.footprint;
    if (fp.kind === 'none' || fp.kind === 'unit' || fp.kind === 'aura') return;

    const stroke = isEnemy ? COLORS.danger : COLORS.allyArea;
    const fill = isEnemy ? 'rgba(255, 75, 85, 0.22)' : 'rgba(85, 223, 255, 0.18)';
    const casterPt = this.worldToScreen(caster.body.x, caster.body.z);

    // Remaining time to first unresolved impact
    const skillSlot = caster.skills.Q.skillId === fg.skillId ? caster.skills.Q : caster.skills.E;
    const remTicks = fg.remainingTicks ?? 0;
    let timeToImpact = remTicks;
    if (fg.phase === 'cast' && fg.nextPulseTick !== null) {
      timeToImpact = remTicks + fg.nextPulseTick;
    } else if (fg.phase === 'cast') {
      timeToImpact = remTicks + 1;
    } else if (fg.phase === 'channel' && fg.nextPulseTick !== null) {
      timeToImpact = Math.max(0, fg.nextPulseTick - fg.elapsedTicks);
    }

    ctx.save();
    let labelPos: { x: number; y: number } | null = null;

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

      // Caster-to-center line for ground telegraphs (§27.7)
      if (fp.originRadius === 0) {
        ctx.strokeStyle = isEnemy ? 'rgba(255, 75, 85, 0.7)' : 'rgba(85, 223, 255, 0.7)';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(casterPt.x, casterPt.y);
        ctx.lineTo(c.x, c.y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      labelPos = { x: c.x, y: c.y };
    } else if (fp.kind === 'cone') {
      const o = this.worldToScreen(fp.origin.x, fp.origin.z);
      const r = (fp.range + fp.originRadius) * this.camera.pxPerMm;
      const baseAngle = Math.atan2(fp.heading.z, fp.heading.x);
      const half = Math.PI / 4; // 90 deg cone
      ctx.fillStyle = fill;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(o.x, o.y);
      ctx.arc(o.x, o.y, r, baseAngle - half, baseAngle + half);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      labelPos = {
        x: o.x + Math.cos(baseAngle) * r * 0.62,
        y: o.y + Math.sin(baseAngle) * r * 0.62,
      };
    } else if (fp.kind === 'capsule') {
      this.drawCapsule(ctx, fp.from, fp.to, fp.radius, fill, stroke);
      const a = this.worldToScreen(fp.from.x, fp.from.z);
      const b = this.worldToScreen(fp.to.x, fp.to.z);
      labelPos = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    }

    if (labelPos) {
      const remLabel = `${fg.phase.toUpperCase()} ${formatTicksSec(timeToImpact)}`;
      const extra =
        skillSlot.channelTicks !== null && fg.nextPulseTick !== null && fg.pulsesCompleted > 0
          ? ` (${fg.pulsesCompleted} hit)`
          : '';
      ctx.font = '700 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(10, 16, 24, 0.85)';
      const w = Math.max(ctx.measureText(fg.displayName).width, ctx.measureText(remLabel + extra).width) + 12;
      ctx.fillRect(labelPos.x - w / 2, labelPos.y - 14, w, 26);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1;
      ctx.strokeRect(labelPos.x - w / 2, labelPos.y - 14, w, 26);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(fg.displayName, labelPos.x, labelPos.y - 3);
      ctx.fillStyle = stroke;
      ctx.fillText(remLabel + extra, labelPos.x, labelPos.y + 9);
    }

    ctx.restore();
  }

  private drawUnitBody(ctx: CanvasRenderingContext2D, u: UnitObservation, state: ViewRenderState): void {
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

    // Threatened danger halo
    if (isThreatened) {
      ctx.strokeStyle = COLORS.danger;
      ctx.lineWidth = 3;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(c.x, c.y, r + 7, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Vulnerability purple halo
    if (isVuln) {
      ctx.strokeStyle = COLORS.vulnerable;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(c.x, c.y, r + 4, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 120° forward facing arc (§27.4)
    const angle = Math.atan2(u.heading.z, u.heading.x);
    const halfFront = Math.PI / 3; // 60 deg each side = 120 deg front
    ctx.strokeStyle = isAlly ? 'rgba(88, 185, 255, 0.7)' : 'rgba(255, 102, 95, 0.75)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(c.x, c.y, r + 3, angle - halfFront, angle + halfFront);
    ctx.stroke();

    // True body circle
    ctx.fillStyle = isBroken ? COLORS.broken : baseColor;
    ctx.globalAlpha = 0.28;
    ctx.beginPath();
    ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;

    ctx.strokeStyle = isBroken ? COLORS.broken : baseColor;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
    ctx.stroke();

    // Solid team center
    ctx.fillStyle = isBroken ? COLORS.broken : baseColor;
    ctx.beginPath();
    ctx.arc(c.x, c.y, Math.max(5, r * 0.52), 0, Math.PI * 2);
    ctx.fill();

    // Directional triangle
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

    // Selected ally white outer ring (§27.3)
    if (isSelected) {
      ctx.strokeStyle = COLORS.selectedRing;
      ctx.lineWidth = 2.5;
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

    // Pilot number or enemy letter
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
    ctx.font = '800 12px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(sym, c.x, c.y + 0.5);

    ctx.restore();
  }

  private drawTargetingEdges(ctx: CanvasRenderingContext2D, obs: Observation, state: ViewRenderState): void {
    const byId = new Map<string, UnitObservation>();
    for (const u of obs.units) byId.set(u.id, u);

    // Group edges sharing unordered endpoints to apply screen-space parallel offsets (§27.6)
    const pairCounts = new Map<string, TargetingEdge[]>();
    for (const edge of obs.targeting) {
      const key = edge.fromId < edge.toId ? `${edge.fromId}|${edge.toId}` : `${edge.toId}|${edge.fromId}`;
      const list = pairCounts.get(key) ?? [];
      list.push(edge);
      pairCounts.set(key, list);
    }

    for (const list of pairCounts.values()) {
      const total = list.length;
      list.forEach((edge, idx) => {
        const fromU = byId.get(edge.fromId);
        const toU = byId.get(edge.toId);
        if (!fromU || !toU || !fromU.alive || !toU.alive) return;

        const p1 = this.worldToScreen(fromU.body.x, fromU.body.z);
        const p2 = this.worldToScreen(toU.body.x, toU.body.z);

        const involved =
          edge.fromId === state.selectedActorId ||
          edge.toId === state.selectedActorId ||
          edge.fromId === state.inspectedUnitId ||
          edge.toId === state.inspectedUnitId ||
          edge.kind === 'forcedAggro' ||
          edge.kind === 'skill';
        const alpha = involved ? 0.95 : 0.42;

        // Overlap loop if bodies occupy identical coordinates (§27.6)
        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        const dist = Math.hypot(dx, dy);
        if (dist < 4) {
          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.strokeStyle = edge.kind === 'heal' ? COLORS.heal : COLORS.ally;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(p1.x + 14, p1.y - 14, 10, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
          return;
        }

        const nx = -dy / dist;
        const ny = dx / dist;
        const offset = (idx - (total - 1) / 2) * 5;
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
          // Thick gold/red alternating arrow (§27.6)
          ctx.strokeStyle = COLORS.danger;
          ctx.lineWidth = 3.5;
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(ex, ey);
          ctx.stroke();
          color = COLORS.taunt;
          width = 3.5;
          dash = [8, 8];
        } else if (edge.kind === 'skill') {
          color = fromU.team === 'ally' ? COLORS.allyArea : COLORS.danger;
          width = 3.2;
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

        // Arrowhead pointing to victim
        const headLen = width >= 3 ? 10 : 7;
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
      ctx.globalAlpha = Math.max(0.25, frac);

      if (v.kind === 'melee_slash' && v.from && v.to) {
        const a = this.worldToScreen(v.from.x, v.from.z);
        const b = this.worldToScreen(v.to.x, v.to.z);
        const ang = Math.atan2(b.y - a.y, b.x - a.x);
        const dist = Math.max(16, Math.hypot(b.x - a.x, b.y - a.y) * 0.72);
        const isEnemy = v.actorId?.startsWith('enemy_');
        ctx.strokeStyle = isEnemy ? '#ff8b85' : '#9ce7ff';
        ctx.lineWidth = 4.5;
        ctx.beginPath();
        ctx.arc(a.x, a.y, dist, ang - 0.7, ang + 0.7);
        ctx.stroke();
        // Impact flash
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(b.x, b.y, 6 * frac, 0, Math.PI * 2);
        ctx.fill();
      } else if (v.kind === 'ranged_tracer' && v.from && v.to) {
        const a = this.worldToScreen(v.from.x, v.from.z);
        const b = this.worldToScreen(v.to.x, v.to.z);
        const isEnemy = v.actorId?.startsWith('enemy_');
        ctx.strokeStyle = isEnemy ? '#ff8c66' : '#7ae7ff';
        ctx.lineWidth = 2.8;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(b.x, b.y, 5 * frac, 0, Math.PI * 2);
        ctx.fill();
      } else if (v.kind === 'heal_beam' && v.from && v.to) {
        const a = this.worldToScreen(v.from.x, v.from.z);
        const b = this.worldToScreen(v.to.x, v.to.z);
        ctx.strokeStyle = COLORS.heal;
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(b.x, b.y, 14 * (1.2 - frac * 0.4), 0, Math.PI * 2);
        ctx.stroke();
      } else if (v.kind === 'dash_trail' && v.from && v.to) {
        const a = this.worldToScreen(v.from.x, v.from.z);
        const b = this.worldToScreen(v.to.x, v.to.z);
        ctx.strokeStyle = v.actorId?.startsWith('enemy_') ? COLORS.danger : COLORS.allyArea;
        ctx.lineWidth = 8;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      } else if (v.kind === 'area_impact' && v.footprint?.kind === 'circle') {
        const c = this.worldToScreen(v.footprint.center.x, v.footprint.center.z);
        const r = (v.footprint.radius + v.footprint.originRadius) * this.camera.pxPerMm;
        const isEnemy = v.actorId?.startsWith('enemy_');
        ctx.fillStyle = isEnemy ? 'rgba(255, 75, 85, 0.35)' : 'rgba(85, 223, 255, 0.32)';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else if (v.kind === 'cone_impact' && v.footprint?.kind === 'cone') {
        const o = this.worldToScreen(v.footprint.origin.x, v.footprint.origin.z);
        const r = (v.footprint.range + v.footprint.originRadius) * this.camera.pxPerMm;
        const ang = Math.atan2(v.footprint.heading.z, v.footprint.heading.x);
        ctx.fillStyle = 'rgba(255, 90, 90, 0.4)';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 3;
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
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(c.x, c.y, expand, 0, Math.PI * 2);
        ctx.stroke();
      } else if ((v.kind === 'break_flash' || v.kind === 'interrupt_flash' || v.kind === 'death_burst') && v.to) {
        const c = this.worldToScreen(v.to.x, v.to.z);
        ctx.strokeStyle =
          v.kind === 'break_flash'
            ? COLORS.broken
            : v.kind === 'interrupt_flash'
              ? COLORS.allyArea
              : COLORS.danger;
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.arc(c.x, c.y, 18 + (1 - frac) * 24, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.restore();
    }
  }

  private drawUnitLabels(ctx: CanvasRenderingContext2D, obs: Observation, state: ViewRenderState): void {
    const byId = new Map<string, UnitObservation>();
    for (const u of obs.units) byId.set(u.id, u);

    const living = obs.units.filter((u) => u.alive);
    interface LabelBox {
      u: UnitObservation;
      anchorX: number;
      anchorY: number;
      boxX: number;
      boxY: number;
      w: number;
      h: number;
      needsLeader: boolean;
    }

    const boxes: LabelBox[] = living.map((u) => {
      const c = this.worldToScreen(u.body.x, u.body.z);
      const r = Math.max(8, u.body.radius * this.camera.pxPerMm);
      const hasAction = u.actions.foreground !== null || u.actions.aura !== null;
      const w = 118;
      const h = hasAction ? 56 : 40;
      return {
        u,
        anchorX: c.x,
        anchorY: c.y - r,
        boxX: c.x - w / 2,
        boxY: c.y - r - h - 10,
        w,
        h,
        needsLeader: false,
      };
    });

    // Deterministic screen-space overlap separation against both other label boxes AND unit body circles
    const unitDisks = living.map((u) => {
      const c = this.worldToScreen(u.body.x, u.body.z);
      return { x: c.x, y: c.y, r: Math.max(10, u.body.radius * this.camera.pxPerMm) + 6 };
    });

    for (let iter = 0; iter < 10; iter++) {
      // Push labels off unit circles first
      for (const box of boxes) {
        for (const d of unitDisks) {
          const cx = Math.max(box.boxX, Math.min(d.x, box.boxX + box.w));
          const cy = Math.max(box.boxY, Math.min(d.y, box.boxY + box.h));
          const dist = Math.hypot(d.x - cx, d.y - cy);
          if (dist < d.r) {
            const dy = box.boxY + box.h / 2 <= d.y ? -(d.r - dist + 4) : d.r - dist + 4;
            box.boxY += Math.round(dy);
            box.needsLeader = true;
          }
        }
      }
      // Push overlapping label boxes apart (preferring horizontal offset for ally vs enemy, vertical otherwise)
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i];
          const b = boxes[j];
          const overlapX = Math.min(a.boxX + a.w, b.boxX + b.w) - Math.max(a.boxX, b.boxX);
          const overlapY = Math.min(a.boxY + a.h, b.boxY + b.h) - Math.max(a.boxY, b.boxY);
          if (overlapX > -4 && overlapY > -4) {
            if (a.u.team !== b.u.team) {
              const pushX = Math.ceil((overlapX + 8) / 2);
              if (a.u.team === 'ally') {
                a.boxX -= pushX;
                b.boxX += pushX;
              } else {
                a.boxX += pushX;
                b.boxX -= pushX;
              }
            } else {
              const pushY = Math.ceil((overlapY + 6) / 2);
              if (a.boxY <= b.boxY) {
                a.boxY -= pushY;
                b.boxY += pushY;
              } else {
                a.boxY += pushY;
                b.boxY -= pushY;
              }
            }
            a.needsLeader = true;
            b.needsLeader = true;
          }
        }
      }
    }

    for (const box of boxes) {
      const { u } = box;
      const isSelected = u.id === state.selectedActorId;
      const isAlly = u.team === 'ally';

      ctx.save();
      if (box.needsLeader) {
        ctx.strokeStyle = 'rgba(200, 225, 250, 0.55)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(box.anchorX, box.anchorY);
        ctx.lineTo(box.boxX + box.w / 2, box.boxY + box.h);
        ctx.stroke();
      }

      // Label card background
      ctx.fillStyle = 'rgba(11, 18, 28, 0.88)';
      ctx.strokeStyle = isSelected
        ? COLORS.selectedRing
        : u.forcedTargetId
          ? COLORS.taunt
          : isAlly
            ? 'rgba(88, 185, 255, 0.5)'
            : 'rgba(255, 102, 95, 0.5)';
      ctx.lineWidth = isSelected ? 1.6 : 1;
      ctx.fillRect(box.boxX, box.boxY, box.w, box.h);
      ctx.strokeRect(box.boxX, box.boxY, box.w, box.h);

      let y = box.boxY + 11;
      const x = box.boxX + 5;
      const innerW = box.w - 10;

      // Name + HP number
      ctx.font = '700 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillStyle = isAlly ? COLORS.ally : COLORS.enemy;
      ctx.fillText(u.displayName.toUpperCase(), x, y);

      ctx.textAlign = 'right';
      ctx.fillStyle = COLORS.textPrimary;
      ctx.fillText(`${u.resources.hp}/${u.resources.maxHp}`, box.boxX + box.w - 5, y);

      // HP / EN / BR bars
      y += 4;
      this.drawMiniBar(ctx, x, y, innerW, 4, u.resources.hp / u.resources.maxHp, COLORS.hp);
      y += 6;
      this.drawMiniBar(ctx, x, y, innerW, 3, u.resources.energy / u.resources.maxEnergy, COLORS.energy);
      y += 5;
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

      // Target + status tags
      y += 10;
      ctx.font = '600 9px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      const tgtId = u.forcedTargetId ?? u.targetId;
      const tgtName = tgtId ? byId.get(tgtId)?.displayName ?? tgtId : '-';
      const tgtPrefix = u.forcedTargetId ? 'TAUNT→ ' : '→ ';
      ctx.fillStyle = u.forcedTargetId ? COLORS.taunt : COLORS.textMuted;
      ctx.fillText(`${tgtPrefix}${tgtName}`, x, y);

      const tags: string[] = [];
      if (isBroken) tags.push('BRK');
      if (u.statuses.some((s) => s.id === 'vulnerable')) tags.push('+50%');
      if (tags.length > 0) {
        ctx.textAlign = 'right';
        ctx.fillStyle = isBroken ? COLORS.broken : COLORS.vulnerable;
        ctx.fillText(tags.join(' '), box.boxX + box.w - 5, y);
      }

      // Active skill / channel bar (§27.5)
      const fg = u.actions.foreground;
      const aura = u.actions.aura;
      if (fg) {
        y += 10;
        ctx.textAlign = 'left';
        const isRec = fg.phase === 'recover';
        ctx.fillStyle = isRec ? COLORS.textMuted : isAlly ? COLORS.allyArea : COLORS.danger;
        ctx.font = '700 9px "JetBrains Mono", monospace';
        const shortSkill = fg.displayName.length > 15 ? fg.displayName.slice(0, 14) + '…' : fg.displayName;
        ctx.fillText(shortSkill, x, y);

        ctx.textAlign = 'right';
        ctx.fillText(
          fg.remainingTicks !== null ? formatTicksSec(fg.remainingTicks) : '∞',
          box.boxX + box.w - 5,
          y
        );

        y += 3;
        const frac = fg.totalTicks ? fg.elapsedTicks / fg.totalTicks : 1;
        this.drawMiniBar(
          ctx,
          x,
          y,
          innerW,
          3,
          frac,
          isRec ? '#6d7f93' : isAlly ? COLORS.allyArea : COLORS.danger
        );
      } else if (aura) {
        y += 10;
        ctx.textAlign = 'left';
        ctx.fillStyle = COLORS.taunt;
        ctx.font = '700 9px "JetBrains Mono", monospace';
        ctx.fillText('Taunt Channel ∞', x, y);
      }

      ctx.restore();
    }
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

  private drawFloatingNumbers(
    ctx: CanvasRenderingContext2D,
    obs: Observation,
    visuals: ReadonlyArray<VisualEvent>
  ): void {
    ctx.save();
    ctx.font = '800 13px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';

    let stackIdx = 0;
    for (const v of visuals) {
      if (v.kind !== 'damage_number' && v.kind !== 'heal_number' && v.kind !== 'break_flash' && v.kind !== 'interrupt_flash') {
        continue;
      }
      if (!v.to) continue;
      const age = obs.tick - v.tick;
      const sp = this.worldToScreen(v.to.x, v.to.z);
      const lift = age * 3.5 + (stackIdx % 3) * 12;
      stackIdx++;

      let text = '';
      let color = '#ffffff';
      if (v.kind === 'damage_number' && v.amount !== null) {
        text = `-${v.amount}`;
        color = v.actorId?.startsWith('enemy_') ? '#ff7d78' : '#ffe37b';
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

      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
      ctx.strokeText(text, sp.x, sp.y - 18 - lift);
      ctx.fillStyle = color;
      ctx.fillText(text, sp.x, sp.y - 18 - lift);
    }
    ctx.restore();
  }

  private drawTooltipBox(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    lines: string[],
    accent: string
  ): void {
    ctx.font = '700 11px "JetBrains Mono", monospace';
    let maxW = 0;
    for (const l of lines) maxW = Math.max(maxW, ctx.measureText(l).width);
    const w = maxW + 16;
    const h = lines.length * 15 + 10;
    const bx = Math.min(this.width - w - 12, Math.max(12, x));
    const by = Math.min(this.height - h - 12, Math.max(12, y));

    ctx.fillStyle = 'rgba(10, 17, 27, 0.94)';
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.5;
    ctx.fillRect(bx, by, w, h);
    ctx.strokeRect(bx, by, w, h);

    ctx.textAlign = 'left';
    lines.forEach((l, i) => {
      ctx.fillStyle = i === 0 ? '#ffffff' : accent;
      ctx.fillText(l, bx + 8, by + 15 + i * 15);
    });
  }
}
