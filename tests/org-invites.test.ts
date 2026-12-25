/**
 * `eris org invites`, `invites create` and `invites revoke`: the org's bearer routes
 * (`GET|POST /v1/org/invites`, `DELETE /v1/org/invites/:id`).
 *
 * The seam is the group handler (`runOrg`) with a loopback `Bun.serve` standing in for the
 * gateway's invite routes, and a sandbox HOME holding one signed-in org. The stand-in answers the
 * server's documented bodies. Tokens are assembled at runtime so no literal trips a secret scanner.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runOrg } from "../plugins/yak/org";
import { CliExit } from "../src/cli/ts-verb";

const REPO = resolve(import.meta.dir, "..");
const ORG = "01HZX3K5Q8W2N4R6T8V0Y2B4D6";
const TOKEN = ["sib", ORG, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const INVITE_ID = "01HZX3K5Q8W2N4R6T8V0Y2B4D7";

const invite = (over: Record<string, unknown> = {}) => ({
  id: INVITE_ID,
  githubUserId: "583231",
  githubLogin: "octocat",
  role: "member",
  status: "pending",
  invitedByMemberId: "01HZX3K5Q8W2N4R6T8V0Y2B4D8",
  createdAt: "2026-12-01T00:00:00.000Z",
  expiresAt: "2026-12-08T00:00:00.000Z",
  decidedAt: null,
  ...over,
});
const problem = (status: number, code: string) =>
  new Response(JSON.stringify({ type: "urn:hera:error:" + code, title: code, status, code, detail: "d" }), { status, headers: { "content-type": "application/problem+json" } });

let sandbox: string;
let home: string;
let server: ReturnType<typeof Bun.serve>;
let answer: (method: string, path: string) => Response;
const seen: { method: string; path: string; auth: string | null; body: string }[] = [];

beforeAll(() => {
  mkdirSync(join(REPO, ".scratch"), { recursive: true });
  sandbox = realpathSync(mkdtempSync(join(REPO, ".scratch", "org-invites-")));
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const path = new URL(req.url).pathname;
      seen.push({ method: req.method, path, auth: req.headers.get("authorization"), body: await req.text() });
      return answer(req.method, path);
    },
  });
  home = join(sandbox, "home");
  mkdirSync(join(home, ".eris"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, ".eris", "yaks.json"), JSON.stringify({ url: `http://127.0.0.1:${server.port}`, token: TOKEN }), { mode: 0o600 });
});
afterAll(() => {
  server.stop(true);
  rmSync(sandbox, { recursive: true, force: true });
});
beforeEach(() => {
  seen.length = 0;
  answer = (method) => (method === "GET" ? Response.json({ invites: [invite()] }) : method === "POST" ? Response.json(invite(), { status: 201 }) : Response.json(invite({ status: "revoked" })));
});

async function run(args: string[], format: "text" | "json" = "text") {
  const out = { stdout: "", stderr: "" };
  const ctx = {
    erisDir: REPO,
    env: { PATH: process.env.PATH, HOME: home },
    format,
    stdout: { write: (s: string) => ((out.stdout += s), true) },
    stderr: { write: (s: string) => ((out.stderr += s), true) },
  };
  let code: number;
  try {
    code = await runOrg(args, ctx, { cwd: sandbox, home });
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    code = e.code;
  }
  return { code, ...out };
}

describe("eris org invites", () => {
  it("lists the invites as a table and sends only the org's bearer", async () => {
    /** When the list reads the wrong route or drops the id column, an admin cannot name the invite to revoke. */
    const r = await run(["invites"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("octocat");
    expect(r.stdout).toContain(INVITE_ID);
    expect(seen).toEqual([{ method: "GET", path: "/v1/org/invites", auth: `Bearer ${TOKEN}`, body: "" }]);
  });

  it("--output json prints the server's body, unknown fields included", async () => {
    /** When json mode reshapes the body, a caller loses the fields a newer server adds. */
    answer = () => Response.json({ invites: [invite({ extra: 1 })] });
    const r = await run(["invites"], "json");
    expect(JSON.parse(r.stdout).invites[0].extra).toBe(1);
  });

  it("create posts the username and role, a leading @ stripped", async () => {
    /** When the body names another field or keeps the @, the server resolves the wrong user or refuses a good name. */
    const r = await run(["invites", "create", "@octocat", "--role", "admin"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(INVITE_ID);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: "POST", path: "/v1/org/invites" });
    expect(JSON.parse(seen[0]!.body)).toEqual({ githubUsername: "octocat", role: "admin" });
  });

  it("create without --role sends no role, leaving the default to the server", async () => {
    /** When the CLI invents a role, it can grant admin where the server would have said member. */
    await run(["invites", "create", "octocat"]);
    expect(JSON.parse(seen[0]!.body)).toEqual({ githubUsername: "octocat" });
  });

  it.each([["--role", "owner"], ["", ""]])("a bad role or username never leaves the machine (%j)", async (flag, value) => {
    /** When input is not checked here, a typo costs a round trip and path or header injection reaches the server. */
    const r = flag === "" ? await run(["invites", "create", "bad name!"]) : await run(["invites", "create", "octocat", flag, value]);
    expect(r.code).toBe(1);
    expect(seen).toEqual([]);
    expect(r.stderr).toMatch(/org-github-username-invalid|org-invite-action-invalid/);
  });

  it("revoke deletes the invite by id", async () => {
    /** When revoke hits another route or method, the invite stays live. */
    const r = await run(["invites", "revoke", INVITE_ID]);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(`revoked ${INVITE_ID}\n`);
    expect(seen).toEqual([{ method: "DELETE", path: `/v1/org/invites/${INVITE_ID}`, auth: `Bearer ${TOKEN}`, body: "" }]);
  });

  it.each([["../x"], ["not-an-id"]])("revoke refuses %j before sending anything", async (id) => {
    /** When a non-ULID reaches the path, `..` rewrites the route. */
    const r = await run(["invites", "revoke", id]);
    expect(r.code).toBe(1);
    expect(seen).toEqual([]);
    expect(r.stderr).toContain("org-invite-not-found");
  });

  it("revoke without an id is org-invite-id-missing", async () => {
    /** When a missing id falls through, the DELETE hits the collection route. */
    const r = await run(["invites", "revoke"]);
    expect(r.stderr).toContain("org-invite-id-missing");
    expect(seen).toEqual([]);
  });

  it.each([[["invites"]], [["invites", "create", "octocat"]], [["invites", "revoke", INVITE_ID]]])("a member is refused with org-admin-required (%j)", async (args) => {
    /** When a refusal exits 0 or prints a table, a member believes they changed the org. */
    answer = () => problem(403, "admin_required");
    const r = await run(args);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("org-admin-required");
    expect(r.stderr).toContain("Invites page");
  });

  it.each([
    ["POST", 404, "github_user_not_found", "org-github-user-not-found", ["invites", "create", "nobody-here"]],
    ["POST", 409, "invite_already_pending", "org-invite-already-pending", ["invites", "create", "octocat"]],
    ["POST", 409, "already_org_member", "org-invitee-is-member", ["invites", "create", "octocat"]],
    ["POST", 403, "member_deactivated", "org-invitee-is-member", ["invites", "create", "octocat"]],
    ["POST", 409, "invite_limit_reached", "org-invite-limit", ["invites", "create", "octocat"]],
    ["POST", 400, "invalid_github_username", "org-github-username-invalid", ["invites", "create", "octocat"]],
    ["DELETE", 404, "invite_not_found", "org-invite-not-found", ["invites", "revoke", INVITE_ID]],
    ["DELETE", 409, "invite_not_pending", "org-invite-not-pending", ["invites", "revoke", INVITE_ID]],
    ["DELETE", 409, "invite_expired", "org-invite-not-pending", ["invites", "revoke", INVITE_ID]],
  ] as const)("%s %i %s is %s", async (_method, status, code, slug, args) => {
    /** When a server refusal falls through to a generic outage, the person retries what cannot succeed. */
    answer = () => problem(status, code);
    const r = await run([...args]);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain(slug);
  });

  it("an unknown action is org-invite-action-invalid", async () => {
    /** When a typo falls through to the list, 'eris org invites delete x' silently lists instead of failing. */
    const r = await run(["invites", "delete", "x"]);
    expect(r.stderr).toContain("org-invite-action-invalid");
    expect(seen).toEqual([]);
  });
});
