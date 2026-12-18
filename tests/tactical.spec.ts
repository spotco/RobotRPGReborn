import { expect, test } from '@playwright/test';

test.describe('AEGIS LINE Sector 07 — Daytime Tokyo Tactical Combat', () => {
  test('deploys with transparent returning pilot portraits, pauses time, queues coordinated orders, and executes with anime cut-in', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await expect(page.getByTestId('briefing-modal')).toBeVisible();

    // Verify all 3 returning pilot transparent portraits load cleanly on the briefing modal
    const briefingPortraitWidths = await page.evaluate(() =>
      Array.from(document.querySelectorAll('#briefing-modal img')).map((im) => ({
        alt: (im as HTMLImageElement).alt,
        w: (im as HTMLImageElement).naturalWidth,
        h: (im as HTMLImageElement).naturalHeight,
      }))
    );
    expect(briefingPortraitWidths.length).toBe(3);
    for (const p of briefingPortraitWidths) {
      expect(p.w).toBeGreaterThan(100);
      expect(p.h).toBeGreaterThan(100);
    }

    await page.getByTestId('deploy-btn').click();
    await expect(page.getByTestId('briefing-modal')).toBeHidden();

    // Verify HUD deck shows HARU, KURUMI, and SAYA
    await expect(page.getByTestId('squad-card-ally_haru')).toContainText('HARU');
    await expect(page.getByTestId('squad-card-ally_kurumi')).toContainText('KURUMI');
    await expect(page.getByTestId('squad-card-ally_saya')).toContainText('SAYA');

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

    // Select Haru (1), click ground to queue move, select Saya (3) and queue Starfall EMP on Goliath via [Q] + canvas click
    await page.keyboard.press('1');
    const flankPt = await page.evaluate(() => window.__ROBOT_RPG__!.screenPosForWorld(-9.5, 0, -4.5));
    await page.mouse.click(flankPt.x, flankPt.y);

    await page.getByTestId('ab-btn-ally_saya').click();
    const goliathPt = await page.evaluate(() => {
      const g = window.__ROBOT_RPG__!.getSnapshot().units.find((u) => u.id === 'enemy_goliath')!;
      return window.__ROBOT_RPG__!.screenPosForWorld(g.x, 0.5, g.z);
    });
    await page.mouse.click(goliathPt.x, goliathPt.y);

    const queued = await page.evaluate(() => window.__ROBOT_RPG__!.getSnapshot());
    expect(queued.units.find((u) => u.id === 'ally_haru')!.moveTarget).not.toBeNull();
    expect(queued.units.find((u) => u.id === 'ally_saya')!.hasQueuedAbility).toBe(true);

    // Resume live execution — Haru moves and Saya fires Starfall EMP (triggering cut-in & shattering Goliath's shield!)
    const startX = queued.units.find((u) => u.id === 'ally_haru')!.x;
    const startZ = queued.units.find((u) => u.id === 'ally_haru')!.z;
    await page.getByTestId('pause-toggle').click();

    await expect(page.getByTestId('pilot-cutin')).toBeVisible({ timeout: 2500 });

    await page.waitForFunction(
      () => window.__ROBOT_RPG__!.getSnapshot().metrics.coreShatters >= 1,
      { timeout: 6000 }
    );

    const after = await page.evaluate(() => window.__ROBOT_RPG__!.getSnapshot());
    expect(after.phase).toBe('live');
    const haruAfter = after.units.find((u) => u.id === 'ally_haru')!;
    expect(Math.hypot(haruAfter.x - startX, haruAfter.z - startZ)).toBeGreaterThan(1.4);
    expect(after.metrics.abilitiesUsed).toBeGreaterThanOrEqual(1);
    expect(after.metrics.coreShatters).toBeGreaterThanOrEqual(1);
    expect(errors).toEqual([]);
  });

  test('tactical counterplay: Goliath telegraphs Siege Beam and Haru Booster Dash shatters its core', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByTestId('deploy-btn').click();

    // Wait for Goliath's first Siege Beam telegraph to appear (~3.5s)
    await page.waitForFunction(
      () => window.__ROBOT_RPG__!.getSnapshot().activeTelegraphs.some((t) => t.kind === 'siege_beam'),
      { timeout: 8000 }
    );

    // Pause, queue Haru Booster Dash directly behind Goliath's back core, and execute!
    await page.keyboard.press('Space');
    await page.evaluate(() => {
      const api = window.__ROBOT_RPG__!;
      const g = api.getSnapshot().units.find((u) => u.id === 'enemy_goliath')!;
      api.castAbility('ally_haru', g.x - 1.5, g.z - 2.6, null);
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
