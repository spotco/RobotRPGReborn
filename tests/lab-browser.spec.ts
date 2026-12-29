import fs from 'node:fs';
import path from 'node:path';
import { expect, Page, test } from '@playwright/test';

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

test.describe('Level Design Lab — Browser Gallery, Dynamic Non-Canonical Squad & 2D/3D Greybox Renderers', () => {
  test('1. Lab Menu gallery, Loadouts & Brief, Variants & Replays, hotkeys & content serving', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/?view=3d&menu=1');
    await waitForBootAndModels(page);

    // 1. Verify content endpoints serve cleanly in preview/dist
    const contentHealth = await page.evaluate(async () => {
      const [idxRes, sharedRes] = await Promise.all([
        fetch('./content/levels/index.json', { cache: 'no-store' }),
        fetch('./content/shared/assets.json', { cache: 'no-store' }),
      ]);
      const idx = idxRes.ok ? await idxRes.json() : null;
      const shared = sharedRes.ok ? await sharedRes.json() : null;
      return {
        idxOk: idxRes.ok,
        idxVersion: idx?.catalogVersion ?? null,
        sharedOk: sharedRes.ok,
        sharedVersion: shared?.assetLibraryVersion ?? null,
      };
    });
    expect(contentHealth).toEqual({
      idxOk: true,
      idxVersion: 1,
      sharedOk: true,
      sharedVersion: 1,
    });

    // 2. ?menu=1 opens Lab Gallery immediately with First Breach listed & active
    const modal = page.getByTestId('lab-menu-modal');
    await expect(modal).toBeVisible();
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.isLabMenuOpen())).toBe(true);
    await expect(page.getByTestId('launch-level-first_breach')).toBeVisible();

    // 3. Loadouts & Brief tab shows dynamic Q/E skill cards for squad
    await page.getByTestId('lab-tab-loadouts').click();
    await expect(page.getByTestId('loadout-skill-ally_ren-Q')).toBeVisible();
    await expect(page.getByTestId('loadout-skill-ally_kurumi-Q')).toBeVisible();
    await expect(page.getByTestId('loadout-skill-ally_manami-E')).toBeVisible();
    await expect(page.getByTestId('loadout-skill-ally_simone-Q')).toBeVisible();

    // 4. Variants & Replays tab: export current replay JSON, then verify & load it
    await page.getByTestId('lab-tab-variants').click();
    await expect(page.getByTestId('variant-select')).toBeVisible();
    await page.getByTestId('replay-export-btn').click();
    const exportedText = await page.getByTestId('replay-paste-input').inputValue();
    expect(exportedText).toContain('"replayVersion":2');
    await page.getByTestId('replay-load-btn').click();
    await expect(modal).toBeHidden();

    // 5. Hotkey M opens Lab Menu, Escape closes it, top HUD LAB button opens it cleanly
    await page.keyboard.press('m');
    await expect(modal).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();

    await page.getByTestId('lab-menu-btn').click();
    await expect(modal).toBeVisible();
    await page.getByTestId('lab-close-btn').click();
    await expect(modal).toBeHidden();

    // 6. Zero horizontal overflow at 1280x720 with LAB button in top HUD
    const overflowX = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflowX).toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
  });

  test('2. Custom v6 encounter with non-canonical 4-pilot squad, greybox terrain, objectives, waves & 3D/2D parity', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/?view=3d');
    await waitForBootAndModels(page);

    // Build and load a full v6 custom encounter using shared assets (non-canonical squad + terrain + objectives + waves)
    const loadInfo = await page.evaluate(async () => {
      const api = (window as any).__ROBOT_RPG__;
      const sharedRes = await fetch('./content/shared/assets.json', { cache: 'no-store' });
      const shared = await sharedRes.json();

      const tuning = {
        schemaVersion: 6,
        ruleset: 'tactical-lab-v6',
        constants: shared.constants,
        tactics: shared.tactics,
        units: Object.fromEntries(
          Object.entries(shared.units).map(([k, u]: [string, any]) => [
            k,
            { ...u, ...(shared.visuals[k] ? { visual: shared.visuals[k] } : {}) },
          ])
        ),
        skills: shared.skills,
      };

      const scenario = {
        schemaVersion: 6,
        ruleset: 'tactical-lab-v6',
        id: 'lab_greybox_test',
        displayName: 'Skyline Relay',
        arena: { width: 22000, depth: 14000 },
        timeLimitTicks: 900,
        objective: {
          kind: 'captureZone',
          zoneIds: ['zone_cap'],
          holdTicks: 60,
          requireUncontested: true,
          minimumSurvivingAllies: 1,
        },
        allies: [
          { id: 'ally_warden', unit: 'vanguard_warden', x: 4500, z: 7000, facing: { x: 10000, z: 0 } },
          // Spawn Arc Sniper on top of the +1.0m platform!
          { id: 'ally_sniper', unit: 'arc_sniper', x: 7500, z: 3500, facing: { x: 10000, z: 0 } },
          { id: 'ally_eng', unit: 'field_engineer', x: 3500, z: 9500, facing: { x: 10000, z: 0 } },
          { id: 'ally_striker', unit: 'assault_striker', x: 5500, z: 9000, facing: { x: 10000, z: 0 } },
        ],
        enemies: [
          { id: 'enemy_sapper', unit: 'breach_sapper', x: 15500, z: 7000, facing: { x: -10000, z: 0 } },
          { id: 'enemy_stalker', unit: 'flank_stalker', x: 14500, z: 4500, facing: { x: -10000, z: 0 } },
        ],
        obstacles: [
          { id: 'barricade_1', kind: 'low', minX: 9800, maxX: 11200, minZ: 6400, maxZ: 7400, height: 800, maxHp: 120 },
        ],
        anchors: {
          overlook: { x: 7500, z: 3500 },
          capture: { x: 12000, z: 7000 },
        },
        platforms: [
          { id: 'plat_overlook', minX: 6000, maxX: 9000, minZ: 2000, maxZ: 5000, elevationMm: 1000, label: 'OVERLOOK' },
        ],
        ramps: [
          {
            id: 'ramp_west',
            minX: 4000,
            maxX: 6000,
            minZ: 2600,
            maxZ: 4400,
            fromElevationMm: 0,
            toElevationMm: 1000,
            axis: 'x',
            ascendingDir: 1,
          },
        ],
        terrainZones: [
          {
            id: 'zone_slow',
            kind: 'slow',
            shape: 'rect',
            minX: 8000,
            maxX: 10500,
            minZ: 9500,
            maxZ: 12000,
            moveCostBps: 5500,
            label: 'MUD',
          },
          {
            id: 'zone_boost',
            kind: 'boost',
            shape: 'rect',
            minX: 4500,
            maxX: 9000,
            minZ: 5600,
            maxZ: 6600,
            moveCostBps: 14500,
            label: 'LANE',
          },
          {
            id: 'zone_hazard',
            kind: 'hazard',
            shape: 'circle',
            x: 13000,
            z: 10000,
            radius: 1400,
            damagePerPulse: 20,
            breakPerPulse: 5,
            pulseIntervalTicks: 10,
            initialDelayTicks: 10,
            telegraphTicks: 15,
            activeDurationTicks: 30,
            inactiveDurationTicks: 30,
            affectsTeams: 'all',
            label: 'VENT',
          },
          {
            id: 'zone_cap',
            kind: 'capture',
            shape: 'circle',
            x: 12000,
            z: 7000,
            radius: 2000,
            label: 'RELAY',
          },
        ],
        waves: [
          {
            id: 'wave_1',
            label: 'Flankers',
            trigger: { kind: 'tick', atTick: 25 },
            telegraphTicks: 15,
            spawns: [
              { id: 'enemy_w1_stalker', unit: 'flank_stalker', x: 18500, z: 9000, facing: { x: -10000, z: 0 } },
            ],
          },
        ],
      };

      const obs = api.loadCustomContent(tuning, scenario, 'Skyline Relay');
      await api.waitForModels();
      api.snapCamera();
      return {
        version: api.version,
        ruleset: api.ruleset,
        schemaVersion: obs.schemaVersion,
        level: api.getCurrentLevel(),
        sniperElev: obs.units.find((u: any) => u.id === 'ally_sniper')?.elevationMm,
        wardenElev: obs.units.find((u: any) => u.id === 'ally_warden')?.elevationMm,
      };
    });

    expect(loadInfo.version).toBe('6.0.0');
    expect(loadInfo.ruleset).toBe('tactical-lab-v6');
    expect(loadInfo.schemaVersion).toBe(6);
    expect(loadInfo.level.displayName).toBe('Skyline Relay');
    expect(loadInfo.sniperElev).toBe(1000);
    expect(loadInfo.wardenElev).toBe(0);

    // 1. Verify all 4 custom pilot portraits loaded & dynamic Q/E skill buttons show custom skills
    const dockCheck = await page.evaluate(() => {
      const portraits = Array.from(document.querySelectorAll<HTMLImageElement>('.dock-portrait')).map((img) => ({
        alt: img.alt,
        complete: img.complete,
        naturalWidth: img.naturalWidth,
      }));
      const qWarden = document.querySelector('[data-testid="skill-ally_warden-Q"] .sk-name')?.textContent;
      const qSniper = document.querySelector('[data-testid="skill-ally_sniper-Q"] .sk-name')?.textContent;
      const qEng = document.querySelector('[data-testid="skill-ally_eng-Q"] .sk-name')?.textContent;
      const eEng = document.querySelector('[data-testid="skill-ally_eng-E"] .sk-name')?.textContent;
      const objText = document.getElementById('objective-text')?.textContent ?? '';
      return { portraits, qWarden, qSniper, qEng, eEng, objText };
    });
    expect(dockCheck.portraits).toHaveLength(4);
    for (const p of dockCheck.portraits) {
      expect(p.complete && p.naturalWidth > 0, `Custom pilot portrait failed: ${p.alt}`).toBe(true);
    }
    expect(dockCheck.qWarden).toBe('Aegis Barrier Dome');
    expect(dockCheck.qSniper).toBe('Piercing Rail Beam');
    expect(dockCheck.qEng).toBe('Nano Repair Field');
    expect(dockCheck.eEng).toBe('Thermal Minefield');
    expect(dockCheck.objText.length).toBeGreaterThan(0);

    // 2. Verify all 3D GLB models loaded AND ally_sniper is elevated at +1.0m on platform!
    const snap3d = await page.evaluate(() => (window as any).__ROBOT_RPG_LAYOUT__());
    expect(snap3d.viewMode).toBe('3d');
    expect(snap3d.modelStatus).toHaveLength(6);
    for (const m of snap3d.modelStatus) {
      expect(m.loaded, `3D GLB failed to load for ${m.unitId} (${m.model})`).toBe(true);
    }
    const sniperModel = snap3d.modelStatus.find((m: any) => m.unitId === 'ally_sniper');
    const wardenModel = snap3d.modelStatus.find((m: any) => m.unitId === 'ally_warden');
    expect(sniperModel.minY).toBeGreaterThanOrEqual(0.85);
    expect(Math.abs(wardenModel.minY)).toBeLessThanOrEqual(0.15);

    // 3. Cast v6 shield, line (direction), and placeHazard skills & advance through wave telegraph + wave spawn
    const v6Combat = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      const r1 = api.exec('ally_warden cast Q 4.5 7.0'); // shield (Aegis Barrier Dome, ready T=0)
      api.advance(20); // T=20: shield applied, Piercing Rail Beam now ready!
      const r2 = api.exec('ally_sniper cast Q 15.5 7.0'); // line (Piercing Rail Beam, target=direction)
      api.advance(12); // T=32: wave_1 telegraphing (T=25..40), Thermal Minefield now ready (T=30)!
      const r3 = api.exec('ally_eng cast E 8.5 8.5'); // placeHazard (Thermal Minefield, ~5.1m away)
      const obsMid = api.observe();
      const objDuringWave = document.getElementById('objective-text')?.textContent ?? '';
      api.advance(35); // T=67: wave_1 spawned (T=40), mine landed & active!
      const obsAfterWave = api.observe();
      return {
        r1Ok: r1.ok,
        r2Ok: r2.ok,
        r3Ok: r3.ok,
        wardenShieldMid: obsMid.units.find((u: any) => u.id === 'ally_warden')?.shieldHp ?? 0,
        dynHazardsAfter: (obsAfterWave.dynamicHazards ?? []).length,
        waveMidStatus: obsMid.waves?.[0]?.status,
        objDuringWave,
        waveAfterStatus: obsAfterWave.waves?.[0]?.status,
        unitCountAfterWave: obsAfterWave.units.length,
      };
    });
    expect(v6Combat.r1Ok).toBe(true);
    expect(v6Combat.r2Ok).toBe(true);
    expect(v6Combat.r3Ok).toBe(true);
    expect(v6Combat.wardenShieldMid).toBeGreaterThan(0);
    expect(v6Combat.dynHazardsAfter).toBeGreaterThanOrEqual(1);
    expect(v6Combat.waveMidStatus).toBe('telegraphing');
    expect(v6Combat.objDuringWave).toContain('Wave incoming');
    expect(v6Combat.waveAfterStatus).toBe('spawned');
    expect(v6Combat.unitCountAfterWave).toBe(7);

    // 4. Verify Team Auto mode works cleanly on non-canonical custom squad
    const autoCheck = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      api.setTeamAuto(true);
      api.advance(30);
      return {
        teamAuto: api.isTeamAuto(),
        tick: api.observe().tick,
      };
    });
    expect(autoCheck.teamAuto).toBe(true);
    expect(autoCheck.tick).toBe(97);

    // 5. Switch to 2D view mode & verify v6 greybox rendering produces valid snapshot with zero errors
    await page.getByTestId('view-2d').click();
    const snap2d = await page.evaluate(() => (window as any).__ROBOT_RPG_LAYOUT__());
    expect(snap2d.viewMode).toBe('2d');
    expect(snap2d.viewport.width).toBe(1280);

    // 6. Switch back to 3D, test restart (R), then switch back to First Breach cleanly!
    await page.getByTestId('view-3d').click();
    await page.evaluate(() => (window as any).__ROBOT_RPG__.reset());
    expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.observe().tick)).toBe(0);

    const backToFb = await page.evaluate(async () => {
      const api = (window as any).__ROBOT_RPG__;
      const obs = await api.loadLevel('first_breach');
      await api.waitForModels();
      api.snapCamera();
      return {
        version: api.version,
        ruleset: api.ruleset,
        schemaVersion: obs.schemaVersion,
        scenarioId: obs.scenarioId,
        objText: document.getElementById('objective-text')?.textContent ?? '',
        modelCount: (window as any).__ROBOT_RPG_LAYOUT__().modelStatus.length,
      };
    });
    expect(backToFb).toEqual({
      version: '5.0.0',
      ruleset: 'tactical-v5',
      schemaVersion: 5,
      scenarioId: 'first_breach_v5',
      objText: '3 hostiles left',
      modelCount: 7,
    });

    expect(errors).toEqual([]);
  });

  test('3. First Breach isolated reference package parity: Lab launch, 3D/2D parity, Tactical E victory @ T=880 (4/4, 1105 HP) & outcome modal', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/?level=first_breach&view=3d');
    await waitForBootAndModels(page);

    // 1. Verify ?level=first_breach boots the registered isolated reference package with high_tempo variant
    const bootMeta = await page.evaluate(() => {
      const api = (window as any).__ROBOT_RPG__;
      return {
        level: api.getCurrentLevel(),
        variants: api.getVariants(),
        obs: api.observe(),
      };
    });
    expect(bootMeta.level).toEqual({
      id: 'first_breach',
      version: '5.0.0',
      displayName: 'First Breach',
      variantId: null,
      schemaVersion: 5,
      ruleset: 'tactical-v5',
    });
    expect(bootMeta.variants.some((v: { id: string }) => v.id === 'high_tempo')).toBe(true);
    expect(bootMeta.obs.scenarioId).toBe('first_breach_v5');

    // 2. Open Lab Menu, verify NO duplicate First Breach card, then launch via launch-level-first_breach
    await page.getByTestId('lab-menu-btn').click();
    const modal = page.getByTestId('lab-menu-modal');
    await expect(modal).toBeVisible();
    await expect(page.getByTestId('level-card-first_breach')).toHaveCount(1);
    await page.getByTestId('launch-level-first_breach').click();
    await expect(modal).toBeHidden();
    await waitForBootAndModels(page);

    // 3. Verify 3D & 2D both load First Breach cleanly (7 GLB models in 3D, clean 2D switch & back)
    const snap3d = await page.evaluate(() => (window as any).__ROBOT_RPG_LAYOUT__());
    expect(snap3d.viewMode).toBe('3d');
    expect(snap3d.modelStatus).toHaveLength(7);
    for (const m of snap3d.modelStatus) {
      expect(m.loaded, `First Breach GLB failed to load for ${m.unitId}`).toBe(true);
    }

    await page.getByTestId('view-2d').click();
    const snap2d = await page.evaluate(() => (window as any).__ROBOT_RPG_LAYOUT__());
    expect(snap2d.viewMode).toBe('2d');
    expect(snap2d.viewport.width).toBe(1280);
    await page.getByTestId('view-3d').click();
    await waitForBootAndModels(page);

    // 4. Fetch & execute bundled tactical-e-auto-assist.dsl via window.__ROBOT_RPG__.exec(...)
    const parity = await page.evaluate(async () => {
      const api = (window as any).__ROBOT_RPG__;
      const res = await fetch('./content/levels/first-breach/replays/tactical-e-auto-assist.dsl', {
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`Failed to fetch tactical-e-auto-assist.dsl (${res.status})`);
      const dslSource = await res.text();
      const execRes = api.exec(dslSource);
      const obs = api.observe();
      const exported = api.exportReplay();
      const ver = api.verifyReplay(exported);
      const allies = obs.units.filter((u: any) => u.team === 'ally');
      const survivingAllies = allies.filter((u: any) => u.alive).length;
      const remainingAllyHp = allies.reduce((s: number, u: any) => s + (u.alive ? u.resources.hp : 0), 0);
      return {
        execOk: execRes.ok,
        result: obs.result,
        tick: obs.tick,
        survivingAllies,
        totalAllies: allies.length,
        remainingAllyHp,
        replayOk: ver.ok,
        replayEndTick: exported.endTick,
      };
    });

    expect(parity).toEqual({
      execOk: true,
      result: 'victory',
      tick: 880,
      survivingAllies: 4,
      totalAllies: 4,
      remainingAllyHp: 1105,
      replayOk: true,
      replayEndTick: 880,
    });

    // 5. Verify Outcome Modal appears cleanly with Victory summary
    const outcomeModal = page.locator('#outcome-modal');
    await expect(outcomeModal).toBeVisible();
    await expect(page.locator('#outcome-title')).toContainText('VICTORY');
    await expect(page.locator('#outcome-summary')).toContainText('4/4 pilots standing');

    expect(errors).toEqual([]);
  });

  test('4. All three catalog encounters (First Breach, Assault, Defense) launch from Lab Menu, render 3D & 2D, restart cleanly, and complete to verified Victory', async ({
    page,
  }) => {
    test.setTimeout(300_000);
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    const captureDir =
      process.env.CAPTURE_LAB_SCREENSHOTS === '1'
        ? path.resolve(process.cwd(), 'artifacts/lab-screenshots')
        : null;
    if (captureDir) {
      fs.mkdirSync(captureDir, { recursive: true });
    }
    const maybeSnap = async (filename: string) => {
      if (!captureDir) return;
      await page.screenshot({ path: path.join(captureDir, filename), fullPage: false });
    };

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/?view=3d&menu=1');
    await waitForBootAndModels(page);

    // 1. Verify all 3 encounters appear in the Lab Menu Gallery
    const modal = page.getByTestId('lab-menu-modal');
    await expect(modal).toBeVisible();
    await expect(page.getByTestId('launch-level-first_breach')).toBeVisible();
    await expect(page.getByTestId('launch-level-assault_iron_causeway')).toBeVisible();
    await expect(page.getByTestId('launch-level-defense_bastion_causeway')).toBeVisible();
    await maybeSnap('01-lab-gallery-menu.png');

    const encounters = [
      {
        id: 'first_breach',
        dslUrl: './content/levels/first-breach/replays/tactical-e-auto-assist.dsl',
        expectedTick: 880,
        expectedSurvivors: 4,
        expectedAllies: 4,
        expectedSchemaVersion: 5,
      },
      {
        id: 'assault_iron_causeway',
        dslUrl: './content/levels/assault_iron_causeway/replays/strat_a_breach.dsl',
        expectedTick: 1324,
        expectedSurvivors: 4,
        expectedAllies: 4,
        expectedSchemaVersion: 6,
      },
      {
        id: 'defense_bastion_causeway',
        dslUrl: './content/levels/defense_bastion_causeway/replays/citadel_hold.dsl',
        expectedTick: 1014,
        expectedSurvivors: 5,
        expectedAllies: 5,
        expectedSchemaVersion: 6,
      },
    ];

    for (let i = 0; i < encounters.length; i++) {
      const enc = encounters[i];
      // Open Lab Menu if closed (first iteration already has it open)
      if (!(await modal.isVisible())) {
        const outcomeLabBtn = page.getByTestId('outcome-lab-btn');
        if (await outcomeLabBtn.isVisible()) {
          await outcomeLabBtn.click();
        } else {
          await page.getByTestId('lab-menu-btn').click();
        }
        await expect(modal).toBeVisible();
      }

      // Launch encounter from Lab Menu
      await page.getByTestId(`launch-level-${enc.id}`).click();
      await expect(modal).toBeHidden();
      await waitForBootAndModels(page);

      // Verify level metadata & all 3D GLB models loaded
      const check3d = await page.evaluate(() => {
        const api = (window as any).__ROBOT_RPG__;
        const layout = (window as any).__ROBOT_RPG_LAYOUT__();
        const portraits = Array.from(document.querySelectorAll<HTMLImageElement>('.dock-portrait')).map((img) => ({
          alt: img.alt,
          ok: img.complete && img.naturalWidth > 0,
        }));
        return {
          level: api.getCurrentLevel(),
          viewMode: layout.viewMode,
          models: layout.modelStatus.map((m: any) => ({ id: m.unitId, loaded: m.loaded })),
          portraits,
        };
      });
      expect(check3d.level.id).toBe(enc.id);
      expect(check3d.level.schemaVersion).toBe(enc.expectedSchemaVersion);
      expect(check3d.viewMode).toBe('3d');
      expect(check3d.models.length).toBeGreaterThanOrEqual(4);
      for (const m of check3d.models) {
        expect(m.loaded, `${enc.id}: GLB failed for ${m.id}`).toBe(true);
      }
      for (const p of check3d.portraits) {
        expect(p.ok, `${enc.id}: portrait failed for ${p.alt}`).toBe(true);
      }
      await maybeSnap(`02-${enc.id}-3d.png`);

      // Switch to 2D Tactical Overview & back to 3D
      await page.getByTestId('view-2d').click();
      const view2dMode = await page.evaluate(() => (window as any).__ROBOT_RPG_LAYOUT__().viewMode);
      expect(view2dMode).toBe('2d');
      await maybeSnap(`03-${enc.id}-2d.png`);
      await page.getByTestId('view-3d').click();
      await waitForBootAndModels(page);

      // Advance 15 ticks then click Restart button and confirm clean tick-0 reset
      await page.evaluate(() => (window as any).__ROBOT_RPG__.advance(15));
      expect(await page.evaluate(() => (window as any).__ROBOT_RPG__.observe().tick)).toBe(15);
      await page.getByTestId('restart-btn').click();
      const afterRestart = await page.evaluate(() => {
        const obs = (window as any).__ROBOT_RPG__.observe();
        return { tick: obs.tick, result: obs.result };
      });
      expect(afterRestart).toEqual({ tick: 0, result: 'running' });

      // Execute bundled winning DSL script in-browser & verify bit-identical deterministic Victory
      const runResult = await page.evaluate(async (dslUrl) => {
        const api = (window as any).__ROBOT_RPG__;
        const res = await fetch(dslUrl, { cache: 'no-store' });
        if (!res.ok) throw new Error(`Failed to fetch ${dslUrl} (${res.status})`);
        const src = await res.text();
        const execRes = api.exec(src);
        const obs = api.observe();
        const exported = api.exportReplay();
        const ver = api.verifyReplay(exported);
        const allies = obs.units.filter((u: any) => u.team === 'ally');
        return {
          execOk: execRes.ok,
          execErr: execRes.error ?? null,
          result: obs.result,
          tick: obs.tick,
          survivingAllies: allies.filter((u: any) => u.alive).length,
          totalAllies: allies.length,
          replayOk: ver.ok,
          replayEndTick: exported.endTick,
        };
      }, enc.dslUrl);

      expect(runResult).toEqual({
        execOk: true,
        execErr: null,
        result: 'victory',
        tick: enc.expectedTick,
        survivingAllies: enc.expectedSurvivors,
        totalAllies: enc.expectedAllies,
        replayOk: true,
        replayEndTick: enc.expectedTick,
      });

      // Confirm Victory Outcome Modal is visible
      const outcomeModal = page.getByTestId('outcome-modal');
      await expect(outcomeModal).toBeVisible();
      await expect(page.locator('#outcome-title')).toContainText('VICTORY');
      await maybeSnap(`04-${enc.id}-victory.png`);
    }

    expect(errors).toEqual([]);
  });
});
