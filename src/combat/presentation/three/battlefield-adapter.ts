import * as THREE from 'three';
import { CombatEvent, Observation, ObstacleState } from '../../core';
import {
  BattlefieldScene,
  buildArenaTacticalGrid,
  buildBattlefield,
  rebuildBattlefieldObstacles,
} from '../../../game/sceneBuilder';
import { GameTextures } from '../../../game/textures';
import { VisualCoverObstacle } from '../../../game/visualTypes';
import { ArenaDimensionsMm, toThreeXZ } from '../combat-projection';
import { TacticalCamera } from './tactical-camera';

function disposeObjectTree(root: THREE.Object3D): void {
  root.traverse((o) => {
    if (o instanceof THREE.Mesh || o instanceof THREE.Line || o instanceof THREE.LineSegments || o instanceof THREE.Points) {
      o.geometry.dispose();
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (m && typeof (m as THREE.Material).dispose === 'function') {
          (m as THREE.Material).dispose();
        }
      }
    }
  });
}

function seededCollapse(seed: number, idx: number): number {
  const x = Math.sin(seed * 19.193 + idx * 91.771) * 43758.5453;
  return x - Math.floor(x);
}

export interface RenderedObstacleInfo {
  id: string;
  destroyed: boolean;
  rubbleVisible: boolean;
  boundsMm: {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    height: number;
  };
}

function mapObstacleToVisual(obs: ObstacleState, arena: ArenaDimensionsMm): VisualCoverObstacle {
  const width = (obs.maxX - obs.minX) / 1000;
  const depth = (obs.maxZ - obs.minZ) / 1000;
  const height = obs.height / 1000;
  const center = toThreeXZ((obs.minX + obs.maxX) / 2, (obs.minZ + obs.maxZ) / 2, arena);

  let kind: VisualCoverObstacle['kind'];
  if (obs.id === 'wall_north') {
    kind = 'midrise';
  } else if (obs.id === 'wall_south') {
    kind = 'tower';
  } else if (obs.id === 'cover_north') {
    kind = 'konbini';
  } else if (obs.id === 'cover_south') {
    kind = 'arcade';
  } else if (obs.kind === 'high') {
    kind = depth > width * 1.4 ? 'midrise' : 'tower';
  } else {
    kind = 'shopblock';
  }

  return {
    id: obs.id,
    label: obs.id.toUpperCase(),
    x: center.x,
    z: center.z,
    width,
    depth,
    height,
    coverType: obs.kind,
    kind,
    destructible: obs.maxHp > 0,
    hp: obs.hp,
    maxHp: obs.maxHp,
    destroyed: obs.destroyed,
  };
}

function obstacleSignature(obs: Observation): string {
  return (
    `${obs.arena.width}x${obs.arena.depth}|` +
    obs.obstacles
      .map((o) => `${o.id}:${o.kind}:${o.minX}:${o.maxX}:${o.minZ}:${o.maxZ}:${o.height}:${o.maxHp}`)
      .join(';')
  );
}

export class BattlefieldAdapter {
  private readonly scene: THREE.Scene;
  private readonly textures: GameTextures;
  private readonly battlefield: BattlefieldScene;
  private readonly collapseGroup = new THREE.Group();
  private signature = '';
  private destroyedAtTick = new Map<string, number>();
  private prevDestroyedIds = new Set<string>();
  private initializedObsSync = false;
  private renderedObstacles: RenderedObstacleInfo[] = [];
  private readonly cachedIntactBounds = new Map<string, RenderedObstacleInfo['boundsMm']>();
  private readonly cachedRubbleBounds = new Map<string, RenderedObstacleInfo['boundsMm']>();

  constructor(scene: THREE.Scene, textures: GameTextures, initialObs: Observation) {
    this.scene = scene;
    this.textures = textures;
    this.collapseGroup.name = 'v5-cover-collapse';
    const arena: ArenaDimensionsMm = {
      width: initialObs.arena.width,
      depth: initialObs.arena.depth,
    };
    const visualObstacles = initialObs.obstacles.map((o) => mapObstacleToVisual(o, arena));
    this.battlefield = buildBattlefield(scene, textures, visualObstacles, {
      halfWidth: arena.width / 2000,
      halfDepth: arena.depth / 2000,
    });
    this.scene.add(this.collapseGroup);
    this.signature = obstacleSignature(initialObs);
    this.sync(initialObs, true, 0, 1);
  }

  private clearCollapseDebris(): void {
    while (this.collapseGroup.children.length > 0) {
      const child = this.collapseGroup.children[0];
      this.collapseGroup.remove(child);
      disposeObjectTree(child);
    }
  }

  private addCollapseDebris(obs: ObstacleState, arena: ArenaDimensionsMm, u: number, seed: number): void {
    const c = toThreeXZ((obs.minX + obs.maxX) / 2, (obs.minZ + obs.maxZ) / 2, arena);
    const wM = (obs.maxX - obs.minX) / 1000;
    const dM = (obs.maxZ - obs.minZ) / 1000;
    const hM = obs.height / 1000;
    const opacity = Math.max(0, 1 - u);
    if (opacity <= 0.02) return;

    const mat = new THREE.MeshStandardMaterial({
      color: 0xc2cad6,
      transparent: true,
      opacity,
      roughness: 0.9,
      flatShading: true,
    });
    const chunkCount = 7;
    for (let i = 0; i < chunkCount; i++) {
      const rx = (seededCollapse(seed, i) - 0.5) * wM * (0.9 + u * 0.7);
      const rz = (seededCollapse(seed, i + 11) - 0.5) * dM * (0.9 + u * 0.7);
      const startY = (0.25 + seededCollapse(seed, i + 23) * 0.75) * hM;
      const peakLift = (0.2 + seededCollapse(seed, i + 37) * 0.45) * Math.sin(u * Math.PI);
      const curY = Math.max(0.08, startY * (1 - u * u) + peakLift);
      const s = 0.14 + seededCollapse(seed, i + 53) * 0.16;
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(s, s * 0.75, s), mat);
      mesh.position.set(c.x + rx, curY, c.z + rz);
      mesh.rotation.set(u * 2.4 * (i + 1), u * 1.9, u * 1.5);
      this.collapseGroup.add(mesh);
    }
  }

  private setGroupOpacity(group: THREE.Object3D, opacity: number): void {
    const faded = opacity < 0.99;
    group.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m || !('opacity' in m)) continue;
        const mat = m as THREE.Material & { opacity: number; transparent: boolean; depthWrite: boolean };
        if (mat.userData.__origTransparent === undefined) {
          mat.userData.__origTransparent = mat.transparent;
          mat.userData.__origOpacity = mat.opacity;
          mat.userData.__origDepthWrite = mat.depthWrite;
        }
        if (faded) {
          mat.transparent = true;
          mat.opacity = Math.min(mat.userData.__origOpacity as number, opacity);
          mat.depthWrite = false;
        } else {
          mat.transparent = mat.userData.__origTransparent as boolean;
          mat.opacity = mat.userData.__origOpacity as number;
          mat.depthWrite = mat.userData.__origDepthWrite as boolean;
        }
      }
    });
  }

  applyUnitOcclusionFade(
    displayedObs: Observation,
    camera: TacticalCamera,
    isOrthographic: boolean
  ): void {
    // Presentation-only foreground building fade in live perspective so units behind high walls stay readable!
    for (const o of displayedObs.obstacles) {
      const intact = this.battlefield.obstacleMeshes.get(o.id);
      if (!intact || o.destroyed) continue;
      if (isOrthographic || o.kind !== 'high') {
        this.setGroupOpacity(intact, 1.0);
        continue;
      }

      const pts = [
        camera.worldToScreen(o.minX, o.minZ, 0),
        camera.worldToScreen(o.maxX, o.minZ, 0),
        camera.worldToScreen(o.maxX, o.maxZ, 0),
        camera.worldToScreen(o.minX, o.maxZ, 0),
        camera.worldToScreen(o.minX, o.minZ, o.height),
        camera.worldToScreen(o.maxX, o.minZ, o.height),
        camera.worldToScreen(o.maxX, o.maxZ, o.height),
        camera.worldToScreen(o.minX, o.maxZ, o.height),
      ];
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const p of pts) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }

      const obsMidZ = (o.minZ + o.maxZ) * 0.5;
      const obsMidX = (o.minX + o.maxX) * 0.5;
      const camPos = camera.camera.position;
      const obsThreeX = (obsMidX - displayedObs.arena.width * 0.5) / 1000;
      const obsThreeZ = (obsMidZ - displayedObs.arena.depth * 0.5) / 1000;
      const obsDistSq = (camPos.x - obsThreeX) ** 2 + (camPos.z - obsThreeZ) ** 2;
      let occludesUnit = false;
      for (const u of displayedObs.units) {
        if (!u.alive) continue;
        const uThreeX = (u.body.x - displayedObs.arena.width * 0.5) / 1000;
        const uThreeZ = (u.body.z - displayedObs.arena.depth * 0.5) / 1000;
        const uDistSq = (camPos.x - uThreeX) ** 2 + (camPos.z - uThreeZ) ** 2;
        // Only fade if the obstacle is actually closer to the camera than the unit!
        if (uDistSq <= obsDistSq) continue;
        const uc = camera.worldToScreen(u.body.x, u.body.z, u.body.height * 0.5);
        const uf = camera.worldToScreen(u.body.x, u.body.z, 0);
        const pad = 12;
        const centerInside =
          uc.x >= minX - pad && uc.x <= maxX + pad && uc.y >= minY - pad && uc.y <= maxY + pad;
        const footInside =
          uf.x >= minX - pad && uf.x <= maxX + pad && uf.y >= minY - pad && uf.y <= maxY + pad;
        if (centerInside || footInside) {
          occludesUnit = true;
          break;
        }
      }
      this.setGroupOpacity(intact, occludesUnit ? 0.15 : 1.0);
    }
  }

  sync(
    obs: Observation,
    paused: boolean,
    displayTick: number,
    cameraTransitionProgress: number
  ): void {
    const arena: ArenaDimensionsMm = { width: obs.arena.width, depth: obs.arena.depth };
    const nextSig = obstacleSignature(obs);
    if (nextSig !== this.signature) {
      const visualObstacles = obs.obstacles.map((o) => mapObstacleToVisual(o, arena));
      rebuildBattlefieldObstacles(this.battlefield, this.textures, visualObstacles);

      // Update grid if arena dimensions changed (e.g. replay with alternate arena)
      const hw = arena.width / 2000;
      const hd = arena.depth / 2000;
      if (
        Math.abs(hw - this.battlefield.dimensions.halfWidth) > 0.01 ||
        Math.abs(hd - this.battlefield.dimensions.halfDepth) > 0.01
      ) {
        this.scene.remove(this.battlefield.pauseGrid);
        this.scene.remove(this.battlefield.arenaPerimeter);
        disposeObjectTree(this.battlefield.pauseGrid);
        disposeObjectTree(this.battlefield.arenaPerimeter);
        const { pauseGrid, arenaPerimeter } = buildArenaTacticalGrid(hw, hd);
        this.battlefield.pauseGrid = pauseGrid;
        this.battlefield.arenaPerimeter = arenaPerimeter;
        this.battlefield.dimensions = { halfWidth: hw, halfDepth: hd };
        this.scene.add(pauseGrid);
        this.scene.add(arenaPerimeter);
      }

      this.destroyedAtTick.clear();
      this.prevDestroyedIds.clear();
      this.cachedIntactBounds.clear();
      this.cachedRubbleBounds.clear();
      this.initializedObsSync = false;
      this.signature = nextSig;
    }

    // Track authoritative destruction ticks from CombatEvents for deterministic collapse animation
    for (const ev of obs.events as ReadonlyArray<CombatEvent>) {
      if (ev.type === 'obstacle_destroyed' && ev.obstacleId) {
        this.destroyedAtTick.set(ev.obstacleId, ev.tick);
      }
    }

    this.clearCollapseDebris();
    this.renderedObstacles = [];

    // Sync obstacle intact / destroyed / rubble state strictly from authoritative observation
    // and measure ACTUAL rendered Three.js mesh bounds via Box3 (never echoing obs bounds!)
    const halfWMm = arena.width / 2;
    const halfDMm = arena.depth / 2;
    const measureBoxMm = (obj: THREE.Object3D): RenderedObstacleInfo['boundsMm'] => {
      obj.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(obj);
      return {
        minX: Math.round(halfWMm + box.min.x * 1000),
        maxX: Math.round(halfWMm + box.max.x * 1000),
        minZ: Math.round(halfDMm + box.min.z * 1000),
        maxZ: Math.round(halfDMm + box.max.z * 1000),
        height: Math.round(Math.max(0, box.max.y) * 1000),
      };
    };

    for (const o of obs.obstacles) {
      const intact = this.battlefield.obstacleMeshes.get(o.id);
      const rubble = this.battlefield.obstacleRubbleMeshes.get(o.id);
      const isDestroyed = o.destroyed;

      if (intact) {
        // Immediate removal of intact collision-representing geometry upon destruction
        intact.visible = !isDestroyed;
        if (!isDestroyed) {
          intact.scale.y = 1;
          this.destroyedAtTick.delete(o.id);
        }
      }
      if (rubble) {
        rubble.visible = isDestroyed;
        if (isDestroyed) {
          // Only record a collapse tick if we observed an obstacle_destroyed event or a live intact->destroyed transition.
          // Never fabricate a collapse tick when mounting 3D view long after cover was already destroyed!
          if (!this.destroyedAtTick.has(o.id) && this.initializedObsSync && !this.prevDestroyedIds.has(o.id)) {
            this.destroyedAtTick.set(o.id, obs.tick);
          }
          const destroyTick = this.destroyedAtTick.get(o.id);
          if (destroyTick !== undefined) {
            const age = displayTick - destroyTick;
            if (age >= 0 && age < 6) {
              const u = age / 6;
              rubble.scale.y = 1.35 - 0.35 * (1 - Math.pow(1 - u, 2));
              this.addCollapseDebris(o, arena, u, destroyTick * 31 + o.minX);
            } else {
              rubble.scale.y = 1;
            }
          } else {
            rubble.scale.y = 1;
          }
        } else {
          rubble.scale.y = 1;
        }
      }

      let measuredBounds: RenderedObstacleInfo['boundsMm'];
      if (!isDestroyed && intact) {
        let cached = this.cachedIntactBounds.get(o.id);
        if (!cached) {
          cached = measureBoxMm(intact);
          this.cachedIntactBounds.set(o.id, cached);
        }
        measuredBounds = cached;
      } else if (isDestroyed && rubble) {
        let cached = this.cachedRubbleBounds.get(o.id);
        if (!cached || rubble.scale.y !== 1) {
          cached = measureBoxMm(rubble);
          if (rubble.scale.y === 1) this.cachedRubbleBounds.set(o.id, cached);
        }
        measuredBounds = cached;
      } else {
        measuredBounds = { minX: 0, maxX: 0, minZ: 0, maxZ: 0, height: 0 };
      }

      this.renderedObstacles.push({
        id: o.id,
        destroyed: isDestroyed,
        rubbleVisible: Boolean(rubble && rubble.visible),
        boundsMm: measuredBounds,
      });
    }

    this.prevDestroyedIds = new Set(obs.obstacles.filter((o) => o.destroyed).map((o) => o.id));
    this.initializedObsSync = true;

    // Tactical grid visible during pause or camera transition toward overhead
    this.battlefield.pauseGrid.visible = paused || cameraTransitionProgress > 0.25;

    // Deterministic ambient animation driven by displayTick (freezes automatically on pause!)
    const trainCycle = ((displayTick * 0.28 + 38) % 136) - 68;
    this.battlefield.elevatedTrain.position.x = trainCycle;

    // Gentle deterministic petal drift when live
    this.battlefield.dustParticles.position.x = Math.sin(displayTick * 0.03) * 0.8;
    this.battlefield.dustParticles.position.y = Math.cos(displayTick * 0.04) * 0.2;
  }

  getRenderedObstacles(): RenderedObstacleInfo[] {
    return this.renderedObstacles.map((o) => ({
      ...o,
      boundsMm: { ...o.boundsMm },
    }));
  }

  dispose(): void {
    this.clearCollapseDebris();
    this.scene.remove(this.collapseGroup);
    disposeObjectTree(this.scene);
    this.destroyedAtTick.clear();
    this.renderedObstacles = [];
  }
}
