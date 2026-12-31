/**
 * `eris surface lock | unlock | digest` at the verb seam: the surface handler driven with argv, a
 * loopback `Bun.serve` standing in for the gateway (an in-memory receipt store), a sandbox HOME holding
 * the login, and a registry file outside any git repo so the receipt's artifact is a plain file. Every
 * request crosses real HTTP. The bearer is assembled at runtime so no literal trips a secret scanner.
 * Parity with the private verbs is the same rows, exit codes and stdout the private fixtures assert.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { GATE_RECEIPT_SCHEMA_V3, gatesEndpoint, sha256Hex, surfaceUnlockScope } from "eris/gates-contract";
import { GateFailure } from "../plugins/gate/failure";
import { type GateDeps } from "../plugins/gate/gate";
import { liveGit } from "../plugins/gate/git";
import type { GateDefaults } from "../plugins/gate/index";
import { lockState } from "../plugins/gate/ledger";
import { setLock } from "../plugins/gate/surface-lock";
import { surfaceHandler } from "../plugins/gate/surface-verb";
import { CliExit } from "../src/cli/ts-verb";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
const ORG = "01HZX3K5Q8W2N4R6T8V0Y2B4D6";
const LOGIN = ["sib", ORG, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const LEDGER = "ABC-9";
const HUMAN = "Dan asked: pull the plug";
const REGISTRY = `surfaces:
  auth:
    paths: ["src/auth/**"]
    one_way_unlock: { merge: [adversarial-review] }
    ledger: ${LEDGER}
  billing:
    paths: ["src/billing/**"]
`;

interface StoredRow {
  comment_id: string;
  created_at: string;
  marker_version: "v2";
  payload: unknown;
}

let sandbox: string;
let home: string;
let work: string;
let server: ReturnType<typeof Bun.serve>;
let store: Record<string, StoredRow[]>;
let posts: { comment_id: string; issue: string; receipt: Record<string, unknown> }[];
let clock: number;
let requests: number;
let proseCutoverAt: string | undefined;
let mandateActive: boolean | undefined;
let responseDate: string | undefined;
let invalidCount = 0;

const at = () => new Date(Date.UTC(2026, 10, 17, 10, 0, clock++)).toISOString();

beforeAll(() => {
  mkdirSync(join(REPO, ".scratch"), { recursive: true });
  sandbox = realpathSync(mkdtempSync(join(REPO, ".scratch", "surface-verbs-")));
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      requests++;
      if (req.method === "GET" && url.pathname === "/v1/gates/receipts") {
        const issue = url.searchParams.get("issue") ?? "";
        const receipts = (store[issue] ?? []).map((r) => ({ ...r, source: "olympus", record_sha256: null, author: { kind: "app", name: null } }));
        return Response.json(
          {
            issue,
            receipts,
            invalid: invalidCount,
            ...(mandateActive !== undefined ? { mandate_active: mandateActive } : {}),
            ...(proseCutoverAt !== undefined ? { prose_cutover_at: proseCutoverAt } : {}),
            contract_version: "gates-contract/v1",
          },
          responseDate !== undefined ? { headers: { date: responseDate } } : undefined,
        );
      }
      if (req.method === "POST" && url.pathname === "/v1/gates/receipts") {
        const body = JSON.parse(await req.text()) as { comment_id: string; issue: string; receipt: { gate: string } };
        posts.push(body);
        const row = { comment_id: body.comment_id, created_at: at(), marker_version: "v2" as const, payload: body.receipt };
        (store[body.issue] ??= []).push(row);
        return Response.json(
          { comment_id: body.comment_id, issue: body.issue, gate: body.receipt.gate, created_at: row.created_at, record_sha256: sha256Hex(JSON.stringify(body.receipt)), contract_version: "gates-contract/v1" },
          { status: 201 },
        );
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
  work = realpathSync(mkdtempSync(join(sandbox, "work-")));
  mkdirSync(join(work, ".claude"));
  writeFileSync(join(work, ".claude", "surfaces.yml"), REGISTRY);
  store = {};
  posts = [];
  clock = 0;
  requests = 0;
  proseCutoverAt = undefined;
  mandateActive = undefined;
  responseDate = undefined;
  invalidCount = 0;
});

interface Ran {
  code: number;
  out: string;
  err: string;
}

async function surface(args: string[], deps: GateDeps = {}, defaults: GateDefaults = {}): Promise<Ran> {
  let out = "";
  let err = "";
  const ctx = {
    erisDir: REPO,
    env: { HOME: home, PATH: process.env.PATH, GIT_CEILING_DIRECTORIES: sandbox },
    stdout: { write: (s: string) => ((out += s), true) },
    stderr: { write: (s: string) => ((err += s), true) },
    format: "text" as const,
  };
  const all: GateDeps = { home, cwd: work, now: () => new Date("2026-11-17T09:00:00.000Z"), sleep: async () => {}, jitter: () => 0, ...deps };
  try {
    return { code: await surfaceHandler(defaults, all)(args, ctx), out, err };
  } catch (e) {
    if (e instanceof CliExit) return { code: e.code, out, err };
    throw e;
  }
}

const lock = (extra: string[] = ["--authorized", HUMAN]) => surface(["lock", "auth", "--reason", "incident in flight", ...extra]);

describe("surface lock and unlock", () => {
  // admits: the human-write rule at the CLI edge: the same call succeeds only with a human grant, and a refused call sends nothing (observed at exit code, slug and the store's POST count).
  it("refuses a lock without a human grant, locks on one, and a second lock records nothing", async () => {
    const none = await lock([]);
    expect(none.code).toBe(3);
    expect(none.err).toContain("surface-lock-unauthorized");
    const doctrine = await lock(["--authorized", "doctrine:auto"]);
    expect(doctrine.code).toBe(3);
    expect(doctrine.err).toContain("not a human grant");
    expect(posts).toHaveLength(0);

    const locked = await lock();
    expect(locked.code).toBe(0);
    expect(locked.out).toBe(`${posts[0]!.comment_id}\n`);
    expect(locked.err).toContain("locked auth (ledger ABC-9)");
    expect(posts[0]).toMatchObject({ issue: LEDGER, receipt: { gate: "surface-lock", verdict: "PASS", authorized: HUMAN } });
    const again = await lock();
    expect({ code: again.code, out: again.out, posts: posts.length }).toEqual({ code: 0, out: "-\n", posts: 1 });
  });

  // admits: boundary-io: a lock's grant and reason are operator text that errors quote and the receipt carries; a pasted credential must stop either verb before a refusal can print it and before a receipt is posted, naming the flag and rule and never the text, observed at the block and the request log.
  it.each([
    ["lock", "--authorized", (x: string) => `Dan asked: use ${x}`],
    ["lock", "--authorized", (x: string) => `doctrine:${x}`],
    ["lock", "--reason", (x: string) => `the store refused ${x}`],
    ["unlock", "--authorized", (x: string) => `doctrine:${x}`],
    ["unlock", "--reason", (x: string) => `the store refused ${x}`],
  ])("refuses a secret in surface %s %s before quoting or posting it", async (verb, flag, text) => {
    const handle = ["mnd", ORG, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
    if (verb === "unlock") await lock();
    const before = posts.length;
    const run = (value: string) => surface([verb, "auth", ...Object.entries({ "--authorized": HUMAN, "--reason": "incident in flight", [flag]: value }).flat()]);

    const r = await run(text(handle));
    expect({ code: r.code, posts: posts.length - before }).toEqual({ code: 2, posts: 0 });
    expect(r.err).toContain("slug: gate-secret-detected");
    expect(r.err).toContain(`${flag} holds a secret (mandate-handle)`);
    expect(r.out + r.err).not.toContain(handle);

    // PAIRED: the same call with the format named, not pasted, is recorded, so the refusal above is the scan's.
    expect((await run("Dan asked: rotate the leaked `mnd_` handle")).code).toBe(0);
    expect(posts).toHaveLength(before + 1);
  });

  // admits: boundary-io: a distribution's own rule must stop a lock's text before a refusal quotes the grant and before a request leaves; observed at the block and the request count, paired with ordinary text in the same build.
  it.each([
    ["--authorized", "Dan asked: use xyzzy-1234"],
    ["--authorized", "doctrine:xyzzy-1234"],
    ["--reason", "the store refused xyzzy-1234"],
  ])("refuses a distribution's extra rule in surface lock %s %j, sending and quoting nothing", async (flag, value) => {
    const extraSecretRules = (text: string) => (/xyzzy-\d{4}/.test(text) ? ["xyzzy"] : []);
    const run = (given: Record<string, string>) => surface(["lock", "auth", ...Object.entries({ "--authorized": HUMAN, "--reason": "incident in flight", ...given }).flat()], {}, { extraSecretRules });
    const r = await run({ [flag]: value });
    expect({ code: r.code, out: r.out, requests }).toEqual({ code: 2, out: "", requests: 0 });
    expect(r.err).toContain(`${flag} holds a secret (xyzzy)`);
    expect(r.err).not.toContain("xyzzy-1234");
    expect((await run({})).code).toBe(0);
    expect(posts).toHaveLength(1);
  });

  // admits: boundary-io: a caller of `setLock` that did not check the flags itself must still post nothing an extra rule matches, since the receipt write scans what it is handed; observed at the refusal and the POST log, for each text the lock carries.
  it.each([
    ["reason", { reason: "the store refused xyzzy-1234" }],
    ["grant", { authorized: "Dan asked: use xyzzy-1234" }],
    ["actor", { actor: "xyzzy-1234@example.com" }],
  ])("setLock posts no %s an extra rule matches", async (_text, given) => {
    const ep = gatesEndpoint(`http://127.0.0.1:${server.port}`, LOGIN);
    if (!ep.ok) throw new Error(ep.failure.what);
    const run = {
      ep: ep.value,
      g: liveGit({ HOME: home, PATH: process.env.PATH, GIT_CEILING_DIRECTORIES: sandbox }),
      cwd: work,
      now: new Date("2026-11-17T09:00:00.000Z"),
      retry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
      extraSecretRules: (text: string) => (/xyzzy-\d{4}/.test(text) ? ["xyzzy"] : []),
    };
    const lockWith = (over: object) => setLock(run, { name: "auth", to: "locked", reason: "incident in flight", authorized: HUMAN, registry: ".claude/surfaces.yml", actor: "a@example.com", ...over });
    const refused = await lockWith(given).then(
      () => null,
      (e: unknown) => e,
    );
    expect(refused).toBeInstanceOf(GateFailure);
    expect((refused as GateFailure).failure.what).not.toContain("xyzzy-1234");
    expect(posts).toHaveLength(0);
    expect((await lockWith({})).kind).toBe("recorded");
    expect(posts).toHaveLength(1);
  });

  // admits: unlocking restores the open state, and lifting needs the same human grant as locking.
  it("lifts a lock only on a human grant, and a lift of an open surface records nothing", async () => {
    await lock();
    const bad = await surface(["unlock", "auth", "--authorized", "doctrine:auto"]);
    expect(bad.code).toBe(3);
    const lifted = await surface(["unlock", "auth", "--authorized", HUMAN, "--reason", "fixed"]);
    expect(lifted.code).toBe(0);
    expect(lifted.err).toContain("unlocked auth");
    expect(posts[1]).toMatchObject({ receipt: { gate: "surface-lock", verdict: "AMENDED" } });
    const open = await surface(["unlock", "auth", "--authorized", HUMAN]);
    expect({ out: open.out, posts: posts.length }).toEqual({ out: "-\n", posts: 2 });
  });

  // admits: a surface the registry lacks, or one with no ledger, has nothing to lock; each refuses at the edge before any write, and a missing flag is exit 1 as in the private verb.
  it("refuses an unknown surface, a surface with no ledger and a missing --reason", async () => {
    const unknown = await surface(["lock", "nope", "--reason", "x y z", "--authorized", HUMAN]);
    expect(unknown.code).toBe(2);
    expect(unknown.err).toContain("nope: not a surface");
    const ledgerless = await surface(["lock", "billing", "--reason", "x y z", "--authorized", HUMAN]);
    expect(ledgerless.code).toBe(2);
    expect(ledgerless.err).toContain("billing: has no ledger");
    const noReason = await surface(["lock", "auth", "--authorized", HUMAN]);
    expect({ code: noReason.code, err: noReason.err.includes("missing --reason") }).toEqual({ code: 1, err: true });
    expect(posts).toHaveLength(0);
  });

  // admits: a lock this verb writes must read locked to the reader `eris gate ci`'s unlock leg uses (`lockState`), and a lift must read open: the write and read halves live in different files.
  it("writes a lock that lockState reads locked, and a lift it reads open", async () => {
    const rows = () => (store[LEDGER] ?? []).map((r) => ({ commentId: r.comment_id, createdAt: r.created_at, version: r.marker_version, payload: r.payload })) as never;
    await lock();
    expect(lockState(LEDGER, rows()).locked).toBe(true);
    await surface(["unlock", "auth", "--authorized", HUMAN, "--reason", "fixed"]);
    expect(lockState(LEDGER, rows()).locked).toBe(false);
  });

  // admits: integration: surface digest and setLock must pass surface name + prose_cutover_at into lockState so post-cutover un-stamped prose lifts stay locked while direct-root v3 surface:unlock lifts open them.
  it("keeps post-cutover prose lifts locked in surface digest and accepts direct-root v3 surface:unlock lifts", async () => {
    await lock();
    await surface(["unlock", "auth", "--authorized", HUMAN, "--reason", "prose lift"]);
    proseCutoverAt = "2026-11-17T09:00:00.000Z";
    const stillLocked = await surface(["digest"]);
    expect(stillLocked.out).toContain("auth\tABC-9\t0\t0\t0\tlocked\n");

    // Post-cutover prose `surface unlock` must refuse with surface-lock-unauthorized instead of writing a dead AMENDED receipt.
    const postPosts = posts.length;
    const refusedUnlock = await surface(["unlock", "auth", "--authorized", HUMAN, "--reason", "post-cutover prose"]);
    expect(refusedUnlock.code).toBe(3);
    expect(refusedUnlock.err).toContain("slug: surface-lock-unauthorized");
    expect(posts.length).toBe(postPosts);

    const ROOT = "01JZ8K3M4N5P6Q7R8S9T0V1W3R";
    (store[LEDGER] ??= []).push({
      comment_id: "c-v3-lift",
      created_at: at(),
      marker_version: "v2",
      payload: {
        schema: GATE_RECEIPT_SCHEMA_V3,
        gate: "surface-lock",
        issue: LEDGER,
        verdict: "AMENDED",
        artifact: { _tag: "file", path: "/x", sha256: sha256Hex("x") },
        actor: "op@example.com",
        evidence: [{ kind: "text", content: "lifted auth: stamped", sha256: sha256Hex("lifted auth: stamped") }],
        recorded_at: "2026-11-17T10:00:10.000Z",
        mandate: {
          id: ROOT,
          use_id: "01JZ8K3M4N5P6Q7R8S9T0V1W01",
          root_id: ROOT,
          scope: surfaceUnlockScope("auth", LEDGER)!,
          chain_digest: "A".repeat(43),
          attestation: "aa.bb.cc",
        },
      },
    });
    const lifted = await surface(["digest"]);
    expect(lifted.out).toContain("auth\tABC-9\t0\t0\t0\topen\n");
    const noopUnlock = await surface(["unlock", "auth", "--authorized", HUMAN]);
    expect(noopUnlock.out).toBe("-\n");
  });
});

describe("surface digest", () => {
  // admits: the digest rolls up receipts by action inside the window; paired with an empty window, a locked surface and a receipt outside the window, observed as the exact stdout rows.
  it("prints one row per surface and a roll-up line", async () => {
    const empty = await surface(["digest"]);
    expect(empty.out).toBe("auth\tABC-9\t0\t0\t0\topen\nbilling\t-\t0\t0\t0\t-\n@digest\tunlocked one-way since Nov-16: none; locked: none\n");

    const spend = (gate: string, createdAt: string) =>
      (store[LEDGER] ??= []).push({
        comment_id: `s-${gate}-${createdAt}`,
        created_at: createdAt,
        marker_version: "v2",
        payload: { schema: "gate-receipt@v2", gate, issue: LEDGER, verdict: "PASS", artifact: { _tag: "file", path: "/x", sha256: sha256Hex("x") }, actor: "a", evidence: [], recorded_at: createdAt },
      });
    spend("unlocked-merge", "2026-11-17T08:00:00.000Z");
    spend("unlocked-merge", "2026-11-01T08:00:00.000Z");
    await lock();
    const week = await surface(["digest", "--since", "7d"]);
    expect(week.out).toContain("auth\tABC-9\t1\t0\t0\tlocked\n");
    expect(week.out).toBe("auth\tABC-9\t1\t0\t0\tlocked\nbilling\t-\t0\t0\t0\t-\n@digest\tunlocked one-way since Nov-10: 1 (merge 1) on auth; locked: auth\n");
  });

  // admits: a malformed window is a usage error before any read, and an invalid registry is a precondition failure (exit 3), as in the private verb.
  it("refuses a bad --since and an invalid registry", async () => {
    const bad = await surface(["digest", "--since", "soon"]);
    expect({ code: bad.code, err: bad.err.includes("not <n>h or <n>d") }).toEqual({ code: 1, err: true });
    writeFileSync(join(work, ".claude", "surfaces.yml"), "surfaces: {}\nglobs: [x]\n");
    const invalid = await surface(["digest"]);
    expect(invalid.code).toBe(3);
    expect(invalid.err).toContain("gate-surfaces-invalid");
  });

  // admits: integration: open ledgers in setLock and surfaceDigest must fail closed (gate-contract-mismatch) on undecodable rows via decodeListedReceipt, while locked ledgers keep counting undecodable unlocked-* rows and honour strict timezone offsets via parseTimestampNs.
  it("validates open ledgers via decodeListedReceipt in setLock and surfaceDigest and counts undecodable unlocked-* rows on locked ledgers", async () => {
    const undecUnlocked: StoredRow = {
      comment_id: "c-undec-unlock",
      created_at: "2026-11-17T10:00:00+02:00", // 08:00:00Z, inside 24h window from 2026-11-17T09:00:00Z
      marker_version: "v2",
      payload: { schema: "gate-receipt@v4", gate: "unlocked-merge", issue: LEDGER },
    };
    store[LEDGER] = [undecUnlocked];

    const openDigest = await surface(["digest"]);
    expect(openDigest.code).toBe(3);
    expect(openDigest.err).toContain("slug: gate-contract-mismatch");

    const openUnlock = await surface(["unlock", "auth", "--authorized", HUMAN, "--reason", "check"]);
    expect(openUnlock.code).toBe(3);
    expect(openUnlock.err).toContain("slug: gate-contract-mismatch");

    // Emergency kill switch (`surface lock`) must NOT be bricked by an undecodable non-lock row on an open ledger.
    const emergencyLock = await lock();
    expect(emergencyLock.code).toBe(0);
    expect(posts).toHaveLength(1);

    // Open ledger with server-reported `invalid > 0` also fails closed in `surface digest` and `surface unlock`.
    store[LEDGER] = [];
    invalidCount = 1;
    const invalidDigest = await surface(["digest"]);
    expect(invalidDigest.code).toBe(3);
    expect(invalidDigest.err).toContain("slug: gate-contract-mismatch");
    const invalidUnlock = await surface(["unlock", "auth", "--authorized", HUMAN, "--reason", "check"]);
    expect(invalidUnlock.code).toBe(3);
    expect(invalidUnlock.err).toContain("slug: gate-contract-mismatch");
    invalidCount = 0;

    // Once locked, surfaceDigest stays locked, counts the undecodable unlocked-merge row (inside window by UTC offset), and excludes out-of-window offsets.
    store[LEDGER] = [
      {
        comment_id: "c-lock-1",
        created_at: "2026-11-17T08:30:00.000Z",
        marker_version: "v2",
        payload: {
          schema: "gate-receipt@v2",
          gate: "surface-lock",
          issue: LEDGER,
          verdict: "PASS",
          authorized: HUMAN,
          artifact: { _tag: "file", path: "/x", sha256: sha256Hex("x") },
          actor: "a",
          evidence: [{ kind: "text", content: "locked auth: incident", sha256: sha256Hex("locked auth: incident") }],
          recorded_at: "2026-11-17T08:30:00.000Z",
        },
      },
      undecUnlocked,
      {
        comment_id: "c-old-offset",
        created_at: "2026-11-16T10:30:00+02:00", // 08:30:00Z on Nov 16 -> outside 24h window starting 09:00:00Z Nov 16
        marker_version: "v2",
        payload: { schema: "gate-receipt@v4", gate: "unlocked-deploy", issue: LEDGER },
      },
    ];
    const lockedDigest = await surface(["digest"]);
    expect(lockedDigest.code).toBe(0);
    expect(lockedDigest.out).toContain("auth\tABC-9\t1\t0\t0\tlocked\n");

    // Lifting a locked surface whose ledger holds an undecodable row or invalid > 0 must also fail closed (zero writes).
    const beforeLockedUnlock = posts.length;
    const lockedUnlockUndec = await surface(["unlock", "auth", "--authorized", HUMAN, "--reason", "lift corrupt"]);
    expect(lockedUnlockUndec.code).toBe(3);
    expect(lockedUnlockUndec.err).toContain("slug: gate-contract-mismatch");
    expect(posts.length).toBe(beforeLockedUnlock);

    store[LEDGER] = [store[LEDGER]![0]!];
    invalidCount = 1;
    const lockedUnlockInvalid = await surface(["unlock", "auth", "--authorized", HUMAN, "--reason", "lift invalid"]);
    expect(lockedUnlockInvalid.code).toBe(3);
    expect(lockedUnlockInvalid.err).toContain("slug: gate-contract-mismatch");
    expect(posts.length).toBe(beforeLockedUnlock);
    invalidCount = 0;
  });

  // admits: boundary-io: CLI surface name lookup must use Object.hasOwn so constructor does not resolve Object.prototype.constructor.
  it("refuses prototype property names such as constructor as unknown surfaces", async () => {
    const r = await surface(["lock", "constructor", "--reason", "test", "--authorized", HUMAN]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("constructor: not a surface in");
    expect(r.err).not.toContain("has no ledger");
  });

  // admits: integration: lockState, surface digest, and setLock must enforce mandate_active: true even when prose_cutover_at is unset, and setLock must refuse prose unlocks against server Date / receipt timestamps (and missing/malformed Date) even when local client clock is skewed backward.
  it("enforces mandate_active without prose_cutover_at and guards setLock against local-clock skew using server time", async () => {
    // 1. mandate_active: true without prose_cutover_at keeps prose lift locked in digest and refuses prose surface unlock.
    await lock();
    await surface(["unlock", "auth", "--authorized", HUMAN, "--reason", "prose lift"]);
    proseCutoverAt = undefined;
    mandateActive = true;
    const lockedUnderMandate = await surface(["digest"]);
    expect(lockedUnderMandate.out).toContain("auth\tABC-9\t0\t0\t0\tlocked\n");

    const postsBefore = posts.length;
    const refusedUnderMandate = await surface(["unlock", "auth", "--authorized", HUMAN, "--reason", "prose under mandate"]);
    expect(refusedUnderMandate.code).toBe(3);
    expect(refusedUnderMandate.err).toContain("slug: surface-lock-unauthorized");
    expect(refusedUnderMandate.err).toContain("Mandate is active");
    expect(posts.length).toBe(postsBefore);

    // Direct-root v3 surface:unlock lifts it under mandate_active: true.
    const ROOT = "01JZ8K3M4N5P6Q7R8S9T0V1W3R";
    (store[LEDGER] ??= []).push({
      comment_id: "c-v3-mandate-lift",
      created_at: at(),
      marker_version: "v2",
      payload: {
        schema: GATE_RECEIPT_SCHEMA_V3,
        gate: "surface-lock",
        issue: LEDGER,
        verdict: "AMENDED",
        artifact: { _tag: "file", path: "/x", sha256: sha256Hex("x") },
        actor: "op@example.com",
        evidence: [{ kind: "text", content: "lifted auth: stamped", sha256: sha256Hex("lifted auth: stamped") }],
        recorded_at: "2026-11-17T10:00:10.000Z",
        mandate: {
          id: ROOT,
          use_id: "01JZ8K3M4N5P6Q7R8S9T0V1W02",
          root_id: ROOT,
          scope: surfaceUnlockScope("auth", LEDGER)!,
          chain_digest: "A".repeat(43),
          attestation: "aa.bb.cc",
        },
      },
    });
    expect((await surface(["digest"])).out).toContain("auth\tABC-9\t0\t0\t0\topen\n");

    // 2. Clock skew attack: lock created BEFORE cutover (08:00Z < 10:00Z), client local clock skewed back to 2020-01-01,
    //    but HTTP Date server time is 12:00Z (>= 10:00Z) -> setLock MUST refuse with 0 POSTs!
    mandateActive = false;
    store[LEDGER] = [
      {
        comment_id: "c-early-lock",
        created_at: "2026-11-17T08:00:00.000Z",
        marker_version: "v2",
        payload: {
          schema: "gate-receipt@v2",
          gate: "surface-lock",
          issue: LEDGER,
          verdict: "PASS",
          authorized: HUMAN,
          artifact: { _tag: "file", path: "/x", sha256: sha256Hex("x") },
          actor: "op@example.com",
          evidence: [{ kind: "text", content: "locked auth: incident", sha256: sha256Hex("locked auth: incident") }],
          recorded_at: "2026-11-17T08:00:00.000Z",
        },
      },
    ];
    proseCutoverAt = "2026-11-17T10:00:00.000Z";
    responseDate = "Tue, 17 Nov 2026 12:00:00 GMT";
    const skewedNow = () => new Date("2020-01-01T00:00:00.000Z");
    const postsBeforeSkew = posts.length;
    const skewedRefusal = await surface(["unlock", "auth", "--authorized", HUMAN, "--reason", "skewed client"], { now: skewedNow });
    expect(skewedRefusal.code).toBe(3);
    expect(skewedRefusal.err).toContain("slug: surface-lock-unauthorized");
    expect(posts.length).toBe(postsBeforeSkew);

    // 3. Missing Date header or malformed Date header under proseCutoverAt fails closed with 0 POSTs.
    const stripDateFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await fetch(input, init);
      const headers = new Headers(res.headers);
      headers.delete("date");
      return new Response(await res.arrayBuffer(), { status: res.status, headers });
    }) as typeof globalThis.fetch;
    const noDateRefusal = await surface(["unlock", "auth", "--authorized", HUMAN, "--reason", "no date"], { now: skewedNow, fetch: stripDateFetch });
    expect(noDateRefusal.code).toBe(3);
    expect(noDateRefusal.err).toContain("slug: surface-lock-unauthorized");
    expect(noDateRefusal.err).toContain("cannot verify server time");
    expect(posts.length).toBe(postsBeforeSkew);

    const badDateFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await fetch(input, init);
      const headers = new Headers(res.headers);
      headers.set("date", "not-an-http-date");
      return new Response(await res.arrayBuffer(), { status: res.status, headers });
    }) as typeof globalThis.fetch;
    const badDateRefusal = await surface(["unlock", "auth", "--authorized", HUMAN, "--reason", "bad date"], { now: skewedNow, fetch: badDateFetch });
    expect(badDateRefusal.code).toBe(3);
    expect(badDateRefusal.err).toContain("slug: surface-lock-unauthorized");
    expect(posts.length).toBe(postsBeforeSkew);

    // 4. Genuine pre-cutover (server Date 09:00Z, lock 08:00Z, local now 09:00Z all < 10:00Z) allows prose unlock!
    responseDate = "Tue, 17 Nov 2026 09:00:00 GMT";
    const preCutoverOk = await surface(["unlock", "auth", "--authorized", HUMAN, "--reason", "legit pre-cutover"], {
      now: () => new Date("2026-11-17T09:00:00.000Z"),
    });
    expect(preCutoverOk.code).toBe(0);
    expect(posts.length).toBe(postsBeforeSkew + 1);
  });
});
