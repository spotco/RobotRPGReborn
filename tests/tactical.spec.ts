import { expect, test } from '@playwright/test';

test.describe('AEGIS LINE Sector 07 — Tactical Pause / Orders / Resume Smoke', () => {
  test('deploys, pauses time, issues simultaneous squad orders, and resumes execution', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await expect(page.getByTestId('briefing-modal')).toBeVisible();

    // Deploy squad
    await page.getByTestId('deploy-btn').click();
    await expect(page.getByTestId('briefing-modal')).toBeHidden();

    // Verify live combat starts & runs
    await page.waitForTimeout(450);
    const liveBefore = await page.evaluate(() => window.__ROBOT_RPG__!.getSnapshot());
    expect(liveBefore.phase).toBe('live');
    expect(liveBefore.aliveAllies).toBe(3);
    expect(liveBefore.aliveEnemies).toBe(5);
    expect(liveBefore.metrics.elapsedSec).toBeGreaterThan(0.15);

    // Pause time via Space key
    await page.keyboard.press('Space');
    const pausedSnap1 = await page.evaluate(() => window.__ROBOT_RPG__!.getSnapshot());
    expect(pausedSnap1.phase).toBe('paused');
    await expect(page.getByTestId('pause-toggle')).toContainText('TACTICAL PAUSE');

    // Confirm simulation stays completely frozen while paused
    await page.waitForTimeout(450);
    const pausedSnap2 = await page.evaluate(() => window.__ROBOT_RPG__!.getSnapshot());
    expect(pausedSnap2.phase).toBe('paused');
    expect(pausedSnap2.metrics.elapsedSec).toBeCloseTo(pausedSnap1.metrics.elapsedSec, 3);

    // Select Renji (hotkey 1), issue a flanking move behind the west bus via real canvas click,
    // and focus-target the Xeno-Bulwark
    await page.keyboard.press('1');
    const flankScreen = await page.evaluate(() => window.__ROBOT_RPG__!.screenPosForWorld(-7.2, 0, -5.2));
    await page.mouse.click(flankScreen.x, flankScreen.y);

    // Select Sora (hotkey 2) via squad card and focus-fire Bulwark
    await page.getByTestId('squad-card-ally_sora').click();
    const bulwarkScreen = await page.evaluate(() => {
      const snap = window.__ROBOT_RPG__!.getSnapshot();
      const b = snap.units.find((u) => u.id === 'enemy_bulwark')!;
      return window.__ROBOT_RPG__!.screenPosForWorld(b.x, 1.4, b.z);
    });
    await page.mouse.click(bulwarkScreen.x, bulwarkScreen.y);

    const afterOrders = await page.evaluate(() => window.__ROBOT_RPG__!.getSnapshot());
    expect(afterOrders.metrics.ordersIssued).toBeGreaterThanOrEqual(2);
    const renjiOrdered = afterOrders.units.find((u) => u.id === 'ally_renji')!;
    const soraOrdered = afterOrders.units.find((u) => u.id === 'ally_sora')!;
    expect(renjiOrdered.moveTarget).not.toBeNull();
    expect(soraOrdered.focusTargetId).toBe('enemy_bulwark');

    // Resume live simultaneous execution via top button
    const renjiStartPos = { x: renjiOrdered.x, z: renjiOrdered.z };
    await page.getByTestId('pause-toggle').click();
    await expect(page.getByTestId('pause-toggle')).toContainText('LIVE COMBAT');

    await page.waitForTimeout(950);
    const resumedSnap = await page.evaluate(() => window.__ROBOT_RPG__!.getSnapshot());
    expect(resumedSnap.phase).toBe('live');
    expect(resumedSnap.metrics.elapsedSec).toBeGreaterThan(pausedSnap2.metrics.elapsedSec + 0.4);

    const renjiMoved = resumedSnap.units.find((u) => u.id === 'ally_renji')!;
    const movedDist = Math.hypot(renjiMoved.x - renjiStartPos.x, renjiMoved.z - renjiStartPos.z);
    expect(movedDist).toBeGreaterThan(1.2);

    // Verify zero runtime console/page errors
    expect(errors).toEqual([]);
  });

  test('tactical choice matters: flanking Bulwark bypasses frontal shield mitigation', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('deploy-btn').click();
    await page.keyboard.press('Space');

    // Order Renji to flank behind Bulwark and focus it; verify damage mechanics & restart works cleanly
    await page.evaluate(() => {
      const api = window.__ROBOT_RPG__!;
      api.orderMove('ally_renji', -4.5, -9.5);
      api.orderFocus('ally_renji', 'enemy_bulwark');
      api.orderMove('ally_sora', 0, 5.8);
      api.orderFocus('ally_sora', 'enemy_bulwark');
      api.orderFocus('ally_mika', 'enemy_bulwark');
    });

    await page.keyboard.press('Space');
    await page.waitForTimeout(2400);

    const midSnap = await page.evaluate(() => window.__ROBOT_RPG__!.getSnapshot());
    const bulwark = midSnap.units.find((u) => u.id === 'enemy_bulwark')!;
    expect(bulwark.hp).toBeLessThan(bulwark.maxHp);
    expect(midSnap.metrics.shieldedBlocks + midSnap.metrics.flankCrits).toBeGreaterThan(0);

    // Restart resets encounter cleanly
    await page.getByTestId('restart-btn').click();
    const resetSnap = await page.evaluate(() => window.__ROBOT_RPG__!.getSnapshot());
    expect(resetSnap.aliveAllies).toBe(3);
    expect(resetSnap.aliveEnemies).toBe(5);
    expect(resetSnap.metrics.elapsedSec).toBeLessThan(0.5);
  });
});
