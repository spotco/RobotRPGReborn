import * as THREE from 'three';
import { TacticalAudio } from './audio';
import { executeDslCommand } from './combatDSL';
import { isBroken } from './combatEffects';
import { FACING_VECTORS } from './combatGeometry';
import { DEFAULT_SCENARIO, DEFAULT_TUNING } from './levelData';
import { UnitVisual, buildUnitVisual, waitForUnitModels } from './mechBuilder';
import { TacticalSimulation } from './tacticalSim';
import { loadGameTextures } from './textures';
import {
  AdvanceResult,
  AllyId,
  CommandResult,
  Facing,
  Observation,
  Replay,
  RuntimeObstacle,
  RuntimeUnit,
  Scenario,
  SkillId,
  Snapshot,
  StopCondition,
  Tuning,
  VerificationResult,
} from './types';
import { VisualUnitState } from './visualTypes';

interface GlobalTestApi {
  version: '2.0.0';
  pause: () => void;
  resume: () => void;
  reset: () => void;
  observe: () => Observation;
  snapshot: () => Snapshot;
  execute: (command: string) => CommandResult;
  executeBatch: (commands: string[]) => CommandResult[];
  advance: (ticks: number, stop?: StopCondition[]) => AdvanceResult;
  exportReplay: () => Replay;
  verifyReplay: (replay: Replay) => VerificationResult;
  // Helper for Playwright canvas click tests
  screenPosForWorld: (x: number, y: number, z: number) => { x: number; y: number };
  waitForModels: () => Promise<void>;
}

declare global {
  interface Window {
    __ROBOT_RPG__?: GlobalTestApi;
  }
}

const PILOT_META: Record<
  AllyId,
  { name: string; callsign: string; pilotName: string; role: VisualUnitState['role']; badge: string; accent: string; portrait: string; actionPortrait: string; roleIcon: string }
> = {
  ally_ren: {
    name: 'KESTREL-01',
    callsign: 'ATTACKER',
    pilotName: 'REN',
    role: 'striker',
    badge: 'ATK',
    accent: '#ff644a',
    portrait: './assets/pilots/ren.png',
    actionPortrait: './assets/pilots/ren_action.png',
    roleIcon: './assets/icons/role_attack.png',
  },
  ally_kurumi: {
    name: 'BASTION-04',
    callsign: 'DEFENDER',
    pilotName: 'KURUMI',
    role: 'guardian',
    badge: 'DEF',
    accent: '#38e6d0',
    portrait: './assets/pilots/kurumi.png',
    actionPortrait: './assets/pilots/kurumi_action.png',
    roleIcon: './assets/icons/role_defense.png',
  },
  ally_manami: {
    name: 'VALKYRIE-07',
    callsign: 'RANGED',
    pilotName: 'MANAMI',
    role: 'ranged',
    badge: 'RNG',
    accent: '#ff6ca8',
    portrait: './assets/pilots/manami.png',
    actionPortrait: './assets/pilots/manami_action.png',
    roleIcon: './assets/icons/role_ranged.png',
  },
  ally_simone: {
    name: 'SERAPH-09',
    callsign: 'SUPPORT',
    pilotName: 'SIMONE',
    role: 'support',
    badge: 'SUP',
    accent: '#cdb4ff',
    portrait: './assets/pilots/simone.png',
    actionPortrait: './assets/pilots/simone_action.png',
    roleIcon: './assets/icons/role_support.png',
  },
};

const SKILL_LABELS: Record<SkillId, string> = {
  ren_cut: 'ARC CUT',
  ren_vault: 'VAULT',
  ren_sever: 'SEVER',
  kurumi_challenge: 'CHALLENGE',
  kurumi_ram: 'BREAKER RAM',
  kurumi_bulwark: 'BULWARK',
  manami_lance: 'RAIL LANCE',
  manami_spike: 'DISRUPT SPIKE',
  manami_salvo: 'SALVO',
  simone_mend: 'MEND',
  simone_relay: 'RELAY',
  simone_expose: 'EXPOSE',
  sentinel_hammer: 'HAMMER',
  sentinel_quake: 'QUAKE',
  mortar_shell: 'SHELL',
  hound_rend: 'REND',
};

const SKILL_TARGET_KIND: Record<SkillId, 'enemy' | 'ally' | 'other_ally' | 'ground' | 'self'> = {
  ren_cut: 'enemy',
  ren_vault: 'ground',
  ren_sever: 'enemy',
  kurumi_challenge: 'enemy',
  kurumi_ram: 'enemy',
  kurumi_bulwark: 'self',
  manami_lance: 'enemy',
  manami_spike: 'enemy',
  manami_salvo: 'ground',
  simone_mend: 'ally',
  simone_relay: 'other_ally',
  simone_expose: 'enemy',
  sentinel_hammer: 'ground',
  sentinel_quake: 'self',
  mortar_shell: 'ground',
  hound_rend: 'enemy',
};

const ALLY_SHORT: Record<AllyId, string> = {
  ally_ren: 'ren',
  ally_kurumi: 'kurumi',
  ally_manami: 'manami',
  ally_simone: 'simone',
};

const SKILL_SLOTS = ['Q', 'E', 'F'] as const;

function facingToRadians(f: Facing): number {
  const v = FACING_VECTORS[f];
  return Math.atan2(v.x, v.z);
}

function toVisualUnit(u: RuntimeUnit, tick: number): VisualUnitState {
  if (u.team === 'ally') {
    const m = PILOT_META[u.id as AllyId];
    return {
      id: u.id,
      name: m.name,
      callsign: m.callsign,
      pilotName: m.pilotName,
      portraitUrl: m.portrait,
      actionPortraitUrl: m.actionPortrait,
      faction: 'ally',
      role: m.role,
      accentHex: m.accent,
      x: u.x,
      z: u.z,
      vx: 0,
      vz: 0,
      facing: facingToRadians(u.facing),
      radius: 0.45,
      maxHp: u.maxHp,
      hp: u.hp,
      alive: u.alive,
      hasFrontalShield: u.id === 'ally_kurumi',
      shieldDownTimer: 0,
      aegisWallTimer: u.statuses.some((s) => s.kind === 'brace' && s.until > tick) ? 1 : 0,
      stunTimer: isBroken(u, tick) ? 1 : 0,
      exposedTimer: u.statuses.some((s) => s.kind === 'expose' && s.until > tick) ? 1 : 0,
      hitFlash: 0,
      recoil: 0,
      walkPhase: 0,
      dashTimer: 0,
      inCover: false,
    };
  }
  const role: VisualUnitState['role'] =
    u.archetype === 'sentinel' ? 'goliath' : u.archetype === 'mortar' ? 'weaver' : 'mantis';
  return {
    id: u.id,
    name: u.id.toUpperCase(),
    callsign: u.archetype.toUpperCase(),
    pilotName: u.archetype.toUpperCase(),
    portraitUrl: '',
    actionPortraitUrl: '',
    faction: 'enemy',
    role,
    accentHex: u.archetype === 'sentinel' ? '#ff3f9b' : u.archetype === 'mortar' ? '#ff7a45' : '#ff4275',
    x: u.x,
    z: u.z,
    vx: 0,
    vz: 0,
    facing: facingToRadians(u.facing),
    radius: 0.48,
    maxHp: u.maxHp,
    hp: u.hp,
    alive: u.alive,
    hasFrontalShield: u.frontDamagePct < 100,
    shieldDownTimer: isBroken(u, tick) ? 1 : 0,
    aegisWallTimer: 0,
    stunTimer: isBroken(u, tick) ? 1 : 0,
    exposedTimer: u.statuses.some((s) => s.kind === 'expose' && s.until > tick) ? 1 : 0,
    hitFlash: 0,
    recoil: 0,
    walkPhase: 0,
    dashTimer: 0,
    inCover: false,
  };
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
  private tickClockEl: HTMLElement | null;
  private scenarioNameEl: HTMLElement | null;
  private briefingModalEl: HTMLElement;
  private outcomeModalEl: HTMLElement;
  private outcomeEyebrowEl: HTMLElement;
  private outcomeTitleEl: HTMLElement;
  private outcomeSummaryEl: HTMLElement;
  private outcomeRankEl: HTMLElement;
  private outcomePilotsEl: HTMLElement;
  private outcomeStatsEl: HTMLElement;
  private audioBtnEl: HTMLButtonElement;
  private bgmBtnEl: HTMLButtonElement | null;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private textures = loadGameTextures();
  private audio = new TacticalAudio();

  private tuning: Tuning = DEFAULT_TUNING;
  private scenario: Scenario = DEFAULT_SCENARIO;
  private sim: TacticalSimulation;

  private unitVisuals = new Map<string, UnitVisual>();
  private obstacleMeshes = new Map<string, THREE.Mesh>();
  private telegraphGroup = new THREE.Group();
  private orderLinesGroup = new THREE.Group();
  private hoverTileMesh: THREE.Mesh;
  private groundPlane!: THREE.Mesh;
  private gridGroup = new THREE.Group();

  private unitTagEls = new Map<string, HTMLElement>();
  private cardEls = new Map<string, HTMLElement>();

  // Display state
  private inBriefing = true;
  private selectedAllyId: AllyId = 'ally_ren';
  private aimingSlot: 0 | 1 | 2 | null = null;
  private lastOutcomeShown = false;

  // Camera
  private camFocus = new THREE.Vector3(0, 0, 0.5);
  private camTargetFocus = new THREE.Vector3(0, 0, 0.5);
  private camZoom = 18.5;
  private camTargetZoom = 18.5;
  private keys = new Set<string>();
  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2();
  private hoverCell: { x: number; z: number } | null = null;

  // Fixed-step 10Hz accumulator (Section 3.5)
  private accumulatorMs = 0;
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
    this.tickClockEl = document.getElementById('tick-clock');
    this.scenarioNameEl = document.getElementById('scenario-name');
    this.briefingModalEl = document.getElementById('briefing-modal')!;
    this.outcomeModalEl = document.getElementById('outcome-modal')!;
    this.outcomeEyebrowEl = document.getElementById('outcome-eyebrow')!;
    this.outcomeTitleEl = document.getElementById('outcome-title')!;
    this.outcomeSummaryEl = document.getElementById('outcome-summary')!;
    this.outcomeRankEl = document.getElementById('outcome-rank')!;
    this.outcomePilotsEl = document.getElementById('outcome-pilots')!;
    this.outcomeStatsEl = document.getElementById('outcome-stats')!;
    this.audioBtnEl = document.getElementById('btn-audio') as HTMLButtonElement;
    this.bgmBtnEl = document.getElementById('btn-bgm') as HTMLButtonElement | null;

    this.sim = new TacticalSimulation(this.tuning, this.scenario);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    this.container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x162235);
    this.scene.fog = new THREE.Fog(0x162235, 34, 80);
    this.camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.5, 200);

    // Crisp functional lighting
    const hemi = new THREE.HemisphereLight(0xdff0ff, 0x263246, 1.35);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff4e0, 1.45);
    sun.position.set(12, 22, -10);
    sun.castShadow = true;
    this.scene.add(sun);

    this.hoverTileMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.96, 0.96),
      new THREE.MeshBasicMaterial({ color: 0x4fe6ff, transparent: true, opacity: 0.35, side: THREE.DoubleSide })
    );
    this.hoverTileMesh.rotation.x = -Math.PI / 2;
    this.hoverTileMesh.position.y = 0.04;
    this.hoverTileMesh.visible = false;
    this.scene.add(this.hoverTileMesh);
    this.scene.add(this.gridGroup);
    this.scene.add(this.telegraphGroup);
    this.scene.add(this.orderLinesGroup);

    this.buildArenaAndObstacles();
    this.rebuildVisuals();
    this.buildSquadDeck();
    this.bindEvents();
    this.exposeTestApi();
    this.syncHud();

    if (this.scenarioNameEl) {
      this.scenarioNameEl.textContent = this.scenario.name.toUpperCase();
    }

    this.audio.setMusicState('briefing');
    this.lastTime = performance.now();
    this.loop();
  }

  private clearGroup(group: THREE.Group): void {
    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      child.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
        const mat = m.material;
        if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
        else if (mat) mat.dispose();
      });
    }
  }

  private buildArenaAndObstacles(): void {
    this.clearGroup(this.gridGroup);
    for (const m of this.obstacleMeshes.values()) this.scene.remove(m);
    this.obstacleMeshes.clear();

    const { minX, maxX, minZ, maxZ } = this.scenario.arena;
    const width = maxX - minX + 1;
    const depth = maxZ - minZ + 1;
    const cx = (minX + maxX) * 0.5;
    const cz = (minZ + maxZ) * 0.5;

    if (this.groundPlane) {
      this.scene.remove(this.groundPlane);
      this.groundPlane.geometry.dispose();
    }
    this.groundPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(width, depth),
      new THREE.MeshStandardMaterial({ color: 0x243046, roughness: 0.9, metalness: 0.05 })
    );
    this.groundPlane.rotation.x = -Math.PI / 2;
    this.groundPlane.position.set(cx, 0, cz);
    this.groundPlane.receiveShadow = true;
    this.scene.add(this.groundPlane);

    // Subtle tabletop integer cell grid
    const lineMat = new THREE.LineBasicMaterial({ color: 0x415678, transparent: true, opacity: 0.55 });
    for (let x = minX; x <= maxX + 1; x++) {
      const geo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(x - 0.5, 0.015, minZ - 0.5),
        new THREE.Vector3(x - 0.5, 0.015, maxZ + 0.5),
      ]);
      this.gridGroup.add(new THREE.Line(geo, lineMat));
    }
    for (let z = minZ; z <= maxZ + 1; z++) {
      const geo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(minX - 0.5, 0.015, z - 0.5),
        new THREE.Vector3(maxX + 0.5, 0.015, z - 0.5),
      ]);
      this.gridGroup.add(new THREE.Line(geo, lineMat));
    }

    // Named zones as subtle outlined borders
    for (const zone of this.scenario.zones) {
      const zw = zone.maxX - zone.minX + 1;
      const zd = zone.maxZ - zone.minZ + 1;
      const zcx = (zone.minX + zone.maxX) * 0.5;
      const zcz = (zone.minZ + zone.maxZ) * 0.5;
      const zMesh = new THREE.Mesh(
        new THREE.PlaneGeometry(zw, zd),
        new THREE.MeshBasicMaterial({ color: 0x4fe6ff, transparent: true, opacity: 0.06, side: THREE.DoubleSide })
      );
      zMesh.rotation.x = -Math.PI / 2;
      zMesh.position.set(zcx, 0.02, zcz);
      this.gridGroup.add(zMesh);
    }

    // Obstacles
    for (const obs of this.sim.getSnapshot().obstacles) {
      this.addObstacleMesh(obs);
    }
  }

  private addObstacleMesh(obs: RuntimeObstacle): void {
    const w = obs.maxX - obs.minX + 1;
    const d = obs.maxZ - obs.minZ + 1;
    const h = obs.kind === 'high' ? 2.4 : 0.95;
    const cx = (obs.minX + obs.maxX) * 0.5;
    const cz = (obs.minZ + obs.maxZ) * 0.5;
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(w - 0.04, h, d - 0.04),
      new THREE.MeshStandardMaterial({
        color: obs.kind === 'high' ? 0x3b4d68 : 0x8b7355,
        roughness: 0.85,
        metalness: 0.1,
      })
    );
    mesh.position.set(cx, h * 0.5, cz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.scene.add(mesh);
    this.obstacleMeshes.set(obs.id, mesh);
  }

  private rebuildVisuals(): void {
    for (const vis of this.unitVisuals.values()) this.scene.remove(vis.root);
    this.unitVisuals.clear();
    this.overlayEl.innerHTML = '';
    this.unitTagEls.clear();

    const snap = this.sim.getSnapshot();
    for (const obs of snap.obstacles) {
      const m = this.obstacleMeshes.get(obs.id);
      if (m) m.visible = !obs.destroyed;
    }

    for (const unit of snap.units) {
      const vu = toVisualUnit(unit, snap.tick);
      const vis = buildUnitVisual(vu, this.textures);
      // Scale slightly so mechs sit crisply inside 1x1 tabletop cells
      const s = unit.archetype === 'sentinel' ? 0.65 : unit.team === 'ally' ? 0.55 : 0.52;
      vis.root.scale.setScalar(s);
      vis.root.position.set(unit.x, 0, unit.z);
      vis.root.rotation.y = vu.facing;
      this.scene.add(vis.root);
      this.unitVisuals.set(unit.id, vis);

      const tag = document.createElement('div');
      tag.className = `unit-tag ${unit.team}`;
      tag.dataset.testid = `unit-tag-${unit.id}`;
      const label = unit.team === 'ally' ? PILOT_META[unit.id as AllyId].pilotName : unit.id.replace('enemy_', '').toUpperCase();
      tag.innerHTML = `
        <div class="unit-name">${label}</div>
        <div class="unit-hp-track"><div class="unit-hp-fill" style="width:100%"></div></div>
        <div class="unit-sub-bars">
          <div class="unit-en-track"><div class="unit-en-fill" style="width:100%"></div></div>
          <div class="unit-br-track"><div class="unit-br-fill" style="width:0%"></div></div>
        </div>
        <div class="unit-preview-slot"></div>
      `;
      this.overlayEl.appendChild(tag);
      this.unitTagEls.set(unit.id, tag);
    }
  }

  private buildSquadDeck(): void {
    this.squadDeckEl.innerHTML = '';
    this.cardEls.clear();
    const snap = this.sim.getSnapshot();
    const orderedAllies: AllyId[] = ['ally_ren', 'ally_kurumi', 'ally_manami', 'ally_simone'];

    orderedAllies.forEach((allyId, idx) => {
      const u = snap.units.find((x) => x.id === allyId);
      if (!u) return;
      const meta = PILOT_META[allyId];
      const card = document.createElement('div');
      card.className = 'squad-card';
      card.dataset.unitId = allyId;
      card.dataset.testid = `squad-card-${allyId}`;
      card.style.setProperty('--card-accent', meta.accent);

      const skillsHtml = u.skills
        .map(
          (sid, sIdx) => `
          <button type="button" class="ability-btn skill-slot-btn ready" data-role="ab-btn-${sIdx}" data-slot="${sIdx}" data-testid="ab-btn-${allyId}-${SKILL_SLOTS[sIdx]}">
            <span class="ab-label" data-role="ab-label-${sIdx}">[${SKILL_SLOTS[sIdx]}] ${SKILL_LABELS[sid]}</span>
          </button>`
        )
        .join('');

      card.innerHTML = `
        <div class="card-portrait-frame">
          <img data-role="portrait" src="${meta.portrait}" alt="${meta.pilotName}" />
          <span class="card-hotkey">${idx + 1}</span>
        </div>
        <div class="card-info">
          <div class="card-top">
            <span class="card-pilot">${meta.pilotName}</span>
            <span class="card-role-badge" data-role="role-badge">
              <img class="role-badge-icon" src="${meta.roleIcon}" alt="" aria-hidden="true" />
              ${meta.badge}
            </span>
            <span class="card-status" data-role="status"></span>
          </div>
          <div class="bar-row" title="Health">
            <span class="bar-tag">HP</span>
            <div class="bar-track"><div class="bar-fill hp" data-role="hp-fill" style="width:100%"></div></div>
            <span class="bar-num" data-role="hp-num">${u.hp}/${u.maxHp}</span>
          </div>
          <div class="bar-row" title="Energy">
            <span class="bar-tag en">EN</span>
            <div class="bar-track"><div class="bar-fill en" data-role="en-fill" style="width:${Math.round((u.energy / u.maxEnergy) * 100)}%"></div></div>
            <span class="bar-num" data-role="en-num">${u.energy}/${u.maxEnergy}</span>
          </div>
          <div class="bar-row" title="Break">
            <span class="bar-tag br">BR</span>
            <div class="bar-track"><div class="bar-fill br" data-role="br-fill" style="width:0%"></div></div>
            <span class="bar-num" data-role="br-num">${u.breakValue}/${u.maxBreak}</span>
          </div>
          <div class="skill-row-3">${skillsHtml}</div>
        </div>
      `;

      card.addEventListener('click', (ev) => {
        const target = ev.target as HTMLElement;
        this.audio.unlock();
        const btn = target.closest('[data-slot]') as HTMLElement | null;
        if (btn) {
          ev.stopPropagation();
          const slot = Number(btn.dataset.slot) as 0 | 1 | 2;
          this.selectedAllyId = allyId;
          this.beginSkillSlot(slot);
          return;
        }
        this.selectedAllyId = allyId;
        this.aimingSlot = null;
        this.audio.playOrderConfirm();
        this.syncHud();
      });

      this.squadDeckEl.appendChild(card);
      this.cardEls.set(allyId, card);
    });
  }

  private beginSkillSlot(slot: 0 | 1 | 2): void {
    const snap = this.sim.getSnapshot();
    const u = snap.units.find((x) => x.id === this.selectedAllyId);
    if (!u || !u.alive) return;
    const sid = u.skills[slot];
    if (!sid) return;
    if (SKILL_TARGET_KIND[sid] === 'self') {
      const cmd = `order ${ALLY_SHORT[this.selectedAllyId]} cast ${SKILL_SLOTS[slot]} self hold`;
      this.simExecute(cmd);
      this.aimingSlot = null;
      this.syncHud();
      return;
    }
    this.aimingSlot = this.aimingSlot === slot ? null : slot;
    this.audio.playOrderConfirm();
    this.syncHud();
  }

  private simExecute(cmd: string): CommandResult {
    const res = executeDslCommand(this.sim, cmd);
    return {
      ok: res.ok,
      error: res.error,
      events: res.observation?.events ?? [],
    };
  }

  private bindEvents(): void {
    window.addEventListener('resize', () => {
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
    });

    document.getElementById('btn-deploy')!.addEventListener('click', () => this.deploy());
    document.getElementById('btn-play-again')!.addEventListener('click', () => this.restart());
    document.getElementById('btn-restart')!.addEventListener('click', () => this.restart());

    this.phasePillEl.addEventListener('click', () => {
      this.audio.unlock();
      if (this.inBriefing) {
        this.deploy();
        return;
      }
      if (this.sim.getPhase() === 'live') this.pause();
      else if (this.sim.getPhase() === 'paused') this.resume();
    });

    this.audioBtnEl.addEventListener('click', () => {
      this.audio.unlock();
      this.audioBtnEl.textContent = this.audio.toggle() ? 'SFX' : 'MUTE';
    });

    this.bgmBtnEl?.addEventListener('click', () => {
      this.audio.unlock();
      if (this.bgmBtnEl) this.bgmBtnEl.textContent = this.audio.toggleBgm() ? 'BGM' : 'BGM OFF';
    });

    window.addEventListener('keydown', (e) => {
      const key = e.key.toLowerCase();
      this.keys.add(key);

      if (e.code === 'Space' || e.code === 'Tab') {
        e.preventDefault();
        this.audio.unlock();
        if (this.inBriefing) this.deploy();
        else if (this.sim.getPhase() === 'live') this.pause();
        else if (this.sim.getPhase() === 'paused') this.resume();
      } else if (e.code === 'Escape') {
        this.aimingSlot = null;
        this.syncHud();
      } else if (key === '1' || key === '2' || key === '3' || key === '4') {
        const list: AllyId[] = ['ally_ren', 'ally_kurumi', 'ally_manami', 'ally_simone'];
        this.selectedAllyId = list[Number(key) - 1];
        this.aimingSlot = null;
        this.audio.playOrderConfirm();
        this.syncHud();
      } else if (key === 'q') {
        if (!this.inBriefing) this.beginSkillSlot(0);
      } else if (key === 'e') {
        if (!this.inBriefing) this.beginSkillSlot(1);
      } else if (key === 'f') {
        if (!this.inBriefing) this.beginSkillSlot(2);
      } else if (key === 'x') {
        if (!this.inBriefing) {
          this.simExecute(`${e.shiftKey ? 'cancel' : 'stop'} ${ALLY_SHORT[this.selectedAllyId]}`);
          this.aimingSlot = null;
          this.syncHud();
        }
      } else if (key === 'r' && !this.inBriefing) {
        this.restart();
      } else if (key === 'm') {
        this.audioBtnEl.textContent = this.audio.toggle() ? 'SFX' : 'MUTE';
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.key.toLowerCase());
    });

    const canvas = this.renderer.domElement;
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    canvas.addEventListener('pointermove', (e) => {
      const cell = this.pickCell(e.clientX, e.clientY);
      this.hoverCell = cell;
    });

    canvas.addEventListener('pointerdown', (e) => {
      if (this.inBriefing) return;
      this.audio.unlock();
      const snap = this.sim.getSnapshot();
      if (snap.outcome !== null) return;

      const hitUnit = this.pickUnit(e.clientX, e.clientY);
      const cell = this.pickCell(e.clientX, e.clientY);
      const verb = e.shiftKey ? 'then' : 'order';
      const actorShort = ALLY_SHORT[this.selectedAllyId];

      if (e.button === 2) {
        if (this.aimingSlot !== null) {
          this.aimingSlot = null;
          this.syncHud();
          return;
        }
        if (hitUnit && hitUnit.team === 'enemy' && hitUnit.alive) {
          this.simExecute(`${verb} ${actorShort} engage ${hitUnit.id}`);
          this.audio.playOrderConfirm();
        } else if (cell) {
          this.simExecute(`${verb} ${actorShort} move ${cell.x} ${cell.z}`);
          this.audio.playOrderConfirm();
        }
        this.syncHud();
        return;
      }

      if (e.button !== 0) return;

      // Skill targeting mode
      if (this.aimingSlot !== null) {
        const actor = snap.units.find((u) => u.id === this.selectedAllyId);
        const sid = actor?.skills[this.aimingSlot];
        if (actor && sid) {
          const kind = SKILL_TARGET_KIND[sid];
          const slotLetter = SKILL_SLOTS[this.aimingSlot];
          let ok = false;
          if (kind === 'ground' && cell) {
            const mode = sid === 'ren_vault' ? 'hold' : 'seek';
            ok = this.simExecute(`${verb} ${actorShort} cast ${slotLetter} ${cell.x} ${cell.z} ${mode}`).ok;
          } else if (kind === 'enemy' && hitUnit && hitUnit.team === 'enemy') {
            ok = this.simExecute(`${verb} ${actorShort} cast ${slotLetter} ${hitUnit.id} seek`).ok;
          } else if ((kind === 'ally' || kind === 'other_ally') && hitUnit && hitUnit.team === 'ally') {
            ok = this.simExecute(`${verb} ${actorShort} cast ${slotLetter} ${ALLY_SHORT[hitUnit.id as AllyId]} seek`).ok;
          }
          if (ok) {
            this.audio.playOrderConfirm();
            this.aimingSlot = null;
          }
        }
        this.syncHud();
        return;
      }

      // Click ally to select
      if (hitUnit && hitUnit.team === 'ally' && hitUnit.alive) {
        this.selectedAllyId = hitUnit.id as AllyId;
        this.audio.playOrderConfirm();
        this.syncHud();
        return;
      }

      // Click enemy to engage
      if (hitUnit && hitUnit.team === 'enemy' && hitUnit.alive) {
        this.simExecute(`${verb} ${actorShort} engage ${hitUnit.id}`);
        this.audio.playOrderConfirm();
        this.syncHud();
        return;
      }

      // Click ground to move
      if (cell) {
        this.simExecute(`${verb} ${actorShort} move ${cell.x} ${cell.z}`);
        this.audio.playOrderConfirm();
        this.syncHud();
      }
    });

    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.camTargetZoom = THREE.MathUtils.clamp(this.camTargetZoom + e.deltaY * 0.015, 10, 32);
      },
      { passive: false }
    );
  }

  private setPointerNdc(clientX: number, clientY: number): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  }

  private pickCell(clientX: number, clientY: number): { x: number; z: number } | null {
    this.setPointerNdc(clientX, clientY);
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hits = this.raycaster.intersectObject(this.groundPlane, false);
    if (hits.length === 0) return null;
    const x = Math.round(hits[0].point.x);
    const z = Math.round(hits[0].point.z);
    const { minX, maxX, minZ, maxZ } = this.scenario.arena;
    if (x < minX || x > maxX || z < minZ || z > maxZ) return null;
    return { x, z };
  }

  private pickUnit(clientX: number, clientY: number): RuntimeUnit | null {
    this.setPointerNdc(clientX, clientY);
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const roots = Array.from(this.unitVisuals.values()).map((v) => v.root);
    const hits = this.raycaster.intersectObjects(roots, true);
    const snap = this.sim.getSnapshot();
    for (const h of hits) {
      const uid = h.object.userData.unitId as string | undefined;
      if (uid) {
        const u = snap.units.find((x) => x.id === uid && x.alive);
        if (u) return u;
      }
    }
    return null;
  }

  public deploy(): void {
    this.inBriefing = false;
    this.lastOutcomeShown = false;
    this.briefingModalEl.classList.add('hidden');
    this.outcomeModalEl.classList.add('hidden');
    this.accumulatorMs = 0;
    this.sim.setPaused(true); // Start paused for deliberate tactical opening
    this.audio.setMusicState('battle');
    this.audio.setPausedMode(true);
    this.syncHud();
  }

  public pause(): void {
    if (this.sim.getSnapshot().outcome !== null) return;
    this.sim.setPaused(true);
    this.accumulatorMs = 0;
    this.audio.playPause(true);
    this.audio.setPausedMode(true);
    this.syncHud();
  }

  public resume(): void {
    if (this.sim.getSnapshot().outcome !== null) return;
    this.inBriefing = false;
    this.briefingModalEl.classList.add('hidden');
    this.aimingSlot = null;
    this.accumulatorMs = 0;
    this.sim.setPaused(false);
    this.audio.playPause(false);
    this.audio.setPausedMode(false);
    this.syncHud();
  }

  public restart(): void {
    this.sim.reset();
    this.inBriefing = false;
    this.lastOutcomeShown = false;
    this.aimingSlot = null;
    this.accumulatorMs = 0;
    this.briefingModalEl.classList.add('hidden');
    this.outcomeModalEl.classList.add('hidden');
    this.rebuildVisuals();
    this.buildSquadDeck();
    this.sim.setPaused(true);
    this.audio.setMusicState('battle');
    this.audio.setPausedMode(true);
    this.syncHud();
  }

  private syncHud(): void {
    const obs = this.sim.observe();
    const snap = obs.snapshot;
    const isPaused = snap.phase === 'paused';
    this.pauseFrameEl.classList.toggle('active', isPaused && !this.inBriefing);
    this.phasePillEl.classList.toggle('paused', isPaused);
    this.phasePillEl.classList.toggle('live', snap.phase === 'live');

    if (snap.outcome) {
      this.phaseLabelEl.textContent = snap.outcome.result.toUpperCase();
    } else if (isPaused) {
      this.phaseLabelEl.textContent = 'TACTICAL PAUSE';
    } else {
      this.phaseLabelEl.textContent = 'LIVE (10 Hz)';
    }

    const aliveEnemies = snap.units.filter((u) => u.team === 'enemy' && u.alive).length;
    this.hostilesCountEl.textContent = `${aliveEnemies}`;
    if (this.tickClockEl) {
      this.tickClockEl.textContent = `T=${snap.tick} (${(snap.tick / 10).toFixed(1)}s)`;
    }

    const sel = snap.units.find((u) => u.id === this.selectedAllyId);
    if (isPaused && !this.inBriefing && sel) {
      this.contextHintEl.classList.remove('hidden');
      if (this.aimingSlot !== null) {
        const sid = sel.skills[this.aimingSlot];
        this.contextHintEl.classList.add('aiming');
        this.contextHintEl.textContent = `AIMING ${SKILL_LABELS[sid]} (${PILOT_META[this.selectedAllyId].pilotName}) · CLICK TARGET · [ESC] CANCEL`;
      } else {
        this.contextHintEl.classList.remove('aiming');
        this.contextHintEl.textContent = `${PILOT_META[this.selectedAllyId].pilotName} · CLICK/R-CLICK MOVE/ENGAGE · [Q/E/F] SKILLS · [X] STOP · [SPACE] LIVE`;
      }
    } else {
      this.contextHintEl.classList.add('hidden');
    }

    // Update squad cards
    for (const allyId of ['ally_ren', 'ally_kurumi', 'ally_manami', 'ally_simone'] as AllyId[]) {
      const u = snap.units.find((x) => x.id === allyId);
      const uo = obs.units.find((x) => x.id === allyId);
      const card = this.cardEls.get(allyId);
      if (!u || !uo || !card) continue;

      card.classList.toggle('selected', allyId === this.selectedAllyId);
      card.classList.toggle('down', !u.alive);

      const hpPct = Math.round((u.hp / u.maxHp) * 100);
      const hpFill = card.querySelector('[data-role="hp-fill"]') as HTMLElement;
      hpFill.style.width = `${hpPct}%`;
      hpFill.classList.toggle('low', hpPct < 35);
      (card.querySelector('[data-role="hp-num"]') as HTMLElement).textContent = `${u.hp}/${u.maxHp}`;

      const enPct = Math.round((u.energy / u.maxEnergy) * 100);
      (card.querySelector('[data-role="en-fill"]') as HTMLElement).style.width = `${enPct}%`;
      (card.querySelector('[data-role="en-num"]') as HTMLElement).textContent = `${u.energy}/${u.maxEnergy}`;

      const brPct = Math.round((u.breakValue / u.maxBreak) * 100);
      const brFill = card.querySelector('[data-role="br-fill"]') as HTMLElement;
      brFill.style.width = `${brPct}%`;
      brFill.classList.toggle('broken', uo.broken);
      (card.querySelector('[data-role="br-num"]') as HTMLElement).textContent = `${u.breakValue}/${u.maxBreak}`;

      const statusEl = card.querySelector('[data-role="status"]') as HTMLElement;
      if (!u.alive) statusEl.textContent = 'DOWN';
      else if (uo.broken) statusEl.textContent = `BROKEN ${uo.brokenRemaining}t`;
      else if (u.cast) statusEl.textContent = `CAST ${SKILL_LABELS[u.cast.skillId]}`;
      else if (u.statuses.length > 0) statusEl.textContent = u.statuses.map((s) => s.kind.toUpperCase()).join(' ');
      else if (u.queue.length > 0) statusEl.textContent = `Q:${u.queue.length}`;
      else statusEl.textContent = '';

      uo.skillStates.forEach((ss, idx) => {
        const btn = card.querySelector(`[data-role="ab-btn-${idx}"]`) as HTMLButtonElement | null;
        const lbl = card.querySelector(`[data-role="ab-label-${idx}"]`) as HTMLElement | null;
        if (!btn || !lbl) return;
        const isAiming = allyId === this.selectedAllyId && this.aimingSlot === idx;
        btn.className = 'ability-btn skill-slot-btn';
        if (isAiming) btn.classList.add('aiming');
        else if (u.alive && ss.energyReady && ss.cooldownReady) btn.classList.add('ready');
        const cdStr = ss.cooldownRemaining > 0 ? ` ${ss.cooldownRemaining}t` : '';
        lbl.textContent = `[${SKILL_SLOTS[idx]}] ${SKILL_LABELS[ss.skillId]} (${ss.energyCost}${ss.energyReady ? '' : '!'})${cdStr}`;
      });
    }

    if (snap.outcome && !this.lastOutcomeShown) {
      this.lastOutcomeShown = true;
      this.showOutcome(snap);
    }
  }

  private showOutcome(snap: Snapshot): void {
    const out = snap.outcome!;
    this.outcomeModalEl.classList.remove('hidden');
    this.outcomeRankEl.textContent = out.rank;
    this.outcomeEyebrowEl.textContent = `${this.scenario.name.toUpperCase()} // ${out.reason.toUpperCase()}`;
    this.outcomeTitleEl.innerHTML =
      out.result === 'victory' ? `SECTOR <span>CLEARED</span>` : `SQUAD <span>DEFEATED</span>`;
    this.outcomeSummaryEl.textContent =
      out.result === 'victory'
        ? `Victory in ${(snap.tick / 10).toFixed(1)}s (${snap.tick} ticks).`
        : `Defeat (${out.reason}) at ${(snap.tick / 10).toFixed(1)}s.`;
    this.audio.setMusicState(out.result === 'victory' ? 'victory' : 'none');

    this.outcomePilotsEl.innerHTML = (['ally_ren', 'ally_kurumi', 'ally_manami', 'ally_simone'] as AllyId[])
      .map((aid) => {
        const u = snap.units.find((x) => x.id === aid)!;
        const m = PILOT_META[aid];
        return `<div class="outcome-pilot-chip ${u.alive ? '' : 'down'}" style="--pilot-accent:${m.accent}">
          <img src="${m.portrait}" alt="${m.pilotName}" />
          <span>${m.pilotName} (${u.hp}/${u.maxHp})</span>
        </div>`;
      })
      .join('');
    this.outcomeStatsEl.innerHTML = `
      <div class="stat-box"><div class="stat-val">${snap.metrics.enemyBreaks}</div><div class="stat-lbl">ENEMY BREAKS</div></div>
      <div class="stat-box"><div class="stat-val">${snap.metrics.alliedSkillDamage}</div><div class="stat-lbl">SKILL DMG</div></div>
      <div class="stat-box"><div class="stat-val">${snap.metrics.alliedAutoDamage}</div><div class="stat-lbl">AUTO DMG</div></div>
      <div class="stat-box"><div class="stat-val">${(snap.tick / 10).toFixed(1)}s</div><div class="stat-lbl">TIME</div></div>
    `;
  }

  private loop = (): void => {
    this.rafId = requestAnimationFrame(this.loop);
    const now = performance.now();
    const rawDtMs = Math.min(now - this.lastTime, 250);
    const rawDt = rawDtMs / 1000;
    this.lastTime = now;

    // Camera pan (camera-relative: camera sits on -Z looking toward +Z, so +X is left!)
    const panSpd = 12 * rawDt;
    if (this.keys.has('w') || this.keys.has('arrowup')) this.camTargetFocus.z += panSpd;
    if (this.keys.has('s') || this.keys.has('arrowdown')) this.camTargetFocus.z -= panSpd;
    if (this.keys.has('a') || this.keys.has('arrowleft')) this.camTargetFocus.x += panSpd;
    if (this.keys.has('d') || this.keys.has('arrowright')) this.camTargetFocus.x -= panSpd;

    // Fixed 10 Hz simulation stepping (Section 3.5)
    if (!this.inBriefing && this.sim.getPhase() === 'live') {
      this.accumulatorMs += rawDtMs;
      let steps = 0;
      while (this.accumulatorMs >= 100 && this.sim.getPhase() === 'live' && steps < 20) {
        this.sim.stepTick();
        this.accumulatorMs -= 100;
        steps++;
      }
    }

    this.camFocus.lerp(this.camTargetFocus, Math.min(1, rawDt * 8));
    this.camZoom += (this.camTargetZoom - this.camZoom) * Math.min(1, rawDt * 8);
    this.camera.position.set(this.camFocus.x, this.camZoom * 0.86, this.camFocus.z - this.camZoom * 0.72);
    this.camera.lookAt(this.camFocus.x, 0.3, this.camFocus.z + 0.6);

    this.syncVisuals();
    this.renderer.render(this.scene, this.camera);
    this.updateWorldTags();

    this.uiThrottle += rawDt;
    if (this.uiThrottle > 0.08) {
      this.uiThrottle = 0;
      this.syncHud();
    }
  };

  private syncVisuals(): void {
    const obs = this.sim.observe();
    const snap = obs.snapshot;

    for (const o of snap.obstacles) {
      const m = this.obstacleMeshes.get(o.id);
      if (m) m.visible = !o.destroyed;
    }

    for (const unit of snap.units) {
      const vis = this.unitVisuals.get(unit.id);
      if (!vis) continue;
      vis.root.visible = unit.alive;
      if (!unit.alive) continue;
      vis.root.position.set(unit.x, 0, unit.z);
      vis.root.rotation.y = facingToRadians(unit.facing);
      vis.stunHalo.visible = isBroken(unit, snap.tick);
      if (vis.aegisTeamWall) {
        vis.aegisTeamWall.visible = unit.statuses.some((s) => s.kind === 'brace' && s.until > snap.tick);
      }
      if (vis.shieldWall) {
        vis.shieldWall.visible = unit.frontDamagePct < 100 && !isBroken(unit, snap.tick);
      }
      const isSel = unit.id === this.selectedAllyId;
      (vis.selectionRing.material as THREE.MeshBasicMaterial).opacity = isSel ? 0.95 : unit.team === 'ally' ? 0.35 : 0.22;
    }

    if (this.hoverCell && !this.inBriefing) {
      this.hoverTileMesh.visible = true;
      this.hoverTileMesh.position.set(this.hoverCell.x, 0.04, this.hoverCell.z);
      (this.hoverTileMesh.material as THREE.MeshBasicMaterial).color.setHex(
        this.aimingSlot !== null ? 0xffc64b : 0x4fe6ff
      );
    } else {
      this.hoverTileMesh.visible = false;
    }

    // Telegraphs
    this.clearGroup(this.telegraphGroup);
    for (const tg of obs.telegraphs) {
      const owner = snap.units.find((u) => u.id === tg.actorId);
      const col = owner?.team === 'enemy' ? 0xff3c7e : 0x4fe6ff;
      for (const c of tg.footprint) {
        const tile = new THREE.Mesh(
          new THREE.PlaneGeometry(0.9, 0.9),
          new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.36, side: THREE.DoubleSide })
        );
        tile.rotation.x = -Math.PI / 2;
        tile.position.set(c.x, 0.05, c.z);
        this.telegraphGroup.add(tile);
      }
    }

    // Queued move paths
    this.clearGroup(this.orderLinesGroup);
    for (const uo of obs.units) {
      if (!uo.nextPath || uo.nextPath.length < 2) continue;
      const u = snap.units.find((x) => x.id === uo.id);
      if (!u || !u.alive || u.team !== 'ally') continue;
      const pts = uo.nextPath.map((c) => new THREE.Vector3(c.x, 0.12, c.z));
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      this.orderLinesGroup.add(
        new THREE.Line(geo, new THREE.LineBasicMaterial({ color: new THREE.Color(PILOT_META[u.id as AllyId].accent).getHex() }))
      );
    }
  }

  private worldToScreen(x: number, y: number, z: number): { x: number; y: number; visible: boolean } {
    const v = new THREE.Vector3(x, y, z).project(this.camera);
    return {
      x: (v.x * 0.5 + 0.5) * window.innerWidth,
      y: (-v.y * 0.5 + 0.5) * window.innerHeight,
      visible: v.z >= -1 && v.z <= 1,
    };
  }

  private updateWorldTags(): void {
    const obs = this.sim.observe();
    const snap = obs.snapshot;
    for (const u of snap.units) {
      const tag = this.unitTagEls.get(u.id);
      if (!tag) continue;
      if (!u.alive) {
        tag.style.display = 'none';
        continue;
      }
      const uo = obs.units.find((x) => x.id === u.id)!;
      const scr = this.worldToScreen(u.x, u.archetype === 'sentinel' ? 2.15 : 1.75, u.z);
      if (!scr.visible) {
        tag.style.display = 'none';
        continue;
      }
      tag.style.display = 'flex';
      tag.style.left = `${scr.x}px`;
      tag.style.top = `${scr.y}px`;
      tag.classList.toggle('selected', u.id === this.selectedAllyId);

      (tag.querySelector('.unit-hp-fill') as HTMLElement).style.width = `${Math.max(0, (u.hp / u.maxHp) * 100)}%`;
      (tag.querySelector('.unit-en-fill') as HTMLElement).style.width = `${Math.max(0, (u.energy / u.maxEnergy) * 100)}%`;
      (tag.querySelector('.unit-br-fill') as HTMLElement).style.width = `${Math.max(0, (u.breakValue / u.maxBreak) * 100)}%`;

      const slot = tag.querySelector('.unit-preview-slot') as HTMLElement;
      if (uo.broken) {
        slot.innerHTML = `<span class="preview-pill stunned">BROKEN ${uo.brokenRemaining}t</span>`;
      } else if (u.cast) {
        slot.innerHTML = `<span class="preview-pill clear">${SKILL_LABELS[u.cast.skillId]} ${Math.max(0, u.cast.resolveAt - snap.tick)}t</span>`;
      } else {
        const exp = u.statuses.find((s) => s.kind === 'expose' && s.until > snap.tick);
        const tnt = u.statuses.find((s) => s.kind === 'taunt' && s.until > snap.tick);
        const brc = u.statuses.find((s) => s.kind === 'brace' && s.until > snap.tick);
        const badges: string[] = [];
        if (exp) badges.push('EXPOSED');
        if (tnt) badges.push('TAUNT');
        if (brc) badges.push('BRACE');
        slot.innerHTML = badges.map((b) => `<span class="preview-pill clear">${b}</span>`).join(' ');
      }
    }
  }

  private exposeTestApi(): void {
    window.__ROBOT_RPG__ = {
      version: '2.0.0',
      pause: () => this.pause(),
      resume: () => this.resume(),
      reset: () => this.restart(),
      observe: () => this.sim.observe(),
      snapshot: () => this.sim.getSnapshot(),
      execute: (command: string) => {
        const res = this.simExecute(command);
        this.syncHud();
        return res;
      },
      executeBatch: (commands: string[]) => {
        const out = commands.map((c) => this.simExecute(c));
        this.syncHud();
        return out;
      },
      advance: (ticks: number, stop?: StopCondition[]) => {
        const res = this.sim.advance(ticks, stop);
        this.syncHud();
        return res;
      },
      exportReplay: () => this.sim.exportReplay(),
      verifyReplay: (replay: Replay) => TacticalSimulation.verifyReplay(replay),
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
