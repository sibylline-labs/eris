/** `eris socrates export-review`, driven in-process against the fake Socrates endpoint. */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { socratesFake, type SocratesFake } from "./helpers/socrates-fake";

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
});
