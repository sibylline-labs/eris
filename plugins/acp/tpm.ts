/**
 * tpm.ts — what `eris acp tpm` adds to a session: the repositories it coordinates, the initiatives the
 * operator named, which of the operator's words are for which child, and which child reports must reach
 * the operator.
 *
 * Invariants:
 *  - a clause that names an issue key routes that issue's child, never the TPM's own session;
 *  - a child report the worker marks as an error or a question is never answered quietly, and no child
 *    report is read as the operator's words;
 *  - every list here is bounded, so a folder of thousands of repositories cannot bloat a prompt.
 */

import { existsSync, readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import * as Effect from "effect/Effect";
import { fn } from "@sibylline-labs/hera/cli";
import { parseRoutingOverride, type RoutingOverride } from "eris/gates-contract";
import { type GitCtx, remoteSlug, repoRoot, runGit } from "../../src/cli/gateway";
import { matchModel, unescapeMarkdown } from "./routing";

/** The most repositories a session lists or adds. */
export const REPOS_MAX = 30;
/** The most directories of a folder looked at for repositories. */
const SCAN_MAX = 400;
/** The most initiatives one prompt names that the brief passes on. */
const INITIATIVES_MAX = 5;
/** The most projects one prompt names that the brief passes on. */
const PROJECTS_MAX = 5;
/** The most children one prompt routes. */
const CHILDREN_MAX = 10;

export interface WorkspaceRepo {
  readonly path: string;
  /** `owner/name` of its origin, when it has a hosted one. */
  readonly repository: string | null;
}

const inside = (dir: string, root: string): boolean => {
  const r = relative(root, dir);
  return r === "" || (!r.startsWith("..") && !r.startsWith(sep) && r !== "..");
};

/** The `owner/name` of a checkout's origin, or null. */
export const originOf = fn("Acp.originOf")(function* (git: GitCtx, dir: string) {
  const r = yield* Effect.promise(() => runGit(git, dir, ["remote", "get-url", "origin"]));
  return r.kind === "ok" ? remoteSlug(r.stdout.toString("utf8").trim()) : null;
});

/** The repositories directly under a folder that is not itself a repository. */
function childRepos(folder: string): string[] {
  let names: string[];
  try {
    names = readdirSync(folder, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("."))
      .slice(0, SCAN_MAX)
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
  return names.map((n) => join(folder, n)).filter((d) => existsSync(join(d, ".git")));
}

export interface Workspace {
  /** The repositories a TPM coordinates, with the `owner/name` a child's new worktree checks out. */
  readonly repos: ReadonlyArray<WorkspaceRepo>;
  /** The known checkouts outside the session's folder, for `additionalDirectories`. */
  readonly extra: ReadonlyArray<string>;
}

/** The session's folder (one repository, or a folder of them) and the worker's known checkouts. */
export const workspaceOf = fn("Acp.workspaceOf")(function* (git: GitCtx, cwd: string, known: ReadonlyArray<string>) {
  const root = yield* repoRoot(git, cwd);
  const own = root !== null ? [root] : childRepos(cwd);
  const extra = [...new Set(known.map((k) => resolve(k)))].filter((k) => !inside(k, root ?? cwd) && existsSync(k)).slice(0, REPOS_MAX);
  const paths = [...own, ...extra].slice(0, REPOS_MAX);
  const repos: WorkspaceRepo[] = [];
  for (const path of paths) repos.push({ path, repository: yield* originOf(git, path) });
  return { repos, extra: extra.filter((e) => paths.includes(e)) } satisfies Workspace;
});

// --- the operator's words ------------------------------------------------------------------------

const ISSUE_KEY = /\b[A-Z][A-Z0-9]{1,9}-\d{1,7}\b/g;
const INITIATIVE_KEY = /(?:^|[^A-Za-z0-9-])(I-\d{1,6})(?![A-Za-z0-9-])/g;
const INITIATIVE_URL = /https:\/\/linear\.app\/[A-Za-z0-9_-]{1,64}\/initiative\/[A-Za-z0-9_-]{1,200}/g;
const PROJECT_URL = /https:\/\/linear\.app\/[A-Za-z0-9_-]{1,64}\/project\/([A-Za-z0-9_-]{1,200})/g;
/** A clause ends at a sentence, a line, a semicolon, or an `and` that does not join two keys. */
const CLAUSE = /[.;!?\n]+\s*|,\s*(?:and\s+)?|\s+and\s+(?![A-Z][A-Z0-9]{1,9}-\d)/;

/** The initiatives the operator named, by key or by URL, from the whole prompt (attachments included). */
export function initiativeRefs(text: string): string[] {
  const raw = unescapeMarkdown(text);
  const refs = [...raw.matchAll(INITIATIVE_URL)].map((m) => m[0]);
  for (const m of raw.matchAll(INITIATIVE_KEY)) refs.push(m[1]!);
  return [...new Set(refs)].slice(0, INITIATIVES_MAX);
}

/** The projects the operator attached or linked, by the slug in their Linear URL, from the whole prompt. */
export function projectRefs(text: string): string[] {
  const slugs = [...unescapeMarkdown(text).matchAll(PROJECT_URL)].map((m) => m[1]!);
  return [...new Set(slugs)].slice(0, PROJECTS_MAX);
}

/** The issue the operator named, the first when several. A URL's path never reads as one. */
export function issueIn(text: string): string | undefined {
  return unescapeMarkdown(text).replace(/https?:\/\/\S+/g, " ").match(ISSUE_KEY)?.[0];
}

export interface ChildRouting {
  readonly issue: string;
  /** The operator's own clause for this child, to carry into its task word for word. */
  readonly words: string;
  readonly override: RoutingOverride;
  /** The catalogue id for `spawn_agent.model`, when the clause named a model the catalogue has. */
  readonly model: string | undefined;
}

export interface SplitWords {
  /** The clauses that name no issue: what routes the TPM's own session. */
  readonly own: string;
  readonly children: ReadonlyArray<ChildRouting>;
}

const asksSomething = (o: RoutingOverride): boolean => Object.values(o).some((v) => v !== undefined);

/** Split the operator's words into the TPM's own and each named child's. */
export function splitWords(text: string, models: ReadonlyArray<string>, current: string | undefined): SplitWords {
  const own: string[] = [];
  const children = new Map<string, ChildRouting>();
  for (const clause of text.split(CLAUSE).map((c) => c.trim()).filter((c) => c !== "")) {
    const keys = [...new Set(clause.match(ISSUE_KEY) ?? [])];
    if (keys.length === 0) {
      own.push(clause);
      continue;
    }
    const override = parseRoutingOverride(clause.replace(ISSUE_KEY, " "), { models });
    if (!asksSomething(override)) continue;
    const model = matchModel(override.model, models, current);
    for (const issue of keys) if (children.size < CHILDREN_MAX && !children.has(issue)) children.set(issue, { issue, words: clause, override, model });
  }
  return { own: own.join(". "), children: [...children.values()] };
}

// --- child reports -------------------------------------------------------------------------------

export interface ChildReport {
  readonly kind: "result" | "error" | "question";
  readonly name: string;
  /** A finished report with no text after its header: the child ended a turn (often waiting on a background job), it did not hand anything back. */
  readonly empty: boolean;
}

const REPORT = /^Child agent "([^"\n]{1,64})" \([A-Za-z0-9_-]{1,200}\) (finished|stopped with an error|needs the user to answer)/;
const KIND = { finished: "result", "stopped with an error": "error", "needs the user to answer": "question" } as const;

/** A worker report of a child's turn, when the prompt is one: the operator did not write it. */
export function childReport(text: string): ChildReport | null {
  const m = REPORT.exec(text);
  if (m === null) return null;
  const kind = KIND[m[2] as keyof typeof KIND];
  return { kind, name: m[1]!, empty: kind === "result" && text.slice(m[0].length).replace(/^[^\n]*/, "").trim() === "" };
}

/**
 * The audit checks (plugins/tpm/contract.ts ids) that need the operator after a child's report: a TPM turn
 * whose own text names one is never answered quietly, whatever marker the agent wrote.
 */
export const QUIET_BREAKERS = ["container-complete-unclosed", "socrates-harmonize-owed", "stale-session"] as const;

/** The check a turn's text names that must reach the operator, or null. */
export const breakerIn = (text: string): string | null => QUIET_BREAKERS.find((id) => text.includes(id)) ?? null;
