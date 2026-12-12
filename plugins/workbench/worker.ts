/**
 * worker.ts — the Linear coding worker's own CLI (`linear-local-coding-worker`), as `eris workbench`
 * uses it: where it is installed, its status, its agents, and its settings.
 *
 * Invariants:
 *  - every write is the worker's `settings set|unset`, at a pointer this module builds from an
 *    `AcpRole`: `/targets/eris-tpm`, `/targets/eris-loop` or `/targets/eris-review`, and the folder list
 *    `/locations/folders`, which only grows here. No other setting is written;
 *  - a target is written whole: the worker refuses `args` at its own pointer and hides it from
 *    `settings get`, so what a target holds is read from the settings file the worker names;
 *  - every call has a deadline, and output that does not decode is `workbench-worker-failed`.
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ErisError, fn } from "@sibylline-labs/hera/cli";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import * as Result from "effect/Result";
import type { AcpRole } from "eris/gates-contract";
import { readEnv, type Runner, sanitizeDisplay } from "../../src/cli/gateway";

type Env = Readonly<Record<string, string | undefined>>;

export const WORKER_BIN = "linear-local-coding-worker";
/** `agents status` starts every enabled agent to ask it; the others answer at once. */
const STATUS_TIMEOUT_MS = 120_000;
const CALL_TIMEOUT_MS = 30_000;

/** A custom agent as the worker stores one. */
export const AcpTarget = Schema.Struct({
  backend: Schema.Literal("acp"),
  executable: Schema.String,
  args: Schema.optionalKey(Schema.Array(Schema.String)),
  allowUntrustedRefs: Schema.optionalKey(Schema.Boolean),
});
export type AcpTarget = typeof AcpTarget.Type;

/** The keys a custom agent may hold through the worker's CLI. */
const TARGET_KEYS = new Set(["backend", "executable", "args", "allowUntrustedRefs"]);

const WorkerStatus = Schema.Struct({ buildId: Schema.String, running: Schema.Boolean, configPath: Schema.String });
const Saved = Schema.Struct({ saved: Schema.Boolean, error: Schema.optionalKey(Schema.String) });
const Got = Schema.Struct({ found: Schema.optionalKey(Schema.Boolean), value: Schema.optionalKey(Schema.Unknown), error: Schema.optionalKey(Schema.String) });
const Agent = Schema.Struct({ enabled: Schema.optionalKey(Schema.Boolean), signedIn: Schema.optionalKey(Schema.Boolean), error: Schema.optionalKey(Schema.String) });
const Agents = Schema.Struct({ agents: Schema.Record(Schema.String, Agent) });
export type AgentState = typeof Agent.Type;
const Folders = Schema.Array(Schema.String);

/** The most known checkouts read from the worker's settings. */
const CHECKOUTS_MAX = 50;
const Checkouts = Schema.Struct({ vcs: Schema.optionalKey(Schema.Struct({ knownCheckouts: Schema.optionalKey(Schema.Array(Schema.String)) })) });
const readCheckouts = HeraSchema.decodeResult(Checkouts);

/**
 * The repositories the worker knows on this machine (`vcs.knownCheckouts` in its settings file, where the
 * desktop app keeps it), read without starting the worker; empty when there is none or it does not read.
 */
export function knownCheckouts(env: Env): ReadonlyArray<string> {
  const file = join(readEnv(env, "HOME") ?? homedir(), ".linear", "local-coding-worker", "config.json");
  try {
    const r = readCheckouts(JSON.parse(readFileSync(file, "utf8")));
    return Result.isFailure(r) ? [] : (r.success.vcs?.knownCheckouts ?? []).filter((p) => p.startsWith("/")).slice(0, CHECKOUTS_MAX);
  } catch {
    return [];
  }
}

export const targetName = (role: AcpRole): `eris-${AcpRole}` => `eris-${role}`;

/** The worker's CLI on this machine, or null: PATH first, then where the desktop app installs it. */
export function findWorker(env: Env): string | null {
  const home = readEnv(env, "HOME") ?? homedir();
  const onPath = Bun.which(WORKER_BIN, { PATH: readEnv(env, "PATH") ?? "" });
  if (onPath !== null) return onPath;
  const app = join("Linear Coding Worker.app", "Contents", "MacOS", WORKER_BIN);
  return [join(home, "Applications", app), join("/Applications", app)].find((p) => existsSync(p)) ?? null;
}

export const workerMissing = (): ErisError =>
  ErisError.precondition("workbench-worker-missing", {
    what: `the Linear coding worker is not installed: no '${WORKER_BIN}' on PATH or in the Linear Coding Worker app`,
    fix: "Install it from Linear Desktop (Settings > Workbench > This device), then re-run.",
    docs: "docs/ERRORS.md#workbench-worker-missing",
  });

const failed = (what: string, fix = "Run 'eris workbench doctor'; 'linear-local-coding-worker status' shows the worker's own view."): ErisError =>
  ErisError.precondition("workbench-worker-failed", { what, fix, docs: "docs/ERRORS.md#workbench-worker-failed" });

export interface Worker {
  readonly bin: string;
  readonly runner: Runner;
  readonly env: Env;
}

/** Run the worker's CLI and decode the first stdout line `schema` accepts. */
const call = fn("Workbench.call")(function* <A, I>(w: Worker, args: readonly string[], schema: Schema.Codec<A, I>, timeoutMs = CALL_TIMEOUT_MS) {
  const what = `${WORKER_BIN} ${args.slice(0, 2).join(" ")}`;
  const r = yield* Effect.promise(() => w.runner.run([w.bin, ...args], { timeoutMs, env: { ...w.env } }));
  if (r.kind === "timeout") return yield* failed(`${what} did not answer within ${Math.round(timeoutMs / 1000)}s`);
  if (r.kind === "spawn-failed") return yield* failed(`${what} could not start (${r.errno})`);
  const decode = HeraSchema.decodeResult(schema);
  for (const line of r.stdout.toString("utf8").split("\n")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    const d = decode(parsed);
    if (Result.isSuccess(d)) return d.success;
  }
  const said = r.stderr.toString("utf8").split("\n").find((l) => l.trim() !== "") ?? r.stdout.toString("utf8").split("\n")[0] ?? "";
  return yield* failed(`${what} gave no answer eris can read${said === "" ? "" : `: ${sanitizeDisplay(said).slice(0, 300)}`}`);
});

export const workerStatus = fn("Workbench.status")(function* (w: Worker) {
  return yield* call(w, ["status"], WorkerStatus);
});

/** What the settings file holds for each of our targets; absent ones are left out. */
export const readTargets = fn("Workbench.readTargets")(function* (configPath: string) {
  if (!existsSync(configPath)) return {} as Record<string, Readonly<Record<string, unknown>>>;
  const raw = yield* Effect.try({ try: () => JSON.parse(readFileSync(configPath, "utf8")) as unknown, catch: () => failed(`${configPath} is not valid JSON`, `Fix or remove ${configPath}; the worker reads the same file.`) });
  const targets = raw !== null && typeof raw === "object" ? (raw as Record<string, unknown>).targets : undefined;
  const out: Record<string, Readonly<Record<string, unknown>>> = {};
  if (targets === null || typeof targets !== "object") return out;
  for (const [name, t] of Object.entries(targets)) if (/^eris-(tpm|loop|review)$/.test(name) && t !== null && typeof t === "object") out[name] = t as Record<string, unknown>;
  return out;
});

/** The keys of a stored target that a whole-target write would drop. */
export const droppedKeys = (stored: Readonly<Record<string, unknown>>): string[] => Object.keys(stored).filter((k) => !TARGET_KEYS.has(k));

const saved = fn("Workbench.saved")(function* (what: string, r: typeof Saved.Type) {
  if (!r.saved) return yield* failed(`${what}: the worker refused it${r.error === undefined ? "" : `: ${sanitizeDisplay(r.error)}`}`);
});

export const setTarget = fn("Workbench.setTarget")(function* (w: Worker, role: AcpRole, target: AcpTarget) {
  const name = targetName(role);
  yield* saved(`registering ${name}`, yield* call(w, ["settings", "set", `/targets/${name}`, JSON.stringify(target), "--confirmed"], Saved));
});

export const unsetTarget = fn("Workbench.unsetTarget")(function* (w: Worker, role: AcpRole) {
  const name = targetName(role);
  yield* saved(`removing ${name}`, yield* call(w, ["settings", "unset", `/targets/${name}`], Saved));
});

/** Add `dir` to the folders sessions may work in; false when it was already there. */
export const addFolder = fn("Workbench.addFolder")(function* (w: Worker, dir: string) {
  const got = yield* call(w, ["settings", "get", "/locations/folders"], Got);
  if (got.error !== undefined) return yield* failed(`reading the worker's folders: ${sanitizeDisplay(got.error)}`);
  const current = got.found === true ? Result.getOrElse(HeraSchema.decodeResult(Folders)(got.value), () => [] as readonly string[]) : [];
  if (current.includes(dir)) return false;
  yield* saved(`adding the folder ${dir}`, yield* call(w, ["settings", "set", "/locations/folders", JSON.stringify([...current, dir]), "--confirmed"], Saved));
  return true;
});

/** Each agent's sign-in, as the worker reports it after starting it. */
export const agentsStatus = fn("Workbench.agents")(function* (w: Worker) {
  return (yield* call(w, ["agents", "status"], Agents, STATUS_TIMEOUT_MS)).agents;
});
