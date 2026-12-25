/**
 * olympus.ts — the optional signed-in read adapter: initiatives, projects and their issues from the
 * gateway's `/v1/linear` reads, and enrolment and review Epics from `/v1/socrates`, mapped onto the
 * audit snapshot. Every call is a GET on the `eris login` bearer.
 *
 * Invariants:
 *  - reads only: this module sends GET and nothing else;
 *  - every reply is decoded through a Schema before it is used; a reply that does not decode is a
 *    failed leg (`bad-reply`), never an empty one;
 *  - every walk is bounded (`PAGE_CEILINGS`): past a ceiling the leg fails as `truncated`, so part of
 *    an initiative is never audited as the whole of it;
 *  - issue rows are read only for projects that are not completed or canceled;
 *  - an initiative whose nested projects or sub-initiatives overflow one read is resolved from the
 *    paginated initiative and project lists instead, under the same ceilings.
 */

import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { decodeResult } from "eris/gates-contract";
import { bearerOriginProblem, httpAnswer, jsonOf } from "../../src/cli/gateway";
import { TPM_INITIATIVE_STATUSES, TPM_LIMITS, TPM_PROJECT_STATES, type TpmInitiative, type TpmIssue, type TpmProject, type TpmReviewEpic, type TpmSocrates } from "./contract";
import { isReviewEpic } from "./socrates";

/**
 * The page ceilings one audit may spend: at most 20 initiative reads, 10 project pages, per project 80 pages of open
 * issues, 40 of recently completed ones and 40 reads of an open parent's children.
 */
export const PAGE_CEILINGS = { initiatives: 20, projectPages: 10, issuePagesPerProject: 80, completedPagesPerProject: 40, parentReads: 40 } as const;

export interface Gateway {
  readonly url: string;
  readonly token: string;
  readonly fetch?: typeof globalThis.fetch | undefined;
}

export type LegFailure = { readonly kind: "unauthorized" | "unreachable" | "bad-reply" | "not-found" | "truncated" | "invalid-url"; readonly what: string };
export type Leg<A> = { readonly ok: true; readonly value: A } | { readonly ok: false; readonly failure: LegFailure };

const PageInfo = Schema.Struct({ hasNextPage: Schema.Boolean, endCursor: Schema.optionalKey(Schema.NullOr(Schema.String)) });
const connection = <S extends Schema.Top>(node: S) => Schema.Struct({ nodes: Schema.Array(node), pageInfo: PageInfo });
const Opt = Schema.optionalKey(Schema.NullOr(Schema.String));
const Named = Schema.Struct({ name: Schema.String });
const UpdateRef = Schema.Struct({ createdAt: Schema.String });

const WireInitiative = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  url: Schema.String,
  status: Schema.String,
  health: Opt,
  healthUpdatedAt: Opt,
  priority: Schema.optionalKey(Schema.Number),
  targetDate: Opt,
  startedAt: Opt,
  completedAt: Opt,
  lastUpdate: Schema.optionalKey(Schema.NullOr(UpdateRef)),
  parentInitiative: Schema.optionalKey(Schema.NullOr(Schema.Struct({ id: Schema.String }))),
  subInitiatives: connection(Schema.Struct({ id: Schema.String, status: Schema.String })),
  projects: connection(Schema.Struct({ id: Schema.String })),
  initiativeUpdates: connection(UpdateRef),
});
const InitiativesReply = Schema.Struct({ initiatives: connection(WireInitiative) });

const WireProject = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  url: Schema.String,
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  targetDate: Opt,
  priority: Schema.optionalKey(Schema.Number),
  progress: Schema.optionalKey(Schema.Number),
  startedAt: Opt,
  completedAt: Opt,
  canceledAt: Opt,
  lastUpdate: Schema.optionalKey(Schema.NullOr(UpdateRef)),
  lead: Schema.optionalKey(Schema.NullOr(Schema.Struct({ id: Schema.String }))),
  status: Schema.Struct({ type: Schema.String, name: Schema.String }),
  labels: connection(Named),
  initiatives: Schema.optionalKey(connection(Schema.Struct({ id: Schema.String }))),
});
const ProjectsReply = Schema.Struct({ projects: connection(WireProject) });

const Key = Schema.Struct({ identifier: Schema.String });
const WireIssue = Schema.Struct({
  identifier: Schema.String,
  title: Schema.String,
  url: Schema.String,
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  estimate: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  priority: Schema.optionalKey(Schema.Number),
  completedAt: Opt,
  projectMilestone: Schema.optionalKey(Schema.NullOr(Named)),
  state: Schema.Struct({ name: Schema.String, type: Schema.String }),
  project: Schema.optionalKey(Schema.NullOr(Schema.Struct({ id: Schema.String, name: Schema.String }))),
  parent: Schema.optionalKey(Schema.NullOr(Schema.Struct({ identifier: Schema.String }))),
  labels: connection(Named),
  relations: Schema.optionalKey(connection(Schema.Struct({ type: Schema.String, relatedIssue: Key }))),
  inverseRelations: Schema.optionalKey(connection(Schema.Struct({ type: Schema.String, issue: Key }))),
  comments: Schema.optionalKey(connection(Schema.Struct({ createdAt: Schema.String, body: Schema.String }))),
});
const IssuesReply = Schema.Struct({ issues: connection(WireIssue) });

const SettingsReply = Schema.Struct({ enrolment: Schema.Struct({ projects: Schema.Array(Schema.Struct({ id: Schema.String })) }) });
const StatusReply = Schema.Struct({
  pending_candidates: Schema.Number,
  oldest_pending_at: Opt,
  open_epics: Schema.Array(Schema.Struct({ epic: Schema.String, project: Schema.optionalKey(Schema.NullOr(Schema.String)), project_id: Opt, day: Opt, open_children: Schema.Number })),
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One GET, decoded; any non-2xx, unreachable host or undecodable body is a failed leg. */
async function get<S extends Schema.Top>(gw: Gateway, path: string, query: Record<string, string | readonly string[]>, schema: S, what: string): Promise<Leg<S["Type"]>> {
  const originProblem = bearerOriginProblem(gw.url, "the eris login URL");
  if (originProblem !== null) return { ok: false, failure: { kind: "invalid-url", what: originProblem } };
  const url = new URL(`${gw.url.replace(/\/+$/, "")}${path}`);
  for (const [k, v] of Object.entries(query)) for (const one of typeof v === "string" ? [v] : v) url.searchParams.append(k, one);
  const got = await httpAnswer({ method: "GET", url: url.toString(), headers: { authorization: `Bearer ${gw.token}`, accept: "application/json" }, timeoutMs: 60_000, maxBytes: 16 * 1024 * 1024, fetch: gw.fetch });
  if (got.kind !== "answer") return { ok: false, failure: { kind: "unreachable", what: `${what}: ${got.kind === "timeout" ? "timed out" : got.message}` } };
  if (got.status === 401) return { ok: false, failure: { kind: "unauthorized", what: `${what}: the gateway refused the login (401)` } };
  if (got.status === 404) return { ok: false, failure: { kind: "not-found", what: `${what}: not found (404)` } };
  if (got.status < 200 || got.status > 299) return { ok: false, failure: { kind: "bad-reply", what: `${what}: HTTP ${got.status}` } };
  if (got.truncated) return { ok: false, failure: { kind: "truncated", what: `${what}: the reply passed the size cap` } };
  const decoded = decodeResult(schema, jsonOf(got.text));
  return Result.isSuccess(decoded) ? { ok: true, value: decoded.success } : { ok: false, failure: { kind: "bad-reply", what: `${what}: ${decoded.failure.message}` } };
}

const legFail = <A>(kind: LegFailure["kind"], what: string): Leg<A> => ({ ok: false, failure: { kind, what } });

const instant = (s: string | null | undefined): string | null => {
  if (s === null || s === undefined) return null;
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
};
const day = (s: string | null | undefined): string | null => (s != null && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);
const priority = (n: number | undefined): number => (n !== undefined && Number.isInteger(n) && n >= 0 && n <= 4 ? n : 0);

// --- Linear -------------------------------------------------------------------------------------

type WireInit = typeof WireInitiative.Type;

const overflows = (w: WireInit): boolean => w.projects.pageInfo.hasNextPage || w.subInitiatives.pageInfo.hasNextPage;

/** `members` replaces the nested connections when the lists resolved them; absent, the nested read is the whole answer. */
function initiativeOf(w: WireInit, members?: { readonly project_ids: string[]; readonly sub_initiative_ids: string[] }): TpmInitiative | string {
  const status = (TPM_INITIATIVE_STATUSES as readonly string[]).includes(w.status) ? (w.status as TpmInitiative["status"]) : null;
  if (status === null) return `initiative ${w.name}: unknown status '${w.status}'`;
  if (members === undefined && overflows(w)) return `initiative ${w.name}: more projects or sub-initiatives than one read holds`;
  const last = instant(w.lastUpdate?.createdAt ?? w.initiativeUpdates.nodes[0]?.createdAt);
  return {
    id: w.id,
    name: w.name,
    url: w.url,
    status,
    priority: priority(w.priority),
    health: w.health ?? null,
    target_date: day(w.targetDate),
    started_at: instant(w.startedAt),
    completed_at: instant(w.completedAt),
    health_updated_at: instant(w.healthUpdatedAt),
    last_update_at: last,
    updates: w.initiativeUpdates.nodes.length > 0 ? w.initiativeUpdates.nodes.length : last !== null ? 1 : 0,
    project_ids: members?.project_ids ?? w.projects.nodes.map((p) => p.id),
    sub_initiative_ids: members?.sub_initiative_ids ?? w.subInitiatives.nodes.filter((s) => s.status !== "Completed").map((s) => s.id),
    labels: [],
  };
}

const INITIATIVE_URL_SLUG = /^https:\/\/linear\.app\/[A-Za-z0-9_-]+\/initiative\/([A-Za-z0-9_-]+)(?:[/?#].*)?$/;

/**
 * The initiative `ref` (UUID, short key `I-28`, slug or Linear initiative URL) and every sub-initiative under it, breadth first, at most `PAGE_CEILINGS.initiatives` reads.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/linear
 *   gated_by: srn:contract:olympus/object/token
 */
export async function readInitiatives(gw: Gateway, ref: string): Promise<Leg<TpmInitiative[]>> {
  const out: TpmInitiative[] = [];
  const queue = [INITIATIVE_URL_SLUG.exec(ref)?.[1] ?? ref];
  const seen = new Set<string>();
  let reads = 0;
  while (queue.length > 0) {
    const id = queue.shift() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    if (++reads > PAGE_CEILINGS.initiatives) return legFail("truncated", `initiative ${ref}: more than ${PAGE_CEILINGS.initiatives} initiatives under it`);
    const got = await get(gw, "/v1/linear/initiatives", { id }, InitiativesReply, `initiative ${id}`);
    if (!got.ok) return got;
    const node = got.value.initiatives.nodes[0];
    if (node === undefined) return legFail("not-found", `initiative ${id}: not found`);
    seen.add(node.id);
    if (overflows(node)) return readInitiativeTree(gw, ref, node);
    const mapped = initiativeOf(node);
    if (typeof mapped === "string") return legFail("bad-reply", mapped);
    out.push(mapped);
    queue.push(...mapped.sub_initiative_ids);
  }
  return { ok: true, value: out };
}

type WireProj = typeof WireProject.Type;

/** Every page of `/v1/linear/initiatives`, at most `PAGE_CEILINGS.initiatives`. */
async function readAllInitiatives(gw: Gateway): Promise<Leg<WireInit[]>> {
  const out: WireInit[] = [];
  let after: string | null = null;
  for (let page = 0; ; page++) {
    if (page >= PAGE_CEILINGS.initiatives) return legFail("truncated", `more than ${PAGE_CEILINGS.initiatives} pages of initiatives`);
    const got: Leg<typeof InitiativesReply.Type> = await get(gw, "/v1/linear/initiatives", after !== null ? { after } : {}, InitiativesReply, "initiatives");
    if (!got.ok) return got;
    out.push(...got.value.initiatives.nodes);
    const info: typeof PageInfo.Type = got.value.initiatives.pageInfo;
    if (!info.hasNextPage) return { ok: true, value: out };
    if (info.endCursor == null) return legFail("bad-reply", "initiatives: a next page with no cursor");
    after = info.endCursor;
  }
}

/**
 * The tree under `root` when one read cannot hold its nested projects or sub-initiatives: children come from each
 * initiative's `parentInitiative`, projects from the project list's `initiatives`, both read in full.
 */
async function readInitiativeTree(gw: Gateway, ref: string, root: WireInit): Promise<Leg<TpmInitiative[]>> {
  const all = await readAllInitiatives(gw);
  if (!all.ok) return all;
  const projects = await readAllProjects(gw, true);
  if (!projects.ok) return projects;
  const children = new Map<string, WireInit[]>();
  for (const w of all.value) {
    const parent = w.parentInitiative?.id;
    if (parent != null) children.set(parent, [...(children.get(parent) ?? []), w]);
  }
  const owned = new Map<string, string[]>();
  for (const p of projects.value) {
    if (p.initiatives?.pageInfo.hasNextPage) return legFail("truncated", `project ${p.name}: more initiatives than one read holds`);
    for (const i of p.initiatives?.nodes ?? []) owned.set(i.id, [...(owned.get(i.id) ?? []), p.id]);
  }
  const out: TpmInitiative[] = [];
  const seen = new Set<string>();
  const queue: WireInit[] = [root];
  while (queue.length > 0) {
    const w = queue.shift() as WireInit;
    if (seen.has(w.id)) continue;
    seen.add(w.id);
    const kids = children.get(w.id) ?? [];
    const mapped = initiativeOf(w, { project_ids: owned.get(w.id) ?? [], sub_initiative_ids: kids.filter((k) => k.status !== "Completed").map((k) => k.id) });
    if (typeof mapped === "string") return legFail("bad-reply", mapped);
    out.push(mapped);
    queue.push(...kids);
  }
  return { ok: true, value: out };
}

function projectOf(w: WireProj, issues: readonly TpmIssue[]): TpmProject | string {
  const state = (TPM_PROJECT_STATES as readonly string[]).includes(w.status.type) ? (w.status.type as TpmProject["state"]) : null;
  if (state === null) return `project ${w.name}: unknown status type '${w.status.type}'`;
  const counts = { triage: 0, backlog: 0, unstarted: 0, started: 0, done: 0, canceled: 0 };
  for (const i of issues) {
    const t = i.state.type;
    if (t === "completed") counts.done++;
    else if (t === "canceled" || t === "duplicate") counts.canceled++;
    else if (t === "triage" || t === "backlog" || t === "unstarted" || t === "started") counts[t]++;
  }
  const last = instant(w.lastUpdate?.createdAt);
  return {
    id: w.id,
    name: w.name,
    url: w.url,
    state,
    priority: priority(w.priority),
    progress: Math.min(1, Math.max(0, w.progress ?? 0)),
    lead_id: w.lead?.id ?? null,
    has_summary: (w.description ?? "").trim() !== "",
    target_date: day(w.targetDate),
    started_at: instant(w.startedAt),
    completed_at: instant(w.completedAt),
    canceled_at: instant(w.canceledAt),
    health_updated_at: last,
    last_update_at: last,
    updates: last !== null ? 1 : 0,
    transitions: [],
    initiative_ids: w.initiatives?.nodes.map((i) => i.id) ?? [],
    labels: w.labels.nodes.map((l) => l.name).slice(0, TPM_LIMITS.labels),
    issues: counts,
  };
}

function issueOf(w: typeof WireIssue.Type): TpmIssue {
  return {
    key: w.identifier,
    title: w.title,
    url: w.url,
    state: { name: w.state.name, type: w.state.type },
    priority: priority(w.priority),
    estimate: w.estimate ?? null,
    labels: w.labels.nodes.map((l) => l.name).slice(0, TPM_LIMITS.labels),
    created_at: instant(w.createdAt) ?? new Date(0).toISOString(),
    updated_at: instant(w.updatedAt) ?? new Date(0).toISOString(),
    completed_at: instant(w.completedAt),
    parent: w.parent?.identifier ?? null,
    project_id: w.project?.id ?? null,
    project_name: w.project?.name ?? null,
    milestone: w.projectMilestone?.name ?? null,
    description: w.description == null ? null : w.description.slice(0, TPM_LIMITS.body),
    relations: (w.relations?.nodes ?? []).map((r) => ({ type: r.type, key: r.relatedIssue.identifier })),
    inverse_relations: (w.inverseRelations?.nodes ?? []).map((r) => ({ type: r.type, key: r.issue.identifier })),
    comments: (w.comments?.nodes ?? []).map((c) => ({ created_at: instant(c.createdAt) ?? new Date(0).toISOString(), body: c.body.slice(0, TPM_LIMITS.body) })),
  };
}

const FULL = "description,relations,comments";
const OPEN_TYPES = ["triage", "backlog", "unstarted", "started"] as const;

/** Every page of `/v1/linear/issues` for `query`, at most `ceiling` pages, stopping early once `stop` says a page is past what is wanted. */
async function pagedIssues(gw: Gateway, projectId: string, query: Record<string, string | readonly string[]>, ceiling: number, what: string, stop?: (page: TpmIssue[]) => boolean): Promise<Leg<TpmIssue[]>> {
  const out: TpmIssue[] = [];
  let after: string | null = null;
  for (let page = 0; ; page++) {
    if (page >= ceiling) return legFail("truncated", `project ${projectId}: more than ${ceiling} pages of ${what}`);
    const got: Leg<typeof IssuesReply.Type> = await get(gw, "/v1/linear/issues", { ...query, ...(after !== null ? { after } : {}) }, IssuesReply, `${what} of project ${projectId}`);
    if (!got.ok) return got;
    const rows = got.value.issues.nodes.map(issueOf);
    out.push(...rows);
    const info: typeof PageInfo.Type = got.value.issues.pageInfo;
    if (!info.hasNextPage || (stop?.(rows) ?? false)) return { ok: true, value: out };
    if (info.endCursor == null) return legFail("bad-reply", `${what} of project ${projectId}: a next page with no cursor`);
    after = info.endCursor;
  }
}

/**
 * One project's issues without its closed history: every open issue, the completed ones inside `captureDays` (plus the newest
 * one older, so the project still shows done work), and the completed children of each open parent that has open children or
 * each empty open review Epic (with comments, so unanswered carry-over questions remain visible past `captureDays`).
 * Canceled and duplicate issues are never read; the audit needs them only as blocker targets, which stay unresolved.
 */
async function readIssues(gw: Gateway, projectId: string, captureDays: number, nowMs: number): Promise<Leg<TpmIssue[]>> {
  const open = await pagedIssues(gw, projectId, { project: projectId, include: FULL, exclude_state_type: ["completed", "canceled", "duplicate"] }, PAGE_CEILINGS.issuePagesPerProject, "open issues");
  if (!open.ok) return open;
  const cutoff = nowMs - captureDays * 86_400_000;
  const doneAt = (i: TpmIssue): number => Date.parse(i.completed_at ?? i.updated_at);
  const done = await pagedIssues(
    gw,
    projectId,
    { project: projectId, include: FULL, order_by: "updatedAt", exclude_state_type: [...["canceled", "duplicate"], ...OPEN_TYPES] },
    PAGE_CEILINGS.completedPagesPerProject,
    "completed issues",
    (page) => page.length > 0 && Date.parse(page[page.length - 1]!.updated_at) < cutoff,
  );
  if (!done.ok) return done;
  const recent = done.value.filter((i) => doneAt(i) >= cutoff);
  const rows = [...open.value, ...(recent.length > 0 ? recent : done.value.slice(0, 1))];
  const have = new Set(rows.map((i) => i.key));
  const openKeys = new Set(open.value.map((i) => i.key));
  const openWithChildren = new Set(open.value.filter((i) => i.parent !== null && openKeys.has(i.parent)).map((i) => i.parent!));
  const emptyReviewEpics = new Set(open.value.filter((i) => isReviewEpic(i) && !openWithChildren.has(i.key)).map((i) => i.key));
  const parents = [...new Set([...openWithChildren, ...emptyReviewEpics])];
  if (parents.length > PAGE_CEILINGS.parentReads) return legFail("truncated", `project ${projectId}: more than ${PAGE_CEILINGS.parentReads} open parents with open children or empty review Epics`);
  for (const parent of parents) {
    const query: Record<string, string | readonly string[]> = {
      parent,
      exclude_state_type: ["canceled", "duplicate", ...OPEN_TYPES],
      ...(emptyReviewEpics.has(parent) ? { include: FULL } : {}),
    };
    const kids = await pagedIssues(gw, projectId, query, PAGE_CEILINGS.completedPagesPerProject, `completed children of ${parent}`);
    if (!kids.ok) return kids;
    for (const k of kids.value) if (!have.has(k.key)) { have.add(k.key); rows.push(k); }
  }
  return { ok: true, value: rows };
}

/** Every project page, at most `PAGE_CEILINGS.projectPages`; `withInitiatives` asks for each project's initiatives. */
async function readAllProjects(gw: Gateway, withInitiatives = false): Promise<Leg<WireProj[]>> {
  const out: WireProj[] = [];
  let after: string | null = null;
  for (let page = 0; ; page++) {
    if (page >= PAGE_CEILINGS.projectPages) return legFail("truncated", `more than ${PAGE_CEILINGS.projectPages} pages of projects`);
    const got: Leg<typeof ProjectsReply.Type> = await get(gw, "/v1/linear/projects", { ...(withInitiatives ? { include: "initiatives" } : {}), ...(after !== null ? { after } : {}) }, ProjectsReply, "projects");
    if (!got.ok) return got;
    out.push(...got.value.projects.nodes);
    const info: typeof PageInfo.Type = got.value.projects.pageInfo;
    if (!info.hasNextPage) return { ok: true, value: out };
    if (info.endCursor == null) return legFail("bad-reply", "projects: a next page with no cursor");
    after = info.endCursor;
  }
}

/** How far back completed issues are read: `captureDays` before `nowMs`. */
export interface IssueWindow {
  readonly captureDays: number;
  readonly nowMs: number;
}

export interface LinearRead {
  readonly initiatives: TpmInitiative[];
  readonly projects: TpmProject[];
  readonly issues: TpmIssue[];
}

/** Bounded parallel project issue fetches so large top-level initiatives do not stall serially. */
const PROJECT_READ_CONCURRENCY = 5;

/** The projects `want` names (by id, or by exact name when `byName`), with issue rows for each open one. */
async function readProjects(gw: Gateway, want: (p: WireProj) => boolean, label: string, captureDays: number, nowMs: number): Promise<Leg<{ projects: TpmProject[]; issues: TpmIssue[] }>> {
  const all = await readAllProjects(gw);
  if (!all.ok) return all;
  const chosen = all.value.filter(want);
  if (chosen.length === 0) return legFail("not-found", `${label}: no such project`);
  if (chosen.length > TPM_LIMITS.projects) return legFail("truncated", `${label}: more than ${TPM_LIMITS.projects} projects`);
  const perProject: Array<Leg<{ readonly project: TpmProject; readonly rows: TpmIssue[] }> | undefined> = new Array(chosen.length);
  let cursor = 0;
  let failed: LegFailure | null = null;
  const worker = async () => {
    while (failed === null) {
      const idx = cursor++;
      if (idx >= chosen.length) return;
      const w = chosen[idx]!;
      let rows: TpmIssue[] = [];
      // A Completed project keeps its recent shipped issues: the capture checks judge them after the project closes.
      if (w.status.type !== "canceled") {
        const got = await readIssues(gw, w.id, captureDays, nowMs);
        if (!got.ok) {
          failed = got.failure;
          return;
        }
        rows = got.value;
      }
      const p = projectOf(w, rows);
      if (typeof p === "string") {
        failed = { kind: "bad-reply", what: p };
        return;
      }
      perProject[idx] = { ok: true, value: { project: p, rows } };
    }
  };
  await Promise.all(Array.from({ length: Math.min(PROJECT_READ_CONCURRENCY, chosen.length) }, worker));
  if (failed !== null) return { ok: false, failure: failed };
  const projects: TpmProject[] = [];
  const issues: TpmIssue[] = [];
  for (const entry of perProject) {
    if (entry === undefined || !entry.ok) return legFail("bad-reply", `${label}: missing project read`);
    projects.push(entry.value.project);
    issues.push(...entry.value.rows);
    if (issues.length > TPM_LIMITS.issues) return legFail("truncated", `${label}: more than ${TPM_LIMITS.issues} issues`);
  }
  return { ok: true, value: { projects, issues } };
}

/** A Linear project's short key as the Linear API prints it (`P-ABC-12`): the audit's project rows carry no such key. */
const SHORT_PROJECT_KEY = /^P-[A-Z][A-Z0-9]*-\d+$/i;
const PROJECT_URL_SLUG = /^https:\/\/linear\.app\/[A-Za-z0-9_-]+\/project\/([A-Za-z0-9_-]+)(?:[/?#].*)?$/;

/** Which projects `ref` names: by id, by Linear URL or slug (with or without its trailing id), or by exact name. */
export function projectMatcher(ref: string): ((p: { readonly id: string; readonly name: string; readonly url: string }) => boolean) | LegFailure {
  if (UUID.test(ref)) return (p) => p.id === ref;
  if (SHORT_PROJECT_KEY.test(ref)) {
    return { kind: "not-found", what: `project ${ref}: a short project key cannot be looked up; pass the project's Linear URL, slug, id or exact name` };
  }
  const slug = PROJECT_URL_SLUG.exec(ref)?.[1] ?? ref;
  return (p) => p.name === ref || p.url.endsWith(`/project/${slug}`) || p.url.endsWith(`-${slug}`);
}

export async function readLinearProject(gw: Gateway, ref: string, window: IssueWindow): Promise<Leg<LinearRead>> {
  const want = projectMatcher(ref);
  if (typeof want !== "function") return { ok: false, failure: want };
  const got = await readProjects(gw, want, `project ${ref}`, window.captureDays, window.nowMs);
  return got.ok ? { ok: true, value: { initiatives: [], ...got.value } } : got;
}

export async function readLinearInitiative(gw: Gateway, ref: string, window: IssueWindow): Promise<Leg<LinearRead>> {
  const inits = await readInitiatives(gw, ref);
  if (!inits.ok) return inits;
  const ids = new Set(inits.value.flatMap((i) => i.project_ids));
  if (ids.size === 0) return { ok: true, value: { initiatives: inits.value, projects: [], issues: [] } };
  const got = await readProjects(gw, (p) => ids.has(p.id), `initiative ${ref}`, window.captureDays, window.nowMs);
  if (!got.ok) return got;
  const missing = [...ids].filter((id) => !got.value.projects.some((p) => p.id === id));
  if (missing.length > 0) return legFail("truncated", `initiative ${ref}: ${missing.length} of its projects were not in the project list`);
  return { ok: true, value: { initiatives: inits.value, ...got.value } };
}

// --- Socrates -----------------------------------------------------------------------------------

/**
 * Read the Socrates settings and status.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/socrates
 *   gated_by: srn:contract:olympus/object/token
 */
export async function readSocrates(gw: Gateway): Promise<Leg<TpmSocrates>> {
  const settings = await get(gw, "/v1/socrates/settings", {}, SettingsReply, "socrates settings");
  if (!settings.ok) return settings;
  const status = await get(gw, "/v1/socrates/status", {}, StatusReply, "socrates status");
  if (!status.ok) return status;
  const epics: TpmReviewEpic[] = status.value.open_epics.slice(0, TPM_LIMITS.epics).map((e) => ({
    issue: e.epic,
    project_id: e.project_id ?? (e.project != null && UUID.test(e.project) ? e.project : null),
    project: e.project ?? null,
    day: day(e.day),
    open_children: Math.max(0, Math.trunc(e.open_children)),
  }));
  return {
    ok: true,
    value: {
      enrolled_project_ids: settings.value.enrolment.projects.map((p) => p.id).slice(0, TPM_LIMITS.ids),
      epics,
      pending_candidates: Math.max(0, Math.trunc(status.value.pending_candidates)),
      oldest_pending_at: instant(status.value.oldest_pending_at),
    },
  };
}
