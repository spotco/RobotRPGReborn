import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BrowserContext, expect, Page, test } from '@playwright/test';

const ROOT = process.cwd();
const V5_DIR = path.join(ROOT, 'artifacts', 'combat-v5');
const PARITY_OUT_DIR = path.join(ROOT, 'tmp', 'integration', 'parity');

const REPLAY_ROUTES = [
  { name: 'tactical-a', dsl: 'tactical-a.dsl', replay: 'tactical-a.replay.json' },
  { name: 'tactical-b', dsl: 'tactical-b.dsl', replay: 'tactical-b.replay.json' },
  { name: 'tactical-c', dsl: 'tactical-c.dsl', replay: 'tactical-c.replay.json' },
  { name: 'tactical-d', dsl: 'tactical-d.dsl', replay: 'tactical-d.replay.json' },
  { name: 'tactical-e-auto-assist', dsl: 'tactical-e-auto-assist.dsl', replay: 'tactical-e-auto-assist.replay.json' },
] as const;

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalize(v)).join(',')}]`;
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(rec[k])}`).join(',')}}`;
}

function parseDslSchedule(dslText: string): Array<{ tick: number; commands: string[] }> {
  const byTick = new Map<number, string[]>();
  let currentTick = 0;
  for (const rawLine of dslText.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line || line.startsWith('#') || line.startsWith('assert')) continue;
    const advMatch = /^advance\s+(\d+)$/i.exec(line);
    if (advMatch) {
      currentTick += Number(advMatch[1]);
      continue;
    }
    const list = byTick.get(currentTick) ?? [];
    list.push(line);
    byTick.set(currentTick, list);
  }
  return Array.from(byTick.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([tick, commands]) => ({ tick, commands }));
}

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
      stepMs(deltaMs: number) {
        fakeNow += deltaMs;
        const batch = rafCallbacks.splice(0, rafCallbacks.length);
        for (const item of batch) item.cb(fakeNow);
      },
    };
  });
}

test.describe('Unified 3D/2D Shared-Engine Equivalence & 60-Run 3D/Alternating Replay Parity', () => {
  test('1. Seamless view switching preserves live encounter across all states + 100 rapid toggles', async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await installControlledClock(page);
    await page.setViewportSize({ width: 1280, height: 720 });

    // Default boot MUST be 3D paused overhead with RobotRPGReborn title
    await page.goto('/');
    await waitForBoot(page);
    await expect(page).toHaveTitle('RobotRPGReborn');
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.getViewMode())).toBe('3d');
    await expect(page.getByTestId('view-3d')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('view-2d')).toHaveAttribute('aria-pressed', 'false');

    await page.evaluate(() => (window as any).__ROBOT_RPG__.waitForModels());

    // Invalid setViewMode throws TypeError without mutating state
    const badModeRes = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      let threwTypeError = false;
      try {
        api.setViewMode('iso');
      } catch (e: any) {
        threwTypeError = e instanceof TypeError;
      }
      return { threwTypeError, modeAfter: api.getViewMode() };
    });
    expect(badModeRes).toEqual({ threwTypeError: true, modeAfter: '3d' });

    // 1. Switch during active Aegis channel & running encounter
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel\nadvance 20');
    });
    const beforeAegis = await page.evaluate(() => ({
      obs: (window as any).__ROBOT_RPG__.observe(),
      replay: (window as any).__ROBOT_RPG__.exportReplay(),
    }));
    await page.getByTestId('combat-canvas').focus();
    await page.keyboard.press('v');
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.getViewMode())).toBe('2d');
    expect(page.url()).toContain('view=2d');
    await page.keyboard.press('v');
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.getViewMode())).toBe('3d');
    expect(page.url()).toContain('view=3d');
    const afterAegis = await page.evaluate(() => ({
      obs: (window as any).__ROBOT_RPG__.observe(),
      replay: (window as any).__ROBOT_RPG__.exportReplay(),
    }));
    expect(afterAegis).toEqual(beforeAegis);

    // 2. Switch during airborne Manami Barrage
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.reset();
      api.exec('kurumi channel Q\nmanami cast E 11.6 8\nadvance 38');
    });
    const beforeArc = await page.evaluate(() => JSON.stringify((window as any).__ROBOT_RPG__.observe()));
    await page.getByTestId('view-2d').click();
    expect(await page.evaluate(() => JSON.stringify((window as any).__ROBOT_RPG__.observe()))).toBe(beforeArc);
    await page.getByTestId('view-3d').click();
    expect(await page.evaluate(() => JSON.stringify((window as any).__ROBOT_RPG__.observe()))).toBe(beforeArc);

    // 3. Switch during autopause banner + while aiming with Shift held
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      const clk = (window as any).__TEST_CLOCK__;
      api.reset();
      api.setAutopauseConfig({ dangerousCasts: true, enemyBreak: false, alliedBreak: true, criticalHp: true });
      api.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel');
      api.resume();
      for (let i = 0; i < 25; i++) {
        if (api.isPaused()) break;
        clk.stepMs(100);
      }
    });
    await expect(page.getByTestId('autopause-banner')).toBeVisible();
    await page.keyboard.down('Shift');
    await page.keyboard.press('1');
    await page.keyboard.press('e');
    const pt = await page.evaluate(() => (window as any).__ROBOT_RPG__.projectWorld(8000, 7000, 0));
    await page.mouse.move(pt.x, pt.y);
    await page.getByTestId('view-2d').click();
    await expect(page.getByTestId('autopause-banner')).toBeVisible();
    await page.getByTestId('view-3d').click();
    await expect(page.getByTestId('autopause-banner')).toBeVisible();
    await page.keyboard.up('Shift');
    await page.keyboard.press('Escape');

    // 4. Switch after verified replay load (victory modal active -> switch programmatically without reset)
    const replayA = JSON.parse(fs.readFileSync(path.join(V5_DIR, 'tactical-a.replay.json'), 'utf8'));
    const replayToggle = await page.evaluate((r) => {
      const api = (window as any).__ROBOT_RPG__;
      api.loadReplay(r);
      const before = JSON.stringify(api.exportReplay());
      api.setViewMode('2d');
      const midMode = api.getViewMode();
      api.setViewMode('3d');
      const after = JSON.stringify(api.exportReplay());
      return { unchanged: before === after, midMode, endMode: api.getViewMode() };
    }, replayA);
    expect(replayToggle).toEqual({ unchanged: true, midMode: '2d', endMode: '3d' });

    // 5. Switch while actively running at all 5 playback speeds + 100 alternating switches
    // Verify engine identity invariance (zero replacement engines) & GPU resource stability!
    const metricsBefore100 = await page.evaluate(() => (window as any).__ROBOT_RPG__.getDebugMetrics());
    expect(metricsBefore100.engineCreationCount).toBe(1);
    await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      const clk = (window as any).__TEST_CLOCK__;
      api.reset();
      api.setAutopauseConfig({ dangerousCasts: false, enemyBreak: false, alliedBreak: false, criticalHp: false });
      api.resume();
      for (const spd of [0.25, 0.5, 1, 2, 4] as const) {
        api.setPlaybackSpeed(spd);
        clk.stepMs(100 / spd);
        api.setViewMode(api.getViewMode() === '3d' ? '2d' : '3d');
      }
      const tickBefore100 = api.observe().tick;
      api.pause();
      for (let i = 0; i < 100; i++) {
        api.setViewMode(i % 2 === 0 ? '2d' : '3d');
      }
      if (api.observe().tick !== tickBefore100) {
        throw new Error('View switching mutated simulation tick!');
      }
    });
    const metricsAfter100 = await page.evaluate(() => (window as any).__ROBOT_RPG__.getDebugMetrics());
    expect(metricsAfter100.engineCreationCount).toBe(1);
    if (metricsBefore100.rendererMemory && metricsAfter100.rendererMemory) {
      expect(
        Math.abs(metricsAfter100.rendererMemory.textures - metricsBefore100.rendererMemory.textures)
      ).toBeLessThanOrEqual(4);
      expect(
        Math.abs(metricsAfter100.rendererMemory.geometries - metricsBefore100.rendererMemory.geometries)
      ).toBeLessThanOrEqual(24);
    }

    // 6. Independent SFX & BGM toggles persist across pause/resume & view changes + audio cue counts remain clean
    const audioBefore = await page.evaluate(() => (window as any).__ROBOT_RPG__.getAudioState());
    expect(audioBefore.sfxEnabled).toBe(true);
    expect(audioBefore.bgmEnabled).toBe(true);
    expect(typeof audioBefore.cueCounts.total).toBe('number');
    await page.getByTestId('sfx-toggle').click();
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.getAudioState())).toMatchObject({
      sfxEnabled: false,
      bgmEnabled: true,
    });
    await page.getByTestId('bgm-toggle').click();
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.getAudioState())).toMatchObject({
      sfxEnabled: false,
      bgmEnabled: false,
    });
    await page.getByTestId('sfx-toggle').click();
    await page.getByTestId('bgm-toggle').click();
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.getAudioState())).toMatchObject({
      sfxEnabled: true,
      bgmEnabled: true,
    });
    // View switching alone must never emit extra audio cues
    const cuesBeforeFlip = (await page.evaluate(() => (window as any).__ROBOT_RPG__.getAudioState())).cueCounts.total;
    await page.getByTestId('view-2d').click();
    await page.getByTestId('view-3d').click();
    const cuesAfterFlip = (await page.evaluate(() => (window as any).__ROBOT_RPG__.getAudioState())).cueCounts.total;
    expect(cuesAfterFlip).toBe(cuesBeforeFlip);

    expect(errors).toEqual([]);
  });

  // Split 5 routes into 2 serial groups so `--workers=2` opens only 2 WebGL contexts total
  const RUN_ID = `run_${Date.now()}_${process.pid}`;
  const ROUTE_GROUPS = [
    { label: 'Shard A (a, b, c)', routes: REPLAY_ROUTES.slice(0, 3) },
    { label: 'Shard B (d, e)', routes: REPLAY_ROUTES.slice(3) },
  ] as const;

  for (const group of ROUTE_GROUPS) {
    test.describe(`60-Run 3D & Alternating Replay Parity — ${group.label}`, () => {
      test.describe.configure({ mode: 'serial' });
      let sharedContext: BrowserContext;
      let sharedPage: Page;
      const sharedErrors: string[] = [];

      test.beforeAll(async ({ browser }) => {
        test.setTimeout(180_000);
        // Clear any stale per-route JSON for this shard before executing fresh parity runs
        for (const r of group.routes) {
          for (const pol of ['3d-only', 'alternating'] as const) {
            const stale = path.join(PARITY_OUT_DIR, `${r.name}-${pol}-parity.json`);
            if (fs.existsSync(stale)) fs.rmSync(stale, { force: true });
          }
        }
        sharedContext = await browser.newContext({ viewport: { width: 1024, height: 640 } });
        sharedPage = await sharedContext.newPage();
        sharedPage.on('pageerror', (err) => sharedErrors.push(`pageerror: ${err.message}`));
        sharedPage.on('console', (msg) => {
          if (msg.type() === 'error') sharedErrors.push(`console.error: ${msg.text()}`);
        });
        await installControlledClock(sharedPage);
        await sharedPage.goto('/?view=3d');
        await waitForBoot(sharedPage);
        await sharedPage.evaluate(() => (window as any).__ROBOT_RPG__.waitForModels());
      });

      test.afterAll(async () => {
        await sharedContext?.close();
        // Rebuild aggregate unified-60-run-parity.json from all written route-policy files from this run
        if (fs.existsSync(PARITY_OUT_DIR)) {
          const allResults: Array<any> = [];
          for (const r of REPLAY_ROUTES) {
            for (const pol of ['3d-only', 'alternating'] as const) {
              const p = path.join(PARITY_OUT_DIR, `${r.name}-${pol}-parity.json`);
              if (fs.existsSync(p)) {
                const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
                if (Array.isArray(parsed.results)) allResults.push(...parsed.results);
              }
            }
          }
          fs.writeFileSync(
            path.join(PARITY_OUT_DIR, 'unified-60-run-parity.json'),
            JSON.stringify(
              {
                runId: RUN_ID,
                totalRuns: allResults.length,
                allPassed: allResults.length === 60 && allResults.every((x) => x.match),
                results: allResults,
              },
              null,
              2
            ) + '\n'
          );
        }
      });

      for (const route of group.routes) {
        for (const policy of ['3d-only', 'alternating'] as const) {
          test(`2-${route.name}-${policy}: 6-run replay parity matches canonical v5 byte-for-byte`, async () => {
            test.setTimeout(360_000);
            sharedErrors.length = 0;

            const expectedObj = JSON.parse(fs.readFileSync(path.join(V5_DIR, route.replay), 'utf8'));
            const expectedCanonical = canonicalize(expectedObj);
            const schedule = parseDslSchedule(fs.readFileSync(path.join(V5_DIR, route.dsl), 'utf8'));

            const results: Array<{ route: string; policy: string; mode: string; match: boolean; endTick: number; sha256: string }> = [];
            const speedModes: Array<{ label: string; speeds: number[] }> = [
              { label: '0.25x', speeds: [0.25] },
              { label: '0.5x', speeds: [0.5] },
              { label: '1x', speeds: [1] },
              { label: '2x', speeds: [2] },
              { label: '4x', speeds: [4] },
              { label: 'mixed_rates_pauses', speeds: [0.25, 0.5, 1, 2, 4] },
            ];

            for (const sm of speedModes) {
              const actualRaw = await sharedPage.evaluate(
                ({ sched, spds, pol }) => {
                  const api = (window as any).__ROBOT_RPG__;
                  const clk = (window as any).__TEST_CLOCK__;
                  api.setViewMode('3d');
                  api.reset();
                  const enableAutopause = spds.length > 1;
                  api.setAutopauseConfig(
                    enableAutopause
                      ? { dangerousCasts: true, enemyBreak: false, alliedBreak: true, criticalHp: true }
                      : { dangerousCasts: false, enemyBreak: false, alliedBreak: false, criticalHp: false }
                  );
                  let spdIdx = 0;
                  api.setPlaybackSpeed(spds[0]);
                  const schedMap = new Map<number, string[]>(sched.map((s) => [s.tick, s.commands]));

                  for (const c of schedMap.get(0) ?? []) {
                    const r = api.exec(c);
                    if (!r.ok) throw new Error(`Order failed at T=0: ${c} -> ${JSON.stringify(r.error)}`);
                  }

                  const orderTicks = sched.map((s) => s.tick).filter((tk) => tk > 0);
                  let nextOrderIdx = 0;
                  let nextViewFlipTick = 60;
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
                    if (pol === 'alternating') {
                      targetTick = Math.min(targetTick, nextViewFlipTick);
                    }
                    const stepCount = Math.max(1, Math.min(5, targetTick - curT));
                    const spd = api.getPlaybackSpeed();
                    clk.stepMs(stepCount * (100 / spd));
                    obs = api.observe();
                    const t = obs.tick;
                    if (obs.result === 'running' && api.isPaused()) {
                      api.resume();
                    }
                    if (pol === 'alternating' && t >= nextViewFlipTick && obs.result === 'running') {
                      api.setViewMode(api.getViewMode() === '3d' ? '2d' : '3d');
                      nextViewFlipTick += 60;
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
                  return api.exportReplay();
                },
                { sched: schedule, spds: sm.speeds, pol: policy }
              );

              const actualCanonical = canonicalize(actualRaw);
              const match = actualCanonical === expectedCanonical;
              const entry = {
                route: route.name,
                policy,
                mode: sm.label,
                match,
                endTick: actualRaw.endTick,
                sha256: createHash('sha256').update(actualCanonical).digest('hex'),
              };
              results.push(entry);
              expect(match, `Parity mismatch for ${route.name} (${policy} @ ${sm.label})`).toBe(true);
            }

            fs.mkdirSync(PARITY_OUT_DIR, { recursive: true });
            fs.writeFileSync(
              path.join(PARITY_OUT_DIR, `${route.name}-${policy}-parity.json`),
              JSON.stringify({ route: route.name, policy, totalRuns: results.length, allPassed: results.every((r) => r.match), results }, null, 2) + '\n'
            );
            expect(results.length).toBe(6);
            expect(sharedErrors).toEqual([]);
          });
        }
      }
    });
  }
});
