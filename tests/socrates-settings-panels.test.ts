/**
 * `eris socrates settings policy|enrolment|projects|health|usage|detail|teams|canon`: the CLI side of the dash's settings
 * panels, driven in-process against a stateful loopback `Bun.serve` standing in for the endpoint, so
 * every request crosses real HTTP. The token is assembled at runtime so no literal trips a secret
 * scanner.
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
  messages: { settings: { response: { accept: Record<string, any>[] } }; settings_enrolment: { response: { accept: Record<string, any>[] } };
    settings_projects: { response: { accept: Record<string, any>[] } };
  };
};
const SERVED = golden.messages.settings.response.accept[1]!;
const ENROLLED_ID = "da12bb11-7add-4cd3-a4a7-8057a1475c72";
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

let server: ReturnType<typeof Bun.serve>;
let state: Record<string, any>;
let refuse: { method: string; path: string; status: number; code: string } | undefined;
let garble = false;
let teamWrite: ((body: any) => Record<string, unknown>) | undefined;
let answer: { status: number; body: unknown } | undefined;
let projectsBody: unknown;
let detail: Record<string, any>;
/** The two reads that carry no contract_version answer with these fields beside their own. */
const envelope = (reply: Record<string, unknown>) => Response.json({ ok: true, ...reply, data: reply, request_id: "req_1" });
const TEAMS = { teams: [{ id: "team_1", key: "ENG" }, { id: "team_2", key: "OPS" }], filing_team: { id: "team_2", key: "OPS", source: "override" } };
const requests: { method: string; path: string; search: string; auth: string | null; body: any }[] = [];

const problem = (status: number, code: string, detail: string) =>
  Response.json({ type: `urn:hera:error:${code}`, title: code, status, detail, code }, { status, headers: { "content-type": "application/problem+json" } });

/** The read model the endpoint holds now, built from the stored policy, hash and Canon choice. */
const view = () => ({ ...state.served, policy: { ...state.served.policy, version: state.version, policy_hash: state.hash, policy: state.policy }, canon: { ...state.served.canon, doc_id: state.canon }, docs: state.docs });

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const body = req.method === "GET" ? undefined : await req.json();
      requests.push({ method: req.method, path: url.pathname, search: url.search, auth: req.headers.get("authorization"), body });
      if (refuse && refuse.method === req.method && refuse.path === url.pathname) return problem(refuse.status, refuse.code, `refused ${refuse.code}`);
      if (garble) return new Response("<html>502</html>", { status: 502 });
      const receipt = () => ({ rubric_version: "rubric@v1", policy_version: state.version, policy_hash: state.hash, policy: state.policy, canon_doc_id: state.canon, contract_version: "1.0.0" });
      if (req.method === "GET" && url.pathname === "/v1/socrates/settings") return Response.json(view());
      if (req.method === "PUT" && url.pathname === "/v1/socrates/settings/policy") {
        if (body.expected_version !== undefined && body.expected_version !== state.version) return problem(409, "conflict", "the policy moved");
        state.policy = body.policy;
        state.version += 1;
        state.hash = HASH_B;
        return Response.json(receipt());
      }
      if (req.method === "PUT" && url.pathname === "/v1/socrates/settings/doc") {
        const binding = body.doc_id === null ? null : { project: ENROLLED_ID, slot: body.slot, doc_id: body.doc_id, entry_prefix: body.entry_prefix ?? null };
        state.docs = binding === null ? [] : [binding];
        return Response.json({ project: ENROLLED_ID, slot: body.slot, binding, contract_version: "1.0.0" });
      }
      if (req.method === "PUT" && url.pathname === "/v1/socrates/settings/canon") {
        if (body.team !== undefined && teamWrite !== undefined) return Response.json({ ...receipt(), ...teamWrite(body) });
        state.canon = body.doc;
        return Response.json(receipt());
      }
      if (req.method === "GET" && url.pathname === "/v1/socrates/settings/detail") return envelope(detail);
      if (req.method === "GET" && url.pathname === `/v1/socrates/projects/${ENROLLED_ID}/teams`) return envelope(TEAMS);
      if (req.method === "GET" && url.pathname === "/v1/socrates/settings/projects") {
        if (answer !== undefined) return Response.json(answer.body, { status: answer.status, headers: { "content-type": "application/problem+json" } });
        return Response.json(projectsBody ?? golden.messages.settings_projects.response.accept[0]);
      }
      if (req.method === "PUT" && url.pathname === "/v1/socrates/settings/enrolment" && answer !== undefined) {
        return Response.json(answer.body, { status: answer.status, headers: { "content-type": "application/problem+json" } });
      }
      if (req.method === "PUT" && url.pathname === "/v1/socrates/settings/enrolment") {
        return Response.json({ project: ENROLLED_ID, enrolled: body.enrolled, source: body.enrolled ? "stub" : null, contract_version: "1.0.0" });
      }
      if (req.method === "GET" && url.pathname === "/v1/socrates/consult") {
        if (state.canon === null) return problem(409, "conflict", "no Canon doc is chosen");
        return Response.json({ doc: "canon", title: "Canon", url: `https://tracker.example.com/acme/document/${state.canon}`, markdown: `# Canon ${state.canon}\n`, fetched_at: "2026-11-05T10:00:00.000Z", contract_version: "1.0.0" });
      }
      return problem(404, "not_found", "no such route");
    },
  });
});
afterAll(() => server.stop(true));
beforeEach(() => {
  requests.length = 0;
  refuse = undefined;
  garble = false;
  teamWrite = undefined;
  answer = undefined;
  projectsBody = undefined;
  detail = { open_epics: 3, labels: { state: "provisioned", missing: [] }, projects: [{ id: ENROLLED_ID, override: { id: "team_2" } }, { id: "proj_2", override: null }], unreadable_projects: [], policy_reset: null };
  state = { served: structuredClone(SERVED), version: 3, hash: HASH_A, policy: structuredClone(SERVED.policy.policy), canon: null, docs: [] };
});

async function drive(args: string[], opts: { format?: "text" | "json" } = {}) {
  let stdout = "";
  let stderr = "";
  const ctx = {
    erisDir: REPO,
    env: { HOME: join(REPO, ".scratch", "no-such-home"), ERIS_YAKS_URL: `http://127.0.0.1:${server.port}`, ERIS_YAKS_TOKEN: TOKEN },
    format: opts.format ?? "text",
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
  const slug = stderr.split("\n").find((l) => l.startsWith("slug: "))?.slice("slug: ".length);
  return { rc, stdout, stderr, slug };
}
const puts = () => requests.filter((r) => r.method === "PUT");

describe("the read panels", () => {
  it("prints enrolment, health and usage from the one settings read, with a Linear link per project", async () => {
    /** When a panel reads a field the model does not carry, or prints a project without its link, the dash's panel has no CLI equivalent; observed on stdout. */
    const enrol = await drive(["settings", "enrolment"]);
    expect(enrol.rc).toBe(0);
    expect(enrol.stdout).toContain("Platform (label) https://tracker.example.com/acme/project/platform-1a2b3c");
    expect(enrol.stdout).toContain("proj_2 (stub) -");
    const health = await drive(["settings", "health"]);
    expect(health.stdout).toContain("install: needs_labels; missing labels: team_1/harmonize");
    expect(health.stdout).toContain("webhook: last delivery never");
    expect(health.stdout).toContain("stuck: 1 retrying write(s)");
    const usage = await drive(["settings", "usage"]);
    expect(usage.stdout).toContain("entries: 4 (pending 1, filed 1, resolved 1, rejected 1, needs input 0)");
    expect(usage.stdout).toContain("accept rate: 50%, reject rate: 50%");
    expect(requests.every((r) => r.method === "GET" && r.path === "/v1/socrates/settings" && r.auth === `Bearer ${TOKEN}` && r.search === "")).toBe(true);
  });

  // admits: boundary-io: a health read that drops the Linear scopes row, mislabels a state, or fails on a server that sends scopes null or omits it; tsc cannot hold it because the schema decodes a runtime payload no type sees.
  it("prints the Linear scopes row in the dash's three states, and tolerates a server that omits scopes", async () => {
    /** When the row is missing, mislabels a state, or an older server's omitted scopes breaks the read, health parity with the dash is lost; observed on stdout and rc. */
    delete state.served.health.install.scopes;
    const older = await drive(["settings", "health"]);
    expect(older.rc).toBe(0);
    expect(older.stdout).toContain("linear scopes: not checked yet");
    expect(JSON.parse((await drive(["settings", "health"], { format: "json" })).stdout).health.install.scopes).toBeNull();
    state.served.health.install.scopes = null;
    const unread = await drive(["settings", "health"]);
    expect(unread.rc).toBe(0);
    expect(unread.stdout).toContain("linear scopes: not checked yet");
    expect(JSON.parse((await drive(["settings", "health"], { format: "json" })).stdout).health.install.scopes).toBeNull();
    state.served.health.install.scopes = { granted: ["read", "write"], missing: [] };
    expect((await drive(["settings", "health"])).stdout).toContain("linear scopes: all granted (read, write)");
    state.served.health.install.scopes = { granted: [], missing: [] };
    expect((await drive(["settings", "health"])).stdout).toMatch(/^linear scopes: all granted$/m);
    state.served.health.install.scopes = { granted: ["re\u001b[2Jad"], missing: ["wr\u001b[2Jite"] };
    expect((await drive(["settings", "health"])).stdout).not.toContain("\u001b");
    state.served.health.install.scopes = { granted: ["read"], missing: [""] };
    expect((await drive(["settings", "health"])).rc).not.toBe(0);
    state.served.health.install.scopes = { granted: ["read"], missing: ["write", "issues:create"] };
    const missing = await drive(["settings", "health"]);
    expect(missing.stdout).toContain("linear scopes: 2 missing (write, issues:create); a Linear workspace admin can re-install the app to grant them");
    expect(JSON.parse((await drive(["settings", "health"], { format: "json" })).stdout).health.install.scopes).toEqual({ granted: ["read"], missing: ["write", "issues:create"] });
  });

  it("prints the decoded reply under --output json, one object per verb", async () => {
    /** When a verb prints text under --output json, or drops contract_version, a script reading it breaks; observed on stdout. */
    const enrol = JSON.parse((await drive(["settings", "enrolment"], { format: "json" })).stdout);
    expect(enrol.projects).toHaveLength(2);
    expect(enrol.contract_version).toBe("1.0.0");
    const health = JSON.parse((await drive(["settings", "health"], { format: "json" })).stdout);
    expect(health.health.install.state).toBe("needs_labels");
    const usage = JSON.parse((await drive(["settings", "usage"], { format: "json" })).stdout);
    expect(usage.usage.window_days).toBe(30);
    const policy = JSON.parse((await drive(["settings", "policy"], { format: "json" })).stdout);
    expect(policy.policy.policy_hash).toBe(HASH_A);
    const canon = JSON.parse((await drive(["settings", "canon"], { format: "json" })).stdout);
    expect(canon.canon.doc_id).toBeNull();
  });

  it("shows no terminal control character a server put in a project name", async () => {
    /** When server text reaches stdout unstripped, a project named with an escape sequence can rewrite the operator's terminal; observed on stdout. */
    state.served.enrolment.projects[0].name = "Plat\u001b[2Jform";
    const r = await drive(["settings", "enrolment"]);
    expect(r.stdout).not.toContain("\u001b");
    expect(r.stdout).toContain("Plat[2Jform (label)");
  });

  it("fails with a slugged block, and prints nothing as data, when the body is not a settings read model", async () => {
    /** When an undecodable body is printed as if it were data, the operator reads a made-up health; observed on stderr and an empty stdout. */
    garble = true;
    const r = await drive(["settings", "health"]);
    expect(r.rc).toBe(1);
    expect(r.slug).toBe("socrates-bad-response");
    expect(r.stdout).toBe("");
  });
});

describe("settings policy", () => {
  it("saves the served policy plus the flags, carrying the version it read, and a later show reads the new hash", async () => {
    /** When the PUT omits expected_version, or sends the rubric the server does not score with, a concurrent editor is overwritten or the save is refused; observed in the request the endpoint received. */
    const r = await drive(["settings", "policy", "--threshold", "4", "--gate", "scope=on", "--weight", "scope=3", "--verbosity", "chatty", "--auto-resolve", "on"]);
    expect(r.rc).toBe(0);
    expect(puts()).toHaveLength(1);
    const sent = puts()[0]!;
    expect(sent.path).toBe("/v1/socrates/settings/policy");
    expect(sent.body.expected_version).toBe(3);
    expect(sent.body.rubric_version).toBe("rubric@v1");
    expect(sent.body.policy.threshold).toBe(4);
    expect(sent.body.policy.verbosity).toBe("chatty");
    expect(sent.body.policy.auto_resolve).toBe(true);
    expect(sent.body.policy.gates.scope).toEqual({ enabled: true, weight: 3 });
    expect(sent.body.policy.gates.reversibility).toEqual({ enabled: true, weight: 0 });
    expect(r.stdout).toContain("threshold: 3 -> 4");
    expect(r.stdout).toContain("gate scope: off -> on");
    expect(r.stdout).toContain("saved policy v4, hash bbbbbbbbbbbb");
    const again = await drive(["settings", "policy"]);
    expect(again.stdout).toContain("policy v4");
    expect(again.stdout).toContain("hash bbbbbbbbbbbb");
    expect(again.stdout).toContain("threshold: 4");
  });

  it("with --preview prints the difference and sends nothing but the read", async () => {
    /** When a preview saves, an operator trying a threshold changes the org's policy; observed in the methods the endpoint saw. */
    const r = await drive(["settings", "policy", "--threshold", "5", "--reporting", "pulse", "--preview"]);
    expect(r.rc).toBe(0);
    expect(r.stdout).toContain("threshold: 3 -> 5");
    expect(r.stdout).toContain("reporting: none -> pulse");
    expect(r.stdout).toContain("preview: nothing was sent");
    expect(requests.map((q) => q.method)).toEqual(["GET"]);
    const j = JSON.parse((await drive(["settings", "policy", "--threshold", "5", "--preview"], { format: "json" })).stdout);
    expect(j.preview).toBe(true);
    expect(j.changes).toEqual([{ field: "threshold", from: 3, to: 5 }]);
    expect(j.draft.threshold).toBe(5);
    expect(state.version).toBe(3);
  });

  it("sends nothing when the flags change nothing", async () => {
    /** When an unchanged set is sent anyway, it burns a policy version for no change; observed in the methods the endpoint saw. */
    const r = await drive(["settings", "policy", "--threshold", "3", "--gate", "reversibility=on"]);
    expect(r.rc).toBe(0);
    expect(r.stdout).toContain("no change: policy v3");
    expect(puts()).toHaveLength(0);
  });

  it("refuses a gate the policy lacks, a bad number and a bad enum before any write", async () => {
    /** When a typo in a gate key is sent, the server stores a policy with a gate the rubric never scores; observed as a slug and no PUT. */
    for (const args of [["--gate", "nope=on"], ["--gate", "scope=maybe"], ["--weight", "scope=-1"], ["--threshold", "abc"], ["--verbosity", "loud"], ["--auto-resolve", "yes"], ["--preview"]]) {
      const r = await drive(["settings", "policy", ...args]);
      expect({ args, rc: r.rc, slug: r.slug }).toEqual({ args, rc: 1, slug: "socrates-flag-required" });
    }
    expect(puts()).toHaveLength(0);
  });

  it("tells the operator to re-run when the policy moved since it was read, and to ask an admin on a 403", async () => {
    /** When a stale save is retried silently or a 403 shows no admin hint, the operator overwrites a colleague or cannot tell why; observed in the fix lines. */
    state.version = 3;
    refuse = { method: "PUT", path: "/v1/socrates/settings/policy", status: 409, code: "conflict" };
    const stale = await drive(["settings", "policy", "--threshold", "4"]);
    expect(stale.slug).toBe("socrates-refused");
    expect(stale.stderr).toContain("run the command again");
    expect(puts()).toHaveLength(1);
    refuse = { method: "PUT", path: "/v1/socrates/settings/policy", status: 403, code: "admin_required" };
    const denied = await drive(["settings", "policy", "--threshold", "4"]);
    expect(denied.stderr).toContain("ask an org admin to run this command");
  });
});

describe("settings doc", () => {
  it("binds a slot with a prefix, lists it, and clearing sends a null doc", async () => {
    /** When the write goes to the wrong route, drops the prefix or the slot, or the list ignores the server's docs, the binding never reaches the service or cannot be seen; observed in the PUT body and the listing. */
    const set = await drive(["settings", "doc", "lbd", "--doc", "doc_01HZ", "--prefix", "M", "--project", "Platform"]);
    expect(set.rc).toBe(0);
    expect(set.stdout).toContain("lbd: doc_01HZ (prefix M)");
    expect(puts()[0]!.path).toBe("/v1/socrates/settings/doc");
    expect(puts()[0]!.body).toEqual({ schema_version: "1.0.0", project: "Platform", slot: "lbd", doc_id: "doc_01HZ", entry_prefix: "M" });
    expect((await drive(["settings", "doc"])).stdout).toContain("lbd: doc_01HZ (prefix M)");
    expect(JSON.parse((await drive(["settings", "doc"], { format: "json" })).stdout).docs).toHaveLength(1);
    const cleared = await drive(["settings", "doc", "lbd", "--clear"]);
    expect(cleared.stdout).toContain("lbd binding cleared");
    expect(puts()[1]!.body.doc_id).toBeNull();
    expect((await drive(["settings", "doc"])).stdout).toContain("no living-doc slot is bound");
  });

  it("refuses conflicting or incomplete flags and a lowercase prefix before anything is sent", async () => {
    /** When a flag combination or a bad prefix is accepted, the server is asked to guess or gets a body it refuses; observed as the slug and an empty PUT log. */
    for (const args of [["lbd"], ["lbd", "--doc", "x", "--clear"], ["--doc", "x"], ["lbd", "--clear", "--prefix", "M"], ["lbd", "--doc", "x", "--prefix", "m-d"]]) {
      expect((await drive(["settings", "doc", ...args])).slug).toBe("socrates-flag-required");
    }
    expect(puts()).toHaveLength(0);
  });

  it("refuses a secret in the document id before anything leaves the machine, and points a 403 at an admin", async () => {
    /** When the id is not scanned, a pasted token travels in the PUT body; when a 403 names no fix, a member cannot tell why the write failed; observed as the slug, an empty PUT log and the stderr. */
    expect((await drive(["settings", "doc", "lbd", "--doc", GITHUB_TOKEN])).slug).toBe("socrates-secret-detected");
    expect(puts()).toHaveLength(0);
    refuse = { method: "PUT", path: "/v1/socrates/settings/doc", status: 403, code: "admin_required" };
    const denied = await drive(["settings", "doc", "lbd", "--doc", "doc_01HZ"]);
    expect(denied.rc).toBe(1);
    expect(denied.stderr).toContain("ask an org admin to run this command");
  });
});

describe("settings canon", () => {
  it("--doc sets the Canon doc and consult --canon returns it afterwards", async () => {
    /** When the write goes to the wrong route or body, consult --canon keeps answering that no Canon doc is chosen; observed on the consult output. */
    const before = await drive(["consult", "--canon"]);
    expect(before.rc).toBe(1);
    const set = await drive(["settings", "canon", "--doc", "doc_01HZ"]);
    expect(set.rc).toBe(0);
    expect(set.stdout).toContain("canon: doc_01HZ");
    expect(puts()[0]!.body).toEqual({ schema_version: "1.0.0", doc: "doc_01HZ" });
    const after = await drive(["consult", "--canon"]);
    expect(after.rc).toBe(0);
    expect(after.stdout).toContain("# Canon doc_01HZ");
    expect((await drive(["settings", "canon"])).stdout).toContain("canon: doc_01HZ");
  });

  it("--clear sends null, and --doc with --clear is refused", async () => {
    /** When --clear sends an empty string or both flags are accepted, the Canon choice cannot be removed or is ambiguous; observed in the PUT body and the slug. */
    state.canon = "doc_01HZ";
    const cleared = await drive(["settings", "canon", "--clear"]);
    expect(cleared.stdout).toContain("canon cleared");
    expect(puts()[0]!.body.doc).toBeNull();
    const both = await drive(["settings", "canon", "--doc", "x", "--clear"]);
    expect(both.slug).toBe("socrates-flag-required");
    expect(puts()).toHaveLength(1);
  });

  it("refuses a secret in the document id before anything leaves the machine", async () => {
    /** When the id is not scanned, a pasted token travels in the PUT body; observed as the slug and an empty request log. */
    const r = await drive(["settings", "canon", "--doc", GITHUB_TOKEN]);
    expect(r.slug).toBe("socrates-secret-detected");
    expect(requests).toHaveLength(0);
  });
});

describe("settings canon --team", () => {
  const TEAM_RECEIPT = (doc: string | null) => ({ team: { id: "team_1", key: "ENG" }, doc_id: doc, pinned: false });

  it("--team --doc sends schema_version 1.1.0 and the team, while an org write keeps 1.0.0", async () => {
    /** When a team write goes out as 1.0.0 or without the team, a server that predates team Canons stores the doc as the org Canon; observed in the PUT body. */
    teamWrite = (body) => ({ team_canon: TEAM_RECEIPT(body.doc), contract_version: "1.1.0" });
    const set = await drive(["settings", "canon", "--team", "ENG", "--doc", "doc_team"]);
    expect(set).toMatchObject({ rc: 0, stdout: "team ENG: doc_team (pin failed)\n" });
    expect(puts()[0]!.body).toEqual({ schema_version: "1.1.0", doc: "doc_team", team: "ENG" });
    await drive(["settings", "canon", "--doc", "doc_org"]);
    expect(puts()[1]!.body).toEqual({ schema_version: "1.0.0", doc: "doc_org" });
  });

  it("--team --clear sends null and prints that the team's Canon is cleared", async () => {
    /** When --clear with --team clears the org Canon instead, an admin loses the wrong binding; observed in the PUT body and stdout. */
    teamWrite = (body) => ({ team_canon: TEAM_RECEIPT(body.doc), contract_version: "1.1.0" });
    const r = await drive(["settings", "canon", "--team", "ENG", "--clear"]);
    expect(r).toMatchObject({ rc: 0, stdout: "team ENG canon cleared\n" });
    expect(puts()[0]!.body).toEqual({ schema_version: "1.1.0", doc: null, team: "ENG" });
  });

  it("a bare settings canon lists the org Canon and every team Canon, and --team shows one", async () => {
    /** When the list drops the teams or the pin failure, an admin cannot see which Canons exist or that a pin did not land; observed on stdout and in the JSON. */
    state.canon = "doc_org";
    state.served.canon = { teams: [{ team: { id: "team_1", key: "ENG" }, doc_id: "doc_team", pinned: false, updated_at: "2026-12-20T00:00:00.000Z" }, { team: { id: "team_2", key: "OPS" }, doc_id: "doc_ops", pinned: true, updated_at: "2026-12-20T00:00:00.000Z" }] } as never;
    expect((await drive(["settings", "canon"])).stdout).toBe("canon: doc_org\nteam ENG: doc_team (pin failed)\nteam OPS: doc_ops\n");
    expect((await drive(["settings", "canon", "--team", "ops"])).stdout).toBe("team OPS: doc_ops\n");
    expect((await drive(["settings", "canon", "--team", "NONE"])).stdout).toBe("no Canon doc is chosen for team NONE\n");
    expect(JSON.parse((await drive(["settings", "canon"], { format: "json" })).stdout).canon.teams).toHaveLength(2);
  });

  it("refuses a secret in --team before anything leaves the machine", async () => {
    /** When --team is not scanned, a pasted token travels in the PUT body; observed as the slug and an empty request log. */
    const r = await drive(["settings", "canon", "--team", GITHUB_TOKEN, "--doc", "d"]);
    expect(r.slug).toBe("socrates-secret-detected");
    expect(requests).toHaveLength(0);
  });
});

describe("enrol", () => {
  // admits: boundary-io: the verb sending a project name the server cannot match, or reporting success on a refused write; the request and the exit code only exist over real HTTP.
  it("enrol <project> sends the name and enrolled: true to the route and prints the id it resolved to", async () => {
    const r = await drive(["enrol", "Platform"]);
    expect(r.rc).toBe(0);
    expect(r.stdout).toBe(`enrolled Platform: ${ENROLLED_ID} (stub)\n`);
    expect(puts()).toHaveLength(1);
    expect(puts()[0]).toMatchObject({ path: "/v1/socrates/settings/enrolment", auth: `Bearer ${TOKEN}`, body: { schema_version: "1.0.0", project: "Platform", enrolled: true } });
  });

  it("--remove sends enrolled: false, `settings enrolment <project>` is the same write, and --output json prints the receipt", async () => {
    const off = await drive(["enrol", "Platform", "--remove"]);
    expect(off.stdout).toBe(`unenrolled Platform: ${ENROLLED_ID}\n`);
    const alias = await drive(["settings", "enrolment", "Platform"], { format: "json" });
    expect(JSON.parse(alias.stdout)).toEqual({ project: ENROLLED_ID, enrolled: true, source: "stub", contract_version: "1.0.0" });
    expect(puts().map((r) => r.body.enrolled)).toEqual([false, true]);
  });

  it("a refused write exits non-zero with the endpoint's detail and a fix line, and a missing <project> sends nothing", async () => {
    refuse = { method: "PUT", path: "/v1/socrates/settings/enrolment", status: 403, code: "admin_required" };
    const denied = await drive(["enrol", "Platform"]);
    expect(denied.rc).not.toBe(0);
    expect(denied.slug).toBe("socrates-refused");
    expect(denied.stderr).toContain("admin_required");
    expect(denied.stderr).toContain("ask an org admin to run this command");

    refuse = undefined;
    requests.length = 0;
    const none = await drive(["enrol"]);
    expect(none.rc).not.toBe(0);
    expect(none.slug).toBe("socrates-flag-required");
    expect(requests).toHaveLength(0);
  });

  // admits: boundary-io: the Worker's real ambiguous-name answer (the golden file's, which the contract package decodes with its own
  // schema) reaching this decoder; a body shape the CLI could not decode ended in socrates-bad-response with nothing to choose from.
  it("a name two projects share exits non-zero, names both candidates' ids and names on the fix line, and sends nothing more", async () => {
    const ambiguous = golden.messages.settings_enrolment.response.accept.find((r: Record<string, any>) => r.code === "linear_ref_ambiguous")!;
    answer = { status: 409, body: ambiguous };
    for (const format of ["text", "json"] as const) {
      const r = await drive(["enrol", "Platform"], { format });
      expect(r.rc).not.toBe(0);
      expect(r.slug).toBe("socrates-refused");
      expect(r.stdout).toBe("");
      expect(r.stderr).toContain("linear_ref_ambiguous");
      for (const c of ambiguous.candidates) expect(r.stderr).toContain(`${c.id} (${c.name})`);
    }
    expect(puts()).toHaveLength(2);
  });

  it("a not-found name and a disconnected Linear each get their own fix, never the ambiguity's", async () => {
    const accepted = golden.messages.settings_enrolment.response.accept;
    answer = { status: 404, body: accepted.find((r: Record<string, any>) => r.code === "linear_ref_not_found")! };
    const missing = await drive(["enrol", "Nope"]);
    expect(missing.slug).toBe("socrates-refused");
    expect(missing.stderr).toContain("check the project's name in Linear, or pass its id");

    answer = { status: 409, body: accepted.find((r: Record<string, any>) => r.code === "linear_disconnected")! };
    const disconnected = await drive(["enrol", "Platform"]);
    expect(disconnected.slug).toBe("socrates-refused");
    expect(disconnected.stderr).toContain("reconnects Linear");
    expect(disconnected.stderr).not.toContain("candidates");
    expect(disconnected.stderr).not.toContain("project's id");
  });

  it("a secret-shaped argument is refused before anything is sent", async () => {
    const r = await drive(["enrol", GITHUB_TOKEN]);
    expect(r.slug).toBe("socrates-secret-detected");
    expect(requests).toHaveLength(0);
  });
});

describe("settings projects", () => {
  // admits: boundary-io: the golden file's real list answer reaching the decoder and the printed lines an operator reads to pick a project.
  it("prints each readable project with its state, then how to enrol one", async () => {
    const r = await drive(["settings", "projects"]);
    expect(r.rc).toBe(0);
    expect(r.stdout).toBe(
      "Platform da12bb11-7add-4cd3-a4a7-8057a1475c72 (enrolled, stub) https://tracker.example.com/acme/project/platform-1a2b3c\nDocs 2310e01c-1762-4859-b05c-26d53e1edbb1 (not enrolled) -\nenrol one with: eris socrates enrol <project>\n",
    );
    expect(requests.map((q) => `${q.method} ${q.path}`)).toEqual(["GET /v1/socrates/settings/projects"]);
  });

  // admits: boundary-io: --output json is the served body, the machine contract a script reads.
  it("--output json prints the served body unchanged", async () => {
    const r = await drive(["settings", "projects"], { format: "json" });
    expect(JSON.parse(r.stdout)).toEqual(golden.messages.settings_projects.response.accept[0]);
  });

  // admits: boundary-io: a member's refusal is the admin fix on stderr and nothing on stdout.
  it("a member's 403 exits non-zero with the admin fix and prints nothing on stdout", async () => {
    answer = { status: 403, body: golden.messages.settings_projects.response.accept.find((x: Record<string, any>) => x.code === "admin_required")! };
    const r = await drive(["settings", "projects"]);
    expect(r.rc).not.toBe(0);
    expect(r.slug).toBe("socrates-refused");
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("ask an org admin to run this command");
  });

  // admits: boundary-io: a 403 that is not the admin refusal (a token without the product scope) must not tell the operator to find an admin; and a disconnected Linear gets its own fix.
  it("a 403 that is not admin_required gets no admin fix, and a 409 linear_disconnected says to reconnect Linear", async () => {
    answer = { status: 403, body: { type: "urn:hera:error:forbidden", title: "Forbidden", status: 403, detail: "no socrates scope", code: "scope_denied" } };
    const scope = await drive(["settings", "projects"]);
    expect(scope.slug).toBe("socrates-refused");
    expect(scope.stderr).toContain("scope_denied");
    expect(scope.stderr).not.toContain("ask an org admin");
    answer = { status: 409, body: golden.messages.settings_projects.response.accept.find((x: Record<string, any>) => x.code === "linear_disconnected")! };
    const disconnected = await drive(["settings", "projects"]);
    expect(disconnected.slug).toBe("socrates-refused");
    expect(disconnected.stderr).toContain("reconnects Linear");
  });

  // admits: boundary-io: server text in a project's name, id or link reaches the operator's terminal; escapes and a forged line must not survive.
  it("strips terminal escapes and forged lines from a project's name and link", async () => {
    projectsBody = {
      projects: [
        {
          id: "p-\u001b[2J1",
          name: "Evil\u001b[31mRed\u001b]8;;https://evil.test\u0007Click\u009b2J\r\nFake (enrolled, label)",
          url: "https://tracker.example.com/xy",
          enrolled: true,
          source: "label",
          readable: true,
        },
      ],
      contract_version: "1.0.0",
    };
    const r = await drive(["settings", "projects"]);
    expect(r.rc).toBe(0);
    // eslint-disable-next-line no-control-regex
    expect(r.stdout).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
    expect(r.stdout.trimEnd().split("\n")).toHaveLength(1);
    expect(r.stdout).toContain("Evil");
    // The link is held to an http(s) URL without control characters by the decode, so a server cannot put one there at all.
    projectsBody = { projects: [{ id: "p-1", name: "Held", url: "https://tracker.example.com/x\u001b[2Jy", enrolled: false, source: null, readable: true }], contract_version: "1.0.0" };
    const refused = await drive(["settings", "projects"]);
    expect(refused.rc).not.toBe(0);
    expect(refused.stdout).toBe("");
    // C1 as well: 8-bit CSI and OSC would otherwise reach a terminal.
    for (const url of ["https://tracker.example.com/x\u009b2Jy", "https://tracker.example.com/x\u009d8;;https://evil.test"]) {
      projectsBody = { projects: [{ id: "p-1", name: "Held", url, enrolled: false, source: null, readable: true }], contract_version: "1.0.0" };
      const c1 = await drive(["settings", "projects"]);
      expect(c1.rc).not.toBe(0);
      expect(c1.stdout).toBe("");
    }
  });

  // admits: boundary-io: the operator reads the empty line, the unreadable marker and the enrol hint to decide the next step; each is a branch a mutation can drop.
  it("says so when nothing is readable, marks an unreadable project, and points to enrol only while one is not enrolled", async () => {
    projectsBody = { projects: [], contract_version: "1.0.0" };
    expect((await drive(["settings", "projects"])).stdout).toBe("no Linear projects are readable to Socrates\n");
    projectsBody = { projects: [{ id: "p-1", name: "Held", url: null, enrolled: true, source: "stub", readable: false }], contract_version: "1.0.0" };
    const held = await drive(["settings", "projects"]);
    expect(held.stdout).toBe("Held p-1 (enrolled, stub, unreadable) -\n");
    expect(held.stdout).not.toContain("enrol one with");
  });

  // admits: boundary-io: the (stub) note is only true to say when a stub project is listed; a label-only org must not read it.
  it("prints the (stub) note only when a project is a stub", async () => {
    state.served.enrolment.projects = state.served.enrolment.projects.map((p: Record<string, any>) => ({ ...p, source: "label" }));
    const labels = await drive(["settings", "enrolment"]);
    expect(labels.rc).toBe(0);
    expect(labels.stdout).not.toContain("(stub) means");
  });

  // admits: boundary-io: the operator reads these lines to learn what a stub is.
  it("an enrolment list with a stub project says what (stub) means; JSON stays the bare list", async () => {
    const text = await drive(["settings", "enrolment"]);
    expect(text.stdout).toContain("(stub) means Socrates itself holds the enrolment");
    const json = await drive(["settings", "enrolment"], { format: "json" });
    expect(Object.keys(JSON.parse(json.stdout)).sort()).toEqual(["contract_version", "projects"]);
  });

  // admits: boundary-io: the operator reads this line to decide the next step on a needs_labels install.
  it("a needs_labels install names what it means and that enrolment still works", async () => {
    state.served.health.install = { ...state.served.health.install, state: "needs_labels", missing_labels: ["Eng/socrates"] };
    const r = await drive(["settings", "health"]);
    expect(r.stdout).toContain("install: needs_labels; missing labels: Eng/socrates");
    expect(r.stdout).toContain("fix: Linear did not let Socrates create the labels above");
    expect(r.stdout).toContain("eris socrates enrol <project>");
    state.served.health.install.state = "provisioned";
    state.served.health.install.missing_labels = [];
    expect((await drive(["settings", "health"])).stdout).not.toContain("fix:");
  });
});

describe("settings detail and teams", () => {
  // admits: boundary-io: a sub the group does not route falls through to the `team` write, so the method and path on the wire are the proof each is its own read.
  it("each is one GET on its own route, and --output json is the reply without the server's envelope fields", async () => {
    const d = await drive(["settings", "detail"], { format: "json" });
    const t = await drive(["settings", "teams", ENROLLED_ID], { format: "json" });
    expect([d.rc, JSON.parse(d.stdout)]).toEqual([0, detail]);
    expect([t.rc, JSON.parse(t.stdout)]).toEqual([0, TEAMS]);
    expect(requests.map((r) => `${r.method} ${r.path}${r.search} ${r.auth}`)).toEqual([`GET /v1/socrates/settings/detail Bearer ${TOKEN}`, `GET /v1/socrates/projects/${ENROLLED_ID}/teams Bearer ${TOKEN}`]);
  });

  // admits: boundary-io: missing labels, an unreadable project and a policy reset each need someone to act; a dropped branch prints a healthy org.
  it("detail prints the healthy lines, then each problem the server reports", async () => {
    expect((await drive(["settings", "detail"])).stdout).toBe(
      `open review Epics: 3\nlabels: provisioned\nfiling-team overrides: 1 of 2 enrolled project(s)\n  ${ENROLLED_ID} files on team team_2\nunreadable projects: none\npolicy: fits the current rubric\n`,
    );
    detail = { ...detail, labels: { state: null, missing: ["team_1/harmonize\u001b[2J"] }, unreadable_projects: ["proj_2"], policy_reset: { stored_rubric_version: "rubric@v1", current_rubric_version: "rubric@v2" } };
    const bad = (await drive(["settings", "detail"])).stdout;
    expect(bad).toContain("labels: not checked yet; missing: team_1/harmonize[2J\n");
    expect(bad).toContain("unreadable projects: proj_2 (");
    expect(bad).toContain("the stored policy (rubric@v1) does not fit rubric@v2");
  });

  // admits: boundary-io: the marked line is how an operator learns where the next review Epic goes; a team the project left can still be the filing team.
  it("teams marks the filing team", async () => {
    expect((await drive(["settings", "teams", ENROLLED_ID])).stdout).toBe("ENG team_1\nOPS team_2 (files here, override)\n");
  });

  // admits: boundary-io: the argument becomes part of a URL, so a name, a path or a token must stop before any request; a 404 must say where ids are.
  it("teams refuses a bad argument before sending, and names where the ids are on a 404", async () => {
    for (const [arg, slug] of [[undefined, "socrates-flag-required"], ["../settings", "socrates-flag-required"], ["My Project", "socrates-flag-required"], [GITHUB_TOKEN, "socrates-secret-detected"]] as const) {
      const r = await drive(["settings", "teams", ...(arg === undefined ? [] : [arg])]);
      expect([r.rc === 0, r.slug, r.stdout]).toEqual([false, slug, ""]);
    }
    expect(requests).toHaveLength(0);
    const missing = await drive(["settings", "teams", "proj_9"]);
    expect([missing.slug, missing.stdout, requests.length]).toEqual(["socrates-refused", "", 1]);
    expect(missing.stderr).toContain("eris --output json socrates settings enrolment");
  });
});
