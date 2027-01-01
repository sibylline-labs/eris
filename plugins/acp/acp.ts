/**
 * acp.ts — `eris acp <tpm|loop|review>`: an ACP agent on stdio that runs its sessions on OpenCode or
 * Claude Code (runtime.ts, proxy.ts, docs/WORKBENCH.md).
 *
 * The runtime is chosen once, when the agent starts: `--runtime`, else the doctrine's routing for the
 * role (`routing.roles.<role>.runtime`, then `routing.runtime`) for the directory the worker started it
 * in, else the first installed.
 *
 * stdout carries ACP frames only. The verb ends 0 when its host closes stdin; 3 with a failure block
 * when there is no runtime, the named doctrine does not read, or the runtime ends first. Signed out it
 * says so in one INFO line and runs all the same.
 */

import { appendFileSync, chmodSync, closeSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { ErisError, fn, HeraCli } from "@sibylline-labs/hera/cli";
import { ACP_ROLES, type AcpRole, gatesEndpoint, ROUTING_RUNTIMES } from "eris/gates-contract";
import { bindRows, heraCtx, nodeRunner, openDuplex, readEnv, repoRoot, resolveOrgBearer, sanitizeDisplay, VERSION, type VerbContext, type VerbHandler, withoutBearers } from "../../src/cli/gateway";
import { type ContextInput, loadContext, loadDoctrine, resolveLogin } from "./context";
import { type Door, headShaOf, recordSignoff, signHostsForGateway } from "./doors";
import plugin, { type AcpDefaults } from "./index";
import { runProxy } from "./proxy";
import { reviewScope } from "./pull-request";
import { publishReview, treeState } from "./review";
import { workbenchRegistry } from "./registry";
import { findRuntime } from "./runtime";
import { moveToStarted } from "./start";
import { AcpSanitizer } from "./sanitizer";
import { workspaceOf } from "./tpm";

const { readVerbArgs, groupArgs } = bindRows(plugin.rows);

const USAGE = `Usage: eris acp <command>

Agents a Linear Workbench coding worker runs over stdio. 'eris workbench setup'
registers them; you do not start one by hand. See docs/WORKBENCH.md.

Commands:
  loop     Work one issue to a pull request
  tpm      Coordinate a project's work
  review   Review a pull request without changing it; the doctrine picks the kind
`;

/** How long the runtime has to leave by itself once the session is over. */
const CLOSE_GRACE_MS = 3000;

const Args = Schema.Struct({
  role: Schema.Literals(ACP_ROLES),
  doctrine: Schema.optionalKey(Schema.String),
  trace: Schema.optionalKey(Schema.String),
  runtime: Schema.optionalKey(Schema.Literals(ROUTING_RUNTIMES)),
});

/** The runtime the doctrine routes `role` to, for the directory the agent started in; warns and returns undefined when it does not read. */
const routedRuntime = fn("Acp.routedRuntime")(function* (input: ContextInput, role: AcpRole, warn: (line: string) => void) {
  const root = (yield* repoRoot(input.git, input.cwd)) ?? input.cwd;
  const read = yield* Effect.result(loadDoctrine(input, root));
  if (Result.isFailure(read)) {
    warn(`could not read doctrine for runtime routing (${read.failure.slug}); falling back to default runtime`);
    return undefined;
  }
  const routing = read.success.policy?.routing;
  return routing?.roles?.[role]?.runtime ?? routing?.runtime;
});

/** Open the trace file owner-only before anything is written to it. */
const openTrace = fn("Acp.openTrace")(function* (file: string) {
  return yield* Effect.try({
    try: () => {
      closeSync(openSync(file, "a", 0o600));
      chmodSync(file, 0o600);
      return (direction: string, line: string): void => {
        appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), direction, frame: AcpSanitizer.traceLine(line).value })}\n`);
      };
    },
    catch: (e) =>
      ErisError.precondition("acp-trace-unwritable", {
        what: `cannot write the trace file ${file}: ${e instanceof Error ? e.message : "open failed"}`,
        fix: "Pass --trace a path in a directory you can write, or leave it out.",
        docs: "docs/ERRORS.md#acp-trace-unwritable",
      }),
  });
});

const session = fn("Acp.session")(function* (a: typeof Args.Type, ctx: VerbContext, defaults: AcpDefaults) {
  const home = readEnv(ctx.env, "HOME") ?? homedir();
  const cwd = process.cwd();
  const note = (level: "INFO" | "WARN", line: string): void => void ctx.stderr.write(`${level} ${sanitizeDisplay(line)}\n`);
  const git = { runner: nodeRunner, env: withoutBearers(ctx.env) };
  const doctrineFlag = a.doctrine === undefined ? undefined : resolve(cwd, a.doctrine);
  const input = { ctx, defaults, git, home, doctrineFlag };
  if (doctrineFlag !== undefined) yield* loadDoctrine({ ...input, cwd }, cwd);
  const runtime = yield* findRuntime(ctx.env, a.runtime ?? (yield* routedRuntime({ ...input, cwd }, a.role, (line) => note("WARN", line))));
  const known = a.role === "tpm" && defaults.checkouts !== undefined ? yield* Effect.promise(() => defaults.checkouts!(ctx.env)) : [];
  const trace = a.trace === undefined ? () => {} : yield* openTrace(resolve(cwd, a.trace));
  const login = yield* resolveLogin(ctx.env, home, cwd);
  if (!login.signedIn) note("INFO", "standalone: nobody is signed in to eris, so no gate receipts are recorded ('eris login' turns them on)");
  const child = yield* openDuplex(runtime.argv, { cwd, env: { ...withoutBearers(ctx.env), ...runtime.env }, graceMs: CLOSE_GRACE_MS }).pipe(
    Effect.mapError((e) =>
      ErisError.precondition("acp-runtime-missing", {
        what: `${runtime.path} could not be started (${e.errno})`,
        fix: `Run '${runtime.path}' by hand to see why; reinstall ${runtime.label} if it does not start.`,
        docs: "docs/ERRORS.md#acp-runtime-missing",
      }),
    ),
  );
  yield* runProxy({
    role: a.role,
    version: VERSION,
    runtimeName: runtime.name,
    runtimeLabel: runtime.label,
    host: process.stdin,
    toHost: (line) => void ctx.stdout.write(line),
    runtime: child,
    context: (dir, issue) => loadContext({ ...input, cwd: dir, issue }),
    signedIn: login.signedIn,
    signUrlHosts: signHostsForGateway(login.gatewayUrl),
    workspace: (dir) => workspaceOf(git, dir, known),
    snapshotHead: (dir: string) => headShaOf(git, dir),
    recordDoor: (door: Door, dir: string, expectedHead?: string | null) => recordSignoff({ door, cwd: dir, git, env: ctx.env, expectedHead }),
    reviewer: {
      scope: (dir, ref, c) => reviewScope({ runner: nodeRunner, env: ctx.env, git, cwd: dir }, ref, c),
      tree: (dir) => treeState({ git, cwd: dir }),
      publish: (dir, p) => publishReview({ runner: nodeRunner, env: ctx.env, git, cwd: dir }, p),
    },
    warn: (line) => note("WARN", line),
    registry: workbenchRegistry({
      home,
      role: a.role,
      runtime: runtime.name,
      env: ctx.env,
      runner: nodeRunner,
      now: () => Date.now(),
      ...(login.signedIn
        ? {
            started: async (issue: string) => {
              const bearer = await resolveOrgBearer({ home, env: { ...ctx.env }, cwd, surface: "tracker" });
              if ("reason" in bearer) return note("WARN", `could not move ${issue} to In Progress: ${bearer.reason}`);
              const ep = gatesEndpoint(bearer.value.url, bearer.value.token);
              if (!ep.ok) return note("WARN", `could not move ${issue} to In Progress: ${ep.failure.what}`);
              await moveToStarted(ep.value, issue, (line) => note("WARN", line));
            },
          }
        : {}),
    }),
    trace,
  }).pipe(Effect.ensuring(Effect.sync(() => void process.stdin.destroy())));
});

type Flags = { readonly "--doctrine"?: string | undefined; readonly "--trace"?: string | undefined; readonly "--runtime"?: string | undefined };

const run = (role: AcpRole, flags: Flags, ctx: VerbContext, defaults: AcpDefaults): Promise<number> =>
  HeraCli.verb({ name: `eris acp ${role}`, slug: "acp-usage", args: Args, handler: (a) => Effect.scoped(session(a, ctx, defaults)) }).run(
    {
      role,
      ...(flags["--doctrine"] === undefined ? {} : { doctrine: flags["--doctrine"] }),
      ...(flags["--trace"] === undefined ? {} : { trace: flags["--trace"] }),
      ...(flags["--runtime"] === undefined ? {} : { runtime: flags["--runtime"] }),
    } as never,
    heraCtx(ctx),
  );

/** `eris acp`, reading the org's pulled tree through `defaults`. */
export const acpHandler =
  (defaults: AcpDefaults): VerbHandler =>
  async (args, ctx) => {
    const g = groupArgs("acp", args);
    if (g.kind === "bare" || g.kind === "help") return (ctx.stdout.write(USAGE), 0);
    if (g.kind === "unknown") return (ctx.stderr.write(`ERROR Unknown acp command: ${sanitizeDisplay(g.sub)}\n`), 1);
    const a = readVerbArgs(`acp ${g.sub}`, g.rest, ctx);
    return a === null ? 0 : run(g.sub, a.flags, ctx, defaults);
  };
