export type PlaybackSpeed = 0.25 | 0.5 | 1 | 2 | 4;

export const PLAYBACK_SPEEDS: readonly PlaybackSpeed[] = Object.freeze([0.25, 0.5, 1, 2, 4]);
export const DEFAULT_PLAYBACK_SPEED: PlaybackSpeed = 1;
export const MAX_STEPS_PER_FRAME = 5;

export function isValidPlaybackSpeed(value: unknown): value is PlaybackSpeed {
  return value === 0.25 || value === 0.5 || value === 1 || value === 2 || value === 4;
}

export function stepIntervalMsForSpeed(speed: PlaybackSpeed): number {
  return 100 / speed;
}

export interface FrameAdvanceResult {
  steps: number;
  cameraDtMs: number;
  stoppedByCallback: boolean;
}

/**
 * Pure monotonic browser playback clock (§2.1).
 * Keeps integer 100ms simulation ticks while pacing wall-clock intervals at `100 / speed` ms.
 */
export class PlaybackClock {
  private speed: PlaybackSpeed = DEFAULT_PLAYBACK_SPEED;
  private paused = true;
  private accumulatorMs = 0;
  private lastFrameMs: number | null = null;

  getSpeed(): PlaybackSpeed {
    return this.speed;
  }

  getStepIntervalMs(): number {
    return stepIntervalMsForSpeed(this.speed);
  }

  isPaused(): boolean {
    return this.paused;
  }

  getAccumulatorMs(): number {
    return this.accumulatorMs;
  }

  /**
   * Optional fractional progress toward the next simulation boundary, capped strictly below 1.
   */
  getSubTickFraction(): number {
    if (this.paused) return 0;
    const interval = this.getStepIntervalMs();
    return Math.min(0.9999, Math.max(0, this.accumulatorMs / interval));
  }

  /**
   * Update playback speed between frames (§2.1):
   * credits visible running time up to `nowMs` at the old rate, scales accrued credit
   * by `newInterval / oldInterval`, rebases `lastFrameMs`, and NEVER steps inside the setter.
   */
  setSpeed(nextSpeed: unknown, nowMs: number, visible: boolean, running: boolean): void {
    if (!isValidPlaybackSpeed(nextSpeed)) {
      throw new RangeError(
        `Invalid playback speed: ${String(nextSpeed)}. Expected one of 0.25, 0.5, 1, 2, 4.`
      );
    }
    const oldInterval = stepIntervalMsForSpeed(this.speed);
    const newInterval = stepIntervalMsForSpeed(nextSpeed);

    if (!this.paused && visible && running && this.lastFrameMs !== null) {
      const dtMs = Math.max(0, nowMs - this.lastFrameMs);
      this.accumulatorMs += dtMs;
    }

    if (nextSpeed !== this.speed) {
      this.accumulatorMs = this.accumulatorMs * (newInterval / oldInterval);
      this.speed = nextSpeed;
    }
    this.lastFrameMs = nowMs;
  }

  /**
   * Step slower (-1) or faster (+1), clamped without wrapping.
   */
  stepSpeed(delta: -1 | 1, nowMs: number, visible: boolean, running: boolean): PlaybackSpeed {
    const idx = PLAYBACK_SPEEDS.indexOf(this.speed);
    const nextIdx = Math.max(0, Math.min(PLAYBACK_SPEEDS.length - 1, idx + delta));
    const nextSpeed = PLAYBACK_SPEEDS[nextIdx];
    this.setSpeed(nextSpeed, nowMs, visible, running);
    return this.speed;
  }

  /**
   * Pause playback, clear accrued time, and rebase timestamp.
   */
  pause(nowMs: number): void {
    this.paused = true;
    this.accumulatorMs = 0;
    this.lastFrameMs = nowMs;
  }

  /**
   * Resume playback only if battle is running and visible.
   * Redundant resume while already running is a no-op so accumulated frame time is preserved.
   */
  resume(nowMs: number, running: boolean, visible = true): boolean {
    if (!running) {
      this.pause(nowMs);
      return false;
    }
    if (!visible) {
      return false;
    }
    if (!this.paused) {
      return false;
    }
    this.paused = false;
    this.accumulatorMs = 0;
    this.lastFrameMs = nowMs;
    return true;
  }

  /**
   * Clear accumulated credit and rebase timestamp without altering pause state.
   */
  rebase(nowMs: number): void {
    this.accumulatorMs = 0;
    this.lastFrameMs = nowMs;
  }

  /**
   * Advance one animation frame using monotonic `nowMs`.
   * Executes at most 5 simulation ticks per frame and carries excess visible time.
   * Stops immediately and clears accumulator if `onStep()` returns `true` (terminal or autopause).
   */
  advanceFrame(
    nowMs: number,
    visible: boolean,
    running: boolean,
    onStep: () => boolean
  ): FrameAdvanceResult {
    if (this.lastFrameMs === null) {
      this.lastFrameMs = nowMs;
    }
    const dtMs = Math.max(0, nowMs - this.lastFrameMs);
    this.lastFrameMs = nowMs;
    const cameraDtMs = Math.min(250, dtMs);

    if (this.paused || !visible || !running) {
      return { steps: 0, cameraDtMs, stoppedByCallback: false };
    }

    this.accumulatorMs += dtMs;
    const interval = this.getStepIntervalMs();
    let steps = 0;
    let stoppedByCallback = false;

    while (this.accumulatorMs >= interval && steps < MAX_STEPS_PER_FRAME) {
      this.accumulatorMs -= interval;
      steps++;
      const shouldStop = onStep();
      if (shouldStop) {
        this.accumulatorMs = 0;
        this.paused = true;
        stoppedByCallback = true;
        break;
      }
    }

    return { steps, cameraDtMs, stoppedByCallback };
  }
}
