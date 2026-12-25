/**
 * Unified CSS-px collision-avoidance occupancy layout solver (§4.4).
 * Uses a single occupancy list across aim tooltip, enemy deadlines, allied telegraphs,
 * unit plates, taunt/terrain labels, decisive alerts, and routine combat text.
 *
 * Guarantees:
 * - Strict N-first 8-direction ring search (N, NE, E, SE, S, SW, W, NW) at extra radii 0..72 px
 * - Safe-area 8 px grid fallback ordered by (distSq, y, x)
 * - ZERO unsafe fallbacks ignoring disk exclusions or committing unchecked overlaps
 * - Exact painted outer bounds (including stroke half-width)
 */

export interface LayoutRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CircleExclusion {
  x: number;
  y: number;
  r: number;
}

export type LabelKind =
  | 'aim_tooltip'
  | 'aim_badge'
  | 'enemy_telegraph'
  | 'ally_telegraph'
  | 'unit_plate_priority'
  | 'unit_plate'
  | 'queue_badge'
  | 'ground_lock_badge'
  | 'taunt_label'
  | 'terrain_label'
  | 'decisive_text'
  | 'routine_float'
  | 'overflow_panel';

export type DangerContour =
  | { kind: 'circle'; cx: number; cy: number; r: number }
  | { kind: 'cone'; ox: number; oy: number; r: number; startAngle: number; endAngle: number }
  | { kind: 'capsule'; ax: number; ay: number; bx: number; by: number; r: number }
  | { kind: 'polyline'; points: Array<{ x: number; y: number }>; closed: boolean };

export interface OverflowEntry {
  kind: LabelKind;
  id: string;
  reason: string;
  summary?: string;
  color?: string;
}

export interface PlacedLabel extends LayoutRect {
  kind: LabelKind;
  id: string;
  anchorX: number;
  anchorY: number;
  displaced: boolean;
  strokePad: number;
}

export interface DomExclusion extends LayoutRect {
  id: string;
}

export interface RenderedProjectileSnapshot {
  id: number;
  type: 'direct' | 'arc';
  x: number;
  y: number;
  shadowX: number;
  shadowY: number;
  worldY: number;
}

export interface RenderedShockwaveSnapshot {
  eventId: number;
  projectileId: number | null;
  radiusPx: number;
  alpha: number;
}

export interface RenderedGroundLockSnapshot {
  id: string;
  x: number;
  y: number;
  occupied: boolean;
  hasBadge: boolean;
}

export interface LayoutSnapshot {
  mode: 'aiming' | 'paused' | 'live';
  viewMode?: '3d' | '2d';
  viewport: { width: number; height: number };
  safeBounds: LayoutRect;
  camera: { centerX: number; centerZ: number; pxPerMm: number };
  camera3d?: {
    viewMode: '3d' | '2d';
    projection: 'perspective' | 'orthographic' | 'transition';
    pitchDeg: number;
    fovDeg: number | null;
    zoom: number;
    focusMm: { x: number; z: number };
    position: { x: number; y: number; z: number };
    safeBounds: LayoutRect;
    arenaCorners: Array<{ x: number; y: number }>;
    transitionProgress: number;
    transitioning: boolean;
    fitted: boolean;
  };
  domExclusions: DomExclusion[];
  diskExclusions: CircleExclusion[];
  obstacleExclusions: LayoutRect[];
  dangerContours: DangerContour[];
  placed: PlacedLabel[];
  suppressed: Array<{ kind: LabelKind; id: string; reason: string }>;
  overflowList: OverflowEntry[];
  overflowRenderTarget?: 'none' | 'canvas' | 'dom';
  lastAimTooltipLines?: string[];
  aimInvalidTarget?: boolean;
  renderedProjectiles?: RenderedProjectileSnapshot[];
  renderedShockwaves?: RenderedShockwaveSnapshot[];
  renderedGroundLocks?: RenderedGroundLockSnapshot[];
  modelStatus?: Array<{
    unitId: string;
    model: string;
    loaded: boolean;
  }>;
  renderedObstacles?: Array<{
    id: string;
    destroyed: boolean;
    rubbleVisible: boolean;
    boundsMm: {
      minX: number;
      maxX: number;
      minZ: number;
      maxZ: number;
      height: number;
    };
  }>;
}

const VIEWPORT_MARGIN = 8;
const BOX_GAP = 4;
const CONTOUR_GAP = 3;
const ROUTINE_TELEGRAPH_GAP = 12;
const ANCHOR_START_OFFSET = 8;
const EXTRA_RADII = [0, 12, 24, 36, 48, 60, 72] as const;

// Canonical N-first 8-direction order (§4.4): N, NE, E, SE, S, SW, W, NW
const DIRS: ReadonlyArray<{ dx: number; dy: number }> = [
  { dx: 0, dy: -1 },
  { dx: 1, dy: -1 },
  { dx: 1, dy: 0 },
  { dx: 1, dy: 1 },
  { dx: 0, dy: 1 },
  { dx: -1, dy: 1 },
  { dx: -1, dy: 0 },
  { dx: -1, dy: -1 },
];

export function rectsOverlap(a: LayoutRect, b: LayoutRect, gap = 0): boolean {
  return (
    a.x < b.x + b.w + gap &&
    a.x + a.w + gap > b.x &&
    a.y < b.y + b.h + gap &&
    a.y + a.h + gap > b.y
  );
}

export function rectIntersectsCircle(rect: LayoutRect, circle: CircleExclusion, margin = 0): boolean {
  const cx = Math.max(rect.x, Math.min(circle.x, rect.x + rect.w));
  const cy = Math.max(rect.y, Math.min(circle.y, rect.y + rect.h));
  const dx = circle.x - cx;
  const dy = circle.y - cy;
  const rr = circle.r + margin;
  return dx * dx + dy * dy < rr * rr;
}

function distSqPointToRect(px: number, py: number, rect: LayoutRect): number {
  const cx = Math.max(rect.x, Math.min(px, rect.x + rect.w));
  const cy = Math.max(rect.y, Math.min(py, rect.y + rect.h));
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy;
}

function maxDistSqPointToRect(px: number, py: number, rect: LayoutRect): number {
  const dx = Math.max(Math.abs(px - rect.x), Math.abs(px - (rect.x + rect.w)));
  const dy = Math.max(Math.abs(py - rect.y), Math.abs(py - (rect.y + rect.h)));
  return dx * dx + dy * dy;
}

function distSqPointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) {
    const ex = px - ax;
    const ey = py - ay;
    return ex * ex + ey * ey;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  const ex = px - cx;
  const ey = py - cy;
  return ex * ex + ey * ey;
}

function segmentIntersectsRect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  rect: LayoutRect,
  pad = 0
): boolean {
  const minX = rect.x - pad;
  const maxX = rect.x + rect.w + pad;
  const minY = rect.y - pad;
  const maxY = rect.y + rect.h + pad;
  const dx = bx - ax;
  const dy = by - ay;
  let t0 = 0;
  let t1 = 1;

  if (Math.abs(dx) <= 1e-9) {
    if (ax < minX || ax > maxX) return false;
  } else {
    const tx1 = (minX - ax) / dx;
    const tx2 = (maxX - ax) / dx;
    t0 = Math.max(t0, Math.min(tx1, tx2));
    t1 = Math.min(t1, Math.max(tx1, tx2));
    if (t0 > t1) return false;
  }

  if (Math.abs(dy) <= 1e-9) {
    if (ay < minY || ay > maxY) return false;
  } else {
    const ty1 = (minY - ay) / dy;
    const ty2 = (maxY - ay) / dy;
    t0 = Math.max(t0, Math.min(ty1, ty2));
    t1 = Math.min(t1, Math.max(ty1, ty2));
    if (t0 > t1) return false;
  }

  return true;
}

function angleInArc(angle: number, startAngle: number, endAngle: number): boolean {
  const twoPi = Math.PI * 2;
  const span = Math.min(twoPi, Math.max(0, endAngle - startAngle));
  const diff = (((angle - startAngle) % twoPi) + twoPi) % twoPi;
  return diff <= span + 1e-9;
}

function pointInRect(px: number, py: number, rect: LayoutRect, pad = 0): boolean {
  return (
    px >= rect.x - pad &&
    px <= rect.x + rect.w + pad &&
    py >= rect.y - pad &&
    py <= rect.y + rect.h + pad
  );
}

/**
 * Exact analytic test: returns true if `rect` touches or crosses a danger contour's
 * perimeter stroke within `pad` CSS px. Allows placing well clear outside OR strictly
 * inside a large shape clear of the ring, while forbidding any boundary crossing.
 */
export function rectIntersectsContour(
  rect: LayoutRect,
  contour: DangerContour,
  pad = CONTOUR_GAP
): boolean {
  if (contour.kind === 'circle') {
    const outer = contour.r + pad;
    const inner = Math.max(0, contour.r - pad);
    const minD2 = distSqPointToRect(contour.cx, contour.cy, rect);
    if (minD2 > outer * outer) return false;
    const maxD2 = maxDistSqPointToRect(contour.cx, contour.cy, rect);
    return maxD2 >= inner * inner;
  }

  if (contour.kind === 'cone') {
    const { ox, oy, r, startAngle, endAngle } = contour;
    const x1 = ox + Math.cos(startAngle) * r;
    const y1 = oy + Math.sin(startAngle) * r;
    const x2 = ox + Math.cos(endAngle) * r;
    const y2 = oy + Math.sin(endAngle) * r;
    if (segmentIntersectsRect(ox, oy, x1, y1, rect, pad)) return true;
    if (segmentIntersectsRect(ox, oy, x2, y2, rect, pad)) return true;

    const outer = r + pad;
    const inner = Math.max(0, r - pad);
    const minD2 = distSqPointToRect(ox, oy, rect);
    if (minD2 > outer * outer) return false;
    const maxD2 = maxDistSqPointToRect(ox, oy, rect);
    if (maxD2 < inner * inner) return false;

    // Check cardinal extrema on the arc inside padded rect
    const cardinals = [0, Math.PI / 2, Math.PI, -Math.PI / 2];
    for (const ca of cardinals) {
      if (angleInArc(ca, startAngle, endAngle)) {
        const px = ox + Math.cos(ca) * r;
        const py = oy + Math.sin(ca) * r;
        if (pointInRect(px, py, rect, pad)) return true;
      }
    }

    // Check rect corners inside thickened arc annulus
    const corners: Array<[number, number]> = [
      [rect.x, rect.y],
      [rect.x + rect.w, rect.y],
      [rect.x, rect.y + rect.h],
      [rect.x + rect.w, rect.y + rect.h],
    ];
    for (const [cx, cy] of corners) {
      const d = Math.hypot(cx - ox, cy - oy);
      if (d >= inner && d <= outer && angleInArc(Math.atan2(cy - oy, cx - ox), startAngle, endAngle)) {
        return true;
      }
    }

    // Check intersections of the 4 rect edges against radii r, outer, inner
    const radii = inner > 0 ? [r, outer, inner] : [r, outer];
    const hEdges: Array<[number, number, number]> = [
      [rect.y, rect.x, rect.x + rect.w],
      [rect.y + rect.h, rect.x, rect.x + rect.w],
    ];
    for (const [ey, xMin, xMax] of hEdges) {
      const dy = ey - oy;
      for (const rad of radii) {
        const disc = rad * rad - dy * dy;
        if (disc < 0) continue;
        const sq = Math.sqrt(disc);
        for (const ix of [ox - sq, ox + sq]) {
          if (ix >= xMin && ix <= xMax && angleInArc(Math.atan2(dy, ix - ox), startAngle, endAngle)) {
            return true;
          }
        }
      }
    }
    const vEdges: Array<[number, number, number]> = [
      [rect.x, rect.y, rect.y + rect.h],
      [rect.x + rect.w, rect.y, rect.y + rect.h],
    ];
    for (const [ex, yMin, yMax] of vEdges) {
      const dx = ex - ox;
      for (const rad of radii) {
        const disc = rad * rad - dx * dx;
        if (disc < 0) continue;
        const sq = Math.sqrt(disc);
        for (const iy of [oy - sq, oy + sq]) {
          if (iy >= yMin && iy <= yMax && angleInArc(Math.atan2(iy - oy, dx), startAngle, endAngle)) {
            return true;
          }
        }
      }
    }
    return false;
  }

  if (contour.kind === 'polyline') {
    const pts = contour.points;
    if (pts.length < 2) return false;
    const segCount = contour.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < segCount; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      if (segmentIntersectsRect(a.x, a.y, b.x, b.y, rect, pad)) {
        return true;
      }
    }
    return false;
  }

  // Capsule contour: distance from rect to segment AB crosses [r - pad, r + pad]
  const { ax, ay, bx, by, r } = contour;
  const outer = r + pad;
  const inner = Math.max(0, r - pad);
  const corners: Array<[number, number]> = [
    [rect.x, rect.y],
    [rect.x + rect.w, rect.y],
    [rect.x, rect.y + rect.h],
    [rect.x + rect.w, rect.y + rect.h],
  ];
  let minD2: number;
  if (segmentIntersectsRect(ax, ay, bx, by, rect, 0)) {
    minD2 = 0;
  } else {
    minD2 = Math.min(
      distSqPointToRect(ax, ay, rect),
      distSqPointToRect(bx, by, rect),
      ...corners.map(([cx, cy]) => distSqPointToSegment(cx, cy, ax, ay, bx, by))
    );
  }
  if (minD2 > outer * outer) return false;
  const maxD2 = Math.max(...corners.map(([cx, cy]) => distSqPointToSegment(cx, cy, ax, ay, bx, by)));
  return maxD2 >= inner * inner;
}

export function rectCenterDistSq(rect: LayoutRect, ax: number, ay: number): number {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const dx = cx - ax;
  const dy = cy - ay;
  return dx * dx + dy * dy;
}

export const RESERVED_BANNER_LANE_PX = 32;
export const RESERVED_HINT_LANE_PX = 28;

/**
 * Compute unobstructed safe viewport bounds given measured DOM HUD rectangles.
 */
export function computeSafeBounds(
  width: number,
  height: number,
  domRects: ReadonlyArray<DomExclusion>
): LayoutRect {
  let left = VIEWPORT_MARGIN;
  let top = VIEWPORT_MARGIN;
  let right = width - VIEWPORT_MARGIN;
  let bottom = height - VIEWPORT_MARGIN;

  for (const r of domRects) {
    if (r.id === 'hud-top') {
      top = Math.max(top, r.y + r.h + 8);
    } else if (r.id === 'hud-bottom') {
      bottom = Math.min(bottom, r.y - 8);
    } else if (r.id === 'action-monitor') {
      right = Math.min(right, r.x - 8);
    } else if (r.id === 'autopause-banner') {
      if (r.y < height / 3) {
        top = Math.max(top, r.y + r.h + 6);
      }
    }
  }

  return {
    x: left,
    y: top,
    w: Math.max(180, right - left),
    h: Math.max(140, bottom - top),
  };
}

/**
 * Compute stable camera-fit safe bounds reserving top autopause banner and bottom aim-hint lanes
 * so the arena rulers and grid edges never jump or sit under transient banners/hints.
 */
export function computeArenaFitBounds(
  width: number,
  height: number,
  domRects: ReadonlyArray<DomExclusion>
): LayoutRect {
  let left = VIEWPORT_MARGIN;
  let top = VIEWPORT_MARGIN + RESERVED_BANNER_LANE_PX;
  let right = width - VIEWPORT_MARGIN;
  let bottom = height - VIEWPORT_MARGIN - RESERVED_HINT_LANE_PX;

  for (const r of domRects) {
    if (r.id === 'hud-top') {
      top = Math.max(top, r.y + r.h + 8 + RESERVED_BANNER_LANE_PX);
    } else if (r.id === 'hud-bottom') {
      bottom = Math.min(bottom, r.y - 8 - RESERVED_HINT_LANE_PX);
    } else if (r.id === 'action-monitor') {
      right = Math.min(right, r.x - 8);
    }
  }

  return {
    x: left,
    y: top,
    w: Math.max(180, right - left),
    h: Math.max(140, bottom - top),
  };
}

export class OccupancySolver {
  private readonly width: number;
  private readonly height: number;
  private readonly domExclusions: DomExclusion[];
  private readonly circleExclusions: CircleExclusion[];
  private readonly obstacleExclusions: LayoutRect[];
  private readonly dangerContours: DangerContour[];
  private readonly reservedTelegraphAndAim: LayoutRect[] = [];
  readonly placed: PlacedLabel[] = [];
  readonly suppressed: Array<{ kind: LabelKind; id: string; reason: string }> = [];
  readonly overflowList: OverflowEntry[] = [];

  constructor(
    width: number,
    height: number,
    domExclusions: ReadonlyArray<DomExclusion>,
    circleExclusions: ReadonlyArray<CircleExclusion>,
    obstacleExclusions: ReadonlyArray<LayoutRect> = [],
    dangerContours: ReadonlyArray<DangerContour> = []
  ) {
    this.width = width;
    this.height = height;
    this.domExclusions = domExclusions.map((r) => ({ ...r }));
    this.circleExclusions = circleExclusions.map((c) => ({ ...c }));
    this.obstacleExclusions = obstacleExclusions.map((o) => ({ ...o }));
    this.dangerContours = dangerContours.map((dc) => ({ ...dc }));
  }

  addDangerContour(contour: DangerContour): void {
    this.dangerContours.push({ ...contour });
  }

  private isInsideViewport(rect: LayoutRect): boolean {
    return (
      rect.x >= VIEWPORT_MARGIN &&
      rect.y >= VIEWPORT_MARGIN &&
      rect.x + rect.w <= this.width - VIEWPORT_MARGIN &&
      rect.y + rect.h <= this.height - VIEWPORT_MARGIN
    );
  }

  private isLegal(rect: LayoutRect, kind: LabelKind): boolean {
    if (!this.isInsideViewport(rect)) return false;

    for (const d of this.domExclusions) {
      if (rectsOverlap(rect, d, BOX_GAP)) return false;
    }

    for (const p of this.placed) {
      if (rectsOverlap(rect, p, BOX_GAP)) return false;
    }

    if (kind === 'routine_float') {
      for (const ta of this.reservedTelegraphAndAim) {
        if (rectsOverlap(rect, ta, ROUTINE_TELEGRAPH_GAP)) return false;
      }
    }

    for (const c of this.circleExclusions) {
      if (rectIntersectsCircle(rect, c, 0)) return false;
    }

    // Reserve ALL intact obstacle silhouettes across all modes
    for (const obsRect of this.obstacleExclusions) {
      if (rectsOverlap(rect, obsRect, BOX_GAP)) return false;
    }

    // Reserve active danger perimeter contours (circle/cone/capsule) — NEVER relaxed!
    for (const dc of this.dangerContours) {
      if (rectIntersectsContour(rect, dc, CONTOUR_GAP)) return false;
    }

    return true;
  }

  /**
   * Place a label according to §4.4:
   * - Starting 8px beyond anchor bounds, try N, NE, E, SE, S, SW, W, NW at extra radii 0..72px
   * - First legal placement wins
   * - Safe-area 8px grid fallback ordered by (distSq, y, x)
   * - ZERO unsafe fallbacks ignoring disks, obstacles, DOM exclusions, or danger contours.
   */
  place(opts: {
    kind: LabelKind;
    id: string;
    anchorX: number;
    anchorY: number;
    anchorRadius?: number;
    w: number;
    h: number;
    strokeWidth?: number;
    allowGridFallback?: boolean;
    recordOverflowOnFail?: boolean;
    summary?: string;
    color?: string;
  }): PlacedLabel | null {
    const {
      kind,
      id,
      anchorX,
      anchorY,
      anchorRadius = 0,
      w,
      h,
      strokeWidth = 0,
      allowGridFallback = kind !== 'routine_float',
      recordOverflowOnFail = kind !== 'routine_float' && kind !== 'terrain_label' && kind !== 'taunt_label',
      summary,
      color,
    } = opts;

    const strokePad = Math.ceil(strokeWidth / 2);
    const outerW = w + strokePad * 2;
    const outerH = h + strokePad * 2;

    // 1. Strict N-first 8-direction ring search at extra radii 0..72 px
    for (const extra of EXTRA_RADII) {
      const dist = anchorRadius + ANCHOR_START_OFFSET + extra;
      for (const dir of DIRS) {
        let rx: number;
        let ry: number;
        if (dir.dx === 0) {
          rx = anchorX - outerW / 2;
        } else if (dir.dx > 0) {
          rx = anchorX + dist;
        } else {
          rx = anchorX - dist - outerW;
        }
        if (dir.dy === 0) {
          ry = anchorY - outerH / 2;
        } else if (dir.dy > 0) {
          ry = anchorY + dist;
        } else {
          ry = anchorY - dist - outerH;
        }
        const cand: LayoutRect = { x: Math.round(rx), y: Math.round(ry), w: outerW, h: outerH };
        if (this.isLegal(cand, kind)) {
          return this.commit(
            cand,
            kind,
            id,
            anchorX,
            anchorY,
            extra > 0 || dir.dx !== 0 || dir.dy !== -1,
            strokePad
          );
        }
      }
    }

    // 2. Safe-area 8px grid fallback ordered by (distSq, y, x)
    if (allowGridFallback) {
      let best: LayoutRect | null = null;
      let bestDistSq = Infinity;
      const step = 8;
      const minX = VIEWPORT_MARGIN;
      const maxX = this.width - VIEWPORT_MARGIN - outerW;
      const minY = VIEWPORT_MARGIN;
      const maxY = this.height - VIEWPORT_MARGIN - outerH;
      for (let y = minY; y <= maxY; y += step) {
        for (let x = minX; x <= maxX; x += step) {
          const cand: LayoutRect = { x, y, w: outerW, h: outerH };
          if (!this.isLegal(cand, kind)) continue;
          const dSq = rectCenterDistSq(cand, anchorX, anchorY);
          if (
            dSq < bestDistSq ||
            (dSq === bestDistSq && best && (y < best.y || (y === best.y && x < best.x)))
          ) {
            bestDistSq = dSq;
            best = cand;
          }
        }
      }
      if (best) {
        return this.commit(best, kind, id, anchorX, anchorY, true, strokePad);
      }
    }

    if (recordOverflowOnFail) {
      this.overflowList.push({
        kind,
        id,
        reason: 'no_legal_space',
        ...(summary !== undefined ? { summary } : {}),
        ...(color !== undefined ? { color } : {}),
      });
    } else {
      this.suppressed.push({
        kind,
        id,
        reason: kind === 'routine_float' ? 'no_legal_space_or_near_telegraph' : 'no_legal_space',
      });
    }
    return null;
  }

  private commit(
    rect: LayoutRect,
    kind: LabelKind,
    id: string,
    anchorX: number,
    anchorY: number,
    displaced: boolean,
    strokePad: number
  ): PlacedLabel {
    const label: PlacedLabel = {
      ...rect,
      kind,
      id,
      anchorX,
      anchorY,
      displaced,
      strokePad,
    };
    this.placed.push(label);
    if (kind === 'aim_tooltip' || kind === 'enemy_telegraph' || kind === 'ally_telegraph') {
      this.reservedTelegraphAndAim.push({ x: rect.x, y: rect.y, w: rect.w, h: rect.h });
    }
    return label;
  }
}

/**
 * Edge priority for shared unordered unit pairs (§4.1):
 * skill > forcedAggro > taunt > focus > heal > aggro > auto
 * Returns higher number for higher priority so sorting ascending paints highest LAST.
 */
export function edgePriorityRank(kind: string): number {
  switch (kind) {
    case 'skill':
      return 6;
    case 'forcedAggro':
      return 5;
    case 'taunt':
      return 4;
    case 'focus':
      return 3;
    case 'heal':
      return 2;
    case 'aggro':
      return 1;
    case 'auto':
    default:
      return 0;
  }
}
