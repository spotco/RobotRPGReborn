import * as THREE from 'three';
import { Observation, Team, TuningConfig, UnitObservation, VisualEvent } from '../../core';
import {
  buildUnitVisual,
  disposeUnitVisual,
  modelFileNameForUnit,
  UnitVisual,
  waitForUnitModels,
} from '../../../game/mechBuilder';
import { GameTextures } from '../../../game/textures';
import { VisualUnitState } from '../../../game/visualTypes';
import { ArenaDimensionsMm, headingToThreeYaw, toThree } from '../combat-projection';
import { UnitHit } from '../combat-view-interface';
import { TacticalCamera } from './tactical-camera';

const KNOWN_GLB_FILES = new Set<string>([
  'kestrel_01.glb',
  'bastion_04.glb',
  'valkyrie_07.glb',
  'seraph_09.glb',
  'goliath.glb',
  'razor_mantis.glb',
  'weaver_mortar.glb',
  'weaver_sniper.glb',
]);

const ROLE_MAP: Record<string, VisualUnitState['role']> = {
  ren: 'striker',
  kurumi: 'guardian',
  manami: 'ranged',
  simone: 'support',
  sentinel: 'goliath',
  hound: 'mantis',
  mortar: 'weaver',
};

const GLB_TO_ROLE: Record<string, VisualUnitState['role']> = {
  'kestrel_01.glb': 'striker',
  'bastion_04.glb': 'guardian',
  'valkyrie_07.glb': 'ranged',
  'seraph_09.glb': 'support',
  'goliath.glb': 'goliath',
  'razor_mantis.glb': 'mantis',
  'weaver_mortar.glb': 'weaver',
  'weaver_sniper.glb': 'weaver',
};

const ACCENT_MAP: Record<string, string> = {
  ren: '#ff644a',
  kurumi: '#38e6d0',
  manami: '#ff6ca8',
  simone: '#cdb4ff',
  sentinel: '#ff3ca6',
  hound: '#ff4275',
  mortar: '#ff8a47',
};

export interface UnitModelStatus {
  unitId: string;
  model: string;
  loaded: boolean;
  minY?: number;
  maxY?: number;
}

function resolveModelAndRole(u: UnitObservation): {
  role: VisualUnitState['role'];
  modelFileName: string;
} {
  // 1. Explicit u.visual?.model (only if it matches a known bundled GLB so we never 404!)
  const rawModel = u.visual?.model;
  if (typeof rawModel === 'string' && rawModel.trim().length > 0) {
    const base = rawModel.trim().split('/').pop() ?? '';
    if (KNOWN_GLB_FILES.has(base)) {
      return {
        role: GLB_TO_ROLE[base] ?? 'striker',
        modelFileName: base,
      };
    }
  }

  // 2. Canonical unit name
  const canonicalRole = ROLE_MAP[u.unit];
  if (canonicalRole) {
    return {
      role: canonicalRole,
      modelFileName: modelFileNameForUnit({ id: u.id, role: canonicalRole }),
    };
  }

  // 3. Smart role fallback for custom / non-canonical units
  const r = u.role.toLowerCase();
  if (r.includes('defender') || r.includes('warden') || r.includes('tank') || r.includes('guard')) {
    return { role: 'guardian', modelFileName: 'bastion_04.glb' };
  }
  if (r.includes('support') || r.includes('engineer') || r.includes('healer') || r.includes('vip') || r.includes('beacon')) {
    return { role: 'support', modelFileName: 'seraph_09.glb' };
  }
  if (r.includes('sentinel') || r.includes('boss') || r.includes('juggernaut') || r.includes('goliath') || r.includes('heavy')) {
    return { role: 'goliath', modelFileName: 'goliath.glb' };
  }
  if (r.includes('mortar') || r.includes('artillery') || r.includes('sapper') || r.includes('bomber')) {
    return { role: 'weaver', modelFileName: 'weaver_mortar.glb' };
  }
  if (r.includes('hound') || r.includes('stalker') || r.includes('flank') || r.includes('mantis') || r.includes('assassin')) {
    return { role: 'mantis', modelFileName: 'razor_mantis.glb' };
  }
  if (r.includes('ranged') || r.includes('sniper') || r.includes('marksman') || r.includes('gunner')) {
    return u.team === 'enemy'
      ? { role: 'weaver', modelFileName: 'weaver_sniper.glb' }
      : { role: 'ranged', modelFileName: 'valkyrie_07.glb' };
  }
  if (r.includes('attacker') || r.includes('striker') || r.includes('melee') || r.includes('bruiser')) {
    return u.team === 'enemy'
      ? { role: 'mantis', modelFileName: 'razor_mantis.glb' }
      : { role: 'striker', modelFileName: 'kestrel_01.glb' };
  }

  // Final safe fallback
  return u.team === 'ally'
    ? { role: 'striker', modelFileName: 'kestrel_01.glb' }
    : { role: 'mantis', modelFileName: 'razor_mantis.glb' };
}

function toVisualUnitState(u: UnitObservation, arena: ArenaDimensionsMm): VisualUnitState {
  const { role, modelFileName } = resolveModelAndRole(u);
  const p3 = toThree(u.body.x, u.body.z, u.elevationMm ?? 0, arena);
  return {
    id: u.id,
    name: u.displayName,
    callsign: u.displayName.toUpperCase(),
    pilotName: u.displayName,
    portraitUrl: u.visual?.portrait ?? `${import.meta.env.BASE_URL}assets/pilots/${u.unit}.png`,
    actionPortraitUrl: `${import.meta.env.BASE_URL}assets/pilots/${u.unit}_action.png`,
    faction: u.team,
    role,
    modelFileName,
    accentHex: u.visual?.accentColor ?? ACCENT_MAP[u.unit] ?? (u.team === 'ally' ? '#58b9ff' : '#ff665f'),
    x: p3.x,
    z: p3.z,
    vx: u.velocity.x / 1000,
    vz: u.velocity.z / 1000,
    facing: headingToThreeYaw(u.heading),
    radius: u.body.radius / 1000,
    height: u.body.height / 1000,
    maxHp: u.resources.maxHp,
    hp: u.resources.hp,
    alive: u.alive,
    hasFrontalShield: false,
    shieldDownTimer: 0,
    aegisWallTimer: 0,
    stunTimer: 0,
    exposedTimer: 0,
    hitFlash: 0,
    recoil: 0,
    walkPhase: 0,
    dashTimer: 0,
    inCover: false,
  };
}

function pointToSegmentDistPx(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-6) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

export class UnitVisualAdapter {
  private readonly scene: THREE.Scene;
  private readonly textures: GameTextures;
  private readonly onModelLoaded: () => void;
  private readonly visuals = new Map<string, UnitVisual>();
  private readonly unitRoleKey = new Map<string, string>();
  private readonly raycaster = new THREE.Raycaster();
  private lastDisplayedObs: Observation | null = null;

  constructor(scene: THREE.Scene, textures: GameTextures, onModelLoaded: () => void) {
    this.scene = scene;
    this.textures = textures;
    this.onModelLoaded = onModelLoaded;
  }

  sync(
    displayedObs: Observation,
    authoritativeObs: Observation,
    tuning: Readonly<TuningConfig>,
    displayTick: number,
    selectedActorId: string,
    inspectedUnitId: string | null,
    hoverUnitId: string | null,
    activeVisualEvents: ReadonlyArray<VisualEvent>,
    aimRelevant: Set<string> | null
  ): void {
    this.lastDisplayedObs = displayedObs;
    const arena: ArenaDimensionsMm = {
      width: displayedObs.arena.width,
      depth: displayedObs.arena.depth,
    };

    const presentIds = new Set<string>();
    const authById = new Map(authoritativeObs.units.map((u) => [u.id, u]));

    // Identify recently hit units for crisp deterministic armor flash
    const hitFlashByUnit = new Map<string, number>();
    for (const ve of activeVisualEvents) {
      if (ve.kind === 'damage_number' && ve.targetId) {
        const age = displayTick - ve.tick;
        if (age >= 0 && age < 2.2) {
          const intensity = Math.max(0, 1 - age / 2.2);
          hitFlashByUnit.set(ve.targetId, Math.max(hitFlashByUnit.get(ve.targetId) ?? 0, intensity));
        }
      }
    }

    for (const u of displayedObs.units) {
      presentIds.add(u.id);
      const auth = authById.get(u.id) ?? u;
      let vis = this.visuals.get(u.id);
      const resolved = resolveModelAndRole(u);
      const sig = `${u.unit}:${resolved.modelFileName}:${u.body.radius}:${u.body.height}`;
      if (!vis || this.unitRoleKey.get(u.id) !== sig) {
        if (vis) {
          this.scene.remove(vis.root);
          disposeUnitVisual(vis);
        }
        vis = buildUnitVisual(toVisualUnitState(u, arena), this.textures, this.onModelLoaded);
        this.scene.add(vis.root);
        this.visuals.set(u.id, vis);
        this.unitRoleKey.set(u.id, sig);
      }

      vis.root.visible = u.alive;
      if (!u.alive) continue;

      const elevM = (u.elevationMm ?? 0) / 1000;
      const p3 = toThree(u.body.x, u.body.z, 0, arena);
      vis.root.position.set(p3.x, elevM, p3.z);
      vis.root.rotation.y = headingToThreeYaw(u.heading);

      const speedMm = Math.hypot(u.velocity.x, u.velocity.z);
      const isBroken = auth.statuses.some((s) => s.id === 'broken');
      const fg = auth.actions.foreground;
      const fgSkillCfg = fg ? tuning.skills[fg.skillId] : undefined;
      const isDashing =
        fg !== null && fgSkillCfg?.kind === 'dash' && fg.phase === 'channel';
      const isFiring =
        fg !== null && (fg.phase === 'channel' || fg.phase === 'recover') && fg.elapsedTicks <= 4;

      if (resolved.role === 'weaver') {
        vis.body.position.y = vis.restBodyY + Math.sin(displayTick * 0.35) * 0.12;
      } else {
        const walkSwing = speedMm > 10 ? Math.sin(displayTick * 0.9) * 0.42 : 0;
        vis.leftLeg.rotation.x = walkSwing;
        vis.rightLeg.rotation.x = -walkSwing;
        vis.body.position.y = vis.restBodyY + (isBroken ? -0.10 : 0);
        vis.body.rotation.x = isDashing ? 0.3 : isBroken ? 0.16 : speedMm > 10 ? 0.08 : 0;
      }

      vis.weaponPivot.position.z = vis.restWeaponZ - (isFiring ? 0.16 : 0);

      if (vis.thrusterFlame) {
        vis.thrusterFlame.visible = isDashing || speedMm > 120;
      }

      // Broken stun halo
      vis.stunHalo.visible = isBroken;
      if (isBroken) {
        vis.stunHalo.rotation.z = displayTick * 0.4;
      }

      // STRICT 3-LEVEL 3D HIGHLIGHT BRIGHTNESS LADDER:
      // 1. BRIGHTEST: Actively selected player (vivid electric cyan silhouette + luminous double ground ring)
      // 2. MUCH FAINTER: Mouse-overed player/ally (soft pale cyan silhouette + muted ring)
      // 3. MOST SUBTLE: Enemy mouse-over or inspected target (restrained warm coral silhouette + thin ring)
      const isSel = u.id === selectedActorId && u.team === 'ally';
      const isInsp = u.id === inspectedUnitId && u.team === 'enemy';
      const isHov = u.id === hoverUnitId && aimRelevant === null;
      const dimmed = aimRelevant !== null && !aimRelevant.has(u.id);
      const ringMat = vis.selectionRing.material as THREE.MeshBasicMaterial;
      const outerMat = vis.outerSelectionRing.material as THREE.MeshBasicMaterial;
      if (isSel) {
        ringMat.color.setHex(0x8ef4ff);
        ringMat.opacity = 0.96;
        vis.selectionRing.scale.setScalar(1.08);
        vis.outerSelectionRing.visible = true;
        outerMat.color.setHex(0x68e4ff);
        outerMat.opacity = 0.68;
        vis.outlineMaterial.color.setHex(0x8ef4ff);
      } else if (isHov && u.team === 'ally') {
        ringMat.color.setHex(0x68e4ff);
        ringMat.opacity = 0.48;
        vis.selectionRing.scale.setScalar(1.03);
        vis.outerSelectionRing.visible = false;
        vis.outlineMaterial.color.setHex(0x3a7f96);
      } else if (u.team === 'enemy' && (isHov || isInsp)) {
        ringMat.color.setHex(isInsp ? 0xffa56e : 0xff8954);
        ringMat.opacity = isInsp ? 0.46 : 0.34;
        vis.selectionRing.scale.setScalar(1.02);
        vis.outerSelectionRing.visible = false;
        vis.outlineMaterial.color.setHex(isInsp ? 0x7c463d : 0x5c3633);
      } else {
        ringMat.color.setHex(u.team === 'ally' ? 0x58b9ff : 0xff665f);
        ringMat.opacity = dimmed ? 0.14 : u.team === 'ally' ? 0.38 : 0.32;
        vis.selectionRing.scale.setScalar(1.0);
        vis.outerSelectionRing.visible = false;
        vis.outlineMaterial.color.setHex(0x182338);
      }

      // Armor hit-flash / Broken tint / Aim dimming
      const flash = hitFlashByUnit.get(u.id) ?? 0;
      for (let i = 0; i < vis.hitMeshes.length; i++) {
        const mesh = vis.hitMeshes[i];
        const mat = mesh.material as THREE.MeshStandardMaterial;
        const origColor = vis.originalEmissives[i];
        const origIntensity = vis.originalEmissiveIntensities[i];
        if (flash > 0.05) {
          mat.emissive.setHex(0xffffff);
          mat.emissiveIntensity = Math.max(origIntensity, flash * 1.1);
        } else if (isBroken) {
          mat.emissive.setHex(0xffc940);
          mat.emissiveIntensity = Math.max(origIntensity, 0.35);
        } else {
          mat.emissive.copy(origColor);
          mat.emissiveIntensity = dimmed ? origIntensity * 0.35 : origIntensity;
        }
      }
    }

    // Remove visuals for units no longer in the observation
    for (const [id, vis] of this.visuals.entries()) {
      if (!presentIds.has(id)) {
        this.scene.remove(vis.root);
        disposeUnitVisual(vis);
        this.visuals.delete(id);
        this.unitRoleKey.delete(id);
      }
    }
  }

  /**
   * Authoritative 3D screen-space capsule + GLB surface hit-testing (§1.5).
   * Uses the cached displayed frame body positions so selection matches rendered interpolated GLBs
   * during dashes, lunges, and knockback, then resolves IDs against the authoritative observation.
   */
  hitTestUnits(
    screenX: number,
    screenY: number,
    authoritativeObs: Observation,
    camera: TacticalCamera,
    teamFilter: Team | null = null
  ): UnitHit[] {
    const displayedById = new Map(
      (this.lastDisplayedObs ?? authoritativeObs).units.map((u) => [u.id, u])
    );
    const ray = camera.makeRayFromScreen(screenX, screenY);
    this.raycaster.ray.copy(ray);

    // Optional GLB surface hits for living eligible units
    const glbHitIds = new Set<string>();
    const pickRoots: THREE.Object3D[] = [];
    for (const u of authoritativeObs.units) {
      if (!u.alive) continue;
      if (teamFilter !== null && u.team !== teamFilter) continue;
      const vis = this.visuals.get(u.id);
      if (vis?.modelGroup) pickRoots.push(vis.modelGroup);
    }
    if (pickRoots.length > 0) {
      const hits = this.raycaster.intersectObjects(pickRoots, true);
      for (const h of hits) {
        const uid = h.object.userData.unitId as string | undefined;
        if (uid) glbHitIds.add(uid);
      }
    }

    const candidates: UnitHit[] = [];
    authoritativeObs.units.forEach((authU, idx) => {
      if (!authU.alive) return;
      if (teamFilter !== null && authU.team !== teamFilter) return;
      const disp = displayedById.get(authU.id) ?? authU;

      const elevMm = disp.elevationMm ?? 0;
      const foot = camera.worldToScreen(disp.body.x, disp.body.z, elevMm);
      const center = camera.worldToScreen(disp.body.x, disp.body.z, elevMm + disp.body.height * 0.5);
      const head = camera.worldToScreen(disp.body.x, disp.body.z, elevMm + disp.body.height);
      const sideX = camera.worldToScreen(disp.body.x + disp.body.radius, disp.body.z, elevMm + disp.body.height * 0.5);
      const sideZ = camera.worldToScreen(disp.body.x, disp.body.z + disp.body.radius, elevMm + disp.body.height * 0.5);
      const projRadiusPx = Math.max(
        Math.hypot(sideX.x - center.x, sideX.y - center.y),
        Math.hypot(sideZ.x - center.x, sideZ.y - center.y)
      );
      const hitRadiusPx = Math.max(14, projRadiusPx + 4);
      const distCapsule = pointToSegmentDistPx(screenX, screenY, foot.x, foot.y, head.x, head.y);
      const distCenter = Math.hypot(screenX - center.x, screenY - center.y);

      if (distCapsule <= hitRadiusPx || glbHitIds.has(authU.id)) {
        candidates.push({
          unitId: authU.id,
          distancePx: Math.min(distCapsule, distCenter),
          canonicalIndex: idx,
        });
      }
    });

    candidates.sort((a, b) =>
      a.distancePx !== b.distancePx ? a.distancePx - b.distancePx : a.canonicalIndex - b.canonicalIndex
    );
    return candidates;
  }

  getModelStatus(obs: Observation): UnitModelStatus[] {
    return obs.units.map((u) => {
      const vis = this.visuals.get(u.id);
      const resolved = resolveModelAndRole(u);
      const cached = vis?.root.visible ? vis.cachedModelBounds : undefined;
      const elevM = (u.elevationMm ?? 0) / 1000;
      return {
        unitId: u.id,
        model: resolved.modelFileName,
        loaded: Boolean(vis?.modelLoaded),
        minY: cached !== undefined ? Number((cached.minY + elevM).toFixed(3)) : undefined,
        maxY: cached !== undefined ? Number((cached.maxY + elevM).toFixed(3)) : undefined,
      };
    });
  }

  async waitForModels(): Promise<void> {
    await waitForUnitModels([...this.visuals.values()]);
  }

  dispose(): void {
    for (const vis of this.visuals.values()) {
      this.scene.remove(vis.root);
      disposeUnitVisual(vis);
    }
    this.visuals.clear();
    this.unitRoleKey.clear();
  }
}
