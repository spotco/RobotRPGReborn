import * as THREE from 'three';
import { ARENA_HALF_D, ARENA_HALF_W } from './levelData';
import { GameTextures } from './textures';
import { CoverObstacle, CoverSpot, TelegraphState, Vec2 } from './types';

export interface TacticalPathVisual {
  group: THREE.Group;
  dots: THREE.Mesh[];
  arrowHead: THREE.Mesh;
  phase: number;
}

export interface BattlefieldScene {
  groundPlane: THREE.Mesh;
  pauseGrid: THREE.Group;
  obstacleMeshes: Map<string, THREE.Object3D>;
  coverSpotMarkers: Map<string, THREE.Mesh>;
  dustParticles: THREE.Points;
}

function makeSunsetSkyTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 0, 128);
  grad.addColorStop(0.0, '#0c1330');
  grad.addColorStop(0.32, '#1f214f');
  grad.addColorStop(0.55, '#6b2c59');
  grad.addColorStop(0.76, '#e05b42');
  grad.addColorStop(0.9, '#ffac47');
  grad.addColorStop(1.0, '#ffd982');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 128);
  ctx.fillStyle = 'rgba(255, 224, 150, 0.08)';
  for (let y = 72; y < 128; y += 4) ctx.fillRect(0, y, 64, 2);
  const tex = new THREE.CanvasTexture(c);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function buildBattlefield(
  scene: THREE.Scene,
  textures: GameTextures,
  obstacles: CoverObstacle[],
  coverSpots: CoverSpot[]
): BattlefieldScene {
  scene.background = new THREE.Color(0x1b1936);
  scene.fog = new THREE.FogExp2(0x2d2040, 0.011);

  const skyDome = new THREE.Mesh(
    new THREE.SphereGeometry(115, 16, 12),
    new THREE.MeshBasicMaterial({ map: makeSunsetSkyTexture(), side: THREE.BackSide, fog: false })
  );
  scene.add(skyDome);

  const sunDisc = new THREE.Mesh(
    new THREE.CircleGeometry(14, 16),
    new THREE.MeshBasicMaterial({ color: 0xffc766, fog: false })
  );
  sunDisc.position.set(-44, 21, -72);
  sunDisc.lookAt(0, 0, 0);
  scene.add(sunDisc);

  const hemi = new THREE.HemisphereLight(0xa8bdff, 0x54384c, 1.35);
  scene.add(hemi);

  const sunLight = new THREE.DirectionalLight(0xffb86c, 2.55);
  sunLight.position.set(-28, 28, -22);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(1024, 1024);
  sunLight.shadow.camera.left = -26;
  sunLight.shadow.camera.right = 26;
  sunLight.shadow.camera.top = 22;
  sunLight.shadow.camera.bottom = -22;
  sunLight.shadow.bias = -0.001;
  scene.add(sunLight);

  const rimLight = new THREE.DirectionalLight(0x64c8ff, 1.15);
  rimLight.position.set(22, 16, 22);
  scene.add(rimLight);

  // Overpass Asphalt Deck
  const deckGeo = new THREE.PlaneGeometry(ARENA_HALF_W * 2 + 4, ARENA_HALF_D * 2 + 6);
  deckGeo.rotateX(-Math.PI / 2);
  const groundPlane = new THREE.Mesh(
    deckGeo,
    new THREE.MeshStandardMaterial({
      map: textures.asphalt,
      color: 0xc8cddb,
      roughness: 0.9,
      metalness: 0.06,
    })
  );
  groundPlane.receiveShadow = true;
  groundPlane.name = 'ground';
  scene.add(groundPlane);

  const slab = new THREE.Mesh(
    new THREE.BoxGeometry(ARENA_HALF_W * 2 + 4.4, 2.2, ARENA_HALF_D * 2 + 6.4),
    new THREE.MeshStandardMaterial({ color: 0x262b3d, roughness: 0.95, flatShading: true })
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

  // Painted highway shoulder lines
  const edgeLineMat = new THREE.MeshBasicMaterial({ color: 0x9cb3d9, transparent: true, opacity: 0.34 });
  for (const x of [-12.5, 12.5]) {
    const stripe = new THREE.Mesh(new THREE.PlaneGeometry(0.18, ARENA_HALF_D * 2), edgeLineMat);
    stripe.rotation.x = -Math.PI / 2;
    stripe.position.set(x, 0.02, 0);
    scene.add(stripe);
  }

  // Asymmetric Cover Landmarks (tracked in obstacleMeshes so destructible barricades visibly shatter!)
  const obstacleMeshes = new Map<string, THREE.Object3D>();
  const coverMat = new THREE.MeshStandardMaterial({
    map: textures.concreteCover,
    color: 0xd8dce6,
    roughness: 0.84,
    flatShading: true,
  });

  for (const obs of obstacles) {
    if (obs.kind === 'bus') {
      const busGroup = new THREE.Group();
      busGroup.position.set(obs.x, 0, obs.z);
      const busBody = new THREE.Mesh(
        new THREE.BoxGeometry(obs.width, obs.height - 0.35, obs.depth),
        new THREE.MeshStandardMaterial({
          map: textures.concreteCover,
          color: 0x4f7ba8,
          roughness: 0.72,
          flatShading: true,
        })
      );
      busBody.position.y = (obs.height - 0.35) * 0.5 + 0.35;
      busBody.castShadow = true;
      busBody.receiveShadow = true;
      busGroup.add(busBody);

      const stripe = new THREE.Mesh(
        new THREE.BoxGeometry(obs.width + 0.06, 0.78, obs.depth - 0.3),
        new THREE.MeshStandardMaterial({ color: 0xffe4b5, roughness: 0.6, flatShading: true })
      );
      stripe.position.y = 1.9;
      busGroup.add(stripe);

      const glass = new THREE.Mesh(
        new THREE.BoxGeometry(obs.width + 0.1, 0.56, obs.depth - 0.7),
        new THREE.MeshStandardMaterial({ color: 0x162238, emissive: 0x3b2416, emissiveIntensity: 0.45 })
      );
      glass.position.y = 1.92;
      busGroup.add(glass);

      const headMat = new THREE.MeshBasicMaterial({ color: 0xffb347 });
      for (const lx of [-0.8, 0.8]) {
        const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.22, 0.1), headMat);
        lamp.position.set(lx, 0.9, obs.depth * 0.5 + 0.02);
        busGroup.add(lamp);
      }
      for (const rz of [-1.7, 1.3]) {
        const ac = new THREE.Mesh(
          new THREE.BoxGeometry(1.5, 0.28, 1.4),
          new THREE.MeshStandardMaterial({ color: 0x7d8799, flatShading: true })
        );
        ac.position.set(0, obs.height + 0.12, rz);
        busGroup.add(ac);
      }
      scene.add(busGroup);
      obstacleMeshes.set(obs.id, busGroup);
    } else if (obs.kind === 'pylon') {
      const grp = new THREE.Group();
      grp.position.set(obs.x, 0, obs.z);
      const pylon = new THREE.Mesh(new THREE.BoxGeometry(obs.width, obs.height, obs.depth), coverMat);
      pylon.position.y = obs.height * 0.5;
      pylon.castShadow = true;
      pylon.receiveShadow = true;
      grp.add(pylon);
      const cap = new THREE.Mesh(
        new THREE.BoxGeometry(obs.width + 0.3, 0.35, obs.depth + 0.3),
        new THREE.MeshStandardMaterial({ color: 0x2a3148, flatShading: true })
      );
      cap.position.y = obs.height + 0.16;
      grp.add(cap);
      const sign = new THREE.Mesh(
        new THREE.BoxGeometry(obs.width + 0.36, 0.16, obs.depth + 0.36),
        new THREE.MeshBasicMaterial({ color: 0xffae47 })
      );
      sign.position.y = obs.height - 0.45;
      grp.add(sign);
      scene.add(grp);
      obstacleMeshes.set(obs.id, grp);
    } else {
      const grp = new THREE.Group();
      grp.position.set(obs.x, 0, obs.z);
      const barrier = new THREE.Mesh(new THREE.BoxGeometry(obs.width, obs.height, obs.depth), coverMat);
      barrier.position.y = obs.height * 0.5;
      barrier.castShadow = true;
      barrier.receiveShadow = true;
      grp.add(barrier);
      const strip = new THREE.Mesh(
        new THREE.BoxGeometry(obs.width - 0.15, 0.08, 0.16),
        new THREE.MeshBasicMaterial({ color: obs.kind === 'checkpoint' ? 0xff7b54 : 0xffc64b })
      );
      strip.position.y = obs.height + 0.03;
      grp.add(strip);
      scene.add(grp);
      obstacleMeshes.set(obs.id, grp);
    }
  }

  // Streetlamps
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x2b334a, flatShading: true });
  const bulbMat = new THREE.MeshBasicMaterial({ color: 0xffc66e });
  for (const sx of [-ARENA_HALF_W - 0.9, ARENA_HALF_W + 0.9]) {
    for (const sz of [-8, 0, 8]) {
      const pole = new THREE.Mesh(new THREE.BoxGeometry(0.24, 6.2, 0.24), poleMat);
      pole.position.set(sx, 3.1, sz);
      scene.add(pole);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.18, 0.18), poleMat);
      arm.position.set(sx - Math.sign(sx) * 0.95, 6.1, sz);
      scene.add(arm);
      const bulb = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.14, 0.32), bulbMat);
      bulb.position.set(sx - Math.sign(sx) * 1.8, 5.96, sz);
      scene.add(bulb);
      if (sz === 0 || sz === -8) {
        const pl = new THREE.PointLight(0xffaa4d, 7.5, 16, 1.8);
        pl.position.set(sx - Math.sign(sx) * 2.0, 5.4, sz);
        scene.add(pl);
      }
    }
  }

  // Distant Twilight Tokyo Skyline
  const skylineMat = new THREE.MeshStandardMaterial({
    map: textures.buildingFacade,
    color: 0xd8cce8,
    emissive: 0x5c3348,
    emissiveIntensity: 0.62,
    roughness: 0.85,
    flatShading: true,
  });
  const buildings: Array<[number, number, number, number, number]> = [
    [-32, -28, 10, 28, 9],
    [-20, -31, 9, 36, 10],
    [-8, -33, 11, 24, 9],
    [6, -32, 12, 40, 11],
    [19, -30, 10, 30, 10],
    [31, -27, 11, 34, 10],
    [-32, -12, 9, 22, 12],
    [32, -10, 10, 27, 11],
  ];
  for (const [bx, bz, bw, bh, bd] of buildings) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bd), skylineMat);
    b.position.set(bx, bh * 0.5 - 6.5, bz);
    scene.add(b);
    if (bh >= 28) {
      const beacon = new THREE.Mesh(
        new THREE.BoxGeometry(0.55, 0.55, 0.55),
        new THREE.MeshBasicMaterial({ color: 0xff3f6c, fog: false })
      );
      beacon.position.set(bx, bh - 6.1, bz);
      scene.add(beacon);
    }
  }

  // Clean Tactical Pause Grid
  const pauseGrid = new THREE.Group();
  const gridHelper = new THREE.GridHelper(36, 18, 0x4fe6ff, 0x1a4e70);
  gridHelper.position.y = 0.04;
  (gridHelper.material as THREE.Material).transparent = true;
  (gridHelper.material as THREE.Material).opacity = 0.24;
  pauseGrid.add(gridHelper);
  pauseGrid.visible = false;
  scene.add(pauseGrid);

  // Subtle Cover Spot Diamonds (visible ONLY during Pause/Drag!)
  const coverSpotMarkers = new Map<string, THREE.Mesh>();
  const spotGeo = new THREE.RingGeometry(0.42, 0.66, 4);
  spotGeo.rotateX(-Math.PI / 2);
  spotGeo.rotateY(Math.PI / 4);
  for (const spot of coverSpots) {
    const mat = new THREE.MeshBasicMaterial({
      color: spot.coverType === 'high' ? 0x44f2a8 : 0x4fe6ff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0,
    });
    const m = new THREE.Mesh(spotGeo, mat);
    m.position.set(spot.x, 0.05, spot.z);
    scene.add(m);
    coverSpotMarkers.set(spot.id, m);
  }

  // Floating sunset embers
  const dustCount = 90;
  const dustPos = new Float32Array(dustCount * 3);
  for (let i = 0; i < dustCount; i++) {
    dustPos[i * 3] = (Math.random() - 0.5) * 40;
    dustPos[i * 3 + 1] = 0.5 + Math.random() * 8.5;
    dustPos[i * 3 + 2] = (Math.random() - 0.5) * 30;
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
  const dustParticles = new THREE.Points(
    dustGeo,
    new THREE.PointsMaterial({ color: 0xffc670, size: 0.15, transparent: true, opacity: 0.65 })
  );
  scene.add(dustParticles);

  return { groundPlane, pauseGrid, obstacleMeshes, coverSpotMarkers, dustParticles };
}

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
  const stepDist = 0.9;

  for (let s = 1; s < allPts.length; s++) {
    const a = allPts[s - 1];
    const b = allPts[s];
    const segLen = Math.hypot(b.x - a.x, b.z - a.z);
    if (segLen < 0.2) continue;
    let d = s === 1 ? stepDist : 0.35;
    while (d < segLen - 0.5) {
      const t = d / segLen;
      const dot = new THREE.Mesh(
        new THREE.CircleGeometry(isPreview ? 0.26 : 0.22, 8),
        new THREE.MeshBasicMaterial({
          color: colorHex,
          transparent: true,
          opacity: 0.92,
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
  const arrowShape = new THREE.ConeGeometry(0.52, 0.85, 3);
  arrowShape.rotateX(Math.PI / 2);
  const arrowHead = new THREE.Mesh(
    arrowShape,
    new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.96 })
  );
  arrowHead.position.set(end.x, 0.16, end.z);
  arrowHead.rotation.y = Math.atan2(end.x - prev.x, end.z - prev.z);
  group.add(arrowHead);

  const destRing = new THREE.Mesh(
    new THREE.RingGeometry(0.52, 0.76, 12),
    new THREE.MeshBasicMaterial({ color: colorHex, side: THREE.DoubleSide, transparent: true, opacity: 0.9 })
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
  if (path.phase > count * 1.35) path.phase = -count * 0.35;
  const baseOpacity = paused ? 1.0 : 0.45;
  for (let i = 0; i < count; i++) {
    const dist = Math.abs(i - path.phase) / Math.max(1, count);
    const aval = Math.pow(Math.max(0, 1 - dist), 4.0);
    const dot = path.dots[i];
    (dot.material as THREE.MeshBasicMaterial).opacity = Math.max(aval, 0.28) * baseOpacity;
    const sc = 0.75 + aval * 0.55;
    dot.scale.set(sc, sc, 1);
  }
  (path.arrowHead.material as THREE.MeshBasicMaterial).opacity = paused ? 0.98 : 0.55;
}

/**
 * Renders crystal-clear 3D battlefield threat telegraphs with live charge fill!
 */
export function buildTelegraphGroup(tg: TelegraphState): THREE.Group {
  const grp = new THREE.Group();
  const progress = Math.min(1, tg.elapsed / Math.max(0.01, tg.duration));

  if (tg.kind === 'siege_beam') {
    grp.position.set(tg.originX, 0.09, tg.originZ);
    grp.rotation.y = tg.angle;
    // Outer danger corridor
    const outer = new THREE.Mesh(
      new THREE.PlaneGeometry(tg.width, tg.length),
      new THREE.MeshBasicMaterial({
        color: 0xff2975,
        transparent: true,
        opacity: 0.22 + progress * 0.18,
        side: THREE.DoubleSide,
      })
    );
    outer.rotation.x = -Math.PI / 2;
    outer.position.z = tg.length * 0.5;
    grp.add(outer);

    // Sweeping inner charge fill (shows EXACT fire timing!)
    const fillLen = Math.max(0.4, tg.length * progress);
    const inner = new THREE.Mesh(
      new THREE.PlaneGeometry(tg.width * 0.78, fillLen),
      new THREE.MeshBasicMaterial({
        color: 0xff5ca8,
        transparent: true,
        opacity: 0.48,
        side: THREE.DoubleSide,
      })
    );
    inner.rotation.x = -Math.PI / 2;
    inner.position.set(0, 0.02, fillLen * 0.5);
    grp.add(inner);

    // Crisp side edge rails
    const railMat = new THREE.MeshBasicMaterial({ color: 0xff9ec7, side: THREE.DoubleSide });
    for (const sx of [-tg.width * 0.5, tg.width * 0.5]) {
      const rail = new THREE.Mesh(new THREE.PlaneGeometry(0.14, tg.length), railMat);
      rail.rotation.x = -Math.PI / 2;
      rail.position.set(sx, 0.03, tg.length * 0.5);
      grp.add(rail);
    }
  } else if (tg.kind === 'pounce' || tg.kind === 'mortar_ring') {
    const col = tg.kind === 'pounce' ? 0xff3b73 : 0xff823b;
    grp.position.set(tg.targetX, 0.1, tg.targetZ);

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(tg.radius - 0.18, tg.radius, 28),
      new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.92, side: THREE.DoubleSide })
    );
    ring.rotation.x = -Math.PI / 2;
    grp.add(ring);

    // Expanding inner charge disc (when inner hits outer ring -> IMPACT!)
    const fill = new THREE.Mesh(
      new THREE.CircleGeometry(Math.max(0.15, tg.radius * progress), 24),
      new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.34, side: THREE.DoubleSide })
    );
    fill.rotation.x = -Math.PI / 2;
    fill.position.y = -0.01;
    grp.add(fill);
  } else if (tg.kind === 'sniper_lock') {
    // Razor-sharp laser beam from Lance-01 to target!
    const dx = tg.targetX - tg.originX;
    const dz = tg.targetZ - tg.originZ;
    const len = Math.hypot(dx, dz);
    const beam = new THREE.Mesh(
      new THREE.BoxGeometry(0.08 + progress * 0.12, 0.08 + progress * 0.12, len),
      new THREE.MeshBasicMaterial({
        color: progress > 0.75 ? 0xffffff : 0xff3377,
        transparent: true,
        opacity: 0.65 + progress * 0.35,
      })
    );
    beam.position.set((tg.originX + tg.targetX) * 0.5, 1.7, (tg.originZ + tg.targetZ) * 0.5);
    beam.lookAt(tg.targetX, 1.35, tg.targetZ);
    grp.add(beam);
  }
  return grp;
}
