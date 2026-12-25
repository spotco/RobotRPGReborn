import * as THREE from 'three';
import { DeliveryForecast, Observation } from '../../core';
import { RenderProjectileFrame } from '../combat-frame';
import { ArenaDimensionsMm, toThree } from '../combat-projection';

interface PooledProjectileMesh {
  group: THREE.Group;
  core: THREE.Mesh;
  tail: THREE.Mesh;
  shadow: THREE.Mesh;
  shadowRing: THREE.Mesh;
}

function disposeGroup(group: THREE.Group): void {
  while (group.children.length > 0) {
    const child = group.children[0];
    group.remove(child);
    child.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.Line) {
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
}

export class ProjectileRenderer {
  private readonly projRoot = new THREE.Group();
  private readonly forecastRoot = new THREE.Group();
  private readonly pool = new Map<number, PooledProjectileMesh>();
  private lastForecastKey = '';

  private readonly sphereGeo = new THREE.SphereGeometry(0.16, 10, 8);
  private readonly arcSphereGeo = new THREE.SphereGeometry(0.22, 10, 8);
  private readonly tailGeo = new THREE.ConeGeometry(0.11, 0.72, 6);
  private readonly shadowGeo = new THREE.CircleGeometry(0.24, 14);
  private readonly shadowRingGeo = new THREE.RingGeometry(0.22, 0.30, 16);

  constructor(scene: THREE.Scene) {
    this.projRoot.name = 'v5-projectiles';
    this.forecastRoot.name = 'v5-projectile-forecasts';
    this.tailGeo.rotateX(Math.PI / 2);
    this.shadowGeo.rotateX(-Math.PI / 2);
    this.shadowRingGeo.rotateX(-Math.PI / 2);
    scene.add(this.projRoot);
    scene.add(this.forecastRoot);
  }

  private colorFor(p: RenderProjectileFrame): number {
    if (p.filter === 'ally_only') return 0x68efad;
    if (p.team === 'enemy') return p.type === 'arc' ? 0xff9340 : 0xff4b55;
    if (p.skillId === 'simone_vulnerability') return 0xd886ff;
    return p.type === 'arc' ? 0xffd066 : 0x55dfff;
  }

  private getOrCreate(p: RenderProjectileFrame): PooledProjectileMesh {
    let entry = this.pool.get(p.id);
    if (entry) return entry;

    const col = this.colorFor(p);
    const group = new THREE.Group();
    const core = new THREE.Mesh(
      p.type === 'arc' ? this.arcSphereGeo : this.sphereGeo,
      new THREE.MeshBasicMaterial({ color: col })
    );
    const tail = new THREE.Mesh(
      this.tailGeo,
      new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.65 })
    );
    const shadow = new THREE.Mesh(
      this.shadowGeo,
      new THREE.MeshBasicMaterial({ color: 0x09111b, transparent: true, opacity: 0.48, depthWrite: false })
    );
    const shadowRing = new THREE.Mesh(
      this.shadowRingGeo,
      new THREE.MeshBasicMaterial({
        color: col,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );

    group.add(core);
    group.add(tail);
    group.add(shadow);
    group.add(shadowRing);
    this.projRoot.add(group);
    entry = { group, core, tail, shadow, shadowRing };
    this.pool.set(p.id, entry);
    return entry;
  }

  sync(
    projectiles: ReadonlyArray<RenderProjectileFrame>,
    obs: Observation,
    showForecasts: boolean,
    isOrthographic: boolean
  ): void {
    const arena: ArenaDimensionsMm = { width: obs.arena.width, depth: obs.arena.depth };
    const seen = new Set<number>();

    for (const p of projectiles) {
      seen.add(p.id);
      const entry = this.getOrCreate(p);
      const pos3 = toThree(p.pos.x, p.pos.z, p.pos.y, arena);
      const prev3 = toThree(p.prevPos.x, p.prevPos.z, p.prevPos.y, arena);
      const col = this.colorFor(p);
      (entry.core.material as THREE.MeshBasicMaterial).color.setHex(col);
      (entry.tail.material as THREE.MeshBasicMaterial).color.setHex(col);
      (entry.shadowRing.material as THREE.MeshBasicMaterial).color.setHex(col);

      entry.core.position.copy(pos3);

      // Orient tail along travel direction
      const dir = pos3.clone().sub(prev3);
      if (dir.lengthSq() > 1e-6) {
        dir.normalize();
        entry.tail.visible = true;
        entry.tail.position.copy(pos3).addScaledVector(dir, -0.34);
        entry.tail.lookAt(pos3);
      } else {
        entry.tail.visible = false;
      }

      // Ground shadow under actual projectile XZ; hollow ring highlights elevated shells in top-down ortho!
      entry.shadow.position.set(pos3.x, 0.035, pos3.z);
      const heightRatio = Math.max(0.45, 1 - pos3.y / 8);
      entry.shadow.scale.setScalar(heightRatio);
      entry.shadow.visible = p.pos.y > 100;

      entry.shadowRing.position.set(pos3.x, 0.04, pos3.z);
      entry.shadowRing.visible = p.type === 'arc' && (isOrthographic || p.pos.y > 400);
    }

    for (const [id, entry] of this.pool.entries()) {
      if (!seen.has(id)) {
        this.projRoot.remove(entry.group);
        (entry.core.material as THREE.Material).dispose();
        (entry.tail.material as THREE.Material).dispose();
        (entry.shadow.material as THREE.Material).dispose();
        (entry.shadowRing.material as THREE.Material).dispose();
        this.pool.delete(id);
      }
    }

    // Rebuild dashed 3D trajectory curves only when forecast state actually changes
    const forecastKey = showForecasts
      ? `1|${obs.tick}|${obs.deliveries.map((d) => `${d.projectileId ?? 'n'}:${d.impactTick}`).join(',')}`
      : '0';
    if (forecastKey === this.lastForecastKey) return;
    this.lastForecastKey = forecastKey;

    disposeGroup(this.forecastRoot);
    if (!showForecasts) return;

    const forecasts: DeliveryForecast[] = obs.deliveries.filter(
      (d) => d.path3 && d.path3.length >= 2 && (d.projectileId !== null || d.type === 'arc')
    );
    for (const d of forecasts) {
      if (!d.path3 || d.path3.length < 2) continue;
      const pts = d.path3.map((pt) => toThree(pt.x, pt.z, pt.y, arena));
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const isEnemy = d.actorId.startsWith('enemy_');
      const col =
        d.source === 'autoHeal' || d.skillId === 'simone_heal'
          ? 0x68efad
          : isEnemy
            ? d.type === 'arc'
              ? 0xff9340
              : 0xff4b55
            : d.skillId === 'simone_vulnerability'
              ? 0xd886ff
              : d.type === 'arc'
                ? 0xffd066
                : 0x55dfff;
      const line = new THREE.Line(
        geo,
        new THREE.LineDashedMaterial({
          color: col,
          dashSize: 0.45,
          gapSize: 0.25,
          transparent: true,
          opacity: 0.85,
        })
      );
      line.computeLineDistances();
      this.forecastRoot.add(line);
    }
  }

  dispose(): void {
    for (const entry of this.pool.values()) {
      this.projRoot.remove(entry.group);
      (entry.core.material as THREE.Material).dispose();
      (entry.tail.material as THREE.Material).dispose();
      (entry.shadow.material as THREE.Material).dispose();
      (entry.shadowRing.material as THREE.Material).dispose();
    }
    this.pool.clear();
    this.lastForecastKey = '';
    disposeGroup(this.forecastRoot);
    this.sphereGeo.dispose();
    this.arcSphereGeo.dispose();
    this.tailGeo.dispose();
    this.shadowGeo.dispose();
    this.shadowRingGeo.dispose();
  }
}
