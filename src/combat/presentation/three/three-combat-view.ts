import * as THREE from 'three';
import { Observation, Team, Vec2 } from '../../core';
import { loadGameTextures } from '../../../game/textures';
import { buildCombatDisplayFrame } from '../combat-frame';
import {
  CameraInspection,
  DisclosureMode,
  ICombatView,
  ScreenPoint,
  UnitHit,
  ViewMode,
  ViewRenderState,
} from '../combat-view-interface';
import { DomExclusion, LayoutSnapshot, OverflowEntry } from '../layout-solver';
import { BattlefieldAdapter } from './battlefield-adapter';
import { CombatVfx } from './combat-vfx';
import { ProjectileRenderer } from './projectile-renderer';
import { TacticalCamera } from './tactical-camera';
import { TacticalOverlay } from './tactical-overlay';
import { TelegraphRenderer } from './telegraph-renderer';
import { UnitVisualAdapter } from './unit-visual-adapter';

export class ThreeCombatView implements ICombatView {
  readonly mode: ViewMode = '3d';
  private readonly webglCanvas: HTMLCanvasElement;
  private readonly overlayCanvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly tacticalCamera: TacticalCamera;
  private readonly textures = loadGameTextures();
  private readonly battlefield: BattlefieldAdapter;
  private readonly units: UnitVisualAdapter;
  private readonly projectiles: ProjectileRenderer;
  private readonly telegraphs: TelegraphRenderer;
  private readonly vfx: CombatVfx;
  private readonly overlay: TacticalOverlay;

  private width = 0;
  private height = 0;
  private dpr = 0;
  private hasFittedOnce = false;
  private dirtyModelSwap = false;
  private lastShadowTick = -1;
  private lastRenderState: ViewRenderState | null = null;
  private active = true;

  constructor(
    webglCanvas: HTMLCanvasElement,
    overlayCanvas: HTMLCanvasElement,
    initialObs: Observation
  ) {
    this.webglCanvas = webglCanvas;
    this.overlayCanvas = overlayCanvas;

    this.renderer = new THREE.WebGLRenderer({
      canvas: webglCanvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;

    this.scene = new THREE.Scene();
    this.tacticalCamera = new TacticalCamera();
    this.battlefield = new BattlefieldAdapter(this.scene, this.textures, initialObs);
    this.units = new UnitVisualAdapter(this.scene, this.textures, () => {
      this.dirtyModelSwap = true;
      this.renderer.shadowMap.needsUpdate = true;
    });
    this.projectiles = new ProjectileRenderer(this.scene);
    this.telegraphs = new TelegraphRenderer(this.scene);
    this.vfx = new CombatVfx(this.scene);
    this.overlay = new TacticalOverlay(overlayCanvas, () => {
      this.dirtyModelSwap = true;
    });

    this.resize();
  }

  getCanvas(): HTMLCanvasElement {
    return this.overlayCanvas;
  }

  resize(): void {
    const parent = this.overlayCanvas.parentElement;
    const rect = parent
      ? parent.getBoundingClientRect()
      : { width: window.innerWidth, height: window.innerHeight };
    const nextW = Math.max(320, Math.floor(rect.width));
    const nextH = Math.max(240, Math.floor(rect.height));
    const nextDpr = Math.min(window.devicePixelRatio || 1, 2);
    if (nextW === this.width && nextH === this.height && nextDpr === this.dpr) {
      return;
    }
    this.width = nextW;
    this.height = nextH;
    this.dpr = nextDpr;

    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(this.width, this.height, false);
    this.webglCanvas.style.width = `${this.width}px`;
    this.webglCanvas.style.height = `${this.height}px`;

    this.overlay.resize(this.width, this.height, this.dpr);
    this.tacticalCamera.setViewport(this.width, this.height);
  }

  fitArena(
    widthMm: number,
    depthMm: number,
    exclusions?: ReadonlyArray<DomExclusion>
  ): void {
    this.tacticalCamera.fitArena(widthMm, depthMm, exclusions);
    this.hasFittedOnce = true;
  }

  updateSafeBounds(exclusions?: ReadonlyArray<DomExclusion>): void {
    this.tacticalCamera.updateSafeBounds(exclusions);
  }

  setActive(active: boolean): void {
    this.active = active;
  }

  setPaused(paused: boolean, snap = false): void {
    this.tacticalCamera.setPaused(paused, snap);
  }

  setOverhead(on: boolean, instant = false): void {
    this.tacticalCamera.setOverhead(on, instant);
  }

  isOverhead(): boolean {
    return this.tacticalCamera.isOverhead();
  }

  orbitYaw(deltaDeg: number): void {
    this.tacticalCamera.orbitYaw(deltaDeg);
  }

  hitTestMedallion(x: number, y: number, targetingActive: boolean): string | null {
    return this.overlay.hitTestMedallion(x, y, targetingActive);
  }

  updateCamera(dtMs: number): boolean {
    const camMoved = this.tacticalCamera.update(dtMs);
    const modelSwapped = this.dirtyModelSwap;
    this.dirtyModelSwap = false;
    return camMoved || modelSwapped;
  }

  snapCamera(): void {
    this.tacticalCamera.snapCamera();
  }

  panByPixels(dx: number, dy: number): void {
    this.tacticalCamera.panByPixels(dx, dy);
  }

  zoomAtScreenPoint(x: number, y: number, factor: number): void {
    this.tacticalCamera.zoomAtScreenPoint(x, y, factor);
  }

  worldToScreen(xMm: number, zMm: number, yMm = 0): ScreenPoint {
    return this.tacticalCamera.worldToScreen(xMm, zMm, yMm);
  }

  screenToWorld(x: number, y: number): Vec2 | null {
    return this.tacticalCamera.screenToWorld(x, y);
  }

  hitTestUnits(
    x: number,
    y: number,
    obs: Observation,
    team: Team | null = null
  ): UnitHit[] {
    return this.units.hitTestUnits(x, y, obs, this.tacticalCamera, team);
  }

  private getMode(state: ViewRenderState): DisclosureMode {
    if (state.targetingMode) return 'aiming';
    if (state.paused) return 'paused';
    return 'live';
  }

  render(state: ViewRenderState): void {
    this.lastRenderState = state;
    const frame = buildCombatDisplayFrame(
      state.obs,
      state.prevObs,
      state.paused,
      state.subTickAlpha ?? 0
    );

    const domExclusions = state.domExclusions ?? [];
    // Compute authoritative vertical visual envelope (arc apex + obstacle height)
    let maxObsHeightMm = 2600;
    for (const o of state.obs.obstacles) {
      if (!o.destroyed && o.height > maxObsHeightMm) maxObsHeightMm = o.height;
    }
    const arcApexMm = state.tuning.constants.arcHeight ?? 4000;
    this.tacticalCamera.setEnvelopeHeight(Math.max(arcApexMm, maxObsHeightMm) / 1000);

    if (!this.hasFittedOnce) {
      this.fitArena(state.obs.arena.width, state.obs.arena.depth, domExclusions);
    } else if (domExclusions.length > 0) {
      this.tacticalCamera.updateSafeBounds(domExclusions);
    }

    const mode = this.getMode(state);
    const camInsp = this.tacticalCamera.getInspection();
    const isOrtho = camInsp.projection === 'orthographic';

    // Aim relevance set for dimming unrelated world units slightly while aiming
    let aimRelevant: Set<string> | null = null;
    if (mode === 'aiming' && state.targetingMode) {
      aimRelevant = new Set<string>([state.targetingMode.actorId]);
      if (state.targetingMode.hoverUnitId) aimRelevant.add(state.targetingMode.hoverUnitId);
      if (state.targetingMode.preview) {
        if (state.targetingMode.preview.targetId) aimRelevant.add(state.targetingMode.preview.targetId);
        for (const id of state.targetingMode.preview.affectedIds) aimRelevant.add(id);
      }
      for (const u of state.obs.units) {
        if (u.alive && u.team === 'enemy' && u.actions.foreground && (u.actions.foreground.phase === 'cast' || u.actions.foreground.phase === 'channel')) {
          aimRelevant.add(u.id);
        }
      }
    }

    // 1. Sync 3D Tokyo scene, exact obstacles, GLB mechs, projectiles, telegraphs, Aegis & VFX
    this.battlefield.sync(
      state.obs,
      state.paused,
      frame.displayTick,
      this.tacticalCamera.getTransitionProgress()
    );
    this.battlefield.applyUnitOcclusionFade(frame.displayed, this.tacticalCamera, isOrtho);
    this.units.sync(
      frame.displayed,
      state.obs,
      state.tuning,
      frame.displayTick,
      state.selectedActorId,
      state.inspectedUnitId,
      state.hoverUnitId,
      frame.visualEvents,
      aimRelevant
    );
    this.projectiles.sync(
      frame.projectiles,
      state.obs,
      mode === 'paused' || mode === 'aiming',
      isOrtho
    );
    this.telegraphs.sync(
      frame.displayed,
      state.obs,
      state.tuning,
      frame.displayTick,
      mode,
      state.selectedActorId,
      state.inspectedUnitId,
      state.targetingMode,
      frame.zones
    );
    this.vfx.sync(state.obs, frame.visualEvents, frame.displayTick, this.tacticalCamera);

    // 2. Render 3D WebGL scene (refresh shadow map whenever simulation tick advances or assets swap)
    if (state.obs.tick !== this.lastShadowTick) {
      this.lastShadowTick = state.obs.tick;
      this.renderer.shadowMap.needsUpdate = true;
    }
    this.renderer.render(this.scene, this.tacticalCamera.camera);

    // 3. Render aligned screen-space Canvas2D tactical overlay with OccupancySolver
    this.overlay.render(
      state,
      frame,
      this.tacticalCamera,
      mode,
      this.units.getModelStatus(state.obs),
      this.battlefield.getRenderedObstacles(),
      this.vfx.getRenderedShockwaves()
    );
  }

  getLayoutSnapshot(): LayoutSnapshot | null {
    return this.overlay.getLayoutSnapshot();
  }

  getDomOverflowItems(): OverflowEntry[] {
    return this.overlay.getDomOverflowItems();
  }

  getCameraInspection(): CameraInspection {
    return this.tacticalCamera.getInspection();
  }

  getRendererMemory(): { geometries: number; textures: number } {
    return {
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
    };
  }

  async waitForModels(): Promise<void> {
    await Promise.all([this.units.waitForModels(), this.textures.ready]);
    if (this.active && this.lastRenderState) {
      this.render(this.lastRenderState);
    }
  }

  dispose(): void {
    this.overlay.dispose();
    this.battlefield.dispose();
    this.units.dispose();
    this.projectiles.dispose();
    this.telegraphs.dispose();
    this.vfx.dispose();
    this.renderer.dispose();
  }
}
