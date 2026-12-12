/**
 * acp.ts — `eris acp <tpm|loop|review>`: an ACP agent on stdio that runs its sessions on OpenCode
 * (proxy.ts, docs/WORKBENCH.md).
 *
 * stdout carries ACP frames only. The verb ends 0 when its host closes stdin; 3 with a failure block
 * when there is no runtime, the named doctrine does not read, or the runtime ends first. Signed out it
 * says so in one INFO line and runs all the same.
 */

import { appendFileSync, chmodSync, closeSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ErisError, fn, HeraCli } from "@sibylline-labs/hera/cli";
import { ACP_ROLES, type AcpRole } from "eris/gates-contract";
import { bindRows, heraCtx, nodeRunner, openDuplex, readEnv, sanitizeDisplay, VERSION, type VerbContext, type VerbHandler, withoutBearers } from "../../src/cli/gateway";
import { loadContext, loadDoctrine, signedIn } from "./context";
import plugin, { type AcpDefaults } from "./index";
import { runProxy } from "./proxy";
import { findRuntime } from "./runtime";
import { AcpSanitizer } from "./sanitizer";

const { readVerbArgs, groupArgs } = bindRows(plugin.rows);

const USAGE = `Usage: eris acp <command>

Agents a Linear Workbench coding worker runs over stdio. 'eris workbench setup'
registers them; you do not start one by hand. See docs/WORKBENCH.md.

Commands:
  loop     Work one issue to a pull request
  tpm      Coordinate a project's work
  review   Review a pull request without changing it
`;

/** How long the runtime has to leave by itself once the session is over. */
const CLOSE_GRACE_MS = 3000;

const Args = Schema.Struct({
  role: Schema.Literals(ACP_ROLES),
  doctrine: Schema.optionalKey(Schema.String),
  trace: Schema.optionalKey(Schema.String),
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
  const runtime = yield* findRuntime(ctx.env);
  const git = { runner: nodeRunner, env: ctx.env };
  const doctrineFlag = a.doctrine === undefined ? undefined : resolve(cwd, a.doctrine);
  const input = { ctx, defaults, git, home, doctrineFlag };
  if (doctrineFlag !== undefined) yield* loadDoctrine({ ...input, cwd }, cwd);
  const trace = a.trace === undefined ? () => {} : yield* openTrace(resolve(cwd, a.trace));
  const login = yield* signedIn(ctx.env, home, cwd);
  if (!login) note("INFO", "standalone: nobody is signed in to eris, so no gate receipts are recorded ('eris login' turns them on)");
  const child = yield* openDuplex(runtime.argv, { cwd, env: withoutBearers(ctx.env), graceMs: CLOSE_GRACE_MS }).pipe(
    Effect.mapError((e) =>
      ErisError.precondition("acp-runtime-missing", {
        what: `${runtime.path} could not be started (${e.errno})`,
        fix: "Run 'opencode --version'; reinstall OpenCode if it does not answer (https://opencode.ai/docs).",
        docs: "docs/ERRORS.md#acp-runtime-missing",
      }),
    ),
  );
  yield* runProxy({
    role: a.role,
    version: VERSION,
    runtimeLabel: runtime.label,
    host: process.stdin,
    toHost: (line) => void ctx.stdout.write(line),
    runtime: child,
    context: (dir) => loadContext({ ...input, cwd: dir }),
    signedIn: login,
    warn: (line) => note("WARN", line),
    trace,
  }).pipe(Effect.ensuring(Effect.sync(() => void process.stdin.destroy())));
});

const run = (role: AcpRole, flags: { readonly "--doctrine"?: string | undefined; readonly "--trace"?: string | undefined }, ctx: VerbContext, defaults: AcpDefaults): Promise<number> =>
  HeraCli.verb({ name: `eris acp ${role}`, slug: "acp-usage", args: Args, handler: (a) => Effect.scoped(session(a, ctx, defaults)) }).run(
    { role, ...(flags["--doctrine"] === undefined ? {} : { doctrine: flags["--doctrine"] }), ...(flags["--trace"] === undefined ? {} : { trace: flags["--trace"] }) },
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
