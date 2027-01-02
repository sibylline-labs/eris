/**
 * `eris gate record --why` and merge-commit `why: main-merge (<sha12>)` auto-inference at both
 * the library (`recordGate`, `skipGate`, `sanitizeWhy`, `mergeCommitHead`) and CLI (`gateHandler`)
 * seams, over a real loopback `Bun.serve` receipt store and real git checkouts under `.scratch/`.
 *
 * Red when:
 *  - explicit `--why` fails to emit a sanitized single-line `why: <reason>` text evidence entry with matching sha256;
 *  - empty, whitespace-only, control/invisible-only, oversized, or secret-bearing `--why` is accepted or echoed;
 *  - a merge commit (2+ parents) re-recording a gate without `--why` omits `why: main-merge (<12-hex>)`;
 *  - a non-merge commit, a first receipt on a gate, a `SKIPPED` receipt, or a receipt with caller `why:` emits an unwanted `why:` line (or makes an extra `GET /v1/gates/receipts` on non-merge commits);
 *  - git or receipt-listing failure blocks `record` instead of failing open by omitting `why:`.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type GateReceipt, gatesEndpoint, INLINE_MAX_BYTES, sha256Hex } from "eris/gates-contract";
import { gateHandler } from "../plugins/gate/gate";
import { GateFailure } from "../plugins/gate/failure";
import { liveGit, mergeCommitHead } from "../plugins/gate/git";
import { recordGate, sanitizeWhy, skipGate, SURFACE_LOCK_GATE } from "../plugins/gate/record";
import { CliExit } from "../src/cli/ts-verb";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
const ORG = "01HZX3K5Q8W2N4R6T8V0Y2B4D6";
const LOGIN = ["sib", ORG, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const FAKE_GH_SECRET = ["ghp", "1234567890abcdef1234567890abcdef1234"].join("_");
const ISSUE = "ABC-7";

interface StoredRow {
  comment_id: string;
  created_at: string;
  marker_version: "v2";
  payload: GateReceipt;
}

interface Seen {
  method: string;
  path: string;
  query: URLSearchParams;
  body: string;
}

let sandbox: string;
let home: string;
let server: ReturnType<typeof Bun.serve>;
let store: Record<string, StoredRow[]>;
let seen: Seen[];
let clock: number;
let listOverride: ((s: Seen) => Response | undefined) | undefined;

const at = () => new Date(Date.UTC(2026, 10, 17, 12, 0, clock++)).toISOString();

function route(s: Seen): Response {
  if (s.method === "GET" && s.path === "/v1/gates/receipts") {
    const custom = listOverride?.(s);
    if (custom !== undefined) return custom;
    const issue = s.query.get("issue") ?? "";
    const receipts = (store[issue] ?? []).map((r) => ({ ...r, source: "olympus", record_sha256: null, author: { kind: "app", name: null } }));
    return Response.json({ issue, receipts, invalid: 0, contract_version: "gates-contract/v1" });
  }
  if (s.method === "POST" && s.path === "/v1/gates/receipts") {
    const body = JSON.parse(s.body) as { comment_id: string; issue: string; receipt: GateReceipt };
    const row: StoredRow = { comment_id: body.comment_id, created_at: at(), marker_version: "v2", payload: body.receipt };
    (store[body.issue] ??= []).push(row);
    return Response.json(
      { comment_id: body.comment_id, issue: body.issue, gate: body.receipt.gate, created_at: row.created_at, record_sha256: sha256Hex(JSON.stringify(body.receipt)), contract_version: "gates-contract/v1" },
      { status: 201 },
    );
  }
  return Response.json({ status: 404, code: "not_found" }, { status: 404, headers: { "content-type": "application/problem+json" } });
}

beforeAll(() => {
  mkdirSync(join(REPO, ".scratch"), { recursive: true });
  sandbox = realpathSync(mkdtempSync(join(REPO, ".scratch", "gate-record-why-")));
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const s: Seen = { method: req.method, path: url.pathname, query: url.searchParams, body: await req.text() };
      seen.push(s);
      return route(s);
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
  seen = [];
  clock = 0;
  listOverride = undefined;
});

function git(cwd: string, ...args: string[]): string {
  const r = Bun.spawnSync(["git", "-c", "user.email=t@example.com", "-c", "user.name=T", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    env: { PATH: process.env.PATH, HOME: home },
  });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
}

/** A hosted checkout whose HEAD is pushed to `origin/main`, with `note.md`. */
function makeRepo(): string {
  const dir = realpathSync(mkdtempSync(join(sandbox, "repo-")));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "remote", "add", "origin", "https://github.com/acme/widgets.git");
  writeFileSync(join(dir, "note.md"), "base\n");
  git(dir, "add", "note.md");
  git(dir, "commit", "-q", "-m", "init");
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  return dir;
}

/** Create a 2-parent merge commit on `feat` from `main`, pushed to `origin/feat`, returning the full HEAD sha. */
function makeMergeCommit(dir: string): string {
  git(dir, "checkout", "-q", "-b", "feat");
  writeFileSync(join(dir, "feat.txt"), "feature\n");
  git(dir, "add", "feat.txt");
  git(dir, "commit", "-q", "-m", "feat work");
  git(dir, "checkout", "-q", "main");
  writeFileSync(join(dir, "main.txt"), "main update\n");
  git(dir, "add", "main.txt");
  git(dir, "commit", "-q", "-m", "main work");
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(dir, "checkout", "-q", "feat");
  git(dir, "merge", "-q", "--no-ff", "main", "-m", "merge main");
  const head = git(dir, "rev-parse", "HEAD");
  git(dir, "update-ref", "refs/remotes/origin/feat", head);
  return head;
}

/** Create a 3-parent octopus merge commit on `oct`, pushed to `origin/oct`, returning the full HEAD sha. */
function makeOctopusMergeCommit(dir: string): string {
  git(dir, "checkout", "-q", "-b", "b1");
  writeFileSync(join(dir, "b1.txt"), "1\n");
  git(dir, "add", "b1.txt");
  git(dir, "commit", "-q", "-m", "b1");
  git(dir, "checkout", "-q", "main");
  git(dir, "checkout", "-q", "-b", "b2");
  writeFileSync(join(dir, "b2.txt"), "2\n");
  git(dir, "add", "b2.txt");
  git(dir, "commit", "-q", "-m", "b2");
  git(dir, "checkout", "-q", "main");
  git(dir, "checkout", "-q", "-b", "oct");
  writeFileSync(join(dir, "oct.txt"), "oct\n");
  git(dir, "add", "oct.txt");
  git(dir, "commit", "-q", "-m", "oct base");
  git(dir, "merge", "-q", "--no-ff", "b1", "b2", "-m", "octopus merge");
  const head = git(dir, "rev-parse", "HEAD");
  git(dir, "update-ref", "refs/remotes/origin/oct", head);
  return head;
}

async function runCli(args: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = "";
  let stderr = "";
  const ctx = {
    env: { PATH: process.env.PATH, HOME: home },
    stdin: new ReadableStream<Uint8Array>(),
    stdout: { write: (s: string) => { stdout += s; return true; } },
    stderr: { write: (s: string) => { stderr += s; return true; } },
    erisDir: REPO,
    tty: false,
    format: "text" as const,
  };
  let code: number;
  try {
    code = await gateHandler({}, { home, cwd })(args, ctx);
  } catch (e) {
    if (e instanceof CliExit) code = e.code;
    else throw e;
  }
  return { code, stdout, stderr };
}

function makeEndpoint() {
  const ep = gatesEndpoint(`http://127.0.0.1:${server.port}`, LOGIN);
  if (!ep.ok) throw new Error(ep.failure.what);
  return ep.value;
}

function whyEntries(receipt: GateReceipt): string[] {
  return receipt.evidence.flatMap((e) => (e.kind === "text" && /^why:/i.test(e.content) ? [e.content] : []));
}

describe("sanitizeWhy", () => {
  // admits: multiline, ANSI, or bidi/invisible control characters break single-line receipt rendering; no type holds string content hygiene.
  it("collapses multiline, tabs, ANSI escapes, and invisible/bidi characters into a single line", () => {
    const raw = "  remediation\r\n\tround  2\u202E \x1b[31mafter\x1b[0m\u200B  fix\u2028done  ";
    expect(sanitizeWhy(raw)).toBe("remediation round 2 after fix done");
  });

  // admits: whitespace- or invisible-only --why strings slip past a naive raw trim check; no type holds post-sanitization emptiness.
  it("returns empty string for whitespace, newlines, ANSI, and invisible characters only", () => {
    expect(sanitizeWhy("   \r\n\t  ")).toBe("");
    expect(sanitizeWhy("\u200B\uFEFF\x1b[0m\x07\u2028")).toBe("");
  });
});

describe("mergeCommitHead", () => {
  // admits: root/1-parent commits misread as merges or 2+/3+-parent merges missed; git rev-list output is parsed at runtime.
  it("returns null for root commit and 1-parent commit, and 12-hex sha for 2-parent and 3-parent merges", async () => {
    const g = liveGit({ PATH: process.env.PATH, HOME: home });
    const dir = makeRepo();
    expect(await mergeCommitHead(g, dir)).toBeNull();

    writeFileSync(join(dir, "one.txt"), "one\n");
    git(dir, "add", "one.txt");
    git(dir, "commit", "-q", "-m", "second");
    expect(await mergeCommitHead(g, dir)).toBeNull();

    const mergeHead = makeMergeCommit(dir);
    expect(await mergeCommitHead(g, dir)).toBe(mergeHead.slice(0, 12).toLowerCase());

    const octDir = makeRepo();
    const octHead = makeOctopusMergeCommit(octDir);
    expect(await mergeCommitHead(g, octDir)).toBe(octHead.slice(0, 12).toLowerCase());

    const nonGit = realpathSync(mkdtempSync(join(sandbox, "nogit-")));
    const gIsolated = liveGit({ PATH: process.env.PATH, HOME: home, GIT_CEILING_DIRECTORIES: sandbox });
    expect(await mergeCommitHead(gIsolated, nonGit)).toBeNull();
  });

  // admits: git rev-list --parents obeys shallow-clone grafts and drops merge parents under --depth=1; git cat-file -p HEAD must read raw commit headers without mistaking body lines for parents.
  it("detects merge commits in a --depth=1 shallow clone and ignores 'parent ' lines in commit bodies", async () => {
    const g = liveGit({ PATH: process.env.PATH, HOME: home });
    const dir = makeRepo();
    const mergeHead = makeMergeCommit(dir);
    const shallow = realpathSync(mkdtempSync(join(sandbox, "shallow-")));
    git(sandbox, "clone", "-q", "--depth=1", `file://${dir}`, shallow);
    expect(await mergeCommitHead(g, shallow)).toBe(mergeHead.slice(0, 12).toLowerCase());

    const bodyDir = makeRepo();
    const fakeParentA = "a".repeat(40);
    const fakeParentB = "b".repeat(40);
    writeFileSync(join(bodyDir, "one.txt"), "one\n");
    git(bodyDir, "add", "one.txt");
    git(bodyDir, "commit", "-q", "-m", `not a merge\n\nparent ${fakeParentA}\nparent ${fakeParentB}`);
    expect(await mergeCommitHead(g, bodyDir)).toBeNull();
  });
});

function findTextEntry(receipt: GateReceipt, content: string) {
  return receipt.evidence.find((e): e is { readonly kind: "text"; readonly content: string; readonly sha256: string } => e.kind === "text" && e.content === content);
}

describe("eris gate record --why", () => {
  // admits: CLI flag wiring drops or corrupts --why or skips sha256 hashing; exercised across gateHandler and loopback HTTP.
  it("appends sanitized single-line 'why: <reason>' text evidence with matching sha256 via CLI", async () => {
    const dir = makeRepo();
    const res = await runCli(
      ["record", "posture-check", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "note.md", "--why", "  remediation\n\tround 2\x1b[32m!\x1b[0m  "],
      dir,
    );
    expect(res.code).toBe(0);
    const saved = store[ISSUE]?.[0]?.payload;
    expect(saved).toBeDefined();
    expect(saved!.schema).toBe("gate-receipt@v2");
    const entry = findTextEntry(saved!, "why: remediation round 2!");
    expect(entry).toBeDefined();
    expect(entry!.sha256).toBe(sha256Hex("why: remediation round 2!"));
  });

  // admits: empty, whitespace-only, or control-only --why posts a receipt instead of rejecting; runtime validation check.
  it("rejects empty, whitespace-only, and control/invisible-only --why without posting a receipt", async () => {
    const dir = makeRepo();
    const empty = await runCli(["record", "posture-check", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "note.md", "--why", ""], dir);
    expect(empty.code).toBe(1);
    expect(empty.stderr).toContain("--why");
    expect(store[ISSUE] ?? []).toHaveLength(0);

    for (const bad of ["   \n\t  ", "\u200B\x1b[0m\uFEFF"]) {
      const res = await runCli(["record", "posture-check", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "note.md", "--why", bad], dir);
      expect(res.code).toBe(2);
      expect(res.stderr).toContain("--why");
      expect(store[ISSUE] ?? []).toHaveLength(0);
    }
  });

  // admits: secret-bearing --why bypasses secret scan or leaks its literal into stderr; runtime secret-scan enforcement.
  it("rejects secret-bearing --why with gate-secret-detected without echoing the secret", async () => {
    const dir = makeRepo();
    const res = await runCli(
      ["record", "posture-check", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "note.md", "--why", `rotate ${FAKE_GH_SECRET}`],
      dir,
    );
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("gate-secret-detected");
    expect(res.stderr).not.toContain(FAKE_GH_SECRET);
    expect(store[ISSUE] ?? []).toHaveLength(0);
  });

  // admits: ANSI/OSC-split credentials evade raw scan and reassemble in sanitizeWhy, OSC-hidden credentials evade post-sanitization scan after stripping, and mnd_ handles or split extra rules bypass either scan layer.
  it("rejects ANSI-split, OSC-split, OSC-hidden, mnd_ handle, and ANSI-split extra-rule secrets in --why", async () => {
    const dir = makeRepo();
    const ansiSplit = `rotate ${FAKE_GH_SECRET.slice(0, 3)}\x1b[31m${FAKE_GH_SECRET.slice(3)}`;
    const oscSplit = `rotate ${FAKE_GH_SECRET.slice(0, 3)}\x1b]0;title\x07${FAKE_GH_SECRET.slice(3)}`;
    const oscHidden = `\x1b]0;${FAKE_GH_SECRET}\x07remediation round 2`;
    const handle = ["mnd", ORG, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
    for (const [label, value, rule] of [
      ["ansi-split", ansiSplit, "github-pat"],
      ["osc-split", oscSplit, "github-pat"],
      ["osc-hidden", oscHidden, "github-pat"],
      ["mandate-handle", `re-run after ${handle}`, "mandate-handle"],
    ] as const) {
      seen = [];
      const res = await runCli(["record", "posture-check", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "note.md", "--why", value], dir);
      expect({ label, code: res.code, sent: seen.length }).toEqual({ label, code: 2, sent: 0 });
      expect(res.stderr).toContain("gate-secret-detected");
      expect(res.stderr).toContain(`--why holds a secret (${rule})`);
      expect(res.stderr).not.toContain(FAKE_GH_SECRET);
      expect(res.stderr).not.toContain(handle);
    }

    // Extra rules must also run post-sanitization so an ANSI-split custom token cannot slip through.
    const g = liveGit({ PATH: process.env.PATH, HOME: home });
    const runWithExtra = {
      ep: makeEndpoint(),
      g,
      cwd: dir,
      now: new Date("2026-11-17T12:00:00Z"),
      retry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
      extraSecretRules: (text: string) => (text.includes("xyzzy-1234") ? ["xyzzy"] : []),
    };
    seen = [];
    let caught: unknown;
    try {
      await recordGate(runWithExtra, { gate: "posture-check", issue: ISSUE, verdict: "PASS", artifact: "note.md", why: "xyz\x1b[31mzy-1234", evidence: [], actor: "t@example.com" });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(GateFailure);
    expect((caught as GateFailure).failure.slug).toBe("gate-secret-detected");
    expect((caught as GateFailure).failure.what).toContain("xyzzy");
    expect(seen).toHaveLength(0);
    expect(store[ISSUE] ?? []).toHaveLength(0);
  });

  // admits: oversized --why bypasses INLINE_MAX_BYTES; runtime byte-length check before secret scan and sanitizeWhy.
  it("rejects --why exceeding INLINE_MAX_BYTES with gate-evidence-too-large before scanning or sanitizing", async () => {
    const dir = makeRepo();
    const tooLong = "x".repeat(INLINE_MAX_BYTES);
    const res = await runCli(["record", "posture-check", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "note.md", "--why", tooLong], dir);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("gate-evidence-too-large");
    expect(store[ISSUE] ?? []).toHaveLength(0);

    // Raw bytes padded with stripped whitespace/ANSI must be rejected before refuseSecretFlags/sanitizeWhy.
    const g = liveGit({ PATH: process.env.PATH, HOME: home });
    const throwingRun = {
      ep: makeEndpoint(),
      g,
      cwd: dir,
      now: new Date("2026-11-17T12:00:00Z"),
      retry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
      extraSecretRules: (text: string) => {
        if (text.includes("sentinel")) throw new Error("should not scan oversized raw --why");
        return [];
      },
    };
    seen = [];
    let caught: unknown;
    try {
      await recordGate(throwingRun, { gate: "posture-check", issue: ISSUE, verdict: "PASS", artifact: "note.md", why: `${" ".repeat(INLINE_MAX_BYTES)}sentinel`, evidence: [], actor: "t@example.com" });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(GateFailure);
    expect((caught as GateFailure).failure.slug).toBe("gate-evidence-too-large");
    expect((caught as GateFailure).failure.exit).toBe(2);
    expect(seen).toHaveLength(0);
    expect(store[ISSUE] ?? []).toHaveLength(0);
  });

  // admits: merge re-record omits why:, non-merge triggers extra listing GET, or explicit/caller why: gets duplicated.
  it("auto-infers 'why: main-merge (<12-hex>)' when HEAD is a merge commit and an earlier receipt exists for the same gate", async () => {
    const dir = makeRepo();
    const first = await runCli(["record", "posture-check", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "note.md"], dir);
    expect(first.code).toBe(0);
    expect(whyEntries(store[ISSUE]![0]!.payload)).toEqual([]);

    // Non-merge repeat receipt: no why:, and no extra GET /v1/gates/receipts call.
    seen = [];
    const nonMergeRepeat = await runCli(["record", "posture-check", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "note.md"], dir);
    expect(nonMergeRepeat.code).toBe(0);
    expect(whyEntries(store[ISSUE]![1]!.payload)).toEqual([]);
    expect(seen.some((s) => s.method === "GET" && s.path === "/v1/gates/receipts")).toBe(false);

    // Move to a merge commit: a DIFFERENT gate has no earlier receipt, so omit why:.
    const mergeHead = makeMergeCommit(dir);
    const otherGate = await runCli(["record", "plan-review", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "note.md"], dir);
    expect(otherGate.code).toBe(0);
    expect(whyEntries(store[ISSUE]![2]!.payload)).toEqual([]);

    // Same gate on merge commit: infer why: main-merge (<12-hex>).
    const inferred = await runCli(["record", "posture-check", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "note.md"], dir);
    expect(inferred.code).toBe(0);
    const expectedLine = `why: main-merge (${mergeHead.slice(0, 12).toLowerCase()})`;
    expect(whyEntries(store[ISSUE]![3]!.payload)).toEqual([expectedLine]);
    const whyItem = findTextEntry(store[ISSUE]![3]!.payload, expectedLine);
    expect(whyItem?.sha256).toBe(sha256Hex(expectedLine));

    // Explicit --why overrides auto-inference on a merge commit.
    const explicit = await runCli(["record", "posture-check", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "note.md", "--why", "remediation round 3"], dir);
    expect(explicit.code).toBe(0);
    expect(whyEntries(store[ISSUE]![4]!.payload)).toEqual(["why: remediation round 3"]);

    // Caller-supplied --evidence "why: ..." suppresses duplicate auto-inference.
    const callerWhy = await runCli(["record", "posture-check", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "note.md", "--evidence", "why: manual note"], dir);
    expect(callerWhy.code).toBe(0);
    expect(whyEntries(store[ISSUE]![5]!.payload)).toEqual(["why: manual note"]);
  });

  // admits: 3-parent octopus merge missed by an exact === 2 parent check; real git octopus merge at runtime.
  it("auto-infers for 3-parent octopus merges too", async () => {
    const dir = makeRepo();
    const first = await runCli(["record", "posture-check", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "note.md"], dir);
    expect(first.code).toBe(0);
    const octHead = makeOctopusMergeCommit(dir);
    const second = await runCli(["record", "posture-check", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "note.md"], dir);
    expect(second.code).toBe(0);
    expect(whyEntries(store[ISSUE]![1]!.payload)).toEqual([`why: main-merge (${octHead.slice(0, 12).toLowerCase()})`]);
  });

  // admits: skipGate inherits merge auto-inference into SKIPPED receipts; runtime seam test.
  it("does not auto-infer why: on SKIPPED receipts written via skipGate", async () => {
    const dir = makeRepo();
    makeMergeCommit(dir);
    const g = liveGit({ PATH: process.env.PATH, HOME: home });
    const run = { ep: makeEndpoint(), g, cwd: dir, now: new Date("2026-11-17T12:00:00Z"), retry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 } };
    await recordGate(run, { gate: "plan-review", issue: ISSUE, verdict: "PASS", artifact: "note.md", evidence: [], actor: "t@example.com" });
    const skipped = await skipGate(run, { gate: "plan-review", issue: ISSUE, artifact: "note.md", reason: "not applicable here", authorized: "alice asked: skip", actor: "t@example.com" });
    expect(whyEntries(skipped.receipt)).toEqual([]);
  });

  // admits: listing HTTP failure or invalid marker count blocks recording during optional why: inference instead of failing open.
  it("fails open and omits why: when receipt listing fails or returns invalid>0 on a merge commit", async () => {
    const dir = makeRepo();
    makeMergeCommit(dir);
    listOverride = () => Response.json({ status: 500, code: "boom" }, { status: 500, headers: { "content-type": "application/problem+json" } });
    const r500 = await runCli(["record", "posture-check", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "note.md"], dir);
    expect(r500.code).toBe(0);
    expect(whyEntries(store[ISSUE]![0]!.payload)).toEqual([]);

    listOverride = (s) => Response.json({ issue: s.query.get("issue") ?? ISSUE, receipts: [], invalid: 2, contract_version: "gates-contract/v1" });
    const rInvalid = await runCli(["record", "posture-check", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "note.md"], dir);
    expect(rInvalid.code).toBe(0);
    expect(whyEntries(store[ISSUE]![1]!.payload)).toEqual([]);
  });

  // admits: shared surface-ledger writes (unlocked-*, surface-lock) and reason-bearing records inherit false why: main-merge lines and extra GET /v1/gates/receipts calls on merge-commit HEADs.
  it("does not auto-infer why: or list receipts for allowReservedGate, surface-lock, or records carrying reason", async () => {
    const dir = makeRepo();
    const mergeHead = makeMergeCommit(dir);
    const g = liveGit({ PATH: process.env.PATH, HOME: home });
    const run = { ep: makeEndpoint(), g, cwd: dir, now: new Date("2026-11-17T12:00:00Z"), retry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 } };

    // Seed prior receipts for each gate so auto-inference would fire if unguarded.
    await recordGate(run, { gate: "unlocked-merge", issue: ISSUE, verdict: "PASS", artifact: "note.md", evidence: [], actor: "t@example.com", allowReservedGate: true });
    await recordGate(run, { gate: SURFACE_LOCK_GATE, issue: ISSUE, verdict: "PASS", artifact: "note.md", evidence: [], actor: "t@example.com" });
    await recordGate(run, { gate: "posture-check", issue: ISSUE, verdict: "PASS", artifact: "note.md", evidence: [], actor: "t@example.com" });

    seen = [];
    const unlocked = await recordGate(run, { gate: "unlocked-merge", issue: ISSUE, verdict: "PASS", artifact: "note.md", evidence: [], actor: "t@example.com", allowReservedGate: true });
    expect(whyEntries(unlocked.receipt)).toEqual([]);
    expect(seen.some((s) => s.method === "GET" && s.path === "/v1/gates/receipts")).toBe(false);

    seen = [];
    const lock = await recordGate(run, { gate: SURFACE_LOCK_GATE, issue: ISSUE, verdict: "AMENDED", artifact: "note.md", evidence: [], actor: "t@example.com" });
    expect(whyEntries(lock.receipt)).toEqual([]);
    expect(seen.some((s) => s.method === "GET" && s.path === "/v1/gates/receipts")).toBe(false);

    seen = [];
    const reasoned = await recordGate(run, { gate: "posture-check", issue: ISSUE, verdict: "PASS", artifact: "note.md", evidence: [], actor: "t@example.com", reason: "explicit reason" });
    expect(whyEntries(reasoned.receipt)).toEqual([]);
    expect(seen.some((s) => s.method === "GET" && s.path === "/v1/gates/receipts")).toBe(false);

    // PAIRED: a normal gate on the same merge commit still infers why: main-merge (<12-hex>).
    const normal = await recordGate(run, { gate: "posture-check", issue: ISSUE, verdict: "PASS", artifact: "note.md", evidence: [], actor: "t@example.com" });
    expect(whyEntries(normal.receipt)).toEqual([`why: main-merge (${mergeHead.slice(0, 12).toLowerCase()})`]);
  });

  // admits: throwing cat-file probe blocks recordGate on a git repo instead of failing open.
  it("fails open when git cannot determine merge status on a file artifact", async () => {
    const dir = makeRepo();
    const baseGit = liveGit({ PATH: process.env.PATH, HOME: home });
    const g = {
      env: baseGit.env,
      run: async (argv: readonly string[], opts?: { readonly env?: Record<string, string | undefined>; readonly timeoutMs?: number }) => {
        if (argv.includes("cat-file")) throw new Error("git unavailable");
        return baseGit.run(argv, opts);
      },
    };
    const run = { ep: makeEndpoint(), g, cwd: dir, now: new Date("2026-11-17T12:00:00Z"), retry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 } };
    const recorded = await recordGate(run, { gate: "posture-check", issue: ISSUE, verdict: "PASS", artifact: "note.md", evidence: [], actor: "t@example.com" });
    expect(whyEntries(recorded.receipt)).toEqual([]);
  });

  // admits: direct library callers bypass CLI validation and could record an empty or blank why: line.
  it("rejects empty and blank --why at the recordGate library seam with exit 2", async () => {
    const dir = makeRepo();
    const g = liveGit({ PATH: process.env.PATH, HOME: home });
    const run = { ep: makeEndpoint(), g, cwd: dir, now: new Date("2026-11-17T12:00:00Z"), retry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 } };
    for (const bad of ["", "   "]) {
      let caught: unknown;
      try {
        await recordGate(run, { gate: "posture-check", issue: ISSUE, verdict: "PASS", artifact: "note.md", why: bad, evidence: [], actor: "t@example.com" });
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(GateFailure);
      expect((caught as GateFailure).failure.exit).toBe(2);
    }
    expect(store[ISSUE] ?? []).toHaveLength(0);
  });
});
