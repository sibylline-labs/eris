/**
 * `eris socrates settings harmonize`, `eris socrates harmonize`, `eris socrates revert`, and
 * optional harmonize overview fields on `eris socrates settings detail`, driven in-process against
 * a stateful loopback `Bun.serve` that wraps replies in the gateway's `{ ok, ...reply, data, request_id }`
 * envelope so every request crosses real HTTP. Tokens are assembled at runtime so no literal trips
 * a secret scanner.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runSocrates } from "../plugins/socrates/submit";
import { CliExit } from "../src/cli/ts-verb";

const REPO = resolve(import.meta.dir, "..");
const TOKEN = ["sib", "01HZX3K5Q8W2N4R6T8V0Y2B4D6", "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const GITHUB_TOKEN = ["ghp", "_", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("");

const golden = JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "socrates-contract-v1.json"), "utf8")) as {
  messages: { settings: { response: { accept: Record<string, any>[] } } };
};
const BASE_SETTINGS = golden.messages.settings.response.accept[1]!;

interface HarmonizeState {
  auto_harmonize: boolean;
  veto_window_hours: number;
  end_condition_escalation: {
    source_comment: boolean;
    exception_card: boolean;
    operator_ask: boolean;
  };
}

let server: ReturnType<typeof Bun.serve>;
let harmonizeSettings: HarmonizeState | undefined;
let harmonizeReply: Record<string, unknown>;
let harmonizeDelayMs = 0;
let revertStatus: "reverted" | "already_reverted";
let revertReply: Record<string, unknown>;
let detailReply: Record<string, unknown>;
let refuse: { method?: string; path?: string; status: number; code: string; detail: string } | undefined;
let rawAnswer: { status: number; body: string } | undefined;
const requests: { method: string; path: string; auth: string | null; body: any }[] = [];

const envelope = (reply: object) => Response.json({ ok: true, ...reply, data: reply, request_id: "req_1" });
const problem = (status: number, code: string, detail: string) =>
  Response.json({ type: `urn:hera:error:${code}`, title: code, status, detail, code }, { status, headers: { "content-type": "application/problem+json" } });

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const path = new URL(req.url).pathname;
      const body: any = req.method === "GET" ? undefined : await req.json();
      requests.push({ method: req.method, path, auth: req.headers.get("authorization"), body });
      if (rawAnswer !== undefined) return new Response(rawAnswer.body, { status: rawAnswer.status });
      if (refuse !== undefined && (refuse.method === undefined || refuse.method === req.method) && (refuse.path === undefined || refuse.path === path)) {
        return problem(refuse.status, refuse.code, refuse.detail);
      }
      if (req.method === "GET" && path === "/v1/socrates/settings") {
        const base = structuredClone(BASE_SETTINGS);
        if (harmonizeSettings !== undefined) base.harmonize = structuredClone(harmonizeSettings);
        return envelope(base);
      }
      if (req.method === "PUT" && path === "/v1/socrates/settings/harmonize") {
        const current = harmonizeSettings ?? {
          auto_harmonize: false,
          veto_window_hours: 24,
          end_condition_escalation: { source_comment: true, exception_card: true, operator_ask: true },
        };
        harmonizeSettings = {
          auto_harmonize: body.auto_harmonize ?? current.auto_harmonize,
          veto_window_hours: body.veto_window_hours ?? current.veto_window_hours,
          end_condition_escalation: {
            source_comment: body.end_condition_escalation?.source_comment ?? current.end_condition_escalation.source_comment,
            exception_card: body.end_condition_escalation?.exception_card ?? current.end_condition_escalation.exception_card,
            operator_ask: body.end_condition_escalation?.operator_ask ?? current.end_condition_escalation.operator_ask,
          },
        };
        return envelope({ harmonize: harmonizeSettings, contract_version: "1.0.0" });
      }
      if (req.method === "POST" && path === "/v1/socrates/harmonize") {
        await Bun.sleep(harmonizeDelayMs);
        return envelope(harmonizeReply);
      }
      if (req.method === "POST" && path === "/v1/socrates/revert") {
        return envelope({ ...revertReply, status: revertStatus });
      }
      if (req.method === "GET" && path === "/v1/socrates/settings/detail") {
        return envelope(detailReply);
      }
      return problem(404, "not_found", "Not found");
    },
  });
});

afterAll(() => server.stop(true));

beforeEach(() => {
  requests.length = 0;
  refuse = undefined;
  rawAnswer = undefined;
  harmonizeDelayMs = 0;
  harmonizeSettings = {
    auto_harmonize: true,
    veto_window_hours: 24,
    end_condition_escalation: { source_comment: true, exception_card: true, operator_ask: false },
  };
  harmonizeReply = {
    epics_scanned: 2,
    epics_closed: 1,
    zombie_epics_reconciled: 0,
    auto_applied: 3,
    human_applied: 0,
    human_rejected: 0,
    exceptions_carried: 1,
    judgements_queued: 0,
    nfr_checks_queued: 0,
    entries: [
      {
        candidate_id: "cand_1",
        entry_id: "entry_4",
        issue_identifier: "ABC-12",
        doc_url: "https://tracker.example.com/acme/document/lbd-1",
      },
    ],
    contract_version: "1.0.0",
  };
  revertStatus = "reverted";
  revertReply = {
    candidate_id: "cand_1",
    entry_id: "entry_4",
    doc_id: "doc_1",
    doc_url: "https://tracker.example.com/acme/document/lbd-1",
    contract_version: "1.0.0",
  };
  detailReply = {
    open_epics: 1,
    labels: { state: "provisioned", missing: [] },
    projects: [{ id: "proj_1", override: null }],
    unreadable_projects: [],
    policy_reset: null,
  };
});

async function drive(args: string[], format: "text" | "json" = "text") {
  let stdout = "";
  let stderr = "";
  const ctx = {
    erisDir: REPO,
    env: { HOME: join(REPO, ".scratch", "no-such-home"), ERIS_YAKS_URL: `http://127.0.0.1:${server.port}`, ERIS_YAKS_TOKEN: TOKEN },
    format,
    stdout: { write: (s: string) => ((stdout += s), true) },
    stderr: { write: (s: string) => ((stderr += s), true) },
  };
  let rc: number;
  try {
    rc = await runSocrates(args, ctx);
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    rc = e.code;
  }
  return { rc, stdout, stderr, slug: /^slug: (.+)$/m.exec(stderr)?.[1] };
}

describe("settings harmonize", () => {
  // admits: boundary-io: verifies the GET path, bearer header, envelope stripping, and exact text/JSON rendering across real loopback HTTP, which no type or lint rule can check.
  it("reads current settings via GET /v1/socrates/settings and strips gateway envelope in JSON", async () => {
    const text = await drive(["settings", "harmonize"]);
    expect(text).toMatchObject({
      rc: 0,
      stderr: "",
      stdout:
        "auto_harmonize: on\n" +
        "veto_window_hours: 24\n" +
        "end_condition_escalation: source_comment on, exception_card on, operator_ask off\n",
    });
    const j = await drive(["settings", "harmonize"], "json");
    expect(j.rc).toBe(0);
    expect(JSON.parse(j.stdout)).toEqual({
      harmonize: harmonizeSettings,
      contract_version: "1.0.0",
    });
    expect(requests.map((r) => `${r.method} ${r.path} ${r.auth}`)).toEqual([
      `GET /v1/socrates/settings Bearer ${TOKEN}`,
      `GET /v1/socrates/settings Bearer ${TOKEN}`,
    ]);
  });

  // admits: boundary-io: proves new-CLI-against-old-server skew never crashes or synthesises fake defaults, only observable across HTTP decode.
  it("read tolerates an older server omitting harmonize by returning null in JSON and honest text", async () => {
    harmonizeSettings = undefined;
    const text = await drive(["settings", "harmonize"]);
    expect(text).toMatchObject({ rc: 0, stderr: "", stdout: "harmonize: not reported by this server\n" });
    const j = await drive(["settings", "harmonize"], "json");
    expect([j.rc, JSON.parse(j.stdout)]).toEqual([0, { harmonize: null, contract_version: "1.0.0" }]);
  });

  // admits: boundary-io: a bug sending default false for omitted toggles would silently disable escalation channels on the server; only inspecting the wire PUT body catches it.
  it("write sends strictly partial PUT patches and keeps omitted server keys intact", async () => {
    const patch1 = await drive(["settings", "harmonize", "--veto-hours", "48", "--operator-ask", "on"]);
    expect(patch1).toMatchObject({
      rc: 0,
      stderr: "",
      stdout:
        "auto_harmonize: on\n" +
        "veto_window_hours: 48\n" +
        "end_condition_escalation: source_comment on, exception_card on, operator_ask on\n",
    });
    expect(requests[0]).toEqual({
      method: "PUT",
      path: "/v1/socrates/settings/harmonize",
      auth: `Bearer ${TOKEN}`,
      body: {
        schema_version: "1.0.0",
        veto_window_hours: 48,
        end_condition_escalation: { operator_ask: true },
      },
    });

    const patch2 = await drive(["settings", "harmonize", "--auto", "off"], "json");
    expect(patch2.rc).toBe(0);
    expect(requests[1]?.body).toEqual({ schema_version: "1.0.0", auto_harmonize: false });
    expect(JSON.parse(patch2.stdout)).toEqual({
      harmonize: {
        auto_harmonize: false,
        veto_window_hours: 48,
        end_condition_escalation: { source_comment: true, exception_card: true, operator_ask: true },
      },
      contract_version: "1.0.0",
    });
  });

  // admits: boundary-io: argv is untyped strings; verifying zero HTTP requests on bad CLI input and exact error slug/fix.
  it("refuses invalid on|off values and out-of-range veto-hours before sending any HTTP request", async () => {
    for (const args of [
      ["--auto", "yes"],
      ["--veto-hours", "0"],
      ["--veto-hours", "169"],
      ["--veto-hours", "24.5"],
      ["--veto-hours", "24h"],
      ["--source-comment", "true"],
      ["--exception-card", "nope"],
      ["--operator-ask", "1"],
    ]) {
      const r = await drive(["settings", "harmonize", ...args]);
      expect({ args, rc: r.rc, stdout: r.stdout, slug: r.slug }).toEqual({ args, rc: 1, stdout: "", slug: "socrates-flag-required" });
    }
    expect(requests).toEqual([]);
  });

  // admits: boundary-io: verifies problem+json refusal mapping and non-zero exit with empty stdout over real HTTP.
  it("maps 403 admin_required, non-admin 403, and 404/405 unserved route to distinct fixes", async () => {
    refuse = { method: "PUT", path: "/v1/socrates/settings/harmonize", status: 403, code: "admin_required", detail: "Only an admin can change Socrates auto-harmonize settings" };
    const admin = await drive(["settings", "harmonize", "--auto", "on"]);
    expect([admin.rc, admin.stdout, admin.slug]).toEqual([1, "", "socrates-refused"]);
    expect(admin.stderr).toContain("ask an org admin to run this command");

    refuse = { method: "PUT", path: "/v1/socrates/settings/harmonize", status: 403, code: "scope_denied", detail: "missing scope" };
    const scope = await drive(["settings", "harmonize", "--auto", "on"]);
    expect([scope.rc, scope.slug]).toEqual([1, "socrates-refused"]);
    expect(scope.stderr).not.toContain("ask an org admin");

    refuse = { method: "PUT", path: "/v1/socrates/settings/harmonize", status: 404, code: "not_found", detail: "Not found" };
    const unserved = await drive(["settings", "harmonize", "--auto", "on"]);
    expect([unserved.rc, unserved.stdout, unserved.slug]).toEqual([1, "", "socrates-refused"]);
    expect(unserved.stderr).toContain("does not serve /v1/socrates/settings/harmonize");

    refuse = undefined;
    rawAnswer = { status: 404, body: "<html>404</html>" };
    const bad = await drive(["settings", "harmonize", "--auto", "on"]);
    expect([bad.rc, bad.stdout, bad.slug]).toEqual([1, "", "socrates-bad-response"]);
    expect(bad.stderr).toContain("does not serve /v1/socrates/settings/harmonize");
  });
});

describe("harmonize", () => {
  // admits: boundary-io: verifies wire POST body field names, envelope-stripped JSON output, conditional text lines, and terminal control-char stripping over HTTP.
  it("sweeps org-wide and single-epic with force, filter-nfr-conflicts, limit and prints counts and entries", async () => {
    const bare = await drive(["harmonize"]);
    expect(bare).toMatchObject({
      rc: 0,
      stderr: "",
      stdout:
        "harmonized: 2 epics scanned, 1 closed, 3 auto-applied, 1 exception carried over\n" +
        "  applied: entry_4 (cand_1) ABC-12 https://tracker.example.com/acme/document/lbd-1\n",
    });
    expect(requests[0]).toEqual({
      method: "POST",
      path: "/v1/socrates/harmonize",
      auth: `Bearer ${TOKEN}`,
      body: { schema_version: "1.0.0" },
    });

    harmonizeReply = {
      ...harmonizeReply,
      epics_scanned: 1,
      zombie_epics_reconciled: 1,
      human_applied: 2,
      human_rejected: 1,
      judgements_queued: 1,
      nfr_checks_queued: 2,
      entries: [
        {
          candidate_id: "cand\u001b[2J_2",
          entry_id: "entry\u001b[31m_9",
          issue_identifier: null,
          doc_url: null,
        },
      ],
    };
    const scoped = await drive(["harmonize", "--epic", "ABC-100", "--force", "--filter-nfr-conflicts"]);
    expect(scoped.rc).toBe(0);
    expect(scoped.stdout).not.toContain("\u001b");
    expect(scoped.stdout).toContain("harmonized: 1 epic scanned, 1 closed, 3 auto-applied, 1 exception carried over\n");
    expect(scoped.stdout).toContain("  human: 2 applied, 1 rejected\n");
    expect(scoped.stdout).toContain("  reconciled: 1 empty/deleted epic\n");
    expect(scoped.stdout).toContain("  queued: 1 judgement, 2 conflict checks\n");
    expect(scoped.stdout).toContain("  applied: entry[31m_9 (cand[2J_2)\n");
    expect(requests[1]?.body).toEqual({
      schema_version: "1.0.0",
      epic: "ABC-100",
      force: true,
      filter_nfr_conflicts: true,
    });

    const limited = await drive(["harmonize", "--limit", "10"], "json");
    expect(limited.rc).toBe(0);
    expect(requests[2]?.body).toEqual({ schema_version: "1.0.0", limit: 10 });
    expect(JSON.parse(limited.stdout)).toEqual(harmonizeReply);
  });

  // admits: boundary-io: a --timeout that is parsed but never reaches the request leaves the 30s deadline; only a delayed reply over HTTP shows it.
  it("--timeout sets how long the sweep is waited for, and a timeout says how to wait longer", async () => {
    harmonizeDelayMs = 1500;
    const short = await drive(["harmonize", "--timeout", "1"]);
    expect({ rc: short.rc, stdout: short.stdout, slug: short.slug }).toEqual({ rc: 1, stdout: "", slug: "socrates-unreachable" });
    expect(short.stderr).toContain("no answer within 1s");
    expect(short.stderr).toContain("--timeout <seconds>");

    expect((await drive(["harmonize", "--timeout", "900"])).rc).toBe(0);
  });

  // admits: boundary-io: verifies fail-closed CLI preflight and secret-scan protection with zero HTTP requests and secret absent from stderr.
  it("refuses contradictory --epic + --limit, invalid --limit, and secret-shaped --epic before sending", async () => {
    for (const [args, slug] of [
      [["--epic", "ABC-1", "--limit", "5"], "socrates-flag-required"],
      [["--limit", "0"], "socrates-flag-required"],
      [["--limit", "51"], "socrates-flag-required"],
      [["--limit", "ten"], "socrates-flag-required"],
      [["--timeout", "0"], "socrates-flag-required"],
      [["--timeout", "901"], "socrates-flag-required"],
      [["--epic", "   "], "socrates-flag-required"],
      [["--epic", "x".repeat(129)], "socrates-flag-required"],
      [["--epic", GITHUB_TOKEN], "socrates-secret-detected"],
    ] as const) {
      const r = await drive(["harmonize", ...args]);
      expect({ args, rc: r.rc, stdout: r.stdout, slug: r.slug }).toEqual({ args, rc: 1, stdout: "", slug });
      expect(r.stderr).not.toContain(GITHUB_TOKEN);
    }
    expect(requests).toEqual([]);
  });

  // admits: boundary-io: verifies problem+json refusal fixes and non-zero exit across HTTP.
  it("maps 403 admin_required, 404 missing epic, 409 conflict, and 404 unserved route to actionable fixes", async () => {
    refuse = { status: 403, code: "admin_required", detail: "Only an admin can run Socrates harmonize" };
    expect((await drive(["harmonize"])).stderr).toContain("ask an org admin to run this command");

    refuse = { status: 404, code: "not_found", detail: "No Socrates review Epic has that id (socrates_epic_not_found)" };
    expect((await drive(["harmonize", "--epic", "ABC-999"])).stderr).toContain("check the Epic identifier");

    refuse = { status: 404, code: "not_found", detail: "Not found" };
    expect((await drive(["harmonize", "--epic", "ABC-999"])).stderr).toContain("does not serve /v1/socrates/harmonize");

    refuse = { status: 409, code: "conflict", detail: "No Linear project is enrolled in Socrates." };
    expect((await drive(["harmonize"])).stderr).toContain("follow the step named above");
  });
});

describe("revert", () => {
  // admits: boundary-io: verifies exact POST wire body, both reverted and already_reverted renderings, JSON envelope stripping, and control-char stripping over HTTP.
  it("supersedes by --candidate or --entry with optional --reason and handles already_reverted idempotently", async () => {
    const byCand = await drive(["revert", "--candidate", "cand_1", "--reason", "Superseded by new rule"]);
    expect(byCand).toMatchObject({
      rc: 0,
      stderr: "",
      stdout: "reverted entry_4 (cand_1): https://tracker.example.com/acme/document/lbd-1\n",
    });
    expect(requests[0]).toEqual({
      method: "POST",
      path: "/v1/socrates/revert",
      auth: `Bearer ${TOKEN}`,
      body: { schema_version: "1.0.0", candidate_id: "cand_1", reason: "Superseded by new rule" },
    });

    revertStatus = "already_reverted";
    revertReply = { candidate_id: "cand\u001b[2J_1", entry_id: "entry_4", doc_id: "doc_1", doc_url: null, contract_version: "1.0.0" };
    const replay = await drive(["revert", "--entry", "entry_4"]);
    expect(replay).toMatchObject({
      rc: 0,
      stderr: "",
      stdout: "already reverted entry_4 (cand[2J_1): doc doc_1\n",
    });
    expect(requests[1]?.body).toEqual({ schema_version: "1.0.0", entry_id: "entry_4" });

    const j = await drive(["revert", "--entry", "entry_4"], "json");
    expect([j.rc, JSON.parse(j.stdout)]).toEqual([0, { ...revertReply, status: "already_reverted" }]);
  });

  // admits: boundary-io: verifies fail-closed argv/secret preflight with zero HTTP calls and no secret echo.
  it("refuses missing target, both --candidate and --entry, over-length --reason, and secret-shaped arguments before sending", async () => {
    for (const [args, slug] of [
      [[], "socrates-flag-required"],
      [["--candidate", "c1", "--entry", "entry_1"], "socrates-flag-required"],
      [["--candidate", "   "], "socrates-flag-required"],
      [["--entry", "x".repeat(65)], "socrates-flag-required"],
      [["--candidate", "c1", "--reason", "r".repeat(501)], "socrates-flag-required"],
      [["--candidate", "c1", "--reason", `leaked ${GITHUB_TOKEN}`], "socrates-secret-detected"],
      [["--entry", GITHUB_TOKEN], "socrates-secret-detected"],
    ] as const) {
      const r = await drive(["revert", ...args]);
      expect({ args, rc: r.rc, stdout: r.stdout, slug: r.slug }).toEqual({ args, rc: 1, stdout: "", slug });
      expect(r.stderr).not.toContain(GITHUB_TOKEN);
    }
    expect(requests).toEqual([]);
  });

  // admits: boundary-io: verifies disambiguation fix naming --candidate and Canon refusal fix over HTTP.
  it("maps 403 admin_required, 404 not found, 409 socrates_entry_ambiguous, 409 socrates_revert_canon_refused, and unserved route fixes", async () => {
    refuse = { status: 403, code: "admin_required", detail: "Only an admin can revert a Socrates entry" };
    expect((await drive(["revert", "--candidate", "cand_1"])).stderr).toContain("ask an org admin to run this command");

    refuse = { status: 404, code: "not_found", detail: "No candidate of this org has that id (socrates_candidate_not_found)" };
    expect((await drive(["revert", "--candidate", "cand_missing"])).stderr).toContain("eris socrates settings detail");

    refuse = { status: 404, code: "not_found", detail: "Not found" };
    expect((await drive(["revert", "--candidate", "cand_1"])).stderr).toContain("does not serve /v1/socrates/revert");

    refuse = { status: 409, code: "conflict", detail: "Multiple entries share that entry_id; pass candidate_id to disambiguate (socrates_entry_ambiguous)" };
    expect((await drive(["revert", "--entry", "entry_4"])).stderr).toContain("pass --candidate <id> instead of --entry");

    refuse = { status: 409, code: "conflict", detail: "Canon entries cannot be reverted via one-click revert (socrates_revert_canon_refused)" };
    expect((await drive(["revert", "--candidate", "cand_canon"])).stderr).toContain("Canon entries cannot be reverted here");
  });
});

describe("settings detail optional harmonize overview", () => {
  // admits: boundary-io: verifies additive skew compatibility and control-char sanitization over HTTP.
  it("renders optional open_epic_items and recent_auto_harmonized when present and omits them when absent", async () => {
    const older = await drive(["settings", "detail"]);
    expect(older.rc).toBe(0);
    expect(older.stdout).not.toContain("recently auto-harmonized:");

    detailReply = {
      ...detailReply,
      open_epic_items: [
        {
          id: "epic_1",
          identifier: "ABC-42",
          url: "https://tracker.example.com/acme/issue/ABC-42",
          project_id: "proj_1",
          project_name: "Plat\u001b[2Jform",
          day: "2026-12-30",
          open_children: 3,
        },
      ],
      recent_auto_harmonized: [
        {
          candidate_id: "cand_1",
          entry_id: "entry_4",
          title: "Cache policy\u001b[31m locally",
          doc_url: "https://tracker.example.com/acme/document/lbd-1",
          project_id: "proj_1",
          project_name: "Platform",
          auto_harmonized_at: "2026-12-30T10:00:00.000Z",
        },
      ],
    };
    const newer = await drive(["settings", "detail"]);
    expect(newer.rc).toBe(0);
    expect(newer.stdout).not.toContain("\u001b");
    expect(newer.stdout).toContain("  ABC-42  Plat[2Jform  3 open  https://tracker.example.com/acme/issue/ABC-42\n");
    expect(newer.stdout).toContain("recently auto-harmonized: 1\n  entry_4 (cand_1) Cache policy[31m locally [Platform] (2026-12-30T10:00:00.000Z)\n");

    const j = await drive(["settings", "detail"], "json");
    expect([j.rc, JSON.parse(j.stdout)]).toEqual([0, detailReply]);
  });
});
