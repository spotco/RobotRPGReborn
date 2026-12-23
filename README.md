# RobotRPGReborn

**Live playtest build:** https://spotco.github.io/RobotRPGReborn/

RobotRPGReborn is an actively iterating browser-based real-time-with-pause tactical combat prototype built in **TypeScript**.

## What the Project Is

- **Deterministic Simulation Core (`src/combat/core/`):** Fixed-tick, continuous-space tactical combat engine driven by JSON configuration (`content/combat/`), with deterministic replay export and verification.
- **2D Top-Down Tactical Client (`src/combat/presentation/`):** Interactive HTML5 Canvas combat view with tactical pause, playback speed controls, autopause rules, live targeting/telegraph previews, and HUD inspection panels.
- **Headless Text-DSL & CLI (`src/combat/dsl/`, `src/combat/cli/`):** Scriptable text interface for running automated playtests, baseline comparisons, and bit-identical replay verification between headless Node runs and the browser client.

## How We've Iterated

Combat mechanics, units, skills, and encounter design are intentionally still evolving. Development has progressed in focused, test-verified iterations:

1. **Initial Prototype:** Early playable mecha combat vignette exploring real-time-with-pause telegraphs and squad control in the browser.
2. **Deterministic Core & Text-DSL (`v2` → `v3`):** Rebuilt the combat rules into a pure, deterministic continuous-space simulation separated from rendering, paired with a text-DSL/CLI and automated baseline + tactical route verification.
3. **Readability, Pacing & Verification (`v3.1`):** Added collision-checked canvas label placement, autopause triggers, smooth 60 FPS interpolated rendering, multi-speed playback (`0.25×`–`4×`), and browser-vs-Node replay parity E2E checks.
4. **Ongoing Design Iterations (Feature Branches):** Continuing to iterate on core combat feel, targeting/delivery models, movement behavior, roles, and allied AI through spec-driven branches tested against the DSL and Playwright suites.

## Local Development & Verification

```bash
npm install
npm run dev        # Start local dev server
npm run build      # Typecheck, build browser app, and bundle DSL CLI
npm run test:unit  # Run deterministic simulation & CLI unit tests
npm run test:e2e   # Run Playwright browser E2E & parity suite
```
