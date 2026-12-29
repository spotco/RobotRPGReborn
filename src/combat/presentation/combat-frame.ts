import {
  ActiveZoneState,
  CombatEvent,
  DeliveryFilter,
  DeliveryForecast,
  Observation,
  UnitObservation,
  Vec3,
  VisualEvent,
} from '../core';

export interface RenderProjectileFrame {
  id: number;
  type: 'direct' | 'arc';
  team: 'ally' | 'enemy';
  filter: DeliveryFilter;
  skillId: string | null;
  pos: Vec3;
  prevPos: Vec3;
  start: Vec3;
  target: Vec3;
  impactTick: number | null;
  path3: Vec3[] | null;
  finalSegment: boolean;
}

export interface CombatDisplayFrame {
  authoritative: Observation;
  displayed: Observation;
  displayTick: number;
  alpha: number;
  interpolating: boolean;
  projectiles: RenderProjectileFrame[];
  zones: ActiveZoneState[];
  visualEvents: VisualEvent[];
}

export function lerpVec3(a: Vec3, b: Vec3, alpha: number): Vec3 {
  return {
    x: a.x + (b.x - a.x) * alpha,
    y: a.y + (b.y - a.y) * alpha,
    z: a.z + (b.z - a.z) * alpha,
  };
}

export function buildInterpolatedObservation(
  obs: Observation,
  prevObs: Observation | null | undefined,
  alpha: number
): Observation {
  if (!prevObs || alpha < 0) return obs;
  const prevById = new Map<string, UnitObservation>();
  for (const u of prevObs.units) {
    if (u.alive) prevById.set(u.id, u);
  }
  const units = obs.units.map((u) => {
    if (!u.alive) return u;
    const p = prevById.get(u.id);
    if (!p) return u;

    const x = p.body.x + (u.body.x - p.body.x) * alpha;
    const z = p.body.z + (u.body.z - p.body.z) * alpha;
    const elev =
      u.elevationMm !== undefined
        ? Math.round((p.elevationMm ?? u.elevationMm) + (u.elevationMm - (p.elevationMm ?? u.elevationMm)) * alpha)
        : undefined;

    const prevAng = Math.atan2(p.heading.z, p.heading.x);
    const currAng = Math.atan2(u.heading.z, u.heading.x);
    let dAng = currAng - prevAng;
    while (dAng > Math.PI) dAng -= Math.PI * 2;
    while (dAng < -Math.PI) dAng += Math.PI * 2;
    const ang = prevAng + dAng * alpha;
    const heading = { x: Math.cos(ang), z: Math.sin(ang) };

    const currentPath =
      u.currentPath.length >= 2
        ? [{ x, z }, ...u.currentPath.slice(1)]
        : u.currentPath;

    const aura =
      u.actions.aura && u.actions.aura.footprint.kind === 'aura'
        ? {
            ...u.actions.aura,
            footprint: {
              ...u.actions.aura.footprint,
              center: { x, z },
            },
          }
        : u.actions.aura;

    return {
      ...u,
      body: { ...u.body, x, z },
      ...(elev !== undefined ? { elevationMm: elev } : {}),
      heading,
      currentPath,
      actions: aura !== u.actions.aura ? { ...u.actions, aura } : u.actions,
    };
  });
  return { ...obs, units };
}

export function buildCombatDisplayFrame(
  obs: Observation,
  prevObs: Observation | null | undefined,
  paused: boolean,
  subTickAlpha = 0
): CombatDisplayFrame {
  const interpolating =
    !paused &&
    Boolean(prevObs) &&
    prevObs!.tick === obs.tick - 1 &&
    obs.result === 'running';
  const alpha = interpolating ? Math.max(0, Math.min(0.9999, subTickAlpha)) : 0;
  const displayTick = interpolating ? obs.tick - 1 + alpha : obs.tick;
  const displayed = interpolating
    ? buildInterpolatedObservation(obs, prevObs, alpha)
    : obs;

  const forecastByProjId = new Map<number, DeliveryForecast>();
  for (const d of obs.deliveries) {
    if (d.projectileId !== null) forecastByProjId.set(d.projectileId, d);
  }
  const impactByProjId = new Map<number, CombatEvent>();
  for (const ev of obs.events) {
    if (ev.type === 'projectile_impact' && ev.tick === obs.tick && ev.projectileId !== null) {
      impactByProjId.set(ev.projectileId, ev);
    }
  }

  const projectiles: RenderProjectileFrame[] = [];
  const seenProjIds = new Set<number>();

  for (const p of obs.projectiles) {
    seenProjIds.add(p.id);
    if (displayTick < p.launchTick) continue;
    let pos: Vec3;
    if (p.launchTick === obs.tick) {
      pos = p.start;
    } else if (interpolating) {
      pos = lerpVec3(p.prevPos, p.pos, alpha);
    } else {
      pos = p.pos;
    }
    const forecast = forecastByProjId.get(p.id);
    projectiles.push({
      id: p.id,
      type: p.type,
      team: p.team,
      filter: p.filter,
      skillId: p.skillId,
      pos,
      prevPos: p.prevPos,
      start: p.start,
      target: { x: p.aim.x, y: 0, z: p.aim.z },
      impactTick: forecast?.impactTick ?? null,
      path3: forecast?.path3 ?? null,
      finalSegment: false,
    });
  }

  if (interpolating && prevObs) {
    for (const pp of prevObs.projectiles) {
      if (seenProjIds.has(pp.id)) continue;
      const impEv = impactByProjId.get(pp.id);
      if (impEv && impEv.from && impEv.to) {
        const pos = lerpVec3(impEv.from, impEv.to, alpha);
        projectiles.push({
          id: pp.id,
          type: pp.type,
          team: pp.team,
          filter: pp.filter,
          skillId: pp.skillId,
          pos,
          prevPos: impEv.from,
          start: pp.start,
          target: impEv.to,
          impactTick: obs.tick,
          path3: null,
          finalSegment: true,
        });
      }
    }
  }
  projectiles.sort((a, b) => a.id - b.id);

  const zones: ActiveZoneState[] = [];
  const seenZoneIds = new Set<number>();
  for (const z of obs.activeZones) {
    seenZoneIds.add(z.id);
    if (z.launchTick <= displayTick && displayTick < z.endTick) {
      zones.push(z);
    }
  }
  if (interpolating && prevObs) {
    for (const pz of prevObs.activeZones) {
      if (seenZoneIds.has(pz.id)) continue;
      if (pz.endTick === obs.tick && pz.launchTick <= displayTick && displayTick < pz.endTick) {
        zones.push(pz);
      }
    }
  }
  zones.sort((a, b) => a.id - b.id);

  const mergedVisualsMap = new Map<number, VisualEvent>();
  if (interpolating && prevObs) {
    for (const v of prevObs.visualEvents) mergedVisualsMap.set(v.eventId, v);
  }
  for (const v of obs.visualEvents) mergedVisualsMap.set(v.eventId, v);
  const visualEvents: VisualEvent[] = [];
  for (const v of mergedVisualsMap.values()) {
    if (v.tick <= displayTick && displayTick < v.tick + v.durationTicks) {
      visualEvents.push(v);
    }
  }
  visualEvents.sort((a, b) => a.eventId - b.eventId);

  return {
    authoritative: obs,
    displayed,
    displayTick,
    alpha,
    interpolating,
    projectiles,
    zones,
    visualEvents,
  };
}
