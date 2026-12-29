import {
  AdvanceResult,
  CombatCommand,
  CombatEngine,
  CombatEvent,
  CombatReplay,
  computeActionTimeline,
  createCombat,
  DslExecutionResult,
  formatRealSeconds,
  formatSimSeconds,
  formatTickBoundary,
  formatTickDuration,
  formatTimeLegend,
  getSkillAcquisitionRange,
  isLegacyV3ReplayMismatch,
  LEGACY_V3_REPLAY_MESSAGE,
  Observation,
  PreviewResult,
  QueuableCommand,
  RulesetId,
  runAndVerifyReplay,
  ScenarioConfig,
  SchemaVersion,
  Slot,
  TuningConfig,
  UnitObservation,
  Vec2,
  VerificationResult,
  verifyReplay,
} from '../core';
import { DslController, formatCompact, formatFull } from '../dsl';
import { LevelCatalogEntry, LevelPackageManifest } from '../levels';
import {
  AUTOPAUSE_KEYS,
  BrowserAutopause,
  BrowserAutopauseEvaluator,
  BrowserPauseEvent,
  PauseCause,
} from './browser-autopause';
import { AudioStateSnapshot, CombatAudioBridge } from './combat-audio-bridge';
import { TopDownCombatView } from './combat-view';
import {
  CameraInspection,
  ICombatView,
  OriginalMarkInfo,
  ScreenPoint,
  TargetingModeUI,
  ViewMode,
} from './combat-view-interface';
import {
  ActiveLevelInfo,
  BrowserLevelRepository,
  FALLBACK_FIRST_BREACH_MANIFEST,
  LabMenuUI,
} from './lab-menu';
import { DomExclusion, LayoutSnapshot } from './layout-solver';
import { getSkillGlyph } from './medallion-overlay';
import { PlaybackClock, PlaybackSpeed } from './playback-clock';
import { ThreeCombatView } from './three/three-combat-view';

export type { BrowserAutopause, BrowserPauseEvent, PauseCause, PlaybackSpeed, ViewMode };

export interface RobotRpgApi {
  readonly version: '5.0.0' | '6.0.0';
  readonly ruleset: RulesetId;

  observe(): Observation;
  observeText(mode?: 'compact' | 'full'): string;

  exec(source: string): DslExecutionResult;
  advance(ticks: number): AdvanceResult;
  preview(source: string): PreviewResult;

  pause(): void;
  resume(): void;
  isPaused(): boolean;

  isTeamAuto(): boolean;
  setTeamAuto(enabled: boolean): void;
  setTactic(actorId: string, tacticId: string): void;

  getPlaybackSpeed(): PlaybackSpeed;
  setPlaybackSpeed(speed: PlaybackSpeed): void;
  getAutopauseConfig(): BrowserAutopause;
  setAutopauseConfig(patch: Partial<BrowserAutopause>): void;
  getLastAutopauseEvent(): BrowserPauseEvent | null;

  getViewMode(): ViewMode;
  setViewMode(mode: ViewMode): void;
  isOverhead(): boolean;
  setOverhead(on: boolean, instant?: boolean): void;
  waitForModels(): Promise<void>;
  getCameraState(): CameraInspection;
  refitCamera(): void;
  snapCamera(): void;
  projectWorld(xMm: number, zMm: number, yMm?: number): ScreenPoint;
  pickGround(xCss: number, yCss: number): Vec2 | null;
  pickUnits(xCss: number, yCss: number, teamFilter?: 'ally' | 'enemy' | null): string[];
  getAudioState(): AudioStateSnapshot;
  getDebugMetrics(): {
    engineCreationCount: number;
    rendererMemory: { geometries: number; textures: number } | null;
  };

  reset(): Observation;
  exportReplay(): CombatReplay;

  verifyReplay(replay: CombatReplay): VerificationResult;
  loadReplay(replay: CombatReplay): Observation;

  getContent(): {
    tuning: TuningConfig;
    scenario: ScenarioConfig;
  };

  // Level Design Lab APIs
  listLevels(): Promise<LevelCatalogEntry[]>;
  getCurrentLevel(): {
    id: string;
    version: string;
    displayName: string;
    variantId: string | null;
    schemaVersion: SchemaVersion;
    ruleset: RulesetId;
  };
  loadLevel(levelId: string, variantId?: string): Promise<Observation>;
  loadCustomContent(tuning: TuningConfig, scenario: ScenarioConfig, label?: string): Observation;
  getVariants(): Array<{ id: string; displayName: string; description: string }>;
  loadVariant(variantId: string): Promise<Observation>;
  openLabMenu(): void;
  closeLabMenu(): void;
  isLabMenuOpen(): boolean;
}

declare global {
  interface Window {
    __ROBOT_RPG__: RobotRpgApi;
    __ROBOT_RPG_LAYOUT__?: () => LayoutSnapshot | null;
  }
}

const ROLE_COLORS: Record<string, string> = {
  attacker: '#58d9ff',
  defender: '#62e7bd',
  ranged: '#b884ff',
  support: '#8bffd4',
  sentinel: '#ffbd63',
  hound: '#ff7878',
  mortar: '#ff8954',
};

const ROLE_SVG: Record<string, string> = {
  defender: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M4 3h16v9c0 5-4.5 8-8 9-3.5-1-8-4-8-9V3z"/></svg>',
  attacker: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M20 4l-3.2 7.2-6.8 6.8-3.5-3.5 6.8-6.8L20 4zM5 13.5l5.5 5.5-1.6 1.6-2.2-2.2-2.8 2.8-1.5-1.5 2.8-2.8-1.8-1.8L5 13.5z"/></svg>',
  ranged: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M5 19L19 5M14 5h5v5"/><path d="M6 6a11 11 0 0 1 12 12"/></svg>',
  support: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M9.5 3h5v6.5H21v5h-6.5V21h-5v-6.5H3v-5h6.5V3z"/></svg>',
  sentinel: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M4 20V5h4v4h2.5V5h3v4H16V5h4v15H4z"/></svg>',
  hound: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 6l6 6-6 6M13 6l6 6-6 6"/></svg>',
  mortar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.8" fill="currentColor"/></svg>',
};

const SLOT_HOTKEYS: Record<string, number> = {
  '1': 0,
  '2': 1,
  '3': 2,
  '4': 3,
  '5': 4,
  '6': 5,
  '7': 6,
  '8': 7,
  '9': 8,
  '0': 9,
  '-': 10,
  '=': 11,
};

function normalizeRoleKey(role: string): string {
  const r = role.toLowerCase();
  if (r === 'defender' || r.includes('warden') || r.includes('tank')) return 'defender';
  if (r === 'attacker' || r.includes('striker') || r.includes('bruiser')) return 'attacker';
  if (r === 'ranged' || r.includes('sniper') || r.includes('marksman')) return 'ranged';
  if (r === 'support' || r.includes('engineer') || r.includes('vip') || r.includes('healer')) return 'support';
  if (r === 'sentinel' || r.includes('boss') || r.includes('juggernaut')) return 'sentinel';
  if (r === 'hound' || r.includes('stalker') || r.includes('flank')) return 'hound';
  return 'mortar';
}

function makeFallbackPortraitDataUri(displayName: string, accent: string): string {
  const initial = (displayName.trim().charAt(0) || 'P').toUpperCase();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><rect width="96" height="96" rx="12" fill="#132236"/><circle cx="48" cy="40" r="24" fill="${accent}" fill-opacity="0.22" stroke="${accent}" stroke-width="3"/><text x="48" y="49" text-anchor="middle" font-family="monospace" font-size="28" font-weight="900" fill="#f5f8ff">${initial}</text><rect x="20" y="70" width="56" height="14" rx="5" fill="${accent}" fill-opacity="0.32"/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function resolvePilotPortraitSrc(u: UnitObservation, isActing: boolean): string {
  const base = import.meta.env.BASE_URL || './';
  const suffix = isActing ? '_action' : '';
  const raw = u.visual?.portrait;
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const canonMatch = raw.match(/\/?(ren|kurumi|manami|simone)(?:_action)?\.png$/i);
    if (canonMatch) {
      return `${base}assets/pilots/${canonMatch[1].toLowerCase()}${suffix}.png`;
    }
    if (raw.startsWith('data:') || raw.startsWith('http://') || raw.startsWith('https://')) {
      return raw;
    }
    return `${base}${raw.replace(/^\/+/, '')}`;
  }
  if (u.unit === 'ren' || u.unit === 'kurumi' || u.unit === 'manami' || u.unit === 'simone') {
    return `${base}assets/pilots/${u.unit}${suffix}.png`;
  }
  const norm = normalizeRoleKey(u.role);
  const fallbackUnit =
    norm === 'defender'
      ? 'kurumi'
      : norm === 'ranged'
        ? 'manami'
        : norm === 'support'
          ? 'simone'
          : 'ren';
  return `${base}assets/pilots/${fallbackUnit}${suffix}.png`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const DOM_EXCLUSION_IDS = [
  'hud-top',
  'hud-bottom',
  'target-inspector',
  'autopause-banner',
  'autopause-popover',
  'controls-popover',
  'context-hint',
  'error-toast',
] as const;

type SkillVisualState =
  | 'st-target'
  | 'st-cast'
  | 'st-chan'
  | 'st-ready'
  | 'st-cd-ok'
  | 'st-cd-noen'
  | 'st-ready-noen';

interface DockCardRefs {
  root: HTMLElement;
  portrait: HTMLImageElement;
  slotNum: HTMLElement;
  nameText: HTMLElement;
  chargesTag: HTMLElement | null;
  dangerTag: HTMLElement;
  queueTag: HTMLElement;
  hpFill: HTMLElement;
  hpVal: HTMLElement;
  enFill: HTMLElement;
  enVal: HTMLElement;
  brFill: HTMLElement;
  brVal: HTMLElement;
  tacticWrap: HTMLElement;
  tacticSelect: HTMLSelectElement;
  skills: Record<
    Slot,
    {
      btn: HTMLButtonElement;
      fill: HTMLElement;
      icoSub: HTMLElement;
      name: HTMLElement;
      cost: HTMLElement;
      state: HTMLElement;
      lastClass: string;
      lastStateHtml: string;
    }
  >;
}

export class CombatBrowserController {
  private engine: CombatEngine;
  private engineCreationCount = 1;
  private loadRequestSeq = 0;
  private dsl: DslController;
  private readonly levelRepo: BrowserLevelRepository;
  private activeLevel: ActiveLevelInfo;
  private labMenu: LabMenuUI | null = null;
  private view!: ICombatView;
  private view3d: ThreeCombatView | null = null;
  private view2d: TopDownCombatView | null = null;
  private viewMode: ViewMode = '3d';
  private readonly webglCanvas: HTMLCanvasElement;
  private readonly overlayCanvas: HTMLCanvasElement;
  private readonly audioBridge = new CombatAudioBridge();
  private hudResizeObserver: ResizeObserver | null = null;
  private readonly inputAbort = new AbortController();

  // Phase 1 Perf Rescue: per-tick memoized observation + cached DOM exclusions + rAF pointer coalescing
  private cachedObs: Observation | null = null;
  private cachedDomExclusions: DomExclusion[] = [];
  private domExclusionsDirty = true;
  private pointerDirty = false;
  private renderDirty = true;
  private hoverAnimUntilMs = 0;
  private lastLoopMs = 0;
  private last10HzMs = 0;

  private readonly playbackClock = new PlaybackClock();
  private readonly autopause: BrowserAutopauseEvaluator;
  private prevObs: Observation | null = null;
  private showAutopauseBanner = false;
  private secondaryCausesExpanded = false;
  private autopausePopoverOpen = false;
  private controlsPopoverOpen = false;

  private originalMarks = new Map<number, OriginalMarkInfo>();
  private lastProcessedEventId = 0;

  // Persistent DOM caches (zero per-frame innerHTML rebuilds!)
  private squadCardOrder: string[] = [];
  private dockCardRefs = new Map<string, DockCardRefs>();
  private lastBannerKey = '';
  private lastInspectorKey = '';
  private elOverflowFallback: HTMLElement | null = null;
  private lastDomOverflowKey = '';

  private rafId = 0;

  private selectedActorId = 'ally_ren';
  private inspectedUnitId: string | null = null;
  private inspectorPinned = false;
  private flankEnemyId: string | null = null;
  private hoverUnitId: string | null = null;
  private hoverWorld: Vec2 | null = null;
  private cursorScreen: { x: number; y: number } | null = null;
  private shiftHeld = false;
  private targetingMode: TargetingModeUI | null = null;

  // Tab Overhead Tap (<220ms toggle) vs Hold (>220ms Quick-Peek)
  private tabDownAt = 0;
  private tabPrevOverhead = false;

  // RMB-drag free pan & Alt+LMB-drag yaw orbit
  private dragMode: 'none' | 'pan' | 'orbit' = 'none';
  private dragStartX = 0;
  private dragStartY = 0;
  private dragLastX = 0;
  private dragLastY = 0;
  private dragMoved = false;

  private keysHeld = new Set<string>();
  private suppressedPanKeys = new Set<string>();
  private toastTimeout: number | null = null;

  // DOM refs
  private elVersionBadge = document.getElementById('version-badge');
  private elLabMenuBtn = document.getElementById('btn-lab-menu') as HTMLButtonElement | null;
  private elLabMenuModal = document.getElementById('lab-menu-modal');
  private elOutcomeLabBtn = document.getElementById('btn-outcome-lab') as HTMLButtonElement | null;
  private elScenarioName = document.getElementById('scenario-name')!;
  private elTickClock = document.getElementById('tick-clock')!;
  private elPhaseBtn = document.getElementById('btn-pause-toggle')!;
  private elPhaseLabel = document.getElementById('phase-label')!;
  private elOverheadBtn = document.getElementById('btn-overhead-toggle') as HTMLButtonElement | null;
  private elOverheadLabel = document.getElementById('overhead-label');
  private elRemainingTime = document.getElementById('remaining-time')!;
  private elTimeLegend = document.getElementById('time-legend')!;
  private elObjective = document.getElementById('objective-text')!;
  private elView3dBtn = document.getElementById('btn-view-3d') as HTMLButtonElement | null;
  private elView2dBtn = document.getElementById('btn-view-2d') as HTMLButtonElement | null;
  private elSfxBtn = document.getElementById('btn-sfx-toggle') as HTMLButtonElement | null;
  private elBgmBtn = document.getElementById('btn-bgm-toggle') as HTMLButtonElement | null;
  private elTeamAutoBtn = document.getElementById('btn-team-auto') as HTMLButtonElement | null;
  private elAutopauseBtn = document.getElementById('btn-autopause-settings')!;
  private elAutopauseCount = document.getElementById('autopause-count')!;
  private elAutopausePopover = document.getElementById('autopause-popover')!;
  private elControlsBtn = document.getElementById('btn-controls-toggle')!;
  private elControlsPopover = document.getElementById('controls-popover')!;
  private elAutopauseBanner = document.getElementById('autopause-banner')!;
  private elContextHint = document.getElementById('context-hint')!;
  private elToast = document.getElementById('error-toast')!;
  private elSquadDeck = document.getElementById('squad-deck')!;
  private elSkillTooltip = document.getElementById('skill-tooltip') as HTMLElement | null;

  // Floating Top-Right Target Inspector refs
  private elTargetInspector = document.getElementById('target-inspector')!;
  private elInspTitle = document.getElementById('insp-title')!;
  private elInspPin = document.getElementById('insp-pin') as HTMLButtonElement;
  private elInspClose = document.getElementById('insp-close') as HTMLButtonElement;
  private elInspBadges = document.getElementById('insp-badges')!;
  private elInspBars = document.getElementById('insp-bars')!;
  private elInspDetail = document.getElementById('insp-detail')!;
  private elInspCast = document.getElementById('insp-cast')!;
  private elFlankBtn = document.getElementById('btn-flank') as HTMLButtonElement;

  private elOutcomeModal = document.getElementById('outcome-modal')!;
  private elOutcomeTitle = document.getElementById('outcome-title')!;
  private elOutcomeSummary = document.getElementById('outcome-summary')!;
  private elOutcomeStats = document.getElementById('outcome-stats')!;

  private constructor(
    tuning: TuningConfig,
    scenario: ScenarioConfig,
    levelRepo: BrowserLevelRepository,
    activeLevel: ActiveLevelInfo,
    openMenuOnBoot: boolean
  ) {
    this.levelRepo = levelRepo;
    this.activeLevel = activeLevel;
    this.engine = createCombat(tuning, scenario);
    this.dsl = new DslController(this.engine);
    this.selectedActorId = scenario.allies[0]?.id ?? 'ally_ren';
    this.dsl.selectedActorId = this.selectedActorId;
    this.autopause = new BrowserAutopauseEvaluator(this.getObs());

    const host = document.getElementById('canvas-host')!;
    let webgl = document.getElementById('combat-webgl') as HTMLCanvasElement | null;
    let overlay = document.getElementById('combat-overlay') as HTMLCanvasElement | null;
    if (!webgl || !overlay) {
      host.innerHTML = '';
      webgl = document.createElement('canvas');
      webgl.id = 'combat-webgl';
      webgl.className = 'combat-webgl';
      webgl.setAttribute('aria-hidden', 'true');
      overlay = document.createElement('canvas');
      overlay.id = 'combat-overlay';
      overlay.className = 'combat-canvas';
      overlay.setAttribute('data-testid', 'combat-canvas');
      overlay.tabIndex = 0;
      overlay.setAttribute('aria-label', 'Combat arena');
      host.appendChild(webgl);
      host.appendChild(overlay);
    }
    this.webglCanvas = webgl;
    this.overlayCanvas = overlay;

    if (this.elLabMenuModal) {
      this.labMenu = new LabMenuUI(this.elLabMenuModal, this.levelRepo, {
        getCurrentLevel: () => this.activeLevel,
        getCurrentContent: () => ({ tuning: this.engine.tuning, scenario: this.engine.scenario }),
        getCurrentObservation: () => this.getObs(),
        onLaunchLevel: (levelId, variantId) => this.loadLevelById(levelId, variantId ?? undefined),
        onApplyVariant: (variantId) => this.loadVariantById(variantId),
        onExportReplay: () => this.engine.exportReplay(),
        onVerifyReplay: (rep) => verifyReplay(rep),
        onLoadReplay: (rep) => window.__ROBOT_RPG__.loadReplay(rep),
        onRunDslScript: (src) => {
          const res = window.__ROBOT_RPG__.exec(src);
          return {
            ok: res.ok,
            message: res.ok ? 'OK' : `Line ${res.error?.line ?? 0}: ${res.error?.message ?? 'Error'}`,
          };
        },
        onClose: () => {
          this.domExclusionsDirty = true;
          this.markRenderDirty();
        },
      });
    }

    this.playbackClock.pause(performance.now());
    const initialMode = this.readInitialViewMode();
    this.activateView(initialMode, false);

    this.bindDomControls();
    this.bindInputEvents();
    this.bindHudResizeObserver();
    this.exposeWindowApi();
    this.syncUi();
    this.view.setPaused(true, true);
    this.view.fitArena(scenario.arena.width, scenario.arena.depth, this.getDomExclusions(true));
    this.renderFrame(16);

    if (openMenuOnBoot && this.labMenu) {
      void this.labMenu.openMenu('gallery');
    }

    this.lastLoopMs = performance.now();
    this.rafId = requestAnimationFrame(this.loop);
  }

  private getDefaultAllyId(): string {
    return this.engine.scenario.allies[0]?.id ?? 'ally_ren';
  }

  private updateUrlLevelParam(levelId: string | null, variantId?: string | null): void {
    try {
      const url = new URL(window.location.href);
      if (levelId && levelId !== 'first_breach') {
        url.searchParams.set('level', levelId);
      } else {
        url.searchParams.delete('level');
      }
      if (variantId && variantId !== 'default') {
        url.searchParams.set('variant', variantId);
      } else {
        url.searchParams.delete('variant');
      }
      window.history.replaceState(window.history.state, '', url.toString());
    } catch {
      // Ignore history errors in restricted origins
    }
  }

  private swapEncounter(
    tuning: TuningConfig,
    scenario: ScenarioConfig,
    activeLevel: ActiveLevelInfo,
    updateUrl = true
  ): Observation {
    this.prevObs = null;
    this.engine = createCombat(tuning, scenario);
    this.engineCreationCount++;
    this.dsl = new DslController(this.engine);
    this.activeLevel = activeLevel;
    this.invalidateObs();

    // Force full bottom dock rebuild for the new squad / skills / tactics
    this.squadCardOrder = [];
    this.dockCardRefs.clear();

    this.selectedActorId = this.getDefaultAllyId();
    this.dsl.selectedActorId = this.selectedActorId;
    this.inspectedUnitId = null;
    this.inspectorPinned = false;
    this.flankEnemyId = null;
    this.clearTransientUiState();
    this.clearEncounterTracking();
    this.audioBridge.onReset();
    this.playbackClock.pause(performance.now());
    this.view.setPaused(true, true);
    this.autopause.rebase(this.getObs(), true);
    this.showAutopauseBanner = false;
    this.secondaryCausesExpanded = false;
    if (updateUrl) {
      this.updateUrlLevelParam(activeLevel.id, activeLevel.variantId);
    }
    this.syncUi();
    this.view.resize();
    this.view.fitArena(scenario.arena.width, scenario.arena.depth, this.getDomExclusions(true));
    this.renderFrame(16);
    this.labMenu?.refresh();
    return this.getObs();
  }

  private async loadLevelById(levelId: string, variantId?: string): Promise<Observation> {
    const reqSeq = ++this.loadRequestSeq;
    const pkg = await this.levelRepo.loadLevelPackage(levelId, variantId ?? null);
    if (reqSeq !== this.loadRequestSeq) {
      return this.getObs();
    }
    const info: ActiveLevelInfo = {
      id: pkg.manifest.id,
      version: pkg.manifest.version,
      displayName: pkg.manifest.displayName,
      variantId: pkg.variantId,
      schemaVersion: pkg.tuning.schemaVersion,
      ruleset: pkg.tuning.ruleset,
      manifest: pkg.manifest,
    };
    return this.swapEncounter(pkg.tuning as TuningConfig, pkg.scenario as ScenarioConfig, info, true);
  }

  private async loadVariantById(variantId: string): Promise<Observation> {
    const normalized = variantId === 'default' ? undefined : variantId;
    return this.loadLevelById(this.activeLevel.id, normalized);
  }

  private loadCustomContentInternal(
    tuning: TuningConfig,
    scenario: ScenarioConfig,
    label?: string
  ): Observation {
    this.loadRequestSeq++;
    const displayName = label ?? scenario.displayName;
    const syntheticManifest: LevelPackageManifest = {
      packageVersion: 1,
      id: scenario.id,
      version: '1.0.0-custom',
      displayName,
      subtitle: 'Custom Lab Encounter',
      category: 'custom',
      tags: ['custom', `v${tuning.schemaVersion}`],
      author: 'Lab User',
      description: `Custom in-memory encounter (${scenario.allies.length} allies vs ${scenario.enemies.length} enemies).`,
      tuningFile: 'tuning.json',
      scenarioFile: 'scenario.json',
      variants: {},
      replays: [],
    };
    const info: ActiveLevelInfo = {
      id: scenario.id,
      version: '1.0.0-custom',
      displayName,
      variantId: null,
      schemaVersion: tuning.schemaVersion,
      ruleset: tuning.ruleset,
      manifest: syntheticManifest,
    };
    return this.swapEncounter(tuning, scenario, info, false);
  }

  private getObs(): Observation {
    if (!this.cachedObs) {
      this.cachedObs = this.engine.observe();
    }
    return this.cachedObs;
  }

  private invalidateObs(): void {
    this.cachedObs = null;
  }

  private markRenderDirty(): void {
    this.renderDirty = true;
  }

  private readInitialViewMode(): ViewMode {
    try {
      const requested = new URL(window.location.href).searchParams.get('view');
      return requested === '2d' ? '2d' : '3d';
    } catch {
      return '3d';
    }
  }

  private updateUrlViewParam(mode: ViewMode): void {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('view', mode);
      window.history.replaceState(window.history.state, '', url.toString());
    } catch {
      // Ignore history errors in restricted origins
    }
  }

  private getOrCreate2dView(): TopDownCombatView {
    if (!this.view2d) {
      this.view2d = new TopDownCombatView(this.overlayCanvas);
    }
    return this.view2d;
  }

  private activateView(mode: ViewMode, updateUrl: boolean): void {
    if (mode !== '3d' && mode !== '2d') {
      throw new TypeError(`Invalid view mode: ${String(mode)}. Expected '3d' or '2d'.`);
    }
    this.keysHeld.clear();
    this.suppressedPanKeys.clear();

    let effective: ViewMode = mode;
    let fallbackToastMessage: string | null = null;
    if (mode === '3d') {
      if (!this.view3d) {
        try {
          this.view3d = new ThreeCombatView(
            this.webglCanvas,
            this.overlayCanvas,
            this.getObs()
          );
        } catch (err) {
          console.warn('[CombatBrowserController] WebGL initialization failed; falling back to 2D:', err);
          effective = '2d';
          fallbackToastMessage = 'WebGL unavailable — switched to 2D Tactical Mode (click to dismiss)';
        }
      }
    }

    if (effective === '3d' && this.view3d) {
      this.webglCanvas.style.display = 'block';
      this.view3d.setActive(true);
      this.view2d?.setActive(false);
      this.view = this.view3d;
    } else {
      this.webglCanvas.style.display = 'none';
      const v2 = this.getOrCreate2dView();
      v2.setActive(true);
      this.view3d?.setActive(false);
      this.view = v2;
    }

    this.viewMode = effective;
    this.view.resize();
    this.view.fitArena(
      this.engine.scenario.arena.width,
      this.engine.scenario.arena.depth,
      this.getDomExclusions(true)
    );
    if (updateUrl) {
      this.updateUrlViewParam(effective);
    }
    if (fallbackToastMessage) {
      this.showToast(fallbackToastMessage, true, true);
    }
  }

  setViewMode(mode: ViewMode): void {
    if (mode !== '3d' && mode !== '2d') {
      throw new TypeError(`Invalid view mode: ${String(mode)}. Expected '3d' or '2d'.`);
    }
    if (mode === this.viewMode && this.view) return;
    this.activateView(mode, true);
    this.refreshHoverFromCursor();
    this.syncUi();
    this.renderFrame(16);
  }

  private setOverhead(on: boolean, instant = false): void {
    if (this.viewMode === '3d' && this.view.setOverhead) {
      this.view.setOverhead(on, instant);
      this.syncOverheadButton();
      this.markRenderDirty();
    }
  }

  private bindHudResizeObserver(): void {
    if (typeof ResizeObserver === 'undefined') return;
    this.hudResizeObserver = new ResizeObserver(() => {
      if (!this.view) return;
      this.domExclusionsDirty = true;
      this.view.resize();
      this.view.updateSafeBounds(this.getDomExclusions(true));
      this.markRenderDirty();
    });
    for (const id of ['hud-top', 'hud-bottom', 'target-inspector']) {
      const el = document.getElementById(id);
      if (el) this.hudResizeObserver.observe(el);
    }
  }

  static async boot(): Promise<CombatBrowserController> {
    const repo = new BrowserLevelRepository();
    let levelParam: string | null = null;
    let variantParam: string | null = null;
    let openMenuOnBoot = false;
    try {
      const params = new URL(window.location.href).searchParams;
      levelParam = params.get('level');
      variantParam = params.get('variant');
      openMenuOnBoot = params.get('menu') === '1' || params.get('menu') === 'true';
    } catch {
      // Ignore URL errors
    }

    const requestedLevel = levelParam ?? 'first_breach';
    try {
      const pkg = await repo.loadLevelPackage(requestedLevel, variantParam);
      const info: ActiveLevelInfo = {
        id: pkg.manifest.id,
        version: pkg.manifest.version,
        displayName: pkg.manifest.displayName,
        variantId: pkg.variantId,
        schemaVersion: pkg.tuning.schemaVersion,
        ruleset: pkg.tuning.ruleset,
        manifest: pkg.manifest,
      };
      return new CombatBrowserController(
        pkg.tuning as TuningConfig,
        pkg.scenario as ScenarioConfig,
        repo,
        info,
        openMenuOnBoot
      );
    } catch (err) {
      if (levelParam && levelParam !== 'first_breach') {
        console.warn(
          `[CombatBrowserController] Failed to load level "${levelParam}"; falling back to First Breach:`,
          err
        );
      } else if (variantParam) {
        console.warn(
          `[CombatBrowserController] Failed to load First Breach variant "${variantParam}"; falling back to default:`,
          err
        );
      }
    }

    const fb = await repo.loadLegacyFirstBreach();
    const fbInfo: ActiveLevelInfo = {
      id: 'first_breach',
      version: FALLBACK_FIRST_BREACH_MANIFEST.version,
      displayName: fb.scenario.displayName,
      variantId: null,
      schemaVersion: fb.tuning.schemaVersion,
      ruleset: fb.tuning.ruleset,
      manifest: FALLBACK_FIRST_BREACH_MANIFEST,
    };
    return new CombatBrowserController(
      fb.tuning as TuningConfig,
      fb.scenario as ScenarioConfig,
      repo,
      fbInfo,
      openMenuOnBoot
    );
  }

  private getDomExclusions(force = false): DomExclusion[] {
    if (!force && !this.domExclusionsDirty && this.cachedDomExclusions.length > 0) {
      return this.cachedDomExclusions;
    }
    const canvasRect = this.view.getCanvas().getBoundingClientRect();
    const out: DomExclusion[] = [];
    for (const id of DOM_EXCLUSION_IDS) {
      const el = document.getElementById(id);
      if (!el || el.classList.contains('hidden')) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      out.push({
        id,
        x: r.left - canvasRect.left,
        y: r.top - canvasRect.top,
        w: r.width,
        h: r.height,
      });
    }
    this.cachedDomExclusions = out;
    this.domExclusionsDirty = false;
    return out;
  }

  private recordEncounterEvents(events: ReadonlyArray<CombatEvent>): void {
    if (events.length === 0) return;
    for (const ev of events) {
      if (ev.type === 'skill_start' && ev.actionId !== null && ev.skillId) {
        this.originalMarks.set(ev.actionId, {
          actionId: ev.actionId,
          skillId: ev.skillId,
          targetId: ev.targetId,
          targetPos:
            ev.footprint?.kind === 'circle' && ev.footprint.originRadius === 0
              ? { ...ev.footprint.center }
              : ev.to
                ? { x: ev.to.x, z: ev.to.z }
                : null,
          startedTick: ev.tick,
        });
      }
    }
  }

  private consumeNewEvents(events?: ReadonlyArray<CombatEvent>, silentAudio = false): void {
    const source = events ?? this.engine.getAllEvents();
    const fresh: CombatEvent[] = [];
    for (const ev of source) {
      if (ev.id > this.lastProcessedEventId) {
        fresh.push(ev);
      }
    }
    if (fresh.length === 0) return;
    fresh.sort((a, b) => a.id - b.id);
    this.lastProcessedEventId = fresh[fresh.length - 1].id;
    this.recordEncounterEvents(fresh);
    this.audioBridge.onEvents(fresh, this.engine.getState().result, silentAudio);
  }

  private clearEncounterTracking(): void {
    this.originalMarks.clear();
    this.lastProcessedEventId = 0;
  }

  private clearToast(): void {
    if (this.toastTimeout !== null) {
      window.clearTimeout(this.toastTimeout);
      this.toastTimeout = null;
    }
    this.elToast.classList.add('hidden');
    this.domExclusionsDirty = true;
  }

  private clearTransientUiState(): void {
    this.targetingMode = null;
    this.hoverUnitId = null;
    this.hoverWorld = null;
    this.cursorScreen = null;
    this.keysHeld.clear();
    this.shiftHeld = false;
    this.dragMode = 'none';
    this.overlayCanvas.classList.remove('aiming', 'dragging');
    this.clearToast();
  }

  private isPopoverTarget(el: EventTarget | null): boolean {
    if (!(el instanceof Element)) return false;
    return this.elAutopausePopover.contains(el) || this.elControlsPopover.contains(el);
  }

  private isEditableTarget(el: EventTarget | null): boolean {
    if (!(el instanceof HTMLElement)) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  private isCombatFocusTarget(el: EventTarget | null): boolean {
    return (
      el === null ||
      el === document.body ||
      el === document.documentElement ||
      el === this.view.getCanvas()
    );
  }

  private selectAlly(id: string): void {
    const obs = this.getObs();
    const ally = obs.units.find((u) => u.id === id && u.team === 'ally');
    if (!ally) return;
    this.selectedActorId = ally.id;
    this.dsl.selectedActorId = ally.id;
    this.targetingMode = null;
    this.overlayCanvas.classList.remove('aiming');
    if (!this.inspectorPinned) {
      this.inspectedUnitId = null;
      this.domExclusionsDirty = true;
    }
    this.hoverAnimUntilMs = performance.now() + 260;
    this.refreshHoverFromCursor();
    this.syncUi();
    this.renderFrame(16);
  }

  private inspectUnit(id: string | null, obs?: Observation): void {
    this.inspectedUnitId = id;
    this.domExclusionsDirty = true;
    if (!id) return;
    const currentObs = obs ?? this.getObs();
    const unit = currentObs.units.find((u) => u.id === id && u.alive);
    if (unit && unit.team === 'enemy') {
      this.flankEnemyId = id;
    }
  }

  private getLivingFlankTarget(obs: Observation): UnitObservation | null {
    if (this.flankEnemyId) {
      const curr = obs.units.find((u) => u.id === this.flankEnemyId && u.team === 'enemy' && u.alive);
      if (curr) return curr;
      this.flankEnemyId = null;
    }
    if (this.inspectedUnitId) {
      const inspEnemy = obs.units.find((u) => u.id === this.inspectedUnitId && u.team === 'enemy' && u.alive);
      if (inspEnemy) {
        this.flankEnemyId = inspEnemy.id;
        return inspEnemy;
      }
    }
    return obs.units.find((u) => u.team === 'enemy' && u.alive) ?? null;
  }

  private exposeWindowApi(): void {
    const self = this;
    window.__ROBOT_RPG_LAYOUT__ = () => self.view.getLayoutSnapshot();
    window.__ROBOT_RPG__ = {
      get version(): '5.0.0' | '6.0.0' {
        return self.engine.tuning.schemaVersion === 6 ? '6.0.0' : '5.0.0';
      },
      get ruleset(): RulesetId {
        return self.engine.tuning.ruleset;
      },

      observe(): Observation {
        return self.getObs();
      },
      observeText(mode: 'compact' | 'full' = 'compact'): string {
        const obs = self.getObs();
        return mode === 'full' ? formatFull(obs) : formatCompact(obs);
      },
      exec(source: string): DslExecutionResult {
        self.prevObs = null;
        const res = self.dsl.exec(source);
        self.invalidateObs();
        self.selectedActorId = self.dsl.selectedActorId;

        let lastResetIdx = -1;
        let hasAdvance = false;
        for (let i = 0; i < res.results.length; i++) {
          const r = res.results[i];
          if (typeof r === 'object' && r !== null) {
            const rec = r as { kind?: string; advancedTicks?: unknown; reason?: unknown };
            if (rec.kind === 'reset') lastResetIdx = i;
            if (typeof rec.advancedTicks === 'number' && typeof rec.reason === 'string') {
              hasAdvance = true;
            }
          }
        }

        const tickAfter = self.engine.getState().tick;

        if (lastResetIdx >= 0) {
          self.inspectedUnitId = null;
          self.inspectorPinned = false;
          self.flankEnemyId = null;
          self.clearTransientUiState();
          self.clearEncounterTracking();
          self.audioBridge.onReset();
          self.pause(false);
          self.autopause.rebase(self.getObs(), true);
          self.consumeNewEvents(undefined, true);
        } else {
          self.consumeNewEvents(undefined, true);
          if (hasAdvance) self.pause(false);
          self.autopause.rebase(self.getObs(), false);
        }

        for (let i = res.results.length - 1; i > lastResetIdx; i--) {
          const r = res.results[i] as Partial<AdvanceResult> | null;
          if (
            r &&
            typeof r === 'object' &&
            r.reason === 'autopause' &&
            Array.isArray(r.triggerIds) &&
            r.triggerIds.length > 0 &&
            typeof r.endTick === 'number'
          ) {
            const ev = self.autopause.recordDslAutopause(r as AdvanceResult);
            if (ev && ev.tick === tickAfter && self.engine.getState().result === 'running') {
              self.pause(true);
              self.showAutopauseBanner = true;
              self.secondaryCausesExpanded = false;
            }
            break;
          }
        }

        self.refreshHoverFromCursor();
        self.syncUi();
        self.renderFrame(16);
        return res;
      },
      advance(ticks: number): AdvanceResult {
        self.prevObs = null;
        self.pause(false);
        const res = self.dsl.advanceWithAutopause(ticks, null);
        self.invalidateObs();
        self.consumeNewEvents(res.events, true);
        self.autopause.rebase(self.getObs(), false);
        if (res.reason === 'autopause' && res.triggerIds.length > 0 && self.engine.getState().result === 'running') {
          self.autopause.recordDslAutopause(res);
          self.showAutopauseBanner = true;
          self.secondaryCausesExpanded = false;
        }
        self.refreshHoverFromCursor();
        self.syncUi();
        self.renderFrame(16);
        return res;
      },
      preview(source: string): PreviewResult {
        return self.dsl.previewSource(source);
      },
      pause(): void {
        self.pause(false);
      },
      resume(): void {
        self.resume();
      },
      isPaused(): boolean {
        return self.playbackClock.isPaused();
      },
      isTeamAuto(): boolean {
        return self.getObs().teamAutoMode;
      },
      setTeamAuto(enabled: boolean): void {
        const res = self.engine.issue({ kind: 'set_team_auto', enabled });
        self.invalidateObs();
        if (res.ok) self.consumeNewEvents(res.events, true);
        self.syncUi();
        self.renderFrame(16);
      },
      setTactic(actorId: string, tacticId: string): void {
        const res = self.engine.issue({ kind: 'set_tactic', actorId, tacticId });
        self.invalidateObs();
        if (!res.ok) self.showToast(`${res.code}: ${res.message}`, true);
        else self.consumeNewEvents(res.events, true);
        self.syncUi();
        self.renderFrame(16);
      },
      getViewMode(): ViewMode {
        return self.viewMode;
      },
      setViewMode(mode: ViewMode): void {
        self.setViewMode(mode);
      },
      isOverhead(): boolean {
        return self.view.isOverhead ? self.view.isOverhead() : self.viewMode === '2d';
      },
      setOverhead(on: boolean, instant = false): void {
        self.setOverhead(on, instant);
      },
      async waitForModels(): Promise<void> {
        await self.view.waitForModels();
        const imgs = Array.from(document.querySelectorAll<HTMLImageElement>('img.dock-portrait'));
        await Promise.all(
          imgs.map(async (img) => {
            if (img.complete) {
              if (img.naturalWidth === 0) {
                throw new Error(`Portrait failed to load: ${img.src}`);
              }
              try {
                await img.decode();
              } catch {
                // Ignore already-decoded errors
              }
              return;
            }
            await new Promise<void>((resolve, reject) => {
              img.addEventListener('load', () => resolve(), { once: true });
              img.addEventListener('error', () => reject(new Error(`Portrait failed: ${img.src}`)), { once: true });
            });
            if (img.naturalWidth === 0) {
              throw new Error(`Portrait decoded with zero width: ${img.src}`);
            }
          })
        );
      },
      pickUnits(xCss: number, yCss: number, teamFilter: 'ally' | 'enemy' | null = null): string[] {
        return self.hitTestUnitsWithPriority(xCss, yCss, teamFilter).map((u) => u.id);
      },
      getDebugMetrics(): {
        engineCreationCount: number;
        rendererMemory: { geometries: number; textures: number } | null;
      } {
        return {
          engineCreationCount: self.engineCreationCount,
          rendererMemory: self.view3d ? self.view3d.getRendererMemory() : null,
        };
      },
      getCameraState(): CameraInspection {
        return self.view.getCameraInspection();
      },
      refitCamera(): void {
        self.refitCamera();
      },
      snapCamera(): void {
        self.view.snapCamera();
        self.renderFrame(16);
      },
      projectWorld(xMm: number, zMm: number, yMm = 0): ScreenPoint {
        return self.view.worldToScreen(xMm, zMm, yMm);
      },
      pickGround(xCss: number, yCss: number): Vec2 | null {
        return self.view.screenToWorld(xCss, yCss);
      },
      getAudioState(): AudioStateSnapshot {
        return self.audioBridge.getState();
      },
      getPlaybackSpeed(): PlaybackSpeed {
        return self.playbackClock.getSpeed();
      },
      setPlaybackSpeed(speed: PlaybackSpeed): void {
        self.playbackClock.setSpeed(
          speed,
          performance.now(),
          !document.hidden,
          self.engine.getState().result === 'running'
        );
        self.syncUi();
        self.renderFrame(16);
      },
      getAutopauseConfig(): BrowserAutopause {
        return self.autopause.getConfig();
      },
      setAutopauseConfig(patch: Partial<BrowserAutopause>): void {
        self.autopause.setConfig(patch);
        self.syncUi();
        self.renderFrame(16);
      },
      getLastAutopauseEvent(): BrowserPauseEvent | null {
        return self.autopause.getLastEvent();
      },
      reset(): Observation {
        self.resetEncounter();
        return self.getObs();
      },
      exportReplay(): CombatReplay {
        return self.engine.exportReplay();
      },
      verifyReplay(replay: CombatReplay): VerificationResult {
        return verifyReplay(replay);
      },
      loadReplay(replay: CombatReplay): Observation {
        const prevArena = {
          width: self.engine.scenario.arena.width,
          depth: self.engine.scenario.arena.depth,
        };
        const playback = runAndVerifyReplay(replay);
        if (!playback.verification.ok || !playback.engine) {
          if (isLegacyV3ReplayMismatch(playback.verification)) {
            throw new Error(
              `${LEGACY_V3_REPLAY_MESSAGE} (${playback.verification.mismatchPath ?? ''})`
            );
          }
          throw new Error(`Replay verification failed at ${playback.verification.mismatchPath ?? ''}`);
        }
        self.loadRequestSeq++;
        self.engine = playback.engine;
        self.dsl = new DslController(playback.engine, playback.lastStepEvents);
        const repScenario = playback.engine.scenario;
        const repTuning = playback.engine.tuning;
        const reuseManifest =
          self.activeLevel.id === repScenario.id && self.activeLevel.manifest
            ? self.activeLevel.manifest
            : {
                packageVersion: 1 as const,
                id: repScenario.id,
                version: 'replay',
                displayName: repScenario.displayName,
                subtitle: 'Verified Replay',
                category: (repScenario.id === 'first_breach' ? 'reference' : 'custom') as 'reference' | 'custom',
                tags: ['replay', `v${repTuning.schemaVersion}`],
                author: 'Replay',
                description: `Loaded verified replay for ${repScenario.displayName} (${repTuning.ruleset}).`,
                tuningFile: 'tuning.json',
                scenarioFile: 'scenario.json',
                variants: {},
                replays: [],
              };
        self.activeLevel = {
          id: repScenario.id,
          version: reuseManifest.version,
          displayName: repScenario.displayName,
          variantId: self.activeLevel.id === repScenario.id ? self.activeLevel.variantId : null,
          schemaVersion: repTuning.schemaVersion,
          ruleset: repTuning.ruleset,
          manifest: reuseManifest,
        };
        self.invalidateObs();
        self.squadCardOrder = [];
        self.dockCardRefs.clear();
        self.clearTransientUiState();
        self.inspectedUnitId = null;
        self.inspectorPinned = false;
        self.flankEnemyId = null;
        self.selectedActorId = self.getDefaultAllyId();
        self.dsl.selectedActorId = self.selectedActorId;
        self.clearEncounterTracking();
        self.prevObs = null;
        self.consumeNewEvents(playback.engine.getAllEvents(), true);
        self.audioBridge.onReplayLoaded(self.getObs());
        self.pause(false, true);
        self.autopause.rebase(self.getObs(), true);
        self.syncUi();
        const nextArena = playback.engine.scenario.arena;
        if (prevArena.width !== nextArena.width || prevArena.depth !== nextArena.depth) {
          self.view.fitArena(nextArena.width, nextArena.depth, self.getDomExclusions(true));
        }
        self.renderFrame(16);
        self.labMenu?.refresh();
        return self.getObs();
      },
      getContent(): { tuning: TuningConfig; scenario: ScenarioConfig } {
        return {
          tuning: JSON.parse(JSON.stringify(self.engine.tuning)) as TuningConfig,
          scenario: JSON.parse(JSON.stringify(self.engine.scenario)) as ScenarioConfig,
        };
      },
      listLevels(): Promise<LevelCatalogEntry[]> {
        return self.levelRepo.listLevels(false);
      },
      getCurrentLevel() {
        return {
          id: self.activeLevel.id,
          version: self.activeLevel.version,
          displayName: self.activeLevel.displayName,
          variantId: self.activeLevel.variantId,
          schemaVersion: self.engine.tuning.schemaVersion,
          ruleset: self.engine.tuning.ruleset,
        };
      },
      loadLevel(levelId: string, variantId?: string): Promise<Observation> {
        return self.loadLevelById(levelId, variantId);
      },
      loadCustomContent(tuning: TuningConfig, scenario: ScenarioConfig, label?: string): Observation {
        return self.loadCustomContentInternal(tuning, scenario, label);
      },
      getVariants(): Array<{ id: string; displayName: string; description: string }> {
        const variants = self.activeLevel.manifest?.variants ?? {};
        return [
          { id: 'default', displayName: 'Baseline', description: 'Standard level baseline tuning.' },
          ...Object.entries(variants).map(([id, v]) => ({
            id,
            displayName: v.displayName,
            description: v.description,
          })),
        ];
      },
      loadVariant(variantId: string): Promise<Observation> {
        return self.loadVariantById(variantId);
      },
      openLabMenu(): void {
        if (self.labMenu) {
          void self.labMenu.openMenu('gallery');
        }
      },
      closeLabMenu(): void {
        self.labMenu?.close();
      },
      isLabMenuOpen(): boolean {
        return Boolean(self.labMenu?.isOpen());
      },
    };
  }

  private pause(keepBanner = false, snapCamera = false, playCue = false): void {
    const wasPaused = this.playbackClock.isPaused();
    this.prevObs = null;
    this.playbackClock.pause(performance.now());
    this.view.setPaused(true, snapCamera); // 0ms, 0°, 0px pause-in-place!
    if (!wasPaused || playCue) {
      this.audioBridge.onPauseStateChange(true, playCue && !wasPaused);
    }
    if (!keepBanner) {
      this.showAutopauseBanner = false;
      this.secondaryCausesExpanded = false;
    }
    this.syncUi();
    this.renderFrame(16);
  }

  private resume(playCue = false): void {
    if (this.engine.getState().result !== 'running') return;
    if (document.hidden || !this.playbackClock.isPaused()) return;
    if (this.playbackClock.resume(performance.now(), true, !document.hidden)) {
      this.view.setPaused(false, false); // 0ms, 0°, 0px resume-in-place!
      this.audioBridge.onPauseStateChange(false, playCue);
      this.showAutopauseBanner = false;
      this.secondaryCausesExpanded = false;
      this.syncUi();
      this.renderFrame(16);
    }
  }

  private togglePause(): void {
    if (this.playbackClock.isPaused()) this.resume(true);
    else this.pause(false, false, true);
  }

  private resetEncounter(): void {
    this.prevObs = null;
    this.dsl.reset();
    this.invalidateObs();
    this.selectedActorId = this.getDefaultAllyId();
    this.dsl.selectedActorId = this.selectedActorId;
    this.inspectedUnitId = null;
    this.inspectorPinned = false;
    this.flankEnemyId = null;
    this.clearTransientUiState();
    this.clearEncounterTracking();
    this.audioBridge.onReset();
    this.playbackClock.pause(performance.now());
    this.view.setPaused(true, true);
    this.autopause.rebase(this.getObs(), true);
    this.showAutopauseBanner = false;
    this.secondaryCausesExpanded = false;
    this.syncUi();
    this.view.fitArena(
      this.engine.scenario.arena.width,
      this.engine.scenario.arena.depth,
      this.getDomExclusions(true)
    );
    this.renderFrame(16);
  }

  private dismissToast(): void {
    if (this.toastTimeout !== null) {
      window.clearTimeout(this.toastTimeout);
      this.toastTimeout = null;
    }
    if (!this.elToast.classList.contains('hidden')) {
      this.elToast.classList.add('hidden');
      this.domExclusionsDirty = true;
      this.markRenderDirty();
    }
  }

  private showToast(message: string, isError = true, dismissible = false): void {
    this.elToast.textContent = message;
    this.elToast.classList.remove('hidden', 'ok', 'err');
    this.elToast.classList.add(isError ? 'err' : 'ok');
    this.elToast.style.pointerEvents = dismissible ? 'auto' : '';
    this.elToast.style.cursor = dismissible ? 'pointer' : '';
    this.elToast.onclick = dismissible ? () => this.dismissToast() : null;
    this.domExclusionsDirty = true;
    if (this.toastTimeout !== null) window.clearTimeout(this.toastTimeout);
    this.toastTimeout = window.setTimeout(() => {
      this.toastTimeout = null;
      this.elToast.classList.add('hidden');
      this.domExclusionsDirty = true;
      this.markRenderDirty();
    }, dismissible ? 8000 : 2400);
    this.markRenderDirty();
  }

  private issuePlayerCommand(cmd: QueuableCommand, shiftQueue: boolean): boolean {
    const finalCmd: CombatCommand = shiftQueue
      ? { kind: 'queue', actorId: cmd.actorId, command: cmd }
      : cmd;
    const res = this.engine.issue(finalCmd);
    this.invalidateObs();
    if (!res.ok) {
      this.showToast(`${res.code}: ${res.message}`, true);
      return false;
    }
    this.consumeNewEvents(res.events);
    this.audioBridge.onManualOrderAccepted();
    this.syncUi();
    this.renderFrame(16);
    return true;
  }

  private triggerFlank(shiftQueue: boolean): void {
    const obs = this.getObs();
    const target = this.getLivingFlankTarget(obs);
    if (!target) {
      this.showToast('INVALID_TARGET: No living enemy to flank', true);
      return;
    }
    this.issuePlayerCommand({ kind: 'flank', actorId: this.selectedActorId, targetId: target.id }, shiftQueue);
  }

  private triggerSkillSlot(actorId: string, slot: Slot, shiftQueue: boolean): void {
    // Toggle off if already targeting this exact actor + slot!
    if (this.targetingMode && this.targetingMode.actorId === actorId && this.targetingMode.slot === slot) {
      this.targetingMode = null;
      this.overlayCanvas.classList.remove('aiming');
      this.refreshHoverFromCursor();
      this.syncUi();
      this.renderFrame(16);
      return;
    }

    const obs = this.getObs();
    const unit = obs.units.find((u) => u.id === actorId);
    if (!unit) return;
    if (!unit.alive) {
      this.showToast('ACTOR_DEAD: Selected pilot is down', true);
      return;
    }
    const uCfg = this.engine.tuning.units[unit.unit];
    const skillId = uCfg.skills[slot];
    const sCfg = this.engine.tuning.skills[skillId];
    if (!sCfg) return;

    if (sCfg.target === 'self') {
      this.targetingMode = null;
      this.overlayCanvas.classList.remove('aiming');
      this.issuePlayerCommand(
        { kind: 'cast', actorId, slot, target: { kind: 'self' } },
        shiftQueue
      );
      return;
    }

    // Enter Skill Targeting Mode — locks all medallion hovers & clicks!
    this.targetingMode = {
      actorId,
      slot,
      skillId,
      displayName: sCfg.displayName,
      targetMode: sCfg.target,
      range: sCfg.kind === 'dash' ? (sCfg.maxDisplacement ?? sCfg.range) : getSkillAcquisitionRange(sCfg),
      hoverWorld: null,
      hoverUnitId: null,
      preview: null,
      queuePreview: null,
    };
    this.overlayCanvas.classList.add('aiming');
    this.hoverAnimUntilMs = performance.now() + 260;
    this.refreshHoverFromCursor();
    this.syncUi();
    this.renderFrame(16);
  }

  private updateTargetingPreview(): void {
    if (!this.targetingMode) return;
    const tm = this.targetingMode;
    tm.hoverWorld = this.hoverWorld;
    tm.hoverUnitId = this.hoverUnitId;

    if (tm.targetMode === 'point' || tm.targetMode === 'direction') {
      if (!tm.hoverWorld) {
        tm.preview = null;
        tm.queuePreview = null;
        return;
      }
      const castCmd: QueuableCommand = {
        kind: 'cast',
        actorId: tm.actorId,
        slot: tm.slot,
        target: { kind: 'point', pos: tm.hoverWorld },
      };
      tm.preview = this.engine.preview(castCmd);
      tm.queuePreview = this.shiftHeld
        ? this.engine.preview({ kind: 'queue', actorId: tm.actorId, command: castCmd })
        : null;
    } else if (tm.targetMode === 'enemy' || tm.targetMode === 'ally') {
      const wantTeam = tm.targetMode === 'ally' ? 'ally' : 'enemy';
      const obs = this.getObs();
      const matchedUnit = tm.hoverUnitId
        ? obs.units.find((u) => u.id === tm.hoverUnitId && u.alive && u.team === wantTeam)
        : undefined;
      if (!matchedUnit) {
        tm.hoverUnitId = null;
        tm.preview = null;
        tm.queuePreview = null;
        return;
      }
      const castCmd: QueuableCommand = {
        kind: 'cast',
        actorId: tm.actorId,
        slot: tm.slot,
        target: { kind: 'unit', id: matchedUnit.id },
      };
      tm.preview = this.engine.preview(castCmd);
      tm.queuePreview = this.shiftHeld
        ? this.engine.preview({ kind: 'queue', actorId: tm.actorId, command: castCmd })
        : null;
    }
  }

  /**
   * Strict priority hit resolver (Style Guide §4):
   * 1) Medallion bars (reverse draw order — disabled completely when targeting a skill!)
   * 2) 3D/2D unit bodies (lowest priority!)
   */
  private hitTestUnitsWithPriority(
    screenX: number,
    screenY: number,
    teamFilter: 'ally' | 'enemy' | null = null,
    targetingActive = false
  ): UnitObservation[] {
    const obs = this.getObs();
    const byId = new Map(obs.units.map((u) => [u.id, u]));
    const out: UnitObservation[] = [];
    const seen = new Set<string>();

    // Priority 1: Medallion bars (ONLY when not aiming a skill!)
    if (!targetingActive && this.view.hitTestMedallion) {
      const medId = this.view.hitTestMedallion(screenX, screenY, false);
      if (medId) {
        const medUnit = byId.get(medId);
        if (medUnit && medUnit.alive && (teamFilter === null || medUnit.team === teamFilter)) {
          out.push(medUnit);
          seen.add(medUnit.id);
        }
      }
    }

    // Priority 2 (lowest): 3D/2D unit body hit-test
    const hits = this.view.hitTestUnits(screenX, screenY, obs, teamFilter);
    for (const h of hits) {
      if (seen.has(h.unitId)) continue;
      const u = byId.get(h.unitId);
      if (u && u.alive) {
        out.push(u);
        seen.add(u.id);
      }
    }
    return out;
  }

  private resolveTargetingHover(
    screenX: number,
    screenY: number
  ): { world: Vec2 | null; unitId: string | null; unit: UnitObservation | null } {
    const world = this.view.screenToWorld(screenX, screenY);
    const tm = this.targetingMode;
    const isTargeting = tm !== null;
    const teamFilter: 'ally' | 'enemy' | null =
      tm && (tm.targetMode === 'enemy' || tm.targetMode === 'ally') ? tm.targetMode : null;
    // While aiming a point- or direction-targeted skill, never highlight units via medallion hover
    if (tm && (tm.targetMode === 'point' || tm.targetMode === 'direction')) {
      return { world, unitId: null, unit: null };
    }
    const hits = this.hitTestUnitsWithPriority(screenX, screenY, teamFilter, isTargeting);
    const unit = hits.length > 0 ? hits[0] : null;
    return { world, unitId: unit ? unit.id : null, unit };
  }

  private refreshHoverFromCursor(): void {
    const prevHoverId = this.hoverUnitId;
    if (!this.cursorScreen) {
      this.hoverWorld = null;
      this.hoverUnitId = null;
      if (this.targetingMode) this.updateTargetingPreview();
    } else {
      const resolved = this.resolveTargetingHover(this.cursorScreen.x, this.cursorScreen.y);
      this.hoverWorld = resolved.world;
      this.hoverUnitId = resolved.unitId;
      if (this.targetingMode) this.updateTargetingPreview();
    }
    if (this.hoverUnitId !== prevHoverId) {
      // Smoothly animate the 60ms medallion hover scale transition over the next ~260ms
      this.hoverAnimUntilMs = performance.now() + 260;
      this.overlayCanvas.style.cursor = this.targetingMode
        ? 'crosshair'
        : this.dragMode !== 'none'
          ? 'grabbing'
          : this.hoverUnitId
            ? 'pointer'
            : 'default';
    }
  }

  private refitCamera(): void {
    for (const k of this.keysHeld) this.suppressedPanKeys.add(k);
    this.keysHeld.clear();
    this.shiftHeld = false;
    this.view.resize();
    this.view.fitArena(
      this.engine.scenario.arena.width,
      this.engine.scenario.arena.depth,
      this.getDomExclusions(true)
    );
    this.refreshHoverFromCursor();
    this.renderFrame(16);
  }

  private bindDomControls(): void {
    const sig = this.inputAbort.signal;
    this.elPhaseBtn.addEventListener('click', () => this.togglePause(), { signal: sig });
    this.elOverheadBtn?.addEventListener(
      'click',
      () => {
        const next = !(this.view.isOverhead ? this.view.isOverhead() : false);
        this.setOverhead(next, false);
      },
      { signal: sig }
    );
    this.elView3dBtn?.addEventListener('click', () => this.setViewMode('3d'), { signal: sig });
    this.elView2dBtn?.addEventListener('click', () => this.setViewMode('2d'), { signal: sig });
    this.elSfxBtn?.addEventListener(
      'click',
      () => {
        this.audioBridge.unlock();
        this.audioBridge.toggleSfx();
        this.syncUi();
      },
      { signal: sig }
    );
    this.elBgmBtn?.addEventListener(
      'click',
      () => {
        this.audioBridge.unlock();
        this.audioBridge.toggleBgm();
        this.syncUi();
      },
      { signal: sig }
    );
    this.elTeamAutoBtn?.addEventListener(
      'click',
      () => {
        const next = !this.getObs().teamAutoMode;
        const res = this.engine.issue({ kind: 'set_team_auto', enabled: next });
        this.invalidateObs();
        if (res.ok) this.consumeNewEvents(res.events);
        this.domExclusionsDirty = true;
        this.syncUi();
        this.renderFrame(16);
      },
      { signal: sig }
    );
    document.getElementById('btn-restart')?.addEventListener('click', () => this.resetEncounter(), { signal: sig });
    document.getElementById('btn-refit')?.addEventListener('click', () => this.refitCamera(), { signal: sig });
    document.getElementById('btn-play-again')?.addEventListener('click', () => this.resetEncounter(), { signal: sig });
    this.elLabMenuBtn?.addEventListener(
      'click',
      () => {
        if (!this.labMenu) return;
        if (this.labMenu.isOpen()) this.labMenu.close();
        else void this.labMenu.openMenu('gallery');
      },
      { signal: sig }
    );
    this.elOutcomeLabBtn?.addEventListener(
      'click',
      () => {
        if (!this.labMenu) return;
        void this.labMenu.openMenu('gallery');
      },
      { signal: sig }
    );

    // Target Inspector PIN / Close / Flank controls
    this.elInspPin.addEventListener(
      'click',
      () => {
        this.inspectorPinned = !this.inspectorPinned;
        this.syncTargetInspector(this.getObs());
      },
      { signal: sig }
    );
    this.elInspClose.addEventListener(
      'click',
      () => {
        this.inspectorPinned = false;
        this.inspectedUnitId = null;
        this.domExclusionsDirty = true;
        this.syncTargetInspector(this.getObs());
        this.markRenderDirty();
      },
      { signal: sig }
    );
    this.elFlankBtn.addEventListener(
      'click',
      (e) => {
        this.triggerFlank(e.shiftKey);
      },
      { signal: sig }
    );

    // Full-name tooltip on ellipsized dock skill rows
    if (this.elSkillTooltip) {
      const tip = this.elSkillTooltip;
      this.elSquadDeck.addEventListener(
        'pointermove',
        (e) => {
          const row = (e.target as HTMLElement).closest<HTMLElement>('.sk-row');
          if (!row) {
            tip.style.display = 'none';
            return;
          }
          const nameEl = row.querySelector<HTMLElement>('.sk-name');
          if (nameEl && nameEl.scrollWidth > nameEl.clientWidth + 1) {
            tip.textContent = row.getAttribute('title') ?? '';
            tip.style.display = 'block';
            tip.style.left = `${Math.min(window.innerWidth - 220, Math.max(8, e.clientX + 10))}px`;
            tip.style.top = `${Math.max(8, e.clientY - 30)}px`;
          } else {
            tip.style.display = 'none';
          }
        },
        { signal: sig }
      );
      this.elSquadDeck.addEventListener(
        'pointerleave',
        () => {
          tip.style.display = 'none';
        },
        { signal: sig }
      );
    }

    // Playback speed buttons
    document.querySelectorAll<HTMLButtonElement>('button[data-speed]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          const raw = Number(btn.getAttribute('data-speed'));
          this.playbackClock.setSpeed(
            raw,
            performance.now(),
            !document.hidden,
            this.engine.getState().result === 'running'
          );
          this.syncUi();
          this.renderFrame(16);
        },
        { signal: sig }
      );
    });

    // Autopause settings popover
    this.elAutopauseBtn.addEventListener(
      'click',
      (e) => {
        e.stopPropagation();
        this.autopausePopoverOpen = !this.autopausePopoverOpen;
        if (this.autopausePopoverOpen) this.controlsPopoverOpen = false;
        this.domExclusionsDirty = true;
        this.syncAutopauseControls();
        this.syncControlsPopover();
        this.markRenderDirty();
      },
      { signal: sig }
    );
    this.elAutopausePopover.addEventListener('click', (e) => e.stopPropagation(), { signal: sig });
    this.elAutopausePopover.querySelectorAll<HTMLButtonElement>('button[data-ap-key]').forEach((sw) => {
      sw.addEventListener(
        'click',
        () => {
          const key = sw.getAttribute('data-ap-key') as keyof BrowserAutopause;
          const curr = this.autopause.getConfig();
          this.autopause.setConfig({ [key]: !curr[key] });
          this.syncAutopauseControls();
          this.markRenderDirty();
        },
        { signal: sig }
      );
    });

    // Controls popover
    this.elControlsBtn.addEventListener(
      'click',
      (e) => {
        e.stopPropagation();
        this.controlsPopoverOpen = !this.controlsPopoverOpen;
        if (this.controlsPopoverOpen) this.autopausePopoverOpen = false;
        this.domExclusionsDirty = true;
        this.syncAutopauseControls();
        this.syncControlsPopover();
        this.markRenderDirty();
      },
      { signal: sig }
    );
    this.elControlsPopover.addEventListener('click', (e) => e.stopPropagation(), { signal: sig });

    document.addEventListener(
      'click',
      () => {
        let changed = false;
        if (this.autopausePopoverOpen) {
          this.autopausePopoverOpen = false;
          this.syncAutopauseControls();
          changed = true;
        }
        if (this.controlsPopoverOpen) {
          this.controlsPopoverOpen = false;
          this.syncControlsPopover();
          changed = true;
        }
        if (changed) {
          this.domExclusionsDirty = true;
          this.markRenderDirty();
        }
      },
      { signal: sig }
    );
  }

  private bindInputEvents(): void {
    const canvas = this.overlayCanvas;
    const sig = this.inputAbort.signal;

    const unlockAudio = () => this.audioBridge.unlock();
    window.addEventListener('pointerdown', unlockAudio, { passive: true, signal: sig });
    window.addEventListener('keydown', unlockAudio, { passive: true, signal: sig });

    window.addEventListener(
      'resize',
      () => {
        this.domExclusionsDirty = true;
        this.view.resize();
        this.view.updateSafeBounds(this.getDomExclusions(true));
        this.refreshHoverFromCursor();
        this.renderFrame(16);
      },
      { signal: sig }
    );

    document.addEventListener(
      'visibilitychange',
      () => {
        this.keysHeld.clear();
        this.suppressedPanKeys.clear();
        this.tabDownAt = 0;
        this.shiftHeld = false;
        this.dragMode = 'none';
        if (document.hidden && !this.playbackClock.isPaused()) {
          this.pause(false);
        } else if (!document.hidden) {
          this.playbackClock.rebase(performance.now());
        }
      },
      { signal: sig }
    );

    window.addEventListener(
      'blur',
      () => {
        this.keysHeld.clear();
        this.suppressedPanKeys.clear();
        this.tabDownAt = 0;
        this.shiftHeld = false;
        this.dragMode = 'none';
      },
      { signal: sig }
    );

    canvas.addEventListener(
      'pointercancel',
      () => {
        this.keysHeld.clear();
        this.shiftHeld = false;
        this.dragMode = 'none';
        canvas.classList.remove('dragging');
      },
      { signal: sig }
    );

    canvas.addEventListener(
      'contextmenu',
      (e) => {
        e.preventDefault();
      },
      { signal: sig }
    );

    // Phase 1 Perf Rescue: coalesce pointer mousemove to rAF (zero synchronous renderFrame flood!)
    canvas.addEventListener(
      'mousemove',
      (e) => {
        const rect = canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        this.cursorScreen = { x: sx, y: sy };
        this.shiftHeld = e.shiftKey;

        if (this.dragMode === 'pan') {
          const dx = sx - this.dragLastX;
          const dy = sy - this.dragLastY;
          if (!this.dragMoved && Math.hypot(sx - this.dragStartX, sy - this.dragStartY) >= 5) {
            this.dragMoved = true;
            canvas.classList.add('dragging');
          }
          if (this.dragMoved) {
            this.view.panByPixels(-dx, -dy);
            this.markRenderDirty();
          }
          this.dragLastX = sx;
          this.dragLastY = sy;
          return;
        }
        if (this.dragMode === 'orbit') {
          const dx = sx - this.dragLastX;
          if (Math.abs(dx) > 0 && this.view.orbitYaw) {
            this.dragMoved = true;
            this.view.orbitYaw(-dx * 0.35);
            this.markRenderDirty();
          }
          this.dragLastX = sx;
          this.dragLastY = sy;
          return;
        }

        this.pointerDirty = true;
      },
      { signal: sig }
    );

    canvas.addEventListener(
      'mouseleave',
      () => {
        this.cursorScreen = null;
        this.pointerDirty = true;
      },
      { signal: sig }
    );

    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        if (e.deltaY === 0) return;
        const rect = canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        this.view.zoomAtScreenPoint(sx, sy, factor);
        this.pointerDirty = true;
        this.markRenderDirty();
      },
      { passive: false, signal: sig }
    );

    canvas.addEventListener(
      'mousedown',
      (e) => {
        canvas.focus({ preventScroll: true });
        const rect = canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        this.cursorScreen = { x: sx, y: sy };
        this.shiftHeld = e.shiftKey;

        // Alt + LMB-drag: yaw orbit!
        if (e.button === 0 && e.altKey && this.view.orbitYaw) {
          this.dragMode = 'orbit';
          this.dragStartX = sx;
          this.dragStartY = sy;
          this.dragLastX = sx;
          this.dragLastY = sy;
          this.dragMoved = false;
          canvas.classList.add('dragging');
          return;
        }

        // RMB: begin drag-pan tracking; if released <5px, executes Move/Focus (or cancels targeting immediately!)
        if (e.button === 2) {
          e.preventDefault();
          if (this.targetingMode) {
            this.targetingMode = null;
            canvas.classList.remove('aiming');
            this.refreshHoverFromCursor();
            this.syncUi();
            this.renderFrame(16);
            return;
          }
          this.dragMode = 'pan';
          this.dragStartX = sx;
          this.dragStartY = sy;
          this.dragLastX = sx;
          this.dragLastY = sy;
          this.dragMoved = false;
          return;
        }

        if (e.button === 0) {
          if (this.targetingMode) {
            const tm = this.targetingMode;
            const resolved = this.resolveTargetingHover(sx, sy);
            this.hoverWorld = resolved.world;
            this.hoverUnitId = resolved.unitId;
            this.updateTargetingPreview();

            if (tm.targetMode === 'point' || tm.targetMode === 'direction') {
              if (!resolved.world) {
                this.showToast('OUT_OF_ARENA: Click inside the arena bounds', true);
                this.renderFrame(16);
                return;
              }
              const ok = this.issuePlayerCommand(
                { kind: 'cast', actorId: tm.actorId, slot: tm.slot, target: { kind: 'point', pos: resolved.world } },
                e.shiftKey
              );
              if (ok) {
                this.targetingMode = null;
                canvas.classList.remove('aiming');
                this.refreshHoverFromCursor();
              }
            } else {
              const wantTeam = tm.targetMode === 'ally' ? 'ally' : 'enemy';
              const picked = resolved.unit;
              if (!picked) {
                this.showToast(`INVALID_TARGET: Click a valid ${wantTeam} target`, true);
                this.renderFrame(16);
                return;
              }
              const ok = this.issuePlayerCommand(
                { kind: 'cast', actorId: tm.actorId, slot: tm.slot, target: { kind: 'unit', id: picked.id } },
                e.shiftKey
              );
              if (ok) {
                this.targetingMode = null;
                canvas.classList.remove('aiming');
                this.refreshHoverFromCursor();
              }
            }
            this.syncUi();
            this.renderFrame(16);
            return;
          }

          // Strict priority LMB click: 1) Medallion bars -> 2) 3D/2D unit bodies (lowest priority!)
          const hits = this.hitTestUnitsWithPriority(sx, sy, null, false);
          if (hits.length > 0) {
            const chosen = hits[0];
            if (chosen.team === 'ally') {
              this.selectAlly(chosen.id);
            } else {
              this.inspectUnit(chosen.id);
              this.syncUi();
              this.renderFrame(16);
            }
          }
        }
      },
      { signal: sig }
    );

    window.addEventListener(
      'mouseup',
      (e) => {
        if (this.dragMode === 'none') return;
        const wasPan = this.dragMode === 'pan';
        const moved = this.dragMoved;
        this.dragMode = 'none';
        this.dragMoved = false;
        canvas.classList.remove('dragging');

        // Quick RMB click (<5px movement) -> Move / Focus enemy order!
        if (wasPan && !moved && e.button === 2) {
          const rect = canvas.getBoundingClientRect();
          const sx = e.clientX - rect.left;
          const sy = e.clientY - rect.top;
          const world = this.view.screenToWorld(sx, sy);
          const clickedEnemy = this.hitTestUnitsWithPriority(sx, sy, 'enemy', false)[0] ?? null;
          if (clickedEnemy) {
            this.issuePlayerCommand(
              { kind: 'focus', actorId: this.selectedActorId, targetId: clickedEnemy.id },
              e.shiftKey
            );
          } else if (world) {
            this.issuePlayerCommand(
              { kind: 'move', actorId: this.selectedActorId, pos: world },
              e.shiftKey
            );
          } else {
            this.showToast('OUT_OF_ARENA: Click inside the arena bounds to move', true);
          }
        }
      },
      { signal: sig }
    );

    // Release focus from mouse-clicked buttons so Space never re-triggers them
    document.addEventListener(
      'click',
      (e) => {
        if (e.detail === 0) return;
        const btn = e.target instanceof Element ? e.target.closest('button') : null;
        if (btn instanceof HTMLButtonElement) {
          btn.blur();
        }
      },
      { signal: sig }
    );

    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Shift') {
          this.shiftHeld = true;
          if (this.targetingMode) {
            this.updateTargetingPreview();
            this.markRenderDirty();
          }
        }
        const targetEl = e.target as HTMLElement | null;
        const targetElem = e.target instanceof Element ? e.target : null;
        const inPopover = this.isPopoverTarget(targetEl);
        const isEditable = this.isEditableTarget(targetEl);
        const buttonEl = targetElem?.closest('button, [role="button"]') as HTMLElement | null;
        const isCombatFocus = this.isCombatFocusTarget(targetEl);

        const key = e.key;
        const lower = key.toLowerCase();
        const hasModifier = e.ctrlKey || e.metaKey || e.altKey;

        // Never let Space activate a focused button (even inside popovers)
        if ((key === ' ' || e.code === 'Space') && buttonEl) {
          e.preventDefault();
          if (!inPopover && !e.repeat && !hasModifier) {
            buttonEl.blur();
            this.togglePause();
          }
          return;
        }

        if (key === 'Escape') {
          if (this.labMenu?.isOpen()) {
            this.labMenu.close();
            return;
          }
          if (this.autopausePopoverOpen) {
            this.autopausePopoverOpen = false;
            this.domExclusionsDirty = true;
            this.syncUi();
            this.elAutopauseBtn.focus();
            this.markRenderDirty();
            return;
          }
          if (this.controlsPopoverOpen) {
            this.controlsPopoverOpen = false;
            this.domExclusionsDirty = true;
            this.syncUi();
            this.elControlsBtn.focus();
            this.markRenderDirty();
            return;
          }
          if (this.targetingMode) {
            this.targetingMode = null;
            canvas.classList.remove('aiming');
            this.refreshHoverFromCursor();
            this.syncUi();
            this.markRenderDirty();
            return;
          }
          if (this.inspectedUnitId) {
            this.inspectorPinned = false;
            this.inspectedUnitId = null;
            this.domExclusionsDirty = true;
            this.syncUi();
            this.markRenderDirty();
          }
          return;
        }

        if (isEditable || inPopover) return;

        // M toggles Level Design Lab Gallery
        if (lower === 'm' && !hasModifier && !e.repeat) {
          e.preventDefault();
          if (this.labMenu) {
            if (this.labMenu.isOpen()) this.labMenu.close();
            else void this.labMenu.openMenu('gallery');
          }
          return;
        }

        // While Lab Menu modal is open, block arena hotkeys
        if (this.labMenu?.isOpen()) return;

        // TAB: Intentional 90° Tactical Overhead (100ms glide) — Tap <220ms toggles; Hold >220ms Quick-Peeks!
        if (key === 'Tab') {
          if (hasModifier) return;
          e.preventDefault();
          if (e.repeat) return;
          if (this.viewMode === '3d' && this.view.setOverhead && this.view.isOverhead) {
            this.tabDownAt = performance.now();
            this.tabPrevOverhead = this.view.isOverhead();
            this.setOverhead(!this.tabPrevOverhead, false);
          }
          return;
        }

        // SPACE: Pause-in-Place (0ms, 0°, 0px camera motion!)
        if (key === ' ' || e.code === 'Space') {
          e.preventDefault();
          if (e.repeat || hasModifier) return;
          this.togglePause();
          return;
        }

        if (key === '[' || key === ']') {
          if (e.repeat || hasModifier) return;
          e.preventDefault();
          this.playbackClock.stepSpeed(
            key === '[' ? -1 : 1,
            performance.now(),
            !document.hidden,
            this.engine.getState().result === 'running'
          );
          this.syncUi();
          this.markRenderDirty();
          return;
        }

        if (key === ',' || key === '.') {
          if (hasModifier) return;
          this.keysHeld.add(key);
          return;
        }

        if (key === 'Home') {
          e.preventDefault();
          this.refitCamera();
          return;
        }

        if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(lower)) {
          if (hasModifier) return;
          if (lower.startsWith('arrow') && !isCombatFocus) return;
          if (this.suppressedPanKeys.has(lower)) return;
          this.keysHeld.add(lower);
          return;
        }

        // Dynamic 1-9 / 0 / - / = pilot slot selection (#1..#12)
        if (!hasModifier && key in SLOT_HOTKEYS) {
          const slotIdx = SLOT_HOTKEYS[key];
          const allies = this.getObs().units.filter((u) => u.team === 'ally');
          const targetAlly = allies[slotIdx];
          if (targetAlly) {
            this.selectAlly(targetAlly.id);
          }
          return;
        }

        if (lower === 'q') {
          this.triggerSkillSlot(this.selectedActorId, 'Q', e.shiftKey);
          return;
        }
        if (lower === 'e') {
          this.triggerSkillSlot(this.selectedActorId, 'E', e.shiftKey);
          return;
        }
        if (lower === 'x') {
          this.targetingMode = null;
          canvas.classList.remove('aiming');
          this.refreshHoverFromCursor();
          this.issuePlayerCommand({ kind: 'stop', actorId: this.selectedActorId }, false);
          return;
        }
        if (lower === 'h') {
          this.targetingMode = null;
          canvas.classList.remove('aiming');
          this.refreshHoverFromCursor();
          this.issuePlayerCommand({ kind: 'hold', actorId: this.selectedActorId }, e.shiftKey);
          return;
        }
        if (lower === 'c') {
          const res = this.engine.issue({ kind: 'cancel', actorId: this.selectedActorId, lane: 'aura' });
          this.invalidateObs();
          if (!res.ok) this.showToast(`${res.code}: ${res.message}`, true);
          else this.consumeNewEvents(res.events);
          this.syncUi();
          this.renderFrame(16);
          return;
        }
        if (lower === 'f') {
          this.triggerFlank(e.shiftKey);
          return;
        }
        if (lower === 't') {
          if (e.repeat || hasModifier) return;
          const next = !this.getObs().teamAutoMode;
          const res = this.engine.issue({ kind: 'set_team_auto', enabled: next });
          this.invalidateObs();
          if (res.ok) this.consumeNewEvents(res.events);
          this.domExclusionsDirty = true;
          this.syncUi();
          this.renderFrame(16);
          return;
        }
        if (lower === 'v') {
          if (e.repeat || hasModifier || e.shiftKey || this.autopausePopoverOpen || this.controlsPopoverOpen) return;
          this.setViewMode(this.viewMode === '3d' ? '2d' : '3d');
          return;
        }
        if (lower === 'r') {
          if (hasModifier) return;
          this.resetEncounter();
          return;
        }
      },
      { signal: sig }
    );

    window.addEventListener(
      'keyup',
      (e) => {
        if ((e.key === ' ' || e.code === 'Space') && e.target instanceof Element && e.target.closest('button, [role="button"]')) {
          e.preventDefault();
        }
        if (e.key === 'Tab' && this.tabDownAt > 0) {
          const heldMs = performance.now() - this.tabDownAt;
          this.tabDownAt = 0;
          // Hold >180ms = Momentary Quick-Peek -> smoothly animate back over 100ms on release!
          if (heldMs > 180 && this.viewMode === '3d' && this.view.setOverhead) {
            this.setOverhead(this.tabPrevOverhead, false);
          }
        }
        if (e.key === 'Shift') {
          this.shiftHeld = false;
          if (this.targetingMode) {
            this.updateTargetingPreview();
            this.markRenderDirty();
          }
        }
        const lower = e.key.toLowerCase();
        this.keysHeld.delete(lower);
        this.keysHeld.delete(e.key);
        this.suppressedPanKeys.delete(lower);
      },
      { signal: sig }
    );
  }

  private loop = (nowMs: number): void => {
    try {
      const dtMs = Math.max(0, Math.min(100, nowMs - this.lastLoopMs));
      this.lastLoopMs = nowMs;
      const visible = !document.hidden;
      const running = this.engine.getState().result === 'running';

      const frame = this.playbackClock.advanceFrame(nowMs, visible, running, () => {
        this.prevObs = this.getObs();
        const dslRes = this.dsl.advanceWithAutopause(1, null);
        this.invalidateObs();
        this.consumeNewEvents(dslRes.events);
        const obs = this.getObs();
        const pauseEvent = this.autopause.evaluateStep(
          obs,
          dslRes.events,
          this.engine.tuning,
          dslRes
        );
        if (obs.result !== 'running') {
          this.prevObs = null;
          this.showAutopauseBanner = false;
          this.secondaryCausesExpanded = false;
          this.view.setPaused(true, false);
          this.audioBridge.onPauseStateChange(true, false);
          return true;
        }
        if (pauseEvent !== null) {
          this.prevObs = null;
          this.showAutopauseBanner = true;
          this.secondaryCausesExpanded = false;
          this.view.setPaused(true, false);
          this.audioBridge.onPauseStateChange(true, true);
          return true;
        }
        return false;
      });

      let panX = 0;
      let panY = 0;
      const panSpeed = 520 * (frame.cameraDtMs / 1000);
      if (this.keysHeld.has('a') || this.keysHeld.has('arrowleft')) panX -= panSpeed;
      if (this.keysHeld.has('d') || this.keysHeld.has('arrowright')) panX += panSpeed;
      if (this.keysHeld.has('w') || this.keysHeld.has('arrowup')) panY -= panSpeed;
      if (this.keysHeld.has('s') || this.keysHeld.has('arrowdown')) panY += panSpeed;
      if (panX !== 0 || panY !== 0) {
        this.view.panByPixels(panX, panY);
        this.pointerDirty = true;
        this.renderDirty = true;
      }

      if (this.view.orbitYaw) {
        const orbitSpeed = 75 * (frame.cameraDtMs / 1000);
        if (this.keysHeld.has(',')) {
          this.view.orbitYaw(-orbitSpeed);
          this.pointerDirty = true;
          this.renderDirty = true;
        }
        if (this.keysHeld.has('.')) {
          this.view.orbitYaw(orbitSpeed);
          this.pointerDirty = true;
          this.renderDirty = true;
        }
      }

      const camUpdated = this.view.updateCamera(frame.cameraDtMs);
      if (camUpdated) {
        this.pointerDirty = true;
        this.renderDirty = true;
      }

      const stepped = frame.steps > 0;
      const isRunningLive =
        !this.playbackClock.isPaused() && visible && this.engine.getState().result === 'running';

      // Coalesced pointer hover resolution (AT MOST ONCE per animation frame!)
      if (this.pointerDirty || stepped) {
        this.pointerDirty = false;
        this.refreshHoverFromCursor();
        this.renderDirty = true;
      }

      if (stepped) {
        this.syncUi();
      } else if (isRunningLive && nowMs - this.last10HzMs >= 100) {
        // 10Hz smooth GPU bar fill updates while live
        this.last10HzMs = nowMs;
        this.syncSmoothDockFills(this.playbackClock.getSubTickFraction());
      }

      const hoverAnimating = nowMs < this.hoverAnimUntilMs;
      // Check if any unit has >=80% break (flashing red indicator needs continuous repaint)
      const obs = this.getObs();
      const anyBreakFlashing = obs.units.some(
        (u) =>
          u.alive &&
          u.resources.maxBreak > 0 &&
          u.resources.break / u.resources.maxBreak >= 0.8 &&
          !u.statuses.some((s) => s.id === 'broken')
      );

      if (stepped || isRunningLive || this.renderDirty || hoverAnimating || anyBreakFlashing) {
        this.renderDirty = false;
        this.renderFrame(dtMs);
      }
    } finally {
      this.rafId = requestAnimationFrame(this.loop);
    }
  };

  private renderFrame(dtMs = 16): void {
    if (!this.view) return;
    const obs = this.getObs();
    const isRunningLive = !this.playbackClock.isPaused() && !document.hidden && obs.result === 'running';
    const subTickAlpha = isRunningLive ? this.playbackClock.getSubTickFraction() : 0;
    this.view.render({
      obs,
      prevObs: isRunningLive ? this.prevObs : null,
      subTickAlpha,
      dtMs,
      tuning: this.engine.tuning,
      speed: this.playbackClock.getSpeed(),
      selectedActorId: this.selectedActorId,
      inspectedUnitId: this.inspectedUnitId,
      hoverUnitId: this.hoverUnitId,
      hoverWorld: this.hoverWorld,
      cursorScreen: this.cursorScreen,
      targetingMode: this.targetingMode,
      paused: this.playbackClock.isPaused(),
      shiftHeld: this.shiftHeld,
      originalMarks: this.originalMarks,
      domExclusions: this.getDomExclusions(false),
    });
    this.syncOverflowFallback();
  }

  private syncOverflowFallback(): void {
    const items = this.view.getDomOverflowItems();
    if (!this.elOverflowFallback) {
      const existing = document.getElementById('overflow-fallback-list');
      if (existing) {
        this.elOverflowFallback = existing;
      } else {
        const el = document.createElement('div');
        el.id = 'overflow-fallback-list';
        el.className = 'overflow-fallback hidden';
        el.setAttribute('data-testid', 'overflow-fallback');
        el.setAttribute('role', 'status');
        document.body.appendChild(el);
        this.elOverflowFallback = el;
      }
    }

    const key = items.map((o) => `${o.id}:${o.summary ?? ''}:${o.color ?? ''}`).join('|');
    if (key === this.lastDomOverflowKey) return;
    this.lastDomOverflowKey = key;
    if (items.length === 0) {
      this.elOverflowFallback.classList.add('hidden');
      this.elOverflowFallback.innerHTML = '';
      return;
    }
    this.elOverflowFallback.classList.remove('hidden');
    this.elOverflowFallback.innerHTML =
      `<div class="overflow-fallback-title">OVERFLOW DETAILS (${items.length})</div>` +
      items
        .map(
          (o) =>
            `<div class="overflow-fallback-row"${o.color ? ` style="color:${escapeHtml(o.color)}"` : ''}>• ${escapeHtml(o.summary ?? o.id)}</div>`
        )
        .join('');
  }

  private syncOverheadButton(): void {
    if (!this.elOverheadBtn || !this.elOverheadLabel) return;
    const isOver = this.viewMode === '2d' || Boolean(this.view.isOverhead?.());
    this.elOverheadBtn.classList.toggle('active', isOver);
    this.elOverheadBtn.setAttribute('aria-pressed', String(isOver));
    this.elOverheadLabel.textContent = isOver ? '90° ORTHO' : '48° PERSP';
  }

  private syncSpeedControls(): void {
    const speed = this.playbackClock.getSpeed();
    document.querySelectorAll<HTMLButtonElement>('button[data-speed]').forEach((btn) => {
      const btnSpeed = Number(btn.getAttribute('data-speed'));
      const active = btnSpeed === speed;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    this.elTimeLegend.textContent = formatTimeLegend(speed);
    this.syncOverheadButton();
    if (this.elView3dBtn && this.elView2dBtn) {
      const is3d = this.viewMode === '3d';
      this.elView3dBtn.classList.toggle('active', is3d);
      this.elView3dBtn.setAttribute('aria-pressed', String(is3d));
      this.elView2dBtn.classList.toggle('active', !is3d);
      this.elView2dBtn.setAttribute('aria-pressed', String(!is3d));
    }
    if (this.elSfxBtn) {
      const sfxOn = this.audioBridge.isSfxEnabled();
      this.elSfxBtn.classList.toggle('on', sfxOn);
      this.elSfxBtn.setAttribute('aria-pressed', String(sfxOn));
    }
    if (this.elBgmBtn) {
      const bgmOn = this.audioBridge.isBgmEnabled();
      this.elBgmBtn.classList.toggle('on', bgmOn);
      this.elBgmBtn.setAttribute('aria-pressed', String(bgmOn));
    }
  }

  private syncAutopauseControls(): void {
    const cfg = this.autopause.getConfig();
    this.elAutopauseCount.textContent = `${this.autopause.getEnabledCount()}/4`;
    this.elAutopauseBtn.setAttribute('aria-expanded', String(this.autopausePopoverOpen));
    this.elAutopausePopover.classList.toggle('hidden', !this.autopausePopoverOpen);
    for (const key of AUTOPAUSE_KEYS) {
      const sw = this.elAutopausePopover.querySelector<HTMLButtonElement>(`button[data-ap-key="${key}"]`);
      if (!sw) continue;
      const on = cfg[key];
      sw.classList.toggle('on', on);
      sw.setAttribute('aria-checked', String(on));
      sw.textContent = on ? 'ON' : 'OFF';
    }
  }

  private syncControlsPopover(): void {
    this.elControlsBtn.setAttribute('aria-expanded', String(this.controlsPopoverOpen));
    this.elControlsPopover.classList.toggle('hidden', !this.controlsPopoverOpen);
  }

  private formatPauseCauseText(
    cause: PauseCause,
    obs: Observation,
    byId: Map<string, UnitObservation>,
    speed: PlaybackSpeed
  ): string {
    const actor = cause.actorId ? byId.get(cause.actorId) : undefined;
    const actorName = actor?.displayName ?? cause.actorId ?? 'DSL';

    if (cause.rule === 'dangerousCasts') {
      const sk = cause.skillId ? this.engine.tuning.skills[cause.skillId] : undefined;
      const skName = sk?.displayName ?? cause.skillId ?? 'Skill';
      let timing = '';
      if (actor?.actions.foreground && actor.actions.foreground.instanceId === cause.actionId) {
        const tl = computeActionTimeline(actor.actions.foreground, obs.tick, this.engine.tuning, obs.deliveries);
        if (tl.nextImpactTick !== null) {
          const d = Math.max(0, tl.nextImpactTick - obs.tick);
          timing = `${tl.isSweep ? 'SWEEP' : 'HIT'} ${formatSimSeconds(d)} (${formatRealSeconds(d, speed)})`;
        }
      }
      return [actorName, skName, timing, cause.cue].filter(Boolean).join(' · ');
    }

    if (cause.rule === 'enemyBreak' || cause.rule === 'alliedBreak') {
      const brk = actor?.statuses.find((s) => s.id === 'broken');
      const rem = brk ? Math.max(0, brk.untilTick - obs.tick) : null;
      return `${actorName} · ${rem !== null ? `BRK ${formatSimSeconds(rem)}` : 'BROKEN'} · ${cause.cue}`;
    }

    if (cause.rule === 'criticalHp') {
      return `${actorName} · ${cause.cue}`;
    }

    return `${cause.cue} · ${formatTickBoundary(cause.eventTick)}`;
  }

  private syncAutopauseBanner(
    obs: Observation,
    byId: Map<string, UnitObservation>,
    speed: PlaybackSpeed
  ): void {
    const lastEv = this.autopause.getLastEvent();
    const shouldShow =
      this.showAutopauseBanner &&
      this.playbackClock.isPaused() &&
      obs.result === 'running' &&
      lastEv !== null &&
      lastEv.tick === obs.tick &&
      lastEv.causes.length > 0;

    if (!shouldShow || !lastEv) {
      if (this.lastBannerKey !== '' || !this.elAutopauseBanner.classList.contains('hidden')) {
        this.lastBannerKey = '';
        this.elAutopauseBanner.classList.add('hidden');
        this.elAutopauseBanner.innerHTML = '';
        this.domExclusionsDirty = true;
      }
      return;
    }

    const primary = this.formatPauseCauseText(lastEv.causes[0], obs, byId, speed);
    const secondary = lastEv.causes.slice(1);
    const secondaryTexts = secondary.map((c) => this.formatPauseCauseText(c, obs, byId, speed));
    const bannerKey = JSON.stringify([lastEv.tick, primary, secondaryTexts, this.secondaryCausesExpanded]);
    if (bannerKey === this.lastBannerKey && !this.elAutopauseBanner.classList.contains('hidden')) {
      return;
    }

    this.lastBannerKey = bannerKey;
    const moreBtn =
      secondary.length > 0
        ? `<button type="button" class="ap-banner-more" data-ap-toggle-more="1">${this.secondaryCausesExpanded ? 'HIDE' : `+${secondary.length}`}</button>`
        : '';
    const extraList =
      secondary.length > 0 && this.secondaryCausesExpanded
        ? `<div class="ap-banner-list">${secondaryTexts.map((txt) => `<div>• ${escapeHtml(txt)}</div>`).join('')}</div>`
        : '';

    this.elAutopauseBanner.classList.remove('hidden');
    this.domExclusionsDirty = true;
    this.elAutopauseBanner.innerHTML = `
      <div class="ap-banner-main">
        <span class="ap-banner-tag">AUTO-PAUSED</span>
        <span class="ap-banner-text">${escapeHtml(primary)}</span>
        ${moreBtn}
        <span class="ap-banner-resume">Space / <button type="button" id="btn-autopause-resume" class="ap-banner-resume-btn" data-testid="autopause-resume">Resume</button></span>
      </div>
      ${extraList}
    `;

    this.elAutopauseBanner.querySelector<HTMLButtonElement>('#btn-autopause-resume')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.resume();
    });
    this.elAutopauseBanner.querySelector<HTMLButtonElement>('[data-ap-toggle-more]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.secondaryCausesExpanded = !this.secondaryCausesExpanded;
      this.syncAutopauseBanner(this.getObs(), byId, this.playbackClock.getSpeed());
    });
  }

  private classifySkillRow(
    u: UnitObservation,
    slot: Slot,
    obs: Observation,
    subTickAlpha = 0
  ): {
    st: SkillVisualState;
    fillCls: string;
    fillRatio: number;
    icoSubHtml: string;
    stateHtml: string;
    hasEn: boolean;
  } {
    const sk = u.skills[slot];
    const hasEn = u.resources.energy >= sk.energyCost;
    const isTargeting = this.targetingMode?.actorId === u.id && this.targetingMode?.slot === slot;
    if (isTargeting) {
      return {
        st: 'st-target',
        fillCls: '',
        fillRatio: 0,
        icoSubHtml: '<span class="ico-sub" style="color:#7ef0ff;">🎯</span>',
        stateHtml: 'AIMING',
        hasEn,
      };
    }

    const fg = u.actions.foreground;
    const aura = u.actions.aura;
    const smooth = !this.playbackClock.isPaused() ? Math.max(0, Math.min(0.999, subTickAlpha)) : 0;

    if (fg && fg.skillId === sk.skillId && (fg.phase === 'cast' || fg.phase === 'channel')) {
      const tl = computeActionTimeline(fg, obs.tick, this.engine.tuning, obs.deliveries);
      if (!tl.isRecovering) {
        const total = Math.max(1, fg.totalTicks ?? 10);
        const remTicks =
          tl.phaseRemainingTicks !== null
            ? Math.max(0, tl.phaseRemainingTicks - smooth)
            : Math.max(0, total - (fg.elapsedTicks + smooth));
        const remSec = remTicks / 10;
        const isChan = fg.phase === 'channel';
        const ratio = isChan ? remTicks / total : 1 - remTicks / total;
        return {
          st: isChan ? 'st-chan' : 'st-cast',
          fillCls: isChan ? 'chan' : 'cast',
          fillRatio: Math.max(0, Math.min(1, ratio)),
          icoSubHtml: '',
          stateHtml: `${isChan ? 'CHAN' : 'CAST'} ${remSec.toFixed(1)}s`,
          hasEn: true,
        };
      }
    }

    if (aura && aura.skillId === sk.skillId) {
      const total = Math.max(1, aura.totalTicks ?? 60);
      const remTicks =
        aura.totalTicks !== null ? Math.max(0, aura.totalTicks - (aura.elapsedTicks + smooth)) : total;
      const remSec = remTicks / 10;
      return {
        st: 'st-chan',
        fillCls: 'chan',
        fillRatio: Math.max(0, Math.min(1, remTicks / total)),
        icoSubHtml: '',
        stateHtml: `CHAN ${remSec.toFixed(1)}s`,
        hasEn: true,
      };
    }

    const cdRemTicks = Math.max(0, sk.cooldownRemainingTicks - smooth);
    const onCd = sk.cooldownRemainingTicks > 0;
    const sCfg = this.engine.tuning.skills[sk.skillId];
    const cdTotalTicks = Math.max(1, sCfg?.cooldownTicks ?? 60);

    if (!onCd && hasEn) {
      return {
        st: 'st-ready',
        fillCls: '',
        fillRatio: 0,
        icoSubHtml: '<span class="ico-sub" style="color:#8bffd4;">✓</span>',
        stateHtml: 'READY',
        hasEn: true,
      };
    }
    if (onCd && hasEn) {
      const ratio = Math.max(0, Math.min(1, 1 - cdRemTicks / cdTotalTicks));
      return {
        st: 'st-cd-ok',
        fillCls: 'cd-ok',
        fillRatio: ratio,
        icoSubHtml: '<span class="ico-sub" style="color:#e2ecff;">◷</span>',
        stateHtml: `${(cdRemTicks / 10).toFixed(1)}s`,
        hasEn: true,
      };
    }
    if (onCd && !hasEn) {
      const ratio = Math.max(0, Math.min(1, 1 - cdRemTicks / cdTotalTicks));
      return {
        st: 'st-cd-noen',
        fillCls: 'cd-noen',
        fillRatio: ratio,
        icoSubHtml: '<span class="ico-sub" style="color:#ff949e;">◷✕</span>',
        stateHtml: `${(cdRemTicks / 10).toFixed(1)}s<span class="bolt-x">⚡✕</span>`,
        hasEn: false,
      };
    }
    return {
      st: 'st-ready-noen',
      fillCls: '',
      fillRatio: 0,
      icoSubHtml: '<span class="ico-sub" style="color:#ff687d;">⚡✕</span>',
      stateHtml: 'NO NRG<span class="bolt-x">⚡✕</span>',
      hasEn: false,
    };
  }

  private ensureSquadDockBuilt(allies: ReadonlyArray<UnitObservation>): void {
    const allyIds = allies.map((u) => u.id);
    const sameOrder =
      allyIds.length === this.squadCardOrder.length &&
      allyIds.every((id, i) => id === this.squadCardOrder[i]) &&
      this.elSquadDeck.children.length === allyIds.length;

    const n = allies.length;
    const isCompact = n > 4;
    this.elSquadDeck.className = `squad-deck ${isCompact ? 'layout-d1' : 'layout-4p'}`;
    if (n <= 4) {
      this.elSquadDeck.style.gridTemplateColumns = `repeat(${Math.max(1, n)}, minmax(0, 330px))`;
    } else if (n <= 6) {
      this.elSquadDeck.style.gridTemplateColumns = `repeat(${n}, minmax(0, 236px))`;
    } else if (n <= 8) {
      this.elSquadDeck.style.gridTemplateColumns = `repeat(4, minmax(0, 320px))`;
    } else if (n <= 10) {
      this.elSquadDeck.style.gridTemplateColumns = `repeat(5, minmax(0, 260px))`;
    } else {
      this.elSquadDeck.style.gridTemplateColumns = `repeat(6, minmax(0, 1fr))`;
    }

    if (sameOrder) return;

    this.squadCardOrder = allyIds;
    this.dockCardRefs.clear();
    const tacticOptionsHtml = Object.entries(this.engine.tuning.tactics)
      .map(([tid, cfg]) => `<option value="${escapeHtml(tid)}">${escapeHtml(cfg.displayName)}</option>`)
      .join('');

    this.elSquadDeck.innerHTML = allies
      .map((u, idx) => {
        const slot = idx + 1;
        const normRole = normalizeRoleKey(u.role);
        const rawAccent = u.visual?.accentColor;
        const roleCol =
          typeof rawAccent === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(rawAccent)
            ? rawAccent
            : (ROLE_COLORS[normRole] ?? '#58d9ff');
        const roleSvg = ROLE_SVG[normRole] ?? ROLE_SVG.attacker;
        const portraitSrc = resolvePilotPortraitSrc(u, false);
        const squadCls = n >= 9 ? ` squad-${['a', 'b', 'c'][Math.floor(idx / 4) % 3]}` : '';
        const hasAegisSkill =
          this.engine.tuning.skills[u.skills.Q.skillId]?.kind === 'aegis' ||
          this.engine.tuning.skills[u.skills.E.skillId]?.kind === 'aegis';
        const chargesHtml = hasAegisSkill
          ? `<span class="hdr-tag charges empty" data-aegis-pips="${u.id}" data-testid="aegis-charges">×0</span>`
          : '';

        const mkSkillBtn = (s: Slot) => {
          const sk = u.skills[s];
          const skKind = this.engine.tuning.skills[sk.skillId]?.kind;
          const glyph = getSkillGlyph(sk.skillId, u.role, skKind);
          return `<button type="button" class="sk-row st-ready" data-actor="${u.id}" data-slot="${s}" data-testid="skill-${u.id}-${s}" title="${escapeHtml(sk.displayName)} (Cost: ${sk.energyCost} NRG)">
            <div class="sk-fill"></div>
            <div class="sk-hatch"></div>
            <span class="sk-key">${s}</span>
            <span class="sk-ico-wrap">${glyph}<span class="sk-ico-sub-slot"></span></span>
            <span class="sk-name">${escapeHtml(sk.displayName)}</span>
            <span class="sk-cost ok">${sk.energyCost}</span>
            <span class="sk-state st-ready">READY</span>
          </button>`;
        };

        return `<div class="dock-card${squadCls}" data-actor-card="${u.id}" data-testid="pilot-card-${u.id}">
          <div class="dock-upper" data-select="${u.id}">
            <div class="dock-art-slot">
              <img class="dock-portrait" src="${escapeHtml(portraitSrc)}" alt="${escapeHtml(u.displayName)}" data-testid="pilot-portrait-${u.id}" />
              <div class="dock-role-circle" style="--role-col:${escapeHtml(roleCol)}">${roleSvg}</div>
            </div>
            <div class="dock-stats-col">
              <div class="dock-name-row">
                <div class="dock-name"><span class="dock-slot-num">#${slot}</span><span class="dock-name-txt">${escapeHtml(u.displayName.toUpperCase())}</span></div>
                <div class="dock-hdr-right">
                  ${chargesHtml}
                  <span class="hdr-tag queue hidden"></span>
                  <span class="hdr-tag danger hidden"></span>
                </div>
              </div>
              <div class="dock-bars">
                <div class="inbar hp">
                  <div class="inbar-fill hp"></div>
                  <span class="inbar-lbl">HP</span>
                  <span class="inbar-val" data-val="hp"></span>
                </div>
                <div class="inbar en">
                  <div class="inbar-fill en"></div>
                  <span class="inbar-lbl">NRG</span>
                  <span class="inbar-val" data-val="en"></span>
                </div>
                <div class="inbar br">
                  <div class="inbar-fill br" data-bar="br"></div>
                  <span class="inbar-lbl">BRK</span>
                  <span class="inbar-val" data-val="br"></span>
                </div>
              </div>
            </div>
          </div>
          <div class="dock-tactic-wrap">
            <select class="tactic-select" data-tactic-actor="${u.id}" data-testid="tactic-select-${u.id}" aria-label="${escapeHtml(u.displayName)} tactic">${tacticOptionsHtml}</select>
          </div>
          <div class="dock-skills">
            ${mkSkillBtn('Q')}
            ${mkSkillBtn('E')}
          </div>
        </div>`;
      })
      .join('');

    allies.forEach((u, idx) => {
      const root = this.elSquadDeck.children[idx] as HTMLElement;
      const getSkRef = (slot: Slot) => {
        const btn = root.querySelector<HTMLButtonElement>(`button[data-slot="${slot}"]`)!;
        return {
          btn,
          fill: btn.querySelector<HTMLElement>('.sk-fill')!,
          icoSub: btn.querySelector<HTMLElement>('.sk-ico-sub-slot')!,
          name: btn.querySelector<HTMLElement>('.sk-name')!,
          cost: btn.querySelector<HTMLElement>('.sk-cost')!,
          state: btn.querySelector<HTMLElement>('.sk-state')!,
          lastClass: '',
          lastStateHtml: '',
        };
      };
      const refs: DockCardRefs = {
        root,
        portrait: root.querySelector<HTMLImageElement>('img.dock-portrait')!,
        slotNum: root.querySelector<HTMLElement>('.dock-slot-num')!,
        nameText: root.querySelector<HTMLElement>('.dock-name-txt')!,
        chargesTag: root.querySelector<HTMLElement>('[data-aegis-pips]'),
        dangerTag: root.querySelector<HTMLElement>('.hdr-tag.danger')!,
        queueTag: root.querySelector<HTMLElement>('.hdr-tag.queue')!,
        hpFill: root.querySelector<HTMLElement>('.inbar-fill.hp')!,
        hpVal: root.querySelector<HTMLElement>('[data-val="hp"]')!,
        enFill: root.querySelector<HTMLElement>('.inbar-fill.en')!,
        enVal: root.querySelector<HTMLElement>('[data-val="en"]')!,
        brFill: root.querySelector<HTMLElement>('[data-bar="br"]')!,
        brVal: root.querySelector<HTMLElement>('[data-val="br"]')!,
        tacticWrap: root.querySelector<HTMLElement>('.dock-tactic-wrap')!,
        tacticSelect: root.querySelector<HTMLSelectElement>('select[data-tactic-actor]')!,
        skills: {
          Q: getSkRef('Q'),
          E: getSkRef('E'),
        },
      };
      this.dockCardRefs.set(u.id, refs);

      const fallbackRoleCol = u.visual?.accentColor ?? ROLE_COLORS[normalizeRoleKey(u.role)] ?? '#58d9ff';
      refs.portrait.addEventListener('error', () => {
        if (!refs.portrait.src.startsWith('data:')) {
          refs.portrait.src = makeFallbackPortraitDataUri(u.displayName, fallbackRoleCol);
        }
      });

      root.querySelector('[data-select]')?.addEventListener('click', () => {
        this.selectAlly(u.id);
      });
      refs.tacticSelect.addEventListener('click', (e) => e.stopPropagation());
      refs.tacticSelect.addEventListener('change', (e) => {
        e.stopPropagation();
        const res = this.engine.issue({ kind: 'set_tactic', actorId: u.id, tacticId: refs.tacticSelect.value });
        this.invalidateObs();
        if (!res.ok) this.showToast(`${res.code}: ${res.message}`, true);
        else this.consumeNewEvents(res.events);
        this.syncUi();
        this.renderFrame(16);
      });
      (['Q', 'E'] as const).forEach((slot) => {
        refs.skills[slot].btn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.selectedActorId = u.id;
          this.dsl.selectedActorId = u.id;
          this.triggerSkillSlot(u.id, slot, e.shiftKey);
        });
      });
    });
    this.domExclusionsDirty = true;
  }

  private syncSmoothDockFills(subTickAlpha: number): void {
    const obs = this.getObs();
    for (const u of obs.units) {
      if (u.team !== 'ally') continue;
      const refs = this.dockCardRefs.get(u.id);
      if (!refs) continue;
      (['Q', 'E'] as const).forEach((slot) => {
        const res = this.classifySkillRow(u, slot, obs, subTickAlpha);
        const skRef = refs.skills[slot];
        skRef.fill.style.transform = `scaleX(${res.fillRatio.toFixed(3)})`;
        if (skRef.lastStateHtml !== res.stateHtml) {
          skRef.state.innerHTML = res.stateHtml;
          skRef.lastStateHtml = res.stateHtml;
        }
      });
    }
  }

  private syncTargetInspector(obs: Observation): void {
    if (this.inspectedUnitId && !obs.units.some((u) => u.id === this.inspectedUnitId && u.alive)) {
      this.inspectedUnitId = null;
      this.inspectorPinned = false;
      this.domExclusionsDirty = true;
    }

    const u = this.inspectedUnitId
      ? obs.units.find((x) => x.id === this.inspectedUnitId && x.alive)
      : undefined;

    if (!u) {
      if (!this.elTargetInspector.classList.contains('hidden')) {
        this.elTargetInspector.classList.add('hidden');
        this.lastInspectorKey = '';
        this.domExclusionsDirty = true;
      }
      return;
    }

    this.elTargetInspector.classList.remove('hidden');
    const isBoss =
      u.unit === 'sentinel' || u.role === 'sentinel' || u.role === 'boss' || u.role === 'juggernaut';
    this.elTargetInspector.classList.toggle('tier-boss', isBoss);
    this.elTargetInspector.classList.toggle('tier-ally', u.team === 'ally');

    const byId = new Map(obs.units.map((x) => [x.id, x]));
    const brRatio = Math.max(0, Math.min(1, u.resources.break / Math.max(1, u.resources.maxBreak)));
    const isBroken = u.statuses.some((s) => s.id === 'broken') || brRatio >= 1;
    const vulnSt = u.statuses.find((s) => s.id === 'vulnerable');
    const brkSt = u.statuses.find((s) => s.id === 'broken');
    const tgtId = u.forcedTargetId ?? u.targetId;
    const tgtName = tgtId ? (byId.get(tgtId)?.displayName ?? tgtId) : 'None';

    let castTxt = 'No active cast';
    let castActive = false;
    const fg = u.actions.foreground;
    if (fg && (fg.phase === 'cast' || fg.phase === 'channel')) {
      const tl = computeActionTimeline(fg, obs.tick, this.engine.tuning, obs.deliveries);
      if (!tl.isRecovering) {
        const remTicks = tl.phaseRemainingTicks ?? Math.max(0, (fg.totalTicks ?? 10) - fg.elapsedTicks);
        const skKind = this.engine.tuning.skills[fg.skillId]?.kind;
        castTxt = `${getSkillGlyph(fg.skillId, u.role, skKind)} ${fg.displayName} ${(remTicks / 10).toFixed(1)}s`;
        castActive = true;
      }
    }

    const shieldHp = u.shieldHp ?? 0;
    const elevMm = u.elevationMm ?? 0;
    const statusSig = u.statuses.map((s) => `${s.id}:${s.untilTick}`).join(',');

    const key = [
      u.id,
      u.resources.hp,
      shieldHp,
      elevMm,
      u.resources.energy,
      u.resources.break,
      isBroken,
      Boolean(u.forcedTargetId),
      statusSig,
      u.relentlessActive,
      tgtName,
      castTxt,
      this.inspectorPinned,
    ].join('|');

    if (key === this.lastInspectorKey) return;
    this.lastInspectorKey = key;

    const prefix = isBoss ? '♛ ' : '';
    this.elInspTitle.textContent = `${prefix}${u.displayName.toUpperCase()}`;
    this.elInspPin.classList.toggle('pinned', this.inspectorPinned);
    this.elInspPin.textContent = this.inspectorPinned ? 'PINNED' : 'PIN';

    const badges: string[] = [];
    if (elevMm > 0) badges.push(`<span class="insp-badge" style="background:rgba(20,62,94,0.85);color:#a8e6ff;">+${(elevMm / 1000).toFixed(1)}m HIGH</span>`);
    if (shieldHp > 0) badges.push(`<span class="insp-badge" style="background:rgba(20,92,80,0.85);color:#8bffea;">SHIELD +${shieldHp}</span>`);
    if (u.forcedTargetId) badges.push('<span class="insp-badge taunt">TAUNTED</span>');
    if (isBroken) {
      const rem = brkSt ? ` ${formatSimSeconds(Math.max(0, brkSt.untilTick - obs.tick))}` : '';
      badges.push(`<span class="insp-badge broken">BROKEN${rem}</span>`);
    }
    if (vulnSt) {
      badges.push(`<span class="insp-badge vuln">VULN ${formatSimSeconds(Math.max(0, vulnSt.untilTick - obs.tick))}</span>`);
    }
    for (const st of u.statuses) {
      if (st.id === 'broken' || st.id === 'vulnerable') continue;
      badges.push(`<span class="insp-badge vuln">${escapeHtml(st.id.toUpperCase())} ${formatSimSeconds(Math.max(0, st.untilTick - obs.tick))}</span>`);
    }
    if (u.relentlessActive) badges.push('<span class="insp-badge rel">RELENTLESS</span>');
    this.elInspBadges.innerHTML = badges.join('');

    const hpCls = u.team === 'enemy' ? 'hp-enemy' : 'hp';
    const brCls = isBroken ? 'br-broken' : brRatio >= 0.8 ? 'br-warn' : 'br';
    const hpLabel = shieldHp > 0 ? `${u.resources.hp}+${shieldHp}/${u.resources.maxHp}` : `${u.resources.hp}/${u.resources.maxHp}`;
    this.elInspBars.innerHTML = `
      <div class="inbar hp" style="height:22px;"><div class="inbar-fill ${hpCls}" style="transform:scaleX(${(u.resources.hp / Math.max(1, u.resources.maxHp)).toFixed(3)})"></div><span class="inbar-lbl" style="font-size:11px;">HP</span><span class="inbar-val" style="font-size:12px;">${hpLabel}</span></div>
      <div class="inbar en" style="height:14px;"><div class="inbar-fill en" style="transform:scaleX(${(u.resources.energy / Math.max(1, u.resources.maxEnergy)).toFixed(3)})"></div><span class="inbar-lbl" style="font-size:10px;">NRG</span><span class="inbar-val" style="font-size:10px;">${u.resources.energy}/${u.resources.maxEnergy}</span></div>
      <div class="inbar br" style="height:14px;"><div class="inbar-fill ${brCls}" style="transform:scaleX(${brRatio.toFixed(3)})"></div><span class="inbar-lbl" style="font-size:10px;">BRK</span><span class="inbar-val" style="font-size:10px;">${isBroken ? 'BROKEN' : `${u.resources.break}/${u.resources.maxBreak} (${Math.round(brRatio * 100)}%)`}</span></div>
    `;

    this.elInspDetail.textContent = `Target: ${tgtName} · Weight ${u.weight}`;
    this.elInspCast.textContent = castTxt;
    this.elInspCast.classList.toggle('idle', !castActive);

    if (u.team === 'enemy') {
      this.elFlankBtn.classList.remove('hidden');
      this.elFlankBtn.disabled = false;
      this.elFlankBtn.textContent = `Flank ${u.displayName} (F)`;
    } else {
      this.elFlankBtn.classList.add('hidden');
    }
    this.domExclusionsDirty = true;
  }

  private syncUi(): void {
    const obs = this.getObs();
    const speed = this.playbackClock.getSpeed();
    const paused = this.playbackClock.isPaused();
    const byId = new Map<string, UnitObservation>();
    for (const u of obs.units) byId.set(u.id, u);

    this.syncSpeedControls();
    this.syncAutopauseControls();
    this.syncControlsPopover();
    this.syncAutopauseBanner(obs, byId, speed);

    if (this.elVersionBadge) {
      this.elVersionBadge.textContent = obs.schemaVersion === 6 ? 'V6' : 'V5';
    }
    this.elScenarioName.textContent = obs.scenarioName.toUpperCase();
    this.elTickClock.textContent = `${formatTickBoundary(obs.tick)} · ${formatSimSeconds(obs.tick)}`;
    this.elRemainingTime.textContent = `${formatTickDuration(obs.remainingTicks)} · ${formatSimSeconds(obs.remainingTicks)} · ${formatRealSeconds(obs.remainingTicks, speed)} left`;

    if (obs.schemaVersion === 6 && obs.objectiveState) {
      const waves = obs.waves ?? [];
      let waveTag = '';
      if (waves.length > 0) {
        const incoming = waves.find((w) => w.status === 'telegraphing');
        if (incoming) {
          waveTag = ' · ⚠ Wave incoming!';
        } else {
          const spawned = waves.filter((w) => w.status === 'spawned').length;
          waveTag = ` · W${spawned}/${waves.length}`;
        }
      }
      this.elObjective.textContent = `${obs.objectiveState.summary}${waveTag}`;
    } else {
      const aliveEnemies = obs.units.filter((u) => u.team === 'enemy' && u.alive).length;
      this.elObjective.textContent = `${aliveEnemies} ${aliveEnemies === 1 ? 'hostile' : 'hostiles'} left`;
    }

    if (this.elTeamAutoBtn) {
      this.elTeamAutoBtn.classList.toggle('on', obs.teamAutoMode);
      this.elTeamAutoBtn.setAttribute('aria-pressed', String(obs.teamAutoMode));
      this.elTeamAutoBtn.textContent = obs.teamAutoMode ? 'TEAM AUTO: ON' : 'TEAM AUTO: OFF';
    }

    this.elPhaseBtn.classList.toggle('paused', paused);
    this.elPhaseBtn.classList.toggle('live', !paused);
    this.elPhaseLabel.textContent =
      obs.result !== 'running'
        ? obs.result.toUpperCase()
        : paused
          ? 'PAUSED'
          : `LIVE ${speed}×`;

    if (this.targetingMode) {
      this.elContextHint.textContent = `🎯 AIM [${this.targetingMode.slot}] ${this.targetingMode.displayName} — LMB confirm · RMB/Esc cancel (medallions locked)`;
      this.elContextHint.classList.remove('hidden');
    } else {
      this.elContextHint.classList.add('hidden');
    }

    // Always-Visible Dynamic 1-12 Bottom Dock (event-driven, GPU scaleX fills, 0px layout shift!)
    const allies = obs.units.filter((u) => u.team === 'ally');
    this.ensureSquadDockBuilt(allies);

    allies.forEach((u, idx) => {
      const refs = this.dockCardRefs.get(u.id);
      if (!refs) return;
      const slotNum = idx + 1;
      const isSel = u.id === this.selectedActorId;
      const hpRatio = Math.max(0, Math.min(1, u.resources.hp / Math.max(1, u.resources.maxHp)));
      const enRatio = Math.max(0, Math.min(1, u.resources.energy / Math.max(1, u.resources.maxEnergy)));
      const brRatio = Math.max(0, Math.min(1, u.resources.break / Math.max(1, u.resources.maxBreak)));
      const isBroken = u.statuses.some((s) => s.id === 'broken') || brRatio >= 1;
      const brCls = isBroken ? 'br-broken' : brRatio >= 0.8 ? 'br-warn' : 'br';

      refs.root.classList.toggle('selected', isSel);
      refs.root.classList.toggle('dead', !u.alive);

      // Swap to *_action.png automatically when casting, channeling, or holding Aegis!
      const isActing =
        (u.actions.foreground !== null &&
          (u.actions.foreground.phase === 'cast' || u.actions.foreground.phase === 'channel')) ||
        u.actions.aura !== null;
      const desiredPortrait = resolvePilotPortraitSrc(u, isActing);
      if (refs.portrait.getAttribute('src') !== desiredPortrait && !refs.portrait.src.startsWith('data:')) {
        refs.portrait.setAttribute('src', desiredPortrait);
      }

      const desiredSlotTxt = isSel ? `▶ #${slotNum}` : `#${slotNum}`;
      if (refs.slotNum.textContent !== desiredSlotTxt) {
        refs.slotNum.textContent = desiredSlotTxt;
      }

      if (refs.chargesTag) {
        const chTxt = `×${u.aegisCharges}`;
        if (refs.chargesTag.textContent !== chTxt) refs.chargesTag.textContent = chTxt;
        refs.chargesTag.classList.toggle('empty', u.aegisCharges === 0);
      }

      if (u.threatenedBy.length > 0 && u.alive) {
        let soonestSec: number | null = null;
        for (const tid of u.threatenedBy) {
          const enemy = byId.get(tid);
          const fg = enemy?.actions.foreground;
          if (fg && (fg.phase === 'cast' || fg.phase === 'channel')) {
            const tl = computeActionTimeline(fg, obs.tick, this.engine.tuning, obs.deliveries);
            if (tl.nextImpactTick !== null) {
              const sec = Math.max(0, tl.nextImpactTick - obs.tick) / 10;
              soonestSec = soonestSec === null ? sec : Math.min(soonestSec, sec);
            }
          }
        }
        refs.dangerTag.textContent = soonestSec !== null ? `⚠${soonestSec.toFixed(1)}s` : '⚠';
        refs.dangerTag.classList.remove('hidden');
      } else {
        refs.dangerTag.classList.add('hidden');
      }

      if (u.queue.length > 0) {
        refs.queueTag.textContent = `Q×${u.queue.length}`;
        refs.queueTag.classList.remove('hidden');
      } else {
        refs.queueTag.classList.add('hidden');
      }

      refs.hpFill.style.transform = `scaleX(${hpRatio.toFixed(3)})`;
      const shieldHp = u.shieldHp ?? 0;
      refs.hpVal.textContent =
        shieldHp > 0
          ? `${u.resources.hp}+${shieldHp}/${u.resources.maxHp}`
          : `${u.resources.hp}/${u.resources.maxHp}`;
      refs.enFill.style.transform = `scaleX(${enRatio.toFixed(3)})`;
      refs.enVal.textContent = `${u.resources.energy}/${u.resources.maxEnergy}`;
      refs.brFill.style.transform = `scaleX(${brRatio.toFixed(3)})`;
      refs.brFill.className = `inbar-fill ${brCls}`;
      refs.brVal.textContent = isBroken ? 'BROKEN' : `${Math.round(brRatio * 100)}%`;

      // Show inline tactic selector cleanly only when Team Auto Mode is ON
      refs.tacticWrap.classList.toggle('visible', obs.teamAutoMode);
      if (u.tacticId && refs.tacticSelect.value !== u.tacticId) {
        refs.tacticSelect.value = u.tacticId;
      }

      (['Q', 'E'] as const).forEach((slot) => {
        const sk = u.skills[slot];
        const skRef = refs.skills[slot];
        const res = this.classifySkillRow(u, slot, obs, 0);
        const btnCls = `sk-row ${res.st}`;
        if (skRef.lastClass !== btnCls) {
          skRef.btn.className = btnCls;
          skRef.lastClass = btnCls;
        }
        skRef.fill.className = res.fillCls ? `sk-fill ${res.fillCls}` : 'sk-fill';
        skRef.fill.style.transform = `scaleX(${res.fillRatio.toFixed(3)})`;
        if (skRef.icoSub.innerHTML !== res.icoSubHtml) {
          skRef.icoSub.innerHTML = res.icoSubHtml;
        }
        if (skRef.name.textContent !== sk.displayName) {
          skRef.name.textContent = sk.displayName;
        }
        const costTxt = String(sk.energyCost);
        if (skRef.cost.textContent !== costTxt) skRef.cost.textContent = costTxt;
        skRef.cost.className = `sk-cost ${res.hasEn ? 'ok' : 'low'}`;
        skRef.state.className = `sk-state ${res.st}`;
        if (skRef.lastStateHtml !== res.stateHtml) {
          skRef.state.innerHTML = res.stateHtml;
          skRef.lastStateHtml = res.stateHtml;
        }
      });
    });

    // Floating Top-Right Target Inspector
    this.syncTargetInspector(obs);

    // Outcome Modal
    if (obs.result !== 'running') {
      this.elOutcomeModal.classList.remove('hidden');
      this.elOutcomeTitle.textContent =
        obs.result === 'victory'
          ? `VICTORY — ${obs.scenarioName.toUpperCase()} CLEARED`
          : obs.result === 'timeout'
            ? 'DEFEAT — TIME EXPIRED'
            : 'DEFEAT — SQUAD OVERWHELMED';
      const surviving = allies.filter((a) => a.alive).length;
      const totAuto = allies.reduce((s, a) => s + obs.metrics.units[a.id].autoDamage, 0);
      const totSkill = allies.reduce((s, a) => s + obs.metrics.units[a.id].skillDamage, 0);
      const totHeal = allies.reduce((s, a) => s + obs.metrics.units[a.id].healingDone, 0);
      this.elOutcomeSummary.textContent = `Ended at ${formatTickBoundary(obs.tick)} (${formatSimSeconds(obs.tick)}) · ${surviving}/${allies.length} pilots standing · ${obs.metrics.acceptedCommands} manual commands`;
      this.elOutcomeStats.innerHTML = `
        <div class="stat-chip"><span>Skill Damage</span><b>${totSkill}</b></div>
        <div class="stat-chip"><span>Auto Damage</span><b>${totAuto}</b></div>
        <div class="stat-chip"><span>Total Healing</span><b>${totHeal}</b></div>
        <div class="stat-chip"><span>Breaks / Interrupts</span><b>${allies.reduce((s, a) => s + obs.metrics.units[a.id].breaksCaused, 0)} / ${allies.reduce((s, a) => s + obs.metrics.units[a.id].interrupts, 0)}</b></div>
      `;
    } else {
      this.elOutcomeModal.classList.add('hidden');
    }
  }

  destroy(): void {
    cancelAnimationFrame(this.rafId);
    if (this.toastTimeout !== null) {
      window.clearTimeout(this.toastTimeout);
      this.toastTimeout = null;
    }
    this.hudResizeObserver?.disconnect();
    this.hudResizeObserver = null;
    this.inputAbort.abort();
    this.view3d?.dispose();
    this.view3d = null;
    this.view2d?.dispose();
    this.view2d = null;
    this.audioBridge.dispose();
  }
}
