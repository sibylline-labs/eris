/**
 * checks.ts — what `eris workbench` asks of this plugin: is there a runtime, and does the doctrine a
 * session would run under read. Answered as plain outcomes, since the asking plugin cannot import
 * this one; plugins/index.ts joins them.
 */

import { homedir } from "node:os";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { fn } from "@sibylline-labs/hera/cli";
import { nodeRunner, readEnv, type VerbContext } from "../../src/cli/gateway";
import { loadContext } from "./context";
import type { AcpDefaults } from "./index";
import { findRuntime } from "./runtime";

/** The runtime a session would run on when none is named, or null. */
export const runtimePath = fn("Acp.runtimePath")(function* (env: VerbContext["env"]) {
  const r = yield* Effect.result(findRuntime(env));
  return Result.isFailure(r) ? null : { name: r.success.name, path: r.success.path };
});

/** The doctrine a session in `cwd` runs under, or why it does not read. */
export const doctrineCheck = fn("Acp.doctrineCheck")(function* (defaults: AcpDefaults, ctx: VerbContext, cwd: string) {
  const r = yield* Effect.result(loadContext({ ctx, defaults, cwd, home: readEnv(ctx.env, "HOME") ?? homedir(), git: { runner: nodeRunner, env: ctx.env } }));
  return Result.isFailure(r) ? ({ ok: false, what: r.failure.what, fix: r.failure.fix ?? "Run 'eris doctrine check'." } as const) : ({ ok: true, doctrine: r.success.doctrine } as const);
});

/** Both checks as the promises `WorkbenchDefaults.agents` takes. */
export const workbenchChecks = (defaults: AcpDefaults) => ({
  runtime: (env: VerbContext["env"]) => Effect.runPromise(runtimePath(env)),
  doctrine: (ctx: VerbContext, cwd: string) => Effect.runPromise(doctrineCheck(defaults, ctx, cwd)),
});
