import crypto from 'node:crypto';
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
  BaselinePolicyName,
  DslController,
  formatCompact,
  formatFull,
  formatLevelInspection,
  parsePredicate,
  runBaselineIdle,
  runBaselineRush,
  runBaselineScript,
  runBaselineSpam,
  runBaselineTeamAuto,
  runPolicyOnEngine,
  VALID_BASELINE_POLICIES,
} from '../dsl';
import { LevelPackageError, LevelPackageManifest } from '../levels';
import { listLevelPackages, loadLevelPackage } from '../levels/node-loader';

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
  levelRef: string | null;
  variantId: string | null;
  variantsList: string[];
  policiesList: string[];
  fromStatePath: string | null;
  statePath: string;
  json: boolean;
  disableSkills: boolean;
  continueOnError: boolean;
  resume: boolean;
  scriptPath: string | null;
  scripts: Array<{ label: string; path: string }>;
  replayOutPath: string | null;
  port: number;
  host: string;
  help: boolean;
}

function getCliHelpText(): string {
  return [
    'RobotRPGReborn Tactical Combat CLI (v5 / Lab v6)',
    '',
    'Usage:',
    '  node dist/combat-cli.mjs <subcommand> [args] [options]',
    '',
    'Subcommands:',
    '  help                              Show this usage guide',
    '  levels                            List registered level packages in content/levels/index.json',
    '  inspect [levelId|path]            Inspect level metadata, objectives, terrain, loadouts, waves & map',
    '  validate                          Validate tuning + scenario or level package/variant',
    '  init                              Create a new verified combat session (--state)',
    '  observe [compact|full|json]       Observe current session state',
    '  exec "<dsl statement>"            Execute one or more DSL statements against a session',
    '  advance <time>                    Advance session by ticks (e.g. 50) or seconds (e.g. 5s, 2.5s)',
    '  reset                             Reset an existing verified session back to tick 0',
    '  branch <srcState> <dstState>      Clone a verified session checkpoint to a new path',
    '  run <script.dsl>                  Run a multi-line DSL script (fresh or --resume)',
    '  export-replay <out.replay.json>   Export deterministic replay from a session',
    '  verify <replay.json>              Verify a deterministic replay byte-for-byte',
    '  baseline <policy>                 Run idle|rush|spam|team-auto|script baseline with verification',
    '  compare                           Compare policies, scripts, and/or variants side-by-side',
    '  serve                             Serve static web build + content/ directory locally',
    '',
    'Options:',
    '  -h, --help                        Show this usage guide and exit 0',
    '  --level <id|path>                 Load level package by catalog ID, directory, or manifest.json',
    '  --variant <variantId>             Apply a named variant from manifest.json',
    '  --variants <a,b,...>              Compare multiple variants (comma-separated)',
    '  --policy <p1,p2,...>              Compare policies: idle, rush, spam, team-auto',
    '  --from-state <session.json>       Branch compare runs from a saved verified session checkpoint',
    '  --script <[label:]path>           DSL script path (repeatable in compare)',
    '  --state <path>                    Session state path (default: .combat/session-v5.json)',
    '  --tuning <path>                   Standalone tuning JSON path',
    '  --scenario <path>                 Standalone scenario JSON path',
    '  --replay-out <path>               Write verified replay JSON from baseline',
    '  --resume                          Resume existing --state in `run`',
    '  --disable-skills                  Disable allied Q/E skills',
    '  --continue-on-error               Continue executing remaining DSL statements after an error',
    '  --json                            Emit canonical machine-readable JSON',
    '  --host <host> --port <port>       Host/port for `serve` (default: 127.0.0.1:4173)',
  ].join('\n');
}

function parseCliArgs(argv: string[]): { subcommand: string | null; positionals: string[]; opts: GlobalOpts } {
  const opts: GlobalOpts = {
    tuningPath: 'content/combat/tuning.json',
    scenarioPath: 'content/combat/scenario.json',
    levelRef: null,
    variantId: null,
    variantsList: [],
    policiesList: [],
    fromStatePath: null,
    statePath: '.combat/session-v5.json',
    json: false,
    disableSkills: false,
    continueOnError: false,
    resume: false,
    scriptPath: null,
    scripts: [],
    replayOutPath: null,
    port: 4173,
    host: '127.0.0.1',
    help: false,
  };

  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') {
      opts.help = true;
    } else if (a === '--tuning' && i + 1 < argv.length) {
      opts.tuningPath = argv[++i];
    } else if (a === '--scenario' && i + 1 < argv.length) {
      opts.scenarioPath = argv[++i];
    } else if (a === '--level' && i + 1 < argv.length) {
      opts.levelRef = argv[++i];
    } else if (a === '--variant' && i + 1 < argv.length) {
      opts.variantId = argv[++i];
    } else if (a === '--variants' && i + 1 < argv.length) {
      opts.variantsList.push(...argv[++i].split(',').map((s) => s.trim()).filter(Boolean));
    } else if (a === '--policy' && i + 1 < argv.length) {
      opts.policiesList.push(...argv[++i].split(',').map((s) => s.trim()).filter(Boolean));
    } else if (a === '--from-state' && i + 1 < argv.length) {
      opts.fromStatePath = argv[++i];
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
      const raw = argv[++i];
      opts.scriptPath = raw;
      const colonIdx = raw.indexOf(':');
      const isWinDrive = colonIdx === 1 && /^[A-Za-z]$/.test(raw[0]);
      if (colonIdx > 0 && !isWinDrive) {
        opts.scripts.push({ label: raw.slice(0, colonIdx), path: raw.slice(colonIdx + 1) });
      } else {
        opts.scripts.push({ label: path.basename(raw), path: raw });
      }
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
  scenarioPath: string,
  levelRef: string | null = null,
  variantId: string | null = null
):
  | {
      ok: true;
      tuning: TuningConfig;
      scenario: ScenarioConfig;
      manifest: Readonly<LevelPackageManifest> | null;
      variantId: string | null;
    }
  | { ok: false; code: number; payload: unknown } {
  if (levelRef !== null) {
    try {
      const pkg = loadLevelPackage(levelRef, { variantId });
      return {
        ok: true,
        tuning: pkg.tuning as TuningConfig,
        scenario: pkg.scenario as ScenarioConfig,
        manifest: pkg.manifest,
        variantId: pkg.variantId,
      };
    } catch (err) {
      if (err instanceof LevelPackageError) {
        const code = err.code === 'FS_READ_ERROR' || err.code === 'LEVEL_NOT_FOUND' ? EXIT_SESSION_FS : EXIT_VALIDATION;
        return {
          ok: false,
          code,
          payload: { ok: false, code: err.code, error: err.message, issues: err.issues },
        };
      }
      return {
        ok: false,
        code: EXIT_VALIDATION,
        payload: { ok: false, error: String(err) },
      };
    }
  }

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

  return { ok: true, tuning: parsedT.value, scenario: parsedS.value, manifest: null, variantId: null };
}

function saveSession(statePath: string, controller: DslController): void {
  const replay = controller.engine.exportReplay();
  const session: CombatSession = {
    version: replay.schemaVersion,
    replay,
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
  if (obj.version !== 5 && obj.version !== 6) {
    return {
      ok: false,
      code: EXIT_SESSION_FS,
      message: `Invalid session schema at /version (expected 5 or 6, got ${JSON.stringify(obj.version)})`,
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
  const contentDir = path.resolve(cwd, 'content');
  const rootDir = fs.existsSync(path.join(distDir, 'index.html')) ? distDir : cwd;
  const resolvedTuning = path.resolve(cwd, tuningPath);
  const resolvedScenario = path.resolve(cwd, scenarioPath);

  const MIME: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.dsl': 'text/plain; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.glb': 'model/gltf-binary',
    '.mp3': 'audio/mpeg',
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

      // Serve content/** (content/levels/**, content/shared/**, etc.) from workspace content/
      if (pathname.startsWith('/content/')) {
        const rel = pathname.slice('/content/'.length);
        const safeRel = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
        const fullContentPath = path.resolve(contentDir, safeRel);
        if (!fullContentPath.startsWith(contentDir + path.sep) && fullContentPath !== contentDir) {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Forbidden');
          return;
        }
        try {
          const stat = fs.statSync(fullContentPath);
          if (!stat.isFile()) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Not found');
            return;
          }
          const data = fs.readFileSync(fullContentPath);
          const ext = path.extname(fullContentPath).toLowerCase();
          res.writeHead(200, {
            'Content-Type': MIME[ext] ?? 'application/octet-stream',
            'Cache-Control': 'no-store',
          });
          res.end(data);
        } catch {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not found');
        }
        return;
      }

      if (pathname === '/') pathname = '/index.html';
      const safePath = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
      const fullPath = path.resolve(rootDir, '.' + path.sep + safePath);
      if (!fullPath.startsWith(rootDir + path.sep) && fullPath !== rootDir) {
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
  if (opts.help || subcommand === 'help') {
    const helpText = getCliHelpText();
    out({ ok: true, usage: helpText }, helpText, opts.json);
    process.exit(EXIT_OK);
  }
  if (!subcommand) {
    const help =
      'Usage: node dist/combat-cli.mjs <help|levels|inspect|validate|init|observe|exec|advance|reset|branch|run|export-replay|verify|baseline|compare|serve> [args] [options]\nRun with --help for full command documentation.';
    errOut({ ok: false, error: help }, help, opts.json);
    process.exit(EXIT_SYNTAX);
  }

  if (subcommand === 'levels') {
    try {
      const levels = listLevelPackages();
      const lines =
        levels.length === 0
          ? ['LEVEL CATALOG (0 levels registered)']
          : [
              `LEVEL CATALOG (${levels.length}):`,
              ...levels.map(
                (l) =>
                  `  ${l.id} [v${l.version} / ${l.category}] ${l.displayName} — ${l.summary} (${l.manifestPath})`
              ),
            ];
      out({ ok: true, levels }, lines.join('\n'), opts.json);
      process.exit(EXIT_OK);
    } catch (err) {
      errOut({ ok: false, error: String(err) }, String(err), opts.json);
      process.exit(EXIT_VALIDATION);
    }
  }

  if (subcommand === 'inspect') {
    const levelArg = opts.levelRef ?? (positionals[0] ?? null);
    const res = loadAndValidateContent(opts.tuningPath, opts.scenarioPath, levelArg, opts.variantId);
    if (!res.ok) {
      errOut(res.payload, JSON.stringify(res.payload, null, 2), opts.json);
      process.exit(res.code);
    }
    const engine = createCombat(res.tuning, res.scenario, { disableSkills: opts.disableSkills });
    const obs = engine.observe();
    const meta = res.manifest
      ? {
          id: res.manifest.id,
          displayName: res.manifest.displayName,
          version: res.manifest.version,
          subtitle: res.manifest.subtitle,
          category: res.manifest.category,
          tags: res.manifest.tags,
          author: res.manifest.author,
          description: res.manifest.description,
          designerNotes: res.manifest.designerNotes,
          variantId: res.variantId,
          variants: res.manifest.variants,
        }
      : undefined;
    const text = formatLevelInspection(res.tuning, res.scenario, obs, meta);
    out(
      {
        ok: true,
        manifest: res.manifest,
        variantId: res.variantId,
        schemaVersion: res.tuning.schemaVersion,
        ruleset: res.tuning.ruleset,
        scenarioId: res.scenario.id,
        observation: obs,
      },
      text,
      opts.json
    );
    process.exit(EXIT_OK);
  }

  if (subcommand === 'branch') {
    const srcPath = positionals[0];
    const dstPath = positionals[1];
    if (!srcPath || !dstPath) {
      errOut(
        { ok: false, error: 'Usage: branch <srcStatePath> <dstStatePath>' },
        'Usage: branch <srcStatePath> <dstStatePath>',
        opts.json
      );
      process.exit(EXIT_SYNTAX);
    }
    const loaded = loadSession(srcPath);
    if (!loaded.ok) {
      errOut({ ok: false, error: loaded.message }, loaded.message, opts.json);
      process.exit(loaded.code);
    }
    try {
      saveSession(dstPath, loaded.controller);
    } catch (err) {
      errOut({ ok: false, error: String(err) }, String(err), opts.json);
      process.exit(EXIT_SESSION_FS);
    }
    const tick = loaded.controller.engine.getState().tick;
    out(
      { ok: true, source: srcPath, destination: dstPath, tick },
      `Branched verified session from ${srcPath} to ${dstPath} at tick ${tick}`,
      opts.json
    );
    process.exit(EXIT_OK);
  }

  if (subcommand === 'validate') {
    const res = loadAndValidateContent(opts.tuningPath, opts.scenarioPath, opts.levelRef, opts.variantId);
    if (!res.ok) {
      errOut(res.payload, JSON.stringify(res.payload, null, 2), opts.json);
      process.exit(res.code);
    }
    const okPayload = {
      ok: true,
      schemaVersion: res.tuning.schemaVersion,
      ruleset: res.tuning.ruleset,
      scenarioId: res.scenario.id,
      ...(res.variantId ? { variantId: res.variantId } : {}),
      tuningIssues: [],
      scenarioIssues: [],
    };
    out(okPayload, `VALID: tuning + scenario (${res.scenario.id}, v${res.tuning.schemaVersion})`, opts.json);
    process.exit(EXIT_OK);
  }

  if (subcommand === 'init') {
    const res = loadAndValidateContent(opts.tuningPath, opts.scenarioPath, opts.levelRef, opts.variantId);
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
      const res = loadAndValidateContent(opts.tuningPath, opts.scenarioPath, opts.levelRef, opts.variantId);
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
    const res = loadAndValidateContent(opts.tuningPath, opts.scenarioPath, opts.levelRef, opts.variantId);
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
    // F-44: Report enemy totals separately from allied totals (including wave-spawned enemies)
    const enemyIds = new Set(res.scenario.enemies.map((e) => e.id));
    for (const w of res.scenario.waves ?? []) {
      for (const sp of w.spawns) {
        if (res.tuning.units[sp.unit]?.team === 'enemy') {
          enemyIds.add(sp.id);
        }
      }
    }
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

  if (subcommand === 'compare') {
    interface CompareRow {
      label: string;
      variant: string;
      result: string;
      endTick: number;
      objectivePct: number;
      survivingAllies: number;
      totalAllies: number;
      allyHp: number;
      enemyHp: number;
      autoDamage: number;
      skillDamage: number;
      healing: number;
      breaks: number;
      interrupts: number;
      obstaclesDestroyed: number;
      hazardHits: number;
      commands: number;
      stateHash: string;
    }

    const summarizeEngine = (label: string, variant: string, engine: ReturnType<typeof createCombat>): CompareRow => {
      const obs = engine.observe();
      const allies = obs.units.filter((u) => u.team === 'ally');
      const enemies = obs.units.filter((u) => u.team === 'enemy');
      let autoDamage = 0;
      let skillDamage = 0;
      let healing = 0;
      let breaks = 0;
      let interrupts = 0;
      for (const a of allies) {
        const m = obs.metrics.units[a.id];
        if (!m) continue;
        autoDamage += m.autoDamage;
        skillDamage += m.skillDamage;
        healing += m.healingDone;
        breaks += m.breaksCaused;
        interrupts += m.interrupts;
      }
      const stateHash = crypto
        .createHash('sha256')
        .update(canonicalStringify(engine.getState()))
        .digest('hex')
        .slice(0, 12);
      return {
        label,
        variant,
        result: obs.result,
        endTick: obs.tick,
        objectivePct: obs.objectiveState?.progressPct ?? (obs.result === 'victory' ? 100 : 0),
        survivingAllies: allies.filter((u) => u.alive).length,
        totalAllies: allies.length,
        allyHp: allies.reduce((s, u) => s + (u.alive ? u.resources.hp : 0), 0),
        enemyHp: enemies.reduce((s, u) => s + (u.alive ? u.resources.hp : 0), 0),
        autoDamage,
        skillDamage,
        healing,
        breaks,
        interrupts,
        obstaclesDestroyed: obs.metrics.obstaclesDestroyed,
        hazardHits: obs.metrics.hazardHits ?? 0,
        commands: obs.metrics.acceptedCommands,
        stateHash,
      };
    };

    const rows: CompareRow[] = [];
    const policies =
      opts.policiesList.length > 0
        ? opts.policiesList
        : opts.scripts.length === 0
          ? ['idle', 'rush', 'spam', 'team-auto']
          : [];
    const variants = opts.variantsList.length > 0 ? opts.variantsList : [opts.variantId ?? 'default'];

    // Strictly validate --policy values BEFORE running anything (including --from-state)
    const validPolicySet = new Set<string>(VALID_BASELINE_POLICIES);
    for (const pol of policies) {
      if (!validPolicySet.has(pol)) {
        errOut(
          {
            ok: false,
            error: `Unknown compare policy "${pol}" (expected ${VALID_BASELINE_POLICIES.join('|')})`,
          },
          `Unknown compare policy "${pol}" (expected ${VALID_BASELINE_POLICIES.join('|')})`,
          opts.json
        );
        process.exit(EXIT_SYNTAX);
      }
    }

    if (opts.fromStatePath) {
      for (const scr of opts.scripts) {
        const loaded = loadSession(opts.fromStatePath);
        if (!loaded.ok) {
          errOut({ ok: false, error: loaded.message }, loaded.message, opts.json);
          process.exit(loaded.code);
        }
        let src: string;
        try {
          src = fs.readFileSync(scr.path, 'utf8');
        } catch (err) {
          errOut({ ok: false, error: String(err) }, String(err), opts.json);
          process.exit(EXIT_SESSION_FS);
        }
        const execRes = loaded.controller.exec(src);
        if (!execRes.ok) {
          errOut(execRes, `Script "${scr.label}" failed: ${execRes.error?.message ?? 'Error'}`, opts.json);
          process.exit(errorCodeToExitCode(execRes.error?.code));
        }
        if (loaded.controller.engine.getState().result === 'running') {
          const rem = loaded.controller.engine.scenario.timeLimitTicks - loaded.controller.engine.getState().tick;
          loaded.controller.engine.advance(rem);
        }
        rows.push(summarizeEngine(scr.label, 'from-state', loaded.controller.engine));
      }
      for (const pol of policies) {
        const loaded = loadSession(opts.fromStatePath);
        if (!loaded.ok) {
          errOut({ ok: false, error: loaded.message }, loaded.message, opts.json);
          process.exit(loaded.code);
        }
        runPolicyOnEngine(loaded.controller.engine, pol as BaselinePolicyName, {
          skillsDisabled: opts.disableSkills,
        });
        rows.push(summarizeEngine(pol, 'from-state', loaded.controller.engine));
      }
    } else {
      for (const vName of variants) {
        const res = loadAndValidateContent(
          opts.tuningPath,
          opts.scenarioPath,
          opts.levelRef,
          vName === 'default' ? null : vName
        );
        if (!res.ok) {
          errOut(res.payload, JSON.stringify(res.payload, null, 2), opts.json);
          process.exit(res.code);
        }
        const simOpts = { disableSkills: opts.disableSkills };

        for (const pol of policies) {
          if (pol === 'idle') {
            const eng = createCombat(res.tuning, res.scenario, simOpts);
            eng.advance(res.scenario.timeLimitTicks);
            rows.push(summarizeEngine('idle', vName, eng));
          } else if (pol === 'rush') {
            const rr = runBaselineRush(res.tuning, res.scenario, simOpts);
            const pb = runAndVerifyReplay(rr.replay);
            if (!pb.verification.ok || !pb.engine) {
              errOut(
                pb.verification,
                `Compare replay verification failed for rush (${vName}) at ${pb.verification.mismatchPath ?? ''}`,
                opts.json
              );
              process.exit(EXIT_REPLAY_MISMATCH);
            }
            rows.push(summarizeEngine('rush', vName, pb.engine));
          } else if (pol === 'spam') {
            const rr = runBaselineSpam(res.tuning, res.scenario, simOpts);
            const pb = runAndVerifyReplay(rr.replay);
            if (!pb.verification.ok || !pb.engine) {
              errOut(
                pb.verification,
                `Compare replay verification failed for spam (${vName}) at ${pb.verification.mismatchPath ?? ''}`,
                opts.json
              );
              process.exit(EXIT_REPLAY_MISMATCH);
            }
            rows.push(summarizeEngine('spam', vName, pb.engine));
          } else if (pol === 'team-auto') {
            const eng = createCombat(res.tuning, res.scenario, { ...simOpts, teamAutoMode: true });
            eng.advance(res.scenario.timeLimitTicks);
            rows.push(summarizeEngine('team-auto', vName, eng));
          }
        }

        for (const scr of opts.scripts) {
          let src: string;
          try {
            src = fs.readFileSync(scr.path, 'utf8');
          } catch (err) {
            errOut({ ok: false, error: String(err) }, String(err), opts.json);
            process.exit(EXIT_SESSION_FS);
          }
          const eng = createCombat(res.tuning, res.scenario, simOpts);
          const ctrl = new DslController(eng);
          const execRes = ctrl.exec(src);
          if (!execRes.ok) {
            errOut(execRes, `Script "${scr.label}" failed: ${execRes.error?.message ?? 'Error'}`, opts.json);
            process.exit(errorCodeToExitCode(execRes.error?.code));
          }
          if (eng.getState().result === 'running') {
            eng.advance(res.scenario.timeLimitTicks - eng.getState().tick);
          }
          rows.push(summarizeEngine(scr.label, vName, eng));
        }
      }
    }

    const headers = [
      'LABEL',
      'VARIANT',
      'RESULT',
      'TICK',
      'OBJ%',
      'SURV',
      'ALLY_HP',
      'EN_HP',
      'DMG(A/S)',
      'HEAL',
      'BRK/INT',
      'OBS/HAZ',
      'CMD',
      'HASH',
    ];
    const rowCells = rows.map((r) => [
      r.label,
      r.variant,
      r.result.toUpperCase(),
      String(r.endTick),
      `${r.objectivePct}%`,
      `${r.survivingAllies}/${r.totalAllies}`,
      String(r.allyHp),
      String(r.enemyHp),
      `${r.autoDamage}/${r.skillDamage}`,
      String(r.healing),
      `${r.breaks}/${r.interrupts}`,
      `${r.obstaclesDestroyed}/${r.hazardHits}`,
      String(r.commands),
      r.stateHash,
    ]);
    const colWidths = headers.map((h, colIdx) => {
      let maxLen = h.length;
      for (const cells of rowCells) {
        if (cells[colIdx].length > maxLen) maxLen = cells[colIdx].length;
      }
      return maxLen + 2;
    });
    const formatTableRow = (cells: string[]): string =>
      cells
        .map((val, idx) => (idx === cells.length - 1 ? val : val + ' '.repeat(Math.max(2, colWidths[idx] - val.length))))
        .join('');
    const tableLines = [
      `COMPARE (${rows.length} runs):`,
      formatTableRow(headers),
      ...rowCells.map(formatTableRow),
    ];

    out({ ok: true, runs: rows }, tableLines.join('\n'), opts.json);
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
