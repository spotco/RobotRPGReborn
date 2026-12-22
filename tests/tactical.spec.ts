import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect, Page, test } from '@playwright/test';

const ROOT = process.cwd();
const SCREENSHOT_DIR = path.join(ROOT, 'tmp', 'screenshots');
const REPLAY_A_PATH = path.join(ROOT, 'artifacts', 'combat-v3', 'tactical-a.replay.json');
const REPLAY_B_PATH = path.join(ROOT, 'artifacts', 'combat-v3', 'tactical-b.replay.json');
const OWNER_REPLAY_PATH = path.join(ROOT, 'artifacts', 'combat-v3', 'owner-first-play.replay.json');
const DSL_A_PATH = path.join(ROOT, 'artifacts', 'combat-v3', 'tactical-a.dsl');
const DSL_B_PATH = path.join(ROOT, 'artifacts', 'combat-v3', 'tactical-b.dsl');

const REQUIRED_TEST_IDS = [
  'pause-toggle',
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
  'restart-btn',
  'objective-text',
];

const ALL_SKILLS: Array<[string, string, string]> = [
  ['ally_ren', 'Back Melee Attack', 'Dash Forward Attack'],
  ['ally_kurumi', 'AoE Taunt Channel', 'Interrupt Melee Attack'],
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

/**
 * Install controlled monotonic `performance.now` / `requestAnimationFrame` pump before navigation.
 */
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

function buildBaseBReplayAtTick(endTick: number): any {
  const tmpBaseDir = path.join(ROOT, 'tmp', `base-b-${endTick}`);
  fs.mkdirSync(tmpBaseDir, { recursive: true });
  const baseTuning = JSON.parse(fs.readFileSync(path.join(ROOT, 'content', 'combat', 'tuning.json'), 'utf8'));
  const baseScenario = JSON.parse(fs.readFileSync(path.join(ROOT, 'content', 'combat', 'scenario.json'), 'utf8'));
  baseTuning.skills.mortar_bomb.initialReadyTick = 40;
  baseTuning.skills.hound_bite.initialReadyTick = 60;
  baseScenario.obstacles = [
    { id: 'wall_north', kind: 'high', minX: 9200, maxX: 10500, minZ: 1600, maxZ: 3900, height: 2600, maxHp: 0 },
    { id: 'wall_south', kind: 'high', minX: 9200, maxX: 10500, minZ: 12100, maxZ: 14400, height: 2600, maxHp: 0 },
    { id: 'cover_north', kind: 'low', minX: 14500, maxX: 16400, minZ: 4000, maxZ: 4900, height: 800, maxHp: 105 },
    { id: 'cover_south', kind: 'low', minX: 12600, maxX: 14400, minZ: 9600, maxZ: 10500, height: 800, maxHp: 105 },
  ];
  baseScenario.anchors.south_route = { x: 10900, z: 11000 };
  baseScenario.anchors.firing_position = { x: 6800, z: 10200 };

  const tPath = path.join(tmpBaseDir, 'tuning.json');
  const sPath = path.join(tmpBaseDir, 'scenario.json');
  const dPath = path.join(tmpBaseDir, `b${endTick}.dsl`);
  const stPath = path.join(tmpBaseDir, 'session.json');
  const rPath = path.join(tmpBaseDir, `b${endTick}.replay.json`);
  fs.writeFileSync(tPath, JSON.stringify(baseTuning));
  fs.writeFileSync(sPath, JSON.stringify(baseScenario));

  const lines = [
    'kurumi focus sentinel',
    'kurumi channel Q',
    'ren flank mortar',
    'manami focus mortar',
    'simone move 11.5 5.3',
    'advance 72',
    'kurumi cast E sentinel',
    'advance 24',
    'simone cast E mortar',
    'manami cast Q mortar',
    'advance 48',
    'simone cast Q kurumi',
    'advance 12',
    'manami cast E 17.8 8',
    'advance 24',
    'ren cast Q mortar',
    'advance 24',
    'simone move 5.8 5.3',
    'advance 12',
    'kurumi move 5.8 8',
    'advance 4',
    'manami move 6 10.5',
    'ren flank sentinel',
    'advance 48',
    'manami cast Q hound',
    'advance 40',
    'kurumi focus sentinel',
    'advance 28',
    'kurumi cast E sentinel',
    'simone cast Q kurumi',
    'advance 8',
    'ren cast Q sentinel',
    'advance 72',
    'simone cast E sentinel',
    'advance 16',
    'manami cast Q hound',
    'advance 64',
    'manami cast E 8 8',
  ];
  if (endTick > 496) {
    lines.push(`advance ${endTick - 496}`);
  }
  fs.writeFileSync(dPath, lines.join('\n'));
  execFileSync(
    process.execPath,
    ['dist/combat-cli.mjs', 'run', dPath, '--tuning', tPath, '--scenario', sPath, '--state', stPath, '--json'],
    { cwd: ROOT }
  );
  execFileSync(
    process.execPath,
    ['dist/combat-cli.mjs', 'export-replay', rPath, '--state', stPath, '--json'],
    { cwd: ROOT }
  );
  const obj = JSON.parse(fs.readFileSync(rPath, 'utf8'));
  expect(obj.endTick).toBe(endTick);
  return obj;
}

/**
 * Strict HUD, zero outer monitor overflow, and mathematical layout clearance verification (§4.4).
 * - REQUIRES window.__ROBOT_RPG_LAYOUT__ to exist (never silently skips!)
 * - Checks 4 px minimum gap between all placed boxes & against ALL visible DOM exclusions
 * - Checks 12 px minimum clearance for routine floats vs telegraphs/aim tooltip
 * - Checks body disk exclusions
 * - Checks monitorOverflow === 0 AND all active enemy deadline cards fully visible inside #action-monitor
 */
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

      // Browser hit-test occlusion check: verify pinned controls & EVERY visible enemy row are unobstructed!
      const hitTestTestIds = [
        'flank-button',
        'pause-toggle',
        'autopause-settings',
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

      // Zero ellipsis on essential data
      const noEllipsisSelectors = ['.skill-name', '.skill-meta', '.card-action', '.mon-loc', '.mon-skill-top span'];
      for (const sel of noEllipsisSelectors) {
        document.querySelectorAll<HTMLElement>(sel).forEach((el) => {
          const cs = getComputedStyle(el);
          if (cs.textOverflow === 'ellipsis') {
            issues.push(`Ellipsis used on ${sel}: "${el.textContent?.trim()}"`);
          }
        });
      }

      // STRICT zero outer Action Monitor overflow (`monitorOverflow === 0`)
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

      // REQUIRED layout solver hook (NEVER silently skip!)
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
        return (px - cx) ** 2 + (py - cy) ** 2;
      };
      const maxDistSqPtRect = (px: number, py: number, r: { x: number; y: number; w: number; h: number }) => {
        const dx = Math.max(Math.abs(px - r.x), Math.abs(px - (r.x + r.w)));
        const dy = Math.max(Math.abs(py - r.y), Math.abs(py - (r.y + r.h)));
        return dx * dx + dy * dy;
      };
      const distSqPtSeg = (px: number, py: number, ax: number, ay: number, bx: number, by: number) => {
        const dx = bx - ax;
        const dy = by - ay;
        const lenSq = dx * dx + dy * dy;
        if (lenSq <= 1e-9) return (px - ax) ** 2 + (py - ay) ** 2;
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
        return (px - (ax + t * dx)) ** 2 + (py - (ay + t * dy)) ** 2;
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
        const dx = bx - ax;
        const dy = by - ay;
        let t0 = 0;
        let t1 = 1;
        if (Math.abs(dx) <= 1e-9) {
          if (ax < minX || ax > maxX) return false;
        } else {
          const tx1 = (minX - ax) / dx;
          const tx2 = (maxX - ax) / dx;
          t0 = Math.max(t0, Math.min(tx1, tx2));
          t1 = Math.min(t1, Math.max(tx1, tx2));
          if (t0 > t1) return false;
        }
        if (Math.abs(dy) <= 1e-9) {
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
      const inArc = (ang: number, start: number, end: number) => {
        const twoPi = Math.PI * 2;
        const diff = (((ang - start) % twoPi) + twoPi) % twoPi;
        return diff <= end - start + 1e-9;
      };
      const hitsContour = (
        r: { x: number; y: number; w: number; h: number },
        c: (typeof contours)[number],
        pad = 2
      ) => {
        if (c.kind === 'circle') {
          const minD2 = distSqPtRect(c.cx, c.cy, r);
          const maxD2 = maxDistSqPtRect(c.cx, c.cy, r);
          const outer = c.r + pad;
          const inner = Math.max(0, c.r - pad);
          return minD2 <= outer * outer && maxD2 >= inner * inner;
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
          if (distSqPtRect(c.ox, c.oy, r) > outer * outer) return false;
          if (maxDistSqPtRect(c.ox, c.oy, r) < inner * inner) return false;
          const corners: Array<[number, number]> = [
            [r.x, r.y],
            [r.x + r.w, r.y],
            [r.x, r.y + r.h],
            [r.x + r.w, r.y + r.h],
          ];
          for (const [cx, cy] of corners) {
            const d = Math.hypot(cx - c.ox, cy - c.oy);
            if (d >= inner && d <= outer && inArc(Math.atan2(cy - c.oy, cx - c.ox), c.startAngle, c.endAngle)) return true;
          }
          const hEdges: Array<[number, number, number]> = [
            [r.y, r.x, r.x + r.w],
            [r.y + r.h, r.x, r.x + r.w],
          ];
          for (const [ey, xMin, xMax] of hEdges) {
            const dy = ey - c.oy;
            const disc = c.r * c.r - dy * dy;
            if (disc < 0) continue;
            const sq = Math.sqrt(disc);
            for (const ix of [c.ox - sq, c.ox + sq]) {
              if (ix >= xMin && ix <= xMax && inArc(Math.atan2(dy, ix - c.ox), c.startAngle, c.endAngle)) return true;
            }
          }
          const vEdges: Array<[number, number, number]> = [
            [r.x, r.y, r.y + r.h],
            [r.x + r.w, r.y, r.y + r.h],
          ];
          for (const [ex, yMin, yMax] of vEdges) {
            const dx = ex - c.ox;
            const disc = c.r * c.r - dx * dx;
            if (disc < 0) continue;
            const sq = Math.sqrt(disc);
            for (const iy of [c.oy - sq, c.oy + sq]) {
              if (iy >= yMin && iy <= yMax && inArc(Math.atan2(iy - c.oy, dx), c.startAngle, c.endAngle)) return true;
            }
          }
          return false;
        }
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
        const outer = c.r + pad;
        const inner = Math.max(0, c.r - pad);
        if (minD2 > outer * outer) return false;
        const maxD2 = Math.max(...corners.map(([cx, cy]) => distSqPtSeg(cx, cy, c.ax, c.ay, c.bx, c.by)));
        return maxD2 >= inner * inner;
      };

      const isTaOrAim = (k: string) =>
        k === 'aim_tooltip' || k === 'enemy_telegraph' || k === 'ally_telegraph';

      for (let i = 0; i < placed.length; i++) {
        const a = placed[i];
        // Pairwise box clearance (4 px minimum gap, or 12 px routine vs telegraph/aim!)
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
        // Check against ALL visible DOM exclusions (4 px gap!)
        for (const d of domEx) {
          if (overlaps(a, d, 4 - 0.01)) {
            issues.push(`Canvas label violates 4px DOM gap vs ${d.id}: ${a.id}`);
          }
        }
        // Check against body disk exclusions
        for (const disk of disks) {
          if (hitsDisk(a, disk)) {
            issues.push(`Canvas label overlaps body/facing disk: ${a.id}`);
          }
        }
        // Check against ALL intact obstacle exclusions (4 px gap!)
        for (const ob of obsEx) {
          if (overlaps(a, ob, 4 - 0.01)) {
            issues.push(`Canvas label overlaps intact obstacle: ${a.id}`);
          }
        }
        // Check against ALL danger contours — ZERO contour relaxation allowed for ANY label!
        if (a.relaxedContour) {
          issues.push(`Label illegally relaxed danger contour: ${a.id}`);
        }
        for (const dc of contours) {
          if (hitsContour(a, dc, 2)) {
            issues.push(`Canvas label crosses ${dc.kind} danger contour: ${a.id}`);
          }
        }
      }

      if (overflowList.length > 0) {
        issues.push(`Unplaced overflow labels: ${overflowList.map((o) => o.id).join(', ')}`);
      }
      for (const s of suppressed) {
        if (s.kind !== 'routine_float') {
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
    // Cost + readiness visible TOGETHER on every button!
    await expect(qBtn).toContainText(/\d+\s*EN\s*·/);
    await expect(eBtn).toContainText(/\d+\s*EN\s*·/);
  }
}

async function worldToCanvasClient(page: Page, xMm: number, zMm: number): Promise<{ x: number; y: number }> {
  return page.evaluate(
    ({ x, z }) => {
      const canvas = document.querySelector('[data-testid="combat-canvas"]') as HTMLCanvasElement;
      const rect = canvas.getBoundingClientRect();
      const api = (window as unknown as { __ROBOT_RPG__: any }).__ROBOT_RPG__;
      const obs = api.observe();
      const layout = (window as unknown as { __ROBOT_RPG_LAYOUT__: () => any }).__ROBOT_RPG_LAYOUT__();
      if (layout.camera) {
        return {
          x: rect.left + rect.width / 2 + (x - layout.camera.centerX) * layout.camera.pxPerMm,
          y: rect.top + rect.height / 2 + (z - layout.camera.centerZ) * layout.camera.pxPerMm,
        };
      }
      const safe = layout.safeBounds;
      const scale = Math.min((safe.w * 0.9) / obs.arena.width, (safe.h * 0.9) / obs.arena.depth);
      const viewCenterX = safe.x + safe.w / 2;
      const viewCenterY = safe.y + safe.h / 2;
      const offsetPxX = rect.width / 2 - viewCenterX;
      const offsetPxY = rect.height / 2 - viewCenterY;
      const camX = obs.arena.width / 2 + offsetPxX / scale;
      const camZ = obs.arena.depth / 2 + offsetPxY / scale;
      return {
        x: rect.left + rect.width / 2 + (x - camX) * scale,
        y: rect.top + rect.height / 2 + (z - camZ) * scale,
      };
    },
    { x: xMm, z: zMm }
  );
}

test.describe('Tactical Combat v3.1 — Clock, Autopause, Parity, Readability & E2E Screenshots', () => {
  test('1. Boot defaults, speed controls, Flank button, keyboard a11y, inspector & dead-enemy clear', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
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
      };
    });
    expect(init.version).toBe('3.0.0');
    expect(init.ruleset).toBe('tactical-v3');
    expect(init.paused).toBe(true);
    expect(init.speed).toBe(1);
    expect(init.ap).toEqual({ dangerousCasts: true, enemyBreak: false, alliedBreak: true, criticalHp: true });
    expect(init.lastAp).toBeNull();
    expect(init.tick).toBe(0);

    // Speed buttons (0.25x, 0.5x, 1x default, 2x, 4x) and [ / ] clamping
    await expect(page.getByTestId('playback-speed-1')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#time-legend')).toHaveText('10t = 1.0 sim s = 1.0 real s @1×');
    await page.keyboard.press(']');
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.getPlaybackSpeed())).toBe(2);
    await page.keyboard.press(']');
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.getPlaybackSpeed())).toBe(4);
    await expect(page.getByTestId('playback-speed-4')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#time-legend')).toHaveText('10t = 1.0 sim s = 0.25 real s @4×');
    await page.keyboard.press(']'); // clamped at 4x
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.getPlaybackSpeed())).toBe(4);
    await page.getByTestId('playback-speed-0.25').click();
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.getPlaybackSpeed())).toBe(0.25);
    await page.keyboard.press('['); // clamped at 0.25x
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.getPlaybackSpeed())).toBe(0.25);
    await page.getByTestId('playback-speed-0.5').click();
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.getPlaybackSpeed())).toBe(0.5);
    await page.getByTestId('playback-speed-4').click();
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.getPlaybackSpeed())).toBe(4);
    await page.getByTestId('playback-speed-1').click();
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.getPlaybackSpeed())).toBe(1);

    // Keyboard accessibility inside Autopause popover: Tab traverses WITHOUT toggling pause; Space toggles switch WITHOUT resuming; Escape returns focus!
    await page.getByTestId('autopause-settings').click();
    const firstSwitch = page.getByTestId('autopause-dangerousCasts');
    await firstSwitch.focus();
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.isPaused())).toBe(true);
    await expect(page.getByTestId('autopause-enemyBreak')).toBeFocused();
    await page.keyboard.press('Space');
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.isPaused())).toBe(true);
    await expect(page.getByTestId('autopause-enemyBreak')).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('autopause-settings')).toBeFocused();
    // Restore default enemyBreak = false
    await page.evaluate(() => (window as any).__ROBOT_RPG__.setAutopauseConfig({ enemyBreak: false }));

    // Invalid API setters throw RangeError / TypeError atomically (including Symbol key!)
    const errChecks = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      let speedErr = '';
      let patchErr = '';
      let symErr = '';
      try { api.setPlaybackSpeed(3); } catch (e: any) { speedErr = e.name; }
      try { api.setAutopauseConfig({ badKey: true }); } catch (e: any) { patchErr = e.name; }
      try { api.setAutopauseConfig({ [Symbol('x')]: true }); } catch (e: any) { symErr = e.name; }
      return { speedErr, patchErr, symErr, cfg: api.getAutopauseConfig() };
    });
    expect(errChecks.speedErr).toBe('RangeError');
    expect(errChecks.patchErr).toBe('TypeError');
    expect(errChecks.symErr).toBe('TypeError');
    expect(errChecks.cfg).toEqual({ dangerousCasts: true, enemyBreak: false, alliedBreak: true, criticalHp: true });

    // Unit Inspector shows exact EN/maxEN, skills, statuses, queue & connections!
    await expect(page.getByTestId('unit-inspector')).toBeVisible();
    await expect(page.getByTestId('pilot-card-ally_ren')).toContainText('100/100');

    // Flank button mirrors F, Shift-queues, Unit Inspector shows FIFO queued command AND canvas renders queue_badge!
    await expect(page.getByTestId('flank-button')).toContainText('Flank Sentinel (F)');
    await page.getByTestId('flank-button').click();
    await page.keyboard.down('Shift');
    await page.getByTestId('flank-button').click();
    await page.keyboard.up('Shift');
    await expect(page.getByTestId('unit-inspector')).toContainText('1. FLANK Sentinel');
    const hasQueueBadge = await page.evaluate(() => {
      const layout = (window as any).__ROBOT_RPG_LAYOUT__();
      return layout.placed.some((p: any) => p.kind === 'queue_badge');
    });
    expect(hasQueueBadge).toBe(true);

    // Allied inspection MUST stay on ally AND MUST NOT break Flank enemy target!
    await page.locator('[data-inspect-id="ally_kurumi"]').click();
    await expect(page.getByTestId('unit-inspector')).toContainText('Kurumi (ALLY)');
    await expect(page.getByTestId('flank-button')).toContainText('Flank Sentinel (F)');

    // Keyboard-safe enemy monitor row: Space inspects without resuming; focus persists across ticks!
    const sentRow = page.locator('[data-enemy-monitor="enemy_sentinel"]');
    await sentRow.focus();
    await page.keyboard.press('Space');
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.isPaused())).toBe(true);
    await expect(page.getByTestId('unit-inspector')).toContainText('Sentinel (ENEMY)');
    await page.evaluate(() => (window as any).__ROBOT_RPG__.exec('advance 2'));
    const focusedAfterTick = await page.evaluate(
      () => document.activeElement?.getAttribute('data-enemy-monitor') ?? null
    );
    expect(focusedAfterTick).toBe('enemy_sentinel');

    // HITS tab focus & Tab traversal must NOT toggle combat pause!
    await page.getByTestId('tab-hits').click();
    await page.getByTestId('tab-hits').focus();
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.isPaused())).toBe(true);
    await expect(page.getByTestId('recent-hits')).toBeFocused();
    await page.getByTestId('tab-inspect').click();

    // Select Kurumi (2), activate Q (aura), arm E then cancel with Esc
    await page.keyboard.press('2');
    await page.keyboard.press('q');
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.observe().units.find((u: any) => u.id === 'ally_kurumi').actions.aura !== null)).toBe(true);
    await page.keyboard.press('e');
    await expect(page.locator('#context-hint')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#context-hint')).toBeHidden();

    // Load victory replay -> Flank button disabled when no living enemies remain
    const replayA = JSON.parse(fs.readFileSync(REPLAY_A_PATH, 'utf8'));
    await page.evaluate((r) => (window as any).__ROBOT_RPG__.loadReplay(r), replayA);
    await expect(page.getByTestId('flank-button')).toBeDisabled();

    // Failed loadReplay MUST be atomic (preserve live encounter & exported replay!)
    const atomicCheck = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('ren flank sentinel\nadvance 5');
      const before = JSON.stringify(api.exportReplay());
      let threw = false;
      try {
        api.loadReplay({ schemaVersion: 3, corrupted: true });
      } catch {
        threw = true;
      }
      const after = JSON.stringify(api.exportReplay());
      return { threw, equal: before === after, tick: api.observe().tick };
    });
    expect(atomicCheck).toEqual({ threw: true, equal: true, tick: 5 });

    // Verified load preserves tab speed & autopause preferences
    await page.evaluate(
      (r) => {
        const api = (window as any).__ROBOT_RPG__;
        api.setPlaybackSpeed(2);
        api.setAutopauseConfig({ enemyBreak: true });
        api.loadReplay(r);
      },
      replayA
    );
    const prefsAfterLoad = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      return { speed: api.getPlaybackSpeed(), ap: api.getAutopauseConfig() };
    });
    expect(prefsAfterLoad.speed).toBe(2);
    expect(prefsAfterLoad.ap.enemyBreak).toBe(true);

    // Camera pan / wheel zoom / Home refit MUST measurably change and restore projection!
    await page.getByTestId('play-again-btn').click();
    const camInit = await page.evaluate(() => (window as any).__ROBOT_RPG_LAYOUT__().camera);
    const pInit = await worldToCanvasClient(page, 12000, 8000);
    await page.keyboard.down('d');
    await page.waitForTimeout(120);
    await page.keyboard.up('d');
    const pAfterPan = await worldToCanvasClient(page, 12000, 8000);
    expect(pAfterPan.x).toBeLessThan(pInit.x - 5);
    const canvasBox = await page.getByTestId('combat-canvas').boundingBox();
    expect(canvasBox).not.toBeNull();
    await page.mouse.move(canvasBox!.x + canvasBox!.width / 2, canvasBox!.y + canvasBox!.height / 2);
    await page.mouse.wheel(0, -240);
    const camAfterZoom = await page.evaluate(() => (window as any).__ROBOT_RPG_LAYOUT__().camera);
    expect(camAfterZoom.pxPerMm).toBeGreaterThan(camInit.pxPerMm * 1.05);
    await page.keyboard.press('Home');
    const camAfterHome = await page.evaluate(() => (window as any).__ROBOT_RPG_LAYOUT__().camera);
    const pAfterHome = await worldToCanvasClient(page, 12000, 8000);
    expect(Math.abs(camAfterHome.pxPerMm - camInit.pxPerMm)).toBeLessThan(1e-4);
    expect(Math.abs(pAfterHome.x - pInit.x)).toBeLessThan(1.5);
    expect(Math.abs(pAfterHome.y - pInit.y)).toBeLessThan(1.5);

    expect(errors).toEqual([]);
  });

  test('2. Controlled monotonic clock: 9 vs 10 ticks, 5-step cap, speed switch, redundant & hidden resume', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));

    await installControlledClock(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await waitForBoot(page);

    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.setAutopauseConfig({ dangerousCasts: false, enemyBreak: false, alliedBreak: false, criticalHp: false });
    });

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
          clk.pumpTo(start + 10 * intv - 1, 10);
          const before = api.observe().tick;
          clk.pumpTo(start + 10 * intv, 10);
          const after = api.observe().tick;
          return { before, after };
        },
        { spd: speed, intv: interval }
      );
      expect(res.before, `speed ${speed}x 1ms short`).toBe(9);
      expect(res.after, `speed ${speed}x exact 10th`).toBe(10);
    }

    // 5-step cap + carry + half-interval switch + pause freeze + redundant resume credit + hidden resume refusal!
    const checks = await page.evaluate(() => {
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

      // Half-interval switch 0.25x -> 0.5x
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

      // Redundant resume MUST preserve accrued credit (90ms + redundant resume + 10ms -> advances!)
      api.reset();
      api.setPlaybackSpeed(1);
      api.resume();
      const r0 = clk.getNow();
      clk.jumpTo(r0 + 90);
      api.resume(); // redundant while running!
      clk.jumpTo(r0 + 100);
      const afterRedundant = api.observe().tick;

      // Pause freeze + no catch-up
      api.pause();
      clk.jumpTo(r0 + 5000);
      const frozen = api.observe().tick;
      api.resume();
      clk.jumpTo(r0 + 5000);
      const resumedImmediate = api.observe().tick;

      // Hidden resume refusal
      api.pause();
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      api.resume();
      const hiddenPaused = api.isPaused();
      Object.defineProperty(document, 'hidden', { value: false, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      clk.jumpTo(r0 + 6000);
      const afterReturnWithoutResume = api.observe().tick;

      return {
        afterCap,
        afterCarry,
        midTick,
        justBefore,
        justAfter,
        afterRedundant,
        frozen,
        resumedImmediate,
        hiddenPaused,
        afterReturnWithoutResume,
      };
    });

    expect(checks).toEqual({
      afterCap: 5,
      afterCarry: 7,
      midTick: 0,
      justBefore: 0,
      justAfter: 1,
      afterRedundant: 1,
      frozen: 1,
      resumedImmediate: 1,
      hiddenPaused: true,
      afterReturnWithoutResume: 1,
    });
    expect(errors).toEqual([]);
  });

  test('3. Autopause opening (T=21, 61, 101), DSL reset+autopause, zero-step advance pause & stationary aim resolver', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));

    await installControlledClock(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await waitForBoot(page);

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
        if (stops.length === 1) {
          await expect(page.getByTestId('autopause-banner')).toBeVisible();
          await page.keyboard.press('Space');
          await expect(page.getByTestId('autopause-banner')).toBeHidden();
        } else if (stops.length === 2) {
          // Test banner Resume button click directly!
          await page.getByTestId('autopause-resume').click();
          await expect(page.getByTestId('autopause-banner')).toBeHidden();
        } else {
          break;
        }
      }
    }

    expect(stops.map((s) => s.tick)).toEqual([21, 61, 101]);
    expect(stops.map((s) => s.eventTick)).toEqual([20, 60, 100]);
    expect(stops[1].text).toContain('Frontal Cleave Attack');
    expect(stops[2].text).toContain('Arcing Area Bomb');

    // Combat-focused Tab dismisses VISIBLY shown autopause banner and resumes cleanly (NO pre-clear!)
    await expect(page.getByTestId('autopause-banner')).toBeVisible();
    await page.locator('canvas').focus();
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.isPaused())).toBe(false);
    await expect(page.getByTestId('autopause-banner')).toBeHidden();

    // 5-step clock frame stops at FIRST trigger tick (T=21) and discards remaining accumulator!
    const firstTriggerStop = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      const clk = (window as any).__TEST_CLOCK__;
      api.reset();
      api.setAutopauseConfig({ dangerousCasts: true, enemyBreak: false, alliedBreak: false, criticalHp: false });
      api.setPlaybackSpeed(1);
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel\nadvance 18');
      api.resume();
      clk.stepMs(500); // 5 ticks budget: T=18..23, MUST stop at T=21!
      const stopTick = api.observe().tick;
      const stoppedPaused = api.isPaused();
      api.resume();
      clk.stepMs(0); // leftover accumulator must be discarded
      const afterResumeTick = api.observe().tick;
      return { stopTick, stoppedPaused, afterResumeTick };
    });
    expect(firstTriggerStop).toEqual({ stopTick: 21, stoppedPaused: true, afterResumeTick: 21 });

    // Second instance of same dangerous cast triggers autopause again!
    const repeatedCastCheck = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      const clk = (window as any).__TEST_CLOCK__;
      api.reset();
      api.setAutopauseConfig({ dangerousCasts: true, enemyBreak: false, alliedBreak: false, criticalHp: false });
      api.setPlaybackSpeed(1);
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel');
      const seenBySkill = new Map<string, number[]>();
      api.resume();
      for (let i = 0; i < 420; i++) {
        if (api.observe().result !== 'running') break;
        clk.stepMs(100);
        if (api.isPaused()) {
          const ev = api.getLastAutopauseEvent();
          if (ev) {
            for (const c of ev.causes) {
              if (c.rule === 'dangerousCasts' && c.skillId && c.actionId !== null) {
                const list = seenBySkill.get(c.skillId) ?? [];
                if (!list.includes(c.actionId)) list.push(c.actionId);
                seenBySkill.set(c.skillId, list);
              }
            }
          }
          api.resume();
        }
      }
      return Array.from(seenBySkill.entries()).filter(([, ids]) => ids.length >= 2);
    });
    expect(repeatedCastCheck.length).toBeGreaterThanOrEqual(1);

    // Prior-boundary mark retention: at A100 `exec("advance 1")` retains Ren's original mark in the monitor!
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec([
        'kurumi channel Q',
        'kurumi focus sentinel',
        'ren flank sentinel',
        'advance 12',
        'simone cast E hound',
        'manami cast Q hound',
        'advance 60',
        'kurumi cast E sentinel',
        'manami cast E 9.6 7.6',
        'advance 28',
      ].join('\n'));
      api.exec('advance 1');
    });
    await expect(page.locator('[data-enemy-monitor="enemy_mortar"]')).toContainText('Marked: Ren');

    // Loading a replay mid-cast does NOT retro-trigger autopause!
    const midCastLoad = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.setAutopauseConfig({ dangerousCasts: true, enemyBreak: true, alliedBreak: true, criticalHp: true });
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel\nadvance 64');
      const midCastReplay = api.exportReplay();
      api.reset();
      api.loadReplay(midCastReplay);
      return {
        paused: api.isPaused(),
        lastAp: api.getLastAutopauseEvent(),
        bannerHidden: document.getElementById('autopause-banner')?.classList.contains('hidden') ?? false,
      };
    });
    expect(midCastLoad).toEqual({ paused: true, lastAp: null, bannerHidden: true });

    // Simultaneous causes show +N button and clicking it expands secondary causes!
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      const clk = (window as any).__TEST_CLOCK__;
      api.reset();
      api.setAutopauseConfig({ dangerousCasts: true, enemyBreak: false, alliedBreak: false, criticalHp: false });
      api.setPlaybackSpeed(1);
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel\nautopause add casting hound');
      api.resume();
      for (let i = 0; i < 25; i++) {
        if (api.isPaused()) break;
        clk.stepMs(100);
      }
    });
    const moreBtn = page.locator('[data-ap-toggle-more]');
    await expect(moreBtn).toBeVisible();
    await expect(moreBtn).toContainText('+1');
    await moreBtn.click();
    await expect(page.locator('.ap-banner-list')).toBeVisible();
    await expect(moreBtn).toContainText('HIDE');
    // Space while focused on banner toggle button MUST NOT resume combat (just collapses list!)
    await moreBtn.focus();
    await page.keyboard.press('Space');
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.isPaused())).toBe(true);
    await expect(moreBtn).toContainText('+1');
    await page.getByTestId('autopause-resume').click();
    await expect(page.getByTestId('autopause-banner')).toBeHidden();

    // Zero-step `advance until alive ren max 5` pauses running combat!
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.resume();
      api.exec('advance until alive ren max 5');
    });
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.isPaused())).toBe(true);

    // DSL `reset\nautopause add casting sentinel\nadvance 200` preserves getLastAutopauseEvent()!
    const dslAp = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.exec('reset\nautopause add casting sentinel\nadvance 200');
      return {
        tick: api.observe().tick,
        paused: api.isPaused(),
        ev: api.getLastAutopauseEvent(),
      };
    });
    expect(dslAp.paused).toBe(true);
    expect(dslAp.ev).not.toBeNull();
    expect(dslAp.ev.causes[0].rule).toBe('dsl');

    // Invalid target feedback (empty ground & wrong-team unit) during unit-targeted aim!
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
    });
    const emptyGround = await worldToCanvasClient(page, 2000, 2000);
    await page.keyboard.press('3');
    await page.keyboard.press('q');
    await page.mouse.move(emptyGround.x, emptyGround.y);
    const emptyTip = await page.evaluate(() => (window as any).__ROBOT_RPG_LAYOUT__());
    expect(emptyTip.aimInvalidTarget).toBe(true);
    expect((emptyTip.lastAimTooltipLines ?? []).join(' ')).toContain('INVALID TARGET');

    const kurumiPos = await page.evaluate(() =>
      (window as any).__ROBOT_RPG__.observe().units.find((u: any) => u.id === 'ally_kurumi').body
    );
    const kurumiPt = await worldToCanvasClient(page, kurumiPos.x, kurumiPos.z);
    await page.mouse.move(kurumiPt.x, kurumiPt.y);
    const wrongTeamTip = await page.evaluate(() => (window as any).__ROBOT_RPG_LAYOUT__());
    expect(wrongTeamTip.aimInvalidTarget).toBe(true);
    expect((wrongTeamTip.lastAimTooltipLines ?? []).join(' ')).toContain('Kurumi is ally');
    await page.keyboard.press('Escape');

    // Stationary cursor: displayed target matches click confirmation & handles moving target (NO extra mousemove!)
    const stationaryAim = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi focus sentinel\nkurumi channel Q\nren flank sentinel\nadvance 40');
      return api.observe().units.find((u: any) => u.id === 'enemy_sentinel').body;
    });
    const sentScreen = await worldToCanvasClient(page, stationaryAim.x, stationaryAim.z);
    await page.keyboard.press('3');
    await page.keyboard.press('q');
    await page.mouse.move(sentScreen.x, sentScreen.y);
    await page.evaluate(() => (window as any).__ROBOT_RPG__.exec('advance 8'));
    const preClickLines = await page.evaluate(
      () => ((window as any).__ROBOT_RPG_LAYOUT__().lastAimTooltipLines ?? []).join(' ')
    );
    expect(preClickLines).toContain('Sentinel');
    await page.mouse.click(sentScreen.x, sentScreen.y);
    const manamiAfter = await page.evaluate(() => {
      const u = (window as any).__ROBOT_RPG__.observe().units.find((x: any) => x.id === 'ally_manami');
      return { fg: u.actions.foreground?.skillId ?? null, target: u.actions.foreground?.targetId ?? null };
    });
    expect(manamiAfter.fg).toBe('manami_ranged');
    expect(manamiAfter.target).toBe('enemy_sentinel');

    // Stationary cursor dying target -> clears to INVALID TARGET without moving mouse!
    const houndLow = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel\nadvance 12\nsimone cast E hound\nmanami cast Q hound\nadvance 60\nkurumi cast E sentinel\nmanami cast E 9.6 7.6\nadvance 48');
      const h = api.observe().units.find((u: any) => u.id === 'enemy_hound');
      return { alive: h.alive, hp: h.resources.hp, body: h.body };
    });
    if (houndLow.alive) {
      const houndPt = await worldToCanvasClient(page, houndLow.body.x, houndLow.body.z);
      await page.keyboard.press('3');
      await page.keyboard.press('q');
      await page.mouse.move(houndPt.x, houndPt.y);
      const aliveLines = await page.evaluate(
        () => ((window as any).__ROBOT_RPG_LAYOUT__().lastAimTooltipLines ?? []).join(' ')
      );
      expect(aliveLines).toContain('Hound');
      const houndDead = await page.evaluate(() => {
        const api = (window as any).__ROBOT_RPG__;
        // Do NOT cancel Manami's Barrage; let its T=132 pulse kill Hound while cursor stays stationary!
        api.exec('advance 16');
        return !api.observe().units.find((u: any) => u.id === 'enemy_hound').alive;
      });
      expect(houndDead).toBe(true);
      const deadTip = await page.evaluate(() => (window as any).__ROBOT_RPG_LAYOUT__());
      expect(deadTip.aimInvalidTarget).toBe(true);
      await page.keyboard.press('Escape');
    }

    // Mixed-team overlap: enemy-targeted aim picks Sentinel even when cursor is inside BOTH
    // Kurumi's and Sentinel's pick disks AND closer to Kurumi than Sentinel!
    const mixedPos = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel\nadvance 40');
      const s0 = api.observe().units.find((u: any) => u.id === 'enemy_sentinel').body;
      // Move Kurumi right up to Sentinel's edge so pick disks genuinely overlap!
      const destX = ((s0.x - 1350) / 1000).toFixed(2);
      const destZ = (s0.z / 1000).toFixed(2);
      api.exec(`kurumi move ${destX} ${destZ}\nadvance 24`);
      const obs = api.observe();
      const s = obs.units.find((u: any) => u.id === 'enemy_sentinel').body;
      const k = obs.units.find((u: any) => u.id === 'ally_kurumi').body;
      const pxPerMm = (window as any).__ROBOT_RPG_LAYOUT__().camera.pxPerMm;
      return { s, k, pxPerMm };
    });
    const kPt = await worldToCanvasClient(page, mixedPos.k.x, mixedPos.k.z);
    const sPt = await worldToCanvasClient(page, mixedPos.s.x, mixedPos.s.z);
    const rSent = Math.max(14, mixedPos.s.radius * mixedPos.pxPerMm + 4);
    const rKur = Math.max(14, mixedPos.k.radius * mixedPos.pxPerMm + 4);
    const ksDx = kPt.x - sPt.x;
    const ksDy = kPt.y - sPt.y;
    const ksDist = Math.hypot(ksDx, ksDy);
    // Point strictly inside Sentinel's pick disk (rSent - 3), biased toward Kurumi!
    const stepFromSent = Math.min(rSent - 3, ksDist * 0.65);
    const mixedProbe =
      ksDist > 1
        ? { x: sPt.x + (ksDx / ksDist) * stepFromSent, y: sPt.y + (ksDy / ksDist) * stepFromSent }
        : { x: sPt.x, y: sPt.y };
    expect(Math.hypot(mixedProbe.x - sPt.x, mixedProbe.y - sPt.y)).toBeLessThanOrEqual(rSent);
    expect(Math.hypot(mixedProbe.x - kPt.x, mixedProbe.y - kPt.y)).toBeLessThanOrEqual(rKur);
    await page.keyboard.press('3');
    await page.keyboard.press('q');
    await page.mouse.move(mixedProbe.x, mixedProbe.y);
    const mixedLines = await page.evaluate(
      () => ((window as any).__ROBOT_RPG_LAYOUT__().lastAimTooltipLines ?? []).join(' ')
    );
    expect(mixedLines).toContain('Sentinel');
    await page.mouse.click(mixedProbe.x, mixedProbe.y);
    const mixedPicked = await page.evaluate(
      () => (window as any).__ROBOT_RPG__.observe().units.find((x: any) => x.id === 'ally_manami').actions.foreground?.targetId ?? null
    );
    expect(mixedPicked).toBe('enemy_sentinel');

    // Same-team enemy overlap: displayed enemy target BEFORE click MUST match confirmed target!
    const sameTeamPos = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel\nadvance 88');
      const obs = api.observe();
      const s = obs.units.find((u: any) => u.id === 'enemy_sentinel');
      const h = obs.units.find((u: any) => u.id === 'enemy_hound');
      const pxPerMm = (window as any).__ROBOT_RPG_LAYOUT__().camera.pxPerMm;
      return { s: s?.alive ? s.body : null, h: h?.alive ? h.body : null, pxPerMm };
    });
    expect(sameTeamPos.s).not.toBeNull();
    expect(sameTeamPos.h).not.toBeNull();
    {
      const sp = await worldToCanvasClient(page, sameTeamPos.s.x, sameTeamPos.s.z);
      const hp = await worldToCanvasClient(page, sameTeamPos.h.x, sameTeamPos.h.z);
      const rH = Math.max(14, sameTeamPos.h.radius * sameTeamPos.pxPerMm + 4);
      const shDx = sp.x - hp.x;
      const shDy = sp.y - hp.y;
      const shDist = Math.hypot(shDx, shDy);
      // Probe inside Hound's disk biased toward Sentinel
      const stepFromHound = Math.min(rH - 3, shDist * 0.45);
      const probe =
        shDist > 1
          ? { x: hp.x + (shDx / shDist) * stepFromHound, y: hp.y + (shDy / shDist) * stepFromHound }
          : { x: hp.x, y: hp.y };
      await page.keyboard.press('3');
      await page.keyboard.press('q');
      await page.mouse.move(probe.x, probe.y);
      const tipText = await page.evaluate(
        () => ((window as any).__ROBOT_RPG_LAYOUT__().lastAimTooltipLines ?? []).join(' ')
      );
      expect(tipText).not.toContain('INVALID TARGET');
      const expectedId = tipText.includes('Hound')
        ? 'enemy_hound'
        : tipText.includes('Sentinel')
          ? 'enemy_sentinel'
          : null;
      expect(expectedId).not.toBeNull();
      await page.mouse.click(probe.x, probe.y);
      const confirmedId = await page.evaluate(
        () => (window as any).__ROBOT_RPG__.observe().units.find((x: any) => x.id === 'ally_manami').actions.foreground?.targetId ?? null
      );
      expect(confirmedId).toBe(expectedId);
    }

    expect(errors).toEqual([]);
  });

  test('4. Real RAF clock parity (canonical replay bytes!) for revised A & B at all 5 speeds + mixed rate/pause + owner replay', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));

    await installControlledClock(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await waitForBoot(page);

    const replayA = JSON.parse(fs.readFileSync(REPLAY_A_PATH, 'utf8'));
    const replayB = JSON.parse(fs.readFileSync(REPLAY_B_PATH, 'utf8'));
    const ownerReplay = JSON.parse(fs.readFileSync(OWNER_REPLAY_PATH, 'utf8'));

    const ver = await page.evaluate(
      ({ rA, rB, rO }) => {
        const api = (window as any).__ROBOT_RPG__;
        return {
          vA: api.verifyReplay(rA),
          vB: api.verifyReplay(rB),
          vO: api.verifyReplay(rO),
        };
      },
      { rA: replayA, rB: replayB, rO: ownerReplay }
    );
    expect(ver.vA.ok).toBe(true);
    expect(ver.vB.ok).toBe(true);
    expect(ver.vO.ok).toBe(true);

    const canonicalize = (val: unknown): string => {
      if (Array.isArray(val)) return `[${val.map(canonicalize).join(',')}]`;
      if (val && typeof val === 'object') {
        const obj = val as Record<string, unknown>;
        return `{${Object.keys(obj)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${canonicalize(obj[k])}`)
          .join(',')}}`;
      }
      return JSON.stringify(val);
    };

    const canonicalA = canonicalize(replayA);
    const canonicalB = canonicalize(replayB);
    const scheduleA = parseDslSchedule(fs.readFileSync(DSL_A_PATH, 'utf8'));
    const scheduleB = parseDslSchedule(fs.readFileSync(DSL_B_PATH, 'utf8'));

    const runViaRafClock = async (
      schedule: Array<{ tick: number; commands: string[] }>,
      speeds: number[],
      expectedCanonical: string,
      label: string
    ) => {
      const actualRaw = await page.evaluate(
        ({ sched, spds }) => {
          const api = (window as any).__ROBOT_RPG__;
          const clk = (window as any).__TEST_CLOCK__;
          api.reset();
          api.setAutopauseConfig({ dangerousCasts: false, enemyBreak: false, alliedBreak: false, criticalHp: false });
          let spdIdx = 0;
          api.setPlaybackSpeed(spds[0]);
          const schedMap = new Map<number, string[]>(sched.map((s) => [s.tick, s.commands]));

          // Issue T=0 commands before resuming
          for (const c of schedMap.get(0) ?? []) {
            const r = api.exec(c);
            if (!r.ok) throw new Error(`Order failed at T=0: ${c} -> ${JSON.stringify(r.error)}`);
          }

          const orderTicks = sched.map((s) => s.tick).filter((tk) => tk > 0);
          let nextOrderIdx = 0;
          api.resume();
          while (api.observe().result === 'running') {
            const curT = api.observe().tick;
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
            const t = api.observe().tick;
            if (schedMap.has(t) && api.observe().result === 'running') {
              for (const c of schedMap.get(t)!) {
                const r = api.exec(c);
                if (!r.ok) throw new Error(`Order failed at T=${t}: ${c} -> ${JSON.stringify(r.error)}`);
              }
            }
            if (spds.length > 1 && t > curT && t % 68 === 0) {
              spdIdx = (spdIdx + 1) % spds.length;
              api.setPlaybackSpeed(spds[spdIdx]);
              api.pause();
              clk.stepMs(500);
              api.resume();
            }
          }
          return api.exportReplay();
        },
        { sched: schedule, spds: speeds }
      );
      const actualCanonical = canonicalize(actualRaw);
      expect(actualCanonical === expectedCanonical, `Canonical replay byte mismatch for ${label}`).toBe(true);
    };

    for (const spd of [0.25, 0.5, 1, 2, 4]) {
      await runViaRafClock(scheduleA, [spd], canonicalA, `A @ ${spd}x`);
      await runViaRafClock(scheduleB, [spd], canonicalB, `B @ ${spd}x`);
    }
    await runViaRafClock(scheduleA, [0.25, 0.5, 1, 2, 4], canonicalA, 'A mixed rates + pauses');
    await runViaRafClock(scheduleB, [4, 2, 1, 0.5, 0.25], canonicalB, 'B mixed rates + pauses');

    expect(errors).toEqual([]);
  });

  test('5. Desktop 1440×900 readability, live/paused/aiming frames, base/revised B124/B126 & 8 screenshots', async ({
    page,
  }) => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await installControlledClock(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await waitForBoot(page);
    await assertAllCardsAndSkillsVisible(page);
    await assertHudIntegrity(page, 'desktop_01_start_paused', 'paused');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'desktop_01_start_paused.png') });

    // Live-mode frame integrity check (actually running with sub-tick interpolation, NOT auto-paused!)
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.setAutopauseConfig({ dangerousCasts: false, enemyBreak: false, alliedBreak: false, criticalHp: false });
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel');
      api.resume();
      (window as any).__TEST_CLOCK__.pumpTo((window as any).__TEST_CLOCK__.getNow() + 2450, 16);
    });
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.isPaused())).toBe(false);
    await assertHudIntegrity(page, 'desktop_live_mode_frame', 'live');

    // 02: A at T=61 auto-paused on Sentinel Cleave (with autopause rules restored!)
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.setAutopauseConfig({ dangerousCasts: true, enemyBreak: false, alliedBreak: true, criticalHp: true });
      api.reset();
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel');
      api.resume();
      for (let i = 0; i < 24; i++) if (!api.isPaused()) (window as any).__TEST_CLOCK__.stepMs(100);
      api.exec('simone cast E hound\nmanami cast Q hound');
      api.resume();
      for (let i = 0; i < 50; i++) if (!api.isPaused()) (window as any).__TEST_CLOCK__.stepMs(100);
    });
    await expect(page.getByTestId('autopause-banner')).toBeVisible();
    await expect(page.getByTestId('autopause-banner')).toContainText('Frontal Cleave Attack');
    // Manami E MUST show BUSY (NOT READY!) during Q recovery at A61!
    await expect(page.getByTestId('skill-ally_manami-E')).toContainText('BUSY');
    await expect(page.getByTestId('skill-ally_manami-E')).not.toContainText('READY');
    await assertHudIntegrity(page, 'desktop_02_live_a16_autopause', 'paused');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'desktop_02_live_a16_autopause.png') });

    // 03: Revised B at T=164 showing Mortar target Manami / original mark Ren / threatened Simone
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec([
        'kurumi focus sentinel',
        'kurumi channel Q',
        'ren flank mortar',
        'manami move 8 7.5',
        'simone move 11.5 5.3',
        'advance 72',
        'kurumi cast E sentinel',
        'advance 24',
        'simone cast E mortar',
        'manami cast Q mortar',
        'advance 48',
        'simone cast Q kurumi',
        'advance 12',
        'manami cast E 17.8 8',
        'advance 8',
      ].join('\n'));
    });
    const mortarMon = page.locator('[data-enemy-monitor="enemy_mortar"]');
    await expect(mortarMon).toContainText('Target: Manami');
    await expect(mortarMon).toContainText('Marked: Ren');
    await expect(mortarMon).toContainText('In danger: Simone');
    await mortarMon.click();
    await expect(page.getByTestId('unit-inspector')).toContainText('Current target: Manami');
    await expect(page.getByTestId('unit-inspector')).toContainText('Original mark: Ren');
    await expect(page.getByTestId('unit-inspector')).toContainText('Exposed allies: Simone');
    await assertHudIntegrity(page, 'desktop_03_paused_b41_mark_exposure', 'paused');
    // Explicit B41 identity regression check at 1440×900: LOCK badge is solver-placed & clear of ALL unit disks!
    const b41DesktopLockCheck = await page.evaluate(() => {
      const layout = (window as any).__ROBOT_RPG_LAYOUT__();
      const lockBadges = layout.placed.filter((p: any) => p.kind === 'ground_lock_badge');
      const disks = layout.diskExclusions;
      const overlaps = lockBadges.filter((b: any) =>
        disks.some((d: any) => {
          const cx = Math.max(b.x, Math.min(d.x, b.x + b.w));
          const cy = Math.max(b.y, Math.min(d.y, b.y + b.h));
          return (d.x - cx) ** 2 + (d.y - cy) ** 2 < (d.r - 0.5) ** 2;
        })
      );
      return { lockCount: lockBadges.length, overlapCount: overlaps.length };
    });
    expect(b41DesktopLockCheck.lockCount).toBeGreaterThanOrEqual(1);
    expect(b41DesktopLockCheck.overlapCount).toBe(0);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'desktop_03_paused_b41_mark_exposure.png') });

    // 04: Aiming Manami Q from @firing_position at Mortar -> BLOCKED by wall_south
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
    await assertHudIntegrity(page, 'desktop_04_aim_manami_q_blocked_wall', 'aiming');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'desktop_04_aim_manami_q_blocked_wall.png') });

    // 05: Aiming Manami E from @firing_position at (17.8, 8) -> ARC OVER WALL
    const eTarget = await worldToCanvasClient(page, 17800, 8000);
    await page.keyboard.press('e');
    await page.mouse.move(eTarget.x, eTarget.y);
    await assertHudIntegrity(page, 'desktop_05_aim_manami_e_arc_wall', 'aiming');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'desktop_05_aim_manami_e_arc_wall.png') });

    // 06: Aiming Kurumi E at Sentinel at A72 -> INTERRUPTS Frontal Cleave Attack
    const sentPosA18 = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel\nadvance 12\nsimone cast E hound\nmanami cast Q hound\nadvance 60');
      return api.observe().units.find((u: any) => u.id === 'enemy_sentinel').body;
    });
    const sScreenA18 = await worldToCanvasClient(page, sentPosA18.x, sentPosA18.z);
    await page.keyboard.press('2');
    await page.keyboard.press('e');
    await page.mouse.move(sScreenA18.x, sScreenA18.y);
    await assertHudIntegrity(page, 'desktop_06_aim_kurumi_e_interrupt_a18', 'aiming');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'desktop_06_aim_kurumi_e_interrupt_a18.png') });

    // 07: Base-content B at T=496 (371 HP · 0 BR, HITS DURING BROKEN & VULN)
    const b124Replay = buildBaseBReplayAtTick(496);
    const sentPosB124 = await page.evaluate((r) => {
      const api = (window as any).__ROBOT_RPG__;
      api.loadReplay(r);
      return api.observe().units.find((u: any) => u.id === 'enemy_sentinel').body;
    }, b124Replay);
    const b124Prev = await page.evaluate(() => (window as any).__ROBOT_RPG__.preview('ren cast Q sentinel'));
    expect(b124Prev.predictedDamage.enemy_sentinel).toBe(371);
    expect(b124Prev.predictedBreak.enemy_sentinel).toBe(0);
    const baseSentScreen = await worldToCanvasClient(page, sentPosB124.x, sentPosB124.z);
    await page.keyboard.press('1');
    await page.keyboard.press('q');
    await page.mouse.move(baseSentScreen.x, baseSentScreen.y);
    await assertHudIntegrity(page, 'desktop_07_aim_ren_q_expiry_b124_base', 'aiming');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'desktop_07_aim_ren_q_expiry_b124_base.png') });

    // Base B501 equality check (247 HP · 32 BR, Broken expires at T=517 == impact T=517!) — assert RENDERED tooltip!
    const b126Replay = buildBaseBReplayAtTick(501);
    const sentPosB126 = await page.evaluate((r) => {
      const api = (window as any).__ROBOT_RPG__;
      api.loadReplay(r);
      return api.observe().units.find((u: any) => u.id === 'enemy_sentinel').body;
    }, b126Replay);
    const b126Prev = await page.evaluate(() => (window as any).__ROBOT_RPG__.preview('ren cast Q sentinel'));
    expect(b126Prev.predictedDamage.enemy_sentinel).toBe(247);
    expect(b126Prev.predictedBreak.enemy_sentinel).toBe(32);
    const b126SentScreen = await worldToCanvasClient(page, sentPosB126.x, sentPosB126.z);
    await page.keyboard.press('1');
    await page.keyboard.press('q');
    await page.mouse.move(b126SentScreen.x, b126SentScreen.y);
    const b126TipText = await page.evaluate(
      () => ((window as any).__ROBOT_RPG_LAYOUT__().lastAimTooltipLines ?? []).join(' ').replace(/\s+/g, ' ')
    );
    expect(b126TipText).toContain('247');
    expect(b126TipText).toContain('32');
    expect(b126TipText).toContain('BROKEN EXPIRES BEFORE IMPACT');
    expect(b126TipText).toContain('same tick · expires first');

    // Reload REVISED content cleanly via page.goto('/') before revised B496 & desktop_08!
    await page.goto('/');
    await waitForBoot(page);
    const revSentB124 = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.exec([
        'kurumi focus sentinel',
        'kurumi channel Q',
        'ren flank mortar',
        'manami move 8 7.5',
        'simone move 11.5 5.3',
        'advance 72',
        'kurumi cast E sentinel',
        'advance 24',
        'simone cast E mortar',
        'manami cast Q mortar',
        'advance 48',
        'simone cast Q kurumi',
        'advance 12',
        'manami cast E 17.8 8',
        'advance 24',
        'ren cast Q mortar',
        'advance 24',
        'simone move 5.8 5.3',
        'advance 12',
        'kurumi move 5.8 8',
        'advance 4',
        'manami move 6 10.5',
        'ren flank sentinel',
        'advance 48',
        'manami cast Q hound',
        'advance 40',
        'kurumi focus sentinel',
        'advance 28',
        'kurumi cast E sentinel',
        'simone cast Q kurumi',
        'advance 8',
        'ren cast Q sentinel',
        'advance 72',
        'simone cast E sentinel',
        'advance 16',
        'manami cast Q hound',
        'advance 64',
        'manami cast E 8 8',
      ].join('\n'));
      return {
        prev: api.preview('ren cast Q sentinel'),
        body: api.observe().units.find((u: any) => u.id === 'enemy_sentinel').body,
      };
    });
    expect(revSentB124.prev.predictedDamage.enemy_sentinel).toBe(247);
    expect(revSentB124.prev.predictedBreak.enemy_sentinel).toBe(32);
    const revB124Screen = await worldToCanvasClient(page, revSentB124.body.x, revSentB124.body.z);
    await page.keyboard.press('1');
    await page.keyboard.press('q');
    await page.mouse.move(revB124Screen.x, revB124Screen.y);
    const revB124TipText = await page.evaluate(
      () => ((window as any).__ROBOT_RPG_LAYOUT__().lastAimTooltipLines ?? []).join(' ')
    );
    expect(revB124TipText).toContain('247');
    expect(revB124TipText).toContain('32');

    // 08: Revised content! Autopause popover open + autopause banner + aiming in crowded melee (A61)
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel');
      api.resume();
      for (let i = 0; i < 24; i++) if (!api.isPaused()) (window as any).__TEST_CLOCK__.stepMs(100);
      api.exec('simone cast E hound\nmanami cast Q hound');
      api.resume();
      for (let i = 0; i < 50; i++) if (!api.isPaused()) (window as any).__TEST_CLOCK__.stepMs(100);
    });
    await expect(page.getByTestId('autopause-banner')).toContainText('Frontal Cleave Attack');
    await page.getByTestId('autopause-settings').click();
    await page.keyboard.press('2');
    await page.keyboard.press('e');
    const denseSent = await page.evaluate(() => (window as any).__ROBOT_RPG__.observe().units.find((u: any) => u.id === 'enemy_sentinel').body);
    const denseSentScreen = await worldToCanvasClient(page, denseSent.x, denseSent.z);
    await page.mouse.move(denseSentScreen.x, denseSentScreen.y);
    await assertHudIntegrity(page, 'desktop_08_settings_banner_aim_dense', 'aiming');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'desktop_08_settings_banner_aim_dense.png') });

    // Forced overflow regression test (tiny viewport triggers real plate + aim overflow with zero unsafe fallback!)
    await page.keyboard.press('Escape'); // close settings popover so canvas shortcuts & hover work cleanly
    await page.setViewportSize({ width: 520, height: 340 });
    await page.locator('canvas').focus();
    await page.keyboard.press('Home');
    await page.keyboard.press('2');
    await page.keyboard.press('e');
    const tinySent = await page.evaluate(() =>
      (window as any).__ROBOT_RPG__.observe().units.find((u: any) => u.id === 'enemy_sentinel').body
    );
    const tinySentPt = await worldToCanvasClient(page, tinySent.x, tinySent.z);
    // Dispatch mousemove directly to the canvas at Sentinel's screen coords (even if HUD overlays overlap tiny 520x340!)
    await page.evaluate(({ x, y }) => {
      const canvas = document.querySelector('[data-testid="combat-canvas"]') as HTMLCanvasElement;
      canvas.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y, bubbles: true }));
    }, tinySentPt);
    const overflowCheck = await page.evaluate(() => {
      const layout = (window as any).__ROBOT_RPG_LAYOUT__();
      const domFallback = document.querySelector('[data-testid="overflow-fallback"]') as HTMLElement | null;
      const domVisible = domFallback ? !domFallback.classList.contains('hidden') : false;
      const domText = domFallback?.innerText ?? domFallback?.textContent ?? '';
      let domRect: { left: number; top: number; right: number; bottom: number; width: number; height: number } | null = null;
      let domHitOk = false;
      if (domFallback && domVisible) {
        const r = domFallback.getBoundingClientRect();
        domRect = { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
        const cx = r.left + Math.min(r.width / 2, 40);
        const cy = r.top + Math.min(r.height / 2, 20);
        const hit = document.elementFromPoint(cx, cy);
        domHitOk = Boolean(hit && (hit === domFallback || domFallback.contains(hit)));
      }
      const hasRelaxed = layout.placed.some((p: any) => Boolean(p.relaxedContour));
      const plateSummaries = layout.overflowList
        .filter((o: any) => o.kind === 'unit_plate' || o.kind === 'unit_plate_priority')
        .map((o: any) => o.summary ?? '');
      const aimSummaries = layout.overflowList
        .filter((o: any) => o.kind === 'aim_tooltip')
        .map((o: any) => o.summary ?? '');
      const canvasPanel = layout.placed.find((p: any) => p.kind === 'overflow_panel') ?? null;
      let canvasPanelClean = false;
      if (canvasPanel) {
        const vp = layout.viewport;
        const inVp =
          canvasPanel.x >= 0 &&
          canvasPanel.y >= 0 &&
          canvasPanel.x + canvasPanel.w <= vp.width &&
          canvasPanel.y + canvasPanel.h <= vp.height;
        const others = layout.placed.filter((p: any) => p !== canvasPanel);
        const noBoxOverlap = others.every(
          (b: any) =>
            !(
              canvasPanel.x < b.x + b.w + 3.9 &&
              canvasPanel.x + canvasPanel.w + 3.9 > b.x &&
              canvasPanel.y < b.y + b.h + 3.9 &&
              canvasPanel.y + canvasPanel.h + 3.9 > b.y
            )
        );
        canvasPanelClean = inVp && noBoxOverlap;
      }
      return {
        overflowCount: layout.overflowList.length,
        overflowRenderTarget: layout.overflowRenderTarget,
        hasRelaxed,
        canvasPanel,
        canvasPanelClean,
        domVisible,
        domText,
        domRect,
        domHitOk,
        vw: window.innerWidth,
        vh: window.innerHeight,
        plateSummaries,
        aimSummaries,
      };
    });
    expect(overflowCheck.overflowCount).toBeGreaterThan(0);
    expect(overflowCheck.plateSummaries.length).toBeGreaterThan(0);
    expect(overflowCheck.aimSummaries.length).toBeGreaterThan(0);
    expect(overflowCheck.hasRelaxed).toBe(false);
    expect(overflowCheck.overflowRenderTarget === 'canvas' || overflowCheck.overflowRenderTarget === 'dom').toBe(true);
    for (const ps of overflowCheck.plateSummaries) {
      expect(ps).toContain('HP ');
      expect(ps).toContain('BR ');
    }
    for (const as of overflowCheck.aimSummaries) {
      expect(as).toContain('INTERRUPTS');
      expect(as).toContain('Frontal Cleave Attack');
      expect(as).toContain('T=120');
    }
    if (overflowCheck.overflowRenderTarget === 'canvas') {
      expect(overflowCheck.canvasPanel).not.toBeNull();
      expect(overflowCheck.canvasPanelClean).toBe(true);
    } else {
      expect(overflowCheck.domVisible).toBe(true);
      expect(overflowCheck.domRect).not.toBeNull();
      expect(overflowCheck.domRect!.width).toBeGreaterThan(0);
      expect(overflowCheck.domRect!.height).toBeGreaterThan(0);
      expect(overflowCheck.domRect!.left).toBeGreaterThanOrEqual(0);
      expect(overflowCheck.domRect!.top).toBeGreaterThanOrEqual(0);
      expect(overflowCheck.domRect!.right).toBeLessThanOrEqual(overflowCheck.vw);
      expect(overflowCheck.domRect!.bottom).toBeLessThanOrEqual(overflowCheck.vh);
      expect(overflowCheck.domHitOk).toBe(true);
      expect(overflowCheck.domText).toContain('OVERFLOW DETAILS');
      expect(overflowCheck.domText).toContain('INTERRUPTS');
      expect(overflowCheck.domText).toContain('Frontal Cleave Attack');
      expect(overflowCheck.domText).toContain('HP ');
      expect(overflowCheck.domText).toContain('BR ');
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    expect(errors).toEqual([]);
  });

  test('6. Laptop 1280×720 readability, zero outer monitor overflow, live frame & 4 screenshots', async ({
    page,
  }) => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await installControlledClock(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await waitForBoot(page);
    await assertAllCardsAndSkillsVisible(page);
    await assertHudIntegrity(page, 'laptop_01_start_paused', 'paused');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'laptop_01_start_paused.png') });

    // Laptop 02: A at T=101 auto-paused on Mortar Bomb using CANONICAL A schedule (orders at T=0, T=12, T=72!)
    const a26State = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      const clk = (window as any).__TEST_CLOCK__;
      api.reset();
      api.setAutopauseConfig({ dangerousCasts: true, enemyBreak: false, alliedBreak: true, criticalHp: true });
      api.setPlaybackSpeed(1);
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel');
      api.resume();
      // Step to T=12
      for (let i = 0; i < 12; i++) if (!api.isPaused()) clk.stepMs(100);
      if (api.observe().tick !== 12) throw new Error(`Expected T=12, got ${api.observe().tick}`);
      api.exec('simone cast E hound\nmanami cast Q hound');
      // Step through T=21 (Hound Dash autopause) and T=61 (Sentinel Cleave autopause)
      for (let i = 0; i < 12; i++) if (!api.isPaused()) clk.stepMs(100);
      if (!api.isPaused() || api.observe().tick !== 21) throw new Error(`Expected T=21 autopause, got T=${api.observe().tick}`);
      api.resume();
      for (let i = 0; i < 45; i++) if (!api.isPaused()) clk.stepMs(100);
      if (!api.isPaused() || api.observe().tick !== 61) throw new Error(`Expected T=61 autopause, got T=${api.observe().tick}`);
      api.resume();
      // Step 11 ticks to T=72
      for (let i = 0; i < 11; i++) if (!api.isPaused()) clk.stepMs(100);
      if (api.observe().tick !== 72) throw new Error(`Expected T=72, got ${api.observe().tick}`);
      api.exec('kurumi cast E sentinel\nmanami cast E 9.6 7.6');
      // Step to T=101 (Mortar Bomb autopause)
      for (let i = 0; i < 35; i++) if (!api.isPaused()) clk.stepMs(100);
      const obs = api.observe();
      const manami = obs.units.find((u: any) => u.id === 'ally_manami');
      return { tick: obs.tick, manamiSkill: manami.actions.foreground?.skillId ?? null };
    });
    expect(a26State.tick).toBe(101);
    expect(a26State.manamiSkill).toBe('manami_barrage');
    await expect(page.getByTestId('autopause-banner')).toContainText('Arcing Area Bomb');
    await assertHudIntegrity(page, 'laptop_02_live_a26_autopause', 'paused');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'laptop_02_live_a26_autopause.png') });

    // Laptop 03: B at T=212 dense melee paused (ALL 3 enemies acting — zero monitor overflow!)
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec([
        'kurumi focus sentinel',
        'kurumi channel Q',
        'ren flank mortar',
        'manami move 8 7.5',
        'simone move 11.5 5.3',
        'advance 72',
        'kurumi cast E sentinel',
        'advance 24',
        'simone cast E mortar',
        'manami cast Q mortar',
        'advance 48',
        'simone cast Q kurumi',
        'advance 12',
        'manami cast E 17.8 8',
        'advance 24',
        'ren cast Q mortar',
        'advance 24',
        'simone move 5.8 5.3',
        'advance 8',
      ].join('\n'));
    });
    await assertHudIntegrity(page, 'laptop_03_paused_b53_crowded', 'paused');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'laptop_03_paused_b53_crowded.png') });

    // Explicit B164 identity regression check at 1280×720: LOCK badge is solver-placed & clear of ALL unit disks!
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec([
        'kurumi focus sentinel',
        'kurumi channel Q',
        'ren flank mortar',
        'manami move 8 7.5',
        'simone move 11.5 5.3',
        'advance 72',
        'kurumi cast E sentinel',
        'advance 24',
        'simone cast E mortar',
        'manami cast Q mortar',
        'advance 48',
        'simone cast Q kurumi',
        'advance 12',
        'manami cast E 17.8 8',
        'advance 8',
      ].join('\n'));
    });
    await assertHudIntegrity(page, 'laptop_b41_mark_exposure', 'paused');
    const b41LaptopLockCheck = await page.evaluate(() => {
      const layout = (window as any).__ROBOT_RPG_LAYOUT__();
      const lockBadges = layout.placed.filter((p: any) => p.kind === 'ground_lock_badge');
      const disks = layout.diskExclusions;
      const overlaps = lockBadges.filter((b: any) =>
        disks.some((d: any) => {
          const cx = Math.max(b.x, Math.min(d.x, b.x + b.w));
          const cy = Math.max(b.y, Math.min(d.y, b.y + b.h));
          return (d.x - cx) ** 2 + (d.y - cy) ** 2 < (d.r - 0.5) ** 2;
        })
      );
      return { lockCount: lockBadges.length, overlapCount: overlaps.length };
    });
    expect(b41LaptopLockCheck.lockCount).toBeGreaterThanOrEqual(1);
    expect(b41LaptopLockCheck.overlapCount).toBe(0);

    // Verify visible HITS tab scrolling when populated at 1280×720!
    await page.getByTestId('tab-hits').click();
    const hitsScroll = await page.evaluate(() => {
      const scroller = document.getElementById('monitor-secondary-scroll')!;
      const before = scroller.scrollTop;
      scroller.scrollTop = 120;
      const after = scroller.scrollTop;
      return { sh: scroller.scrollHeight, ch: scroller.clientHeight, before, after };
    });
    expect(hitsScroll.sh).toBeGreaterThan(hitsScroll.ch);
    expect(hitsScroll.after).toBeGreaterThan(hitsScroll.before);
    await page.getByTestId('tab-inspect').click();

    // Laptop 04: M at T=96 aiming Manami Q through cover_north -> COVERED -30% DMG
    const mMortar = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi focus sentinel\nkurumi channel Q\nren flank mortar\nmanami focus mortar\nsimone move 11.5 5.3\nadvance 72\nkurumi cast E sentinel\nadvance 24');
      return api.observe().units.find((u: any) => u.id === 'enemy_mortar').body;
    });
    const mMortarScreen = await worldToCanvasClient(page, mMortar.x, mMortar.z);
    await page.keyboard.press('3');
    await page.keyboard.press('q');
    await page.mouse.move(mMortarScreen.x, mMortarScreen.y);
    await assertHudIntegrity(page, 'laptop_04_aim_manami_q_cover_m24', 'aiming');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'laptop_04_aim_manami_q_cover_m24.png') });

    // Laptop live frame check
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.setAutopauseConfig({ dangerousCasts: false, enemyBreak: false, alliedBreak: false, criticalHp: false });
      api.reset();
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel');
      api.resume();
      (window as any).__TEST_CLOCK__.pumpTo((window as any).__TEST_CLOCK__.getNow() + 2450, 16);
    });
    await assertHudIntegrity(page, 'laptop_live_mode_frame', 'live');

    expect(errors).toEqual([]);
  });
});
