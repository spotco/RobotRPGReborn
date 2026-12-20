import * as THREE from 'three';
import { TacticalAudio } from './audio';
import { ARENA_HALF_D, ARENA_HALF_W } from './levelData';
import { UnitVisual, buildUnitVisual, waitForUnitModels } from './mechBuilder';
import {
  BattlefieldScene,
  TacticalPathVisual,
  animateTacticalPath,
  buildBattlefield,
  buildOrUpdateTacticalPath,
  buildTelegraphGroup,
} from './sceneBuilder';
import { TacticalSim } from './tacticalSim';
import { loadGameTextures } from './textures';
import {
  AbilitySpec,
  AllyRole,
  CutInEvent,
  PreviewAssessment,
  RadioMessage,
  SimSnapshot,
  UnitState,
  Vec2,
} from './types';

interface FxBurst {
  mesh: THREE.Mesh;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  maxAge: number;
}

interface GlobalTestApi {
  getSnapshot: () => SimSnapshot;
  deploy: () => void;
  pause: () => void;
  resume: () => void;
  selectUnit: (id: string) => void;
  orderMove: (id: string, x: number, z: number) => void;
  orderFocus: (id: string, enemyId: string) => void;
  beginAbility: (id: string) => boolean;
  castAbility: (id: string, x: number, z: number, enemyId?: string | null) => boolean;
  screenPosForWorld: (x: number, y: number, z: number) => { x: number; y: number };
  waitForModels: () => Promise<void>;
}

declare global {
  interface Window {
    __ROBOT_RPG__?: GlobalTestApi;
  }
}

/** Nano Banana role emblems under public/assets/icons/ (served at ./assets/icons/). */
const ROLE_ICON_URLS: Record<AllyRole, string> = {
  striker: './assets/icons/role_attack.png',
  guardian: './assets/icons/role_defense.png',
  ranged: './assets/icons/role_ranged.png',
  support: './assets/icons/role_support.png',
};

/** Nano Banana skill icons under public/assets/icons/ (served at ./assets/icons/). */
const SKILL_ICON_URLS: Record<AbilitySpec['id'], string> = {
  booster_dash: './assets/icons/skill_booster_dash.png',
  aegis_intercept: './assets/icons/skill_intercept_rail.png',
  starfall_emp: './assets/icons/skill_starfall_emp.png',
  grace_bloom: './assets/icons/skill_grace_bloom.png',
};

export function roleIconUrl(role: AllyRole): string {
  return ROLE_ICON_URLS[role];
}

export function skillIconUrl(abilityId: AbilitySpec['id']): string {
  return SKILL_ICON_URLS[abilityId];
}

export class GameController {
  private container: HTMLElement;
  private overlayEl: HTMLElement;
  private squadDeckEl: HTMLElement;
  private pauseFrameEl: HTMLElement;
  private phasePillEl: HTMLButtonElement;
  private phaseLabelEl: HTMLElement;
  private contextHintEl: HTMLElement;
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
  private outcomeRankEl: HTMLElement;
  private outcomePilotsEl: HTMLElement;
  private outcomeStatsEl: HTMLElement;
  private cutinEl: HTMLElement;
  private cutinImgEl: HTMLImageElement;
  private cutinPilotEl: HTMLElement;
  private cutinCallsignEl: HTMLElement;
  private cutinSkillEl: HTMLElement;
  private cutinSubEl: HTMLElement;
  private audioBtnEl: HTMLButtonElement;
  private bgmBtnEl: HTMLButtonElement | null;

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
  private previewLinesGroup = new THREE.Group();
  private queuedAbilityGroup = new THREE.Group();
  private repairFieldGroup = new THREE.Group();
  private abilityAimGroup = new THREE.Group();
  private telegraphGroup = new THREE.Group();
  private beamGroup = new THREE.Group();
  private shockwaveGroup = new THREE.Group();
  private projectileMeshes = new Map<string, THREE.Mesh>();
  private fxBursts: FxBurst[] = [];

  private unitTagEls = new Map<string, HTMLElement>();
  private popupEls = new Map<string, HTMLElement>();
  private cardEls = new Map<string, HTMLElement>();

  // Camera & Juice state (framed to showcase giant mechs, Shiba Park greenery, daytime Tokyo skyline & Tokyo Tower!)
  private camFocus = new THREE.Vector3(0, 0, 0.8);
  private camTargetFocus = new THREE.Vector3(0, 0, 0.8);
  private camZoom = 24.0;
  private camTargetZoom = 24.0;
  private camPitch = 0.445;
  private camDist = 0.97;
  private camLookY = 2.25;
  private camLookZ = -3.4;
  private camShake = 0;
  private hitstopTimer = 0;
  private cutinTimeoutId: number | null = null;
  private actionPortraitTimers = new Map<string, number>();

  // Input & Live Preview state
  private keys = new Set<string>();
  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2();
  private hoverWorldPt: Vec2 | null = null;
  private hoverCoverSpotId: string | null = null;
  private activePreviews = new Map<string, PreviewAssessment>();
  private isDraggingOrder = false;
  private dragUnitId: string | null = null;
  private dragStartScreen = { x: 0, y: 0 };
  private isPanningCamera = false;
  private panLastScreen = { x: 0, y: 0 };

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
    this.contextHintEl = document.getElementById('context-hint')!;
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
    this.outcomeRankEl = document.getElementById('outcome-rank')!;
    this.outcomePilotsEl = document.getElementById('outcome-pilots')!;
    this.outcomeStatsEl = document.getElementById('outcome-stats')!;
    this.cutinEl = document.getElementById('pilot-cutin')!;
    this.cutinImgEl = document.getElementById('cutin-img') as HTMLImageElement;
    this.cutinPilotEl = document.getElementById('cutin-pilot')!;
    this.cutinCallsignEl = document.getElementById('cutin-callsign')!;
    this.cutinSkillEl = document.getElementById('cutin-skill')!;
    this.cutinSubEl = document.getElementById('cutin-sub')!;
    this.audioBtnEl = document.getElementById('btn-audio') as HTMLButtonElement;
    this.bgmBtnEl = document.getElementById('btn-bgm') as HTMLButtonElement | null;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.BasicShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.14;
    this.container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.5, 380);

    this.sim = new TacticalSim({
      onShot: (kind, x, y, z, color) => {
        this.audio.playShot(kind);
        this.spawnBurst(x, y, z, color, 4, 0.22);
      },
      onExplosion: (x, y, z, color, big) => {
        if (big) {
          this.audio.playExplosion();
          this.camShake = Math.min(0.6, this.camShake + 0.28);
        }
        this.spawnBurst(x, y, z, color, big ? 12 : 5, big ? 0.5 : 0.24);
      },
      onCrit: (x, y, z, shatter) => {
        this.audio.playCrit(shatter);
        this.spawnBurst(x, y, z, 0xffd24c, shatter ? 16 : 9, shatter ? 0.52 : 0.36);
      },
      onRicochet: (x, y, z) => {
        this.audio.playRicochet();
        this.spawnBurst(x, y, z, 0xff69b4, 7, 0.24);
      },
      onInterrupt: (x, y, z) => {
        this.audio.playInterrupt();
        this.spawnBurst(x, y, z, 0x4fe6ff, 14, 0.45);
      },
      onDash: (x, y, z) => {
        this.audio.playDash();
        this.spawnBurst(x, y, z, 0x4fe6ff, 10, 0.36);
      },
      onTelegraphStart: () => {
        this.audio.playTelegraphAlert();
      },
      onCoverDestroyed: (obs) => {
        const mesh = this.battlefield.obstacleMeshes.get(obs.id);
        if (mesh) mesh.visible = false;
        const rubble = this.battlefield.obstacleRubbleMeshes.get(obs.id);
        if (rubble) rubble.visible = true;
        this.spawnBurst(obs.x, 1.0, obs.z, 0xd8b88c, 16, 0.48);
      },
      onHitstop: (dur, shake) => {
        this.hitstopTimer = Math.max(this.hitstopTimer, dur);
        this.camShake = Math.min(0.75, this.camShake + shake);
      },
      onRadio: (msg) => this.showRadio(msg),
      onCutIn: (ev) => this.triggerCutIn(ev),
      onOutcome: (phase) => this.showOutcomeModal(phase),
    });

    this.battlefield = buildBattlefield(this.scene, this.textures, this.sim.obstacles, this.sim.coverSpots);
    this.scene.add(this.previewLinesGroup);
    this.scene.add(this.queuedAbilityGroup);
    this.scene.add(this.repairFieldGroup);
    this.scene.add(this.abilityAimGroup);
    this.scene.add(this.telegraphGroup);
    this.scene.add(this.beamGroup);
    this.scene.add(this.shockwaveGroup);

    this.rebuildVisuals();
    this.buildSquadDeck();
    this.bindEvents();
    this.exposeTestApi();
    this.syncPhaseUI();
    // Initial title/briefing state: request briefing BGM now so it starts
    // automatically on the first user gesture (unlock), per autoplay rules.
    this.audio.setMusicState('briefing');

    this.lastTime = performance.now();
    this.loop();
  }

  private clearGroup(group: THREE.Group): void {
    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      child.traverse((o) => {
        if ((o as THREE.Mesh).geometry) (o as THREE.Mesh).geometry.dispose();
        const mat = (o as THREE.Mesh).material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      });
    }
  }

  private rebuildVisuals(): void {
    // Restore obstacle & rubble visibility on reset
    for (const obs of this.sim.obstacles) {
      const mesh = this.battlefield.obstacleMeshes.get(obs.id);
      if (mesh) mesh.visible = !obs.destroyed;
      const rubble = this.battlefield.obstacleRubbleMeshes.get(obs.id);
      if (rubble) rubble.visible = obs.destroyed;
    }
    this.actionPortraitTimers.clear();

    for (const vis of this.unitVisuals.values()) this.scene.remove(vis.root);
    this.unitVisuals.clear();
    for (const path of this.orderPaths.values()) this.scene.remove(path.group);
    this.orderPaths.clear();
    for (const mesh of this.projectileMeshes.values()) this.scene.remove(mesh);
    this.projectileMeshes.clear();
    this.clearPreviewPath();
    this.clearGroup(this.previewLinesGroup);
    this.clearGroup(this.queuedAbilityGroup);
    this.clearGroup(this.repairFieldGroup);
    this.clearGroup(this.abilityAimGroup);
    this.clearGroup(this.telegraphGroup);
    this.clearGroup(this.beamGroup);
    this.clearGroup(this.shockwaveGroup);

    this.overlayEl.innerHTML = '';
    this.unitTagEls.clear();
    this.popupEls.clear();

    for (const unit of this.sim.units) {
      const vis = buildUnitVisual(unit, this.textures);
      vis.root.position.set(unit.x, 0, unit.z);
      vis.root.rotation.y = unit.facing;
      this.scene.add(vis.root);
      this.unitVisuals.set(unit.id, vis);

      // Minimalist clean world tag (name + thin HP bar + Pause-only preview slot!)
      const tag = document.createElement('div');
      tag.className = `unit-tag ${unit.faction} ${unit.role}`;
      tag.innerHTML = `
        <div class="unit-name">${unit.faction === 'ally' ? unit.pilotName : unit.name}</div>
        <div class="unit-hp-track"><div class="unit-hp-fill" style="width:100%"></div></div>
        <div class="unit-preview-slot"></div>
      `;
      this.overlayEl.appendChild(tag);
      this.unitTagEls.set(unit.id, tag);
    }
    this.refreshOrderPaths();
  }

  private buildSquadDeck(): void {
    this.squadDeckEl.innerHTML = '';
    this.cardEls.clear();
    this.sim.getAllies().forEach((ally, idx) => {
      const card = document.createElement('div');
      card.className = 'squad-card';
      card.dataset.unitId = ally.id;
      card.dataset.testid = `squad-card-${ally.id}`;
      card.style.setProperty('--card-accent', ally.accentHex);

      const roleBadge =
        ally.role === 'striker' ? 'ATK' : ally.role === 'guardian' ? 'DEF' : ally.role === 'ranged' ? 'RNG' : 'SUP';
      const roleIcon = roleIconUrl(ally.role as AllyRole);
      const skillIcon = ally.ability ? skillIconUrl(ally.ability.id) : '';
      card.innerHTML = `
        <div class="card-portrait-frame">
          <img data-role="portrait" src="${ally.portraitUrl}" alt="${ally.pilotName}" />
          <span class="card-hotkey">${idx + 1}</span>
        </div>
        <div class="card-info">
          <div class="card-top">
            <span class="card-pilot">${ally.pilotName}</span>
            <span class="card-role-badge" data-role="role-badge" title="${ally.role.toUpperCase()} · ${ally.name}">
              <img class="role-badge-icon" data-role="role-icon" src="${roleIcon}" alt="" aria-hidden="true" />
              ${roleBadge}
            </span>
            <span class="card-status" data-role="status"></span>
          </div>
          <div class="bar-row">
            <div class="bar-track"><div class="bar-fill hp" data-role="hp-fill" style="width:100%"></div></div>
            <span class="bar-num" data-role="hp-num">${ally.hp}/${ally.maxHp}</span>
          </div>
          <button type="button" class="ability-btn ready" data-role="ab-btn" data-testid="ab-btn-${ally.id}">
            ${skillIcon ? `<img class="ab-skill-icon" data-role="ab-skill-icon" src="${skillIcon}" alt="" aria-hidden="true" />` : ''}
            <span class="ab-label" data-role="ab-label">[Q] ${ally.ability?.name ?? ''}</span>
          </button>
        </div>
      `;

      card.addEventListener('click', (ev) => {
        const target = ev.target as HTMLElement;
        this.audio.unlock();
        if (target.closest('[data-role="ab-btn"]')) {
          ev.stopPropagation();
          if (this.sim.phase === 'live') this.enterPause();
          if (this.sim.beginAbilityTargeting(ally.id)) {
            this.audio.playOrderConfirm();
          }
          this.syncPhaseUI();
          return;
        }
        const picked = this.sim.selectUnit(ally.id);
        if (picked) {
          if (this.sim.phase === 'live') this.enterPause();
          this.audio.playOrderConfirm();
          this.syncPhaseUI();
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
      this.audioBtnEl.textContent = this.audio.toggle() ? 'SFX' : 'MUTE';
    });

    this.bgmBtnEl?.addEventListener('click', () => {
      this.audio.unlock();
      if (this.bgmBtnEl) this.bgmBtnEl.textContent = this.audio.toggleBgm() ? 'BGM' : 'BGM OFF';
    });

    // First-gesture unlock anywhere (briefing modal, HUD, canvas) so the
    // requested BGM starts cleanly right after user interaction.
    window.addEventListener('pointerdown', () => this.audio.unlock());

    window.addEventListener('keydown', (e) => {
      this.audio.unlock();
      const key = e.key.toLowerCase();
      this.keys.add(key);

      if (e.code === 'Space' || e.code === 'Tab') {
        e.preventDefault();
        this.audio.unlock();
        if (this.sim.phase === 'briefing') this.deployMission();
        else if (this.sim.phase === 'live') this.enterPause();
        else if (this.sim.phase === 'paused') this.resumeLive();
      } else if (e.code === 'Escape') {
        if (this.sim.targetingAbilityForUnitId) {
          this.sim.cancelAbilityTargeting();
          this.syncPhaseUI();
        }
      } else if (key === '1' || key === '2' || key === '3' || key === '4') {
        const chosen = this.sim.getAllies()[Number(key) - 1];
        if (chosen && chosen.alive) {
          this.audio.unlock();
          this.sim.selectUnit(chosen.id);
          if (this.sim.phase === 'live') this.enterPause();
          this.audio.playOrderConfirm();
          this.syncPhaseUI();
        }
      } else if (key === 'q') {
        if (this.sim.selectedUnitId && (this.sim.phase === 'live' || this.sim.phase === 'paused')) {
          this.audio.unlock();
          if (this.sim.phase === 'live') this.enterPause();
          if (this.sim.beginAbilityTargeting(this.sim.selectedUnitId)) {
            this.audio.playOrderConfirm();
          }
          this.syncPhaseUI();
        }
      } else if (key === 'r' && this.sim.phase !== 'briefing') {
        this.restartMission();
      } else if (key === 'm') {
        this.audioBtnEl.textContent = this.audio.toggle() ? 'SFX' : 'MUTE';
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.key.toLowerCase());
    });

    const canvas = this.renderer.domElement;
    canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (this.sim.targetingAbilityForUnitId) {
        this.sim.cancelAbilityTargeting();
        this.syncPhaseUI();
      }
    });

    canvas.addEventListener('pointerdown', (e) => {
      if (this.sim.phase !== 'live' && this.sim.phase !== 'paused') return;
      this.audio.unlock();

      if (e.button === 1 || e.button === 2) {
        if (this.sim.targetingAbilityForUnitId) {
          this.sim.cancelAbilityTargeting();
          this.syncPhaseUI();
          return;
        }
        this.isPanningCamera = true;
        this.panLastScreen = { x: e.clientX, y: e.clientY };
        return;
      }
      if (e.button !== 0) return;

      // 1. Ability Targeting Mode!
      if (this.sim.targetingAbilityForUnitId) {
        const casterId = this.sim.targetingAbilityForUnitId;
        const hitUnit = this.pickUnit(e.clientX, e.clientY);
        const groundPt = this.pickGround(e.clientX, e.clientY);
        const targetX = hitUnit ? hitUnit.x : groundPt?.x ?? 0;
        const targetZ = hitUnit ? hitUnit.z : groundPt?.z ?? 0;
        const targetEnemyId = hitUnit && hitUnit.faction === 'enemy' ? hitUnit.id : null;
        if (this.sim.queueOrCastAbility(casterId, targetX, targetZ, targetEnemyId)) {
          this.audio.playOrderConfirm();
          this.refreshOrderPaths();
          this.syncPhaseUI();
        }
        return;
      }

      // 2. Clicking an ally selects them (and auto-pauses if live!) + starts drag-order
      const hitUnit = this.pickUnit(e.clientX, e.clientY);
      if (hitUnit && hitUnit.faction === 'ally' && hitUnit.alive) {
        this.sim.selectUnit(hitUnit.id);
        if (this.sim.phase === 'live') this.enterPause();
        this.isDraggingOrder = true;
        this.dragUnitId = hitUnit.id;
        this.dragStartScreen = { x: e.clientX, y: e.clientY };
        this.audio.playOrderConfirm();
        this.syncPhaseUI();
        return;
      }

      // 3. Clicking an enemy sets Focus Target for selected ally
      if (hitUnit && hitUnit.faction === 'enemy' && hitUnit.alive && this.sim.selectedUnitId) {
        this.sim.issueFocusOrder(this.sim.selectedUnitId, hitUnit.id);
        this.audio.playOrderConfirm();
        this.refreshOrderPaths();
        this.syncPhaseUI();
        return;
      }

      // 4. Clicking/dragging ground sets Move order for selected ally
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
        this.camTargetFocus.x = THREE.MathUtils.clamp(this.camTargetFocus.x - dx * 0.04, -11, 11);
        this.camTargetFocus.z = THREE.MathUtils.clamp(this.camTargetFocus.z - dy * 0.04, -8, 8);
        return;
      }

      const groundPt = this.pickGround(e.clientX, e.clientY);
      this.hoverWorldPt = groundPt;
      if (groundPt) {
        const snap = this.sim.findSnapCoverSpot(groundPt.x, groundPt.z, 2.2);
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
      if (hitUnit && hitUnit.id === unitId && movedPx < 14) return;

      if (hitUnit && hitUnit.faction === 'enemy' && hitUnit.alive) {
        this.sim.issueFocusOrder(unitId, hitUnit.id);
        this.audio.playOrderConfirm();
        this.refreshOrderPaths();
        this.syncPhaseUI();
        return;
      }

      const groundPt = this.pickGround(e.clientX, e.clientY);
      if (groundPt) {
        this.sim.issueMoveOrder(unitId, groundPt.x, groundPt.z);
        this.audio.playOrderConfirm();
        this.refreshOrderPaths();
        this.syncPhaseUI();
      }
    });

    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.camTargetZoom = THREE.MathUtils.clamp(this.camTargetZoom + e.deltaY * 0.015, 16, 32);
      },
      { passive: false }
    );
  }

  public deployMission(): void {
    this.audio.unlock();
    this.briefingModalEl.classList.add('hidden');
    this.outcomeModalEl.classList.add('hidden');
    this.sim.setPhase('live');
    this.audio.setMusicState('battle');
    this.audio.setPausedMode(false);
    this.syncPhaseUI();
    const kurumi = this.sim.getUnit('ally_kurumi');
    if (kurumi) {
      this.sim.emitRadio(
        kurumi,
        'Goliath ahead on Minato Avenue! Watch for its red Siege Corridor — hit SPACE to coordinate!',
        true
      );
    }
  }

  public restartMission(): void {
    this.audio.unlock();
    this.briefingModalEl.classList.add('hidden');
    this.outcomeModalEl.classList.add('hidden');
    this.sim.reset('live');
    this.rebuildVisuals();
    this.buildSquadDeck();
    this.audio.setMusicState('battle');
    this.audio.setPausedMode(false);
    this.syncPhaseUI();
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
    this.clearGroup(this.previewLinesGroup);
    this.clearGroup(this.abilityAimGroup);
    this.activePreviews.clear();
    this.syncPhaseUI();
  }

  private syncPhaseUI(): void {
    const isPaused = this.sim.phase === 'paused';
    this.pauseFrameEl.classList.toggle('active', isPaused);
    this.battlefield.pauseGrid.visible = isPaused;
    this.phasePillEl.classList.toggle('paused', isPaused);
    this.phasePillEl.classList.toggle('live', !isPaused);

    if (isPaused) {
      this.phaseLabelEl.textContent = 'TACTICAL PAUSE — EXECUTE';
      const aimUnit = this.sim.getUnit(this.sim.targetingAbilityForUnitId);
      const selUnit = this.sim.getUnit(this.sim.selectedUnitId);
      this.contextHintEl.classList.remove('hidden');
      if (aimUnit && aimUnit.ability) {
        this.contextHintEl.classList.add('aiming');
        this.contextHintEl.textContent = `AIMING ${aimUnit.ability.name} (${aimUnit.pilotName}) · CLICK TARGET · [ESC] CANCEL`;
      } else if (selUnit) {
        this.contextHintEl.classList.remove('aiming');
        this.contextHintEl.textContent = `${selUnit.pilotName} SELECTED · CLICK/DRAG GROUND TO MOVE · [Q] ${selUnit.ability?.name ?? ''} · [SPACE] EXECUTE`;
      }
    } else {
      this.phaseLabelEl.textContent = 'LIVE COMBAT';
      this.contextHintEl.classList.add('hidden');
    }
    this.updateSquadDeckUI();
  }

  private updateDragPreview(groundPt: Vec2): void {
    if (!this.dragUnitId) return;
    const unit = this.sim.getUnit(this.dragUnitId);
    if (!unit || !unit.alive) return;
    const snap = this.sim.findSnapCoverSpot(groundPt.x, groundPt.z, 2.2);
    const goal = snap ? { x: snap.x, z: snap.z } : groundPt;
    const wps = this.sim.computeWaypoints({ x: unit.x, z: unit.z }, goal, unit.radius);
    this.previewPath = buildOrUpdateTacticalPath(
      this.previewPath,
      this.scene,
      { x: unit.x, z: unit.z },
      wps,
      snap ? 0x44f2a8 : 0x4fe6ff,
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
      const spd = 2.4 + Math.random() * 5.6;
      this.fxBursts.push({
        mesh,
        vx: Math.cos(ang) * spd,
        vy: 1.8 + Math.random() * 4.8,
        vz: Math.sin(ang) * spd,
        age: 0,
        maxAge: 0.25 + Math.random() * 0.28,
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

  private triggerCutIn(ev: CutInEvent): void {
    this.actionPortraitTimers.set(ev.unitId, 1.9);
    this.cutinImgEl.src = ev.portraitUrl;
    this.cutinPilotEl.textContent = ev.pilotName;
    this.cutinCallsignEl.textContent = ev.callsign;
    this.cutinSkillEl.textContent = ev.skillLabel;
    this.cutinSubEl.textContent = ev.subLabel;
    this.cutinEl.style.setProperty('--cutin-accent', ev.accentHex);

    this.cutinEl.classList.remove('hidden');
    this.cutinEl.classList.remove('play');
    void this.cutinEl.offsetWidth;
    this.cutinEl.classList.add('play');

    if (this.cutinTimeoutId !== null) window.clearTimeout(this.cutinTimeoutId);
    this.cutinTimeoutId = window.setTimeout(() => {
      this.cutinEl.classList.add('hidden');
      this.cutinEl.classList.remove('play');
      this.cutinTimeoutId = null;
    }, 1250);
  }

  private showOutcomeModal(phase: 'victory' | 'defeat'): void {
    // Victory plays the fanfare (unmuffled); defeat fades BGM out and
    // keeps the muffled pause filter for the outcome screen.
    this.audio.setMusicState(phase === 'victory' ? 'victory' : 'none');
    this.audio.setPausedMode(phase !== 'victory');
    this.outcomeModalEl.classList.remove('hidden');
    const m = this.sim.metrics;
    const rank = phase === 'victory' ? this.sim.computeRank() : 'C';
    this.outcomeRankEl.textContent = rank;
    if (phase === 'victory') {
      this.outcomeEyebrowEl.textContent = 'SECTOR 07 // INTERCEPT COMPLETE';
      this.outcomeTitleEl.innerHTML = 'MINATO <span>SECURED</span>';
      this.outcomeSummaryEl.textContent =
        rank === 'S'
          ? 'Flawless tactical execution — clean interrupts, core shatters, and zero casualties!'
          : 'Hostiles cleared from Minato Avenue. Chain Booster Dash core shatters and Intercept Rails for an S-Rank!';
    } else {
      this.outcomeEyebrowEl.textContent = 'SECTOR 07 // SQUAD DISABLED';
      this.outcomeTitleEl.innerHTML = 'LINE <span>BREACHED</span>';
      this.outcomeSummaryEl.textContent =
        'Pause whenever red telegraphs appear — shatter Goliath from behind with Ren, interrupt Mantis, or block Sniper beams with Kurumi!';
    }
    this.outcomePilotsEl.innerHTML = this.sim
      .getAllies()
      .map(
        (ally) => `
      <div class="outcome-pilot-chip ${ally.alive ? '' : 'down'}" style="--pilot-accent:${ally.accentHex}">
        <img src="${phase === 'victory' && ally.alive ? ally.portraitUrl : ally.actionPortraitUrl}" alt="${ally.pilotName}" />
        <span>${ally.pilotName}</span>
      </div>`
      )
      .join('');
    this.outcomeStatsEl.innerHTML = `
      <div class="stat-box"><div class="stat-val">${m.coreShatters}</div><div class="stat-lbl">CORE SHATTERS</div></div>
      <div class="stat-box"><div class="stat-val">${m.interrupts}</div><div class="stat-lbl">INTERRUPTS</div></div>
      <div class="stat-box"><div class="stat-val">${m.telegraphsDodged}</div><div class="stat-lbl">DODGED/BLOCKED</div></div>
      <div class="stat-box"><div class="stat-val">${m.elapsedSec.toFixed(1)}s</div><div class="stat-lbl">TIME</div></div>
    `;
  }

  private updateSquadDeckUI(): void {
    for (const ally of this.sim.getAllies()) {
      const card = this.cardEls.get(ally.id);
      if (!card) continue;
      card.classList.toggle('selected', ally.id === this.sim.selectedUnitId);
      card.classList.toggle('down', !ally.alive);
      card.classList.toggle('hit', ally.hitFlash > 0.15);

      const actionTimer = this.actionPortraitTimers.get(ally.id) ?? 0;
      const useAction = actionTimer > 0 || ally.dashTimer > 0 || ally.aegisWallTimer > 3.6;
      card.classList.toggle('surge', useAction);
      const portraitImg = card.querySelector('[data-role="portrait"]') as HTMLImageElement | null;
      if (portraitImg) {
        const desiredSrc = useAction ? ally.actionPortraitUrl : ally.portraitUrl;
        if (portraitImg.getAttribute('src') !== desiredSrc) {
          portraitImg.setAttribute('src', desiredSrc);
        }
      }

      const hpPct = Math.max(0, (ally.hp / ally.maxHp) * 100);
      const hpFill = card.querySelector('[data-role="hp-fill"]') as HTMLElement;
      hpFill.style.width = `${hpPct}%`;
      hpFill.classList.toggle('low', hpPct < 35);
      (card.querySelector('[data-role="hp-num"]') as HTMLElement).textContent = `${Math.round(ally.hp)}/${ally.maxHp}`;

      const statusEl = card.querySelector('[data-role="status"]') as HTMLElement;
      if (!ally.alive) statusEl.textContent = 'DOWN';
      else if (ally.aegisWallTimer > 0) statusEl.textContent = 'AEGIS WALL';
      else if (ally.order.queuedAbility) statusEl.textContent = 'QUEUED';
      else if (ally.inCover) statusEl.textContent = ally.coverType === 'high' ? 'HIGH COVER' : 'COVER';
      else statusEl.textContent = '';

      const abBtn = card.querySelector('[data-role="ab-btn"]') as HTMLButtonElement;
      if (ally.ability) {
        const isAiming = this.sim.targetingAbilityForUnitId === ally.id;
        const isQueued = ally.order.queuedAbility !== null;
        const ready = ally.alive && ally.abilityCooldown <= 0;
        abBtn.className = 'ability-btn';
        if (isAiming) {
          abBtn.classList.add('aiming');
        } else if (isQueued) {
          abBtn.classList.add('queued');
        } else if (ready) {
          abBtn.classList.add('ready');
        }
        // Update only the label span so the skill <img> is never wiped per frame.
        const abLabel = card.querySelector('[data-role="ab-label"]') as HTMLElement | null;
        if (abLabel) {
          abLabel.textContent = isAiming
            ? `AIMING ${ally.ability.name}...`
            : isQueued
              ? `QUEUED · ${ally.ability.name}`
              : ready
                ? `[Q] ${ally.ability.name}`
                : `${ally.ability.name} (${ally.abilityCooldown.toFixed(1)}s)`;
        }
      }
    }

    const aliveEnemies = this.sim.getEnemies().filter((e) => e.alive).length;
    this.hostilesCountEl.textContent = `${aliveEnemies}`;
  }

  private loop = (): void => {
    this.rafId = requestAnimationFrame(this.loop);
    const now = performance.now();
    const rawDt = Math.min((now - this.lastTime) / 1000, 0.05);
    this.lastTime = now;

    // Camera WASD panning
    const panSpd = 13 * rawDt;
    if (this.keys.has('w') || this.keys.has('arrowup')) this.camTargetFocus.z -= panSpd;
    if (this.keys.has('s') || this.keys.has('arrowdown')) this.camTargetFocus.z += panSpd;
    if (this.keys.has('a') || this.keys.has('arrowleft')) this.camTargetFocus.x -= panSpd;
    if (this.keys.has('d') || this.keys.has('arrowright')) this.camTargetFocus.x += panSpd;
    this.camTargetFocus.x = THREE.MathUtils.clamp(this.camTargetFocus.x, -11, 11);
    this.camTargetFocus.z = THREE.MathUtils.clamp(this.camTargetFocus.z, -8, 8);

    // Visceral impact hitstop (brief 45–70ms freeze on Core Shatter / Interrupt / Kill!)
    let simDt = rawDt;
    if (this.hitstopTimer > 0) {
      this.hitstopTimer = Math.max(0, this.hitstopTimer - rawDt);
      simDt = 0;
    }

    this.sim.step(simDt);

    if (this.radioTimer > 0) {
      this.radioTimer -= rawDt;
      if (this.radioTimer <= 0) this.radioBoxEl.classList.add('hidden');
    }
    for (const [uid, t] of this.actionPortraitTimers.entries()) {
      if (t <= rawDt) this.actionPortraitTimers.delete(uid);
      else this.actionPortraitTimers.set(uid, t - rawDt);
    }

    this.syncVisuals(rawDt, now / 1000);
    this.updateCamera(rawDt);
    this.renderer.render(this.scene, this.camera);
    this.updateWorldOverlays();

    this.uiThrottle += rawDt;
    if (this.uiThrottle > 0.08) {
      this.uiThrottle = 0;
      this.updateSquadDeckUI();
    }
  };

  private updateCamera(dt: number): void {
    const isPaused = this.sim.phase === 'paused';
    const desiredZoom = isPaused ? Math.max(this.camTargetZoom, 24.5) : this.camTargetZoom;
    this.camZoom += (desiredZoom - this.camZoom) * Math.min(1, dt * 6.5);
    this.camFocus.lerp(this.camTargetFocus, Math.min(1, dt * 7.5));

    const tCam = Math.min(1, dt * 6.8);
    this.camPitch += ((isPaused ? 0.84 : 0.445) - this.camPitch) * tCam;
    this.camDist += ((isPaused ? 0.72 : 0.97) - this.camDist) * tCam;
    this.camLookY += ((isPaused ? 0.4 : 2.25) - this.camLookY) * tCam;
    this.camLookZ += ((isPaused ? -1.2 : -3.4) - this.camLookZ) * tCam;

    this.camShake = Math.max(0, this.camShake - dt * 2.5);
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

    // Subtle Cover Spot Markers (ONLY during Pause or Drag!)
    const activeSpotIds = new Set(this.sim.coverSpots.map((s) => s.id));
    for (const [id, mesh] of this.battlefield.coverSpotMarkers.entries()) {
      const mat = mesh.material as THREE.MeshBasicMaterial;
      if (!activeSpotIds.has(id)) {
        mat.opacity = 0;
        continue;
      }
      const isHovered = this.hoverCoverSpotId === id;
      const targetOp = isHovered ? 0.95 : isPaused || this.isDraggingOrder ? 0.36 : 0;
      mat.opacity += (targetOp - mat.opacity) * Math.min(1, dt * 10);
      mesh.scale.setScalar(isHovered ? 1.3 : 1.0);
    }

    // Sync unit meshes
    for (const unit of this.sim.units) {
      const vis = this.unitVisuals.get(unit.id);
      if (!vis) continue;
      vis.root.visible = unit.alive;
      if (!unit.alive) continue;

      vis.root.position.set(unit.x, 0, unit.z);
      vis.root.rotation.y = unit.facing;

      if (unit.role === 'weaver') {
        vis.body.position.y = vis.restBodyY + Math.sin(elapsed * 3.5 + unit.walkPhase) * 0.22;
        vis.body.rotation.y = elapsed * 1.4;
      } else {
        const speed = Math.hypot(unit.vx, unit.vz);
        const legSwing = speed > 0.35 ? Math.sin(unit.walkPhase) * 0.48 : 0;
        vis.leftLeg.rotation.x = legSwing;
        vis.rightLeg.rotation.x = -legSwing;
        vis.body.position.y = vis.restBodyY + (unit.stunTimer > 0 ? -0.14 : 0);
        vis.body.rotation.x = unit.dashTimer > 0 ? 0.32 : unit.stunTimer > 0 ? 0.18 : speed > 0.5 ? 0.08 : 0;
      }

      // Recoil only: never overwrite the authored rest Z (GLB or fallback).
      vis.weaponPivot.position.z = vis.restWeaponZ - unit.recoil * 0.22;

      if (vis.thrusterFlame) {
        const boost = unit.dashTimer > 0 ? 2.4 : Math.hypot(unit.vx, unit.vz) > 0.5 ? 1.1 : 0.25;
        vis.thrusterFlame.scale.set(boost, boost, boost);
      }

      // Goliath frontal shield wall vanishes cleanly when shattered!
      if (vis.shieldWall) {
        vis.shieldWall.visible = unit.shieldDownTimer <= 0;
        (vis.shieldWall.material as THREE.MeshBasicMaterial).opacity = isPaused ? 0.5 : 0.34 + Math.sin(elapsed * 5) * 0.06;
      }
      if (vis.rearCore) {
        const pulse = 1.0 + Math.sin(elapsed * 7) * 0.14;
        vis.rearCore.scale.setScalar(pulse);
        vis.rearCore.rotation.y = elapsed * 2.5;
      }
      if (vis.flankZone) {
        vis.flankZone.visible = unit.shieldDownTimer <= 0;
        (vis.flankZone.material as THREE.MeshBasicMaterial).opacity = isPaused ? 0.52 : 0.18;
      }
      // Sora's deployable Team Aegis Wall!
      if (vis.aegisTeamWall) {
        vis.aegisTeamWall.visible = unit.aegisWallTimer > 0;
        (vis.aegisTeamWall.material as THREE.MeshBasicMaterial).opacity = 0.36 + Math.sin(elapsed * 8) * 0.08;
      }

      // Spinning stun halo
      vis.stunHalo.visible = unit.stunTimer > 0;
      if (vis.stunHalo.visible) vis.stunHalo.rotation.z = elapsed * 5.0;

      // Selection ring
      const isSelected = unit.id === this.sim.selectedUnitId;
      vis.selectionRing.rotation.z += dt * (isSelected ? 2.6 : 0.7);
      (vis.selectionRing.material as THREE.MeshBasicMaterial).opacity =
        isSelected ? 0.92 : isPaused && unit.faction === 'ally' ? 0.52 : 0.28;
      vis.selectionRing.scale.setScalar(isSelected ? 1.18 : 1.0);

      // Subtle green cover ring
      (vis.coverAura.material as THREE.MeshBasicMaterial).opacity = unit.inCover ? 0.55 : 0;

      // Crisp hit flash (keeps low-poly pixel armor texture clearly readable!)
      for (let i = 0; i < vis.hitMeshes.length; i++) {
        const mat = vis.hitMeshes[i].material as THREE.MeshStandardMaterial;
        if (mat.emissive) {
          if (unit.hitFlash > 0.05) {
            mat.emissive.setHex(unit.faction === 'ally' ? 0x6beeff : 0xffb347);
            mat.emissiveIntensity = unit.hitFlash * 0.36;
          } else {
            mat.emissive.copy(vis.originalEmissives[i]);
            // Restore the authored glow exactly; exposed pulse only boosts it.
            const restIntensity = vis.originalEmissiveIntensities[i] ?? 0;
            mat.emissiveIntensity = unit.exposedTimer > 0 ? Math.max(restIntensity, 0.42) : restIntensity;
          }
        }
      }
    }

    // Animate marching dotted paths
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
    if (this.previewPath) animateTacticalPath(this.previewPath, dt, true);

    // 1. Rebuild Enemy 3D Telegraphs (clean, crystal-clear danger zones!)
    this.clearGroup(this.telegraphGroup);
    for (const tg of this.sim.getActiveTelegraphs()) {
      this.telegraphGroup.add(buildTelegraphGroup(tg));
    }

    // 2. Rebuild Queued Ally Ability Indicators (so your whole coordinated plan is visible while paused!)
    this.clearGroup(this.queuedAbilityGroup);
    for (const ally of this.sim.getAllies()) {
      const q = ally.order.queuedAbility;
      if (!ally.alive || !q || !ally.ability) continue;
      const col =
        q.specId === 'booster_dash' ? 0xffb347 : q.specId === 'grace_bloom' ? 0xcdb4ff : 0x4fe6ff;
      // Line from ally to queued ability target
      const lineGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(ally.x, 0.28, ally.z),
        new THREE.Vector3(q.targetX, 0.28, q.targetZ),
      ]);
      this.queuedAbilityGroup.add(
        new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.92 }))
      );
      const r =
        q.specId === 'starfall_emp' || q.specId === 'grace_bloom' ? ally.ability.radius : 1.1;
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(r - 0.16, r, 24),
        new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide, transparent: true, opacity: 0.9 })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(q.targetX, 0.13, q.targetZ);
      this.queuedAbilityGroup.add(ring);
    }

    // 2b. Active Grace Bloom repair fields (lavender ground rings, fading with remaining time)
    this.clearGroup(this.repairFieldGroup);
    for (const field of this.sim.repairFields) {
      const fade = Math.max(0.25, field.remaining / field.duration);
      // Crisp outer ring + soft lavender fill disc so the heal zone reads on daytime asphalt.
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(field.radius - 0.18, field.radius, 32),
        new THREE.MeshBasicMaterial({ color: 0xcdb4ff, side: THREE.DoubleSide, transparent: true, opacity: 0.78 * fade })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(field.x, 0.14, field.z);
      this.repairFieldGroup.add(ring);
      const fill = new THREE.Mesh(
        new THREE.CircleGeometry(field.radius, 28),
        new THREE.MeshBasicMaterial({ color: 0xcdb4ff, side: THREE.DoubleSide, transparent: true, opacity: 0.14 * fade })
      );
      fill.rotation.x = -Math.PI / 2;
      fill.position.set(field.x, 0.12, field.z);
      this.repairFieldGroup.add(fill);
    }

    // 3. Ability Aiming Reticle OR Live Tactical Firing Preview Lines while Paused!
    this.clearGroup(this.abilityAimGroup);
    this.clearGroup(this.previewLinesGroup);
    this.activePreviews.clear();

    const aimUnit = this.sim.getUnit(this.sim.targetingAbilityForUnitId);
    if (aimUnit && aimUnit.alive && aimUnit.ability && this.hoverWorldPt) {
      const spec = aimUnit.ability;
      const dx = this.hoverWorldPt.x - aimUnit.x;
      const dz = this.hoverWorldPt.z - aimUnit.z;
      const d = Math.hypot(dx, dz);
      const tx = d > spec.range ? aimUnit.x + (dx / d) * spec.range : this.hoverWorldPt.x;
      const tz = d > spec.range ? aimUnit.z + (dz / d) * spec.range : this.hoverWorldPt.z;

      const rad = spec.id === 'starfall_emp' || spec.id === 'grace_bloom' ? spec.radius : 1.2;
      const aimColor = spec.id === 'grace_bloom' ? 0xcdb4ff : 0xffc64b;
      const aimRing = new THREE.Mesh(
        new THREE.RingGeometry(rad - 0.18, rad, 28),
        new THREE.MeshBasicMaterial({ color: aimColor, side: THREE.DoubleSide, transparent: true, opacity: 0.92 })
      );
      aimRing.rotation.x = -Math.PI / 2;
      aimRing.position.set(tx, 0.15, tz);
      this.abilityAimGroup.add(aimRing);

      const aimFill = new THREE.Mesh(
        new THREE.CircleGeometry(rad, 24),
        new THREE.MeshBasicMaterial({ color: aimColor, side: THREE.DoubleSide, transparent: true, opacity: 0.18 })
      );
      aimFill.rotation.x = -Math.PI / 2;
      aimFill.position.set(tx, 0.13, tz);
      this.abilityAimGroup.add(aimFill);

      const aimLine = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(aimUnit.x, 0.35, aimUnit.z),
          new THREE.Vector3(tx, 0.35, tz),
        ]),
        new THREE.LineBasicMaterial({ color: aimColor, transparent: true, opacity: 0.85 })
      );
      this.abilityAimGroup.add(aimLine);
    } else if (isPaused && selectedAlly && selectedAlly.alive) {
      // Live firing preview from hovered spot (or queued destination, or current spot)
      let previewOrigin: Vec2 = selectedAlly.order.moveTarget || { x: selectedAlly.x, z: selectedAlly.z };
      if (this.hoverWorldPt) {
        const snap = this.sim.findSnapCoverSpot(this.hoverWorldPt.x, this.hoverWorldPt.z, 2.2);
        previewOrigin = snap ? { x: snap.x, z: snap.z } : this.hoverWorldPt;
      }
      const assessments = this.sim.evaluatePositionPreviews(selectedAlly, previewOrigin.x, previewOrigin.z);
      for (const a of assessments) {
        this.activePreviews.set(a.enemyId, a);
        const enemy = this.sim.getUnit(a.enemyId);
        if (!enemy || !a.inRange) continue;
        const lineCol =
          a.outcome === 'backstab'
            ? 0xffd24c
            : a.outcome === 'arc_bypass' || a.outcome === 'clear'
              ? 0x4fe6ff
              : a.outcome === 'ricochet'
                ? 0xff3f9b
                : 0x5c6882;
        const lineGeo = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(previewOrigin.x, 0.45, previewOrigin.z),
          new THREE.Vector3(enemy.x, 1.3, enemy.z),
        ]);
        this.previewLinesGroup.add(
          new THREE.Line(
            lineGeo,
            new THREE.LineBasicMaterial({
              color: lineCol,
              transparent: true,
              opacity: a.outcome === 'blocked_los' ? 0.25 : 0.72,
            })
          )
        );
      }
    }

    // 4. Lingering Beam Flashes (Sora's Railgun, Goliath's Siege Beam, Sniper Shots!)
    this.clearGroup(this.beamGroup);
    for (const bm of this.sim.beams) {
      const t = Math.max(0, 1 - bm.age / bm.maxAge);
      const len = Math.hypot(bm.x2 - bm.x1, bm.y2 - bm.y1, bm.z2 - bm.z1);
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(bm.width * t, bm.width * t, len),
        new THREE.MeshBasicMaterial({ color: bm.color, transparent: true, opacity: t })
      );
      mesh.position.set((bm.x1 + bm.x2) * 0.5, (bm.y1 + bm.y2) * 0.5, (bm.z1 + bm.z2) * 0.5);
      mesh.lookAt(bm.x2, bm.y2, bm.z2);
      this.beamGroup.add(mesh);
    }

    // 5. Shockwave Rings (EMP, Core Shatter, Explosions, Booster Dash!)
    this.clearGroup(this.shockwaveGroup);
    for (const sw of this.sim.shockwaves) {
      const u = Math.min(1, sw.age / sw.maxAge);
      const r = Math.max(0.25, sw.maxRadius * (0.25 + 0.75 * u));
      const mesh = new THREE.Mesh(
        new THREE.RingGeometry(Math.max(0.05, r - 0.35 * (1 - u)), r, 24),
        new THREE.MeshBasicMaterial({
          color: sw.color,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: (1 - u) * 0.9,
        })
      );
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(sw.x, sw.y, sw.z);
      this.shockwaveGroup.add(mesh);
    }

    // 6. Sync Projectiles
    const activeProjIds = new Set<string>();
    for (const p of this.sim.projectiles) {
      activeProjIds.add(p.id);
      let mesh = this.projectileMeshes.get(p.id);
      if (!mesh) {
        const isArc = p.kind === 'mortar' || p.kind === 'emp_starfall';
        const geo =
          p.kind === 'crescent'
            ? new THREE.TorusGeometry(0.3, 0.09, 6, 12, Math.PI * 1.4)
            : isArc
              ? new THREE.OctahedronGeometry(0.28, 0)
              : new THREE.BoxGeometry(0.18, 0.18, 0.95);
        mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: p.color }));
        this.scene.add(mesh);
        this.projectileMeshes.set(p.id, mesh);
      }
      const prev = mesh.position.clone();
      mesh.position.set(p.x, p.y, p.z);
      if (prev.distanceToSquared(mesh.position) > 0.0001) {
        mesh.lookAt(p.x + (p.x - prev.x), p.y + (p.y - prev.y), p.z + (p.z - prev.z));
      }
      if ((p.kind === 'mortar' || p.kind === 'emp_starfall') && this.sim.phase === 'live' && Math.random() < 0.5) {
        this.spawnBurst(p.x, p.y, p.z, p.color, 1, 0.16);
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

    // 7. Burst FX particles
    const fxDt = this.sim.phase === 'live' && this.hitstopTimer <= 0 ? dt : 0;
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

    // Gliding Tokyo elevated commuter train (freezes smoothly during Tactical Pause!)
    if (!isPaused && this.hitstopTimer <= 0) {
      this.battlefield.elevatedTrain.position.x += dt * 7.4;
      if (this.battlefield.elevatedTrain.position.x > 74) {
        this.battlefield.elevatedTrain.position.x = -74;
      }
    }

    // Gentle sunlit breeze carrying sakura petals & pollen motes across the avenue
    const dustAttr = this.battlefield.dustParticles.geometry.attributes.position as THREE.BufferAttribute;
    const dustDt = isPaused ? dt * 0.12 : dt;
    for (let i = 0; i < dustAttr.count; i++) {
      let x = dustAttr.getX(i) + dustDt * 0.85;
      let y = dustAttr.getY(i) - dustDt * 0.28;
      if (x > 24) x = -24;
      if (y < 0.4) y = 9.5;
      dustAttr.setX(i, x);
      dustAttr.setY(i, y);
    }
    dustAttr.needsUpdate = true;
  }

  private worldToScreen(x: number, y: number, z: number): { x: number; y: number; visible: boolean } {
    const v = new THREE.Vector3(x, y, z).project(this.camera);
    return {
      x: (v.x * 0.5 + 0.5) * window.innerWidth,
      y: (-v.y * 0.5 + 0.5) * window.innerHeight,
      visible: v.z >= -1 && v.z <= 1,
    };
  }

  private updateWorldOverlays(): void {
    const isPaused = this.sim.phase === 'paused';

    for (const unit of this.sim.units) {
      const tag = this.unitTagEls.get(unit.id);
      if (!tag) continue;
      if (!unit.alive) {
        tag.style.display = 'none';
        continue;
      }

      const topY = unit.role === 'goliath' ? 3.25 : unit.role === 'weaver' ? 3.15 : 2.55;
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

      // Show crisp tactical callout ONLY when Stunned OR during Pause Preview! (Zero Live clutter!)
      const slot = tag.querySelector('.unit-preview-slot') as HTMLElement;
      if (unit.stunTimer > 0) {
        slot.innerHTML = `<span class="preview-pill stunned">STUNNED ${unit.stunTimer.toFixed(1)}s</span>`;
      } else if (isPaused && unit.faction === 'enemy') {
        const pv = this.activePreviews.get(unit.id);
        if (pv && pv.inRange) {
          slot.innerHTML = `<span class="preview-pill ${pv.outcome}">${pv.label}</span>`;
        } else {
          slot.innerHTML = '';
        }
      } else {
        slot.innerHTML = '';
      }
    }

    // Impactful, uncluttered popups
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
        this.syncPhaseUI();
      },
      orderMove: (id: string, x: number, z: number) => {
        this.sim.issueMoveOrder(id, x, z);
        this.refreshOrderPaths();
        this.syncPhaseUI();
      },
      orderFocus: (id: string, enemyId: string) => {
        this.sim.issueFocusOrder(id, enemyId);
        this.refreshOrderPaths();
        this.syncPhaseUI();
      },
      beginAbility: (id: string) => {
        const ok = this.sim.beginAbilityTargeting(id);
        this.syncPhaseUI();
        return ok;
      },
      castAbility: (id: string, x: number, z: number, enemyId = null) => {
        const ok = this.sim.queueOrCastAbility(id, x, z, enemyId);
        this.refreshOrderPaths();
        this.syncPhaseUI();
        return ok;
      },
      screenPosForWorld: (x: number, y: number, z: number) => {
        const p = this.worldToScreen(x, y, z);
        return { x: p.x, y: p.y };
      },
      waitForModels: () => waitForUnitModels(),
    };
  }

  public dispose(): void {
    cancelAnimationFrame(this.rafId);
    this.audio.dispose();
    this.renderer.dispose();
  }
}
