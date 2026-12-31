/**
 * place.ts — `eris loop launch --host auto` and `eris loop capacity`: measure this machine and every Rex
 * host, rank the ones with room, and hand the launch to the least loaded (docs/LOOP.md#auto-placement).
 *
 * This file launches nothing itself. `launchAuto` is handed launch.ts's own launch as `place` and calls it
 * with a host's name, so a placed launch is the one `--host <that name>` runs.
 *
 * Invariants:
 *  - a host is measured by its own eris (`loop capacity`), all at once, each step under its own deadline; one
 *    that is asleep, unreachable or unfit is one line on stderr and never fails the launch;
 *  - every placed launch carries the cap, which its machine checks again before it claims, so a host that
 *    filled up since it was measured refuses and the next one is tried;
 *  - any other refusal ends the launch: a loop may exist by then, and a second must not;
 *  - a cloud run is started only when `overflow` says it was asked for, and only once no host took the loop.
 */

import * as Schema from "effect/Schema";
import { runPool } from "../../src/cli/plugin";
import { Capacity, capacityHere, fullBecause, type HostsPolicy, readHostsPolicy } from "./capacity";
import { checkoutOn, originOf } from "./delegate";
import { childEnv, type Run, which } from "./deps";
import { block, launchFailed, LoopFailure, stop } from "./failure";
import { erisOnHost, HOST_ALL, HOST_AUTO, HOST_DEMETER, HOST_LOCAL, listHosts, readyHost, resolveHost } from "./host";
import type { Launched } from "./launch";
import { oneLine } from "./names";
import { decodeOr, parseJson } from "./rex";

/** Hosts measured at once. */
const PROBE_POOL = 8;
/** What a sleeping host may cost a launch. */
const REACH_TIMEOUT_S = 4;
const CAPACITY_TIMEOUT_S = 30;
const WHY_MAX = 300;

/** A machine that answered, or why it was passed over. */
export type HostLoad = ({ readonly host: string } & Capacity & { readonly skipped?: string }) | { readonly host: string; readonly skipped: string };
type Measured = Extract<HostLoad, Capacity>;

/** Where `--host auto` put a loop, and what every machine said. */
export interface Placement {
  readonly host: string;
  readonly hosts: ReadonlyArray<HostLoad>;
}

const isMeasured = (l: HostLoad): l is Measured => "loops" in l;

/** The refusal in one line, less the host's name when it opens with it. */
const whyOf = (label: string, e: unknown): string => {
  if (!(e instanceof LoopFailure)) throw e;
  const what = oneLine(e.failure.what);
  return (what.startsWith(label) ? what.slice(label.length).replace(/^[:\s]+/, "") : what).slice(0, WHY_MAX);
};

const Reply = Schema.Struct({ hosts: Schema.Tuple([Capacity]) });

/** The load of the Rex host `label`, asked in its checkout of `cwd`'s repo (null: in its home), or a refusal. */
async function askHost(run: Run, bin: string, label: string, cwd: string | null, maxLoops: number | undefined): Promise<Measured> {
  const host = await readyHost(run, bin, label, label, REACH_TIMEOUT_S);
  const dir = cwd === null ? null : await checkoutOn(run, host, cwd);
  const caps = [readHostsPolicy(run.home).of(label).max_loops, maxLoops].filter((n) => n !== undefined);
  const r = await erisOnHost(run, host, {
    what: "a capacity check",
    argv: ["eris", "loop", "capacity", ...(caps.length === 0 ? [] : [`--max-loops=${Math.min(...caps)}`]), "--output=json"],
    cwd: dir,
    timeoutS: CAPACITY_TIMEOUT_S,
    unknown: "its load is unknown",
  });
  if (!r.ok) return stop(r.failure);
  const reply = decodeOr(Reply, parseJson(r.stdout)) ?? launchFailed("its load came back in a shape this build cannot read");
  return { ...reply.hosts[0], host: label };
}

/** The Rex hosts to measure; none, with a warning, when Rex is here and cannot list them. */
async function rexHosts(run: Run): Promise<{ readonly bin: string; readonly labels: ReadonlyArray<string> }> {
  if (which("rex", childEnv(run.env, run.scrub)) === null) return { bin: "", labels: [] };
  try {
    const { bin, labels } = await listHosts(run, "the Rex host list");
    const reserved = [HOST_LOCAL, HOST_DEMETER, HOST_AUTO, HOST_ALL];
    return { bin, labels: labels.filter((l) => !reserved.includes(l.toLowerCase())) };
  } catch (e) {
    run.warn(`eris loop: only this machine is considered: ${whyOf("", e)}`);
    return { bin: "", labels: [] };
  }
}

/** This machine's load. */
export const measureHere = async (run: Run, maxLoops?: number, cwd = run.cwd): Promise<Measured> => ({ host: HOST_LOCAL, ...(await capacityHere(run, maxLoops, cwd)) });

/** This machine and every Rex host, measured at once, this machine first. */
export async function measureAll(run: Run, cwd: string | null, maxLoops?: number): Promise<ReadonlyArray<HostLoad>> {
  readHostsPolicy(run.home); // refused here, once, rather than on every host's line
  const { bin, labels } = await rexHosts(run);
  return runPool([null, ...labels], PROBE_POOL, async (label): Promise<HostLoad> => {
    if (label === null) return measureHere(run, maxLoops, cwd ?? run.cwd);
    try {
      return await askHost(run, bin, label, cwd, maxLoops);
    } catch (e) {
      return { host: label, skipped: whyOf(label, e) };
    }
  });
}

/** One Rex host's load, or its refusal. */
export async function measureHost(run: Run, label: string, maxLoops?: number): Promise<HostLoad> {
  const host = await resolveHost(run, label);
  return askHost(run, host.bin, host.label, null, maxLoops);
}

/** Least loaded first: machines short of memory last, then the smaller share of the cap in use, then the order given. */
export function rank<L extends Pick<Capacity, "loops" | "starting" | "max_loops" | "memory">>(loads: ReadonlyArray<L>): ReadonlyArray<L> {
  const strained = (l: L): number => (l.memory === "warn" ? 1 : 0);
  const share = (l: L): number => (l.loops + l.starting) / l.max_loops;
  return [...loads].sort((a, b) => strained(a) - strained(b) || share(a) - share(b));
}

/** What the launch needs of a machine. */
interface Needs {
  readonly runtime: string;
  /** `--cwd`'s origin as `host/owner/repo`, or null when it has none. */
  readonly repo: string | null;
}

/** Why this launch cannot go to a machine that answered, or null when it can. */
function unfit(l: Measured, policy: HostsPolicy, needs: Needs): string | null {
  const p = policy.of(l.host);
  const full = fullBecause(l);
  if (full !== null) return full;
  if (!l.runtimes.includes(needs.runtime)) return `it cannot run ${needs.runtime} loops`;
  if (p.runtimes !== undefined && !p.runtimes.includes(needs.runtime)) return `hosts.json keeps ${needs.runtime} loops off it`;
  if (p.repos !== undefined && !p.repos.some((r) => needs.repo?.endsWith(`/${r.toLowerCase()}`))) return "hosts.json keeps this repo off it";
  return l.signed_in ? null : "it is not signed in to this repo's org";
}

const describe = (l: Measured): string => `${l.loops} of ${l.max_loops} loops${l.memory === null ? "" : `, memory ${l.memory}`}`;

export interface AutoLaunch {
  readonly cwd: string;
  readonly runtime: string;
  /** `--max-loops`, which lowers every machine's cap. */
  readonly maxLoops: number | undefined;
  /** Whether a paid cloud run may take the loop when no host does. */
  readonly overflow: boolean;
  /** This build can start the runtime only in the cloud, so no machine is measured. */
  readonly cloudOnly: boolean;
  /** Launch on the host so named, with its cap; `HOST_DEMETER` takes none. */
  readonly place: (host: string, maxLoops: number | undefined) => Promise<Launched>;
}

/** Launch on the least loaded machine that takes the loop, else in the cloud when that was asked for, else refuse. */
export async function launchAuto(run: Run, o: AutoLaunch): Promise<Launched> {
  const policy = readHostsPolicy(run.home);
  const [loads, repo] = await Promise.all([o.cloudOnly ? [] : measureAll(run, o.cwd, o.maxLoops), originOf(run, o.cwd)]);
  const skipped = new Map<string, string>();
  const skip = (host: string, why: string): void => {
    skipped.set(host, why);
    run.warn(`eris loop: skipped ${host}: ${why}`);
  };
  const fit: Measured[] = [];
  for (const l of loads) {
    const why = isMeasured(l) ? unfit(l, policy, { runtime: o.runtime, repo }) : l.skipped;
    if (why !== null) skip(l.host, why);
    else if (isMeasured(l)) fit.push(l);
  }
  const placed = (r: Launched, host: string): Launched => ({
    ...r,
    placement: { host, hosts: loads.map((l) => (skipped.has(l.host) ? { ...l, skipped: skipped.get(l.host)! } : l)) },
  });
  for (const l of rank(fit)) {
    run.ctx.stderr.write(`eris loop: --host auto picked ${l.host} (${describe(l)})\n`);
    try {
      return placed(await o.place(l.host, l.max_loops), l.host);
    } catch (e) {
      if (!(e instanceof LoopFailure) || e.failure.slug !== "loop-no-capacity") throw e;
      skip(l.host, "it filled up before the loop could start");
    }
  }
  if (o.overflow) {
    run.ctx.stderr.write(`eris loop: ${o.cloudOnly ? `this build runs ${o.runtime} loops only in the cloud` : "no host of yours can take this loop"}, so --host auto is starting a paid cloud run\n`);
    return placed(await o.place(HOST_DEMETER, undefined), HOST_DEMETER);
  }
  return stop(
    block(
      "loop-no-capacity",
      `no host can take this loop: ${[...skipped].map(([host, why]) => `${host}: ${why}`).join("; ")}`,
      "Wait for a loop to finish, end finished ones with 'eris loop reap', raise max_loops (docs/LOOP.md#capacity), or name a host with --host, which has no cap.",
      3,
    ),
  );
}

/** `loop capacity`'s text: one line a machine. */
export const loadLine = (l: HostLoad): string => {
  if (!isMeasured(l)) return `${l.host} · skipped: ${l.skipped}`;
  const full = fullBecause(l);
  return `${l.host} · ${describe(l)}${l.starting > 0 ? ` · ${l.starting} starting` : ""} · ${full === null ? "room" : `no room: ${full}`}`;
};
