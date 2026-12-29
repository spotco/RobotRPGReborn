import * as THREE from 'three';
import {
  ActiveZoneState,
  CombatEvent,
  Footprint,
  getGroundElevationAt,
  getObstacleBaseElevation,
  Heading,
  Observation,
  TuningConfig,
  UnitObservation,
  Vec2,
} from '../../core';
import { ArenaDimensionsMm, headingToThreeYaw, toThree, toThreeXZ } from '../combat-projection';
import { DisclosureMode, TargetingModeUI } from '../combat-view-interface';

function disposeGroup(group: THREE.Group): void {
  while (group.children.length > 0) {
    const child = group.children[0];
    group.remove(child);
    child.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.Line || o instanceof THREE.LineLoop || o instanceof THREE.LineSegments) {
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

export class TelegraphRenderer {
  private readonly root = new THREE.Group();
  private lastSyncKey = '';

  constructor(scene: THREE.Scene) {
    this.root.name = 'v5-telegraphs';
    scene.add(this.root);
  }

  private addOutlineCircle(
    cx: number,
    cz: number,
    radiusM: number,
    colorHex: number,
    y: number,
    fillOpacity: number,
    dashed = false
  ): void {
    if (radiusM <= 0.02) return;
    const segs = Math.max(24, Math.min(64, Math.round(radiusM * 14)));
    if (fillOpacity > 0) {
      const fillGeo = new THREE.CircleGeometry(radiusM, segs);
      fillGeo.rotateX(-Math.PI / 2);
      const fill = new THREE.Mesh(
        fillGeo,
        new THREE.MeshBasicMaterial({
          color: colorHex,
          transparent: true,
          opacity: fillOpacity,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      fill.position.set(cx, y, cz);
      this.root.add(fill);
    }

    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      pts.push(new THREE.Vector3(cx + Math.cos(a) * radiusM, y + 0.012, cz + Math.sin(a) * radiusM));
    }

    // Dark contrast halo underneath outline for daytime Tokyo readability
    const darkLine = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(pts),
      new THREE.LineBasicMaterial({ color: 0x07101b, transparent: true, opacity: 0.72 })
    );
    darkLine.position.y = -0.004;
    this.root.add(darkLine);

    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const line = dashed
      ? new THREE.Line(
          geo,
          new THREE.LineDashedMaterial({
            color: colorHex,
            dashSize: 0.35,
            gapSize: 0.22,
            transparent: true,
            opacity: 0.95,
          })
        )
      : new THREE.Line(
          geo,
          new THREE.LineBasicMaterial({ color: colorHex, transparent: true, opacity: 0.96 })
        );
    if (dashed) line.computeLineDistances();
    this.root.add(line);
  }

  private addCone(
    ox: number,
    oz: number,
    heading: Heading,
    radiusM: number,
    degrees: number,
    colorHex: number,
    y: number,
    fillOpacity: number,
    dashed = false
  ): void {
    if (radiusM <= 0.02) return;
    const baseAngle = Math.atan2(heading.z, heading.x);
    const halfRad = ((degrees * Math.PI) / 180) * 0.5;
    const segs = 24;

    if (fillOpacity > 0) {
      const shape = new THREE.Shape();
      shape.moveTo(0, 0);
      for (let i = 0; i <= segs; i++) {
        const a = baseAngle - halfRad + (i / segs) * (halfRad * 2);
        // Shape is in XY; rotateX(Math.PI/2) maps (x, y) -> (x, 0, y)
        shape.lineTo(Math.cos(a) * radiusM, Math.sin(a) * radiusM);
      }
      shape.closePath();
      const fillGeo = new THREE.ShapeGeometry(shape);
      fillGeo.rotateX(Math.PI / 2);
      const fill = new THREE.Mesh(
        fillGeo,
        new THREE.MeshBasicMaterial({
          color: colorHex,
          transparent: true,
          opacity: fillOpacity,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      fill.position.set(ox, y, oz);
      this.root.add(fill);
    }

    const pts: THREE.Vector3[] = [new THREE.Vector3(ox, y + 0.014, oz)];
    for (let i = 0; i <= segs; i++) {
      const a = baseAngle - halfRad + (i / segs) * (halfRad * 2);
      pts.push(new THREE.Vector3(ox + Math.cos(a) * radiusM, y + 0.014, oz + Math.sin(a) * radiusM));
    }
    pts.push(new THREE.Vector3(ox, y + 0.014, oz));

    const darkGeo = new THREE.BufferGeometry().setFromPoints(pts);
    const darkLine = new THREE.Line(
      darkGeo,
      new THREE.LineBasicMaterial({ color: 0x07101b, transparent: true, opacity: 0.72 })
    );
    darkLine.position.y = -0.004;
    this.root.add(darkLine);

    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const line = dashed
      ? new THREE.Line(
          geo,
          new THREE.LineDashedMaterial({
            color: colorHex,
            dashSize: 0.32,
            gapSize: 0.2,
            transparent: true,
            opacity: 0.95,
          })
        )
      : new THREE.Line(
          geo,
          new THREE.LineBasicMaterial({ color: colorHex, transparent: true, opacity: 0.96 })
        );
    if (dashed) line.computeLineDistances();
    this.root.add(line);
  }

  private addCapsule(
    ax: number,
    az: number,
    bx: number,
    bz: number,
    radiusM: number,
    colorHex: number,
    y: number,
    fillOpacity: number,
    dashed = false
  ): void {
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz);
    if (len < 0.02) {
      this.addOutlineCircle(ax, az, radiusM, colorHex, y, fillOpacity, dashed);
      return;
    }
    const baseAngle = Math.atan2(dz, dx);
    const segs = 12;
    const pts: THREE.Vector3[] = [];
    const shape = new THREE.Shape();
    for (let i = 0; i <= segs; i++) {
      const a = baseAngle - Math.PI / 2 + (i / segs) * Math.PI;
      const px = bx + Math.cos(a) * radiusM;
      const pz = bz + Math.sin(a) * radiusM;
      pts.push(new THREE.Vector3(px, y + 0.014, pz));
      if (i === 0) shape.moveTo(px, pz);
      else shape.lineTo(px, pz);
    }
    for (let i = 0; i <= segs; i++) {
      const a = baseAngle + Math.PI / 2 + (i / segs) * Math.PI;
      const px = ax + Math.cos(a) * radiusM;
      const pz = az + Math.sin(a) * radiusM;
      pts.push(new THREE.Vector3(px, y + 0.014, pz));
      shape.lineTo(px, pz);
    }
    shape.closePath();
    pts.push(pts[0].clone());

    if (fillOpacity > 0) {
      const fillGeo = new THREE.ShapeGeometry(shape);
      fillGeo.rotateX(Math.PI / 2);
      const fill = new THREE.Mesh(
        fillGeo,
        new THREE.MeshBasicMaterial({
          color: colorHex,
          transparent: true,
          opacity: fillOpacity,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      fill.position.y = y;
      this.root.add(fill);
    }

    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const line = dashed
      ? new THREE.Line(
          geo,
          new THREE.LineDashedMaterial({
            color: colorHex,
            dashSize: 0.35,
            gapSize: 0.2,
            transparent: true,
            opacity: 0.95,
          })
        )
      : new THREE.Line(
          geo,
          new THREE.LineBasicMaterial({ color: colorHex, transparent: true, opacity: 0.96 })
        );
    if (dashed) line.computeLineDistances();
    this.root.add(line);
  }

  /**
   * Kurumi directional 120° Aegis Bulwark cylindrical shield wall + vertical ribs + gold rim + pulse/taunt cones (§2.7).
   */
  private addAegisBulwark(
    center: Vec2,
    heading: Heading,
    originRadiusMm: number,
    shieldRadiusMm: number,
    shieldHeightMm: number,
    pulseRangeMm: number,
    tauntRangeMm: number,
    sectorDegrees: number,
    arena: ArenaDimensionsMm,
    blockFlash: number,
    activationAge: number | null,
    pulseWaveAge: number | null,
    baseYM = 0
  ): void {
    const c = toThreeXZ(center.x, center.z, arena);
    const shieldR = shieldRadiusMm / 1000;
    const shieldH = shieldHeightMm / 1000;
    const yaw = headingToThreeYaw(heading);
    const thetaSpan = (sectorDegrees * Math.PI) / 180;

    // 1. Open cylindrical 120° shield wall centered on locked heading (Three.js CylinderGeometry angle 0 is +Z!)
    const wallGeo = new THREE.CylinderGeometry(
      shieldR,
      shieldR,
      shieldH,
      24,
      1,
      true,
      -thetaSpan * 0.5,
      thetaSpan
    );
    const wallMat = new THREE.MeshBasicMaterial({
      color: blockFlash > 0.1 ? 0xfff0a8 : 0x38e6d0,
      transparent: true,
      opacity: 0.28 + blockFlash * 0.36,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const wall = new THREE.Mesh(wallGeo, wallMat);
    wall.position.set(c.x, baseYM + shieldH * 0.5 + 0.04, c.z);
    wall.rotation.y = yaw;
    this.root.add(wall);

    // 2. Bright gold top & bottom shield rims + 5 radial vertical ribs
    const segs = 20;
    const baseAngle = Math.atan2(heading.z, heading.x);
    const halfRad = thetaSpan * 0.5;
    for (const rimY of [baseYM + 0.05, baseYM + shieldH + 0.04]) {
      const rimPts: THREE.Vector3[] = [];
      for (let i = 0; i <= segs; i++) {
        const a = baseAngle - halfRad + (i / segs) * thetaSpan;
        rimPts.push(new THREE.Vector3(c.x + Math.cos(a) * shieldR, rimY, c.z + Math.sin(a) * shieldR));
      }
      const rim = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(rimPts),
        new THREE.LineBasicMaterial({ color: 0xffd56a, transparent: true, opacity: 0.96 })
      );
      this.root.add(rim);
    }
    const ribPts: number[] = [];
    for (let r = 0; r < 5; r++) {
      const a = baseAngle - halfRad + (r / 4) * thetaSpan;
      const rx = c.x + Math.cos(a) * shieldR;
      const rz = c.z + Math.sin(a) * shieldR;
      ribPts.push(rx, baseYM + 0.05, rz, rx, baseYM + shieldH + 0.04, rz);
    }
    const ribGeo = new THREE.BufferGeometry();
    ribGeo.setAttribute('position', new THREE.Float32BufferAttribute(ribPts, 3));
    this.root.add(
      new THREE.LineSegments(
        ribGeo,
        new THREE.LineBasicMaterial({ color: 0xffe69a, transparent: true, opacity: 0.8 })
      )
    );

    // 3. Dashed inner pulse cone (originRadius + pulseRange, normally 3.45m) and outer taunt cone (4.25m)
    const pulseR = (originRadiusMm + pulseRangeMm) / 1000;
    const tauntR = (originRadiusMm + tauntRangeMm) / 1000;
    this.addCone(c.x, c.z, heading, pulseR, sectorDegrees, 0x55dfff, baseYM + 0.042, 0.08, true);
    this.addCone(c.x, c.z, heading, tauntR, sectorDegrees, 0xffd56a, baseYM + 0.036, 0.04, true);

    // 4. Directional kinetic pulse wave on aegis_pulse (360° activation burst is consolidated in CombatVfx!)
    if (pulseWaveAge !== null && pulseWaveAge >= 0 && pulseWaveAge < 5) {
      const u = pulseWaveAge / 5;
      const r = shieldR + (pulseR - shieldR) * (1 - Math.pow(1 - u, 2));
      this.addCone(c.x, c.z, heading, r, sectorDegrees, 0x70f0ff, baseYM + 0.068, (1 - u) * 0.24, false);
    }
    void activationAge;
  }

  private addGroundCross(cx: number, cz: number, y: number, halfSizeM: number, colorHex: number): void {
    const pts = [
      new THREE.Vector3(cx - halfSizeM, y, cz - halfSizeM),
      new THREE.Vector3(cx + halfSizeM, y, cz + halfSizeM),
      new THREE.Vector3(cx + halfSizeM, y, cz - halfSizeM),
      new THREE.Vector3(cx - halfSizeM, y, cz + halfSizeM),
    ];
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    this.root.add(
      new THREE.LineSegments(
        geo,
        new THREE.LineBasicMaterial({ color: colorHex, transparent: true, opacity: 0.98 })
      )
    );
  }

  private addObstacleHighlight(
    minXMm: number,
    maxXMm: number,
    minZMm: number,
    maxZMm: number,
    heightMm: number,
    arena: ArenaDimensionsMm,
    colorHex: number,
    baseYM = 0
  ): void {
    const c = toThreeXZ((minXMm + maxXMm) / 2, (minZMm + maxZMm) / 2, arena);
    const w = (maxXMm - minXMm) / 1000 + 0.08;
    const d = (maxZMm - minZMm) / 1000 + 0.08;
    const h = heightMm / 1000 + 0.06;
    const boxGeo = new THREE.BoxGeometry(w, h, d);
    const edges = new THREE.EdgesGeometry(boxGeo);
    boxGeo.dispose();
    const wire = new THREE.LineSegments(
      edges,
      new THREE.LineBasicMaterial({ color: colorHex, transparent: true, opacity: 0.95 })
    );
    wire.position.set(c.x, baseYM + h * 0.5, c.z);
    this.root.add(wire);
  }

  private renderFootprint(
    fp: Footprint,
    colorHex: number,
    arena: ArenaDimensionsMm,
    y: number,
    fillOpacity: number,
    dashed: boolean,
    byId: Map<string, UnitObservation>
  ): void {
    if (fp.kind === 'circle') {
      const c = toThreeXZ(fp.center.x, fp.center.z, arena);
      this.addOutlineCircle(c.x, c.z, (fp.radius + fp.originRadius) / 1000, colorHex, y, fillOpacity, dashed);
    } else if (fp.kind === 'cone') {
      const o = toThreeXZ(fp.origin.x, fp.origin.z, arena);
      this.addCone(o.x, o.z, fp.heading, (fp.range + fp.originRadius) / 1000, fp.degrees, colorHex, y, fillOpacity, dashed);
    } else if (fp.kind === 'capsule') {
      const a = toThreeXZ(fp.from.x, fp.from.z, arena);
      const b = toThreeXZ(fp.to.x, fp.to.z, arena);
      this.addCapsule(a.x, a.z, b.x, b.z, fp.radius / 1000, colorHex, y, fillOpacity, dashed);
    } else if (fp.kind === 'unit') {
      const t = byId.get(fp.targetId);
      if (t && t.alive) {
        const c = toThreeXZ(t.body.x, t.body.z, arena);
        this.addOutlineCircle(c.x, c.z, (t.body.radius + 220) / 1000, colorHex, y, fillOpacity * 0.5, dashed);
      }
    }
  }

  sync(
    displayedObs: Observation,
    authoritativeObs: Observation,
    tuning: Readonly<TuningConfig>,
    displayTick: number,
    mode: DisclosureMode,
    selectedActorId: string,
    inspectedUnitId: string | null,
    targetingMode: TargetingModeUI | null,
    zones: ReadonlyArray<ActiveZoneState>
  ): void {
    // Skip expensive Three.js geometry rebuilds on static frames (e.g. panning/hovering while paused!)
    const tmKey = targetingMode
      ? `${targetingMode.actorId}:${targetingMode.slot}:${targetingMode.hoverUnitId ?? ''}:${targetingMode.hoverWorld?.x ?? ''},${targetingMode.hoverWorld?.z ?? ''}:${targetingMode.preview?.ok ?? ''}:${targetingMode.preview?.targetPos?.x ?? ''},${targetingMode.preview?.targetPos?.z ?? ''}`
      : '';
    const unitDigest = displayedObs.units
      .map((u) => `${u.id}:${u.alive ? 1 : 0}:${u.body.x},${u.body.z},${u.elevationMm ?? 0}:${u.heading.x},${u.heading.z}:${u.currentPath.length}`)
      .join(';');
    const syncKey = `${authoritativeObs.scenarioId}|${displayTick.toFixed(3)}|${authoritativeObs.tick}|${authoritativeObs.events.length}|${mode}|${selectedActorId}|${inspectedUnitId ?? ''}|${zones.length}|${authoritativeObs.deliveries.length}|${tmKey}|${unitDigest}`;
    if (syncKey === this.lastSyncKey) return;
    this.lastSyncKey = syncKey;

    disposeGroup(this.root);
    const arena: ArenaDimensionsMm = {
      width: displayedObs.arena.width,
      depth: displayedObs.arena.depth,
    };
    const plats = displayedObs.platforms ?? [];
    const ramps = displayedObs.ramps ?? [];
    const elevAtM = (pt: Vec2): number =>
      plats.length > 0 || ramps.length > 0 ? getGroundElevationAt(pt, plats, ramps) / 1000 : 0;
    const byId = new Map(displayedObs.units.map((u) => [u.id, u]));
    const footprintElevM = (fp: Footprint, fallbackM = 0): number => {
      if (plats.length === 0 && ramps.length === 0) return 0;
      if (fp.kind === 'circle') return elevAtM(fp.center);
      if (fp.kind === 'cone') return elevAtM(fp.origin);
      if (fp.kind === 'capsule') return Math.max(elevAtM(fp.from), elevAtM(fp.to));
      if (fp.kind === 'unit') {
        const t = byId.get(fp.targetId);
        return t ? (t.elevationMm ?? 0) / 1000 : fallbackM;
      }
      return fallbackM;
    };

    // Track recent Aegis events for crisp reactive feedback
    let aegisBlockFlash = 0;
    let aegisActivationAge: number | null = null;
    let aegisPulseAge: number | null = null;
    for (const ev of authoritativeObs.events as ReadonlyArray<CombatEvent>) {
      const age = displayTick - ev.tick;
      if (age < 0 || age > 8) continue;
      if (ev.type === 'aegis_block') {
        aegisBlockFlash = Math.max(aegisBlockFlash, Math.max(0, 1 - age / 3));
      } else if (ev.type === 'skill_start' && ev.skillId === 'kurumi_aegis') {
        aegisActivationAge = aegisActivationAge === null ? age : Math.min(aegisActivationAge, age);
      } else if (ev.type === 'aegis_pulse' || (ev.type === 'taunt_pulse' && ev.skillId === 'kurumi_aegis')) {
        aegisPulseAge = aegisPulseAge === null ? age : Math.min(aegisPulseAge, age);
      }
    }

    // 1. Unit ground facing wedges & movement paths
    for (const u of displayedObs.units) {
      if (!u.alive) continue;
      const c = toThreeXZ(u.body.x, u.body.z, arena);
      const rM = u.body.radius / 1000;
      const isSelected = u.id === selectedActorId;
      const isInspected = u.id === inspectedUnitId;

      // Subtle directional ground chevron pointing in heading direction
      const uElevM = (u.elevationMm ?? 0) / 1000;
      const hAng = Math.atan2(u.heading.z, u.heading.x);
      const tipX = c.x + Math.cos(hAng) * (rM + 0.34);
      const tipZ = c.z + Math.sin(hAng) * (rM + 0.34);
      const leftX = c.x + Math.cos(hAng - 0.35) * (rM + 0.08);
      const leftZ = c.z + Math.sin(hAng - 0.35) * (rM + 0.08);
      const rightX = c.x + Math.cos(hAng + 0.35) * (rM + 0.08);
      const rightZ = c.z + Math.sin(hAng + 0.35) * (rM + 0.08);
      const chevPts = [
        new THREE.Vector3(leftX, uElevM + 0.045, leftZ),
        new THREE.Vector3(tipX, uElevM + 0.045, tipZ),
        new THREE.Vector3(rightX, uElevM + 0.045, rightZ),
      ];
      this.root.add(
        new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(chevPts),
          new THREE.LineBasicMaterial({
            color: u.team === 'ally' ? (isSelected ? 0xffffff : 0x65c7ff) : 0xff8178,
            transparent: true,
            opacity: mode === 'paused' || isSelected ? 0.96 : 0.72,
          })
        )
      );

      // Movement destination ground ring (crisp dark-haloed path lines render in TacticalOverlay2D)
      if (
        u.currentPath.length >= 2 &&
        (mode === 'paused' || u.team === 'ally' || isSelected || isInspected || mode === 'live')
      ) {
        const dest = u.currentPath[u.currentPath.length - 1];
        const d3 = toThreeXZ(dest.x, dest.z, arena);
        const destColor = u.team === 'ally' ? 0x3ef0c8 : 0xff5852;
        this.addOutlineCircle(d3.x, d3.z, isSelected ? 0.28 : 0.22, destColor, elevAtM(dest) + 0.048, isSelected ? 0.28 : 0.18, false);
      }

      // 2. Active Aegis Bulwark aura (directional 120° shield wall + pulse/taunt cones)
      const aura = u.actions.aura;
      if (aura && aura.footprint.kind === 'aura') {
        const sCfg = tuning.skills[aura.skillId];
        const heading = aura.footprint.heading ?? aura.lockedHeading ?? u.heading;
        const sectorDeg = aura.footprint.degrees ?? 120;
        this.addAegisBulwark(
          aura.footprint.center,
          heading,
          aura.footprint.originRadius,
          aura.footprint.shieldRadius ?? sCfg?.shieldRadius ?? 1150,
          sCfg?.shieldHeight ?? 1400,
          aura.footprint.pulseRange ?? sCfg?.pulseRange ?? 2800,
          aura.footprint.radius,
          sectorDeg,
          arena,
          aegisBlockFlash,
          aegisActivationAge,
          aegisPulseAge,
          uElevM
        );
      }

      // 3. Active foreground cast/channel footprints
      const fg = u.actions.foreground;
      if (fg && (fg.phase === 'cast' || fg.phase === 'channel') && fg.footprint.kind !== 'none') {
        const sCfg = tuning.skills[fg.skillId];
        const col =
          u.team === 'enemy'
            ? 0xff4b55
            : sCfg?.kind === 'heal' || sCfg?.kind === 'areaHeal' || sCfg?.kind === 'buff' || sCfg?.kind === 'cleanse'
              ? 0x68efad
              : sCfg?.kind === 'shield'
                ? 0x38e6d0
                : sCfg?.kind === 'debuff' || sCfg?.kind === 'vulnerability' || sCfg?.kind === 'pull'
                  ? 0xd886ff
                  : sCfg?.kind === 'placeHazard'
                    ? 0xff8954
                    : sCfg?.kind === 'interrupt'
                      ? 0xffd56a
                      : 0x55dfff;
        const prog = fg.totalTicks ? Math.min(1, fg.elapsedTicks / Math.max(1, fg.totalTicks)) : 0.5;
        const fpElevM =
          fg.footprint.kind === 'circle'
            ? elevAtM(fg.footprint.center)
            : fg.footprint.kind === 'cone'
              ? elevAtM(fg.footprint.origin)
              : fg.footprint.kind === 'capsule'
                ? Math.max(elevAtM(fg.footprint.from), elevAtM(fg.footprint.to))
                : uElevM;
        this.renderFootprint(fg.footprint, col, arena, fpElevM + 0.055, 0.14 + prog * 0.14, false, byId);
      }
    }

    // 4. Active ground zones (brief cleave cones, lunge sweeps, landing splash AoEs)
    for (const z of zones) {
      const col =
        z.source === 'autoHeal' || z.skillId === 'simone_heal'
          ? 0x68efad
          : z.skillId === 'simone_vulnerability'
            ? 0xd886ff
            : z.team === 'enemy'
              ? 0xff4b55
              : 0x55dfff;
      this.renderFootprint(z.footprint, col, arena, footprintElevM(z.footprint) + 0.062, 0.26, false, byId);
    }

    // 5. Detached in-flight projectile landing rings (even after caster enters recovery or dies!)
    const committedActionIds = new Set<number>();
    for (const u of displayedObs.units) {
      if (u.alive && u.actions.foreground && (u.actions.foreground.phase === 'cast' || u.actions.foreground.phase === 'channel')) {
        committedActionIds.add(u.actions.foreground.instanceId);
      }
    }
    for (const d of authoritativeObs.deliveries) {
      if (d.footprint.kind !== 'circle') continue;
      if (d.type !== 'arc' && (d.projectileId === null || (d.actionId !== null && committedActionIds.has(d.actionId)))) {
        continue;
      }
      const isEnemy = d.team === 'enemy' || d.actorId.startsWith('enemy_');
      const col = isEnemy ? 0xff7040 : d.source === 'autoHeal' || d.skillId === 'simone_heal' ? 0x68efad : 0x55dfff;
      this.renderFootprint(d.footprint, col, arena, footprintElevM(d.footprint) + 0.058, 0.16, true, byId);
    }

    // 6. Authoritative Aim Preview in 3D space (consumes PreviewResult.footprint & all deliveries!)
    if (targetingMode?.preview) {
      const prev = targetingMode.preview;
      const actor = byId.get(targetingMode.actorId);
      const sCfg = tuning.skills[targetingMode.skillId];
      const isOk = prev.ok;
      const deliveries = prev.deliveries;
      const isIntercepted =
        isOk &&
        deliveries.some(
          (del) =>
            del.contact === 'obstacle' ||
            del.contact === 'shield' ||
            (del.contact === 'unit' &&
              (prev.targetId === null || (del.contactId !== null && del.contactId !== prev.targetId)))
        );

      const previewCol = !isOk
        ? 0xff4b55
        : isIntercepted
          ? 0xffb84d
          : sCfg?.kind === 'heal'
            ? 0x68efad
            : sCfg?.kind === 'aegis' || sCfg?.kind === 'interrupt'
              ? 0xffd56a
              : 0x55dfff;

      // Range ring around casting actor
      const actorElevM = actor ? (actor.elevationMm ?? 0) / 1000 : 0;
      if (actor && targetingMode.range > 0) {
        const a3 = toThreeXZ(actor.body.x, actor.body.z, arena);
        this.addOutlineCircle(
          a3.x,
          a3.z,
          (targetingMode.range + actor.body.radius) / 1000,
          0x55dfff,
          actorElevM + 0.032,
          0,
          true
        );
      }

      if (prev.footprint.kind === 'aura') {
        // Consume authoritative PreviewResult.footprint directly (no recomputed heading!)
        const afp = prev.footprint;
        const heading = afp.heading ?? actor?.heading ?? { x: 10000, z: 0 };
        const sectorDeg = afp.degrees ?? 120;
        this.addAegisBulwark(
          afp.center,
          heading,
          afp.originRadius,
          afp.shieldRadius ?? sCfg?.shieldRadius ?? 1150,
          sCfg?.shieldHeight ?? 1400,
          afp.pulseRange ?? sCfg?.pulseRange ?? 2800,
          afp.radius,
          sectorDeg,
          arena,
          0,
          null,
          null,
          elevAtM(afp.center)
        );
      } else if (deliveries.length > 0 && prev.footprint.kind !== 'capsule') {
        for (const del of deliveries) {
          this.renderFootprint(
            del.footprint,
            previewCol,
            arena,
            footprintElevM(del.footprint, actorElevM) + 0.072,
            isOk ? 0.22 : 0.12,
            !isOk,
            byId
          );
        }
      } else {
        this.renderFootprint(
          prev.footprint,
          previewCol,
          arena,
          footprintElevM(prev.footprint, actorElevM) + 0.072,
          isOk ? 0.22 : 0.12,
          !isOk,
          byId
        );
      }

      // Highlight crossed/blocking/cover obstacles from authoritative preview diagnostics
      const blockedObs = new Set<string>();
      const coverObs = new Set<string>();
      const arcOverObs = new Set<string>();
      for (const del of deliveries) {
        if (del.contact === 'obstacle' && del.contactId) blockedObs.add(del.contactId);
      }
      if (prev.terrain) {
        if (prev.terrain.blockedBy) blockedObs.add(prev.terrain.blockedBy);
        for (const oid of prev.terrain.coveredBy) coverObs.add(oid);
        for (const oid of prev.terrain.arcOverWalls) arcOverObs.add(oid);
      }
      for (const oid of blockedObs) {
        const o = authoritativeObs.obstacles.find((ob) => ob.id === oid && !ob.destroyed);
        if (o) {
          this.addObstacleHighlight(
            o.minX,
            o.maxX,
            o.minZ,
            o.maxZ,
            o.height,
            arena,
            0xff4b55,
            getObstacleBaseElevation(o, plats, ramps) / 1000
          );
        }
      }
      for (const oid of coverObs) {
        if (blockedObs.has(oid)) continue;
        const o = authoritativeObs.obstacles.find((ob) => ob.id === oid && !ob.destroyed);
        if (o) {
          this.addObstacleHighlight(
            o.minX,
            o.maxX,
            o.minZ,
            o.maxZ,
            o.height,
            arena,
            0xffb84d,
            getObstacleBaseElevation(o, plats, ramps) / 1000
          );
        }
      }
      for (const oid of arcOverObs) {
        if (blockedObs.has(oid) || coverObs.has(oid)) continue;
        const o = authoritativeObs.obstacles.find((ob) => ob.id === oid && !ob.destroyed);
        if (o) {
          this.addObstacleHighlight(
            o.minX,
            o.maxX,
            o.minZ,
            o.maxZ,
            o.height,
            arena,
            0x55dfff,
            getObstacleBaseElevation(o, plats, ramps) / 1000
          );
        }
      }

      // Preview 3D trajectory lines for ALL deliveries + explicit blocked-contact X cross!
      if (deliveries.length > 0) {
        for (const del of deliveries) {
          if (del.path3 && del.path3.length >= 2) {
            const pts = del.path3.map((pt) => toThree(pt.x, pt.z, pt.y, arena));
            const line = new THREE.Line(
              new THREE.BufferGeometry().setFromPoints(pts),
              new THREE.LineDashedMaterial({
                color: previewCol,
                dashSize: 0.4,
                gapSize: 0.22,
                transparent: true,
                opacity: 0.96,
              })
            );
            line.computeLineDistances();
            this.root.add(line);
          }
          const delBlocked =
            del.contact === 'obstacle' ||
            del.contact === 'shield' ||
            (del.contact === 'unit' &&
              (prev.targetId === null || (del.contactId !== null && del.contactId !== prev.targetId)));
          if (delBlocked && del.impactPos) {
            const cp = toThreeXZ(del.impactPos.x, del.impactPos.z, arena);
            this.addGroundCross(cp.x, cp.z, Math.max(0.12, del.impactPos.y / 1000), 0.36, 0xffb84d);
          }
        }
      } else if (actor && prev.stopPos) {
        const pts = [
          toThree(actor.body.x, actor.body.z, (actor.elevationMm ?? 0) + 80, arena),
          toThree(prev.stopPos.x, prev.stopPos.z, Math.round(elevAtM(prev.stopPos) * 1000) + 80, arena),
        ];
        this.root.add(
          new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(pts),
            new THREE.LineBasicMaterial({ color: previewCol, transparent: true, opacity: 0.95 })
          )
        );
      } else if (!isOk && actor && prev.targetPos) {
        const cp = toThreeXZ(prev.targetPos.x, prev.targetPos.z, arena);
        this.addGroundCross(cp.x, cp.z, elevAtM(prev.targetPos) + 0.12, 0.36, 0xff4b55);
      }
    }
  }

  dispose(): void {
    this.lastSyncKey = '';
    disposeGroup(this.root);
  }
}
