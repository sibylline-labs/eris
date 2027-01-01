/**
 * audit.ts — `eris tpm audit`: build one snapshot from the scope's read legs (an offline
 * `--snapshot` file, the local repos, and, when signed in, the gateway's Linear and Socrates reads),
 * run the engine over it and print the report.
 *
 * Invariants:
 *  - nothing is written anywhere: every leg is a read;
 *  - unreadable input or a failed required leg never prints a report: it exits 2 (`tpm-audit-bad-input`,
 *    `tpm-audit-truncated`) or 3 (`tpm-audit-leg-failed`, `eris-login-required`), never 0;
 *  - an optional leg that is not read is named in `skipped_legs` with one WARN line, and `--strict`
 *    makes any such skip exit 2;
 *  - `--snapshot` is audited at its own `taken_at`, so the same file always gives the same report.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import * as Result from "effect/Result";
import { activePosture, effectiveTpmPolicy, invalidDoctrine, readDoctrineFile } from "eris/gates-contract";
import { childEnv, CliExit, groupArgs, nodeRunner, readArgs, renderFailureBlock, resolveOrgBearer, type Runner, sanitizeDisplay, type VerbContext, type VerbHandler, withoutBearers } from "../../src/cli/gateway";
import { decodeTpmAuditSnapshot, TPM_AUDIT_VERSION, TPM_BUCKETS, TPM_LIMITS, type TpmAuditReport, type TpmAuditSnapshot, type TpmReviewCriterion, type TpmScope, type TpmSkippedLeg } from "./contract";
import { auditTpm } from "./engine";
import { TPM_ROWS, type TpmDefaults } from "./index";
import { readLocal } from "./local";
import { type Gateway, type LegFailure, type LinearRead, readLinearInitiative, readLinearProject, readSocrates } from "./olympus";

const USAGE = `Usage: eris tpm audit [--initiative <ref> | --project <ref> | --repo <path> | --snapshot <file>]
                      [--review-criteria <file>] [--closing-project <ref>]... [--exclude-project <ref>]...
                      [--skip-review-files] [--strict]

Audit TPM hygiene and print bucketed findings (tpm-apply, operator-harmonize, operator-decision).
Reads only: nothing is written to Linear, GitHub or git.

  --initiative <ref>        an initiative (UUID, slug or I-28) with its sub-initiatives and projects
  --project <ref>           one project (UUID or exact name)
  --repo <path>             one local repository; with no scope flag, the enclosing checkout or the
                            repositories under this folder
  --snapshot <file>         audit a saved tpm-audit/v1 snapshot offline, at its own taken_at
  --review-criteria <file>  workspace Review Criteria as JSON (Linear MCP list_review_criteria)
  --closing-project <ref>   a project about to be marked Completed (repeatable)
  --exclude-project <ref>   a project (id or exact name) another TPM owns: its issues, review Epics
                            and findings are left out (repeatable); a ref matching nothing is listed
                            under unresolved
  --skip-review-files       leave out review-gitattributes-missing, review-md-missing and
                            review-md-drifted
  --strict                  exit 2 when any read leg was skipped

--initiative and --project need 'eris login'; signed out, the Linear and Socrates legs are
skipped and listed. Exit 0 clean, 1 findings, 2 unreadable input, truncation or a skipped leg under
--strict, 3 a failed required read. See docs/TPM.md.
`;

export interface TpmDeps {
  readonly runner?: Runner;
  readonly now?: () => Date;
  readonly fetch?: typeof globalThis.fetch;
}

interface Stop {
  readonly slug: string;
  readonly what: string;
  readonly fix: string;
  readonly exit: 1 | 2 | 3;
}

function stop(ctx: VerbContext, s: Stop): never {
  ctx.stderr.write(renderFailureBlock({ slug: s.slug, what: s.what, fix: s.fix, docs: `docs/ERRORS.md#${s.slug}` }, ctx.erisDir));
  throw new CliExit(s.exit);
}

const badInput = (what: string, fix: string): Stop => ({ slug: "tpm-audit-bad-input", what, fix, exit: 2 });

function legStop(f: LegFailure): Stop {
  if (f.kind === "invalid-url") return { slug: "login-url-refused", what: f.what, fix: "Set ERIS_YAKS_URL to the gateway's https URL (http only for localhost, 127.0.0.1 or [::1]), or run 'eris login' again.", exit: 3 };
  if (f.kind === "truncated") return { slug: "tpm-audit-truncated", what: f.what, fix: "narrow the scope (--project, or a sub-initiative) so it fits the audit's page ceilings", exit: 2 };
  if (f.kind === "unauthorized") return { slug: "eris-login-required", what: f.what, fix: "Run 'eris login' once on this machine, then re-run.", exit: 3 };
  if (f.kind === "not-found") return badInput(f.what, "check the reference: a UUID, slug, short key (I-28) or exact name");
  return { slug: "tpm-audit-leg-failed", what: f.what, fix: "re-run once the gateway answers; the audit never reports a scope it could not read", exit: 3 };
}

function readJson(path: string, what: string): unknown {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw badInput(`${what} ${path}: cannot read the file`, `pass a readable ${what} file`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw badInput(`${what} ${path}: not JSON`, `pass a JSON ${what} file`);
  }
}

/** Review Criteria as Linear MCP lists them: an array, or `{criteria|reviewCriteria|nodes: [...]}`; each with a name, an enabled flag and the repos it covers. */
export function criteriaOf(raw: unknown): TpmReviewCriterion[] | string {
  const rec = (v: unknown): Record<string, unknown> | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
  const list = Array.isArray(raw) ? raw : (rec(raw)?.criteria ?? rec(raw)?.reviewCriteria ?? rec(raw)?.nodes);
  if (!Array.isArray(list)) return "expected a JSON array of criteria, or an object with a criteria list";
  if (list.length > TPM_LIMITS.criteria) return `more than ${TPM_LIMITS.criteria} criteria`;
  const out: TpmReviewCriterion[] = [];
  for (const [n, item] of list.entries()) {
    const c = rec(item);
    const name = c?.name ?? c?.title;
    if (c === null || typeof name !== "string" || name.trim() === "") return `criterion ${n}: no name`;
    const enabled = typeof c.enabled === "boolean" ? c.enabled : typeof c.isEnabled === "boolean" ? c.isEnabled : typeof c.disabled === "boolean" ? !c.disabled : null;
    if (enabled === null) return `criterion ${name}: no enabled / isEnabled / disabled flag`;
    const repoList = c.repos ?? c.repositories ?? [];
    if (!Array.isArray(repoList)) return `criterion ${name}: repos is not a list`;
    const repos = repoList.flatMap((r) => (typeof r === "string" ? [r] : [rec(r)?.fullName ?? rec(r)?.name].filter((x): x is string => typeof x === "string")));
    out.push({ name: name.slice(0, TPM_LIMITS.text), enabled, repos: repos.slice(0, TPM_LIMITS.labels) });
  }
  return out;
}

/** The repos a scope covers: `--repo`, else the enclosing checkout, else the repositories directly under `cwd`. */
async function reposIn(runner: Runner, env: VerbContext["env"], cwd: string, repo: string | undefined): Promise<string[]> {
  const top = async (dir: string): Promise<string | null> => {
    const r = await runner.run(["git", "-C", dir, "rev-parse", "--show-toplevel"], { timeoutMs: 30_000, env: childEnv(withoutBearers(env)) });
    return r.kind === "ok" ? r.stdout.toString("utf8").trim() : null;
  };
  if (repo !== undefined) {
    const root = await top(resolve(cwd, repo));
    if (root === null) throw badInput(`--repo ${repo}: not a git repository`, "pass the path of a git checkout");
    return [root];
  }
  const own = await top(cwd);
  if (own !== null) return [own];
  let names: string[] = [];
  try {
    names = readdirSync(cwd, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("."))
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
  return names
    .map((n) => join(cwd, n))
    .filter((d) => existsSync(join(d, ".git")))
    .slice(0, TPM_LIMITS.repos);
}

/** The active posture's policy for `project`, or the checkout without one. A policy the build refuses stops the audit: `./doctrine.md` stands in for an org with none, never for one that could not be read. */
async function doctrinePolicy(ctx: VerbContext, defaults: TpmDefaults, cwd: string, home: string, repos: readonly string[], project?: string) {
  let file: string | null = null;
  if (defaults.pulled !== undefined) {
    const p = await defaults.pulled(ctx, { cwd, home, project });
    if (!p.ok) throw { slug: p.failure.slug, what: p.failure.what, fix: p.failure.fix, exit: p.failure.exit } satisfies Stop;
    if (p.value !== null) file = p.value.doctrineFile;
  }
  file ??= [cwd, ...repos].map((d) => join(d, "doctrine.md")).find((f) => existsSync(f)) ?? null;
  if (file === null) return null;
  const read = readDoctrineFile(file);
  if (!read.ok) throw badInput(read.failure.what, read.failure.fix ?? "fix the doctrine file");
  if (read.value === null) return null;
  const invalid = invalidDoctrine(file, read.value);
  if (invalid !== null) throw badInput(invalid.what, invalid.fix ?? "run 'eris doctrine check'");
  return activePosture(read.value)?.policy ?? null;
}

function render(r: TpmAuditReport): string {
  let out = `tpm audit: ${r.scope.kind} ${sanitizeDisplay(r.scope.ref)}\n`;
  for (const bucket of TPM_BUCKETS) {
    const rows = r.findings.filter((f) => f.bucket === bucket);
    if (rows.length === 0) continue;
    out += `\n${bucket} (${rows.length})\n`;
    for (const f of rows) out += `  ${f.id}  ${sanitizeDisplay(f.ref)}\n    ${sanitizeDisplay(f.evidence)}\n    fix: ${sanitizeDisplay(f.fix)}${f.url !== undefined ? `\n    ${sanitizeDisplay(f.url)}` : ""}\n`;
  }
  for (const u of r.unresolved ?? []) out += `unresolved  ${sanitizeDisplay(u.ref)}  ${sanitizeDisplay(u.missing)}  ${sanitizeDisplay(u.why)}\n`;
  const counts = TPM_BUCKETS.map((b) => `${r.findings.filter((f) => f.bucket === b).length} ${b}`).join(", ");
  const skipped = r.skipped_legs.length > 0 ? `; skipped: ${r.skipped_legs.map((l) => l.leg).join(", ")}` : "";
  return `${out}\ntpm audit: ${r.findings.length} findings (${counts}); ${(r.unresolved ?? []).length} unresolved${skipped}\n`;
}

async function snapshotFor(ctx: VerbContext, defaults: TpmDefaults, deps: TpmDeps, f: Record<string, string | string[] | boolean | undefined>): Promise<{ snapshot: TpmAuditSnapshot; now: Date; policy: Awaited<ReturnType<typeof doctrinePolicy>> }> {
  const criteriaFile = f["--review-criteria"] as string | undefined;
  let criteria: TpmReviewCriterion[] | null = null;
  if (criteriaFile !== undefined) {
    const c = criteriaOf(readJson(criteriaFile, "--review-criteria"));
    if (typeof c === "string") throw badInput(`--review-criteria ${criteriaFile}: ${c}`, "pass the JSON Linear MCP list_review_criteria returns");
    criteria = c;
  }

  const snapshotFile = f["--snapshot"] as string | undefined;
  if (snapshotFile !== undefined) {
    const decoded = decodeTpmAuditSnapshot(readJson(snapshotFile, "--snapshot"));
    if (Result.isFailure(decoded)) throw badInput(`--snapshot ${snapshotFile}: ${decoded.failure.message}`, `pass a ${TPM_AUDIT_VERSION} snapshot (docs/TPM.md)`);
    const snapshot = criteria !== null ? { ...decoded.success, review_criteria: criteria } : decoded.success;
    const policy = await doctrinePolicy(ctx, defaults, process.cwd(), ctx.env.HOME ?? homedir(), [], snapshot.scope.kind === "project" ? snapshot.projects[0]?.id : undefined);
    return { snapshot, now: new Date(snapshot.taken_at), policy };
  }

  const now = (deps.now ?? (() => new Date()))();
  const cwd = process.cwd();
  const home = ctx.env.HOME ?? homedir();
  const runner = deps.runner ?? nodeRunner;
  const initiative = f["--initiative"] as string | undefined;
  const project = f["--project"] as string | undefined;
  const repo = f["--repo"] as string | undefined;
  const repos = await reposIn(runner, ctx.env, cwd, repo);
  const scope: TpmScope = initiative !== undefined ? { kind: "initiative", ref: initiative } : project !== undefined ? { kind: "project", ref: project } : { kind: "repo", ref: repos[0] ?? cwd };

  let policy = await doctrinePolicy(ctx, defaults, cwd, home, repos);
  const window = { captureDays: effectiveTpmPolicy(policy).capture_days, nowMs: now.getTime() };
  const bearer = await resolveOrgBearer({ home, env: { ...ctx.env }, cwd, surface: "tracker" });
  if ("reason" in bearer && bearer.slug !== "eris-login-required") {
    throw { slug: bearer.slug, what: bearer.reason, fix: bearer.fix, exit: 3 } satisfies Stop;
  }
  const gw: Gateway | null = "reason" in bearer ? null : { url: bearer.value.url, token: bearer.value.token, fetch: deps.fetch };
  const skipped: TpmSkippedLeg[] = [];

  let linear: LinearRead = { initiatives: [], projects: [], issues: [] };
  let socrates: TpmAuditSnapshot["socrates"] = null;
  if (gw === null) {
    if (scope.kind !== "repo") throw { slug: "eris-login-required", what: `--${scope.kind} ${scope.ref} reads Linear, and no eris login resolves here`, fix: "Run 'eris login' once on this machine, or audit a saved --snapshot.", exit: 3 } satisfies Stop;
    skipped.push({ leg: "linear", reason: "not signed in (eris login)" }, { leg: "socrates", reason: "not signed in (eris login)" });
  } else if (scope.kind !== "repo") {
    const read = scope.kind === "initiative" ? await readLinearInitiative(gw, scope.ref, window) : await readLinearProject(gw, scope.ref, window);
    if (!read.ok) throw legStop(read.failure);
    linear = read.value;
    // A project's id is known only now; the capture window above is the checkout's.
    const projectId = scope.kind === "project" ? linear.projects[0]?.id : undefined;
    if (projectId !== undefined) policy = await doctrinePolicy(ctx, defaults, cwd, home, repos, projectId);
    const soc = await readSocrates(gw);
    if (soc.ok) socrates = soc.value;
    else skipped.push({ leg: "socrates", reason: soc.failure.what.slice(0, TPM_LIMITS.text) });
  }

  const socratesProject = scope.kind === "project" ? linear.projects[0]?.name : undefined;
  const local = await readLocal({ runner, env: ctx.env, home, signedIn: gw !== null, ...(socratesProject !== undefined ? { socratesProject } : {}) }, repos, policy, now.getTime());
  skipped.push(...local.skipped);
  if (criteria === null && local.repos.some((r) => r.visibility === "private" && (r.review_mechanism === "linear-review" || r.review_mechanism === "both"))) {
    skipped.push({ leg: "review-criteria", reason: "no --review-criteria file: workspace criteria were not checked" });
  }
  const snapshot: TpmAuditSnapshot = {
    version: TPM_AUDIT_VERSION,
    taken_at: now.toISOString(),
    scope,
    initiatives: linear.initiatives,
    projects: linear.projects,
    repos: local.repos,
    socrates,
    skipped_legs: skipped,
    issues: linear.issues,
    prs: local.prs,
    sessions: local.sessions,
    review_criteria: criteria,
  };
  const checked = decodeTpmAuditSnapshot(snapshot);
  if (Result.isFailure(checked)) throw { slug: "tpm-audit-leg-failed", what: `the snapshot read does not fit the contract: ${checked.failure.message}`, fix: "file a yak with this line: a reader produced a shape the contract refuses", exit: 3 } satisfies Stop;
  return { snapshot: checked.success, now, policy };
}

export async function runAudit(args: string[], ctx: VerbContext, defaults: TpmDefaults = {}, deps: TpmDeps = {}): Promise<number> {
  const a = readArgs(TPM_ROWS, "tpm audit", args, ctx, { help: USAGE });
  if (a === null) return 0;
  const f = a.flags as Record<string, string | string[] | boolean | undefined>;
  const scopes = ["--initiative", "--project", "--repo", "--snapshot"].filter((k) => f[k] !== undefined);
  try {
    if (scopes.length > 1) throw badInput(`${scopes.join(" and ")} name two scopes`, "pass one of --initiative, --project, --repo or --snapshot");
    const { snapshot, now, policy } = await snapshotFor(ctx, defaults, deps, f);
    const out = auditTpm(snapshot, effectiveTpmPolicy(policy), now, { strict: f["--strict"] === true, closingProjects: (f["--closing-project"] as string[] | undefined) ?? [], excludeProjects: (f["--exclude-project"] as string[] | undefined) ?? [], skipReviewFiles: f["--skip-review-files"] === true });
    if (!out.ok) throw { slug: "tpm-audit-truncated", what: `${out.findings} findings, past the report's ${TPM_LIMITS.findings}`, fix: "narrow the scope (--project, or a sub-initiative)", exit: 2 } satisfies Stop;
    const report = out.report;
    if (report.skipped_legs.length > 0) ctx.stderr.write(`WARN tpm audit skipped ${report.skipped_legs.map((l) => `${l.leg} (${sanitizeDisplay(l.reason)})`).join("; ")}\n`);
    ctx.stdout.write(ctx.format === "json" ? `${JSON.stringify(report)}\n` : render(report));
    return report.exit;
  } catch (e) {
    if (typeof e === "object" && e !== null && "slug" in e && "exit" in e) stop(ctx, e as Stop);
    throw e;
  }
}

/** The `eris tpm <command>` dispatcher. */
export function tpmHandler(defaults: TpmDefaults, deps: TpmDeps = {}): VerbHandler {
  return async (args, ctx) => {
    const g = groupArgs(TPM_ROWS, "tpm", args);
    switch (g.kind) {
      case "sub":
        return runAudit(g.rest, ctx, defaults, deps);
      case "unknown":
        ctx.stderr.write(`ERROR Unknown tpm command: ${sanitizeDisplay(g.sub)}\n`);
        return 2;
      default:
        ctx.stdout.write(USAGE);
        return 0;
    }
  };
}
