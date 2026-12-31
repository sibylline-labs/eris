/**
 * `eris socrates settings assets` and `eris socrates scope`, driven in-process against a loopback
 * `Bun.serve` that merges an assets write as the endpoint does: a list left out keeps its value.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { join, resolve } from "node:path";
import { runSocrates } from "../plugins/socrates/submit";
import { CliExit } from "../src/cli/ts-verb";

const REPO = resolve(import.meta.dir, "..");
const TOKEN = ["sib", "01HZX3K5Q8W2N4R6T8V0Y2B4D6", "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const GITHUB_TOKEN = ["ghp", "_", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("");
const HASH = `sha256:${"a".repeat(64)}`;
const ROUTE = "/v1/socrates/settings/assets";

let server: ReturnType<typeof Bun.serve>;
let projects: Record<string, any>[];
let refuse: { status: number; code: string } | undefined;
const requests: { method: string; path: string; body: any }[] = [];

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const path = new URL(req.url).pathname;
      const body: any = req.method === "GET" ? undefined : await req.json();
      requests.push({ method: req.method, path, body });
      if (refuse !== undefined) return Response.json({ type: `urn:hera:error:${refuse.code}`, title: refuse.code, status: refuse.status, detail: `refused ${refuse.code}`, code: refuse.code }, { status: refuse.status, headers: { "content-type": "application/problem+json" } });
      const envelope = (reply: object) => Response.json({ ok: true, ...reply, data: reply, request_id: "req_1" });
      if (path === "/v1/socrates/scope") return envelope({ canon_hash: HASH, projects, contract_version: "1.0.0" });
      const held = projects.find((p) => p.name === body.project)!;
      const { schema_version: _version, project: _project, ...lists } = body;
      Object.assign(held, lists);
      const { repos, packages, urls, surfaces } = held;
      return envelope({ project: held.id, repos, packages, urls, surfaces, contract_version: "1.0.0" });
    },
  });
});
afterAll(() => server.stop(true));
beforeEach(() => {
  requests.length = 0;
  refuse = undefined;
  projects = [
    { id: "proj_1", name: "Platform", team_id: "team_1", repos: ["acme/api"], packages: ["@acme/sdk"], urls: [], surfaces: ["docs"], canon_hash: HASH },
    { id: "proj_2", name: "Site", repos: [], packages: [], urls: [], surfaces: [] },
  ];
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

describe("settings assets", () => {
  // admits: boundary-io: a list whose flag was not given sent as [] wipes what the project holds; only the body on the wire shows it.
  it("sends only the lists it was given, and prints all four as stored", async () => {
    const r = await drive(["settings", "assets", "Platform", "--repo", "acme/api", "--repo", "acme/web", "--url", "https://docs.acme.example"]);
    expect(r).toMatchObject({ rc: 0, stderr: "", stdout: "Platform proj_1\n  repos: acme/api, acme/web\n  packages: @acme/sdk\n  urls: https://docs.acme.example\n  surfaces: docs\n" });
    expect(requests).toEqual([{ method: "PUT", path: ROUTE, body: { schema_version: "1.0.0", project: "Platform", repos: ["acme/api", "acme/web"], urls: ["https://docs.acme.example"] } }]);
  });

  // admits: boundary-io: with no list flag a write would need an admin and could change a project; the method on the wire shows it is a read. The JSON has the write's shape.
  it("with no list flag reads the project by name or id and writes nothing", async () => {
    const want = { project: "proj_1", repos: ["acme/api"], packages: ["@acme/sdk"], urls: [], surfaces: ["docs"], contract_version: "1.0.0" };
    for (const named of ["platform", "proj_1"]) expect(JSON.parse((await drive(["settings", "assets", named], "json")).stdout)).toEqual(want);
    expect(requests.map((r) => r.method)).toEqual(["GET", "GET"]);
    expect(await drive(["settings", "assets", "Retired"])).toMatchObject({ rc: 1, stdout: "", slug: "socrates-flag-required" });
    projects[1]!.name = "Platform";
    const shared = await drive(["settings", "assets", "Platform"]);
    expect(shared).toMatchObject({ rc: 1, stdout: "", slug: "socrates-flag-required" });
    expect(shared.stderr).toContain("proj_1, proj_2");
  });

  // admits: boundary-io: argv is untyped, and a bad value, an over-long list or a token must stop before any request, naming the flag to fix.
  it("refuses a bad value, a 51st entry or a secret before anything is sent", async () => {
    const many = Array.from({ length: 51 }, (_, i) => ["--surface", `s${i}`]).flat();
    for (const [args, slug, says] of [
      [[], "socrates-flag-required", "missing <project>"],
      [["Platform", "--repo", "acme/api", "--repo", "https://github.com/acme/web"], "socrates-flag-required", "--repo (number 2) must be a repo as owner/name"],
      [["Platform", "--url", "http://acme.example"], "socrates-flag-required", "--url (number 1) must be an https URL"],
      [["Platform", "--url", "https://me:pw@acme.example"], "socrates-flag-required", "without credentials"],
      [["Platform", ...many], "socrates-flag-required", "--surface must hold at most 50 entries"],
      [["Platform", "--url", `https://acme.example/${GITHUB_TOKEN}`], "socrates-secret-detected", "nothing was sent"],
    ] as const) {
      const r = await drive(["settings", "assets", ...args]);
      expect([r.rc, r.stdout, r.slug]).toEqual([1, "", slug]);
      expect(r.stderr).toContain(says);
      expect(r.stderr).not.toContain(GITHUB_TOKEN);
    }
    expect(requests).toEqual([]);
  });

  // admits: boundary-io: a member's 403 or an unenrolled name must exit non-zero with its own next step, not read as stored.
  it("a refused write prints what to do and no payload", async () => {
    for (const [status, code, says] of [[403, "admin_required", "ask an org admin"], [404, "not_found", "enrolled projects the detail lists"]] as const) {
      refuse = { status, code };
      const r = await drive(["settings", "assets", "Platform", "--surface", "docs"], "json");
      expect([r.rc, r.stdout, r.slug]).toEqual([1, "", "socrates-refused"]);
      expect(r.stderr).toContain(says);
    }
  });
});

describe("scope", () => {
  // admits: boundary-io: consumers parse this record, so the gateway's envelope fields must be gone and an absent team_id or canon_hash must stay absent.
  it("--output json is the reply without the envelope, and text lists each project", async () => {
    const r = await drive(["scope"], "json");
    expect([r.rc, JSON.parse(r.stdout)]).toEqual([0, { canon_hash: HASH, projects, contract_version: "1.0.0" }]);
    expect((await drive(["scope"])).stdout).toBe(
      "Platform proj_1\n  repos: acme/api\n  packages: @acme/sdk\n  urls: none\n  surfaces: docs\nSite proj_2\n  repos: none\n  packages: none\n  urls: none\n  surfaces: none\n",
    );
    projects = [];
    expect(await drive(["scope"])).toMatchObject({ rc: 0, stdout: "no projects are actively enrolled\n" });
  });

  // admits: boundary-io: a consumer that reads an unserved route as an empty estate drops every repo from its run; the exit code and empty stdout prevent it.
  it("fails, naming the route, on a server that does not serve it", async () => {
    refuse = { status: 404, code: "not_found" };
    const r = await drive(["scope"], "json");
    expect([r.rc, r.stdout, r.slug]).toEqual([1, "", "socrates-refused"]);
    expect(r.stderr).toContain("does not serve /v1/socrates/scope");
  });
});
