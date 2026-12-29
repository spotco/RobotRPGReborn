import { computeActionTimeline, Observation, SkillKind, TuningConfig, UnitObservation } from '../core';
import { drawRoleIcon } from './combat-view';
import { ScreenPoint } from './combat-view-interface';

export interface MedallionHit {
  unitId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  zScore: number;
}

export interface ClusterHit {
  id: string;
  faction: 'ally' | 'enemy';
  memberIds: string[];
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface MedallionProjection {
  unitId: string;
  top: ScreenPoint;
  depth: number;
  visible: boolean;
}

export interface MedallionRenderInput {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  obs: Observation;
  authObs: Observation;
  tuning: Readonly<TuningConfig>;
  projections: ReadonlyMap<string, MedallionProjection>;
  selectedActorId: string;
  inspectedUnitId: string | null;
  hoveredUnitId: string | null;
  targetingActive: boolean;
  cameraDistanceM: number;
  dtMs: number;
  subTickAlpha: number;
  paused: boolean;
  onPortraitLoaded?: () => void;
}

interface AlphaBounds {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

interface RimmedPortrait {
  canvas: HTMLCanvasElement;
  drawW: number;
  drawH: number;
  pad: number;
}

interface ActiveCastDisplay {
  iconRole: string;
  skillId: string;
  skillKind?: SkillKind;
  name: string;
  kind: 'CAST' | 'CHAN';
  remSec: number;
  durSec: number;
}

interface IncomingDanger {
  name: string;
  etaSec: number;
  lethal: boolean;
}

const PILOT_PORTRAIT_KEYS = ['ren', 'kurumi', 'manami', 'simone'] as const;

const ROLE_COLORS: Record<string, string> = {
  attacker: '#58d9ff',
  striker: '#58d9ff',
  defender: '#62e7bd',
  warden: '#62e7bd',
  ranged: '#b884ff',
  sniper: '#b884ff',
  support: '#8bffd4',
  engineer: '#8bffd4',
  vip_objective: '#22d3ee',
  sentinel: '#ffbd63',
  boss: '#ffbd63',
  juggernaut: '#ffbd63',
  hound: '#ff7878',
  flanker: '#ff7878',
  stalker: '#ff7878',
  mortar: '#ff8954',
  sapper: '#ff8954',
  artillery: '#ff8954',
  infantry: '#e87572',
  allyNpc: '#79bba0',
};

const SKILL_ICON_GLYPHS: Record<string, string> = {
  ren_back_melee: '⚔',
  ren_backstab: '⚔',
  ren_dash_attack: '➤',
  kurumi_aegis: '🛡',
  kurumi_interrupt: '🔨',
  kurumi_counter_bash: '🔨',
  manami_ranged: '🏹',
  manami_snipe: '🏹',
  manami_barrage: '☄',
  simone_heal: '✚',
  simone_vulnerability: '◈',
  sentinel_cleave: '⚔',
  sentinel_slam: '💥',
  hound_dash: '»',
  hound_bite: '⚔',
  mortar_bomb: '☄',
  mortar_triple: '☄',
  lab_barrier_dome: '🛡',
  lab_piercing_rail: '⚡',
  lab_vortex_pull: '⟲',
  lab_repair_field: '✚',
  lab_proximity_mine: '☢',
  lab_overdrive_buff: '▲',
  lab_cleanse_surge: '✦',
  lab_cripple_pulse: '▼',
  lab_mark_target: '◈',
};

const SKILL_KIND_GLYPHS: Record<SkillKind, string> = {
  positionalMelee: '⚔',
  dash: '➤',
  aegis: '🛡',
  interrupt: '🔨',
  damage: '🏹',
  area: '☄',
  heal: '✚',
  vulnerability: '◈',
  cone: '⚔',
  selfArea: '💥',
  shield: '🛡',
  buff: '▲',
  debuff: '▼',
  pull: '⟲',
  line: '⚡',
  placeHazard: '☢',
  cleanse: '✦',
  areaHeal: '✚',
};

const STATUS_BADGE_META: Record<string, { label: string; bg: string; fg: string }> = {
  haste: { label: 'HASTE', bg: '#0f5c4e', fg: '#8bffd4' },
  fortify: { label: 'FORT', bg: '#164770', fg: '#7fd8ff' },
  empower: { label: 'EMP', bg: '#6b4c0e', fg: '#ffe16b' },
  slow: { label: 'SLOW', bg: '#663c12', fg: '#ffbe6b' },
  weaken: { label: 'WEAK', bg: '#4e226b', fg: '#e1a8ff' },
  marked: { label: 'MARK', bg: '#6e1938', fg: '#ff8fb5' },
  vulnerable: { label: 'VULN', bg: '#511c6e', fg: '#e3a8ff' },
};

const FONT_UI = '"Inter", "Segoe UI", -apple-system, BlinkMacSystemFont, sans-serif';
const FONT_MONO = '"JetBrains Mono", ui-monospace, Consolas, monospace';

function smoothstep(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

function prefersReducedMotion(): boolean {
  try {
    return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

export function getUnitPortraitBase(u: UnitObservation): string | null {
  // 1. Explicit visual.portrait mapped cleanly to bundled pilot portrait keys
  const rawPortrait = u.visual?.portrait;
  if (typeof rawPortrait === 'string' && rawPortrait.trim().length > 0) {
    const m = rawPortrait.match(/\/?(ren|kurumi|manami|simone)(?:_action)?\.png$/i);
    if (m) return m[1].toLowerCase();
  }
  // 2. Canonical unit names
  if (
    u.unit === 'ren' ||
    u.unit === 'kurumi' ||
    u.unit === 'manami' ||
    u.unit === 'simone'
  ) {
    return u.unit;
  }
  if (u.unit === 'sentinel' || u.role === 'sentinel' || u.role === 'boss' || u.role === 'juggernaut') {
    return 'boss';
  }
  // 3. Safe role-based pilot portrait fallback for custom allies (never broken!)
  if (u.team === 'ally') {
    const r = u.role.toLowerCase();
    if (r.includes('defender') || r.includes('warden') || r.includes('tank')) return 'kurumi';
    if (r.includes('ranged') || r.includes('sniper') || r.includes('marksman')) return 'manami';
    if (r.includes('support') || r.includes('engineer') || r.includes('vip') || r.includes('healer')) return 'simone';
    return 'ren';
  }
  return null;
}

export function getAllySlotNumber(u: UnitObservation, allies: ReadonlyArray<UnitObservation>): number | null {
  if (u.team !== 'ally') return null;
  const idx = allies.findIndex((a) => a.id === u.id);
  return idx >= 0 ? idx + 1 : null;
}

export function getSkillGlyph(
  skillId: string | null,
  fallbackRole: string,
  skillKind?: SkillKind | null
): string {
  if (skillId && SKILL_ICON_GLYPHS[skillId]) return SKILL_ICON_GLYPHS[skillId];
  if (skillKind && SKILL_KIND_GLYPHS[skillKind]) return SKILL_KIND_GLYPHS[skillKind];
  const r = fallbackRole.toLowerCase();
  if (r.includes('defender') || r.includes('warden')) return '🛡';
  if (r.includes('ranged') || r.includes('sniper')) return '🏹';
  if (r.includes('support') || r.includes('engineer')) return '✚';
  if (r.includes('hound') || r.includes('flank') || r.includes('stalker')) return '»';
  if (r.includes('mortar') || r.includes('sapper') || r.includes('artillery')) return '◎';
  return '⚔';
}

// Shared module-level portrait atlas cache (loaded once across 2D & 3D views)
const rawPortraits = new Map<string, HTMLImageElement>();
const alphaBounds = new Map<string, AlphaBounds>();
const rimmedCache = new Map<string, RimmedPortrait>();
const loadListeners = new Set<() => void>();
let portraitsInitialized = false;

function buildTransparentBossPortrait(): void {
  if (typeof document === 'undefined') return;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const g = c.getContext('2d');
  if (!g) return;
  const grad = g.createLinearGradient(0, 30, 0, 256);
  grad.addColorStop(0, '#623f84');
  grad.addColorStop(0.55, '#3b2458');
  grad.addColorStop(1, '#1f1232');
  g.fillStyle = grad;
  g.beginPath();
  g.moveTo(22, 256);
  g.lineTo(44, 150);
  g.lineTo(86, 132);
  g.lineTo(170, 132);
  g.lineTo(212, 150);
  g.lineTo(234, 256);
  g.closePath();
  g.fill();
  g.strokeStyle = '#ffbd63';
  g.lineWidth = 5;
  g.stroke();

  g.fillStyle = '#472a66';
  g.beginPath();
  g.moveTo(18, 178);
  g.lineTo(8, 114);
  g.lineTo(66, 142);
  g.closePath();
  g.fill();
  g.stroke();
  g.beginPath();
  g.moveTo(238, 178);
  g.lineTo(248, 114);
  g.lineTo(190, 142);
  g.closePath();
  g.fill();
  g.stroke();

  g.fillStyle = '#4a2e6a';
  g.beginPath();
  g.moveTo(78, 150);
  g.lineTo(74, 82);
  g.lineTo(94, 56);
  g.lineTo(128, 36);
  g.lineTo(162, 56);
  g.lineTo(182, 82);
  g.lineTo(178, 150);
  g.closePath();
  g.fill();
  g.stroke();

  g.fillStyle = '#ffbd63';
  g.beginPath();
  g.moveTo(128, 66);
  g.lineTo(64, 20);
  g.lineTo(84, 56);
  g.lineTo(128, 82);
  g.lineTo(172, 56);
  g.lineTo(192, 20);
  g.closePath();
  g.fill();

  g.fillStyle = '#ff394d';
  g.beginPath();
  g.moveTo(86, 96);
  g.lineTo(128, 108);
  g.lineTo(170, 96);
  g.lineTo(162, 118);
  g.lineTo(128, 124);
  g.lineTo(94, 118);
  g.closePath();
  g.fill();
  g.fillStyle = '#ffd56a';
  g.fillRect(116, 104, 24, 6);

  const img = new Image();
  img.onload = () => {
    computeAlphaBounds('boss', img);
    computeAlphaBounds('boss_action', img);
    rimmedCache.clear();
    for (const cb of loadListeners) cb();
  };
  img.src = c.toDataURL('image/png');
  rawPortraits.set('boss', img);
  rawPortraits.set('boss_action', img);
}

function computeAlphaBounds(key: string, img: HTMLImageElement): void {
  try {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const g = c.getContext('2d', { willReadFrequently: true });
    if (!g) return;
    g.drawImage(img, 0, 0, 128, 128);
    const data = g.getImageData(0, 0, 128, 128).data;
    let minX = 128;
    let minY = 128;
    let maxX = 0;
    let maxY = 0;
    for (let y = 0; y < 128; y++) {
      for (let x = 0; x < 128; x++) {
        if (data[(y * 128 + x) * 4 + 3] > 20) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX > minX && maxY > minY) {
      alphaBounds.set(key, {
        sx: (minX / 128) * img.naturalWidth,
        sy: (minY / 128) * img.naturalHeight,
        sw: ((maxX - minX + 1) / 128) * img.naturalWidth,
        sh: ((maxY - minY + 1) / 128) * img.naturalHeight,
      });
    }
  } catch {
    // Ignore CORS / headless canvas issues
  }
}

function ensurePortraitsLoaded(): void {
  if (portraitsInitialized || typeof document === 'undefined') return;
  portraitsInitialized = true;
  buildTransparentBossPortrait();

  const base = import.meta.env.BASE_URL || './';
  for (const unit of PILOT_PORTRAIT_KEYS) {
    for (const suffix of ['', '_action'] as const) {
      const key = `${unit}${suffix}`;
      const url = `${base}assets/pilots/${key}.png`;
      const img = new Image();
      img.onload = () => {
        computeAlphaBounds(key, img);
        rimmedCache.clear();
        for (const cb of loadListeners) cb();
      };
      img.src = url;
      rawPortraits.set(key, img);
    }
  }
}

function getRimmedPortrait(
  key: string,
  targetH: number,
  desat = false,
  selected = false
): RimmedPortrait | null {
  const img = rawPortraits.get(key) ?? rawPortraits.get(key.replace('_action', ''));
  if (!img || !img.complete || img.naturalWidth === 0) return null;
  const hInt = Math.round(targetH);
  const ck = `${key}_${hInt}_${desat ? 1 : 0}_${selected ? 1 : 0}`;
  const cached = rimmedCache.get(ck);
  if (cached) return cached;

  const b = alphaBounds.get(key) ?? {
    sx: 0,
    sy: 0,
    sw: img.naturalWidth,
    sh: img.naturalHeight,
  };
  const aspect = b.sw / Math.max(1, b.sh);
  const drawH = hInt;
  const drawW = Math.round(drawH * aspect);
  const pad = 10;

  const c = document.createElement('canvas');
  c.width = drawW + pad * 2;
  c.height = drawH + pad * 2;
  const g = c.getContext('2d');
  if (!g) return null;

  const sil = document.createElement('canvas');
  sil.width = drawW;
  sil.height = drawH;
  const sg = sil.getContext('2d');
  if (!sg) return null;
  sg.drawImage(img, b.sx, b.sy, b.sw, b.sh, 0, 0, drawW, drawH);
  sg.globalCompositeOperation = 'source-in';
  sg.fillStyle = selected ? '#68e4ff' : '#101722';
  sg.fillRect(0, 0, drawW, drawH);

  if (selected) {
    g.save();
    g.shadowColor = 'rgba(104, 228, 255, 0.85)';
    g.shadowBlur = 7;
    const r = 2.6;
    const dirs = [
      [-r, 0],
      [r, 0],
      [0, -r],
      [0, r],
      [-r * 0.72, -r * 0.72],
      [r * 0.72, -r * 0.72],
      [-r * 0.72, r * 0.72],
      [r * 0.72, r * 0.72],
    ];
    for (const [dx, dy] of dirs) g.drawImage(sil, pad + dx, pad + dy);
    g.restore();
  } else {
    const r = 2;
    const dirs = [
      [-r, 0],
      [r, 0],
      [0, -r],
      [0, r],
      [-r * 0.7, -r * 0.7],
      [r * 0.7, -r * 0.7],
      [-r * 0.7, r * 0.7],
      [r * 0.7, r * 0.7],
    ];
    for (const [dx, dy] of dirs) g.drawImage(sil, pad + dx, pad + dy);
  }

  g.save();
  g.shadowColor = 'rgba(0, 0, 0, 0.85)';
  g.shadowBlur = 4;
  g.shadowOffsetX = 0;
  g.shadowOffsetY = 2;
  if (desat) g.filter = 'saturate(30%)';
  g.drawImage(img, b.sx, b.sy, b.sw, b.sh, pad, pad, drawW, drawH);
  g.restore();

  const out: RimmedPortrait = { canvas: c, drawW, drawH, pad };
  rimmedCache.set(ck, out);
  return out;
}

function strokeText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  fillCol: string,
  strokeCol: string,
  strokeW: number,
  maxW?: number
): void {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  ctx.lineWidth = strokeW;
  ctx.strokeStyle = strokeCol;
  if (maxW !== undefined) ctx.strokeText(text, x, y, maxW);
  else ctx.strokeText(text, x, y);
  ctx.fillStyle = fillCol;
  if (maxW !== undefined) ctx.fillText(text, x, y, maxW);
  else ctx.fillText(text, x, y);
  ctx.restore();
}

function drawStripedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  baseCol: string,
  stripeCol: string
): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.fillStyle = baseCol;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = stripeCol;
  ctx.lineWidth = 2;
  for (let sx = x - h; sx < x + w + h; sx += 8) {
    ctx.beginPath();
    ctx.moveTo(sx, y + h);
    ctx.lineTo(sx + h, y);
    ctx.stroke();
  }
  ctx.restore();
}

function drawGaugeBox(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  ratio: number,
  fillCol: string,
  flashRed = false,
  reducedMotion = false
): void {
  ctx.fillStyle = 'rgba(16, 27, 41, 0.94)';
  ctx.fillRect(x, y, w, h);
  const innerW = Math.max(0, Math.round((w - 2) * Math.min(1, Math.max(0, ratio))));
  if (innerW > 0) {
    if (flashRed) {
      if (reducedMotion) {
        drawStripedRect(ctx, x + 1, y + 1, innerW, h - 2, '#e52d40', 'rgba(255,255,255,0.55)');
      } else {
        const phase = Math.floor(performance.now() / 500) % 2;
        ctx.fillStyle = phase === 0 ? '#ff394d' : '#ff8585';
        ctx.fillRect(x + 1, y + 1, innerW, h - 2);
      }
    } else {
      ctx.fillStyle = fillCol;
      ctx.fillRect(x + 1, y + 1, innerW, h - 2);
    }
  }
  ctx.strokeStyle = '#080f19';
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
}

function drawMicroReadout(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  text: string
): void {
  ctx.save();
  const gradX = Math.max(x + 1, x + w - 54);
  const grad = ctx.createLinearGradient(gradX, 0, x + w - 1, 0);
  grad.addColorStop(0, 'rgba(6, 12, 20, 0)');
  grad.addColorStop(0.45, 'rgba(6, 12, 20, 0.72)');
  grad.addColorStop(1, 'rgba(6, 12, 20, 0.88)');
  ctx.fillStyle = grad;
  ctx.fillRect(gradX, y + 1, x + w - 1 - gradX, h - 2);

  ctx.font = `800 9px ${FONT_MONO}`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  strokeText(ctx, text, x + w - 4, y + h / 2 + 0.5, '#ffffff', '#070d16', 2);
  ctx.restore();
}

function drawRoleCircle(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  diam: number,
  roleKey: string
): void {
  const ringCol = ROLE_COLORS[roleKey] ?? '#58d9ff';
  const rad = diam / 2;
  ctx.save();
  ctx.fillStyle = '#101925';
  ctx.beginPath();
  ctx.arc(cx, cy, rad, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = ringCol;
  ctx.lineWidth = diam >= 20 ? 2 : 1.5;
  ctx.beginPath();
  ctx.arc(cx, cy, rad - 0.8, 0, Math.PI * 2);
  ctx.stroke();
  drawRoleIcon(ctx, roleKey, cx, cy, diam * 0.31, '#ffffff');
  ctx.restore();
}

function drawFramelessCastBar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  cast: ActiveCastDisplay,
  isHostile: boolean
): void {
  const isChan = cast.kind === 'CHAN';
  const fillCol = isHostile ? (isChan ? '#792945' : '#793627') : isChan ? '#145c50' : '#145475';
  const edgeCol = isHostile ? (isChan ? '#ff638c' : '#ff8954') : isChan ? '#62e7bd' : '#58d9ff';
  const frac = Math.max(0, Math.min(1, cast.durSec > 0 ? cast.remSec / cast.durSec : 0));
  const fillRatio = isChan ? frac : 1 - frac;

  ctx.save();
  ctx.font = `800 18px ${FONT_UI}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const glyph = getSkillGlyph(cast.skillId, cast.iconRole, cast.skillKind);
  strokeText(ctx, glyph, x + 12, y + h / 2, '#ffffff', '#080f18', 4);

  const bx = x + 28;
  const bw = w - 28;
  ctx.fillStyle = 'rgba(11, 20, 33, 0.96)';
  ctx.beginPath();
  ctx.roundRect(bx, y, bw, h, 2);
  ctx.fill();

  const fw = Math.round(bw * fillRatio);
  if (fw > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(bx, y, bw, h, 2);
    ctx.clip();
    if (isChan) {
      drawStripedRect(ctx, bx, y, fw, h, fillCol, 'rgba(255,255,255,0.16)');
    } else {
      ctx.fillStyle = fillCol;
      ctx.fillRect(bx, y, fw, h);
    }
    ctx.fillStyle = edgeCol;
    ctx.fillRect(bx, y + h - 3, fw, 3);
    ctx.restore();
  }

  ctx.strokeStyle = '#080f19';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(bx + 0.5, y + 0.5, bw - 1, h - 1, 2);
  ctx.stroke();

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = `800 12px ${FONT_UI}`;
  strokeText(ctx, cast.name, bx + 7, y + h / 2 - 0.5, '#ffffff', '#080f18', 3, bw - 62);

  ctx.textAlign = 'right';
  ctx.font = `900 13px ${FONT_MONO}`;
  strokeText(ctx, `${cast.remSec.toFixed(1)}s`, bx + bw - 7, y + h / 2 - 0.5, '#ffffff', '#080f18', 3);
  ctx.restore();
}

function getActiveCastDisplay(
  auth: UnitObservation,
  authObs: Observation,
  tuning: Readonly<TuningConfig>,
  subTickAlpha: number,
  paused: boolean
): ActiveCastDisplay | null {
  const smooth = !paused ? Math.max(0, Math.min(0.999, subTickAlpha)) : 0;
  const fg = auth.actions.foreground;
  if (fg && (fg.phase === 'cast' || fg.phase === 'channel')) {
    const tl = computeActionTimeline(fg, authObs.tick, tuning, authObs.deliveries);
    if (!tl.isRecovering) {
      const total = Math.max(1, fg.totalTicks ?? 10);
      const remTicks =
        tl.phaseRemainingTicks !== null
          ? Math.max(0, tl.phaseRemainingTicks - smooth)
          : Math.max(0, total - (fg.elapsedTicks + smooth));
      return {
        iconRole: auth.role,
        skillId: fg.skillId,
        skillKind: tuning.skills[fg.skillId]?.kind,
        name: fg.displayName,
        kind: fg.phase === 'channel' ? 'CHAN' : 'CAST',
        remSec: remTicks / 10,
        durSec: total / 10,
      };
    }
  }

  const aura = auth.actions.aura;
  if (aura) {
    const total = Math.max(1, aura.totalTicks ?? 60);
    const remTicks =
      aura.totalTicks !== null ? Math.max(0, aura.totalTicks - (aura.elapsedTicks + smooth)) : total;
    return {
      iconRole: auth.role,
      skillId: aura.skillId,
      skillKind: tuning.skills[aura.skillId]?.kind,
      name: aura.displayName,
      kind: 'CHAN',
      remSec: remTicks / 10,
      durSec: total / 10,
    };
  }

  return null;
}

function getIncomingDanger(
  auth: UnitObservation,
  authObs: Observation,
  authById: ReadonlyMap<string, UnitObservation>,
  tuning: Readonly<TuningConfig>
): IncomingDanger | null {
  if (auth.team !== 'ally' || auth.threatenedBy.length === 0) return null;

  let best: IncomingDanger | null = null;
  for (const threatId of auth.threatenedBy) {
    const enemy = authById.get(threatId);
    if (!enemy) continue;
    const fg = enemy.actions.foreground;
    if (fg && (fg.phase === 'cast' || fg.phase === 'channel')) {
      const tl = computeActionTimeline(fg, authObs.tick, tuning, authObs.deliveries);
      if (tl.nextImpactTick !== null && tl.remainingImpactCount > 0) {
        const etaSec = Math.max(0, tl.nextImpactTick - authObs.tick) / 10;
        const shortName =
          fg.skillId === 'sentinel_cleave'
            ? 'CLEAVE'
            : fg.skillId === 'sentinel_slam'
              ? 'SLAM'
              : fg.skillId === 'hound_dash'
                ? 'DASH'
                : fg.skillId.startsWith('mortar')
                  ? 'BOMB'
                  : fg.displayName.slice(0, 8).toUpperCase();
        const lethal = auth.resources.hp <= auth.resources.maxHp * 0.35 || etaSec <= 0.8;
        if (!best || etaSec < best.etaSec) {
          best = { name: shortName, etaSec, lethal };
        }
      }
    }
  }

  // Fallback to active deliveries targeting this unit's threat sources
  if (!best) {
    for (const d of authObs.deliveries) {
      if (d.team !== 'enemy') continue;
      if (!auth.threatenedBy.includes(d.actorId)) continue;
      const etaSec = Math.max(0, d.impactTick - authObs.tick) / 10;
      const shortName = d.type === 'arc' ? 'BOMB' : 'INCOMING';
      const lethal = auth.resources.hp <= auth.resources.maxHp * 0.35 || etaSec <= 0.8;
      if (!best || etaSec < best.etaSec) {
        best = { name: shortName, etaSec, lethal };
      }
    }
  }

  return best ?? { name: 'DANGER', etaSec: 0, lethal: auth.resources.hp <= auth.resources.maxHp * 0.35 };
}

/**
 * Shared Retained Canvas2D Frameless Medallion Engine (Approved Hybrid Option 4A).
 * Renders identically across 3D WebGL and 2D Tactical modes:
 * - Zero enclosing frame, transparent pop-out portraits with cached 2px rims
 * - Unified attenuation: selected (1.00x) + single hovered (1.25x bump on Z-top 1000) + calm translucent horizontal bars
 * - All active allied & enemy cast/channel bars and emergency badges at 100% alpha
 * - Sub-linear zoom scaling so zoomed-out medallions never swallow neighbors
 * - Reverse draw-order hit-testing (highest click priority; completely locked during skill aiming)
 */
export class MedallionOverlay {
  private readonly unitFocusW = new Map<string, number>();
  private drawnHits: MedallionHit[] = [];
  private drawnClusters: ClusterHit[] = [];
  private registeredListener: (() => void) | null = null;

  constructor(onPortraitLoaded?: () => void) {
    ensurePortraitsLoaded();
    if (onPortraitLoaded) {
      this.registeredListener = onPortraitLoaded;
      loadListeners.add(onPortraitLoaded);
    }
  }

  dispose(): void {
    if (this.registeredListener) {
      loadListeners.delete(this.registeredListener);
      this.registeredListener = null;
    }
    this.unitFocusW.clear();
    this.drawnHits = [];
    this.drawnClusters = [];
  }

  getDrawnHits(): ReadonlyArray<MedallionHit> {
    return this.drawnHits;
  }

  /**
   * Reverse draw-order medallion hit test (highest Z-order wins).
   * Returns null when aiming a skill (Skill Targeting Lock).
   */
  hitTestMedallion(x: number, y: number, targetingActive: boolean): MedallionHit | null {
    if (targetingActive) return null;
    for (let i = this.drawnHits.length - 1; i >= 0; i--) {
      const h = this.drawnHits[i];
      if (x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h) {
        return h;
      }
    }
    return null;
  }

  hitTestCluster(x: number, y: number, targetingActive: boolean): ClusterHit | null {
    if (targetingActive) return null;
    for (let i = this.drawnClusters.length - 1; i >= 0; i--) {
      const cl = this.drawnClusters[i];
      if (x >= cl.x && x <= cl.x + cl.w && y >= cl.y && y <= cl.y + cl.h) {
        return cl;
      }
    }
    return null;
  }

  render(input: MedallionRenderInput): void {
    const {
      ctx,
      obs,
      authObs,
      tuning,
      projections,
      selectedActorId,
      inspectedUnitId,
      hoveredUnitId,
      targetingActive,
      cameraDistanceM,
      dtMs,
      subTickAlpha,
      paused,
    } = input;

    if (input.onPortraitLoaded && !this.registeredListener) {
      this.registeredListener = input.onPortraitLoaded;
      loadListeners.add(input.onPortraitLoaded);
    }

    const reducedMotion = prefersReducedMotion();
    const clampedDt = Math.max(0, Math.min(120, Number.isFinite(dtMs) ? dtMs : 16));
    const damp = reducedMotion ? 1 : 1 - Math.exp(-clampedDt / 60);

    const authById = new Map<string, UnitObservation>();
    for (const u of authObs.units) authById.set(u.id, u);
    const allies = authObs.units.filter((u) => u.team === 'ally');
    const living = obs.units.filter((u) => u.alive);

    // Sub-linear zoom scaling: contracts gently when zoomed out, caps cleanly when zoomed in
    const zoomScale = Math.max(0.58, Math.min(1.05, Math.pow(22 / Math.max(8, cameraDistanceM), 0.55)));

    // Crowd clustering activates only in large battles (>10 living units)
    const isLargeBattle = living.length > 10;
    const clusters: Array<{
      id: string;
      faction: 'ally' | 'enemy';
      members: UnitObservation[];
      hpRatio: number;
      sx: number;
      sy: number;
    }> = [];
    const renderUnits: UnitObservation[] = [];

    if (isLargeBattle) {
      const buckets = new Map<string, UnitObservation[]>();
      for (const u of living) {
        const auth = authById.get(u.id) ?? u;
        const hasPortrait = getUnitPortraitBase(u) !== null;
        const isBroken = auth.statuses.some((s) => s.id === 'broken');
        const hasCast = getActiveCastDisplay(auth, authObs, tuning, subTickAlpha, paused) !== null;
        const important =
          u.team === 'ally' ||
          hasPortrait ||
          isBroken ||
          hasCast ||
          u.id === selectedActorId ||
          u.id === inspectedUnitId;
        if (important) {
          renderUnits.push(u);
          continue;
        }
        const key = `${u.team}_${Math.floor(u.body.x / 4000)}_${Math.floor(u.body.z / 4000)}`;
        const list = buckets.get(key) ?? [];
        list.push(u);
        buckets.set(key, list);
      }
      for (const [key, members] of buckets.entries()) {
        if (members.length >= 4) {
          let sx = 0;
          let sy = 0;
          let visCount = 0;
          let hp = 0;
          let maxHp = 0;
          for (const m of members) {
            const pr = projections.get(m.id);
            if (pr && pr.visible) {
              sx += pr.top.x;
              sy += pr.top.y;
              visCount++;
            }
            hp += m.resources.hp;
            maxHp += m.resources.maxHp;
          }
          if (visCount > 0) {
            clusters.push({
              id: `cl_${key}`,
              faction: members[0].team,
              members,
              hpRatio: hp / Math.max(1, maxHp),
              sx: sx / visCount,
              sy: sy / visCount,
            });
          }
        } else {
          for (const m of members) renderUnits.push(m);
        }
      }
    } else {
      for (const u of living) renderUnits.push(u);
    }

    // 1. Render cluster badges (large encounters only)
    this.drawnClusters = [];
    for (const cl of clusters) {
      const w = 52;
      const h = 22;
      const rx = Math.round(cl.sx - w / 2);
      const ry = Math.round(cl.sy - h - 4);
      const col = cl.faction === 'enemy' ? '#e87572' : '#79bba0';
      ctx.save();
      ctx.fillStyle = 'rgba(12, 21, 34, 0.86)';
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.roundRect(rx, ry, w, h, 3);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#f5f8ff';
      ctx.font = `800 10px ${FONT_MONO}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(`${cl.faction === 'enemy' ? '◆' : '◇'} ×${cl.members.length}`, rx + w / 2, ry + 11);
      drawGaugeBox(
        ctx,
        rx + 5,
        ry + 14,
        w - 10,
        5,
        cl.hpRatio,
        cl.faction === 'enemy' ? '#f0545e' : '#42d37d'
      );
      ctx.restore();
      this.drawnClusters.push({
        id: cl.id,
        faction: cl.faction,
        memberIds: cl.members.map((m) => m.id),
        x: rx,
        y: ry,
        w,
        h,
      });
    }

    // 2. Build Z-sorted medallion draw list (0px anchor shift, unified attenuation)
    interface DrawEntry {
      u: UnitObservation;
      auth: UnitObservation;
      sx: number;
      sy: number;
      isSel: boolean;
      isHov: boolean;
      isBroken: boolean;
      isBoss: boolean;
      slot: number | null;
      portraitBase: string | null;
      activeCast: ActiveCastDisplay | null;
      incoming: IncomingDanger | null;
      scale: number;
      alpha: number;
      detailAlpha: number;
      zScore: number;
    }

    const activeHoverId = targetingActive ? null : hoveredUnitId;
    const drawList: DrawEntry[] = [];

    for (const u of renderUnits) {
      const proj = projections.get(u.id);
      if (!proj || !proj.visible) continue;
      const auth = authById.get(u.id) ?? u;
      const isSel = u.id === selectedActorId && u.team === 'ally';
      const isHov = u.id === activeHoverId;
      const isBroken =
        auth.statuses.some((s) => s.id === 'broken') ||
        auth.resources.break >= Math.max(1, auth.resources.maxBreak);
      const isBoss =
        u.unit === 'sentinel' || u.role === 'sentinel' || u.role === 'boss' || u.role === 'juggernaut';
      const slot = getAllySlotNumber(u, allies);
      const portraitBase = getUnitPortraitBase(u);
      const activeCast = getActiveCastDisplay(auth, authObs, tuning, subTickAlpha, paused);
      const incoming = getIncomingDanger(auth, authObs, authById, tuning);

      // Strict unified attenuation: full bar ONLY for Selected player or Single Hovered unit!
      const targetW = isSel || isHov ? 1.0 : 0.0;
      const prevW = this.unitFocusW.has(u.id) ? this.unitFocusW.get(u.id)! : targetW;
      const w = Math.abs(targetW - prevW) < 0.004 ? targetW : prevW + (targetW - prevW) * damp;
      this.unitFocusW.set(u.id, w);

      const minScale = u.team === 'ally' ? 0.64 : 0.6;
      const maxScale = isSel ? 1.0 : minScale * 1.25; // exact 1.25x hover bump!
      const minAlpha = u.team === 'ally' ? 0.54 : 0.46;
      const baseUnitScale = minScale + (maxScale - minScale) * w;
      const scale = Number((baseUnitScale * zoomScale).toFixed(3));
      const alpha = minAlpha + (1.0 - minAlpha) * w;
      const detailAlpha = smoothstep((w - 0.42) / 0.36);

      // Z-order: Single Mouse-Overed (1000) > Selected Player (950) > Resting Allies > Resting Enemies
      let zScore = (u.team === 'ally' ? 250 : 120) - proj.depth * 0.5;
      if (isSel) zScore = 950;
      if (isHov) zScore = 1000;

      const sx = Math.round(proj.top.x);
      const sy = Math.round(proj.top.y - 36 * zoomScale);

      drawList.push({
        u,
        auth,
        sx,
        sy,
        isSel,
        isHov,
        isBroken,
        isBoss,
        slot,
        portraitBase,
        activeCast,
        incoming,
        scale,
        alpha,
        detailAlpha,
        zScore,
      });
    }

    drawList.sort((a, b) => a.zScore - b.zScore);

    // 3. Paint frameless medallions & record reverse-order hitboxes
    this.drawnHits = [];
    for (const d of drawList) {
      const {
        auth,
        sx,
        sy,
        isSel,
        isHov,
        isBroken,
        isBoss,
        slot,
        portraitBase,
        activeCast,
        incoming,
        scale,
        alpha,
        detailAlpha,
        zScore,
      } = d;
      const brRatio = Math.max(0, Math.min(1, auth.resources.break / Math.max(1, auth.resources.maxBreak)));
      const brFlash = brRatio >= 0.8 && brRatio < 1.0 && !isBroken;
      const hasPortrait = portraitBase !== null;
      const bodyW = hasPortrait ? 244 : 186;
      const bodyH = 80;
      const barX = hasPortrait ? 84 : 26;
      const barW = 160;
      const ox = Math.round(sx - (bodyW / 2) * scale);
      const oy = Math.round(sy - bodyH * scale);
      const isLensHot = isHov && !isSel;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(ox, oy);
      ctx.scale(scale, scale);

      // 3a. Emergency alert / BROKEN badge + elevation / v6 status badges above name — ALWAYS 100% ALPHA!
      ctx.textBaseline = 'alphabetic';
      let badgeCursorX = barX;
      if (incoming) {
        ctx.save();
        ctx.globalAlpha = 1.0;
        ctx.font = `900 12px ${FONT_MONO}`;
        ctx.textAlign = 'left';
        const warnTxt =
          incoming.etaSec > 0 ? `⚠ ${incoming.name} ${incoming.etaSec.toFixed(1)}s` : `⚠ ${incoming.name}`;
        const tw = ctx.measureText(warnTxt).width + 10;
        ctx.fillStyle = incoming.lethal ? '#ff203b' : '#e03b4d';
        ctx.beginPath();
        ctx.roundRect(badgeCursorX, -6, tw, 17, 3);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.fillText(warnTxt, badgeCursorX + 5, 7);
        badgeCursorX += tw + 4;
        ctx.restore();
      } else if (isBroken) {
        ctx.save();
        ctx.globalAlpha = 1.0;
        ctx.fillStyle = '#d92042';
        ctx.beginPath();
        ctx.roundRect(badgeCursorX, -6, 62, 17, 3);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = `900 11px ${FONT_MONO}`;
        ctx.textAlign = 'center';
        ctx.fillText('BROKEN', badgeCursorX + 31, 7);
        badgeCursorX += 66;
        ctx.restore();
      }

      // Elevation badge (+X.Xm) when on high ground / platform
      const elevMm = auth.elevationMm ?? 0;
      if (elevMm > 0) {
        ctx.save();
        ctx.globalAlpha = 1.0;
        ctx.font = `900 10px ${FONT_MONO}`;
        const elevTxt = `+${(elevMm / 1000).toFixed(1)}m`;
        const ew = Math.ceil(ctx.measureText(elevTxt).width + 8);
        ctx.fillStyle = 'rgba(20, 62, 94, 0.94)';
        ctx.strokeStyle = '#7fd4ff';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(badgeCursorX, -5, ew, 15, 3);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#d6f5ff';
        ctx.textAlign = 'left';
        ctx.fillText(elevTxt, badgeCursorX + 4, 6);
        badgeCursorX += ew + 4;
        ctx.restore();
      }

      // Compact v6 status micro-pills (haste, fortify, empower, slow, weaken, marked, vulnerable)
      if (authObs.schemaVersion === 6) {
        const seenSt = new Set<string>();
        for (const st of auth.statuses) {
          if (st.id === 'broken' || seenSt.has(st.id)) continue;
          const meta = STATUS_BADGE_META[st.id];
          if (!meta) continue;
          seenSt.add(st.id);
          ctx.save();
          ctx.globalAlpha = 1.0;
          ctx.font = `900 9.5px ${FONT_MONO}`;
          const tw = Math.ceil(ctx.measureText(meta.label).width + 7);
          if (badgeCursorX + tw <= barX + barW + 18) {
            ctx.fillStyle = meta.bg;
            ctx.beginPath();
            ctx.roundRect(badgeCursorX, -5, tw, 15, 3);
            ctx.fill();
            ctx.fillStyle = meta.fg;
            ctx.textAlign = 'left';
            ctx.fillText(meta.label, badgeCursorX + 3.5, 6);
            badgeCursorX += tw + 3;
          }
          ctx.restore();
        }
      }

      // 3b. Transparent Pop-Out Portrait (80×80) + bottom-left Ø22 role circle
      if (hasPortrait && portraitBase) {
        const useAction = activeCast !== null;
        const key = useAction ? `${portraitBase}_action` : portraitBase;
        const baked = getRimmedPortrait(key, 80, auth.resources.hp <= 0, isSel);
        if (baked) {
          const bpx = Math.round((80 - baked.drawW) / 2 - baked.pad);
          const bpy = Math.round(80 - baked.drawH - baked.pad);
          ctx.drawImage(baked.canvas, bpx, bpy);
        }
        if (isSel) {
          ctx.save();
          ctx.fillStyle = '#68e4ff';
          ctx.strokeStyle = '#07111c';
          ctx.lineWidth = 2;
          ctx.lineJoin = 'round';
          ctx.shadowColor = 'rgba(104, 228, 255, 0.9)';
          ctx.shadowBlur = 6;
          ctx.beginPath();
          ctx.moveTo(40, -2);
          ctx.lineTo(32, -12);
          ctx.lineTo(48, -12);
          ctx.closePath();
          ctx.stroke();
          ctx.fill();
          ctx.restore();
        }
        drawRoleCircle(ctx, 11, 69, 22, auth.role);
        if (isSel) {
          ctx.save();
          ctx.strokeStyle = '#68e4ff';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(11, 69, 12.2, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      } else {
        drawRoleCircle(ctx, 11, 50, 22, auth.role);
      }

      // 3c. Floating Stroked Name above bars
      ctx.save();
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.90)';
      ctx.shadowBlur = 3;
      ctx.shadowOffsetY = 2;
      const nameCol = isSel
        ? '#7ef0ff'
        : isBoss
          ? '#ffbd63'
          : auth.team === 'enemy'
            ? '#ffd1cb'
            : '#f5f8ff';
      const upperName = auth.displayName.toUpperCase();
      if (detailAlpha > 0.35) {
        ctx.globalAlpha = alpha * Math.min(1, detailAlpha * 1.15);
        ctx.font = `900 15px ${FONT_UI}`;
        const nameStr = isSel
          ? `▶ #${slot ?? 1} ${upperName}`
          : slot !== null
            ? `#${slot} ${upperName}`
            : upperName;
        strokeText(ctx, nameStr, barX, 30, nameCol, '#090f19', 4, barW - (auth.aegisCharges > 0 ? 44 : 0));
        if (auth.aegisCharges > 0) {
          ctx.textAlign = 'right';
          ctx.font = `900 13px ${FONT_MONO}`;
          strokeText(ctx, `♢ ×${auth.aegisCharges}`, barX + barW, 30, '#ffd966', '#090f19', 3.5);
        }
      } else if (slot !== null) {
        ctx.font = `900 15px ${FONT_MONO}`;
        strokeText(ctx, `#${slot}`, barX, 31, '#e8f4ff', '#090f19', 4);
      }
      ctx.restore();

      // 3d. Unified Horizontal Bar Stack (HP 28px green/red + cyan shield overlay + NRG 6px cyan + BRK 6px amber/flashing-red)
      const hpBarCol = auth.team === 'enemy' ? '#f0545e' : '#42d37d';
      const shieldHp = auth.shieldHp ?? 0;
      drawGaugeBox(ctx, barX, 36, barW, 28, auth.resources.hp / Math.max(1, auth.resources.maxHp), hpBarCol);
      if (shieldHp > 0) {
        const shRatio = Math.max(0, Math.min(1, shieldHp / Math.max(1, auth.resources.maxHp)));
        const shW = Math.max(4, Math.round((barW - 2) * shRatio));
        ctx.save();
        ctx.fillStyle = 'rgba(56, 230, 208, 0.88)';
        ctx.fillRect(barX + 1, 37, shW, 6);
        ctx.strokeStyle = '#9efbf0';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(barX + 0.5, 36.5, barW - 1, 27);
        ctx.restore();
      }
      if (detailAlpha > 0.15) {
        ctx.save();
        ctx.globalAlpha = alpha * detailAlpha;
        ctx.font = `800 15px ${FONT_MONO}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const hpBase =
          auth.resources.hp >= 1000 ? auth.resources.hp.toLocaleString('en-US') : String(auth.resources.hp);
        const hpTxt = shieldHp > 0 ? `${hpBase}+${shieldHp}` : hpBase;
        strokeText(ctx, hpTxt, barX + barW / 2, 50.5, shieldHp > 0 ? '#b4fff7' : '#ffffff', '#10141d', 3);
        ctx.restore();
      }

      drawGaugeBox(
        ctx,
        barX,
        66,
        barW,
        6,
        auth.resources.energy / Math.max(1, auth.resources.maxEnergy),
        '#48cbe8'
      );
      if (detailAlpha > 0.35) {
        ctx.save();
        ctx.globalAlpha = alpha * detailAlpha;
        drawMicroReadout(ctx, barX, 66, barW, 6, `NRG ${Math.round(auth.resources.energy)}`);
        ctx.restore();
      }

      drawGaugeBox(
        ctx,
        barX,
        74,
        barW,
        6,
        brRatio,
        isBroken ? '#d92042' : '#f3bd57',
        brFlash,
        reducedMotion
      );
      if (detailAlpha > 0.35) {
        ctx.save();
        ctx.globalAlpha = alpha * detailAlpha;
        drawMicroReadout(ctx, barX, 74, barW, 6, isBroken ? 'BROKEN' : `BRK ${Math.round(brRatio * 100)}%`);
        ctx.restore();
      }

      // 3e. Active Selection Highlight vs Subtle Hovered Rim
      if (isSel) {
        ctx.save();
        ctx.strokeStyle = '#68e4ff';
        ctx.lineWidth = 2;
        ctx.shadowColor = 'rgba(104, 228, 255, 0.75)';
        ctx.shadowBlur = 5;
        ctx.strokeRect(barX - 1, 35, barW + 2, 46);
        ctx.shadowBlur = 0;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        const x0 = barX - 2;
        const y0 = 34;
        const x1 = barX + barW + 2;
        const y1 = 82;
        const tk = 7;
        ctx.beginPath();
        ctx.moveTo(x0, y0 + tk);
        ctx.lineTo(x0, y0);
        ctx.lineTo(x0 + tk, y0);
        ctx.moveTo(x1 - tk, y0);
        ctx.lineTo(x1, y0);
        ctx.lineTo(x1, y0 + tk);
        ctx.moveTo(x0, y1 - tk);
        ctx.lineTo(x0, y1);
        ctx.lineTo(x0 + tk, y1);
        ctx.moveTo(x1 - tk, y1);
        ctx.lineTo(x1, y1);
        ctx.lineTo(x1, y1 - tk);
        ctx.stroke();
        ctx.restore();
      } else if (isLensHot) {
        ctx.save();
        ctx.strokeStyle = '#65e8ff';
        ctx.lineWidth = 1.6;
        ctx.strokeRect(barX - 0.5, 35.5, barW + 1, 45);
        ctx.restore();
      }

      // 3f. Frameless Cast/Channel Bar BELOW body (y=85) — ALWAYS 100% ALPHA!
      if (activeCast) {
        ctx.save();
        ctx.globalAlpha = 1.0;
        const castW = hasPortrait ? 244 : 216;
        const castX = hasPortrait ? 0 : Math.round((bodyW - castW) / 2);
        drawFramelessCastBar(ctx, castX, 85, castW, 24, activeCast, auth.team === 'enemy');
        ctx.restore();
      }

      ctx.restore();

      const hitW = Math.max(36, Math.round(bodyW * scale));
      const hitH = Math.max(32, Math.round(bodyH * scale));
      this.drawnHits.push({
        unitId: auth.id,
        x: ox,
        y: oy,
        w: hitW,
        h: hitH,
        zScore,
      });
    }
  }
}
