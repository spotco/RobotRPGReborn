import * as THREE from 'three';

export interface GameTextures {
  asphalt: THREE.Texture;
  concreteCover: THREE.Texture;
  tokyoOffice: THREE.Texture;
  tokyoShop: THREE.Texture;
  mechArmor: THREE.Texture;
  alienChitin: THREE.Texture;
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
  tex.needsUpdate = true;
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
): THREE.Texture {
  const fallback = makePixelFallback(fallbackBg, fallbackAccent, grid);
  configureRetroPixelTexture(fallback, repeatX, repeatY);
  const loaded = loader.load(
    url,
    (t) => {
      configureRetroPixelTexture(t, repeatX, repeatY);
    },
    undefined,
    () => {
      // Keep fallback on load error
    }
  );
  configureRetroPixelTexture(loaded, repeatX, repeatY);
  return loaded;
}

export function loadGameTextures(): GameTextures {
  const loader = new THREE.TextureLoader();
  return {
    asphalt: loadRetroTexture(loader, './assets/tex_tokyo_asphalt.png', 4, 4, '#6d7888', '#838e9e'),
    concreteCover: loadRetroTexture(loader, './assets/tex_concrete_cover.png', 1, 1, '#c8cfd8', '#98a2b2'),
    tokyoOffice: loadRetroTexture(loader, './assets/tex_tokyo_office.png', 1, 1, '#e6e8ec', '#7cb9e8', true),
    tokyoShop: loadRetroTexture(loader, './assets/tex_tokyo_shop.png', 1, 1, '#efe4cc', '#8ab4cc', true),
    mechArmor: loadRetroTexture(loader, './assets/tex_mech_armor.png', 1, 1, '#d8e0eb', '#6e7c91'),
    alienChitin: loadRetroTexture(loader, './assets/tex_alien_chitin.png', 1, 1, '#261838', '#ff3ea5'),
  };
}
