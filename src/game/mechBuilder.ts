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
  shieldArc: THREE.Mesh | null;
  flankZone: THREE.Mesh | null;
  thrusterFlame: THREE.Mesh | null;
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
    flatShading: true, // Stylized crisp low-poly faceted look!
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
  root.userData.unitId = unit.id;

  const body = new THREE.Group();
  const leftLeg = new THREE.Group();
  const rightLeg = new THREE.Group();
  const weaponPivot = new THREE.Group();
  const hitMeshes: THREE.Mesh[] = [];

  const armorTex = unit.faction === 'ally' ? textures.mechArmor : textures.alienChitin;
  const darkJointMat = makeMat(0x232a3c, undefined, 0x000000, 0, 0.85, 0.35);

  let thrusterFlame: THREE.Mesh | null = null;
  let shieldArc: THREE.Mesh | null = null;
  let flankZone: THREE.Mesh | null = null;

  if (unit.role === 'striker') {
    // === KESTREL-01 (RENJI): Agile cobalt/white mech with crimson shoulders & V-fin ===
    const primary = makeMat(0x2f6be0, armorTex, 0x081633, 0.15);
    const white = makeMat(0xeef4ff, armorTex, 0x101828, 0.1);
    const crimson = makeMat(0xe83b3b, armorTex, 0x330808, 0.2);
    const visor = makeMat(0x52f2ff, undefined, 0x52f2ff, 1.4, 0.2, 0.1);

    // Legs
    leftLeg.position.set(-0.34, 0.88, 0);
    rightLeg.position.set(0.34, 0.88, 0);
    for (const leg of [leftLeg, rightLeg]) {
      addBox(leg, 0.28, 0.52, 0.32, 0, -0.22, 0, white, hitMeshes);
      addBox(leg, 0.32, 0.45, 0.44, 0, -0.62, 0.06, primary, hitMeshes);
      addBox(leg, 0.34, 0.16, 0.56, 0, -0.82, 0.12, darkJointMat, hitMeshes);
      root.add(leg);
    }

    // Torso & Head
    body.position.set(0, 1.05, 0);
    addBox(body, 0.72, 0.34, 0.56, 0, 0.02, 0, darkJointMat, hitMeshes);
    addBox(body, 0.96, 0.68, 0.72, 0, 0.48, 0, primary, hitMeshes);
    addBox(body, 0.64, 0.44, 0.78, 0, 0.52, 0.04, white, hitMeshes);
    // Crimson shoulder pauldrons
    addBox(body, 0.42, 0.44, 0.58, -0.68, 0.72, 0, crimson, hitMeshes);
    addBox(body, 0.42, 0.44, 0.58, 0.68, 0.72, 0, crimson, hitMeshes);
    // Head + V-fin crest
    addBox(body, 0.42, 0.36, 0.44, 0, 1.02, 0.04, white, hitMeshes);
    addBox(body, 0.36, 0.12, 0.08, 0, 1.02, 0.25, visor, hitMeshes);
    const finL = addBox(body, 0.36, 0.08, 0.06, -0.18, 1.24, 0.16, makeMat(0xffc947, undefined, 0xffa020, 0.5));
    finL.rotation.z = 0.42;
    const finR = addBox(body, 0.36, 0.08, 0.06, 0.18, 1.24, 0.16, makeMat(0xffc947, undefined, 0xffa020, 0.5));
    finR.rotation.z = -0.42;
    // Backpack thruster
    addBox(body, 0.66, 0.52, 0.36, 0, 0.54, -0.48, darkJointMat, hitMeshes);
    thrusterFlame = new THREE.Mesh(
      new THREE.ConeGeometry(0.24, 0.75, 5),
      new THREE.MeshBasicMaterial({ color: 0x52f2ff, transparent: true, opacity: 0.85 })
    );
    thrusterFlame.rotation.x = -Math.PI / 2;
    thrusterFlame.position.set(0, 0.45, -0.95);
    body.add(thrusterFlame);

    // Rotary Autocannon arm
    weaponPivot.position.set(0.68, 0.44, 0.25);
    addBox(weaponPivot, 0.24, 0.24, 0.52, 0, -0.12, 0.1, white, hitMeshes);
    addBox(weaponPivot, 0.22, 0.26, 0.98, 0, -0.05, 0.68, darkJointMat, hitMeshes);
    addBox(weaponPivot, 0.12, 0.12, 0.45, 0, -0.05, 1.24, makeMat(0xffae47, undefined, 0xff7b29, 0.6));
    body.add(weaponPivot);
    // Left stabilizer arm
    addBox(body, 0.24, 0.56, 0.28, -0.68, 0.28, 0.14, white, hitMeshes);
    root.add(body);
  } else if (unit.role === 'guardian') {
    // === BASTION-04 (SORA): Heavy ivory/amber fortress mech with tower shield & coil railgun ===
    const ivory = makeMat(0xe8eef5, armorTex, 0x101824, 0.1);
    const teal = makeMat(0x2c788f, armorTex, 0x06222c, 0.2);
    const amber = makeMat(0xf2a73b, armorTex, 0x331c04, 0.2);
    const visor = makeMat(0x4fe6ff, undefined, 0x4fe6ff, 1.5, 0.2, 0.1);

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
    // Armored sensor head
    addBox(body, 0.48, 0.34, 0.52, 0, 1.08, 0.06, ivory, hitMeshes);
    addBox(body, 0.42, 0.14, 0.08, 0, 1.08, 0.32, visor, hitMeshes);

    // Massive Left Tower Shield
    addBox(body, 0.2, 1.48, 0.96, -1.04, 0.36, 0.44, ivory, hitMeshes);
    addBox(body, 0.24, 1.15, 0.52, -1.08, 0.36, 0.46, teal, hitMeshes);
    addBox(body, 0.26, 0.95, 0.1, -1.1, 0.36, 0.72, visor, hitMeshes);

    // Heavy Railgun on Right
    weaponPivot.position.set(0.84, 0.45, 0.22);
    addBox(weaponPivot, 0.3, 0.32, 1.68, 0, 0, 0.78, darkJointMat, hitMeshes);
    addBox(weaponPivot, 0.14, 0.14, 1.42, 0, 0.1, 0.92, visor, hitMeshes);
    body.add(weaponPivot);
    root.add(body);

    // Subtle frontal Aegis shield arc
    const arcGeo = new THREE.RingGeometry(1.15, 1.42, 16, 1, -Math.PI * 0.36, Math.PI * 0.72);
    arcGeo.rotateX(-Math.PI / 2);
    arcGeo.rotateY(Math.PI / 2);
    shieldArc = new THREE.Mesh(
      arcGeo,
      new THREE.MeshBasicMaterial({
        color: 0x4fe6ff,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.36,
      })
    );
    shieldArc.position.y = 0.08;
    root.add(shieldArc);
  } else if (unit.role === 'support') {
    // === VALKYRIE-07 (MIKA): Sleek yellow/charcoal reverse-joint recon + dorsal missile pods ===
    const gold = makeMat(0xffc942, armorTex, 0x5c3908, 0.36);
    const charcoal = makeMat(0x46526d, armorTex, 0x162038, 0.25);
    const visor = makeMat(0x44f2a8, undefined, 0x44f2a8, 1.6, 0.2, 0.1);

    leftLeg.position.set(-0.32, 0.9, 0);
    rightLeg.position.set(0.32, 0.9, 0);
    for (const leg of [leftLeg, rightLeg]) {
      const thigh = addBox(leg, 0.22, 0.5, 0.26, 0, -0.2, -0.06, charcoal, hitMeshes);
      thigh.rotation.x = 0.32;
      const shin = addBox(leg, 0.2, 0.56, 0.24, 0, -0.62, 0.08, gold, hitMeshes);
      shin.rotation.x = -0.25;
      addBox(leg, 0.28, 0.14, 0.48, 0, -0.84, 0.12, darkJointMat, hitMeshes);
      root.add(leg);
    }

    body.position.set(0, 1.05, 0);
    addBox(body, 0.82, 0.62, 0.66, 0, 0.44, 0, gold, hitMeshes);
    addBox(body, 0.5, 0.34, 0.48, 0, 0.92, 0.06, charcoal, hitMeshes);
    addBox(body, 0.42, 0.16, 0.1, 0, 0.94, 0.3, visor, hitMeshes);
    // Twin Dorsal Missile Pods (iconic silhouette!)
    weaponPivot.position.set(0, 0.98, -0.22);
    addBox(weaponPivot, 0.42, 0.48, 0.56, -0.58, 0.18, 0, charcoal, hitMeshes);
    addBox(weaponPivot, 0.42, 0.48, 0.56, 0.58, 0.18, 0, charcoal, hitMeshes);
    addBox(weaponPivot, 0.32, 0.34, 0.08, -0.58, 0.18, 0.29, makeMat(0xff6b57, undefined, 0xff5a36, 0.9));
    addBox(weaponPivot, 0.32, 0.34, 0.08, 0.58, 0.18, 0.29, makeMat(0xff6b57, undefined, 0xff5a36, 0.9));
    body.add(weaponPivot);
    // Repair dish arm
    addBox(body, 0.22, 0.48, 0.24, -0.56, 0.28, 0.16, gold, hitMeshes);
    addBox(body, 0.22, 0.48, 0.24, 0.56, 0.28, 0.16, gold, hitMeshes);
    root.add(body);
  } else if (unit.role === 'bulwark') {
    // === XENO-BULWARK: Massive obsidian biomechanical dreadnought with glowing frontal shield & magenta rear core! ===
    const obsidian = makeMat(0x4a2e6b, armorTex, 0x3b0d57, 0.52, 0.5, 0.3);
    const coreMat = makeMat(0xff47a8, undefined, 0xff298d, 2.2, 0.2, 0.1);
    const trimMat = makeMat(0x693f94, armorTex, 0x46106b, 0.48);

    leftLeg.position.set(-0.82, 1.05, 0);
    rightLeg.position.set(0.82, 1.05, 0);
    for (const leg of [leftLeg, rightLeg]) {
      addBox(leg, 0.52, 0.72, 0.64, 0, -0.28, 0, obsidian, hitMeshes);
      addBox(leg, 0.62, 0.58, 0.84, 0, -0.78, 0.08, trimMat, hitMeshes);
      root.add(leg);
    }

    body.position.set(0, 1.25, 0);
    addBox(body, 2.05, 1.24, 1.56, 0, 0.68, 0, obsidian, hitMeshes);
    // Angular armored prow / front shield plates
    addBox(body, 2.35, 1.38, 0.44, 0, 0.68, 0.88, trimMat, hitMeshes);
    addBox(body, 1.65, 0.26, 0.14, 0, 1.06, 1.12, coreMat, hitMeshes);
    // EXPOSED GLOWING REAR WEAKSPOT CORE (visually screams "FLANK ME!")
    const rearCore = new THREE.Mesh(new THREE.OctahedronGeometry(0.56, 0), coreMat);
    rearCore.position.set(0, 0.78, -0.98);
    body.add(rearCore);
    hitMeshes.push(rearCore);

    // Twin shoulder siege mortars
    weaponPivot.position.set(0, 1.38, 0.15);
    addBox(weaponPivot, 0.46, 0.42, 1.28, -0.76, 0.14, 0.42, obsidian, hitMeshes);
    addBox(weaponPivot, 0.46, 0.42, 1.28, 0.76, 0.14, 0.42, obsidian, hitMeshes);
    body.add(weaponPivot);
    root.add(body);

    // Vivid Frontal Plasma Shield Arc (visualizes the 80% frontal block!)
    const wallGeo = new THREE.CylinderGeometry(1.95, 1.95, 1.85, 14, 1, true, -Math.PI * 0.39, Math.PI * 0.78);
    shieldArc = new THREE.Mesh(
      wallGeo,
      new THREE.MeshBasicMaterial({
        color: 0xff3ca6,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.32,
      })
    );
    shieldArc.position.y = 1.15;
    root.add(shieldArc);

    // Golden-amber Rear Flank Vulnerability Wedge on the ground (shown brightly in Pause!)
    const flankGeo = new THREE.RingGeometry(1.55, 2.55, 14, 1, Math.PI * 0.6, Math.PI * 0.8);
    flankGeo.rotateX(-Math.PI / 2);
    flankGeo.rotateY(Math.PI / 2);
    flankZone = new THREE.Mesh(
      flankGeo,
      new THREE.MeshBasicMaterial({
        color: 0xffc63d,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.22,
      })
    );
    flankZone.position.y = 0.06;
    root.add(flankZone);
  } else if (unit.role === 'stalker') {
    // === STALKER LANCER: Lean insectoid hunter with glowing magenta blades ===
    const chitin = makeMat(0x522c75, armorTex, 0x420e61, 0.55);
    const blade = makeMat(0xff4aa8, undefined, 0xff298d, 2.0, 0.2, 0.1);

    leftLeg.position.set(-0.34, 0.86, 0);
    rightLeg.position.set(0.34, 0.86, 0);
    for (const leg of [leftLeg, rightLeg]) {
      const s = addBox(leg, 0.18, 0.88, 0.24, 0, -0.42, 0, chitin, hitMeshes);
      s.rotation.x = 0.18;
      root.add(leg);
    }

    body.position.set(0, 0.98, 0);
    const thorax = addBox(body, 0.74, 0.56, 0.96, 0, 0.44, 0.05, chitin, hitMeshes);
    thorax.rotation.x = 0.2;
    addBox(body, 0.42, 0.24, 0.52, 0, 0.66, 0.54, blade, hitMeshes);
    weaponPivot.position.set(0, 0.36, 0.36);
    addBox(weaponPivot, 0.12, 0.18, 1.12, -0.5, 0, 0.45, blade, hitMeshes);
    addBox(weaponPivot, 0.12, 0.18, 1.12, 0.5, 0, 0.45, blade, hitMeshes);
    body.add(weaponPivot);
    root.add(body);
  } else {
    // === NEEDLER DRONE: Hovering obsidian octahedron sniper with rotating violet energy halo ===
    const obsidian = makeMat(0x452d6b, armorTex, 0x3e156b, 0.55);
    const core = makeMat(0xe07dff, undefined, 0xc74dff, 2.2, 0.2, 0.1);
    body.position.set(0, 2.1, 0);
    const hull = new THREE.Mesh(new THREE.OctahedronGeometry(0.72, 0), obsidian);
    hull.castShadow = true;
    body.add(hull);
    hitMeshes.push(hull);

    const halo = new THREE.Mesh(new THREE.TorusGeometry(0.95, 0.07, 5, 12), core);
    halo.rotation.x = Math.PI / 2;
    body.add(halo);
    hitMeshes.push(halo);

    weaponPivot.position.set(0, -0.1, 0.45);
    addBox(weaponPivot, 0.16, 0.16, 0.95, 0, 0, 0.42, core, hitMeshes);
    body.add(weaponPivot);
    root.add(body);
  }

  // Ground selection / faction ring (inspired by MNM_Mobile rotating select_reticule!)
  const ringColor = unit.faction === 'ally' ? 0x4fe6ff : 0xff3f9b;
  const ringGeo = new THREE.RingGeometry(unit.radius * 0.98, unit.radius * 1.24, 6);
  ringGeo.rotateX(-Math.PI / 2);
  const selectionRing = new THREE.Mesh(
    ringGeo,
    new THREE.MeshBasicMaterial({
      color: ringColor,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: unit.faction === 'ally' ? 0.45 : 0.28,
    })
  );
  selectionRing.position.y = 0.05;
  root.add(selectionRing);

  // Cover shield ground glow ring
  const coverGeo = new THREE.RingGeometry(unit.radius * 0.7, unit.radius * 0.95, 12);
  coverGeo.rotateX(-Math.PI / 2);
  const coverAura = new THREE.Mesh(
    coverGeo,
    new THREE.MeshBasicMaterial({
      color: 0x44f2a8,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.0,
    })
  );
  coverAura.position.y = 0.04;
  root.add(coverAura);

  // Invisible wider click hitbox for effortless selection/targeting
  const hitbox = new THREE.Mesh(
    new THREE.CylinderGeometry(unit.radius * 1.25, unit.radius * 1.25, 2.7, 8),
    new THREE.MeshBasicMaterial({ visible: false })
  );
  hitbox.position.y = 1.35;
  hitbox.userData.unitId = unit.id;
  root.add(hitbox);

  const originalEmissives = hitMeshes.map((m) => {
    const mat = m.material as THREE.MeshStandardMaterial;
    return mat.emissive ? mat.emissive.clone() : new THREE.Color(0x000000);
  });

  // Tag every child with unitId for clean raycast picking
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
    shieldArc,
    flankZone,
    thrusterFlame,
    hitMeshes,
    originalEmissives,
  };
}
