import * as THREE from 'three';
import { CombatEvent, Observation, VisualEvent } from '../../core';
import { ArenaDimensionsMm, toThree, toThreeXZ } from '../combat-projection';
import { RenderedShockwaveSnapshot } from '../layout-solver';
import { TacticalCamera } from './tactical-camera';

function disposeGroup(group: THREE.Group): void {
  while (group.children.length > 0) {
    const child = group.children[0];
    group.remove(child);
    child.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.Line || o instanceof THREE.LineSegments) {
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

function seededUnit(seed: number, idx: number): number {
  const x = Math.sin(seed * 12.9898 + idx * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

export class CombatVfx {
  private readonly root = new THREE.Group();
  private lastShockwaves: RenderedShockwaveSnapshot[] = [];
  private lastVfxKey = '';

  constructor(scene: THREE.Scene) {
    this.root.name = 'v5-combat-vfx';
    scene.add(this.root);
  }

  private addShockwaveRing(
    cx: number,
    cz: number,
    y: number,
    radiusM: number,
    opacity: number,
    colorHex: number
  ): void {
    if (radiusM <= 0.04 || opacity <= 0.01) return;
    const inner = Math.max(0.02, radiusM - Math.max(0.08, radiusM * 0.14));
    const geo = new THREE.RingGeometry(inner, radiusM, 28);
    geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    mesh.position.set(cx, y, cz);
    this.root.add(mesh);
  }

  private addSparkBurst(
    cx: number,
    cy: number,
    cz: number,
    u: number,
    seed: number,
    colorHex: number,
    count = 6,
    spreadM = 0.85,
    upwardBias = 0.6
  ): void {
    const opacity = Math.pow(1 - u, 2);
    if (opacity <= 0.02) return;
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity,
    });
    const geo = new THREE.BoxGeometry(0.09, 0.09, 0.09);
    for (let i = 0; i < count; i++) {
      const ang = seededUnit(seed, i) * Math.PI * 2;
      const dist = (0.25 + seededUnit(seed, i + 17) * 0.75) * spreadM * u;
      const up = (upwardBias + seededUnit(seed, i + 31) * 0.8) * u - 0.45 * u * u;
      const m = new THREE.Mesh(geo, mat);
      m.position.set(cx + Math.cos(ang) * dist, Math.max(0.06, cy + up), cz + Math.sin(ang) * dist);
      this.root.add(m);
    }
  }

  sync(
    authoritativeObs: Observation,
    activeVisualEvents: ReadonlyArray<VisualEvent>,
    displayTick: number,
    camera: TacticalCamera
  ): void {
    const vfxKey = `${displayTick.toFixed(3)}|${authoritativeObs.tick}|${activeVisualEvents.length}|${authoritativeObs.events.length}`;
    if (vfxKey === this.lastVfxKey) return;
    this.lastVfxKey = vfxKey;

    disposeGroup(this.root);
    this.lastShockwaves = [];

    const arena: ArenaDimensionsMm = {
      width: authoritativeObs.arena.width,
      depth: authoritativeObs.arena.depth,
    };

    const eventsById = new Map<number, CombatEvent>();
    for (const ev of authoritativeObs.events as ReadonlyArray<CombatEvent>) {
      eventsById.set(ev.id, ev);
    }
    const obstaclesById = new Map(authoritativeObs.obstacles.map((o) => [o.id, o]));

    // 1. Shockwaves & impact effects from VisualEvents (deterministic displayTick lifetime -> freezes on pause!)
    for (const ve of activeVisualEvents) {
      const dur = Math.max(1, ve.durationTicks);
      const u = Math.max(0, Math.min(1, (displayTick - ve.tick) / dur));
      if (u >= 1) continue;

      const srcEv = eventsById.get(ve.eventId);

      if (ve.kind === 'taunt_ring') {
        const pt = ve.to ?? ve.from;
        if (!pt) continue;
        const c = toThreeXZ(pt.x, pt.z, arena);
        // Explicitly restrict 360° omnidirectional burst to initial kurumi_aegis activation (`skill_start`).
        // Reorientation updates the 120° directional shield immediately; pulses render 120° waves in TelegraphRenderer;
        // blocks get directional shield sparks only!
        if (srcEv?.type === 'aegis_block') {
          this.addSparkBurst(c.x, Math.max(0.55, pt.y / 1000), c.z, u, ve.eventId, 0xfff0a8, 8, 1.0, 0.7);
          continue;
        }
        if (srcEv?.type !== 'skill_start' || srcEv.skillId !== 'kurumi_aegis') {
          continue;
        }
        const maxRadiusM =
          ve.footprint?.kind === 'circle'
            ? (ve.footprint.radius + ve.footprint.originRadius) / 1000
            : ve.footprint?.kind === 'aura'
              ? (ve.footprint.radius + ve.footprint.originRadius) / 1000
              : 4.25;
        const radiusM = maxRadiusM * (0.2 + 0.8 * (1 - Math.pow(1 - u, 3)));
        const opacity = Math.pow(1 - u, 2);
        this.addShockwaveRing(c.x, c.z, 0.08, radiusM, opacity * 0.88, 0xffd56a);
        this.addSparkBurst(c.x, Math.max(0.35, pt.y / 1000), c.z, u, ve.eventId, 0xffd56a, 8, Math.min(1.4, maxRadiusM * 0.4));
        const sCenter = camera.worldToScreen(pt.x, pt.z, 0);
        const sEdge = camera.worldToScreen(pt.x + radiusM * 1000, pt.z, 0);
        this.lastShockwaves.push({
          eventId: ve.eventId,
          projectileId: ve.projectileId,
          radiusPx: Math.hypot(sEdge.x - sCenter.x, sEdge.y - sCenter.y),
          alpha: opacity,
        });
      } else if (ve.kind === 'area_impact' || ve.kind === 'death_burst') {
        // Wall slams use ONE single continuous 6-tick shockwave in pass 2 below (never restarted/duplicated!)
        if (srcEv?.type === 'wall_slam') continue;
        const pt = ve.to ?? ve.from;
        if (!pt) continue;
        const c = toThreeXZ(pt.x, pt.z, arena);
        const maxRadiusMm =
          ve.footprint?.kind === 'circle'
            ? ve.footprint.radius + ve.footprint.originRadius
            : ve.kind === 'death_burst'
              ? 1600
              : 1400;
        const maxRadiusM = maxRadiusMm / 1000;
        const radiusM = maxRadiusM * (1 - Math.pow(1 - u, 3));
        const opacity = Math.pow(1 - u, 2);
        const col =
          ve.kind === 'death_burst'
            ? 0xff665f
            : ve.skillId === 'simone_heal'
              ? 0x68efad
              : ve.actorId?.startsWith('enemy_')
                ? 0xff6b4a
                : 0x55dfff;
        this.addShockwaveRing(c.x, c.z, 0.08, radiusM, opacity * 0.9, col);
        this.addSparkBurst(
          c.x,
          Math.max(0.25, pt.y / 1000),
          c.z,
          u,
          ve.eventId,
          col,
          6,
          Math.min(1.4, maxRadiusM * 0.75)
        );

        const sCenter = camera.worldToScreen(pt.x, pt.z, 0);
        const sEdge = camera.worldToScreen(pt.x + radiusM * 1000, pt.z, 0);
        this.lastShockwaves.push({
          eventId: ve.eventId,
          projectileId: ve.projectileId,
          radiusPx: Math.hypot(sEdge.x - sCenter.x, sEdge.y - sCenter.y),
          alpha: opacity,
        });
      } else if (ve.kind === 'break_flash' || ve.kind === 'interrupt_flash') {
        const pt = ve.to ?? ve.from;
        if (!pt) continue;
        const c = toThreeXZ(pt.x, pt.z, arena);
        const col = ve.kind === 'break_flash' ? 0xffe16b : 0x55dfff;
        const radiusM = ve.kind === 'interrupt_flash' ? 1.4 * (1 - u) : 1.5 * (1 - Math.pow(1 - u, 3));
        this.addShockwaveRing(c.x, c.z, 0.85, radiusM, Math.pow(1 - u, 2), col);
        this.addSparkBurst(c.x, 0.85, c.z, u, ve.eventId, col, 8, 1.1, 0.9);
      } else if (ve.kind === 'heal_beam' || ve.kind === 'ranged_tracer' || ve.kind === 'dash_trail') {
        if (ve.from && ve.to) {
          const a = toThree(ve.from.x, ve.from.z, Math.max(250, ve.from.y), arena);
          const b = toThree(ve.to.x, ve.to.z, Math.max(250, ve.to.y), arena);
          const col =
            ve.kind === 'heal_beam'
              ? 0x68efad
              : ve.kind === 'dash_trail'
                ? 0x55dfff
                : ve.actorId?.startsWith('enemy_')
                  ? 0xff665f
                  : 0x70e5ff;
          this.root.add(
            new THREE.Line(
              new THREE.BufferGeometry().setFromPoints([a, b]),
              new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: (1 - u) * 0.85 })
            )
          );
        }
      } else if (ve.kind === 'heal_number' && ve.to) {
        const c = toThreeXZ(ve.to.x, ve.to.z, arena);
        this.addSparkBurst(c.x, 0.35, c.z, u, ve.eventId, 0x68efad, 5, 0.55, 1.4);
      } else if (ve.kind === 'shield_flash' || ve.kind === 'buff_pulse' || ve.kind === 'hazard_pulse' || ve.kind === 'wave_spawn') {
        const pt = ve.to ?? ve.from;
        if (!pt) continue;
        const c = toThreeXZ(pt.x, pt.z, arena);
        const col =
          ve.kind === 'shield_flash'
            ? 0x38e6d0
            : ve.kind === 'buff_pulse'
              ? 0x68efad
              : ve.kind === 'wave_spawn'
                ? 0xffb84d
                : 0xff5238;
        const maxRadiusM =
          ve.footprint?.kind === 'circle'
            ? (ve.footprint.radius + ve.footprint.originRadius) / 1000
            : ve.kind === 'wave_spawn'
              ? 1.8
              : 1.3;
        const radiusM = maxRadiusM * (0.25 + 0.75 * (1 - Math.pow(1 - u, 3)));
        const opacity = Math.pow(1 - u, 2);
        this.addShockwaveRing(c.x, c.z, Math.max(0.08, pt.y / 1000 + 0.08), radiusM, opacity * 0.85, col);
        this.addSparkBurst(c.x, Math.max(0.35, pt.y / 1000 + 0.35), c.z, u, ve.eventId, col, 6, 0.9, 1.1);
      }
    }

    // 2. Recent CombatEvents for single-lifetime wall_slam shockwaves, knockback skid trails & obstacle_destroyed bursts
    for (const ev of authoritativeObs.events as ReadonlyArray<CombatEvent>) {
      const age = displayTick - ev.tick;
      if (age < 0 || age >= 6) continue;
      const u = age / 6;
      if (ev.type === 'wall_slam' && ev.to) {
        const c = toThreeXZ(ev.to.x, ev.to.z, arena);
        const radiusM = 1.6 * (1 - Math.pow(1 - u, 3));
        const opacity = Math.pow(1 - u, 2);
        this.addShockwaveRing(c.x, c.z, 0.09, radiusM, opacity, 0xffb84d);
        this.addSparkBurst(c.x, 0.6, c.z, u, ev.id, 0xffd56a, 10, 1.35, 1.0);
        const sCenter = camera.worldToScreen(ev.to.x, ev.to.z, 0);
        const sEdge = camera.worldToScreen(ev.to.x + radiusM * 1000, ev.to.z, 0);
        this.lastShockwaves.push({
          eventId: ev.id,
          projectileId: ev.projectileId,
          radiusPx: Math.hypot(sEdge.x - sCenter.x, sEdge.y - sCenter.y),
          alpha: opacity,
        });
      } else if (ev.type === 'knockback' && ev.from && ev.to) {
        const a = toThree(ev.from.x, ev.from.z, 90, arena);
        const b = toThree(ev.to.x, ev.to.z, 90, arena);
        this.root.add(
          new THREE.Line(
            new THREE.BufferGeometry().setFromPoints([a, b]),
            new THREE.LineBasicMaterial({ color: 0xffd56a, transparent: true, opacity: (1 - u) * 0.75 })
          )
        );
      } else if (ev.type === 'obstacle_destroyed' && ev.obstacleId) {
        const obsRec = obstaclesById.get(ev.obstacleId);
        if (!obsRec) continue;
        const cxMm = (obsRec.minX + obsRec.maxX) / 2;
        const czMm = (obsRec.minZ + obsRec.maxZ) / 2;
        const c = toThreeXZ(cxMm, czMm, arena);
        const radiusM = 2.1 * (1 - Math.pow(1 - u, 3));
        const opacity = Math.pow(1 - u, 2);
        this.addShockwaveRing(c.x, c.z, 0.09, radiusM, opacity, 0xd8b48a);
        this.addSparkBurst(c.x, 0.5, c.z, u, ev.id, 0xcfd6e0, 12, 1.6, 1.3);
        const sCenter = camera.worldToScreen(cxMm, czMm, 0);
        const sEdge = camera.worldToScreen(cxMm + radiusM * 1000, czMm, 0);
        this.lastShockwaves.push({
          eventId: ev.id,
          projectileId: ev.projectileId,
          radiusPx: Math.hypot(sEdge.x - sCenter.x, sEdge.y - sCenter.y),
          alpha: opacity,
        });
      }
    }
  }

  getRenderedShockwaves(): RenderedShockwaveSnapshot[] {
    return this.lastShockwaves.map((s) => ({ ...s }));
  }

  dispose(): void {
    this.lastVfxKey = '';
    disposeGroup(this.root);
    this.lastShockwaves = [];
  }
}
