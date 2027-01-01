/**
 * pull-request.ts — the pull request an `eris acp review` session reviews: the one the operator named, else
 * the current branch's, read through `gh`, and the door its changed paths put it on.
 *
 * Invariants:
 *  - a door reads two-way only when every changed path was read and none can raise it. An unreadable or
 *    incomplete list, a surfaces file that does not validate or that the pull request edits, and a pull
 *    request of another repository all read one-way: which surfaces it crosses is then unknown;
 *  - a pull request is named by its repository, number and 40-hex head, never by "the latest".
 */

import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { fn } from "@sibylline-labs/hera/cli";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { matchSurfaces } from "eris/gates-contract";
import { childEnv, type GitCtx, type Runner, withoutBearers } from "../../src/cli/gateway";
import type { SessionContext } from "./context";
import { unescapeMarkdown } from "./routing";
import { originOf } from "./tpm";

const GH_TIMEOUT_MS = 60_000;
const SURFACES_FILE = ".claude/surfaces.yml";

/** A pull request as the operator named it: `repo` is absent for a bare number. */
export interface PullRef {
  readonly repo: string | undefined;
  readonly number: number;
}

export interface PullRequest {
  readonly repo: string;
  readonly number: number;
  readonly url: string;
  readonly headSha: string;
  readonly open: boolean;
}

/** What a review is routed by: the pull request (null when none was found), its door, and what put it there. */
export interface ReviewScope {
  readonly pr: PullRequest | null;
  readonly door: "one-way" | "two-way";
  /** The registered surfaces it crosses, with the changed paths in each. */
  readonly surfaces: ReadonlyArray<{ readonly name: string; readonly files: ReadonlyArray<string> }>;
  /** The changed paths, for the lines a comment may sit on. */
  readonly files: ReadonlyArray<string>;
  readonly why: string;
}

const PR_URL = /https:\/\/(?:github\.com|linear\.review)\/([A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100})\/pull\/([1-9]\d{0,9})/;
const PR_NUMBER = /(?:^|[\s(])(?:#|(?:pr|pull request)\s+#?)([1-9]\d{0,9})\b/i;

/** The pull request a prompt names, by URL first, then by number. */
export function pullRefIn(text: string): PullRef | null {
  const raw = unescapeMarkdown(text);
  const url = PR_URL.exec(raw);
  if (url !== null) return { repo: url[1]!, number: Number(url[2]) };
  const n = PR_NUMBER.exec(raw)?.[1];
  return n === undefined ? null : { repo: undefined, number: Number(n) };
}

const PullView = Schema.Struct({
  number: Schema.Number.check(Schema.isInt()),
  url: Schema.String,
  headRefOid: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/)),
  state: Schema.String,
  changedFiles: Schema.Number,
});
const readView = HeraSchema.decodeResult(PullView);
const ChangedFile = Schema.Struct({ path: Schema.String, was: Schema.NullOr(Schema.String) });
const readFile = HeraSchema.decodeResult(ChangedFile);

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

export interface PullInput {
  readonly runner: Runner;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly git: GitCtx;
  readonly cwd: string;
}

/** `gh <args>` in the session's directory: its stdout, or null on any failure. */
const gh = fn("Acp.gh")(function* (i: PullInput, args: ReadonlyArray<string>) {
  const r = yield* Effect.promise(() => i.runner.run(["gh", ...args], { timeoutMs: GH_TIMEOUT_MS, cwd: i.cwd, env: childEnv(withoutBearers(i.env)) }));
  return r.kind === "ok" ? r.stdout.toString("utf8") : null;
});

const readPull = fn("Acp.readPull")(function* (i: PullInput, ref: PullRef | undefined) {
  const named = ref === undefined ? [] : [String(ref.number), ...(ref.repo === undefined ? [] : ["-R", ref.repo])];
  const out = yield* gh(i, ["pr", "view", ...named, "--json", "number,url,headRefOid,state,changedFiles"]);
  const view = readView(parsed(out ?? ""));
  if (Result.isFailure(view)) return null;
  const v = view.success;
  const repo = PR_URL.exec(v.url)?.[1];
  return repo === undefined ? null : { pr: { repo, number: v.number, url: v.url, headSha: v.headRefOid, open: v.state === "OPEN" } satisfies PullRequest, count: v.changedFiles };
});

/** Every path the pull request changes, both sides of a rename; null when the list is unreadable or short of `count`. */
const pullFiles = fn("Acp.pullFiles")(function* (i: PullInput, pr: PullRequest, count: number) {
  const out = yield* gh(i, ["api", "--paginate", `repos/${pr.repo}/pulls/${pr.number}/files?per_page=100`, "--jq", ".[] | {path: .filename, was: (.previous_filename // null)}"]);
  if (out === null) return null;
  const rows = out.split("\n").filter((l) => l.trim() !== "").map((l) => readFile(parsed(l)));
  if (rows.length !== count) return null;
  const files = new Set<string>();
  for (const r of rows) {
    if (Result.isFailure(r)) return null;
    files.add(r.success.path);
    if (r.success.was !== null) files.add(r.success.was);
  }
  return [...files].sort();
});

/** The door `files` puts a review on, under the checkout's registered surfaces. */
export function doorOf(c: Pick<SessionContext, "surfaces" | "surfacesProblem">, files: ReadonlyArray<string> | null, sameRepo: boolean): Omit<ReviewScope, "pr"> {
  const unknown = (why: string): Omit<ReviewScope, "pr"> => ({ door: "one-way", surfaces: [], files: files ?? [], why: `${why}, so the surfaces it crosses are unknown` });
  if (!sameRepo) return unknown("the pull request is in another repository than this checkout");
  if (c.surfacesProblem !== null) return unknown(`${SURFACES_FILE} does not read`);
  if (files === null) return unknown("its changed files could not all be read");
  if (files.includes(SURFACES_FILE)) return unknown(`it edits ${SURFACES_FILE}`);
  const crossed = c.surfaces === null ? [] : matchSurfaces(c.surfaces, files).map((s) => ({ name: s.name, files: s.matched_files }));
  if (crossed.length === 0) return { door: "two-way", surfaces: [], files, why: "it crosses no registered surface" };
  return { door: "one-way", surfaces: crossed, files, why: `it crosses the registered surface${crossed.length === 1 ? "" : "s"} ${crossed.map((s) => s.name).join(", ")}` };
}

/** The review scope of `ref`, or of the current branch's pull request; with none, of the branch itself. */
export const reviewScope = fn("Acp.reviewScope")(function* (i: PullInput, ref: PullRef | undefined, c: SessionContext) {
  const read = yield* readPull(i, ref);
  // A pull request the operator named and gh could not read is unknown, never the branch in its place.
  if (read === null) return { pr: null, ...doorOf(c, ref === undefined ? c.changed : null, true) } satisfies ReviewScope;
  const origin = yield* originOf(i.git, i.cwd);
  const files = yield* pullFiles(i, read.pr, read.count);
  return { pr: read.pr, ...doorOf(c, files, origin?.toLowerCase() === read.pr.repo.toLowerCase()) } satisfies ReviewScope;
});
