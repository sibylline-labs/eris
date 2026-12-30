/**
 * rex.ts — Rex as `eris loop`'s terminal multiplexer (docs/LOOP.md#rex). A loop on Rex runs in its
 * own Rex window, so an operator can open it, watch it and intervene directly; the bus stays the
 * only structured wake and hand-back plane, and Rex owns the PTY alone.
 *
 * The multiplexer is chosen per launch (`--multiplexer auto|rex|legacy`, default `auto`): Rex when
 * its CLI is on the scrubbed PATH, `rex whoami --autostart=false --json` answers and the version is
 * at least `REX_MIN_VERSION`; else the headless launch. `auto` falls back silently when no `rex` is
 * installed and with one WARN line when Rex is too old or unreachable; `rex` refuses
 * (`loop-launch-failed`) before anything is claimed.
 *
 * A Rex session is recorded in an index, `~/.eris/loop/rex/sessions/<id>.json`, holding the
 * immutable coordinates `{server, session_id, window_id, block_id}`: every later verb addresses the
 * block by those full ids, never by a mutable label.
 *
 * The container session loops open their windows in is remembered by id per (server, label), in
 * `~/.eris/loop/rex/containers/<hash>.json`, because anything running inside it can rename it. The
 * label finds it only when the remembered id is absent or no longer listed.
 *
 * Invariants:
 *  - every `rex` call goes through `runChild` (a deadline, the scrubbed env), passes
 *    `--autostart=false` so probing or reading never boots a stopped server, and names the server
 *    (`-S`) the coordinates were taken on;
 *  - window creation calls the Rex control API (`session.create` / `session.new_window`) on stdin
 *    with `idempotency_key`, `shell: "none"`, `login: false`, `exit: { on_completion: false }` and
 *    `focus: false` (on `new_window`), so retries are idempotent and exit codes stay exact;
 *  - a Rex terminal's saved `options.env` is explicitly not for secrets: the child's env goes to an
 *    owner-only file the wrapper sources and removes before it execs, never to argv or Rex options;
 *  - the index is written whole (temp file + rename) and owner-only; a record that does not decode
 *    reads as absent;
 *  - with an empty index no verb runs `rex`, so an operator without Rex never meets it.
 */

import { createHash, randomBytes } from "node:crypto";
import { chmodSync, closeSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import * as Schema from "effect/Schema";
import { decodeResult } from "eris/gates-contract";
import { RexCoords } from "./claims";
import { childDetail, childEnv, type Run, runChild, which } from "./deps";
import { block, launchFailed, stop, usage } from "./failure";
import { ISSUE_RE, loopOf } from "./names";

export { RexCoords };

/** The oldest Rex server a loop runs on. */
export const REX_MIN_VERSION = "1.0.0";
/** The Rex session loops open their windows in, unless `--rex-session` names another. */
export const REX_SESSION_DEFAULT = "eris-loops";
/** The env var set inside every Rex window `openRexWindow` creates, naming its shared container session. */
export const REX_LOOP_SESSION_ENV = "ERIS_LOOP_REX_SESSION";
/** A Rex call answers fast; a server that does not is unreachable. */
const REX_TIMEOUT_MS = 15_000;
/** Brief pause after Ctrl+C before closing a block so the program can handle SIGINT. */
const INTERRUPT_GRACE_MS = 250;
/** The wrapper's exit status when the env file cannot be read. */
export const ENV_FILE_EXIT = 97;

export const MULTIPLEXERS = ["auto", "rex", "legacy"] as const;
export type Multiplexer = (typeof MULTIPLEXERS)[number];

/** One loop session on Rex, as the index keeps it. */
export const RexRecord = Schema.Struct({
  /** The session id the verbs name it by: claude's `--session-id`, or the supplied runtime's id. */
  id: Schema.String,
  name: Schema.String,
  runtime: Schema.String,
  cwd: Schema.String,
  model: Schema.String,
  created_at: Schema.String,
  rex: RexCoords,
  /** The Rex session label the window was opened in, so a recreated window lands in the same session. */
  rex_session: Schema.optionalKey(Schema.String),
});
export type RexRecord = typeof RexRecord.Type;

/** A healthy Rex: its CLI and the server it answered from. */
export interface RexHost {
  readonly bin: string;
  readonly server: string;
  readonly version: string;
}

export type RexProbe =
  | { readonly ok: true; readonly host: RexHost }
  | { readonly ok: false; readonly absent: boolean; readonly why: string };

const Whoami = Schema.Struct({ endpoint: Schema.optionalKey(Schema.String), rex_version: Schema.optionalKey(Schema.String) });
export const Created = Schema.Struct({
  window_id: Schema.NullOr(Schema.String),
  block_ids: Schema.NullOr(Schema.Array(Schema.NullOr(Schema.String))),
});
export const CreatedSession = Schema.Struct({
  session_id: Schema.String,
  initial_windows: Schema.optionalKey(Schema.NullOr(Schema.Array(Created))),
});
const SessionList = Schema.Struct({
  sessions: Schema.Array(Schema.Struct({ session_id: Schema.String, label: Schema.optionalKey(Schema.NullOr(Schema.String)) })),
});
const ExitInfo = Schema.Struct({ exit_code: Schema.optionalKey(Schema.NullOr(Schema.Number)) });
const Process = Schema.Struct({ last_exit: Schema.optionalKey(Schema.NullOr(ExitInfo)) });
const ProgramRecord = Schema.Struct({ state: Schema.optionalKey(Schema.NullOr(Schema.String)) });
const ProgramStatus = Schema.Struct({ records: Schema.optionalKey(Schema.NullOr(Schema.Array(ProgramRecord))) });

export const decodeOr = <S extends Schema.Top>(schema: S, raw: unknown): S["Type"] | null => {
  const d = decodeResult(schema, raw);
  return d._tag === "Success" ? d.success : null;
};

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** The first `x.y.z[-pre]` in `raw`, or null. */
export const versionIn = (raw: string): string | null => /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(raw)?.[0] ?? null;

/** Whether `version` is at least `REX_MIN_VERSION` in semver order (`1.0.2-preview.2` is; `1.0.0-rc.1` is not). */
export function versionOk(version: string): boolean {
  try {
    return Bun.semver.order(version, REX_MIN_VERSION) >= 0;
  } catch {
    return false;
  }
}

/** Probe the `rex` on the scrubbed PATH: absent, unreachable, too old, or healthy. */
export async function probeRex(run: Run): Promise<RexProbe> {
  const bin = which("rex", childEnv(run.env, run.scrub));
  if (bin === null) return { ok: false, absent: true, why: "no rex on PATH" };
  const who = await runChild(run, [bin, "whoami", "--autostart=false", "--json"], { timeoutMs: REX_TIMEOUT_MS });
  if (who.kind === "failed") return { ok: false, absent: false, why: `rex whoami ${who.why}` };
  if (who.code !== 0) return { ok: false, absent: false, why: `rex whoami failed (rc=${who.code}): ${childDetail(who).split("\n")[0] ?? ""}` };
  const w = decodeOr(Whoami, parseJson(who.stdout));
  const server = w?.endpoint ?? "";
  if (server === "") return { ok: false, absent: false, why: "rex whoami --json named no server endpoint" };
  let version = versionIn(w?.rex_version ?? "");
  if (version === null) {
    const v = await runChild(run, [bin, "version"], { timeoutMs: REX_TIMEOUT_MS });
    version = v.kind === "exited" && v.code === 0 ? versionIn(v.stdout.split("\n")[0] ?? "") : null;
  }
  if (version === null) return { ok: false, absent: false, why: "rex reported no version" };
  if (!versionOk(version)) return { ok: false, absent: false, why: `the Rex server is ${version}; loops need ${REX_MIN_VERSION} or later` };
  return { ok: true, host: { bin, server, version } };
}

/** `--multiplexer`'s value, normalised; anything else is `loop-usage`. */
export function normaliseMultiplexer(raw: string | undefined): Multiplexer {
  const m = (raw ?? "auto").trim().toLowerCase();
  const known = MULTIPLEXERS.find((x) => x === m);
  if (known === undefined) usage(`--multiplexer ${JSON.stringify(raw)} must be one of ${MULTIPLEXERS.join(", ")}`);
  return known;
}

/** `--rex-session`'s label: one line of 1-128 characters, `eris-loops` when absent. */
export function normaliseRexSession(raw: string | undefined): string {
  const label = (raw ?? REX_SESSION_DEFAULT).trim();
  if (label === "" || label.length > 128 || /[\r\n]/.test(label)) usage(`--rex-session ${JSON.stringify(raw)} must be one line of 1-128 characters`);
  return label;
}

/** The Rex a launch runs on (null: the headless launch), per `--multiplexer`. */
export async function resolveMultiplexer(run: Run, mode: Multiplexer): Promise<RexHost | null> {
  if (mode === "legacy") return null;
  const probe = await probeRex(run);
  if (probe.ok) return probe.host;
  if (mode === "rex") {
    stop(
      block(
        "loop-launch-failed",
        `--multiplexer rex: Rex is not usable (${probe.why})`,
        `Start Rex ${REX_MIN_VERSION} or later ('rex whoami' answers), or relaunch with --multiplexer auto or legacy.`,
        1,
      ),
    );
  }
  if (!probe.absent) run.warn(`eris loop: Rex is not usable (${probe.why}); launching headless`);
  return null;
}

// ---------------------------------------------------------------------------------------------- index

export const rexDir = (home: string): string => join(home, ".eris", "loop", "rex");
const sessionsDir = (home: string): string => join(rexDir(home), "sessions");
const envDir = (home: string): string => join(rexDir(home), "env");
/** A record's file: the id with anything but `[A-Za-z0-9._-]` replaced, so it is one path segment. */
const recordFile = (home: string, id: string): string => join(sessionsDir(home), `${id.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);

const Container = Schema.Struct({ server: Schema.String, label: Schema.String, session_id: Schema.String });

const containerDir = (home: string): string => join(rexDir(home), "containers");
const containerFile = (home: string, server: string, label: string): string =>
  join(containerDir(home), `${createHash("sha256").update(JSON.stringify([server, label])).digest("hex")}.json`);

/** The session id last used for `label` on `server`, or null. */
function rememberedContainer(home: string, server: string, label: string): string | null {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(containerFile(home, server, label), "utf8"));
  } catch {
    return null;
  }
  return decodeOr(Container, raw)?.session_id ?? null;
}

/** Remember the container session; a failure only warns (the next launch looks it up by label). */
function rememberContainer(run: Run, server: string, label: string, sessionId: string): void {
  try {
    writeOwnerOnly(containerDir(run.home), containerFile(run.home, server, label), JSON.stringify({ server, label, session_id: sessionId }));
  } catch (e) {
    run.warn(`eris loop: could not remember the Rex session for ${JSON.stringify(label)}: ${(e as Error).message}`);
  }
}

/** Write `path` whole (temp file + rename) in `dir`, owner-only (dir 0700, file 0600). */
export function writeOwnerOnly(dir: string, path: string, text: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const tmp = join(dir, `.tmp-${randomBytes(6).toString("hex")}`);
  try {
    const fd = openSync(tmp, "wx", 0o600);
    try {
      writeSync(fd, text);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** Record a Rex session; a failure only warns (the session runs, and `rex` still lists its window). */
export function writeRexRecord(run: Run, record: RexRecord): void {
  try {
    writeOwnerOnly(sessionsDir(run.home), recordFile(run.home, record.id), JSON.stringify(record));
  } catch (e) {
    run.warn(`eris loop: could not record Rex session ${record.id}: ${(e as Error).message}`);
  }
}

export function dropRexRecord(home: string, id: string): void {
  rmSync(recordFile(home, id), { force: true });
}

/** Every decodable record in the index, sorted by file name. */
export function listRexRecords(home: string): ReadonlyArray<RexRecord> {
  let names: string[];
  try {
    names = readdirSync(sessionsDir(home))
      .filter((f) => f.endsWith(".json") && !f.startsWith("."))
      .sort();
  } catch {
    return [];
  }
  return names.flatMap((f) => {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(join(sessionsDir(home), f), "utf8"));
    } catch {
      return [];
    }
    const r = decodeOr(RexRecord, raw);
    return r === null ? [] : [r];
  });
}

/** The records `ref` names, in the first tier that matches: id (or block id), then exact name, then a loop's issue key. */
export function matchRexRecords(
  home: string,
  ref: string,
  legacyPrefixes: ReadonlyArray<string>,
  records?: ReadonlyArray<RexRecord>,
): ReadonlyArray<RexRecord> {
  const clean = ref.trim();
  if (clean === "") return [];
  const lower = clean.toLowerCase();
  const all = records ?? listRexRecords(home);
  const byId = all.filter((r) => r.id === clean || r.rex.block_id === clean);
  if (byId.length > 0) return byId;
  const byName = all.filter((r) => r.name.toLowerCase() === lower);
  if (byName.length > 0) return byName;
  return ISSUE_RE.test(clean) ? all.filter((r) => loopOf(r.name, legacyPrefixes)?.issue === clean.toUpperCase()) : [];
}

/** The index's record for a session id, or null. */
export const rexRecordFor = (home: string, id: string): RexRecord | null => listRexRecords(home).find((r) => r.id === id) ?? null;

// ---------------------------------------------------------------------------------------------- calls

/** The `rex` CLI to address a recorded block with: the PATH's, else `loop-launch-failed`. */
export function rexBin(run: Run): string {
  const bin = which("rex", childEnv(run.env, run.scrub));
  if (bin === null) launchFailed("the rex CLI is not on PATH, so the loop's Rex block cannot be reached");
  return bin;
}

/** `rex -S <server> <args>`'s stdout; a call that fails is `loop-launch-failed`. */
export async function rexCall(run: Run, bin: string, server: string, args: readonly string[], what: string, input?: string): Promise<string> {
  const r = await runChild(run, [bin, "-S", server, "--autostart=false", ...args], {
    timeoutMs: REX_TIMEOUT_MS,
    ...(input !== undefined ? { input } : {}),
  });
  if (r.kind === "failed") launchFailed(`rex ${what} ${r.why}`);
  if (r.code !== 0) launchFailed(`rex ${what} failed (rc=${r.code}): ${childDetail(r)}`);
  return r.stdout;
}

/** Names a Rex terminal sets for itself, which the launcher's values must not shadow. */
const REX_OWNED = (name: string): boolean => name.startsWith("REX_") || name.startsWith("TERM") || ["COLORTERM", "PWD", "OLDPWD", "SHLVL", "_"].includes(name);
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const shQuote = (v: string): string => `'${v.replaceAll("'", `'\\''`)}'`;

/** Always scrubbed from a Rex terminal even if inherited from the Rex server's own env. */
const ALWAYS_UNSET = ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_HOST_SESSION_ID", "ERIS_YAKS_TOKEN", "ERIS_CHECKS_TOKEN", REX_LOOP_SESSION_ENV];

/** Every name the env file must `unset` so the Rex server's own env cannot leak into the loop child. */
export function rexUnsetNames(
  rawEnv: Readonly<Record<string, string | undefined>>,
  scrub: ReadonlyArray<string>,
  child: Readonly<Record<string, string>>,
): ReadonlyArray<string> {
  const out = new Set<string>(ALWAYS_UNSET);
  for (const s of scrub) if (!s.endsWith("*")) out.add(s);
  for (const k of Object.keys(rawEnv)) if (!Object.hasOwn(child, k)) out.add(k);
  return [...out].filter((k) => !Object.hasOwn(child, k));
}

/** The env file's text: an `export` per name the child gets, an `unset` per name it must not inherit from the server. */
export function envFileText(env: Readonly<Record<string, string>>, unset: ReadonlyArray<string>): string {
  const lines = Object.entries(env)
    .filter(([k]) => ENV_NAME_RE.test(k) && !REX_OWNED(k))
    .map(([k, v]) => `export ${k}=${shQuote(v)}`);
  const seen = new Set<string>();
  for (const k of unset) {
    if (ENV_NAME_RE.test(k) && !REX_OWNED(k) && !Object.hasOwn(env, k) && !seen.has(k)) {
      seen.add(k);
      lines.push(`unset ${k}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

/** The wrapper: source the env file, remove it, exec the command. A file that cannot be read ends the terminal with `ENV_FILE_EXIT`. */
export const WRAPPER = `. "$0" || exit ${ENV_FILE_EXIT}; rm -f "$0"; exec "$@"`;

export interface RexOpen {
  readonly host: RexHost;
  /** The Rex session label the window opens in. */
  readonly sessionLabel: string;
  readonly windowLabel: string;
  readonly cwd: string;
  readonly argv: readonly string[];
  /** The child's env: the scrubbed caller env plus the build's names. */
  readonly env: Readonly<Record<string, string>>;
  /** Names the child must not inherit from the Rex server's own env. */
  readonly unset: ReadonlyArray<string>;
  /** Rex 1.0 idempotency key (<= 128 bytes) for `session.create` / `session.new_window`. */
  readonly idempotencyKey: string;
}

/**
 * Open a window running `argv` in the container session for `sessionLabel` (the remembered one, else
 * the one so labelled, else a new one), kept
 * open after the program exits (`exit.on_completion: false`), started directly (`shell: "none"`,
 * `login: false`), unfocused (`focus: false`), and idempotent (`idempotency_key`); returns the
 * immutable coordinates `{server, session_id, window_id, block_id}`.
 */
export async function openRexWindow(run: Run, o: RexOpen): Promise<RexCoords> {
  const envFile = join(envDir(run.home), `${randomBytes(12).toString("hex")}.env`);
  try {
    writeOwnerOnly(envDir(run.home), envFile, envFileText({ ...o.env, [REX_LOOP_SESSION_ENV]: o.sessionLabel }, o.unset));
  } catch (e) {
    launchFailed(`cannot write the loop's env file under ${envDir(run.home)}: ${(e as Error).message}`);
  }
  const layout = {
    block: {
      flavor: "com.superlogical.terminal.shell",
      options: {
        shell: "none",
        login: false,
        cwd: o.cwd,
        exit: { on_completion: false },
        command: ["/bin/sh", "-c", WRAPPER, envFile, ...o.argv],
      },
    },
  };
  const key = o.idempotencyKey.slice(0, 128);
  const windowLabel = o.windowLabel.slice(0, 128);
  const { bin, server } = o.host;
  try {
    const listed = decodeOr(SessionList, parseJson(await rexCall(run, bin, server, ["session", "ls", "--json"], "session ls")));
    const remembered = rememberedContainer(run.home, server, o.sessionLabel);
    const existing =
      listed?.sessions.find((s) => s.session_id === remembered) ?? listed?.sessions.find((s) => (s.label ?? "") === o.sessionLabel);
    if (existing !== undefined) {
      const payload = JSON.stringify({ session_id: existing.session_id, window_label: windowLabel, focus: false, idempotency_key: key, layout });
      const out = decodeOr(Created, parseJson(await rexCall(run, bin, server, ["api", "call", "session.new_window", "-"], "api call session.new_window", payload)));
      const windowId = out?.window_id;
      const blockId = out?.block_ids?.[0];
      if (typeof windowId !== "string" || typeof blockId !== "string") return launchFailed("rex session.new_window named no window or block");
      rememberContainer(run, server, o.sessionLabel, existing.session_id);
      return { server, session_id: existing.session_id, window_id: windowId, block_id: blockId };
    }
    const payload = JSON.stringify({ label: o.sessionLabel, idempotency_key: key, initial_windows: [{ window_label: windowLabel, layout }] });
    const out = decodeOr(CreatedSession, parseJson(await rexCall(run, bin, server, ["api", "call", "session.create", "-"], "api call session.create", payload)));
    const win = out?.initial_windows?.[0];
    const windowId = win?.window_id;
    const blockId = win?.block_ids?.[0];
    if (out === null || typeof windowId !== "string" || typeof blockId !== "string") return launchFailed("rex session.create named no session, window or block");
    rememberContainer(run, server, o.sessionLabel, out.session_id);
    return { server, session_id: out.session_id, window_id: windowId, block_id: blockId };
  } catch (e) {
    rmSync(envFile, { force: true });
    throw e;
  }
}

/** A Rex block's state: `live` (with the program's reported state, when it reports one), `exited`, `closed`, or `unknown` when Rex did not answer. */
export type RexBlockState =
  | { readonly kind: "live"; readonly program: string | null }
  | { readonly kind: "exited"; readonly code: number | null }
  | { readonly kind: "closed" }
  | { readonly kind: "unknown"; readonly why: string };

export async function rexBlockState(run: Run, coords: RexCoords): Promise<RexBlockState> {
  const bin = which("rex", childEnv(run.env, run.scrub));
  if (bin === null) return { kind: "unknown", why: "no rex on PATH" };
  const base = [bin, "-S", coords.server, "--autostart=false", "block", "call", "-s", coords.session_id, "-b", coords.block_id];
  const p = await runChild(run, [...base, "process"], { timeoutMs: REX_TIMEOUT_MS });
  if (p.kind === "failed") return { kind: "unknown", why: `rex block call process ${p.why}` };
  if (p.code !== 0) return /not found/i.test(childDetail(p)) ? { kind: "closed" } : { kind: "unknown", why: childDetail(p).split("\n")[0] ?? "" };
  const proc = decodeOr(Process, parseJson(p.stdout));
  if (proc === null) return { kind: "unknown", why: "rex block call process returned no process" };
  if (proc.last_exit !== undefined && proc.last_exit !== null) return { kind: "exited", code: proc.last_exit.exit_code ?? null };
  const s = await runChild(run, [...base, "program_status"], { timeoutMs: REX_TIMEOUT_MS });
  const status = s.kind === "exited" && s.code === 0 ? decodeOr(ProgramStatus, parseJson(s.stdout)) : null;
  const program = status?.records?.find((r) => (r.state ?? "") !== "")?.state ?? null;
  return { kind: "live", program };
}

/** The state word status and the session list show: the program's own when it reports one. */
export const rexStateWord = (s: RexBlockState): string =>
  s.kind === "live" ? (s.program ?? "running") : s.kind === "exited" ? `exited${s.code !== null ? ` (code ${s.code})` : ""}` : s.kind;

/** `rex: <session> · <window> · <block> · <state>`: the line status prints for a Rex session. */
export const rexLine = (c: RexCoords, s: RexBlockState): string =>
  `rex: ${c.session_id} · ${c.window_id} · ${c.block_id} · ${rexStateWord(s)}${s.kind === "unknown" ? ` (${s.why})` : ""}`;

/** Send `text` on stdin via `rex send`, then press Enter via `rex send-key enter` (Rex 1.0 GA removed `--submit`). */
export async function rexSubmit(run: Run, coords: RexCoords, text: string): Promise<void> {
  const bin = rexBin(run);
  await rexCall(run, bin, coords.server, ["send", "-s", coords.session_id, "-b", coords.block_id], "send", text);
  await rexCall(run, bin, coords.server, ["send-key", "-s", coords.session_id, "-b", coords.block_id, "enter"], "send-key enter");
}

/**
 * Close the block, ending its program; a block already gone counts as closed. With `interrupt: true`
 * (`loop stop`), sends `ctrl+c` best-effort and pauses briefly before closing the block.
 */
export async function rexClose(run: Run, coords: RexCoords, opts: { readonly interrupt?: boolean } = {}): Promise<void> {
  const bin = rexBin(run);
  if (opts.interrupt === true) {
    const sig = await runChild(
      run,
      [bin, "-S", coords.server, "--autostart=false", "send-key", "-s", coords.session_id, "-b", coords.block_id, "ctrl+c"],
      { timeoutMs: REX_TIMEOUT_MS },
    );
    if (sig.kind === "exited" && sig.code !== 0 && /not found/i.test(childDetail(sig))) return;
    if (sig.kind === "exited" && sig.code === 0) await run.sleep(INTERRUPT_GRACE_MS);
  }
  const r = await runChild(run, [bin, "-S", coords.server, "--autostart=false", "block", "close", "-s", coords.session_id, coords.block_id], {
    timeoutMs: REX_TIMEOUT_MS,
  });
  if (r.kind === "failed") launchFailed(`rex block close ${r.why}`);
  if (r.code !== 0 && !/not found/i.test(childDetail(r))) launchFailed(`rex block close failed (rc=${r.code}): ${childDetail(r)}`);
}

const ClientList = Schema.Struct({
  clients: Schema.Array(
    Schema.Struct({
      info: Schema.optionalKey(Schema.NullOr(Schema.Struct({ kind: Schema.optionalKey(Schema.String), label: Schema.optionalKey(Schema.String) }))),
      principal: Schema.optionalKey(Schema.NullOr(Schema.Struct({ kind: Schema.optionalKey(Schema.String) }))),
      connection_state: Schema.optionalKey(Schema.String),
    }),
  ),
});

/**
 * The label of the Rex app running on this machine, or null when there is not exactly one. An app has the
 * same label on every server it is attached to, and here it is the one attached over the local socket.
 */
export async function thisMachinesApp(run: Run): Promise<string | null> {
  const r = await runChild(run, [rexBin(run), "--autostart=false", "client", "ls", "--json"], { timeoutMs: REX_TIMEOUT_MS });
  const listed = r.kind === "exited" && r.code === 0 ? decodeOr(ClientList, parseJson(r.stdout)) : null;
  const labels = new Set(
    (listed?.clients ?? []).flatMap((c) =>
      c.info?.kind === "app" && c.principal?.kind === "peer" && (c.connection_state ?? "connected") === "connected" && (c.info.label ?? "") !== "" ? [c.info.label!] : [],
    ),
  );
  return labels.size === 1 ? [...labels][0]! : null;
}

/** Focus the block on the server, then ask a connected Rex app to show its session and window: the one labelled `app`, else the only one. */
export async function rexOpenInApp(run: Run, coords: RexCoords, app?: string): Promise<void> {
  const bin = rexBin(run);
  await rexCall(run, bin, coords.server, ["focus", coords.block_id, "-s", coords.session_id], "focus");
  const client = app === undefined ? [] : [`--client=${app}`];
  await rexCall(run, bin, coords.server, [...client, "do", "session.select", `session_id=${coords.session_id}`, `window_id=${coords.window_id}`], "do session.select");
}
