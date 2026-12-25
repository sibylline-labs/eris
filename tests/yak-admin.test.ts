/**
 * `eris yak status`, `ready`, `discover`, `config get|set`, and the parked-yak WARN a
 * delivered `eris yak issue|suggest|fatal` raises when its org has no
 * destination.
 *
 * The seam is the yak group handler (`runYakVerb`) with a loopback `Bun.serve`
 * standing in for the gateway's `/v1/yaks/*` routes, and a sandbox HOME. Every
 * request crosses real HTTP; the server records each one so a test can assert
 * what was sent, and what was not.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { YAKS_CONTRACT_VERSION } from "eris/yak-contract";
import { runYakVerb } from "../plugins/yak/handlers";
import { runReady, runStatus } from "../plugins/yak/yak-admin";
import { CliExit } from "../src/cli/ts-verb";
import { DEFAULT_YAKS_URL } from "../src/runtime/credentials";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");

const TEAM = "11111111-1111-4111-8111-111111111111";
const OTHER_TEAM = "22222222-2222-4222-8222-222222222222";
const TRIAGE = "33333333-3333-4333-8333-333333333333";
const BACKLOG = "44444444-4444-4444-8444-444444444444";
const PROJECT = "55555555-5555-4555-8555-555555555555";
const LABEL_YAK = "66666666-6666-4666-8666-666666666666";
const LABEL_CLI = "77777777-7777-4777-8777-777777777777";
const LABEL_GROUP = "88888888-8888-4888-8888-888888888888";

function discovery(teamId: string) {
  return {
    teams: [
      { id: TEAM, key: "ENG", name: "Engineering" },
      { id: OTHER_TEAM, key: "OPS", name: "Operations" },
    ],
    team_id: teamId,
    projects: [{ id: PROJECT, name: "Tooling", status: { id: "s", name: "Started", type: "started" } }],
    workflow_states: [
      { id: BACKLOG, name: "Backlog", type: "backlog", position: 1 },
      { id: TRIAGE, name: "Triage", type: "triage", position: 0 },
    ],
    labels: [
      { id: LABEL_YAK, name: "Yak", color: "#fff", isGroup: false, teamId: null },
      { id: LABEL_CLI, name: "CLI", color: "#000", isGroup: false, teamId },
      { id: LABEL_GROUP, name: "Area", color: "#111", isGroup: true, teamId },
    ],
    default_state_id: TRIAGE,
  };
}

function stored(config: Record<string, unknown>) {
  return {
    config: { project_id: null, state_id: null, label_ids: [], new_issue_cap: 20, ...config },
    updated_at: "2026-10-29T12:00:00.000Z",
    updated_by: { kind: "user", id: "mem_1", name: "admin" },
  };
}

type Route = (req: Request, body: unknown) => Response;

/** A refusal as Hera sends it: RFC 7807 problem+json with the code at the top level. */
const problem = (status: number, code: string) =>
  Response.json({ type: `urn:hera:error:${code}`, title: "Refused", status, detail: "refused", code }, { status, headers: { "content-type": "application/problem+json" } });

let sandbox: string;
let home: string;
let server: ReturnType<typeof Bun.serve>;
let routes: Record<string, Route>;
const requests: { method: string; path: string; body: unknown; auth: string | null }[] = [];

beforeAll(() => {
  mkdirSync(join(REPO, ".scratch"), { recursive: true });
  sandbox = realpathSync(mkdtempSync(join(REPO, ".scratch", "yak-admin-")));
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const text = await req.text();
      const body: unknown = text.length > 0 ? JSON.parse(text) : undefined;
      requests.push({ method: req.method, path: `${url.pathname}${url.search}`, body, auth: req.headers.get("authorization") });
      const route = routes[`${req.method} ${url.pathname}`];
      return route ? route(req, body) : problem(404, "not_found");
    },
  });
});

afterAll(() => {
  server.stop(true);
  rmSync(sandbox, { recursive: true, force: true });
});

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(sandbox, "home-")));
  requests.length = 0;
  routes = {
    "GET /v1/yaks/status": () => Response.json({ configured: false, observation_count: 3, last_filed_issue_identifier: null }),
    "GET /v1/yaks/config": () => Response.json({ configured: false }),
    "GET /v1/yaks/discovery": (req) => Response.json(discovery(new URL(req.url).searchParams.get("team_id") ?? TEAM)),
    "PUT /v1/yaks/config": (_req, body) => Response.json(stored({ team_id: TEAM, ...(body as object) })),
    "POST /v1/yaks": (_req, body) =>
      Response.json({ id: "obs-1", idempotency_key: (body as { idempotency_key: string }).idempotency_key, replay: false, contract_version: YAKS_CONTRACT_VERSION }),
  };
});

interface Captured {
  rc: number;
  stdout: string;
  stderr: string;
}

async function yak(args: string[], format: "text" | "json" = "text"): Promise<Captured> {
  let stdout = "";
  let stderr = "";
  let rc: number;
  try {
    rc = await runYakVerb(
      args,
      {
        erisDir: REPO,
        env: { PATH: process.env.PATH, HOME: home, ERIS_YAKS_URL: `http://127.0.0.1:${server.port}`, ERIS_YAKS_TOKEN: "tok" },
        format,
        stdout: { write: (s: string) => ((stdout += s), true) },
        stderr: { write: (s: string) => ((stderr += s), true) },
      },
      { cwd: sandbox, ppid: 1 },
    );
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    rc = e.code;
  }
  return { rc, stdout, stderr };
}

const puts = () => requests.filter((r) => r.method === "PUT");

describe("eris yak status", () => {
  it("text: the three facts on stdout, and the parked note on stderr when unconfigured", async () => {
    /** When status hides the unconfigured state, an agent reads 'observations: 3' and never learns its yaks are parked: observed on stdout/stderr. */
    const r = await yak(["status"]);
    expect(r.rc).toBe(0);
    expect(r.stdout).toBe("configured:    no\nobservations:  3\nlast filed:    none\n");
    expect(r.stderr).toContain("parked until a destination is set");
    expect(requests[0]).toMatchObject({ method: "GET", path: "/v1/yaks/status", auth: "Bearer tok" });
  });

  it("json: the server's body, bare, and nothing on stderr", async () => {
    /** When json mode wraps or reshapes the body, or leaks the note to stderr, a machine caller's parse breaks: observed on both streams. */
    const r = await yak(["status"], "json");
    expect(r).toEqual({ rc: 0, stdout: `${JSON.stringify({ configured: false, observation_count: 3, last_filed_issue_identifier: null })}\n`, stderr: "" });
  });

  it("text: the pending count and the oldest pending when the server answers them", async () => {
    /** When status drops the pending fields, an agent sees 'observations: 3' and cannot tell parked yaks from filed ones: observed on stdout. */
    routes["GET /v1/yaks/status"] = () =>
      Response.json({ configured: false, observation_count: 3, last_filed_issue_identifier: null, pending_count: 2, oldest_pending_received_at: "2026-11-03T10:00:00.000Z" });
    const r = await yak(["status"]);
    expect(r.rc).toBe(0);
    expect(r.stdout).toBe(
      "configured:      no\nobservations:    3\npending:         2\noldest pending:  2026-11-03T10:00:00.000Z\nlast filed:      none\n",
    );
  });

  it("text: no pending yaks reads 'oldest pending: none'", async () => {
    /** When a null oldest prints as 'null' or blank, a drained queue reads as a broken one: observed on stdout. */
    routes["GET /v1/yaks/status"] = () =>
      Response.json({ configured: true, observation_count: 3, last_filed_issue_identifier: "ENGINEERING-1", pending_count: 0, oldest_pending_received_at: null });
    const r = await yak(["status"]);
    expect(r.stdout).toContain("pending:         0\n");
    expect(r.stdout).toContain("oldest pending:  none\n");
  });

  it("json: the pending fields pass through untouched", async () => {
    /** When json mode strips fields the contract does not require, a machine caller never sees the pending count: observed on stdout. */
    const body = { configured: false, observation_count: 3, last_filed_issue_identifier: null, pending_count: 2, oldest_pending_received_at: "2026-11-03T10:00:00.000Z" };
    routes["GET /v1/yaks/status"] = () => Response.json(body);
    const r = await yak(["status"], "json");
    expect(r).toEqual({ rc: 0, stdout: `${JSON.stringify(body)}\n`, stderr: "" });
  });

  it("no token: the eris-login-required block, exit 3, nothing sent", async () => {
    /** When a missing token reads as success, an agent believes it checked the org: observed at the exit code and the request log. */
    let stderr = "";
    const rc = await runYakVerb(["status"], { erisDir: REPO, env: { PATH: process.env.PATH, HOME: home }, format: "text", stdout: { write: () => true }, stderr: { write: (s: string) => ((stderr += s), true) } });
    expect(rc).toBe(3);
    expect(stderr).toContain("slug: eris-login-required");
    expect(requests).toHaveLength(0);
  });

  it("ERIS_YAKS_TOKEN with no URL: the yak-url-unresolved block, exit 1, nothing sent", async () => {
    /** When an env bearer falls through to the built-in URL, status reads another tenant's host with a token set for this one: observed at the exit code, the block and an injected fetch that records no call. */
    let stderr = "";
    const fetched: string[] = [];
    let rc: number;
    try {
      rc = await runStatus(
        [],
        { erisDir: REPO, env: { PATH: process.env.PATH, HOME: home, ERIS_YAKS_TOKEN: "tok" }, format: "text", stdout: { write: () => true }, stderr: { write: (s: string) => ((stderr += s), true) } },
        { home, fetchImpl: (async (u: string | URL | Request) => (fetched.push(String(u)), new Response("{}"))) as typeof fetch },
      );
    } catch (e) {
      if (!(e instanceof CliExit)) throw e;
      rc = e.code;
    }
    expect(rc).toBe(1);
    expect(stderr).toContain("slug: yak-url-unresolved");
    expect(stderr).toContain("ERIS_YAKS_URL");
    expect(fetched).toEqual([]);
  });
});

describe("eris yak ready", () => {
  const configured = () => (routes["GET /v1/yaks/status"] = () => Response.json({ configured: true, observation_count: 9, last_filed_issue_identifier: "ABC-123" }));
  const bare = (env: Record<string, string | undefined>) => ({ PATH: process.env.PATH, HOME: home, ...env });

  async function ready(env: Record<string, string | undefined>, format: "text" | "json" = "text", timeoutMs?: number): Promise<Captured> {
    let stdout = "";
    let stderr = "";
    const rc = await runReady(
      [],
      { erisDir: REPO, env, format, stdout: { write: (s: string) => ((stdout += s), true) }, stderr: { write: (s: string) => ((stderr += s), true) } },
      { home, ...(timeoutMs === undefined ? {} : { timeoutMs }) },
    );
    return { rc, stdout, stderr };
  }
  const loopback = () => bare({ ERIS_YAKS_URL: `http://127.0.0.1:${server.port}`, ERIS_YAKS_TOKEN: "tok" });

  it("ready: one readiness line, then the filing guide naming all three verbs; exit 0, stderr empty", async () => {
    /** When a ready machine's hook output omits the guide, the agent never learns when to file and the friction case goes unreported: observed on stdout. */
    configured();
    const r = await yak(["ready"]);
    expect(r.rc).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.stdout.split("\n")[0]).toBe("yaks: ready (last filed ABC-123)");
    for (const verb of ["eris yak issue", "eris yak suggest", "eris yak fatal", "--summary", "--body"]) expect(r.stdout).toContain(verb);
    /** When the guide omits --vendor, an org's harness and eris yaks file into its own workspace and never reach the maintainers: observed on stdout. */
    expect(r.stdout).toContain("--vendor");
    expect(requests).toEqual([expect.objectContaining({ method: "GET", path: "/v1/yaks/status", auth: "Bearer tok" })]);
  });

  it("parked: says yaks are parked and names the config set fix, still with the guide", async () => {
    /** When a parked org reads as ready, the agent files into a void no one triages: observed on stdout. */
    const r = await yak(["ready"]);
    expect(r.rc).toBe(0);
    expect(r.stdout.split("\n")[0]).toContain("no destination is set");
    expect(r.stdout).toContain("eris yak config set --team <key>");
    expect(r.stdout).toContain("eris yak issue");
  });

  it("no token: the eris login nudge, no request, no guide; exit 0", async () => {
    /** When the no-token case fails the hook (exit 1) or omits the nudge, a session start shows an error instead of the one command that fixes it: observed at the exit code, stdout and the request log. */
    const r = await ready(bare({}));
    expect(r).toEqual({ rc: 0, stdout: expect.stringContaining("run 'eris login'"), stderr: "" });
    expect(r.stdout).not.toContain("eris yak issue");
    expect(requests).toHaveLength(0);
  });

  it("ERIS_YAKS_TOKEN without a URL: names ERIS_YAKS_URL, sends nothing", async () => {
    /** When an env bearer falls through to the built-in host, the hook would send this tenant's token to another: observed at the request log and the injected fetch. */
    const r = await ready(bare({ ERIS_YAKS_TOKEN: "tok" }));
    expect(r.rc).toBe(0);
    expect(r.stdout).toContain("ERIS_YAKS_URL");
    expect(requests).toHaveLength(0);
  });

  it("a group-readable yaks.json: names the file problem and the chmod fix, exit 0", async () => {
    /** When a permissive token file fails the hook, every session start errors; when it reads as signed out, the user re-logs-in to no effect. */
    mkdirSync(join(home, ".eris"), { recursive: true });
    await Bun.write(join(home, ".eris", "yaks.json"), JSON.stringify({ url: "http://127.0.0.1:1", token: "tok" }));
    chmodSync(join(home, ".eris", "yaks.json"), 0o644);
    const r = await ready(bare({}));
    expect(r.rc).toBe(0);
    expect(r.stdout).toContain("chmod 600");
    expect(requests).toHaveLength(0);
  });

  it("401: says the token was refused and nudges eris login", async () => {
    /** When a revoked token reads as 'unreachable', the agent waits on the network instead of signing in again. */
    routes["GET /v1/yaks/status"] = () => problem(401, "unauthorized");
    const r = await ready(loopback());
    expect(r.rc).toBe(0);
    expect(r.stdout.split("\n")[0]).toContain("refused");
    expect(r.stdout).toContain("run 'eris login'");
  });

  it("an endpoint that never answers: bounded by the timeout, reported unreachable with the guide, exit 0", async () => {
    /** When the status read is unbounded, a dead endpoint hangs every session start until Claude Code kills the hook. */
    routes["GET /v1/yaks/status"] = () => new Promise<Response>(() => {}) as unknown as Response;
    const t0 = performance.now();
    const r = await ready(loopback(), "text", 50);
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(r.rc).toBe(0);
    expect(r.stdout.split("\n")[0]).toContain("did not answer");
    expect(r.stdout).toContain("eris yak issue");
  });

  it("json: the typed record per state, stderr empty", async () => {
    /** When json mode drops a field or prints prose, a harness that reads readiness breaks: observed on stdout for two states. */
    configured();
    expect(JSON.parse((await yak(["ready"], "json")).stdout)).toEqual({ ready: true, signed_in: true, endpoint: "ok", configured: true, last_filed_issue_identifier: "ABC-123", fix: null });
    const none = await ready(bare({}), "json");
    expect(none.stderr).toBe("");
    expect(JSON.parse(none.stdout)).toEqual({ ready: false, signed_in: false, endpoint: "skipped", configured: null, last_filed_issue_identifier: null, fix: "eris login" });
  });

  it("never prints the bearer or a built-in host", async () => {
    /** When the hook echoes the token or a vendor host, every session transcript carries a credential or another tenant's address: observed on both streams across states. */
    configured();
    const outs = [await yak(["ready"]), await ready(bare({})), await ready(loopback(), "json")];
    for (const o of outs) {
      expect(o.stdout + o.stderr).not.toContain("tok\n");
      expect(o.stdout + o.stderr).not.toContain("Bearer");
      expect(o.stdout + o.stderr).not.toContain(new URL(DEFAULT_YAKS_URL).host);
    }
  });
});

describe("eris yak discover", () => {
  it("text: every section, the chosen team starred, states by position with the default marked", async () => {
    /** When discover prints names without ids, or hides the default state, an agent cannot build a config set: observed on stdout. */
    const r = await yak(["discover"]);
    expect(r.rc).toBe(0);
    expect(r.stdout).toContain(`*  ENG  Engineering  ${TEAM}`);
    expect(r.stdout).toContain(`states (team ENG):\nTriage   triage   ${TRIAGE}  (default)\nBacklog  backlog  ${BACKLOG}\n`);
    expect(r.stdout).toContain(`labels (team ENG):\nYak  workspace  ${LABEL_YAK}\nCLI  team       ${LABEL_CLI}\n`);
  });

  it("text: label groups are listed apart from labels, so a component group can be named", async () => {
    /** When groups are hidden from discover, an agent cannot find the name or id --component-label-group takes: observed on stdout. */
    const r = await yak(["discover", "labels"]);
    expect(r.stdout).toContain(`label groups (team ENG):\nArea  team  ${LABEL_GROUP}`);
    expect(r.stdout.split("label groups")[0]).not.toContain("Area");
  });

  it("--team by key asks for that team's lists; one section prints alone", async () => {
    /** When a key is not resolved to its id, discovery always answers the first team's states: observed at the second request's query. */
    const r = await yak(["discover", "states", "--team", "ops"]);
    expect(r.rc).toBe(0);
    expect(requests.map((q) => q.path)).toEqual(["/v1/yaks/discovery", `/v1/yaks/discovery?team_id=${OTHER_TEAM}`]);
    expect(r.stdout.startsWith("states (team OPS):\n")).toBe(true);
    expect(r.stdout).not.toContain("teams:");
  });

  it("403 admin_required: the yak-admin-required block naming the Linear-admin approver, exit 1, stdout empty", async () => {
    /** When a non-admin refusal reads as an empty list, an agent concludes the workspace has no teams: observed on all three outputs. */
    routes["GET /v1/yaks/discovery"] = () => problem(403, "admin_required");
    const r = await yak(["discover"], "json");
    expect(r.rc).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("slug: yak-admin-required");
    expect(r.stderr).toContain("Linear admin");
  });

  // admits: a lost Linear connection read as unavailable; only the 409 code tells the admin to reconnect
  it("409 linear_disconnected: the yak-linear-disconnected block naming the reconnect, exit 1", async () => {
    /** When the reader misses Hera's top-level code, a revoked Linear connection reads as yak-admin-unavailable and the admin retries instead of reconnecting: observed in the slug on stderr. */
    routes["GET /v1/yaks/discovery"] = () => problem(409, "linear_disconnected");
    const r = await yak(["discover"]);
    expect(r.rc).toBe(1);
    expect(r.stderr).toContain("slug: yak-linear-disconnected");
    expect(r.stderr).toContain("eris org connect-linear");
  });

  // admits: a server-chosen code driving the terminal; the reader is the one place a code enters a block
  it("a code that is not a snake_case word is not echoed, and maps to the generic slug", async () => {
    /** When the reader echoes the server's code raw, a response can write escape sequences into the operator's terminal: observed as an ESC byte on stderr. */
    routes["GET /v1/yaks/discovery"] = () => problem(403, "\u001b[31madmin_required");
    const r = await yak(["discover"]);
    expect(r.rc).toBe(1);
    expect(r.stderr).not.toContain("\u001b");
    expect(r.stderr).toContain("slug: yak-admin-unavailable");
  });

  it("an unknown kind is yak-discover-unknown-kind, exit 1, nothing sent", async () => {
    /** When a typo'd section prints everything, a script filtering one section silently gets four: observed at the exit code. */
    const r = await yak(["discover", "team"]);
    expect(r.rc).toBe(1);
    expect(r.stderr).toContain("slug: yak-discover-unknown-kind");
    expect(requests).toHaveLength(0);
  });
});

describe("eris yak config get", () => {
  it("text: auto-route reads on or off and the component group shows its name, falling back to the id, then none", async () => {
    /** When get prints the raw boolean or only a bare id, an operator cannot read the routing state at a glance: observed on stdout. */
    routes["GET /v1/yaks/config"] = () =>
      Response.json({ configured: true, ...stored({ team_id: TEAM, auto_route_projects: true, component_label_group_id: LABEL_GROUP }), names: { labels: { [LABEL_GROUP]: "Area" } } });
    const named = await yak(["config", "get"]);
    expect(named.stdout).toContain("auto-route projects:  on");
    expect(named.stdout).toContain(`component group:      Area  ${LABEL_GROUP}`);
    routes["GET /v1/yaks/config"] = () => Response.json({ configured: true, ...stored({ team_id: TEAM, auto_route_projects: false, component_label_group_id: LABEL_GROUP }) });
    const bare = await yak(["config", "get"]);
    expect(bare.stdout).toContain("auto-route projects:  off");
    expect(bare.stdout).toContain(`component group:      ${LABEL_GROUP}\n`);
    routes["GET /v1/yaks/config"] = () => Response.json({ configured: true, ...stored({ team_id: TEAM, auto_route_projects: true, component_label_group_id: null }) });
    expect((await yak(["config", "get"])).stdout).toContain("component group:      none");
    routes["GET /v1/yaks/config"] = () => Response.json({ configured: true, ...stored({ team_id: TEAM }) });
    expect((await yak(["config", "get"])).stdout).not.toContain("auto-route");
  });

  it("text: verb labels by name, the caps, fatal-urgent and the vendor destination each have a row", async () => {
    /** When get omits a key set can write, an operator cannot confirm what a set stored: observed on stdout. */
    routes["GET /v1/yaks/config"] = () =>
      Response.json({
        configured: true,
        ...stored({
          team_id: TEAM,
          verb_label_ids: { issue: LABEL_CLI, fatal: LABEL_YAK },
          new_issue_cap: 7,
          new_issue_window_minutes: 90,
          comments_per_cluster_cap: 12,
          fatal_urgent: false,
          vendor_destination: { team_id: OTHER_TEAM, project_id: null, state_id: TRIAGE },
        }),
        names: { labels: { [LABEL_CLI]: "CLI" } },
      });
    const { stdout } = await yak(["config", "get"]);
    expect(stdout).toMatch(new RegExp(`^verb labels: +issue=CLI, fatal=${LABEL_YAK}$`, "m"));
    expect(stdout).toMatch(/^new issue cap: +7$/m);
    expect(stdout).toMatch(/^new issue window: +90 minutes$/m);
    expect(stdout).toMatch(/^comments cap: +12$/m);
    expect(stdout).toMatch(/^fatal urgent: +off$/m);
    expect(stdout).toMatch(new RegExp(`^vendor destination: +team ${OTHER_TEAM}, project none, state ${TRIAGE}$`, "m"));
  });

  it("unconfigured: 'configured: no' and the next command on stderr", async () => {
    /** When get prints nothing for an unconfigured org, an agent cannot tell an empty config from a failed read: observed on stdout. */
    const r = await yak(["config", "get"]);
    expect(r).toMatchObject({ rc: 0, stdout: "configured: no\n" });
    expect(r.stderr).toContain("eris yak config set --team");
  });

  it("configured, json: the read body, bare, unknown fields kept", async () => {
    /** When the client's schema strips caps and label maps, a json caller re-printing the config loses them: observed on stdout. */
    routes["GET /v1/yaks/config"] = () => Response.json({ configured: true, ...stored({ team_id: TEAM, verb_label_ids: { issue: LABEL_CLI } }) });
    const r = await yak(["config", "get"], "json");
    expect(r.rc).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ configured: true, ...stored({ team_id: TEAM, verb_label_ids: { issue: LABEL_CLI } }) });
  });
});

describe("eris yak config set", () => {
  it("names resolve to ids: --team by key, --state and --labels by name or id, and only given keys are sent", async () => {
    /** When a name is sent as-is the server 422s, and when an absent flag is sent as null it clears a stored value: observed in the PUT body. */
    const r = await yak(["config", "set", "--team", "ENG", "--state", "triage", "--labels", `yak,${LABEL_CLI}`], "json");
    expect(r.rc).toBe(0);
    expect(puts()).toHaveLength(1);
    expect(puts()[0]!.body).toEqual({ team_id: TEAM, state_id: TRIAGE, label_ids: [LABEL_YAK, LABEL_CLI] });
    expect(JSON.parse(r.stdout).config.team_id).toBe(TEAM);
  });

  it("a UUID team still goes through discovery, so a team the workspace lacks is refused before any PUT", async () => {
    /** When a UUID skips the check, a set stores a team no yak can be filed into: observed as the absent PUT. */
    routes["GET /v1/yaks/discovery"] = (req) =>
      new URL(req.url).searchParams.get("team_id") === OTHER_TEAM ? problem(404, "team_not_found") : Response.json(discovery(TEAM));
    const r = await yak(["config", "set", "--team", OTHER_TEAM]);
    expect(r.rc).toBe(1);
    expect(r.stderr).toContain("slug: yak-team-not-found");
    expect(puts()).toHaveLength(0);
  });

  it("--project none clears the project; a project by name on a configured org resolves against its stored team", async () => {
    /** When `none` is sent as a name, or a name resolves against the wrong team, the stored project is wrong: observed in the PUT body and discovery query. */
    expect((await yak(["config", "set", "--project", "none"])).rc).toBe(0);
    expect(puts()[0]!.body).toEqual({ project_id: null });
    requests.length = 0;
    routes["GET /v1/yaks/config"] = () => Response.json({ configured: true, ...stored({ team_id: OTHER_TEAM }) });
    const r = await yak(["config", "set", "--project", "Tooling"]);
    expect(r.rc).toBe(0);
    expect(requests.some((q) => q.path === `/v1/yaks/discovery?team_id=${OTHER_TEAM}`)).toBe(true);
    expect(puts()[0]!.body).toEqual({ project_id: PROJECT });
    expect(r.stdout.startsWith("configured: yes\n")).toBe(true);
  });

  // admits: a member's set read as unavailable; only the 403 code names the admin who can set it
  it("403 admin_required on the PUT: the yak-admin-required block, exit 1", async () => {
    /** When the PUT's Hera refusal is not read, a member's config set reads as an outage instead of naming the admin who can set it: observed in the slug on stderr. */
    routes["PUT /v1/yaks/config"] = () => problem(403, "admin_required");
    const r = await yak(["config", "set", "--team", "ENG"]);
    expect(r.rc).toBe(1);
    expect(r.stderr).toContain("slug: yak-admin-required");
  });

  it("an unmatched name is yak-config-no-match listing the candidates, and nothing is PUT", async () => {
    /** When an unmatched name falls through to the server, the fix the agent needs (the real names) is lost: observed on stderr and the absent PUT. */
    const r = await yak(["config", "set", "--team", "ENG", "--state", "Doing"]);
    expect(r.rc).toBe(1);
    expect(r.stderr).toContain("slug: yak-config-no-match");
    expect(r.stderr).toContain(`fix: Triage  ${TRIAGE}`);
    expect(puts()).toHaveLength(0);
  });

  it("a UUID label is checked too: a group label is refused before any PUT; --labels none clears", async () => {
    /** When a UUID label skips discovery, a group label (which Linear will not apply) is stored and filing breaks later: observed as the absent PUT, then the clearing PUT body. */
    routes["GET /v1/yaks/config"] = () => Response.json({ configured: true, ...stored({ team_id: TEAM }) });
    const group = await yak(["config", "set", "--labels", LABEL_GROUP]);
    expect(group.rc).toBe(1);
    expect(group.stderr).toContain("slug: yak-config-no-match");
    expect(puts()).toHaveLength(0);
    expect((await yak(["config", "set", "--labels", "none"])).rc).toBe(0);
    expect(puts()[0]!.body).toEqual({ label_ids: [] });
  });

  it("--component-label-group resolves a group by name or id, none clears it, and a plain label is refused before any PUT", async () => {
    /** When a plain label is accepted as the group, routing stores an id Linear cannot treat as a group; when none is not null, the group never clears: observed in the PUT bodies and the absent PUT. */
    routes["GET /v1/yaks/config"] = () => Response.json({ configured: true, ...stored({ team_id: TEAM }) });
    expect((await yak(["config", "set", "--component-label-group", "area"])).rc).toBe(0);
    expect(puts()[0]!.body).toEqual({ component_label_group_id: LABEL_GROUP });
    requests.length = 0;
    expect((await yak(["config", "set", "--component-label-group", LABEL_GROUP])).rc).toBe(0);
    expect(puts()[0]!.body).toEqual({ component_label_group_id: LABEL_GROUP });
    requests.length = 0;
    expect((await yak(["config", "set", "--component-label-group", "none"])).rc).toBe(0);
    expect(puts()[0]!.body).toEqual({ component_label_group_id: null });
    expect(requests.some((q) => q.path.startsWith("/v1/yaks/discovery"))).toBe(false);
    requests.length = 0;
    const plain = await yak(["config", "set", "--component-label-group", "CLI"]);
    expect(plain.rc).toBe(1);
    expect(plain.stderr).toContain("slug: yak-config-no-match");
    expect(plain.stderr).toContain(`fix: Area  ${LABEL_GROUP}`);
    expect(plain.stderr).not.toContain(`CLI  ${LABEL_CLI}`);
    expect(puts()).toHaveLength(0);
  });

  it("--auto-route-projects sends a boolean alone without a lookup; anything but true or false is refused before any PUT", async () => {
    /** When the flag is sent as the string, or a typo is coerced to false, routing flips silently: observed in the PUT body and the absent PUT. */
    expect((await yak(["config", "set", "--auto-route-projects", "false"])).rc).toBe(0);
    expect(puts()[0]!.body).toEqual({ auto_route_projects: false });
    expect(requests.some((q) => q.path.startsWith("/v1/yaks/discovery"))).toBe(false);
    requests.length = 0;
    expect((await yak(["config", "set", "--team", "ENG", "--auto-route-projects", "true", "--component-label-group", "Area"])).rc).toBe(0);
    expect(puts()[0]!.body).toEqual({ team_id: TEAM, auto_route_projects: true, component_label_group_id: LABEL_GROUP });
    requests.length = 0;
    const bad = await yak(["config", "set", "--auto-route-projects", "yes"]);
    expect(bad.rc).toBe(1);
    expect(bad.stderr).toContain("slug: yak-config-bad-value");
    expect(requests).toHaveLength(0);
  });

  it("--verb-label changes the verbs it names and keeps the rest; none drops one; a group label is refused before any PUT", async () => {
    /** When the map is sent with only the named verb, the server, which replaces maps whole, drops the other verbs' labels: observed in the PUT body. */
    routes["GET /v1/yaks/config"] = () => Response.json({ configured: true, ...stored({ team_id: TEAM, verb_label_ids: { issue: LABEL_YAK, fatal: LABEL_YAK } }) });
    expect((await yak(["config", "set", "--verb-label", "issue=cli", "--verb-label", `suggest=${LABEL_YAK}`])).rc).toBe(0);
    expect(puts()[0]!.body).toEqual({ verb_label_ids: { issue: LABEL_CLI, suggest: LABEL_YAK, fatal: LABEL_YAK } });
    requests.length = 0;
    expect((await yak(["config", "set", "--verb-label", "fatal=none"])).rc).toBe(0);
    expect(puts()[0]!.body).toEqual({ verb_label_ids: { issue: LABEL_YAK } });
    requests.length = 0;
    const group = await yak(["config", "set", "--verb-label", "issue=Area"]);
    expect(group.stderr).toContain("slug: yak-config-no-match");
    expect(puts()).toHaveLength(0);
  });

  it("the caps, the window and --fatal-urgent are sent as numbers and a boolean, with no lookup", async () => {
    /** When a cap is sent as the string the server 422s it: observed in the PUT body. */
    const r = await yak(["config", "set", "--new-issue-cap", "5", "--new-issue-window-minutes", "30", "--comments-per-cluster-cap", "8", "--fatal-urgent", "false"]);
    expect(r.rc).toBe(0);
    expect(requests.map((q) => q.method)).toEqual(["PUT"]);
    expect(puts()[0]!.body).toEqual({ new_issue_cap: 5, new_issue_window_minutes: 30, comments_per_cluster_cap: 8, fatal_urgent: false });
  });

  it("a value a flag cannot take is yak-config-bad-value and sends nothing", async () => {
    /** When a typo is coerced (0, 1.5, an unknown verb, a verb named twice), a cap or label nobody asked for is stored: observed in the slug and the empty request log. */
    for (const bad of [
      ["--new-issue-cap", "0"],
      ["--new-issue-cap", "1.5"],
      ["--new-issue-window-minutes", "1h"],
      ["--comments-per-cluster-cap", "99999999999999999999"],
      ["--fatal-urgent", "yes"],
      ["--verb-label", "CLI"],
      ["--verb-label", "bug=CLI"],
      ["--verb-label", "issue="],
      ["--verb-label", "issue=CLI", "--verb-label", "issue=Yak"],
      ["--vendor-team", "none", "--vendor-state", "Triage"],
    ]) {
      const r = await yak(["config", "set", ...bad]);
      expect({ bad, rc: r.rc, stdout: r.stdout }).toEqual({ bad, rc: 1, stdout: "" });
      expect(r.stderr).toContain("slug: yak-config-bad-value");
    }
    expect(requests).toHaveLength(0);
  });

  it("the vendor destination is sent whole, resolved in its own team, and --vendor-team none clears it", async () => {
    /** When a vendor flag sends a partial object the server 422s it, and when it resolves in the main team the report files into the wrong board: observed in the discovery query and the PUT body. */
    const vendor = { team_id: OTHER_TEAM, project_id: PROJECT, state_id: BACKLOG };
    routes["GET /v1/yaks/config"] = () => Response.json({ configured: true, ...stored({ team_id: TEAM, vendor_destination: vendor }) });
    expect((await yak(["config", "set", "--vendor-state", "Triage"])).rc).toBe(0);
    expect(requests.filter((q) => q.path.startsWith("/v1/yaks/discovery")).map((q) => q.path)).toEqual([`/v1/yaks/discovery?team_id=${OTHER_TEAM}`]);
    expect(puts()[0]!.body).toEqual({ vendor_destination: { ...vendor, state_id: TRIAGE } });
    requests.length = 0;
    // The same team keeps its project and state; another team starts without them.
    expect((await yak(["config", "set", "--vendor-team", "OPS", "--vendor-project", "none"])).rc).toBe(0);
    expect(puts()[0]!.body).toEqual({ vendor_destination: { ...vendor, project_id: null } });
    requests.length = 0;
    expect((await yak(["config", "set", "--vendor-team", "ENG"])).rc).toBe(0);
    expect(puts()[0]!.body).toEqual({ vendor_destination: { team_id: TEAM, project_id: null, state_id: null } });
    requests.length = 0;
    expect((await yak(["config", "set", "--vendor-team", "none"])).rc).toBe(0);
    expect(puts()[0]!.body).toEqual({ vendor_destination: null });
  });

  it("--vendor-project with no vendor destination stored names --vendor-team, and nothing is PUT", async () => {
    /** When the main team stands in for a missing vendor team, a destination nobody chose is stored: observed on stderr and the absent PUT. */
    routes["GET /v1/yaks/config"] = () => Response.json({ configured: true, ...stored({ team_id: TEAM, vendor_destination: null }) });
    const r = await yak(["config", "set", "--vendor-project", "Tooling"]);
    expect(r.rc).toBe(1);
    expect(r.stderr).toContain("slug: yak-config-invalid");
    expect(r.stderr).toContain("--vendor-team");
    expect(puts()).toHaveLength(0);
  });

  it("no flag at all is yak-config-set-empty, and a 422 is yak-config-invalid", async () => {
    /** When an empty set or a refused set exits 0, an agent reports a destination it never stored: observed at the exit code. */
    const empty = await yak(["config", "set"]);
    expect(empty.rc).toBe(1);
    expect(empty.stderr).toContain("slug: yak-config-set-empty");
    routes["PUT /v1/yaks/config"] = () => problem(422, "invalid_config");
    const refused = await yak(["config", "set", "--team", TEAM], "json");
    expect(refused).toMatchObject({ rc: 1, stdout: "" });
    expect(refused.stderr).toContain("slug: yak-config-invalid");
  });
});

describe("eris yak config, the group", () => {
  it("--output json on the group (bare or --help) is refused; text prints its usage", async () => {
    /** When the group answers json mode with usage text, a parser downstream breaks on prose: observed at the slug and an empty stdout. */
    for (const args of [["config"], ["config", "--help"]]) {
      const r = await yak(args, "json");
      expect({ rc: r.rc, stdout: r.stdout }).toEqual({ rc: 1, stdout: "" });
      expect(r.stderr).toContain("slug: output-json-unsupported");
    }
    expect((await yak(["config"])).stdout).toContain("Usage: eris yak config <command>");
  });
});

describe("the parked-yak WARN on a delivered yak", () => {
  const FILE = ["issue", "--summary", "s", "--body", "b"];

  it("unconfigured, text: 'recorded: <id>', then the WARN naming the fix; exit 0", async () => {
    /** When a parked yak prints only 'recorded:', the user believes it filed while it sits unfiled: the defect this WARN exists for, observed on stderr. */
    const r = await yak(FILE);
    expect(r.rc).toBe(0);
    expect(r.stdout).toBe("recorded: obs-1\n");
    expect(r.stderr).toContain("WARN yak obs-1 is parked");
    expect(r.stderr).toContain("eris yak config set --team <key>");
    expect(r.stderr).toContain("slug: yak-parked-unconfigured");
  });

  it("unconfigured, json: configured:false on the record, stderr empty", async () => {
    /** When json mode drops the fact, or prints the WARN on stderr, a machine caller either misses it or breaks the yak surface's empty-stderr rule. */
    const r = await yak(FILE, "json");
    expect(r.stderr).toBe("");
    expect(JSON.parse(r.stdout)).toMatchObject({ delivered: true, id: "obs-1", configured: false });
  });

  it("configured: no WARN in text, configured:true in json", async () => {
    /** When a configured org still warns, every yak carries a false alarm the agent learns to ignore. */
    routes["GET /v1/yaks/status"] = () => Response.json({ configured: true, observation_count: 9, last_filed_issue_identifier: "ENGINEERING-1" });
    expect(await yak(FILE)).toEqual({ rc: 0, stdout: "recorded: obs-1\n", stderr: "" });
    expect(JSON.parse((await yak(FILE, "json")).stdout).configured).toBe(true);
  });

  it("a status that fails adds nothing: no WARN, no configured field", async () => {
    /** When a failed status read becomes a WARN or a failure, a delivered yak looks broken. */
    routes["GET /v1/yaks/status"] = () => new Response("boom", { status: 500 });
    expect(await yak(FILE)).toEqual({ rc: 0, stdout: "recorded: obs-1\n", stderr: "" });
    expect(JSON.parse((await yak(FILE, "json")).stdout)).not.toHaveProperty("configured");
  });

  it("a vendor yak reads no status: the caller's config is not its destination", async () => {
    /** When a vendor report checks the caller's org, an unconfigured workspace gets a false parked WARN on a yak that files fine. */
    const r = await yak(["issue", "--summary", "eris yak status misreads a parked org", "--body", "b", "--vendor"]);
    expect(r).toEqual({ rc: 0, stdout: "recorded: obs-1\n", stderr: "" });
    expect(requests.map((q) => `${q.method} ${q.path}`)).toEqual(["POST /v1/yaks"]);
  });
});
