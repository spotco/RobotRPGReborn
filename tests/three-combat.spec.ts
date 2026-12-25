import fs from 'node:fs';
import path from 'node:path';
import { expect, Page, test } from '@playwright/test';

const ROOT = process.cwd();
const SHOT_ROOT = path.join(ROOT, 'tmp', 'integration', '3d', 'screenshots');

async function waitForBootAndModels(page: Page) {
  await page.waitForFunction(
    () => Boolean((window as unknown as { __ROBOT_RPG__?: { version: string } }).__ROBOT_RPG__),
    undefined,
    { polling: 50 }
  );
  await page.evaluate(async () => {
    const api = (window as any).__ROBOT_RPG__;
    await api.waitForModels();
    await document.fonts.ready;
    api.snapCamera();
  });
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

function assertCornersInsideSafe(
  corners: Array<{ x: number; y: number }>,
  safe: { x: number; y: number; w: number; h: number },
  tolPx = 2.0
) {
  expect(corners.length).toBe(4);
  for (const c of corners) {
    expect(Number.isFinite(c.x) && Number.isFinite(c.y)).toBe(true);
    expect(c.x).toBeGreaterThanOrEqual(safe.x - tolPx);
    expect(c.x).toBeLessThanOrEqual(safe.x + safe.w + tolPx);
    expect(c.y).toBeGreaterThanOrEqual(safe.y - tolPx);
    expect(c.y).toBeLessThanOrEqual(safe.y + safe.h + tolPx);
  }
}

function assertZeroPlacedOverlap(
  placed: Array<{ id: string; x: number; y: number; w: number; h: number }>,
  label: string
) {
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      const a = placed[i];
      const b = placed[j];
      const overlap =
        a.x < b.x + b.w - 0.5 &&
        a.x + a.w > b.x + 0.5 &&
        a.y < b.y + b.h - 0.5 &&
        a.y + a.h > b.y + 0.5;
      expect(overlap, `${label}: placed overlap between ${a.id} and ${b.id}`).toBe(false);
    }
  }
}

test.describe('3D Tokyo Tactical Combat — Dual Camera, World Semantics, Picking & Visual Gates', () => {
  test('1. Gate D & E: 7 GLBs, <=1mm Box3 bounds, DPR2, picking, 4-frac flight, Aegis, wall-slam, collapse, queues & REFIT', async ({
    page,
    browser,
  }) => {
    test.setTimeout(420_000);
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await installControlledClock(page);

    for (const vp of [
      { width: 1440, height: 900 },
      { width: 1280, height: 720 },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/?view=3d');
      await waitForBootAndModels(page);

      // 1. All 7 GLB models loaded, grounded at minY ≈ 0, authoritative height, NO weaver_sniper.glb
      const snap = await page.evaluate(() => (window as any).__ROBOT_RPG_LAYOUT__());
      expect(snap.viewMode).toBe('3d');
      expect(snap.modelStatus).toHaveLength(7);
      const authUnitsById = new Map<string, any>(
        (await page.evaluate(() => (window as any).__ROBOT_RPG__.observe().units)).map((u: any) => [u.id, u])
      );
      for (const m of snap.modelStatus) {
        const expectedHeightM = (authUnitsById.get(m.unitId)?.body?.height ?? 1000) / 1000;
        expect(m.loaded, `GLB not loaded for ${m.unitId}`).toBe(true);
        expect(m.model).not.toBe('weaver_sniper.glb');
        expect(typeof m.minY === 'number' && Math.abs(m.minY) <= 0.15, `GLB ground contact off for ${m.unitId}: minY=${m.minY}`).toBe(true);
        expect(
          typeof m.maxY === 'number' && Math.abs(m.maxY - expectedHeightM) <= 0.25,
          `GLB height mismatch for ${m.unitId}: maxY=${m.maxY}, expected=${expectedHeightM}`
        ).toBe(true);
      }
      expect(snap.modelStatus.find((m: any) => m.unitId === 'enemy_mortar')?.model).toBe('weaver_mortar.glb');

      // 2. Exact <= 1 mm measured THREE.Box3 obstacle bounds
      expect(snap.renderedObstacles).toHaveLength(4);
      const obsById = new Map<string, any>(snap.renderedObstacles.map((o: any) => [o.id, o]));
      const expectBoundsExact = (actual: any, expected: { minX: number; maxX: number; minZ: number; maxZ: number; height: number }) => {
        expect(Math.abs(actual.boundsMm.minX - expected.minX)).toBeLessThanOrEqual(1);
        expect(Math.abs(actual.boundsMm.maxX - expected.maxX)).toBeLessThanOrEqual(1);
        expect(Math.abs(actual.boundsMm.minZ - expected.minZ)).toBeLessThanOrEqual(1);
        expect(Math.abs(actual.boundsMm.maxZ - expected.maxZ)).toBeLessThanOrEqual(1);
        expect(Math.abs(actual.boundsMm.height - expected.height)).toBeLessThanOrEqual(1);
      };
      expectBoundsExact(obsById.get('wall_north'), { minX: 9200, maxX: 10500, minZ: 1600, maxZ: 3900, height: 2600 });
      expectBoundsExact(obsById.get('wall_south'), { minX: 9200, maxX: 10500, minZ: 9650, maxZ: 11950, height: 2600 });
      expectBoundsExact(obsById.get('cover_north'), { minX: 14500, maxX: 16400, minZ: 8100, maxZ: 9000, height: 800 });
      expectBoundsExact(obsById.get('cover_south'), { minX: 12600, maxX: 14400, minZ: 9600, maxZ: 10500, height: 800 });
      expect(obsById.get('cover_north').rubbleVisible).toBe(false);
      expect(obsById.get('cover_south').rubbleVisible).toBe(false);

      // 3. All 4 pilot portraits loaded & visible in bottom dock; zero horizontal overflow
      const hudBudget = await page.evaluate(() => {
        const top = document.getElementById('hud-top')!.getBoundingClientRect();
        const bot = document.getElementById('hud-bottom')!.getBoundingClientRect();
        const portraits = Array.from(document.querySelectorAll<HTMLImageElement>('.dock-portrait')).map((img) => ({
          id: img.getAttribute('alt') || img.src,
          complete: img.complete,
          naturalWidth: img.naturalWidth,
        }));
        return {
          docOverflowX: document.documentElement.scrollWidth - window.innerWidth,
          topHeight: top.height,
          botHeight: bot.height,
          portraits,
        };
      });
      expect(hudBudget.docOverflowX).toBeLessThanOrEqual(0);
      expect(hudBudget.topHeight).toBeGreaterThan(20);
      expect(hudBudget.botHeight).toBeGreaterThan(60);
      expect(hudBudget.portraits).toHaveLength(4);
      for (const p of hudBudget.portraits) {
        expect(p.complete && p.naturalWidth > 0, `Portrait failed: ${p.id}`).toBe(true);
      }

      // 4. Initial paused camera: approved 48° perspective / 39° FOV (Space pauses in-place; Tab glides to 90° ortho!)
      const pausedCam = await page.evaluate(() => (window as any).__ROBOT_RPG__.getCameraState());
      expect(pausedCam.projection).toBe('perspective');
      expect(pausedCam.pitchDeg).toBeCloseTo(48, 1);
      expect(pausedCam.fovDeg).toBe(39);
      assertCornersInsideSafe(pausedCam.arenaCorners, { x: 0, y: 0, w: vp.width, h: vp.height }, 4.0);

      // 5. Actual 7-unit picking + team-filter verification in 90° ortho
      const pickAll7 = await page.evaluate(() => {
        const api = (window as any).__ROBOT_RPG__;
        api.setOverhead(true, true);
        const obs = api.observe();
        return obs.units.map((u: any) => {
          const sp = api.projectWorld(u.body.x, u.body.z, u.body.height * 0.5);
          const anyHits = api.pickUnits(sp.x, sp.y, null);
          const sameTeam = api.pickUnits(sp.x, sp.y, u.team);
          const otherTeam = api.pickUnits(sp.x, sp.y, u.team === 'ally' ? 'enemy' : 'ally');
          return { id: u.id, anyFirst: anyHits[0] ?? null, sameFirst: sameTeam[0] ?? null, otherHasSelf: otherTeam.includes(u.id) };
        });
      });
      expect(pickAll7).toHaveLength(7);
      for (const p of pickAll7) {
        expect(p.anyFirst).toBe(p.id);
        expect(p.sameFirst).toBe(p.id);
        expect(p.otherHasSelf).toBe(false);
      }

      // 6. Projection round-trip <= 2 mm in paused ortho, then return to default 48° perspective
      const rtOrtho = await page.evaluate(() => {
        const api = (window as any).__ROBOT_RPG__;
        const pts = [[4300, 6100], [12000, 8000], [17800, 8000], [2000, 2000], [22000, 14000]];
        const errs = pts.map(([x, z]) => {
          const sp = api.projectWorld(x, z, 0);
          const back = api.pickGround(sp.x, sp.y);
          return back ? Math.hypot(back.x - x, back.z - z) : 999999;
        });
        api.setOverhead(false, true);
        return errs;
      });
      expect(Math.max(...rtOrtho)).toBeLessThanOrEqual(2);

      // 7. Pause-in-place (Space = 0° motion) + Tab 100ms smoothstep glide to 90° orthographic & back!
      const transitionCheck = await page.evaluate(() => {
        const api = (window as any).__ROBOT_RPG__;
        const clk = (window as any).__TEST_CLOCK__;
        api.setAutopauseConfig({ dangerousCasts: false, enemyBreak: false, alliedBreak: false, criticalHp: false });
        const beforeResume = api.getCameraState();
        api.resume();
        clk.stepMs(40);
        const afterResume = api.getCameraState();
        api.pause();
        clk.stepMs(40);
        const afterPause = api.getCameraState();

        // Tab -> 90° ortho smooth 100ms glide
        api.setOverhead(true, false);
        const toOrtho: any[] = [];
        for (let i = 0; i < 8; i++) {
          clk.stepMs(20);
          toOrtho.push(api.getCameraState());
        }
        // Tab back -> 48° perspective smooth 100ms glide
        api.setOverhead(false, false);
        const toPersp: any[] = [];
        for (let i = 0; i < 8; i++) {
          clk.stepMs(20);
          toPersp.push(api.getCameraState());
        }
        return { beforeResume, afterResume, afterPause, toOrtho, toPersp };
      });
      expect(transitionCheck.afterResume.pitchDeg).toBeCloseTo(transitionCheck.beforeResume.pitchDeg, 2);
      expect(transitionCheck.afterPause.pitchDeg).toBeCloseTo(transitionCheck.beforeResume.pitchDeg, 2);
      expect(transitionCheck.toOrtho.some((s: any) => s.pitchDeg > 50 && s.pitchDeg < 88)).toBe(true);
      expect(transitionCheck.toOrtho[transitionCheck.toOrtho.length - 1].projection).toBe('orthographic');
      expect(transitionCheck.toOrtho[transitionCheck.toOrtho.length - 1].pitchDeg).toBeCloseTo(90, 1);
      expect(transitionCheck.toPersp.some((s: any) => s.pitchDeg > 50 && s.pitchDeg < 88)).toBe(true);
      const liveCam = transitionCheck.toPersp[transitionCheck.toPersp.length - 1];
      expect(liveCam.projection).toBe('perspective');
      expect(liveCam.pitchDeg).toBeCloseTo(48, 1);
      expect(liveCam.fovDeg).toBe(39);

      // 8. Live perspective round-trip <= 2mm, sky === null, AND true fractional-tick moving-unit picking + overlapping team-filter!
      const liveChecks = await page.evaluate(() => {
        const api = (window as any).__ROBOT_RPG__;
        const clk = (window as any).__TEST_CLOCK__;
        const pts = [[4300, 6100], [12000, 8000], [17800, 8000]];
        const errs = pts.map(([x, z]) => {
          const sp = api.projectWorld(x, z, 0);
          const back = api.pickGround(sp.x, sp.y);
          return back ? Math.hypot(back.x - x, back.z - z) : 999999;
        });
        const skyPick = api.pickGround(100, 65);

        // Advance Manami south into open lane (no other unit's floating medallion above her) across distinct ticks!
        api.reset();
        api.setAutopauseConfig({ dangerousCasts: false, enemyBreak: false, alliedBreak: false, criticalHp: false });
        const rMove = api.exec('manami move 4.5 14.0');
        api.resume();
        api.snapCamera();
        for (let s = 0; s < 10; s++) clk.stepMs(100);
        const bodyT1 = { ...api.observe().units.find((u: any) => u.id === 'ally_manami').body };
        clk.stepMs(100); // next tick (now prevObs=T1, obs=T2!)
        const bodyT2 = { ...api.observe().units.find((u: any) => u.id === 'ally_manami').body };
        clk.stepMs(50); // alpha = 0.5 between T1 and T2!
        const movedDistMm = Math.hypot(bodyT2.x - bodyT1.x, bodyT2.z - bodyT1.z);
        const midX = Math.round((bodyT1.x + bodyT2.x) * 0.5);
        const midZ = Math.round((bodyT1.z + bodyT2.z) * 0.5);
        const spMid = api.projectWorld(midX, midZ, bodyT2.height * 0.5);
        const pickedMoving = api.pickUnits(spMid.x, spMid.y, 'ally');

        // Overlapping friendly/hostile team filter check (Kurumi & Sentinel engaged in melee)
        api.reset();
        api.exec('kurumi focus sentinel\nren flank sentinel\nadvance 40');
        api.snapCamera();
        const obsMelee = api.observe();
        const kurumi = obsMelee.units.find((u: any) => u.id === 'ally_kurumi');
        const sentinel = obsMelee.units.find((u: any) => u.id === 'enemy_sentinel');
        const spBetween = api.projectWorld(
          (kurumi.body.x + sentinel.body.x) * 0.5,
          (kurumi.body.z + sentinel.body.z) * 0.5,
          kurumi.body.height * 0.5
        );
        const allyOnly = api.pickUnits(spBetween.x, spBetween.y, 'ally');
        const enemyOnly = api.pickUnits(spBetween.x, spBetween.y, 'enemy');

        return {
          moveOk: rMove.ok,
          maxErr: Math.max(...errs),
          skyPick,
          movedDistMm,
          pickedMoving,
          allyOnly,
          enemyOnly,
        };
      });
      expect(liveChecks.moveOk).toBe(true);
      expect(liveChecks.maxErr).toBeLessThanOrEqual(2);
      expect(liveChecks.skyPick).toBeNull();
      expect(liveChecks.movedDistMm).toBeGreaterThan(20);
      expect(liveChecks.pickedMoving[0]).toBe('ally_manami');
      expect(liveChecks.allyOnly.every((id: string) => id.startsWith('ally_'))).toBe(true);
      expect(liveChecks.enemyOnly.every((id: string) => id.startsWith('enemy_'))).toBe(true);

      // 9. Exact 4-fraction 3D projectile interpolation (0, 0.25, 0.5, 0.75) & frozen VFX on pause!
      const fracCheck = await page.evaluate(() => {
        const api = (window as any).__ROBOT_RPG__;
        const clk = (window as any).__TEST_CLOCK__;
        api.reset();
        api.setAutopauseConfig({ dangerousCasts: false, enemyBreak: false, alliedBreak: false, criticalHp: false });
        api.exec('manami cast E 13.5 10\nadvance 36');
        api.resume();
        api.snapCamera();
        clk.stepMs(100); // T=37
        const pPrev = api.observe().projectiles.find((p: any) => p.type === 'arc');
        clk.stepMs(100); // T=38 (alpha = 0)
        const pCurr = api.observe().projectiles.find((p: any) => p.type === 'arc');
        const samples: Array<{ alpha: number; worldY: number; y: number; shadowY: number; expectedY: number }> = [];
        for (const frac of [0, 0.25, 0.5, 0.75]) {
          if (frac > 0) clk.stepMs(25);
          const lay = (window as any).__ROBOT_RPG_LAYOUT__();
          const rp = lay.renderedProjectiles.find((p: any) => p.type === 'arc');
          const expectedY = Math.round(pPrev.pos.y + (pCurr.pos.y - pPrev.pos.y) * frac);
          samples.push({ alpha: frac, worldY: rp.worldY, y: rp.y, shadowY: rp.shadowY, expectedY });
        }

        // Frozen VFX while paused: trigger Aegis activation burst, pause, step 500ms, verify shockwave identical!
        api.reset();
        api.exec('kurumi channel Q\nadvance 1');
        api.pause();
        const swBefore = (window as any).__ROBOT_RPG_LAYOUT__().renderedShockwaves;
        clk.stepMs(500);
        const swAfter = (window as any).__ROBOT_RPG_LAYOUT__().renderedShockwaves;

        // Aegis reorient must NOT spawn a 360° activation shockwave!
        api.exec('advance 10');
        const swReorientBefore = (window as any).__ROBOT_RPG_LAYOUT__().renderedShockwaves.length;
        const rReorient = api.exec('kurumi cast Q 5 12\nadvance 1');
        const swReorientAfter = (window as any).__ROBOT_RPG_LAYOUT__().renderedShockwaves.length;

        return { samples, swBefore, swAfter, rReorientOk: rReorient.ok, swReorientBefore, swReorientAfter };
      });
      for (const s of fracCheck.samples) {
        expect(Math.abs(s.worldY - s.expectedY)).toBeLessThanOrEqual(2);
        expect(Math.abs(s.y - s.shadowY)).toBeGreaterThan(2);
      }
      expect(fracCheck.swBefore.length).toBeGreaterThanOrEqual(1);
      expect(fracCheck.swAfter).toEqual(fracCheck.swBefore);
      expect(fracCheck.swReorientAfter).toBe(0);

      // 10. Camera stress: 100 wheel events + 10s pan in ALL 4 directions + blur + hidden tab + REFIT < 0.5px!
      await page.evaluate(() => {
        const api = (window as any).__ROBOT_RPG__;
        const clk = (window as any).__TEST_CLOCK__;
        api.reset();
        api.pause();
        for (let i = 0; i < 12; i++) clk.stepMs(40);
      });
      const canvas = page.locator('[data-testid="combat-canvas"]');
      const box = (await canvas.boundingBox())!;
      await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.5);
      for (let i = 0; i < 50; i++) await page.mouse.wheel(0, -180);
      for (let i = 0; i < 50; i++) await page.mouse.wheel(0, 180);
      await canvas.focus();
      for (const dirKey of ['w', 'a', 's', 'd']) {
        await page.keyboard.down(dirKey);
        await page.evaluate(() => {
          const clk = (window as any).__TEST_CLOCK__;
          for (let i = 0; i < 10; i++) clk.stepMs(100);
        });
        const st = await page.evaluate(() => (window as any).__ROBOT_RPG__.getCameraState());
        expect(Number.isFinite(st.position.x) && Number.isFinite(st.position.y) && Number.isFinite(st.position.z)).toBe(true);
        await page.keyboard.up(dirKey);
      }
      await page.evaluate(() => window.dispatchEvent(new Event('blur')));
      // Hidden-tab check: resume live, simulate document.hidden=true + visibilitychange -> pauses & freezes tick!
      const hiddenFrozen = await page.evaluate(() => {
        const api = (window as any).__ROBOT_RPG__;
        const clk = (window as any).__TEST_CLOCK__;
        api.setAutopauseConfig({ dangerousCasts: false, enemyBreak: false, alliedBreak: false, criticalHp: false });
        api.resume();
        const tickBefore = api.observe().tick;
        Object.defineProperty(document, 'hidden', { value: true, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
        clk.stepMs(1000);
        const pausedAfter = api.isPaused();
        const tickAfter = api.observe().tick;
        Object.defineProperty(document, 'hidden', { value: false, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
        return { pausedAfter, tickDiff: tickAfter - tickBefore };
      });
      expect(hiddenFrozen).toEqual({ pausedAfter: true, tickDiff: 0 });

      await page.locator('#btn-refit').click();
      await page.evaluate(() => {
        const clk = (window as any).__TEST_CLOCK__;
        for (let i = 0; i < 8; i++) clk.stepMs(100);
      });
      const afterRefit = await page.evaluate(() => (window as any).__ROBOT_RPG__.getCameraState());
      for (let i = 0; i < 4; i++) {
        expect(Math.abs(afterRefit.arenaCorners[i].x - pausedCam.arenaCorners[i].x)).toBeLessThan(0.5);
        expect(Math.abs(afterRefit.arenaCorners[i].y - pausedCam.arenaCorners[i].y)).toBeLessThan(0.5);
      }

      // 11. Valid Queue DSL + Q1/Q2 paused badges + Q×2 live tag!
      const queueCheck = await page.evaluate(() => {
        const api = (window as any).__ROBOT_RPG__;
        api.reset();
        const r = api.exec('ren move 8 6\nqueue ren move 11 5\nqueue ren flank sentinel');
        const ren = api.observe().units.find((u: any) => u.id === 'ally_ren');
        const lay = (window as any).__ROBOT_RPG_LAYOUT__();
        return {
          ok: r.ok,
          qLen: ren.queue.length,
          hasQ1: lay.placed.some((p: any) => p.id === 'queue_ally_ren_1'),
          hasQ2: lay.placed.some((p: any) => p.id === 'queue_ally_ren_2'),
        };
      });
      expect(queueCheck).toEqual({ ok: true, qLen: 2, hasQ1: true, hasQ2: true });

      // 12. Cover destruction collapse VFX & rubble + reset restores exact <= 1mm Box3 bounds
      await page.evaluate(() => {
        const api = (window as any).__ROBOT_RPG__;
        api.reset();
        api.exec('manami cast E 13.5 10\nadvance 85');
      });
      const afterDestruction = await page.evaluate(() => (window as any).__ROBOT_RPG_LAYOUT__().renderedObstacles);
      const covSouth = afterDestruction.find((o: any) => o.id === 'cover_south');
      expect(covSouth.destroyed).toBe(true);
      expect(covSouth.rubbleVisible).toBe(true);

      await page.evaluate(() => (window as any).__ROBOT_RPG__.reset());
      const afterReset = await page.evaluate(() => (window as any).__ROBOT_RPG_LAYOUT__().renderedObstacles);
      const covSouthReset = afterReset.find((o: any) => o.id === 'cover_south');
      expect(covSouthReset.destroyed).toBe(false);
      expect(covSouthReset.rubbleVisible).toBe(false);
      expectBoundsExact(covSouthReset, { minX: 12600, maxX: 14400, minZ: 9600, maxZ: 10500, height: 800 });

      // 13. Space on focused button must NOT trigger button, and must toggle pause!
      const spaceCheck = await page.evaluate(() => {
        const btn = document.getElementById('btn-team-auto') as HTMLButtonElement;
        btn.click();
        btn.focus();
        const beforeAuto = (window as any).__ROBOT_RPG__.observe().teamAutoMode;
        const beforePaused = (window as any).__ROBOT_RPG__.isPaused();
        return { beforeAuto, beforePaused };
      });
      await page.keyboard.press('Space');
      const afterSpace = await page.evaluate(() => ({
        afterAuto: (window as any).__ROBOT_RPG__.observe().teamAutoMode,
        afterPaused: (window as any).__ROBOT_RPG__.isPaused(),
      }));
      expect(afterSpace.afterAuto).toBe(spaceCheck.beforeAuto);
      expect(afterSpace.afterPaused).toBe(!spaceCheck.beforePaused);
      await page.evaluate(() => {
        (window as any).__ROBOT_RPG__.setTeamAuto(false);
        (window as any).__ROBOT_RPG__.pause();
      });
    }

    // 14. DPR 2 verification in 3D mode
    const dpr2Ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 });
    const dpr2Page = await dpr2Ctx.newPage();
    await installControlledClock(dpr2Page);
    await dpr2Page.goto('/?view=3d');
    await waitForBootAndModels(dpr2Page);
    const dpr2Check = await dpr2Page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      const sp = api.projectWorld(12000, 8000, 0);
      const back = api.pickGround(sp.x, sp.y);
      return {
        dpr: window.devicePixelRatio,
        cam: api.getCameraState(),
        errMm: back ? Math.hypot(back.x - 12000, back.z - 8000) : 999999,
      };
    });
    expect(dpr2Check.dpr).toBe(2);
    expect(dpr2Check.errMm).toBeLessThanOrEqual(2);
    assertCornersInsideSafe(dpr2Check.cam.arenaCorners, { x: 0, y: 0, w: 1280, h: 720 }, 4.0);
    await dpr2Ctx.close();

    expect(errors).toEqual([]);
  });

  test('2. Gate C/D: WebGL initialization failure falls back cleanly to playable 2D with dismissible toast', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));

    await page.addInitScript(() => {
      const origGetContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type: string, ...args: any[]) {
        if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
          return null;
        }
        return (origGetContext as any).call(this, type, ...args);
      };
    });

    await page.goto('/?view=3d');
    await page.waitForFunction(() => Boolean((window as any).__ROBOT_RPG__), undefined, { polling: 50 });

    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.getViewMode())).toBe('2d');
    const toast = page.locator('#error-toast');
    await expect(toast).toBeVisible();
    await expect(toast).toContainText('WebGL unavailable');
    await toast.click();
    await expect(toast).toBeHidden();

    const res = await page.evaluate(() => (window as any).__ROBOT_RPG__.exec('kurumi channel Q\nadvance 5'));
    expect(res.ok).toBe(true);
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.observe().tick)).toBe(5);
    expect(errors).toEqual([]);
    await context.close();
  });

  test('3. Gate F: Complete visual acceptance across 1440x900 & 1280x720 with zero overflow & zero overlap', async ({
    page,
  }) => {
    test.setTimeout(360_000);
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await installControlledClock(page);

    for (const vp of [
      { tag: '1440x900', width: 1440, height: 900 },
      { tag: '1280x720', width: 1280, height: 720 },
    ]) {
      const dir = path.join(SHOT_ROOT, vp.tag);
      fs.mkdirSync(dir, { recursive: true });
      const snapShot = async (name: string) => {
        await page.evaluate(() => (window as any).__ROBOT_RPG__.snapCamera());
        const check = await page.evaluate(() => {
          const lay = (window as any).__ROBOT_RPG_LAYOUT__();
          return {
            lay,
            docOverflowX: document.documentElement.scrollWidth - window.innerWidth,
          };
        });
        expect(check.lay, `${vp.tag}/${name}: missing layout`).toBeTruthy();
        expect(check.docOverflowX, `${vp.tag}/${name}: horizontal overflow`).toBeLessThanOrEqual(0);
        expect(check.lay.overflowList, `${vp.tag}/${name}: mandatory overflow`).toEqual([]);
        assertZeroPlacedOverlap(check.lay.placed, `${vp.tag}/${name}`);
        return await page.screenshot({ path: path.join(dir, `${name}.png`) });
      };

      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/?view=3d');
      await waitForBootAndModels(page);

      // 01: Boot paused 48° perspective (+ deterministic pixel repeatability check!)
      const b1 = await snapShot('01_boot_paused');
      const b2 = await page.screenshot();
      expect(Buffer.compare(b1, b2), `${vp.tag}: non-deterministic render`).toBe(0);

      // 02: Tab 90° orthographic overhead
      await page.evaluate(() => (window as any).__ROBOT_RPG__.setOverhead(true, true));
      await snapShot('02_tab_overhead_90');
      await page.evaluate(() => (window as any).__ROBOT_RPG__.setOverhead(false, true));

      // 03: Live combat with move lines, attack target lines & Aegis
      await page.evaluate(() => {
        const api = (window as any).__ROBOT_RPG__;
        const clk = (window as any).__TEST_CLOCK__;
        api.reset();
        api.setAutopauseConfig({ dangerousCasts: false, enemyBreak: false, alliedBreak: false, criticalHp: false });
        api.exec('kurumi channel Q\nkurumi focus sentinel\nren move 11.5 4.2\nmanami cast E 11.6 8\nadvance 38');
        api.resume();
        clk.stepMs(100);
        clk.stepMs(50);
      });
      await snapShot('03_live_combat');

      // 04: Paused shells & targeting lines
      await page.evaluate(() => (window as any).__ROBOT_RPG__.pause());
      await snapShot('04_paused_shells');

      // 05: Manami E arc over wall aim tooltip
      await page.evaluate(() => (window as any).__ROBOT_RPG__.reset());
      await page.evaluate(() => (window as any).__ROBOT_RPG__.snapCamera());
      await page.keyboard.press('3');
      await page.keyboard.press('e');
      const arcPt05 = await page.evaluate(() => (window as any).__ROBOT_RPG__.projectWorld(13500, 10000, 0));
      await page.mouse.move(arcPt05.x, arcPt05.y);
      await page.evaluate(() => (window as any).__TEST_CLOCK__.stepMs(16));
      const tip05 = await page.evaluate(() => ((window as any).__ROBOT_RPG_LAYOUT__().lastAimTooltipLines ?? []).join(' '));
      expect(tip05).toContain('ARC');
      await snapShot('05_manami_e_arc');
      await page.keyboard.press('Escape');

      // 06: Cover destroyed (rubble replacing storefront)
      await page.evaluate(() => {
        const api = (window as any).__ROBOT_RPG__;
        api.reset();
        api.exec('manami cast E 13.5 10\nadvance 85');
      });
      await snapShot('06_cover_destroyed');

      // 07: Team Auto live
      await page.evaluate(() => {
        const api = (window as any).__ROBOT_RPG__;
        api.setAutopauseConfig({ dangerousCasts: false, enemyBreak: false, alliedBreak: false, criticalHp: false });
        api.setTeamAuto(true);
        api.resume();
      });
      await snapShot('07_team_auto_live');

      // 08: Dense paused with valid numbered queued routes Q1/Q2
      await page.evaluate(() => {
        const api = (window as any).__ROBOT_RPG__;
        api.reset();
        const r = api.exec('kurumi channel Q\nren move 8 6\nqueue ren move 11 5\nqueue ren flank sentinel');
        if (!r.ok) throw new Error(`Queue setup failed: ${JSON.stringify(r.error)}`);
      });
      await snapShot('08_dense_paused');

      // 09: Autopause settings popover
      await page.locator('#btn-autopause-settings').click();
      await snapShot('09_settings_popover');
      await page.keyboard.press('Escape');

      // 10: Live-to-2D switch preserving exact encounter
      await page.getByTestId('view-2d').click();
      await snapShot('10_live_to_2d');
      await page.getByTestId('view-3d').click();
    }

    expect(errors).toEqual([]);
  });
});
