# BGM — Approved Tracks & Editable Prompts

Background music for **AEGIS LINE // SECTOR 07** is generated with
**Google Lyria via Gemini Create music**. The editable source of truth is
[`prompts.json`](./prompts.json) — edit a prompt there, regenerate, and swap
the deployed file. No code change is needed to change a track.

Reference / generation notes live in the companion repo:
<https://github.com/spotco/roblox_ads_analysis/tree/main/GoogleLyria>

## Deployed tracks

| Key | Deployed file | Source candidate | Loop | Duration | Vibe |
|---|---|---|---|---|---|
| `briefing` | `public/assets/audio/briefing.mp3` | `docs/audio_candidates/briefing_01_tokyo_tactical_ep.mp3` | yes | 196.584 s | Warm Rhodes-and-walking-bass Tokyo briefing groove at 108 BPM |
| `battle` | `public/assets/audio/battle.mp3` | `docs/audio_candidates/battle_02_jazzfusion_mecha.mp3` | yes | 207.264 s | Syncopated jazz-fusion slapping-bass groove with soaring synth lead |
| `victory` | `public/assets/audio/victory.mp3` | `docs/audio_candidates/victory_01_heroic_fanfare.mp3` | no | 60.024 s | Heroic brass/synth fanfare resolving into a pop-rock outro |

Playback is handled by `src/game/audio.ts` (`TacticalAudio.setMusicState()`):
`briefing` on the title/briefing screen, `battle` while a mission runs,
`victory` on mission clear, and `none` on defeat. Tracks crossfade
(~0.35 s) and are muffled through a low-pass filter during Tactical Pause.
`#btn-audio` (key `M`) mutes everything; `#btn-bgm` mutes BGM only.

## How to regenerate & swap a track

1. Edit `prompt_text` (and `vibe`) for the track in
   [`prompts.json`](./prompts.json). Keep `instrumental only` and, for
   `briefing`/`battle`, `loop-friendly` in the prompt.
2. Generate a new MP3 with **Google Lyria via Gemini Create music**
   (see the reference repo above).
3. Verify it locally, e.g.:
   `ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1 new.mp3`
   and update `duration_sec` in `prompts.json` to match.
4. Replace the deployed file **in place**, keeping the same filename:
   `cp new.mp3 public/assets/audio/battle.mp3` (or `briefing.mp3` /
   `victory.mp3`). Do not rename — `audio.ts` resolves these three fixed
   paths via `import.meta.env.BASE_URL`.
5. Rebuild and check: `npm run build` — `dist/assets/audio/` must contain
   **only** `battle.mp3`, `briefing.mp3`, `victory.mp3`.
6. Run `npx playwright test tests/tactical.spec.ts` to confirm nothing broke.

## Guardrails

- Only human-approved tracks go into `public/assets/audio/`. Unapproved
  candidates stay in `docs/audio_candidates/` (mirrored as
  `reference_candidates` in `prompts.json`) and must never be copied into
  `public/` or `dist/`.
- `docs/audio_candidates/` is kept locally for now; do not delete it until
  the supervisor says so.
- SFX: two cues (`pause_enter`, `explosion`) use compact Lyria-derived MP3
  slices in `public/assets/audio/sfx/`; all other cues are procedural Web
  Audio in `src/game/audio.ts`. See [`sfx_prompts.json`](./sfx_prompts.json)
  for slice metadata and [`sfx_lyria_eval.md`](./sfx_lyria_eval.md) for the
  candid Lyria-for-SFX evaluation (including the Gemini Carbon hang gotcha).
  Raw SFX sheets live locally in `docs/audio_sfx_raw/` (gitignored).
