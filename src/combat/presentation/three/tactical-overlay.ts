import {
  CombatCommand,
  CombatEvent,
  computeActionTimeline,
  Footprint,
  formatSimSeconds,
  formatTickBoundary,
  formatTickDuration,
  getGroundElevationAt,
  Heading,
  Observation,
  TargetingEdge,
  TuningConfig,
  UnitObservation,
  Vec2,
  VisualEvent,
} from '../../core';
import { buildAimTooltipContent } from '../aim-tooltip';
import { CombatDisplayFrame } from '../combat-frame';
import { drawRoleIcon } from '../combat-view';
import { DisclosureMode, ScreenPoint, TargetingModeUI, ViewRenderState } from '../combat-view-interface';
import { MedallionOverlay, MedallionProjection } from '../medallion-overlay';
import {
  CircleExclusion,
  computeSafeBounds,
  DangerContour,
  DomExclusion,
  edgePriorityRank,
  LayoutRect,
  LayoutSnapshot,
  OccupancySolver,
  OverflowEntry,
  PlacedLabel,
  RenderedGroundLockSnapshot,
  RenderedProjectileSnapshot,
  RenderedShockwaveSnapshot,
} from '../layout-solver';
import { RenderedObstacleInfo } from './battlefield-adapter';
import { TacticalCamera } from './tactical-camera';
import { UnitModelStatus } from './unit-visual-adapter';

const FONT_MONO = '"JetBrains Mono", Consolas, monospace';

const OVERLAY_COLORS = {
  plateBg: 'rgba(7, 16, 27, 0.94)',
  tooltipBg: 'rgba(6, 13, 23, 0.97)',
  textPrimary: '#F4F8FF',
  textSecondary: '#C5D7EA',
  ally: '#65C7FF',
  playerMove: '#3EF0C8',
  playerAttack: '#60A5FF',
  playerAttackSkill: '#4890FF',
  enemy: '#FF5852',
  enemyMove: '#FF5852',
  enemyAttack: '#FF5852',
  hp: '#55D68B',
  energy: '#53BFFF',
  breakBar: '#FFB84D',
  broken: '#FFE16B',
  heal: '#68EFAD',
  vuln: '#D886FF',
  danger: '#FF3B47',
  aegis: '#FFD56A',
  selected: '#FFFFFF',
};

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

function wrapTextMeasured(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  if (maxWidth <= 24) return [text];
  if (ctx.measureText(text).width <= maxWidth) return [text];
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [text];
  const lines: string[] = [];
  let cur = words[0];
  for (let i = 1; i < words.length; i++) {
    const next = `${cur} ${words[i]}`;
    if (ctx.measureText(next).width <= maxWidth) {
      cur = next;
    } else {
      lines.push(cur);
      cur = words[i];
    }
  }
  lines.push(cur);
  return lines;
}

function wrapTagsMeasured(
  ctx: CanvasRenderingContext2D,
  tags: ReadonlyArray<{ text: string; color: string }>,
  maxWidth: number
): Array<Array<{ text: string; color: string }>> {
  if (tags.length === 0) return [];
  const rows: Array<Array<{ text: string; color: string }>> = [];
  let row: Array<{ text: string; color: string }> = [];
  let rowW = 0;
  const spW = ctx.measureText(' ').width;
  for (const tag of tags) {
    const w = ctx.measureText(tag.text).width;
    if (row.length > 0 && rowW + spW + w > maxWidth) {
      rows.push(row);
      row = [tag];
      rowW = w;
    } else {
      if (row.length > 0) rowW += spW;
      row.push(tag);
      rowW += w;
    }
  }
  if (row.length > 0) rows.push(row);
  return rows;
}

function drawOutlinedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  fill: string,
  align: CanvasTextAlign = 'center'
): void {
  ctx.save();
  ctx.textAlign = align;
  ctx.lineJoin = 'round';
  ctx.lineWidth = 3.2;
  ctx.strokeStyle = 'rgba(4, 10, 18, 0.96)';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
  ctx.restore();
}

function drawMiniBar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  ratio: number,
  color: string
): void {
  const clamped = Math.max(0, Math.min(1, ratio));
  ctx.fillStyle = 'rgba(255, 255, 255, 0.18)';
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = color;
  ctx.fillRect(x, y, Math.round(w * clamped), h);
}

function classifyPositionRelativeToTarget(
  attacker: UnitObservation,
  target: UnitObservation
): 'FRONT' | 'FLANK' | 'BACK' {
  const dx = attacker.body.x - target.body.x;
  const dz = attacker.body.z - target.body.z;
  const dist = Math.hypot(dx, dz);
  if (dist < 1) return 'FRONT';
  const hLen = Math.hypot(target.heading.x, target.heading.z) || 1;
  const dot = (dx * target.heading.x + dz * target.heading.z) / (dist * hLen);
  if (dot >= 0.7071) return 'FRONT';
  if (dot <= -0.7071) return 'BACK';
  return 'FLANK';
}

function projectConePolyline(
  origin: Vec2,
  heading: Heading,
  radiusMm: number,
  degrees: number,
  camera: TacticalCamera
): DangerContour {
  const baseAngle = Math.atan2(heading.z, heading.x);
  const half = ((degrees * Math.PI) / 180) * 0.5;
  const segs = 20;
  const points: ScreenPoint[] = [camera.worldToScreen(origin.x, origin.z, 0)];
  for (let i = 0; i <= segs; i++) {
    const a = baseAngle - half + (i / segs) * (half * 2);
    points.push(camera.worldToScreen(origin.x + Math.cos(a) * radiusMm, origin.z + Math.sin(a) * radiusMm, 0));
  }
  return { kind: 'polyline', points, closed: true };
}

function projectFootprintPolylines(
  fp: Footprint,
  camera: TacticalCamera,
  tuning: Readonly<TuningConfig>,
  fallbackHeading?: Heading
): DangerContour[] {
  if (fp.kind === 'circle') {
    const r = fp.radius + fp.originRadius;
    const segs = 32;
    const points: ScreenPoint[] = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      points.push(camera.worldToScreen(fp.center.x + Math.cos(a) * r, fp.center.z + Math.sin(a) * r, 0));
    }
    return [{ kind: 'polyline', points, closed: true }];
  }
  if (fp.kind === 'cone') {
    return [projectConePolyline(fp.origin, fp.heading, fp.range + fp.originRadius, fp.degrees, camera)];
  }
  if (fp.kind === 'capsule') {
    const dx = fp.to.x - fp.from.x;
    const dz = fp.to.z - fp.from.z;
    const baseAngle = Math.atan2(dz, dx);
    const r = fp.radius;
    const segs = 10;
    const points: ScreenPoint[] = [];
    for (let i = 0; i <= segs; i++) {
      const a = baseAngle - Math.PI / 2 + (i / segs) * Math.PI;
      points.push(camera.worldToScreen(fp.to.x + Math.cos(a) * r, fp.to.z + Math.sin(a) * r, 0));
    }
    for (let i = 0; i <= segs; i++) {
      const a = baseAngle + Math.PI / 2 + (i / segs) * Math.PI;
      points.push(camera.worldToScreen(fp.from.x + Math.cos(a) * r, fp.from.z + Math.sin(a) * r, 0));
    }
    return [{ kind: 'polyline', points, closed: true }];
  }
  if (fp.kind === 'aura') {
    const heading = fp.heading ?? fallbackHeading ?? { x: 10000, z: 0 };
    const deg = fp.degrees ?? 120;
    const shieldR = fp.shieldRadius ?? tuning.skills.kurumi_aegis?.shieldRadius ?? 1150;
    const pulseR = fp.originRadius + (fp.pulseRange ?? tuning.skills.kurumi_aegis?.pulseRange ?? 2800);
    const tauntR = fp.originRadius + fp.radius;
    // Register shield wall arc, pulse cone, AND outer taunt cone in OccupancySolver!
    return [
      projectConePolyline(fp.center, heading, shieldR, deg, camera),
      projectConePolyline(fp.center, heading, pulseR, deg, camera),
      projectConePolyline(fp.center, heading, tauntR, deg, camera),
    ];
  }
  return [];
}

function getAimRelevantIds(obs: Observation, tm: TargetingModeUI | null): Set<string> {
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

function summarizeQueuedCommand(cmd: CombatCommand, byId: Map<string, UnitObservation>): {
  tag: string;
  dest: Vec2 | null;
} {
  if (cmd.kind === 'move') {
    return { tag: 'MV', dest: cmd.pos };
  }
  if (cmd.kind === 'hold') {
    return { tag: 'HLD', dest: null };
  }
  if (cmd.kind === 'stop') {
    return { tag: 'STP', dest: null };
  }
  if (cmd.kind === 'focus') {
    const t = byId.get(cmd.targetId);
    return { tag: `FOC→${t ? t.displayName.slice(0, 3).toUpperCase() : '?'}`, dest: t ? { x: t.body.x, z: t.body.z } : null };
  }
  if (cmd.kind === 'flank') {
    const t = byId.get(cmd.targetId);
    return { tag: `FLK→${t ? t.displayName.slice(0, 3).toUpperCase() : '?'}`, dest: t ? { x: t.body.x, z: t.body.z } : null };
  }
  if (cmd.kind === 'cast') {
    if (cmd.target.kind === 'point') {
      return { tag: `[${cmd.slot}]`, dest: cmd.target.pos };
    }
    if (cmd.target.kind === 'unit') {
      const t = byId.get(cmd.target.id);
      return { tag: `[${cmd.slot}]→${t ? t.displayName.slice(0, 3).toUpperCase() : '?'}`, dest: t ? { x: t.body.x, z: t.body.z } : null };
    }
    return { tag: `[${cmd.slot}]`, dest: null };
  }
  return { tag: 'ORD', dest: null };
}

interface PlateSpec {
  u: UnitObservation;
  auth: UnitObservation;
  compact: boolean;
  dimmed: boolean;
  priority: boolean;
  nameLine: string;
  hpText: string;
  metricsLine: string | null;
  statusTagRows: Array<Array<{ text: string; color: string }>>;
  targetText: string | null;
  intentText: string | null;
  actionLines: string[];
  actionPct: number | null;
  actionColor: string;
  auraLine: string | null;
  w: number;
  h: number;
}

export class TacticalOverlay {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly medallions: MedallionOverlay;
  private width = 1280;
  private height = 720;
  private dpr = 1;
  private lastLayoutSnapshot: LayoutSnapshot | null = null;
  private lastDomOverflowItems: OverflowEntry[] = [];

  constructor(canvas: HTMLCanvasElement, onPortraitLoaded?: () => void) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D Overlay Canvas context unavailable');
    this.ctx = ctx;
    this.medallions = new MedallionOverlay(onPortraitLoaded);
  }

  dispose(): void {
    this.medallions.dispose();
  }

  hitTestMedallion(x: number, y: number, targetingActive: boolean): string | null {
    return this.medallions.hitTestMedallion(x, y, targetingActive)?.unitId ?? null;
  }

  resize(width: number, height: number, dpr: number): void {
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    this.canvas.width = Math.floor(width * dpr);
    this.canvas.height = Math.floor(height * dpr);
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;
  }

  getLayoutSnapshot(): LayoutSnapshot | null {
    return this.lastLayoutSnapshot ? JSON.parse(JSON.stringify(this.lastLayoutSnapshot)) : null;
  }

  getDomOverflowItems(): OverflowEntry[] {
    return this.lastDomOverflowItems.map((i) => ({ ...i }));
  }

  private drawLeaderClipped(
    ctx: CanvasRenderingContext2D,
    bodyMasks: ReadonlyArray<CircleExclusion>,
    labelMasks: ReadonlyArray<LayoutRect>,
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    color: string,
    alpha = 0.62
  ): void {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, this.width, this.height);
    for (const m of bodyMasks) {
      ctx.moveTo(m.x + m.r, m.y);
      ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
    }
    for (const r of labelMasks) {
      ctx.rect(r.x - 1, r.y - 1, r.w + 2, r.h + 2);
    }
    ctx.clip('evenodd');
    // Dark outline halo + colored dashed leader for daytime Tokyo clarity
    ctx.strokeStyle = 'rgba(4, 10, 18, 0.85)';
    ctx.globalAlpha = alpha;
    ctx.lineWidth = 2.6;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(fromX, fromY);
    ctx.lineTo(toX, toY);
    ctx.stroke();

    ctx.strokeStyle = color;
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(fromX, fromY);
    ctx.lineTo(toX, toY);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  private buildPlateSpec(
    ctx: CanvasRenderingContext2D,
    u: UnitObservation,
    auth: UnitObservation,
    authById: Map<string, UnitObservation>,
    authObs: Observation,
    tuning: Readonly<TuningConfig>,
    frame: CombatDisplayFrame,
    state: ViewRenderState,
    compact: boolean,
    dimmed: boolean,
    priority: boolean,
    preservePausedMetrics = false
  ): PlateSpec {
    const nameLine =
      u.team === 'ally'
        ? `[${unitGlyph(u)}] ${u.displayName.toUpperCase()}`
        : u.displayName.toUpperCase();
    const hpText = `${auth.resources.hp}/${auth.resources.maxHp}`;

    // Numeric Break & Energy line in paused/aiming mode (preserved even in compact fallback!)
    const metricsLine =
      compact && !preservePausedMetrics
        ? null
        : auth.team === 'ally'
          ? `BR ${auth.resources.break}/${auth.resources.maxBreak}  EN ${auth.resources.energy}/${auth.resources.maxEnergy}`
          : `BR ${auth.resources.break}/${auth.resources.maxBreak}`;

    const statusTags: Array<{ text: string; color: string }> = [];
    if (u.team === 'ally' && auth.threatenedBy.length > 0) {
      statusTags.push({ text: '!DANGER', color: OVERLAY_COLORS.danger });
    }
    const brk = auth.statuses.find((s) => s.id === 'broken');
    if (brk) {
      const rem = Math.max(0, brk.untilTick - authObs.tick);
      statusTags.push({
        text: compact ? `BRK ${formatSimSeconds(rem)}` : `BRK ${formatTickDuration(rem)} (${formatTickBoundary(brk.untilTick)})`,
        color: OVERLAY_COLORS.broken,
      });
    }
    const vuln = auth.statuses.find((s) => s.id === 'vulnerable');
    if (vuln) {
      const rem = Math.max(0, vuln.untilTick - authObs.tick);
      statusTags.push({
        text: compact ? `VULN ${formatSimSeconds(rem)}` : `VULN ${formatTickDuration(rem)} (${formatTickBoundary(vuln.untilTick)})`,
        color: OVERLAY_COLORS.vuln,
      });
    }
    if (auth.aegisCharges > 0) {
      statusTags.push({ text: `⚡${auth.aegisCharges}`, color: OVERLAY_COLORS.aegis });
    }
    if (u.team === 'enemy' && auth.relentlessActive) {
      statusTags.push({ text: 'REL', color: OVERLAY_COLORS.danger });
    }
    if (u.team === 'ally' && authObs.teamAutoMode) {
      if (authObs.tick < auth.manualOverrideUntilTick) {
        statusTags.push({
          text: `MAN ${formatSimSeconds(auth.manualOverrideUntilTick - authObs.tick)}`,
          color: OVERLAY_COLORS.breakBar,
        });
      } else {
        statusTags.push({ text: 'AUTO', color: OVERLAY_COLORS.hp });
      }
    }
    if (compact && auth.queue.length > 0) {
      statusTags.push({ text: `Q×${auth.queue.length}`, color: OVERLAY_COLORS.aegis });
    }

    const tgtId = auth.forcedTargetId ?? auth.targetId;
    const tgtUnit = tgtId ? authById.get(tgtId) ?? null : null;
    const tgtName = tgtUnit ? tgtUnit.displayName : tgtId;
    const authPosClass = tgtId ? auth.positionClasses[tgtId] : undefined;
    const posClass =
      !compact && tgtUnit && tgtUnit.alive
        ? (authPosClass ? authPosClass.toUpperCase() : classifyPositionRelativeToTarget(auth, tgtUnit))
        : null;
    const targetText = compact
      ? null
      : auth.forcedTargetId
        ? `TAUNT→${tgtName}${posClass ? ` [${posClass}]` : ''}`
        : tgtName
          ? `→${tgtName}${posClass ? ` [${posClass}]` : ''}`
          : 'No target';

    // AI tactic & movement intent in paused/aiming mode
    let intentText: string | null = null;
    if (!compact) {
      const moveLabel = auth.movement.kind.toUpperCase();
      if (auth.team === 'ally') {
        const tac = (auth.tacticId ?? 'default').replace(/^tactic_/, '').toUpperCase();
        intentText = `${moveLabel} · TAC:${tac}`;
      } else {
        intentText = `${moveLabel}${auth.currentPath.length >= 2 ? ' · PATH' : ''}`;
      }
    }

    // Foreground action AND concurrent Aura (never hide active Aegis behind foreground action!)
    let actionLine: string | null = null;
    let actionPct: number | null = null;
    let actionColor = u.team === 'ally' ? OVERLAY_COLORS.ally : OVERLAY_COLORS.danger;
    const fg = auth.actions.foreground;
    const aura = auth.actions.aura;

    if (fg) {
      const tl = computeActionTimeline(fg, authObs.tick, tuning, authObs.deliveries);
      const rem = tl.phaseRemainingTicks !== null ? formatTickDuration(tl.phaseRemainingTicks) : '∞';
      const smooth = !state.paused ? frame.alpha : 0;
      actionPct = fg.totalTicks ? Math.max(0, Math.min(1, (fg.elapsedTicks + smooth) / fg.totalTicks)) : 1;
      if (tl.isRecovering) {
        if (!compact || priority) {
          actionColor = OVERLAY_COLORS.textSecondary;
          actionLine = compact ? `REC ${rem}` : `${fg.displayName} REC ${rem}`;
        } else {
          actionPct = null;
        }
      } else {
        const hitBit =
          tl.nextImpactTick !== null
            ? ` ${tl.isSweep ? 'SWEEP' : 'HIT'} ${formatSimSeconds(Math.max(0, tl.nextImpactTick - authObs.tick))}`
            : '';
        actionLine = compact
          ? `${fg.displayName}${hitBit}`
          : `${fg.displayName} · ${fg.phase.toUpperCase()} ${rem}${hitBit}`;
      }
    }

    let auraLine: string | null = null;
    if (aura) {
      const heldNames = authObs.units
        .filter((e) => e.alive && e.forcedTargetId === auth.id)
        .map((e) => e.displayName.slice(0, 4).toUpperCase());
      const heldBit = heldNames.length > 0 ? ` · HELD:${heldNames.join(',')}` : '';
      if (aura.totalTicks !== null) {
        const rem = Math.max(0, aura.totalTicks - aura.elapsedTicks);
        auraLine = `AEGIS ${formatSimSeconds(rem)}${compact ? '' : heldBit}`;
      } else {
        auraLine = `AEGIS ∞${compact ? '' : heldBit}`;
      }
      if (!fg) {
        actionColor = OVERLAY_COLORS.aegis;
        actionLine = auraLine;
        auraLine = null;
        if (aura.totalTicks !== null) {
          actionPct = Math.max(0, Math.min(1, aura.elapsedTicks / Math.max(1, aura.totalTicks)));
        }
      }
    }

    const iconPad = 16; // space for role vector glyph on left of header
    ctx.font = `700 10.5px ${FONT_MONO}`;
    const topRowW = iconPad + ctx.measureText(`${nameLine}  ${hpText}`).width;
    ctx.font = `600 10px ${FONT_MONO}`;
    const metricsW = metricsLine ? ctx.measureText(metricsLine).width : 0;
    const tgtW = targetText ? ctx.measureText(targetText).width : 0;
    const intentW = intentText ? ctx.measureText(intentText).width : 0;
    ctx.font = `700 10px ${FONT_MONO}`;
    const maxPlateW = compact ? 184 : 232;
    const rawActW = actionLine ? ctx.measureText(actionLine).width : 0;
    const rawAuraW = auraLine ? ctx.measureText(auraLine).width : 0;
    const rawTagW = statusTags.length > 0 ? ctx.measureText(statusTags.map((t) => t.text).join(' ')).width : 0;

    const w = Math.ceil(
      Math.min(
        maxPlateW,
        Math.max(
          compact ? 116 : 154,
          topRowW + 14,
          metricsW + 14,
          tgtW + 14,
          intentW + 14,
          rawActW + 14,
          rawAuraW + 14,
          Math.min(maxPlateW, rawTagW + 14)
        )
      )
    );
    const innerW = w - 12;
    ctx.font = `700 10px ${FONT_MONO}`;
    const statusTagRows = wrapTagsMeasured(ctx, statusTags, innerW);
    const actionLines = actionLine ? wrapTextMeasured(ctx, actionLine, innerW) : [];

    let h = compact ? 32 : 41;
    if (metricsLine) h += 12;
    if (!compact && u.team === 'ally') h += 5; // Energy bar in paused mode
    if (statusTagRows.length > 0) h += statusTagRows.length * 12;
    if (targetText) h += 12;
    if (intentText) h += 12;
    if (actionLines.length > 0) h += actionLines.length * 12 + 2;
    if (actionPct !== null) h += 5;
    if (auraLine) h += 12;

    return {
      u,
      auth,
      compact,
      dimmed,
      priority,
      nameLine,
      hpText,
      metricsLine,
      statusTagRows,
      targetText,
      intentText,
      actionLines,
      actionPct,
      actionColor,
      auraLine,
      w,
      h,
    };
  }

  render(
    state: ViewRenderState,
    frame: CombatDisplayFrame,
    camera: TacticalCamera,
    mode: DisclosureMode,
    modelStatus: UnitModelStatus[],
    renderedObstacles: RenderedObstacleInfo[],
    renderedShockwaves: RenderedShockwaveSnapshot[]
  ): void {
    const ctx = this.ctx;
    const obs = frame.displayed;
    const authObs = frame.authoritative;
    const { tuning, speed } = state;
    const domExclusions: ReadonlyArray<DomExclusion> = state.domExclusions ?? [];
    const safeBounds = computeSafeBounds(this.width, this.height, domExclusions);
    const camInsp = camera.getInspection();
    const isOrtho = camInsp.projection === 'orthographic';

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.scale(this.dpr, this.dpr);

    const byId = new Map<string, UnitObservation>();
    const authById = new Map<string, UnitObservation>();
    const canonIndex = new Map<string, number>();
    obs.units.forEach((u, idx) => {
      byId.set(u.id, u);
      canonIndex.set(u.id, idx);
    });
    authObs.units.forEach((u) => authById.set(u.id, u));
    const living = obs.units.filter((u) => u.alive);
    const aimRelevant = mode === 'aiming' ? getAimRelevantIds(obs, state.targetingMode) : null;

    // 1. Collect complete screen-space exclusions:
    //    - Full 3D unit silhouette circles (foot + center + head)
    //    - Intact obstacle screen bounding boxes
    //    - All tactical danger contours: foreground casts, Aegis shield/pulse/taunt cones,
    //      active ground zones, detached deliveries, and aim previews!
    const circleExclusions: CircleExclusion[] = [];
    const unitScreenMap = new Map<string, { foot: ScreenPoint; center: ScreenPoint; head: ScreenPoint; rPx: number }>();
    for (const u of living) {
      const elevMm = u.elevationMm ?? 0;
      const foot = camera.worldToScreen(u.body.x, u.body.z, elevMm);
      const center = camera.worldToScreen(u.body.x, u.body.z, elevMm + u.body.height * 0.5);
      const head = camera.worldToScreen(u.body.x, u.body.z, elevMm + u.body.height);
      const edge = camera.worldToScreen(u.body.x + u.body.radius, u.body.z, elevMm + u.body.height * 0.5);
      const rPx = Math.max(12, Math.hypot(edge.x - center.x, edge.y - center.y));
      unitScreenMap.set(u.id, { foot, center, head, rPx });
      circleExclusions.push({ x: center.x, y: center.y, r: rPx + 4 });
      if (Math.hypot(head.x - center.x, head.y - center.y) > 4) {
        circleExclusions.push({ x: head.x, y: head.y, r: Math.max(9, rPx * 0.8) });
      }
      if (Math.hypot(foot.x - center.x, foot.y - center.y) > 4) {
        circleExclusions.push({ x: foot.x, y: foot.y, r: Math.max(9, rPx * 0.85) });
      }
    }

    const obstacleExclusions: LayoutRect[] = [];
    const obstacleScreenBox = new Map<string, LayoutRect>();
    for (const o of authObs.obstacles) {
      if (o.destroyed) continue;
      const pts = [
        camera.worldToScreen(o.minX, o.minZ, 0),
        camera.worldToScreen(o.maxX, o.minZ, 0),
        camera.worldToScreen(o.maxX, o.maxZ, 0),
        camera.worldToScreen(o.minX, o.maxZ, 0),
        camera.worldToScreen(o.minX, o.minZ, o.height),
        camera.worldToScreen(o.maxX, o.minZ, o.height),
        camera.worldToScreen(o.maxX, o.maxZ, o.height),
        camera.worldToScreen(o.minX, o.maxZ, o.height),
      ];
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const p of pts) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      const rect: LayoutRect = {
        x: Math.floor(minX),
        y: Math.floor(minY),
        w: Math.ceil(maxX - minX),
        h: Math.ceil(maxY - minY),
      };
      obstacleExclusions.push(rect);
      obstacleScreenBox.set(o.id, rect);
    }

    const dangerContours: DangerContour[] = [];
    for (const u of living) {
      const fg = u.actions.foreground;
      if (fg && (fg.phase === 'cast' || fg.phase === 'channel') && fg.footprint.kind !== 'none') {
        dangerContours.push(...projectFootprintPolylines(fg.footprint, camera, tuning, u.heading));
      }
      const aura = u.actions.aura;
      if (aura && aura.footprint.kind === 'aura') {
        dangerContours.push(
          ...projectFootprintPolylines(aura.footprint, camera, tuning, aura.lockedHeading ?? u.heading)
        );
      }
    }
    for (const z of frame.zones) {
      dangerContours.push(...projectFootprintPolylines(z.footprint, camera, tuning));
    }
    for (const d of authObs.deliveries) {
      if (d.footprint.kind !== 'none' && (d.type === 'arc' || d.projectileId !== null)) {
        dangerContours.push(...projectFootprintPolylines(d.footprint, camera, tuning));
      }
    }
    if (mode === 'aiming' && state.targetingMode?.preview?.ok) {
      const prev = state.targetingMode.preview;
      if (prev.footprint.kind === 'aura') {
        dangerContours.push(...projectFootprintPolylines(prev.footprint, camera, tuning));
      } else if (prev.deliveries.length > 0 && prev.footprint.kind !== 'capsule') {
        for (const del of prev.deliveries) {
          dangerContours.push(...projectFootprintPolylines(del.footprint, camera, tuning));
        }
      } else {
        dangerContours.push(...projectFootprintPolylines(prev.footprint, camera, tuning));
      }
    }

    // 1.5. Render crisp dark-haloed movement paths (Player Move: mint-aqua, Enemy Move: crimson-red)
    this.drawMovementPaths(
      ctx,
      obs,
      living,
      camera,
      mode,
      state.selectedActorId,
      state.inspectedUnitId,
      aimRelevant
    );

    // 2. Render canonical targeting edges (parallel offsets, rim-port fan-out, coincident loops)
    this.drawTargetingEdges(
      ctx,
      authObs,
      byId,
      canonIndex,
      unitScreenMap,
      mode,
      state.selectedActorId,
      state.inspectedUnitId,
      aimRelevant
    );

    // 3. Render subtle coordinate ruler on paused 90° orthographic overview
    if (mode === 'paused' && isOrtho) {
      this.drawPausedCoordinates(ctx, authObs, camera);
    }

    // 4. Build OccupancySolver for zero-overlap screen-space labels
    const solver = new OccupancySolver(
      this.width,
      this.height,
      domExclusions,
      circleExclusions,
      obstacleExclusions,
      dangerContours
    );

    // --- Priority 1: Aim Tooltip (adaptive width/density cascade to prevent laptop overflow!) ---
    let aimTooltipPlaced: PlacedLabel | null = null;
    let aimTooltipLines: Array<{ text: string; tone: ReturnType<typeof buildAimTooltipContent>['lines'][number]['tone'] }> = [];
    let aimTooltipAccent = OVERLAY_COLORS.ally;
    let aimTooltipFontPx = 10.5;
    let aimTooltipLineH = 13.5;
    let aimInvalidTarget = false;
    let lastAimRawLines: string[] | undefined;

    if (mode === 'aiming' && state.targetingMode?.preview) {
      const tm = state.targetingMode;
      const data = buildAimTooltipContent({
        actorId: tm.actorId,
        slot: tm.slot,
        skillId: tm.skillId,
        displayName: tm.displayName,
        preview: tm.preview!,
        queuePreview: tm.queuePreview ?? null,
        obs: authObs,
        tuning,
        speed,
        shiftQueue: state.shiftHeld,
      });
      aimTooltipAccent = data.accent;
      lastAimRawLines = data.lines.map((l) => l.text);
      const tipWorld = tm.preview!.targetPos ?? tm.hoverWorld;
      const anchor = tipWorld
        ? camera.worldToScreen(tipWorld.x, tipWorld.z, 0)
        : state.cursorScreen;
      if (anchor) {
        const compactSourceLines = data.lines.filter(
          (l) => !l.text.startsWith('Current positions')
        );
        const attempts: Array<{
          maxInnerW: number;
          fontPx: number;
          lineH: number;
          source: typeof data.lines;
          recordOverflow: boolean;
        }> = [
          {
            maxInnerW: Math.min(400, Math.max(240, Math.floor(safeBounds.w * 0.48))),
            fontPx: 10.5,
            lineH: 13.5,
            source: data.lines,
            recordOverflow: false,
          },
          {
            maxInnerW: Math.min(580, Math.max(300, Math.floor(safeBounds.w * 0.72))),
            fontPx: 10,
            lineH: 12.2,
            source: data.lines,
            recordOverflow: false,
          },
          {
            maxInnerW: 248,
            fontPx: 9.5,
            lineH: 11.8,
            source: data.lines,
            recordOverflow: false,
          },
          {
            maxInnerW: Math.min(520, Math.max(280, Math.floor(safeBounds.w * 0.66))),
            fontPx: 9.5,
            lineH: 11.4,
            source: compactSourceLines.length > 0 ? compactSourceLines : data.lines,
            recordOverflow: true,
          },
        ];

        for (const att of attempts) {
          const supIdx = solver.suppressed.findIndex((s) => s.id === 'aim_tooltip');
          if (supIdx >= 0) solver.suppressed.splice(supIdx, 1);
          ctx.font = `700 ${att.fontPx}px ${FONT_MONO}`;
          const wrapped: typeof aimTooltipLines = [];
          let maxW = 0;
          for (const l of att.source) {
            for (const part of wrapTextMeasured(ctx, l.text, att.maxInnerW)) {
              wrapped.push({ text: part, tone: l.tone });
              maxW = Math.max(maxW, ctx.measureText(part).width);
            }
          }
          const tw = Math.ceil(maxW + 14);
          const th = Math.ceil(wrapped.length * att.lineH + 10);
          const placed = solver.place({
            kind: 'aim_tooltip',
            id: 'aim_tooltip',
            anchorX: anchor.x,
            anchorY: anchor.y,
            anchorRadius: 14,
            w: tw,
            h: th,
            strokeWidth: 2,
            allowGridFallback: true,
            recordOverflowOnFail: att.recordOverflow,
            summary: lastAimRawLines.join(' | '),
            color: aimTooltipAccent,
          });
          if (placed) {
            aimTooltipPlaced = placed;
            aimTooltipLines = wrapped;
            aimTooltipFontPx = att.fontPx;
            aimTooltipLineH = att.lineH;
            break;
          }
        }
      }
    } else if (
      mode === 'aiming' &&
      state.targetingMode &&
      !state.targetingMode.preview &&
      state.targetingMode.targetMode !== 'point' &&
      (state.targetingMode.hoverWorld || state.cursorScreen)
    ) {
      aimInvalidTarget = true;
      const tm = state.targetingMode;
      aimTooltipAccent = OVERLAY_COLORS.danger;
      const anchor = tm.hoverWorld
        ? camera.worldToScreen(tm.hoverWorld.x, tm.hoverWorld.z, 0)
        : state.cursorScreen!;
      const raw = [
        { text: `[${tm.slot}] ${tm.displayName}`, tone: 'title' as const },
        { text: 'INVALID TARGET', tone: 'error' as const },
        { text: `Click a living ${tm.targetMode}`, tone: 'muted' as const },
      ];
      lastAimRawLines = raw.map((r) => r.text);
      ctx.font = `700 11px ${FONT_MONO}`;
      let maxW = 0;
      for (const r of raw) {
        aimTooltipLines.push(r);
        maxW = Math.max(maxW, ctx.measureText(r.text).width);
      }
      aimTooltipPlaced = solver.place({
        kind: 'aim_tooltip',
        id: 'aim_tooltip',
        anchorX: anchor.x,
        anchorY: anchor.y,
        anchorRadius: 16,
        w: Math.ceil(maxW + 16),
        h: aimTooltipLines.length * 14.5 + 12,
        strokeWidth: 2,
        allowGridFallback: true,
        recordOverflowOnFail: true,
        summary: lastAimRawLines.join(' | '),
        color: aimTooltipAccent,
      });
    }

    // --- Priority 2: Enemy Telegraph Deadlines (active foreground casts AND detached in-flight deliveries!) ---
    const renderedGroundLocks: RenderedGroundLockSnapshot[] = [];
    const telegraphDraws: Array<{ placed: PlacedLabel; lines: string[]; stroke: string }> = [];
    const lockBadgeDraws: Array<{ placed: PlacedLabel; color: string; lockX: number; lockY: number; lockR: number }> = [];
    const coveredActionIds = new Set<number>();

    const checkGroundLockOccupancy = (lockX: number, lockY: number): { occupied: boolean; lockR: number } => {
      let maxOccR = 0;
      for (const lu of living) {
        const scr = unitScreenMap.get(lu.id);
        if (!scr) continue;
        if (Math.hypot(scr.foot.x - lockX, scr.foot.y - lockY) <= scr.rPx + 6) {
          maxOccR = Math.max(maxOccR, scr.rPx);
        }
      }
      return {
        occupied: maxOccR > 0,
        lockR: maxOccR > 0 ? Math.max(18, maxOccR + 9) : 0,
      };
    };

    const placeGroundLock = (
      id: string,
      lockWorld: Vec2,
      stroke: string,
      summary: string
    ): void => {
      const lockPt = camera.worldToScreen(lockWorld.x, lockWorld.z, 0);
      const { occupied, lockR } = checkGroundLockOccupancy(lockPt.x, lockPt.y);
      let hasBadge = false;
      if (occupied) {
        ctx.font = `800 9.5px ${FONT_MONO}`;
        const bw = Math.ceil(ctx.measureText('LOCK').width + 10);
        const placedLock = solver.place({
          kind: 'ground_lock_badge',
          id,
          anchorX: lockPt.x,
          anchorY: lockPt.y,
          anchorRadius: lockR + 4,
          w: bw,
          h: 15,
          strokeWidth: 2,
          allowGridFallback: true,
          recordOverflowOnFail: true,
          summary: `LOCK ${summary}`,
          color: stroke,
        });
        if (placedLock) {
          hasBadge = true;
          lockBadgeDraws.push({ placed: placedLock, color: stroke, lockX: lockPt.x, lockY: lockPt.y, lockR });
        }
      }
      renderedGroundLocks.push({
        id,
        x: lockPt.x,
        y: lockPt.y,
        occupied,
        hasBadge,
      });
    };

    for (const u of living) {
      if (u.team !== 'enemy') continue;
      const auth = authById.get(u.id) ?? u;
      const fg = auth.actions.foreground;
      if (!fg || (fg.phase !== 'cast' && fg.phase !== 'channel')) continue;
      const tl = computeActionTimeline(fg, authObs.tick, tuning, authObs.deliveries);
      if (tl.remainingImpactCount <= 0 || tl.nextImpactTick === null) continue;
      coveredActionIds.add(fg.instanceId);
      // Active enemy cast/channel bars now render at 100% alpha directly under the enemy medallion!
      // Keep ground lock markers for circular AoE casts so occupied targets still see LOCK.
      if (fg.footprint.kind === 'circle') {
        const mark = state.originalMarks.get(fg.instanceId);
        placeGroundLock(
          `lock_${fg.instanceId}`,
          mark?.targetPos ?? fg.footprint.center,
          OVERLAY_COLORS.danger,
          fg.displayName
        );
      }
    }

    // Detached in-flight deliveries (e.g. Mortar shells still airborne after caster entered recovery or died!)
    const seenDetached = new Set<string>();
    for (const d of authObs.deliveries) {
      if (d.projectileId === null) continue;
      if (d.actionId !== null && coveredActionIds.has(d.actionId)) continue;
      if (d.source !== 'skill' && d.type !== 'arc') continue;
      const key = d.actionId !== null ? `act_${d.actionId}` : `proj_${d.projectileId}`;
      if (seenDetached.has(key)) continue;
      seenDetached.add(key);

      const isEnemy = d.team === 'enemy' || d.actorId.startsWith('enemy_');
      const stroke = isEnemy ? OVERLAY_COLORS.danger : OVERLAY_COLORS.ally;
      const eta = Math.max(0, d.impactTick - authObs.tick);
      const centerWorld =
        d.footprint.kind === 'circle'
          ? d.footprint.center
          : { x: d.impactPos.x, z: d.impactPos.z };
      const anchorPt = camera.worldToScreen(centerWorld.x, centerWorld.z, 0);
      const skillName =
        (d.skillId ? tuning.skills[d.skillId]?.displayName : null) ??
        (isEnemy ? 'INCOMING SHELL' : 'BARRAGE');

      if (isEnemy || mode === 'paused') {
        const lines =
          mode === 'live'
            ? [`! ${skillName}`, `IMPACT ${formatSimSeconds(eta)}`]
            : [`! ${skillName}`, `IMPACT ${formatTickDuration(eta)} (${formatTickBoundary(d.impactTick)})`];
        ctx.font = `700 10.5px ${FONT_MONO}`;
        const maxW = Math.max(...lines.map((l) => ctx.measureText(l).width));
        const placed = solver.place({
          kind: 'enemy_telegraph',
          id: `tg_det_${key}`,
          anchorX: anchorPt.x,
          anchorY: anchorPt.y,
          anchorRadius: 18,
          w: Math.ceil(maxW + 14),
          h: lines.length * 14 + 10,
          strokeWidth: 1.5,
          allowGridFallback: true,
          recordOverflowOnFail: true,
          summary: lines.join(' · '),
          color: stroke,
        });
        if (placed) {
          telegraphDraws.push({ placed, lines, stroke });
        }
      }

      if (d.type === 'arc' && d.footprint.kind === 'circle') {
        const mark = d.actionId !== null ? state.originalMarks.get(d.actionId) : undefined;
        const liveProj = authObs.projectiles.find((p) => p.id === d.projectileId);
        const lockWorld = mark?.targetPos ?? liveProj?.aim ?? d.footprint.center;
        placeGroundLock(`lock_det_${key}`, lockWorld, stroke, skillName);
      }
    }

    // --- Priority 3 & 4: Unit Medallions rendered via Shared Retained Canvas2D MedallionOverlay ---
    // (Retires OccupancySolver plate jumping; 0px anchor drift, unified 1.25x hover attenuation, 100% alpha casts!)
    const plateDraws: Array<{ placed: PlacedLabel; spec: PlateSpec }> = [];
    void this.buildPlateSpec;

    // --- Priority 5: Obstacle Cover Tags (90° overhead OR damaged destructible cover) ---
    const obsTagDraws: Array<{ placed: PlacedLabel; text: string; color: string }> = [];
    for (const o of authObs.obstacles) {
      if (o.destroyed) continue;
      const isDamaged = o.maxHp > 0 && o.hp < o.maxHp;
      if (!isOrtho && !isDamaged) continue;
      const box = obstacleScreenBox.get(o.id);
      if (!box) continue;
      const text =
        o.kind === 'high'
          ? `${o.id.toUpperCase()} · HIGH WALL`
          : `${o.id.toUpperCase()} · COVER ${o.hp}/${o.maxHp}`;
      ctx.font = `700 10px ${FONT_MONO}`;
      const tw = Math.ceil(ctx.measureText(text).width + 10);
      const tagCol = o.kind === 'high' ? '#BFD3E8' : isDamaged ? OVERLAY_COLORS.breakBar : OVERLAY_COLORS.aegis;
      const mandatoryTerrain = mode === 'paused' || mode === 'aiming';
      const placed = solver.place({
        kind: 'terrain_label',
        id: `obs_${o.id}`,
        anchorX: box.x + box.w / 2,
        anchorY: box.y + box.h / 2,
        anchorRadius: Math.max(box.w, box.h) * 0.5 + 4,
        w: tw,
        h: 17,
        strokeWidth: 1,
        allowGridFallback: mandatoryTerrain,
        recordOverflowOnFail: mandatoryTerrain,
        summary: text,
        color: tagCol,
      });
      if (placed) {
        obsTagDraws.push({
          placed,
          text,
          color: tagCol,
        });
      }
    }

    // --- Priority 6: Numbered Queued Commands & Routes (paused & aiming) ---
    const queueDraws: Array<{ placed: PlacedLabel; text: string }> = [];
    const queueRouteSegments: Array<{ from: ScreenPoint; to: ScreenPoint; color: string }> = [];
    if (mode === 'paused' || mode === 'aiming') {
      for (const u of living) {
        const auth = authById.get(u.id) ?? u;
        if (auth.queue.length === 0) continue;
        let prevWorld: Vec2 =
          auth.currentPath.length > 0
            ? auth.currentPath[auth.currentPath.length - 1]
            : { x: u.body.x, z: u.body.z };
        auth.queue.forEach((qCmd, idx) => {
          const info = summarizeQueuedCommand(qCmd, authById);
          const destWorld = info.dest ?? prevWorld;
          const fromScr = camera.worldToScreen(prevWorld.x, prevWorld.z, 40);
          const toScr = camera.worldToScreen(destWorld.x, destWorld.z, 40);
          if (Math.hypot(toScr.x - fromScr.x, toScr.y - fromScr.y) > 4) {
            const rawCmd = qCmd.kind === 'queue' ? qCmd.command : qCmd;
            const segColor =
              rawCmd.kind === 'move'
                ? OVERLAY_COLORS.playerMove
                : rawCmd.kind === 'focus' || rawCmd.kind === 'flank' || rawCmd.kind === 'kite'
                  ? OVERLAY_COLORS.playerAttack
                  : rawCmd.kind === 'cast'
                    ? OVERLAY_COLORS.playerAttackSkill
                    : OVERLAY_COLORS.aegis;
            queueRouteSegments.push({ from: fromScr, to: toScr, color: segColor });
          }
          const text = `Q${idx + 1} ${info.tag}`;
          ctx.font = `700 10px ${FONT_MONO}`;
          const placed = solver.place({
            kind: 'queue_badge',
            id: `queue_${u.id}_${idx + 1}`,
            anchorX: toScr.x,
            anchorY: toScr.y,
            anchorRadius: 12,
            w: Math.ceil(ctx.measureText(text).width + 10),
            h: 17,
            strokeWidth: 1.5,
            allowGridFallback: true,
            recordOverflowOnFail: true,
            summary: `${u.displayName} ${text}`,
            color: OVERLAY_COLORS.aegis,
          });
          if (placed) queueDraws.push({ placed, text });
          prevWorld = destWorld;
        });
      }
    }

    // --- Priority 7: Floating Combat Numbers, Wall-Slam Deduplication, Applied Break & Pushback ---
    const floatDraws: Array<{ placed: PlacedLabel; text: string; color: string; bold: boolean }> = [];
    const events = authObs.events as ReadonlyArray<CombatEvent>;
    const eventsById = new Map<number, CombatEvent>();
    for (const ev of events) eventsById.set(ev.id, ev);

    // Pair every `wall_slam` with its companion `hit` ("Wall Slam") using event order & provenance!
    const suppressedWallSlamHitIds = new Set<number>();
    const wallSlamCompanionHit = new Map<number, CombatEvent>();
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.type !== 'wall_slam' || !ev.targetId) continue;
      for (let j = i + 1; j < events.length; j++) {
        const cand = events[j];
        if (cand.tick !== ev.tick) break;
        if (
          cand.type === 'hit' &&
          cand.displayName === 'Wall Slam' &&
          cand.targetId === ev.targetId &&
          cand.actorId === ev.actorId &&
          cand.skillId === ev.skillId &&
          cand.actionId === ev.actionId &&
          !suppressedWallSlamHitIds.has(cand.id)
        ) {
          suppressedWallSlamHitIds.add(cand.id);
          wallSlamCompanionHit.set(ev.id, cand);
          break;
        }
      }
    }

    for (const ev of events) {
      const age = frame.displayTick - ev.tick;
      if (age < 0 || age >= 8) continue;

      if (ev.type === 'wall_slam' && ev.targetId && ev.to) {
        const companion = wallSlamCompanionHit.get(ev.id);
        const appliedDmg = companion?.damage ?? ev.damage ?? 0;
        const appliedBrk = companion?.breakDamage ?? ev.breakDamage ?? 0;
        const pt = camera.worldToScreen(ev.to.x, ev.to.z, 1000);
        const text = `WALL SLAM -${appliedDmg}${appliedBrk > 0 ? ` / +${appliedBrk} BR` : ''}`;
        ctx.font = `800 12px ${FONT_MONO}`;
        const placed = solver.place({
          kind: 'decisive_text',
          id: `wall_slam_${ev.id}`,
          anchorX: pt.x,
          anchorY: pt.y - age * 3.5,
          anchorRadius: 6,
          w: Math.ceil(ctx.measureText(text).width + 8),
          h: 17,
          strokeWidth: 0,
          allowGridFallback: true,
          recordOverflowOnFail: true,
          summary: text,
          color: OVERLAY_COLORS.aegis,
        });
        if (placed) floatDraws.push({ placed, text, color: OVERLAY_COLORS.aegis, bold: true });
      } else if (ev.type === 'cast_pushback' && ev.targetId && ev.amount && ev.amount > 0) {
        const tgt = byId.get(ev.targetId);
        if (!tgt) continue;
        const pt = camera.worldToScreen(tgt.body.x, tgt.body.z, tgt.body.height + 250);
        const text = `+${ev.amount}t DELAY`;
        ctx.font = `700 10.5px ${FONT_MONO}`;
        const placed = solver.place({
          kind: 'routine_float',
          id: `pushback_${ev.id}`,
          anchorX: pt.x,
          anchorY: pt.y - age * 2.8,
          anchorRadius: 4,
          w: Math.ceil(ctx.measureText(text).width + 6),
          h: 15,
          strokeWidth: 0,
          allowGridFallback: false,
          recordOverflowOnFail: false,
        });
        if (placed) floatDraws.push({ placed, text, color: OVERLAY_COLORS.breakBar, bold: false });
      }
    }

    for (const ve of frame.visualEvents as ReadonlyArray<VisualEvent>) {
      if (
        ve.kind !== 'damage_number' &&
        ve.kind !== 'heal_number' &&
        ve.kind !== 'break_flash' &&
        ve.kind !== 'interrupt_flash'
      ) {
        continue;
      }
      // Suppress ONLY the exact companion "Wall Slam" hit visual event ID (never by skillId === null!)
      if (ve.kind === 'damage_number' && suppressedWallSlamHitIds.has(ve.eventId)) {
        continue;
      }
      const pt3 = ve.to ?? ve.from;
      if (!pt3) continue;
      const age = Math.max(0, frame.displayTick - ve.tick);
      const sp = camera.worldToScreen(pt3.x, pt3.z, Math.max(850, pt3.y));
      let text = '';
      let color = OVERLAY_COLORS.textPrimary;
      let decisive = false;
      if (ve.kind === 'damage_number') {
        const srcHit = eventsById.get(ve.eventId);
        const appliedBrk = srcHit?.breakDamage && srcHit.breakDamage > 0 ? srcHit.breakDamage : 0;
        text = appliedBrk > 0 ? `-${ve.amount ?? 0} (+${appliedBrk} BR)` : `-${ve.amount ?? 0}`;
        color = ve.actorId?.startsWith('enemy_') ? OVERLAY_COLORS.enemy : '#FFE680';
      } else if (ve.kind === 'heal_number') {
        text = `+${ve.amount ?? 0}`;
        color = OVERLAY_COLORS.heal;
      } else if (ve.kind === 'break_flash') {
        text = 'BROKEN!';
        color = OVERLAY_COLORS.broken;
        decisive = true;
      } else if (ve.kind === 'interrupt_flash') {
        text = 'INTERRUPTED!';
        color = OVERLAY_COLORS.ally;
        decisive = true;
      }
      ctx.font = decisive ? `800 12px ${FONT_MONO}` : `700 11px ${FONT_MONO}`;
      const placed = solver.place({
        kind: decisive ? 'decisive_text' : 'routine_float',
        id: `flt_${ve.eventId}`,
        anchorX: sp.x,
        anchorY: sp.y - age * 3,
        anchorRadius: 4,
        w: Math.ceil(ctx.measureText(text).width + 6),
        h: decisive ? 17 : 15,
        strokeWidth: 0,
        allowGridFallback: decisive,
        recordOverflowOnFail: decisive,
        summary: decisive ? text : undefined,
        color,
      });
      if (placed) floatDraws.push({ placed, text, color, bold: decisive });
    }

    // --- Priority 8: Airborne Arc Shell Altitude / ETA Micro-Labels through OccupancySolver! ---
    const projLabelDraws: Array<{ placed: PlacedLabel; text: string }> = [];
    const renderedProjectiles: RenderedProjectileSnapshot[] = frame.projectiles.map((p) => {
      const coreSp = camera.worldToScreen(p.pos.x, p.pos.z, p.pos.y);
      const shadSp = camera.worldToScreen(p.pos.x, p.pos.z, 0);
      if (mode === 'paused' && p.type === 'arc') {
        const altM = (p.pos.y / 1000).toFixed(1);
        const etaBit = p.impactTick !== null ? ` · ${formatSimSeconds(Math.max(0, p.impactTick - authObs.tick))}` : '';
        const text = `▲${altM}m${etaBit}`;
        ctx.font = `700 10px ${FONT_MONO}`;
        const placed = solver.place({
          kind: 'decisive_text',
          id: `proj_alt_${p.id}`,
          anchorX: coreSp.x,
          anchorY: coreSp.y - 10,
          anchorRadius: 8,
          w: Math.ceil(ctx.measureText(text).width + 8),
          h: 15,
          strokeWidth: 0,
          allowGridFallback: true,
          recordOverflowOnFail: true,
          summary: text,
          color: OVERLAY_COLORS.aegis,
        });
        if (placed) projLabelDraws.push({ placed, text });
      }
      return {
        id: p.id,
        type: p.type,
        x: coreSp.x,
        y: coreSp.y,
        shadowX: shadSp.x,
        shadowY: shadSp.y,
        worldY: p.pos.y,
      };
    });

    // 5a. Paint queue route segments
    for (const seg of queueRouteSegments) {
      ctx.save();
      ctx.strokeStyle = 'rgba(4, 10, 18, 0.8)';
      ctx.lineWidth = 3;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(seg.from.x, seg.from.y);
      ctx.lineTo(seg.to.x, seg.to.y);
      ctx.stroke();

      ctx.strokeStyle = seg.color;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(seg.from.x, seg.from.y);
      ctx.lineTo(seg.to.x, seg.to.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // 5b. Paint ALL displaced leader lines BEFORE any label boxes, clipped against both body masks AND all placed label rects!
    const allLabelMasks: LayoutRect[] = solver.placed.map((r) => ({ x: r.x, y: r.y, w: r.w, h: r.h }));
    for (const o of obsTagDraws) {
      if (o.placed.displaced) {
        this.drawLeaderClipped(ctx, circleExclusions, allLabelMasks, o.placed.anchorX, o.placed.anchorY, o.placed.x + o.placed.w / 2, o.placed.y + o.placed.h / 2, o.color, 0.55);
      }
    }
    for (const q of queueDraws) {
      if (q.placed.displaced) {
        this.drawLeaderClipped(ctx, circleExclusions, allLabelMasks, q.placed.anchorX, q.placed.anchorY, q.placed.x + q.placed.w / 2, q.placed.y + q.placed.h / 2, OVERLAY_COLORS.aegis, 0.65);
      }
    }
    for (const lb of lockBadgeDraws) {
      if (lb.placed.displaced) {
        this.drawLeaderClipped(ctx, circleExclusions, allLabelMasks, lb.placed.anchorX, lb.placed.anchorY, lb.placed.x + lb.placed.w / 2, lb.placed.y + lb.placed.h / 2, lb.color, 0.65);
      }
    }
    for (const p of plateDraws) {
      if (p.placed.displaced) {
        const borderCol = p.spec.auth.team === 'ally' ? OVERLAY_COLORS.ally : OVERLAY_COLORS.enemy;
        this.drawLeaderClipped(
          ctx,
          circleExclusions,
          allLabelMasks,
          p.placed.anchorX,
          p.placed.anchorY,
          p.placed.x + p.placed.w / 2,
          p.placed.y + p.placed.h / 2,
          borderCol,
          p.spec.dimmed ? 0.45 : 0.72
        );
      }
    }
    for (const t of telegraphDraws) {
      if (t.placed.displaced) {
        this.drawLeaderClipped(ctx, circleExclusions, allLabelMasks, t.placed.anchorX, t.placed.anchorY, t.placed.x + t.placed.w / 2, t.placed.y + t.placed.h / 2, t.stroke, 0.72);
      }
    }

    // 5c. Paint all opaque label boxes back-to-front (guaranteed never crossed by any leader!)
    for (const o of obsTagDraws) {
      this.drawPillBox(ctx, o.placed, o.text, o.color);
    }
    for (const q of queueDraws) {
      this.drawPillBox(ctx, q.placed, q.text, OVERLAY_COLORS.aegis);
    }
    for (const lb of lockBadgeDraws) {
      ctx.save();
      ctx.strokeStyle = lb.color;
      ctx.lineWidth = 1.8;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(lb.lockX, lb.lockY, lb.lockR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
      this.drawPillBox(ctx, lb.placed, 'LOCK', lb.color);
    }
    for (const p of plateDraws) {
      this.drawUnitPlate(ctx, p.placed, p.spec);
    }

    // Shared Retained Canvas2D Frameless Medallions (0px drift, 1.25x hover, 100% alpha casts & danger)
    const medallionProjections = new Map<string, MedallionProjection>();
    for (const u of living) {
      const elevMm = u.elevationMm ?? 0;
      const topDepth = camera.worldToScreenWithDepth(u.body.x, u.body.z, elevMm + u.body.height);
      medallionProjections.set(u.id, {
        unitId: u.id,
        top: { x: topDepth.x, y: topDepth.y },
        depth: topDepth.depth,
        visible: topDepth.visible,
      });
    }
    this.medallions.render({
      ctx,
      width: this.width,
      height: this.height,
      obs,
      authObs,
      tuning,
      projections: medallionProjections,
      selectedActorId: state.selectedActorId,
      inspectedUnitId: state.inspectedUnitId,
      hoveredUnitId: state.hoverUnitId,
      targetingActive: state.targetingMode !== null,
      cameraDistanceM: camera.getDistanceMeters(),
      dtMs: state.dtMs ?? 16,
      subTickAlpha: state.subTickAlpha ?? 0,
      paused: state.paused,
    });

    for (const t of telegraphDraws) {
      this.drawTelegraphBox(ctx, t.placed, t.lines, t.stroke);
    }
    for (const pl of projLabelDraws) {
      ctx.font = `700 10px ${FONT_MONO}`;
      drawOutlinedText(ctx, pl.text, pl.placed.x + pl.placed.w / 2, pl.placed.y + pl.placed.h - 3, OVERLAY_COLORS.aegis);
    }
    for (const f of floatDraws) {
      ctx.font = f.bold ? `800 12px ${FONT_MONO}` : `700 11px ${FONT_MONO}`;
      drawOutlinedText(ctx, f.text, f.placed.x + f.placed.w / 2, f.placed.y + f.placed.h - 3, f.color);
    }
    if (aimTooltipPlaced && aimTooltipLines.length > 0) {
      this.drawAimTooltip(ctx, aimTooltipPlaced, aimTooltipLines, aimTooltipAccent, aimTooltipFontPx, aimTooltipLineH);
    }

    ctx.restore();

    this.lastDomOverflowItems = solver.overflowList.map((o) => ({ ...o }));
    this.lastLayoutSnapshot = {
      mode,
      viewMode: '3d',
      viewport: { width: this.width, height: this.height },
      safeBounds,
      camera: {
        centerX: camInsp.focusMm.x,
        centerZ: camInsp.focusMm.z,
        pxPerMm:
          camInsp.arenaCorners.length >= 2
            ? Math.hypot(
                camInsp.arenaCorners[1].x - camInsp.arenaCorners[0].x,
                camInsp.arenaCorners[1].y - camInsp.arenaCorners[0].y
              ) / Math.max(1, authObs.arena.width)
            : 0.04,
      },
      camera3d: camInsp,
      domExclusions: [...domExclusions],
      diskExclusions: circleExclusions,
      obstacleExclusions,
      dangerContours,
      placed: [...solver.placed],
      suppressed: [...solver.suppressed],
      overflowList: [...solver.overflowList],
      overflowRenderTarget: solver.overflowList.length > 0 ? 'dom' : 'none',
      lastAimTooltipLines: lastAimRawLines,
      aimInvalidTarget,
      renderedProjectiles,
      renderedShockwaves,
      renderedGroundLocks,
      modelStatus,
      renderedObstacles,
    };
  }

  /**
   * Canonical targeting edge router mirroring `combat-view.ts` (§4.1):
   * parallel offsets, incoming rim-port fan-out, coincident-center loops,
   * and canonical descending priority painted reverse so highest priority paints last.
   */
  private drawMovementPaths(
    ctx: CanvasRenderingContext2D,
    obs: Observation,
    living: ReadonlyArray<UnitObservation>,
    camera: TacticalCamera,
    mode: DisclosureMode,
    selectedActorId: string,
    inspectedUnitId: string | null,
    aimRelevant: Set<string> | null
  ): void {
    const plats = obs.platforms ?? [];
    const ramps = obs.ramps ?? [];
    const hasElev = plats.length > 0 || ramps.length > 0;
    for (const u of living) {
      if (u.currentPath.length < 2) continue;
      const isSelected = u.id === selectedActorId;
      const isInspected = u.id === inspectedUnitId;
      const isRelevant = !aimRelevant || aimRelevant.has(u.id);

      const color = u.team === 'ally' ? OVERLAY_COLORS.playerMove : OVERLAY_COLORS.enemyMove;
      const width = isSelected ? 2.4 : isInspected ? 2.1 : u.team === 'ally' ? 1.85 : 1.7;
      const alpha =
        mode === 'aiming' && !isRelevant
          ? 0.25
          : isSelected || isInspected
            ? 0.95
            : mode === 'paused'
              ? u.team === 'ally'
                ? 0.88
                : 0.82
              : u.team === 'ally'
                ? 0.78
                : 0.62;

      const pts = u.currentPath.map((pt) =>
        camera.worldToScreen(pt.x, pt.z, (hasElev ? getGroundElevationAt(pt, plats, ramps) : 0) + 55)
      );
      if (pts.length < 2) continue;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // Dark contrast backing halo for bright daytime Tokyo asphalt
      ctx.strokeStyle = 'rgba(4, 10, 18, 0.86)';
      ctx.lineWidth = width + 2.0;
      ctx.setLineDash([8, 5]);
      ctx.beginPath();
      for (let i = 0; i < pts.length; i++) {
        if (i === 0) ctx.moveTo(pts[i].x, pts[i].y);
        else ctx.lineTo(pts[i].x, pts[i].y);
      }
      ctx.stroke();

      // Primary colored dashed movement path
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      for (let i = 0; i < pts.length; i++) {
        if (i === 0) ctx.moveTo(pts[i].x, pts[i].y);
        else ctx.lineTo(pts[i].x, pts[i].y);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // Destination waypoint dot
      const end = pts[pts.length - 1];
      const dotR = isSelected ? 4.2 : 3.2;
      ctx.fillStyle = 'rgba(4, 10, 18, 0.9)';
      ctx.beginPath();
      ctx.arc(end.x, end.y, dotR + 1.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(end.x, end.y, dotR, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    }
  }

  private drawTargetingEdges(
    ctx: CanvasRenderingContext2D,
    obs: Observation,
    byId: Map<string, UnitObservation>,
    canonIndex: Map<string, number>,
    unitScreenMap: Map<string, { foot: ScreenPoint; center: ScreenPoint; head: ScreenPoint; rPx: number }>,
    mode: DisclosureMode,
    selectedActorId: string,
    inspectedUnitId: string | null,
    aimRelevant: Set<string> | null
  ): void {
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

    const isEdgeVisible = (edge: TargetingEdge): boolean => {
      const involved =
        edge.fromId === selectedActorId ||
        edge.toId === selectedActorId ||
        edge.fromId === inspectedUnitId ||
        edge.toId === inspectedUnitId ||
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
      return (idx - (list.length - 1) / 2) * 0.24;
    };

    for (const group of pairGroups.values()) {
      const loScr = unitScreenMap.get(group.loId)?.center;
      const hiScr = unitScreenMap.get(group.hiId)?.center;
      if (!loScr || !hiScr) continue;
      const gdx = hiScr.x - loScr.x;
      const gdy = hiScr.y - loScr.y;
      const gdist = Math.hypot(gdx, gdy);
      const nx = gdist >= 1 ? -gdy / gdist : 0;
      const ny = gdist >= 1 ? gdx / gdist : 1;

      const total = group.edges.length;
      for (let idx = total - 1; idx >= 0; idx--) {
        const edge = group.edges[idx];
        if (!isEdgeVisible(edge)) continue;
        const fromU = byId.get(edge.fromId);
        const toU = byId.get(edge.toId);
        const fromScr = unitScreenMap.get(edge.fromId);
        const toScr = unitScreenMap.get(edge.toId);
        if (!fromU || !toU || !fromScr || !toScr) continue;

        const involved =
          edge.fromId === selectedActorId ||
          edge.toId === selectedActorId ||
          edge.fromId === inspectedUnitId ||
          edge.toId === inspectedUnitId ||
          edge.kind === 'forcedAggro' ||
          edge.kind === 'skill';
        const alpha = mode === 'paused' ? (involved ? 0.96 : 0.56) : 0.92;

        const p1 = fromScr.center;
        const p2 = toScr.center;
        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        const dist = Math.hypot(dx, dy);

        if (dist < 4) {
          ctx.save();
          ctx.globalAlpha = alpha;
          const loopColor =
            edge.kind === 'heal'
              ? OVERLAY_COLORS.heal
              : edge.kind === 'taunt' || edge.kind === 'forcedAggro'
                ? OVERLAY_COLORS.aegis
                : OVERLAY_COLORS.ally;
          const rLoop = 10 + idx * 5;
          const cx = p1.x + 14;
          const cy = p1.y - 14 - idx * 3;
          ctx.strokeStyle = 'rgba(4, 10, 18, 0.85)';
          ctx.lineWidth = 3.2;
          ctx.beginPath();
          ctx.arc(cx, cy, rLoop, 0, Math.PI * 2);
          ctx.stroke();

          ctx.strokeStyle = loopColor;
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.arc(cx, cy, rLoop, 0, Math.PI * 2);
          ctx.stroke();

          ctx.font = `700 9.5px ${FONT_MONO}`;
          drawOutlinedText(ctx, `${edge.kind.toUpperCase()} ${unitGlyph(fromU)}→${unitGlyph(toU)}`, cx + rLoop + 4, cy + 3, loopColor, 'left');
          ctx.restore();
          continue;
        }

        const offset = 5.5 * (idx - (total - 1) / 2);
        const rFrom = Math.max(10, fromScr.rPx) + 2;
        const rTo = Math.max(10, toScr.rPx) + 6;
        const ux = dx / dist;
        const uy = dy / dist;

        const baseArrivalAng = Math.atan2(p1.y - p2.y, p1.x - p2.x);
        const arrAng = baseArrivalAng + getRimPortOffsetAngle(edge);

        const sx = p1.x + ux * rFrom + nx * offset;
        const sy = p1.y + uy * rFrom + ny * offset;
        const ex = p2.x + Math.cos(arrAng) * rTo;
        const ey = p2.y + Math.sin(arrAng) * rTo;

        let color = OVERLAY_COLORS.playerAttack;
        let width = 1.6;
        let dash: number[] = [];

        if (edge.kind === 'auto') {
          color = fromU.team === 'ally' ? OVERLAY_COLORS.playerAttack : OVERLAY_COLORS.enemyAttack;
          width = 1.7;
        } else if (edge.kind === 'heal') {
          color = OVERLAY_COLORS.heal;
          width = 2.0;
        } else if (edge.kind === 'focus') {
          color = OVERLAY_COLORS.playerAttack;
          width = 2.2;
          dash = [7, 5];
        } else if (edge.kind === 'aggro') {
          color = OVERLAY_COLORS.enemyAttack;
          width = 1.9;
          dash = [6, 5];
        } else if (edge.kind === 'forcedAggro') {
          color = OVERLAY_COLORS.aegis;
          width = 3.0;
          dash = [8, 6];
        } else if (edge.kind === 'skill') {
          color =
            fromU.team === 'ally'
              ? toU.team === 'ally'
                ? OVERLAY_COLORS.heal
                : OVERLAY_COLORS.playerAttackSkill
              : OVERLAY_COLORS.danger;
          width = 2.8;
        } else if (edge.kind === 'taunt') {
          color = OVERLAY_COLORS.aegis;
          width = 1.8;
          dash = [2, 5];
        }

        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.lineCap = 'round';
        // High-contrast dark backing halo for bright daytime asphalt (match dash pattern except solid forcedAggro)
        ctx.strokeStyle = 'rgba(4, 10, 18, 0.85)';
        ctx.lineWidth = width + 2.0;
        if (edge.kind !== 'forcedAggro' && dash.length > 0) {
          ctx.setLineDash(dash);
        }
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex, ey);
        ctx.stroke();
        ctx.setLineDash([]);

        if (edge.kind === 'forcedAggro') {
          ctx.strokeStyle = OVERLAY_COLORS.danger;
          ctx.lineWidth = width;
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(ex, ey);
          ctx.stroke();
        }

        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex, ey);
        ctx.stroke();
        ctx.setLineDash([]);

        // Arrowhead
        const headLen = 7.5;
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

  private drawPausedCoordinates(
    ctx: CanvasRenderingContext2D,
    obs: Observation,
    camera: TacticalCamera
  ): void {
    ctx.save();
    ctx.font = `700 10px ${FONT_MONO}`;
    const wM = Math.round(obs.arena.width / 1000);
    const dM = Math.round(obs.arena.depth / 1000);
    for (let x = 0; x <= wM; x += 5) {
      const pt = camera.worldToScreen(x * 1000, 0, 0);
      drawOutlinedText(ctx, `${x}m`, pt.x, pt.y - 5, OVERLAY_COLORS.textSecondary, 'center');
    }
    for (let z = 5; z <= dM; z += 5) {
      const pt = camera.worldToScreen(0, z * 1000, 0);
      drawOutlinedText(ctx, `${z}m`, pt.x - 6, pt.y + 3, OVERLAY_COLORS.textSecondary, 'right');
    }
    ctx.restore();
  }

  private drawPillBox(ctx: CanvasRenderingContext2D, rect: PlacedLabel, text: string, color: string): void {
    ctx.save();
    ctx.fillStyle = OVERLAY_COLORS.plateBg;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.2;
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
    ctx.font = `700 10px ${FONT_MONO}`;
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.fillText(text, rect.x + rect.w / 2, rect.y + 12.5);
    ctx.restore();
  }

  private drawTelegraphBox(
    ctx: CanvasRenderingContext2D,
    rect: PlacedLabel,
    lines: string[],
    stroke: string
  ): void {
    ctx.save();
    ctx.fillStyle = OVERLAY_COLORS.tooltipBg;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.8;
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
    ctx.font = `700 10.5px ${FONT_MONO}`;
    ctx.textAlign = 'left';
    let y = rect.y + 15;
    for (let i = 0; i < lines.length; i++) {
      ctx.fillStyle = i === 0 ? stroke : OVERLAY_COLORS.textPrimary;
      ctx.fillText(lines[i], rect.x + 7, y);
      y += 14;
    }
    ctx.restore();
  }

  private drawUnitPlate(
    ctx: CanvasRenderingContext2D,
    placed: PlacedLabel,
    p: PlateSpec
  ): void {
    const { auth, compact, dimmed } = p;
    const isBroken = auth.statuses.some((s) => s.id === 'broken');
    const borderCol = auth.team === 'ally' ? OVERLAY_COLORS.ally : OVERLAY_COLORS.enemy;

    ctx.save();
    if (dimmed) ctx.globalAlpha = 0.65;

    ctx.fillStyle = OVERLAY_COLORS.plateBg;
    ctx.strokeStyle = isBroken ? OVERLAY_COLORS.broken : borderCol;
    ctx.lineWidth = 1.6;
    ctx.fillRect(placed.x, placed.y, placed.w, placed.h);
    ctx.strokeRect(placed.x, placed.y, placed.w, placed.h);

    const x = placed.x + 6;
    const innerW = placed.w - 12;
    let y = placed.y + 13;

    // Shared Canvas2D vector role glyph on left of unit header (§4.2)
    drawRoleIcon(ctx, auth.role, x + 5.5, y - 3.5, 5.2, isBroken ? OVERLAY_COLORS.broken : borderCol);

    ctx.font = `700 10.5px ${FONT_MONO}`;
    ctx.textAlign = 'left';
    ctx.fillStyle = OVERLAY_COLORS.textPrimary;
    ctx.fillText(p.nameLine, x + 15, y);
    ctx.textAlign = 'right';
    ctx.fillStyle = OVERLAY_COLORS.textSecondary;
    ctx.fillText(p.hpText, placed.x + placed.w - 6, y);

    y += 4;
    drawMiniBar(
      ctx,
      x,
      y,
      innerW,
      4,
      auth.resources.hp / Math.max(1, auth.resources.maxHp),
      auth.team === 'ally' ? OVERLAY_COLORS.hp : OVERLAY_COLORS.enemy
    );
    y += 6;
    drawMiniBar(
      ctx,
      x,
      y,
      innerW,
      3,
      auth.resources.break / Math.max(1, auth.resources.maxBreak),
      isBroken ? OVERLAY_COLORS.broken : OVERLAY_COLORS.breakBar
    );
    y += 4;

    if (!compact && auth.team === 'ally') {
      drawMiniBar(
        ctx,
        x,
        y,
        innerW,
        3,
        auth.resources.energy / Math.max(1, auth.resources.maxEnergy),
        OVERLAY_COLORS.energy
      );
      y += 5;
    }

    if (p.metricsLine) {
      y += 10;
      ctx.font = `600 9.5px ${FONT_MONO}`;
      ctx.textAlign = 'left';
      ctx.fillStyle = OVERLAY_COLORS.textSecondary;
      ctx.fillText(p.metricsLine, x, y, innerW);
    }

    if (p.statusTagRows.length > 0) {
      ctx.font = `700 10px ${FONT_MONO}`;
      ctx.textAlign = 'left';
      for (const row of p.statusTagRows) {
        y += 12;
        let tx = x;
        for (const tag of row) {
          ctx.fillStyle = tag.color;
          ctx.fillText(tag.text, tx, y);
          tx += ctx.measureText(tag.text + ' ').width;
        }
      }
    }

    if (p.targetText) {
      y += 12;
      ctx.font = `600 10px ${FONT_MONO}`;
      ctx.textAlign = 'left';
      ctx.fillStyle = auth.forcedTargetId ? OVERLAY_COLORS.aegis : OVERLAY_COLORS.textSecondary;
      ctx.fillText(p.targetText, x, y, innerW);
    }

    if (p.intentText) {
      y += 12;
      ctx.font = `600 9.5px ${FONT_MONO}`;
      ctx.textAlign = 'left';
      ctx.fillStyle = '#9EC2E6';
      ctx.fillText(p.intentText, x, y, innerW);
    }

    if (p.actionLines.length > 0) {
      ctx.font = `700 10px ${FONT_MONO}`;
      ctx.textAlign = 'left';
      ctx.fillStyle = p.actionColor;
      for (let i = 0; i < p.actionLines.length; i++) {
        y += 12;
        ctx.fillText(p.actionLines[i], x, y, innerW);
      }
      if (p.actionPct !== null) {
        y += 3;
        drawMiniBar(ctx, x, y, innerW, 3, p.actionPct, p.actionColor);
      }
    }

    if (p.auraLine) {
      y += 12;
      ctx.font = `700 10px ${FONT_MONO}`;
      ctx.textAlign = 'left';
      ctx.fillStyle = OVERLAY_COLORS.aegis;
      ctx.fillText(p.auraLine, x, y, innerW);
    }

    ctx.restore();
  }

  private drawAimTooltip(
    ctx: CanvasRenderingContext2D,
    rect: PlacedLabel,
    lines: Array<{ text: string; tone: ReturnType<typeof buildAimTooltipContent>['lines'][number]['tone'] }>,
    accent: string,
    fontPx = 10.5,
    lineH = 13.5
  ): void {
    ctx.save();
    ctx.fillStyle = OVERLAY_COLORS.tooltipBg;
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);

    ctx.font = `700 ${fontPx}px ${FONT_MONO}`;
    ctx.textAlign = 'left';
    let y = rect.y + Math.ceil(lineH + 1);
    for (const l of lines) {
      switch (l.tone) {
        case 'title':
          ctx.fillStyle = OVERLAY_COLORS.textPrimary;
          break;
        case 'error':
          ctx.fillStyle = OVERLAY_COLORS.danger;
          break;
        case 'warn':
          ctx.fillStyle = OVERLAY_COLORS.breakBar;
          break;
        case 'ok':
          ctx.fillStyle = OVERLAY_COLORS.heal;
          break;
        case 'accent':
          ctx.fillStyle = accent;
          break;
        case 'muted':
        default:
          ctx.fillStyle = OVERLAY_COLORS.textSecondary;
          break;
      }
      ctx.fillText(l.text, rect.x + 7, y);
      y += lineH;
    }
    ctx.restore();
  }
}
