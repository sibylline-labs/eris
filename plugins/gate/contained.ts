/**
 * contained.ts — which other open pull requests a merge would carry: the ones owning a commit in the
 * range `--unlock merge` judges (`<base>..<head>`). An issue's receipts speak for its own pull request
 * only, so a merge that carries another one ships a change whose door nobody read.
 *
 * A merge train's own pull request is not one of them: it holds the commits of the pull requests it is
 * testing, so counting it would make every one of them wait for it. It is known by a `train/` head
 * branch in this same repository and a Bot author whose login ends `merge-train`, never by the branch
 * name alone, which anyone who can push could take, nor by any Bot, which a coding agent's App is.
 *
 * GitHub's open pull request listing is the source, each with its head, base and commits. Its
 * commit-to-PR index (`associatedPullRequests`) is not: it returns nothing for the head of some open
 * pull requests. The listing must name the judged pull request, or it is some other repo's or not
 * complete; and a range narrower than that pull request's own base would hide what it carries. A
 * question that cannot be answered is `why`, never an empty answer.
 */

import { forkOf, type Git, isAncestor, ok, revParse, run, shellQuote } from "./git";

/** One open pull request: its head, the branch it targets, and (up to its first 100) commits past that branch. */
export interface OpenPull {
  readonly number: number;
  readonly head: string;
  readonly base: string;
  readonly commits: ReadonlySet<string>;
  /** A merge train's own pull request: see the file header. */
  readonly train: boolean;
}

/** What a merge carries besides the judged pull request, or why that is not known. */
export type Contained = { readonly pulls: ReadonlyArray<OpenPull> } | { readonly why: string };

const LIST_TIMEOUT_MS = 120_000;
const ROW = /^([1-9][0-9]*)\t([0-9a-f]{40})\t([^\t]+)\t((?:[0-9a-f]{40}(?:,[0-9a-f]{40})*)?)\t([^\t]+)\t(true|false)\t([A-Za-z]*)\t([^\t]*)$/;
const QUERY =
  "query($owner:String!,$name:String!,$endCursor:String){repository(owner:$owner,name:$name){pullRequests(states:OPEN,first:100,after:$endCursor)" +
  "{pageInfo{hasNextPage endCursor} nodes{number headRefOid baseRefName headRefName isCrossRepository author{__typename login} commits(first:100){nodes{commit{oid}}}}}}}";
const JQ = '.data.repository.pullRequests.nodes[]|[.number,.headRefOid,.baseRefName,([.commits.nodes[].commit.oid]|join(",")),.headRefName,.isCrossRepository,.author.__typename,.author.login]|@tsv';

/** The listing's rows, or null when any line is not one. */
function parseOpenPulls(text: string): OpenPull[] | null {
  const out: OpenPull[] = [];
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const m = ROW.exec(line);
    if (m === null) return null;
    out.push({ number: Number(m[1]), head: m[2]!, base: m[3]!, commits: new Set(m[4] === "" ? [] : m[4]!.split(",")), train: m[5]!.startsWith("train/") && m[6] === "false" && m[7] === "Bot" && m[8]!.endsWith("merge-train") });
  }
  return out;
}

/**
 * The host `gh` must ask, from `origin`'s URL: `remoteSlug` drops it, and a same-named repo on gh's
 * default host would answer for this one. Undefined, for gh's default, when the URL names no real one:
 * an SSH alias (`work`, `github.com-work`), an IP address, or a git proxy (`/git/<owner>/<repo>`).
 */
export async function originHost(g: Git, top: string): Promise<string | undefined> {
  const r = await run(g, top, ["remote", "get-url", "origin"]);
  const url = ok(r) ? r.stdout.toString("utf8").trim() : "";
  const host = (/^(?:https?|ssh|git):\/\/(?:[^@/]*@)?([^/:]+)/.exec(url)?.[1] ?? /^(?:[^/@\s]+@)?([^/:\s]+):/.exec(url)?.[1])?.toLowerCase();
  if (host === undefined || !/\.[a-z]+$/.test(host) || /\/git\/[^/]+\/[^/]+$/.test(url)) return undefined;
  return host.replace(/^(?:www|ssh)\.github\.com$/, "github.com");
}

/**
 * Why `tip` is not a base to judge `head`, pull request `pr`'s, from; null when it is. `tip` must be on
 * the branch the pull request targets, or the range leaves out commits the merge ships; and both must
 * share `head`'s one merge-base, or the bar is read from an older registry.
 */
export async function baseGap(g: Git, top: string, tip: string, head: string, pr: number, target: string): Promise<string | null> {
  const ref = `refs/remotes/origin/${target}`;
  const at = await revParse(g, ref, top);
  if (at === null) return `#${pr} targets ${target}, which has no origin ref in this checkout: run git fetch origin ${shellQuote(`+refs/heads/${target}:${ref}`)}`;
  const [on, want, got] = await Promise.all([isAncestor(g, top, tip, at), forkOf(g, top, at, head), forkOf(g, top, tip, head)]);
  if (want.sha === undefined && want.fix !== undefined) return `#${pr} targets ${target}, which ${want.why}: merge ${shellQuote(`origin/${target}`)} into the branch`;
  return on && want.sha !== undefined && want.sha === got.sha ? null : `#${pr} targets ${target}, and --base does not leave it where this head does: pass --base ${shellQuote(`origin/${target}`)}`;
}

/** The commit of origin's default branch (`origin/HEAD`, else `origin/main` or `origin/master`) as far as this checkout knows, or null. */
export async function defaultTip(g: Git, top: string): Promise<string | null> {
  for (const name of ["HEAD", "main", "master"]) {
    const at = await revParse(g, `refs/remotes/origin/${name}`, top);
    if (at !== null) return at;
  }
  return null;
}

/** Whether `tip` is on origin's default branch, as far as this checkout knows. */
export async function onDefaultBranch(g: Git, top: string, tip: string): Promise<boolean> {
  const at = await defaultTip(g, top);
  return at !== null && (await isAncestor(g, top, tip, at));
}

/**
 * The open pull requests on `slug`, other than the judged one, that own a commit in `tip..head`. The
 * judged one is `pr`, else the only one at `head`. One that holds `head` itself counts too: a parent
 * that merged this branch in looks the same as a child pointed at the wrong base, and only the second
 * can be put right by its base.
 */
export async function readContained(
  g: Git,
  top: string,
  slug: string,
  at: { readonly tip: string; readonly head: string; readonly pr?: number | undefined },
): Promise<Contained> {
  const [owner, name] = slug.split("/");
  const host = await originHost(g, top);
  const [range, listed] = await Promise.all([
    run(g, top, ["rev-list", at.head, `^${at.tip}`, "--"]),
    g.run(
      ["gh", "api", "graphql", ...(host !== undefined ? ["--hostname", host] : []), "--paginate", "-f", `owner=${owner}`, "-f", `name=${name}`, "-f", `query=${QUERY}`, "--jq", JQ],
      { timeoutMs: LIST_TIMEOUT_MS },
    ),
  ]);
  if (!ok(range)) return { why: "git could not list the commits since the base" };
  if (!ok(listed)) {
    const detail = listed.kind === "exit" ? `exit ${listed.code}: ${listed.stderr.toString("utf8").replace(/[\s\x00-\x1f\x7f]+/g, " ").trim().slice(0, 300)}` : listed.kind;
    return { why: `gh could not list them on ${slug} (${detail}); it needs a login that can read pull requests (GH_TOKEN in CI)` };
  }
  const pulls = parseOpenPulls(listed.stdout.toString("utf8"));
  if (pulls === null) return { why: `gh's listing for ${slug} does not parse` };
  // A train of one can sit at the constituent's own head; it is judged only when nothing else is there.
  // With no judged pull request to tell apart, no train is left out.
  const here = pulls.filter((p) => p.head === at.head);
  const authored = here.filter((p) => !p.train);
  const atHead = authored.length > 0 ? authored : here;
  const own = at.pr !== undefined ? pulls.find((p) => p.number === at.pr) : atHead.length === 1 ? atHead[0] : undefined;
  if (at.pr !== undefined && own === undefined) return { why: `gh's listing for ${slug} does not list #${at.pr}, so it is not complete or #${at.pr} is not open` };
  if (atHead.length === 0) return { why: `gh's listing for ${slug} has no open pull request at ${at.head.slice(0, 12)}: push this head to its pull request first` };
  const gap = own === undefined ? null : await baseGap(g, top, at.tip, at.head, own.number, own.base);
  if (gap !== null) return { why: gap };
  const inRange = new Set(range.stdout.toString("utf8").split("\n").filter((l) => l !== ""));
  return { pulls: pulls.filter((p) => p !== own && !(p.train && own !== undefined) && (p.head === at.head || inRange.has(p.head) || [...p.commits].some((c) => inRange.has(c)))).sort((a, b) => a.number - b.number) };
}
