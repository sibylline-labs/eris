/**
 * contained.ts — which other open pull requests a merge would carry: the ones owning a commit in the
 * range `--unlock merge` judges (`<base>..<head>`). An issue's receipts speak for its own pull request
 * only, so a merge that carries another one ships a change whose door nobody read.
 *
 * GitHub's open pull request listing is the source, each with its head and commits. Its commit-to-PR
 * index (`associatedPullRequests`) is not: it returns nothing for the head of some open pull requests.
 * A listing that cannot be read is `why`, never an empty answer.
 */

import { type Git, ok, run } from "./git";

/** One open pull request: its head and (up to its first 100) commits past its own base. */
export interface OpenPull {
  readonly number: number;
  readonly head: string;
  readonly commits: ReadonlySet<string>;
}

const LIST_TIMEOUT_MS = 120_000;
const ROW = /^([1-9][0-9]*)\t([0-9a-f]{40})\t((?:[0-9a-f]{40}(?:,[0-9a-f]{40})*)?)$/;
const QUERY =
  "query($owner:String!,$name:String!,$endCursor:String){repository(owner:$owner,name:$name){pullRequests(states:OPEN,first:100,after:$endCursor)" +
  "{pageInfo{hasNextPage endCursor} nodes{number headRefOid commits(first:100){nodes{commit{oid}}}}}}}";
const JQ = '.data.repository.pullRequests.nodes[]|[.number,.headRefOid,([.commits.nodes[].commit.oid]|join(","))]|@tsv';

/** The listing's rows, or null when any line is not one. */
function parseOpenPulls(text: string): OpenPull[] | null {
  const out: OpenPull[] = [];
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const m = ROW.exec(line);
    if (m === null) return null;
    out.push({ number: Number(m[1]), head: m[2]!, commits: new Set(m[3] === "" ? [] : m[3]!.split(",")) });
  }
  return out;
}

/**
 * The pull requests of `pulls` a merge of `head` carries, by number. One whose commits include `head`
 * is stacked on it, not carried by it. One at `head` itself is the judged pull request when it is `pr`,
 * or, with no `pr`, when it is the only one there; any other at `head` is carried.
 */
function carriedBy(pulls: ReadonlyArray<OpenPull>, range: ReadonlySet<string>, head: string, pr: number | undefined): OpenPull[] {
  const others = pulls.filter((p) => p.number !== pr);
  const atHead = others.filter((p) => p.head === head);
  const twins = pr === undefined && atHead.length === 1 ? [] : atHead;
  const owning = others.filter((p) => p.head !== head && !p.commits.has(head) && (range.has(p.head) || [...p.commits].some((c) => range.has(c))));
  return [...twins, ...owning].sort((a, b) => a.number - b.number);
}

/** The open pull requests on `slug`, other than the judged one, that own a commit in `tip..head`. */
export async function readContained(
  g: Git,
  top: string,
  slug: string,
  at: { readonly tip: string; readonly head: string; readonly pr?: number | undefined },
): Promise<{ readonly pulls: ReadonlyArray<OpenPull> } | { readonly why: string }> {
  const [owner, name] = slug.split("/");
  const [range, listed] = await Promise.all([
    run(g, top, ["rev-list", at.head, `^${at.tip}`, "--"]),
    g.run(["gh", "api", "graphql", "--paginate", "-f", `owner=${owner}`, "-f", `name=${name}`, "-f", `query=${QUERY}`, "--jq", JQ], { timeoutMs: LIST_TIMEOUT_MS }),
  ]);
  if (!ok(range)) return { why: "git could not list the commits since the base" };
  if (!ok(listed)) {
    const detail = listed.kind === "exit" ? `exit ${listed.code}: ${listed.stderr.toString("utf8").replace(/\s+/g, " ").trim().slice(0, 300)}` : listed.kind;
    return { why: `gh could not list them on ${slug} (${detail})` };
  }
  const pulls = parseOpenPulls(listed.stdout.toString("utf8"));
  if (pulls === null) return { why: `gh's listing for ${slug} does not parse` };
  if (at.pr !== undefined && !pulls.some((p) => p.number === at.pr)) return { why: `gh's listing for ${slug} does not list #${at.pr}, so it is not complete or #${at.pr} is not open` };
  return { pulls: carriedBy(pulls, new Set(range.stdout.toString("utf8").split("\n").filter((l) => l !== "")), at.head, at.pr) };
}
