import { asciiCompare } from './combatPathfinding';
import {
  AllyId,
  ArcKind,
  AttackKind,
  DamageDetails,
  GlobalTuning,
  RuntimeUnit,
  StatusKind,
  Tuning,
} from './types';

export function isBroken(unit: RuntimeUnit, tick: number): boolean {
  return unit.alive && unit.brokenUntil > tick;
}

export function hasStatus(unit: RuntimeUnit, kind: StatusKind, tick: number): boolean {
  return unit.statuses.some((s) => s.kind === kind && s.until > tick);
}

export function getStatus(unit: RuntimeUnit, kind: StatusKind, tick: number) {
  return unit.statuses.find((s) => s.kind === kind && s.until > tick) ?? null;
}

export function applyStatus(
  unit: RuntimeUnit,
  kind: StatusKind,
  sourceId: string,
  durationTicks: number,
  tick: number
): boolean {
  const newUntil = tick + durationTicks;
  const idx = unit.statuses.findIndex((s) => s.kind === kind);
  if (idx === -1) {
    unit.statuses.push({ kind, sourceId, until: newUntil });
    unit.statuses.sort((a, b) => asciiCompare(a.kind, b.kind));
    return true;
  }
  const existing = unit.statuses[idx];
  if (kind === 'taunt') {
    existing.sourceId = sourceId;
    existing.until = newUntil;
    return true;
  }
  // Brace & Expose: retain greater expiration tick; on tie retain lexicographically smaller sourceId
  if (newUntil > existing.until) {
    existing.until = newUntil;
    existing.sourceId = sourceId;
  } else if (newUntil === existing.until && asciiCompare(sourceId, existing.sourceId) < 0) {
    existing.sourceId = sourceId;
  }
  return true;
}

export interface DamageCalcInput {
  baseDamage: number;
  rearBonus: number;
  attackKind: AttackKind;
  arc: ArcKind;
  target: RuntimeUnit;
  tick: number;
  targetCovered: boolean;
  ignoresCover: boolean;
  global: GlobalTuning;
}

export interface DamageCalcOutput {
  calculatedDamage: number;
  details: DamageDetails;
}

export function calculateDamage(input: DamageCalcInput): DamageCalcOutput {
  const {
    baseDamage,
    rearBonus,
    attackKind,
    arc,
    target,
    tick,
    targetCovered,
    ignoresCover,
    global,
  } = input;

  const totalBase = baseDamage + rearBonus;
  const targetBroken = isBroken(target, tick);
  const armorPct =
    !targetBroken && arc === 'front' && attackKind !== 'blast'
      ? target.frontDamagePct
      : 100;
  const coverPct =
    attackKind === 'direct' && targetCovered && !ignoresCover
      ? global.coverDamagePct
      : 100;
  const bracePct = hasStatus(target, 'brace', tick) ? global.braceDamagePct : 100;
  const exposePct = hasStatus(target, 'expose', tick) ? global.exposeDamagePct : 100;
  const brokenPct = targetBroken ? global.brokenDamagePct : 100;

  let calculatedDamage = 0;
  if (totalBase > 0) {
    const prod =
      BigInt(totalBase) *
      BigInt(armorPct) *
      BigInt(coverPct) *
      BigInt(bracePct) *
      BigInt(exposePct) *
      BigInt(brokenPct);
    const divided = prod / 10000000000n;
    calculatedDamage = Math.max(1, Number(divided));
  }

  return {
    calculatedDamage,
    details: {
      attackKind,
      baseDamage,
      rearBonus,
      armorPct,
      coverPct,
      bracePct,
      exposePct,
      brokenPct,
      calculatedDamage,
      actualDamage: 0,
      arc,
    },
  };
}

export function addThreat(enemy: RuntimeUnit, allyId: AllyId, delta: number): void {
  if (!enemy.alive || enemy.team !== 'enemy' || delta <= 0) return;
  const cur = enemy.threat[allyId] ?? 0;
  enemy.threat[allyId] = Math.min(1000000, Math.max(0, cur + delta));
}

export function addAttackThreat(
  enemy: RuntimeUnit,
  allyId: AllyId,
  actualHpDamage: number,
  acceptedBreak: number,
  tuning: Tuning
): void {
  const delta =
    actualHpDamage * tuning.global.threatPerDamage +
    acceptedBreak * tuning.global.threatPerBreak;
  addThreat(enemy, allyId, delta);
}

export function addHealThreat(
  enemies: ReadonlyArray<RuntimeUnit>,
  healerId: AllyId,
  actualHeal: number,
  tuning: Tuning
): void {
  if (actualHeal <= 0) return;
  const delta = Math.floor((actualHeal * tuning.global.healThreatPct) / 100);
  if (delta <= 0) return;
  for (const e of enemies) {
    if (!e.alive || e.team !== 'enemy') continue;
    addThreat(e, healerId, delta);
  }
}

export function decayThreat(enemy: RuntimeUnit, amount: number): void {
  if (!enemy.alive || enemy.team !== 'enemy' || amount <= 0) return;
  for (const key of Object.keys(enemy.threat) as AllyId[]) {
    const next = Math.max(0, (enemy.threat[key] ?? 0) - amount);
    enemy.threat[key] = next;
  }
}
