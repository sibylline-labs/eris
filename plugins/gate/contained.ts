/**
 * contained.ts — which other open pull requests a merge would carry: the ones owning a commit in the
 * range `--unlock merge` judges (`<base>..<head>`). An issue's receipts speak for its own pull request
 * only, so a merge that carries another one ships a change whose door nobody read.
 *
 * GitHub's open pull request listing is the source, each with its head, base and commits. Its
 * commit-to-PR index (`associatedPullRequests`) is not: it returns nothing for the head of some open
 * pull requests. The listing must name the judged pull request, or it is some other repo's or not
 * complete; and a range narrower than that pull request's own base would hide what it carries. A
 * question that cannot be answered is `why`, never an empty answer.
 */

import { type Git, ok, revParse, run } from "./git";

/** One open pull request: its head, the branch it targets, and (up to its first 100) commits past that branch. */
export interface OpenPull {
  readonly number: number;
  readonly head: string;
  readonly base: string;
  readonly commits: ReadonlySet<string>;
}

/** What a merge carries besides the judged pull request, or why that is not known. */
export type Contained = { readonly pulls: ReadonlyArray<OpenPull> } | { readonly why: string };

const LIST_TIMEOUT_MS = 120_000;
const ROW = /^([1-9][0-9]*)\t([0-9a-f]{40})\t([^\t]+)\t((?:[0-9a-f]{40}(?:,[0-9a-f]{40})*)?)$/;
const QUERY =
  "query($owner:String!,$name:String!,$endCursor:String){repository(owner:$owner,name:$name){pullRequests(states:OPEN,first:100,after:$endCursor)" +
  "{pageInfo{hasNextPage endCursor} nodes{number headRefOid baseRefName commits(first:100){nodes{commit{oid}}}}}}}";
const JQ = '.data.repository.pullRequests.nodes[]|[.number,.headRefOid,.baseRefName,([.commits.nodes[].commit.oid]|join(","))]|@tsv';

/** The listing's rows, or null when any line is not one. */
function parseOpenPulls(text: string): OpenPull[] | null {
  const out: OpenPull[] = [];
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const m = ROW.exec(line);
    if (m === null) return null;
    out.push({ number: Number(m[1]), head: m[2]!, base: m[3]!, commits: new Set(m[4] === "" ? [] : m[4]!.split(",")) });
  }
  return out;
}

/**
 * The host `gh` must ask, from `origin`'s URL: `remoteSlug` drops it, and a same-named repo on gh's
 * default host would answer for this one. An SSH alias (no dot) names none, so gh's default stands.
 */
function ghHost(url: string): string | undefined {
  const host = /^(?:https?|ssh|git):\/\/(?:[^@/]*@)?([^/:]+)/.exec(url)?.[1] ?? /^(?:[^/@\s]+@)?([^/:\s]+):/.exec(url)?.[1];
  if (host === undefined || !host.includes(".")) return undefined;
  return host.toLowerCase().replace(/^(?:www|ssh)\.github\.com$/, "github.com");
}

/**
 * Why `tip` is not a base pull request `pr`, which targets `target`, can be judged from; null when it is.
 * An older commit of that branch only widens the range; any other base hides commits the merge ships.
 */
export async function baseGap(g: Git, top: string, tip: string, pr: number, target: string): Promise<string | null> {
  const at = await revParse(g, `refs/remotes/origin/${target}`, top);
  if (at === null) return `#${pr} targets ${target}, which has no origin ref in this checkout: run 'git fetch origin ${target}'`;
  return ok(await run(g, top, ["merge-base", "--is-ancestor", tip, at])) ? null : `#${pr} targets ${target}, and --base is not on it: pass --base origin/${target}`;
}

/**
 * The open pull requests on `slug`, other than the judged one, that own a commit in `tip..head`. The
 * judged one is `pr`, else the only one at `head`. One that holds `head` itself counts too: a parent
 * that merged this branch in looks the same as a child pointed at the wrong base, and only the second
 * can be put right by its base. With `pr`, the caller has already held `tip` to its base.
 */
export async function readContained(
  g: Git,
  top: string,
  slug: string,
  at: { readonly tip: string; readonly head: string; readonly pr?: number | undefined },
): Promise<Contained> {
  const [owner, name] = slug.split("/");
  const url = await run(g, top, ["remote", "get-url", "origin"]);
  const host = ok(url) ? ghHost(url.stdout.toString("utf8").trim()) : undefined;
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
  const atHead = pulls.filter((p) => p.head === at.head);
  const own = at.pr !== undefined ? pulls.find((p) => p.number === at.pr) : atHead.length === 1 ? atHead[0] : undefined;
  if (at.pr !== undefined && own === undefined) return { why: `gh's listing for ${slug} does not list #${at.pr}, so it is not complete or #${at.pr} is not open` };
  if (atHead.length === 0) return { why: `gh's listing for ${slug} has no open pull request at ${at.head.slice(0, 12)}: push this head to its pull request first` };
  const gap = own === undefined || at.pr !== undefined ? null : await baseGap(g, top, at.tip, own.number, own.base);
  if (gap !== null) return { why: gap };
  const inRange = new Set(range.stdout.toString("utf8").split("\n").filter((l) => l !== ""));
  return { pulls: pulls.filter((p) => p !== own && (inRange.has(p.head) || [...p.commits].some((c) => inRange.has(c)))).sort((a, b) => a.number - b.number) };
}
