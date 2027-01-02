/**
 * `eris socrates resolve` with no Epic: one POST of the sweep request per call, repeated while the
 * endpoint says more remain, and one line per Epic printed.
 *
 * Drives the group handler in-process against a loopback `Bun.serve` standing in for the endpoint,
 * so every request crosses real HTTP. The token is assembled at runtime so no literal trips a
 * secret scanner.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { join, resolve } from "node:path";
import { runSocrates } from "../plugins/socrates/submit";
import { CliExit } from "../src/cli/ts-verb";

const REPO = resolve(import.meta.dir, "..");
const TOKEN = ["sib", "01HZX3K5Q8W2N4R6T8V0Y2B4D6", "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");

const receipt = (epic: string) => ({ epic, outcome: "resolved", applied: [`${epic}_a`], carried_over: [], reporting: "none", contract_version: "1.0.0" });
type Answer = { resolved: ReturnType<typeof receipt>[]; skipped: { epic: string; reason: string }[]; more: boolean; contract_version: "1.0.0" };

let server: ReturnType<typeof Bun.serve>;
let answers: Answer[];
const requests: { path: string; auth: string | null; body: unknown }[] = [];

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      requests.push({ path: new URL(req.url).pathname, auth: req.headers.get("authorization"), body: await req.json() });
      return Response.json(answers.shift() ?? { resolved: [], skipped: [], more: false, contract_version: "1.0.0" });
    },
  });
});
afterAll(() => server.stop(true));
beforeEach(() => {
  requests.length = 0;
  answers = [];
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

describe("eris socrates resolve with no Epic", () => {
  it("posts the sweep request with the login bearer and prints one line per resolved and skipped Epic", async () => {
    /** When the path, body or bearer drifts, the endpoint refuses the sweep; observed at the loopback endpoint and on stdout. */
    answers = [{ resolved: [receipt("epic_1")], skipped: [{ epic: "epic_2", reason: "open" }], more: false, contract_version: "1.0.0" }];
    expect(await drive(["resolve"])).toMatchObject({
      rc: 0,
      stdout: "resolved epic_1: 1 applied, 0 carried over\n  applied: epic_1_a\nskipped epic_2: still open in Linear\n",
      stderr: "",
    });
    expect(requests).toEqual([{ path: "/v1/socrates/resolve/pending", auth: `Bearer ${TOKEN}`, body: { schema_version: "1.0.0" } }]);
  });

  it("says nothing to resolve when the endpoint has none, so a second run reads as a no-op", async () => {
    /** When an empty sweep prints nothing, a user cannot tell a no-op from a run that never reached the endpoint. */
    expect(await drive(["resolve"])).toMatchObject({ rc: 0, stdout: "nothing to resolve\n", stderr: "" });
  });

  it("calls again while more remain, and stops when a call resolves nothing", async () => {
    /** When the loop trusts `more` alone, Epics the server keeps skipping would be asked for forever; observed as the request count. */
    answers = [
      { resolved: [receipt("epic_1")], skipped: [], more: true, contract_version: "1.0.0" },
      { resolved: [receipt("epic_2")], skipped: [{ epic: "epic_9", reason: "open" }], more: true, contract_version: "1.0.0" },
      { resolved: [], skipped: [{ epic: "epic_9", reason: "open" }], more: true, contract_version: "1.0.0" },
      { resolved: [receipt("epic_3")], skipped: [], more: false, contract_version: "1.0.0" },
    ];
    const run = await drive(["resolve"]);
    expect(run.rc).toBe(0);
    expect(requests).toHaveLength(3);
    expect(run.stdout).toBe(
      "resolved epic_1: 1 applied, 0 carried over\n  applied: epic_1_a\nresolved epic_2: 1 applied, 0 carried over\n  applied: epic_2_a\nskipped epic_9: still open in Linear\n",
    );
    expect(run.stderr).toContain("more closed review Epics remain");
  });

  it("prints the whole sweep as one JSON record", async () => {
    /** When --output json prints one record per call, a script reading the result sees a fragment of the sweep. */
    answers = [
      { resolved: [receipt("epic_1")], skipped: [], more: true, contract_version: "1.0.0" },
      { resolved: [receipt("epic_2")], skipped: [{ epic: "epic_9", reason: "too_large" }], more: false, contract_version: "1.0.0" },
    ];
    const run = await drive(["resolve"], { format: "json" });
    expect(run).toMatchObject({ rc: 0, stderr: "" });
    expect(JSON.parse(run.stdout)).toEqual({
      resolved: [receipt("epic_1"), receipt("epic_2")],
      skipped: [{ epic: "epic_9", reason: "too_large" }],
      more: false,
      contract_version: "1.0.0",
    });
  });

  it("exits 1 with its own slug when an Epic failed, after printing the rest", async () => {
    /** When a failed Epic exits 0, a scripted sweep reports success over an Epic nobody resolved. */
    answers = [{ resolved: [receipt("epic_1")], skipped: [{ epic: "epic_7", reason: "failed" }], more: false, contract_version: "1.0.0" }];
    const run = await drive(["resolve"]);
    expect(run).toMatchObject({ rc: 1, slug: "socrates-resolve-failed" });
    expect(run.stdout).toContain("resolved epic_1");
    expect(run.stdout).toContain("skipped epic_7: the resolve failed");
  });

  it("refuses --amend without an Epic and sends nothing", async () => {
    /** When --amend is dropped silently, the user believes an edit was applied that never was. */
    const run = await drive(["resolve", "--amend", "epic_413=/dev/null"]);
    expect(run).toMatchObject({ rc: 1, stdout: "", slug: "socrates-flag-required" });
    expect(requests).toHaveLength(0);
  });
});
