import { Heading, Vec2 } from './types';

export function asciiCompare(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function toSafeInt(n: bigint): number {
  const num = Number(n);
  if (!Number.isSafeInteger(num)) {
    throw new Error(`Integer overflow converting bigint ${n.toString()} to safe integer`);
  }
  return Object.is(num, -0) ? 0 : num;
}

export function floorDivBig(a: bigint, b: bigint): bigint {
  if (b <= 0n) throw new Error(`floorDivBig requires positive divisor, got ${b}`);
  const q = a / b;
  const r = a % b;
  if (r < 0n) return q - 1n;
  return q;
}

export function ceilDivBig(a: bigint, b: bigint): bigint {
  if (b <= 0n) throw new Error(`ceilDivBig requires positive divisor, got ${b}`);
  const q = a / b;
  const r = a % b;
  if (r > 0n) return q + 1n;
  return q;
}

export function roundDivBig(a: bigint, b: bigint): bigint {
  if (b <= 0n) throw new Error(`roundDivBig requires positive divisor, got ${b}`);
  if (a >= 0n) {
    return (a + b / 2n) / b;
  }
  const neg = -a;
  return -((neg + b / 2n) / b);
}

export function floorDiv(a: number, b: number): number {
  return toSafeInt(floorDivBig(BigInt(a), BigInt(b)));
}

export function ceilDiv(a: number, b: number): number {
  return toSafeInt(ceilDivBig(BigInt(a), BigInt(b)));
}

export function roundDiv(a: number, b: number): number {
  return toSafeInt(roundDivBig(BigInt(a), BigInt(b)));
}

export function isqrtBig(n: bigint): bigint {
  if (n < 0n) throw new Error(`isqrtBig requires nonnegative input, got ${n}`);
  if (n < 2n) return n;
  if (n <= 9007199254740991n) {
    let r = BigInt(Math.floor(Math.sqrt(Number(n))));
    while ((r + 1n) * (r + 1n) <= n) r += 1n;
    while (r * r > n) r -= 1n;
    return r;
  }
  const num = Number(n);
  let x: bigint;
  if (Number.isFinite(num) && num > 0) {
    x = BigInt(Math.floor(Math.sqrt(num)));
    if (x < 1n) x = 1n;
    // Ensure x >= floor(sqrt(n)) for standard monotonically decreasing Newton loop, or converge from either side:
    const x1 = (x + n / x) >> 1n;
    x = x1;
  } else {
    x = 1n << (BigInt(n.toString(2).length + 1) >> 1n);
  }
  for (;;) {
    const y = (x + n / x) >> 1n;
    if (y >= x) {
      while ((x + 1n) * (x + 1n) <= n) x += 1n;
      while (x * x > n) x -= 1n;
      return x;
    }
    x = y;
  }
}

export function ceilSqrtBig(n: bigint): bigint {
  if (n < 0n) throw new Error(`ceilSqrtBig requires nonnegative input, got ${n}`);
  const r = isqrtBig(n);
  return r * r === n ? r : r + 1n;
}

export function absBig(n: bigint): bigint {
  return n < 0n ? -n : n;
}

export function gcdBig(a: bigint, b: bigint): bigint {
  let x = absBig(a);
  let y = absBig(b);
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

/**
 * §6.2 Exact rounding of N / sqrt(q) to nearest integer (halves away from zero), q > 0.
 */
export function roundDivSqrtBig(n: bigint, q: bigint): bigint {
  if (q <= 0n) throw new Error(`roundDivSqrtBig requires positive q, got ${q}`);
  if (n === 0n) return 0n;
  const neg = n < 0n;
  const absN = neg ? -n : n;
  const nSq = absN * absN;
  let a = isqrtBig(nSq / q);
  const twoAPlus1 = 2n * a + 1n;
  if (4n * nSq >= twoAPlus1 * twoAPlus1 * q) {
    a += 1n;
  }
  return neg ? -a : a;
}

export function isqrt(n: number | bigint): number {
  return toSafeInt(isqrtBig(typeof n === 'bigint' ? n : BigInt(n)));
}

export function ceilSqrt(n: number | bigint): number {
  return toSafeInt(ceilSqrtBig(typeof n === 'bigint' ? n : BigInt(n)));
}

export function dotBig(a: Vec2, b: Vec2): bigint {
  return BigInt(a.x) * BigInt(b.x) + BigInt(a.z) * BigInt(b.z);
}

export function crossBig(a: Vec2, b: Vec2): bigint {
  return BigInt(a.x) * BigInt(b.z) - BigInt(a.z) * BigInt(b.x);
}

export function distSqBig(a: Vec2, b: Vec2): bigint {
  const dx = BigInt(a.x) - BigInt(b.x);
  const dz = BigInt(a.z) - BigInt(b.z);
  return dx * dx + dz * dz;
}

export function dot(a: Vec2, b: Vec2): number {
  return toSafeInt(dotBig(a, b));
}

export function cross(a: Vec2, b: Vec2): number {
  return toSafeInt(crossBig(a, b));
}

export function distSq(a: Vec2, b: Vec2): bigint {
  return distSqBig(a, b);
}

export function clampInt(v: number, min: number, max: number): number {
  if (v < min) return min;
  if (v > max) return max;
  return v;
}

export function normalize(v: Vec2, fallback: Heading, scale = 10000): Heading {
  const lenSq = BigInt(v.x) * BigInt(v.x) + BigInt(v.z) * BigInt(v.z);
  if (lenSq === 0n) {
    return { x: fallback.x, z: fallback.z };
  }
  const d = ceilSqrtBig(lenSq);
  const s = BigInt(scale);
  return {
    x: toSafeInt(roundDivBig(BigInt(v.x) * s, d)),
    z: toSafeInt(roundDivBig(BigInt(v.z) * s, d)),
  };
}

export function rotateHeading(h: Heading, cos10000: number, sin10000: number): Heading {
  // 2D rotation in XZ plane: x' = x*cos - z*sin, z' = x*sin + z*cos
  const x = toSafeInt(roundDivBig(BigInt(h.x) * BigInt(cos10000) - BigInt(h.z) * BigInt(sin10000), 10000n));
  const z = toSafeInt(roundDivBig(BigInt(h.x) * BigInt(sin10000) + BigInt(h.z) * BigInt(cos10000), 10000n));
  return normalize({ x, z }, h);
}

/**
 * Exact decimal meters string -> integer millimeters (up to 3 fractional digits, no float math).
 */
export function parseMetersToMm(token: string): number | null {
  const m = /^(-?)([0-9]+)(?:\.([0-9]{1,3}))?$/.exec(token);
  if (!m) return null;
  const neg = m[1] === '-';
  const whole = BigInt(m[2]);
  const fracStr = (m[3] ?? '').padEnd(3, '0');
  const frac = BigInt(fracStr);
  const mag = whole * 1000n + frac;
  const signed = neg ? -mag : mag;
  const num = Number(signed);
  if (!Number.isSafeInteger(num)) return null;
  return Object.is(num, -0) ? 0 : num;
}

/**
 * Exact time token -> integer ticks (10 Hz). Supports integer ticks or "<sec>[.<tenths>]s".
 */
export function parseTimeToTicks(token: string): number | null {
  if (/^[0-9]+$/.test(token)) {
    const val = Number(token);
    return Number.isSafeInteger(val) && val >= 0 ? val : null;
  }
  const m = /^([0-9]+)(?:\.([0-9]))?s$/i.exec(token);
  if (!m) return null;
  const whole = Number(m[1]);
  const tenths = m[2] ? Number(m[2]) : 0;
  const total = whole * 10 + tenths;
  return Number.isSafeInteger(total) && total >= 0 ? total : null;
}

/**
 * Exact percentage string (0..100 with up to 2 fractional digits) -> integer basis points (0..10000).
 */
export function parsePctToBps(token: string): number | null {
  const m = /^([0-9]+)(?:\.([0-9]{1,2}))?$/.exec(token);
  if (!m) return null;
  const whole = Number(m[1]);
  const frac = Number((m[2] ?? '').padEnd(2, '0'));
  const bps = whole * 100 + frac;
  if (!Number.isSafeInteger(bps) || bps < 0 || bps > 10000) return null;
  return bps;
}

export function formatMm(mm: number): string {
  const neg = mm < 0;
  const abs = Math.abs(mm);
  const whole = Math.floor(abs / 1000);
  const rem = abs % 1000;
  const centi = Math.floor(rem / 10);
  const sign = neg ? '-' : '';
  return `${sign}${whole}.${String(centi).padStart(2, '0')}`;
}

export function formatMmExact(mm: number): string {
  const neg = mm < 0;
  const abs = Math.abs(mm);
  const whole = Math.floor(abs / 1000);
  const rem = abs % 1000;
  const sign = neg ? '-' : '';
  return `${sign}${whole}.${String(rem).padStart(3, '0')}`;
}

export function formatTicksSec(ticks: number): string {
  const whole = Math.floor(ticks / 10);
  const tenths = ticks % 10;
  return `${whole}.${tenths}s`;
}

export function deepFreeze<T>(value: T): Readonly<T> {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const k of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[k]);
    }
  }
  return value;
}
