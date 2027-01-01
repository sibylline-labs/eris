/**
 * The cutover off prose skip authority, at the CLI verb seam and `statusOf`, against a loopback
 * gateway. After the org's cutover instant (`prose_cutover_at` on `GET /v1/gates/receipts`) the
 * store refuses a SKIPPED with no mandate handle (422 `prose_authority_retired`), `eris gate skip`
 * exits 3 on it, `eris gate check` reads an unstamped skip created at or after the instant as
 * `unauthorized-skip`, and `--profile` reads an `off` gate from the org policy without writing.
 *
 * Every request crosses real HTTP. Tokens and handles are assembled at runtime so no literal trips
 * a secret scanner. Git repos and files live under the gitignored `.scratch/`.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  doorSignoffScope,
  formatReviewReport,
  GATE_RECEIPT_SCHEMA_V3,
  GATE_REVIEW_REPORT_SCHEMA,
  type GateReceipt,
  type GateReviewReport,
  gateLowerImpactScope,
  gateSkipScope,
  gatesEndpoint,
  NO_ERIS_YAML_GRANT,
  RUNGS,
  readDoctrine,
  sha256Hex,
  surfaceUnlockScope,
} from "eris/gates-contract";
import { type Checking, humanGrantGap, statusOf } from "../plugins/gate/check";
import { GateFailure } from "../plugins/gate/failure";
import { effectiveClass } from "../plugins/gate/floor";
import { gateHandler } from "../plugins/gate/gate";
import { liveGit, memoReads } from "../plugins/gate/git";
import type { GateDefaults } from "../plugins/gate/index";
import { lockState } from "../plugins/gate/ledger";
import { doorSignoffMandateCommands, lowerImpactMandateCommands, proseCutoverState } from "../plugins/gate/mandate";
import { judgeMonotone } from "../plugins/gate/monotone";
import { checkUnlock, mergeDoor } from "../plugins/gate/unlock";
import { CliExit } from "../src/cli/ts-verb";
import { sandbox as blackboxSandbox } from "./helpers/blackbox";
import { type FakeGh, fakeGh } from "./helpers/fake-gh";
import { ERIS, oracleEnv } from "./helpers/blackbox";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
const ORG = "01JZ8K3M4N5P6Q7R8S9T0V1W2Z";
const LOGIN = ["sib", ORG, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const HANDLE = ["mnd", ORG, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const ISSUE = "ABC-9";
const SESSION = "session:ses_cutover_a";
const NOW = new Date("2026-11-18T12:00:00Z");
/** Store rows are created from 12:00:00 on; one instant sits before them all, one after. */
const BEFORE_ROWS = "2026-11-18T11:00:00.000Z";
const AFTER_ROWS = "2026-11-18T13:00:00.000Z";
const AUTO = RUNGS[2];

interface StoredRow {
  comment_id: string;
  created_at: string;
  marker_version: "v2";
  payload: Record<string, unknown>;
  record_sha256: string;
}

interface Seen {
  method: string;
  path: string;
  body: string;
}

let sandbox: string;
let home: string;
let gh: FakeGh;
let workdir: string;
let server: ReturnType<typeof Bun.serve>;
let store: Record<string, StoredRow[]>;
let seen: Seen[];
let clock: number;
/** What the listing reports as `prose_cutover_at`: absent when undefined. */
let cutoverAt: string | null | undefined;
/** What the listing reports as `mandate_active`: absent when undefined. */
let mandateActive: boolean | undefined;
/** Optional HTTP Date header on GET /v1/gates/receipts replies. */
let responseDate: string | undefined;
/** Whether the store refuses an unstamped SKIPPED (the server side of the cutover). */
let refuseProse: boolean;

const problem = (status: number, code: string) =>
  Response.json({ type: "about:blank", status, code, detail: "prose skip authority is retired on this org; skip with a mandate" }, { status, headers: { "content-type": "application/problem+json" } });
const at = () => new Date(Date.UTC(2026, 10, 18, 12, 0, clock++)).toISOString();

function handlePost(body: { comment_id: string; issue: string; receipt: Record<string, unknown>; mandate_handle?: string }): Response {
  if (refuseProse && body.receipt.verdict === "SKIPPED" && body.mandate_handle === undefined && !(body.receipt.gate === "define-future" && body.receipt.authorized === NO_ERIS_YAML_GRANT)) {
    return problem(422, "prose_authority_retired");
  }
  const payload: Record<string, unknown> =
    body.mandate_handle === undefined
      ? body.receipt
      : {
          ...body.receipt,
          schema: GATE_RECEIPT_SCHEMA_V3,
          mandate: {
            id: "01JZ8K3M4N5P6Q7R8S9T0V1W3A",
            use_id: "01JZ8K3M4N5P6Q7R8S9T0V1W01",
            root_id: "01JZ8K3M4N5P6Q7R8S9T0V1W3R",
            scope: `sr:us:mandate:gate:skip?gate=${String(body.receipt.gate)}&work_ref=linear:${body.issue}`,
            chain_digest: "A".repeat(43),
            attestation: "aa.bb.cc",
          },
        };
  const row: StoredRow = { comment_id: body.comment_id, created_at: at(), marker_version: "v2", payload, record_sha256: sha256Hex(JSON.stringify(payload)) };
  (store[body.issue] ??= []).push(row);
  return Response.json(
    { comment_id: row.comment_id, issue: body.issue, gate: String(body.receipt.gate), created_at: row.created_at, record_sha256: row.record_sha256, contract_version: "gates-contract/v1" },
    { status: 201 },
  );
}

beforeAll(() => {
  mkdirSync(join(REPO, ".scratch"), { recursive: true });
  sandbox = realpathSync(mkdtempSync(join(REPO, ".scratch", "gate-prose-cutover-")));
  gh = fakeGh(sandbox);
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const s: Seen = { method: req.method, path: url.pathname, body: await req.text() };
      seen.push(s);
      if (s.method === "GET" && s.path === "/v1/gates/receipts") {
        const issue = url.searchParams.get("issue") ?? "";
        const receipts = (store[issue] ?? []).map((r) => ({ comment_id: r.comment_id, created_at: r.created_at, marker_version: r.marker_version, payload: r.payload, source: "olympus", record_sha256: r.record_sha256 }));
        return Response.json(
          {
            issue,
            receipts,
            invalid: 0,
            ...(mandateActive !== undefined ? { mandate_active: mandateActive } : {}),
            ...(cutoverAt !== undefined ? { prose_cutover_at: cutoverAt } : {}),
            contract_version: "gates-contract/v1",
          },
          responseDate !== undefined ? { headers: { date: responseDate } } : undefined,
        );
      }
      if (s.method === "POST" && s.path === "/v1/gates/receipts") return handlePost(JSON.parse(s.body));
      if (s.method === "GET" && s.path.startsWith("/v1/gates/artifacts/")) {
        return Response.json({ status: 404, code: "artifact_not_found" }, { status: 404, headers: { "content-type": "application/problem+json" } });
      }
      if (s.method === "GET" && s.path === "/v1/asks") return Response.json({ asks: [], next: null });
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
  workdir = realpathSync(mkdtempSync(join(sandbox, "work-")));
  writeFileSync(join(workdir, "plan.md"), "# plan\n");
  store = {};
  seen = [];
  clock = 0;
  cutoverAt = undefined;
  mandateActive = undefined;
  responseDate = undefined;
  refuseProse = false;
});

const baseEnv = () => ({ PATH: gh.path, HOME: home, GIT_CEILING_DIRECTORIES: sandbox, ERIS_CLONES_FILE: join(home, "none.json") });

async function run(args: string[]): Promise<{ rc: number; stdout: string; stderr: string }> {
  let stdout = "";
  let stderr = "";
  const handler = gateHandler({}, { cwd: workdir, home, now: () => NOW, sleep: async () => undefined, jitter: () => 0 });
  let rc: number;
  try {
    rc = await handler(args, {
      erisDir: REPO,
      env: { ...baseEnv(), ERIS_YAKS_TOKEN: LOGIN, ERIS_YAKS_URL: `http://127.0.0.1:${server.port}` },
      stdout: { write: (s: string) => ((stdout += s), true) },
      stderr: { write: (s: string) => ((stderr += s), true) },
      format: "text",
    });
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    rc = e.code;
  }
  return { rc, stdout, stderr };
}

const posts = () => seen.filter((s) => s.method === "POST" && s.path === "/v1/gates/receipts");
const doctrineFile = (gates: string) => {
  const file = join(workdir, "doctrine.md");
  writeFileSync(file, `active: fast\n\n## fast\n\nThe fast posture.\n\n\`\`\`yaml\npolicy:\n  gates:\n${gates}\n\`\`\`\n`);
  return file;
};
const skipArgs = (extra: string[], actor = "op@example.com") => ["skip", "e2e", "--issue", ISSUE, "--reason", "covered by the parent run on this issue", "--artifact", "plan.md", "--actor", actor, ...extra];

describe("eris gate skip after the cutover", () => {
  // admits: integration: a store refusal of prose skip authority must reach the operator as exit 3 with its own slug and nothing on stdout, and the mandate the fix names must still store; verb -> client -> real loopback HTTP, no type sees the 422 body.
  it("exits 3 gate-skip-prose-retired for a prose or doctrine: grant, and stores a --mandate skip as v3 that check reads as skipped", async () => {
    refuseProse = true;
    const prose = await run(skipArgs(["--authorized", "alice asked: skip e2e here"]));
    expect({ rc: prose.rc, stdout: prose.stdout }).toEqual({ rc: 3, stdout: "" });
    expect(prose.stderr).toContain("slug: gate-skip-prose-retired");
    expect(prose.stderr).toContain("--mandate");

    const file = doctrineFile("    e2e: off");
    const doctrine = await run(skipArgs(["--authorized", "doctrine:fast", "--doctrine", file]));
    expect({ rc: doctrine.rc, stdout: doctrine.stdout }).toEqual({ rc: 3, stdout: "" });
    expect(doctrine.stderr).toContain("slug: gate-skip-prose-retired");
    // Both reached the store and were refused there: nothing was stored.
    expect(posts().length).toBe(2);
    expect(store[ISSUE]).toBeUndefined();

    const stamped = await run(skipArgs(["--mandate", HANDLE], SESSION));
    expect(stamped.rc).toBe(0);
    expect(store[ISSUE]!.map((r) => r.payload.schema)).toEqual([GATE_RECEIPT_SCHEMA_V3]);

    cutoverAt = BEFORE_ROWS;
    const c = await run(["check", "--issue", ISSUE, "--gates", "e2e"]);
    expect({ rc: c.rc, stdout: c.stdout }).toEqual({ rc: 0, stdout: "e2e\tskipped\tSKIPPED\n" });
    expect(`${prose.stderr}${doctrine.stderr}${stamped.stdout}${stamped.stderr}${c.stderr}`).not.toContain(HANDLE);
  });
});

describe("eris gate check after the cutover", () => {
  // admits: integration: a prose SKIPPED created at or after the listing's prose_cutover_at must fail check (exit 3) while one created before it keeps passing; ordered by the store's created_at over real HTTP.
  it("reads a prose skip created after the instant as unauthorized-skip and one created before it as skipped", async () => {
    const recorded = await run(skipArgs(["--authorized", "alice asked: skip e2e here"]));
    expect(recorded.rc).toBe(0);

    cutoverAt = AFTER_ROWS;
    const before = await run(["check", "--issue", ISSUE, "--gates", "e2e"]);
    expect({ rc: before.rc, stdout: before.stdout }).toEqual({ rc: 0, stdout: "e2e\tskipped\tSKIPPED\n" });

    cutoverAt = BEFORE_ROWS;
    const after = await run(["check", "--issue", ISSUE, "--gates", "e2e"]);
    expect({ rc: after.rc, stdout: after.stdout }).toEqual({ rc: 3, stdout: "e2e\tunauthorized-skip\tSKIPPED\n" });
    expect(after.stderr).toContain(`prose skip authority retired at ${BEFORE_ROWS}`);

    cutoverAt = null;
    const none = await run(["check", "--issue", ISSUE, "--gates", "e2e"]);
    expect({ rc: none.rc, stdout: none.stdout }).toEqual({ rc: 0, stdout: "e2e\tskipped\tSKIPPED\n" });
  });

  // admits: integration: past the cutover, --profile must stop writing a doctrine: skip for an off gate (the store would refuse it) and read it skipped from the org policy; without a cutover the write happens as before; observed at the rows and the fixture's POST log.
  it("--profile reads an off gate skipped from the org policy and writes nothing after the cutover, and writes the doctrine skip without one", async () => {
    const file = doctrineFile("    e2e: off");
    const profiles = join(workdir, "profiles.yaml");
    writeFileSync(profiles, "quick: [e2e]\n");
    const args = ["check", "--issue", ISSUE, "--profile", "quick", "--profiles", profiles, "--doctrine", file];

    refuseProse = true;
    cutoverAt = BEFORE_ROWS;
    const cut = await run(args);
    expect({ rc: cut.rc, stdout: cut.stdout }).toEqual({ rc: 0, stdout: "e2e\tskipped\torg policy fast sets gates.e2e: off\n" });
    expect(seen.some((s) => s.method === "GET" && s.path === "/v1/gates/receipts")).toBe(true);
    expect(posts()).toEqual([]);

    refuseProse = false;
    cutoverAt = undefined;
    const legacy = await run(args);
    expect({ rc: legacy.rc, stdout: legacy.stdout }).toEqual({ rc: 0, stdout: "e2e\tskipped\tSKIPPED\n" });
    expect(posts().map((p) => JSON.parse(p.body).receipt.authorized)).toEqual(["doctrine:fast"]);
  });
});

describe("the receipt listing's times", () => {
  // admits: boundary-io: a prose_cutover_at or created_at the client cannot parse would switch the rule off (NaN compares false); the listing must be refused at the HTTP decode, observed through a real loopback reply.
  it.each([
    ["a prose_cutover_at that is not a timestamp", () => void (cutoverAt = "not-a-timestamp")],
    ["a receipt created_at that is not a timestamp", () => void (store[ISSUE]![0]!.created_at = "not-a-timestamp")],
  ])("refuses %s as gate-contract-mismatch (exit 3), never reading the skip as skipped", async (_label, corrupt) => {
    expect((await run(skipArgs(["--authorized", "alice asked: skip e2e here"]))).rc).toBe(0);
    cutoverAt = BEFORE_ROWS;
    corrupt();
    const r = await run(["check", "--issue", ISSUE, "--gates", "e2e"]);
    expect(r.rc).toBe(3);
    expect(r.stderr).toContain("slug: gate-contract-mismatch");
    expect(r.stdout).not.toContain("skipped");
  });
});

describe("--profile before a scheduled cutover", () => {
  // admits: integration: a cutover instant still in the future must not stop the doctrine skip write (that would leave every off gate unrecorded until the instant); observed at the fixture's POST log.
  it("writes the doctrine skip while prose_cutover_at is after now", async () => {
    const file = doctrineFile("    e2e: off");
    const profiles = join(workdir, "profiles.yaml");
    writeFileSync(profiles, "quick: [e2e]\n");
    cutoverAt = new Date(NOW.getTime() + 60_000).toISOString();
    const r = await run(["check", "--issue", ISSUE, "--profile", "quick", "--profiles", profiles, "--doctrine", file]);
    expect({ rc: r.rc, stdout: r.stdout }).toEqual({ rc: 0, stdout: "e2e\tskipped\tSKIPPED\n" });
    expect(posts().map((p) => JSON.parse(p.body).receipt.authorized)).toEqual(["doctrine:fast"]);
  });

  // admits: integration: the cutover instant itself is past (<=, not <): at exactly now the org policy row replaces the write.
  it("reads the org policy row with no write when prose_cutover_at is exactly now", async () => {
    const file = doctrineFile("    e2e: off");
    const profiles = join(workdir, "profiles.yaml");
    writeFileSync(profiles, "quick: [e2e]\n");
    cutoverAt = NOW.toISOString();
    const r = await run(["check", "--issue", ISSUE, "--profile", "quick", "--profiles", profiles, "--doctrine", file]);
    expect({ rc: r.rc, stdout: r.stdout }).toEqual({ rc: 0, stdout: "e2e\tskipped\torg policy fast sets gates.e2e: off\n" });
    expect(posts()).toEqual([]);
  });
});

const receipt = (over: Record<string, unknown>): GateReceipt =>
  ({
    schema: "gate-receipt@v2",
    gate: "e2e",
    issue: ISSUE,
    verdict: "SKIPPED",
    artifact: { _tag: "file", path: "plan.md", sha256: sha256Hex("# plan\n") },
    actor: "op@example.com",
    evidence: [],
    reason: "covered by the parent run on this issue",
    recorded_at: "2026-11-18T12:00:00.000Z",
    ...over,
  }) as unknown as GateReceipt;

const STAMP = {
  id: "01JZ8K3M4N5P6Q7R8S9T0V1W3A",
  use_id: "01JZ8K3M4N5P6Q7R8S9T0V1W01",
  root_id: "01JZ8K3M4N5P6Q7R8S9T0V1W3R",
  scope: gateSkipScope("e2e", ISSUE)!,
  chain_digest: "A".repeat(43),
  attestation: "aa.bb.cc",
};

describe("statusOf: the cutover rule", () => {
  // admits: algorithmic: the grant x instant table (prose, doctrine, v3 stamp + scope verification, repo grant, no grant; before, at, after, no cutover) is a branch order in statusOf no type sees.
  it.each([
    ["prose grant, created after", { authorized: "alice asked: skip" }, "e2e", BEFORE_ROWS, "unauthorized-skip"],
    ["prose grant, created at the instant", { authorized: "alice asked: skip" }, "e2e", "2026-11-18T12:00:05.000Z", "unauthorized-skip"],
    ["prose grant, created before", { authorized: "alice asked: skip" }, "e2e", AFTER_ROWS, "skipped"],
    ["prose grant, no cutover", { authorized: "alice asked: skip" }, "e2e", undefined, "skipped"],
    ["doctrine grant the posture bears out, created after", { authorized: "doctrine:fast" }, "e2e", BEFORE_ROWS, "unauthorized-skip"],
    ["doctrine grant the posture bears out, created before", { authorized: "doctrine:fast" }, "e2e", AFTER_ROWS, "skipped"],
    ["v3 mandate stamp matching (gate, issue), created after", { schema: GATE_RECEIPT_SCHEMA_V3, mandate: STAMP }, "e2e", BEFORE_ROWS, "skipped"],
    ["v3 mandate stamp with covering role:tpm@1 bound to issue, created after", { schema: GATE_RECEIPT_SCHEMA_V3, mandate: { ...STAMP, scope: `sr:us:mandate:role:tpm@1?work_ref=linear:${ISSUE}` } }, "e2e", BEFORE_ROWS, "skipped"],
    ["v3 mandate stamp with non-skip role:builder@1 bound to issue, created after", { schema: GATE_RECEIPT_SCHEMA_V3, mandate: { ...STAMP, scope: `sr:us:mandate:role:builder@1?work_ref=linear:${ISSUE}` } }, "e2e", BEFORE_ROWS, "unauthorized-skip"],
    ["v3 mandate stamp with non-skip role:reviewer@1 bound to issue, created after", { schema: GATE_RECEIPT_SCHEMA_V3, mandate: { ...STAMP, scope: `sr:us:mandate:role:reviewer@1?work_ref=linear:${ISSUE}` } }, "e2e", BEFORE_ROWS, "unauthorized-skip"],
    ["v3 mandate stamp with non-skip role:readonly@1 bound to issue, created after", { schema: GATE_RECEIPT_SCHEMA_V3, mandate: { ...STAMP, scope: `sr:us:mandate:role:readonly@1?work_ref=linear:${ISSUE}` } }, "e2e", BEFORE_ROWS, "unauthorized-skip"],
    ["v3 mandate stamp with unregistered role:tpm@2 bound to issue, created after", { schema: GATE_RECEIPT_SCHEMA_V3, mandate: { ...STAMP, scope: `sr:us:mandate:role:tpm@2?work_ref=linear:${ISSUE}` } }, "e2e", BEFORE_ROWS, "unauthorized-skip"],
    ["v3 mandate stamp with covering role:tpm@1 bound to wrong issue, created before + prose context", { schema: GATE_RECEIPT_SCHEMA_V3, authorized: "alice asked: skip", mandate: { ...STAMP, scope: "sr:us:mandate:role:tpm@1?work_ref=linear:ABC-99" } }, "e2e", AFTER_ROWS, "unauthorized-skip"],
    ["v3 mandate stamp with unbound role:tpm@1 (no work_ref), created after", { schema: GATE_RECEIPT_SCHEMA_V3, mandate: { ...STAMP, scope: "sr:us:mandate:role:tpm@1" } }, "e2e", BEFORE_ROWS, "unauthorized-skip"],
    ["v3 mandate stamp with unversioned role:tpm, created after", { schema: GATE_RECEIPT_SCHEMA_V3, mandate: { ...STAMP, scope: `sr:us:mandate:role:tpm?work_ref=linear:${ISSUE}` } }, "e2e", BEFORE_ROWS, "unauthorized-skip"],
    ["v3 mandate stamp with role:tpm@1 carrying extra gate param, created after", { schema: GATE_RECEIPT_SCHEMA_V3, mandate: { ...STAMP, scope: `sr:us:mandate:role:tpm@1?gate=other-gate&work_ref=linear:${ISSUE}` } }, "e2e", BEFORE_ROWS, "unauthorized-skip"],
    ["v3 mandate stamp with wrong gate, created after", { schema: GATE_RECEIPT_SCHEMA_V3, mandate: { ...STAMP, scope: gateSkipScope("other-gate", ISSUE)! } }, "e2e", BEFORE_ROWS, "unauthorized-skip"],
    ["v3 mandate stamp with wrong issue, created before + prose context", { schema: GATE_RECEIPT_SCHEMA_V3, authorized: "alice asked: skip", mandate: { ...STAMP, scope: gateSkipScope("e2e", "ABC-99")! } }, "e2e", AFTER_ROWS, "unauthorized-skip"],
    ["v3 mandate stamp with legacy issue= param, no cutover + prose context", { schema: GATE_RECEIPT_SCHEMA_V3, authorized: "alice asked: skip", mandate: { ...STAMP, scope: `sr:us:mandate:gate:skip?gate=e2e&issue=${ISSUE}` } }, "e2e", undefined, "unauthorized-skip"],
    ["v3 mandate stamp with review:endorse verb, created after", { schema: GATE_RECEIPT_SCHEMA_V3, mandate: { ...STAMP, scope: `sr:us:mandate:review:endorse?finding=f1&work_ref=linear:${ISSUE}` } }, "e2e", BEFORE_ROWS, "unauthorized-skip"],
    ["v3 mandate stamp with wrong scope beside repo:no-eris-yaml on define-future", { schema: GATE_RECEIPT_SCHEMA_V3, authorized: NO_ERIS_YAML_GRANT, gate: "define-future", mandate: STAMP }, "define-future", BEFORE_ROWS, "unauthorized-skip"],
    ["repo:no-eris-yaml, created after", { authorized: NO_ERIS_YAML_GRANT, gate: "define-future" }, "define-future", BEFORE_ROWS, "skipped"],
    ["repo:no-eris-yaml on a gate other than define-future, created after", { authorized: NO_ERIS_YAML_GRANT }, "e2e", BEFORE_ROWS, "unauthorized-skip"],
    ["prose grant, an instant that does not parse", { authorized: "alice asked: skip" }, "e2e", "not-a-timestamp", "unauthorized-skip"],
    ["no grant, created before", {}, "e2e", AFTER_ROWS, "unauthorized-skip"],
  ] as const)("%s", async (_name, over, gate, cutover, status) => {
    const repo = realpathSync(mkdtempSync(join(sandbox, "repo-")));
    const g = memoReads(liveGit(baseEnv()));
    expect(Bun.spawnSync(["git", "init", "-q", repo], { env: { PATH: process.env.PATH, HOME: home } }).exitCode).toBe(0);
    const ep = gatesEndpoint(`http://127.0.0.1:${server.port}`, LOGIN);
    if (!ep.ok) throw new Error(ep.failure.what);
    const c: Checking = { input: { ep: ep.value, g, cwd: repo, issue: ISSUE, proseCutoverAt: cutover }, digests: new Map(), gitRepos: [] };
    const doctrine = readDoctrine(`active: fast\n\n## fast\n\nThe fast posture.\n\n\`\`\`yaml\npolicy:\n  gates:\n    e2e: off\n\`\`\`\n`);
    const judged = await statusOf(c, { receipt: receipt({ ...over, gate }), version: "v2", at: "2026-11-18T12:00:05.000Z" }, doctrine);
    expect(judged.status).toBe(status);
  });
});

describe("statusOf: an unparseable store time", () => {
  // admits: algorithmic: a created_at that does not parse compares false against any instant, so the rule would fall through to the prose grant and pass (fail open); no type sees the string's content.
  it("reads a prose skip whose created_at does not parse as unauthorized-skip under a cutover", async () => {
    const repo = realpathSync(mkdtempSync(join(sandbox, "repo-")));
    expect(Bun.spawnSync(["git", "init", "-q", repo], { env: { PATH: process.env.PATH, HOME: home } }).exitCode).toBe(0);
    const ep = gatesEndpoint(`http://127.0.0.1:${server.port}`, LOGIN);
    if (!ep.ok) throw new Error(ep.failure.what);
    const c: Checking = { input: { ep: ep.value, g: memoReads(liveGit(baseEnv())), cwd: repo, issue: ISSUE, proseCutoverAt: BEFORE_ROWS }, digests: new Map(), gitRepos: [] };
    const judged = await statusOf(c, { receipt: receipt({ authorized: "alice asked: skip" }), version: "v2", at: "not-a-timestamp" }, null);
    expect(judged.status).toBe("unauthorized-skip");
  });
  // admits: algorithmic: repo:no-eris-yaml past the cutover on another gate must be judged by the cutover rule (the store refuses it on that ground), not left to the repo-grant branch that a later change could relax.
  it("judges repo:no-eris-yaml on a gate other than define-future by the cutover, naming the instant", async () => {
    const repo = realpathSync(mkdtempSync(join(sandbox, "repo-")));
    expect(Bun.spawnSync(["git", "init", "-q", repo], { env: { PATH: process.env.PATH, HOME: home } }).exitCode).toBe(0);
    const ep = gatesEndpoint(`http://127.0.0.1:${server.port}`, LOGIN);
    if (!ep.ok) throw new Error(ep.failure.what);
    const c: Checking = { input: { ep: ep.value, g: memoReads(liveGit(baseEnv())), cwd: repo, issue: ISSUE, proseCutoverAt: BEFORE_ROWS }, digests: new Map(), gitRepos: [] };
    const judged = await statusOf(c, { receipt: receipt({ authorized: NO_ERIS_YAML_GRANT }), version: "v2", at: AFTER_ROWS }, null);
    expect(judged).toEqual({ status: "unauthorized-skip", why: `prose skip authority retired at ${BEFORE_ROWS} on this org; skip with --mandate` });
  });
});

describe("check --unlock merge after the cutover", () => {
  function git(cwd: string, ...args: string[]): string {
    const r = Bun.spawnSync(["git", "-c", "user.email=t@example.com", "-c", "user.name=T", "-c", "commit.gpgsign=false", ...args], { cwd, env: { PATH: process.env.PATH, HOME: home } });
    if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
    return r.stdout.toString().trim();
  }
  function write(dir: string, rel: string, body: string): void {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }

  // admits: integration: a post-cutover prose SKIPPED define-future must not waive the merge door to the class rung; through checkUnlock's judgeOn over the real listing's prose_cutover_at.
  it("reads a prose define-future skip created after the instant as one-way unauthorized-skip, and before it as deferring to the class", async () => {
    const d = realpathSync(mkdtempSync(join(sandbox, "shop-")));
    write(d, ".claude/surfaces.yml", "surfaces:\n  auth:\n    paths:\n      - src/auth/**\n    one_way_unlock:\n      merge: [adversarial-review]\n    ledger: ABC-90\n");
    write(d, "src/auth/login.ts", "export const a = 1;\n");
    git(d, "init", "-q", "-b", "main");
    git(d, "remote", "add", "origin", "git@github.com:acme/shop.git");
    git(d, "add", "-A");
    git(d, "commit", "-q", "-m", "base");
    git(d, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(d, "checkout", "-q", "-b", "feat");
    write(d, "src/auth/login.ts", "export const a = 2;\n");
    git(d, "add", "-A");
    git(d, "commit", "-q", "-m", "change");
    const head = git(d, "rev-parse", "HEAD");
    const boundArtifact = { _tag: "git", repo: "acme/shop", ref: "feat", commit: head, path: "src/auth/login.ts", sha256: sha256Hex("export const a = 2;\n") };
    store = {
      [ISSUE]: [
        {
          comment_id: "c-df",
          created_at: at(),
          marker_version: "v2",
          payload: receipt({ gate: "define-future", artifact: boundArtifact, authorized: "alice asked: skip the target", user_impact: "U1" }) as unknown as Record<string, unknown>,
          record_sha256: "",
        },
      ],
    };
    const ep = gatesEndpoint(`http://127.0.0.1:${server.port}`, LOGIN);
    if (!ep.ok) throw new Error(ep.failure.what);
    const unlock = async () => {
      let stdout = "";
      try {
        gh.list([[1, head, [head]]]);
        await checkUnlock({
          ep: ep.value,
          issue: ISSUE,
          action: "merge",
          base: "main",
          headSha: head,
          registry: ".claude/surfaces.yml",
          cwd: d,
          g: memoReads(liveGit(baseEnv())),
          doctrine: { file: "doctrine.md", read: readDoctrine("active: bau\n\n## bau\nDefault\n- Default.\n```yaml\npolicy:\n  signoff: { one-way: human, two-way: self }\n```\n") },
          now: NOW,
          readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
          out: (l) => void (stdout += `${l}\n`),
          warn: () => {},
        });
        return { rc: 0, door: stdout.split("\n")[0] };
      } catch (e) {
        if (e instanceof GateFailure) return { rc: e.failure.exit, door: stdout.split("\n")[0] };
        throw e;
      }
    };

    cutoverAt = AFTER_ROWS;
    expect(await unlock()).toEqual({ rc: 0, door: `@door\ttwo-way\trung ${AUTO} (U1:auth)` });
    cutoverAt = BEFORE_ROWS;
    expect(await unlock()).toEqual({ rc: 3, door: "@door\tone-way\tdefine-future unauthorized-skip" });
  });

  // admits: integration: past prose_cutover_at, human-before door-signoff and unlock door-signoff must fail closed on un-stamped prose grants (prose-grant-retired) and mismatched v3 stamps (mandate-scope-mismatch) while accepting a matching server-stamped v3 door:signoff MandateStamp, and keeping pre-cutover prose valid.
  it("retires prose door-signoff at prose_cutover_at across human-before gate check and unlock, requiring a matching v3 door:signoff MandateStamp", async () => {
    const HUMAN_BEFORE = RUNGS[0];
    const ladder = join(workdir, "ladder.yaml");
    writeFileSync(ladder, `classes:\n  U0: ${HUMAN_BEFORE}\n`);
    const planSha = sha256Hex("# plan\n");
    const passRow = (commentId: string, payload: Record<string, unknown>, createdAt = at()): StoredRow => ({
      comment_id: commentId,
      created_at: createdAt,
      marker_version: "v2",
      payload: {
        schema: "gate-receipt@v2",
        gate: "final-gates",
        issue: ISSUE,
        verdict: "PASS",
        artifact: { _tag: "file", path: join(workdir, "plan.md"), sha256: planSha },
        actor: "op@example.com",
        evidence: [],
        recorded_at: "2026-11-18T12:00:00.000Z",
        ...payload,
      },
      record_sha256: "",
    });

    // 1. human-before door-signoff via `eris gate check --gates final-gates --ladder`:
    const doorU0 = [{ kind: "text" as const, content: "door: U0", sha256: sha256Hex("door: U0") }];
    const doorMerge = [{ kind: "text" as const, content: "door: merge", sha256: sha256Hex("door: merge") }];
    const proseSignoff = passRow("c-signoff", { gate: "door-signoff", authorized: "alice asked: ship it", evidence: doorU0 }, "2026-11-18T12:00:05.000Z");
    store = { [ISSUE]: [passRow("c-final", { user_impact: "U0" }), proseSignoff] };

    // Before cutover (future cutoverAt): prose human-before door-signoff carrying exact `door: U0` passes; missing or mismatched `door:` fails closed.
    cutoverAt = AFTER_ROWS;
    const pre = await run(["check", "--issue", ISSUE, "--gates", "final-gates", "--ladder", ladder]);
    expect(pre.rc).toBe(0);

    store[ISSUE]![1] = passRow("c-signoff-bare", { gate: "door-signoff", authorized: "alice asked: ship it" }, "2026-11-18T12:00:05.000Z");
    const preBare = await run(["check", "--issue", ISSUE, "--gates", "final-gates", "--ladder", ladder]);
    expect(preBare.rc).toBe(3);
    expect(preBare.stderr).toContain("no 'door: U0' evidence line");

    store[ISSUE]![1] = passRow("c-signoff-merge", { gate: "door-signoff", authorized: "alice asked: ship it", evidence: doorMerge }, "2026-11-18T12:00:05.000Z");
    const preWrongDoor = await run(["check", "--issue", ISSUE, "--gates", "final-gates", "--ladder", ladder]);
    expect(preWrongDoor.rc).toBe(3);
    expect(preWrongDoor.stderr).toContain("no 'door: U0' evidence line");

    store[ISSUE]![1] = proseSignoff;

    // At or after cutover: prose human-before door-signoff fails closed (prose-grant-retired).
    cutoverAt = BEFORE_ROWS;
    const postProse = await run(["check", "--issue", ISSUE, "--gates", "final-gates", "--ladder", ladder]);
    expect(postProse.rc).toBe(3);
    expect(postProse.stderr).toContain("prose-grant-retired");
    expect(postProse.stderr).toContain("v3 door:signoff mandate stamp for U0");

    // v3 door-signoff with wrong door scope (door=U1 instead of U0) fails closed even BEFORE cutover with prose context!
    const rootStamp = { ...STAMP, id: STAMP.root_id };
    const wrongDoorStamp = { ...rootStamp, scope: doorSignoffScope("U1", ISSUE)! };
    store[ISSUE]![1] = passRow("c-signoff-wrong", { gate: "door-signoff", schema: GATE_RECEIPT_SCHEMA_V3, authorized: "alice asked: ship", mandate: wrongDoorStamp });
    cutoverAt = AFTER_ROWS;
    const wrongDoor = await run(["check", "--issue", ISSUE, "--gates", "final-gates", "--ladder", ladder]);
    expect(wrongDoor.rc).toBe(3);
    expect(wrongDoor.stderr).toContain("mandate-scope-mismatch");

    // Delegated child v3 door-signoff (id !== root_id) fails closed even with matching scope!
    const delegatedDoorStamp = { ...STAMP, scope: doorSignoffScope("U0", ISSUE)! };
    store[ISSUE]![1] = passRow("c-signoff-child", { gate: "door-signoff", schema: GATE_RECEIPT_SCHEMA_V3, mandate: delegatedDoorStamp });
    cutoverAt = BEFORE_ROWS;
    const delegatedDoor = await run(["check", "--issue", ISSUE, "--gates", "final-gates", "--ladder", ladder]);
    expect(delegatedDoor.rc).toBe(3);
    expect(delegatedDoor.stderr).toContain("mandate-scope-mismatch");

    // Direct-root v3 door-signoff with matching scope (door=U0) and NO prose authorized passes after cutover!
    const matchingDoorStamp = { ...rootStamp, scope: doorSignoffScope("U0", ISSUE)! };
    store[ISSUE]![1] = passRow("c-signoff-v3", { gate: "door-signoff", schema: GATE_RECEIPT_SCHEMA_V3, mandate: matchingDoorStamp });
    cutoverAt = BEFORE_ROWS;
    const stampedDoor = await run(["check", "--issue", ISSUE, "--gates", "final-gates", "--ladder", ladder]);
    expect(stampedDoor.rc).toBe(0);

    // Direct humanGrantGap unit boundaries: unparseable cutover fails closed; cross-issue fails closed; missing expectedScope on v3 fails closed.
    expect(
      humanGrantGap({ receipt: receipt({ gate: "door-signoff", verdict: "PASS", authorized: "alice asked: ok" }), version: "v2", at: "2026-11-18T12:00:05.000Z" }, "pass", {
        issue: ISSUE,
        expectedScope: doorSignoffScope("U0", ISSUE),
        proseCutoverAt: "not-a-timestamp",
      }),
    ).toBe("prose-grant-retired");
    expect(
      humanGrantGap({ receipt: receipt({ gate: "door-signoff", issue: "ABC-99", verdict: "PASS", authorized: "alice asked: ok" }), version: "v2", at: "2026-11-18T12:00:05.000Z" }, "pass", {
        issue: ISSUE,
        expectedScope: doorSignoffScope("U0", ISSUE),
      }),
    ).toBe("issue-mismatch");
    expect(
      humanGrantGap({ receipt: receipt({ gate: "door-signoff", schema: GATE_RECEIPT_SCHEMA_V3, verdict: "PASS", mandate: matchingDoorStamp }), version: "v2", at: "2026-11-18T12:00:05.000Z" }, "pass"),
    ).toBe("mandate-scope-mismatch");

    // 2. `--unlock merge` door-signoff cutover:
    const d = realpathSync(mkdtempSync(join(sandbox, "shop-door-")));
    write(d, ".claude/surfaces.yml", "surfaces:\n  auth:\n    paths:\n      - src/auth/**\n    one_way_unlock:\n      merge: [adversarial-review]\n    ledger: ABC-90\n");
    write(d, "src/auth/login.ts", "export const a = 1;\n");
    write(d, "signoff.md", "# signoff\n");
    git(d, "init", "-q", "-b", "main");
    git(d, "remote", "add", "origin", "git@github.com:acme/shop.git");
    git(d, "add", "-A");
    git(d, "commit", "-q", "-m", "base");
    git(d, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(d, "checkout", "-q", "-b", "feat");
    write(d, "src/auth/login.ts", "export const a = 2;\n");
    git(d, "add", "-A");
    git(d, "commit", "-q", "-m", "change");
    const head = git(d, "rev-parse", "HEAD");
    const signSha = sha256Hex("# signoff\n");
    const gitArtifact = { _tag: "git", repo: "acme/shop", ref: "feat", commit: head, path: "signoff.md", sha256: signSha };
    const oneWayLine = "door: one-way (+0 -1 ~0)";
    const mergeLine = "door: merge";
    const oneWayDf: StoredRow = passRow("c-df", {
      gate: "define-future",
      artifact: gitArtifact,
      evidence: [{ kind: "text", content: oneWayLine, sha256: sha256Hex(oneWayLine) }],
      user_impact: "U1",
    });
    const ep = gatesEndpoint(`http://127.0.0.1:${server.port}`, LOGIN);
    if (!ep.ok) throw new Error(ep.failure.what);
    const runUnlock = async () => {
      let stdout = "";
      try {
        gh.list([[1, head, [head]]]);
        const decision = await checkUnlock({
          ep: ep.value,
          issue: ISSUE,
          action: "merge",
          base: "main",
          headSha: head,
          registry: ".claude/surfaces.yml",
          cwd: d,
          g: memoReads(liveGit(baseEnv())),
          doctrine: { file: "doctrine.md", read: readDoctrine("active: bau\n\n## bau\nDefault\n- Default.\n```yaml\npolicy:\n  signoff: { one-way: human, two-way: self }\n```\n") },
          now: NOW,
          readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
          out: (l) => void (stdout += `${l}\n`),
          warn: () => {},
        });
        return { rc: 0, decision, stdout };
      } catch (e) {
        if (e instanceof GateFailure) return { rc: e.failure.exit, stdout, what: e.failure.what };
        throw e;
      }
    };

    // Post-cutover prose unlock door-signoff fails closed (`door-signoff\tprose-grant-retired\tPASS`).
    store = {
      [ISSUE]: [
        oneWayDf,
        passRow("c-u-prose", { gate: "door-signoff", artifact: gitArtifact, evidence: [{ kind: "text", content: mergeLine, sha256: sha256Hex(mergeLine) }], authorized: "alice asked: merge" }, "2026-11-18T12:00:05.000Z"),
      ],
    };
    cutoverAt = BEFORE_ROWS;
    const postUnlockProse = await runUnlock();
    expect(postUnlockProse.rc).toBe(3);
    expect(postUnlockProse.stdout).toContain("door-signoff\tprose-grant-retired\tPASS\n");

    // Pre-cutover prose unlock door-signoff still signs off.
    cutoverAt = AFTER_ROWS;
    const preUnlockProse = await runUnlock();
    expect(preUnlockProse.rc).toBe(0);
    expect(preUnlockProse.stdout).toContain("@unlock\thuman-signed\tmerge\n");

    // v3 door-signoff with wrong action (`door=deploy`) fails closed even pre-cutover with prose.
    store[ISSUE]![1] = passRow("c-u-wrong", {
      gate: "door-signoff",
      schema: GATE_RECEIPT_SCHEMA_V3,
      artifact: gitArtifact,
      evidence: [{ kind: "text", content: mergeLine, sha256: sha256Hex(mergeLine) }],
      authorized: "alice asked: merge",
      mandate: { ...STAMP, scope: doorSignoffScope("deploy", ISSUE)! },
    });
    const wrongActionStamp = await runUnlock();
    expect(wrongActionStamp.rc).toBe(3);
    expect(wrongActionStamp.stdout).toContain("door-signoff\tmandate-scope-mismatch\tPASS\n");

    // Delegated child v3 door-signoff (id !== root_id) fails closed on unlock too!
    store[ISSUE]![1] = passRow("c-u-child", {
      gate: "door-signoff",
      schema: GATE_RECEIPT_SCHEMA_V3,
      artifact: gitArtifact,
      evidence: [{ kind: "text", content: mergeLine, sha256: sha256Hex(mergeLine) }],
      mandate: { ...STAMP, scope: doorSignoffScope("merge", ISSUE)! },
    });
    cutoverAt = BEFORE_ROWS;
    const delegatedUnlock = await runUnlock();
    expect(delegatedUnlock.rc).toBe(3);
    expect(delegatedUnlock.stdout).toContain("door-signoff\tmandate-scope-mismatch\tPASS\n");

    // Direct-root v3 door-signoff with matching `door=merge` stamp (and no prose authorized) passes after cutover!
    store[ISSUE]![1] = passRow("c-u-v3", {
      gate: "door-signoff",
      schema: GATE_RECEIPT_SCHEMA_V3,
      artifact: gitArtifact,
      evidence: [{ kind: "text", content: mergeLine, sha256: sha256Hex(mergeLine) }],
      mandate: { ...rootStamp, scope: doorSignoffScope("merge", ISSUE)! },
    });
    cutoverAt = BEFORE_ROWS;
    const stampedUnlock = await runUnlock();
    expect(stampedUnlock.rc).toBe(0);
    expect(stampedUnlock.stdout).toContain("@unlock\thuman-signed\tmerge\n");
  });

  // admits: integration: past prose_cutover_at, effectiveClass, effectiveClassForHead (--unlock mergeDoor), judgeImpact, and lockState must fail closed on un-stamped prose grants and mismatched v3 stamps while accepting matching v3 gate:lower_impact / surface:unlock MandateStamps, and human-before door-signoff in checkGates must enforce commit head-binding when --head-sha is supplied or a git sign-off is checked inside its own repo.
  it("retires post-cutover prose grants on floor, unlock mergeDoor, judgeImpact, and ledger lock, and binds human-before door-signoff to HEAD", async () => {
    const planSha = sha256Hex("# plan\n");
    const rootStamp = { ...STAMP, id: STAMP.root_id };
    const passRow = (commentId: string, payload: Record<string, unknown>, createdAt = at()): StoredRow => ({
      comment_id: commentId,
      created_at: createdAt,
      marker_version: "v2",
      payload: {
        schema: "gate-receipt@v2",
        gate: "final-gates",
        issue: ISSUE,
        verdict: "PASS",
        artifact: { _tag: "file", path: join(workdir, "plan.md"), sha256: planSha },
        actor: "op@example.com",
        evidence: [],
        recorded_at: "2026-11-18T12:00:00.000Z",
        ...payload,
      },
      record_sha256: "",
    });

    // 1. effectiveClass (`floor.ts`) through `eris gate check --gates final-gates`:
    const u2Start = passRow("c-u2", { gate: "understand-scope", user_impact: "U2" }, "2026-11-18T12:00:00.000Z");
    const revertPass = passRow("c-rev", { gate: "revert-path" }, "2026-11-18T12:00:01.000Z");
    const proseLower = passRow("c-lower-prose", { gate: "final-gates", user_impact: "U1", authorized: "alice asked: lower to U1" }, "2026-11-18T12:00:05.000Z");
    store = { [ISSUE]: [u2Start, revertPass, proseLower] };

    // Pre-cutover: prose lowering U2 -> U1 still passes with U1 floor (revert-path alone).
    cutoverAt = AFTER_ROWS;
    const preFloor = await run(["check", "--issue", ISSUE, "--gates", "final-gates"]);
    expect(preFloor.rc).toBe(0);
    expect(preFloor.stdout).toContain("@floor\tpass\tU1\n");

    // Post-cutover: un-stamped prose lowering U2 -> U1 is ignored; issue stays at U2 and fails floor.
    cutoverAt = BEFORE_ROWS;
    const postFloorProse = await run(["check", "--issue", ISSUE, "--gates", "final-gates"]);
    expect(postFloorProse.rc).toBe(3);
    expect(postFloorProse.stdout).toContain("@floor\tunmet\tU2\n");
    expect(postFloorProse.stderr).toContain("prose grant retired at cutover");

    // Mismatched v3 stamp (impact=U0 on a U1 receipt) fails closed even pre-cutover alongside prose authorized!
    store[ISSUE]![2] = passRow("c-lower-wrong", {
      gate: "final-gates",
      schema: GATE_RECEIPT_SCHEMA_V3,
      user_impact: "U1",
      authorized: "alice asked: lower to U1",
      mandate: { ...STAMP, scope: gateLowerImpactScope("U0", ISSUE)! },
    });
    cutoverAt = AFTER_ROWS;
    const wrongLowerStamp = await run(["check", "--issue", ISSUE, "--gates", "final-gates"]);
    expect(wrongLowerStamp.rc).toBe(3);
    expect(wrongLowerStamp.stdout).toContain("@floor\tunmet\tU2\n");
    expect(wrongLowerStamp.stderr).toContain("does not cover gate:lower_impact");

    // Matching v3 gate:lower_impact stamp (role_eligible delegated child allowed, no prose) lowers U2 -> U1 past cutover!
    store[ISSUE]![2] = passRow("c-lower-v3", {
      gate: "final-gates",
      schema: GATE_RECEIPT_SCHEMA_V3,
      user_impact: "U1",
      mandate: { ...STAMP, scope: gateLowerImpactScope("U1", ISSUE)! },
    });
    cutoverAt = BEFORE_ROWS;
    const stampedLower = await run(["check", "--issue", ISSUE, "--gates", "final-gates"]);
    expect(stampedLower.rc).toBe(0);
    expect(stampedLower.stdout).toContain("@floor\tpass\tU1\n");

    // Direct unit boundary: effectiveClass fails closed when proseCutoverAt is set without receiptAt,
    // ignores cross-issue receipts on all transitions, and never lets SKIPPED/BLOCKING receipts lower cls.
    const directRes = effectiveClass(
      [u2Start.payload as unknown as GateReceipt, proseLower.payload as unknown as GateReceipt],
      { issue: ISSUE, proseCutoverAt: AFTER_ROWS },
    );
    expect(directRes.cls).toBe("U2");
    expect(directRes.ignored[0]?.reason).toBe("prose-grant-retired");

    const skippedLower = passRow("c-skip-lower", { gate: "plan-review", verdict: "SKIPPED", user_impact: "U0", authorized: "alice asked: skip" });
    const blockingLower = passRow("c-block-lower", { gate: "plan-review", verdict: "BLOCKING", user_impact: "U0", authorized: "alice asked: block" });
    const otherIssueU0 = passRow("c-other-issue", { issue: "ABC-99", gate: "understand-scope", user_impact: "U0" });
    const u1Start = passRow("c-u1", { gate: "understand-scope", user_impact: "U1" });
    expect(effectiveClass([u2Start.payload as unknown as GateReceipt, skippedLower.payload as unknown as GateReceipt], { issue: ISSUE }).cls).toBe("U2");
    expect(effectiveClass([u1Start.payload as unknown as GateReceipt, blockingLower.payload as unknown as GateReceipt, skippedLower.payload as unknown as GateReceipt, otherIssueU0.payload as unknown as GateReceipt], { issue: ISSUE }).cls).toBe("U1");
    expect(effectiveClass([blockingLower.payload as unknown as GateReceipt], { issue: ISSUE }).cls).toBeUndefined();
    const humanBefore = RUNGS[0];
    expect(
      mergeDoor({
        defineFuture: undefined,
        classed: [u2Start.payload as unknown as GateReceipt, blockingLower.payload as unknown as GateReceipt],
        issue: ISSUE,
        policy: { ceilings: { U2: humanBefore } },
        posture: "strict",
        crossings: ["auth"],
      }),
    ).toEqual({ door: "one-way", source: `rung ${humanBefore} (U2:auth)` });

    // 2. judgeImpact (`impact.ts`) through `checkGates` via `gateHandler` with `changeImpact`:
    const runWithDefaults = async (argv: string[], defaults: GateDefaults) => {
      let stdout = "";
      let stderr = "";
      try {
        const rc = await gateHandler(defaults, { home, cwd: workdir, now: () => NOW, sleep: async () => undefined, jitter: () => 0 })(argv, {
          erisDir: REPO,
          env: { ...baseEnv(), ERIS_YAKS_TOKEN: LOGIN, ERIS_YAKS_URL: `http://127.0.0.1:${server.port}` },
          format: "text",
          stdout: { write: (s: string) => ((stdout += s), true) },
          stderr: { write: (s: string) => ((stderr += s), true) },
        });
        return { rc, stdout, stderr };
      } catch (e) {
        if (e instanceof CliExit) return { rc: e.code, stdout, stderr };
        throw e;
      }
    };
    const impactDefaults: GateDefaults = { changeImpact: async () => ({ floor: "U1", ingress: [], refusals: [], reason: "door reaches api" }) };
    const waivedEvidence = [{ kind: "text", content: "impact-floor-waived: U1", sha256: sha256Hex("impact-floor-waived: U1") }];
    store = {
      [ISSUE]: [
        passRow("c-imp-prose", { gate: "final-gates", user_impact: "U0", authorized: "alice asked: waive U1", evidence: waivedEvidence }, "2026-11-18T12:00:05.000Z"),
      ],
    };
    cutoverAt = AFTER_ROWS;
    expect((await runWithDefaults(["check", "--issue", ISSUE, "--gates", "final-gates"], impactDefaults)).rc).toBe(0);

    cutoverAt = BEFORE_ROWS;
    const postImpProse = await runWithDefaults(["check", "--issue", ISSUE, "--gates", "final-gates"], impactDefaults);
    expect(postImpProse.rc).toBe(3);
    expect(postImpProse.stdout).toContain("@impact\tbelow\tU1\n");

    // Mismatched v3 stamp fails closed pre-cutover even alongside prose authorized.
    store[ISSUE]![0] = passRow("c-imp-wrong", {
      gate: "final-gates",
      schema: GATE_RECEIPT_SCHEMA_V3,
      user_impact: "U0",
      authorized: "alice asked: waive U1",
      evidence: waivedEvidence,
      mandate: { ...STAMP, scope: gateLowerImpactScope("U1", ISSUE)! },
    });
    cutoverAt = AFTER_ROWS;
    expect((await runWithDefaults(["check", "--issue", ISSUE, "--gates", "final-gates"], impactDefaults)).rc).toBe(3);

    // Matching v3 gate:lower_impact (impact=U0) + impact-floor-waived: U1 passes past cutover.
    store[ISSUE]![0] = passRow("c-imp-v3", {
      gate: "final-gates",
      schema: GATE_RECEIPT_SCHEMA_V3,
      user_impact: "U0",
      evidence: waivedEvidence,
      mandate: { ...STAMP, scope: gateLowerImpactScope("U0", ISSUE)! },
    });
    cutoverAt = BEFORE_ROWS;
    const stampedImp = await runWithDefaults(["check", "--issue", ISSUE, "--gates", "final-gates"], impactDefaults);
    expect(stampedImp.rc).toBe(0);
    expect(stampedImp.stdout).toContain("@impact\tpass\tU1\n");

    // 3. `effectiveClassForHead` + `lockState` on `checkUnlock` AND human-before `door-signoff` head binding in `checkGates`:
    const HUMAN_BEFORE = RUNGS[0];
    const d = realpathSync(mkdtempSync(join(sandbox, "shop-full-")));
    write(d, ".claude/surfaces.yml", "surfaces:\n  auth:\n    paths:\n      - src/auth/**\n    one_way_unlock:\n      merge: [adversarial-review]\n    ledger: ABC-90\n");
    write(d, "src/auth/login.ts", "export const a = 1;\n");
    write(d, "plan.md", "# plan\n");
    git(d, "init", "-q", "-b", "main");
    git(d, "remote", "add", "origin", "git@github.com:acme/shop.git");
    git(d, "add", "-A");
    git(d, "commit", "-q", "-m", "base");
    git(d, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(d, "checkout", "-q", "-b", "feat");
    write(d, "src/auth/login.ts", "export const a = 2;\n");
    git(d, "add", "-A");
    git(d, "commit", "-q", "-m", "change-1");
    const c1 = git(d, "rev-parse", "HEAD");
    write(d, "src/auth/login.ts", "export const a = 3;\n");
    git(d, "add", "-A");
    git(d, "commit", "-q", "-m", "change-2");
    const c2 = git(d, "rev-parse", "HEAD");
    write(d, "thoughts/note.md", "# note\n");
    git(d, "add", "-A");
    git(d, "commit", "-q", "-m", "notes-only");
    const c3 = git(d, "rev-parse", "HEAD");

    const epRes = gatesEndpoint(`http://127.0.0.1:${server.port}`, LOGIN);
    if (!epRes.ok) throw new Error(epRes.failure.what);
    const planGit = (commit: string) => ({ _tag: "git" as const, repo: "acme/shop", ref: "feat", commit, path: "plan.md", sha256: planSha });
    const doc = readDoctrine(`active: steady\n\n## steady\nSteady\n\n\`\`\`yaml\npolicy:\n  signoff:\n    unlock: on\n  ceilings:\n    U2: ${HUMAN_BEFORE}\n\`\`\`\n`);

    const runUnlock = async () => {
      let stdout = "";
      try {
        gh.list([[1, c3, [c3]]]);
        await checkUnlock({
          ep: epRes.value,
          issue: ISSUE,
          action: "merge",
          base: "main",
          headSha: c3,
          registry: ".claude/surfaces.yml",
          cwd: d,
          g: memoReads(liveGit({ ...process.env, PATH: gh.path })),
          doctrine: { file: "doctrine.md", read: doc },
          now: NOW,
          readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
          out: (l) => void (stdout += `${l}\n`),
          warn: () => {},
        });
        return { rc: 0, stdout };
      } catch (e) {
        if (e instanceof GateFailure) return { rc: e.failure.exit, stdout, what: e.failure.what };
        throw e;
      }
    };

    // 3a. Post-cutover prose lowering U2 -> U1 cannot flip mergeDoor from one-way to two-way; matching v3 gate:lower_impact does.
    store = {
      [ISSUE]: [
        passRow("c-m-u2", { gate: "understand-scope", user_impact: "U2", artifact: planGit(c3) }, "2026-11-18T12:00:00.000Z"),
        passRow("c-m-prose", { gate: "final-gates", user_impact: "U1", artifact: planGit(c3), authorized: "alice asked: lower" }, "2026-11-18T12:00:05.000Z"),
      ],
      "ABC-90": [],
    };
    cutoverAt = BEFORE_ROWS;
    const proseUnlock = await runUnlock();
    expect(proseUnlock.rc).toBe(3);
    expect(proseUnlock.stdout).toContain(`@door\tone-way\trung ${HUMAN_BEFORE} (U2:auth)\n`);

    store[ISSUE]![1] = passRow("c-m-v3", {
      gate: "final-gates",
      schema: GATE_RECEIPT_SCHEMA_V3,
      user_impact: "U1",
      artifact: planGit(c3),
      mandate: { ...STAMP, scope: gateLowerImpactScope("U1", ISSUE)! },
    });
    const stampedDoorUnlock = await runUnlock();
    expect(stampedDoorUnlock.rc).toBe(0);
    expect(stampedDoorUnlock.stdout).toContain(`@door\ttwo-way\trung ${AUTO} (U1:auth)\n`);
    expect(stampedDoorUnlock.stdout).toContain("@unlock\tnot-needed\tmerge\n");

    // 3b. Post-cutover prose surface-lock lift stays LOCKED in lockState + checkUnlock; direct-root v3 surface:unlock lifts it (delegated child stays locked).
    const lockRow = passRow("c-lock", { issue: "ABC-90", gate: "surface-lock", verdict: "PASS", authorized: "alice asked: halt", evidence: [{ kind: "text", content: "locked auth: incident", sha256: sha256Hex("locked auth: incident") }] }, "2026-11-18T12:00:01.000Z");
    const proseLift = passRow("c-lift-prose", { issue: "ABC-90", gate: "surface-lock", verdict: "AMENDED", authorized: "alice asked: resume", evidence: [{ kind: "text", content: "lifted auth: ok", sha256: sha256Hex("lifted auth: ok") }] }, "2026-11-18T12:00:06.000Z");
    store["ABC-90"] = [lockRow, proseLift];
    cutoverAt = BEFORE_ROWS;
    const lockedProse = await runUnlock();
    expect(lockedProse.rc).toBe(3);
    expect(lockedProse.stdout).toContain("@lock\tlocked\tauth\n");

    // Pre-cutover prose lift still opens lock.
    cutoverAt = AFTER_ROWS;
    expect((await runUnlock()).stdout).toContain("@lock\topen\tauth\n");

    // Delegated child v3 surface:unlock stays LOCKED even with prose pre-cutover!
    store["ABC-90"] = [
      lockRow,
      passRow("c-lift-child", {
        issue: "ABC-90",
        schema: GATE_RECEIPT_SCHEMA_V3,
        gate: "surface-lock",
        verdict: "AMENDED",
        authorized: "alice asked: resume",
        mandate: { ...STAMP, scope: surfaceUnlockScope("auth", "ABC-90")! },
      }, "2026-11-18T12:00:06.000Z"),
    ];
    cutoverAt = AFTER_ROWS;
    expect((await runUnlock()).stdout).toContain("@lock\tlocked\tauth\n");

    // Direct-root v3 surface:unlock lifts lock post-cutover, while wrong surface stays locked.
    store["ABC-90"] = [
      lockRow,
      passRow("c-lift-wrong-surf", {
        issue: "ABC-90",
        schema: GATE_RECEIPT_SCHEMA_V3,
        gate: "surface-lock",
        verdict: "AMENDED",
        mandate: { ...rootStamp, scope: surfaceUnlockScope("secrets", "ABC-90")! },
      }, "2026-11-18T12:00:06.000Z"),
    ];
    cutoverAt = BEFORE_ROWS;
    expect((await runUnlock()).stdout).toContain("@lock\tlocked\tauth\n");
    expect(lockState("ABC-90", [{ id: "c1", createdAt: lockRow.created_at, version: "v2", payload: lockRow.payload }, { id: "c2", createdAt: "2026-11-18T12:00:06.000Z", version: "v2", payload: store["ABC-90"]![1]!.payload }], { proseCutoverAt: BEFORE_ROWS }).locked).toBe(true);

    store["ABC-90"] = [
      lockRow,
      passRow("c-lift-v3", {
        issue: "ABC-90",
        schema: GATE_RECEIPT_SCHEMA_V3,
        gate: "surface-lock",
        verdict: "AMENDED",
        mandate: { ...rootStamp, scope: surfaceUnlockScope("auth", "ABC-90")! },
      }, "2026-11-18T12:00:06.000Z"),
    ];
    cutoverAt = BEFORE_ROWS;
    const liftedV3 = await runUnlock();
    expect(liftedV3.rc).toBe(0);
    expect(liftedV3.stdout).toContain("@lock\topen\tauth\n");

    // 4. Human-before `door-signoff` head binding in `checkGates`:
    const ladder = join(workdir, "head-ladder.yaml");
    writeFileSync(ladder, `classes:\n  U0: ${HUMAN_BEFORE}\n`);
    cutoverAt = undefined;
    const runInRepo = async (argv: string[]) => {
      let stdout = "";
      let stderr = "";
      try {
        const rc = await gateHandler({}, { home, cwd: d, now: () => NOW, sleep: async () => undefined, jitter: () => 0 })(argv, {
          erisDir: REPO,
          env: { ...baseEnv(), ERIS_YAKS_TOKEN: LOGIN, ERIS_YAKS_URL: `http://127.0.0.1:${server.port}` },
          format: "text",
          stdout: { write: (s: string) => ((stdout += s), true) },
          stderr: { write: (s: string) => ((stderr += s), true) },
        });
        return { rc, stdout, stderr };
      } catch (e) {
        if (e instanceof CliExit) return { rc: e.code, stdout, stderr };
        throw e;
      }
    };

    // Stale committed git sign-off at c1 fails as stale-head when checked in repo at c3 (code changed in c2).
    const doorU0Ev = [{ kind: "text" as const, content: "door: U0", sha256: sha256Hex("door: U0") }];
    store = {
      [ISSUE]: [
        passRow("c-r0-final", { gate: "final-gates", user_impact: "U0", artifact: planGit(c3) }),
        passRow("c-r0-stale", { gate: "door-signoff", authorized: "alice asked: ship", evidence: doorU0Ev, artifact: planGit(c1) }),
      ],
    };
    const staleCheckout = await runInRepo(["check", "--issue", ISSUE, "--gates", "final-gates", "--ladder", ladder]);
    expect(staleCheckout.rc).toBe(3);
    expect(staleCheckout.stderr).toContain("not bound to the target head");
    expect(staleCheckout.stderr).toContain("stale-head");

    // Sign-off at c2 passes at c3 because c2..c3 changed only thoughts/ gate notes.
    store[ISSUE]![1] = passRow("c-r0-bound", { gate: "door-signoff", authorized: "alice asked: ship", evidence: doorU0Ev, artifact: planGit(c2) });
    expect((await runInRepo(["check", "--issue", ISSUE, "--gates", "final-gates", "--ladder", ladder])).rc).toBe(0);
    expect((await runInRepo(["check", "--issue", ISSUE, "--gates", "final-gates", "--ladder", ladder, "--head-sha", c3])).rc).toBe(0);

    // File-artifact sign-off passes without --head-sha, but fails closed as stale-head when explicit --head-sha (or non-40-hex --head-sha) is supplied.
    store[ISSUE]![1] = passRow("c-r0-file", { gate: "door-signoff", authorized: "alice asked: ship", evidence: doorU0Ev });
    expect((await runInRepo(["check", "--issue", ISSUE, "--gates", "final-gates", "--ladder", ladder])).rc).toBe(0);
    const fileWithHead = await runInRepo(["check", "--issue", ISSUE, "--gates", "final-gates", "--ladder", ladder, "--head-sha", c3]);
    expect(fileWithHead.rc).toBe(3);
    expect(fileWithHead.stderr).toContain("stale-head");
    const symbolicHead = await runInRepo(["check", "--issue", ISSUE, "--gates", "final-gates", "--ladder", ladder, "--head-sha", "HEAD"]);
    expect(symbolicHead.rc).toBe(3);
    expect(symbolicHead.stderr).toContain("not a full 40-hex commit sha");

    // 5. `mandate_active: true` without `prose_cutover_at` keeps prose surface-lock lifts locked, refuses prose unlock door-signoff, and refuses prose U2 -> U1 mergeDoor downgrade in checkUnlock.
    cutoverAt = undefined;
    mandateActive = true;
    store = {
      [ISSUE]: [
        passRow("c-m-u1", { gate: "understand-scope", user_impact: "U1", artifact: planGit(c3) }, "2026-11-18T12:00:00.000Z"),
      ],
      "ABC-90": [lockRow, proseLift],
    };
    const mandateLocked = await runUnlock();
    expect(mandateLocked.rc).toBe(3);
    expect(mandateLocked.stdout).toContain("@lock\tlocked\tauth\n");

    // Prose U2 -> U1 downgrade + prose door-signoff both fail closed under mandate_active: true without prose_cutover_at.
    store = {
      [ISSUE]: [
        passRow("c-m-u2", { gate: "understand-scope", user_impact: "U2", artifact: planGit(c3) }, "2026-11-18T12:00:00.000Z"),
        passRow("c-m-prose-low", { gate: "final-gates", user_impact: "U1", artifact: planGit(c3), authorized: "alice asked: lower" }, "2026-11-18T12:00:05.000Z"),
        passRow(
          "c-m-prose-sign",
          {
            gate: "door-signoff",
            artifact: planGit(c3),
            evidence: [{ kind: "text", content: "door: merge", sha256: sha256Hex("door: merge") }],
            authorized: "alice asked: merge",
          },
          "2026-11-18T12:00:06.000Z",
        ),
      ],
      "ABC-90": [],
    };
    const mandateDowngrade = await runUnlock();
    expect(mandateDowngrade.rc).toBe(3);
    expect(mandateDowngrade.stdout).toContain(`@door\tone-way\trung ${HUMAN_BEFORE} (U2:auth)\n`);
    expect(mandateDowngrade.stdout).toContain("door-signoff\tprose-grant-retired\tPASS\n");
    mandateActive = undefined;
  });

  // admits: integration: bleed-reducing must require human/Mandate authorization (humanGrantGap) before lifting a human-before door, and multiple human-before surface crossings must require passing, head-bound door-signoff coverage for EVERY human-before door (supporting distinct v3 stamps, dual-line pre-cutover prose, and blanket/targeted BLOCKING revocation).
  it("authorizes bleed-reducing lifts via humanGrantGap and enforces multi-door human-before door-signoff coverage across all crossed doors", async () => {
    const HUMAN_BEFORE = RUNGS[0];
    const HUMAN_AFTER = RUNGS[1];
    const planSha = sha256Hex("# plan\n");
    const rootStamp = { ...STAMP, id: STAMP.root_id };
    const passRow = (commentId: string, payload: Record<string, unknown>, createdAt = at()): StoredRow => ({
      comment_id: commentId,
      created_at: createdAt,
      marker_version: "v2",
      payload: {
        schema: "gate-receipt@v2",
        gate: "final-gates",
        issue: ISSUE,
        verdict: "PASS",
        artifact: { _tag: "file", path: join(workdir, "plan.md"), sha256: planSha },
        actor: "op@example.com",
        evidence: [],
        recorded_at: "2026-11-18T12:00:00.000Z",
        ...payload,
      },
      record_sha256: "",
    });
    const runWithDefaults = async (argv: string[], defaults: GateDefaults = {}, cwd = workdir) => {
      let stdout = "";
      let stderr = "";
      try {
        const rc = await gateHandler(defaults, { home, cwd, now: () => NOW, sleep: async () => undefined, jitter: () => 0 })(argv, {
          erisDir: REPO,
          env: { ...baseEnv(), ERIS_YAKS_TOKEN: LOGIN, ERIS_YAKS_URL: `http://127.0.0.1:${server.port}` },
          format: "text",
          stdout: { write: (s: string) => ((stdout += s), true) },
          stderr: { write: (s: string) => ((stderr += s), true) },
        });
        return { rc, stdout, stderr };
      } catch (e) {
        if (e instanceof CliExit) return { rc: e.code, stdout, stderr };
        throw e;
      }
    };

    // --- Part A: bleed-reducing human-before lift authorization ---
    const bleedLadder = join(workdir, "bleed-ladder.yaml");
    writeFileSync(bleedLadder, `classes:\n  U0: ${HUMAN_BEFORE}\n`);
    const bleedDoc = join(workdir, "bleed-doctrine.md");
    writeFileSync(bleedDoc, `active: stop-bleeding\n\n## stop-bleeding\nStop\n\n\`\`\`yaml\npolicy:\n  lifts:\n    U0: ${HUMAN_AFTER}\n\`\`\`\n`);
    const checkBleed = () => runWithDefaults(["check", "--issue", ISSUE, "--gates", "final-gates", "--ladder", bleedLadder, "--doctrine", bleedDoc]);

    // Bare (agent self-recorded), doctrine:, and repo: bleed-reducing PASS do NOT lift the human-before rung.
    for (const badAuth of [undefined, "doctrine:stop-bleeding", NO_ERIS_YAML_GRANT]) {
      store = {
        [ISSUE]: [
          passRow("c-fg", { user_impact: "U0" }),
          passRow("c-br", { gate: "bleed-reducing", ...(badAuth !== undefined ? { authorized: badAuth } : {}) }),
        ],
      };
      const res = await checkBleed();
      expect(res.rc, String(badAuth)).toBe(3);
      expect(res.stdout, String(badAuth)).toContain(`@door\t${HUMAN_BEFORE}\tU0\n`);
      expect(res.stderr, String(badAuth)).toContain("WARN bleed-reducing: ignored");
    }

    // Pre-cutover prose human grant on bleed-reducing lifts U0 from human-before -> human-after (passes without door-signoff).
    store = {
      [ISSUE]: [
        passRow("c-fg", { user_impact: "U0" }),
        passRow("c-br-human", { gate: "bleed-reducing", authorized: "alice asked: stop prod bleed" }, "2026-11-18T12:00:05.000Z"),
      ],
    };
    cutoverAt = AFTER_ROWS;
    mandateActive = false;
    const preLift = await checkBleed();
    expect(preLift.rc).toBe(0);
    expect(preLift.stdout).toContain(`@door\t${HUMAN_AFTER}\tU0\n`);

    // Post-cutover prose OR mandate_active: true without cutover refuses prose bleed-reducing lift (stays human-before, exit 3).
    cutoverAt = BEFORE_ROWS;
    expect((await checkBleed()).rc).toBe(3);
    cutoverAt = undefined;
    mandateActive = true;
    const mandateProse = await checkBleed();
    expect(mandateProse.rc).toBe(3);
    expect(mandateProse.stderr).toContain("prose-grant-retired");

    // Delegated child v3 stamp and wrong-door v3 stamp fail closed; direct-root v3 door:signoff (door=bleed-reducing) lifts human-before -> human-after.
    store[ISSUE]![1] = passRow("c-br-child", {
      gate: "bleed-reducing",
      schema: GATE_RECEIPT_SCHEMA_V3,
      mandate: { ...STAMP, scope: doorSignoffScope("bleed-reducing", ISSUE)! },
    });
    expect((await checkBleed()).rc).toBe(3);

    store[ISSUE]![1] = passRow("c-br-wrong", {
      gate: "bleed-reducing",
      schema: GATE_RECEIPT_SCHEMA_V3,
      mandate: { ...rootStamp, scope: doorSignoffScope("U0", ISSUE)! },
    });
    expect((await checkBleed()).rc).toBe(3);

    store[ISSUE]![1] = passRow("c-br-v3", {
      gate: "bleed-reducing",
      schema: GATE_RECEIPT_SCHEMA_V3,
      mandate: { ...rootStamp, scope: doorSignoffScope("bleed-reducing", ISSUE)! },
    });
    const stampedLift = await checkBleed();
    expect(stampedLift.rc).toBe(0);
    expect(stampedLift.stdout).toContain(`@door\t${HUMAN_AFTER}\tU0\n`);

    // --- Part B: Multi-door human-before crossing enforcement ---
    mandateActive = false;
    cutoverAt = undefined;
    const multiLadder = join(workdir, "multi-door-ladder.yaml");
    writeFileSync(multiLadder, `classes:\n  U1:auth: ${HUMAN_BEFORE}\n  U1:secrets: ${HUMAN_BEFORE}\n`);
    const rubric = join(workdir, "burden.yaml");
    writeFileSync(rubric, "surfaces:\n  auth: [text]\n  secrets: [text]\n");
    const burdenDefaults: GateDefaults = {
      burdenSurfaces: async () => ({ changed: ["src/a.ts", "src/s.ts"], surfaces: ["secrets", "auth"], known: ["auth", "secrets"] }),
    };
    const burdenEv = [{ kind: "text", content: "audit note", sha256: sha256Hex("audit note") }];
    const checkMulti = (extra: string[] = [], cwd = workdir) =>
      runWithDefaults(
        ["check", "--issue", ISSUE, "--gates", "final-gates", "--ladder", multiLadder, "--burden", rubric, "--base", "main", ...extra],
        burdenDefaults,
        cwd,
      );

    // 1. Signing ONLY U1:auth must fail citing U1:secrets, and @door lists both human-before doors.
    const authOnlyEv = [{ kind: "text", content: "door: U1:auth", sha256: sha256Hex("door: U1:auth") }];
    const bothEv = [{ kind: "text", content: "door: U1:auth\ndoor: U1:secrets", sha256: sha256Hex("door: U1:auth\ndoor: U1:secrets") }];
    store = {
      [ISSUE]: [
        passRow("c-fg", { user_impact: "U1", evidence: burdenEv }),
        passRow("c-rev", { gate: "revert-path" }),
        passRow("c-ds-auth", { gate: "door-signoff", authorized: "alice asked: sign auth", evidence: authOnlyEv }),
      ],
    };
    const partial = await checkMulti();
    expect(partial.rc).toBe(3);
    expect(partial.stdout).toContain(`@door\t${HUMAN_BEFORE}\tU1:auth,U1:secrets\n`);
    expect(partial.stderr).toContain(`door ${HUMAN_BEFORE} (U1:secrets)`);
    expect(partial.stderr).not.toContain(`door ${HUMAN_BEFORE} (U1:auth)`);

    // 2. Single pre-cutover prose sign-off naming BOTH doors passes.
    store[ISSUE]![2] = passRow("c-ds-both", { gate: "door-signoff", authorized: "alice asked: sign both", evidence: bothEv });
    expect((await checkMulti()).rc).toBe(0);

    // 3. Post-cutover: two distinct direct-root v3 door:signoff stamps (one for U1:auth, one for U1:secrets) BOTH pass;
    //    only one fails closed even if the v3 receipt carries a prose line naming the other door!
    cutoverAt = BEFORE_ROWS;
    const v3AuthWithProseSecrets = passRow("c-ds-v3-auth", {
      gate: "door-signoff",
      schema: GATE_RECEIPT_SCHEMA_V3,
      evidence: [{ kind: "text", content: "door: U1:secrets", sha256: sha256Hex("door: U1:secrets") }],
      mandate: { ...rootStamp, scope: doorSignoffScope("U1:auth", ISSUE)! },
    });
    const v3Secrets = passRow("c-ds-v3-secrets", {
      gate: "door-signoff",
      schema: GATE_RECEIPT_SCHEMA_V3,
      mandate: { ...rootStamp, scope: doorSignoffScope("U1:secrets", ISSUE)! },
    });
    store[ISSUE] = [passRow("c-fg", { user_impact: "U1", evidence: burdenEv }), passRow("c-rev", { gate: "revert-path" }), v3AuthWithProseSecrets];
    const singleV3 = await checkMulti();
    expect(singleV3.rc).toBe(3);
    expect(singleV3.stderr).toContain(`door ${HUMAN_BEFORE} (U1:secrets)`);

    store[ISSUE].push(v3Secrets);
    expect((await checkMulti()).rc).toBe(0);

    // 4. Targeted BLOCKING (door: U1:secrets) and blanket BLOCKING both revoke sign-off and fail closed.
    store[ISSUE].push(
      passRow("c-ds-block-secrets", {
        gate: "door-signoff",
        verdict: "BLOCKING",
        evidence: [{ kind: "text", content: "door: U1:secrets", sha256: sha256Hex("door: U1:secrets") }],
      }),
    );
    const targetedRevoke = await checkMulti();
    expect(targetedRevoke.rc).toBe(3);
    expect(targetedRevoke.stderr).toContain(`door ${HUMAN_BEFORE} (U1:secrets)`);
    expect(targetedRevoke.stderr).not.toContain(`door ${HUMAN_BEFORE} (U1:auth)`);

    store[ISSUE].pop();
    store[ISSUE].push(passRow("c-ds-block-all", { gate: "door-signoff", verdict: "BLOCKING" }));
    const blanketRevoke = await checkMulti();
    expect(blanketRevoke.rc).toBe(3);
    expect(blanketRevoke.stderr).toContain(`door ${HUMAN_BEFORE} (U1:auth)`);
    expect(blanketRevoke.stderr).toContain(`door ${HUMAN_BEFORE} (U1:secrets)`);

    // 5. Head binding per human-before door: U1:auth at stale commit m1 + U1:secrets at fresh commit m2 fails closed citing stale-head on U1:auth.
    const repoMulti = realpathSync(mkdtempSync(join(sandbox, "multi-head-")));
    write(repoMulti, "plan.md", "# plan\n");
    write(repoMulti, "src/a.ts", "export const a = 1;\n");
    git(repoMulti, "init", "-q", "-b", "main");
    git(repoMulti, "remote", "add", "origin", "git@github.com:acme/multi.git");
    git(repoMulti, "add", "-A");
    git(repoMulti, "commit", "-q", "-m", "base");
    const m1 = git(repoMulti, "rev-parse", "HEAD");
    write(repoMulti, "src/a.ts", "export const a = 2;\n");
    git(repoMulti, "add", "-A");
    git(repoMulti, "commit", "-q", "-m", "code");
    const m2 = git(repoMulti, "rev-parse", "HEAD");
    const gitArt = (commit: string) => ({ _tag: "git" as const, repo: "acme/multi", ref: "main", commit, path: "plan.md", sha256: planSha });

    store[ISSUE] = [
      passRow("c-fg", { user_impact: "U1", evidence: burdenEv, artifact: gitArt(m2) }),
      passRow("c-rev", { gate: "revert-path", artifact: gitArt(m2) }),
      passRow("c-v3-auth-stale", {
        gate: "door-signoff",
        schema: GATE_RECEIPT_SCHEMA_V3,
        artifact: gitArt(m1),
        mandate: { ...rootStamp, scope: doorSignoffScope("U1:auth", ISSUE)! },
      }),
      passRow("c-v3-sec-fresh", {
        gate: "door-signoff",
        schema: GATE_RECEIPT_SCHEMA_V3,
        artifact: gitArt(m2),
        mandate: { ...rootStamp, scope: doorSignoffScope("U1:secrets", ISSUE)! },
      }),
    ];
    const staleOneDoor = await checkMulti(["--head-sha", m2], repoMulti);
    expect(staleOneDoor.rc).toBe(3);
    expect(staleOneDoor.stderr).toContain(`door ${HUMAN_BEFORE} (U1:auth)`);
    expect(staleOneDoor.stderr).toContain("stale-head");
    expect(staleOneDoor.stderr).not.toContain(`door ${HUMAN_BEFORE} (U1:secrets)`);

    // 6. Tampered inline digest on a BLOCKING door-signoff must act as blanket revocation (fail closed with bad-digest) instead of skipping doors.
    cutoverAt = undefined;
    mandateActive = false;
    store[ISSUE] = [
      passRow("c-fg", { user_impact: "U1", evidence: burdenEv }),
      passRow("c-rev", { gate: "revert-path" }),
      passRow("c-ds-both", { gate: "door-signoff", authorized: "alice asked: sign both", evidence: bothEv }),
      passRow("c-ds-tampered-block", {
        gate: "door-signoff",
        verdict: "BLOCKING",
        evidence: [{ kind: "text", content: "door: U1:other", sha256: sha256Hex("original blanket block") }],
      }),
    ];
    const tamperedBlock = await checkMulti();
    expect(tamperedBlock.rc).toBe(3);
    expect(tamperedBlock.stderr).toContain("bad-digest");

    // 7. mandate_active: true (even with prose_cutover_at unset) refuses prose human-before door-signoff and prose unlock door-signoff / impact downgrade!
    store[ISSUE] = [
      passRow("c-fg", { user_impact: "U1", evidence: burdenEv }),
      passRow("c-rev", { gate: "revert-path" }),
      passRow("c-ds-both", { gate: "door-signoff", authorized: "alice asked: sign both", evidence: bothEv }),
    ];
    cutoverAt = undefined;
    mandateActive = true;
    const mandateDoorProse = await checkMulti();
    expect(mandateDoorProse.rc).toBe(3);
    expect(mandateDoorProse.stderr).toContain("prose-grant-retired");

    // 8. Head-binding on bleed-reducing: stale commit bleed-reducing receipt does NOT lift human-before door when --head-sha is at m2.
    mandateActive = false;
    store[ISSUE] = [
      passRow("c-fg", { user_impact: "U0", artifact: gitArt(m2) }),
      passRow("c-br-stale", { gate: "bleed-reducing", authorized: "alice asked: stop bleed", artifact: gitArt(m1) }),
    ];
    const staleBleed = await runWithDefaults(
      ["check", "--issue", ISSUE, "--gates", "final-gates", "--ladder", bleedLadder, "--doctrine", bleedDoc, "--head-sha", m2],
      {},
      repoMulti,
    );
    expect(staleBleed.rc).toBe(3);
    expect(staleBleed.stdout).toContain(`@door\t${HUMAN_BEFORE}\tU0\n`);
    expect(staleBleed.stderr).toContain("stale-head");
  });

  // admits: integration: when Mandate or prose cutover is active (mandate_active: true, server Date >= cutover, skewed local clock, missing/malformed Date, or prior receipt past cutover), eris gate record must refuse prose-only passing door-signoff and other cutover gates (surface-widen, bleed-reducing, remediate PASS, and prose impact lowering) before uploading or posting, naming exact eris mandate request and eris gate record --mandate commands, while preserving genuine pre-cutover prose, --mandate, BLOCKING, and remediate AMENDED.
  it("refuses prose-only door-signoff and cutover gates on record under Mandate or prose cutover with exact mandate commands", async () => {
    /** When recordGate allows prose-only --authorized writes past cutover or under mandate_active, it posts useless PASS receipts that check and --unlock immediately reject as prose-grant-retired — observed at exit 3, slug, empty POST delta, and exact command lines on stderr. */
    const git = (cwd: string, ...args: string[]) => {
      const r = Bun.spawnSync(["git", "-c", "user.email=t@example.com", "-c", "user.name=T", "-c", "commit.gpgsign=false", ...args], {
        cwd,
        env: { PATH: process.env.PATH, HOME: home },
      });
      if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
      return r.stdout.toString().trim();
    };
    const repo = realpathSync(mkdtempSync(join(sandbox, "repo-cutover-record-")));
    git(repo, "init", "-q", "-b", "main");
    git(repo, "remote", "add", "origin", "https://github.com/acme/app.git");
    writeFileSync(join(repo, "signoff.md"), "# sign-off\n");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "init");
    git(repo, "update-ref", "refs/remotes/origin/main", git(repo, "rev-parse", "HEAD"));

    const runIn = async (
      args: string[],
      opts?: { readonly cwd?: string; readonly now?: Date; readonly fetch?: typeof globalThis.fetch; readonly defaults?: GateDefaults; readonly env?: Record<string, string> },
    ) => {
      let stdout = "";
      let stderr = "";
      const handler = gateHandler(opts?.defaults ?? {}, {
        cwd: opts?.cwd ?? repo,
        home,
        now: () => opts?.now ?? NOW,
        sleep: async () => undefined,
        jitter: () => 0,
        ...(opts?.fetch !== undefined ? { fetch: opts.fetch } : {}),
      });
      let rc: number;
      try {
        rc = await handler(args, {
          erisDir: REPO,
          env: { ...baseEnv(), ERIS_YAKS_TOKEN: LOGIN, ERIS_YAKS_URL: `http://127.0.0.1:${server.port}`, ...(opts?.env ?? {}) },
          stdout: { write: (s: string) => ((stdout += s), true) },
          stderr: { write: (s: string) => ((stderr += s), true) },
          format: "text",
        });
      } catch (e) {
        if (!(e instanceof CliExit)) throw e;
        rc = e.code;
      }
      return { rc, stdout, stderr };
    };

    const mergeScope = doorSignoffScope("merge", ISSUE)!;
    const mergeReq = `eris mandate request --scope "${mergeScope}" --wait`;
    const mergeRec = `eris gate record door-signoff --issue ${ISSUE} --verdict PASS --artifact <committed-note-on-pr-branch> --evidence "door: merge" --mandate <handle>`;

    // 1. mandate_active: true (even with prose_cutover_at unset): refuses prose door-signoff PASS with 0 POSTs and exact commands.
    mandateActive = true;
    cutoverAt = undefined;
    const before1 = posts().length;
    const underMandate = await runIn([
      "record",
      "door-signoff",
      "--issue",
      ISSUE,
      "--verdict",
      "PASS",
      "--artifact",
      "signoff.md",
      "--evidence",
      "door: merge",
      "--authorized",
      "alice asked: merge it",
      "--actor",
      "alice@example.com",
    ]);
    expect(underMandate.rc).toBe(3);
    expect(underMandate.stdout).toBe("");
    expect(underMandate.stderr).toContain("slug: gate-door-signoff-unauthorized");
    expect(underMandate.stderr).toContain("prose-grant-retired");
    expect(underMandate.stderr).toContain(mergeReq);
    expect(underMandate.stderr).toContain(mergeRec);
    expect(posts().length).toBe(before1);

    // 1b. Hard-rule door-signoff preserves --evidence "hard-rule: foreign-deploy" and door=deploy scope.
    const deployScope = doorSignoffScope("deploy", ISSUE)!;
    const hardRuleRefused = await runIn([
      "record",
      "door-signoff",
      "--issue",
      ISSUE,
      "--verdict",
      "PASS",
      "--artifact",
      "signoff.md",
      "--evidence",
      "door: deploy",
      "--evidence",
      "hard-rule: foreign-deploy",
      "--authorized",
      "alice asked: deploy",
      "--actor",
      "alice@example.com",
    ]);
    expect(hardRuleRefused.rc).toBe(3);
    expect(hardRuleRefused.stderr).toContain("slug: gate-door-signoff-unauthorized");
    expect(hardRuleRefused.stderr).toContain(`eris mandate request --scope "${deployScope}" --wait`);
    expect(hardRuleRefused.stderr).toContain('--evidence "door: deploy" --evidence "hard-rule: foreign-deploy" --mandate <handle>');
    expect(posts().length).toBe(before1);

    // 1c. Non-unlock door (U1:auth) and missing/multi/bearer door lines fail closed without echoing unsafe door values.
    const authDoorScope = doorSignoffScope("U1:auth", ISSUE)!;
    const authDoor = await runIn([
      "record",
      "door-signoff",
      "--issue",
      ISSUE,
      "--verdict",
      "PASS",
      "--artifact",
      "signoff.md",
      "--evidence",
      "door: U1:auth",
      "--authorized",
      "alice asked: approve auth",
      "--actor",
      "alice@example.com",
    ]);
    expect(authDoor.rc).toBe(3);
    expect(authDoor.stderr).toContain(`eris mandate request --scope "${authDoorScope}" --wait`);
    expect(authDoor.stderr).toContain(`--evidence "door: U1:auth" --mandate <handle>`);

    const multiDoor = await runIn([
      "record",
      "door-signoff",
      "--issue",
      ISSUE,
      "--verdict",
      "PASS",
      "--artifact",
      "signoff.md",
      "--evidence",
      "door: U1:auth",
      "--evidence",
      "door: U1:billing",
      "--authorized",
      "alice asked: approve both",
      "--actor",
      "alice@example.com",
    ]);
    expect(multiDoor.rc).toBe(3);
    expect(multiDoor.stderr).toContain(`sr:us:mandate:door:signoff?door=<door>&work_ref=linear:${ISSUE}`);
    expect(posts().length).toBe(before1);

    // 1d. BLOCKING door-signoff stays allowed under mandate_active: true, and --mandate succeeds.
    const blockingDoor = await runIn([
      "record",
      "door-signoff",
      "--issue",
      ISSUE,
      "--verdict",
      "BLOCKING",
      "--artifact",
      "signoff.md",
      "--evidence",
      "door: merge",
      "--actor",
      "alice@example.com",
    ]);
    expect(blockingDoor.rc).toBe(0);

    const stampedDoor = await runIn(
      [
        "record",
        "door-signoff",
        "--issue",
        ISSUE,
        "--verdict",
        "PASS",
        "--artifact",
        "signoff.md",
        "--evidence",
        "door: merge",
        "--mandate",
        HANDLE,
      ],
      { env: { OPENCODE_SESSION_ID: "ses_cutover_a" } },
    );
    expect(stampedDoor.rc).toBe(0);

    // 2. Other Mandate prose-cutover gates: surface-widen, bleed-reducing, remediate PASS refuse under mandate_active: true,
    //    while remediate AMENDED and BLOCKING stay allowed.
    const beforeCutoverGates = posts().length;
    for (const [gateName, expectedArt] of [
      ["surface-widen", "<committed-note-on-pr-branch>"],
      ["bleed-reducing", "<artifact>"],
      ["remediate", "<artifact>"],
    ] as const) {
      const scope = doorSignoffScope(gateName, ISSUE)!;
      const r = await runIn([
        "record",
        gateName,
        "--issue",
        ISSUE,
        "--verdict",
        "PASS",
        "--artifact",
        "signoff.md",
        "--authorized",
        "alice asked: approve",
        "--actor",
        "alice@example.com",
      ]);
      expect({ gateName, rc: r.rc }).toEqual({ gateName, rc: 3 });
      expect(r.stderr).toContain("slug: gate-door-signoff-unauthorized");
      expect(r.stderr).toContain(`eris mandate request --scope "${scope}" --wait`);
      expect(r.stderr).toContain(`eris gate record ${gateName} --issue ${ISSUE} --verdict PASS --artifact ${expectedArt} --mandate <handle>`);
    }
    expect(posts().length).toBe(beforeCutoverGates);

    const remediateAmended = await runIn([
      "record",
      "remediate",
      "--issue",
      ISSUE,
      "--verdict",
      "AMENDED",
      "--artifact",
      "signoff.md",
      "--actor",
      "alice@example.com",
    ]);
    expect(remediateAmended.rc).toBe(0);

    // 2b. Prose impact-class lowering (waiving computed floor or lowering prior U2) refuses under mandate_active: true.
    const floorDefaults: GateDefaults = { changeImpact: async () => ({ floor: "U2", ingress: [], refusals: [], reason: "door reaches billing" }) };
    const beforeLower = posts().length;
    const lowerFloorRefused = await runIn(
      [
        "record",
        "final-gates",
        "--issue",
        ISSUE,
        "--verdict",
        "PASS",
        "--artifact",
        "signoff.md",
        "--impact",
        "U1",
        "--authorized",
        "alice asked: lower to U1",
        "--actor",
        "alice@example.com",
      ],
      { defaults: floorDefaults },
    );
    expect(lowerFloorRefused.rc).toBe(3);
    expect(lowerFloorRefused.stderr).toContain("slug: gate-impact-below-floor");
    expect(lowerFloorRefused.stderr).toContain(`eris mandate request --scope "${gateLowerImpactScope("U1", ISSUE)!}" --wait`);
    expect(lowerFloorRefused.stderr).toContain(`eris gate record final-gates --issue ${ISSUE} --verdict PASS --artifact <artifact> --impact U1 --mandate <handle>`);
    expect(posts().length).toBe(beforeLower);

    // 2c. Prose impact lowering below a prior U2 receipt (without changeImpact) also refuses under mandate_active: true.
    store[ISSUE] = [
      {
        comment_id: "c-u2-prior",
        created_at: "2026-11-18T11:59:00.000Z",
        marker_version: "v2",
        payload: {
          schema: "gate-receipt@v2",
          gate: "understand-scope",
          issue: ISSUE,
          verdict: "PASS",
          user_impact: "U2",
          artifact: { _tag: "file", path: join(repo, "signoff.md"), sha256: sha256Hex("# sign-off\n") },
          actor: "op@example.com",
          evidence: [],
          recorded_at: "2026-11-18T11:59:00.000Z",
        },
        record_sha256: "",
      },
    ];
    const lowerPriorRefused = await runIn([
      "record",
      "final-gates",
      "--issue",
      ISSUE,
      "--verdict",
      "PASS",
      "--artifact",
      "signoff.md",
      "--impact",
      "U1",
      "--authorized",
      "alice asked: lower prior U2",
      "--actor",
      "alice@example.com",
    ]);
    expect(lowerPriorRefused.rc).toBe(3);
    expect(lowerPriorRefused.stderr).toContain("slug: gate-impact-below-floor");
    expect(lowerPriorRefused.stderr).toContain(`eris mandate request --scope "${gateLowerImpactScope("U1", ISSUE)!}" --wait`);
    expect(posts().length).toBe(beforeLower);

    // 2d. Direct unit assertions for proseCutoverState and doorSignoffMandateCommands (including bearer/invalid sanitization and self-named redirect).
    expect(proseCutoverState({ now: NOW })).toEqual({ active: false });
    expect(proseCutoverState({ mandateActive: true, now: NOW })).toEqual({ active: true, reason: "mandate-active" });
    expect(proseCutoverState({ proseCutoverAt: AFTER_ROWS, serverTime: undefined, now: NOW })).toEqual({
      active: true,
      reason: "server-time-missing",
      cutoverAt: AFTER_ROWS,
    });
    expect(proseCutoverState({ proseCutoverAt: AFTER_ROWS, serverTime: "", now: NOW })).toEqual({
      active: true,
      reason: "server-time-missing",
      cutoverAt: AFTER_ROWS,
    });
    expect(proseCutoverState({ proseCutoverAt: AFTER_ROWS, serverTime: "2026-11-18T12:00:00.000Z", now: NOW })).toEqual({ active: false });
    expect(proseCutoverState({ proseCutoverAt: BEFORE_ROWS, serverTime: "2026-11-18T12:00:00.000Z", now: new Date("2020-01-01T00:00:00Z") })).toEqual({
      active: true,
      reason: "past-cutover",
      cutoverAt: BEFORE_ROWS,
    });
    const fakeBearerDoor = ["mnd", ORG, "X".repeat(43)].join("_");
    const sanitizedCmds = doorSignoffMandateCommands({ gate: "door-signoff", issue: ISSUE, door: fakeBearerDoor });
    expect(sanitizedCmds.scope).toBe(`sr:us:mandate:door:signoff?door=<door>&work_ref=linear:${ISSUE}`);
    expect(sanitizedCmds.requestCmd).not.toContain(fakeBearerDoor);
    expect(sanitizedCmds.recordCmd).not.toContain(fakeBearerDoor);
    const redirectedRemediate = doorSignoffMandateCommands({ gate: "door-signoff", issue: ISSUE, door: "remediate" });
    expect(redirectedRemediate.recordCmd).toContain(`eris gate record remediate --issue ${ISSUE} --verdict PASS`);
    const staleReviewCmds = doorSignoffMandateCommands({ gate: "adversarial-review", issue: ISSUE, door: "review-stale:adversarial-review", reviewReport: true });
    expect(staleReviewCmds.scope).toBe(doorSignoffScope("review-stale:adversarial-review", ISSUE)!);
    expect(staleReviewCmds.recordCmd).toContain(`eris gate record adversarial-review --issue ${ISSUE} --verdict PASS --review-report <file> --evidence "door: review-stale:adversarial-review" --mandate <handle>`);

    // 3. Clock-skew and missing/malformed HTTP Date fail closed against prose_cutover_at; genuine pre-cutover passes!
    store = {};
    mandateActive = false;
    cutoverAt = "2026-11-18T10:00:00.000Z";
    responseDate = "Wed, 18 Nov 2026 12:00:00 GMT";
    const skewedNow = new Date("2020-01-01T00:00:00.000Z");
    const beforeSkew = posts().length;
    const skewed = await runIn(
      [
        "record",
        "door-signoff",
        "--issue",
        ISSUE,
        "--verdict",
        "PASS",
        "--artifact",
        "signoff.md",
        "--evidence",
        "door: merge",
        "--authorized",
        "alice asked: merge",
        "--actor",
        "alice@example.com",
      ],
      { now: skewedNow },
    );
    expect(skewed.rc).toBe(3);
    expect(skewed.stderr).toContain("slug: gate-door-signoff-unauthorized");
    expect(skewed.stderr).toContain(mergeReq);
    expect(posts().length).toBe(beforeSkew);

    const stripDateFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await fetch(input, init);
      const headers = new Headers(res.headers);
      headers.delete("date");
      return new Response(await res.arrayBuffer(), { status: res.status, headers });
    }) as typeof globalThis.fetch;
    const noDate = await runIn(
      [
        "record",
        "door-signoff",
        "--issue",
        ISSUE,
        "--verdict",
        "PASS",
        "--artifact",
        "signoff.md",
        "--evidence",
        "door: merge",
        "--authorized",
        "alice asked: merge",
        "--actor",
        "alice@example.com",
      ],
      { now: skewedNow, fetch: stripDateFetch },
    );
    expect(noDate.rc).toBe(3);
    expect(noDate.stderr).toContain("slug: gate-door-signoff-unauthorized");
    expect(noDate.stderr).toContain("cannot verify server time");
    expect(noDate.stderr).toContain(mergeReq);
    expect(posts().length).toBe(beforeSkew);

    // Genuine pre-cutover (server Date 09:00Z < 10:00Z, local now 09:00Z < 10:00Z, no receipts >= 10:00Z): prose still succeeds.
    responseDate = "Wed, 18 Nov 2026 09:00:00 GMT";
    const preCutover = await runIn(
      [
        "record",
        "door-signoff",
        "--issue",
        ISSUE,
        "--verdict",
        "PASS",
        "--artifact",
        "signoff.md",
        "--evidence",
        "door: merge",
        "--authorized",
        "alice asked: merge",
        "--actor",
        "alice@example.com",
      ],
      { now: new Date("2026-11-18T09:00:00.000Z") },
    );
    expect(preCutover.rc).toBe(0);
    expect(posts().length).toBe(beforeSkew + 1);
  });

  // admits: integration: checkUnlock under mandate_active, past prose_cutover_at (even with skewed local clock), or prose-grant-retired must print exact eris mandate request and eris gate record door-signoff --mandate commands naming sr:us:mandate:door:signoff?door=<action>&work_ref=linear:<KEY>.
  it("prints exact mandate request and door-signoff record commands in unlock fix lines when Mandate or prose cutover is active", async () => {
    /** When unlock prints only --mandate <handle> without the eris mandate request scope command, operators cannot sign the door without guessing the scope SRI — observed on GateFailure.fix across merge and hard-rule deploy unlocks. */
    const git = (cwd: string, ...args: string[]) => {
      const r = Bun.spawnSync(["git", "-c", "user.email=t@example.com", "-c", "user.name=T", "-c", "commit.gpgsign=false", ...args], {
        cwd,
        env: { PATH: process.env.PATH, HOME: home },
      });
      if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
      return r.stdout.toString().trim();
    };
    const repo = realpathSync(mkdtempSync(join(sandbox, "repo-unlock-fix-")));
    git(repo, "init", "-q", "-b", "main");
    git(repo, "remote", "add", "origin", "https://github.com/acme/app.git");
    mkdirSync(join(repo, ".claude"), { recursive: true });
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(join(repo, ".claude", "surfaces.yml"), "surfaces:\n  auth:\n    paths:\n      - src/**\n");
    writeFileSync(join(repo, "src", "a.ts"), "export const a = 1;\n");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "base");
    const base = git(repo, "rev-parse", "HEAD");
    git(repo, "update-ref", "refs/remotes/origin/main", base);
    git(repo, "checkout", "-q", "-b", "feat");
    writeFileSync(join(repo, "src", "a.ts"), "export const a = 2;\n");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "change");
    const head = git(repo, "rev-parse", "HEAD");

    const ep = gatesEndpoint(`http://127.0.0.1:${server.port}`, LOGIN);
    if (!ep.ok) throw new Error(ep.failure.what);
    const gitArtifact = { _tag: "git" as const, repo: "acme/app", ref: "feat", commit: head, path: "src/a.ts", sha256: sha256Hex("export const a = 2;\n") };
    const dfLine = "door: one-way (+0 -1 ~0)";
    const mergeLine = "door: merge";
    store = {
      [ISSUE]: [
        {
          comment_id: "c-df",
          created_at: "2026-11-18T12:00:00.000Z",
          marker_version: "v2",
          payload: {
            schema: "gate-receipt@v2",
            gate: "define-future",
            issue: ISSUE,
            verdict: "PASS",
            artifact: gitArtifact,
            actor: "op@example.com",
            evidence: [{ kind: "text", content: dfLine, sha256: sha256Hex(dfLine) }],
            recorded_at: "2026-11-18T12:00:00.000Z",
          },
          record_sha256: "",
        },
        {
          comment_id: "c-prose-ds",
          created_at: "2026-11-18T12:00:05.000Z",
          marker_version: "v2",
          payload: {
            schema: "gate-receipt@v2",
            gate: "door-signoff",
            issue: ISSUE,
            verdict: "PASS",
            artifact: gitArtifact,
            authorized: "alice asked: merge",
            actor: "alice@example.com",
            evidence: [{ kind: "text", content: mergeLine, sha256: sha256Hex(mergeLine) }],
            recorded_at: "2026-11-18T12:00:05.000Z",
          },
          record_sha256: "",
        },
      ],
    };

    const runUnlock = async (action: "merge" | "deploy", now = NOW, extra?: { readonly target?: string }) => {
      let stdout = "";
      try {
        await checkUnlock({
          ep: ep.value,
          g: memoReads(liveGit(baseEnv())),
          cwd: repo,
          issue: ISSUE,
          action,
          base: "origin/main",
          registry: ".claude/surfaces.yml",
          doctrine: { read: readDoctrine("active: strict\n\n## strict\n\n```yaml\npolicy:\n  signoff:\n    one-way: human\n    two-way: self\n```\n"), file: "d.md" },
          now,
          readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
          out: (l) => void (stdout += `${l}\n`),
          warn: () => {},
          ...(extra?.target !== undefined ? { target: extra.target } : {}),
        });
        return { rc: 0, stdout, fix: "", what: "" };
      } catch (e) {
        if (e instanceof GateFailure) return { rc: e.failure.exit, stdout, fix: e.failure.fix, what: e.failure.what };
        throw e;
      }
    };

    // 1. prose-grant-retired even with backward-skewed local clock: prints exact mandate request + record commands.
    mandateActive = false;
    cutoverAt = BEFORE_ROWS;
    responseDate = "Wed, 18 Nov 2026 12:00:10 GMT";
    const retired = await runUnlock("merge", new Date("2020-01-01T00:00:00.000Z"));
    expect(retired.rc).toBe(3);
    expect(retired.stdout).toContain("door-signoff\tprose-grant-retired\tPASS\n");
    expect(retired.fix).toContain(`eris mandate request --scope "${doorSignoffScope("merge", ISSUE)!}" --wait`);
    expect(retired.fix).toContain(`eris gate record door-signoff --issue ${ISSUE} --verdict PASS --artifact <committed-note-on-pr-branch> --evidence "door: merge" --mandate <handle>`);

    // 2. mandate_active: true with no door-signoff and hard-rule deploy: names deploy scope + hard-rule: foreign-deploy.
    store[ISSUE] = [store[ISSUE]![0]!];
    mandateActive = true;
    cutoverAt = undefined;
    const hardDeploy = await runUnlock("deploy", NOW, { target: "other-org/prod" });
    expect(hardDeploy.rc).toBe(3);
    expect(hardDeploy.fix).toContain(`eris mandate request --scope "${doorSignoffScope("deploy", ISSUE)!}" --wait`);
    expect(hardDeploy.fix).toContain(`eris gate record door-signoff --issue ${ISSUE} --verdict PASS --artifact <committed-note-on-pr-branch> --evidence "door: deploy" --evidence "hard-rule: foreign-deploy" --mandate <handle>`);
  });

  // admits: boundary-io: exercises the real eris CLI entrypoint and compiled ERIS_BIN binary oracle over loopback HTTP for both prose-cutover door-signoff refusal and --unlock merge prose-grant-retired fix lines.
  it("refuses prose door-signoff and prints exact mandate commands through the real CLI and compiled binary oracle", async () => {
    /** When the compiled ERIS_BIN binary diverges from handler tests on plugin wiring or error rendering, real callers see missing commands or stale prose writes — observed across exit code, stdout, stderr, and zero POSTs against loopback HTTP. */
    const sb = blackboxSandbox("eris-door-cutover-");
    try {
      const repo = join(sb.dir, "repo");
      mkdirSync(join(repo, ".claude"), { recursive: true });
      mkdirSync(join(repo, "src"), { recursive: true });
      const runGit = (...args: string[]) => {
        const r = Bun.spawnSync(["git", "-c", "user.email=t@example.com", "-c", "user.name=T", "-c", "commit.gpgsign=false", ...args], {
          cwd: repo,
          env: sb.env,
        });
        if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
        return r.stdout.toString().trim();
      };
      runGit("init", "-q", "-b", "main");
      runGit("remote", "add", "origin", "https://github.com/acme/app.git");
      writeFileSync(join(repo, ".claude", "surfaces.yml"), "surfaces:\n  auth:\n    paths:\n      - src/**\n");
      writeFileSync(join(repo, "src", "a.ts"), "export const a = 1;\n");
      writeFileSync(join(repo, "signoff.md"), "# sign-off\n");
      runGit("add", ".");
      runGit("commit", "-q", "-m", "base");
      const base = runGit("rev-parse", "HEAD");
      runGit("update-ref", "refs/remotes/origin/main", base);
      runGit("checkout", "-q", "-b", "feat");
      writeFileSync(join(repo, "src", "a.ts"), "export const a = 2;\n");
      runGit("add", ".");
      runGit("commit", "-q", "-m", "change");
      const head = runGit("rev-parse", "HEAD");
      runGit("update-ref", "refs/remotes/origin/feat", head);

      const gitArtifact = { _tag: "git" as const, repo: "acme/app", ref: "feat", commit: head, path: "signoff.md", sha256: sha256Hex("# sign-off\n") };
      const dfLine = "door: one-way (+0 -1 ~0)";
      const mergeLine = "door: merge";
      store = {
        [ISSUE]: [
          {
            comment_id: "c-bb-df",
            created_at: "2026-11-18T12:00:00.000Z",
            marker_version: "v2",
            payload: {
              schema: "gate-receipt@v2",
              gate: "define-future",
              issue: ISSUE,
              verdict: "PASS",
              artifact: gitArtifact,
              actor: "op@example.com",
              evidence: [{ kind: "text", content: dfLine, sha256: sha256Hex(dfLine) }],
              recorded_at: "2026-11-18T12:00:00.000Z",
            },
            record_sha256: "",
          },
          {
            comment_id: "c-bb-prose",
            created_at: "2026-11-18T12:00:05.000Z",
            marker_version: "v2",
            payload: {
              schema: "gate-receipt@v2",
              gate: "door-signoff",
              issue: ISSUE,
              verdict: "PASS",
              artifact: gitArtifact,
              authorized: "alice asked: merge",
              actor: "alice@example.com",
              evidence: [{ kind: "text", content: mergeLine, sha256: sha256Hex(mergeLine) }],
              recorded_at: "2026-11-18T12:00:05.000Z",
            },
            record_sha256: "",
          },
        ],
      };
      mandateActive = true;
      cutoverAt = undefined;
      sb.cwd = repo;
      const bbEnv = { ERIS_YAKS_TOKEN: LOGIN, ERIS_YAKS_URL: `http://127.0.0.1:${server.port}` };
      const expectedScope = doorSignoffScope("merge", ISSUE)!;
      const expectedReq = `eris mandate request --scope "${expectedScope}" --wait`;
      const expectedRec = `eris gate record door-signoff --issue ${ISSUE} --verdict PASS --artifact <committed-note-on-pr-branch> --evidence "door: merge" --mandate <handle>`;

      const beforePosts = posts().length;
      const rec = await sb.run(
        [
          "gate",
          "record",
          "door-signoff",
          "--issue",
          ISSUE,
          "--verdict",
          "PASS",
          "--artifact",
          "signoff.md",
          "--evidence",
          "door: merge",
          "--authorized",
          "alice asked: merge it",
          "--actor",
          "alice@example.com",
        ],
        { env: bbEnv },
      );
      expect(rec.status).toBe(3);
      expect(rec.stdout).toBe("");
      expect(rec.stderr).toContain("slug: gate-door-signoff-unauthorized");
      expect(rec.stderr).toContain(expectedReq);
      expect(rec.stderr).toContain(expectedRec);
      expect(posts().length).toBe(beforePosts);

      const docPath = join(sb.dir, "doctrine.md");
      writeFileSync(docPath, "active: strict\n\n## strict\n\n```yaml\npolicy:\n  signoff:\n    one-way: human\n    two-way: self\n```\n");
      const unl = await sb.run(["gate", "check", "--issue", ISSUE, "--unlock", "merge", "--doctrine", docPath], { env: bbEnv });
      expect(unl.status).toBe(3);
      expect(unl.stdout).toContain("door-signoff\tprose-grant-retired\tPASS\n");
      expect(unl.stdout).toContain("@unlock\thuman\tmerge\n");
      expect(unl.stderr).toContain("slug: gate-unlock-human");
      expect(unl.stderr).toContain(expectedReq);
      expect(unl.stderr).toContain(expectedRec);
    } finally {
      sb.cleanup();
    }
  });

  // admits: integration: review-report verdict derivation must honor server Date and fail closed on missing Date against prose_cutover_at, refuse bulleted/backticked impact-floor-waived lines and --review-report + --impact lowerings past cutover, refuse prose review-stale overrides while allowing normal review-report and --mandate overrides, align check human-before missing-receipt prompt under Mandate/cutover, and sanitize bearer/malformed values in mandate commands and monotone fix hints.
  it("enforces serverTime on review-report cutover, closes waiver/report-impact/review-stale bypasses, aligns check human-before prompt, and sanitizes bearer/issue echoes", async () => {
    /** When review-report derivation ignores serverTime/missing Date, or hasFloorWaiver misses bulleted/backticked evidence, or --review-report bypasses impact lowering, or review-stale is unguarded, or check/mandate/monotone echo stale prose prompts or bearer tokens, callers bypass cutover or leak secrets — observed at derived verdicts, exit 3, 0 POSTs, and stderr/fix output. */
    const git = (cwd: string, ...args: string[]) => {
      const r = Bun.spawnSync(["git", "-c", "user.email=t@example.com", "-c", "user.name=T", "-c", "commit.gpgsign=false", ...args], {
        cwd,
        env: { PATH: process.env.PATH, HOME: home },
      });
      if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
      return r.stdout.toString().trim();
    };
    const repo = realpathSync(mkdtempSync(join(sandbox, "repo-cutover-hardening-")));
    git(repo, "init", "-q", "-b", "main");
    git(repo, "remote", "add", "origin", "https://github.com/acme/app.git");
    writeFileSync(join(repo, "signoff.md"), "# sign-off\n");
    mkdirSync(join(repo, ".claude"), { recursive: true });
    writeFileSync(join(repo, ".claude", "surfaces.yml"), "surfaces:\n  auth:\n    paths:\n      - src/auth/**\n    audit_ttl: 30d\n");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "init");
    const base = git(repo, "rev-parse", "HEAD");
    git(repo, "update-ref", "refs/remotes/origin/main", base);

    const runIn = async (
      args: string[],
      opts?: { readonly cwd?: string; readonly now?: Date; readonly fetch?: typeof globalThis.fetch; readonly defaults?: GateDefaults; readonly env?: Record<string, string> },
    ) => {
      let stdout = "";
      let stderr = "";
      const handler = gateHandler(opts?.defaults ?? {}, {
        cwd: opts?.cwd ?? repo,
        home,
        now: () => opts?.now ?? NOW,
        sleep: async () => undefined,
        jitter: () => 0,
        ...(opts?.fetch !== undefined ? { fetch: opts.fetch } : {}),
      });
      let rc: number;
      try {
        rc = await handler(args, {
          erisDir: REPO,
          env: { ...baseEnv(), ERIS_YAKS_TOKEN: LOGIN, ERIS_YAKS_URL: `http://127.0.0.1:${server.port}`, ...(opts?.env ?? {}) },
          stdout: { write: (s: string) => ((stdout += s), true) },
          stderr: { write: (s: string) => ((stderr += s), true) },
          format: "text",
        });
      } catch (e) {
        if (!(e instanceof CliExit)) throw e;
        rc = e.code;
      }
      return { rc, stdout, stderr };
    };

    const writeReview = (name: string, findings: GateReviewReport["findings"], reviewer = SESSION): string => {
      const report: GateReviewReport = {
        schema: GATE_REVIEW_REPORT_SCHEMA,
        target: { repo: "acme/app", pr: 12, head_sha: base, diff_sha256: "b".repeat(64) },
        surface: "auth",
        effort: "high",
        reviewer: {
          actor: reviewer,
          model: "model-alpha",
          fresh_context: true,
          skill: { name: "adversarial-review", harness_sha: "c".repeat(40), sha256: "d".repeat(64) },
          vocabulary: { path: "vocab/auth.md", sha256: "e".repeat(64) },
        },
        author: { actor: "author@example.com" },
        classes_checked: ["A1"],
        findings,
      };
      const file = join(workdir, name);
      writeFileSync(file, formatReviewReport(report, "Reviewed."));
      return file;
    };

    const cleanReport = writeReview("clean-review.md", []);
    const refutedReport = writeReview("refuted-review.md", [
      {
        id: "f-1",
        severity: "major",
        class: "A1",
        file: "src/auth/login.ts",
        line: 5,
        status: "refuted",
        evidence: "false positive",
        agreed_by: ["human@example.com"],
      },
    ]);

    // 1. review-report cutover derivation honors HTTP Date serverTime (even with skewed local clock and only pre-cutover prior receipts) and fails closed when Date is missing.
    const priorHumanGrant: StoredRow = {
      comment_id: "c-pre-human",
      created_at: "2026-11-18T08:00:00.000Z",
      marker_version: "v2",
      payload: {
        schema: "gate-receipt@v2",
        gate: "plan-review",
        issue: ISSUE,
        verdict: "PASS",
        artifact: { _tag: "file", path: join(repo, "signoff.md"), sha256: sha256Hex("# sign-off\n") },
        authorized: "alice asked: endorse refutation",
        actor: "human@example.com",
        evidence: [],
        recorded_at: "2026-11-18T08:00:00.000Z",
      },
      record_sha256: "",
    };
    store = { [ISSUE]: [priorHumanGrant] };
    mandateActive = false;
    cutoverAt = "2026-11-18T10:00:00.000Z";
    responseDate = "Wed, 18 Nov 2026 12:00:00 GMT";
    const skewedNow = new Date("2020-01-01T00:00:00.000Z");
    const serverPastDerive = await runIn(
      ["record", "adversarial-review", "--issue", ISSUE, "--review-report", refutedReport],
      { now: skewedNow, env: { OPENCODE_SESSION_ID: "ses_cutover_a" } },
    );
    expect(serverPastDerive.rc, serverPastDerive.stderr).toBe(0);
    expect(store[ISSUE]!.at(-1)!.payload.verdict).toBe("BLOCKING");

    store = { [ISSUE]: [priorHumanGrant] };
    const stripDateFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await fetch(input, init);
      const headers = new Headers(res.headers);
      headers.delete("date");
      return new Response(await res.arrayBuffer(), { status: res.status, headers });
    }) as typeof globalThis.fetch;
    const missingDateDerive = await runIn(
      ["record", "adversarial-review", "--issue", ISSUE, "--review-report", refutedReport],
      { now: skewedNow, fetch: stripDateFetch, env: { OPENCODE_SESSION_ID: "ses_cutover_a" } },
    );
    expect(missingDateDerive.rc, missingDateDerive.stderr).toBe(0);
    expect(store[ISSUE]!.at(-1)!.payload.verdict).toBe("BLOCKING");

    // Genuine pre-cutover (server Date 09:00Z < 10:00Z, local now 09:00Z < 10:00Z): prose refutation still derives PASS.
    store = { [ISSUE]: [priorHumanGrant] };
    responseDate = "Wed, 18 Nov 2026 09:00:00 GMT";
    const preCutoverDerive = await runIn(
      ["record", "adversarial-review", "--issue", ISSUE, "--review-report", refutedReport],
      { now: new Date("2026-11-18T09:00:00.000Z"), env: { OPENCODE_SESSION_ID: "ses_cutover_a" } },
    );
    expect(preCutoverDerive.rc, preCutoverDerive.stderr).toBe(0);
    expect(store[ISSUE]!.at(-1)!.payload.verdict).toBe("PASS");

    // 2. bulleted and backticked `impact-floor-waived:` evidence cannot bypass cutover refusal.
    store = {};
    mandateActive = true;
    cutoverAt = undefined;
    const floorDefaults: GateDefaults = { changeImpact: async () => ({ floor: "U2", ingress: [], refusals: [], reason: "reaches billing" }) };
    const beforeWaiver = posts().length;
    for (const ev of ["- impact-floor-waived: U2", "* impact-floor-waived: U2", "`impact-floor-waived: U2`", "- `impact-floor-waived: U2`"]) {
      const r = await runIn(
        [
          "record",
          "final-gates",
          "--issue",
          ISSUE,
          "--verdict",
          "PASS",
          "--artifact",
          "signoff.md",
          "--impact",
          "U1",
          "--authorized",
          "alice asked: waive U2",
          "--evidence",
          ev,
          "--actor",
          "alice@example.com",
        ],
        { defaults: floorDefaults },
      );
      expect({ ev, rc: r.rc }).toEqual({ ev, rc: 3 });
      expect(r.stderr).toContain("slug: gate-impact-below-floor");
      expect(r.stderr).toContain(`eris mandate request --scope "${gateLowerImpactScope("U1", ISSUE)!}" --wait`);
    }
    expect(posts().length).toBe(beforeWaiver);

    // 3. --review-report + --impact lowering cannot bypass cutover refusal (both prior U2 and computed floor U2).
    store = {
      [ISSUE]: [
        {
          comment_id: "c-u2-for-report",
          created_at: "2026-11-18T11:59:00.000Z",
          marker_version: "v2",
          payload: {
            schema: "gate-receipt@v2",
            gate: "understand-scope",
            issue: ISSUE,
            verdict: "PASS",
            user_impact: "U2",
            artifact: { _tag: "file", path: join(repo, "signoff.md"), sha256: sha256Hex("# sign-off\n") },
            actor: "op@example.com",
            evidence: [],
            recorded_at: "2026-11-18T11:59:00.000Z",
          },
          record_sha256: "",
        },
      ],
    };
    const beforeReportLower = posts().length;
    const reportPriorLower = await runIn(
      [
        "record",
        "adversarial-review",
        "--issue",
        ISSUE,
        "--review-report",
        cleanReport,
        "--impact",
        "U1",
        "--authorized",
        "alice asked: lower via review",
      ],
      { env: { OPENCODE_SESSION_ID: "ses_cutover_a" } },
    );
    expect(reportPriorLower.rc).toBe(3);
    expect(reportPriorLower.stderr).toContain("slug: gate-impact-below-floor");
    expect(reportPriorLower.stderr).toContain(`eris mandate request --scope "${gateLowerImpactScope("U1", ISSUE)!}" --wait`);

    store = {};
    const reportFloorLower = await runIn(
      [
        "record",
        "adversarial-review",
        "--issue",
        ISSUE,
        "--review-report",
        cleanReport,
        "--impact",
        "U1",
        "--authorized",
        "alice asked: waive floor via review",
      ],
      { defaults: floorDefaults, env: { OPENCODE_SESSION_ID: "ses_cutover_a" } },
    );
    expect(reportFloorLower.rc).toBe(3);
    expect(reportFloorLower.stderr).toContain("slug: gate-impact-below-floor");
    expect(posts().length).toBe(beforeReportLower);

    // 4. review-stale prose override refuses under mandate_active: true and past prose_cutover_at, while normal --review-report and --mandate pass.
    store = {};
    mandateActive = true;
    cutoverAt = undefined;
    const beforeStale = posts().length;
    const staleScope = doorSignoffScope("review-stale:adversarial-review", ISSUE)!;
    const staleRefused = await runIn(
      [
        "record",
        "adversarial-review",
        "--issue",
        ISSUE,
        "--review-report",
        cleanReport,
        "--evidence",
        "door: review-stale:adversarial-review",
        "--authorized",
        "alice asked: accept stale review",
      ],
      { env: { OPENCODE_SESSION_ID: "ses_cutover_a" } },
    );
    expect(staleRefused.rc).toBe(3);
    expect(staleRefused.stdout).toBe("");
    expect(staleRefused.stderr).toContain("slug: gate-door-signoff-unauthorized");
    expect(staleRefused.stderr).toContain(`eris mandate request --scope "${staleScope}" --wait`);
    expect(staleRefused.stderr).toContain(
      `eris gate record adversarial-review --issue ${ISSUE} --verdict PASS --review-report <file> --evidence "door: review-stale:adversarial-review" --mandate <handle>`,
    );
    expect(posts().length).toBe(beforeStale);

    const normalReport = await runIn(
      ["record", "adversarial-review", "--issue", ISSUE, "--review-report", cleanReport],
      { env: { OPENCODE_SESSION_ID: "ses_cutover_a" } },
    );
    expect(normalReport.rc).toBe(0);

    const staleWithMandate = await runIn(
      [
        "record",
        "adversarial-review",
        "--issue",
        ISSUE,
        "--review-report",
        cleanReport,
        "--evidence",
        "door: review-stale:adversarial-review",
        "--mandate",
        HANDLE,
      ],
      { env: { OPENCODE_SESSION_ID: "ses_cutover_a" } },
    );
    expect(staleWithMandate.rc).toBe(0);

    // 5. check.ts missing human-before door-signoff names v3 door:signoff mandate stamp (not human --authorized grant) under mandate_active: true.
    const HUMAN_BEFORE = RUNGS[0];
    const ladder = join(repo, "human-before-ladder.yaml");
    writeFileSync(ladder, `classes:\n  U0: ${HUMAN_BEFORE}\n`);
    store = {
      [ISSUE]: [
        {
          comment_id: "c-fg-u0",
          created_at: "2026-11-18T12:00:00.000Z",
          marker_version: "v2",
          payload: {
            schema: "gate-receipt@v2",
            gate: "final-gates",
            issue: ISSUE,
            verdict: "PASS",
            user_impact: "U0",
            artifact: { _tag: "file", path: join(repo, "signoff.md"), sha256: sha256Hex("# sign-off\n") },
            actor: "op@example.com",
            evidence: [],
            recorded_at: "2026-11-18T12:00:00.000Z",
          },
          record_sha256: "",
        },
      ],
    };
    mandateActive = true;
    cutoverAt = undefined;
    const missingDoorCheck = await runIn(["check", "--issue", ISSUE, "--gates", "final-gates", "--ladder", ladder]);
    expect(missingDoorCheck.rc).toBe(3);
    expect(missingDoorCheck.stderr).toContain(`door ${HUMAN_BEFORE} (U0): no passing door-signoff receipt with a v3 door:signoff mandate stamp for U0 (missing)`);
    expect(missingDoorCheck.stderr).not.toContain("door-signoff receipt with a human --authorized grant");

    // 6. bearer/issue-echo hygiene in doorSignoffMandateCommands, lowerImpactMandateCommands, and judgeMonotone.
    const fakeSib = ["sib", ORG, "Y".repeat(43)].join("_");
    const fakeGhp = ["ghp", "Z".repeat(36)].join("_");
    const fakeMnd = ["mnd", ORG, "W".repeat(43)].join("_");
    const badIssue = `${fakeSib}; id`;

    for (const token of [fakeSib, fakeGhp, fakeMnd]) {
      const dsDoor = doorSignoffMandateCommands({ gate: "door-signoff", issue: ISSUE, door: token });
      expect(`${dsDoor.scope}\n${dsDoor.requestCmd}\n${dsDoor.recordCmd}`).not.toContain(token);
      expect(dsDoor.scope).toBe(`sr:us:mandate:door:signoff?door=<door>&work_ref=linear:${ISSUE}`);

      const dsIssue = doorSignoffMandateCommands({ gate: "door-signoff", issue: token, door: "merge", hardRule: token, artifact: token });
      expect(`${dsIssue.scope}\n${dsIssue.requestCmd}\n${dsIssue.recordCmd}`).not.toContain(token);
      expect(dsIssue.scope).toBe("sr:us:mandate:door:signoff?door=merge&work_ref=linear:<KEY>");
      expect(dsIssue.recordCmd).not.toContain("hard-rule:");

      const dsReview = doorSignoffMandateCommands({ gate: token, issue: badIssue, reviewReport: true });
      expect(`${dsReview.scope}\n${dsReview.requestCmd}\n${dsReview.recordCmd}`).not.toContain(token);
      expect(`${dsReview.scope}\n${dsReview.requestCmd}\n${dsReview.recordCmd}`).not.toContain(fakeSib);
      expect(dsReview.recordCmd).toContain("eris gate record <gate> --issue <KEY>");

      const liCmds = lowerImpactMandateCommands({ gate: token, issue: token, impact: "U1", artifact: token });
      expect(`${liCmds.scope}\n${liCmds.requestCmd}\n${liCmds.recordCmd}`).not.toContain(token);
      expect(liCmds.scope).toBe("sr:us:mandate:gate:lower_impact?impact=U1&work_ref=linear:<KEY>");
      expect(liCmds.recordCmd).toContain("eris gate record <gate> --issue <KEY>");
    }

    // judgeMonotone must never echo bearer-shaped or malformed --issue in what or fix.
    writeFileSync(join(repo, ".claude", "surfaces.yml"), "surfaces:\n  auth:\n    paths:\n      - src/auth/**\n    audit_ttl: 90d\n");
    let monoErr: GateFailure | undefined;
    try {
      await judgeMonotone({
        cwd: repo,
        base,
        registry: ".claude/surfaces.yml",
        issue: fakeSib,
        g: memoReads(liveGit(baseEnv())),
        out: () => {},
        err: () => {},
      });
    } catch (e) {
      if (e instanceof GateFailure) monoErr = e;
      else throw e;
    }
    expect(monoErr?.failure.slug).toBe("gate-monotone-wider");
    expect(monoErr!.failure.what).not.toContain(fakeSib);
    expect(monoErr!.failure.fix).not.toContain(fakeSib);
    expect(monoErr!.failure.fix).toContain('sr:us:mandate:door:signoff?door=surface-widen&work_ref=linear:<KEY>');
  });
});

describe("binary oracle: covering role mandate skip stamps via CLI", () => {
  async function runErisCli(args: string[]): Promise<{ rc: number; stdout: string; stderr: string }> {
    const proc = Bun.spawn([ERIS, ...args], {
      cwd: workdir,
      env: {
        ...baseEnv(),
        ...oracleEnv(),
        NO_COLOR: "1",
        ERIS_YAKS_TOKEN: LOGIN,
        ERIS_YAKS_URL: `http://127.0.0.1:${server.port}`,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, rc] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { rc, stdout, stderr };
  }

  // admits: boundary-io: exercises the compiled binary (ERIS_BIN) and real loopback HTTP on `eris gate check` with covering role mandate v3 SKIPPED stamps (valid vs spoofed).
  it("accepts a covering role:tpm@1 skip stamp bound to the issue and rejects spoofed role/non-role scopes through the real CLI binary", async () => {
    /** When the compiled binary rejects a valid role:tpm@1?work_ref=linear:<ISSUE> v3 SKIPPED stamp or accepts a spoofed role scope, loop skip checks break or fail open — observed via the real ERIS / ERIS_BIN subprocess over loopback HTTP. */
    cutoverAt = BEFORE_ROWS;
    const seedSkip = (scope: string, extra: Record<string, unknown> = {}) => {
      store = {
        [ISSUE]: [
          {
            comment_id: "c-role-skip",
            created_at: "2026-11-18T12:00:05.000Z",
            marker_version: "v2",
            payload: receipt({
              schema: GATE_RECEIPT_SCHEMA_V3,
              gate: "e2e",
              verdict: "SKIPPED",
              mandate: { ...STAMP, scope },
              ...extra,
            }) as unknown as Record<string, unknown>,
            record_sha256: "",
          },
        ],
      };
    };

    seedSkip(`sr:us:mandate:role:tpm@1?work_ref=linear:${ISSUE}`);
    const valid = await runErisCli(["gate", "check", "--issue", ISSUE, "--gates", "e2e"]);
    expect({ rc: valid.rc, stdout: valid.stdout }).toEqual({ rc: 0, stdout: "e2e\tskipped\tSKIPPED\n" });

    for (const spoof of [
      `sr:us:mandate:role:builder@1?work_ref=linear:${ISSUE}`,
      `sr:us:mandate:role:reviewer@1?work_ref=linear:${ISSUE}`,
      `sr:us:mandate:role:readonly@1?work_ref=linear:${ISSUE}`,
      `sr:us:mandate:role:tpm@2?work_ref=linear:${ISSUE}`,
      "sr:us:mandate:role:tpm@1?work_ref=linear:ABC-99",
      "sr:us:mandate:role:tpm@1",
      `sr:us:mandate:role:tpm?work_ref=linear:${ISSUE}`,
      `sr:us:mandate:role:tpm@1?gate=other-gate&work_ref=linear:${ISSUE}`,
      `sr:us:mandate:roles:tpm@1?work_ref=linear:${ISSUE}`,
      `sr:us:mandate:review:endorse?finding=f1&work_ref=linear:${ISSUE}`,
    ]) {
      seedSkip(spoof, { authorized: "alice asked: fallback" });
      const bad = await runErisCli(["gate", "check", "--issue", ISSUE, "--gates", "e2e"]);
      expect({ spoof, rc: bad.rc, stdout: bad.stdout }).toEqual({ spoof, rc: 3, stdout: "e2e\tunauthorized-skip\tSKIPPED\n" });
      expect(bad.stderr, spoof).toContain("slug: gate-check-failed");
    }
  });
});
