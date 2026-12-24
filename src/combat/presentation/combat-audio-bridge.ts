import { BattleResult, CombatEvent, Observation } from '../core';
import { MusicState, TacticalAudio } from '../../game/audio';

const SFX_STORAGE_KEY = 'robotrpg_sfx_enabled';
const BGM_STORAGE_KEY = 'robotrpg_bgm_enabled';

const DANGEROUS_ENEMY_SKILLS = new Set([
  'hound_dash',
  'sentinel_cleave',
  'sentinel_slam',
  'mortar_bomb',
  'mortar_triple',
]);

export interface AudioStateSnapshot {
  unlocked: boolean;
  sfxEnabled: boolean;
  bgmEnabled: boolean;
  paused: boolean;
  cueCounts: {
    total: number;
    shot: number;
    explosion: number;
    telegraph: number;
    ricochet: number;
    crit: number;
    interrupt: number;
    dash: number;
    order: number;
    pause: number;
  };
}

function readStoredBool(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === '0' || raw === 'false') return false;
    if (raw === '1' || raw === 'true') return true;
  } catch {
    // Ignore storage errors in sandboxed contexts
  }
  return fallback;
}

function writeStoredBool(key: string, value: boolean): void {
  try {
    window.localStorage.setItem(key, value ? '1' : '0');
  } catch {
    // Ignore storage errors
  }
}

export class CombatAudioBridge {
  private readonly audio = new TacticalAudio();
  private hasStartedBattle = false;
  private lastResult: BattleResult = 'running';
  private cueCounts = {
    total: 0,
    shot: 0,
    explosion: 0,
    telegraph: 0,
    ricochet: 0,
    crit: 0,
    interrupt: 0,
    dash: 0,
    order: 0,
    pause: 0,
  };

  constructor() {
    this.audio.setSfxEnabled(readStoredBool(SFX_STORAGE_KEY, true));
    this.audio.setBgmEnabled(readStoredBool(BGM_STORAGE_KEY, true));
    this.audio.setPausedMode(true);
    this.audio.setMusicState('briefing');
  }

  unlock(): void {
    this.audio.unlock();
  }

  isSfxEnabled(): boolean {
    return this.audio.isSfxEnabled;
  }

  isBgmEnabled(): boolean {
    return this.audio.isBgmEnabled;
  }

  setSfxEnabled(enabled: boolean): boolean {
    const next = this.audio.setSfxEnabled(enabled);
    writeStoredBool(SFX_STORAGE_KEY, next);
    return next;
  }

  setBgmEnabled(enabled: boolean): boolean {
    const next = this.audio.setBgmEnabled(enabled);
    writeStoredBool(BGM_STORAGE_KEY, next);
    return next;
  }

  toggleSfx(): boolean {
    return this.setSfxEnabled(!this.audio.isSfxEnabled);
  }

  toggleBgm(): boolean {
    return this.setBgmEnabled(!this.audio.isBgmEnabled);
  }

  getState(): AudioStateSnapshot {
    return {
      unlocked: this.audio.isUnlocked,
      sfxEnabled: this.audio.isSfxEnabled,
      bgmEnabled: this.audio.isBgmEnabled,
      paused: this.audio.isPausedMode,
      cueCounts: { ...this.cueCounts },
    };
  }

  onPauseStateChange(paused: boolean, playCue: boolean): void {
    this.audio.setPausedMode(paused);
    if (!paused && !this.hasStartedBattle && this.lastResult === 'running') {
      this.hasStartedBattle = true;
      this.audio.setMusicState('battle');
    }
    if (playCue) {
      this.audio.playPause(paused);
      this.cueCounts.pause += 1;
      this.cueCounts.total += 1;
    }
  }

  onManualOrderAccepted(): void {
    this.audio.playOrderConfirm();
    this.cueCounts.order += 1;
    this.cueCounts.total += 1;
  }

  onReset(): void {
    this.hasStartedBattle = false;
    this.lastResult = 'running';
    this.audio.setPausedMode(true);
    this.audio.setMusicState('briefing');
  }

  onReplayLoaded(obs: Observation): void {
    this.lastResult = obs.result;
    this.hasStartedBattle = obs.tick > 0;
    this.audio.setPausedMode(true);
    this.syncMusicForResult(obs.result, false);
  }

  private syncMusicForResult(result: BattleResult, playBattleIfRunning: boolean): void {
    let target: MusicState;
    if (result === 'victory') {
      target = 'victory';
    } else if (result === 'defeat' || result === 'timeout') {
      target = 'none';
    } else {
      target = this.hasStartedBattle || playBattleIfRunning ? 'battle' : 'briefing';
    }
    this.audio.setMusicState(target);
  }

  /**
   * Dispatch audio cues for fresh simulation events in increasing event-ID order.
   * Call with `silent = true` during replay reconstruction or bulk DSL fast-forward.
   */
  onEvents(events: ReadonlyArray<CombatEvent>, result: BattleResult, silent = false): void {
    if (!silent) {
      let playedShot = false;
      let playedExplosion = false;
      let playedTelegraph = false;
      let playedRicochet = false;
      let playedCrit = false;
      let playedInterrupt = false;
      let playedDash = false;

      for (const ev of events) {
        if (ev.type === 'skill_start' && ev.skillId) {
          if (DANGEROUS_ENEMY_SKILLS.has(ev.skillId) && !playedTelegraph) {
            this.audio.playTelegraphAlert();
            this.cueCounts.telegraph += 1;
            this.cueCounts.total += 1;
            playedTelegraph = true;
          }
          if ((ev.skillId === 'ren_dash_attack' || ev.skillId === 'hound_dash') && !playedDash) {
            this.audio.playDash();
            this.cueCounts.dash += 1;
            this.cueCounts.total += 1;
            playedDash = true;
          }
        } else if (ev.type === 'projectile_launch' && !playedShot) {
          if (ev.skillId === 'manami_ranged') {
            this.audio.playShot('railgun');
          } else if (
            ev.skillId === 'manami_barrage' ||
            ev.skillId === 'mortar_bomb' ||
            ev.skillId === 'mortar_triple'
          ) {
            this.audio.playShot('mortar');
          } else if (ev.actorId?.startsWith('enemy_')) {
            this.audio.playShot('alien');
          } else {
            this.audio.playShot('autocannon');
          }
          this.cueCounts.shot += 1;
          this.cueCounts.total += 1;
          playedShot = true;
        } else if (ev.type === 'aegis_block' && !playedRicochet) {
          this.audio.playRicochet();
          this.cueCounts.ricochet += 1;
          this.cueCounts.total += 1;
          playedRicochet = true;
        } else if (ev.type === 'break_start' && !playedCrit) {
          this.audio.playCrit(true);
          this.cueCounts.crit += 1;
          this.cueCounts.total += 1;
          playedCrit = true;
        } else if (ev.type === 'skill_interrupt' && !playedInterrupt) {
          this.audio.playInterrupt();
          this.cueCounts.interrupt += 1;
          this.cueCounts.total += 1;
          playedInterrupt = true;
        } else if (
          (ev.type === 'wall_slam' ||
            ev.type === 'obstacle_destroyed' ||
            ev.type === 'death' ||
            (ev.type === 'projectile_impact' &&
              (ev.skillId === 'manami_barrage' ||
                ev.skillId === 'mortar_bomb' ||
                ev.skillId === 'mortar_triple'))) &&
          !playedExplosion
        ) {
          this.audio.playExplosion();
          this.cueCounts.explosion += 1;
          this.cueCounts.total += 1;
          playedExplosion = true;
        }
      }
    }

    if (result !== this.lastResult) {
      this.lastResult = result;
      this.syncMusicForResult(result, false);
    }
  }

  dispose(): void {
    this.audio.dispose();
  }
}
