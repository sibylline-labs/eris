/**
 * `eris gate check --unlock merge|deploy|effect` and `--announce`: hard rules (`foreign-deploy`,
 * `data-destroying-effect`, `hard-rule:` override on `door-signoff`), deterministic v5 UUID
 * idempotency (`commentIdFor`), mid-flight surface lock re-read before recording `unlocked-<action>`,
 * full 40-hex `--head-sha` enforcement, and CLI flag exclusivity.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gatesEndpoint, globToRegex, matchSurfaces, sha256Hex, validateSurfacesYaml } from "eris/gates-contract";
import { CliExit, type GateDefaults, type GateDeps, gateHandler } from "eris/sdk";
import { liveGit } from "../plugins/gate/git";
import { raiseNotice } from "../plugins/ask/notice";
import { fakeAsks } from "./helpers/asks-fake";
import { announcedHeads, announceUnlocked, assertOpenLedgerIntegrity, budgetSlotStatus, commentIdFor, countUnlocked } from "../plugins/gate/ledger";
import { surfaceHandler } from "../plugins/gate/surface-verb";
import { carriesLine, hardRule, mergeDoor, ttlMs } from "../plugins/gate/unlock";
import { type FakeGh, fakeGh } from "./helpers/fake-gh";
import { ERIS, oracleEnv } from "./helpers/blackbox";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
const ORG = "01HZX3K5Q8W2N4R6T8V0Y2B4D6";
const LOGIN = ["sib", ORG, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const ISSUE = "ABC-50";
const LEDGER = "ABC-99";
const DOCTRINE_UNLOCK_ON = `active: auto

## auto
Auto unlock.
\`\`\`yaml
policy:
  signoff:
    unlock: on
\`\`\`
`;

interface StoredRow {
  comment_id: string;
  created_at: string;
  marker_version: "v2";
  payload: Record<string, unknown>;
}

let sandbox: string;
let asks = fakeAsks();
let home: string;
let gh: FakeGh;
let server: ReturnType<typeof Bun.serve>;
let store: Record<string, StoredRow[]>;
let invalidByIssue: Record<string, number> = {};
let clock: number;
let onReceiptRead: ((issue: string) => void) | undefined;
let onAskList: (() => void) | undefined;

const at = () => new Date(Date.UTC(2026, 10, 17, 10, 0, clock++)).toISOString();

function git(dir: string, args: string[]): string {
  const r = spawnSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "Ada", GIT_AUTHOR_EMAIL: "ada@example.com", GIT_COMMITTER_NAME: "Ada", GIT_COMMITTER_EMAIL: "ada@example.com" },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed in ${dir}: ${r.stderr}`);
  return r.stdout.trim();
}

async function runGate(args: string[], defaults: GateDefaults = {}, deps: GateDeps = {}, extraEnv: Record<string, string | undefined> = {}) {
  // The checkout's own head is the one open pull request.
  if (deps.cwd !== undefined) {
    const head = git(deps.cwd, ["rev-parse", "HEAD"]);
    gh.list([[1, head, [head]]]);
  }
  let out = "";
  let err = "";
  const ctx = {
    erisDir: REPO,
    env: { PATH: gh.path, HOME: home, GIT_CEILING_DIRECTORIES: sandbox, ...extraEnv },
    stdout: { write: (s: string) => ((out += s), true) },
    stderr: { write: (s: string) => ((err += s), true) },
    isTty: false,
    format: "text" as const,
  };
  try {
    const code = await gateHandler(defaults, { home, now: () => new Date("2026-11-17T12:00:00.000Z"), sleep: async () => {}, jitter: () => 0, ...deps })(args, ctx);
    return { code, out, err };
  } catch (e) {
    if (e instanceof CliExit) return { code: e.code, out, err };
    throw e;
  }
}

function seedReceipt(issue: string, gate: string, artifact: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const payload = {
    schema: "gate-receipt@v2",
    gate,
    issue,
    verdict: "PASS",
    artifact,
    actor: "ada@example.com",
    evidence: [],
    recorded_at: at(),
    ...extra,
  };
  (store[issue] ??= []).push({ comment_id: `seed-${clock}`, created_at: at(), marker_version: "v2", payload });
}

function makeRepoWithSurface(name: string) {
  const repo = join(sandbox, name);
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-b", "main"]);
  git(repo, ["remote", "add", "origin", "https://github.com/acme/widgets.git"]);
  mkdirSync(join(repo, ".claude"), { recursive: true });
  mkdirSync(join(repo, "src", "auth"), { recursive: true });
  writeFileSync(
    join(repo, ".claude", "surfaces.yml"),
    `surfaces:\n  auth:\n    paths: ["src/auth/**"]\n    ledger: ${LEDGER}\n    change_budget: 2\n    one_way_unlock:\n      merge: [posture-check]\n      deploy: [posture-check]\n      effect: [posture-check]\n`,
  );
  writeFileSync(join(repo, "src", "auth", "login.ts"), "export const v = 1;\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-m", "base"]);
  git(repo, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
  const baseSha = git(repo, ["rev-parse", "HEAD"]);

  // Feature change crossing `auth` surface.
  git(repo, ["checkout", "-b", "feat"]);
  writeFileSync(join(repo, "src", "auth", "login.ts"), "export const v = 2;\n");
  git(repo, ["add", "src/auth/login.ts"]);
  git(repo, ["commit", "-m", "touch auth"]);
  git(repo, ["update-ref", "refs/remotes/origin/feat", "HEAD"]);
  const headSha = git(repo, ["rev-parse", "HEAD"]);

  const doctrineFile = join(sandbox, `${name}-doctrine.md`);
  writeFileSync(doctrineFile, DOCTRINE_UNLOCK_ON);
  const regSha = sha256Hex(readFileSync(join(repo, ".claude", "surfaces.yml")));
  const loginSha = sha256Hex(readFileSync(join(repo, "src", "auth", "login.ts")));

  return {
    repo,
    baseSha,
    headSha,
    doctrineFile,
    regArtifact: { _tag: "git", repo: "acme/widgets", ref: "feat", commit: headSha, path: ".claude/surfaces.yml", sha256: regSha },
    loginArtifact: { _tag: "git", repo: "acme/widgets", ref: "feat", commit: headSha, path: "src/auth/login.ts", sha256: loginSha },
  };
}

beforeAll(() => {
  mkdirSync(join(REPO, ".scratch"), { recursive: true });
  sandbox = realpathSync(mkdtempSync(join(REPO, ".scratch", "gate-unlock-")));
  gh = fakeGh(sandbox);
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/asks") {
        if (req.method === "GET") onAskList?.();
        const a = asks.answer(req.method, await req.text());
        return Response.json(a.body, { status: a.status });
      }
      if (req.method === "GET" && url.pathname === "/v1/gates/receipts") {
        const issue = url.searchParams.get("issue") ?? "";
        onReceiptRead?.(issue);
        const receipts = (store[issue] ?? []).map((r) => ({ comment_id: r.comment_id, created_at: r.created_at, marker_version: r.marker_version, payload: r.payload, source: "marker", record_sha256: null, author: { kind: "app", name: null } }));
        return Response.json({ issue, receipts, invalid: invalidByIssue[issue] ?? 0, contract_version: "gates-contract/v1" });
      }
      if (req.method === "POST" && url.pathname === "/v1/gates/receipts") {
        const body = JSON.parse(await req.text()) as { comment_id: string; issue: string; receipt: Record<string, unknown> };
        const existing = (store[body.issue] ?? []).find((r) => r.comment_id === body.comment_id);
        if (existing !== undefined) {
          return Response.json({ status: 409, code: "comment_conflict" }, { status: 409, headers: { "content-type": "application/problem+json" } });
        }
        const row: StoredRow = { comment_id: body.comment_id, created_at: at(), marker_version: "v2", payload: body.receipt };
        (store[body.issue] ??= []).push(row);
        return Response.json(
          { comment_id: body.comment_id, issue: body.issue, gate: body.receipt.gate, created_at: row.created_at, record_sha256: sha256Hex(JSON.stringify(body.receipt)), contract_version: "gates-contract/v1" },
          { status: 201 },
        );
      }
      if (req.method === "GET" && url.pathname.startsWith("/v1/gates/artifacts/")) {
        return Response.json({ status: 404, code: "artifact_not_found" }, { status: 404, headers: { "content-type": "application/problem+json" } });
      }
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
  asks = fakeAsks();
  invalidByIssue = {};
  clock = 0;
  onReceiptRead = undefined;
  onAskList = undefined;
});

describe("gate check --unlock", () => {
  // admits: boundary-io: CLI flag validation must reject exclusive flags, invalid actions, missing --target on deploy, missing --effect-kind on effect, and non-40-hex --head-sha with --announce before any gateway call.
  it("refuses invalid --unlock flag combinations before reaching the gateway", async () => {
    const f = makeRepoWithSurface("flags");
    const excl = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--gates", "plan-review"], {}, { cwd: f.repo });
    expect(excl.code).toBe(1);
    expect(excl.err).toContain("exclusive");

    const badAction = await runGate(["check", "--issue", ISSUE, "--unlock", "ship"], {}, { cwd: f.repo });
    expect(badAction.code).toBe(1);
    expect(badAction.err).toContain("not merge, deploy or effect");

    const noTarget = await runGate(["check", "--issue", ISSUE, "--unlock", "deploy"], {}, { cwd: f.repo });
    expect(noTarget.code).toBe(1);
    expect(noTarget.err).toContain("--target");

    const noKind = await runGate(["check", "--issue", ISSUE, "--unlock", "effect"], {}, { cwd: f.repo });
    expect(noKind.code).toBe(1);
    expect(noKind.err).toContain("--effect-kind");

    const shortSha = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--head-sha", f.headSha.slice(0, 12), "--announce", "--doctrine", f.doctrineFile], {}, { cwd: f.repo });
    expect(shortSha.code).toBe(3);
    expect(shortSha.err).toContain("slug: gate-unlock-unresolved");
  });

  // admits: boundary-io: --unlock combined with --dry-run (with or without --announce) must fail closed with gate-usage naming omission of --announce instead of ignoring --dry-run or writing unlocked-<action> receipts; observed at exit code, stderr and store.
  it("refuses --unlock with --dry-run before reaching the gateway and tells callers to omit --announce", async () => {
    const f = makeRepoWithSurface("dry-run");
    for (const args of [
      ["check", "--issue", ISSUE, "--unlock", "merge", "--announce", "--dry-run"],
      ["check", "--issue", ISSUE, "--unlock", "merge", "--dry-run"],
    ]) {
      const r = await runGate(args, {}, { cwd: f.repo });
      expect(r.code).toBe(1);
      expect(r.err).toContain("slug: gate-usage");
      expect(r.err).toContain("omit --announce to observe --unlock without writing");
    }
    expect(store).toEqual({});
  });

  // admits: integration: hard rules (foreign-deploy and data-destroying-effect) must never auto-unlock even when every bar gate, baseline, and budget passes, and must yield only to a human door-signoff carrying both `door:` and `hard-rule:`.
  it("enforces foreign-deploy and data-destroying-effect hard rules and allows explicit human hard-rule override", async () => {
    const f = makeRepoWithSurface("hard");
    seedReceipt(LEDGER, "audit-surfaces", f.regArtifact);
    seedReceipt(ISSUE, "posture-check", f.loginArtifact);

    // Same-owner deploy unlocks with --announce.
    const sameDeploy = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "deploy", "--base", f.baseSha, "--target", "acme/widgets", "--announce", "--doctrine", f.doctrineFile],
      {},
      { cwd: f.repo },
    );
    expect(sameDeploy.code).toBe(0);
    expect(sameDeploy.out).toContain("@announce\trecorded\tauth\n");
    expect(sameDeploy.out).toContain("@unlock\tunlocked\tdeploy\n");

    // Foreign deploy never unlocks -> @unlock never deploy.
    const foreign = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "deploy", "--base", f.baseSha, "--target", "other/service", "--announce", "--doctrine", f.doctrineFile],
      {},
      { cwd: f.repo },
    );
    expect(foreign.code).toBe(3);
    expect(foreign.out).toContain("@unlock\tnever\tdeploy\n");
    expect(foreign.err).toContain("slug: gate-unlock-human");
    expect(foreign.err).toContain("foreign-deploy");

    // Destructive effect never unlocks -> @unlock never effect.
    const destructive = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "effect", "--base", f.baseSha, "--effect-kind", "table-drop", "--announce", "--doctrine", f.doctrineFile],
      {},
      { cwd: f.repo },
    );
    expect(destructive.code).toBe(3);
    expect(destructive.out).toContain("@unlock\tnever\teffect\n");
    expect(destructive.err).toContain("data-destroying-effect");

    // A human door-signoff WITHOUT `hard-rule: data-destroying-effect` is rejected.
    seedReceipt(ISSUE, "door-signoff", f.loginArtifact, {
      authorized: "Ada asked: run drop",
      evidence: [{ kind: "text", content: "door: effect", sha256: sha256Hex("door: effect") }],
    });
    const noOverride = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "effect", "--base", f.baseSha, "--effect-kind", "table-drop", "--doctrine", f.doctrineFile],
      {},
      { cwd: f.repo },
    );
    expect(noOverride.code).toBe(3);
    expect(noOverride.err).toContain("hard-rule: data-destroying-effect");

    // With `hard-rule: data-destroying-effect`, the human sign-off overrides the hard rule aloud.
    const evText = "door: effect\nhard-rule: data-destroying-effect";
    seedReceipt(ISSUE, "door-signoff", f.loginArtifact, {
      authorized: "Ada asked: run drop",
      evidence: [{ kind: "text", content: evText, sha256: sha256Hex(evText) }],
    });
    const overridden = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "effect", "--base", f.baseSha, "--effect-kind", "table-drop", "--doctrine", f.doctrineFile],
      {},
      { cwd: f.repo },
    );
    expect(overridden.code).toBe(0);
    expect(overridden.out).toContain("@hard-rule\toverridden\tdata-destroying-effect\n");
    expect(overridden.out).toContain("@unlock\thuman-signed\teffect\n");
    expect(overridden.err).toContain("WARN door-signoff overrides hard rule data-destroying-effect");
  });

  // admits: integration: an announced unlock reaching the operator as no ask, as two across a re-run, or as one that blocks; and a refused create passing as announced, with no retry left.
  it("raises one non-blocking ask per announcement, and fails the announce until the ask is raised", async () => {
    const f = makeRepoWithSurface("notice");
    seedReceipt(LEDGER, "audit-surfaces", f.regArtifact);
    seedReceipt(ISSUE, "posture-check", f.loginArtifact);
    const announce = () =>
      runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--announce", "--doctrine", f.doctrineFile], { raiseAsk: raiseNotice }, { cwd: f.repo });

    asks.refuse = 503;
    const refused = await announce();
    expect(refused.code).toBe(3);
    expect(refused.err).toContain("slug: asks-store-unreachable");
    expect(refused.out).not.toContain("@unlock\tunlocked");

    asks.refuse = 0;
    expect((await announce()).code).toBe(0);
    expect((await announce()).code).toBe(0);
    expect(asks.rows.map((a) => [String(a.binds.issue), a.blocking, a.free_text])).toEqual([[String(ISSUE), false, true]]);
    expect(asks.rows[0]!.question).toContain("Unlocked one-way merge on auth");
    expect(asks.rows[0]!.question).toContain(LEDGER);

    // A second head whose create fails is raised by its re-run: the first head's ask does not stand for it.
    writeFileSync(join(f.repo, "src", "auth", "login.ts"), "export const v = 3;\n");
    git(f.repo, ["commit", "-am", "touch auth again"]);
    const next = git(f.repo, ["rev-parse", "HEAD"]);
    git(f.repo, ["update-ref", "refs/remotes/origin/feat", "HEAD"]);
    seedReceipt(ISSUE, "posture-check", { ...f.loginArtifact, commit: next, sha256: sha256Hex("export const v = 3;\n") });
    asks.refuse = 503;
    expect((await announce()).code).toBe(3);
    asks.refuse = 0;
    expect((await announce()).code).toBe(0);
    expect(asks.rows).toHaveLength(2);
    expect(asks.rows[1]!.question).toContain(next.slice(0, 12));
  });

  // admits: state-machine: a surface locked after the announcement writes leaving an open ask that says the unlock was announced, while the command refuses.
  it("raises no ask when a lock lands before the ask is created", async () => {
    const f = makeRepoWithSurface("notice-lock");
    seedReceipt(LEDGER, "audit-surfaces", f.regArtifact);
    seedReceipt(ISSUE, "posture-check", f.loginArtifact);
    onAskList = () => {
      seedReceipt(LEDGER, "surface-lock", f.regArtifact, {
        authorized: "Ada asked: emergency stop",
        evidence: [{ kind: "text", content: "locked auth: emergency stop", sha256: sha256Hex("locked auth: emergency stop") }],
      });
    };
    const res = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--announce", "--doctrine", f.doctrineFile], { raiseAsk: raiseNotice }, { cwd: f.repo });
    expect(res.code).toBe(3);
    expect(res.out).not.toContain("@unlock\tunlocked");
    expect(asks.rows).toHaveLength(0);
  });

  // admits: integration: an ask first raised by a retry, titled with a head no receipt carries, being raised a second time after another gate-note commit.
  it("keeps one ask across gate-note commits when a retry raised it", async () => {
    const f = makeRepoWithSurface("notice-notes");
    seedReceipt(LEDGER, "audit-surfaces", f.regArtifact);
    seedReceipt(ISSUE, "posture-check", f.loginArtifact);
    const announce = () =>
      runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--announce", "--doctrine", f.doctrineFile], { raiseAsk: raiseNotice }, { cwd: f.repo });
    const commitNote = (name: string) => {
      mkdirSync(join(f.repo, "thoughts"), { recursive: true });
      writeFileSync(join(f.repo, "thoughts", name), "note\n");
      git(f.repo, ["add", "thoughts"]);
      git(f.repo, ["commit", "-m", name]);
      git(f.repo, ["update-ref", "refs/remotes/origin/feat", "HEAD"]);
    };

    asks.refuse = 503;
    expect((await announce()).code).toBe(3);
    asks.refuse = 0;
    commitNote("a.md");
    expect((await announce()).code).toBe(0);
    commitNote("b.md");
    expect((await announce()).code).toBe(0);
    expect(asks.rows).toHaveLength(1);

    // A run that writes a new announcement (a fresh audit baseline) is not a retry: the older head's ask does not stand.
    seedReceipt(LEDGER, "audit-surfaces", f.regArtifact);
    commitNote("c.md");
    expect((await announce()).code).toBe(0);
    expect(asks.rows).toHaveLength(2);
  });

  // admits: state-machine: `--announce` must be idempotent across retries (same deterministic v5 UUID, single budget spend) and must abort without writing if a surface is locked between decision read and announce write.
  it("announces idempotently with v5 UUID and aborts without writing if locked mid-flight", async () => {
    const f = makeRepoWithSurface("announce");
    seedReceipt(LEDGER, "audit-surfaces", f.regArtifact);
    seedReceipt(ISSUE, "posture-check", f.loginArtifact);
    const baselineAt = store[LEDGER]![0]!.created_at;

    // First --announce records once on LEDGER (deterministic v5 UUID) and once on ISSUE.
    const first = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--announce", "--doctrine", f.doctrineFile],
      { resolveActor: async () => ({ actor: "session:announcer" }) },
      { cwd: f.repo },
    );
    expect(first.code).toBe(0);
    expect(first.out).toContain("@announce\trecorded\tauth\n");
    expect(first.out).toContain(`@announce\trecorded\t${ISSUE}\n`);
    expect(first.out).toContain("@unlock\tunlocked\tmerge\n");
    const ledgerAnn = store[LEDGER]!.filter((r) => r.payload.gate === "unlocked-merge");
    expect(ledgerAnn.length).toBe(1);
    expect(ledgerAnn[0]!.comment_id).toBe(commentIdFor(`${LEDGER}|merge|${f.headSha}|${baselineAt}`));
    expect(ledgerAnn[0]!.payload.actor).toBe("session:announcer");

    // Second --announce at the same head prints `already` and spends no additional budget.
    const second = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--announce", "--doctrine", f.doctrineFile],
      {},
      { cwd: f.repo },
    );
    expect(second.code).toBe(0);
    expect(second.out).toContain("@announce\talready\tauth\n");
    expect(store[LEDGER]!.filter((r) => r.payload.gate === "unlocked-merge").length).toBe(1);

    // Mid-flight lock test on a fresh repo/store: surface is open during unlock decision, then locked before announceUnlocked's pre-write re-read.
    store = {};
    clock = 0;
    seedReceipt(LEDGER, "audit-surfaces", f.regArtifact);
    seedReceipt(ISSUE, "posture-check", f.loginArtifact);
    let ledgerReads = 0;
    onReceiptRead = (issue) => {
      if (issue === LEDGER) {
        ledgerReads++;
        // First read is checkUnlock's open check; second read is announceUnlocked's pre-write lock check.
        if (ledgerReads === 2) {
          seedReceipt(LEDGER, "surface-lock", f.regArtifact, {
            authorized: "Ada asked: emergency stop",
            evidence: [{ kind: "text", content: "locked auth: emergency stop", sha256: sha256Hex("locked auth: emergency stop") }],
          });
        }
      }
    };
    const racing = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--announce", "--doctrine", f.doctrineFile],
      {},
      { cwd: f.repo },
    );
    expect(racing.code).toBe(3);
    expect(racing.err).toContain("locked while the announcement was being recorded; nothing was recorded");
    expect(store[LEDGER]!.filter((r) => r.payload.gate === "unlocked-merge").length).toBe(0);

    // Mid-flight budget exhaustion test: budget has 1/2 spent at checkUnlock read, then reaches 2/2 before announceUnlocked's pre-write re-read -> refuses with zero writes.
    store = {};
    clock = 0;
    seedReceipt(LEDGER, "audit-surfaces", f.regArtifact);
    seedReceipt(ISSUE, "posture-check", f.loginArtifact);
    const otherHead1 = "1".repeat(40);
    const otherHead2 = "2".repeat(40);
    const annText = (iss: string, sha: string) => `unlocked one-way: merge\nsurface: auth\nissue: ${iss} head: ${sha}`;
    seedReceipt(LEDGER, "unlocked-merge", f.regArtifact, {
      evidence: [{ kind: "text", content: annText("ABC-1", otherHead1), sha256: sha256Hex(annText("ABC-1", otherHead1)) }],
    });
    let budgetReads = 0;
    onReceiptRead = (issue) => {
      if (issue === LEDGER) {
        budgetReads++;
        // First read is checkUnlock's open/budget read (1/2); second read is announceUnlocked's pre-write re-read (now 2/2).
        if (budgetReads === 2) {
          seedReceipt(LEDGER, "unlocked-merge", f.regArtifact, {
            evidence: [{ kind: "text", content: annText("ABC-2", otherHead2), sha256: sha256Hex(annText("ABC-2", otherHead2)) }],
          });
        }
      }
    };
    const exhausted = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--announce", "--doctrine", f.doctrineFile],
      {},
      { cwd: f.repo },
    );
    onReceiptRead = undefined;
    expect(exhausted.code).toBe(3);
    expect(exhausted.err).toContain("change budget exhausted while the announcement was being recorded (2 of 2");
    expect(store[LEDGER]!.filter((r) => r.payload.gate === "unlocked-merge").length).toBe(2);

    // Idempotent retry at exact budget cap (2/2, where this head is already announced with an UPPERCASE 40-hex SHA) still unlocks and writes nothing extra.
    store = {};
    clock = 0;
    seedReceipt(LEDGER, "audit-surfaces", f.regArtifact);
    const upperBaseline = store[LEDGER]![0]!.created_at;
    seedReceipt(ISSUE, "posture-check", f.loginArtifact);
    seedReceipt(LEDGER, "unlocked-merge", f.regArtifact, {
      evidence: [{ kind: "text", content: annText("ABC-1", otherHead1), sha256: sha256Hex(annText("ABC-1", otherHead1)) }],
    });
    const upperSelfText = annText(ISSUE, f.headSha.toUpperCase());
    seedReceipt(LEDGER, "unlocked-merge", f.regArtifact, {
      evidence: [{ kind: "text", content: upperSelfText, sha256: sha256Hex(upperSelfText) }],
    });
    expect(
      announcedHeads(
        store[LEDGER]!.map((r) => ({ id: r.comment_id, createdAt: r.created_at, version: r.marker_version, payload: r.payload })),
        LEDGER,
        "merge",
        ISSUE,
        upperBaseline,
      ),
    ).toEqual([[f.headSha.toLowerCase()]]);
    const retryAtCap = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--head-sha", f.headSha.toUpperCase(), "--announce", "--doctrine", f.doctrineFile],
      {},
      { cwd: f.repo },
    );
    expect(retryAtCap.code).toBe(0);
    expect(retryAtCap.out).toContain("@announce\talready\tauth\n");
    expect(retryAtCap.out).toContain("@unlock\tunlocked\tmerge\n");
    expect(store[LEDGER]!.filter((r) => r.payload.gate === "unlocked-merge").length).toBe(2);

    // Two surfaces sharing one ledger in announceUnlocked refresh listings after the first write so the second reads `already` (1 write total, lowercase SHA normalized).
    store = {};
    clock = 0;
    seedReceipt(LEDGER, "audit-surfaces", f.regArtifact);
    const sharedBaseline = store[LEDGER]![0]!.created_at;
    const ep = gatesEndpoint(`http://127.0.0.1:${server.port}`, LOGIN);
    expect(ep.ok).toBe(true);
    if (ep.ok) {
      const linesOut: string[] = [];
      const sharedRes = await announceUnlocked({
        ep: ep.value,
        action: "merge",
        issue: ISSUE,
        head: f.headSha.toUpperCase(),
        surfaces: [
          { name: "auth", ledger: LEDGER, budget: 2, baselineAt: sharedBaseline },
          { name: "auth-extra", ledger: LEDGER, budget: 2, baselineAt: sharedBaseline },
        ],
        bar: [],
        posture: "auto@test",
        registryFile: join(f.repo, ".claude", "surfaces.yml"),
        actor: "session:announcer",
        cwd: f.repo,
        top: f.repo,
        g: liveGit({ PATH: gh.path, HOME: home, GIT_CEILING_DIRECTORIES: sandbox }),
        now: new Date("2026-11-17T12:00:00.000Z"),
        readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
        writeRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
        out: (l) => linesOut.push(l),
        warn: () => {},
      });
      expect(sharedRes).toEqual({ kind: "recorded" });
      expect(linesOut).toContain("@announce\trecorded\tauth");
      expect(linesOut).toContain("@announce\talready\tauth-extra");
      const sharedWrites = store[LEDGER]!.filter((r) => r.payload.gate === "unlocked-merge");
      expect(sharedWrites.length).toBe(1);
      expect(sharedWrites[0]!.comment_id).toBe(commentIdFor(`${LEDGER}|merge|${f.headSha.toLowerCase()}|${sharedBaseline}`));

      // Programmatic non-40-hex head in announceUnlocked fails closed before writing, and countUnlocked counts undecodable raw unlocked-* rows fail-closed.
      await expect(
        announceUnlocked({
          ep: ep.value,
          action: "merge",
          issue: ISSUE,
          head: "HEAD",
          surfaces: [{ name: "auth", ledger: LEDGER, budget: 2, baselineAt: sharedBaseline }],
          bar: [],
          posture: "auto@test",
          registryFile: join(f.repo, ".claude", "surfaces.yml"),
          actor: "session:announcer",
          cwd: f.repo,
          top: f.repo,
          g: liveGit({ PATH: gh.path, HOME: home, GIT_CEILING_DIRECTORIES: sandbox }),
          now: new Date("2026-11-17T12:00:00.000Z"),
          readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
          writeRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
          out: () => {},
          warn: () => {},
        }),
      ).rejects.toThrow("not a full 40-hex commit sha");
      expect(store[LEDGER]!.filter((r) => r.payload.gate === "unlocked-merge").length).toBe(1);
      expect(
        countUnlocked(
          LEDGER,
          [{ id: "c-bad-v4", createdAt: "2026-11-17T12:01:00.000Z", version: "v2", payload: { schema: "gate-receipt@v4", gate: "unlocked-merge", issue: LEDGER } }],
          sharedBaseline,
        ),
      ).toBe(1);
    }
  });

  // admits: integration: announceUnlocked must re-read reachOnly and governedSurfaces ledgers before writing and after writes before returning recorded, and never spend a lock-only surface's ledger budget.
  it("re-reads reachOnly and governedSurfaces locks inside announceUnlocked pre-write and post-write", async () => {
    const REACH_LEDGER = "ABC-91";
    const GOV_LEDGER = "ABC-92";
    const DOOR = "srn:door:widgets-api/public";

    // 1. Mid-flight lock on a reachOnly surface (with no crossed path surfaces) between checkUnlock's readLock and announceUnlocked's pre-write re-read.
    const reachRepo = join(sandbox, "reach-lock-race");
    mkdirSync(join(reachRepo, ".claude"), { recursive: true });
    mkdirSync(join(reachRepo, "src", "auth"), { recursive: true });
    mkdirSync(join(reachRepo, "src", "other"), { recursive: true });
    git(reachRepo, ["init", "-b", "main"]);
    git(reachRepo, ["remote", "add", "origin", "https://github.com/acme/widgets.git"]);
    writeFileSync(
      join(reachRepo, ".claude", "surfaces.yml"),
      `surfaces:\n  auth:\n    paths: ["src/auth/**"]\n    ledger: ${REACH_LEDGER}\n    entrypoints: [${DOOR}]\n    one_way_unlock:\n      merge: [posture-check]\n`,
    );
    writeFileSync(join(reachRepo, "src", "auth", "login.ts"), "export const a = 1;\n");
    writeFileSync(join(reachRepo, "src", "other", "svc.ts"), "export const b = 1;\n");
    git(reachRepo, ["add", "."]);
    git(reachRepo, ["commit", "-m", "base"]);
    git(reachRepo, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    const reachBase = git(reachRepo, ["rev-parse", "HEAD"]);
    git(reachRepo, ["checkout", "-b", "feat"]);
    writeFileSync(join(reachRepo, "src", "other", "svc.ts"), "export const b = 2;\n");
    git(reachRepo, ["add", "src/other/svc.ts"]);
    git(reachRepo, ["commit", "-m", "touch behind door"]);
    git(reachRepo, ["update-ref", "refs/remotes/origin/feat", "HEAD"]);
    const reachHead = git(reachRepo, ["rev-parse", "HEAD"]);
    const reachDoctrine = join(sandbox, "reach-lock-doctrine.md");
    writeFileSync(reachDoctrine, DOCTRINE_UNLOCK_ON);
    const reachRegArt = { _tag: "git", repo: "acme/widgets", ref: "feat", commit: reachHead, path: ".claude/surfaces.yml", sha256: sha256Hex(readFileSync(join(reachRepo, ".claude", "surfaces.yml"))) };
    const reachSvcArt = { _tag: "git", repo: "acme/widgets", ref: "feat", commit: reachHead, path: "src/other/svc.ts", sha256: sha256Hex(readFileSync(join(reachRepo, "src", "other", "svc.ts"))) };

    store = {};
    clock = 0;
    seedReceipt(ISSUE, "posture-check", reachSvcArt);
    let reachReads = 0;
    onReceiptRead = (issue) => {
      if (issue === REACH_LEDGER) {
        reachReads++;
        // First read is checkUnlock's readLock; second read is announceUnlocked's pre-write re-read.
        if (reachReads === 2) {
          seedReceipt(REACH_LEDGER, "surface-lock", reachRegArt, {
            authorized: "Ada asked: freeze reached surface",
            evidence: [{ kind: "text", content: "locked auth: reached freeze", sha256: sha256Hex("locked auth: reached freeze") }],
          });
        }
      }
    };
    const reachLocked = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", reachBase, "--announce", "--doctrine", reachDoctrine],
      { changeImpact: async () => ({ ingress: [], refusals: [], doors: [{ id: DOOR, reaches: "srn:service:widgets-db (src/other/svc.ts)" }] }) },
      { cwd: reachRepo },
    );
    onReceiptRead = undefined;
    expect(reachLocked.code).toBe(3);
    expect(reachLocked.err).toContain("auth: locked while the announcement was being recorded; nothing was recorded");
    expect((store[ISSUE] ?? []).filter((r) => r.payload.gate === "unlocked-merge").length).toBe(0);
    expect((store[REACH_LEDGER] ?? []).filter((r) => r.payload.gate === "unlocked-merge").length).toBe(0);

    // When reachOnly stays open, --announce records on ISSUE with surface: auth and spends zero budget on REACH_LEDGER.
    store = {};
    clock = 0;
    seedReceipt(ISSUE, "posture-check", reachSvcArt);
    const reachOpen = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", reachBase, "--announce", "--doctrine", reachDoctrine],
      { changeImpact: async () => ({ ingress: [], refusals: [], doors: [{ id: DOOR, reaches: "srn:service:widgets-db (src/other/svc.ts)" }] }) },
      { cwd: reachRepo },
    );
    expect(reachOpen.code).toBe(0);
    expect(reachOpen.out).toContain("@unlock\tunlocked\tmerge\n");
    expect((store[REACH_LEDGER] ?? []).filter((r) => r.payload.gate === "unlocked-merge").length).toBe(0);
    const issueAnn = (store[ISSUE] ?? []).filter((r) => r.payload.gate === "unlocked-merge");
    expect(issueAnn.length).toBe(1);
    expect((issueAnn[0]!.payload.evidence as Array<{ content: string }>)[0]!.content).toContain("surface: auth");

    // 2. Mid-flight lock on a governedSurfaces surface (strictly tighter governance edit alongside path-crossed auth edit).
    const govRepo = join(sandbox, "gov-lock-race");
    mkdirSync(join(govRepo, ".claude"), { recursive: true });
    mkdirSync(join(govRepo, "src", "auth"), { recursive: true });
    mkdirSync(join(govRepo, "src", "secrets"), { recursive: true });
    git(govRepo, ["init", "-b", "main"]);
    git(govRepo, ["remote", "add", "origin", "https://github.com/acme/widgets.git"]);
    writeFileSync(
      join(govRepo, ".claude", "surfaces.yml"),
      `surfaces:\n  auth:\n    paths: ["src/auth/**"]\n    ledger: ${LEDGER}\n    change_budget: 2\n    one_way_unlock:\n      merge: [posture-check]\n  secrets:\n    paths: ["src/secrets/**"]\n    ledger: ${GOV_LEDGER}\n    change_budget: 2\n`,
    );
    writeFileSync(join(govRepo, "src", "auth", "login.ts"), "export const a = 1;\n");
    writeFileSync(join(govRepo, "src", "secrets", "k.ts"), "export const k = 1;\n");
    git(govRepo, ["add", "."]);
    git(govRepo, ["commit", "-m", "base"]);
    git(govRepo, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    const govBase = git(govRepo, ["rev-parse", "HEAD"]);
    git(govRepo, ["checkout", "-b", "feat"]);
    // Touch auth code AND strictly tighten secrets surface (add extra path glob) so secrets is in governedSurfaces.
    writeFileSync(join(govRepo, "src", "auth", "login.ts"), "export const a = 2;\n");
    writeFileSync(
      join(govRepo, ".claude", "surfaces.yml"),
      `surfaces:\n  auth:\n    paths: ["src/auth/**"]\n    ledger: ${LEDGER}\n    change_budget: 2\n    one_way_unlock:\n      merge: [posture-check]\n  secrets:\n    paths: ["src/secrets/**", "src/tokens/**"]\n    ledger: ${GOV_LEDGER}\n    change_budget: 2\n`,
    );
    git(govRepo, ["add", "."]);
    git(govRepo, ["commit", "-m", "touch auth and tighten secrets"]);
    git(govRepo, ["update-ref", "refs/remotes/origin/feat", "HEAD"]);
    const govHead = git(govRepo, ["rev-parse", "HEAD"]);
    const govRegArt = { _tag: "git", repo: "acme/widgets", ref: "feat", commit: govHead, path: ".claude/surfaces.yml", sha256: sha256Hex(readFileSync(join(govRepo, ".claude", "surfaces.yml"))) };
    const govAuthArt = { _tag: "git", repo: "acme/widgets", ref: "feat", commit: govHead, path: "src/auth/login.ts", sha256: sha256Hex(readFileSync(join(govRepo, "src", "auth", "login.ts"))) };

    store = {};
    clock = 0;
    seedReceipt(LEDGER, "audit-surfaces", govRegArt);
    seedReceipt(ISSUE, "posture-check", govAuthArt);
    let govReads = 0;
    onReceiptRead = (issue) => {
      if (issue === GOV_LEDGER) {
        govReads++;
        // First read is checkUnlock's readLock; second read is announceUnlocked's pre-write re-read.
        if (govReads === 2) {
          seedReceipt(GOV_LEDGER, "surface-lock", govRegArt, {
            authorized: "Ada asked: freeze governed surface",
            evidence: [{ kind: "text", content: "locked secrets: governed freeze", sha256: sha256Hex("locked secrets: governed freeze") }],
          });
        }
      }
    };
    const govPreLocked = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", govBase, "--announce", "--doctrine", reachDoctrine],
      {},
      { cwd: govRepo },
    );
    onReceiptRead = undefined;
    expect(govPreLocked.code).toBe(3);
    expect(govPreLocked.err).toContain("secrets: locked while the announcement was being recorded; nothing was recorded");
    expect((store[LEDGER] ?? []).filter((r) => r.payload.gate === "unlocked-merge").length).toBe(0);
    expect((store[ISSUE] ?? []).filter((r) => r.payload.gate === "unlocked-merge").length).toBe(0);

    // 3. Post-write lock on governedSurfaces (locked after auth ledger write, before ISSUE announcement) aborts with partial: true.
    store = {};
    clock = 0;
    seedReceipt(LEDGER, "audit-surfaces", govRegArt);
    seedReceipt(ISSUE, "posture-check", govAuthArt);
    let govPostReads = 0;
    onReceiptRead = (issue) => {
      if (issue === GOV_LEDGER) {
        govPostReads++;
        // 1: checkUnlock readLock; 2: announceUnlocked pre-write; 3: post-ledger-write re-read before ISSUE announcement.
        if (govPostReads === 3) {
          seedReceipt(GOV_LEDGER, "surface-lock", govRegArt, {
            authorized: "Ada asked: post-write freeze",
            evidence: [{ kind: "text", content: "locked secrets: post-write freeze", sha256: sha256Hex("locked secrets: post-write freeze") }],
          });
        }
      }
    };
    const govPostLocked = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", govBase, "--announce", "--doctrine", reachDoctrine],
      {},
      { cwd: govRepo },
    );
    onReceiptRead = undefined;
    expect(govPostLocked.code).toBe(3);
    expect(govPostLocked.err).toContain("secrets: locked while the announcement was being recorded; announcement aborted after recording earlier surface(s)");
    expect((store[LEDGER] ?? []).filter((r) => r.payload.gate === "unlocked-merge").length).toBe(1);
    expect((store[ISSUE] ?? []).filter((r) => r.payload.gate === "unlocked-merge").length).toBe(0);

    // 4. Direct announceUnlocked guard: when a lock-only surface's ledger equals input.issue, no unlocked-merge is written to it.
    store = {};
    clock = 0;
    const ep = gatesEndpoint(`http://127.0.0.1:${server.port}`, LOGIN);
    expect(ep.ok).toBe(true);
    if (ep.ok) {
      const res = await announceUnlocked({
        ep: ep.value,
        action: "merge",
        issue: REACH_LEDGER,
        head: reachHead,
        surfaces: [],
        lockSurfaces: [{ name: "auth", ledger: REACH_LEDGER }],
        bar: [],
        posture: "auto@test",
        registryFile: join(reachRepo, ".claude", "surfaces.yml"),
        actor: "session:announcer",
        cwd: reachRepo,
        top: reachRepo,
        g: liveGit({ PATH: gh.path, HOME: home, GIT_CEILING_DIRECTORIES: sandbox }),
        now: new Date("2026-11-17T12:00:00.000Z"),
        readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
        writeRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
        out: () => {},
        warn: () => {},
      });
      expect(res).toEqual({ kind: "recorded" });
      expect((store[REACH_LEDGER] ?? []).filter((r) => r.payload.gate === "unlocked-merge").length).toBe(0);

      // 5. Final unconditional re-read catches locks placed during ISSUE read/write on BOTH "already" paths (reachOnly) and crossed surfaces.
      store = {};
      clock = 0;
      const alreadyAnnText = `unlocked one-way: merge\nsurface: auth\nissue: ${ISSUE} head: ${reachHead}`;
      seedReceipt(ISSUE, "unlocked-merge", reachRegArt, {
        evidence: [{ kind: "text", content: alreadyAnnText, sha256: sha256Hex(alreadyAnnText) }],
      });
      let alreadyReads = 0;
      onReceiptRead = (issue) => {
        if (issue === REACH_LEDGER) {
          alreadyReads++;
          // 1: pre-write open; 2: final unconditional re-read after ISSUE resolves "already".
          if (alreadyReads === 2) {
            seedReceipt(REACH_LEDGER, "surface-lock", reachRegArt, {
              authorized: "Ada asked: freeze on already path",
              evidence: [{ kind: "text", content: "locked auth: already-path freeze", sha256: sha256Hex("locked auth: already-path freeze") }],
            });
          }
        }
      };
      const alreadyLocked = await announceUnlocked({
        ep: ep.value,
        action: "merge",
        issue: ISSUE,
        head: reachHead,
        surfaces: [],
        lockSurfaces: [{ name: "auth", ledger: REACH_LEDGER }],
        bar: [],
        posture: "auto@test",
        registryFile: join(reachRepo, ".claude", "surfaces.yml"),
        actor: "session:announcer",
        cwd: reachRepo,
        top: reachRepo,
        g: liveGit({ PATH: gh.path, HOME: home, GIT_CEILING_DIRECTORIES: sandbox }),
        now: new Date("2026-11-17T12:00:00.000Z"),
        readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
        writeRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
        out: () => {},
        warn: () => {},
      });
      onReceiptRead = undefined;
      expect(alreadyLocked).toEqual({ kind: "locked", names: ["auth"] });

      // Crossed surface locked during ISSUE announcement write is caught by final recheckAllLocks with partial: true.
      store = {};
      clock = 0;
      seedReceipt(LEDGER, "audit-surfaces", govRegArt);
      const authBaseAt = store[LEDGER]![0]!.created_at;
      let crossedReads = 0;
      onReceiptRead = (issue) => {
        if (issue === LEDGER) {
          crossedReads++;
          // 1: pre-write open; 2: post-ledger-write open; 3: final re-read after ISSUE write.
          if (crossedReads === 3) {
            seedReceipt(LEDGER, "surface-lock", govRegArt, {
              authorized: "Ada asked: freeze during issue announce",
              evidence: [{ kind: "text", content: "locked auth: post-issue freeze", sha256: sha256Hex("locked auth: post-issue freeze") }],
            });
          }
        }
      };
      const crossedPostIssueLocked = await announceUnlocked({
        ep: ep.value,
        action: "merge",
        issue: ISSUE,
        head: govHead,
        surfaces: [{ name: "auth", ledger: LEDGER, budget: 2, baselineAt: authBaseAt }],
        bar: [],
        posture: "auto@test",
        registryFile: join(govRepo, ".claude", "surfaces.yml"),
        actor: "session:announcer",
        cwd: govRepo,
        top: govRepo,
        g: liveGit({ PATH: gh.path, HOME: home, GIT_CEILING_DIRECTORIES: sandbox }),
        now: new Date("2026-11-17T12:00:00.000Z"),
        readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
        writeRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
        out: () => {},
        warn: () => {},
      });
      onReceiptRead = undefined;
      expect(crossedPostIssueLocked).toEqual({ kind: "locked", names: ["auth"], partial: true });
    }

    // 6. Removed/changed linked door with no `reaches` still checks the owning surface's lock, bar, and announce lock re-read.
    store = {};
    clock = 0;
    const changedDoorNoBar = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", reachBase, "--doctrine", reachDoctrine],
      { changeImpact: async () => ({ ingress: [], refusals: [], doors: [{ id: DOOR, change: "removed" }] }) },
      { cwd: reachRepo },
    );
    expect(changedDoorNoBar.code).toBe(3);
    expect(changedDoorNoBar.out).toContain(`@door\tone-way\tentrypoint changed ${DOOR}\n`);
    expect(changedDoorNoBar.out).toContain("@lock\topen\tauth\nposture-check\tmissing\t-\n");

    store = {};
    clock = 0;
    seedReceipt(ISSUE, "posture-check", reachSvcArt);
    let changedDoorReads = 0;
    onReceiptRead = (issue) => {
      if (issue === REACH_LEDGER) {
        changedDoorReads++;
        if (changedDoorReads === 2) {
          seedReceipt(REACH_LEDGER, "surface-lock", reachRegArt, {
            authorized: "Ada asked: freeze changed-door owner",
            evidence: [{ kind: "text", content: "locked auth: changed-door freeze", sha256: sha256Hex("locked auth: changed-door freeze") }],
          });
        }
      }
    };
    const changedDoorLocked = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", reachBase, "--announce", "--doctrine", reachDoctrine],
      { changeImpact: async () => ({ ingress: [], refusals: [], doors: [{ id: DOOR, change: "removed" }] }) },
      { cwd: reachRepo },
    );
    onReceiptRead = undefined;
    expect(changedDoorLocked.code).toBe(3);
    expect(changedDoorLocked.err).toContain("auth: locked while the announcement was being recorded; nothing was recorded");
  });

  // admits: algorithmic: non-canonical class_taxonomy and review_skills.*.checklist spellings bypass path matching and fail git show; schema decode must reject them before any unlock or lint run.
  it("rejects non-canonical class_taxonomy and review_skills.checklist paths at schema decode", () => {
    /** When class_taxonomy or review_skills.*.checklist accepts ./, //, trailing /, .., backslashes, or NUL bytes, path lookups diverge from git tree keys — observed directly on validateSurfacesYaml. */
    const withTax = (tax: string) =>
      `surfaces:\n  auth:\n    paths:\n      - src/auth/**\n    class_taxonomy: ${JSON.stringify(tax)}\n`;
    const withChecklist = (checklist: string) =>
      `surfaces:\n  auth:\n    paths:\n      - src/auth/**\nreview_skills:\n  rev:\n    checklist: ${JSON.stringify(checklist)}\n`;
    expect(validateSurfacesYaml(withTax("docs/vocab/auth.md")).ok).toBe(true);
    expect(validateSurfacesYaml(withChecklist("references/classes.md")).ok).toBe(true);
    expect(validateSurfacesYaml(withChecklist("checklist.md")).ok).toBe(true);
    expect(validateSurfacesYaml(withChecklist("references/.hidden.md")).ok).toBe(true);
    for (const bad of ["./docs/vocab.md", "docs/./vocab.md", "docs/.", ".", "..", "docs//vocab.md", "docs/x/../vocab.md", "/docs/vocab.md", "docs/vocab.md/", "docs\\vocab.md", "docs/vocab\0.md", "docs/vocab\nfake.md", "docs/vocab\t.md", "docs/vocab\r.md", "docs/vocab\x7f.md"]) {
      expect(validateSurfacesYaml(withTax(bad)).ok, `class_taxonomy ${JSON.stringify(bad)}`).toBe(false);
      expect(validateSurfacesYaml(withChecklist(bad)).ok, `checklist ${JSON.stringify(bad)}`).toBe(false);
    }
  });

  // admits: boundary-io: untrusted YAML surfaces registries cross validateSurfacesYaml; unsafe globs (!, leading /, \, control chars, .., non-canonical ./ or //, brace-expanded variants, or expansion blowups) must fail closed at schema decode.
  it("rejects unsafe surface path globs at schema decode", () => {
    const withGlob = (glob: string) => `surfaces:\n  auth:\n    paths:\n      - ${JSON.stringify(glob)}\n`;
    for (const good of ["src/auth/**", "src/{auth,sessions}/**/*.{ts,tsx}", "foo..bar.ts", "{src,lib}/auth/**"]) {
      expect(validateSurfacesYaml(withGlob(good)).ok, good).toBe(true);
    }
    for (const bad of [
      "!src/auth/**",
      "/src/auth/**",
      "src\\auth\\**",
      "../escape/**",
      "src/../auth/**",
      "src/..",
      "..",
      "./src/auth/**",
      "src//auth/**",
      "src/auth/",
      "src/./auth/**",
      "src/.",
      "src/{..,a}/**",
      ".{.}/foo",
      "foo/..{,}/bar",
      "{a,}../foo",
      "{a,}{b,}!foo",
      "{a,}{!foo,bar}",
      "{a,}{b,}/foo",
      "{a,}{/etc/passwd,bar}",
      "{a,}{b,}",
      "{!src,lib}/auth/**",
      "{/etc,src}/auth/**",
      "{,src}/auth/**",
      "{src,}/auth/**",
      "{,src}",
      "{a,b}".repeat(25),
      `${"a/".repeat(260)}x.ts`,
      "src/auth/\nfoo",
      "src/auth/\0foo",
    ]) {
      expect(validateSurfacesYaml(withGlob(bad)).ok, bad).toBe(false);
    }
    // Consecutive `**/` segments collapse so regex matching stays linear on deep non-matching paths.
    const collapsed = new RegExp(globToRegex("**/**/**/**/**/**/**/**/y"));
    expect(collapsed.test("a/b/y")).toBe(true);
    expect(collapsed.test(`${"a/".repeat(25)}z`)).toBe(false);
  });

  // admits: algorithmic: `.` stops at a newline, so a file name holding one sat under a registered `**` glob and crossed nothing; only running the emitted pattern shows it.
  it("matches a path that holds a newline under every form of `**`", () => {
    const registry = (glob: string) => {
      const v = validateSurfacesYaml(`surfaces:\n  auth:\n    paths:\n      - "${glob}"\n`);
      if (!v.ok) throw new Error(glob);
      return v.value;
    };
    for (const glob of ["**", "src/auth/**", "src/**/*.ts", "src/a**", "src/auth/*"]) {
      expect(matchSurfaces(registry(glob), ["src/auth/a\nb.ts"]).map((s) => s.name), glob).toEqual(["auth"]);
      expect(matchSurfaces(registry(glob), ["lib/a\nsrc/auth/b.ts"]).length, glob).toBe(glob === "**" ? 1 : 0);
    }
  });

  // admits: when main holds a symlinked governance file or directory, a PR editing only the target escapes diff-path governance matching and reads not-needed.
  it("refuses symlinked governance files and directories on --unlock even for target-only diffs", async () => {
    const makeAndEditTarget = (setup: (repo: string) => void, targetRel: string) => {
      const repo = realpathSync(mkdtempSync(join(sandbox, "sym-")));
      const g = (args: string[]) => {
        const res = spawnSync("git", args, { cwd: repo, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
        if (res.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
        return res.stdout.trim();
      };
      g(["init", "-b", "main"]);
      g(["config", "user.email", "test@example.com"]);
      g(["config", "user.name", "Test"]);
      mkdirSync(join(repo, ".claude"), { recursive: true });
      mkdirSync(join(repo, "docs"), { recursive: true });
      writeFileSync(join(repo, "docs/x.md"), "base\n");
      setup(repo);
      g(["add", "-A"]);
      g(["commit", "-m", "base"]);
      const baseSha = g(["rev-parse", "HEAD"]);
      g(["checkout", "-b", "pr"]);
      writeFileSync(join(repo, targetRel), "changed\n");
      g(["add", "-A"]);
      g(["commit", "-m", "edit target"]);
      const doctrineFile = join(repo, "doctrine.md");
      writeFileSync(doctrineFile, DOCTRINE_UNLOCK_ON);
      return { repo, baseSha, doctrineFile };
    };

    const cases: Array<{ name: string; setup: (r: string) => void; target: string }> = [
      {
        name: "symlinked vocabulary file",
        target: "docs/x.md",
        setup: (r) => {
          writeFileSync(join(r, ".claude/surfaces.yml"), "surfaces:\n  auth:\n    paths:\n      - src/auth/**\n    class_taxonomy: vocab/auth.md\n");
          mkdirSync(join(r, "vocab"), { recursive: true });
          symlinkSync("../docs/x.md", join(r, "vocab/auth.md"));
        },
      },
      {
        name: "symlinked vocabulary parent dir",
        target: "docs/vocab/auth.md",
        setup: (r) => {
          mkdirSync(join(r, "docs/vocab"), { recursive: true });
          writeFileSync(join(r, "docs/vocab/auth.md"), "## A1\n");
          writeFileSync(join(r, ".claude/surfaces.yml"), "surfaces:\n  auth:\n    paths:\n      - src/auth/**\n    class_taxonomy: vocab/auth.md\n");
          symlinkSync("docs/vocab", join(r, "vocab"));
        },
      },
      {
        name: "symlinked file inside registered review skill",
        target: "docs/skill.md",
        setup: (r) => {
          writeFileSync(join(r, "docs/skill.md"), "base\n");
          writeFileSync(
            join(r, ".claude/surfaces.yml"),
            "surfaces:\n  auth:\n    paths:\n      - src/auth/**\nreview_skills:\n  rev:\n    checklist: references/check.md\n",
          );
          mkdirSync(join(r, "skills/rev/references"), { recursive: true });
          writeFileSync(join(r, "skills/rev/references/check.md"), "ok\n");
          symlinkSync("../../docs/skill.md", join(r, "skills/rev/SKILL.md"));
        },
      },
      {
        name: "symlinked registered review skill dir",
        target: "docs/shared-rev/SKILL.md",
        setup: (r) => {
          mkdirSync(join(r, "docs/shared-rev/references"), { recursive: true });
          writeFileSync(join(r, "docs/shared-rev/SKILL.md"), "base\n");
          writeFileSync(join(r, "docs/shared-rev/references/check.md"), "ok\n");
          writeFileSync(
            join(r, ".claude/surfaces.yml"),
            "surfaces:\n  auth:\n    paths:\n      - src/auth/**\nreview_skills:\n  rev:\n    checklist: references/check.md\n",
          );
          mkdirSync(join(r, "skills"), { recursive: true });
          symlinkSync("../docs/shared-rev", join(r, "skills/rev"));
        },
      },
    ];

    for (const c of cases) {
      const f = makeAndEditTarget(c.setup, c.target);
      const res = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", f.doctrineFile], {}, { cwd: f.repo });
      expect(res.code, c.name).toBe(3);
      expect(res.err, c.name).toContain("gate-surfaces-invalid");
      expect(res.err, c.name).toContain("symlink");
    }

    // Paired clean control: surface-free diff with no governance symlink still reads not-needed, exit 0.
    const clean = makeAndEditTarget((r) => {
      writeFileSync(join(r, ".claude/surfaces.yml"), "surfaces:\n  auth:\n    paths:\n      - src/auth/**\n    class_taxonomy: vocab/auth.md\n");
      mkdirSync(join(r, "vocab"), { recursive: true });
      writeFileSync(join(r, "vocab/auth.md"), "## A1\n");
    }, "docs/x.md");
    const okRes = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", clean.baseSha, "--doctrine", clean.doctrineFile], {}, { cwd: clean.repo });
    expect(okRes.code).toBe(0);
    expect(okRes.out).toContain("@unlock\tnot-needed\tmerge\n");
  });

  // admits: a misspelt or trailing-slash explicit --registry silently reads as "no registry" and prints not-needed instead of failing closed.
  it("refuses a missing explicit --registry while keeping default missing registry as not-needed", async () => {
    const repo = realpathSync(mkdtempSync(join(sandbox, "noreg-")));
    const g = (args: string[]) => {
      const res = spawnSync("git", args, { cwd: repo, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
      if (res.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
      return res.stdout.trim();
    };
    g(["init", "-b", "main"]);
    g(["config", "user.email", "test@example.com"]);
    g(["config", "user.name", "Test"]);
    writeFileSync(join(repo, "README.md"), "base\n");
    g(["add", "-A"]);
    g(["commit", "-m", "base"]);
    const baseSha = g(["rev-parse", "HEAD"]);
    g(["checkout", "-b", "pr"]);
    writeFileSync(join(repo, "README.md"), "changed\n");
    g(["add", "-A"]);
    g(["commit", "-m", "change"]);
    const doctrineFile = join(repo, "doctrine.md");
    writeFileSync(doctrineFile, DOCTRINE_UNLOCK_ON);

    const defRes = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", baseSha, "--doctrine", doctrineFile], {}, { cwd: repo });
    expect(defRes.code).toBe(0);
    expect(defRes.out).toContain("@unlock\tnot-needed\tmerge\n");

    const expRes = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", baseSha, "--registry", ".claude/missing.yml", "--doctrine", doctrineFile],
      {},
      { cwd: repo },
    );
    expect(expRes.code).toBe(3);
    expect(expRes.err).toContain("gate-surfaces-invalid");
    expect(expRes.err).toContain("explicit --registry");
  });

  // admits: boundary-io: --unlock --pr <n> run from an unrelated branch must never answer @unlock not-needed from cwd; it must resolve PR head via gh, accept exact PR head or clean CI merge, and fail closed on mismatch, gh errors, malformed output, or non-hosted origin.
  it("verifies HEAD against PR head for --unlock --pr and fails closed otherwise", async () => {
    const f = makeRepoWithSurface("pr-head");
    // Unrelated clean branch off base that touches no surface.
    git(f.repo, ["checkout", "-b", "unrelated", f.baseSha]);
    writeFileSync(join(f.repo, "README.md"), "unrelated\n");
    git(f.repo, ["add", "README.md"]);
    git(f.repo, ["commit", "-m", "unrelated change"]);
    const unrelatedSha = git(f.repo, ["rev-parse", "HEAD"]);

    // Surface-free PR branch (to verify @unlock not-needed still passes when HEAD matches PR head).
    git(f.repo, ["checkout", "-b", "docs-pr", f.baseSha]);
    writeFileSync(join(f.repo, "README.md"), "docs\n");
    git(f.repo, ["add", "README.md"]);
    git(f.repo, ["commit", "-m", "docs change"]);
    const docsPrSha = git(f.repo, ["rev-parse", "HEAD"]);

    // Clean CI merge commit onto base for the surface-free PR.
    git(f.repo, ["checkout", "-b", "ci-merge", f.baseSha]);
    git(f.repo, ["merge", "--no-ff", "--no-edit", "docs-pr"]);

    // Tampered 2-parent merge commit whose tree does not match git merge-tree(base, docs-pr).
    git(f.repo, ["checkout", "-b", "tampered-merge", f.baseSha]);
    git(f.repo, ["merge", "--no-ff", "--no-commit", "docs-pr"]);
    writeFileSync(join(f.repo, "README.md"), "tampered\n");
    git(f.repo, ["add", "README.md"]);
    git(f.repo, ["commit", "-m", "tampered merge"]);

    // Fake gh shim in sandbox (never /tmp) verifying exact argv and controlled by env vars.
    const binDir = join(sandbox, "fake-gh-bin");
    mkdirSync(binDir, { recursive: true });
    const ghPath = join(binDir, "gh");
    writeFileSync(
      ghPath,
      [
        "#!/bin/sh",
        'if [ "$1 $2" = "api graphql" ]; then printf "%s\\t%s\\tmain\\t%s\\n" "$FAKE_GH_EXPECT_PR" "$FAKE_GH_HEAD" "$FAKE_GH_HEAD"; exit 0; fi',
        'if [ "$1" != "pr" ] || [ "$2" != "view" ] || [ "$3" != "$FAKE_GH_EXPECT_PR" ] || [ "$4" != "-R" ] || [ "$5" != "github.com/acme/widgets" ] || [ "$6" != "--json" ] || [ "$7" != "headRefOid,baseRefName" ] || [ "$#" -ne 7 ]; then',
        '  echo "unexpected gh argv: $*" >&2',
        "  exit 2",
        "fi",
        'if [ -n "$FAKE_GH_EXIT" ]; then echo "fake gh error" >&2; exit "$FAKE_GH_EXIT"; fi',
        'printf \'%s\' "$FAKE_GH_OUT"',
        "",
      ].join("\n"),
    );
    chmodSync(ghPath, 0o755);
    const ghEnv = (pr: string, out: string, exit?: string) => ({
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
      FAKE_GH_EXPECT_PR: pr,
      FAKE_GH_OUT: out,
      FAKE_GH_HEAD: /[0-9a-f]{40}/.exec(out)?.[0] ?? "",
      ...(exit !== undefined ? { FAKE_GH_EXIT: exit } : {}),
    });

    // 1. Unrelated branch + --pr 12 (whose head crosses `auth`) refuses instead of printing @unlock not-needed.
    git(f.repo, ["checkout", "unrelated"]);
    const wrongBranch = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--pr", "12", "--doctrine", f.doctrineFile],
      {},
      { cwd: f.repo },
      ghEnv("12", JSON.stringify({ headRefOid: f.headSha, baseRefName: "main" })),
    );
    expect(wrongBranch.code).toBe(3);
    expect(wrongBranch.err).toContain("slug: gate-unlock-unresolved");
    expect(wrongBranch.err).toContain("PR " + "#12");
    expect(wrongBranch.out).not.toContain("@unlock\tnot-needed");

    // 2. Same pull request 12 run from its own head evaluates the `auth` surface (exits 3 with gate-unlock-human).
    git(f.repo, ["checkout", "feat"]);
    const onPrHead = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--pr", "12", "--doctrine", f.doctrineFile],
      {},
      { cwd: f.repo },
      ghEnv("12", JSON.stringify({ headRefOid: f.headSha, baseRefName: "main" })),
    );
    expect(onPrHead.code).toBe(3);
    expect(onPrHead.err).toContain("slug: gate-unlock-human");
    expect(onPrHead.out).toContain("@surface\tauth\t");

    // 2a. The base check is a merge's: a deploy after the target branch is gone is not refused for it.
    const onGoneTarget = (action: string[]) =>
      runGate(["check", "--issue", ISSUE, "--unlock", ...action, "--base", f.baseSha, "--pr", "12", "--doctrine", f.doctrineFile], {}, { cwd: f.repo }, ghEnv("12", JSON.stringify({ headRefOid: f.headSha, baseRefName: "gone" })));
    expect((await onGoneTarget(["merge"])).err).toContain("targets gone");
    expect((await onGoneTarget(["deploy", "--target", "acme/widgets"])).err).not.toContain("targets gone");

    // 2b. Uncommitted working-tree revert of a committed `auth` surface file at verified PR head still refuses (never @unlock not-needed).
    git(f.repo, ["checkout", f.baseSha, "--", "src/auth/login.ts"]);
    try {
      const revertedWorktree = await runGate(
        ["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--pr", "12", "--doctrine", f.doctrineFile],
        {},
        { cwd: f.repo },
        ghEnv("12", JSON.stringify({ headRefOid: f.headSha, baseRefName: "main" })),
      );
      expect(revertedWorktree.code).toBe(3);
      expect(revertedWorktree.err).toContain("slug: gate-unlock-human");
      expect(revertedWorktree.out).toContain("@surface\tauth\t");
      expect(revertedWorktree.out).not.toContain("@unlock\tnot-needed");
    } finally {
      git(f.repo, ["checkout", "HEAD", "--", "src/auth/login.ts"]);
    }

    // 3. Matching surface-free PR head returns @unlock not-needed, exit 0 (including with matching uppercase --head-sha).
    git(f.repo, ["checkout", "docs-pr"]);
    const cleanDocs = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--pr", "13", "--doctrine", f.doctrineFile],
      {},
      { cwd: f.repo },
      ghEnv("13", JSON.stringify({ headRefOid: docsPrSha, baseRefName: "main" })),
    );
    expect(cleanDocs.code).toBe(0);
    expect(cleanDocs.out).toContain("@unlock\tnot-needed\tmerge\n");

    const matchingUpper = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--pr", "13", "--head-sha", docsPrSha.toUpperCase(), "--doctrine", f.doctrineFile],
      {},
      { cwd: f.repo },
      ghEnv("13", JSON.stringify({ headRefOid: docsPrSha.toUpperCase(), baseRefName: "main" })),
    );
    expect(matchingUpper.code).toBe(0);
    expect(matchingUpper.out).toContain("@unlock\tnot-needed\tmerge\n");

    // 4. Clean CI merge commit onto base passes for pull request 13, while a tampered 2-parent merge refuses.
    git(f.repo, ["checkout", "ci-merge"]);
    const ciMerge = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--pr", "13", "--doctrine", f.doctrineFile],
      {},
      { cwd: f.repo },
      ghEnv("13", JSON.stringify({ headRefOid: docsPrSha, baseRefName: "main" })),
    );
    expect(ciMerge.code).toBe(0);
    expect(ciMerge.out).toContain("@unlock\tnot-needed\tmerge\n");

    git(f.repo, ["checkout", "tampered-merge"]);
    const tamperedMerge = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--pr", "13", "--doctrine", f.doctrineFile],
      {},
      { cwd: f.repo },
      ghEnv("13", JSON.stringify({ headRefOid: docsPrSha, baseRefName: "main" })),
    );
    expect(tamperedMerge.code).toBe(3);
    expect(tamperedMerge.err).toContain("slug: gate-unlock-unresolved");

    // 5. Explicit --head-sha disagreeing with PR head and invalid CLI --pr values refuse.
    git(f.repo, ["checkout", "docs-pr"]);
    const mismatch = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--pr", "13", "--head-sha", unrelatedSha, "--doctrine", f.doctrineFile],
      {},
      { cwd: f.repo },
      ghEnv("13", JSON.stringify({ headRefOid: docsPrSha, baseRefName: "main" })),
    );
    expect(mismatch.code).toBe(3);
    expect(mismatch.err).toContain("slug: gate-unlock-unresolved");
    expect(mismatch.err).toContain("does not match PR " + "#13");

    for (const badPr of ["0", "abc"]) {
      const invalidPr = await runGate(
        ["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--pr", badPr, "--doctrine", f.doctrineFile],
        {},
        { cwd: f.repo },
        ghEnv(badPr, JSON.stringify({ headRefOid: docsPrSha, baseRefName: "main" })),
      );
      expect(invalidPr.code).toBe(1);
      expect(invalidPr.err).toContain("--pr takes a pull request number");
    }

    // 6. gh failure and malformed/missing/short/null headRefOid fail closed.
    const ghErr = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--pr", "13", "--doctrine", f.doctrineFile],
      {},
      { cwd: f.repo },
      ghEnv("13", "", "1"),
    );
    expect(ghErr.code).toBe(3);
    expect(ghErr.err).toContain("slug: gate-unlock-unresolved");
    expect(ghErr.err).toContain("gh could not read pull request #13");

    for (const badPayload of ["not-json", "{}", JSON.stringify({ headRefOid: null, baseRefName: "main" }), JSON.stringify({ headRefOid: "abc123", baseRefName: "main" })]) {
      const badJson = await runGate(
        ["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--pr", "13", "--doctrine", f.doctrineFile],
        {},
        { cwd: f.repo },
        ghEnv("13", badPayload),
      );
      expect(badJson.code).toBe(3);
      expect(badJson.err).toContain("slug: gate-unlock-unresolved");
      expect(badJson.err).toContain("no 40-hex headRefOid");
    }

    // 7. Non-hosted origin refuses instead of skipping PR head verification.
    git(f.repo, ["remote", "remove", "origin"]);
    const noOrigin = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--pr", "13", "--doctrine", f.doctrineFile],
      {},
      { cwd: f.repo },
      ghEnv("13", JSON.stringify({ headRefOid: docsPrSha, baseRefName: "main" })),
    );
    expect(noOrigin.code).toBe(3);
    expect(noOrigin.err).toContain("slug: gate-unlock-unresolved");
    expect(noOrigin.err).toContain("no hosted origin");
    expect(noOrigin.err).toContain("omit --pr and pass --head-sha");
  });

  // admits: integration: checkUnlock must fail closed (gate-contract-mismatch) on undecodable structured receipts in the issue listing and order receipts by UTC epoch ms across mixed fractional precisions / timezone offsets.
  it("fails closed on undecodable structured receipts and orders gate receipts by UTC epoch ms on --unlock", async () => {
    const f = makeRepoWithSurface("unlock-decode-order");
    // Seed an older PASS posture-check and a newer undecodable gate-receipt@v4 BLOCKING on ISSUE.
    seedReceipt(ISSUE, "posture-check", f.loginArtifact);
    (store[ISSUE] ??= []).push({
      comment_id: "c-v4-unlock",
      created_at: "2026-11-20T09:00:01Z",
      marker_version: "v2",
      payload: { schema: "gate-receipt@v4", gate: "posture-check", issue: ISSUE, verdict: "BLOCKING" },
    });
    const v4Res = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", f.doctrineFile], {}, { cwd: f.repo });
    expect(v4Res.code).toBe(3);
    expect(v4Res.err).toContain("slug: gate-contract-mismatch");
    expect(v4Res.err).toContain("unsupported schema gate-receipt@v4");

    // Epoch-ms ordering: PASS at 09:00:00Z followed by BLOCKING at 09:00:00.500Z must evaluate BLOCKING (never older PASS).
    store[ISSUE] = [
      {
        comment_id: "c-pass-whole",
        created_at: "2026-11-20T09:00:00Z",
        marker_version: "v2",
        payload: {
          schema: "gate-receipt@v2",
          gate: "posture-check",
          issue: ISSUE,
          verdict: "PASS",
          artifact: f.loginArtifact,
          actor: "session:test",
          evidence: [],
          recorded_at: "2026-11-20T09:00:00Z",
        },
      },
      {
        comment_id: "c-block-half",
        created_at: "2026-11-20T09:00:00.500Z",
        marker_version: "v2",
        payload: {
          schema: "gate-receipt@v2",
          gate: "posture-check",
          issue: ISSUE,
          verdict: "BLOCKING",
          artifact: f.loginArtifact,
          actor: "session:test",
          evidence: [],
          recorded_at: "2026-11-20T09:00:00.500Z",
        },
      },
    ];
    const fracUnlock = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", f.doctrineFile], {}, { cwd: f.repo });
    expect(fracUnlock.code).toBe(3);
    expect(fracUnlock.out).toContain("posture-check\tblocking\tBLOCKING\n");

    // Two-way merge crossing a surface whose ledger holds an undecodable structured receipt must fail closed (never pass via readLock).
    store[ISSUE] = [
      {
        comment_id: "c-u1",
        created_at: "2026-11-20T09:00:00Z",
        marker_version: "v2",
        payload: {
          schema: "gate-receipt@v2",
          gate: "understand-scope",
          issue: ISSUE,
          verdict: "PASS",
          user_impact: "U1",
          artifact: f.loginArtifact,
          actor: "session:test",
          evidence: [],
          recorded_at: "2026-11-20T09:00:00Z",
        },
      },
    ];
    // An undecodable surface-lock record on the ledger keeps the surface locked; a non-lock undecodable record fails closed as gate-contract-mismatch even on a two-way merge.
    store[LEDGER] = [
      {
        comment_id: "c-ledger-v4-lock",
        created_at: "2026-11-20T09:00:01Z",
        marker_version: "v2",
        payload: { schema: "gate-receipt@v4", gate: "surface-lock", issue: LEDGER, verdict: "PASS" },
      },
    ];
    const ledgerLocked = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", f.doctrineFile], {}, { cwd: f.repo });
    expect(ledgerLocked.code).toBe(3);
    expect(ledgerLocked.out).toContain("@lock\tlocked\tauth\n");

    store[LEDGER] = [
      {
        comment_id: "c-ledger-v4-other",
        created_at: "2026-11-20T09:00:01Z",
        marker_version: "v2",
        payload: { schema: "gate-receipt@v4", gate: "audit-surfaces", issue: LEDGER, verdict: "BLOCKING" },
      },
    ];
    const ledgerV4 = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", f.doctrineFile], {}, { cwd: f.repo });
    expect(ledgerV4.code).toBe(3);
    expect(ledgerV4.err).toContain("slug: gate-contract-mismatch");
    expect(ledgerV4.err).toContain("unsupported schema gate-receipt@v4");

    // LockState epoch ordering: lift at 10:00+02:00 (08:00 UTC) must NOT lift a lock at 09:00Z (09:00 UTC).
    const { lockState } = await import("../plugins/gate/ledger");
    const locked = lockState(LEDGER, [
      {
        id: "c-lift-earlier",
        createdAt: "2026-11-20T10:00:00+02:00",
        version: "v2",
        payload: { schema: "gate-receipt@v2", gate: "surface-lock", issue: LEDGER, verdict: "AMENDED", authorized: "Pat asked: lift", artifact: f.regArtifact, actor: "pat", evidence: [], recorded_at: "2026-11-20T08:00:00Z" },
      },
      {
        id: "c-lock-later",
        createdAt: "2026-11-20T09:00:00Z",
        version: "v2",
        payload: { schema: "gate-receipt@v2", gate: "surface-lock", issue: LEDGER, verdict: "PASS", authorized: "Pat asked: lock", artifact: f.regArtifact, actor: "pat", evidence: [], recorded_at: "2026-11-20T09:00:00Z" },
      },
    ]);
    expect(locked.locked).toBe(true);
  });

  // admits: algorithmic: NaN/Infinity float comparisons, precision-losing huge durations, future timestamps past clock skew, and unvalidated suffixes in ttlMs and baseline TTL evaluation previously failed open to baseline=fresh; TypeScript types cannot enforce finiteness or suffix validity at runtime.
  it("fails closed to stale on NaN age, future baseline past clock skew, invalid audit_ttl suffixes, and overflowing audit_ttl", async () => {
    expect(ttlMs("30d")).toBe(30 * 86_400_000);
    expect(ttlMs("720h")).toBe(720 * 3_600_000);
    for (const bad of ["30x", "abc", "0d", "-5d", "", "1.5d", " 30d", "30d ", "1000000000000000000d", `${"9".repeat(302)}d`, `${"9".repeat(305)}h`]) {
      expect(Number.isNaN(ttlMs(bad)), bad).toBe(true);
    }

    const f = makeRepoWithSurface("ttl-nan");
    seedReceipt(LEDGER, "audit-surfaces", f.regArtifact);
    seedReceipt(ISSUE, "posture-check", f.loginArtifact);
    seedReceipt(LEDGER, "unlocked-merge", f.regArtifact, {
      evidence: [{ kind: "text", content: `unlocked one-way: merge\nsurface: auth\nissue: ${ISSUE} head: ${f.headSha}`, sha256: sha256Hex(`unlocked one-way: merge\nsurface: auth\nissue: ${ISSUE} head: ${f.headSha}`) }],
    });

    // Invalid clock (NaN age) and clock > 5m behind baseline timestamp must read @baseline stale (never fresh).
    for (const badNow of [new Date(NaN), new Date("2026-11-17T09:50:00.000Z")]) {
      const staleClock = await runGate(
        ["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", f.doctrineFile],
        {},
        { cwd: f.repo, now: () => badNow },
      );
      expect(staleClock.code).toBe(3);
      expect(staleClock.out).toContain("@baseline\tstale\tauth\n");
      expect(staleClock.out).not.toContain("@baseline\tfresh\tauth\n");
      expect(staleClock.out).toContain("@unlock\thuman\tmerge\n");
    }

    // `eris surface digest --since` exceeding JS Date span refuses cleanly with gate-usage instead of RangeError.
    let digErr = "";
    let digCode = 0;
    try {
      digCode = await surfaceHandler({}, { home, cwd: f.repo, now: () => new Date("2026-11-17T12:00:00.000Z") })(["digest", "--since", `${200_000_000}d`], {
        erisDir: REPO,
        env: { PATH: gh.path, HOME: home, GIT_CEILING_DIRECTORIES: sandbox },
        stdout: { write: () => true },
        stderr: { write: (s: string) => ((digErr += s), true) },
        format: "text" as const,
      });
    } catch (e) {
      if (e instanceof CliExit) digCode = e.code;
      else throw e;
    }
    expect(digCode).toBe(1);
    expect(digErr).toContain("slug: gate-usage");

    // Schema-level AuditTtl safe-integer millisecond bound: accepts max safe days/hours and rejects overflow at decode.
    const withTtl = (ttl: string) => `surfaces:\n  auth:\n    paths: ["src/auth/**"]\n    audit_ttl: ${ttl}\n`;
    const maxDays = Math.floor(Number.MAX_SAFE_INTEGER / 86_400_000);
    const maxHours = Math.floor(Number.MAX_SAFE_INTEGER / 3_600_000);
    for (const okTtl of ["1h", "30d", "720h", `${maxDays}d`, `${maxHours}h`]) {
      expect(validateSurfacesYaml(withTtl(okTtl)).ok, okTtl).toBe(true);
    }
    for (const badTtl of [`${maxDays + 1}d`, `${maxHours + 1}h`, "1000000000000000000d", `${"9".repeat(302)}d`, `${"9".repeat(305)}h`]) {
      expect(validateSurfacesYaml(withTtl(badTtl)).ok, badTtl).toBe(false);
    }
    const withBudget = (b: string) => `surfaces:\n  auth:\n    paths: ["src/auth/**"]\n    change_budget: ${b}\n`;
    expect(validateSurfacesYaml(withBudget(String(Number.MAX_SAFE_INTEGER))).ok).toBe(true);
    for (const badBudget of [String(Number.MAX_SAFE_INTEGER + 1), "1e308", "0", "-1"]) {
      expect(validateSurfacesYaml(withBudget(badBudget)).ok, badBudget).toBe(false);
    }

    // Overflowing audit_ttl in surfaces.yml now fails closed at schema decode (gate-surfaces-invalid) before reaching baseline evaluation.
    const fOverflow = makeRepoWithSurface("ttl-overflow");
    const hugeTtl = `${"9".repeat(302)}d`;
    git(fOverflow.repo, ["checkout", "main"]);
    writeFileSync(
      join(fOverflow.repo, ".claude", "surfaces.yml"),
      `surfaces:\n  auth:\n    paths: ["src/auth/**"]\n    ledger: ${LEDGER}\n    audit_ttl: ${hugeTtl}\n    change_budget: 2\n    one_way_unlock:\n      merge: [posture-check]\n`,
    );
    git(fOverflow.repo, ["add", ".claude/surfaces.yml"]);
    git(fOverflow.repo, ["commit", "-m", "huge ttl"]);
    const baseOverflow = git(fOverflow.repo, ["rev-parse", "HEAD"]);
    git(fOverflow.repo, ["checkout", "-b", "feat-overflow"]);
    writeFileSync(join(fOverflow.repo, "src/auth/login.ts"), "export const v = 9;\n");
    git(fOverflow.repo, ["add", "src/auth/login.ts"]);
    git(fOverflow.repo, ["commit", "-m", "touch auth overflow"]);
    const overflowRes = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", baseOverflow, "--doctrine", fOverflow.doctrineFile],
      {},
      { cwd: fOverflow.repo },
    );
    expect(overflowRes.code).toBe(3);
    expect(overflowRes.err).toContain("slug: gate-surfaces-invalid");
    expect(overflowRes.out).not.toContain("@baseline\tfresh\tauth\n");
  });

  // admits: boundary-io: parseRow accepts whitespace/invisible argv tokens and programmatic callers invoke hardRule directly; both CLI validation and hardRule must reject blank/invisible --effect-kind and --target and trim padded destructive kinds.
  it("refuses blank or invisible --effect-kind and --target at CLI validation and inside hardRule", async () => {
    const f = makeRepoWithSurface("blank-hard-rule");
    seedReceipt(LEDGER, "audit-surfaces", f.regArtifact);
    seedReceipt(ISSUE, "posture-check", f.loginArtifact);

    for (const blank of [" ", "   ", "\t\n", "\u200B", "\uFEFF"]) {
      const badEffect = await runGate(
        ["check", "--issue", ISSUE, "--unlock", "effect", "--base", f.baseSha, "--effect-kind", blank, "--doctrine", f.doctrineFile],
        {},
        { cwd: f.repo },
      );
      expect(badEffect.code, `cli effect ${JSON.stringify(blank)}`).toBe(1);
      expect(badEffect.err).toContain("slug: gate-usage");
      expect(badEffect.err).toContain("--effect-kind");

      const badDeploy = await runGate(
        ["check", "--issue", ISSUE, "--unlock", "deploy", "--base", f.baseSha, "--target", blank, "--doctrine", f.doctrineFile],
        {},
        { cwd: f.repo },
      );
      expect(badDeploy.code, `cli deploy ${JSON.stringify(blank)}`).toBe(1);
      expect(badDeploy.err).toContain("slug: gate-usage");
      expect(badDeploy.err).toContain("--target");

      expect(hardRule("effect", { effectKind: blank, origin: "acme/widgets" }), `hardRule effect ${JSON.stringify(blank)}`).toContain("(no --effect-kind)");
      expect(hardRule("deploy", { target: blank, origin: "acme/widgets" }), `hardRule deploy ${JSON.stringify(blank)}`).toContain("(no --target)");
    }

    // Embedded invisible/non-ASCII chars, Variation Selectors, Hangul fillers, homoglyphs, and punctuation-only effect kinds must refuse at CLI validation too.
    for (const badCliEffect of ["\u200bdrop", "---", "___", "db\uFE0Fpurge", "d\u3164rop", "dr\u043ep", "drop\u0301table", "destroy\u0000data"]) {
      const invEffect = await runGate(
        ["check", "--issue", ISSUE, "--unlock", "effect", "--base", f.baseSha, "--effect-kind", badCliEffect, "--doctrine", f.doctrineFile],
        {},
        { cwd: f.repo },
      );
      expect(invEffect.code, JSON.stringify(badCliEffect)).toBe(1);
      expect(invEffect.err, JSON.stringify(badCliEffect)).toContain("slug: gate-usage");
    }

    const invDeploy = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "deploy", "--base", f.baseSha, "--target", "\u200bacme/widgets", "--doctrine", f.doctrineFile],
      {},
      { cwd: f.repo },
    );
    expect(invDeploy.code).toBe(1);
    expect(invDeploy.err).toContain("slug: gate-usage");

    // Padded, mixed-case, alternate-delimiter, camelCase, acronym+PascalCase, punctuation-only, combining-mark, Variation Selector, Hangul/Braille filler, non-ASCII space, homoglyph, and invisible/control-char effectKinds must fail closed.
    for (const bad of [
      " table-drop ",
      "DROP-table",
      "drop_table",
      "db.truncate",
      "delete all",
      "wipeAll",
      "SQLDropTable",
      "DBDelete",
      "DROPTable",
      "---",
      "___",
      "\u200bdrop",
      "d\u200brop-table",
      "delete\ufeff",
      "d\u0301rop-table",
      "de\u0301lete",
      "d\u00e9lete",
      "w\u0300ipeAll",
      "db\u034Fpurge",
      "destroy\u0000data",
      "cache\u200Bwarm",
      "cache\u034Fwarm",
      "cache\nwarm",
      "\uFEFFcache-warm",
      "db\uFE0Fpurge",
      "drop\uFE00table",
      "drop\u{E0100}table",
      "d\u3164rop",
      "d\u115Frop",
      "d\u1160rop",
      "d\uFFA0rop",
      "d\u2800rop",
      "d\u200Arop",
      "d\u00A0rop",
      "drop\u0301table",
      "drop\u17B4table",
      "drop\u180Btable",
      "dr\u043ep",
    ]) {
      expect(hardRule("effect", { effectKind: bad, origin: "acme/widgets" }), JSON.stringify(bad)).not.toBeNull();
    }
    for (const badDeploy of ["\u200bacme/widgets", "acme/\u034Fwidgets", "acme/widgets\u0000", "\uFEFFacme/widgets"]) {
      expect(hardRule("deploy", { target: badDeploy, origin: "acme/widgets" }), JSON.stringify(badDeploy)).not.toBeNull();
    }
    expect(hardRule("effect", { effectKind: " cache-warm ", origin: "acme/widgets" })).toBeNull();
    expect(hardRule("deploy", { target: " acme/widgets ", origin: "acme/widgets" })).toBeNull();
  });

  // admits: integration: hardRule previously ran after the early not-needed return, so foreign-deploy and data-destroying-effect bypassed human sign-off whenever no surface, governance file, or linked door was crossed; control-flow order is invisible to static types.
  it("enforces hardRule before the early not-needed return on surface-free repos and diffs", async () => {
    const repo = realpathSync(mkdtempSync(join(sandbox, "surface-free-hard-")));
    git(repo, ["init", "-b", "main"]);
    git(repo, ["remote", "add", "origin", "https://github.com/acme/widgets.git"]);
    writeFileSync(join(repo, "README.md"), "base\n");
    git(repo, ["add", "README.md"]);
    git(repo, ["commit", "-m", "base"]);
    const baseSha = git(repo, ["rev-parse", "HEAD"]);
    git(repo, ["checkout", "-b", "feat"]);
    writeFileSync(join(repo, "README.md"), "changed\n");
    git(repo, ["add", "README.md"]);
    git(repo, ["commit", "-m", "docs edit"]);
    const headSha = git(repo, ["rev-parse", "HEAD"]);
    const readmeArt = { _tag: "git", repo: "acme/widgets", ref: "feat", commit: headSha, path: "README.md", sha256: sha256Hex("changed\n") };
    const doctrineFile = join(sandbox, "surface-free-doctrine.md");
    writeFileSync(doctrineFile, DOCTRINE_UNLOCK_ON);

    // Foreign deploy and data-destroying effects (including colon delimiter and camelCase) must fail closed as @unlock never.
    const foreign = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "deploy", "--base", baseSha, "--target", "other/service", "--doctrine", doctrineFile],
      {},
      { cwd: repo },
    );
    expect(foreign.code).toBe(3);
    expect(foreign.out).toContain("@unlock\tnever\tdeploy\n");
    expect(foreign.out).not.toContain("@unlock\tnot-needed");
    expect(foreign.err).toContain("slug: gate-unlock-human");
    expect(foreign.err).toContain("foreign-deploy");
    expect(foreign.err).not.toContain("does not set signoff.unlock: on");

    for (const kind of ["table-drop", "db:drop", "drop_table", "db.truncate", "wipeAll"]) {
      const destructive = await runGate(
        ["check", "--issue", ISSUE, "--unlock", "effect", "--base", baseSha, "--effect-kind", kind, "--doctrine", doctrineFile],
        {},
        { cwd: repo },
      );
      expect(destructive.code, kind).toBe(3);
      expect(destructive.out, kind).toContain("@unlock\tnever\teffect\n");
      expect(destructive.out, kind).not.toContain("@unlock\tnot-needed");
      expect(destructive.err, kind).toContain("data-destroying-effect");
    }

    // Same-owner deploy and safe effect on a surface-free diff still return @unlock not-needed.
    const safeDeploy = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "deploy", "--base", baseSha, "--target", "acme/widgets", "--doctrine", doctrineFile],
      {},
      { cwd: repo },
    );
    expect(safeDeploy.code).toBe(0);
    expect(safeDeploy.out).toContain("@unlock\tnot-needed\tdeploy\n");

    const safeEffect = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "effect", "--base", baseSha, "--effect-kind", "cache-warm", "--doctrine", doctrineFile],
      {},
      { cwd: repo },
    );
    expect(safeEffect.code).toBe(0);
    expect(safeEffect.out).toContain("@unlock\tnot-needed\teffect\n");

    // Human door-signoff carrying both door: and hard-rule: still overrides on a surface-free diff.
    const evText = "door: effect\nhard-rule: data-destroying-effect";
    seedReceipt(ISSUE, "door-signoff", readmeArt, {
      authorized: "Ada asked: run table drop",
      evidence: [{ kind: "text", content: evText, sha256: sha256Hex(evText) }],
    });
    const signed = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "effect", "--base", baseSha, "--effect-kind", "db:drop", "--doctrine", doctrineFile],
      {},
      { cwd: repo },
    );
    expect(signed.code).toBe(0);
    expect(signed.out).toContain("@hard-rule\toverridden\tdata-destroying-effect\n");
    expect(signed.out).toContain("@unlock\thuman-signed\teffect\n");

    // Surface-free deploy with no origin remote must still trigger foreign-deploy before not-needed.
    store = {};
    git(repo, ["remote", "remove", "origin"]);
    const noOriginDeploy = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "deploy", "--base", baseSha, "--target", "acme/widgets", "--doctrine", doctrineFile],
      {},
      { cwd: repo },
    );
    expect(noOriginDeploy.code).toBe(3);
    expect(noOriginDeploy.out).toContain("@unlock\tnever\tdeploy\n");
    expect(noOriginDeploy.err).toContain("foreign-deploy");

    // Repo WITH .claude/surfaces.yml whose diff touches no surface paths still enforces hardRule before not-needed.
    const regRepo = makeRepoWithSurface("reg-surface-free-hard");
    git(regRepo.repo, ["checkout", "-b", "docs-only", regRepo.baseSha]);
    writeFileSync(join(regRepo.repo, "README.md"), "docs only\n");
    git(regRepo.repo, ["add", "README.md"]);
    git(regRepo.repo, ["commit", "-m", "docs only"]);
    const regSurfaceFree = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "effect", "--base", regRepo.baseSha, "--effect-kind", "drop-table", "--doctrine", regRepo.doctrineFile],
      {},
      { cwd: regRepo.repo },
    );
    expect(regSurfaceFree.code).toBe(3);
    expect(regSurfaceFree.out).toContain("@unlock\tnever\teffect\n");
    expect(regSurfaceFree.err).toContain("data-destroying-effect");

    // Non-ASCII combining-mark effect kind is refused even earlier at CLI printable-ASCII validation (exit 1, gate-usage).
    const regNonAscii = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "effect", "--base", regRepo.baseSha, "--effect-kind", "d\u0301rop-table", "--doctrine", regRepo.doctrineFile],
      {},
      { cwd: regRepo.repo },
    );
    expect(regNonAscii.code).toBe(1);
    expect(regNonAscii.err).toContain("slug: gate-usage");
  });

  // admits: integration: --unlock --repo must verify the checkout has a matching hosted origin (failing closed on mismatch, absent origin, or invalid slug) instead of silently ignoring --repo or relaxing the no-origin guard.
  it("validates --repo against checkout origin on --unlock merge", async () => {
    /** When --unlock ignores --repo or accepts --repo on a checkout lacking origin, callers lose repo-binding guarantees — observed across matching origin, mismatched origin, no origin, and invalid slugs. */
    const repo = realpathSync(mkdtempSync(join(sandbox, "unlock-repo-flag-")));
    git(repo, ["init", "-b", "main"]);
    git(repo, ["remote", "add", "origin", "https://github.com/acme/widgets.git"]);
    writeFileSync(join(repo, "README.md"), "base\n");
    git(repo, ["add", "README.md"]);
    git(repo, ["commit", "-m", "base"]);
    const baseSha = git(repo, ["rev-parse", "HEAD"]);
    git(repo, ["update-ref", "refs/remotes/origin/main", baseSha]);
    git(repo, ["checkout", "-b", "feat"]);
    writeFileSync(join(repo, "README.md"), "changed\n");
    git(repo, ["add", "README.md"]);
    git(repo, ["commit", "-m", "docs edit"]);
    const doctrineFile = join(sandbox, "unlock-repo-doctrine.md");
    writeFileSync(doctrineFile, DOCTRINE_UNLOCK_ON);

    const okMatch = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", baseSha, "--repo", "Acme/Widgets", "--doctrine", doctrineFile],
      {},
      { cwd: repo },
    );
    expect(okMatch.code).toBe(0);
    expect(okMatch.out).toContain("@unlock\tnot-needed\tmerge\n");

    const wrongRepo = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", baseSha, "--repo", "other/repo", "--doctrine", doctrineFile],
      {},
      { cwd: repo },
    );
    expect(wrongRepo.code).toBe(3);
    expect(wrongRepo.err).toContain("slug: gate-unlock-unresolved");
    expect(wrongRepo.err).toContain("does not match checkout origin acme/widgets");

    const badSlug = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", baseSha, "--repo", "acme/..", "--doctrine", doctrineFile],
      {},
      { cwd: repo },
    );
    expect(badSlug.code).toBe(1);
    expect(badSlug.err).toContain("slug: gate-usage");

    git(repo, ["remote", "remove", "origin"]);
    const noOrigin = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", baseSha, "--repo", "acme/widgets", "--doctrine", doctrineFile],
      {},
      { cwd: repo },
    );
    expect(noOrigin.code).toBe(3);
    expect(noOrigin.err).toContain("slug: gate-unlock-unresolved");
    expect(noOrigin.err).toContain("no hosted origin");
  });

  // admits: integration: open surface ledgers AND work issue listings must fail closed (gate-contract-mismatch, exit 3) on listing.invalid !== 0 in checkUnlock, humanSignoff, and announceUnlocked (initial + re-read), while locked surface ledgers still report @lock locked.
  it("fails closed on open surface ledger and work-issue listing.invalid in checkUnlock, humanSignoff, and announceUnlocked while preserving locked-ledger behavior", async () => {
    /** When checkUnlock, humanSignoff, readLock, or announceUnlocked warns and ignores listing.invalid !== 0, a corrupted receipt, sign-off, surface-lock, or unlocked-* comment silently drops — observed across checkUnlock, humanSignoff, two-way merges, and announceUnlocked. */
    const f = makeRepoWithSurface("ledger-invalid-policy");
    seedReceipt(LEDGER, "audit-surfaces", f.regArtifact);
    seedReceipt(ISSUE, "posture-check", f.loginArtifact);

    // 1. Open surface ledger with invalid > 0 fails closed in checkUnlock (one-way merge, even with --announce; zero writes).
    invalidByIssue[LEDGER] = 1;
    const oneWay = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--announce", "--base", f.baseSha, "--doctrine", f.doctrineFile],
      {},
      { cwd: f.repo },
    );
    expect(oneWay.code).toBe(3);
    expect(oneWay.err).toContain("slug: gate-contract-mismatch");
    expect(oneWay.err).toContain(`${LEDGER}: 1 comment(s) carry a gate-receipt marker that does not decode`);
    expect((store[LEDGER] ?? []).filter((r) => r.payload.gate === "unlocked-merge")).toHaveLength(0);

    // 2. Two-way merge crossing a surface whose open ledger has invalid > 0 also fails closed.
    seedReceipt(ISSUE, "understand-scope", f.loginArtifact, { user_impact: "U1" });
    const twoWay = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", f.doctrineFile],
      {},
      { cwd: f.repo },
    );
    expect(twoWay.code).toBe(3);
    expect(twoWay.err).toContain("slug: gate-contract-mismatch");

    // 3. Locked surface ledger with invalid > 0 still preserves the explicit @lock locked signal (with WARN).
    seedReceipt(LEDGER, "surface-lock", f.regArtifact, {
      authorized: "Ada asked: lock auth",
      evidence: [{ kind: "text", content: "locked auth: incident", sha256: sha256Hex("locked auth: incident") }],
    });
    const lockedRes = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", f.doctrineFile],
      {},
      { cwd: f.repo },
    );
    expect(lockedRes.code).toBe(3);
    expect(lockedRes.out).toContain("@lock\tlocked\tauth\n");
    expect(lockedRes.err).toContain("WARN 1 comment(s)");
    expect(lockedRes.err).toContain("slug: gate-unlock-human");

    // 4. Work issue with invalid > 0 fails closed in checkUnlock (gate-contract-mismatch, exit 3; zero unlock announcements).
    store[LEDGER] = (store[LEDGER] ?? []).filter((r) => r.payload.gate !== "surface-lock");
    invalidByIssue[LEDGER] = 0;
    invalidByIssue[ISSUE] = 1;
    const workIssueInvalid = await runGate(
      ["check", "--issue", ISSUE, "--unlock", "merge", "--announce", "--base", f.baseSha, "--doctrine", f.doctrineFile],
      {},
      { cwd: f.repo },
    );
    expect(workIssueInvalid.code).toBe(3);
    expect(workIssueInvalid.err).toContain("slug: gate-contract-mismatch");
    expect(workIssueInvalid.err).toContain(`${ISSUE}: 1 comment(s) carry a gate-receipt marker that does not decode`);
    expect(workIssueInvalid.out).not.toContain("@unlock\tnot-needed");
    expect((store[LEDGER] ?? []).filter((r) => r.payload.gate === "unlocked-merge")).toHaveLength(0);

    // 5. announceUnlocked directly fails closed (gate-contract-mismatch) when open ledger has invalid > 0 initially OR flips to invalid > 0 during post-write re-read.
    invalidByIssue[ISSUE] = 0;
    invalidByIssue[LEDGER] = 2;
    const epRes = gatesEndpoint(`http://127.0.0.1:${server.port}`, LOGIN);
    if (!epRes.ok) throw new Error("ep");
    const g = liveGit({ PATH: gh.path, HOME: home, GIT_CEILING_DIRECTORIES: sandbox });
    const baseAnnounce = {
      ep: epRes.value,
      action: "merge" as const,
      issue: ISSUE,
      head: f.headSha,
      surfaces: [{ name: "auth", ledger: LEDGER, budget: 5, baselineAt: "2026-11-17T09:00:00.000Z" }],
      bar: [{ gate: "posture-check", id: "c1", receipt: undefined }],
      posture: "auto@0",
      registryFile: join(f.repo, ".claude", "surfaces.yml"),
      actor: "session:test",
      cwd: f.repo,
      top: f.repo,
      g,
      now: new Date("2026-11-17T12:00:00.000Z"),
      readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
      writeRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
      out: () => {},
      warn: () => {},
    };
    let initialErr = "";
    try {
      await announceUnlocked(baseAnnounce);
    } catch (e) {
      initialErr = e instanceof Error ? e.message : String(e);
    }
    expect(initialErr).toContain("comment(s) carry a gate-receipt marker that does not decode");
    expect((store[LEDGER] ?? []).filter((r) => r.payload.gate === "unlocked-merge")).toHaveLength(0);

    // Mid-flight corruption: ledger is clean on initial read, then flips to invalid=1 on the post-write re-read.
    invalidByIssue[LEDGER] = 0;
    let ledgerReads = 0;
    onReceiptRead = (iss) => {
      if (iss === LEDGER) {
        ledgerReads++;
        if (ledgerReads === 2) invalidByIssue[LEDGER] = 1;
      }
    };
    let midFlightErr = "";
    try {
      await announceUnlocked(baseAnnounce);
    } catch (e) {
      midFlightErr = e instanceof Error ? e.message : String(e);
    }
    expect(midFlightErr).toContain("comment(s) carry a gate-receipt marker that does not decode");

    // Work-issue invalid > 0 also fails closed inside direct announceUnlocked even when LEDGER is clean.
    onReceiptRead = undefined;
    invalidByIssue[LEDGER] = 0;
    invalidByIssue[ISSUE] = 1;
    let issueAnnounceErr = "";
    try {
      await announceUnlocked(baseAnnounce);
    } catch (e) {
      issueAnnounceErr = e instanceof Error ? e.message : String(e);
    }
    expect(issueAnnounceErr).toContain(`${ISSUE}: 1 comment(s) carry a gate-receipt marker that does not decode`);
    invalidByIssue[ISSUE] = 0;

    // Non-zero / non-integer invalid counts (negative, NaN) also fail closed in assertOpenLedgerIntegrity.
    for (const badInvalid of [-1, Number.NaN, 1.5]) {
      expect(() => assertOpenLedgerIntegrity(LEDGER, "auth", { receipts: [], invalid: badInvalid }, "unlock")).toThrow(
        /comment\(s\) carry a gate-receipt marker that does not decode/,
      );
    }
  });

  // admits: algorithmic: budgetSlotStatus must deterministically rank post-baseline spending receipts by store (createdAt ns, comment_id) order and fail closed on budget <= 0, unparseable timestamps, missing own rows, and duplicate (createdAt, comment_id) ties.
  it("ranks concurrent spending slots deterministically by store (createdAt ns, comment_id) order and fails closed on ties or invalid inputs", () => {
    /** When budgetSlotStatus misorders sub-millisecond timestamps, ties, or invalid rows, concurrent writers can both pass past change_budget — observed directly on budgetSlotStatus. */
    const baseAt = "2026-11-17T10:00:00.000Z";
    const mkSpend = (id: string, createdAt: string, gate = "unlocked-deploy") => ({
      id,
      createdAt,
      version: "v2" as const,
      payload: {
        schema: "gate-receipt@v2",
        gate,
        issue: LEDGER,
        verdict: "PASS",
        artifact: { _tag: "file", path: "/x", sha256: sha256Hex("x") },
        actor: "session:test",
        evidence: [],
        recorded_at: createdAt,
      },
    });
    const r1 = mkSpend("id-1", "2026-11-17T10:00:01.000001Z", "unlocked-merge");
    const rA = mkSpend("id-a", "2026-11-17T10:00:02.000100Z", "unlocked-deploy");
    const rB = mkSpend("id-b", "2026-11-17T10:00:02.000900Z", "unlocked-effect");
    expect(budgetSlotStatus(LEDGER, [rB, r1, rA], baseAt, 2, [rA])).toEqual({ spent: 3, withinBudget: true, rank: 2 });
    expect(budgetSlotStatus(LEDGER, [rB, r1, rA], baseAt, 2, [rB])).toEqual({ spent: 3, withinBudget: false, rank: 3 });

    // Exact nanosecond tie breaks deterministically by code-point comment_id ascending.
    const tA = mkSpend("00000000-0000-5000-8000-00000000000a", "2026-11-17T10:00:02.500000Z");
    const tB = mkSpend("00000000-0000-5000-8000-00000000000b", "2026-11-17T10:00:02.500000Z");
    expect(budgetSlotStatus(LEDGER, [r1, tB, tA], baseAt, 2, [tA])).toEqual({ spent: 3, withinBudget: true, rank: 2 });
    expect(budgetSlotStatus(LEDGER, [r1, tB, tA], baseAt, 2, [tB])).toEqual({ spent: 3, withinBudget: false, rank: 3 });

    // Duplicate (createdAt, comment_id) tie at the budget boundary fails closed for both rows.
    const dup1 = mkSpend("dup-id", "2026-11-17T10:00:02.000Z");
    const dup2 = mkSpend("dup-id", "2026-11-17T10:00:02.000Z");
    expect(budgetSlotStatus(LEDGER, [dup1, dup2], baseAt, 1, [dup1])).toEqual({ spent: 2, withinBudget: false, rank: 2 });
    expect(budgetSlotStatus(LEDGER, [dup1, dup2], baseAt, 1, [dup2])).toEqual({ spent: 2, withinBudget: false, rank: 2 });

    // Unparseable baseline, non-positive budget, empty own list, or unparseable competing timestamp all fail closed.
    expect(budgetSlotStatus(LEDGER, [r1], "not-a-timestamp", 2, [r1]).withinBudget).toBe(false);
    expect(budgetSlotStatus(LEDGER, [r1], baseAt, 0, [r1]).withinBudget).toBe(false);
    expect(budgetSlotStatus(LEDGER, [r1], baseAt, 2, []).withinBudget).toBe(false);
    const badTs = mkSpend("bad-ts", "2026-11-17T10:00:02");
    expect(budgetSlotStatus(LEDGER, [r1, badTs], baseAt, 1, [r1])).toEqual({ spent: 2, withinBudget: false, rank: 2 });
  });

  // admits: integration: concurrent --announce runs racing for the last budget slot must fail closed on the overshooting writer (including deploy/effect, exact timestamp ties, retries, and multi-surface aborts) while keeping the winning slot valid.
  it("fails closed on concurrent --announce budget overshoot by deterministic store order across deploy, retry, tie, and multi-surface runs", async () => {
    /** When two concurrent --announce runs overshoot change_budget, returning unlocked on both lets deploy/effect bypass change_budget — observed via concurrent loopback HTTP runs and follow-up checks. */
    const f = makeRepoWithSurface("concurrent-budget");
    const headA = f.headSha;
    // Create a second distinct committed head on another branch for the competing PR.
    git(f.repo, ["checkout", "-b", "feat-b", f.baseSha]);
    writeFileSync(join(f.repo, "src", "auth", "login.ts"), "export const v = 3;\n");
    git(f.repo, ["add", "src/auth/login.ts"]);
    git(f.repo, ["commit", "-m", "touch auth b"]);
    git(f.repo, ["update-ref", "refs/remotes/origin/feat-b", "HEAD"]);
    const headB = git(f.repo, ["rev-parse", "HEAD"]);
    const loginBArtifact = { _tag: "git", repo: "acme/widgets", ref: "feat-b", commit: headB, path: "src/auth/login.ts", sha256: sha256Hex(readFileSync(join(f.repo, "src", "auth", "login.ts"))) };
    git(f.repo, ["checkout", "feat"]);

    const ISSUE_A = "ABC-51";
    const ISSUE_B = "ABC-52";
    const priorHead = "1".repeat(40);
    const annText = (iss: string, sha: string) => `unlocked one-way: merge\nsurface: auth\nissue: ${iss} head: ${sha}`;
    const seedBudgetBase = () => {
      store = {};
      clock = 0;
      seedReceipt(LEDGER, "audit-surfaces", f.regArtifact);
      seedReceipt(LEDGER, "unlocked-merge", f.regArtifact, {
        evidence: [{ kind: "text", content: annText("ABC-1", priorHead), sha256: sha256Hex(annText("ABC-1", priorHead)) }],
      });
      seedReceipt(ISSUE_A, "posture-check", f.loginArtifact);
      seedReceipt(ISSUE_B, "posture-check", loginBArtifact);
    };

    // 1. Two concurrent `deploy --announce` writers race for slot 2 of 2 using a barrier on announceUnlocked's pre-write read.
    seedBudgetBase();
    const baselineAt = store[LEDGER]![0]!.created_at;
    const epRes = gatesEndpoint(`http://127.0.0.1:${server.port}`, LOGIN);
    if (!epRes.ok) throw new Error("ep");
    const g = liveGit({ PATH: gh.path, HOME: home, GIT_CEILING_DIRECTORIES: sandbox });

    let preReads = 0;
    let releasePre!: () => void;
    const preBarrier = new Promise<void>((r) => (releasePre = r));
    let postsSeen = 0;
    let releasePost!: () => void;
    const postBarrier = new Promise<void>((r) => (releasePost = r));
    const raceServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const url = new URL(req.url);
        if (req.method === "GET" && url.pathname === "/v1/gates/receipts") {
          const issue = url.searchParams.get("issue") ?? "";
          if (issue === LEDGER) {
            if (preReads < 2) {
              preReads++;
              if (preReads === 2) releasePre();
              await preBarrier;
            } else if (postsSeen < 2) {
              await postBarrier;
            }
          }
          const receipts = (store[issue] ?? []).map((r) => ({ comment_id: r.comment_id, created_at: r.created_at, marker_version: r.marker_version, payload: r.payload, source: "marker", record_sha256: null }));
          return Response.json({ issue, receipts, invalid: 0, contract_version: "gates-contract/v1" });
        }
        if (req.method === "POST" && url.pathname === "/v1/gates/receipts") {
          const body = JSON.parse(await req.text()) as { comment_id: string; issue: string; receipt: Record<string, unknown> };
          const row: StoredRow = { comment_id: body.comment_id, created_at: at(), marker_version: "v2", payload: body.receipt };
          (store[body.issue] ??= []).push(row);
          if (body.issue === LEDGER) {
            postsSeen++;
            if (postsSeen === 2) releasePost();
          }
          return Response.json(
            { comment_id: body.comment_id, issue: body.issue, gate: body.receipt.gate, created_at: row.created_at, record_sha256: sha256Hex(JSON.stringify(body.receipt)), contract_version: "gates-contract/v1" },
            { status: 201 },
          );
        }
        return Response.json({ status: 404, code: "not_found" }, { status: 404 });
      },
    });
    try {
      const raceEp = gatesEndpoint(`http://127.0.0.1:${raceServer.port}`, LOGIN);
      if (!raceEp.ok) throw new Error("raceEp");
      const warnsA: string[] = [];
      const warnsB: string[] = [];
      const callAnnounce = (issue: string, head: string, warns: string[]) =>
        announceUnlocked({
          ep: raceEp.value,
          action: "deploy",
          issue,
          head,
          surfaces: [{ name: "auth", ledger: LEDGER, budget: 2, baselineAt }],
          bar: [{ gate: "posture-check", id: "c1", receipt: undefined }],
          posture: "auto@test",
          registryFile: join(f.repo, ".claude", "surfaces.yml"),
          actor: "session:announcer",
          cwd: f.repo,
          top: f.repo,
          g,
          now: new Date("2026-11-17T12:00:00.000Z"),
          readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
          writeRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
          out: () => {},
          warn: (w) => warns.push(w),
        });
      const [resA, resB] = await Promise.all([callAnnounce(ISSUE_A, headA, warnsA), callAnnounce(ISSUE_B, headB, warnsB)]);
      const recorded = [resA, resB].filter((r) => r.kind === "recorded");
      const exhausted = [resA, resB].filter((r) => r.kind === "budget-exhausted");
      expect(recorded).toHaveLength(1);
      expect(exhausted).toHaveLength(1);
      const loser = exhausted[0]!;
      expect(loser).toEqual({
        kind: "budget-exhausted",
        surfaces: [{ name: "auth", ledger: LEDGER, spent: 3, budget: 2, rank: 3 }],
        partial: true,
      });
      const winnerIssue = resA.kind === "recorded" ? ISSUE_A : ISSUE_B;
      const loserIssue = resA.kind === "recorded" ? ISSUE_B : ISSUE_A;
      const winnerHead = resA.kind === "recorded" ? headA : headB;
      const loserHead = resA.kind === "recorded" ? headB : headA;
      // Winner wrote its issue-level unlocked-deploy receipt; loser aborted before writing its issue receipt.
      expect((store[winnerIssue] ?? []).filter((r) => r.payload.gate === "unlocked-deploy")).toHaveLength(1);
      expect((store[loserIssue] ?? []).filter((r) => r.payload.gate === "unlocked-deploy")).toHaveLength(0);

      // 2. Retrying announceUnlocked for the overshooting loser STILL fails closed (never turns into `already -> recorded`), with zero extra writes.
      const loserRetry = await announceUnlocked({
        ep: epRes.value,
        action: "deploy",
        issue: loserIssue,
        head: loserHead,
        surfaces: [{ name: "auth", ledger: LEDGER, budget: 2, baselineAt }],
        bar: [{ gate: "posture-check", id: "c1", receipt: undefined }],
        posture: "auto@test",
        registryFile: join(f.repo, ".claude", "surfaces.yml"),
        actor: "session:announcer",
        cwd: f.repo,
        top: f.repo,
        g,
        now: new Date("2026-11-17T12:00:00.000Z"),
        readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
        writeRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
        out: () => {},
        warn: () => {},
      });
      expect(loserRetry).toEqual({
        kind: "budget-exhausted",
        surfaces: [{ name: "auth", ledger: LEDGER, spent: 3, budget: 2, rank: 3 }],
      });
      expect((store[loserIssue] ?? []).filter((r) => r.payload.gate === "unlocked-deploy")).toHaveLength(0);

      // 3. Full CLI checkUnlock honors the same deterministic ranking: winner passes both without and with --announce; loser fails closed with exit 3 until human-signed.
      const winnerBranch = winnerIssue === ISSUE_A ? "feat" : "feat-b";
      const loserBranch = loserIssue === ISSUE_A ? "feat" : "feat-b";
      const loserArtifact = loserIssue === ISSUE_A ? f.loginArtifact : loginBArtifact;
      git(f.repo, ["checkout", winnerBranch]);
      const winCheck = await runGate(
        ["check", "--issue", winnerIssue, "--unlock", "deploy", "--base", f.baseSha, "--target", "acme/widgets", "--doctrine", f.doctrineFile],
        {},
        { cwd: f.repo },
      );
      expect(winCheck.code).toBe(0);
      expect(winCheck.out).toContain("@unlock\tunlocked\tdeploy\n");

      git(f.repo, ["checkout", loserBranch]);
      const loseCheck = await runGate(
        ["check", "--issue", loserIssue, "--unlock", "deploy", "--base", f.baseSha, "--target", "acme/widgets", "--announce", "--doctrine", f.doctrineFile],
        {},
        { cwd: f.repo },
      );
      expect(loseCheck.code).toBe(3);
      expect(loseCheck.out).toContain("@unlock\thuman\tdeploy\n");
      expect(loseCheck.err).toContain("ranked #3 by store order");

      // Human door-signoff still unlocks the overshooting loser cleanly.
      seedReceipt(loserIssue, "door-signoff", loserArtifact, {
        authorized: "Ada asked: deploy despite budget",
        evidence: [{ kind: "text", content: "door: deploy", sha256: sha256Hex("door: deploy") }],
      });
      const signedLoser = await runGate(
        ["check", "--issue", loserIssue, "--unlock", "deploy", "--base", f.baseSha, "--target", "acme/widgets", "--doctrine", f.doctrineFile],
        {},
        { cwd: f.repo },
      );
      expect(signedLoser.code).toBe(0);
      expect(signedLoser.out).toContain("@unlock\thuman-signed\tdeploy\n");
      expect(winnerHead).not.toBe(loserHead);
    } finally {
      raceServer.stop(true);
    }

    // 4. End-to-end CLI `--announce` overshoot during post-write re-read fails closed with exit 3 and writes no issue receipt.
    seedBudgetBase();
    git(f.repo, ["checkout", "feat"]);
    let cliReads = 0;
    onReceiptRead = (iss) => {
      if (iss === LEDGER) {
        cliReads++;
        // 1: checkUnlock read (1/2); 2: announceUnlocked pre-write read (1/2); 3: announceUnlocked post-write re-read -> inject earlier concurrent winner.
        if (cliReads === 3) {
          const earlierTs = "2026-11-17T10:00:01.500Z";
          const txt = `unlocked one-way: effect\nsurface: auth\nissue: ${ISSUE_B} head: ${headB}`;
          store[LEDGER]!.push({
            comment_id: commentIdFor(`${LEDGER}|effect|${headB}|${store[LEDGER]![0]!.created_at}`),
            created_at: earlierTs,
            marker_version: "v2",
            payload: {
              schema: "gate-receipt@v2",
              gate: "unlocked-effect",
              issue: LEDGER,
              verdict: "PASS",
              artifact: f.regArtifact,
              actor: "session:other",
              evidence: [{ kind: "text", content: txt, sha256: sha256Hex(txt) }],
              recorded_at: earlierTs,
            },
          });
        }
      }
    };
    const cliOvershoot = await runGate(
      ["check", "--issue", ISSUE_A, "--unlock", "effect", "--base", f.baseSha, "--effect-kind", "cache-warm", "--announce", "--doctrine", f.doctrineFile],
      {},
      { cwd: f.repo },
    );
    onReceiptRead = undefined;
    expect(cliOvershoot.code).toBe(3);
    expect(cliOvershoot.out).toContain("@unlock\thuman\teffect\n");
    expect(cliOvershoot.err).toContain("change budget exhausted while the announcement was being recorded (3 of 2 unlocked actions since the baseline on ABC-99, ranked #3 by store order)");
    expect((store[ISSUE_A] ?? []).filter((r) => r.payload.gate === "unlocked-effect")).toHaveLength(0);

    // 5. Post-write read-lag (missing own announcement even when spent < budget) fails closed without writing input.issue; unparseable baselineAt or non-integer budget fails closed before any write.
    seedBudgetBase();
    const lagBaseline = store[LEDGER]![0]!.created_at;
    const lagServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const url = new URL(req.url);
        if (req.method === "GET" && url.pathname === "/v1/gates/receipts") {
          const issue = url.searchParams.get("issue") ?? "";
          // Always return the pre-write lagging snapshot (1/2 spent, never showing the newly written row).
          const receipts = (store[issue] ?? []).slice(0, 2).map((r) => ({ comment_id: r.comment_id, created_at: r.created_at, marker_version: r.marker_version, payload: r.payload, source: "marker", record_sha256: null }));
          return Response.json({ issue, receipts, invalid: 0, contract_version: "gates-contract/v1" });
        }
        if (req.method === "POST" && url.pathname === "/v1/gates/receipts") {
          const body = JSON.parse(await req.text()) as { comment_id: string; issue: string; receipt: Record<string, unknown> };
          const row: StoredRow = { comment_id: body.comment_id, created_at: at(), marker_version: "v2", payload: body.receipt };
          (store[body.issue] ??= []).push(row);
          return Response.json(
            { comment_id: body.comment_id, issue: body.issue, gate: body.receipt.gate, created_at: row.created_at, record_sha256: sha256Hex(JSON.stringify(body.receipt)), contract_version: "gates-contract/v1" },
            { status: 201 },
          );
        }
        return Response.json({ status: 404, code: "not_found" }, { status: 404 });
      },
    });
    try {
      const lagEp = gatesEndpoint(`http://127.0.0.1:${lagServer.port}`, LOGIN);
      if (!lagEp.ok) throw new Error("lagEp");
      const lagRes = await announceUnlocked({
        ep: lagEp.value,
        action: "deploy",
        issue: ISSUE_A,
        head: headA,
        surfaces: [{ name: "auth", ledger: LEDGER, budget: 2, baselineAt: lagBaseline }],
        bar: [{ gate: "posture-check", id: "c1", receipt: undefined }],
        posture: "auto@test",
        registryFile: join(f.repo, ".claude", "surfaces.yml"),
        actor: "session:announcer",
        cwd: f.repo,
        top: f.repo,
        g,
        now: new Date("2026-11-17T12:00:00.000Z"),
        readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
        writeRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
        out: () => {},
        warn: () => {},
      });
      expect(lagRes).toEqual({
        kind: "budget-exhausted",
        surfaces: [{ name: "auth", ledger: LEDGER, spent: 1, budget: 2 }],
        partial: true,
      });
      expect((store[ISSUE_A] ?? []).filter((r) => r.payload.gate === "unlocked-deploy")).toHaveLength(0);
    } finally {
      lagServer.stop(true);
    }

    // Invalid baselineAt or non-integer budget fails closed pre-write with zero ledger writes.
    store = {};
    clock = 0;
    seedReceipt(LEDGER, "audit-surfaces", f.regArtifact);
    const badBaseRes = await announceUnlocked({
      ep: epRes.value,
      action: "deploy",
      issue: ISSUE_A,
      head: headA,
      surfaces: [{ name: "auth", ledger: LEDGER, budget: 2, baselineAt: "not-a-timestamp" }],
      bar: [],
      posture: "auto@test",
      registryFile: join(f.repo, ".claude", "surfaces.yml"),
      actor: "session:announcer",
      cwd: f.repo,
      top: f.repo,
      g,
      now: new Date("2026-11-17T12:00:00.000Z"),
      readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
      writeRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
      out: () => {},
      warn: () => {},
    });
    expect(badBaseRes.kind).toBe("budget-exhausted");
    expect((store[LEDGER] ?? []).filter((r) => r.payload.gate === "unlocked-deploy")).toHaveLength(0);

    const floatBudgetRes = await announceUnlocked({
      ep: epRes.value,
      action: "deploy",
      issue: ISSUE_A,
      head: headA,
      surfaces: [{ name: "auth", ledger: LEDGER, budget: 1.5, baselineAt: store[LEDGER]![0]!.created_at }],
      bar: [],
      posture: "auto@test",
      registryFile: join(f.repo, ".claude", "surfaces.yml"),
      actor: "session:announcer",
      cwd: f.repo,
      top: f.repo,
      g,
      now: new Date("2026-11-17T12:00:00.000Z"),
      readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
      writeRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
      out: () => {},
      warn: () => {},
    });
    expect(floatBudgetRes.kind).toBe("budget-exhausted");
    expect((store[LEDGER] ?? []).filter((r) => r.payload.gate === "unlocked-deploy")).toHaveLength(0);
  });

  // admits: boundary-io: CRLF (\r\n) and bare CR (\r) line endings in door-signoff evidence must match door: and hard-rule: lines identically to check.ts & Gates (and bare CR in define-future must not hide door: one-way), while whitespace-padded, substring, and non-text spoof lines fail closed — observed via runGate, mergeDoor, and the real ERIS / ERIS_BIN CLI binary.
  it("splits door-signoff and define-future evidence lines on CRLF and bare CR across unlock and the compiled CLI binary while rejecting spoofed lines", async () => {
    /** When unlock.ts carriesLine splits on '\\n' only, CRLF/CR door-signoff evidence for door: and hard-rule: fails with wrong-action or missing hard-rule, and bare CR in define-future hides door: one-way — observed through runGate, mergeDoor, and the real ERIS / ERIS_BIN subprocess. */
    const f = makeRepoWithSurface("crlf-carries-line");
    seedReceipt(LEDGER, "audit-surfaces", f.regArtifact);
    seedReceipt(ISSUE, "posture-check", f.loginArtifact);

    const runErisCli = async (args: string[], cwd: string) => {
      const head = git(cwd, ["rev-parse", "HEAD"]);
      gh.list([[1, head, [head]]]);
      const proc = Bun.spawn([ERIS, ...args], {
        cwd,
        env: {
          PATH: gh.path,
          HOME: home,
          GIT_CEILING_DIRECTORIES: sandbox,
          NO_COLOR: "1",
          ...oracleEnv(),
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      return { code, out, err };
    };

    // 0. Direct carriesLine unit checks across LF, CRLF, bare CR, and spoofed/non-text inputs.
    const mkTextReceipt = (content: string, kind: "text" | "log" = "text") =>
      ({
        schema: "gate-receipt@v2" as const,
        gate: "door-signoff",
        issue: ISSUE,
        verdict: "PASS" as const,
        artifact: f.loginArtifact as unknown as Parameters<typeof carriesLine>[0]["artifact"],
        actor: "ada@example.com",
        evidence: [{ kind, content, sha256: sha256Hex(content) }],
        recorded_at: "2026-11-17T10:00:00.000Z",
      }) as Parameters<typeof carriesLine>[0];
    expect(carriesLine(mkTextReceipt("door: merge"), "door: merge")).toBe(true);
    expect(carriesLine(mkTextReceipt("note\r\ndoor: merge\r\n"), "door: merge")).toBe(true);
    expect(carriesLine(mkTextReceipt("note\rdoor: merge\r"), "door: merge")).toBe(true);
    expect(carriesLine(mkTextReceipt("door: merge\r\nhard-rule: foreign-deploy"), "hard-rule: foreign-deploy")).toBe(true);
    expect(carriesLine(mkTextReceipt(" door: merge\r\n"), "door: merge")).toBe(false);
    expect(carriesLine(mkTextReceipt("door: merge \r\n"), "door: merge")).toBe(false);
    expect(carriesLine(mkTextReceipt("door: merge-extra\r\n"), "door: merge")).toBe(false);
    expect(carriesLine(mkTextReceipt("door: merge\r\n", "log"), "door: merge")).toBe(false);
    for (const badContent of [null, 123, undefined, { line: "door: merge" }]) {
      const malformed = {
        ...mkTextReceipt("placeholder"),
        evidence: [{ kind: "text", content: badContent, sha256: sha256Hex("placeholder") }],
      } as unknown as Parameters<typeof carriesLine>[0];
      expect(carriesLine(malformed, "door: merge")).toBe(false);
    }

    // 1. CRLF and bare-CR door-signoff evidence (both door: effect and hard-rule: data-destroying-effect) pass in runGate AND the compiled binary.
    for (const [label, evText] of [
      ["CRLF", "note\r\ndoor: effect\r\nhard-rule: data-destroying-effect\r\n"],
      ["bare CR", "note\rdoor: effect\rhard-rule: data-destroying-effect"],
      ["mixed CR/CRLF", "door: effect\r\nhard-rule: data-destroying-effect\rtrailer"],
    ] as const) {
      store[ISSUE] = [];
      seedReceipt(ISSUE, "posture-check", f.loginArtifact);
      seedReceipt(ISSUE, "door-signoff", f.loginArtifact, {
        authorized: "Ada asked: run drop",
        evidence: [{ kind: "text", content: evText, sha256: sha256Hex(evText) }],
      });
      const inProc = await runGate(
        ["check", "--issue", ISSUE, "--unlock", "effect", "--base", f.baseSha, "--effect-kind", "table-drop", "--doctrine", f.doctrineFile],
        {},
        { cwd: f.repo },
      );
      expect({ label, code: inProc.code }, label).toEqual({ label, code: 0 });
      expect(inProc.out, label).toContain("@hard-rule\toverridden\tdata-destroying-effect\n");
      expect(inProc.out, label).toContain("@unlock\thuman-signed\teffect\n");

      const bin = await runErisCli(
        ["gate", "check", "--issue", ISSUE, "--unlock", "effect", "--base", f.baseSha, "--effect-kind", "table-drop", "--doctrine", f.doctrineFile],
        f.repo,
      );
      expect({ label, code: bin.code }, `${label} binary`).toEqual({ label, code: 0 });
      expect(bin.out, `${label} binary`).toContain("@hard-rule\toverridden\tdata-destroying-effect\n");
      expect(bin.out, `${label} binary`).toContain("@unlock\thuman-signed\teffect\n");
    }

    // 2. Spoofing / non-exact lines and non-text evidence must fail closed even with CRLF/CR.
    for (const [label, evidence, expectedErr] of [
      [
        "leading space on door",
        [{ kind: "text", content: " door: effect\r\nhard-rule: data-destroying-effect", sha256: sha256Hex(" door: effect\r\nhard-rule: data-destroying-effect") }],
        "no 'door: effect' evidence line",
      ],
      [
        "trailing space on hard-rule",
        [{ kind: "text", content: "door: effect\r\nhard-rule: data-destroying-effect \r\n", sha256: sha256Hex("door: effect\r\nhard-rule: data-destroying-effect \r\n") }],
        "no 'hard-rule: data-destroying-effect' evidence line",
      ],
      [
        "substring suffix on door",
        [{ kind: "text", content: "door: effect-extra\r\nhard-rule: data-destroying-effect", sha256: sha256Hex("door: effect-extra\r\nhard-rule: data-destroying-effect") }],
        "no 'door: effect' evidence line",
      ],
      [
        "non-text log evidence",
        [{ kind: "log", content: "door: effect\r\nhard-rule: data-destroying-effect", sha256: sha256Hex("door: effect\r\nhard-rule: data-destroying-effect") }],
        "no 'door: effect' evidence line",
      ],
    ] as const) {
      store[ISSUE] = [];
      seedReceipt(ISSUE, "posture-check", f.loginArtifact);
      seedReceipt(ISSUE, "door-signoff", f.loginArtifact, {
        authorized: "Ada asked: run drop",
        evidence,
      });
      const spoofed = await runErisCli(
        ["gate", "check", "--issue", ISSUE, "--unlock", "effect", "--base", f.baseSha, "--effect-kind", "table-drop", "--doctrine", f.doctrineFile],
        f.repo,
      );
      expect({ label, code: spoofed.code }, label).toEqual({ label, code: 3 });
      expect(spoofed.out, label).toContain("@unlock\tnever\teffect\n");
      expect(spoofed.err, label).toContain(expectedErr);
    }

    // 3. Bare CR in define-future evidence must not smuggle a one-way door past mergeDoor.
    const crOneWay = "summary: two-way\rdoor: one-way (+0 -1 ~0)";
    const dfReceipt = {
      schema: "gate-receipt@v2" as const,
      gate: "define-future",
      issue: ISSUE,
      verdict: "PASS" as const,
      artifact: f.loginArtifact as unknown as Parameters<typeof mergeDoor>[0]["classed"][number]["artifact"],
      actor: "ada@example.com",
      evidence: [{ kind: "text" as const, content: crOneWay, sha256: sha256Hex(crOneWay) }],
      recorded_at: "2026-11-17T10:00:00.000Z",
      user_impact: "U1" as const,
    };
    expect(
      mergeDoor({
        defineFuture: { receipt: dfReceipt, status: "pass" },
        classed: [dfReceipt],
        policy: { signoff: { "one-way": "human", "two-way": "self" } },
        posture: "auto",
        crossings: ["auth"],
      }),
    ).toEqual({ door: "one-way", source: "define-future" });
  });

  // admits: boundary-io: exercises the real ERIS / compiled ERIS_BIN binary oracle over loopback HTTP for `eris gate check --unlock merge` when understand-scope carries a held one-way-door trigger with empty define-future and U1.
  it("raises @door to one-way in the compiled binary when understand-scope carries a held one-way-door trigger with empty define-future and U1", async () => {
    /** When the compiled ERIS_BIN binary ignores understand-scope triggers on --unlock merge, a one-way change with empty define-future and U1 exits 0 with @door two-way and @unlock not-needed — observed via the real ERIS / ERIS_BIN subprocess over loopback HTTP. */
    const f = makeRepoWithSurface("scope-one-way-trigger-oracle");
    const runErisCli = async (args: string[], cwd: string) => {
      const head = git(cwd, ["rev-parse", "HEAD"]);
      gh.list([[1, head, [head]]]);
      const proc = Bun.spawn([ERIS, ...args], {
        cwd,
        env: {
          PATH: gh.path,
          HOME: home,
          GIT_CEILING_DIRECTORIES: sandbox,
          NO_COLOR: "1",
          ...oracleEnv(),
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      return { code, out, err };
    };
    const textEv = (content: string) => ({ kind: "text", content, sha256: sha256Hex(content) });
    const unlockArgs = ["gate", "check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", f.doctrineFile];

    // 1. Inline `trigger: one-way-door` + empty define-future + U1 -> exit 3, @door one-way, never @door two-way or @unlock not-needed.
    store[ISSUE] = [];
    seedReceipt(ISSUE, "understand-scope", f.loginArtifact, {
      user_impact: "U1",
      evidence: [textEv("profile: deep"), textEv("trigger: one-way-door")],
    });
    seedReceipt(ISSUE, "define-future", f.loginArtifact, {
      user_impact: "U1",
      evidence: [textEv("empty target delta: none")],
    });
    const triggered = await runErisCli(unlockArgs, f.repo);
    expect(triggered.code).toBe(3);
    expect(triggered.out).toContain("@door\tone-way\tunderstand-scope (one-way-door)\n");
    expect(triggered.out).not.toContain("@door\ttwo-way");
    expect(triggered.out).not.toContain("@unlock\tnot-needed");
    expect(triggered.out).toContain("@unlock\thuman\tmerge\n");

    // 2. Artifact-only `- trigger: one-way-door` (empty inline evidence) + empty define-future + U1 -> exit 3, @door one-way.
    const scopeNote = "# Scope\n\n- profile: deep\n- trigger: one-way-door\n";
    writeFileSync(join(f.repo, "scope.md"), scopeNote);
    git(f.repo, ["add", "scope.md"]);
    git(f.repo, ["commit", "-m", "add scope note"]);
    const head2 = git(f.repo, ["rev-parse", "HEAD"]);
    const scopeArt = { _tag: "git", repo: "acme/widgets", ref: "feat", commit: head2, path: "scope.md", sha256: sha256Hex(scopeNote) };
    const loginArt2 = { ...f.loginArtifact, commit: head2 };
    store[ISSUE] = [];
    seedReceipt(ISSUE, "understand-scope", scopeArt, { user_impact: "U1", evidence: [] });
    seedReceipt(ISSUE, "define-future", loginArt2, { user_impact: "U1", evidence: [textEv("empty target delta: none")] });
    const artTriggered = await runErisCli(unlockArgs, f.repo);
    expect(artTriggered.code).toBe(3);
    expect(artTriggered.out).toContain("@door\tone-way\tunderstand-scope (one-way-door)\n");
    expect(artTriggered.out).not.toContain("@unlock\tnot-needed");

    // 3. Tampered inline digest on understand-scope fails closed to one-way (bad-digest).
    store[ISSUE] = [];
    seedReceipt(ISSUE, "understand-scope", loginArt2, {
      user_impact: "U1",
      evidence: [{ kind: "text", content: "trigger: none", sha256: sha256Hex("trigger: one-way-door") }],
    });
    seedReceipt(ISSUE, "define-future", loginArt2, { user_impact: "U1", evidence: [textEv("door: two-way (+0 -0 ~0)")] });
    const tampered = await runErisCli(unlockArgs, f.repo);
    expect(tampered.code).toBe(3);
    expect(tampered.out).toContain("@door\tone-way\tunderstand-scope bad-digest\n");
    expect(tampered.out).not.toContain("@unlock\tnot-needed");

    // 4. Hardened trigger forms (colons before comma, U+2028) raise @door to one-way in the compiled binary.
    store[ISSUE] = [];
    seedReceipt(ISSUE, "understand-scope", loginArt2, {
      user_impact: "U1",
      evidence: [textEv("notes: ok\u2028> - trigger: U2:auth, one-way-door")],
    });
    seedReceipt(ISSUE, "define-future", loginArt2, { user_impact: "U1", evidence: [textEv("empty target delta: none")] });
    const hardened = await runErisCli(unlockArgs, f.repo);
    expect(hardened.code).toBe(3);
    expect(hardened.out).toContain("@door\tone-way\tunderstand-scope (one-way-door)\n");
    expect(hardened.out).not.toContain("@unlock\tnot-needed");

    // 5. Positive control: file-backed `understand-scope` recorded via `eris gate record` under `.git/eris/scope.md` carries `recorded-at:` and stays two-way / not-needed with head-bound U1.
    store[ISSUE] = [];
    const scopeFile = join(f.repo, ".git", "eris", "scope.md");
    mkdirSync(join(f.repo, ".git", "eris"), { recursive: true });
    writeFileSync(scopeFile, "# Scope\n\n- profile: spine\n- trigger: none\n");
    const recScope = await runErisCli(
      ["gate", "record", "understand-scope", "--issue", ISSUE, "--verdict", "PASS", "--artifact", scopeFile, "--evidence", "profile: spine", "--evidence", "trigger: none", "--actor", "op@example.com"],
      f.repo,
    );
    expect(recScope.code).toBe(0);
    seedReceipt(ISSUE, "define-future", loginArt2, { user_impact: "U1", evidence: [textEv("empty target delta: none")] });
    const control = await runErisCli(unlockArgs, f.repo);
    expect(control.code).toBe(0);
    expect(control.out).toContain("@door\ttwo-way\t");
    expect(control.out).toContain("@unlock\tnot-needed\tmerge\n");
  });

  // admits: integration: file-backed understand-scope receipts carrying --impact U1 and recorded-at: provenance (gate_notes: git-dir repos) were rejected as user-impact stale-head by boundToHead, while missing/malformed/out-of-range/wrong-repo/detached/off-branch/drifted receipts must fail closed and earlier U2 must remain monotonic.
  it("accepts verified recorded-at PR provenance for user_impact on file-backed understand-scope receipts and fails closed otherwise", async () => {
    /** When classedOf in plugins/gate/unlock.ts checks file-backed understand-scope receipts with boundToHead instead of understandScopeBound, a valid gate_notes: git-dir understand-scope --impact U1 fails with 'user-impact: stale-head (understand-scope (the receipt names no commit (a file artifact)))'; when provenance or byte verification is bypassed, invalid receipts leak to @unlock not-needed — observed on gate check --unlock merge output and exit code. */
    const f = makeRepoWithSurface("scope-user-impact-recorded-at");
    const runErisCli = async (args: string[], cwd: string) => {
      const head = git(cwd, ["rev-parse", "HEAD"]);
      gh.list([[1, head, [head]]]);
      const proc = Bun.spawn([ERIS, ...args], {
        cwd,
        env: {
          PATH: gh.path,
          HOME: home,
          GIT_CEILING_DIRECTORIES: sandbox,
          NO_COLOR: "1",
          ...oracleEnv(),
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      return { code, out, err };
    };
    const textEv = (content: string) => ({ kind: "text", content, sha256: sha256Hex(content) });
    const unlockArgs = ["gate", "check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", f.doctrineFile];

    // Commit a second change on the same PR branch so `earlierPrSha` lies strictly in fork..head.
    const earlierPrSha = f.headSha;
    writeFileSync(join(f.repo, "src", "auth", "login.ts"), "export const v = 3;\n");
    git(f.repo, ["add", "src/auth/login.ts"]);
    git(f.repo, ["commit", "-m", "second pr change"]);
    git(f.repo, ["update-ref", "refs/remotes/origin/feat", "HEAD"]);
    const headSha = git(f.repo, ["rev-parse", "HEAD"]);
    const dfArt = { ...f.loginArtifact, commit: headSha, sha256: sha256Hex("export const v = 3;\n") };

    // Create a commit on an unrelated side branch (outside fork..head).
    git(f.repo, ["checkout", "-q", "-b", "side-impact", f.baseSha]);
    writeFileSync(join(f.repo, "side.txt"), "side\n");
    git(f.repo, ["add", "side.txt"]);
    git(f.repo, ["commit", "-q", "-m", "side commit"]);
    const sideSha = git(f.repo, ["rev-parse", "HEAD"]);
    git(f.repo, ["checkout", "-q", "feat"]);

    const scopeFile = join(f.repo, ".git", "eris", "scope-impact.md");
    mkdirSync(join(f.repo, ".git", "eris"), { recursive: true });
    const scopeBody = "# Scope\n\n- profile: spine\n- trigger: none\n- impact: U1\n";
    writeFileSync(scopeFile, scopeBody);
    const scopeFileArt = { _tag: "file" as const, path: realpathSync(scopeFile), sha256: sha256Hex(scopeBody) };

    // 1. Positive control: file-backed `understand-scope --impact U1` recorded via `eris gate record` at HEAD,
    // with NO other receipt carrying `user_impact`.
    store[ISSUE] = [];
    const recScope = await runErisCli(
      [
        "gate",
        "record",
        "understand-scope",
        "--issue",
        ISSUE,
        "--verdict",
        "PASS",
        "--artifact",
        scopeFile,
        "--impact",
        "U1",
        "--evidence",
        "profile: spine",
        "--evidence",
        "trigger: none",
        "--actor",
        "op@example.com",
      ],
      f.repo,
    );
    expect(recScope.code).toBe(0);
    seedReceipt(ISSUE, "define-future", dfArt, { evidence: [textEv("empty target delta: none")] });
    const atHeadOk = await runErisCli(unlockArgs, f.repo);
    expect(atHeadOk.code).toBe(0);
    expect(atHeadOk.out).toContain("@door\ttwo-way\t");
    expect(atHeadOk.out).toContain("@unlock\tnot-needed\tmerge\n");

    // 2. Positive control: earlier PR commit strictly in fork..head with matching branch provenance.
    store[ISSUE] = [];
    seedReceipt(ISSUE, "understand-scope", scopeFileArt, {
      user_impact: "U1",
      evidence: [textEv("trigger: none"), textEv(`recorded-at: repo=acme/widgets head=${earlierPrSha} branch=feat`)],
    });
    seedReceipt(ISSUE, "define-future", dfArt, { evidence: [textEv("empty target delta: none")] });
    const earlierOk = await runErisCli(unlockArgs, f.repo);
    expect(earlierOk.code).toBe(0);
    expect(earlierOk.out).toContain("@door\ttwo-way\t");
    expect(earlierOk.out).toContain("@unlock\tnot-needed\tmerge\n");

    // 3. Fail-closed controls: every invalid provenance or drifted artifact case fails with user-impact: stale-head.
    const failCases: Array<{ name: string; evidence: Array<{ kind: string; content: string; sha256: string }>; expectErr: string }> = [
      {
        name: "missing recorded-at",
        evidence: [textEv("trigger: none")],
        expectErr: "no recorded-at PR provenance",
      },
      {
        name: "malformed commit sha",
        evidence: [textEv("trigger: none"), textEv("recorded-at: repo=acme/widgets head=not-a-sha branch=feat")],
        expectErr: "no recorded-at PR provenance",
      },
      {
        name: "base commit outside PR range",
        evidence: [textEv("trigger: none"), textEv(`recorded-at: repo=acme/widgets head=${f.baseSha} branch=feat`)],
        expectErr: "already on the base",
      },
      {
        name: "off-branch commit outside PR range",
        evidence: [textEv("trigger: none"), textEv(`recorded-at: repo=acme/widgets head=${sideSha} branch=side-impact`)],
        expectErr: "not an ancestor of the head",
      },
      {
        name: "wrong repo",
        evidence: [textEv("trigger: none"), textEv(`recorded-at: repo=other/repo head=${headSha} branch=feat`)],
        expectErr: "recorded on repo other/repo, not acme/widgets",
      },
      {
        name: "earlier PR commit with no branch provenance",
        evidence: [textEv("trigger: none"), textEv(`recorded-at: repo=acme/widgets head=${earlierPrSha}`)],
        expectErr: "no branch provenance",
      },
      {
        name: "earlier PR commit on mismatched branch",
        evidence: [textEv("trigger: none"), textEv(`recorded-at: repo=acme/widgets head=${earlierPrSha} branch=other-branch`)],
        expectErr: "not the branch checked here",
      },
    ];
    for (const tc of failCases) {
      store[ISSUE] = [];
      seedReceipt(ISSUE, "understand-scope", scopeFileArt, { user_impact: "U1", evidence: tc.evidence });
      seedReceipt(ISSUE, "define-future", dfArt, { evidence: [textEv("empty target delta: none")] });
      const res = await runErisCli(unlockArgs, f.repo);
      expect(res.code, tc.name).toBe(3);
      expect(res.out, tc.name).toContain("@door\tone-way\tuser-impact stale-head\n");
      expect(res.out, tc.name).not.toContain("@unlock\tnot-needed");
      expect(res.err, tc.name).toContain(tc.expectErr);
    }

    // 4. Drifted file bytes with valid recorded-at still fail closed.
    writeFileSync(scopeFile, "# Scope\n\n- profile: spine\n- trigger: one-way-door\n");
    store[ISSUE] = [];
    seedReceipt(ISSUE, "understand-scope", scopeFileArt, {
      user_impact: "U1",
      evidence: [textEv("trigger: none"), textEv(`recorded-at: repo=acme/widgets head=${headSha} branch=feat`)],
    });
    seedReceipt(ISSUE, "define-future", dfArt, { evidence: [textEv("empty target delta: none")] });
    const drifted = await runErisCli(unlockArgs, f.repo);
    expect(drifted.code).toBe(3);
    expect(drifted.out).toContain("@door\tone-way\tuser-impact stale-head\n");
    expect(drifted.err).toContain("drift");
    writeFileSync(scopeFile, scopeBody);

    // 5. Monotonic guarded class: an earlier stale/unbound U2 is never dropped by a later valid file-backed U1.
    const rZero = ["R", "0"].join("");
    const cappedDoctrine = join(sandbox, "scope-user-impact-capped-doctrine.md");
    writeFileSync(
      cappedDoctrine,
      `active: auto\n\n## auto\nAuto unlock with U2 capped.\n\`\`\`yaml\npolicy:\n  signoff:\n    unlock: on\n  ceilings:\n    U2: ${rZero}\n\`\`\`\n`,
    );
    store[ISSUE] = [];
    seedReceipt(ISSUE, "understand-scope", scopeFileArt, { user_impact: "U2", evidence: [textEv("trigger: none")] });
    seedReceipt(ISSUE, "understand-scope", scopeFileArt, {
      user_impact: "U1",
      evidence: [textEv("trigger: none"), textEv(`recorded-at: repo=acme/widgets head=${headSha} branch=feat`)],
    });
    seedReceipt(ISSUE, "define-future", dfArt, { evidence: [textEv("empty target delta: none")] });
    const mono = await runErisCli(["gate", "check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", cappedDoctrine], f.repo);
    expect(mono.code).toBe(3);
    expect(mono.out).toContain(`@door\tone-way\trung ${rZero} (U2:auth)\n`);
    expect(mono.out).not.toContain("@unlock\tnot-needed");
  });

  // admits: integration: earlier-commit file-backed understand-scope receipts must NOT lower U2/U3 or unguarded U1 across later code edits (strict commitBoundToHead required to lower), SKIPPED file-backed understand-scope receipts must fail closed rather than skip artifact byte verification via PR-range routing, and earlier-commit git-backed understand-scope receipts must remain strictly head-bound.
  it("prevents earlier-commit file-backed lowering, excludes SKIPPED from PR-range routing, and keeps git-backed understand-scope strictly head-bound", async () => {
    /** When classedOf collapses PR-range validity into the lowering gate, an earlier-commit file-backed receipt lowers U2/U1 across unreviewed auth edits; when SKIPPED is routed through understandScopeBound, a skipped receipt with drifted bytes unlocks merge; when _tag === "file" is dropped, an earlier git-backed receipt bypasses head binding — all observed on gate check --unlock merge output and exit code. */
    const f = makeRepoWithSurface("scope-user-impact-strict-lowering");
    const runErisCli = async (args: string[], cwd: string) => {
      const head = git(cwd, ["rev-parse", "HEAD"]);
      gh.list([[1, head, [head]]]);
      const proc = Bun.spawn([ERIS, ...args], {
        cwd,
        env: {
          PATH: gh.path,
          HOME: home,
          GIT_CEILING_DIRECTORIES: sandbox,
          NO_COLOR: "1",
          ...oracleEnv(),
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      return { code, out, err };
    };
    const textEv = (content: string) => ({ kind: "text", content, sha256: sha256Hex(content) });
    const earlierPrSha = f.headSha;
    const scopeFile = join(f.repo, ".git", "eris", "scope-strict.md");
    mkdirSync(join(f.repo, ".git", "eris"), { recursive: true });
    const scopeBody = "# Scope\n\n- profile: spine\n- trigger: none\n- impact: U1\n";
    writeFileSync(scopeFile, scopeBody);
    const scopeFileArt = { _tag: "file" as const, path: realpathSync(scopeFile), sha256: sha256Hex(scopeBody) };

    // Record a real SKIPPED file-backed understand-scope receipt at earlierPrSha BEFORE committing C2.
    store[ISSUE] = [];
    const recSkip = await runErisCli(
      [
        "gate",
        "skip",
        "understand-scope",
        "--issue",
        ISSUE,
        "--artifact",
        scopeFile,
        "--impact",
        "U1",
        "--reason",
        "scope skipped before later edit",
        "--authorized",
        "Ada asked: skip scope",
        "--actor",
        "op@example.com",
      ],
      f.repo,
    );
    expect(recSkip.code).toBe(0);
    const skippedReceipts = [...store[ISSUE]];

    // Commit a second auth change (C2) so earlierPrSha is in fork..head but NOT head-bound.
    writeFileSync(join(f.repo, "src", "auth", "login.ts"), "export const v = 3;\n");
    git(f.repo, ["add", "src/auth/login.ts"]);
    git(f.repo, ["commit", "-m", "second auth change"]);
    git(f.repo, ["update-ref", "refs/remotes/origin/feat", "HEAD"]);
    const headSha = git(f.repo, ["rev-parse", "HEAD"]);
    const dfArt = { ...f.loginArtifact, commit: headSha, sha256: sha256Hex("export const v = 3;\n") };
    const earlierGitArt = { ...f.loginArtifact, commit: earlierPrSha, sha256: sha256Hex("export const v = 2;\n") };
    const rZero = ["R", "0"].join("");

    // 1. SKIPPED file-backed understand-scope at earlierPrSha with drifted scope bytes must fail closed.
    writeFileSync(scopeFile, "# Scope\n\n- profile: spine\n- trigger: one-way-door\n");
    store[ISSUE] = [...skippedReceipts];
    seedReceipt(ISSUE, "define-future", dfArt, { evidence: [textEv("empty target delta: none")] });
    const skipRes = await runErisCli(["gate", "check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", f.doctrineFile], f.repo);
    expect(skipRes.code).toBe(3);
    expect(skipRes.out).toContain("@door\tone-way\tuser-impact stale-head\n");
    expect(skipRes.out).not.toContain("@unlock\tnot-needed");
    writeFileSync(scopeFile, scopeBody);

    // 2. Earlier-commit file-backed understand-scope MUST NOT lower guarded U2 across later auth edit C2.
    const u2CappedDoctrine = join(sandbox, "scope-strict-u2-capped-doctrine.md");
    writeFileSync(
      u2CappedDoctrine,
      `active: auto\n\n## auto\nAuto unlock with U2 capped.\n\`\`\`yaml\npolicy:\n  signoff:\n    unlock: on\n  ceilings:\n    U2: ${rZero}\n\`\`\`\n`,
    );
    store[ISSUE] = [];
    seedReceipt(ISSUE, "understand-scope", scopeFileArt, {
      user_impact: "U2",
      evidence: [textEv("trigger: none"), textEv(`recorded-at: repo=acme/widgets head=${earlierPrSha} branch=feat`)],
    });
    seedReceipt(ISSUE, "understand-scope", scopeFileArt, {
      user_impact: "U1",
      authorized: "Ada asked: lower to U1",
      evidence: [textEv("trigger: none"), textEv(`recorded-at: repo=acme/widgets head=${earlierPrSha} branch=feat`)],
    });
    seedReceipt(ISSUE, "define-future", dfArt, { evidence: [textEv("empty target delta: none")] });
    const staleLowerU2 = await runErisCli(["gate", "check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", u2CappedDoctrine], f.repo);
    expect(staleLowerU2.code).toBe(3);
    expect(staleLowerU2.out).toContain(`@door\tone-way\trung ${rZero} (U2:auth)\n`);
    expect(staleLowerU2.out).not.toContain("@unlock\tnot-needed");

    // Positive control: identical file-backed lowering recorded at headSha lowers U2 -> U1.
    store[ISSUE] = [];
    seedReceipt(ISSUE, "understand-scope", scopeFileArt, {
      user_impact: "U2",
      evidence: [textEv("trigger: none"), textEv(`recorded-at: repo=acme/widgets head=${earlierPrSha} branch=feat`)],
    });
    seedReceipt(ISSUE, "understand-scope", scopeFileArt, {
      user_impact: "U1",
      authorized: "Ada asked: lower to U1",
      evidence: [textEv("trigger: none"), textEv(`recorded-at: repo=acme/widgets head=${headSha} branch=feat`)],
    });
    seedReceipt(ISSUE, "define-future", dfArt, { evidence: [textEv("empty target delta: none")] });
    const headLowerU2 = await runErisCli(["gate", "check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", u2CappedDoctrine], f.repo);
    expect(headLowerU2.code, `${headLowerU2.out}\n${headLowerU2.err}`).toBe(0);
    expect(headLowerU2.out).toContain("@door\ttwo-way\t");
    expect(headLowerU2.out).toContain("@unlock\tnot-needed\tmerge\n");

    // 3. Earlier-commit file-backed understand-scope MUST NOT lower unguarded U1 -> U0 under ceilings.U1 at rung zero across C2.
    const u1CappedDoctrine = join(sandbox, "scope-strict-u1-capped-doctrine.md");
    writeFileSync(
      u1CappedDoctrine,
      `active: auto\n\n## auto\nAuto unlock with U1 capped.\n\`\`\`yaml\npolicy:\n  signoff:\n    unlock: on\n  ceilings:\n    U1: ${rZero}\n\`\`\`\n`,
    );
    store[ISSUE] = [];
    seedReceipt(ISSUE, "understand-scope", scopeFileArt, {
      user_impact: "U1",
      evidence: [textEv("trigger: none"), textEv(`recorded-at: repo=acme/widgets head=${earlierPrSha} branch=feat`)],
    });
    seedReceipt(ISSUE, "understand-scope", scopeFileArt, {
      user_impact: "U0",
      evidence: [textEv("trigger: none"), textEv(`recorded-at: repo=acme/widgets head=${earlierPrSha} branch=feat`)],
    });
    seedReceipt(ISSUE, "define-future", dfArt, { evidence: [textEv("empty target delta: none")] });
    const staleLowerU1 = await runErisCli(["gate", "check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", u1CappedDoctrine], f.repo);
    expect(staleLowerU1.code).toBe(3);
    expect(staleLowerU1.out).toContain(`@door\tone-way\trung ${rZero} (U1:auth)\n`);
    expect(staleLowerU1.out).not.toContain("@unlock\tnot-needed");

    // Positive control: identical U0 receipt recorded at headSha lowers U1 -> U0.
    store[ISSUE] = [];
    seedReceipt(ISSUE, "understand-scope", scopeFileArt, {
      user_impact: "U1",
      evidence: [textEv("trigger: none"), textEv(`recorded-at: repo=acme/widgets head=${earlierPrSha} branch=feat`)],
    });
    seedReceipt(ISSUE, "understand-scope", scopeFileArt, {
      user_impact: "U0",
      evidence: [textEv("trigger: none"), textEv(`recorded-at: repo=acme/widgets head=${headSha} branch=feat`)],
    });
    seedReceipt(ISSUE, "define-future", dfArt, { evidence: [textEv("empty target delta: none")] });
    const headLowerU1 = await runErisCli(["gate", "check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", u1CappedDoctrine], f.repo);
    expect(headLowerU1.code).toBe(0);
    expect(headLowerU1.out).toContain("@door\ttwo-way\t");
    expect(headLowerU1.out).toContain("@unlock\tnot-needed\tmerge\n");

    // 4. Git-backed understand-scope at earlierPrSha carrying recorded-at MUST stay strictly head-bound (pins _tag === "file").
    store[ISSUE] = [];
    seedReceipt(ISSUE, "understand-scope", earlierGitArt, {
      user_impact: "U1",
      evidence: [textEv("trigger: none"), textEv(`recorded-at: repo=acme/widgets head=${earlierPrSha} branch=feat`)],
    });
    seedReceipt(ISSUE, "define-future", dfArt, { evidence: [textEv("empty target delta: none")] });
    const gitEarlier = await runErisCli(["gate", "check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", f.doctrineFile], f.repo);
    expect(gitEarlier.code).toBe(3);
    expect(gitEarlier.out).toContain("@door\tone-way\tuser-impact stale-head\n");
    expect(gitEarlier.out).not.toContain("@unlock\tnot-needed");
  });

  // admits: boundary-io: CRLF (\r\n) and bare CR (\r) line endings in unlocked-<action> evidence must split identically to check.ts, mandate.ts, and unlock.ts so CRLF/bare-CR issue/head lines match their lowercase 40-hex SHA and a bare CR cannot conceal a second issue: line — observed via announcedHeads.
  it("splits announcedHeads evidence lines on CRLF and bare CR and rejects hidden multi-issue lines separated by bare CR", () => {
    /** When ledger.ts headsOf splits on '\\n' only, CRLF lines leave a trailing '\\r' that fails FULL_SHA.test(h), and bare CR merges a hidden second issue: line into the first so multi-issue rejection is bypassed — observed via announcedHeads. */
    const sha1 = "a".repeat(40);
    const sha2 = "b".repeat(40);
    const since = "2026-11-17T09:00:00.000Z";
    const mkAnnouncement = (content: string) => ({
      id: "c1",
      createdAt: "2026-11-17T10:00:00.000Z",
      version: "v2" as const,
      payload: {
        schema: "gate-receipt@v2",
        gate: "unlocked-merge",
        issue: LEDGER,
        verdict: "PASS",
        artifact: { _tag: "file", path: ".claude/surfaces.yml", sha256: sha256Hex("surfaces") },
        actor: "session:announcer",
        evidence: [{ kind: "text", content, sha256: sha256Hex(content) }],
        recorded_at: "2026-11-17T10:00:00.000Z",
      },
    });

    // CRLF line ending matches lowercase 40-hex SHA.
    expect(
      announcedHeads([mkAnnouncement(`unlocked one-way: merge\r\nsurface: auth\r\nissue: ${ISSUE} head: ${sha1.toUpperCase()}\r\ndoctrine: auto@test\r\n`)], LEDGER, "merge", ISSUE, since),
    ).toEqual([[sha1]]);

    // Bare CR line ending matches lowercase 40-hex SHA.
    expect(
      announcedHeads([mkAnnouncement(`unlocked one-way: merge\rissue: ${ISSUE} head: ${sha1}\rtrailer`)], LEDGER, "merge", ISSUE, since),
    ).toEqual([[sha1]]);

    // Two distinct heads for the same issue separated by bare CR both decode.
    expect(
      announcedHeads([mkAnnouncement(`issue: ${ISSUE} head: ${sha1}\rissue: ${ISSUE} head: ${sha2}`)], LEDGER, "merge", ISSUE, since),
    ).toEqual([[sha1, sha2]]);

    // Hidden second issue: line separated by bare CR fails closed (returns []).
    expect(
      announcedHeads([mkAnnouncement(`issue: ${ISSUE} head: ${sha1}\rissue: ABC-2 head: ${sha2}`)], LEDGER, "merge", ISSUE, since),
    ).toEqual([]);

    // Mixed CRLF/CR multi-issue lines fail closed (returns []).
    expect(
      announcedHeads([mkAnnouncement(`note\r\nissue: ${ISSUE} head: ${sha1}\rissue: ABC-2 head: ${sha2}\r\n`)], LEDGER, "merge", ISSUE, since),
    ).toEqual([]);

    // Non-`issue:`-prefixed bare-CR concealment fails closed: under split('\n') or split(/\r\n|\n/),
    // `note\rissue: ABC-2 ...` is filtered out without tripping FULL_SHA, leaking [[sha1]].
    expect(
      announcedHeads([mkAnnouncement(`note\rissue: ABC-2 head: ${sha2}\nissue: ${ISSUE} head: ${sha1}`)], LEDGER, "merge", ISSUE, since),
    ).toEqual([]);

    // CRLF variant: fails closed under split(/\r\n|\r|\n/) (returns []) while split(/\r\n|\n/) leaks [[sha1]].
    expect(
      announcedHeads([mkAnnouncement(`note\rissue: ABC-2 head: ${sha2}\r\nissue: ${ISSUE} head: ${sha1}\r\n`)], LEDGER, "merge", ISSUE, since),
    ).toEqual([]);
  });
});
