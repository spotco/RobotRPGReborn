import * as THREE from 'three';
import { GameTextures } from './textures';
import { UnitState } from './types';

export interface UnitVisual {
  root: THREE.Group;
  body: THREE.Group;
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  weaponPivot: THREE.Group;
  selectionRing: THREE.Mesh;
  coverAura: THREE.Mesh;
  shieldWall: THREE.Mesh | null;
  aegisTeamWall: THREE.Mesh | null;
  rearCore: THREE.Mesh | null;
  flankZone: THREE.Mesh | null;
  thrusterFlame: THREE.Mesh | null;
  stunHalo: THREE.Mesh;
  hitMeshes: THREE.Mesh[];
  originalEmissives: THREE.Color[];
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

export function buildUnitVisual(unit: UnitState, textures: GameTextures): UnitVisual {
  const root = new THREE.Group();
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
  let rearCore: THREE.Mesh | null = null;
  let flankZone: THREE.Mesh | null = null;

  if (unit.role === 'striker') {
    // === KESTREL-01 (HARU — Cobalt / White / Crimson Agile Striker) ===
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
      root.add(leg);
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
    root.add(body);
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
      root.add(leg);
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
    root.add(body);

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
  } else if (unit.role === 'support') {
    // === VALKYRIE-07 (SAYA — Charcoal / Rose-Magenta / Warm Gold Artillery) ===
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
      root.add(leg);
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
    root.add(body);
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
      root.add(leg);
    }

    body.position.set(0, 1.25, 0);
    addBox(body, 2.1, 1.28, 1.6, 0, 0.7, 0, obsidian, hitMeshes);
    addBox(body, 2.45, 1.42, 0.46, 0, 0.7, 0.9, trimMat, hitMeshes);
    addBox(body, 1.75, 0.26, 0.14, 0, 1.08, 1.15, eyeMat, hitMeshes);

    // UNMISTAKABLE GLOWING GOLDEN REAR REACTOR CORE!
    rearCore = new THREE.Mesh(new THREE.OctahedronGeometry(0.66, 0), coreMat);
    rearCore.position.set(0, 0.82, -1.08);
    body.add(rearCore);
    hitMeshes.push(rearCore);

    weaponPivot.position.set(0, 1.4, 0.18);
    addBox(weaponPivot, 0.48, 0.44, 1.38, -0.78, 0.14, 0.45, obsidian, hitMeshes);
    addBox(weaponPivot, 0.48, 0.44, 1.38, 0.78, 0.14, 0.45, obsidian, hitMeshes);
    body.add(weaponPivot);
    root.add(body);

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
      root.add(leg);
    }

    body.position.set(0, 1.02, 0);
    const thorax = addBox(body, 0.82, 0.62, 1.04, 0, 0.46, 0.05, chitin, hitMeshes);
    thorax.rotation.x = 0.22;
    addBox(body, 0.46, 0.26, 0.56, 0, 0.68, 0.58, blade, hitMeshes);
    weaponPivot.position.set(0, 0.36, 0.38);
    addBox(weaponPivot, 0.14, 0.22, 1.32, -0.56, 0, 0.5, blade, hitMeshes);
    addBox(weaponPivot, 0.14, 0.22, 1.32, 0.56, 0, 0.5, blade, hitMeshes);
    body.add(weaponPivot);
    root.add(body);
  } else {
    // === WEAVER PRISM ===
    const isMortar = unit.id === 'enemy_weaver_mortar';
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
    root.add(body);
  }

  // Ground selection / faction ring
  const ringColor = unit.faction === 'ally' ? 0x4fe6ff : 0xff3f9b;
  const ringGeo = new THREE.RingGeometry(unit.radius * 0.98, unit.radius * 1.24, 6);
  ringGeo.rotateX(-Math.PI / 2);
  const selectionRing = new THREE.Mesh(
    ringGeo,
    new THREE.MeshBasicMaterial({
      color: ringColor,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: unit.faction === 'ally' ? 0.45 : 0.25,
    })
  );
  selectionRing.position.y = 0.05;
  root.add(selectionRing);

  // Subtle green cover ring on ground
  const coverGeo = new THREE.RingGeometry(unit.radius * 0.72, unit.radius * 0.95, 12);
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
  coverAura.position.y = 0.04;
  root.add(coverAura);

  // Stun halo spinning above stunned units (crystal clear visual status!)
  const stunHalo = new THREE.Mesh(
    new THREE.TorusGeometry(unit.radius * 0.78, 0.08, 4, 8),
    new THREE.MeshBasicMaterial({ color: 0xffd24c, transparent: true, opacity: 0.95 })
  );
  stunHalo.rotation.x = Math.PI / 2;
  stunHalo.position.y = unit.role === 'goliath' ? 3.2 : 2.7;
  stunHalo.visible = false;
  root.add(stunHalo);

  // Generous invisible click cylinder
  const hitbox = new THREE.Mesh(
    new THREE.CylinderGeometry(unit.radius * 1.3, unit.radius * 1.3, 2.8, 8),
    new THREE.MeshBasicMaterial({ visible: false })
  );
  hitbox.position.y = 1.4;
  root.add(hitbox);

  const originalEmissives = hitMeshes.map((m) => {
    const mat = m.material as THREE.MeshStandardMaterial;
    return mat.emissive ? mat.emissive.clone() : new THREE.Color(0x000000);
  });

  root.traverse((obj) => {
    obj.userData.unitId = unit.id;
  });

  return {
    root,
    body,
    leftLeg,
    rightLeg,
    weaponPivot,
    selectionRing,
    coverAura,
    shieldWall,
    aegisTeamWall,
    rearCore,
    flankZone,
    thrusterFlame,
    stunHalo,
    hitMeshes,
    originalEmissives,
  };
}
