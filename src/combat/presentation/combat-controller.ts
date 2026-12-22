import defaultScenarioJson from '../../../content/combat/scenario.json';
import defaultTuningJson from '../../../content/combat/tuning.json';
import {
  AdvanceResult,
  CombatCommand,
  CombatEngine,
  CombatReplay,
  createCombat,
  DslExecutionResult,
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
import { formatMm, formatTicksSec } from '../core/math';
import { DslController, formatCompact, formatFull } from '../dsl';
import { TargetingModeUI, TopDownCombatView } from './combat-view';

export interface RobotRpgApi {
  readonly version: '3.0.0';
  readonly ruleset: 'tactical-v3';

  observe(): Observation;
  observeText(mode?: 'compact' | 'full'): string;

  exec(source: string): DslExecutionResult;
  advance(ticks: number): AdvanceResult;
  preview(source: string): PreviewResult;

  pause(): void;
  resume(): void;
  isPaused(): boolean;

  reset(): Observation;
  exportReplay(): CombatReplay;

  verifyReplay(replay: CombatReplay): VerificationResult;
  loadReplay(replay: CombatReplay): Observation;

  getContent(): {
    tuning: TuningConfig;
    scenario: ScenarioConfig;
  };
}

declare global {
  interface Window {
    __ROBOT_RPG__: RobotRpgApi;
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

export class CombatBrowserController {
  private engine: CombatEngine;
  private dsl: DslController;
  private view: TopDownCombatView;

  private paused = true;
  private accumulatorMs = 0;
  private lastFrameMs = 0;
  private rafId = 0;

  private selectedActorId = 'ally_ren';
  private inspectedUnitId: string | null = null;
  private hoverUnitId: string | null = null;
  private hoverWorld: Vec2 | null = null;
  private targetingMode: TargetingModeUI | null = null;
  private lastClickScreen: { x: number; y: number } | null = null;
  private clickCycleIndex = 0;

  private keysHeld = new Set<string>();
  private toastTimeout: number | null = null;

  // DOM refs
  private elScenarioName = document.getElementById('scenario-name')!;
  private elTickClock = document.getElementById('tick-clock')!;
  private elPhaseBtn = document.getElementById('btn-pause-toggle')!;
  private elPhaseLabel = document.getElementById('phase-label')!;
  private elRemainingTime = document.getElementById('remaining-time')!;
  private elObjective = document.getElementById('objective-text')!;
  private elContextHint = document.getElementById('context-hint')!;
  private elSquadDeck = document.getElementById('squad-deck')!;
  private elActionMonitor = document.getElementById('action-monitor-body')!;
  private elOutcomeModal = document.getElementById('outcome-modal')!;
  private elOutcomeTitle = document.getElementById('outcome-title')!;
  private elOutcomeSummary = document.getElementById('outcome-summary')!;
  private elOutcomeStats = document.getElementById('outcome-stats')!;
  private elToast = document.getElementById('error-toast')!;

  private constructor(tuning: TuningConfig, scenario: ScenarioConfig) {
    this.engine = createCombat(tuning, scenario);
    this.dsl = new DslController(this.engine);
    const host = document.getElementById('canvas-host')!;
    this.view = new TopDownCombatView(host);
    this.view.fitArena(scenario.arena.width, scenario.arena.depth);

    this.bindDomControls();
    this.bindInputEvents();
    this.exposeWindowApi();
    this.syncUi();
    this.renderFrame();

    this.lastFrameMs = performance.now();
    this.rafId = requestAnimationFrame(this.loop);
  }

  static async boot(): Promise<CombatBrowserController> {
    const { tuning, scenario } = await fetchContentWithFallback();
    return new CombatBrowserController(tuning, scenario);
  }

  private exposeWindowApi(): void {
    const self = this;
    window.__ROBOT_RPG__ = {
      version: '3.0.0',
      ruleset: 'tactical-v3',

      observe(): Observation {
        return self.engine.observe();
      },
      observeText(mode: 'compact' | 'full' = 'compact'): string {
        const obs = self.engine.observe();
        return mode === 'full' ? formatFull(obs) : formatCompact(obs);
      },
      exec(source: string): DslExecutionResult {
        const res = self.dsl.exec(source);
        self.selectedActorId = self.dsl.selectedActorId;
        self.syncUi();
        self.renderFrame();
        return res;
      },
      advance(ticks: number): AdvanceResult {
        self.pause();
        const res = self.dsl.advanceWithAutopause(ticks, null);
        self.syncUi();
        self.renderFrame();
        return res;
      },
      preview(source: string): PreviewResult {
        return self.dsl.previewSource(source);
      },
      pause(): void {
        self.pause();
      },
      resume(): void {
        self.resume();
      },
      isPaused(): boolean {
        return self.paused;
      },
      reset(): Observation {
        self.resetEncounter();
        return self.engine.observe();
      },
      exportReplay(): CombatReplay {
        return self.engine.exportReplay();
      },
      verifyReplay(replay: CombatReplay): VerificationResult {
        // Leaves live engine unchanged (§25)
        return verifyReplay(replay);
      },
      loadReplay(replay: CombatReplay): Observation {
        const playback = runAndVerifyReplay(replay);
        if (!playback.verification.ok || !playback.engine) {
          throw new Error(`Replay verification failed at ${playback.verification.mismatchPath ?? ''}`);
        }
        self.engine = playback.engine;
        self.dsl = new DslController(playback.engine);
        self.pause();
        self.targetingMode = null;
        self.syncUi();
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

  private pause(): void {
    this.paused = true;
    this.accumulatorMs = 0;
    this.syncUi();
  }

  private resume(): void {
    if (this.engine.getState().result !== 'running') return;
    this.paused = false;
    this.accumulatorMs = 0;
    this.syncUi();
  }

  private togglePause(): void {
    if (this.paused) this.resume();
    else this.pause();
  }

  private resetEncounter(): void {
    this.dsl.reset();
    this.selectedActorId = 'ally_ren';
    this.inspectedUnitId = null;
    this.targetingMode = null;
    this.pause();
    this.view.fitArena(this.engine.scenario.arena.width, this.engine.scenario.arena.depth);
    this.syncUi();
    this.renderFrame();
  }

  private showToast(message: string, isError = true): void {
    this.elToast.textContent = message;
    this.elToast.classList.remove('hidden', 'ok', 'err');
    this.elToast.classList.add(isError ? 'err' : 'ok');
    if (this.toastTimeout !== null) window.clearTimeout(this.toastTimeout);
    this.toastTimeout = window.setTimeout(() => {
      this.elToast.classList.add('hidden');
    }, 2400);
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
    this.syncUi();
    this.renderFrame();
    return true;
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

    // Self skills activate immediately on pressing binding (§28)
    if (sCfg.target === 'self') {
      this.targetingMode = null;
      this.issuePlayerCommand(
        { kind: 'cast', actorId, slot, target: { kind: 'self' } },
        shiftQueue
      );
      return;
    }

    // Unit/point targeted skills enter targeting mode (never auto-confirm!)
    this.targetingMode = {
      actorId,
      slot,
      skillId,
      displayName: sCfg.displayName,
      targetMode: sCfg.target,
      range: sCfg.kind === 'dash' ? (sCfg.maxDisplacement ?? sCfg.range) : sCfg.range,
      hoverWorld: this.hoverWorld,
      hoverUnitId: this.hoverUnitId,
      preview: null,
    };
    this.updateTargetingPreview();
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
        return;
      }
      tm.preview = this.engine.preview({
        kind: 'cast',
        actorId: tm.actorId,
        slot: tm.slot,
        target: { kind: 'point', pos: tm.hoverWorld },
      });
    } else if (tm.targetMode === 'enemy' || tm.targetMode === 'ally') {
      if (!tm.hoverUnitId) {
        tm.preview = null;
        return;
      }
      tm.preview = this.engine.preview({
        kind: 'cast',
        actorId: tm.actorId,
        slot: tm.slot,
        target: { kind: 'unit', id: tm.hoverUnitId },
      });
    }
  }

  private hitTestUnits(screenX: number, screenY: number): UnitObservation[] {
    const obs = this.engine.observe();
    const hits: Array<{ u: UnitObservation; distPx: number; idx: number }> = [];
    obs.units.forEach((u, idx) => {
      if (!u.alive) return;
      const sp = this.view.worldToScreen(u.body.x, u.body.z);
      const rPx = Math.max(14, u.body.radius * this.view.camera.pxPerMm + 4);
      const d = Math.hypot(screenX - sp.x, screenY - sp.y);
      if (d <= rPx) {
        hits.push({ u, distPx: d, idx });
      }
    });
    // Sort by nearest center, then canonical order (§28.1)
    hits.sort((a, b) => (a.distPx !== b.distPx ? a.distPx - b.distPx : a.idx - b.idx));
    return hits.map((h) => h.u);
  }

  private bindDomControls(): void {
    this.elPhaseBtn.addEventListener('click', () => this.togglePause());
    document.getElementById('btn-restart')?.addEventListener('click', () => this.resetEncounter());
    document.getElementById('btn-refit')?.addEventListener('click', () => {
      this.view.fitArena(this.engine.scenario.arena.width, this.engine.scenario.arena.depth);
      this.renderFrame();
    });
    document.getElementById('btn-play-again')?.addEventListener('click', () => this.resetEncounter());
  }

  private bindInputEvents(): void {
    const canvas = this.view.getCanvas();

    window.addEventListener('resize', () => {
      this.view.resize();
      this.renderFrame();
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden && !this.paused) {
        this.pause();
      }
    });

    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    canvas.addEventListener('mousemove', (e) => {
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      this.hoverWorld = this.view.screenToWorld(sx, sy);
      const hits = this.hitTestUnits(sx, sy);
      this.hoverUnitId = hits.length > 0 ? hits[0].id : null;
      if (this.targetingMode) {
        this.updateTargetingPreview();
      }
      this.renderFrame();
    });

    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      this.view.zoomAtScreenPoint(sx, sy, factor);
      this.renderFrame();
    }, { passive: false });

    canvas.addEventListener('mousedown', (e) => {
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const world = this.view.screenToWorld(sx, sy);
      const hits = this.hitTestUnits(sx, sy);

      // Right-click
      if (e.button === 2) {
        e.preventDefault();
        if (this.targetingMode) {
          this.targetingMode = null;
          this.syncUi();
          this.renderFrame();
          return;
        }
        const clickedEnemy = hits.find((u) => u.team === 'enemy');
        if (clickedEnemy) {
          this.issuePlayerCommand(
            { kind: 'focus', actorId: this.selectedActorId, targetId: clickedEnemy.id },
            e.shiftKey
          );
        } else {
          this.issuePlayerCommand(
            { kind: 'move', actorId: this.selectedActorId, pos: world },
            e.shiftKey
          );
        }
        return;
      }

      // Left-click
      if (e.button === 0) {
        if (this.targetingMode) {
          const tm = this.targetingMode;
          if (tm.targetMode === 'point') {
            const ok = this.issuePlayerCommand(
              { kind: 'cast', actorId: tm.actorId, slot: tm.slot, target: { kind: 'point', pos: world } },
              e.shiftKey
            );
            if (ok) this.targetingMode = null;
          } else {
            const wantTeam = tm.targetMode === 'ally' ? 'ally' : 'enemy';
            const picked = hits.find((u) => u.team === wantTeam) ?? hits[0];
            if (!picked) {
              this.showToast('INVALID_TARGET: Click a valid unit target', true);
              return;
            }
            const ok = this.issuePlayerCommand(
              { kind: 'cast', actorId: tm.actorId, slot: tm.slot, target: { kind: 'unit', id: picked.id } },
              e.shiftKey
            );
            if (ok) this.targetingMode = null;
          }
          this.syncUi();
          this.renderFrame();
          return;
        }

        // Overlapping unit selection cycling (§28.1)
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
            this.inspectedUnitId = chosen.id;
          }
          this.syncUi();
          this.renderFrame();
        }
      }
    });

    window.addEventListener('keydown', (e) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      const key = e.key;
      const lower = key.toLowerCase();

      if (key === 'Tab') {
        e.preventDefault();
        this.togglePause();
        return;
      }
      if (key === ' ') {
        e.preventDefault();
        this.togglePause();
        return;
      }
      if (key === 'Escape') {
        if (this.targetingMode) {
          this.targetingMode = null;
          this.syncUi();
          this.renderFrame();
        }
        return;
      }
      if (key === 'Home') {
        e.preventDefault();
        this.view.fitArena(this.engine.scenario.arena.width, this.engine.scenario.arena.depth);
        this.renderFrame();
        return;
      }
      if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(lower)) {
        this.keysHeld.add(lower);
        return;
      }

      if (key === '1') {
        this.selectedActorId = 'ally_ren';
        this.dsl.selectedActorId = 'ally_ren';
        this.targetingMode = null;
        this.syncUi();
        this.renderFrame();
        return;
      }
      if (key === '2') {
        this.selectedActorId = 'ally_kurumi';
        this.dsl.selectedActorId = 'ally_kurumi';
        this.targetingMode = null;
        this.syncUi();
        this.renderFrame();
        return;
      }
      if (key === '3') {
        this.selectedActorId = 'ally_manami';
        this.dsl.selectedActorId = 'ally_manami';
        this.targetingMode = null;
        this.syncUi();
        this.renderFrame();
        return;
      }
      if (key === '4') {
        this.selectedActorId = 'ally_simone';
        this.dsl.selectedActorId = 'ally_simone';
        this.targetingMode = null;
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
        this.issuePlayerCommand({ kind: 'stop', actorId: this.selectedActorId }, false);
        return;
      }
      if (lower === 'h') {
        this.targetingMode = null;
        this.issuePlayerCommand({ kind: 'hold', actorId: this.selectedActorId }, e.shiftKey);
        return;
      }
      if (lower === 'c') {
        const res = this.engine.issue({ kind: 'cancel', actorId: this.selectedActorId, lane: 'aura' });
        if (!res.ok) this.showToast(`${res.code}: ${res.message}`, true);
        this.syncUi();
        this.renderFrame();
        return;
      }
      if (lower === 'f') {
        const obs = this.engine.observe();
        const targetId =
          this.inspectedUnitId ??
          obs.units.find((u) => u.team === 'enemy' && u.alive)?.id ??
          null;
        if (!targetId) {
          this.showToast('INVALID_TARGET: No living enemy to flank', true);
          return;
        }
        this.issuePlayerCommand({ kind: 'flank', actorId: this.selectedActorId, targetId }, e.shiftKey);
        return;
      }
      if (lower === 'r') {
        this.resetEncounter();
        return;
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keysHeld.delete(e.key.toLowerCase());
    });
  }

  private loop = (nowMs: number): void => {
    const dtMs = Math.min(250, Math.max(0, nowMs - this.lastFrameMs));
    this.lastFrameMs = nowMs;

    // Camera pan via WASD / Arrows (works while paused per §27.1)
    let panX = 0;
    let panY = 0;
    const panSpeed = 480 * (dtMs / 1000);
    if (this.keysHeld.has('a') || this.keysHeld.has('arrowleft')) panX -= panSpeed;
    if (this.keysHeld.has('d') || this.keysHeld.has('arrowright')) panX += panSpeed;
    if (this.keysHeld.has('w') || this.keysHeld.has('arrowup')) panY -= panSpeed;
    if (this.keysHeld.has('s') || this.keysHeld.has('arrowdown')) panY += panSpeed;
    if (panX !== 0 || panY !== 0) {
      this.view.panByPixels(panX, panY);
    }

    // Fixed 100ms step accumulator, max 5 steps/frame (§28.2)
    let stepped = false;
    if (!this.paused && !document.hidden && this.engine.getState().result === 'running') {
      this.accumulatorMs += dtMs;
      let steps = 0;
      while (this.accumulatorMs >= 100 && steps < 5) {
        this.accumulatorMs -= 100;
        this.dsl.advanceWithAutopause(1, null);
        steps++;
        stepped = true;
        if (this.engine.getState().result !== 'running') {
          this.paused = true;
          this.accumulatorMs = 0;
          break;
        }
      }
    }

    if (stepped) {
      if (this.targetingMode) this.updateTargetingPreview();
      this.syncUi();
    }
    if (stepped || panX !== 0 || panY !== 0) {
      this.renderFrame();
    }

    this.rafId = requestAnimationFrame(this.loop);
  };

  private renderFrame(): void {
    this.view.render({
      obs: this.engine.observe(),
      selectedActorId: this.selectedActorId,
      inspectedUnitId: this.inspectedUnitId,
      hoverUnitId: this.hoverUnitId,
      hoverWorld: this.hoverWorld,
      targetingMode: this.targetingMode,
      paused: this.paused,
    });
  }

  private syncUi(): void {
    const obs = this.engine.observe();
    const byId = new Map<string, UnitObservation>();
    for (const u of obs.units) byId.set(u.id, u);

    this.elScenarioName.textContent = obs.scenarioName.toUpperCase();
    this.elTickClock.textContent = `T=${obs.tick} (${formatTicksSec(obs.tick)})`;
    this.elRemainingTime.textContent = `${formatTicksSec(obs.remainingTicks)} LEFT`;

    const aliveEnemies = obs.units.filter((u) => u.team === 'enemy' && u.alive).length;
    this.elObjective.textContent = `Eliminate all enemies · ${aliveEnemies} remaining`;

    this.elPhaseBtn.classList.toggle('paused', this.paused);
    this.elPhaseBtn.classList.toggle('live', !this.paused);
    this.elPhaseLabel.textContent =
      obs.result !== 'running'
        ? obs.result.toUpperCase()
        : this.paused
          ? 'PAUSED'
          : 'LIVE 10Hz';

    if (this.targetingMode) {
      this.elContextHint.textContent = `TARGETING [${this.targetingMode.slot}] ${this.targetingMode.displayName} — Left-click target · Right-click/ESC cancel`;
      this.elContextHint.classList.remove('hidden');
    } else {
      this.elContextHint.classList.add('hidden');
    }

    // Bottom 4-pilot squad cards (§27.9)
    const allies = obs.units.filter((u) => u.team === 'ally');
    this.elSquadDeck.innerHTML = allies
      .map((u, idx) => {
        const isSel = u.id === this.selectedActorId;
        const hpPct = Math.round((u.resources.hp / u.resources.maxHp) * 100);
        const enPct = Math.round((u.resources.energy / u.resources.maxEnergy) * 100);
        const brPct = Math.round((u.resources.break / u.resources.maxBreak) * 100);
        const tgtName = u.targetId ? byId.get(u.targetId)?.displayName ?? u.targetId : '-';
        const isBroken = u.statuses.some((s) => s.id === 'broken');
        const isThreatened = u.threatenedBy.length > 0;

        const actionBanner = u.actions.foreground
          ? `<div class="card-action ${u.actions.foreground.phase}">${u.actions.foreground.displayName} · ${u.actions.foreground.phase.toUpperCase()} ${u.actions.foreground.remainingTicks !== null ? formatTicksSec(u.actions.foreground.remainingTicks) : '∞'}</div>`
          : u.actions.aura
            ? `<div class="card-action aura">AoE Taunt Channel ∞ (${u.actions.aura.footprint.kind === 'aura' ? u.actions.aura.footprint.affectedIds.length : 0} held)</div>`
            : `<div class="card-action idle">${u.movement.kind.toUpperCase()}${u.queue.length > 0 ? ` · +${u.queue.length} queued` : ''}</div>`;

        const renderSkillBtn = (slot: Slot) => {
          const sk = u.skills[slot];
          const isTargeting =
            this.targetingMode?.actorId === u.id && this.targetingMode?.slot === slot;
          const status = sk.active
            ? 'ACTIVE'
            : sk.cooldownRemainingTicks > 0
              ? formatTicksSec(sk.cooldownRemainingTicks)
              : `${sk.energyCost} EN`;
          const disabledClass = !sk.ready && !sk.active ? 'disabled' : '';
          return `<button type="button" class="skill-btn ${sk.active ? 'active' : ''} ${isTargeting ? 'targeting' : ''} ${disabledClass}" data-actor="${u.id}" data-slot="${slot}" data-testid="skill-${u.id}-${slot}">
            <span class="skill-key">${slot}</span>
            <span class="skill-name">${sk.displayName}</span>
            <span class="skill-meta">${status}</span>
          </button>`;
        };

        return `<div class="pilot-card ${isSel ? 'selected' : ''} ${!u.alive ? 'dead' : ''} ${isThreatened ? 'threatened' : ''}" data-actor-card="${u.id}" data-testid="pilot-card-${u.id}">
          <div class="pilot-header">
            <span class="pilot-num">${idx + 1}</span>
            <span class="pilot-name">${u.displayName.toUpperCase()}</span>
            <span class="pilot-frame">${u.frame}</span>
            <span class="pilot-target">${u.alive ? `→ ${tgtName}` : 'DOWN'}</span>
          </div>
          <div class="pilot-bars">
            <div class="bar-row"><span class="bar-lbl">HP</span><div class="bar-track"><div class="bar-fill hp" style="width:${hpPct}%"></div></div><span class="bar-val">${u.resources.hp}/${u.resources.maxHp}</span></div>
            <div class="bar-row"><span class="bar-lbl">EN</span><div class="bar-track"><div class="bar-fill en" style="width:${enPct}%"></div></div><span class="bar-val">${u.resources.energy}</span></div>
            <div class="bar-row"><span class="bar-lbl">BR</span><div class="bar-track"><div class="bar-fill ${isBroken ? 'broken' : 'br'}" style="width:${brPct}%"></div></div><span class="bar-val">${u.resources.break}/${u.resources.maxBreak}</span></div>
          </div>
          ${actionBanner}
          <div class="pilot-skills">
            ${renderSkillBtn('Q')}
            ${renderSkillBtn('E')}
          </div>
        </div>`;
      })
      .join('');

    // Wire card & skill button click handlers
    this.elSquadDeck.querySelectorAll<HTMLElement>('[data-actor-card]').forEach((card) => {
      card.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('button[data-slot]')) return;
        const id = card.getAttribute('data-actor-card');
        if (id) {
          this.selectedActorId = id;
          this.dsl.selectedActorId = id;
          this.targetingMode = null;
          this.syncUi();
          this.renderFrame();
        }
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

    // Right-side ENEMY ACTIONS & ALLY ACTIONS monitor (§27.9)
    const enemyRows: string[] = [];
    for (const e of obs.units.filter((u) => u.team === 'enemy' && u.alive)) {
      const tgtId = e.forcedTargetId ?? e.targetId;
      const tgtName = tgtId ? byId.get(tgtId)?.displayName ?? tgtId : '-';
      const tauntBadge = e.forcedTargetId ? '<span class="mon-badge taunt">TAUNTED</span>' : '';
      const brokenBadge = e.statuses.some((s) => s.id === 'broken') ? '<span class="mon-badge broken">BROKEN</span>' : '';
      const vulnBadge = e.statuses.some((s) => s.id === 'vulnerable') ? '<span class="mon-badge vuln">+50% DMG</span>' : '';

      let actionHtml = `<div class="mon-sub">Target: ${tgtName} · HP ${e.resources.hp}/${e.resources.maxHp} · BR ${e.resources.break}/${e.resources.maxBreak}</div>`;
      if (e.actions.foreground) {
        const fg = e.actions.foreground;
        const pct = fg.totalTicks ? Math.round((fg.elapsedTicks / fg.totalTicks) * 100) : 100;
        const rem = fg.remainingTicks !== null ? formatTicksSec(fg.remainingTicks) : '∞';
        const loc =
          fg.footprint.kind === 'circle' && fg.footprint.originRadius === 0
            ? `Ground (${formatMm(fg.footprint.center.x)}, ${formatMm(fg.footprint.center.z)})`
            : fg.targetId
              ? byId.get(fg.targetId)?.displayName ?? fg.targetId
              : 'Area';
        actionHtml += `<div class="mon-skill ${fg.phase === 'recover' ? 'recover' : 'danger'}">
          <div class="mon-skill-top"><span>${fg.displayName}</span><span>${fg.phase.toUpperCase()} ${rem}</span></div>
          <div class="mon-bar"><div class="mon-bar-fill" style="width:${pct}%"></div></div>
          <div class="mon-loc">→ ${loc}</div>
        </div>`;
      }
      enemyRows.push(`<div class="mon-item enemy"><div class="mon-head"><b>${e.displayName}</b> ${tauntBadge}${brokenBadge}${vulnBadge}</div>${actionHtml}</div>`);
    }

    const allyRows: string[] = [];
    for (const a of allies.filter((u) => u.alive)) {
      if (a.actions.aura) {
        const aff =
          a.actions.aura.footprint.kind === 'aura' && a.actions.aura.footprint.affectedIds.length > 0
            ? a.actions.aura.footprint.affectedIds.map((id) => byId.get(id)?.displayName ?? id).join(', ')
            : 'none in range';
        allyRows.push(`<div class="mon-item ally"><div class="mon-head"><b>${a.displayName}</b> <span class="mon-badge taunt">CHANNEL ∞</span></div><div class="mon-sub">AoE Taunt Channel · Holding: ${aff}</div></div>`);
      }
      if (a.actions.foreground) {
        const fg = a.actions.foreground;
        const pct = fg.totalTicks ? Math.round((fg.elapsedTicks / fg.totalTicks) * 100) : 100;
        const rem = fg.remainingTicks !== null ? formatTicksSec(fg.remainingTicks) : '∞';
        const loc =
          fg.footprint.kind === 'circle'
            ? `Ground (${formatMm(fg.footprint.center.x)}, ${formatMm(fg.footprint.center.z)})`
            : fg.targetId
              ? byId.get(fg.targetId)?.displayName ?? fg.targetId
              : 'Area';
        allyRows.push(`<div class="mon-item ally"><div class="mon-head"><b>${a.displayName}</b> → ${loc}</div><div class="mon-skill ally-sk"><div class="mon-skill-top"><span>${fg.displayName}</span><span>${fg.phase.toUpperCase()} ${rem}</span></div><div class="mon-bar"><div class="mon-bar-fill ally" style="width:${pct}%"></div></div></div></div>`);
      }
    }

    this.elActionMonitor.innerHTML = `
      <div class="mon-section-title">ENEMY ACTIONS</div>
      ${enemyRows.join('') || '<div class="mon-empty">All hostiles eliminated</div>'}
      <div class="mon-section-title">ALLY ACTIONS</div>
      ${allyRows.join('') || '<div class="mon-empty">Auto-engaging (no active skills)</div>'}
    `;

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
      this.elOutcomeSummary.textContent = `Ended at tick ${obs.tick} (${formatTicksSec(obs.tick)}) · ${surviving}/4 pilots standing · ${obs.metrics.acceptedCommands} manual commands`;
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
  }
}
