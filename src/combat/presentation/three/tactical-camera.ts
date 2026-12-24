import * as THREE from 'three';
import { Vec2 } from '../../core';
import { ArenaDimensionsMm, toCombat, toThree } from '../combat-projection';
import { CameraInspection, ScreenPoint } from '../combat-view-interface';
import { computeArenaFitBounds, DomExclusion, LayoutRect } from '../layout-solver';

const LIVE_FOV_DEG = 42;
const NEAR_CLIP = 0.5;
const FAR_CLIP = 380;
const TRANSITION_DURATION_MS = 420;
const MIN_ZOOM = 0.75;
const MAX_ZOOM_RATIO = 1 / 0.9;

function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

interface ProjectionSolution {
  theta: number;
  k: number; // 1 = perspective, 0 = orthographic
  D: number;
  scale: number; // CSS px per world metre at reference depth D
  cx: number; // screen center X (CSS px)
  cy: number; // screen center Y (CSS px)
}

export class TacticalCamera {
  readonly camera: THREE.PerspectiveCamera;
  private width = 1280;
  private height = 720;
  private arena: ArenaDimensionsMm = { width: 24000, depth: 16000 };
  private envelopeHeightM = 4.0;
  private safeBounds: LayoutRect = { x: 8, y: 104, w: 982, h: 392 };

  // Pause transition state: 0 = live perspective, 1 = paused 90° orthographic
  private pausedTarget = true;
  private transitionProgress = 1;
  private transitionFrom = 1;
  private transitionElapsedMs = TRANSITION_DURATION_MS;
  private transitioning = false;

  // User pan/zoom relative to fitted framing
  private zoom = 1.0;
  private panPxX = 0; // screen-space pan offset in CSS px (positive shifts camera right / world left)
  private panPxY = 0; // screen-space pan offset in CSS px (positive shifts camera down / world up)

  private fitted = false;
  private lastSolution: ProjectionSolution = {
    theta: Math.PI / 2,
    k: 0,
    D: 40,
    scale: 25,
    cx: 500,
    cy: 300,
  };

  constructor() {
    this.camera = new THREE.PerspectiveCamera(LIVE_FOV_DEG, 16 / 9, NEAR_CLIP, FAR_CLIP);
    this.camera.matrixAutoUpdate = false;
    this.applyCameraMatrix();
  }

  setViewport(width: number, height: number): void {
    this.width = Math.max(320, Math.floor(width));
    this.height = Math.max(240, Math.floor(height));
    this.camera.aspect = this.width / this.height;
    this.clampPanAndZoom();
    this.applyCameraMatrix();
  }

  setEnvelopeHeight(heightM: number): void {
    const clamped = Math.max(2.6, Math.min(12, Number.isFinite(heightM) ? heightM : 4.0));
    if (Math.abs(clamped - this.envelopeHeightM) > 0.05) {
      this.envelopeHeightM = clamped;
      this.clampPanAndZoom();
      this.applyCameraMatrix();
    }
  }

  fitArena(
    widthMm: number,
    depthMm: number,
    domExclusions?: ReadonlyArray<DomExclusion>
  ): void {
    this.arena = {
      width: Math.max(1000, widthMm),
      depth: Math.max(1000, depthMm),
    };
    this.safeBounds =
      domExclusions && domExclusions.length > 0
        ? computeArenaFitBounds(this.width, this.height, domExclusions)
        : {
            x: 8,
            y: 104,
            w: Math.max(240, this.width - 304),
            h: Math.max(180, this.height - 312),
          };
    this.zoom = 1.0;
    this.panPxX = 0;
    this.panPxY = 0;
    this.transitionProgress = this.pausedTarget ? 1 : 0;
    this.transitionFrom = this.transitionProgress;
    this.transitionElapsedMs = TRANSITION_DURATION_MS;
    this.transitioning = false;
    this.fitted = true;
    this.applyCameraMatrix();
  }

  updateSafeBounds(domExclusions?: ReadonlyArray<DomExclusion>): void {
    if (!domExclusions || domExclusions.length === 0) return;
    this.safeBounds = computeArenaFitBounds(this.width, this.height, domExclusions);
    this.clampPanAndZoom();
    this.applyCameraMatrix();
  }

  private prefersReducedMotion(): boolean {
    try {
      return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    } catch {
      return false;
    }
  }

  setPaused(paused: boolean, snap = false): void {
    const target = paused ? 1 : 0;
    if (snap || this.prefersReducedMotion()) {
      this.pausedTarget = paused;
      this.transitionProgress = target;
      this.transitionFrom = target;
      this.transitionElapsedMs = TRANSITION_DURATION_MS;
      this.transitioning = false;
      this.clampPanAndZoom();
      this.applyCameraMatrix();
      return;
    }
    if (this.pausedTarget === paused && !this.transitioning && this.transitionProgress === target) {
      return;
    }
    this.pausedTarget = paused;
    this.transitionFrom = this.transitionProgress;
    this.transitionElapsedMs = 0;
    this.transitioning = Math.abs(target - this.transitionFrom) > 1e-4;
    if (!this.transitioning) {
      this.transitionProgress = target;
    }
    this.clampPanAndZoom();
    this.applyCameraMatrix();
  }

  snapCamera(): void {
    const target = this.pausedTarget ? 1 : 0;
    this.transitionProgress = target;
    this.transitionFrom = target;
    this.transitionElapsedMs = TRANSITION_DURATION_MS;
    this.transitioning = false;
    this.clampPanAndZoom();
    this.applyCameraMatrix();
  }

  update(dtMs: number): boolean {
    if (!this.transitioning) return false;
    const clampedDt = Math.max(0, Math.min(250, Number.isFinite(dtMs) ? dtMs : 0));
    this.transitionElapsedMs += clampedDt;
    const rawT = Math.min(1, this.transitionElapsedMs / TRANSITION_DURATION_MS);
    const eased = smoothstep(rawT);
    const target = this.pausedTarget ? 1 : 0;
    this.transitionProgress = this.transitionFrom + (target - this.transitionFrom) * eased;
    if (rawT >= 1) {
      this.transitionProgress = target;
      this.transitionFrom = target;
      this.transitioning = false;
    }
    this.clampPanAndZoom();
    this.applyCameraMatrix();
    return true;
  }

  isTransitioning(): boolean {
    return this.transitioning;
  }

  getTransitionProgress(): number {
    return this.transitionProgress;
  }

  getArenaDimensions(): ArenaDimensionsMm {
    return this.arena;
  }

  private getLivePitchRad(): number {
    const deg = this.height < 780 ? 14 : 17.5;
    return (deg * Math.PI) / 180;
  }

  private getEnvelopeCorners(): Array<{ x: number; y: number; z: number }> {
    const hw = this.arena.width / 2000;
    const hd = this.arena.depth / 2000;
    const eh = this.envelopeHeightM;
    return [
      { x: -hw, y: 0, z: -hd },
      { x: hw, y: 0, z: -hd },
      { x: hw, y: 0, z: hd },
      { x: -hw, y: 0, z: hd },
      { x: -hw, y: eh, z: -hd },
      { x: hw, y: eh, z: -hd },
      { x: hw, y: eh, z: hd },
      { x: -hw, y: eh, z: hd },
    ];
  }

  /**
   * Solve the fitted base projection (zoom=1, pan=0) for eased progress `p` in [0, 1].
   * Exact 42° FOV perspective at p=0; exact 90° orthographic at p=1; continuous denominator D - k*q in between.
   */
  private solveBaseProjection(p: number): ProjectionSolution {
    const thetaLive = this.getLivePitchRad();
    const theta = thetaLive + (Math.PI / 2 - thetaLive) * p;
    const k = 1 - p;

    const S = this.safeBounds;
    const a = Math.max(80, 0.45 * S.w);
    const b = Math.max(60, 0.45 * S.h);
    const safeCx = S.x + S.w / 2;
    const safeCy = S.y + S.h / 2;

    const halfW = this.arena.width / 2000;
    const halfD = this.arena.depth / 2000;
    const f = this.height / (2 * Math.tan(((LIVE_FOV_DEG * Math.PI) / 180) / 2));

    const orthoScale = Math.min((0.9 * S.w) / (halfW * 2), (0.9 * S.h) / (halfD * 2));
    const corners = this.getEnvelopeCorners();
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);

    // Solve exact minimum distance D continuously across k in [0, 1] such that all 8 envelope corners
    // project inside ±a horizontally and ±b vertically with no jump at k -> 0!
    // At live k=1 (42° FOV), this solves the exact perspective envelope (~34.2m on laptop 1280×720).
    let D = 12;
    for (const c of corners) {
      const q = c.z * cosT + c.y * sinT;
      const v = c.z * sinT - c.y * cosT;
      const minClipD = k * q + NEAR_CLIP + 0.5;
      const reqX = k * q + (f * Math.abs(c.x)) / a;
      const reqY = k * q + (f * Math.abs(v)) / b;
      D = Math.max(D, minClipD, reqX, reqY);
    }

    if (k <= 1e-6) {
      return {
        theta: Math.PI / 2,
        k: 0,
        D,
        scale: orthoScale,
        cx: safeCx,
        cy: safeCy,
      };
    }

    // For perspective/transition, smoothly blend reference scale f/D -> orthoScale
    // while keeping exact f/D at k=1 (FOV 42°) and exact orthoScale at k=0!
    const perspScale = f / D;
    let scale = perspScale;
    if (k < 1) {
      // Ensure projected envelope still fits within ±a and ±b across the entire transition
      let maxScaleForFit = Infinity;
      for (const c of corners) {
        const q = c.z * cosT + c.y * sinT;
        const v = c.z * sinT - c.y * cosT;
        const wClip = (D - k * q) / D;
        if (wClip <= 0.05) continue;
        if (Math.abs(c.x) > 1e-4) {
          maxScaleForFit = Math.min(maxScaleForFit, (a * wClip) / Math.abs(c.x));
        }
        if (Math.abs(v) > 1e-4) {
          maxScaleForFit = Math.min(maxScaleForFit, (b * wClip) / Math.abs(v));
        }
      }
      const blended = perspScale * k + orthoScale * (1 - k);
      scale = Math.min(blended, maxScaleForFit);
    }

    // Live vertical composition offset: align nearest arena ground edge toward bottom of padded safe area
    // so Tokyo Tower, Shiba Park & skyline shine cleanly above the battlefield, removing offset smoothly as p -> 1.
    let cy = safeCy;
    if (k > 1e-4) {
      let minProjY = Infinity;
      let maxProjY = -Infinity;
      for (const c of corners) {
        const q = c.z * cosT + c.y * sinT;
        const v = c.z * sinT - c.y * cosT;
        const wClip = (D - k * q) / D;
        const py = safeCy + (scale * v) / wClip;
        minProjY = Math.min(minProjY, py);
        maxProjY = Math.max(maxProjY, py);
      }
      const padBottom = S.y + 0.95 * S.h;
      const padTop = S.y + 0.05 * S.h;
      const slackDown = Math.max(0, padBottom - maxProjY);
      const maxShiftAllowed = Math.max(0, padBottom - maxProjY);
      // Keep top of 4m envelope comfortably inside top safe padding
      const safeShift = Math.min(slackDown, maxShiftAllowed, Math.max(0, padBottom - maxProjY));
      if (minProjY + safeShift >= padTop) {
        cy = safeCy + safeShift * k;
      }
    }

    return {
      theta,
      k,
      D,
      scale,
      cx: safeCx,
      cy,
    };
  }

  private projectEnvelopeBounds(
    base: ProjectionSolution,
    zoom: number,
    panPxX: number,
    panPxY: number
  ): { minX: number; maxX: number; minY: number; maxY: number } {
    const cosT = Math.cos(base.theta);
    const sinT = Math.sin(base.theta);
    const s = base.scale * zoom;
    const cx = base.cx - panPxX;
    const cy = base.cy - panPxY;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const c of this.getEnvelopeCorners()) {
      const q = c.z * cosT + c.y * sinT;
      const v = c.z * sinT - c.y * cosT;
      const wClip = (base.D - base.k * q) / base.D;
      const sx = cx + (s * c.x) / wClip;
      const sy = cy + (s * v) / wClip;
      if (sx < minX) minX = sx;
      if (sx > maxX) maxX = sx;
      if (sy < minY) minY = sy;
      if (sy > maxY) maxY = sy;
    }
    return { minX, maxX, minY, maxY };
  }

  private clampPanAndZoom(): void {
    const base = this.solveBaseProjection(this.transitionProgress);
    const S = this.safeBounds;

    // Determine maximum zoom where projected envelope still fits inside safeBounds width & height
    const unitBounds = this.projectEnvelopeBounds(base, 1, 0, 0);
    const spanX = Math.max(1, unitBounds.maxX - unitBounds.minX);
    const spanY = Math.max(1, unitBounds.maxY - unitBounds.minY);
    const maxZoomFit = Math.min(S.w / spanX, S.h / spanY);
    const maxZoom = Math.max(1.0, Math.min(MAX_ZOOM_RATIO, maxZoomFit));

    if (!Number.isFinite(this.zoom)) {
      this.zoom = 1.0;
    } else {
      this.zoom = Math.max(MIN_ZOOM, Math.min(maxZoom, this.zoom));
    }

    // Clamp screen translation (panPxX, panPxY) strictly to available safe-area slack
    const b0 = this.projectEnvelopeBounds(base, this.zoom, 0, 0);
    // Shifting by -panPxX shifts bounds to [b0.minX - panPxX, b0.maxX - panPxX]
    // Require: b0.minX - panPxX >= S.x  => panPxX <= b0.minX - S.x
    //          b0.maxX - panPxX <= S.x + S.w => panPxX >= b0.maxX - (S.x + S.w)
    const minPanX = b0.maxX - (S.x + S.w);
    const maxPanX = b0.minX - S.x;
    const minPanY = b0.maxY - (S.y + S.h);
    const maxPanY = b0.minY - S.y;

    if (!Number.isFinite(this.panPxX) || minPanX > maxPanX) {
      this.panPxX = 0;
    } else {
      this.panPxX = Math.max(minPanX, Math.min(maxPanX, this.panPxX));
    }
    if (!Number.isFinite(this.panPxY) || minPanY > maxPanY) {
      this.panPxY = 0;
    } else {
      this.panPxY = Math.max(minPanY, Math.min(maxPanY, this.panPxY));
    }
  }

  private applyCameraMatrix(): void {
    const base = this.solveBaseProjection(this.transitionProgress);
    const s = base.scale * this.zoom;
    const cx = base.cx - this.panPxX;
    const cy = base.cy - this.panPxY;
    this.lastSolution = { ...base, scale: s, cx, cy };

    const cosT = Math.cos(base.theta);
    const sinT = Math.sin(base.theta);

    // Camera pose: centered on arena (0,0,0) with C-infinity smooth up vector (0, cosT, -sinT)
    this.camera.position.set(0, base.D * sinT, base.D * cosT);
    this.camera.up.set(0, cosT, -sinT);
    this.camera.lookAt(0, 0, 0);
    this.camera.updateMatrix();
    this.camera.matrixWorld.copy(this.camera.matrix);
    this.camera.matrixWorldInverse.copy(this.camera.matrixWorld).invert();

    // Unified Perspective <-> Orthographic off-center projection matrix:
    //   w_clip = (1 - k) - (k / D) * z_view
    //   x_ndc = (2*s/W) * x_view / w_clip + ox
    //   y_ndc = (2*s/H) * y_view / w_clip + oy
    //   z_ndc = (A * z_view + B) / w_clip in [-1, +1] for z_view in [-near, -far]
    const W = this.width;
    const H = this.height;
    const k = base.k;
    const D = base.D;
    const n = NEAR_CLIP;
    const F = FAR_CLIP;

    const sx = (2 * s) / W;
    const sy = (2 * s) / H;
    const ox = (2 * cx) / W - 1;
    const oy = 1 - (2 * cy) / H;
    const c32 = -k / D;
    const c33 = 1 - k;

    const wn = c33 + (k * n) / D;
    const wf = c33 + (k * F) / D;
    const A = -(wf + wn) / (F - n);
    const B = -(F * wn + n * wf) / (F - n);

    const m = this.camera.projectionMatrix;
    m.set(
      sx,  0,  ox * c32, ox * c33,
       0, sy,  oy * c32, oy * c33,
       0,  0,         A,        B,
       0,  0,       c32,      c33
    );
    this.camera.projectionMatrixInverse.copy(m).invert();
  }

  panByPixels(dxPx: number, dyPx: number): void {
    if (!Number.isFinite(dxPx) || !Number.isFinite(dyPx)) return;
    this.panPxX += dxPx;
    this.panPxY += dyPx;
    this.clampPanAndZoom();
    this.applyCameraMatrix();
  }

  zoomAtScreenPoint(screenX: number, screenY: number, factor: number): void {
    if (!Number.isFinite(factor) || factor <= 0 || factor === 1) return;
    const prevZoom = this.zoom;
    const beforePt = this.screenToWorldFloat(screenX, screenY);

    this.zoom = prevZoom * factor;
    this.clampPanAndZoom();
    if (Math.abs(this.zoom - prevZoom) < 1e-6) {
      this.applyCameraMatrix();
      return;
    }
    this.applyCameraMatrix();

    // Keep cursor world point stationary if inside safe slack
    if (beforePt) {
      const afterScreen = this.worldToScreenThree(beforePt.x, 0, beforePt.z);
      this.panPxX += afterScreen.x - screenX;
      this.panPxY += afterScreen.y - screenY;
      this.clampPanAndZoom();
      this.applyCameraMatrix();
    }
  }

  worldToScreenThree(x: number, y: number, z: number): ScreenPoint {
    const v = new THREE.Vector3(x, y, z);
    v.project(this.camera);
    return {
      x: ((v.x + 1) * 0.5) * this.width,
      y: ((1 - v.y) * 0.5) * this.height,
    };
  }

  worldToScreen(xMm: number, zMm: number, yMm = 0): ScreenPoint {
    const p = toThree(xMm, zMm, yMm, this.arena);
    return this.worldToScreenThree(p.x, p.y, p.z);
  }

  /**
   * Intersect screen CSS coordinates with ground plane Y = 0 using inverse view-projection matrix.
   * Returns null if ray is parallel, behind camera, or outside the authoritative arena footprint.
   */
  private screenToWorldFloat(screenX: number, screenY: number): THREE.Vector3 | null {
    if (!Number.isFinite(screenX) || !Number.isFinite(screenY)) return null;
    const ndcX = (screenX / this.width) * 2 - 1;
    const ndcY = 1 - (screenY / this.height) * 2;

    const nearPt = new THREE.Vector3(ndcX, ndcY, -1).unproject(this.camera);
    const farPt = new THREE.Vector3(ndcX, ndcY, 1).unproject(this.camera);
    const dir = farPt.clone().sub(nearPt);
    if (Math.abs(dir.y) < 1e-6) return null;

    const t = -nearPt.y / dir.y;
    if (!Number.isFinite(t) || t < 0 || t > 1.05) return null;

    return nearPt.addScaledVector(dir, t);
  }

  screenToWorld(screenX: number, screenY: number): Vec2 | null {
    const hit = this.screenToWorldFloat(screenX, screenY);
    if (!hit) return null;
    const combat = toCombat(hit, this.arena);
    if (
      combat.x < 0 ||
      combat.x > this.arena.width ||
      combat.z < 0 ||
      combat.z > this.arena.depth
    ) {
      return null;
    }
    return combat;
  }

  /**
   * Construct a ray in world space from CSS coordinates (used for GLB surface picking).
   */
  makeRayFromScreen(screenX: number, screenY: number): THREE.Ray {
    const ndcX = (screenX / this.width) * 2 - 1;
    const ndcY = 1 - (screenY / this.height) * 2;
    const nearPt = new THREE.Vector3(ndcX, ndcY, -1).unproject(this.camera);
    const farPt = new THREE.Vector3(ndcX, ndcY, 1).unproject(this.camera);
    const dir = farPt.sub(nearPt).normalize();
    return new THREE.Ray(nearPt, dir);
  }

  getInspection(): CameraInspection {
    const sol = this.lastSolution;
    const projection: CameraInspection['projection'] =
      this.transitionProgress >= 0.999
        ? 'orthographic'
        : this.transitionProgress <= 0.001
          ? 'perspective'
          : 'transition';

    const centerHit = this.screenToWorldFloat(sol.cx, sol.cy);
    const focusMm: Vec2 = centerHit
      ? toCombat(centerHit, this.arena)
      : { x: Math.round(this.arena.width / 2), z: Math.round(this.arena.depth / 2) };

    const arenaCorners: ScreenPoint[] = [
      this.worldToScreen(0, 0, 0),
      this.worldToScreen(this.arena.width, 0, 0),
      this.worldToScreen(this.arena.width, this.arena.depth, 0),
      this.worldToScreen(0, this.arena.depth, 0),
    ];

    return {
      viewMode: '3d',
      projection,
      pitchDeg: Number(((sol.theta * 180) / Math.PI).toFixed(2)),
      fovDeg: projection === 'orthographic' ? null : LIVE_FOV_DEG,
      zoom: Number(this.zoom.toFixed(4)),
      focusMm,
      position: {
        x: Number(this.camera.position.x.toFixed(3)),
        y: Number(this.camera.position.y.toFixed(3)),
        z: Number(this.camera.position.z.toFixed(3)),
      },
      safeBounds: { ...this.safeBounds },
      arenaCorners,
      transitionProgress: Number(this.transitionProgress.toFixed(4)),
      transitioning: this.transitioning,
      fitted: this.fitted,
    };
  }
}
