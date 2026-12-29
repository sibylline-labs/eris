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
 *  - the host's failure keeps its slug and exit code; its WARN lines are relayed;
 *  - an origin's userinfo is dropped on the host, before anything is printed.
 */

import { statSync } from "node:fs";
import { basename, relative } from "node:path";
import * as Schema from "effect/Schema";
import { BusSessionId } from "eris/bus-contract";
import { readEnv } from "../../src/cli/plugin";
import { RexCoords, RUNTIME } from "./claims";
import { type Run, runChild } from "./deps";
import { block, launchFailed, type LoopBlock, stop, usage } from "./failure";
import { type HostRun, type RemoteHost, resolveHost, runOnHost, unusable } from "./host";
import type { Launched } from "./launch";
import { mainCheckout, sessionName } from "./names";
import { writePointer } from "./pointers";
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

/** The checkout on the host that stands for `--cwd`. */
async function checkoutOn(run: Run, host: RemoteHost, cwd: string): Promise<string> {
  const here = isDir(cwd);
  let origin: string | null = null;
  let paths = [cwd];
  if (here) {
    const r = await runChild(run, ["git", "remote", "get-url", "origin"], { cwd });
    origin = r.kind === "exited" && r.code === 0 ? originKey(r.stdout) : null;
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

/** The host's failure as this verb's own: the slug and fix its block names, else its last words. */
function refusalOf(host: string, r: HostRun): LoopBlock {
  const exit = r.code === 2 || r.code === 3 ? r.code : 1;
  const m = /^ERROR ([\s\S]*?)\nslug: ([a-z0-9-]+)\n((?:fix: .*\n)*)/m.exec(r.stderr);
  // A flag its parser does not know is refused before anything runs there.
  const unread = m === null ? /^ERROR Unknown flag '(--[a-z-]+)'/m.exec(r.stderr) : null;
  if (unread !== null) return block("loop-host-unusable", `eris on ${host} is too old for this launch: it does not know ${unread[1]!}`, `Run 'eris update' on ${host}, then re-run.`, 3);
  if (m === null) {
    const said = (r.stderr.trim() || r.stdout.trim()).slice(-2000);
    return block("loop-launch-failed", `the launch on ${host} failed (rc=${r.code})${said === "" ? "" : `: ${said}`}`, `Run 'eris doctor' on ${host}, fix what it names, then re-run.`, exit);
  }
  const fix = m[3]!.split("\n").flatMap((l) => (l.startsWith("fix: ") ? [l.slice("fix: ".length)] : [])).join("\n");
  return { slug: m[2]!, what: `on ${host}: ${m[1]!}`, fix: fix === "" ? `Fix it on ${host}, then re-run.` : `On ${host}: ${fix}`, docs: `docs/ERRORS.md#${m[2]!}`, exit };
}

/** Launch the loop on the Rex host `o.label` and record where it runs. */
export async function launchOnHost(run: Run, o: HostLaunch): Promise<Launched> {
  const host = await resolveHost(run, o.label);
  const cwd = await checkoutOn(run, host, o.cwd);
  const unknown = "a loop may have started there and hold its claim";
  const r = await runOnHost(run, host, launchArgv(run, o, cwd), LAUNCH_TIMEOUT_S, (why, look) =>
    stop(block("loop-launch-failed", `${why}: ${unknown}`, `Look before you relaunch: '${look}', then 'eris loop status' on ${host.label}.`, 1)),
  );
  for (const line of r.stderr.split("\n")) if (line.startsWith("WARN ")) run.warn(`${host.label}: ${line.slice("WARN ".length)}`);
  if (r.code !== 0) return stop(refusalOf(host.label, r));
  const reply = decodeOr(Reply, parseJson(r.stdout));
  if (reply === null) return launchFailed(`the launch on ${host.label} printed no receipt this build can read, and ${unknown}`);
  const { rex: there, ...rest } = reply;
  // The host names its server by its own socket; from here it is reached by the label.
  const rex: RexCoords | undefined = there === undefined ? undefined : { ...there, server: host.label };
  writePointer(run, {
    issue: reply.issue,
    loop: reply.slug,
    name: sessionName(reply.slug, reply.issue),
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
