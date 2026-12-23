import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  canonicalStringify,
  CombatSession,
  createCombat,
  isLegacyV3ReplayMismatch,
  LEGACY_V3_REPLAY_MESSAGE,
  parseStrictJson,
  parseTimeToTicks,
  runAndVerifyReplay,
  ScenarioConfig,
  TuningConfig,
  validateContent,
  verifyReplay,
} from '../core';
import {
  DslController,
  formatCompact,
  formatFull,
  parsePredicate,
  runBaselineIdle,
  runBaselineRush,
  runBaselineScript,
  runBaselineSpam,
  runBaselineTeamAuto,
} from '../dsl';

// Exit codes (§23.6)
const EXIT_OK = 0;
const EXIT_SYNTAX = 1;
const EXIT_VALIDATION = 2;
const EXIT_COMMAND_REJECTED = 3;
const EXIT_ASSERTION = 4;
const EXIT_REPLAY_MISMATCH = 5;
const EXIT_SESSION_FS = 6;

interface GlobalOpts {
  tuningPath: string;
  scenarioPath: string;
  statePath: string;
  json: boolean;
  disableSkills: boolean;
  continueOnError: boolean;
  resume: boolean;
  scriptPath: string | null;
  replayOutPath: string | null;
  port: number;
  host: string;
}

function parseCliArgs(argv: string[]): { subcommand: string | null; positionals: string[]; opts: GlobalOpts } {
  const opts: GlobalOpts = {
    tuningPath: 'content/combat/tuning.json',
    scenarioPath: 'content/combat/scenario.json',
    statePath: '.combat/session-v5.json',
    json: false,
    disableSkills: false,
    continueOnError: false,
    resume: false,
    scriptPath: null,
    replayOutPath: null,
    port: 4173,
    host: '127.0.0.1',
  };

  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--tuning' && i + 1 < argv.length) {
      opts.tuningPath = argv[++i];
    } else if (a === '--scenario' && i + 1 < argv.length) {
      opts.scenarioPath = argv[++i];
    } else if (a === '--state' && i + 1 < argv.length) {
      opts.statePath = argv[++i];
    } else if (a === '--json') {
      opts.json = true;
    } else if (a === '--disable-skills') {
      opts.disableSkills = true;
    } else if (a === '--continue-on-error') {
      opts.continueOnError = true;
    } else if (a === '--resume') {
      opts.resume = true;
    } else if (a === '--script' && i + 1 < argv.length) {
      opts.scriptPath = argv[++i];
    } else if (a === '--replay-out' && i + 1 < argv.length) {
      opts.replayOutPath = argv[++i];
    } else if (a === '--port' && i + 1 < argv.length) {
      opts.port = Number(argv[++i]);
    } else if (a === '--host' && i + 1 < argv.length) {
      opts.host = argv[++i];
    } else if (a.startsWith('--')) {
      throw new Error(`Unknown option: ${a}`);
    } else {
      rest.push(a);
    }
  }

  return {
    subcommand: rest[0] ?? null,
    positionals: rest.slice(1),
    opts,
  };
}

function writeAtomic(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function loadAndValidateContent(
  tuningPath: string,
  scenarioPath: string
):
  | { ok: true; tuning: TuningConfig; scenario: ScenarioConfig }
  | { ok: false; code: number; payload: unknown } {
  let rawTuning: string;
  let rawScenario: string;
  try {
    rawTuning = fs.readFileSync(tuningPath, 'utf8');
  } catch (err) {
    return {
      ok: false,
      code: EXIT_SESSION_FS,
      payload: { ok: false, error: `Failed to read tuning file "${tuningPath}": ${String(err)}` },
    };
  }
  try {
    rawScenario = fs.readFileSync(scenarioPath, 'utf8');
  } catch (err) {
    return {
      ok: false,
      code: EXIT_SESSION_FS,
      payload: { ok: false, error: `Failed to read scenario file "${scenarioPath}": ${String(err)}` },
    };
  }

  const parsedT = parseStrictJson<TuningConfig>(rawTuning);
  if (parsedT.issues.length > 0 || !parsedT.value) {
    return {
      ok: false,
      code: EXIT_VALIDATION,
      payload: { ok: false, tuningIssues: parsedT.issues, scenarioIssues: [] },
    };
  }
  const parsedS = parseStrictJson<ScenarioConfig>(rawScenario);
  if (parsedS.issues.length > 0 || !parsedS.value) {
    return {
      ok: false,
      code: EXIT_VALIDATION,
      payload: { ok: false, tuningIssues: [], scenarioIssues: parsedS.issues },
    };
  }

  const check = validateContent(parsedT.value, parsedS.value, rawTuning, rawScenario);
  if (!check.ok) {
    return {
      ok: false,
      code: EXIT_VALIDATION,
      payload: check,
    };
  }

  return { ok: true, tuning: parsedT.value, scenario: parsedS.value };
}

function saveSession(statePath: string, controller: DslController): void {
  const session: CombatSession = {
    version: 5,
    replay: controller.engine.exportReplay(),
    controller: controller.exportState(),
  };
  writeAtomic(statePath, canonicalStringify(session));
}

function validateControllerSnapshot(
  rawCtrl: unknown,
  tuning: TuningConfig,
  scenario: ScenarioConfig
): { ok: true; snap: CombatSession['controller'] } | { ok: false; message: string } {
  if (!rawCtrl || typeof rawCtrl !== 'object' || Array.isArray(rawCtrl)) {
    return { ok: false, message: 'Session controller field must be an object' };
  }
  const c = rawCtrl as Record<string, unknown>;
  const allowed = new Set(['selectedActorId', 'autopause', 'nextTriggerId']);
  for (const k of Object.keys(c)) {
    if (!allowed.has(k)) return { ok: false, message: `Unknown controller field "${k}"` };
  }
  if (typeof c.selectedActorId !== 'string' || !scenario.allies.some((a) => a.id === c.selectedActorId)) {
    return { ok: false, message: `Invalid controller.selectedActorId "${String(c.selectedActorId)}"` };
  }
  if (typeof c.nextTriggerId !== 'number' || !Number.isSafeInteger(c.nextTriggerId) || c.nextTriggerId < 1) {
    return { ok: false, message: 'Invalid controller.nextTriggerId' };
  }
  if (!Array.isArray(c.autopause)) {
    return { ok: false, message: 'controller.autopause must be an array' };
  }
  const seenIds = new Set<number>();
  let prevId = 0;
  for (let i = 0; i < c.autopause.length; i++) {
    const t = c.autopause[i];
    if (!t || typeof t !== 'object' || Array.isArray(t)) {
      return { ok: false, message: `Invalid controller.autopause[${i}]` };
    }
    const to = t as Record<string, unknown>;
    const tAllowed = new Set(['id', 'predicate', 'previousValue']);
    for (const k of Object.keys(to)) {
      if (!tAllowed.has(k)) return { ok: false, message: `Unknown autopause field "${k}"` };
    }
    if (
      typeof to.id !== 'number' ||
      !Number.isSafeInteger(to.id) ||
      to.id < 1 ||
      to.id >= c.nextTriggerId ||
      to.id <= prevId ||
      seenIds.has(to.id)
    ) {
      return { ok: false, message: `Invalid or non-ascending autopause id at index ${i}` };
    }
    seenIds.add(to.id);
    prevId = to.id;
    if (typeof to.predicate !== 'string' || to.predicate.trim().length === 0) {
      return { ok: false, message: `Invalid autopause predicate at index ${i}` };
    }
    if (typeof to.previousValue !== 'boolean') {
      return { ok: false, message: `Invalid autopause previousValue at index ${i}` };
    }
    try {
      parsePredicate(to.predicate, { tuning, scenario, selectedActorId: c.selectedActorId });
    } catch (err) {
      return { ok: false, message: `Unparseable autopause predicate at index ${i}: ${String(err)}` };
    }
  }
  return { ok: true, snap: c as unknown as CombatSession['controller'] };
}

/**
 * F-02, F-16, F-35: Strict JSON parsing, complete controller validation, and single-pass verified replay restoration!
 */
function loadSession(
  statePath: string
): { ok: true; controller: DslController } | { ok: false; code: number; message: string } {
  let raw: string;
  try {
    raw = fs.readFileSync(statePath, 'utf8');
  } catch (err) {
    return { ok: false, code: EXIT_SESSION_FS, message: `Failed to read session "${statePath}": ${String(err)}` };
  }

  const parsedStrict = parseStrictJson<Record<string, unknown>>(raw);
  if (parsedStrict.issues.length > 0 || !parsedStrict.value || typeof parsedStrict.value !== 'object' || Array.isArray(parsedStrict.value)) {
    return {
      ok: false,
      code: EXIT_SESSION_FS,
      message: `Corrupt or non-strict session JSON: ${JSON.stringify(parsedStrict.issues)}`,
    };
  }
  const obj = parsedStrict.value;
  const sessAllowed = new Set(['version', 'replay', 'controller']);
  for (const k of Object.keys(obj)) {
    if (!sessAllowed.has(k)) {
      return { ok: false, code: EXIT_SESSION_FS, message: `Unknown session field "${k}"` };
    }
  }
  if (obj.version !== 5) {
    return {
      ok: false,
      code: EXIT_SESSION_FS,
      message: `Invalid session schema at /version (expected 5, got ${JSON.stringify(obj.version)})`,
    };
  }
  if (!obj.replay) {
    return { ok: false, code: EXIT_SESSION_FS, message: 'Invalid session schema (missing replay)' };
  }

  // Single-pass verified replay execution capturing final step events (F-16)
  const playback = runAndVerifyReplay(obj.replay);
  if (!playback.verification.ok || !playback.engine) {
    const v = playback.verification;
    const legacyHint = isLegacyV3ReplayMismatch(v) ? ` (${LEGACY_V3_REPLAY_MESSAGE})` : '';
    return {
      ok: false,
      code: EXIT_REPLAY_MISMATCH,
      message: `Session replay verification failed at ${v.mismatchPath ?? ''}: expected ${JSON.stringify(v.expected)}, got ${JSON.stringify(v.actual)}${legacyHint}`,
    };
  }

  const ctrlCheck = validateControllerSnapshot(
    obj.controller,
    playback.engine.tuning as TuningConfig,
    playback.engine.scenario as ScenarioConfig
  );
  if (!ctrlCheck.ok) {
    return { ok: false, code: EXIT_SESSION_FS, message: ctrlCheck.message };
  }

  const controller = new DslController(playback.engine);
  controller.importState(ctrlCheck.snap, playback.lastStepEvents);
  return { ok: true, controller };
}

function out(payload: unknown, text: string, asJson: boolean): void {
  if (asJson) {
    process.stdout.write(canonicalStringify(payload) + '\n');
  } else {
    process.stdout.write(text + (text.endsWith('\n') ? '' : '\n'));
  }
}

function errOut(payload: unknown, text: string, asJson: boolean): void {
  if (asJson) {
    process.stderr.write(canonicalStringify(payload) + '\n');
  } else {
    process.stderr.write(text + (text.endsWith('\n') ? '' : '\n'));
  }
}

function errorCodeToExitCode(code: string | null | undefined): number {
  if (code === 'ASSERTION_FAILED') return EXIT_ASSERTION;
  if (code === 'SYNTAX_ERROR') return EXIT_SYNTAX;
  return EXIT_COMMAND_REJECTED;
}

function startStaticServer(host: string, port: number, tuningPath: string, scenarioPath: string, asJson: boolean): void {
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    errOut({ ok: false, error: `Invalid port: ${port}` }, `Invalid port: ${port}`, asJson);
    process.exit(EXIT_SYNTAX);
  }
  if (!host || typeof host !== 'string' || host.trim().length === 0) {
    errOut({ ok: false, error: 'Invalid host' }, 'Invalid host', asJson);
    process.exit(EXIT_SYNTAX);
  }

  const cwd = process.cwd();
  const distDir = path.resolve(cwd, 'dist');
  const rootDir = fs.existsSync(path.join(distDir, 'index.html')) ? distDir : cwd;
  const resolvedTuning = path.resolve(cwd, tuningPath);
  const resolvedScenario = path.resolve(cwd, scenarioPath);

  const MIME: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
  };

  const server = http.createServer((req, res) => {
    try {
      const reqUrl = new URL(req.url ?? '/', `http://${host}:${port}`);
      let pathname: string;
      try {
        pathname = decodeURIComponent(reqUrl.pathname);
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Bad request URL encoding');
        return;
      }

      if (pathname === '/content/combat/tuning.json') {
        try {
          const data = fs.readFileSync(resolvedTuning);
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(data);
        } catch {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Tuning file unavailable');
        }
        return;
      }
      if (pathname === '/content/combat/scenario.json') {
        try {
          const data = fs.readFileSync(resolvedScenario);
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(data);
        } catch {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Scenario file unavailable');
        }
        return;
      }

      if (pathname === '/') pathname = '/index.html';
      const safePath = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
      const fullPath = path.resolve(rootDir, '.' + path.sep + safePath);
      if (!fullPath.startsWith(rootDir)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }
      let stat: fs.Stats;
      try {
        stat = fs.statSync(fullPath);
      } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      if (stat.isDirectory()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      const data = fs.readFileSync(fullPath);
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] ?? 'application/octet-stream' });
      res.end(data);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`Internal server error: ${String(err)}`);
    }
  });

  server.on('error', (err) => {
    errOut({ ok: false, error: `Server failed: ${String(err)}` }, `Server failed: ${String(err)}`, asJson);
    process.exit(EXIT_SESSION_FS);
  });

  server.listen(port, host, () => {
    process.stdout.write(`Serving RobotRPG Tactical Combat v5 at http://${host}:${port}/\n`);
  });
}

function main(): void {
  let parsed;
  try {
    parsed = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    errOut({ ok: false, error: String(err) }, String(err), false);
    process.exit(EXIT_SYNTAX);
  }

  const { subcommand, positionals, opts } = parsed;
  if (!subcommand) {
    const help =
      'Usage: node dist/combat-cli.mjs <validate|init|observe|exec|advance|reset|run|export-replay|verify|baseline|serve> [args] [options]';
    errOut({ ok: false, error: help }, help, opts.json);
    process.exit(EXIT_SYNTAX);
  }

  if (subcommand === 'validate') {
    const res = loadAndValidateContent(opts.tuningPath, opts.scenarioPath);
    if (!res.ok) {
      errOut(res.payload, JSON.stringify(res.payload, null, 2), opts.json);
      process.exit(res.code);
    }
    const okPayload = {
      ok: true,
      schemaVersion: 5,
      ruleset: 'tactical-v5',
      scenarioId: res.scenario.id,
      tuningIssues: [],
      scenarioIssues: [],
    };
    out(okPayload, `VALID: tuning + scenario (${res.scenario.id})`, opts.json);
    process.exit(EXIT_OK);
  }

  if (subcommand === 'init') {
    const res = loadAndValidateContent(opts.tuningPath, opts.scenarioPath);
    if (!res.ok) {
      errOut(res.payload, JSON.stringify(res.payload, null, 2), opts.json);
      process.exit(res.code);
    }
    const engine = createCombat(res.tuning, res.scenario, { disableSkills: opts.disableSkills });
    const controller = new DslController(engine);
    try {
      saveSession(opts.statePath, controller);
    } catch (err) {
      errOut({ ok: false, error: String(err) }, String(err), opts.json);
      process.exit(EXIT_SESSION_FS);
    }
    const obs = engine.observe();
    out(obs, formatCompact(obs), opts.json);
    process.exit(EXIT_OK);
  }

  if (subcommand === 'reset') {
    // F-17: Never silently overwrite corrupt or unverifiable saved sessions!
    if (!fs.existsSync(opts.statePath)) {
      const msg = `Session "${opts.statePath}" does not exist; use init to create a new session`;
      errOut({ ok: false, error: msg }, msg, opts.json);
      process.exit(EXIT_SESSION_FS);
    }
    const loaded = loadSession(opts.statePath);
    if (!loaded.ok) {
      errOut({ ok: false, error: loaded.message }, loaded.message, opts.json);
      process.exit(loaded.code);
    }
    loaded.controller.reset();
    try {
      saveSession(opts.statePath, loaded.controller);
    } catch (err) {
      errOut({ ok: false, error: String(err) }, String(err), opts.json);
      process.exit(EXIT_SESSION_FS);
    }
    const obs = loaded.controller.engine.observe();
    out(obs, formatCompact(obs), opts.json);
    process.exit(EXIT_OK);
  }

  if (subcommand === 'observe') {
    const loaded = loadSession(opts.statePath);
    if (!loaded.ok) {
      errOut({ ok: false, error: loaded.message }, loaded.message, opts.json);
      process.exit(loaded.code);
    }
    const mode = (positionals[0] ?? (opts.json ? 'json' : 'compact')).toLowerCase();
    const obs = loaded.controller.engine.observe();
    if (mode === 'json' || opts.json) {
      process.stdout.write(canonicalStringify(obs) + '\n');
    } else if (mode === 'full') {
      process.stdout.write(formatFull(obs) + '\n');
    } else if (mode === 'compact') {
      process.stdout.write(formatCompact(obs) + '\n');
    } else {
      errOut({ ok: false, error: `Invalid observe mode "${mode}"` }, `Invalid observe mode "${mode}"`, opts.json);
      process.exit(EXIT_SYNTAX);
    }
    process.exit(EXIT_OK);
  }

  if (subcommand === 'exec') {
    const source = positionals.join(' ');
    if (!source.trim()) {
      errOut({ ok: false, error: 'Missing DSL statement' }, 'Missing DSL statement', opts.json);
      process.exit(EXIT_SYNTAX);
    }
    const loaded = loadSession(opts.statePath);
    if (!loaded.ok) {
      errOut({ ok: false, error: loaded.message }, loaded.message, opts.json);
      process.exit(loaded.code);
    }
    const res = loaded.controller.exec(source, { continueOnError: opts.continueOnError });
    // F-36: Persist accepted mutating operations atomically even when a subsequent statement/assertion fails
    if (res.mutated) {
      try {
        saveSession(opts.statePath, loaded.controller);
      } catch (err) {
        errOut({ ok: false, error: String(err) }, String(err), opts.json);
        process.exit(EXIT_SESSION_FS);
      }
    }
    if (!res.ok) {
      const obs = loaded.controller.engine.observe();
      const errPayload = { ...res, observation: obs };
      const errText = `Line ${res.error?.line ?? 0} [${res.error?.code ?? 'ERROR'}]: ${res.error?.message ?? 'Error'}\n${formatCompact(obs)}`;
      errOut(errPayload, errText, opts.json);
      process.exit(errorCodeToExitCode(res.error?.code));
    }
    const text = res.output.length > 0 ? res.output : formatCompact(loaded.controller.engine.observe());
    out(res, text, opts.json);
    process.exit(EXIT_OK);
  }

  if (subcommand === 'advance') {
    const timeTok = positionals[0];
    if (!timeTok) {
      errOut({ ok: false, error: 'Missing tick/time argument' }, 'Missing tick/time argument', opts.json);
      process.exit(EXIT_SYNTAX);
    }
    const ticks = parseTimeToTicks(timeTok);
    if (ticks === null) {
      errOut({ ok: false, error: `Invalid time "${timeTok}"` }, `Invalid time "${timeTok}"`, opts.json);
      process.exit(EXIT_SYNTAX);
    }
    const loaded = loadSession(opts.statePath);
    if (!loaded.ok) {
      errOut({ ok: false, error: loaded.message }, loaded.message, opts.json);
      process.exit(loaded.code);
    }
    const advRes = loaded.controller.advanceWithAutopause(ticks, null);
    try {
      saveSession(opts.statePath, loaded.controller);
    } catch (err) {
      errOut({ ok: false, error: String(err) }, String(err), opts.json);
      process.exit(EXIT_SESSION_FS);
    }
    const obs = loaded.controller.engine.observe();
    out({ advance: advRes, observation: obs }, formatCompact(obs), opts.json);
    process.exit(EXIT_OK);
  }

  if (subcommand === 'run') {
    const filePath = positionals[0];
    if (!filePath) {
      errOut({ ok: false, error: 'Missing script file path' }, 'Missing script file path', opts.json);
      process.exit(EXIT_SYNTAX);
    }
    let scriptSource: string;
    try {
      scriptSource = fs.readFileSync(filePath, 'utf8');
    } catch (err) {
      errOut({ ok: false, error: String(err) }, String(err), opts.json);
      process.exit(EXIT_SESSION_FS);
    }

    let controller: DslController;
    if (opts.resume) {
      const loaded = loadSession(opts.statePath);
      if (!loaded.ok) {
        errOut({ ok: false, error: loaded.message }, loaded.message, opts.json);
        process.exit(loaded.code);
      }
      controller = loaded.controller;
    } else {
      const res = loadAndValidateContent(opts.tuningPath, opts.scenarioPath);
      if (!res.ok) {
        errOut(res.payload, JSON.stringify(res.payload, null, 2), opts.json);
        process.exit(res.code);
      }
      controller = new DslController(
        createCombat(res.tuning, res.scenario, { disableSkills: opts.disableSkills })
      );
    }

    const execRes = controller.exec(scriptSource, { continueOnError: opts.continueOnError });
    // F-36: Persist resulting state whenever fresh run or any operation mutated state
    if (!opts.resume || execRes.mutated) {
      try {
        saveSession(opts.statePath, controller);
      } catch (err) {
        errOut({ ok: false, error: String(err) }, String(err), opts.json);
        process.exit(EXIT_SESSION_FS);
      }
    }
    if (!execRes.ok) {
      const obs = controller.engine.observe();
      const errText = `Line ${execRes.error?.line ?? 0} [${execRes.error?.code ?? 'ERROR'}]: ${execRes.error?.message ?? 'Error'}\n${formatCompact(obs)}`;
      errOut({ ...execRes, observation: obs }, errText, opts.json);
      process.exit(errorCodeToExitCode(execRes.error?.code));
    }

    const text = execRes.output.length > 0 ? execRes.output : formatCompact(controller.engine.observe());
    out(execRes, text, opts.json);
    process.exit(EXIT_OK);
  }

  if (subcommand === 'export-replay') {
    const outPath = positionals[0];
    if (!outPath) {
      errOut({ ok: false, error: 'Missing output replay path' }, 'Missing output replay path', opts.json);
      process.exit(EXIT_SYNTAX);
    }
    const loaded = loadSession(opts.statePath);
    if (!loaded.ok) {
      errOut({ ok: false, error: loaded.message }, loaded.message, opts.json);
      process.exit(loaded.code);
    }
    const replay = loaded.controller.engine.exportReplay();
    try {
      writeAtomic(outPath, canonicalStringify(replay));
    } catch (err) {
      errOut({ ok: false, error: String(err) }, String(err), opts.json);
      process.exit(EXIT_SESSION_FS);
    }
    out(
      { ok: true, path: outPath, endTick: replay.endTick, commands: replay.commands.length },
      `Exported replay to ${outPath} (tick ${replay.endTick}, ${replay.commands.length} commands)`,
      opts.json
    );
    process.exit(EXIT_OK);
  }

  if (subcommand === 'verify') {
    const replayPath = positionals[0];
    if (!replayPath) {
      errOut({ ok: false, error: 'Missing replay file path' }, 'Missing replay file path', opts.json);
      process.exit(EXIT_SYNTAX);
    }
    let raw: string;
    try {
      raw = fs.readFileSync(replayPath, 'utf8');
    } catch (err) {
      errOut({ ok: false, error: String(err) }, String(err), opts.json);
      process.exit(EXIT_SESSION_FS);
    }
    const parsedJson = parseStrictJson(raw);
    if (parsedJson.issues.length > 0 || !parsedJson.value) {
      errOut(
        { ok: false, issues: parsedJson.issues },
        `Invalid replay JSON: ${JSON.stringify(parsedJson.issues)}`,
        opts.json
      );
      process.exit(EXIT_VALIDATION);
    }
    const ver = verifyReplay(parsedJson.value);
    if (!ver.ok) {
      const legacyText = isLegacyV3ReplayMismatch(ver)
        ? `${LEGACY_V3_REPLAY_MESSAGE} (at ${ver.mismatchPath})`
        : `REPLAY MISMATCH at ${ver.mismatchPath} (tick ${ver.tick}): expected ${JSON.stringify(ver.expected)}, got ${JSON.stringify(ver.actual)}`;
      errOut(ver, legacyText, opts.json);
      process.exit(EXIT_REPLAY_MISMATCH);
    }
    out(ver, `REPLAY VERIFIED (tick ${ver.tick})`, opts.json);
    process.exit(EXIT_OK);
  }

  if (subcommand === 'baseline') {
    const policy = (positionals[0] ?? '').toLowerCase();
    if (!['idle', 'rush', 'spam', 'team-auto', 'script'].includes(policy)) {
      errOut(
        { ok: false, error: `Invalid baseline policy "${policy}" (expected idle|rush|spam|team-auto|script)` },
        `Invalid baseline policy "${policy}"`,
        opts.json
      );
      process.exit(EXIT_SYNTAX);
    }
    const res = loadAndValidateContent(opts.tuningPath, opts.scenarioPath);
    if (!res.ok) {
      errOut(res.payload, JSON.stringify(res.payload, null, 2), opts.json);
      process.exit(res.code);
    }
    const simOpts = { disableSkills: opts.disableSkills };

    let runResult;
    if (policy === 'idle') {
      runResult = runBaselineIdle(res.tuning, res.scenario, simOpts);
    } else if (policy === 'rush') {
      runResult = runBaselineRush(res.tuning, res.scenario, simOpts);
    } else if (policy === 'spam') {
      runResult = runBaselineSpam(res.tuning, res.scenario, simOpts);
    } else if (policy === 'team-auto') {
      runResult = runBaselineTeamAuto(res.tuning, res.scenario, simOpts);
    } else {
      const sPath = opts.scriptPath ?? positionals[1];
      if (!sPath) {
        errOut(
          { ok: false, error: 'baseline script requires --script <path>' },
          'baseline script requires --script <path>',
          opts.json
        );
        process.exit(EXIT_SYNTAX);
      }
      let src: string;
      try {
        src = fs.readFileSync(sPath, 'utf8');
      } catch (err) {
        errOut({ ok: false, error: String(err) }, String(err), opts.json);
        process.exit(EXIT_SESSION_FS);
      }
      const scriptRes = runBaselineScript(res.tuning, res.scenario, src, simOpts);
      if (!scriptRes.ok) {
        errOut(
          scriptRes,
          `Line ${scriptRes.error.line} [${scriptRes.error.code}]: ${scriptRes.error.message}\n${formatCompact(scriptRes.observation)}`,
          opts.json
        );
        process.exit(errorCodeToExitCode(scriptRes.error.code));
      }
      runResult = scriptRes.data;
    }

    if (opts.replayOutPath) {
      try {
        writeAtomic(opts.replayOutPath, canonicalStringify(runResult.replay));
      } catch (err) {
        errOut({ ok: false, error: String(err) }, String(err), opts.json);
        process.exit(EXIT_SESSION_FS);
      }
    }

    const r = runResult.report;
    // F-44: Report enemy totals separately from allied totals
    const enemyIds = new Set(res.scenario.enemies.map((e) => e.id));
    let enemyAutoDmg = 0;
    let enemySkillDmg = 0;
    for (const [uid, m] of Object.entries(r.metrics.units)) {
      if (enemyIds.has(uid)) {
        enemyAutoDmg += m.autoDamage;
        enemySkillDmg += m.skillDamage;
      }
    }

    const summary = [
      `BASELINE ${r.policy.toUpperCase()}${r.skillsDisabled ? ' (NO SKILLS)' : ''} | ${r.scenarioId}`,
      `Result: ${r.result.toUpperCase()} at tick ${r.endTick} | Replay verified: ${r.replayVerified}`,
      `Surviving Allies (${r.survivingAllies.length}): ${r.survivingAllies.join(', ') || 'none'} (HP ${r.remainingAllyHp})`,
      `Surviving Enemies (${r.survivingEnemies.length}): ${r.survivingEnemies.join(', ') || 'none'} (HP ${r.remainingEnemyHp})`,
      `Allied Damage: auto=${r.totalAutoDamage}, skill=${r.totalSkillDamage}, total=${r.totalAutoDamage + r.totalSkillDamage} | Healing=${r.totalHealing}`,
      `Enemy Damage: auto=${enemyAutoDmg}, skill=${enemySkillDmg}, total=${enemyAutoDmg + enemySkillDmg}`,
      `Tactical: breaks=${r.totalBreaks}, interrupts=${r.totalInterrupts}, rearHits=${r.totalRearHits}, cmds=${r.metrics.acceptedCommands}`,
    ].join('\n');

    if (!r.replayVerified) {
      errOut(r, summary, opts.json);
      process.exit(EXIT_REPLAY_MISMATCH);
    }

    out(r, summary, opts.json);
    process.exit(EXIT_OK);
  }

  if (subcommand === 'serve') {
    startStaticServer(opts.host, opts.port, opts.tuningPath, opts.scenarioPath, opts.json);
    return;
  }

  errOut({ ok: false, error: `Unknown subcommand "${subcommand}"` }, `Unknown subcommand "${subcommand}"`, opts.json);
  process.exit(EXIT_SYNTAX);
}

main();
