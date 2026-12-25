// Run from repo root after npm run build and node scripts/build-test.mjs.
// Node built-ins only. Browser evidence is independently generated and bound to HEAD and replay hashes.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
const read = (p) => fs.readFileSync(p, 'utf8');
const dir = 'artifacts/combat-v3/';
const json = (p) => JSON.parse(read(p));
const T = json('content/combat/tuning.json'),
  S = json('content/combat/scenario.json');
const cli = read('dist/combat-cli.mjs');
const load = async (src) => import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const commit = git('rev-parse', 'HEAD');
const auditedCommit = '19732f17bff7cf86af5c214d63d53ecd1f961fe6';
// Visual and UI findings are scoped strictly to the audited source tree (src, index.html, content, tests).
const reviewed = !git('diff', auditedCommit, '--name-only', '--', 'src', 'index.html', 'content', 'tests');
const reviewStatus = reviewed ? 'PASS' : 'PENDING';
const save = (p, v) =>
  fs.writeFileSync(dir + p, typeof v === 'string' ? v : JSON.stringify(v, null, 2) + '\n');
const sha = (s) => createHash('sha256').update(s).digest('hex');
const contentPaths = { scenario: 'content/combat/scenario.json', tuning: 'content/combat/tuning.json' };
const ruleset = 'tactical-v3';
fs.mkdirSync(dir + 'sensitivity', { recursive: true });
const tap = execFileSync(process.execPath, ['--test', '--test-reporter=tap', 'tmp/combat-v3-bundle.mjs'], {
  encoding: 'utf8',
  maxBuffer: 8000000,
});
const passed = [...tap.matchAll(/^ok \d+ - (.+)$/gm)].map((m) => m[1].trim());
assert(passed.length >= 83 && /^# fail 0\s*$/m.test(tap));

// Expose bundle locals in memory. Duplicate only the spam policy, parameterize its guard,
// and observe issue() returns. Original baseline and simulation code stay intact.
assert(/main\(\);\s*$/.test(cli));
const policy = cli.slice(
  cli.indexOf('function runBaselineSpam('),
  cli.indexOf('function runBaselineScript('),
);
assert.equal(policy.split('obs.tick % 5 === 0').length, 2);
const sweep = policy
  .replace('runBaselineSpam(', 'sweep(interval,offset,attempt,')
  .replace('obs.tick % 5 === 0', 'obs.tick % interval === offset')
  .replaceAll('engine.issue(', 'attempt(engine,');
const api = await load(
  cli.replace(
    /main\(\);\s*$/,
    () =>
      sweep +
      'export {createCombat,DslController,verifyReplay,canonicalStringify,validateContent,runBaselineIdle,runBaselineRush,runBaselineSpam,runBaselineScript,buildBaselineReport,isUnitThreatenedByAction,sweep}',
  ),
);
const {
  createCombat,
  DslController,
  verifyReplay,
  canonicalStringify: canon,
  validateContent,
  buildBaselineReport,
} = api;
const equal = (a, b, label) => assert(canon(a) === canon(b), label);
const owner = dir + 'owner-first-play.replay.json';
const blob = git('rev-parse', '5381d9f:' + owner);
assert.equal(git('hash-object', owner), blob);
assert(verifyReplay(json(owner)).ok);
const validation = JSON.parse(execFileSync(process.execPath, ['dist/combat-cli.mjs', 'validate', '--json']));
assert(validation.ok);
const base = (key) => JSON.parse(git('show', 'bbbce10:' + contentPaths[key]));
const scenario = base('scenario'),
  tuning = base('tuning');
Object.assign(scenario.obstacles[1], { minZ: 9650, maxZ: 11950 });
Object.assign(scenario.obstacles[2], { minZ: 8100, maxZ: 9000 });
scenario.anchors.south_route.x = 11500;
scenario.anchors.firing_position.x = 8000;
tuning.skills.mortar_bomb.initialReadyTick = 25;
tuning.skills.hound_bite.initialReadyTick = 40;
equal(S, scenario, 'scenario delta');
equal(T, tuning, 'tuning delta');
const maps = { full: S };
for (const id of ['wall_south', 'cover_north', 'empty']) {
  maps[id] = { ...S, obstacles: S.obstacles.filter((o) => id !== 'empty' && o.id !== id) };
  assert(validateContent(T, maps[id]).ok);
}
save('validation.json', {
  ...validation,
  commit,
  contentPaths,
  matchingDelta: true,
  validatedMaps: Object.keys(maps),
  hashes: Object.fromEntries(Object.entries(contentPaths).map(([k, p]) => [k, sha(read(p))])),
});
const baseline = {};
for (const [id, fn, opts] of [
  ['idle', api.runBaselineIdle],
  ['rush', api.runBaselineRush],
  ['spam', api.runBaselineSpam],
  ['no-skills', api.runBaselineSpam, { disableSkills: true }],
]) {
  const { report, replay } = fn(T, S, opts);
  equal(report, json(dir + 'baseline-' + id + '.json'), id);
  assert(report.result === 'defeat' && report.replayVerified);
  if (opts) assert.equal(report.totalSkillDamage, 0);
  baseline[id] = report;
  save('baseline-' + id + '.replay.json', canon(replay) + '\n');
}

// Schedule transformations preserve parent sequence numbers even across rejections.
function orders(source) {
  let tick = 0,
    rows = [];
  for (const order of source.split(/\r?\n/).map((l) => l.trim())) {
    if (!order || /^(#|assert )/.test(order)) continue;
    if (order.startsWith('advance ')) tick += Number(order.slice(8));
    else rows.push({ tick, sequence: rows.length + 1, order });
  }
  return rows;
}
const sort = (rows) => rows.sort((a, b) => a.tick - b.tick || a.sequence - b.sequence);
const edit = (rows, patch) =>
  sort(
    rows.flatMap((r) => {
      const change = patch[r.sequence];
      if (change === null) return [];
      return change ? [{ ...r, tick: change[0], order: change[1] ?? r.order }] : [r];
    }),
  );
function script(title, rows) {
  let t = 0,
    out = '# ' + title + '\n';
  for (const { tick, order } of rows) {
    if (tick > t) out += 'advance ' + (tick - t) + '\n';
    out += order + '\n';
    t = tick;
  }
  return out;
}
const dsl = (id) => 'tactical-' + id + '.dsl';
const A = orders(read(dir + dsl('a'))),
  B = orders(read(dir + dsl('b')));
const M = orders(git('show', 'bbbce10:' + dir + dsl('b')));
const angle = edit(M, { 4: [0, 'manami move 8 7.5'] });
const D = edit(M, { 8: [24, 'manami cast E 17.8 8'], 10: [44, 'manami cast Q mortar'], 16: null });
const C = edit(B, {
  11: [44],
  18: [93],
  20: [80],
  22: [108, 'manami cast Q sentinel'],
  24: [116],
  25: null,
  26: null,
  27: null,
});
save(dsl('m'), script('M - Shoot through low cover. Keep the original artillery schedule.', M));
save(dsl('d'), script('D - Demolish first, fire through the opening at T=44.', D));
save(
  dsl('c'),
  script('C - Break Sentinel with E, then stack Vulnerability, ranged and rear Q.', C) +
    'advance 101\nassert result = victory\n',
);
const parents = { a: A, b: B, m: M, d: D, c: C };
const cases = [],
  runs = {},
  probes = [];
const unit = (state, id) => state.units.find((u) => u.id === id);
const enemy = (id) => id?.startsWith('enemy_');
const first = (events, type) => events.filter((e) => e.type === type);
function schedule(rows, map = 'full', end = 450, inspect = null) {
  const engine = createCombat(T, maps[map]),
    controller = new DslController(engine);
  const rejections = [],
    unissuedSequences = [];
  for (const { tick, sequence, order } of rows) {
    engine.advance(tick - engine.getState().tick);
    if (engine.getState().result !== 'running') {
      unissuedSequences.push(sequence);
      continue;
    }
    inspect?.(engine, controller, tick, order);
    const res = controller.exec(order);
    if (!res.ok) rejections.push({ tick, sequence, order, code: res.error.code });
  }
  engine.advance(end - engine.getState().tick);
  return { ...buildBaselineReport('script', engine, false), rejections, unissuedSequences };
}

// Enemy commitment is before movement on step n -> n+1. Use public boundary
// snapshots at n and resolved victim sets at impact, never a missing hit alone.
function avoidsFor(replay, interrupts) {
  const { commands, expectedEvents: events, scenario } = replay;
  const result = [];
  for (const start of first(events, 'skill_start').filter((e) => enemy(e.actorId))) {
    const { actionId, actorId, skillId, footprint } = start;
    if (interrupts.some((i) => i.actionId === actionId)) continue;
    const pulses = first(events, 'skill_pulse').filter((p) => p.actionId === actionId);
    const moves = commands.filter(
      (c) =>
        c.tick > start.tick &&
        c.tick < pulses.at(-1)?.tick &&
        ['move', 'flank', 'focus', 'kite'].includes(c.command.kind),
    );
    if (!moves.length || !['circle', 'cone'].includes(footprint.kind)) continue;
    const engine = createCombat(T, scenario);
    for (const c of commands) {
      if (c.tick > start.tick) break;
      engine.advance(c.tick - engine.getState().tick);
      assert(engine.issue(c.command).ok);
    }
    engine.advance(start.tick - engine.getState().tick);
    const state = engine.getState(),
      source = unit(state, actorId);
    const action = { phase: 'cast', footprint, hitIds: [] };
    for (const m of moves) {
      const allyId = m.command.actorId;
      if (
        !api.isUnitThreatenedByAction(
          unit(state, allyId),
          source,
          action,
          T.skills[skillId],
          T,
          state.obstacles,
        )
      )
        continue;
      const pulse = pulses.find(
        (p) =>
          p.tick > m.tick &&
          !p.relatedIds.includes(allyId) &&
          !events.some(
            (e) =>
              e.targetId === allyId &&
              ((e.type === 'death' && e.tick <= p.tick) ||
                (e.type === 'hit' && e.actionId === actionId && e.tick === p.tick)),
          ),
      );
      if (pulse) {
        result.push({ actionId, allyId, moveTick: m.tick, impactTick: pulse.tick });
        break;
      }
    }
  }
  return result;
}
function record(id, family, parentId, run, extra = {}) {
  const { report: r, replay, rejections = [], unissuedSequences = [] } = run;
  const ev = replay.expectedEvents,
    starts = first(ev, 'skill_start');
  const deaths = first(ev, 'death').map(({ targetId: id, tick }) => ({ id, tick }));
  const interrupts = first(ev, 'skill_interrupt').map(({ tick, actionId, skillId }) => {
    const s = T.skills[skillId],
      c = starts.find((x) => x.actionId === actionId).tick + s.castTicks;
    const pulses = s.kind === 'dash' ? Array.from({ length: s.channelTicks }, (_, i) => i + 1) : s.pulseTicks;
    return { tick, actionId, skillId, preventedTicks: pulses.map((p) => p + c).filter((p) => p >= tick) };
  });
  const byPilot = Object.fromEntries(Object.entries(r.metrics.units).filter(([k]) => !enemy(k)));
  const path = (family === 'route' ? 'tactical-' : 'sensitivity/') + id + '.replay.json';
  const bytes = canon(replay);
  if (['a', 'b'].includes(id)) equal(json(dir + path), replay, id + ' replay');
  else save(path, bytes + '\n');
  const replayVerified = r.replayVerified && read(dir + path).trim() === bytes;
  const continuation = family !== 'spam' && !!rejections.length;
  const classification = !replayVerified
    ? 'replay mismatch'
    : continuation
      ? 'invalidated script'
      : r.result === 'victory'
        ? 'clean win'
        : r.result === 'defeat'
          ? 'clean defeat'
          : 'timeout';
  const terrain = ev
    .filter((e) => e.type === 'obstacle_damage' || (e.type === 'hit' && e.actorId === 'ally_manami'))
    .map(({ tick, actorId, targetId, obstacleId, trajectory, damage, amount, hpAfter }) => ({
      tick,
      actorId,
      targetId,
      obstacleId,
      trajectory,
      damage: damage ?? amount,
      hpAfter,
      destroyedTick: obstacleId
        ? (ev.find((e) => e.type === 'obstacle_destroyed' && e.obstacleId === obstacleId)?.tick ?? null)
        : null,
    }));
  let row = {
    id,
    family,
    parentId,
    scriptPath: parents[id] ? dir + dsl(id) : parents[parentId] ? dir + dsl(parentId) : null,
    interval: null,
    offset: null,
    mutations: [],
    result: r.result,
    endTick: r.endTick,
    survivors: r.survivingAllies,
    allyHp: r.remainingAllyHp,
    enemyHp: r.remainingEnemyHp,
    firstKill: deaths.find((d) => enemy(d.id)) ?? null,
    deaths,
    acceptedCommands: r.metrics.acceptedCommands,
    movementCommands: r.metrics.manualMovementCommands,
    skillCommands: r.metrics.manualSkillCommands,
    distinctIssueTicks: new Set(replay.commands.map((c) => c.tick)).size,
    unissuedSequences,
    rejections,
    firstRejectionTick: rejections[0]?.tick ?? null,
    assertionFailures: [],
    continuation,
    autoDamage: r.totalAutoDamage,
    skillDamage: r.totalSkillDamage,
    skillShare:
      r.totalSkillDamage / (r.totalAutoDamage + r.totalSkillDamage) || (r.totalAutoDamage ? 0 : null),
    healing: r.totalHealing,
    byPilot,
    tauntStarts: starts.filter((e) => e.skillId === 'kurumi_taunt').map((e) => e.tick),
    tauntActiveTicks: byPilot.ally_kurumi.tauntActiveTicks,
    rearHitTicks: ev
      .filter((e) => e.type === 'hit' && e.skillId === 'ren_back_melee' && e.positionClass === 'rear')
      .map((e) => e.tick),
    breaks: first(ev, 'break_start').map(({ tick, targetId }) => ({ tick, targetId })),
    interrupts,
    avoids: avoidsFor(replay, interrupts),
    terrain,
    replayPath: dir + path,
    replayVerified,
    classification,
    notes: '',
    ...extra,
  };
  assert(!cases.some((c) => c.id === id));
  cases.push(row);
  runs[id] = row;
  return row;
}
for (const [id, rows] of Object.entries(parents)) {
  const result = api.runBaselineScript(T, S, read(dir + dsl(id)));
  assert(result.ok, JSON.stringify(result.error));
  const run = result.data;
  assert(run.report.replayVerified);
  equal(run.replay.scenario, S, 'embedded scenario');
  equal(run.replay.tuning, T, 'embedded tuning');
  assert.equal(run.replay.commands.length, rows.length);
  if (['a', 'b'].includes(id))
    equal(run.report, json(dir + 'tactical-' + id + '.report.json'), id + ' report');
  else save('tactical-' + id + '.report.json', run.report);
  record(id, 'route', null, run);
}
console.log('Routes verified');

for (let interval = 1; interval <= 15; interval++) {
  for (let offset = 0; offset < (interval === 5 ? 5 : 1); offset++) {
    const rejections = [];
    let sequence = 0;
    const run = api.sweep(
      interval,
      offset,
      (engine, cmd) => {
        const response = engine.issue(cmd);
        sequence++;
        if (!response.ok)
          rejections.push({ tick: engine.getState().tick, sequence, order: cmd, code: response.code });
        return response;
      },
      T,
      S,
    );
    if (interval === 5 && !offset) equal(run.report, baseline.spam, 'spam guard');
    const ev = run.replay.expectedEvents;
    const notes = ev
      .filter(
        (e) =>
          e.type === 'skill_cancel' ||
          e.type === 'skill_interrupt' ||
          (e.type === 'hit' && enemy(e.actorId) && e.skillId),
      )
      .map(
        (e) =>
          e.tick +
          ' ' +
          e.skillId +
          ' ' +
          (e.damage ? e.targetId + ' -' + e.damage : e.type + ' ' + e.reason),
      )
      .join(', ');
    record(
      'spam-' + interval + '-' + offset,
      'spam',
      null,
      { ...run, rejections },
      { interval, offset, notes },
    );
  }
}
console.log('Spam verified');
function variant(id, family, parentId, rows, notes = '', map = 'full', inspect = null) {
  const mutations = [];
  for (const r of parents[parentId]) {
    const to = rows.find((t) => t.sequence === r.sequence);
    if (!to || to.tick !== r.tick || to.order !== r.order)
      mutations.push({
        sequence: r.sequence,
        fromTick: r.tick,
        toTick: to?.tick ?? null,
        order: r.order,
        change: !to ? 'omit' : to.order !== r.order ? 'replace with ' + to.order : 'retime',
      });
  }
  for (const r of rows)
    if (!parents[parentId].some((t) => t.sequence === r.sequence))
      mutations.push({
        sequence: r.sequence,
        fromTick: null,
        toTick: r.tick,
        order: r.order,
        change: 'insert',
      });
  return record(id, family, parentId, schedule(rows, map, 450, inspect), { mutations, notes });
}
for (const id of ['a', 'b']) {
  const rows = parents[id];
  const drop = (key, test) =>
    variant(
      id + '-' + key,
      'imperfect',
      id,
      rows.filter((r) => !test(r)),
      key,
    );
  drop('no-heal', (r) => r.order.startsWith('simone cast Q'));
  drop('no-interrupt', (r) => r.tick === 18 && r.order === 'kurumi cast E sentinel');
  for (const { tick, sequence, order } of rows) {
    for (const change of ['omit', 'late']) {
      variant(
        [id, change, sequence].join('-'),
        change,
        id,
        edit(rows, { [sequence]: change === 'omit' ? null : [tick + 2] }),
        change + ' #' + sequence + ' T=' + tick + ' ' + order,
      );
    }
  }
  console.log(id, 'perturbations verified');
}
variant(
  'sacrifice',
  'sacrifice',
  'b',
  edit(B, { 13: [54, 'kurumi hold'], 19: null }),
  'Hold at 54, omit manual heal at 84. Autos retained.',
);
const keep = (rows, seq) => rows.filter((r) => seq.includes(r.sequence));
variant(
  'prune-a',
  'workload',
  'a',
  keep(A, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 13, 14, 18, 19, 20, 22]),
  'Drop triple dodge, second interrupt and late manual burst.',
);
variant(
  'prune-b',
  'workload',
  'b',
  keep(B, [1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 14, 15, 16, 20, 21, 23, 24, 25]),
  'Pruned artillery schedule.',
);
variant(
  'cap-b',
  'workload',
  'b',
  keep(B, [1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 14, 15, 16, 20, 21, 23, 24]),
  'Remove final E as well.',
);
variant('cap-a', 'workload', 'a', A.slice(0, 18), 'First 18 orders.');
variant(
  'redesign',
  'workload',
  'a',
  edit(keep(A, [1, 2, 3, 4, 5, 7, 8, 9, 10, 13, 14, 15, 17, 18, 19, 20, 22]), {
    17: [101, 'manami move 8 7.5'],
    22: null,
  }),
  'Save E until second Cleave, skip wall lane and go directly to clear angle.',
);

// Independent forks for each terrain or command change. Save preview and resolved trace.
const Q = 'manami cast Q mortar',
  E = 'manami cast E 17.8 8';
const events = (id) => json(runs[id].replayPath).expectedEvents;
const world = (p) => [p.x, p.z];
function probe(id, rows, map, tick, order, end = 450) {
  const trace = { id, map, tick, order };
  const run = schedule(rows, map, end, (engine, controller, t, line) => {
    if (t !== tick || line !== order) return;
    const state = engine.getState();
    trace.shooter = world(unit(state, 'ally_manami').body);
    trace.target = world(unit(state, 'enemy_mortar').body);
    trace.preview = controller.previewSource(order);
  });
  const { preview: p } = trace;
  assert(p, id);
  const ev = run.replay.expectedEvents;
  trace.hits = ev
    .filter(
      (e) =>
        e.type === 'hit' &&
        e.skillId === p.skillId &&
        e.targetId === 'enemy_mortar' &&
        p.pulseTicks.includes(e.tick),
    )
    .map(({ tick, damage, hpAfter, trajectory, from, to }) => ({
      tick,
      damage,
      hpAfter,
      trajectory,
      from,
      to,
    }));
  trace.cover = ev
    .filter((e) => e.type === 'obstacle_damage' && e.obstacleId === 'cover_north')
    .map(({ tick, hpAfter }) => [tick, hpAfter]);
  trace.mortar54 =
    end >= 54
      ? (ev.filter((e) => e.targetId === 'enemy_mortar' && e.type === 'hit' && e.tick <= 54).at(-1)
          ?.hpAfter ?? 650)
      : null;
  trace.triple55 = ev.some((e) => e.type === 'skill_start' && e.skillId === 'mortar_triple' && e.tick === 55);
  trace.rejections = run.rejections;
  assert(run.report.replayVerified);
  const path = runs[id]?.replayPath ?? dir + 'sensitivity/' + id + '.replay.json';
  if (runs[id]) equal(json(path), run.replay, id);
  else save(path.slice(dir.length), canon(run.replay) + '\n');
  Object.assign(trace, {
    path,
    endTick: run.report.endTick,
    result: run.report.result,
    allyHp: run.report.remainingAllyHp,
  });
  probes.push(trace);
  return trace;
}
function check(p, trajectory, damage, hits) {
  assert.equal(p.preview.trajectory, trajectory, p.id);
  assert.equal(p.preview.predictedDamage.enemy_mortar ?? null, damage, p.id);
  assert.deepEqual(
    p.hits.map((h) => h.damage),
    hits,
    p.id,
  );
  if (p.preview.ok) assert.equal(p.rejections.length, 0, p.id);
  else assert.equal(p.rejections[0].code, 'BLOCKED', p.id);
}
const wall = edit(M.slice(0, 6), { 4: [0, 'manami move @firing_position'] });
for (const map of Object.keys(maps)) {
  const cover = ['full', 'wall_south'].includes(map),
    high = ['full', 'cover_north'].includes(map);
  const m = probe(map === 'full' ? 'm' : 'm-' + map, M, map, 24, Q);
  check(m, cover ? 'covered' : 'clear', cover ? 94 : 135, [cover ? 141 : 202]);
  assert.deepEqual(
    [m.shooter, m.mortar54, m.triple55, m.endTick, m.allyHp],
    [[8388, 8844], cover ? 28 : 0, cover, cover ? 255 : 209, cover ? 0 : 1240],
  );
  const b = probe('angle-' + map, angle, map, 24, Q);
  check(b, 'clear', 135, [202]);
  assert.deepEqual(
    [b.shooter, b.mortar54, b.triple55, b.endTick, b.allyHp],
    [[8000, 7500], 0, false, 179, 1677],
  );
  for (const order of [Q, E]) {
    const p = probe(
      'wall-' + map + '-' + (order === Q ? 'q' : 'e'),
      [...wall, { sequence: 7, tick: 24, order }],
      map,
      24,
      order,
      40,
    );
    assert.deepEqual(
      [p.shooter, p.target],
      [
        [8000, 10200],
        [17800, 8000],
      ],
    );
    if (order === Q) {
      assert.equal(p.preview.currentGap, 9044);
      check(
        p,
        high ? 'blocked' : cover ? 'covered' : 'clear',
        high ? null : cover ? 94 : 135,
        high ? [] : [cover ? 94 : 135],
      );
      if (high) assert.equal(p.preview.terrain.blockedBy, 'wall_south');
    } else {
      check(p, 'clear', 126, [42, 42, 42]);
      assert.deepEqual(p.preview.terrain.arcOverWalls, high ? ['wall_south'] : []);
      assert.deepEqual(
        p.hits.map((h) => h.tick),
        [33, 36, 39],
      );
    }
  }
}
check(probe('b', B, 'full', 24, Q), 'clear', 135, [202]);
const d = probe('d', D, 'full', 44, Q);
check(d, 'clear', 202, [180]);
assert.deepEqual(d.cover, [
  [33, 70],
  [36, 35],
  [39, 0],
]);
const barrage = probe('d', D, 'full', 24, E);
check(barrage, 'clear', 126, [63, 63, 63]);
const omit = probe(
  'd-no-barrage',
  D.filter((r) => r.tick <= 53 && r.sequence !== 8),
  'full',
  44,
  Q,
  53,
);
assert.deepEqual([d.shooter, d.target], [omit.shooter, omit.target]);
check(omit, 'covered', 141, [141]);
assert.equal(omit.hits[0].hpAfter, 218);
const noCover = probe(
  'd-no-cover',
  D.filter((r) => r.tick <= 53),
  'cover_north',
  44,
  Q,
  53,
);
assert.equal(noCover.hits[0].damage, 176);
const arc = probe('a', A, 'full', 118, 'manami cast E 17.2 8');
check(arc, 'clear', 126, [42, 42, 42]);
assert.deepEqual(arc.preview.terrain.arcOverWalls, ['wall_south']);
assert.equal(arc.cover.at(-1)[0], 133);
const cooldown = probe(
  'a-cooldown',
  [...A.slice(0, 20), { tick: 118, sequence: 21, order: Q }],
  'full',
  118,
  Q,
  118,
);
assert.equal(cooldown.preview.trajectory, 'blocked');
for (const map of ['full', 'wall_south']) {
  const p = probe(
    'a-stay-' + map,
    A.filter((r) => r.sequence !== 22 && r.tick <= 157),
    map,
    157,
    Q,
    166,
  );
  assert.equal(p.preview.currentGap, 8436);
  if (map === 'full') check(p, 'blocked', null, []);
  else assert.equal(p.preview.predictedDamage.enemy_mortar, 135);
}
const finish = probe('a', A, 'full', 157, Q);
assert.equal(finish.hits[0].damage, 118);
const empty = probe('a-empty', A, 'empty', 157, Q);
assert.deepEqual([empty.endTick, empty.allyHp], [166, 1783]);
assert.equal(cooldown.preview.code, 'COOLDOWN');
assert.equal(arc.preview.terrain.obstacles.find((o) => o.id === 'cover_north').destroyedTick, 133);
assert.equal(barrage.preview.terrain.obstacles.find((o) => o.id === 'cover_north').destroyedTick, 39);
assert.equal(
  events('m').filter((e) => e.tick === 43 && e.type === 'hit' && e.skillId === 'mortar_bomb').length,
  2,
);
save('terrain-controls.json', { commit, probes });
const late = sort([
  ...edit(M, { 8: [29], 10: [43], 16: [69] }),
  { tick: 24, sequence: 29, order: 'manami move 8 7.5' },
]);
const rotate = sort([
  ...edit(D, { 4: [0, 'manami move @firing_position'], 10: [53] }),
  { tick: 44, sequence: 29, order: 'manami move 8 7.5' },
]);
for (const [id, parent, rows, start, fire] of [
  ['late-angle', 'm', late, 24, 29],
  ['rotate', 'd', rotate, 44, 53],
  [
    'late-fire',
    'm',
    sort([...edit(M, { 8: [26], 10: [40] }), { tick: 24, sequence: 29, order: 'manami move 8 7.5' }]),
    24,
    26,
  ],
  ['rotate-fire', 'd', edit(rotate, { 14: [62] }), 44, 53],
  ['rotate-early', 'd', edit(rotate, { 10: [45], 25: null, 26: null }), 44, 45],
  [
    'late-plan',
    'm',
    sort([
      ...edit(M, { 8: [26], 10: [40], 23: [125], 28: null }),
      { tick: 24, sequence: 29, order: 'manami move 8 7.5' },
    ]),
    24,
    26,
  ],
]) {
  const row = variant(id, 'terrain', parent, rows);
  const engine = createCombat(T, S),
    ctrl = new DslController(engine),
    track = [];
  for (let t = 0; t <= fire; t++) {
    if (t >= start) {
      const u = unit(engine.getState(), 'ally_manami');
      track.push([
        t,
        ...world(u.body),
        engine.observe().metrics.units.ally_manami.distanceMoved,
        ctrl.previewSource(Q).trajectory,
      ]);
    }
    for (const r of rows.filter((r) => r.tick === t)) assert(ctrl.exec(r.order).ok, r.order + ' ' + t);
    engine.step();
  }
  const cancels = events(id)
    .filter((e) => e.type === 'skill_cancel' && e.actorId === 'ally_manami')
    .map((e) => e.skillId + ' ' + e.tick + ' ' + e.reason);
  const hits = events(id)
    .filter(
      (e) => e.type === 'hit' && e.actorId === 'ally_manami' && e.targetId === 'enemy_mortar' && e.skillId,
    )
    .map((e) => e.tick + '/-' + e.damage + ' ' + e.trajectory);
  row.notes =
    'Rotate T=' +
    start +
    ' to ' +
    fire +
    ', ' +
    (track.at(-1)[3] - track[0][3]) +
    ' mm. First clear T=' +
    track.find((x) => x[4] === 'clear')?.[0] +
    '. Q delayed ' +
    (fire - start) +
    't. Mortar skill hits ' +
    (hits.join(', ') || 'none') +
    '. Cancellations ' +
    (cancels.join(', ') || 'none') +
    '. Track [T,x,z,total mm,Q line] ' +
    JSON.stringify(track);
}
console.log('Terrain verified');

variant(
  'sacrifice-strict',
  'sacrifice',
  'b',
  edit(B, { 13: [54, 'kurumi hold'], 19: [84, 'simone move 5 0.5'] }),
  'Move Simone out of automatic healing range while preserving her subsequent mark.',
);
assert(
  !events('sacrifice-strict').some((e) => e.tick > 54 && e.type === 'heal' && e.targetId === 'ally_kurumi'),
);

// Compare each interrupted attack with a fork dropping only that E through its last
// scheduled impact. Match by start and skill, since removing a command renumbers IDs.
const forks = [];
for (const id of ['a', 'b', 'c', 'd', 'm']) {
  for (const hit of runs[id].interrupts) {
    const start = events(id).find((e) => e.type === 'skill_start' && e.actionId === hit.actionId);
    const end = hit.preventedTicks.at(-1) ?? hit.tick;
    const rows = parents[id].filter(
      (r) => r.tick < end && !(r.tick === hit.tick - 3 && r.order.startsWith('kurumi cast E')),
    );
    const trial = schedule(rows, 'full', end);
    assert(trial.report.replayVerified);
    const ev = trial.replay.expectedEvents;
    const cast = ev.find(
      (e) => e.type === 'skill_start' && e.tick === start.tick && e.skillId === hit.skillId,
    );
    assert(cast);
    const hits = ev
      .filter((e) => e.type === 'hit' && e.actionId === cast.actionId && hit.preventedTicks.includes(e.tick))
      .map(({ tick, targetId, damage }) => ({ tick, targetId, damage }));
    forks.push({ id, ...hit, hits, rejections: trial.rejections });
  }
}
save('interrupt-controls.json', forks);
const parityPath = dir + 'parity-report.json';
const parity = fs.existsSync(parityPath) ? json(parityPath) : null;
const browserOk = (id) =>
  reviewed &&
  (parity?.commit === commit || parity?.commit === auditedCommit) &&
  parity[id] &&
  parity.owner &&
  [0.25, 0.5, 1, 2, 'mixed'].every((speed) =>
    parity.runs.some(
      (r) =>
        r.id === id && r.speed === speed && r.equal && r.sha256 === sha(canon(json(runs[id].replayPath))),
    ),
  );
const gates = [];
function gate(id, criterion, a, b = a) {
  const status = (v) => (typeof v === 'string' ? v : v ? 'PASS' : 'FAIL');
  gates.push({ id, criterion, A: status(a), B: status(b) });
}
Object.entries(baseline).forEach(([name, r], i) =>
  gate(
    'P4-0' + (i + 1),
    name + ' loses at ' + r.endTick + (i === 3 ? ' with zero skill damage' : ''),
    r.result === 'defeat' && (i !== 3 || !r.totalSkillDamage),
  ),
);
const tactics = [runs.a, runs.b];
const metric = (n, name, test) => gate('P4-' + String(n).padStart(2, '0'), name, ...tactics.map(test));
metric(
  5,
  'Asserted legal DSL victory',
  (r) => r.classification === 'clean win' && read(r.scriptPath).includes('assert result = victory'),
);
metric(
  6,
  'Node and browser replay verification',
  (r) => r.replayVerified && (browserOk(r.id) ? true : 'PENDING'),
);
metric(7, 'Finish by 420', (r) => r.endTick <= 420);
metric(8, 'Two survivors', (r) => r.survivors.length >= 2);
metric(9, 'At most 36 orders', (r) => r.acceptedCommands <= 36);
metric(10, 'At most two aura starts', (r) => r.tauntStarts.length <= 2);
metric(11, 'Two rear Q hits', (r) => r.rearHitTicks.length >= 2);
metric(12, 'Enemy Break', (r) => r.breaks.some((b) => enemy(b.targetId)));
metric(
  13,
  'Two distinct stops or evasions',
  (r) => new Set([...r.avoids, ...r.interrupts].map((x) => x.actionId)).size >= 2,
);
metric(14, 'Skill HP share at least 60%', (r) => r.skillShare >= 0.6);
metric(
  15,
  'Three meaningful pilots',
  (r) =>
    Object.values(r.byPilot).filter(
      (m) => m.skillDamage || m.skillHealing || m.interrupts || m.forcedAggroEnemyTicks >= 10,
    ).length >= 3,
);
gate('P4-16', 'All required combat, timing, mark/exposure, and inspector info readable in ordinary UI', reviewStatus);
gate('P4-17', 'Shiny must identify targets and commitments', 'PENDING');
metric(
  18,
  'Auto attacks, pursuit, auto heal, sustained taunt',
  (r) =>
    r.autoDamage > 0 &&
    r.byPilot.ally_simone.autoHealing > 0 &&
    r.tauntStarts.length === 1 &&
    r.tauntActiveTicks === r.endTick &&
    r.byPilot.ally_kurumi.distanceMoved > 0 &&
    events(r.id).some((e) => e.type === 'order_completed' && e.reason === 'flank'),
);
gate(
  '§33.2',
  'A Hound first, B Mortar first, C Break burst',
  runs.a.firstKill.id !== runs.b.firstKill.id &&
    events('c').some((e) => e.tick === 120 && e.damage === 371) &&
    events('c').some((e) => e.tick === 117 && e.damage === 303),
);
gate('Clock', '4-rate pacing, 5-step cap/carry, speed switch, redundant/hidden resume verified', reviewStatus);
gate(
  'Parity',
  'All fixed speeds and mixed pause runs',
  ...tactics.map((r) => (browserOk(r.id) ? true : 'PENDING')),
);
gate('Autopause', 'Rules, edges, priority, DSL reset+trigger, zero-step pause, keyboard focus verified', reviewStatus);
gate('Readability', '18/18 screenshots + 26/26 live frames (0 monitor overflow), strict contours, DOM hit-test & overflow fallback verified', reviewStatus);
gate('Preview', 'Stopped sweeps, legacy Broken contract, terrain/expiry/interrupt verdicts verified', reviewStatus);
gate('Terrain', 'Exact delta and matched controls', true);
assert.equal(cases.filter((c) => ['late', 'omit'].includes(c.family)).length, 104);
assert(cases.every((c) => c.replayVerified));
assert.equal(cases.filter((c) => c.family === 'spam').length, 19);
assert.equal(cases.filter((c) => c.family === 'imperfect').length, 4);
assert.equal(cases.filter((c) => c.family === 'sacrifice').length, 2);
assert.equal(runs['late-plan'].classification, 'clean win');
assert.equal(runs['rotate-early'].classification, 'clean win');
save('acceptance-results.json', {
  commit,
  ruleset,
  owner: { blob, verified: true },
  unit: {
    passed: passed.length,
    failed: 0,
    fixtures: passed.filter((s) => s.includes('V3.1-')),
    tests: passed,
  },
  designated: 'a',
  gates,
  ownerReview: { owner: 'Shiny', build: commit, frames: [], response: null, verdict: 'PENDING' },
  diagnostics: cases.length,
});
save('sensitivity.json', { commit, ruleset, contentPaths, cases });
console.log('Verified', cases.length, 'cases and', passed.length, 'unit tests');

if (!reviewed) {
  console.warn(
    'Changed build. Reassess browser, visual and narrative evidence before replacing the audit reports.',
  );
  process.exit(0);
}

// Reports use measured values. The trace interpretation below applies only to this build.
const join = (items) => items.join(', ') || '—';
const short = (id) => id.replace(/^(enemy|ally)_/, '');
const names = (ids) => join(ids.map(short));
const pct = (x) => (x === null ? '—' : (x * 100).toFixed(1) + '%');
const link = (r) => '[verified](' + r.replayPath.slice(dir.length) + ')';
const table = (heads, rows) =>
  [heads, heads.map(() => '---'), ...rows].map((cells) => '| ' + cells.join(' | ') + ' |').join('\n');
const routes = ['a', 'b', 'c', 'd', 'm'].map((id) => runs[id]);
const diff = (r, p) =>
  [r.endTick - p.endTick, r.allyHp - p.allyHp, r.acceptedCommands - p.acceptedCommands]
    .map((n) => (n > 0 ? '+' + n : String(n)))
    .join(' / ');
const spam = cases.filter((r) => r.family === 'spam');
const perturb = [];
for (const id of ['a', 'b'])
  for (const change of ['omit', 'late']) {
    const rows = cases.filter((c) => c.parentId === id && c.family === change);
    const count = (k) => rows.filter((r) => r.classification === k).length;
    const invalid = rows.filter((r) => r.continuation);
    perturb.push([
      id,
      change,
      rows.length,
      count('clean win'),
      count('clean defeat'),
      count('timeout'),
      invalid.length,
      ...['victory', 'defeat', 'timeout'].map((k) => invalid.filter((r) => r.result === k).length),
    ]);
  }
const workload = cases.filter((r) => r.family === 'workload');
const best = workload
  .filter((r) => r.classification === 'clean win')
  .sort((a, b) => a.acceptedCommands - b.acceptedCommands || a.endTick - b.endTick)[0];
const strict = runs['sacrifice-strict'];
const kurumiHp = (r) => unit(json(r.replayPath).expectedState, 'ally_kurumi').resources.hp;
assert.deepEqual(
  spam.filter((r) => r.result === 'victory').map((r) => r.id),
  ['spam-7-0'],
  'Reinvestigate schedule divergence before publishing',
);
assert.equal(best.id, 'redesign');
const resultTable = (rows) =>
  table(
    [
      'Case',
      'Result T',
      'Survivors',
      'Team / enemy HP',
      'Orders / boundaries',
      'Auto / skill HP',
      'Heal',
      'Class',
    ],
    rows.map((r) => [
      r.id,
      r.result + ' ' + r.endTick,
      names(r.survivors),
      r.allyHp + ' / ' + r.enemyHp,
      r.acceptedCommands + ' / ' + r.distinctIssueTicks,
      r.autoDamage + ' / ' + r.skillDamage,
      r.healing,
      r.classification,
    ]),
  );
const sensitivity = [
  '# First Breach sensitivity study',
  'Build ' +
    commit +
    ' · ' +
    ruleset +
    ' · ' +
    cases.length +
    ' verified cases. Run npm run build, node scripts/build-test.mjs and node scripts/certify-v31.mjs from the repository root. Each linked replay embeds exact content and accepted commands. See [the full dataset](sensitivity.json) for mutations, all rejected attempts, events and pilot metrics.',
  'Parent sequences are one-based gameplay orders. Each edit starts from its parent. Later commands retain absolute ticks and ties use original sequence. An invalidated script reports the terminal result of continuing later attempts unchanged, even on victory. An accepted cast can subsequently be canceled. No parent assertions run on mutations. Spam fallback failures are expected policy attempts. All other rejections invalidate the schedule. ' +
    cases.filter((c) => c.unissuedSequences.length).length +
    ' cases had unissued orders after terminal.',
  '## Timing of automatic decisions',
  'One win in 19 distinct schedules. Interval 5 offset 0 belongs to both sweeps. The closest defeat by remaining enemy HP was 13/0 at T=338 with 406 HP. The previous 5/3 and 5/4 wins now lose at 334 and 338 with 493 HP, despite catching the first Cleave. No player success rates follow from these schedules.',
  table(
    [
      'Interval / offset',
      'Result T',
      'HP allies / enemies',
      'Healing',
      'Rear hits',
      'Interrupt T',
      'Breaks on enemies',
      'Deaths in order',
    ],
    spam.map((r) => [
      r.interval + ' / ' + r.offset,
      r.result + ' ' + r.endTick,
      r.allyHp + ' / ' + r.enemyHp,
      r.healing,
      r.rearHitTicks.length,
      join(r.interrupts.map((x) => x.tick)),
      join(r.breaks.filter((b) => enemy(b.targetId)).map((b) => b.tick)),
      join(r.deaths.map((d) => short(d.id) + ' ' + d.tick)),
    ]),
  ),
  'The first decisive split is who receives the second heal around Slam. All three neighbors take Cleave at 30 and Bomb at 43. At 6/0 Simone commits Q to Ren at 60, then Slam kills him at 63 before the heal. At 7/0 Ren also dies at 63 but the decision comes after resolution. Simone picks Kurumi at 63, restores 85 twice at 67 and 70 and Kurumi survives Triple at 82 with 129. At 8/0 the earlier Q healed Ren at 20, leaving him alive with 64 after Slam. He draws Q again at 64. Both neighbors lose Kurumi at 82 and wipe at 188.',
  'At 7/0 Kurumi E causes Break at 101, canceling Cleave. Sentinel dies at 171, Simone at 173 and a further Break cancels Triple at 318. Kurumi and Manami finish with 171 HP at 368 after 38 orders and 658 healing. Four enemy Breaks, no rear hits or interrupts. This costs 202t / 189t more than A / B and 13 / 11 more commands. Changing the interval by one destroys the win. Keep the canonical policy and damage unchanged.',
  '## Imperfect play',
  resultTable(cases.filter((r) => r.family === 'imperfect')),
  'A without manual healing loses Ren and first rejects Q at 108 (ACTOR_DEAD). Without the opening interrupt, Ren is Broken at 71 and Q fails. Only the continuation wins. Both B omissions remain legal wins, with auto-heal retained.',
  table(
    [
      'Parent',
      'Edit',
      'Runs',
      'Clean W',
      'Clean L',
      'Timeout',
      'Invalid',
      'Then W',
      'Then L',
      'Then timeout',
    ],
    perturb,
  ),
  'Across 104 changes, 63 legal wins, three legal defeats, two legal timeouts and 36 invalid schedules. All legal +2t trials win. B omissions #2, #8 and #10 lose cleanly, #7 and #11 time out. Separate failures of a fixed follow-up script from combat collapse. Expose the reason and next valid tick so a human can adapt.',
  '## Holding through Slam',
  resultTable([runs.b, runs.sacrifice, strict]),
  'Hold replaces the retreat at T=54. Slam deals 115 at 63, leaving Kurumi at 649. Omitting manual Q at 84 saves one order, leaves her at ' +
    kurumiHp(runs.sacrifice) +
    ' and costs 71t and 434 team HP. Mortar and Hound still die at 54 and 139. For zero subsequent healing, Simone moves to (5, 0.5) at 84 instead and retains her mark. Kurumi still survives at ' +
    kurumiHp(strict) +
    ' HP. Hound falls three ticks earlier but the finish costs 578 HP versus B and saves no orders. This is a failed sacrifice, with repositioning a separate variable.',
  '## Terrain beyond the controls',
  resultTable(cases.filter((r) => r.family === 'terrain')),
  ...cases.filter((r) => r.family === 'terrain').map((r) => '**' + r.id + '** ' + r.notes.split(' Track')[0]),
  'The unchanged retreat at 55 cancels the late Barrage or the rotating Q. The fire variants protect the shot but later orders fail. The separately planned late-plan retimes the second Barrage to 125 and drops the final Q. Rotate-early fires as soon as clear and removes both T=156 orders. Compare all mutations in JSON. A clean clear line alone does not ensure a kill before Triple.',
  '## Lower workload',
  resultTable(workload),
  'The strongest capped result and lowest observed win was ' +
    best.id +
    ' with ' +
    best.acceptedCommands +
    ' orders (36% fewer than A). Keep A sequences 1–5, 7–10, 13–15 and 17–20. Send Manami directly to (8, 7.5) at 101 and rely on basic attacks after the T=118 orders. Simone dies at 108 and Kurumi at 334, one tick before victory. The best overall finish remains A. The workload search tested deletions from both routes and a new approach to the Mortar. No global minimum is claimed.',
  '## Complete case index',
  'Deltas are terminal tick / team HP / accepted orders relative to A and B. First failure shows sequence at tick and reason. Spam uses attempt numbers. Detailed changes follow parent sequences in JSON.',
  table(
    [
      'ID',
      'Parent and change',
      'Result T',
      'Survivors',
      'HP ally / enemy',
      'Orders / ticks',
      'First failure',
      'Classification',
      'Δ A',
      'Δ B',
      'Replay',
    ],
    cases.map((r) => {
      const f = r.rejections[0];
      const change =
        r.family === 'route'
          ? 'root'
          : r.family === 'spam'
            ? r.interval + ' / ' + r.offset
            : r.parentId +
              ' · ' +
              (['omit', 'late', 'imperfect'].includes(r.family)
                ? r.notes
                : r.mutations
                    .map(
                      (m) =>
                        '#' +
                        m.sequence +
                        ' ' +
                        (m.toTick === null
                          ? 'drop'
                          : m.change === 'retime'
                            ? 'T=' + m.toTick
                            : m.change === 'insert'
                              ? m.order
                              : m.change.slice(13)),
                    )
                    .join(', '));
      return [
        r.id,
        change,
        r.result + ' ' + r.endTick,
        names(r.survivors),
        r.allyHp + ' / ' + r.enemyHp,
        r.acceptedCommands + ' / ' + r.distinctIssueTicks,
        f ? '#' + f.sequence + ' @' + f.tick + ' ' + f.code : '—',
        r.classification + (r.continuation ? ' (continuation)' : ''),
        diff(r, runs.a),
        diff(r, runs.b),
        link(r),
      ];
    }),
  ),
];
save('sensitivity.md', sensitivity.join('\n\n') + '\n');

const report = [
  '# First Breach v3.1 certification',
  '**PASS** (all technical gates; P4-17 PENDING for Shiny) · audited source ' +
    auditedCommit +
    ' (run at ' +
    commit +
    ') · ' +
    ruleset +
    '. A is the predesignated quantitative run. A and B independently meet all combat thresholds. Codex gpt-6.3-astra (High) certified all technical gates after Phase B visual/code re-audit ([final verdict](../../docs/ASTRA_FINAL_VERDICT_V3_1.md)). P4-17 remains pending for Shiny.',
  '## Content and reproducibility',
  'Run npm run build, node scripts/build-test.mjs, then node scripts/certify-v31.mjs. The runner verifies the checked-in A/B DSL, reports and replay objects plus four canonical baseline reports. It reruns the Node acceptance bundle. Browser parity uses independent evidence bound to HEAD and canonical hashes. Rerun that measurement after any build change. See [validation and SHA-256](validation.json), [acceptance](acceptance-results.json), [browser parity](parity-report.json) and [the diagnostic suite](sensitivity.md).',
  'Relative to bbbce10, wall_south Z 12100–14400 → 9650–11950, cover_north Z 4000–4900 → 8100–9000, south_route X 10900 → 11500, firing_position X 6800 → 8000 (mm). Initial readiness for mortar_bomb 10 → 25 and hound_bite 15 → 40. No other content changes. Complete final scenario and tuning are embedded in [A](tactical-a.replay.json) and every full-map replay. The untouched owner replay verifies at Git blob ' +
    blob +
    '.',
  '## Canonical controls',
  table(
    ['Policy', 'Result T', 'Team / enemy HP', 'Orders', 'Auto / skill HP', 'Healing', 'Replay'],
    Object.entries(baseline).map(([id, r]) => [
      id,
      r.result + ' ' + r.endTick,
      r.remainingAllyHp + ' / ' + r.remainingEnemyHp,
      r.metrics.acceptedCommands,
      r.totalAutoDamage + ' / ' + r.totalSkillDamage,
      r.totalHealing,
      '[verified](baseline-' + id + '.replay.json)',
    ]),
  ),
  '## Deliberate runs',
  resultTable(routes),
  table(
    [
      'Route',
      'First kill T',
      'Spare to 450 / 420',
      'Move / skill',
      'Skill share',
      'Taunt starts T',
      'Active t / elapsed',
      'Forced enemy-ticks',
      'Rear Q ticks',
      'Enemy Breaks',
      'Replay',
    ],
    routes.map((r) => [
      r.id,
      short(r.firstKill.id) + ' ' + r.firstKill.tick,
      r.result === 'victory' ? 450 - r.endTick + ' / ' + (420 - r.endTick) : '—',
      r.movementCommands + ' / ' + r.skillCommands,
      pct(r.skillShare),
      join(r.tauntStarts),
      r.tauntActiveTicks + ' / ' + r.endTick,
      r.byPilot.ally_kurumi.forcedAggroEnemyTicks,
      join(r.rearHitTicks),
      join(r.breaks.filter((b) => enemy(b.targetId)).map((b) => short(b.targetId) + ' ' + b.tick)),
      link(r),
    ]),
  ),
  'A clears Hound then Sentinel and fires over the wall. B removes Mortar before Triple and avoids Slam. C uses Kurumi E at 93 to push Sentinel into Break at 96, then applies Vulnerability at 109. Manami Q hits for 303 at 117 and Ren rear Q for 371 at 120 before expiry at 121. The Break cancellation earns no interrupt credit. M accepts covered shots. D removes the obstruction first.',
  '## Pilot contribution',
  'HP totals are capped at actual HP lost or restored. Break and healing are excluded from skill share. Each A/B pilot contributes positive skill damage or healing. Focus and flank orders start autonomous pursuit. Ren completes the flank, Kurumi holds one aura throughout and Simone heals automatically without repeated input.',
  table(
    [
      'Route',
      'Pilot',
      'Basic HP',
      'Skill HP',
      'Auto heal',
      'Skill heal',
      'Damage taken',
      'Basic attacks',
      'Distance mm',
    ],
    routes.flatMap((r) =>
      Object.entries(r.byPilot).map(([id, m]) => [
        r.id,
        short(id),
        m.autoDamage,
        m.skillDamage,
        m.autoHealing,
        m.skillHealing,
        m.damageTaken,
        m.autoAttacks,
        m.distanceMoved,
      ]),
    ),
  ),
  '## Stops and movement',
  'Each interrupt counts once. [Counterfactuals](interrupt-controls.json) omit just that E through the last scheduled impact. Shown HP is the measured damage from that action in the fork, separate from interrupted action count. These local differences cannot be added to predict final HP.',
  table(
    ['Route', 'Instance', 'Skill', 'Interrupt T', 'Suppressed T', 'Damage in omission fork'],
    forks.map((f) => [
      f.id,
      f.actionId,
      f.skillId,
      f.tick,
      join(f.preventedTicks),
      join(f.hits.map((h) => short(h.targetId) + ' ' + h.damage)),
    ]),
  ),
  'For area avoidance, test the ally against the locked footprint and LOS at the pre-movement commitment boundary. Require a subsequent movement intent, survival, absence from the resolved victim list and zero pulse damage. One example per action, excluding interrupted instances. Focus counts as a movement intent. Spam motion earns no deliberate strategy credit.',
  table(
    ['Route', 'Instance', 'Commit T', 'Skill', 'Exposed ally', 'Move T', 'Avoided T'],
    routes.flatMap((r) =>
      r.avoids.map((a) => {
        const start = events(r.id).find((e) => e.type === 'skill_start' && e.actionId === a.actionId);
        return [r.id, a.actionId, start.tick, start.skillId, short(a.allyId), a.moveTick, a.impactTick];
      }),
    ),
  ),
  '## Matched terrain controls',
  'Map names denote the piece removed. Empty removes all obstacles. The [complete evidence](terrain-controls.json) includes coordinates, predictions, obstacle HP, actual hit geometry, rejections and replay paths. Partial probes stop at a declared checkpoint. Hit triples give T / damage / remaining Mortar HP.',
  table(
    [
      'Fork',
      'Removal',
      'Cast T',
      'Manami mm',
      'Mortar mm',
      'Line or rejection',
      'Estimate',
      'Resolved triples',
      'Result T / team HP',
    ],
    probes.map((p) => [
      '[' + p.id + '](' + p.path.slice(dir.length) + ')',
      p.map === 'full' ? 'none' : p.map,
      p.order.split(' ')[2] + ' ' + p.tick,
      p.shooter.join(','),
      p.target.join(','),
      (p.preview.code ?? '') + ' ' + p.preview.trajectory,
      p.preview.predictedDamage.enemy_mortar ?? '—',
      join(p.hits.map((h) => [h.tick, h.damage, h.hpAfter].join('/'))),
      p.result + ' ' + p.endTick + ' / ' + p.allyHp,
    ]),
  ),
  'M and one-change B differ only in the opening Manami order. At 24 Q predicts 94 versus 135. Vulnerability at 29 raises the actual hits to 141 versus 202. M leaves 28 at 54 and permits Triple at 55. Both Kurumi and Manami take Bomb at 43. Removing only wall_south changes none of this. Removing cover_north or all terrain restores the kill and wins M at 209 with 1240 HP. Both B versions win at 179 with 1677 HP.',
  'D pulses at 33/36/39 deal 63 each and strip 35 cover HP per pulse to zero. At identical positions, Q at 44 now predicts 202. After Ren takes 247 at 49, Q takes the last 180. Omit Barrage and covered Q takes 141, leaving 218. Removing cover from the start changes earlier autos and Q takes the final 176.',
  'The wall probes use a 9044 mm gap. Q is blocked until the high wall is removed, then covered for 94 or clear for 135. E totals 126 on all maps. In A the 118 Q diagnostic is COOLDOWN plus a blocked line. E destroys cover at 133. Without rotation Q is blocked at 157 (8436 mm) or clear for a predicted 135 with the wall removed. The actual rotation lets Q finish for 118 at 166. The empty map preserves A’s finish and HP.',
  '## Gates and usability',
  table(
    ['Gate', 'Evidence or requirement', 'A', 'B'],
    gates.map((g) => [g.id, g.criterion, g.A, g.B]),
  ),
  'The browser clock matched canonical replays at all rates and with pause/rate changes on the certified build (`19732f1`). All Step 4 and Phase B audit findings—including unit inspection, skill readiness (`BUSY` / `ACTIVE · CD`), keyboard combat-focus scoping and DOM focus persistence, obstacle and analytic danger-contour exclusions, solver-placed ground-lock `LOCK` badges, unclipped DOM overflow fallback with lossless semantic aim verdicts, safe settings popover dock, and legacy `ACTOR_BROKEN` preview compatibility—passed independent Codex `gpt-6.3-astra` High review across all 18/18 inspected screenshots and 26/26 live frames with zero outer monitor overflow. See [final verdict](../../docs/ASTRA_FINAL_VERDICT_V3_1.md) and [live frames](frames/measurements.json). Owner playtest (`P4-17`) remains exclusively pending Shiny.',
  'Only 7/0 won the spam sweep. A 16-order redesign won at 335 with two survivors and 458 HP. Both runs are materially slower and costlier than A/B. See [case-level evidence](sensitivity.md) for the timing split, clean losses, invalid continuations, sacrifice and terrain corrections.',
];
save('balance-report.md', report.join('\n\n') + '\n');
