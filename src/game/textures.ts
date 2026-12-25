import * as THREE from 'three';

export interface GameTextures {
  asphalt: THREE.Texture;
  concreteCover: THREE.Texture;
  tokyoOffice: THREE.Texture;
  tokyoShop: THREE.Texture;
  mechArmor: THREE.Texture;
  alienChitin: THREE.Texture;
  ready: Promise<void>;
}

export function configureRetroPixelTexture(
  tex: THREE.Texture,
  repeatX = 1,
  repeatY = 1
): THREE.Texture {
  // Deliberately crisp low-res nearest-neighbor sampling (retro PS1 / low-poly anime look)
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.colorSpace = THREE.SRGBColorSpace;
  if (tex.image) {
    tex.needsUpdate = true;
  }
  return tex;
}

function makePixelFallback(bg: string, accent: string, grid = false): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = accent;
  if (grid) {
    for (let y = 6; y < 58; y += 14) {
      for (let x = 6; x < 58; x += 14) {
        ctx.fillRect(x, y, 8, 9);
      }
    }
  } else {
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.strokeRect(4, 4, 56, 56);
    ctx.fillRect(28, 28, 8, 8);
  }
  const tex = new THREE.CanvasTexture(c);
  return configureRetroPixelTexture(tex);
}

function loadRetroTexture(
  loader: THREE.TextureLoader,
  url: string,
  repeatX: number,
  repeatY: number,
  fallbackBg: string,
  fallbackAccent: string,
  grid = false
): { texture: THREE.Texture; ready: Promise<void> } {
  const fallback = makePixelFallback(fallbackBg, fallbackAccent, grid);
  configureRetroPixelTexture(fallback, repeatX, repeatY);
  let resolveReady!: () => void;
  let rejectReady!: (err: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const loaded = loader.load(
    url,
    (t) => {
      configureRetroPixelTexture(t, repeatX, repeatY);
      resolveReady();
    },
    undefined,
    (err) => {
      // Keep fallback image on load error, and surface failure to readiness awaiters
      rejectReady(new Error(`Failed to load texture ${url}: ${String(err)}`));
    }
  );
  loaded.image = fallback.image;
  configureRetroPixelTexture(loaded, repeatX, repeatY);
  return { texture: loaded, ready };
}

export function loadGameTextures(): GameTextures {
  const loader = new THREE.TextureLoader();
  const base = `${import.meta.env.BASE_URL}assets/`;
  const asphalt = loadRetroTexture(loader, `${base}tex_tokyo_asphalt.png`, 4, 4, '#6d7888', '#838e9e');
  const concreteCover = loadRetroTexture(loader, `${base}tex_concrete_cover.png`, 1, 1, '#c8cfd8', '#98a2b2');
  const tokyoOffice = loadRetroTexture(loader, `${base}tex_tokyo_office.png`, 1, 1, '#e6e8ec', '#7cb9e8', true);
  const tokyoShop = loadRetroTexture(loader, `${base}tex_tokyo_shop.png`, 1, 1, '#efe4cc', '#8ab4cc', true);
  const mechArmor = loadRetroTexture(loader, `${base}tex_mech_armor.png`, 1, 1, '#d8e0eb', '#6e7c91');
  const alienChitin = loadRetroTexture(loader, `${base}tex_alien_chitin.png`, 1, 1, '#261838', '#ff3ea5');
  const ready = Promise.all([
    asphalt.ready,
    concreteCover.ready,
    tokyoOffice.ready,
    tokyoShop.ready,
    mechArmor.ready,
    alienChitin.ready,
  ]).then(() => undefined);
  // Prevent unhandled rejection if caller doesn't await ready
  void ready.catch(() => undefined);
  return {
    asphalt: asphalt.texture,
    concreteCover: concreteCover.texture,
    tokyoOffice: tokyoOffice.texture,
    tokyoShop: tokyoShop.texture,
    mechArmor: mechArmor.texture,
    alienChitin: alienChitin.texture,
    ready,
  };
}
