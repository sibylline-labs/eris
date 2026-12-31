/**
 * local.ts — the standalone read adapter: what this machine can say without an eris login. Each repo
 * in scope (its origin, visibility, review rules, REVIEW.md, missing bootstrap parts and the review
 * mechanism doctrine routes it to), its open PRs through `gh`, and the local Workbench session records.
 *
 * Invariants:
 *  - reads only: git and gh are run with read verbs (`remote get-url`, `repo view`, `pr list`), each
 *    under a deadline, with no eris bearer in their environment;
 *  - a repo's mechanism is the one doctrine routes a routine (two-way) change to;
 *  - a repo with no hosted origin is `no-remote` and never asked of gh;
 *  - when gh is missing or fails, visibility reads `no-remote` (so no visibility-dependent check
 *    fires on a guess) and the `github` leg is reported skipped, never silently empty.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { type ReviewMechanism, resolveReviewMechanism } from "eris/gates-contract";
import { missingBootstrap, type Runner, readWorkbenchSessions, remoteSlug, runErisVerb, withoutBearers } from "../../src/cli/gateway";
import { TPM_LIMITS, type TpmPullRequest, type TpmRepo, type TpmSession, type TpmSkippedLeg } from "./contract";

const DEADLINE_MS = 30_000;

export interface LocalDeps {
  readonly runner: Runner;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home: string;
  /** Whether `eris socrates export-review --check` may run (it reads the signed-in org's Canon). */
  readonly signedIn: boolean;
  /** The audited project's name, forwarded as `--project` so an org with several Socrates projects still checks. */
  readonly socratesProject?: string;
}

export interface LocalRead {
  readonly repos: TpmRepo[];
  readonly prs: TpmPullRequest[];
  readonly sessions: TpmSession[];
  readonly skipped: TpmSkippedLeg[];
}

const text = (b: Buffer): string => b.toString("utf8").trim();

async function run(deps: LocalDeps, argv: string[], cwd?: string): Promise<string | null> {
  const r = await deps.runner.run(argv, { timeoutMs: DEADLINE_MS, env: withoutBearers(deps.env), ...(cwd !== undefined ? { cwd } : {}) });
  return r.kind === "ok" ? text(r.stdout) : null;
}

const hasReviewRule = (path: string): boolean => {
  try {
    return /(^|\s)review-[a-z0-9-]+/m.test(readFileSync(join(path, ".gitattributes"), "utf8"));
  } catch {
    return false;
  }
};

async function visibilityOf(deps: LocalDeps, origin: string): Promise<TpmRepo["visibility"] | null> {
  const out = await run(deps, ["gh", "repo", "view", origin, "--json", "visibility", "--jq", ".visibility"]);
  if (out === null) return null;
  const v = out.toLowerCase();
  return v === "public" ? "public" : v === "private" || v === "internal" ? "private" : null;
}

async function reviewMdInSync(deps: LocalDeps, path: string, isPublic: boolean): Promise<boolean | null> {
  if (!deps.signedIn) return null;
  const r = await runErisVerb(
    ["socrates", "export-review", ...(deps.socratesProject !== undefined ? ["--project", deps.socratesProject] : []), ...(isPublic ? ["--public"] : []), "--out", join(path, "REVIEW.md"), "--check"],
    { env: { ...deps.env }, timeoutMs: DEADLINE_MS, cwd: path },
  );
  if (r.kind === "ok") return true;
  // Exit 1 also carries `socrates-refused` (several enrolled projects, no --project): that is a check
  // that did not run, never drift.
  return r.kind === "exit" && r.code === 1 && /^slug: socrates-export-drifted$/m.test(text(r.stderr)) ? false : null;
}

const PR_FIELDS = "number,url,createdAt,isDraft,mergeable,labels";

async function openPrs(deps: LocalDeps, origin: string): Promise<TpmPullRequest[] | null> {
  const out = await run(deps, ["gh", "pr", "list", "--repo", origin, "--state", "open", "--limit", "100", "--json", PR_FIELDS]);
  if (out === null) return null;
  let rows: unknown;
  try {
    rows = JSON.parse(out);
  } catch {
    return null;
  }
  if (!Array.isArray(rows)) return null;
  return rows.flatMap((r: Record<string, unknown>) => {
    const created = Date.parse(String(r.createdAt));
    if (typeof r.number !== "number" || Number.isNaN(created)) return [];
    const labels = Array.isArray(r.labels) ? r.labels.map((l: Record<string, unknown>) => String(l.name)).slice(0, TPM_LIMITS.labels) : [];
    return [{ repo: origin, number: r.number, url: typeof r.url === "string" ? r.url : null, created_at: new Date(created).toISOString(), draft: r.isDraft === true, mergeable: typeof r.mergeable === "string" ? r.mergeable : null, labels }];
  });
}

/** Facts about each repo path, its open PRs and this machine's Workbench sessions. */
export async function readLocal(deps: LocalDeps, paths: readonly string[], policy: Parameters<typeof resolveReviewMechanism>[0]["policy"], nowMs: number): Promise<LocalRead> {
  const repos: TpmRepo[] = [];
  const prs: TpmPullRequest[] = [];
  const skipped: TpmSkippedLeg[] = [];
  let ghFailed = false;
  let reviewMdUnchecked = false;
  const mechanism: ReviewMechanism = resolveReviewMechanism({ policy, door: "two-way" }).mechanism;
  for (const path of paths.slice(0, TPM_LIMITS.repos)) {
    const url = await run(deps, ["git", "-C", path, "remote", "get-url", "origin"]);
    const origin = url === null ? null : remoteSlug(url);
    let visibility: TpmRepo["visibility"] = "no-remote";
    if (origin !== null) {
      const v = await visibilityOf(deps, origin);
      if (v === null) ghFailed = true;
      else {
        visibility = v;
        const open = await openPrs(deps, origin);
        if (open === null) ghFailed = true;
        else prs.push(...open);
      }
    }
    const reviewMd = existsSync(join(path, "REVIEW.md"));
    const inSync = reviewMd ? await reviewMdInSync(deps, path, visibility === "public") : null;
    if (reviewMd && deps.signedIn && inSync === null) reviewMdUnchecked = true;
    repos.push({
      path,
      origin,
      visibility,
      review_mechanism: mechanism,
      gitattributes_review: hasReviewRule(path),
      review_md: reviewMd,
      review_md_in_sync: inSync,
      bootstrap_missing: await Effect.runPromise(missingBootstrap(path)),
    });
  }
  if (ghFailed) skipped.push({ leg: "github", reason: "gh is missing, signed out or refused a read: visibility and open PRs were not read" });
  if (reviewMdUnchecked) skipped.push({ leg: "socrates", reason: "`eris socrates export-review --check` could not run (an org with several Socrates projects needs --project): REVIEW.md drift was not checked" });
  const sessions = readWorkbenchSessions(deps.home, nowMs)
    .slice(0, TPM_LIMITS.sessions)
    .flatMap((s) => {
      const ms = Date.parse(s.updated_at);
      return Number.isNaN(ms) ? [] : [{ id: s.session_id, role: s.role, issue: s.issue, cwd: s.cwd, updated_at: new Date(ms).toISOString() }];
    });
  return { repos, prs: prs.slice(0, TPM_LIMITS.prs), sessions, skipped };
}
