import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const SHOT_DIR = path.resolve('tmp/screenshots');

test.describe('AEGIS LINE — Tactical Combat v2 (First Breach)', () => {
  test.beforeAll(() => {
    fs.mkdirSync(SHOT_DIR, { recursive: true });
  });

  test('boots Astra certified scenario, renders HP/EN/BR & Q/E/F skills, supports pause/order/advance, and captures screenshots', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await page.goto('/');
    await expect(page.getByTestId('briefing-modal')).toBeVisible();
    await page.evaluate(() => window.__ROBOT_RPG__!.waitForModels());
    await page.screenshot({ path: path.join(SHOT_DIR, 'v2_01_briefing.png') });

    // Deploy starts paused at tick 0 for deliberate opening orders
    await page.getByTestId('deploy-btn').click();
    await expect(page.getByTestId('briefing-modal')).toBeHidden();

    const snap0 = await page.evaluate(() => window.__ROBOT_RPG__!.snapshot());
    expect(snap0.tick).toBe(0);
    expect(snap0.phase).toBe('paused');
    expect(snap0.units.filter((u) => u.team === 'ally' && u.alive).length).toBe(4);
    expect(snap0.units.filter((u) => u.team === 'enemy' && u.alive).length).toBe(2);

    // Verify all 4 pilot cards show HP/EN/BR bars and 3 skill buttons (Q / E / F)
    for (const id of ['ally_ren', 'ally_kurumi', 'ally_manami', 'ally_simone']) {
      const card = page.getByTestId(`squad-card-${id}`);
      await expect(card).toBeVisible();
      await expect(card).toContainText('HP');
      await expect(card).toContainText('EN');
      await expect(card).toContainText('BR');
      const cardBox = (await card.boundingBox())!;
      for (const slot of ['Q', 'E', 'F']) {
        const btn = page.getByTestId(`ab-btn-${id}-${slot}`);
        await expect(btn).toBeVisible();
        const btnBox = (await btn.boundingBox())!;
        expect(btnBox.y + btnBox.height).toBeLessThanOrEqual(cardBox.y + cardBox.height + 1);
      }
    }

    await page.screenshot({ path: path.join(SHOT_DIR, 'v2_02_initial_pause.png') });

    // Test Space toggles live ↔ paused and advances fixed 10Hz ticks
    await page.keyboard.press('Space');
    await page.waitForFunction(() => window.__ROBOT_RPG__!.snapshot().tick >= 2, { timeout: 6000 });
    await page.keyboard.press('Space');
    const p1 = await page.evaluate(() => window.__ROBOT_RPG__!.snapshot());
    expect(p1.phase).toBe('paused');
    await page.waitForTimeout(350);
    const p2 = await page.evaluate(() => window.__ROBOT_RPG__!.snapshot());
    expect(p2.tick).toBe(p1.tick);

    // Reset cleanly and replay opening of Astra's certified strategy via window.__ROBOT_RPG__
    await page.evaluate(() => window.__ROBOT_RPG__!.reset());
    await page.evaluate(() => {
      const api = window.__ROBOT_RPG__!;
      api.executeBatch([
        'plan kurumi draw enemy_guard',
        'plan ren assault enemy_guard left',
        'plan manami suppress enemy_guard',
        'plan simone enable ren enemy_guard',
        'then simone move @support',
      ]);
      api.advance(14);
    });

    const mid = await page.evaluate(() => window.__ROBOT_RPG__!.snapshot());
    expect(mid.tick).toBe(14);
    expect(mid.metrics.enemyBreaks).toBeGreaterThanOrEqual(1);
    expect(mid.metrics.enemyCastsInterruptedByBreak).toBeGreaterThanOrEqual(1);
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(SHOT_DIR, 'v2_03_mid_combat_break.png') });

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('AT-70 browser and Node replay parity on certified win.replay.json', async ({ page }) => {
    const winReplay = JSON.parse(fs.readFileSync(path.resolve('content/combat/replays/win.replay.json'), 'utf8'));
    await page.goto('/');
    const vr = await page.evaluate((rep) => window.__ROBOT_RPG__!.verifyReplay(rep), winReplay);
    expect(vr.ok).toBe(true);
    expect(vr.ticksVerified).toBe(166);
    expect(vr.firstMismatch).toBeNull();
  });

  test('keyboard pilot selection (1-4), skill aim (Q/E/F), ESC cancel, and restart (R)', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('deploy-btn').click();

    await page.keyboard.press('2');
    await expect(page.getByTestId('squad-card-ally_kurumi')).toHaveClass(/selected/);
    await page.keyboard.press('e');
    await expect(page.getByTestId('ab-btn-ally_kurumi-E')).toHaveClass(/aiming/);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('ab-btn-ally_kurumi-E')).not.toHaveClass(/aiming/);

    // Advance then restart with R
    await page.evaluate(() => window.__ROBOT_RPG__!.advance(5));
    expect((await page.evaluate(() => window.__ROBOT_RPG__!.snapshot())).tick).toBe(5);
    await page.keyboard.press('r');
    expect((await page.evaluate(() => window.__ROBOT_RPG__!.snapshot())).tick).toBe(0);
  });
});
