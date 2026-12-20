# Lyria for SFX — Candid Evaluation (Task 3B)

**Verdict: Lyria is a music generator, not an SFX generator.** Of 14 candidate
cues, only **2** produced a crisp, isolated transient worth slicing
(`pause_enter`, `explosion` — 16.2 KB total). The other 12 keep their
procedural Web Audio synth in `src/game/audio.ts`. This is a *good* outcome:
the game ships with real sampled hits where they exist and clean synth
everywhere else, instead of musical loops masquerading as foley.

## Operational gotcha: Gemini Carbon hangs 'Create music' silently

- The mode picker defaulted to **'Gemini Carbon'**, which hung 'Create music'
  silently forever — no 'Generating your track' message, no error.
- Switching the mode picker to **'Auto'** fixed it immediately: a fresh track
  generated in **~32 s**.
- **Rule: always verify 'Open mode picker, currently Auto' before submitting.**
  The generation script (`/tmp/opencode/gen_sfx.py`) asserts this and refuses
  to proceed on Carbon.
- Caveat: Auto is not a guarantee. One UI-sheet attempt hung >120 s in Auto
  (still `generating=True` at 150 s) and succeeded on retry in 27 s; the
  single-hit probe hung >5 min in Auto and was abandoned. Poll up to 240 s,
  then retry once before giving up.

## What was generated (all Short / Instrumental, Auto mode)

| Raw sheet | Duration | Result |
|---|---|---|
| `weapons_sheet.mp3` | 60.48 s | One continuous musical loop. Only silence gaps: 8.90–10.70 s and 57.80–60.48 s. No isolated weapon hits. |
| `impacts_sheet.mp3` | 55.30 s | 7 discrete events separated by true silence — but most are sustained 60–80 Hz sub-bass tones (spectral flatness 0.001–0.01, tonal), not foley hits. |
| `ui_tactical_sheet.mp3` | 60.22 s | 7 discrete events separated by true silence — but most are sustained sub-bass drops or 3 s melodic sweeps, not UI beeps/chimes. |
| `stinger_ui_probe.mp3` | 55.22 s | Continuous jingle (probe only, not sliced). |
| `single_explosion_probe.mp3` | — | **Never generated**: hung >5 min in Auto. Lyria will not isolate a single cue on demand. |

Prompts explicitly demanded "NO music, NO rhythm bed, NO melody, isolated
crisp hits separated by 2 seconds of silence" — Lyria ignored the isolation
instruction in every case, and the weapons sheet ignored even the silence
instruction. The model composes *tracks*; it does not lay down foley sheets.

## Slices kept (2)

| Cue | Source slice | Duration | Bytes | Why it works |
|---|---|---|---|---|
| `pause_enter` | `ui_tactical_sheet.mp3` 8.00–8.40 s | 0.353 s | 5,756 | Silence → 40–80 Hz bass-drop, RMS −2.0 dB at 8.10 s decaying to −23 dB by 9.45 s. Clean transient + decay. |
| `explosion` | `impacts_sheet.mp3` 40.60–41.30 s | 0.700 s | 10,796 | 280 Hz build then 40–80 Hz detonation peaking 1.398 at 40.70 s. Sharpest sub-boom in the sheet. |

Both were trimmed of leading silence, given a 3 ms fade-in and 40–60 ms
fade-out, peak-normalized to 0.89, and encoded mono 48 kHz 112 kbps MP3.
Total `public/assets/audio/sfx/`: **16,552 bytes (16.2 KB)** — far under the
500 KB budget. Sampled cues route directly to `masterGain` (not through the
BGM low-pass filter, so they stay sharp during Tactical Pause), with
0.94–1.06 playbackRate jitter on `explosion` and per-cue throttling.

## Fallbacks kept (12) — and why

`ui_confirm`, `pause_exit`, `telegraph_alert`, `shot_autocannon`,
`shot_railgun`, `shot_mortar`, `shot_alien`, `ricochet`, `crit_hit`,
`core_shatter`, `dash`, `interrupt` — all procedural. Reasons, in short:
the weapons sheet has no isolated transients at all; the impacts/UI sheets
contain sustained tonal sub-bass or melodic sweeps (e.g. UI event 1 is a
3 s 2960→80 Hz sweep, event 7 a 3.3 s 880→240 Hz sting) rather than the
short crisp hits the cues need. Slicing those would have made the game
sound like it was playing music snippets, not SFX.

## Recommendation

Do not spend more Lyria generations on SFX sheets — the model structurally
produces loops, not isolated hits. If sampled SFX are wanted beyond these
two, use a dedicated SFX source (e.g. a foley library / freesound) and slice
with the same pipeline (`/tmp/opencode/slice.py` pattern). Lyria remains
excellent for BGM (see `prompts.json`).

Raw sheets are kept locally in `docs/audio_sfx_raw/` (gitignored, never
committed). Slice metadata: `docs/audio/sfx_prompts.json`.
