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
import * as Redacted from "effect/Redacted";
import { GATE_RECEIPT_SCHEMA_V3, gatesEndpoint, parseMandateHandle, sha256Hex, surfaceUnlockScope } from "eris/gates-contract";
import { GateFailure } from "../plugins/gate/failure";
import { type GateDeps } from "../plugins/gate/gate";
import { liveGit } from "../plugins/gate/git";
import type { GateDefaults } from "../plugins/gate/index";
import { lockState } from "../plugins/gate/ledger";
import { resolveMandateSurfaceUnlock } from "../plugins/gate/mandate";
import { setLock } from "../plugins/gate/surface-lock";
import { surfaceHandler } from "../plugins/gate/surface-verb";
import { CliExit } from "../src/cli/ts-verb";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
const ORG = "01HZX3K5Q8W2N4R6T8V0Y2B4D6";
const OTHER_ORG = "01HZX3K5Q8W2N4R6T8V0Y2B4D7";
const LOGIN = ["sib", ORG, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const HANDLE_ROOT = ["mnd", ORG, "R0oT1234567890AbCdEfGhIjKlMnOpQrStUvWxYz-_A"].join("_");
const HANDLE_CHILD = ["mnd", ORG, "Ch1Ld234567890AbCdEfGhIjKlMnOpQrStUvWxYz-_B"].join("_");
const HANDLE_WRONG_SURFACE = ["mnd", ORG, "Wr0Ng234567890AbCdEfGhIjKlMnOpQrStUvWxYz-_C"].join("_");
const HANDLE_UNKNOWN = ["mnd", ORG, "A".repeat(43)].join("_");
const HANDLE_OTHER_ORG = ["mnd", OTHER_ORG, "B".repeat(43)].join("_");
const SESSION = "session:ses_surface_a";
const OTHER_SESSION = "session:ses_surface_b";
const LEDGER = "ABC-9";
const UNLOCK_SCOPE = surfaceUnlockScope("auth", LEDGER)!;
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
  payload: Record<string, unknown>;
  record_sha256?: string;
}

interface MandateEntry {
  readonly id: string;
  readonly rootId: string;
  readonly org: string;
  readonly session: string;
  readonly scopes: readonly string[];
  maxUses: number;
  usesSpent: number;
  revoked: boolean;
}

let sandbox: string;
let home: string;
let work: string;
let server: ReturnType<typeof Bun.serve>;
let store: Record<string, StoredRow[]>;
let posts: { comment_id: string; issue: string; receipt: Record<string, unknown>; prose?: string; mandate_handle?: string }[];
let mandates: Map<string, MandateEntry>;
let uses: Array<{ readonly session: string; readonly scope: string }>;
let clock: number;
let requests: number;
let proseCutoverAt: string | undefined;
let mandateActive: boolean | undefined;
let responseDate: string | undefined;
let invalidCount = 0;
let ignoreMandateHandle = false;
let omitRecordSha = false;
let overrideRecordSha: ((submittedSha: string, stampedSha: string) => string) | undefined;
let mandateUnavailable = false;
let rateLimitRemaining = 0;

const problem = (status: number, code: string) =>
  Response.json({ type: "about:blank", status, code }, { status, headers: { "content-type": "application/problem+json" } });

const at = () => new Date(Date.UTC(2026, 10, 17, 10, 0, clock++)).toISOString();

function resolveSurfaceUnlockScope(body: { issue: string; receipt: Record<string, unknown> }): string | null {
  if (body.receipt.gate !== "surface-lock" || body.receipt.verdict !== "AMENDED") return null;
  const evidence = Array.isArray(body.receipt.evidence) ? body.receipt.evidence : [];
  const surfaces = [
    ...new Set(
      evidence.flatMap((e) => {
        if (typeof e !== "object" || e === null || (e as { kind?: unknown }).kind !== "text") return [];
        const content = (e as { content?: unknown }).content;
        if (typeof content !== "string") return [];
        const m = /^lifted ([a-z0-9]+(?:-[a-z0-9]+)*): /.exec(content);
        return m !== null ? [m[1]!] : [];
      }),
    ),
  ];
  if (surfaces.length !== 1) return null;
  return surfaceUnlockScope(surfaces[0]!, body.issue);
}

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
        const receipts = (store[issue] ?? []).map((r) => ({ ...r, source: "olympus", record_sha256: r.record_sha256 ?? null, author: { kind: "app", name: null } }));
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
        const body = JSON.parse(await req.text()) as { comment_id: string; issue: string; receipt: Record<string, unknown>; prose?: string; mandate_handle?: string };
        posts.push(body);
        if (rateLimitRemaining > 0) {
          rateLimitRemaining--;
          return problem(429, "rate_limited");
        }
        const existing = (store[body.issue] ?? []).find((r) => r.comment_id === body.comment_id);
        if (existing !== undefined) {
          return Response.json(
            {
              comment_id: existing.comment_id,
              issue: body.issue,
              gate: String(body.receipt.gate),
              created_at: existing.created_at,
              ...(omitRecordSha ? {} : { record_sha256: existing.record_sha256 }),
              contract_version: "gates-contract/v1",
            },
            { status: 201 },
          );
        }
        let payload: Record<string, unknown> = body.receipt;
        if (body.mandate_handle !== undefined && !ignoreMandateHandle) {
          if (mandateUnavailable) return problem(503, "mandate_unavailable");
          if (body.receipt.mandate !== undefined) return problem(422, "mandate_client_supplied");
          if (/(?:mnd|mct)_[0-9A-HJKMNP-TV-Z]{26}_[A-Za-z0-9_-]{43}/.test(JSON.stringify(body.receipt) + (body.prose ?? ""))) {
            return problem(422, "handle_in_receipt");
          }
          const entry = mandates.get(body.mandate_handle);
          if (entry === undefined) {
            const handleOrg = body.mandate_handle.split("_")[1];
            if (handleOrg !== undefined && handleOrg !== ORG) return problem(401, "org_mismatch");
            return problem(404, "unknown_mandate");
          }
          if (entry.org !== ORG) return problem(401, "org_mismatch");
          if (entry.revoked) return problem(401, "revoked");
          const actor = String(body.receipt.actor ?? "");
          if (!actor.startsWith("session:")) return problem(422, "mandate_session_required");
          if (actor !== entry.session) return problem(403, "mandate_out_of_path");
          const scope = resolveSurfaceUnlockScope(body);
          if (scope === null) return problem(422, "mandate_act_unsupported");
          if (!entry.scopes.includes(scope) || entry.id !== entry.rootId) return problem(403, "not_covered");
          if (entry.usesSpent >= entry.maxUses) return problem(403, "exhausted");
          entry.usesSpent++;
          uses.push({ session: actor, scope });
          payload = {
            ...body.receipt,
            schema: GATE_RECEIPT_SCHEMA_V3,
            mandate: {
              id: entry.id,
              use_id: `01JZ8K3M4N5P6Q7R8S9T0V1W${String(entry.usesSpent).padStart(2, "0")}`,
              root_id: entry.rootId,
              scope,
              chain_digest: "A".repeat(43),
              attestation: "aa.bb.cc",
            },
          };
        }
        const submittedSha = sha256Hex(JSON.stringify(body.receipt));
        const sha = sha256Hex(JSON.stringify(payload));
        const replySha = overrideRecordSha !== undefined ? overrideRecordSha(submittedSha, sha) : sha;
        const row: StoredRow = { comment_id: body.comment_id, created_at: at(), marker_version: "v2" as const, payload, record_sha256: sha };
        (store[body.issue] ??= []).push(row);
        return Response.json(
          {
            comment_id: body.comment_id,
            issue: body.issue,
            gate: String(body.receipt.gate),
            created_at: row.created_at,
            ...(omitRecordSha ? {} : { record_sha256: replySha }),
            contract_version: "gates-contract/v1",
          },
          { status: 201 },
        );
      }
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
  work = realpathSync(mkdtempSync(join(sandbox, "work-")));
  mkdirSync(join(work, ".claude"));
  writeFileSync(join(work, ".claude", "surfaces.yml"), REGISTRY);
  store = {};
  posts = [];
  mandates = new Map([
    [
      HANDLE_ROOT,
      {
        id: "01JZ8K3M4N5P6Q7R8S9T0V1W3R",
        rootId: "01JZ8K3M4N5P6Q7R8S9T0V1W3R",
        org: ORG,
        session: SESSION,
        scopes: [UNLOCK_SCOPE],
        maxUses: 2,
        usesSpent: 0,
        revoked: false,
      },
    ],
    [
      HANDLE_CHILD,
      {
        id: "01JZ8K3M4N5P6Q7R8S9T0V1W3C",
        rootId: "01JZ8K3M4N5P6Q7R8S9T0V1W3R",
        org: ORG,
        session: SESSION,
        scopes: [UNLOCK_SCOPE],
        maxUses: 2,
        usesSpent: 0,
        revoked: false,
      },
    ],
    [
      HANDLE_WRONG_SURFACE,
      {
        id: "01JZ8K3M4N5P6Q7R8S9T0V1W4R",
        rootId: "01JZ8K3M4N5P6Q7R8S9T0V1W4R",
        org: ORG,
        session: SESSION,
        scopes: [surfaceUnlockScope("billing", LEDGER)!],
        maxUses: 2,
        usesSpent: 0,
        revoked: false,
      },
    ],
  ]);
  uses = [];
  clock = 0;
  requests = 0;
  proseCutoverAt = undefined;
  mandateActive = undefined;
  responseDate = undefined;
  invalidCount = 0;
  ignoreMandateHandle = false;
  omitRecordSha = false;
  overrideRecordSha = undefined;
  mandateUnavailable = false;
  rateLimitRemaining = 0;
});

interface Ran {
  code: number;
  out: string;
  err: string;
}

async function surface(
  args: string[],
  deps: GateDeps = {},
  defaults: GateDefaults = {},
  extraEnv: Record<string, string | undefined> = {},
): Promise<Ran> {
  let out = "";
  let err = "";
  const ctx = {
    erisDir: REPO,
    env: { HOME: home, PATH: process.env.PATH, GIT_CEILING_DIRECTORIES: sandbox, ...extraEnv },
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

describe("surface unlock --mandate", () => {
  const SESSION_ENV = { OPENCODE_SESSION_ID: "ses_surface_a" };
  const OTHER_SESSION_ENV = { OPENCODE_SESSION_ID: "ses_surface_b" };
  const everything = (runs: Ran[]) =>
    [...runs.flatMap((r) => [r.out, r.err]), ...Object.values(store).flat().map((r) => JSON.stringify(r.payload))].join("\n");

  // admits: integration: end-to-end surface unlock --mandate -> POST /v1/gates/receipts -> v3 surface:unlock stamp -> GET -> surface digest & noop flow under mandate_active and post-cutover; verifies single spend, open state, noop without spend, and zero handle leakage.
  it("stamps gate-receipt@v3 on surface unlock --mandate under mandate_active and post-cutover, opens digest, noops without spending again, and never echoes the handle", async () => {
    await lock();
    mandateActive = true;
    proseCutoverAt = "2026-11-17T09:00:00.000Z";

    const lifted = await surface(["unlock", "auth", "--mandate", HANDLE_ROOT, "--reason", "incident cleared"], {}, {}, SESSION_ENV);
    expect(lifted.code).toBe(0);
    const stored = store[LEDGER]!;
    expect(stored).toHaveLength(2);
    expect(lifted.out).toBe(`${stored[1]!.comment_id}\n`);
    expect(lifted.err).toContain(`unlocked auth (ledger ${LEDGER}, mandate stamped, record ${stored[1]!.record_sha256!.slice(0, 12)})`);
    expect(stored[1]!.payload).toMatchObject({
      schema: GATE_RECEIPT_SCHEMA_V3,
      gate: "surface-lock",
      issue: LEDGER,
      verdict: "AMENDED",
      actor: SESSION,
      mandate: { id: "01JZ8K3M4N5P6Q7R8S9T0V1W3R", root_id: "01JZ8K3M4N5P6Q7R8S9T0V1W3R", scope: UNLOCK_SCOPE },
    });
    expect(stored[1]!.payload.authorized).toBeUndefined();
    expect(uses).toEqual([{ session: SESSION, scope: UNLOCK_SCOPE }]);

    const digest = await surface(["digest"]);
    expect(digest.code).toBe(0);
    expect(digest.out).toContain("auth\tABC-9\t0\t0\t0\topen\n");

    // Re-running unlock on an already-open surface must noop with zero POSTs and zero extra mandate spends.
    const postsBeforeNoop = posts.length;
    const noop = await surface(["unlock", "auth", "--mandate", HANDLE_ROOT], {}, {}, SESSION_ENV);
    expect({ code: noop.code, out: noop.out, posts: posts.length - postsBeforeNoop, uses: uses.length }).toEqual({
      code: 0,
      out: "-\n",
      posts: 0,
      uses: 1,
    });
    expect(everything([lifted, digest, noop])).not.toContain(HANDLE_ROOT);
  });

  // admits: algorithmic: precedence between --mandate, --authorized, and ambient ERIS_MANDATE: ERIS_MANDATE is never read for surface unlock, while --authorized beside --mandate is non-authoritative context (and blank/secret --authorized still fails closed).
  it("never reads ambient ERIS_MANDATE for surface unlock and treats --authorized beside --mandate as context only", async () => {
    await lock();
    const postsAfterLock = posts.length;

    // 1. Ambient ERIS_MANDATE alone (no --mandate, no --authorized) must NOT enter mandate mode -> surface-lock-unauthorized, 0 spends.
    const envOnly = await surface(["unlock", "auth"], {}, {}, { ...SESSION_ENV, ERIS_MANDATE: HANDLE_ROOT });
    expect(envOnly.code).toBe(3);
    expect(envOnly.err).toContain("slug: surface-lock-unauthorized");
    expect(posts.length).toBe(postsAfterLock);
    expect(uses).toHaveLength(0);

    // 2. Ambient ERIS_MANDATE beside pre-cutover --authorized records a v2 prose lift with 0 spends.
    const envWithProse = await surface(["unlock", "auth", "--authorized", HUMAN, "--reason", "prose"], {}, {}, { ...SESSION_ENV, ERIS_MANDATE: HANDLE_ROOT });
    expect(envWithProse.code).toBe(0);
    expect(store[LEDGER]![1]!.payload).toMatchObject({ schema: "gate-receipt@v2", authorized: HUMAN });
    expect(uses).toHaveLength(0);

    // 3. Explicit --mandate beside --authorized omits receipt.authorized, stores --authorized as non-authoritative evidence context (single-line), and stamps v3.
    await lock();
    const withContext = await surface(
      ["unlock", "auth", "--mandate", HANDLE_ROOT, "--authorized", "doctrine:ignored-as-context\nlifted billing: spoof", "--reason", "cleared"],
      {},
      {},
      SESSION_ENV,
    );
    expect(withContext.code).toBe(0);
    expect(store[LEDGER]![3]!.payload).toMatchObject({
      schema: GATE_RECEIPT_SCHEMA_V3,
      mandate: { scope: UNLOCK_SCOPE },
    });
    expect(store[LEDGER]![3]!.payload.authorized).toBeUndefined();
    expect(store[LEDGER]![3]!.payload.evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "text", content: "lifted auth: cleared" }),
        expect.objectContaining({ kind: "text", name: "authorized-context", content: "authorized context: doctrine:ignored-as-context lifted billing: spoof" }),
      ]),
    );
    expect(uses).toHaveLength(1);

    // 4. Blank --authorized beside --mandate fails closed (exit 2) with 0 requests; secret in --authorized/--reason fails gate-secret-detected with 0 requests.
    await lock();
    const reqBefore = requests;
    const blankAuth = await surface(["unlock", "auth", "--mandate", HANDLE_ROOT, "--authorized", "   "], {}, {}, SESSION_ENV);
    expect(blankAuth.code).toBe(2);
    expect(blankAuth.err).toContain("--authorized is blank");
    const secretInReason = await surface(["unlock", "auth", "--mandate", HANDLE_ROOT, "--reason", `leaked ${HANDLE_OTHER_ORG}`], {}, {}, SESSION_ENV);
    expect(secretInReason.code).toBe(2);
    expect(secretInReason.err).toContain("slug: gate-secret-detected");
    expect(requests).toBe(reqBefore);
    expect(everything([envOnly, envWithProse, withContext, blankAuth, secretInReason])).not.toContain(HANDLE_ROOT);
    expect(everything([secretInReason])).not.toContain(HANDLE_OTHER_ORG);
  });

  // admits: boundary-io: local validation ordering for surface unlock --mandate must fail before login/network calls on malformed handle, non-session actor, unknown/ledgerless surface, invalid mandate scope, and surface lock --mandate, never echoing handles.
  it("refuses locally with zero HTTP requests (even with no login) on malformed handle, non-session actor, invalid scope, or surface lock --mandate", async () => {
    const noLoginHome = realpathSync(mkdtempSync(join(sandbox, "nologin-")));
    const noLogin = (args: string[], extraEnv: Record<string, string | undefined> = {}) =>
      surface(args, { home: noLoginHome }, {}, { HOME: noLoginHome, ...extraEnv });

    const badSecret = "mnd_not-a-handle-secret-value";
    const bad = await noLogin(["unlock", "auth", "--mandate", badSecret], SESSION_ENV);
    expect(bad.code).toBe(3);
    expect(bad.err).toContain("slug: mandate-handle-malformed");
    expect(bad.err).not.toContain("not-a-handle-secret-value");

    const empty = await noLogin(["unlock", "auth", "--mandate", ""], SESSION_ENV);
    expect(empty.code).toBe(1);

    const blank = await noLogin(["unlock", "auth", "--mandate", "   "], SESSION_ENV);
    expect(blank.code).toBe(3);
    expect(blank.err).toContain("slug: mandate-handle-malformed");

    const human = await noLogin(["unlock", "auth", "--mandate", HANDLE_ROOT, "--actor", "op@example.test"]);
    expect(human.code).toBe(3);
    expect(human.err).toContain("slug: mandate-session-required");

    const subagent = await noLogin(["unlock", "auth", "--mandate", HANDLE_ROOT, "--actor", "session:subagent:worker-1"]);
    expect(subagent.code).toBe(3);
    expect(subagent.err).toContain("slug: mandate-session-required");

    const unknownSurface = await noLogin(["unlock", "nope", "--mandate", HANDLE_ROOT], SESSION_ENV);
    expect(unknownSurface.code).toBe(2);
    expect(unknownSurface.err).toContain("nope: not a surface");

    const ledgerless = await noLogin(["unlock", "billing", "--mandate", HANDLE_ROOT], SESSION_ENV);
    expect(ledgerless.code).toBe(2);
    expect(ledgerless.err).toContain("billing: has no ledger");

    // A ledger key like ABC-0 passes registry LEDGER_KEY but fails canonical surfaceUnlockScope -> mandate-act-unsupported before any HTTP call.
    const zeroLedgerFile = join(work, "zero-ledger.yml");
    writeFileSync(zeroLedgerFile, "surfaces:\n  auth:\n    paths: ['src/auth/**']\n    ledger: ABC-0\n");
    const badScope = await noLogin(["unlock", "auth", "--mandate", HANDLE_ROOT, "--registry", zeroLedgerFile], SESSION_ENV);
    expect(badScope.code).toBe(3);
    expect(badScope.err).toContain("slug: mandate-act-unsupported");

    // `surface lock` does not accept --mandate at the CLI or in direct `setLock` calls.
    const lockFlag = await noLogin(["lock", "auth", "--reason", "halt", "--mandate", HANDLE_ROOT], SESSION_ENV);
    expect(lockFlag.code).toBe(1);

    const ep = gatesEndpoint(`http://127.0.0.1:${server.port}`, LOGIN);
    if (!ep.ok) throw new Error(ep.failure.what);
    const run = {
      ep: ep.value,
      g: liveGit({ HOME: home, PATH: process.env.PATH, GIT_CEILING_DIRECTORIES: sandbox }),
      cwd: work,
      now: new Date("2026-11-17T09:00:00.000Z"),
      retry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
    };
    const parsedHandle = Redacted.make(parseMandateHandle(HANDLE_ROOT)!);
    const directLockErr = await setLock(run, { name: "auth", to: "locked", reason: "halt", registry: ".claude/surfaces.yml", actor: SESSION, mandate: parsedHandle }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(directLockErr).toBeInstanceOf(GateFailure);
    expect((directLockErr as GateFailure).failure.slug).toBe("mandate-act-unsupported");

    const directHumanActorErr = await setLock(run, { name: "auth", to: "open", reason: "lift", registry: ".claude/surfaces.yml", actor: "op@example.com", mandate: parsedHandle }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(directHumanActorErr).toBeInstanceOf(GateFailure);
    expect((directHumanActorErr as GateFailure).failure.slug).toBe("mandate-session-required");

    expect(requests).toBe(0);
    expect(uses).toEqual([]);
    expect(everything([bad, empty, blank, human, subagent, unknownSurface, ledgerless, badScope, lockFlag])).not.toContain(HANDLE_ROOT);
  });

  // admits: boundary-io: real HTTP gateway mandate refusals, unstamped v2 mandate-not-stamped reporting, corrupt-ledger fail-closed guard, and 429 idempotent comment_id replay on surface unlock --mandate.
  it("maps gateway refusals to exact mandate-* slugs, fails closed on unstamped v2 and corrupt ledgers, and replays 429 with one spend", async () => {
    await lock();
    mandateActive = true;

    const delegated = await surface(["unlock", "auth", "--mandate", HANDLE_CHILD], {}, {}, SESSION_ENV);
    expect(delegated.code).toBe(3);
    expect(delegated.err).toContain("slug: mandate-not-covered");

    const wrongSurface = await surface(["unlock", "auth", "--mandate", HANDLE_WRONG_SURFACE], {}, {}, SESSION_ENV);
    expect(wrongSurface.code).toBe(3);
    expect(wrongSurface.err).toContain("slug: mandate-not-covered");

    const outOfPath = await surface(["unlock", "auth", "--mandate", HANDLE_ROOT], {}, {}, OTHER_SESSION_ENV);
    expect(outOfPath.code).toBe(3);
    expect(outOfPath.err).toContain("slug: mandate-out-of-path");

    const unknown = await surface(["unlock", "auth", "--mandate", HANDLE_UNKNOWN], {}, {}, SESSION_ENV);
    expect(unknown.code).toBe(3);
    expect(unknown.err).toContain("slug: mandate-unknown-mandate");

    const wrongOrg = await surface(["unlock", "auth", "--mandate", HANDLE_OTHER_ORG], {}, {}, SESSION_ENV);
    expect(wrongOrg.code).toBe(3);
    expect(wrongOrg.err).toContain("slug: mandate-org-mismatch");
    expect(wrongOrg.err).not.toContain("eris-login-required");

    mandates.get(HANDLE_ROOT)!.usesSpent = mandates.get(HANDLE_ROOT)!.maxUses;
    const exhausted = await surface(["unlock", "auth", "--mandate", HANDLE_ROOT], {}, {}, SESSION_ENV);
    expect(exhausted.code).toBe(3);
    expect(exhausted.err).toContain("slug: mandate-exhausted");
    mandates.get(HANDLE_ROOT)!.usesSpent = 0;

    mandates.get(HANDLE_ROOT)!.revoked = true;
    const revoked = await surface(["unlock", "auth", "--mandate", HANDLE_ROOT], {}, {}, SESSION_ENV);
    expect(revoked.code).toBe(3);
    expect(revoked.err).toContain("slug: mandate-revoked");
    mandates.get(HANDLE_ROOT)!.revoked = false;

    mandateUnavailable = true;
    const down = await surface(["unlock", "auth", "--mandate", HANDLE_ROOT], {}, {}, SESSION_ENV);
    expect(down.code).toBe(3);
    expect(down.err).toContain("slug: mandate-unavailable");
    mandateUnavailable = false;

    // Corrupt ledger fails closed before POSTing (0 uses spent).
    invalidCount = 1;
    const corrupt = await surface(["unlock", "auth", "--mandate", HANDLE_ROOT], {}, {}, SESSION_ENV);
    expect(corrupt.code).toBe(3);
    expect(corrupt.err).toContain("slug: gate-contract-mismatch");
    invalidCount = 0;

    expect(store[LEDGER]).toHaveLength(1);
    expect(uses).toHaveLength(0);

    // Legacy gateway keeps v2 unstamped -> exit 3 mandate-not-stamped naming surface:unlock (never review:endorse or unauthorized-skip).
    ignoreMandateHandle = true;
    const unstamped = await surface(["unlock", "auth", "--mandate", HANDLE_ROOT], {}, {}, SESSION_ENV);
    expect(unstamped.code).toBe(3);
    expect(unstamped.err).toContain("slug: mandate-not-stamped");
    expect(unstamped.err).toContain("surface:unlock mandate granted nothing");
    expect(unstamped.err).not.toContain("review:endorse");
    expect(unstamped.err).not.toContain("unauthorized-skip");
    ignoreMandateHandle = false;

    // Omitted record_sha256 also fails closed as mandate-not-stamped.
    store[LEDGER] = [store[LEDGER]![0]!];
    omitRecordSha = true;
    const noSha = await surface(["unlock", "auth", "--mandate", HANDLE_ROOT], {}, {}, SESSION_ENV);
    expect(noSha.code).toBe(3);
    expect(noSha.err).toContain("slug: mandate-not-stamped");
    omitRecordSha = false;

    // 429 retry resends identical comment_id and spends exactly 1 mandate use.
    store[LEDGER] = [store[LEDGER]![0]!];
    mandates.get(HANDLE_ROOT)!.usesSpent = 0;
    uses = [];
    const postsBeforeRetry = posts.length;
    rateLimitRemaining = 1;
    const retried = await surface(["unlock", "auth", "--mandate", HANDLE_ROOT, "--reason", "retry lift"], {}, {}, SESSION_ENV);
    expect(retried.code).toBe(0);
    const retryPosts = posts.slice(postsBeforeRetry);
    expect(retryPosts).toHaveLength(2);
    expect(retryPosts[0]!.comment_id).toBe(retryPosts[1]!.comment_id);
    expect(mandates.get(HANDLE_ROOT)!.usesSpent).toBe(1);
    expect(uses).toEqual([{ session: SESSION, scope: UNLOCK_SCOPE }]);

    const dump = everything([delegated, wrongSurface, outOfPath, unknown, wrongOrg, exhausted, revoked, down, corrupt, unstamped, noSha, retried]);
    expect(dump).not.toContain(HANDLE_ROOT);
    expect(dump).not.toContain(HANDLE_CHILD);
    expect(dump).not.toContain(HANDLE_WRONG_SURFACE);
    expect(dump).not.toContain(HANDLE_UNKNOWN);
    expect(dump).not.toContain(HANDLE_OTHER_ORG);
  });

  // admits: boundary-io: when --mandate is paired with a human --authorized grant against an older gateway that ignores mandate_handle (pre-cutover, mandate_active unset), surface-lock.ts must not send receipt.authorized as authoritative, so the CLI fails with mandate-not-stamped AND lockState / surface digest still read the surface locked; observed across HTTP POST payload, stderr, lockState, and digest stdout.
  it("never sends --authorized as authoritative beside --mandate, so an older unstamping gateway leaves the surface locked while the CLI fails", async () => {
    await lock();
    mandateActive = false;
    proseCutoverAt = undefined;
    ignoreMandateHandle = true;

    const postsBefore = posts.length;
    const res = await surface(
      ["unlock", "auth", "--mandate", HANDLE_ROOT, "--authorized", HUMAN, "--reason", "older gateway"],
      {},
      {},
      SESSION_ENV,
    );
    expect(res.code).toBe(3);
    expect(res.err).toContain("slug: mandate-not-stamped");
    expect(res.err).toContain("judges it by no grant at all");
    expect(res.err).not.toContain("its --authorized grant alone");

    expect(posts.length).toBe(postsBefore + 1);
    expect(posts[postsBefore]!.receipt.authorized).toBeUndefined();
    const storedLift = store[LEDGER]![1]!;
    expect(storedLift.payload.authorized).toBeUndefined();
    expect(storedLift.payload.evidence).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "text", name: "authorized-context", content: `authorized context: ${HUMAN}` })]),
    );

    const rows = (store[LEDGER] ?? []).map((r) => ({ id: r.comment_id, createdAt: r.created_at, version: r.marker_version, payload: r.payload }));
    expect(lockState(LEDGER, rows, { surface: "auth" }).locked).toBe(true);
    const digest = await surface(["digest"]);
    expect(digest.code).toBe(0);
    expect(digest.out).toContain("auth\tABC-9\t0\t0\t0\tlocked\n");
    expect(everything([res, digest])).not.toContain(HANDLE_ROOT);
  });

  // admits: boundary-io: when a distribution supplies GateDefaults.receiptLink, a mandate-stamped surface unlock must build the permalink from the store's stamped v3 record_sha256 rather than the submitted v2 hash and must not fire onMismatch; observed at the URL passed to receiptLink.url, stderr INFO output, and onMismatch calls.
  it("builds receiptLink from the stored stamped v3 record_sha256 on surface unlock --mandate instead of the submitted v2 hash", async () => {
    await lock();
    mandateActive = true;
    const seenShas: string[] = [];
    const mismatches: Array<{ url: string; storeSha: string | undefined }> = [];
    const linkDefaults: GateDefaults = {
      receiptLink: () => ({
        url: (sha) => {
          seenShas.push(sha);
          return `https://viewer.example.com/receipt/${sha}`;
        },
        note: (url) => `, View ${url}`,
        onMismatch: (url, storeSha) => mismatches.push({ url, storeSha }),
      }),
    };

    const postsBefore = posts.length;
    const lifted = await surface(
      ["unlock", "auth", "--mandate", HANDLE_ROOT, "--reason", "linked unlock"],
      {},
      linkDefaults,
      SESSION_ENV,
    );
    expect(lifted.code).toBe(0);
    const submittedSha = sha256Hex(JSON.stringify(posts[postsBefore]!.receipt));
    const storedSha = store[LEDGER]![1]!.record_sha256!;
    expect(storedSha).not.toBe(submittedSha);
    expect(seenShas).toEqual([storedSha]);
    expect(lifted.err).toContain(`, View https://viewer.example.com/receipt/${storedSha}`);
    expect(lifted.err).not.toContain(submittedSha);
    expect(mismatches).toEqual([]);
    expect(everything([lifted])).not.toContain(HANDLE_ROOT);
  });

  // admits: boundary-io: a gateway returning empty, uppercase v2-equal, or non-hex path/query record_sha256 on surface unlock --mandate must fail closed (exit 3) before setting mandateStamped or passing untrusted strings into receiptLink.url; observed at exit code, stderr, and receiptLink.url calls.
  it("fails closed on empty, uppercase v2-equal, and non-hex record_sha256 without setting mandateStamped or calling receiptLink.url", async () => {
    const cases: Array<readonly [string, (submittedSha: string) => string]> = [
      ["empty string", () => ""],
      ["uppercase unstamped v2 hash", (submittedSha) => submittedSha.toUpperCase()],
      ["path/query injection", () => "../../evil?x=1#frag"],
    ];
    for (const [label, makeReplySha] of cases) {
      store = {};
      mandates.get(HANDLE_ROOT)!.usesSpent = 0;
      uses = [];
      await lock();
      mandateActive = true;
      overrideRecordSha = (submittedSha) => makeReplySha(submittedSha);
      const seenShas: string[] = [];
      const linkDefaults: GateDefaults = {
        receiptLink: () => ({
          url: (sha) => {
            seenShas.push(sha);
            return `https://viewer.example.com/receipt/${sha}`;
          },
          note: (url) => `, View ${url}`,
        }),
      };

      const res = await surface(["unlock", "auth", "--mandate", HANDLE_ROOT, "--reason", label], {}, linkDefaults, SESSION_ENV);
      expect(res.code, label).toBe(3);
      expect(res.out, label).toBe("");
      expect(res.err, label).not.toContain("mandate stamped");
      expect(res.err, label).not.toContain("../../evil");
      expect(res.err, label).not.toContain(HANDLE_ROOT);
      expect(seenShas, label).toEqual([]);
    }
    overrideRecordSha = undefined;
  });

  // admits: boundary-io: without --mandate, surface unlock refusals on a Mandate-active or post-cutover org and when neither --mandate nor --authorized (or a non-human grant) is given must name --mandate and the canonical surfaceUnlockScope(surface, ledger) without posting; ledgerless/unknown surfaces fall back cleanly without changing exit 3.
  it("names --mandate and canonical surfaceUnlockScope in surface unlock refusals without --mandate", async () => {
    // 1. Neither --mandate nor --authorized given: exit 3 surface-lock-unauthorized, 0 HTTP requests, names --mandate and canonical scope.
    const reqBeforeLocal = requests;
    const neither = await surface(["unlock", "auth"]);
    expect(neither.code).toBe(3);
    expect(neither.err).toContain("slug: surface-lock-unauthorized");
    expect(neither.err).toContain("no --mandate handle or --authorized grant");
    expect(neither.err).toContain("--mandate <handle>");
    expect(neither.err).toContain(UNLOCK_SCOPE);
    expect(requests).toBe(reqBeforeLocal);

    // 2. Non-human --authorized (doctrine:) without --mandate: also names --mandate and canonical scope.
    const nonHuman = await surface(["unlock", "auth", "--authorized", "doctrine:auto"]);
    expect(nonHuman.code).toBe(3);
    expect(nonHuman.err).toContain("slug: surface-lock-unauthorized");
    expect(nonHuman.err).toContain("--mandate <handle>");
    expect(nonHuman.err).toContain(UNLOCK_SCOPE);
    expect(requests).toBe(reqBeforeLocal);

    // 3. Ledgerless or unknown surface without --mandate or --authorized stays exit 3 surface-lock-unauthorized with fallback wording.
    const ledgerless = await surface(["unlock", "billing"]);
    expect(ledgerless.code).toBe(3);
    expect(ledgerless.err).toContain("slug: surface-lock-unauthorized");
    expect(ledgerless.err).toContain("no --mandate handle or --authorized grant");
    expect(ledgerless.err).toContain("--mandate <handle>");

    // 4. Mandate-active org with prose --authorized and no --mandate: exit 3 surface-lock-unauthorized, 0 POSTs, names --mandate and canonical scope.
    await lock();
    mandateActive = true;
    const postsBeforeMandate = posts.length;
    const underMandate = await surface(["unlock", "auth", "--authorized", HUMAN, "--reason", "resume"]);
    expect(underMandate.code).toBe(3);
    expect(underMandate.err).toContain("slug: surface-lock-unauthorized");
    expect(underMandate.err).toContain("Mandate is active");
    expect(underMandate.err).toContain("--mandate <handle>");
    expect(underMandate.err).toContain(UNLOCK_SCOPE);
    expect(posts.length).toBe(postsBeforeMandate);

    // 5. Post-cutover org (mandate_active unset) with prose --authorized and no --mandate: also names --mandate and canonical scope.
    mandateActive = false;
    proseCutoverAt = "2026-11-17T08:00:00.000Z";
    responseDate = "Tue, 17 Nov 2026 12:00:00 GMT";
    const postCutover = await surface(["unlock", "auth", "--authorized", HUMAN, "--reason", "resume"]);
    expect(postCutover.code).toBe(3);
    expect(postCutover.err).toContain("slug: surface-lock-unauthorized");
    expect(postCutover.err).toContain("--mandate <handle>");
    expect(postCutover.err).toContain(UNLOCK_SCOPE);
    expect(posts.length).toBe(postsBeforeMandate);
  });

  // admits: boundary-io: a raw bearer/token (mnd_, sib_, ghp_) or non-SURFACE_NAME passed as positional <name> to surface unlock --mandate must fail closed with fixed-text mandate-act-unsupported before resolveLedger reads the registry, and surface lock/unlock refusals (surfaceLedger and surface-lock-unauthorized) must redact positional <name> via shownWord so no secret is ever echoed; observed at exit codes, stderr, resolveLedger call count, and HTTP request count.
  it("never echoes mnd_/sib_/ghp_ tokens passed as positional <name> and validates surface syntax before resolveLedger on --mandate", async () => {
    const ghpToken = ["ghp", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("_");
    const mctToken = ["mct", ORG, "C".repeat(43)].join("_");
    const tokens = [
      ["mnd", HANDLE_OTHER_ORG],
      ["mct", mctToken],
      ["sib", LOGIN],
      ["ghp", ghpToken],
    ] as const;

    const reqBefore = requests;
    const missingRegistry = join(work, "does-not-exist.yml");

    // 1. Direct resolveMandateSurfaceUnlock validates SURFACE_NAME and !BEARER_PREFIX_RE before invoking resolveLedger().
    for (const [label, badSurface] of [...tokens, ["smuggled", "auth&extra=1"], ["newline", "auth\nslug: forged"]] as const) {
      let ledgerCalls = 0;
      const err = (() => {
        try {
          resolveMandateSurfaceUnlock({
            flags: { "--mandate": HANDLE_ROOT },
            surface: badSurface,
            actor: SESSION,
            resolveLedger: () => {
              ledgerCalls++;
              return LEDGER;
            },
          });
          return null;
        } catch (e: unknown) {
          return e;
        }
      })();
      expect(err, label).toBeInstanceOf(GateFailure);
      expect((err as GateFailure).failure.slug, label).toBe("mandate-act-unsupported");
      expect((err as GateFailure).failure.what, label).not.toContain(badSurface);
      expect(ledgerCalls, label).toBe(0);
    }

    // 2. CLI `surface unlock <token|invalid> --mandate` fails closed (exit 3 mandate-act-unsupported) before reading the registry and never echoes any token.
    const runs: Ran[] = [];
    for (const [label, tok] of tokens) {
      const withMandate = await surface(["unlock", tok, "--mandate", HANDLE_ROOT, "--registry", missingRegistry], {}, {}, SESSION_ENV);
      expect(withMandate.code, `unlock --mandate ${label}`).toBe(3);
      expect(withMandate.err, `unlock --mandate ${label}`).toContain("slug: mandate-act-unsupported");
      expect(withMandate.err, `unlock --mandate ${label}`).not.toContain(tok);
      expect(withMandate.err, `unlock --mandate ${label}`).not.toContain(HANDLE_ROOT);
      expect(withMandate.err, `unlock --mandate ${label}`).not.toContain("cannot read");

      // 3. CLI `surface unlock <token>` without --mandate or --authorized (surface-lock.ts:123) never echoes the token.
      const unlockNoAuth = await surface(["unlock", tok]);
      expect(unlockNoAuth.code, `unlock no-auth ${label}`).toBe(3);
      expect(unlockNoAuth.err, `unlock no-auth ${label}`).toContain("slug: surface-lock-unauthorized");
      expect(unlockNoAuth.err, `unlock no-auth ${label}`).toContain("not shown: may be a secret");
      expect(unlockNoAuth.err, `unlock no-auth ${label}`).not.toContain(tok);

      const unlockDoctrine = await surface(["unlock", tok, "--authorized", "doctrine:auto"]);
      expect(unlockDoctrine.code, `unlock doctrine ${label}`).toBe(3);
      expect(unlockDoctrine.err, `unlock doctrine ${label}`).toContain("slug: surface-lock-unauthorized");
      expect(unlockDoctrine.err, `unlock doctrine ${label}`).not.toContain(tok);

      // 4. CLI `surface unlock <token> --authorized <HUMAN>` reaches surfaceLedger (surface-lock.ts:45) and never echoes the token.
      const unlockLedger = await surface(["unlock", tok, "--authorized", HUMAN, "--reason", "check"]);
      expect(unlockLedger.code, `unlock ledger ${label}`).toBe(2);
      expect(unlockLedger.err, `unlock ledger ${label}`).toContain("not a surface in");
      expect(unlockLedger.err, `unlock ledger ${label}`).toContain("not shown: may be a secret");
      expect(unlockLedger.err, `unlock ledger ${label}`).not.toContain(tok);

      // 5. CLI `surface lock <token>` without human grant (surface-lock.ts:129) and with human grant (surface-lock.ts:45) never echo the token.
      const lockNoAuth = await surface(["lock", tok, "--reason", "halt"]);
      expect(lockNoAuth.code, `lock no-auth ${label}`).toBe(3);
      expect(lockNoAuth.err, `lock no-auth ${label}`).toContain("slug: surface-lock-unauthorized");
      expect(lockNoAuth.err, `lock no-auth ${label}`).toContain("not shown: may be a secret");
      expect(lockNoAuth.err, `lock no-auth ${label}`).not.toContain(tok);

      const lockLedger = await surface(["lock", tok, "--reason", "halt", "--authorized", HUMAN]);
      expect(lockLedger.code, `lock ledger ${label}`).toBe(2);
      expect(lockLedger.err, `lock ledger ${label}`).toContain("not a surface in");
      expect(lockLedger.err, `lock ledger ${label}`).toContain("not shown: may be a secret");
      expect(lockLedger.err, `lock ledger ${label}`).not.toContain(tok);

      runs.push(withMandate, unlockNoAuth, unlockDoctrine, unlockLedger, lockNoAuth, lockLedger);
    }

    const newlineMandate = await surface(["unlock", "auth\nslug: forged-slug", "--mandate", HANDLE_ROOT, "--registry", missingRegistry], {}, {}, SESSION_ENV);
    expect(newlineMandate.code).toBe(3);
    expect(newlineMandate.err).toContain("slug: mandate-act-unsupported");
    expect(newlineMandate.err).not.toContain("forged-slug");
    expect(newlineMandate.err.match(/^slug: /gm)).toHaveLength(1);

    expect(requests).toBe(reqBefore);
    expect(uses).toEqual([]);
    const dump = everything([...runs, newlineMandate]);
    for (const [, tok] of tokens) expect(dump).not.toContain(tok);
    expect(dump).not.toContain(HANDLE_ROOT);
  });
});
