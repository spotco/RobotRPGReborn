# Reproduce the independent browser checks

These checks use the existing project Playwright installation and the production build. The Node certification runner uses only built-in modules and the compiled bundles. The browser evidence is a separate measurement. It is consumed only for the audited commit and matching replay hashes.

Run `npm run build`, then `npm run preview -- --host 127.0.0.1 --port 4186` in a separate terminal. From the repository root, run the JavaScript below as an ES module on standard input. In PowerShell this command runs the fenced module directly.

```powershell
$text = Get-Content -Raw artifacts/combat-v3/browser-check.md
[regex]::Match($text, '(?s)```js\s+(.*?)\s+```').Groups[1].Value | node --input-type=module
```

The first browser runs the real clock loop through each winning script, checks A, B and the preserved owner replay, and writes parity-report.json. The second captures the live-mode fixtures and DOM measurements in frames/. It holds RAF after resume to retain the exact boundary. Existing evidence in those locations is replaced. Stop the preview server afterward. Use `node scripts/build-test.mjs` and `node scripts/certify-v31.mjs` for the deterministic Node run.

```js
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
const read = (p) => fs.readFileSync(p, 'utf8');
const dir = 'artifacts/combat-v3/';
const json = (p) => JSON.parse(read(p));
const cli = read('dist/combat-cli.mjs');
const load = async (src) => import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
const { createCombat, canonicalStringify } = await load(
  cli.replace(/main\(\);\s*$/, 'export {createCombat,canonicalStringify}'),
);
const ref = (id) => json(dir + 'tactical-' + id + '.replay.json');
import { chromium } from 'playwright';
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.addInitScript(() => {
    let now = 0,
      q = [];
    Object.defineProperty(performance, 'now', { value: () => now });
    window.requestAnimationFrame = (cb) => q.push(cb);
    window.step = (ms) => {
      now += ms;
      for (const cb of q.splice(0)) cb(now);
    };
  });
  await page.goto('http://127.0.0.1:4186');
  await page.waitForFunction(() => !!window.__ROBOT_RPG__, null, { polling: 100 });
  const parity = {
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    browser: browser.version(),
    method:
      'Injected monotonic performance.now and RAF. One interval/frame, DSL orders at completed boundaries. Mixed toggles pause for 5000ms and rotates rates every 17 ticks. Canonical UTF8 compare.',
    runs: [],
  };
  for (const id of ['a', 'b', 'owner']) {
    const r = id === 'owner' ? json(dir + 'owner-first-play.replay.json') : ref(id);
    const ok = await page.evaluate((r) => window.__ROBOT_RPG__.verifyReplay(r).ok, r);
    assert(ok);
    parity[id] = ok;
    if (id === 'owner') continue;
    for (const speed of [0.25, 0.5, 1, 2, 'mixed']) {
      let out = await page.evaluate(
        ({ speed, dsl }) => {
          const api = window.__ROBOT_RPG__;
          api.reset();
          api.setAutopauseConfig({
            dangerousCasts: false,
            enemyBreak: false,
            alliedBreak: false,
            criticalHp: false,
          });
          api.setPlaybackSpeed(speed === 'mixed' ? 0.25 : speed);
          api.resume();
          let t = 0;
          for (const line of dsl
            .split('\n')
            .map((l) => l.trim())
            .filter((l) => l && !/^(#|assert)/.test(l))) {
            if (line.startsWith('advance ')) {
              for (let j = 0; j < Number(line.slice(8)); j++) {
                if (speed === 'mixed' && t % 17 === 0) {
                  api.pause();
                  step(5000);
                  api.setPlaybackSpeed([0.25, 0.5, 1, 2][(t / 17) % 4]);
                  api.resume();
                }
                step(100 / api.getPlaybackSpeed());
                if (api.observe().tick !== ++t) throw Error('clock ' + t);
              }
            } else if (!api.exec(line).ok) throw Error(line);
          }
          return api.exportReplay();
        },
        { speed, dsl: read(dir + 'tactical-' + id + '.dsl') },
      );
      const bytes = canonicalStringify(out);
      assert(bytes === canonicalStringify(r));
      parity.runs.push({
        id,
        speed,
        endTick: r.endTick,
        equal: true,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      });
      console.log(id, speed);
    }
  }
  parity.probes = await page.evaluate(() => {
    let api = window.__ROBOT_RPG__;
    api.reset();
    api.setPlaybackSpeed(1);
    api.resume();
    step(90);
    api.resume();
    step(10);
    let afterDuplicateResume = api.observe().tick;
    let res = api.exec('reset\nautopause add casting sentinel\nadvance 50');
    let lastEvent = api.getLastAutopauseEvent();
    let end = api.observe().tick;
    api.reset();
    api.resume();
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    step(5000);
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    document.dispatchEvent(new Event('visibilitychange'));
    step(5000);
    let frozen = api.observe().tick,
      paused = api.isPaused();
    api.resume();
    step(100);
    return {
      afterDuplicateResume,
      resetAndTrigger: { ok: res.ok, end, lastEvent, triggerIds: res.results.at(-1)?.triggerIds },
      hidden: { frozen, paused, resumed: api.observe().tick },
    };
  });
  console.log(parity.probes);
  fs.writeFileSync(dir + 'parity-report.json', JSON.stringify(parity, null, 2) + '\n');
} finally {
  await browser.close();
}

{
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.addInitScript(() => {
      window.requestAnimationFrame = () => 1;
    });
    await page.goto('http://127.0.0.1:4186');
    await page.waitForFunction(() => !!window.__ROBOT_RPG__, null, { polling: 100 });
    fs.mkdirSync(dir + 'frames', { recursive: true });
    let checks = [];
    for (let width of [1280, 1440]) {
      await page.setViewportSize({ width, height: width === 1280 ? 720 : 900 });
      for (const [id, ticks] of Object.entries({
        a: [16, 26, 56, 74, 78, 82],
        b: [41, 53, 124],
        'base-a': [18, 28],
        'base-b': [53, 124],
      })) {
        const r = id.startsWith('base')
          ? JSON.parse(
              execFileSync('git', ['show', 'bbbce10:' + dir + 'tactical-' + id.at(-1) + '.replay.json']),
            )
          : ref(id);
        for (const tick of ticks) {
          const e = createCombat(r.tuning, r.scenario);
          for (const c of r.commands) {
            if (c.tick >= tick) break;
            e.advance(c.tick - e.getState().tick);
            assert(e.issue(c.command).ok);
          }
          e.advance(tick - e.getState().tick);
          const replay = e.exportReplay();
          let data = await page.evaluate((r) => {
            const api = window.__ROBOT_RPG__;
            api.loadReplay(r);
            api.resume();
            const layout = window.__ROBOT_RPG_LAYOUT__();
            const mon = document.getElementById('action-monitor');
            const recent = document.querySelector('[data-testid=recent-hits]');
            return {
              live: !api.isPaused(),
              suppressed: layout.suppressed,
              monitorOverflow: mon.scrollHeight - mon.clientHeight,
              recentOverflow: recent ? recent.scrollHeight - recent.clientHeight : 0,
              monitor: mon.innerText,
            };
          }, replay);
          checks.push({ width, id, tick, ...data });
          await page.screenshot({ path: dir + 'frames/' + width + '-' + id + tick + '.png', timeout: 4000 });
        }
      }
    }
    fs.writeFileSync(dir + 'frames/measurements.json', JSON.stringify(checks, null, 2) + '\n');
    console.log(checks.map((x) => [x.id, x.tick, x.suppressed.length, x.monitorOverflow, x.recentOverflow]));
  } finally {
    await browser.close();
  }
}

```
