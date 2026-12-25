/**
 * run.ts — `eris doctor` handler: parses flags through `bindRows`, runs usage
 * checks offline and (unless `--usage`) machine/org/repo checks with bounded
 * concurrency, optionally applies safe `--fix` repairs, and emits text or JSON.
 */

import { chmodSync, lstatSync, statSync } from "node:fs";
import { homedir } from "node:os";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { HeraCli, type ErisError } from "@sibylline-labs/hera/cli";
import { HeraSchema } from "@sibylline-labs/hera/core";
import {
  bindRows,
  checkForUpdate,
  DOCTOR_TIMEOUT_MS,
  erisHome,
  nearestErisYaml,
  readEnv,
  readYaksFileConfigSync,
  renderFailureBlock,
  runErisVerb,
  updateTarget,
  type VerbHandler,
} from "../../src/cli/gateway";
import {
  ALL_CHECKS,
  type Check,
  type DoctorDeps,
  type FileStat,
  type OrgFacts,
  type OrgRef,
  signedInOrgs,
  USAGE_CHECKS,
  type WhoamiInfo,
} from "./checks";
import { DOCTOR_ROWS } from "./index";
import { type AppliedRepair, buildReport, type Outcome, renderJson, renderText } from "./report";
import { analyzeUsage, type UsageDigest } from "./usage";

const { readVerbArgs } = bindRows(DOCTOR_ROWS);

const DOCTOR_POOL = 4;
const WHOAMI_TIMEOUT_MS = 10_000;
const DEFAULT_DAYS = 14;
const MAX_DAYS = 365;

const WhoamiJson = Schema.Struct({
  org_id: HeraSchema.OrgId,
  role: Schema.optionalKey(Schema.String),
});
const decodeWhoami = HeraSchema.decodeResult(WhoamiJson);

function statFile(path: string): FileStat | null {
  try {
    const ls = lstatSync(path);
    if (!ls.isSymbolicLink()) return { mode: ls.mode, isSymlink: false };
    try {
      return { mode: statSync(path).mode, isSymlink: true };
    } catch {
      return { mode: ls.mode, isSymlink: true };
    }
  } catch {
    return null;
  }
}

function parseDays(raw: string | undefined): { readonly ok: true; readonly days: number } | { readonly ok: false; readonly raw: string } {
  if (raw === undefined) return { ok: true, days: DEFAULT_DAYS };
  if (!/^\d+$/.test(raw.trim())) return { ok: false, raw };
  const n = Number(raw.trim());
  if (!Number.isInteger(n) || n < 1 || n > MAX_DAYS) return { ok: false, raw };
  return { ok: true, days: n };
}

function probeWhoami(deps: DoctorDeps, org: OrgRef): Effect.Effect<OrgFacts> {
  return Effect.promise(async (): Promise<OrgFacts> => {
    const res = await deps.runVerb(["whoami", "--output", "json"], {
      env: { ...deps.env, ERIS_ORG: org.id },
      timeoutMs: WHOAMI_TIMEOUT_MS,
      cwd: deps.cwd,
    });
    if (res.kind === "timeout") return { ...org, whoami: Result.fail(`eris whoami timed out after ${WHOAMI_TIMEOUT_MS}ms`) };
    if (res.kind !== "ok") {
      const stderrText = res.stderr.toString("utf8").trim();
      const firstLine = stderrText.split("\n")[0];
      const msg =
        firstLine && firstLine.length > 0
          ? firstLine
          : res.kind === "exit"
            ? `exited ${res.code}`
            : res.kind === "signal"
              ? `killed by ${res.signal}`
              : res.message;
      return { ...org, whoami: Result.fail(msg) };
    }
    try {
      const decoded = decodeWhoami(JSON.parse(res.stdout.toString("utf8")));
      if (Result.isFailure(decoded)) return { ...org, whoami: Result.fail("eris whoami returned unexpected JSON") };
      const info: WhoamiInfo = {
        orgId: decoded.success.org_id,
        ...(decoded.success.role !== undefined ? { role: decoded.success.role } : {}),
      };
      return { ...org, whoami: Result.succeed(info) };
    } catch {
      return { ...org, whoami: Result.fail("eris whoami returned invalid JSON") };
    }
  });
}

const bounded = <T, A>(items: readonly T[], f: (t: T) => Effect.Effect<A>): Effect.Effect<A[]> =>
  Effect.orDie(HeraCli.forEachBounded(items, f, { concurrency: DOCTOR_POOL }) as Effect.Effect<A[], ErisError>);

function runCheckSuite(deps: DoctorDeps, checks: readonly Check[], orgs: readonly OrgRef[]): Effect.Effect<Outcome[]> {
  return Effect.gen(function* () {
    const hasOrgChecks = checks.some((c) => c.scope === "org");
    const hasRepoChecks = checks.some((c) => c.scope === "repo");
    const facts = hasOrgChecks && orgs.length > 0 ? yield* bounded(orgs, (o) => probeWhoami(deps, o)) : [];
    const inRepo = hasRepoChecks && (yield* Effect.promise(() => nearestErisYaml(deps.cwd))) !== undefined;

    const units: Array<{ check: Check; org: OrgFacts | null }> = [];
    for (const check of checks) {
      if (check.scope === "usage" || check.scope === "machine") units.push({ check, org: null });
      else if (check.scope === "repo") {
        if (inRepo) units.push({ check, org: null });
      } else {
        for (const org of facts) units.push({ check, org });
      }
    }
    return yield* bounded(units, (u) => Effect.map(u.check.run({ deps, org: u.org }), (finding): Outcome => ({ ...u, finding })));
  });
}

const sameUnit = (a: Outcome, b: Outcome) => a.check.id === b.check.id && (a.org?.id ?? null) === (b.org?.id ?? null);

function applyRepairs(
  deps: DoctorDeps,
  checks: readonly Check[],
  orgs: readonly OrgRef[],
  plan: readonly Outcome[],
): Effect.Effect<{ readonly applied: AppliedRepair[]; readonly outcomes: Outcome[] }> {
  return Effect.gen(function* () {
    const errors = yield* Effect.forEach(plan, (before) =>
      Effect.map(Effect.result(before.check.repair!.apply({ deps, org: before.org })), (done) => (Result.isFailure(done) ? done.failure.what : null)),
    );
    const rerun = yield* runCheckSuite(deps, checks, orgs);
    const outcomes = rerun.map((o): Outcome => {
      const i = plan.findIndex((p) => sameUnit(p, o));
      const error = i < 0 ? null : errors[i]!;
      if (error === null || o.finding.status === "pass") return o;
      return {
        ...o,
        finding: { status: "fail", summary: `the repair failed: ${error}`, evidence: o.finding.evidence, ...(o.finding.fix !== undefined ? { fix: o.finding.fix } : {}) },
      };
    });
    const applied = plan.map((before, i): AppliedRepair => ({ before, after: outcomes.find((o) => sameUnit(o, before)) ?? before, error: errors[i]! }));
    return { applied, outcomes };
  });
}

export const runDoctor: VerbHandler = async (args, ctx) => {
  const parsed = readVerbArgs("doctor", args, ctx);
  if (parsed === null) return 0;

  const daysParsed = parseDays(parsed.flags["--days"]);
  if (!daysParsed.ok) {
    ctx.stderr.write(
      renderFailureBlock(
        {
          slug: "doctor-days-invalid",
          what: `--days must be a whole number between 1 and ${MAX_DAYS} (got "${daysParsed.raw}")`,
          fix: "Pass a positive integer, e.g. `eris doctor --days 14`",
          docs: "docs/ERRORS.md#doctor-days-invalid",
        },
        erisHome(ctx.env),
      ),
    );
    return 1;
  }

  const home = readEnv(ctx.env, "HOME") || homedir();
  const cwd = process.cwd();
  const claudeConfigDir = readEnv(ctx.env, "CLAUDE_CONFIG_DIR");
  const now = new Date();
  let cachedUsage: UsageDigest | undefined;

  const deps: DoctorDeps = {
    runVerb: (argv, opts) => runErisVerb(argv, opts),
    stat: statFile,
    chmod: (path, mode) => chmodSync(path, mode),
    yaks: () => readYaksFileConfigSync(home),
    usage: () => {
      cachedUsage ??= analyzeUsage({
        home,
        claudeConfigDir,
        days: daysParsed.days,
        projectFilter: parsed.flags["--project"],
        now,
      });
      return cachedUsage;
    },
    update: () => {
      const target = updateTarget(ctx.session?.cli.registry ?? {});
      return checkForUpdate({ target, env: ctx.env, lookup: true, timeoutMs: DOCTOR_TIMEOUT_MS });
    },
    now: () => now,
    home,
    cwd,
    env: ctx.env,
  };

  const usageOnly = parsed.flags["--usage"];
  const allOrgs = usageOnly ? [] : signedInOrgs(deps);
  let orgs = allOrgs;
  const orgFlag = parsed.flags["--org"];
  if (orgFlag !== undefined) {
    const match = allOrgs.find((o) => o.id === orgFlag);
    if (match === undefined) {
      ctx.stderr.write(
        renderFailureBlock(
          {
            slug: "org-not-signed-in",
            what: `--org ${orgFlag} is not signed in on this machine`,
            fix: allOrgs.length > 0 ? `Use one of: ${allOrgs.map((o) => o.id).join(", ")}, or run \`eris login\`` : "Sign in first with `eris login` (or omit `--org` for local usage checks)",
            docs: "docs/ERRORS.md#org-not-signed-in",
          },
          erisHome(ctx.env),
        ),
      );
      return 3;
    }
    orgs = [match];
  }

  const checks = usageOnly ? USAGE_CHECKS : ALL_CHECKS;
  let outcomes = await Effect.runPromise(runCheckSuite(deps, checks, orgs));

  let fixSection: { readonly plan: readonly Outcome[]; readonly applied: readonly AppliedRepair[] } | undefined;
  if (parsed.flags["--fix"]) {
    const plan = outcomes.filter((o) => o.check.repair !== undefined && o.finding.status !== "pass" && o.finding.repairable === true);
    if (plan.length > 0) {
      const done = await Effect.runPromise(applyRepairs(deps, checks, orgs, plan));
      outcomes = done.outcomes;
      fixSection = { plan, applied: done.applied };
    } else {
      fixSection = { plan: [], applied: [] };
    }
  }

  const report = buildReport(orgs, outcomes, deps.usage(), fixSection);
  ctx.stdout.write(ctx.format === "json" ? renderJson(report) : renderText(report));

  if (report.summary.fail > 0) {
    if (ctx.format === "text") {
      ctx.stderr.write(
        renderFailureBlock(
          {
            slug: "doctor-checks-failed",
            what: `${report.summary.fail} doctor check(s) failed`,
            fix: "Apply the fix lines above (or run `eris doctor --fix` for safe local repairs), then re-run `eris doctor`",
            docs: "docs/ERRORS.md#doctor-checks-failed",
          },
          erisHome(ctx.env),
        ),
      );
    }
    return 1;
  }
  return 0;
};
