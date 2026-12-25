import { ActionState, DeliveryForecast, TuningConfig } from './types';

export type TimeSpeed = 0.25 | 0.5 | 1 | 2 | 4;

export interface ActionTimeline {
  phase: ActionState['phase'];
  castEndTick: number;
  channelEndTick: number | null;
  recoveryEndTick: number | null;
  nextImpactTick: number | null;
  remainingImpactTicks: number[];
  remainingImpactCount: number;
  remainingLaunchTicks: number[];
  inFlightCount: number;
  visibleZoneEndTick: number | null;
  phaseRemainingTicks: number | null;
  totalRemainingTicks: number | null;
  isSweep: boolean;
  isIndefinite: boolean;
  isRecovering: boolean;
  dashStopped?: boolean;
}

/**
 * Pure authoritative action timeline calculator (§9.2).
 * Uses embedded engine tuning, absolute action timestamps, and optional Observation.deliveries rows
 * filtered by action.instanceId so launch and flight arrival deadlines stay synchronized.
 */
export function computeActionTimeline(
  action: ActionState,
  currentTick: number,
  tuning: Readonly<TuningConfig>,
  deliveries?: ReadonlyArray<DeliveryForecast>
): ActionTimeline {
  const skill = tuning.skills[action.skillId];
  const actionRows = deliveries
    ? deliveries.filter((d) => d.actionId === action.instanceId)
    : null;
  const inFlightCount = actionRows
    ? actionRows.filter((d) => d.projectileId !== null).length
    : 0;
  const zoneRows = actionRows ? actionRows.filter((d) => d.zoneId !== null) : [];
  const visibleZoneEndTick =
    zoneRows.length > 0
      ? Math.max(...zoneRows.map((z) => z.lastCheckTick + 1))
      : null;

  if (!skill) {
    return {
      phase: action.phase,
      castEndTick: action.startedTick,
      channelEndTick: null,
      recoveryEndTick: null,
      nextImpactTick: null,
      remainingImpactTicks: [],
      remainingImpactCount: 0,
      remainingLaunchTicks: [],
      inFlightCount,
      visibleZoneEndTick,
      phaseRemainingTicks: action.remainingTicks !== null ? Math.max(0, action.remainingTicks) : null,
      totalRemainingTicks: action.remainingTicks !== null ? Math.max(0, action.remainingTicks) : null,
      isSweep: false,
      isIndefinite: action.totalTicks === null && action.remainingTicks === null,
      isRecovering: action.phase === 'recover',
    };
  }

  const castEndTick = action.startedTick + skill.castTicks + (action.castPushbackTotal ?? 0);

  // Persistent indefinite channel or finite aura channel (e.g. Kurumi Aegis Bulwark)
  if (skill.channelTicks === null || skill.kind === 'aegis') {
    const channelEnd = skill.channelTicks === null ? null : castEndTick + skill.channelTicks;
    const remTicks = channelEnd === null ? null : Math.max(0, channelEnd - currentTick);
    return {
      phase: action.phase,
      castEndTick,
      channelEndTick: channelEnd,
      recoveryEndTick: channelEnd,
      nextImpactTick: null,
      remainingImpactTicks: [],
      remainingImpactCount: 0,
      remainingLaunchTicks: [],
      inFlightCount: 0,
      visibleZoneEndTick: null,
      phaseRemainingTicks: remTicks,
      totalRemainingTicks: remTicks,
      isSweep: false,
      isIndefinite: skill.channelTicks === null,
      isRecovering: false,
    };
  }

  const channelEndTick = castEndTick + skill.channelTicks;
  const remainingLaunchTicks =
    action.phase === 'recover' || skill.kind === 'dash'
      ? []
      : skill.pulseTicks
          .map((p) => castEndTick + p)
          .slice(action.pulsesCompleted)
          .filter((t) => t > currentTick);

  const deliveryImpactTicks =
    actionRows !== null
      ? actionRows
          .map((d) => d.impactTick)
          .filter((t) => t > currentTick)
          .sort((a, b) => a - b)
      : null;

  if (action.phase === 'recover') {
    const phaseRem =
      action.remainingTicks !== null
        ? Math.max(0, action.remainingTicks)
        : Math.max(0, skill.recoverTicks - action.elapsedTicks);
    const recoveryEndTick = action.phaseStartedTick + skill.recoverTicks;
    const remImpacts = deliveryImpactTicks ?? [];
    return {
      phase: 'recover',
      castEndTick,
      channelEndTick,
      recoveryEndTick,
      nextImpactTick: remImpacts.length > 0 ? remImpacts[0] : null,
      remainingImpactTicks: remImpacts,
      remainingImpactCount: remImpacts.length,
      remainingLaunchTicks: [],
      inFlightCount,
      visibleZoneEndTick,
      phaseRemainingTicks: phaseRem,
      totalRemainingTicks: Math.max(0, recoveryEndTick - currentTick),
      isSweep: false,
      isIndefinite: false,
      isRecovering: true,
    };
  }

  const recoveryEndTick = channelEndTick + skill.recoverTicks;
  const phaseRemainingTicks =
    action.phase === 'cast'
      ? Math.max(0, castEndTick - currentTick)
      : Math.max(0, channelEndTick - currentTick);
  const totalRemainingTicks = Math.max(0, recoveryEndTick - currentTick);

  // Dashes perform sweep contact checks on ticks C+1 .. C+channelTicks inclusive,
  // even after displacement stops (dashStopped=true tests startPos -> startPos excluding hitIds).
  if (skill.kind === 'dash') {
    const sweepTicks: number[] = [];
    for (let t = castEndTick + 1; t <= channelEndTick; t++) {
      if (t > currentTick) sweepTicks.push(t);
    }
    const remImpacts = deliveryImpactTicks ?? sweepTicks;
    return {
      phase: action.phase,
      castEndTick,
      channelEndTick,
      recoveryEndTick,
      nextImpactTick: remImpacts.length > 0 ? remImpacts[0] : null,
      remainingImpactTicks: remImpacts,
      remainingImpactCount: remImpacts.length,
      remainingLaunchTicks: [],
      inFlightCount: 0,
      visibleZoneEndTick: null,
      phaseRemainingTicks,
      totalRemainingTicks,
      isSweep: true,
      isIndefinite: false,
      isRecovering: false,
      dashStopped: Boolean(action.dashStopped),
    };
  }

  // Fallback when deliveries are not supplied: estimate using travelTicks for zones or release ticks
  const fallbackImpactTicks = remainingLaunchTicks.map((lt) => {
    const del = skill.delivery;
    if (del.type === 'swing' || del.type === 'lunge' || del.type === 'wave') {
      return lt + del.travelTicks;
    }
    return lt + 1;
  });
  const remainingImpactTicks = deliveryImpactTicks ?? fallbackImpactTicks;

  return {
    phase: action.phase,
    castEndTick,
    channelEndTick,
    recoveryEndTick,
    nextImpactTick: remainingImpactTicks.length > 0 ? remainingImpactTicks[0] : null,
    remainingImpactTicks,
    remainingImpactCount: remainingImpactTicks.length,
    remainingLaunchTicks,
    inFlightCount,
    visibleZoneEndTick,
    phaseRemainingTicks,
    totalRemainingTicks,
    isSweep: false,
    isIndefinite: false,
    isRecovering: false,
  };
}

/**
 * Format an absolute simulation boundary, e.g. `T=28`.
 */
export function formatTickBoundary(tick: number): string {
  return `T=${Math.max(0, Math.trunc(tick))}`;
}

/**
 * Format a tick duration, e.g. `10t`.
 */
export function formatTickDuration(ticks: number): string {
  return `${Math.max(0, Math.trunc(ticks))}t`;
}

/**
 * Format simulation seconds (`d / 10`), always 1 decimal, e.g. `1.0 sim s`.
 */
export function formatSimSeconds(ticks: number): string {
  const d = Math.max(0, Math.trunc(ticks));
  const whole = Math.floor(d / 10);
  const tenths = d % 10;
  return `${whole}.${tenths} sim s`;
}

/**
 * Compute exact unpaused real seconds numeric string (`d / (10 * speed)`),
 * using 1 decimal normally and 2–3 decimals when needed so 1t at 2× reads `0.05` and 1t at 4× reads `0.025`.
 */
export function formatRealSecondsNumber(ticks: number, speed: TimeSpeed): string {
  const d = Math.max(0, Math.trunc(ticks));
  // Multiply to integer thousandths of a second: d * 100 / speed
  // Since speed in {0.25, 0.5, 1, 2, 4}, multiplier in {400, 200, 100, 50, 25} is exact integer!
  const mult = speed === 0.25 ? 400 : speed === 0.5 ? 200 : speed === 1 ? 100 : speed === 2 ? 50 : 25;
  const thousandths = d * mult;
  const whole = Math.floor(thousandths / 1000);
  const rem = thousandths % 1000;
  if (rem % 100 === 0) {
    return `${whole}.${Math.floor(rem / 100)}`;
  }
  if (rem % 10 === 0) {
    return `${whole}.${String(Math.floor(rem / 10)).padStart(2, '0')}`;
  }
  return `${whole}.${String(rem).padStart(3, '0')}`;
}

/**
 * Format real seconds without `@speed×` suffix, e.g. `4.0 real s` or `0.05 real s`.
 */
export function formatRealSeconds(ticks: number, speed: TimeSpeed): string {
  return `${formatRealSecondsNumber(ticks, speed)} real s`;
}

/**
 * Format real seconds with explicit speed suffix, e.g. `4.0 real s @0.25×`.
 */
export function formatRealSecondsAtSpeed(ticks: number, speed: TimeSpeed): string {
  return `${formatRealSecondsNumber(ticks, speed)} real s @${speed}×`;
}

/**
 * Format the persistent top-bar time-unit legend, e.g. `10t = 1.0 sim s = 4.0 real s @0.25×`.
 */
export function formatTimeLegend(speed: TimeSpeed): string {
  return `10t = 1.0 sim s = ${formatRealSecondsAtSpeed(10, speed)}`;
}

/**
 * Format a duration with tick, sim-second, and real-second equivalents.
 */
export function formatDurationParts(
  ticks: number,
  speed: TimeSpeed,
  includeSpeed = true
): string {
  const real = includeSpeed
    ? formatRealSecondsAtSpeed(ticks, speed)
    : formatRealSeconds(ticks, speed);
  return `${formatTickDuration(ticks)} · ${formatSimSeconds(ticks)} · ${real}`;
}

/**
 * Format remaining ticks until an absolute target tick (`max(0, targetTick - currentTick)`).
 */
export function formatRemainingUntil(
  targetTick: number,
  currentTick: number,
  speed: TimeSpeed,
  includeSpeed = false
): string {
  return formatDurationParts(Math.max(0, targetTick - currentTick), speed, includeSpeed);
}
