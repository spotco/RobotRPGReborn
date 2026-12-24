import { Observation, PreviewResult, Team, TimeSpeed, TuningConfig, Vec2 } from '../core';
import { DomExclusion, LayoutRect, LayoutSnapshot, OverflowEntry } from './layout-solver';

export type ViewMode = '3d' | '2d';
export type DisclosureMode = 'live' | 'paused' | 'aiming';

export interface ScreenPoint {
  x: number;
  y: number;
}

export interface UnitHit {
  unitId: string;
  distancePx: number;
  canonicalIndex: number;
}

export interface CameraInspection {
  viewMode: ViewMode;
  projection: 'perspective' | 'orthographic' | 'transition';
  pitchDeg: number;
  yawDeg?: number;
  fovDeg: number | null;
  zoom: number;
  distanceM?: number;
  overhead?: boolean;
  focusMm: Vec2;
  position: { x: number; y: number; z: number };
  safeBounds: LayoutRect;
  arenaCorners: ScreenPoint[];
  transitionProgress: number;
  transitioning: boolean;
  fitted: boolean;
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
  prevObs?: Observation | null;
  subTickAlpha?: number;
  dtMs?: number;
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

export interface ICombatView {
  readonly mode: ViewMode;

  getCanvas(): HTMLCanvasElement;

  resize(): void;

  fitArena(
    widthMm: number,
    depthMm: number,
    exclusions?: ReadonlyArray<DomExclusion>
  ): void;

  updateSafeBounds(exclusions?: ReadonlyArray<DomExclusion>): void;
  setActive(active: boolean): void;

  setPaused(paused: boolean, snap?: boolean): void;
  setOverhead?(on: boolean, instant?: boolean): void;
  isOverhead?(): boolean;
  orbitYaw?(deltaDeg: number): void;
  updateCamera(dtMs: number): boolean;
  snapCamera(): void;

  panByPixels(dx: number, dy: number): void;
  zoomAtScreenPoint(x: number, y: number, factor: number): void;

  worldToScreen(xMm: number, zMm: number, yMm?: number): ScreenPoint;
  screenToWorld(x: number, y: number): Vec2 | null;

  hitTestMedallion?(x: number, y: number, targetingActive: boolean): string | null;
  hitTestUnits(
    x: number,
    y: number,
    obs: Observation,
    team?: Team | null
  ): UnitHit[];

  render(state: ViewRenderState): void;

  getLayoutSnapshot(): LayoutSnapshot | null;
  getDomOverflowItems(): OverflowEntry[];
  getCameraInspection(): CameraInspection;

  waitForModels(): Promise<void>;
  dispose(): void;
}
