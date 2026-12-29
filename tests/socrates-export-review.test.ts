/** `eris socrates export-review`, driven in-process against the fake Socrates endpoint. */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { socratesFake, TOKEN, type SocratesFake } from "./helpers/socrates-fake";

const consult = (doc: string, markdown: string) =>
  Response.json({ doc, title: doc, url: `https://docs.example.com/${doc}`, markdown, fetched_at: "2026-11-04T12:00:00.000Z", contract_version: "1.0.0" });
const MARKDOWN = "## Current\n\n* Use problem+json\n  * Every error body is RFC 7807.\n  * superseded-by: -\n";

let fake: SocratesFake;
beforeEach(() => {
  fake = socratesFake();
});
afterEach(() => fake.cleanup());

/** The fake answers every other route with `submit`, so one reply per consult is queued there. */
const serve = (...replies: Response[]) => {
  fake.answer.submit = () => replies.shift()!;
};

describe("eris socrates export-review", () => {
  // admits: CI regeneration rewrites an unchanged file or drops the human text; observed on disk, stderr and the requests sent.
  it("writes --out once and leaves it alone on the next run", async () => {
    const path = fake.file("REVIEW.md", "Human rule.\n");
    serve(consult("canon", MARKDOWN), consult("lbd", MARKDOWN), consult("canon", MARKDOWN), consult("lbd", MARKDOWN));
    const args = ["export-review", "--project", "P", "--out", "REVIEW.md"];
    expect(await fake.drive(args)).toMatchObject({ rc: 0, stdout: "", stderr: "wrote REVIEW.md\n" });
    const written = readFileSync(path, "utf8");
    expect(written).toStartWith("Human rule.\n\n<!-- socrates-review:begin -->\n");
    expect(written).toContain("- **Use problem+json**\n  - Every error body is RFC 7807.");
    expect(await fake.drive(args)).toMatchObject({ rc: 0, stderr: "unchanged REVIEW.md\n" });
    expect(readFileSync(path, "utf8")).toBe(written);
    expect(fake.calls.slice(0, 2).map((c) => c.search)).toEqual(["doc=canon&project=P", "doc=lbd&project=P"]);
  });

  // admits: a missing project or an outage rewrites REVIEW.md with Canon alone; observed at the exit code and the absent file.
  it("writes nothing when the decisions doc is refused", async () => {
    serve(consult("canon", MARKDOWN), Response.json({ type: "urn:hera:error:not_found", title: "not_found", status: 404, detail: "A project is required", code: "not_found" }, { status: 404, headers: { "content-type": "application/problem+json" } }));
    expect(await fake.drive(["export-review", "--out", "REVIEW.md"])).toMatchObject({ rc: 1, stdout: "", slug: "socrates-refused" });
    expect(existsSync(join(fake.cwd, "REVIEW.md"))).toBe(false);
  });

  // admits: an agent syncing criteria gets markdown or other keys than the review tool's; observed on stdout.
  it("prints criteria records under --output json", async () => {
    serve(consult("canon", MARKDOWN), consult("lbd", "## Current\n\n(none)\n"));
    const r = await fake.drive(["export-review"], { format: "json" });
    expect(JSON.parse(r.stdout)).toEqual({ criteria: [{ name: "Org Canon", instructions: expect.stringContaining("Use problem+json") }], omitted: 0 });
  });

  // admits: boundary-io: a CI drift check that writes the file, or passes on a stale or missing REVIEW.md, lets criteria drift from Canon unnoticed; observed at the exit code, the slug and the file's bytes on disk.
  it("--check exits 0 on a fresh file, 1 socrates-export-drifted on a stale or missing one, and never writes", async () => {
    const args = ["export-review", "--project", "P", "--out", "REVIEW.md", "--check"];
    serve(consult("canon", MARKDOWN), consult("lbd", MARKDOWN));
    expect(await fake.drive(args.slice(0, -1))).toMatchObject({ rc: 0 });
    const path = join(fake.cwd, "REVIEW.md");
    const fresh = readFileSync(path, "utf8");
    serve(consult("canon", MARKDOWN), consult("lbd", MARKDOWN));
    expect(await fake.drive(args)).toMatchObject({ rc: 0, stdout: "", stderr: "fresh REVIEW.md\n" });

    const stale = fresh.replace("Every error body is RFC 7807.", "Every error body is plain text.");
    writeFileSync(path, stale);
    serve(consult("canon", MARKDOWN), consult("lbd", MARKDOWN));
    expect(await fake.drive(args)).toMatchObject({ rc: 1, stdout: "", slug: "socrates-export-drifted" });
    expect(readFileSync(path, "utf8")).toBe(stale);

    const unmarked = "Human rule only.\n";
    writeFileSync(path, unmarked);
    serve(consult("canon", MARKDOWN), consult("lbd", MARKDOWN));
    expect(await fake.drive(args)).toMatchObject({ rc: 1, slug: "socrates-export-drifted" });
    expect(readFileSync(path, "utf8")).toBe(unmarked);

    rmSync(path);
    serve(consult("canon", MARKDOWN), consult("lbd", MARKDOWN));
    expect(await fake.drive(args)).toMatchObject({ rc: 1, slug: "socrates-export-drifted" });
    expect(existsSync(path)).toBe(false);
  });

  // admits: boundary-io: --check with nothing to compare against prints the block and exits 0, which a CI step reads as in sync; observed as the usage failure before any request.
  it("--check without --out is refused before any request", async () => {
    expect(await fake.drive(["export-review", "--check"])).toMatchObject({ rc: 1, stdout: "", slug: "socrates-flag-required" });
    expect(fake.calls).toHaveLength(0);
  });

  // admits: boundary-io: --public must write a deterministic scrubbed block that passes --public --check, fail --check without --public (and vice versa so a private repo cannot silently accept a scrubbed block), and carry --public in its drift fix line; observed on disk, exit codes, stderr and --output json.
  it("--public writes a scrubbed REVIEW.md that passes --public --check and mismatches an unscrubbed --check", async () => {
    const hash = ["0a1b", "2c3d"].join("");
    const issue = ["ENG", "77"].join("-");
    const req = ["PRD", "4"].join("-");
    const url = ["https://", "linear", ".app/acme/issue/", issue].join("");
    const md = `## Current\n\n* ${req}: enforce fail-closed checks\n  * Refuse unknown inputs (see [${issue}](${url})).\n  * superseded-by: -\n  * hash: ${hash}\n`;
    const pubArgs = ["export-review", "--project", "P", "--public", "--out", "REVIEW.md"];

    serve(consult("canon", md), consult("lbd", "## Current\n\n(none)\n"));
    expect(await fake.drive(pubArgs)).toMatchObject({ rc: 0, stdout: "", stderr: "wrote REVIEW.md\n" });
    const written = readFileSync(join(fake.cwd, "REVIEW.md"), "utf8");
    expect(written).toContain("Generated by `eris socrates export-review --public`.");
    expect(written).toContain("- **enforce fail-closed checks**\n");
    expect(written).not.toContain(hash);
    expect(written).not.toContain(issue);
    expect(written).not.toContain(req);
    expect(written).not.toContain(url);

    // --public --check passes on the scrubbed file.
    serve(consult("canon", md), consult("lbd", "## Current\n\n(none)\n"));
    expect(await fake.drive([...pubArgs, "--check"])).toMatchObject({ rc: 0, stdout: "", stderr: "fresh REVIEW.md\n" });

    // --check without --public fails closed against a scrubbed file.
    serve(consult("canon", md), consult("lbd", "## Current\n\n(none)\n"));
    expect(await fake.drive(["export-review", "--project", "P", "--out", "REVIEW.md", "--check"])).toMatchObject({
      rc: 1,
      slug: "socrates-export-drifted",
    });

    // --public --check fails closed against a private (unscrubbed) file and names --public in its fix line.
    serve(consult("canon", md), consult("lbd", "## Current\n\n(none)\n"));
    expect(await fake.drive(["export-review", "--project", "P", "--out", "REVIEW.md"])).toMatchObject({ rc: 0 });
    serve(consult("canon", md), consult("lbd", "## Current\n\n(none)\n"));
    const drifted = await fake.drive([...pubArgs, "--check"]);
    expect(drifted).toMatchObject({ rc: 1, slug: "socrates-export-drifted" });
    expect(drifted.stderr).toContain("eris socrates export-review --public --out REVIEW.md");

    // --public --output json emits scrubbed criteria.
    serve(consult("canon", md), consult("lbd", "## Current\n\n(none)\n"));
    const json = await fake.drive(["export-review", "--project", "P", "--public"], { format: "json" });
    expect(json.rc).toBe(0);
    const parsed = JSON.parse(json.stdout) as { criteria: { name: string; instructions: string }[]; omitted: number };
    expect(parsed.criteria[0]!.instructions).toContain("enforce fail-closed checks");
    expect(parsed.criteria[0]!.instructions).not.toContain(hash);
    expect(parsed.criteria[0]!.instructions).not.toContain(issue);
  });

  // admits: boundary-io: a stub-enrolled project with no lbd doc in Linear yet returns HTTP 404 (socrates_doc_not_found) and previously aborted export-review with exit 1 instead of warning and exporting Canon; observed via a real loopback HTTP server across text, --out, --check, and json outputs, plus fail-closed refusals on missing canon and non-missing-doc errors.
  it("warns and exports Canon alone over loopback HTTP when the lbd doc is not created yet, while failing closed otherwise", async () => {
    const docNotFound = () =>
      Response.json(
        {
          type: "urn:hera:error:not_found",
          title: "not_found",
          status: 404,
          detail: "The org has no such doc in Linear yet (socrates_doc_not_found)",
          code: "not_found",
        },
        { status: 404, headers: { "content-type": "application/problem+json" } },
      );

    let mode: "missing-lbd" | "missing-canon" | "lbd-503" | "lbd-code" = "missing-lbd";
    const requests: string[] = [];
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const url = new URL(req.url);
        requests.push(`${url.pathname}${url.search}`);
        const doc = url.searchParams.get("doc");
        if (mode === "missing-canon" && doc === "canon") return docNotFound();
        if (mode === "missing-lbd" && doc === "lbd") return docNotFound();
        if (mode === "lbd-code" && doc === "lbd") {
          return Response.json(
            {
              type: "urn:hera:error:not_found",
              title: "not_found",
              status: 404,
              detail: "The org has no such doc in Linear yet",
              code: "socrates_doc_not_found",
            },
            { status: 404, headers: { "content-type": "application/problem+json" } },
          );
        }
        if (mode === "lbd-503" && doc === "lbd") {
          return Response.json(
            {
              type: "urn:hera:error:service_unavailable",
              title: "service_unavailable",
              status: 503,
              detail: "Linear is temporarily unavailable",
              code: "service_unavailable",
            },
            { status: 503, headers: { "content-type": "application/problem+json" } },
          );
        }
        return consult(doc ?? "canon", MARKDOWN);
      },
    });
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const env = { HOME: fake.home, ERIS_YAKS_URL: baseUrl, ERIS_YAKS_TOKEN: TOKEN };
    try {
      const args = ["export-review", "--project", "StubProject", "--out", "REVIEW.md"];
      // Drive through runSocrates with real fetch against the loopback server.
      const driveReal = async (cmdArgs: string[], format: "text" | "json" = "text") => {
        let stdout = "";
        let stderr = "";
        const { runSocrates } = await import("../plugins/socrates/submit");
        const { CliExit } = await import("../src/cli/ts-verb");
        let rc: number;
        try {
          rc = await runSocrates(
            cmdArgs,
            {
              erisDir: process.cwd(),
              env,
              format,
              stdout: { write: (s: string) => ((stdout += s), true) },
              stderr: { write: (s: string) => ((stderr += s), true) },
            },
            { home: fake.home, cwd: fake.cwd },
          );
        } catch (e) {
          if (!(e instanceof CliExit)) throw e;
          rc = e.code;
        }
        const slug = stderr.split("\n").find((l) => l.startsWith("slug: "))?.slice("slug: ".length);
        return { rc, stdout, stderr, slug };
      };

      const written = await driveReal(args);
      expect(written).toMatchObject({ rc: 0, stdout: "", slug: "socrates-doc-unavailable" });
      expect(written.stderr).toContain("WARN lbd is unavailable");
      expect(written.stderr).toContain("socrates_doc_not_found");
      expect(written.stderr).toContain("wrote REVIEW.md\n");
      const content = readFileSync(join(fake.cwd, "REVIEW.md"), "utf8");
      expect(content).toContain("### Org Canon");
      expect(content).toContain("- **Use problem+json**");
      expect(content).toContain("### Load-bearing decisions\n\n(none)\n");

      const checked = await driveReal([...args, "--check"]);
      expect(checked).toMatchObject({ rc: 0, stdout: "", slug: "socrates-doc-unavailable" });
      expect(checked.stderr).toContain("fresh REVIEW.md\n");

      const json = await driveReal(["export-review", "--project", "StubProject"], "json");
      expect(json).toMatchObject({ rc: 0, slug: "socrates-doc-unavailable" });
      expect(JSON.parse(json.stdout)).toEqual({
        criteria: [{ name: "Org Canon", instructions: expect.stringContaining("Use problem+json") }],
        omitted: 0,
      });

      mode = "lbd-code";
      const byCode = await driveReal(["export-review", "--project", "StubProject"]);
      expect(byCode).toMatchObject({ rc: 0, slug: "socrates-doc-unavailable" });
      expect(byCode.stdout).toContain("### Org Canon");
      expect(byCode.stdout).toContain("### Load-bearing decisions\n\n(none)\n");

      rmSync(join(fake.cwd, "REVIEW.md"));
      mode = "missing-canon";
      const noCanon = await driveReal(args);
      expect(noCanon).toMatchObject({ rc: 1, stdout: "", slug: "socrates-refused" });
      expect(existsSync(join(fake.cwd, "REVIEW.md"))).toBe(false);

      mode = "lbd-503";
      const outage = await driveReal(args);
      expect(outage).toMatchObject({ rc: 1, stdout: "", slug: "socrates-refused" });
      expect(existsSync(join(fake.cwd, "REVIEW.md"))).toBe(false);

      expect(requests.slice(0, 2)).toEqual([
        "/v1/socrates/consult?doc=canon&project=StubProject",
        "/v1/socrates/consult?doc=lbd&project=StubProject",
      ]);
    } finally {
      server.stop(true);
    }
  });
});
