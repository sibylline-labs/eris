/**
 * handlers.ts — `eris yak issue|suggest|fatal`,
 * loaded only when `eris yak` dispatches (the manifest is ./index.ts).
 *
 * A thin dispatcher over the yak core (./yak.ts, `runYak`): this file
 * owns the group usage, the unknown-verb block, and the per-call environment
 * the core reads; the core owns each verb's grammar, its `--help`, and every
 * receipt / warn / failure rendering. The three verbs share one body, so they
 * share this one file rather than one file per sub.
 *
 * Invariants:
 *   - `ERIS_OUTPUT` carries the global `--output` (already stripped from argv)
 *     into the core, which reads it from its env.
 *   - `ERIS_YAK_SHELL_ID` is the pid of the caller's shell: the shim `exec`s
 *     bun, so this process's parent IS that shell. It is the
 *     `shell:<pid>` execution_id rung (plugins/yak/yak-identity.ts), constant across
 *     every call from one terminal so idempotency converges outside Claude Code.
 *   - A dependency the checkout cannot resolve WARNS and exits 0
 *     (`yak-deps-not-installed`), as a missing token does: the command that
 *     reports a broken harness must not become one more thing that stops the
 *     agent. Under `--output json` it is the bare record on stdout, stderr empty.
 */

import { homedir } from "node:os";
import { CliExit, type Flag, groupArgs, renderFailureBlock, type VerbContext } from "../../src/cli/plugin";
import type { HookOutcome, ApplyHook } from "./extension";
import plugin from "./index";
import type { YakExtendedPath, YakExtensions } from "./points";
import { flagLines } from "./usage";

/** What `yakPlugin({ extends })` hands its handler: the extended rows and the specs behind them. */
export interface YakExtended {
  readonly rows: typeof plugin.rows;
  readonly specs: YakExtensions;
}

type RunYak = typeof import("./yak").runYak;

export interface YakVerbDeps {
  /** The caller's shell pid. Defaults to this process's parent. */
  ppid?: number;
  cwd?: string;
  /** Loads the core. Injected to exercise an uninstalled dependency. */
  load?: () => Promise<RunYak>;
  extended?: YakExtended;
}

/** The hooks on `path` for the flags a command line gave, or undefined when nothing extends it. */
function binder(extended: YakExtended | undefined, path: YakExtendedPath, ctx: VerbContext): ((flags: Readonly<Record<string, unknown>>) => Promise<HookOutcome<ApplyHook>>) | undefined {
  const spec = extended?.specs[path];
  return spec === undefined ? undefined : async (flags) => (await import("./extension")).bindExtension(path, spec, flags, ctx);
}

/** The group usage's flag block: each spelling, then its description lines. */
const USAGE_FLAGS: readonly (readonly [string, ...string[]])[] = [
  ["--summary <text>", "required, <= 200 chars"],
  ["--body <text> | --body-file <path|->", "required (- reads stdin)"],
  ["--evidence <text> | --evidence-file <path|->", "optional, <= 20000 chars"],
  ["--repro <command>", "optional, <= 2000 chars — a repro command", "stored with the cluster"],
  ["--repo <owner/name>", "optional, repeatable — a target repo this", "report concerns; auto-derived from this", "process's own git remote when omitted"],
  ["--no-redact", "skip the secret-scrub pass (loud warning)"],
];

/** Every description starts two columns past the longest spelling. */
const USAGE_COLUMN = Math.max(...USAGE_FLAGS.map(([flag]) => flag.length)) + 2;
const usageLines = ([flag, ...lines]: readonly [string, ...string[]]): string => lines.map((line, i) => `  ${(i === 0 ? flag : "").padEnd(USAGE_COLUMN)}${line}\n`).join("");

/** The group usage, `added` (an extension's flag lines) ahead of `--no-redact`. */
const yakUsage = (added = ""): string => `Usage: eris yak <command>

Commands:
  issue     A harness/tooling defect, confirmed or suspected
  suggest   An improvement to the harness: a missing capability or a better way of working
  fatal     The harness itself is broken

  status    Whether this org has a destination for its yaks; with an id, where one
            vendor report stands and its checkpoints
  ready     Whether this machine can file yaks, with when to file (always exits 0;
            a SessionStart hook runs it)
  reports   This org's own vendor reports with their Linear state
  clusters  This org's most-reported recent yak clusters (--days 7|30, --limit, --min-sightings)
  metrics   This org's daily yak intake over a window (--days 7|30|90)
  show      One cluster or observation in full, by id
  retry     Requeue one failed observation (an org admin's)
  checkpoint
            Record where a vendor report stands (the vendor's own org)
  discover  The Linear teams, projects, states and labels it can file into
  config    Read or set that destination (get, set)

${USAGE_FLAGS.slice(0, -1).map(usageLines).join("")}${added}${usageLines(USAGE_FLAGS.at(-1)!)}
Setup: 'eris login' writes ~/.eris/yaks.json ({"url", "token"}, mode 0600;
the url defaults to https://api.sibylline.group); or export ERIS_YAKS_URL /
ERIS_YAKS_TOKEN. Until an admin sets a destination ('eris yak config set
--team <key>'), the org's yaks are accepted and parked.

Run 'eris yak <command> --help' for the full flag reference.
`;

export const YAK_USAGE = yakUsage();

/** The admin verbs (./yak-admin.ts and its siblings): `status`, `ready`, `reports`, `clusters`, `show`,
 *  `retry`, `checkpoint`, `discover`, `config get|set`.
 *  Null for a filing verb. A bare or unknown `config` word answers here. */
async function adminHandler(verb: string, rest: string[], ctx: VerbContext, extended: YakExtended | undefined): Promise<((deps: YakVerbDeps) => Promise<number>) | null> {
  if (verb !== "status" && verb !== "ready" && verb !== "reports" && verb !== "clusters" && verb !== "metrics" && verb !== "show" && verb !== "retry" && verb !== "checkpoint" && verb !== "discover" && verb !== "config") return null;
  let admin: typeof import("./yak-admin");
  try {
    admin = await import("./yak-admin");
  } catch (e) {
    if (isMissingPackage(e)) return async () => depsMissing(verb, ctx);
    throw e;
  }
  const adminDeps = (deps: YakVerbDeps) => (deps.cwd === undefined ? {} : { cwd: deps.cwd });
  if (verb === "status") return async (deps) => admin.runStatus(rest, ctx, adminDeps(deps));
  if (verb === "ready") return async (deps) => admin.runReady(rest, ctx, adminDeps(deps));
  if (verb === "reports") return async (deps) => (await import("./yak-reports")).runReports(rest, ctx, adminDeps(deps));
  if (verb === "clusters") return async (deps) => (await import("./yak-clusters")).runClusters(rest, ctx, { ...adminDeps(deps), rows: extended?.rows, bind: binder(extended, "yak clusters", ctx) });
  if (verb === "metrics") return async (deps) => (await import("./yak-clusters")).runMetrics(rest, ctx, adminDeps(deps));
  if (verb === "show") return async (deps) => (await import("./yak-clusters")).runShow(rest, ctx, adminDeps(deps));
  if (verb === "retry") return async (deps) => (await import("./yak-retry")).runRetry(rest, ctx, adminDeps(deps));
  if (verb === "checkpoint") return async (deps) => (await import("./yak-checkpoint")).runCheckpoint(rest, ctx, adminDeps(deps));
  if (verb === "discover") return async (deps) => admin.runDiscover(rest, ctx, adminDeps(deps));
  const c = groupArgs(plugin.rows, "yak config", rest);
  if ((c.kind === "bare" || c.kind === "help") && ctx.format === "json") {
    // The allow-list admits `config` for its json subs; the group itself has no rendering.
    return async () => {
      ctx.stderr.write(renderFailureBlock({ slug: "output-json-unsupported", what: "eris yak config has no JSON rendering", fix: "use: eris --output json yak config get" }, ctx.erisDir));
      throw new CliExit(1);
    };
  }
  if (c.kind === "bare" || c.kind === "help") {
    return async () => {
      ctx.stdout.write(CONFIG_USAGE);
      return 0;
    };
  }
  if (c.kind === "unknown") {
    return async () => {
      ctx.stderr.write(renderFailureBlock({ slug: "yak-unknown-verb", what: `unknown yak config command '${c.sub}'`, fix: "use one of: get, set" }, ctx.erisDir));
      throw new CliExit(1);
    };
  }
  return async (deps) => (c.sub === "get" ? admin.runConfigGet(c.rest, ctx, adminDeps(deps)) : admin.runConfigSet(c.rest, ctx, adminDeps(deps)));
}

const CONFIG_USAGE = `Usage: eris yak config <command>

Commands:
  get     Show where this org's yaks are filed
  set     Set where this org's yaks are filed (an org admin's):
          --team <id|key|name> [--project <id|name|none>] [--state <id|name|none>]
          [--labels <id|name,...>] [--auto-route-projects <true|false>]
          [--component-label-group <id|name|none>]
          [--verb-label <issue|suggest|fatal>=<id|name|none>]...
          [--new-issue-cap <n>] [--new-issue-window-minutes <n>]
          [--comments-per-cluster-cap <n>] [--fatal-urgent <true|false>]
          [--vendor-team <id|key|name|none>] [--vendor-project <id|name|none>]
          [--vendor-state <id|name|none>]

Names resolve against 'eris yak discover'. An org's first set needs --team.
`;

/** A bun "cannot resolve a package" error, read from its structured fields. */
function isMissingPackage(e: unknown): boolean {
  if (typeof e !== "object" || e === null) return false;
  const { code, specifier } = e as Record<string, unknown>;
  return (
    (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND") &&
    typeof specifier === "string" &&
    !/^(\.|\/|[a-z][a-z0-9+.-]*:)/i.test(specifier)
  );
}

function depsMissing(verb: string, ctx: VerbContext): number {
  const what = "eris's node_modules is missing (or incomplete) — 'eris yak' cannot run its TypeScript core without it";
  if (ctx.format === "json") {
    const record = { verb, delivered: false, redactions: { count: 0, classes: [], skipped: false }, error: { slug: "yak-deps-not-installed", reason: what } };
    ctx.stdout.write(`${JSON.stringify(record)}\n`);
  } else {
    ctx.stderr.write(renderFailureBlock({ slug: "yak-deps-not-installed", what, fix: `from ${ctx.erisDir}, run: bun install` }, ctx.erisDir));
  }
  return 0;
}

/** The flags an extension added to `path`: those its row has past the public one's. */
const addedFlags = (extended: YakExtended, path: YakExtendedPath): readonly Flag[] => (extended.rows[path].flags as readonly Flag[]).slice(plugin.rows[path].flags.length);

export async function runYakVerb(args: string[], ctx: VerbContext, deps: YakVerbDeps = {}): Promise<number> {
  const g = groupArgs(plugin.rows, "yak", args);
  if (g.kind === "bare" || g.kind === "help") {
    ctx.stdout.write(deps.extended === undefined ? YAK_USAGE : yakUsage(flagLines(addedFlags(deps.extended, "yak issue"), USAGE_COLUMN)));
    return 0;
  }
  if (g.kind === "unknown") {
    ctx.stderr.write(
      renderFailureBlock(
        { slug: "yak-unknown-verb", what: `unknown yak command '${g.sub}'`, fix: "use one of: issue, suggest, fatal, status, ready, reports, clusters, show, retry, checkpoint, discover, config\nrun 'eris yak --help' for the full command list" },
        ctx.erisDir,
      ),
    );
    throw new CliExit(1);
  }
  const verb = g.sub;
  const admin = await adminHandler(verb, g.rest, ctx, deps.extended);
  if (admin !== null) return admin(deps);

  const path = `yak ${verb}` as YakExtendedPath;
  let runYak: RunYak;
  try {
    runYak = await (deps.load ?? (async () => (await import("./yak")).runYak))();
  } catch (e) {
    if (isMissingPackage(e)) return depsMissing(verb, ctx);
    throw e;
  }

  const result = await runYak({
    argv: [verb, ...g.rest],
    env: {
      ...ctx.env,
      ERIS_DIR: ctx.erisDir,
      ERIS_OUTPUT: ctx.format,
      ERIS_YAK_SHELL_ID: String(deps.ppid ?? process.ppid),
    },
    home: ctx.env.HOME ?? homedir(),
    cwd: deps.cwd,
    ...(deps.extended === undefined ? {} : { extension: { rows: deps.extended.rows, added: addedFlags(deps.extended, path), bind: binder(deps.extended, path, ctx) } }),
  });
  if (result.stdout.length > 0) ctx.stdout.write(result.stdout);
  if (result.stderr.length > 0) ctx.stderr.write(result.stderr);
  return result.exitCode;
}
