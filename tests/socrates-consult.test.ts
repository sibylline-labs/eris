/**
 * `eris socrates consult [--canon|--practices|--brief]`: a GET of the gateway's consult route and the
 * doc's markdown printed.
 *
 * Drives the group handler in-process against a loopback `Bun.serve` standing in for the endpoint, so
 * every request crosses real HTTP and the stand-in sees the method, query, headers and body the verb
 * sent. The token and the secret-shaped value are assembled at runtime so no literal trips a secret
 * scanner.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { join, resolve } from "node:path";
import { runSocrates } from "../plugins/socrates/submit";
import { CliExit } from "../src/cli/ts-verb";

const REPO = resolve(import.meta.dir, "..");
const TOKEN = ["sib", "01HZX3K5Q8W2N4R6T8V0Y2B4D6", "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const PAT = ["ghp", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("_");

const BRIEF_ORDER = ["one_pager", "lbd", "canon", "ka", "retro", "practices"];
const SETTINGS = "https://dash.example.com/socrates";

const doc = (name: string, markdown = `# ${name}\nbody of ${name}\n`) => ({
  doc: name,
  title: `P - ${name}`,
  url: `https://docs.example.com/${name}`,
  markdown,
  fetched_at: "2026-11-04T12:00:00.000Z",
  contract_version: "1.0.0",
});

let server: ReturnType<typeof Bun.serve>;
let answer: (doc: string, project: string | null, params: URLSearchParams) => Response;
let issueAnswer: (key: string) => Response;
const requests: { method: string; path: string; search: string; auth: string | null; contentType: string | null; body: string }[] = [];

const problem = (status: number, code: string, detail: string, extra: Record<string, unknown> = {}) =>
  Response.json({ type: `urn:hera:error:${code}`, title: code, status, detail, code, ...extra }, { status, headers: { "content-type": "application/problem+json" } });

const issueReply = (identifier: string, project: { id: string; name?: string | null } | null = { id: "proj_01abc", name: "Platform" }) =>
  Response.json({
    issue: {
      id: "iss_01abc",
      identifier,
      title: "Example issue",
      state: { name: "In Progress", type: "started" },
      project,
    },
    contract_version: "linear-contract/v1",
  });

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      requests.push({ method: req.method, path: url.pathname, search: url.search, auth: req.headers.get("authorization"), contentType: req.headers.get("content-type"), body: await req.text() });
      if (url.pathname.startsWith("/v1/linear/issues/")) {
        return issueAnswer(decodeURIComponent(url.pathname.slice("/v1/linear/issues/".length)));
      }
      return answer(url.searchParams.get("doc") ?? "", url.searchParams.get("project"), url.searchParams);
    },
  });
});
afterAll(() => server.stop(true));
beforeEach(() => {
  requests.length = 0;
  answer = (d) => Response.json(doc(d));
  issueAnswer = (key) => issueReply(key);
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
  const slugs = stderr.split("\n").filter((l) => l.startsWith("slug: ")).map((l) => l.slice("slug: ".length));
  return { rc, stdout, stderr, slug: slugs[0], slugs };
}

describe("eris socrates consult: one doc", () => {
  it("sends a body-less GET with the login bearer and prints the Canon markdown", async () => {
    /** When the call is a POST, carries a body or content-type, or drops the bearer, the gateway refuses the consult; observed at the loopback endpoint and on stdout. */
    expect(await drive(["consult", "--canon"])).toMatchObject({ rc: 0, stdout: "# canon\nbody of canon\n", stderr: "" });
    expect(requests).toEqual([{ method: "GET", path: "/v1/socrates/consult", search: "?doc=canon", auth: `Bearer ${TOKEN}`, contentType: null, body: "" }]);
  });

  it("refuses a plain-http login URL before sending the bearer", async () => {
    /** When the scheme check is missing from the shared resolver, the socrates client sends the org bearer in cleartext to a non-loopback host: observed at the slug and the loopback endpoint's empty request log. */
    const insecure = { ERIS_YAKS_URL: "http://example.invalid", ERIS_YAKS_TOKEN: TOKEN };
    let stderr = "";
    const ctx = { erisDir: REPO, env: { HOME: join(REPO, ".scratch", "no-such-home"), ...insecure }, format: "text" as const, stdout: { write: () => true }, stderr: { write: (s: string) => ((stderr += s), true) } };
    let code = 0;
    try {
      code = await runSocrates(["consult", "--canon"], ctx);
    } catch (e) {
      if (!(e instanceof CliExit)) throw e;
      code = e.code;
    }
    expect(code).not.toBe(0);
    expect(stderr).toContain("slug: login-url-refused");
    expect(stderr).not.toContain(TOKEN);
    expect(requests).toEqual([]);
  });

  it("sends the project hint with --practices", async () => {
    /** When --project is not carried into the query, an org with several enrolled projects answers 404 and the user cannot reach the doc; observed in the request's query. */
    expect(await drive(["consult", "--practices", "--project", "Platform Core"])).toMatchObject({ rc: 0, stdout: "# practices\nbody of practices\n" });
    expect(requests.map((r) => r.search)).toEqual(["?doc=practices&project=Platform+Core"]);
  });

  it("prints the doc as one bare JSON record under --output json", async () => {
    /** When the JSON record drifts from {docs, unavailable, contract_version}, a machine caller reads the wrong field; observed on stdout. */
    const r = await drive(["consult", "--practices", "--project", "P"], { format: "json" });
    expect(r).toMatchObject({ rc: 0, stderr: "" });
    expect(JSON.parse(r.stdout)).toEqual({ docs: [doc("practices")], unavailable: [], contract_version: "1.0.0" });
  });

  it("decodes a reply carrying keys beyond the contract, and refuses one of another shape", async () => {
    /** When the decoder is strict about extra keys the live gateway adds (ok, data, request_id), every consult fails; when it accepts a shapeless body, junk reaches stdout. */
    answer = (d) => Response.json({ ok: true, ...doc(d), data: { doc: d }, request_id: "req_1" });
    expect(await drive(["consult", "--canon"])).toMatchObject({ rc: 0, stdout: "# canon\nbody of canon\n" });
    answer = () => Response.json({ doc: "canon" });
    expect(await drive(["consult", "--canon"])).toMatchObject({ rc: 1, stdout: "", slug: "socrates-bad-response" });
    answer = () => new Response("<html>502 Bad Gateway</html>", { status: 502 });
    expect(await drive(["consult", "--canon"])).toMatchObject({ rc: 1, stdout: "", slug: "socrates-bad-response" });
  });

  it("refuses a reply that is another doc than the one asked for", async () => {
    /** When the reply's doc is trusted, a wrong or replayed answer is printed under the wrong marker as if it were Canon; observed as the slug and empty stdout. */
    answer = () => Response.json(doc("canon"));
    expect(await drive(["consult", "--practices", "--project", "P"])).toMatchObject({ rc: 1, stdout: "", slug: "socrates-bad-response" });
    expect(await drive(["consult", "--brief", "--project", "P"])).toMatchObject({ rc: 1, stdout: "", slug: "socrates-bad-response" });
  });

  it("strips terminal controls from the markdown and keeps newlines and tabs", async () => {
    /** When server text reaches the terminal with an ESC, C1 or BEL, the endpoint can drive the user's terminal; observed on stdout bytes. */
    answer = (d) => Response.json(doc(d, "a\u001b[31mred\u001b[0m\u009b\u0007 b\r\nc\rd\te\n"));
    const r = await drive(["consult", "--canon"]);
    expect(r).toMatchObject({ rc: 0, stderr: "" });
    expect(r.stdout).toBe("a[31mred[0m b\nc\nd\te\n");
    const json = await drive(["consult", "--canon"], { format: "json" });
    expect(JSON.parse(json.stdout).docs[0].markdown).toBe("a\u001b[31mred\u001b[0m\u009b\u0007 b\r\nc\rd\te\n");
  });

  it("ends a markdown body that has no trailing newline with one", async () => {
    /** When the last line has no newline, the shell prompt lands on it; observed on stdout. */
    answer = (d) => Response.json(doc(d, "no newline"));
    expect((await drive(["consult", "--canon"])).stdout).toBe("no newline\n");
  });
});

describe("eris socrates consult: refusals", () => {
  it("prints the settings link on the fix line when the org has no Canon doc", async () => {
    /** When the 409's _links.settings is dropped, a user with no Canon doc is told nothing about how to set one; observed at the block's fix line. */
    answer = () => problem(409, "conflict", "Conflict", { _links: { settings: { href: SETTINGS, title: "eris socrates settings canon --doc <id>" } } });
    const r = await drive(["consult", "--canon"]);
    expect(r).toMatchObject({ rc: 1, stdout: "", slug: "socrates-refused" });
    expect(r.stderr).toContain(`fix: open ${SETTINGS} to change the setting`);
  });

  it("tells a user with no settings link to ask an org admin", async () => {
    /** When a 409 without a link reads like any refusal, the user is told to check a candidate; observed at the fix line. */
    answer = () => problem(409, "conflict", "Conflict");
    expect((await drive(["consult", "--canon"])).stderr).toContain("fix: ask an org admin to choose a Canon doc in Socrates settings");
  });

  it("tells the user to pass --project when a project doc is asked for without one", async () => {
    /** When a 404 reads like a missing doc, a user on an org with several projects retries the same command; observed at the fix line. */
    answer = () => problem(404, "not_found", "A project is required when multiple projects are enrolled in Socrates; enrolled projects: A, B");
    const r = await drive(["consult", "--practices"]);
    expect(r).toMatchObject({ rc: 1, stdout: "", slug: "socrates-refused" });
    expect(r.stderr).toContain("fix: pass --project <name>");
    expect(r.stderr).toContain("enrolled projects: A, B");
  });

  it("prints the subscribe link on a 402 and the login fix on a 401", async () => {
    /** When the shared refusal path is bypassed, an unentitled or signed-out user gets a generic line; observed at the fix line. */
    answer = () => problem(402, "entitlement_lapsed", "not entitled", { _links: { subscribe: { href: "https://example.com/subscribe" } } });
    const paid = await drive(["consult", "--canon"]);
    expect(paid).toMatchObject({ rc: 1, stdout: "", slug: "socrates-not-entitled" });
    expect(paid.stderr).toContain("fix: subscribe: https://example.com/subscribe");
    answer = () => problem(401, "unauthorized", "bad token");
    expect((await drive(["consult", "--canon"])).stderr).toContain("fix: run 'eris login'");
  });

  it("refuses two selecting flags and a bad project, and sends nothing", async () => {
    /** When flags are not exclusive or --project is unchecked, the user gets a doc they did not ask for or a request the contract forbids; observed in slug and request count. */
    expect(await drive(["consult", "--canon", "--practices"])).toMatchObject({ rc: 1, stdout: "", slug: "socrates-flag-required" });
    expect(await drive(["consult", "--practices", "--project", "x".repeat(256)])).toMatchObject({ rc: 1, stdout: "", slug: "socrates-flag-required" });
    expect(requests).toHaveLength(0);
  });

  it("refuses a secret in --project and sends nothing", async () => {
    /** When the request skips the outbound scan, a pasted credential in --project leaves the machine; observed as zero requests at the loopback endpoint. */
    const r = await drive(["consult", "--practices", "--project", PAT]);
    expect(r).toMatchObject({ rc: 1, stdout: "", slug: "socrates-secret-detected" });
    expect(requests).toHaveLength(0);
  });

  it("prints usage for --help", async () => {
    /** When the help text is missing, `eris socrates consult --help` falls through to an error; observed on stdout. */
    const r = await drive(["consult", "--help"]);
    expect(r.rc).toBe(0);
    expect(r.stdout).toContain("Usage: eris socrates consult");
    expect(requests).toHaveLength(0);
  });
});

const canonDoc = (sources: { tier: "team" | "org"; team_key?: string }[]) => ({
  ...doc("canon"),
  sources: sources.map((src) => ({ ...src, title: `${src.tier} Canon`, url: `https://docs.example.com/${src.tier}-canon` })),
});

describe("eris socrates consult: two-tier Canon", () => {
  it("sends scope=effective with --project or --team and scope=org with --org-canon, and nothing new on a bare --canon", async () => {
    /** When the scope is not forwarded, the endpoint answers the org Canon alone and a project's team Canon is never read; when a bare --canon starts sending it, the v1 byte-for-byte reply is lost; observed in each request's query. */
    answer = (d) => Response.json(d === "canon" ? canonDoc([{ tier: "team", team_key: "ENG" }, { tier: "org" }]) : doc(d));
    expect(await drive(["consult", "--canon", "--project", "P"])).toMatchObject({ rc: 0, stderr: "" });
    expect(await drive(["consult", "--canon", "--team", "ENG"])).toMatchObject({ rc: 0, stderr: "" });
    expect(await drive(["consult", "--canon", "--org-canon"])).toMatchObject({ rc: 0 });
    expect(await drive(["consult", "--canon"])).toMatchObject({ rc: 0 });
    expect(requests.map((r) => r.search)).toEqual(["?doc=canon&project=P&scope=effective", "?doc=canon&team=ENG&scope=effective", "?doc=canon&scope=org", "?doc=canon"]);
  });

  it("sends the effective scope for the canon leg of a brief that names a project, and no scope for one that does not", async () => {
    /** When a brief's Canon leg stays org-only, a project's team Canon never reaches the agent; observed in the canon request's query. */
    await drive(["consult", "--brief", "--project", "P"]);
    expect(requests.find((r) => r.search.startsWith("?doc=canon"))?.search).toBe("?doc=canon&project=P&scope=effective");
    requests.length = 0;
    await drive(["consult", "--brief"]);
    expect(requests.find((r) => r.search.startsWith("?doc=canon"))?.search).toBe("?doc=canon");
  });

  it("refuses --team with --project, --org-canon with either, and either without --canon, sending nothing", async () => {
    /** When the combination reaches the endpoint, it answers 400 (team and project) or a Canon the caller did not ask for; observed as the slug and an empty request log. */
    for (const args of [["--canon", "--team", "ENG", "--project", "P"], ["--canon", "--org-canon", "--team", "ENG"], ["--canon", "--org-canon", "--project", "P"], ["--brief", "--team", "ENG"], ["--practices", "--org-canon"]]) {
      expect(await drive(["consult", ...args])).toMatchObject({ rc: 1, slug: "socrates-flag-required" });
    }
    expect(requests).toEqual([]);
  });

  it("refuses a secret in --team and sends nothing", async () => {
    /** When --team is not in the scanned request, a pasted token travels in the query string to the endpoint; observed as the slug and an empty request log. */
    expect(await drive(["consult", "--canon", "--team", PAT])).toMatchObject({ rc: 1, slug: "socrates-secret-detected" });
    expect(requests).toEqual([]);
  });

  it("serves the present leg with a WARN naming the unset one and exits 0", async () => {
    /** When a missing team Canon fails the consult, a project whose team has no Canon loses the org Canon too; when it is silent, the agent does not know it read a partial Canon; observed on stdout, stderr's slug and the exit code. */
    answer = (d) => Response.json(d === "canon" ? canonDoc([{ tier: "org" }]) : doc(d));
    const noTeam = await drive(["consult", "--canon", "--project", "P"]);
    expect(noTeam).toMatchObject({ rc: 0, stdout: "# canon\nbody of canon\n", slugs: ["socrates-canon-leg-unset"] });
    expect(noTeam.stderr).toContain("the Canon for project P's team is not chosen: printing the org Canon alone");
    answer = (d) => Response.json(d === "canon" ? canonDoc([{ tier: "team", team_key: "ENG" }]) : doc(d));
    const noOrg = await drive(["consult", "--canon", "--team", "ENG"]);
    expect(noOrg).toMatchObject({ rc: 0, slugs: ["socrates-canon-leg-unset"] });
    expect(noOrg.stderr).toContain("the org Canon is not chosen: printing the team Canon alone");
  });

  it("is silent when both legs are present or the reply carries no sources, and fails when neither is chosen", async () => {
    /** When the WARN fires on a full or an old-server reply, every consult spams stderr; when both legs unset exits 0, a script reads an empty Canon as success; observed on stderr and the exit code. */
    answer = (d) => Response.json(d === "canon" ? canonDoc([{ tier: "team", team_key: "ENG" }, { tier: "org" }]) : doc(d));
    expect(await drive(["consult", "--canon", "--project", "P"])).toMatchObject({ rc: 0, stderr: "" });
    answer = (d) => Response.json(doc(d));
    expect(await drive(["consult", "--canon", "--project", "P"])).toMatchObject({ rc: 0, stderr: "" });
    answer = () => problem(409, "conflict", "This org has not chosen a Canon doc", { _links: { settings: { href: SETTINGS } } });
    const none = await drive(["consult", "--canon", "--project", "P"]);
    expect(none).toMatchObject({ rc: 1, stdout: "", slug: "socrates-refused" });
    expect(none.stderr).toContain(SETTINGS);
  });

  it("carries the sources and a 1.1.0 contract_version through --output json", async () => {
    /** When the decoder drops sources or rejects the newer contract_version a two-tier reply carries, a machine caller cannot tell which Canon it read; observed on stdout. */
    const reply = { ...canonDoc([{ tier: "team", team_key: "ENG" }, { tier: "org" }]), contract_version: "1.1.0" };
    answer = () => Response.json(reply);
    const r = await drive(["consult", "--canon", "--project", "P"], { format: "json" });
    expect(r.rc).toBe(0);
    expect(JSON.parse(r.stdout).docs[0].sources.map((x: { tier: string }) => x.tier)).toEqual(["team", "org"]);
  });
});

describe("eris socrates consult --brief", () => {
  it("reads the six docs in order and prints them under one marker line each", async () => {
    /** When the bundle changes order or drops a marker, an agent reading the brief cannot tell where Canon ends and the project docs begin; observed on stdout and in request order. */
    const r = await drive(["consult", "--brief", "--project", "P"]);
    expect(r).toMatchObject({ rc: 0, stderr: "" });
    expect(requests.map((q) => new URLSearchParams(q.search).get("doc"))).toEqual(BRIEF_ORDER);
    expect(r.stdout).toBe(
      BRIEF_ORDER.map((d) => `<!-- eris socrates consult: ${d} https://docs.example.com/${d} -->\n# ${d}\nbody of ${d}\n`).join("\n"),
    );
  });

  it("is what a bare `consult` does", async () => {
    /** When the bare verb does something else, the issue's optional flag brackets are broken; observed in request order. */
    expect(await drive(["consult", "--project", "P"])).toMatchObject({ rc: 0 });
    expect(requests.map((q) => new URLSearchParams(q.search).get("doc"))).toEqual(BRIEF_ORDER);
  });

  it("skips docs the org does not have, summarizing absent 404 docs in one WARN while keeping settings WARNs", async () => {
    /** When a missing Canon aborts the brief, a project with no Canon can never be briefed; when absent optional docs each emit multi-line 404 warnings, every brief spams stderr; observed on stdout and stderr. */
    answer = (d) =>
      d === "canon"
        ? problem(409, "conflict", "Conflict", { _links: { settings: { href: SETTINGS } } })
        : d === "ka" || d === "retro" || d === "practices"
          ? problem(404, "not_found", "The org has no such doc in Linear yet")
          : Response.json(doc(d));
    const r = await drive(["consult", "--brief", "--project", "P"]);
    expect(r.rc).toBe(0);
    expect(r.stdout).not.toContain("consult: canon");
    expect(r.stdout).not.toContain("consult: ka");
    expect(r.stdout).toContain("<!-- eris socrates consult: one_pager https://docs.example.com/one_pager -->");
    expect(r.slugs).toEqual(["socrates-doc-unavailable", "socrates-doc-unavailable"]);
    expect(r.stderr).toContain(`canon is unavailable (HTTP 409 conflict): open ${SETTINGS} to change the setting`);
    expect(r.stderr).toContain("absent docs (not created yet): ka, retro, practices");
    expect(r.stderr).not.toContain("HTTP 404 not_found");
  });

  it("lists the skipped docs under unavailable in the JSON record", async () => {
    /** When a skipped doc is missing from the JSON, a machine caller cannot tell Canon was absent; observed on stdout. */
    answer = (d) => (d === "canon" ? problem(409, "conflict", "Conflict", { _links: { settings: { href: SETTINGS } } }) : Response.json(doc(d)));
    const r = await drive(["consult", "--brief", "--project", "P"], { format: "json" });
    const record = JSON.parse(r.stdout);
    expect(record.docs.map((d: { doc: string }) => d.doc)).toEqual(BRIEF_ORDER.filter((d) => d !== "canon"));
    expect(record.unavailable).toEqual([{ doc: "canon", status: 409, code: "conflict", detail: "Conflict", settings: SETTINGS }]);
  });

  it("fails with the first refusal when no doc could be read", async () => {
    /** When a brief of nothing exits 0, a script treats an empty bundle as a success; observed in exit code and block. */
    answer = () => problem(404, "not_found", "A project is required when multiple projects are enrolled in Socrates; enrolled projects: A, B");
    const r = await drive(["consult", "--brief"]);
    expect(r).toMatchObject({ rc: 1, stdout: "", slug: "socrates-refused" });
    expect(r.stderr).toContain("fix: pass --project <name>");
  });

  it("aborts on a refusal that is not a missing doc, and prints nothing", async () => {
    /** When a 402 or a 5xx is treated as a skippable doc, an unentitled org gets a brief of nothing with five WARNs; when output is not held back, a half-brief is printed before the abort; observed on stdout and the slug. */
    answer = (d) => (d === "lbd" ? problem(402, "entitlement_lapsed", "not entitled", { _links: { subscribe: { href: "https://example.com/subscribe" } } }) : Response.json(doc(d)));
    const r = await drive(["consult", "--brief", "--project", "P"]);
    expect(r).toMatchObject({ rc: 1, stdout: "", slug: "socrates-not-entitled" });
    expect(requests.map((q) => new URLSearchParams(q.search).get("doc"))).toEqual(["one_pager", "lbd"]);
  });
});

const C_AUTH = ["REG", "AUTH", "1"].join("-");
const C_LIM = ["REG", "LIM", "1"].join("-");
const C_DEC = ["PROJ", "D", "14"].join("").replace("D", "-D");
const C_MISS = ["MISS", "9"].join("-");
const H_AUTH = ["057e", "6615"].join("");
const H_LIM = ["99aa", "bbcc"].join("");
const H_ZERO = ["0000", "1111"].join("");

const STRUCTURED_CANON = [
  "## Current",
  "",
  `* ${C_AUTH}: mirrored roles are derived`,
  "  * Re-derive roles on every sign-in.",
  "  * scope: org",
  "  * sources: [House Register](<https://example.com/doc/reg>)",
  "  * superseded-by: -",
  `  * hash: ${H_AUTH}`,
  "  * Resolved on ABC-12: Preserve derived role when linking a second provider.",
  `* ${C_LIM}: ship loose defaults with an alert`,
  "  * Alert on trip before tightening.",
  "  * sources: [Limits](<https://example.com/doc/limits>)",
  "  * superseded-by: -",
  `  * hash: ${H_LIM}`,
  "",
  "## Superseded",
  "",
  "* Old auth rule",
  "  * Replaced.",
  `  * hash: ${H_ZERO}`,
  "",
].join("\n");

const STRUCTURED_LBD = [
  "## Current",
  "",
  `* \`${C_DEC}\` Effective role is derived admin OR a local grant`,
  "  * Keep derived role alongside local grant metadata.",
  "  * source: [change 400](<https://example.com/repo/pull/400>)",
  "  * superseded-by: -",
  "",
].join("\n");

describe("eris socrates consult: compact, index, raw and filters", () => {
  beforeEach(() => {
    answer = (d) =>
      Response.json(
        doc(
          d,
          d === "canon"
            ? STRUCTURED_CANON
            : d === "lbd"
              ? STRUCTURED_LBD
              : d === "one_pager"
                ? "## What\n\nPlatform summary.\n\n## Current state\n\nLive in prod.\n"
                : "## Current\n\n(no entries yet)\n",
        ),
      );
  });

  // admits: default text output must drop sources/Superseded while keeping active statements/amendments, and --raw must restore verbatim Linear markdown.
  it("defaults to compact markdown and restores verbatim markdown under --raw", async () => {
    const compact = await drive(["consult", "--canon"]);
    expect(compact).toMatchObject({ rc: 0, stderr: "" });
    expect(compact.stdout).toContain(`- [${C_AUTH} | ${H_AUTH}] mirrored roles are derived`);
    expect(compact.stdout).toContain("Resolved on ABC-12: Preserve derived role when linking a second provider.");
    expect(compact.stdout).not.toContain("sources:");
    expect(compact.stdout).not.toContain("Old auth rule");

    const raw = await drive(["consult", "--canon", "--raw"]);
    expect(raw).toMatchObject({ rc: 0, stderr: "" });
    expect(raw.stdout).toContain("sources: [House Register]");
    expect(raw.stdout).toContain("Old auth rule");
  });

  // admits: --index must emit one-line handles for structured docs while keeping 1-Pager intact for progressive lookup.
  it("prints a one-line index with --index while preserving 1-Pager prose", async () => {
    const r = await drive(["consult", "--brief", "--project", "P", "--index"]);
    expect(r).toMatchObject({ rc: 0, stderr: "" });
    expect(r.stdout).toContain(`- [${C_AUTH} | ${H_AUTH}] mirrored roles are derived\n`);
    expect(r.stdout).not.toContain("Re-derive roles on every sign-in.");
    expect(r.stdout).toContain("Live in prod.");
    expect(r.stdout).toContain(`- [${C_DEC}] Effective role is derived admin OR a local grant\n`);
  });

  // admits: --get must resolve IDs and hashes across docs, warn on missing refs, and pair with --raw for full sources.
  it("fetches specific entries with --get across a brief, warns on unknown refs, and supports --raw provenance", async () => {
    const r = await drive(["consult", "--brief", "--project", "P", "--get", `${C_AUTH},${C_DEC.toLowerCase()}`, "--get", C_MISS]);
    expect(r.rc).toBe(0);
    expect(r.stdout).toContain("<!-- eris socrates consult: canon https://docs.example.com/canon -->");
    expect(r.stdout).toContain("<!-- eris socrates consult: lbd https://docs.example.com/lbd -->");
    expect(r.stdout).not.toContain("consult: one_pager");
    expect(r.stdout).not.toContain(C_LIM);
    expect(r.slugs).toEqual(["socrates-ref-not-found"]);
    expect(r.stderr).toContain(C_MISS);

    const rawRef = await drive(["consult", "--canon", "--get", H_AUTH, "--raw"]);
    expect(rawRef).toMatchObject({ rc: 0, stderr: "" });
    expect(rawRef.stdout).toContain("sources: [House Register]");
    expect(rawRef.stdout).not.toContain(C_LIM);
  });

  // admits: --query and --section must filter deterministically, report no matches cleanly, and project JSON when view/filter flags are passed.
  it("filters with --query, prints structured JSON under view/filter flags, and refuses conflicting or secret-bearing flags", async () => {
    const q = await drive(["consult", "--brief", "--project", "P", "--query", "alert tightening"]);
    expect(q).toMatchObject({ rc: 0, stderr: "" });
    expect(q.stdout).toContain(C_LIM);
    expect(q.stdout).not.toContain(C_AUTH);

    const miss = await drive(["consult", "--canon", "--query", "unmatchedterm"]);
    expect(miss).toMatchObject({ rc: 0, stdout: "(no matching entries)\n", stderr: "" });

    const json = await drive(["consult", "--brief", "--project", "P", "--index"], { format: "json" });
    const parsed = JSON.parse(json.stdout);
    expect(parsed.view).toBe("index");
    const canon = parsed.docs.find((d: { doc: string }) => d.doc === "canon");
    expect(canon.superseded_omitted).toBe(1);
    expect(canon.entries.map((e: { id?: string }) => e.id)).toEqual([C_AUTH, C_LIM]);

    expect(await drive(["consult", "--canon", "--index", "--raw"])).toMatchObject({ rc: 1, stdout: "", slug: "socrates-flag-required" });
    expect(await drive(["consult", "--canon", "--query", "   "])).toMatchObject({ rc: 1, stdout: "", slug: "socrates-flag-required" });
    expect(await drive(["consult", "--canon", "--query", PAT])).toMatchObject({ rc: 1, stdout: "", slug: "socrates-secret-detected" });
  });
});

describe("eris socrates consult --issue", () => {
  // admits: integration: --brief --issue (and bare --issue with lowercase key) must resolve the issue's Linear project via GET /v1/linear/issues/<KEY> and forward its id and scope=effective to every consult leg; observed on the loopback request log and stdout.
  it("resolves --project from GET /v1/linear/issues/<KEY> for --brief and bare consult, normalizing key case", async () => {
    /** When --issue is not resolved or fails to forward project=<id> and scope=effective, a multi-project org still returns 404 WARNs on the project docs; observed in request paths/queries and stdout. */
    const r = await drive(["consult", "--brief", "--issue", "abc-123"]);
    expect(r).toMatchObject({ rc: 0, stderr: "" });
    expect(requests[0]).toEqual({
      method: "GET",
      path: "/v1/linear/issues/ABC-123",
      search: "",
      auth: `Bearer ${TOKEN}`,
      contentType: null,
      body: "",
    });
    expect(requests.slice(1).map((q) => `${q.path}${q.search}`)).toEqual([
      "/v1/socrates/consult?doc=one_pager&project=proj_01abc",
      "/v1/socrates/consult?doc=lbd&project=proj_01abc",
      "/v1/socrates/consult?doc=canon&project=proj_01abc&scope=effective",
      "/v1/socrates/consult?doc=ka&project=proj_01abc",
      "/v1/socrates/consult?doc=retro&project=proj_01abc",
      "/v1/socrates/consult?doc=practices&project=proj_01abc",
    ]);
    expect(r.stdout).toContain("<!-- eris socrates consult: one_pager https://docs.example.com/one_pager -->");
    expect(r.stdout).toContain("<!-- eris socrates consult: practices https://docs.example.com/practices -->");

    requests.length = 0;
    const bare = await drive(["consult", "--issue", "4u-12"]);
    expect(bare).toMatchObject({ rc: 0, stderr: "" });
    expect(requests[0]?.path).toBe("/v1/linear/issues/4U-12");
    expect(requests.slice(1).map((q) => new URLSearchParams(q.search).get("doc"))).toEqual(BRIEF_ORDER);
  });

  // admits: integration: --canon --issue and --practices --issue must resolve the issue's project, use its human name in socrates-canon-leg-unset warnings (control chars stripped), and preserve --output json shape.
  it("supports --canon, --practices, view flags and --output json, using the project name in warnings", async () => {
    /** When --canon --issue drops scope=effective or prints a raw UUID/control chars in socrates-canon-leg-unset, team Canon is skipped or unreadable; observed on request query, stderr and stdout JSON. */
    issueAnswer = (k) => issueReply(k, { id: "proj_01abc", name: "Core\u001b[31m Platform" });
    answer = (d) => Response.json(d === "canon" ? canonDoc([{ tier: "org" }]) : doc(d));
    const canon = await drive(["consult", "--canon", "--issue", "ABC-123"]);
    expect(canon).toMatchObject({ rc: 0, slugs: ["socrates-canon-leg-unset"] });
    expect(canon.stderr).toContain("the Canon for project Core[31m Platform's team is not chosen: printing the org Canon alone");
    expect(requests.map((q) => `${q.path}${q.search}`)).toEqual([
      "/v1/linear/issues/ABC-123",
      "/v1/socrates/consult?doc=canon&project=proj_01abc&scope=effective",
    ]);

    requests.length = 0;
    answer = (d) => Response.json(doc(d));
    const prac = await drive(["consult", "--practices", "--issue", "ABC-123"], { format: "json" });
    expect(prac).toMatchObject({ rc: 0, stderr: "" });
    expect(JSON.parse(prac.stdout)).toEqual({ docs: [doc("practices")], unavailable: [], contract_version: "1.0.0" });
    expect(requests.map((q) => `${q.path}${q.search}`)).toEqual([
      "/v1/linear/issues/ABC-123",
      "/v1/socrates/consult?doc=practices&project=proj_01abc",
    ]);
  });

  // admits: integration: an issue with project: null or absent must fail closed with socrates-issue-no-project and zero consult calls so an unassigned issue never silently reads another project's docs.
  it("fails closed with socrates-issue-no-project when the issue has no Linear project", async () => {
    /** When a null project falls back to a bare consult, a single-project org silently returns the wrong project's docs; observed as slug, empty stdout, and zero /v1/socrates/consult requests. */
    issueAnswer = (k) => issueReply(k, null);
    const r = await drive(["consult", "--brief", "--issue", "ABC-123"]);
    expect(r).toMatchObject({ rc: 1, stdout: "", slug: "socrates-issue-no-project" });
    expect(r.stderr).toContain("issue ABC-123 has no Linear project");
    expect(r.stderr).toContain("pass --project <name>");
    expect(requests.map((q) => q.path)).toEqual(["/v1/linear/issues/ABC-123"]);

    requests.length = 0;
    issueAnswer = (k) => Response.json({ issue: { identifier: k }, contract_version: "linear-contract/v1" });
    expect(await drive(["consult", "--practices", "--issue", "ABC-123"])).toMatchObject({ rc: 1, stdout: "", slug: "socrates-issue-no-project" });
    expect(requests.map((q) => q.path)).toEqual(["/v1/linear/issues/ABC-123"]);
  });

  // admits: unit: conflicting scoping flags, invalid issue keys, and secrets in --issue must be refused before any network request leaves the machine; observed via slug and empty request log.
  it("refuses conflicting flags, malformed issue keys, and secrets in --issue with zero requests", async () => {
    /** When --issue conflicts or malformed keys reach the gateway, path traversal or unintended queries cross the wire; when secrets bypass outbound-scan, a token leaks in the URL path. */
    for (const args of [
      ["--brief", "--issue", "ABC-123", "--project", "P"],
      ["--canon", "--issue", "ABC-123", "--team", "ENG"],
      ["--canon", "--issue", "ABC-123", "--org-canon"],
      ["--brief", "--issue", "../etc/passwd"],
      ["--brief", "--issue", "ABC-0"],
      ["--brief", "--issue", "123-456"],
      ["--brief", "--issue", "ABC-123 "],
      ["--brief", "--issue", "notakey"],
    ]) {
      expect(await drive(["consult", ...args])).toMatchObject({ rc: 1, stdout: "", slug: "socrates-flag-required" });
    }
    expect(await drive(["consult", "--brief", "--issue", PAT])).toMatchObject({ rc: 1, stdout: "", slug: "socrates-secret-detected" });
    expect(requests).toEqual([]);
  });

  // admits: integration: gateway errors, mismatched issue replies, and unenrolled resolved projects must fail closed with clear slugs and fixes; observed on stderr, stdout and request log.
  it("maps gateway refusals, bad responses, mismatched identifiers and unenrolled projects cleanly", async () => {
    /** When a 404 issue_not_found, 409 linear_disconnected, HTML 404, or mismatched issue identifier is mishandled, the caller gets a confusing error or another issue's project docs; observed on slug, stderr fix line, and empty stdout. */
    issueAnswer = () => problem(404, "issue_not_found", "No such issue in the org's Linear workspace");
    const notFound = await drive(["consult", "--brief", "--issue", "ABC-999"]);
    expect(notFound).toMatchObject({ rc: 1, stdout: "", slug: "socrates-refused" });
    expect(notFound.stderr).toContain("fix: check the issue key in Linear, or pass --project <name> instead");

    issueAnswer = () => problem(409, "linear_disconnected", "Linear is not connected");
    const disconnected = await drive(["consult", "--brief", "--issue", "ABC-123"]);
    expect(disconnected).toMatchObject({ rc: 1, stdout: "", slug: "socrates-refused" });
    expect(disconnected.stderr).toContain("an org admin reconnects Linear");

    issueAnswer = () => problem(401, "unauthorized", "bad token");
    const unauth = await drive(["consult", "--brief", "--issue", "ABC-123"]);
    expect(unauth).toMatchObject({ rc: 1, stdout: "", slug: "socrates-refused" });
    expect(unauth.stderr).toContain("fix: run 'eris login'");

    issueAnswer = () => new Response("<html>404</html>", { status: 404 });
    const unserved = await drive(["consult", "--brief", "--issue", "ABC-123"]);
    expect(unserved).toMatchObject({ rc: 1, stdout: "", slug: "socrates-bad-response" });
    expect(unserved.stderr).toContain("does not serve /v1/linear/issues/{key}");

    issueAnswer = () => issueReply("ABC-999");
    const wrongIssue = await drive(["consult", "--brief", "--issue", "ABC-123"]);
    expect(wrongIssue).toMatchObject({ rc: 1, stdout: "", slug: "socrates-bad-response" });
    expect(wrongIssue.stderr).toContain("asked for issue ABC-123 and the endpoint answered with issue ABC-999");

    issueAnswer = () => Response.json({ issue: { identifier: "ABC-123", project: { id: "proj_01abc" } }, contract_version: "wrong/v0" });
    expect(await drive(["consult", "--brief", "--issue", "ABC-123"])).toMatchObject({ rc: 1, stdout: "", slug: "socrates-bad-response" });

    // Unenrolled resolved project: consult fails with 404 naming the resolved project label in fix.
    issueAnswer = (k) => issueReply(k, { id: "proj_unenrolled", name: "Unenrolled Lab" });
    answer = () => problem(404, "not_found", 'Project "proj_unenrolled" is not enrolled in Socrates');
    const unenrolled = await drive(["consult", "--brief", "--issue", "ABC-123"]);
    expect(unenrolled).toMatchObject({ rc: 1, stdout: "", slug: "socrates-refused" });
    expect(unenrolled.stderr).toContain('issue ABC-123 belongs to project "Unenrolled Lab"');
  });
});
