# RobotRPGReborn

A browser-based real-time-with-pause (RTwP) tactical mecha combat prototype built with TypeScript, Three.js, Canvas2D, and Vite.

## Overview

RobotRPGReborn pairs a **3D daytime Tokyo mecha renderer** with a **shared deterministic tactical combat simulation engine** (`10 Hz` integer-millimeter backend) and a live-toggleable **2D top-down tactical renderer** for debugging, replay verification, and visual inspection:

- **Shared Authoritative Backend:** Both 3D and 2D modes drive from the exact same `CombatEngine`, `DslController`, `PlaybackClock`, and `BrowserAutopauseEvaluator` — switching views (`3D | 2D` or `V` key, or `?view=2d` / `?view=3d`) preserves the live encounter, tick, queues, targeting previews, and replay history seamlessly.
- **Dual 3D Camera:** Unpaused combat uses an angled 3D perspective camera showcasing the Tokyo battlefield and mecha silhouettes; pausing transitions smoothly into a 90° orthographic top-down tactical overview with full information density.
- **Deterministic Simulation & DSL Tooling:** Headless CLI execution, deterministic replays, automated baseline/tactical scenario certification, unit tests, and Playwright E2E checks.

## Local Development & Verification

```bash
npm install
npm run dev          # Launch local dev server (defaults to 3D mode; ?view=2d for 2D mode)
npm run build        # Strict TypeScript check + production bundle + headless DSL CLI
npm run test:unit    # Run deterministic backend unit test suite
npm run test:e2e     # Run Playwright browser E2E suites (2D, 3D, and unified switching)
```
