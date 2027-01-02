/**
 * `eris gate ci` at the verb seam: the gate handler driven with argv, a loopback `Bun.serve` standing
 * in for the gateway (the hosted policy and settings, the receipt listings, the asks), a sandbox HOME
 * holding the login, and real git checkouts under .scratch/. The server logs every request it is
 * sent, method and path, which is the GET-only oracle. The bearer is assembled at runtime so no
 * literal trips a secret scanner.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { appendReceipt, computeGatesBundleSha, type GatesOrgBundle, type GatesSettings, sha256Hex } from "eris/gates-contract";
import { checkGates } from "../plugins/gate/check";
import { decodePrPayload, getOnlyFetch, issueKeyFrom, isValidRepoSlug, type KeySource, parseProfileLines, profileStrictlyHigher, resolveCiProfile } from "../plugins/gate/ci";
import { getOnlyEndpoint } from "../plugins/gate/ci-verb";
import { resolveTargetHead } from "../plugins/gate/artifact";
import { baseGap } from "../plugins/gate/contained";
import { GateFailure } from "../plugins/gate/failure";
import { frontendTouch } from "../plugins/gate/frontend";
import { gateHandler } from "../plugins/gate/gate";
import { liveGit } from "../plugins/gate/git";
import type { ChangeDoor, ChangeImpact, GateDefaults } from "../plugins/gate/index";
import { classifyMonotone, type Dim, type MonotoneSide } from "../plugins/gate/monotone";
import { validateSurfacesYaml } from "../plugins/gate/registry";
import { crossedSurfaces } from "../plugins/gate/slice";
import { storeEndpoint } from "../plugins/gate/store";
import { discoverPathsSurfaces } from "../plugins/gate/surfaces";
import { CliExit } from "../src/cli/ts-verb";

import { type FakeGh, fakeGh } from "./helpers/fake-gh";
import { freshReviews, REVIEW_SKILLS, reviewed } from "./helpers/reviewed";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
const ORG = "01HZX3K5Q8W2N4R6T8V0Y2B4D6";
const LOGIN = ["sib", ORG, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const NOW = new Date("2026-11-17T09:00:00.000Z");
const NOTE = "# review\nclean\n";

/** A hosted bundle whose active posture runs profile `ci` and sets sdk-check off; its signoff leaves unlock off. */
const BUNDLE: GatesOrgBundle = {
  active: "ci",
  postures: {
    ci: { name: "CI", bullets: ["Test posture."], policy: { profile_default: "ci", gates: { "sdk-check": "off" }, signoff: { "one-way": "human", "two-way": "self" } } },
  },
  profiles: { ci: ["plan-review", "sdk-check"] },
  loops: {},
};

interface StoredRow {
  comment_id: string;
  created_at: string;
  marker_version: "v2";
  payload: unknown;
}

let sandbox: string;
let home: string;
let gh: FakeGh;
let server: ReturnType<typeof Bun.serve>;
let store: Record<string, StoredRow[]>;
let copies: Record<string, { sha256: string; encoding: "gzip+base64"; content: string; bytes: number }>;
let seen: { method: string; path: string; search: string }[];
let clock: number;
let settings: GatesSettings;
let bundle: GatesOrgBundle;
/** What `/v1/asks` returns; filtered by `issue` query param when present. */
let asks: Array<Record<string, unknown>> = [];
/** What `/policy/resolve` answers for its query; null: a gateway without the route. */
let resolver: ((query: URLSearchParams) => { status?: number; body: Record<string, unknown> }) | null;

const ci = (over: Partial<GatesSettings["ci"]> = {}): GatesSettings => ({
  staleness: "soft",
  ci: { check_profile_in_ci: "on", untracked_prs: "block", bot_allowlist: ["renovate[bot]"], ...over },
});

async function route(method: string, url: URL): Promise<Response> {
  const sha = await computeGatesBundleSha(bundle, settings);
  if (method === "GET" && url.pathname === "/v1/gates/policy") return Response.json({ contract: "gates-contract/v1.5", bundle, bundle_sha: sha });
  if (method === "GET" && url.pathname === "/v1/gates/policy/resolve" && resolver !== null) {
    const { status = 200, body } = resolver(url.searchParams);
    return Response.json(status === 200 ? { contract: "gates-contract/v1.5", bundle_sha: sha, ...body } : body, { status });
  }
  if (method === "GET" && url.pathname === "/v1/gates/settings") return Response.json({ contract: "gates-contract/v1.5", settings, bundle_sha: sha });
  if (method === "GET" && url.pathname === "/v1/gates/receipts") {
    const issue = url.searchParams.get("issue") ?? "";
    return Response.json({ issue, receipts: store[issue] ?? [], invalid: 0, contract_version: "gates-contract/v1" });
  }
  if (method === "GET" && url.pathname.startsWith("/v1/gates/artifacts/")) {
    const digest = url.pathname.slice("/v1/gates/artifacts/".length);
    const copy = copies[digest];
    return copy === undefined
      ? Response.json({ status: 404, code: "artifact_not_found" }, { status: 404, headers: { "content-type": "application/problem+json" } })
      : Response.json({ ...copy, contract_version: "gates-contract/v1.2" });
  }
  if (method === "GET" && url.pathname === "/v1/asks") {
    const issue = url.searchParams.get("issue");
    return Response.json({ asks: issue === null ? asks : asks.filter((a) => (a.binds as { issue?: string }).issue === issue), next: null });
  }
  return Response.json({ status: 404, code: "not_found" }, { status: 404, headers: { "content-type": "application/problem+json" } });
}

beforeAll(() => {
  mkdirSync(join(REPO, ".scratch"), { recursive: true });
  sandbox = realpathSync(mkdtempSync(join(REPO, ".scratch", "gate-ci-")));
  gh = fakeGh(sandbox);
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      seen.push({ method: req.method, path: url.pathname, search: url.search });
      return route(req.method, url);
    },
  });
});

afterAll(() => {
  server.stop(true);
  rmSync(sandbox, { recursive: true, force: true });
});

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(sandbox, "home-")));
  mkdirSync(join(home, ".eris"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, ".eris", "yaks.json"), JSON.stringify({ url: `http://127.0.0.1:${server.port}`, token: LOGIN }), { mode: 0o600 });
  store = {};
  copies = {};
  seen = [];
  clock = 0;
  settings = ci();
  bundle = BUNDLE;
  asks = [];
  resolver = null;
});

function git(cwd: string, ...args: string[]): string {
  const r = Bun.spawnSync(["git", "-c", "user.email=t@example.com", "-c", "user.name=T", "-c", "commit.gpgsign=false", ...args], { cwd, env: { PATH: process.env.PATH, HOME: home } });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
}

function write(dir: string, rel: string, body: string): void {
  mkdirSync(join(dir, rel, ".."), { recursive: true });
  writeFileSync(join(dir, rel), body);
}

const REGISTRY = `surfaces:
  auth:
    paths:
      - src/auth/**
      - src/session.ts
    one_way_unlock:
      merge: [adversarial-review]
    ledger: ABC-9
    change_budget: 2
${REVIEW_SKILLS}`;

/**
 * `acme/shop` on `main` with the auth surface registered, checked out on `feat`, whose one commit runs
 * `change` and commits a review note; `seed` adds files to the base commit. Returns the checkout, the head and the base sha.
 */
function shop(change: (d: string) => void = (d) => write(d, "src/auth/login.ts", "export const a = 2;\n"), seed: (d: string) => void = () => {}) {
  const d = realpathSync(mkdtempSync(join(sandbox, "repo-")));
  write(d, ".claude/surfaces.yml", REGISTRY);
  write(d, "src/auth/login.ts", "export const a = 1;\n");
  write(d, "src/other.ts", "x\n");
  seed(d);
  git(d, "init", "-q", "-b", "main");
  git(d, "remote", "add", "origin", "git@github.com:acme/shop.git");
  git(d, "add", "-A");
  git(d, "commit", "-q", "-m", "base");
  git(d, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(d, "checkout", "-q", "-b", "feat");
  change(d);
  write(d, "review.md", NOTE);
  git(d, "add", "-A");
  git(d, "commit", "-q", "-m", "change");
  return { d, head: git(d, "rev-parse", "HEAD"), base: git(d, "rev-parse", "main") };
}

/**
 * `main` fixes the auth surface and merges `feat`; `feat` merges that fix with `-s ours`, which throws it
 * away. The two then have two merge-bases, and git lists the one `later` names first: from `feat`'s, the
 * change is empty. `seed` adds files to the base commit.
 */
function crissCross(later: "fix" | "feat", seed: (d: string) => void = () => {}) {
  const { d } = shop((x) => write(x, "src/other.ts", "y\n"), seed);
  const day = (n: number) => ({ GIT_AUTHOR_DATE: `2026-11-0${n}T00:00:00Z`, GIT_COMMITTER_DATE: `2026-11-0${n}T00:00:00Z` });
  const on = (n: number, ...args: string[]) => {
    const r = Bun.spawnSync(["git", "-c", "user.email=t@example.com", "-c", "user.name=T", "-c", "commit.gpgsign=false", ...args], { cwd: d, env: { PATH: process.env.PATH, HOME: home, ...day(n) } });
    if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  };
  on(later === "feat" ? 3 : 2, "commit", "-q", "--amend", "--no-edit", "--reset-author");
  const feat = git(d, "rev-parse", "HEAD");
  git(d, "checkout", "-q", "main");
  write(d, "src/auth/login.ts", "export const a = 'fixed';\n");
  on(later === "fix" ? 3 : 2, "commit", "-q", "-a", "-m", "fix");
  const fix = git(d, "rev-parse", "HEAD");
  on(4, "merge", "-q", "--no-ff", "--no-edit", feat);
  git(d, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(d, "checkout", "-q", "feat");
  on(4, "merge", "-q", "--no-edit", "-s", "ours", fix);
  expect(git(d, "merge-base", "main", "feat")).toBe(later === "fix" ? fix : feat);
  return { d, head: git(d, "rev-parse", "HEAD"), base: git(d, "rev-parse", "main") };
}

/** The recorded fixture event with the checkout's shas filled in, and `pr` overriding its fields. */
function event(head: string, base: string, pr: { title?: string; ref?: string; login?: string; number?: number | null; repo?: string; labels?: string[] } = {}): string {
  const ev = JSON.parse(readFileSync(join(REPO, "tests", "fixtures", "gate-ci", "pull_request.json"), "utf8"));
  ev.pull_request.head.sha = head;
  ev.pull_request.base.sha = base;
  if (pr.title !== undefined) ev.pull_request.title = pr.title;
  if (pr.ref !== undefined) ev.pull_request.head.ref = pr.ref;
  if (pr.login !== undefined) ev.pull_request.user.login = pr.login;
  if (pr.labels !== undefined) ev.pull_request.labels = pr.labels.map((name) => ({ name }));
  if (pr.number === null) {
    delete ev.number;
    delete ev.pull_request.number;
  } else if (pr.number !== undefined) {
    ev.number = pr.number;
    ev.pull_request.number = pr.number;
  }
  if (pr.repo !== undefined) {
    ev.pull_request.base.repo = { full_name: pr.repo };
    ev.repository.full_name = pr.repo;
  }
  const file = join(realpathSync(mkdtempSync(join(sandbox, "event-"))), "event.json");
  writeFileSync(file, JSON.stringify(ev));
  return file;
}

const at = () => new Date(Date.UTC(2026, 10, 17, 8, 0, clock++)).toISOString();

function put(issue: string, payload: Record<string, unknown>): void {
  (store[issue] ??= []).push({ comment_id: `c-${clock}`, created_at: at(), marker_version: "v2", payload });
}

const text = (content: string) => ({ kind: "text", content, sha256: sha256Hex(content) });

/** A PASS receipt on `issue` for `gate` over the review note committed at `commit`. */
const bound = (gate: string, commit: string, issue = "ABC-1", over: Record<string, unknown> = {}) => ({
  schema: "gate-receipt@v2",
  gate,
  issue,
  verdict: "PASS",
  artifact: { _tag: "git", repo: "acme/shop", ref: "feat", commit, path: "review.md", sha256: sha256Hex(NOTE) },
  actor: "op@example.com",
  evidence: [],
  recorded_at: "2026-11-17T08:00:00.000Z",
  ...over,
});

/** A PASS receipt on `issue` over a file outside any repo. */
function fileReceipt(gate: string, issue: string, over: Record<string, unknown> = {}) {
  const path = join(home, `${gate}.md`);
  writeFileSync(path, "# a\n");
  return { ...bound(gate, "", issue), artifact: { _tag: "file", path, sha256: sha256Hex("# a\n") }, ...over };
}

const signoff = (head: string) => bound("door-signoff", head, "ABC-1", { authorized: "Pat asked: ship it", evidence: [text("door: merge")] });

/** Every fact the unlock leg reads on the ledger: a fresh baseline and this head's announcement. */
function ledger(head: string): void {
  put("ABC-9", fileReceipt("audit-surfaces", "ABC-9"));
  put("ABC-9", fileReceipt("unlocked-merge", "ABC-9", { evidence: [text(["unlocked one-way: merge", "surface: auth", `issue: ABC-1 head: ${head}`].join("\n"))] }));
}

interface Ran {
  code: number;
  out: string;
  err: string;
}

async function gateCi(cwd: string, ev: string, extraDefaults: Partial<GateDefaults> = {}, openPrs?: Parameters<FakeGh["list"]>[0]): Promise<Ran> {
  let out = "";
  let err = "";
  // The judged pull request is the only open one unless the test says otherwise; an event that is not one lists none.
  const pr = (JSON.parse(readFileSync(ev, "utf8")) as { pull_request?: { number?: number; head?: { sha?: string } } } | null)?.pull_request;
  gh.list(openPrs !== undefined ? openPrs : pr?.head?.sha === undefined ? [] : [[pr.number ?? 1, pr.head.sha, [pr.head.sha]]]);
  const ctx = {
    erisDir: REPO,
    env: { HOME: home, PATH: gh.path, GIT_CEILING_DIRECTORIES: sandbox, ERIS_CLONES_FILE: join(home, "none.json") },
    stdout: { write: (s: string) => ((out += s), true) },
    stderr: { write: (s: string) => ((err += s), true) },
    format: "text" as const,
  };
  try {
    return { code: await gateHandler({ reviews: freshReviews, ...extraDefaults }, { home, cwd, now: () => NOW, sleep: async () => {}, jitter: () => 0 })(["ci", "--event", ev], ctx), out, err };
  } catch (e) {
    if (e instanceof CliExit) return { code: e.code, out, err };
    throw e;
  }
}

const policyRow = async () => `@policy\t${await computeGatesBundleSha(bundle, settings)}\tci\n`;

describe("issueKeyFrom", () => {
  // admits: algorithmic: a key read from the wrong place routes a ticketed PR to gate-issue-missing, or an untracked one past it; regexes no type sees.
  it("reads the key from the head ref first, then the title, and none from a key-shaped substring", () => {
    const table: Array<[string, string, { key: string | null; from: KeySource }]> = [
      ["alice/abc-1-thing", "Anything", { key: "ABC-1", from: "ref" }],
      ["abc-12", "ABC-99 title", { key: "ABC-12", from: "ref" }],
      ["feat", "ABC-7: fix the gate", { key: "ABC-7", from: "title" }],
      ["feat", "[ABC-1234] fix", { key: "ABC-1234", from: "title" }],
      ["renovate/abc-lib-2.x", "Update lib", { key: null, from: "none" }],
      ["feat", "bump XABCX-12a", { key: null, from: "none" }],
      ["feat", "no key here", { key: null, from: "none" }],
    ];
    expect(table.map(([ref, title]) => issueKeyFrom(ref, title))).toEqual(table.map(([, , want]) => want));
  });
});

describe("parseProfileLines & resolveCiProfile", () => {
  // admits: algorithmic: regex and strictness ordering decide whether understand-scope escalates gate ci; a misparsed bullet/bold/italic/annotation drops an escalation or misreads prose as a profile.
  it("parses profile: lines across bullets, backticks, bold, italic, case and trailing reasons, and ignores non-matching lines", () => {
    /** When parseProfileLines drops formatted profile lines (including bold/italic values) or matches prose containing 'profile:', gate ci either misses an escalation or escalates spuriously: observed on the extracted token list. */
    expect(
      parseProfileLines([
        "profile: deep",
        "Profile: Deep — trigger: one-way-door",
        "**profile:** deep (U2)",
        "**profile**: custom-strict, extra",
        "profile: **deep**",
        "**profile: deep**",
        "**profile:** **deep** (U2)",
        "profile: *deep*",
        "*profile:* *deep*",
        "profile: _deep_",
        "profile: spine",
        "profile:",
        "profile: **",
        "profile: <name>",
        "profile: **<name>**",
        "profile: deep*bad",
        "profile: deep_bad",
        "we discussed profile: deep",
        "my-profile: deep",
      ]),
    ).toEqual(["deep", "deep", "deep", "custom-strict", "deep", "deep", "deep", "deep", "deep", "deep", "spine"]);
  });

  // admits: algorithmic: custom profile escalation must only allow strict supersets of profile_default (with duplicate-safe set comparison) while refusing subsets, unrelated close profiles, and unknown names.
  it("orders routing profiles by rank and custom profiles by strict gate superset", () => {
    /** When profileStrictlyHigher allows lowering or unrelated profiles, gate ci drops required gates; when it rejects valid custom supersets, custom orgs cannot escalate: observed on the boolean verdicts and resolveCiProfile output. */
    const profiles = {
      ci: { require: ["plan-review", "plan-review"], forbid: [] },
      strict: { require: ["plan-review", "sdk-check"], forbid: [] },
      narrow: { require: ["plan-review"], forbid: [] },
      terminus: { require: ["close-ledger"], forbid: ["improvement-loop"] },
    };
    expect(profileStrictlyHigher("deep", "spine", {})).toBe(true);
    expect(profileStrictlyHigher("spine", "deep", {})).toBe(false);
    expect(profileStrictlyHigher("strict", "ci", profiles)).toBe(true);
    expect(profileStrictlyHigher("narrow", "ci", profiles)).toBe(false);
    expect(profileStrictlyHigher("terminus", "ci", profiles)).toBe(false);
    expect(profileStrictlyHigher("unknown", "ci", profiles)).toBe(false);

    // Effective gate mode (profile_gates) prevents a raw gate superset from lowering a raised gate.
    const raisedProfiles = {
      ci: { require: ["plan-review", "sdk-check"], forbid: [] },
      "ci-extra": { require: ["plan-review", "sdk-check", "docs-and-skills"], forbid: [] },
      "ci-same": { require: ["plan-review", "sdk-check"], forbid: [] },
    };
    const raisedPolicy = { gates: { "sdk-check": "off" as const }, profile_gates: { ci: { "sdk-check": "on" as const } } };
    expect(profileStrictlyHigher("ci-extra", "ci", raisedProfiles, raisedPolicy)).toBe(false);
    expect(profileStrictlyHigher("ci-extra", "ci", raisedProfiles, { ...raisedPolicy, profile_gates: { ci: { "sdk-check": "on" }, "ci-extra": { "sdk-check": "on" } } })).toBe(true);
    expect(profileStrictlyHigher("ci-same", "ci", raisedProfiles, { gates: { "sdk-check": "off" }, profile_gates: { "ci-same": { "sdk-check": "on" } } })).toBe(true);

    // Inline `profile: spine` takes precedence over prose in the artifact so an example bullet in a scope note does not spuriously escalate.
    const scope = bound("understand-scope", "a".repeat(40), "ABC-1", { evidence: [text("profile: spine")] }) as unknown as Parameters<typeof resolveCiProfile>[0]["receipts"][number];
    const bytes = new Map([[scope, new TextEncoder().encode("- profile: deep\n")]]);
    expect(
      resolveCiProfile({
        issue: "ABC-1",
        policy: { profile_default: "spine" },
        profiles: { spine: { require: ["plan-review"], forbid: [] }, deep: { require: ["plan-review", "sdk-check"], forbid: [] } },
        receipts: [scope],
        artifactBytes: bytes,
      }),
    ).toEqual({ name: "spine", source: "default", profiles: ["spine"], require: ["plan-review"], forbid: [] });

    // A SKIPPED understand-scope receipt never escalates via its profile: text.
    const skipped = bound("understand-scope", "a".repeat(40), "ABC-1", { verdict: "SKIPPED", evidence: [text("profile: deep")] }) as unknown as Parameters<typeof resolveCiProfile>[0]["receipts"][number];
    expect(
      resolveCiProfile({
        issue: "ABC-1",
        policy: { profile_default: "spine" },
        profiles: { spine: { require: ["plan-review"], forbid: [] }, deep: { require: ["plan-review", "sdk-check"], forbid: [] } },
        receipts: [skipped],
      }),
    ).toEqual({ name: "spine", source: "default", profiles: ["spine"], require: ["plan-review"], forbid: [] });

    // Direct resolveCiProfile fails closed on tampered inline text and unverifiable artifact bytes (null).
    const tampered = bound("understand-scope", "a".repeat(40), "ABC-1", {
      evidence: [{ kind: "text", content: "profile: spine", sha256: sha256Hex("profile: deep") }],
    }) as unknown as Parameters<typeof resolveCiProfile>[0]["receipts"][number];
    expect(() =>
      resolveCiProfile({
        issue: "ABC-1",
        policy: { profile_default: "spine" },
        profiles: { spine: { require: ["plan-review"], forbid: [] }, deep: { require: ["plan-review", "sdk-check"], forbid: [] } },
        receipts: [tampered],
      }),
    ).toThrow(GateFailure);

    const noInline = bound("understand-scope", "a".repeat(40), "ABC-1") as unknown as Parameters<typeof resolveCiProfile>[0]["receipts"][number];
    expect(() =>
      resolveCiProfile({
        issue: "ABC-1",
        policy: { profile_default: "spine" },
        profiles: { spine: { require: ["plan-review"], forbid: [] }, deep: { require: ["plan-review", "sdk-check"], forbid: [] } },
        receipts: [noInline],
        artifactBytes: new Map([[noInline, null]]),
      }),
    ).toThrow(GateFailure);
  });
});

describe("eris gate ci: scoped policy", () => {
  const SCOPE = "linear:project:11111111-2222-4333-8444-666666666666";
  const resolution = { matched_scope: SCOPE, mode: "complete", active_posture: "strict", candidates_checked: [SCOPE], clamped_fields: ["gates.e2e"] };
  const strict = { ...BUNDLE, active: "strict", postures: { strict: { ...BUNDLE.postures.ci!, policy: { profile_default: "ci" } } }, profiles: { ci: ["plan-review", "e2e"] } };

  // admits: integration: the org default would pass this PR, so reading it in place of the resolved policy merges past the project's gates; seen on the rows, the exit and the query the gateway was sent.
  it("runs the policy the gateway resolves for the PR's issue and repo, and names its scope", async () => {
    const { d, head, base } = shop((x) => write(x, "src/other.ts", "y\n"));
    put("ABC-1", bound("plan-review", head));
    resolver = () => ({ body: { bundle: strict, resolution } });
    const r = await gateCi(d, event(head, base));
    expect(r.out).toStartWith(`${(await policyRow()).replace("\tci\n", "\tstrict\n")}@scope\t${SCOPE}\tcomplete\tgates.e2e\n@issue\tABC-1\tref\nplan-review\tpass\tPASS\ne2e\tmissing\t-\n@ci\tprofile\tfail\n`);
    expect(r.code).toBe(3);
    expect(seen.find((s) => s.path === "/v1/gates/policy/resolve")?.search).toBe("?issue=ABC-1&repo=acme%2Fshop");
    expect(seen.some((s) => s.path === "/v1/gates/policy")).toBe(false);
  });

  // admits: integration: a change in flight before the org raised its policy failing on the skips its old posture made, or passing on them with no line saying an earlier policy judged it; seen on the rows and the exit.
  it("judges a change in flight on the policy the gateway kept for it, and says so", async () => {
    const { d, head, base } = shop((x) => write(x, "src/other.ts", "y\n"));
    put("ABC-1", bound("plan-review", head));
    put("ABC-1", bound("e2e", head, "ABC-1", { verdict: "SKIPPED", authorized: "doctrine:fast", reason: "the posture turns it off" }));
    const fast = { ...BUNDLE, active: "fast", postures: { fast: { ...BUNDLE.postures.ci!, policy: { profile_default: "ci", gates: { e2e: "off" } } } }, profiles: { ci: ["plan-review", "e2e"] } };
    const grandfathered = { started_at: "2026-11-02T09:00:00.000Z", version: 4, live_posture: "careful" };
    resolver = () => ({ body: { bundle: fast, resolution: { matched_scope: "org", active_posture: "fast", candidates_checked: [], clamped_fields: [], grandfathered } } });
    const r = await gateCi(d, event(head, base));
    expect(r.out).toContain("@scope\torg\t-\t-\n@grandfathered\t2026-11-02T09:00:00.000Z\tfast -> careful\n@issue\tABC-1\tref\nplan-review\tpass\tPASS\ne2e\tskipped\tSKIPPED\n@ci\tprofile\tpass\n");
    expect(r.code).toBe(0);
  });

  // admits: boundary-io: each is a policy this build cannot enforce or a scope nobody could read; going on under the org default would be a silent pass.
  it.each([
    ["a resolved bundle with a key this build does not know", () => ({ body: { bundle: { ...strict, postures: { strict: { ...strict.postures.strict, policy: { profile_default: "ci", novel: 1 } } } }, resolution } }), "gate-contract-mismatch"],
    ["an issue the tracker does not hold", () => ({ status: 404, body: { status: 404, code: "issue_not_found" } }), "linear-issue-not-found"],
    ["a tracker read that failed", () => ({ status: 502, body: { status: 502, code: "linear_unavailable" } }), "gate-store-unreachable"],
  ] as const)("refuses %s", async (_name, answer, slug) => {
    const { d, head, base } = shop((x) => write(x, "src/other.ts", "y\n"));
    put("ABC-1", bound("plan-review", head));
    resolver = answer;
    const r = await gateCi(d, event(head, base));
    expect({ code: r.code, out: r.out }).toEqual({ code: 3, out: "" });
    expect(r.err).toContain(`slug: ${slug}\n`);
  });

  // admits: boundary-io: a gateway without the route serves only the org default, which a floor or a scope that may govern the PR would replace; going on under it would be a silent pass.
  it("refuses an org policy with a floor from a gateway that resolves no scopes", async () => {
    const { d, head, base } = shop((x) => write(x, "src/other.ts", "y\n"));
    put("ABC-1", bound("plan-review", head));
    const clean = await gateCi(d, event(head, base));
    expect(clean.code).toBe(0);
    bundle = { ...BUNDLE, mandated: { gates: { e2e: "on" } } } as GatesOrgBundle;
    const floored = await gateCi(d, event(head, base));
    expect(floored.code).toBe(3);
    expect(floored.err).toContain("slug: doctrine-scope-unresolved\n");
    expect(floored.err).toContain("holds mandated");
  });
});

describe("eris gate ci: a ticketed PR", () => {
  // admits: integration: the recorded event must route by its head ref and run profile, monotone and unlock over the hosted posture,
  // an off gate reading skipped, with every request a GET (observed on the loopback log: no type sees which method a client sends).
  it("prints the policy, issue and leg rows for the fixture event, reads an off gate as skipped and sends only GETs", async () => {
    const { d, head, base } = shop();
    put("ABC-1", bound("plan-review", head));
    put("ABC-1", reviewed(bound("adversarial-review", head), { dir: d, base, head, surface: "auth" }));
    put("ABC-1", bound("posture-check", head));
    put("ABC-1", signoff(head));
    ledger(head);
    const r = await gateCi(d, event(head, base));
    expect({ code: r.code, out: r.out }).toEqual({
      code: 0,
      out:
        `${await policyRow()}@issue\tABC-1\tref\n` +
        "plan-review\tpass\tPASS\nsdk-check\tskipped\tdoctrine ci sets gates.sdk-check: off\n@ci\tprofile\tpass\n" +
        "@ci\tmonotone\tpass\n" +
        "@door\tone-way\tunclassified\n" +
        "@surface\tauth\t1\n@lock\topen\tauth\nadversarial-review\tpass\tPASS\nposture-check\tpass\tPASS\n@baseline\tfresh\tauth\n@budget\t1/2\tauth\n@announce\tpresent\tauth\n" +
        "door-signoff\tpass\tPASS\n@unlock\thuman-signed\tmerge\n@ci\tunlock\tpass\n",
    });
    expect([...new Set(seen.map((s) => s.method))]).toEqual(["GET"]);
    expect(seen.some((s) => s.path === "/v1/gates/receipts")).toBe(true);
  });

  // admits: integration: the CI legs read the base from the event, not a flag, and judge the merge commit GitHub builds; receipts must hold there across a clean merge, and only while the base left the change and its registry alone.
  it("keeps a sign-off, a posture check and a review across a clean merge of main, and voids them when main touches the reviewed file or the registry", async () => {
    for (const [file, code, row] of [["src/other.ts", 0, "pass"], ["src/auth/login.ts", 3, "stale-head"], [".claude/surfaces.yml", 3, "stale-head"]] as const) {
      const { d, head: at, base } = shop((x) => write(x, "src/auth/login.ts", "A\nb\nc\nd\ne\n"), (x) => write(x, "src/auth/login.ts", "a\nb\nc\nd\ne\n"));
      git(d, "checkout", "-q", "main");
      write(d, file, file === ".claude/surfaces.yml" ? `${readFileSync(join(d, file), "utf8")}\n# note\n` : "a\nb\nc\nd\nE\n");
      git(d, "add", "--", file);
      git(d, "commit", "-q", "-m", "on main");
      const main = git(d, "rev-parse", "HEAD");
      git(d, "update-ref", "refs/remotes/origin/main", main);
      git(d, "checkout", "-q", "feat");
      git(d, "merge", "-q", "--no-edit", "main");
      const head = git(d, "rev-parse", "HEAD");
      git(d, "checkout", "-q", "--detach", "main");
      git(d, "merge", "-q", "--no-ff", "--no-edit", head);
      store = {};
      put("ABC-1", bound("plan-review", at));
      put("ABC-1", reviewed(bound("adversarial-review", at), { dir: d, base, head: at, surface: "auth" }));
      put("ABC-1", bound("posture-check", at));
      put("ABC-1", signoff(at));
      const r = await gateCi(d, event(head, main));
      expect({ code: r.code, posture: r.out.includes(`posture-check\t${row}\tPASS\n`), signoff: r.out.includes(`door-signoff\t${row}\tPASS\n`), review: r.out.includes("adversarial-review\tpass\t") }, file).toEqual({ code, posture: true, signoff: true, review: code === 0 });
    }
  });

  // admits: integration: the profile leg checks a review against the class list at the review's own commit, so an edit of that list among the gate notes passed there, and on a two-way merge no other leg asks.
  it.each([["an adversarial-review with no merge", "adversarial-review", false, "thoughts/vocabulary/auth.md"], ["an adversarial-review after a clean merge of main", "adversarial-review", true, "thoughts/vocabulary/auth.md"], ["any other review report", "security-review", false, "thoughts/vocabulary/auth.md"], ["a review whose list only the report names", "adversarial-review", false, "thoughts/lists/own.md"], ["a review whose list only the report names, after a clean merge", "adversarial-review", true, "thoughts/lists/own.md"]] as const)("fails the profile leg once the branch edits the class list of %s", async (_, gate, merges, list) => {
    bundle = { ...BUNDLE, profiles: { ci: [gate] } };
    for (const [edit, code] of [["thoughts/note.md", 0], [list, 3]] as const) {
      const { d, head: at, base } = shop(undefined, (x) => write(x, list, "## S1: one\n\n## S2: two\n"));
      write(d, edit, "## S1: one\n");
      git(d, "add", "--", edit);
      git(d, "commit", "-q", "-m", "a note");
      if (merges) {
        git(d, "checkout", "-q", "main");
        write(d, "src/other.ts", "y\n");
        git(d, "add", "--", "src/other.ts");
        git(d, "commit", "-q", "-m", "on main");
        git(d, "checkout", "-q", "feat");
        git(d, "merge", "-q", "--no-edit", "main");
      }
      const main = git(d, "rev-parse", "main");
      git(d, "update-ref", "refs/remotes/origin/main", main);
      store = {};
      put("ABC-1", reviewed(bound(gate, at), { dir: d, base, head: at, surface: "auth", vocabulary: list }));
      const r = await gateCi(d, event(git(d, "rev-parse", "HEAD"), main));
      const row = r.out.split("\n").find((l) => l.startsWith(`${gate}\t`));
      expect({ row, leg: r.out.includes(`@ci\tprofile\t${code === 0 ? "pass" : "fail"}\n`) }, edit).toEqual({ row: `${gate}\t${code === 0 ? "pass" : "drift"}\tPASS`, leg: true });
    }
  });

  // admits: integration: a hosted posture that turns both reviews off must neither pass the profile leg nor lower the unlock leg's bar on a tier-1 diff; only the routed legs together show it, observed at their rows.
  it("holds plan-review and the surface's review bar when the hosted posture sets both off on a registered surface", async () => {
    const policy = { profile_default: "ci", gates: { "plan-review": "off", "adversarial-review": "off" }, signoff: { "one-way": "human", "two-way": "self" } } as const;
    bundle = { ...BUNDLE, postures: { ci: { name: "CI", bullets: ["Test posture."], policy } }, profiles: { ci: ["plan-review"] } };
    const { d, head, base } = shop();
    const r = await gateCi(d, event(head, base));
    expect(r.code).toBe(3);
    expect(r.out).toContain("plan-review\tmissing\t-\n@ci\tprofile\tfail\n");
    expect(r.out).toContain("adversarial-review\tmissing\t-\n");
    expect(r.out).toEndWith("@ci\tunlock\tfail\n");

    const plain = shop((x) => write(x, "src/other.ts", "y\n"));
    const other = await gateCi(plain.d, event(plain.head, plain.base));
    expect(other.out).toContain("plan-review\tskipped\tdoctrine ci sets gates.plan-review: off\n@ci\tprofile\tpass\n");
  });

  // admits: integration: proves GET /v1/gates/policy -> fetchOrgPolicy -> postureFromBundle -> checkUnlock prints @unlock\tunlocked\tmerge with zero door-signoff receipt and strictly GET-only wire traffic when the hosted bundle sets signoff.unlock: on.
  it("prints the simulation-test obligations a build reads, whatever the legs decided, and fails when it cannot read them", async () => {
    /** When the rows are dropped on a failing leg, or an unreadable declaration reads as no obligation, a change merges with a property nobody was told to prove: observed at stdout and the exit for each. */
    const { d, head, base } = shop();
    const id = "a".repeat(64);
    const obligations = async () => [{ obligationId: id, kind: "value-conservation", service: "shop", subject: "SpendHold", minSeedsCi: 250 }];
    const row = `@obligation\t${id}\tvalue-conservation\tshop\tSpendHold\t250`;
    const legFailed = await gateCi(d, event(head, base), { obligations });
    expect(legFailed.code).not.toBe(0);
    expect(legFailed.out.trimEnd().split("\n").at(-1)).toBe(row);
    put("ABC-1", bound("plan-review", head));
    put("ABC-1", reviewed(bound("adversarial-review", head), { dir: d, base, head, surface: "auth" }));
    put("ABC-1", bound("posture-check", head));
    put("ABC-1", signoff(head));
    ledger(head);
    const passed = await gateCi(d, event(head, base), { obligations });
    expect({ code: passed.code, last: passed.out.trimEnd().split("\n").at(-1) }).toEqual({ code: 0, last: row });
    const unread = await gateCi(d, event(head, base), {
      obligations: async () => { throw new GateFailure({ slug: "gate-entrypoints-unreadable", what: "pragma.ts:3", fix: "fix it", docs: "docs/ERRORS.md#gate-entrypoints-unreadable", exit: 3 }); },
    });
    expect(unread.code).toBe(3);
    expect(unread.err).toContain("pragma.ts:3");
  });

  it("unlocks a one-way surface merge without door-signoff when the hosted bundle sets signoff.unlock: on (GET-only)", async () => {
    /** When the hosted bundle decoder drops signoff.unlock, gate ci fails gate-contract-mismatch or falls back to human-signed even when every bar gate, baseline, budget and announcement holds: observed on stdout, exit code and the loopback method log. */
    const { d, head, base } = shop();
    bundle = {
      ...BUNDLE,
      postures: {
        ci: {
          ...BUNDLE.postures.ci!,
          policy: { ...BUNDLE.postures.ci!.policy, signoff: { "one-way": "human", "two-way": "self", unlock: "on" } },
        },
      },
    };
    put("ABC-1", bound("plan-review", head));
    put("ABC-1", reviewed(bound("adversarial-review", head), { dir: d, base, head, surface: "auth" }));
    put("ABC-1", bound("posture-check", head));
    ledger(head);
    const r = await gateCi(d, event(head, base));
    expect(r.code).toBe(0);
    expect(r.out).toContain("@unlock\tunlocked\tmerge\n@ci\tunlock\tpass\n");
    expect(r.out).not.toContain("door-signoff\t");
    expect([...new Set(seen.map((s) => s.method))]).toEqual(["GET"]);
  });

  // admits: integration: proves hosted signoff.raise (surface and * wildcard with :qualifier) survives GET /v1/gates/policy -> renderBundle -> readDoctrine -> unlockBar and fails closed to @unlock\thuman\tmerge until every raised gate passes bound to the PR head.
  it("enforces hosted signoff.raise (surface and * wildcard) in gate ci: human when a raised gate is missing, unlocked once bound", async () => {
    /** When hosted signoff.raise is dropped or mis-parsed across bundle decode and render, a posture-raised bar gate is silently skipped and a surface merges without it: observed on gate rows, @unlock outcome and strictly GET-only traffic. */
    const { d, head, base } = shop();
    bundle = {
      ...BUNDLE,
      postures: {
        ci: {
          ...BUNDLE.postures.ci!,
          policy: {
            ...BUNDLE.postures.ci!.policy,
            signoff: {
              "one-way": "human",
              "two-way": "self",
              unlock: "on",
              raise: {
                auth: { merge: ["e2e"] },
                "*": { merge: ["audit-surfaces:clean"] },
              },
            },
          },
        },
      },
    };
    put("ABC-1", bound("plan-review", head));
    put("ABC-1", reviewed(bound("adversarial-review", head), { dir: d, base, head, surface: "auth" }));
    put("ABC-1", bound("posture-check", head));
    ledger(head);
    const missing = await gateCi(d, event(head, base));
    expect(missing.code).toBe(3);
    expect(missing.out).toContain("e2e\tmissing\t-\n");
    expect(missing.out).toContain("audit-surfaces:clean\tmissing\t-\n");
    expect(missing.out).toContain("@unlock\thuman\tmerge\n@ci\tunlock\tfail\n");

    put("ABC-1", bound("e2e", head));
    put("ABC-1", bound("audit-surfaces", head));
    const passed = await gateCi(d, event(head, base));
    expect(passed.code).toBe(0);
    expect(passed.out).toContain("e2e\tpass\tPASS\n");
    expect(passed.out).toContain("audit-surfaces:clean\tpass\tPASS\n");
    expect(passed.out).toContain("@unlock\tunlocked\tmerge\n@ci\tunlock\tpass\n");
    expect([...new Set(seen.map((s) => s.method))]).toEqual(["GET"]);
  });

  // admits: integration: a runner with no GitHub login, or a stacked PR retargeted to main, passed the required check on its own two-way receipts; seen on the leg row through the real subprocess path.
  it("fails the unlock leg when the diff carries another open pull request, or gh has no login", async () => {
    settings = ci({ check_profile_in_ci: "off" });
    const { d, head, base } = shop();
    put("ABC-1", bound("understand-scope", head, "ABC-1", { user_impact: "U1" }));
    const ev = event(head, base);
    expect((await gateCi(d, ev)).out).toEndWith("@unlock\tnot-needed\tmerge\n@ci\tunlock\tpass\n");
    const carried = await gateCi(d, ev, {}, [[1, head, [head]], [2, head, [head]]]);
    expect(carried.out).toContain(`@contains\t#2\t${head.slice(0, 12)}\n`);
    expect(carried.out).toEndWith("@unlock\thuman\tmerge\n@ci\tunlock\tfail\n");
    const noLogin = await gateCi(d, ev, {}, null);
    expect(noLogin.out).toEndWith("@unlock\thuman\tmerge\n@ci\tunlock\tfail\n");
    expect(noLogin.err).toContain("GH_TOKEN in CI");
  });

  // admits: integration: CI judges the hosted posture on its default profile; if that name stops reaching check, a merge passes on a gate the posture raised there. Seen on the profile leg.
  it("owes a gate the hosted posture raises on its default profile", async () => {
    /** When ci-verb drops the profile name, the raised gate reads skipped and the leg passes; observed at the sdk-check row. */
    const posture = BUNDLE.postures.ci!;
    bundle = { ...BUNDLE, postures: { ci: { ...posture, policy: { ...posture.policy, profile_gates: { ci: { "sdk-check": "on" } } } } } };
    const { d, head, base } = shop((x) => write(x, "src/other.ts", "y\n"));
    expect((await gateCi(d, event(head, base))).out).toContain("sdk-check\tmissing\t-\n");
  });

  // admits: integration: an issue whose understand-scope receipt escalated from profile_default (spine) to deep must be judged on deep (and its profile_gates raises) in gate ci, not silently passed on spine; observed on stdout rows, exit code, and GET-only wire traffic.
  it("judges the escalated profile recorded on the issue's understand-scope receipt (and its profile_gates raises) instead of profile_default", async () => {
    /** When gate ci always picks posture.policy.profile_default, an issue that escalated to deep in understand-scope passes CI with missing deep gates and profile_gates raises: observed on the profile leg rows, exit code, and GET-only request log. */
    bundle = {
      active: "rp",
      postures: {
        rp: {
          name: "Rapid prototype",
          bullets: ["Spine default; deep raises sdk-check."],
          policy: {
            profile_default: "spine",
            gates: { "sdk-check": "off" },
            profile_gates: { deep: { "sdk-check": "on" } },
            signoff: { "one-way": "human", "two-way": "self" },
          },
        },
      },
      profiles: {
        spine: ["understand-scope", "plan-review"],
        deep: ["understand-scope", "plan-review", "define-future", "sdk-check"],
      },
      loops: {},
    };
    const { d, head, base } = shop(
      (x) => write(x, "src/other.ts", "y\n"),
      (x) => write(x, "eris.yaml", "service: shop\n"),
    );
    put("ABC-1", bound("understand-scope", head, "ABC-1", { user_impact: "U1", evidence: [text("profile: deep"), text("trigger: one-way-door")] }));
    put("ABC-1", bound("plan-review", head));

    seen = [];
    const missing = await gateCi(d, event(head, base));
    expect(missing.code).toBe(3);
    expect(missing.out).toContain("define-future\tmissing\t-\n");
    expect(missing.out).toContain("sdk-check\tmissing\t-\n");
    expect(missing.out).toContain("@ci\tprofile\tfail\n");
    expect([...new Set(seen.map((s) => s.method))]).toEqual(["GET"]);
    // Reuses the single receipt read inside the profile leg instead of double-fetching.
    expect(seen.filter((s) => s.path === "/v1/gates/receipts").length).toBe(1);

    put("ABC-1", bound("define-future", head));
    put("ABC-1", bound("sdk-check", head));
    const passed = await gateCi(d, event(head, base));
    expect(passed.code).toBe(0);
    expect(passed.out).toContain("define-future\tpass\tPASS\nsdk-check\tpass\tPASS\n@ci\tprofile\tpass\n");
  });

  // admits: integration: profile escalation must fall back to profile_default when none or lower, hold an earlier escalation against a later downgrade, read artifact-recorded profiles when inline evidence omits one, ignore other issues/gates, and fail closed when an escalated profile is absent from the org's bundle.
  it("falls back to profile_default when understand-scope has no/lower profile, holds earlier escalation against downgrade, reads artifact fallback, and fails closed on missing escalated profile", async () => {
    /** When gate ci allows a lower profile, lets a later understand-scope downgrade an earlier deep escalation, leaks other-issue/other-gate receipts, ignores artifact-only profile declarations, or silently drops a missing deep profile, CI judges the wrong gate set: observed on stdout rows, exit code, and slug. */
    const spineBundle: GatesOrgBundle = {
      active: "rp",
      postures: {
        rp: {
          name: "Rapid prototype",
          bullets: ["Spine default."],
          policy: { profile_default: "spine", signoff: { "one-way": "human", "two-way": "self" } },
        },
      },
      profiles: {
        spine: ["plan-review"],
        deep: ["plan-review", "sdk-check"],
      },
      loops: {},
    };
    const { d, head, base } = shop((x) => write(x, "src/other.ts", "y\n"));

    // 1. No understand-scope receipt (and another issue / another gate claiming deep) stays on profile_default (spine).
    bundle = spineBundle;
    put("ABC-1", bound("plan-review", head, "ABC-1", { evidence: [text("profile: deep")] }));
    put("ABC-99", bound("understand-scope", head, "ABC-99", { evidence: [text("profile: deep")] }));
    const plain = await gateCi(d, event(head, base));
    expect(plain.code).toBe(0);
    expect(plain.out).toContain("plan-review\tpass\tPASS\n@ci\tprofile\tpass\n");
    expect(plain.out).not.toContain("sdk-check\t");

    // 2. profile_default: deep cannot be lowered by understand-scope recording profile: spine.
    bundle = {
      ...spineBundle,
      postures: { rp: { ...spineBundle.postures.rp!, policy: { profile_default: "deep", signoff: { "one-way": "human", "two-way": "self" } } } },
    };
    store = {};
    put("ABC-1", bound("understand-scope", head, "ABC-1", { evidence: [text("profile: spine")] }));
    put("ABC-1", bound("plan-review", head));
    const keptDeep = await gateCi(d, event(head, base));
    expect(keptDeep.code).toBe(3);
    expect(keptDeep.out).toContain("sdk-check\tmissing\t-\n@ci\tprofile\tfail\n");

    // 3. Earlier understand-scope escalating to deep holds even if a later understand-scope tries to downgrade to spine.
    bundle = spineBundle;
    store = {};
    put("ABC-1", bound("understand-scope", head, "ABC-1", { evidence: [text("- `profile: deep` — trigger: cross-repo-seam")] }));
    put("ABC-1", bound("understand-scope", head, "ABC-1", { evidence: [text("profile: spine")] }));
    put("ABC-1", bound("plan-review", head));
    const monotone = await gateCi(d, event(head, base));
    expect(monotone.code).toBe(3);
    expect(monotone.out).toContain("sdk-check\tmissing\t-\n@ci\tprofile\tfail\n");

    // 4. Artifact-only profile: deep on understand-scope (with empty inline evidence) still escalates.
    store = {};
    const scopePath = join(home, "scope-deep.md");
    const scopeBody = "# Scope\n\n- profile: deep\n- trigger: one-way-door\n";
    writeFileSync(scopePath, scopeBody);
    put("ABC-1", {
      ...bound("understand-scope", "", "ABC-1"),
      artifact: { _tag: "file", path: scopePath, sha256: sha256Hex(scopeBody) },
    });
    put("ABC-1", bound("plan-review", head));
    const fromArtifact = await gateCi(d, event(head, base));
    expect(fromArtifact.code).toBe(3);
    expect(fromArtifact.out).toContain("sdk-check\tmissing\t-\n@ci\tprofile\tfail\n");

    // 5. Escalation to deep when the org bundle omits deep fails closed with gate-profile-unknown.
    bundle = { ...spineBundle, profiles: { spine: ["plan-review"] } };
    store = {};
    put("ABC-1", bound("understand-scope", head, "ABC-1", { evidence: [text("profile: deep")] }));
    put("ABC-1", bound("plan-review", head));
    const unknown = await gateCi(d, event(head, base));
    expect(unknown.code).toBe(2);
    expect(unknown.out).toContain("@ci\tprofile\tfail\n");
    expect(unknown.err).toContain("slug: gate-profile-unknown");
  });

  // admits: integration: an understand-scope user_impact matching posture.policy.escalate_on must escalate gate ci to deep even when the receipt claims spine (and ignore ungranted U2/U3 lowerings), while close profiles like terminus never hijack the work profile.
  it("escalates to deep on escalate_on U-class match, ignores ungranted U2/U3 lowerings, and ignores non-work close profiles", async () => {
    /** When gate ci ignores escalate_on on understand-scope's user_impact, an agent writing U2 + profile: spine (or an ungranted U2->U1 downgrade) bypasses deep; and if close profiles are treated as escalations, profile: terminus drops required work gates: observed on stdout rows and exit code. */
    bundle = {
      active: "rp",
      postures: {
        rp: {
          name: "Rapid prototype",
          bullets: ["Escalates on U2 and U3."],
          policy: {
            profile_default: "spine",
            escalate_on: ["one-way-door", "U2", "U3"],
            signoff: { "one-way": "human", "two-way": "self" },
          },
        },
      },
      profiles: {
        spine: ["understand-scope", "plan-review"],
        deep: ["understand-scope", "plan-review", "sdk-check"],
        terminus: { require: ["close-ledger"], forbid: ["improvement-loop"] },
      },
      loops: {},
    };
    const { d, head, base } = shop((x) => write(x, "src/other.ts", "y\n"));

    // U2 matches escalate_on even when inline evidence says profile: spine.
    put("ABC-1", bound("understand-scope", head, "ABC-1", { user_impact: "U2", evidence: [text("profile: spine")] }));
    put("ABC-1", bound("plan-review", head));
    const u2 = await gateCi(d, event(head, base));
    expect(u2.code).toBe(3);
    expect(u2.out).toContain("sdk-check\tmissing\t-\n@ci\tprofile\tfail\n");

    // Ungranted U2 -> U1 lowering does not drop the escalation.
    put("ABC-1", bound("understand-scope", head, "ABC-1", { user_impact: "U1", evidence: [text("profile: spine")] }));
    const ungrantedLower = await gateCi(d, event(head, base));
    expect(ungrantedLower.code).toBe(3);
    expect(ungrantedLower.out).toContain("sdk-check\tmissing\t-\n@ci\tprofile\tfail\n");

    // Non-work close profile `terminus` on understand-scope does not replace spine.
    store = {};
    put("ABC-1", bound("understand-scope", head, "ABC-1", { user_impact: "U1", evidence: [text("profile: terminus")] }));
    put("ABC-1", bound("plan-review", head));
    const closeIgnored = await gateCi(d, event(head, base));
    expect(closeIgnored.code).toBe(0);
    expect(closeIgnored.out).toContain("understand-scope\tpass\tPASS\nplan-review\tpass\tPASS\n@ci\tprofile\tpass\n");
    expect(closeIgnored.out).not.toContain("close-ledger\t");
  });

  // admits: integration: understand-scope file artifacts stored in the gateway must escalate gate ci via GET /v1/gates/artifacts/<sha256>, and unverifiable earlier understand-scope artifacts or tampered inline text evidence must fail closed instead of dropping to spine; observed on stdout rows, exit code, slug, and GET-only traffic.
  it("reads stored gateway artifact copies for understand-scope and fails closed on unverifiable artifacts or tampered inline text evidence", async () => {
    /** When ci-verb skips gateway artifactCopy, drops unverifiable understand-scope artifacts, or trusts tampered inline text digests, an issue that recorded profile: deep passes on spine: observed on stdout rows, exit code, error slug, and GET-only requests. */
    bundle = {
      active: "rp",
      postures: {
        rp: {
          name: "Rapid prototype",
          bullets: ["Spine default."],
          policy: { profile_default: "spine", signoff: { "one-way": "human", "two-way": "self" } },
        },
      },
      profiles: {
        spine: ["understand-scope", "plan-review"],
        deep: ["understand-scope", "plan-review", "sdk-check"],
      },
      loops: {},
    };
    const { d, head, base } = shop((x) => write(x, "src/other.ts", "y\n"));

    // 1. Artifact stored only on GET /v1/gates/artifacts/<sha256> (absent from disk and receipt copy) escalates to deep.
    const deepScopeText = "# Scope\n\n- profile: deep\n";
    const deepScopeSha = sha256Hex(deepScopeText);
    const deepScopeBytes = Buffer.from(deepScopeText, "utf8");
    copies[deepScopeSha] = {
      sha256: deepScopeSha,
      encoding: "gzip+base64",
      content: gzipSync(deepScopeBytes).toString("base64"),
      bytes: deepScopeBytes.byteLength,
    };
    put("ABC-1", {
      ...bound("understand-scope", "", "ABC-1"),
      artifact: { _tag: "file", path: "/nonexistent/scope-stored.md", sha256: deepScopeSha },
    });
    put("ABC-1", bound("plan-review", head));
    seen = [];
    const fromStored = await gateCi(d, event(head, base));
    expect(fromStored.code).toBe(3);
    expect(fromStored.out).toContain("sdk-check\tmissing\t-\n@ci\tprofile\tfail\n");
    expect(seen.some((s) => s.method === "GET" && s.path === `/v1/gates/artifacts/${deepScopeSha}`)).toBe(true);
    expect([...new Set(seen.map((s) => s.method))]).toEqual(["GET"]);

    // 2. Earlier unverifiable understand-scope artifact (not in copy, store, or disk) fails closed even when followed by a clean spine receipt.
    store = {};
    copies = {};
    put("ABC-1", {
      ...bound("understand-scope", "", "ABC-1"),
      artifact: { _tag: "file", path: "/nonexistent/scope-missing.md", sha256: sha256Hex("lost scope\n") },
    });
    put("ABC-1", bound("understand-scope", head, "ABC-1", { evidence: [text("profile: spine")] }));
    put("ABC-1", bound("plan-review", head));
    const unverifiable = await gateCi(d, event(head, base));
    expect(unverifiable.code).toBe(3);
    expect(unverifiable.out).toContain("@ci\tprofile\tfail\n");
    expect(unverifiable.err).toContain("slug: gate-check-failed");

    // 3. Earlier tampered inline text digest shadowing a verified deep artifact copy fails closed even when superseded by a later clean spine receipt.
    store = {};
    put("ABC-1", {
      ...bound("understand-scope", "", "ABC-1", {
        evidence: [{ kind: "text", content: "profile: spine", sha256: sha256Hex("profile: deep") }],
      }),
      artifact: {
        _tag: "file",
        path: "/nonexistent/scope-tampered.md",
        sha256: deepScopeSha,
        copy: { encoding: "gzip+base64", content: gzipSync(deepScopeBytes).toString("base64"), bytes: deepScopeBytes.byteLength },
      },
    });
    put("ABC-1", bound("understand-scope", head, "ABC-1", { evidence: [text("profile: spine")] }));
    put("ABC-1", bound("plan-review", head));
    const tamperedSuperseded = await gateCi(d, event(head, base));
    expect(tamperedSuperseded.code).toBe(3);
    expect(tamperedSuperseded.out).toContain("@ci\tprofile\tfail\n");
    expect(tamperedSuperseded.err).toContain("slug: gate-check-failed");

    // 4. Single tampered inline text digest fails closed even when the default profile omits understand-scope.
    bundle = { ...bundle, profiles: { spine: ["plan-review"], deep: ["plan-review", "sdk-check"] } };
    store = {};
    put("ABC-1", bound("understand-scope", head, "ABC-1", {
      evidence: [{ kind: "text", content: "profile: spine", sha256: sha256Hex("profile: deep") }],
    }));
    put("ABC-1", bound("plan-review", head));
    const tamperedOmitted = await gateCi(d, event(head, base));
    expect(tamperedOmitted.code).toBe(3);
    expect(tamperedOmitted.out).toContain("@ci\tprofile\tfail\n");
    expect(tamperedOmitted.err).toContain("slug: gate-check-failed");
  });

  // admits: integration: profile escalation must remain monotonic across incomparable custom profiles + escalate_on, preserve profile_gates raises on profile_default, fail closed when escalate_on requires an absent deep profile, and fold effective user_impact across all classed receipts on the issue.
  it("enforces monotonic effective gates across custom profiles, profile_gates, missing deep, and issue-wide user_impact receipts", async () => {
    /** When profile resolution lets a custom profile block escalate_on->deep, drops profile_gates raises, skips missing deep under custom profile_default, or ignores U2/U3 on non-understand-scope or SKIPPED receipts, gate ci exits 0 without required gates: observed on stdout rows, exit code, and slug. */
    const { d, head, base } = shop(
      (x) => write(x, "src/other.ts", "y\n"),
      (x) => write(x, "eris.yaml", "service: shop\n"),
    );
    bundle = {
      active: "rp",
      postures: {
        rp: {
          name: "Rapid prototype",
          bullets: ["Spine default, escalate on U2/U3."],
          policy: {
            profile_default: "spine",
            escalate_on: ["U2", "U3"],
            signoff: { "one-way": "human", "two-way": "self" },
          },
        },
      },
      profiles: {
        spine: ["understand-scope", "plan-review"],
        "spine-docs": ["understand-scope", "plan-review", "docs-and-skills"],
        deep: ["understand-scope", "plan-review", "define-future", "sdk-check"],
      },
      loops: {},
    };
    put("ABC-1", bound("understand-scope", head, "ABC-1", { user_impact: "U2", evidence: [text("profile: spine-docs")] }));
    put("ABC-1", bound("plan-review", head));
    put("ABC-1", bound("docs-and-skills", head));
    const joinedMissingDeep = await gateCi(d, event(head, base));
    expect(joinedMissingDeep.code).toBe(3);
    expect(joinedMissingDeep.out).toContain("define-future\tmissing\t-\n");
    expect(joinedMissingDeep.out).toContain("sdk-check\tmissing\t-\n");
    expect(joinedMissingDeep.out).toContain("@ci\tprofile\tfail\n");

    // Passing deep's gates without docs-and-skills still fails because spine-docs was also joined.
    store = {};
    put("ABC-1", bound("understand-scope", head, "ABC-1", { user_impact: "U2", evidence: [text("profile: spine-docs")] }));
    put("ABC-1", bound("plan-review", head));
    put("ABC-1", bound("define-future", head));
    put("ABC-1", bound("sdk-check", head));
    const joinedMissingDocs = await gateCi(d, event(head, base));
    expect(joinedMissingDocs.code).toBe(3);
    expect(joinedMissingDocs.out).toContain("docs-and-skills\tmissing\t-\n");
    expect(joinedMissingDocs.out).toContain("@ci\tprofile\tfail\n");

    // 2. profile_gates raise on profile_default (`ci`) cannot be lowered by switching to a custom superset (`ci-extra`) lacking that raise.
    bundle = {
      active: "ci",
      postures: {
        ci: {
          name: "CI",
          bullets: ["ci raises sdk-check."],
          policy: {
            profile_default: "ci",
            gates: { "sdk-check": "off" },
            profile_gates: { ci: { "sdk-check": "on" } },
            signoff: { "one-way": "human", "two-way": "self" },
          },
        },
      },
      profiles: {
        ci: ["plan-review", "sdk-check"],
        "ci-extra": ["plan-review", "sdk-check", "docs-and-skills"],
      },
      loops: {},
    };
    store = {};
    put("ABC-1", bound("understand-scope", head, "ABC-1", { evidence: [text("profile: ci-extra")] }));
    put("ABC-1", bound("plan-review", head));
    put("ABC-1", bound("docs-and-skills", head));
    const keepsRaise = await gateCi(d, event(head, base));
    expect(keepsRaise.code).toBe(3);
    expect(keepsRaise.out).toContain("sdk-check\tmissing\t-\n@ci\tprofile\tfail\n");

    // Escalating spine -> deep also keeps any profile_gates raise configured on spine.
    bundle = {
      active: "rp",
      postures: {
        rp: {
          name: "Rapid prototype",
          bullets: ["spine raises plan-review; deep raises sdk-check."],
          policy: {
            profile_default: "spine",
            gates: { "plan-review": "off", "sdk-check": "off" },
            profile_gates: { spine: { "plan-review": "on" }, deep: { "sdk-check": "on" } },
            signoff: { "one-way": "human", "two-way": "self" },
          },
        },
      },
      profiles: {
        spine: ["understand-scope", "plan-review"],
        deep: ["understand-scope", "plan-review", "sdk-check"],
      },
      loops: {},
    };
    store = {};
    put("ABC-1", bound("understand-scope", head, "ABC-1", { evidence: [text("profile: deep")] }));
    put("ABC-1", bound("sdk-check", head));
    const keepsSpineRaise = await gateCi(d, event(head, base));
    expect(keepsSpineRaise.code).toBe(3);
    expect(keepsSpineRaise.out).toContain("plan-review\tmissing\t-\n");
    expect(keepsSpineRaise.out).toContain("@ci\tprofile\tfail\n");

    // 3. Under custom profile_default (`ci`), escalate_on matching U2 when `deep` is omitted fails closed with gate-profile-unknown.
    bundle = {
      active: "ci",
      postures: {
        ci: {
          name: "CI",
          bullets: ["Escalates on U2/U3."],
          policy: {
            profile_default: "ci",
            escalate_on: ["U2", "U3"],
            signoff: { "one-way": "human", "two-way": "self" },
          },
        },
      },
      profiles: {
        ci: ["plan-review"],
      },
      loops: {},
    };
    store = {};
    put("ABC-1", bound("understand-scope", head, "ABC-1", { user_impact: "U2", evidence: [text("profile: ci")] }));
    put("ABC-1", bound("plan-review", head));
    const missingDeep = await gateCi(d, event(head, base));
    expect(missingDeep.code).toBe(2);
    expect(missingDeep.out).toContain("@ci\tprofile\tfail\n");
    expect(missingDeep.err).toContain("slug: gate-profile-unknown");

    // 4. effectiveClass folds across all classed receipts on the issue (final-gates raising to U2, or SKIPPED understand-scope carrying U2).
    bundle = {
      active: "rp",
      postures: {
        rp: {
          name: "Rapid prototype",
          bullets: ["Escalates on U2/U3."],
          policy: {
            profile_default: "spine",
            escalate_on: ["U2", "U3"],
            signoff: { "one-way": "human", "two-way": "self" },
          },
        },
      },
      profiles: {
        spine: ["understand-scope", "plan-review", "final-gates"],
        deep: ["understand-scope", "plan-review", "sdk-check", "final-gates"],
      },
      loops: {},
    };
    store = {};
    put("ABC-1", bound("understand-scope", head, "ABC-1", { user_impact: "U1", evidence: [text("profile: spine")] }));
    put("ABC-1", bound("plan-review", head));
    put("ABC-1", bound("final-gates", head, "ABC-1", { user_impact: "U2" }));
    const raisedOnFinal = await gateCi(d, event(head, base));
    expect(raisedOnFinal.code).toBe(3);
    expect(raisedOnFinal.out).toContain("sdk-check\tmissing\t-\n");
    expect(raisedOnFinal.out).toContain("@ci\tprofile\tfail\n");

    store = {};
    put("ABC-1", bound("understand-scope", head, "ABC-1", { verdict: "SKIPPED", authorized: "Pat asked: skip scope", reason: "scoped elsewhere", user_impact: "U2" }));
    put("ABC-1", bound("plan-review", head));
    put("ABC-1", bound("final-gates", head));
    const raisedOnSkipped = await gateCi(d, event(head, base));
    expect(raisedOnSkipped.code).toBe(3);
    expect(raisedOnSkipped.out).toContain("sdk-check\tmissing\t-\n");
    expect(raisedOnSkipped.out).toContain("@ci\tprofile\tfail\n");
  });

  // admits: integration: effectiveModeSource must preserve raised: true and resolve lite + once-at-end to on across joined profiles so doctrine:<posture> skips fail as doctrine-stale and never defer; observed on stdout rows, stderr WARN reason, and exit code.
  it("flags doctrine-skipped gates as doctrine-stale when a joined profile keeps a profile_gates raise, including lite + once-at-end -> on", async () => {
    /** When effectiveModeSource drops raised on a monotonic join or fails to join lite + once-at-end to on, a doctrine:<posture> SKIPPED receipt passes CI (or defers when final-gates is absent) despite the profile_gates raise: observed on stdout rows, stderr WARN reason, and exit code. */
    const { d, head, base } = shop(
      (x) => write(x, "src/other.ts", "y\n"),
      (x) => write(x, "eris.yaml", "service: shop\n"),
    );
    // Use sdk-check (not in TIER_ONE_GATES) so hold is null and only source.raised emits doctrine-stale.
    bundle = {
      active: "rp",
      postures: {
        rp: {
          name: "Rapid prototype",
          bullets: ["spine raises sdk-check over gates.sdk-check: off."],
          policy: {
            profile_default: "spine",
            gates: { "sdk-check": "off" },
            profile_gates: { spine: { "sdk-check": "on" } },
            signoff: { "one-way": "human", "two-way": "self" },
          },
        },
      },
      profiles: {
        spine: ["understand-scope", "sdk-check"],
        deep: ["understand-scope", "sdk-check", "docs-and-skills"],
      },
      loops: {},
    };
    store = {};
    put("ABC-1", bound("understand-scope", head, "ABC-1", { evidence: [text("profile: deep")] }));
    put("ABC-1", bound("docs-and-skills", head));
    put("ABC-1", bound("sdk-check", head, "ABC-1", { verdict: "SKIPPED", authorized: "doctrine:rp", reason: "doctrine rp sets gates.sdk-check: off" }));
    const raisedOnSkip = await gateCi(d, event(head, base));
    expect(raisedOnSkip.code).toBe(3);
    expect(raisedOnSkip.out).toContain("sdk-check\tdoctrine-stale\tSKIPPED\n");
    expect(raisedOnSkip.err).toContain(
      "WARN sdk-check: doctrine-stale: doctrine:rp does not skip sdk-check on the spine profile: it sets profile_gates.spine.sdk-check: on; run the gate and record it",
    );
    expect(raisedOnSkip.out).toContain("@ci\tprofile\tfail\n");

    // Joining lite (spine) + once-at-end (deep) resolves to on: neither defers without final-gates nor accepts a doctrine skip.
    bundle = {
      active: "rp",
      postures: {
        rp: {
          name: "Rapid prototype",
          bullets: ["spine sets lite and deep sets once-at-end on sdk-check."],
          policy: {
            profile_default: "spine",
            gates: { "sdk-check": "off" },
            profile_gates: { spine: { "sdk-check": "lite" }, deep: { "sdk-check": "once-at-end" } },
            signoff: { "one-way": "human", "two-way": "self" },
          },
        },
      },
      profiles: {
        spine: ["understand-scope", "sdk-check"],
        deep: ["understand-scope", "sdk-check", "docs-and-skills"],
      },
      loops: {},
    };
    store = {};
    put("ABC-1", bound("understand-scope", head, "ABC-1", { evidence: [text("profile: deep")] }));
    put("ABC-1", bound("docs-and-skills", head));
    const joinedMissing = await gateCi(d, event(head, base));
    expect(joinedMissing.code).toBe(3);
    expect(joinedMissing.out).toContain("sdk-check\tmissing\t-\n");
    expect(joinedMissing.out).not.toContain("sdk-check\tdeferred");
    expect(joinedMissing.out).toContain("@ci\tprofile\tfail\n");

    put("ABC-1", bound("sdk-check", head, "ABC-1", { verdict: "SKIPPED", authorized: "doctrine:rp", reason: "doctrine rp sets gates.sdk-check: off" }));
    const joinedStale = await gateCi(d, event(head, base));
    expect(joinedStale.code).toBe(3);
    expect(joinedStale.out).toContain("sdk-check\tdoctrine-stale\tSKIPPED\n");
    expect(joinedStale.err).toContain(
      "WARN sdk-check: doctrine-stale: doctrine:rp does not skip sdk-check on the spine+deep profile: it sets profile_gates.spine.sdk-check: on; run the gate and record it",
    );
    expect(joinedStale.out).toContain("@ci\tprofile\tfail\n");
  });

  // admits: unit: checkGates must ignore a pre-fetched input.listing whenever input.expect is non-empty so caller-supplied stale listings cannot hide expected comment ids; observed on GET /v1/gates/receipts traffic and pass verdict.
  it("re-reads receipts in checkGates when input.expect is non-empty alongside a pre-fetched input.listing", async () => {
    /** When checkGates reuses a stale input.listing despite a non-empty input.expect, newly recorded receipts are missed and the check fails: observed on stdout rows and request count. */
    const { d, head } = shop((x) => write(x, "src/other.ts", "y\n"));
    const ep = await storeEndpoint({ home, env: { HOME: home, PATH: process.env.PATH ?? "" }, cwd: d });
    const g = liveGit({ HOME: home, PATH: process.env.PATH ?? "" });
    const freshRow = { comment_id: "c-fresh", created_at: at(), marker_version: "v2" as const, payload: bound("plan-review", head) };
    store["ABC-1"] = [freshRow];
    const staleListing = { receipts: [], invalid: 0 };

    seen = [];
    const out: string[] = [];
    await checkGates({
      ep,
      issue: "ABC-1",
      gates: ["plan-review"],
      listing: staleListing,
      expect: ["c-fresh"],
      expectDelaysMs: [0],
      cwd: d,
      g,
      out: (l) => void out.push(l),
      warn: () => {},
      sleep: async () => {},
      readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
      writeRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
      readOnly: true,
      now: NOW,
    });
    expect(seen.filter((s) => s.path === "/v1/gates/receipts").length).toBe(1);
    expect(out).toContain("plan-review\tpass\tPASS");

    // When input.expect is empty/absent, input.listing is reused without an extra GET.
    seen = [];
    const outReuse: string[] = [];
    await checkGates({
      ep,
      issue: "ABC-1",
      gates: ["plan-review"],
      listing: { receipts: [{ id: freshRow.comment_id, createdAt: freshRow.created_at, version: freshRow.marker_version, payload: freshRow.payload }], invalid: 0 },
      expect: [],
      cwd: d,
      g,
      out: (l) => void outReuse.push(l),
      warn: () => {},
      sleep: async () => {},
      readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
      writeRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
      readOnly: true,
      now: NOW,
    });
    expect(seen.filter((s) => s.path === "/v1/gates/receipts").length).toBe(0);
    expect(outReuse).toContain("plan-review\tpass\tPASS");
  });

  // admits: integration: once a stack's parent is squash-merged and deleted, only the event's head ref tells the child from the branch whose final-gates it would pass on; seen on the profile leg.
  it("fails the profile leg on a final-gates receipt recorded for another branch", async () => {
    bundle = { ...BUNDLE, profiles: { ci: ["final-gates"] } };
    const { d, head: recorded, base } = shop((x) => write(x, "src/other.ts", "y\n"));
    write(d, "src/next.ts", "n\n");
    git(d, "add", "-A");
    git(d, "commit", "-qm", "next");
    const head = git(d, "rev-parse", "HEAD");
    const row = async (branch: string) => {
      store = {};
      put("ABC-1", { ...fileReceipt("final-gates", "ABC-1"), user_impact: "U0", evidence: [text(`recorded-at: repo=acme/shop head=${recorded} branch=${branch}`)] });
      return (await gateCi(d, event(head, base, { ref: "alice/abc-1-child", repo: "acme/shop" }))).out.split("\n").find((l) => l.startsWith("final-gates\t"));
    };
    expect(await row("alice/abc-1-parent")).toBe("final-gates\tother-branch\tPASS");
    expect(await row("alice/abc-1-child")).toBe("final-gates\tpass\tPASS");
  });

  // admits: integration: a surface diff with no human sign-off must fail the unlock leg (never pass a one-way merge unsigned); observed at the leg row and the slug.
  it("fails the unlock leg on a surface diff with no door-signoff (gate-unlock-human)", async () => {
    settings = ci({ check_profile_in_ci: "off" });
    const { d, head, base } = shop();
    const r = await gateCi(d, event(head, base));
    expect(r.code).toBe(3);
    expect(r.out).toContain("@ci\tprofile\tskipped\n@ci\tmonotone\tpass\n");
    expect(r.out).toEndWith("@unlock\thuman\tmerge\n@ci\tunlock\tfail\n");
    expect(r.err).toContain("slug: gate-unlock-human");
  });

  // admits: integration: a door-signoff that does not sign this head and action must not human-sign the merge; head binding runs real git ancestry.
  it("reads a door-signoff without 'door: merge' as wrong-action, and one before a later code push as stale-head", async () => {
    settings = ci({ check_profile_in_ci: "off" });
    const { d, head, base } = shop();
    put("ABC-1", bound("door-signoff", head, "ABC-1", { authorized: "Pat asked: ship it" }));
    const wrong = await gateCi(d, event(head, base));
    expect(wrong.out).toContain(`door-signoff\twrong-action\tPASS\n@dispatch\tadversarial-review\teris loop launch adversarial-review ABC-1 --cwd ${d} --runtime opencode --pool neon --unclaimed\n@unlock\thuman\tmerge\n`);

    store = {};
    put("ABC-1", signoff(head));
    write(d, "src/auth/login.ts", "export const a = 3;\n");
    git(d, "commit", "-q", "-am", "code after the sign-off");
    const later = git(d, "rev-parse", "HEAD");
    const stale = await gateCi(d, event(later, base));
    expect(stale.code).toBe(3);
    expect(stale.out).toContain(`door-signoff\tstale-head\tPASS\n@dispatch\tadversarial-review\teris loop launch adversarial-review ABC-1 --cwd ${d} --runtime opencode --pool neon --unclaimed\n@unlock\thuman\tmerge\n@ci\tunlock\tfail\n`);
  });

  // admits: integration: a PR that widens the registry must fail monotone unless a human surface-widen covers it, and still run unlock; observed at the rows and the first failure's slug.
  it("fails the monotone leg on a registry widening with no surface-widen (gate-monotone-wider), and every leg still reports", async () => {
    settings = ci({ check_profile_in_ci: "off" });
    const { d, head, base } = shop((dir) => {
      write(dir, ".claude/surfaces.yml", REGISTRY.replace("      - src/session.ts\n", ""));
      write(dir, "src/auth/login.ts", "export const a = 2;\n");
    });
    const r = await gateCi(d, event(head, base));
    expect(r.code).toBe(3);
    expect(r.out).toContain("@monotone\tsurface\tauth\tpaths\twider\tremoved src/session.ts\n@ci\tmonotone\tfail\n");
    expect(r.out).toContain("@governance\t.claude/surfaces.yml\n");
    expect(r.out).toEndWith("@ci\tunlock\tfail\n");
    expect(r.err).toContain("slug: gate-monotone-wider");
    expect(r.err).not.toContain("gate monotone");

    // An uncommitted working-tree revert of the widened registry must not mask the committed PR head in gate ci's monotone leg.
    write(d, ".claude/surfaces.yml", REGISTRY);
    const dirty = await gateCi(d, event(head, base));
    expect(dirty.code).toBe(3);
    expect(dirty.out).toContain("@monotone\tsurface\tauth\tpaths\twider\tremoved src/session.ts\n@ci\tmonotone\tfail\n");
  });

  // admits: integration: a keyed PR raising an eris.yaml-declared ratchet must fail the monotone leg with the ratchet row, read from the
  // base commit and the head checkout; a surface-only reader would pass it.
  it("fails the monotone leg on a raised eris.yaml ratchet with its ratchet row (gate-monotone-wider)", async () => {
    settings = ci({ check_profile_in_ci: "off" });
    const frozen = (lines: number) => `${JSON.stringify({ baseline: { "src/big.ts": { lines } } })}\n`;
    const { d, head, base } = shop(
      (dir) => write(dir, "scripts/size.frozen.json", frozen(1200)),
      (dir) => {
        write(dir, "eris.yaml", "service: shop\nratchets:\n  - scripts/size.frozen.json\n");
        write(dir, "scripts/size.frozen.json", frozen(1100));
      },
    );
    const r = await gateCi(d, event(head, base));
    expect(r.code).toBe(3);
    expect(r.out).toContain("@monotone\tratchet\tscripts/size.frozen.json#/baseline/src~1big.ts/lines\tvalue\twider\t1100 -> 1200\n@ci\tmonotone\tfail\n");
    expect(r.err).toContain("slug: gate-monotone-wider");
  });

  // admits: boundary-io: a malformed event must fail closed (no fetch), never route as an untracked PR; the event is parsed from a file.
  it("refuses an event that is not a pull_request payload before any request (gate-ci-event-invalid)", async () => {
    const { d } = shop();
    const file = join(realpathSync(mkdtempSync(join(sandbox, "event-"))), "bad.json");
    writeFileSync(file, JSON.stringify({ pull_request: { title: "ABC-1" } }));
    const r = await gateCi(d, file);
    expect({ code: r.code, out: r.out, requests: seen.length }).toEqual({ code: 3, out: "", requests: 0 });
    expect(r.err).toContain("slug: gate-ci-event-invalid");
  });
});

describe("eris gate ci: an untracked PR", () => {
  // admits: integration: an untracked human PR must fail under block and pass with a WARN under warn; routing over the hosted settings.
  it("fails an untracked PR under block (gate-issue-missing) and passes it with a WARN under warn", async () => {
    const { d, head, base } = shop((dir) => write(dir, "src/other.ts", "y\n"));
    const ev = event(head, base, { ref: "feat/tidy", title: "tidy" });
    const blocked = await gateCi(d, ev);
    expect({ code: blocked.code, out: blocked.out }).toEqual({ code: 3, out: `${await policyRow()}@issue\t-\tnone\n` });
    expect(blocked.err).toContain("slug: gate-issue-missing");

    settings = ci({ untracked_prs: "warn" });
    const warned = await gateCi(d, ev);
    expect({ code: warned.code, out: warned.out }).toEqual({ code: 0, out: `${await policyRow()}@issue\t-\tnone\n@ci\tsurfaces\tpass\n@ci\tmonotone\tpass\n` });
    expect(warned.err).toContain("WARN gate ci: the PR names no issue key");
  });

  // admits: integration: git lists one of several merge-bases first by commit date, so a pull request that throws away a fix to a registered path read as an empty change under one order and was held under the other.
  it.each(["fix", "feat"] as const)("refuses a pull request with two merge-bases, the %s commit listed first, until the base is merged", async (later) => {
    /** When any leg judges from one of the two, the order with an empty diff exits 0 and merging it reverts the fix; observed at the exit, the legs' rows and the remedy. */
    const { d, head, base } = crissCross(later);
    put("ABC-1", bound("plan-review", head));
    const keyed = await gateCi(d, event(head, base));
    expect(keyed.code).toBe(3);
    expect(keyed.out).toContain("@ci\tmonotone\tfail\n");
    expect(keyed.out).toContain("@ci\tunlock\tfail\n");
    expect(keyed.err).toContain("has 2 merge-bases with");
    expect(keyed.err).toContain("Merge the base into the branch");
    const bot = await gateCi(d, event(head, base, { ref: "renovate/lib-2.x", title: "Update lib", login: "renovate[bot]" }));
    expect({ code: bot.code, surfaces: bot.out.includes("@ci\tsurfaces\tfail\n") }).toEqual({ code: 3, surfaces: true });

    git(d, "merge", "-q", "--no-edit", "main");
    const merged = git(d, "rev-parse", "HEAD");
    const judged = await gateCi(d, event(merged, base, { ref: "renovate/lib-2.x", title: "Update lib", login: "renovate[bot]" }));
    expect({ code: judged.code, named: judged.out.includes("@surface-path\tsrc/auth/login.ts\n") }).toEqual({ code: 3, named: true });
    expect(judged.err).not.toContain("has 2 merge-bases");
  });

  // admits: integration: each reader of a change finds its own merge-base, so one left on git's first pick passes what the others refuse; observed on each over the order whose diff is empty.
  it("no reader of a change picks one of two merge-bases", async () => {
    const { d, head } = crissCross("feat", (x) => write(x, "eris.yaml", "service: shop\nrepo:\n  frontend_roots: [src]\ndiscover:\n  language: typescript\n  paths: [src]\n"));
    const g = liveGit({ ...process.env, HOME: home });
    const why = (p: Promise<unknown>) => p.then(() => "passed", (e) => (e instanceof GateFailure ? e.failure.what : String(e)));
    for (const sha of [undefined, head]) {
      expect(await why(frontendTouch(g, d, "main", sha))).toContain("has 2 merge-bases with");
      expect(await why(discoverPathsSurfaces(g, d, "main", sha))).toContain("has 2 merge-bases with");
    }
    for (const base of [undefined, "main"]) expect(await why(crossedSurfaces({ g, cwd: d, base, texts: [] }))).toContain("has 2 merge-bases with");
    expect(await baseGap(g, d, git(d, "rev-parse", "main"), head, 1, "main")).toContain("has 2 merge-bases with");
    expect(await resolveTargetHead({ ...g, env: { ...g.env, ERIS_CLONES_FILE: join(home, "none.json") } }, d, "acme/shop", "main")).toEqual({ headSha: head, diffSha256: "" });
  });

  // admits: integration: an allowlisted bot must never change a registered surface without a ticket; the match runs over the PR's merge-base diff in real git.
  it("fails an allowlisted bot's PR that touches a registered surface (gate-ci-bot-surface), naming each path", async () => {
    const { d, head, base } = shop();
    const r = await gateCi(d, event(head, base, { ref: "renovate/lib-2.x", title: "Update lib", login: "renovate[bot]" }));
    expect({ code: r.code, out: r.out }).toEqual({ code: 3, out: `${await policyRow()}@issue\t-\tnone\n@surface-path\tsrc/auth/login.ts\n@ci\tsurfaces\tfail\n@ci\tmonotone\tpass\n` });
    expect(r.err).toContain("slug: gate-ci-bot-surface");
  });

  // admits: integration: untracked/bot PRs touching a gates.yaml-protected file or deleting gates.yaml must fail gate-ci-bot-surface even with no .claude/surfaces.yml.
  it("fails an allowlisted bot's PR that touches a gates.yaml-protected file (gate-ci-bot-surface)", async () => {
    const { d, head, base } = shop(
      (dir) => write(dir, "src/guarded/a.ts", "export const v = 2;\n"),
      (dir) => {
        write(dir, "src/guarded/a.ts", "export const v = 1;\n");
        write(dir, "gates.yaml", "schema: gates-policy@2\nrules:\n  - id: guarded\n    when:\n      paths:\n        - src/guarded/**\n    require:\n      - receipt:adversarial-review\n");
      },
    );
    const r = await gateCi(d, event(head, base, { ref: "renovate/lib-2.x", title: "Update lib", login: "renovate[bot]" }));
    expect(r.code).toBe(3);
    expect(r.out).toContain("@surface-path\tsrc/guarded/a.ts\n");
    expect(r.out).toContain("@ci\tsurfaces\tfail\n");
    expect(r.err).toContain("slug: gate-ci-bot-surface");
  });

  // admits: integration: untracked/bot PRs matching a branch-only or label-only gates.yaml rule must fail gate-ci-bot-surface.
  it("fails an allowlisted bot's PR matching branch-only or label-only gates.yaml rules", async () => {
    const branchRepo = shop(
      (dir) => write(dir, "README.md", "updated\n"),
      (dir) => {
        write(dir, "README.md", "initial\n");
        write(dir, "gates.yaml", "schema: gates-policy@2\nrules:\n  - id: rel\n    when:\n      branches:\n        - release/**\n    require:\n      - receipt:adversarial-review\n");
      },
    );
    const br = await gateCi(branchRepo.d, event(branchRepo.head, branchRepo.base, { ref: "release/v1", title: "Update release", login: "renovate[bot]" }));
    expect(br.code).toBe(3);
    expect(br.out).toContain("@surface-path\tgates.yaml\n");
    expect(br.out).toContain("@ci\tsurfaces\tfail\n");
    expect(br.err).toContain("slug: gate-ci-bot-surface");

    const labelRepo = shop(
      (dir) => write(dir, "README.md", "updated\n"),
      (dir) => {
        write(dir, "README.md", "initial\n");
        write(dir, "gates.yaml", "schema: gates-policy@2\nrules:\n  - id: hotfix\n    when:\n      labels:\n        - hotfix\n    require:\n      - receipt:adversarial-review\n");
      },
    );
    const lr = await gateCi(labelRepo.d, event(labelRepo.head, labelRepo.base, { ref: "renovate/lib-2.x", title: "Update lib", login: "renovate[bot]", labels: ["hotfix"] }));
    expect(lr.code).toBe(3);
    expect(lr.out).toContain("@surface-path\tgates.yaml\n");
    expect(lr.out).toContain("@ci\tsurfaces\tfail\n");
    expect(lr.err).toContain("slug: gate-ci-bot-surface");
  });

  // admits: integration: untracked PRs (bot_allowlist and untracked_prs: warn|allow) must run the monotone leg with no surface-widen waiver, failing closed on widened ratchets, vocabularies, and review skills while allowing clean ratchet tightening.
  it("runs monotone on untracked PRs (bot, warn, allow) and blocks widened ratchets, vocabularies, and review skills", async () => {
    const frozen = (lines: number) => `${JSON.stringify({ baseline: { "src/big.ts": { lines } } })}\n`;

    // 1. Allowlisted bot raising an eris.yaml ratchet fails gate-monotone-wider (GET-only).
    const ratchetWiden = shop(
      (dir) => write(dir, "scripts/size.frozen.json", frozen(1200)),
      (dir) => {
        write(dir, "eris.yaml", "service: shop\nratchets:\n  - scripts/size.frozen.json\n");
        write(dir, "scripts/size.frozen.json", frozen(1100));
      },
    );
    seen = [];
    const botRatchet = await gateCi(ratchetWiden.d, event(ratchetWiden.head, ratchetWiden.base, { ref: "renovate/lib-2.x", title: "Update lib", login: "renovate[bot]" }));
    expect(botRatchet.code).toBe(3);
    expect(botRatchet.out).toContain("@ci\tsurfaces\tpass\n");
    expect(botRatchet.out).toContain("@monotone\tratchet\tscripts/size.frozen.json#/baseline/src~1big.ts/lines\tvalue\twider\t1100 -> 1200\n@ci\tmonotone\tfail\n");
    expect(botRatchet.err).toContain("slug: gate-monotone-wider");
    expect([...new Set(seen.map((s) => s.method))]).toEqual(["GET"]);

    // 2. Untracked PR under untracked_prs: allow editing a surface vocabulary non-monotonically fails gate-monotone-wider.
    settings = ci({ untracked_prs: "allow" });
    const vocabWiden = shop(
      (dir) => write(dir, "thoughts/vocabulary/auth.md", "## AU1 — Altered\nWeakened.\n"),
      (dir) => write(dir, "thoughts/vocabulary/auth.md", "## AU1 — Original\nStrict.\n"),
    );
    const allowVocab = await gateCi(vocabWiden.d, event(vocabWiden.head, vocabWiden.base, { ref: "chore/docs", title: "tidy docs", login: "alice" }));
    expect(allowVocab.code).toBe(3);
    expect(allowVocab.out).toContain("@monotone\tvocabulary\tthoughts/vocabulary/auth.md\tclasses\twider\t");
    expect(allowVocab.out).toContain("@ci\tmonotone\tfail\n");
    expect(allowVocab.err).toContain("slug: gate-monotone-wider");

    // 3. Untracked PR under untracked_prs: warn editing a registered review skill fails gate-monotone-wider.
    settings = ci({ untracked_prs: "warn" });
    const skillEdit = shop(
      (dir) => write(dir, "skills/code-quality-review/SKILL.md", "# tampered\n"),
      (dir) => {
        write(dir, "skills/code-quality-review/SKILL.md", "# review\n");
        write(dir, "skills/code-quality-review/references/classes.md", "## C1 — Check\n");
      },
    );
    const warnSkill = await gateCi(skillEdit.d, event(skillEdit.head, skillEdit.base, { ref: "chore/skill", title: "edit skill", login: "alice" }));
    expect(warnSkill.code).toBe(3);
    expect(warnSkill.out).toContain("@monotone\treview-skill\tcode-quality-review\tfile\twider\tSKILL.md changed");
    expect(warnSkill.out).toContain("@ci\tmonotone\tfail\n");
    expect(warnSkill.err).toContain("slug: gate-monotone-wider");

    // 4. Positive control: an untracked bot PR that tightens a ratchet passes both surfaces and monotone.
    settings = ci();
    const ratchetTighten = shop(
      (dir) => write(dir, "scripts/size.frozen.json", frozen(900)),
      (dir) => {
        write(dir, "eris.yaml", "service: shop\nratchets:\n  - scripts/size.frozen.json\n");
        write(dir, "scripts/size.frozen.json", frozen(1100));
      },
    );
    const botTight = await gateCi(ratchetTighten.d, event(ratchetTighten.head, ratchetTighten.base, { ref: "renovate/lib-2.x", title: "Shrink bundle", login: "renovate[bot]" }));
    expect(botTight.code).toBe(0);
    expect(botTight.out).toContain("@ci\tsurfaces\tpass\n");
    expect(botTight.out).toContain("@monotone\tratchet\tscripts/size.frozen.json#/baseline/src~1big.ts/lines\tvalue\ttighter\t1100 -> 900\n@ci\tmonotone\tpass\n");

    // 5. Event base.repo disagreeing with checkout origin fails closed before running any leg.
    const wrongRepo = await gateCi(ratchetTighten.d, event(ratchetTighten.head, ratchetTighten.base, { ref: "renovate/lib-2.x", title: "Shrink bundle", login: "renovate[bot]", repo: "other/repo" }));
    expect(wrongRepo.code).toBe(3);
    expect(wrongRepo.err).toContain("slug: gate-unlock-unresolved");
    expect(wrongRepo.err).toContain("does not match checkout origin");
  });

  // admits: integration: surfacesLeg on untracked PRs previously ignored baseReg linked entrypoints, allowing bot/untracked edits outside paths: that reach or alter a linked door to bypass gate-ci-bot-surface; spans real git diff, registry decode, verifiedHeadSha, and changeImpact seam.
  it("checks linked entrypoints in surfacesLeg for untracked PRs and fails closed on reached/altered doors or unverified door facts", async () => {
    /** When surfacesLeg skips readLinkedDoors, an untracked PR touching a file reached by a linked door or altering a linked door passes gate ci — observed via gate-ci-bot-surface and gate-unlock-unresolved across bot_allowlist and untracked_prs: allow/warn. */
    const DOOR = "srn:door:shop-api/public";
    const LINKED_REG = REGISTRY.replace("    change_budget: 2\n", `    change_budget: 2\n    entrypoints: [${DOOR}]\n`);
    const doors =
      (...ds: ChangeDoor[]) =>
      async (): Promise<ChangeImpact> => ({ ingress: [], refusals: [], doors: ds });
    const { d, head, base } = shop(
      (dir) => write(dir, "src/other.ts", "updated outside auth paths\n"),
      (dir) => write(dir, ".claude/surfaces.yml", LINKED_REG),
    );
    const botEv = event(head, base, { ref: "renovate/lib-2.x", title: "Update lib", login: "renovate[bot]" });

    // 1. Reached linked door outside paths: fails gate-ci-bot-surface and prints @reach.
    seen = [];
    const reached = await gateCi(d, botEv, { changeImpact: doors({ id: DOOR, reaches: "srn:service:shop-db (src/other.ts)" }) });
    expect(reached.code).toBe(3);
    expect(reached.out).toContain(`@reach\tauth\t${DOOR}\tsrn:service:shop-db (src/other.ts)\n`);
    expect(reached.out).toContain("@ci\tsurfaces\tfail\n");
    expect(reached.err).toContain("slug: gate-ci-bot-surface");
    expect(reached.err).toContain(DOOR);
    expect([...new Set(seen.map((s) => s.method))]).toEqual(["GET"]);

    // 2. Removed or altered linked door under untracked_prs: allow fails gate-ci-bot-surface and prints @entrypoint-changed.
    settings = ci({ untracked_prs: "allow" });
    const allowEv = event(head, base, { ref: "chore/tidy", title: "tidy", login: "alice" });
    for (const change of ["removed", "changed"] as const) {
      const altered = await gateCi(d, allowEv, { changeImpact: doors({ id: DOOR, change }) });
      expect(altered.code, change).toBe(3);
      expect(altered.out, change).toContain(`@entrypoint-changed\tauth\t${DOOR}\n`);
      expect(altered.out, change).toContain("@ci\tsurfaces\tfail\n");
      expect(altered.err, change).toContain("slug: gate-ci-bot-surface");
    }

    // 3. Missing changeImpact, null impact, dangling door, or checkout HEAD mismatch all fail closed (gate-unlock-unresolved).
    const noReader = await gateCi(d, botEv);
    expect(noReader.code).toBe(3);
    expect(noReader.out).toContain("@ci\tsurfaces\tfail\n");
    expect(noReader.err).toContain("slug: gate-unlock-unresolved");
    expect(noReader.err).toContain("reads no door facts");

    const nullImpact = await gateCi(d, botEv, { changeImpact: async () => null });
    expect(nullImpact.code).toBe(3);
    expect(nullImpact.err).toContain("slug: gate-unlock-unresolved");

    const dangling = await gateCi(d, botEv, { changeImpact: doors({ id: "srn:door:shop-api/other" }) });
    expect(dangling.code).toBe(3);
    expect(dangling.err).toContain("slug: gate-unlock-unresolved");
    expect(dangling.err).toContain("neither side of the change declares");

    // 4. Positive control: unreached and unaltered linked door passes cleanly (both direct HEAD and GitHub-style merge commit).
    settings = ci();
    const clean = await gateCi(d, botEv, { changeImpact: doors({ id: DOOR }) });
    expect(clean.code).toBe(0);
    expect(clean.out).toContain("@ci\tsurfaces\tpass\n@ci\tmonotone\tpass\n");

    // Checkout sitting on base (not PR head / merge commit) fails closed before trusting changeImpact.
    git(d, "checkout", "-q", "main");
    const staleHead = await gateCi(d, botEv, { changeImpact: doors({ id: DOOR }) });
    expect(staleHead.code).toBe(3);
    expect(staleHead.out).toContain("@ci\tsurfaces\tfail\n");
    expect(staleHead.err).toContain("slug: gate-unlock-unresolved");
    expect(staleHead.err).toContain("is not the checkout HEAD");

    // 5. Untracked PR branched before `main` added a surface path or linked entrypoint is still blocked using base tip's registry.
    const { d: movedDir, head: prHead } = shop((dir) => write(dir, "src/payments/client.ts", "export const p = 2;\n"));
    git(movedDir, "checkout", "-q", "main");
    const movedReg = REGISTRY.replace(
      "    change_budget: 2\n",
      `    change_budget: 2\n  payments:\n    paths:\n      - src/payments/**\n    entrypoints: [${DOOR}]\n`,
    );
    write(movedDir, ".claude/surfaces.yml", movedReg);
    git(movedDir, "add", ".claude/surfaces.yml");
    git(movedDir, "commit", "-q", "-m", "main adds payments surface and linked door");
    const movedBase = git(movedDir, "rev-parse", "main");
    // Simulate GitHub Actions merge commit of movedBase + prHead.
    git(movedDir, "checkout", "-q", "--detach", movedBase);
    git(movedDir, "merge", "-q", "--no-ff", "-m", "merge pr", prHead);
    const movedEv = event(prHead, movedBase, { ref: "renovate/lib-2.x", title: "Update lib", login: "renovate[bot]" });
    const movedBlocked = await gateCi(movedDir, movedEv, { changeImpact: doors({ id: DOOR, reaches: "srn:service:pay (src/payments/client.ts)" }) });
    expect(movedBlocked.code).toBe(3);
    expect(movedBlocked.out).toContain("@surface-path\tsrc/payments/client.ts\n");
    expect(movedBlocked.out).toContain(`@reach\tpayments\t${DOOR}\tsrn:service:pay (src/payments/client.ts)\n`);
    expect(movedBlocked.out).toContain("@ci\tsurfaces\tfail\n");
    expect(movedBlocked.err).toContain("slug: gate-ci-bot-surface");
  });
});

describe("eris gate ci: PR-scoped blocking asks", () => {
  // admits: integration: a PR-scoped blocking ask on a multi-repo issue must not eject a sibling PR in another repo, while an ask for this PR or an issue-wide ask still blocks merge; observed through the full gate ci profile leg.
  it("ignores blocking asks scoped to another PR or repo on the same issue, while holding on this PR's ask and issue-wide asks", async () => {
    const { d, head, base } = shop((dir) => write(dir, "src/other.ts", "y\n"));
    bundle = { ...BUNDLE, profiles: { ci: ["final-gates"] } };
    put("ABC-1", bound("final-gates", head, "ABC-1", { user_impact: "U0" }));
    const ask = (id: string, binds: Record<string, unknown>) => ({ id, question: `Hold ${id}?`, door: "one-way", blocking: true, state: "open", binds, schema: "ask@1" });
    const ev = event(head, base, { number: 768, repo: "acme/shop" });

    // Other PR number AND same PR number in another repo must not block acme/shop#768.
    asks = [
      ask("ask_other_pr", { issue: "ABC-1", pr: 1462, repo: "acme/api" }),
      ask("ask_same_num_other_repo", { issue: "ABC-1", pr: 768, repo: "acme/api" }),
    ];
    const clear = await gateCi(d, ev);
    expect(clear.code).toBe(0);
    expect(clear.out).toContain("@asks\tclear\t0\n");

    // Ask bound to this exact PR (acme/shop#768) blocks.
    asks = [ask("ask_this_pr", { issue: "ABC-1", pr: 768, repo: "acme/shop" })];
    const heldPr = await gateCi(d, ev);
    expect(heldPr.code).toBe(3);
    expect(heldPr.out).toContain("@asks\topen\t1\n");
    expect(heldPr.err).toContain("ask_this_pr");

    // Issue-wide ask (no binds.pr) blocks every PR on the issue.
    asks = [ask("ask_issue_wide", { issue: "ABC-1" })];
    const heldIssue = await gateCi(d, ev);
    expect(heldIssue.code).toBe(3);
    expect(heldIssue.out).toContain("@asks\topen\t1\n");
    expect(heldIssue.err).toContain("ask_issue_wide");
  });

  // admits: integration: eris gate ci must forward pull_request.number into checkUnlock so cross-PR linear-review receipts fail closed in CI and matching PR receipts unlock without calling gh.
  it("enforces linear-review PR-number binding inside gate ci unlock leg using pull_request.number", async () => {
    settings = ci({ check_profile_in_ci: "off" });
    bundle = {
      ...BUNDLE,
      postures: {
        ci: {
          ...BUNDLE.postures.ci!,
          policy: { ...BUNDLE.postures.ci!.policy, signoff: { "one-way": "human", "two-way": "self", unlock: "on", raise: { auth: { merge: ["linear-review"] } } } },
        },
      },
    };
    const { d, head, base } = shop();
    put("ABC-1", reviewed(bound("adversarial-review", head), { dir: d, base, head, surface: "auth" }));
    put("ABC-1", bound("posture-check", head));
    put("ABC-1", fileReceipt("linear-review", "ABC-1", { evidence: [text(`pr: 7 @ ${head}`), text("findings: 0 open")] }));
    ledger(head);

    // Pull request 8 must reject pull request 7's linear-review receipt and dispatch for pull request 8.
    const wrongPr = await gateCi(d, event(head, base, { number: 8, repo: "acme/shop" }));
    expect(wrongPr.code).toBe(3);
    expect(wrongPr.out).toContain("linear-review\tstale-head\tPASS\n");
    expect(wrongPr.out).toContain("@dispatch\tlinear-review\teris gate linear-review --issue ABC-1 --pr 8\n");
    expect(wrongPr.out).toContain("@ci\tunlock\tfail\n");

    // Event omitting pull_request.number must also fail closed when linear-review sits in the bar.
    const missingPr = await gateCi(d, event(head, base, { number: null, repo: "acme/shop" }));
    expect(missingPr.code).toBe(3);
    expect(missingPr.out).toContain("linear-review\tstale-head\tPASS\n");
    expect(missingPr.out).toContain("@ci\tunlock\tfail\n");
    expect(missingPr.err).toContain("requires --pr <N>");

    // Pull request 7 passes cleanly without invoking gh.
    const rightPr = await gateCi(d, event(head, base, { number: 7, repo: "acme/shop" }));
    expect(rightPr.code).toBe(0);
    expect(rightPr.out).toContain("linear-review\tpass\tPASS\n");
    expect(rightPr.out).toContain("@unlock\tunlocked\tmerge\n@ci\tunlock\tpass\n");
  });

  // admits: integration: eris gate ci monotone leg must head-bind surface-widen receipts so file-artifact or earlier-commit widenings fail closed (including ratchet-only widenings) while head-bound surface-widen passes.
  it("requires head-bound surface-widen receipts in gate ci monotone leg", async () => {
    settings = ci({ check_profile_in_ci: "off" });
    const frozen = (lines: number) => `${JSON.stringify({ baseline: { "src/big.ts": { lines } } })}\n`;
    const { d, head, base } = shop(
      (dir) => write(dir, "scripts/size.frozen.json", frozen(1200)),
      (dir) => {
        write(dir, "eris.yaml", "service: shop\nratchets:\n  - scripts/size.frozen.json\n");
        write(dir, "scripts/size.frozen.json", frozen(1100));
      },
    );
    const widenRow = "ratchet\tscripts/size.frozen.json#/baseline/src~1big.ts/lines\tvalue\twider\t1100 -> 1200\n";

    // 1. File-artifact surface-widen fails closed as stale-head in CI monotone leg.
    const widenFile = join(home, "widen.tsv");
    writeFileSync(widenFile, widenRow);
    put("ABC-1", {
      ...bound("surface-widen", "", "ABC-1"),
      authorized: "Pat asked: widen ratchet",
      artifact: { _tag: "file", path: widenFile, sha256: sha256Hex(widenRow) },
    });
    const fileRes = await gateCi(d, event(head, base));
    expect(fileRes.code).toBe(3);
    expect(fileRes.out).toContain("@ci\tmonotone\tfail\n");
    expect(fileRes.err).toContain("stale-head");

    // 2. Head-bound surface-widen passes CI monotone leg.
    write(d, "thoughts/widen.tsv", widenRow);
    git(d, "add", "thoughts/widen.tsv");
    git(d, "commit", "-q", "-m", "commit widen rows");
    const widenHead = git(d, "rev-parse", "HEAD");
    store = {};
    put("ABC-1", {
      ...bound("surface-widen", widenHead, "ABC-1"),
      authorized: "Pat asked: widen ratchet",
      artifact: { _tag: "git", repo: "acme/shop", ref: "feat", commit: widenHead, path: "thoughts/widen.tsv", sha256: sha256Hex(widenRow) },
    });
    const boundRes = await gateCi(d, event(widenHead, base));
    expect(boundRes.code).toBe(0);
    expect(boundRes.out).toContain("@ci\tmonotone\tpass\n");

    // 3. A subsequent code commit invalidates the earlier surface-widen receipt in CI monotone leg.
    write(d, "src/other.ts", "more code\n");
    git(d, "add", "src/other.ts");
    git(d, "commit", "-q", "-m", "code after widen");
    const laterHead = git(d, "rev-parse", "HEAD");
    const staleRes = await gateCi(d, event(laterHead, base));
    expect(staleRes.code).toBe(3);
    expect(staleRes.out).toContain("@ci\tmonotone\tfail\n");
    expect(staleRes.err).toContain("stale-head");
  });
});

describe("the GET-only guard", () => {
  // admits: boundary-io: a non-GET must be refused before the network whatever shape the call takes; the client's method is a runtime value no type separates.
  it("passes a GET through and refuses POST, PUT, DELETE and a POST Request without calling the inner fetch", async () => {
    const called: string[] = [];
    const refused: string[] = [];
    const inner = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      called.push(`${init?.method ?? (input instanceof Request ? input.method : "GET")}`);
      return new Response("{}");
    }) as typeof fetch;
    const get = getOnlyFetch(inner, (method, url) => refused.push(`${method} ${url}`));
    expect((await get("http://127.0.0.1:1/v1/gates/receipts?issue=ABC-1")).status).toBe(200);
    for (const method of ["POST", "PUT", "DELETE", "post"]) await expect(get("http://127.0.0.1:1/x?q=1", { method })).rejects.toThrow();
    await expect(get(new Request("http://127.0.0.1:1/y", { method: "POST", body: "{}" }))).rejects.toThrow();
    expect(called).toEqual(["GET"]);
    expect(refused).toEqual(["POST http://127.0.0.1:1/x", "PUT http://127.0.0.1:1/x", "DELETE http://127.0.0.1:1/x", "POST http://127.0.0.1:1/x", "POST http://127.0.0.1:1/y"]);
  });

  // admits: integration: the client maps any fetch rejection to gate-store-unreachable, so a refused write must still stop as gate-ci-write-refused (exit 3) with no request sent; observed on the loopback log.
  it("refuses a POST through the verb's endpoint with no request sent, and reports gate-ci-write-refused, not unreachable", async () => {
    const { ep, held } = await getOnlyEndpoint({ home, env: { HOME: home }, cwd: sandbox });
    const sent = await appendReceipt(ep, { commentId: "c-1", issue: "ABC-1", receipt: {}, prose: "x" });
    expect(sent.ok ? "sent" : sent.failure.slug).toBe("gate-store-unreachable");
    expect(seen).toEqual([]);
    let caught: unknown;
    try {
      held();
    } catch (e) {
      caught = e;
    }
    expect(caught instanceof GateFailure ? { slug: caught.failure.slug, exit: caught.failure.exit } : caught).toEqual({ slug: "gate-ci-write-refused", exit: 3 });
  });
});

const BASE_YAML = `surfaces:
  auth:
    paths:
      - src/auth/**
      - src/session.ts
    one_way_unlock:
      merge:
        - audit-surfaces:clean
        - adversarial-review:high
    audit_ttl: 30d
    change_budget: 10
    severity_floor: medium
`;

const edit = (from: string, to: string): string => {
  expect(BASE_YAML).toContain(from);
  return BASE_YAML.replace(from, to);
};

const side = (yaml: string | null): MonotoneSide => {
  if (yaml === null) return { registry: null, files: new Map() };
  const v = validateSurfacesYaml(yaml);
  if (!v.ok) throw new Error(JSON.stringify(v.issues));
  return { registry: v.value, files: new Map() };
};

describe("classifyMonotone", () => {
  const cases: Array<[string, string | null, string, "tighter" | "same" | "wider"]> = [
    ["a path removed", edit("      - src/session.ts\n", ""), "paths", "wider"],
    ["a glob broadened", edit("src/auth/**", "src/**"), "paths", "wider"],
    ["a path added", edit("      - src/session.ts\n", "      - src/session.ts\n      - src/token.ts\n"), "paths", "tighter"],
    ["an unlock action enabled", edit("    audit_ttl: 30d\n", "      deploy:\n        - posture-check\n    audit_ttl: 30d\n"), "one_way_unlock.deploy", "wider"],
    ["an unlock gate removed", edit("        - audit-surfaces:clean\n", ""), "one_way_unlock.merge", "wider"],
    ["an effort lowered", edit("adversarial-review:high", "adversarial-review:medium"), "one_way_unlock.merge", "wider"],
    ["an effort raised", edit("adversarial-review:high", "adversarial-review:max"), "one_way_unlock.merge", "tighter"],
    ["an unlock action removed", edit("    one_way_unlock:\n      merge:\n        - audit-surfaces:clean\n        - adversarial-review:high\n", ""), "one_way_unlock.merge", "tighter"],
    ["audit_ttl longer", edit("audit_ttl: 30d", "audit_ttl: 60d"), "audit_ttl", "wider"],
    ["30d as 720h", edit("audit_ttl: 30d", "audit_ttl: 720h"), "audit_ttl", "same"],
    ["change_budget raised", edit("change_budget: 10", "change_budget: 11"), "change_budget", "wider"],
    ["severity_floor raised", edit("severity_floor: medium", "severity_floor: high"), "severity_floor", "wider"],
    ["a ledger added", edit("    severity_floor: medium\n", "    severity_floor: medium\n    ledger: ABC-9\n"), "ledger", "wider"],
    ["the registry deleted", null, "registry", "wider"],
    ["an entrypoint linked", edit("    severity_floor: medium\n", "    severity_floor: medium\n    entrypoints: [srn:entrypoint:api/public]\n"), "entrypoints", "tighter"],
  ];
  for (const [name, head, field, want] of cases) {
    // admits: algorithmic: a dimension compared in the wrong direction lets a widening through unsigned; it spans two revisions of one YAML file, which no type or lint sees.
    it(`${name}: ${field} reads ${want}`, () => {
      const rows: Dim[] = classifyMonotone(side(BASE_YAML), side(head), []);
      expect(rows.find((r) => r.field === field)?.verdict ?? "same").toBe(want);
      expect(rows.some((r) => r.verdict === "wider")).toBe(want === "wider");
    });
  }

  // admits: algorithmic: a dropped door link frees the changes behind it from the surface's bar, so it must read wider; two revisions of one YAML file, which no type or lint sees.
  it("an entrypoint unlinked: entrypoints reads wider", () => {
    const linked = edit("    severity_floor: medium\n", "    severity_floor: medium\n    entrypoints: [srn:entrypoint:api/public]\n");
    const rows: Dim[] = classifyMonotone(side(linked), side(BASE_YAML), []);
    expect(rows.find((r) => r.field === "entrypoints")).toMatchObject({ verdict: "wider", detail: "removed srn:entrypoint:api/public" });
  });

  // admits: boundary-io: a malformed, repeated or doubly-owned door link must fail the registry decode, never read as linked to nothing.
  it("refuses an entrypoint that is not a door id, repeats, or is linked by two surfaces", () => {
    const reg = (a: string, b = "") => `surfaces:\n  a:\n    paths: [x/**]\n    entrypoints: [${a}]\n${b}`;
    expect(validateSurfacesYaml(reg("srn:entrypoint:api/public")).ok).toBe(true);
    expect(validateSurfacesYaml(reg("srn:door:api/public")).ok).toBe(true);
    for (const bad of [
      reg("srn:service:api"),
      reg("srn:svc:api"),
      reg("srn:entrypoint:api/public, srn:entrypoint:api/public"),
      reg("srn:door:api/public, srn:door:api/public"),
      reg("srn:entrypoint:api/public", "  b:\n    paths: [y/**]\n    entrypoints: [srn:entrypoint:api/public]\n"),
      reg("srn:door:api/public", "  b:\n    paths: [y/**]\n    entrypoints: [srn:door:api/public]\n"),
    ]) {
      expect(validateSurfacesYaml(bad).ok).toBe(false);
    }
  });
});

describe("gate ci --pr", () => {
  // admits: algorithmic: CLI input must stay a clean two-segment repo slug before building a gh api path; regex edge cases no type sees.
  it("isValidRepoSlug accepts owner/repo and rejects traversal, dashes, extra slashes, and whitespace", () => {
    expect(isValidRepoSlug("acme/shop")).toBe(true);
    expect(isValidRepoSlug("sibylline-labs/eris.js")).toBe(true);
    expect(isValidRepoSlug("org_1/repo-2")).toBe(true);
    for (const bad of ["", "shop", "a/b/c", "../shop", "acme/..", "./shop", "acme/.", "-acme/shop", "acme/-shop", "acme/shop?x=1", "acme/shop foo", "acme/shop\n"]) {
      expect({ bad, valid: isValidRepoSlug(bad) }).toEqual({ bad, valid: false });
    }
  });

  // admits: boundary-io: gh api returns a bare PR object rather than a webhook wrapper; schema decode must accept valid PRs and fail closed on arrays, bad JSON, or missing fields.
  it("decodePrPayload decodes a single PR object and rejects arrays, bad JSON, and missing fields", () => {
    const { pull_request: pr } = JSON.parse(readFileSync(join(REPO, "tests", "fixtures", "gate-ci", "pull_request.json"), "utf8")) as { pull_request: Record<string, unknown> };
    (pr.head as Record<string, unknown>).sha = "a".repeat(40);
    (pr.base as Record<string, unknown>).sha = "b".repeat(40);
    const decoded = decodePrPayload("acme/shop#42", JSON.stringify(pr));
    expect(decoded.pull_request.title).toBe(pr.title as string);
    for (const bad of ["not json", "[]", "null", JSON.stringify({ title: "x" }), JSON.stringify({ pull_request: pr })]) {
      let failed = false;
      try {
        decodePrPayload("acme/shop#42", bad);
      } catch (e) {
        expect(e).toBeInstanceOf(GateFailure);
        expect((e as GateFailure).failure.slug).toBe("gate-ci-event-invalid");
        failed = true;
      }
      expect({ bad, failed }).toEqual({ bad, failed: true });
    }
  });

  /** Run `gate ci` with arbitrary args and a fake `gh` recording argv and bearer env visibility. */
  async function runCiArgs(
    cwd: string,
    args: string[],
    opts: { prBody?: string; ghExit?: number; extraEnv?: Record<string, string>; openPrs?: Parameters<FakeGh["list"]>[0]; extraDefaults?: Partial<GateDefaults> } = {},
  ): Promise<Ran & { ghCalls: string[]; ghEnv: Record<string, boolean> }> {
    const bin = realpathSync(mkdtempSync(join(sandbox, "pr-gh-")));
    const callsFile = join(bin, "calls.log");
    const envFile = join(bin, "env.json");
    const bodyFile = join(bin, "pr.json");
    const tsvFile = join(bin, "open-prs.tsv");
    writeFileSync(tsvFile, (opts.openPrs ?? []).map(([n, head, commits, base = "main"]) => `${n}\t${head}\t${base}\t${commits.join(",")}\tfeat\tfalse\tUser\tdev\n`).join(""));
    if (opts.prBody !== undefined) writeFileSync(bodyFile, opts.prBody);
    const exitCode = opts.ghExit ?? 0;
    const script = [
      "#!/bin/sh",
      `printf '%s\\n' "$*" >> '${callsFile}'`,
      `if [ "$1 $2" = "api graphql" ]; then cat '${tsvFile}'; exit 0; fi`,
      `printf '{"hasEris":%s,"hasOlympus":%s,"hasGh":%s}\\n' "$([ -n "\${ERIS_YAKS_TOKEN+x}" ] && echo true || echo false)" "$([ -n "\${OLYMPUS_TEST_TOKEN+x}" ] && echo true || echo false)" "$([ -n "\${GH_TOKEN+x}" ] && echo true || echo false)" > '${envFile}'`,
      ...(exitCode !== 0 ? [`echo "gh: Not Found (HTTP 404)" >&2`, `exit ${exitCode}`] : [`cat '${bodyFile}'`, "exit 0"]),
    ].join("\n");
    writeFileSync(join(bin, "gh"), `${script}\n`);
    chmodSync(join(bin, "gh"), 0o755);
    let out = "";
    let err = "";
    const ctx = {
      erisDir: REPO,
      env: {
        HOME: home,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        GIT_CEILING_DIRECTORIES: sandbox,
        ERIS_CLONES_FILE: join(home, "none.json"),
        ...(opts.extraEnv ?? {}),
      },
      stdout: { write: (s: string) => ((out += s), true) },
      stderr: { write: (s: string) => ((err += s), true) },
      format: "text" as const,
    };
    let code: number;
    try {
      code = await gateHandler({ reviews: freshReviews, ...(opts.extraDefaults ?? {}) }, { home, cwd, now: () => NOW, sleep: async () => {}, jitter: () => 0 })(["ci", ...args], ctx);
    } catch (e) {
      if (e instanceof CliExit) code = e.code;
      else throw e;
    }
    const ghCalls = (() => {
      try {
        return readFileSync(callsFile, "utf8").trim().split("\n").filter(Boolean);
      } catch {
        return [];
      }
    })();
    const ghEnv = (() => {
      try {
        return JSON.parse(readFileSync(envFile, "utf8")) as Record<string, boolean>;
      } catch {
        return {};
      }
    })();
    return { code, out, err, ghCalls, ghEnv };
  }

  // admits: integration: real git checkout + fake gh subprocess + loopback gateway prove --pr matches --event output across all legs and strips eris/olympus bearers while preserving GH_TOKEN.
  it("fetches PR via gh api using origin repo, runs all legs matching --event, and strips bearer env vars", async () => {
    const { d, head, base } = shop();
    const prObj = JSON.parse(readFileSync(join(REPO, "tests", "fixtures", "gate-ci", "pull_request.json"), "utf8")).pull_request as Record<string, unknown>;
    prObj.number = 42;
    prObj.title = "ABC-1: change";
    (prObj.head as Record<string, unknown>).sha = head;
    (prObj.head as Record<string, unknown>).ref = "feat";
    (prObj.base as Record<string, unknown>).sha = base;
    (prObj.base as Record<string, unknown>).repo = { full_name: "acme/shop" };
    put("ABC-1", bound("plan-review", head));
    put("ABC-1", signoff(head));
    ledger(head);
    const ev = event(head, base, { title: "ABC-1: change", ref: "feat", number: 42, repo: "acme/shop" });
    const byEvent = await gateCi(d, ev, {}, [[42, head, [head]]]);
    const erisTok = ["tok", "eris", "sentinel"].join("_");
    const olympusTok = ["tok", "olympus", "sentinel"].join("_");
    const ghTok = ["gho", "sentinel"].join("_");
    const byPr = await runCiArgs(d, ["--pr", "42"], {
      prBody: JSON.stringify(prObj),
      openPrs: [[42, head, [head]]],
      extraEnv: { ERIS_YAKS_TOKEN: erisTok, OLYMPUS_TEST_TOKEN: olympusTok, GH_TOKEN: ghTok },
    });
    expect(byEvent.code).toBe(0);
    expect(byPr.code).toBe(0);
    expect(byPr.out).toBe(byEvent.out);
    expect(byPr.ghCalls.some((c) => c === "api --hostname github.com repos/acme/shop/pulls/42")).toBe(true);
    expect(byPr.ghEnv).toEqual({ hasEris: false, hasOlympus: false, hasGh: true });
    expect(seen.every((r) => r.method === "GET")).toBe(true);
  });

  // admits: integration: --repo mismatch against checkout origin must fail closed before calling gh or the gateway so receipts for another repo are never judged.
  it("accepts matching --repo and rejects mismatching --repo before calling gh or gateway", async () => {
    const { d, head, base } = shop();
    const prObj = JSON.parse(readFileSync(join(REPO, "tests", "fixtures", "gate-ci", "pull_request.json"), "utf8")).pull_request as Record<string, unknown>;
    prObj.number = 7;
    prObj.title = "ABC-1: change";
    (prObj.head as Record<string, unknown>).sha = head;
    (prObj.base as Record<string, unknown>).sha = base;
    (prObj.base as Record<string, unknown>).repo = { full_name: "acme/shop" };
    put("ABC-1", bound("plan-review", head));
    put("ABC-1", signoff(head));
    ledger(head);
    const okRes = await runCiArgs(d, ["--pr", "7", "--repo", "ACME/SHOP"], { prBody: JSON.stringify(prObj), openPrs: [[7, head, [head]]] });
    expect(okRes.code).toBe(0);
    seen = [];
    const mismatch = await runCiArgs(d, ["--pr", "7", "--repo", "other/repo"], { prBody: JSON.stringify(prObj) });
    expect(mismatch.code).toBe(3);
    expect(mismatch.err).toContain("slug: gate-unlock-unresolved");
    expect(mismatch.ghCalls).toEqual([]);
    expect(seen).toEqual([]);
  });

  // admits: boundary-io: invalid flag combinations and values fail closed with gate-usage before spawning gh or hitting the gateway.
  it("refuses --pr with --event, --repo alone, invalid --pr, and invalid --repo with zero side effects", async () => {
    const { d, head, base } = shop();
    const ev = event(head, base, { title: "ABC-1: change", ref: "feat" });
    const badArgs: string[][] = [
      ["--pr", "42", "--event", ev],
      ["--repo", "acme/shop"],
      ["--pr", "0"],
      ["--pr", "-5"],
      ["--pr", "abc"],
      ["--pr", "12345678901"],
      ["--pr", "42", "--repo", "not-a-slug"],
      ["--pr", "42", "--repo", "../evil"],
      ["--pr", "42", "--repo", "acme/.."],
    ];
    for (const args of badArgs) {
      seen = [];
      const r = await runCiArgs(d, args);
      expect({ args, code: r.code }).toEqual({ args, code: 2 });
      expect(r.err).toContain("slug: gate-usage");
      expect(r.ghCalls).toEqual([]);
      expect(seen).toEqual([]);
    }
  });

  // admits: boundary-io: gh errors and malformed PR JSON must fail closed with gate-ci-event-invalid before contacting the gateway.
  it("fails closed with gate-ci-event-invalid on gh failure or invalid PR JSON before contacting gateway", async () => {
    const { d } = shop();
    const ghFail = await runCiArgs(d, ["--pr", "99"], { ghExit: 1 });
    expect(ghFail.code).toBe(3);
    expect(ghFail.err).toContain("slug: gate-ci-event-invalid");
    expect(seen).toEqual([]);

    const badJson = await runCiArgs(d, ["--pr", "99"], { prBody: '{"title":"incomplete"}' });
    expect(badJson.code).toBe(3);
    expect(badJson.err).toContain("slug: gate-ci-event-invalid");
    expect(seen).toEqual([]);
  });

  // admits: boundary-io: without a hosted origin or explicit --repo, --pr cannot guess which repository to query and must fail closed.
  it("fails closed with gate-unlock-unresolved when checkout has no origin and --repo is omitted", async () => {
    const d = realpathSync(mkdtempSync(join(sandbox, "no-origin-")));
    git(d, "init", "-q", "-b", "main");
    const r = await runCiArgs(d, ["--pr", "12"]);
    expect(r.code).toBe(3);
    expect(r.err).toContain("slug: gate-unlock-unresolved");
    expect(r.ghCalls).toEqual([]);
    expect(seen).toEqual([]);
  });
});
