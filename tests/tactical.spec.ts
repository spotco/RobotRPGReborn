import { expect, test } from '@playwright/test';

test.describe('AEGIS LINE Sector 07 — Daytime Tokyo Tactical Combat', () => {
  test('deploys with transparent returning pilot portraits, pauses time, queues coordinated orders, and executes with anime cut-in', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await expect(page.getByTestId('briefing-modal')).toBeVisible();

    // Verify all 4 pilot transparent portraits load cleanly on the briefing modal
    const briefingPortraitWidths = await page.evaluate(() =>
      Array.from(document.querySelectorAll('#briefing-modal .tactic-portrait-stage img')).map((im) => ({
        alt: (im as HTMLImageElement).alt,
        w: (im as HTMLImageElement).naturalWidth,
        h: (im as HTMLImageElement).naturalHeight,
      }))
    );
    expect(briefingPortraitWidths.length).toBe(4);
    expect(briefingPortraitWidths.map((p) => p.alt)).toContain('Simone');
    for (const p of briefingPortraitWidths) {
      expect(p.w).toBeGreaterThan(100);
      expect(p.h).toBeGreaterThan(100);
    }

    // Verify all 4 role icons and 4 skill icons load on the briefing tactic cards
    const briefingIconWidths = await page.evaluate(() =>
      Array.from(document.querySelectorAll('#briefing-modal .briefing-icon-row img')).map((im) => ({
        src: (im as HTMLImageElement).src,
        w: (im as HTMLImageElement).naturalWidth,
        h: (im as HTMLImageElement).naturalHeight,
      }))
    );
    expect(briefingIconWidths.length).toBe(8);
    for (const icon of briefingIconWidths) {
      expect(icon.w).toBeGreaterThan(0);
      expect(icon.h).toBeGreaterThan(0);
    }

    await page.getByTestId('deploy-btn').click();
    await expect(page.getByTestId('briefing-modal')).toBeHidden();

    // Verify HUD deck shows REN, KURUMI, MANAMI, and SIMONE (with role badges)
    await expect(page.getByTestId('squad-card-ally_ren')).toContainText('REN');
    await expect(page.getByTestId('squad-card-ally_kurumi')).toContainText('KURUMI');
    await expect(page.getByTestId('squad-card-ally_manami')).toContainText('MANAMI');
    await expect(page.getByTestId('squad-card-ally_simone')).toContainText('SIMONE');
    await expect(page.getByTestId('squad-card-ally_ren')).toContainText('ATK');
    await expect(page.getByTestId('squad-card-ally_kurumi')).toContainText('DEF');
    await expect(page.getByTestId('squad-card-ally_manami')).toContainText('RNG');
    await expect(page.getByTestId('squad-card-ally_simone')).toContainText('SUP');

    // Verify all 4 role icons and 4 skill icons load in the squad deck
    const deckIconWidths = await page.evaluate(() =>
      Array.from(document.querySelectorAll('#squad-deck img.role-badge-icon, #squad-deck img.ab-skill-icon')).map(
        (im) => ({
          src: (im as HTMLImageElement).src,
          w: (im as HTMLImageElement).naturalWidth,
          h: (im as HTMLImageElement).naturalHeight,
        })
      )
    );
    expect(deckIconWidths.length).toBe(8);
    for (const icon of deckIconWidths) {
      expect(icon.w).toBeGreaterThan(0);
      expect(icon.h).toBeGreaterThan(0);
    }

    // Live combat runs cleanly (wait on sim clock rather than fixed timeout for SwiftShader headroom)
    await page.waitForFunction(
      () => window.__ROBOT_RPG__!.getSnapshot().metrics.elapsedSec > 0.2,
      { timeout: 6000 }
    );
    const liveSnap = await page.evaluate(() => window.__ROBOT_RPG__!.getSnapshot());
    expect(liveSnap.phase).toBe('live');
    expect(liveSnap.aliveAllies).toBe(4);
    expect(liveSnap.aliveEnemies).toBe(4);
    expect(liveSnap.metrics.elapsedSec).toBeGreaterThan(0.2);

    // Pause time via Space and verify complete simulation freeze
    await page.keyboard.press('Space');
    const p1 = await page.evaluate(() => window.__ROBOT_RPG__!.getSnapshot());
    expect(p1.phase).toBe('paused');
    await page.waitForTimeout(450);
    const p2 = await page.evaluate(() => window.__ROBOT_RPG__!.getSnapshot());
    expect(p2.metrics.elapsedSec).toBeCloseTo(p1.metrics.elapsedSec, 3);

    // Select Ren (1), click ground to queue move, select Manami (3) and queue Starfall EMP on Goliath via [Q] + canvas click
    await page.keyboard.press('1');
    const flankPt = await page.evaluate(() => window.__ROBOT_RPG__!.screenPosForWorld(-9.5, 0, -4.5));
    await page.mouse.click(flankPt.x, flankPt.y);

    await page.getByTestId('ab-btn-ally_manami').click();
    const goliathPt = await page.evaluate(() => {
      const g = window.__ROBOT_RPG__!.getSnapshot().units.find((u) => u.id === 'enemy_goliath')!;
      return window.__ROBOT_RPG__!.screenPosForWorld(g.x, 0.5, g.z);
    });
    await page.mouse.click(goliathPt.x, goliathPt.y);

    const queued = await page.evaluate(() => window.__ROBOT_RPG__!.getSnapshot());
    expect(queued.units.find((u) => u.id === 'ally_ren')!.moveTarget).not.toBeNull();
    expect(queued.units.find((u) => u.id === 'ally_manami')!.hasQueuedAbility).toBe(true);

    // Resume live execution — Ren moves and Manami fires Starfall EMP (triggering cut-in & shattering Goliath's shield!)
    const startX = queued.units.find((u) => u.id === 'ally_ren')!.x;
    const startZ = queued.units.find((u) => u.id === 'ally_ren')!.z;
    await page.getByTestId('pause-toggle').click();

    await expect(page.getByTestId('pilot-cutin')).toBeVisible({ timeout: 2500 });

    await page.waitForFunction(
      () => window.__ROBOT_RPG__!.getSnapshot().metrics.coreShatters >= 1,
      { timeout: 6000 }
    );

    const after = await page.evaluate(() => window.__ROBOT_RPG__!.getSnapshot());
    expect(after.phase).toBe('live');
    const renAfter = after.units.find((u) => u.id === 'ally_ren')!;
    expect(Math.hypot(renAfter.x - startX, renAfter.z - startZ)).toBeGreaterThan(1.4);
    expect(after.metrics.abilitiesUsed).toBeGreaterThanOrEqual(1);
    expect(after.metrics.coreShatters).toBeGreaterThanOrEqual(1);
    expect(errors).toEqual([]);
  });

  test('tactical counterplay: Goliath telegraphs Siege Beam and Ren Booster Dash shatters its core', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByTestId('deploy-btn').click();

    // Wait for Goliath's first Siege Beam telegraph to appear (~3.5s)
    await page.waitForFunction(
      () => window.__ROBOT_RPG__!.getSnapshot().activeTelegraphs.some((t) => t.kind === 'siege_beam'),
      { timeout: 8000 }
    );

    // Pause, queue Ren Booster Dash directly behind Goliath's back core, and execute!
    // First move Ren closer to Goliath so the 13.5-unit dash range actually reaches the back core.
    await page.keyboard.press('Space');
    await page.evaluate(() => {
      const api = window.__ROBOT_RPG__!;
      const g = api.getSnapshot().units.find((u) => u.id === 'enemy_goliath')!;
      const h = api.getSnapshot().units.find((u) => u.id === 'ally_ren')!;
      // Stage Ren ~12 units south of Goliath (inside dash range), then dash behind its core.
      api.orderMove('ally_ren', g.x, g.z + 12);
    });
    await page.keyboard.press('Space');
    await page.waitForFunction(
      () => {
        const s = window.__ROBOT_RPG__!.getSnapshot();
        const g = s.units.find((u) => u.id === 'enemy_goliath')!;
        const h = s.units.find((u) => u.id === 'ally_ren')!;
        return Math.hypot(h.x - g.x, h.z - g.z) <= 13.5;
      },
      { timeout: 8000 }
    );
    await page.keyboard.press('Space');
    await page.evaluate(() => {
      const api = window.__ROBOT_RPG__!;
      const g = api.getSnapshot().units.find((u) => u.id === 'enemy_goliath')!;
      api.castAbility('ally_ren', g.x - 1.5, g.z - 2.6, null);
    });
    await page.keyboard.press('Space');
    await page.waitForFunction(
      () => window.__ROBOT_RPG__!.getSnapshot().metrics.coreShatters >= 1,
      { timeout: 6000 }
    );

    const afterShatter = await page.evaluate(() => window.__ROBOT_RPG__!.getSnapshot());
    const goliath = afterShatter.units.find((u) => u.id === 'enemy_goliath')!;
    expect(afterShatter.metrics.coreShatters).toBeGreaterThanOrEqual(1);
    expect(goliath.shieldDown || !goliath.alive).toBe(true);

    // Clean restart works
    await page.getByTestId('restart-btn').click();
    const resetSnap = await page.evaluate(() => window.__ROBOT_RPG__!.getSnapshot());
    expect(resetSnap.aliveAllies).toBe(4);
    expect(resetSnap.aliveEnemies).toBe(4);
  });

  test('Simone Grace Bloom can be cast and creates a repair field', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('deploy-btn').click();

    // Pause, select Simone (4), and queue Grace Bloom on her own position.
    await page.keyboard.press('Space');
    await page.keyboard.press('4');
    const castOk = await page.evaluate(() => {
      const api = window.__ROBOT_RPG__!;
      const s = api.getSnapshot().units.find((u) => u.id === 'ally_simone')!;
      return api.castAbility('ally_simone', s.x, s.z, null);
    });
    expect(castOk).toBe(true);
    const queued = await page.evaluate(() => window.__ROBOT_RPG__!.getSnapshot());
    expect(queued.units.find((u) => u.id === 'ally_simone')!.hasQueuedAbility).toBe(true);

    // Resume live execution — the field should appear and Simone's ability should be on cooldown.
    await page.keyboard.press('Space');
    await page.waitForFunction(
      () => window.__ROBOT_RPG__!.getSnapshot().repairFields.length >= 1,
      { timeout: 4000 }
    );
    const after = await page.evaluate(() => window.__ROBOT_RPG__!.getSnapshot());
    expect(after.repairFields[0].radius).toBe(4.5);
    expect(after.units.find((u) => u.id === 'ally_simone')!.abilityReady).toBe(false);
    expect(after.metrics.abilitiesUsed).toBeGreaterThanOrEqual(1);
  });
});
