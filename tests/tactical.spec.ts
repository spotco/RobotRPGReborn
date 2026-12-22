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
  baseTuning.skills.mortar_bomb.initialReadyTick = 10;
  baseTuning.skills.hound_bite.initialReadyTick = 15;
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
    'advance 18',
    'kurumi cast E sentinel',
    'advance 6',
    'simone cast E mortar',
    'manami cast Q mortar',
    'advance 12',
    'simone cast Q kurumi',
    'advance 3',
    'manami cast E 17.8 8',
    'advance 6',
    'ren cast Q mortar',
    'advance 6',
    'simone move 5.8 5.3',
    'advance 3',
    'kurumi move 5.8 8',
    'advance 1',
    'manami move 6 10.5',
    'ren flank sentinel',
    'advance 12',
    'manami cast Q hound',
    'advance 10',
    'kurumi focus sentinel',
    'advance 7',
    'kurumi cast E sentinel',
    'simone cast Q kurumi',
    'advance 2',
    'ren cast Q sentinel',
    'advance 18',
    'simone cast E sentinel',
    'advance 4',
    'manami cast Q hound',
    'advance 16',
    'manami cast E 8 8',
  ];
  if (endTick > 124) {
    lines.push(`advance ${endTick - 124}`);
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
      }>;
      const domEx = layout.domExclusions as Array<{ id: string; x: number; y: number; w: number; h: number }>;
      const disks = (layout.diskExclusions ?? []) as Array<{ x: number; y: number; r: number }>;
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
      }

      if (overflowList.length > 0) {
        issues.push(`Unplaced overflow labels: ${overflowList.map((o) => o.id).join(', ')}`);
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
    expect(init.speed).toBe(0.25);
    expect(init.ap).toEqual({ dangerousCasts: true, enemyBreak: false, alliedBreak: true, criticalHp: true });
    expect(init.lastAp).toBeNull();
    expect(init.tick).toBe(0);

    // Speed buttons and [ / ] clamping
    await expect(page.getByTestId('playback-speed-0.25')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press(']');
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.getPlaybackSpeed())).toBe(0.5);
    await page.keyboard.press(']');
    await page.keyboard.press(']');
    await page.keyboard.press(']');
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.getPlaybackSpeed())).toBe(2);
    await page.getByTestId('playback-speed-0.25').click();
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.getPlaybackSpeed())).toBe(0.25);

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

    // Flank button mirrors F, Shift-queues, and Unit Inspector shows FIFO queued command
    await expect(page.getByTestId('flank-button')).toContainText('Flank Sentinel (F)');
    await page.getByTestId('flank-button').click();
    await page.keyboard.down('Shift');
    await page.getByTestId('flank-button').click();
    await page.keyboard.up('Shift');
    await expect(page.getByTestId('unit-inspector')).toContainText('1. FLANK Sentinel');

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

    // Camera pan / wheel zoom / refit cleanly without error
    await page.getByTestId('play-again-btn').click();
    await page.keyboard.down('d');
    await page.waitForTimeout(80);
    await page.keyboard.up('d');
    const canvasBox = await page.getByTestId('combat-canvas').boundingBox();
    if (canvasBox) {
      await page.mouse.move(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2);
      await page.mouse.wheel(0, -120);
    }
    await page.keyboard.press('Home');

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

    for (const speed of [0.25, 0.5, 1, 2] as const) {
      const interval = 100 / speed;
      const res = await page.evaluate(
        ({ spd, intv }) => {
          const api = (window as any).__ROBOT_RPG__;
          const clk = (window as any).__TEST_CLOCK__;
          api.reset();
          api.setPlaybackSpeed(spd);
          api.resume();
          const start = clk.getNow();
          clk.pumpTo(start + 10 * intv - 1, 50);
          const before = api.observe().tick;
          clk.pumpTo(start + 10 * intv, 50);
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

  test('3. Autopause opening (T=6, 16, 26), DSL reset+autopause, zero-step advance pause & stationary aim resolver', async ({ page }) => {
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

    for (let step = 0; step < 30; step++) {
      const res = await page.evaluate(() => {
        const api = (window as any).__ROBOT_RPG__;
        if (api.isPaused()) return { paused: true, tick: api.observe().tick, ev: api.getLastAutopauseEvent() };
        (window as any).__TEST_CLOCK__.stepMs(400);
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

    expect(stops.map((s) => s.tick)).toEqual([6, 16, 26]);
    expect(stops.map((s) => s.eventTick)).toEqual([5, 15, 25]);
    expect(stops[1].text).toContain('Frontal Cleave Attack');
    expect(stops[2].text).toContain('Arcing Area Bomb');

    // Combat-focused Tab resumes cleanly
    await page.evaluate(() => (window as any).__ROBOT_RPG__.pause());
    await page.locator('canvas').focus().catch(() => {});
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.isPaused())).toBe(false);

    // Zero-step `advance until alive ren max 5` pauses running combat!
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.resume();
      api.exec('advance until alive ren max 5');
    });
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.isPaused())).toBe(true);

    // DSL `reset\nautopause add casting sentinel\nadvance 50` preserves getLastAutopauseEvent()!
    const dslAp = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.exec('reset\nautopause add casting sentinel\nadvance 50');
      return {
        tick: api.observe().tick,
        paused: api.isPaused(),
        ev: api.getLastAutopauseEvent(),
      };
    });
    expect(dslAp.paused).toBe(true);
    expect(dslAp.ev).not.toBeNull();
    expect(dslAp.ev.causes[0].rule).toBe('dsl');

    // Stationary cursor moving/dying target aim test (NO extra mousemove!)
    const stationaryAim = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi focus sentinel\nkurumi channel Q\nren flank sentinel\nadvance 10');
      return api.observe().units.find((u: any) => u.id === 'enemy_sentinel').body;
    });
    const sentScreen = await worldToCanvasClient(page, stationaryAim.x, stationaryAim.z);
    await page.keyboard.press('3');
    await page.keyboard.press('q');
    await page.mouse.move(sentScreen.x, sentScreen.y);
    // Advance without moving mouse — preview must remain consistent and click confirms only valid displayed target
    await page.evaluate(() => (window as any).__ROBOT_RPG__.exec('advance 2'));
    await page.mouse.click(sentScreen.x, sentScreen.y);
    const manamiAfter = await page.evaluate(() => {
      const u = (window as any).__ROBOT_RPG__.observe().units.find((x: any) => x.id === 'ally_manami');
      return { fg: u.actions.foreground?.skillId ?? null, target: u.actions.foreground?.targetId ?? null };
    });
    expect(manamiAfter.fg).toBe('manami_ranged');
    expect(manamiAfter.target).toBe('enemy_sentinel');

    expect(errors).toEqual([]);
  });

  test('4. Real RAF clock parity (canonical replay bytes!) for revised A & B at all 4 speeds + mixed rate/pause + owner replay', async ({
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

          api.resume();
          while (api.observe().result === 'running') {
            const spd = api.getPlaybackSpeed();
            const intervalMs = 100 / spd;
            clk.stepMs(intervalMs);
            const t = api.observe().tick;
            if (schedMap.has(t) && api.observe().result === 'running') {
              for (const c of schedMap.get(t)!) {
                const r = api.exec(c);
                if (!r.ok) throw new Error(`Order failed at T=${t}: ${c} -> ${JSON.stringify(r.error)}`);
              }
            }
            if (spds.length > 1 && t % 17 === 0) {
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

    for (const spd of [0.25, 0.5, 1, 2]) {
      await runViaRafClock(scheduleA, [spd], canonicalA, `A @ ${spd}x`);
      await runViaRafClock(scheduleB, [spd], canonicalB, `B @ ${spd}x`);
    }
    await runViaRafClock(scheduleA, [0.25, 0.5, 1, 2], canonicalA, 'A mixed rates + pauses');
    await runViaRafClock(scheduleB, [2, 1, 0.5, 0.25], canonicalB, 'B mixed rates + pauses');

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

    // Live-mode frame integrity check (actually running, NOT auto-paused!)
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.setAutopauseConfig({ dangerousCasts: false, enemyBreak: false, alliedBreak: false, criticalHp: false });
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel');
      api.resume();
      (window as any).__TEST_CLOCK__.stepMs(400 * 6);
    });
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.isPaused())).toBe(false);
    await assertHudIntegrity(page, 'desktop_live_mode_frame', 'live');

    // 02: A at T=16 auto-paused on Sentinel Cleave (with autopause rules restored!)
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.setAutopauseConfig({ dangerousCasts: true, enemyBreak: false, alliedBreak: true, criticalHp: true });
      api.reset();
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel');
      api.resume();
      for (let i = 0; i < 6; i++) if (!api.isPaused()) (window as any).__TEST_CLOCK__.stepMs(400);
      api.exec('simone cast E hound\nmanami cast Q hound');
      api.resume();
      for (let i = 0; i < 12; i++) if (!api.isPaused()) (window as any).__TEST_CLOCK__.stepMs(400);
    });
    await expect(page.getByTestId('autopause-banner')).toBeVisible();
    await expect(page.getByTestId('autopause-banner')).toContainText('Frontal Cleave Attack');
    await assertHudIntegrity(page, 'desktop_02_live_a16_autopause', 'paused');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'desktop_02_live_a16_autopause.png') });

    // 03: Revised B at T=41 showing Mortar target Manami / original mark Ren / threatened Simone
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec([
        'kurumi focus sentinel',
        'kurumi channel Q',
        'ren flank mortar',
        'manami move 8 7.5',
        'simone move 11.5 5.3',
        'advance 18',
        'kurumi cast E sentinel',
        'advance 6',
        'simone cast E mortar',
        'manami cast Q mortar',
        'advance 12',
        'simone cast Q kurumi',
        'advance 3',
        'manami cast E 17.8 8',
        'advance 2',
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
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'desktop_03_paused_b41_mark_exposure.png') });

    // 04: Aiming Manami Q from @firing_position at Mortar -> BLOCKED by wall_south
    const mortarPos = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi focus sentinel\nkurumi channel Q\nren flank mortar\nmanami move @firing_position\nsimone move 11.5 5.3\nadvance 18\nkurumi cast E sentinel\nadvance 6');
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

    // 06: Aiming Kurumi E at Sentinel at A18 -> INTERRUPTS Frontal Cleave Attack
    const sentPosA18 = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel\nadvance 3\nsimone cast E hound\nmanami cast Q hound\nadvance 15');
      return api.observe().units.find((u: any) => u.id === 'enemy_sentinel').body;
    });
    const sScreenA18 = await worldToCanvasClient(page, sentPosA18.x, sentPosA18.z);
    await page.keyboard.press('2');
    await page.keyboard.press('e');
    await page.mouse.move(sScreenA18.x, sScreenA18.y);
    await assertHudIntegrity(page, 'desktop_06_aim_kurumi_e_interrupt_a18', 'aiming');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'desktop_06_aim_kurumi_e_interrupt_a18.png') });

    // 07: Base-content B at T=124 (371 HP · 0 BR, HITS DURING BROKEN & VULN)
    const b124Replay = buildBaseBReplayAtTick(124);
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

    // Base B126 equality check (247 HP · 32 BR, Broken expires at T=130 == impact T=130!)
    const b126Replay = buildBaseBReplayAtTick(126);
    const b126Prev = await page.evaluate((r) => {
      const api = (window as any).__ROBOT_RPG__;
      api.loadReplay(r);
      return api.preview('ren cast Q sentinel');
    }, b126Replay);
    expect(b126Prev.predictedDamage.enemy_sentinel).toBe(247);
    expect(b126Prev.predictedBreak.enemy_sentinel).toBe(32);

    // Reload REVISED content cleanly via page.goto('/') before revised B124 & desktop_08!
    await page.goto('/');
    await waitForBoot(page);
    const revB124Prev = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.exec([
        'kurumi focus sentinel',
        'kurumi channel Q',
        'ren flank mortar',
        'manami move 8 7.5',
        'simone move 11.5 5.3',
        'advance 18',
        'kurumi cast E sentinel',
        'advance 6',
        'simone cast E mortar',
        'manami cast Q mortar',
        'advance 12',
        'simone cast Q kurumi',
        'advance 3',
        'manami cast E 17.8 8',
        'advance 6',
        'ren cast Q mortar',
        'advance 6',
        'simone move 5.8 5.3',
        'advance 3',
        'kurumi move 5.8 8',
        'advance 1',
        'manami move 6 10.5',
        'ren flank sentinel',
        'advance 12',
        'manami cast Q hound',
        'advance 10',
        'kurumi focus sentinel',
        'advance 7',
        'kurumi cast E sentinel',
        'simone cast Q kurumi',
        'advance 2',
        'ren cast Q sentinel',
        'advance 18',
        'simone cast E sentinel',
        'advance 4',
        'manami cast Q hound',
        'advance 16',
        'manami cast E 8 8',
      ].join('\n'));
      return api.preview('ren cast Q sentinel');
    });
    expect(revB124Prev.predictedDamage.enemy_sentinel).toBe(247);
    expect(revB124Prev.predictedBreak.enemy_sentinel).toBe(32);

    // 08: Revised content! Autopause popover open + autopause banner + aiming in crowded melee (A16)
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel');
      api.resume();
      for (let i = 0; i < 6; i++) if (!api.isPaused()) (window as any).__TEST_CLOCK__.stepMs(400);
      api.exec('simone cast E hound\nmanami cast Q hound');
      api.resume();
      for (let i = 0; i < 12; i++) if (!api.isPaused()) (window as any).__TEST_CLOCK__.stepMs(400);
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

    // Laptop 02: A at T=26 auto-paused on Mortar Bomb
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel');
      api.resume();
      for (let i = 0; i < 6; i++) if (!api.isPaused()) (window as any).__TEST_CLOCK__.stepMs(400);
      api.exec('simone cast E hound\nmanami cast Q hound');
      api.resume();
      for (let i = 0; i < 12; i++) if (!api.isPaused()) (window as any).__TEST_CLOCK__.stepMs(400);
      api.exec('kurumi cast E sentinel\nmanami cast E 9.6 7.6');
      api.resume();
      for (let i = 0; i < 12; i++) if (!api.isPaused()) (window as any).__TEST_CLOCK__.stepMs(400);
    });
    await expect(page.getByTestId('autopause-banner')).toContainText('Arcing Area Bomb');
    await assertHudIntegrity(page, 'laptop_02_live_a26_autopause', 'paused');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'laptop_02_live_a26_autopause.png') });

    // Laptop 03: B at T=53 dense melee paused (ALL 3 enemies acting — zero monitor overflow!)
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec([
        'kurumi focus sentinel',
        'kurumi channel Q',
        'ren flank mortar',
        'manami move 8 7.5',
        'simone move 11.5 5.3',
        'advance 18',
        'kurumi cast E sentinel',
        'advance 6',
        'simone cast E mortar',
        'manami cast Q mortar',
        'advance 12',
        'simone cast Q kurumi',
        'advance 3',
        'manami cast E 17.8 8',
        'advance 6',
        'ren cast Q mortar',
        'advance 6',
        'simone move 5.8 5.3',
        'advance 2',
      ].join('\n'));
    });
    await assertHudIntegrity(page, 'laptop_03_paused_b53_crowded', 'paused');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'laptop_03_paused_b53_crowded.png') });

    // Laptop 04: M at T=24 aiming Manami Q through cover_north -> COVERED -30% DMG
    const mMortar = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi focus sentinel\nkurumi channel Q\nren flank mortar\nmanami focus mortar\nsimone move 11.5 5.3\nadvance 18\nkurumi cast E sentinel\nadvance 6');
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
      (window as any).__TEST_CLOCK__.stepMs(400 * 6);
    });
    await assertHudIntegrity(page, 'laptop_live_mode_frame', 'live');

    expect(errors).toEqual([]);
  });
});
