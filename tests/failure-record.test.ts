/**
 * The JSON failure record (docs/OUTPUT-CONTRACT.md#41-the-json-failure-record),
 * driven through `main` with a fixture plugin whose verbs end every way a verb
 * can end. The real verbs are held at the process seam by
 * tests/output-contract.test.ts.
 */

import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { composeCli } from "../src/cli/compose";
import { CliExit, definePlugin, groupArgs, renderFailureBlock, type VerbHandler } from "../src/cli/plugin";
import { REGISTRY, subsOf } from "../src/cli/registry";
import { defaultCli, HANDLERS, main, type MainOptions } from "../src/main";
import { REPO } from "./helpers/blackbox";

setDefaultTimeout(60_000);

const OWN_JSON = [{ name: "--json", takesValue: false, summary: "A test flag" }] as const;

const ends = definePlugin({
  name: "ends",
  rows: {
    ends: { impl: "ts", summary: "A fixture whose verbs fail in different ways" },
    "ends blocked": { summary: "A slugged block, exit 3", json: true },
    "ends payload": { summary: "Its payload, then a block", json: true },
    "ends noop": { summary: "Exit 2 with a warning only", json: true },
    "ends warned": { summary: "Exit 0 after an ERROR line from a child", json: true },
    "ends crash": { summary: "Throws", json: true },
    "ends closed": { summary: "Throws a closed pipe", json: true },
    "ends own": { summary: "Declares --json as its rendering", json: true, flags: OWN_JSON },
    "ends other": { summary: "Declares --json for something else", flags: OWN_JSON },
  },
  handlers: { ends: async () => handler },
});

const BLOCK = renderFailureBlock({ slug: "ends-badly", what: "it ended badly", fix: "do this:\n  then: this" }, REPO);

const handler: VerbHandler = async (args, ctx) => {
  const g = groupArgs(ends.rows, "ends", args);
  switch (g.kind === "sub" ? g.sub : "") {
    case "payload":
      ctx.stdout.write('{"checks":[]}\n');
      break;
    case "noop":
      ctx.stderr.write("WARN nothing to do\n");
      return 2;
    case "warned":
      ctx.stderr.write("ERROR a child said so\n");
      return 0;
    case "crash":
      throw new Error("a defect\nover two lines");
    case "closed":
      throw Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
  }
  ctx.stderr.write("INFO first\n");
  ctx.stderr.write(BLOCK);
  ctx.stderr.write("INFO last\n");
  throw new CliExit(3);
};

const cli = composeCli(REGISTRY, HANDLERS, [ends]);

async function run(argv: string[], opts: MainOptions = { cli }) {
  const got = { rc: null as number | null, threw: null as string | null, stdout: "", stderr: "" };
  await main(argv, { _ERIS_SHIM_DIR: REPO, PATH: process.env.PATH, HOME: process.env.HOME }, {
    ...opts,
    stdout: { write: (s: string) => ((got.stdout += s), true) },
    stderr: { write: (s: string) => ((got.stderr += s), true) },
  }).then(
    (rc) => (got.rc = rc),
    (e: Error) => (got.threw = e.message),
  );
  return got;
}

const RECORD = {
  error: {
    slug: "ends-badly",
    reason: "it ended badly",
    fix: "do this:\n  then: this",
    docs: "https://github.com/sibylline-labs/eris/blob/main/docs/ERRORS.md#ends-badly",
  },
};

describe("a failure under --output json", () => {
  it("adds the block's record to stdout and changes neither stderr nor the exit code", async () => {
    /** When the record costs a consumer the stderr block it already parses, or moves the exit code, the callers that work today break; observed against the same verb in text. */
    const text = await run(["ends", "blocked"]);
    expect(text).toEqual({ rc: 3, threw: null, stdout: "", stderr: `INFO first\n${BLOCK}INFO last\n` });
    const json = await run(["ends", "blocked", "--output", "json"]);
    expect(json).toEqual({ ...text, stdout: json.stdout });
    expect(json.stdout.endsWith("}\n")).toBe(true);
    expect(JSON.parse(json.stdout)).toEqual(RECORD);
  });

  it("prints no second document after a payload", async () => {
    /** When a gating verb (`eris doctor`, `--strict`) prints its report and then fails, a record after it makes stdout two documents. */
    expect(await run(["--json", "ends", "payload"])).toMatchObject({ rc: 3, stdout: '{"checks":[]}\n' });
  });

  it.each([["noop", 2], ["warned", 0]] as const)("%s is not a failure: no record", async (verb, rc) => {
    /** When a no-op exit or a passing run is answered with an error record, a script reports an incident that did not happen. */
    expect(await run(["--json", "ends", verb])).toMatchObject({ rc, stdout: "" });
  });

  it("answers a crash with its message, and still throws it to the entry", async () => {
    /** When only refusals are answered, a defect is the one failure a JSON caller cannot read. */
    const r = await run(["--json", "ends", "crash"]);
    expect(r.threw).toBe("a defect\nover two lines");
    expect(JSON.parse(r.stdout)).toEqual({ error: { slug: null, reason: r.threw, fix: null, docs: null } });
    expect(await run(["--json", "ends", "closed"])).toMatchObject({ threw: "write EPIPE", stdout: "" });
  });

  it("answers a verb's own --json when that verb renders JSON, and only then", async () => {
    /** When a verb's own `--json` is ignored its caller gets no reason; when any flag of that name counts, a text verb that reads a value as JSON starts printing records. */
    expect(JSON.parse((await run(["ends", "own", "--json"])).stdout)).toEqual(RECORD);
    expect(await run(["ends", "own"])).toMatchObject({ rc: 3, stdout: "" });
    expect(await run(["ends", "other", "--json"])).toMatchObject({ rc: 3, stdout: "" });
  });
});

describe("an unknown word under a group", () => {
  const groups = Object.keys(defaultCli().registry).filter((p) => {
    const row = defaultCli().registry[p]!;
    return subsOf(p, defaultCli().registry).length > 0 && row.pos === undefined && row.flags === undefined;
  });

  it.each(groups.flatMap((g) => [[g, []], [g, ["--help"]]] as [string, string[]][]))("eris --json %s frobnicate %j is one record naming the word", async (group, rest) => {
    /** When a group's dispatcher answers an unknown sub with its usage text, or exits 0, letting unknown words past the allow-list hands that text to a parser; every composed group is asked. */
    const r = await run(["--json", ...group.split(" "), "frobnicate", ...rest], {});
    expect(r.rc).toBeGreaterThan(0);
    const { error } = JSON.parse(r.stdout) as typeof RECORD;
    expect(error.reason).toContain("frobnicate");
    expect(error.reason).not.toContain("has no JSON rendering");
  });
});
