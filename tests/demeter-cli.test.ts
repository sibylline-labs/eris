/** `eris demeter` against a loopback `/v1/demeter` fixture, through the live gateway adapter. */
import { afterAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import * as Redacted from "effect/Redacted";
import { loginBearer } from "../src/cli/gateway";
import { gatewayDemeter, type OpencodeLauncher, type OpencodeSpec } from "../plugins/demeter/adapter";
import { runDemeter } from "../plugins/demeter/demeter";
import { expectStdoutEmpty, sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

const RUN = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const TRIGGER = "01BX5ZZKBKACTAV9WEVGEMMVRZ";
const PASSWORD = "dat_01ARZ3NDEKTSV4RRFFQ69G5FAV_s3cretAttachPasswordValue";
const AT = "2026-11-29T10:00:00.000Z";

const run = {
  run_id: RUN,
  org_id: RUN,
  repo: "acme/app",
  status: "queued",
  member_id: null,
  budget_micro_usd: 5_000_000,
  spent_micro_usd: 0,
  inference_micro_usd: 0,
  compute_micro_usd: 0,
  error_code: null,
  created_at: AT,
  updated_at: AT,
};
const template = { template_id: RUN, repo: "acme/app", status: "building", step: "clone", error_code: null, warmed_at: null, created_at: AT, updated_at: AT };
const spec = { name: "yaks", repo: "acme/app", preset: "yak-backlog-pickup", enabled: true, event_types: ["linear.issue"], future_field: 7 };
const trigger = { trigger_id: TRIGGER, trigger: spec, created_at: AT, updated_at: AT };
const view = { installation: { installation_id: 7, account: "acme", bound_at: AT, suspended: false, installed_repos: ["acme/app"], allowed_repos: [] } };
const attachReply = { token: PASSWORD, expires_at: AT };

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly authorization: string | null;
  readonly body: unknown;
  readonly ifMatch: string | null;
}
let seen: Seen[] = [];
let answer: (req: Seen) => Response;

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(r) {
    const u = new URL(r.url);
    const text = await r.text();
    const req = { method: r.method, path: `${u.pathname}${u.search}`, authorization: r.headers.get("authorization"), body: text === "" ? undefined : JSON.parse(text), ifMatch: r.headers.get("if-match") };
    seen.push(req);
    return answer(req);
  },
});
afterAll(() => void server.stop(true));
const base = `http://127.0.0.1:${server.port}`;
const layer = gatewayDemeter({ baseUrl: base, auth: loginBearer("sib_test") });

/** The happy reply for each route. */
function replyFor({ method, path }: Seen): unknown {
  const p = path.replace("/v1/demeter", "").split("?")[0]!;
  if (p.startsWith("/github")) return p === "/github/install/start" ? { authorize_url: "https://github.com/apps/x/installations/new?state=s", state: "s" } : view;
  if (p.startsWith("/templates")) return method === "GET" ? [template] : template;
  if (p === "/triggers") return method === "GET" ? [trigger] : trigger;
  if (p.startsWith("/triggers/")) return method === "DELETE" ? { deleted: true } : { ...trigger, trigger: { ...spec, enabled: false } };
  if (p === "/settings") return { attest_linear_sessions: true };
  if (p === "/runs") return method === "GET" ? { runs: [run], next_cursor: "c2" } : run;
  if (p.endsWith("/attach")) return attachReply;
  return { ...run, status: "cancelled" };
}

beforeEach(() => {
  seen = [];
  answer = (req) => Response.json(replyFor(req));
});

function io(format: "json" | "text" = "text", env: Record<string, string> = {}) {
  let out = "";
  let err = "";
  const ctx = {
    env,
    erisDir: process.cwd(),
    format,
    stdout: { write: (s: string) => ((out += s), true) },
    stderr: { write: (s: string) => ((err += s), true) },
  };
  return { ctx, out: () => out, err: () => err };
}

function fakeOpencode(status: number | null = 0, available = true) {
  const specs: OpencodeSpec[] = [];
  const launcher: OpencodeLauncher = { available: () => available, run: (s) => (specs.push(s), status) };
  return { launcher, specs };
}

const eris = async (argv: string[], format: "json" | "text" = "text", opencode: OpencodeLauncher = fakeOpencode().launcher) => {
  const c = io(format);
  const code = await runDemeter(argv, c.ctx, { layer, opencode });
  return { code, out: c.out(), err: c.err() };
};

type Wire = [argv: string[], method: string, path: string, body: unknown];
const WIRE: Wire[] = [
  [["connect-github", "status"], "GET", "/github", undefined],
  [["connect-github", "start", "--mode", "authorize"], "POST", "/github/install/start", { mode: "authorize" }],
  [["connect-github", "exchange", "--code", "c", "--state", "s", "--cookie-state", "k", "--installation-id", "7"], "POST", "/github/install/exchange", { code: "c", state: "s", cookie_state: "k", installation_id: 7 }],
  [["connect-github", "repos", "Acme/App"], "POST", "/github/repos", { repos: ["acme/app"] }],
  [["connect-github", "repos", "--yes"], "POST", "/github/repos", { repos: [] }],
  [["connect-github", "unbind", "--yes"], "POST", "/github/installation/unbind", {}],
  [["connect-github", "unbind", "--installation-id", "9"], "POST", "/github/installation/unbind", { installation_id: 9 }],
  [["templates", "list"], "GET", "/templates", undefined],
  [["templates", "warm", "acme/app"], "POST", "/templates/warm", { repo: "acme/app" }],
  [["templates", "refresh", "acme/app"], "POST", "/templates/refresh", { repo: "acme/app" }],
  [["triggers", "list"], "GET", "/triggers", undefined],
  [
    ["triggers", "create", "--name", "alerts", "--repo", "acme/app", "--preset", "logfire-alert-triage", "--subject", "logfire:alert:*", "--disabled"],
    "POST",
    "/triggers",
    { name: "alerts", repo: "acme/app", preset: "logfire-alert-triage", event_types: ["logfire.alert"], subjects: ["logfire:alert:*"], labels_any: [], actions: ["fired"], cooldown_seconds: 900, enabled: false },
  ],
  [["triggers", "delete", TRIGGER, "--yes"], "DELETE", `/triggers/${TRIGGER}`, undefined],
  [
    ["run", "--repo", "acme/app", "--issue", "ABC-1", "--profile", "deep", "--prompt", "fix it", "--budget-usd", "2.5", "--idempotency-key", "k1"],
    "POST",
    "/runs",
    { repo: "acme/app", prompt: "Linear issue: ABC-1\nProfile: deep\n\nfix it", budget_micro_usd: 2_500_000, idempotency_key: "k1" },
  ],
  [["run", "--repo", "acme/app", "--issue", "ABC-1"], "POST", "/runs", { repo: "acme/app", prompt: "Linear issue: ABC-1\n\nWork Linear issue ABC-1." }],
  [["settings", "get"], "GET", "/settings", undefined],
  [["settings", "set", "--attest-linear-sessions", "on"], "PUT", "/settings", { attest_linear_sessions: true }],
  [["settings", "set", "--attest-linear-sessions", "off"], "PUT", "/settings", { attest_linear_sessions: false }],
  [
    ["triggers", "create", "--repo", "acme/app", "--preset", "logfire-alert-triage", "--subject", "logfire:alert:*", "--attest-on-complete", "on"],
    "POST",
    "/triggers",
    { name: "Logfire alert triage", repo: "acme/app", preset: "logfire-alert-triage", event_types: ["logfire.alert"], subjects: ["logfire:alert:*"], labels_any: [], actions: ["fired"], cooldown_seconds: 900, enabled: true, attest_on_complete: true },
  ],
  [["runs"], "GET", "/runs", undefined],
  [["runs", "--status", "running", "--limit", "5", "--cursor", "a b"], "GET", "/runs?status=running&limit=5&cursor=a+b", undefined],
  [["get", RUN], "GET", `/runs/${RUN}`, undefined],
  [["cancel", RUN], "POST", `/runs/${RUN}/cancel`, {}],
];

describe("eris demeter wire", () => {
  // admits: boundary-io: the method, path, query and body each verb puts on a real HTTP socket, which no type ties to the server's routes
  test.each(WIRE)("%j sends %s %s", async (argv, method, path, body) => {
    const r = await eris(argv, "json");
    expect({ code: r.code, err: r.err }).toEqual({ code: 0, err: "" });
    expect(seen.map((s) => [s.method, s.path, s.body])).toEqual([[method, `/v1/demeter${path}`, body]]);
    expect(seen[0]!.authorization).toBe("Bearer sib_test");
    expect(JSON.parse(r.out)).toEqual(replyFor(seen[0]!) as never);
  });

  // admits: algorithmic: a template list must say which rows are stale and on what image, and must still print a reply from a server that sends none of the three fields
  test("templates list prints the base image and freshness, and dashes when the server sends none", async () => {
    const digest = `sha256:${"b".repeat(64)}`;
    const warm = { ...template, status: "warm", step: null, base_image_digest: digest, eris_version: "0.6.2" };
    answer = () => Response.json([{ ...warm, stale: true }, { ...warm, stale: false }, { ...template, base_image_digest: null, eris_version: null }, template]);
    const r = await eris(["templates", "list"]);
    expect(r.code).toBe(0);
    expect(r.out.trimEnd().split("\n").map((line) => line.split("\t").slice(5))).toEqual([["0.6.2", digest, "stale"], ["0.6.2", digest, "fresh"], ["-", "-", "-"], ["-", "-", "-"]]);
  });

  // admits: algorithmic: multi-installation status must print one block per org while older single-installation replies still decode and render cleanly
  test("connect-github status renders every bound organization and decodes legacy single-installation replies", async () => {
    const multi = {
      installation: view.installation,
      installations: [
        view.installation,
        { installation_id: 9, account: "labs", bound_at: AT, suspended: false, installed_repos: ["labs/cli"], allowed_repos: ["labs/cli"] },
      ],
      installed_repos: ["acme/app", "labs/cli"],
      allowed_repos: ["labs/cli"],
    };
    answer = () => Response.json(multi);
    const both = await eris(["connect-github", "status"]);
    expect(both.code).toBe(0);
    expect(both.out).toContain("account\tacme\ninstallation\t7\n");
    expect(both.out).toContain("\naccount\tlabs\ninstallation\t9\nsuspended\tfalse\ninstalled\tlabs/cli\nallowed\tlabs/cli\n");

    answer = () => Response.json(view);
    const legacy = await eris(["connect-github", "status"]);
    expect(legacy.code).toBe(0);
    expect(legacy.out).toContain("account\tacme\ninstallation\t7\n");

    answer = () => Response.json({ installation: null, installations: [], installed_repos: [], allowed_repos: [] });
    const none = await eris(["connect-github", "status"]);
    expect(none).toEqual({ code: 0, out: "not connected\n", err: "" });
  });

  // admits: algorithmic: text mode puts rows on stdout and the paging cursor on stderr, so a pipe reads rows only
  test("runs text rows go to stdout and the next cursor to stderr", async () => {
    const r = await eris(["runs"]);
    expect(r.out).toBe(`${RUN}\tqueued\tacme/app\t$0.00/$5.00\t-\n`);
    expect(r.err).toBe("more runs: --cursor c2\n");
  });

  // admits: algorithmic: the run's own words are the one multi-line field, so they come last and no terminal control in them survives
  test("get prints one field a line, the summary last, and dashes for what the server has not written", async () => {
    answer = () => Response.json({ ...run, summary: "Fixed it.\n\u001b[31mSee the PR.", pr_url: "https://github.com/acme/app/pull/3" });
    const r = await eris(["get", RUN]);
    expect({ code: r.code, err: r.err }).toEqual({ code: 0, err: "" });
    expect(r.out).toStartWith(`run\t${RUN}\nstatus\tqueued\nrepo\tacme/app\n`);
    expect(r.out).toContain("pr\thttps://github.com/acme/app/pull/3\n");
    expect(r.out).toContain("\nsummary\tFixed it.\n");
    expect(r.out).not.toContain("\u001b");
    answer = () => Response.json(run);
    expect((await eris(["get", RUN])).out).toContain("pr\t-\n");
  });

  // admits: algorithmic: disable is read-then-replace, which must keep unknown spec fields, skip a no-op write and survive a failed PUT and its rerun
  test("triggers disable replaces only 'enabled', reruns after a failed PUT, and writes nothing once it holds", async () => {
    let enabled = true;
    let fail = true;
    answer = (req) => {
      if (req.method === "GET") return Response.json([{ ...trigger, trigger: { ...spec, enabled } }]);
      if (fail) return Response.json({ code: "service_unavailable" }, { status: 503 });
      enabled = false;
      return Response.json({ ...trigger, trigger: { ...spec, enabled } });
    };
    expect((await eris(["triggers", "disable", TRIGGER])).code).toBe(3);
    fail = false;
    seen = [];
    expect((await eris(["triggers", "disable", TRIGGER])).code).toBe(0);
    expect(seen.map((s) => [s.method, s.body])).toEqual([
      ["GET", undefined],
      ["PUT", { ...spec, enabled: false }],
    ]);
    seen = [];
    expect((await eris(["triggers", "disable", TRIGGER])).code).toBe(0);
    expect(seen.map((s) => s.method)).toEqual(["GET"]);
  });

  // admits: algorithmic: an id the list lacks, and a delete the server reports as not done, are writes that did not happen
  test("an unknown trigger and deleted:false exit 3", async () => {
    answer = (req) => Response.json(req.method === "GET" ? [] : { deleted: false });
    for (const argv of [["triggers", "enable", TRIGGER], ["triggers", "delete", TRIGGER, "--yes"]]) {
      const r = await eris(argv);
      expect({ code: r.code, out: r.out }).toEqual({ code: 3, out: "" });
      expect(r.err).toContain("slug: demeter-refused");
    }
  });
});

describe("eris demeter triggers create labels", () => {
  const YAK = "7a7f8cb3-a638-433d-b0a4-1585e4250eb6";
  const SKIP = "c88557aa-89e3-4204-a044-07185b2e2f70";
  const TWIN = "969dab8a-ef1c-4b31-8fb7-5a80e5f852ef";
  const label = (id: string, name: string, isGroup = false) => ({ id, name, isGroup, teamId: null, color: "#000000" });
  const LABELS = [label(YAK, "Yak"), label(SKIP, "routine:skip"), label(TWIN, "Twin"), label(RUN, "twin"), label(TRIGGER, "Group", true)];
  const teams = [{ id: "team-eng", key: "ENG", name: "Engineering" }, { id: "team-abc", key: "ABC", name: "Platform" }];
  /** The first team's catalog has no labels, so a lookup that skips the team's own read resolves nothing. */
  const catalog = ({ path }: Seen) =>
    path.endsWith("team_id=team-abc") ? { teams, team_id: "team-abc", labels: LABELS } : { teams, team_id: "team-eng", labels: [] };
  const create = ["triggers", "create", "--repo", "acme/app", "--preset", "yak-backlog-pickup"];
  const answerCatalog = () => {
    answer = (req) => Response.json(req.path.startsWith("/v1/yaks/") ? catalog(req) : replyFor(req));
  };

  // admits: integration: the two-read lookup and the exact body the preset posts, which no type ties to the service's preset
  test("the yak preset resolves its default names in --team and posts ids", async () => {
    answerCatalog();
    const r = await eris([...create, "--team", "abc"]);
    expect(r.code).toBe(0);
    expect(r.err).toBe(`labels_any: Yak = ${YAK}\nlabels_none: routine:skip = ${SKIP}\n`);
    expect(seen.map((s) => [s.method, s.path, s.authorization])).toEqual([
      ["GET", "/v1/yaks/discovery", "Bearer sib_test"],
      ["GET", "/v1/yaks/discovery?team_id=team-abc", "Bearer sib_test"],
      ["POST", "/v1/demeter/triggers", "Bearer sib_test"],
    ]);
    expect(seen[2]!.body).toEqual({
      name: "Yak backlog pickup", repo: "acme/app", preset: "yak-backlog-pickup", event_types: ["linear.issue"], subjects: [],
      labels_any: [YAK], labels_none: [SKIP], actions: ["create"], cooldown_seconds: 900, enabled: true,
    });
  });

  // admits: boundary-io: ids need no lookup, and --project-slug becomes the logfire subject on the wire
  test("label ids without --team and --project-slug send only the create", async () => {
    expect((await eris([...create, "--label", YAK, "--labels-none", SKIP])).code).toBe(0);
    expect(seen.map((s) => s.path)).toEqual(["/v1/demeter/triggers"]);
    expect(seen[0]!.body).toMatchObject({ labels_any: [YAK], labels_none: [SKIP] });
    seen = [];
    expect((await eris(["triggers", "create", "--repo", "acme/app", "--preset", "logfire-alert-triage", "--project-slug", "acme-prod"])).code).toBe(0);
    expect(seen[0]!.body).toMatchObject({ subjects: ["logfire:project:acme-prod"], actions: ["fired"], labels_any: [] });
    expect(seen[0]!.body).not.toHaveProperty("labels_none");
  });

  // admits: algorithmic: each way a ref fails to name one label is a branch that decides whether a trigger is written
  test.each([
    [["--team", "ABC", "--labels-none", "nope"]],
    [["--team", "ABC", "--label", "twin"]],
    [["--team", "ABC", "--label", "Group"]],
    [["--team", "ABC", "--label", "00000000-0000-0000-0000-000000000000"]],
    [["--team", "ABC", "--labels-none", "yak"]],
    [["--team", "OPS"]],
  ])("%j creates nothing", async (flags) => {
    answerCatalog();
    const r = await eris([...create, ...flags]);
    expect({ code: r.code, out: r.out }).toEqual({ code: 3, out: "" });
    expect(r.err).toContain("slug: demeter-label-unresolved");
    expect(seen.filter((s) => s.method !== "GET")).toEqual([]);
  });

  // admits: boundary-io: the lookup's refusal is not Demeter's: it gets its own slug and writes nothing
  test("a refused lookup is demeter-label-lookup and creates nothing", async () => {
    answer = () => Response.json({ code: "linear_disconnected" }, { status: 409 });
    const r = await eris([...create, "--team", "ABC"]);
    expect({ code: r.code, sent: seen.length }).toEqual({ code: 3, sent: 1 });
    expect(r.err).toContain("slug: demeter-label-lookup");
  });

  // admits: boundary-io: a bad create must exit 2 having sent nothing, the lookup included
  test.each([
    [create],
    [[...create, "--label", "Yak", "--labels-none", SKIP]],
    [[...create, "--team", "ABC", "--project-slug", "acme"]],
    [["triggers", "create", "--repo", "acme/app", "--preset", "logfire-alert-triage"]],
    [["triggers", "create", "--repo", "acme/app", "--preset", "logfire-alert-triage", "--project-slug", "Bad_Slug"]],
  ])("%j is refused with nothing sent", async (argv) => {
    const r = await eris(argv);
    expect({ code: r.code, sent: seen.length }).toEqual({ code: 2, sent: 0 });
  });
});

describe("eris demeter triggers update", () => {
  const YAK = "7a7f8cb3-a638-433d-b0a4-1585e4250eb6";
  const SKIP = "c88557aa-89e3-4204-a044-07185b2e2f70";
  const stored = { ...spec, subjects: [], labels_any: [YAK], labels_none: [SKIP], actions: ["create"], cooldown_seconds: 900 };
  const puts = () => seen.filter((s) => s.method === "PUT");
  const holds = (held: object) => {
    answer = (req) => Response.json(req.method === "GET" ? [{ ...trigger, trigger: held }] : { ...trigger, trigger: req.body });
  };

  // admits: algorithmic: an edit is a whole-spec PUT, so a field no flag names must go back as read, under the version read, with the change shown first
  test("changes only the named fields, under the version it read", async () => {
    holds(stored);
    const r = await eris(["triggers", "update", TRIGGER, "--name", "yaks 2", "--cooldown-seconds", "60", "--clear", "labels-none", "--clear", "actions"], "json");
    expect(r.code).toBe(0);
    const { labels_none: _none, ...rest } = stored;
    expect(puts().map((s) => [s.path, s.ifMatch, s.body])).toEqual([[`/v1/demeter/triggers/${TRIGGER}`, `"${AT}"`, { ...rest, name: "yaks 2", cooldown_seconds: 60, actions: [] }]]);
    expect(r.err).toBe(`name: yaks -> yaks 2\nlabels_none: ${SKIP} -> (none)\nactions: create -> (none)\ncooldown_seconds: 900 -> 60\n`);
    expect(JSON.parse(r.out)).toMatchObject({ trigger_id: TRIGGER, trigger: { name: "yaks 2" } });
  });

  // admits: algorithmic: --dry-run and an edit that changes nothing must write nothing and still answer
  test("--dry-run prints the change and sends nothing; no difference sends nothing", async () => {
    holds(stored);
    const dry = await eris(["triggers", "update", TRIGGER, "--repo", "Acme/Web", "--dry-run"]);
    expect(dry).toEqual({ code: 0, out: "repo\tacme/app\tacme/web\n", err: "" });
    expect(await eris(["triggers", "update", TRIGGER, "--repo", "acme/app", "--clear", "subjects"])).toMatchObject({ code: 0, err: "no change: nothing was sent\n" });
    expect(puts()).toEqual([]);
  });

  // admits: algorithmic: a trigger that can never fire (one label wanted and refused), or one that fires on every event of its type, reads as saved
  test.each([
    [stored, ["--labels-none", YAK], "both"],
    [stored, ["--clear", "labels"], "--label"],
    [{ ...stored, preset: "logfire-alert-triage", subjects: ["logfire:project:acme"] }, ["--clear", "subjects"], "--subject"],
  ])("%j with %j writes nothing", async (held, flags, names) => {
    holds(held);
    const r = await eris(["triggers", "update", TRIGGER, ...flags]);
    expect({ code: r.code, out: r.out, puts: puts().length }).toEqual({ code: 2, out: "", puts: 0 });
    expect(r.err).toContain(names);
  });

  // admits: boundary-io: a trigger someone else saved after the read must not be overwritten
  test("a stale version exits 3 with its own slug, and an unknown id is refused", async () => {
    answer = (req) => (req.method === "PUT" ? Response.json({ code: "trigger_version_conflict" }, { status: 412 }) : Response.json([{ ...trigger, trigger: stored }]));
    const r = await eris(["triggers", "update", TRIGGER, "--name", "x"]);
    expect({ code: r.code, out: r.out }).toEqual({ code: 3, out: "" });
    expect(r.err).toContain("slug: demeter-version-conflict");
    expect((await eris(["triggers", "update", RUN, "--name", "x"])).err).toContain("trigger_not_found");
  });

  // admits: algorithmic: a preset's default is the one thing a create could not leave out
  test("create --clear sends none in place of the preset's default", async () => {
    const r = await eris(["triggers", "create", "--repo", "acme/app", "--preset", "yak-backlog-pickup", "--label", YAK, "--clear", "labels-none", "--clear", "actions"]);
    expect(r.code).toBe(0);
    expect(seen.map((s) => s.method)).toEqual(["POST"]);
    expect(seen[0]!.body).toMatchObject({ labels_any: [YAK], actions: [] });
    expect(seen[0]!.body).not.toHaveProperty("labels_none");
  });
});

describe("eris demeter attest opt-in", () => {
  const opted = { ...spec, subjects: [], labels_any: ["7a7f8cb3-a638-433d-b0a4-1585e4250eb6"], actions: ["create"], cooldown_seconds: 900, attest_on_complete: true };
  const holds = () => {
    answer = (req) => Response.json(req.method === "GET" ? [{ ...trigger, trigger: opted }] : { ...trigger, trigger: req.body });
  };
  const sent = () => seen.filter((s) => s.method === "PUT").map((s) => s.body);

  // admits: boundary-io: a trigger edit replaces the whole spec, so an edit that does not name the opt-in must not turn it off
  test.each([
    [["update", TRIGGER, "--cooldown-seconds", "60"], { ...opted, cooldown_seconds: 60 }],
    [["disable", TRIGGER], { ...opted, enabled: false }],
  ])("triggers %j keeps attest_on_complete", async (argv, body) => {
    holds();
    expect((await eris(["triggers", ...argv])).code).toBe(0);
    expect(sent()).toEqual([body]);
  });

  // admits: boundary-io: turning the opt-in off must reach the gateway as false, not as an omitted field
  test("triggers update --attest-on-complete off sends false", async () => {
    holds();
    const r = await eris(["triggers", "update", TRIGGER, "--attest-on-complete", "off"]);
    expect({ code: r.code, sent: sent() }).toEqual({ code: 0, sent: [{ ...opted, attest_on_complete: false }] });
  });

  // admits: boundary-io: a value other than on|off, or none, must send nothing rather than write a default
  test.each([[["settings", "set"]], [["settings", "set", "--attest-linear-sessions", "yes"]], [["triggers", "update", TRIGGER, "--attest-on-complete", "true"]]])("%j is usage and sends nothing", async (argv) => {
    const r = await eris(argv);
    expect({ code: r.code, sent: seen.length }).toEqual({ code: 2, sent: 0 });
  });

  // admits: algorithmic: the text reading answers in the words the set flag takes
  test("settings get prints on or off", async () => {
    expect(await eris(["settings", "get"])).toMatchObject({ code: 0, out: "attest_linear_sessions\ton\n" });
  });
});

describe("eris demeter refusals", () => {
  const STATUSES: [number, string, string][] = [
    [400, "invalid_request", "demeter-refused"],
    [401, "invalid_token", "eris-login-required"],
    [402, "entitlement_lapsed", "demeter-entitlement-lapsed"],
    [403, "admin_required", "demeter-forbidden"],
    [404, "run_not_found", "demeter-refused"],
    [409, "run_not_active", "demeter-refused"],
    [429, "rate_limited", "demeter-rate-limited"],
    [500, "internal_error", "demeter-unreachable"],
    [503, "accounts_unavailable", "demeter-unreachable"],
  ];
  const VERBS = [["connect-github", "status"], ["templates", "warm", "acme/app"], ["triggers", "list"], ["run", "--repo", "acme/app", "--prompt", "p"], ["runs"], ["cancel", RUN], ["attach", RUN]];

  // admits: boundary-io: every refused status exits 3 with its slug, empty stdout and one request (no retry), on every verb family
  test.each(STATUSES)("HTTP %i %s exits 3 as %s", async (status, code, slug) => {
    answer = () => Response.json({ code, detail: PASSWORD }, { status, headers: status === 429 ? { "retry-after": "7" } : {} });
    for (const argv of VERBS) {
      seen = [];
      const opencode = fakeOpencode();
      const r = await eris(argv, "text", opencode.launcher);
      expect({ argv, code: r.code, out: r.out, sent: seen.length, launched: opencode.specs.length }).toEqual({ argv, code: 3, out: "", sent: 1, launched: 0 });
      expect(r.err).toContain(`slug: ${slug}`);
      expect(r.err).not.toContain(PASSWORD);
    }
  });

  // admits: boundary-io: HTTP 402 entitlement_lapsed fires on never-enabled ('none') reads as well as lapsed writes; no type or lint checks CLI error fix guidance
  test("HTTP 402 entitlement_lapsed fix text distinguishes never-enabled from lapsed on a read", async () => {
    answer = () => Response.json({ code: "entitlement_lapsed" }, { status: 402 });
    const r = await eris(["triggers", "list"]);
    expect(r.code).toBe(3);
    expect(r.err).toContain("slug: demeter-entitlement-lapsed");
    expect(r.err).toContain("never enabled");
    expect(r.err).toContain("lapsed");
  });

  // admits: boundary-io: a 2xx body that is not the contract (a proxy page, a drifted route) must not read as success
  test("an undecodable 200 exits 3 as demeter-contract-mismatch without echoing the body", async () => {
    answer = () => Response.json({ token: PASSWORD, expires_at: 5 });
    for (const argv of [["runs"], ["attach", RUN]]) {
      const opencode = fakeOpencode();
      const r = await eris(argv, "text", opencode.launcher);
      expect({ code: r.code, out: r.out, launched: opencode.specs.length }).toEqual({ code: 3, out: "", launched: 0 });
      expect(r.err).toContain("slug: demeter-contract-mismatch");
      expect(r.err).not.toContain(PASSWORD);
    }
  });

  // admits: boundary-io: a followed 307 would re-send the login bearer to whatever origin the reply names
  test("a redirect is not followed", async () => {
    answer = (req) => (req.path.endsWith("/elsewhere") ? Response.json(run) : new Response(null, { status: 307, headers: { location: `${base}/elsewhere` } }));
    expect((await eris(["cancel", RUN])).code).toBe(3);
    expect(seen.map((s) => s.path)).toEqual([`/v1/demeter/runs/${RUN}/cancel`]);
  });

  const USAGE: string[][] = [
    ["cancel", "../templates"],
    ["attach", "run_1"],
    ["run", "--repo", "acme/app"],
    ["run", "--repo", "acme", "--prompt", "p"],
    ["run", "--repo", "acme/app", "--prompt", "p", "--budget-usd", "101"],
    ["run", "--repo", "acme/app", "--prompt", "p", "--budget-usd", "0"],
    ["runs", "--limit", "51"],
    ["runs", "--status", "done"],
    ["triggers", "delete", TRIGGER],
    ["triggers", "create", "--name", "n", "--repo", "acme/app", "--preset", "nope"],
    ["connect-github", "unbind"],
    ["connect-github", "repos"],
    ["connect-github", "exchange", "--code", "c", "--state", "s"],
    ["templates", "warm"],
    ["triggers", "create", "--name", "n", "--repo", "acme/app", "--preset", "yak-backlog-pickup", "--team", "ABC", "--subject", "s".repeat(256)],
    ["triggers", "create", "--name", "n", "--repo", "acme/app", "--preset", "yak-backlog-pickup", "--team", "ABC", ...Array.from({ length: 9 }, () => ["--action", "a"]).flat()],
    ["run", "--repo", "acme/app", "--prompt", "\u6f22".repeat(30_000)],
    ["templates", "nope"],
  ];
  // admits: boundary-io: a bad argument must exit 2 having sent nothing; a run id is interpolated into the URL path
  test.each(USAGE)("%j is refused with nothing sent", async (...argv) => {
    const r = await eris(argv);
    expect({ code: r.code, out: argv[1] === "nope" ? "" : r.out, sent: seen.length }).toEqual({ code: 2, out: "", sent: 0 });
  });
});

describe("eris demeter attach", () => {
  // admits: boundary-io: the process boundary that carries a credential: argv, the redacted password, and the child's exit status
  test("launches opencode on the run's server with no directory operand and never prints the password", async () => {
    const opencode = fakeOpencode(42);
    const r = await eris(["attach", RUN], "text", opencode.launcher);
    expect(r.code).toBe(42);
    expect(seen.map((s) => [s.method, s.path])).toEqual([["POST", `/v1/demeter/runs/${RUN}/attach`]]);
    expect(opencode.specs.map((s) => s.argv)).toEqual([["opencode", "--server", `${base}/v1/demeter/runs/${RUN}/opencode`]]);
    expect(Redacted.value(opencode.specs[0]!.password)).toBe(PASSWORD);
    expect(`${r.out}${r.err}${JSON.stringify(opencode.specs)}`).not.toContain(PASSWORD);
  });

  // admits: algorithmic: a missing binary must be found before a password is minted, and a spawn failure must not read as success
  test("a missing opencode mints nothing, and a launch that never starts exits 3", async () => {
    const absent = await eris(["attach", RUN], "text", fakeOpencode(0, false).launcher);
    expect({ code: absent.code, sent: seen.length }).toEqual({ code: 3, sent: 0 });
    expect(absent.err).toContain("slug: demeter-opencode-missing");
    const dead = await eris(["attach", RUN], "text", fakeOpencode(null).launcher);
    expect(dead.code).toBe(3);
    expect(dead.err).toContain("slug: demeter-opencode-missing");
  });

  // admits: integration: only the built program with a real child shows the live launcher's argv, cwd, env and exit status
  test("through ./eris, a PATH opencode gets the password in its env and an empty directory that is removed after", async () => {
    const sb = sandbox();
    try {
      const probe = join(sb.dir, "probe");
      sb.fake("opencode", `{ printf '%s\\n' "$OPENCODE_PASSWORD\${ERIS_YAKS_TOKEN:-}"; pwd -P; ls -A | wc -l | tr -d ' '; } > ${JSON.stringify(probe)}\nexit 7`);
      const r = await sb.run(["demeter", "attach", RUN], { env: { ERIS_YAKS_TOKEN: "sib_test", ERIS_YAKS_URL: base } });
      expect(r.status).toBe(7);
      const [password, cwd, entries] = readFileSync(probe, "utf8").trim().split("\n");
      expect({ password, entries }).toEqual({ password: PASSWORD, entries: "0" });
      expect(cwd).toContain("eris-demeter-attach-");
      expect(existsSync(cwd!)).toBe(false);
      expect(sb.argv("opencode")).toBe(`--server ${base}/v1/demeter/runs/${RUN}/opencode\n`);
      expectStdoutEmpty(r);
      expect(r.stderr).not.toContain(PASSWORD);
      expect(readdirSync(sb.tmp).filter((n) => n.startsWith("eris-demeter-attach-"))).toEqual([]);
    } finally {
      sb.cleanup();
    }
  });
});
