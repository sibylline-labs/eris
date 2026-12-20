/**
 * workbench.ts — `eris workbench <command>`: register the Eris agents with the Linear coding worker
 * (worker.ts), and say whether they will work (docs/WORKBENCH.md).
 *
 * Each agent is a custom ACP target whose command is this eris, `acp <role>`: the absolute path of
 * the program running now, so a worker started with a short PATH still finds it.
 *
 * Exit status: 0 on success; 1 when `doctor` finds a failing check (the report is on stdout, as
 * `eris skills lint` prints its findings); 2 on bad arguments; 3 with a failure block otherwise.
 */

import { homedir } from "node:os";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ErisError, fn, HeraCli } from "@sibylline-labs/hera/cli";
import { ACP_ROLES, type AcpRole } from "eris/gates-contract";
import { bindRows, clearWorkbenchSessions, heraCtx, readEnv, nodeRunner, type Runner, sanitizeDisplay, selfArgv, type VerbContext, type VerbHandler } from "../../src/cli/gateway";
import plugin, { type WorkbenchDefaults } from "./index";
import { type AcpTarget, addFolder, agentsStatus, droppedKeys, findWorker, readTargets, setTarget, targetName, unsetTarget, type Worker, workerMissing, workerStatus } from "./worker";

const { readVerbArgs, groupArgs } = bindRows(plugin.rows);

const USAGE = `Usage: eris workbench <command>

Register the Eris agents (eris-tpm, eris-loop, eris-review) with the Linear
coding worker, so Linear Workbench offers them on this device. See docs/WORKBENCH.md.

Commands:
  setup [--targets tpm,loop,review] [--workspace-root <dir>] [--yes]
                 Register the agents (asks once; --yes when not at a terminal)
  status         The worker, the runtime and which agents are registered
  uninstall [--targets tpm,loop,review]
                 Remove the Eris agents; no other agent is touched
  doctor         Check everything a session needs, with the fix for each failure
`;

export interface WorkbenchDeps {
  readonly runner?: Runner;
  /** The answer to the one confirmation; a terminal prompt on stderr when absent. */
  readonly confirm?: (question: string) => Promise<boolean>;
  readonly cwd?: string;
}

const INSTALL_RUNTIME = "Install OpenCode (https://opencode.ai/docs) and run 'opencode auth login', or install Claude Code and its ACP adapter ('npm install -g @agentclientprotocol/claude-agent-acp')";

const Roles = Schema.Array(Schema.Literals(ACP_ROLES)).check(Schema.makeFilter((a) => a.length > 0, { expected: "--targets as one or more of tpm, loop, review" }));
/** `--targets`' words, each once; the Schema judges them. */
const rolesIn = (flag: string | undefined): string[] => [...new Set((flag ?? ACP_ROLES.join(",")).split(",").map((r) => r.trim()).filter((r) => r !== ""))];

/** The command a target runs: this eris, `acp <role>`. */
export function targetFor(role: AcpRole, stored: Readonly<Record<string, unknown>> | undefined): AcpTarget {
  const [executable = "eris", ...rest] = selfArgv();
  const keep = stored?.allowUntrustedRefs;
  return { backend: "acp", executable, args: [...rest, "acp", role], ...(typeof keep === "boolean" ? { allowUntrustedRefs: keep } : {}) };
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const openWorker = fn("Workbench.open")(function* (ctx: VerbContext, deps: WorkbenchDeps) {
  const bin = findWorker(ctx.env);
  if (bin === null) return yield* workerMissing();
  return { bin, runner: deps.runner ?? nodeRunner, env: ctx.env } satisfies Worker;
});

const ttyConfirm = (question: string): Promise<boolean> =>
  new Promise((done) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    rl.question(`${question} [y/N] `, (a) => {
      rl.close();
      done(/^y(es)?$/i.test(a.trim()));
    });
  });

const askToConfirm = fn("Workbench.confirm")(function* (question: string, yes: boolean, deps: WorkbenchDeps) {
  if (yes) return;
  const ask = deps.confirm ?? (process.stdin.isTTY ? ttyConfirm : undefined);
  const refused = (what: string) => ErisError.precondition("workbench-confirm-required", { what, fix: "Re-run at a terminal and answer y, or pass --yes.", docs: "docs/ERRORS.md#workbench-confirm-required" });
  if (ask === undefined) return yield* refused("setup changes which commands the worker runs, and there is no terminal to confirm it at");
  if (!(yield* Effect.promise(() => ask(question)))) return yield* refused("not confirmed; nothing was changed");
});

const write = (ctx: VerbContext, rows: ReadonlyArray<ReadonlyArray<string>>, json: unknown): void =>
  void ctx.stdout.write(ctx.format === "json" ? `${JSON.stringify(json)}\n` : rows.map((r) => `${r.map(sanitizeDisplay).join("\t")}\n`).join(""));

// --- setup ---------------------------------------------------------------------------------------

const SetupArgs = Schema.Struct({ roles: Roles, root: Schema.optionalKey(Schema.String), yes: Schema.Boolean });

const setup = fn("Workbench.setup")(function* (a: typeof SetupArgs.Type, ctx: VerbContext, defaults: WorkbenchDefaults, deps: WorkbenchDeps) {
  const w = yield* openWorker(ctx, deps);
  if (defaults.agents !== undefined && (yield* Effect.promise(() => defaults.agents!.runtime(ctx.env))) === null) {
    return yield* ErisError.precondition("acp-runtime-missing", {
      what: "no coding agent for the Eris agents to run on: neither 'opencode' nor 'claude-agent-acp' is on PATH or in their usual install directories",
      fix: `${INSTALL_RUNTIME}, then re-run.`,
      docs: "docs/ERRORS.md#acp-runtime-missing",
    });
  }
  const status = yield* workerStatus(w);
  const stored = yield* readTargets(status.configPath);
  const plan = a.roles.map((role) => {
    const name = targetName(role);
    const target = targetFor(role, stored[name]);
    const state = stored[name] === undefined ? "added" : same(stored[name], target) ? "unchanged" : "updated";
    return { role, name, target, state, dropped: stored[name] === undefined ? [] : droppedKeys(stored[name]) };
  });
  const root = a.root === undefined ? undefined : resolve(deps.cwd ?? process.cwd(), a.root);
  const changes = plan.filter((p) => p.state !== "unchanged");
  if (changes.length > 0 || root !== undefined) {
    for (const p of changes) for (const k of p.dropped) ctx.stderr.write(`WARN ${p.name} holds '${sanitizeDisplay(k)}', which setup cannot keep: it is set again without it\n`);
    const command = [changes[0]?.target.executable ?? "", ...(changes[0]?.target.args ?? [])].join(" ");
    const what = [...(changes.length > 0 ? [`register ${changes.map((p) => p.name).join(", ")}; their sessions run '${command.replace(/acp \w+$/, "acp <role>")}'`] : []), ...(root === undefined ? [] : [`let sessions read and change everything in ${root}`])];
    yield* askToConfirm(`The Linear coding worker will ${what.join(", and ")}. Go ahead?`, a.yes, deps);
  }
  for (const p of changes) yield* setTarget(w, p.role, p.target);
  const folder = root === undefined ? undefined : (yield* addFolder(w, root)) ? "added" : "unchanged";
  if (!status.running) ctx.stderr.write("WARN the worker is not running: open Linear Desktop (Workbench) to start it; the agents appear once it does\n");
  write(
    ctx,
    [...plan.map((p) => [p.state, p.name]), ...(root === undefined ? [] : [[folder!, root]])],
    { targets: plan.map((p) => ({ name: p.name, state: p.state, command: [p.target.executable, ...(p.target.args ?? [])] })), ...(root === undefined ? {} : { folder: { path: root, state: folder } }) },
  );
});

// --- uninstall -----------------------------------------------------------------------------------

const uninstall = fn("Workbench.uninstall")(function* (roles: ReadonlyArray<AcpRole>, ctx: VerbContext, deps: WorkbenchDeps) {
  const w = yield* openWorker(ctx, deps);
  const stored = yield* readTargets((yield* workerStatus(w)).configPath);
  const done: { name: string; state: "removed" | "absent" }[] = [];
  for (const role of roles) {
    const name = targetName(role);
    if (stored[name] === undefined) done.push({ name, state: "absent" });
    else {
      yield* unsetTarget(w, role);
      done.push({ name, state: "removed" });
    }
  }
  clearWorkbenchSessions(readEnv(ctx.env, "HOME") ?? homedir(), roles);
  write(ctx, done.map((d) => [d.state, d.name]), { targets: done });
});

// --- status and doctor ---------------------------------------------------------------------------

const look = fn("Workbench.look")(function* (ctx: VerbContext, defaults: WorkbenchDefaults, deps: WorkbenchDeps) {
  const w = yield* openWorker(ctx, deps);
  const status = yield* workerStatus(w);
  const stored = yield* readTargets(status.configPath);
  const runtime = defaults.agents === undefined ? undefined : yield* Effect.promise(() => defaults.agents!.runtime(ctx.env));
  const targets = ACP_ROLES.map((role) => {
    const name = targetName(role);
    const s = stored[name];
    return { role, name, state: s === undefined ? "absent" : same(s, targetFor(role, s)) ? "registered" : "stale" } as const;
  });
  return { w, status, runtime, targets };
});

const statusVerb = fn("Workbench.statusVerb")(function* (ctx: VerbContext, defaults: WorkbenchDefaults, deps: WorkbenchDeps) {
  const { w, status, runtime, targets } = yield* look(ctx, defaults, deps);
  const rt = runtime === undefined ? "unchecked" : (runtime?.path ?? "missing");
  write(ctx, [["worker", w.bin, status.buildId, status.running ? "running" : "stopped"], ["runtime", runtime?.name ?? "-", rt], ...targets.map((t) => [t.name, t.state])], {
    worker: { path: w.bin, build: status.buildId, running: status.running, config: status.configPath },
    runtime: runtime === undefined || runtime === null ? null : { name: runtime.name, path: runtime.path },
    targets: targets.map(({ name, state }) => ({ name, state })),
  });
});

interface Check {
  readonly check: string;
  readonly ok: boolean;
  readonly detail: string;
  readonly fix?: string | undefined;
}

const doctor = fn("Workbench.doctor")(function* (ctx: VerbContext, defaults: WorkbenchDefaults, deps: WorkbenchDeps) {
  const { w, status, runtime, targets } = yield* look(ctx, defaults, deps);
  const checks: Check[] = [{ check: "worker", ok: status.running, detail: `${w.bin} ${status.buildId} ${status.running ? "running" : "stopped"}`, fix: "Open Linear Desktop (Workbench) to start the worker." }];
  if (runtime !== undefined) checks.push({ check: "runtime", ok: runtime !== null, detail: runtime === null ? "neither opencode nor claude-agent-acp found" : `${runtime.name} ${runtime.path}`, fix: `${INSTALL_RUNTIME}.` });
  const registered = targets.filter((t) => t.state !== "absent");
  for (const t of targets) if (t.state !== "registered") checks.push({ check: t.name, ok: t.state === "absent" && registered.length > 0, detail: t.state === "absent" ? "not registered" : "registered with another eris command", fix: "Run 'eris workbench setup'." });
  if (registered.length > 0) {
    const agents = yield* agentsStatus(w);
    for (const t of registered) {
      const a = agents[t.name];
      const ok = a?.signedIn === true && a.error === undefined;
      checks.push({ check: `${t.name} handshake`, ok, detail: ok ? "answers the worker" : (a?.error ?? (a === undefined ? "the worker does not list it" : "not ready")), fix: "Run 'eris workbench doctor' again once the runtime is signed in ('opencode auth login', or 'claude' for Claude Code); '--trace <file>' on the target's command records the frames." });
    }
  }
  if (defaults.agents !== undefined) {
    const d = yield* Effect.promise(() => defaults.agents!.doctrine(ctx, deps.cwd ?? process.cwd()));
    checks.push(d.ok ? { check: "doctrine", ok: true, detail: d.doctrine } : { check: "doctrine", ok: false, detail: d.what, fix: d.fix });
  }
  write(
    ctx,
    checks.flatMap((c) => [[c.ok ? "ok" : "FAIL", c.check, c.detail], ...(c.ok || c.fix === undefined ? [] : [["", `fix: ${c.fix}`]])]),
    { ok: checks.every((c) => c.ok), checks: checks.map((c) => ({ check: c.check, ok: c.ok, detail: c.detail, ...(c.ok ? {} : { fix: c.fix }) })) },
  );
  return checks.every((c) => c.ok);
});

// --- dispatch ------------------------------------------------------------------------------------

const NoArgs = Schema.Struct({});

/** `eris workbench`, checking the agents through `defaults`. */
export const workbenchHandler =
  (defaults: WorkbenchDefaults, deps: WorkbenchDeps = {}): VerbHandler =>
  async (args, ctx) => {
    const g = groupArgs("workbench", args);
    if (g.kind === "bare" || g.kind === "help") return (ctx.stdout.write(USAGE), 0);
    if (g.kind === "unknown") return (ctx.stderr.write(`ERROR Unknown workbench command: ${sanitizeDisplay(g.sub)}\n`), 1);
    const verb = <A, I>(sub: string, schema: Schema.Codec<A, I>, raw: unknown, body: (a: A) => Effect.Effect<unknown, ErisError>) =>
      HeraCli.verb({ name: `eris workbench ${sub}`, slug: "workbench-usage", args: schema, handler: (a) => Effect.asVoid(body(a)) }).run(raw as never, heraCtx(ctx, deps.cwd));
    switch (g.sub) {
      case "setup": {
        const a = readVerbArgs("workbench setup", g.rest, ctx);
        if (a === null) return 0;
        const raw = { roles: rolesIn(a.flags["--targets"]), yes: a.flags["--yes"], ...(a.flags["--workspace-root"] === undefined ? {} : { root: a.flags["--workspace-root"] }) };
        return verb("setup", SetupArgs, raw, (p) => setup(p, ctx, defaults, deps));
      }
      case "uninstall": {
        const a = readVerbArgs("workbench uninstall", g.rest, ctx);
        if (a === null) return 0;
        const Args = Schema.Struct({ roles: Roles });
        return verb("uninstall", Args, { roles: rolesIn(a.flags["--targets"]) }, (p) => uninstall(p.roles, ctx, deps));
      }
      case "status": {
        const row = defaults.statusRow ?? "workbench status";
        if (bindRows({ [row]: plugin.rows["workbench status"] }).readVerbArgs(row, g.rest, ctx) === null) return 0;
        return verb("status", NoArgs, {}, () => statusVerb(ctx, defaults, deps));
      }
      case "doctor": {
        if (readVerbArgs("workbench doctor", g.rest, ctx) === null) return 0;
        let healthy = true;
        const code = await verb("doctor", NoArgs, {}, () => doctor(ctx, defaults, deps).pipe(Effect.tap((ok) => Effect.sync(() => void (healthy = ok)))));
        return code !== 0 ? code : healthy ? 0 : 1;
      }
    }
  };
