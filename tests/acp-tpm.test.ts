/**
 * `eris acp tpm` and one-way doors (plugins/acp): the proxy driven in-process, between a scripted host
 * (a Workbench coding worker that answers forms) and the in-memory `FakeAcpBackend` as its runtime, so a
 * test can answer a form mid-turn; and the Claude Code runtime chosen by the doctrine, over real stdio.
 */

import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import * as Effect from "effect/Effect";
import { BUILTIN_PROFILES } from "eris/gates-contract";
import type { Duplex } from "../src/cli/gateway";
import type { Door } from "../plugins/acp/doors";
import { FakeAcpBackend, type TurnContext } from "../plugins/acp/fakes";
import { runProxy } from "../plugins/acp/proxy";
import { QUIET_MARKER } from "../plugins/acp/stages";
import { splitWords } from "../plugins/acp/tpm";
import { REPO, type Sandbox, sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

const MODELS = ["vendor/fast-1", "vendor/deep-2", "other/deep-2"];
const option = (id: string, category: string, values: string[]) => ({ id, name: id, category, type: "select", currentValue: values[0]!, options: values.map((value) => ({ value, name: value })) });

interface Host {
  readonly frames: any[];
  readonly forms: any[];
  readonly backend: FakeAcpBackend;
  readonly recorded: Door[];
}

/**
 * One host session against the proxy: initialize, session/new, then each prompt in turn, each sent once
 * the one before it is answered. `answer` is how the operator answers a form.
 */
async function drive(opts: {
  readonly role: "tpm" | "loop";
  readonly forms: boolean;
  readonly prompts: ReadonlyArray<string>;
  readonly turn: (ctx: TurnContext, n: number) => Promise<"end_turn">;
  readonly answer?: (form: any) => unknown;
}): Promise<Host> {
  let n = 0;
  const backend = new FakeAcpBackend({
    configOptions: [option("model", "model", MODELS)],
    sessionCapabilities: { additionalDirectories: {} },
    onPrompt: (ctx) => opts.turn(ctx, n++),
  });
  const out = new PassThrough();
  backend.peer.other = { receive: async (line) => void out.write(`${line}\n`) };
  const runtime: Duplex = { stdout: out, write: (line) => void backend.peer.receive(line.trimEnd()), closeInput: () => void out.end(), ended: new Promise(() => {}) };

  const host = new PassThrough();
  const frames: any[] = [];
  const forms: any[] = [];
  const recorded: Door[] = [];
  const waiting = new Map<number, () => void>();
  const send = (f: unknown): void => void host.write(`${JSON.stringify(f)}\n`);
  const request = (id: number, method: string, params: unknown): Promise<void> =>
    new Promise((done) => {
      waiting.set(id, done);
      send({ jsonrpc: "2.0", id, method, params });
    });

  const proxy = Effect.runPromise(
    runProxy({
      role: opts.role,
      version: "0",
      runtimeName: "opencode",
      runtimeLabel: "OpenCode",
      host,
      toHost: (line) => {
        const f = JSON.parse(line);
        frames.push(f);
        if (f.method === "elicitation/create") {
          forms.push(f.params);
          send({ jsonrpc: "2.0", id: f.id, result: opts.answer?.(f.params) ?? { action: "cancel" } });
        }
        if (f.id !== undefined && f.method === undefined) waiting.get(f.id)?.();
      },
      runtime,
      context: () => Effect.succeed({ doctrine: "Test (test@000000000000)", policy: null, profiles: BUILTIN_PROFILES, surfaces: null, surfacesProblem: null, changed: [] }),
      signedIn: true,
      workspace: () => Effect.succeed({ repos: [{ path: "/w/api", repository: "acme/api" }, { path: "/w/web", repository: "acme/web" }], extra: ["/elsewhere/lib"] }),
      recordDoor: (door) => Effect.sync(() => (recorded.push(door), `A door-signoff receipt was recorded on ${door.issue}.`)),
      reviewer: { scope: () => Effect.die("a review is not this role's"), tree: () => Effect.succeed(""), publish: () => Effect.succeed("") },
      warn: () => {},
      trace: () => {},
    }),
  );
  await request(1, "initialize", { protocolVersion: 1, clientCapabilities: opts.forms ? { elicitation: { form: {} } } : {} });
  await request(2, "session/new", { cwd: "/w", mcpServers: [{ type: "http", name: "linear_workbench", url: "http://127.0.0.1:9/mcp", headers: [] }] });
  for (const [i, text] of opts.prompts.entries()) await request(3 + i, "session/prompt", { sessionId: "fake_1", prompt: [{ type: "text", text: "Host instructions." }, { type: "text", text }] });
  host.end();
  await proxy;
  return { frames, forms, backend, recorded };
}

const said = (h: Host, from: number, to: number): string => {
  const at = (id: number) => h.frames.findIndex((f) => f.id === id && f.method === undefined);
  return h.frames
    .slice(at(from) + 1, at(to))
    .filter((f) => f.method === "session/update" && f.params.update.sessionUpdate === "agent_message_chunk")
    .map((f) => f.params.update.content.text)
    .join("");
};
const reply = (ctx: TurnContext, text: string): "end_turn" => (ctx.update({ sessionUpdate: "agent_message_chunk", messageId: "m", content: { type: "text", text } }), "end_turn");

describe("eris acp tpm", () => {
  // admits: integration: per-child routing, the TPM's own model, the extra directories and the quiet marker all cross the proxy's real framing between two peers; no unit sees the prompt the runtime is finally sent.
  it("routes each child's words to that child, opens with the checkouts and keeps a routine turn quiet", async () => {
    const h = await drive({
      role: "tpm",
      forms: true,
      prompts: ["Dispatch ABC-1 and run ABC-2 deep on deep-2", 'Child agent "api" (ses_1) stopped with an error:\n\nboom', 'Child agent "web" (ses_2) finished its turn:\n\nWork profile: deep, on opus.'],
      turn: async (ctx) => reply(ctx, `noted\n${QUIET_MARKER}\n`),
    });
    expect(h.backend.sessions.get("fake_1")!.opened.additionalDirectories).toEqual(["/elsewhere/lib"]);
    const [first, second] = h.backend.prompts;
    const blocks = first!.prompt.map((b) => b.text ?? "");
    expect(blocks[0]).toContain("acme/api");
    expect(blocks[0]).toContain('worktree: "new"');
    expect(blocks[1]).toContain('For ABC-2: end its task with the line "run ABC-2 deep on deep-2" and pass `model: "vendor/deep-2"`');
    expect(blocks[1]).not.toContain("ABC-1:");
    // The TPM itself stays on the doctrine's model: the words were for a child.
    expect(h.frames.filter((f) => f.id?.toString().startsWith("eris:"))).toEqual([]);
    expect(said(h, 2, 3)).toBe(`noted\n\n\n${QUIET_MARKER}\n`);
    // A child's error report is never answered quietly.
    expect(second!.prompt.at(-1)!.text).toStartWith('Child agent "api"');
    expect(said(h, 3, 4)).toBe("noted\n");
    expect(JSON.stringify(h.frames)).toContain("api stopped with an error, so this turn will notify you");
    // A child's routine report stays quiet, and its words do not route the TPM: no new brief, no profile change.
    expect(said(h, 4, 5)).toBe(`noted\n\n\n${QUIET_MARKER}\n`);
    expect(h.backend.prompts[2]!.prompt.map((b) => b.text?.slice(0, 13))).toEqual(["Host instructi", 'Child agent "w'].map((t) => t.slice(0, 13)));
  });
});

describe("one-way doors", () => {
  const doorTurn = async (ctx: TurnContext, n: number) => reply(ctx, n === 0 ? "Ready.\neris-door: ABC-1 merge the auth change (sign: https://dash.example.com/mandate/requests/r1)\n" : `${ctx.prompt.prompt[0]!.text}\n`);

  // admits: integration: a door line must end in a form, an approval must reach the agent before the host's prompt is answered, and only an approval may record a receipt; this is a multi-step exchange across both peers.
  it("asks the host, tells the agent, and records a sign-off only on approve", async () => {
    const approve = await drive({ role: "loop", forms: true, prompts: ["ship it"], turn: doorTurn, answer: () => ({ action: "accept", content: { decision: "approve" } }) });
    expect(approve.forms).toHaveLength(1);
    expect(approve.forms[0].message).toContain("merge the auth change");
    expect(approve.forms[0].message).toContain("https://dash.example.com/mandate/requests/r1");
    expect(approve.recorded.map((d) => [d.issue, d.what])).toEqual([["ABC-1", "merge the auth change"]]);
    expect(approve.backend.prompts).toHaveLength(2);
    expect(approve.backend.prompts[1]!.prompt[0]!.text).toContain("The user approved it in a form. A door-signoff receipt was recorded on ABC-1.");
    expect(approve.frames.find((f) => f.id === 3).result.stopReason).toBe("end_turn");
    expect(said(approve, 2, 3)).not.toContain("eris-door");

    const deny = await drive({ role: "loop", forms: true, prompts: ["ship it"], turn: doorTurn, answer: () => ({ action: "accept", content: { decision: "deny" } }) });
    expect(deny.recorded).toEqual([]);
    expect(deny.backend.prompts[1]!.prompt[0]!.text).toContain("The user denied it");

    const ignored = await drive({ role: "loop", forms: true, prompts: ["ship it"], turn: doorTurn, answer: () => ({ action: "cancel" }) });
    expect([ignored.recorded, ignored.backend.prompts.length]).toEqual([[], 1]);
    expect(said(ignored, 2, 3)).toContain("Needs your sign-off** (the form was not answered)");
  });

  // admits: integration: a host that cannot show a form must get the question in the chat, with no form sent and nothing recorded, or the turn hangs on a request it cannot answer.
  it("asks in the chat when the host has no forms", async () => {
    const h = await drive({ role: "loop", forms: false, prompts: ["ship it"], turn: doorTurn });
    expect([h.forms, h.recorded, h.backend.prompts.length]).toEqual([[], [], 1]);
    expect(said(h, 2, 3)).toContain("**Needs your sign-off** (this app cannot show a form): merge the auth change (ABC-1).");
  });
});

describe("splitWords", () => {
  // admits: algorithmic: clauses split on sentences, commas and an `and` between instructions but not between two keys; a clause with keys routes only those children.
  it("gives each child its own clause and keeps the rest for the TPM", () => {
    const s = splitWords("Dispatch ABC-1 and ABC-2 on deep-2, run ABC-3 deep. Use high effort", MODELS, "vendor/fast-1");
    expect(s.children.map((c) => [c.issue, c.override.profile, c.model])).toEqual([
      ["ABC-1", undefined, "vendor/deep-2"],
      ["ABC-2", undefined, "vendor/deep-2"],
      ["ABC-3", "deep", undefined],
    ]);
    expect(s.own).toBe("Use high effort");
    expect(splitWords("Dispatch ABC-1", MODELS, undefined).children).toEqual([]);
  });
});

describe("eris acp on Claude Code", () => {
  let sb: Sandbox;
  let repo: string;
  beforeAll(() => {
    sb = sandbox("eris-acp-claude-");
    const runtime = `exec bun --no-env-file ${JSON.stringify(join(REPO, "tests", "helpers", "acp-runtime.ts"))} "$@"`;
    sb.fake("claude-agent-acp", runtime);
    sb.fake("opencode", runtime);
    sb.fake("claude", "exit 0");
    repo = join(sb.dir, "repo");
    mkdirSync(repo);
    writeFileSync(join(repo, "doctrine.md"), ["active: steady", "", "## steady", "Steady", "", "```yaml", "policy:", "  routing:", "    roles:", "      loop:", "        runtime: claude", "```", ""].join("\n"));
  });
  afterAll(() => sb.cleanup());

  // admits: boundary-io: the doctrine's runtime must start the adapter (not OpenCode, which is also installed) with CLAUDE_CODE_EXECUTABLE naming the local claude; both are a process boundary no type sees.
  it("starts the adapter the doctrine routes to, pointed at the local claude", async () => {
    const stdin = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } },
      { jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: repo, mcpServers: [] } },
      { jsonrpc: "2.0", id: 3, method: "session/prompt", params: { sessionId: "fake_1", prompt: [{ type: "text", text: "go" }] } },
    ].map((f) => JSON.stringify(f)).join("\n") + "\n";
    const r = await sb.run(["acp", "loop"], { cwd: repo, stdin, env: { CLAUDE_CODE_EXECUTABLE: "" } });
    expect(r.status).toBe(0);
    const text = r.stdout.split("\n").filter((l) => l !== "").map((l) => JSON.parse(l)).filter((f) => f.params?.update?.sessionUpdate === "agent_message_chunk").map((f) => f.params.update.content.text).join("");
    expect(JSON.parse(text.split("\n")[0]!).cce).toBe(join(sb.fakes, "claude"));
    expect(sb.argv("opencode")).toBe("");
  });
});
