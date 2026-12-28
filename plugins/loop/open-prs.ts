/**
 * open-prs.ts — the pull requests a tpm loop would leave behind: open on GitHub, not a draft, not
 * labelled `train-ready`, and linked to an issue the TPM manages. `eris loop stop` asks before it stops
 * a tpm loop (stop.ts).
 *
 * Invariants:
 *  - the TPM's issues are its own and every open issue of that issue's project; with no project, its
 *    open sub-issues. A pull request is found by its link on an issue (`attachments`);
 *  - whether a pull request is open, a draft or labelled is GitHub's answer (`gh pr list`), never the
 *    copy on the issue;
 *  - it never throws: what could not be read is a line in `unread`, so the caller can go on without it;
 *  - every walk is bounded: `ISSUE_PAGES` pages, one `gh` call per repo under a deadline, and a `gh`
 *    that gives no answer once is not asked again.
 */

import * as Schema from "effect/Schema";
import { decodeResult, type GatesEndpoint, LINEAR_PATH, readGatesObject } from "eris/gates-contract";
import { childDetail, endpoint, type Run, runChild, which } from "./deps";
import { LoopFailure } from "./failure";
import { oneLine } from "./names";
import { CLOSED_STATE_TYPES } from "./transitions";

/** The label that hands a pull request to the merge train: nobody has to come back to it. */
export const TRAIN_READY = "train-ready";

const ISSUE_PAGES = 20;
const PRS_PER_REPO = 1000;
const GH_TIMEOUT_MS = 30_000;
/** The longest reason an `unread` line quotes. */
const REASON_MAX = 300;

const PR_URL_RE = /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+)\/pull\/([1-9][0-9]{0,9})(?:[/?#]|$)/;

const PageInfo = Schema.Struct({ hasNextPage: Schema.Boolean, endCursor: Schema.optionalKey(Schema.NullOr(Schema.String)) });
const IssueLinks = Schema.Struct({
  identifier: Schema.String,
  project: Schema.optionalKey(Schema.NullOr(Schema.Struct({ id: Schema.String }))),
  attachments: Schema.Struct({ nodes: Schema.Array(Schema.Struct({ url: Schema.String })), pageInfo: PageInfo }),
});
type IssueLinks = typeof IssueLinks.Type;
const IssueReply = Schema.Struct({ issue: IssueLinks });
const IssuesReply = Schema.Struct({ issues: Schema.Struct({ nodes: Schema.Array(IssueLinks), pageInfo: PageInfo }) });
const GhPrs = Schema.fromJsonString(Schema.Array(Schema.Struct({ number: Schema.Number, isDraft: Schema.Boolean, labels: Schema.Array(Schema.Struct({ name: Schema.String })) })));

/** The pull requests left open, as URLs, and what could not be read. */
export interface OpenPrs {
  readonly open: ReadonlyArray<string>;
  readonly unread: ReadonlyArray<string>;
}

const reason = (e: unknown): string => oneLine(e instanceof LoopFailure ? `${e.failure.slug}: ${e.failure.what}` : (e as Error).message).slice(0, REASON_MAX);

/** One `/v1/linear` GET, decoded; null (and a line in `unread`) when it gave no usable answer. */
async function read<S extends Schema.Top>(ep: GatesEndpoint, path: string, what: string, schema: S, unread: string[]): Promise<S["Type"] | null> {
  const got = await readGatesObject(ep, `${LINEAR_PATH}/${path}`, what);
  if (!got.ok) {
    unread.push(reason(new LoopFailure(got.failure)));
    return null;
  }
  const d = decodeResult(schema, got.value);
  if (d._tag === "Success") return d.success;
  unread.push(`${what} answered a body this eris does not read`);
  return null;
}

/** The TPM's issue and every open issue it manages, as far as the gateway answered. */
async function managedIssues(ep: GatesEndpoint, key: string, unread: string[]): Promise<ReadonlyArray<IssueLinks>> {
  const own = await read(ep, `issues/${encodeURIComponent(key)}`, `the read of ${key}`, IssueReply, unread);
  if (own === null) return [];
  const out: IssueLinks[] = [own.issue];
  const project = own.issue.project?.id;
  const what = project !== undefined ? `the open issues of ${key}'s project` : `the open sub-issues of ${key}`;
  let after: string | null = null;
  for (let page = 0; page < ISSUE_PAGES; page++) {
    const query = new URLSearchParams(project !== undefined ? { project } : { parent: key });
    for (const type of CLOSED_STATE_TYPES) query.append("exclude_state_type", type);
    if (after !== null) query.set("after", after);
    const got: typeof IssuesReply.Type | null = await read(ep, `issues?${query}`, what, IssuesReply, unread);
    if (got === null) return out;
    out.push(...got.issues.nodes);
    if (!got.issues.pageInfo.hasNextPage) return out;
    after = got.issues.pageInfo.endCursor ?? null;
    if (after === null) break;
  }
  unread.push(`${what} run past the ${out.length} read`);
  return out;
}

/** The numbers among `linked` that are open in `repo`, not a draft and not `train-ready`; `down` when gh gave no answer at all. */
async function leftOpen(run: Run, repo: string, linked: ReadonlySet<number>, unread: string[]): Promise<{ readonly numbers: ReadonlyArray<number>; readonly down: boolean }> {
  const r = await runChild(run, ["gh", "pr", "list", "--repo", repo, "--state", "open", "--limit", String(PRS_PER_REPO), "--json", "number,isDraft,labels"], { timeoutMs: GH_TIMEOUT_MS });
  if (r.kind === "failed") {
    unread.push(`gh pr list on ${repo} ${r.why}`);
    return { numbers: [], down: true };
  }
  if (r.code !== 0) {
    unread.push(`gh pr list on ${repo} exited ${r.code}: ${oneLine(childDetail(r)).slice(0, REASON_MAX)}`);
    return { numbers: [], down: false };
  }
  const d = decodeResult(GhPrs, r.stdout);
  if (d._tag !== "Success") {
    unread.push(`gh pr list on ${repo} printed no list this eris reads`);
    return { numbers: [], down: false };
  }
  if (d.success.length >= PRS_PER_REPO) unread.push(`${repo} has more than ${PRS_PER_REPO} open pull requests`);
  return { numbers: d.success.filter((p) => linked.has(p.number) && !p.isDraft && !p.labels.some((l) => l.name === TRAIN_READY)).map((p) => p.number), down: false };
}

async function collect(run: Run, key: string, unread: string[]): Promise<string[]> {
  const byRepo = new Map<string, Set<number>>();
  for (const issue of await managedIssues(await endpoint(run), key, unread)) {
    if (issue.attachments.pageInfo.hasNextPage) unread.push(`${issue.identifier} has more links than one read holds`);
    for (const { url } of issue.attachments.nodes) {
      const m = PR_URL_RE.exec(url);
      if (m === null) continue;
      const repo = m[1]!.toLowerCase();
      byRepo.set(repo, (byRepo.get(repo) ?? new Set()).add(Number(m[2])));
    }
  }
  if (byRepo.size === 0) return [];
  if (which("gh", run.env) === null) {
    unread.push("gh is not on PATH");
    return [];
  }
  const open: string[] = [];
  for (const [repo, linked] of [...byRepo].sort(([a], [b]) => a.localeCompare(b))) {
    const got = await leftOpen(run, repo, linked, unread);
    open.push(...[...got.numbers].sort((a, b) => a - b).map((n) => `https://github.com/${repo}/pull/${n}`));
    if (got.down) break;
  }
  return open;
}

/** The pull requests the tpm loop on `key` would leave open with nobody to land them. */
export async function openTpmPrs(run: Run, key: string): Promise<OpenPrs> {
  const unread: string[] = [];
  try {
    return { open: await collect(run, key, unread), unread };
  } catch (e) {
    return { open: [], unread: [...unread, reason(e)] };
  }
}
