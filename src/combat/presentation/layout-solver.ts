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
  | 'enemy_telegraph'
  | 'ally_telegraph'
  | 'unit_plate_priority'
  | 'unit_plate'
  | 'taunt_label'
  | 'terrain_label'
  | 'decisive_text'
  | 'routine_float';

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

export interface LayoutSnapshot {
  mode: 'aiming' | 'paused' | 'live';
  viewport: { width: number; height: number };
  safeBounds: LayoutRect;
  domExclusions: DomExclusion[];
  diskExclusions: CircleExclusion[];
  placed: PlacedLabel[];
  suppressed: Array<{ kind: LabelKind; id: string; reason: string }>;
  overflowList: Array<{ kind: LabelKind; id: string; reason: string }>;
}

const VIEWPORT_MARGIN = 8;
const BOX_GAP = 4;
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

export function rectCenterDistSq(rect: LayoutRect, ax: number, ay: number): number {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const dx = cx - ax;
  const dy = cy - ay;
  return dx * dx + dy * dy;
}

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

export class OccupancySolver {
  private readonly width: number;
  private readonly height: number;
  private readonly domExclusions: DomExclusion[];
  private readonly circleExclusions: CircleExclusion[];
  private readonly obstacleExclusions: LayoutRect[];
  private readonly reservedTelegraphAndAim: LayoutRect[] = [];
  readonly placed: PlacedLabel[] = [];
  readonly suppressed: Array<{ kind: LabelKind; id: string; reason: string }> = [];
  readonly overflowList: Array<{ kind: LabelKind; id: string; reason: string }> = [];

  constructor(
    width: number,
    height: number,
    domExclusions: ReadonlyArray<DomExclusion>,
    circleExclusions: ReadonlyArray<CircleExclusion>,
    obstacleExclusions: ReadonlyArray<LayoutRect> = []
  ) {
    this.width = width;
    this.height = height;
    this.domExclusions = domExclusions.map((r) => ({ ...r }));
    this.circleExclusions = circleExclusions.map((c) => ({ ...c }));
    this.obstacleExclusions = obstacleExclusions.map((o) => ({ ...o }));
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

    // Reserve highlighted obstacle silhouettes (e.g. intersected wall/cover during aim)
    for (const obsRect of this.obstacleExclusions) {
      if (rectsOverlap(rect, obsRect, BOX_GAP)) return false;
    }

    return true;
  }

  /**
   * Place a label according to §4.4:
   * - Starting 8px beyond anchor bounds, try N, NE, E, SE, S, SW, W, NW at extra radii 0..72px
   * - First legal placement wins
   * - Safe-area 8px grid fallback ordered by (distSq, y, x)
   * - ZERO illegal fallbacks: if no legal spot exists, return null and record in overflowList (or suppressed for optional text).
   * - Stored rect coordinates are the EXACT painted outer bounds including strokePad.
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
          return this.commit(cand, kind, id, anchorX, anchorY, extra > 0 || dir.dx !== 0 || dir.dy !== -1, strokePad);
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
