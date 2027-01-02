/**
 * capacity.ts — how many loops this machine runs, how many it may, and whether its memory allows one more:
 * `eris loop capacity`, and the cap `eris loop launch --max-loops` enforces (docs/LOOP.md#capacity).
 *
 * A machine measures only itself. Another host is measured by its own eris (place.ts).
 *
 * The same database holds one row per (issue, loop) while an unforced launch of it is starting, so two
 * launches cannot both pass the live-session check before either session exists (holdLaunch).
 *
 * A capped launch takes a ticket: a row in `~/.eris/loop/starting.db`, numbered in the order they were taken
 * and removed when the launch ends. It then counts the older tickets first and the live sessions second, so
 * a launch that finishes between the two reads is counted twice, never missed.
 *
 * Invariants:
 *  - capped launches on one machine never bring it over the cap, however many start at once; under
 *    contention one may be refused while a slot is still free;
 *  - a launch with no cap takes no ticket, so a capped one counts it only once its session exists;
 *  - a Rex session that cannot be asked about counts as live;
 *  - unknown memory pressure never refuses, and a `warn` level does not either;
 *  - at most one unforced launch of a loop on an issue is starting on one machine at a time.
 */

import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as Schema from "effect/Schema";
import { resolveOrgBearer, runPool } from "../../src/cli/plugin";
import { heldClaim, RUNTIME } from "./claims";
import { FINISHED_JOB_STATES, listJobs, trimmed } from "./claude";
import { childEnv, type Run, runChild, runtimeEnv, which } from "./deps";
import { block, stop, usage } from "./failure";
import { loopOf, TPM_SLUG } from "./names";
import { REAPED_REX_PROGRAMS } from "./reap";
import { decodeOr, listRexRecords, parseJson, type RexBlockState, rexBlockState, type RexRecord } from "./rex";

/** Loops one machine runs at once when nothing sets a cap: a starting guess for a 16 GB laptop, not a measured limit. */
export const DEFAULT_MAX_LOOPS = 10;
const MAX_LOOPS_LIMIT = 1000;
/** A ticket older than this belongs to a launch that is no longer running, whatever its pid says. */
const TICKET_MAX_AGE_MS = 15 * 60_000;
/** `rex` calls in flight at once while sessions are counted. */
const COUNT_POOL = 8;
const SYSCTL_TIMEOUT_MS = 5_000;

// ----------------------------------------------------------------------------------------- hosts.json

const HostPolicy = Schema.Struct({
  /** Loops at once; 0 keeps `--host auto` off the machine. */
  max_loops: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: MAX_LOOPS_LIMIT }))),
  /** The only runtimes `--host auto` may place there. */
  runtimes: Schema.optionalKey(Schema.Array(Schema.String)),
  /** The only repositories, as `owner/repo`, `--host auto` may place there. */
  repos: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type HostPolicy = typeof HostPolicy.Type;

const HostsFile = Schema.Struct({
  hosts: Schema.optionalKey(Schema.Record(Schema.String, HostPolicy)),
  /** Whether `--host auto` may start a paid cloud run when no machine has room. */
  cloud_overflow: Schema.optionalKey(Schema.Boolean),
});

export interface HostsPolicy {
  /** What the file says of the host called `label`, in any case. */
  readonly of: (label: string) => HostPolicy;
  readonly cloudOverflow: boolean;
}

export const hostsFile = (home: string): string => join(home, ".eris", "hosts.json");

/** `~/.eris/hosts.json`; no file is no policy, and one that cannot be read or does not decode is refused. */
export function readHostsPolicy(home: string): HostsPolicy {
  const path = hostsFile(home);
  const bad = (why: string): never =>
    stop(block("loop-hosts-invalid", `${path} ${why}`, `Correct it (docs/LOOP.md#capacity shows the shape), or remove it for the default of ${DEFAULT_MAX_LOOPS} loops a machine.`, 3));
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "ENOENT" ? { of: () => ({}), cloudOverflow: false } : bad(`cannot be read (${code ?? "unknown error"})`);
  }
  const file = decodeOr(HostsFile, parseJson(text)) ?? bad(`is not a hosts file this build can read: max_loops is a whole number from 0 to ${MAX_LOOPS_LIMIT}, runtimes and repos are lists of names, cloud_overflow is true or false`);
  const byLabel = new Map(Object.entries(file.hosts ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  return { of: (label) => byLabel.get(label.toLowerCase()) ?? {}, cloudOverflow: file.cloud_overflow ?? false };
}

/** `--max-loops`'s value; anything but a whole number from 0 to 1000 is `loop-usage`. */
export function normaliseMaxLoops(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const n = /^\d{1,4}$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN;
  return n <= MAX_LOOPS_LIMIT ? n : usage(`--max-loops ${JSON.stringify(raw)} must be a whole number from 0 to ${MAX_LOOPS_LIMIT}`);
}

/** This machine's cap: the lower of its own `local.max_loops` and the one a launcher passed. */
export function capOf(home: string, passed: number | undefined): number {
  const set = [readHostsPolicy(home).of("local").max_loops, passed].filter((n) => n !== undefined);
  return set.length === 0 ? DEFAULT_MAX_LOOPS : Math.min(...set);
}

// ---------------------------------------------------------------------------------------- live loops

export interface RexLoop {
  readonly rec: RexRecord;
  readonly slug: string;
  readonly state: RexBlockState;
  /** This machine's ledger holds the issue's claim for this very session. */
  readonly claimed: boolean;
}

/** The recorded Claude loops in Rex that `want` picks, with what Rex says of each; runs no `rex` when none is recorded. */
export function rexLoops(run: Run, want: (l: { readonly slug: string; readonly issue: string }) => boolean): Promise<ReadonlyArray<RexLoop>> {
  const records = listRexRecords(run.home).flatMap((rec) => {
    const l = rec.runtime === RUNTIME ? loopOf(rec.name, run.legacyPrefixes) : null;
    return l !== null && want(l) ? [{ rec, ...l }] : [];
  });
  return runPool(records, COUNT_POOL, async ({ rec, slug, issue }) => ({ rec, slug, state: await rexBlockState(run, rec.rex), claimed: heldClaim(run.ledger, issue)?.record.session_id === rec.id }));
}

/** Whether a loop in Rex holds a slot: all but one that is gone, or that `reap` would close as finished. */
const holdsSlot = ({ slug, state, claimed }: RexLoop): boolean =>
  state.kind === "unknown" || (state.kind === "live" && (claimed || slug === TPM_SLUG || !REAPED_REX_PROGRAMS.has(state.program ?? "")));

/** How many loops run on this machine: background jobs, Rex windows, and what each supplied runtime lists. */
async function countLoops(run: Run): Promise<number> {
  const isLoop = (name: string): boolean => loopOf(name, run.legacyPrefixes) !== null;
  let n = listJobs(run.home).filter((j) => isLoop(trimmed(j.state.name)) && !FINISHED_JOB_STATES.has(j.state.state ?? "unknown")).length;
  n += (await rexLoops(run, () => true)).filter(holdsSlot).length;
  for (const [, rt] of run.runtimes) n += ((await rt.overview?.(runtimeEnv(run))) ?? []).filter((s) => isLoop(s.name)).length;
  return n;
}

// ------------------------------------------------------------------------------------------- tickets

export interface Ticket {
  /** Launches that took a ticket before this one and are still at it. */
  readonly older: number;
  readonly drop: () => void;
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

const startingDb = (home: string): string => join(home, ".eris", "loop", "starting.db");

function openTickets(home: string): Database {
  const dir = join(home, ".eris", "loop");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new Database(startingDb(home), { create: true });
  chmodSync(startingDb(home), 0o600);
  db.exec("PRAGMA busy_timeout = 5000");
  // AUTOINCREMENT never reuses a number, so a lower one is always an earlier launch.
  db.exec("CREATE TABLE IF NOT EXISTS starting (id INTEGER PRIMARY KEY AUTOINCREMENT, pid INTEGER NOT NULL, at INTEGER NOT NULL)");
  return db;
}

/** The launches in progress with a number under `before`, after forgetting those that died. */
function inProgress(db: Database, now: number, before: number): number {
  const rows = db.query<{ id: number; pid: number; at: number }, [number]>("SELECT id, pid, at FROM starting WHERE id < ?").all(before);
  const live = rows.filter((r) => alive(r.pid) && now - r.at < TICKET_MAX_AGE_MS);
  for (const r of rows) if (!live.includes(r)) db.query("DELETE FROM starting WHERE id = ?").run(r.id);
  return live.length;
}

function takeTicket(run: Run): Ticket {
  const db = openTickets(run.home);
  const now = run.now();
  const { id } = db.query<{ id: number }, [number, number]>("INSERT INTO starting (pid, at) VALUES (?, ?) RETURNING id").get(process.pid, now)!;
  return {
    older: inProgress(db, now, id),
    drop: () => {
      db.query("DELETE FROM starting WHERE id = ?").run(id);
      db.close();
    },
  };
}

/**
 * Reserve (`issue`, `slug`) for the launch in progress, or refuse with `loop-usage` while another launch
 * on this machine holds it. The caller drops it once the loop's session exists or the launch has failed.
 */
export function holdLaunch(run: Run, issue: string, slug: string): Pick<Ticket, "drop"> {
  const db = openTickets(run.home);
  db.exec("CREATE TABLE IF NOT EXISTS launching (issue TEXT NOT NULL, slug TEXT NOT NULL, pid INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (issue, slug))");
  const now = run.now();
  const holder = db.transaction((): number | null => {
    const row = db.query<{ pid: number; at: number }, [string, string]>("SELECT pid, at FROM launching WHERE issue = ? AND slug = ?").get(issue, slug);
    if (row !== null && alive(row.pid) && now - row.at < TICKET_MAX_AGE_MS) return row.pid;
    db.query("INSERT OR REPLACE INTO launching (issue, slug, pid, at) VALUES (?, ?, ?, ?)").run(issue, slug, process.pid, now);
    return null;
  }).immediate();
  if (holder !== null) {
    db.close();
    usage(`${issue} already has a launch of ${slug} starting on this machine (pid ${holder})`, "Wait for it to finish, then check 'eris loop status', or relaunch with --force.");
  }
  return {
    drop: () => {
      db.query("DELETE FROM launching WHERE issue = ? AND slug = ? AND pid = ?").run(issue, slug, process.pid);
      db.close();
    },
  };
}

// -------------------------------------------------------------------------------------------- memory

export const PRESSURES = ["normal", "warn", "critical"] as const;
export type Pressure = (typeof PRESSURES)[number];

/** macOS `kern.memorystatus_vm_pressure_level`: 1 normal, 2 warn, 4 critical. */
export const darwinPressure = (text: string): Pressure | null => ({ "1": "normal", "2": "warn", "4": "critical" } as const)[text.trim() as "1" | "2" | "4"] ?? null;

/** Linux `/proc/meminfo`: under a tenth of the memory available is `warn`, under a twentieth `critical`. */
export function linuxPressure(meminfo: string): Pressure | null {
  const kb = (name: string): number => Number(new RegExp(`^${name}:\\s+(\\d+) kB$`, "m").exec(meminfo)?.[1] ?? Number.NaN);
  const free = kb("MemAvailable") / kb("MemTotal");
  if (!Number.isFinite(free)) return null;
  return free < 0.05 ? "critical" : free < 0.1 ? "warn" : "normal";
}

async function memoryPressure(run: Run): Promise<Pressure | null> {
  if (process.platform === "darwin") {
    const env = childEnv(run.env, run.scrub);
    // A login shell's PATH may leave /usr/sbin out.
    const r = await runChild(run, [which("sysctl", env) ?? "/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level"], { timeoutMs: SYSCTL_TIMEOUT_MS });
    return r.kind === "exited" && r.code === 0 ? darwinPressure(r.stdout) : null;
  }
  try {
    return linuxPressure(readFileSync("/proc/meminfo", "utf8"));
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------------------------------ capacity

/** One machine's load, as `loop capacity --output json` prints it. */
export const Capacity = Schema.Struct({
  loops: Schema.Int,
  /** Capped launches in progress, whose sessions may not be counted in `loops` yet. */
  starting: Schema.Int,
  max_loops: Schema.Int,
  /** null when this machine does not say. */
  memory: Schema.NullOr(Schema.Literals(PRESSURES)),
  /** The runtimes a loop can use there. */
  runtimes: Schema.Array(Schema.String),
  /** Whether a login serves the directory it was asked in. */
  signed_in: Schema.Boolean,
});
export type Capacity = typeof Capacity.Type;

/** Why the machine takes no more loops, or null when it has room. */
export function fullBecause(c: Pick<Capacity, "loops" | "starting" | "max_loops" | "memory">): string | null {
  if (c.max_loops === 0) return "its cap is 0 loops";
  if (c.loops + c.starting >= c.max_loops) return `it runs ${c.loops} of ${c.max_loops} loops${c.starting > 0 ? `, with ${c.starting} starting` : ""}`;
  return c.memory === "critical" ? "its memory pressure is critical" : null;
}

/** This machine's load, for the org `cwd` acts as. */
export async function capacityHere(run: Run, passed: number | undefined, cwd = run.cwd): Promise<Capacity> {
  const max_loops = capOf(run.home, passed);
  const db = openTickets(run.home);
  let starting: number;
  try {
    starting = inProgress(db, run.now(), Number.MAX_SAFE_INTEGER);
  } finally {
    db.close();
  }
  const [loops, memory, bearer] = await Promise.all([countLoops(run), memoryPressure(run), resolveOrgBearer({ home: run.home, env: run.env, cwd, surface: "tracker" })]);
  const claude = which("claude", childEnv(run.env, run.scrub)) === null ? [] : [RUNTIME];
  return { loops, starting, max_loops, memory, runtimes: [...claude, ...run.runtimes.map(([n]) => n)], signed_in: !("reason" in bearer) };
}

/**
 * Hold one of this machine's slots for the launch in progress, or refuse with `loop-no-capacity`. The
 * caller drops the ticket once the loop's session exists or the launch has failed.
 */
export async function takeSlot(run: Run, passed: number): Promise<Ticket> {
  const max_loops = capOf(run.home, passed);
  const ticket = takeTicket(run);
  try {
    const [loops, memory] = await Promise.all([countLoops(run), memoryPressure(run)]);
    const why = fullBecause({ loops, starting: ticket.older, max_loops, memory });
    if (why !== null) stop(block("loop-no-capacity", `this machine has no room for another loop: ${why}`, "Wait for a loop to finish, end finished ones with 'eris loop reap', or raise max_loops (docs/LOOP.md#capacity).", 3));
    return ticket;
  } catch (e) {
    ticket.drop();
    throw e;
  }
}
