import { expect, test } from '@playwright/test';

test.describe('AEGIS LINE Sector 07 — Deliberate Tactical Combat', () => {
  test('deploys, pauses time, queues coordinated move + signature abilities, and executes simultaneously', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await expect(page.getByTestId('briefing-modal')).toBeVisible();

    await page.getByTestId('deploy-btn').click();
    await expect(page.getByTestId('briefing-modal')).toBeHidden();

    // Live combat runs cleanly
    await page.waitForTimeout(550);
    const liveSnap = await page.evaluate(() => window.__ROBOT_RPG__!.getSnapshot());
    expect(liveSnap.phase).toBe('live');
    expect(liveSnap.aliveAllies).toBe(3);
    expect(liveSnap.aliveEnemies).toBe(4);
    expect(liveSnap.metrics.elapsedSec).toBeGreaterThan(0.2);

    // Pause time via Space and verify complete simulation freeze
    await page.keyboard.press('Space');
    const p1 = await page.evaluate(() => window.__ROBOT_RPG__!.getSnapshot());
    expect(p1.phase).toBe('paused');
    await page.waitForTimeout(450);
    const p2 = await page.evaluate(() => window.__ROBOT_RPG__!.getSnapshot());
    expect(p2.metrics.elapsedSec).toBeCloseTo(p1.metrics.elapsedSec, 3);

    // Select Renji (1), click ground to queue move, select Mika (3) and queue Starfall EMP on Goliath via [Q] + canvas click
    await page.keyboard.press('1');
    const flankPt = await page.evaluate(() => window.__ROBOT_RPG__!.screenPosForWorld(-9.5, 0, -4.5));
    await page.mouse.click(flankPt.x, flankPt.y);

    await page.getByTestId('ab-btn-ally_mika').click();
    const goliathPt = await page.evaluate(() => {
      const g = window.__ROBOT_RPG__!.getSnapshot().units.find((u) => u.id === 'enemy_goliath')!;
      return window.__ROBOT_RPG__!.screenPosForWorld(g.x, 0.5, g.z);
    });
    await page.mouse.click(goliathPt.x, goliathPt.y);

    const queued = await page.evaluate(() => window.__ROBOT_RPG__!.getSnapshot());
    expect(queued.units.find((u) => u.id === 'ally_renji')!.moveTarget).not.toBeNull();
    expect(queued.units.find((u) => u.id === 'ally_mika')!.hasQueuedAbility).toBe(true);

    // Resume live execution — Renji moves and Mika fires Starfall EMP shattering Goliath's shield!
    const startX = queued.units.find((u) => u.id === 'ally_renji')!.x;
    const startZ = queued.units.find((u) => u.id === 'ally_renji')!.z;
    await page.getByTestId('pause-toggle').click();

    await page.waitForFunction(
      () => window.__ROBOT_RPG__!.getSnapshot().metrics.coreShatters >= 1,
      { timeout: 6000 }
    );

    const after = await page.evaluate(() => window.__ROBOT_RPG__!.getSnapshot());
    expect(after.phase).toBe('live');
    const renjiAfter = after.units.find((u) => u.id === 'ally_renji')!;
    expect(Math.hypot(renjiAfter.x - startX, renjiAfter.z - startZ)).toBeGreaterThan(1.4);
    expect(after.metrics.abilitiesUsed).toBeGreaterThanOrEqual(1);
    expect(after.metrics.coreShatters).toBeGreaterThanOrEqual(1);
    expect(errors).toEqual([]);
  });

  test('tactical counterplay: Goliath telegraphs Siege Beam and Renji Booster Dash shatters its core', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('deploy-btn').click();

    // Wait for Goliath's first Siege Beam telegraph to appear (~3.5s)
    await page.waitForFunction(
      () => window.__ROBOT_RPG__!.getSnapshot().activeTelegraphs.some((t) => t.kind === 'siege_beam'),
      { timeout: 8000 }
    );

    // Pause, queue Renji Booster Dash directly behind Goliath's back core, and execute!
    await page.keyboard.press('Space');
    await page.evaluate(() => {
      const api = window.__ROBOT_RPG__!;
      const g = api.getSnapshot().units.find((u) => u.id === 'enemy_goliath')!;
      api.castAbility('ally_renji', g.x - 1.5, g.z - 2.6, null);
    });
    await page.keyboard.press('Space');
    await page.waitForTimeout(900);

    const afterShatter = await page.evaluate(() => window.__ROBOT_RPG__!.getSnapshot());
    const goliath = afterShatter.units.find((u) => u.id === 'enemy_goliath')!;
    expect(afterShatter.metrics.coreShatters).toBeGreaterThanOrEqual(1);
    expect(goliath.shieldDown || !goliath.alive).toBe(true);

    // Clean restart works
    await page.getByTestId('restart-btn').click();
    const resetSnap = await page.evaluate(() => window.__ROBOT_RPG__!.getSnapshot());
    expect(resetSnap.aliveAllies).toBe(3);
    expect(resetSnap.aliveEnemies).toBe(4);
  });
});
