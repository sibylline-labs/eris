/**
 * yak-admin.ts — `eris yak status`, `eris yak discover` and `eris yak config
 * get|set`: an org's destination for its yaks, read and set from the CLI.
 * Loaded only when one of them dispatches (the manifest is ./index.ts).
 *
 * The server answers `GET /v1/yaks/status`, `GET /v1/yaks/discovery`, and
 * `GET`/`PUT /v1/yaks/config` (shapes: `eris/yak-contract`, admin.ts). An org
 * with no config accepts yaks and parks them, so these verbs are how an agent
 * gets from `eris login` to yaks that file.
 *
 * `eris yak ready` is the exception to the failure rule below: it is what a
 * coding agent's SessionStart hook runs, so it reports every state on stdout
 * and exits 0 (`Promise<0>`), stderr empty.
 *
 * Invariants:
 *   - Unlike `eris yak issue|suggest|fatal`, every failure here (`ready` aside) is the §4
 *     block on stderr, nothing on stdout, exit 1: a config command that
 *     reported success it did not have leaves the org parked.
 *   - Under `--output json` stdout is the server's body, bare: the status, the
 *     discovery, the config read, or the stored config a set answered.
 *   - `config set` sends only the keys it was given. A name is resolved to its
 *     Linear id against discovery (a team by id, key or name; a project, state
 *     or label by id or name), case-insensitively, and must match exactly one.
 *     Every value resolves through discovery, a UUID included, so a set never
 *     stores an id the workspace does not list (or a group label, which Linear
 *     will not apply). `none` clears a project or state, and the labels.
 *   - The server replaces a map or object whole, so `config set` merges a verb
 *     label or a vendor project or state over the stored value before it sends
 *     it. A write by another admin between that read and the PUT is overwritten.
 *   - The bearer is read through the SDK's resolvers, the ones `eris yak` uses,
 *     and is never written to either stream.
 *   - One request at a time, each bounded by `ADMIN_TIMEOUT_MS` over the whole
 *     exchange, headers and body.
 */

import { homedir } from "node:os";
import { bearerOriginProblem, exitForSlug, httpAnswer, jsonOf, readArgs, renderFailureBlock, resolveOrgBearer, shownWord, type VerbContext } from "../../src/cli/gateway";
import {
  LinearId,
  YakConfigRead,
  YakDiscovery,
  YakStatus,
  YakStoredConfig,
  YakVerb,
  type YakConfig,
  type YakConfigPatch,
  type YakVendorDestination,
} from "eris/yak-contract";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import plugin from "./index";
import { openStruct } from "./open-struct";

// A `…Slug`-named union: `tests/errors-doc.test.ts` harvests its members.
export type YakAdminSlug =
  | "yak-admin-required"
  | "yak-admin-unavailable"
  | "yak-team-not-found"
  | "yak-linear-disconnected"
  | "yak-config-invalid"
  | "yak-config-set-empty"
  | "yak-config-no-match"
  | "yak-config-bad-value"
  | "yak-discover-unknown-kind";

const ADMIN_TIMEOUT_MS = 15_000;
const ADMIN_REPLY_MAX_BYTES = 4 * 1024 * 1024;
/** `ready` runs at every session start, so a dead endpoint costs at most this. */
const READY_TIMEOUT_MS = 3_000;

/** Where an admin can set the destination without the CLI: the dashboard's
 *  page (the eris-yaks skill gives its full address). */
export const DASH_CONFIG_PAGE = "the dashboard's /yak/config page";

export interface AdminDeps {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  home?: string;
  /** The directory whose `eris.yaml` selects the org; the process's cwd when absent. */
  cwd?: string;
}

export interface Failure {
  slug: string;
  what: string;
  fix?: string;
}

export type Outcome<T> = { ok: true; value: T } | { ok: false; failure: Failure };

const failed = <T>(failure: Failure): Outcome<T> => ({ ok: false, failure });

export interface Endpoint {
  url: string;
  token: string;
}

export async function resolveEndpoint(env: Record<string, string | undefined>, home: string, cwd: string): Promise<Outcome<Endpoint>> {
  const bearer = await resolveOrgBearer({ home, env, cwd });
  if ("reason" in bearer) return failed({ slug: bearer.slug, what: bearer.reason, fix: bearer.fix });
  return { ok: true, value: { url: bearer.value.url.replace(/\/+$/, ""), token: bearer.value.token } };
}

/**
 * The problem body's `code`: top level (RFC 7807, as Hera sends it), else the legacy `{error: {code}}`
 * shape. A code that is not a short snake_case word is dropped, so a server cannot put text of its
 * choosing (escape sequences, a credential) into a failure block; the refusal then maps to its
 * status's generic slug.
 */
export function problemCode(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const top = (body as { code?: unknown }).code;
  const error = (body as { error?: unknown }).error;
  const nested = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  const code = typeof top === "string" ? top : nested;
  return typeof code === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : undefined;
}

function refusal(status: number, code: string | undefined, target: string): Failure {
  const answered = `the yaks endpoint answered ${status}${code ? ` ${code}` : ""} for ${target}`;
  if (status === 401) {
    return { slug: "yak-unauthorized", what: `${answered}: it rejected the bearer token`, fix: "run: eris login\n(or check ERIS_YAKS_TOKEN when it is set)" };
  }
  if (status === 403 && code === "admin_required") {
    return {
      slug: "yak-admin-required",
      what: `${answered}: only an admin member of this org can discover Linear or set the yak config`,
      fix: `run 'eris login' and have a Linear admin of this workspace approve it (a member's login stays a member's)\nor have an admin set the destination on ${DASH_CONFIG_PAGE}`,
    };
  }
  if (status === 404 && code === "team_not_found") {
    return { slug: "yak-team-not-found", what: `${answered}: no such Linear team in this workspace`, fix: "list the teams: eris yak discover teams" };
  }
  if (status === 409 && code === "linear_disconnected") {
    return { slug: "yak-linear-disconnected", what: `${answered}: this org's Linear connection is missing or revoked`, fix: "an org admin reconnects it: eris org connect-linear (or the dashboard: Sign in with Linear, then install the Yaks app)" };
  }
  if (status === 422) {
    return { slug: "yak-config-invalid", what: `${answered}: the server refused the config`, fix: "an org's first set needs --team; every id must be one 'eris yak discover' lists; a cap or window must be within the org's plan" };
  }
  return { slug: "yak-admin-unavailable", what: answered, fix: "retry; 'eris yak status' shows whether the endpoint answers" };
}

/** One bounded request; the body parsed against `schema`. */
export async function request<S extends Schema.Top>(
  ep: Endpoint,
  method: "GET" | "PUT" | "POST" | "DELETE",
  path: string,
  schema: S,
  deps: AdminDeps,
  body?: unknown,
  refuse: (status: number, code: string | undefined, target: string) => Failure = refusal,
): Promise<Outcome<S["Type"]>> {
  const originProblem = bearerOriginProblem(ep.url, "the Yaks URL");
  if (originProblem !== null) {
    return failed({
      slug: "login-url-refused",
      what: originProblem,
      fix: "set ERIS_YAKS_URL to the gateway's https URL (http only for localhost, 127.0.0.1 or [::1]), or run 'eris login' again",
    });
  }
  const base = ep.url.replace(/\/+$/, "");
  const timeoutMs = deps.timeoutMs ?? ADMIN_TIMEOUT_MS;
  const target = `${method} ${base}${path}`;
  const got = await httpAnswer({
    method,
    url: `${base}${path}`,
    headers: { authorization: `Bearer ${ep.token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    timeoutMs,
    maxBytes: ADMIN_REPLY_MAX_BYTES,
    fetch: deps.fetchImpl,
  });
  if (got.kind !== "answer") {
    const what = got.kind === "timeout" ? `the yaks endpoint did not answer within ${timeoutMs}ms (${target})` : `cannot reach the yaks endpoint (${target}): ${got.message}`;
    return failed({ slug: "yak-admin-unavailable", what, fix: "check the network, and ERIS_YAKS_URL or the url in ~/.eris/yaks.json" });
  }
  const parsed = jsonOf(got.text);
  if (got.status < 200 || got.status > 299) return failed(refuse(got.status, problemCode(parsed), target));
  const shaped = HeraSchema.decodeResult(schema, parsed);
  if (Result.isFailure(shaped)) {
    return failed({ slug: "yak-admin-unavailable", what: `the yaks endpoint answered ${got.status} with a body that does not match the contract (${target})`, fix: "update eris: eris update" });
  }
  return { ok: true, value: shaped.success };
}

/** Where the verbs write: the payload, the block, the exit code. */
export function fail(ctx: VerbContext, failure: Failure): number {
  ctx.stderr.write(renderFailureBlock({ slug: failure.slug, what: failure.what, ...(failure.fix ? { fix: failure.fix } : {}) }, ctx.erisDir));
  return exitForSlug(failure.slug);
}

export function emitJson(ctx: VerbContext, value: unknown): number {
  ctx.stdout.write(`${JSON.stringify(value)}\n`);
  return 0;
}

/** Columns, two spaces apart, the last unpadded. */
export function table(rows: readonly (readonly string[])[]): string {
  if (rows.length === 0) return "";
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => r[i]!.length)));
  return rows.map((r) => r.map((cell, i) => (i === r.length - 1 ? cell : cell.padEnd(widths[i]!))).join("  ").trimEnd()).join("\n") + "\n";
}

export const home = (ctx: VerbContext, deps: AdminDeps) => deps.home ?? ctx.env.HOME ?? homedir();

// ---------------------------------------------------------------------------
// status
// ---------------------------------------------------------------------------

/** The org's status, or null when it could not be read: the parked-yak check
 *  after a submit (./yak.ts) calls it and stays silent on null. */
/**
 * The org's intake status.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/yak
 *   gated_by: srn:contract:olympus/object/token
 */
export async function readStatus(url: string, token: string, deps: AdminDeps): Promise<YakStatus | null> {
  const got = await request({ url: url.replace(/\/+$/, ""), token }, "GET", "/v1/yaks/status", YakStatus, deps);
  return got.ok ? got.value : null;
}

/** `GET /v1/org/me`: the caller's member and org, read through the same bounded request as the admin verbs. Fields beyond the three named pass through untouched, so `--output json` can print the body as-is. */
const OrgMe = openStruct({ orgId: Schema.String, memberId: Schema.String, role: Schema.String });
export type OrgMe = typeof OrgMe.Type;

/**
 * The signed-in org.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/org
 *   gated_by: srn:contract:olympus/object/token
 */
export async function readOrgMe(url: string, token: string, deps: AdminDeps): Promise<Outcome<OrgMe>> {
  return request({ url: url.replace(/\/+$/, ""), token }, "GET", "/v1/org/me", OrgMe, deps);
}

export async function runStatus(args: string[], ctx: VerbContext, deps: AdminDeps = {}): Promise<number> {
  const p = readArgs(plugin.rows, "yak status", args, ctx);
  if (p === null) return 0;
  // With an id it is one vendor report's status, not the org's.
  if (p.pos[0] !== undefined) return (await import("./yak-reports")).runReport(p.pos[0], ctx, deps);
  const ep = await resolveEndpoint(ctx.env, home(ctx, deps), deps.cwd ?? process.cwd());
  if (!ep.ok) return fail(ctx, ep.failure);
  const got = await request(ep.value, "GET", "/v1/yaks/status", YakStatus, deps);
  if (!got.ok) return fail(ctx, got.failure);
  const s = got.value;
  if (ctx.format === "json") return emitJson(ctx, s);
  ctx.stdout.write(
    table([
      ["configured:", s.configured ? "yes" : "no"],
      ["observations:", String(s.observation_count)],
      // A server that predates the pending fields answers neither: print the three rows it did.
      ...(s.pending_count === undefined
        ? []
        : [
            ["pending:", String(s.pending_count)],
            ["oldest pending:", s.oldest_pending_received_at ?? "none"],
          ]),
      ["last filed:", s.last_filed_issue_identifier ?? "none"],
    ]),
  );
  if (!s.configured) {
    ctx.stderr.write(`INFO yaks are accepted and parked until a destination is set: eris yak discover teams, then eris yak config set --team <key> (or ${DASH_CONFIG_PAGE})\n`);
  }
  return 0;
}

// ---------------------------------------------------------------------------
// ready
// ---------------------------------------------------------------------------

/** `eris --output json yak ready`. `configured` and `last_filed_issue_identifier`
 *  are null when the status was not read; `fix` is null only when ready. */
export interface YakReadiness {
  ready: boolean;
  signed_in: boolean;
  endpoint: "ok" | "refused" | "unreachable" | "skipped";
  configured: boolean | null;
  last_filed_issue_identifier: string | null;
  fix: string | null;
}

const FILING_VERBS = ["issue", "suggest", "fatal"] as const;

/** When to file, for the agent whose session start this is. The verb lines are
 *  the manifest rows' summaries, so `eris yak --help` and this cannot drift. */
function filingGuide(): string {
  const verbs = FILING_VERBS.map((v) => `- eris yak ${v}: ${plugin.rows[`yak ${v}`].summary}\n`).join("");
  return (
    "Yaks are on for this session. When your tooling fights back, file a yak in the same turn, before you report back, then carry on with the task. Tooling is any command, script, hook, skill or doc you work through, in this repo or your harness: it errors, blocks something legal, names a flag or file that doesn't exist, or fails silently. Filing is the expected response, not an escalation, and a yak never blocks the task.\n" +
    verbs +
    'Each takes --summary "<one line>" and --body "<what happened, what you expected>"; add --repro "<command>" when one shows it. Filing is deduplicated, so a repeat adds weight to an existing report.\n' +
    "A yak about eris itself or its shared harness (a skill, rule, hook, agent or any eris verb) also takes --vendor, which files it into the maintainers' tracker instead of this org's workspace. A yak about this repo's own tooling takes the default route, with no --vendor.\n"
  );
}

interface ReadyReport {
  line: string;
  guide: boolean;
  record: YakReadiness;
}

const LOGIN_NUDGE = "run 'eris login' (a person approves a short code in the browser) so this session can file yaks";

function notSignedIn(line: string, fix: string): ReadyReport {
  return { line: `yaks: ${line}`, guide: false, record: { ready: false, signed_in: false, endpoint: "skipped", configured: null, last_filed_issue_identifier: null, fix } };
}

async function readiness(env: Record<string, string | undefined>, home: string, deps: AdminDeps): Promise<ReadyReport> {
  const bearer = await resolveOrgBearer({ home, env, cwd: deps.cwd ?? process.cwd() });
  if ("reason" in bearer) {
    if (bearer.slug === "yak-config-permissive" || bearer.slug === "yak-config-malformed") {
      const fix = bearer.slug === "yak-config-permissive" ? "chmod 600 ~/.eris/yaks.json" : "eris login";
      return notSignedIn(`${bearer.reason}: ${fix === "eris login" ? "run 'eris login' to rewrite it" : `run '${fix}'`}`, fix);
    }
    if (bearer.slug === "eris-login-required") return notSignedIn(`not signed in: ${LOGIN_NUDGE}`, "eris login");
    if (bearer.slug === "yak-url-unresolved") return notSignedIn(`ERIS_YAKS_TOKEN is set but ERIS_YAKS_URL is not: ${bearer.fix}`, bearer.fix);
    return notSignedIn(`${bearer.reason}: ${bearer.fix}`, bearer.fix);
  }
  const ep = { url: bearer.value.url.replace(/\/+$/, ""), token: bearer.value.token };
  const got = await request(ep, "GET", "/v1/yaks/status", YakStatus, { ...deps, timeoutMs: deps.timeoutMs ?? READY_TIMEOUT_MS });
  if (!got.ok) {
    if (got.failure.slug === "yak-unauthorized") {
      return {
        line: `yaks: the yaks endpoint refused this machine's token: ${LOGIN_NUDGE}`,
        guide: false,
        record: { ready: false, signed_in: true, endpoint: "refused", configured: null, last_filed_issue_identifier: null, fix: "eris login" },
      };
    }
    return {
      line: `yaks: signed in, but ${got.failure.what}; a yak filed now still exits 0 and says whether it was delivered`,
      guide: true,
      record: { ready: false, signed_in: true, endpoint: "unreachable", configured: null, last_filed_issue_identifier: null, fix: got.failure.fix ?? "eris yak status" },
    };
  }
  const s = got.value;
  const last = s.last_filed_issue_identifier;
  if (!s.configured) {
    const fix = "eris yak discover teams, then eris yak config set --team <key>";
    return {
      line: `yaks: signed in, but no destination is set, so yaks are parked until an admin runs '${fix}' (or uses ${DASH_CONFIG_PAGE})`,
      guide: true,
      record: { ready: false, signed_in: true, endpoint: "ok", configured: false, last_filed_issue_identifier: last, fix },
    };
  }
  return {
    line: `yaks: ready (last filed ${last ?? "none yet"})`,
    guide: true,
    record: { ready: true, signed_in: true, endpoint: "ok", configured: true, last_filed_issue_identifier: last, fix: null },
  };
}

export async function runReady(args: string[], ctx: VerbContext, deps: AdminDeps = {}): Promise<0> {
  if (readArgs(plugin.rows, "yak ready", args, ctx) === null) return 0;
  const r = await readiness(ctx.env, home(ctx, deps), deps);
  if (ctx.format === "json") {
    ctx.stdout.write(`${JSON.stringify(r.record)}\n`);
    return 0;
  }
  ctx.stdout.write(`${r.line}\n${r.guide ? filingGuide() : ""}`);
  return 0;
}

// ---------------------------------------------------------------------------
// discover
// ---------------------------------------------------------------------------

const DISCOVER_KINDS = ["teams", "projects", "states", "labels"] as const;
type DiscoverKind = (typeof DISCOVER_KINDS)[number];
const isKind = (s: string): s is DiscoverKind => (DISCOVER_KINDS as readonly string[]).includes(s);

function discoveryPath(teamId: string | undefined): string {
  return `/v1/yaks/discovery${teamId === undefined ? "" : `?team_id=${encodeURIComponent(teamId)}`}`;
}

const lower = (s: string) => s.toLowerCase();

/** The one item `value` names: by id, else by any of `names`, case-insensitively. */
function pick<T extends { id: string }>(what: string, value: string, items: readonly T[], names: (item: T) => string[], label: (item: T) => string): Outcome<T> {
  const byId = items.find((item) => item.id === value);
  if (byId) return { ok: true, value: byId };
  const matches = items.filter((item) => names(item).some((n) => lower(n) === lower(value)));
  if (matches.length === 1) return { ok: true, value: matches[0]! };
  const candidates = (matches.length > 1 ? matches : items).map(label);
  return failed({
    slug: "yak-config-no-match",
    what: matches.length > 1 ? `${what} '${value}' matches ${matches.length} entries` : `no ${what} matches '${value}'`,
    fix: candidates.length > 0 ? `use an id or a unique name; one of:\n${candidates.slice(0, 20).join("\n")}` : `this workspace lists no ${what}s`,
  });
}

const teamLabel = (t: { id: string; key: string; name: string }) => `${t.key}  ${t.name}  ${t.id}`;
const named = (x: { id: string; name: string }) => `${x.name}  ${x.id}`;

/** Discovery for the team `team` names (id, key or name); the first team's when absent. */
async function discoverFor(ep: Endpoint, team: string | undefined, deps: AdminDeps): Promise<Outcome<YakDiscovery>> {
  // A UUID goes straight to `?team_id=`, which the server answers 404 for a team it does not list.
  const first = await request(ep, "GET", discoveryPath(team !== undefined && Result.isSuccess(HeraSchema.decodeResult(LinearId, team)) ? team : undefined), YakDiscovery, deps);
  if (!first.ok || team === undefined || first.value.team_id === team) return first;
  const chosen = pick("team", team, first.value.teams, (t) => [t.key, t.name], teamLabel);
  if (!chosen.ok) return chosen;
  if (chosen.value.id === first.value.team_id) return first;
  return request(ep, "GET", discoveryPath(chosen.value.id), YakDiscovery, deps);
}

function renderDiscovery(d: YakDiscovery, kind: DiscoverKind | undefined): string {
  const sections: string[] = [];
  const team = d.teams.find((t) => t.id === d.team_id);
  const show = (k: DiscoverKind) => kind === undefined || kind === k;
  if (show("teams")) sections.push(`teams:\n${table(d.teams.map((t) => [t.id === d.team_id ? "*" : " ", t.key, t.name, t.id]))}`);
  const of = team ? ` (team ${team.key})` : "";
  if (show("projects")) sections.push(`projects${of}:\n${table(d.projects.map((p) => [p.name, p.status.name, p.id]))}`);
  if (show("states")) {
    const states = [...d.workflow_states].sort((a, b) => a.position - b.position);
    sections.push(`states${of}:\n${table(states.map((s) => [s.name, s.type, s.id, s.id === d.default_state_id ? "(default)" : ""]))}`);
  }
  if (show("labels")) {
    const scope = (l: { teamId: string | null }) => (l.teamId === null ? "workspace" : "team");
    sections.push(`labels${of}:\n${table(d.labels.filter((l) => !l.isGroup).map((l) => [l.name, scope(l), l.id]))}`);
    const groups = d.labels.filter((l) => l.isGroup);
    // Groups are not usable as --labels; they are what --component-label-group takes.
    if (groups.length > 0) sections.push(`label groups${of}:\n${table(groups.map((l) => [l.name, scope(l), l.id]))}`);
  }
  return sections.join("\n");
}

export async function runDiscover(args: string[], ctx: VerbContext, deps: AdminDeps = {}): Promise<number> {
  const p = readArgs(plugin.rows, "yak discover", args, ctx);
  if (p === null) return 0;
  const kindArg = p.pos[0];
  if (kindArg !== undefined && !isKind(kindArg)) {
    return fail(ctx, { slug: "yak-discover-unknown-kind", what: `unknown discover kind '${shownWord(kindArg)}'`, fix: `use one of: ${DISCOVER_KINDS.join(", ")}` });
  }
  const ep = await resolveEndpoint(ctx.env, home(ctx, deps), deps.cwd ?? process.cwd());
  if (!ep.ok) return fail(ctx, ep.failure);
  const got = await discoverFor(ep.value, p.flags["--team"], deps);
  if (!got.ok) return fail(ctx, got.failure);
  if (ctx.format === "json") return emitJson(ctx, got.value);
  ctx.stdout.write(renderDiscovery(got.value, kindArg));
  return 0;
}

// ---------------------------------------------------------------------------
// config get | set
// ---------------------------------------------------------------------------

/** The label each verb's yaks carry, as `verb=name` (the id when the server sent no name), or `none`. */
function verbLabelsText(c: YakStoredConfig): string {
  const entries = Object.entries(c.config.verb_label_ids ?? {});
  return entries.length === 0 ? "none" : entries.map(([verb, id]) => `${verb}=${c.names?.labels?.[id] ?? id}`).join(", ");
}

function vendorText(v: YakConfig["vendor_destination"]): string {
  if (v === undefined || v === null) return "none (filed with this org's own yaks)";
  return `team ${v.team_id}, project ${v.project_id ?? NONE}, state ${v.state_id ?? NONE}`;
}

/** The component label group as `name  id`, the id alone when the server sent no name, or `none`. */
function groupText(c: YakStoredConfig): string {
  const id = c.config.component_label_group_id;
  if (id === undefined || id === null) return "none";
  const name = c.names?.labels?.[id];
  return name === undefined ? id : `${name}  ${id}`;
}

function renderConfig(c: YakStoredConfig): string {
  const cfg = c.config;
  // A row per key the server sent: one that predates a key prints no line for it.
  const row = (label: string, value: unknown, text: () => string) => (value === undefined ? [] : [[label, text()]]);
  return table([
    ["team:", cfg.team_id],
    ["project:", cfg.project_id ?? "none (team default)"],
    ["state:", cfg.state_id ?? "none (team default)"],
    ["labels:", cfg.label_ids.length > 0 ? cfg.label_ids.join(", ") : "none"],
    ...row("verb labels:", cfg.verb_label_ids, () => verbLabelsText(c)),
    ...row("auto-route projects:", cfg.auto_route_projects, () => (cfg.auto_route_projects ? "on" : "off")),
    ...row("component group:", cfg.component_label_group_id, () => groupText(c)),
    ...row("new issue cap:", cfg.new_issue_cap, () => String(cfg.new_issue_cap)),
    ...row("new issue window:", cfg.new_issue_window_minutes, () => `${cfg.new_issue_window_minutes} minutes`),
    ...row("comments cap:", cfg.comments_per_cluster_cap, () => String(cfg.comments_per_cluster_cap)),
    ...row("fatal urgent:", cfg.fatal_urgent, () => (cfg.fatal_urgent ? "on" : "off")),
    ...row("vendor destination:", cfg.vendor_destination, () => vendorText(cfg.vendor_destination)),
    ["updated:", `${c.updated_at} by ${c.updated_by.name}`],
  ]);
}

export async function runConfigGet(args: string[], ctx: VerbContext, deps: AdminDeps = {}): Promise<number> {
  if (readArgs(plugin.rows, "yak config get", args, ctx) === null) return 0;
  const ep = await resolveEndpoint(ctx.env, home(ctx, deps), deps.cwd ?? process.cwd());
  if (!ep.ok) return fail(ctx, ep.failure);
  const got = await request(ep.value, "GET", "/v1/yaks/config", YakConfigRead, deps);
  if (!got.ok) return fail(ctx, got.failure);
  if (ctx.format === "json") return emitJson(ctx, got.value);
  if (!got.value.configured) {
    ctx.stdout.write("configured: no\n");
    ctx.stderr.write(`INFO set a destination: eris yak config set --team <key> (teams: eris yak discover teams)\n`);
    return 0;
  }
  ctx.stdout.write(`configured: yes\n${renderConfig(got.value)}`);
  return 0;
}

const NONE = "none";
const SET_USAGE = `eris yak config set ${plugin.rows["yak config set"].usage}`;

type Patch = { -readonly [K in keyof YakConfigPatch]: YakConfigPatch[K] };
type SetFlags = NonNullable<ReturnType<typeof readSetArgs>>["flags"];
const readSetArgs = (args: string[], ctx: VerbContext) => readArgs(plugin.rows, "yak config set", args, ctx);

const isYakVerb = (s: string): s is YakVerb => (YakVerb.literals as readonly string[]).includes(s);

const badValue = (flag: string, takes: string, got: string): Outcome<never> => failed({ slug: "yak-config-bad-value", what: `${flag} takes ${takes}, got '${got}'`, fix: `eris yak config set ${flag} <value>, where the value is ${takes}` });

/** The keys whose flag value is the value stored: no lookup, and refused here when it cannot be one. */
function literalPatch(flags: SetFlags): Outcome<Patch> {
  const patch: Patch = {};
  for (const [flag, key] of [
    ["--auto-route-projects", "auto_route_projects"],
    ["--fatal-urgent", "fatal_urgent"],
  ] as const) {
    const given = flags[flag];
    if (given === undefined) continue;
    if (given !== "true" && given !== "false") return badValue(flag, "true or false", given);
    patch[key] = given === "true";
  }
  for (const [flag, key] of [
    ["--new-issue-cap", "new_issue_cap"],
    ["--new-issue-window-minutes", "new_issue_window_minutes"],
    ["--comments-per-cluster-cap", "comments_per_cluster_cap"],
  ] as const) {
    const given = flags[flag];
    if (given === undefined) continue;
    const n = /^[1-9]\d*$/.test(given) ? Number(given) : NaN;
    if (!Number.isSafeInteger(n)) return badValue(flag, "a whole number above zero", given);
    patch[key] = n;
  }
  return { ok: true, value: patch };
}

/** `--verb-label` as verb to label (or `none`). A verb named twice is refused: neither label is the obvious one. */
function verbLabels(given: readonly string[]): Outcome<Map<YakVerb, string>> {
  const byVerb = new Map<YakVerb, string>();
  for (const v of given) {
    const at = v.indexOf("=");
    const verb = v.slice(0, Math.max(at, 0)).trim();
    const label = v.slice(at + 1).trim();
    if (!isYakVerb(verb) || label === "" || byVerb.has(verb)) return badValue("--verb-label", `<verb>=<id|name|none>, once for each of ${YakVerb.literals.join(", ")}`, v);
    byVerb.set(verb, label);
  }
  return { ok: true, value: byVerb };
}

/** The vendor destination the three `--vendor-*` flags make of `stored`, whole, as the server takes it. */
async function vendorDestination(ep: Endpoint, flags: SetFlags, stored: YakVendorDestination | null, deps: AdminDeps): Promise<Outcome<YakVendorDestination | null>> {
  const team = flags["--vendor-team"];
  const project = flags["--vendor-project"];
  const state = flags["--vendor-state"];
  if (team === NONE) return { ok: true, value: null };
  const scope = team ?? stored?.team_id;
  if (scope === undefined) {
    return failed({ slug: "yak-config-invalid", what: "this org has no vendor destination yet, so its first set needs a team", fix: "eris yak config set --vendor-team <id|key|name> ..." });
  }
  const found = await discoverFor(ep, scope, deps);
  if (!found.ok) return found;
  const teamId = found.value.team_id ?? scope;
  // A project and state belong to a team, so another team starts without them.
  const kept = stored?.team_id === teamId ? stored : null;
  const dest = { team_id: teamId, project_id: kept?.project_id ?? null, state_id: kept?.state_id ?? null };
  if (project === NONE) dest.project_id = null;
  else if (project !== undefined) {
    const hit = pick("project", project, found.value.projects, (x) => [x.name], named);
    if (!hit.ok) return hit;
    dest.project_id = hit.value.id;
  }
  if (state === NONE) dest.state_id = null;
  else if (state !== undefined) {
    const hit = pick("state", state, found.value.workflow_states, (x) => [x.name], named);
    if (!hit.ok) return hit;
    dest.state_id = hit.value.id;
  }
  return { ok: true, value: dest };
}

export async function runConfigSet(args: string[], ctx: VerbContext, deps: AdminDeps = {}): Promise<number> {
  const p = readSetArgs(args, ctx);
  if (p === null) return 0;
  const team = p.flags["--team"];
  const project = p.flags["--project"];
  const state = p.flags["--state"];
  const labels = p.flags["--labels"].flatMap((v) => v.split(",")).map((v) => v.trim()).filter((v) => v.length > 0 && v !== NONE);
  const labelsGiven = p.flags["--labels"].length > 0;
  const group = p.flags["--component-label-group"];
  const vendorTeam = p.flags["--vendor-team"];
  const vendorPart = p.flags["--vendor-project"] ?? p.flags["--vendor-state"];
  if (Object.values(p.flags).every((v) => v === undefined || v.length === 0)) {
    return fail(ctx, { slug: "yak-config-set-empty", what: "eris yak config set was given nothing to set", fix: SET_USAGE });
  }
  const literal = literalPatch(p.flags);
  if (!literal.ok) return fail(ctx, literal.failure);
  const verbs = verbLabels(p.flags["--verb-label"]);
  if (!verbs.ok) return fail(ctx, verbs.failure);
  if (vendorTeam === NONE && vendorPart !== undefined) {
    return fail(ctx, { slug: "yak-config-bad-value", what: "--vendor-team none clears the whole vendor destination, so it takes no --vendor-project or --vendor-state", fix: "eris yak config set --vendor-team none" });
  }

  const ep = await resolveEndpoint(ctx.env, home(ctx, deps), deps.cwd ?? process.cwd());
  if (!ep.ok) return fail(ctx, ep.failure);

  const verbLookup = [...verbs.value.values()].some((label) => label !== NONE);
  const needsLookup = team !== undefined || (project !== undefined && project !== NONE) || (state !== undefined && state !== NONE) || labels.length > 0 || (group !== undefined && group !== NONE) || verbLookup;
  const vendorMerge = vendorPart !== undefined || (vendorTeam !== undefined && vendorTeam !== NONE);

  const patch = literal.value;
  let current: YakConfig | undefined;
  if ((needsLookup && team === undefined) || verbs.value.size > 0 || vendorMerge) {
    const stored = await request(ep.value, "GET", "/v1/yaks/config", YakConfigRead, deps);
    if (!stored.ok) return fail(ctx, stored.failure);
    if (stored.value.configured) current = stored.value.config;
    else if (team === undefined) {
      return fail(ctx, { slug: "yak-config-invalid", what: "this org has no config yet, so its first set needs a team", fix: "eris yak config set --team <id|key|name> ..." });
    }
  }
  const verbIds: Partial<Record<string, string>> = { ...current?.verb_label_ids };
  if (needsLookup) {
    // Names resolve against the team being set, else the one already stored.
    const found = await discoverFor(ep.value, team ?? current?.team_id, deps);
    if (!found.ok) return fail(ctx, found.failure);
    const d = found.value;
    const plainLabels = d.labels.filter((x) => !x.isGroup);
    if (team !== undefined) patch.team_id = d.team_id ?? team;
    if (project !== undefined && project !== NONE) {
      const hit = pick("project", project, d.projects, (x) => [x.name], named);
      if (!hit.ok) return fail(ctx, hit.failure);
      patch.project_id = hit.value.id;
    }
    if (state !== undefined && state !== NONE) {
      const hit = pick("state", state, d.workflow_states, (x) => [x.name], named);
      if (!hit.ok) return fail(ctx, hit.failure);
      patch.state_id = hit.value.id;
    }
    if (labelsGiven) {
      const ids: string[] = [];
      for (const l of labels) {
        const hit = pick("label", l, plainLabels, (x) => [x.name], named);
        if (!hit.ok) return fail(ctx, hit.failure);
        ids.push(hit.value.id);
      }
      patch.label_ids = ids;
    }
    if (group !== undefined && group !== NONE) {
      // Only a label group can be the component group: a plain label is refused, as a group is refused for --labels.
      const hit = pick("label group", group, d.labels.filter((x) => x.isGroup), (x) => [x.name], named);
      if (!hit.ok) return fail(ctx, hit.failure);
      patch.component_label_group_id = hit.value.id;
    }
    for (const [verb, label] of verbs.value) {
      if (label === NONE) continue;
      const hit = pick("label", label, plainLabels, (x) => [x.name], named);
      if (!hit.ok) return fail(ctx, hit.failure);
      verbIds[verb] = hit.value.id;
    }
  } else if (labelsGiven) {
    patch.label_ids = [];
  }
  for (const [verb, label] of verbs.value) if (label === NONE) delete verbIds[verb];
  if (verbs.value.size > 0) patch.verb_label_ids = verbIds;
  if (project === NONE) patch.project_id = null;
  if (state === NONE) patch.state_id = null;
  if (group === NONE) patch.component_label_group_id = null;
  if (vendorTeam !== undefined || vendorPart !== undefined) {
    const vendor = await vendorDestination(ep.value, p.flags, current?.vendor_destination ?? null, deps);
    if (!vendor.ok) return fail(ctx, vendor.failure);
    patch.vendor_destination = vendor.value;
  }

  const set = await request(ep.value, "PUT", "/v1/yaks/config", YakStoredConfig, deps, patch);
  if (!set.ok) return fail(ctx, set.failure);
  if (ctx.format === "json") return emitJson(ctx, set.value);
  ctx.stdout.write(`configured: yes\n${renderConfig(set.value)}`);
  ctx.stderr.write("INFO ✓ yak destination set; parked yaks file on the next drain\n");
  return 0;
}
