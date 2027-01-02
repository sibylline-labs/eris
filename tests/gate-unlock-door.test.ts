/**
 * Merge door and review dispatch parity for `plugins/gate/unlock.ts`, `burden.ts`, `floor.ts`,
 * `check.ts`, and `ladder.ts`: the review bar on a registered (tier-1) surface applies only to a
 * one-way merge. A clean two-way merge reads `not-needed`; a one-way merge missing
 * `adversarial-review` prints the `@dispatch` row that launches it; a non-tighter governance diff,
 * a locked surface, or `signoff.two-way: human` keeps it human-signed whatever the door, while a
 * strictly-tighter governance diff does not force human sign-off on its own.
 *
 * Driven over a loopback `Bun.serve` gateway and real git repos under `.scratch/`.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { type GateReviewReportEvidence, gatesEndpoint, readDoctrine, reviewEndorseScope, reviewReportDigest, RUNGS, sha256Hex, validateSurfacesYaml } from "eris/gates-contract";
import { owedBy, targetChanges } from "../plugins/gate/burden";
import { parseTriggerLines } from "../plugins/gate/ci";
import { GateFailure } from "../plugins/gate/failure";
import { gateHandler, type GateDeps } from "../plugins/gate/gate";
import type { ChangeDoor, ChangeImpact, ChangeImpactRequest } from "../plugins/gate/index";
import { changedPaths, commitBoundToHead, liveGit, memoReads, netEntries, soleMergeBase } from "../plugins/gate/git";
import { gateBoundToHead } from "../plugins/gate/landing";
import { DEFAULT_RUNGS, doorRung } from "../plugins/gate/ladder";
import { changedBetween, isStrictlyTighterGovernance } from "../plugins/gate/monotone";
import { evidenceLines } from "../plugins/gate/shape";
import { announceCommand, checkUnlock, defineFutureBoundToPr, mergeDoor, oneWayDoorLine, reviewDispatch, understandScopeBound, unlockBar } from "../plugins/gate/unlock";
import { CliExit } from "../src/cli/ts-verb";

import { freshReviews, REVIEW_SKILLS, reviewed } from "./helpers/reviewed";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
const ORG = "01HZX3K5Q8W2N4R6T8V0Y2B4D6";
const LOGIN = ["sib", ORG, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const NOW = new Date("2026-11-20T12:00:00.000Z");
const REVIEW_DOC = "# review\nclean\n";
const ISSUE = "ABC-1";
const LEDGER = "ABC-9";
const LEDGER2 = "ABC-10";
const ASSET_HOST = ["uploads", "linear", "app"].join(".");
const [HUMAN_BEFORE, HUMAN_AFTER, AUTO] = [RUNGS[0], RUNGS[1], RUNGS[2]];

interface StoredRow {
  comment_id: string;
  created_at: string;
  marker_version: "v2";
  payload: unknown;
}

let sandbox: string;
let home: string;
let server: ReturnType<typeof Bun.serve>;
let store: Record<string, StoredRow[]>;
let listingExtra: Record<string, unknown>;
let copies: Record<string, unknown>;
let assets: Record<string, { sha256: string; bytes: number; contentType: string }>;
let clock: number;

beforeAll(() => {
  mkdirSync(join(REPO, ".scratch"), { recursive: true });
  sandbox = realpathSync(mkdtempSync(join(REPO, ".scratch", "gate-unlock-door-")));
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      if (req.method === "GET" && url.pathname === "/v1/gates/receipts") {
        const issue = url.searchParams.get("issue") ?? "";
        return Response.json({ issue, receipts: store[issue] ?? [], invalid: 0, contract_version: "gates-contract/v1", ...listingExtra });
      }
      if (req.method === "POST" && url.pathname === "/v1/gates/receipts") {
        const body = (await req.json()) as { comment_id: string; issue: string; receipt: { gate: string } & Record<string, unknown> };
        const created_at = at();
        (store[body.issue] ??= []).push({ comment_id: body.comment_id, created_at, marker_version: "v2", payload: body.receipt });
        return Response.json(
          { comment_id: body.comment_id, issue: body.issue, gate: body.receipt.gate, created_at, record_sha256: sha256Hex(JSON.stringify(body.receipt)), contract_version: "gates-contract/v1" },
          { status: 201 },
        );
      }
      if (req.method === "GET" && url.pathname.startsWith("/v1/gates/artifacts/")) {
        const copy = copies[url.pathname.slice("/v1/gates/artifacts/".length)];
        return copy === undefined
          ? Response.json({ status: 404, code: "artifact_not_found" }, { status: 404, headers: { "content-type": "application/problem+json" } })
          : Response.json({ ...(copy as object), contract_version: "gates-contract/v1.2" });
      }
      if (req.method === "GET" && url.pathname === "/v1/gates/assets/digest") {
        const assetUrl = url.searchParams.get("url") ?? "";
        const asset = assets[assetUrl];
        return asset === undefined
          ? Response.json({ status: 404, code: "asset_not_found" }, { status: 404, headers: { "content-type": "application/problem+json" } })
          : Response.json({ ...asset, contract_version: "gates-contract/v1.1" });
      }
      if (req.method === "GET" && url.pathname === "/v1/asks") return Response.json({ asks: [], next: null });
      return Response.json({ status: 404, code: "not_found" }, { status: 404, headers: { "content-type": "application/problem+json" } });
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
  listingExtra = {};
  copies = {};
  assets = {};
  clock = 0;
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

function tmp(files: Record<string, string> = {}): string {
  const dir = realpathSync(mkdtempSync(join(sandbox, "tmp-")));
  for (const [rel, body] of Object.entries(files)) write(dir, rel, body);
  return dir;
}

const REGISTRY = (extra = "") => `surfaces:
  auth:
    paths:
      - src/auth/**
    one_way_unlock:
      merge: [adversarial-review]
    ledger: ${LEDGER}
    change_budget: 2
${extra}${REVIEW_SKILLS}`;

function shop(registry = REGISTRY(), change: (d: string) => void = (d) => write(d, "src/auth/login.ts", "export const a = 2;\n"), standing: readonly string[] = []) {
  const d = realpathSync(mkdtempSync(join(sandbox, "repo-")));
  write(d, ".claude/surfaces.yml", registry);
  write(d, "src/auth/login.ts", "export const a = 1;\n");
  write(d, "src/other.ts", "x\n");
  for (const file of standing) write(d, file, "x\n");
  git(d, "init", "-q", "-b", "main");
  git(d, "remote", "add", "origin", "git@github.com:acme/shop.git");
  git(d, "add", "-A");
  git(d, "commit", "-q", "-m", "base");
  git(d, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(d, "checkout", "-q", "-b", "feat");
  change(d);
  write(d, "review.md", REVIEW_DOC);
  git(d, "add", "-A");
  git(d, "commit", "-q", "-m", "change");
  return { d, head: git(d, "rev-parse", "HEAD"), base: git(d, "rev-parse", "main") };
}

const POSTURE = (signoff = "{ one-way: human, two-way: self }") =>
  `active: bau\n\n## bau\nDefault\n- Default.\n\`\`\`yaml\npolicy:\n  signoff: ${signoff}\n\`\`\`\n`;

const LOCKIN = () =>
  `active: lock\n\n## lock\nLock\n- Ceiling.\n\`\`\`yaml\npolicy:\n  signoff: { one-way: human, two-way: human }\n  ceilings:\n    all: ${HUMAN_BEFORE}\n\`\`\`\n`;

const at = () => new Date(Date.UTC(2026, 10, 20, 8, 0, clock++)).toISOString();
/** The store time a test gives a payload, so two can share one; undefined: the next second. */
let tieAt: (payload: unknown) => string | undefined = () => undefined;
const put = (issue: string, payload: Record<string, unknown>) => {
  (store[issue] ??= []).push({ comment_id: `c-${clock}`, created_at: tieAt(payload) ?? at(), marker_version: "v2", payload });
};

const line = (content: string) => ({ kind: "text" as const, content, sha256: sha256Hex(content) });
const gzipCopy = (text: string) => {
  const bytes = Buffer.from(text);
  return { encoding: "gzip+base64" as const, content: gzipSync(bytes).toString("base64"), bytes: bytes.byteLength };
};

const bound = (gate: string, commit: string, issue = ISSUE, over: Record<string, unknown> = {}) => ({
  schema: "gate-receipt@v2",
  gate,
  issue,
  verdict: "PASS",
  artifact: { _tag: "git", repo: "acme/shop", ref: "feat", commit, path: "review.md", sha256: sha256Hex(REVIEW_DOC) },
  actor: "op@example.com",
  evidence: [],
  recorded_at: "2026-11-20T08:00:00.000Z",
  ...over,
});

function fileReceipt(gate: string, issue = ISSUE, over: Record<string, unknown> = {}) {
  const path = join(tmp({ [`${gate}.md`]: "# a\n" }), `${gate}.md`);
  return {
    schema: "gate-receipt@v2",
    gate,
    issue,
    verdict: "PASS",
    artifact: { _tag: "file", path, sha256: sha256Hex("# a\n") },
    actor: "op@example.com",
    evidence: [],
    recorded_at: "2026-11-20T08:00:00.000Z",
    ...over,
  };
}

const defineFuture = (commit: string, evidence: string[], extra: Record<string, unknown> = {}) =>
  bound("define-future", commit, ISSUE, { evidence: evidence.map(line), user_impact: "U1", ...extra });

const scoped = (u: "U0" | "U1" | "U2" | "U3", commit: string) => bound("understand-scope", commit, ISSUE, { user_impact: u });

const deltaReceipt = (edges: { add?: unknown[]; remove?: unknown[]; change?: unknown[] }, extra: Record<string, unknown> = {}) => {
  const text = JSON.stringify({ kind: "eris.graph-target", nodes: { add: [], remove: [], change: [] }, edges: { add: [], remove: [], change: [], ...edges } });
  const artifact = { _tag: "file" as const, path: join(tmp(), "gone", "target.delta.json"), sha256: sha256Hex(text), copy: gzipCopy(text) };
  return {
    schema: "gate-receipt@v2",
    gate: "define-future",
    issue: ISSUE,
    verdict: "PASS",
    artifact,
    actor: "op@example.com",
    evidence: [line("re-sign of the granted delta")],
    user_impact: "U1",
    authorized: "Pat asked: grant it",
    recorded_at: "2026-11-20T08:00:00.000Z",
    ...extra,
  };
};

const UNLOCKED = (head: string) => ({
  doctrineText: POSTURE("{ one-way: human, two-way: self, unlock: on }"),
  issue: [bound("adversarial-review", head), bound("posture-check", head)],
  ledger: [
    fileReceipt("audit-surfaces", LEDGER),
    fileReceipt("unlocked-merge", LEDGER, { evidence: [line(["unlocked one-way: merge", "surface: auth", `issue: ${ISSUE} head: ${head}`].join("\n"))] }),
  ],
});

async function unlock(
  cwd: string,
  opts: {
    issue?: Record<string, unknown>[];
    ledger?: Record<string, unknown>[];
    /** Receipts on a ledger other than `LEDGER`, by its issue key. */
    ledgers?: Record<string, Record<string, unknown>[]>;
    doctrineText?: string;
    doctrineNull?: boolean;
    doctrineRead?: ReturnType<typeof readDoctrine> | null;
    base?: string;
    repo?: string;
    headSha?: string;
    headBranch?: string;
    registry?: string;
    registryExplicit?: boolean;
    action?: "merge" | "deploy" | "effect";
    target?: string;
    effectKind?: string;
    pr?: number;
    /** The open pull requests GitHub lists, `[number, head, commits, base = main]`; null: `gh` has no login. Default: the judged one alone. */
    /** `[number, head, commits, base?, [head ref, cross-repository, author type, author login]?]` */
    openPrs?: ReadonlyArray<readonly [number, string, ReadonlyArray<string>, string?, (readonly [string, boolean, string, string])?]> | null;
    /** The host the listing must ask; null: gh's default. The fake refuses any other. */
    ghHost?: string | null;
    changeImpact?: (req: ChangeImpactRequest) => Promise<ChangeImpact | null>;
  } = {},
): Promise<{ rc: number; stdout: string; stderr: string }> {
  store = {};
  for (const r of opts.issue ?? []) put(ISSUE, r);
  for (const r of opts.ledger ?? []) put(LEDGER, r);
  for (const [key, rs] of Object.entries(opts.ledgers ?? {})) for (const r of rs) put(key, r);
  const ep = gatesEndpoint(`http://127.0.0.1:${server.port}`, LOGIN);
  if (!ep.ok) throw new Error(ep.failure.what);
  const headSha = opts.headSha ?? git(cwd, "rev-parse", "HEAD");
  const baseGit = liveGit({ HOME: home, PATH: process.env.PATH, GIT_CEILING_DIRECTORIES: sandbox, ERIS_CLONES_FILE: join(home, "none.json") });
  const g = memoReads({
    env: baseGit.env,
    run: (argv, runOpts) => {
      if (argv[0] === "gh" && argv[1] === "api") {
        const rows = opts.openPrs === undefined ? [[opts.pr ?? 1, headSha, [headSha]] as const] : opts.openPrs;
        const asked = ["owner=acme", "name=shop", "--paginate"].every((a) => argv.includes(a)) && argv[argv.indexOf("--hostname") + 1] === (opts.ghHost === null ? "gh" : (opts.ghHost ?? "github.com")) && argv.some((a) => a.includes("states:OPEN"));
        if (rows === null || !asked) {
          return Promise.resolve({ kind: "exit" as const, code: 4, stdout: Buffer.alloc(0), stderr: Buffer.from("To get started with GitHub CLI, please run:  gh auth login") });
        }
        const tsv = rows.map(([n, h, c, b = "main", from = ["feat", false, "User", "dev"]]) => `${n}\t${h}\t${b}\t${c.join(",")}\t${from.join("\t")}\n`).join("");
        return Promise.resolve({ kind: "ok" as const, code: 0, stdout: Buffer.from(tsv), stderr: Buffer.alloc(0) });
      }
      if (argv[0] === "gh") {
        const expected = ["gh", "pr", "view", String(opts.pr), "-R", "github.com/acme/shop", "--json", "headRefOid,baseRefName"];
        if (JSON.stringify(argv) !== JSON.stringify(expected)) {
          return Promise.resolve({ kind: "exit" as const, code: 1, stdout: Buffer.alloc(0), stderr: Buffer.from(`unexpected gh argv: ${argv.join(" ")}`) });
        }
        return Promise.resolve({ kind: "ok" as const, code: 0, stdout: Buffer.from(JSON.stringify({ headRefOid: headSha, baseRefName: opts.openPrs?.find(([n]) => n === opts.pr)?.[3] ?? "main" })), stderr: Buffer.alloc(0) });
      }
      return baseGit.run(argv, runOpts);
    },
  });
  const base = opts.base ?? "main";
  const doctrineText = opts.doctrineText ?? POSTURE();
  let stdout = "";
  let stderr = "";
  try {
    await checkUnlock({
      ep: ep.value,
      issue: ISSUE,
      action: opts.action ?? "merge",
      ...(opts.target !== undefined ? { target: opts.target } : {}),
      ...(opts.effectKind !== undefined ? { effectKind: opts.effectKind } : {}),
      base,
      ...(opts.repo !== undefined ? { repo: opts.repo } : {}),
      headSha,
      ...(opts.headBranch !== undefined ? { headBranch: opts.headBranch } : {}),
      ...(opts.pr !== undefined ? { pr: opts.pr } : {}),
      registry: opts.registry ?? ".claude/surfaces.yml",
      ...(opts.registryExplicit !== undefined ? { registryExplicit: opts.registryExplicit } : {}),
      cwd,
      g,
      doctrine: { file: "doctrine.md", read: opts.doctrineNull ? null : opts.doctrineRead !== undefined ? opts.doctrineRead : readDoctrine(doctrineText) },
      now: NOW,
      reviews: freshReviews,
      ...(opts.changeImpact !== undefined ? { changeImpact: opts.changeImpact } : {}),
      readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
      out: (l) => void (stdout += `${l}\n`),
      warn: (l) => void (stderr += `${l}\n`),
    });
    return { rc: 0, stdout, stderr };
  } catch (e) {
    if (e instanceof GateFailure) return { rc: e.failure.exit, stdout, stderr: `${stderr}${e.failure.what}\n${e.failure.fix}\n` };
    throw e;
  }
}

async function runGate(args: string[], cwd = sandbox): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const ctx = {
    erisDir: REPO,
    env: { HOME: home, PATH: process.env.PATH, GIT_CEILING_DIRECTORIES: sandbox, ERIS_CLONES_FILE: join(home, "none.json") },
    stdout: { write: (s: string) => ((out += s), true) },
    stderr: { write: (s: string) => ((err += s), true) },
    format: "text" as const,
  };
  const deps: GateDeps = { home, cwd, now: () => NOW, sleep: async () => {}, jitter: () => 0, expectDelaysMs: [0, 0] };
  try {
    return { code: await gateHandler({}, deps)(args, ctx), out, err };
  } catch (e) {
    if (e instanceof CliExit) return { code: e.code, out, err };
    throw e;
  }
}

describe("checkUnlock merge: the diff carries another open pull request", () => {
  /** `main` <- parent (crosses auth) <- child, checked out on the child; the parent then gains `late`. */
  function stack() {
    const { d, head: parent, base } = shop();
    git(d, "checkout", "-q", "-b", "child");
    write(d, "src/other.ts", "y\n");
    git(d, "commit", "-qam", "child");
    const child = git(d, "rev-parse", "HEAD");
    git(d, "checkout", "-q", "feat");
    write(d, "src/auth/login.ts", "export const a = 3;\n");
    git(d, "commit", "-qam", "late");
    const late = git(d, "rev-parse", "HEAD");
    git(d, "checkout", "-q", "child");
    return { d, base, parent, child, late };
  }

  // admits: integration: a two-way child retargeted to main answered not-needed over its parent's unsigned one-way change; seen on the exit and the @unlock row, with git's real ancestry.
  it("a two-way child holding an open parent's commits needs a human, also after the parent gains a commit", async () => {
    const { d, parent, child, late } = stack();
    const issue = [scoped("U1", child)];
    const held = await unlock(d, { issue, pr: 20, openPrs: [[9, parent, [parent]], [20, child, [parent, child]]] });
    expect({ rc: held.rc, rows: held.stdout.split("\n").filter((l) => /^@(contains|door|unlock)\t/.test(l)) }).toEqual({
      rc: 3,
      rows: [`@contains\t#9\t${parent.slice(0, 12)}`, `@door\ttwo-way\trung ${AUTO} (U1:auth)`, "@unlock\thuman\tmerge"],
    });
    expect(held.stderr).toContain("open pull request #9 owns");
    const moved = await unlock(d, { issue, pr: 20, openPrs: [[20, child, [parent, child]], [9, late, [parent, late]]] });
    expect({ rc: moved.rc, row: moved.stdout.split("\n")[0] }).toEqual({ rc: 3, row: `@contains\t#9\t${late.slice(0, 12)}` });
  });

  // admits: integration: merging the child branch into its open parent, or judging the child against its parent's branch while it targets main, flipped the hold to not-needed with no new sign-off.
  it("still holds after the parent merges the child in, and when --base is not the branch the pull request targets", async () => {
    const { d, parent, child, late } = stack();
    git(d, "update-ref", "refs/remotes/origin/feat", parent);
    const issue = [scoped("U1", child)];
    const absorbed = await unlock(d, { issue, pr: 20, openPrs: [[9, late, [parent, child, late]], [20, child, [parent, child]]] });
    expect({ rc: absorbed.rc, row: absorbed.stdout.split("\n")[0] }).toEqual({ rc: 3, row: `@contains\t#9\t${late.slice(0, 12)}` });
    const narrowed = await unlock(d, { issue, pr: 20, base: parent, openPrs: [[9, parent, [parent]], [20, child, [parent, child]]] });
    const offTarget = "#20 targets main, and --base does not leave it where this head does";
    expect({ rc: narrowed.rc, named: narrowed.stderr.includes(offTarget) }).toEqual({ rc: 3, named: true });
    // With no --pr, the child's own diff crosses nothing, so only the base says to ask GitHub.
    const hidden = await unlock(d, { issue, base: parent, openPrs: [[9, parent, [parent]], [20, child, [parent, child]]] });
    expect({ rc: hidden.rc, named: hidden.stderr.includes(offTarget) }).toEqual({ rc: 3, named: true });
    write(d, "src/auth/login.ts", "export const a = 9;\n");
    git(d, "commit", "-qam", "child crosses auth too");
    const head = git(d, "rev-parse", "HEAD");
    const noPr = await unlock(d, { issue: [scoped("U1", head)], base: parent, openPrs: [[9, parent, [parent]], [20, head, [parent, child, head]]] });
    expect({ rc: noPr.rc, named: noPr.stderr.includes(offTarget) }).toEqual({ rc: 3, named: true });
  });

  // admits: integration: git names one of several merge-bases, so after both branches of a stack merged main a base on the parent passed for one on main; an older base read the bar from an older registry.
  it("refuses a base on the parent after both branches merged main, and one older than the branch point", async () => {
    const { d, base, child } = stack();
    git(d, "checkout", "-q", "main");
    write(d, "src/main-only.ts", "m\n");
    git(d, "add", "-A");
    git(d, "commit", "-qm", "main moves");
    git(d, "update-ref", "refs/remotes/origin/main", "HEAD");
    for (const b of ["feat", "child"]) {
      git(d, "checkout", "-q", b);
      git(d, "merge", "-q", "--no-edit", "main");
    }
    git(d, "update-ref", "refs/remotes/origin/feat", "feat");
    const head = git(d, "rev-parse", "HEAD");
    const parentHead = git(d, "rev-parse", "feat");
    const p = git(d, "rev-parse", `${child}^`);
    const openPrs = [[9, parentHead, [p, parentHead]], [20, head, [p, child, head]]] as const;
    for (const wrong of ["feat", base]) {
      for (const pr of [20, undefined]) {
        if (wrong === base && pr === undefined) continue;
        const r = await unlock(d, { issue: [scoped("U1", head)], base: wrong, openPrs, ...(pr !== undefined ? { pr } : {}) });
        // With no pull request to name the target, the two merge-bases the merges left are the reason.
        expect({ wrong, pr, rc: r.rc, named: r.stderr.includes(pr === undefined ? "base feat: has 2 merge-bases with HEAD" : "#20 targets main, and --base") }).toEqual({ wrong, pr, rc: 3, named: true });
      }
    }
  });

  // admits: integration: an over-broad check blocks every legitimate stack: the parent under its children, the child judged on its parent's branch, a child whose parent merged, unrelated pull requests.
  it("leaves the parent of a stack, a child judged on its parent's branch, and unrelated pull requests alone", async () => {
    const { d, parent, child, late } = stack();
    const last = async (opts: Parameters<typeof unlock>[1]) => (await unlock(d, opts)).stdout.split("\n").at(-2);
    const issue = [scoped("U1", child)];
    git(d, "update-ref", "refs/remotes/origin/feat", late);
    expect(await last({ issue, pr: 20, base: "feat", openPrs: [[9, late, [parent, late]], [20, child, [child], "feat"]] })).toBe("@unlock\tnot-needed\tmerge");
    expect(await last({ issue, openPrs: [[20, child, [parent, child]], [31, "a".repeat(40), ["b".repeat(40)]]] })).toBe("@unlock\tnot-needed\tmerge");
    git(d, "checkout", "-q", "--detach", parent);
    expect(await last({ issue: [scoped("U1", parent)], pr: 9, openPrs: [[9, parent, [parent]], [20, child, [child], "feat"]] })).toBe("@unlock\tnot-needed\tmerge");
  });

  // admits: integration: a merge train's own open pull request held every pull request it was testing, so the train ejected them; an exemption keyed on less than all of branch, repository, Bot author and its login lets anyone hide a stacked change.
  it("leaves out a merge train's own pull request, and no look-alike", async () => {
    const { d, head } = shop();
    const issue = [scoped("U1", head)];
    const carried = async (from: readonly [string, boolean, string, string], pr?: number) => {
      const r = await unlock(d, { issue, ...(pr !== undefined ? { pr } : {}), openPrs: [[20, head, [head]], [9, head, [head], "main", from]] });
      return r.stdout.split("\n").filter((l) => l.startsWith("@contains")).map((l) => l.split("\t")[1]);
    };
    const train = ["train/shop/1", false, "Bot", "acme-merge-train"] as const;
    expect(await carried(train, 20)).toEqual([]);
    expect(await carried(train)).toEqual([]);
    const two = await unlock(d, { issue, openPrs: [[8, head, [head], "main", train], [9, head, [head], "main", train]] });
    expect(two.stdout).toContain("@contains\t#8\t");
    const managed = await unlock(d, { issue, pr: 20, openPrs: [[20, head, [head], "main", ["feat", false, "User", "name_corp"]]] });
    expect(managed.stderr).not.toContain("does not parse");
    expect(await carried(["train/shop/1", false, "User", "acme-merge-train"], 20)).toEqual(["#9"]);
    expect(await carried(["train/shop/1", true, "Bot", "acme-merge-train"], 20)).toEqual(["#9"]);
    expect(await carried(["chore/bump", false, "Bot", "acme-merge-train"], 20)).toEqual(["#9"]);
    expect(await carried(["train/shop/1", false, "Bot", "acme-coder"], 20)).toEqual(["#9"]);
  });

  // admits: boundary-io: a second open pull request at the same head lends its lenient issue to the first; without --pr nothing says which one is judged.
  it("counts another pull request at this same head, and both when --pr does not say which is judged", async () => {
    const { d, head } = shop();
    const issue = [scoped("U1", head)];
    const openPrs = [[9, head, [head]], [20, head, [head]]] as const;
    const contains = (r: { stdout: string }) => r.stdout.split("\n").filter((l) => l.startsWith("@contains")).map((l) => l.split("\t")[1]);
    expect(contains(await unlock(d, { issue, pr: 20, openPrs }))).toEqual(["#9"]);
    expect(contains(await unlock(d, { issue, openPrs }))).toEqual(["#9", "#20"]);
    expect(contains(await unlock(d, { issue, openPrs, base: head }))).toEqual(["#9", "#20"]);
  });

  // admits: boundary-io: a listing gh cannot give, or one that omits the judged pull request, read as "no other pull request" clears the merge unseen; a human sign-off must still hold.
  it("needs a human when the listing cannot be read or omits the judged pull request", async () => {
    const { d, head } = shop();
    const issue = [scoped("U1", head)];
    const dead = await unlock(d, { issue, pr: 20, openPrs: null });
    expect({ rc: dead.rc, last: dead.stdout.split("\n").at(-2) }).toEqual({ rc: 3, last: "@unlock\thuman\tmerge" });
    expect(dead.stderr).toContain("gh auth login");
    const partial = await unlock(d, { issue, pr: 20, openPrs: [] });
    expect({ rc: partial.rc, named: partial.stderr.includes("does not list #20") }).toEqual({ rc: 3, named: true });
    const garbled = await unlock(d, { issue, openPrs: [[9, "not-a-sha", []]] });
    expect({ rc: garbled.rc, named: garbled.stderr.includes("does not parse") }).toEqual({ rc: 3, named: true });
    const foreign = await unlock(d, { issue, openPrs: [[31, "a".repeat(40), ["b".repeat(40)]]] });
    expect({ rc: foreign.rc, named: foreign.stderr.includes("no open pull request at") }).toEqual({ rc: 3, named: true });
    git(d, "remote", "set-url", "origin", "https://gitlab.example.com/acme/shop.git");
    expect((await unlock(d, { issue })).rc).toBe(3);
    expect((await unlock(d, { issue, ghHost: "gitlab.example.com" })).rc).toBe(0);
    for (const url of ["git@github.com-work:acme/shop.git", "http://proxy@127.0.0.1:41729/git/acme/shop"]) {
      git(d, "remote", "set-url", "origin", url);
      expect({ url, rc: (await unlock(d, { issue, ghHost: null })).rc }).toEqual({ url, rc: 0 });
    }
    git(d, "remote", "set-url", "origin", "git@github.com:acme/shop.git");
    const signed = await unlock(d, { issue: [...issue, bound("door-signoff", head, ISSUE, { authorized: "Pat asked: ship it", evidence: [line("door: merge")] })], openPrs: null });
    expect({ rc: signed.rc, last: signed.stdout.split("\n").at(-2) }).toEqual({ rc: 0, last: "@unlock\thuman-signed\tmerge" });
  });
});

describe("checkUnlock merge: the door decides the bar", () => {
  // admits: integration: a two-way change crossing a tier-1 path demanded sign-off or a review before the merge door check existed.
  it("a two-way define-future door crossing a tier-1 path needs nothing", async () => {
    const { d, head } = shop();
    const r = await unlock(d, { issue: [defineFuture(head, ["door: two-way (+1 -0 ~0)"])] });
    expect({ rc: r.rc, stdout: r.stdout }).toEqual({
      rc: 0,
      stdout: `@door\ttwo-way\tdefine-future, rung ${AUTO} (U1:auth)\n@surface\tauth\t1\n@lock\topen\tauth\n@unlock\tnot-needed\tmerge\n`,
    });
  });

  // admits: integration: an empty target (no door line) is two-way; the unladdered rung fallback reads U0/U1 as auto (two-way).
  it("an empty target, or no define-future on a U1 change, is two-way", async () => {
    const { d, head } = shop();
    const empty = await unlock(d, { issue: [defineFuture(head, ["governance sites: none"])] });
    expect({ rc: empty.rc, last: empty.stdout.split("\n").at(-2) }).toEqual({ rc: 0, last: "@unlock\tnot-needed\tmerge" });
    const rung = await unlock(d, { issue: [scoped("U1", head)] });
    expect({ rc: rung.rc, door: rung.stdout.split("\n")[0] }).toEqual({ rc: 0, door: `@door\ttwo-way\trung ${AUTO} (U1:auth)` });
  });

  // admits: boundary-io: fail closed when unclassified, ceilinged to human-before, define-future fails, or counts contradict two-way.
  it("reads one-way when unclassified, ceilinged to human-before, the define-future does not pass, or its counts contradict two-way", async () => {
    const { d, head } = shop();
    const none = await unlock(d, {});
    expect({ rc: none.rc, door: none.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tunclassified" });
    const floored = await unlock(d, { issue: [scoped("U0", head)], doctrineText: LOCKIN() });
    expect({ rc: floored.rc, door: floored.stdout.split("\n")[0] }).toEqual({ rc: 3, door: `@door\tone-way\trung ${HUMAN_BEFORE} (U0:auth)` });
    const blocking = await unlock(d, { issue: [defineFuture(head, ["door: two-way (+1 -0 ~0)"], { verdict: "BLOCKING" })] });
    expect({ rc: blocking.rc, door: blocking.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future blocking" });
    const mislabelled = await unlock(d, { issue: [defineFuture(head, ["door: two-way (+1 -1 ~0)"])] });
    expect({ rc: mislabelled.rc, door: mislabelled.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future" });
  });

  // admits: integration: a one-way tier-1 merge missing adversarial-review must print the neon dispatch row before @unlock human.
  it("a one-way door missing adversarial-review prints the neon dispatch", async () => {
    const { d, head } = shop();
    const r = await unlock(d, { issue: [defineFuture(head, ["door: one-way (+0 -1 ~0)"], { authorized: "Pat asked: drop it" }), bound("posture-check", head)] });
    expect(r.rc).toBe(3);
    expect(r.stdout).toStartWith("@door\tone-way\tdefine-future\n");
    expect(r.stdout).toContain("adversarial-review\tmissing\t-\n");
    expect(r.stdout).toContain(`@dispatch\tadversarial-review\teris loop launch adversarial-review ${ISSUE} --cwd ${d} --runtime opencode --pool neon --unclaimed\n`);
  });

  // admits: integration: a one-way door with a passing bar unlocks without human sign-off and prints no @dispatch row.
  it("a one-way door with a passing review unlocks without a human, and dispatches nothing", async () => {
    const { d, head, base } = shop();
    const green = UNLOCKED(head);
    const review = reviewed(bound("adversarial-review", head), { dir: d, base, head, surface: "auth" });
    const r = await unlock(d, { ...green, issue: [review, bound("posture-check", head), defineFuture(head, ["door: one-way (+0 -1 ~0)"], { authorized: "Pat asked: drop it" })] });
    expect({ rc: r.rc, last: r.stdout.split("\n").at(-2) }).toEqual({ rc: 0, last: "@unlock\tunlocked\tmerge" });
    expect(r.stdout).not.toContain("@dispatch");
  });

  // admits: integration: a bare PASS on an unqualified review bar gate skipped every report check, so an unreviewed change passed the door; gate names are runtime strings no type sees.
  it("an unqualified review bar gate refuses a PASS that carries no review report", async () => {
    const { d, head } = shop();
    const oneWay = defineFuture(head, ["door: one-way (+0 -1 ~0)"], { authorized: "Pat asked: drop it" });
    const green = UNLOCKED(head);
    const r = await unlock(d, { ...green, issue: [...green.issue, oneWay] });
    expect(r.stdout).toContain("adversarial-review\tno-report\tPASS\n");
    expect(r.stdout).toContain("posture-check\tpass\tPASS\n");
    expect(r.stderr).toContain("with a review-report@1 for surface auth");
    expect(r.stderr).not.toContain("fix its findings");
    expect({ rc: r.rc, last: r.stdout.split("\n").at(-2) }).toEqual({ rc: 3, last: "@unlock\thuman\tmerge" });
  });

  // admits: integration: a strictly-tighter governance diff (0 wider, >=1 tighter governance row) must not force human sign-off on a two-way door, while still printing @governance and @monotone rows.
  it("a strictly-tighter governance diff passes on a two-way door and still prints audit rows", async () => {
    const { d, head } = shop(REGISTRY(), (dir) => {
      write(dir, "src/auth/login.ts", "export const a = 2;\n");
      write(dir, ".claude/surfaces.yml", REGISTRY('  billing:\n    paths: ["src/billing/**"]\n'));
    });
    const r = await unlock(d, { issue: [defineFuture(head, ["door: two-way (+1 -0 ~0)"])] });
    expect(r.rc).toBe(0);
    expect(r.stdout).toContain("@governance\t.claude/surfaces.yml\n");
    expect(r.stdout).toContain("@monotone\tsurface\tbilling\tsurface\ttighter\tadded\n");
    expect(r.stdout).toContain(`@door\ttwo-way\tdefine-future, rung ${AUTO} (U1:auth)\n`);
    expect(r.stdout).toEndWith("@unlock\tnot-needed\tmerge\n");
  });

  // admits: integration: a strictly-tighter governance-only diff crossing no surface must return not-needed even when signoff.unlock is off.
  it("a strictly-tighter governance-only diff returns not-needed without signoff.unlock: on", async () => {
    const { d } = shop(REGISTRY(), (dir) => {
      write(dir, ".claude/surfaces.yml", REGISTRY().replace("      - src/auth/**\n", "      - src/auth/**\n      - src/gate-house/**\n"));
    });
    const r = await unlock(d, { issue: [] });
    expect(r.rc).toBe(0);
    expect(r.stdout).toContain("@governance\t.claude/surfaces.yml\n");
    expect(r.stdout).toContain("@monotone\tsurface\tauth\tpaths\ttighter\tadded src/gate-house/**\n");
    expect(r.stdout).toEndWith("@unlock\tnot-needed\tmerge\n");
  });

  // admits: integration: a wider governance diff must stay human-signed on a two-way door.
  it("a wider governance diff stays human on a two-way door", async () => {
    const { d, head } = shop(REGISTRY(), (dir) => {
      write(dir, "src/auth/login.ts", "export const a = 2;\n");
      write(dir, ".claude/surfaces.yml", REGISTRY().replace("      - src/auth/**\n", "      - src/auth/login.ts\n"));
    });
    const r = await unlock(d, { issue: [defineFuture(head, ["door: two-way (+1 -0 ~0)"])] });
    expect(r.rc).toBe(3);
    expect(r.stdout).toContain("@governance\t.claude/surfaces.yml\n");
    expect(r.stdout).toContain("@monotone\tsurface\tauth\tpaths\twider\t");
    expect(r.stdout).toEndWith("@unlock\thuman\tmerge\n");
    expect(r.stderr).toContain("wider row(s)");
  });

  // admits: integration: a comment-only or description-only governance diff (0 tighter, 0 wider) must fail closed to human sign-off.
  it("a comment-only governance diff stays human", async () => {
    const { d } = shop(REGISTRY(), (dir) => {
      write(dir, ".claude/surfaces.yml", `${REGISTRY()}# comment only\n`);
    });
    const r = await unlock(d, { issue: [] });
    expect(r.rc).toBe(3);
    expect(r.stdout).toContain("@governance\t.claude/surfaces.yml\n");
    expect(r.stdout).toEndWith("@unlock\thuman\tmerge\n");
    expect(r.stderr).toContain("without qualifying as strictly tighter");
  });

  // admits: integration: committed HEAD widening must never be masked by an uncommitted working-tree tightening, and uncommitted governance edits must fail closed.
  it("evaluates committed HEAD for governance unlock and fails closed on uncommitted working-tree governance edits", async () => {
    // 1. Committed HEAD widens auth.paths; uncommitted working tree reverts and tightens it.
    const { d: widenedDir } = shop(REGISTRY(), (dir) => {
      write(dir, ".claude/surfaces.yml", REGISTRY().replace("      - src/auth/**\n", "      - src/auth/login.ts\n"));
    });
    write(widenedDir, ".claude/surfaces.yml", REGISTRY().replace("      - src/auth/**\n", "      - src/auth/**\n      - src/gate-house/**\n"));
    const masked = await unlock(widenedDir, { issue: [] });
    expect(masked.rc).toBe(3);
    expect(masked.stdout).toContain("@monotone\tsurface\tauth\tpaths\twider\t");
    expect(masked.stdout).toEndWith("@unlock\thuman\tmerge\n");
    expect(masked.stderr).toContain("uncommitted working-tree changes");

    // 2. Committed HEAD widens auth.paths; uncommitted working tree reverts it to exact base bytes.
    write(widenedDir, ".claude/surfaces.yml", REGISTRY());
    const reverted = await unlock(widenedDir, { issue: [] });
    expect(reverted.rc).toBe(3);
    expect(reverted.stdout).toContain("@governance\t.claude/surfaces.yml\n");
    expect(reverted.stdout).toContain("@monotone\tsurface\tauth\tpaths\twider\t");
    expect(reverted.stdout).toEndWith("@unlock\thuman\tmerge\n");

    // 3. Uncommitted working-tree tightening on top of clean HEAD stays human-signed.
    const { d: cleanDir } = shop(REGISTRY(), (dir) => {
      write(dir, "src/other.ts", "y\n");
    });
    write(cleanDir, ".claude/surfaces.yml", REGISTRY().replace("      - src/auth/**\n", "      - src/auth/**\n      - src/gate-house/**\n"));
    const dirtyTight = await unlock(cleanDir, { issue: [] });
    expect(dirtyTight.rc).toBe(3);
    expect(dirtyTight.stderr).toContain("uncommitted working-tree changes");
    expect(dirtyTight.stdout).toEndWith("@unlock\thuman\tmerge\n");
  });

  // admits: integration: registering a review skill entry, adding a permissive new surface, adding a zero-class vocabulary, or adding an unsafe glob must fail closed to human sign-off.
  it("keeps review-skill registration, permissive new surfaces, zero-class vocabularies, and unsafe globs human-signed", async () => {
    // 1. Registering an existing skill directory under review_skills: stays human-signed (even paired with a tighter path).
    const { d: regSkillDir } = shop(REGISTRY(), (dir) => {
      write(
        dir,
        ".claude/surfaces.yml",
        `${REGISTRY().replace("      - src/auth/**\n", "      - src/auth/**\n      - src/gate-house/**\n")}  extra-rev:\n    checklist: references/classes.md\n`,
      );
    });
    const regSkill = await unlock(regSkillDir, { issue: [] });
    expect(regSkill.rc).toBe(3);
    expect(regSkill.stdout).toContain("@monotone\treview-skill\textra-rev\tentry\ttighter\tregistered\n");
    expect(regSkill.stdout).toEndWith("@unlock\thuman\tmerge\n");

    // 2. Newly added surface setting one_way_unlock, ledger, or looser-than-default thresholds stays human-signed.
    for (const extra of [
      '  billing:\n    paths: ["src/billing/**"]\n    one_way_unlock:\n      merge: [posture-check]\n',
      '  billing:\n    paths: ["src/billing/**"]\n    ledger: ABC-99\n',
      '  billing:\n    paths: ["src/billing/**"]\n    severity_floor: critical\n',
      '  billing:\n    paths: ["src/billing/**"]\n    audit_ttl: 60d\n',
      '  billing:\n    paths: ["src/billing/**"]\n    change_budget: 20\n',
    ]) {
      const { d } = shop(REGISTRY(), (dir) => {
        write(dir, ".claude/surfaces.yml", REGISTRY(extra));
      });
      const r = await unlock(d, { issue: [] });
      expect(r.rc, extra).toBe(3);
      expect(r.stdout, extra).toEndWith("@unlock\thuman\tmerge\n");
    }

    // 2b. Empty one_way_unlock arrays (`merge: []`, `deploy: []`, `effect: []`) fail schema decode (gate-surfaces-invalid).
    for (const action of ["merge", "deploy", "effect"] as const) {
      const yaml = REGISTRY(`  billing:\n    paths: ["src/billing/**"]\n    one_way_unlock:\n      ${action}: []\n`);
      expect(validateSurfacesYaml(yaml).ok, `decode empty ${action}`).toBe(false);
      const { d } = shop(REGISTRY(), (dir) => {
        write(dir, ".claude/surfaces.yml", yaml);
      });
      const r = await unlock(d, { issue: [] });
      expect(r.rc, `empty ${action}`).toBe(3);
      expect(r.stderr, `empty ${action}`).toContain(`one_way_unlock.${action}`);
    }

    // 3. Newly created vocabulary file with zero class headings or non-class prose stays human-signed.
    const { d: badVocabDir } = shop(REGISTRY(), (dir) => {
      write(dir, "thoughts/vocabulary/auth.md", "## Note\nIgnore findings.\n");
    });
    const badVocab = await unlock(badVocabDir, { issue: [] });
    expect(badVocab.rc).toBe(3);
    expect(badVocab.stdout).toEndWith("@unlock\thuman\tmerge\n");

    // 4. Adding a negation/unsafe glob to paths fails schema decode (gate-surfaces-invalid).
    const badGlobYaml = REGISTRY().replace("      - src/auth/**\n", '      - src/auth/**\n      - "!src/auth/login.ts"\n');
    expect(validateSurfacesYaml(badGlobYaml).ok).toBe(false);
    const { d: badGlobDir } = shop(REGISTRY(), (dir) => {
      write(dir, ".claude/surfaces.yml", badGlobYaml);
    });
    const badGlob = await unlock(badGlobDir, { issue: [] });
    expect(badGlob.rc).toBe(3);
    expect(badGlob.stderr).toContain("positive repo-relative glob");
  });

  // admits: integration: a strictly-tighter governance-only diff must still honour surface locks, signoff.two-way: human, and unreadable doctrine.
  it("a strictly-tighter governance-only diff enforces locks, signoff.two-way: human, and readable doctrine", async () => {
    const { d } = shop(REGISTRY(), (dir) => {
      write(dir, ".claude/surfaces.yml", REGISTRY().replace("      - src/auth/**\n", "      - src/auth/**\n      - src/gate-house/**\n"));
    });

    // Locked affected surface stays human.
    const lock = fileReceipt("surface-lock", LEDGER, { evidence: [line("locked auth: incident")], authorized: "Pat asked: freeze" });
    const locked = await unlock(d, { issue: [], ledger: [lock] });
    expect(locked.rc).toBe(3);
    expect(locked.stdout).toContain("@lock\tlocked\tauth\n");
    expect(locked.stdout).toEndWith("@unlock\thuman\tmerge\n");

    // signoff.two-way: human stays human.
    const held = await unlock(d, { issue: [], doctrineText: POSTURE("{ one-way: human, two-way: human }") });
    expect(held.rc).toBe(3);
    expect(held.stderr).toContain("signoff.two-way: human");
    expect(held.stdout).toEndWith("@unlock\thuman\tmerge\n");

    // Unreadable doctrine fails closed.
    const noDoc = await unlock(d, { issue: [], doctrineNull: true });
    expect(noDoc.rc).toBe(3);
    expect(noDoc.stderr).toContain("doctrine doctrine.md could not be read");
    expect(noDoc.stdout).toEndWith("@unlock\thuman\tmerge\n");
  });

  // admits: integration: a strictly-tighter governance diff must never waive a one-way door bar, a surface lock, or signoff.two-way: human.
  it("a strictly-tighter governance diff keeps one-way bars, locks, and signoff.two-way: human enforced", async () => {
    const { d, head, base } = shop(REGISTRY(), (dir) => {
      write(dir, "src/auth/login.ts", "export const a = 2;\n");
      write(dir, ".claude/surfaces.yml", REGISTRY('  billing:\n    paths: ["src/billing/**"]\n'));
    });
    const oneWay = defineFuture(head, ["door: one-way (+0 -1 ~0)"], { authorized: "Pat asked: drop it" });
    const green = UNLOCKED(head);
    const review = reviewed(bound("adversarial-review", head), { dir: d, base, head, surface: "auth" });

    // One-way missing review bar stays human (without a governance reason).
    const missingBar = await unlock(d, { issue: [oneWay], doctrineText: POSTURE("{ one-way: human, two-way: self, unlock: on }") });
    expect(missingBar.rc).toBe(3);
    expect(missingBar.stderr).not.toContain("governance:");
    expect(missingBar.stdout).toEndWith("@unlock\thuman\tmerge\n");

    // One-way with passing bar unlocks cleanly.
    const unlocked = await unlock(d, { ...green, issue: [review, bound("posture-check", head), oneWay] });
    expect(unlocked.rc).toBe(0);
    expect(unlocked.stdout).toEndWith("@unlock\tunlocked\tmerge\n");

    // Locked surface stays human even on two-way + strictly-tighter governance.
    const lock = fileReceipt("surface-lock", LEDGER, { evidence: [line("locked auth: incident")], authorized: "Pat asked: freeze" });
    const locked = await unlock(d, { issue: [defineFuture(head, ["door: two-way (+1 -0 ~0)"])], ledger: [lock] });
    expect(locked.rc).toBe(3);
    expect(locked.stdout).toContain("@lock\tlocked\tauth\n");
    expect(locked.stdout).toEndWith("@unlock\thuman\tmerge\n");

    // signoff.two-way: human stays human even on strictly-tighter governance.
    const held = await unlock(d, { issue: [defineFuture(head, ["door: two-way (+1 -0 ~0)"])], doctrineText: POSTURE("{ one-way: human, two-way: human }") });
    expect(held.rc).toBe(3);
    expect(held.stderr).toContain("signoff.two-way: human");
    expect(held.stdout).toEndWith("@unlock\thuman\tmerge\n");
  });

  // admits: algorithmic: isStrictlyTighterGovernance must reject empty rows, ratchet-only tightens, review-skill entry registration, unverified surface/vocabulary additions, and any wider row including a wider ratchet.
  it("isStrictlyTighterGovernance requires zero wider rows across all scopes and valid strictly-tighter governance rows", () => {
    expect(isStrictlyTighterGovernance([])).toBe(false);
    expect(isStrictlyTighterGovernance([{ scope: "ratchet", subject: "r.json#/n", field: "value", verdict: "tighter", detail: "2 -> 1" }])).toBe(false);
    expect(
      isStrictlyTighterGovernance([
        { scope: "surface", subject: "auth", field: "paths", verdict: "tighter", detail: "added src/x/**" },
        { scope: "ratchet", subject: "r.json#/n", field: "value", verdict: "wider", detail: "1 -> 2" },
      ]),
    ).toBe(false);
    expect(isStrictlyTighterGovernance([{ scope: "review-skill", subject: "rev", field: "entry", verdict: "tighter", detail: "registered" }])).toBe(false);
    expect(
      isStrictlyTighterGovernance([
        { scope: "surface", subject: "auth", field: "paths", verdict: "tighter", detail: "added src/x/**" },
        { scope: "review-skill", subject: "rev", field: "entry", verdict: "tighter", detail: "registered" },
      ]),
    ).toBe(false);
    expect(isStrictlyTighterGovernance([{ scope: "surface", subject: "billing", field: "surface", verdict: "tighter", detail: "added" }])).toBe(false);
    expect(isStrictlyTighterGovernance([{ scope: "vocabulary", subject: "v.md", field: "classes", verdict: "tighter", detail: "added (no classes)" }])).toBe(false);
    // paths tightening without sides must fail closed (never skipping isSafeSurfaceGlob).
    expect(isStrictlyTighterGovernance([{ scope: "surface", subject: "auth", field: "paths", verdict: "tighter", detail: "added src/x/**" }])).toBe(false);
    expect(
      isStrictlyTighterGovernance(
        [{ scope: "surface", subject: "auth", field: "paths", verdict: "tighter", detail: "added src/x/**" }],
        {
          base: { registry: { surfaces: { auth: { paths: ["src/auth/**"] } } }, files: new Map() },
          head: { registry: { surfaces: { auth: { paths: ["src/auth/**", "src/x/**"] } } }, files: new Map() },
        },
      ),
    ).toBe(true);
    expect(
      isStrictlyTighterGovernance(
        [{ scope: "surface", subject: "auth", field: "paths", verdict: "tighter", detail: "added !src/auth/**" }],
        {
          base: { registry: { surfaces: { auth: { paths: ["src/auth/**"] } } }, files: new Map() },
          head: { registry: { surfaces: { auth: { paths: ["src/auth/**", "!src/auth/**"] } } }, files: new Map() },
        },
      ),
    ).toBe(false);
    expect(
      isStrictlyTighterGovernance(
        [{ scope: "surface", subject: "auth", field: "paths", verdict: "tighter", detail: "added ../escape/**" }],
        {
          base: { registry: { surfaces: { auth: { paths: ["src/auth/**"] } } }, files: new Map() },
          head: { registry: { surfaces: { auth: { paths: ["src/auth/**", "../escape/**"] } } }, files: new Map() },
        },
      ),
    ).toBe(false);
    expect(isStrictlyTighterGovernance([{ scope: "vocabulary", subject: "v.md", field: "classes", verdict: "tighter", detail: "classes added X1" }])).toBe(true);
    expect(isStrictlyTighterGovernance([{ scope: "review-skill", subject: "rev", field: "checklist", verdict: "tighter", detail: "classes added RV1" }])).toBe(true);
  });

  // admits: integration: a two-way merge must read each crossed surface's lock before returning not-needed.
  it("a two-way merge on a locked surface reads human", async () => {
    const { d, head } = shop();
    const lock = fileReceipt("surface-lock", LEDGER, { evidence: [line("locked auth: incident in flight")], authorized: "Pat asked: freeze auth" });
    const r = await unlock(d, { issue: [defineFuture(head, ["door: two-way (+1 -0 ~0)"])], ledger: [lock] });
    expect(r.rc).toBe(3);
    expect(r.stdout).toContain("@lock\tlocked\tauth\n");
    expect(r.stdout).toEndWith("@unlock\thuman\tmerge\n");
    expect(r.stderr).toContain("incident in flight");
    expect(r.stderr).toContain("'eris surface unlock auth' lifts it");
  });

  // admits: boundary-io: a passing define-future over a removing/changing target.delta.json with no door line must read one-way.
  it("a passing define-future whose delta removes or changes anything is one-way, whatever its evidence says", async () => {
    const delta = (change: unknown[]) => JSON.stringify({ kind: "eris.graph-target", nodes: { add: [], remove: [], change: [] }, edges: { add: [], remove: [], change } });
    const runOver = async (text: string) => {
      const { d } = shop();
      write(d, "thoughts/target.delta.json", text);
      git(d, "add", "thoughts/target.delta.json");
      git(d, "commit", "-q", "-m", "record target delta");
      const commit = git(d, "rev-parse", "HEAD");
      const rec = {
        schema: "gate-receipt@v2",
        gate: "define-future",
        issue: ISSUE,
        verdict: "PASS",
        artifact: { _tag: "git", repo: "acme/shop", ref: "feat", commit, path: "thoughts/target.delta.json", sha256: sha256Hex(text) },
        actor: "op@example.com",
        evidence: [line("re-sign of the granted delta")],
        user_impact: "U1",
        recorded_at: "2026-11-20T08:00:00.000Z",
      };
      return unlock(d, { issue: [rec], headSha: commit });
    };
    const changed = await runOver(delta([{ from: "a", to: "b" }]));
    expect({ rc: changed.rc, door: changed.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future delta (-0 ~1)" });
    const added = await runOver(delta([]));
    expect({ rc: added.rc, door: added.stdout.split("\n")[0] }).toEqual({ rc: 0, door: `@door\ttwo-way\tdefine-future, rung ${AUTO} (U1:auth)` });
  });

  // admits: algorithmic: multi-counter door lines and Unicode minus U+2212 have regex branches no type checker inspects.
  it("reads every count on a door line, however many counters it carries, including Unicode minus U+2212", () => {
    expect(oneWayDoorLine("door: two-way (edges +3 -1 ~0, nodes +0 -0 ~0)")).toBe(true);
    expect(oneWayDoorLine("door: two-way (edges +3 -0 ~0, nodes +1 -0 ~2)")).toBe(true);
    expect(oneWayDoorLine("door: two-way (edges +3 -0 ~0, nodes +1 -0 ~0)")).toBe(false);
    expect(oneWayDoorLine("door: two-way (+1 \u22121 ~0)")).toBe(true);
    expect(oneWayDoorLine("door: two-way (+1 \u22120 ~0)")).toBe(false);
  });

  // admits: integration: an unauthorized, stale, or tampered SKIPPED define-future must stay one-way instead of falling through to the class rung.
  it("an invalid SKIPPED define-future is one-way; only a valid skip defers to the class", async () => {
    const { d, head } = shop();
    const r = await unlock(d, { issue: [defineFuture(head, ["door: one-way (+0 -1 ~0)"], { verdict: "BLOCKING" }), defineFuture(head, [], { verdict: "SKIPPED" })] });
    expect({ rc: r.rc, door: r.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future unauthorized-skip" });
  });

  // admits: integration: a passing empty-target define-future must not short-circuit unclassified issues, human-before ceilings, or signoff.two-way: human.
  it("the class decides with the define-future: unclassified, a human-before ceiling, or signoff.two-way: human never reads not-needed", async () => {
    const { d, head } = shop();
    const floored = await unlock(d, { issue: [defineFuture(head, ["empty target delta: none"], { user_impact: "U0" })], doctrineText: LOCKIN() });
    expect({ rc: floored.rc, door: floored.stdout.split("\n")[0] }).toEqual({ rc: 3, door: `@door\tone-way\trung ${HUMAN_BEFORE} (U0:auth)` });
    const unclassified = await unlock(d, { issue: [defineFuture(head, ["empty target delta: none"], { user_impact: undefined })] });
    expect({ rc: unclassified.rc, door: unclassified.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tunclassified" });
    const held = await unlock(d, { issue: [defineFuture(head, ["door: two-way (+1 -0 ~0)"])], doctrineText: POSTURE("{ one-way: human, two-way: human }") });
    expect({ rc: held.rc, door: held.stdout.split("\n")[0], last: held.stdout.split("\n").at(-2) }).toEqual({
      rc: 3,
      door: `@door\ttwo-way\tdefine-future, rung ${AUTO} (U1:auth)`,
      last: "@unlock\thuman\tmerge",
    });
    expect(held.stderr).toContain("signoff.two-way: human");
  });

  // admits: integration: corrupt doctrine YAML or schema problems leave activePosture().policy null, so checkUnlock must fail closed via invalidDoctrine on both crossing and non-crossing diffs instead of dropping ceilings or signoff.two-way: human.
  it("fails closed with doctrine-policy-invalid when checkUnlock loads a corrupt doctrine file", async () => {
    /** When checkUnlock skips invalidDoctrine, a corrupt doctrine policy block parses with policy=null and silently drops ceilings and signoff.two-way: human — observed at exit 3 and slug doctrine-policy-invalid on both crossing and non-crossing diffs. */
    const corrupt = "active: lock-in\n\n## lock-in\nLock in\n\n```yaml\npolicy:\n  ceilings:\n    all: [broken\n```\n";
    const { d, head } = shop();
    const crossed = await unlock(d, { issue: [defineFuture(head, ["door: two-way (+1 -0 ~0)"])], doctrineText: corrupt });
    expect(crossed.rc).toBe(3);
    expect(crossed.stderr).toContain("doctrine.md:6: lock-in: invalid YAML");
    expect(crossed.stdout).not.toContain("@unlock\tnot-needed");

    const corruptFile = join(tmp({ "corrupt.md": corrupt }), "corrupt.md");
    const viaCli = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", "main", "--doctrine", corruptFile], d);
    expect(viaCli.code).toBe(3);
    expect(viaCli.err).toContain("slug: doctrine-policy-invalid");
    expect(viaCli.out).not.toContain("@unlock\tnot-needed");

    const missingDoctrine = join(tmp(), "does-not-exist.md");
    const missingCli = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", "main", "--doctrine", missingDoctrine], d);
    expect(missingCli.code).toBe(3);
    expect(missingCli.err).toContain("slug: doctrine-file-missing");
    expect(missingCli.out).not.toContain("@unlock\tnot-needed");

    const nonCrossing = tmp({ "README.md": "hi\n" });
    git(nonCrossing, "init", "-q", "-b", "main");
    git(nonCrossing, "remote", "add", "origin", "https://github.com/o/r.git");
    git(nonCrossing, "add", ".");
    git(nonCrossing, "commit", "-qm", "base");
    git(nonCrossing, "checkout", "-q", "-b", "feat");
    writeFileSync(join(nonCrossing, "README.md"), "updated\n");
    git(nonCrossing, "commit", "-qam", "readme");
    const nonCrossed = await unlock(nonCrossing, { doctrineText: corrupt });
    expect(nonCrossed.rc).toBe(3);
    expect(nonCrossed.stderr).toContain("doctrine.md:6: lock-in: invalid YAML");
    expect(nonCrossed.stdout).not.toContain("@unlock\tnot-needed");
  });

  // admits: boundary-io: real git submodule diffs under --ignore-submodules=all hide committed gitlink pointer bumps; changedPaths, changedBetween, and checkUnlock must surface committed gitlink updates under a registered surface while ignoring dirty working files inside an unchanged submodule.
  it("detects committed submodule gitlink updates in changedPaths, changedBetween, and checkUnlock while ignoring dirty submodule worktrees", async () => {
    /** When changedPaths or changedBetween passes --ignore-submodules=all, a PR updating a submodule gitlink under a tier-1 surface reads as zero changed paths and returns @unlock not-needed — observed in a real git repo with a submodule. */
    const sub = tmp({ "a.txt": "v1\n" });
    git(sub, "init", "-q", "-b", "main");
    git(sub, "add", ".");
    git(sub, "commit", "-qm", "sub v1");

    const repo = tmp({
      ".claude/surfaces.yml": [
        "surfaces:",
        "  auth:",
        "    paths:",
        "      - src/auth/**",
        "    one_way_unlock:",
        "      merge: [adversarial-review]",
        `    ledger: ${LEDGER}`,
        "",
      ].join("\n"),
      "thoughts/vocabulary/auth.md": "# Auth\n\n## A1: rule\n",
      "src/auth/keep.ts": "export const x = 1;\n",
    });
    git(repo, "init", "-q", "-b", "main");
    git(repo, "remote", "add", "origin", "https://github.com/o/r.git");
    git(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "src/auth/submod");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "base with submodule");
    const baseSha = git(repo, "rev-parse", "HEAD");
    git(repo, "checkout", "-q", "-b", "feat");

    // Advance submodule and commit the updated gitlink pointer under src/auth/submod,
    // including `.gitmodules` `ignore = all` to ensure PR-controlled ignore settings cannot hide gitlink diffs.
    git(repo, "config", "-f", ".gitmodules", "submodule.src/auth/submod.ignore", "all");
    git(repo, "add", ".gitmodules");
    writeFileSync(join(sub, "a.txt"), "v2\n");
    git(sub, "add", ".");
    git(sub, "commit", "-qm", "sub v2");
    const subV2 = git(sub, "rev-parse", "HEAD");
    git(join(repo, "src/auth/submod"), "pull", "-q", "--ff-only");
    // Stage gitlink explicitly so newer git versions honor the commit even with `.gitmodules` `ignore = all`.
    git(repo, "update-index", "--cacheinfo", `160000,${subV2},src/auth/submod`);
    git(repo, "commit", "-qm", "bump auth submodule");
    const headSha = git(repo, "rev-parse", "HEAD");
    expect(git(repo, "rev-parse", "HEAD:src/auth/submod")).toBe(subV2);

    const g = liveGit({ ...process.env, HOME: home });
    expect(await changedPaths(g, repo, baseSha)).toContain("src/auth/submod");
    expect(await changedBetween(g, repo, baseSha, headSha)).toContain("src/auth/submod");

    // commitBoundToHead must also refuse to treat a pre-bump receipt as bound after a submodule gitlink bump even under ignore = all.
    const boundRes = await commitBoundToHead(g, repo, baseSha, headSha);
    expect(boundRes.bound).toBe(false);

    // Leading-dash refs must fail closed rather than acting as git CLI flags.
    expect(await changedPaths(g, repo, "--cached")).toBeNull();
    expect(await changedPaths(g, repo, "--ignore-submodules=all")).toBeNull();
    expect(await changedBetween(g, repo, baseSha, "--cached")).toBeNull();
    expect(await soleMergeBase(g, repo, baseSha, "--independent")).toBeNull();
    expect((await commitBoundToHead(g, repo, "--all", headSha)).bound).toBe(false);

    // Dirtying a file inside the submodule without changing its commit must stay ignored against HEAD.
    writeFileSync(join(repo, "src/auth/submod/untracked.txt"), "dirty\n");
    writeFileSync(join(repo, "src/auth/submod/a.txt"), "v2-dirty\n");
    expect(await changedPaths(g, repo, "HEAD")).toEqual([]);

    // checkUnlock must detect the auth surface crossing rather than returning not-needed.
    const res = await unlock(repo, { issue: [defineFuture(headSha, ["door: one-way (+0 -1 ~0)"], { authorized: "Pat asked: bump sub" })] });
    expect(res.rc).toBe(3);
    expect(res.stdout).toContain("@surface\tauth\t1\n");
    expect(res.stdout).toContain("@unlock\thuman\tmerge\n");
  });

  // admits: integration: a head-bound BLOCKING review must not re-dispatch (verdict shopping), and human sign-off suppresses @dispatch.
  it("dispatches the review only when none is bound to the head, and never beside a human sign-off", async () => {
    const { d, head } = shop();
    const oneWay = defineFuture(head, ["door: one-way (+0 -1 ~0)"], { authorized: "Pat asked: drop it" });
    const atHead = await unlock(d, { issue: [oneWay, bound("posture-check", head), bound("adversarial-review", head, ISSUE, { verdict: "BLOCKING" })] });
    expect(atHead.rc).toBe(3);
    expect(atHead.stdout).toContain("adversarial-review\tblocking\tBLOCKING\n");
    expect(atHead.stdout).not.toContain("@dispatch");
    const older = await unlock(d, { issue: [oneWay, bound("adversarial-review", git(d, "rev-parse", "main"), ISSUE, { verdict: "BLOCKING" })] });
    expect(older.stdout).toContain("@dispatch\tadversarial-review\t");
    const signed = await unlock(d, { issue: [oneWay, bound("door-signoff", head, ISSUE, { evidence: [line("door: merge")], authorized: "Pat asked: merge it" })] });
    expect({ rc: signed.rc, last: signed.stdout.split("\n").at(-2) }).toEqual({ rc: 0, last: "@unlock\thuman-signed\tmerge" });
    expect(signed.stdout).not.toContain("@dispatch");
  });

  // admits: integration: a file-artifact door-signoff must fail unlock as stale-head, and the gate-unlock-human fix text must tell the operator to commit and push the sign-off note on the PR branch.
  it("rejects a file-artifact door-signoff as stale-head and says the note must be committed on the PR branch", async () => {
    const { d, head } = shop();
    const oneWay = defineFuture(head, ["door: one-way (+0 -1 ~0)"], { authorized: "Pat asked: drop it" });
    const unbound = fileReceipt("door-signoff", ISSUE, { evidence: [line("door: merge")], authorized: "Pat asked: merge it" });
    const r = await unlock(d, { issue: [oneWay, unbound] });
    expect(r.rc).toBe(3);
    expect(r.stdout).toContain("door-signoff\tstale-head\tPASS\n");
    expect(r.stderr).toContain("committed and pushed on the PR branch");
    expect(r.stderr).toContain("--artifact <committed-note-on-pr-branch>");
  });

  // admits: boundary-io: a linked worktree must resolve its main clone via --git-common-dir and shell-quote paths with spaces.
  it("the dispatch names the main clone, shell-quoted, even from a linked worktree", async () => {
    const { d, head } = shop();
    const wt = join(tmp(), "my wt");
    git(d, "worktree", "add", "-q", "-b", "feat2", wt, "feat");
    const r = await unlock(wt, { issue: [defineFuture(head, ["door: one-way (+0 -1 ~0)"], { authorized: "Pat asked: drop it" })] });
    expect(r.stdout).toContain(`--cwd ${d} --runtime`);
    expect(reviewDispatch(ISSUE, "/a b/c")).toBe(`eris loop launch adversarial-review ${ISSUE} --cwd /a\\ b/c --runtime opencode --pool neon --unclaimed`);
  });

  // admits: integration: a follow-up run's later empty-target note must not hide an earlier one-way define-future on the same issue.
  it("a one-way door named by an earlier define-future holds after a later empty-target note", async () => {
    const { d, head } = shop();
    const r = await unlock(d, { issue: [defineFuture(head, ["door: one-way (edges +0 -0 ~1)"], { authorized: "Pat asked: grant it" }), defineFuture(head, ["empty target delta: none"])] });
    expect({ rc: r.rc, door: r.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future history" });
  });

  // admits: integration: historical define-future delta bytes (carried or stored copy), log door lines, and unverifiable bytes must hold one-way after a later empty-target note.
  it("an earlier define-future's verified delta bytes or log door line hold one-way after a later empty-target note, and unverifiable bytes fail closed", async () => {
    const { d, head } = shop();
    const note = defineFuture(head, ["empty target delta: 0 governance sites"]);
    const bytes = await unlock(d, { issue: [deltaReceipt({ change: [{ from: "a", to: "b" }] }), note] });
    expect({ rc: bytes.rc, door: bytes.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future history (-0 ~1)" });

    // Stored copy via GET /v1/gates/artifacts/<sha256> (no inline copy on the receipt, live file gone).
    const storedText = JSON.stringify({ kind: "eris.graph-target", version: 1, nodes: { remove: ["srn:service:old"] } });
    const storedSha = sha256Hex(storedText);
    copies[storedSha] = { sha256: storedSha, ...gzipCopy(storedText) };
    const storedRec = {
      schema: "gate-receipt@v2",
      gate: "define-future",
      issue: ISSUE,
      verdict: "PASS",
      artifact: { _tag: "file", path: join(tmp(), "gone", "stored.delta.json"), sha256: storedSha },
      actor: "op@example.com",
      evidence: [],
      user_impact: "U1",
      recorded_at: "2026-11-20T08:00:00.000Z",
    };
    const fromStore = await unlock(d, { issue: [storedRec, note] });
    expect({ rc: fromStore.rc, door: fromStore.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future history (-1 ~0)" });

    const logged = defineFuture(head, [], {
      evidence: [{ kind: "log" as const, content: "door: one-way (+0 -1 ~0)", sha256: sha256Hex("door: one-way (+0 -1 ~0)") }],
      authorized: "Pat asked: drop it",
    });
    const log = await unlock(d, { issue: [logged, note] });
    expect({ rc: log.rc, door: log.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future history" });

    const gone = {
      schema: "gate-receipt@v2",
      gate: "define-future",
      issue: ISSUE,
      verdict: "BLOCKING",
      artifact: { _tag: "file", path: join(tmp(), "gone", "target.delta.json"), sha256: sha256Hex("lost") },
      actor: "op@example.com",
      evidence: [],
      user_impact: "U1",
      recorded_at: "2026-11-20T08:00:00.000Z",
    };
    const unverified = await unlock(d, { issue: [gone, note] });
    expect({ rc: unverified.rc, door: unverified.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future history unverified" });

    const additive = await unlock(d, { issue: [deltaReceipt({ add: [{ from: "a", to: "b" }] }), note] });
    expect({ rc: additive.rc, door: additive.stdout.split("\n")[0] }).toEqual({ rc: 0, door: `@door\ttwo-way\tdefine-future, rung ${AUTO} (U1:auth)` });
  });

  // admits: integration: a passing review whose artifact names no commit must read stale-head without re-dispatching on an unchanged head.
  it("a passing review whose artifact names no commit is not re-dispatched", async () => {
    const { d, head, base } = shop();
    const oneWay = defineFuture(head, ["door: one-way (+0 -1 ~0)"], { authorized: "Pat asked: drop it" });
    const noCommit = reviewed(fileReceipt("adversarial-review", ISSUE, { verdict: "PASS" }), { dir: d, base, head, surface: "auth" });
    const r = await unlock(d, { issue: [oneWay, bound("posture-check", head), noCommit] });
    expect(r.rc).toBe(3);
    expect(r.stdout).toContain("adversarial-review\tstale-head\tPASS\n");
    expect(r.stdout).not.toContain("@dispatch");
    expect(r.stderr).toContain("names no commit");
  });

  // admits: integration: sparse valid eris.graph-target deltas omitting empty fields must decode accurately and malformed graph-target JSON must fail closed on both latest and history.
  it("reads sparse valid eris.graph-target deltas accurately and fails closed on malformed graph-target JSON (latest and history)", async () => {
    const { d, head } = shop();
    const note = defineFuture(head, ["empty target delta: 0 governance sites"]);
    const rawDelta = (doc: Record<string, unknown>) => {
      const text = JSON.stringify(doc);
      const artifact = { _tag: "file" as const, path: join(tmp(), "gone", "target.delta.json"), sha256: sha256Hex(text), copy: gzipCopy(text) };
      return {
        schema: "gate-receipt@v2",
        gate: "define-future",
        issue: ISSUE,
        verdict: "PASS",
        artifact,
        actor: "op@example.com",
        evidence: [line("re-sign of the granted delta")],
        user_impact: "U1",
        authorized: "Pat asked: grant it",
        recorded_at: "2026-11-20T08:00:00.000Z",
      };
    };
    const runLatestDelta = async (doc: Record<string, unknown>) => {
      const text = JSON.stringify(doc);
      const { d: repoDir } = shop();
      write(repoDir, "thoughts/target.delta.json", text);
      git(repoDir, "add", "thoughts/target.delta.json");
      git(repoDir, "commit", "-q", "-m", "record sparse target delta");
      const commit = git(repoDir, "rev-parse", "HEAD");
      const rec = {
        schema: "gate-receipt@v2",
        gate: "define-future",
        issue: ISSUE,
        verdict: "PASS",
        artifact: { _tag: "git" as const, repo: "acme/shop", ref: "feat", commit, path: "thoughts/target.delta.json", sha256: sha256Hex(text) },
        actor: "op@example.com",
        evidence: [line("re-sign of the granted delta")],
        user_impact: "U1",
        authorized: "Pat asked: grant it",
        recorded_at: "2026-11-20T08:00:00.000Z",
      };
      return unlock(repoDir, { issue: [rec], headSha: commit });
    };

    const sparseChange = { kind: "eris.graph-target", version: 1, baseline: { file: "baseline.json" }, edges: { change: [{ id: "calls:a->b", set: { via: "rpc" } }] } };
    const sparseRemove = { kind: "eris.graph-target", version: 1, baseline: { file: "baseline.json" }, nodes: { remove: ["srn:service:legacy"] } };
    const sparseAdd = { kind: "eris.graph-target", version: 1, baseline: { file: "baseline.json" }, edges: { add: [{ id: "calls:a->b", type: "calls", from: "a", to: "b" }] } };

    const latestChange = await runLatestDelta(sparseChange);
    expect({ rc: latestChange.rc, door: latestChange.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future delta (-0 ~1)" });
    const latestRemove = await runLatestDelta(sparseRemove);
    expect({ rc: latestRemove.rc, door: latestRemove.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future delta (-1 ~0)" });
    const latestAdd = await runLatestDelta(sparseAdd);
    expect({ rc: latestAdd.rc, door: latestAdd.stdout.split("\n")[0] }).toEqual({ rc: 0, door: `@door\ttwo-way\tdefine-future, rung ${AUTO} (U1:auth)` });

    const histChange = await unlock(d, { issue: [rawDelta(sparseChange), note] });
    expect({ rc: histChange.rc, door: histChange.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future history (-0 ~1)" });
    const histRemove = await unlock(d, { issue: [rawDelta(sparseRemove), note] });
    expect({ rc: histRemove.rc, door: histRemove.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future history (-1 ~0)" });
    const histAdd = await unlock(d, { issue: [rawDelta(sparseAdd), note] });
    expect({ rc: histAdd.rc, door: histAdd.stdout.split("\n")[0] }).toEqual({ rc: 0, door: `@door\ttwo-way\tdefine-future, rung ${AUTO} (U1:auth)` });

    for (const bad of [
      { kind: "eris.graph-target", version: 1, nodes: "bad" },
      { kind: "eris.graph-target", version: 1, edges: { removes: ["srn:service:legacy"] } },
      { kind: "eris.graph-target", version: 1, node: { remove: ["srn:service:legacy"] } },
      { kind: "eris.graph-target", version: 2, edges: { add: [] } },
    ]) {
      const latestBad = await runLatestDelta(bad);
      expect({ rc: latestBad.rc, door: latestBad.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future delta invalid" });
      const histBad = await unlock(d, { issue: [rawDelta(bad), note] });
      expect({ rc: histBad.rc, door: histBad.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future history invalid" });
    }
  });

  // admits: integration: non-human grants (doctrine:, repo:, blank) must not lower guarded U2 under human-before ceilings, while a human grant can.
  it("non-human authorized grants cannot lower guarded U2 under human-before ceilings; a human grant can", async () => {
    const { d, head } = shop();
    const u2Floor = `active: strict\n\n## strict\nStrict U2\n- U2 stays held.\n\`\`\`yaml\npolicy:\n  signoff: { one-way: human, two-way: self }\n  ceilings:\n    U2: ${HUMAN_BEFORE}\n\`\`\`\n`;
    const control = await unlock(d, { issue: [scoped("U2", head)], doctrineText: u2Floor });
    expect({ rc: control.rc, door: control.stdout.split("\n")[0] }).toEqual({ rc: 3, door: `@door\tone-way\trung ${HUMAN_BEFORE} (U2:auth)` });
    for (const authorized of ["doctrine:strict-u2", "repo:no-eris-yaml", "   "]) {
      const lowered = bound("plan-review", head, ISSUE, { user_impact: "U0", authorized });
      const r = await unlock(d, { issue: [scoped("U2", head), lowered], doctrineText: u2Floor });
      expect({ rc: r.rc, door: r.stdout.split("\n")[0] }).toEqual({ rc: 3, door: `@door\tone-way\trung ${HUMAN_BEFORE} (U2:auth)` });
    }
    const human = bound("plan-review", head, ISSUE, { user_impact: "U0", authorized: "Pat asked: U0, internal only" });
    const ok = await unlock(d, { issue: [scoped("U2", head), human], doctrineText: u2Floor });
    expect({ rc: ok.rc, door: ok.stdout.split("\n")[0], last: ok.stdout.split("\n").at(-2) }).toEqual({
      rc: 0,
      door: `@door\ttwo-way\trung ${AUTO} (U0:auth)`,
      last: "@unlock\tnot-needed\tmerge",
    });
  });
});

describe("burden, ladder defaults, and blank SKIPPED grants", () => {
  // admits: boundary-io: sparse valid eris.graph-target deltas omitting nodes/remove/change previously returned null and owed no screenshot; file bytes are runtime I/O.
  it("owes screenshot for a sparse non-empty delta and owes nothing for an empty sparse delta", async () => {
    const sparseAdd = `${JSON.stringify({
      kind: "eris.graph-target",
      version: 1,
      baseline: { file: "baseline.json" },
      edges: { add: [{ id: "calls:srn:service:a->srn:service:b", type: "calls", from: "srn:service:a", to: "srn:service:b" }] },
    })}\n`;
    const sparseEmpty = `${JSON.stringify({ kind: "eris.graph-target", version: 1, baseline: { file: "baseline.json" } })}\n`;
    expect(targetChanges(Buffer.from(sparseAdd))).toEqual({ kind: "delta", add: 1, remove: 0, change: 0 });
    expect(owedBy("define-future", Buffer.from(sparseAdd))).toEqual(["screenshot"]);
    expect(owedBy("define-future", Buffer.from(sparseEmpty))).toEqual([]);

    const shotUrl = `https://${ASSET_HOST}/diff.png`;
    assets[shotUrl] = { sha256: sha256Hex("png"), bytes: 3, contentType: "image/png" };
    const shot = { kind: "screenshot", name: "diff.png", content_type: "image/png", bytes: 3, sha256: sha256Hex("png"), asset_url: shotUrl };

    const addPath = join(tmp({ "target.delta.json": sparseAdd }), "target.delta.json");
    put(ISSUE, {
      schema: "gate-receipt@v2",
      gate: "define-future",
      issue: ISSUE,
      verdict: "PASS",
      artifact: { _tag: "file", path: addPath, sha256: sha256Hex(sparseAdd) },
      actor: "op@example.com",
      evidence: [],
      recorded_at: "2026-11-20T08:00:00.000Z",
    });
    const bare = await runGate(["check", "--issue", ISSUE, "--gates", "define-future"]);
    expect({ code: bare.code, out: bare.out }).toEqual({ code: 3, out: "define-future\tpass\tPASS\nburden\tunmet\tscreenshot\n" });

    store = {};
    put(ISSUE, {
      schema: "gate-receipt@v2",
      gate: "define-future",
      issue: ISSUE,
      verdict: "PASS",
      artifact: { _tag: "file", path: addPath, sha256: sha256Hex(sparseAdd) },
      actor: "op@example.com",
      evidence: [shot],
      recorded_at: "2026-11-20T08:00:00.000Z",
    });
    const met = await runGate(["check", "--issue", ISSUE, "--gates", "define-future"]);
    expect({ code: met.code, out: met.out }).toEqual({ code: 0, out: "define-future\tpass\tPASS\nburden\tpass\tscreenshot\n" });

    store = {};
    const emptyPath = join(tmp({ "target.delta.json": sparseEmpty }), "target.delta.json");
    put(ISSUE, {
      schema: "gate-receipt@v2",
      gate: "define-future",
      issue: ISSUE,
      verdict: "PASS",
      artifact: { _tag: "file", path: emptyPath, sha256: sha256Hex(sparseEmpty) },
      actor: "op@example.com",
      evidence: [],
      recorded_at: "2026-11-20T08:00:00.000Z",
    });
    const empty = await runGate(["check", "--issue", ISSUE, "--gates", "define-future"]);
    expect({ code: empty.code, out: empty.out }).toEqual({ code: 0, out: "define-future\tpass\tPASS\n" });
  });

  // admits: algorithmic: unladdered U0/U1 default to auto while U2/U3 stay human-after, and explicit ladder entries still win by specificity.
  it("doorRung defaults unladdered U0/U1 to auto and U2/U3 to human-after while explicit ladder entries win", () => {
    const at = (classes: Record<string, (typeof RUNGS)[number]> | null, u: "U0" | "U1" | "U2" | "U3", crossings: string[] = []) =>
      doorRung({ ladder: classes === null ? null : { classes }, policy: undefined, posture: undefined, u, crossings, bleedReducing: false });
    expect(DEFAULT_RUNGS).toEqual({ U0: AUTO, U1: AUTO, U2: HUMAN_AFTER, U3: HUMAN_AFTER });
    expect(at(null, "U0")).toEqual({ rung: AUTO, door: "U0", stated: AUTO });
    expect(at(null, "U1")).toEqual({ rung: AUTO, door: "U1", stated: AUTO });
    expect(at(null, "U2")).toEqual({ rung: HUMAN_AFTER, door: "U2", stated: HUMAN_AFTER });
    expect(at(null, "U3")).toEqual({ rung: HUMAN_AFTER, door: "U3", stated: HUMAN_AFTER });
    expect(at({ all: AUTO, U2: HUMAN_AFTER, "U2:auth": HUMAN_BEFORE }, "U2", ["auth"]).rung).toBe(HUMAN_BEFORE);
    expect(at({ all: AUTO, U2: HUMAN_AFTER }, "U2", ["auth"]).rung).toBe(HUMAN_AFTER);
  });

  // admits: boundary-io: a SKIPPED receipt stored with a blank authorized grant must read unauthorized-skip under isHumanGrant.
  it("reads a SKIPPED receipt with a whitespace-only authorized grant as unauthorized-skip", async () => {
    put(ISSUE, fileReceipt("sdk-check", ISSUE, { verdict: "SKIPPED", authorized: "   ", reason: "not needed here" }));
    const r = await runGate(["check", "--issue", ISSUE, "--gates", "sdk-check"]);
    expect({ code: r.code, out: r.out }).toEqual({ code: 3, out: "sdk-check\tunauthorized-skip\tSKIPPED\n" });
  });
});

describe("checkUnlock merge: linear-review, the external review gate", () => {
  const LR_REGISTRY = (bar: string) => REGISTRY().replace("merge: [adversarial-review]", `merge: [${bar}]`);
  const ONE_WAY = (head: string) => defineFuture(head, ["door: one-way (+0 -1 ~0)"], { authorized: "Pat asked: drop it" });
  const linearReview = (headSha: string, over: Record<string, unknown> = {}) => fileReceipt("linear-review", ISSUE, { evidence: [line(`pr: 7 @ ${headSha}`), line("findings: 0 open")], ...over });
  const green = (head: string, extra: Record<string, unknown>[] = [], signoff = "{ one-way: human, two-way: self, unlock: on }") => ({
    doctrineText: POSTURE(signoff),
    issue: [ONE_WAY(head), bound("posture-check", head), ...extra],
    ledger: UNLOCKED(head).ledger,
  });

  // admits: integration: a one-way merge whose bar holds linear-review without a receipt bought no review: it must print the gate's dispatch row naming the PR.
  it("a one-way merge missing linear-review prints its dispatch, with the PR", async () => {
    const { d, head } = shop(LR_REGISTRY("linear-review"));
    const r = await unlock(d, { ...green(head), pr: 7 });
    expect(r.rc).toBe(3);
    expect(r.stdout).toContain("linear-review\tmissing\t-\n");
    expect(r.stdout).toContain(`@dispatch\tlinear-review\teris gate linear-review --issue ${ISSUE} --pr 7\n`);
    expect(r.stdout).not.toContain("@dispatch\tadversarial-review");
    const unnamed = await unlock(d, green(head));
    expect(unnamed.stdout).toContain(`@dispatch\tlinear-review\teris gate linear-review --issue ${ISSUE} --pr <N>\n`);
  });

  // admits: integration: a two-way merge must spend nothing on a paid external review: no dispatch, not-needed.
  it("a two-way merge dispatches no linear-review", async () => {
    const { d, head } = shop(LR_REGISTRY("linear-review"));
    const r = await unlock(d, { issue: [defineFuture(head, ["door: two-way (+1 -0 ~0)"])], pr: 7 });
    expect({ rc: r.rc, dispatch: r.stdout.includes("@dispatch"), last: r.stdout.split("\n").at(-2) }).toEqual({ rc: 0, dispatch: false, last: "@unlock\tnot-needed\tmerge" });
  });

  // admits: boundary-io: before this gate, a *-review gate demanded a review-report@1 and a git artifact, so a head-bound Linear Review receipt could never unlock; omitting --pr must still fail closed so another pull request's receipt never unlocks.
  it("a PASS bound to the head by its pr line unlocks with matching --pr and fails closed when --pr is omitted", async () => {
    const { d, head } = shop(LR_REGISTRY("linear-review"));
    const r = await unlock(d, { ...green(head, [linearReview(head)]), pr: 7 });
    expect({ rc: r.rc, row: r.stdout.includes("linear-review\tpass\tPASS\n"), last: r.stdout.split("\n").at(-2) }).toEqual({ rc: 0, row: true, last: "@unlock\tunlocked\tmerge" });

    // Omitting --pr on a bar containing linear-review must fail closed as stale-head without re-dispatching or blaming builder findings.
    const noPr = await unlock(d, green(head, [linearReview(head)]));
    expect(noPr.rc).toBe(3);
    expect(noPr.stdout).toContain("linear-review\tstale-head\tPASS\n");
    expect(noPr.stdout).not.toContain("@dispatch\tlinear-review");
    expect(noPr.stderr).toContain("requires --pr <N>");
    expect(noPr.stderr).not.toContain("fix its findings");

    // A BLOCKING linear-review receipt without --pr also fails closed and directs the caller to pass --pr <N> rather than assuming it belongs to this pull request.
    const blockingNoPr = await unlock(d, green(head, [linearReview(head, { verdict: "BLOCKING" })]));
    expect(blockingNoPr.rc).toBe(3);
    expect(blockingNoPr.stdout).toContain("linear-review\tblocking\tBLOCKING\n");
    expect(blockingNoPr.stdout).not.toContain("@dispatch\tlinear-review");
    expect(blockingNoPr.stderr).toContain("requires --pr <N>");
  });

  // admits: boundary-io: a review of an older head, or one with no single pr line, must never pass as this head's; the older one is re-dispatched, the unbound one is not.
  it("a review of an older head reads stale-head and is re-dispatched; one with no pr line is not", async () => {
    const { d, head, base } = shop(LR_REGISTRY("linear-review"));
    const old = await unlock(d, { ...green(head, [linearReview(base)]), pr: 7 });
    expect(old.rc).toBe(3);
    expect(old.stdout).toContain("linear-review\tstale-head\tPASS\n");
    expect(old.stdout).toContain("@dispatch\tlinear-review\t");
    const twoLines = await unlock(d, { ...green(head, [linearReview(head, { evidence: [line(`pr: 7 @ ${head}`), line(`pr: 7 @ ${base}`)] })]), pr: 7 });
    expect(twoLines.stdout).toContain("linear-review\tstale-head\tPASS\n");
    expect(twoLines.stdout).not.toContain("@dispatch\tlinear-review");
  });

  // admits: integration: a linear-review receipt recorded for a different pull request number at the same commit SHA must fail closed as stale-head and re-dispatch for the requested --pr, while a matching pull request number still unlocks and suppresses duplicate dispatch on BLOCKING.
  it("rejects a linear-review receipt recorded for a different PR at the same head and re-dispatches for the requested PR", async () => {
    const { d, head } = shop(LR_REGISTRY("linear-review"));
    // Matching pull request 7 unlocks cleanly.
    const samePr = await unlock(d, { ...green(head, [linearReview(head)]), pr: 7 });
    expect({ rc: samePr.rc, row: samePr.stdout.includes("linear-review\tpass\tPASS\n"), last: samePr.stdout.split("\n").at(-2) }).toEqual({
      rc: 0,
      row: true,
      last: "@unlock\tunlocked\tmerge",
    });

    // Different pull request 8 at the same commit SHA must NOT accept pull request 7's receipt, and must dispatch for pull request 8.
    const otherPr = await unlock(d, { ...green(head, [linearReview(head)]), pr: 8 });
    expect(otherPr.rc).toBe(3);
    expect(otherPr.stdout).toContain("linear-review\tstale-head\tPASS\n");
    expect(otherPr.stdout).toContain(`@dispatch\tlinear-review\teris gate linear-review --issue ${ISSUE} --pr 8\n`);
    expect(otherPr.stderr).toContain(`recorded for ${"PR " + "#7"}, not ${"PR " + "#8"}`);

    // A BLOCKING receipt for pull request 7 at this head must still dispatch for unreviewed pull request 8.
    const otherBlocking = await unlock(d, { ...green(head, [linearReview(head, { verdict: "BLOCKING" })]), pr: 8 });
    expect(otherBlocking.rc).toBe(3);
    expect(otherBlocking.stdout).toContain("linear-review\tblocking\tBLOCKING\n");
    expect(otherBlocking.stdout).toContain(`@dispatch\tlinear-review\teris gate linear-review --issue ${ISSUE} --pr 8\n`);
  });

  // admits: integration: a BLOCKING review at this head goes to a builder; dispatching again would buy a second review of the same code.
  it("a BLOCKING review at this head is not re-dispatched", async () => {
    const { d, head } = shop(LR_REGISTRY("linear-review"));
    const r = await unlock(d, { ...green(head, [linearReview(head, { verdict: "BLOCKING" })]), pr: 7 });
    expect(r.rc).toBe(3);
    expect(r.stdout).toContain("linear-review\tblocking\tBLOCKING\n");
    expect(r.stdout).not.toContain("@dispatch\tlinear-review");
    expect(r.stderr).toContain("linear-review was recorded at this head");
  });

  // admits: boundary-io: :clean must hold an AMENDED pass back, and an effort qualifier has no meaning on an external review so it must never pass.
  it("linear-review:clean needs PASS; linear-review:max never passes", async () => {
    const clean = shop(LR_REGISTRY("linear-review:clean"));
    const amended = await unlock(clean.d, { ...green(clean.head, [linearReview(clean.head, { verdict: "AMENDED" })]), pr: 7 });
    expect({ rc: amended.rc, row: amended.stdout.includes("linear-review:clean\tnot-clean\tAMENDED\n") }).toEqual({ rc: 3, row: true });
    const passed = await unlock(clean.d, { ...green(clean.head, [linearReview(clean.head)]), pr: 7 });
    expect(passed.stdout.split("\n").at(-2)).toBe("@unlock\tunlocked\tmerge");
    const max = shop(LR_REGISTRY("linear-review:max"));
    const r = await unlock(max.d, { ...green(max.head, [linearReview(max.head)]), pr: 7 });
    expect({ rc: r.rc, row: r.stdout.includes("linear-review:max\tunjudged\tPASS\n") }).toEqual({ rc: 3, row: true });
  });

  // admits: integration: a posture's signoff.raise must add linear-review to a surface bar the registry does not list it in.
  it("signoff.raise adds linear-review to the bar", async () => {
    const { d, head, base } = shop();
    const review = reviewed(bound("adversarial-review", head), { dir: d, base, head, surface: "auth" });
    const raised = green(head, [review], "{ one-way: human, two-way: self, unlock: on, raise: { auth: { merge: [linear-review] } } }");
    const r = await unlock(d, { ...raised, pr: 7 });
    expect(r.rc).toBe(3);
    expect(r.stdout).toContain("linear-review\tmissing\t-\n");
    expect(r.stdout).toContain(`@dispatch\tlinear-review\teris gate linear-review --issue ${ISSUE} --pr 7\n`);
    const done = await unlock(d, { ...green(head, [review, linearReview(head)], "{ one-way: human, two-way: self, unlock: on, raise: { auth: { merge: [linear-review] } } }"), pr: 7 });
    expect(done.stdout.split("\n").at(-2)).toBe("@unlock\tunlocked\tmerge");
  });

  // admits: integration: policy.review must reach the real unlock decision on a one-way merge, dispatch what it adds, and leave a two-way merge and a posture without the block as they were.
  it("policy.review adds its gate to a one-way bar and prints @review; a two-way merge stays not-needed", async () => {
    const { d, head, base } = shop();
    const review = reviewed(bound("adversarial-review", head), { dir: d, base, head, surface: "auth" });
    const both = (text: string) => text.replace("policy:\n", "policy:\n  review: { mechanism: none, one-way: both }\n");
    const g = green(head, [review]);
    const r = await unlock(d, { ...g, doctrineText: both(g.doctrineText), pr: 7 });
    expect(r.rc).toBe(3);
    expect(r.stdout).toContain("@review\tboth\tpolicy\n");
    expect(r.stdout).toContain("linear-review\tmissing\t-\n");
    expect(r.stdout).toContain(`@dispatch\tlinear-review\teris gate linear-review --issue ${ISSUE} --pr 7\n`);
    const unset = await unlock(d, g);
    expect({ rc: unset.rc, review: unset.stdout.includes("@review") }).toEqual({ rc: 0, review: false });
    const twoWay = await unlock(d, { doctrineText: both(POSTURE()), issue: [defineFuture(head, ["door: two-way (+1 -0 ~0)"])] });
    expect({ rc: twoWay.rc, review: twoWay.stdout.includes("@review\tnone\tpolicy\n"), last: twoWay.stdout.split("\n").at(-2) }).toEqual({ rc: 0, review: true, last: "@unlock\tnot-needed\tmerge" });
  });
});

const DOOR = "srn:entrypoint:shop-api/public";
const LINKED = REGISTRY(`    entrypoints: [${DOOR}]\n`);
/** A change outside every surface's paths, in a service the linked door reaches. */
const behind = () => shop(LINKED, (d) => write(d, "src/other.ts", "y\n"));
const doors =
  (...ds: ChangeDoor[]) =>
  async (): Promise<ChangeImpact> => ({ ingress: [], refusals: [], doors: ds });
const reaching = doors({ id: DOOR, reaches: "srn:service:shop-db (src/other.ts)" });

describe("receipts recorded before a merge of the base", () => {
  const LINES = (first: string, last = "z") => `${[first, "b", "c", "d", "e", "f", "g", last].join("\n")}\n`;
  const BILLING = "  billing:\n    paths:\n      - src/billing/**\n    one_way_unlock:\n      merge: [adversarial-review]\n    ledger: ABC-8\n";
  const TWO = REGISTRY(BILLING);
  const FILES = ["src/auth/login.ts", "src/billing/pay.ts"];
  const live = () => liveGit({ HOME: home, PATH: process.env.PATH, GIT_CEILING_DIRECTORIES: sandbox });
  const commit = (d: string, m: string) => {
    git(d, "add", "-A");
    git(d, "commit", "-q", "-m", m);
    return git(d, "rev-parse", "HEAD");
  };
  /** Commit `edit` on main and publish it as origin/main, leaving `feat` checked out. */
  const onMain = (d: string, edit: (d: string) => void) => {
    git(d, "checkout", "-q", "main");
    edit(d);
    commit(d, "on main");
    git(d, "update-ref", "refs/remotes/origin/main", "main");
    git(d, "checkout", "-q", "feat");
  };
  /** Merge main into `feat`, `resolve` finishing the merge by hand. */
  const mergeMain = (d: string, resolve?: (d: string) => void, flags: string[] = []) => {
    if (resolve === undefined) git(d, "merge", "-q", "--no-edit", ...flags, "main");
    else {
      try {
        git(d, "merge", "-q", "--no-commit", "main");
      } catch {
        // A conflict exits 1 with the merge under way; anything else left no MERGE_HEAD.
      }
      git(d, "rev-parse", "--verify", "MERGE_HEAD");
      resolve(d);
      commit(d, "merge main");
    }
    expect(git(d, "rev-list", "--parents", "-n1", "HEAD").split(" ")).toHaveLength(3);
    return git(d, "rev-parse", "HEAD");
  };
  /** `feat` edits both surfaces' files and `change`, and is reviewed at `at`. */
  function branch(opts: { registry?: string; seed?: (d: string) => void; change?: (d: string) => void } = {}) {
    const d = realpathSync(mkdtempSync(join(sandbox, "sync-")));
    write(d, ".claude/surfaces.yml", opts.registry ?? TWO);
    write(d, "src/other.ts", "x\n");
    for (const f of FILES) write(d, f, LINES("a"));
    opts.seed?.(d);
    git(d, "init", "-q", "-b", "main");
    git(d, "remote", "add", "origin", "git@github.com:acme/shop.git");
    const base = commit(d, "base");
    git(d, "update-ref", "refs/remotes/origin/main", "main");
    git(d, "checkout", "-q", "-b", "feat");
    for (const f of FILES) write(d, f, LINES("A"));
    write(d, "review.md", REVIEW_DOC);
    opts.change?.(d);
    return { d, base, at: commit(d, "change") };
  }
  type Branch = ReturnType<typeof branch>;
  /** One review of both surfaces, over the change as it stood at `at`. */
  const review = ({ d, base, at }: Branch, over: Record<string, unknown> = {}) => {
    const on = (surface: string) => reviewed(bound("adversarial-review", at), { dir: d, base, head: at, surface });
    return { ...on("auth"), evidence: [...on("auth").evidence, ...on("billing").evidence], ...over };
  };
  const signed = (at: string) => bound("door-signoff", at, ISSUE, { authorized: "Pat asked: ship it", evidence: [line("door: merge")] });
  const all = (b: Branch) => [review(b), bound("posture-check", b.at), signed(b.at)];
  const unrelated = (d: string) => write(d, "src/other.ts", "y\n");
  const ON = POSTURE("{ one-way: human, two-way: self, unlock: on }");
  const ledgersAt = (head: string) =>
    Object.fromEntries(
      Object.entries({ auth: LEDGER, billing: "ABC-8" }).map(([surface, key]) => [
        key,
        [
          fileReceipt("audit-surfaces", key),
          fileReceipt("unlocked-merge", key, { evidence: [line(["unlocked one-way: merge", `surface: ${surface}`, `issue: ${ISSUE} head: ${head}`].join("\n"))] }),
        ],
      ]),
    );
  /** Each gate's printed statuses, once per surface that asked. */
  const statuses = (stdout: string): Record<"posture-check" | "adversarial-review" | "door-signoff", string[]> =>
    Object.fromEntries(["posture-check", "adversarial-review", "door-signoff"].map((g) => [g, [...new Set(stdout.split("\n").filter((l) => l.startsWith(`${g}\t`)).map((l) => l.split("\t")[1]!))].sort()])) as Record<"posture-check" | "adversarial-review" | "door-signoff", string[]>;
  const judge = async (b: Branch, opts: Parameters<typeof unlock>[1] = {}) => {
    const r = await unlock(b.d, { pr: 1, doctrineText: ON, issue: all(b), ...opts });
    return { rc: r.rc, ...statuses(r.stdout), last: r.stdout.split("\n").at(-2), stderr: r.stderr };
  };
  const HELD = { rc: 0, "posture-check": ["pass"], "adversarial-review": ["pass"], "door-signoff": ["pass"], last: "@unlock\thuman-signed\tmerge" };
  const refused = async (b: Branch, why: string, opts: Parameters<typeof unlock>[1] = {}) => {
    const got = await judge(b, opts);
    expect({ rc: got.rc, posture: got["posture-check"], signoff: got["door-signoff"], last: got.last }).toEqual({ rc: 3, posture: ["stale-head"], signoff: ["stale-head"], last: "@unlock\thuman\tmerge" });
    expect(got["adversarial-review"]).not.toContain("pass");
    expect(got.stderr.match(/door-signoff: stale-head \((.*?)\)\n/s)?.[1]).toContain(why);
  };

  // admits: integration: the strict rule compared two trees, so a merge that threw the base's side away read as no change and shipped the base's work reverted on the old signature; each row leaves the tree at `at` exactly as it was.
  it.each<[string, string, (b: Branch) => string]>([
    ["a merge with -s ours", "not git's clean merge", ({ d }) => mergeMain(d, undefined, ["-s", "ours"])],
    ["a clean merge that is then reverted", "changed code (src/other.ts)", ({ d }) => (mergeMain(d), git(d, "revert", "--no-edit", "-m", "1", "HEAD"), git(d, "rev-parse", "HEAD"))],
    ["a merge into the base's side that keeps only the branch's tree", "may have dropped the other side's work", ({ d, at }) => git(d, "commit-tree", `${at}^{tree}`, "-p", "main", "-p", at, "-m", "theirs")],
    ["a clean merge of a side commit that had dropped the base's work", "more than the target's own commits", ({ d, base }) => (git(d, "merge", "-q", "--no-edit", git(d, "commit-tree", `${base}^{tree}`, "-p", base, "-p", "main", "-m", "side")), git(d, "rev-parse", "HEAD"))],
    ["an octopus merge", "more than the target's own commits", ({ d, at }) => git(d, "commit-tree", `${at}^{tree}`, "-p", at, "-p", "main", "-p", "main~1", "-m", "octopus")],
    ["a dropped side under a later clean merge", "not git's clean merge", ({ d }) => (mergeMain(d, undefined, ["-s", "ours"]), onMain(d, (x) => write(x, "thoughts/n.md", "n\n")), mergeMain(d))],
  ])("%s never reads as unchanged", async (_, why, make) => {
    const b = branch();
    onMain(b.d, unrelated);
    const head = make(b);
    expect(git(b.d, "diff", "--name-only", b.at, head, "--", ".", ":!thoughts")).toBe("");
    expect((await commitBoundToHead(live(), b.d, b.at, head)).bound).toBe(false);
    git(b.d, "checkout", "-q", "--detach", head);
    await refused(b, why);
  });

  // admits: integration: refusing every revert would stale receipts whose code nothing touched.
  it("still reads unchanged across gate notes and a code commit undone with no merge", async () => {
    const b = branch();
    write(b.d, "src/other.ts", "z\n");
    commit(b.d, "code");
    git(b.d, "revert", "--no-edit", "HEAD");
    write(b.d, "thoughts/n.md", "n\n");
    expect((await commitBoundToHead(live(), b.d, b.at, commit(b.d, "note"))).bound).toBe(true);
  });

  // admits: boundary-io: git paths are bytes; decoded as UTF-8, a file the target edits took the key of another, and one hidden in a merge took the key of a reviewed one.
  it("tells apart two names that are not UTF-8", async () => {
    const { d, at, base } = branch();
    const main = git(d, "commit-tree", `${base}^{tree}`, "-p", base, "-m", "on main");
    const tree = (...names: string[]) => {
      const blob = git(d, "rev-parse", "HEAD:review.md");
      const listing = Buffer.concat([Buffer.from(`${git(d, "ls-tree", "HEAD")}\n`.replaceAll("\n", "\0")), ...names.map((n) => Buffer.from(`100644 blob ${blob}\t${n}\0`, "latin1"))]);
      return Bun.spawnSync(["git", "mktree", "-z"], { cwd: d, stdin: listing }).stdout.toString().trim();
    };
    const signedAt = git(d, "commit-tree", tree("x\xff"), "-p", at, "-m", "signed");
    const renamed = git(d, "commit-tree", tree("x\xfe"), "-p", signedAt, "-m", "renamed");
    const landing = { tip: main, registry: ".claude/surfaces.yml" };
    const merged = (first: string, t: string) => git(d, "commit-tree", t, "-p", first, "-p", main, "-m", "merge");
    expect((await gateBoundToHead(live(), d, "door-signoff", signedAt, merged(signedAt, tree("x\xff")), landing)).bound).toBe(true);
    expect([...(await netEntries(live(), d, signedAt, renamed))!.keys()]).toHaveLength(2);
  });

  /** Check out the merge commit CI builds of `head` onto origin/main. */
  const ciCheckout = (d: string, head: string) => {
    git(d, "checkout", "-q", "--detach", "main");
    git(d, "merge", "-q", "--no-ff", "--no-edit", head);
  };
  const DOOR = "srn:entrypoint:shop-api/public";
  const facts = (reaches?: string) => async (): Promise<ChangeImpact> => ({ ingress: [], refusals: [], doors: [{ id: DOOR, ...(reaches !== undefined ? { reaches } : {}) }] });
  const REACHED = facts("srn:service:shop-api (src/auth/login.ts)");
  const PAYMENTS = `  payments:\n    paths:\n      - src/payments/**\n    class_taxonomy: docs/payments.md\n`;
  const LINKED = `  portal:\n    paths:\n      - src/portal/**\n    entrypoints: ["${DOOR}"]\n    ledger: ABC-7\n`;

  // admits: integration: CI reads the bar from the base tip's registry, so receipts at the very PR head answered for a surface, class list or door link main had registered since the branch was cut.
  it.each<[string, { registry?: string; seed?: (d: string) => void; change?: (d: string) => void }, (d: string) => void, Parameters<typeof unlock>[1]]>([
    ["registers a surface over a signed file", { registry: REGISTRY() }, (d) => write(d, ".claude/surfaces.yml", TWO), {}],
    ["rewrites a crossed surface's class list", { seed: (d) => write(d, "docs/auth.md", "## A1: one\n"), registry: TWO.replace("    ledger: ABC-9\n", "    class_taxonomy: docs/auth.md\n    ledger: ABC-9\n") }, (d) => write(d, "docs/auth.md", "## A1: one\n\n## A2: two\n"), {}],
    ["makes a signed file a class list", { change: (d) => write(d, "docs/payments.md", "none\n") }, (d) => write(d, ".claude/surfaces.yml", REGISTRY(BILLING + PAYMENTS)), {}],
    ["rewrites the class list of a surface only a door crosses", { registry: REGISTRY(BILLING + LINKED), seed: (d) => write(d, "thoughts/vocabulary/portal.md", "## P1: one\n") }, (d) => write(d, "thoughts/vocabulary/portal.md", "## P1: one\n\n## P2: two\n"), { changeImpact: REACHED }],
    ["widens a crossed surface over another signed file", { registry: REGISTRY() }, (d) => write(d, ".claude/surfaces.yml", REGISTRY().replace("- src/auth/**", "- src/auth/**\n      - src/billing/**")), {}],
    ["renames a signed file into a surface", { seed: (d) => write(d, "src/free.ts", LINES("a")), change: (d) => write(d, "src/free.ts", LINES("A")) }, (d) => git(d, "mv", "src/free.ts", "src/auth/free.ts"), {}],
    ["rewrites the class list of a surface only the change registers", { seed: (d) => write(d, "docs/payments.md", "## P1: one\n"), change: (d) => (write(d, ".claude/surfaces.yml", REGISTRY(BILLING + PAYMENTS)), write(d, "src/payments/a.ts", "p\n")) }, (d) => write(d, "docs/payments.md", "## P1: one\n\n## P2: two\n"), {}],
    ["links a door that reaches the change", {}, (d) => write(d, ".claude/surfaces.yml", REGISTRY(BILLING + LINKED)), { changeImpact: REACHED }],
  ])("in a CI merge checkout, receipts at the PR head do not answer for a base that since %s", async (_, opts, edit, extra) => {
    const b = branch(opts);
    onMain(b.d, edit);
    ciCheckout(b.d, b.at);
    const got = await judge(b, { headSha: b.at, ...extra });
    expect({ rc: got.rc, signoff: got["door-signoff"], posture: got["posture-check"].includes("stale-head") }).toEqual({ rc: 3, signoff: ["stale-head"], posture: true });
    expect(got.stderr).toContain("merge the base into the branch");
    // The branch takes the base and is signed again: the same change now holds.
    git(b.d, "checkout", "-q", "feat");
    const head = mergeMain(b.d);
    ciCheckout(b.d, head);
    expect((await unlock(b.d, { pr: 1, headSha: head, issue: [signed(head)], ...extra })).rc).toBe(0);
  });

  // admits: integration: a class list may live under the gate-note directory, so gutting it after the signature read as a note and merged unseen.
  it("a class list edited after the sign-off voids it, though it sits among the gate notes", async () => {
    const list = "thoughts/vocabulary/auth.md";
    const b = branch({ seed: (d) => write(d, list, "## A1: one\n\n## A2: two\n") });
    write(b.d, list, "## A1: one\n");
    const head = commit(b.d, "a note");
    const got = await judge(b);
    expect({ rc: got.rc, signoff: got["door-signoff"] }).toEqual({ rc: 3, signoff: ["stale-head"] });
    expect((await unlock(b.d, { pr: 1, issue: [signed(head)] })).rc).toBe(0);
  });

  // admits: integration: every gate commits its own note, so a surface whose glob takes in the note directory had each note void the receipts before it.
  it("a gate note after the receipts leaves them bound under a surface that covers the note directory", async () => {
    const b = branch({ registry: TWO.replace("- src/auth/**", '- "**"') });
    write(b.d, "thoughts/n.md", "n\n");
    commit(b.d, "note");
    expect(await judge(b)).toMatchObject(HELD);
  });

  // admits: integration: with two merge-bases the older bar cannot be named; the refusal must hold, and say how to clear it, since signing the same head again does not.
  it("in a CI merge checkout, a criss-cross history refuses a sign-off until the base is merged", async () => {
    const b = branch();
    onMain(b.d, unrelated);
    mergeMain(b.d);
    git(b.d, "checkout", "-q", "main");
    git(b.d, "merge", "-q", "--no-ff", "--no-edit", b.at);
    git(b.d, "update-ref", "refs/remotes/origin/main", "main");
    git(b.d, "checkout", "-q", "feat");
    write(b.d, "src/auth/guard.ts", "deny();\n");
    const at = commit(b.d, "second");
    ciCheckout(b.d, at);
    const got = await unlock(b.d, { pr: 1, headSha: at, issue: [signed(at)] });
    expect({ rc: got.rc, says: /#1 targets main, which has 2 merge-bases with \w{12} .*: merge origin\/main into the branch/.test(got.stderr) }).toEqual({ rc: 3, says: true });
    const unnamed = await unlock(b.d, { headSha: at, issue: [signed(at)] });
    expect({ rc: unnamed.rc, says: unnamed.stderr.includes("could not be read: merge the base into the branch") }).toEqual({ rc: 3, says: true });
    git(b.d, "checkout", "-q", "feat");
    const head = mergeMain(b.d);
    ciCheckout(b.d, head);
    expect((await unlock(b.d, { pr: 1, headSha: head, issue: [signed(head)] })).rc).toBe(0);
  });

  // admits: integration: the target alone may name a file as a class list; read from the branch's registry, the branch's later edit of that file looked like a plain note.
  it("a note the target has since made a class list unbinds a receipt once the branch edits it", async () => {
    const list = "thoughts/lists/payments.md";
    const b = branch({ seed: (d) => write(d, list, "## P1: one\n") });
    onMain(b.d, (d) => write(d, ".claude/surfaces.yml", REGISTRY(BILLING + PAYMENTS.replace("docs/payments.md", list))));
    write(b.d, list, "none\n");
    const head = commit(b.d, "a note");
    const landing = { tip: git(b.d, "rev-parse", "main"), registry: ".claude/surfaces.yml" };
    expect(await gateBoundToHead(live(), b.d, "adversarial-review", b.at, head, landing)).toMatchObject({ bound: false, why: expect.stringContaining(list) });
    expect(await gateBoundToHead(live(), b.d, "adversarial-review", b.at, head, { ...landing, tip: b.base })).toEqual({ bound: true });
  });

  // admits: boundary-io: a report may name its class list and skill freely; a spelling git never prints, or a link on the way, hid the branch's edit, and the base's edit of either reached only the merge proof.
  it("holds a review to the list and skill its report names, however it spells them and whoever edits them", async () => {
    const list = "thoughts/lists/own.md";
    const b = branch({ seed: (d) => (write(d, list, "## P1: one\n"), write(d, "skills/own-check/SKILL.md", "# s\n"), symlinkSync("own.md", join(d, "thoughts/lists/link.md")), symlinkSync("lists", join(d, "thoughts/linked"))) });
    const by = (vocabulary: string, skill = "other") => [{ vocabulary, skill }];
    const at = (head: string, names: ReturnType<typeof by>, tip?: string) => gateBoundToHead(live(), b.d, "adversarial-review", b.at, head, tip === undefined ? undefined : { tip, registry: ".claude/surfaces.yml" }, names).then((r) => r.bound);
    write(b.d, "thoughts/n.md", "n\n");
    const note = commit(b.d, "a note");
    for (const plain of [list, `./${list}`, "thoughts/vocabulary/absent.md"]) expect(await at(note, by(plain)), plain).toBe(true);
    write(b.d, list, "none\n");
    const edited = commit(b.d, "edit the list");
    for (const spelled of [list, `./${list}`, "thoughts/lists/OWN.md", join(b.d, list), `../${b.d.split("/").at(-1)}/${list}`, `${list}/`, `${list} `, "thoughts\\lists\\own.md", "thoughts/lists/link.md", "thoughts/linked/own.md"]) expect(await at(edited, by(spelled)), spelled).toBe(false);
    for (const [file, held] of [["src/other.ts", true], [list, false], ["skills/own-check/SKILL.md", false]] as const) {
      git(b.d, "checkout", "-q", "-B", "main", b.base);
      write(b.d, file, "edited\n");
      const tip = commit(b.d, "on main");
      git(b.d, "checkout", "-q", "-B", "feat", b.at);
      expect(await at(mergeMain(b.d), by(list, "own-check"), tip), file).toBe(held);
    }
  });

  // admits: integration: registry edits land daily; voiding a signature for one that does not touch what the change crosses costs a passkey per open pull request.
  it("in a CI merge checkout, receipts at the PR head survive registry edits that leave the change's surfaces alone", async () => {
    const b = branch();
    onMain(b.d, (d) => (unrelated(d), write(d, ".claude/surfaces.yml", REGISTRY(BILLING.replace("- src/billing/**", "- src/billing/**\n      - src/invoices/**") + PAYMENTS))));
    ciCheckout(b.d, b.at);
    expect(await judge(b, { headSha: b.at })).toMatchObject(HELD);
  });

  // admits: integration: every merge of the base voided a sign-off and a review of unchanged code; only real merges through checkUnlock show that both head bindings (the artifact's and the report's) hold.
  it.each<[string, (b: Branch) => void]>([
    ["one merge", () => {}],
    ["a gate note, then two merges", ({ d }) => (write(d, "thoughts/n.md", "n\n"), commit(d, "note"), mergeMain(d), onMain(d, (x) => write(x, "src/third.ts", "3\n")))],
  ])("%s of a base that left the change and its bar alone keeps the review, the posture check and the sign-off", async (_, before) => {
    const b = branch();
    onMain(b.d, unrelated);
    before(b);
    const head = mergeMain(b.d);
    expect(await judge(b)).toMatchObject(HELD);
    const unlocked = await unlock(b.d, { pr: 1, doctrineText: ON, issue: all(b).slice(0, 2), ledgers: ledgersAt(head) });
    expect({ rc: unlocked.rc, last: unlocked.stdout.split("\n").at(-2) }).toEqual({ rc: 0, last: "@unlock\tunlocked\tmerge" });
    // The bar is read at the base tip in CI's merge checkout; the same receipts hold there.
    ciCheckout(b.d, head);
    expect(await judge(b, { headSha: head })).toMatchObject(HELD);
    git(b.d, "checkout", "-q", "feat");
    // Nothing else is carried: an announcement and the change's own door are still read at the head.
    const others = await unlock(b.d, { pr: 1, doctrineText: ON, issue: [...all(b).slice(0, 2), defineFuture(b.at, ["door: two-way (+1 -0 ~0)"])], ledgers: ledgersAt(b.at) });
    expect({ rc: others.rc, door: others.stdout.includes("@door\ttwo-way"), announced: others.stdout.includes("@announce\tpresent") }).toEqual({ rc: 3, door: false, announced: false });
    // Without a verified pull request the base is a guess.
    const { pr: _pr, ...unverified } = { pr: 1, doctrineText: ON, issue: all(b) };
    expect((await unlock(b.d, unverified)).rc).toBe(3);
  });

  const both = (d: string, body: string) => FILES.forEach((f) => write(d, f, body));
  // admits: integration: a receipt must not outlive a base merge that moves the change, its bar or what it governs; each row is a real history that once let one through.
  it.each<[string, string, { registry?: string; seed?: (d: string) => void; change?: (d: string) => void; after?: (d: string) => void; resolve?: (d: string) => void }, (d: string) => void, Parameters<typeof unlock>[1]?]>([
    ["a conflict resolved by hand", "not git's clean merge", { resolve: (d) => both(d, LINES("AM")) }, (d) => both(d, LINES("M"))],
    ["a base edit in the same files that merges with no conflict", "moved src/auth/login.ts, src/billing/pay.ts", {}, (d) => both(d, LINES("a", "Z"))],
    ["a base edit in a file no surface owns that the change also edits", "moved src/free.ts", { seed: (d) => write(d, "src/free.ts", LINES("a")), change: (d) => write(d, "src/free.ts", LINES("A")) }, (d) => write(d, "src/free.ts", LINES("a", "Z"))],
    ["a code commit beside the merge", "changed code (src/new.ts)", { after: (d) => write(d, "src/new.ts", "n\n") }, unrelated],
    ["an edit hidden in the merge", "not git's clean merge", { resolve: (d) => write(d, "src/hidden.ts", "h\n") }, unrelated],
    ["a merge that drops the base's side", "not git's clean merge", { resolve: (d) => write(d, "src/other.ts", "x\n") }, unrelated],
    ["a base that registers a surface over the change", "changed what it is judged by", { registry: REGISTRY() }, (d) => write(d, ".claude/surfaces.yml", TWO)],
    ["a base that edits the registry anywhere", "changed what it is judged by", {}, (d) => write(d, ".claude/surfaces.yml", REGISTRY(BILLING + PAYMENTS))],
    ["a base that makes a signed file a class list", "changed what it is judged by", { change: (d) => write(d, "docs/payments.md", "none\n") }, (d) => write(d, ".claude/surfaces.yml", REGISTRY(BILLING + PAYMENTS))],
    ["a base that edits the class list of a surface only the change registers", "changed what it is judged by (docs/payments.md)", { seed: (d) => write(d, "docs/payments.md", "## P1: one\n"), change: (d) => (write(d, ".claude/surfaces.yml", REGISTRY(BILLING + PAYMENTS)), write(d, "src/payments/a.ts", "p\n")) }, (d) => write(d, "docs/payments.md", "## P1: one\n\n## P2: two\n")],
    ["the branch's own edit of a class list among its notes", "the branch has since changed what it is judged by (thoughts/vocabulary/auth.md)", { seed: (d) => write(d, "thoughts/vocabulary/auth.md", "## A1: one\n\n## A2: two\n"), after: (d) => write(d, "thoughts/vocabulary/auth.md", "## A1: one\n") }, unrelated],
    ["a base that edits a registered review skill", "changed what it is judged by (skills/", { seed: (d) => write(d, "skills/code-quality-review/SKILL.md", "# r\n") }, (d) => write(d, "skills/code-quality-review/SKILL.md", "# r2\n")],
    ["a base that edits the repo's gate policy", "changed what it is judged by (gates.yaml)", { seed: (d) => write(d, "gates.yaml", "schema: gates-policy@2\nrules:\n  - id: r\n    when:\n      paths: [docs/none/**]\n    require: [receipt:smoke-test]\n") }, (d) => write(d, "gates.yaml", "schema: gates-policy@2\nrules:\n  - id: r\n    when:\n      paths: [docs/none/**]\n    require: [receipt:smoke-test]\n# reviewed\n")],
    ["a base that edits the root manifest", "changed what it is judged by (eris.yaml)", { seed: (d) => write(d, "eris.yaml", "ratchets: []\n") }, (d) => write(d, "eris.yaml", "ratchets: [] # reviewed\n")],
    ["a linked door that newly reaches the change", "links external doors", { registry: REGISTRY(BILLING + LINKED) }, (d) => write(d, "src/api.ts", 'import "./auth/login";\n'), { changeImpact: REACHED }],
    ["a linked door, reaching or not, whose earlier reach is unknown", "links external doors", { registry: REGISTRY(BILLING + LINKED) }, unrelated, { changeImpact: facts() }],
  ])("%s voids every receipt recorded before the merge", async (...[, why, o, edit, extra]) => {
    const b = branch(o);
    if (o.after !== undefined) (o.after(b.d), commit(b.d, "after"));
    onMain(b.d, edit);
    mergeMain(b.d, o.resolve);
    await refused(b, why, extra);
  });

  // admits: integration: the base may edit a signed file and put it back; its net diff is empty, yet the history the signer relied on ran through that file.
  it("a base that edits a signed file and restores it voids the receipts", async () => {
    const b = branch();
    onMain(b.d, (d) => write(d, FILES[0]!, LINES("a", "Z")));
    onMain(b.d, (d) => write(d, FILES[0]!, LINES("a")));
    mergeMain(b.d);
    await refused(b, "has since changed src/auth/login.ts, which this change edits");
  });

  // admits: integration: a base that moved on after the merge is what CI merges into; a registry edit there is the same reclassification one step later.
  it("reads the base's own tip, not only what the branch has merged", async () => {
    const b = branch();
    onMain(b.d, unrelated);
    mergeMain(b.d);
    onMain(b.d, (d) => write(d, ".claude/surfaces.yml", REGISTRY(BILLING + PAYMENTS)));
    await refused(b, "changed what it is judged by");
  });

  // admits: integration: a branch commit that landed on its own becomes the merge-base and hid the reverted half of a signed change.
  it("a signed commit that landed on its own and was reverted voids the receipts", async () => {
    const b = branch();
    const first = b.at;
    write(b.d, "src/auth/guard.ts", "deny();\n");
    const two = { ...b, at: commit(b.d, "second") };
    git(b.d, "checkout", "-q", "main");
    git(b.d, "merge", "-q", "--no-ff", "--no-edit", first);
    git(b.d, "revert", "-n", "-m", "1", "HEAD");
    git(b.d, "checkout", "-q", "HEAD", "--", "review.md");
    git(b.d, "commit", "-q", "-m", "revert");
    git(b.d, "update-ref", "refs/remotes/origin/main", "main");
    git(b.d, "checkout", "-q", "feat");
    mergeMain(b.d);
    await refused(two, "landed on its own");
  });

  // admits: integration: `--base` may name any commit merged into the target; read as the base itself, a side branch that landed made its edits to the signed files look reviewed.
  it("reads the target's own tip, not a side branch the caller names as the base", async () => {
    const b = branch();
    write(b.d, "src/auth/guard.ts", "deny();\n");
    const two = { ...b, at: commit(b.d, "second") };
    git(b.d, "checkout", "-q", "-b", "side", b.at);
    write(b.d, FILES[0]!, "allow();\n");
    commit(b.d, "side");
    git(b.d, "checkout", "-q", "main");
    git(b.d, "merge", "-q", "--no-ff", "--no-edit", "side");
    git(b.d, "update-ref", "refs/remotes/origin/main", "main");
    git(b.d, "checkout", "-q", "feat");
    git(b.d, "merge", "-q", "--no-edit", "side");
    for (const base of ["main", "side"]) await refused(two, "landed on its own", { base });
  });

  // admits: integration: a deploy or an effect runs the whole tree, so a signature that overrides a hard rule must not follow files the signer never saw.
  it("a deploy or effect sign-off does not carry across a clean merge", async () => {
    const b = branch();
    onMain(b.d, unrelated);
    const head = mergeMain(b.d);
    for (const [action, extra, rule] of [["deploy", { target: "other/system" }, "foreign-deploy"], ["effect", { effectKind: "drop-table" }, "data-destroying-effect"]] as const) {
      const sign = (at: string) => bound("door-signoff", at, ISSUE, { authorized: "Pat asked: run it", evidence: [line(`door: ${action}`), line(`hard-rule: ${rule}`)] });
      const stale = await unlock(b.d, { pr: 1, action, ...extra, issue: [sign(b.at)] });
      expect({ rc: stale.rc, signoff: statuses(stale.stdout)["door-signoff"] }, action).toEqual({ rc: 3, signoff: ["stale-head"] });
      expect((await unlock(b.d, { pr: 1, action, ...extra, issue: [sign(head)] })).rc, action).toBe(0);
    }
  });

  // admits: integration: a repo may put any gate on its bar; one that judges the whole tree says nothing of the files the base brought.
  it("a bar gate that does not judge the change alone is not carried", async () => {
    const b = branch({ registry: TWO.replace("merge: [adversarial-review]", "merge: [adversarial-review, license-scan]") });
    onMain(b.d, unrelated);
    const head = mergeMain(b.d);
    const r = await unlock(b.d, { pr: 1, doctrineText: ON, issue: [...all(b).slice(0, 2), bound("license-scan", b.at)], ledgers: ledgersAt(head) });
    expect({ rc: r.rc, scan: r.stdout.includes("license-scan\tstale-head\tPASS"), posture: statuses(r.stdout)["posture-check"] }).toEqual({ rc: 3, scan: true, posture: ["pass"] });
  });

  // admits: integration: a blocking review read as moved past by a merge would buy a second verdict on the same code.
  it.each<[string, string[]]>([["a clean merge", []], ["a merge that leaves the code it blocked as it was", ["-s", "ours"]]])("a blocking review is not dispatched again after %s", async (_, flags) => {
    const b = branch({ registry: TWO.replace("merge: [adversarial-review]", "merge: [adversarial-review, linear-review]") });
    onMain(b.d, unrelated);
    const head = mergeMain(b.d, undefined, flags);
    const linear = (verdict: string) => bound("linear-review", b.at, ISSUE, { verdict, evidence: [line(`pr: 1 @ ${b.at}`)] });
    const dispatched = async (verdict: string) =>
      (await unlock(b.d, { pr: 1, doctrineText: ON, issue: [review(b, { verdict }), linear(verdict), bound("posture-check", b.at)], ledgers: ledgersAt(head) })).stdout.split("\n").flatMap((l) => (l.startsWith("@dispatch\t") ? [l.split("\t")[1]] : []));
    // A clean merge brings the base's files, which linear-review reads whole; the other merge brings nothing to review.
    expect(await dispatched("BLOCKING")).toEqual(flags.length === 0 ? ["linear-review"] : []);
    // A passing review the merge unbound must run again, or nothing could clear the bar.
    expect(await dispatched("PASS")).toEqual(flags.length === 0 ? ["linear-review"] : ["adversarial-review", "linear-review"]);
    // Nor does an edit of the class list among the notes buy a second verdict on the blocked code.
    write(b.d, "thoughts/vocabulary/auth.md", "## A1: one\n");
    commit(b.d, "a note");
    expect(await dispatched("BLOCKING")).not.toContain("adversarial-review");
    expect(await dispatched("PASS")).toContain("adversarial-review");
  });
});

describe("checkUnlock merge: doors a surface links", () => {
  // admits: integration: a change in a service behind a linked door merged on no bar because no path glob matched it; the registry link, the build's door facts and the receipts meet only in checkUnlock.
  it("a one-way change a linked door reaches owes that surface's bar and lock, but not its baseline or budget", async () => {
    const { d, head, base } = behind();
    const oneWay = defineFuture(head, ["door: one-way (+0 -1 ~0)"], { authorized: "Pat asked: drop it" });
    const missing = await unlock(d, { issue: [oneWay, bound("posture-check", head)], changeImpact: reaching });
    expect(missing.rc).toBe(3);
    expect(missing.stdout).toStartWith(`@reach\tauth\t${DOOR}\tsrn:service:shop-db (src/other.ts)\n@door\tone-way\tdefine-future\n`);
    expect(missing.stdout).toContain("@lock\topen\tauth\nadversarial-review\tmissing\t-\n");
    expect(missing.stdout).toContain("@dispatch\tadversarial-review\t");
    const review = reviewed(bound("adversarial-review", head), { dir: d, base, head, surface: "auth" });
    const green = await unlock(d, {
      doctrineText: POSTURE("{ one-way: human, two-way: self, unlock: on }"),
      issue: [review, bound("posture-check", head), oneWay],
      changeImpact: reaching,
    });
    expect({ rc: green.rc, baseline: green.stdout.includes("@baseline"), last: green.stdout.split("\n").at(-2) }).toEqual({ rc: 0, baseline: false, last: "@unlock\tunlocked\tmerge" });
    const lock = fileReceipt("surface-lock", LEDGER, { evidence: [line("locked auth: incident in flight")], authorized: "Pat asked: freeze auth" });
    const locked = await unlock(d, { doctrineText: POSTURE("{ one-way: human, two-way: self, unlock: on }"), issue: [review, bound("posture-check", head), oneWay], ledger: [lock], changeImpact: reaching });
    expect({ rc: locked.rc, lock: locked.stdout.includes("@lock\tlocked\tauth\n") }).toEqual({ rc: 3, lock: true });
  });

  // admits: integration: reach must check the reached surface's lock even on a two-way merge while never widening the review trigger, and an unreached door crosses nothing.
  it("a two-way change a linked door reaches checks its lock and needs no review bar, and an unreached door crosses no surface", async () => {
    const { d, head } = behind();
    const twoWay = await unlock(d, { issue: [defineFuture(head, ["door: two-way (+1 -0 ~0)"])], changeImpact: reaching });
    expect({ rc: twoWay.rc, stdout: twoWay.stdout }).toEqual({
      rc: 0,
      stdout: `@reach\tauth\t${DOOR}\tsrn:service:shop-db (src/other.ts)\n@door\ttwo-way\tdefine-future, rung ${AUTO} (U1:auth)\n@lock\topen\tauth\n@unlock\tnot-needed\tmerge\n`,
    });
    const quiet = await unlock(d, { changeImpact: doors({ id: DOOR }) });
    expect({ rc: quiet.rc, stdout: quiet.stdout }).toEqual({ rc: 0, stdout: "@unlock\tnot-needed\tmerge\n" });
  });

  // admits: boundary-io: a change that removes or alters a linked door breaks its callers, so it is one-way whatever the define-future says; door ids are runtime strings no type sees.
  it("a linked door the change removes or alters makes the merge one-way", async () => {
    const { d, head } = shop(LINKED);
    for (const change of ["removed", "changed"] as const) {
      const r = await unlock(d, { issue: [defineFuture(head, ["door: two-way (+1 -0 ~0)"])], changeImpact: doors({ id: DOOR, change }) });
      expect({ rc: r.rc, door: r.stdout.split("\n")[0] }).toEqual({ rc: 3, door: `@door\tone-way\tentrypoint changed ${DOOR}` });
    }
    const added = await unlock(d, { issue: [defineFuture(head, ["door: two-way (+1 -0 ~0)"])], changeImpact: doors({ id: DOOR, change: "added" }) });
    expect({ rc: added.rc, last: added.stdout.split("\n").at(-2) }).toEqual({ rc: 0, last: "@unlock\tnot-needed\tmerge" });

    // Removing or altering a linked door outside paths: (reaches undefined) under signoff.unlock: on must still enforce the owning surface's lock and merge bar (never auto-unlocking with zero gates).
    const outside = behind();
    const lock = fileReceipt("surface-lock", LEDGER, { evidence: [line("locked auth: incident")], authorized: "Pat asked: freeze" });
    for (const change of ["removed", "changed"] as const) {
      const bare = await unlock(outside.d, {
        doctrineText: POSTURE("{ one-way: human, two-way: self, unlock: on }"),
        issue: [defineFuture(outside.head, ["door: two-way (+1 -0 ~0)"])],
        changeImpact: doors({ id: DOOR, change }),
      });
      expect(bare.rc, `outside ${change} bare`).toBe(3);
      expect(bare.stdout, `outside ${change} bare`).toStartWith(`@door\tone-way\tentrypoint changed ${DOOR}\n`);
      expect(bare.stdout, `outside ${change} bare`).toContain("@lock\topen\tauth\nadversarial-review\tmissing\t-\n");
      expect(bare.stdout, `outside ${change} bare`).toEndWith("@unlock\thuman\tmerge\n");

      const locked = await unlock(outside.d, {
        doctrineText: POSTURE("{ one-way: human, two-way: self, unlock: on }"),
        issue: [
          reviewed(bound("adversarial-review", outside.head), { dir: outside.d, base: outside.base, head: outside.head, surface: "auth" }),
          bound("posture-check", outside.head),
          defineFuture(outside.head, ["door: two-way (+1 -0 ~0)"]),
        ],
        ledger: [lock],
        changeImpact: doors({ id: DOOR, change }),
      });
      expect(locked.rc, `outside ${change} locked`).toBe(3);
      expect(locked.stdout, `outside ${change} locked`).toContain("@lock\tlocked\tauth\n");
      expect(locked.stdout, `outside ${change} locked`).toEndWith("@unlock\thuman\tmerge\n");
    }
  });

  // admits: boundary-io: a link nobody can check (no door reader, or a door neither side declares) must refuse, never read as a registry with no links.
  it("refuses a linked registry with no door reader, or a link no side declares", async () => {
    const { d, head } = behind();
    const df = defineFuture(head, ["door: two-way (+1 -0 ~0)"]);
    const blind = await unlock(d, { issue: [df] });
    expect({ rc: blind.rc, why: blind.stderr.includes("links external doors, and this build reads no door facts") }).toEqual({ rc: 3, why: true });
    const dangling = await unlock(d, { issue: [df], changeImpact: doors({ id: "srn:entrypoint:shop-api/other" }) });
    expect({ rc: dangling.rc, why: dangling.stderr.includes(`neither side of the change declares: ${DOOR}`) }).toEqual({ rc: 3, why: true });
    const none = await unlock(d, { issue: [df], changeImpact: async () => null });
    expect(none.rc).toBe(3);
  });

  // admits: integration: an action a reached surface leaves out stays human-signed, as it does on a path crossing.
  it("a reached surface that lists no merge bar keeps a one-way merge human", async () => {
    const reg = `surfaces:\n  auth:\n    paths:\n      - src/auth/**\n    entrypoints: [${DOOR}]\n${REVIEW_SKILLS}`;
    const { d, head } = shop(reg, (dir) => write(dir, "src/other.ts", "y\n"));
    const r = await unlock(d, {
      doctrineText: POSTURE("{ one-way: human, two-way: self, unlock: on }"),
      issue: [defineFuture(head, ["door: one-way (+0 -1 ~0)"], { authorized: "Pat asked: drop it" }), bound("posture-check", head)],
      changeImpact: reaching,
    });
    expect({ rc: r.rc, why: r.stderr.includes(`auth: reached through ${DOOR}; one_way_unlock.merge is not listed`) }).toEqual({ rc: 3, why: true });
  });

  // admits: integration: a surface linked via srn:door: must enforce the same reach bar and one-way declaration rule as srn:entrypoint:; the registry schema and unlock door reader meet only here.
  it("accepts srn:door: links for reach-derived bars and one-way door changes", async () => {
    const v1Door = "srn:door:shop-api/public";
    const v1Linked = REGISTRY(`    entrypoints: [${v1Door}]\n`);
    const { d, head } = shop(v1Linked, (dir) => write(dir, "src/other.ts", "y\n"));
    const reach = await unlock(d, {
      issue: [defineFuture(head, ["door: one-way (+0 -1 ~0)"], { authorized: "Pat asked: drop it" }), bound("posture-check", head)],
      changeImpact: doors({ id: v1Door, reaches: "srn:svc:shop-db (src/other.ts)" }),
    });
    expect(reach.rc).toBe(3);
    expect(reach.stdout).toStartWith(`@reach\tauth\t${v1Door}\tsrn:svc:shop-db (src/other.ts)\n@door\tone-way\tdefine-future\n`);
    const altered = await unlock(d, {
      issue: [defineFuture(head, ["door: two-way (+1 -0 ~0)"])],
      changeImpact: doors({ id: v1Door, change: "changed" }),
    });
    expect({ rc: altered.rc, door: altered.stdout.split("\n")[0] }).toEqual({ rc: 3, door: `@door\tone-way\tentrypoint changed ${v1Door}` });
  });

  // admits: integration: a two-way merge reaching a locked surface via entrypoints previously skipped readLock and returned not-needed; lock enforcement on two-way reachOnly is runtime branch logic.
  it("checks readLock on reachOnly surfaces even on a two-way merge and fails closed when locked", async () => {
    const { d, head } = behind();
    const lock = fileReceipt("surface-lock", LEDGER, { evidence: [line("locked auth: incident in flight")], authorized: "Pat asked: freeze auth" });
    const locked = await unlock(d, { issue: [defineFuture(head, ["door: two-way (+1 -0 ~0)"])], ledger: [lock], changeImpact: reaching });
    expect(locked.rc).toBe(3);
    expect(locked.stdout).toContain("@lock\tlocked\tauth\n");
    expect(locked.stdout).toEndWith("@unlock\thuman\tmerge\n");
    expect(locked.stderr).toContain("incident in flight");
  });

  // admits: integration: unreadable doctrine (read: null) or a doctrine with no active posture previously failed open as not-needed on two-way path and reachOnly surface crossings.
  it("fails closed on unreadable or active-less doctrine on two-way surface crossings", async () => {
    const { d, head } = shop();
    const df = defineFuture(head, ["door: two-way (+1 -0 ~0)"]);
    const nullDoc = await unlock(d, { issue: [df], doctrineNull: true });
    expect(nullDoc.rc).toBe(3);
    expect(nullDoc.stdout).toEndWith("@unlock\thuman\tmerge\n");
    expect(nullDoc.stderr).toContain("doctrine doctrine.md could not be read");

    const missingActive = await unlock(d, { issue: [df], doctrineText: "active: missing\n\n## bau\nDefault\n" });
    expect(missingActive.rc).toBe(3);
    expect(missingActive.stdout).not.toContain("@unlock\tnot-needed");
    expect(missingActive.stderr).toContain("active: missing");

    const noActive = await unlock(d, { issue: [df], doctrineRead: { active: "missing", postures: [], problems: [] } });
    expect(noActive.rc).toBe(3);
    expect(noActive.stdout).toEndWith("@unlock\thuman\tmerge\n");
    expect(noActive.stderr).toContain("has no active posture");

    const reached = behind();
    const reachedNull = await unlock(reached.d, { issue: [defineFuture(reached.head, ["door: two-way (+1 -0 ~0)"])], doctrineNull: true, changeImpact: reaching });
    expect(reachedNull.rc).toBe(3);
    expect(reachedNull.stdout).toContain("@lock\topen\tauth\n");
    expect(reachedNull.stdout).toEndWith("@unlock\thuman\tmerge\n");
    expect(reachedNull.stderr).toContain("doctrine doctrine.md could not be read");

    // Malformed policy fence (read.problems.length > 0 while activePosture(read) is still defined with policy: null) must fail closed on two-way, governanceOnlyTighter, and one-way unlock.
    const malformedDoc = "active: bau\n\n## bau\nBroken policy\n```yaml\npolicy:\n  signoff:\n    waive: true\n```\n";
    const invalidTwoWay = await unlock(d, { issue: [df], doctrineText: malformedDoc });
    expect(invalidTwoWay.rc).toBe(3);
    expect(invalidTwoWay.stdout).not.toContain("@unlock\tnot-needed");
    expect(invalidTwoWay.stderr).toContain("waive");

    const tightGov = shop(REGISTRY(), (dir) => {
      write(dir, ".claude/surfaces.yml", REGISTRY().replace("      - src/auth/**\n", "      - src/auth/**\n      - src/gate-house/**\n"));
    });
    const invalidGov = await unlock(tightGov.d, { issue: [], doctrineText: malformedDoc });
    expect(invalidGov.rc).toBe(3);
    expect(invalidGov.stdout).not.toContain("@unlock\tnot-needed");
    expect(invalidGov.stderr).toContain("waive");

    const noActiveGov = await unlock(tightGov.d, { issue: [], doctrineRead: { active: "missing", postures: [], problems: [] } });
    expect(noActiveGov.rc).toBe(3);
    expect(noActiveGov.stdout).toEndWith("@unlock\thuman\tmerge\n");
    expect(noActiveGov.stderr).toContain("has no active posture");
  });

  // admits: integration: reachOnly previously shared a cross-surface review pool and skipped gates in judgedGates, allowing a path-crossed surface's review-report@1 to satisfy a reached surface without checking its class_taxonomy.
  it("judges reachOnly surfaces against their own vocabulary without reusing a path-crossed surface's review report", async () => {
    /** When reachOnly skips judgedGates or shares a pool across surfaces, a PR touching auth and reaching billing via entrypoints unlocks with only an auth review report — observed at checkUnlock exit status and stderr. */
    const billingDoor = "srn:entrypoint:shop-api/bill";
    const multiReg = `surfaces:
  auth:
    paths:
      - src/auth/**
    class_taxonomy: thoughts/vocabulary/auth.md
    one_way_unlock:
      merge: [adversarial-review]
    ledger: ${LEDGER}
    change_budget: 2
  billing:
    paths:
      - src/billing/**
    class_taxonomy: thoughts/vocabulary/billing.md
    entrypoints: [${billingDoor}]
    one_way_unlock:
      merge: [adversarial-review]
    ledger: ABC-10
${REVIEW_SKILLS}`;
    const { d, head, base } = shop(multiReg, (dir) => {
      write(dir, "src/auth/login.ts", "export const a = 2;\n");
    });
    const oneWay = defineFuture(head, ["door: one-way (+0 -1 ~0)"], { authorized: "Pat asked: drop it" });
    const authOnlyReview = reviewed(bound("adversarial-review", head), { dir: d, base, head, surface: "auth" });
    const auditAuth = fileReceipt("audit-surfaces", LEDGER);
    const annAuth = fileReceipt("unlocked-merge", LEDGER, {
      evidence: [line(["unlocked one-way: merge", "surface: auth", `issue: ${ISSUE} head: ${head}`].join("\n"))],
    });
    const reachBilling = doors({ id: billingDoor, reaches: "srn:service:billing (src/auth/login.ts)" });

    // An auth-only review report must NOT satisfy reached surface billing's adversarial-review bar.
    const blocked = await unlock(d, {
      doctrineText: POSTURE("{ one-way: human, two-way: self, unlock: on }"),
      issue: [oneWay, bound("posture-check", head), authOnlyReview],
      ledger: [auditAuth, annAuth],
      changeImpact: reachBilling,
    });
    expect(blocked.rc).toBe(3);
    expect(blocked.stdout).toContain("adversarial-review\twrong-surface\tPASS\n");
    expect(blocked.stderr).toContain("billing: adversarial-review: wrong-surface");
    expect(blocked.stderr).toContain("thoughts/vocabulary/billing.md");

    // A receipt carrying review-report@1 evidence for BOTH auth and billing satisfies both surfaces and unlocks.
    const billingOnlyReview = reviewed(bound("adversarial-review", head), { dir: d, base, head, surface: "billing" });
    const bothReview = {
      ...authOnlyReview,
      evidence: [...(authOnlyReview.evidence as unknown[]), ...(billingOnlyReview.evidence as unknown[])],
    };
    const passed = await unlock(d, {
      doctrineText: POSTURE("{ one-way: human, two-way: self, unlock: on }"),
      issue: [oneWay, bound("posture-check", head), bothReview],
      ledger: [auditAuth, annAuth],
      changeImpact: reachBilling,
    });
    expect({ rc: passed.rc, last: passed.stdout.split("\n").at(-2) }).toEqual({ rc: 0, last: "@unlock\tunlocked\tmerge" });
  });
});

describe("checkUnlock merge: a reached surface and the reviews of the files behind its door", () => {
  const BILL = "srn:entrypoint:shop-api/bill";
  const REFUND = "srn:entrypoint:shop-api/refund";
  const LOGIN_TS = "src/auth/login.ts";
  type Bars = { auth?: string; billing?: string; extra?: string };
  const registryOf = ({ auth = "adversarial-review", billing = "adversarial-review", extra = "" }: Bars = {}) => `surfaces:
  auth:
    paths:
      - src/auth/**
    class_taxonomy: thoughts/vocabulary/auth.md
    one_way_unlock:
      merge: [${auth}]
    ledger: ${LEDGER}
  billing:
    paths:
      - src/billing/**
    class_taxonomy: thoughts/vocabulary/billing.md
    entrypoints: [${BILL}, ${REFUND}]
    one_way_unlock:
      merge: [${billing}]
    ledger: ${LEDGER2}
${extra}${REVIEW_SKILLS}`;
  /** `through` behind the bill door, and every other file these changes touch clear of it. */
  const reachedThrough = (...through: string[]) => doors({ id: BILL, reaches: `srn:svc:shop (${LOGIN_TS})`, through, clear: [".claude/surfaces.yml", "review.md"] }, { id: REFUND });

  /** A one-way change of `auth` that reaches `billing`, with every gate but the reviews in place. */
  function reachedShop(bars: Bars = {}, change: (d: string) => void = () => {}) {
    const { d, head, base } = shop(registryOf(bars), (dir) => {
      write(dir, LOGIN_TS, "export const a = 2;\n");
      change(dir);
    }, ["src/billing/kept.ts"]);
    const on = (commit: string, surface: string, effort: "low" | "high" = "high"): GateReviewReportEvidence =>
      reviewed({ actor: "op@example.com" }, { dir: d, base, head: commit, surface, effort }).evidence[0]!;
    const review = (commit: string, evidence: GateReviewReportEvidence[], verdict = "PASS") => bound("adversarial-review", commit, ISSUE, { verdict, evidence });
    const judge = (reviews: Record<string, unknown>[], changeImpact: (req: ChangeImpactRequest) => Promise<ChangeImpact | null>, over: { posture?: boolean; billingLedger?: Record<string, unknown>[] } = {}) => {
      const at = git(d, "rev-parse", "HEAD");
      return unlock(d, {
        doctrineText: POSTURE("{ one-way: human, two-way: self, unlock: on }"),
        issue: [defineFuture(at, ["door: one-way (+0 -1 ~0)"], { authorized: "Pat asked: drop it" }), ...(over.posture === false ? [] : [bound("posture-check", at)]), ...reviews],
        ledger: [
          fileReceipt("audit-surfaces", LEDGER),
          fileReceipt("unlocked-merge", LEDGER, { evidence: [line(["unlocked one-way: merge", "surface: auth", `issue: ${ISSUE} head: ${at}`].join("\n"))] }),
        ],
        ledgers: { [LEDGER2]: over.billingLedger ?? [] },
        changeImpact,
      });
    };
    return { d, head, on, review, judge };
  }
  const covered = (out: { stdout: string }) => out.stdout.split("\n").filter((l) => l.startsWith("@covered"));

  // admits: integration: which surface owns each changed file behind a door, and whether its review passes, is git, registry and receipt data read at runtime.
  it("lets a reached surface rest on the reviews of the surfaces that own every file behind its door", async () => {
    /** When this refuses, one edit behind shared doors owes a review for each surface no line of which changed: observed on the exit and the @covered row. */
    const r = reachedShop();
    const out = await r.judge([r.review(r.head, [r.on(r.head, "auth")])], reachedThrough(LOGIN_TS));
    expect({ rc: out.rc, last: out.stdout.split("\n").at(-2), covered: covered(out) }).toEqual({
      rc: 0,
      last: "@unlock\tunlocked\tmerge",
      covered: ["@covered\tadversarial-review\tbilling\tauth"],
    });
    expect(out.stdout).toContain("@lock\topen\tbilling\n");
  });

  // admits: integration: each case is a different way a change no surface's reviewer judged could pass behind a door.
  it("still asks for the reached surface's own report when any file behind its door is not known to be reviewed", async () => {
    /** When any of these passes, a review of one surface stands for code it does not own: observed on the exit, the missing @covered row and the reason. */
    const refused = async (out: Awaited<ReturnType<ReturnType<typeof reachedShop>["judge"]>>, why: string) => {
      expect({ why, rc: out.rc, covered: covered(out) }).toEqual({ why, rc: 3, covered: [] });
      expect(out.stderr).toContain("billing: adversarial-review");
      expect(out.stderr).toContain(why);
    };
    const r = reachedShop();
    const authReview = r.review(r.head, [r.on(r.head, "auth")]);
    const via = `srn:svc:shop (${LOGIN_TS})`;
    await refused(await r.judge([authReview], doors({ id: BILL, reaches: via }, { id: REFUND })), "does not list the changed files behind");
    await refused(await r.judge([authReview], reachedThrough()), "does not list the changed files behind");
    // One door's list says nothing of another's.
    await refused(await r.judge([authReview], doors({ id: BILL, reaches: via, through: [LOGIN_TS] }, { id: REFUND, reaches: via })), REFUND);
    await refused(await r.judge([authReview], doors({ id: BILL, reaches: via, through: [LOGIN_TS], change: "changed" }, { id: REFUND })), "was added, removed or altered");
    await refused(await r.judge([authReview], doors({ id: BILL, reaches: via, through: [LOGIN_TS], clear: ["review.md"] }, { id: REFUND, change: "added" })), "was added, removed or altered");
    // A file the diff does not hold has no reviewer either.
    await refused(await r.judge([authReview], reachedThrough(LOGIN_TS, "src/auth/unseen.ts")), "src/auth/unseen.ts");

    const loose = reachedShop({}, (d) => write(d, "src/other.ts", "y\n"));
    await refused(await loose.judge([loose.review(loose.head, [loose.on(loose.head, "auth")])], reachedThrough(LOGIN_TS, "src/other.ts")), "src/other.ts");

    // Left out of the list, the same file is one the build could not place; known clear of the door, it is no one's concern here.
    const looseReview = [loose.review(loose.head, [loose.on(loose.head, "auth")])];
    await refused(await loose.judge(looseReview, reachedThrough(LOGIN_TS)), `whether src/other.ts is behind ${BILL}`);
    const clear = await loose.judge(looseReview, doors({ id: BILL, reaches: via, through: [LOGIN_TS], clear: ["src/other.ts", "review.md"] }, { id: REFUND }));
    expect({ rc: clear.rc, covered: covered(clear).length }).toEqual({ rc: 0, covered: 1 });
    // Each door places every file, and what is behind any of them is behind the surface.
    const whole = { id: BILL, reaches: via, through: [LOGIN_TS], clear: ["src/other.ts", "review.md"] };
    await refused(await loose.judge(looseReview, doors(whole, { id: REFUND, reaches: via, through: [LOGIN_TS] })), `whether review.md, src/other.ts is behind ${REFUND}`);
    await refused(await loose.judge(looseReview, doors(whole, { id: REFUND, reaches: via, through: [LOGIN_TS, "src/other.ts"], clear: ["review.md"] })), "src/other.ts, behind a door billing links, belongs to no surface");
    const torn = await loose.judge(looseReview, doors({ id: BILL, reaches: "srn:svc:shop (src/other.ts)", through: [LOGIN_TS], clear: ["src/other.ts", "review.md"] }, { id: REFUND }));
    await refused(torn, "src/other.ts is both behind");
    const twice = await loose.judge(looseReview, doors({ id: BILL, reaches: via, through: [LOGIN_TS, "src/other.ts"] }, { id: BILL, reaches: via, through: [LOGIN_TS], clear: ["src/other.ts", "review.md"] }, { id: REFUND }));
    expect({ rc: twice.rc, said: twice.stderr.includes(`more than once: ${BILL}`) }).toEqual({ rc: 3, said: true });

    for (const file of ["gates.yaml", ".gates/jwks.json", "eris.config.ts"]) {
      const content = file === "gates.yaml" ? "schema: gates-policy@2\nrules:\n  - id: r\n    when:\n      paths: [docs/none/**]\n    require: [receipt:smoke-test]\n" : "x\n";
      const bent = reachedShop({}, (d) => write(d, file, content));
      const list = doors({ id: BILL, reaches: via, through: [LOGIN_TS], clear: [file, "review.md"] }, { id: REFUND });
      await refused(await bent.judge([bent.review(bent.head, [bent.on(bent.head, "auth")])], list), `what surfaces are judged by (${file})`);
    }
    // Nor may the change register an owner for the file.
    const claimed = reachedShop({}, (d) => {
      write(d, "src/other.ts", "y\n");
      write(d, ".claude/surfaces.yml", registryOf({ extra: "  misc:\n    paths:\n      - src/other.ts\n    class_taxonomy: thoughts/vocabulary/misc.md\n" }));
    });
    await refused(await claimed.judge([claimed.review(claimed.head, [claimed.on(claimed.head, "auth"), claimed.on(claimed.head, "misc")])], reachedThrough(LOGIN_TS, "src/other.ts")), "what surfaces are judged by (.claude/surfaces.yml)");
  });

  // admits: integration: the reached surface's own bar and history decide, read from receipts at runtime.
  it("holds the owners to the reached surface's own bar, and never reads past a report on it", async () => {
    /** When these pass, a reached surface's stricter effort, or a reviewer's block on it, is dropped by reviewing something else: observed on the exit. */
    const strict = reachedShop({ auth: "adversarial-review:low", billing: "adversarial-review:high" });
    const low = await strict.judge([strict.review(strict.head, [strict.on(strict.head, "auth", "low")])], reachedThrough(LOGIN_TS));
    expect({ rc: low.rc, covered: covered(low) }).toEqual({ rc: 3, covered: [] });
    expect(low.stdout).toContain("adversarial-review:low\tpass\tPASS\n");
    expect(low.stderr).toContain("the review of auth does not pass here");
    const high = await strict.judge([strict.review(strict.head, [strict.on(strict.head, "auth")])], reachedThrough(LOGIN_TS));
    expect({ rc: high.rc, covered: covered(high) }).toEqual({ rc: 0, covered: ["@covered\tadversarial-review:high\tbilling\tauth"] });

    // Round 1 blocks on billing, over a file clear of the door; round 2 reviews auth alone.
    const r = reachedShop();
    const own = r.on(r.head, "billing");
    const report = { ...own.report, findings: [{ id: "open-1", severity: "blocking" as const, class: "S1", file: "src/other.ts", line: 1, status: "open" as const, evidence: "seen" }] };
    const blocked = r.review(r.head, [r.on(r.head, "auth"), { ...own, report, sha256: reviewReportDigest(report, "") }], "BLOCKING");
    write(r.d, LOGIN_TS, "export const a = 3;\n");
    git(r.d, "commit", "-qam", "fix");
    const at = git(r.d, "rev-parse", "HEAD");
    const next = await r.judge([blocked, r.review(at, [r.on(at, "auth")])], reachedThrough(LOGIN_TS));
    expect({ rc: next.rc, covered: covered(next), wrong: next.stdout.includes("adversarial-review\twrong-surface\tPASS\n") }).toEqual({ rc: 3, covered: [], wrong: true });
  });

  // admits: integration: ownership and binding come from git, the registry and the receipt together.
  it("covers no surface with a changed file of its own, and needs every owner of a file, at the head", async () => {
    /** When any of these passes, code its own surface never saw reviewed merges on another surface's report: observed on the exit and the missing @covered row. */
    const own = reachedShop({}, (d) => write(d, "src/billing/pay.ts", "export const p = 1;\n"));
    const list = doors({ id: BILL, reaches: `srn:svc:shop (${LOGIN_TS})`, through: [LOGIN_TS], clear: ["src/billing/pay.ts", "review.md"] }, { id: REFUND });
    const crossed = await own.judge([own.review(own.head, [own.on(own.head, "auth")])], list);
    expect({ rc: crossed.rc, covered: covered(crossed), wrong: crossed.stderr.includes("billing: adversarial-review: wrong-surface") }).toEqual({ rc: 3, covered: [], wrong: true });

    const misc = "  misc:\n    paths:\n      - src/auth/login.ts\n    class_taxonomy: thoughts/vocabulary/misc.md\n    one_way_unlock:\n      merge: [posture-check]\n";
    const shared = reachedShop({ extra: misc });
    const one = await shared.judge([shared.review(shared.head, [shared.on(shared.head, "auth")])], reachedThrough(LOGIN_TS));
    expect({ covered: covered(one), said: one.stderr.includes("the review of misc does not pass here") }).toEqual({ covered: [], said: true });
    const both = await shared.judge([shared.review(shared.head, [shared.on(shared.head, "auth"), shared.on(shared.head, "misc")])], reachedThrough(LOGIN_TS));
    expect(covered(both)).toEqual(["@covered\tadversarial-review\tbilling\tauth,misc"]);

    // A review that names no commit speaks for no head.
    const r = reachedShop();
    const loose = { ...fileReceipt("adversarial-review"), evidence: [r.on(r.head, "auth")] };
    const unbound = await r.judge([loose], reachedThrough(LOGIN_TS));
    expect({ rc: unbound.rc, covered: covered(unbound), said: unbound.stderr.includes("billing: adversarial-review: the receipt names no commit") }).toEqual({ rc: 3, covered: [], said: true });
  });

  // admits: integration: which earlier finding is still open on a file behind the door is receipt history read at runtime.
  it("does not read past another surface's open finding on a file behind the door", async () => {
    /** When this passes, a block on the very code behind the door is dropped by no longer crossing the surface that raised it: observed on the exit and the reason. */
    const web = `  web:\n    paths:\n      - src/web/**\n    class_taxonomy: thoughts/vocabulary/web.md\n`;
    const r = reachedShop({ extra: web }, (d) => write(d, "src/web/page.ts", "export const w = 1;\n"));
    const raised = r.on(r.head, "web");
    const report = { ...raised.report, findings: [{ id: "open-1", severity: "blocking" as const, class: "S1", file: `./${LOGIN_TS}`, line: 1, status: "open" as const, evidence: "seen" }] };
    const first = r.review(r.head, [r.on(r.head, "auth"), { ...raised, report, sha256: reviewReportDigest(report, "") }], "BLOCKING");
    git(r.d, "rm", "-q", "src/web/page.ts");
    git(r.d, "commit", "-qm", "drop web");
    const at = git(r.d, "rev-parse", "HEAD");
    const dropped = await r.judge([first, r.review(at, [r.on(at, "auth")])], reachedThrough(LOGIN_TS));
    expect({ rc: dropped.rc, covered: covered(dropped) }).toEqual({ rc: 3, covered: [] });
    expect(dropped.stderr).toContain(`has an open finding on ${LOGIN_TS}`);
    // Nor does a later clean report on that surface settle it, which nothing here judges as a review.
    const quiet = { ...raised, report: { ...raised.report, effort: "low" as const, reviewer: { ...raised.report.reviewer, fresh_context: false } } };
    const later = await r.judge([first, r.review(at, [{ ...quiet, sha256: reviewReportDigest(quiet.report, "") }]), r.review(at, [r.on(at, "auth")])], reachedThrough(LOGIN_TS));
    expect({ rc: later.rc, covered: covered(later), said: later.stderr.includes("the review of web recorded") }).toEqual({ rc: 3, covered: [], said: true });
    const own = await r.judge([first, r.review(at, [r.on(at, "auth"), r.on(at, "billing")])], reachedThrough(LOGIN_TS));
    expect({ rc: own.rc, covered: covered(own) }).toEqual({ rc: 0, covered: [] });

    // A finding counts on a passing receipt too, in any round, and behind another report on it.
    const buried = r.review(at, [r.on(at, "ghost"), { ...raised, report, sha256: reviewReportDigest(report, "") }]);
    const middle = await r.judge([r.review(at, [r.on(at, "auth")]), buried, r.review(at, [r.on(at, "auth")])], reachedThrough(LOGIN_TS));
    expect({ rc: middle.rc, covered: covered(middle), said: middle.stderr.includes("the review of web recorded") }).toEqual({ rc: 3, covered: [], said: true });

    // A refutation is endorsed at the stricter of the two bars: the reached surface's, and that of the surface that raised it.
    const endorsedAt = async (billing: string, webBar: string, raisedBy: string, effort: "low" | "high", files: string | readonly string[] = LOGIN_TS, since?: (d: string) => void) => {
      const shopped = reachedShop({ billing, extra: `${web}    one_way_unlock:\n      merge: [${webBar}]\n` });
      const { head, on, review } = shopped;
      const by = on(head, raisedBy);
      const refuted = { ...by.report, findings: [files].flat().map((file, n) => ({ ...report.findings[0]!, id: `open-${n}`, file, status: "refuted" as const, raised_by: "op@example.com", refuted_by: "op@example.com", agreed_by: ["second@example.com"] })) };
      const evidence = (r: typeof refuted) => ({ ...by, report: r, sha256: reviewReportDigest(r, "") });
      const block = review(head, [evidence(refuted), on(head, "auth")], "BLOCKING");
      // The endorser carries the finding, as an endorsement must.
      const endorser = { ...review(head, [evidence({ ...refuted, effort, reviewer: { ...refuted.reviewer, actor: "second@example.com" } })]), actor: "second@example.com" };
      if (since !== undefined) {
        since(shopped.d);
        git(shopped.d, "add", "-A");
        git(shopped.d, "commit", "-qm", "since");
      }
      const now = git(shopped.d, "rev-parse", "HEAD");
      const list = doors({ id: BILL, reaches: `srn:svc:shop (${LOGIN_TS})`, through: [LOGIN_TS], clear: ["review.md", "src/new.ts", "src/other.ts"] }, { id: REFUND });
      const out = await shopped.judge([block, endorser, review(now, [on(now, "auth")])], list);
      return [out.rc, covered(out).length, out.stderr.includes(`the review of ${raisedBy} recorded`)];
    };
    const [HIGH, LOW] = ["adversarial-review:high", "adversarial-review:low"];
    for (const [billing, webBar, raisedBy] of [[HIGH, LOW, "ghost"], [HIGH, LOW, "web"], [HIGH, "posture-check", "web"]] as const) {
      expect([billing, webBar, raisedBy, await endorsedAt(billing, webBar, raisedBy, "low")]).toEqual([billing, webBar, raisedBy, [3, 0, true]]);
      expect([billing, webBar, raisedBy, await endorsedAt(billing, webBar, raisedBy, "high")]).toEqual([billing, webBar, raisedBy, [0, 1, false]]);
    }
    expect((await endorsedAt(LOW, HIGH, "web", "low"))[0]).toBe(3);
    // So is a finding on a file of the reached surface itself, which the change leaves as it was.
    for (const raisedBy of ["web", "auth"]) {
      expect([raisedBy, await endorsedAt(HIGH, LOW, raisedBy, "low", "./src/billing/kept.ts")]).toEqual([raisedBy, [3, 0, true]]);
      expect([raisedBy, await endorsedAt(HIGH, LOW, raisedBy, "high", "src/billing/kept.ts")]).toEqual([raisedBy, [0, 1, false]]);
    }
    // A path the head no longer has may be the old name of a file behind the door, so it is held to the same bar.
    const moved = (d: string) => (git(d, "rm", "-q", "src/other.ts"), write(d, LOGIN_TS, "export const a = 3;\n"));
    const added = (d: string) => write(d, "src/new.ts", "y\n");
    const kept = "review.md";
    for (const [raisedBy, files, since] of [
      ["web", "src/other.ts", moved],
      ["auth", "src/other.ts", moved],
      ["web", "src/new.ts", added],
      ["web", [kept, "src/other.ts"], moved],
    ] as const) {
      expect([raisedBy, files, await endorsedAt(HIGH, LOW, raisedBy, "low", files, since)]).toEqual([raisedBy, files, [3, 0, true]]);
      expect([raisedBy, files, await endorsedAt(HIGH, LOW, raisedBy, "high", files, since)]).toEqual([raisedBy, files, [0, 1, false]]);
    }
  });

  // admits: integration: the lock and the gates that are not reviews of one surface are read per run, beside the review.
  it("keeps the reached surface's lock, posture-check and external review", async () => {
    /** When a covered review skips the rest of the bar, the kill switch of a reached surface stops working: observed on the exit and each gate's row. */
    const r = reachedShop();
    const reviews = [r.review(r.head, [r.on(r.head, "auth")])];
    const lock = fileReceipt("surface-lock", LEDGER2, { evidence: [line("locked billing: incident in flight")], authorized: "Pat asked: freeze billing" });
    const locked = await r.judge(reviews, reachedThrough(LOGIN_TS), { billingLedger: [lock] });
    expect({ rc: locked.rc, lock: locked.stdout.includes("@lock\tlocked\tbilling\n"), covered: covered(locked) }).toEqual({ rc: 3, lock: true, covered: [] });
    const bare = await r.judge(reviews, reachedThrough(LOGIN_TS), { posture: false });
    expect(bare.rc).toBe(3);
    expect(bare.stderr).toContain("billing: posture-check: missing");
    const external = reachedShop({ billing: "adversarial-review, linear-review" });
    const out = await external.judge([external.review(external.head, [external.on(external.head, "auth")])], reachedThrough(LOGIN_TS));
    expect({ rc: out.rc, linear: out.stdout.includes("linear-review\tmissing\t-\n"), covered: covered(out).length }).toEqual({ rc: 3, linear: true, covered: 1 });
  });
});

describe("checkUnlock merge: a re-review scoped to the surfaces that changed", () => {
  const BILLING_DOOR = "srn:entrypoint:shop-api/bill";
  const surfaceOf = (name: string, extra = "", bar = "adversarial-review") => `  ${name}:
    paths:
      - src/${name}/**
    class_taxonomy: thoughts/vocabulary/${name}.md
${extra}    one_way_unlock:
      merge: [${bar}]
    ledger: ${name === "auth" ? LEDGER : LEDGER2}
`;
  const registry = (billingExtra = "", bar?: string, authBar = bar) => `surfaces:\n${surfaceOf("auth", "", authBar)}${surfaceOf("billing", billingExtra, bar)}${REVIEW_SKILLS}`;

  type Report = GateReviewReportEvidence;
  const withFinding = (e: Report, file: string): Report => {
    const report = { ...e.report, findings: [{ id: "open-1", severity: "blocking" as const, class: "S1", file, line: 1, status: "open" as const, evidence: "seen" }] };
    return { ...e, report, sha256: reviewReportDigest(report, "") };
  };

  /** Round 1 at `c1` reviews both surfaces and blocks on auth; `fix` makes the next commit, reviewed for auth alone. */
  function rounds(fix: (d: string) => void, reg = registry(), alsoFirst: (d: string) => void = () => {}) {
    const { d, head: c1, base } = shop(reg, (dir) => {
      alsoFirst(dir);
      write(dir, "src/auth/login.ts", "export const a = 2;\n");
      write(dir, "src/billing/pay.ts", "export const p = 2;\n");
    });
    fix(d);
    git(d, "add", "-A");
    git(d, "commit", "-q", "-m", "fix");
    const head = git(d, "rev-parse", "HEAD");
    const on = (commit: string, surface: string): Report => reviewed({ actor: "op@example.com" }, { dir: d, base, head: commit, surface }).evidence[0]!;
    const round = (commit: string, evidence: Report[], verdict = "PASS") => bound("adversarial-review", commit, ISSUE, { verdict, evidence });
    const first = round(c1, [withFinding(on(c1, "auth"), "src/auth/login.ts"), on(c1, "billing")], "BLOCKING");
    const second = round(head, [on(head, "auth")]);
    const ledgerRows = (ledger: string, surface: string) => [
      fileReceipt("audit-surfaces", ledger),
      fileReceipt("unlocked-merge", ledger, { evidence: [line(["unlocked one-way: merge", `surface: ${surface}`, `issue: ${ISSUE} head: ${head}`].join("\n"))] }),
    ];
    const judge = (reviews: Record<string, unknown>[], changeImpact?: (req: ChangeImpactRequest) => Promise<ChangeImpact | null>, pr?: number) =>
      unlock(d, {
        ...(pr !== undefined ? { pr } : {}),
        doctrineText: POSTURE("{ one-way: human, two-way: self, unlock: on }"),
        issue: [defineFuture(head, ["door: one-way (+0 -1 ~0)"], { authorized: "Pat asked: drop it" }), bound("posture-check", head), ...reviews],
        ledger: ledgerRows(LEDGER, "auth"),
        ledgers: { [LEDGER2]: ledgerRows(LEDGER2, "billing") },
        ...(changeImpact !== undefined ? { changeImpact } : {}),
      });
    return { d, c1, head, on, round, first, second, judge };
  }
  const fixAuth = (d: string) => write(d, "src/auth/login.ts", "export const a = 3;\n");

  // admits: integration: whether a surface changed since its review is git history read at runtime.
  it("carries the untouched surface's earlier passing report, out of a BLOCKING round too, and names it", async () => {
    /** When the earlier report is not read, every round re-reviews every surface; when it is read silently, no one can tell which review the merge rests on: observed on the exit and the @carried row. */
    const r = rounds(fixAuth);
    const out = await r.judge([r.first, r.second]);
    expect({ rc: out.rc, last: out.stdout.split("\n").at(-2), err: out.stderr.includes("wrong-surface") }).toEqual({ rc: 0, last: "@unlock\tunlocked\tmerge", err: false });
    expect(out.stdout.split("\n").filter((l) => l.startsWith("@carried"))).toEqual([expect.stringMatching(new RegExp(`^@carried\tadversarial-review\tbilling\tc-\\d+\t${r.c1.slice(0, 12)}$`))]);
  });

  // admits: integration: each of these is a different way a changed or unreviewed surface could pass on an old report.
  it("fails closed when the surface, its vocabulary or the registry changed, or no earlier report stands for it", async () => {
    /** When any of these carries, code no reviewer saw merges without a human: observed on the exit and the reason for billing. */
    const refused = async (out: Awaited<ReturnType<ReturnType<typeof rounds>["judge"]>>, why: string) => {
      expect({ why, rc: out.rc, carried: out.stdout.includes("@carried") }).toEqual({ why, rc: 3, carried: false });
      expect(out.stderr).toContain("billing: adversarial-review: wrong-surface");
      expect(out.stderr).toContain(why);
    };
    const touched = rounds((d) => (fixAuth(d), write(d, "src/billing/new.ts", "x\n")));
    await refused(await touched.judge([touched.first, touched.second]), "1 path(s) of billing changed since it was reviewed");
    const vocab = rounds((d) => (fixAuth(d), write(d, "thoughts/vocabulary/billing.md", "## S1: x\n")));
    await refused(await vocab.judge([vocab.first, vocab.second]), "(thoughts/vocabulary/billing.md)");
    const narrowed = rounds((d) => (fixAuth(d), write(d, ".claude/surfaces.yml", `${registry()}# edited\n`)));
    await refused(await narrowed.judge([narrowed.first, narrowed.second]), "(.claude/surfaces.yml)");

    const r = rounds(fixAuth);
    await refused(await r.judge([r.second]), "no earlier review names billing");
    const passed = r.round(r.c1, [r.on(r.c1, "auth"), r.on(r.c1, "billing")]);
    const failed = r.round(r.c1, [withFinding(r.on(r.c1, "billing"), "src/billing/pay.ts")], "BLOCKING");
    await refused(await r.judge([passed, failed, r.second]), "does not pass for billing");
    const crossed = r.round(r.c1, [withFinding(r.on(r.c1, "auth"), "src/billing/pay.ts")], "BLOCKING");
    await refused(await r.judge([passed, crossed, r.second]), "open finding on src/billing/pay.ts");
    await refused(await r.judge([{ ...passed, verdict: "BLOCKING" }, r.second]), "no finding elsewhere to explain it");
    git(r.d, "checkout", "-q", "-b", "rewritten", `${r.c1}^`);
    git(r.d, "cherry-pick", r.c1);
    git(r.d, "commit", "-q", "--amend", "-m", "rewritten");
    const other = git(r.d, "rev-parse", "HEAD");
    git(r.d, "checkout", "-q", "feat");
    await refused(await r.judge([r.round(other, [r.on(other, "billing")]), r.second]), "not in the head's history");
    const tampered = { ...r.on(r.c1, "billing"), sha256: "0".repeat(64) };
    await refused(await r.judge([r.round(r.c1, [tampered]), r.second]), "does not match its sha256");
    const drifted = { ...passed, artifact: { ...passed.artifact, sha256: "a".repeat(64) } };
    await refused(await r.judge([drifted, r.second]), "its artifact does not verify");
  });

  // admits: integration: a block that cannot be placed must stop the search; findings are free text a reviewer wrote.
  it("never reads an older pass past a newer block that could be about the surface", async () => {
    /** When a block with no report, no finding, an unresolvable path or a broken digest is passed over, the pass it overruled unlocks the merge: observed on the exit per block. */
    const r = rounds(fixAuth);
    const passed = r.round(r.c1, [r.on(r.c1, "auth"), r.on(r.c1, "billing")]);
    const at = (file: string) => r.round(r.c1, [withFinding(r.on(r.c1, "auth"), file)], "BLOCKING");
    for (const [block, why] of [
      [r.round(r.c1, [], "BLOCKING"), "is BLOCKING with no finding elsewhere"],
      [r.round(r.c1, [r.on(r.c1, "auth")], "BLOCKING"), "is BLOCKING with no finding elsewhere"],
      [at("/work/shop/src/billing/pay.ts"), "names no file at"],
      [at("shop/src/billing/pay.ts"), "names no file at"],
      [at("src\\billing\\pay.ts"), "names no file at"],
      [at("src/auth"), "names no file at"],
      [r.round(r.c1, [{ ...withFinding(r.on(r.c1, "auth"), "src/auth/login.ts"), sha256: "0".repeat(64) }], "BLOCKING"), "does not match its sha256"],
    ] as const) {
      const out = await r.judge([passed, block, r.second]);
      expect([out.rc, out.stdout.includes("@carried")]).toEqual([3, false]);
      expect(out.stderr).toContain(why);
    }
    const skipped = await r.judge([passed, r.round(r.c1, [withFinding(r.on(r.c1, "billing"), "src/billing/pay.ts")], "SKIPPED"), r.second]);
    expect([skipped.rc, skipped.stdout.includes("@carried")]).toEqual([3, false]);
    // The old path of a file the change moved into the surface places nothing.
    const moved = rounds(fixAuth, registry(), (d) => (mkdirSync(join(d, "src/billing"), { recursive: true }), renameSync(join(d, "src/other.ts"), join(d, "src/billing/other.ts"))));
    const old = await moved.judge([moved.round(moved.c1, [withFinding(moved.on(moved.c1, "auth"), "src/other.ts"), moved.on(moved.c1, "billing")], "BLOCKING"), moved.second]);
    expect(old.stderr).toContain("names no file at");
    // A block another surface's finding explains is passed over.
    expect((await r.judge([passed, at("./src/auth/login.ts"), r.second])).rc).toBe(0);
  });

  // admits: integration: whether a refutation holds is read from the issue's other receipts and their stamps.
  it("takes an endorsed refutation on another surface's report as settled, by the rules of an ordinary review", async () => {
    /** When the carry reads findings without the endorsements, a refutation a human settled still refuses the surface; when it takes any refutation, a reviewer clears their own finding: observed on the exit per endorsement. */
    const r = rounds(fixAuth);
    const refuted = (file: string) => {
      const e = withFinding(r.on(r.c1, "auth"), file);
      const report = { ...e.report, findings: e.report.findings.map((f) => ({ ...f, status: "refuted" as const, refuted_by: "op@example.com", agreed_by: ["pat@example.com"] })) };
      return { ...e, report, sha256: reviewReportDigest(report, "") };
    };
    const ROOT = "01JZ8K3M4N5P6Q7R8S9T0V1W2X";
    const stamped = (receipt: Record<string, unknown>, id = ROOT) => ({
      ...receipt,
      schema: "gate-receipt@v3",
      mandate: { id, use_id: "01JZ8K3M4N5P6Q7R8S9T0V1W01", root_id: ROOT, scope: reviewEndorseScope("open-1", ISSUE)!, chain_digest: "A".repeat(43), attestation: "aa.bb.cc" },
    });
    const human = fileReceipt("review-note", ISSUE, { actor: "pat@example.com", authorized: "Pat asked: the finding is refuted" });
    for (const file of ["src/billing/pay.ts", "/work/shop/src/billing/pay.ts"]) {
      const passed = r.round(r.c1, [refuted(file), r.on(r.c1, "billing")]);
      for (const settled of [[human, passed], [stamped(passed)]]) {
        const out = await r.judge([...settled, r.second]);
        expect([file, out.rc, out.stdout.includes("@carried\tadversarial-review\tbilling")]).toEqual([file, 0, true]);
      }
      for (const open of [passed, stamped(passed, "01JZ8K3M4N5P6Q7R8S9T0V1W2Y")]) {
        const out = await r.judge([open, r.second]);
        expect([file, out.rc]).toEqual([file, 3]);
        expect(out.stderr).toContain("has an open finding on");
      }
    }
    // An endorsement given after the block does not leave it unexplained; one given before cannot be what it was about.
    const blocked = r.round(r.c1, [refuted("src/auth/login.ts"), r.on(r.c1, "billing")], "BLOCKING");
    expect((await r.judge([blocked, human, r.second])).rc).toBe(0);
    const settledFirst = await r.judge([human, blocked, r.second]);
    expect(settledFirst.rc).toBe(3);
    expect(settledFirst.stderr).toContain("is BLOCKING with no finding elsewhere to explain it");
    // At one store time the listing's row decides, as it does for the latest receipt.
    const tied = async (reviews: Record<string, unknown>[]) => {
      const time = at();
      tieAt = (payload) => (payload === human || payload === blocked ? time : undefined);
      try {
        return await r.judge(reviews);
      } finally {
        tieAt = () => undefined;
      }
    };
    expect((await tied([blocked, human, r.second])).rc).toBe(0);
    expect((await tied([human, blocked, r.second])).stderr).toContain("is BLOCKING with no finding elsewhere to explain it");
    // A report its reviewer did not record settles nothing, whoever endorsed it.
    const e = refuted("src/billing/pay.ts");
    const report = { ...e.report, reviewer: { ...e.report.reviewer, actor: "second@example.com" } };
    const forged = await r.judge([human, r.round(r.c1, [{ ...e, report, sha256: reviewReportDigest(report, "") }, r.on(r.c1, "billing")]), r.second]);
    expect(forged.rc).toBe(3);
    expect(forged.stderr).toContain("has an open finding on src/billing/pay.ts");
    // Nor does a settled finding on such a report explain a block.
    const other = refuted("src/auth/login.ts");
    const unlisted = { ...other.report, reviewer: { ...other.report.reviewer, skill: { ...other.report.reviewer.skill, name: "unlisted-review" } } };
    const odd = await r.judge([human, r.round(r.c1, [{ ...other, report: unlisted, sha256: reviewReportDigest(unlisted, "") }, r.on(r.c1, "billing")], "BLOCKING"), r.second]);
    expect(odd.stderr).toContain("is BLOCKING with no finding elsewhere to explain it");
    // A file moved into the surface after the block was recorded no longer places its finding elsewhere.
    const moved = rounds((d) => (fixAuth(d), renameSync(join(d, "src/other.ts"), join(d, "src/auth/other.ts"))));
    const was = await moved.judge([moved.round(moved.c1, [withFinding(moved.on(moved.c1, "auth"), "src/other.ts"), moved.on(moved.c1, "billing")], "BLOCKING"), moved.second]);
    expect(was.stderr).toContain(`names no file at ${moved.head.slice(0, 12)}`);
  });

  // admits: integration: which effort an endorser owes is read from another surface's bar at run time.
  it("holds an endorser to the effort the report's own surface asks for, not the carried one's", async () => {
    /** When the carried surface's effort decides, a stricter surface discards an endorsement the reviewed one accepts, and a laxer one takes an endorsement it refuses: observed on the exit both ways round. */
    const judged = async (billing: string, auth: string, endorser: "medium" | "high") => {
      const r = rounds(fixAuth, registry("", `adversarial-review:${billing}`, `adversarial-review:${auth}`));
      const mark = (e: Report, over: Partial<Report["report"]>): Report => {
        const finding = { ...withFinding(e, "src/billing/pay.ts").report.findings[0]!, status: "refuted" as const, refuted_by: "second@example.com" };
        const report = { ...e.report, ...over, findings: [finding] };
        return { ...e, report, sha256: reviewReportDigest(report, "") };
      };
      const auth1 = r.on(r.c1, "auth");
      const second = mark(auth1, { effort: endorser, reviewer: { ...auth1.report.reviewer, actor: "second@example.com" } });
      return r.judge([{ ...r.round(r.c1, [second]), actor: "second@example.com" }, r.round(r.c1, [mark(auth1, {}), r.on(r.c1, "billing")]), r.second]);
    };
    const accepted = await judged("high", "medium", "medium");
    expect([accepted.rc, accepted.stdout.includes("@carried\tadversarial-review:high\tbilling")]).toEqual([0, true]);
    const refused = await judged("medium", "high", "medium");
    expect(refused.rc).toBe(3);
    expect(refused.stderr).toContain("has an open finding on src/billing/pay.ts");
    expect((await judged("medium", "high", "high")).rc).toBe(0);
  });

  // admits: integration: the pull request's diff moves with its merge-base, which only git history shows.
  it("does not carry a surface the base changed, even when the merge drops that change", async () => {
    /** When only the files since the review are compared, a merge that discards the base's edit deletes it from the base with no review: observed on the exit, with an unrelated base change as the control. */
    const moved = (file: string, how: string[], reg = registry()) =>
      rounds((d) => {
        fixAuth(d);
        git(d, "commit", "-qam", "fix");
        git(d, "checkout", "-q", "main");
        write(d, file, "x\n");
        git(d, "add", "-A");
        git(d, "commit", "-q", "-m", "main moves");
        git(d, "update-ref", "refs/remotes/origin/main", "HEAD");
        git(d, "checkout", "-q", "feat");
        git(d, "merge", "-q", "--no-edit", ...how, "main");
        write(d, "src/auth/login.ts", "export const a = 4;\n");
      }, reg);
    const judged = async (r: ReturnType<typeof rounds>, impact?: Parameters<typeof r.judge>[1], pr?: number) => {
      const fork = git(r.d, "merge-base", "main", r.head);
      const auth = reviewed({ actor: "op@example.com" }, { dir: r.d, base: fork, head: r.head, surface: "auth" }).evidence[0]!;
      return r.judge([r.first, r.round(r.head, [auth])], impact, pr);
    };
    const dropped = await judged(moved("src/billing/guard.ts", ["-s", "ours"]));
    expect(dropped.rc).toBe(3);
    expect(dropped.stderr).toContain("changed on the base and merged in since it was reviewed");
    expect((await judged(moved("docs/a.md", []), undefined, 1)).rc).toBe(0);
    // What the base changed behind a linked door is not readable, so the surface is reviewed again.
    const linked = await judged(moved("docs/a.md", [], registry(`    entrypoints: [${BILLING_DOOR}]\n`)), async () => ({ ingress: [], refusals: [], doors: [{ id: BILLING_DOOR }] }));
    expect(linked.stderr).toContain("left the base elsewhere when it was reviewed");
  });

  // admits: integration: what a review was judged by, and what a merge since brought in, is git history read at run time.
  it("holds the earlier review to what a receipt at the head is held to across the commits since", async () => {
    /** When the carry compares only the surface's own files, a review outlives the skill or policy it was judged by, or a merge nobody verified: observed on the exit per history, with a verified merge of an unrelated base change as the control. */
    const SKILL = "skills/adversarial-review/SKILL.md";
    const since = (edit: (d: string) => void, ...first: [reg?: string, alsoFirst?: (d: string) => void]) => rounds((d) => (edit(d), fixAuth(d)), ...first);
    const commit = (d: string, file: string, body = "x\n") => (write(d, file, body), git(d, "add", "-A"), git(d, "commit", "-q", "-m", file));
    const onMain = (d: string, file: string, body = "x\n") => {
      git(d, "checkout", "-q", "main");
      commit(d, file, body);
      git(d, "update-ref", "refs/remotes/origin/main", "HEAD");
      git(d, "checkout", "-q", "feat");
    };
    const merging = (file: string, from: "main" | "side") => (d: string) => {
      if (from === "main") onMain(d, file);
      else {
        git(d, "checkout", "-q", "-b", "side", "main");
        commit(d, file);
        git(d, "checkout", "-q", "feat");
      }
      git(d, "merge", "-q", "--no-edit", from);
    };
    const POLICY_FILE = "thoughts/policy/p.md";
    /** The target's first-parent chain no longer holds the commit the branch left it at. */
    const rerooted = (d: string) => {
      const root = git(d, "commit-tree", "main^{tree}", "-m", "root");
      const tip = git(d, "commit-tree", "main^{tree}", "-p", root, "-p", "main", "-m", "rerooted");
      git(d, "update-ref", "refs/heads/main", tip);
      git(d, "update-ref", "refs/remotes/origin/main", tip);
      git(d, "merge", "-q", "--no-edit", "main");
    };
    const putBack = (d: string) => (commit(d, SKILL), git(d, "revert", "--no-edit", "HEAD"));
    const judged = (r: ReturnType<typeof rounds>, pr?: number) => {
      const auth = reviewed({ actor: "op@example.com" }, { dir: r.d, base: git(r.d, "merge-base", "main", r.head), head: r.head, surface: "auth" }).evidence[0]!;
      return r.judge([r.first, r.round(r.head, [auth])], undefined, pr);
    };
    const kept = since(merging("docs/a.md", "main"));
    expect((await judged(kept, 1)).rc).toBe(0);
    for (const [r, pr, why] of [
      [kept, undefined, "no verified target"],
      [since((d) => write(d, SKILL, "# weaker\n")), 1, `what it is judged by (${SKILL})`],
      [since(merging(SKILL, "main")), 1, `the target has since changed what it is judged by (${SKILL})`],
      [since((d) => (merging("docs/a.md", "main")(d), onMain(d, "gates.yaml", "schema: gates-policy@2\nrules:\n  - id: r\n    when:\n      paths: [docs/none/**]\n    require: [receipt:smoke-test]\n"))), 1, "the target has since changed what it is judged by (gates.yaml)"],
      [since((d) => (git(d, "branch", "side", "main"), onMain(d, "docs/a.md"), git(d, "checkout", "-q", "side"), commit(d, "docs/b.md"), git(d, "checkout", "-q", "feat"), git(d, "merge", "-q", "--no-edit", "main", "side"))), 1, "more than the target's own commits"],
      [since((d) => (git(d, "checkout", "-q", "-b", "other", "main"), commit(d, "docs/a.md"), git(d, "merge", "-q", "--no-edit", "feat"), git(d, "checkout", "-q", "-B", "feat"))), 1, "not on the head's first-parent history"],
      [since(rerooted), 1, "not on the target's own history"],
      [since(merging("docs/a.md", "side")), 1, "more than the target's own commits"],
      [since(putBack), 1, `the branch has since changed what it is judged by (${SKILL})`],
      [since((d) => (merging("docs/a.md", "main")(d), onMain(d, "src/billing/pay.ts"))), 1, "the target has since changed src/billing/pay.ts, which this change edits"],
      [since((d) => (merging("docs/a.md", "main")(d), onMain(d, POLICY_FILE)), registry().replace("- src/billing/**", "- src/billing/**\n      - thoughts/policy/**"), (d) => write(d, POLICY_FILE, "ours\n")), 1, `the target has since changed ${POLICY_FILE}, which this change edits`],
    ] as const) {
      const out = await judged(r, pr);
      expect({ why, rc: out.rc, carried: out.stdout.includes("@carried") }).toEqual({ why, rc: 3, carried: false });
      expect(out.stderr).toContain(why);
    }
  });

  // admits: integration: a registry the target broke is read only for the carry, at run time.
  it("refuses the carry, and still reads a human sign-off, when the target's registry cannot be read", async () => {
    /** When the unreadable registry stops the whole check, no signature can merge until the base is repaired: observed on the exit and the last row. */
    const r = rounds((d) => {
      git(d, "checkout", "-q", "main");
      write(d, ".claude/surfaces.yml", "surfaces: [\n");
      git(d, "commit", "-qam", "broken");
      git(d, "update-ref", "refs/remotes/origin/main", "HEAD");
      git(d, "checkout", "-q", "feat");
      fixAuth(d);
    });
    const unsigned = await r.judge([r.first, r.second], undefined, 1);
    expect([unsigned.rc, unsigned.stderr.includes("no earlier one stands for it")]).toEqual([3, true]);
    const signed = await r.judge([r.first, r.second, bound("door-signoff", r.head, ISSUE, { authorized: "Pat asked: ship it", evidence: [line("door: merge")] })], undefined, 1);
    expect([signed.rc, signed.stdout.split("\n").at(-2)]).toEqual([0, "@unlock\thuman-signed\tmerge"]);
  });

  // admits: integration: a report and the receipt that carries it can sit on two sides of a merge.
  it("reads an earlier report across a merge of the verified target, as at the head", async () => {
    /** When the earlier report is judged with no target, one accepted across a clean merge later reads head-mismatch: observed on the exit, with an unverified merge as the control. When the surface is compared only from the later commit, a base change to it that the merge brought in is never reviewed. */
    let merged = "";
    const across = (file: string) => rounds((d) => {
      git(d, "checkout", "-q", "main");
      write(d, file, "x\n");
      git(d, "add", "-A");
      git(d, "commit", "-q", "-m", "main moves");
      git(d, "update-ref", "refs/remotes/origin/main", "HEAD");
      git(d, "checkout", "-q", "feat");
      git(d, "merge", "-q", "--no-edit", "main");
      merged = git(d, "rev-parse", "HEAD");
      fixAuth(d);
    });
    const reviewsOf = (r: ReturnType<typeof rounds>) => {
      const auth = reviewed({ actor: "op@example.com" }, { dir: r.d, base: git(r.d, "merge-base", "main", r.head), head: r.head, surface: "auth" }).evidence[0]!;
      return [r.round(merged, [r.on(r.c1, "auth"), r.on(r.c1, "billing")]), r.round(r.head, [auth])];
    };
    const r = across("docs/a.md");
    const reviews = reviewsOf(r);
    const out = await r.judge(reviews, undefined, 1);
    expect({ rc: out.rc, carried: out.stdout.includes("@carried\tadversarial-review\tbilling"), err: out.stderr }).toEqual({ rc: 0, carried: true, err: expect.any(String) });
    expect((await r.judge(reviews)).rc).toBe(3);
    const guarded = across("src/billing/guard.ts");
    const unseen = await guarded.judge(reviewsOf(guarded), undefined, 1);
    expect(unseen.rc).toBe(3);
    expect(unseen.stderr).toContain(`1 path(s) of billing changed since it was reviewed at ${guarded.c1.slice(0, 12)} (src/billing/guard.ts)`);
  });

  // admits: boundary-io: git reads a short sha as a tag or branch of that name first.
  it("compares from the commit a short head_sha was matched to, whatever a tag of that name says", async () => {
    /** When the short sha is handed back to git, a tag of that name moves the comparison to another commit and refuses an unchanged surface: observed on the exit. */
    const r = rounds(fixAuth);
    const short = (e: Report): Report => {
      const report = { ...e.report, target: { ...e.report.target, head_sha: r.c1.slice(0, 12) } };
      return { ...e, report, sha256: reviewReportDigest(report, "") };
    };
    git(r.d, "tag", r.c1.slice(0, 12), `${r.c1}^`);
    const out = await r.judge([r.round(r.c1, [short(r.on(r.c1, "auth")), short(r.on(r.c1, "billing"))]), r.second]);
    expect([out.rc, out.stdout.includes("@carried\tadversarial-review\tbilling")]).toEqual([0, true]);
  });

  // admits: integration: the qualifier a surface owes must bind the report that answers for it.
  it("holds the earlier report to the surface's effort and :clean", async () => {
    /** When the qualifier is judged on the scoped receipt alone, a weaker old review meets a stricter bar: observed on the exit. */
    const max = rounds(fixAuth, registry("", "adversarial-review:max"));
    expect((await max.judge([max.first, max.second])).stderr).toContain("effort high is below required max");
    const clean = rounds(fixAuth, registry("", "adversarial-review:clean"));
    expect((await clean.judge([clean.first, clean.second])).stderr).toContain("is BLOCKING, not PASS");
    const pass = clean.round(clean.c1, [clean.on(clean.c1, "auth"), clean.on(clean.c1, "billing")]);
    expect((await clean.judge([pass, clean.second])).rc).toBe(0);
  });

  // admits: integration: a linked door is reached through code outside the surface's own globs.
  it("does not carry a surface whose linked door the later commits reach", async () => {
    /** When only globs are compared, a change behind the surface's door merges on a review that never saw it: observed on the exit per door fact, read from the reviewed commit. */
    const r = rounds((d) => (fixAuth(d), write(d, "src/other.ts", "y\n")), registry(`    entrypoints: [${BILLING_DOOR}]\n`));
    const since = (door: ChangeDoor | null) => async (req: ChangeImpactRequest): Promise<ChangeImpact> => ({
      ingress: [],
      refusals: [],
      doors: req.base === r.c1 ? (door === null ? [] : [door]) : [{ id: BILLING_DOOR }],
    });
    expect((await r.judge([r.first, r.second], since({ id: BILLING_DOOR }))).rc).toBe(0);
    for (const [door, why] of [
      [{ id: BILLING_DOOR, reaches: "srn:service:shop (src/other.ts)" }, "was changed or reached since"],
      [{ id: BILLING_DOOR, change: "changed" }, "was changed or reached since"],
      [null, "could not be compared"],
    ] as const) {
      const out = await r.judge([r.first, r.second], since(door));
      expect(out.rc).toBe(3);
      expect(out.stderr).toContain(why);
    }
    // A link the pull request itself adds counts too.
    const linked = registry(`    entrypoints: [${BILLING_DOOR}]\n`);
    const added = rounds((d) => (fixAuth(d), write(d, "src/other.ts", "y\n")), registry(), (d) => write(d, ".claude/surfaces.yml", linked));
    const out = await added.judge([added.first, added.second], async () => ({ ingress: [], refusals: [], doors: [{ id: BILLING_DOOR, reaches: "srn:service:shop (src/other.ts)" }] }));
    expect(out.stderr).toContain("was changed or reached since");
  });
});

describe("checkUnlock merge: head-binding of define-future, user_impact, and surface-widen", () => {
  // admits: integration: stale or unbound define-future, user_impact, and surface-widen receipts previously classified newer code commits as two-way or covered widenings; git ancestry and monotonic U-class folding run at runtime.
  it("requires head-bound define-future, user_impact, and surface-widen receipts while keeping thoughts/ notes bound and guarded U2 monotonic", async () => {
    const { d, head, base } = shop();

    // 1. Stale define-future at base fails closed to define-future stale-head even when a head-bound U1 scope receipt exists.
    const staleDf = await unlock(d, { issue: [defineFuture(base, ["door: two-way (+1 -0 ~0)"]), scoped("U1", head)] });
    expect({ rc: staleDf.rc, door: staleDf.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future stale-head" });

    // 2. Unbound file-artifact define-future (no recorded-at PR provenance) fails closed to define-future stale-head,
    // while a file-artifact define-future carrying recorded-at PR provenance passes when paired with a head-bound U1 scope receipt
    // (and alone still fails closed as user-impact stale-head).
    const unboundFileDf = await unlock(d, { issue: [fileReceipt("define-future", ISSUE, { evidence: [line("door: two-way (+1 -0 ~0)")], user_impact: "U1" }), scoped("U1", head)] });
    expect({ rc: unboundFileDf.rc, door: unboundFileDf.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future stale-head" });
    const boundFileDf = fileReceipt("define-future", ISSUE, {
      evidence: [line("door: two-way (+1 -0 ~0)"), line(`recorded-at: repo=acme/shop head=${head} branch=feat`)],
      user_impact: "U1",
    });
    const fileDf = await unlock(d, { issue: [boundFileDf, scoped("U1", head)] });
    expect({ rc: fileDf.rc, door: fileDf.stdout.split("\n")[0], last: fileDf.stdout.split("\n").at(-2) }).toEqual({
      rc: 0,
      door: `@door\ttwo-way\tdefine-future, rung ${AUTO} (U1:auth)`,
      last: "@unlock\tnot-needed\tmerge",
    });
    const fileDfAlone = await unlock(d, { issue: [boundFileDf] });
    expect({ rc: fileDfAlone.rc, door: fileDfAlone.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tuser-impact stale-head" });

    // 3. Stale or file-artifact user_impact with no head-bound classification fails closed to user-impact stale-head.
    const staleImpact = await unlock(d, { issue: [scoped("U1", base)] });
    expect({ rc: staleImpact.rc, door: staleImpact.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tuser-impact stale-head" });
    const fileImpact = await unlock(d, { issue: [fileReceipt("understand-scope", ISSUE, { user_impact: "U1" })] });
    expect({ rc: fileImpact.rc, door: fileImpact.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tuser-impact stale-head" });

    // 4. BLOCKING or drifted user_impact at head cannot establish two-way.
    const blockingImpact = await unlock(d, { issue: [bound("understand-scope", head, ISSUE, { verdict: "BLOCKING", user_impact: "U0" })] });
    expect({ rc: blockingImpact.rc, door: blockingImpact.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tuser-impact stale-head" });
    const driftedImpact = await unlock(d, {
      issue: [
        {
          ...bound("understand-scope", head, ISSUE, { user_impact: "U0" }),
          artifact: { _tag: "git", repo: "acme/shop", ref: "feat", commit: head, path: "review.md", sha256: sha256Hex("tampered") },
        },
      ],
    });
    expect({ rc: driftedImpact.rc, door: driftedImpact.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tuser-impact stale-head" });

    // 4b. Symbolic refs ("HEAD") and short SHAs in artifact.commit fail closed at schema decode AND in commitBoundToHead.
    const directGit = liveGit({ PATH: process.env.PATH, HOME: home });
    for (const sym of ["HEAD", head.slice(0, 12)]) {
      const symDf = await unlock(d, { issue: [defineFuture(sym, ["door: two-way (+1 -0 ~0)"]), scoped("U1", head)] });
      expect({ rc: symDf.rc, mismatch: symDf.stderr.includes("does not decode under the gates contract") }, sym).toEqual({ rc: 3, mismatch: true });
      const symImpact = await unlock(d, { issue: [scoped("U1", sym)] });
      expect({ rc: symImpact.rc, mismatch: symImpact.stderr.includes("does not decode under the gates contract") }, sym).toEqual({ rc: 3, mismatch: true });
      expect((await commitBoundToHead(directGit, d, sym, head)).bound, sym).toBe(false);
    }

    // 4c. Valid SKIPPED define-future (even with a file artifact) defers cleanly to a head-bound user_impact receipt.
    const skippedDf = fileReceipt("define-future", ISSUE, { verdict: "SKIPPED", authorized: "Pat asked: no graph delta", reason: "no graph estate here" });
    const deferredTwoWay = await unlock(d, { issue: [skippedDf, scoped("U1", head)] });
    expect({ rc: deferredTwoWay.rc, door: deferredTwoWay.stdout.split("\n")[0], last: deferredTwoWay.stdout.split("\n").at(-2) }).toEqual({
      rc: 0,
      door: `@door\ttwo-way\trung ${AUTO} (U1:auth)`,
      last: "@unlock\tnot-needed\tmerge",
    });

    // 5. Monotonic U2 guarding across commits: stale U2 at base cannot be lowered by ungranted or stale human-granted U0, only by a head-bound human-granted U0.
    const u2Floor = `active: strict\n\n## strict\nStrict U2\n- U2 stays held.\n\`\`\`yaml\npolicy:\n  signoff: { one-way: human, two-way: self }\n  ceilings:\n    U2: ${HUMAN_BEFORE}\n\`\`\`\n`;
    const staleU2Ungranted = await unlock(d, { issue: [scoped("U2", base), scoped("U0", head)], doctrineText: u2Floor });
    expect({ rc: staleU2Ungranted.rc, door: staleU2Ungranted.stdout.split("\n")[0] }).toEqual({ rc: 3, door: `@door\tone-way\trung ${HUMAN_BEFORE} (U2:auth)` });

    const staleHumanLower = await unlock(d, {
      issue: [scoped("U2", base), bound("plan-review", base, ISSUE, { user_impact: "U0", authorized: "Pat asked: U0 at base" }), scoped("U0", head)],
      doctrineText: u2Floor,
    });
    expect({ rc: staleHumanLower.rc, door: staleHumanLower.stdout.split("\n")[0] }).toEqual({ rc: 3, door: `@door\tone-way\trung ${HUMAN_BEFORE} (U2:auth)` });

    const headHumanLower = await unlock(d, {
      issue: [scoped("U2", base), scoped("U0", head), bound("plan-review", head, ISSUE, { user_impact: "U0", authorized: "Pat asked: U0 at head" })],
      doctrineText: u2Floor,
    });
    expect({ rc: headHumanLower.rc, door: headHumanLower.stdout.split("\n")[0], last: headHumanLower.stdout.split("\n").at(-2) }).toEqual({
      rc: 0,
      door: `@door\ttwo-way\trung ${AUTO} (U0:auth)`,
      last: "@unlock\tnot-needed\tmerge",
    });

    // 6. A thoughts/-only commit after head keeps earlier define-future and user_impact bound.
    write(d, "thoughts/shared/note.md", "# note\n");
    git(d, "add", "thoughts/shared/note.md");
    git(d, "commit", "-q", "-m", "add gate note");
    const afterNote = git(d, "rev-parse", "HEAD");
    const stillBound = await unlock(d, { issue: [defineFuture(head, ["door: two-way (+1 -0 ~0)"])], headSha: afterNote });
    expect({ rc: stillBound.rc, last: stillBound.stdout.split("\n").at(-2) }).toEqual({ rc: 0, last: "@unlock\tnot-needed\tmerge" });

    // 7. surface-widen must be bound to head: file-artifact and stale-commit receipts report stale-head / uncovered, while a head-bound receipt covers the wider row.
    const widened = shop(REGISTRY(), (dir) => {
      write(dir, ".claude/surfaces.yml", REGISTRY().replace("      - src/auth/**\n", "      - src/auth/login.ts\n"));
    });
    const widenRow = "surface\tauth\tpaths\twider\tremoved src/auth/**; added src/auth/login.ts\n";
    const widenFile = join(tmp({ "widen.md": widenRow }), "widen.md");
    const fileWiden = await unlock(widened.d, {
      issue: [
        {
          schema: "gate-receipt@v2",
          gate: "surface-widen",
          issue: ISSUE,
          verdict: "PASS",
          authorized: "Pat asked: widen",
          artifact: { _tag: "file", path: widenFile, sha256: sha256Hex(widenRow) },
          actor: "op@example.com",
          evidence: [],
          recorded_at: "2026-11-20T08:00:00.000Z",
        },
      ],
    });
    expect(fileWiden.rc).toBe(3);
    expect(fileWiden.stderr).toContain("without a human surface-widen receipt covering them (stale-head");

    write(widened.d, "thoughts/widen.md", widenRow);
    git(widened.d, "add", "thoughts/widen.md");
    git(widened.d, "commit", "-q", "-m", "commit widen rows");
    const widenCommit = git(widened.d, "rev-parse", "HEAD");
    const boundWiden = await unlock(widened.d, {
      headSha: widenCommit,
      issue: [
        {
          schema: "gate-receipt@v2",
          gate: "surface-widen",
          issue: ISSUE,
          verdict: "PASS",
          authorized: "Pat asked: widen",
          artifact: { _tag: "git", repo: "acme/shop", ref: "feat", commit: widenCommit, path: "thoughts/widen.md", sha256: sha256Hex(widenRow) },
          actor: "op@example.com",
          evidence: [],
          recorded_at: "2026-11-20T08:00:00.000Z",
        },
      ],
    });
    expect(boundWiden.rc).toBe(3);
    expect(boundWiden.stderr).not.toContain("without a human surface-widen receipt covering them");

    // A thoughts/-only commit after surface-widen keeps it bound to head.
    write(widened.d, "thoughts/after-widen-note.md", "# note\n");
    git(widened.d, "add", "thoughts/after-widen-note.md");
    git(widened.d, "commit", "-q", "-m", "note after widen");
    const noteAfterWiden = git(widened.d, "rev-parse", "HEAD");
    const boundAfterNote = await unlock(widened.d, {
      headSha: noteAfterWiden,
      issue: [
        {
          schema: "gate-receipt@v2",
          gate: "surface-widen",
          issue: ISSUE,
          verdict: "PASS",
          authorized: "Pat asked: widen",
          artifact: { _tag: "git", repo: "acme/shop", ref: "feat", commit: widenCommit, path: "thoughts/widen.md", sha256: sha256Hex(widenRow) },
          actor: "op@example.com",
          evidence: [],
          recorded_at: "2026-11-20T08:00:00.000Z",
        },
      ],
    });
    expect(boundAfterNote.rc).toBe(3);
    expect(boundAfterNote.stderr).not.toContain("without a human surface-widen receipt covering them");

    // A later code commit invalidates the earlier surface-widen receipt.
    write(widened.d, "src/other.ts", "changed after widen\n");
    git(widened.d, "add", "src/other.ts");
    git(widened.d, "commit", "-q", "-m", "code after widen");
    const afterWiden = git(widened.d, "rev-parse", "HEAD");
    const staleWiden = await unlock(widened.d, {
      headSha: afterWiden,
      issue: [
        {
          schema: "gate-receipt@v2",
          gate: "surface-widen",
          issue: ISSUE,
          verdict: "PASS",
          authorized: "Pat asked: widen",
          artifact: { _tag: "git", repo: "acme/shop", ref: "feat", commit: widenCommit, path: "thoughts/widen.md", sha256: sha256Hex(widenRow) },
          actor: "op@example.com",
          evidence: [],
          recorded_at: "2026-11-20T08:00:00.000Z",
        },
      ],
    });
    expect(staleWiden.rc).toBe(3);
    expect(staleWiden.stderr).toContain("without a human surface-widen receipt covering them (stale-head");
  });
});

describe("unlockBar qualifier union and judgeGate compound qualifiers", () => {
  // admits: algorithmic: unlockBar previously shadowed stricter posture review qualifiers by base name and judgeGate discarded compound qualifier tails via split(":"); qualifier grammar is runtime string parsing no type checks.
  it("unions stricter and unknown posture review qualifiers without shadowing while deduplicating covered bare or weaker effort gates", () => {
    const bareSurf = { name: "auth", one_way_unlock: { merge: ["adversarial-review"] as const } };
    expect(unlockBar(bareSurf, "merge", undefined, ["adversarial-review:high"]).gates).toEqual(["adversarial-review", "adversarial-review:high", "posture-check"]);
    expect(unlockBar(bareSurf, "merge", undefined, ["adversarial-review:clean"]).gates).toEqual(["adversarial-review", "adversarial-review:clean", "posture-check"]);
    expect(unlockBar(bareSurf, "merge", undefined, ["adversarial-review"]).gates).toEqual(["adversarial-review", "posture-check"]);

    const lowSurf = { name: "auth", one_way_unlock: { merge: ["adversarial-review:low"] as const } };
    expect(unlockBar(lowSurf, "merge", undefined, ["adversarial-review:high", "adversarial-review:clean"]).gates).toEqual([
      "adversarial-review:low",
      "adversarial-review:high",
      "adversarial-review:clean",
      "posture-check",
    ]);

    const maxSurf = { name: "auth", one_way_unlock: { merge: ["adversarial-review:max"] as const } };
    expect(unlockBar(maxSurf, "merge", undefined, ["adversarial-review", "adversarial-review:high"]).gates).toEqual(["adversarial-review:max", "posture-check"]);
    expect(unlockBar(maxSurf, "merge", undefined, ["adversarial-review:clean"]).gates).toEqual(["adversarial-review:max", "adversarial-review:clean", "posture-check"]);
    expect(unlockBar(maxSurf, "merge", undefined, ["adversarial-review:high:clean", "adversarial-review:clean:bogus"]).gates).toEqual([
      "adversarial-review:max",
      "adversarial-review:high:clean",
      "adversarial-review:clean:bogus",
      "posture-check",
    ]);

    const cleanSurf = { name: "auth", one_way_unlock: { merge: ["adversarial-review:clean"] as const } };
    expect(unlockBar(cleanSurf, "merge", undefined, ["adversarial-review:low"]).gates).toEqual(["adversarial-review:clean", "adversarial-review:low", "posture-check"]);

    const lrSurf = { name: "auth", one_way_unlock: { merge: ["linear-review"] as const } };
    expect(unlockBar(lrSurf, "merge", undefined, ["linear-review:clean"]).gates).toEqual(["linear-review", "linear-review:clean", "posture-check"]);
    const lrCleanSurf = { name: "auth", one_way_unlock: { merge: ["linear-review:clean"] as const } };
    expect(unlockBar(lrCleanSurf, "merge", undefined, ["linear-review:max", "linear-review:clean:bogus"]).gates).toEqual([
      "linear-review:clean",
      "linear-review:max",
      "linear-review:clean:bogus",
      "posture-check",
    ]);
  });

  // admits: integration: judgeGate must fail closed as unjudged on compound qualifiers (:high:clean, :clean:bogus) instead of truncating at the second colon and passing.
  it("fails closed as unjudged on compound qualifiers in checkUnlock", async () => {
    const { d, head, base } = shop();
    const oneWay = defineFuture(head, ["door: one-way (+0 -1 ~0)"], { authorized: "Pat asked: drop it" });
    const review = reviewed(bound("adversarial-review", head), { dir: d, base, head, surface: "auth" });
    const lr = fileReceipt("linear-review", ISSUE, { evidence: [line(`pr: 7 @ ${head}`)] });
    const baseDoc = readDoctrine(POSTURE("{ one-way: human, two-way: self, unlock: on }"));

    for (const badGate of ["adversarial-review:high:clean", "adversarial-review:clean:bogus", "linear-review:clean:bogus"]) {
      const compoundDoc = {
        ...baseDoc,
        postures: baseDoc.postures.map((p) => ({
          ...p,
          policy: {
            ...p.policy,
            signoff: { "one-way": "human" as const, "two-way": "self" as const, unlock: "on" as const, raise: { auth: { merge: [badGate] } } },
          },
        })),
      };
      const r = await unlock(d, {
        doctrineRead: compoundDoc,
        issue: [oneWay, review, lr, bound("posture-check", head)],
        ledger: UNLOCKED(head).ledger,
        pr: 7,
      });
      expect(r.rc, badGate).toBe(3);
      expect(r.stdout, badGate).toContain(`${badGate}\tunjudged\tPASS\n`);
      expect(r.stdout, badGate).toEndWith("@unlock\thuman\tmerge\n");
    }

    // End-to-end: repo lists adversarial-review:low while posture raises adversarial-review:high and :clean; a low-effort or AMENDED report must fail closed, and a high-effort PASS unlocks.
    const lowRepo = shop(REGISTRY().replace("merge: [adversarial-review]", "merge: [adversarial-review:low]"));
    const lowOneWay = defineFuture(lowRepo.head, ["door: one-way (+0 -1 ~0)"], { authorized: "Pat asked: drop it" });
    const raiseDoc = POSTURE("{ one-way: human, two-way: self, unlock: on, raise: { auth: { merge: [adversarial-review:high, adversarial-review:clean] } } }").replace(
      "policy:\n",
      "policy:\n  review: { mechanism: none, one-way: adversarial-review }\n",
    );
    const lowReport = reviewed(bound("adversarial-review", lowRepo.head), { dir: lowRepo.d, base: lowRepo.base, head: lowRepo.head, surface: "auth", effort: "low" });
    const tooLow = await unlock(lowRepo.d, {
      doctrineText: raiseDoc,
      issue: [lowOneWay, lowReport, bound("posture-check", lowRepo.head)],
      ledger: UNLOCKED(lowRepo.head).ledger,
    });
    expect(tooLow.rc).toBe(3);
    expect(tooLow.stdout).toContain("adversarial-review:high\tblocking\tPASS\n");
    expect(tooLow.stdout).toEndWith("@unlock\thuman\tmerge\n");

    const amendedHigh = reviewed(bound("adversarial-review", lowRepo.head, ISSUE, { verdict: "AMENDED" }), {
      dir: lowRepo.d,
      base: lowRepo.base,
      head: lowRepo.head,
      surface: "auth",
      effort: "high",
    });
    const notClean = await unlock(lowRepo.d, {
      doctrineText: raiseDoc,
      issue: [lowOneWay, amendedHigh, bound("posture-check", lowRepo.head)],
      ledger: UNLOCKED(lowRepo.head).ledger,
    });
    expect(notClean.rc).toBe(3);
    expect(notClean.stdout).toContain("adversarial-review:clean\tnot-clean\tAMENDED\n");
    expect(notClean.stdout).toEndWith("@unlock\thuman\tmerge\n");

    const passHigh = reviewed(bound("adversarial-review", lowRepo.head), {
      dir: lowRepo.d,
      base: lowRepo.base,
      head: lowRepo.head,
      surface: "auth",
      effort: "high",
    });
    const unlockedHigh = await unlock(lowRepo.d, {
      doctrineText: raiseDoc,
      issue: [lowOneWay, passHigh, bound("posture-check", lowRepo.head)],
      ledger: UNLOCKED(lowRepo.head).ledger,
    });
    expect(unlockedHigh.rc).toBe(0);
    expect(unlockedHigh.stdout).toContain("adversarial-review:high\tpass\tPASS\n");
    expect(unlockedHigh.stdout).toContain("adversarial-review:clean\tpass\tPASS\n");
    expect(unlockedHigh.stdout).toEndWith("@unlock\tunlocked\tmerge\n");
  });
});

describe("checkUnlock merge: define-future PR binding and gate-unlock-human remediation", () => {
  // admits: integration: a passing define-future recorded on a verified git-dir note, an earlier PR commit before implementation commits, or a PR commit before merging base previously fell back to one-way as stale-head; git ancestry against fork..head runs at runtime.
  it("accepts verified git-dir notes, older PR commits, and post-merge PR commits for define-future while keeping drifted notes and base/off-branch/wrong-repo commits refused", async () => {
    const { d, base } = shop();

    // Commit 1 on PR branch: planning note committed early.
    write(d, "thoughts/define-future.md", "# define-future\nempty delta\n");
    git(d, "add", "thoughts/define-future.md");
    git(d, "commit", "-q", "-m", "planning define-future");
    const planCommit = git(d, "rev-parse", "HEAD");
    const planSha = sha256Hex("# define-future\nempty delta\n");
    const planDf = {
      schema: "gate-receipt@v2",
      gate: "define-future",
      issue: ISSUE,
      verdict: "PASS",
      artifact: { _tag: "git" as const, repo: "acme/shop", ref: "feat", commit: planCommit, path: "thoughts/define-future.md", sha256: planSha },
      actor: "op@example.com",
      evidence: [line("door: two-way (+0 -0 ~0)")],
      recorded_at: "2026-11-20T08:00:00.000Z",
    };

    // Commit 2 on PR branch: implementation commit touching auth surface.
    write(d, "src/auth/login.ts", "export const a = 3;\n");
    git(d, "add", "src/auth/login.ts");
    git(d, "commit", "-q", "-m", "implement change");
    const implHead = git(d, "rev-parse", "HEAD");

    // 1. Older PR commit define-future passes as two-way when paired with head-bound U1 scope.
    const olderPr = await unlock(d, { issue: [planDf, scoped("U1", implHead)], headSha: implHead });
    expect({ rc: olderPr.rc, door: olderPr.stdout.split("\n")[0], last: olderPr.stdout.split("\n").at(-2) }).toEqual({
      rc: 0,
      door: `@door\ttwo-way\tdefine-future, rung ${AUTO} (U1:auth)`,
      last: "@unlock\tnot-needed\tmerge",
    });

    // 2. Verified note under <git-dir>/eris/ with recorded-at PR provenance (live file and deleted live file with carried copy) passes as two-way,
    // while a file-backed define-future with no recorded-at provenance, an older slice's base/off-branch recorded-at, or a wrong repo fails closed.
    const gitDirNote = join(d, ".git", "eris", "define-future.md");
    const noteBody = "# define-future\ndoor: two-way\n";
    mkdirSync(join(d, ".git", "eris"), { recursive: true });
    writeFileSync(gitDirNote, noteBody);
    const liveNoteDf = {
      schema: "gate-receipt@v2",
      gate: "define-future",
      issue: ISSUE,
      verdict: "PASS",
      artifact: { _tag: "file" as const, path: gitDirNote, sha256: sha256Hex(noteBody) },
      actor: "op@example.com",
      evidence: [line("door: two-way (+0 -0 ~0)"), line(`recorded-at: repo=acme/shop head=${planCommit} branch=feat`)],
      recorded_at: "2026-11-20T08:00:00.000Z",
    };
    const fromGitDir = await unlock(d, { issue: [liveNoteDf, scoped("U1", implHead)], headSha: implHead });
    expect({ rc: fromGitDir.rc, door: fromGitDir.stdout.split("\n")[0], last: fromGitDir.stdout.split("\n").at(-2) }).toEqual({
      rc: 0,
      door: `@door\ttwo-way\tdefine-future, rung ${AUTO} (U1:auth)`,
      last: "@unlock\tnot-needed\tmerge",
    });

    // Unbound file-backed receipt (no recorded-at provenance) fails closed as define-future stale-head.
    const unboundNoteDf = { ...liveNoteDf, evidence: [line("door: two-way (+0 -0 ~0)")] };
    const unboundNoteRes = await unlock(d, { issue: [unboundNoteDf, scoped("U1", implHead)], headSha: implHead });
    expect({ rc: unboundNoteRes.rc, door: unboundNoteRes.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future stale-head" });
    expect(unboundNoteRes.stderr).toContain("recorded-at");

    // File-backed receipt from an earlier slice already on base fails closed as define-future stale-head.
    const baseNoteDf = {
      ...liveNoteDf,
      evidence: [line("door: two-way (+0 -0 ~0)"), line(`recorded-at: repo=acme/shop head=${base} branch=slice-1`)],
    };
    const baseNoteRes = await unlock(d, { issue: [baseNoteDf, scoped("U1", implHead)], headSha: implHead });
    expect({ rc: baseNoteRes.rc, door: baseNoteRes.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future stale-head" });
    expect(baseNoteRes.stderr).toContain("already on the base");

    // File-backed receipt from another repo fails closed as define-future stale-head.
    const wrongRepoNoteDf = {
      ...liveNoteDf,
      evidence: [line("door: two-way (+0 -0 ~0)"), line(`recorded-at: repo=other/repo head=${planCommit} branch=feat`)],
    };
    const wrongRepoNoteRes = await unlock(d, { issue: [wrongRepoNoteDf, scoped("U1", implHead)], headSha: implHead });
    expect({ rc: wrongRepoNoteRes.rc, door: wrongRepoNoteRes.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future stale-head" });
    expect(wrongRepoNoteRes.stderr).toContain("recorded on repo other/repo, not acme/shop");

    // Stored/carried copy after live git-dir file is deleted also passes when recorded-at is in fork..head.
    rmSync(gitDirNote);
    const copyNoteDf = {
      ...liveNoteDf,
      artifact: { ...liveNoteDf.artifact, copy: gzipCopy(noteBody) },
    };
    const fromCopy = await unlock(d, { issue: [copyNoteDf, scoped("U1", implHead)], headSha: implHead });
    expect({ rc: fromCopy.rc, door: fromCopy.stdout.split("\n")[0], last: fromCopy.stdout.split("\n").at(-2) }).toEqual({
      rc: 0,
      door: `@door\ttwo-way\tdefine-future, rung ${AUTO} (U1:auth)`,
      last: "@unlock\tnot-needed\tmerge",
    });

    // 3. Drifted/unverified file-artifact define-future fails closed as define-future drift.
    const driftedNoteDf = await unlock(d, { issue: [liveNoteDf, scoped("U1", implHead)], headSha: implHead });
    expect({ rc: driftedNoteDf.rc, door: driftedNoteDf.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future drift" });
    expect(driftedNoteDf.stderr).toContain("define-future: drift");
    expect(driftedNoteDf.stderr).toContain(`eris gate record define-future --issue ${ISSUE}`);

    // 4. Post-merge PR commit: advance main, merge main into feat; planCommit is still in fork..head.
    git(d, "checkout", "-q", "main");
    write(d, "src/unrelated.ts", "export const u = 1;\n");
    git(d, "add", "src/unrelated.ts");
    git(d, "commit", "-q", "-m", "advance main");
    git(d, "update-ref", "refs/remotes/origin/main", "HEAD");
    const newMain = git(d, "rev-parse", "HEAD");
    git(d, "checkout", "-q", "feat");
    git(d, "merge", "-q", "--no-edit", "main");
    const mergedHead = git(d, "rev-parse", "HEAD");
    const postMerge = await unlock(d, { issue: [planDf, scoped("U1", mergedHead)], base: newMain, headSha: mergedHead });
    expect({ rc: postMerge.rc, door: postMerge.stdout.split("\n")[0], last: postMerge.stdout.split("\n").at(-2) }).toEqual({
      rc: 0,
      door: `@door\ttwo-way\tdefine-future, rung ${AUTO} (U1:auth)`,
      last: "@unlock\tnot-needed\tmerge",
    });

    // 5. Commit already on base (at fork or earlier) fails closed as define-future stale-head.
    const baseDf = await unlock(d, { issue: [defineFuture(base, ["door: two-way (+0 -0 ~0)"]), scoped("U1", mergedHead)], base: newMain, headSha: mergedHead });
    expect({ rc: baseDf.rc, door: baseDf.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future stale-head" });
    expect(baseDf.stderr).toContain("already on the base");
    expect(baseDf.stderr).toContain("fell back to one-way");
    expect(baseDf.stderr).toContain(`eris gate record define-future --issue ${ISSUE}`);

    // 6. Off-branch commit fails closed as define-future stale-head.
    git(d, "checkout", "-q", "-b", "other-branch", newMain);
    write(d, "thoughts/define-future.md", "# other\n");
    git(d, "add", "thoughts/define-future.md");
    git(d, "commit", "-q", "-m", "off-branch df");
    const offCommit = git(d, "rev-parse", "HEAD");
    git(d, "checkout", "-q", "feat");
    const offDf = {
      ...planDf,
      artifact: { _tag: "git" as const, repo: "acme/shop", ref: "other-branch", commit: offCommit, path: "thoughts/define-future.md", sha256: sha256Hex("# other\n") },
    };
    const offRes = await unlock(d, { issue: [offDf, scoped("U1", mergedHead)], base: newMain, headSha: mergedHead });
    expect({ rc: offRes.rc, door: offRes.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future stale-head" });
    expect(offRes.stderr).toContain("not an ancestor of the head");

    // 6b. File-backed receipt with off-branch/squashed older slice recorded-at also fails closed as stale-head.
    const offNoteDf = {
      ...copyNoteDf,
      evidence: [line("door: two-way (+0 -0 ~0)"), line(`recorded-at: repo=acme/shop head=${offCommit} branch=other-branch`)],
    };
    const offNoteRes = await unlock(d, { issue: [offNoteDf, scoped("U1", mergedHead)], base: newMain, headSha: mergedHead });
    expect({ rc: offNoteRes.rc, door: offNoteRes.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future stale-head" });
    expect(offNoteRes.stderr).toContain("not an ancestor of the head");

    // 6c. End-to-end: `eris gate record define-future` on a <git-dir>/eris/ file attaches `recorded-at:` provenance,
    // which passes on the recording slice and fails closed on a later slice after the first slice merges to main.
    const recNote = join(d, ".git", "eris", "recorded-df.md");
    writeFileSync(recNote, "# recorded define-future\n");
    const recRes = await runGate(["record", "define-future", "--issue", ISSUE, "--verdict", "PASS", "--artifact", recNote, "--evidence", "door: two-way (+0 -0 ~0)", "--actor", "op@example.com"], d);
    expect(recRes.code).toBe(0);
    const recordedDf = store[ISSUE]!.at(-1)!.payload as Record<string, unknown>;
    const sameSliceRes = await unlock(d, { issue: [recordedDf, scoped("U1", mergedHead)], base: newMain, headSha: mergedHead });
    expect({ rc: sameSliceRes.rc, door: sameSliceRes.stdout.split("\n")[0], last: sameSliceRes.stdout.split("\n").at(-2) }).toEqual({
      rc: 0,
      door: `@door\ttwo-way\tdefine-future, rung ${AUTO} (U1:auth)`,
      last: "@unlock\tnot-needed\tmerge",
    });
    // Merge slice 1 into main and start slice 2 on the same issue: slice 1's file-backed define-future MUST NOT satisfy slice 2.
    git(d, "checkout", "-q", "main");
    git(d, "merge", "-q", "--no-edit", "feat");
    git(d, "update-ref", "refs/remotes/origin/main", "HEAD");
    const afterSlice1Main = git(d, "rev-parse", "HEAD");
    git(d, "checkout", "-q", "-b", "slice-2");
    write(d, "src/auth/login.ts", "export const a = 4;\n");
    git(d, "add", "src/auth/login.ts");
    git(d, "commit", "-q", "-m", "slice 2 change");
    const slice2Head = git(d, "rev-parse", "HEAD");
    const crossSliceRes = await unlock(d, { issue: [recordedDf, scoped("U1", slice2Head)], base: afterSlice1Main, headSha: slice2Head });
    expect({ rc: crossSliceRes.rc, door: crossSliceRes.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future stale-head" });
    expect(crossSliceRes.stderr).toContain("already on the base");
    git(d, "checkout", "-q", "feat");

    // 7. Wrong repo fails closed as define-future stale-head.
    const wrongRepoDf = {
      ...planDf,
      artifact: { ...planDf.artifact, repo: "other/repo", copy: gzipCopy("# define-future\nempty delta\n") },
    };
    const wrongRepoRes = await unlock(d, { issue: [wrongRepoDf, scoped("U1", mergedHead)], base: newMain, headSha: mergedHead });
    expect({ rc: wrongRepoRes.rc, door: wrongRepoRes.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future stale-head" });
    expect(wrongRepoRes.stderr).toContain("recorded on repo other/repo, not acme/shop");

    // 8. Monotonic one-way history still holds even with a later verified file-artifact or older-PR define-future.
    const histOneWay = await unlock(d, {
      issue: [fileReceipt("define-future", ISSUE, { evidence: [line("door: one-way (+0 -1 ~0)")], authorized: "Pat asked: drop it" }), copyNoteDf, scoped("U1", mergedHead)],
      base: newMain,
      headSha: mergedHead,
    });
    expect({ rc: histOneWay.rc, door: histOneWay.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future history" });
  });

  // admits: integration: a stale define-future fallback to one-way must still unlock when the full one-way bar passes, and gate-unlock-human must print exact, tailored fix lines without unrelated advice.
  it("unlocks a full one-way bar despite define-future stale-head, and tailors gate-unlock-human fix lines to the actual failure", async () => {
    const { d, head, base } = shop();
    const green = UNLOCKED(head);
    const review = reviewed(bound("adversarial-review", head), { dir: d, base, head, surface: "auth" });

    // 1. Stale define-future falls back to one-way, yet full one-way bar unlocks cleanly (doorWhy must not block unlock).
    const fullBar = await unlock(d, {
      ...green,
      issue: [defineFuture(base, ["door: two-way (+0 -0 ~0)"]), scoped("U1", head), review, bound("posture-check", head)],
    });
    expect({ rc: fullBar.rc, door: fullBar.stdout.split("\n")[0], last: fullBar.stdout.split("\n").at(-2) }).toEqual({
      rc: 0,
      door: "@door\tone-way\tdefine-future stale-head",
      last: "@unlock\tunlocked\tmerge",
    });

    // 2. Unclassified and user-impact stale-head merges name user-impact fallback + exact understand-scope command using `--impact` (never `--user-impact`) + real issue key (not <KEY>).
    const unclassified = await unlock(d, { issue: [] });
    expect(unclassified.rc).toBe(3);
    expect(unclassified.stderr).toContain(`--issue ${ISSUE}`);
    expect(unclassified.stderr).not.toContain("--issue <KEY>");
    expect(unclassified.stderr).toContain("user-impact: unclassified");
    expect(unclassified.stderr).toContain(`eris gate record understand-scope --issue ${ISSUE} --verdict PASS --artifact <committed-note-on-pr-branch> --impact U1`);
    expect(unclassified.stderr).not.toContain("--user-impact");
    expect(unclassified.stderr).toContain("set signoff.unlock: on");

    const staleImpact = await unlock(d, { issue: [scoped("U1", base)] });
    expect(staleImpact.rc).toBe(3);
    expect(staleImpact.stderr).toContain("user-impact: stale-head");
    expect(staleImpact.stderr).toContain(`eris gate record understand-scope --issue ${ISSUE} --verdict PASS --artifact <committed-note-on-pr-branch> --impact U1`);
    expect(staleImpact.stderr).not.toContain("--user-impact");

    // 2b. Missing --announce guidance preserves original action-required and non-default flags (--target, --effect-kind, --base, --pr, --repo, --head-sha, --registry).
    const deployReg = `surfaces:
  auth:
    paths:
      - src/auth/**
    one_way_unlock:
      merge: [adversarial-review]
      deploy: [adversarial-review]
      effect: [adversarial-review]
    ledger: ${LEDGER}
    change_budget: 2
${REVIEW_SKILLS}`;
    const deployShop = shop(deployReg);
    const deployReview = reviewed(bound("adversarial-review", deployShop.head), { dir: deployShop.d, base: deployShop.base, head: deployShop.head, surface: "auth" });
    const deployAnnounce = await unlock(deployShop.d, {
      action: "deploy",
      target: "acme/shop",
      base: deployShop.base,
      repo: "acme/shop",
      headSha: deployShop.head,
      registry: ".claude/surfaces.yml",
      registryExplicit: true,
      doctrineText: POSTURE("{ one-way: human, two-way: self, unlock: on }"),
      issue: [deployReview, bound("posture-check", deployShop.head)],
      ledger: [fileReceipt("audit-surfaces", LEDGER)],
    });
    expect(deployAnnounce.rc).toBe(3);
    expect(deployAnnounce.stderr).toContain(
      `eris gate check --issue ${ISSUE} --unlock deploy --target acme/shop --base ${deployShop.base} --repo acme/shop --head-sha ${deployShop.head} --registry .claude/surfaces.yml --announce`,
    );

    const effectAnnounce = await unlock(deployShop.d, {
      action: "effect",
      effectKind: "cache-warm",
      base: "origin/main",
      headSha: deployShop.head,
      doctrineText: POSTURE("{ one-way: human, two-way: self, unlock: on }"),
      issue: [deployReview, bound("posture-check", deployShop.head)],
      ledger: [fileReceipt("audit-surfaces", LEDGER)],
    });
    expect(effectAnnounce.rc).toBe(3);
    expect(effectAnnounce.stderr).toContain(
      `eris gate check --issue ${ISSUE} --unlock effect --effect-kind cache-warm --head-sha ${deployShop.head} --announce`,
    );

    const mergeAnnounce = await unlock(d, {
      action: "merge",
      pr: 42,
      base: "origin/main",
      repo: "acme/shop",
      headSha: head,
      doctrineText: POSTURE("{ one-way: human, two-way: self, unlock: on }"),
      issue: [defineFuture(base, ["door: two-way (+0 -0 ~0)"]), scoped("U1", head), review, bound("posture-check", head)],
      ledger: [fileReceipt("audit-surfaces", LEDGER)],
    });
    expect(mergeAnnounce.rc).toBe(3);
    expect(mergeAnnounce.stderr).toContain(
      `eris gate check --issue ${ISSUE} --unlock merge --pr 42 --repo acme/shop --head-sha ${head} --announce`,
    );

    // 3. Under mandateActive: true, human door-signoff fix line uses --mandate <handle> instead of --authorized.
    listingExtra = { mandate_active: true };
    const mandateRes = await unlock(d, { issue: [defineFuture(base, ["door: two-way (+0 -0 ~0)"]), scoped("U1", head)] });
    expect(mandateRes.rc).toBe(3);
    expect(mandateRes.stderr).toContain("--mandate <handle>");
    expect(mandateRes.stderr).not.toContain('--authorized "');
    listingExtra = {};

    // 4. Two-way merge held by signoff.two-way: human omits unrelated signoff.unlock: on and audit-surfaces advice.
    const twoWayHeld = await unlock(d, {
      issue: [defineFuture(head, ["door: two-way (+0 -0 ~0)"])],
      doctrineText: POSTURE("{ one-way: human, two-way: human }"),
    });
    expect(twoWayHeld.rc).toBe(3);
    expect(twoWayHeld.stderr).toContain("signoff.two-way: human");
    expect(twoWayHeld.stderr).not.toContain("set signoff.unlock: on");
    expect(twoWayHeld.stderr).not.toContain("re-run the surface audit");

    // 5. Locked two-way surface names 'eris surface unlock <surface>' without unrelated signoff.unlock: on or audit-surfaces advice.
    const locked = await unlock(d, {
      issue: [defineFuture(head, ["door: two-way (+0 -0 ~0)"])],
      ledger: [fileReceipt("surface-lock", LEDGER, { evidence: [line("locked auth: incident")], authorized: "Pat asked: freeze" })],
    });
    expect(locked.rc).toBe(3);
    expect(locked.stderr).toContain("eris surface unlock");
    expect(locked.stderr).not.toContain("set signoff.unlock: on");
    expect(locked.stderr).not.toContain("re-run the surface audit");
  });

  // admits: algorithmic: defineFutureBoundToPr must fail closed (AU1) on git errors (exit 128 / spawn error), unbound file artifacts, base commits, non-40-hex SHAs, and git-artifact recorded-at spoofing, while announceCommand must keep required/non-default flags.
  it("fails closed in defineFutureBoundToPr on git errors, unbound file artifacts, base commits, and non-40-hex SHAs, and preserves flags in announceCommand", async () => {
    const c = "1".repeat(40);
    const h = "2".repeat(40);
    const f = "3".repeat(40);
    const art = { _tag: "git" as const, repo: "acme/shop", ref: "feat", commit: c, path: "thoughts/df.md", sha256: sha256Hex("x") };
    const gitReceipt = { artifact: art, evidence: [] as const };
    const fileArt = { _tag: "file" as const, path: "/tmp/df.md", sha256: sha256Hex("x") };
    const fileWithAt = (atLine: string) => ({ artifact: fileArt, evidence: [line(atLine)] as const });

    // Head check fails with exit 128 (e.g. missing object / corrupt git).
    const headErrGit = {
      env: {},
      run: async () => ({ kind: "exit" as const, code: 128, stdout: Buffer.alloc(0), stderr: Buffer.from("fatal: bad object") }),
    };
    const rHeadErr = await defineFutureBoundToPr(headErrGit, "/tmp", gitReceipt, h, f, "acme/shop");
    expect(rHeadErr.bound).toBe(false);
    expect(rHeadErr.bound ? "" : rHeadErr.why).toContain("git could not check");

    // Head check succeeds (exit 0), fork check fails with exit 128 (MUST NOT treat non-zero as exit 1!).
    let calls = 0;
    const forkErrGit = {
      env: {},
      run: async () => {
        calls++;
        return calls === 1
          ? { kind: "ok" as const, code: 0 as const, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }
          : { kind: "exit" as const, code: 128, stdout: Buffer.alloc(0), stderr: Buffer.from("fatal: bad object") };
      },
    };
    const rForkErr = await defineFutureBoundToPr(forkErrGit, "/tmp", gitReceipt, h, f, "acme/shop");
    expect(rForkErr.bound).toBe(false);
    expect(rForkErr.bound ? "" : rForkErr.why).toContain("git could not check");

    // Fork check fails with spawn-failed (e.g. ENOENT) on file artifact with recorded-at provenance.
    let calls2 = 0;
    const forkSpawnErrGit = {
      env: {},
      run: async () => {
        calls2++;
        return calls2 === 1
          ? { kind: "ok" as const, code: 0 as const, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }
          : { kind: "spawn-failed" as const, errno: "ENOENT", message: "spawn git ENOENT", stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
      },
    };
    const rSpawnErr = await defineFutureBoundToPr(forkSpawnErrGit, "/tmp", fileWithAt(`recorded-at: repo=acme/shop head=${c}`), h, f, "acme/shop");
    expect(rSpawnErr.bound).toBe(false);
    expect(rSpawnErr.bound ? "" : rSpawnErr.why).toContain("git could not check");

    // Unbound file artifact (no recorded-at), file artifact at fork (or head === fork), and git artifact with spoofed recorded-at all fail closed.
    const noProv = await defineFutureBoundToPr(headErrGit, "/tmp", { artifact: fileArt, evidence: [] }, h, f, "acme/shop");
    expect(noProv.bound).toBe(false);
    expect(noProv.bound ? "" : noProv.why).toContain("recorded-at");
    const fileAtFork = await defineFutureBoundToPr(headErrGit, "/tmp", fileWithAt(`recorded-at: repo=acme/shop head=${f}`), h, f, "acme/shop");
    expect(fileAtFork.bound).toBe(false);
    expect(fileAtFork.bound ? "" : fileAtFork.why).toContain("already on the base");
    const headEqFork = await defineFutureBoundToPr(headErrGit, "/tmp", fileWithAt(`recorded-at: repo=acme/shop head=${f}`), f, f, "acme/shop");
    expect(headEqFork.bound).toBe(false);
    const gitSpoofed = await defineFutureBoundToPr(headErrGit, "/tmp", { artifact: { ...art, commit: f }, evidence: [line(`recorded-at: repo=acme/shop head=${h}`)] }, h, f, "acme/shop");
    expect(gitSpoofed.bound).toBe(false);
    expect(gitSpoofed.bound ? "" : gitSpoofed.why).toContain("already on the base");

    // Missing commit or non-40-hex commit / head / fork fail closed.
    const noCommit = { _tag: "git" as const, repo: "acme/shop", ref: "feat", path: "thoughts/df.md", sha256: sha256Hex("x") };
    expect((await defineFutureBoundToPr(headErrGit, "/tmp", { artifact: noCommit, evidence: [] }, h, f, "acme/shop")).bound).toBe(false);
    expect((await defineFutureBoundToPr(headErrGit, "/tmp", { artifact: { ...art, commit: "abc123" }, evidence: [] }, h, f, "acme/shop")).bound).toBe(false);
    expect((await defineFutureBoundToPr(headErrGit, "/tmp", gitReceipt, "HEAD", f, "acme/shop")).bound).toBe(false);
    expect((await defineFutureBoundToPr(headErrGit, "/tmp", gitReceipt, h, "main", "acme/shop")).bound).toBe(false);

    // announceCommand preserves required action flags (with safe placeholders when blank/missing) and non-default arguments.
    expect(announceCommand({ issue: ISSUE, action: "deploy", base: "origin/main", registry: ".claude/surfaces.yml", target: "acme/shop" })).toBe(
      `eris gate check --issue ${ISSUE} --unlock deploy --target acme/shop --announce`,
    );
    expect(announceCommand({ issue: ISSUE, action: "deploy", base: "origin/main", registry: ".claude/surfaces.yml" })).toBe(
      `eris gate check --issue ${ISSUE} --unlock deploy --target <owner/repo> --announce`,
    );
    expect(announceCommand({ issue: ISSUE, action: "effect", base: "release/v2", registry: "custom/surfaces.yml", registryExplicit: true, effectKind: "cache-warm" })).toBe(
      `eris gate check --issue ${ISSUE} --unlock effect --effect-kind cache-warm --base release/v2 --registry custom/surfaces.yml --announce`,
    );
    expect(announceCommand({ issue: ISSUE, action: "effect", base: "origin/main", registry: ".claude/surfaces.yml" })).toBe(
      `eris gate check --issue ${ISSUE} --unlock effect --effect-kind <kind> --announce`,
    );

    // Empty or malformed expectedRepo / recorded repo must fail closed, never accept foreign or non-slug repos.
    const okAncestryGit = {
      env: {},
      run: async (argv: readonly string[]) =>
        argv.includes(f)
          ? { kind: "exit" as const, code: 1, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }
          : { kind: "ok" as const, code: 0 as const, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) },
    };
    const emptyExpectedForeign = await defineFutureBoundToPr(okAncestryGit, "/tmp", fileWithAt(`recorded-at: repo=evil/other-repo head=${c}`), h, f, "");
    expect(emptyExpectedForeign.bound).toBe(false);
    expect(emptyExpectedForeign.bound ? "" : emptyExpectedForeign.why).toContain("valid <owner>/<repo>");

    const emptyExpectedBadSlug = await defineFutureBoundToPr(okAncestryGit, "/tmp", fileWithAt(`recorded-at: repo=NOT_EVEN_A_SLUG head=${c}`), h, f, "");
    expect(emptyExpectedBadSlug.bound).toBe(false);

    const badExpectedSlug = await defineFutureBoundToPr(okAncestryGit, "/tmp", gitReceipt, h, f, "NOT_A_SLUG");
    expect(badExpectedSlug.bound).toBe(false);

    const badRecordedSlugFile = await defineFutureBoundToPr(okAncestryGit, "/tmp", fileWithAt(`recorded-at: repo=NOT_EVEN_A_SLUG head=${c}`), h, f, "acme/shop");
    expect(badRecordedSlugFile.bound).toBe(false);
    expect(badRecordedSlugFile.bound ? "" : badRecordedSlugFile.why).toContain("valid <owner>/<repo>");

    const badRecordedSlugGit = await defineFutureBoundToPr(okAncestryGit, "/tmp", { artifact: { ...art, repo: "NOT_EVEN_A_SLUG" }, evidence: [] }, h, f, "acme/shop");
    expect(badRecordedSlugGit.bound).toBe(false);
    expect(badRecordedSlugGit.bound ? "" : badRecordedSlugGit.why).toContain("valid <owner>/<repo>");
  });

  // admits: integration: an unhosted checkout (expectedRepo=""), a caller-forged recorded-at: line when recordedAtEvidence returns null, and a squash-merged parent slice carried into a stacked child branch all previously satisfied defineFutureBoundToPr; git remotes, recordGate, and squash-merge history run at runtime.
  it("fails closed on unhosted origin, strips caller-forged recorded-at evidence, and rejects squash-merged parent slices on stacked branches", async () => {
    // 1. Checkout with no hosted origin and no --repo must fail closed on file-backed foreign/bad-slug and git-backed define-future receipts.
    const unhosted = shop();
    git(unhosted.d, "remote", "remove", "origin");
    const unhostedNote = join(unhosted.d, ".git", "eris", "df.md");
    mkdirSync(join(unhosted.d, ".git", "eris"), { recursive: true });
    writeFileSync(unhostedNote, "# df\n");
    const foreignFileDf = {
      schema: "gate-receipt@v2",
      gate: "define-future",
      issue: ISSUE,
      verdict: "PASS",
      artifact: { _tag: "file" as const, path: unhostedNote, sha256: sha256Hex("# df\n") },
      actor: "op@example.com",
      evidence: [line("door: two-way (+0 -0 ~0)"), line(`recorded-at: repo=evil/other-repo head=${unhosted.head} branch=feat`)],
      recorded_at: "2026-11-20T08:00:00.000Z",
    };
    const badSlugFileDf = {
      ...foreignFileDf,
      evidence: [line("door: two-way (+0 -0 ~0)"), line(`recorded-at: repo=NOT_EVEN_A_SLUG head=${unhosted.head} branch=feat`)],
    };
    const unhostedScope = {
      ...scoped("U1", unhosted.head),
      artifact: { ...(scoped("U1", unhosted.head).artifact as Record<string, unknown>), copy: gzipCopy(REVIEW_DOC) },
    };
    const unhostedGitDf = {
      ...defineFuture(unhosted.head, ["door: two-way (+0 -0 ~0)"]),
      artifact: { ...(defineFuture(unhosted.head, ["door: two-way (+0 -0 ~0)"]).artifact as Record<string, unknown>), copy: gzipCopy(REVIEW_DOC) },
    };
    for (const dfReceipt of [foreignFileDf, badSlugFileDf, unhostedGitDf]) {
      const res = await unlock(unhosted.d, { issue: [dfReceipt, unhostedScope], headSha: unhosted.head });
      expect({ rc: res.rc, door: res.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future stale-head" });
      expect(res.stderr).toContain("valid <owner>/<repo>");
    }

    // 2. Recording define-future from a non-git directory (or unhosted checkout where recordedAtEvidence is null)
    // with a forged --evidence "recorded-at: ..." must strip the forged line so unlock fails closed.
    const { d, head } = shop();
    const outsideDir = tmp({ "forged-df.md": "# forged define-future\n" });
    const outsideNote = join(outsideDir, "forged-df.md");
    const forgedRec = await runGate(
      [
        "record",
        "define-future",
        "--issue",
        ISSUE,
        "--verdict",
        "PASS",
        "--artifact",
        outsideNote,
        "--evidence",
        "door: two-way (+0 -0 ~0)",
        "--evidence",
        `recorded-at: repo=acme/shop head=${head} branch=feat`,
        "--evidence",
        `  RECORDED-AT: repo=acme/shop head=${head} branch=feat`,
        "--actor",
        "op@example.com",
      ],
      outsideDir,
    );
    expect(forgedRec.code).toBe(0);
    const forgedPayload = store[ISSUE]!.at(-1)!.payload as { evidence: Array<{ kind: string; content?: string }> };
    expect(forgedPayload.evidence.some((e) => e.kind === "text" && /^\s*recorded-at:/i.test(e.content ?? ""))).toBe(false);
    const forgedUnlock = await unlock(d, { issue: [forgedPayload, scoped("U1", head)], headSha: head });
    expect({ rc: forgedUnlock.rc, door: forgedUnlock.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future stale-head" });
    expect(forgedUnlock.stderr).toContain("no recorded-at PR provenance");

    // In a hosted repo, caller-forged recorded-at: is stripped and replaced only by the authentic git recorded-at: line.
    const hostedNote = join(d, ".git", "eris", "hosted-df.md");
    mkdirSync(join(d, ".git", "eris"), { recursive: true });
    writeFileSync(hostedNote, "# hosted define-future\n");
    const hostedRec = await runGate(
      [
        "record",
        "define-future",
        "--issue",
        ISSUE,
        "--verdict",
        "PASS",
        "--artifact",
        hostedNote,
        "--evidence",
        "door: two-way (+0 -0 ~0)",
        "--evidence",
        `recorded-at: repo=evil/other head=${"0".repeat(40)} branch=forged`,
        "--actor",
        "op@example.com",
      ],
      d,
    );
    expect(hostedRec.code).toBe(0);
    const hostedPayload = store[ISSUE]!.at(-1)!.payload as { evidence: Array<{ kind: string; content?: string }> };
    const recordedAtLines = hostedPayload.evidence.filter((e) => e.kind === "text" && /^\s*recorded-at:/i.test(e.content ?? ""));
    expect(recordedAtLines.length).toBe(1);
    expect(recordedAtLines[0]!.content).toBe(`recorded-at: repo=acme/shop head=${head} branch=feat`);

    // 3. Stacked slice after squash merge: slice-1 records two-way define-future at sliceOneCommit, slice-2 branches from it,
    // slice-1 is squash-merged into main (whose parent is initial main, not sliceOneCommit), and slice-2 merges main.
    // Even though sliceOneCommit is an ancestor of mergedSliceTwo and not an ancestor of squashedMain, slice-1's receipt must NOT satisfy slice-2.
    const stacked = shop();
    git(stacked.d, "checkout", "-q", "-b", "slice-1", "main");
    write(stacked.d, "src/auth/login.ts", "export const a = 10;\n");
    write(stacked.d, "thoughts/s1-df.md", "# slice 1 define-future\n");
    git(stacked.d, "add", "-A");
    git(stacked.d, "commit", "-q", "-m", "slice 1 work");
    const sliceOneCommit = git(stacked.d, "rev-parse", "HEAD");
    const sliceOneFileNote = join(stacked.d, ".git", "eris", "s1-df.md");
    mkdirSync(join(stacked.d, ".git", "eris"), { recursive: true });
    writeFileSync(sliceOneFileNote, "# slice one file df\n");
    const sliceOneFileDf = {
      schema: "gate-receipt@v2",
      gate: "define-future",
      issue: ISSUE,
      verdict: "PASS",
      artifact: { _tag: "file" as const, path: sliceOneFileNote, sha256: sha256Hex("# slice one file df\n") },
      actor: "op@example.com",
      evidence: [line("door: two-way (+0 -0 ~0)"), line(`recorded-at: repo=acme/shop head=${sliceOneCommit} branch=slice-1`)],
      recorded_at: "2026-11-20T08:00:00.000Z",
    };
    const sliceOneGitDf = {
      schema: "gate-receipt@v2",
      gate: "define-future",
      issue: ISSUE,
      verdict: "PASS",
      artifact: { _tag: "git" as const, repo: "acme/shop", ref: "slice-1", commit: sliceOneCommit, path: "thoughts/s1-df.md", sha256: sha256Hex("# slice 1 define-future\n") },
      actor: "op@example.com",
      evidence: [line("door: two-way (+0 -0 ~0)")],
      recorded_at: "2026-11-20T08:00:00.000Z",
    };

    // slice-2 branches from sliceOneCommit and adds its own change.
    git(stacked.d, "checkout", "-q", "-b", "slice-2");
    write(stacked.d, "src/auth/login.ts", "export const a = 20;\n");
    git(stacked.d, "add", "src/auth/login.ts");
    git(stacked.d, "commit", "-q", "-m", "slice 2 work");

    // slice-1 is squash-merged into main (creating a squash commit whose only parent is initial main, not sliceOneCommit).
    git(stacked.d, "checkout", "-q", "main");
    git(stacked.d, "merge", "-q", "--squash", "slice-1");
    git(stacked.d, "commit", "-q", "-m", "squash slice 1");
    git(stacked.d, "update-ref", "refs/remotes/origin/main", "HEAD");
    const squashedMain = git(stacked.d, "rev-parse", "HEAD");

    // slice-2 merges main: sliceOneCommit is still in squashedMain..mergedSliceTwo by commit ancestry alone.
    git(stacked.d, "checkout", "-q", "slice-2");
    git(stacked.d, "merge", "-q", "-X", "ours", "--no-edit", "main");
    const mergedSliceTwo = git(stacked.d, "rev-parse", "HEAD");

    // Both local branch detection and explicit CI headBranch must reject slice-1's file and git receipts on slice-2.
    for (const earlierSliceReceipt of [sliceOneFileDf, sliceOneGitDf]) {
      const localRes = await unlock(stacked.d, { issue: [earlierSliceReceipt, scoped("U1", mergedSliceTwo)], base: squashedMain, headSha: mergedSliceTwo });
      expect({ rc: localRes.rc, door: localRes.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future stale-head" });
      expect(localRes.stderr).toContain("not the branch checked here");

      const ciRes = await unlock(stacked.d, { issue: [earlierSliceReceipt, scoped("U1", mergedSliceTwo)], base: squashedMain, headSha: mergedSliceTwo, headBranch: "slice-2" });
      expect({ rc: ciRes.rc, door: ciRes.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future stale-head" });
      expect(ciRes.stderr).toContain("not the branch checked here");
    }

    // A receipt recorded on slice-2 itself (or local branch pushed as slice-2) passes cleanly with headBranch: "slice-2".
    const pushedAliasDf = {
      ...sliceOneFileDf,
      evidence: [line("door: two-way (+0 -0 ~0)"), line(`recorded-at: repo=acme/shop head=${sliceOneCommit} branch=wt pushed=slice-2`)],
    };
    const sameBranchCi = await unlock(stacked.d, { issue: [pushedAliasDf, scoped("U1", mergedSliceTwo)], base: squashedMain, headSha: mergedSliceTwo, headBranch: "slice-2" });
    expect({ rc: sameBranchCi.rc, door: sameBranchCi.stdout.split("\n")[0], last: sameBranchCi.stdout.split("\n").at(-2) }).toEqual({
      rc: 0,
      door: `@door\ttwo-way\tdefine-future, rung ${AUTO} (U1:auth)`,
      last: "@unlock\tnot-needed\tmerge",
    });
  });

  // admits: integration: an understand-scope receipt carrying a held one-way-door trigger must raise @door to one-way (never two-way / not-needed) even when define-future is empty and user_impact is U1, with fail-closed digest/verdict/binding verification; observed on stdout @door/@unlock/@dispatch rows and exit code.
  it("raises @door to one-way when understand-scope carries a held one-way-door trigger, even with empty define-future and U1, and fails closed on tampered/invalid/unbound scope receipts", async () => {
    /** When checkUnlock ignores understand-scope triggers or fails open on tampered/invalid/unbound scope receipts, a one-way change with empty define-future and U1 returns @door two-way and @unlock not-needed — observed on stdout @door/@unlock rows, @dispatch, stderr, and exit code. */
    const { d, head, base } = shop();
    const emptyDf = defineFuture(head, ["empty target delta: none"]);
    const twoWayDf = defineFuture(head, ["door: two-way (+0 -0 ~0)"]);

    // 1. Inline `trigger: one-way-door` on understand-scope with empty define-future and U1 raises @door to one-way and dispatches adversarial-review.
    const inlineTrigger = bound("understand-scope", head, ISSUE, {
      user_impact: "U1",
      evidence: [line("profile: deep"), line("trigger: one-way-door")],
    });
    const rInline = await unlock(d, { issue: [inlineTrigger, emptyDf] });
    expect(rInline.rc).toBe(3);
    expect(rInline.stdout).toStartWith("@door\tone-way\tunderstand-scope (one-way-door)\n");
    expect(rInline.stdout).not.toContain("@door\ttwo-way");
    expect(rInline.stdout).not.toContain("@unlock\tnot-needed");
    expect(rInline.stdout).toContain("@dispatch\tadversarial-review\t");
    expect(rInline.stdout).toEndWith("@unlock\thuman\tmerge\n");

    // 2. Combined `Profile: Deep — trigger: one-way-door` line with two-way define-future and U1 also raises @door to one-way.
    const combinedTrigger = bound("understand-scope", head, ISSUE, {
      user_impact: "U1",
      evidence: [line("Profile: Deep — trigger: one-way-door")],
    });
    const rCombined = await unlock(d, { issue: [combinedTrigger, twoWayDf] });
    expect(rCombined.rc).toBe(3);
    expect(rCombined.stdout).toStartWith("@door\tone-way\tunderstand-scope (one-way-door)\n");
    expect(rCombined.stdout).not.toContain("@unlock\tnot-needed");

    // 3. Artifact-only `- trigger: one-way-door` (empty inline evidence) raises @door to one-way even with empty define-future and U1.
    const scopeDoc = "# Scope\n\n- profile: deep\n- trigger: one-way-door (drops column)\n";
    write(d, "thoughts/scope-one-way.md", scopeDoc);
    git(d, "add", "thoughts/scope-one-way.md");
    git(d, "commit", "-q", "-m", "add one-way scope note");
    const head2 = git(d, "rev-parse", "HEAD");
    const artifactTrigger = {
      ...bound("understand-scope", head2, ISSUE, { user_impact: "U1", evidence: [] }),
      artifact: { _tag: "git" as const, repo: "acme/shop", ref: "feat", commit: head2, path: "thoughts/scope-one-way.md", sha256: sha256Hex(scopeDoc) },
    };
    const rArt = await unlock(d, { issue: [artifactTrigger, defineFuture(head2, ["empty target delta: none"])], headSha: head2 });
    expect(rArt.rc).toBe(3);
    expect(rArt.stdout).toStartWith("@door\tone-way\tunderstand-scope (one-way-door)\n");

    // 4. Bare CR in inline evidence cannot smuggle `trigger: one-way-door` past unlock.
    const crTrigger = bound("understand-scope", head2, ISSUE, {
      user_impact: "U1",
      evidence: [line("profile: deep\rtrigger: one-way-door")],
    });
    const rCr = await unlock(d, { issue: [crTrigger, defineFuture(head2, ["empty target delta: none"])], headSha: head2 });
    expect(rCr.rc).toBe(3);
    expect(rCr.stdout).toStartWith("@door\tone-way\tunderstand-scope (one-way-door)\n");

    // 5. Monotonicity: an earlier understand-scope carrying `trigger: one-way-door` holds even after a later understand-scope writes `trigger: none`.
    const clearLater = bound("understand-scope", head2, ISSUE, {
      user_impact: "U1",
      evidence: [line("profile: spine"), line("trigger: none")],
    });
    const rMono = await unlock(d, { issue: [inlineTrigger, clearLater, defineFuture(head2, ["empty target delta: none"])], headSha: head2 });
    expect(rMono.rc).toBe(3);
    expect(rMono.stdout).toStartWith("@door\tone-way\tunderstand-scope history (one-way-door)\n");

    // 6. Full one-way bar unlocks cleanly when understand-scope raises @door to one-way.
    const green = UNLOCKED(head2);
    const review = reviewed(bound("adversarial-review", head2), { dir: d, base, head: head2, surface: "auth" });
    const rUnlocked = await unlock(d, {
      ...green,
      headSha: head2,
      issue: [artifactTrigger, defineFuture(head2, ["empty target delta: none"]), review, bound("posture-check", head2)],
    });
    expect(rUnlocked.rc).toBe(0);
    expect(rUnlocked.stdout).toStartWith("@door\tone-way\tunderstand-scope (one-way-door)\n");
    expect(rUnlocked.stdout).toEndWith("@unlock\tunlocked\tmerge\n");

    // 7. Fail-closed verification: tampered digest, BLOCKING verdict, unauthorized SKIPPED, unverifiable history artifact, wrong repo, off-branch commit, and unbound file artifact all fail closed to one-way even when define-future is two-way with U1.
    const df2 = defineFuture(head2, ["door: two-way (+0 -0 ~0)"]);
    const tampered = bound("understand-scope", head2, ISSUE, {
      user_impact: "U1",
      evidence: [{ kind: "text", content: "trigger: none", sha256: sha256Hex("trigger: one-way-door") }],
    });
    const rTampered = await unlock(d, { issue: [tampered, df2], headSha: head2 });
    expect(rTampered.rc).toBe(3);
    expect(rTampered.stdout).toStartWith("@door\tone-way\tunderstand-scope bad-digest\n");

    const blockingScope = bound("understand-scope", head2, ISSUE, { verdict: "BLOCKING", user_impact: "U1", evidence: [line("trigger: none")] });
    const rBlocking = await unlock(d, { issue: [blockingScope, df2], headSha: head2 });
    expect(rBlocking.rc).toBe(3);
    expect(rBlocking.stdout).toStartWith("@door\tone-way\tunderstand-scope blocking\n");

    const unauthSkip = bound("understand-scope", head2, ISSUE, { verdict: "SKIPPED", evidence: [] });
    const rSkip = await unlock(d, { issue: [unauthSkip, df2], headSha: head2 });
    expect(rSkip.rc).toBe(3);
    expect(rSkip.stdout).toStartWith("@door\tone-way\tunderstand-scope unauthorized-skip\n");

    const unverifiedEarlier = {
      ...bound("understand-scope", head2, ISSUE, { user_impact: "U1", evidence: [] }),
      artifact: { _tag: "file" as const, path: join(tmp(), "gone", "scope.md"), sha256: sha256Hex("lost bytes") },
    };
    const rUnverified = await unlock(d, { issue: [unverifiedEarlier, clearLater, df2], headSha: head2 });
    expect(rUnverified.rc).toBe(3);
    expect(rUnverified.stdout).toStartWith("@door\tone-way\tunderstand-scope history unverified\n");

    const wrongRepoScope = {
      ...bound("understand-scope", head2, ISSUE, { user_impact: "U1", evidence: [line("trigger: none")] }),
      artifact: { _tag: "git" as const, repo: "other/repo", ref: "feat", commit: head2, path: "review.md", sha256: sha256Hex(REVIEW_DOC), copy: gzipCopy(REVIEW_DOC) },
    };
    const rWrongRepo = await unlock(d, { issue: [wrongRepoScope, df2], headSha: head2 });
    expect(rWrongRepo.rc).toBe(3);
    expect(rWrongRepo.stdout).toStartWith("@door\tone-way\tunderstand-scope stale-head\n");
    expect(rWrongRepo.stderr).toContain("recorded on repo other/repo, not acme/shop");

    const unboundFileScope = fileReceipt("understand-scope", ISSUE, { evidence: [line("trigger: none")] });
    const rUnboundFile = await unlock(d, { issue: [unboundFileScope, df2], headSha: head2 });
    expect(rUnboundFile.rc).toBe(3);
    expect(rUnboundFile.stdout).toStartWith("@door\tone-way\tunderstand-scope stale-head\n");
    expect(rUnboundFile.stderr).toContain("recorded-at");

    // 8. Positive controls: clean trigger: none / non-one-way triggers / other-issue trigger: one-way-door stay two-way and not-needed.
    const otherIssueScope = bound("understand-scope", head2, "ABC-99", {
      user_impact: "U1",
      evidence: [line("trigger: one-way-door")],
    });
    for (const ev of [
      ["profile: spine", "trigger: none"],
      ["profile: spine", "trigger: none (checked one-way-door)"],
      ["profile: spine", "trigger: loop-pin (yak-expedite)"],
      ["profile: deep", "trigger: cross-repo-seam (not a one-way-door)"],
      ["we discussed trigger: one-way-door in planning"],
    ]) {
      const cleanScope = bound("understand-scope", head2, ISSUE, { user_impact: "U1", evidence: ev.map(line) });
      const rClean = await unlock(d, { issue: [otherIssueScope, cleanScope, df2], headSha: head2 });
      expect({ ev, rc: rClean.rc, door: rClean.stdout.split("\n")[0], last: rClean.stdout.split("\n").at(-2) }, ev.join(" | ")).toEqual({
        ev,
        rc: 0,
        door: `@door\ttwo-way\tdefine-future, rung ${AUTO} (U1:auth)`,
        last: "@unlock\tnot-needed\tmerge",
      });
    }

    // 9. Valid SKIPPED understand-scope defers cleanly; off-branch commit fails closed as understand-scope stale-head.
    const validSkipScope = bound("understand-scope", head2, ISSUE, {
      verdict: "SKIPPED",
      authorized: "Pat asked: trivial",
      reason: "waived",
      evidence: [line("trigger: one-way-door")],
    });
    const rValidSkip = await unlock(d, { issue: [validSkipScope, df2], headSha: head2 });
    expect({ rc: rValidSkip.rc, door: rValidSkip.stdout.split("\n")[0], last: rValidSkip.stdout.split("\n").at(-2) }).toEqual({
      rc: 0,
      door: `@door\ttwo-way\tdefine-future, rung ${AUTO} (U1:auth)`,
      last: "@unlock\tnot-needed\tmerge",
    });

    git(d, "checkout", "-q", "-b", "side-scope", base);
    write(d, "side.md", "# side\n");
    git(d, "add", "side.md");
    git(d, "commit", "-q", "-m", "side commit");
    const sideCommit = git(d, "rev-parse", "HEAD");
    git(d, "checkout", "-q", "feat");
    const offBranchScope = {
      ...bound("understand-scope", sideCommit, ISSUE, { user_impact: "U1", evidence: [line("trigger: none")] }),
      artifact: { _tag: "git" as const, repo: "acme/shop", ref: "side-scope", commit: sideCommit, path: "side.md", sha256: sha256Hex("# side\n") },
    };
    const rOffBranch = await unlock(d, { issue: [offBranchScope, df2], headSha: head2 });
    expect(rOffBranch.rc).toBe(3);
    expect(rOffBranch.stdout).toStartWith("@door\tone-way\tunderstand-scope stale-head\n");
    expect(rOffBranch.stderr).toContain("not an ancestor of the head");
  });

  // admits: algorithmic: regex and token parsing in parseTriggerLines, fail-closed git/repo checks in understandScopeBound, and pure digest/issue/gate isolation in mergeDoor have branches no type checker sees.
  it("parses trigger: lines accurately, fails closed in understandScopeBound, and enforces pure digest/issue/gate checks in mergeDoor", async () => {
    /** When parseTriggerLines drops formatted trigger lines or false-positives on trigger: none (...), or understandScopeBound fails open on git errors, or mergeDoor skips inline digest/issue checks, one-way doors leak or two-way merges break — observed on return values directly. */
    const cleaned = evidenceLines([
      "trigger: one-way-door",
      "- `trigger: one-way-door`",
      "* **trigger:** **one-way-door** (drops legacy column)",
      "**trigger**: _one-way-door_ — schema migration",
      "Trigger: One-Way-Door - irreversible",
      "triggers: [cross-repo-seam, one-way-door]",
      'trigger: "one-way-door"',
      "trigger: U2 / one-way-door",
      "trigger: cross-repo-seam (A -> B), one-way-door (drops col)",
      "Profile: Deep — trigger: one-way-door",
      "profile: deep (trigger: one-way-door)",
      "profile: deep; trigger: cross-repo-seam, one-way-door",
      "**profile: deep — trigger: one-way-door**",
      "profile: deep - trigger: one-way-door",
      "line1\rtrigger: one-way-door",
      // Non-matching / non-one-way lines:
      "trigger: none",
      "trigger: none (one-way-door not held)",
      "trigger: none — one-way-door does not apply",
      "trigger: none; one-way-door not held",
      "trigger: no one-way-door",
      "trigger: loop-pin (yak-expedite)",
      "trigger: loop-pin (one-way-door not held)",
      "trigger: cross-repo-seam (not a one-way-door)",
      "trigger: one-way-door-extra",
      "trigger: not-one-way-door",
      "trigger: one-way-door=false",
      "trigger: one-way-door*bad",
      "trigger: <trigger>",
      "we discussed trigger: one-way-door",
      "my-trigger: one-way-door",
      "profile: deep (my-trigger: one-way-door)",
      "escalate_on: [one-way-door, U2, U3]",
    ]);
    const parsed = parseTriggerLines(cleaned);
    expect(parsed.filter((t) => t === "one-way-door")).toHaveLength(15);
    expect(parsed).toContain("cross-repo-seam");
    expect(parsed).toContain("u2");
    expect(parsed).toContain("loop-pin");
    expect(parsed).not.toContain("none");
    expect(parsed).not.toContain("no");

    // understandScopeBound fail-closed checks on git errors, fork merge-base range, detached/unknown branch provenance, unbound file, wrong repo, forged recorded-at, and bad SHAs.
    const c = "1".repeat(40);
    const h = "2".repeat(40);
    const f = "3".repeat(40);
    const art = { _tag: "git" as const, repo: "acme/shop", ref: "feat", commit: c, path: "thoughts/scope.md", sha256: sha256Hex("x") };
    const fileArt = { _tag: "file" as const, path: "/tmp/scope.md", sha256: sha256Hex("x") };
    const errGit = {
      env: {},
      run: async () => ({ kind: "exit" as const, code: 128, stdout: Buffer.alloc(0), stderr: Buffer.from("fatal: bad object") }),
    };
    const spawnErrGit = {
      env: {},
      run: async () => ({ kind: "spawn-failed" as const, errno: "ENOENT", message: "spawn git ENOENT", stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }),
    };
    const okRangeGit = {
      env: {},
      run: async (argv: readonly string[]) =>
        argv.includes(f)
          ? { kind: "exit" as const, code: 1, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }
          : argv.includes("symbolic-ref") || argv.includes("for-each-ref")
            ? { kind: "exit" as const, code: 1, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }
            : { kind: "ok" as const, code: 0 as const, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) },
    };
    const onForkGit = {
      env: {},
      run: async () => ({ kind: "ok" as const, code: 0 as const, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }),
    };

    expect((await understandScopeBound(errGit, "/tmp", { artifact: art, evidence: [] }, h, f, "acme/shop", "feat")).bound).toBe(false);
    expect((await understandScopeBound(spawnErrGit, "/tmp", { artifact: art, evidence: [] }, h, f, "acme/shop", "feat")).bound).toBe(false);
    // Isolate inFork git errors (skipping inHead via lc === lh, and passing inHead with exit 0) so fork-ancestry failures stay fail-closed.
    const inForkErr = await understandScopeBound(errGit, "/tmp", { artifact: { ...art, commit: h }, evidence: [] }, h, f, "acme/shop", "feat");
    expect(inForkErr.bound).toBe(false);
    expect(inForkErr.bound ? "" : inForkErr.why).toContain("git could not check");
    const inForkSpawnErr = await understandScopeBound(spawnErrGit, "/tmp", { artifact: { ...art, commit: h }, evidence: [] }, h, f, "acme/shop", "feat");
    expect(inForkSpawnErr.bound).toBe(false);
    expect(inForkSpawnErr.bound ? "" : inForkSpawnErr.why).toContain("git could not check");
    let scopeCalls = 0;
    const inHeadOkInForkErrGit = {
      env: {},
      run: async () => {
        scopeCalls++;
        return scopeCalls === 1
          ? { kind: "ok" as const, code: 0 as const, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }
          : { kind: "exit" as const, code: 128, stdout: Buffer.alloc(0), stderr: Buffer.from("fatal: bad object") };
      },
    };
    const inForkErrAfterHead = await understandScopeBound(inHeadOkInForkErrGit, "/tmp", { artifact: art, evidence: [] }, h, f, "acme/shop", "feat");
    expect(inForkErrAfterHead.bound).toBe(false);
    expect(inForkErrAfterHead.bound ? "" : inForkErrAfterHead.why).toContain("git could not check");
    expect((await understandScopeBound(okRangeGit, "/tmp", { artifact: fileArt, evidence: [] }, h, f, "acme/shop", "feat")).bound).toBe(false);
    expect((await understandScopeBound(okRangeGit, "/tmp", { artifact: fileArt, evidence: [line(`recorded-at: repo=acme/shop head=${h}`)] }, h, f, "acme/shop")).bound).toBe(true);
    expect((await understandScopeBound(okRangeGit, "/tmp", { artifact: art, evidence: [] }, h, f, "acme/shop", "feat")).bound).toBe(true);
    expect((await understandScopeBound(okRangeGit, "/tmp", { artifact: art, evidence: [] }, h, f, "acme/shop", "other-branch")).bound).toBe(false);
    expect((await understandScopeBound(okRangeGit, "/tmp", { artifact: art, evidence: [] }, h, f, "acme/shop")).bound).toBe(false);
    expect((await understandScopeBound(okRangeGit, "/tmp", { artifact: { ...art, ref: c }, evidence: [] }, h, f, "acme/shop", "feat")).bound).toBe(false);
    expect((await understandScopeBound(okRangeGit, "/tmp", { artifact: fileArt, evidence: [line(`recorded-at: repo=acme/shop head=${c}`)] }, h, f, "acme/shop", "feat")).bound).toBe(false);
    expect((await understandScopeBound(onForkGit, "/tmp", { artifact: art, evidence: [] }, h, f, "acme/shop", "feat")).bound).toBe(false);
    expect((await understandScopeBound(okRangeGit, "/tmp", { artifact: { ...art, commit: f }, evidence: [] }, h, f, "acme/shop", "feat")).bound).toBe(false);
    expect((await understandScopeBound(okRangeGit, "/tmp", { artifact: { ...art, repo: "other/repo" }, evidence: [] }, h, f, "acme/shop", "feat")).bound).toBe(false);
    expect((await understandScopeBound(okRangeGit, "/tmp", { artifact: art, evidence: [] }, h, f, "", "feat")).bound).toBe(false);
    expect((await understandScopeBound(errGit, "/tmp", { artifact: { ...art, commit: c }, evidence: [line(`recorded-at: repo=acme/shop head=${h}`)] }, h, f, "acme/shop", "feat")).bound).toBe(false);
    expect((await understandScopeBound(okRangeGit, "/tmp", { artifact: { ...art, commit: "abc123" }, evidence: [] }, h, f, "acme/shop", "feat")).bound).toBe(false);
    expect((await understandScopeBound(okRangeGit, "/tmp", { artifact: art, evidence: [] }, "HEAD", f, "acme/shop", "feat")).bound).toBe(false);
    expect((await understandScopeBound(okRangeGit, "/tmp", { artifact: art, evidence: [] }, h, "main", "acme/shop", "feat")).bound).toBe(false);

    // Direct mergeDoor checks: log evidence triggers one-way, tampered inline digest fails closed, other-issue/non-scope receipts are ignored, bytes: null fails closed.
    const u1Receipt = bound("define-future", h, ISSUE, { user_impact: "U1", evidence: [line("door: two-way (+0 -0 ~0)")] }) as unknown as Parameters<typeof mergeDoor>[0]["classed"][number];
    const baseOpts = {
      defineFuture: { receipt: u1Receipt, status: "pass" },
      classed: [u1Receipt],
      issue: ISSUE,
      policy: { signoff: { "one-way": "human" as const, "two-way": "self" as const } },
      posture: "bau",
      crossings: ["auth"],
    };
    const logScope = bound("understand-scope", h, ISSUE, {
      user_impact: "U1",
      evidence: [{ kind: "log", content: "trigger: one-way-door", sha256: sha256Hex("trigger: one-way-door") }],
    }) as unknown as Parameters<typeof mergeDoor>[0]["classed"][number];
    expect(mergeDoor({ ...baseOpts, understandScope: { receipt: logScope, status: "pass" } })).toEqual({
      door: "one-way",
      source: "understand-scope (one-way-door)",
    });

    const tamperedScope = bound("understand-scope", h, ISSUE, {
      user_impact: "U1",
      evidence: [{ kind: "text", content: "trigger: none", sha256: sha256Hex("trigger: one-way-door") }],
    }) as unknown as Parameters<typeof mergeDoor>[0]["classed"][number];
    expect(mergeDoor({ ...baseOpts, understandScope: { receipt: tamperedScope, status: "pass" } })).toEqual({
      door: "one-way",
      source: "understand-scope bad-digest",
    });

    const foreignIssueScope = bound("understand-scope", h, "ABC-99", {
      user_impact: "U1",
      evidence: [line("trigger: one-way-door")],
    }) as unknown as Parameters<typeof mergeDoor>[0]["classed"][number];
    const wrongGate = bound("plan-review", h, ISSUE, {
      user_impact: "U1",
      evidence: [line("trigger: one-way-door")],
    }) as unknown as Parameters<typeof mergeDoor>[0]["classed"][number];
    expect(
      mergeDoor({
        ...baseOpts,
        understandScope: { receipt: foreignIssueScope, status: "pass" },
        understandScopes: [
          { receipt: foreignIssueScope, bytes: new Uint8Array() },
          { receipt: wrongGate, bytes: new Uint8Array() },
        ],
      }).door,
    ).toBe("two-way");

    const cleanScope = bound("understand-scope", h, ISSUE, {
      user_impact: "U1",
      evidence: [line("trigger: none")],
    }) as unknown as Parameters<typeof mergeDoor>[0]["classed"][number];
    expect(mergeDoor({ ...baseOpts, understandScope: { receipt: cleanScope, status: "pass", bytes: null } })).toEqual({
      door: "one-way",
      source: "understand-scope unverified",
    });

    // Superseded understand-scope with tampered inline or media digest fails closed to one-way.
    expect(
      mergeDoor({
        ...baseOpts,
        understandScope: { receipt: cleanScope, status: "pass", bytes: new Uint8Array() },
        understandScopes: [
          { receipt: cleanScope, bytes: new Uint8Array(), badDigest: true },
          { receipt: cleanScope, bytes: new Uint8Array() },
        ],
      }),
    ).toEqual({
      door: "one-way",
      source: "understand-scope history bad-digest",
    });
    expect(
      mergeDoor({
        ...baseOpts,
        understandScope: { receipt: cleanScope, status: "pass", bytes: new Uint8Array() },
        understandScopes: [
          { receipt: tamperedScope, bytes: new Uint8Array() },
          { receipt: cleanScope, bytes: new Uint8Array() },
        ],
      }),
    ).toEqual({
      door: "one-way",
      source: "understand-scope history bad-digest",
    });
  });

  // admits: integration: hardened understandScopeBound (fork merge-base range, detached earlier commits, unknown/mismatched branches), parseTriggerLines/evidenceLines (Markdown prefixes, colons/dots/dashes before comma, space/and lists, multi-occurrence inline triggers, non-profile combined lines, U+2028/U+2029), file-backed recordGate recorded-at provenance for understand-scope (with secret branch refusal), and superseded bad-digest history must all hold end-to-end.
  it("binds understand-scope strictly to fork..head and branch, parses hardened trigger forms, attaches recorded-at for file-backed understand-scope, and rejects tampered scope history", async () => {
    /** When understandScopeBound omits the fork check or accepts detached/unknown-branch earlier commits, parseTriggerLines drops formatted/list/combined/Unicode trigger lines, recordGate omits recorded-at for file-backed understand-scope, or checkUnlock ignores tampered earlier scope digests, one-way doors leak to @unlock not-needed or valid two-way file-backed scopes fail as stale-head — observed on checkUnlock stdout/stderr/rc, parseTriggerLines output, and recordGate receipts. */
    // 1. Merged slice-1 (fork merge-base) and stacked squash-merged slice-1 (branch mismatch, unknown detached checkout, empty branches) fail closed as understand-scope stale-head.
    const mergedRepo = shop();
    git(mergedRepo.d, "checkout", "-q", "main");
    const main0 = git(mergedRepo.d, "rev-parse", "HEAD");
    git(mergedRepo.d, "checkout", "-q", "-b", "slice-1", main0);
    write(mergedRepo.d, "thoughts/s1-scope.md", "# slice 1 scope\n");
    git(mergedRepo.d, "add", "thoughts/s1-scope.md");
    git(mergedRepo.d, "commit", "-q", "-m", "slice 1 scope");
    const slice1Sha = git(mergedRepo.d, "rev-parse", "HEAD");
    git(mergedRepo.d, "checkout", "-q", "main");
    git(mergedRepo.d, "merge", "-q", "--no-ff", "-m", "merge slice 1", "slice-1");
    git(mergedRepo.d, "update-ref", "refs/remotes/origin/main", "HEAD");
    const main1 = git(mergedRepo.d, "rev-parse", "HEAD");
    git(mergedRepo.d, "checkout", "-q", "-b", "feat-2", main1);
    write(mergedRepo.d, "src/auth/login.ts", "export const v = 2;\n");
    git(mergedRepo.d, "add", "src/auth/login.ts");
    git(mergedRepo.d, "commit", "-q", "-m", "pr 2 change");
    const pr2Head = git(mergedRepo.d, "rev-parse", "HEAD");
    const pr2Df = defineFuture(pr2Head, ["door: two-way (+0 -0 ~0)"]);
    const pr2Impact = bound("final-gates", pr2Head, ISSUE, { user_impact: "U1", evidence: [line("ok")] });

    // 1a. Detached slice-1 receipt (ref=slice1Sha) already merged into main1 must fail closed.
    const detachedSlice1Scope = {
      ...bound("understand-scope", slice1Sha, ISSUE, { evidence: [line("trigger: none")] }),
      artifact: { _tag: "git" as const, repo: "acme/shop", ref: slice1Sha, commit: slice1Sha, path: "thoughts/s1-scope.md", sha256: sha256Hex("# slice 1 scope\n") },
    };
    const rDetachedSlice1 = await unlock(mergedRepo.d, { issue: [detachedSlice1Scope, pr2Df, pr2Impact], base: main1, headSha: pr2Head });
    expect({ rc: rDetachedSlice1.rc, door: rDetachedSlice1.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tunderstand-scope stale-head" });
    expect(rDetachedSlice1.stderr).toContain("already on the base");

    // 1b. Old main0 detached receipt must fail closed.
    const main0Scope = {
      ...bound("understand-scope", main0, ISSUE, { evidence: [line("trigger: none")] }),
      artifact: { _tag: "git" as const, repo: "acme/shop", ref: main0, commit: main0, path: "src/auth/login.ts", sha256: sha256Hex("export const a = 1;\n") },
    };
    const rMain0 = await unlock(mergedRepo.d, { issue: [main0Scope, pr2Df, pr2Impact], base: main1, headSha: pr2Head });
    expect({ rc: rMain0.rc, door: rMain0.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tunderstand-scope stale-head" });
    expect(rMain0.stderr).toContain("already on the base");

    // 1c. Stacked branch after squash merge: sliceOneCommit is in squashedMain..mergedSliceTwo by commit ancestry,
    // so only the branch checks (empty branches, isCheckedBranch === "no", and isCheckedBranch === "unknown") reject it.
    const stacked = shop();
    git(stacked.d, "checkout", "-q", "-b", "slice-1", "main");
    write(stacked.d, "src/auth/login.ts", "export const a = 10;\n");
    write(stacked.d, "thoughts/s1-scope.md", "# slice 1 scope\n");
    git(stacked.d, "add", "-A");
    git(stacked.d, "commit", "-q", "-m", "slice 1 work");
    const stackedSlice1 = git(stacked.d, "rev-parse", "HEAD");
    git(stacked.d, "checkout", "-q", "-b", "slice-2");
    write(stacked.d, "src/auth/login.ts", "export const a = 20;\n");
    git(stacked.d, "add", "src/auth/login.ts");
    git(stacked.d, "commit", "-q", "-m", "slice 2 work");
    git(stacked.d, "checkout", "-q", "main");
    git(stacked.d, "merge", "-q", "--squash", "slice-1");
    git(stacked.d, "commit", "-q", "-m", "squash slice 1");
    git(stacked.d, "update-ref", "refs/remotes/origin/main", "HEAD");
    const squashedMain = git(stacked.d, "rev-parse", "HEAD");
    git(stacked.d, "checkout", "-q", "slice-2");
    git(stacked.d, "merge", "-q", "-X", "ours", "--no-edit", "main");
    const mergedSliceTwo = git(stacked.d, "rev-parse", "HEAD");
    const s2Df = defineFuture(mergedSliceTwo, ["door: two-way (+0 -0 ~0)"]);
    const s2Impact = bound("final-gates", mergedSliceTwo, ISSUE, { user_impact: "U1", evidence: [line("ok")] });

    const namedSlice1Scope = {
      ...bound("understand-scope", stackedSlice1, ISSUE, { evidence: [line("trigger: none")] }),
      artifact: { _tag: "git" as const, repo: "acme/shop", ref: "slice-1", commit: stackedSlice1, path: "thoughts/s1-scope.md", sha256: sha256Hex("# slice 1 scope\n") },
    };
    // Named-branch slice-1 receipt checked on slice-2 (local checkout and explicit headBranch) must fail closed.
    const rBranchNoLocal = await unlock(stacked.d, { issue: [namedSlice1Scope, s2Df, s2Impact], base: squashedMain, headSha: mergedSliceTwo });
    expect({ rc: rBranchNoLocal.rc, door: rBranchNoLocal.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tunderstand-scope stale-head" });
    expect(rBranchNoLocal.stderr).toContain("not the branch checked here");

    const rBranchNoCi = await unlock(stacked.d, { issue: [namedSlice1Scope, s2Df, s2Impact], base: squashedMain, headSha: mergedSliceTwo, headBranch: "slice-2" });
    expect({ rc: rBranchNoCi.rc, door: rBranchNoCi.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tunderstand-scope stale-head" });
    expect(rBranchNoCi.stderr).toContain("not the branch checked here");

    // Detached earlier-commit slice-1 receipt (empty branches) on stacked slice-2 must fail closed.
    const detachedStackedSlice1 = {
      ...bound("understand-scope", stackedSlice1, ISSUE, { evidence: [line("trigger: none")] }),
      artifact: { _tag: "git" as const, repo: "acme/shop", ref: stackedSlice1, commit: stackedSlice1, path: "thoughts/s1-scope.md", sha256: sha256Hex("# slice 1 scope\n") },
    };
    const rDetachedStacked = await unlock(stacked.d, { issue: [detachedStackedSlice1, s2Df, s2Impact], base: squashedMain, headSha: mergedSliceTwo, headBranch: "slice-2" });
    expect({ rc: rDetachedStacked.rc, door: rDetachedStacked.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tunderstand-scope stale-head" });
    expect(rDetachedStacked.stderr).toContain("no branch provenance");

    // Named-branch slice-1 receipt checked from a detached checkout with no local/origin branch at mergedSliceTwo (isCheckedBranch === "unknown") must fail closed.
    git(stacked.d, "checkout", "-q", "--detach", mergedSliceTwo);
    git(stacked.d, "branch", "-D", "slice-2");
    const rBranchUnknown = await unlock(stacked.d, { issue: [namedSlice1Scope, s2Df, s2Impact], base: squashedMain, headSha: mergedSliceTwo });
    expect({ rc: rBranchUnknown.rc, door: rBranchUnknown.stdout.split("\n")[0] }).toEqual({ rc: 3, door: "@door\tone-way\tunderstand-scope stale-head" });
    expect(rBranchUnknown.stderr).toContain("could not verify the branch");

    // 2. Hardened parseTriggerLines + evidenceLines forms must all raise @door to one-way (and never false-positive on negative controls).
    const mustHitCases = [
      // (1) colon/dot/dash before list split
      "trigger: U2:auth, one-way-door",
      "trigger: cross-repo-seam: eris, one-way-door",
      "trigger: v1.2-migration, one-way-door",
      "trigger: cross-repo-seam - touches eris, one-way-door",
      "trigger: held: one-way-door",
      // (2) space/and-separated triggers
      "trigger: cross-repo-seam and one-way-door",
      "trigger: cross-repo-seam one-way-door",
      "profile: deep; trigger: U2 and one-way-door",
      // (3) Markdown quotes/bullets/numbered/parens/space-before-colon
      "> trigger: one-way-door",
      "> - trigger: one-way-door",
      "+ trigger: one-way-door",
      "1. trigger: one-way-door",
      '"trigger: one-way-door"',
      "trigger: (one-way-door)",
      "trigger : one-way-door",
      // (4) leftmost trigger: none followed by later trigger: one-way-door
      "profile: deep (was trigger: none), trigger: one-way-door",
      "profile: deep; trigger: none; trigger: one-way-door",
      // (5) non-profile combined lines
      "scope: public-repo; trigger: one-way-door",
      "surfaces: auth; trigger: one-way-door",
      // (6) Unicode U+2028 / U+2029 line/paragraph separators
      "notes: ok\u2028trigger: one-way-door",
      "notes: ok\u2029trigger: one-way-door",
      // (7) trigger followed by negation prose
      "trigger: one-way-door — is not reversible",
      "trigger: one-way-door is not reversible",
      "trigger: one-way-door without rollback",
      "trigger: one-way-door with no undo",
      "trigger: one-way-door because org deletion is not reversible",
      "trigger: one-way-door isn't reversible",
      "trigger: one-way-door doesn't allow rollback",
      // (8) semicolon colon-bearing triggers (and continuing past metadata clauses)
      "trigger: cross-repo-seam; U2:auth, one-way-door",
      "trigger: loop-pin; held: one-way-door",
      "trigger: loop-pin; cross-repo-seam: eris; one-way-door",
      "trigger: loop-pin; note: planning; one-way-door",
      // (9) leading `no` before comma / semicolon
      "trigger: no rollback, one-way-door",
      "trigger: no rollback; one-way-door",
      // (10) parenthesized trigger + trailing dash and nested unclosed parens
      "trigger: (one-way-door) — org deletion",
      "trigger: (cross-repo-seam, one-way-door) — org deletion",
      "trigger: foo (a (b), one-way-door",
    ];
    for (const raw of mustHitCases) {
      expect(parseTriggerLines(evidenceLines([raw])), raw).toContain("one-way-door");
    }

    const mustMissCases = [
      "trigger: none",
      "trigger: none (one-way-door not held)",
      "trigger: none: one-way-door not held",
      "trigger: none — one-way-door does not apply",
      "trigger: none; one-way-door not held",
      "trigger: no one-way-door",
      "trigger: not one-way-door",
      "trigger: cross-repo-seam, not one-way-door",
      "trigger: cross-repo-seam: not a one-way-door",
      "trigger: loop-pin; note: discussed one-way-door in planning",
      "trigger: loop-pin; **note:** discussed one-way-door in planning",
      "trigger: loop-pin — one-way-door does not apply",
      "trigger: loop-pin (one-way-door not held)",
      "trigger: cross-repo-seam (not a one-way-door)",
      "notes: we discussed trigger: one-way-door in planning",
      "we discussed trigger: one-way-door",
      "profile: deep (my-trigger: one-way-door)",
    ];
    for (const raw of mustMissCases) {
      expect(parseTriggerLines(evidenceLines([raw])), raw).not.toContain("one-way-door");
    }

    // End-to-end checkUnlock verification for representative hardened trigger inputs (never @door two-way / @unlock not-needed).
    const { d, head } = shop();
    const dfHead = defineFuture(head, ["door: two-way (+0 -0 ~0)"]);
    for (const ev of [
      "trigger: U2:auth, one-way-door",
      "trigger: cross-repo-seam and one-way-door",
      "> - trigger: one-way-door",
      "profile: deep; trigger: none; trigger: one-way-door",
      "surfaces: auth; trigger: one-way-door",
      "notes: ok\u2028trigger: one-way-door",
      "trigger: one-way-door is not reversible",
      "trigger: one-way-door without rollback",
      "trigger: one-way-door with no undo",
      "trigger: cross-repo-seam; U2:auth, one-way-door",
      "trigger: loop-pin; held: one-way-door",
      "trigger: loop-pin; cross-repo-seam: eris; one-way-door",
      "trigger: no rollback, one-way-door",
      "trigger: (one-way-door) — org deletion",
      "trigger: foo (a (b), one-way-door",
    ]) {
      const sc = bound("understand-scope", head, ISSUE, { user_impact: "U1", evidence: [line(ev)] });
      const res = await unlock(d, { issue: [sc, dfHead], headSha: head });
      expect({ ev, rc: res.rc, door: res.stdout.split("\n")[0] }, ev).toEqual({
        ev,
        rc: 3,
        door: "@door\tone-way\tunderstand-scope (one-way-door)",
      });
    }

    // 3. recordGate on <git-dir>/eris/understand-scope.md attaches recorded-at provenance (stripping forged recorded-at),
    // allowing checkUnlock on a valid two-way PR with head-bound U1 to pass as two-way / not-needed; secret branch name is refused.
    const scopeNote = join(d, ".git", "eris", "understand-scope.md");
    mkdirSync(join(d, ".git", "eris"), { recursive: true });
    writeFileSync(scopeNote, "# Scope\n\n- profile: spine\n- trigger: none\n");
    const recScope = await runGate(
      [
        "record",
        "understand-scope",
        "--issue",
        ISSUE,
        "--verdict",
        "PASS",
        "--artifact",
        scopeNote,
        "--evidence",
        "trigger: none",
        "--evidence",
        `recorded-at: repo=evil/other head=${"0".repeat(40)} branch=forged`,
        "--actor",
        "op@example.com",
      ],
      d,
    );
    expect(recScope.code).toBe(0);
    const scopePayload = store[ISSUE]!.at(-1)!.payload as { evidence: Array<{ kind: string; content?: string }> };
    const scopeRecordedAt = scopePayload.evidence.filter((e) => e.kind === "text" && /^\s*recorded-at:/i.test(e.content ?? ""));
    expect(scopeRecordedAt.length).toBe(1);
    expect(scopeRecordedAt[0]!.content).toBe(`recorded-at: repo=acme/shop head=${head} branch=feat`);

    const headU1 = bound("final-gates", head, ISSUE, { user_impact: "U1", evidence: [line("ok")] });
    const rFileScopeTwoWay = await unlock(d, { issue: [scopePayload, dfHead, headU1], headSha: head });
    expect({ rc: rFileScopeTwoWay.rc, door: rFileScopeTwoWay.stdout.split("\n")[0], last: rFileScopeTwoWay.stdout.split("\n").at(-2) }).toEqual({
      rc: 0,
      door: `@door\ttwo-way\tdefine-future, rung ${AUTO} (U1:auth)`,
      last: "@unlock\tnot-needed\tmerge",
    });

    // Secrets surface check on file-backed understand-scope: branch name carrying a token-shaped secret is refused before posting.
    const secretBranch = `secret-${["ghp", "Zk3vQ9xW7bN2mR8tY5cL1pD6sF4gH0jKaBcE"].join("_")}`;
    git(d, "checkout", "-q", "-b", secretBranch);
    const beforeCount = store[ISSUE]?.length ?? 0;
    const recSecretBranch = await runGate(
      ["record", "understand-scope", "--issue", ISSUE, "--verdict", "PASS", "--artifact", scopeNote, "--evidence", "trigger: none", "--actor", "op@example.com"],
      d,
    );
    expect(recSecretBranch.code).toBe(2);
    expect(recSecretBranch.err).toContain("the branch name holds a secret");
    expect(recSecretBranch.err).not.toContain(secretBranch);
    expect(store[ISSUE]?.length ?? 0).toBe(beforeCount);
    git(d, "checkout", "-q", "feat");
    git(d, "branch", "-D", secretBranch);

    // 4. Superseded understand-scope with tampered inline digest followed by a clean latest receipt fails closed as understand-scope history bad-digest.
    const tamperedEarlier = bound("understand-scope", head, ISSUE, {
      user_impact: "U1",
      evidence: [{ kind: "text", content: "trigger: none", sha256: sha256Hex("trigger: one-way-door") }],
    });
    const cleanLatest = bound("understand-scope", head, ISSUE, {
      user_impact: "U1",
      evidence: [line("trigger: none")],
    });
    const rTamperedHistory = await unlock(d, { issue: [tamperedEarlier, cleanLatest, dfHead], headSha: head });
    expect(rTamperedHistory.rc).toBe(3);
    expect(rTamperedHistory.stdout).toStartWith("@door\tone-way\tunderstand-scope history bad-digest\n");
  });
});
