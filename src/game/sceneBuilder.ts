import * as THREE from 'three';
import { ARENA_HALF_D, ARENA_HALF_W } from './levelData';
import { GameTextures, configureRetroPixelTexture } from './textures';
import {
  VisualCoverObstacle as CoverObstacle,
  VisualCoverSpot as CoverSpot,
  VisualTelegraphState as TelegraphState,
  VisualVec2 as Vec2,
} from './visualTypes';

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
  obstacleRubbleMeshes: Map<string, THREE.Object3D>;
  coverSpotMarkers: Map<string, THREE.Mesh>;
  dustParticles: THREE.Points;
  elevatedTrain: THREE.Group;
}

function makeDaytimeTokyoSkyTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const ctx = c.getContext('2d')!;

  // Rich clear anime summer sky gradient (cerulean zenith -> airy sky -> luminous horizon)
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0.0, '#1058cc');
  grad.addColorStop(0.24, '#2580eb');
  grad.addColorStop(0.46, '#62b6ff');
  grad.addColorStop(0.64, '#a8dcff');
  grad.addColorStop(0.78, '#dcf2ff');
  grad.addColorStop(1.0, '#f4fbff');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 256);

  // Towering sunlit anime cumulonimbus cloud banks along the horizon (Makoto Shinkai / 13 Sentinels feel)
  const cloudBanks: Array<{ cx: number; baseY: number; puffs: Array<[number, number, number, number]> }> = [
    {
      cx: 64,
      baseY: 136,
      puffs: [
        [-28, -4, 58, 16],
        [-14, -18, 34, 18],
        [8, -12, 26, 14],
        [-6, -26, 18, 12],
      ],
    },
    {
      cx: 174,
      baseY: 134,
      puffs: [
        [-36, -4, 74, 18],
        [-18, -20, 42, 20],
        [10, -26, 30, 20],
        [24, -14, 24, 16],
        [-4, -34, 24, 14],
      ],
    },
    {
      cx: 298,
      baseY: 138,
      puffs: [
        [-34, -4, 70, 16],
        [-20, -16, 38, 16],
        [6, -22, 34, 18],
        [16, -30, 18, 12],
      ],
    },
    {
      cx: 422,
      baseY: 135,
      puffs: [
        [-32, -4, 66, 18],
        [-14, -18, 38, 18],
        [12, -14, 28, 14],
        [-2, -26, 20, 12],
      ],
    },
  ];

  for (const bank of cloudBanks) {
    // Cool periwinkle shadow underside
    ctx.fillStyle = '#b4d6f4';
    for (const [dx, dy, w, h] of bank.puffs) {
      ctx.fillRect(bank.cx + dx, bank.baseY + dy + 4, w, h);
    }
    // Crisp bright anime white cloud body
    ctx.fillStyle = '#ffffff';
    for (const [dx, dy, w, h] of bank.puffs) {
      ctx.fillRect(bank.cx + dx + 2, bank.baseY + dy, Math.max(4, w - 4), Math.max(4, h - 3));
    }
    // Warm sunlit cream rim highlights on upper-left edges
    ctx.fillStyle = '#fffdf2';
    for (const [dx, dy, w] of bank.puffs) {
      ctx.fillRect(bank.cx + dx + 3, bank.baseY + dy, Math.max(4, Math.floor(w * 0.55)), 3);
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Crisp retro pixel lawn texture for Tokyo urban parks (Shiba Park / median planters).
 */
function makeParkGrassTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#5ab85c';
  ctx.fillRect(0, 0, 64, 64);

  // Subtle sunlit mown stripes
  ctx.fillStyle = '#65c465';
  for (let x = 0; x < 64; x += 16) {
    ctx.fillRect(x, 0, 8, 64);
  }
  // Crisp pixel grass tufts & clover highlights
  for (let i = 0; i < 95; i++) {
    const px = (i * 29 + 7) % 62;
    const py = (i * 43 + 11) % 62;
    ctx.fillStyle = i % 3 === 0 ? '#79d66e' : i % 3 === 1 ? '#479e4e' : '#8ae077';
    ctx.fillRect(px, py, 2, 2);
  }

  const tex = new THREE.CanvasTexture(c);
  return configureRetroPixelTexture(tex, 4, 4) as THREE.CanvasTexture;
}

/**
 * Crisp retro Japanese tiled concrete sidewalk texture (interlocking paving blocks
 * with subtle grout lines & sunlit tone variation — replaces stretched bunker barrier tex).
 */
function makeSidewalkTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d')!;

  // Base warm-cool Tokyo concrete grout
  ctx.fillStyle = '#aeb6c2';
  ctx.fillRect(0, 0, 64, 64);

  const tones = ['#d2d8e0', '#ccd3dc', '#d7dce3', '#c8d0da'];
  const rows = 4;
  const cols = 4;
  const tw = 64 / cols;
  const th = 64 / rows;
  for (let r = 0; r < rows; r++) {
    const offset = r % 2 === 1 ? tw / 2 : 0;
    for (let col = -1; col <= cols; col++) {
      const x = col * tw + offset;
      const y = r * th;
      const tone = tones[(r * 3 + col + 4) % tones.length];
      ctx.fillStyle = tone;
      ctx.fillRect(x + 1, y + 1, tw - 2, th - 2);
      // Subtle sunlit upper-left bevel highlight
      ctx.fillStyle = '#e3e8ee';
      ctx.fillRect(x + 1, y + 1, tw - 2, 1);
      ctx.fillRect(x + 1, y + 1, 1, th - 2);
    }
  }

  // Faint concrete speckle for PS1/N64 texture warmth
  for (let i = 0; i < 42; i++) {
    const px = (i * 19 + 5) % 64;
    const py = (i * 31 + 11) % 64;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.18)' : 'rgba(110,120,136,0.14)';
    ctx.fillRect(px, py, 2, 1);
  }

  const tex = new THREE.CanvasTexture(c);
  return configureRetroPixelTexture(tex, 1, 1) as THREE.CanvasTexture;
}

/**
 * Crisp Japanese yellow tenji tactile paving strip texture (raised dot rows).
 */
function makeTenjiTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 16;
  c.height = 32;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#e8be3a';
  ctx.fillRect(0, 0, 16, 32);
  ctx.fillStyle = '#c49820';
  ctx.fillRect(0, 0, 16, 1);
  ctx.fillRect(0, 16, 16, 1);
  for (let y = 3; y < 32; y += 6) {
    for (let x = 2; x < 14; x += 4) {
      ctx.fillStyle = '#f8dc6a';
      ctx.fillRect(x, y, 2, 2);
      ctx.fillStyle = '#c2961e';
      ctx.fillRect(x, y + 2, 2, 1);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  return configureRetroPixelTexture(tex, 1, 1) as THREE.CanvasTexture;
}

/**
 * Clean, low-noise architectural textures for mid-distant & skyline skyscrapers
 * so distant Tokyo towers read as crisp sunlit anime architecture instead of noisy moire grids.
 */
function makeSkylineFacadeTexture(variant: 'glass' | 'ivory' | 'steel'): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 128;
  const ctx = c.getContext('2d')!;

  if (variant === 'glass') {
    const g = ctx.createLinearGradient(0, 0, 64, 128);
    g.addColorStop(0.0, '#c8e4fb');
    g.addColorStop(0.45, '#9ec9ef');
    g.addColorStop(1.0, '#7eb2e0');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 128);

    // Subtle diagonal sunlit sky reflection sheen
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.beginPath();
    ctx.moveTo(0, 26);
    ctx.lineTo(64, 0);
    ctx.lineTo(64, 24);
    ctx.lineTo(0, 52);
    ctx.closePath();
    ctx.fill();

    // Clean horizontal floor spandrels & vertical mullions
    ctx.fillStyle = '#dcebfa';
    for (let y = 0; y < 128; y += 10) {
      ctx.fillRect(0, y, 64, 3);
    }
    ctx.fillStyle = 'rgba(216,236,252,0.45)';
    for (let x = 0; x < 64; x += 16) {
      ctx.fillRect(x, 0, 2, 128);
    }
  } else if (variant === 'ivory') {
    ctx.fillStyle = '#ebe8e0';
    ctx.fillRect(0, 0, 64, 128);

    for (let y = 4; y < 128; y += 12) {
      ctx.fillStyle = '#88b4d8';
      ctx.fillRect(4, y, 56, 5);
      ctx.fillStyle = '#aed4f2';
      ctx.fillRect(6, y, 18, 2);
      ctx.fillStyle = '#d4d0c6';
      ctx.fillRect(0, y + 6, 64, 2);
    }
  } else {
    ctx.fillStyle = '#cfdbe8';
    ctx.fillRect(0, 0, 64, 128);

    for (let y = 3; y < 128; y += 10) {
      ctx.fillStyle = '#7ea3c4';
      ctx.fillRect(3, y, 26, 4);
      ctx.fillRect(35, y, 26, 4);
      ctx.fillStyle = '#a4c7e4';
      ctx.fillRect(5, y, 10, 2);
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Clones a retro pixel facade texture with custom UV repeat and vertical offset
 * so building floor heights read consistently at giant-mech scale (~0.62u per story).
 */
function makeFacadeMat(
  baseTex: THREE.Texture,
  repeatX: number,
  repeatY: number,
  tintHex: number,
  offsetY = 0
): THREE.MeshStandardMaterial {
  const tex = baseTex.clone();
  configureRetroPixelTexture(tex, repeatX, repeatY);
  tex.offset.set(0, offsetY);
  return new THREE.MeshStandardMaterial({
    map: tex,
    color: tintHex,
    roughness: 0.82,
    metalness: 0.06,
    flatShading: true,
  });
}

function makeSkylineMat(
  baseTex: THREE.Texture,
  repeatX: number,
  repeatY: number,
  tintHex: number
): THREE.MeshStandardMaterial {
  const tex = baseTex.clone();
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return new THREE.MeshStandardMaterial({
    map: tex,
    color: tintHex,
    roughness: 0.72,
    metalness: 0.1,
    flatShading: true,
  });
}

function addTinyVehicle(
  parent: THREE.Object3D,
  x: number,
  z: number,
  rotY: number,
  kind: 'taxi' | 'kei' | 'bus'
): void {
  const g = new THREE.Group();
  g.position.set(x, 0, z);
  g.rotation.y = rotY;

  if (kind === 'bus') {
    // Iconic Tokyo blue-and-cream city bus (~0.44 units tall — ankle height to an 18m mech!)
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(0.36, 0.34, 1.08),
      new THREE.MeshStandardMaterial({ color: 0xf4f1e6, roughness: 0.65, flatShading: true })
    );
    body.position.y = 0.21;
    body.castShadow = true;
    g.add(body);
    const stripe = new THREE.Mesh(
      new THREE.BoxGeometry(0.38, 0.11, 1.06),
      new THREE.MeshStandardMaterial({ color: 0x2674c4, roughness: 0.55, flatShading: true })
    );
    stripe.position.y = 0.14;
    g.add(stripe);
    const win = new THREE.Mesh(
      new THREE.BoxGeometry(0.38, 0.11, 0.96),
      new THREE.MeshStandardMaterial({ color: 0x243b55, roughness: 0.3, flatShading: true })
    );
    win.position.y = 0.28;
    g.add(win);
  } else if (kind === 'taxi') {
    // Classic Japanese yellow/green Tokyo taxi (~0.24 units tall!)
    const lower = new THREE.Mesh(
      new THREE.BoxGeometry(0.28, 0.13, 0.56),
      new THREE.MeshStandardMaterial({ color: 0xf4c430, roughness: 0.55, flatShading: true })
    );
    lower.position.y = 0.09;
    lower.castShadow = true;
    g.add(lower);
    const greenBand = new THREE.Mesh(
      new THREE.BoxGeometry(0.29, 0.04, 0.54),
      new THREE.MeshStandardMaterial({ color: 0x1e8a52, roughness: 0.6, flatShading: true })
    );
    greenBand.position.y = 0.08;
    g.add(greenBand);
    const cab = new THREE.Mesh(
      new THREE.BoxGeometry(0.25, 0.1, 0.28),
      new THREE.MeshStandardMaterial({ color: 0x26384d, roughness: 0.3, flatShading: true })
    );
    cab.position.set(0, 0.19, -0.02);
    g.add(cab);
    const lamp = new THREE.Mesh(
      new THREE.BoxGeometry(0.08, 0.04, 0.06),
      new THREE.MeshBasicMaterial({ color: 0xff5a36 })
    );
    lamp.position.set(0, 0.25, -0.02);
    g.add(lamp);
  } else {
    // Boxy white/silver Japanese kei van (~0.28 units tall!)
    const van = new THREE.Mesh(
      new THREE.BoxGeometry(0.28, 0.24, 0.52),
      new THREE.MeshStandardMaterial({ color: 0xeef2f7, roughness: 0.6, flatShading: true })
    );
    van.position.y = 0.14;
    van.castShadow = true;
    g.add(van);
    const glass = new THREE.Mesh(
      new THREE.BoxGeometry(0.29, 0.09, 0.38),
      new THREE.MeshStandardMaterial({ color: 0x2a405c, roughness: 0.3, flatShading: true })
    );
    glass.position.set(0, 0.2, 0.03);
    g.add(glass);
  }

  parent.add(g);
}

function addUtilityPole(parent: THREE.Object3D, x: number, z: number): void {
  // Japanese concrete utility pole (denchu): ~1.05 units tall (~8m) — knee-to-hip height to giant mechs!
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x9aa4b2, roughness: 0.85, flatShading: true });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x3b4454, roughness: 0.7, flatShading: true });

  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.05, 1.08, 6), poleMat);
  pole.position.set(x, 0.56, z);
  pole.castShadow = true;
  parent.add(pole);

  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.035, 0.035), darkMat);
  arm.position.set(x, 0.98, z);
  parent.add(arm);

  const transformer = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.16, 6), darkMat);
  transformer.position.set(x + (x < 0 ? 0.07 : -0.07), 0.82, z);
  parent.add(transformer);
}

function addTrafficLight(parent: THREE.Object3D, x: number, z: number, faceDirX: number): void {
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x7b8698, roughness: 0.75, flatShading: true });
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.035, 0.82, 5), poleMat);
  pole.position.set(x, 0.43, z);
  parent.add(pole);

  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.03, 0.03), poleMat);
  arm.position.set(x + faceDirX * 0.22, 0.76, z);
  parent.add(arm);

  const housing = new THREE.Mesh(
    new THREE.BoxGeometry(0.24, 0.08, 0.07),
    new THREE.MeshStandardMaterial({ color: 0x262f3d, flatShading: true })
  );
  housing.position.set(x + faceDirX * 0.34, 0.76, z);
  parent.add(housing);

  const greenLight = new THREE.Mesh(
    new THREE.BoxGeometry(0.05, 0.045, 0.08),
    new THREE.MeshBasicMaterial({ color: 0x22e890 })
  );
  greenLight.position.set(x + faceDirX * 0.29, 0.76, z);
  parent.add(greenLight);

  const redLight = new THREE.Mesh(
    new THREE.BoxGeometry(0.05, 0.045, 0.08),
    new THREE.MeshBasicMaterial({ color: 0xff3b58 })
  );
  redLight.position.set(x + faceDirX * 0.39, 0.76, z);
  parent.add(redLight);
}

function addVendingMachine(parent: THREE.Object3D, x: number, z: number, colorHex: number): void {
  // Ankle-high Japanese vending machine (~0.28 units tall = ~2m!)
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(0.18, 0.28, 0.22),
    new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.48, flatShading: true })
  );
  body.position.set(x, 0.16, z);
  body.castShadow = true;
  parent.add(body);

  const display = new THREE.Mesh(
    new THREE.BoxGeometry(0.19, 0.13, 0.14),
    new THREE.MeshBasicMaterial({ color: 0xf4fbff })
  );
  display.position.set(x, 0.2, z);
  parent.add(display);
}

  // Shared foliage materials for crisp performance and vibrant anime Tokyo greenery
const TREE_MATS = {
  trunk: new THREE.MeshStandardMaterial({ color: 0x6b4d38, roughness: 0.92, flatShading: true }),
  sakuraTrunk: new THREE.MeshStandardMaterial({ color: 0x523b32, roughness: 0.92, flatShading: true }),
  planterStone: new THREE.MeshStandardMaterial({ color: 0xd0d6df, roughness: 0.88, flatShading: true }),
  planterSoil: new THREE.MeshStandardMaterial({ color: 0x5a4a3a, roughness: 0.95, flatShading: true }),
  leafEmerald: new THREE.MeshStandardMaterial({ color: 0x3ea852, roughness: 0.8, flatShading: true }),
  leafSpring: new THREE.MeshStandardMaterial({ color: 0x58c45e, roughness: 0.78, flatShading: true }),
  leafDeep: new THREE.MeshStandardMaterial({ color: 0x2b7e42, roughness: 0.84, flatShading: true }),
  leafSunlit: new THREE.MeshStandardMaterial({ color: 0x7ad666, roughness: 0.76, flatShading: true }),
  leafOlive: new THREE.MeshStandardMaterial({ color: 0x4b9944, roughness: 0.82, flatShading: true }),
  sakuraMid: new THREE.MeshStandardMaterial({ color: 0xffb3cf, roughness: 0.74, flatShading: true }),
  sakuraLight: new THREE.MeshStandardMaterial({ color: 0xffd2e5, roughness: 0.72, flatShading: true }),
  sakuraBlossom: new THREE.MeshStandardMaterial({ color: 0xffeaf3, roughness: 0.7, flatShading: true }),
  hedge: new THREE.MeshStandardMaterial({ color: 0x348a46, roughness: 0.86, flatShading: true }),
  hedgeTop: new THREE.MeshStandardMaterial({ color: 0x4fb558, roughness: 0.82, flatShading: true }),
  treeShadow: new THREE.MeshBasicMaterial({ color: 0x235931, transparent: true, opacity: 0.32 }),
};

/**
 * Multi-layered low-poly Japanese tree (Keyaki/Zelkova, Sakura Cherry Blossom, or Park Pine).
 * Keeps giant-mech scale (~0.9 to 1.8 units tall = ~7-13m trees) with lush anime canopies!
 */
function addAnimeTree(
  parent: THREE.Object3D,
  x: number,
  z: number,
  kind: 'keyaki' | 'sakura' | 'pine' = 'keyaki',
  scale = 1.0,
  withPlanter = false,
  castShadow = true
): void {
  const g = new THREE.Group();
  g.position.set(x, 0, z);
  g.rotation.y = ((Math.abs(x * 13 + z * 7) % 100) / 100) * Math.PI * 2;

  if (withPlanter) {
    const curb = new THREE.Mesh(new THREE.BoxGeometry(0.76 * scale, 0.14, 0.76 * scale), TREE_MATS.planterStone);
    curb.position.y = 0.08;
    g.add(curb);
    const soil = new THREE.Mesh(new THREE.BoxGeometry(0.62 * scale, 0.06, 0.62 * scale), TREE_MATS.planterSoil);
    soil.position.y = 0.14;
    g.add(soil);
  } else {
    // Soft grounded shadow disc on sunlit park grass
    const sh = new THREE.Mesh(new THREE.CircleGeometry(0.56 * scale, 8), TREE_MATS.treeShadow);
    sh.rotation.x = -Math.PI / 2;
    sh.position.y = 0.155;
    g.add(sh);
  }

  const baseY = withPlanter ? 0.14 : 0;

  if (kind === 'pine') {
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.05 * scale, 0.08 * scale, 0.45 * scale, 5), TREE_MATS.trunk);
    trunk.position.y = baseY + 0.22 * scale;
    g.add(trunk);

    const tiers: Array<[number, number, number, THREE.Material]> = [
      [0.52, 0.58, 0.56, TREE_MATS.leafDeep],
      [0.4, 0.52, 0.92, TREE_MATS.leafEmerald],
      [0.26, 0.44, 1.24, TREE_MATS.leafSpring],
    ];
    for (const [rad, h, y, mat] of tiers) {
      const cone = new THREE.Mesh(new THREE.ConeGeometry(rad * scale, h * scale, 6), mat);
      cone.position.y = baseY + y * scale;
      if (castShadow) cone.castShadow = true;
      g.add(cone);
    }
  } else {
    const isSakura = kind === 'sakura';
    const trunkH = 0.44 * scale;
    const trunk = new THREE.Mesh(
      new THREE.CylinderGeometry(0.045 * scale, 0.075 * scale, trunkH, 5),
      isSakura ? TREE_MATS.sakuraTrunk : TREE_MATS.trunk
    );
    trunk.position.y = baseY + trunkH * 0.5;
    g.add(trunk);

    const matMain = isSakura ? TREE_MATS.sakuraMid : TREE_MATS.leafEmerald;
    const matHigh = isSakura ? TREE_MATS.sakuraLight : TREE_MATS.leafSpring;
    const matTop = isSakura ? TREE_MATS.sakuraBlossom : TREE_MATS.leafSunlit;

    // 3 overlapping faceted foliage clusters for organic anime silhouette
    const puffs: Array<[number, number, number, number, THREE.Material]> = [
      [0, 0.68, 0, 0.42, matMain],
      [0.24, 0.58, 0.14, 0.3, matHigh],
      [-0.22, 0.62, -0.15, 0.31, isSakura ? TREE_MATS.sakuraLight : TREE_MATS.leafDeep],
      [0.04, 0.92, -0.05, 0.28, matTop],
    ];
    for (const [px, py, pz, r, mat] of puffs) {
      const puff = new THREE.Mesh(new THREE.DodecahedronGeometry(r * scale, 0), mat);
      puff.position.set(px * scale, baseY + py * scale, pz * scale);
      puff.scale.set(1.08, 0.88, 1.08);
      if (castShadow) puff.castShadow = true;
      g.add(puff);
    }
  }

  parent.add(g);
}

/**
 * Neat trimmed Japanese sidewalk/park hedge strip with low stone planter edging.
 */
function addHedgePlanter(
  parent: THREE.Object3D,
  x: number,
  z: number,
  width: number,
  depth: number,
  yBase = 0.08,
  height = 0.26
): void {
  const g = new THREE.Group();
  g.position.set(x, yBase, z);

  const rim = new THREE.Mesh(new THREE.BoxGeometry(width + 0.12, 0.1, depth + 0.12), TREE_MATS.planterStone);
  rim.position.y = 0.05;
  g.add(rim);

  const hedge = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), TREE_MATS.hedge);
  hedge.position.y = 0.08 + height * 0.5;
  hedge.castShadow = true;
  g.add(hedge);

  const top = new THREE.Mesh(
    new THREE.BoxGeometry(Math.max(0.1, width - 0.08), 0.06, Math.max(0.1, depth - 0.08)),
    TREE_MATS.hedgeTop
  );
  top.position.y = 0.08 + height + 0.02;
  g.add(top);

  parent.add(g);
}

/**
 * Miniature iconic vermilion Japanese Shinto Torii gate nestled inside Shiba Park.
 */
function addParkToriiGate(parent: THREE.Object3D, x: number, z: number): void {
  const g = new THREE.Group();
  g.position.set(x, 0, z);
  const redMat = new THREE.MeshStandardMaterial({ color: 0xd9342b, roughness: 0.58, flatShading: true });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x262d38, roughness: 0.75, flatShading: true });

  for (const sx of [-0.62, 0.62]) {
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.14, 0.22, 6), darkMat);
    base.position.set(sx, 0.11, 0);
    g.add(base);
    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.095, 1.55, 6), redMat);
    col.position.set(sx, 0.9, 0);
    col.castShadow = true;
    g.add(col);
  }
  const nuki = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.12, 0.12), redMat);
  nuki.position.y = 1.38;
  g.add(nuki);

  const kasagi = new THREE.Mesh(new THREE.BoxGeometry(2.08, 0.16, 0.2), redMat);
  kasagi.position.y = 1.66;
  g.add(kasagi);

  const cap = new THREE.Mesh(new THREE.BoxGeometry(2.18, 0.07, 0.24), darkMat);
  cap.position.y = 1.76;
  g.add(cap);

  parent.add(g);
}

/**
 * Organic low-poly park bush cluster for lush layered Tokyo park undergrowth.
 */
function addBushCluster(parent: THREE.Object3D, x: number, z: number, scale = 1.0, sakura = false): void {
  const g = new THREE.Group();
  g.position.set(x, 0.14, z);
  const m1 = sakura ? TREE_MATS.sakuraMid : TREE_MATS.leafDeep;
  const m2 = sakura ? TREE_MATS.sakuraLight : TREE_MATS.leafEmerald;
  const m3 = sakura ? TREE_MATS.sakuraBlossom : TREE_MATS.leafSpring;

  const specs: Array<[number, number, number, number, THREE.Material]> = [
    [0, 0.2, 0, 0.36, m1],
    [0.26, 0.16, 0.1, 0.28, m2],
    [-0.24, 0.17, -0.08, 0.27, m3],
  ];
  for (const [px, py, pz, r, mat] of specs) {
    const m = new THREE.Mesh(new THREE.DodecahedronGeometry(r * scale, 0), mat);
    m.position.set(px * scale, py * scale, pz * scale);
    m.scale.set(1.15, 0.76, 1.1);
    g.add(m);
  }
  parent.add(g);
}

/**
 * Refined miniature Tokyo rooftop garden terrace (wood deck + stone rim + tiny potted shrubs).
 */
function addRooftopGarden(parent: THREE.Object3D, x: number, z: number, yBase: number): void {
  const g = new THREE.Group();
  g.position.set(x, yBase, z);
  const deck = new THREE.Mesh(
    new THREE.BoxGeometry(1.05, 0.06, 1.65),
    new THREE.MeshStandardMaterial({ color: 0xb99770, roughness: 0.88, flatShading: true })
  );
  deck.position.y = 0.03;
  g.add(deck);
  for (const [sx, sz, r] of [
    [-0.26, -0.45, 0.22],
    [0.24, -0.35, 0.18],
    [-0.2, 0.42, 0.2],
    [0.26, 0.48, 0.17],
  ]) {
    const pot = new THREE.Mesh(new THREE.BoxGeometry(r * 1.4, 0.1, r * 1.4), TREE_MATS.planterStone);
    pot.position.set(sx, 0.09, sz);
    g.add(pot);
    const bush = new THREE.Mesh(new THREE.DodecahedronGeometry(r, 0), sx < 0 ? TREE_MATS.leafEmerald : TREE_MATS.leafSpring);
    bush.position.set(sx, 0.22, sz);
    bush.scale.set(1.05, 0.8, 1.05);
    g.add(bush);
  }
  parent.add(g);
}

/**
 * Iconic red-and-white Tokyo Tower carefully proportioned (~16.2u total height at z=-64)
 * so its entire arched base, Main Deck, Top Deck, and bright white spire fit cleanly inside the sunlit blue sky!
 */
function buildTokyoTower(scene: THREE.Scene, x: number, z: number): void {
  const grp = new THREE.Group();
  grp.position.set(x, 0, z);
  const redMat = new THREE.MeshStandardMaterial({ color: 0xeb3b2e, roughness: 0.48, flatShading: true });
  const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fbff, roughness: 0.48, flatShading: true });
  const deckGlassMat = new THREE.MeshStandardMaterial({ color: 0x235280, roughness: 0.3, flatShading: true });

  // FootTown base podium cleanly grounding Tokyo Tower behind the park treeline
  const podium = new THREE.Mesh(new THREE.BoxGeometry(3.8, 1.5, 3.8), whiteMat);
  podium.position.y = 0.75;
  grp.add(podium);

  // Tapered 4-sided red-and-white tower tiers with classic Tokyo Tower proportions
  const tiers: Array<[number, number, number, number, THREE.Material]> = [
    [2.15, 1.32, 2.8, 2.7, redMat],
    [1.32, 0.92, 2.3, 5.2, whiteMat],
    [0.92, 0.58, 2.5, 7.6, redMat],
    [0.58, 0.35, 2.1, 9.9, whiteMat],
    [0.35, 0.13, 2.3, 12.1, redMat],
  ];
  for (const [rBot, rTop, h, y, mat] of tiers) {
    const seg = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBot, h, 4), mat);
    seg.position.y = y;
    seg.rotation.y = Math.PI / 4;
    grp.add(seg);
  }

  // Main Deck (150m observation floor)
  const mainDeck = new THREE.Mesh(new THREE.BoxGeometry(2.25, 0.82, 2.25), whiteMat);
  mainDeck.position.y = 6.35;
  grp.add(mainDeck);
  const deckBand = new THREE.Mesh(new THREE.BoxGeometry(2.36, 0.28, 2.36), deckGlassMat);
  deckBand.position.y = 6.38;
  grp.add(deckBand);

  // Top Deck (250m observation box)
  const topDeck = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.52, 1.1), whiteMat);
  topDeck.position.y = 10.9;
  grp.add(topDeck);
  const topBand = new THREE.Mesh(new THREE.BoxGeometry(1.16, 0.18, 1.16), deckGlassMat);
  topBand.position.y = 10.92;
  grp.add(topBand);

  // Bright white broadcast spire reaching into the cerulean sky
  const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.11, 3.1, 4), whiteMat);
  spire.position.y = 14.65;
  grp.add(spire);

  scene.add(grp);
}

/**
 * Elevated Tokyo Shuto Expressway / Yurikamome Viaduct + animated white-and-blue commuter train
 * gliding cleanly behind Shiba Park!
 */
function buildElevatedViaductAndTrain(scene: THREE.Scene, zPos: number): THREE.Group {
  const viaduct = new THREE.Group();
  viaduct.position.set(0, 0, zPos);

  const concreteMat = new THREE.MeshStandardMaterial({ color: 0xd5dce6, roughness: 0.85, flatShading: true });
  const deckDarkMat = new THREE.MeshStandardMaterial({ color: 0x7b8798, roughness: 0.9, flatShading: true });
  const railMat = new THREE.MeshStandardMaterial({ color: 0xeaf0f7, roughness: 0.7, flatShading: true });

  // Main elevated deck spanning east-west across the city
  const deck = new THREE.Mesh(new THREE.BoxGeometry(156, 0.48, 2.6), concreteMat);
  deck.position.y = 2.45;
  viaduct.add(deck);

  const trackBed = new THREE.Mesh(new THREE.BoxGeometry(156, 0.08, 2.1), deckDarkMat);
  trackBed.position.y = 2.71;
  viaduct.add(trackBed);

  // Low noise-barrier guardrails along both sides
  for (const sz of [-1.22, 1.22]) {
    const barrier = new THREE.Mesh(new THREE.BoxGeometry(156, 0.34, 0.14), railMat);
    barrier.position.set(0, 2.84, sz);
    viaduct.add(barrier);
  }

  // Sculpted concrete T-piers
  for (let px = -64; px <= 64; px += 10.5) {
    if (Math.abs(px) < 4.5) continue; // Keep clear arch over Minato Avenue!
    const col = new THREE.Mesh(new THREE.BoxGeometry(0.85, 2.25, 0.95), concreteMat);
    col.position.set(px, 1.12, 0);
    viaduct.add(col);
    const cap = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.32, 2.3), concreteMat);
    cap.position.set(px, 2.16, 0);
    viaduct.add(cap);
  }
  scene.add(viaduct);

  // Sleek 5-car Japanese commuter / Yurikamome elevated train gliding across the viaduct
  const train = new THREE.Group();
  train.position.set(-22, 2.78, zPos);
  const carBodyMat = new THREE.MeshStandardMaterial({ color: 0xf7faff, roughness: 0.42, flatShading: true });
  const carStripeMat = new THREE.MeshStandardMaterial({ color: 0x1e88e5, roughness: 0.45, flatShading: true });
  const carWinMat = new THREE.MeshStandardMaterial({ color: 0x223854, roughness: 0.25, flatShading: true });
  const noseMat = new THREE.MeshStandardMaterial({ color: 0xe6f0fa, roughness: 0.4, flatShading: true });

  for (let i = 0; i < 5; i++) {
    const cx = (i - 2) * 2.55;
    const car = new THREE.Mesh(new THREE.BoxGeometry(2.35, 0.68, 0.74), carBodyMat);
    car.position.set(cx, 0.36, 0);
    train.add(car);

    const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.38, 0.14, 0.77), carStripeMat);
    stripe.position.set(cx, 0.22, 0);
    train.add(stripe);

    const winBand = new THREE.Mesh(new THREE.BoxGeometry(2.08, 0.22, 0.77), carWinMat);
    winBand.position.set(cx, 0.46, 0);
    train.add(winBand);
  }
  // Aerodynamic front/rear cab caps
  for (const dir of [-1, 1]) {
    const nose = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.56, 0.68), noseMat);
    nose.position.set(dir * 6.45, 0.31, 0);
    train.add(nose);
  }

  scene.add(train);
  return train;
}

/**
 * Varied architectural Tokyo skyscraper silhouette (stepped, slanted crown, twin tower, or sleek spire)
 * for authentic Minato / Roppongi / Shinjuku distant depth!
 */
function addSkylineTower(
  scene: THREE.Scene,
  x: number,
  z: number,
  w: number,
  h: number,
  d: number,
  mat: THREE.Material,
  roofMat: THREE.Material,
  style: 'stepped' | 'slant' | 'spire' | 'block' | 'twin',
  accentColor?: number
): void {
  const g = new THREE.Group();
  g.position.set(x, 0, z);

  if (style === 'twin') {
    const tw = w * 0.44;
    for (const sx of [-w * 0.28, w * 0.28]) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(tw, h, d), [mat, mat, roofMat, roofMat, mat, mat]);
      m.position.set(sx, h * 0.5, 0);
      g.add(m);
    }
    const bridge = new THREE.Mesh(new THREE.BoxGeometry(w * 0.62, 0.65, d * 0.5), roofMat);
    bridge.position.y = h * 0.72;
    g.add(bridge);
  } else if (style === 'stepped') {
    const h1 = h * 0.68;
    const h2 = h * 0.32;
    const b1 = new THREE.Mesh(new THREE.BoxGeometry(w, h1, d), [mat, mat, roofMat, roofMat, mat, mat]);
    b1.position.y = h1 * 0.5;
    g.add(b1);
    const b2 = new THREE.Mesh(new THREE.BoxGeometry(w * 0.68, h2, d * 0.68), [mat, mat, roofMat, roofMat, mat, mat]);
    b2.position.y = h1 + h2 * 0.5;
    g.add(b2);
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, 1.8, 4), roofMat);
    mast.position.y = h + 0.9;
    g.add(mast);
  } else if (style === 'slant') {
    const mainH = h * 0.82;
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, mainH, d), [mat, mat, roofMat, roofMat, mat, mat]);
    b.position.y = mainH * 0.5;
    g.add(b);
    const crownH = h * 0.22;
    const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.08, w * 0.68, crownH, 4), roofMat);
    crown.position.y = mainH + crownH * 0.5;
    crown.rotation.y = Math.PI / 4;
    crown.scale.set(1.0, 1.0, d / Math.max(1, w));
    g.add(crown);
  } else {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), [mat, mat, roofMat, roofMat, mat, mat]);
    b.position.y = h * 0.5;
    g.add(b);
    const cap = new THREE.Mesh(new THREE.BoxGeometry(w + 0.16, 0.24, d + 0.16), roofMat);
    cap.position.y = h + 0.1;
    g.add(cap);
    if (style === 'spire') {
      const ph = new THREE.Mesh(new THREE.BoxGeometry(w * 0.45, 0.9, d * 0.45), roofMat);
      ph.position.y = h + 0.55;
      g.add(ph);
      const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.1, 2.2, 4), roofMat);
      spire.position.y = h + 2.0;
      g.add(spire);
    }
  }

  if (accentColor !== undefined) {
    const band = new THREE.Mesh(
      new THREE.BoxGeometry(w + 0.08, 0.32, d + 0.08),
      new THREE.MeshBasicMaterial({ color: accentColor })
    );
    band.position.y = h * 0.86;
    g.add(band);
  }

  scene.add(g);
}

/**
 * Distant sunlit Kanto green-blue mountain range + iconic snow-capped Mt. Fuji on the far horizon!
 */
function buildDistantHorizonMountainsAndFuji(scene: THREE.Scene): void {
  // Soft atmospheric rolling green-blue Kanto hills behind the metropolis
  const ridgeFarMat = new THREE.MeshBasicMaterial({ color: 0x9ac8e6, fog: false });
  const ridgeMidMat = new THREE.MeshBasicMaterial({ color: 0x7cb3c7, fog: false });
  const hillGreenMat = new THREE.MeshBasicMaterial({ color: 0x6ea89c, fog: false });

  const hills: Array<[number, number, number, number, THREE.Material]> = [
    [-96, -158, 46, 13.5, ridgeFarMat],
    [-46, -162, 40, 11.4, ridgeMidMat],
    [-10, -166, 38, 9.8, ridgeFarMat],
    [66, -160, 46, 12.6, ridgeMidMat],
    [-72, -146, 32, 8.6, hillGreenMat],
    [94, -148, 34, 9.2, hillGreenMat],
  ];
  for (const [hx, hz, rad, height, mat] of hills) {
    const m = new THREE.Mesh(new THREE.ConeGeometry(rad, height, 7), mat);
    m.position.set(hx, height * 0.44, hz);
    m.scale.set(1.6, 1.0, 0.55);
    scene.add(m);
  }

  // Iconic snow-capped Mt. Fuji rising serenely in the open center-right Tokyo vista (cleanly below top HUD pill!)
  const fuji = new THREE.Group();
  fuji.position.set(13.0, 0, -168);

  const fujiBaseMat = new THREE.MeshBasicMaterial({ color: 0x6f9fd2, fog: false });
  const fujiMidMat = new THREE.MeshBasicMaterial({ color: 0x8db8e2, fog: false });
  const fujiSnowMat = new THREE.MeshBasicMaterial({ color: 0xf9fcff, fog: false });

  const lowerSlope = new THREE.Mesh(new THREE.CylinderGeometry(11.0, 36, 10.6, 12), fujiBaseMat);
  lowerSlope.position.y = 5.1;
  lowerSlope.scale.set(1.22, 1.0, 0.52);
  fuji.add(lowerSlope);

  const midSlope = new THREE.Mesh(new THREE.CylinderGeometry(6.8, 11.1, 2.6, 12), fujiMidMat);
  midSlope.position.y = 11.7;
  midSlope.scale.set(1.22, 1.0, 0.52);
  fuji.add(midSlope);

  const snowCap = new THREE.Mesh(new THREE.CylinderGeometry(2.3, 6.9, 3.6, 12), fujiSnowMat);
  snowCap.position.y = 14.8;
  snowCap.scale.set(1.22, 1.0, 0.52);
  fuji.add(snowCap);

  scene.add(fuji);

  // 3D low-poly sunlit anime clouds drifting softly high above the skyline (gentle parallax!)
  const cloudWhite = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false });
  const cloudShadow = new THREE.MeshBasicMaterial({ color: 0xc8e4fc, fog: false });
  const cloudSpecs: Array<[number, number, number, number]> = [
    [-48, 21.0, -148, 1.15],
    [-4, 22.8, -158, 1.22],
    [48, 20.6, -150, 1.1],
  ];
  for (const [cx, cy, cz, sc] of cloudSpecs) {
    const cg = new THREE.Group();
    cg.position.set(cx, cy, cz);
    const base = new THREE.Mesh(new THREE.BoxGeometry(18 * sc, 2.2 * sc, 4.5 * sc), cloudShadow);
    base.position.y = -0.5 * sc;
    cg.add(base);
    const puff1 = new THREE.Mesh(new THREE.BoxGeometry(16 * sc, 2.6 * sc, 4.0 * sc), cloudWhite);
    puff1.position.set(-0.6 * sc, 0.6 * sc, 0.2 * sc);
    cg.add(puff1);
    const puff2 = new THREE.Mesh(new THREE.BoxGeometry(8.5 * sc, 3.0 * sc, 3.6 * sc), cloudWhite);
    puff2.position.set(-2.5 * sc, 2.4 * sc, 0.3 * sc);
    cg.add(puff2);
    const puff3 = new THREE.Mesh(new THREE.BoxGeometry(6.8 * sc, 2.4 * sc, 3.4 * sc), cloudWhite);
    puff3.position.set(3.4 * sc, 1.9 * sc, 0.1 * sc);
    cg.add(puff3);
    scene.add(cg);
  }
}

function buildRubbleFootprint(obs: CoverObstacle): THREE.Group {
  const rubble = new THREE.Group();
  rubble.position.set(obs.x, 0, obs.z);
  const scorch = new THREE.Mesh(
    new THREE.PlaneGeometry(obs.width + 0.5, obs.depth + 0.5),
    new THREE.MeshBasicMaterial({ color: 0x3b3f4a, transparent: true, opacity: 0.85 })
  );
  scorch.rotation.x = -Math.PI / 2;
  scorch.position.y = 0.028;
  rubble.add(scorch);

  const chunkMat = new THREE.MeshStandardMaterial({ color: 0xb9bec8, roughness: 0.92, flatShading: true });
  const darkChunkMat = new THREE.MeshStandardMaterial({ color: 0x6f7785, roughness: 0.92, flatShading: true });
  const count = 9;
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1) - 0.5;
    const w = 0.25 + ((i * 37) % 10) * 0.03;
    const h = 0.12 + ((i * 53) % 7) * 0.025;
    const d = 0.22 + ((i * 19) % 8) * 0.03;
    const chunk = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), i % 2 === 0 ? chunkMat : darkChunkMat);
    chunk.position.set(t * (obs.width * 0.82), h * 0.5, (((i * 29) % 10) / 10 - 0.5) * (obs.depth * 0.72));
    chunk.rotation.y = i * 0.7;
    rubble.add(chunk);
  }
  rubble.visible = false;
  return rubble;
}

export function buildBattlefield(
  scene: THREE.Scene,
  textures: GameTextures,
  obstacles: CoverObstacle[],
  coverSpots: CoverSpot[]
): BattlefieldScene {
  // === 1. CLEAR DAYTIME JAPANESE ANIME SKY & ATMOSPHERIC PERSPECTIVE ===
  scene.background = new THREE.Color(0x6ec0ff);
  // Linear fog keeps the entire combat arena 100% crisp (dist < 46) while washing distant skyline into luminous summer blue haze!
  scene.fog = new THREE.Fog(0xc4e7ff, 46, 178);

  const skyDome = new THREE.Mesh(
    new THREE.SphereGeometry(265, 24, 16),
    new THREE.MeshBasicMaterial({ map: makeDaytimeTokyoSkyTexture(), side: THREE.BackSide, fog: false })
  );
  scene.add(skyDome);

  const sunDisc = new THREE.Mesh(
    new THREE.CircleGeometry(14, 18),
    new THREE.MeshBasicMaterial({ color: 0xfffce8, fog: false })
  );
  sunDisc.position.set(-58, 72, -165);
  sunDisc.lookAt(0, 0, 0);
  scene.add(sunDisc);

  // Crisp bright Japanese anime daylight: warm sun + cool cerulean sky bounce
  const hemi = new THREE.HemisphereLight(0xdaf1ff, 0x7c939e, 1.65);
  scene.add(hemi);

  const sunLight = new THREE.DirectionalLight(0xfff7e6, 2.65);
  sunLight.position.set(-22, 36, -16);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(1024, 1024);
  sunLight.shadow.camera.left = -28;
  sunLight.shadow.camera.right = 28;
  sunLight.shadow.camera.top = 24;
  sunLight.shadow.camera.bottom = -24;
  sunLight.shadow.bias = -0.0008;
  scene.add(sunLight);

  const fillLight = new THREE.DirectionalLight(0x7cc8ff, 0.95);
  fillLight.position.set(24, 18, 22);
  scene.add(fillLight);

  // === 2. CONTINUOUS TOKYO DISTRICT GROUND, BOULEVARD & PARK GREENBELT ===
  const cityBase = new THREE.Mesh(
    new THREE.PlaneGeometry(380, 380),
    new THREE.MeshStandardMaterial({ color: 0xb7c4ce, roughness: 0.92, flatShading: true })
  );
  cityBase.rotation.x = -Math.PI / 2;
  cityBase.position.y = -0.04;
  cityBase.receiveShadow = true;
  scene.add(cityBase);

  const asphaltMat = new THREE.MeshStandardMaterial({
    map: textures.asphalt,
    color: 0xc5ceda,
    roughness: 0.9,
    metalness: 0.04,
  });

  // Playable arena intersection ground plane (raycast target — exact same bounds!)
  const deckGeo = new THREE.PlaneGeometry(ARENA_HALF_W * 2 + 2.4, ARENA_HALF_D * 2 + 12);
  deckGeo.rotateX(-Math.PI / 2);
  const groundPlane = new THREE.Mesh(deckGeo, asphaltMat);
  groundPlane.receiveShadow = true;
  groundPlane.name = 'ground';
  scene.add(groundPlane);

  // Continuous Minato Avenue extending straight north into the distant skyline (eliminates flat grey void!)
  const northAvenueMat = new THREE.MeshStandardMaterial({
    map: textures.asphalt.clone(),
    color: 0xc1cbd8,
    roughness: 0.9,
    metalness: 0.04,
  });
  configureRetroPixelTexture(northAvenueMat.map!, 3, 12);
  const northAvenue = new THREE.Mesh(new THREE.PlaneGeometry(15.6, 118), northAvenueMat);
  northAvenue.rotation.x = -Math.PI / 2;
  northAvenue.position.set(0, -0.006, -77.5);
  northAvenue.receiveShadow = true;
  scene.add(northAvenue);

  // East-West cross-street asphalt extending between city blocks (aspect-correct UV repeat!)
  const crossStreetMat = new THREE.MeshStandardMaterial({
    map: textures.asphalt.clone(),
    color: 0xc5ceda,
    roughness: 0.9,
    metalness: 0.04,
  });
  configureRetroPixelTexture(crossStreetMat.map!, 130 / 8.8, 1.0);
  const crossStreet = new THREE.Mesh(new THREE.PlaneGeometry(130, 8.8), crossStreetMat);
  crossStreet.rotation.x = -Math.PI / 2;
  crossStreet.position.set(0, -0.01, -0.8);
  crossStreet.receiveShadow = true;
  scene.add(crossStreet);

  const northCrossMat = new THREE.MeshStandardMaterial({
    map: textures.asphalt.clone(),
    color: 0xc5ceda,
    roughness: 0.9,
    metalness: 0.04,
  });
  configureRetroPixelTexture(northCrossMat.map!, 148 / 8.8, 6.2 / 8.8);
  const northCrossAve = new THREE.Mesh(new THREE.PlaneGeometry(148, 6.2), northCrossMat);
  northCrossAve.rotation.x = -Math.PI / 2;
  northCrossAve.position.set(0, -0.008, -18.6);
  northCrossAve.receiveShadow = true;
  scene.add(northCrossAve);

  // Raised concrete Tokyo sidewalks flanking East & West edges + clean curbstone + tenji tactile strips
  const baseSidewalkTex = makeSidewalkTexture();
  const sidewalkTexRun = baseSidewalkTex.clone();
  const sidewalkW = 3.8;
  const sidewalkLen = ARENA_HALF_D * 2 + 12;
  configureRetroPixelTexture(sidewalkTexRun, sidewalkW / 2.2, sidewalkLen / 2.2);
  const sidewalkRunMat = new THREE.MeshStandardMaterial({
    map: sidewalkTexRun,
    color: 0xe6ebf0,
    roughness: 0.88,
    flatShading: true,
  });

  // Clean general concrete mat for park curbs & building aprons (no bunker stripes!)
  const sidewalkMat = new THREE.MeshStandardMaterial({
    map: configureRetroPixelTexture(baseSidewalkTex.clone(), 2, 2),
    color: 0xdfe5ec,
    roughness: 0.88,
    flatShading: true,
  });

  const curbStoneMat = new THREE.MeshStandardMaterial({
    color: 0xbac3cf,
    roughness: 0.9,
    flatShading: true,
  });

  const tenjiTex = makeTenjiTexture();
  const tenjiLen = ARENA_HALF_D * 2 + 6;
  configureRetroPixelTexture(tenjiTex, 1, tenjiLen / 0.9);
  const tactileMat = new THREE.MeshStandardMaterial({
    map: tenjiTex,
    roughness: 0.78,
    flatShading: true,
  });

  for (const side of [-1, 1]) {
    // Clean tiled Tokyo sidewalk promenade
    const sw = new THREE.Mesh(new THREE.BoxGeometry(sidewalkW, 0.14, sidewalkLen), sidewalkRunMat);
    sw.position.set(side * (ARENA_HALF_W + 2.5), 0.05, 1.5);
    sw.receiveShadow = true;
    scene.add(sw);

    // Crisp curbstone border separating road asphalt from raised sidewalk
    const curbEdge = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.155, sidewalkLen), curbStoneMat);
    curbEdge.position.set(side * (ARENA_HALF_W + 0.62), 0.052, 1.5);
    curbEdge.receiveShadow = true;
    scene.add(curbEdge);

    // Authentic yellow Japanese tenji tactile paving strip
    const tactile = new THREE.Mesh(new THREE.PlaneGeometry(0.22, tenjiLen), tactileMat);
    tactile.rotation.x = -Math.PI / 2;
    tactile.position.set(side * (ARENA_HALF_W + 0.96), 0.126, 0);
    scene.add(tactile);
  }

  // Crisp Japanese Tokyo Avenue Markings: center double yellow line, lane dashes, stop lines, zebra crosswalks!
  const whitePaint = new THREE.MeshBasicMaterial({ color: 0xf8fbff, transparent: true, opacity: 0.84 });
  const yellowPaint = new THREE.MeshBasicMaterial({ color: 0xf5b82e, transparent: true, opacity: 0.82 });

  // Outer avenue curb edges
  for (const x of [-14.2, 14.2]) {
    const edge = new THREE.Mesh(new THREE.PlaneGeometry(0.18, ARENA_HALF_D * 2 + 4), whitePaint);
    edge.rotation.x = -Math.PI / 2;
    edge.position.set(x, 0.015, 0);
    scene.add(edge);
  }
  // Center Japanese orange-yellow median divider (north & south of scramble intersection)
  for (const [zStart, zEnd] of [
    [-13.5, -7.2],
    [6.6, 13.5],
  ]) {
    const len = zEnd - zStart;
    for (const dx of [-0.12, 0.12]) {
      const line = new THREE.Mesh(new THREE.PlaneGeometry(0.1, len), yellowPaint);
      line.rotation.x = -Math.PI / 2;
      line.position.set(dx, 0.016, (zStart + zEnd) * 0.5);
      scene.add(line);
    }
  }
  // Dashed lane lines on left & right lanes
  for (const lx of [-5.2, 5.2]) {
    for (let z = -12.2; z <= 12.2; z += 2.6) {
      if (Math.abs(z) < 5.5) continue;
      const dash = new THREE.Mesh(new THREE.PlaneGeometry(0.14, 1.35), whitePaint);
      dash.rotation.x = -Math.PI / 2;
      dash.position.set(lx, 0.016, z);
      scene.add(dash);
    }
  }
  // Distant boulevard lane dashes leading the eye north into the skyline
  for (const lx of [-4.2, 4.2]) {
    for (let z = -23; z >= -74; z -= 4.2) {
      const dash = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 1.8), whitePaint);
      dash.rotation.x = -Math.PI / 2;
      dash.position.set(lx, 0.012, z);
      scene.add(dash);
    }
  }

  // Wide Tokyo Zebra Crosswalks (North & South of the main intersection!)
  for (const cz of [-9.4, 9.2]) {
    for (let cx = -12.6; cx <= 12.6; cx += 1.15) {
      const bar = new THREE.Mesh(new THREE.PlaneGeometry(0.56, 2.0), whitePaint);
      bar.rotation.x = -Math.PI / 2;
      bar.position.set(cx, 0.02, cz);
      scene.add(bar);
    }
    const stopBar = new THREE.Mesh(new THREE.PlaneGeometry(25.2, 0.24), whitePaint);
    stopBar.rotation.x = -Math.PI / 2;
    stopBar.position.set(0, 0.018, cz + (cz > 0 ? 1.55 : -1.55));
    scene.add(stopBar);
  }
  // Side street crosswalks (West & East)
  for (const cx of [-12.6, 12.6]) {
    for (let cz = -3.8; cz <= 2.4; cz += 1.05) {
      const bar = new THREE.Mesh(new THREE.PlaneGeometry(1.75, 0.5), whitePaint);
      bar.rotation.x = -Math.PI / 2;
      bar.position.set(cx, 0.02, cz);
      scene.add(bar);
    }
  }
  // Northern park promenade crosswalk across the continuing avenue
  for (let cx = -6.2; cx <= 6.2; cx += 1.1) {
    const bar = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 1.65), whitePaint);
    bar.rotation.x = -Math.PI / 2;
    bar.position.set(cx, 0.016, -21.2);
    scene.add(bar);
  }

  // === 3. MINIATURE TOKYO STREET PROPS & LUSH AVENUE GREENERY (GIANT-MECH SCALE!) ===
  const wireMat = new THREE.LineBasicMaterial({ color: 0x333c4d, transparent: true, opacity: 0.42 });
  for (const side of [-1, 1]) {
    const px = side * (ARENA_HALF_W + 1.15);
    const poleZs = [-11.5, -5.8, 0.2, 6.2, 11.8];
    for (let i = 0; i < poleZs.length; i++) {
      addUtilityPole(scene, px, poleZs[i]);
      if (i > 0) {
        for (const ox of [-0.14, 0.14]) {
          const lineGeo = new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(px + ox, 0.98, poleZs[i - 1]),
            new THREE.Vector3(px + ox, 0.98, poleZs[i]),
          ]);
          scene.add(new THREE.Line(lineGeo, wireMat));
        }
      }
    }

    // Lush tree-lined Tokyo sidewalk promenade: trimmed boxwood hedges + alternating Keyaki & Sakura trees!
    const hedgeSegments: Array<[number, number]> = [
      [-12.2, 4.4],
      [-7.2, 3.2],
      [4.2, 3.8],
      [9.4, 4.6],
    ];
    for (const [hz, hLen] of hedgeSegments) {
      addHedgePlanter(scene, side * (ARENA_HALF_W + 2.35), hz, 0.58, hLen, 0.08, 0.24);
    }

    const avenueTrees: Array<[number, 'keyaki' | 'sakura', number]> = [
      [-13.4, 'keyaki', 1.15],
      [-9.8, 'sakura', 1.05],
      [-6.2, 'keyaki', 1.2],
      [-3.2, 'keyaki', 0.98],
      [2.6, 'sakura', 1.08],
      [5.8, 'keyaki', 1.18],
      [9.2, 'keyaki', 1.12],
      [12.4, 'sakura', 1.02],
    ];
    for (const [tz, kind, sc] of avenueTrees) {
      addAnimeTree(scene, side * (ARENA_HALF_W + 2.55), tz, kind, sc, true, true);
    }

    addVendingMachine(scene, side * (ARENA_HALF_W + 1.65), 4.6, 0xd93030);
    addVendingMachine(scene, side * (ARENA_HALF_W + 1.65), 4.92, 0x2574d8);
    addVendingMachine(scene, side * (ARENA_HALF_W + 1.65), -7.4, 0xf2f5fa);
  }

  // Miniature traffic lights at intersection crosswalk corners
  addTrafficLight(scene, -15.4, -7.8, 1);
  addTrafficLight(scene, 15.4, -7.8, -1);
  addTrafficLight(scene, -15.4, 7.6, 1);
  addTrafficLight(scene, 15.4, 7.6, -1);

  // Miniature parked Tokyo vehicles along curbs (purely decorative, outside combat footprint!)
  addTinyVehicle(scene, -15.6, 4.2, 0.04, 'taxi');
  addTinyVehicle(scene, -15.5, 2.8, -0.06, 'kei');
  addTinyVehicle(scene, 15.6, 2.2, Math.PI + 0.05, 'bus'); // Iconic ankle-high Tokyo city bus!
  addTinyVehicle(scene, 15.5, -4.6, Math.PI - 0.03, 'taxi');
  addTinyVehicle(scene, -15.5, -9.8, 0.02, 'kei');
  addTinyVehicle(scene, 15.5, 8.8, Math.PI, 'kei');

  // === 3B. SHIBA PARK & MINATO GREENBELT (LUSH MIDGROUND GREENERY FRAMING TOKYO TOWER!) ===
  const parkGrassTex = makeParkGrassTexture();
  const parkGrassMat = new THREE.MeshStandardMaterial({
    map: parkGrassTex,
    color: 0xffffff,
    roughness: 0.9,
    flatShading: true,
  });
  const parkWalkMat = new THREE.MeshStandardMaterial({ color: 0xe6e2d8, roughness: 0.9, flatShading: true });

  // Central tree-lined avenue median strip running north from the intersection toward the skyline
  addHedgePlanter(scene, 0, -29.5, 1.35, 14.5, 0.02, 0.28);
  for (const [mz, kind, sc] of [
    [-23.8, 'sakura', 1.15],
    [-27.8, 'keyaki', 1.25],
    [-31.6, 'keyaki', 1.18],
    [-35.4, 'sakura', 1.12],
  ] as Array<[number, 'keyaki' | 'sakura', number]>) {
    addAnimeTree(scene, 0, mz, kind, sc, false, false);
  }

  // Two expansive sunlit Tokyo park blocks flanking Minato Avenue (extending seamlessly under & past the viaduct!)
  for (const [px, pw, pd] of [
    [-28.5, 41.5, 31.0], // West Shiba Park (with vermilion Torii gate & lush sakura grove!)
    [28.5, 41.5, 31.0], // East Minato Park (with reflection pond & zelkova grove!)
  ]) {
    const curb = new THREE.Mesh(new THREE.BoxGeometry(pw + 0.8, 0.14, pd + 0.8), sidewalkMat);
    curb.position.set(px, 0.04, -37.6);
    curb.receiveShadow = true;
    scene.add(curb);

    const lawn = new THREE.Mesh(new THREE.BoxGeometry(pw, 0.16, pd), parkGrassMat);
    lawn.position.set(px, 0.06, -37.6);
    lawn.receiveShadow = true;
    scene.add(lawn);

    // Sunlit stone promenade path along the south park edge
    const walk = new THREE.Mesh(new THREE.BoxGeometry(pw - 1.2, 0.04, 1.5), parkWalkMat);
    walk.position.set(px, 0.15, -23.1);
    scene.add(walk);

    // Trimmed low perimeter hedges along the boulevard & cross-avenue edges
    addHedgePlanter(scene, px, -22.25, pw * 0.68, 0.55, 0.12, 0.28);
  }

  // Diagonal sunlit stone paths inside West & East Parks
  const westPath = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.04, 17.5), parkWalkMat);
  westPath.position.set(-14.5, 0.155, -31.5);
  westPath.rotation.y = 0.18;
  scene.add(westPath);

  // Iconic Vermilion Shinto Torii Gate in West Shiba Park framing the vista toward Tokyo Tower!
  addParkToriiGate(scene, -13.6, -26.2);

  // Sparkling East Minato Park reflection pond
  const pondRim = new THREE.Mesh(
    new THREE.BoxGeometry(8.6, 0.12, 5.4),
    TREE_MATS.planterStone
  );
  pondRim.position.set(17.5, 0.14, -30.5);
  scene.add(pondRim);
  const pondWater = new THREE.Mesh(
    new THREE.PlaneGeometry(7.9, 4.7),
    new THREE.MeshStandardMaterial({
      color: 0x3ea8e8,
      emissive: 0x164a78,
      emissiveIntensity: 0.28,
      roughness: 0.22,
      metalness: 0.15,
    })
  );
  pondWater.rotation.x = -Math.PI / 2;
  pondWater.position.set(17.5, 0.21, -30.5);
  scene.add(pondWater);

  // Lush curated park groves & undergrowth clusters (organic dense Shiba Park canopy framing Tokyo Tower!)
  const parkTrees: Array<[number, number, 'keyaki' | 'sakura' | 'pine', number]> = [
    // West Shiba Park dense grove (framing Torii gate & Tokyo Tower cleanly)
    [-9.2, -23.8, 'sakura', 1.4],
    [-10.6, -26.4, 'keyaki', 1.55],
    [-9.5, -29.8, 'keyaki', 1.5],
    [-10.8, -33.8, 'pine', 1.7],
    [-9.4, -37.2, 'sakura', 1.55],
    [-16.8, -24.0, 'sakura', 1.45],
    [-18.8, -26.8, 'keyaki', 1.7],
    [-17.4, -30.4, 'pine', 1.75],
    [-15.8, -34.2, 'keyaki', 1.6],
    [-19.2, -36.8, 'sakura', 1.62],
    [-21.8, -24.6, 'keyaki', 1.62],
    [-23.4, -28.8, 'pine', 1.85],
    [-22.2, -33.2, 'keyaki', 1.75],
    [-24.8, -37.4, 'keyaki', 1.9],
    [-27.2, -24.4, 'sakura', 1.52],
    [-28.8, -28.4, 'keyaki', 1.9],
    [-27.5, -33.6, 'pine', 1.85],
    [-31.6, -25.8, 'pine', 1.75],
    [-33.8, -30.6, 'keyaki', 1.95],
    [-35.4, -35.8, 'sakura', 1.72],
    [-12.6, -38.8, 'keyaki', 1.65],
    [-16.4, -39.4, 'pine', 1.78],

    // East Minato Park dense grove (framing reflection pond & east boulevard)
    [9.2, -23.8, 'keyaki', 1.45],
    [10.8, -26.8, 'sakura', 1.48],
    [9.4, -30.6, 'keyaki', 1.58],
    [10.6, -34.8, 'pine', 1.68],
    [9.6, -38.0, 'keyaki', 1.62],
    [13.4, -24.2, 'keyaki', 1.38],
    [12.2, -36.2, 'pine', 1.75],
    [15.4, -37.6, 'sakura', 1.58],
    [18.8, -24.6, 'sakura', 1.52],
    [21.6, -26.2, 'keyaki', 1.65],
    [23.2, -30.0, 'keyaki', 1.72],
    [22.4, -34.6, 'pine', 1.82],
    [25.6, -24.8, 'pine', 1.7],
    [27.4, -28.8, 'sakura', 1.62],
    [26.8, -33.8, 'keyaki', 1.85],
    [30.8, -26.4, 'keyaki', 1.82],
    [33.4, -31.2, 'pine', 1.92],
    [35.2, -36.2, 'keyaki', 1.88],
    [19.2, -38.6, 'keyaki', 1.72],
    [24.4, -39.2, 'sakura', 1.62],
    [29.8, -38.8, 'pine', 1.85],

    // Lush greenbelt treeline right behind the viaduct (seamless forest buffer before the skyscrapers!)
    [-38.0, -47.5, 'pine', 2.3],
    [-31.0, -48.0, 'keyaki', 2.25],
    [-24.5, -47.2, 'sakura', 2.0],
    [-18.5, -48.2, 'keyaki', 2.2],
    [-12.0, -47.6, 'pine', 2.1],
    [-8.5, -48.4, 'sakura', 1.9],
    [8.8, -47.8, 'keyaki', 2.0],
    [14.2, -48.2, 'sakura', 1.95],
    [20.2, -47.4, 'pine', 2.25],
    [26.5, -48.0, 'keyaki', 2.2],
    [33.0, -47.2, 'pine', 2.3],
    [39.5, -48.0, 'keyaki', 2.15],
  ];
  for (const [tx, tz, kind, sc] of parkTrees) {
    addAnimeTree(scene, tx, tz, kind, sc, false, false);
  }

  // Lush rounded bush undergrowth clusters tucked around the Torii gate, pond, and park lawns
  const bushSpots: Array<[number, number, number, boolean]> = [
    [-11.4, -24.4, 1.35, false],
    [-15.8, -25.4, 1.25, true],
    [-19.8, -28.0, 1.5, false],
    [-25.2, -26.6, 1.45, false],
    [-14.2, -36.4, 1.55, false],
    [-22.6, -36.0, 1.6, true],
    [11.6, -25.0, 1.3, false],
    [13.4, -31.8, 1.2, true],
    [21.6, -32.2, 1.35, false],
    [24.4, -27.2, 1.5, false],
    [16.8, -36.2, 1.5, false],
    [29.2, -35.8, 1.6, true],
  ];
  for (const [bx, bz, sc, isSakura] of bushSpots) {
    addBushCluster(scene, bx, bz, sc, isSakura);
  }

  // === 4. ARENA COVER LANDMARKS = REAL BUILDING-SIZED TOKYO CITY BLOCKS ===
  const obstacleMeshes = new Map<string, THREE.Object3D>();
  const obstacleRubbleMeshes = new Map<string, THREE.Object3D>();
  const roofMat = new THREE.MeshStandardMaterial({ color: 0xb7bfcc, roughness: 0.9, flatShading: true });
  const parapetMat = new THREE.MeshStandardMaterial({ color: 0xd9dee8, roughness: 0.85, flatShading: true });
  const acUnitMat = new THREE.MeshStandardMaterial({ color: 0xdfe4ed, roughness: 0.72, flatShading: true });
  const darkMetalMat = new THREE.MeshStandardMaterial({ color: 0x455066, roughness: 0.65, flatShading: true });

  for (const obs of obstacles) {
    const grp = new THREE.Group();
    grp.position.set(obs.x, 0, obs.z);

    // Subtle sidewalk apron beneath every city-block obstacle
    const apron = new THREE.Mesh(
      new THREE.BoxGeometry(obs.width + 0.34, 0.08, obs.depth + 0.34),
      sidewalkMat
    );
    apron.position.y = 0.04;
    apron.receiveShadow = true;
    grp.add(apron);

    if (obs.kind === 'midrise') {
      // Landmark 1: 4-Story Shinjuku Commercial Row (2 adjoined buildings: south warm-shop block + north cool-office block!)
      const halfD = obs.depth * 0.5;
      const shopSideMat = makeFacadeMat(textures.tokyoShop, 1.0, 0.72, 0xfff8ec, 0.0);
      const shopEndMat = makeFacadeMat(textures.tokyoShop, 0.75, 0.72, 0xfff8ec, 0.0);
      const northOfficeMat = makeFacadeMat(textures.tokyoOffice, 1.0, 0.78, 0xf2f7ff, 0.0);

      const b1H = obs.height - 0.08;
      const b1 = new THREE.Mesh(new THREE.BoxGeometry(obs.width, b1H, halfD - 0.06), [
        shopSideMat,
        shopSideMat,
        roofMat,
        roofMat,
        shopEndMat,
        shopEndMat,
      ]);
      b1.position.set(0, b1H * 0.5 + 0.08, halfD * 0.5);
      b1.castShadow = true;
      b1.receiveShadow = true;
      grp.add(b1);

      const b2H = obs.height + 0.24;
      const b2 = new THREE.Mesh(new THREE.BoxGeometry(obs.width, b2H, halfD - 0.06), [
        northOfficeMat,
        northOfficeMat,
        roofMat,
        roofMat,
        northOfficeMat,
        northOfficeMat,
      ]);
      b2.position.set(0, b2H * 0.5 + 0.08, -halfD * 0.5);
      b2.castShadow = true;
      b2.receiveShadow = true;
      grp.add(b2);

      // Crisp rooftop parapet rims, AC chillers, rooftop garden planter & Japanese rooftop water tank
      const cap1 = new THREE.Mesh(new THREE.BoxGeometry(obs.width + 0.08, 0.14, halfD), parapetMat);
      cap1.position.set(0, b1H + 0.11, halfD * 0.5);
      grp.add(cap1);
      const cap2 = new THREE.Mesh(new THREE.BoxGeometry(obs.width + 0.08, 0.14, halfD), parapetMat);
      cap2.position.set(0, b2H + 0.11, -halfD * 0.5);
      grp.add(cap2);

      const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.44, 8), acUnitMat);
      tank.position.set(-0.55, b2H + 0.36, -halfD * 0.45);
      tank.castShadow = true;
      grp.add(tank);
      const ac1 = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.26, 0.58), acUnitMat);
      ac1.position.set(0.45, b1H + 0.26, halfD * 0.55);
      grp.add(ac1);

      // Modern Tokyo rooftop garden terrace on the south roof!
      addRooftopGarden(grp, -0.52, halfD * 0.44, b1H + 0.14);

      // Iconic vertical Japanese anime storefront signboards jutting off sides!
      const signColors = [0xe83b4c, 0x1b96e0, 0xf2a922];
      const signZ = [-2.2, 0.8, 2.3];
      for (let i = 0; i < 3; i++) {
        const sMesh = new THREE.Mesh(
          new THREE.BoxGeometry(0.1, 0.86, 0.24),
          new THREE.MeshStandardMaterial({ color: signColors[i], roughness: 0.45, flatShading: true })
        );
        sMesh.position.set(obs.width * 0.5 + 0.09, 1.65 + (i % 2) * 0.25, signZ[i]);
        grp.add(sMesh);
      }
      // Ankle-high red vending machine & potted storefront shrub right outside the shopfront!
      addVendingMachine(grp, obs.width * 0.5 + 0.12, 1.55, 0xd93030);
      addHedgePlanter(grp, obs.width * 0.5 + 0.06, -1.65, 0.2, 1.1, 0.06, 0.18);
    } else if (obs.kind === 'tower') {
      // Landmark 2: 6-Story Minato Corner Office Tower
      const towerMat = makeFacadeMat(textures.tokyoOffice, 0.85, 1.0, 0xf6fbff, 0.0);
      const bH = obs.height;
      const body = new THREE.Mesh(new THREE.BoxGeometry(obs.width, bH, obs.depth), [
        towerMat,
        towerMat,
        roofMat,
        roofMat,
        towerMat,
        towerMat,
      ]);
      body.position.y = bH * 0.5 + 0.08;
      body.castShadow = true;
      body.receiveShadow = true;
      grp.add(body);

      const cornice = new THREE.Mesh(new THREE.BoxGeometry(obs.width + 0.14, 0.18, obs.depth + 0.14), parapetMat);
      cornice.position.y = bH + 0.14;
      grp.add(cornice);

      const penthouse = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.55, 1.2), parapetMat);
      penthouse.position.set(0.3, bH + 0.44, -0.25);
      penthouse.castShadow = true;
      grp.add(penthouse);

      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.05, 1.35, 5), darkMetalMat);
      mast.position.set(-0.6, bH + 0.82, 0.45);
      grp.add(mast);

      // Subtle daytime blue/white bank entrance canopy + neat green planter boxes on sidewalk apron
      const canopy = new THREE.Mesh(
        new THREE.BoxGeometry(obs.width + 0.18, 0.14, obs.depth + 0.18),
        new THREE.MeshStandardMaterial({ color: 0x1d68b8, roughness: 0.5, flatShading: true })
      );
      canopy.position.y = 0.62;
      grp.add(canopy);
      addHedgePlanter(grp, -obs.width * 0.5 - 0.04, 0.65, 0.22, 1.15, 0.06, 0.2);
      addHedgePlanter(grp, 0.55, obs.depth * 0.5 + 0.04, 1.15, 0.22, 0.06, 0.2);
    } else if (obs.kind === 'konbini') {
      // Destructible 2-Story Japanese Corner Konbini!
      const bH = obs.height;
      const konbiniWall = makeFacadeMat(textures.tokyoShop, 0.9, 0.34, 0xfefcf6, 0.0);
      const body = new THREE.Mesh(new THREE.BoxGeometry(obs.width, bH, obs.depth), [
        konbiniWall,
        konbiniWall,
        roofMat,
        roofMat,
        konbiniWall,
        konbiniWall,
      ]);
      body.position.y = bH * 0.5 + 0.08;
      body.castShadow = true;
      body.receiveShadow = true;
      grp.add(body);

      const fasciaW = obs.width + 0.06;
      const fasciaD = obs.depth + 0.06;
      const bandGreen = new THREE.Mesh(
        new THREE.BoxGeometry(fasciaW, 0.1, fasciaD),
        new THREE.MeshBasicMaterial({ color: 0x1ea85a })
      );
      bandGreen.position.y = 0.68;
      grp.add(bandGreen);
      const bandOrange = new THREE.Mesh(
        new THREE.BoxGeometry(fasciaW + 0.01, 0.07, fasciaD + 0.01),
        new THREE.MeshBasicMaterial({ color: 0xff8c2a })
      );
      bandOrange.position.y = 0.77;
      grp.add(bandOrange);
      const bandRed = new THREE.Mesh(
        new THREE.BoxGeometry(fasciaW + 0.02, 0.05, fasciaD + 0.02),
        new THREE.MeshBasicMaterial({ color: 0xe63946 })
      );
      bandRed.position.y = 0.83;
      grp.add(bandRed);

      const roofRim = new THREE.Mesh(new THREE.BoxGeometry(obs.width + 0.08, 0.1, obs.depth + 0.08), parapetMat);
      roofRim.position.y = bH + 0.1;
      grp.add(roofRim);

      const ac = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.2, 0.45), acUnitMat);
      ac.position.set(0.9, bH + 0.22, 0);
      grp.add(ac);
    } else {
      // Destructible 2-Story Tokyo Shopping Arcade / Side-Street Shop Block
      const bH = obs.height;
      const shopMat = makeFacadeMat(
        textures.tokyoShop,
        obs.width / 3.4,
        0.36,
        obs.kind === 'arcade' ? 0xfff7e6 : 0xf4ece4,
        0.0
      );
      const body = new THREE.Mesh(new THREE.BoxGeometry(obs.width, bH, obs.depth), [
        shopMat,
        shopMat,
        roofMat,
        roofMat,
        shopMat,
        shopMat,
      ]);
      body.position.y = bH * 0.5 + 0.08;
      body.castShadow = true;
      body.receiveShadow = true;
      grp.add(body);

      const roofRim = new THREE.Mesh(new THREE.BoxGeometry(obs.width + 0.08, 0.1, obs.depth + 0.08), parapetMat);
      roofRim.position.y = bH + 0.1;
      grp.add(roofRim);

      const awning = new THREE.Mesh(
        new THREE.BoxGeometry(obs.width + 0.08, 0.1, obs.depth + 0.16),
        new THREE.MeshStandardMaterial({
          color: obs.kind === 'arcade' ? 0xd94545 : 0x2a9488,
          roughness: 0.6,
          flatShading: true,
        })
      );
      awning.position.y = 0.62;
      grp.add(awning);

      for (const ox of [-obs.width * 0.28, obs.width * 0.24]) {
        const vent = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.18, 0.36), acUnitMat);
        vent.position.set(ox, bH + 0.2, 0);
        grp.add(vent);
      }
    }

    scene.add(grp);
    obstacleMeshes.set(obs.id, grp);

    if (obs.destructible) {
      const rubble = buildRubbleFootprint(obs);
      scene.add(rubble);
      obstacleRubbleMeshes.set(obs.id, rubble);
    }
  }

  // === 5. TIERED DAYTIME TOKYO METROPOLIS: FLANKING BLOCKS, VIADUCT, SKYLINE & MT. FUJI ===
  const glassTex = makeSkylineFacadeTexture('glass');
  const ivoryTex = makeSkylineFacadeTexture('ivory');
  const steelTex = makeSkylineFacadeTexture('steel');
  const skylineRoofMat = new THREE.MeshStandardMaterial({ color: 0xc8d6e6, roughness: 0.85, flatShading: true });

  // Tier 1: Immediate East & West Boulevard Flanking Blocks (textured close-up detail, rooftop greenery!)
  const flankingBlocks: Array<[number, number, number, number, number, 'office' | 'shop', number, boolean]> = [
    // West Boulevard Flanking Blocks
    [-25.0, 8.2, 6.2, 4.4, 7.2, 'shop', 0xfff5e4, true],
    [-25.5, -0.8, 6.5, 5.8, 6.6, 'office', 0xeef6ff, false],
    [-24.8, -10.4, 6.2, 4.8, 6.8, 'shop', 0xf6ebe0, true],
    [-33.8, -5.8, 8.2, 8.4, 8.6, 'office', 0xe4f1ff, false],
    [-33.4, 6.4, 7.6, 6.8, 8.2, 'shop', 0xf8efe2, false],
    [-35.0, -16.0, 7.6, 7.4, 7.4, 'office', 0xe9f3ff, false],

    // East Boulevard Flanking Blocks
    [25.0, 8.0, 6.4, 4.8, 7.0, 'shop', 0xf9f0e3, true],
    [25.6, -1.0, 6.6, 6.2, 6.5, 'office', 0xebf4ff, false],
    [24.8, -10.6, 6.2, 4.2, 6.8, 'shop', 0xf5ece4, true],
    [33.8, -5.2, 8.2, 8.8, 8.8, 'office', 0xe4effc, false],
    [33.2, 7.0, 7.8, 7.2, 8.2, 'shop', 0xf4ebdf, false],
    [35.2, -16.2, 7.8, 7.6, 7.4, 'office', 0xe8f2ff, false],
  ];

  for (const [bx, bz, bw, bh, bd, style, tint, hasRoofGarden] of flankingBlocks) {
    const tex = style === 'office' ? textures.tokyoOffice : textures.tokyoShop;
    const rx = Math.max(1, Math.round(bw / 4.2));
    // Clamp shop vertical repeat to 1.0 so ground-floor awnings never repeat mid-air!
    const ry = style === 'shop' ? 1.0 : Math.max(1, Math.round(bh / 3.8));
    const sideMat = makeFacadeMat(tex, rx, ry, tint, 0);
    const b = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bd), [
      sideMat,
      sideMat,
      roofMat,
      roofMat,
      sideMat,
      sideMat,
    ]);
    b.position.set(bx, bh * 0.5, bz);
    b.receiveShadow = true;
    scene.add(b);

    const cap = new THREE.Mesh(new THREE.BoxGeometry(bw + 0.16, 0.22, bd + 0.16), parapetMat);
    cap.position.set(bx, bh + 0.08, bz);
    scene.add(cap);

    if (hasRoofGarden) {
      addHedgePlanter(scene, bx, bz, bw * 0.55, bd * 0.52, bh + 0.12, 0.28);
    } else if (bh >= 6.0) {
      const ph = new THREE.Mesh(new THREE.BoxGeometry(bw * 0.34, 0.68, bd * 0.34), parapetMat);
      ph.position.set(bx + bw * 0.12, bh + 0.42, bz - bd * 0.1);
      scene.add(ph);
    }
  }

  // Tier 2: Iconic Elevated Tokyo Shuto Viaduct & Gliding Commuter Train right behind Shiba Park!
  const elevatedTrain = buildElevatedViaductAndTrain(scene, -43.0);

  // Tier 3: Mid-Distance Minato / Toranomon / Roppongi Skyscraper District (z = -56 to -84)
  // Sculpted valley silhouette: tall Shinjuku-west & Shiodome-east clusters framing Tokyo Tower (left-center)
  // AND an open sunlit sky vista revealing snow-capped Mt. Fuji on the right-center horizon!
  const midSkyline: Array<
    [number, number, number, number, number, 'glass' | 'ivory' | 'steel', number, 'stepped' | 'slant' | 'spire' | 'block' | 'twin', number?]
  > = [
    // West Shinjuku/Minato High-Rise Cluster
    [-58, -56, 9.6, 12.2, 8.6, 'ivory', 0xf7f2ea, 'block'],
    [-45, -58, 9.2, 13.8, 8.2, 'glass', 0xdff2ff, 'stepped', 0x3898f0],
    [-34, -57, 7.8, 10.6, 7.4, 'steel', 0xe6effa, 'slant'],
    [-25, -60, 7.2, 7.4, 7.2, 'ivory', 0xf6eee4, 'block'],
    // Open framing pocket around Tokyo Tower (x=-13.2) & central boulevard corridor
    [-3.5, -60, 7.0, 6.8, 6.8, 'ivory', 0xf5efe6, 'block'],
    // Gentle low-mid terraced buildings across x=+5..+22 so snow-capped Mt. Fuji rises cleanly above!
    [7.2, -62, 7.2, 6.2, 7.0, 'glass', 0xe2f3ff, 'block'],
    [18.2, -60, 7.6, 7.4, 7.2, 'ivory', 0xf6f0e6, 'block'],
    // East Shiodome / Roppongi High-Rise Cluster (dramatic asymmetrical anime skyline!)
    [28.5, -58, 8.8, 12.6, 8.0, 'glass', 0xddf0ff, 'stepped', 0x2ba4f0],
    [39.5, -56, 9.6, 14.0, 8.4, 'steel', 0xe6f0fb, 'twin'],
    [52.5, -58, 9.4, 11.4, 8.4, 'ivory', 0xf4eee6, 'spire'],

    // Second Mid-Skyline Row (z = -72..-86) adding deep atmospheric parallax
    [-51, -74, 10.4, 15.0, 8.8, 'glass', 0xd6ecff, 'spire'],
    [-34, -76, 9.8, 13.6, 8.4, 'steel', 0xddebfa, 'twin'],
    [-21, -78, 8.2, 9.6, 7.8, 'glass', 0xdbf0ff, 'block'],
    [-2.0, -78, 8.4, 9.2, 7.8, 'glass', 0xdaf0ff, 'slant'],
    [27.5, -76, 9.6, 13.4, 8.4, 'glass', 0xd6ecff, 'spire'],
    [45.5, -75, 10.2, 14.4, 8.6, 'steel', 0xdcebf8, 'slant'],
  ];

  for (const [bx, bz, bw, bh, bd, kind, tint, style, accent] of midSkyline) {
    const tex = kind === 'glass' ? glassTex : kind === 'ivory' ? ivoryTex : steelTex;
    const mat = makeSkylineMat(tex, Math.max(1, bw / 5.5), Math.max(1, bh / 7.5), tint);
    addSkylineTower(scene, bx, bz, bw, bh, bd, mat, skylineRoofMat, style, accent);
  }

  // Iconic Red-and-White Tokyo Tower framed heroically above Shiba Park's Torii gate & sakura grove!
  buildTokyoTower(scene, -13.2, -64.0);

  // Tier 4: Continuous Far Atmospheric Tokyo Skyline Wall (z = -96..-126, stretching full horizon width!)
  // Sculpted low across x=+4..+24 so snow-capped Mt. Fuji glows unmistakably over the distant city!
  const farMatA = new THREE.MeshStandardMaterial({ color: 0xb6d7f2, roughness: 0.85, flatShading: true });
  const farMatB = new THREE.MeshStandardMaterial({ color: 0xc5e1f7, roughness: 0.85, flatShading: true });
  const farMatC = new THREE.MeshStandardMaterial({ color: 0xa6cae6, roughness: 0.85, flatShading: true });
  const farRoofMat = new THREE.MeshStandardMaterial({ color: 0xd8ecfc, roughness: 0.9, flatShading: true });

  const farSkyline: Array<[number, number, number, number, number, 'stepped' | 'slant' | 'spire' | 'block']> = [
    [-92, -104, 12, 12.0, 9, 'block'],
    [-78, -102, 11, 14.4, 9, 'stepped'],
    [-64, -106, 12, 11.0, 9, 'block'],
    [-52, -100, 10, 15.2, 9, 'spire'],
    [-39, -108, 12, 12.4, 9, 'slant'],
    [-27, -102, 11, 11.2, 9, 'block'],
    [-16, -112, 10, 8.6, 9, 'block'],
    [-4, -106, 11, 10.6, 9, 'stepped'],
    [7, -108, 10, 7.2, 9, 'block'], // Low valley window for Mt. Fuji!
    [18, -110, 11, 7.6, 9, 'block'], // Low valley window for Mt. Fuji!
    [31, -104, 11, 13.8, 9, 'spire'],
    [44, -106, 11, 14.6, 9, 'stepped'],
    [56, -104, 12, 13.4, 9, 'slant'],
    [70, -100, 11, 14.2, 9, 'stepped'],
    [84, -106, 12, 11.8, 9, 'block'],
    [98, -104, 12, 10.5, 9, 'block'],
    // Ultra-far misty urban infill silhouettes
    [-70, -124, 16, 9.0, 10, 'block'],
    [-42, -126, 18, 9.8, 10, 'block'],
    [-12, -126, 16, 8.4, 10, 'block'],
    [14, -126, 16, 6.2, 10, 'block'],
    [62, -124, 18, 10.2, 10, 'block'],
    [88, -124, 16, 8.8, 10, 'block'],
  ];

  for (let i = 0; i < farSkyline.length; i++) {
    const [bx, bz, bw, bh, bd, style] = farSkyline[i];
    const mat = i % 3 === 0 ? farMatA : i % 3 === 1 ? farMatB : farMatC;
    addSkylineTower(scene, bx, bz, bw, bh, bd, mat, farRoofMat, style);
  }

  // Tier 5: Distant Kanto Foothills, Iconic Snow-Capped Mt. Fuji & 3D Sunlit Anime Clouds!
  buildDistantHorizonMountainsAndFuji(scene);

  // === 6. HIGH-CONTRAST DAYTIME TACTICAL PAUSE GRID & COVER DIAMONDS ===
  const pauseGrid = new THREE.Group();
  const gridHelper = new THREE.GridHelper(36, 18, 0x00a8e8, 0x2675a8);
  gridHelper.position.y = 0.045;
  (gridHelper.material as THREE.Material).transparent = true;
  (gridHelper.material as THREE.Material).opacity = 0.38;
  pauseGrid.add(gridHelper);
  pauseGrid.visible = false;
  scene.add(pauseGrid);

  const coverSpotMarkers = new Map<string, THREE.Mesh>();
  const spotGeo = new THREE.RingGeometry(0.42, 0.68, 4);
  spotGeo.rotateX(-Math.PI / 2);
  spotGeo.rotateY(Math.PI / 4);
  for (const spot of coverSpots) {
    const mat = new THREE.MeshBasicMaterial({
      color: spot.coverType === 'high' ? 0x10d884 : 0x00b8f0,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0,
    });
    const m = new THREE.Mesh(spotGeo, mat);
    m.position.set(spot.x, 0.055, spot.z);
    scene.add(m);
    coverSpotMarkers.set(spot.id, m);
  }

  // Sunlit daytime anime sakura petals & wind-blown pollen motes drifting across the avenue!
  const dustCount = 96;
  const dustPos = new Float32Array(dustCount * 3);
  const dustColors = new Float32Array(dustCount * 3);
  const cPink = new THREE.Color(0xffc7de);
  const cWhite = new THREE.Color(0xffffff);
  for (let i = 0; i < dustCount; i++) {
    dustPos[i * 3] = (Math.random() - 0.5) * 46;
    dustPos[i * 3 + 1] = 0.6 + Math.random() * 9.5;
    dustPos[i * 3 + 2] = (Math.random() - 0.5) * 38 - 4;
    const col = i % 2 === 0 ? cPink : cWhite;
    dustColors[i * 3] = col.r;
    dustColors[i * 3 + 1] = col.g;
    dustColors[i * 3 + 2] = col.b;
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
  dustGeo.setAttribute('color', new THREE.BufferAttribute(dustColors, 3));
  const dustParticles = new THREE.Points(
    dustGeo,
    new THREE.PointsMaterial({ vertexColors: true, size: 0.17, transparent: true, opacity: 0.72 })
  );
  scene.add(dustParticles);

  return {
    groundPlane,
    pauseGrid,
    obstacleMeshes,
    obstacleRubbleMeshes,
    coverSpotMarkers,
    dustParticles,
    elevatedTrain,
  };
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
          opacity: 0.96,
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
    new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.98 })
  );
  arrowHead.position.set(end.x, 0.16, end.z);
  arrowHead.rotation.y = Math.atan2(end.x - prev.x, end.z - prev.z);
  group.add(arrowHead);

  const destRing = new THREE.Mesh(
    new THREE.RingGeometry(0.52, 0.78, 12),
    new THREE.MeshBasicMaterial({ color: colorHex, side: THREE.DoubleSide, transparent: true, opacity: 0.94 })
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
  const baseOpacity = paused ? 1.0 : 0.58;
  for (let i = 0; i < count; i++) {
    const dist = Math.abs(i - path.phase) / Math.max(1, count);
    const aval = Math.pow(Math.max(0, 1 - dist), 4.0);
    const dot = path.dots[i];
    (dot.material as THREE.MeshBasicMaterial).opacity = Math.max(aval, 0.35) * baseOpacity;
    const sc = 0.78 + aval * 0.55;
    dot.scale.set(sc, sc, 1);
  }
  (path.arrowHead.material as THREE.MeshBasicMaterial).opacity = paused ? 1.0 : 0.65;
}

/**
 * Renders high-contrast 3D battlefield threat telegraphs tuned to pop cleanly on sunlit daytime asphalt!
 */
export function buildTelegraphGroup(tg: TelegraphState): THREE.Group {
  const grp = new THREE.Group();
  const progress = Math.min(1, tg.elapsed / Math.max(0.01, tg.duration));

  if (tg.kind === 'siege_beam') {
    grp.position.set(tg.originX, 0.09, tg.originZ);
    grp.rotation.y = tg.angle;
    const outer = new THREE.Mesh(
      new THREE.PlaneGeometry(tg.width, tg.length),
      new THREE.MeshBasicMaterial({
        color: 0xe6195c,
        transparent: true,
        opacity: 0.34 + progress * 0.22,
        side: THREE.DoubleSide,
      })
    );
    outer.rotation.x = -Math.PI / 2;
    outer.position.z = tg.length * 0.5;
    grp.add(outer);

    const fillLen = Math.max(0.4, tg.length * progress);
    const inner = new THREE.Mesh(
      new THREE.PlaneGeometry(tg.width * 0.78, fillLen),
      new THREE.MeshBasicMaterial({
        color: 0xff2b7a,
        transparent: true,
        opacity: 0.6,
        side: THREE.DoubleSide,
      })
    );
    inner.rotation.x = -Math.PI / 2;
    inner.position.set(0, 0.02, fillLen * 0.5);
    grp.add(inner);

    const railMat = new THREE.MeshBasicMaterial({ color: 0xffe4ef, side: THREE.DoubleSide });
    for (const sx of [-tg.width * 0.5, tg.width * 0.5]) {
      const rail = new THREE.Mesh(new THREE.PlaneGeometry(0.18, tg.length), railMat);
      rail.rotation.x = -Math.PI / 2;
      rail.position.set(sx, 0.03, tg.length * 0.5);
      grp.add(rail);
    }
  } else if (tg.kind === 'pounce' || tg.kind === 'mortar_ring') {
    const col = tg.kind === 'pounce' ? 0xe81c5a : 0xf25c19;
    grp.position.set(tg.targetX, 0.1, tg.targetZ);

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(tg.radius - 0.22, tg.radius, 28),
      new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.96, side: THREE.DoubleSide })
    );
    ring.rotation.x = -Math.PI / 2;
    grp.add(ring);

    const fill = new THREE.Mesh(
      new THREE.CircleGeometry(Math.max(0.15, tg.radius * progress), 24),
      new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.42, side: THREE.DoubleSide })
    );
    fill.rotation.x = -Math.PI / 2;
    fill.position.y = -0.01;
    grp.add(fill);
  } else if (tg.kind === 'sniper_lock') {
    const dx = tg.targetX - tg.originX;
    const dz = tg.targetZ - tg.originZ;
    const len = Math.hypot(dx, dz);
    const beam = new THREE.Mesh(
      new THREE.BoxGeometry(0.1 + progress * 0.12, 0.1 + progress * 0.12, len),
      new THREE.MeshBasicMaterial({
        color: progress > 0.75 ? 0xffffff : 0xff1e62,
        transparent: true,
        opacity: 0.78 + progress * 0.22,
      })
    );
    beam.position.set((tg.originX + tg.targetX) * 0.5, 1.7, (tg.originZ + tg.targetZ) * 0.5);
    beam.lookAt(tg.targetX, 1.35, tg.targetZ);
    grp.add(beam);
  }
  return grp;
}
