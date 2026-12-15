/**
 * plugins/acp/mentions.ts, the rewrite of issue keys in an agent's streamed text to Linear URLs, and
 * plugins/acp/start.ts, the move of a started issue to In Progress. Both run at the unit seam: the
 * rewriter on text, the move over a loopback `Bun.serve` standing in for the gateway.
 */

import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { gatesEndpoint } from "eris/gates-contract";
import { nodeRunner } from "../src/cli/gateway";
import { workbenchRegistry } from "../plugins/acp/registry";
import { LinearMentions, workspaceIn } from "../plugins/acp/mentions";
import { moveToStarted } from "../plugins/acp/start";

setDefaultTimeout(60_000);

const rewritten = (text: string, cut = -1): string => {
  const m = new LinearMentions();
  m.setWorkspace("acme");
  if (cut < 0) return m.push(text) + m.flush();
  return m.push(text.slice(0, cut)) + m.push(text.slice(cut)) + m.flush();
};
const TRACKER = "https://linear.app";
const url = (key: string): string => `${TRACKER}/acme/issue/${key}`;

describe("issue keys in an agent's text", () => {
  // admits: the Workbench shows a backticked key as grey code, so the user has no chip to click; observed on the text the host receives.
  it("rewrites backticked and bare keys, and nothing else", () => {
    expect(rewritten("Done `ABC-12`, then ABC-13 and (ABC-9).\n")).toBe(`Done ${url("ABC-12")}, then ${url("ABC-13")} and (${url("ABC-9")}).\n`);
    // Longer code spans, existing links, other standards and paths stay as written.
    const same = `run \`git switch ABC-1\` see [ABC-2](https://x.test/ABC-2) and ${TRACKER}/acme/issue/ABC-3 UTF-8 SHA-256 docs/ABC-4 ABCD-1x\n`;
    expect(rewritten(same)).toBe(same);
  });

  // admits: a fence's contents (a log or a shell session that names keys) being rewritten corrupts the code the user copies; observed on the text the host receives.
  it("leaves fenced code untouched, and resumes after the fence", () => {
    const text = "See ABC-1\n```sh\neris loop launch ABC-2\n`ABC-3`\n```\nthen ABC-4\n";
    expect(rewritten(text)).toBe(`See ${url("ABC-1")}\n\`\`\`sh\neris loop launch ABC-2\n\`ABC-3\`\n\`\`\`\nthen ${url("ABC-4")}\n`);
  });

  // admits: a key split across two streamed chunks is missed or duplicated, or a fence split mid-marker is read as prose; every cut point is tried and the joined text compared.
  it("gives the same text however the stream is chunked", () => {
    const text = "Before `ABC-12` and ABC-13.\n```\nABC-2\n```\n`ABC-14` last ABC-15";
    const whole = rewritten(text);
    for (let cut = 0; cut <= text.length; cut++) expect(rewritten(text, cut)).toBe(whole);
  });

  // admits: rewriting before the workspace is known would invent a URL for the wrong workspace; observed on the untouched text.
  it("does nothing until a Linear URL names the workspace", () => {
    const m = new LinearMentions();
    expect(m.push("`ABC-1` now\n") + m.flush()).toBe("`ABC-1` now\n");
    expect(workspaceIn(`Context: ${TRACKER}/acme/project/p-1234`)).toBe("acme");
    expect(workspaceIn("no link, ABC-1")).toBeUndefined();
  });
});

describe("a started issue", () => {
  const TOKEN = ["sib", "01HZX3K5Q8W2N4R6T8V0Y2B4D6", "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
  let server: ReturnType<typeof Bun.serve>;
  let state = "unstarted";
  let fail = false;
  const seen: string[] = [];
  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const path = new URL(req.url).pathname;
        seen.push(`${req.method} ${path}`);
        if (fail) return Response.json({ type: "about:blank", status: 500, code: "internal" }, { status: 500, headers: { "content-type": "application/problem+json" } });
        const issue = { id: "i1", identifier: "ABC-7", title: "t", url: "u", state: { id: "s1", name: "x", type: state }, team: { id: "t1", key: "ABC" }, parent: null };
        return Response.json({ issue, contract_version: "linear-contract/v1" });
      },
    });
  });
  afterAll(() => server.stop(true));
  const ep = () => {
    const e = gatesEndpoint(`http://127.0.0.1:${server.port}`, TOKEN);
    if (!e.ok) throw new Error(e.failure.what);
    return e.value;
  };

  // admits: a Workbench eris-loop leaving its issue in Todo (the observed defect), or moving a started/closed issue backwards; observed on the requests the gateway receives.
  it("moves only an unstarted issue, and only warns when the tracker fails", async () => {
    const warned: string[] = [];
    state = "unstarted";
    await moveToStarted(ep(), "ABC-7", (l) => warned.push(l));
    expect(seen).toEqual(["GET /v1/linear/issues/ABC-7", "POST /v1/linear/issues/ABC-7/transition"]);
    seen.length = 0;
    state = "started";
    await moveToStarted(ep(), "ABC-7", (l) => warned.push(l));
    expect(seen).toEqual(["GET /v1/linear/issues/ABC-7"]);
    fail = true;
    await moveToStarted(ep(), "ABC-7", (l) => warned.push(l));
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("could not move ABC-7 to In Progress");
  });
});

describe("the Workbench registry starting an issue", () => {
  // admits: a Workbench eris-loop session that never moves its issue out of Todo, or moves it again on every prompt, or moves it when a held claim refuses the prompt; observed on the calls the hook receives.
  it("moves the first issue a loop session names once, and nothing for other roles or a signed-out session", async () => {
    const root = join(import.meta.dir, "..", "data", "scratch");
    mkdirSync(root, { recursive: true });
    const home = mkdtempSync(join(root, "acp-start-"));
    try {
      const started: string[] = [];
      const base = { home, runtime: "opencode", env: {}, runner: nodeRunner, now: () => 1_000 };
      const loop = workbenchRegistry({ ...base, role: "loop", started: async (i) => void started.push(i) });
      await Effect.runPromise(Effect.sync(() => loop.opened("s1", "/w")));
      expect(await Effect.runPromise(loop.prompted("s1", "Fix ABC-9 now"))).toBeNull();
      expect(await Effect.runPromise(loop.prompted("s1", "and ABC-10 too"))).toBeNull();
      expect(started).toEqual(["ABC-9"]);

      const tpm = workbenchRegistry({ ...base, role: "tpm", started: async (i) => void started.push(i) });
      tpm.opened("s2", "/w");
      await Effect.runPromise(tpm.prompted("s2", "Plan ABC-11"));
      const out = workbenchRegistry({ ...base, role: "loop" });
      out.opened("s3", "/w");
      expect(await Effect.runPromise(out.prompted("s3", "Fix ABC-12"))).toBeNull();
      expect(started).toEqual(["ABC-9"]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
