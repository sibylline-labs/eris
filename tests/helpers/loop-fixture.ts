/**
 * The world `eris loop` runs in, for the loop tests: a loopback `Bun.serve` standing in for the
 * gateway (the policy and settings routes, the `/v1/linear` claim, release, comment, transition and
 * issue routes, and the yak lookup), a sandbox HOME holding the login, and a fake `claude` executable
 * on PATH that keeps real job directories under `$HOME/.claude/jobs/<id>/state.json` and answers
 * `--bg`, `stop` and `agents --json` from them.
 *
 * The default PATH strips any host directory containing a real `rex` binary (preserving shared tools
 * like `bun`, `git`, `sh`, `bash`, `zsh` via symlinks) so the suite stays hermetic on machines with
 * Rex installed. Tests that exercise Rex call `w.installRex(...)`, which installs a stateful fake
 * `rex` executable in `w.dir/bin/rex`.
 *
 * Everything lives under the gitignored `data/scratch/` (never the system temp dir). The gateway keeps
 * one claim per issue as the real one does, records every request, and lets a test refuse any route.
 * The fake records each `claude` call's argv in `calls.log` (fields `\x1f`, records `\x1e`), and each
 * call's env markers (plus any name listed in `FAKE_CLAUDE_ENV_KEYS`) in `calls.log.env`. The bearer
 * is assembled at runtime so no literal trips a secret scanner.
 */

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { computeGatesBundleSha, type GatesOrgBundle, type GatesSettings } from "eris/gates-contract";
import { LOOP_DEFAULTS } from "../../plugins/index";
import type { LoopDefaults } from "../../plugins/loop";
import { loopHandler, type LoopDeps } from "../../plugins/loop/handlers";
import { CliExit } from "../../src/cli/ts-verb";
import { ERIS } from "./blackbox";
import { bootstrapRepo } from "./bootstrap-repo";

export const REPO = resolve(import.meta.dir, "..", "..");
export const ORG = "01HZX3K5Q8W2N4R6T8V0Y2B4D6";
export const LOGIN = ["sib", ORG, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const V1 = "linear-contract/v1";

export const LOOP_BODY = "# One shot\n\nRun the issue to a ready PR.\n";
export const BUNDLE: GatesOrgBundle = {
  active: "business-as-usual",
  postures: { "business-as-usual": { name: "Business as usual", bullets: ["The default."], policy: { profile_default: "deep" } } },
  profiles: { deep: ["premise-gate", "final-gates"] },
  loops: { "one-shot": LOOP_BODY, fixer: "# Fixer\n\nFix it.\n" },
} as GatesOrgBundle;
export const SETTINGS: GatesSettings = { staleness: "soft", ci: { check_profile_in_ci: "on", untracked_prs: "block", bot_allowlist: [] } };

/** A claim the fake gateway holds: its id is the holder's guard and never leaves the server. */
export interface HeldClaim {
  claimId: string;
  loop: string;
  runtime: string;
  session_id: string | null;
  agent_session_id: string | null;
}

export interface Issue {
  state: { name: string; type: string };
  parent?: string;
  /** The id of the project the issue is in. */
  project?: string;
  /** The URLs attached to the issue, as the tracker links its pull requests. */
  links?: string[];
}

export interface Seen {
  method: string;
  path: string;
  body: unknown;
  auth: string | null;
}

export interface FakeRexConfig {
  endpoint: string;
  version: string;
  cliVersion: string;
  whoamiRc: number;
  whoamiErr: string;
  doFail: boolean;
  blockCallFail: boolean;
  blockCloseFail?: boolean;
  /** When true, `session.create` / `session.new_window` actually executes the block's `command` in `cwd`. */
  runCommand: boolean;
  /** Extra env simulating variables inherited from the Rex server's own process when `runCommand` is true. */
  serverEnv?: Record<string, string>;
  /** The labels of the Rex apps attached to this server; the first runs on this machine. Unset: one app, which takes any selection. */
  apps?: string[];
  /** The Rex hosts `rex hosts list` names, by label; a call with `-S <label>` runs a session's command there. */
  hosts?: Record<string, FakeRexHost>;
}

/** Another machine's Rex server, as the fake answers for it. */
export interface FakeRexHost {
  status: "reachable" | "down" | "not reachable from here";
  detail?: string;
  version: string;
  /** The env a command on that machine starts with: its own HOME, PATH and fake state. */
  env: Record<string, string>;
  /** Paths that machine does not have: both share this disk, so an argument naming one is sent on as an absent path. */
  hides?: string[];
  /** What a command with an argument holding this printed is dropped, as a connection lost before the read does. */
  loseOutputOf?: string;
}

export interface FakeRexBlock {
  session_id: string;
  window_id: string;
  window_label: string;
  block_id: string;
  options: Record<string, unknown>;
  last_exit: { exit_code: number } | null;
  program: string | null;
  closed: boolean;
  sent: string[];
  keys: string[];
  commandExitCode?: number | null;
}

export interface FakeRexState {
  nextId: number;
  sessions: Array<{ session_id: string; label: string }>;
  blocks: Record<string, FakeRexBlock>;
  idempotency: Record<string, unknown>;
  focused: Array<{ session_id: string; block_id: string }>;
  selected: Array<{ session_id: string; window_id: string | null; app?: string }>;
}

export interface FakeRexCall {
  args: string[];
  stdin: string;
}

export interface FakeRex {
  readonly endpoint: string;
  calls(): FakeRexCall[];
  state(): FakeRexState;
  setConfig(patch: Partial<FakeRexConfig>): void;
  setBlock(blockId: string, patch: Partial<Pick<FakeRexBlock, "last_exit" | "program" | "closed">>): void;
}

const problem = (status: number, code: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  Response.json({ type: "about:blank", status, code, ...extra }, { status, headers: { "content-type": "application/problem+json", ...headers } });

/** The fake `claude`: a bun script, so its job files are real JSON. */
const FAKE_CLAUDE = `#!/usr/bin/env -S bun --no-env-file --config=/dev/null
const { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const args = process.argv.slice(2);
const home = process.env.HOME;
const jobs = join(home, ".claude", "jobs");
appendFileSync(process.env.FAKE_CLAUDE_LOG, args.join("\\x1f") + "\\x1e");
const extraKeys = (process.env.FAKE_CLAUDE_ENV_KEYS ?? "").split(",").filter((k) => k !== "");
appendFileSync(process.env.FAKE_CLAUDE_LOG + ".env", JSON.stringify({ cwd: process.cwd(), CLAUDECODE: process.env.CLAUDECODE ?? null, CLAUDE_CODE_ENTRYPOINT: process.env.CLAUDE_CODE_ENTRYPOINT ?? null, ERIS_YAKS_TOKEN: process.env.ERIS_YAKS_TOKEN ?? null, ...Object.fromEntries(extraKeys.map((k) => [k, process.env[k] ?? null])) }) + "\\n");
const flag = (n) => { const i = args.indexOf(n); return i < 0 ? undefined : args[i + 1]; };
if (args[0] === "--bg") {
  if (process.env.FAKE_CLAUDE_FAIL) { process.stderr.write("claude: the daemon is down\\n"); process.exit(1); }
  // One directory per number, so launches that race never share an id.
  let n = 1;
  for (;; n++) try { mkdirSync(join(process.env.FAKE_CLAUDE_DIR, "claude-" + n)); break; } catch (e) { if (e.code !== "EEXIST") throw e; }
  const id = "job" + String(n).padStart(5, "0");
  const resume = flag("--resume");
  let name = flag("--name");
  if (resume !== undefined) for (const j of readdirSync(jobs)) { const s = JSON.parse(readFileSync(join(jobs, j, "state.json"), "utf8")); if (s.sessionId === resume) name = s.name; }
  mkdirSync(join(jobs, id), { recursive: true });
  writeFileSync(join(jobs, id, "state.json"), JSON.stringify({ state: "working", name, sessionId: "sess-" + id, cwd: process.cwd() }));
  process.stdout.write("backgrounded \\u00b7 " + id + " \\u00b7 " + name + "\\n");
} else if (args[0] === "stop") {
  const f = join(jobs, args[1], "state.json");
  const s = JSON.parse(readFileSync(f, "utf8"));
  writeFileSync(f, JSON.stringify({ ...s, state: "stopped" }));
} else if (args[0] === "agents") {
  if (process.env.FAKE_CLAUDE_AGENTS_FAIL) process.exit(1);
  const rows = existsSync(jobs) ? readdirSync(jobs).map((id) => { const s = JSON.parse(readFileSync(join(jobs, id, "state.json"), "utf8")); return { id, name: s.name, state: s.state, kind: "background", cwd: s.cwd, sessionId: s.sessionId, ...(s.status !== undefined ? { status: s.status } : {}) }; }) : [];
  process.stdout.write(JSON.stringify(rows));
}
`;

/** Stateful fake `rex` executable implementing the Rex 1.0.2 control surface used by `plugins/loop/rex.ts`. */
const FAKE_REX = `#!/usr/bin/env -S bun --no-env-file --config=/dev/null
const { spawnSync } = require("node:child_process");
const { appendFileSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } = require("node:fs");
const cfgPath = process.env.FAKE_REX_CONFIG;
const statePath = process.env.FAKE_REX_STATE;
const logPath = process.env.FAKE_REX_LOG;
const rawArgs = process.argv.slice(2);
const stdin = readFileSync(0, "utf8");
appendFileSync(logPath, JSON.stringify({ args: rawArgs, stdin }) + "\\n");
const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
// Calls that overlap take turns on the state file, except while a session's command runs.
const lock = statePath + ".lock";
let held = false;
const hold = () => { while (!held) try { mkdirSync(lock); held = true; } catch (e) { if (e.code !== "EEXIST") throw e; Bun.sleepSync(2); } };
const release = () => { if (held) rmdirSync(lock); held = false; };
process.on("exit", release);
hold();
const state = JSON.parse(readFileSync(statePath, "utf8"));
const save = () => writeFileSync(statePath, JSON.stringify(state));
const unheld = (run) => {
  save();
  release();
  const r = run();
  hold();
  Object.assign(state, JSON.parse(readFileSync(statePath, "utf8")));
  return r;
};

// Strip global options (-S <server>, --autostart=false, --autostart)
const args = [];
let serverArg = null;
let clientArg = null;
for (let i = 0; i < rawArgs.length; i++) {
  const a = rawArgs[i];
  if (a === "-S" || a === "--server") { serverArg = rawArgs[++i]; continue; }
  if (a.startsWith("--autostart")) continue;
  if (a.startsWith("--client=")) { clientArg = a.slice("--client=".length); continue; }
  args.push(a);
}

const flagOf = (arr, name) => { const i = arr.indexOf(name); return i < 0 ? undefined : arr[i + 1]; };
const nextUuid = (prefix) => {
  state.nextId += 1;
  return prefix + ":00000000-0000-0000-0000-" + String(state.nextId).padStart(12, "0");
};

const runBlockCommand = (block, sid) => {
  if (!cfg.runCommand && cfg.hosts?.[serverArg] === undefined) return;
  const cmd = block.options?.command;
  if (!Array.isArray(cmd) || cmd.length === 0) return;
  const remote = cfg.hosts?.[serverArg];
  if (remote !== undefined) {
    const seen = cmd.map((a) => ((remote.hides ?? []).includes(a) ? a + ".absent" : a));
    const ran = unheld(() => spawnSync(seen[0], seen.slice(1), { cwd: remote.env.HOME, env: remote.env, encoding: "utf8" }));
    const lost = remote.loseOutputOf !== undefined && cmd.some((a) => a.includes(remote.loseOutputOf));
    Object.assign(state.blocks[block.block_id], { commandExitCode: ran.status, output: lost ? "" : ran.stdout });
    return;
  }
  const res = unheld(() => spawnSync(cmd[0], cmd.slice(1), {
    cwd: typeof block.options?.cwd === "string" ? block.options.cwd : process.cwd(),
    env: { PATH: process.env.PATH, HOME: process.env.HOME, REX_SESSION: sid, TERM: "xterm-256color", ...(cfg.serverEnv ?? {}) },
    encoding: "utf8",
  }));
  state.blocks[block.block_id].commandExitCode = res.status;
};

if (args[0] === "version") {
  process.stdout.write(cfg.cliVersion + "\\n");
  process.exit(0);
}
if (args[0] === "hosts" && args[1] === "list") {
  const hosts = Object.keys(cfg.hosts ?? {}).map((label) => ({ host: { id: "host:" + label, label, endpoints: ["http://" + label + ":7297"] }, from: "home", held: false }));
  process.stdout.write(JSON.stringify({ home: { label: "", endpoint: cfg.endpoint, this_machine: true, reached: true }, hosts, warnings: [] }) + "\\n");
  process.exit(0);
}
if (args[0] === "hosts" && args[1] === "check") {
  const h = cfg.hosts?.[args[2]];
  if (h === undefined) {
    process.stderr.write('Error: no host has that label: "' + args[2] + '"\\n');
    process.exit(1);
  }
  process.stdout.write(JSON.stringify({ hosts: [{ label: args[2], id: "host:" + args[2], status: h.status, ...(h.detail !== undefined ? { detail: h.detail } : {}), attempts: [] }] }) + "\\n");
  process.exit(0);
}
if (args[0] === "whoami" && cfg.hosts?.[serverArg] !== undefined) {
  process.stdout.write(JSON.stringify({ endpoint: "http://" + serverArg + ":7297", rex_version: cfg.hosts[serverArg].version }) + "\\n");
  process.exit(0);
}
if (args[0] === "client" && args[1] === "ls") {
  const clients = (cfg.apps ?? []).map((label, i) => ({ client_id: "client:" + i, info: { kind: "app", label }, principal: { kind: i === 0 ? "peer" : "tailscale" }, connection_state: "connected" }));
  process.stdout.write(JSON.stringify({ clients: [...clients, { client_id: "client:cli", info: { kind: "cli" }, principal: { kind: "peer" }, connection_state: "connected" }] }) + "\\n");
  process.exit(0);
}
if (args[0] === "wait") {
  process.exit(state.blocks[args[1]]?.commandExitCode ?? 3);
}
if (args[0] === "capture") {
  process.stdout.write((state.blocks[flagOf(args, "-b")]?.output ?? "") + "\\n");
  process.exit(0);
}
if (args[0] === "kill") {
  state.sessions = state.sessions.filter((x) => x.session_id !== args[1]);
  save();
  process.exit(0);
}
if (args[0] === "whoami") {
  if (cfg.whoamiRc !== 0) {
    process.stderr.write(cfg.whoamiErr + "\\n");
    process.exit(cfg.whoamiRc);
  }
  const reply = { endpoint: cfg.endpoint, ...(cfg.version !== "" ? { rex_version: cfg.version } : {}) };
  process.stdout.write(JSON.stringify(reply) + "\\n");
  process.exit(0);
}
if (cfg.whoamiRc !== 0 && args[0] !== "block") {
  process.stderr.write(cfg.whoamiErr + "\\n");
  process.exit(cfg.whoamiRc);
}
if (args[0] === "session" && args[1] === "ls") {
  process.stdout.write(JSON.stringify({ sessions: state.sessions }) + "\\n");
  process.exit(0);
}
if (args[0] === "api" && args[1] === "call") {
  const method = args[2];
  const payload = JSON.parse(args[3] === "-" ? stdin : args[3]);
  const key = payload.idempotency_key ? method + ":" + payload.idempotency_key : null;
  if (key && Object.hasOwn(state.idempotency, key)) {
    process.stdout.write(JSON.stringify(state.idempotency[key]) + "\\n");
    process.exit(0);
  }
  if (method === "session.create") {
    const sid = nextUuid("session");
    state.sessions.push({ session_id: sid, label: payload.label ?? "" });
    const initial_windows = [];
    for (const w of payload.initial_windows ?? []) {
      const wid = nextUuid("window");
      const bid = nextUuid("block");
      const block = { session_id: sid, window_id: wid, window_label: w.window_label ?? "", block_id: bid, options: w.layout?.block?.options ?? {}, last_exit: null, program: null, closed: false, sent: [], keys: [] };
      state.blocks[bid] = block;
      runBlockCommand(block, sid);
      initial_windows.push({ window_id: wid, block_ids: [bid], revision: 1 });
    }
    const resp = { session_id: sid, initial_windows };
    if (key) state.idempotency[key] = resp;
    save();
    process.stdout.write(JSON.stringify(resp) + "\\n");
    process.exit(0);
  }
  if (method === "session.new_window") {
    const sid = payload.session_id;
    if (!state.sessions.some((s) => s.session_id === sid)) {
      process.stderr.write("Error: session_not_found\\n");
      process.exit(3);
    }
    const wid = nextUuid("window");
    const bid = nextUuid("block");
    const block = { session_id: sid, window_id: wid, window_label: payload.window_label ?? "", block_id: bid, options: payload.layout?.block?.options ?? {}, last_exit: null, program: null, closed: false, sent: [], keys: [] };
    state.blocks[bid] = block;
    runBlockCommand(block, sid);
    const resp = { window_id: wid, block_ids: [bid], revision: 2 };
    if (key) state.idempotency[key] = resp;
    save();
    process.stdout.write(JSON.stringify(resp) + "\\n");
    process.exit(0);
  }
}
if (args[0] === "block" && args[1] === "call") {
  if (cfg.blockCallFail) {
    process.stderr.write("Error: server unavailable\\n");
    process.exit(4);
  }
  const bid = flagOf(args, "-b");
  const method = args[args.length - 1];
  const block = state.blocks[bid];
  if (!block || block.closed) {
    process.stderr.write('Error: block target "' + bid + '" not found\\n');
    process.exit(3);
  }
  if (method === "process") {
    process.stdout.write(JSON.stringify({ last_exit: block.last_exit }) + "\\n");
    process.exit(0);
  }
  if (method === "program_status") {
    const records = block.program !== null ? [{ state: block.program, updated_at: "2026-11-17T12:00:00Z" }] : [];
    process.stdout.write(JSON.stringify({ records }) + "\\n");
    process.exit(0);
  }
}
if (args[0] === "send") {
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === "-b" || a === "--block" || a === "-s" || a === "--session" || a === "-w" || a === "--window") {
      i++;
      continue;
    }
    if (a.startsWith("-")) {
      process.stderr.write("Error: unknown flag: " + a.split("=")[0] + "\\n");
      process.exit(2);
    }
  }
  const bid = flagOf(args, "-b");
  const block = state.blocks[bid];
  if (!block || block.closed) {
    process.stderr.write('Error: block target "' + bid + '" not found\\n');
    process.exit(3);
  }
  block.sent.push(stdin);
  save();
  process.exit(0);
}
if (args[0] === "send-key") {
  const bid = flagOf(args, "-b");
  const block = state.blocks[bid];
  if (!block || block.closed) {
    process.stderr.write('Error: block target "' + bid + '" not found\\n');
    process.exit(3);
  }
  block.keys.push(args[args.length - 1]);
  save();
  process.exit(0);
}
if (args[0] === "block" && args[1] === "close") {
  if (cfg.blockCloseFail) {
    process.stderr.write("Error: close refused\\n");
    process.exit(4);
  }
  const bid = args[args.length - 1];
  const block = state.blocks[bid];
  if (!block || block.closed) {
    process.stderr.write('Error: block target "' + bid + '" not found\\n');
    process.exit(3);
  }
  block.closed = true;
  save();
  process.exit(0);
}
if (args[0] === "focus") {
  const bid = args[1];
  const sid = flagOf(args, "-s");
  const block = state.blocks[bid];
  if (!block || block.closed || block.session_id !== sid) {
    process.stderr.write('Error: block target "' + bid + '" not found\\n');
    process.exit(3);
  }
  state.focused.push({ session_id: sid, block_id: bid });
  save();
  process.exit(0);
}
if (args[0] === "do" && args[1] === "session.select") {
  if (cfg.doFail) {
    process.stderr.write("Error: no app client offers session.select\\n");
    process.exit(1);
  }
  if (clientArg !== null ? !(cfg.apps ?? []).includes(clientArg) : (cfg.apps ?? []).length > 1) {
    process.stderr.write(clientArg !== null ? 'Error: client target "' + clientArg + '" not found\\n' : "Error: client target default is ambiguous: multiple app clients are connected\\n");
    process.exit(3);
  }
  const sidArg = args.find((a) => a.startsWith("session_id="))?.slice("session_id=".length) ?? "";
  const widArg = args.find((a) => a.startsWith("window_id="))?.slice("window_id=".length) ?? null;
  if (!state.sessions.some((s) => s.session_id === sidArg)) {
    process.stderr.write("Error: SessionNotFoundOnServerError\\n");
    process.exit(1);
  }
  state.selected.push({ session_id: sidArg, window_id: widArg, ...(clientArg !== null ? { app: clientArg } : {}) });
  save();
  process.exit(0);
}
process.stderr.write("fake rex: unexpected args " + JSON.stringify(rawArgs) + "\\n");
process.exit(2);
`;

const ESSENTIAL_TOOLS = ["bun", "git", "sh", "bash", "zsh"] as const;

/** Build a hermetic PATH that drops any host directory holding a real `rex` binary while keeping essential tools reachable. */
function pathWithoutHostRex(dir: string, bin: string): string {
  const kept: string[] = [bin];
  const shims = join(dir, "host-tools");
  let madeShims = false;
  for (const seg of (process.env.PATH ?? "").split(":")) {
    if (seg === "") continue;
    if (existsSync(join(seg, "rex"))) {
      for (const tool of ESSENTIAL_TOOLS) {
        const src = join(seg, tool);
        if (!existsSync(src)) continue;
        if (!madeShims) {
          mkdirSync(shims, { recursive: true });
          madeShims = true;
        }
        const dst = join(shims, tool);
        if (!existsSync(dst)) symlinkSync(src, dst);
      }
      continue;
    }
    kept.push(seg);
  }
  if (madeShims) kept.push(shims);
  return kept.join(":");
}

export interface OtherHost {
  readonly home: string;
  readonly env: Record<string, string>;
  /** That machine's own Rex server. */
  readonly rex: FakeRex;
  set(patch: Partial<FakeRexHost>): void;
}

export interface LoopWorld {
  readonly home: string;
  readonly dir: string;
  readonly repo: string;
  readonly env: Record<string, string | undefined>;
  readonly seen: Seen[];
  readonly claims: Map<string, HeldClaim>;
  readonly issues: Map<string, Issue>;
  /** Answer a route with this instead of the fake's own reply (`"POST /v1/linear/issues/ABC-7/claim"`). */
  readonly refuse: Map<string, () => Response>;
  /** The org's live policy, as the gateway serves it; `setBundle` changes it and its sha. */
  bundle: GatesOrgBundle;
  liveSha: string;
  setBundle(b: GatesOrgBundle): Promise<void>;
  /** Install a stateful fake `rex` on PATH in this world. */
  installRex(opts?: Partial<FakeRexConfig>): FakeRex;
  /**
   * Another machine this one reaches as the Rex host `label`: its own HOME with its own login to the same
   * gateway, its own fake Rex server, the real eris CLI on its PATH, and the fake `claude`.
   */
  installHost(rex: FakeRex, label: string): OtherHost;
  /** Every `claude` call's argv, in order. */
  calls(): string[][];
  /** Each `claude` call's working directory and the session markers and bearer its env carried. */
  childEnvs(): Array<Record<string, string | null>>;
  /** A job's state file, as the fake keeps it. */
  job(id: string): Record<string, unknown>;
  setJob(id: string, patch: Record<string, unknown>): void;
  close(): void;
}

/** Install the fake `rex` in `bin`, its config, state and call log in `dir`, and name them in `env`. */
function fakeRex(dir: string, bin: string, env: Record<string, string | undefined>, opts: Partial<FakeRexConfig>): FakeRex {
  const cfgPath = join(dir, "rex-config.json");
  const statePath = join(dir, "rex-state.json");
  const rexLog = join(dir, "rex-calls.jsonl");
  const endpoint = opts.endpoint ?? `unix://${join(dir, "rex.sock")}`;
  const cfg: FakeRexConfig = {
    endpoint,
    version: opts.version ?? "1.0.2-preview.2",
    cliVersion: opts.cliVersion ?? "rex 1.0.2-preview.2",
    whoamiRc: opts.whoamiRc ?? 0,
    whoamiErr: opts.whoamiErr ?? "Error: no Rex server is running, and autostart is disabled",
    doFail: opts.doFail ?? false,
    blockCallFail: opts.blockCallFail ?? false,
    runCommand: opts.runCommand ?? false,
    ...(opts.serverEnv !== undefined ? { serverEnv: opts.serverEnv } : {}),
    ...(opts.apps !== undefined ? { apps: opts.apps } : {}),
  };
  const initial: FakeRexState = { nextId: 0, sessions: [], blocks: {}, idempotency: {}, focused: [], selected: [] };
  writeFileSync(cfgPath, JSON.stringify(cfg));
  writeFileSync(statePath, JSON.stringify(initial));
  writeFileSync(rexLog, "");
  writeFileSync(join(bin, "rex"), FAKE_REX, { mode: 0o755 });
  chmodSync(join(bin, "rex"), 0o755);
  env.FAKE_REX_CONFIG = cfgPath;
  env.FAKE_REX_STATE = statePath;
  env.FAKE_REX_LOG = rexLog;
  return {
    endpoint,
    calls: () =>
      readFileSync(rexLog, "utf8")
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l) as FakeRexCall),
    state: () => JSON.parse(readFileSync(statePath, "utf8")) as FakeRexState,
    setConfig: (patch) => {
      const cur = JSON.parse(readFileSync(cfgPath, "utf8")) as FakeRexConfig;
      writeFileSync(cfgPath, JSON.stringify({ ...cur, ...patch }));
    },
    setBlock: (blockId, patch) => {
      const cur = JSON.parse(readFileSync(statePath, "utf8")) as FakeRexState;
      const b = cur.blocks[blockId];
      if (b === undefined) throw new Error(`fake rex: unknown block ${blockId}`);
      cur.blocks[blockId] = { ...b, ...patch };
      writeFileSync(statePath, JSON.stringify(cur));
    },
  };
}

let server: ReturnType<typeof Bun.serve> | null = null;
let current: LoopWorld | null = null;

/** A fresh world: a new HOME, gateway state, fake claude and a target repo directory. */
export async function loopWorld(): Promise<LoopWorld> {
  mkdirSync(join(REPO, "data", "scratch"), { recursive: true });
  const dir = realpathSync(mkdtempSync(join(REPO, "data", "scratch", "loop-")));
  const home = join(dir, "home");
  const bin = join(dir, "bin");
  const repo = join(dir, "repo");
  for (const d of [home, bin, repo, join(home, ".eris")]) mkdirSync(d, { recursive: true, mode: 0o700 });
  bootstrapRepo(repo);
  // The real level would let this machine's own load decide a placement test.
  writeFileSync(join(bin, "sysctl"), "#!/bin/sh\necho 1\n", { mode: 0o755 });
  writeFileSync(join(bin, "claude"), FAKE_CLAUDE, { mode: 0o755 });
  chmodSync(join(bin, "claude"), 0o755);
  const seen: Seen[] = [];
  const claims = new Map<string, HeldClaim>();
  const issues = new Map<string, Issue>();
  const refuse = new Map<string, () => Response>();
  const log = join(dir, "calls.log");
  writeFileSync(log, "");
  writeFileSync(`${log}.env`, "");
  const env: Record<string, string | undefined> = { PATH: pathWithoutHostRex(dir, bin), HOME: home, FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_DIR: dir };
  const hosts: Record<string, FakeRexHost> = {};
  const world: LoopWorld = {
    home,
    dir,
    repo,
    env,
    seen,
    claims,
    issues,
    refuse,
    bundle: BUNDLE,
    liveSha: await computeGatesBundleSha(BUNDLE, SETTINGS),
    setBundle: async (b) => {
      world.bundle = b;
      world.liveSha = await computeGatesBundleSha(b, SETTINGS);
    },
    installRex: (opts = {}) => fakeRex(dir, bin, env, opts),
    installHost: (rex, label) => {
      const there = join(dir, `host-${label}`);
      const theirBin = join(there, "bin");
      const theirHome = join(there, "home");
      for (const d of [theirBin, join(theirHome, ".eris")]) mkdirSync(d, { recursive: true, mode: 0o700 });
      writeFileSync(join(theirHome, ".eris", "yaks.json"), readFileSync(join(home, ".eris", "yaks.json")), { mode: 0o600 });
      writeFileSync(join(theirBin, "eris"), `#!/bin/sh\nexec '${ERIS}' "$@"\n`, { mode: 0o755 });
      const theirEnv: Record<string, string> = { PATH: `${theirBin}:${env.PATH}`, HOME: theirHome, FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_DIR: dir };
      const theirs = fakeRex(there, theirBin, theirEnv, { endpoint: `unix://${join(there, "rex.sock")}` });
      let host: FakeRexHost = { status: "reachable", version: "1.0.1", env: theirEnv };
      const set = (patch: Partial<FakeRexHost>): void => {
        host = { ...host, ...patch };
        hosts[label] = host;
        rex.setConfig({ hosts });
      };
      set({});
      return { home: theirHome, env: theirEnv, rex: theirs, set };
    },
    childEnvs: () =>
      readFileSync(`${log}.env`, "utf8")
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l) as Record<string, string | null>),
    calls: () =>
      readFileSync(log, "utf8")
        .split("\x1e")
        .filter((r) => r !== "")
        .map((r) => r.split("\x1f")),
    job: (id) => JSON.parse(readFileSync(join(home, ".claude", "jobs", id, "state.json"), "utf8")) as Record<string, unknown>,
    setJob: (id, patch) => {
      const f = join(home, ".claude", "jobs", id, "state.json");
      writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), ...patch }));
    },
    close: () => rmSync(dir, { recursive: true, force: true }),
  };
  current = world;
  server ??= Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => answer(req) });
  writeFileSync(join(home, ".eris", "yaks.json"), JSON.stringify({ url: `http://127.0.0.1:${server.port}`, token: LOGIN }), { mode: 0o600 });
  return world;
}

export function stopServer(): void {
  server?.stop(true);
  server = null;
}

const issueNode = (w: LoopWorld, key: string) => {
  const i = w.issues.get(key)!;
  const parent = i.parent !== undefined ? { identifier: i.parent, state: w.issues.get(i.parent)?.state ?? { name: "Todo", type: "unstarted" } } : null;
  const attachments = { nodes: (i.links ?? []).map((url) => ({ url })), pageInfo: { hasNextPage: false, endCursor: null } };
  return { identifier: key, state: i.state, parent, project: i.project !== undefined ? { id: i.project, name: i.project } : null, attachments };
};

/** `GET /v1/linear/issues`: the filtered issues, one a page, so a reader that stops at the first page misses the rest. */
const issueList = (w: LoopWorld, q: URLSearchParams): Response => {
  const closed = q.getAll("exclude_state_type");
  const keys = [...w.issues].filter(([, i]) => !closed.includes(i.state.type) && (q.has("project") ? i.project === q.get("project") : i.parent === q.get("parent"))).map(([k]) => k);
  const at = q.has("after") ? keys.indexOf(q.get("after")!) + 1 : 0;
  const key = keys[at];
  return Response.json({ issues: { nodes: key === undefined ? [] : [issueNode(w, key)], pageInfo: { hasNextPage: at + 1 < keys.length, endCursor: key ?? null } }, contract_version: V1 });
};

async function answer(req: Request): Promise<Response> {
  const w = current!;
  const url = new URL(req.url);
  const text = await req.text();
  const body: unknown = text === "" ? undefined : JSON.parse(text);
  w.seen.push({ method: req.method, path: url.pathname, body, auth: req.headers.get("authorization") });
  const refused = w.refuse.get(`${req.method} ${url.pathname}`);
  if (refused !== undefined) return refused();
  if (req.method === "GET" && url.pathname === "/v1/gates/policy") return Response.json({ contract: "gates-contract/v1.5", bundle: w.bundle, bundle_sha: w.liveSha });
  if (req.method === "GET" && url.pathname === "/v1/gates/settings") return Response.json({ contract: "gates-contract/v1.5", settings: SETTINGS, bundle_sha: w.liveSha });
  if (req.method === "GET" && url.pathname === "/v1/linear/issues") return issueList(w, url.searchParams);
  const m = /^\/v1\/linear\/issues\/([A-Z]+-\d+)(?:\/(claim|release|comments|transition))?$/.exec(url.pathname);
  if (m === null) return problem(404, "not_found");
  const key = m[1]!;
  const b = (body ?? {}) as Record<string, string | undefined>;
  if (!w.issues.has(key)) return problem(404, "issue_not_found");
  switch (m[2]) {
    case undefined:
      return Response.json({ issue: issueNode(w, key), contract_version: V1 });
    case "claim": {
      const held = w.claims.get(key);
      if (held !== undefined && held.claimId !== b.claim_id) {
        return problem(409, "issue_already_claimed", { fields: { holder: { loop: held.loop, runtime: held.runtime, session_id: held.session_id, claimed_at: "2026-11-17T11:00:00Z", expires_at: "2026-11-17T15:00:00Z" } } });
      }
      const claim: HeldClaim = { claimId: b.claim_id!, loop: b.loop!, runtime: b.runtime!, session_id: b.session_id ?? held?.session_id ?? null, agent_session_id: b.session_id !== undefined ? `agent-${b.session_id}` : null };
      w.claims.set(key, claim);
      const { claimId: _guard, ...pub } = claim;
      return Response.json({ claim: { issue: key, ...pub, pr_url: null, claimed_at: "2026-11-17T12:00:00Z", expires_at: "2026-11-17T16:00:00Z" }, delegate_status: "pending", bundle_sha: w.liveSha, contract_version: V1 }, { status: held === undefined ? 201 : 200 });
    }
    case "release": {
      const held = w.claims.get(key);
      if (held === undefined) return Response.json({ released: false, reason: "not_claimed", contract_version: V1 });
      if (held.claimId !== b.claim_id) return Response.json({ released: false, reason: "superseded", contract_version: V1 });
      w.claims.delete(key);
      return Response.json({ released: true, response_posted: b.body !== undefined, contract_version: V1 });
    }
    case "comments":
      return Response.json({ comment: { id: `comment-${w.seen.length}`, createdAt: "2026-11-17T12:00:00Z", body: b.body }, contract_version: V1 }, { status: 201 });
    case "transition": {
      const i = w.issues.get(key)!;
      i.state = { name: b.state ?? b.state_type!, type: b.state_type! };
      return Response.json({ issue: issueNode(w, key), contract_version: V1 });
    }
  }
  return problem(404, "not_found");
}

export interface Ran {
  rc: number;
  stdout: string;
  stderr: string;
}

/** Drive `eris loop <args>` through the build's own loop wiring (or `o.defaults`), in `cwd` (the world's repo by default). */
export async function loop(
  w: LoopWorld,
  args: string[],
  o: { format?: "text" | "json"; stdin?: string; cwd?: string; deps?: Partial<LoopDeps>; env?: Record<string, string | undefined>; defaults?: LoopDefaults } = {},
): Promise<Ran> {
  let stdout = "";
  let stderr = "";
  let rc: number;
  try {
    rc = await loopHandler(o.defaults ?? LOOP_DEFAULTS, {
      home: w.home,
      cwd: o.cwd ?? w.repo,
      sleep: async () => undefined,
      now: () => Date.parse("2026-11-17T12:00:00Z"),
      ...(o.stdin !== undefined ? { stdin: o.stdin } : {}),
      ...o.deps,
    })(args, {
      erisDir: REPO,
      env: { ...w.env, ...o.env },
      format: o.format ?? "text",
      stdout: { write: (s: string) => ((stdout += s), true) },
      stderr: { write: (s: string) => ((stderr += s), true) },
    });
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    rc = e.code;
  }
  return { rc, stdout, stderr };
}

export const slugOf = (stderr: string): string | undefined => /^slug: (\S+)$/m.exec(stderr)?.[1];

/** Backdate a worktree's static gitdir files (`gitdir`, `HEAD`, `commondir`) past the freshness grace window. */
export function ageWorktree(wtPath: string, ms = Date.parse("2026-11-17T08:00:00Z")): void {
  const first = (readFileSync(join(wtPath, ".git"), "utf8").split(/\r?\n/)[0] ?? "").trim();
  const raw = first.replace(/^gitdir:\s*/, "");
  const gitdir = raw.startsWith("/") ? raw : resolve(wtPath, raw);
  const t = new Date(ms);
  for (const name of ["gitdir", "HEAD", "commondir"]) utimesSync(join(gitdir, name), t, t);
}

/** The one `Stop` hook the `--settings` of a claude command line carries; undefined when it names none. */
export function wakeHookOf(argv: readonly string[]): { readonly command: string; readonly asyncRewake?: boolean; readonly timeout?: number } | undefined {
  const at = argv.indexOf("--settings");
  if (at === -1) return undefined;
  const settings = JSON.parse(argv[at + 1]!) as { hooks?: { Stop?: Array<{ hooks: Array<{ command: string; asyncRewake?: boolean; timeout?: number }> }> } };
  return settings.hooks?.Stop?.[0]?.hooks[0];
}
