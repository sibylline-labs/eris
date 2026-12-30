/**
 * `eris tpm audit` as an outside caller sees it: exit status, stdout and stderr, and the requests a
 * loopback gateway received. Pins the exit contract (0 clean, 1 findings, 2 unreadable input,
 * truncation or a strict skip, 3 a failed required read), the standalone mode with no login and no
 * network, and that the audit only ever reads.
 */

import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as Result from "effect/Result";
import { decodeTpmAuditReport } from "../plugins/tpm/contract";
import { fakeProject, fakeSnapshot } from "../plugins/tpm/fakes";
import { bootstrapRepo } from "./helpers/bootstrap-repo";
import { sandbox } from "./helpers/blackbox";
import { TOKEN } from "./helpers/socrates-fake";

setDefaultTimeout(60_000);

const report = (stdout: string) => {
  const r = decodeTpmAuditReport(JSON.parse(stdout));
  if (Result.isFailure(r)) throw new Error(r.failure.message);
  return r.success;
};

function gitRepo(dir: string, opts: { reviewed: boolean }) {
  mkdirSync(dir, { recursive: true });
  spawnSync("git", ["init", "-q", dir]);
  if (opts.reviewed) {
    bootstrapRepo(dir);
    writeFileSync(join(dir, ".gitattributes"), "src/** review-core\n");
    writeFileSync(join(dir, "REVIEW.md"), "# Review\n");
  }
}

describe("eris tpm audit: standalone, no login, no network", () => {
  // admits: boundary-io: signed out, the audit must still run every local check, name the legs it skipped, and never exit 0 under --strict; observed as exit codes and skipped_legs in the JSON report.
  it("audits a local repo, lists the skipped legs and promotes them under --strict", async () => {
    const sb = sandbox("eris-tpm-");
    const repo = join(sb.dir, "repo");
    gitRepo(repo, { reviewed: true });
    const clean = await sb.run(["tpm", "audit", "--output", "json"], { cwd: repo });
    expect(clean.status).toBe(0);
    const r = report(clean.stdout);
    expect(r.findings).toEqual([]);
    expect(r.skipped_legs.map((l) => l.leg)).toEqual(["linear", "socrates"]);
    expect(clean.stderr).toContain("WARN tpm audit skipped linear");

    const strict = await sb.run(["tpm", "audit", "--strict", "--output", "json"], { cwd: repo });
    expect(strict.status).toBe(2);
    expect(report(strict.stdout).exit).toBe(2);

    const bare = join(sb.dir, "bare");
    gitRepo(bare, { reviewed: false });
    const found = await sb.run(["tpm", "audit"], { cwd: bare });
    expect(found.status).toBe(1);
    expect(found.stdout).toContain("review-md-missing");
    expect(found.stdout).toContain("review-gitattributes-missing");
    expect(found.stdout).toContain("repo-bootstrap-incomplete");
    expect(found.stdout).toContain("missing an agent guide (CLAUDE.md or AGENTS.md), an ast-grep config (sgconfig.yml), a lint config (such as .oxlintrc.json), a surface registry (.claude/surfaces.yml), a ratchet (ratchets in eris.config.ts or eris.yaml)");
  });

  // admits: boundary-io: a Linear scope with no login must fail closed (exit 3), never fall back to a local-only audit that reads as clean.
  it("refuses a Linear scope without a login", async () => {
    const sb = sandbox("eris-tpm-");
    const r = await sb.run(["tpm", "audit", "--project", "p1"]);
    expect(r.status).toBe(3);
    expect(r.stderr).toContain("slug: eris-login-required");
    expect(r.stdout).toBe("");
  });

  // admits: boundary-io: resolver refusals other than eris-login-required (such as login-url-refused) must surface with their own slug and exit 3 on both --project and default --repo scopes instead of collapsing to eris-login-required or silently skipping.
  it("surfaces login-url-refused on both --project and --repo scopes when ERIS_YAKS_URL is refused", async () => {
    /** When snapshotFor collapses every resolveOrgBearer refusal to null, plain http ERIS_YAKS_URL is misreported as eris-login-required on --project and silently skipped on --repo: observed on exit code, stdout, and stderr slug. */
    const sb = sandbox("eris-tpm-");
    const env = { ERIS_YAKS_URL: "http://evil.example", ERIS_YAKS_TOKEN: ["sib", "01JZ8K3M4N5P6Q7R8S9T0V1W2Z", "A".repeat(43)].join("_") };
    for (const args of [["tpm", "audit", "--project", "p1"], ["tpm", "audit"]]) {
      const r = await sb.run(args, { env });
      expect(r.status, args.join(" ")).toBe(3);
      expect(r.stderr, args.join(" ")).toContain("slug: login-url-refused");
      expect(r.stdout, args.join(" ")).toBe("");
    }
  });

  // admits: boundary-io: an unreadable or malformed --snapshot (or two scopes) must exit 2 with the slug, never audit an empty snapshot as clean.
  it("fails closed on bad input", async () => {
    const sb = sandbox("eris-tpm-");
    writeFileSync(join(sb.dir, "bad.json"), "{not json");
    writeFileSync(join(sb.dir, "wrong.json"), JSON.stringify({ ...fakeSnapshot(), version: "tpm-audit/v9" }));
    for (const args of [
      ["--snapshot", "missing.json"],
      ["--snapshot", "bad.json"],
      ["--snapshot", "wrong.json"],
      ["--snapshot", "wrong.json", "--project", "p1"],
    ]) {
      const r = await sb.run(["tpm", "audit", ...args]);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("slug: tpm-audit-bad-input");
      expect(r.stdout).toBe("");
    }
  });

  // admits: integration: a saved snapshot is audited offline at its own taken_at, so the same file always gives the same findings and exit; observed as a decoded report.
  it("audits a saved snapshot deterministically", async () => {
    const sb = sandbox("eris-tpm-");
    const snap = fakeSnapshot({ projects: [fakeProject({ updates: 0, last_update_at: null, issues: { triage: 0, backlog: 0, unstarted: 0, started: 0, done: 4, canceled: 1 } })] });
    writeFileSync(join(sb.dir, "snap.json"), JSON.stringify(snap));
    const a = await sb.run(["tpm", "audit", "--snapshot", "snap.json", "--output", "json"]);
    const b = await sb.run(["tpm", "audit", "--snapshot", "snap.json", "--output", "json"]);
    expect(a.status).toBe(1);
    expect(a.stdout).toBe(b.stdout);
    expect(report(a.stdout).findings.map((f) => f.id)).toEqual(["container-complete-unclosed", "pulse-missing"]);
  });
});

describe("eris tpm audit: signed in, against a loopback gateway", () => {
  const ROOT = "22222222-2222-2222-2222-222222222222";
  const CHILD = "33333333-3333-3333-3333-333333333333";
  const seen: string[] = [];
  const consultProjects: (string | null)[] = [];
  let truncate = false;
  let server: ReturnType<typeof Bun.serve>;
  const page = (key: string, nodes: unknown[], more = false) => Response.json({ [key]: { nodes, pageInfo: { hasNextPage: more, endCursor: more ? "next" : null } }, contract_version: "linear-contract/v1" });
  const project = {
    id: "11111111-1111-1111-1111-111111111111",
    name: "Example project",
    url: "https://tracker.example/project/example",
    description: "summary",
    priority: 2,
    progress: 1,
    startedAt: "2026-11-01T00:00:00.000Z",
    lastUpdate: { createdAt: "2026-12-10T00:00:00.000Z" },
    lead: { id: "u1" },
    status: { type: "started", name: "In Progress" },
    labels: { nodes: [], pageInfo: { hasNextPage: false } },
  };
  const issue = (key: string, type: string) => ({
    identifier: key,
    title: `ship ${key}`,
    url: `https://tracker.example/issue/${key}`,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    priority: 2,
    state: { name: type === "completed" ? "Done" : "Backlog", type },
    project: { id: project.id, name: project.name },
    labels: { nodes: [], pageInfo: { hasNextPage: false } },
  });

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const url = new URL(req.url);
        seen.push(`${req.method} ${url.pathname}`);
        if (url.pathname === "/v1/linear/initiatives") {
          const q = url.searchParams;
          const wire = (id: string, over: object) => ({ id, name: id, url: `https://tracker.example/initiative/${id}`, status: "Active", priority: 2, lastUpdate: { createdAt: "2026-12-10T00:00:00.000Z" }, subInitiatives: none, projects: none, initiativeUpdates: none, ...over });
          const none = { nodes: [], pageInfo: { hasNextPage: false } };
          if (q.has("id")) {
            if (q.get("id") !== ROOT) return new Response("bad id", { status: 400 });
            return page("initiatives", [wire(ROOT, { projects: { nodes: [{ id: project.id }], pageInfo: { hasNextPage: true, endCursor: "x" } } })]);
          }
          return q.get("after") === "next" ? page("initiatives", [wire(CHILD, { parentInitiative: { id: ROOT } })]) : page("initiatives", [wire(ROOT, {})], true);
        }
        if (url.pathname === "/v1/linear/projects") {
          const owned = url.searchParams.get("include") === "initiatives" ? { ...project, initiatives: { nodes: [{ id: CHILD }], pageInfo: { hasNextPage: false } } } : project;
          return page("projects", [owned], truncate);
        }
        if (url.pathname === "/v1/linear/issues") return page("issues", [issue("ABC-1", "completed"), issue("ABC-2", "completed")]);
        if (url.pathname === "/v1/socrates/consult") consultProjects.push(url.searchParams.get("project"));
        if (url.pathname === "/v1/socrates/consult") return Response.json({ type: "urn:hera:error:conflict", title: "conflict", status: 409, detail: "several projects are enrolled", code: "project_required" }, { status: 409, headers: { "content-type": "application/problem+json" } });
        if (url.pathname === "/v1/socrates/settings") return Response.json({ enrolment: { projects: [{ id: project.id }] } });
        if (url.pathname === "/v1/socrates/status") return Response.json({ pending_candidates: 0, open_epics: [{ epic: "ABC-9", project: project.name, open_children: 0 }] });
        return new Response("no", { status: 404 });
      },
    });
  });
  afterAll(() => server.stop(true));

  const signedIn = () => ({ ERIS_YAKS_URL: `http://127.0.0.1:${server.port}`, ERIS_YAKS_TOKEN: TOKEN });

  // admits: integration: the gateway legs map Linear and Socrates replies onto the snapshot the engine reads, and the audit only ever sends GET; observed as findings and the recorded request methods.
  it("reads a project and its Socrates state, with GET only", async () => {
    const sb = sandbox("eris-tpm-");
    seen.length = 0;
    truncate = false;
    const r = await sb.run(["tpm", "audit", "--project", project.id, "--output", "json"], { env: signedIn() });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(1);
    const ids = report(r.stdout).findings.map((f) => `${f.id} ${f.ref}`);
    expect(ids).toContain("container-complete-unclosed Example project");
    expect(ids).toContain("socrates-epic-ready-to-resolve ABC-9");
    expect(ids).toContain("socrates-graduation-pending Example project");
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((s) => s.startsWith("GET "))).toBe(true);
  });

  // admits: boundary-io: an org with several Socrates projects refuses `export-review --check` (exit 1, socrates-refused); the audit must report that as an unchecked leg, never as review-md-drifted; observed as findings and skipped_legs in the JSON report.
  it("does not report REVIEW.md drift when the export check was refused", async () => {
    const sb = sandbox("eris-tpm-");
    const repo = join(sb.dir, "repo");
    gitRepo(repo, { reviewed: true });
    const r = await sb.run(["tpm", "audit", "--project", project.id, "--output", "json"], { cwd: repo, env: signedIn() });
    const out = report(r.stdout);
    expect(out.findings.map((f) => f.id)).not.toContain("review-md-drifted");
    expect(out.skipped_legs.map((l) => l.leg)).toContain("socrates");
  });

  // admits: boundary-io: `--project` must reach `export-review --check` as the project's name, or an org with several Socrates projects always skips the leg; observed as the `project` query on the gateway's consult request.
  it("forwards the audited project to the REVIEW.md export check", async () => {
    const sb = sandbox("eris-tpm-");
    const repo = join(sb.dir, "repo");
    gitRepo(repo, { reviewed: true });
    consultProjects.length = 0;
    await sb.run(["tpm", "audit", "--project", project.id, "--output", "json"], { cwd: repo, env: signedIn() });
    expect(consultProjects.length).toBeGreaterThan(0);
    expect(consultProjects.every((p) => p === project.name)).toBe(true);
  });

  // admits: integration: an initiative whose nested projects overflow one read is resolved from the paginated initiative and project lists, observed as a project finding under a sub-initiative and GET-only requests; passing a full Linear initiative URL strips to the slug before querying the gateway.
  it("resolves a large initiative from the paginated lists and accepts a full Linear initiative URL", async () => {
    const sb = sandbox("eris-tpm-");
    seen.length = 0;
    truncate = false;
    const tracker = "https://linear.app";
    const r = await sb.run(["tpm", "audit", "--initiative", `${tracker}/acme/initiative/${ROOT}`, "--output", "json"], { env: signedIn() });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(1);
    expect(report(r.stdout).findings.map((f) => `${f.id} ${f.ref}`)).toContain("container-complete-unclosed Example project");
    expect(seen.filter((s) => s === "GET /v1/linear/initiatives").length).toBe(3);
    expect(seen.every((s) => s.startsWith("GET "))).toBe(true);
  });

  // admits: boundary-io: a walk past its page ceiling must fail closed as truncated (exit 2), never audit the pages it read as the whole scope.
  it("fails closed past the page ceiling", async () => {
    const sb = sandbox("eris-tpm-");
    truncate = true;
    const r = await sb.run(["tpm", "audit", "--project", project.id], { env: signedIn() });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("slug: tpm-audit-truncated");
    expect(r.stdout).toBe("");
  });
});
