import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { validateScenario, validateTuning } from '../src/game/combatConfig';
import { executeDslCommand, parseScriptContent, runScript, tokenizeDslLine } from '../src/game/combatDSL';
import { formatCompact, formatFull } from '../src/game/combatObservation';
import { canonicalEquals } from '../src/game/combatReplay';
import { TacticalSimulation } from '../src/game/tacticalSim';
import { AllyId, OutputFormat, Replay, RPCResponse, Scenario, SessionFile, Tuning } from '../src/game/types';
import { runBaseline } from './combat-baselines';

const EXIT_OK = 0;
const EXIT_INTERNAL = 1;
const EXIT_BAD_INPUT = 2;
const EXIT_ASSERT = 3;
const EXIT_REPLAY = 4;
const EXIT_IO = 5;

function parseArgs(argv: string[]): { sub: string; flags: Record<string, string[]>; positionals: string[] } {
  const sub = argv[0] ?? '';
  const flags: Record<string, string[]> = {};
  const positionals: string[] = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        (flags[key] ??= []).push(next);
        i++;
      } else {
        (flags[key] ??= []).push('true');
      }
    } else {
      positionals.push(a);
    }
  }
  return { sub, flags, positionals };
}

function getFlag(flags: Record<string, string[]>, key: string): string | undefined {
  return flags[key]?.[flags[key].length - 1];
}

function readJsonFile(filePath: string): { ok: true; value: unknown } | { ok: false; code: number; error: string } {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (e) {
    return { ok: false, code: EXIT_IO, error: `E_IO: Failed to read ${filePath}: ${(e as Error).message}` };
  }
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch (e) {
    return { ok: false, code: EXIT_BAD_INPUT, error: `E_JSON: Invalid JSON in ${filePath}: ${(e as Error).message}` };
  }
}

function writeJsonAtomic(filePath: string, data: unknown): { ok: true } | { ok: false; code: number; message: string } {
  try {
    const dir = path.dirname(path.resolve(filePath));
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, filePath);
    return { ok: true };
  } catch (e) {
    return { ok: false, code: EXIT_IO, message: `E_IO: Failed to write ${filePath}: ${(e as Error).message}` };
  }
}

function exitCodeForError(code?: string | null): number {
  if (code === 'E_ASSERT') return EXIT_ASSERT;
  if (code === 'E_REPLAY') return EXIT_REPLAY;
  if (code === 'E_IO') return EXIT_IO;
  if (code === 'E_INTERNAL') return EXIT_INTERNAL;
  return EXIT_BAD_INPUT;
}

function loadConfigs(
  tuningPath: string,
  scenarioPath: string
): { ok: true; tuning: Tuning; scenario: Scenario; warnings: string[] } | { ok: false; code: number; message: string } {
  const tRaw = readJsonFile(tuningPath);
  if (!tRaw.ok) return { ok: false, code: tRaw.code, message: tRaw.error };
  const sRaw = readJsonFile(scenarioPath);
  if (!sRaw.ok) return { ok: false, code: sRaw.code, message: sRaw.error };

  const tv = validateTuning(tRaw.value);
  if (!tv.ok || !tv.value) {
    return { ok: false, code: EXIT_BAD_INPUT, message: JSON.stringify({ ok: false, errors: tv.errors }) };
  }
  const sv = validateScenario(sRaw.value, tv.value);
  if (!sv.ok || !sv.value) {
    return { ok: false, code: EXIT_BAD_INPUT, message: JSON.stringify({ ok: false, errors: sv.errors }) };
  }
  return { ok: true, tuning: tv.value, scenario: sv.value, warnings: sv.warnings };
}

function saveSession(filePath: string, sim: TacticalSimulation): { ok: true } | { ok: false; code: number; message: string } {
  const sess: SessionFile = {
    format: 'robot-rpg-session',
    version: 2,
    tuning: sim.tuning,
    scenario: sim.scenario,
    replay: sim.exportReplay(),
    snapshot: sim.getSnapshot(),
  };
  return writeJsonAtomic(filePath, sess);
}

function loadSession(filePath: string): { ok: true; sim: TacticalSimulation } | { ok: false; code: number; message: string } {
  const raw = readJsonFile(filePath);
  if (!raw.ok) return { ok: false, code: raw.code, message: raw.error };
  const sess = raw.value as Partial<SessionFile>;
  if (!sess || typeof sess !== 'object' || Array.isArray(sess) || sess.format !== 'robot-rpg-session' || sess.version !== 2) {
    return { ok: false, code: EXIT_BAD_INPUT, message: 'E_VERSION: Expected robot-rpg-session version 2' };
  }
  // F-11: Validate outer configs first and require canonical equality with replay configs
  const tv = validateTuning(sess.tuning);
  if (!tv.ok || !tv.value) return { ok: false, code: EXIT_BAD_INPUT, message: 'E_SCHEMA: Invalid embedded tuning' };
  const sv = validateScenario(sess.scenario, tv.value);
  if (!sv.ok || !sv.value) return { ok: false, code: EXIT_BAD_INPUT, message: 'E_SCHEMA: Invalid embedded scenario' };

  const rep = sess.replay as Partial<Replay> | undefined;
  if (!rep || typeof rep !== 'object' || Array.isArray(rep)) {
    return { ok: false, code: EXIT_REPLAY, message: 'E_REPLAY: Missing or invalid replay' };
  }
  if (!canonicalEquals(tv.value, rep.tuning) || !canonicalEquals(sv.value, rep.scenario)) {
    return { ok: false, code: EXIT_REPLAY, message: 'E_REPLAY: session outer config disagrees with replay config' };
  }

  const v = TacticalSimulation.verifyReplay(rep);
  if (!v.ok) {
    return { ok: false, code: EXIT_REPLAY, message: JSON.stringify({ ok: false, error: 'E_REPLAY', detail: v.firstMismatch }) };
  }

  const sim = new TacticalSimulation(tv.value, sv.value, { warnings: sv.warnings });
  const r = rep as Replay;
  for (const op of r.operations) {
    if (op.kind === 'control') {
      const res = sim.submit(op.command);
      if (!res.ok) return { ok: false, code: EXIT_REPLAY, message: 'E_REPLAY: control replay failed' };
    } else {
      const adv = sim.advance(op.ticks);
      if (!adv.ok) return { ok: false, code: EXIT_REPLAY, message: 'E_REPLAY: advance replay failed' };
    }
  }
  if (!canonicalEquals(sim.getSnapshot(), sess.snapshot)) {
    return { ok: false, code: EXIT_REPLAY, message: 'E_REPLAY: reconstructed snapshot differs from stored snapshot' };
  }
  return { ok: true, sim };
}

function formatObs(sim: TacticalSimulation, fmt: OutputFormat): string {
  const obs = sim.observe();
  if (fmt === 'json') return JSON.stringify(obs, null, 2);
  if (fmt === 'full') return formatFull(obs);
  return formatCompact(obs);
}

async function runServe(tuning: Tuning, scenario: Scenario, warnings: string[]): Promise<void> {
  const sim = new TacticalSimulation(tuning, scenario, { warnings });
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let req: { id?: number | string; method?: string; params?: Record<string, unknown> };
    try {
      req = JSON.parse(trimmed);
    } catch {
      const resp: RPCResponse = {
        id: 'unknown',
        ok: false,
        result: null,
        error: { code: 'E_JSON', message: 'Invalid JSON request', commandIndex: null, line: null, path: null },
      };
      process.stdout.write(JSON.stringify(resp) + '\n');
      continue;
    }
    if (!req || typeof req !== 'object' || Array.isArray(req)) {
      const resp: RPCResponse = {
        id: 'unknown',
        ok: false,
        result: null,
        error: { code: 'E_SCHEMA', message: 'RPC request must be a JSON object', commandIndex: null, line: null, path: null },
      };
      process.stdout.write(JSON.stringify(resp) + '\n');
      continue;
    }
    const id = req.id ?? 'unknown';
    const params = req.params && typeof req.params === 'object' && !Array.isArray(req.params) ? req.params : {};
    const rawFmt = params.format;
    if (rawFmt !== undefined && rawFmt !== 'compact' && rawFmt !== 'json' && rawFmt !== 'full') {
      process.stdout.write(
        JSON.stringify({
          id,
          ok: false,
          result: null,
          error: { code: 'E_PARSE', message: `Invalid format '${String(rawFmt)}'`, commandIndex: null, line: null, path: null },
        }) + '\n'
      );
      continue;
    }
    const fmt = ((rawFmt as string | undefined) ?? 'json') as OutputFormat;

    try {
      if (req.method === 'observe') {
        const obs = sim.observe();
        const result = fmt === 'json' ? obs : fmt === 'full' ? formatFull(obs) : formatCompact(obs);
        process.stdout.write(JSON.stringify({ id, ok: true, result, error: null }) + '\n');
      } else if (req.method === 'reset') {
        sim.reset();
        const obs = sim.observe();
        process.stdout.write(JSON.stringify({ id, ok: true, result: obs, error: null }) + '\n');
      } else if (req.method === 'exportReplay') {
        process.stdout.write(JSON.stringify({ id, ok: true, result: sim.exportReplay(), error: null }) + '\n');
      } else if (req.method === 'preview') {
        // F-03: Enforce strictly read-only preview verb before executing!
        const cmd = typeof params.command === 'string' ? params.command : '';
        const tRes = tokenizeDslLine(cmd);
        if (!tRes.ok || tRes.tokens.length === 0 || tRes.tokens[0] !== 'preview') {
          process.stdout.write(
            JSON.stringify({
              id,
              ok: false,
              result: null,
              error: {
                code: 'E_PARSE',
                message: `RPC 'preview' accepts exclusively 'preview ...' commands`,
                commandIndex: null,
                line: null,
                path: null,
              },
            }) + '\n'
          );
          continue;
        }
        const res = executeDslCommand(sim, cmd, { defaultFormat: fmt });
        if (!res.ok) {
          process.stdout.write(JSON.stringify({ id, ok: false, result: null, error: res.error }) + '\n');
        } else {
          process.stdout.write(JSON.stringify({ id, ok: true, result: res.preview ?? res.text, error: null }) + '\n');
        }
      } else if (req.method === 'execute') {
        if (!Array.isArray(params.commands) || params.commands.length === 0 || !params.commands.every((c) => typeof c === 'string')) {
          process.stdout.write(
            JSON.stringify({
              id,
              ok: false,
              result: null,
              error: {
                code: 'E_SCHEMA',
                message: `RPC 'execute' requires a non-empty string array 'commands'`,
                commandIndex: null,
                line: null,
                path: null,
              },
            }) + '\n'
          );
          continue;
        }
        const cmds = params.commands as string[];
        let failed = false;
        const outputs: unknown[] = [];
        for (let i = 0; i < cmds.length; i++) {
          const res = executeDslCommand(sim, cmds[i], { defaultFormat: fmt, commandIndex: i });
          if (!res.ok) {
            process.stdout.write(JSON.stringify({ id, ok: false, result: null, error: res.error }) + '\n');
            failed = true;
            break;
          }
          // F-17: Preserve actual inspection text, preview objects, and intermediate observations/events!
          outputs.push({
            command: res.command,
            kind: res.kind,
            executedTicks: res.executedTicks,
            triggeredStops: res.triggeredStops,
            text: res.text,
            preview: res.preview,
            events: res.observation?.events ?? [],
            observation: fmt === 'json' ? res.observation : null,
          });
        }
        if (!failed) {
          const obs = sim.observe();
          process.stdout.write(
            JSON.stringify({
              id,
              ok: true,
              result: {
                outputs,
                observation: fmt === 'json' ? obs : fmt === 'full' ? formatFull(obs) : formatCompact(obs),
              },
              error: null,
            }) + '\n'
          );
        }
      } else {
        process.stdout.write(
          JSON.stringify({
            id,
            ok: false,
            result: null,
            error: {
              code: 'E_PARSE',
              message: `Unknown method '${String(req.method)}'`,
              commandIndex: null,
              line: null,
              path: null,
            },
          }) + '\n'
        );
      }
    } catch (e) {
      process.stdout.write(
        JSON.stringify({
          id,
          ok: false,
          result: null,
          error: {
            code: 'E_INTERNAL',
            message: (e as Error).message,
            commandIndex: null,
            line: null,
            path: null,
          },
        }) + '\n'
      );
    }
  }
}

async function main(): Promise<void> {
  const { sub, flags } = parseArgs(process.argv.slice(2));
  const rawFmt = getFlag(flags, 'format');
  if (rawFmt !== undefined && rawFmt !== 'compact' && rawFmt !== 'json' && rawFmt !== 'full') {
    process.stderr.write(`E_PARSE: Invalid --format '${rawFmt}' (expected compact|json|full)\n`);
    process.exit(EXIT_BAD_INPUT);
  }
  const fmt = (rawFmt ?? 'compact') as OutputFormat;

  if (!sub || sub === 'help' || sub === '--help') {
    process.stdout.write(
      [
        'RobotRPGReborn Tactical Combat v2 CLI',
        'Subcommands:',
        '  validate --scenario <path> --tuning <path>',
        '  init --scenario <path> --tuning <path> --out <session.json>',
        '  observe --session <session.json> [--format compact|json|full]',
        '  exec --session <session.json> --command "<dsl>" [--format compact|json|full]',
        '  advance --session <session.json> --duration <dur> [--on <stops>] [--format compact|json|full]',
        '  reset --session <session.json>',
        '  run --scenario <path> --tuning <path> --script <path> [--replay <out.json>] [--format compact|json|full]',
        '  export-replay --session <session.json> --out <replay.json>',
        '  verify --replay <replay.json>',
        '  baseline --scenario <path> --tuning <path> --policy <idle|rush|spam|script> [--script <path>] [--disable-skills <id>] [--disable-all-skills] [--replay <out.json>]',
        '  serve --scenario <path> --tuning <path>',
        '',
      ].join('\n')
    );
    process.exit(EXIT_OK);
  }

  try {
    if (sub === 'validate') {
      const sPath = getFlag(flags, 'scenario');
      const tPath = getFlag(flags, 'tuning');
      if (!sPath || !tPath) {
        process.stderr.write('Missing --scenario or --tuning\n');
        process.exit(EXIT_BAD_INPUT);
      }
      const res = loadConfigs(tPath, sPath);
      if (!res.ok) {
        process.stderr.write(res.message + '\n');
        process.exit(res.code);
      }
      process.stdout.write(JSON.stringify({ ok: true, warnings: res.warnings }, null, 2) + '\n');
      process.exit(EXIT_OK);
    }

    if (sub === 'init') {
      const sPath = getFlag(flags, 'scenario');
      const tPath = getFlag(flags, 'tuning');
      const outPath = getFlag(flags, 'out');
      if (!sPath || !tPath || !outPath) {
        process.stderr.write('Missing --scenario, --tuning, or --out\n');
        process.exit(EXIT_BAD_INPUT);
      }
      const res = loadConfigs(tPath, sPath);
      if (!res.ok) {
        process.stderr.write(res.message + '\n');
        process.exit(res.code);
      }
      const sim = new TacticalSimulation(res.tuning, res.scenario, { warnings: res.warnings });
      const sv = saveSession(outPath, sim);
      if (!sv.ok) {
        process.stderr.write(sv.message + '\n');
        process.exit(sv.code);
      }
      process.stdout.write(formatObs(sim, fmt) + '\n');
      process.exit(EXIT_OK);
    }

    if (sub === 'observe') {
      const sessPath = getFlag(flags, 'session');
      if (!sessPath) {
        process.stderr.write('Missing --session\n');
        process.exit(EXIT_BAD_INPUT);
      }
      const res = loadSession(sessPath);
      if (!res.ok) {
        process.stderr.write(res.message + '\n');
        process.exit(res.code);
      }
      process.stdout.write(formatObs(res.sim, fmt) + '\n');
      process.exit(EXIT_OK);
    }

    if (sub === 'reset') {
      const sessPath = getFlag(flags, 'session');
      if (!sessPath) {
        process.stderr.write('Missing --session\n');
        process.exit(EXIT_BAD_INPUT);
      }
      const res = loadSession(sessPath);
      if (!res.ok) {
        process.stderr.write(res.message + '\n');
        process.exit(res.code);
      }
      res.sim.reset();
      const sv = saveSession(sessPath, res.sim);
      if (!sv.ok) {
        process.stderr.write(sv.message + '\n');
        process.exit(sv.code);
      }
      process.stdout.write(formatObs(res.sim, fmt) + '\n');
      process.exit(EXIT_OK);
    }

    if (sub === 'exec' || sub === 'advance') {
      const sessPath = getFlag(flags, 'session');
      if (!sessPath) {
        process.stderr.write('Missing --session\n');
        process.exit(EXIT_BAD_INPUT);
      }
      let cmd = getFlag(flags, 'command') ?? '';
      if (sub === 'advance') {
        const dur = getFlag(flags, 'duration');
        if (!dur) {
          process.stderr.write('Missing --duration\n');
          process.exit(EXIT_BAD_INPUT);
        }
        const on = getFlag(flags, 'on');
        cmd = on ? `advance ${dur} on ${on}` : `advance ${dur}`;
      }
      const res = loadSession(sessPath);
      if (!res.ok) {
        process.stderr.write(res.message + '\n');
        process.exit(res.code);
      }
      const er = executeDslCommand(res.sim, cmd, { defaultFormat: fmt });
      if (!er.ok) {
        process.stderr.write(JSON.stringify(er.error, null, 2) + '\n');
        process.exit(exitCodeForError(er.error?.code));
      }
      if (er.kind === 'export-replay' && er.exportPath && er.replay) {
        const wr = writeJsonAtomic(er.exportPath, er.replay);
        if (!wr.ok) {
          process.stderr.write(wr.message + '\n');
          process.exit(wr.code);
        }
      }
      if (er.kind !== 'observe' && er.kind !== 'inspect' && er.kind !== 'preview' && er.kind !== 'assert') {
        const sv = saveSession(sessPath, res.sim);
        if (!sv.ok) {
          process.stderr.write(sv.message + '\n');
          process.exit(sv.code);
        }
      }
      if (er.text !== null) {
        process.stdout.write(er.text + '\n');
      } else {
        process.stdout.write(formatObs(res.sim, fmt) + '\n');
      }
      process.exit(EXIT_OK);
    }

    if (sub === 'export-replay') {
      const sessPath = getFlag(flags, 'session');
      const outPath = getFlag(flags, 'out');
      if (!sessPath || !outPath) {
        process.stderr.write('Missing --session or --out\n');
        process.exit(EXIT_BAD_INPUT);
      }
      const res = loadSession(sessPath);
      if (!res.ok) {
        process.stderr.write(res.message + '\n');
        process.exit(res.code);
      }
      const wr = writeJsonAtomic(outPath, res.sim.exportReplay());
      if (!wr.ok) {
        process.stderr.write(wr.message + '\n');
        process.exit(wr.code);
      }
      process.stdout.write(JSON.stringify({ ok: true, out: outPath }) + '\n');
      process.exit(EXIT_OK);
    }

    if (sub === 'verify') {
      const replayPath = getFlag(flags, 'replay');
      if (!replayPath) {
        process.stderr.write('Missing --replay\n');
        process.exit(EXIT_BAD_INPUT);
      }
      const raw = readJsonFile(replayPath);
      if (!raw.ok) {
        process.stderr.write(raw.error + '\n');
        process.exit(raw.code);
      }
      const vr = TacticalSimulation.verifyReplay(raw.value);
      process.stdout.write(JSON.stringify(vr, null, 2) + '\n');
      process.exit(vr.ok ? EXIT_OK : EXIT_REPLAY);
    }

    if (sub === 'run') {
      const sPath = getFlag(flags, 'scenario');
      const tPath = getFlag(flags, 'tuning');
      const scriptPath = getFlag(flags, 'script');
      const replayPath = getFlag(flags, 'replay');
      if (!sPath || !tPath || !scriptPath) {
        process.stderr.write('Missing --scenario, --tuning, or --script\n');
        process.exit(EXIT_BAD_INPUT);
      }
      const cfg = loadConfigs(tPath, sPath);
      if (!cfg.ok) {
        process.stderr.write(cfg.message + '\n');
        process.exit(cfg.code);
      }
      let content: string;
      try {
        content = fs.readFileSync(scriptPath, 'utf8');
      } catch (e) {
        process.stderr.write(`E_IO: ${(e as Error).message}\n`);
        process.exit(EXIT_IO);
      }
      const parsed = parseScriptContent(content, scriptPath.endsWith('.json'));
      if (!parsed.ok) {
        process.stderr.write(JSON.stringify(parsed.error, null, 2) + '\n');
        process.exit(EXIT_BAD_INPUT);
      }
      const sim = new TacticalSimulation(cfg.tuning, cfg.scenario, { warnings: cfg.warnings });
      const rr = runScript(sim, parsed.lines, { defaultFormat: fmt });
      for (const r of rr.results) {
        if (r.kind === 'export-replay' && r.exportPath && r.replay) {
          const wr = writeJsonAtomic(r.exportPath, r.replay);
          if (!wr.ok) {
            process.stderr.write(wr.message + '\n');
            process.exit(wr.code);
          }
        }
      }
      if (replayPath) {
        const wr = writeJsonAtomic(replayPath, sim.exportReplay());
        if (!wr.ok) {
          process.stderr.write(wr.message + '\n');
          process.exit(wr.code);
        }
      }
      if (!rr.ok) {
        process.stderr.write(JSON.stringify(rr.error, null, 2) + '\n');
        process.exit(exitCodeForError(rr.error?.code));
      }
      if (fmt === 'json') {
        process.stdout.write(
          JSON.stringify(
            {
              ok: true,
              completed: rr.completed,
              outputs: rr.outputs,
              snapshot: sim.getSnapshot(),
            },
            null,
            2
          ) + '\n'
        );
      } else {
        if (rr.outputs.length > 0) {
          process.stdout.write(rr.outputs.join('\n---\n') + '\n');
        } else {
          process.stdout.write(formatObs(sim, fmt) + '\n');
        }
      }
      process.exit(EXIT_OK);
    }

    if (sub === 'baseline') {
      const sPath = getFlag(flags, 'scenario');
      const tPath = getFlag(flags, 'tuning');
      const policy = getFlag(flags, 'policy') as 'idle' | 'rush' | 'spam' | 'script' | undefined;
      if (!sPath || !tPath || !policy || !['idle', 'rush', 'spam', 'script'].includes(policy)) {
        process.stderr.write('Missing or invalid --scenario, --tuning, or --policy\n');
        process.exit(EXIT_BAD_INPUT);
      }
      const cfg = loadConfigs(tPath, sPath);
      if (!cfg.ok) {
        process.stderr.write(cfg.message + '\n');
        process.exit(cfg.code);
      }
      const disabledSkills: AllyId[] = [];
      if (flags['disable-all-skills']) {
        disabledSkills.push('ally_ren', 'ally_kurumi', 'ally_manami', 'ally_simone');
      } else if (flags['disable-skills']) {
        for (const v of flags['disable-skills']) {
          if (['ally_ren', 'ally_kurumi', 'ally_manami', 'ally_simone'].includes(v)) {
            disabledSkills.push(v as AllyId);
          } else {
            process.stderr.write(`E_ACTOR: Invalid ally id '${v}' in --disable-skills\n`);
            process.exit(EXIT_BAD_INPUT);
          }
        }
      }
      let scriptContent: string | undefined;
      let scriptIsJson = false;
      const scriptPath = getFlag(flags, 'script');
      if (policy === 'script') {
        if (!scriptPath) {
          process.stderr.write('Missing --script for --policy script\n');
          process.exit(EXIT_BAD_INPUT);
        }
        try {
          scriptContent = fs.readFileSync(scriptPath, 'utf8');
          scriptIsJson = scriptPath.endsWith('.json');
        } catch (e) {
          process.stderr.write(`E_IO: ${(e as Error).message}\n`);
          process.exit(EXIT_IO);
        }
      }
      const br = runBaseline(cfg.tuning, cfg.scenario, policy, {
        scriptContent,
        scriptIsJson,
        disabledSkills,
      });
      const replayPath = getFlag(flags, 'replay');
      if (replayPath) {
        const wr = writeJsonAtomic(replayPath, br.sim.exportReplay());
        if (!wr.ok) {
          process.stderr.write(wr.message + '\n');
          process.exit(wr.code);
        }
      }
      if (!br.ok) {
        process.stderr.write(JSON.stringify({ ok: false, error: br.commandError ?? br.error, report: br.report }, null, 2) + '\n');
        process.exit(exitCodeForError(br.commandError?.code));
      }
      process.stdout.write(JSON.stringify(br.report, null, 2) + '\n');
      process.exit(EXIT_OK);
    }

    if (sub === 'serve') {
      const sPath = getFlag(flags, 'scenario');
      const tPath = getFlag(flags, 'tuning');
      if (!sPath || !tPath) {
        process.stderr.write('Missing --scenario or --tuning\n');
        process.exit(EXIT_BAD_INPUT);
      }
      const cfg = loadConfigs(tPath, sPath);
      if (!cfg.ok) {
        process.stderr.write(cfg.message + '\n');
        process.exit(cfg.code);
      }
      await runServe(cfg.tuning, cfg.scenario, cfg.warnings);
      process.exit(EXIT_OK);
    }

    process.stderr.write(`Unknown subcommand '${sub}'\n`);
    process.exit(EXIT_BAD_INPUT);
  } catch (e) {
    process.stderr.write(`E_INTERNAL: ${(e as Error).message}\n`);
    process.exit(EXIT_INTERNAL);
  }
}

main();
