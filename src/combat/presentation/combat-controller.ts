import defaultScenarioJson from '../../../content/combat/scenario.json';
import defaultTuningJson from '../../../content/combat/tuning.json';
import {
  AdvanceResult,
  CombatCommand,
  CombatEngine,
  CombatEvent,
  CombatReplay,
  computeActionTimeline,
  createCombat,
  DeliveryForecast,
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
  runAndVerifyReplay,
  ScenarioConfig,
  Slot,
  TuningConfig,
  UnitObservation,
  Vec2,
  VerificationResult,
  verifyReplay,
} from '../core';
import { formatMm } from '../core/math';
import { DslController, formatCompact, formatFull } from '../dsl';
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
import { DomExclusion, LayoutSnapshot } from './layout-solver';
import { PlaybackClock, PlaybackSpeed } from './playback-clock';
import { ThreeCombatView } from './three/three-combat-view';

export type { BrowserAutopause, BrowserPauseEvent, PauseCause, PlaybackSpeed, ViewMode };

export interface RobotRpgApi {
  readonly version: '5.0.0';
  readonly ruleset: 'tactical-v5';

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
}

interface RecentHitEntry {
  eventId: number;
  tick: number;
  text: string;
  kind: 'decisive' | 'heal' | 'routine';
}

declare global {
  interface Window {
    __ROBOT_RPG__: RobotRpgApi;
    __ROBOT_RPG_LAYOUT__?: () => LayoutSnapshot | null;
  }
}

async function fetchContentWithFallback(): Promise<{ tuning: TuningConfig; scenario: ScenarioConfig }> {
  try {
    const [tRes, sRes] = await Promise.all([
      fetch('./content/combat/tuning.json', { cache: 'no-store' }),
      fetch('./content/combat/scenario.json', { cache: 'no-store' }),
    ]);
    if (tRes.ok && sRes.ok) {
      const tuning = (await tRes.json()) as TuningConfig;
      const scenario = (await sRes.json()) as ScenarioConfig;
      return { tuning, scenario };
    }
  } catch {
    // Fallback to bundled content
  }
  return {
    tuning: defaultTuningJson as unknown as TuningConfig,
    scenario: defaultScenarioJson as unknown as ScenarioConfig,
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatSkillReadiness(
  sk: UnitObservation['skills'][Slot],
  isBroken: boolean
): string {
  if (sk.active) {
    return sk.cooldownRemainingTicks > 0
      ? `ACTIVE · CD ${formatTickDuration(sk.cooldownRemainingTicks)}`
      : 'ACTIVE';
  }
  if (sk.cooldownRemainingTicks > 0) {
    return `CD ${formatTickDuration(sk.cooldownRemainingTicks)}`;
  }
  if (isBroken) return 'BROKEN';
  if (!sk.affordable) return 'LOW EN';
  if (!sk.ready) return 'BUSY';
  return 'READY';
}

const DOM_EXCLUSION_IDS = [
  'hud-top',
  'hud-bottom',
  'action-monitor',
  'autopause-banner',
  'autopause-popover',
  'controls-popover',
  'context-hint',
  'error-toast',
] as const;

export class CombatBrowserController {
  private engine: CombatEngine;
  private engineCreationCount = 1;
  private dsl: DslController;
  private view!: ICombatView;
  private view3d: ThreeCombatView | null = null;
  private view2d: TopDownCombatView | null = null;
  private viewMode: ViewMode = '3d';
  private readonly webglCanvas: HTMLCanvasElement;
  private readonly overlayCanvas: HTMLCanvasElement;
  private readonly audioBridge = new CombatAudioBridge();
  private hudResizeObserver: ResizeObserver | null = null;
  private readonly inputAbort = new AbortController();

  private readonly playbackClock = new PlaybackClock();
  private readonly autopause: BrowserAutopauseEvaluator;
  private prevObs: Observation | null = null;
  private showAutopauseBanner = false;
  private secondaryCausesExpanded = false;
  private autopausePopoverOpen = false;
  private controlsPopoverOpen = false;

  // Encounter-local read-only tracking for original enemy marks & recent hits
  private originalMarks = new Map<number, OriginalMarkInfo>();
  private recentHits: RecentHitEntry[] = [];
  private lastProcessedEventId = 0;

  // Stable DOM caches to preserve keyboard focus across simulation ticks
  private squadCardOrder: string[] = [];
  private lastBannerKey = '';
  private monitorPinnedInitialized = false;
  private monitorEnemiesList: HTMLElement | null = null;
  private monitorAlliesList: HTMLElement | null = null;
  private monitorEnemiesEmpty: HTMLElement | null = null;
  private monitorAlliesEmpty: HTMLElement | null = null;
  private enemyMonitorNodes = new Map<string, HTMLElement>();
  private allyMonitorNodes = new Map<string, HTMLElement>();
  private monitorRowBodyHtml = new Map<string, string>();
  private inspectorInitialized = false;
  private inspectorChipsContainer: HTMLElement | null = null;
  private inspectorBodyContainer: HTMLElement | null = null;
  private inspectorChipNodes = new Map<string, HTMLButtonElement>();
  private lastInspectorBodyHtml = '';
  private lastRecentHitsKey = '';
  private elOverflowFallback: HTMLElement | null = null;
  private lastDomOverflowKey = '';

  private rafId = 0;

  private selectedActorId = 'ally_ren';
  private inspectedUnitId: string | null = null;
  private flankEnemyId: string | null = null;
  private monitorTab: 'inspect' | 'hits' = 'inspect';
  private monitorTabScroll: { inspect: number; hits: number } = { inspect: 0, hits: 0 };
  private hoverUnitId: string | null = null;
  private hoverWorld: Vec2 | null = null;
  private cursorScreen: { x: number; y: number } | null = null;
  private shiftHeld = false;
  private targetingMode: TargetingModeUI | null = null;
  private lastClickScreen: { x: number; y: number } | null = null;
  private clickCycleIndex = 0;

  private keysHeld = new Set<string>();
  private suppressedPanKeys = new Set<string>();
  private toastTimeout: number | null = null;

  // DOM refs
  private elScenarioName = document.getElementById('scenario-name')!;
  private elTickClock = document.getElementById('tick-clock')!;
  private elPhaseBtn = document.getElementById('btn-pause-toggle')!;
  private elPhaseLabel = document.getElementById('phase-label')!;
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
  private elFlankBtn = document.getElementById('btn-flank') as HTMLButtonElement;
  private elSquadDeck = document.getElementById('squad-deck')!;
  private elActionMonitorAside = document.getElementById('action-monitor')!;
  private elMonitorPinned = document.getElementById('monitor-pinned')!;
  private elTabInspect = document.getElementById('tab-inspect') as HTMLButtonElement;
  private elTabHits = document.getElementById('tab-hits') as HTMLButtonElement;
  private elMonitorSecondary = document.getElementById('monitor-secondary-scroll')!;
  private elUnitInspector = document.getElementById('panel-inspect')!;
  private elRecentHits = document.getElementById('panel-hits')!;
  private elOutcomeModal = document.getElementById('outcome-modal')!;
  private elOutcomeTitle = document.getElementById('outcome-title')!;
  private elOutcomeSummary = document.getElementById('outcome-summary')!;
  private elOutcomeStats = document.getElementById('outcome-stats')!;
  private elToast = document.getElementById('error-toast')!;

  private constructor(tuning: TuningConfig, scenario: ScenarioConfig) {
    this.engine = createCombat(tuning, scenario);
    this.dsl = new DslController(this.engine);
    this.autopause = new BrowserAutopauseEvaluator(this.engine.observe());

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

    this.playbackClock.pause(performance.now());
    const initialMode = this.readInitialViewMode();
    this.activateView(initialMode, false);

    this.bindDomControls();
    this.bindInputEvents();
    this.bindHudResizeObserver();
    this.exposeWindowApi();
    this.syncUi();
    this.view.setPaused(true, true);
    this.view.fitArena(scenario.arena.width, scenario.arena.depth, this.measureDomExclusions());
    this.renderFrame();

    this.rafId = requestAnimationFrame(this.loop);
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
            this.engine.observe()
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
    this.view.setPaused(this.playbackClock.isPaused(), true);
    this.view.fitArena(
      this.engine.scenario.arena.width,
      this.engine.scenario.arena.depth,
      this.measureDomExclusions()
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
    this.renderFrame();
  }

  private bindHudResizeObserver(): void {
    if (typeof ResizeObserver === 'undefined') return;
    this.hudResizeObserver = new ResizeObserver(() => {
      if (!this.view) return;
      this.view.resize();
      this.view.updateSafeBounds(this.measureDomExclusions());
      this.renderFrame();
    });
    for (const id of ['hud-top', 'hud-bottom', 'action-monitor']) {
      const el = document.getElementById(id);
      if (el) this.hudResizeObserver.observe(el);
    }
  }

  static async boot(): Promise<CombatBrowserController> {
    const { tuning, scenario } = await fetchContentWithFallback();
    return new CombatBrowserController(tuning, scenario);
  }

  private measureDomExclusions(): DomExclusion[] {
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
    return out;
  }

  private recordEncounterEvents(events: ReadonlyArray<CombatEvent>): void {
    if (events.length === 0) return;
    const byId = new Map(this.engine.observe().units.map((u) => [u.id, u]));

    // Pair each `wall_slam` event with its companion `hit` ("Wall Slam") using event order & provenance
    // so recent-hits records one decisive entry with actual applied damage & break values!
    const pairedWallSlamHitIds = new Set<number>();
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
          !pairedWallSlamHitIds.has(cand.id)
        ) {
          pairedWallSlamHitIds.add(cand.id);
          wallSlamCompanionHit.set(ev.id, cand);
          break;
        }
      }
    }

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
      } else if (ev.type === 'hit' && ev.damage !== null) {
        if (pairedWallSlamHitIds.has(ev.id)) continue;
        const actorName = ev.actorId ? (byId.get(ev.actorId)?.displayName ?? ev.actorId) : '?';
        const targetName = ev.targetId ? (byId.get(ev.targetId)?.displayName ?? ev.targetId) : '?';
        const sk = ev.skillId ? ` [${ev.displayName ?? ev.skillId}]` : '';
        const cls = ev.positionClass ? ` ${ev.positionClass.toUpperCase()}` : '';
        const brkBit = ev.breakDamage && ev.breakDamage > 0 ? ` (+${ev.breakDamage} BR)` : '';
        this.recentHits.push({
          eventId: ev.id,
          tick: ev.tick,
          text: `#${ev.id} ${formatTickBoundary(ev.tick)} ${actorName}→${targetName}: -${ev.damage}${brkBit}${cls}${sk}`,
          kind: ev.skillId ? 'decisive' : 'routine',
        });
      } else if (ev.type === 'heal' && ev.healing !== null && ev.healing > 0) {
        const actorName = ev.actorId ? (byId.get(ev.actorId)?.displayName ?? ev.actorId) : '?';
        const targetName = ev.targetId ? (byId.get(ev.targetId)?.displayName ?? ev.targetId) : '?';
        this.recentHits.push({
          eventId: ev.id,
          tick: ev.tick,
          text: `#${ev.id} ${formatTickBoundary(ev.tick)} ${actorName}→${targetName}: +${ev.healing} HP`,
          kind: 'heal',
        });
      } else if (ev.type === 'status_applied' && ev.targetId && ev.statusId === 'vulnerable') {
        const targetName = byId.get(ev.targetId)?.displayName ?? ev.targetId;
        this.recentHits.push({
          eventId: ev.id,
          tick: ev.tick,
          text: `#${ev.id} ${formatTickBoundary(ev.tick)} ${targetName} VULN until ${formatTickBoundary(ev.untilTick ?? ev.tick)}`,
          kind: 'decisive',
        });
      } else if (ev.type === 'break_start' && ev.targetId) {
        const targetName = byId.get(ev.targetId)?.displayName ?? ev.targetId;
        this.recentHits.push({
          eventId: ev.id,
          tick: ev.tick,
          text: `#${ev.id} ${formatTickBoundary(ev.tick)} ${targetName} BROKEN!`,
          kind: 'decisive',
        });
      } else if (ev.type === 'skill_interrupt' && ev.targetId) {
        const targetName = byId.get(ev.targetId)?.displayName ?? ev.targetId;
        this.recentHits.push({
          eventId: ev.id,
          tick: ev.tick,
          text: `#${ev.id} ${formatTickBoundary(ev.tick)} ${targetName} INTERRUPTED!`,
          kind: 'decisive',
        });
      } else if (ev.type === 'obstacle_destroyed' && ev.obstacleId) {
        this.recentHits.push({
          eventId: ev.id,
          tick: ev.tick,
          text: `#${ev.id} ${formatTickBoundary(ev.tick)} Cover ${ev.obstacleId} DESTROYED`,
          kind: 'decisive',
        });
      } else if (ev.type === 'wall_slam' && ev.targetId) {
        const targetName = byId.get(ev.targetId)?.displayName ?? ev.targetId;
        const companion = wallSlamCompanionHit.get(ev.id);
        const appliedDmg = companion?.damage ?? ev.damage ?? 0;
        const appliedBrk = companion?.breakDamage ?? ev.breakDamage ?? 0;
        this.recentHits.push({
          eventId: companion?.id ?? ev.id,
          tick: ev.tick,
          text: `#${companion?.id ?? ev.id} ${formatTickBoundary(ev.tick)} WALL-SLAM ${targetName}: -${appliedDmg} HP / +${appliedBrk} BR`,
          kind: 'decisive',
        });
      } else if (ev.type === 'aegis_block' && ev.actorId) {
        const actorName = byId.get(ev.actorId)?.displayName ?? ev.actorId;
        const cdr = this.engine.tuning.skills.kurumi_aegis?.blockReduceECooldownTicks ?? 15;
        this.recentHits.push({
          eventId: ev.id,
          tick: ev.tick,
          text: `#${ev.id} ${formatTickBoundary(ev.tick)} ${actorName} AEGIS BLOCK (-${cdr}t E CD, ⚡+1)`,
          kind: 'decisive',
        });
      } else if (ev.type === 'cast_pushback' && ev.targetId && ev.amount) {
        const targetName = byId.get(ev.targetId)?.displayName ?? ev.targetId;
        this.recentHits.push({
          eventId: ev.id,
          tick: ev.tick,
          text: `#${ev.id} ${formatTickBoundary(ev.tick)} ${targetName} PUSHBACK +${ev.amount}t`,
          kind: 'routine',
        });
      }
    }
    if (this.recentHits.length > 14) {
      this.recentHits = this.recentHits.slice(this.recentHits.length - 14);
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
    this.recentHits = [];
    this.lastProcessedEventId = 0;
  }

  private clearToast(): void {
    if (this.toastTimeout !== null) {
      window.clearTimeout(this.toastTimeout);
      this.toastTimeout = null;
    }
    this.elToast.classList.add('hidden');
  }

  private clearTransientUiState(): void {
    this.targetingMode = null;
    this.hoverUnitId = null;
    this.hoverWorld = null;
    this.cursorScreen = null;
    this.lastClickScreen = null;
    this.clickCycleIndex = 0;
    this.keysHeld.clear();
    this.shiftHeld = false;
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

  private isInteractiveControlTarget(el: EventTarget | null): boolean {
    if (!(el instanceof Element)) return false;
    if (el === this.view.getCanvas()) return false;
    if (this.isPopoverTarget(el)) return true;
    return (
      el.closest(
        'button, input, textarea, select, a, [role="switch"], [role="button"], [role="tab"], [role="tabpanel"], [tabindex]:not([tabindex="-1"]), [contenteditable="true"], #action-monitor, #hud-top, #hud-bottom, #autopause-banner'
      ) !== null
    );
  }

  private isCombatFocusTarget(el: EventTarget | null): boolean {
    return (
      el === null ||
      el === document.body ||
      el === document.documentElement ||
      el === this.view.getCanvas()
    );
  }

  private inspectUnit(id: string | null, obs?: Observation): void {
    this.inspectedUnitId = id;
    if (!id) return;
    const currentObs = obs ?? this.engine.observe();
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
      version: '5.0.0',
      ruleset: 'tactical-v5',

      observe(): Observation {
        return self.engine.observe();
      },
      observeText(mode: 'compact' | 'full' = 'compact'): string {
        const obs = self.engine.observe();
        return mode === 'full' ? formatFull(obs) : formatCompact(obs);
      },
      exec(source: string): DslExecutionResult {
        self.prevObs = null;
        const res = self.dsl.exec(source);
        self.selectedActorId = self.dsl.selectedActorId;

        let lastResetIdx = -1;
        let hasAdvance = false;
        for (let i = 0; i < res.results.length; i++) {
          const r = res.results[i];
          if (typeof r === 'object' && r !== null) {
            const rec = r as { kind?: string; advancedTicks?: unknown; reason?: unknown };
            if (rec.kind === 'reset') {
              lastResetIdx = i;
            }
            if (typeof rec.advancedTicks === 'number' && typeof rec.reason === 'string') {
              hasAdvance = true;
            }
          }
        }

        const tickAfter = self.engine.getState().tick;

        if (lastResetIdx >= 0) {
          self.inspectedUnitId = null;
          self.flankEnemyId = null;
          self.clearTransientUiState();
          self.clearEncounterTracking();
          self.audioBridge.onReset();
          self.pause(false);
          self.autopause.rebase(self.engine.observe(), true);
          // Rebuild marks & recent hits silently from post-reset state
          self.consumeNewEvents(undefined, true);
        } else {
          // Consume events monotonically by ID (silent audio during bulk DSL exec)
          self.consumeNewEvents(undefined, true);
          // Pause on any explicit advance statement, including zero-step `until` matches
          if (hasAdvance) {
            self.pause(false);
          }
          self.autopause.rebase(self.engine.observe(), false);
        }

        // Record the last post-reset DSL autopause advance result (if any)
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
        self.renderFrame();
        return res;
      },
      advance(ticks: number): AdvanceResult {
        self.prevObs = null;
        self.pause(false);
        const res = self.dsl.advanceWithAutopause(ticks, null);
        self.consumeNewEvents(res.events, true);
        self.autopause.rebase(self.engine.observe(), false);
        if (res.reason === 'autopause' && res.triggerIds.length > 0 && self.engine.getState().result === 'running') {
          self.autopause.recordDslAutopause(res);
          self.showAutopauseBanner = true;
          self.secondaryCausesExpanded = false;
        }
        self.refreshHoverFromCursor();
        self.syncUi();
        self.renderFrame();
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
        return self.engine.observe().teamAutoMode;
      },
      setTeamAuto(enabled: boolean): void {
        const res = self.engine.issue({ kind: 'set_team_auto', enabled });
        if (res.ok) self.consumeNewEvents(res.events, true);
        self.syncUi();
        self.renderFrame();
      },
      setTactic(actorId: string, tacticId: string): void {
        const res = self.engine.issue({ kind: 'set_tactic', actorId, tacticId });
        if (!res.ok) self.showToast(`${res.code}: ${res.message}`, true);
        else self.consumeNewEvents(res.events, true);
        self.syncUi();
        self.renderFrame();
      },
      getViewMode(): ViewMode {
        return self.viewMode;
      },
      setViewMode(mode: ViewMode): void {
        self.setViewMode(mode);
      },
      async waitForModels(): Promise<void> {
        await self.view.waitForModels();
        const imgs = Array.from(document.querySelectorAll<HTMLImageElement>('.pilot-portrait img'));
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
            try {
              await img.decode();
            } catch {
              // Ignore decode quirk if already decoded
            }
          })
        );
      },
      pickUnits(xCss: number, yCss: number, teamFilter: 'ally' | 'enemy' | null = null): string[] {
        return self.hitTestUnits(xCss, yCss, teamFilter).map((u) => u.id);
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
        self.renderFrame();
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
        self.renderFrame();
      },
      getAutopauseConfig(): BrowserAutopause {
        return self.autopause.getConfig();
      },
      setAutopauseConfig(patch: Partial<BrowserAutopause>): void {
        self.autopause.setConfig(patch);
        self.syncUi();
        self.renderFrame();
      },
      getLastAutopauseEvent(): BrowserPauseEvent | null {
        return self.autopause.getLastEvent();
      },
      reset(): Observation {
        self.resetEncounter();
        return self.engine.observe();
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
        self.engine = playback.engine;
        self.dsl = new DslController(playback.engine, playback.lastStepEvents);
        self.clearTransientUiState();
        self.inspectedUnitId = null;
        self.flankEnemyId = null;
        self.selectedActorId = 'ally_ren';
        self.dsl.selectedActorId = 'ally_ren';
        self.clearEncounterTracking();
        self.prevObs = null;
        self.consumeNewEvents(playback.engine.getAllEvents(), true);
        self.audioBridge.onReplayLoaded(self.engine.observe());
        self.pause(false, true);
        self.autopause.rebase(self.engine.observe(), true);
        self.syncUi();
        const nextArena = playback.engine.scenario.arena;
        if (prevArena.width !== nextArena.width || prevArena.depth !== nextArena.depth) {
          self.view.fitArena(nextArena.width, nextArena.depth, self.measureDomExclusions());
        }
        self.renderFrame();
        return self.engine.observe();
      },
      getContent(): { tuning: TuningConfig; scenario: ScenarioConfig } {
        return {
          tuning: JSON.parse(JSON.stringify(self.engine.tuning)) as TuningConfig,
          scenario: JSON.parse(JSON.stringify(self.engine.scenario)) as ScenarioConfig,
        };
      },
    };
  }

  private pause(keepBanner = false, snapCamera = false, playCue = false): void {
    const wasPaused = this.playbackClock.isPaused();
    this.prevObs = null;
    this.playbackClock.pause(performance.now());
    this.view.setPaused(true, snapCamera);
    if (!wasPaused || playCue) {
      this.audioBridge.onPauseStateChange(true, playCue && !wasPaused);
    }
    if (!keepBanner) {
      this.showAutopauseBanner = false;
      this.secondaryCausesExpanded = false;
    }
    this.syncUi();
    this.renderFrame();
  }

  private resume(playCue = false): void {
    if (this.engine.getState().result !== 'running') return;
    if (document.hidden || !this.playbackClock.isPaused()) return;
    if (this.playbackClock.resume(performance.now(), true, !document.hidden)) {
      this.view.setPaused(false, false);
      this.audioBridge.onPauseStateChange(false, playCue);
      this.showAutopauseBanner = false;
      this.secondaryCausesExpanded = false;
      this.syncUi();
      this.renderFrame();
    }
  }

  private togglePause(): void {
    if (this.playbackClock.isPaused()) this.resume(true);
    else this.pause(false, false, true);
  }

  private resetEncounter(): void {
    this.prevObs = null;
    this.dsl.reset();
    this.selectedActorId = 'ally_ren';
    this.inspectedUnitId = null;
    this.flankEnemyId = null;
    this.clearTransientUiState();
    this.clearEncounterTracking();
    this.audioBridge.onReset();
    this.playbackClock.pause(performance.now());
    this.view.setPaused(true, true);
    this.autopause.rebase(this.engine.observe(), true);
    this.showAutopauseBanner = false;
    this.secondaryCausesExpanded = false;
    this.syncUi();
    this.view.fitArena(
      this.engine.scenario.arena.width,
      this.engine.scenario.arena.depth,
      this.measureDomExclusions()
    );
    this.renderFrame();
  }

  private dismissToast(): void {
    if (this.toastTimeout !== null) {
      window.clearTimeout(this.toastTimeout);
      this.toastTimeout = null;
    }
    if (!this.elToast.classList.contains('hidden')) {
      this.elToast.classList.add('hidden');
      this.renderFrame();
    }
  }

  private showToast(message: string, isError = true, dismissible = false): void {
    this.elToast.textContent = message;
    this.elToast.classList.remove('hidden', 'ok', 'err');
    this.elToast.classList.add(isError ? 'err' : 'ok');
    this.elToast.style.pointerEvents = dismissible ? 'auto' : '';
    this.elToast.style.cursor = dismissible ? 'pointer' : '';
    this.elToast.onclick = dismissible ? () => this.dismissToast() : null;
    if (this.toastTimeout !== null) window.clearTimeout(this.toastTimeout);
    this.toastTimeout = window.setTimeout(() => {
      this.toastTimeout = null;
      this.elToast.classList.add('hidden');
      this.renderFrame();
    }, dismissible ? 8000 : 2400);
    this.renderFrame();
  }

  private issuePlayerCommand(cmd: QueuableCommand, shiftQueue: boolean): boolean {
    const finalCmd: CombatCommand = shiftQueue
      ? { kind: 'queue', actorId: cmd.actorId, command: cmd }
      : cmd;
    const res = this.engine.issue(finalCmd);
    if (!res.ok) {
      this.showToast(`${res.code}: ${res.message}`, true);
      return false;
    }
    this.consumeNewEvents(res.events);
    this.audioBridge.onManualOrderAccepted();
    this.syncUi();
    this.renderFrame();
    return true;
  }

  private triggerFlank(shiftQueue: boolean): void {
    const obs = this.engine.observe();
    const target = this.getLivingFlankTarget(obs);
    if (!target) {
      this.showToast('INVALID_TARGET: No living enemy to flank', true);
      return;
    }
    this.issuePlayerCommand({ kind: 'flank', actorId: this.selectedActorId, targetId: target.id }, shiftQueue);
  }

  private triggerSkillSlot(actorId: string, slot: Slot, shiftQueue: boolean): void {
    const obs = this.engine.observe();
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
      this.issuePlayerCommand(
        { kind: 'cast', actorId, slot, target: { kind: 'self' } },
        shiftQueue
      );
      return;
    }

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
    this.refreshHoverFromCursor();
    this.syncUi();
    this.renderFrame();
  }

  private updateTargetingPreview(): void {
    if (!this.targetingMode) return;
    const tm = this.targetingMode;
    tm.hoverWorld = this.hoverWorld;
    tm.hoverUnitId = this.hoverUnitId;

    if (tm.targetMode === 'point') {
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
      const obs = this.engine.observe();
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

  private hitTestUnits(
    screenX: number,
    screenY: number,
    teamFilter: 'ally' | 'enemy' | null = null
  ): UnitObservation[] {
    const obs = this.engine.observe();
    const hits = this.view.hitTestUnits(screenX, screenY, obs, teamFilter);
    const byId = new Map(obs.units.map((u) => [u.id, u]));
    const out: UnitObservation[] = [];
    for (const h of hits) {
      const u = byId.get(h.unitId);
      if (u && u.alive) out.push(u);
    }
    return out;
  }

  /**
   * Single authoritative screen-to-target resolver used identically by mousemove,
   * mousedown confirmation, and every recompute trigger (§4.1).
   * Filters living candidates by requested team BEFORE distance + canonical-order tie-break.
   */
  private resolveTargetingHover(
    screenX: number,
    screenY: number
  ): { world: Vec2 | null; unitId: string | null; unit: UnitObservation | null } {
    const world = this.view.screenToWorld(screenX, screenY);
    const tm = this.targetingMode;
    const teamFilter: 'ally' | 'enemy' | null =
      tm && (tm.targetMode === 'enemy' || tm.targetMode === 'ally') ? tm.targetMode : null;
    const hits = this.hitTestUnits(screenX, screenY, teamFilter);
    const unit = hits.length > 0 ? hits[0] : null;
    return { world, unitId: unit ? unit.id : null, unit };
  }

  private refreshHoverFromCursor(): void {
    if (!this.cursorScreen) {
      this.hoverWorld = null;
      this.hoverUnitId = null;
      if (this.targetingMode) this.updateTargetingPreview();
      return;
    }
    const resolved = this.resolveTargetingHover(this.cursorScreen.x, this.cursorScreen.y);
    this.hoverWorld = resolved.world;
    this.hoverUnitId = resolved.unitId;
    if (this.targetingMode) this.updateTargetingPreview();
  }

  private refitCamera(): void {
    for (const k of this.keysHeld) this.suppressedPanKeys.add(k);
    this.keysHeld.clear();
    this.shiftHeld = false;
    this.view.resize();
    this.view.setPaused(this.playbackClock.isPaused(), true);
    this.view.fitArena(
      this.engine.scenario.arena.width,
      this.engine.scenario.arena.depth,
      this.measureDomExclusions()
    );
    this.refreshHoverFromCursor();
    this.renderFrame();
  }

  private bindDomControls(): void {
    const sig = this.inputAbort.signal;
    this.elPhaseBtn.addEventListener('click', () => this.togglePause(), { signal: sig });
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
        const next = !this.engine.observe().teamAutoMode;
        const res = this.engine.issue({ kind: 'set_team_auto', enabled: next });
        if (res.ok) this.consumeNewEvents(res.events);
        this.syncUi();
        this.renderFrame();
      },
      { signal: sig }
    );
    document.getElementById('btn-restart')?.addEventListener('click', () => this.resetEncounter(), { signal: sig });
    document.getElementById('btn-refit')?.addEventListener('click', () => this.refitCamera(), { signal: sig });
    document.getElementById('btn-play-again')?.addEventListener('click', () => this.resetEncounter(), { signal: sig });

    // Flank button mirrors F including Shift-queue (§4.4)
    this.elFlankBtn.addEventListener(
      'click',
      (e) => {
        this.triggerFlank(e.shiftKey);
      },
      { signal: sig }
    );

    // Monitor secondary tabs (INSPECT | HITS) with independent scroll preservation
    const setTab = (next: 'inspect' | 'hits') => {
      if (this.monitorTab === next) return;
      this.monitorTabScroll[this.monitorTab] = this.elMonitorSecondary.scrollTop;
      this.monitorTab = next;
      this.syncUi();
      this.elMonitorSecondary.scrollTop = this.monitorTabScroll[this.monitorTab];
      this.renderFrame();
    };
    this.elTabInspect.addEventListener('click', () => setTab('inspect'), { signal: sig });
    this.elTabHits.addEventListener('click', () => setTab('hits'), { signal: sig });
    this.elMonitorSecondary.addEventListener(
      'scroll',
      () => {
        this.monitorTabScroll[this.monitorTab] = this.elMonitorSecondary.scrollTop;
      },
      { signal: sig }
    );

    // Delegated click / keyboard inspection for enemy rows & inspector chips
    this.elMonitorPinned.addEventListener(
      'click',
      (e) => {
        const row = (e.target as HTMLElement).closest<HTMLElement>('[data-enemy-monitor]');
        if (!row) return;
        const id = row.getAttribute('data-enemy-monitor');
        if (id) {
          this.inspectUnit(id);
          this.monitorTab = 'inspect';
          this.syncUi();
          this.renderFrame();
        }
      },
      { signal: sig }
    );
    this.elMonitorPinned.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        const row = (e.target as HTMLElement).closest<HTMLElement>('[data-enemy-monitor]');
        if (!row) return;
        e.preventDefault();
        e.stopPropagation();
        const id = row.getAttribute('data-enemy-monitor');
        if (id) {
          this.inspectUnit(id);
          this.monitorTab = 'inspect';
          this.syncUi();
          this.renderFrame();
        }
      },
      { signal: sig }
    );
    this.elUnitInspector.addEventListener(
      'click',
      (e) => {
        const chip = (e.target as HTMLElement).closest<HTMLElement>('[data-inspect-id]');
        if (!chip) return;
        const id = chip.getAttribute('data-inspect-id');
        if (!id) return;
        this.inspectUnit(id);
        this.syncUi();
        this.renderFrame();
      },
      { signal: sig }
    );

    // Playback speed buttons (§2.1)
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
          this.renderFrame();
        },
        { signal: sig }
      );
    });

    // Autopause settings popover (§3.1)
    this.elAutopauseBtn.addEventListener(
      'click',
      (e) => {
        e.stopPropagation();
        this.autopausePopoverOpen = !this.autopausePopoverOpen;
        if (this.autopausePopoverOpen) this.controlsPopoverOpen = false;
        this.syncAutopauseControls();
        this.syncControlsPopover();
        this.renderFrame();
      },
      { signal: sig }
    );

    this.elAutopausePopover.addEventListener(
      'click',
      (e) => {
        e.stopPropagation();
      },
      { signal: sig }
    );

    this.elAutopausePopover.querySelectorAll<HTMLButtonElement>('button[data-ap-key]').forEach((sw) => {
      sw.addEventListener(
        'click',
        () => {
          const key = sw.getAttribute('data-ap-key') as keyof BrowserAutopause;
          const curr = this.autopause.getConfig();
          this.autopause.setConfig({ [key]: !curr[key] });
          this.syncAutopauseControls();
          this.renderFrame();
        },
        { signal: sig }
      );
    });

    // Collapsible Controls help popover (§4.4)
    this.elControlsBtn.addEventListener(
      'click',
      (e) => {
        e.stopPropagation();
        this.controlsPopoverOpen = !this.controlsPopoverOpen;
        if (this.controlsPopoverOpen) this.autopausePopoverOpen = false;
        this.syncAutopauseControls();
        this.syncControlsPopover();
        this.renderFrame();
      },
      { signal: sig }
    );

    this.elControlsPopover.addEventListener(
      'click',
      (e) => {
        e.stopPropagation();
      },
      { signal: sig }
    );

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
        if (changed) this.renderFrame();
      },
      { signal: this.inputAbort.signal }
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
        this.view.resize();
        this.view.fitArena(
          this.engine.scenario.arena.width,
          this.engine.scenario.arena.depth,
          this.measureDomExclusions()
        );
        this.refreshHoverFromCursor();
        this.renderFrame();
      },
      { signal: sig }
    );

    document.addEventListener(
      'visibilitychange',
      () => {
        this.keysHeld.clear();
        this.suppressedPanKeys.clear();
        this.shiftHeld = false;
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
        this.shiftHeld = false;
      },
      { signal: sig }
    );

    canvas.addEventListener(
      'pointercancel',
      () => {
        this.keysHeld.clear();
        this.shiftHeld = false;
      },
      { signal: sig }
    );

    canvas.addEventListener(
      'contextmenu',
      (e) => {
        e.preventDefault();
        this.keysHeld.clear();
      },
      { signal: sig }
    );

    canvas.addEventListener(
      'mousemove',
      (e) => {
        const rect = canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        this.cursorScreen = { x: sx, y: sy };
        this.shiftHeld = e.shiftKey;
        this.refreshHoverFromCursor();
        this.renderFrame();
      },
      { signal: sig }
    );

    canvas.addEventListener(
      'mouseleave',
      () => {
        this.cursorScreen = null;
        this.refreshHoverFromCursor();
        this.renderFrame();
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
        this.refreshHoverFromCursor();
        this.renderFrame();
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

      if (e.button === 2) {
        e.preventDefault();
        if (this.targetingMode) {
          this.targetingMode = null;
          this.refreshHoverFromCursor();
          this.syncUi();
          this.renderFrame();
          return;
        }
        const world = this.view.screenToWorld(sx, sy);
        const clickedEnemy = this.hitTestUnits(sx, sy, 'enemy')[0] ?? null;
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
        return;
      }

      if (e.button === 0) {
        if (this.targetingMode) {
          const tm = this.targetingMode;
          const resolved = this.resolveTargetingHover(sx, sy);
          this.hoverWorld = resolved.world;
          this.hoverUnitId = resolved.unitId;
          this.updateTargetingPreview();

          if (tm.targetMode === 'point') {
            if (!resolved.world) {
              this.showToast('OUT_OF_ARENA: Click inside the arena bounds', true);
              this.renderFrame();
              return;
            }
            const ok = this.issuePlayerCommand(
              { kind: 'cast', actorId: tm.actorId, slot: tm.slot, target: { kind: 'point', pos: resolved.world } },
              e.shiftKey
            );
            if (ok) {
              this.targetingMode = null;
              this.refreshHoverFromCursor();
            }
          } else {
            const wantTeam = tm.targetMode === 'ally' ? 'ally' : 'enemy';
            const picked = resolved.unit;
            if (!picked) {
              this.showToast(`INVALID_TARGET: Click a valid ${wantTeam} target`, true);
              this.renderFrame();
              return;
            }
            const ok = this.issuePlayerCommand(
              { kind: 'cast', actorId: tm.actorId, slot: tm.slot, target: { kind: 'unit', id: picked.id } },
              e.shiftKey
            );
            if (ok) {
              this.targetingMode = null;
              this.refreshHoverFromCursor();
            }
          }
          this.syncUi();
          this.renderFrame();
          return;
        }

        const hits = this.hitTestUnits(sx, sy);
        if (hits.length > 0) {
          const sameSpot =
            this.lastClickScreen !== null &&
            Math.hypot(sx - this.lastClickScreen.x, sy - this.lastClickScreen.y) <= 8;

          let chosen: UnitObservation;
          if (sameSpot && hits.length > 1) {
            this.clickCycleIndex = (this.clickCycleIndex + 1) % hits.length;
            chosen = hits[this.clickCycleIndex];
          } else {
            this.clickCycleIndex = 0;
            const currentInHits = hits.find((u) => u.id === this.selectedActorId);
            chosen = currentInHits ?? hits[0];
          }
          this.lastClickScreen = { x: sx, y: sy };

          if (chosen.team === 'ally') {
            this.selectedActorId = chosen.id;
            this.dsl.selectedActorId = chosen.id;
          } else {
            this.inspectUnit(chosen.id);
          }
          this.refreshHoverFromCursor();
          this.syncUi();
          this.renderFrame();
        }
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
          this.renderFrame();
        }
      }
      const targetEl = e.target as HTMLElement | null;
      const inPopover = this.isPopoverTarget(targetEl);
      const isEditable = this.isEditableTarget(targetEl);
      const isInteractive = this.isInteractiveControlTarget(targetEl);
      const isCombatFocus = this.isCombatFocusTarget(targetEl);

      const key = e.key;
      const lower = key.toLowerCase();
      const hasModifier = e.ctrlKey || e.metaKey || e.altKey;

      if (key === 'Escape') {
        if (this.autopausePopoverOpen) {
          this.autopausePopoverOpen = false;
          this.syncUi();
          this.elAutopauseBtn.focus();
          this.renderFrame();
          return;
        }
        if (this.controlsPopoverOpen) {
          this.controlsPopoverOpen = false;
          this.syncUi();
          this.elControlsBtn.focus();
          this.renderFrame();
          return;
        }
        if (this.targetingMode) {
          this.targetingMode = null;
          this.refreshHoverFromCursor();
          this.syncUi();
          this.renderFrame();
        }
        return;
      }

      if (isEditable || inPopover) {
        return;
      }

      if (key === 'Tab') {
        if (!isCombatFocus || isInteractive || e.repeat || hasModifier) return;
        e.preventDefault();
        this.togglePause();
        return;
      }
      if (key === ' ') {
        if (!isCombatFocus || isInteractive) return;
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
        this.renderFrame();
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

      if (key === '1') {
        this.selectedActorId = 'ally_ren';
        this.dsl.selectedActorId = 'ally_ren';
        this.targetingMode = null;
        this.refreshHoverFromCursor();
        this.syncUi();
        this.renderFrame();
        return;
      }
      if (key === '2') {
        this.selectedActorId = 'ally_kurumi';
        this.dsl.selectedActorId = 'ally_kurumi';
        this.targetingMode = null;
        this.refreshHoverFromCursor();
        this.syncUi();
        this.renderFrame();
        return;
      }
      if (key === '3') {
        this.selectedActorId = 'ally_manami';
        this.dsl.selectedActorId = 'ally_manami';
        this.targetingMode = null;
        this.refreshHoverFromCursor();
        this.syncUi();
        this.renderFrame();
        return;
      }
      if (key === '4') {
        this.selectedActorId = 'ally_simone';
        this.dsl.selectedActorId = 'ally_simone';
        this.targetingMode = null;
        this.refreshHoverFromCursor();
        this.syncUi();
        this.renderFrame();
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
        this.refreshHoverFromCursor();
        this.issuePlayerCommand({ kind: 'stop', actorId: this.selectedActorId }, false);
        return;
      }
      if (lower === 'h') {
        this.targetingMode = null;
        this.refreshHoverFromCursor();
        this.issuePlayerCommand({ kind: 'hold', actorId: this.selectedActorId }, e.shiftKey);
        return;
      }
      if (lower === 'c') {
        const res = this.engine.issue({ kind: 'cancel', actorId: this.selectedActorId, lane: 'aura' });
        if (!res.ok) this.showToast(`${res.code}: ${res.message}`, true);
        else this.consumeNewEvents(res.events);
        this.syncUi();
        this.renderFrame();
        return;
      }
      if (lower === 'f') {
        this.triggerFlank(e.shiftKey);
        return;
      }
      if (lower === 't') {
        if (e.repeat || hasModifier) return;
        const next = !this.engine.observe().teamAutoMode;
        const res = this.engine.issue({ kind: 'set_team_auto', enabled: next });
        if (res.ok) this.consumeNewEvents(res.events);
        this.syncUi();
        this.renderFrame();
        return;
      }
      if (lower === 'v') {
        if (e.repeat || hasModifier || e.shiftKey || this.autopausePopoverOpen || this.controlsPopoverOpen) return;
        this.setViewMode(this.viewMode === '3d' ? '2d' : '3d');
        return;
      }
      if (lower === 'r') {
        this.resetEncounter();
        return;
      }
    },
    { signal: sig }
    );

    window.addEventListener(
      'keyup',
      (e) => {
        if (e.key === 'Shift') {
          this.shiftHeld = false;
          if (this.targetingMode) {
            this.updateTargetingPreview();
            this.renderFrame();
          }
        }
        const lower = e.key.toLowerCase();
        this.keysHeld.delete(lower);
        this.suppressedPanKeys.delete(lower);
      },
      { signal: sig }
    );
  }

  private loop = (nowMs: number): void => {
    try {
      const visible = !document.hidden;
      const running = this.engine.getState().result === 'running';

      const frame = this.playbackClock.advanceFrame(nowMs, visible, running, () => {
        this.prevObs = this.engine.observe();
        const dslRes = this.dsl.advanceWithAutopause(1, null);
        this.consumeNewEvents(dslRes.events);
        const obs = this.engine.observe();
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
      const panSpeed = 480 * (frame.cameraDtMs / 1000);
      if (this.keysHeld.has('a') || this.keysHeld.has('arrowleft')) panX -= panSpeed;
      if (this.keysHeld.has('d') || this.keysHeld.has('arrowright')) panX += panSpeed;
      if (this.keysHeld.has('w') || this.keysHeld.has('arrowup')) panY -= panSpeed;
      if (this.keysHeld.has('s') || this.keysHeld.has('arrowdown')) panY += panSpeed;
      if (panX !== 0 || panY !== 0) {
        this.view.panByPixels(panX, panY);
        this.refreshHoverFromCursor();
      }

      const camUpdated = this.view.updateCamera(frame.cameraDtMs);
      if (camUpdated) {
        this.refreshHoverFromCursor();
      }

      const stepped = frame.steps > 0;
      const isRunningLive =
        !this.playbackClock.isPaused() && visible && this.engine.getState().result === 'running';
      if (stepped) {
        this.syncUi();
      }
      if (isRunningLive) {
        this.syncSmoothMonitorBars(this.playbackClock.getSubTickFraction());
      }
      if (stepped || isRunningLive || panX !== 0 || panY !== 0 || camUpdated) {
        this.renderFrame();
        if (this.cursorScreen) {
          const prevHoverUnit = this.hoverUnitId;
          const prevHoverWorld = this.hoverWorld;
          this.refreshHoverFromCursor();
          const hoverChanged =
            this.hoverUnitId !== prevHoverUnit ||
            (this.hoverWorld?.x !== prevHoverWorld?.x || this.hoverWorld?.z !== prevHoverWorld?.z);
          if (hoverChanged || this.targetingMode) {
            this.renderFrame();
          }
        }
      }
    } finally {
      this.rafId = requestAnimationFrame(this.loop);
    }
  };

  private syncSmoothMonitorBars(alpha: number): void {
    const fills = this.elMonitorPinned.querySelectorAll<HTMLElement>('.mon-bar-fill[data-bar-total]');
    for (const fill of fills) {
      const elapsed = Number(fill.getAttribute('data-bar-elapsed') ?? '0');
      const total = Number(fill.getAttribute('data-bar-total') ?? '0');
      if (total > 0) {
        const pct = Math.max(0, Math.min(100, ((elapsed + alpha) / total) * 100));
        fill.style.width = `${pct.toFixed(2)}%`;
      }
    }
  }

  private renderFrame(): void {
    if (!this.view) return;
    const obs = this.engine.observe();
    const isRunningLive = !this.playbackClock.isPaused() && !document.hidden && obs.result === 'running';
    const subTickAlpha = isRunningLive ? this.playbackClock.getSubTickFraction() : 0;
    this.view.render({
      obs,
      prevObs: isRunningLive ? this.prevObs : null,
      subTickAlpha,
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
      domExclusions: this.measureDomExclusions(),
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
    const topRect = document.getElementById('hud-top')?.getBoundingClientRect();
    const rawTop = topRect ? Math.ceil(topRect.bottom + 4) : 8;
    const safeTop = Math.max(8, Math.min(rawTop, Math.max(8, window.innerHeight - 120)));
    const maxH = Math.max(80, window.innerHeight - safeTop - 12);
    this.elOverflowFallback.style.top = `${safeTop}px`;
    this.elOverflowFallback.style.maxHeight = `${maxH}px`;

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

  private syncSpeedControls(): void {
    const speed = this.playbackClock.getSpeed();
    document.querySelectorAll<HTMLButtonElement>('button[data-speed]').forEach((btn) => {
      const btnSpeed = Number(btn.getAttribute('data-speed'));
      const active = btnSpeed === speed;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    this.elTimeLegend.textContent = formatTimeLegend(speed);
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
        const launchTxt =
          tl.remainingLaunchTicks.length > 0
            ? `LAUNCH ${formatTickBoundary(tl.remainingLaunchTicks[0])} · `
            : '';
        if (tl.nextImpactTick !== null) {
          const d = Math.max(0, tl.nextImpactTick - obs.tick);
          timing = tl.isSweep
            ? `SWEEP ${formatTickDuration(d)} · ${formatSimSeconds(d)} · ${formatRealSeconds(d, speed)}`
            : `${launchTxt}HIT ${formatTickBoundary(tl.nextImpactTick)} (${formatTickDuration(d)} / ${formatSimSeconds(d)} / ${formatRealSeconds(d, speed)})`;
        }
      }
      return [actorName, skName, timing, cause.cue].filter(Boolean).join(' · ');
    }

    if (cause.rule === 'enemyBreak' || cause.rule === 'alliedBreak') {
      const brk = actor?.statuses.find((s) => s.id === 'broken');
      const rem = brk ? Math.max(0, brk.untilTick - obs.tick) : null;
      const win =
        rem !== null
          ? `BRK ${formatTickDuration(rem)} (until ${formatTickBoundary(brk!.untilTick)})`
          : 'BROKEN';
      return `${actorName} · ${win} · ${cause.cue}`;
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

    const activeEl = document.activeElement;
    const restoreFocus =
      activeEl?.id === 'btn-autopause-resume'
        ? 'resume'
        : activeEl?.hasAttribute('data-ap-toggle-more')
          ? 'more'
          : null;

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
    this.elAutopauseBanner.innerHTML = `
      <div class="ap-banner-main">
        <span class="ap-banner-tag">AUTO-PAUSED</span>
        <span class="ap-banner-text">${escapeHtml(primary)}</span>
        ${moreBtn}
        <span class="ap-banner-resume">Space / Tab / <button type="button" id="btn-autopause-resume" class="ap-banner-resume-btn" data-testid="autopause-resume">Resume</button></span>
      </div>
      ${extraList}
    `;

    const resumeBtn = this.elAutopauseBanner.querySelector<HTMLButtonElement>('#btn-autopause-resume');
    if (resumeBtn) {
      resumeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.resume();
      });
    }

    const toggleMore = this.elAutopauseBanner.querySelector<HTMLButtonElement>('[data-ap-toggle-more]');
    if (toggleMore) {
      toggleMore.addEventListener('click', (e) => {
        e.stopPropagation();
        this.secondaryCausesExpanded = !this.secondaryCausesExpanded;
        this.syncAutopauseBanner(this.engine.observe(), byId, this.playbackClock.getSpeed());
        this.renderFrame();
      });
    }

    if (restoreFocus === 'resume' && resumeBtn) {
      resumeBtn.focus({ preventScroll: true });
    } else if (restoreFocus === 'more' && toggleMore) {
      toggleMore.focus({ preventScroll: true });
    }
  }

  private syncUi(): void {
    const obs = this.engine.observe();
    const speed = this.playbackClock.getSpeed();
    const paused = this.playbackClock.isPaused();
    const byId = new Map<string, UnitObservation>();
    for (const u of obs.units) byId.set(u.id, u);

    this.syncSpeedControls();
    this.syncAutopauseControls();
    this.syncControlsPopover();
    this.syncAutopauseBanner(obs, byId, speed);

    // Sync Flank button (§4.4)
    const flankTarget = this.getLivingFlankTarget(obs);
    if (flankTarget) {
      this.elFlankBtn.disabled = false;
      this.elFlankBtn.textContent = `Flank ${flankTarget.displayName} (F)`;
      this.elFlankBtn.setAttribute('aria-label', `Flank ${flankTarget.displayName}`);
    } else {
      this.elFlankBtn.disabled = true;
      this.elFlankBtn.textContent = 'Flank (no target)';
      this.elFlankBtn.setAttribute('aria-label', 'Flank disabled, no living enemy');
    }

    this.elScenarioName.textContent = obs.scenarioName.toUpperCase();
    this.elTickClock.textContent = `${formatTickBoundary(obs.tick)} · ${formatSimSeconds(obs.tick)}`;
    this.elRemainingTime.textContent = `${formatTickDuration(obs.remainingTicks)} · ${formatSimSeconds(obs.remainingTicks)} · ${formatRealSeconds(obs.remainingTicks, speed)} left`;

    const aliveEnemies = obs.units.filter((u) => u.team === 'enemy' && u.alive).length;
    this.elObjective.textContent = `${aliveEnemies} ${aliveEnemies === 1 ? 'hostile' : 'hostiles'} left`;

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
      this.elContextHint.textContent = `AIM [${this.targetingMode.slot}] ${this.targetingMode.displayName} — L-Click confirm · R-Click/ESC cancel`;
      this.elContextHint.classList.remove('hidden');
    } else {
      this.elContextHint.classList.add('hidden');
    }

    // Bottom 4-pilot squad cards (updated in place to preserve focus & stable DOM nodes)
    const allies = obs.units.filter((u) => u.team === 'ally');
    const allyIds = allies.map((u) => u.id);
    const sameCardOrder =
      allyIds.length === this.squadCardOrder.length &&
      allyIds.every((id, i) => id === this.squadCardOrder[i]) &&
      this.elSquadDeck.children.length === allyIds.length;

    if (!sameCardOrder) {
      this.squadCardOrder = allyIds;
      const tacticOptionsHtml = Object.entries(this.engine.tuning.tactics)
        .map(([tid, cfg]) => `<option value="${escapeHtml(tid)}">${escapeHtml(cfg.displayName)}</option>`)
        .join('');
      this.elSquadDeck.innerHTML = allies
        .map((u, idx) => {
          const mkBtn = (slot: Slot) =>
            `<button type="button" class="skill-btn" data-actor="${u.id}" data-slot="${slot}" data-testid="skill-${u.id}-${slot}">
              <span class="skill-key">${slot}</span>
              <span class="skill-name"></span>
              <span class="skill-meta"></span>
            </button>`;
          const aegisPipHtml =
            u.id === 'ally_kurumi'
              ? `<span class="aegis-pips empty" data-aegis-pips="${u.id}" data-testid="aegis-charges">⚡0/3</span>`
              : '';
          const portraitSrc = `${import.meta.env.BASE_URL}assets/pilots/${u.unit}.png`;
          return `<div class="pilot-card" data-actor-card="${u.id}" data-testid="pilot-card-${u.id}">
            <div class="pilot-header">
              <span class="pilot-num">${idx + 1}</span>
              <span class="pilot-name">${escapeHtml(u.displayName.toUpperCase())}</span>
              <span class="pilot-frame">${escapeHtml(u.frame)}</span>
              <span class="pilot-target"></span>
            </div>
            <div class="pilot-top-row">
              <div class="pilot-portrait">
                <img src="${escapeHtml(portraitSrc)}" alt="${escapeHtml(u.displayName)}" data-testid="pilot-portrait-${u.id}" />
              </div>
              <div class="pilot-bars">
                <div class="bar-row"><span class="bar-lbl">HP</span><div class="bar-track"><div class="bar-fill hp"></div></div><span class="bar-val" data-val="hp"></span></div>
                <div class="bar-row"><span class="bar-lbl">EN</span><div class="bar-track"><div class="bar-fill en"></div></div><span class="bar-val" data-val="en"></span></div>
                <div class="bar-row"><span class="bar-lbl">BR</span><div class="bar-track"><div class="bar-fill br" data-bar="br"></div></div><span class="bar-val" data-val="br"></span></div>
              </div>
            </div>
            <div class="pilot-tactic-row">
              <select class="tactic-select" data-tactic-actor="${u.id}" data-testid="tactic-select-${u.id}" aria-label="${escapeHtml(u.displayName)} tactic">${tacticOptionsHtml}</select>
              ${aegisPipHtml}
            </div>
            <div class="card-action idle"></div>
            <div class="pilot-skills">
              ${mkBtn('Q')}
              ${mkBtn('E')}
            </div>
          </div>`;
        })
        .join('');

      this.elSquadDeck.querySelectorAll<HTMLElement>('[data-actor-card]').forEach((card) => {
        card.addEventListener('click', (e) => {
          if ((e.target as HTMLElement).closest('button[data-slot], select.tactic-select')) return;
          const id = card.getAttribute('data-actor-card');
          if (id) {
            this.selectedActorId = id;
            this.dsl.selectedActorId = id;
            this.targetingMode = null;
            this.refreshHoverFromCursor();
            this.syncUi();
            this.renderFrame();
          }
        });
      });

      this.elSquadDeck.querySelectorAll<HTMLSelectElement>('select[data-tactic-actor]').forEach((sel) => {
        sel.addEventListener('click', (e) => e.stopPropagation());
        sel.addEventListener('change', (e) => {
          e.stopPropagation();
          const actorId = sel.getAttribute('data-tactic-actor')!;
          const res = this.engine.issue({ kind: 'set_tactic', actorId, tacticId: sel.value });
          if (!res.ok) this.showToast(`${res.code}: ${res.message}`, true);
          else this.consumeNewEvents(res.events);
          this.syncUi();
          this.renderFrame();
        });
      });

      this.elSquadDeck.querySelectorAll<HTMLButtonElement>('button[data-slot]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const actorId = btn.getAttribute('data-actor')!;
          const slot = btn.getAttribute('data-slot') as Slot;
          this.selectedActorId = actorId;
          this.dsl.selectedActorId = actorId;
          this.triggerSkillSlot(actorId, slot, e.shiftKey);
        });
      });
    }

    allies.forEach((u, idx) => {
      const card = this.elSquadDeck.children[idx] as HTMLElement | undefined;
      if (!card) return;
      const isSel = u.id === this.selectedActorId;
      const hpPct = Math.round((u.resources.hp / u.resources.maxHp) * 100);
      const enPct = Math.round((u.resources.energy / u.resources.maxEnergy) * 100);
      const brPct = Math.round((u.resources.break / u.resources.maxBreak) * 100);
      const tgtName = u.targetId ? byId.get(u.targetId)?.displayName ?? u.targetId : 'No target';
      const isBroken = u.statuses.some((s) => s.id === 'broken');
      const isThreatened = u.threatenedBy.length > 0;

      card.classList.toggle('selected', isSel);
      card.classList.toggle('dead', !u.alive);
      card.classList.toggle('threatened', isThreatened);

      const elTgt = card.querySelector('.pilot-target');
      if (elTgt) elTgt.textContent = u.alive ? `→ ${tgtName}` : 'DOWN';

      const hpFill = card.querySelector<HTMLElement>('.bar-fill.hp');
      const enFill = card.querySelector<HTMLElement>('.bar-fill.en');
      const brFill = card.querySelector<HTMLElement>('[data-bar="br"]');
      if (hpFill) hpFill.style.width = `${hpPct}%`;
      if (enFill) enFill.style.width = `${enPct}%`;
      if (brFill) {
        brFill.style.width = `${brPct}%`;
        brFill.classList.toggle('broken', isBroken);
        brFill.classList.toggle('br', !isBroken);
      }
      const hpVal = card.querySelector('[data-val="hp"]');
      const enVal = card.querySelector('[data-val="en"]');
      const brVal = card.querySelector('[data-val="br"]');
      if (hpVal) hpVal.textContent = `${u.resources.hp}/${u.resources.maxHp}`;
      if (enVal) enVal.textContent = `${u.resources.energy}/${u.resources.maxEnergy}`;
      if (brVal) brVal.textContent = `${u.resources.break}/${u.resources.maxBreak}`;

      const tacticSel = card.querySelector<HTMLSelectElement>('select[data-tactic-actor]');
      if (tacticSel && u.tacticId && tacticSel.value !== u.tacticId) {
        tacticSel.value = u.tacticId;
      }
      const aegisPips = card.querySelector<HTMLElement>('[data-aegis-pips]');
      if (aegisPips) {
        aegisPips.textContent = `⚡${u.aegisCharges}/3`;
        aegisPips.classList.toggle('empty', u.aegisCharges === 0);
      }

      const elAction = card.querySelector('.card-action');
      if (elAction) {
        const parts: string[] = [];
        if (u.actions.foreground) {
          const tl = computeActionTimeline(u.actions.foreground, obs.tick, this.engine.tuning, obs.deliveries);
          const remTxt = tl.phaseRemainingTicks !== null ? formatTickDuration(tl.phaseRemainingTicks) : '∞';
          const hitTxt =
            tl.nextImpactTick !== null
              ? ` · ${tl.isSweep ? 'SWEEP' : 'HIT'} ${formatTickDuration(Math.max(0, tl.nextImpactTick - obs.tick))}`
              : '';
          parts.push(`${u.actions.foreground.displayName} · ${u.actions.foreground.phase.toUpperCase()} ${remTxt}${hitTxt}`);
          elAction.className = `card-action ${u.actions.foreground.phase}`;
        }
        if (u.actions.aura) {
          const held = u.actions.aura.footprint.kind === 'aura' ? u.actions.aura.footprint.affectedIds.length : 0;
          const remAura =
            u.actions.aura.totalTicks !== null
              ? formatTickDuration(Math.max(0, u.actions.aura.totalTicks - u.actions.aura.elapsedTicks))
              : '∞';
          parts.push(`Aegis ${remAura} (${held} held)`);
          if (!u.actions.foreground) elAction.className = 'card-action aura';
        }
        if (parts.length > 0) {
          elAction.textContent = parts.join(' | ');
        } else {
          elAction.className = 'card-action idle';
          const autoSuffix =
            obs.teamAutoMode
              ? obs.tick < u.manualOverrideUntilTick
                ? ` · MAN ${formatSimSeconds(u.manualOverrideUntilTick - obs.tick)}`
                : ' · AUTO'
              : '';
          elAction.textContent = `${u.movement.kind.toUpperCase()}${autoSuffix}${u.queue.length > 0 ? ` · +${u.queue.length} queued` : ''}`;
        }
      }

      (['Q', 'E'] as const).forEach((slot) => {
        const btn = card.querySelector<HTMLButtonElement>(`button[data-slot="${slot}"]`);
        if (!btn) return;
        const sk = u.skills[slot];
        const isTargeting =
          this.targetingMode?.actorId === u.id && this.targetingMode?.slot === slot;
        const readiness = formatSkillReadiness(sk, isBroken);
        const empowerSuffix =
          u.id === 'ally_kurumi' && slot === 'E' && u.aegisCharges > 0 ? ` · ⚡${u.aegisCharges}` : '';
        const status = `${sk.energyCost} EN · ${readiness}${empowerSuffix}`;
        btn.classList.toggle('active', sk.active);
        btn.classList.toggle('targeting', isTargeting);
        btn.classList.toggle('disabled', !sk.ready && !sk.active);
        const elName = btn.querySelector('.skill-name');
        const elMeta = btn.querySelector('.skill-meta');
        if (elName) elName.textContent = sk.displayName;
        if (elMeta) elMeta.textContent = status;
      });
    });

    // Right-side ENEMY ACTIONS monitor with Target / Original Mark / Exposure clarity (§4.1)
    const renderFgMonitorBlock = (
      owner: UnitObservation,
      fg: NonNullable<UnitObservation['actions']['foreground']>,
      isAlly: boolean
    ): string => {
      const tl = computeActionTimeline(fg, obs.tick, this.engine.tuning, obs.deliveries);
      const pct = fg.totalTicks ? Math.round((fg.elapsedTicks / fg.totalTicks) * 100) : 100;
      const rem = tl.phaseRemainingTicks !== null ? formatTickDuration(tl.phaseRemainingTicks) : '∞';
      const hasLiveWork = tl.remainingImpactCount > 0 || tl.inFlightCount > 0 || tl.visibleZoneEndTick !== null;
      const noThreat = !isAlly && !hasLiveWork;

      const mark = this.originalMarks.get(fg.instanceId);
      let markLine = '';
      if (!isAlly && fg.footprint.kind === 'circle' && fg.footprint.originRadius === 0) {
        const ptStr = `(${formatMm(fg.footprint.center.x)}, ${formatMm(fg.footprint.center.z)})`;
        const origName = mark?.targetId ? (byId.get(mark.targetId)?.displayName ?? mark.targetId) : null;
        markLine = `<div class="mon-sub mark-line">Marked: ${origName ? `${escapeHtml(origName)} → ` : ''}${ptStr}</div>`;
      } else if (!isAlly && mark?.targetId) {
        const origName = byId.get(mark.targetId)?.displayName ?? mark.targetId;
        markLine = `<div class="mon-sub mark-line">Marked: ${escapeHtml(origName)}</div>`;
      }

      let dangerLine = '';
      if (!noThreat && !isAlly) {
        const threatenedNames = obs.units
          .filter((u) => u.alive && u.team === 'ally' && u.threatenedBy.includes(owner.id))
          .map((u) => u.displayName);
        if (threatenedNames.length > 0) {
          dangerLine = `<div class="mon-sub danger-line">In danger: ${escapeHtml(threatenedNames.join(', '))}</div>`;
        }
      }

      let impactLine = '';
      const launchBit =
        tl.remainingLaunchTicks.length > 0
          ? `Launch ${formatTickBoundary(tl.remainingLaunchTicks[0])} · `
          : '';
      const flightBit =
        tl.inFlightCount > 0
          ? `In flight (${tl.inFlightCount}) · `
          : tl.visibleZoneEndTick !== null
            ? `Last check ${formatTickBoundary(tl.visibleZoneEndTick - 1)} (ends ${formatTickBoundary(tl.visibleZoneEndTick)}) · `
            : '';

      if (hasLiveWork && tl.nextImpactTick !== null) {
        const d = Math.max(0, tl.nextImpactTick - obs.tick);
        const label = tl.isSweep ? 'SWEEP' : 'HIT';
        const ticksList = tl.remainingImpactTicks.map((t) => formatTickBoundary(t)).join(', ');
        const tail = tl.isSweep
          ? `${tl.remainingImpactCount} checks [${ticksList}]`
          : `${tl.remainingImpactCount} left [${ticksList}]`;
        impactLine = `<div class="mon-loc">${flightBit}${launchBit}${label} ${formatTickDuration(d)} / ${formatSimSeconds(d)} / ${formatRealSeconds(d, speed)} · ${tail}</div>`;
      } else if (tl.isRecovering && tl.recoveryEndTick !== null) {
        impactLine = `<div class="mon-loc muted">No remaining threat · Rec until ${formatTickBoundary(tl.recoveryEndTick)}</div>`;
      } else if (noThreat) {
        impactLine = `<div class="mon-loc muted">No remaining threat</div>`;
      }

      const cls = isAlly ? 'ally-sk' : noThreat ? 'recover' : 'danger';
      const fillCls = isAlly ? ' ally' : noThreat ? ' muted' : '';
      return `<div class="mon-skill ${cls}">
        <div class="mon-skill-top"><span>${escapeHtml(fg.displayName)}</span><span>${fg.phase.toUpperCase()} ${rem}</span></div>
        <div class="mon-bar"><div class="mon-bar-fill${fillCls}" data-bar-elapsed="${fg.elapsedTicks}" data-bar-total="${fg.totalTicks}" style="width:${pct}%"></div></div>
        ${markLine}
        ${dangerLine}
        ${impactLine}
      </div>`;
    };

    const renderDetachedDeliveryBlocks = (ownerId: string, isAlly: boolean): string => {
      const owner = byId.get(ownerId);
      const fgActionId = owner?.actions.foreground?.instanceId ?? null;
      const detached = obs.deliveries.filter(
        (d) => d.actorId === ownerId && (d.actionId === null || d.actionId !== fgActionId)
      );
      if (detached.length === 0) return '';
      const groups = new Map<string, DeliveryForecast[]>();
      for (const d of detached) {
        const key = d.actionId !== null ? `act:${d.actionId}` : `basic:${d.source}`;
        const list = groups.get(key) ?? [];
        list.push(d);
        groups.set(key, list);
      }
      const entries = Array.from(groups.values()).map((list) => {
        const soonest = Math.min(...list.map((d) => d.impactTick));
        const actionId = list[0].actionId ?? Number.MAX_SAFE_INTEGER;
        return { list, soonest, actionId };
      });
      entries.sort((a, b) => a.soonest - b.soonest || a.actionId - b.actionId);
      const blocks: string[] = [];
      for (const { list, soonest } of entries) {
        const first = list[0];
        const skName =
          first.skillId && this.engine.tuning.skills[first.skillId]
            ? this.engine.tuning.skills[first.skillId].displayName
            : first.source === 'autoHeal'
              ? 'Auto Heal'
              : 'Basic Attack';
        const dTicks = Math.max(0, soonest - obs.tick);
        const isZone = list.every((d) => d.zoneId !== null);
        const maxLastCheck = Math.max(...list.map((d) => d.lastCheckTick));
        const stateTag = isZone
          ? `Checks ≤${formatTickBoundary(maxLastCheck)} (ends ${formatTickBoundary(maxLastCheck + 1)})`
          : `In flight (${list.length})`;
        blocks.push(`<div class="mon-skill ${isAlly ? 'ally-sk' : 'danger'}">
          <div class="mon-skill-top"><span>${escapeHtml(skName)}</span><span>${stateTag}</span></div>
          <div class="mon-loc">HIT ${formatTickBoundary(soonest)} (${formatTickDuration(dTicks)} / ${formatRealSeconds(dTicks, speed)})</div>
        </div>`);
      }
      return blocks.join('');
    };

    const livingEnemies = obs.units.filter((u) => u.team === 'enemy' && u.alive);
    const livingAllies = allies.filter((u) => u.alive);
    // Clear inspectedUnitId ONLY when that unit is dead or missing from obs.units
    if (this.inspectedUnitId && !obs.units.some((u) => u.id === this.inspectedUnitId && u.alive)) {
      this.inspectedUnitId = null;
    }
    const activeInspectedUnit =
      (this.inspectedUnitId
        ? obs.units.find((u) => u.id === this.inspectedUnitId && u.alive)
        : undefined) ??
      obs.units.find((u) => u.id === this.selectedActorId && u.alive) ??
      livingEnemies[0] ??
      livingAllies[0] ??
      null;

    // Persistent keyed reconciliation for #monitor-pinned so keyboard focus on enemy rows survives ticks!
    if (!this.monitorPinnedInitialized) {
      this.monitorPinnedInitialized = true;
      this.elMonitorPinned.innerHTML = `
        <div class="mon-section-title">ENEMY ACTIONS</div>
        <div id="mon-enemies-list" class="mon-list"></div>
        <div id="mon-enemies-empty" class="mon-empty hidden">All hostiles eliminated</div>
        <div class="mon-section-title">ALLY ACTIONS</div>
        <div id="mon-allies-list" class="mon-list"></div>
        <div id="mon-allies-empty" class="mon-empty hidden">Auto-engaging</div>
      `;
      this.monitorEnemiesList = this.elMonitorPinned.querySelector('#mon-enemies-list');
      this.monitorAlliesList = this.elMonitorPinned.querySelector('#mon-allies-list');
      this.monitorEnemiesEmpty = this.elMonitorPinned.querySelector('#mon-enemies-empty');
      this.monitorAlliesEmpty = this.elMonitorPinned.querySelector('#mon-allies-empty');
    }

    const detachedDeadEnemies = obs.units.filter(
      (u) =>
        u.team === 'enemy' &&
        !u.alive &&
        obs.deliveries.some((d) => d.actorId === u.id)
    );
    const enemyCanonIdx = new Map<string, number>();
    obs.units.forEach((u, i) => enemyCanonIdx.set(u.id, i));
    const enemySoonestDeadline = (u: UnitObservation): { tick: number; actionId: number } => {
      let bestTick = Number.MAX_SAFE_INTEGER;
      let bestActId = Number.MAX_SAFE_INTEGER;
      for (const d of obs.deliveries) {
        if (d.actorId !== u.id) continue;
        const actId = d.actionId ?? Number.MAX_SAFE_INTEGER;
        if (d.impactTick < bestTick || (d.impactTick === bestTick && actId < bestActId)) {
          bestTick = d.impactTick;
          bestActId = actId;
        }
      }
      if (u.alive && u.actions.foreground) {
        const tl = computeActionTimeline(u.actions.foreground, obs.tick, this.engine.tuning, obs.deliveries);
        if (tl.nextImpactTick !== null) {
          const actId = u.actions.foreground.instanceId;
          if (tl.nextImpactTick < bestTick || (tl.nextImpactTick === bestTick && actId < bestActId)) {
            bestTick = tl.nextImpactTick;
            bestActId = actId;
          }
        }
      }
      return { tick: bestTick, actionId: bestActId };
    };
    const monitorEnemies = [...livingEnemies, ...detachedDeadEnemies].sort((a, b) => {
      const da = enemySoonestDeadline(a);
      const db = enemySoonestDeadline(b);
      if (da.tick !== db.tick) return da.tick - db.tick;
      const ca = enemyCanonIdx.get(a.id) ?? 0;
      const cb = enemyCanonIdx.get(b.id) ?? 0;
      if (ca !== cb) return ca - cb;
      return da.actionId - db.actionId;
    });
    const shownEnemyIds = new Set(monitorEnemies.map((e) => e.id));
    for (const [id, node] of this.enemyMonitorNodes.entries()) {
      if (!shownEnemyIds.has(id)) {
        node.remove();
        this.enemyMonitorNodes.delete(id);
        this.monitorRowBodyHtml.delete(`e:${id}`);
      }
    }
    if (this.monitorEnemiesList) {
      monitorEnemies.forEach((e, idx) => {
        const tgtId = e.forcedTargetId ?? e.targetId;
        const tgtName = tgtId ? byId.get(tgtId)?.displayName ?? tgtId : 'No target';
        const tauntBadge = e.forcedTargetId ? '<span class="mon-badge taunt">TAUNTED</span>' : '';
        const brkSt = e.statuses.find((s) => s.id === 'broken');
        const vulnSt = e.statuses.find((s) => s.id === 'vulnerable');
        const brokenBadge = brkSt
          ? `<span class="mon-badge broken">BRK ${formatTickDuration(Math.max(0, brkSt.untilTick - obs.tick))}</span>`
          : '';
        const vulnBadge = vulnSt
          ? `<span class="mon-badge vuln">VULN ${formatTickDuration(Math.max(0, vulnSt.untilTick - obs.tick))}</span>`
          : '';
        const downBadge = !e.alive ? '<span class="mon-badge">DOWN</span>' : '';
        const isInspected = activeInspectedUnit?.id === e.id;

        let actionHtml = e.alive
          ? `<div class="mon-sub">Target: ${escapeHtml(tgtName)} · HP ${e.resources.hp}/${e.resources.maxHp} · BR ${e.resources.break}/${e.resources.maxBreak}</div>`
          : `<div class="mon-sub">Eliminated · active delivery in flight</div>`;
        if (e.alive && e.actions.foreground) {
          actionHtml += renderFgMonitorBlock(e, e.actions.foreground, false);
        }
        actionHtml += renderDetachedDeliveryBlocks(e.id, false);
        const bodyHtml = `<div class="mon-head"><b>${escapeHtml(e.displayName)}</b> ${downBadge}${tauntBadge}${brokenBadge}${vulnBadge}</div>${actionHtml}`;

        let row = this.enemyMonitorNodes.get(e.id);
        if (!row) {
          row = document.createElement('div');
          row.className = 'mon-item enemy';
          row.setAttribute('data-enemy-monitor', e.id);
          row.setAttribute('role', 'button');
          row.setAttribute('tabindex', '0');
          const bodyEl = document.createElement('div');
          bodyEl.className = 'mon-body';
          row.appendChild(bodyEl);
          this.enemyMonitorNodes.set(e.id, row);
        }
        row.classList.toggle('inspected', isInspected);
        row.setAttribute('aria-label', `Inspect ${e.displayName}`);
        const bodyKey = `e:${e.id}`;
        if (this.monitorRowBodyHtml.get(bodyKey) !== bodyHtml) {
          const bodyEl = row.querySelector('.mon-body');
          if (bodyEl) bodyEl.innerHTML = bodyHtml;
          this.monitorRowBodyHtml.set(bodyKey, bodyHtml);
        }
        if (this.monitorEnemiesList!.children[idx] !== row) {
          const wasFocused = document.activeElement === row;
          this.monitorEnemiesList!.insertBefore(row, this.monitorEnemiesList!.children[idx] ?? null);
          if (wasFocused) row.focus({ preventScroll: true });
        }
      });
    }
    this.monitorEnemiesEmpty?.classList.toggle('hidden', monitorEnemies.length > 0);

    const activeAllyKeys = new Set<string>();
    const allyEntries: Array<{ key: string; html: string }> = [];
    for (const a of livingAllies) {
      if (a.actions.aura) {
        const aff =
          a.actions.aura.footprint.kind === 'aura' && a.actions.aura.footprint.affectedIds.length > 0
            ? a.actions.aura.footprint.affectedIds.map((id) => byId.get(id)?.displayName ?? id).join(', ')
            : 'none in range';
        const remAura =
          a.actions.aura.totalTicks !== null
            ? formatTickDuration(Math.max(0, a.actions.aura.totalTicks - a.actions.aura.elapsedTicks))
            : '∞';
        const key = `${a.id}:aura`;
        activeAllyKeys.add(key);
        allyEntries.push({
          key,
          html: `<div class="mon-head"><b>${escapeHtml(a.displayName)}</b> <span class="mon-badge taunt">AEGIS ${remAura}</span></div><div class="mon-sub">120° Shield &amp; Pulse · Holding: ${escapeHtml(aff)}</div>`,
        });
      }
      if (a.actions.foreground) {
        const key = `${a.id}:fg`;
        activeAllyKeys.add(key);
        allyEntries.push({
          key,
          html: `<div class="mon-head"><b>${escapeHtml(a.displayName)}</b></div>${renderFgMonitorBlock(a, a.actions.foreground, true)}${renderDetachedDeliveryBlocks(a.id, true)}`,
        });
      } else {
        const detachedHtml = renderDetachedDeliveryBlocks(a.id, true);
        if (detachedHtml) {
          const key = `${a.id}:flight`;
          activeAllyKeys.add(key);
          allyEntries.push({
            key,
            html: `<div class="mon-head"><b>${escapeHtml(a.displayName)}</b></div>${detachedHtml}`,
          });
        }
      }
    }
    for (const [key, node] of this.allyMonitorNodes.entries()) {
      if (!activeAllyKeys.has(key)) {
        node.remove();
        this.allyMonitorNodes.delete(key);
        this.monitorRowBodyHtml.delete(`a:${key}`);
      }
    }
    if (this.monitorAlliesList) {
      allyEntries.forEach(({ key, html }, idx) => {
        let row = this.allyMonitorNodes.get(key);
        if (!row) {
          row = document.createElement('div');
          row.className = 'mon-item ally';
          this.allyMonitorNodes.set(key, row);
        }
        const cacheKey = `a:${key}`;
        if (this.monitorRowBodyHtml.get(cacheKey) !== html) {
          row.innerHTML = html;
          this.monitorRowBodyHtml.set(cacheKey, html);
        }
        if (this.monitorAlliesList!.children[idx] !== row) {
          this.monitorAlliesList!.insertBefore(row, this.monitorAlliesList!.children[idx] ?? null);
        }
      });
    }
    this.monitorAlliesEmpty?.classList.toggle('hidden', allyEntries.length > 0);

    // Sync secondary tabs (INSPECT | HITS) without resetting scroll position!
    this.elTabInspect.classList.toggle('active', this.monitorTab === 'inspect');
    this.elTabInspect.setAttribute('aria-selected', String(this.monitorTab === 'inspect'));
    this.elTabHits.classList.toggle('active', this.monitorTab === 'hits');
    this.elTabHits.setAttribute('aria-selected', String(this.monitorTab === 'hits'));
    this.elTabHits.textContent = `HITS (${this.recentHits.length})`;

    this.elUnitInspector.classList.toggle('hidden', this.monitorTab !== 'inspect');
    this.elRecentHits.classList.toggle('hidden', this.monitorTab !== 'hits');

    // Render full keyboard-accessible Unit Inspector using persistent containers to preserve focus!
    if (!this.inspectorInitialized) {
      this.inspectorInitialized = true;
      this.elUnitInspector.innerHTML = '';
      this.inspectorChipsContainer = document.createElement('div');
      this.inspectorChipsContainer.className = 'insp-chips';
      this.inspectorBodyContainer = document.createElement('div');
      this.inspectorBodyContainer.className = 'insp-body';
      this.elUnitInspector.appendChild(this.inspectorChipsContainer);
      this.elUnitInspector.appendChild(this.inspectorBodyContainer);
    }

    if (activeInspectedUnit) {
      const u = activeInspectedUnit;
      const livingAll = obs.units.filter((x) => x.alive);
      const livingIds = new Set(livingAll.map((x) => x.id));
      for (const [id, chip] of this.inspectorChipNodes.entries()) {
        if (!livingIds.has(id)) {
          chip.remove();
          this.inspectorChipNodes.delete(id);
        }
      }
      if (this.inspectorChipsContainer) {
        livingAll.forEach((x, idx) => {
          const isCur = x.id === u.id;
          const shortLbl =
            x.id === 'ally_ren'
              ? '1'
              : x.id === 'ally_kurumi'
                ? '2'
                : x.id === 'ally_manami'
                  ? '3'
                  : x.id === 'ally_simone'
                    ? '4'
                    : x.displayName.slice(0, 1).toUpperCase();
          const labelText = `${shortLbl} ${x.displayName}`;
          let chip = this.inspectorChipNodes.get(x.id);
          if (!chip) {
            chip = document.createElement('button');
            chip.type = 'button';
            chip.setAttribute('data-inspect-id', x.id);
            this.inspectorChipNodes.set(x.id, chip);
          }
          chip.className = `insp-chip ${x.team}${isCur ? ' active' : ''}`;
          chip.setAttribute('aria-pressed', String(isCur));
          if (chip.textContent !== labelText) chip.textContent = labelText;
          if (this.inspectorChipsContainer!.children[idx] !== chip) {
            this.inspectorChipsContainer!.insertBefore(chip, this.inspectorChipsContainer!.children[idx] ?? null);
          }
        });
      }

      const forcedName = u.forcedTargetId ? (byId.get(u.forcedTargetId)?.displayName ?? u.forcedTargetId) : 'None';
      const currentName = u.targetId ? (byId.get(u.targetId)?.displayName ?? u.targetId) : 'No target';

      const fg = u.actions.foreground;
      let committedDesc = 'None';
      let origMarkDesc = 'None';
      let actionDetailHtml = '<div class="insp-row muted">No active foreground action</div>';
      if (fg) {
        const tl = computeActionTimeline(fg, obs.tick, this.engine.tuning, obs.deliveries);
        const mark = this.originalMarks.get(fg.instanceId);
        if (mark?.targetId) {
          const mn = byId.get(mark.targetId)?.displayName ?? mark.targetId;
          origMarkDesc = mark.targetPos
            ? `${mn} → (${formatMm(mark.targetPos.x)}, ${formatMm(mark.targetPos.z)})`
            : mn;
        }
        if (fg.footprint.kind === 'circle' && fg.footprint.originRadius === 0) {
          committedDesc = `Fixed point (${formatMm(fg.footprint.center.x)}, ${formatMm(fg.footprint.center.z)})`;
        } else if (fg.footprint.kind === 'cone') {
          committedDesc = `Locked cone dir (${fg.footprint.heading.x}, ${fg.footprint.heading.z})`;
        } else if (fg.footprint.kind === 'capsule') {
          committedDesc = `Locked dash (${formatMm(fg.footprint.from.x)}, ${formatMm(fg.footprint.from.z)}) → (${formatMm(fg.footprint.to.x)}, ${formatMm(fg.footprint.to.z)})${fg.dashStopped ? ' [stopped]' : ''}`;
        } else if (fg.lockedHeading !== null) {
          committedDesc = `Locked dir (${fg.lockedHeading.x}, ${fg.lockedHeading.z})`;
        } else if (fg.targetId) {
          committedDesc = `Unit: ${byId.get(fg.targetId)?.displayName ?? fg.targetId}`;
        } else if (fg.targetPos) {
          committedDesc = `Point (${formatMm(fg.targetPos.x)}, ${formatMm(fg.targetPos.z)})`;
        }
        const phRem = tl.phaseRemainingTicks ?? 0;
        const hasActionImpact = tl.nextImpactTick !== null && (tl.remainingImpactCount > 0 || tl.inFlightCount > 0);
        const nextImpactHtml = hasActionImpact && tl.nextImpactTick !== null
          ? (() => {
              const d = Math.max(0, tl.nextImpactTick - obs.tick);
              const list = tl.remainingImpactTicks.map((t) => formatTickBoundary(t)).join(', ');
              const flightTag = tl.inFlightCount > 0 ? `In flight (${tl.inFlightCount}) · ` : '';
              return `<div class="insp-row danger">${flightTag}Next ${tl.isSweep ? 'sweep' : 'impact'}: ${formatTickBoundary(tl.nextImpactTick)} (${formatTickDuration(d)} / ${formatSimSeconds(d)} / ${formatRealSeconds(d, speed)})</div>
                      <div class="insp-row">${tl.isSweep ? 'Checks' : 'Remaining'}: [${list}]</div>`;
            })()
          : `<div class="insp-row muted">No remaining threat</div>`;
        const recHtml =
          tl.recoveryEndTick !== null
            ? `<div class="insp-row muted">Total through recovery: ${formatTickBoundary(tl.recoveryEndTick)} (${formatTickDuration(Math.max(0, tl.recoveryEndTick - obs.tick))} left)</div>`
            : '';
        actionDetailHtml = `
          <div class="insp-row"><b>${escapeHtml(fg.displayName)}</b> · ${fg.phase.toUpperCase()}</div>
          <div class="insp-row">Phase rem: ${formatTickDuration(phRem)} / ${formatSimSeconds(phRem)} / ${formatRealSeconds(phRem, speed)}</div>
          ${nextImpactHtml}
          ${recHtml}
        `;
      }
      const fgActionId = fg?.instanceId ?? null;
      const detachedInspDeliveries = obs.deliveries.filter(
        (d) => d.actorId === u.id && (d.actionId === null || d.actionId !== fgActionId)
      );
      if (detachedInspDeliveries.length > 0) {
        const soonest = Math.min(...detachedInspDeliveries.map((d) => d.impactTick));
        const dTicks = Math.max(0, soonest - obs.tick);
        const ticksStr = detachedInspDeliveries.map((d) => formatTickBoundary(d.impactTick)).join(', ');
        actionDetailHtml += `<div class="insp-row danger">Detached deliveries (${detachedInspDeliveries.length}): next ${formatTickBoundary(soonest)} (${formatTickDuration(dTicks)} / ${formatRealSeconds(dTicks, speed)}) [${ticksStr}]</div>`;
      }

      const auraHtml = u.actions.aura
        ? `<div class="insp-row warn">Aura: 120° Aegis Bulwark (${
            u.actions.aura.totalTicks !== null
              ? formatTickDuration(Math.max(0, u.actions.aura.totalTicks - u.actions.aura.elapsedTicks))
              : '∞'
          } left) · Holding: ${escapeHtml(
            u.actions.aura.footprint.kind === 'aura' && u.actions.aura.footprint.affectedIds.length > 0
              ? u.actions.aura.footprint.affectedIds.map((id) => byId.get(id)?.displayName ?? id).join(', ')
              : 'none in range'
          )}</div>`
        : '';

      const statusHtml =
        u.statuses.length > 0
          ? u.statuses
              .map((s) => {
                const rem = Math.max(0, s.untilTick - obs.tick);
                const lbl = s.id === 'broken' ? 'BRK' : 'VULN';
                return `<div class="insp-row ${s.id === 'broken' ? 'warn' : ''}">${lbl} ${formatTickDuration(rem)} (until ${formatTickBoundary(s.untilTick)})</div>`;
              })
              .join('')
          : '<div class="insp-row muted">No active statuses</div>';

      const uBroken = u.statuses.some((s) => s.id === 'broken');
      const skillsHtml = (['Q', 'E'] as const)
        .map((slot) => {
          const sk = u.skills[slot];
          const readyStr = formatSkillReadiness(sk, uBroken);
          const affordNote = !sk.affordable && readyStr !== 'LOW EN' ? ' · LOW EN' : '';
          return `<div class="insp-row"><b>[${slot}] ${escapeHtml(sk.displayName)}</b><br/>${sk.energyCost} EN · ${readyStr}${affordNote}</div>`;
        })
        .join('');

      const exposedHtml =
        u.team === 'enemy'
          ? (() => {
              const names = obs.units
                .filter((x) => x.alive && x.team === 'ally' && x.threatenedBy.includes(u.id))
                .map((x) => x.displayName);
              return `<div class="insp-row${names.length > 0 ? ' danger' : ' muted'}">Exposed allies: ${escapeHtml(names.length > 0 ? names.join(', ') : 'None')}</div>`;
            })()
          : `<div class="insp-row${u.threatenedBy.length > 0 ? ' danger' : ' muted'}">In danger from: ${escapeHtml(
              u.threatenedBy.length > 0
                ? u.threatenedBy.map((id) => byId.get(id)?.displayName ?? id).join(', ')
                : 'None'
            )}</div>`;

      const queueHtml =
        u.queue.length > 0
          ? u.queue
              .map((qCmd, i) => {
                const raw = qCmd.kind === 'queue' ? qCmd.command : qCmd;
                let desc: string = raw.kind.toUpperCase();
                if (raw.kind === 'move') desc = `MOVE (${formatMm(raw.pos.x)}, ${formatMm(raw.pos.z)})`;
                else if (raw.kind === 'focus' || raw.kind === 'flank' || raw.kind === 'kite') {
                  desc = `${raw.kind.toUpperCase()} ${byId.get(raw.targetId)?.displayName ?? raw.targetId}`;
                } else if (raw.kind === 'cast') {
                  const tDesc =
                    raw.target.kind === 'self'
                      ? 'self'
                      : raw.target.kind === 'point'
                        ? `(${formatMm(raw.target.pos.x)}, ${formatMm(raw.target.pos.z)})`
                        : byId.get(raw.target.id)?.displayName ?? raw.target.id;
                  desc = `CAST ${raw.slot} → ${tDesc}`;
                }
                return `<div class="insp-row">${i + 1}. ${escapeHtml(desc)}</div>`;
              })
              .join('')
          : '<div class="insp-row muted">Queue empty</div>';

      const inbound = obs.targeting.filter((e) => e.toId === u.id);
      const outbound = obs.targeting.filter((e) => e.fromId === u.id);
      const connHtml =
        inbound.length === 0 && outbound.length === 0
          ? '<div class="insp-row muted">No active edges</div>'
          : [
              ...outbound.map(
                (e) =>
                  `<div class="insp-row">OUT ${escapeHtml(e.kind)} → ${escapeHtml(byId.get(e.toId)?.displayName ?? e.toId)}</div>`
              ),
              ...inbound.map(
                (e) =>
                  `<div class="insp-row muted">IN ${escapeHtml(e.kind)} ← ${escapeHtml(byId.get(e.fromId)?.displayName ?? e.fromId)}</div>`
              ),
            ].join('');

      const tacticName =
        u.tacticId !== null ? (this.engine.tuning.tactics[u.tacticId]?.displayName ?? u.tacticId) : 'None';
      const tacticLabel =
        u.team === 'ally'
          ? `<div class="insp-row">Tactic: ${escapeHtml(tacticName)} · Weight ${u.weight}${u.id === 'ally_kurumi' ? ` · Aegis ⚡${u.aegisCharges}/3` : ''}</div>`
          : `<div class="insp-row">Weight ${u.weight}${u.relentlessActive ? ' · RELENTLESS ADVANCE (+35% spd, 50% KB resist)' : ''}</div>`;

      const nextBodyHtml = `
        <div class="insp-block">
          <div class="insp-label">${escapeHtml(u.displayName)} (${escapeHtml(u.team.toUpperCase())})</div>
          <div class="insp-row">HP ${u.resources.hp}/${u.resources.maxHp} · EN ${u.resources.energy}/${u.resources.maxEnergy} · BR ${u.resources.break}/${u.resources.maxBreak}</div>
          ${tacticLabel}
          ${statusHtml}
        </div>
        <div class="insp-block">
          <div class="insp-label">ACTION & TIMELINE</div>
          ${actionDetailHtml}
          ${auraHtml}
        </div>
        <div class="insp-block">
          <div class="insp-label">TARGETING & EXPOSURE</div>
          <div class="insp-row">Forced target: ${escapeHtml(forcedName)}</div>
          <div class="insp-row">Current target: ${escapeHtml(currentName)}</div>
          <div class="insp-row">Committed: ${escapeHtml(committedDesc)}</div>
          <div class="insp-row warn">Original mark: ${escapeHtml(origMarkDesc)}</div>
          ${exposedHtml}
        </div>
        <div class="insp-block">
          <div class="insp-label">SKILLS</div>
          ${skillsHtml}
        </div>
        <div class="insp-block">
          <div class="insp-label">QUEUED COMMANDS (FIFO)</div>
          ${queueHtml}
        </div>
        <div class="insp-block">
          <div class="insp-label">CONNECTIONS</div>
          ${connHtml}
        </div>
      `;
      if (this.inspectorBodyContainer && nextBodyHtml !== this.lastInspectorBodyHtml) {
        this.inspectorBodyContainer.innerHTML = nextBodyHtml;
        this.lastInspectorBodyHtml = nextBodyHtml;
      }
    } else {
      for (const node of this.inspectorChipNodes.values()) node.remove();
      this.inspectorChipNodes.clear();
      const emptyHtml = '<div class="mon-empty">No living unit to inspect</div>';
      if (this.inspectorBodyContainer && this.lastInspectorBodyHtml !== emptyHtml) {
        this.inspectorBodyContainer.innerHTML = emptyHtml;
        this.lastInspectorBodyHtml = emptyHtml;
      }
    }

    const hitsKey = this.recentHits.map((h) => `${h.eventId}:${h.text}`).join('|');
    if (hitsKey !== this.lastRecentHitsKey) {
      this.lastRecentHitsKey = hitsKey;
      this.elRecentHits.innerHTML =
        this.recentHits.length > 0
          ? this.recentHits
              .slice()
              .reverse()
              .map((h) => `<div class="recent-hit-row ${h.kind}">${escapeHtml(h.text)}</div>`)
              .join('')
          : '<div class="mon-empty">No hits recorded yet</div>';
    }

    this.elMonitorSecondary.scrollTop = this.monitorTabScroll[this.monitorTab];

    // Dynamically size non-scrolling outer monitor strictly between top & bottom chrome!
    const topRect = document.getElementById('hud-top')?.getBoundingClientRect();
    const bottomRect = document.getElementById('hud-bottom')?.getBoundingClientRect();
    if (topRect && bottomRect) {
      const topPx = Math.ceil(topRect.bottom + 4);
      const maxH = Math.max(160, Math.floor(bottomRect.top - topPx - 4));
      this.elActionMonitorAside.style.top = `${topPx}px`;
      this.elActionMonitorAside.style.height = `${maxH}px`;
      this.elActionMonitorAside.style.maxHeight = `${maxH}px`;
      const popoverBottomPx = Math.ceil(window.innerHeight - bottomRect.top + 38);
      this.elAutopauseBanner.style.top = `${topPx}px`;
      this.elAutopausePopover.style.top = 'auto';
      this.elAutopausePopover.style.bottom = `${popoverBottomPx}px`;
      this.elControlsPopover.style.top = 'auto';
      this.elControlsPopover.style.bottom = `${popoverBottomPx}px`;
      this.elContextHint.style.bottom = `${Math.ceil(window.innerHeight - bottomRect.top + 6)}px`;
      this.elToast.style.bottom = `${Math.ceil(window.innerHeight - bottomRect.top + 34)}px`;
      if (this.elOverflowFallback) {
        const safeTop = Math.max(8, Math.min(topPx, Math.max(8, window.innerHeight - 120)));
        this.elOverflowFallback.style.top = `${safeTop}px`;
        this.elOverflowFallback.style.maxHeight = `${Math.max(80, window.innerHeight - safeTop - 12)}px`;
      }
    }

    // Outcome modal
    if (obs.result !== 'running') {
      this.elOutcomeModal.classList.remove('hidden');
      this.elOutcomeTitle.textContent =
        obs.result === 'victory'
          ? 'VICTORY — FIRST BREACH CLEARED'
          : obs.result === 'timeout'
            ? 'DEFEAT — TIME EXPIRED'
            : 'DEFEAT — SQUAD OVERWHELMED';
      const surviving = allies.filter((a) => a.alive).length;
      const totAuto = allies.reduce((s, a) => s + obs.metrics.units[a.id].autoDamage, 0);
      const totSkill = allies.reduce((s, a) => s + obs.metrics.units[a.id].skillDamage, 0);
      const totHeal = allies.reduce((s, a) => s + obs.metrics.units[a.id].healingDone, 0);
      this.elOutcomeSummary.textContent = `Ended at ${formatTickBoundary(obs.tick)} (${formatSimSeconds(obs.tick)}) · ${surviving}/4 pilots standing · ${obs.metrics.acceptedCommands} manual commands`;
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
