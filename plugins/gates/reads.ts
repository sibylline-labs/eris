/**
 * reads.ts — `eris gates recent | attestations | show | usage | retention | archive | linear-teams |
 * linear-projects`: the org's Gates reads, and the one write among them (the forensic retention window),
 * over the gates client on the `eris login` bearer (docs/GATES.md).
 *
 * Invariants:
 *  - Every verb reads only: `retention set` is the one write, and it prints `<old> -> <new>` on stderr
 *    before it sends, sends once, and sends nothing when the window already holds or `--dry-run` is given.
 *  - A reply is passed through as the gateway sent it (`--output json`), or rendered from its documented
 *    fields; the CLI restates no route shape beyond the retention and usage replies the client decodes.
 *  - The gateway decides who may read or save: a refusal is the failure block, never a local role check.
 */

import {
  type ContractFailure,
  FORENSIC_RETENTION,
  type ForensicRetention,
  fetchGatesRetention,
  fetchGatesUsage,
  GATES_ARCHIVE_PATH,
  GATES_ATTESTATIONS_PATH,
  GATES_DOCTRINE_PATH,
  GATES_RECENT_RECEIPTS_PATH,
  GATES_RECORDS_PATH,
  GATES_REVIEWS_PATH,
  type GatesEndpoint,
  gatesEndpoint,
  ARTIFACTS_PATH,
  LINEAR_PROJECTS_PATH,
  LINEAR_TEAMS_PATH,
  putGatesRetention,
  readGatesObject,
} from "eris/gates-contract";
import { CliExit, readArgs, RESOLVER_OWN_HEADING_SLUGS, renderFailureBlock, resolveOrgBearer, shownWord, type VerbContext } from "../../src/cli/plugin";
import plugin from "./index";

const ROWS = plugin.rows;

/** What the network and the directory are in a test; the process's own when absent. */
export interface ReadsDeps {
  readonly home?: string;
  readonly cwd?: string;
  readonly fetch?: typeof globalThis.fetch;
}

const SHOW_KINDS = { receipt: GATES_RECORDS_PATH, doctrine: GATES_DOCTRINE_PATH, review: GATES_REVIEWS_PATH, artifact: ARTIFACTS_PATH } as const;
type ShowKind = keyof typeof SHOW_KINDS;

const usageFailure = (what: string, fix: string): ContractFailure => ({ slug: "gates-usage", what, fix, docs: "docs/ERRORS.md#gates-usage", exit: 2 });

function stop(ctx: VerbContext, f: ContractFailure): never {
  ctx.stderr.write(renderFailureBlock({ slug: f.slug, what: f.what, fix: f.fix, docs: f.docs }, ctx.erisDir));
  throw new CliExit(f.exit);
}

async function endpoint(ctx: VerbContext, deps: ReadsDeps): Promise<GatesEndpoint> {
  const bearer = await resolveOrgBearer({ home: deps.home ?? ctx.env.HOME ?? "", env: ctx.env, cwd: deps.cwd ?? process.cwd(), surface: "tracker" });
  if ("reason" in bearer) {
    const slug = RESOLVER_OWN_HEADING_SLUGS.has(bearer.slug) ? bearer.slug : "eris-login-required";
    const fix = slug === "eris-login-required" ? "Run 'eris login' once on this machine (or set ERIS_YAKS_TOKEN to a sib_ service token), then re-run." : bearer.fix;
    return stop(ctx, { slug, what: bearer.reason, fix, docs: `docs/ERRORS.md#${slug}`, exit: 3 });
  }
  const ep = gatesEndpoint(bearer.value.url, bearer.value.token, { fetch: deps.fetch });
  return ep.ok ? ep.value : stop(ctx, ep.failure);
}

/** A whole number in [1, max] from a flag's text, or a usage failure. */
function boundedInt(ctx: VerbContext, flag: string, text: string | undefined, max: number): number | undefined {
  if (text === undefined) return undefined;
  if (!/^\d{1,6}$/.test(text) || Number(text) < 1 || Number(text) > max) return stop(ctx, usageFailure(`${flag} ${text.slice(0, 20)} is not a whole number from 1 to ${max}`, `use ${flag} <1..${max}>`));
  return Number(text);
}

function query(params: Readonly<Record<string, string | number | undefined>>): string {
  const q = Object.entries(params).filter((e): e is [string, string | number] => e[1] !== undefined).map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`);
  return q.length === 0 ? "" : `?${q.join("&")}`;
}

/** The reply as JSON (`--output json`), or pretty-printed JSON for a shape the CLI does not tabulate. */
function printObject(ctx: VerbContext, value: unknown): void {
  ctx.stdout.write(`${ctx.format === "json" ? JSON.stringify(value) : JSON.stringify(value, null, 2)}\n`);
}

const tsv = (...cells: ReadonlyArray<string | number | null | undefined>): string => `${cells.map((c) => (c === null || c === undefined ? "-" : String(c).replace(/[\t\r\n]+/g, " "))).join("\t")}\n`;

async function runList(verb: "gates recent" | "gates attestations", path: string, what: string, args: string[], ctx: VerbContext, deps: ReadsDeps, max: number): Promise<number> {
  const a = readArgs(ROWS, verb, args, ctx);
  if (a === null) return 0;
  const limit = boundedInt(ctx, "--limit", a.flags["--limit"], max);
  const ep = await endpoint(ctx, deps);
  const got = await readGatesObject(ep, `${path}${query({ limit })}`, what);
  if (!got.ok) return stop(ctx, got.failure);
  printObject(ctx, got.value);
  return 0;
}

export const runRecent = (args: string[], ctx: VerbContext, deps: ReadsDeps = {}) => runList("gates recent", GATES_RECENT_RECEIPTS_PATH, "the recent receipts read", args, ctx, deps, 50);
export const runAttestations = (args: string[], ctx: VerbContext, deps: ReadsDeps = {}) => runList("gates attestations", GATES_ATTESTATIONS_PATH, "the attestations read", args, ctx, deps, 100);

export async function runShow(args: string[], ctx: VerbContext, deps: ReadsDeps = {}): Promise<number> {
  const a = readArgs(ROWS, "gates show", args, ctx);
  if (a === null) return 0;
  const [kind, ref] = a.pos;
  if (kind === undefined || ref === undefined || !(kind in SHOW_KINDS)) {
    return stop(ctx, usageFailure("gates show takes a kind and a sha", `use: eris gates show <${Object.keys(SHOW_KINDS).join("|")}> <sha>`));
  }
  if (!/^[0-9a-f]{12,64}$/.test(ref)) return stop(ctx, usageFailure(`'${shownWord(ref)}' is not a lowercase hex sha`, "pass the record sha a receipt comment or 'eris gates recent' names"));
  const ep = await endpoint(ctx, deps);
  const got = await readGatesObject(ep, `${SHOW_KINDS[kind as ShowKind]}/${ref}`, `the ${kind} read`);
  if (!got.ok) return stop(ctx, got.failure);
  printObject(ctx, got.value);
  return 0;
}

export async function runUsage(args: string[], ctx: VerbContext, deps: ReadsDeps = {}): Promise<number> {
  if (readArgs(ROWS, "gates usage", args, ctx) === null) return 0;
  const got = await fetchGatesUsage(await endpoint(ctx, deps));
  if (!got.ok) return stop(ctx, got.failure);
  if (ctx.format === "json") ctx.stdout.write(`${JSON.stringify(got.value)}\n`);
  else {
    const u = got.value;
    ctx.stdout.write(tsv("period", typeof u.period === "string" ? u.period : JSON.stringify(u.period)) + tsv("calls", u.calls) + tsv("included_calls", u.included_calls) + tsv("seats", u.seats) + tsv("spend_cap_calls", u.spend_cap_calls));
  }
  return 0;
}

export async function runRetention(args: string[], ctx: VerbContext, deps: ReadsDeps = {}): Promise<number> {
  const a = readArgs(ROWS, "gates retention", args, ctx);
  if (a === null) return 0;
  const [action = "show", window, extra] = a.pos;
  if (action !== "show" && action !== "set") return stop(ctx, usageFailure(`gates retention: unknown action '${shownWord(action)}'`, "use: eris gates retention [show | set <off|1y|3y|7y> [--dry-run]]"));
  if (action === "show" && window !== undefined) return stop(ctx, usageFailure("gates retention show takes no window", "use: eris gates retention show"));
  if (action === "set" && (window === undefined || extra !== undefined || !(FORENSIC_RETENTION as readonly string[]).includes(window))) {
    return stop(ctx, usageFailure(`gates retention set needs one window of ${FORENSIC_RETENTION.join(", ")}`, "use: eris gates retention set <off|1y|3y|7y> [--dry-run]"));
  }
  if (action === "show" && a.flags["--dry-run"] === true) return stop(ctx, usageFailure("--dry-run applies to 'retention set'", "use: eris gates retention set <window> --dry-run"));
  const ep = await endpoint(ctx, deps);
  const now = await fetchGatesRetention(ep);
  if (!now.ok) return stop(ctx, now.failure);
  if (action === "show") {
    if (ctx.format === "json") ctx.stdout.write(`${JSON.stringify(now.value)}\n`);
    else ctx.stdout.write(tsv("window", now.value.window) + tsv("updated_at", now.value.updated_at));
    return 0;
  }
  const next = window as ForensicRetention;
  const same = now.value.window === next;
  // The change is shown before it is sent; a dry run, or a window already held, stops here.
  ctx.stderr.write(`INFO retention: ${now.value.window} -> ${next}${same ? " (unchanged, nothing sent)" : a.flags["--dry-run"] === true ? " (dry run, nothing sent)" : ""}\n`);
  if (same || a.flags["--dry-run"] === true) {
    if (ctx.format === "json") ctx.stdout.write(`${JSON.stringify({ ...now.value, previous: now.value.window, applied: false })}\n`);
    else ctx.stdout.write(tsv("window", now.value.window) + tsv("applied", "no"));
    return 0;
  }
  const saved = await putGatesRetention(ep, next);
  if (!saved.ok) return stop(ctx, saved.failure);
  if (ctx.format === "json") ctx.stdout.write(`${JSON.stringify({ ...saved.value, previous: now.value.window, applied: true })}\n`);
  else ctx.stdout.write(tsv("window", saved.value.window) + tsv("updated_at", saved.value.updated_at) + tsv("applied", "yes"));
  return 0;
}

export async function runArchive(args: string[], ctx: VerbContext, deps: ReadsDeps = {}): Promise<number> {
  const a = readArgs(ROWS, "gates archive", args, ctx);
  if (a === null) return 0;
  const limit = boundedInt(ctx, "--limit", a.flags["--limit"], 50);
  const after = a.flags["--after"];
  const ep = await endpoint(ctx, deps);
  const off: ContractFailure = {
    slug: "gates-retention-off",
    what: "the org's forensic retention is off, so the archive holds nothing to read",
    fix: "Set a window first: eris gates retention set <1y|3y|7y>",
    docs: "docs/ERRORS.md#gates-retention-off",
    exit: 3,
  };
  const got = await readGatesObject(ep, `${GATES_ARCHIVE_PATH}${query({ after, limit })}`, "the archive read", { "409 forensic_retention_off": off });
  if (!got.ok) return stop(ctx, got.failure);
  printObject(ctx, got.value);
  return 0;
}

export async function runLinear(kind: "teams" | "projects", args: string[], ctx: VerbContext, deps: ReadsDeps = {}): Promise<number> {
  const refreshed = kind === "teams" ? readArgs(ROWS, "gates linear-teams", args, ctx) : readArgs(ROWS, "gates linear-projects", args, ctx);
  if (refreshed === null) return 0;
  const ep = await endpoint(ctx, deps);
  const refresh = kind === "teams" && (refreshed.flags as Record<string, unknown>)["--refresh"] === true ? "?refresh=1" : "";
  const got = await readGatesObject(ep, `${kind === "teams" ? LINEAR_TEAMS_PATH : LINEAR_PROJECTS_PATH}${refresh}`, `the tracker ${kind} read`);
  if (!got.ok) return stop(ctx, got.failure);
  printObject(ctx, got.value);
  return 0;
}
