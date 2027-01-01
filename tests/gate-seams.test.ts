/**
 * Distribution seams and parity behaviours on `gatePlugin(defaults)` and `eris/sdk`:
 * `resolveActor`, `burdenSurfaces`, `pulled(ctx, { cwd, home, issue })`, function-form `ladderFile`,
 * `receiptLink` (stderr note, store sha mismatch), `subcommands` dispatch
 * & built-in collision guard, `--asks` output on receipt listing failure, detached-worktree
 * `ls-remote` push fallback (and fail-closed on unreachable origin), oversized `final-gates.diff`
 * `diff-rebuild:` recording & re-derivation, and the lazy SDK programmatic helpers.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { RUNGS, sha256Hex } from "eris/gates-contract";
import { locateArtifact, resolveArtifact } from "../plugins/gate/artifact";
import { liveGit, type Git } from "../plugins/gate/git";
import {
  CliExit,
  type GateDefaults,
  type GateDeps,
  gateHandler,
  gateHumanSignoff,
  gatePlugin,
  gateRows,
  judgeGateMonotone,
  linearReviewHandler,
  listGateReceipts,
  readGateLadder,
  recordGateReceipt,
  surfaceHandler,
} from "eris/sdk";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
const ORG = "01HZX3K5Q8W2N4R6T8V0Y2B4D6";
const LOGIN = ["sib", ORG, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const ISSUE = "ABC-42";
const LEDGER = "ABC-90";
const HUMAN_BEFORE = RUNGS[0];

interface StoredRow {
  comment_id: string;
  created_at: string;
  marker_version: "v2";
  payload: Record<string, unknown>;
  prose: string;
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
let asks: unknown[];
let override: Record<string, (s: Seen) => Response | undefined>;

const problem = (status: number, code: string) => Response.json({ status, code }, { status, headers: { "content-type": "application/problem+json" } });
const at = () => new Date(Date.UTC(2026, 10, 17, 10, 0, clock++)).toISOString();

function git(dir: string, args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "Ada", GIT_AUTHOR_EMAIL: "ada@example.com", GIT_COMMITTER_NAME: "Ada", GIT_COMMITTER_EMAIL: "ada@example.com" } });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed in ${dir}: ${r.stderr}`);
  return r.stdout.trim();
}

function makeCtx(env: Record<string, string | undefined> = {}) {
  let out = "";
  let err = "";
  const ctx = {
    erisDir: REPO,
    env: { PATH: process.env.PATH, HOME: home, GIT_CEILING_DIRECTORIES: sandbox, ...env },
    stdout: { write: (s: string) => ((out += s), true) },
    stderr: { write: (s: string) => ((err += s), true) },
    isTty: false,
    format: "text" as const,
  };
  return { ctx, out: () => out, err: () => err };
}

async function runGate(args: string[], defaults: GateDefaults = {}, deps: GateDeps = {}, env: Record<string, string | undefined> = {}) {
  const { ctx, out, err } = makeCtx(env);
  try {
    const code = await gateHandler(defaults, { home, sleep: async () => {}, jitter: () => 0, expectDelaysMs: [0], ...deps })(args, ctx);
    return { code, out: out(), err: err() };
  } catch (e) {
    if (e instanceof CliExit) return { code: e.code, out: out(), err: err() };
    throw e;
  }
}

async function runSurface(args: string[], defaults: GateDefaults = {}, deps: GateDeps = {}, env: Record<string, string | undefined> = {}) {
  const { ctx, out, err } = makeCtx(env);
  try {
    const code = await surfaceHandler(defaults, { home, sleep: async () => {}, jitter: () => 0, ...deps })(args, ctx);
    return { code, out: out(), err: err() };
  } catch (e) {
    if (e instanceof CliExit) return { code: e.code, out: out(), err: err() };
    throw e;
  }
}

beforeAll(() => {
  mkdirSync(join(REPO, ".scratch"), { recursive: true });
  sandbox = realpathSync(mkdtempSync(join(REPO, ".scratch", "gate-seams-")));
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const s: Seen = { method: req.method, path: url.pathname, query: url.searchParams, body: await req.text() };
      seen.push(s);
      const custom = override[`${s.method} ${s.path}`]?.(s);
      if (custom !== undefined) return custom;
      if (s.method === "GET" && s.path === "/v1/gates/receipts") {
        const issue = s.query.get("issue") ?? "";
        const receipts = (store[issue] ?? []).map((r) => ({ comment_id: r.comment_id, created_at: r.created_at, marker_version: r.marker_version, payload: r.payload, source: "marker", record_sha256: null, author: { kind: "app", name: null } }));
        return Response.json({ issue, receipts, invalid: 0, contract_version: "gates-contract/v1" });
      }
      if (s.method === "POST" && s.path === "/v1/gates/receipts") {
        const body = JSON.parse(s.body) as { comment_id: string; issue: string; receipt: Record<string, unknown>; prose: string };
        const row: StoredRow = { comment_id: body.comment_id, created_at: at(), marker_version: "v2", payload: body.receipt, prose: body.prose };
        (store[body.issue] ??= []).push(row);
        return Response.json(
          { comment_id: body.comment_id, issue: body.issue, gate: body.receipt.gate, created_at: row.created_at, record_sha256: sha256Hex(JSON.stringify(body.receipt)), contract_version: "gates-contract/v1" },
          { status: 201 },
        );
      }
      if (s.method === "GET" && s.path.startsWith("/v1/gates/artifacts/")) return problem(404, "artifact_not_found");
      if (s.method === "GET" && s.path === "/v1/asks") return Response.json({ asks, next: null });
      return problem(404, "not_found");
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
  asks = [];
  override = {};
});

describe("GateDefaults seams", () => {
  // admits: integration: resolveActor, pulled({cwd,home}), ladderFile(ctx), and burdenSurfaces must each reach the verb engines end-to-end across record, skip, check, and surface lock/unlock; static types alone cannot verify runtime wiring.
  it("routes resolveActor, pulled({cwd, home}), ladderFile(ctx), and burdenSurfaces through record, skip, check, and surface", async () => {
    const work = realpathSync(mkdtempSync(join(sandbox, "seams-")));
    const note = join(work, "plan.md");
    writeFileSync(note, "# plan\n");
    const ladder = join(work, "ladder.yaml");
    writeFileSync(ladder, `classes:\n  U1: ${HUMAN_BEFORE}\n`);
    const rubric = join(work, "rubric.yaml");
    writeFileSync(rubric, "surfaces:\n  auth: [test-run]\n");
    mkdirSync(join(work, ".claude"), { recursive: true });
    writeFileSync(join(work, ".claude", "surfaces.yml"), `surfaces:\n  auth:\n    paths: ["src/auth/**"]\n    ledger: ${LEDGER}\n`);

    const pulledReqs: Array<{ cwd?: string; home?: string }> = [];
    const actorCalls: string[] = [];
    const burdenReqs: Array<{ cwd: string; base: string; headSha?: string | undefined }> = [];
    const defaults: GateDefaults = {
      pulled: async (_ctx, req) => {
        pulledReqs.push({ cwd: req?.cwd, home: req?.home });
        return { ok: true, value: null };
      },
      ladderFile: () => ladder,
      resolveActor: async (req) => {
        actorCalls.push(req.flag ?? "(auto)");
        return { actor: req.flag ?? "session:house-42", actorInfo: { kind: "session", runtime: "opencode", name: "house-loop" } };
      },
      burdenSurfaces: async (req) => {
        burdenReqs.push({ cwd: req.cwd, base: req.base, headSha: req.headSha });
        return { changed: ["src/auth/a.ts"], surfaces: ["auth"], known: ["auth"] };
      },
    };

    const rec = await runGate(["record", "final-gates", "--issue", ISSUE, "--verdict", "PASS", "--artifact", note, "--impact", "U1"], defaults, { cwd: work });
    expect(rec.code).toBe(0);
    expect(store[ISSUE]![0]!.payload.actor).toBe("session:house-42");
    expect(store[ISSUE]![0]!.payload.actor_info).toEqual({ kind: "session", runtime: "opencode", name: "house-loop" });
    expect(pulledReqs[0]).toEqual({ cwd: work, home });

    const sk = await runGate(["skip", "revert-path", "--issue", ISSUE, "--reason", "not needed in sandbox", "--authorized", "Ada asked: skip it", "--artifact", note], defaults, { cwd: work });
    expect(sk.code).toBe(0);
    expect(store[ISSUE]![1]!.payload.actor).toBe("session:house-42");

    // Function-form ladderFile puts U1 at the human-before rung and burdenSurfaces reports crossing `auth` requiring `test-run`.
    const chk = await runGate(["check", "--issue", ISSUE, "--gates", "final-gates", "--burden", rubric, "--base", "main"], defaults, { cwd: work });
    expect(chk.code).toBe(3);
    expect(chk.out).toContain("burden\tunmet\ttest-run\n");
    expect(chk.out).toContain(`@door\t${HUMAN_BEFORE}\tU1:auth\n`);
    expect(burdenReqs[0]).toEqual({ cwd: work, base: "main", headSha: undefined });

    // Explicit 40-hex --head-sha is normalized to lowercase and forwarded to burdenSurfaces; non-40-hex fails closed before calling it.
    const explicitSha = "ABCDEF0123456789".repeat(2) + "ABCDEF01";
    await runGate(["check", "--issue", ISSUE, "--gates", "final-gates", "--burden", rubric, "--base", "main", "--head-sha", explicitSha], defaults, { cwd: work });
    expect(burdenReqs[1]).toEqual({ cwd: work, base: "main", headSha: explicitSha.toLowerCase() });
    const badHeadChk = await runGate(["check", "--issue", ISSUE, "--gates", "final-gates", "--burden", rubric, "--base", "main", "--head-sha", "not-a-sha"], defaults, { cwd: work });
    expect(badHeadChk.code).toBe(3);
    expect(badHeadChk.err).toContain("slug: gate-burden-unresolved");
    expect(burdenReqs).toHaveLength(2);

    // Surface lock and unlock use resolveActor too.
    const lock = await runSurface(["lock", "auth", "--reason", "incident", "--authorized", "Ada asked: freeze"], defaults, { cwd: work });
    expect(lock.code).toBe(0);
    expect(store[LEDGER]![0]!.payload.actor).toBe("session:house-42");
    expect(actorCalls).toEqual(["(auto)", "(auto)", "(auto)"]);
  });

  // admits: integration: a verb that drops the issue, or honours a --doctrine naming the org's unscoped file, judges the change under another scope's policy and the receipt says nothing of it; seen on the grant's refusal and the posted doctrine.
  it("resolves the tree by the verb's issue, reads an owned --doctrine as the resolved one and stamps its scope", async () => {
    const work = realpathSync(mkdtempSync(join(sandbox, "scoped-")));
    const file = (name: string, text: string) => {
      writeFileSync(join(work, name), text);
      return join(work, name);
    };
    const doctrine = (mode: string) => `active: ci\n\n## ci\nCI\n- x\n\n\`\`\`yaml\npolicy:\n  gates:\n    e2e: ${mode}\n\`\`\`\n`;
    const note = file("plan.md", "# plan\n");
    const org = file("org.md", doctrine("off"));
    const scoped = file("scoped.md", doctrine("on"));
    const other = file("other.md", doctrine("off"));
    const issues: (string | undefined)[] = [];
    const resolution = { scope: "linear:team:11111111-2222-4333-8444-555555555555", mode: "complete", clamped_count: 2 } as const;
    const defaults: GateDefaults = {
      pulled: async (_ctx, req) => {
        issues.push(req?.issue);
        return { ok: true, value: { doctrineFile: scoped, profilesFile: file("profiles.yaml", "spine: [e2e]\n"), bundleSha: "0".repeat(12), resolution, owns: (f) => f === org } };
      },
    };
    const deps = { cwd: work };
    const recorded = (i: number) => store[ISSUE]![i]!.payload.doctrine;

    expect((await runGate(["record", "plan-review", "--issue", ISSUE, "--verdict", "PASS", "--artifact", note, "--doctrine", "org.md"], defaults, deps)).code).toBe(0);
    expect(recorded(0)).toMatchObject({ path: scoped, ...resolution });
    const dodge = await runGate(["skip", "e2e", "--issue", ISSUE, "--reason", "the posture turns it off", "--authorized", "doctrine:ci", "--artifact", note, "--doctrine", org], defaults, deps);
    expect({ code: dodge.code, err: dodge.err }).toEqual({ code: 3, err: expect.stringContaining("gate-skip-unauthorized") });

    // A file the org does not own is the operator's own choice, and no scope chose it.
    expect((await runGate(["record", "plan-review", "--issue", ISSUE, "--verdict", "PASS", "--artifact", note, "--doctrine", other], defaults, deps)).code).toBe(0);
    expect(recorded(1)).toMatchObject({ path: other });
    expect(recorded(1)).not.toHaveProperty("scope");

    await runGate(["check", "--issue", ISSUE, "--profile", "spine"], defaults, deps);
    await recordGateReceipt(makeCtx().ctx, defaults, { gate: "e2e", issue: ISSUE, verdict: "PASS", artifact: note, evidence: [], actor: "op@example.com" }, { home, ...deps });
    expect(recorded(2)).toMatchObject(resolution);
    expect(issues).toEqual(Array(5).fill(ISSUE));
  });

  // admits: boundary-io: receiptLink must append its stderr note and report a store sha256 mismatch, while the posted prose stays empty with or without it; observed across HTTP POST payload and stderr.
  it("notes receiptLink on stderr, warns on store sha mismatch, and posts empty prose either way", async () => {
    const work = realpathSync(mkdtempSync(join(sandbox, "link-")));
    const note = join(work, "plan.md");
    writeFileSync(note, "# plan\n");

    // Unset: empty prose.
    const plain = await runGate(["record", "plan-review", "--issue", ISSUE, "--verdict", "PASS", "--artifact", note], {}, { cwd: work });
    expect(plain.code).toBe(0);
    expect(store[ISSUE]![0]!.prose).toBe("");

    // Set: note printed on stderr; prose still empty.
    const mismatches: Array<{ url: string; storeSha: string | undefined }> = [];
    const linkDefaults: GateDefaults = {
      receiptLink: () => ({
        url: (sha) => `https://viewer.example.com/receipt/${sha}`,
        note: (url) => `, View ${url}`,
        onMismatch: (url, storeSha) => mismatches.push({ url, storeSha }),
      }),
    };
    const linked = await runGate(["record", "premise-gate", "--issue", ISSUE, "--verdict", "PASS", "--artifact", note], linkDefaults, { cwd: work });
    expect(linked.code).toBe(0);
    const sha = sha256Hex(JSON.stringify(store[ISSUE]![1]!.payload));
    expect(store[ISSUE]![1]!.prose).toBe("");
    expect(linked.err).toContain(`, View https://viewer.example.com/receipt/${sha}`);
    expect(mismatches).toEqual([]);

    // Mismatch: store returns a different record_sha256 -> onMismatch fires.
    override["POST /v1/gates/receipts"] = (s) => {
      const body = JSON.parse(s.body) as { comment_id: string; issue: string; receipt: Record<string, unknown>; prose: string };
      (store[body.issue] ??= []).push({ comment_id: body.comment_id, created_at: at(), marker_version: "v2", payload: body.receipt, prose: body.prose });
      return Response.json({ comment_id: body.comment_id, issue: body.issue, gate: body.receipt.gate, created_at: at(), record_sha256: "f".repeat(64), contract_version: "gates-contract/v1" }, { status: 201 });
    };
    const mis = await runGate(["record", "sdk-check", "--issue", ISSUE, "--verdict", "PASS", "--artifact", note], linkDefaults, { cwd: work });
    expect(mis.code).toBe(0);
    expect(mismatches.length).toBe(1);
    expect(mismatches[0]!.storeSha).toBe("f".repeat(64));
  });

  // admits: integration: distribution subcommands must register in gateRows, appear in gate --help, dispatch cleanly, and refuse any collision with built-in verbs (record, skip, check, ci).
  it("dispatches distribution subcommands, shows them in help, and refuses built-in collisions", async () => {
    const received: string[][] = [];
    const defaults: GateDefaults = {
      gateSummary: "Gate receipts (custom)",
      subcommands: {
        custom: {
          row: { summary: "Custom gate subcommand", flags: [{ name: "--flag", takesValue: true, summary: "A test flag" }], usage: "--flag <v>" },
          usageLine: "custom --flag <v>\n                          Custom gate subcommand",
          run: async (args, ctx) => {
            received.push(args);
            ctx.stdout.write(`ran:${args.join(",")}\n`);
            return 0;
          },
        },
      },
    };
    const p = gatePlugin(defaults);
    expect(String(p.rows.gate.summary)).toBe("Gate receipts (custom)");
    expect((p.rows as Record<string, unknown>)["gate custom"]).toBeDefined();

    const help = await runGate(["--help"], defaults);
    expect(help.code).toBe(0);
    expect(help.out).toContain("custom --flag <v>");

    const ran = await runGate(["custom", "--flag", "ok"], defaults);
    expect(ran).toEqual({ code: 0, out: "ran:--flag,ok\n", err: "" });
    expect(received).toEqual([["--flag", "ok"]]);

    for (const builtin of ["record", "skip", "check", "ci"]) {
      expect(() =>
        gateRows({
          subcommands: {
            [builtin]: { row: { summary: "bad", flags: [], usage: "" }, run: async () => 0 },
          },
        }),
      ).toThrow(/built in/);
    }
  });

  // admits: integration: a distribution that sets GateDefaults.subcommands without listing public subcommands must still inherit linear-review, monotone, and schema bound to its own resolveActor, receiptLink (stderr note, onMismatch), and pulled defaults.
  it("merges default public subcommands with GateDefaults.subcommands and threads resolveActor and receiptLink into linear-review", async () => {
    const work = realpathSync(mkdtempSync(join(sandbox, "merge-subs-")));
    mkdirSync(join(work, ".claude"), { recursive: true });
    writeFileSync(join(work, ".claude", "surfaces.yml"), "surfaces:\n  auth:\n    paths: ['src/auth/**']\n");
    git(work, ["init", "-q", "-b", "main"]);
    git(work, ["add", ".claude/surfaces.yml"]);
    git(work, ["commit", "-qm", "base"]);

    const head = "a".repeat(40);
    const b64 = Buffer.from(JSON.stringify({ id: "x", type: "ai", pullRequestReviewMetadata: { version: 1, headSha: head, findings: [], followUps: [] } })).toString("base64");
    const reviewBody = `**Linear Review** · 0 open\n\n<!-- linear:sourceMetadata:${b64} -->`;
    const binDir = join(work, "bin");
    mkdirSync(binDir, { recursive: true });
    const commentJson = JSON.stringify({ id: "1", author: "linear-code[bot]", body: reviewBody, createdAt: "2026-12-10T00:00:00Z", updatedAt: "2026-12-10T00:00:00Z" });
    writeFileSync(
      join(binDir, "gh"),
      `#!/bin/sh\nif [ "$1" = "pr" ] && [ "$2" = "view" ]; then\n  printf '%s\\n' '${JSON.stringify({ headRefOid: head, state: "OPEN" })}'\nelse\n  printf '%s\\n' '${commentJson.replaceAll("'", "'\\''")}'\nfi\n`,
    );
    chmodSync(join(binDir, "gh"), 0o755);

    const mismatches: Array<{ url: string; storeSha: string | undefined }> = [];
    let pulledCount = 0;
    const defaults: GateDefaults = {
      pulled: async () => {
        pulledCount++;
        return { ok: true, value: null };
      },
      resolveActor: async () => ({ actor: "session:dist-loop", actorInfo: { kind: "session", runtime: "opencode", name: "dist-worker" } }),
      receiptLink: () => ({
        url: (sha) => `https://viewer.example.com/receipt/${sha}`,
        note: (url) => `, View ${url}`,
        onMismatch: (url, storeSha) => mismatches.push({ url, storeSha }),
      }),
      subcommands: {
        custom: {
          row: { summary: "Custom gate verb", flags: [], usage: "" },
          run: async (_args, ctx) => (ctx.stdout.write("custom-ok\n"), 0),
        },
      },
    };

    const rows = gateRows(defaults) as Record<string, unknown>;
    expect(rows["gate linear-review"]).toBeDefined();
    expect(rows["gate monotone"]).toBeDefined();
    expect(rows["gate schema"]).toBeDefined();
    expect(rows["gate custom"]).toBeDefined();

    const help = await runGate(["--help"], defaults);
    expect(help.code).toBe(0);
    expect(help.out).toContain("linear-review");
    expect(help.out).toContain("monotone");
    expect(help.out).toContain("schema");
    expect(help.out).toContain("custom");

    const env = { PATH: `${binDir}:${process.env.PATH ?? ""}` };
    const lr = await runGate(["linear-review", "--issue", ISSUE, "--pr", "7", "--repo", "acme/shop"], defaults, { cwd: work }, env);
    expect(lr.code).toBe(0);
    expect(lr.out).toStartWith(`linear-review\tPASS\t${head}\t0 open\t`);
    const rec = store[ISSUE]![0]!;
    const sha = sha256Hex(JSON.stringify(rec.payload));
    expect(rec.payload.actor).toBe("session:dist-loop");
    expect(rec.payload.actor_info).toEqual({ kind: "session", runtime: "opencode", name: "dist-worker" });
    expect(rec.prose).toBe("");
    expect(lr.err).toContain(`, View https://viewer.example.com/receipt/${sha}`);
    expect(mismatches).toEqual([]);

    // Mismatched store sha256 fires onMismatch on linear-review too.
    override["POST /v1/gates/receipts"] = (s) => {
      const b = JSON.parse(s.body) as { comment_id: string; issue: string; receipt: Record<string, unknown>; prose: string };
      (store[b.issue] ??= []).push({ comment_id: b.comment_id, created_at: at(), marker_version: "v2", payload: b.receipt, prose: b.prose });
      return Response.json({ comment_id: b.comment_id, issue: b.issue, gate: b.receipt.gate, created_at: at(), record_sha256: "e".repeat(64), contract_version: "gates-contract/v1" }, { status: 201 });
    };
    const lrMis = await runGate(["linear-review", "--issue", ISSUE, "--pr", "7", "--repo", "acme/shop"], defaults, { cwd: work }, env);
    expect(lrMis.code).toBe(0);
    expect(mismatches.length).toBe(1);
    expect(mismatches[0]!.storeSha).toBe("e".repeat(64));

    const sch = await runGate(["schema", "profiles"], defaults, { cwd: work });
    expect(sch.code).toBe(0);
    expect(JSON.parse(sch.out)).toHaveProperty("schema");
    const mono = await runGate(["monotone", "--base", "main"], defaults, { cwd: work });
    expect(mono.code).toBe(0);
    expect(pulledCount).toBeGreaterThanOrEqual(4);
  });

  // admits: integration: overriding default subcommands (schema, linear-review) in GateDefaults.subcommands must win in gateRows, gate --help (without duplicate lines), and gateHandler dispatch without colliding with built-in verbs.
  it("lets a distribution override default subcommands cleanly without duplicating help or colliding with built-ins", async () => {
    const defaults: GateDefaults = {
      subcommands: {
        schema: {
          row: { summary: "Custom schema printer", pos: ["contract?"], usage: "[custom]" },
          usageLine: "schema [custom]\n                          Custom schema printer",
          run: async (args, ctx) => (ctx.stdout.write(`custom-schema:${args.join(",")}\n`), 0),
        },
        "linear-review": {
          row: { summary: "Custom linear review wrapper", flags: [], usage: "--custom" },
          usageLine: "linear-review --custom\n                          Custom linear review wrapper",
          run: async (args, ctx) => (ctx.stdout.write(`custom-lr:${args.join(",")}\n`), 0),
        },
      },
    };
    const rows = gateRows(defaults) as Record<string, { summary: string }>;
    expect(rows["gate schema"]!.summary).toBe("Custom schema printer");
    expect(rows["gate linear-review"]!.summary).toBe("Custom linear review wrapper");

    const help = await runGate(["--help"], defaults);
    expect(help.code).toBe(0);
    expect(help.out).toContain("Custom schema printer");
    expect(help.out).toContain("Custom linear review wrapper");
    expect(help.out.match(/^\s{2}schema\b/gm)).toHaveLength(1);
    expect(help.out.match(/^\s{2}linear-review\b/gm)).toHaveLength(1);

    expect(await runGate(["schema", "ladder"], defaults)).toEqual({ code: 0, out: "custom-schema:ladder\n", err: "" });
    expect(await runGate(["linear-review"], defaults)).toEqual({ code: 0, out: "custom-lr:\n", err: "" });
  });

  // admits: boundary-io: linearReviewHandler exported from eris/sdk must compose over GateDefaults (resolveActor, receiptLink) and render GateFailure blocks with exit 2/3 when invoked standalone outside gateHandler.
  it("exports linearReviewHandler on eris/sdk with GateDefaults wiring and standalone GateFailure handling", async () => {
    const work = realpathSync(mkdtempSync(join(sandbox, "sdk-lr-")));
    git(work, ["init", "-q", "-b", "main"]);
    const head = "b".repeat(40);
    const b64 = Buffer.from(JSON.stringify({ id: "x", type: "ai", pullRequestReviewMetadata: { version: 1, headSha: head, findings: [], followUps: [] } })).toString("base64");
    const reviewBody = `**Linear Review** · 0 open\n\n<!-- linear:sourceMetadata:${b64} -->`;
    const defaults: GateDefaults = {
      resolveActor: async () => ({ actor: "session:sdk-lr" }),
      receiptLink: () => ({
        url: (sha) => `https://viewer.example.com/lr/${sha}`,
        note: (url) => `, Link ${url}`,
      }),
    };
    const handler = linearReviewHandler(defaults, {
      cwd: work,
      home,
      sleep: async () => {},
      io: {
        gh: async (args) => {
          if (args[0] === "pr" && args[1] === "view") return { kind: "ok", code: 0, stdout: Buffer.from(JSON.stringify({ headRefOid: head, state: "OPEN" })), stderr: Buffer.alloc(0) };
          return {
            kind: "ok",
            code: 0,
            stdout: Buffer.from(JSON.stringify({ id: "1", author: "linear-code[bot]", body: reviewBody, createdAt: "2026-12-10T00:00:00Z", updatedAt: "2026-12-10T00:00:00Z" })),
            stderr: Buffer.alloc(0),
          };
        },
      },
    });

    const okRun = makeCtx();
    const rc = await handler(["--issue", ISSUE, "--pr", "9", "--repo", "acme/shop"], okRun.ctx);
    expect(rc).toBe(0);
    expect(okRun.out()).toStartWith(`linear-review\tPASS\t${head}\t0 open\t`);
    const rec = store[ISSUE]![0]!;
    const sha = sha256Hex(JSON.stringify(rec.payload));
    expect(rec.payload.actor).toBe("session:sdk-lr");
    expect(rec.prose).toBe("");
    expect(okRun.err()).toContain(`, Link https://viewer.example.com/lr/${sha}`);

    // Standalone failure: missing --pr renders gate-usage block and exits 2 without throwing uncaught GateFailure.
    const badRun = makeCtx();
    const badRc = await handler(["--issue", ISSUE], badRun.ctx);
    expect(badRc).toBe(2);
    expect(badRun.out()).toBe("");
    expect(badRun.err()).toContain("slug: gate-usage");
  });

  // admits: boundary-io: `--asks` callers rely on the `{"asks":...}` line even when receipt listing fails (e.g. gate-receipt-unseen or 503); verified over loopback HTTP.
  it("emits @asks and the JSON asks line when --asks is set even if receipt listing fails", async () => {
    asks = [{ id: "ask-1", question: "Ship?", door: "one-way", blocking: true, state: "open", binds: { issue: ISSUE }, schema: "ask@1" }];
    override["GET /v1/gates/receipts"] = () => problem(503, "store_down");
    const r = await runGate(["check", "--issue", ISSUE, "--gates", "plan-review", "--asks"]);
    expect(r.code).toBe(3);
    expect(r.out).toContain("@asks\topen\t1\n");
    expect(r.out).toContain(`"asks":{"issue":"${ISSUE}","state":"open","open":[{"id":"ask-1","question":"Ship?","door":"one-way","binds":{"issue":"${ISSUE}"}}]}`);
    expect(r.err).toContain("slug: gate-store-unreachable");
  });

  // admits: boundary-io: detached worktrees lacking local refs/remotes/origin/* must fall back to read-only `git ls-remote origin`, and an unreachable origin must fail closed as gate-artifact-uncommitted.
  it("uses git ls-remote origin fallback in a detached checkout and fails closed when origin is unreachable", async () => {
    const bare = join(sandbox, "lsremote-origin.git");
    git(sandbox, ["init", "--bare", bare]);
    const mainClone = join(sandbox, "lsremote-main");
    git(sandbox, ["clone", bare, mainClone]);
    writeFileSync(join(mainClone, "plan.md"), "# plan\n");
    git(mainClone, ["add", "plan.md"]);
    git(mainClone, ["commit", "-m", "add plan"]);
    git(mainClone, ["push", "origin", "HEAD:refs/heads/main"]);
    const head = git(mainClone, ["rev-parse", "HEAD"]);

    // Detached clone with NO refs/remotes/origin/* locally, hosted origin URL, and real git ls-remote routed to `bare`.
    const detached = join(sandbox, "lsremote-detached");
    git(sandbox, ["init", detached]);
    git(detached, ["remote", "add", "origin", "https://github.com/acme/widgets.git"]);
    git(detached, ["fetch", "--no-tags", bare, head]);
    git(detached, ["checkout", "--detach", "FETCH_HEAD"]);

    const env = { PATH: process.env.PATH, HOME: home, GIT_CEILING_DIRECTORIES: sandbox };
    const live = liveGit(env);
    const withRemote = (target: string): Git => ({
      env,
      run: (argv, opts) => live.run(argv.includes("ls-remote") ? argv.map((a) => (a === "origin" ? target : a)) : argv, opts),
    });

    const sha = sha256Hex("# plan\n");
    const located = await locateArtifact(withRemote(bare), detached, "plan.md", sha);
    expect(located).toEqual({ _tag: "git", repo: "acme/widgets", ref: head, commit: head, path: "plan.md", sha256: sha });

    // Unreachable remote -> ls-remote fails -> fails closed (gate-artifact-uncommitted).
    await expect(locateArtifact(withRemote(join(sandbox, "does-not-exist.git")), detached, "plan.md", sha)).rejects.toThrow(/not pushed to origin/);
  });

  // admits: boundary-io: in a blobless clone git fetches any absent object it is asked about, so a push check that probes each advertised tip fetches once per remote ref and hangs on an unpushed commit; only a real partial clone shows it.
  it("judges a commit's push state in a partial clone without fetching the tips it lacks", async () => {
    const bare = join(sandbox, "partial-origin.git");
    git(sandbox, ["init", "--bare", bare]);
    git(bare, ["symbolic-ref", "HEAD", "refs/heads/main"]);
    git(bare, ["config", "uploadpack.allowFilter", "true"]);
    git(bare, ["config", "uploadpack.allowAnySHA1InWant", "true"]);
    const seed = join(sandbox, "partial-seed");
    git(sandbox, ["clone", bare, seed]);
    writeFileSync(join(seed, "plan.md"), "# plan\n");
    git(seed, ["add", "plan.md"]);
    git(seed, ["commit", "-m", "add plan"]);
    git(seed, ["push", "origin", "HEAD:refs/heads/main"]);
    const clone = join(sandbox, "partial-clone");
    git(sandbox, ["clone", "--filter=blob:none", `file://${bare}`, clone]);
    // Pushed after the clone, so the clone holds none of these tips.
    const absent = ["one", "two"].map((name) => {
      git(seed, ["commit", "--allow-empty", "-m", name]);
      git(seed, ["push", "origin", `HEAD:refs/heads/${name}`]);
      return git(seed, ["rev-parse", "HEAD"]);
    });

    const env = { PATH: process.env.PATH, HOME: home, GIT_CEILING_DIRECTORIES: sandbox };
    const live = liveGit(env);
    // The receipt's slug needs a hosted URL; every other read, ls-remote and lazy fetch uses the real bare origin.
    const g: Git = {
      env,
      run: (argv, opts) =>
        argv.includes("get-url")
          ? Promise.resolve({ kind: "ok", code: 0, stdout: Buffer.from("https://github.com/acme/widgets.git\n"), stderr: Buffer.alloc(0) })
          : live.run(argv, opts),
    };
    const localCommits = () => git(clone, ["cat-file", "--batch-all-objects", "--batch-check=%(objectname)"]);

    git(clone, ["commit", "--allow-empty", "-m", "unpushed"]);
    const sha = sha256Hex("# plan\n");
    await expect(locateArtifact(g, clone, "plan.md", sha)).rejects.toThrow(/not pushed to origin/);
    for (const tip of absent) expect(localCommits()).not.toContain(tip);

    // Pushed, then buried under a later tip the clone holds, with no tracking ref left: still pushed.
    git(clone, ["push", "origin", "HEAD:refs/heads/mine"]);
    const pushed = git(clone, ["rev-parse", "HEAD"]);
    git(clone, ["commit", "--allow-empty", "-m", "later"]);
    git(clone, ["push", "origin", "HEAD:refs/heads/mine"]);
    git(clone, ["checkout", "--detach", pushed]);
    for (const ref of git(clone, ["for-each-ref", "--format=%(refname)", "refs/remotes/origin"]).split("\n").filter(Boolean)) {
      git(clone, ["update-ref", "--no-deref", "-d", ref]);
    }
    expect(await locateArtifact(g, clone, "plan.md", sha)).toMatchObject({ _tag: "git", commit: pushed });
    for (const tip of absent) expect(localCommits()).not.toContain(tip);
  });

  // admits: boundary-io: an oversized final-gates.diff with final-gates.base beside it must record diff-rebuild: evidence and re-derive matching bytes in `check` after the diff file is removed.
  it("records diff-rebuild: evidence for oversized final-gates.diff and re-derives it on check once deleted", async () => {
    const repo = join(sandbox, "rebuild-repo");
    mkdirSync(repo, { recursive: true });
    git(repo, ["init"]);
    git(repo, ["remote", "add", "origin", "https://github.com/acme/widgets.git"]);
    writeFileSync(join(repo, "big.txt"), "seed\n");
    git(repo, ["add", "big.txt"]);
    git(repo, ["commit", "-m", "base"]);
    const baseSha = git(repo, ["rev-parse", "HEAD"]);

    // Incompressible >50 KiB diff so gzip+base64 exceeds COPY_MAX_BYTES (48 KiB).
    const chunks: string[] = [];
    for (let i = 0; i < 2400; i++) chunks.push(`${sha256Hex(`line-${i}`)} ${i}`);
    writeFileSync(join(repo, "big.txt"), `${chunks.join("\n")}\n`);
    git(repo, ["add", "big.txt"]);
    git(repo, ["commit", "-m", "big change"]);
    const headSha = git(repo, ["rev-parse", "HEAD"]);

    const scratch = join(sandbox, "diff-dir");
    mkdirSync(scratch, { recursive: true });
    const diffPath = join(scratch, "final-gates.diff");
    const basePath = join(scratch, "final-gates.base");
    const diffRes = spawnSync("git", ["diff", "--no-ext-diff", "--no-color", baseSha, headSha], { cwd: repo });
    writeFileSync(diffPath, diffRes.stdout);
    writeFileSync(basePath, `${baseSha}\n`);

    const rec = await runGate(["record", "final-gates", "--issue", ISSUE, "--verdict", "PASS", "--artifact", diffPath, "--impact", "U0"], {}, { cwd: repo });
    expect(rec.code).toBe(0);
    expect(rec.err).toContain("check re-derives it from the recorded base and head");
    const ev = store[ISSUE]![0]!.payload.evidence as Array<{ kind: string; content?: string }>;
    expect(ev.some((e) => e.kind === "text" && e.content === `diff-rebuild: repo=acme/widgets base=${baseSha} head=${headSha}`)).toBe(true);

    // Delete the diff file; check re-derives it from git and passes.
    unlinkSync(diffPath);
    const chk = await runGate(["check", "--issue", ISSUE, "--gates", "final-gates"], {}, { cwd: repo });
    expect(chk.code).toBe(0);
    expect(chk.out).toContain("final-gates\tpass\tPASS\n");
  });

  describe("a final-gates receipt and the branch it was recorded on", () => {
    let repo: string;
    let n = 0;
    const commit = (file: string) => {
      writeFileSync(join(repo, file), `${file}\n`);
      git(repo, ["add", file]);
      git(repo, ["commit", "-qm", file]);
      return git(repo, ["rev-parse", "HEAD"]);
    };
    const push = (branch: string) => git(repo, ["update-ref", `refs/remotes/origin/${branch}`, "HEAD"]);
    const start = (branch: string) => git(repo, ["checkout", "-q", "--no-track", "-b", branch]);
    const record = async (cwd = repo) => {
      const r = await runGate(["record", "final-gates", "--issue", ISSUE, "--verdict", "PASS", "--artifact", join(repo, ".git", "eris", "final-gates.diff"), "--impact", "U0"], {}, { cwd });
      expect(r.code).toBe(0);
    };
    /** The final-gates row, the exit, and whether a WARN says the branch went unchecked. */
    const check = (...extra: string[]) => checkIn(repo, ...extra);
    const checkIn = async (cwd: string, ...extra: string[]) => {
      const r = await runGate(["check", "--issue", ISSUE, "--profile", "ship", "--profiles", join(sandbox, "ship.yaml"), ...extra], {}, { cwd });
      return [r.out.split("\n")[0]!.split("\t")[1], r.code, ...(r.err.includes("which branch it was recorded for is not checked") ? ["warned"] : [])].join(" ");
    };
    const squash = (branch: string) => {
      git(repo, ["checkout", "-q", "main"]);
      git(repo, ["merge", "-q", "--squash", branch]);
      git(repo, ["commit", "-qm", `squash ${branch}`]);
      push("main");
    };

    beforeEach(async () => {
      repo = join(sandbox, `slices-${n++}`);
      mkdirSync(join(repo, ".git"), { recursive: true });
      git(repo, ["init", "-q", "-b", "main"]);
      git(repo, ["remote", "add", "origin", "https://github.com/acme/widgets.git"]);
      mkdirSync(join(repo, ".git", "eris"), { recursive: true });
      writeFileSync(join(repo, ".git", "eris", "final-gates.diff"), "the slice's diff\n");
      writeFileSync(join(sandbox, "ship.yaml"), "ship: [final-gates]\n");
      commit("base.txt");
      push("main");
      start("one");
      commit("one.txt");
      push("one");
      await record();
    });

    // admits: integration: an issue that ships as several pull requests read the newest slice's PASS for whichever branch was checked, so an unproven slice exited 0; seen on the row and exit through record, check and real git.
    it("fails the next slice, stacked or not, before and after the first one merges", async () => {
      expect(await check()).toBe("pass 0");
      const first = git(repo, ["rev-parse", "HEAD"]);
      start("two");
      const two = commit("two.txt");
      push("two");
      expect(await check()).toBe("other-branch 3");
      expect(await check("--base", "HEAD")).toBe("other-branch 3");
      // From the parent's checkout, --head-sha names the child.
      git(repo, ["checkout", "-q", "one"]);
      expect(await check("--head-sha", two)).toBe("other-branch 3");
      expect(await check("--head-sha", "0".repeat(40))).toBe("other-branch 3");
      // Squash-merged and deleted: nothing but the recorded name still says the commit was the parent's.
      squash("one");
      git(repo, ["branch", "-qD", "one"]);
      git(repo, ["update-ref", "-d", "refs/remotes/origin/one"]);
      git(repo, ["checkout", "-q", "two"]);
      expect(await check("--base", "origin/main")).toBe("other-branch 3");
      await record();
      expect(await check()).toBe("pass 0");
      // Recorded before its first push, a child that tracks its parent is not the parent's, even once merged into it.
      git(repo, ["update-ref", "refs/remotes/origin/one", first]);
      git(repo, ["checkout", "-q", "-b", "three", "refs/remotes/origin/one"]);
      git(repo, ["config", "branch.three.remote", "origin"]);
      git(repo, ["config", "branch.three.merge", "refs/heads/one"]);
      git(repo, ["config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]);
      commit("three.txt");
      await record();
      git(repo, ["checkout", "-q", "--no-track", "-b", "one", first]);
      git(repo, ["merge", "-q", "--no-ff", "--no-edit", "three"]);
      expect(await check()).toBe("other-branch 3");
      git(repo, ["checkout", "-q", "two"]);
      await record();
      // Another repo's receipt answers for no head in this one.
      git(repo, ["remote", "set-url", "origin", "https://github.com/acme/gadgets.git"]);
      expect(await check()).toBe("pass 0 warned");
      expect(await check("--head-sha", two)).toBe("other-branch 3");
      expect(first).not.toBe(two);
    });

    // admits: integration: the slice rule must cost a single pull request nothing: later commits, main after the merge, a detached or renamed checkout, a second ref on its commit.
    it("leaves a single pull request's receipt alone", async () => {
      const later = commit("later.txt");
      git(repo, ["update-ref", "refs/remotes/origin/staging", "HEAD~1"]);
      expect(await check()).toBe("pass 0");
      expect(await check("--head-sha", later)).toBe("pass 0");
      git(repo, ["checkout", "-q", "--detach"]);
      expect(await check()).toBe("pass 0");
      git(repo, ["checkout", "-q", "--detach", "main"]);
      git(repo, ["merge", "-q", "--no-ff", "--no-edit", "one"]);
      expect(await check()).toBe("pass 0 warned");
      // A local name that tracks the pull request's branch, with a commit not pushed yet.
      git(repo, ["checkout", "-q", "-b", "wt", "refs/remotes/origin/one"]);
      git(repo, ["config", "branch.wt.remote", "origin"]);
      git(repo, ["config", "branch.wt.merge", "refs/heads/one"]);
      git(repo, ["config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]);
      commit("unpushed.txt");
      expect(await check()).toBe("pass 0 warned");
      // Recorded once pushed, it goes by the pull request's name too, which is all another checkout has.
      push("one");
      await record();
      git(repo, ["checkout", "-q", "--no-track", "-B", "one", "wt"]);
      commit("after.txt");
      expect(await check()).toBe("pass 0");
      // A head named by sha goes by the branches at it.
      git(repo, ["checkout", "-q", "one"]);
      await record();
      commit("tip.txt");
      git(repo, ["update-ref", "refs/remotes/origin/staging", "HEAD~1"]);
      git(repo, ["checkout", "-q", "--detach", "HEAD~1"]);
      expect(await check("--head-sha", git(repo, ["rev-parse", "HEAD"]))).toBe("pass 0");
      git(repo, ["checkout", "-q", "one"]);
      squash("one");
      expect(await check()).toBe("pass 0");
    });

    // admits: boundary-io: a commit no ref reaches is absent from CI's clone, so "not here" read as "cannot tell" passed a rebased or reused branch there; only a shallow clone cannot tell. Observed in real clones.
    it("tells a commit missing from a complete clone from one a shallow clone cut off", async () => {
      const clone = (name: string, ...args: string[]) => {
        const dir = join(sandbox, `${name}-${n}`);
        git(sandbox, ["clone", "-q", "--branch", "one", ...args, `file://${repo}`, dir]);
        git(dir, ["remote", "set-url", "origin", "https://github.com/acme/widgets.git"]);
        return dir;
      };
      commit("later.txt");
      const shallow = clone("shallow", "--depth", "1");
      expect(await checkIn(shallow)).toBe("pass 0 warned");
      // As actions/checkout leaves a pull request's merge commit: no branch at it either.
      const reaching = clone("reaching", "--depth", "2");
      expect(await checkIn(reaching)).toBe("pass 0 warned");
      git(shallow, ["checkout", "-q", "--detach"]);
      git(shallow, ["commit", "-q", "--allow-empty", "-m", "merge ref"]);
      expect(await checkIn(shallow)).toBe("pass 0 warned");
      git(repo, ["checkout", "-q", "-B", "one", "main"]);
      commit("rebased.txt");
      git(repo, ["update-ref", "-d", "refs/remotes/origin/one"]);
      git(repo, ["symbolic-ref", "HEAD", "refs/heads/main"]);
      expect(await checkIn(clone("full"))).toBe("other-branch 3");
    });

    // admits: integration: --base is what tells a release branch's merged work from the branch's own, and with no default branch known an unheld name must not pass in silence.
    it("holds the commit to --base too, and warns when no base is known", async () => {
      commit("later.txt");
      git(repo, ["update-ref", "refs/heads/release", "HEAD~1"]);
      expect(await check()).toBe("pass 0");
      expect(await check("--base", "release")).toBe("other-branch 3");
      git(repo, ["update-ref", "-d", "refs/remotes/origin/main"]);
      expect(await check()).toBe("pass 0 warned");
    });

    // admits: integration: a branch name used again, or an older receipt that names no branch, must still be held to the commit: one already merged, or in no history here, is another change's.
    it("holds the commit as well as the name, and warns when a receipt names neither", async () => {
      const one = git(repo, ["rev-parse", "HEAD"]);
      const stale = git(repo, ["rev-parse", "main"]);
      git(repo, ["checkout", "-q", "main"]);
      git(repo, ["merge", "-q", "--no-ff", "--no-edit", "one"]);
      push("main");
      git(repo, ["checkout", "-q", "-B", "one", "main"]);
      commit("reused.txt");
      expect(await check()).toBe("other-branch 3");
      expect(await check("--base", stale)).toBe("other-branch 3");
      git(repo, ["checkout", "-q", "-B", "one", stale]);
      commit("rebased.txt");
      expect(await check()).toBe("other-branch 3");
      const payload = store[ISSUE]!.at(-1)!.payload;
      const text = (content: string) => [{ kind: "text", content, sha256: sha256Hex(content) }];
      payload.evidence = text(`diff-rebuild: repo=acme/widgets base=${stale} head=${one}`);
      expect(await check()).toBe("other-branch 3");
      payload.evidence = text(`see the old line\nrecorded-at: repo=acme/widgets head=${one} branch=zzz`);
      expect(await check()).toBe("pass 0 warned");
      payload.artifact = { _tag: "git", repo: "acme/widgets", ref: "zzz", commit: git(repo, ["rev-parse", "HEAD"]), path: "one.txt", sha256: sha256Hex("rebased.txt\n") };
      payload.artifact = { ...(payload.artifact as object), path: "rebased.txt" };
      expect(await check()).toBe("pass 0");
      commit("more.txt");
      expect(await check()).toBe("other-branch 3");
    });

    // admits: integration: gate ci knows a pull request by the name it is pushed under, so a receipt that names only the local branch, or none, is refused there or passes for any slice; seen on the stored line and record's stderr.
    it("names the branch as pushed, and warns when it cannot", async () => {
      const recorded = async () => {
        const r = await runGate(["record", "final-gates", "--issue", ISSUE, "--verdict", "PASS", "--artifact", join(repo, ".git", "eris", "final-gates.diff"), "--impact", "U0"], {}, { cwd: repo });
        const line = (store[ISSUE]!.at(-1)!.payload.evidence as { content: string }[]).at(-1)!.content;
        return [line.replace(/^.* head=[0-9a-f]{40} ?/, ""), ...(/WARN final-gates: (HEAD is detached|recorded as)/.exec(r.err)?.slice(1) ?? [])];
      };
      start("wt");
      expect(await recorded()).toEqual(["branch=wt pushed=one"]);
      push("staging");
      expect(await recorded()).toEqual(["branch=wt", "recorded as"]);
      push("wt");
      git(repo, ["update-ref", "-d", "refs/remotes/origin/staging"]);
      expect(await recorded()).toEqual(["branch=wt"]);
      git(repo, ["config", "branch.wt.remote", "origin"]);
      git(repo, ["config", "branch.wt.merge", "refs/heads/one"]);
      git(repo, ["config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]);
      expect(await recorded()).toEqual(["branch=wt pushed=one"]);
      git(repo, ["update-ref", "-d", "refs/remotes/origin/wt"]);
      // The same local name, pushed as the next slice's branch, is not the one that was recorded.
      commit("slice-two.txt");
      expect(await check()).toBe("pass 0");
      push("slice-two");
      git(repo, ["config", "branch.wt.merge", "refs/heads/slice-two"]);
      expect(await check()).toBe("other-branch 3");
      git(repo, ["config", "branch.wt.merge", "refs/heads/one"]);
      commit("unpushed.txt");
      expect(await recorded()).toEqual(["branch=wt", "recorded as"]);
      git(repo, ["checkout", "-q", "--detach"]);
      expect(await recorded()).toEqual(["", "HEAD is detached"]);
      const held = store[ISSUE]!.length;
      start(["ghp", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("_"));
      const leak = await runGate(["record", "final-gates", "--issue", ISSUE, "--verdict", "PASS", "--artifact", join(repo, ".git", "eris", "final-gates.diff"), "--impact", "U0"], {}, { cwd: repo });
      const sent = store[ISSUE]!.length - held;
      // A repo name beside a sha is no secret, whatever vendor it names.
      start("plain");
      git(repo, ["remote", "set-url", "origin", "https://github.com/acme/cloudflare-workers.git"]);
      expect((await recorded())[0]).toBe("branch=plain");
      git(repo, ["remote", "set-url", "origin", "https://github.com/acme/widgets.git"]);
      expect({ code: leak.code, named: leak.err.includes("gate-secret-detected"), quoted: leak.err.includes("A1b2C3"), sent }).toEqual({ code: 2, named: true, quoted: false, sent: 0 });
    });

    // admits: integration: a committed artifact recorded from another slice's worktree took that directory's branch, so the wrong slice passed and its own was refused.
    it("binds a committed artifact to the checkout that holds it, not to where record ran", async () => {
      const two = join(sandbox, `two-${n}`);
      git(repo, ["worktree", "add", "-q", "--no-track", "-b", "two", two, "main"]);
      writeFileSync(join(two, "proof.md"), "proof\n");
      git(two, ["add", "proof.md"]);
      git(two, ["commit", "-qm", "proof"]);
      git(two, ["update-ref", "refs/remotes/origin/two", "HEAD"]);
      const r = await runGate(["record", "final-gates", "--issue", ISSUE, "--verdict", "PASS", "--artifact", join(two, "proof.md"), "--impact", "U0", "--evidence", `recorded-at: repo=acme/widgets head=${"0".repeat(40)} branch=old`], {}, { cwd: repo });
      expect(r.code).toBe(0);
      expect(await checkIn(repo)).toBe("other-branch 3");
      expect(await checkIn(two)).toBe("pass 0");
      symlinkSync(join(two, "proof.md"), join(repo, "linked.md"));
      expect((await runGate(["record", "final-gates", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "linked.md", "--impact", "U0"], {}, { cwd: repo })).code).toBe(0);
      expect(await checkIn(repo)).toBe("other-branch 3");
    });
  });

  // admits: boundary-io: a final-gates.diff the secret scan withholds must still record diff-rebuild: evidence (repo and two shas, no diff bytes), or check on another machine reports drift; red if the line is missing or the token reaches the receipt.
  it("records diff-rebuild: evidence for a secret-bearing final-gates.diff without carrying its bytes", async () => {
    const repo = join(sandbox, "rebuild-secret-repo");
    mkdirSync(repo, { recursive: true });
    git(repo, ["init"]);
    git(repo, ["remote", "add", "origin", "https://github.com/acme/widgets.git"]);
    writeFileSync(join(repo, "notes.txt"), "seed\n");
    git(repo, ["add", "notes.txt"]);
    git(repo, ["commit", "-m", "base"]);
    const baseSha = git(repo, ["rev-parse", "HEAD"]);
    const token = `${"ghp"}_${"a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"}`;
    writeFileSync(join(repo, "notes.txt"), `seed\ntoken=${token}\n`);
    git(repo, ["add", "notes.txt"]);
    git(repo, ["commit", "-m", "adds a token"]);
    const headSha = git(repo, ["rev-parse", "HEAD"]);

    const scratch = join(sandbox, "diff-dir-secret");
    mkdirSync(scratch, { recursive: true });
    const diffPath = join(scratch, "final-gates.diff");
    writeFileSync(diffPath, spawnSync("git", ["diff", "--no-ext-diff", "--no-color", baseSha, headSha], { cwd: repo }).stdout);
    writeFileSync(join(scratch, "final-gates.base"), `${baseSha}\n`);

    const rec = await runGate(["record", "final-gates", "--issue", ISSUE, "--verdict", "PASS", "--artifact", diffPath, "--impact", "U0"], {}, { cwd: repo });
    expect(rec.code).toBe(0);
    expect(rec.err).toContain("the secret scan matched");
    const payload = store[ISSUE]![0]!.payload;
    const ev = payload.evidence as Array<{ kind: string; content?: string }>;
    expect(ev.some((e) => e.kind === "text" && e.content === `diff-rebuild: repo=acme/widgets base=${baseSha} head=${headSha}`)).toBe(true);
    expect(JSON.stringify(payload)).not.toContain(token);

    unlinkSync(diffPath);
    const chk = await runGate(["check", "--issue", ISSUE, "--gates", "final-gates"], {}, { cwd: repo });
    expect(chk.code).toBe(0);
  });

  // admits: boundary-io: a final-gates.diff recorded at one index-hash width (abbreviated legacy, or --full-index) must still re-derive on a checkout whose core.abbrev differs; otherwise check reports false drift.
  for (const [label, flags] of [["legacy abbrev=12", ["-c", "core.abbrev=12"]], ["full-index", ["--full-index"]]] as const) {
    it(`re-derives a ${label} final-gates.diff on a checkout with a different core.abbrev`, async () => {
      const repo = join(sandbox, `abbrev-${label.replace(/\W/g, "")}`);
      mkdirSync(repo, { recursive: true });
      git(repo, ["init"]);
      git(repo, ["remote", "add", "origin", "https://github.com/acme/widgets.git"]);
      writeFileSync(join(repo, "big.txt"), "seed\n");
      git(repo, ["add", "big.txt"]);
      git(repo, ["commit", "-m", "base"]);
      const baseSha = git(repo, ["rev-parse", "HEAD"]);
      const chunks: string[] = [];
      for (let i = 0; i < 2400; i++) chunks.push(`${sha256Hex(`abbrev-${i}`)} ${i}`);
      writeFileSync(join(repo, "big.txt"), `${chunks.join("\n")}\n`);
      git(repo, ["add", "big.txt"]);
      git(repo, ["commit", "-m", "big change"]);
      const headSha = git(repo, ["rev-parse", "HEAD"]);

      const scratch = join(sandbox, `abbrev-dir-${label.replace(/\W/g, "")}`);
      mkdirSync(scratch, { recursive: true });
      const diffPath = join(scratch, "final-gates.diff");
      const recorded = spawnSync("git", [...flags.filter((f) => f === "-c" || f.startsWith("core")), "diff", ...flags.filter((f) => f.startsWith("--")), "--no-ext-diff", "--no-color", baseSha, headSha], { cwd: repo });
      writeFileSync(diffPath, recorded.stdout);
      writeFileSync(join(scratch, "final-gates.base"), `${baseSha}\n`);

      // Record under the recording clone's width, then check under a clone that abbreviates differently.
      git(repo, ["config", "core.abbrev", "12"]);
      const rec = await runGate(["record", "final-gates", "--issue", ISSUE, "--verdict", "PASS", "--artifact", diffPath, "--impact", "U0"], {}, { cwd: repo });
      expect(rec.code).toBe(0);
      git(repo, ["config", "core.abbrev", "8"]);
      unlinkSync(diffPath);
      const chk = await runGate(["check", "--issue", ISSUE, "--gates", "final-gates"], {}, { cwd: repo });
      expect(chk.code).toBe(0);
      expect(chk.out).toContain("final-gates\tpass\tPASS\n");
    });
  }

  // admits: integration: lazy SDK helpers (recordGateReceipt, listGateReceipts, gateHumanSignoff, judgeGateMonotone, readGateLadder) must compose end-to-end with GateDefaults without duplicating engine logic and head-bind signoffs.
  it("exposes lazy programmatic gate helpers on eris/sdk", async () => {
    const work = realpathSync(mkdtempSync(join(sandbox, "sdk-helpers-")));
    const note = join(work, "artifact.md");
    writeFileSync(note, "# ok\n");
    const ladder = join(work, "ladder.yaml");
    writeFileSync(ladder, `classes:\n  U2: ${HUMAN_BEFORE}\n`);

    const { ctx } = makeCtx();
    const defaults: GateDefaults = {
      resolveActor: async () => ({ actor: "session:sdk-1" }),
      receiptLink: () => ({
        url: (sha) => `https://viewer.example.com/${sha}`,
      }),
    };
    const rec = await recordGateReceipt(
      ctx,
      defaults,
      { gate: "surface-widen", issue: ISSUE, verdict: "PASS", artifact: note, authorized: "Ada asked: widen", evidence: [{ kind: "text", content: "ok" }] },
      { home, cwd: work, sleep: async () => {}, jitter: () => 0 },
    );
    expect(rec.receipt.actor).toBe("session:sdk-1");
    expect(rec.linkUrl).toBe(`https://viewer.example.com/${sha256Hex(JSON.stringify(rec.receipt))}`);

    const listed = await listGateReceipts(ctx, defaults, ISSUE, { home, cwd: work, sleep: async () => {}, jitter: () => 0 });
    expect(listed.receipts.length).toBe(1);

    // Non-git file artifact must fail closed as stale-head in gateHumanSignoff.
    const fileSignoff = await gateHumanSignoff(ctx, defaults, ISSUE, "surface-widen", { home, cwd: work, sleep: async () => {}, jitter: () => 0 });
    expect(fileSignoff.why).toContain("stale-head");

    const loadedLadder = await readGateLadder(ladder);
    expect(loadedLadder?.classes.U2).toBe(HUMAN_BEFORE);
    expect(await readGateLadder(join(work, "missing.yaml"))).toBeNull();

    // judgeGateMonotone on a clean git repo with no widening passes, and gateHumanSignoff passes on a committed git artifact at HEAD.
    const repo = join(sandbox, "mono-repo");
    mkdirSync(join(repo, ".claude"), { recursive: true });
    git(repo, ["init"]);
    git(repo, ["remote", "add", "origin", "https://github.com/acme/shop.git"]);
    writeFileSync(join(repo, ".claude", "surfaces.yml"), "surfaces:\n  auth:\n    paths: ['src/auth/**']\n");
    writeFileSync(join(repo, "widen.md"), "# ok\n");
    git(repo, ["add", ".claude/surfaces.yml", "widen.md"]);
    git(repo, ["commit", "-m", "base"]);
    const baseSha = git(repo, ["rev-parse", "HEAD"]);
    git(repo, ["update-ref", "refs/remotes/origin/main", baseSha]);
    const gitRec = await recordGateReceipt(
      ctx,
      defaults,
      { gate: "surface-widen", issue: ISSUE, verdict: "PASS", artifact: join(repo, "widen.md"), authorized: "Ada asked: widen", evidence: [{ kind: "text", content: "ok" }] },
      { home, cwd: repo, sleep: async () => {}, jitter: () => 0 },
    );
    expect(gitRec.receipt.artifact._tag).toBe("git");
    const signoff = await gateHumanSignoff(ctx, defaults, ISSUE, "surface-widen", { home, cwd: repo, sleep: async () => {}, jitter: () => 0 }, { headSha: baseSha, base: baseSha });
    expect(signoff.why).toBeNull();
    expect(new TextDecoder().decode(signoff.bytes)).toBe("# ok\n");

    const monoOut: string[] = [];
    const monoErr: string[] = [];
    await judgeGateMonotone(ctx, defaults, { base: baseSha, registry: ".claude/surfaces.yml", out: (l) => monoOut.push(l), err: (l) => monoErr.push(l) }, { home, cwd: repo });
    expect(monoOut).toEqual([]);
    expect(monoErr.join("\n")).toContain("0 tighter, 0 wider");
  });

  // admits: boundary-io: resolveArtifact must reject traversing, absolute, backslash, drive-prefixed, and .git paths for git artifacts at entry without reading files outside the repo.
  it("rejects traversing, absolute, backslash, and .git paths in resolveArtifact for git artifacts", async () => {
    /** When resolveArtifact passes a.path directly to join(wt.path, path) or join(root, path), a crafted git artifact reads arbitrary files outside the checkout — observed directly on resolveArtifact against a real git repo and outside secret file. */
    const outside = join(sandbox, "outside-secret.txt");
    const secretContent = "top-secret-outside-repo\n";
    writeFileSync(outside, secretContent);
    const repo = join(sandbox, "artifact-guard-repo");
    mkdirSync(repo, { recursive: true });
    git(repo, ["init", "-b", "main"]);
    git(repo, ["remote", "add", "origin", "https://github.com/acme/widgets.git"]);
    writeFileSync(join(repo, "ok.md"), "# ok\n");
    git(repo, ["add", "ok.md"]);
    git(repo, ["commit", "-m", "base"]);
    const head = git(repo, ["rev-parse", "HEAD"]);
    const g = liveGit({ PATH: process.env.PATH, HOME: home, GIT_CEILING_DIRECTORIES: sandbox });

    for (const badPath of ["../outside-secret.txt", "sub/../../outside-secret.txt", outside, "/etc/passwd", "..\\outside-secret.txt", "a\\b", ".git/config", ".GIT/config", "sub/.git/HEAD", "./ok.md", "ok.md/", "", "C:/secret.txt", "ok.md\0x"]) {
      const res = await resolveArtifact(
        g,
        repo,
        { _tag: "git", repo: "acme/widgets", ref: "main", commit: head, path: badPath, sha256: sha256Hex(secretContent) },
        ISSUE,
      );
      expect(res?.kind, badPath).toBe("unresolved");
      expect(res?.kind === "unresolved" ? res.why : "", badPath).toContain("invalid git artifact path");
    }

    // In-repo symlinks pointing outside the checkout (both file and directory symlinks) must not be followed by resolveArtifact.
    symlinkSync(outside, join(repo, "escape-link.txt"));
    symlinkSync(sandbox, join(repo, "escape-dir"));
    for (const linkPath of ["escape-link.txt", "escape-dir/outside-secret.txt"]) {
      const linkRes = await resolveArtifact(
        g,
        repo,
        { _tag: "git", repo: "acme/widgets", ref: "main", commit: head, path: linkPath, sha256: sha256Hex(secretContent) },
        ISSUE,
      );
      expect(linkRes?.kind, linkPath).toBe("unresolved");
    }

    // Positive control: a clean repo-relative path resolves its bytes.
    const okRes = await resolveArtifact(
      g,
      repo,
      { _tag: "git", repo: "acme/widgets", ref: "main", commit: head, path: "ok.md", sha256: sha256Hex("# ok\n") },
      ISSUE,
    );
    expect(okRes?.kind).toBe("bytes");
    expect(okRes?.kind === "bytes" ? new TextDecoder().decode(okRes.bytes) : "").toBe("# ok\n");
  });
});
