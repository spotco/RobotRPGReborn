import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { expect, Page, test } from '@playwright/test';
import { createCombat } from '../src/combat/core';
import type { ScenarioConfig, TuningConfig } from '../src/combat/core';

const ROOT = process.cwd();
const SCREENSHOT_DIR = path.join(ROOT, 'tmp', 'screenshots');
const V5_DIR = path.join(ROOT, 'artifacts', 'combat-v5');
const INTEGRATION_2D_DIR = path.join(ROOT, 'tmp', 'integration', '2d');
const V5_SCREENSHOT_DIR = path.join(INTEGRATION_2D_DIR, 'screenshots');
const V5_LAYOUT_SNAPSHOTS_PATH = path.join(INTEGRATION_2D_DIR, 'layout-snapshots.json');

function recordLayoutSnapshot(name: string, snapshot: unknown) {
  fs.mkdirSync(INTEGRATION_2D_DIR, { recursive: true });
  let existing: Record<string, unknown> = {};
  if (fs.existsSync(V5_LAYOUT_SNAPSHOTS_PATH)) {
    try {
      existing = JSON.parse(fs.readFileSync(V5_LAYOUT_SNAPSHOTS_PATH, 'utf8'));
    } catch {
      existing = {};
    }
  }
  existing[name] = snapshot;
  fs.writeFileSync(V5_LAYOUT_SNAPSHOTS_PATH, JSON.stringify(existing, null, 2) + '\n');
}
const REPLAY_A_PATH = path.join(V5_DIR, 'tactical-a.replay.json');
const REPLAY_B_PATH = path.join(V5_DIR, 'tactical-b.replay.json');
const REPLAY_C_PATH = path.join(V5_DIR, 'tactical-c.replay.json');
const REPLAY_D_PATH = path.join(V5_DIR, 'tactical-d.replay.json');
const REPLAY_E_PATH = path.join(V5_DIR, 'tactical-e-auto-assist.replay.json');
const DSL_A_PATH = path.join(V5_DIR, 'tactical-a.dsl');
const DSL_B_PATH = path.join(V5_DIR, 'tactical-b.dsl');
const DSL_C_PATH = path.join(V5_DIR, 'tactical-c.dsl');
const DSL_D_PATH = path.join(V5_DIR, 'tactical-d.dsl');
const DSL_E_PATH = path.join(V5_DIR, 'tactical-e-auto-assist.dsl');
const OWNER_REPLAY_PATH = path.join(ROOT, 'artifacts', 'combat-v3', 'owner-first-play.replay.json');
const V4_REPLAY_PATH = path.join(ROOT, 'artifacts', 'combat-v4', 'tactical-a.replay.json');

const REQUIRED_TEST_IDS = [
  'pause-toggle',
  'team-auto-toggle',
  'playback-speed-0.25',
  'playback-speed-0.5',
  'playback-speed-1',
  'playback-speed-2',
  'playback-speed-4',
  'autopause-settings',
  'flank-button',
  'controls-toggle',
  'action-monitor',
  'tab-inspect',
  'tab-hits',
  'squad-deck',
  'tactic-select-ally_ren',
  'tactic-select-ally_kurumi',
  'tactic-select-ally_manami',
  'tactic-select-ally_simone',
  'aegis-charges',
  'restart-btn',
  'objective-text',
];

const ALL_SKILLS: Array<[string, string, string]> = [
  ['ally_ren', 'Back Melee Attack', 'Dash Forward Attack'],
  ['ally_kurumi', 'Aegis Bulwark', 'Counter-Bash'],
  ['ally_manami', 'Single Target Ranged Attack', 'Arcing Area Barrage'],
  ['ally_simone', 'Heal Target', 'Increase Damage Taken'],
];

async function waitForBoot(page: Page) {
  await page.waitForFunction(
    () => Boolean((window as unknown as { __ROBOT_RPG__?: { version: string } }).__ROBOT_RPG__),
    undefined,
    { polling: 50 }
  );
}

async function installControlledClock(page: Page) {
  await page.addInitScript(() => {
    let fakeNow = 0;
    const rafCallbacks: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextId = 1;
    Object.defineProperty(performance, 'now', { value: () => fakeNow, configurable: true });
    window.requestAnimationFrame = (cb: FrameRequestCallback) => {
      const id = nextId++;
      rafCallbacks.push({ id, cb });
      return id;
    };
    window.cancelAnimationFrame = (id: number) => {
      const idx = rafCallbacks.findIndex((x) => x.id === id);
      if (idx >= 0) rafCallbacks.splice(idx, 1);
    };
    (window as any).__TEST_CLOCK__ = {
      getNow: () => fakeNow,
      pumpTo(targetMs: number, maxStepMs = 50) {
        while (fakeNow < targetMs) {
          fakeNow = Math.min(targetMs, fakeNow + maxStepMs);
          const batch = rafCallbacks.splice(0, rafCallbacks.length);
          for (const item of batch) item.cb(fakeNow);
        }
      },
      jumpTo(targetMs: number) {
        fakeNow = targetMs;
        const batch = rafCallbacks.splice(0, rafCallbacks.length);
        for (const item of batch) item.cb(fakeNow);
      },
      stepMs(ms: number) {
        fakeNow += ms;
        const batch = rafCallbacks.splice(0, rafCallbacks.length);
        for (const item of batch) item.cb(fakeNow);
      },
    };
  });
}

function parseDslSchedule(dslSource: string): Array<{ tick: number; commands: string[] }> {
  const lines = dslSource
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !l.startsWith('assert'));
  const byTick = new Map<number, string[]>();
  let t = 0;
  for (const line of lines) {
    if (line.startsWith('advance ')) {
      t += Number(line.slice(8).trim());
    } else {
      const list = byTick.get(t) ?? [];
      list.push(line);
      byTick.set(t, list);
    }
  }
  return Array.from(byTick.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([tick, commands]) => ({ tick, commands }));
}

function canonicalize(val: unknown): string {
  if (Array.isArray(val)) return `[${val.map(canonicalize).join(',')}]`;
  if (val && typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalize(obj[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(val);
}

async function assertHudIntegrity(
  page: Page,
  label: string,
  expectedMode?: 'aiming' | 'paused' | 'live'
) {
  const report = await page.evaluate(
    ({ testIds, expMode }) => {
      const doc = document.documentElement;
      const issues: string[] = [];
      if (doc.scrollWidth > doc.clientWidth + 1) {
        issues.push(`Horizontal overflow: scrollWidth=${doc.scrollWidth} > clientWidth=${doc.clientWidth}`);
      }
      if (doc.scrollHeight > doc.clientHeight + 1) {
        issues.push(`Vertical overflow: scrollHeight=${doc.scrollHeight} > clientHeight=${doc.clientHeight}`);
      }

      for (const id of testIds) {
        const el = document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
        if (!el) {
          issues.push(`Missing testid: ${id}`);
          continue;
        }
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) issues.push(`Hidden/zero testid: ${id}`);
        if (r.left < -1 || r.top < -1 || r.right > window.innerWidth + 1 || r.bottom > window.innerHeight + 1) {
          issues.push(`Clipped testid ${id}: ${JSON.stringify({ l: r.left, t: r.top, r: r.right, b: r.bottom })}`);
        }
      }

      const hitTestTestIds = [
        'flank-button',
        'pause-toggle',
        'team-auto-toggle',
        'autopause-settings',
        'tab-inspect',
        'tab-hits',
        'playback-speed-0.25',
        'playback-speed-0.5',
        'playback-speed-1',
        'playback-speed-2',
        'playback-speed-4',
      ];
      for (const id of hitTestTestIds) {
        const el = document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
        if (!el) continue;
        const r = el.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const hit = document.elementFromPoint(cx, cy);
        if (!hit || (hit !== el && !el.contains(hit))) {
          issues.push(
            `Control occluded at center (${cx.toFixed(0)},${cy.toFixed(0)}): ${id} covered by ${hit ? `${hit.tagName}#${hit.id}.${hit.className}` : 'null'}`
          );
        }
      }
      document.querySelectorAll<HTMLElement>('[data-enemy-monitor]').forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return;
        const cx = r.left + r.width / 2;
        const cy = r.top + Math.min(r.height / 2, 16);
        const hit = document.elementFromPoint(cx, cy);
        if (!hit || (hit !== el && !el.contains(hit))) {
          issues.push(
            `Enemy monitor row occluded: ${el.getAttribute('data-enemy-monitor')} covered by ${hit ? `${hit.tagName}#${hit.id}.${hit.className}` : 'null'}`
          );
        }
      });

      const noEllipsisSelectors = ['.skill-name', '.skill-meta', '.card-action', '.mon-loc', '.mon-skill-top span'];
      for (const sel of noEllipsisSelectors) {
        document.querySelectorAll<HTMLElement>(sel).forEach((el) => {
          const cs = getComputedStyle(el);
          if (cs.textOverflow === 'ellipsis') {
            issues.push(`Ellipsis used on ${sel}: "${el.textContent?.trim()}"`);
          }
        });
      }

      const monitor = document.getElementById('action-monitor');
      if (monitor) {
        const overflow = monitor.scrollHeight - monitor.clientHeight;
        if (overflow > 1) {
          issues.push(`Action Monitor outer overflow: ${overflow}px (scrollHeight=${monitor.scrollHeight} > clientHeight=${monitor.clientHeight})`);
        }
        const mr = monitor.getBoundingClientRect();
        monitor.querySelectorAll<HTMLElement>('[data-enemy-monitor]').forEach((item) => {
          const ir = item.getBoundingClientRect();
          if (ir.bottom > mr.bottom + 1) {
            issues.push(
              `Enemy monitor item clipped below #action-monitor: ${item.getAttribute('data-enemy-monitor')} (${ir.bottom.toFixed(1)} > ${mr.bottom.toFixed(1)})`
            );
          }
        });
      }

      const layoutFn = (window as unknown as { __ROBOT_RPG_LAYOUT__?: () => any }).__ROBOT_RPG_LAYOUT__;
      if (typeof layoutFn !== 'function') {
        issues.push('Missing window.__ROBOT_RPG_LAYOUT__ hook');
        return issues;
      }
      const layout = layoutFn();
      if (!layout) {
        issues.push('__ROBOT_RPG_LAYOUT__() returned null');
        return issues;
      }
      if (expMode && layout.mode !== expMode) {
        issues.push(`Expected layout mode "${expMode}", got "${layout.mode}"`);
      }

      const placed = layout.placed as Array<{
        kind: string;
        id: string;
        x: number;
        y: number;
        w: number;
        h: number;
        relaxedContour?: boolean;
      }>;
      const domEx = layout.domExclusions as Array<{ id: string; x: number; y: number; w: number; h: number }>;
      const disks = (layout.diskExclusions ?? []) as Array<{ x: number; y: number; r: number }>;
      const obsEx = (layout.obstacleExclusions ?? []) as Array<{ x: number; y: number; w: number; h: number }>;
      const contours = (layout.dangerContours ?? []) as Array<
        | { kind: 'circle'; cx: number; cy: number; r: number }
        | { kind: 'cone'; ox: number; oy: number; r: number; startAngle: number; endAngle: number }
        | { kind: 'capsule'; ax: number; ay: number; bx: number; by: number; r: number }
      >;
      const suppressed = (layout.suppressed ?? []) as Array<{ kind: string; id: string; reason: string }>;
      const overflowList = (layout.overflowList ?? []) as Array<{ kind: string; id: string; reason: string }>;

      const overlaps = (
        a: { x: number; y: number; w: number; h: number },
        b: { x: number; y: number; w: number; h: number },
        gap = 0
      ) => a.x < b.x + b.w + gap && a.x + a.w + gap > b.x && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y;

      const hitsDisk = (
        r: { x: number; y: number; w: number; h: number },
        c: { x: number; y: number; r: number }
      ) => {
        const cx = Math.max(r.x, Math.min(c.x, r.x + r.w));
        const cy = Math.max(r.y, Math.min(c.y, r.y + r.h));
        const dx = c.x - cx;
        const dy = c.y - cy;
        return dx * dx + dy * dy < (c.r - 0.5) * (c.r - 0.5);
      };

      const distSqPtRect = (px: number, py: number, r: { x: number; y: number; w: number; h: number }) => {
        const cx = Math.max(r.x, Math.min(px, r.x + r.w));
        const cy = Math.max(r.y, Math.min(py, r.y + r.h));
        return (px - cx) * (px - cx) + (py - cy) * (py - cy);
      };
      const maxDistSqPtRect = (px: number, py: number, r: { x: number; y: number; w: number; h: number }) => {
        const dx = Math.max(Math.abs(px - r.x), Math.abs(px - (r.x + r.w)));
        const dy = Math.max(Math.abs(py - r.y), Math.abs(py - (r.y + r.h)));
        return dx * dx + dy * dy;
      };
      const distSqPtSeg = (px: number, py: number, ax: number, ay: number, bx: number, by: number) => {
        const dx = bx - ax;
        const dy = by - ay;
        const l2 = dx * dx + dy * dy;
        if (l2 <= 1e-9) return (px - ax) * (px - ax) + (py - ay) * (py - ay);
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
        const cx = ax + t * dx;
        const cy = ay + t * dy;
        return (px - cx) * (px - cx) + (py - cy) * (py - cy);
      };
      const segHitsRect = (
        ax: number,
        ay: number,
        bx: number,
        by: number,
        r: { x: number; y: number; w: number; h: number },
        pad: number
      ) => {
        const minX = r.x - pad;
        const maxX = r.x + r.w + pad;
        const minY = r.y - pad;
        const maxY = r.y + r.h + pad;
        let t0 = 0;
        let t1 = 1;
        const dx = bx - ax;
        const dy = by - ay;
        if (Math.abs(dx) < 1e-9) {
          if (ax < minX || ax > maxX) return false;
        } else {
          const tx1 = (minX - ax) / dx;
          const tx2 = (maxX - ax) / dx;
          t0 = Math.max(t0, Math.min(tx1, tx2));
          t1 = Math.min(t1, Math.max(tx1, tx2));
          if (t0 > t1) return false;
        }
        if (Math.abs(dy) < 1e-9) {
          if (ay < minY || ay > maxY) return false;
        } else {
          const ty1 = (minY - ay) / dy;
          const ty2 = (maxY - ay) / dy;
          t0 = Math.max(t0, Math.min(ty1, ty2));
          t1 = Math.min(t1, Math.max(ty1, ty2));
          if (t0 > t1) return false;
        }
        return true;
      };
      const angleInArc = (ang: number, sA: number, eA: number) => {
        const twoPi = Math.PI * 2;
        const span = Math.min(twoPi, Math.max(0, eA - sA));
        const diff = (((ang - sA) % twoPi) + twoPi) % twoPi;
        return diff <= span + 1e-9;
      };
      const ptInRect = (px: number, py: number, r: { x: number; y: number; w: number; h: number }, pad: number) =>
        px >= r.x - pad && px <= r.x + r.w + pad && py >= r.y - pad && py <= r.y + r.h + pad;

      const hitsContour = (
        r: { x: number; y: number; w: number; h: number },
        c: (typeof contours)[number],
        pad = 3
      ) => {
        if (c.kind === 'circle') {
          const outer = c.r + pad;
          const inner = Math.max(0, c.r - pad);
          const minD2 = distSqPtRect(c.cx, c.cy, r);
          if (minD2 > outer * outer) return false;
          const maxD2 = maxDistSqPtRect(c.cx, c.cy, r);
          return maxD2 >= inner * inner;
        }
        if (c.kind === 'cone') {
          const x1 = c.ox + Math.cos(c.startAngle) * c.r;
          const y1 = c.oy + Math.sin(c.startAngle) * c.r;
          const x2 = c.ox + Math.cos(c.endAngle) * c.r;
          const y2 = c.oy + Math.sin(c.endAngle) * c.r;
          if (segHitsRect(c.ox, c.oy, x1, y1, r, pad)) return true;
          if (segHitsRect(c.ox, c.oy, x2, y2, r, pad)) return true;
          const outer = c.r + pad;
          const inner = Math.max(0, c.r - pad);
          const minD2 = distSqPtRect(c.ox, c.oy, r);
          if (minD2 > outer * outer) return false;
          const maxD2 = maxDistSqPtRect(c.ox, c.oy, r);
          if (maxD2 < inner * inner) return false;
          for (const ca of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
            if (angleInArc(ca, c.startAngle, c.endAngle)) {
              if (ptInRect(c.ox + Math.cos(ca) * c.r, c.oy + Math.sin(ca) * c.r, r, pad)) return true;
            }
          }
          const corners: Array<[number, number]> = [
            [r.x, r.y],
            [r.x + r.w, r.y],
            [r.x, r.y + r.h],
            [r.x + r.w, r.y + r.h],
          ];
          for (const [cx, cy] of corners) {
            const d = Math.hypot(cx - c.ox, cy - c.oy);
            if (d >= inner && d <= outer && angleInArc(Math.atan2(cy - c.oy, cx - c.ox), c.startAngle, c.endAngle)) {
              return true;
            }
          }
          const radii = inner > 0 ? [c.r, outer, inner] : [c.r, outer];
          for (const [ey, xMin, xMax] of [
            [r.y, r.x, r.x + r.w],
            [r.y + r.h, r.x, r.x + r.w],
          ]) {
            const dy = ey - c.oy;
            for (const rad of radii) {
              const disc = rad * rad - dy * dy;
              if (disc < 0) continue;
              const sq = Math.sqrt(disc);
              for (const ix of [c.ox - sq, c.ox + sq]) {
                if (ix >= xMin && ix <= xMax && angleInArc(Math.atan2(dy, ix - c.ox), c.startAngle, c.endAngle)) {
                  return true;
                }
              }
            }
          }
          for (const [ex, yMin, yMax] of [
            [r.x, r.y, r.y + r.h],
            [r.x + r.w, r.y, r.y + r.h],
          ]) {
            const dx = ex - c.ox;
            for (const rad of radii) {
              const disc = rad * rad - dx * dx;
              if (disc < 0) continue;
              const sq = Math.sqrt(disc);
              for (const iy of [c.oy - sq, c.oy + sq]) {
                if (iy >= yMin && iy <= yMax && angleInArc(Math.atan2(iy - c.oy, dx), c.startAngle, c.endAngle)) {
                  return true;
                }
              }
            }
          }
          return false;
        }
        // Capsule contour
        const outer = c.r + pad;
        const inner = Math.max(0, c.r - pad);
        const corners: Array<[number, number]> = [
          [r.x, r.y],
          [r.x + r.w, r.y],
          [r.x, r.y + r.h],
          [r.x + r.w, r.y + r.h],
        ];
        const minD2 = segHitsRect(c.ax, c.ay, c.bx, c.by, r, 0)
          ? 0
          : Math.min(
              distSqPtRect(c.ax, c.ay, r),
              distSqPtRect(c.bx, c.by, r),
              ...corners.map(([cx, cy]) => distSqPtSeg(cx, cy, c.ax, c.ay, c.bx, c.by))
            );
        if (minD2 > outer * outer) return false;
        const maxD2 = Math.max(...corners.map(([cx, cy]) => distSqPtSeg(cx, cy, c.ax, c.ay, c.bx, c.by)));
        return maxD2 >= inner * inner;
      };

      const isTaOrAim = (k: string) =>
        k === 'aim_tooltip' || k === 'enemy_telegraph' || k === 'ally_telegraph';

      for (let i = 0; i < placed.length; i++) {
        const a = placed[i];
        for (let j = i + 1; j < placed.length; j++) {
          const b = placed[j];
          const minGap =
            (a.kind === 'routine_float' && isTaOrAim(b.kind)) ||
            (b.kind === 'routine_float' && isTaOrAim(a.kind))
              ? 12 - 0.01
              : 4 - 0.01;
          if (overlaps(a, b, minGap)) {
            issues.push(`Canvas box clearance violated (${minGap.toFixed(0)}px): ${a.id} vs ${b.id}`);
          }
        }
        for (const d of domEx) {
          if (overlaps(a, d, 4 - 0.01)) {
            issues.push(`Canvas label violates 4px DOM gap vs ${d.id}: ${a.id}`);
          }
        }
        for (const disk of disks) {
          if (hitsDisk(a, disk)) {
            issues.push(`Canvas label overlaps disk exclusion: ${a.id}`);
          }
        }
        for (const ob of obsEx) {
          if (overlaps(a, ob, 4 - 0.01)) {
            issues.push(`Canvas label overlaps intact obstacle: ${a.id}`);
          }
        }
        for (const ct of contours) {
          if (hitsContour(a, ct, 3)) {
            issues.push(`Canvas label crosses danger/projected contour: ${a.id}`);
          }
        }
        if (a.relaxedContour) {
          issues.push(`Label illegally relaxed danger contour: ${a.id}`);
        }
      }

      if (overflowList.length > 0) {
        issues.push(`Unplaced overflow labels: ${overflowList.map((o) => o.id).join(', ')}`);
      }
      for (const s of suppressed) {
        if (s.kind !== 'routine_float' && s.kind !== 'aim_badge') {
          issues.push(`Non-routine label suppressed: ${s.kind}:${s.id} (${s.reason})`);
        }
      }

      return issues;
    },
    { testIds: REQUIRED_TEST_IDS, expMode: expectedMode }
  );

  expect(report, `HUD / Layout integrity failed at ${label}`).toEqual([]);
}

async function assertAllCardsAndSkillsVisible(page: Page) {
  for (const [id, qName, eName] of ALL_SKILLS) {
    await expect(page.getByTestId(`pilot-card-${id}`)).toBeVisible();
    const qBtn = page.getByTestId(`skill-${id}-Q`);
    const eBtn = page.getByTestId(`skill-${id}-E`);
    await expect(qBtn).toContainText(qName);
    await expect(eBtn).toContainText(eName);
    await expect(qBtn).toContainText(/\d+\s*EN\s*·/);
    await expect(eBtn).toContainText(/\d+\s*EN\s*·/);
  }
}

async function worldToCanvasClient(page: Page, xMm: number, zMm: number): Promise<{ x: number; y: number }> {
  return page.evaluate(
    ({ x, z }) => {
      const canvas = document.querySelector('[data-testid="combat-canvas"]') as HTMLCanvasElement;
      const rect = canvas.getBoundingClientRect();
      const layout = (window as unknown as { __ROBOT_RPG_LAYOUT__: () => any }).__ROBOT_RPG_LAYOUT__();
      return {
        x: rect.left + rect.width / 2 + (x - layout.camera.centerX) * layout.camera.pxPerMm,
        y: rect.top + rect.height / 2 + (z - layout.camera.centerZ) * layout.camera.pxPerMm,
      };
    },
    { x: xMm, z: zMm }
  );
}

test.describe('Tactical Combat v5 — Hold-by-Default, Knockback/Pushback, Aegis Bulwark, Role Icons & Team Auto', () => {
  test('1. Boot v5 defaults, Team Auto, tactics, right-click chase/cancel-to-hold, legacy v3/v4 rejection & atomic load', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/?view=2d');
    await waitForBoot(page);

    const init = await page.evaluate(() => {
      const api = (window as unknown as { __ROBOT_RPG__: any }).__ROBOT_RPG__;
      return {
        version: api.version,
        ruleset: api.ruleset,
        paused: api.isPaused(),
        speed: api.getPlaybackSpeed(),
        ap: api.getAutopauseConfig(),
        lastAp: api.getLastAutopauseEvent(),
        tick: api.observe().tick,
        schemaVersion: api.observe().schemaVersion,
      };
    });
    expect(init.version).toBe('5.0.0');
    expect(init.ruleset).toBe('tactical-v5');
    expect(init.schemaVersion).toBe(5);
    expect(init.paused).toBe(true);
    expect(init.speed).toBe(1);
    expect(init.ap).toEqual({ dangerousCasts: true, enemyBreak: false, alliedBreak: true, criticalHp: true });
    expect(init.lastAp).toBeNull();
    expect(init.tick).toBe(0);

    // Team Auto Mode toggle button + T hotkey + per-unit tactic selector
    await expect(page.getByTestId('team-auto-toggle')).toHaveText('TEAM AUTO: OFF');
    await expect(page.getByTestId('team-auto-toggle')).toHaveAttribute('aria-pressed', 'false');
    await page.getByTestId('team-auto-toggle').click();
    await expect(page.getByTestId('team-auto-toggle')).toHaveText('TEAM AUTO: ON');
    await expect(page.getByTestId('team-auto-toggle')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('combat-canvas').focus();
    await page.keyboard.press('t');
    await expect(page.getByTestId('team-auto-toggle')).toHaveText('TEAM AUTO: OFF');
    await page.getByTestId('tactic-select-ally_manami').selectOption('aggressive');
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.observe().units.find((u: any) => u.id === 'ally_manami').tacticId)).toBe('aggressive');

    // Right-click enemy auto-chases (focus edge visible); right-click ground cancels chase and arrives in hold!
    await page.evaluate(() => (window as any).__ROBOT_RPG__.reset());
    const sentAt0 = await page.evaluate(() => (window as any).__ROBOT_RPG__.observe().units.find((u: any) => u.id === 'enemy_sentinel').body);
    const sentPt = await worldToCanvasClient(page, sentAt0.x, sentAt0.z);
    await page.mouse.click(sentPt.x, sentPt.y, { button: 'right' });
    const afterFocus = await page.evaluate(() => {
      const obs = (window as any).__ROBOT_RPG__.observe();
      const ren = obs.units.find((u: any) => u.id === 'ally_ren');
      return {
        moveKind: ren.movement.kind,
        hasFocusEdge: obs.targeting.some((e: any) => e.fromId === 'ally_ren' && e.toId === 'enemy_sentinel' && e.kind === 'focus'),
      };
    });
    expect(afterFocus.moveKind).toBe('focus');
    expect(afterFocus.hasFocusEdge).toBe(true);

    const safeGround = await worldToCanvasClient(page, 3500, 5000);
    await page.mouse.click(safeGround.x, safeGround.y, { button: 'right' });
    const afterDodgeHold = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.advance(30);
      const pos1 = { ...api.observe().units.find((u: any) => u.id === 'ally_ren').body };
      const kind1 = api.observe().units.find((u: any) => u.id === 'ally_ren').movement.kind;
      api.advance(20);
      const pos2 = { ...api.observe().units.find((u: any) => u.id === 'ally_ren').body };
      return { kind1, stayed: pos1.x === pos2.x && pos1.z === pos2.z };
    });
    expect(afterDodgeHold.kind1).toBe('hold');
    expect(afterDodgeHold.stayed).toBe(true);
    await page.evaluate(() => (window as any).__ROBOT_RPG__.reset());

    // Speed buttons (0.25x, 0.5x, 1x default, 2x, 4x) and [ / ] clamping
    await expect(page.getByTestId('playback-speed-1')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#time-legend')).toHaveText('10t = 1.0 sim s = 1.0 real s @1×');
    await page.keyboard.press(']');
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.getPlaybackSpeed())).toBe(2);
    await page.keyboard.press(']');
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.getPlaybackSpeed())).toBe(4);
    await page.getByTestId('playback-speed-0.25').click();
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.getPlaybackSpeed())).toBe(0.25);
    await page.getByTestId('playback-speed-1').click();

    // Keyboard accessibility inside Autopause popover
    await page.getByTestId('autopause-settings').click();
    await page.getByTestId('autopause-dangerousCasts').focus();
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.isPaused())).toBe(true);
    await expect(page.getByTestId('autopause-enemyBreak')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('autopause-settings')).toBeFocused();

    // Flank button & FIFO queue badge
    await page.getByTestId('flank-button').click();
    await page.keyboard.down('Shift');
    await page.getByTestId('flank-button').click();
    await page.keyboard.up('Shift');
    await expect(page.getByTestId('unit-inspector')).toContainText('1. FLANK Sentinel');
    expect(
      await page.evaluate(() => (window as any).__ROBOT_RPG_LAYOUT__().placed.some((p: any) => p.kind === 'queue_badge'))
    ).toBe(true);

    // Keyboard-safe enemy monitor row: Space inspects without resuming; focus persists across ticks
    const sentRow = page.locator('[data-enemy-monitor="enemy_sentinel"]');
    await sentRow.focus();
    await page.keyboard.press('Space');
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.isPaused())).toBe(true);
    await expect(page.getByTestId('unit-inspector')).toContainText('Sentinel (ENEMY)');
    await page.evaluate(() => (window as any).__ROBOT_RPG__.exec('advance 2'));
    expect(await page.evaluate(() => document.activeElement?.getAttribute('data-enemy-monitor'))).toBe('enemy_sentinel');

    // Legacy v3 AND v4 replays MUST be rejected pre-simulation at /schemaVersion with exact message & atomic preservation!
    const ownerReplay = JSON.parse(fs.readFileSync(OWNER_REPLAY_PATH, 'utf8'));
    const v4Replay = JSON.parse(fs.readFileSync(V4_REPLAY_PATH, 'utf8'));
    const legacyCheck = await page.evaluate(({ r3, r4 }) => {
      const api = (window as any).__ROBOT_RPG__;
      const before = JSON.stringify(api.exportReplay());
      const ver3 = api.verifyReplay(r3);
      const ver4 = api.verifyReplay(r4);
      let errMsg3 = '';
      let errMsg4 = '';
      try {
        api.loadReplay(r3);
      } catch (e: any) {
        errMsg3 = String(e?.message ?? e);
      }
      try {
        api.loadReplay(r4);
      } catch (e: any) {
        errMsg4 = String(e?.message ?? e);
      }
      const after = JSON.stringify(api.exportReplay());
      return { ver3, ver4, errMsg3, errMsg4, unchanged: before === after };
    }, { r3: ownerReplay, r4: v4Replay });
    expect(legacyCheck.ver3).toMatchObject({ ok: false, tick: 0, mismatchPath: '/schemaVersion', expected: 5, actual: 3 });
    expect(legacyCheck.ver4).toMatchObject({ ok: false, tick: 0, mismatchPath: '/schemaVersion', expected: 5, actual: 4 });
    expect(legacyCheck.errMsg3).toContain('Legacy tactical-v3/v4 replay · requires schemaVersion 5');
    expect(legacyCheck.errMsg4).toContain('Legacy tactical-v3/v4 replay · requires schemaVersion 5');
    expect(legacyCheck.unchanged).toBe(true);

    // Load v5 victory replay -> Flank disabled; preferences preserved
    const replayA = JSON.parse(fs.readFileSync(REPLAY_A_PATH, 'utf8'));
    await page.evaluate((r) => {
      const api = (window as any).__ROBOT_RPG__;
      api.setPlaybackSpeed(2);
      api.loadReplay(r);
    }, replayA);
    await expect(page.getByTestId('flank-button')).toBeDisabled();
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.getPlaybackSpeed())).toBe(2);

    expect(errors).toEqual([]);
  });

  test('2. Gate 2: Controlled RAF sub-tick interpolation (0, 1/4, 1/2, 3/4), 3D arc height/shadow, final segment & clock caps', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));

    await installControlledClock(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/?view=2d');
    await waitForBoot(page);

    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.setAutopauseConfig({ dangerousCasts: false, enemyBreak: false, alliedBreak: false, criticalHp: false });
    });

    // Standard 5-speed 9 vs 10 tick + 5-step cap + half-interval switch + pause/hidden freeze
    for (const speed of [0.25, 0.5, 1, 2, 4] as const) {
      const interval = 100 / speed;
      const res = await page.evaluate(
        ({ spd, intv }) => {
          const api = (window as any).__ROBOT_RPG__;
          const clk = (window as any).__TEST_CLOCK__;
          api.reset();
          api.setPlaybackSpeed(spd);
          api.resume();
          const start = clk.getNow();
          const stepChunk = Math.max(10, Math.floor(intv / 2));
          clk.pumpTo(start + 10 * intv - 1, stepChunk);
          const before = api.observe().tick;
          clk.pumpTo(start + 10 * intv, stepChunk);
          const after = api.observe().tick;
          return { before, after };
        },
        { spd: speed, intv: interval }
      );
      expect(res.before).toBe(9);
      expect(res.after).toBe(10);
    }

    // Sub-tick projectile interpolation accuracy at alpha = 0, 0.25, 0.5, 0.75 for BOTH direct & elevated arc shells!
    const interpResult = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      const clk = (window as any).__TEST_CLOCK__;
      api.reset();
      api.setPlaybackSpeed(1); // 100ms per tick
      // Launch Manami E (arc) from start (3300, 9300) toward (11600, 8000): releases at T=36, flies 14t!
      api.exec('kurumi channel Q\nmanami cast E 11.6 8\nadvance 38');
      const obsBefore = api.observe();
      const arcBefore = obsBefore.projectiles.find((p: any) => p.type === 'arc');
      if (!arcBefore) throw new Error('Expected airborne arc shell at T=38');

      api.resume();
      // Step 100ms to cross boundary 38->39 so prevObs=38, obs=39 with alpha=0, then sample 0.25, 0.5, 0.75!
      clk.stepMs(100);
      const obs39 = api.observe();
      const stateSnapBeforeRender = JSON.stringify(api.exportReplay());
      const arc39 = obs39.projectiles.find((p: any) => p.id === arcBefore.id);
      if (!arc39) throw new Error('Expected arc shell still airborne at T=39');

      const canvas = document.querySelector('[data-testid="combat-canvas"]') as HTMLCanvasElement;
      const cw = canvas.getBoundingClientRect().width;
      const ch = canvas.getBoundingClientRect().height;
      const errorsPx: number[] = [];

      for (const frac of [0, 0.25, 0.5, 0.75]) {
        if (frac > 0) clk.stepMs(25);
        const layout = (window as any).__ROBOT_RPG_LAYOUT__();
        const rp = (layout.renderedProjectiles ?? []).find((x: any) => x.id === arcBefore.id);
        if (!rp) throw new Error(`Missing renderedProjectile at frac=${frac}`);
        const exX = arc39.prevPos.x + (arc39.pos.x - arc39.prevPos.x) * frac;
        const exY = arc39.prevPos.y + (arc39.pos.y - arc39.prevPos.y) * frac;
        const exZ = arc39.prevPos.z + (arc39.pos.z - arc39.prevPos.z) * frac;
        const gx = cw / 2 + (exX - layout.camera.centerX) * layout.camera.pxPerMm;
        const gy = ch / 2 + (exZ - layout.camera.centerZ) * layout.camera.pxPerMm;
        const sy = gy - 0.55 * exY * layout.camera.pxPerMm;
        errorsPx.push(
          Math.abs(rp.x - gx),
          Math.abs(rp.y - sy),
          Math.abs(rp.shadowX - gx),
          Math.abs(rp.shadowY - gy)
        );
      }

      // Pause freezes rendered position; reset clears stale ghosts; rendering does not mutate simulation
      const stateSnapAfterRender = JSON.stringify(api.exportReplay());
      api.pause();
      const pausedProj = (window as any).__ROBOT_RPG_LAYOUT__().renderedProjectiles.find((x: any) => x.id === arcBefore.id);
      clk.stepMs(500);
      const stillPausedProj = (window as any).__ROBOT_RPG_LAYOUT__().renderedProjectiles.find((x: any) => x.id === arcBefore.id);
      api.reset();
      const afterResetProjs = (window as any).__ROBOT_RPG_LAYOUT__().renderedProjectiles.length;

      return {
        maxErrPx: Math.max(...errorsPx),
        noSimMutation: stateSnapBeforeRender === stateSnapAfterRender,
        pausedFrozen: Boolean(pausedProj && stillPausedProj && pausedProj.x === stillPausedProj.x && pausedProj.y === stillPausedProj.y),
        afterResetProjs,
      };
    });
    expect(interpResult.maxErrPx).toBeLessThan(1.0);
    expect(interpResult.noSimMutation).toBe(true);
    expect(interpResult.pausedFrozen).toBe(true);
    expect(interpResult.afterResetProjs).toBe(0);

    // Alpha=0 movement continuity (no jump to end-of-tick + backward step at alpha=0.25!) & final-segment continuity
    const alphaZeroAndFinal = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      const clk = (window as any).__TEST_CLOCK__;
      api.reset();
      api.setPlaybackSpeed(1);
      api.exec('ren move 10 8');
      api.resume();
      clk.stepMs(100); // T=0 -> T=1 (alpha=0): prevObs=0, obs=1
      const l0 = (window as any).__ROBOT_RPG_LAYOUT__();
      const d0 = l0.diskExclusions[0].x; // Ren body disk screen X at alpha=0
      clk.stepMs(25); // alpha=0.25
      const l25 = (window as any).__ROBOT_RPG_LAYOUT__();
      const d25 = l25.diskExclusions[0].x;
      clk.stepMs(25); // alpha=0.50
      const l50 = (window as any).__ROBOT_RPG_LAYOUT__();
      const d50 = l50.diskExclusions[0].x;

      // Final segment of a direct projectile retains moving core through exact from->to impact fraction & produces exactly 1 visual shockwave
      api.reset();
      api.setPlaybackSpeed(1);
      api.exec('manami cast Q sentinel\nadvance 36');
      const qDel = api.observe().deliveries.find((d: any) => d.skillId === 'manami_ranged');
      if (qDel && qDel.impactTick - 1 > 36) {
        api.exec(`advance ${qDel.impactTick - 1 - 36}`);
      }
      const projBefore = api.observe().projectiles.find((p: any) => p.skillId === 'manami_ranged');
      const canvas = document.querySelector('[data-testid="combat-canvas"]') as HTMLCanvasElement;
      const cw = canvas.getBoundingClientRect().width;
      const ch = canvas.getBoundingClientRect().height;
      api.resume();
      clk.stepMs(100); // crosses into impact tick (alpha=0)
      const l0Imp = (window as any).__ROBOT_RPG_LAYOUT__();
      const finalAt0 = l0Imp.renderedProjectiles.find((x: any) => x.id === projBefore?.id);
      clk.stepMs(50); // alpha=0.5 on impact tick
      const l50Imp = (window as any).__ROBOT_RPG_LAYOUT__();
      const finalAt50 = l50Imp.renderedProjectiles.find((x: any) => x.id === projBefore?.id);
      const obsImp = api.observe();
      const impactEv = obsImp.events.find((e: any) => e.type === 'projectile_impact' && e.projectileId === projBefore?.id);
      const swBeforeImpact = (l50Imp.renderedShockwaves ?? []).filter((s: any) => s.projectileId === projBefore?.id);
      clk.stepMs(60); // advance past impact boundary into [T_imp, T_imp+3) shockwave window
      const lAfterImp = (window as any).__ROBOT_RPG_LAYOUT__();
      const projAfterImp = (lAfterImp.renderedProjectiles ?? []).find((x: any) => x.id === projBefore?.id);
      const renderedSw = (lAfterImp.renderedShockwaves ?? []).filter((s: any) => s.projectileId === projBefore?.id);
      let finalSegErrPx = 999;
      if (impactEv?.from && impactEv?.to && finalAt0 && finalAt50) {
        const exp0X = cw / 2 + (impactEv.from.x - l0Imp.camera.centerX) * l0Imp.camera.pxPerMm;
        const exp0Y = ch / 2 + (impactEv.from.z - l0Imp.camera.centerZ) * l0Imp.camera.pxPerMm;
        const midX = impactEv.from.x + (impactEv.to.x - impactEv.from.x) * 0.5;
        const midZ = impactEv.from.z + (impactEv.to.z - impactEv.from.z) * 0.5;
        const exp50X = cw / 2 + (midX - l50Imp.camera.centerX) * l50Imp.camera.pxPerMm;
        const exp50Y = ch / 2 + (midZ - l50Imp.camera.centerZ) * l50Imp.camera.pxPerMm;
        finalSegErrPx = Math.max(
          Math.abs(finalAt0.x - exp0X),
          Math.abs(finalAt0.y - exp0Y),
          Math.abs(finalAt50.x - exp50X),
          Math.abs(finalAt50.y - exp50Y)
        );
      }

      // Hidden tab freezes simulation advancement cleanly
      const tickBeforeHidden = api.observe().tick;
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      clk.stepMs(500);
      const tickDuringHidden = api.observe().tick;
      Object.defineProperty(document, 'hidden', { value: false, configurable: true });

      return {
        monotonicMove: d0 <= d25 && d25 <= d50 && d50 > d0,
        finalSegErrPx,
        noPrematureSw: swBeforeImpact.length === 0,
        singleRenderedShockwave: !projAfterImp && renderedSw.length === 1 && renderedSw[0].radiusPx > 0 && renderedSw[0].alpha > 0,
        hiddenFrozen: tickDuringHidden === tickBeforeHidden,
      };
    });
    expect(alphaZeroAndFinal.monotonicMove).toBe(true);
    expect(alphaZeroAndFinal.finalSegErrPx).toBeLessThan(1.0);
    expect(alphaZeroAndFinal.noPrematureSw).toBe(true);
    expect(alphaZeroAndFinal.singleRenderedShockwave).toBe(true);
    expect(alphaZeroAndFinal.hiddenFrozen).toBe(true);

    // 5-step cap + carry + half-interval speed switch + hidden freeze
    const clockChecks = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      const clk = (window as any).__TEST_CLOCK__;
      api.reset();
      api.setPlaybackSpeed(1);
      api.resume();
      const t0 = clk.getNow();
      clk.jumpTo(t0 + 750);
      const afterCap = api.observe().tick;
      clk.jumpTo(t0 + 750);
      const afterCarry = api.observe().tick;

      api.reset();
      api.setPlaybackSpeed(0.25);
      api.resume();
      const s0 = clk.getNow();
      clk.pumpTo(s0 + 200, 50);
      api.setPlaybackSpeed(0.5);
      const midTick = api.observe().tick;
      clk.pumpTo(s0 + 299, 50);
      const justBefore = api.observe().tick;
      clk.pumpTo(s0 + 300, 50);
      const justAfter = api.observe().tick;
      return { afterCap, afterCarry, midTick, justBefore, justAfter };
    });
    expect(clockChecks).toEqual({ afterCap: 5, afterCarry: 7, midTick: 0, justBefore: 0, justAfter: 1 });

    expect(errors).toEqual([]);
  });

  test('3. Gate 1 & Gate 3: Autopause (T=21/61/101), mid-flight reload, v4 aim modes (intercept/arc/lunge/support/detached)', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));

    await installControlledClock(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/?view=2d');
    await waitForBoot(page);

    // Autopause opening: Hound Dash T=21 (eventTick 20), Sentinel Cleave T=61 (60), Mortar Bomb T=101 (100)
    const stops: Array<{ tick: number; eventTick: number; text: string }> = [];
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel');
      api.resume();
    });
    for (let step = 0; step < 120; step++) {
      const res = await page.evaluate(() => {
        const api = (window as any).__ROBOT_RPG__;
        if (api.isPaused()) return { paused: true, tick: api.observe().tick, ev: api.getLastAutopauseEvent() };
        (window as any).__TEST_CLOCK__.stepMs(100);
        return { paused: api.isPaused(), tick: api.observe().tick, ev: api.getLastAutopauseEvent() };
      });
      if (res.paused && res.ev) {
        const txt = (await page.getByTestId('autopause-banner').textContent()) ?? '';
        stops.push({ tick: res.tick, eventTick: res.ev.causes[0].eventTick, text: txt });
        if (stops.length < 3) {
          await page.getByTestId('autopause-resume').click();
        } else {
          break;
        }
      }
    }
    expect(stops.map((s) => s.tick)).toEqual([21, 61, 101]);
    expect(stops.map((s) => s.eventTick)).toEqual([20, 60, 100]);

    // Verify full committed Hound dash capsule at T=21 (NOT collapsed 249mm single-tick slice!) AND aimed Ren E full capsule contour
    const dashCapsCheck = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel\nadvance 21');
      const layout = (window as any).__ROBOT_RPG_LAYOUT__();
      const cap = layout.dangerContours.find((c: any) => c.kind === 'capsule');
      const lenPx = cap ? Math.hypot(cap.bx - cap.ax, cap.by - cap.ay) : 0;
      return { hasCap: Boolean(cap), lenPx };
    });
    expect(dashCapsCheck.hasCap).toBe(true);
    expect(dashCapsCheck.lenPx).toBeGreaterThan(80);

    // Aimed Ren E dash registers full swept capsule contour (> 80px), not single-tick slice!
    await page.evaluate(() => (window as any).__ROBOT_RPG__.reset());
    const aimDashPt = await worldToCanvasClient(page, 7500, 6900);
    await page.keyboard.press('1');
    await page.keyboard.press('e');
    await page.mouse.move(aimDashPt.x, aimDashPt.y);
    const renECapLen = await page.evaluate(() => {
      const cap = (window as any).__ROBOT_RPG_LAYOUT__().dangerContours.find((c: any) => c.kind === 'capsule');
      return cap ? Math.hypot(cap.bx - cap.ax, cap.by - cap.ay) : 0;
    });
    expect(renECapLen).toBeGreaterThan(80);
    await page.keyboard.press('Escape');

    // Aim Kurumi Q (directional 120° Aegis Bulwark) toward Sentinel -> shows 120° Shield preview!
    await page.evaluate(() => (window as any).__ROBOT_RPG__.reset());
    const aegisAimPt = await worldToCanvasClient(page, 11600, 8000);
    await page.keyboard.press('2');
    await page.keyboard.press('q');
    await page.mouse.move(aegisAimPt.x, aegisAimPt.y);
    const aegisTip = await page.evaluate(() => ((window as any).__ROBOT_RPG_LAYOUT__().lastAimTooltipLines ?? []).join(' '));
    expect(aegisTip).toContain('Aegis Bulwark');
    expect(aegisTip).toContain('120° Shield');
    await page.keyboard.press('Escape');

    // Aim Kurumi E at Hound at T=61 -> TOO LATE tooltip must separate finished-before-E checks from surviving released threats!
    const houndAt61 = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel\nadvance 61');
      return api.observe().units.find((u: any) => u.id === 'enemy_hound').body;
    });
    const hScr61 = await worldToCanvasClient(page, houndAt61.x, houndAt61.z);
    await page.keyboard.press('2');
    await page.keyboard.press('e');
    await page.mouse.move(hScr61.x, hScr61.y);
    const houndIntTip = await page.evaluate(() => ((window as any).__ROBOT_RPG_LAYOUT__().lastAimTooltipLines ?? []).join(' '));
    expect(houndIntTip).toContain('TOO LATE for Dash Forward Attack');
    expect(houndIntTip).toContain('before E');
    expect(houndIntTip).not.toContain('released survive');
    await page.keyboard.press('Escape');

    // Detached artillery LOCK persistence at Tactical A T=177 (both Mortar and Manami recovering with airborne shells!)
    const detachedLockCheck = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec(
        'kurumi channel Q\nkurumi focus sentinel\nren flank sentinel\nmanami move 5.5 7.5\nadvance 56\nsimone cast E hound\nmanami cast Q hound\nadvance 16\nkurumi cast E sentinel\nadvance 24\nren cast Q hound\nadvance 20\nmanami cast E 10.3 8\nsimone cast Q kurumi\nadvance 61'
      );
      const obs = api.observe();
      const layout = (window as any).__ROBOT_RPG_LAYOUT__();
      const locks = (layout.renderedGroundLocks ?? []).map((l: any) => l.id);
      const lockBadges = layout.placed.filter((p: any) => p.kind === 'ground_lock_badge').map((p: any) => p.id);
      return {
        mortarPhase: obs.units.find((u: any) => u.id === 'enemy_mortar')?.actions.foreground?.phase,
        manamiPhase: obs.units.find((u: any) => u.id === 'ally_manami')?.actions.foreground?.phase,
        hasMortarLock: locks.some((id: string) => id.includes('enemy_mortar')),
        hasManamiLock: locks.some((id: string) => id.includes('ally_manami')),
        occupiedLockBadgesValid: (layout.renderedGroundLocks ?? []).every((l: any) => !l.occupied || lockBadges.includes(l.id)),
      };
    });
    expect(detachedLockCheck.mortarPhase).toBe('recover');
    expect(detachedLockCheck.manamiPhase).toBe('recover');
    expect(detachedLockCheck.hasMortarLock).toBe(true);
    expect(detachedLockCheck.hasManamiLock).toBe(true);
    expect(detachedLockCheck.occupiedLockBadgesValid).toBe(true);

    // Build verified controlled fixtures in Node for: positive-HP shared heal splash, tall-wall arc intercept, and full dangerous-cast matrix (sentinel_slam, mortar_triple, no hound_bite)!
    const baseT = JSON.parse(fs.readFileSync(path.join(ROOT, 'content', 'combat', 'tuning.json'), 'utf8')) as TuningConfig;
    const baseS = JSON.parse(fs.readFileSync(path.join(ROOT, 'content', 'combat', 'scenario.json'), 'utf8')) as ScenarioConfig;
    const mkReplay = (mutT?: (t: TuningConfig) => void, mutS?: (s: ScenarioConfig) => void) => {
      const t = JSON.parse(JSON.stringify(baseT)) as TuningConfig;
      const s = JSON.parse(JSON.stringify(baseS)) as ScenarioConfig;
      mutT?.(t);
      mutS?.(s);
      return createCombat(t, s).exportReplay();
    };

    const woundedHealReplay = mkReplay(undefined, (s) => {
      s.allies.find((a) => a.id === 'ally_ren')!.x = 6000;
      s.allies.find((a) => a.id === 'ally_ren')!.z = 8000;
      s.allies.find((a) => a.id === 'ally_ren')!.startHp = 300;
      s.allies.find((a) => a.id === 'ally_kurumi')!.x = 6500;
      s.allies.find((a) => a.id === 'ally_kurumi')!.z = 8000;
      s.allies.find((a) => a.id === 'ally_kurumi')!.startHp = 600;
    });
    const tallWallReplay = mkReplay(undefined, (s) => {
      s.allies.find((a) => a.id === 'ally_manami')!.x = 8000;
      s.allies.find((a) => a.id === 'ally_manami')!.z = 10200;
      s.obstacles.find((o) => o.id === 'wall_south')!.height = 4000;
    });
    const slamReplay = mkReplay(
      (t) => {
        t.skills.sentinel_cleave.initialReadyTick = 900;
        t.skills.sentinel_slam.initialReadyTick = 0;
        t.skills.hound_dash.initialReadyTick = 900;
        t.skills.hound_bite.initialReadyTick = 900;
        t.skills.mortar_bomb.initialReadyTick = 900;
        t.skills.mortar_triple.initialReadyTick = 900;
      },
      (s) => {
        s.allies.find((a) => a.id === 'ally_ren')!.x = 10200;
        s.allies.find((a) => a.id === 'ally_ren')!.z = 8000;
        s.allies.find((a) => a.id === 'ally_kurumi')!.x = 10200;
        s.allies.find((a) => a.id === 'ally_kurumi')!.z = 8900;
      }
    );
    const tripleReplay = mkReplay((t) => {
      t.skills.sentinel_cleave.initialReadyTick = 900;
      t.skills.sentinel_slam.initialReadyTick = 900;
      t.skills.hound_dash.initialReadyTick = 900;
      t.skills.hound_bite.initialReadyTick = 900;
      t.skills.mortar_bomb.initialReadyTick = 900;
      t.skills.mortar_triple.initialReadyTick = 0;
    });
    const biteReplay = mkReplay(
      (t) => {
        t.skills.sentinel_cleave.initialReadyTick = 900;
        t.skills.sentinel_slam.initialReadyTick = 900;
        t.skills.hound_dash.initialReadyTick = 900;
        t.skills.hound_bite.initialReadyTick = 0;
        t.skills.mortar_bomb.initialReadyTick = 900;
        t.skills.mortar_triple.initialReadyTick = 900;
      },
      (s) => {
        s.allies.find((a) => a.id === 'ally_kurumi')!.x = 11500;
        s.allies.find((a) => a.id === 'ally_kurumi')!.z = 5600;
      }
    );

    // Friendly interception, positive-HP shared heal splash, 3 rendered airborne projectiles, tall-wall arc intercept & full dangerous-cast matrix!
    const browserScenarioProbes = await page.evaluate(
      ({ woundedHealRep, slamRep, tripleRep, biteRep }) => {
        const api = (window as any).__ROBOT_RPG__;
        const clk = (window as any).__TEST_CLOCK__;
        api.reset();
        api.exec('kurumi move 8 8\nmanami move 4 8\nadvance 45');
        const friendlyPrev = api.preview('manami cast Q sentinel');
        const friendlyIntercept = friendlyPrev.deliveries?.[0]?.contactId === 'ally_kurumi';

        // Shared support splash with POSITIVE predicted healing for BOTH recipients!
        api.loadReplay(woundedHealRep);
        const healPrev = api.preview('simone cast Q kurumi');
        const sharedHealPositive =
          (healPrev.predictedHealing?.ally_ren ?? 0) > 0 && (healPrev.predictedHealing?.ally_kurumi ?? 0) > 0;

        // 3 simultaneous RENDERED airborne projectiles on canvas
        api.reset();
        api.exec('manami cast E 13.5 8\nadvance 28\nsimone cast E sentinel\nadvance 21');
        const renderedProjCount = ((window as any).__ROBOT_RPG_LAYOUT__().renderedProjectiles ?? []).length;

        // Remaining dangerous casts autopause matrix: sentinel_slam & mortar_triple MUST pause; hound_bite MUST NOT pause!
        const checkAp = (rep: any) => {
          api.loadReplay(rep);
          api.setAutopauseConfig({ dangerousCasts: true, enemyBreak: false, alliedBreak: false, criticalHp: false });
          api.resume();
          for (let i = 0; i < 6; i++) {
            if (api.isPaused()) break;
            clk.stepMs(100);
          }
          return api.getLastAutopauseEvent()?.causes?.[0]?.skillId ?? null;
        };
        const slamAp = checkAp(slamRep);
        const tripleAp = checkAp(tripleRep);
        const biteAp = checkAp(biteRep);

        return { friendlyIntercept, sharedHealPositive, renderedProjCount, slamAp, tripleAp, biteAp };
      },
      { woundedHealRep: woundedHealReplay, slamRep: slamReplay, tripleRep: tripleReplay, biteRep: biteReplay }
    );
    expect(browserScenarioProbes.friendlyIntercept).toBe(true);
    expect(browserScenarioProbes.sharedHealPositive).toBe(true);
    expect(browserScenarioProbes.renderedProjCount).toBeGreaterThanOrEqual(3);
    expect(browserScenarioProbes.slamAp).toBe('sentinel_slam');
    expect(browserScenarioProbes.tripleAp).toBe('mortar_triple');
    expect(browserScenarioProbes.biteAp).toBeNull();

    // Tall-wall arc interception in browser aiming UI (wall_south height 4000 intercepts Manami E!)
    await page.evaluate((rep) => (window as any).__ROBOT_RPG__.loadReplay(rep), tallWallReplay);
    const tallAimScr = await worldToCanvasClient(page, 17800, 8000);
    await page.keyboard.press('3');
    await page.keyboard.press('e');
    await page.mouse.move(tallAimScr.x, tallAimScr.y);
    const tallArcTip = await page.evaluate(() => ((window as any).__ROBOT_RPG_LAYOUT__().lastAimTooltipLines ?? []).join(' '));
    expect(tallArcTip).toContain('INTERCEPTED by wall_south');
    expect(tallArcTip).toContain('blocker wall_south');
    await page.keyboard.press('Escape');
    // Restore canonical First Breach content for remaining Gate 1 assertions below
    const canonicalInitReplay = mkReplay();
    await page.evaluate((rep) => (window as any).__ROBOT_RPG__.loadReplay(rep), canonicalInitReplay);

    // Mid-flight replay load does NOT retro-trigger autopause AND preserves lastStepEvents for DSL assertions!
    const midFlightLoad = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.setAutopauseConfig({ dangerousCasts: true, enemyBreak: true, alliedBreak: true, criticalHp: true });
      api.exec('kurumi channel Q\nmanami cast E 11.6 8\nadvance 36');
      const assertBefore = api.exec('assert event projectile_launch manami').ok;
      const rep = api.exportReplay();
      api.reset();
      api.loadReplay(rep);
      const assertAfter = api.exec('assert event projectile_launch manami').ok;
      return {
        paused: api.isPaused(),
        lastAp: api.getLastAutopauseEvent(),
        projs: api.observe().projectiles.length,
        assertBefore,
        assertAfter,
      };
    });
    expect(midFlightLoad.paused).toBe(true);
    expect(midFlightLoad.lastAp).toBeNull();
    expect(midFlightLoad.projs).toBeGreaterThanOrEqual(1);
    expect(midFlightLoad.assertBefore).toBe(true);
    expect(midFlightLoad.assertAfter).toBe(true);

    // Gate 1 Aim checks: High-wall INTERCEPTED Manami Q (with 1ST ARRIVAL & flight!), Clear arc over wall_south, Support faction labels, Detached incoming shell in BOTH Monitor & Inspector!
    const mortarPos = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi focus sentinel\nkurumi channel Q\nren flank mortar\nmanami move @firing_position\nsimone move 11.5 5.3\nadvance 72\nkurumi cast E sentinel\nadvance 24');
      return api.observe().units.find((u: any) => u.id === 'enemy_mortar').body;
    });
    const mScreen = await worldToCanvasClient(page, mortarPos.x, mortarPos.z);
    await page.keyboard.press('3');
    await page.keyboard.press('q');
    await page.mouse.move(mScreen.x, mScreen.y);
    const wallQTip = await page.evaluate(() => ((window as any).__ROBOT_RPG_LAYOUT__().lastAimTooltipLines ?? []).join(' '));
    expect(wallQTip).toContain('INTERCEPTED');
    expect(wallQTip).toContain('wall_south');
    expect(wallQTip).toContain('1ST ARRIVAL');
    expect(wallQTip).toContain('flight');

    // Clear arc over wall_south + point-aim body interception check when aiming at Sentinel
    const arcPt = await worldToCanvasClient(page, 17500, 7600);
    await page.keyboard.press('e');
    await page.mouse.move(arcPt.x, arcPt.y);
    const arcTip = await page.evaluate(() => ((window as any).__ROBOT_RPG_LAYOUT__().lastAimTooltipLines ?? []).join(' '));
    expect(arcTip).toContain('wall_south');
    const sentBody = await page.evaluate(() =>
      (window as any).__ROBOT_RPG__.observe().units.find((u: any) => u.id === 'enemy_sentinel').body
    );
    const sentScr = await worldToCanvasClient(page, sentBody.x, sentBody.z);
    await page.mouse.move(sentScr.x, sentScr.y);
    const bodyArcTip = await page.evaluate(() => ((window as any).__ROBOT_RPG_LAYOUT__().lastAimTooltipLines ?? []).join(' '));
    expect(bodyArcTip).toContain('INTERCEPTED by Sentinel');
    expect(bodyArcTip).toContain('1ST ARRIVAL');
    await page.keyboard.press('Escape');

    // Support faction labels (Simone Q = Allies only, Simone E = Enemies only)
    const kurumiPos = await page.evaluate(() =>
      (window as any).__ROBOT_RPG__.observe().units.find((u: any) => u.id === 'ally_kurumi').body
    );
    const kScreen = await worldToCanvasClient(page, kurumiPos.x, kurumiPos.z);
    await page.keyboard.press('4');
    await page.keyboard.press('q');
    await page.mouse.move(kScreen.x, kScreen.y);
    const healTip = await page.evaluate(() => ((window as any).__ROBOT_RPG_LAYOUT__().lastAimTooltipLines ?? []).join(' '));
    expect(healTip).toContain('Allies only');
    await page.keyboard.press('e');
    await page.mouse.move(mScreen.x, mScreen.y);
    const vulnTip = await page.evaluate(() => ((window as any).__ROBOT_RPG_LAYOUT__().lastAimTooltipLines ?? []).join(' '));
    expect(vulnTip).toContain('Enemies only');
    await page.keyboard.press('Escape');

    // Detached incoming shell after Manami enters recovery (T=62): BOTH Action Monitor AND Unit Inspector agree!
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('manami cast E 11.6 8\nadvance 62');
    });
    await page.keyboard.press('3');
    const detCheck = await page.evaluate(() => {
      const obs = (window as any).__ROBOT_RPG__.observe();
      const m = obs.units.find((u: any) => u.id === 'ally_manami');
      return {
        phase: m.actions.foreground?.phase,
        projs: obs.projectiles.length,
        deliveries: obs.deliveries.filter((d: any) => d.actorId === 'ally_manami' && d.projectileId !== null).length,
      };
    });
    expect(detCheck.phase).toBe('recover');
    expect(detCheck.projs).toBeGreaterThanOrEqual(1);
    expect(detCheck.deliveries).toBeGreaterThanOrEqual(1);
    await expect(page.locator('#action-monitor')).toContainText('In flight');
    await expect(page.getByTestId('unit-inspector')).toContainText('In flight');
    await expect(page.getByTestId('unit-inspector')).not.toContainText('No remaining threat');

    expect(errors).toEqual([]);
  });

  test('4. Gate 5: 30 browser RAF parity runs (tactical-a..e × 5 speeds + 1 mixed rate/pause each) + mid-flight verified load', async ({
    page,
  }) => {
    test.setTimeout(360_000);
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));

    await installControlledClock(page);
    await page.setViewportSize({ width: 960, height: 540 });
    await page.goto('/?view=2d');
    await waitForBoot(page);

    const routes = [
      { id: 'tactical-a', dslPath: DSL_A_PATH, replayPath: REPLAY_A_PATH },
      { id: 'tactical-b', dslPath: DSL_B_PATH, replayPath: REPLAY_B_PATH },
      { id: 'tactical-c', dslPath: DSL_C_PATH, replayPath: REPLAY_C_PATH },
      { id: 'tactical-d', dslPath: DSL_D_PATH, replayPath: REPLAY_D_PATH },
      { id: 'tactical-e-auto-assist', dslPath: DSL_E_PATH, replayPath: REPLAY_E_PATH },
    ];

    const parityResults: Array<{
      route: string;
      mode: string;
      match: boolean;
      endTick: number;
      autopauseResumes: number;
      sha256: string;
    }> = [];

    const runViaRafClock = async (
      schedule: Array<{ tick: number; commands: string[] }>,
      speeds: number[],
      expectedCanonical: string,
      routeId: string,
      modeLabel: string
    ) => {
      const { replay: actualRaw, autopauseResumes } = await page.evaluate(
        ({ sched, spds }) => {
          const api = (window as any).__ROBOT_RPG__;
          const clk = (window as any).__TEST_CLOCK__;
          api.reset();
          const enableAutopause = spds.length > 1;
          api.setAutopauseConfig(
            enableAutopause
              ? { dangerousCasts: true, enemyBreak: false, alliedBreak: true, criticalHp: true }
              : { dangerousCasts: false, enemyBreak: false, alliedBreak: false, criticalHp: false }
          );
          let spdIdx = 0;
          let apResumes = 0;
          api.setPlaybackSpeed(spds[0]);
          const schedMap = new Map<number, string[]>(sched.map((s) => [s.tick, s.commands]));

          for (const c of schedMap.get(0) ?? []) {
            const r = api.exec(c);
            if (!r.ok) throw new Error(`Order failed at T=0: ${c} -> ${JSON.stringify(r.error)}`);
          }

          const orderTicks = sched.map((s) => s.tick).filter((tk) => tk > 0);
          let nextOrderIdx = 0;
          api.resume();
          let obs = api.observe();
          let iters = 0;
          while (obs.result === 'running') {
            if (++iters > 5000) {
              throw new Error(`RAF parity loop exceeded 5000 iterations at T=${obs.tick}`);
            }
            const curT = obs.tick;
            while (nextOrderIdx < orderTicks.length && orderTicks[nextOrderIdx] <= curT) {
              nextOrderIdx++;
            }
            let targetTick = nextOrderIdx < orderTicks.length ? orderTicks[nextOrderIdx] : curT + 5;
            if (spds.length > 1) {
              const nextSwitchTick = Math.floor(curT / 68 + 1) * 68;
              targetTick = Math.min(targetTick, nextSwitchTick);
            }
            const stepCount = Math.max(1, Math.min(5, targetTick - curT));
            const spd = api.getPlaybackSpeed();
            const intervalMs = 100 / spd;
            clk.stepMs(stepCount * intervalMs);
            obs = api.observe();
            const t = obs.tick;
            if (obs.result === 'running' && api.isPaused()) {
              apResumes++;
              api.resume();
            }
            if (schedMap.has(t) && obs.result === 'running') {
              for (const c of schedMap.get(t)!) {
                const r = api.exec(c);
                if (!r.ok) throw new Error(`Order failed at T=${t}: ${c} -> ${JSON.stringify(r.error)}`);
              }
              obs = api.observe();
            }
            if (spds.length > 1 && t > curT && t % 68 === 0 && obs.result === 'running') {
              spdIdx = (spdIdx + 1) % spds.length;
              api.setPlaybackSpeed(spds[spdIdx]);
              api.pause();
              clk.stepMs(500);
              api.resume();
            }
          }
          return { replay: api.exportReplay(), autopauseResumes: apResumes };
        },
        { sched: schedule, spds: speeds }
      );
      const actualCanonical = canonicalize(actualRaw);
      const match = actualCanonical === expectedCanonical;
      expect(match, `Canonical replay byte mismatch for ${routeId} (${modeLabel})`).toBe(true);
      if (speeds.length > 1) {
        expect(autopauseResumes, `Expected browser-only autopause resumes in ${routeId} mixed run`).toBeGreaterThan(0);
      }
      parityResults.push({
        route: routeId,
        mode: modeLabel,
        match,
        endTick: actualRaw.endTick,
        autopauseResumes,
        sha256: createHash('sha256').update(actualCanonical).digest('hex'),
      });
    };

    for (const r of routes) {
      const expectedObj = JSON.parse(fs.readFileSync(r.replayPath, 'utf8'));
      const expectedCanonical = canonicalize(expectedObj);
      const schedule = parseDslSchedule(fs.readFileSync(r.dslPath, 'utf8'));
      for (const spd of [0.25, 0.5, 1, 2, 4]) {
        await runViaRafClock(schedule, [spd], expectedCanonical, r.id, `${spd}x`);
      }
      await runViaRafClock(schedule, [0.25, 0.5, 1, 2, 4], expectedCanonical, r.id, 'mixed_rates_pauses');
    }

    // Mid-flight verified load + continuation matches tactical-a byte-for-byte
    const schedA = parseDslSchedule(fs.readFileSync(DSL_A_PATH, 'utf8'));
    const canonA = canonicalize(JSON.parse(fs.readFileSync(REPLAY_A_PATH, 'utf8')));
    const midContRaw = await page.evaluate((sched) => {
      const api = (window as any).__ROBOT_RPG__;
      const clk = (window as any).__TEST_CLOCK__;
      api.reset();
      api.setAutopauseConfig({ dangerousCasts: false, enemyBreak: false, alliedBreak: false, criticalHp: false });
      api.setPlaybackSpeed(1);
      const schedMap = new Map<number, string[]>(sched.map((s) => [s.tick, s.commands]));
      const runUntil = (stopTick: number | null) => {
        if (api.observe().tick === 0) {
          for (const c of schedMap.get(0) ?? []) api.exec(c);
        }
        api.resume();
        while (api.observe().result === 'running') {
          const curT = api.observe().tick;
          if (stopTick !== null && curT >= stopTick) break;
          const nextOrd = sched.find((s) => s.tick > curT)?.tick ?? curT + 5;
          const cap = stopTick !== null ? Math.min(nextOrd, stopTick) : nextOrd;
          const stepCount = Math.max(1, Math.min(5, cap - curT));
          clk.stepMs(stepCount * 100);
          const t = api.observe().tick;
          if (schedMap.has(t) && api.observe().result === 'running') {
            for (const c of schedMap.get(t)!) api.exec(c);
          }
        }
      };
      // Stop at T=160 (mid-flight Manami Barrage shell airborne in v5 tactical-a!)
      runUntil(160);
      const midRep = api.exportReplay();
      const midProjs = api.observe().projectiles.length;
      api.reset();
      api.loadReplay(midRep);
      runUntil(null);
      return { midProjs, finalRep: api.exportReplay() };
    }, schedA);
    expect(midContRaw.midProjs).toBeGreaterThanOrEqual(1);
    expect(canonicalize(midContRaw.finalRep) === canonA).toBe(true);

    // Write browser parity evidence artifact (v5 integration output; artifacts/combat-v5/ stays immutable)
    fs.mkdirSync(INTEGRATION_2D_DIR, { recursive: true });
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const shaFile = (p: string) => createHash('sha256').update(fs.readFileSync(p, 'utf8')).digest('hex');
    fs.writeFileSync(
      path.join(INTEGRATION_2D_DIR, 'browser-parity.json'),
      JSON.stringify(
        {
          commit,
          ruleset: 'tactical-v5',
          contentHashes: {
            tuning: shaFile(path.join(ROOT, 'content', 'combat', 'tuning.json')),
            scenario: shaFile(path.join(ROOT, 'content', 'combat', 'scenario.json')),
          },
          totalComparisons: parityResults.length,
          allMatched: parityResults.every((x) => x.match),
          midFlightVerifiedLoadMatched: true,
          runs: parityResults,
        },
        null,
        2
      ) + '\n'
    );

    expect(parityResults.length).toBe(30);
    expect(errors).toEqual([]);
  });

  test('5. Gate 4: Desktop 1440×900 readability, v5 screenshots (role icons, Aegis, Team Auto, shells, intercept, arc, lunge badges) & forced 520×340 overflow', async ({
    page,
  }) => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    fs.mkdirSync(V5_SCREENSHOT_DIR, { recursive: true });
    const saveShot = async (name: string) => {
      const p1 = path.join(SCREENSHOT_DIR, name);
      await page.screenshot({ path: p1 });
      fs.copyFileSync(p1, path.join(V5_SCREENSHOT_DIR, name));
      const snap = await page.evaluate(() => (window as any).__ROBOT_RPG_LAYOUT__());
      recordLayoutSnapshot(name, snap);
    };
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await installControlledClock(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/?view=2d');
    await waitForBoot(page);
    await assertAllCardsAndSkillsVisible(page);
    await assertHudIntegrity(page, 'desktop_01_start_paused', 'paused');
    await saveShot('desktop_01_start_paused.png');

    // Live-mode frame integrity with active melee zones & projectiles
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.setAutopauseConfig({ dangerousCasts: false, enemyBreak: false, alliedBreak: false, criticalHp: false });
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel');
      api.resume();
      (window as any).__TEST_CLOCK__.pumpTo((window as any).__TEST_CLOCK__.getNow() + 2450, 16);
    });
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.isPaused())).toBe(false);
    await assertHudIntegrity(page, 'desktop_live_mode_frame', 'live');

    // 02: Autopause on Sentinel Cleave at T=61
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.setAutopauseConfig({ dangerousCasts: true, enemyBreak: false, alliedBreak: true, criticalHp: true });
      api.reset();
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel\nmanami move 5.5 7.5');
      api.resume();
      for (let i = 0; i < 65; i++) {
        if (api.isPaused() && api.observe().tick === 21) api.resume();
        if (!api.isPaused()) (window as any).__TEST_CLOCK__.stepMs(100);
        if (api.isPaused() && api.observe().tick === 61) break;
      }
    });
    await expect(page.getByTestId('autopause-banner')).toBeVisible();
    await expect(page.getByTestId('autopause-banner')).toContainText('Frontal Cleave Attack');
    await assertHudIntegrity(page, 'desktop_02_live_a_autopause', 'paused');
    await saveShot('desktop_02_live_a_autopause.png');

    // 03: Airborne elevated arc shells + Mortar Bomb LOCK badge + enemy deadlines
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel\nmanami move 5.5 7.5\nadvance 56\nsimone cast E hound\nmanami cast Q hound\nadvance 16\nkurumi cast E sentinel\nadvance 24\nren cast Q hound\nadvance 20\nmanami cast E 10.3 8\nsimone cast Q kurumi\nadvance 58');
    });
    await assertHudIntegrity(page, 'desktop_03_paused_shells_lock', 'paused');
    await saveShot('desktop_03_paused_shells_lock.png');

    // 04: Aiming Manami Q from @firing_position at Mortar -> INTERCEPTED by wall_south
    const mortarPos = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi focus sentinel\nkurumi channel Q\nren flank mortar\nmanami move @firing_position\nsimone move 11.5 5.3\nadvance 72\nkurumi cast E sentinel\nadvance 24');
      return api.observe().units.find((u: any) => u.id === 'enemy_mortar').body;
    });
    const mScreen = await worldToCanvasClient(page, mortarPos.x, mortarPos.z);
    await page.keyboard.press('3');
    await page.keyboard.press('q');
    await page.mouse.move(mScreen.x, mScreen.y);
    await assertHudIntegrity(page, 'desktop_04_aim_manami_q_intercepted_wall', 'aiming');
    await saveShot('desktop_04_aim_manami_q_intercepted_wall.png');

    // 05: Aiming Manami E from @firing_position -> ARC OVER WALL_SOUTH
    const eTarget = await worldToCanvasClient(page, 17500, 7600);
    await page.keyboard.press('e');
    await page.mouse.move(eTarget.x, eTarget.y);
    await assertHudIntegrity(page, 'desktop_05_aim_manami_e_arc_wall', 'aiming');
    await saveShot('desktop_05_aim_manami_e_arc_wall.png');

    // 06: Aiming Kurumi E lunge interrupt at Sentinel (with INT aim badge!)
    const sentPosA = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel\nmanami move 5.5 7.5\nadvance 56\nsimone cast E hound\nmanami cast Q hound\nadvance 16');
      return api.observe().units.find((u: any) => u.id === 'enemy_sentinel').body;
    });
    const sScreenA = await worldToCanvasClient(page, sentPosA.x, sentPosA.z);
    await page.keyboard.press('2');
    await page.keyboard.press('e');
    await page.mouse.move(sScreenA.x, sScreenA.y);
    await assertHudIntegrity(page, 'desktop_06_aim_kurumi_e_lunge_interrupt', 'aiming');
    await saveShot('desktop_06_aim_kurumi_e_lunge_interrupt.png');

    // 07: Aiming Ren Q lunge strike during Break+Vuln stack (HITS DURING VULN + HITS DURING BROKEN!)
    const sentPosC = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi channel Q 12 8\nkurumi focus sentinel\nren flank sentinel\nmanami move 5.5 5.5\nadvance 56\nmanami cast Q hound\nadvance 16\nkurumi cast E sentinel\nadvance 24\nren cast Q hound\nadvance 24\nmanami cast E 10.3 8\nsimone cast Q kurumi\nadvance 136\nkurumi channel Q 12 8\nsimone cast E sentinel\nadvance 80\nkurumi cast E sentinel\nadvance 16');
      return api.observe().units.find((u: any) => u.id === 'enemy_sentinel').body;
    });
    const sScreenC = await worldToCanvasClient(page, sentPosC.x, sentPosC.z);
    await page.keyboard.press('1');
    await page.keyboard.press('q');
    await page.mouse.move(sScreenC.x, sScreenC.y);
    const renCTip = await page.evaluate(() => ((window as any).__ROBOT_RPG_LAYOUT__().lastAimTooltipLines ?? []).join(' '));
    expect(renCTip).toContain('HITS DURING VULN');
    expect(renCTip).toContain('HITS DURING BROKEN');
    await assertHudIntegrity(page, 'desktop_07_aim_ren_q_lunge_371_stack', 'aiming');
    await saveShot('desktop_07_aim_ren_q_lunge_371_stack.png');

    // 08: Autopause popover + autopause banner + dense aiming
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel');
      api.resume();
      for (let i = 0; i < 65; i++) {
        if (api.isPaused() && api.observe().tick === 21) api.resume();
        if (!api.isPaused()) (window as any).__TEST_CLOCK__.stepMs(100);
        if (api.isPaused() && api.observe().tick === 61) break;
      }
    });
    await page.getByTestId('autopause-settings').click();
    await page.keyboard.press('2');
    await page.keyboard.press('e');
    const denseSent = await page.evaluate(() => (window as any).__ROBOT_RPG__.observe().units.find((u: any) => u.id === 'enemy_sentinel').body);
    const denseSentScreen = await worldToCanvasClient(page, denseSent.x, denseSent.z);
    await page.mouse.move(denseSentScreen.x, denseSentScreen.y);
    await assertHudIntegrity(page, 'desktop_08_settings_banner_aim_dense', 'aiming');
    await saveShot('desktop_08_settings_banner_aim_dense.png');

    // 09: Team Auto Mode ON + directional Aegis Bulwark active mid-battle!
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('team_auto on\nmanami tactic aggressive\nadvance 50');
    });
    await expect(page.getByTestId('team-auto-toggle')).toHaveText('TEAM AUTO: ON');
    await assertHudIntegrity(page, 'desktop_09_team_auto_aegis_live', 'paused');
    await saveShot('desktop_09_team_auto_aegis_live.png');

    // Forced 520×340 overflow DOM fallback check (§11.2 #4)
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi channel Q 12 8\nkurumi focus sentinel\nren flank sentinel');
      api.resume();
      for (let i = 0; i < 65; i++) {
        if (api.isPaused() && api.observe().tick === 21) api.resume();
        if (!api.isPaused()) (window as any).__TEST_CLOCK__.stepMs(100);
        if (api.isPaused() && api.observe().tick === 61) break;
      }
    });
    await page.setViewportSize({ width: 520, height: 340 });
    await page.getByTestId('combat-canvas').focus();
    await page.keyboard.press('Home');
    await page.keyboard.press('2');
    await page.keyboard.press('e');
    const tinySentPt = await worldToCanvasClient(page, denseSent.x, denseSent.z);
    await page.evaluate(({ x, y }) => {
      const canvas = document.querySelector('[data-testid="combat-canvas"]') as HTMLCanvasElement;
      canvas.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y, bubbles: true }));
    }, tinySentPt);
    const overflowCheck = await page.evaluate(() => {
      const layout = (window as any).__ROBOT_RPG_LAYOUT__();
      const domFallback = document.querySelector('[data-testid="overflow-fallback"]') as HTMLElement | null;
      return {
        overflowCount: layout.overflowList.length,
        target: layout.overflowRenderTarget,
        domVisible: domFallback ? !domFallback.classList.contains('hidden') : false,
        domText: domFallback?.innerText ?? domFallback?.textContent ?? '',
      };
    });
    expect(overflowCheck.overflowCount).toBeGreaterThan(0);
    expect(overflowCheck.target).toBe('dom');
    expect(overflowCheck.domVisible).toBe(true);
    expect(overflowCheck.domText).toContain('OVERFLOW DETAILS');
    expect(overflowCheck.domText).toContain('HP ');
    expect(overflowCheck.domText).toContain('Frontal Cleave Attack');
    expect(overflowCheck.domText).toContain('HIT');
    expect(overflowCheck.domText).toContain('Mark: Kurumi');
    expect(overflowCheck.domText).toContain('INTERRUPTS');
    await page.setViewportSize({ width: 1440, height: 900 });

    expect(errors).toEqual([]);
  });

  test('6. Gate 4: Laptop 1280×720 readability, zero outer monitor overflow, low cover & 5 screenshots', async ({
    page,
  }) => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    fs.mkdirSync(V5_SCREENSHOT_DIR, { recursive: true });
    const saveShot = async (name: string) => {
      const p1 = path.join(SCREENSHOT_DIR, name);
      await page.screenshot({ path: p1 });
      fs.copyFileSync(p1, path.join(V5_SCREENSHOT_DIR, name));
      const snap = await page.evaluate(() => (window as any).__ROBOT_RPG_LAYOUT__());
      recordLayoutSnapshot(name, snap);
    };
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await installControlledClock(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/?view=2d');
    await waitForBoot(page);
    await assertAllCardsAndSkillsVisible(page);
    await assertHudIntegrity(page, 'laptop_01_start_paused', 'paused');
    await saveShot('laptop_01_start_paused.png');

    // Laptop 02: Autopause on Mortar Bomb at T=101
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      const clk = (window as any).__TEST_CLOCK__;
      api.reset();
      api.setAutopauseConfig({ dangerousCasts: true, enemyBreak: false, alliedBreak: true, criticalHp: true });
      api.setPlaybackSpeed(1);
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel\nmanami move 5.5 7.5');
      api.resume();
      for (let i = 0; i < 110; i++) {
        if (api.isPaused() && (api.observe().tick === 21 || api.observe().tick === 61)) api.resume();
        if (!api.isPaused()) clk.stepMs(100);
        if (api.isPaused() && api.observe().tick === 101) break;
      }
    });
    await expect(page.getByTestId('autopause-banner')).toContainText('Arcing Area Bomb');
    await assertHudIntegrity(page, 'laptop_02_live_a_autopause', 'paused');
    await saveShot('laptop_02_live_a_autopause.png');

    // Laptop 03: Crowded melee with vulnerability, healing & active projectiles
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel\nmanami move 5.5 7.5\nadvance 56\nsimone cast E hound\nmanami cast Q hound\nadvance 16\nkurumi cast E sentinel\nadvance 24\nren cast Q hound\nadvance 20\nmanami cast E 10.3 8\nsimone cast Q kurumi\nadvance 18');
    });
    await assertHudIntegrity(page, 'laptop_03_paused_crowded_vuln_heal', 'paused');
    await saveShot('laptop_03_paused_crowded_vuln_heal.png');

    // Laptop 04: Low-cover diagnostic M aiming Manami Q through cover_north -> COVERED -30%
    const mMortar = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi focus sentinel\nkurumi channel Q 12 8\nren flank mortar\nmanami move 11.2 9.3\nsimone move 11.5 5.3\nadvance 72\nkurumi cast E sentinel\nadvance 44');
      return api.observe().units.find((u: any) => u.id === 'enemy_mortar').body;
    });
    const mMortarScreen = await worldToCanvasClient(page, mMortar.x, mMortar.z);
    await page.keyboard.press('3');
    await page.keyboard.press('q');
    await page.mouse.move(mMortarScreen.x, mMortarScreen.y);
    const covTip = await page.evaluate(() => ((window as any).__ROBOT_RPG_LAYOUT__().lastAimTooltipLines ?? []).join(' '));
    expect(covTip).toContain('cover_north');
    await assertHudIntegrity(page, 'laptop_04_aim_manami_q_cover', 'aiming');
    await saveShot('laptop_04_aim_manami_q_cover.png');

    // Laptop 05: Dense post-confirmation Tactical A at T=72 right after `kurumi cast E sentinel` (zero monitor overflow, tabs clickable!)
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec(
        'kurumi channel Q\nkurumi focus sentinel\nren flank sentinel\nmanami move 5.5 7.5\nadvance 56\nsimone cast E hound\nmanami cast Q hound\nadvance 16\nkurumi cast E sentinel'
      );
    });
    await assertHudIntegrity(page, 'laptop_05_after_cast_dense', 'paused');
    await saveShot('laptop_05_after_cast_dense.png');

    expect(errors).toEqual([]);
  });

  test('7. Regression: live sub-tick lunge aiming never throws BigInt RangeError; camera stays bounded & REFIT recovers cleanly', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await installControlledClock(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/?view=2d');
    await waitForBoot(page);

    // 1. Live sub-tick interpolation while aiming a lunge skill (Kurumi E & Ren Q) MUST NOT throw BigInt RangeError
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.setAutopauseConfig({ dangerousCasts: false, enemyBreak: false, alliedBreak: false, criticalHp: false });
      api.exec('kurumi focus sentinel\nren flank sentinel\nadvance 45');
    });
    const sentPos = await page.evaluate(() =>
      (window as any).__ROBOT_RPG__.observe().units.find((u: any) => u.id === 'enemy_sentinel').body
    );
    const sentScr = await worldToCanvasClient(page, sentPos.x, sentPos.z);

    await page.keyboard.press('2');
    await page.keyboard.press('e');
    await page.mouse.move(sentScr.x, sentScr.y);

    // Resume live playback and pump sub-tick frames (alpha = 0.25, 0.5, 0.75) while Kurumi is moving & aiming E lunge
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      const clk = (window as any).__TEST_CLOCK__;
      api.setPlaybackSpeed(1);
      api.resume();
      clk.stepMs(100);
      clk.stepMs(35);
      clk.stepMs(35);
      clk.stepMs(35);
    });
    const liveTip = await page.evaluate(() => ((window as any).__ROBOT_RPG_LAYOUT__().lastAimTooltipLines ?? []).join(' '));
    expect(liveTip).toContain('Counter-Bash');
    expect(liveTip).toContain('LUNGE');

    await page.keyboard.press('Escape');
    await page.evaluate(() => (window as any).__ROBOT_RPG__.pause());

    // 2. Camera clamping under aggressive wheel zoom at side edge + held pan key + blur + REFIT recovery
    const fitted = await page.evaluate(() => ({ ...(window as any).__ROBOT_RPG_LAYOUT__().camera }));
    const canvas = page.locator('[data-testid="combat-canvas"]');
    const box = (await canvas.boundingBox())!;

    // Repeated wheel zoom near right/left edges + horizontal-only wheel (deltaY = 0)
    await page.mouse.move(box.x + box.width - 12, box.y + 40);
    for (let i = 0; i < 35; i++) {
      await page.mouse.wheel(0, -240);
    }
    for (let i = 0; i < 35; i++) {
      await page.mouse.wheel(0, 240);
    }
    await page.mouse.wheel(300, 0);

    // Hold 'd' and pump camera frames, then simulate losing focus (window blur) so keyup is missed
    await canvas.focus();
    await page.keyboard.down('d');
    await page.evaluate(() => {
      const clk = (window as any).__TEST_CLOCK__;
      for (let i = 0; i < 40; i++) clk.stepMs(100);
    });
    const clampedCam = await page.evaluate(() => ({ ...(window as any).__ROBOT_RPG_LAYOUT__().camera }));
    expect(clampedCam.centerX).toBeGreaterThanOrEqual(-6000);
    expect(clampedCam.centerX).toBeLessThanOrEqual(30000);
    expect(clampedCam.centerZ).toBeGreaterThanOrEqual(-4000);
    expect(clampedCam.centerZ).toBeLessThanOrEqual(20000);

    // Trigger blur without keyup, then click REFIT and pump more frames -> camera MUST stay fitted and NOT drift!
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.locator('#btn-refit').click();
    await page.evaluate(() => {
      const clk = (window as any).__TEST_CLOCK__;
      for (let i = 0; i < 10; i++) clk.stepMs(100);
    });
    const afterRefit = await page.evaluate(() => ({ ...(window as any).__ROBOT_RPG_LAYOUT__().camera }));
    expect(Math.abs(afterRefit.centerX - fitted.centerX)).toBeLessThan(2);
    expect(Math.abs(afterRefit.centerZ - fitted.centerZ)).toBeLessThan(2);
    expect(Math.abs(afterRefit.pxPerMm - fitted.pxPerMm)).toBeLessThan(0.0005);

    // Ctrl+D browser shortcut must NOT stick panning
    await canvas.focus();
    await page.keyboard.down('Control');
    await page.keyboard.down('d');
    await page.keyboard.up('Control');
    await page.evaluate(() => {
      const clk = (window as any).__TEST_CLOCK__;
      for (let i = 0; i < 10; i++) clk.stepMs(100);
    });
    const afterCtrlD = await page.evaluate(() => ({ ...(window as any).__ROBOT_RPG_LAYOUT__().camera }));
    expect(Math.abs(afterCtrlD.centerX - fitted.centerX)).toBeLessThan(2);

    expect(errors).toEqual([]);
  });
});
