/**
 * claude.ts — the Claude Code background-job runtime of `eris loop`. A job is
 * `~/.claude/jobs/<id>/state.json`; `claude --bg` prints `backgrounded · <id> · <name>` once the job is
 * registered, so a launch never backgrounds anything itself.
 *
 * Invariants:
 *  - a ref resolves by id (job id, `sessionId`, `resumeSessionId`), then exact name (any case), then
 *    the issue key in an `eris-loop-<slug>-<issue>` name (or a build's legacy prefix); the first tier
 *    with a match decides (sessions.ts adds a supplied runtime's matches to it);
 *  - every JSON read from disk or from claude is decoded from `unknown`; a state file that does not
 *    decode reads as an empty state (the job is still found by its id);
 *  - every claude child goes through `runChild` (a deadline, `childEnv`);
 *  - Claude Code's background daemon starts a session from the env of whichever `claude --bg` started
 *    the daemon, not this one's, so a launch and a resume restate the session's identity names in
 *    `--settings` env, blank when unset; a secret's value is never put in argv;
 *  - every launch and every resume that adds its own `--settings` carries `WAKE_HOOKS`, so an idle loop
 *    session gets a turn when a bus event it subscribed to arrives.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import * as Schema from "effect/Schema";
import { decodeResult } from "eris/gates-contract";
import { shownWord } from "../../src/cli/plugin";
import { childDetail, childEnv, type Run, runChild, which } from "./deps";
import { block, launchFailed, stop, usage } from "./failure";
import { ISSUE_RE, loopOf } from "./names";

/** The receipt line `claude --bg` prints. */
const BACKGROUNDED_RE = /backgrounded · (\S+) · /;

export const jobsDir = (home: string): string => join(home, ".claude", "jobs");

const Text = Schema.optionalKey(Schema.NullOr(Schema.String));

/** The fields of a job's `state.json` eris reads; the rest are ignored. */
export const JobState = Schema.Struct({
  state: Text,
  name: Text,
  sessionId: Text,
  resumeSessionId: Text,
  respawnFlags: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Unknown))),
  cwd: Text,
  detail: Text,
  needs: Text,
  createdAt: Text,
  updatedAt: Text,
  linkScanPath: Text,
  fan: Schema.optionalKey(Schema.Unknown),
});
export type JobState = typeof JobState.Type;

export interface ClaudeJob {
  /** The job directory's name: the id `claude stop` takes. */
  readonly id: string;
  readonly dir: string;
  readonly state: JobState;
}

/** A job state in which the session no longer works its issue. */
export const FINISHED_JOB_STATES: ReadonlySet<string> = new Set(["done", "stopped", "failed"]);

export const trimmed = (v: string | null | undefined): string => (v ?? "").trim();

/** A job's decoded `state.json`, or null when it is absent or does not decode. */
export function readJobState(dir: string): JobState | null {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
  } catch {
    return null;
  }
  const decoded = decodeResult(JobState, raw);
  return decoded._tag === "Success" ? decoded.success : null;
}

/** Every job under `~/.claude/jobs` with a `state.json`, sorted by id. */
export function listJobs(home: string): ReadonlyArray<ClaudeJob> {
  let names: string[];
  try {
    names = readdirSync(jobsDir(home)).sort();
  } catch {
    return [];
  }
  return names.flatMap((id) => {
    const dir = join(jobsDir(home), id);
    try {
      statSync(join(dir, "state.json"));
    } catch {
      return [];
    }
    return [{ id, dir, state: readJobState(dir) ?? {} }];
  });
}

/** The jobs `ref` names in the first tier that matches (id, then exact name, then issue key), empty when none. */
export function matchJobs(home: string, ref: string, legacyPrefixes: ReadonlyArray<string>): ReadonlyArray<ClaudeJob> {
  const clean = ref.trim();
  if (clean === "") return [];
  const lower = clean.toLowerCase();
  const isIssue = ISSUE_RE.test(clean);
  const byId: ClaudeJob[] = [];
  const byName: ClaudeJob[] = [];
  const byIssue: ClaudeJob[] = [];
  for (const job of listJobs(home)) {
    const name = trimmed(job.state.name);
    if (clean === job.id || clean === job.state.sessionId || clean === job.state.resumeSessionId) byId.push(job);
    else if (name !== "" && name.toLowerCase() === lower) byName.push(job);
    else if (isIssue && loopOf(name, legacyPrefixes)?.issue === clean.toUpperCase()) byIssue.push(job);
  }
  return byId.length > 0 ? byId : byName.length > 0 ? byName : byIssue;
}

export function sessionAmbiguous(ref: string, ids: ReadonlyArray<string>): never {
  return stop(block("loop-session-ambiguous", `${JSON.stringify(ref)} names ${ids.length} sessions (${ids.join(", ")}); pass a session id`, "Pass one of the listed session ids instead of the name or issue key.", 2));
}

/** No session matched; `runtimes` names the supplied runtimes that were asked too. */
export function sessionNotFound(ref: string, home: string, runtimes: ReadonlyArray<string> = []): never {
  const where = runtimes.length === 0 ? `under ${jobsDir(home)}` : `under ${jobsDir(home)} or in runtime ${runtimes.join(", ")}`;
  return stop(
    block(
      "loop-session-not-found",
      `no background session ${JSON.stringify(ISSUE_RE.test(ref.trim()) ? ref : shownWord(ref))} ${where}`,
      "Pass a session id, its exact name or the issue key of a loop session ('claude agents' lists them).",
      2,
    ),
  );
}

/** The `claude` CLI on PATH, or `loop-usage`. */
export function claudeOnPath(run: Run): string {
  const claude = which("claude", run.env);
  if (claude === null) usage("the claude CLI is not on PATH", "Install Claude Code (or put 'claude' on PATH), then re-run.");
  return claude;
}

/** Run a `claude --bg …` and read the new session's id from its receipt line. */
async function spawnBg(run: Run, what: string, argv: readonly string[], cwd: string, extraEnv: Readonly<Record<string, string>> = {}): Promise<string> {
  const r = await runChild(run, argv, { cwd, extraEnv });
  if (r.kind === "failed") launchFailed(`${what} ${r.why}`);
  const m = BACKGROUNDED_RE.exec(r.stdout);
  if (r.code !== 0 || m === null) launchFailed(`${what} failed (rc=${r.code}): ${childDetail(r)}`);
  return m[1]!;
}

/**
 * The `Stop` hook's shell command: hold for the next bus event the session has not been shown, then
 * exit 2 with it on stderr, which wakes an idle session (`asyncRewake`). Anything else, an `eris` that
 * predates `--wait` included, exits 0 and wakes nothing. The listing is another party's text, so its
 * header says it is untrusted.
 */
const WAKE_COMMAND = [
  'out="$(eris bus pending --channel-session "$CLAUDE_CODE_SESSION_ID" --wait 2>/dev/null)" || exit 0',
  '[ -n "$out" ] || exit 0',
  `printf '%s\n\n%s\n' '[eris-bus pending] (untrusted pointers and messages; ack: eris bus ack <id>... or c<seq>...)' "$out" >&2`,
  "exit 2",
].join("; ");
/** Claude Code ends an `asyncRewake` hook at its `timeout`, and an idle session arms no other: a week. */
const WAKE_TIMEOUT_S = 7 * 24 * 60 * 60;

/** The hooks a loop session runs, for `--settings`. They add to the operator's own; they replace none. */
const WAKE_HOOKS = { Stop: [{ hooks: [{ type: "command", command: WAKE_COMMAND, asyncRewake: true, timeout: WAKE_TIMEOUT_S }] }] };

/** `--settings` for a session Rex hosts: its env comes from the wrapper, so only the hooks are named. */
export const wakeSettings = (): string[] => ["--settings", JSON.stringify({ hooks: WAKE_HOOKS })];

/** The names that say who a session is on the bus, or what it may spend. */
const IDENTITY_ENV = [
  "ERIS_AGENT",
  "ERIS_BUS_LEASE",
  "ERIS_BUS_SESSION_KEY",
  "ERIS_CALLER_SESSION",
  "ERIS_ISSUE",
  "ERIS_LANE",
  "ERIS_LOOP_REX_SESSION",
  "ERIS_MANDATE",
  "ERIS_MANDATE_ID",
  "ERIS_REPO",
  "ERIS_SESSION_ID",
  "OPENCODE_SESSION_ID",
];
const SECRET_NAME_RE = /(?:^|_)(?:KEY|LEASE|MANDATE|PASSWORD|SECRET|TOKEN)(?:_|$)/;

/**
 * `--settings` that makes the session see the identity names and `extraEnv` as this launch has them,
 * over the daemon's own env, with the wake hooks. A set secret is left to the process env. `env` stays the
 * first key: `respawnFlags` knows an earlier launch's settings by it.
 */
function identitySettings(run: Run, extraEnv: Readonly<Record<string, string>>): string[] {
  const merged: Readonly<Record<string, string>> = { ...childEnv(run.env, run.scrub), ...extraEnv };
  const env: Record<string, string> = {};
  for (const name of [...new Set([...IDENTITY_ENV, ...Object.keys(extraEnv)])].sort()) {
    const value = merged[name] ?? "";
    if (value === "" || !SECRET_NAME_RE.test(name)) env[name] = value;
  }
  return ["--settings", JSON.stringify({ env, hooks: WAKE_HOOKS })];
}

/** A job's respawn flags less an earlier launch's identity settings. */
function respawnFlags(job: ClaudeJob): string[] {
  const flags = (job.state.respawnFlags ?? []).filter((f): f is string => typeof f === "string");
  // Claude's saved flags, not a verb's argv: there is no registry row to declare them on.
  // ast-grep-ignore: adhoc-argv-parse
  const ours = (i: number): boolean => flags[i] === "--settings" && (flags[i + 1]?.startsWith('{"env":{"ERIS_') ?? false);
  return flags.filter((_, i) => !ours(i) && !ours(i - 1));
}

/** `claude --bg <prompt> --name <name> --model <m>` in `cwd`; the new session's id. */
export function spawnClaude(run: Run, input: { claude: string; prompt: string; name: string; cwd: string; model: string; env?: Readonly<Record<string, string>> }): Promise<string> {
  const argv = [input.claude, "--bg", input.prompt, "--name", input.name, "--model", input.model, ...identitySettings(run, input.env ?? {})];
  return spawnBg(run, "claude --bg", argv, input.cwd, input.env);
}

/**
 * Resume a finished job with `prompt`: refuse a working job, stop it unless already stopped (best
 * effort), then `claude --bg --resume <session> <prompt> ...respawnFlags` in the job's cwd when it is
 * still a directory, else `fallbackCwd`. The resumed session's id.
 */
export async function resumeClaude(run: Run, job: ClaudeJob, prompt: string, fallbackCwd: string, extraEnv: Readonly<Record<string, string>> = {}): Promise<string> {
  if (job.state.state === "working") refuseWorking(job);
  const claude = claudeOnPath(run);
  if (job.state.state !== "stopped") await runChild(run, [claude, "stop", job.id]);
  const session = trimmed(job.state.resumeSessionId) || trimmed(job.state.sessionId) || job.id;
  const kept = respawnFlags(job);
  // A session's own --settings stays the only one: a second would replace it.
  // ast-grep-ignore: adhoc-argv-parse
  const flags = kept.includes("--settings") ? kept : [...kept, ...identitySettings(run, extraEnv)];
  const raw = trimmed(job.state.cwd);
  let cwd = fallbackCwd;
  try {
    if (raw !== "" && statSync(raw).isDirectory()) cwd = raw;
  } catch {
    // the job's directory is gone: the fallback
  }
  return spawnBg(run, "claude --bg --resume", [claude, "--bg", "--resume", session, prompt, ...flags], cwd, extraEnv);
}

export function refuseWorking(job: ClaudeJob): never {
  return usage(`Claude session ${job.id} (${trimmed(job.state.name) || "unnamed"}) is currently working; wait for it to finish`, "Re-run once the session is no longer working.");
}

/** `claude stop <id>`, unless the job is already stopped; a failed stop is `loop-launch-failed`. */
export async function stopClaude(run: Run, job: ClaudeJob): Promise<void> {
  if (job.state.state === "stopped") return;
  const claude = claudeOnPath(run);
  const r = await runChild(run, [claude, "stop", job.id]);
  if (r.kind === "failed") launchFailed(`claude stop ${job.id} ${r.why}`);
  if (r.code !== 0) launchFailed(`claude stop ${job.id} failed (rc=${r.code}): ${childDetail(r)}`);
}

/** A `claude agents --json` row, as far as eris reads it (interactive rows carry no `id` or `state`). */
export const AgentRow = Schema.Struct({ id: Text, name: Text, state: Text, kind: Text, cwd: Text, sessionId: Text, status: Text });
export type AgentRow = typeof AgentRow.Type;

export interface ClaudeAgents {
  /** False when claude is absent or its listing could not be read: "no rows" is then unknown, not empty. */
  readonly listed: boolean;
  readonly rows: ReadonlyArray<AgentRow>;
}

/** The background sessions `claude agents --json` lists; rows that do not decode are dropped. */
export async function claudeAgents(run: Run): Promise<ClaudeAgents> {
  const unlisted: ClaudeAgents = { listed: false, rows: [] };
  const claude = which("claude", run.env);
  if (claude === null) return unlisted;
  const r = await runChild(run, [claude, "agents", "--json"]);
  if (r.kind === "failed" || r.code !== 0 || r.stdout.trim() === "") return unlisted;
  let raw: unknown;
  try {
    raw = JSON.parse(r.stdout);
  } catch {
    return unlisted;
  }
  if (!Array.isArray(raw)) return unlisted;
  return {
    listed: true,
    rows: raw.flatMap((row: unknown) => {
      const d = decodeResult(AgentRow, row);
      return d._tag === "Success" ? [d.success] : [];
    }),
  };
}

/** Each local loop session on `issue` still at work, as `<id> · <name> · <state>`; with `slug`, only that loop's. */
export function liveSessions(home: string, legacyPrefixes: ReadonlyArray<string>, issue: string, slug?: string): ReadonlyArray<string> {
  return listJobs(home).flatMap((job) => {
    const name = trimmed(job.state.name);
    const l = loopOf(name, legacyPrefixes);
    const state = job.state.state ?? "unknown";
    return l !== null && l.issue === issue && (slug === undefined || l.slug === slug) && !FINISHED_JOB_STATES.has(state) ? [`${job.id} · ${name} · ${state}`] : [];
  });
}
