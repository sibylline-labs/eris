/**
 * subcommands.ts — `eris gate monotone`, `schema` and `remediate`, composed under `eris gate` through
 * `GateDefaults.subcommands` (plugins/index.ts; rows in index.ts).
 *
 * They sit on that seam, not in the plugin's built-in list, so a distribution that composes its own
 * subcommand of the same name keeps it. Each runs as an Effect; its `ErisError` crosses to the gate
 * handler as the `GateFailure` that handler renders, slug, text and exit unchanged.
 */

import { homedir } from "node:os";
import { resolve } from "node:path";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { ErisError, fn } from "@sibylline-labs/hera/cli";
import {
  AUDIT_TTL,
  type ContractFailure,
  DEFAULT_AUDIT_TTL,
  DEFAULT_CHANGE_BUDGET,
  DEFAULT_RUNG,
  DEFAULT_RUNGS,
  DEFAULT_SEVERITY_FLOOR,
  DOOR_CLASS,
  DoorLadder,
  explainDocument,
  GATE_BLOCKING_SEVERITIES,
  GATE_FINDING_SEVERITIES,
  GATE_FINDING_STATUSES,
  GATE_REMEDIATE_TRIGGERS,
  GATE_REVIEW_EFFORTS,
  GATE_REVIEW_REPORT_SCHEMA,
  GateProfiles,
  GateReviewReportV1,
  LEDGER_KEY,
  REMEDIATE_GATE,
  type RemediateTrigger,
  SURFACE_NAME,
  SurfacesFile,
  U_CLASS_CEILING,
  UNLOCK_GATE,
} from "eris/gates-contract";
import { type CheckFinding, nodeRunner, type NoteCheck, ok, readArgs, renderFailureBlock, shownWord, type VerbContext, type VerbHandler, withCheckRun, withoutBearers } from "../../src/cli/gateway";
import { GateFailure } from "./failure";
import { doctrineFileOf, type GateDeps, resolveActorWith } from "./gate";
import { liveGit } from "./git";
import { GATE_SUBCOMMAND_ROWS, type GateDefaults, type GateSubcommandPath } from "./index";
import { doorSignoffMandateCommands } from "./mandate";
import { remediateGate } from "./remediate-run";
import { judgeGateMonotone } from "./sdk-helpers";

/** One remediation round's launch, as `eris loop launch` takes it. */
export interface RoundLaunch {
  readonly loop: string;
  readonly issue: string;
  readonly cwd: string;
  readonly runtime?: string | undefined;
  readonly model: string | undefined;
  readonly runtimeFlags?: Readonly<Record<string, string>>;
  readonly reportTo: string;
  readonly caller: string;
  readonly context: string;
  readonly force: boolean;
  readonly unclaimed: boolean;
}

/** Launches a round's loop session and answers its id; a refusal is thrown. */
export type LaunchRound = (ctx: VerbContext, input: RoundLaunch, where: { readonly home: string; readonly cwd: string }) => Promise<{ readonly session: string }>;

const toErisError = (f: ContractFailure): ErisError => {
  const fields = { what: f.what, fix: f.fix, docs: f.docs };
  if (f.exit === 1) return ErisError.operational(f.slug, fields);
  return f.exit === 2 ? ErisError.usage(f.slug, fields) : ErisError.precondition(f.slug, fields);
};

/** Run `eff` for the gate handler: its value, or its `ErisError` thrown as a `GateFailure`; a defect is rethrown as is. */
async function runForGate<A>(eff: Effect.Effect<A, ErisError>): Promise<A> {
  const exit = await Effect.runPromiseExit(eff);
  if (Exit.isSuccess(exit)) return exit.value;
  const err = Cause.findErrorOption(exit.cause);
  if (err._tag !== "Some") throw Cause.squash(exit.cause);
  const e = err.value;
  throw new GateFailure({
    slug: String(e.slug),
    what: e.what,
    fix: e.fix ?? "",
    docs: e.docs ?? `docs/ERRORS.md#${String(e.slug)}`,
    exit: e.exitCode === 1 ? 1 : e.exitCode === 2 ? 2 : 3,
  });
}

/** The door-class ladder file as Draft 2020-12 JSON Schema, plus the class grammar and default rungs. */
export function ladderJsonSchema(): Record<string, unknown> {
  return {
    ...explainDocument(DoorLadder, Schema.toJsonSchemaDocument(DoorLadder)),
    "x-eris-ladder": { door_class: DOOR_CLASS.source, ceiling: U_CLASS_CEILING, default_rung: DEFAULT_RUNG, default_rungs: DEFAULT_RUNGS },
  };
}

/** `GateProfiles` as Draft 2020-12 JSON Schema (`eris gate schema profiles`). */
export function profilesJsonSchema(): Record<string, unknown> {
  return Schema.toJsonSchemaDocument(GateProfiles) as unknown as Record<string, unknown>;
}

/**
 * `SurfacesFile` as a Draft 2020-12 JSON Schema document, plus `x-eris-surfaces`
 * carrying the regex patterns and defaults that JSON Schema alone does not state.
 */
export function surfacesJsonSchema(): Record<string, unknown> {
  return {
    ...explainDocument(SurfacesFile, Schema.toJsonSchemaDocument(SurfacesFile)),
    "x-eris-surfaces": {
      surface_name: SURFACE_NAME.source,
      unlock_gate: UNLOCK_GATE.source,
      audit_ttl: AUDIT_TTL.source,
      ledger: LEDGER_KEY.source,
      defaults: {
        severity_floor: DEFAULT_SEVERITY_FLOOR,
        audit_ttl: DEFAULT_AUDIT_TTL,
        change_budget: DEFAULT_CHANGE_BUDGET,
      },
    },
  };
}

/** `GateReviewReportV1` as Draft 2020-12 JSON Schema plus `x-eris-review-report` contract metadata. */
export function reviewReportJsonSchema(): Record<string, unknown> {
  return {
    ...Schema.toJsonSchemaDocument(GateReviewReportV1),
    "x-eris-review-report": {
      schema: GATE_REVIEW_REPORT_SCHEMA,
      efforts: GATE_REVIEW_EFFORTS,
      severities: GATE_FINDING_SEVERITIES,
      blocking_severities: GATE_BLOCKING_SEVERITIES,
      statuses: GATE_FINDING_STATUSES,
      verdict_field: "forbidden",
      refutation_endorser:
        "refuted_by or agreed_by, neither the raiser (raised_by when its own independent recorded report on the gate carries the same finding row, else reviewer.actor) nor author.actor; the reviewer, a second independent reviewer whose own recorded report on the gate marks it refuted, a server-stamped direct-root review:endorse MandateStamp on gate-receipt@v3, or (before Mandate/prose cutover) a passing human-grant receipt's actor",
    },
  };
}

const line = (path: GateSubcommandPath): string => `eris ${path} ${GATE_SUBCOMMAND_ROWS[path].usage}`;

/** A missing or invalid flag: the `gate-usage` block and exit 1. */
function refuseUsage(ctx: VerbContext, what: string, path: GateSubcommandPath): number {
  ctx.stderr.write(renderFailureBlock({ slug: "gate-usage", what, fix: `usage: ${line(path)}`, docs: "docs/ERRORS.md#gate-usage" }, ctx.erisDir));
  return 1;
}

const REMEDIATE_USAGE = `Usage: ${line("gate remediate")}

The doctrine remediation loop. Run it after 'eris gate check'
exits 3 on the gate --on names. When the active posture's policy.remediate.on
names it, launch one loop round on the issue ('eris loop launch <loop>
--issue <KEY> --context <findings>') up to policy.remediate.max_rounds, and
record a remediate receipt naming the round and the findings it carried. Past
the bound, record a BLOCKING hand-off receipt (the human signs off with every
round's report) and exit 3.

  --issue        The issue key (ABC-123)
  --on           Trigger: final-gates-fail or unlock-gate-fail
  --doctrine     The doctrine file (default: the org's pulled doctrine)
  --cwd          Checkout to launch the round against (default: cwd)
  --actor        Actor recording the remediate receipt (default: session:<id>)

stdout: one tab-separated row ('remediate\\toff|nothing|pending|launched|hand-off\\t...').
`;

const SCHEMA_USAGE = `Usage: ${line("gate schema")}

Print a gate file contract as JSON Schema (Draft 2020-12).

  profiles       The --profiles file (default)
  ladder         The --ladder file
  review-report  The --review-report frontmatter (review-report@1)
  surfaces       The .claude/surfaces.yml surface registry
`;

const MONOTONE_USAGE = `Usage: ${line("gate monotone")}

Compare .claude/surfaces.yml, its vocabularies, its review skills and every
JSON file the root eris.yaml lists under ratchets: at the merge-base of
--base and HEAD against the working tree (untracked files included).
Tightening exits 0; widening exits 3 unless all governance edits are committed
at HEAD and --issue has a passing head-bound human-granted surface-widen
receipt naming the widened rows.

  --base         Base git ref or commit to compare against (required)
  --registry     Repo-relative registry path (default .claude/surfaces.yml)
  --issue        Issue carrying any head-bound human-granted surface-widen receipt
`;

const CONTRACTS: Record<string, () => Record<string, unknown>> = {
  profiles: profilesJsonSchema,
  ladder: ladderJsonSchema,
  "review-report": reviewReportJsonSchema,
  surfaces: surfacesJsonSchema,
};

/** Shared check for an edited offline policy tree so no subcommand runs past `doctrine-local-modified`. */
const checkOfflineTree = (defaults: GateDefaults, deps: GateDeps) =>
  fn("Gate.checkOfflineTree")(function* (ctx: VerbContext, issue?: string) {
    if (defaults.pulled === undefined) return null;
    const req = { ...(deps.cwd !== undefined ? { cwd: deps.cwd } : {}), ...(deps.home !== undefined ? { home: deps.home } : {}), ...(issue !== undefined ? { issue } : {}) };
    const outcome = yield* Effect.promise(() => defaults.pulled!(ctx, req));
    return outcome.ok ? outcome.value : yield* Effect.fail(toErisError(outcome.failure));
  });

/** Build-level options for `remediateHandler`. */
export interface RemediateOptions {
  /** Runtimes this build can launch; absent leaves `remediate.runtime.default` unchanged. */
  readonly runtimes?: ReadonlyArray<string> | undefined;
}

/** `eris gate remediate`, with what the build supplies; `deps` is what a test substitutes. */
export function remediateHandler(defaults: GateDefaults, launch: LaunchRound, deps: GateDeps = {}, opts: RemediateOptions = {}): VerbHandler {
  const offline = checkOfflineTree(defaults, deps);
  const remediateEff = fn("Gate.remediate")(function* (args: string[], ctx: VerbContext) {
    const a = readArgs(GATE_SUBCOMMAND_ROWS, "gate remediate", args, ctx, { help: REMEDIATE_USAGE });
    if (a === null) return 0;
    const f = a.flags;
    const missing = (["--issue", "--on"] as const).filter((k) => f[k] === undefined);
    if (missing.length > 0) return refuseUsage(ctx, `gate remediate: missing ${missing.join(", ")}`, "gate remediate");
    const on = f["--on"]!;
    if (!(GATE_REMEDIATE_TRIGGERS as readonly string[]).includes(on)) {
      return yield* ErisError.usage("gate-usage", {
        what: `gate remediate: --on ${on}: not ${GATE_REMEDIATE_TRIGGERS.join(" or ")}`,
        fix: `usage: ${line("gate remediate")}`,
        docs: "docs/ERRORS.md#gate-usage",
      });
    }
    const pulled = yield* offline(ctx, f["--issue"]);
    const cwd = resolve(deps.cwd ?? process.cwd(), f["--cwd"] ?? ".");
    const home = deps.home ?? ctx.env.HOME ?? homedir();
    const who = yield* Effect.promise(() => resolveActorWith(defaults, { flag: f["--actor"], g: liveGit(ctx.env), cwd }));
    const now = (deps.now ?? (() => new Date()))();
    const out = yield* remediateGate({
      issue: f["--issue"]!,
      trigger: on as RemediateTrigger,
      doctrine: doctrineFileOf(pulled, f["--doctrine"], cwd),
      cwd,
      git: { runner: nodeRunner, env: withoutBearers(ctx.env) },
      home,
      actor: who.actor,
      actorInfo: who.actorInfo,
      now,
      ctx,
      gateDefaults: defaults,
      gateDeps: deps,
      launch,
      runtimes: opts.runtimes,
    });
    switch (out.kind) {
      case "off":
      case "nothing":
        ctx.stdout.write(`remediate\t${out.kind}\t${out.why}\n`);
        return 0;
      case "pending":
        ctx.stdout.write(`remediate\tpending\t${out.n}/${out.max}\t${out.session}\n`);
        return 0;
      case "launched":
        ctx.stdout.write(`remediate\tlaunched\t${out.n}/${out.max}\t${out.session}\t${out.comment}\n`);
        if (out.fallbackFrom !== undefined) {
          ctx.stderr.write(`WARN remediate.runtime.default is unset (${out.fallbackFrom}) and this build lacks ${out.fallbackFrom.split("/")[0]}; falling back to ${out.runtime}\n`);
        }
        ok(`launched remediation round ${out.n}/${out.max} on ${f["--issue"]!} (${out.runtime}, session ${out.session})`, ctx.stderr);
        return 0;
      case "hand-off": {
        ctx.stdout.write(`remediate\thand-off\t${out.max}/${out.max}\t${out.comment}\n`);
        const cmds = doorSignoffMandateCommands({ gate: REMEDIATE_GATE, issue: f["--issue"]!, door: REMEDIATE_GATE, verdict: "PASS", artifact: "<note>" });
        const fix = out.mandateRequired
          ? `A human reads the rounds and signs off with a direct-root passkey mandate:\n  ${cmds.requestCmd}\n  ${cmds.recordCmd}`
          : `A human reads the rounds and signs off: eris gate record remediate --issue ${f["--issue"]!} --verdict PASS --artifact <note> --authorized "<name> asked: <request>"`;
        return yield* ErisError.precondition("gate-remediate-exhausted", {
          what: `${f["--issue"]!}: remediation stopped at max_rounds ${out.max}${out.recorded ? "" : " (hand-off already recorded)"}; receipt ${out.comment} lists every round's report`,
          fix,
          docs: "docs/ERRORS.md#gate-remediate-exhausted",
        });
      }
    }
  });
  return (args, ctx) => runForGate(remediateEff(args, ctx));
}

/** `eris gate schema`, with what the build supplies; `deps` is what a test substitutes. */
export function schemaHandler(defaults: GateDefaults = {}, deps: GateDeps = {}): VerbHandler {
  const offline = checkOfflineTree(defaults, deps);
  const schemaEff = fn("Gate.schema")(function* (args: string[], ctx: VerbContext) {
    const a = readArgs(GATE_SUBCOMMAND_ROWS, "gate schema", args, ctx, { help: SCHEMA_USAGE });
    if (a === null) return 0;
    yield* offline(ctx);
    const [name = "profiles"] = a.pos;
    const contract = Object.hasOwn(CONTRACTS, name) ? CONTRACTS[name] : undefined;
    if (contract === undefined) return refuseUsage(ctx, `gate schema: no contract '${shownWord(name)}' (profiles, ladder, review-report, surfaces)`, "gate schema");
    ctx.stdout.write(`${JSON.stringify(contract(), null, 2)}\n`);
    return 0;
  });
  return (args, ctx) => runForGate(schemaEff(args, ctx));
}

/** `eris gate monotone`, with what the build supplies; `deps` is what a test substitutes. */
export function monotoneHandler(defaults: GateDefaults = {}, deps: GateDeps = {}): VerbHandler {
  const offline = checkOfflineTree(defaults, deps);
  const monotoneEff = fn("Gate.monotone")(function* (args: string[], ctx: VerbContext, note: NoteCheck) {
    const a = readArgs(GATE_SUBCOMMAND_ROWS, "gate monotone", args, ctx, { help: MONOTONE_USAGE });
    if (a === null) return 0;
    const f = a.flags;
    if (f["--base"] === undefined) return refuseUsage(ctx, "gate monotone: missing --base", "gate monotone");
    yield* offline(ctx, f["--issue"]);
    const wider: CheckFinding[] = [];
    yield* Effect.tryPromise({
      try: () =>
        judgeGateMonotone(
          ctx,
          defaults,
          {
            base: f["--base"]!,
            registry: f["--registry"] ?? ".claude/surfaces.yml",
            registryExplicit: f["--registry"] !== undefined,
            ...(f["--issue"] !== undefined ? { issue: f["--issue"] } : {}),
            out: (l) => {
              ctx.stdout.write(`${l}\n`);
              const [scope = "", , , verdict] = l.split("\t");
              if (verdict === "wider") wider.push({ slug: `${scope}-wider` });
            },
            err: (l) => ctx.stderr.write(`${l}\n`),
          },
          deps,
        ),
      catch: (err) => err,
    }).pipe(
      Effect.catch((err) => {
        if (!(err instanceof GateFailure)) return Effect.die(err);
        if (err.failure.slug === "gate-monotone-wider") note({ tool: "eris-gate-monotone", verdict: "fail", findings: wider });
        return Effect.fail(toErisError(err.failure));
      }),
    );
    note({ tool: "eris-gate-monotone", verdict: "pass", findings: [] });
    return 0;
  });
  return (args, ctx) => withCheckRun(ctx, (note) => runForGate(monotoneEff(args, ctx, note)), { home: deps.home, cwd: deps.cwd, fetch: deps.fetch });
}

/** The three handlers, with what the build supplies; `deps` is what a test substitutes. */
export function gateSubcommands(defaults: GateDefaults, launch: LaunchRound, deps: GateDeps = {}): Readonly<Record<"monotone" | "schema" | "remediate", VerbHandler>> {
  return {
    monotone: monotoneHandler(defaults, deps),
    schema: schemaHandler(defaults, deps),
    remediate: remediateHandler(defaults, launch, deps),
  };
}
