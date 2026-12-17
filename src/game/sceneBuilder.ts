import * as THREE from 'three';
import { ARENA_HALF_D, ARENA_HALF_W, COVER_OBSTACLES } from './levelData';
import { GameTextures } from './textures';
import { CoverSpot, Vec2 } from './types';

export interface TacticalPathVisual {
  group: THREE.Group;
  dots: THREE.Mesh[];
  arrowHead: THREE.Mesh;
  phase: number;
}

export interface BattlefieldScene {
  groundPlane: THREE.Mesh;
  pauseGrid: THREE.Group;
  coverSpotMarkers: Map<string, THREE.Mesh>;
  dustParticles: THREE.Points;
  streetLights: THREE.PointLight[];
  sunLight: THREE.DirectionalLight;
}

function makeSunsetSkyTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 0, 128);
  grad.addColorStop(0.0, '#0d1533');
  grad.addColorStop(0.32, '#1e214d');
  grad.addColorStop(0.55, '#662b58');
  grad.addColorStop(0.76, '#d95843');
  grad.addColorStop(0.9, '#ffa745');
  grad.addColorStop(1.0, '#ffd478');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 128);

  // Subtle retro dither bands for stylized 13 Sentinels / PS1 twilight sky feel
  ctx.fillStyle = 'rgba(255, 224, 150, 0.08)';
  for (let y = 72; y < 128; y += 4) {
    ctx.fillRect(0, y, 64, 2);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function buildBattlefield(
  scene: THREE.Scene,
  textures: GameTextures,
  coverSpots: CoverSpot[]
): BattlefieldScene {
  scene.background = new THREE.Color(0x1b1936);
  scene.fog = new THREE.FogExp2(0x2c1f3d, 0.0115);

  // Stylized sunset sky dome
  const skyDome = new THREE.Mesh(
    new THREE.SphereGeometry(115, 16, 12),
    new THREE.MeshBasicMaterial({
      map: makeSunsetSkyTexture(),
      side: THREE.BackSide,
      fog: false,
    })
  );
  scene.add(skyDome);

  // Low sunset disc on the horizon (north-west)
  const sunDisc = new THREE.Mesh(
    new THREE.CircleGeometry(14, 16),
    new THREE.MeshBasicMaterial({ color: 0xffc766, fog: false })
  );
  sunDisc.position.set(-48, 22, -74);
  sunDisc.lookAt(0, 0, 0);
  scene.add(sunDisc);

  // Lighting: Warm 13-Sentinels amber sunset key + twilight cobalt fill + strong silhouette rim
  const hemi = new THREE.HemisphereLight(0xa3b8ff, 0x4f3548, 1.3);
  scene.add(hemi);

  const sunLight = new THREE.DirectionalLight(0xffb469, 2.55);
  sunLight.position.set(-28, 28, -24);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(1024, 1024);
  sunLight.shadow.camera.left = -28;
  sunLight.shadow.camera.right = 28;
  sunLight.shadow.camera.top = 24;
  sunLight.shadow.camera.bottom = -24;
  sunLight.shadow.bias = -0.001;
  scene.add(sunLight);

  const rimLight = new THREE.DirectionalLight(0x64c8ff, 1.15);
  rimLight.position.set(22, 16, 22);
  scene.add(rimLight);

  // Main Elevated Overpass Asphalt Deck
  const deckGeo = new THREE.PlaneGeometry(ARENA_HALF_W * 2 + 4, ARENA_HALF_D * 2 + 6);
  deckGeo.rotateX(-Math.PI / 2);
  const deckMat = new THREE.MeshStandardMaterial({
    map: textures.asphalt,
    color: 0xc8ccd8,
    roughness: 0.92,
    metalness: 0.06,
  });
  const groundPlane = new THREE.Mesh(deckGeo, deckMat);
  groundPlane.receiveShadow = true;
  groundPlane.name = 'ground';
  scene.add(groundPlane);

  // Overpass slab thickness underneath + glowing highway shoulder curbs
  const slab = new THREE.Mesh(
    new THREE.BoxGeometry(ARENA_HALF_W * 2 + 4.4, 2.2, ARENA_HALF_D * 2 + 6.4),
    new THREE.MeshStandardMaterial({ color: 0x282d3f, roughness: 0.95, flatShading: true })
  );
  slab.position.y = -1.12;
  scene.add(slab);

  const curbMat = new THREE.MeshStandardMaterial({
    map: textures.concreteCover,
    color: 0xaab0bf,
    roughness: 0.88,
    flatShading: true,
  });
  for (const side of [-1, 1]) {
    const curb = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.0, ARENA_HALF_D * 2 + 6), curbMat);
    curb.position.set(side * (ARENA_HALF_W + 1.4), 0.5, 0);
    curb.castShadow = true;
    curb.receiveShadow = true;
    scene.add(curb);
  }

  // Painted center tactical boulevard lines (subtle sunset gold + faded white)
  const laneLineMat = new THREE.MeshBasicMaterial({ color: 0xffc45c, transparent: true, opacity: 0.55 });
  for (let z = -ARENA_HALF_D + 2; z <= ARENA_HALF_D - 2; z += 4.2) {
    const dash = new THREE.Mesh(new THREE.PlaneGeometry(0.28, 2.2), laneLineMat);
    dash.rotation.x = -Math.PI / 2;
    dash.position.set(0, 0.02, z);
    scene.add(dash);
  }
  const edgeLineMat = new THREE.MeshBasicMaterial({ color: 0x9cb3d9, transparent: true, opacity: 0.35 });
  for (const x of [-13.5, 13.5]) {
    const stripe = new THREE.Mesh(new THREE.PlaneGeometry(0.18, ARENA_HALF_D * 2), edgeLineMat);
    stripe.rotation.x = -Math.PI / 2;
    stripe.position.set(x, 0.02, 0);
    scene.add(stripe);
  }

  // Tactical Cover Obstacles (Barriers, Wrecked Commuter Bus, Overpass Pylon, Checkpoint)
  const coverMat = new THREE.MeshStandardMaterial({
    map: textures.concreteCover,
    color: 0xd6d9e2,
    roughness: 0.85,
    flatShading: true,
  });

  for (const obs of COVER_OBSTACLES) {
    if (obs.kind === 'bus') {
      // Stylized low-poly Japanese twilight commuter bus (HIGH COVER!)
      const busGroup = new THREE.Group();
      busGroup.position.set(obs.x, 0, obs.z);
      const busBody = new THREE.Mesh(
        new THREE.BoxGeometry(obs.width, obs.height - 0.35, obs.depth),
        new THREE.MeshStandardMaterial({
          map: textures.concreteCover,
          color: 0x4b749f,
          roughness: 0.72,
          flatShading: true,
        })
      );
      busBody.position.y = (obs.height - 0.35) * 0.5 + 0.35;
      busBody.castShadow = true;
      busBody.receiveShadow = true;
      busGroup.add(busBody);

      // Cream upper window band
      const stripe = new THREE.Mesh(
        new THREE.BoxGeometry(obs.width + 0.06, 0.78, obs.depth - 0.3),
        new THREE.MeshStandardMaterial({ color: 0xffe4b5, roughness: 0.6, flatShading: true })
      );
      stripe.position.y = 1.9;
      busGroup.add(stripe);

      // Dark tinted windows
      const glass = new THREE.Mesh(
        new THREE.BoxGeometry(obs.width + 0.1, 0.56, obs.depth - 0.7),
        new THREE.MeshStandardMaterial({
          color: 0x162238,
          emissive: 0x3b2416,
          emissiveIntensity: 0.4,
          roughness: 0.3,
        })
      );
      glass.position.y = 1.92;
      busGroup.add(glass);

      // Glowing amber hazard headlights
      const headMat = new THREE.MeshBasicMaterial({ color: 0xffb347 });
      for (const lx of [-0.8, 0.8]) {
        const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.22, 0.1), headMat);
        lamp.position.set(lx, 0.9, obs.depth * 0.5 + 0.02);
        busGroup.add(lamp);
      }
      // Roof AC pods
      for (const rz of [-1.8, 1.4]) {
        const ac = new THREE.Mesh(
          new THREE.BoxGeometry(1.5, 0.28, 1.4),
          new THREE.MeshStandardMaterial({ color: 0x7d8799, flatShading: true })
        );
        ac.position.set(0, obs.height + 0.12, rz);
        busGroup.add(ac);
      }
      scene.add(busGroup);
    } else if (obs.kind === 'pylon') {
      const pylon = new THREE.Mesh(
        new THREE.BoxGeometry(obs.width, obs.height, obs.depth),
        coverMat
      );
      pylon.position.set(obs.x, obs.height * 0.5, obs.z);
      pylon.castShadow = true;
      pylon.receiveShadow = true;
      scene.add(pylon);
      // Glowing amber-cyan highway sector beacon on top
      const cap = new THREE.Mesh(
        new THREE.BoxGeometry(obs.width + 0.3, 0.35, obs.depth + 0.3),
        new THREE.MeshStandardMaterial({ color: 0x2a3148, flatShading: true })
      );
      cap.position.set(obs.x, obs.height + 0.16, obs.z);
      scene.add(cap);
      const sign = new THREE.Mesh(
        new THREE.BoxGeometry(obs.width + 0.36, 0.16, obs.depth + 0.36),
        new THREE.MeshBasicMaterial({ color: 0xffae47 })
      );
      sign.position.set(obs.x, obs.height - 0.45, obs.z);
      scene.add(sign);
    } else {
      // Concrete Jersey barrier / checkpoint with angled cap
      const barrier = new THREE.Mesh(
        new THREE.BoxGeometry(obs.width, obs.height, obs.depth),
        coverMat
      );
      barrier.position.set(obs.x, obs.height * 0.5, obs.z);
      barrier.castShadow = true;
      barrier.receiveShadow = true;
      scene.add(barrier);

      // Subtle glowing tactical top edge strip so cover is immediately readable
      const strip = new THREE.Mesh(
        new THREE.BoxGeometry(obs.width - 0.15, 0.08, 0.16),
        new THREE.MeshBasicMaterial({ color: obs.kind === 'checkpoint' ? 0xff7b54 : 0xffc64b })
      );
      strip.position.set(obs.x, obs.height + 0.03, obs.z);
      scene.add(strip);
    }
  }

  // Stylized Twilight Streetlamps along the overpass edges
  const streetLights: THREE.PointLight[] = [];
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x2b334a, flatShading: true });
  const bulbMat = new THREE.MeshBasicMaterial({ color: 0xffc66e });
  for (const sx of [-ARENA_HALF_W - 0.9, ARENA_HALF_W + 0.9]) {
    for (const sz of [-10, 0, 10]) {
      const pole = new THREE.Mesh(new THREE.BoxGeometry(0.24, 6.2, 0.24), poleMat);
      pole.position.set(sx, 3.1, sz);
      scene.add(pole);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.18, 0.18), poleMat);
      arm.position.set(sx - Math.sign(sx) * 0.95, 6.1, sz);
      scene.add(arm);
      const bulb = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.14, 0.32), bulbMat);
      bulb.position.set(sx - Math.sign(sx) * 1.8, 5.96, sz);
      scene.add(bulb);
      if (sz === 0 || sz === -10) {
        const pl = new THREE.PointLight(0xffaa4d, 7.5, 16, 1.8);
        pl.position.set(sx - Math.sign(sx) * 2.0, 5.4, sz);
        scene.add(pl);
        streetLights.push(pl);
      }
    }
  }

  // Japanese Vending Machine & Bus Stop Shelter props for instant 13-Sentinels / Tokyo flavor!
  const vend = new THREE.Mesh(
    new THREE.BoxGeometry(1.3, 2.2, 0.9),
    new THREE.MeshStandardMaterial({
      color: 0xe6f2ff,
      emissive: 0x4592ff,
      emissiveIntensity: 0.45,
      flatShading: true,
    })
  );
  vend.position.set(17.8, 1.1, 7.5);
  vend.castShadow = true;
  scene.add(vend);

  // Distant Twilight Tokyo Skyline Silhouettes (textured with Flow building facade!)
  const skylineMat = new THREE.MeshStandardMaterial({
    map: textures.buildingFacade,
    color: 0xd8cce8,
    emissive: 0x5c3348,
    emissiveIntensity: 0.62,
    roughness: 0.85,
    flatShading: true,
  });

  const buildings: Array<[number, number, number, number, number]> = [
    [-34, -30, 10, 28, 9],
    [-21, -33, 9, 36, 10],
    [-9, -35, 11, 24, 9],
    [5, -34, 12, 40, 11],
    [19, -32, 10, 30, 10],
    [32, -29, 11, 34, 10],
    [-34, -14, 9, 22, 12],
    [-35, 4, 10, 25, 11],
    [34, -12, 10, 27, 11],
    [35, 6, 9, 21, 12],
  ];
  for (const [bx, bz, bw, bh, bd] of buildings) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bd), skylineMat);
    b.position.set(bx, bh * 0.5 - 6.5, bz);
    scene.add(b);
    // Rooftop aviation warning beacon
    if (bh >= 28) {
      const beacon = new THREE.Mesh(
        new THREE.BoxGeometry(0.55, 0.55, 0.55),
        new THREE.MeshBasicMaterial({ color: 0xff3f6c, fog: false })
      );
      beacon.position.set(bx, bh - 6.1, bz);
      scene.add(beacon);
    }
  }

  // Tactical Pause Ground Grid (fades in smoothly during Tactical Pause!)
  const pauseGrid = new THREE.Group();
  const gridHelper = new THREE.GridHelper(40, 20, 0x4fe6ff, 0x1c577a);
  gridHelper.position.y = 0.04;
  (gridHelper.material as THREE.Material).transparent = true;
  (gridHelper.material as THREE.Material).opacity = 0.32;
  pauseGrid.add(gridHelper);
  pauseGrid.visible = false;
  scene.add(pauseGrid);

  // Interactive Cover Snap Spot Markers (visible during Pause & drag-order!)
  const coverSpotMarkers = new Map<string, THREE.Mesh>();
  const spotGeo = new THREE.RingGeometry(0.45, 0.72, 4);
  spotGeo.rotateX(-Math.PI / 2);
  spotGeo.rotateY(Math.PI / 4);
  for (const spot of coverSpots) {
    const mat = new THREE.MeshBasicMaterial({
      color: spot.coverType === 'high' ? 0x44f2a8 : 0x4fe6ff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.0,
    });
    const m = new THREE.Mesh(spotGeo, mat);
    m.position.set(spot.x, 0.05, spot.z);
    scene.add(m);
    coverSpotMarkers.set(spot.id, m);
  }

  // Floating Sunset Dust / Embers
  const dustCount = 110;
  const dustPos = new Float32Array(dustCount * 3);
  for (let i = 0; i < dustCount; i++) {
    dustPos[i * 3] = (Math.random() - 0.5) * 44;
    dustPos[i * 3 + 1] = 0.5 + Math.random() * 9;
    dustPos[i * 3 + 2] = (Math.random() - 0.5) * 34;
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
  const dustParticles = new THREE.Points(
    dustGeo,
    new THREE.PointsMaterial({
      color: 0xffc670,
      size: 0.16,
      transparent: true,
      opacity: 0.7,
    })
  );
  scene.add(dustParticles);

  return {
    groundPlane,
    pauseGrid,
    coverSpotMarkers,
    dustParticles,
    streetLights,
    sunLight,
  };
}

/**
 * Animated dotted path renderer directly honoring robotrpg1/Assets/Scripts/PathRenderer.cs:
 * marching alpha+scale pulse wave from unit to destination arrowhead!
 */
export function buildOrUpdateTacticalPath(
  existing: TacticalPathVisual | undefined,
  scene: THREE.Scene,
  start: Vec2,
  waypoints: Vec2[],
  colorHex: number,
  isPreview = false
): TacticalPathVisual | undefined {
  if (existing) {
    scene.remove(existing.group);
    existing.group.traverse((o) => {
      if ((o as THREE.Mesh).geometry) (o as THREE.Mesh).geometry.dispose();
      if ((o as THREE.Mesh).material) ((o as THREE.Mesh).material as THREE.Material).dispose();
    });
  }
  if (waypoints.length === 0) return undefined;

  const group = new THREE.Group();
  const dots: THREE.Mesh[] = [];
  const allPts: Vec2[] = [start, ...waypoints];
  const stepDist = 0.85;

  for (let s = 1; s < allPts.length; s++) {
    const a = allPts[s - 1];
    const b = allPts[s];
    const segLen = Math.hypot(b.x - a.x, b.z - a.z);
    if (segLen < 0.2) continue;
    let d = s === 1 ? stepDist : 0.35;
    while (d < segLen - 0.45) {
      const t = d / segLen;
      const dot = new THREE.Mesh(
        new THREE.CircleGeometry(isPreview ? 0.28 : 0.24, 8),
        new THREE.MeshBasicMaterial({
          color: colorHex,
          transparent: true,
          opacity: 0.95,
          side: THREE.DoubleSide,
        })
      );
      dot.rotation.x = -Math.PI / 2;
      dot.position.set(a.x + (b.x - a.x) * t, 0.14, a.z + (b.z - a.z) * t);
      group.add(dot);
      dots.push(dot);
      d += stepDist;
    }
  }

  const end = allPts[allPts.length - 1];
  const prev = allPts[allPts.length - 2];
  const arrowShape = new THREE.ConeGeometry(0.56, 0.92, 3);
  arrowShape.rotateX(Math.PI / 2);
  const arrowHead = new THREE.Mesh(
    arrowShape,
    new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.98,
    })
  );
  arrowHead.position.set(end.x, 0.17, end.z);
  arrowHead.rotation.y = Math.atan2(end.x - prev.x, end.z - prev.z);
  group.add(arrowHead);

  // Destination ring
  const destRing = new THREE.Mesh(
    new THREE.RingGeometry(0.54, 0.8, 12),
    new THREE.MeshBasicMaterial({ color: colorHex, side: THREE.DoubleSide, transparent: true, opacity: 0.92 })
  );
  destRing.rotation.x = -Math.PI / 2;
  destRing.position.set(end.x, 0.11, end.z);
  group.add(destRing);

  scene.add(group);
  return { group, dots, arrowHead, phase: 0 };
}

export function animateTacticalPath(path: TacticalPathVisual, dt: number, paused: boolean): void {
  const count = path.dots.length;
  if (count === 0) return;
  path.phase += dt * Math.max(4, count * 0.9);
  if (path.phase > count * 1.35) {
    path.phase = -count * 0.35;
  }
  const baseOpacity = paused ? 1.0 : 0.55;
  for (let i = 0; i < count; i++) {
    const dist = Math.abs(i - path.phase) / Math.max(1, count);
    const aval = Math.pow(Math.max(0, 1 - dist), 4.0);
    const dot = path.dots[i];
    const mat = dot.material as THREE.MeshBasicMaterial;
    mat.opacity = Math.max(aval, 0.26) * baseOpacity;
    const sc = 0.75 + aval * 0.55;
    dot.scale.set(sc, sc, 1);
  }
  (path.arrowHead.material as THREE.MeshBasicMaterial).opacity = paused ? 0.98 : 0.65;
}
