import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { GameTextures } from './textures';
import { VisualUnitState as UnitState } from './visualTypes';

export interface UnitVisual {
  root: THREE.Group;
  body: THREE.Group;
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  weaponPivot: THREE.Group;
  selectionRing: THREE.Mesh;
  outerSelectionRing: THREE.Mesh;
  outlineMaterial: THREE.MeshBasicMaterial;
  coverAura: THREE.Mesh;
  shieldWall: THREE.Mesh | null;
  aegisTeamWall: THREE.Mesh | null;
  /** Goliath rear reactor only; a plain Object3D (GLB node may be a Group, not a Mesh). */
  rearCore: THREE.Object3D | null;
  flankZone: THREE.Mesh | null;
  thrusterFlame: THREE.Mesh | null;
  stunHalo: THREE.Mesh;
  hitMeshes: THREE.Mesh[];
  originalEmissives: THREE.Color[];
  /** Authored emissiveIntensity per hitMesh, restored exactly after hitFlash. */
  originalEmissiveIntensities: number[];
  /** Authored rest transforms, captured from the fallback build and re-captured from the GLB. */
  restBodyY: number;
  restWeaponZ: number;
  /** Loaded GLB scene (once swapped in); undefined while the procedural fallback shows. */
  modelGroup?: THREE.Group;
  /** Cached local Y bounds computed once when GLB mounts (avoids per-frame Box3 walks). */
  cachedModelBounds?: { minY: number; maxY: number };
  /** Model URL requested for this unit visual. */
  modelUrl: string;
  /** True once the GLB finished loading and mounted into root. */
  modelLoaded: boolean;
  /** Non-null if GLB loading failed and procedural fallback remained mounted. */
  modelError: string | null;
  /** Promise resolving when this unit's GLB finishes (rejects on error). */
  modelPromise: Promise<void>;
}

/** Role -> GLB file stem. Weaver is disambiguated by unit id (sniper vs mortar). */
const MODEL_BY_ROLE = {
  striker: 'kestrel_01',
  guardian: 'bastion_04',
  ranged: 'valkyrie_07',
  support: 'seraph_09',
  goliath: 'goliath',
  mantis: 'razor_mantis',
} as const satisfies Record<Exclude<UnitState['role'], 'weaver'>, string>;

export function isMortarUnitId(id: string): boolean {
  return id === 'enemy_mortar' || id === 'enemy_weaver_mortar' || id.includes('mortar');
}

export function modelFileNameForUnit(unit: Pick<UnitState, 'id' | 'role' | 'modelFileName'>): string {
  if (unit.modelFileName && unit.modelFileName.endsWith('.glb')) {
    return unit.modelFileName;
  }
  if (unit.role === 'weaver') {
    return isMortarUnitId(unit.id) ? 'weaver_mortar.glb' : 'weaver_sniper.glb';
  }
  return `${MODEL_BY_ROLE[unit.role]}.glb`;
}

export function modelUrlForUnit(unit: Pick<UnitState, 'id' | 'role' | 'modelFileName'>): string {
  return `${import.meta.env.BASE_URL}assets/models/${modelFileNameForUnit(unit)}`;
}

const gltfLoader = new GLTFLoader();
/** Parsed GLB scenes cached by URL; each unit clones its own copy from the cached scene. */
const gltfCache = new Map<string, Promise<THREE.Group>>();
/** In-flight per-unit swap promises; waitForUnitModels() drains this set. */
const pendingLoads = new Set<Promise<void>>();

function loadGltfScene(url: string): Promise<THREE.Group> {
  let cached = gltfCache.get(url);
  if (!cached) {
    cached = gltfLoader.loadAsync(url).then((gltf) => gltf.scene);
    gltfCache.set(url, cached);
  }
  return cached;
}

/** Resolves once every requested GLB swap has succeeded; rejects with failed unit IDs if any failed. */
export async function waitForUnitModels(visuals?: ReadonlyArray<UnitVisual>): Promise<void> {
  if (visuals && visuals.length > 0) {
    await Promise.allSettled(visuals.map((v) => v.modelPromise));
    const failed = visuals.filter((v) => !v.modelLoaded || v.modelError !== null);
    if (failed.length > 0) {
      throw new Error(
        `Failed to load GLB models: ${failed.map((v) => `${v.root.userData.unitId ?? 'unknown'} (${v.modelUrl})`).join(', ')}`
      );
    }
    return;
  }
  await Promise.allSettled([...pendingLoads]);
}

function findNamed<T extends THREE.Object3D>(root: THREE.Object3D, name: string): T | null {
  let found: T | null = null;
  root.traverse((obj) => {
    if (!found && obj.name === name) found = obj as T;
  });
  return found;
}

const OUTLINE_MAT = new THREE.MeshBasicMaterial({
  color: 0x182338,
  side: THREE.BackSide,
});

/**
 * Compute smooth position-averaged normals on a cloned geometry and extrude
 * along them for a gap-free PS1/N64 anime inverted-hull outline (no split edges
 * even on flat-shaded hard-normal low-poly armor!).
 */
function buildOutlineMesh(
  source: THREE.Mesh,
  thickness: number,
  mat: THREE.Material = OUTLINE_MAT
): THREE.Mesh {
  const geo = source.geometry.clone();
  const pos = geo.attributes.position as THREE.BufferAttribute;
  // Ensure vertex normals exist so we can average them by shared position key.
  geo.computeVertexNormals();
  const norm = geo.attributes.normal as THREE.BufferAttribute;

  const avg = new Map<string, THREE.Vector3>();
  const keyFor = (i: number) =>
    `${Math.round(pos.getX(i) * 2000)}_${Math.round(pos.getY(i) * 2000)}_${Math.round(pos.getZ(i) * 2000)}`;

  for (let i = 0; i < pos.count; i++) {
    const k = keyFor(i);
    let acc = avg.get(k);
    if (!acc) {
      acc = new THREE.Vector3();
      avg.set(k, acc);
    }
    acc.x += norm.getX(i);
    acc.y += norm.getY(i);
    acc.z += norm.getZ(i);
  }
  for (const v of avg.values()) {
    if (v.lengthSq() > 1e-8) v.normalize();
  }
  for (let i = 0; i < pos.count; i++) {
    const v = avg.get(keyFor(i))!;
    pos.setXYZ(
      i,
      pos.getX(i) + v.x * thickness,
      pos.getY(i) + v.y * thickness,
      pos.getZ(i) + v.z * thickness
    );
  }
  pos.needsUpdate = true;

  const outline = new THREE.Mesh(geo, mat);
  outline.name = `${source.name}_outline`;
  outline.castShadow = false;
  outline.receiveShadow = false;
  return outline;
}

function cloneStandardMaterial(mat: THREE.Material): THREE.MeshStandardMaterial {
  if (mat instanceof THREE.MeshStandardMaterial) {
    const cloned = mat.clone();
    cloned.flatShading = true;
    cloned.needsUpdate = true;
    return cloned;
  }
  // Non-standard GLB materials (e.g. MeshBasicMaterial) become standard so hitFlash can tint them.
  const std = new THREE.MeshStandardMaterial({
    color: (mat as THREE.MeshBasicMaterial).color?.clone() ?? new THREE.Color(0xffffff),
    flatShading: true,
  });
  std.needsUpdate = true;
  return std;
}

function makeMat(
  color: number,
  map?: THREE.Texture,
  emissive = 0x000000,
  emissiveIntensity = 0,
  roughness = 0.72,
  metalness = 0.18
): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color,
    map,
    emissive,
    emissiveIntensity,
    roughness,
    metalness,
    flatShading: true,
  });
}

function addBox(
  parent: THREE.Object3D,
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  mat: THREE.Material,
  hitMeshes?: THREE.Mesh[]
): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  if (hitMeshes) hitMeshes.push(m);
  return m;
}

/** Swaps the procedural placeholder for the unit's GLB once it loads. */
function loadUnitModel(
  unit: UnitState,
  vis: UnitVisual,
  placeholderGroup: THREE.Group,
  onLoaded?: () => void
): Promise<void> {
  const url = modelUrlForUnit(unit);
  const task = loadGltfScene(url)
    .then((cachedScene) => {
      // Visual was rebuilt/removed/disposed while loading: leave the detached root alone.
      if (vis.root.userData.disposed || placeholderGroup.parent !== vis.root || vis.root.parent === null) {
        vis.modelLoaded = true;
        return;
      }
      const modelGroup = cachedScene.clone(true) as THREE.Group;
      modelGroup.name = 'modelGroup';

      // Normalize rest-pose ground contact (minY = 0) and uniform scale to authoritative height BEFORE adding outlines.
      modelGroup.updateMatrixWorld(true);
      const restBox = new THREE.Box3().setFromObject(modelGroup);
      let appliedScale = 1;
      if (Number.isFinite(restBox.min.y) && Number.isFinite(restBox.max.y)) {
        const restHeight = restBox.max.y - restBox.min.y;
        const targetHeight = unit.height;
        if (targetHeight !== undefined && targetHeight > 0.1 && restHeight > 0.05) {
          appliedScale = targetHeight / restHeight;
          modelGroup.scale.setScalar(appliedScale);
        }
        modelGroup.position.y = -restBox.min.y * appliedScale;
      }

      const hitMeshes: THREE.Mesh[] = [];
      const outlineTargets: THREE.Mesh[] = [];
      modelGroup.traverse((obj) => {
        obj.userData.unitId = unit.id;
        if (obj instanceof THREE.Mesh) {
          obj.castShadow = true;
          obj.receiveShadow = true;
          // Clone per mesh so hitFlash on one unit never bleeds into another.
          const source = Array.isArray(obj.material) ? obj.material[0] : obj.material;
          const std = source ? cloneStandardMaterial(source) : new THREE.MeshStandardMaterial();
          obj.material = std;
          hitMeshes.push(obj);
          // Outline non-emissive exterior armor (skip bright glowing visors/cores/blades).
          if (std.emissiveIntensity < 0.8) {
            outlineTargets.push(obj);
          }
        }
      });
      const baseOutlineThickness = unit.role === 'goliath' ? 0.030 : 0.022;
      const outlineThickness = baseOutlineThickness / Math.max(0.35, appliedScale);
      for (const armorMesh of outlineTargets) {
        const outline = buildOutlineMesh(armorMesh, outlineThickness, vis.outlineMaterial);
        outline.userData.unitId = unit.id;
        armorMesh.add(outline);
      }

      vis.root.add(modelGroup);
      modelGroup.updateMatrixWorld(true);
      const mountedBox = new THREE.Box3().setFromObject(modelGroup);
      if (Number.isFinite(mountedBox.min.y) && Number.isFinite(mountedBox.max.y)) {
        vis.cachedModelBounds = {
          minY: Number(mountedBox.min.y.toFixed(3)),
          maxY: Number(mountedBox.max.y.toFixed(3)),
        };
      }
      vis.root.remove(placeholderGroup);
      placeholderGroup.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          mats.forEach((m) => m.dispose());
        }
      });
      vis.modelGroup = modelGroup;

      const glbBody = findNamed<THREE.Group>(modelGroup, 'body');
      if (glbBody) {
        vis.body = glbBody;
        vis.restBodyY = glbBody.position.y;
      }
      const glbLeftLeg = findNamed<THREE.Group>(modelGroup, 'leftLeg');
      if (glbLeftLeg) vis.leftLeg = glbLeftLeg;
      const glbRightLeg = findNamed<THREE.Group>(modelGroup, 'rightLeg');
      if (glbRightLeg) vis.rightLeg = glbRightLeg;
      const glbWeaponPivot = findNamed<THREE.Group>(modelGroup, 'weaponPivot');
      if (glbWeaponPivot) {
        vis.weaponPivot = glbWeaponPivot;
        vis.restWeaponZ = glbWeaponPivot.position.z;
      }

      // Mantis legs pivot at the root origin with absolute-Y children; re-pivot
      // at hip height so syncVisuals' leg-swing rotates around the hip.
      if (unit.role === 'mantis') {
        for (const leg of [vis.leftLeg, vis.rightLeg]) {
          leg.position.set(0, 1.0, 0);
          for (const child of leg.children) child.position.y -= 1.0;
        }
      }

      // Only the Goliath has a rear weakspot; other GLBs ship an empty rearCore node.
      vis.rearCore =
        unit.role === 'goliath' ? findNamed<THREE.Object3D>(modelGroup, 'rearCore') : null;

      // Rebind striker dash thruster flame onto mounted GLB body so Ren's dash trail renders on the real mech
      if (unit.role === 'striker') {
        const glbFlame = new THREE.Mesh(
          new THREE.ConeGeometry(0.24, 0.85, 5),
          new THREE.MeshBasicMaterial({ color: 0x52f2ff, transparent: true, opacity: 0.88 })
        );
        glbFlame.name = 'thrusterFlame';
        glbFlame.rotation.x = -Math.PI / 2;
        glbFlame.position.set(0, 0.42, -0.82);
        glbFlame.visible = false;
        vis.body.add(glbFlame);
        vis.thrusterFlame = glbFlame;
      } else {
        vis.thrusterFlame = null;
      }

      vis.hitMeshes = hitMeshes;
      vis.originalEmissives = hitMeshes.map((m) => {
        const mat = m.material as THREE.MeshStandardMaterial;
        return mat.emissive ? mat.emissive.clone() : new THREE.Color(0x000000);
      });
      vis.originalEmissiveIntensities = hitMeshes.map((m) => {
        const mat = m.material as THREE.MeshStandardMaterial;
        return mat.emissive ? mat.emissiveIntensity : 0;
      });
      vis.modelLoaded = true;
      vis.modelError = null;
      onLoaded?.();
    })
    .catch((err: unknown) => {
      vis.modelError = err instanceof Error ? err.message : String(err);
      console.warn(`[mechBuilder] GLB load failed for ${unit.id}; keeping procedural fallback.`, err);
      throw err;
    });
  pendingLoads.add(task);
  void task.catch(() => undefined).finally(() => pendingLoads.delete(task));
  return task;
}

export function buildUnitVisual(
  unit: UnitState,
  textures: GameTextures,
  onModelLoaded?: () => void
): UnitVisual {
  const root = new THREE.Group();
  // Procedural fallback lives here so the GLB swap can drop it in one remove().
  // Selection/cover/shield/flank/stun/hitbox stay directly on root (see below).
  const placeholderGroup = new THREE.Group();
  root.add(placeholderGroup);
  const body = new THREE.Group();
  const leftLeg = new THREE.Group();
  const rightLeg = new THREE.Group();
  const weaponPivot = new THREE.Group();
  const hitMeshes: THREE.Mesh[] = [];

  const armorTex = unit.faction === 'ally' ? textures.mechArmor : textures.alienChitin;
  const darkJointMat = makeMat(0x283044, undefined, 0x000000, 0, 0.82, 0.35);

  let thrusterFlame: THREE.Mesh | null = null;
  let shieldWall: THREE.Mesh | null = null;
  let aegisTeamWall: THREE.Mesh | null = null;
  let rearCore: THREE.Object3D | null = null;
  let flankZone: THREE.Mesh | null = null;

  if (unit.role === 'striker') {
    // === KESTREL-01 (REN — Cobalt / White / Crimson Agile Striker) ===
    const primary = makeMat(0x2864d8, armorTex, 0x0a1c42, 0.12, 0.58, 0.22);
    const white = makeMat(0xf4f7fc, armorTex, 0x162236, 0.08, 0.55, 0.16);
    const crimson = makeMat(0xe5393d, armorTex, 0x3b080a, 0.15, 0.55, 0.2);
    const visor = makeMat(0x52f7ff, undefined, 0x45f2ff, 1.5, 0.2, 0.1);

    leftLeg.position.set(-0.34, 0.88, 0);
    rightLeg.position.set(0.34, 0.88, 0);
    for (const leg of [leftLeg, rightLeg]) {
      addBox(leg, 0.28, 0.52, 0.32, 0, -0.22, 0, white, hitMeshes);
      addBox(leg, 0.32, 0.45, 0.44, 0, -0.62, 0.06, primary, hitMeshes);
      addBox(leg, 0.34, 0.16, 0.56, 0, -0.82, 0.12, darkJointMat, hitMeshes);
      placeholderGroup.add(leg);
    }

    body.position.set(0, 1.05, 0);
    addBox(body, 0.72, 0.34, 0.56, 0, 0.02, 0, darkJointMat, hitMeshes);
    addBox(body, 0.96, 0.68, 0.72, 0, 0.48, 0, primary, hitMeshes);
    addBox(body, 0.64, 0.44, 0.78, 0, 0.52, 0.04, white, hitMeshes);
    addBox(body, 0.44, 0.44, 0.58, -0.68, 0.72, 0, crimson, hitMeshes);
    addBox(body, 0.44, 0.44, 0.58, 0.68, 0.72, 0, crimson, hitMeshes);
    addBox(body, 0.42, 0.36, 0.44, 0, 1.02, 0.04, white, hitMeshes);
    addBox(body, 0.36, 0.12, 0.08, 0, 1.02, 0.25, visor, hitMeshes);
    const finL = addBox(body, 0.36, 0.08, 0.06, -0.18, 1.24, 0.16, makeMat(0xffc947, undefined, 0xffa020, 0.4));
    finL.rotation.z = 0.42;
    const finR = addBox(body, 0.36, 0.08, 0.06, 0.18, 1.24, 0.16, makeMat(0xffc947, undefined, 0xffa020, 0.4));
    finR.rotation.z = -0.42;
    addBox(body, 0.66, 0.52, 0.36, 0, 0.54, -0.48, darkJointMat, hitMeshes);

    thrusterFlame = new THREE.Mesh(
      new THREE.ConeGeometry(0.26, 0.9, 5),
      new THREE.MeshBasicMaterial({ color: 0x52f2ff, transparent: true, opacity: 0.88 })
    );
    thrusterFlame.rotation.x = -Math.PI / 2;
    thrusterFlame.position.set(0, 0.45, -1.0);
    body.add(thrusterFlame);

    weaponPivot.position.set(0.68, 0.44, 0.25);
    addBox(weaponPivot, 0.24, 0.24, 0.52, 0, -0.12, 0.1, white, hitMeshes);
    addBox(weaponPivot, 0.22, 0.26, 0.98, 0, -0.05, 0.68, darkJointMat, hitMeshes);
    addBox(weaponPivot, 0.14, 0.14, 0.45, 0, -0.05, 1.24, makeMat(0xffae47, undefined, 0xff7b29, 0.5));
    body.add(weaponPivot);
    addBox(body, 0.24, 0.56, 0.28, -0.68, 0.28, 0.14, white, hitMeshes);
    placeholderGroup.add(body);
  } else if (unit.role === 'guardian') {
    // === BASTION-04 (KURUMI — Ivory / MBMF Teal / Warm Honey-Gold Aegis) ===
    const ivory = makeMat(0xf4f6f9, armorTex, 0x162230, 0.08, 0.56, 0.16);
    const teal = makeMat(0x217a82, armorTex, 0x07262b, 0.12, 0.58, 0.22);
    const amber = makeMat(0xf5bc42, armorTex, 0x3b2305, 0.14, 0.52, 0.24);
    const visor = makeMat(0x38f2dc, undefined, 0x38f2dc, 1.5, 0.2, 0.1);

    leftLeg.position.set(-0.46, 0.9, 0);
    rightLeg.position.set(0.46, 0.9, 0);
    for (const leg of [leftLeg, rightLeg]) {
      addBox(leg, 0.42, 0.54, 0.48, 0, -0.22, 0, teal, hitMeshes);
      addBox(leg, 0.48, 0.46, 0.62, 0, -0.64, 0.05, ivory, hitMeshes);
      addBox(leg, 0.52, 0.18, 0.72, 0, -0.84, 0.1, darkJointMat, hitMeshes);
      placeholderGroup.add(leg);
    }

    body.position.set(0, 1.08, 0);
    addBox(body, 1.26, 0.86, 0.94, 0, 0.5, 0, ivory, hitMeshes);
    addBox(body, 0.84, 0.52, 1.02, 0, 0.54, 0.04, teal, hitMeshes);
    addBox(body, 0.56, 0.56, 0.72, -0.84, 0.76, 0, amber, hitMeshes);
    addBox(body, 0.56, 0.56, 0.72, 0.84, 0.76, 0, amber, hitMeshes);
    addBox(body, 0.48, 0.34, 0.52, 0, 1.08, 0.06, ivory, hitMeshes);
    addBox(body, 0.42, 0.14, 0.08, 0, 1.08, 0.32, visor, hitMeshes);

    // Massive Tower Shield
    addBox(body, 0.22, 1.52, 0.98, -1.04, 0.36, 0.44, ivory, hitMeshes);
    addBox(body, 0.26, 1.18, 0.54, -1.08, 0.36, 0.46, teal, hitMeshes);
    addBox(body, 0.28, 0.98, 0.1, -1.1, 0.36, 0.72, visor, hitMeshes);

    weaponPivot.position.set(0.84, 0.45, 0.22);
    addBox(weaponPivot, 0.3, 0.32, 1.72, 0, 0, 0.78, darkJointMat, hitMeshes);
    addBox(weaponPivot, 0.16, 0.16, 1.46, 0, 0.1, 0.92, visor, hitMeshes);
    body.add(weaponPivot);
    placeholderGroup.add(body);

    // Deployable Wide Team Aegis Shield Wall (visible when aegisWallTimer > 0!)
    aegisTeamWall = new THREE.Mesh(
      new THREE.BoxGeometry(4.2, 2.25, 0.16),
      new THREE.MeshBasicMaterial({
        color: 0x38e6d0,
        transparent: true,
        opacity: 0.48,
        side: THREE.DoubleSide,
      })
    );
    aegisTeamWall.position.set(0, 1.25, 1.55);
    aegisTeamWall.visible = false;
    root.add(aegisTeamWall);
  } else if (unit.role === 'ranged') {
    // === VALKYRIE-07 (MANAMI — Charcoal / Rose-Magenta / Warm Gold Artillery) ===
    const rose = makeMat(0xe2508e, armorTex, 0x420b25, 0.16, 0.54, 0.22);
    const gold = makeMat(0xf4be44, armorTex, 0x452806, 0.16, 0.52, 0.24);
    const charcoal = makeMat(0x363e54, armorTex, 0x101424, 0.12, 0.62, 0.28);
    const visor = makeMat(0xff77c8, undefined, 0xff52b8, 1.5, 0.2, 0.1);

    leftLeg.position.set(-0.32, 0.9, 0);
    rightLeg.position.set(0.32, 0.9, 0);
    for (const leg of [leftLeg, rightLeg]) {
      const thigh = addBox(leg, 0.22, 0.5, 0.26, 0, -0.2, -0.06, charcoal, hitMeshes);
      thigh.rotation.x = 0.32;
      const shin = addBox(leg, 0.2, 0.56, 0.24, 0, -0.62, 0.08, rose, hitMeshes);
      shin.rotation.x = -0.25;
      addBox(leg, 0.28, 0.14, 0.48, 0, -0.84, 0.12, darkJointMat, hitMeshes);
      placeholderGroup.add(leg);
    }

    body.position.set(0, 1.05, 0);
    addBox(body, 0.82, 0.62, 0.66, 0, 0.44, 0, charcoal, hitMeshes);
    addBox(body, 0.56, 0.42, 0.72, 0, 0.46, 0.04, rose, hitMeshes);
    addBox(body, 0.5, 0.34, 0.48, 0, 0.92, 0.06, charcoal, hitMeshes);
    addBox(body, 0.42, 0.16, 0.1, 0, 0.94, 0.3, visor, hitMeshes);
    weaponPivot.position.set(0, 0.98, -0.22);
    addBox(weaponPivot, 0.44, 0.5, 0.58, -0.58, 0.18, 0, charcoal, hitMeshes);
    addBox(weaponPivot, 0.44, 0.5, 0.58, 0.58, 0.18, 0, charcoal, hitMeshes);
    addBox(weaponPivot, 0.34, 0.36, 0.08, -0.58, 0.18, 0.3, makeMat(0xffc947, undefined, 0xffa020, 0.8));
    addBox(weaponPivot, 0.34, 0.36, 0.08, 0.58, 0.18, 0.3, makeMat(0xffc947, undefined, 0xffa020, 0.8));
    body.add(weaponPivot);
    addBox(body, 0.22, 0.48, 0.24, -0.56, 0.28, 0.16, gold, hitMeshes);
    addBox(body, 0.22, 0.48, 0.24, 0.56, 0.28, 0.16, gold, hitMeshes);
    placeholderGroup.add(body);
  } else if (unit.role === 'support') {
    // === SERAPH-09 (SIMONE — Lavender / Ivory / Rose-Pink Ribbon & Gold Trim) ===
    // Placeholder low-poly build; upgraded to a Blender GLB in the next pass.
    const lavender = makeMat(0xa38ad8, armorTex, 0x2a1a52, 0.14, 0.58, 0.22);
    const ivory = makeMat(0xf3ecf4, armorTex, 0x2a2030, 0.1, 0.55, 0.16);
    const rose = makeMat(0xea85b4, armorTex, 0x4a1030, 0.16, 0.54, 0.2);
    const gold = makeMat(0xd7ae54, armorTex, 0x452806, 0.16, 0.52, 0.24);
    const visor = makeMat(0xcdb4ff, undefined, 0xcdb4ff, 1.6, 0.2, 0.1);

    leftLeg.position.set(-0.34, 0.9, 0);
    rightLeg.position.set(0.34, 0.9, 0);
    for (const leg of [leftLeg, rightLeg]) {
      addBox(leg, 0.26, 0.52, 0.3, 0, -0.22, 0, ivory, hitMeshes);
      addBox(leg, 0.3, 0.46, 0.42, 0, -0.62, 0.06, lavender, hitMeshes);
      addBox(leg, 0.32, 0.16, 0.54, 0, -0.82, 0.12, darkJointMat, hitMeshes);
      placeholderGroup.add(leg);
    }

    body.position.set(0, 1.05, 0);
    addBox(body, 0.78, 0.62, 0.62, 0, 0.44, 0, lavender, hitMeshes);
    addBox(body, 0.56, 0.42, 0.7, 0, 0.46, 0.04, ivory, hitMeshes);
    addBox(body, 0.5, 0.34, 0.48, 0, 0.92, 0.06, lavender, hitMeshes);
    addBox(body, 0.42, 0.16, 0.1, 0, 0.94, 0.3, visor, hitMeshes);
    // Crescent crest above the helmet
    const crest = addBox(body, 0.1, 0.34, 0.08, 0, 1.22, 0.1, gold, hitMeshes);
    crest.rotation.z = 0.35;
    // Curved shoulder shells with rose-pink ribbon fins
    addBox(body, 0.5, 0.42, 0.56, -0.66, 0.72, 0, lavender, hitMeshes);
    addBox(body, 0.5, 0.42, 0.56, 0.66, 0.72, 0, lavender, hitMeshes);
    const ribbonL = addBox(body, 0.08, 0.62, 0.3, -0.94, 0.62, -0.1, rose, hitMeshes);
    ribbonL.rotation.z = 0.28;
    const ribbonR = addBox(body, 0.08, 0.62, 0.3, 0.94, 0.62, -0.1, rose, hitMeshes);
    ribbonR.rotation.z = -0.28;
    // Twin spiral-like thruster pods on the backpack
    for (const sx of [-1, 1]) {
      const pod = addBox(body, 0.3, 0.62, 0.42, sx * 0.42, 0.52, -0.52, darkJointMat, hitMeshes);
      pod.rotation.x = sx * 0.18;
      addBox(body, 0.2, 0.2, 0.1, sx * 0.42, 0.28, -0.74, visor, hitMeshes);
    }
    addBox(body, 0.22, 0.48, 0.24, -0.56, 0.28, 0.16, gold, hitMeshes);
    addBox(body, 0.22, 0.48, 0.24, 0.56, 0.28, 0.16, gold, hitMeshes);

    // Long shoulder-mounted Crescent Pulse Scythe (blade projects above the shoulder)
    weaponPivot.position.set(0.66, 0.78, 0.1);
    addBox(weaponPivot, 0.16, 0.16, 0.16, 0, 0, 0, darkJointMat, hitMeshes);
    const scytheBlade = addBox(weaponPivot, 0.08, 1.5, 0.34, 0, 0.85, 0, visor, hitMeshes);
    scytheBlade.rotation.z = 0.22;
    addBox(weaponPivot, 0.1, 0.5, 0.1, 0, 0.1, 0, gold, hitMeshes);
    body.add(weaponPivot);
    placeholderGroup.add(body);
  } else if (unit.role === 'goliath') {
    // === DREADNOUGHT GOLIATH ===
    const obsidian = makeMat(0x4b2f6e, armorTex, 0x3b0d57, 0.5);
    const trimMat = makeMat(0x6c4299, armorTex, 0x48116e, 0.48);
    const eyeMat = makeMat(0xff47a8, undefined, 0xff298d, 2.2, 0.2, 0.1);
    const coreMat = makeMat(0xffd24c, undefined, 0xff9d1c, 2.4, 0.2, 0.1);

    leftLeg.position.set(-0.85, 1.05, 0);
    rightLeg.position.set(0.85, 1.05, 0);
    for (const leg of [leftLeg, rightLeg]) {
      addBox(leg, 0.54, 0.72, 0.66, 0, -0.28, 0, obsidian, hitMeshes);
      addBox(leg, 0.64, 0.58, 0.86, 0, -0.78, 0.08, trimMat, hitMeshes);
      placeholderGroup.add(leg);
    }

    body.position.set(0, 1.25, 0);
    addBox(body, 2.1, 1.28, 1.6, 0, 0.7, 0, obsidian, hitMeshes);
    addBox(body, 2.45, 1.42, 0.46, 0, 0.7, 0.9, trimMat, hitMeshes);
    addBox(body, 1.75, 0.26, 0.14, 0, 1.08, 1.15, eyeMat, hitMeshes);

    // UNMISTAKABLE GLOWING GOLDEN REAR REACTOR CORE!
    const rearCoreMesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.66, 0), coreMat);
    rearCoreMesh.position.set(0, 0.82, -1.08);
    body.add(rearCoreMesh);
    rearCore = rearCoreMesh;
    hitMeshes.push(rearCoreMesh);

    weaponPivot.position.set(0, 1.4, 0.18);
    addBox(weaponPivot, 0.48, 0.44, 1.38, -0.78, 0.14, 0.45, obsidian, hitMeshes);
    addBox(weaponPivot, 0.48, 0.44, 1.38, 0.78, 0.14, 0.45, obsidian, hitMeshes);
    body.add(weaponPivot);
    placeholderGroup.add(body);

    // Impervious Frontal Shield Wall (vanishes completely when shattered!)
    const wallGeo = new THREE.CylinderGeometry(2.05, 2.05, 2.0, 16, 1, true, -Math.PI * 0.41, Math.PI * 0.82);
    shieldWall = new THREE.Mesh(
      wallGeo,
      new THREE.MeshBasicMaterial({
        color: 0xff3ca6,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.4,
      })
    );
    shieldWall.position.y = 1.15;
    root.add(shieldWall);

    // Golden Rear Weakspot Wedge on Ground
    const flankGeo = new THREE.RingGeometry(1.65, 2.65, 16, 1, Math.PI * 0.58, Math.PI * 0.84);
    flankGeo.rotateX(-Math.PI / 2);
    flankGeo.rotateY(Math.PI / 2);
    flankZone = new THREE.Mesh(
      flankGeo,
      new THREE.MeshBasicMaterial({
        color: 0xffcf45,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.28,
      })
    );
    flankZone.position.y = 0.06;
    root.add(flankZone);
  } else if (unit.role === 'mantis') {
    // === RAZOR-MANTIS ===
    const chitin = makeMat(0x572a7a, armorTex, 0x450d66, 0.55);
    const blade = makeMat(0xff4275, undefined, 0xff2968, 2.1, 0.2, 0.1);

    leftLeg.position.set(-0.36, 0.9, 0);
    rightLeg.position.set(0.36, 0.9, 0);
    for (const leg of [leftLeg, rightLeg]) {
      const s = addBox(leg, 0.2, 0.92, 0.26, 0, -0.44, 0, chitin, hitMeshes);
      s.rotation.x = 0.2;
      placeholderGroup.add(leg);
    }

    body.position.set(0, 1.02, 0);
    const thorax = addBox(body, 0.82, 0.62, 1.04, 0, 0.46, 0.05, chitin, hitMeshes);
    thorax.rotation.x = 0.22;
    addBox(body, 0.46, 0.26, 0.56, 0, 0.68, 0.58, blade, hitMeshes);
    weaponPivot.position.set(0, 0.36, 0.38);
    addBox(weaponPivot, 0.14, 0.22, 1.32, -0.56, 0, 0.5, blade, hitMeshes);
    addBox(weaponPivot, 0.14, 0.22, 1.32, 0.56, 0, 0.5, blade, hitMeshes);
    body.add(weaponPivot);
    placeholderGroup.add(body);
  } else {
    // === WEAVER PRISM ===
    const isMortar = isMortarUnitId(unit.id);
    const obsidian = makeMat(0x462d6e, armorTex, 0x3b1469, 0.55);
    const coreColor = isMortar ? 0xff8a47 : 0xde7aff;
    const core = makeMat(coreColor, undefined, coreColor, 2.3, 0.2, 0.1);
    body.position.set(0, 2.15, 0);
    const hull = new THREE.Mesh(new THREE.OctahedronGeometry(0.76, 0), obsidian);
    hull.castShadow = true;
    body.add(hull);
    hitMeshes.push(hull);

    const halo = new THREE.Mesh(new THREE.TorusGeometry(1.02, 0.08, 5, 12), core);
    halo.rotation.x = Math.PI / 2;
    body.add(halo);
    hitMeshes.push(halo);

    weaponPivot.position.set(0, -0.1, 0.45);
    addBox(weaponPivot, 0.18, 0.18, 0.98, 0, 0, 0.44, core, hitMeshes);
    body.add(weaponPivot);
    placeholderGroup.add(body);
  }

  // Normalize placeholder group height to authoritative body height when specified
  if (unit.height !== undefined && unit.height > 0.1) {
    placeholderGroup.updateMatrixWorld(true);
    const pBox = new THREE.Box3().setFromObject(placeholderGroup);
    const pH = pBox.max.y - pBox.min.y;
    if (Number.isFinite(pH) && pH > 0.05) {
      const s = unit.height / pH;
      placeholderGroup.scale.setScalar(s);
      placeholderGroup.position.y = -pBox.min.y * s;
    }
  }
  const visualHeight = unit.height ?? (unit.role === 'goliath' ? 2.8 : 2.3);

  // Ground selection / faction ring (authoritative body radius)
  const ringColor = unit.faction === 'ally' ? 0x4fe6ff : 0xff3f9b;
  const ringGeo = new THREE.RingGeometry(unit.radius * 0.96, unit.radius * 1.18, 24);
  ringGeo.rotateX(-Math.PI / 2);
  const selectionRing = new THREE.Mesh(
    ringGeo,
    new THREE.MeshBasicMaterial({
      color: ringColor,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: unit.faction === 'ally' ? 0.55 : 0.35,
    })
  );
  selectionRing.position.y = 0.03;
  root.add(selectionRing);

  // Outer luminous ring for actively selected player (brightest tier of 3D highlight ladder)
  const outerRingGeo = new THREE.RingGeometry(unit.radius * 1.18, unit.radius * 1.38, 28);
  outerRingGeo.rotateX(-Math.PI / 2);
  const outerSelectionRing = new THREE.Mesh(
    outerRingGeo,
    new THREE.MeshBasicMaterial({
      color: 0x8ef4ff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    })
  );
  outerSelectionRing.position.y = 0.034;
  outerSelectionRing.visible = false;
  root.add(outerSelectionRing);

  const outlineMaterial = OUTLINE_MAT.clone();

  // Subtle green cover ring on ground
  const coverGeo = new THREE.RingGeometry(unit.radius * 0.72, unit.radius * 0.94, 16);
  coverGeo.rotateX(-Math.PI / 2);
  const coverAura = new THREE.Mesh(
    coverGeo,
    new THREE.MeshBasicMaterial({
      color: 0x44f2a8,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0,
    })
  );
  coverAura.position.y = 0.025;
  root.add(coverAura);

  // Stun halo spinning above broken units (crystal clear visual status!)
  const stunHalo = new THREE.Mesh(
    new THREE.TorusGeometry(unit.radius * 0.82, 0.05, 5, 16),
    new THREE.MeshBasicMaterial({ color: 0xffd24c, transparent: true, opacity: 0.95 })
  );
  stunHalo.rotation.x = Math.PI / 2;
  stunHalo.position.y = visualHeight + 0.25;
  stunHalo.visible = false;
  root.add(stunHalo);

  // Invisible click cylinder matching authoritative body dimensions
  const hitbox = new THREE.Mesh(
    new THREE.CylinderGeometry(unit.radius * 1.15, unit.radius * 1.15, Math.max(0.9, visualHeight), 10),
    new THREE.MeshBasicMaterial({ visible: false })
  );
  hitbox.position.y = Math.max(0.45, visualHeight * 0.5);
  root.add(hitbox);

  // Hide legacy master shield / flank rings when driving from v5 authoritative telegraphs
  if (shieldWall) shieldWall.visible = false;
  if (flankZone) flankZone.visible = false;
  if (aegisTeamWall) aegisTeamWall.visible = false;

  const originalEmissives = hitMeshes.map((m) => {
    const mat = m.material as THREE.MeshStandardMaterial;
    return mat.emissive ? mat.emissive.clone() : new THREE.Color(0x000000);
  });
  const originalEmissiveIntensities = hitMeshes.map((m) => {
    const mat = m.material as THREE.MeshStandardMaterial;
    return mat.emissive ? mat.emissiveIntensity : 0;
  });

  root.traverse((obj) => {
    obj.userData.unitId = unit.id;
  });

  const modelUrl = modelUrlForUnit(unit);
  const vis: UnitVisual = {
    root,
    body,
    leftLeg,
    rightLeg,
    weaponPivot,
    selectionRing,
    outerSelectionRing,
    outlineMaterial,
    coverAura,
    shieldWall,
    aegisTeamWall,
    rearCore,
    flankZone,
    thrusterFlame,
    stunHalo,
    hitMeshes,
    originalEmissives,
    originalEmissiveIntensities,
    // Fallback rest transforms so animation works before (and if) the GLB loads.
    restBodyY: body.position.y,
    restWeaponZ: weaponPivot.position.z,
    modelUrl,
    modelLoaded: false,
    modelError: null,
    modelPromise: Promise.resolve(),
  };

  vis.modelPromise = loadUnitModel(unit, vis, placeholderGroup, onModelLoaded);
  return vis;
}

/**
 * Dispose all per-unit GPU geometries & materials owned by a UnitVisual.
 * NEVER disposes shared cached GLB base geometries in `gltfCache`, shared `GameTextures` maps,
 * or the module-level `OUTLINE_MAT` prototype.
 */
export function disposeUnitVisual(vis: UnitVisual): void {
  const disposedGeos = new Set<THREE.BufferGeometry>();
  const disposedMats = new Set<THREE.Material>();

  const disposeGeo = (geo: THREE.BufferGeometry | null | undefined): void => {
    if (geo && !disposedGeos.has(geo)) {
      disposedGeos.add(geo);
      geo.dispose();
    }
  };
  const disposeMat = (mat: THREE.Material | THREE.Material[] | null | undefined): void => {
    if (!mat) return;
    const list = Array.isArray(mat) ? mat : [mat];
    for (const m of list) {
      if (m && m !== OUTLINE_MAT && !disposedMats.has(m)) {
        disposedMats.add(m);
        m.dispose();
      }
    }
  };

  vis.root.userData.disposed = true;

  // Dispose direct non-modelGroup children (selection rings, coverAura, stunHalo, shields, hitbox, unswapped placeholderGroup)
  for (const child of vis.root.children) {
    if (child === vis.modelGroup) continue;
    child.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        disposeGeo(obj.geometry);
        disposeMat(obj.material);
      }
    });
  }

  // Explicitly dispose tracked per-unit overlay meshes in case any were detached
  for (const overlay of [
    vis.selectionRing,
    vis.outerSelectionRing,
    vis.coverAura,
    vis.stunHalo,
    vis.flankZone,
    vis.shieldWall,
    vis.aegisTeamWall,
    vis.thrusterFlame,
  ]) {
    if (overlay) {
      disposeGeo(overlay.geometry);
      disposeMat(overlay.material);
    }
  }

  // Inside mounted GLB modelGroup: dispose per-unit cloned materials, cloned _outline geometries, and striker thrusterFlame
  // NEVER dispose shared cached GLB base geometries!
  if (vis.modelGroup) {
    vis.modelGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        if (obj.name.endsWith('_outline') || obj === vis.thrusterFlame || obj.name === 'thrusterFlame') {
          disposeGeo(obj.geometry);
        }
        disposeMat(obj.material);
      }
    });
  }

  for (const mesh of vis.hitMeshes) {
    disposeMat(mesh.material);
  }
  disposeMat(vis.outlineMaterial);
}
