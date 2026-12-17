import * as THREE from 'three';

export interface GameTextures {
  asphalt: THREE.Texture;
  concreteCover: THREE.Texture;
  buildingFacade: THREE.Texture;
  mechArmor: THREE.Texture;
  alienChitin: THREE.Texture;
}

function configureRetroPixelTexture(
  tex: THREE.Texture,
  repeatX = 1,
  repeatY = 1
): THREE.Texture {
  // Deliberately crisp low-res nearest-neighbor sampling!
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

function makePixelFallback(bg: string, accent: string, stripe = false): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = accent;
  if (stripe) {
    for (let i = -64; i < 128; i += 16) {
      ctx.beginPath();
      ctx.moveTo(i, 48);
      ctx.lineTo(i + 8, 48);
      ctx.lineTo(i + 16, 64);
      ctx.lineTo(i + 8, 64);
      ctx.closePath();
      ctx.fill();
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
  stripe = false
): THREE.Texture {
  const fallback = makePixelFallback(fallbackBg, fallbackAccent, stripe);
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
    asphalt: loadRetroTexture(loader, './assets/tex_asphalt_road.png', 1, 3, '#24293d', '#e8c468'),
    concreteCover: loadRetroTexture(loader, './assets/tex_concrete_cover.png', 1, 1, '#5d6370', '#f5b82e', true),
    buildingFacade: loadRetroTexture(loader, './assets/tex_building_facade.png', 2, 3, '#1a2038', '#ffb357'),
    mechArmor: loadRetroTexture(loader, './assets/tex_mech_armor.png', 1, 1, '#9aa8bd', '#2d3748'),
    alienChitin: loadRetroTexture(loader, './assets/tex_alien_chitin.png', 1, 1, '#1d132b', '#ff3ea5'),
  };
}
