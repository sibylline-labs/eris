/**
 * `eris socrates classify`: local rubric scoring with typed HAL override links.
 *
 * Drives the group handler in-process. `fetch` is a stub that records every
 * call, so a test observes that classify never leaves the machine. The
 * endpoint url comes from ERIS_YAKS_URL so the link's href is fixed.
 */

import { describe, expect, it } from "bun:test";
import { join, resolve } from "node:path";
import { CURRENT_RUBRIC } from "eris/socrates-core";
import { runSocrates } from "../plugins/socrates/submit";
import { CliExit } from "../src/cli/ts-verb";

const REPO = resolve(import.meta.dir, "..");
const ENDPOINT = "https://socrates.example";
const fetches: string[] = [];

const CANDIDATE = ["--title", "Errors use problem+json", "--statement", "Every 4xx/5xx is RFC 7807.", "--source", "https://example.com/pr/14"];

/** Every gate passes and the consequence scores at the threshold. */
const PASSING: Record<string, string> = {
  already_recorded: "new",
  end_condition: "none",
  owning_layer: "no-other-owner",
  practice: "what-the-system-is",
  reversibility: "more-than-a-setting",
  premise_basis: "observed",
  consequence: "a-service-contract",
};

const answers = (over: Record<string, string> = {}) => Object.entries({ ...PASSING, ...over }).flatMap(([q, v]) => ["--answer", `${q}=${v}`]);

async function drive(args: string[], opts: { format?: "text" | "json" } = {}) {
  let stdout = "";
  let stderr = "";
  const ctx = {
    erisDir: REPO,
    env: { HOME: join(REPO, ".scratch", "no-such-home"), ERIS_YAKS_URL: ENDPOINT },
    format: opts.format ?? "text",
    stdout: { write: (s: string) => ((stdout += s), true) },
    stderr: { write: (s: string) => ((stderr += s), true) },
  };
  const deps = {
    fetch: (async (input: string | URL | Request) => {
      fetches.push(String(input));
      throw new Error("classify must not call the network");
    }) as unknown as typeof fetch,
  };
  let rc: number;
  try {
    rc = await runSocrates(["classify", ...args], ctx, deps);
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    rc = e.code;
  }
  const slug = stderr.split("\n").find((l) => l.startsWith("slug: "))?.slice("slug: ".length);
  return { rc, stdout, stderr, slug };
}

const json = async (args: string[]) => {
  const r = await drive(args, { format: "json" });
  expect({ rc: r.rc, stderr: r.stderr }).toEqual({ rc: 0, stderr: "" });
  return JSON.parse(r.stdout) as Record<string, unknown>;
};

describe("eris socrates classify", () => {
  // admits: a multi-line decision or practice statement filed past preflight is marked Done and then refuses forever at resolve time; the statement string is runtime data no type or lint rule sees.
  it("refuses a multi-line decision or practice statement and keeps multi-line prd and conflict statements", async () => {
    /** When classify scores a decision or practice statement holding a line break it prints a verdict the submit then files and resolve can never write; observed as rc 1 and slug socrates-candidate-invalid, and rc 0 for prd and conflict. */
    const base = ["--title", "Errors use problem+json", "--source", "https://example.com/pr/14"];
    for (const kind of ["decision", "practice"]) {
      for (const statement of ["Line 1\nLine 2", "Trailing\n", "A\r\nB", "A\u2028B"]) {
        const r = await drive([...base, "--kind", kind, "--statement", statement, ...answers()]);
        expect({ kind, statement, rc: r.rc, slug: r.slug, stdout: r.stdout }).toEqual({ kind, statement, rc: 1, slug: "socrates-candidate-invalid", stdout: "" });
        expect(r.stderr).toContain("single line");
      }
    }
    const prd = await drive(["--kind", "prd", "--title", "PRD — Acme Billing", "--source", "https://docs.example.com/acme/document/billing", "--statement", "Decisions: `ACME-K1`–`ACME-K57`\nConfirmed by: dana"]);
    expect(prd.rc).toBe(0);
    const help = await drive(["--help"]);
    expect(help.stdout).toContain("a decision or practice statement is a");
  });

  it("scores the answers locally and prints the same verdict every time", async () => {
    /** When the verdict depends on anything but the answers and the statement, two agents classifying one candidate disagree. Observed at stdout, byte for byte, with no fetch made. */
    const first = await drive([...CANDIDATE, ...answers()], { format: "json" });
    const second = await drive([...CANDIDATE, ...answers()], { format: "json" });
    expect(first.rc).toBe(0);
    expect(second.stdout).toBe(first.stdout);
    expect(JSON.parse(first.stdout)).toEqual({
      verdict: "load-bearing",
      rubric_version: "rubric@v5",
      score: 3,
      threshold: 3,
      breakdown: { consequence: 3 },
      overrides: [],
      policy_hash: null,
      repo_policy: null,
      next: "submit it: eris socrates submit with the same flags and answers",
      meta: { _links: {} },
    });
    expect((await drive([...CANDIDATE, ...answers()])).stdout).toBe(
      "load-bearing: score 3 of 3 (rubric@v5)\n  policy: rubric defaults\n  next: submit it: eris socrates submit with the same flags and answers\n",
    );
    expect(fetches).toEqual([]);
  });

  it("scores end_condition=formal-acceptance under rubric@v5 without --request", async () => {
    /** When classify does not default to rubric@v5, a formal risk acceptance passed via flags is refused as an unknown answer or stamped v4; observed at the JSON and text verdicts. */
    const waiver = ["--title", "Accept legacy bucket until cutover", "--statement", "The unencrypted legacy bucket is accepted until the AWS cutover.", "--source", "https://example.com/pr/14"];
    const r = await json([...waiver, ...answers({ end_condition: "formal-acceptance" })]);
    expect(r).toMatchObject({ verdict: "load-bearing", rubric_version: "rubric@v5", score: 3, threshold: 3 });
    expect((await drive([...waiver, ...answers({ end_condition: "formal-acceptance" })])).stdout).toContain("load-bearing: score 3 of 3 (rubric@v5)\n");
    const shortcut = await json(["--title", "Shortcut", "--statement", "Use an in-memory map for now until we refactor.", "--source", "https://example.com/pr/14", ...answers({ end_condition: "formal-acceptance" })]);
    expect(shortcut).toMatchObject({ verdict: "rejected", rubric_version: "rubric@v5", gate: "end_condition", feature: "end_condition_wording" });
    expect(fetches).toEqual([]);
  });

  it("says which gate rejected the candidate and why, with a typed override link for that gate", async () => {
    /** When a rejection omits the gate, the reason or the link, the agent cannot tell what failed or how to override it. */
    const r = await json([...CANDIDATE, ...answers({ end_condition: "has-end-condition" })]);
    expect(r).toMatchObject({ verdict: "rejected", rubric_version: "rubric@v5", gate: "end_condition", answer: "has-end-condition" });
    expect(r.reason).toContain("end condition");
    expect(r.meta).toEqual({
      _links: { override: [{ href: `${ENDPOINT}/v1/socrates/classify`, method: "POST", gate: "end_condition", title: "eris socrates classify … --override end_condition=<one-line reason>" }] },
    });
    const text = await drive([...CANDIDATE, ...answers({ end_condition: "has-end-condition" })]);
    expect(text.stdout).toContain("rejected: end_condition (rubric@v5)\n");
    expect(text.stdout).toContain("--override end_condition=<one-line reason>");
  });

  it("names the wording feature when the statement fires a gate the answer passed", async () => {
    /** When a feature-fired rejection reads as the agent's answer, the agent changes a correct answer instead of the statement. */
    const r = await json(["--title", "t", "--statement", "We pin v2 for now.", "--source", "https://example.com/pr/14", ...answers()]);
    expect(r).toMatchObject({ verdict: "rejected", gate: "end_condition", answer: "none", feature: "end_condition_wording" });
    expect(r.reason).toContain("temporary, for now or right now");
  });

  it("bypasses only the gate an override names", async () => {
    /** When an override bypasses more than its gate, one reason waves a candidate past every check. */
    const two = answers({ end_condition: "has-end-condition", owning_layer: "owned-elsewhere" });
    const one = await json([...CANDIDATE, ...two, "--override", "end_condition=the end condition is the PRD's, not this decision's"]);
    expect(one).toMatchObject({ verdict: "rejected", gate: "owning_layer", overrides: [{ gate: "end_condition", reason: "the end condition is the PRD's, not this decision's" }] });
    expect((one.meta as { _links: { override: { gate: string }[] } })._links.override.map((l) => l.gate)).toEqual(["owning_layer"]);
    const both = await json([...CANDIDATE, ...two, "--override", "end_condition=a", "--override", "owning_layer=b"]);
    expect(both).toMatchObject({ verdict: "load-bearing", overrides: [{ gate: "end_condition", reason: "a" }, { gate: "owning_layer", reason: "b" }], meta: { _links: {} } });
  });

  it("refuses an override with no reason, a blank or multi-line one, or a gate it cannot bypass", async () => {
    /** When an override is accepted without a one-line reason, or on a gate that did not reject, the sub-issue's flag carries no why or a bypass nothing asked for. */
    const fired = answers({ end_condition: "has-end-condition" });
    for (const o of ["end_condition", "end_condition=", "end_condition=   ", "end_condition=line one\nline two", `end_condition=${"x".repeat(201)}`]) {
      expect({ o, ...(await drive([...CANDIDATE, ...fired, "--override", o])) }).toMatchObject({ o, rc: 1, stdout: "", slug: "socrates-override-invalid" });
    }
    expect(await drive([...CANDIDATE, ...fired, "--override", "no_such_gate=x"])).toMatchObject({ rc: 1, slug: "socrates-override-invalid" });
    expect(await drive([...CANDIDATE, ...answers({ practice: "how-people-work" }), "--override", "practice=x"])).toMatchObject({ rc: 1, slug: "socrates-override-invalid" });
    expect(await drive([...CANDIDATE, ...fired, "--override", "owning_layer=it does not fail"])).toMatchObject({ rc: 1, slug: "socrates-override-invalid" });
    expect(await drive([...CANDIDATE, ...fired, "--override", "end_condition=a", "--override", "end_condition=b"])).toMatchObject({ rc: 1, slug: "socrates-override-invalid" });
  });

  it("routes a practice and an inferred premise without offering an override", async () => {
    /** When a reroute offers an override, an agent forces a practice into review as a load-bearing decision. */
    expect(await json([...CANDIDATE, ...answers({ practice: "how-people-work" })])).toMatchObject({ verdict: "practice", gate: "practice", route: "practices-doc", meta: { _links: {} } });
    expect(await json([...CANDIDATE, ...answers({ premise_basis: "inferred" })])).toMatchObject({ verdict: "rerouted", gate: "premise_basis", route: "key-assumption", meta: { _links: {} } });
  });

  it("takes the same classify request as JSON", async () => {
    /** When --request and the flags score differently, an agent's verdict depends on which spelling it used. */
    const request = {
      candidate: { kind: "decision", title: "Errors use problem+json", statement: "Every 4xx/5xx is RFC 7807.", source: "https://example.com/pr/14" },
      answers: { ...PASSING, end_condition: "has-end-condition", owning_layer: "owned-elsewhere" },
      overrides: [{ gate: "end_condition", reason: "a" }],
    };
    const viaJson = await drive(["--request", JSON.stringify(request)], { format: "json" });
    const viaFlags = await drive([...CANDIDATE, ...answers(request.answers), "--override", "end_condition=a"], { format: "json" });
    expect(viaJson.rc).toBe(0);
    expect(viaJson.stdout).toBe(viaFlags.stdout);
    expect(await drive(["--request", JSON.stringify({ ...request, rubric_version: "rubric@v9" })])).toMatchObject({ rc: 1, slug: "socrates-candidate-invalid" });
    expect(await drive(["--request", "{not json"])).toMatchObject({ rc: 1, slug: "socrates-candidate-invalid" });
    expect(await drive(["--request", JSON.stringify(request), "--title", "t"])).toMatchObject({ rc: 1, slug: "socrates-flag-required" });
  });

  it("refuses missing, unknown or out-of-enum answers, naming each question's answers", async () => {
    /** When an incomplete answer set scores, a gate the agent skipped silently passes. */
    const missing = await drive([...CANDIDATE, "--answer", "end_condition=none"]);
    expect(missing).toMatchObject({ rc: 1, stdout: "", slug: "socrates-answers-invalid" });
    expect(missing.stderr).toContain("consequence");
    expect(missing.stderr).toContain("a-service-contract");
    expect(await drive([...CANDIDATE, ...answers({ consequence: "huge" })])).toMatchObject({ rc: 1, slug: "socrates-answers-invalid" });
    expect(await drive([...CANDIDATE, ...answers(), "--answer", "vibes=good"])).toMatchObject({ rc: 1, slug: "socrates-answers-invalid" });
    expect(await drive([...CANDIDATE, ...answers(), "--answer", "consequence=a-future-plan"])).toMatchObject({ rc: 1, slug: "socrates-answers-invalid" });
    expect(await drive([...CANDIDATE, ...answers(), "--answer", "consequence"])).toMatchObject({ rc: 1, slug: "socrates-answers-invalid" });
    expect(await drive(["--statement", "s", ...answers()])).toMatchObject({ rc: 1, slug: "socrates-flag-required" });
    expect(fetches).toEqual([]);
  });

  it("gives a prd or conflict candidate its kind as the verdict, never a rubric score", async () => {
    /** When a PRD is scored as a decision, the owning-layer gate rejects it (the PRD owns it) and the one entry a PRD should file as never is. */
    const prd = ["--kind", "prd", "--title", "PRD — Acme Billing", "--source", "https://docs.example.com/acme/document/billing", "--statement", "Decisions: `ACME-K1`–`ACME-K57`\nConfirmed by: dana"];
    expect(await json(prd)).toEqual({
      verdict: "prd",
      rubric_version: "rubric@v5",
      route: "review-issue",
      reason: "files as one review issue: PRD authored: PRD — Acme Billing",
      overrides: [],
      next: "submit it: eris socrates submit --kind prd with the same flags",
      meta: { _links: {} },
    });
    const conflict = ["--kind", "conflict", "--title", "Two sources disagree", "--source", "https://example.com/pr/14", "--statement", "S.\n\nAuthoritative sites:\n- `ACME-K11` in [Doc](https://docs.example.com/a)\n- [Code](https://code.example.com/b)"];
    expect((await drive(conflict)).stdout).toBe("conflict: one review issue (rubric@v5) -> review-issue\n  why: files as one review issue: Two sources disagree\n  next: submit it: eris socrates submit --kind conflict with the same flags\n");
    expect(await drive([...conflict.slice(0, -1), "S. with no sites"])).toMatchObject({ rc: 1, stdout: "", slug: "socrates-candidate-invalid" });
    expect(await drive([...prd, ...answers()])).toMatchObject({ rc: 1, slug: "socrates-answers-invalid" });
    expect(await drive([...prd, "--override", "end_condition=a"])).toMatchObject({ rc: 1, slug: "socrates-override-invalid" });
    expect(fetches).toEqual([]);
  });
});

describe("eris socrates classify steers the agent", () => {
  // admits: the help is the only place an agent learns what each answer means (the skills may not restate it); no type reaches help text.
  it("states every rubric question in --help, next to its answers", async () => {
    /** When the help lists only answer ids, an agent picks `setting-level` or `inferred` without the question it answers, and the verdict is noise. Observed as a question's prompt missing from stdout. */
    const r = await drive(["--help"]);
    expect(r.rc).toBe(0);
    const missing = Object.entries(CURRENT_RUBRIC.questions).filter(([id, q]) => !r.stdout.includes(`${id}: ${q.prompt}`)).map(([id]) => id);
    expect(missing).toEqual([]);
  });

  // admits: boundary-io: classify --help is the CLI surface clarifying owning_layer=owned-elsewhere without mutating a frozen rubric; no type or lint inspects help-text semantics.
  it("clarifies owning_layer ownership and statement vs evidence in --help", async () => {
    /** When --help omits the distinction between pre-existing external owners and a PR's own code/tests/docs/new primitives or PRD refinements, capture agents misclassify PR decisions as owned-elsewhere; observed in stdout of `classify --help`. */
    const r = await drive(["--help"]);
    expect(r.rc).toBe(0);
    const help = r.stdout.replace(/\s+/g, " ");
    expect(help).toContain("owning_layer=owned-elsewhere applies only when a separate, pre-existing layer");
    expect(help).toContain("never this PR's own new code, docs, unit tests, newly built primitives");
    expect(help).toContain("design refinements made while implementing a PRD");
    expect(help).toContain("in --evidence");
  });

  // admits: the next step is steering the thin skills leave to the CLI; a wrong or missing line sends a candidate to the wrong doc or files noise, and no type sees the wording.
  it("says what to do next for every verdict, in text and JSON", async () => {
    /** When a verdict carries no next step, a practice files as a decision, and a rejected or not-load-bearing candidate is submitted anyway. Observed as the `next:` line or the JSON `next` field. */
    const cases: [string[], RegExp][] = [
      [[...CANDIDATE, ...answers()], /^submit it: eris socrates submit with the same flags and answers$/],
      [[...CANDIDATE, ...answers({ premise_basis: "inferred" })], /^submit it: eris socrates submit with the same flags and answers$/],
      [[...CANDIDATE, ...answers({ practice: "how-people-work" })], /^submit it as a practice: eris socrates submit --kind practice with the same flags and answers$/],
      [[...CANDIDATE, ...answers({ consequence: "nothing-beyond-this-change" })], /^not filed: submit it only if your user asked for it to be logged$/],
      [[...CANDIDATE, ...answers({ end_condition: "has-end-condition" })], /^not filed: override end_condition only when your user explicitly asked for this to be logged, quoting them as the reason$/],
      [["--kind", "conflict", "--title", "Two sources disagree", "--source", "https://example.com/pr/14", "--statement", "S.\n\nAuthoritative sites:\n- `ACME-K11` in [Doc](https://docs.example.com/a)\n- [Code](https://code.example.com/b)"], /^submit it: eris socrates submit --kind conflict with the same flags$/],
    ];
    for (const [args, next] of cases) {
      const j = await json(args);
      expect({ verdict: j.verdict, next: j.next }).toEqual({ verdict: j.verdict, next: expect.stringMatching(next) });
      const text = (await drive(args)).stdout.trimEnd().split("\n");
      expect({ verdict: j.verdict, last: text.at(-1) }).toEqual({ verdict: j.verdict, last: `  next: ${j.next as string}` });
    }
    expect(fetches).toEqual([]);
  });

  // admits: when classify passes a title over 80 chars, multi-line, or holding an unbackticked dotted token, the agent gets `next: submit it` locally and is refused at submit; runtime string rules are invisible to tsc and ast-grep.
  it("refuses titles the submit endpoint refuses, states the rules in --help, and accepts the advised fixes", async () => {
    /** When classify accepts a title over 80 chars, multi-line, or with an unbackticked dotted token, the caller scores load-bearing locally and loses the candidate on submit. Observed at the exit code, slug, fix line, and --help. */
    const prdStmt = "Decisions: `ACME-K1`–`ACME-K2`\nConfirmed by: dana";
    const bad: [string, string[], RegExp][] = [
      ["decision over 80 chars", ["--title", "x".repeat(81), "--statement", "Every 4xx is RFC 7807.", "--source", "https://example.com/pr/14", ...answers()], /<= 80 characters/],
      ["practice over 80 chars", ["--kind", "practice", "--title", "y".repeat(82), "--statement", "Plans precede code.", "--source", "https://example.com/pr/14", ...answers({ practice: "how-people-work" })], /<= 80 characters/],
      ["prd over 66 chars", ["--kind", "prd", "--title", "z".repeat(67), "--statement", prdStmt, "--source", "https://docs.example.com/acme/billing"], /<= 66 characters/],
      ["unbackticked dotted identifier", ["--title", "Routes declare staticData.page as canvas", "--statement", "Every 4xx is RFC 7807.", "--source", "https://example.com/pr/14", ...answers()], /backticks/],
      ["unbackticked file path", ["--title", "Document slugs in docs/ERRORS.md", "--statement", "Every 4xx is RFC 7807.", "--source", "https://example.com/pr/14", ...answers()], /backticks/],
      ["multi-line title", ["--title", "Line one\nLine two", "--statement", "Every 4xx is RFC 7807.", "--source", "https://example.com/pr/14", ...answers()], /single-line/],
      ["trailing newline title", ["--title", "Trailing newline\n", "--statement", "Every 4xx is RFC 7807.", "--source", "https://example.com/pr/14", ...answers()], /single-line/],
      [
        "--request with unbackticked dotted token",
        ["--request", JSON.stringify({ candidate: { kind: "decision", title: "Call HeraCli.verb for commands", statement: "Every 4xx is RFC 7807.", source: "https://example.com/pr/14" }, answers: PASSING })],
        /backticks/,
      ],
    ];
    for (const [label, args, fixRe] of bad) {
      const r = await drive(args);
      expect({ label, rc: r.rc, slug: r.slug, stdout: r.stdout }).toEqual({ label, rc: 1, slug: "socrates-candidate-invalid", stdout: "" });
      expect({ label, stderr: r.stderr }).toEqual({ label, stderr: expect.stringMatching(fixRe) });
    }

    const help = await drive(["--help"]);
    expect(help.stdout).toContain("<= 80 chars");
    expect(help.stdout).toContain("backticks");

    // Round-trip survival: applying each advised fix (80 chars, 66-char prd, backticks, markdown link, single line) passes.
    expect(await json(["--title", "x".repeat(80), "--statement", "Every 4xx is RFC 7807.", "--source", "https://example.com/pr/14", ...answers()])).toMatchObject({
      verdict: "load-bearing",
      rubric_version: CURRENT_RUBRIC.version,
    });
    expect(await json(["--kind", "prd", "--title", "z".repeat(66), "--statement", prdStmt, "--source", "https://docs.example.com/acme/billing"])).toMatchObject({
      verdict: "prd",
      rubric_version: CURRENT_RUBRIC.version,
    });
    expect(await json(["--title", "Routes declare `staticData.page` as canvas", "--statement", "Every 4xx is RFC 7807.", "--source", "https://example.com/pr/14", ...answers()])).toMatchObject({
      verdict: "load-bearing",
    });
    expect(await json(["--title", "See [ERRORS.md](https://example.com/docs) for slugs", "--statement", "Every 4xx is RFC 7807.", "--source", "https://example.com/pr/14", ...answers()])).toMatchObject({
      verdict: "load-bearing",
    });
    expect(fetches).toEqual([]);
  });

  // admits: boundary-io: eris socrates classify --kind prd must accept Url-valid ()<> in --source while refusing invalid --source and bracketed PRD --title with field-accurate errors instead of blaming the prd statement; CLI parsing, Zod validation, and rendering interact only at runtime.
  it("accepts ()<> in --source for --kind prd and never blames the prd statement for invalid --source or bracketed --title", async () => {
    const prdStmt = "Decisions: `ACME-K1`–`ACME-K2`\nConfirmed by: dana";
    expect(
      await json([
        "--kind",
        "prd",
        "--title",
        "PRD — Problem Details",
        "--statement",
        prdStmt,
        "--source",
        "https://en.wikipedia.org/wiki/Problem_details_(HTTP)?q=<a>",
      ]),
    ).toMatchObject({
      verdict: "prd",
      route: "review-issue",
    });

    const badSource = await drive([
      "--kind",
      "prd",
      "--title",
      "PRD — Problem Details",
      "--statement",
      prdStmt,
      "--source",
      "https://example.com/a b",
    ]);
    expect({ rc: badSource.rc, slug: badSource.slug }).toEqual({ rc: 1, slug: "socrates-candidate-invalid" });
    expect(badSource.stderr).toContain("candidate.source");
    expect(badSource.stderr).not.toContain("prd statement");

    const badTitle = await drive([
      "--kind",
      "prd",
      "--title",
      "PRD [draft]",
      "--statement",
      prdStmt,
      "--source",
      "https://docs.example.com/acme/billing",
    ]);
    expect({ rc: badTitle.rc, slug: badTitle.slug }).toEqual({ rc: 1, slug: "socrates-candidate-invalid" });
    expect(badTitle.stderr).toContain("--title");
    expect(badTitle.stderr).not.toContain("prd statement");
    expect(fetches).toEqual([]);
  });

  // admits: boundary-io: eris socrates classify --kind prd must refuse odd trailing-backslash --title, trailing-backslash --source, and C0/DEL --source locally with field-accurate errors instead of emitting broken CommonMark or blaming the prd statement; CLI parsing, Zod validation, and title checks interact only at runtime.
  it("refuses odd trailing-backslash --title and backslash or C0/DEL --source without blaming the prd statement", async () => {
    const prdStmt = "Decisions: `ACME-K1`–`ACME-K2`\nConfirmed by: dana";

    expect(
      await json([
        "--kind",
        "prd",
        "--title",
        "PRD — Foo\\\\",
        "--statement",
        prdStmt,
        "--source",
        "https://docs.example.com/acme/billing",
      ]),
    ).toMatchObject({ verdict: "prd", route: "review-issue" });

    for (const oddTitle of ["PRD — Foo\\", "PRD — Foo\\\\\\", "PRD — Foo\\ "]) {
      const badTitle = await drive(["--kind", "prd", "--title", oddTitle, "--statement", prdStmt, "--source", "https://docs.example.com/acme/billing"]);
      expect({ oddTitle, rc: badTitle.rc, slug: badTitle.slug }).toEqual({ oddTitle, rc: 1, slug: "socrates-candidate-invalid" });
      expect(badTitle.stderr).toContain("--title");
      expect(badTitle.stderr).not.toContain("prd statement");
    }

    for (const badUrl of ["https://example.com/foo\\", "https://example.com/\u0000nul", "https://example.com/\u0007bell", "https://example.com/\u007fdel"]) {
      const badSource = await drive(["--kind", "prd", "--title", "PRD — Foo", "--statement", prdStmt, "--source", badUrl]);
      expect({ badUrl, rc: badSource.rc, slug: badSource.slug }).toEqual({ badUrl, rc: 1, slug: "socrates-candidate-invalid" });
      expect(badSource.stderr).toContain("candidate.source");
      expect(badSource.stderr).not.toContain("prd statement");
    }
    expect(fetches).toEqual([]);
  });

  // admits: boundary-io: eris socrates classify --kind prd must refuse unmatched backticks and <...> in --title on --title itself and raw backticks in --source on candidate.source without blaming the prd statement while accepting balanced code spans; CLI parsing, Zod Url, and title checks interact only at runtime.
  it("refuses unmatched backticks and <...> in PRD --title and backticks in --source without blaming the prd statement", async () => {
    const prdStmt = "Decisions: `ACME-K1`–`ACME-K2`\nConfirmed by: dana";

    expect(
      await json([
        "--kind",
        "prd",
        "--title",
        "PRD — `v2`",
        "--statement",
        prdStmt,
        "--source",
        "https://docs.example.com/acme/billing",
      ]),
    ).toMatchObject({ verdict: "prd", route: "review-issue" });

    for (const badTitle of ["PRD `1", "PRD \\`1`", "PRD ``1`", "<http://localhost>", "<mailto:a@b>", '<a href="#">x</a>']) {
      const res = await drive(["--kind", "prd", "--title", badTitle, "--statement", prdStmt, "--source", "https://docs.example.com/acme/billing"]);
      expect({ badTitle, rc: res.rc, slug: res.slug }).toEqual({ badTitle, rc: 1, slug: "socrates-candidate-invalid" });
      expect(res.stderr).toContain("--title");
      expect(res.stderr).not.toContain("prd statement");
    }

    for (const badUrl of ["https://example.com/a`1", "https://ex`ample.com/a", "https://example.com`1"]) {
      const res = await drive(["--kind", "prd", "--title", "PRD — Foo", "--statement", prdStmt, "--source", badUrl]);
      expect({ badUrl, rc: res.rc, slug: res.slug }).toEqual({ badUrl, rc: 1, slug: "socrates-candidate-invalid" });
      expect(res.stderr).toContain("candidate.source");
      expect(res.stderr).not.toContain("prd statement");
    }
    expect(fetches).toEqual([]);
  });
});
