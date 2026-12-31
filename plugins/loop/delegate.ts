/**
 * delegate.ts — `eris loop launch --host <rex-host>`: run the whole launch on another machine and keep
 * a pointer to it here (docs/LOOP.md#hosts).
 *
 * Order: the host is found and answers (host.ts) → the repo's checkout there is found → that host's
 * `eris loop launch` runs with every operand → its reply is read → the pointer is written.
 *
 * Invariants:
 *  - the host's eris is the only one that claims, spawns, binds and moves the issue; nothing here
 *    writes tracker state or this machine's claim ledger;
 *  - a checkout stands for `--cwd` only when its `origin` is the same repo; a path that does not exist
 *    here is the operator's word for a directory on the host and is passed as it is;
 *  - every refusal before the launch command is sent leaves no claim anywhere;
 *  - an origin's userinfo is dropped on the host, before anything is printed.
 */

import { statSync } from "node:fs";
import { basename, relative } from "node:path";
import * as Schema from "effect/Schema";
import { BusSessionId } from "eris/bus-contract";
import { readEnv } from "../../src/cli/plugin";
import { RexCoords, RUNTIME } from "./claims";
import { type Run, runChild } from "./deps";
import { launchFailed, stop, usage } from "./failure";
import { erisOnHost, type RemoteHost, resolveHost, runOnHost, unusable } from "./host";
import type { Launched } from "./launch";
import { mainCheckout, sessionName } from "./names";
import { dropPointer, listPointers, writePointer } from "./pointers";
import { decodeOr, parseJson } from "./rex";
import type { LoopRuntimeFlags } from "./runtime";

/** A launch pulls the org's policy, may read a PR with gh, and binds the claim, each under its own deadline there. */
const LAUNCH_TIMEOUT_S = 300;
const PROBE_TIMEOUT_S = 30;

/** The launch's operands, normalised, for the host's `eris loop launch`. */
export interface HostLaunch {
  readonly label: string;
  readonly slug: string;
  /** The issue key or yak id as typed: the host resolves it. */
  readonly issue: string;
  readonly cwd: string;
  readonly runtime: string;
  readonly model: string | undefined;
  readonly flags: LoopRuntimeFlags;
  readonly multiplexer: string;
  readonly rexSession: string;
  readonly reportTo: string | undefined;
  readonly caller: string | undefined;
  readonly callerSession: string | undefined;
  readonly context: string | undefined;
  readonly stackPr: number | undefined;
  readonly force: boolean;
  readonly unclaimed: boolean;
  /** The cap the host checks before it claims; undefined for none. */
  readonly maxLoops: number | undefined;
}

/** The reply of the host's `eris loop launch --output json`. */
const Reply = Schema.Struct({
  issue: Schema.String,
  slug: Schema.String,
  session: Schema.String,
  runtime: Schema.String,
  model: Schema.String,
  claimId: Schema.optionalKey(Schema.String),
  yak: Schema.optionalKey(Schema.String),
  stackOn: Schema.optionalKey(Schema.Struct({ pr: Schema.Number, head: Schema.String, base: Schema.String, url: Schema.String })),
  rex: Schema.optionalKey(RexCoords),
});

const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** A remote URL as `host/path`, lowercase, less its scheme, userinfo, port and `.git`: one key for the ssh and https forms of a repo. */
export function originKey(url: string): string | null {
  const raw = url.trim();
  const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/@]*@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(raw) ?? /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)(.+)$/.exec(raw);
  if (m === null) return null;
  const path = m[2]!.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
  return path === "" ? null : `${m[1]!}/${path}`.toLowerCase();
}

/** Each directory among its arguments (`~/` is the host's home) with its origin, whether eris is there, then the host's clone map. */
const PROBE = `command -v eris >/dev/null 2>&1 && echo eris
for d in "$@"; do
  case $d in "~/"*) d=$HOME/\${d#"~/"} ;; esac
  [ -d "$d" ] || continue
  printf 'dir %s\\norigin %s\\n' "$d" "$(git -C "$d" remote get-url origin 2>/dev/null | sed 's#//[^/@]*@#//#')"
done
echo clones
cat "\${ERIS_CLONES_FILE:-$HOME/.eris/clones.json}" 2>/dev/null
exit 0`;

const Clones = Schema.Struct({ clones: Schema.Record(Schema.String, Schema.Unknown) });

interface Probed {
  readonly eris: boolean;
  readonly dirs: ReadonlyArray<{ readonly path: string; readonly origin: string | null }>;
  readonly clones: Readonly<Record<string, unknown>>;
}

async function probe(run: Run, host: RemoteHost, dirs: readonly string[]): Promise<Probed> {
  const r = await runOnHost(run, host, ["/bin/sh", "-c", PROBE, "sh", ...dirs], PROBE_TIMEOUT_S, (why, look) => unusable(`--host ${why}`, `See '${look}', then re-run. Nothing was launched.`));
  const [head = "", clones = ""] = r.stdout.split(/^clones$/m, 2);
  const found = [...head.matchAll(/^dir (.+)\norigin (.*)$/gm)].map((m) => ({ path: m[1]!, origin: originKey(m[2]!) }));
  return { eris: /^eris$/m.test(head), dirs: found, clones: decodeOr(Clones, parseJson(clones))?.clones ?? {} };
}

/** `cwd`'s origin as `originKey` spells it; null when it has none. */
export async function originOf(run: Run, cwd: string): Promise<string | null> {
  const r = await runChild(run, ["git", "remote", "get-url", "origin"], { cwd });
  return r.kind === "exited" && r.code === 0 ? originKey(r.stdout) : null;
}

/** The checkout on the host that stands for `--cwd`. */
export async function checkoutOn(run: Run, host: RemoteHost, cwd: string): Promise<string> {
  const here = isDir(cwd);
  let origin: string | null = null;
  let paths = [cwd];
  if (here) {
    origin = await originOf(run, cwd);
    if (origin === null) return usage(`--cwd ${cwd} has no origin remote to find it by on ${host.label}`, `Add its origin, or pass the checkout's path on ${host.label}.`);
    const underHome = (p: string): string[] => {
      const rel = relative(run.home, p);
      return rel === "" || rel.startsWith("..") ? [] : [`~/${rel}`];
    };
    paths = [...new Set([cwd, mainCheckout(cwd)].flatMap((p) => [p, ...underHome(p)]))];
  }
  const first = await probe(run, host, paths);
  if (!first.eris) return unusable(`--host ${host.label} has no eris on its login shell's PATH`, `Install eris on ${host.label} and run 'eris login' there, then re-run.`);
  const same = (p: Probed): string | undefined => p.dirs.find((d) => !here || d.origin === origin)?.path;
  const direct = same(first);
  if (direct !== undefined) return direct;
  if (!here) return usage(`--cwd ${JSON.stringify(cwd)} is not a directory here or on ${host.label}`);
  const name = basename(origin!);
  const mapped = Object.entries(first.clones).flatMap(([key, path]) => (typeof path === "string" && (key.toLowerCase() === name || basename(path).toLowerCase() === name) ? [path] : []));
  const byName = mapped.length === 0 ? undefined : same(await probe(run, host, mapped));
  if (byName !== undefined) return byName;
  return usage(
    `${host.label} has no checkout of ${origin} at --cwd's path, at that path under its home, or in its ~/.eris/clones.json`,
    `Clone the repo on ${host.label} at the same path, list it in ~/.eris/clones.json there, or pass its path on ${host.label} as --cwd.`,
  );
}

/** Where a launcher names its own bus session, the first set wins. */
const CALLER_ENVS = ["ERIS_SESSION_ID", "OPENCODE_SESSION_ID", "CLAUDE_CODE_SESSION_ID"] as const;

/** This process's own bus session: on the host nothing else says who launched the loop. */
function ownSession(run: Run): string | undefined {
  const id = CALLER_ENVS.map((n) => readEnv(run.env, n)?.trim() ?? "").find((v) => v !== "");
  return id !== undefined && Schema.is(BusSessionId)(id) ? id : undefined;
}

function launchArgv(run: Run, o: HostLaunch, cwd: string): string[] {
  const callerSession = o.callerSession ?? ownSession(run);
  const values: ReadonlyArray<readonly [string, string | undefined]> = [
    ["--cwd", cwd],
    ["--runtime", o.runtime === RUNTIME ? undefined : o.runtime],
    ["--model", o.model],
    ...Object.entries(o.flags),
    ["--multiplexer", o.multiplexer],
    ["--rex-session", o.rexSession],
    ["--report-to", o.reportTo],
    ["--caller", o.caller],
    ["--caller-session", callerSession],
    ["--context", o.context],
    ["--stack-on", o.stackPr?.toString()],
    ["--max-loops", o.maxLoops?.toString()],
  ];
  return [
    "eris",
    "loop",
    "launch",
    o.slug,
    o.issue.trim(),
    // Joined, so a value that starts with a dash stays a value.
    ...values.flatMap(([flag, value]) => (value === undefined ? [] : [`${flag}=${value}`])),
    ...(o.force ? ["--force"] : []),
    ...(o.unclaimed ? ["--unclaimed"] : []),
    "--output=json",
  ];
}

/** Launch the loop on the Rex host `o.label` and record where it runs. */
export async function launchOnHost(run: Run, o: HostLaunch): Promise<Launched> {
  const host = await resolveHost(run, o.label);
  const cwd = await checkoutOn(run, host, o.cwd);
  const verb = { what: "this launch", argv: launchArgv(run, o, cwd), cwd: null, timeoutS: LAUNCH_TIMEOUT_S, unknown: "a loop may have started there and hold its claim" };
  const r = await erisOnHost(run, host, verb);
  if (!r.ok) return stop(r.failure);
  const reply = decodeOr(Reply, parseJson(r.stdout));
  if (reply === null) return launchFailed(`the launch on ${host.label} printed no receipt this build can read, and ${verb.unknown}`);
  const { rex: there, ...rest } = reply;
  // The host names its server by its own socket; from here it is reached by the label.
  const rex: RexCoords | undefined = there === undefined ? undefined : { ...there, server: host.label };
  const name = sessionName(reply.slug, reply.issue);
  // An unforced launch is refused there while the loop's earlier session is at work, so that one has ended.
  if (!o.force) for (const p of listPointers(run.home)) if (p.host === host.label && p.name === name) dropPointer(run.home, p.session_id);
  writePointer(run, {
    issue: reply.issue,
    loop: reply.slug,
    name,
    runtime: reply.runtime,
    model: reply.model,
    session_id: reply.session,
    host: host.label,
    cwd,
    created_at: new Date(run.now()).toISOString().replace(/\.\d{3}Z$/, "+00:00"),
    ...(reply.claimId !== undefined ? { claim_id: reply.claimId } : {}),
    ...(rex !== undefined ? { rex } : {}),
  });
  return { ...rest, host: host.label, ...(rex !== undefined ? { rex } : {}) };
}
