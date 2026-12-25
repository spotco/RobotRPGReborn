import * as THREE from 'three';
import { Vec2 } from '../core';

export interface ArenaDimensionsMm {
  width: number;
  depth: number;
}

/**
 * Exact 1 Three.js unit = 1 metre (1000 mm) centered on the arena XZ plane.
 * North (-Z) corresponds to decreasing combat z; East (+X) corresponds to increasing combat x.
 */
export function toThree(
  xMm: number,
  zMm: number,
  yMm: number,
  arena: ArenaDimensionsMm,
  out = new THREE.Vector3()
): THREE.Vector3 {
  return out.set(
    (xMm - arena.width / 2) / 1000,
    yMm / 1000,
    (zMm - arena.depth / 2) / 1000
  );
}

export function toThreeXZ(
  xMm: number,
  zMm: number,
  arena: ArenaDimensionsMm
): { x: number; z: number } {
  return {
    x: (xMm - arena.width / 2) / 1000,
    z: (zMm - arena.depth / 2) / 1000,
  };
}

export function toCombat(point: { x: number; z: number }, arena: ArenaDimensionsMm): Vec2 {
  return {
    x: Math.round(point.x * 1000 + arena.width / 2),
    z: Math.round(point.z * 1000 + arena.depth / 2),
  };
}

export function headingToThreeYaw(heading: { x: number; z: number }): number {
  return Math.atan2(heading.x, heading.z);
}
