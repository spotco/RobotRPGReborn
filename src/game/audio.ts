/**
 * Web Audio engine: tactical SFX cues plus decoded MP3 background music
 * (briefing / battle / victory) routed through a lowpass BGM filter ->
 * BGM gain -> master gain. Tactical Pause muffles the BGM with a smooth
 * low-pass dip.
 *
 * SFX: two cues use compact Lyria-derived MP3 slices (pause_enter,
 * explosion) preloaded from assets/audio/sfx/ and routed directly to
 * masterGain (NOT through bgmFilter, so they stay sharp during Pause).
 * Every other cue — and any sampled cue whose buffer has not decoded —
 * falls back to the procedural Web Audio synth below. See
 * docs/audio/sfx_lyria_eval.md for why only two cues were sampled.
 */
export type MusicState = 'briefing' | 'battle' | 'victory' | 'none';

const TRACKS: Record<Exclude<MusicState, 'none'>, { file: string; loop: boolean }> = {
  briefing: { file: 'briefing.mp3', loop: true },
  battle: { file: 'battle.mp3', loop: true },
  victory: { file: 'victory.mp3', loop: false },
};

const CROSSFADE_SEC = 0.35;

/** Lyria-derived SFX slices in public/assets/audio/sfx/ (see docs/audio/sfx_prompts.json). */
const SFX_FILES = {
  pause_enter: 'pause_enter.mp3',
  explosion: 'explosion.mp3',
} as const;
type SfxCue = keyof typeof SFX_FILES;

/** Minimum gap between repeated plays of the same sampled cue (ms). */
const SFX_MIN_INTERVAL_MS: Record<SfxCue, number> = {
  pause_enter: 150,
  explosion: 120,
};
const BGM_BASE_GAIN = 0.22;
const BGM_PAUSED_GAIN = 0.15;
const BGM_OPEN_HZ = 19000;
const BGM_PAUSED_HZ = 700;
const BGM_FILTER_Q = 1.1;

export class TacticalAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private bgmFilter: BiquadFilterNode | null = null;
  private bgmGain: GainNode | null = null;
  private enabled = true;
  private bgmEnabled = true;
  private pausedMode = false;
  private disposed = false;

  private desiredState: MusicState = 'none';
  private currentState: MusicState = 'none';
  private bufferCache = new Map<Exclude<MusicState, 'none'>, AudioBuffer>();
  private loadingPromises = new Map<Exclude<MusicState, 'none'>, Promise<AudioBuffer | null>>();
  private sfxCache = new Map<SfxCue, AudioBuffer>();
  private sfxLoading = new Map<SfxCue, Promise<AudioBuffer | null>>();
  private sfxLastPlayedAt = new Map<SfxCue, number>();
  private activeSource: AudioBufferSourceNode | null = null;
  private activeGain: GainNode | null = null;

  public unlock(): void {
    if (this.disposed) return;
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined);
      // A track requested before unlock/decode finishes starts as soon as
      // the context is running and the buffer is ready.
      if (this.ctx.state === 'running') void this.tryPlayDesired();
      return;
    }
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    this.ctx = new AudioCtx();

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = 0.42;
    this.masterGain.connect(this.ctx.destination);

    this.sfxGain = this.ctx.createGain();
    this.sfxGain.gain.value = this.enabled ? 1 : 0;
    this.sfxGain.connect(this.masterGain);

    this.bgmFilter = this.ctx.createBiquadFilter();
    this.bgmFilter.type = 'lowpass';
    this.bgmFilter.frequency.value = this.pausedMode ? BGM_PAUSED_HZ : BGM_OPEN_HZ;
    this.bgmFilter.Q.value = BGM_FILTER_Q;

    this.bgmGain = this.ctx.createGain();
    this.bgmGain.gain.value = this.bgmEnabled ? (this.pausedMode ? BGM_PAUSED_GAIN : BGM_BASE_GAIN) : 0;
    this.bgmFilter.connect(this.bgmGain);
    this.bgmGain.connect(this.masterGain);

    void this.tryPlayDesired();
    void this.preloadSfx();
  }

  /** Preload all sampled SFX buffers (fire-and-forget; failures are silent). */
  private async preloadSfx(): Promise<void> {
    for (const cue of Object.keys(SFX_FILES) as SfxCue[]) {
      await this.loadSfxBuffer(cue);
    }
  }

  private loadSfxBuffer(cue: SfxCue): Promise<AudioBuffer | null> {
    const cached = this.sfxCache.get(cue);
    if (cached) return Promise.resolve(cached);
    const inFlight = this.sfxLoading.get(cue);
    if (inFlight) return inFlight;
    const promise = (async (): Promise<AudioBuffer | null> => {
      try {
        if (!this.ctx) return null;
        const url = `${import.meta.env.BASE_URL}assets/audio/sfx/${SFX_FILES[cue]}`;
        const response = await fetch(url);
        if (!response.ok) return null;
        const buffer = await this.ctx.decodeAudioData(await response.arrayBuffer());
        this.sfxCache.set(cue, buffer);
        return buffer;
      } catch {
        // Missing/corrupt SFX: keep the procedural fallback, never throw.
        return null;
      } finally {
        this.sfxLoading.delete(cue);
      }
    })();
    this.sfxLoading.set(cue, promise);
    return promise;
  }

  /**
   * Play a sampled SFX buffer directly to masterGain. Returns true if a
   * sample played; false (caller falls back to procedural synth) when the
   * buffer is not decoded yet or the cue is throttled. `jitter` applies a
   * subtle 0.94–1.06 playbackRate wobble for repeated shot/ricochet-style
   * cues; `gain` is the per-cue mix level.
   */
  private playSfxBuffer(cue: SfxCue, gain: number, jitter = false): boolean {
    if (!this.ctx || !this.sfxGain || !this.enabled) return false;
    const buffer = this.sfxCache.get(cue);
    if (!buffer) {
      void this.loadSfxBuffer(cue); // warm the cache for next time
      return false;
    }
    const nowMs = performance.now();
    const last = this.sfxLastPlayedAt.get(cue);
    if (last !== undefined && nowMs - last < SFX_MIN_INTERVAL_MS[cue]) return false;
    this.sfxLastPlayedAt.set(cue, nowMs);
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    if (jitter) source.playbackRate.value = 0.94 + Math.random() * 0.12;
    const g = this.ctx.createGain();
    g.gain.value = gain;
    source.connect(g);
    g.connect(this.sfxGain);
    source.start();
    return true;
  }

  public setSfxEnabled(enabled: boolean): boolean {
    this.enabled = enabled;
    if (this.sfxGain && this.ctx) {
      this.sfxGain.gain.setTargetAtTime(this.enabled ? 1 : 0, this.ctx.currentTime, 0.04);
    }
    return this.enabled;
  }

  public setBgmEnabled(enabled: boolean): boolean {
    this.bgmEnabled = enabled;
    if (this.bgmGain && this.ctx) {
      this.bgmGain.gain.setTargetAtTime(
        this.bgmEnabled ? (this.pausedMode ? BGM_PAUSED_GAIN : BGM_BASE_GAIN) : 0,
        this.ctx.currentTime,
        0.04
      );
    }
    return this.bgmEnabled;
  }

  public toggle(): boolean {
    return this.setSfxEnabled(!this.enabled);
  }

  /** BGM-only mute (independent of SFX). Returns the new BGM-enabled state. */
  public toggleBgm(): boolean {
    return this.setBgmEnabled(!this.bgmEnabled);
  }

  public get isSfxEnabled(): boolean {
    return this.enabled;
  }

  public get isBgmEnabled(): boolean {
    return this.bgmEnabled;
  }

  public get isUnlocked(): boolean {
    return this.ctx !== null && this.ctx.state === 'running';
  }

  public get isPausedMode(): boolean {
    return this.pausedMode;
  }

  public setPausedMode(paused: boolean): void {
    this.pausedMode = paused;
    if (!this.ctx || !this.bgmFilter || !this.bgmGain) return;
    const now = this.ctx.currentTime;
    this.bgmFilter.frequency.setTargetAtTime(paused ? BGM_PAUSED_HZ : BGM_OPEN_HZ, now, 0.12);
    this.bgmFilter.Q.setTargetAtTime(BGM_FILTER_Q, now, 0.12);
    this.bgmGain.gain.setTargetAtTime(
      this.bgmEnabled ? (paused ? BGM_PAUSED_GAIN : BGM_BASE_GAIN) : 0,
      now,
      0.12
    );
  }

  /**
   * Request a BGM track. Safe to call before unlock()/decode: the request
   * is remembered and played automatically once the context is running
   * and the buffer has decoded. Never throws / rejects unhandled.
   */
  public setMusicState(state: MusicState): void {
    if (this.disposed) return;
    this.desiredState = state;
    void this.tryPlayDesired();
  }

  private async tryPlayDesired(): Promise<void> {
    if (this.disposed || !this.ctx || !this.bgmFilter || this.ctx.state !== 'running') return;
    const state = this.desiredState;
    if (state === 'none') {
      if (this.currentState !== 'none') this.stopCurrentSource();
      this.currentState = 'none';
      return;
    }
    if (this.currentState === state && this.activeSource) return;
    const buffer = await this.loadBuffer(state);
    if (!buffer) return; // Missing/corrupt track: stay silent, never throw.
    // A newer request may have superseded this one while decoding.
    if (this.disposed || this.desiredState !== state || !this.ctx || !this.bgmFilter) return;
    if (this.currentState === state && this.activeSource) return;
    this.startTrack(state, buffer);
  }

  private loadBuffer(state: Exclude<MusicState, 'none'>): Promise<AudioBuffer | null> {
    const cached = this.bufferCache.get(state);
    if (cached) return Promise.resolve(cached);
    const inFlight = this.loadingPromises.get(state);
    if (inFlight) return inFlight;
    const promise = (async (): Promise<AudioBuffer | null> => {
      try {
        if (!this.ctx) return null;
        const url = `${import.meta.env.BASE_URL}assets/audio/${TRACKS[state].file}`;
        const response = await fetch(url);
        if (!response.ok) return null;
        const arrayBuffer = await response.arrayBuffer();
        const buffer = await this.ctx.decodeAudioData(arrayBuffer);
        this.bufferCache.set(state, buffer);
        return buffer;
      } catch {
        // Missing/corrupt track: stay silent rather than crash the game.
        return null;
      } finally {
        this.loadingPromises.delete(state);
      }
    })();
    this.loadingPromises.set(state, promise);
    return promise;
  }

  private startTrack(state: Exclude<MusicState, 'none'>, buffer: AudioBuffer): void {
    if (!this.ctx || !this.bgmFilter) return;
    const now = this.ctx.currentTime;
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = TRACKS[state].loop;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(1, now + CROSSFADE_SEC);
    source.connect(gain);
    gain.connect(this.bgmFilter);
    // Fade the outgoing track out over the same window, then stop it.
    const previous = this.activeSource;
    const previousGain = this.activeGain;
    this.activeSource = source;
    this.activeGain = gain;
    this.currentState = state;
    if (previous && previousGain) {
      previousGain.gain.cancelScheduledValues(now);
      previousGain.gain.setValueAtTime(Math.max(previousGain.gain.value, 0.001), now);
      previousGain.gain.exponentialRampToValueAtTime(0.001, now + CROSSFADE_SEC);
      try {
        previous.stop(now + CROSSFADE_SEC + 0.05);
      } catch {
        /* already stopped */
      }
      previous.onended = () => {
        try {
          previous.disconnect();
        } catch {
          /* already disconnected */
        }
        previousGain.disconnect();
      };
    }
    source.onended = () => {
      // Non-looping tracks (victory) end naturally; drop the reference so a
      // later setMusicState() can replay them. Loopers never fire this.
      if (this.activeSource === source) {
        this.activeSource = null;
        this.activeGain = null;
        this.currentState = 'none';
      }
      try {
        source.disconnect();
      } catch {
        /* already disconnected */
      }
      gain.disconnect();
    };
    source.start(now);
  }

  private stopCurrentSource(): void {
    const source = this.activeSource;
    const gain = this.activeGain;
    this.activeSource = null;
    this.activeGain = null;
    if (!source || !gain || !this.ctx) return;
    const now = this.ctx.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(Math.max(gain.gain.value, 0.001), now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + CROSSFADE_SEC);
    try {
      source.stop(now + CROSSFADE_SEC + 0.05);
    } catch {
      /* already stopped */
    }
    source.onended = () => {
      try {
        source.disconnect();
      } catch {
        /* already disconnected */
      }
      gain.disconnect();
    };
  }

  public playPause(enteringPause: boolean): void {
    if (!this.ctx || !this.sfxGain || !this.enabled) return;
    // Sampled bass-drop for entering Pause; resume stays procedural
    // (no crisp Lyria slice for a rising sweep — see sfx_lyria_eval.md).
    if (enteringPause && this.playSfxBuffer('pause_enter', 0.55)) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(enteringPause ? 540 : 210, now);
    osc.frequency.exponentialRampToValueAtTime(enteringPause ? 120 : 660, now + 0.18);
    g.gain.setValueAtTime(0.28, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.22);
  }

  public playOrderConfirm(): void {
    if (!this.ctx || !this.sfxGain || !this.enabled) return;
    const now = this.ctx.currentTime;
    [680, 1020].forEach((freq, i) => {
      if (!this.ctx || !this.sfxGain) return;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + i * 0.04);
      g.gain.setValueAtTime(0.16, now + i * 0.04);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.04 + 0.08);
      osc.connect(g);
      g.connect(this.sfxGain);
      osc.start(now + i * 0.04);
      osc.stop(now + i * 0.04 + 0.09);
    });
  }

  public playTelegraphAlert(): void {
    if (!this.ctx || !this.sfxGain || !this.enabled) return;
    const now = this.ctx.currentTime;
    [760, 580].forEach((freq, i) => {
      if (!this.ctx || !this.sfxGain) return;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, now + i * 0.08);
      g.gain.setValueAtTime(0.14, now + i * 0.08);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.08 + 0.09);
      osc.connect(g);
      g.connect(this.sfxGain);
      osc.start(now + i * 0.08);
      osc.stop(now + i * 0.08 + 0.1);
    });
  }

  public playShot(kind: 'autocannon' | 'railgun' | 'mortar' | 'alien'): void {
    if (!this.ctx || !this.sfxGain || !this.enabled) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    if (kind === 'autocannon') {
      osc.type = 'square';
      osc.frequency.setValueAtTime(240 + Math.random() * 45, now);
      osc.frequency.exponentialRampToValueAtTime(75, now + 0.06);
      g.gain.setValueAtTime(0.11, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
    } else if (kind === 'railgun') {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(980, now);
      osc.frequency.exponentialRampToValueAtTime(105, now + 0.22);
      g.gain.setValueAtTime(0.24, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    } else if (kind === 'mortar') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(280, now);
      osc.frequency.exponentialRampToValueAtTime(590, now + 0.15);
      g.gain.setValueAtTime(0.16, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.17);
    } else {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(420, now);
      osc.frequency.exponentialRampToValueAtTime(150, now + 0.12);
      g.gain.setValueAtTime(0.1, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    }
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.25);
  }

  public playRicochet(): void {
    if (!this.ctx || !this.sfxGain || !this.enabled) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1750, now);
    osc.frequency.exponentialRampToValueAtTime(920, now + 0.11);
    g.gain.setValueAtTime(0.18, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.13);
  }

  public playCrit(shatter: boolean): void {
    if (!this.ctx || !this.sfxGain || !this.enabled) return;
    const now = this.ctx.currentTime;
    const notes = shatter ? [523.25, 783.99, 1046.5, 1567.98] : [880, 1320];
    notes.forEach((freq, i) => {
      if (!this.ctx || !this.sfxGain) return;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = shatter ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, now + i * 0.035);
      g.gain.setValueAtTime(shatter ? 0.25 : 0.2, now + i * 0.035);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.035 + (shatter ? 0.22 : 0.14));
      osc.connect(g);
      g.connect(this.sfxGain);
      osc.start(now + i * 0.035);
      osc.stop(now + i * 0.035 + 0.24);
    });
  }

  public playInterrupt(): void {
    this.playCrit(true);
  }

  public playDash(): void {
    if (!this.ctx || !this.sfxGain || !this.enabled) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(180, now);
    osc.frequency.exponentialRampToValueAtTime(760, now + 0.18);
    g.gain.setValueAtTime(0.22, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.22);
  }

  public playExplosion(): void {
    if (!this.ctx || !this.sfxGain || !this.enabled) return;
    if (this.playSfxBuffer('explosion', 0.8, true)) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(135, now);
    osc.frequency.exponentialRampToValueAtTime(26, now + 0.42);
    g.gain.setValueAtTime(0.35, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.48);
  }

  public dispose(): void {
    this.disposed = true;
    this.desiredState = 'none';
    this.currentState = 'none';
    const source = this.activeSource;
    const gain = this.activeGain;
    this.activeSource = null;
    this.activeGain = null;
    if (source) {
      try {
        source.stop();
      } catch {
        /* already stopped */
      }
      try {
        source.disconnect();
      } catch {
        /* already disconnected */
      }
    }
    if (gain) {
      try {
        gain.disconnect();
      } catch {
        /* already disconnected */
      }
    }
    this.bufferCache.clear();
    this.loadingPromises.clear();
    this.sfxCache.clear();
    this.sfxLoading.clear();
    this.sfxLastPlayedAt.clear();
    if (this.ctx) {
      void this.ctx.close().catch(() => undefined);
      this.ctx = null;
    }
  }
}
