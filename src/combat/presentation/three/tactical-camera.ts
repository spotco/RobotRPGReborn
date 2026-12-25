import * as THREE from 'three';
import { Vec2 } from '../../core';
import { ArenaDimensionsMm, toCombat, toThree } from '../combat-projection';
import { CameraInspection, ScreenPoint } from '../combat-view-interface';
import { computeArenaFitBounds, DomExclusion, LayoutRect } from '../layout-solver';

const LIVE_PITCH_DEG = 48;
const OVERHEAD_PITCH_DEG = 90;
const LIVE_FOV_DEG = 39;
const NEAR_CLIP = 0.5;
const FAR_CLIP = 420;
const OVERHEAD_GLIDE_MS = 100;
const MIN_DIST_M = 8.5;
const MAX_DIST_M = 58.0;
const DEFAULT_DIST_M = 22.5;

export interface TerrainSurface {
  sampleHeight(xM: number, zM: number): number;
}

const FLAT_TERRAIN: TerrainSurface = {
  sampleHeight: () => 0,
};

function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

interface ProjectionSolution {
  theta: number; // pitch radians
  yawRad: number;
  k: number; // 1 = perspective, 0 = orthographic
  D: number; // camera distance in meters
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
  private safeBounds: LayoutRect = { x: 12, y: 50, w: 1256, h: 500 };
  private terrain: TerrainSurface = FLAT_TERRAIN;

  // World-space free-scrolling focus (meters in Three.js world space, 0,0 = arena center)
  private focusX = 0;
  private focusY = 0;
  private focusZ = 0;
  private yawDeg = 0;
  private distM = DEFAULT_DIST_M;
  private fittedDistM = DEFAULT_DIST_M;

  // Intentional Tactical Overhead (Tab) transition: 0 = 48° perspective, 1 = 90° orthographic
  // Spacebar pause NEVER changes this (0ms, 0°, 0px pause-in-place!)
  private overheadTarget = false;
  private transitionProgress = 0;
  private transitionFrom = 0;
  private transitionElapsedMs = OVERHEAD_GLIDE_MS;
  private transitionDurationMs = OVERHEAD_GLIDE_MS;
  private transitionStartMs = 0;
  private transitionFirstFrame = false;
  private transitioning = false;

  private fitted = false;
  private lastSolution: ProjectionSolution = {
    theta: (LIVE_PITCH_DEG * Math.PI) / 180,
    yawRad: 0,
    k: 1,
    D: DEFAULT_DIST_M,
    scale: 42,
    cx: 640,
    cy: 300,
  };

  private readonly tmpVec = new THREE.Vector3();

  constructor(terrain: TerrainSurface = FLAT_TERRAIN) {
    this.terrain = terrain;
    this.camera = new THREE.PerspectiveCamera(LIVE_FOV_DEG, 16 / 9, NEAR_CLIP, FAR_CLIP);
    this.camera.matrixAutoUpdate = false;
    this.applyCameraMatrix();
  }

  setTerrainSurface(terrain: TerrainSurface): void {
    this.terrain = terrain;
    this.focusY = this.terrain.sampleHeight(this.focusX, this.focusZ);
    this.applyCameraMatrix();
  }

  setViewport(width: number, height: number): void {
    this.width = Math.max(320, Math.floor(width));
    this.height = Math.max(240, Math.floor(height));
    this.camera.aspect = this.width / this.height;
    this.clampCameraState();
    this.applyCameraMatrix();
  }

  setEnvelopeHeight(heightM: number): void {
    const clamped = Math.max(2.6, Math.min(14, Number.isFinite(heightM) ? heightM : 4.0));
    if (Math.abs(clamped - this.envelopeHeightM) > 0.05) {
      this.envelopeHeightM = clamped;
    }
  }

  private computeFittedDistM(): number {
    const halfW = this.arena.width / 2000;
    const halfD = this.arena.depth / 2000;
    const S = this.safeBounds;
    const f = this.height / (2 * Math.tan(((LIVE_FOV_DEG * Math.PI) / 180) / 2));
    // Match the approved ~22–26m framing on 1280×720 / 1440×900 while adapting smoothly to large maps
    const targetSpanW = Math.max(240, S.w * 0.86);
    const targetSpanH = Math.max(180, S.h * 0.82);
    const sinP = Math.sin((LIVE_PITCH_DEG * Math.PI) / 180);
    const reqW = (f * (halfW * 2)) / targetSpanW;
    const reqH = (f * (halfD * 2 * sinP + 1.8)) / targetSpanH;
    const solved = Math.max(18.5, Math.min(34.0, Math.max(reqW * 0.78, reqH * 0.82)));
    return Number.isFinite(solved) ? solved : DEFAULT_DIST_M;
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
            x: 12,
            y: 50,
            w: Math.max(240, this.width - 24),
            h: Math.max(180, this.height - 216),
          };
    this.focusX = 0;
    this.focusZ = 0.2;
    this.focusY = this.terrain.sampleHeight(this.focusX, this.focusZ);
    this.yawDeg = 0;
    this.fittedDistM = this.computeFittedDistM();
    this.distM = this.fittedDistM;
    this.transitionProgress = this.overheadTarget ? 1 : 0;
    this.transitionFrom = this.transitionProgress;
    this.transitionElapsedMs = OVERHEAD_GLIDE_MS;
    this.transitioning = false;
    this.fitted = true;
    this.clampCameraState();
    this.applyCameraMatrix();
  }

  updateSafeBounds(domExclusions?: ReadonlyArray<DomExclusion>): void {
    if (!domExclusions || domExclusions.length === 0) return;
    this.safeBounds = computeArenaFitBounds(this.width, this.height, domExclusions);
    this.applyCameraMatrix();
  }

  private prefersReducedMotion(): boolean {
    try {
      return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    } catch {
      return false;
    }
  }

  /**
   * Pause-in-Place (Spacebar): NEVER moves or tilts the camera (0ms, 0°, 0px)!
   */
  setPaused(_paused: boolean, _snap = false): void {
    // Intentionally a no-op for camera motion per approved Style Guide §2!
  }

  /**
   * Intentional Tactical Overhead (Tab): smooth 100ms glide to/from 90° orthographic.
   */
  setOverhead(on: boolean, instant = false): void {
    const target = on ? 1 : 0;
    if (instant) {
      this.overheadTarget = on;
      this.transitionProgress = target;
      this.transitionFrom = target;
      this.transitionElapsedMs = OVERHEAD_GLIDE_MS;
      this.transitionDurationMs = OVERHEAD_GLIDE_MS;
      this.transitionFirstFrame = false;
      this.transitioning = false;
      this.applyCameraMatrix();
      return;
    }
    if (this.overheadTarget === on && !this.transitioning && this.transitionProgress === target) {
      return;
    }
    this.overheadTarget = on;
    this.transitionFrom = this.transitionProgress;
    this.transitionElapsedMs = 0;
    const dist = Math.abs(target - this.transitionFrom);
    this.transitionDurationMs = Math.max(16, OVERHEAD_GLIDE_MS * dist);
    this.transitionStartMs = typeof performance !== 'undefined' ? performance.now() : 0;
    this.transitionFirstFrame = true;
    this.transitioning = dist > 1e-4;
    if (!this.transitioning) {
      this.transitionProgress = target;
    }
    this.applyCameraMatrix();
  }

  isOverhead(): boolean {
    return this.overheadTarget;
  }

  snapCamera(): void {
    const target = this.overheadTarget ? 1 : 0;
    this.transitionProgress = target;
    this.transitionFrom = target;
    this.transitionElapsedMs = OVERHEAD_GLIDE_MS;
    this.transitioning = false;
    this.applyCameraMatrix();
  }

  update(dtMs: number): boolean {
    const clampedDt = Math.max(0, Math.min(250, Number.isFinite(dtMs) ? dtMs : 0));
    let moved = false;

    // Smooth terrain height tracking for multi-elevation maps
    const targetY = this.terrain.sampleHeight(this.focusX, this.focusZ);
    if (Math.abs(targetY - this.focusY) > 1e-4) {
      const alpha = this.prefersReducedMotion() ? 1 : 1 - Math.exp(-clampedDt / 120);
      this.focusY += (targetY - this.focusY) * alpha;
      moved = true;
    }

    if (this.transitioning) {
      let stepDt = clampedDt;
      if (this.transitionFirstFrame) {
        this.transitionFirstFrame = false;
        if (typeof performance !== 'undefined' && this.transitionStartMs > 0) {
          stepDt = Math.max(0, Math.min(clampedDt, performance.now() - this.transitionStartMs));
        }
      }
      // Cap per-frame step so a single frame hitch never skips the entire 100ms glide in 1 frame
      this.transitionElapsedMs += Math.min(25, stepDt);
      const rawT = Math.min(1, this.transitionElapsedMs / Math.max(1, this.transitionDurationMs));
      const eased = smoothstep(rawT);
      const target = this.overheadTarget ? 1 : 0;
      this.transitionProgress = this.transitionFrom + (target - this.transitionFrom) * eased;
      if (rawT >= 1) {
        this.transitionProgress = target;
        this.transitionFrom = target;
        this.transitioning = false;
      }
      moved = true;
    }

    if (moved) {
      this.applyCameraMatrix();
    }
    return moved;
  }

  isTransitioning(): boolean {
    return this.transitioning;
  }

  getTransitionProgress(): number {
    return this.transitionProgress;
  }

  getDistanceMeters(): number {
    return this.distM;
  }

  getArenaDimensions(): ArenaDimensionsMm {
    return this.arena;
  }

  private clampCameraState(): void {
    if (!Number.isFinite(this.distM)) {
      this.distM = this.fittedDistM;
    } else {
      this.distM = Math.max(MIN_DIST_M, Math.min(MAX_DIST_M, this.distM));
    }

    // Generous free-scroll bounds: allows scrolling freely across the full arena + surrounding street margin!
    const halfW = this.arena.width / 2000;
    const halfD = this.arena.depth / 2000;
    const maxPanX = Math.max(16, halfW + 10);
    const maxPanZ = Math.max(12, halfD + 8);
    if (!Number.isFinite(this.focusX)) this.focusX = 0;
    else this.focusX = Math.max(-maxPanX, Math.min(maxPanX, this.focusX));
    if (!Number.isFinite(this.focusZ)) this.focusZ = 0;
    else this.focusZ = Math.max(-maxPanZ, Math.min(maxPanZ, this.focusZ));
  }

  private solveProjection(p: number): ProjectionSolution {
    const pitchDeg = LIVE_PITCH_DEG + (OVERHEAD_PITCH_DEG - LIVE_PITCH_DEG) * p;
    const theta = (pitchDeg * Math.PI) / 180;
    const yawRad = (this.yawDeg * Math.PI) / 180;
    const k = 1 - p;
    const D = this.distM;

    const S = this.safeBounds;
    const cx = S.x + S.w * 0.5;
    const cy = S.y + S.h * 0.52;

    // Matched center-plane scale across perspective <-> orthographic transition!
    const f = this.height / (2 * Math.tan(((LIVE_FOV_DEG * Math.PI) / 180) / 2));
    const scale = f / Math.max(4, D);

    return { theta, yawRad, k, D, scale, cx, cy };
  }

  private applyCameraMatrix(): void {
    const sol = this.solveProjection(this.transitionProgress);
    this.lastSolution = sol;

    const cosT = Math.cos(sol.theta);
    const sinT = Math.sin(sol.theta);
    const sinY = Math.sin(sol.yawRad);
    const cosY = Math.cos(sol.yawRad);

    // Free-scrolling camera positioned relative to world focus (focusX, focusY, focusZ) with preserved yaw!
    const camX = this.focusX + sol.D * cosT * sinY;
    const camY = this.focusY + sol.D * sinT;
    const camZ = this.focusZ + sol.D * cosT * cosY;

    this.camera.position.set(camX, camY, camZ);
    // C-infinity smooth up vector that remains valid all the way to 90° overhead with yaw preserved!
    this.camera.up.set(-sinT * sinY, cosT, -sinT * cosY);
    this.camera.lookAt(this.focusX, this.focusY, this.focusZ);
    this.camera.updateMatrix();
    this.camera.matrixWorld.copy(this.camera.matrix);
    this.camera.matrixWorldInverse.copy(this.camera.matrixWorld).invert();

    // Unified Perspective <-> Orthographic off-center projection matrix:
    //   w_clip = (1 - k) - (k / D) * z_view
    const W = this.width;
    const H = this.height;
    const k = sol.k;
    const D = sol.D;
    const n = NEAR_CLIP;
    const F = FAR_CLIP;

    const sx = (2 * sol.scale) / W;
    const sy = (2 * sol.scale) / H;
    const ox = (2 * sol.cx) / W - 1;
    const oy = 1 - (2 * sol.cy) / H;
    const c32 = -k / D;
    const c33 = 1 - k;

    const wn = c33 + (k * n) / D;
    const wf = c33 + (k * F) / D;
    const A = -(wf + wn) / (F - n);
    const B = -(F * wn + n * wf) / (F - n);

    const m = this.camera.projectionMatrix;
    m.set(
      sx, 0, ox * c32, ox * c33,
      0, sy, oy * c32, oy * c33,
      0, 0, A, B,
      0, 0, c32, c33
    );
    this.camera.projectionMatrixInverse.copy(m).invert();
  }

  /**
   * Free-scroll world-space ground pan (respects current yaw & pitch!).
   * Positive dxPx moves camera focus right; positive dyPx moves camera focus south/down on screen.
   */
  panByPixels(dxPx: number, dyPx: number): void {
    if (!Number.isFinite(dxPx) || !Number.isFinite(dyPx)) return;
    const sol = this.lastSolution;
    const mPerPx = 1 / Math.max(8, sol.scale);
    const sinP = Math.max(0.45, Math.sin(sol.theta));
    const rightM = dxPx * mPerPx;
    const backM = (dyPx * mPerPx) / sinP;

    const cosY = Math.cos(sol.yawRad);
    const sinY = Math.sin(sol.yawRad);
    // Ground-right = (cosY, -sinY), Ground-back (screen down) = (sinY, cosY)
    this.focusX += rightM * cosY + backM * sinY;
    this.focusZ += -rightM * sinY + backM * cosY;
    this.focusY = this.terrain.sampleHeight(this.focusX, this.focusZ);
    this.clampCameraState();
    this.applyCameraMatrix();
  }

  orbitYaw(deltaDeg: number): void {
    if (!Number.isFinite(deltaDeg) || deltaDeg === 0) return;
    this.yawDeg = ((this.yawDeg + deltaDeg) % 360 + 360) % 360;
    this.applyCameraMatrix();
  }

  /**
   * Cursor-anchored zoom: adjusts camera distance and shifts focus so the hovered world point stays pinned!
   */
  zoomAtScreenPoint(screenX: number, screenY: number, factor: number): void {
    if (!Number.isFinite(factor) || factor <= 0 || factor === 1) return;
    const beforePt = this.screenToWorldFloat(screenX, screenY);
    const prevDist = this.distM;
    // factor > 1 means zoom IN (smaller distance)
    this.distM = prevDist / factor;
    this.clampCameraState();
    if (Math.abs(this.distM - prevDist) < 1e-5) return;
    this.applyCameraMatrix();

    if (beforePt) {
      const afterPt = this.screenToWorldFloat(screenX, screenY);
      if (afterPt) {
        this.focusX += beforePt.x - afterPt.x;
        this.focusZ += beforePt.z - afterPt.z;
        this.focusY = this.terrain.sampleHeight(this.focusX, this.focusZ);
        this.clampCameraState();
        this.applyCameraMatrix();
      }
    }
  }

  worldToScreenThree(x: number, y: number, z: number): ScreenPoint {
    this.tmpVec.set(x, y, z).project(this.camera);
    return {
      x: (this.tmpVec.x + 1) * 0.5 * this.width,
      y: (1 - this.tmpVec.y) * 0.5 * this.height,
    };
  }

  worldToScreenWithDepth(
    xMm: number,
    zMm: number,
    yMm = 0
  ): { x: number; y: number; depth: number; visible: boolean } {
    const p = toThree(xMm, zMm, yMm, this.arena);
    this.tmpVec.set(p.x, p.y, p.z).applyMatrix4(this.camera.matrixWorldInverse);
    const depth = -this.tmpVec.z;
    this.tmpVec.set(p.x, p.y, p.z).project(this.camera);
    const visible = depth > NEAR_CLIP && this.tmpVec.z >= -1.05 && this.tmpVec.z <= 1.05;
    return {
      x: (this.tmpVec.x + 1) * 0.5 * this.width,
      y: (1 - this.tmpVec.y) * 0.5 * this.height,
      depth,
      visible,
    };
  }

  worldToScreen(xMm: number, zMm: number, yMm = 0): ScreenPoint {
    const p = toThree(xMm, zMm, yMm, this.arena);
    return this.worldToScreenThree(p.x, p.y, p.z);
  }

  private screenToWorldFloat(screenX: number, screenY: number): THREE.Vector3 | null {
    if (!Number.isFinite(screenX) || !Number.isFinite(screenY)) return null;
    const ndcX = (screenX / this.width) * 2 - 1;
    const ndcY = 1 - (screenY / this.height) * 2;

    const nearPt = new THREE.Vector3(ndcX, ndcY, -1).unproject(this.camera);
    const farPt = new THREE.Vector3(ndcX, ndcY, 1).unproject(this.camera);
    const dir = farPt.clone().sub(nearPt);
    if (Math.abs(dir.y) < 1e-6) return null;

    const t = (this.focusY - nearPt.y) / dir.y;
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

    const focusMm: Vec2 = toCombat(
      new THREE.Vector3(this.focusX, this.focusY, this.focusZ),
      this.arena
    );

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
      yawDeg: Number(this.yawDeg.toFixed(2)),
      fovDeg: projection === 'orthographic' ? null : LIVE_FOV_DEG,
      zoom: Number((this.fittedDistM / Math.max(1, this.distM)).toFixed(4)),
      distanceM: Number(this.distM.toFixed(2)),
      overhead: this.overheadTarget,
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
