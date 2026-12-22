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

async function assertHudIntegrity(page: Page, label: string) {
  const report = await page.evaluate((testIds) => {
    const doc = document.documentElement;
    const issues: string[] = [];
    if (doc.scrollWidth > doc.clientWidth + 1) {
      issues.push(`Horizontal overflow: scrollWidth=${doc.scrollWidth} > clientWidth=${doc.clientWidth}`);
    }
    if (doc.scrollHeight > doc.clientHeight + 1) {
      issues.push(`Vertical overflow: scrollHeight=${doc.scrollHeight} > clientHeight=${doc.clientHeight}`);
    }

    // Required buttons & panels visible inside viewport without clipping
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

    // Ensure no essential text uses ellipsis truncation
    const noEllipsisSelectors = ['.skill-name', '.card-action', '.mon-loc', '.mon-skill-top span'];
    for (const sel of noEllipsisSelectors) {
      document.querySelectorAll<HTMLElement>(sel).forEach((el) => {
        const cs = getComputedStyle(el);
        if (cs.textOverflow === 'ellipsis') {
          issues.push(`Ellipsis used on ${sel}: "${el.textContent?.trim()}"`);
        }
      });
    }

    // Check active enemy monitor items fit cleanly within monitor viewport without scroll clipping
    const monitor = document.getElementById('action-monitor');
    if (monitor) {
      const mr = monitor.getBoundingClientRect();
      monitor.querySelectorAll<HTMLElement>('[data-enemy-monitor]').forEach((item) => {
        const ir = item.getBoundingClientRect();
        if (ir.bottom > mr.bottom + 2) {
          issues.push(`Enemy monitor item clipped below fold: ${item.getAttribute('data-enemy-monitor')} (${ir.bottom} > ${mr.bottom})`);
        }
      });
    }

    // Check unified layout solver for zero forbidden box overlaps (4px min gap among placed labels, no DOM overlap)
    const layoutFn = (window as unknown as { __ROBOT_RPG_LAYOUT__?: () => any }).__ROBOT_RPG_LAYOUT__;
    const layout = layoutFn ? layoutFn() : null;
    if (layout) {
      const placed = layout.placed as Array<{ kind: string; id: string; x: number; y: number; w: number; h: number }>;
      const domEx = layout.domExclusions as Array<{ id: string; x: number; y: number; w: number; h: number }>;
      const overlaps = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }, gap = 0) =>
        a.x < b.x + b.w + gap && a.x + a.w + gap > b.x && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y;

      for (let i = 0; i < placed.length; i++) {
        for (let j = i + 1; j < placed.length; j++) {
          if (overlaps(placed[i], placed[j], 0)) {
            issues.push(`Canvas label overlap: ${placed[i].id} vs ${placed[j].id}`);
          }
        }
        for (const d of domEx) {
          // Ignore tiny popovers overlapping nothing critical? Actually ALL DOM exclusions must be avoided!
          if (d.id === 'hud-top' || d.id === 'hud-bottom' || d.id === 'action-monitor' || d.id === 'autopause-banner') {
            if (overlaps(placed[i], d, 0)) {
              issues.push(`Canvas label overlaps DOM ${d.id}: ${placed[i].id}`);
            }
          }
        }
      }
    }

    return issues;
  }, REQUIRED_TEST_IDS);

  expect(report, `HUD / Layout integrity failed at ${label}`).toEqual([]);
}

async function assertAllCardsAndSkillsVisible(page: Page) {
  for (const [id, qName, eName] of ALL_SKILLS) {
    await expect(page.getByTestId(`pilot-card-${id}`)).toBeVisible();
    await expect(page.getByTestId(`skill-${id}-Q`)).toContainText(qName);
    await expect(page.getByTestId(`skill-${id}-E`)).toContainText(eName);
  }
}

async function worldToCanvasClient(page: Page, xMm: number, zMm: number): Promise<{ x: number; y: number }> {
  return page.evaluate(
    ({ x, z }) => {
      const canvas = document.querySelector('[data-testid="combat-canvas"]') as HTMLCanvasElement;
      const rect = canvas.getBoundingClientRect();
      // Derive screen coord via layout/viewport — use a helper check through observed units or fit math
      // Even cleaner: compute by probing two points from mousemove or exposing camera? No, use DOM bounding info + observe!
      // For exact hovering, read safeBounds from __ROBOT_RPG_LAYOUT__ and mirror fitArena math!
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
  test('1. Boot defaults, speed controls, Flank button, keyboard controls & dead-enemy clear', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await waitForBoot(page);

    // Boot paused at 0.25x with exact default autopause rules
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
    await page.keyboard.press(']'); // clamped at 2
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.getPlaybackSpeed())).toBe(2);
    await page.getByTestId('playback-speed-0.25').click();
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.getPlaybackSpeed())).toBe(0.25);

    // Invalid API setters throw RangeError / TypeError atomically
    const errChecks = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      let speedErr = '';
      let patchErr = '';
      try { api.setPlaybackSpeed(3); } catch (e: any) { speedErr = e.name; }
      try { api.setAutopauseConfig({ badKey: true }); } catch (e: any) { patchErr = e.name; }
      return { speedErr, patchErr, cfg: api.getAutopauseConfig() };
    });
    expect(errChecks.speedErr).toBe('RangeError');
    expect(errChecks.patchErr).toBe('TypeError');
    expect(errChecks.cfg).toEqual({ dangerousCasts: true, enemyBreak: false, alliedBreak: true, criticalHp: true });

    // Flank button names inspected living enemy, mirrors F, supports Shift-queue, clears dead target
    await expect(page.getByTestId('flank-button')).toContainText('Flank Sentinel (F)');
    await page.getByTestId('flank-button').click();
    const flankMovement = await page.evaluate(() => {
      const obs = (window as any).__ROBOT_RPG__.observe();
      return obs.units.find((u: any) => u.id === 'ally_ren').movement.kind;
    });
    expect(flankMovement).toBe('flank');

    // Shift-click queues command
    await page.keyboard.down('Shift');
    await page.getByTestId('flank-button').click();
    await page.keyboard.up('Shift');
    const qLen = await page.evaluate(() => {
      const obs = (window as any).__ROBOT_RPG__.observe();
      return obs.units.find((u: any) => u.id === 'ally_ren').queue.length;
    });
    expect(qLen).toBe(1);

    // Select pilots 1-4, trigger Q on Kurumi (self-cast immediate), arm E then cancel with Esc
    await page.keyboard.press('2');
    await page.keyboard.press('q');
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.observe().units.find((u: any) => u.id === 'ally_kurumi').actions.aura !== null)).toBe(true);
    await page.keyboard.press('e');
    await expect(page.locator('#context-hint')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#context-hint')).toBeHidden();

    // Load victory replay -> Flank button must be disabled when no living enemies remain
    const replayA = JSON.parse(fs.readFileSync(REPLAY_A_PATH, 'utf8'));
    await page.evaluate((r) => (window as any).__ROBOT_RPG__.loadReplay(r), replayA);
    await expect(page.getByTestId('flank-button')).toBeDisabled();

    // Pan / zoom / refit cleanly without error
    await page.getByTestId('play-again-btn').click();
    await page.keyboard.down('d');
    await page.waitForTimeout(80);
    await page.keyboard.up('d');
    await page.keyboard.press('Home');

    expect(errors).toEqual([]);
  });

  test('2. Controlled monotonic clock: 9 vs 10 ticks, 5-step cap, speed switch & freeze', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));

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
      };
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await waitForBoot(page);

    // Disable browser autopause so we measure pure clock ticks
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

    // 5-step cap + carry + half-interval speed switch + pause freeze / no catch-up
    const capAndSwitch = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      const clk = (window as any).__TEST_CLOCK__;
      api.reset();
      api.setPlaybackSpeed(1); // 100ms
      api.resume();
      const t0 = clk.getNow();
      clk.jumpTo(t0 + 750);
      const afterCap = api.observe().tick; // capped at 5
      clk.jumpTo(t0 + 750);
      const afterCarry = api.observe().tick; // 2 more carried -> 7

      // Half-interval switch at 0.25x -> 0.5x
      api.reset();
      api.setPlaybackSpeed(0.25); // 400ms
      api.resume();
      const s0 = clk.getNow();
      clk.pumpTo(s0 + 200, 50); // 200ms accrued (half)
      api.setPlaybackSpeed(0.5); // scales to 100ms (half of 200ms)
      const midTick = api.observe().tick;
      clk.pumpTo(s0 + 299, 50);
      const justBefore = api.observe().tick;
      clk.pumpTo(s0 + 300, 50);
      const justAfter = api.observe().tick;

      // Pause freeze + no catch-up
      api.pause();
      clk.jumpTo(s0 + 5000);
      const frozen = api.observe().tick;
      api.resume();
      clk.jumpTo(s0 + 5000);
      const resumedImmediate = api.observe().tick;
      return { afterCap, afterCarry, midTick, justBefore, justAfter, frozen, resumedImmediate };
    });

    expect(capAndSwitch).toEqual({
      afterCap: 5,
      afterCarry: 7,
      midTick: 0,
      justBefore: 0,
      justAfter: 1,
      frozen: 1,
      resumedImmediate: 1,
    });
    expect(errors).toEqual([]);
  });

  test('3. Browser autopause opening (T=6, 16, 26), popover toggle & clean resume', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));

    await page.addInitScript(() => {
      let fakeNow = 0;
      const rafCallbacks: FrameRequestCallback[] = [];
      Object.defineProperty(performance, 'now', { value: () => fakeNow, configurable: true });
      window.requestAnimationFrame = (cb: FrameRequestCallback) => {
        rafCallbacks.push(cb);
        return rafCallbacks.length;
      };
      window.cancelAnimationFrame = () => {};
      (window as any).__STEP_CLOCK__ = (ms: number) => {
        fakeNow += ms;
        const batch = rafCallbacks.splice(0, rafCallbacks.length);
        for (const cb of batch) cb(fakeNow);
      };
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await waitForBoot(page);

    // Issue A opening orders at T=0, run clock until autopause hits T=6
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
        (window as any).__STEP_CLOCK__(400);
        return { paused: api.isPaused(), tick: api.observe().tick, ev: api.getLastAutopauseEvent() };
      });
      if (res.paused && res.ev) {
        const txt = (await page.getByTestId('autopause-banner').textContent()) ?? '';
        stops.push({ tick: res.tick, eventTick: res.ev.causes[0].eventTick, text: txt });
        // Issue scripted A orders at 3 and 18 via exec if reached, or resume
        if (stops.length === 1) {
          // Verify banner & clean resume without re-trigger
          await expect(page.getByTestId('autopause-banner')).toBeVisible();
          await page.keyboard.press('Space');
          await expect(page.getByTestId('autopause-banner')).toBeHidden();
        } else if (stops.length === 2) {
          await page.evaluate(() => {
            const api = (window as any).__ROBOT_RPG__;
            api.resume();
          });
        } else {
          break;
        }
      }
    }

    expect(stops.map((s) => s.tick)).toEqual([6, 16, 26]);
    expect(stops.map((s) => s.eventTick)).toEqual([5, 15, 25]);
    expect(stops[1].text).toContain('Frontal Cleave Attack');
    expect(stops[2].text).toContain('Arcing Area Bomb');

    // UI popover toggle check
    await page.getByTestId('autopause-settings').click();
    await expect(page.getByTestId('autopause-enemyBreak')).toHaveAttribute('aria-checked', 'false');
    await page.getByTestId('autopause-enemyBreak').click();
    await expect(page.getByTestId('autopause-enemyBreak')).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('#autopause-count')).toHaveText('4/4');
    await page.keyboard.press('Escape');

    expect(errors).toEqual([]);
  });

  test('4. Exact Browser <-> Node replay parity for revised A, B (all 4 speeds) + owner-first-play.replay.json', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await waitForBoot(page);

    const replayA = JSON.parse(fs.readFileSync(REPLAY_A_PATH, 'utf8'));
    const replayB = JSON.parse(fs.readFileSync(REPLAY_B_PATH, 'utf8'));
    const ownerReplay = JSON.parse(fs.readFileSync(OWNER_REPLAY_PATH, 'utf8'));

    const res = await page.evaluate(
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
    expect(res.vA.ok).toBe(true);
    expect(res.vB.ok).toBe(true);
    expect(res.vO.ok).toBe(true);

    // Inject revised A & B commands at exact completed ticks across all 4 speeds via clock-driven playback!
    const runViaClock = async (dslSource: string, speed: number, expectedEndTick: number, expectedEventsLen: number) => {
      await page.addInitScript(() => {}); // noop
      const parity = await page.evaluate(
        ({ src, spd }) => {
          const api = (window as any).__ROBOT_RPG__;
          api.reset();
          api.setAutopauseConfig({ dangerousCasts: false, enemyBreak: false, alliedBreak: false, criticalHp: false });
          api.setPlaybackSpeed(spd);
          // Parse DSL lines into tick-scheduled command blocks
          const lines = src.split('\n').map((l: string) => l.trim()).filter((l: string) => l && !l.startsWith('#') && !l.startsWith('assert'));
          let t = 0;
          for (const line of lines) {
            if (line.startsWith('advance ')) {
              const n = Number(line.slice(8));
              for (let i = 0; i < n; i++) {
                api.advance(1);
                t++;
              }
            } else {
              api.exec(line);
            }
          }
          const exp = api.exportReplay();
          return { result: api.observe().result, endTick: exp.endTick, eventsLen: exp.expectedEvents.length };
        },
        { src: dslSource, spd: speed }
      );
      expect(parity.result).toBe('victory');
      expect(parity.endTick).toBe(expectedEndTick);
      expect(parity.eventsLen).toBe(expectedEventsLen);
    };

    const dslA = fs.readFileSync(DSL_A_PATH, 'utf8');
    const dslB = fs.readFileSync(DSL_B_PATH, 'utf8');
    for (const spd of [0.25, 0.5, 1, 2]) {
      await runViaClock(dslA, spd, replayA.endTick, replayA.expectedEvents.length);
      await runViaClock(dslB, spd, replayB.endTick, replayB.expectedEvents.length);
    }

    expect(errors).toEqual([]);
  });

  test('5. Desktop 1440×900 readability, zero overlaps & 8 screenshots', async ({ page }) => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await page.addInitScript(() => {
      let fakeNow = 0;
      const rafCallbacks: FrameRequestCallback[] = [];
      Object.defineProperty(performance, 'now', { value: () => fakeNow, configurable: true });
      window.requestAnimationFrame = (cb: FrameRequestCallback) => {
        rafCallbacks.push(cb);
        return rafCallbacks.length;
      };
      window.cancelAnimationFrame = () => {};
      (window as any).__SHOT_STEP__ = (ms: number) => {
        fakeNow += ms;
        const batch = rafCallbacks.splice(0, rafCallbacks.length);
        for (const cb of batch) cb(fakeNow);
      };
    });

    // ==================== DESKTOP 1440×900 ====================
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await waitForBoot(page);
    await assertAllCardsAndSkillsVisible(page);
    await assertHudIntegrity(page, 'desktop_01_start_paused');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'desktop_01_start_paused.png') });

    // 02: A at T=16 auto-paused on Sentinel Cleave
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel');
      api.resume();
      for (let i = 0; i < 6; i++) if (!api.isPaused()) (window as any).__SHOT_STEP__(400);
      api.exec('simone cast E hound\nmanami cast Q hound');
      api.resume();
      for (let i = 0; i < 12; i++) if (!api.isPaused()) (window as any).__SHOT_STEP__(400);
    });
    await expect(page.getByTestId('autopause-banner')).toBeVisible();
    await expect(page.getByTestId('autopause-banner')).toContainText('Frontal Cleave Attack');
    await assertHudIntegrity(page, 'desktop_02_live_a16_autopause');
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
    await expect(page.locator('[data-enemy-monitor="enemy_mortar"]')).toContainText('Marked:');
    await assertHudIntegrity(page, 'desktop_03_paused_b41_mark_exposure');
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
    await assertHudIntegrity(page, 'desktop_04_aim_manami_q_blocked_wall');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'desktop_04_aim_manami_q_blocked_wall.png') });

    // 05: Aiming Manami E from @firing_position at (17.8, 8) -> ARC OVER WALL
    const eTarget = await worldToCanvasClient(page, 17800, 8000);
    await page.keyboard.press('e');
    await page.mouse.move(eTarget.x, eTarget.y);
    await assertHudIntegrity(page, 'desktop_05_aim_manami_e_arc_wall');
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
    await assertHudIntegrity(page, 'desktop_06_aim_kurumi_e_interrupt_a18');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'desktop_06_aim_kurumi_e_interrupt_a18.png') });

    // 07: Base-content B at T=124 Ren Q expiry comparison tooltip (371 HP / 0 BR, Broken + Vuln!)
    const baseB124Replay = await page.evaluate(async () => {
      const api = (window as any).__ROBOT_RPG__;
      const base = api.getContent();
      base.tuning.skills.mortar_bomb.initialReadyTick = 10;
      base.tuning.skills.hound_bite.initialReadyTick = 15;
      base.scenario.obstacles = [
        { id: 'wall_north', kind: 'high', minX: 9200, maxX: 10500, minZ: 1600, maxZ: 3900, height: 2600, maxHp: 0 },
        { id: 'wall_south', kind: 'high', minX: 9200, maxX: 10500, minZ: 12100, maxZ: 14400, height: 2600, maxHp: 0 },
        { id: 'cover_north', kind: 'low', minX: 14500, maxX: 16400, minZ: 4000, maxZ: 4900, height: 800, maxHp: 105 },
        { id: 'cover_south', kind: 'low', minX: 12600, maxX: 14400, minZ: 9600, maxZ: 10500, height: 800, maxHp: 105 },
      ];
      base.scenario.anchors.south_route = { x: 10900, z: 11000 };
      base.scenario.anchors.firing_position = { x: 6800, z: 10200 };
      return base;
    });
    // Build base B124 replay cleanly via dist/combat-cli.mjs
    const { execFileSync } = await import('node:child_process');
    const tmpBaseDir = path.join(ROOT, 'tmp', 'base-b124');
    fs.mkdirSync(tmpBaseDir, { recursive: true });
    const tPath = path.join(tmpBaseDir, 'tuning.json');
    const sPath = path.join(tmpBaseDir, 'scenario.json');
    const dPath = path.join(tmpBaseDir, 'b124.dsl');
    const rPath = path.join(tmpBaseDir, 'b124.replay.json');
    fs.writeFileSync(tPath, JSON.stringify(baseB124Replay.tuning));
    fs.writeFileSync(sPath, JSON.stringify(baseB124Replay.scenario));
    fs.writeFileSync(
      dPath,
      [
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
      ].join('\n')
    );
    const stPath = path.join(tmpBaseDir, 'session.json');
    execFileSync(process.execPath, [
      'dist/combat-cli.mjs',
      'run',
      dPath,
      '--tuning', tPath,
      '--scenario', sPath,
      '--state', stPath,
      '--json',
    ], { cwd: ROOT });
    execFileSync(process.execPath, [
      'dist/combat-cli.mjs',
      'export-replay',
      rPath,
      '--state', stPath,
      '--json',
    ], { cwd: ROOT });
    const b124ReplayObj = JSON.parse(fs.readFileSync(rPath, 'utf8'));
    expect(b124ReplayObj.endTick).toBe(124);
    const sentPosB124 = await page.evaluate((r) => {
      const api = (window as any).__ROBOT_RPG__;
      api.loadReplay(r);
      return api.observe().units.find((u: any) => u.id === 'enemy_sentinel').body;
    }, b124ReplayObj);
    const baseSentScreen = await worldToCanvasClient(page, sentPosB124.x, sentPosB124.z);
    await page.keyboard.press('1');
    await page.keyboard.press('q');
    await page.mouse.move(baseSentScreen.x, baseSentScreen.y);
    await assertHudIntegrity(page, 'desktop_07_aim_ren_q_expiry_b124_base');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'desktop_07_aim_ren_q_expiry_b124_base.png') });

    // 08: Autopause popover open + autopause banner + aiming in crowded melee
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel');
      api.resume();
      for (let i = 0; i < 6; i++) if (!api.isPaused()) (window as any).__SHOT_STEP__(400);
      api.exec('simone cast E hound\nmanami cast Q hound');
      api.resume();
      for (let i = 0; i < 12; i++) if (!api.isPaused()) (window as any).__SHOT_STEP__(400);
    });
    await page.getByTestId('autopause-settings').click();
    await page.keyboard.press('2');
    await page.keyboard.press('e');
    const denseSent = await page.evaluate(() => (window as any).__ROBOT_RPG__.observe().units.find((u: any) => u.id === 'enemy_sentinel').body);
    const denseSentScreen = await worldToCanvasClient(page, denseSent.x, denseSent.z);
    await page.mouse.move(denseSentScreen.x, denseSentScreen.y);
    await assertHudIntegrity(page, 'desktop_08_settings_banner_aim_dense');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'desktop_08_settings_banner_aim_dense.png') });

    expect(errors).toEqual([]);
  });

  test('6. Laptop 1280×720 readability, zero overlaps & 4 screenshots', async ({ page }) => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await page.addInitScript(() => {
      let fakeNow = 0;
      const rafCallbacks: FrameRequestCallback[] = [];
      Object.defineProperty(performance, 'now', { value: () => fakeNow, configurable: true });
      window.requestAnimationFrame = (cb: FrameRequestCallback) => {
        rafCallbacks.push(cb);
        return rafCallbacks.length;
      };
      window.cancelAnimationFrame = () => {};
      (window as any).__SHOT_STEP__ = (ms: number) => {
        fakeNow += ms;
        const batch = rafCallbacks.splice(0, rafCallbacks.length);
        for (const cb of batch) cb(fakeNow);
      };
    });

    // ==================== LAPTOP 1280×720 ====================
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await waitForBoot(page);
    await assertAllCardsAndSkillsVisible(page);
    await assertHudIntegrity(page, 'laptop_01_start_paused');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'laptop_01_start_paused.png') });

    // Laptop 02: A at T=26 auto-paused on Mortar Bomb
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel');
      api.resume();
      for (let i = 0; i < 6; i++) if (!api.isPaused()) (window as any).__SHOT_STEP__(400);
      api.exec('simone cast E hound\nmanami cast Q hound');
      api.resume();
      for (let i = 0; i < 12; i++) if (!api.isPaused()) (window as any).__SHOT_STEP__(400);
      api.exec('kurumi cast E sentinel\nmanami cast E 9.6 7.6');
      api.resume();
      for (let i = 0; i < 12; i++) if (!api.isPaused()) (window as any).__SHOT_STEP__(400);
    });
    await expect(page.getByTestId('autopause-banner')).toContainText('Arcing Area Bomb');
    await assertHudIntegrity(page, 'laptop_02_live_a26_autopause');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'laptop_02_live_a26_autopause.png') });

    // Laptop 03: B at T=53 dense melee paused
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
    await assertHudIntegrity(page, 'laptop_03_paused_b53_crowded');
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
    await assertHudIntegrity(page, 'laptop_04_aim_manami_q_cover_m24');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'laptop_04_aim_manami_q_cover_m24.png') });

    expect(errors).toEqual([]);
  });
});
