import * as THREE from 'three';
import { TacticalAudio } from './audio';
import { ARENA_HALF_D, ARENA_HALF_W } from './levelData';
import { UnitVisual, buildUnitVisual } from './mechBuilder';
import {
  BattlefieldScene,
  TacticalPathVisual,
  animateTacticalPath,
  buildBattlefield,
  buildOrUpdateTacticalPath,
} from './sceneBuilder';
import { TacticalSim } from './tacticalSim';
import { loadGameTextures } from './textures';
import { RadioMessage, SimSnapshot, UnitState, Vec2 } from './types';

interface FxBurst {
  mesh: THREE.Mesh;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  maxAge: number;
  startScale: number;
}

interface GlobalTestApi {
  getSnapshot: () => SimSnapshot;
  deploy: () => void;
  pause: () => void;
  resume: () => void;
  selectUnit: (id: string) => void;
  orderMove: (id: string, x: number, z: number) => void;
  orderFocus: (id: string, enemyId: string) => void;
  triggerOverdrive: (id: string) => boolean;
  screenPosForWorld: (x: number, y: number, z: number) => { x: number; y: number };
}

declare global {
  interface Window {
    __ROBOT_RPG__?: GlobalTestApi;
  }
}

export class GameController {
  private container: HTMLElement;
  private overlayEl: HTMLElement;
  private squadDeckEl: HTMLElement;
  private pauseFrameEl: HTMLElement;
  private phasePillEl: HTMLButtonElement;
  private phaseLabelEl: HTMLElement;
  private phaseSubEl: HTMLElement;
  private hostilesCountEl: HTMLElement;
  private radioBoxEl: HTMLElement;
  private radioPortraitEl: HTMLImageElement;
  private radioNameEl: HTMLElement;
  private radioCallsignEl: HTMLElement;
  private radioTextEl: HTMLElement;
  private briefingModalEl: HTMLElement;
  private outcomeModalEl: HTMLElement;
  private outcomeEyebrowEl: HTMLElement;
  private outcomeTitleEl: HTMLElement;
  private outcomeSummaryEl: HTMLElement;
  private outcomeStatsEl: HTMLElement;
  private audioBtnEl: HTMLButtonElement;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private battlefield: BattlefieldScene;
  private textures = loadGameTextures();
  private audio = new TacticalAudio();
  private sim: TacticalSim;

  private unitVisuals = new Map<string, UnitVisual>();
  private orderPaths = new Map<string, TacticalPathVisual>();
  private previewPath: TacticalPathVisual | undefined;
  private focusLines = new Map<string, THREE.Line>();
  private telegraphLines = new Map<string, THREE.Line>();
  private repairBeamLine: THREE.Line;
  private projectileMeshes = new Map<string, THREE.Mesh>();
  private rangeRing: THREE.Mesh;
  private fxBursts: FxBurst[] = [];

  private unitTagEls = new Map<string, HTMLElement>();
  private popupEls = new Map<string, HTMLElement>();
  private cardEls = new Map<string, HTMLElement>();

  // Camera state
  private camFocus = new THREE.Vector3(0, 0, 1.8);
  private camTargetFocus = new THREE.Vector3(0, 0, 1.8);
  private camZoom = 23.5;
  private camTargetZoom = 23.5;
  private camPitch = 0.56;
  private camDist = 0.94;
  private camLookY = 1.35;
  private camLookZ = -3.4;
  private camShake = 0;

  // Input state
  private keys = new Set<string>();
  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2();
  private isDraggingOrder = false;
  private dragUnitId: string | null = null;
  private dragStartScreen = { x: 0, y: 0 };
  private isPanningCamera = false;
  private panLastScreen = { x: 0, y: 0 };
  private hoverCoverSpotId: string | null = null;

  private radioTimer = 0;
  private lastTime = performance.now();
  private rafId = 0;
  private uiThrottle = 0;

  constructor() {
    this.container = document.getElementById('canvas-host')!;
    this.overlayEl = document.getElementById('world-overlay')!;
    this.squadDeckEl = document.getElementById('squad-deck')!;
    this.pauseFrameEl = document.getElementById('pause-frame')!;
    this.phasePillEl = document.getElementById('btn-pause-toggle') as HTMLButtonElement;
    this.phaseLabelEl = document.getElementById('phase-label')!;
    this.phaseSubEl = document.getElementById('phase-sub')!;
    this.hostilesCountEl = document.getElementById('hostiles-count')!;
    this.radioBoxEl = document.getElementById('radio-box')!;
    this.radioPortraitEl = document.getElementById('radio-portrait') as HTMLImageElement;
    this.radioNameEl = document.getElementById('radio-name')!;
    this.radioCallsignEl = document.getElementById('radio-callsign')!;
    this.radioTextEl = document.getElementById('radio-text')!;
    this.briefingModalEl = document.getElementById('briefing-modal')!;
    this.outcomeModalEl = document.getElementById('outcome-modal')!;
    this.outcomeEyebrowEl = document.getElementById('outcome-eyebrow')!;
    this.outcomeTitleEl = document.getElementById('outcome-title')!;
    this.outcomeSummaryEl = document.getElementById('outcome-summary')!;
    this.outcomeStatsEl = document.getElementById('outcome-stats')!;
    this.audioBtnEl = document.getElementById('btn-audio') as HTMLButtonElement;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.BasicShadowMap; // Crisp retro shadows!
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.5, 220);

    this.sim = new TacticalSim({
      onShot: (kind, x, y, z, color) => {
        this.audio.playShot(kind);
        this.spawnBurst(x, y, z, color, 4, 0.22);
      },
      onExplosion: (x, y, z, color, big) => {
        if (big) {
          this.audio.playExplosion();
          this.camShake = Math.min(0.65, this.camShake + 0.32);
        }
        this.spawnBurst(x, y, z, color, big ? 12 : 5, big ? 0.52 : 0.25);
      },
      onFlankCrit: (x, y, z) => {
        this.audio.playFlankCrit();
        this.camShake = Math.min(0.55, this.camShake + 0.2);
        this.spawnBurst(x, y, z, 0xffd24c, 10, 0.42);
      },
      onShieldDeflect: (x, y, z) => {
        this.audio.playShieldDeflect();
        this.spawnBurst(x, y, z, 0xff47a8, 6, 0.26);
      },
      onRadio: (msg) => this.showRadio(msg),
      onOverdrive: (unit) => {
        this.audio.playOverdrive();
        this.camShake = Math.min(0.6, this.camShake + 0.25);
        this.spawnBurst(unit.x, 1.5, unit.z, 0x4fe6ff, 14, 0.55);
      },
      onOutcome: (phase) => this.showOutcomeModal(phase),
    });

    this.battlefield = buildBattlefield(this.scene, this.textures, this.sim.coverSpots);

    // Selected unit weapon range ring (shown in Tactical Pause!)
    const rrGeo = new THREE.RingGeometry(0.96, 1.0, 48);
    rrGeo.rotateX(-Math.PI / 2);
    this.rangeRing = new THREE.Mesh(
      rrGeo,
      new THREE.MeshBasicMaterial({
        color: 0x4fe6ff,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.26,
      })
    );
    this.rangeRing.position.y = 0.06;
    this.rangeRing.visible = false;
    this.scene.add(this.rangeRing);

    // Mika cyan nanite repair tether beam
    const repairGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(),
      new THREE.Vector3(),
    ]);
    this.repairBeamLine = new THREE.Line(
      repairGeo,
      new THREE.LineBasicMaterial({ color: 0x44f2a8, transparent: true, opacity: 0.9 })
    );
    this.repairBeamLine.visible = false;
    this.scene.add(this.repairBeamLine);

    this.rebuildUnitVisuals();
    this.buildSquadDeck();
    this.bindEvents();
    this.exposeTestApi();
    this.syncPhaseUI();

    this.lastTime = performance.now();
    this.loop();
  }

  private rebuildUnitVisuals(): void {
    // Clean old visuals
    for (const vis of this.unitVisuals.values()) {
      this.scene.remove(vis.root);
    }
    this.unitVisuals.clear();
    for (const path of this.orderPaths.values()) {
      this.scene.remove(path.group);
    }
    this.orderPaths.clear();
    for (const line of this.focusLines.values()) {
      this.scene.remove(line);
    }
    this.focusLines.clear();
    for (const line of this.telegraphLines.values()) {
      this.scene.remove(line);
    }
    this.telegraphLines.clear();
    for (const mesh of this.projectileMeshes.values()) {
      this.scene.remove(mesh);
    }
    this.projectileMeshes.clear();
    this.clearPreviewPath();

    // Clean overlay tags
    this.overlayEl.innerHTML = '';
    this.unitTagEls.clear();
    this.popupEls.clear();

    for (const unit of this.sim.units) {
      const vis = buildUnitVisual(unit, this.textures);
      vis.root.position.set(unit.x, 0, unit.z);
      vis.root.rotation.y = unit.facing;
      this.scene.add(vis.root);
      this.unitVisuals.set(unit.id, vis);

      // World-projected HUD tag
      const tag = document.createElement('div');
      tag.className = `unit-tag ${unit.faction} ${unit.role}`;
      tag.innerHTML = `
        <div class="unit-tag-head">
          <span>${unit.faction === 'ally' ? unit.pilotName : unit.name}</span>
        </div>
        <div class="unit-hp-track"><div class="unit-hp-fill" style="width:100%"></div></div>
        <div class="unit-badges"></div>
      `;
      this.overlayEl.appendChild(tag);
      this.unitTagEls.set(unit.id, tag);
    }
    this.refreshOrderPaths();
  }

  private buildSquadDeck(): void {
    this.squadDeckEl.innerHTML = '';
    this.cardEls.clear();
    const allies = this.sim.getAllies();
    allies.forEach((ally, idx) => {
      const card = document.createElement('div');
      card.className = 'squad-card';
      card.dataset.unitId = ally.id;
      card.dataset.testid = `squad-card-${ally.id}`;
      card.style.setProperty('--card-accent', ally.accentHex);

      const roleText =
        ally.role === 'striker'
          ? 'FLANK STRIKER'
          : ally.role === 'guardian'
            ? 'AEGIS TANK'
            : 'ARC MISSILE / REPAIR';

      card.innerHTML = `
        <div class="card-portrait-frame">
          <img src="${ally.portraitUrl}" alt="${ally.pilotName}" />
          <span class="card-hotkey">${idx + 1}</span>
        </div>
        <div class="card-info">
          <div>
            <div class="card-top">
              <span class="card-pilot">${ally.pilotName}</span>
              <span class="card-mech">${ally.name}</span>
            </div>
            <div class="card-role-row">
              <span>${roleText}</span>
              <span class="order-pill" data-role="order">READY</span>
            </div>
          </div>
          <div>
            <div class="bar-row">
              <span class="bar-label">HP</span>
              <div class="bar-track"><div class="bar-fill hp" data-role="hp-fill" style="width:100%"></div></div>
              <span class="bar-num" data-role="hp-num">${ally.hp}/${ally.maxHp}</span>
            </div>
            <div class="bar-row">
              <span class="bar-label">OD</span>
              <div class="bar-track"><div class="bar-fill od" data-role="od-fill" style="width:${ally.overdriveCharge}%"></div></div>
              <span class="bar-num" data-role="od-num">${Math.round(ally.overdriveCharge)}%</span>
            </div>
            <button type="button" class="od-btn" data-role="od-btn" data-testid="od-btn-${ally.id}">
              [Q] ${ally.overdriveName}
            </button>
          </div>
        </div>
      `;

      card.addEventListener('click', (ev) => {
        const target = ev.target as HTMLElement;
        if (target.closest('[data-role="od-btn"]')) {
          ev.stopPropagation();
          this.audio.unlock();
          this.sim.selectUnit(ally.id);
          this.sim.triggerOverdrive(ally.id);
          this.updateSquadDeckUI();
          return;
        }
        this.audio.unlock();
        const picked = this.sim.selectUnit(ally.id);
        if (picked) {
          this.camTargetFocus.set(picked.x * 0.45, 0, Math.min(8, Math.max(-7, picked.z * 0.45)));
          if (this.sim.phase === 'live') {
            this.enterPause();
          }
          this.audio.playOrderConfirm();
          this.updateSquadDeckUI();
        }
      });

      this.squadDeckEl.appendChild(card);
      this.cardEls.set(ally.id, card);
    });
    this.updateSquadDeckUI();
  }

  private bindEvents(): void {
    window.addEventListener('resize', () => {
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
    });

    document.getElementById('btn-deploy')!.addEventListener('click', () => this.deployMission());
    document.getElementById('btn-play-again')!.addEventListener('click', () => this.restartMission());
    document.getElementById('btn-restart')!.addEventListener('click', () => this.restartMission());

    this.phasePillEl.addEventListener('click', () => {
      this.audio.unlock();
      if (this.sim.phase === 'live') this.enterPause();
      else if (this.sim.phase === 'paused') this.resumeLive();
    });

    this.audioBtnEl.addEventListener('click', () => {
      this.audio.unlock();
      const on = this.audio.toggle();
      this.audioBtnEl.textContent = on ? 'SFX ON' : 'SFX OFF';
    });

    window.addEventListener('keydown', (e) => {
      const key = e.key.toLowerCase();
      this.keys.add(key);

      if (e.code === 'Space' || e.code === 'Tab') {
        e.preventDefault();
        this.audio.unlock();
        if (this.sim.phase === 'briefing') {
          this.deployMission();
        } else if (this.sim.phase === 'live') {
          this.enterPause();
        } else if (this.sim.phase === 'paused') {
          this.resumeLive();
        }
      } else if (key === '1' || key === '2' || key === '3') {
        const allies = this.sim.getAllies();
        const chosen = allies[Number(key) - 1];
        if (chosen && chosen.alive) {
          this.audio.unlock();
          this.sim.selectUnit(chosen.id);
          if (this.sim.phase === 'live') this.enterPause();
          this.audio.playOrderConfirm();
          this.updateSquadDeckUI();
        }
      } else if (key === 'q') {
        if (this.sim.selectedUnitId && (this.sim.phase === 'live' || this.sim.phase === 'paused')) {
          this.audio.unlock();
          if (this.sim.triggerOverdrive(this.sim.selectedUnitId)) {
            if (this.sim.phase === 'paused') this.resumeLive();
          }
        }
      } else if (key === 'r' && this.sim.phase !== 'briefing') {
        this.restartMission();
      } else if (key === 'm') {
        const on = this.audio.toggle();
        this.audioBtnEl.textContent = on ? 'SFX ON' : 'SFX OFF';
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.key.toLowerCase());
    });

    const canvas = this.renderer.domElement;
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    canvas.addEventListener('pointerdown', (e) => {
      if (this.sim.phase !== 'live' && this.sim.phase !== 'paused') return;
      this.audio.unlock();

      // Right or Middle drag pans camera
      if (e.button === 1 || e.button === 2) {
        this.isPanningCamera = true;
        this.panLastScreen = { x: e.clientX, y: e.clientY };
        return;
      }

      if (e.button !== 0) return;

      const hitUnit = this.pickUnit(e.clientX, e.clientY);
      if (hitUnit && hitUnit.faction === 'ally' && hitUnit.alive) {
        this.sim.selectUnit(hitUnit.id);
        if (this.sim.phase === 'live') {
          this.enterPause();
        }
        this.isDraggingOrder = true;
        this.dragUnitId = hitUnit.id;
        this.dragStartScreen = { x: e.clientX, y: e.clientY };
        this.audio.playOrderConfirm();
        this.updateSquadDeckUI();
        return;
      }

      if (hitUnit && hitUnit.faction === 'enemy' && hitUnit.alive && this.sim.selectedUnitId) {
        this.sim.issueFocusOrder(this.sim.selectedUnitId, hitUnit.id);
        this.audio.playOrderConfirm();
        this.refreshOrderPaths();
        this.updateSquadDeckUI();
        return;
      }

      // Ground click -> start drag preview for currently selected ally
      if (this.sim.selectedUnitId) {
        const groundPt = this.pickGround(e.clientX, e.clientY);
        if (groundPt) {
          this.isDraggingOrder = true;
          this.dragUnitId = this.sim.selectedUnitId;
          this.dragStartScreen = { x: e.clientX, y: e.clientY };
          this.updateDragPreview(groundPt);
        }
      }
    });

    canvas.addEventListener('pointermove', (e) => {
      if (this.isPanningCamera) {
        const dx = e.clientX - this.panLastScreen.x;
        const dy = e.clientY - this.panLastScreen.y;
        this.panLastScreen = { x: e.clientX, y: e.clientY };
        this.camTargetFocus.x = THREE.MathUtils.clamp(this.camTargetFocus.x - dx * 0.045, -14, 14);
        this.camTargetFocus.z = THREE.MathUtils.clamp(this.camTargetFocus.z - dy * 0.045, -10, 10);
        return;
      }

      const groundPt = this.pickGround(e.clientX, e.clientY);
      if (groundPt) {
        const snap = this.sim.findSnapCoverSpot(groundPt.x, groundPt.z, 2.35);
        this.hoverCoverSpotId = snap ? snap.id : null;
        if (this.isDraggingOrder && this.dragUnitId) {
          this.updateDragPreview(groundPt);
        }
      }
    });

    window.addEventListener('pointerup', (e) => {
      if (this.isPanningCamera) {
        this.isPanningCamera = false;
        return;
      }
      if (!this.isDraggingOrder || !this.dragUnitId) return;

      const unitId = this.dragUnitId;
      const movedPx = Math.hypot(e.clientX - this.dragStartScreen.x, e.clientY - this.dragStartScreen.y);
      this.isDraggingOrder = false;
      this.dragUnitId = null;
      this.clearPreviewPath();

      const hitUnit = this.pickUnit(e.clientX, e.clientY);
      // If user clicked directly on ally without dragging, just keep selected
      if (hitUnit && hitUnit.id === unitId && movedPx < 14) {
        return;
      }
      if (hitUnit && hitUnit.faction === 'enemy' && hitUnit.alive) {
        this.sim.issueFocusOrder(unitId, hitUnit.id);
        this.audio.playOrderConfirm();
        this.refreshOrderPaths();
        this.updateSquadDeckUI();
        return;
      }

      const groundPt = this.pickGround(e.clientX, e.clientY);
      if (groundPt) {
        this.sim.issueMoveOrder(unitId, groundPt.x, groundPt.z, true);
        this.audio.playOrderConfirm();
        this.refreshOrderPaths();
        this.updateSquadDeckUI();
      }
    });

    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.camTargetZoom = THREE.MathUtils.clamp(this.camTargetZoom + e.deltaY * 0.015, 16, 35);
      },
      { passive: false }
    );
  }

  public deployMission(): void {
    this.audio.unlock();
    this.briefingModalEl.classList.add('hidden');
    this.outcomeModalEl.classList.add('hidden');
    this.sim.setPhase('live');
    this.audio.setPausedMode(false);
    this.syncPhaseUI();
    const renji = this.sim.getUnit('ally_renji');
    if (renji) {
      this.sim.emitRadio(
        renji,
        'Sector 07 intercept live! Sora, hold the center barrier — I am sweeping west behind the bus!',
        true
      );
    }
  }

  public restartMission(): void {
    this.audio.unlock();
    this.briefingModalEl.classList.add('hidden');
    this.outcomeModalEl.classList.add('hidden');
    this.sim.reset('live');
    this.rebuildUnitVisuals();
    this.buildSquadDeck();
    this.audio.setPausedMode(false);
    this.syncPhaseUI();
    const sora = this.sim.getUnit('ally_sora');
    if (sora) {
      this.sim.emitRadio(sora, 'Squad reset. Ready for tactical orders — hit SPACE anytime to coordinate!', true);
    }
  }

  public enterPause(): void {
    if (this.sim.phase !== 'live') return;
    this.sim.setPhase('paused');
    this.audio.playPause(true);
    this.audio.setPausedMode(true);
    this.syncPhaseUI();
    this.refreshOrderPaths();
  }

  public resumeLive(): void {
    if (this.sim.phase !== 'paused') return;
    this.sim.setPhase('live');
    this.audio.playPause(false);
    this.audio.setPausedMode(false);
    this.syncPhaseUI();
  }

  private syncPhaseUI(): void {
    const isPaused = this.sim.phase === 'paused';
    this.pauseFrameEl.classList.toggle('active', isPaused);
    this.battlefield.pauseGrid.visible = isPaused;
    this.phasePillEl.classList.toggle('paused', isPaused);
    this.phasePillEl.classList.toggle('live', !isPaused);

    if (isPaused) {
      this.phaseLabelEl.textContent = 'TACTICAL PAUSE — EXECUTE ORDERS';
      this.phaseSubEl.textContent = 'Select [1-3], click/drag to COVER or click ENEMY to focus · Press SPACE to execute';
    } else {
      this.phaseLabelEl.textContent = 'LIVE COMBAT';
      this.phaseSubEl.textContent = 'Click any mech or press SPACE to pause time & issue simultaneous orders';
    }
    this.updateSquadDeckUI();
  }

  private updateDragPreview(groundPt: Vec2): void {
    if (!this.dragUnitId) return;
    const unit = this.sim.getUnit(this.dragUnitId);
    if (!unit || !unit.alive) return;
    const snap = this.sim.findSnapCoverSpot(groundPt.x, groundPt.z, 2.35);
    const goal = snap ? { x: snap.x, z: snap.z } : groundPt;
    const wps = this.sim.computeWaypoints({ x: unit.x, z: unit.z }, goal, unit.radius);
    const col = snap ? 0x44f2a8 : 0x4fe6ff;
    this.previewPath = buildOrUpdateTacticalPath(
      this.previewPath,
      this.scene,
      { x: unit.x, z: unit.z },
      wps,
      col,
      true
    );
  }

  private clearPreviewPath(): void {
    if (this.previewPath) {
      this.scene.remove(this.previewPath.group);
      this.previewPath = undefined;
    }
  }

  private refreshOrderPaths(): void {
    for (const ally of this.sim.getAllies()) {
      const existing = this.orderPaths.get(ally.id);
      if (!ally.alive || ally.order.waypoints.length === 0) {
        if (existing) {
          this.scene.remove(existing.group);
          this.orderPaths.delete(ally.id);
        }
      } else {
        const col = ally.id === this.sim.selectedUnitId ? 0x4fe6ff : new THREE.Color(ally.accentHex).getHex();
        const next = buildOrUpdateTacticalPath(
          existing,
          this.scene,
          { x: ally.x, z: ally.z },
          ally.order.waypoints,
          col,
          false
        );
        if (next) this.orderPaths.set(ally.id, next);
      }
    }
  }

  private pickUnit(clientX: number, clientY: number): UnitState | null {
    this.setPointerNdc(clientX, clientY);
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const roots = Array.from(this.unitVisuals.values()).map((v) => v.root);
    const hits = this.raycaster.intersectObjects(roots, true);
    for (const h of hits) {
      const uid = h.object.userData.unitId as string | undefined;
      if (uid) {
        const unit = this.sim.getUnit(uid);
        if (unit && unit.alive) return unit;
      }
    }
    return null;
  }

  private pickGround(clientX: number, clientY: number): Vec2 | null {
    this.setPointerNdc(clientX, clientY);
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hits = this.raycaster.intersectObject(this.battlefield.groundPlane, false);
    if (hits.length === 0) return null;
    return {
      x: THREE.MathUtils.clamp(hits[0].point.x, -ARENA_HALF_W + 1.4, ARENA_HALF_W - 1.4),
      z: THREE.MathUtils.clamp(hits[0].point.z, -ARENA_HALF_D + 1.4, ARENA_HALF_D - 1.4),
    };
  }

  private setPointerNdc(clientX: number, clientY: number): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  }

  private spawnBurst(x: number, y: number, z: number, color: number, count: number, scale: number): void {
    for (let i = 0; i < count; i++) {
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(scale, scale, scale),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95 })
      );
      mesh.position.set(x, y, z);
      this.scene.add(mesh);
      const ang = Math.random() * Math.PI * 2;
      const spd = 2.2 + Math.random() * 5.2;
      this.fxBursts.push({
        mesh,
        vx: Math.cos(ang) * spd,
        vy: 1.5 + Math.random() * 4.5,
        vz: Math.sin(ang) * spd,
        age: 0,
        maxAge: 0.25 + Math.random() * 0.28,
        startScale: scale,
      });
    }
  }

  private showRadio(msg: RadioMessage): void {
    this.radioPortraitEl.src = msg.portraitUrl;
    this.radioNameEl.textContent = msg.pilotName;
    this.radioNameEl.style.color = msg.accentHex;
    this.radioCallsignEl.textContent = msg.callsign;
    this.radioTextEl.textContent = msg.text;
    this.radioBoxEl.style.borderLeftColor = msg.accentHex;
    this.radioBoxEl.classList.remove('hidden');
    this.radioTimer = msg.duration;
  }

  private showOutcomeModal(phase: 'victory' | 'defeat'): void {
    this.audio.setPausedMode(true);
    this.outcomeModalEl.classList.remove('hidden');
    const m = this.sim.metrics;
    if (phase === 'victory') {
      this.outcomeEyebrowEl.textContent = 'SECTOR 07 // INTERCEPT COMPLETE';
      this.outcomeTitleEl.innerHTML = 'OVERPASS <span>SECURED</span>';
      this.outcomeSummaryEl.textContent =
        'Your squad shattered the Xeno-Bulwark vanguard and cleared Minato Overpass before sunset fell.';
    } else {
      this.outcomeEyebrowEl.textContent = 'SECTOR 07 // SQUAD DISABLED';
      this.outcomeTitleEl.innerHTML = 'LINE <span>BREACHED</span>';
      this.outcomeSummaryEl.textContent =
        'The alien striders overwhelmed the barricade. Use SPACE pause to anchor Sora in cover and flank the Bulwark shield with Renji!';
    }
    this.outcomeStatsEl.innerHTML = `
      <div class="stat-box"><div class="stat-val">${m.elapsedSec.toFixed(1)}s</div><div class="stat-lbl">TIME</div></div>
      <div class="stat-box"><div class="stat-val">${m.flankCrits}</div><div class="stat-lbl">FLANK CRITS</div></div>
      <div class="stat-box"><div class="stat-val">${m.coverMitigations}</div><div class="stat-lbl">COVER SAVES</div></div>
      <div class="stat-box"><div class="stat-val">${Math.round(m.hpRepaired)}</div><div class="stat-lbl">HP REPAIRED</div></div>
    `;
  }

  private updateSquadDeckUI(): void {
    for (const ally of this.sim.getAllies()) {
      const card = this.cardEls.get(ally.id);
      if (!card) continue;
      card.classList.toggle('selected', ally.id === this.sim.selectedUnitId);
      card.classList.toggle('down', !ally.alive);

      const hpPct = Math.max(0, (ally.hp / ally.maxHp) * 100);
      const hpFill = card.querySelector('[data-role="hp-fill"]') as HTMLElement;
      hpFill.style.width = `${hpPct}%`;
      hpFill.classList.toggle('low', hpPct < 35);
      (card.querySelector('[data-role="hp-num"]') as HTMLElement).textContent = `${Math.round(ally.hp)}/${ally.maxHp}`;

      const odPct = Math.round(ally.overdriveCharge);
      (card.querySelector('[data-role="od-fill"]') as HTMLElement).style.width = `${odPct}%`;
      (card.querySelector('[data-role="od-num"]') as HTMLElement).textContent = `${odPct}%`;

      const odBtn = card.querySelector('[data-role="od-btn"]') as HTMLButtonElement;
      const ready = ally.alive && ally.overdriveCharge >= 100;
      odBtn.classList.toggle('ready', ready);
      odBtn.textContent =
        ally.overdriveActiveTimer > 0
          ? `ACTIVE (${ally.overdriveActiveTimer.toFixed(1)}s)`
          : ready
            ? `[Q] FIRE ${ally.overdriveName}!`
            : `[Q] ${ally.overdriveName} (${odPct}%)`;

      const orderPill = card.querySelector('[data-role="order"]') as HTMLElement;
      if (!ally.alive) {
        orderPill.textContent = 'DOWN';
        orderPill.className = 'order-pill';
      } else if (ally.order.waypoints.length > 0) {
        orderPill.textContent = ally.order.coverSpotId ? 'MOVING→COVER' : 'MOVING';
        orderPill.className = 'order-pill';
      } else if (ally.inCover) {
        orderPill.textContent = ally.coverType === 'high' ? 'HIGH COVER' : 'IN COVER';
        orderPill.className = 'order-pill cover';
      } else if (ally.order.focusTargetId) {
        orderPill.textContent = 'FOCUSING';
        orderPill.className = 'order-pill';
      } else {
        orderPill.textContent = 'ENGAGING';
        orderPill.className = 'order-pill';
      }
    }

    const aliveEnemies = this.sim.getEnemies().filter((e) => e.alive).length;
    this.hostilesCountEl.textContent = `${aliveEnemies} / ${this.sim.getEnemies().length}`;
  }

  private loop = (): void => {
    this.rafId = requestAnimationFrame(this.loop);
    const now = performance.now();
    const dt = Math.min((now - this.lastTime) / 1000, 0.05);
    this.lastTime = now;

    // Camera WASD / Arrow panning
    const panSpeed = 14 * dt;
    if (this.keys.has('w') || this.keys.has('arrowup')) this.camTargetFocus.z -= panSpeed;
    if (this.keys.has('s') || this.keys.has('arrowdown')) this.camTargetFocus.z += panSpeed;
    if (this.keys.has('a') || this.keys.has('arrowleft')) this.camTargetFocus.x -= panSpeed;
    if (this.keys.has('d') || this.keys.has('arrowright')) this.camTargetFocus.x += panSpeed;
    this.camTargetFocus.x = THREE.MathUtils.clamp(this.camTargetFocus.x, -14, 14);
    this.camTargetFocus.z = THREE.MathUtils.clamp(this.camTargetFocus.z, -10, 10);

    // Step simulation (frozen cleanly during pause!)
    this.sim.step(dt);

    // Radio timer
    if (this.radioTimer > 0) {
      this.radioTimer -= dt;
      if (this.radioTimer <= 0) {
        this.radioBoxEl.classList.add('hidden');
      }
    }

    this.syncVisuals(dt, now / 1000);
    this.updateCamera(dt);
    this.renderer.render(this.scene, this.camera);
    this.updateWorldOverlays();

    this.uiThrottle += dt;
    if (this.uiThrottle > 0.08) {
      this.uiThrottle = 0;
      this.updateSquadDeckUI();
    }
  };

  private updateCamera(dt: number): void {
    const isPaused = this.sim.phase === 'paused';
    const desiredZoom = isPaused ? Math.max(this.camTargetZoom, 26.5) : this.camTargetZoom;
    this.camZoom += (desiredZoom - this.camZoom) * Math.min(1, dt * 6.5);
    this.camFocus.lerp(this.camTargetFocus, Math.min(1, dt * 7.5));

    // Smooth cinematic 3/4 sunset angle in Live Combat <-> elevated tactical overview in Pause!
    const tCam = Math.min(1, dt * 6.8);
    this.camPitch += ((isPaused ? 0.84 : 0.56) - this.camPitch) * tCam;
    this.camDist += ((isPaused ? 0.76 : 0.94) - this.camDist) * tCam;
    this.camLookY += ((isPaused ? 0.4 : 1.35) - this.camLookY) * tCam;
    this.camLookZ += ((isPaused ? -1.4 : -3.4) - this.camLookZ) * tCam;
    this.camShake = Math.max(0, this.camShake - dt * 2.4);
    const sx = (Math.random() - 0.5) * this.camShake;
    const sy = (Math.random() - 0.5) * this.camShake;

    this.camera.position.set(
      this.camFocus.x + sx,
      this.camZoom * this.camPitch + sy,
      this.camFocus.z + this.camZoom * this.camDist
    );
    this.camera.lookAt(this.camFocus.x, this.camLookY, this.camFocus.z + this.camLookZ);
  }

  private syncVisuals(dt: number, elapsed: number): void {
    const isPaused = this.sim.phase === 'paused';
    const selectedAlly = this.sim.getUnit(this.sim.selectedUnitId);

    // Selected unit weapon range ring
    if (isPaused && selectedAlly && selectedAlly.alive) {
      this.rangeRing.visible = true;
      this.rangeRing.position.set(selectedAlly.x, 0.06, selectedAlly.z);
      this.rangeRing.scale.setScalar(selectedAlly.weapon.range);
    } else {
      this.rangeRing.visible = false;
    }

    // Cover spot markers glow brightly in Tactical Pause or while dragging!
    for (const spot of this.sim.coverSpots) {
      const m = this.battlefield.coverSpotMarkers.get(spot.id);
      if (!m) continue;
      const mat = m.material as THREE.MeshBasicMaterial;
      const isHovered = this.hoverCoverSpotId === spot.id;
      const targetOp = isHovered ? 0.92 : isPaused || this.isDraggingOrder ? 0.45 : 0.0;
      mat.opacity += (targetOp - mat.opacity) * Math.min(1, dt * 10);
      const sc = isHovered ? 1.3 : 1.0 + Math.sin(elapsed * 4) * 0.06;
      m.scale.set(sc, sc, 1);
    }

    // Sync unit meshes, animations, shields, flank zones, focus lines, telegraphs
    for (const unit of this.sim.units) {
      const vis = this.unitVisuals.get(unit.id);
      if (!vis) continue;
      vis.root.visible = unit.alive;
      if (!unit.alive) continue;

      vis.root.position.set(unit.x, 0, unit.z);
      vis.root.rotation.y = unit.facing;

      // Walk & hover animations
      if (unit.role === 'needler') {
        vis.body.position.y = 2.05 + Math.sin(elapsed * 3.8 + unit.walkPhase) * 0.24;
        vis.body.rotation.y = elapsed * 1.4;
      } else {
        const speed = Math.hypot(unit.vx, unit.vz);
        const legSwing = speed > 0.35 ? Math.sin(unit.walkPhase) * 0.48 : 0;
        vis.leftLeg.rotation.x = legSwing;
        vis.rightLeg.rotation.x = -legSwing;
        vis.body.position.y = (unit.role === 'bulwark' ? 1.25 : 1.05) + Math.abs(Math.sin(unit.walkPhase)) * (speed > 0.35 ? 0.08 : 0);
        vis.body.rotation.x = speed > 0.5 ? 0.09 : 0;
      }

      // Weapon recoil kickback
      vis.weaponPivot.position.z = (unit.role === 'support' ? -0.22 : 0.24) - unit.recoil * 0.22;

      // Thruster flame on Renji
      if (vis.thrusterFlame) {
        const speed = Math.hypot(unit.vx, unit.vz);
        const boost = unit.overdriveActiveTimer > 0 ? 1.7 : 1.0;
        const sc = (speed > 0.5 ? 0.9 + Math.sin(elapsed * 28) * 0.25 : 0.25) * boost;
        vis.thrusterFlame.scale.set(sc, sc, sc);
      }

      // Selection ring rotation (MNM_Mobile tribute!)
      const isSelected = unit.id === this.sim.selectedUnitId;
      vis.selectionRing.rotation.z += dt * (isSelected ? 2.6 : 0.7);
      const rMat = vis.selectionRing.material as THREE.MeshBasicMaterial;
      rMat.opacity = isSelected ? 0.92 : isPaused && unit.faction === 'ally' ? 0.62 : unit.faction === 'ally' ? 0.35 : 0.25;
      const rScale = isSelected ? 1.2 : 1.0;
      vis.selectionRing.scale.set(rScale, rScale, 1);

      // Cover aura glow
      const cMat = vis.coverAura.material as THREE.MeshBasicMaterial;
      cMat.opacity = unit.inCover ? 0.58 + Math.sin(elapsed * 5) * 0.14 : 0;

      // Frontal shield pulse + Rear flank zone clarity during Pause
      if (vis.shieldArc) {
        const sMat = vis.shieldArc.material as THREE.MeshBasicMaterial;
        sMat.opacity = isPaused ? 0.5 : 0.28 + Math.sin(elapsed * 4.5) * 0.06;
      }
      if (vis.flankZone) {
        const fMat = vis.flankZone.material as THREE.MeshBasicMaterial;
        fMat.opacity = isPaused ? 0.58 + Math.sin(elapsed * 5) * 0.14 : 0.16;
      }

      // Subtle crisp rim hit-flash (keeps pixel-art mecha armor readable!)
      for (let i = 0; i < vis.hitMeshes.length; i++) {
        const mat = vis.hitMeshes[i].material as THREE.MeshStandardMaterial;
        if (mat.emissive) {
          if (unit.hitFlash > 0.05) {
            mat.emissive.setHex(unit.faction === 'ally' ? 0x6beeff : 0xffb347);
            mat.emissiveIntensity = unit.hitFlash * 0.55;
          } else {
            mat.emissive.copy(vis.originalEmissives[i]);
            mat.emissiveIntensity = unit.overdriveActiveTimer > 0 ? 0.75 : 0.35;
          }
        }
      }

      // Ally focus-fire order line
      this.updateFocusLine(unit, isPaused);
      // Needler laser lock-on telegraph line
      this.updateTelegraphLine(unit);
    }

    // Refresh moving paths cleanly as units arrive
    for (const ally of this.sim.getAllies()) {
      const path = this.orderPaths.get(ally.id);
      if (path) {
        if (!ally.alive || ally.order.waypoints.length === 0) {
          this.scene.remove(path.group);
          this.orderPaths.delete(ally.id);
        } else {
          animateTacticalPath(path, dt, isPaused);
        }
      }
    }
    if (this.previewPath) {
      animateTacticalPath(this.previewPath, dt, true);
    }

    // Mika repair tether beam
    const mika = this.sim.getUnit('ally_mika');
    const repairTarget = mika?.alive ? this.sim.getUnit(mika.repairTargetId) : undefined;
    if (mika && repairTarget && repairTarget.alive) {
      this.repairBeamLine.visible = true;
      const pos = this.repairBeamLine.geometry.attributes.position as THREE.BufferAttribute;
      pos.setXYZ(0, mika.x, 1.5, mika.z);
      pos.setXYZ(1, repairTarget.x, 1.4, repairTarget.z);
      pos.needsUpdate = true;
    } else {
      this.repairBeamLine.visible = false;
    }

    // Sync projectiles
    const activeProjIds = new Set<string>();
    for (const p of this.sim.projectiles) {
      activeProjIds.add(p.id);
      let mesh = this.projectileMeshes.get(p.id);
      if (!mesh) {
        const geo = p.isRail
          ? new THREE.BoxGeometry(0.18, 0.18, 2.65)
          : p.isMissile
            ? new THREE.ConeGeometry(0.22, 0.85, 5)
            : new THREE.BoxGeometry(0.18, 0.18, 0.85);
        if (p.isMissile) geo.rotateX(Math.PI / 2);
        mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: p.color }));
        this.scene.add(mesh);
        this.projectileMeshes.set(p.id, mesh);
      }
      // Subtle exhaust/contrail sparks on arcing missiles!
      if (p.isMissile && this.sim.phase === 'live' && Math.random() < 0.45) {
        this.spawnBurst(p.x, p.y, p.z, 0xffe4a8, 1, 0.18);
      }
      const prevPos = mesh.position.clone();
      mesh.position.set(p.x, p.y, p.z);
      if (prevPos.distanceToSquared(mesh.position) > 0.0001) {
        mesh.lookAt(
          p.x + (p.x - prevPos.x),
          p.y + (p.y - prevPos.y),
          p.z + (p.z - prevPos.z)
        );
      }
    }
    for (const [id, mesh] of this.projectileMeshes.entries()) {
      if (!activeProjIds.has(id)) {
        this.scene.remove(mesh);
        mesh.geometry.dispose();
        (mesh.material as THREE.Material).dispose();
        this.projectileMeshes.delete(id);
      }
    }

    // Update burst particles (only advance when live!)
    const fxDt = this.sim.phase === 'live' ? dt : 0;
    for (let i = this.fxBursts.length - 1; i >= 0; i--) {
      const b = this.fxBursts[i];
      b.age += fxDt;
      b.mesh.position.x += b.vx * fxDt;
      b.mesh.position.y += b.vy * fxDt;
      b.mesh.position.z += b.vz * fxDt;
      b.vy -= 11 * fxDt;
      const t = Math.max(0, 1 - b.age / b.maxAge);
      b.mesh.scale.setScalar(t);
      (b.mesh.material as THREE.MeshBasicMaterial).opacity = t;
      if (b.age >= b.maxAge) {
        this.scene.remove(b.mesh);
        b.mesh.geometry.dispose();
        (b.mesh.material as THREE.Material).dispose();
        this.fxBursts.splice(i, 1);
      }
    }

    // Gentle twilight dust drift
    const dustAttr = this.battlefield.dustParticles.geometry.attributes.position as THREE.BufferAttribute;
    const dustDt = isPaused ? dt * 0.15 : dt;
    for (let i = 0; i < dustAttr.count; i++) {
      let y = dustAttr.getY(i) + dustDt * 0.45;
      if (y > 9.5) y = 0.5;
      dustAttr.setY(i, y);
    }
    dustAttr.needsUpdate = true;
  }

  private updateFocusLine(unit: UnitState, isPaused: boolean): void {
    let line = this.focusLines.get(unit.id);
    const target = unit.faction === 'ally' && unit.alive ? this.sim.getUnit(unit.order.focusTargetId) : undefined;
    if (!target || !target.alive) {
      if (line) {
        this.scene.remove(line);
        this.focusLines.delete(unit.id);
      }
      return;
    }
    if (!line) {
      const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
      line = new THREE.Line(
        geo,
        new THREE.LineBasicMaterial({ color: 0xff5a6e, transparent: true, opacity: 0.7 })
      );
      this.scene.add(line);
      this.focusLines.set(unit.id, line);
    }
    const pos = line.geometry.attributes.position as THREE.BufferAttribute;
    pos.setXYZ(0, unit.x, 1.35, unit.z);
    pos.setXYZ(1, target.x, 1.4, target.z);
    pos.needsUpdate = true;
    (line.material as THREE.LineBasicMaterial).opacity = isPaused ? 0.9 : 0.35;
  }

  private updateTelegraphLine(unit: UnitState): void {
    let line = this.telegraphLines.get(unit.id);
    const target = unit.alive && unit.telegraphTimer > 0 ? this.sim.getUnit(unit.telegraphTargetId) : undefined;
    if (!target || !target.alive) {
      if (line) {
        this.scene.remove(line);
        this.telegraphLines.delete(unit.id);
      }
      return;
    }
    if (!line) {
      const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
      line = new THREE.Line(
        geo,
        new THREE.LineBasicMaterial({ color: 0xff2b6d, transparent: true, opacity: 0.92 })
      );
      this.scene.add(line);
      this.telegraphLines.set(unit.id, line);
    }
    const pos = line.geometry.attributes.position as THREE.BufferAttribute;
    pos.setXYZ(0, unit.x, 2.2, unit.z);
    pos.setXYZ(1, target.x, 1.3, target.z);
    pos.needsUpdate = true;
  }

  private worldToScreen(x: number, y: number, z: number): { x: number; y: number; visible: boolean } {
    const v = new THREE.Vector3(x, y, z).project(this.camera);
    const visible = v.z >= -1 && v.z <= 1;
    return {
      x: (v.x * 0.5 + 0.5) * window.innerWidth,
      y: (-v.y * 0.5 + 0.5) * window.innerHeight,
      visible,
    };
  }

  private updateWorldOverlays(): void {
    const selectedAlly = this.sim.getUnit(this.sim.selectedUnitId);
    const isPaused = this.sim.phase === 'paused';

    for (const unit of this.sim.units) {
      const tag = this.unitTagEls.get(unit.id);
      if (!tag) continue;
      if (!unit.alive) {
        tag.style.display = 'none';
        continue;
      }

      const topY = unit.role === 'bulwark' ? 3.2 : unit.role === 'needler' ? 3.2 : 2.65;
      const scr = this.worldToScreen(unit.x, topY, unit.z);
      if (!scr.visible) {
        tag.style.display = 'none';
        continue;
      }
      tag.style.display = 'flex';
      tag.style.left = `${scr.x}px`;
      tag.style.top = `${scr.y}px`;
      tag.classList.toggle('selected', unit.id === this.sim.selectedUnitId);

      const fill = tag.querySelector('.unit-hp-fill') as HTMLElement;
      fill.style.width = `${Math.max(0, (unit.hp / unit.maxHp) * 100)}%`;

      const badges = tag.querySelector('.unit-badges') as HTMLElement;
      const parts: string[] = [];
      if (unit.inCover) {
        parts.push(`<span class="micro-badge cover">${unit.coverType === 'high' ? 'HIGH COVER' : 'COVER -50%'}</span>`);
      }
      if (unit.role === 'bulwark') {
        if (selectedAlly && selectedAlly.alive) {
          const fromPos = selectedAlly.order.moveTarget || { x: selectedAlly.x, z: selectedAlly.z };
          const rel = this.sim.evaluateAttackRelation(selectedAlly, unit, fromPos.x, fromPos.z);
          if (selectedAlly.weapon.arcHeight > 0) {
            parts.push(`<span class="micro-badge flank">ARC BYPASS!</span>`);
          } else if (rel.isFlank) {
            parts.push(`<span class="micro-badge flank">FLANK +65%!</span>`);
          } else if (rel.isShielded) {
            parts.push(`<span class="micro-badge shield">SHIELD -80%</span>`);
          }
        } else {
          parts.push(`<span class="micro-badge shield">FRONT SHIELD</span>`);
        }
      } else if (unit.faction === 'enemy' && isPaused && selectedAlly && selectedAlly.alive) {
        const fromPos = selectedAlly.order.moveTarget || { x: selectedAlly.x, z: selectedAlly.z };
        const rel = this.sim.evaluateAttackRelation(selectedAlly, unit, fromPos.x, fromPos.z);
        if (rel.isFlank) {
          parts.push(`<span class="micro-badge flank">FLANK CRIT</span>`);
        }
      }
      if (unit.telegraphTimer > 0) {
        parts.push(`<span class="micro-badge locked">LOCKING!</span>`);
      }
      badges.innerHTML = parts.join('');
    }

    // Floating damage popups (honoring robotrpg1/FlyUpDamageTextUIParticle.cs!)
    const activePopups = new Set<string>();
    for (const p of this.sim.popups) {
      activePopups.add(p.id);
      let el = this.popupEls.get(p.id);
      if (!el) {
        el = document.createElement('div');
        el.className = `dmg-popup ${p.kind}`;
        el.textContent = p.text;
        this.overlayEl.appendChild(el);
        this.popupEls.set(p.id, el);
      }
      const scr = this.worldToScreen(p.x, p.y, p.z);
      el.style.left = `${scr.x}px`;
      el.style.top = `${scr.y}px`;
      el.style.opacity = `${Math.max(0, 1 - p.age / p.maxAge)}`;
    }
    for (const [id, el] of this.popupEls.entries()) {
      if (!activePopups.has(id)) {
        el.remove();
        this.popupEls.delete(id);
      }
    }
  }

  private exposeTestApi(): void {
    window.__ROBOT_RPG__ = {
      getSnapshot: () => this.sim.getSnapshot(),
      deploy: () => this.deployMission(),
      pause: () => this.enterPause(),
      resume: () => this.resumeLive(),
      selectUnit: (id: string) => {
        this.sim.selectUnit(id);
        this.updateSquadDeckUI();
      },
      orderMove: (id: string, x: number, z: number) => {
        this.sim.issueMoveOrder(id, x, z, true);
        this.refreshOrderPaths();
        this.updateSquadDeckUI();
      },
      orderFocus: (id: string, enemyId: string) => {
        this.sim.issueFocusOrder(id, enemyId);
        this.refreshOrderPaths();
        this.updateSquadDeckUI();
      },
      triggerOverdrive: (id: string) => {
        const ok = this.sim.triggerOverdrive(id);
        this.updateSquadDeckUI();
        return ok;
      },
      screenPosForWorld: (x: number, y: number, z: number) => {
        const p = this.worldToScreen(x, y, z);
        return { x: p.x, y: p.y };
      },
    };
  }

  public dispose(): void {
    cancelAnimationFrame(this.rafId);
    this.audio.dispose();
    this.renderer.dispose();
  }
}
