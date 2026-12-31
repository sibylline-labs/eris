/**
 * governed.ts — the policy that governs where a verb's work runs, as files: what every verb that reads
 * the org's pulled tree reads it through (docs/DOCTRINE.md#scoped-policy).
 *
 * Invariants:
 *  - The org's own tree is the answer only when nothing scoped may govern (`governingScopes`): no floor,
 *    no override on this checkout's repository, and no `linear:` override when an issue is named. That
 *    answer is offline.
 *  - Otherwise the gateway resolves (`GET /v1/gates/policy/resolve`): one resolver decides precedence
 *    and the floor, and this build holds no copy of it. A policy that cannot be resolved is
 *    `doctrine-scope-unresolved`, naming the scopes, never the org default.
 *  - git runs with no eris bearer in its env.
 *  - The resolved files are derived output under the doctrine store, written again on every read, so an
 *    edit to one never takes effect.
 */

import { createHash } from "node:crypto";
import { join } from "node:path";
import { writeFileAtomic } from "@sibylline-labs/hera/cli/fs";
import { BUNDLE_DOCTRINE_FILE, BUNDLE_PROFILES_FILE, fail, fetchResolvedPolicy, gatesEndpoint, governingScopes, type Outcome, renderBundle, scopeUnresolved, succeed } from "eris/gates-contract";
import { nodeRunner, remoteSlug, runGit, withoutBearers } from "../../src/cli/gateway";
import { readEnv, resolveOrgBearer, type VerbContext } from "../../src/cli/plugin";
import { doctrineRoot, inDoctrineStore, type OrgTree, readLocalBundle } from "./org-tree";

/** The issue a launched session is bound to, read when the verb names none. */
export const ISSUE_ENV = "ERIS_ISSUE";

/** Where the work runs, and what a test replaces. */
export interface GovernedAt {
  readonly home: string;
  readonly cwd: string;
  readonly issue?: string | undefined;
  /** The Linear project the verb reads, by UUID. */
  readonly project?: string | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
}

/** The governing policy's files, and the directory and slugs its loops are read from. */
export interface GovernedTree {
  readonly doctrineFile: string;
  readonly profilesFile: string;
  /** The org policy's sha: a resolved policy has none of its own. */
  readonly bundleSha: string;
  /** How the gateway chose it, for a receipt to carry; absent when the org default governs offline. */
  readonly resolution?: { readonly scope: string; readonly mode?: "complete" | "layer"; readonly clamped_count: number };
  /** Whether `file` is in the doctrine store: a `--doctrine` naming one reads the governing policy instead. */
  readonly owns: (file: string) => boolean;
  readonly dir: string;
  readonly loops: string[];
}

/** The checkout's `owner/name`, null when it has no hosted `origin`; a git that could not answer is undefined. */
async function originRepo(ctx: VerbContext, cwd: string): Promise<string | null | undefined> {
  const r = await runGit({ runner: nodeRunner, env: withoutBearers(ctx.env) }, cwd, ["remote", "get-url", "origin"]);
  if (r.kind === "ok") return remoteSlug(r.stdout.toString("utf8"));
  return r.kind === "exit" ? null : undefined;
}

const files = (dir: string) => ({ doctrineFile: join(dir, BUNDLE_DOCTRINE_FILE), profilesFile: join(dir, BUNDLE_PROFILES_FILE) });

/** The policy that governs work at `at` for `tree`'s org. */
export async function governedTree(ctx: VerbContext, tree: OrgTree, at: GovernedAt): Promise<Outcome<GovernedTree>> {
  const local = await readLocalBundle(tree.dir, tree.org);
  if (!local.ok) return local;
  const { bundle } = local.value;
  const owns = (file: string): boolean => inDoctrineStore(at.home, file);
  const own: GovernedTree = { ...files(tree.dir), bundleSha: tree.manifest.bundle_sha, owns, dir: tree.dir, loops: Object.keys(bundle.loops).sort() };
  const repoKeys = Object.keys(bundle.overrides ?? {}).filter((key) => key.startsWith("repo:"));
  if (bundle.mandated === undefined && Object.keys(bundle.overrides ?? {}).length === 0) return succeed(own);

  const repo = await originRepo(ctx, at.cwd);
  if (repo === undefined && repoKeys.length > 0) return fail(scopeUnresolved(repoKeys, `git could not name this checkout's origin in ${at.cwd}`, "Check that git runs there, then re-run."));
  const named = at.issue ?? readEnv(ctx.env, ISSUE_ENV)?.trim();
  const issue = named === "" ? undefined : named;
  const where = { issue, repo: repo ?? undefined };
  const scopes = governingScopes(bundle, { ...where, project: at.project });
  if (scopes.length === 0) return succeed(own);
  const project = at.project === undefined ? undefined : scopes.find((key) => key === `linear:project:${at.project!.toLowerCase()}`);
  if (project !== undefined) return fail(scopeUnresolved([project], "the gateway resolves a policy for an issue, not for a project", "Use a build that resolves a project's policy, or read the project's policy in the org's Gates settings."));

  const bearer = await resolveOrgBearer({ home: at.home, env: ctx.env, cwd: at.cwd, surface: "tracker" });
  if ("reason" in bearer) return fail(scopeUnresolved(scopes, bearer.reason, bearer.fix));
  const ep = gatesEndpoint(bearer.value.url, bearer.value.token, { fetch: at.fetch });
  if (!ep.ok) return ep;
  const r = await fetchResolvedPolicy(ep.value, where);
  if (!r.ok) {
    const f = r.failure;
    return f.slug === "doctrine-scope-unresolved" ? r : fail(scopeUnresolved(scopes, `it could not be resolved (${f.slug}: ${f.what})`, f.fix, f.exit));
  }
  const { bundle: resolved, bundle_sha, resolution } = r.value;
  const scope = resolution?.matched_scope ?? "org";
  const dir = join(doctrineRoot(at.home), ".scoped", tree.org, bundle_sha, createHash("sha256").update(scope).digest("hex"));
  for (const [rel, body] of Object.entries(renderBundle(resolved))) writeFileAtomic(join(dir, rel), body, { mkdir: true });
  return succeed({
    ...files(dir),
    bundleSha: bundle_sha,
    owns,
    resolution: { scope, ...(resolution?.mode === undefined ? {} : { mode: resolution.mode }), clamped_count: resolution?.clamped_fields.length ?? 0 },
    dir,
    loops: Object.keys(resolved.loops).sort(),
  });
}
