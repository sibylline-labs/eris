/**
 * singleton.ts — the machine's one bus daemon, from the client side: where its directory
 * is, what is running there, starting one nobody owns when none answers, and replacing a running
 * one make-before-break.
 *
 * Invariants:
 *  - The bus directory is per org: the machine's default org's is `ERIS_BUS_DIR` when set
 *    and non-empty, else `$HOME/.eris`; any other org's is `orgs/<org id>` under that root, so no two
 *    orgs ever share a daemon, socket or store. Every bus verb resolves it here, absolute against the
 *    caller's cwd (a relative `HOME` included). A detached daemon inherits the env that chose it (an
 *    `ERIS_ORG` for a non-default org: its cwd selects none), with `ERIS_BUS_DIR` set to the absolute
 *    root, so its own cwd never re-resolves it and `orgs/<org id>` is never applied twice.
 *  - `bus.lock` names a daemon while its PID is alive and not certainly something else (`ps` shows
 *    another command): a PID the OS recycled after a crash reads as no holder, so it never wedges a
 *    start or a replace; a PID `ps` cannot judge still counts as a daemon.
 *  - A detached daemon is a child in its own process group with no stdio pipe to its starter
 *    (stdin and stdout ignored, stderr appended to `bus.log`), unref'd: closing the starter's
 *    terminal or session does not stop it, and nothing that captures the starter's output waits
 *    on it.
 *  - Exactly one daemon wins a start race: the starters only spawn `eris bus run`, which takes the
 *    atomic `bus.lock` before anything else; a loser finds the winner and exits 0.
 *  - A daemon is replaced automatically only when this eris is a compiled binary at the same path
 *    with a different build (an `eris update` of the running binary). Any other mismatch is a
 *    warning naming `eris bus run --replace --detach`, so no two installs take a daemon from
 *    each other.
 *  - A process is signalled only when something answered on this directory's socket as a daemon
 *    that cannot hand over (`legacy`) or took no answer (`silent`), the lock still names it, and
 *    its command line is an `eris bus run`. A dead socket (`none`) is never a reason to signal: a
 *    daemon starting or mid-handover looks the same, and so does a stale lock whose PID was reused.
 *  - A failed or refused `handover` request is not a failure by itself: the replace then waits on
 *    the lock, so a concurrent replacer that lost the race exits as "replaced by a peer".
 *  - Every wait is a bounded poll; nothing fans out.
 */

import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { ErisError, fn } from "@sibylline-labs/hera/cli";
import { BUILD_ID, VERSION, readYaksFileConfigSync, resolveOrgSelectionSync, selectOrgConfig, envTokenOrg, tokenOrg, withoutCapabilities } from "../../src/cli/gateway";
import { selfArgv, selfExe } from "../../src/cli/gateway";
import { requestBus } from "./client";
import { busPaths, isBusRun, lockDaemonCheck, pidAlive } from "./daemon";
import type { BusHolderCheck, BusIdentity, BusPaths } from "./daemon";

export { isBusRun };
import { LOCAL_ROSTER_MAX, LOCAL_STATUS_MAX } from "./local-wire";
import type { LocalRoster, LocalStatus } from "./local-wire";

/** Set on a daemon an automatic replace spawns: it replaces only the daemon with this PID. */
export const REPLACE_PID_ENV = "_ERIS_BUS_REPLACE_PID";
/** Set on every detached daemon: its stderr is `bus.log`, so it writes JSON log lines only. */
export const DETACHED_ENV = "_ERIS_BUS_DETACHED";
/** How long a status probe waits for its answer. */
export const PROBE_DEADLINE_MS = 2000;
/** How long a start waits for a daemon to answer. */
export const START_DEADLINE_MS = 10_000;
/** How long a replace waits for the old daemon to let go of the lock. */
export const RELEASE_DEADLINE_MS = 10_000;
/** `bus.log` is rotated to `bus.log.1` past this, when a daemon is started. */
export const LOG_ROTATE_BYTES = 5 * 1024 * 1024;
const POLL_MS = 100;

export function resolveBusDir(env: Readonly<Record<string, string | undefined>>, home: string, cwd: string = process.cwd()): string {
  const named = env.ERIS_BUS_DIR;
  return named !== undefined && named !== "" ? resolve(cwd, named) : resolve(cwd, home, ".eris");
}

/** The paths of the bus directory `env` and `home` resolve to, from `cwd`. */
export function resolveBusPaths(env: Readonly<Record<string, string | undefined>>, home: string, cwd: string = process.cwd()): BusPaths {
  return busPaths(resolveBusDir(env, home, cwd));
}

/**
 * The paths of `org`'s bus directory: the default org's (`org` null) is `resolveBusPaths`; any
 * other org's is `<that root>/orgs/<org id>`, so `ERIS_BUS_DIR` moves every org's daemon together
 * and never merges two orgs into one directory.
 */
export function resolveOrgBusPaths(
  env: Readonly<Record<string, string | undefined>>,
  home: string,
  org: string | null,
  cwd: string = process.cwd(),
): BusPaths {
  const root = resolveBusDir(env, home, cwd);
  return busPaths(org === null ? root : join(root, "orgs", org));
}

/** Which bus a directory uses: its org's directory, and that org when it is not the machine's default. */
export interface BusTarget {
  readonly paths: BusPaths;
  /** The org a non-default daemon acts as; null for the machine's default org. */
  readonly org: string | null;
}

const orgRefusal = (slug: string, what: string, fix: string): ErisError =>
  ErisError.precondition(slug, { what, fix, docs: `docs/ERRORS.md#${slug}` });

/**
 * The bus for the org this directory acts as: the default org (no selector, or one naming
 * the default token's org) keeps `$ERIS_BUS_DIR`, else `~/.eris`; any other signed-in org gets its
 * own `orgs/<org id>` directory under that root, and so its own daemon, socket, store and bearer. With
 * no selector, an `ERIS_YAKS_TOKEN` whose org is not the default token's is that org's bus, so an env
 * bearer never lands on the default org's daemon. An unusable selector, an unreadable sign-in file,
 * or an org this machine is not signed in to fails with its slug before anything opens: never the
 * default org's bus in its place.
 */
export const busTarget = fn("BusCli.target")(function* (env: Readonly<Record<string, string | undefined>>, home: string, cwd: string = process.cwd()) {
  const selection = resolveOrgSelectionSync({ ...env }, cwd, home);
  if ("reason" in selection) return yield* orgRefusal(selection.slug, selection.reason, selection.fix);
  const envOrg = envTokenOrg({ ...env });
  // No selector and no env bearer that names an org: the default org's bus, read without the file.
  if (selection.value.org === null && envOrg === null) return { paths: resolveOrgBusPaths(env, home, null, cwd), org: null } satisfies BusTarget;
  const file = readYaksFileConfigSync(home);
  if ("reason" in file) return yield* orgRefusal(file.slug, file.reason, "Fix ~/.eris/yaks.json (mode 0600, valid JSON), or run eris login again.");
  if (selection.value.org === null) {
    const org = envOrg === tokenOrg(file.value.token) ? null : envOrg;
    return { paths: resolveOrgBusPaths(env, home, org, cwd), org } satisfies BusTarget;
  }
  const view = selectOrgConfig(file.value, selection.value, { ...env });
  if ("reason" in view) return yield* orgRefusal(view.slug, view.reason, view.fix);
  const org = view.value.isDefault ? null : selection.value.org;
  return { paths: resolveOrgBusPaths(env, home, org, cwd), org } satisfies BusTarget;
});

/** The env a daemon started for `target` runs with: a non-default org's carries `ERIS_ORG`, since its cwd selects none. */
export function daemonEnv(target: BusTarget, env: Readonly<Record<string, string | undefined>>): Readonly<Record<string, string | undefined>> {
  return target.org === null ? env : { ...env, ERIS_ORG: target.org };
}

/** Which eris this process is. */
export function selfIdentity(): BusIdentity {
  return { version: VERSION, build: BUILD_ID, exe: selfExe() };
}

/**
 * What answers on the socket: a daemon and its status, a daemon too old to report one (`legacy`),
 * nothing (`none`), or a connection that took no answer in time (`silent`).
 */
export type DaemonProbe =
  | { readonly kind: "running"; readonly status: LocalStatus }
  | { readonly kind: "legacy" }
  | { readonly kind: "none" }
  | { readonly kind: "silent" };

/** Widen one answer to the union, checked. */
const probed = (probe: DaemonProbe): DaemonProbe => probe;

export const probeDaemon = fn("BusSingleton.probe")(function* (socket: string, deadlineMs: number = PROBE_DEADLINE_MS) {
  const result = yield* Effect.promise(() => requestBus(socket, { op: "status" }, deadlineMs, LOCAL_STATUS_MAX));
  if (Result.isSuccess(result)) {
    const reply = result.success;
    if (reply.op === "status") return probed({ kind: "running", status: reply });
    return probed({ kind: "legacy" });
  }
  const f = result.failure;
  if (f.reason === "not_running") return probed({ kind: "none" });
  if (f.reason === "timeout") return probed({ kind: "silent" });
  // An older daemon answers an unknown op `bad_request` (a refusal) and closes.
  return probed({ kind: "legacy" });
});

/**
 * What answers a `roster` request: a daemon and its cached roster, a daemon too old to know the op
 * (`legacy`), nothing (`none`), or a connection that took no answer in time (`silent`).
 */
export type RosterProbe =
  | { readonly kind: "answered"; readonly roster: LocalRoster }
  | { readonly kind: "legacy" }
  | { readonly kind: "none" }
  | { readonly kind: "silent" };

const rosterProbed = (probe: RosterProbe): RosterProbe => probe;

/** Ask the daemon on `socket` for its cached roster; never starts one. */
export const requestRoster = fn("BusSingleton.roster")(function* (socket: string, deadlineMs: number = PROBE_DEADLINE_MS) {
  const result = yield* Effect.promise(() => requestBus(socket, { op: "roster" }, deadlineMs, LOCAL_ROSTER_MAX));
  if (Result.isSuccess(result)) {
    const reply = result.success;
    return rosterProbed(reply.op === "roster" ? { kind: "answered", roster: reply } : { kind: "legacy" });
  }
  const f = result.failure;
  if (f.reason === "not_running") return rosterProbed({ kind: "none" });
  if (f.reason === "timeout") return rosterProbed({ kind: "silent" });
  // A daemon that predates the op answers it `bad_request` (a refusal) and closes.
  return rosterProbed({ kind: "legacy" });
});

/** What a client does about the daemon it found: nothing, replace it, or say how to. */
export function staleness(status: Pick<LocalStatus, "build" | "exe" | "version">, self: BusIdentity): "same" | "replace" | "warn" {
  if (status.build === self.build && status.version === self.version) return "same";
  if (self.build !== null && status.exe === self.exe && status.build !== self.build) return "replace";
  return "warn";
}

/** The warning for a daemon this eris does not replace on its own. */
export function staleWarning(found: { readonly version: string; readonly pid?: number } | "legacy", self: BusIdentity): string {
  const what = found === "legacy" ? "the running eris bus run predates eris bus status" : `the running eris bus run (pid ${found.pid}) is eris ${found.version}`;
  return `${what}; this is eris ${self.version}. To run this one: eris bus run --replace --detach`;
}

/** The live daemon PID `bus.lock` names, or null when it is free, its holder is dead, or not a daemon. */
export function lockHolder(paths: BusPaths, isBusHolder: BusHolderCheck = lockDaemonCheck(paths.lock)): number | null {
  let raw: string;
  try {
    raw = readFileSync(join(paths.lock, "pid"), "utf8");
  } catch {
    return null;
  }
  const pid = Number(raw.trim());
  return Number.isSafeInteger(pid) && pid > 0 && pidAlive(pid) && isBusHolder(pid) ? pid : null;
}

/** A started daemon: its PID, and its exit code once it exits (null while it runs). */
export interface StartedDaemon {
  readonly pid: number;
  exitCode(): number | null;
}

export type SpawnDaemon = (paths: BusPaths, env: Readonly<Record<string, string | undefined>>, args: readonly string[]) => StartedDaemon;

function rotateLog(log: string): void {
  try {
    if (statSync(log).size > LOG_ROTATE_BYTES) renameSync(log, `${log}.1`);
  } catch {
    // no log yet
  }
}

// fire-and-forget child, own process group, no stdio, unref'd
export const spawnDetachedDaemon: SpawnDaemon = (paths, env, args) => {
  // The daemon's own invariant: the bus directory is created 0700 when absent, never chmodded.
  mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
  rotateLog(paths.log);
  const fd = openSync(paths.log, "a", 0o600);
  try {
    const [cmd = "", ...pre] = selfArgv();
    const child = spawn(cmd, [...pre, "bus", "run", ...args], {
      cwd: paths.dir,
      // The root, not `paths.dir`: the child derives `orgs/<org id>` under it itself.
      env: { ...withoutCapabilities(env), ERIS_BUS_DIR: resolveBusDir(env, env.HOME ?? homedir()) },
      detached: true,
      stdio: ["ignore", "ignore", fd],
    });
    let code: number | null = null;
    child.on("exit", (exit) => {
      code = exit ?? 1;
    });
    child.on("error", () => {
      code = 127;
    });
    child.unref();
    return { pid: child.pid ?? 0, exitCode: () => code };
  } finally {
    closeSync(fd);
  }
};

const sleep = (ms: number) => Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

const startFailed = (paths: BusPaths, code: number): ErisError =>
  ErisError.precondition("bus-start-failed", {
    what: `the eris bus run this started exited ${code} before it answered on ${paths.socket}`,
    fix: `Read the end of ${paths.log} for its failure block, fix that, and run the command again.`,
    docs: "docs/ERRORS.md#bus-start-failed",
  });

const unresponsive = (paths: BusPaths, pid: number | null): ErisError =>
  ErisError.precondition("bus-unresponsive", {
    what: `${pid === null ? "a daemon" : `eris bus run (pid ${pid})`} holds ${paths.lock} but nothing answered on ${paths.socket}`,
    fix: "Replace it: eris bus run --replace --detach",
    docs: "docs/ERRORS.md#bus-unresponsive",
  });

/**
 * Poll until a daemon answers, `started` exits non-zero, or the deadline. While waiting for a
 * replacement (`notPid`, or `replacing`), only a daemon that reports a status other than `notPid`
 * counts: the old daemon (legacy, or the one being replaced) still answering is not the new one.
 */
const awaitAnswer = fn("BusSingleton.awaitAnswer")(function* (
  paths: BusPaths,
  started: StartedDaemon | null,
  deadlineMs: number,
  notPid?: number,
  replacing: boolean = notPid !== undefined,
  isBusHolder: BusHolderCheck = lockDaemonCheck(paths.lock),
) {
  const until = Date.now() + deadlineMs;
  for (;;) {
    const probe = yield* probeDaemon(paths.socket);
    if (probe.kind === "legacy" && !replacing) return probe;
    if (probe.kind === "running" && probe.status.pid !== notPid) return probe;
    const code = started?.exitCode() ?? null;
    if (code !== null && code !== 0) return yield* startFailed(paths, code);
    if (Date.now() >= until) return yield* unresponsive(paths, lockHolder(paths, isBusHolder));
    yield* sleep(POLL_MS);
  }
});

/** Spawn a detached `eris bus run --replace` (or `args`, which must replace too) and wait until a daemon other than `notPid` answers. */
export const startDetached = fn("BusSingleton.startDetached")(function* (
  paths: BusPaths,
  env: Readonly<Record<string, string | undefined>>,
  notPid?: number,
  spawnDaemon: SpawnDaemon = spawnDetachedDaemon,
  deadlineMs?: number,
  args: readonly string[] = ["--replace"],
) {
  const started = spawnDaemon(paths, { ...env, [DETACHED_ENV]: "1" }, args);
  const answer = yield* awaitAnswer(paths, started, deadlineMs ?? START_DEADLINE_MS + RELEASE_DEADLINE_MS, notPid, true);
  return answer.kind === "running" ? answer.status : null;
});

/** `3m12s`, `2h05m`, `4d03h`: how long ago `startedAt` was, at `now`. */
export function formatUptime(startedAt: string, now: Date): string {
  const s = Math.max(0, Math.floor((now.getTime() - Date.parse(startedAt)) / 1000));
  const pad = (n: number) => String(n).padStart(2, "0");
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m${pad(s % 60)}s`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h${pad(Math.floor((s % 3600) / 60))}m`;
  return `${Math.floor(s / 86_400)}d${pad(Math.floor((s % 86_400) / 3600))}h`;
}

/** The one line naming a running daemon: `eris bus run (pid 1, eris v0.11.0, up 3m12s)`. */
export function describeDaemon(status: LocalStatus | null, now: Date): string {
  if (status === null) return "eris bus run (a version that predates eris bus status)";
  return `eris bus run (pid ${status.pid}, eris ${status.version}, up ${formatUptime(status.started_at, now)})`;
}

export interface EnsureOptions {
  readonly paths: BusPaths;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly self: BusIdentity;
  /** Runs before a daemon is spawned (the login check), so its refusal is the one reported. */
  readonly beforeSpawn?: Effect.Effect<void, ErisError> | undefined;
  readonly spawn?: SpawnDaemon | undefined;
  readonly deadlineMs?: number | undefined;
  /** Whether a live lock holder is a daemon; `lockDaemonCheck` when absent. */
  readonly isBusHolder?: BusHolderCheck | undefined;
}

export interface Ensured {
  /** The running daemon's status; null for a daemon too old to report one. */
  readonly status: LocalStatus | null;
  /** What this call did: found one running, started one, or replaced a stale one. */
  readonly action: "found" | "started" | "replaced";
  /** A line for stderr when the daemon is another eris this one does not replace. */
  readonly warning?: string;
}

/**
 * Make sure a daemon answers on the bus directory's socket: start one detached when none does, and
 * replace one that an upgrade of this very binary left behind.
 */
export const ensureBus = fn("BusSingleton.ensure")(function* (opts: EnsureOptions) {
  const spawnDaemon = opts.spawn ?? spawnDetachedDaemon;
  const deadline = opts.deadlineMs ?? START_DEADLINE_MS;
  const isBusHolder = opts.isBusHolder ?? lockDaemonCheck(opts.paths.lock);
  const probe = yield* probeDaemon(opts.paths.socket);
  if (probe.kind === "legacy") return { status: null, action: "found", warning: staleWarning("legacy", opts.self) } satisfies Ensured;
  if (probe.kind === "running") {
    const verdict = staleness(probe.status, opts.self);
    if (verdict === "same") return { status: probe.status, action: "found" } satisfies Ensured;
    if (verdict === "warn") return { status: probe.status, action: "found", warning: staleWarning(probe.status, opts.self) } satisfies Ensured;
    const started = spawnDaemon(opts.paths, { ...opts.env, [REPLACE_PID_ENV]: String(probe.status.pid), [DETACHED_ENV]: "1" }, ["--replace"]);
    const fresh = yield* awaitAnswer(opts.paths, started, deadline + RELEASE_DEADLINE_MS, probe.status.pid, true, isBusHolder);
    return { status: fresh.kind === "running" ? fresh.status : null, action: "replaced" } satisfies Ensured;
  }
  if (probe.kind === "silent") return yield* unresponsive(opts.paths, lockHolder(opts.paths, isBusHolder));
  // Nothing listens (`none`). A live daemon holding the lock is starting or handing over: wait for
  // it. A dead holder, or a live one that is not a daemon (a recycled PID), is no holder: start
  // one, and its `takeLock` reclaims the lock.
  let started: StartedDaemon | null = null;
  if (lockHolder(opts.paths, isBusHolder) === null) {
    if (opts.beforeSpawn !== undefined) yield* opts.beforeSpawn;
    started = spawnDaemon(opts.paths, { ...opts.env, [DETACHED_ENV]: "1" }, []);
  }
  const answer = yield* awaitAnswer(opts.paths, started, deadline, undefined, false, isBusHolder);
  const status = answer.kind === "running" ? answer.status : null;
  // A start race: the daemon that answers may be another starter's, not ours.
  const ours = started !== null && status !== null && status.pid === started.pid;
  return { status, action: ours ? "started" : "found" } satisfies Ensured;
});

const handoverFailed = (paths: BusPaths, pid: number, why: string): ErisError =>
  ErisError.precondition("bus-handover-failed", {
    what: `could not replace eris bus run (pid ${pid}): ${why}`,
    fix: `Stop pid ${pid} yourself if it is the bus daemon (kill ${pid}), then run eris bus run --detach. ${paths.log} has its log when it was started detached.`,
    docs: "docs/ERRORS.md#bus-handover-failed",
  });

/** What a replace found: nothing to replace, the daemon it replaced, or another one already in its place. */
export type Replaced =
  | { readonly kind: "none" }
  | { readonly kind: "released"; readonly pid: number; readonly how: "handover" | "signal" }
  | { readonly kind: "peer"; readonly pid: number };

export interface ReplaceOptions {
  readonly paths: BusPaths;
  /** Replace only the daemon with this PID (an automatic replace); another holder is a peer's. */
  readonly onlyPid?: number | undefined;
  /** Where the `WARN` for a signalled legacy daemon goes. */
  readonly warn: (line: string) => void;
  readonly deadlineMs?: number | undefined;
  /** Whether a live lock holder is a daemon; `lockDaemonCheck` when absent. */
  readonly isBusHolder?: BusHolderCheck | undefined;
}

/**
 * Get the running daemon to let go of the bus directory: ask it to hand over, which keeps its hub
 * socket open until this process's daemon replaces it, or (for a daemon too old to hand over, or
 * one that does not answer) send it SIGTERM. Settles once the lock is free, or another daemon
 * holds it.
 */
export const replaceBus = fn("BusSingleton.replace")(function* (opts: ReplaceOptions) {
  const isBusHolder = opts.isBusHolder ?? lockDaemonCheck(opts.paths.lock);
  // The socket is asked first: a daemon answering there is replaced by handover whatever the lock
  // says. With no daemon answering, a dead holder or a live PID that is not a daemon (recycled after
  // a crash) is nothing to replace: the caller's `startBus` reclaims the lock.
  const probe = yield* probeDaemon(opts.paths.socket);
  const holder = lockHolder(opts.paths, isBusHolder) ?? (probe.kind === "running" ? probe.status.pid : null);
  if (holder === null) return { kind: "none" } satisfies Replaced;
  if (opts.onlyPid !== undefined && holder !== opts.onlyPid) return { kind: "peer", pid: holder } satisfies Replaced;
  let how: "handover" | "signal" = "handover";
  if (probe.kind === "running") {
    // A refusal or a closed connection here is usually a concurrent replacer that asked first:
    // the daemon is already handing over. The wait below tells the two apart.
    yield* Effect.promise(() => requestBus(opts.paths.socket, { op: "handover" }));
  } else if (probe.kind === "none") {
    // A daemon holds the lock but nothing listens: it is starting or mid-handover. A dead socket is
    // never a reason to signal; wait for it to let go of the lock (or another daemon to take it).
  } else {
    if (lockHolder(opts.paths, isBusHolder) !== holder) return yield* settled(opts.paths, holder, how, undefined, isBusHolder);
    if (!isBusRun(holder)) return yield* handoverFailed(opts.paths, holder, "the lock names a process that is not eris bus run");
    opts.warn(`eris bus run (pid ${holder}) cannot hand over; stopping it. Events the hub pushes in the moment before this one connects are not delivered (docs/BUS.md#replacing-the-daemon).`);
    how = "signal";
    try {
      process.kill(holder, "SIGTERM");
    } catch {
      // gone already
    }
  }
  return yield* settled(opts.paths, holder, how, opts.deadlineMs, isBusHolder);
});

/** Wait for `holder` to let go of the lock: released, taken by another daemon, or the deadline. */
const settled = fn("BusSingleton.settled")(function* (
  paths: BusPaths,
  holder: number,
  how: "handover" | "signal",
  deadlineMs: number | undefined,
  isBusHolder: BusHolderCheck,
) {
  const until = Date.now() + (deadlineMs ?? RELEASE_DEADLINE_MS);
  for (;;) {
    const now = lockHolder(paths, isBusHolder);
    const released: Replaced | null = now === null ? { kind: "released", pid: holder, how } : now !== holder ? { kind: "peer", pid: now } : null;
    if (released !== null) return released;
    if (Date.now() >= until) return yield* handoverFailed(paths, holder, "it still holds the lock");
    yield* sleep(50);
  }
});
