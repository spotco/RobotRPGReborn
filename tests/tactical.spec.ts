import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const ROOT = process.cwd();
const REPLAY_A_PATH = path.join(ROOT, 'artifacts', 'combat-v3', 'tactical-a.replay.json');
const REPLAY_B_PATH = path.join(ROOT, 'artifacts', 'combat-v3', 'tactical-b.replay.json');

test.describe('Tactical Combat v3 Browser Prototype & Parity', () => {
  test('Top-down HUD, controls, live cast/taunt visibility, and exact Browser-Node replay parity (T41 / P4-06)', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    // Wait for window.__ROBOT_RPG__ v3.0.0 boot
    await page.waitForFunction(() => Boolean((window as unknown as { __ROBOT_RPG__?: { version: string } }).__ROBOT_RPG__));

    const meta = await page.evaluate(() => {
      const api = (window as unknown as { __ROBOT_RPG__: any }).__ROBOT_RPG__;
      return {
        version: api.version,
        ruleset: api.ruleset,
        paused: api.isPaused(),
        obs: api.observe(),
      };
    });

    expect(meta.version).toBe('3.0.0');
    expect(meta.ruleset).toBe('tactical-v3');
    expect(meta.paused).toBe(true);
    expect(meta.obs.tick).toBe(0);
    expect(meta.obs.units.length).toBe(7);

    // Verify all 4 pilot cards and literal Q/E skill names are rendered and unclipped
    for (const [id, qName, eName] of [
      ['ally_ren', 'Back Melee Attack', 'Dash Forward Attack'],
      ['ally_kurumi', 'AoE Taunt Channel', 'Interrupt Melee Attack'],
      ['ally_manami', 'Single Target Ranged Attack', 'Arcing Area Barrage'],
      ['ally_simone', 'Heal Target', 'Increase Damage Taken'],
    ]) {
      const card = page.getByTestId(`pilot-card-${id}`);
      await expect(card).toBeVisible();
      await expect(page.getByTestId(`skill-${id}-Q`)).toContainText(qName);
      await expect(page.getByTestId(`skill-${id}-E`)).toContainText(eName);
    }

    // Screenshot 1: Initial paused top-down battlefield
    fs.mkdirSync(path.join(ROOT, 'tmp'), { recursive: true });
    await page.screenshot({ path: path.join(ROOT, 'tmp', 'e2e_v3_01_start.png') });

    // Human hotkey check: press '2' (Kurumi), press 'q' (AoE Taunt Channel immediate!)
    await page.keyboard.press('2');
    await page.keyboard.press('q');

    const afterTaunt = await page.evaluate(() => {
      const api = (window as unknown as { __ROBOT_RPG__: any }).__ROBOT_RPG__;
      const obs = api.observe();
      const kurumi = obs.units.find((u: any) => u.id === 'ally_kurumi');
      const sent = obs.units.find((u: any) => u.id === 'enemy_sentinel');
      return {
        tick: obs.tick,
        kurumiEnergy: kurumi.resources.energy,
        auraTotalTicks: kurumi.actions.aura?.totalTicks,
        auraPhase: kurumi.actions.aura?.phase,
        sentForced: sent.forcedTargetId,
      };
    });

    expect(afterTaunt.tick).toBe(0);
    expect(afterTaunt.kurumiEnergy).toBe(88);
    expect(afterTaunt.auraPhase).toBe('channel');
    expect(afterTaunt.auraTotalTicks).toBeNull();
    expect(afterTaunt.sentForced).toBe('ally_kurumi');

    // Advance mid-combat via DSL to show live casts, danger telegraphs, targeting lines, and tracers
    await page.evaluate(() => {
      const api = (window as unknown as { __ROBOT_RPG__: any }).__ROBOT_RPG__;
      api.exec('kurumi move @front\nren move @north_route\nsimone cast E hound\nmanami cast Q hound');
      api.advance(18);
    });

    const midObs = await page.evaluate(() => (window as unknown as { __ROBOT_RPG__: any }).__ROBOT_RPG__.observe());
    expect(midObs.tick).toBe(18);
    expect(midObs.targeting.length).toBeGreaterThan(3);

    // Screenshot 2: Mid-combat with taunt circle, targeting arrows, enemy casts, and Action Monitor
    await page.screenshot({ path: path.join(ROOT, 'tmp', 'e2e_v3_02_midfight.png') });

    // T41 & P4-06: Exact Browser <-> Node replay verification for BOTH certified winning scripts!
    const replayA = JSON.parse(fs.readFileSync(REPLAY_A_PATH, 'utf8'));
    const replayB = JSON.parse(fs.readFileSync(REPLAY_B_PATH, 'utf8'));

    const parity = await page.evaluate(
      ({ rA, rB }) => {
        const api = (window as unknown as { __ROBOT_RPG__: any }).__ROBOT_RPG__;
        const verA = api.verifyReplay(rA);
        const verB = api.verifyReplay(rB);
        const loadedA = api.loadReplay(rA);
        const exportedA = api.exportReplay();
        return {
          verA,
          verB,
          loadedResult: loadedA.result,
          loadedTick: loadedA.tick,
          loadedPaused: api.isPaused(),
          exportedEndTick: exportedA.endTick,
          exportedEventsCount: exportedA.expectedEvents.length,
          origEventsCount: rA.expectedEvents.length,
        };
      },
      { rA: replayA, rB: replayB }
    );

    expect(parity.verA.ok).toBe(true);
    expect(parity.verB.ok).toBe(true);
    expect(parity.loadedResult).toBe('victory');
    expect(parity.loadedTick).toBe(replayA.endTick);
    expect(parity.loadedPaused).toBe(true);
    expect(parity.exportedEventsCount).toBe(parity.origEventsCount);

    await expect(page.getByTestId('outcome-modal')).toBeVisible();
    await expect(page.getByTestId('outcome-modal')).toContainText('VICTORY');

    // Screenshot 3: Victory modal & final board after verified Tactical A replay
    await page.screenshot({ path: path.join(ROOT, 'tmp', 'e2e_v3_03_victory.png') });

    // Verify restart button resets cleanly to paused tick 0
    await page.getByTestId('play-again-btn').click();
    const afterReset = await page.evaluate(() => {
      const api = (window as unknown as { __ROBOT_RPG__: any }).__ROBOT_RPG__;
      return { tick: api.observe().tick, paused: api.isPaused(), result: api.observe().result };
    });
    expect(afterReset.tick).toBe(0);
    expect(afterReset.paused).toBe(true);
    expect(afterReset.result).toBe('running');

    expect(errors).toEqual([]);
  });
});
