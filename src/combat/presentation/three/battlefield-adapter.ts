import * as THREE from 'three';
import {
  CombatEvent,
  DynamicHazardState,
  getGroundElevationAt,
  getObstacleBaseElevation,
  Observation,
  ObstacleState,
  PlatformConfig,
  RampConfig,
  TerrainZoneState,
} from '../../core';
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
  const plats = obs.schemaVersion === 6 ? obs.platforms : undefined;
  const ramps = obs.schemaVersion === 6 ? obs.ramps : undefined;
  return (
    `${obs.arena.width}x${obs.arena.depth}|` +
    obs.obstacles
      .map((o) => {
        const baseY = obs.schemaVersion === 6 ? getObstacleBaseElevation(o, plats, ramps) : 0;
        return `${o.id}:${o.kind}:${o.minX}:${o.maxX}:${o.minZ}:${o.maxZ}:${o.height}:${o.maxHp}:${baseY}`;
      })
      .join(';')
  );
}

function terrainSignature(obs: Observation): string {
  const plats = obs.platforms ?? [];
  const ramps = obs.ramps ?? [];
  const zones = obs.terrainZones ?? [];
  return (
    `${obs.schemaVersion}|${obs.arena.width}x${obs.arena.depth}|` +
    plats.map((p) => `P:${p.id}:${p.minX}:${p.maxX}:${p.minZ}:${p.maxZ}:${p.elevationMm}`).join(';') +
    '|' +
    ramps.map((r) => `R:${r.id}:${r.minX}:${r.maxX}:${r.minZ}:${r.maxZ}:${r.fromElevationMm}:${r.toElevationMm}:${r.axis}:${r.ascendingDir}`).join(';') +
    '|' +
    zones
      .filter((z) => z.kind === 'slow' || z.kind === 'boost')
      .map((z) => `Z:${z.id}:${z.kind}:${z.shape}:${z.minX ?? ''}:${z.maxX ?? ''}:${z.minZ ?? ''}:${z.maxZ ?? ''}:${z.x ?? ''}:${z.z ?? ''}:${z.radius ?? ''}`)
      .join(';')
  );
}

function buildRampWedgeGeometry(
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  fromY: number,
  toY: number,
  axis: 'x' | 'z',
  ascendingDir: 1 | -1
): THREE.BufferGeometry {
  // 4 corners in XZ: (minX, minZ), (maxX, minZ), (maxX, maxZ), (minX, maxZ)
  const yAt = (isMaxX: boolean, isMaxZ: boolean): number => {
    const isHigh = axis === 'x' ? (ascendingDir === 1 ? isMaxX : !isMaxX) : ascendingDir === 1 ? isMaxZ : !isMaxZ;
    return isHigh ? toY : fromY;
  };
  const y00 = yAt(false, false);
  const y10 = yAt(true, false);
  const y11 = yAt(true, true);
  const y01 = yAt(false, true);

  // Vertices: bottom 4 (y=0), top 4 (y=y**)
  const verts = [
    // Top sloped face (2 triangles)
    minX, y00, minZ,  minX, y01, maxZ,  maxX, y11, maxZ,
    minX, y00, minZ,  maxX, y11, maxZ,  maxX, y10, minZ,
    // North face (z = minZ)
    minX, 0, minZ,    minX, y00, minZ,  maxX, y10, minZ,
    minX, 0, minZ,    maxX, y10, minZ,  maxX, 0, minZ,
    // South face (z = maxZ)
    maxX, 0, maxZ,    maxX, y11, maxZ,  minX, y01, maxZ,
    maxX, 0, maxZ,    minX, y01, maxZ,  minX, 0, maxZ,
    // West face (x = minX)
    minX, 0, maxZ,    minX, y01, maxZ,  minX, y00, minZ,
    minX, 0, maxZ,    minX, y00, minZ,  minX, 0, minZ,
    // East face (x = maxX)
    maxX, 0, minZ,    maxX, y10, minZ,  maxX, y11, maxZ,
    maxX, 0, minZ,    maxX, y11, maxZ,  maxX, 0, maxZ,
  ];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.computeVertexNormals();
  return geo;
}

export class BattlefieldAdapter {
  private readonly scene: THREE.Scene;
  private readonly textures: GameTextures;
  private readonly battlefield: BattlefieldScene;
  private readonly collapseGroup = new THREE.Group();
  private readonly greyboxStaticGroup = new THREE.Group();
  private readonly greyboxDynamicGroup = new THREE.Group();
  private signature = '';
  private staticTerrainSig = '';
  private dynamicTerrainSig = '';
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
    this.greyboxStaticGroup.name = 'v6-greybox-static';
    this.greyboxDynamicGroup.name = 'v6-greybox-dynamic';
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
    this.scene.add(this.greyboxStaticGroup);
    this.scene.add(this.greyboxDynamicGroup);
    this.signature = obstacleSignature(initialObs);
    this.sync(initialObs, true, 0, 1);
  }

  private clearGroup(group: THREE.Group): void {
    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      disposeObjectTree(child);
    }
  }

  private clearCollapseDebris(): void {
    this.clearGroup(this.collapseGroup);
  }

  private rebuildStaticGreyboxTerrain(obs: Observation, arena: ArenaDimensionsMm): void {
    this.clearGroup(this.greyboxStaticGroup);
    const plats: ReadonlyArray<PlatformConfig> = obs.platforms ?? [];
    const ramps: ReadonlyArray<RampConfig> = obs.ramps ?? [];
    const zones: ReadonlyArray<TerrainZoneState> = obs.terrainZones ?? [];
    if (obs.schemaVersion !== 6 && plats.length === 0 && ramps.length === 0 && zones.length === 0) {
      return;
    }

    // 1. Elevated greybox platforms with exact millimeter dimensions & top rim highlight
    for (const p of plats) {
      const wM = Math.max(0.05, (p.maxX - p.minX) / 1000);
      const dM = Math.max(0.05, (p.maxZ - p.minZ) / 1000);
      const hM = Math.max(0.05, p.elevationMm / 1000);
      const c = toThreeXZ((p.minX + p.maxX) / 2, (p.minZ + p.maxZ) / 2, arena);

      const deckGeo = new THREE.BoxGeometry(wM, hM, dM);
      const deckMat = new THREE.MeshStandardMaterial({
        color: 0x3b4d63,
        map: this.textures.concreteCover,
        roughness: 0.78,
        metalness: 0.16,
      });
      const deck = new THREE.Mesh(deckGeo, deckMat);
      deck.position.set(c.x, hM * 0.5, c.z);
      deck.castShadow = true;
      deck.receiveShadow = true;
      this.greyboxStaticGroup.add(deck);

      // Subtle brighter top surface cap so platform reads crisply from 48° & 90°
      const capGeo = new THREE.PlaneGeometry(Math.max(0.02, wM - 0.14), Math.max(0.02, dM - 0.14));
      capGeo.rotateX(-Math.PI / 2);
      const cap = new THREE.Mesh(
        capGeo,
        new THREE.MeshBasicMaterial({
          color: 0x5c7c9e,
          transparent: true,
          opacity: 0.28,
          depthWrite: false,
        })
      );
      cap.position.set(c.x, hM + 0.008, c.z);
      this.greyboxStaticGroup.add(cap);

      // Crisp cyan-steel top rim highlight
      const hw = wM * 0.5;
      const hd = dM * 0.5;
      const rimY = hM + 0.018;
      const rimPts = [
        new THREE.Vector3(c.x - hw, rimY, c.z - hd),
        new THREE.Vector3(c.x + hw, rimY, c.z - hd),
        new THREE.Vector3(c.x + hw, rimY, c.z + hd),
        new THREE.Vector3(c.x - hw, rimY, c.z + hd),
        new THREE.Vector3(c.x - hw, rimY, c.z - hd),
      ];
      this.greyboxStaticGroup.add(
        new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(rimPts),
          new THREE.LineBasicMaterial({ color: 0x7fd4ff, transparent: true, opacity: 0.92 })
        )
      );
    }

    // 2. Sloped ramps with exact wedge BufferGeometry + directional chevron stripes
    for (const r of ramps) {
      const pMin = toThreeXZ(r.minX, r.minZ, arena);
      const pMax = toThreeXZ(r.maxX, r.maxZ, arena);
      const fromY = r.fromElevationMm / 1000;
      const toY = r.toElevationMm / 1000;

      const wedgeGeo = buildRampWedgeGeometry(
        pMin.x,
        pMax.x,
        pMin.z,
        pMax.z,
        fromY,
        toY,
        r.axis,
        r.ascendingDir
      );
      const wedgeMat = new THREE.MeshStandardMaterial({
        color: 0x455e78,
        roughness: 0.72,
        metalness: 0.2,
        flatShading: true,
      });
      const wedge = new THREE.Mesh(wedgeGeo, wedgeMat);
      wedge.castShadow = true;
      wedge.receiveShadow = true;
      this.greyboxStaticGroup.add(wedge);

      // Wireframe outline along sloped edges
      const edges = new THREE.EdgesGeometry(wedgeGeo, 15);
      this.greyboxStaticGroup.add(
        new THREE.LineSegments(
          edges,
          new THREE.LineBasicMaterial({ color: 0x8ad8ff, transparent: true, opacity: 0.75 })
        )
      );

      // Directional ascending chevrons along the ramp slope
      const spanM = r.axis === 'x' ? Math.abs(pMax.x - pMin.x) : Math.abs(pMax.z - pMin.z);
      const crossM = r.axis === 'x' ? Math.abs(pMax.z - pMin.z) : Math.abs(pMax.x - pMin.x);
      const chevCount = Math.max(2, Math.min(6, Math.floor(spanM / 0.9)));
      const chevHalf = Math.min(0.45, crossM * 0.28);
      const stepOffset = Math.min(0.32, spanM * 0.14);
      const cxMid = (pMin.x + pMax.x) * 0.5;
      const czMid = (pMin.z + pMax.z) * 0.5;

      for (let i = 0; i < chevCount; i++) {
        const frac = (i + 0.5) / chevCount;
        const t = r.ascendingDir === 1 ? frac : 1 - frac;
        const yTip = fromY + (toY - fromY) * frac + 0.03;
        const yTail = Math.max(0.02, fromY + (toY - fromY) * Math.max(0, frac - stepOffset / Math.max(0.2, spanM)) + 0.03);
        let pts: THREE.Vector3[];
        if (r.axis === 'x') {
          const xTip = pMin.x + (pMax.x - pMin.x) * t;
          const xTail = xTip - r.ascendingDir * stepOffset;
          pts = [
            new THREE.Vector3(xTail, yTail, czMid - chevHalf),
            new THREE.Vector3(xTip, yTip, czMid),
            new THREE.Vector3(xTail, yTail, czMid + chevHalf),
          ];
        } else {
          const zTip = pMin.z + (pMax.z - pMin.z) * t;
          const zTail = zTip - r.ascendingDir * stepOffset;
          pts = [
            new THREE.Vector3(cxMid - chevHalf, yTail, zTail),
            new THREE.Vector3(cxMid, yTip, zTip),
            new THREE.Vector3(cxMid + chevHalf, yTail, zTail),
          ];
        }
        this.greyboxStaticGroup.add(
          new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(pts),
            new THREE.LineBasicMaterial({ color: 0xb8eeff, transparent: true, opacity: 0.92 })
          )
        );
      }
    }

    // 3. Static Slow & Boost terrain decals slightly above floor/platform surface
    for (const z of zones) {
      if (z.kind !== 'slow' && z.kind !== 'boost') continue;
      const isSlow = z.kind === 'slow';
      const fillCol = isSlow ? 0xc48434 : 0x2de0c6;
      const lineCol = isSlow ? 0xf0ad4e : 0x62f5df;
      const centerMm =
        z.shape === 'circle'
          ? { x: z.x ?? 0, z: z.z ?? 0 }
          : { x: Math.round(((z.minX ?? 0) + (z.maxX ?? 0)) / 2), z: Math.round(((z.minZ ?? 0) + (z.maxZ ?? 0)) / 2) };
      const y = getGroundElevationAt(centerMm, plats, ramps) / 1000 + 0.025;

      if (z.shape === 'circle') {
        const c = toThreeXZ(z.x ?? 0, z.z ?? 0, arena);
        const rM = Math.max(0.1, (z.radius ?? 500) / 1000);
        const discGeo = new THREE.CircleGeometry(rM, 32);
        discGeo.rotateX(-Math.PI / 2);
        const disc = new THREE.Mesh(
          discGeo,
          new THREE.MeshBasicMaterial({
            color: fillCol,
            transparent: true,
            opacity: isSlow ? 0.24 : 0.2,
            side: THREE.DoubleSide,
            depthWrite: false,
          })
        );
        disc.position.set(c.x, y, c.z);
        this.greyboxStaticGroup.add(disc);

        const ringPts: THREE.Vector3[] = [];
        for (let i = 0; i <= 32; i++) {
          const a = (i / 32) * Math.PI * 2;
          ringPts.push(new THREE.Vector3(c.x + Math.cos(a) * rM, y + 0.008, c.z + Math.sin(a) * rM));
        }
        this.greyboxStaticGroup.add(
          new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(ringPts),
            new THREE.LineBasicMaterial({ color: lineCol, transparent: true, opacity: 0.85 })
          )
        );
      } else {
        const wM = Math.max(0.1, ((z.maxX ?? 0) - (z.minX ?? 0)) / 1000);
        const dM = Math.max(0.1, ((z.maxZ ?? 0) - (z.minZ ?? 0)) / 1000);
        const c = toThreeXZ(centerMm.x, centerMm.z, arena);
        const planeGeo = new THREE.PlaneGeometry(wM, dM);
        planeGeo.rotateX(-Math.PI / 2);
        const plane = new THREE.Mesh(
          planeGeo,
          new THREE.MeshBasicMaterial({
            color: fillCol,
            transparent: true,
            opacity: isSlow ? 0.24 : 0.2,
            side: THREE.DoubleSide,
            depthWrite: false,
          })
        );
        plane.position.set(c.x, y, c.z);
        this.greyboxStaticGroup.add(plane);

        const hw = wM * 0.5;
        const hd = dM * 0.5;
        const borderPts = [
          new THREE.Vector3(c.x - hw, y + 0.008, c.z - hd),
          new THREE.Vector3(c.x + hw, y + 0.008, c.z - hd),
          new THREE.Vector3(c.x + hw, y + 0.008, c.z + hd),
          new THREE.Vector3(c.x - hw, y + 0.008, c.z + hd),
          new THREE.Vector3(c.x - hw, y + 0.008, c.z - hd),
        ];
        this.greyboxStaticGroup.add(
          new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(borderPts),
            new THREE.LineBasicMaterial({ color: lineCol, transparent: true, opacity: 0.88 })
          )
        );
      }
    }
  }

  private syncDynamicGreyboxTerrain(obs: Observation, arena: ArenaDimensionsMm, displayTick: number): void {
    const zones: ReadonlyArray<TerrainZoneState> = obs.terrainZones ?? [];
    const dynHazards: ReadonlyArray<DynamicHazardState> = obs.dynamicHazards ?? [];
    const waves = obs.waves ?? [];
    const hasDyn =
      zones.some((z) => z.kind === 'hazard' || z.kind === 'capture') ||
      dynHazards.length > 0 ||
      waves.some((w) => w.status === 'telegraphing');

    if (!hasDyn) {
      if (this.dynamicTerrainSig !== '') {
        this.clearGroup(this.greyboxDynamicGroup);
        this.dynamicTerrainSig = '';
      }
      return;
    }

    const pulseBucket = Math.floor(displayTick * 2);
    const sig =
      `${pulseBucket}|` +
      zones
        .filter((z) => z.kind === 'hazard' || z.kind === 'capture')
        .map((z) => `${z.id}:${z.phase}:${z.owner}:${z.captureProgressTicks}:${z.breachProgressTicks}`)
        .join(';') +
      '|' +
      dynHazards.map((h) => `${h.id}:${obs.tick >= h.activeTick ? 1 : 0}:${h.expireTick}`).join(';') +
      '|' +
      waves
        .filter((w) => w.status === 'telegraphing')
        .map((w) => `${w.id}:${w.spawnTick ?? 0}`)
        .join(';') +
      `|${obs.objectiveState?.zoneTargetTicks ?? 0}`;

    if (sig === this.dynamicTerrainSig) return;
    this.dynamicTerrainSig = sig;
    this.clearGroup(this.greyboxDynamicGroup);

    const plats = obs.platforms ?? [];
    const ramps = obs.ramps ?? [];
    const pulse = 0.5 + 0.5 * Math.sin(displayTick * 1.1);

    const addZoneDiscOrRect = (
      z: TerrainZoneState,
      fillCol: number,
      lineCol: number,
      fillOpacity: number,
      dashed: boolean,
      yOffset: number
    ) => {
      const centerMm =
        z.shape === 'circle'
          ? { x: z.x ?? 0, z: z.z ?? 0 }
          : { x: Math.round(((z.minX ?? 0) + (z.maxX ?? 0)) / 2), z: Math.round(((z.minZ ?? 0) + (z.maxZ ?? 0)) / 2) };
      const y = getGroundElevationAt(centerMm, plats, ramps) / 1000 + yOffset;
      if (z.shape === 'circle') {
        const c = toThreeXZ(z.x ?? 0, z.z ?? 0, arena);
        const rM = Math.max(0.1, (z.radius ?? 500) / 1000);
        if (fillOpacity > 0) {
          const geo = new THREE.CircleGeometry(rM, 36);
          geo.rotateX(-Math.PI / 2);
          const mesh = new THREE.Mesh(
            geo,
            new THREE.MeshBasicMaterial({
              color: fillCol,
              transparent: true,
              opacity: fillOpacity,
              side: THREE.DoubleSide,
              depthWrite: false,
            })
          );
          mesh.position.set(c.x, y, c.z);
          this.greyboxDynamicGroup.add(mesh);
        }
        const pts: THREE.Vector3[] = [];
        for (let i = 0; i <= 36; i++) {
          const a = (i / 36) * Math.PI * 2;
          pts.push(new THREE.Vector3(c.x + Math.cos(a) * rM, y + 0.01, c.z + Math.sin(a) * rM));
        }
        const line = dashed
          ? new THREE.Line(
              new THREE.BufferGeometry().setFromPoints(pts),
              new THREE.LineDashedMaterial({ color: lineCol, dashSize: 0.35, gapSize: 0.2, transparent: true, opacity: 0.95 })
            )
          : new THREE.Line(
              new THREE.BufferGeometry().setFromPoints(pts),
              new THREE.LineBasicMaterial({ color: lineCol, transparent: true, opacity: 0.95 })
            );
        if (dashed) line.computeLineDistances();
        this.greyboxDynamicGroup.add(line);
        return { cx: c.x, cz: c.z, y, rM, wM: rM * 2, dM: rM * 2 };
      } else {
        const wM = Math.max(0.1, ((z.maxX ?? 0) - (z.minX ?? 0)) / 1000);
        const dM = Math.max(0.1, ((z.maxZ ?? 0) - (z.minZ ?? 0)) / 1000);
        const c = toThreeXZ(centerMm.x, centerMm.z, arena);
        if (fillOpacity > 0) {
          const geo = new THREE.PlaneGeometry(wM, dM);
          geo.rotateX(-Math.PI / 2);
          const mesh = new THREE.Mesh(
            geo,
            new THREE.MeshBasicMaterial({
              color: fillCol,
              transparent: true,
              opacity: fillOpacity,
              side: THREE.DoubleSide,
              depthWrite: false,
            })
          );
          mesh.position.set(c.x, y, c.z);
          this.greyboxDynamicGroup.add(mesh);
        }
        const hw = wM * 0.5;
        const hd = dM * 0.5;
        const pts = [
          new THREE.Vector3(c.x - hw, y + 0.01, c.z - hd),
          new THREE.Vector3(c.x + hw, y + 0.01, c.z - hd),
          new THREE.Vector3(c.x + hw, y + 0.01, c.z + hd),
          new THREE.Vector3(c.x - hw, y + 0.01, c.z + hd),
          new THREE.Vector3(c.x - hw, y + 0.01, c.z - hd),
        ];
        const line = dashed
          ? new THREE.Line(
              new THREE.BufferGeometry().setFromPoints(pts),
              new THREE.LineDashedMaterial({ color: lineCol, dashSize: 0.35, gapSize: 0.2, transparent: true, opacity: 0.95 })
            )
          : new THREE.Line(
              new THREE.BufferGeometry().setFromPoints(pts),
              new THREE.LineBasicMaterial({ color: lineCol, transparent: true, opacity: 0.95 })
            );
        if (dashed) line.computeLineDistances();
        this.greyboxDynamicGroup.add(line);
        return { cx: c.x, cz: c.z, y, rM: Math.min(wM, dM) * 0.45, wM, dM };
      }
    };

    // 1. Hazard & Capture zones
    for (const z of zones) {
      if (z.kind === 'hazard') {
        if (z.phase === 'active') {
          addZoneDiscOrRect(z, 0xff4229, 0xff6e4a, 0.32 + pulse * 0.12, false, 0.032);
        } else if (z.phase === 'telegraph') {
          addZoneDiscOrRect(z, 0xffb84d, 0xffd166, 0.14 + pulse * 0.1, true, 0.032);
        } else {
          addZoneDiscOrRect(z, 0x805050, 0x9c6e6e, 0.06, true, 0.028);
        }
      } else if (z.kind === 'capture') {
        const ownerCol =
          z.owner === 'ally'
            ? 0x3ef0c8
            : z.owner === 'enemy'
              ? 0xff5852
              : z.owner === 'contested'
                ? 0xffd56a
                : 0x55dfff;
        const geom = addZoneDiscOrRect(z, ownerCol, ownerCol, 0.14, false, 0.03);

        // Luminous vertical beacon perimeter posts (4 corners for rect, open cylinder rim for circle)
        const beaconH = 1.65;
        if (z.shape === 'circle') {
          const wallGeo = new THREE.CylinderGeometry(geom.rM, geom.rM, beaconH, 32, 1, true);
          const wall = new THREE.Mesh(
            wallGeo,
            new THREE.MeshBasicMaterial({
              color: ownerCol,
              transparent: true,
              opacity: 0.12 + pulse * 0.05,
              side: THREE.DoubleSide,
              depthWrite: false,
            })
          );
          wall.position.set(geom.cx, geom.y + beaconH * 0.5, geom.cz);
          this.greyboxDynamicGroup.add(wall);
        } else {
          const hw = geom.wM * 0.5;
          const hd = geom.dM * 0.5;
          const pillarGeo = new THREE.CylinderGeometry(0.06, 0.06, beaconH, 8);
          const pillarMat = new THREE.MeshBasicMaterial({
            color: ownerCol,
            transparent: true,
            opacity: 0.65,
            depthWrite: false,
          });
          for (const [dx, dz] of [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]]) {
            const p = new THREE.Mesh(pillarGeo, pillarMat);
            p.position.set(geom.cx + dx, geom.y + beaconH * 0.5, geom.cz + dz);
            this.greyboxDynamicGroup.add(p);
          }
        }

        // Progress arc synced to obs.objectiveState
        const targetTicks = obs.objectiveState?.zoneTargetTicks ?? 0;
        const progTicks = obs.objectiveState?.zoneProgressTicks?.[z.id] ?? z.captureProgressTicks;
        const frac = targetTicks > 0 ? Math.max(0, Math.min(1, progTicks / targetTicks)) : 0;
        if (frac > 0.005) {
          const ringR = Math.max(0.35, geom.rM * 0.82);
          const arcGeo = new THREE.RingGeometry(Math.max(0.15, ringR - 0.18), ringR, 36, 1, 0, Math.PI * 2 * frac);
          arcGeo.rotateX(-Math.PI / 2);
          const arc = new THREE.Mesh(
            arcGeo,
            new THREE.MeshBasicMaterial({
              color: 0x68efad,
              transparent: true,
              opacity: 0.78,
              side: THREE.DoubleSide,
              depthWrite: false,
            })
          );
          arc.position.set(geom.cx, geom.y + 0.02, geom.cz);
          this.greyboxDynamicGroup.add(arc);
        }
      }
    }

    // 2. Dynamic Hazards placed by skills (placeHazard)
    for (const h of dynHazards) {
      const isActive = obs.tick >= h.activeTick;
      const c = toThreeXZ(h.center.x, h.center.z, arena);
      const y = getGroundElevationAt(h.center, plats, ramps) / 1000 + 0.036;
      const rM = Math.max(0.15, h.radius / 1000);
      const fillCol = isActive ? 0xff4229 : 0xffb84d;
      const lineCol = isActive ? 0xff6e4a : 0xffd166;

      const discGeo = new THREE.CircleGeometry(rM, 28);
      discGeo.rotateX(-Math.PI / 2);
      const disc = new THREE.Mesh(
        discGeo,
        new THREE.MeshBasicMaterial({
          color: fillCol,
          transparent: true,
          opacity: isActive ? 0.34 + pulse * 0.1 : 0.16 + pulse * 0.08,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      disc.position.set(c.x, y, c.z);
      this.greyboxDynamicGroup.add(disc);

      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= 28; i++) {
        const a = (i / 28) * Math.PI * 2;
        pts.push(new THREE.Vector3(c.x + Math.cos(a) * rM, y + 0.01, c.z + Math.sin(a) * rM));
      }
      const line = isActive
        ? new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(pts),
            new THREE.LineBasicMaterial({ color: lineCol, transparent: true, opacity: 0.96 })
          )
        : new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(pts),
            new THREE.LineDashedMaterial({ color: lineCol, dashSize: 0.3, gapSize: 0.2, transparent: true, opacity: 0.95 })
          );
      if (!isActive) line.computeLineDistances();
      this.greyboxDynamicGroup.add(line);
    }

    // 3. Telegraphing Wave spawn markers
    for (const w of waves) {
      if (w.status !== 'telegraphing') continue;
      for (const sp of w.spawnPoints) {
        const c = toThreeXZ(sp.x, sp.z, arena);
        const y = getGroundElevationAt({ x: sp.x, z: sp.z }, plats, ramps) / 1000 + 0.04;
        const ringGeo = new THREE.RingGeometry(0.45, 0.72 + pulse * 0.15, 24);
        ringGeo.rotateX(-Math.PI / 2);
        const ring = new THREE.Mesh(
          ringGeo,
          new THREE.MeshBasicMaterial({
            color: 0xffb84d,
            transparent: true,
            opacity: 0.65 + pulse * 0.25,
            side: THREE.DoubleSide,
            depthWrite: false,
          })
        );
        ring.position.set(c.x, y, c.z);
        this.greyboxDynamicGroup.add(ring);
      }
    }
  }

  private addCollapseDebris(
    obs: ObstacleState,
    arena: ArenaDimensionsMm,
    u: number,
    seed: number,
    baseYM = 0
  ): void {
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
      const curY = baseYM + Math.max(0.08, startY * (1 - u * u) + peakLift);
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

      const obsBaseYMm =
        displayedObs.schemaVersion === 6
          ? getObstacleBaseElevation(o, displayedObs.platforms, displayedObs.ramps)
          : 0;
      const pts = [
        camera.worldToScreen(o.minX, o.minZ, obsBaseYMm),
        camera.worldToScreen(o.maxX, o.minZ, obsBaseYMm),
        camera.worldToScreen(o.maxX, o.maxZ, obsBaseYMm),
        camera.worldToScreen(o.minX, o.maxZ, obsBaseYMm),
        camera.worldToScreen(o.minX, o.minZ, obsBaseYMm + o.height),
        camera.worldToScreen(o.maxX, o.minZ, obsBaseYMm + o.height),
        camera.worldToScreen(o.maxX, o.maxZ, obsBaseYMm + o.height),
        camera.worldToScreen(o.minX, o.maxZ, obsBaseYMm + o.height),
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
        const elevMm = u.elevationMm ?? 0;
        const uc = camera.worldToScreen(u.body.x, u.body.z, elevMm + u.body.height * 0.5);
        const uf = camera.worldToScreen(u.body.x, u.body.z, elevMm);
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

    const nextTerrainSig = terrainSignature(obs);
    if (nextTerrainSig !== this.staticTerrainSig) {
      this.rebuildStaticGreyboxTerrain(obs, arena);
      this.staticTerrainSig = nextTerrainSig;
    }
    this.syncDynamicGreyboxTerrain(obs, arena, displayTick);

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
      const obsBaseYM =
        obs.schemaVersion === 6
          ? getObstacleBaseElevation(o, obs.platforms, obs.ramps) / 1000
          : 0;

      if (intact) {
        // Immediate removal of intact collision-representing geometry upon destruction
        intact.position.y = obsBaseYM;
        intact.visible = !isDestroyed;
        if (!isDestroyed) {
          intact.scale.y = 1;
          this.destroyedAtTick.delete(o.id);
        }
      }
      if (rubble) {
        rubble.position.y = obsBaseYM;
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
              this.addCollapseDebris(o, arena, u, destroyTick * 31 + o.minX, obsBaseYM);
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
    this.clearGroup(this.greyboxStaticGroup);
    this.clearGroup(this.greyboxDynamicGroup);
    this.scene.remove(this.collapseGroup);
    this.scene.remove(this.greyboxStaticGroup);
    this.scene.remove(this.greyboxDynamicGroup);
    disposeObjectTree(this.scene);
    this.destroyedAtTick.clear();
    this.renderedObstacles = [];
  }
}
