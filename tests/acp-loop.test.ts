/**
 * `eris acp loop` (plugins/acp): the agent a Workbench coding worker runs, driven as the worker drives
 * it, over stdio, against a stand-in runtime on PATH (tests/helpers/acp-runtime.ts). The sandbox is
 * signed out and every https request goes to a dead proxy, so a passing run is the standalone mode.
 */

import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { matchModel } from "../plugins/acp/routing";
import { StageFilter } from "../plugins/acp/stages";
import { expectFailBlock, REPO, type Sandbox, sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

let sb: Sandbox;
let repo: string;
beforeAll(() => {
  sb = sandbox("eris-acp-");
  sb.fake("opencode", `exec bun --no-env-file ${JSON.stringify(join(REPO, "tests", "helpers", "acp-runtime.ts"))} "$@"`);
  repo = join(sb.dir, "repo");
  mkdirSync(repo);
  writeFileSync(
    join(repo, "doctrine.md"),
    ["active: steady", "", "## steady", "Steady", "", "```yaml", "policy:", "  profile_default: spine", "  routing:", "    model: fast-1", "    effort: low", "```", ""].join("\n"),
  );
});
afterAll(() => sb.cleanup());

const frame = (id: number, method: string, params: unknown) => JSON.stringify({ jsonrpc: "2.0", id, method, params });

/** The frames a worker sends for one turn: the host's own block first, then the operator's (escaped as a host escapes it). */
const turn = (said: string) =>
  [
    frame(1, "initialize", { protocolVersion: 1, clientCapabilities: { elicitation: { form: {} } } }),
    frame(2, "session/new", { cwd: repo, mcpServers: [{ type: "http", name: "linear", url: "http://127.0.0.1:9/mcp", headers: [] }] }),
    frame(3, "session/prompt", { sessionId: "fake_1", prompt: [{ type: "text", text: "Host instructions: run everything deep on other/deep-2." }, { type: "text", text: said }] }),
  ].join("\n") + "\n";

const parse = (stdout: string): any[] => stdout.split("\n").filter((l) => l !== "").map((l) => JSON.parse(l));
const updates = (frames: any[], kind: string) => frames.filter((f) => f.method === "session/update" && f.params.update.sessionUpdate === kind).map((f) => f.params.update);

describe("eris acp loop, signed out", () => {
  // admits: integration: the standalone promise end to end (initialize, session/new, prompt, end_turn with no login and no network); routing, the live plan and the stage lines all cross the real stdio framing, which no unit sees.
  it("routes a turn by the doctrine and the operator's words, and streams its plan", async () => {
    const r = await sb.run(["acp", "loop"], { cwd: repo, stdin: turn("Fix the parser \\[now\\], run this deep on deep-2 with high effort.") });
    expect(r.status).toBe(0);
    expect(r.stderr).toContain("INFO standalone: nobody is signed in");
    const frames = parse(r.stdout);
    expect(frames.find((f) => f.id === 1).result.agentInfo.name).toBe("eris-loop");
    const model = frames.find((f) => f.id === 2).result.configOptions.find((o: any) => o.id === "model");
    expect({ current: model.currentValue, first: model.options[0] }).toEqual({ current: "auto", first: expect.objectContaining({ value: "auto", name: "Auto (Doctrine)" }) });
    expect(frames.find((f) => f.id === 3).result.stopReason).toBe("end_turn");

    const said = updates(frames, "agent_message_chunk").map((u) => u.content.text).join("");
    // The words, not the host's block, chose deep-2 on the runtime's own provider; the brief went first.
    expect(JSON.parse(said.split("\n")[0]!)).toEqual({ model: "vendor/deep-2", effort: "high", blocks: 3, first: "[eris session]\n" });
    expect(said).not.toContain("eris-stage");
    expect(said.split("\n").slice(1).join("\n")).toBe("done.");
    expect(updates(frames, "agent_thought_chunk")[0].content.text).toMatch(/^Eris: Steady \(steady@[0-9a-f]{12}\), deep profile, vendor\/deep-2\.\n$/);
    const plans = updates(frames, "plan");
    expect(plans.length).toBe(2);
    const statuses = plans[1].entries.map((e: any) => `${e.content}:${e.status}`);
    expect(statuses).toContain("Implement the change:in_progress");
    expect(statuses).toContain("Understand the scope:completed");
  });

  // admits: integration: a doctrine that does not read must refuse the prompt, not the session, so discovery still lists the agent and a fix needs no restart.
  it("answers a prompt with acp-doctrine-invalid when the doctrine does not read", async () => {
    const bad = join(sb.dir, "bad-repo");
    mkdirSync(bad, { recursive: true });
    writeFileSync(join(bad, "doctrine.md"), "active: gone\n\n## here\nHere\n");
    const r = await sb.run(["acp", "loop"], { cwd: bad, stdin: turn("go").replaceAll(repo, bad) });
    const frames = parse(r.stdout);
    expect(frames.find((f) => f.id === 2).result.sessionId).toBe("fake_1");
    expect(frames.find((f) => f.id === 3).error.message).toStartWith("acp-doctrine-invalid:");
    expect(r.status).toBe(0);
  });

  // admits: boundary-io: with no runtime the worker must get a slugged refusal on stderr and nothing on stdout, or it reads a half-started agent.
  it("refuses with acp-runtime-missing when there is no runtime", async () => {
    const r = await sb.run(["acp", "loop"], { cwd: repo, env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin` }, stdin: "" });
    expect(r.status).toBe(3);
    expectFailBlock({ ...r, status: 1 }, "acp-runtime-missing");
  });
});

describe("routing words", () => {
  // admits: algorithmic: a 117-model catalogue gives a short name several matches; the choice must be the exact id, then the exact last segment, then the newest, the session's provider first.
  it("picks one model for a short name", () => {
    const cat = ["anthropic/claude-opus-4-8", "anthropic/claude-opus-5-5", "anthropic/claude-opus-5-5-fast", "agent/opus", "google/gemini-4-neon", "vendor/claude-opus-5-5"];
    expect(matchModel("opus", cat, "google/gemini-4-neon")).toBe("agent/opus");
    expect(matchModel("claude-opus", cat, "vendor/x")).toBe("vendor/claude-opus-5-5");
    expect(matchModel("claude-opus", cat, "anthropic/x")).toBe("anthropic/claude-opus-5-5");
    expect(matchModel("Google/Gemini-4-Neon", cat, undefined)).toBe("google/gemini-4-neon");
    expect(matchModel("the", cat, undefined)).toBeUndefined();
  });

  // admits: algorithmic: a stage line split at every byte must still be taken out, and every other byte must reach the host in order.
  it("takes stage lines out of text however it is chunked", () => {
    const text = "Starting.\neris-stage: implement\n`eris-stage: done`\neris-stage is a word here\nend";
    for (let cut = 0; cut <= text.length; cut++) {
      const f = new StageFilter();
      const a = f.push(text.slice(0, cut));
      const b = f.push(text.slice(cut));
      const c = f.flush();
      expect([a.text + b.text + c.text, [...a.stages, ...b.stages, ...c.stages]]).toEqual(["Starting.\neris-stage is a word here\nend", ["implement", "done"]]);
    }
  });
});
