/**
 * `eris acp tpm` and one-way doors (plugins/acp): the proxy driven in-process, between a scripted host
 * (a Workbench coding worker that answers forms) and the in-memory `FakeAcpBackend` as its runtime, so a
 * test can answer a form mid-turn; and the Claude Code runtime chosen by the doctrine, over real stdio.
 */

import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import * as Effect from "effect/Effect";
import { ErisError } from "@sibylline-labs/hera/cli";
import { BUILTIN_PROFILES } from "eris/gates-contract";
import { type Duplex, nodeRunner } from "../src/cli/gateway";
import { resolveLogin } from "../plugins/acp/context";
import { DEFAULT_SIGN_HOSTS, type Door, doorPreflight, type DoorRecordResult, followUp, headShaOf, parseDoor, recordSignoff, signHostsForGateway } from "../plugins/acp/doors";
import { FakeAcpBackend, type TurnContext } from "../plugins/acp/fakes";
import { type ProxyRegistry, runProxy } from "../plugins/acp/proxy";
import { workbenchRegistry } from "../plugins/acp/registry";
import { QUIET_MARKER, WAITING_MARKER } from "../plugins/acp/stages";
import { childReport, childReports, splitWords } from "../plugins/acp/tpm";
import { REPO, type Sandbox, sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

const TRACKER = "https://linear.app";
const MODELS = ["vendor/fast-1", "vendor/deep-2", "other/deep-2"];
const option = (id: string, category: string, values: string[]) => ({ id, name: id, category, type: "select", currentValue: values[0]!, options: values.map((value) => ({ value, name: value })) });

interface Host {
  readonly frames: any[];
  readonly forms: any[];
  readonly backend: FakeAcpBackend;
  readonly recorded: Door[];
  readonly toRuntime: any[];
  readonly warnings: string[];
}

/**
 * One host session against the proxy: initialize, session/new, then each prompt in turn, each sent once
 * the one before it is answered. `answer` is how the operator answers a form.
 */
async function drive(opts: {
  readonly role: "tpm" | "loop";
  readonly servers?: ReadonlyArray<string>;
  readonly forms: boolean;
  readonly prompts: ReadonlyArray<string>;
  readonly turn: (ctx: TurnContext, n: number) => Promise<"end_turn">;
  readonly answer?: (form: any) => unknown | Promise<unknown>;
  readonly openMethod?: "session/new" | "session/load";
  readonly sessionId?: string;
  readonly doctrine?: string;
  readonly registry?: ProxyRegistry;
  /** Each prompt's issue, as the proxy asks for its context. */
  readonly contexts?: Array<string | undefined>;
  readonly stall?: { readonly afterMs: number; readonly tickMs: number; readonly checkMs: number };
  /** How long the host waits before its second prompt, its third, and so on. */
  readonly gapsMs?: ReadonlyArray<number>;
  readonly signedIn?: boolean;
  readonly signUrlHosts?: ReadonlySet<string> | ReadonlyArray<string>;
  readonly doorPromptTimeoutMs?: number;
  readonly snapshotHead?: (cwd: string) => Effect.Effect<string | null>;
  readonly recordDoor?: (door: Door, cwd: string, expectedHead?: string | null) => Effect.Effect<DoorRecordResult>;
  readonly onForm?: (send: (frame: unknown) => void, formIndex: number, waitId: (id: number) => Promise<void>) => void;
  readonly onRuntimeFrame?: (frame: any, send: (frame: unknown) => void, waitId: (id: number) => Promise<void>) => void;
  /** Delay delivering `session/new` to the runtime and pipeline the first prompt immediately ahead of its response. */
  readonly pipelineOpenDelayMs?: number;
  /** Optional context override to inject a context failure on selected prompts. */
  readonly contextError?: (callIndex: number) => ErisError | null;
}): Promise<Host> {
  let n = 0;
  let contextCalls = 0;
  const backend = new FakeAcpBackend({
    configOptions: [option("model", "model", MODELS)],
    sessionCapabilities: { additionalDirectories: {} },
    onPrompt: (ctx) => opts.turn(ctx, n++),
  });
  const out = new PassThrough();
  backend.peer.other = { receive: async (line) => void out.write(`${line}\n`) };
  const toRuntime: any[] = [];
  const warnings: string[] = [];
  const host = new PassThrough();
  const frames: any[] = [];
  const forms: any[] = [];
  const recorded: Door[] = [];
  const waiting = new Map<number, () => void>();
  const extraWaits: Promise<void>[] = [];
  const send = (f: unknown): void => void host.write(`${JSON.stringify(f)}\n`);
  const waitId = (id: number): Promise<void> => {
    const p = new Promise<void>((done) => void waiting.set(id, done));
    extraWaits.push(p);
    return p;
  };
  const runtime: Duplex = {
    stdout: out,
    write: (line) => {
      const trimmed = line.trimEnd();
      let parsed: any;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        parsed = undefined;
      }
      if (parsed !== undefined) {
        toRuntime.push(parsed);
        opts.onRuntimeFrame?.(parsed, send, waitId);
      }
      if (opts.pipelineOpenDelayMs !== undefined && parsed?.method === (opts.openMethod ?? "session/new")) {
        setTimeout(() => void backend.peer.receive(trimmed), opts.pipelineOpenDelayMs);
        return;
      }
      void backend.peer.receive(trimmed);
    },
    closeInput: () => void out.end(),
    ended: new Promise(() => {}),
  };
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
          const idx = forms.length;
          forms.push(f.params);
          opts.onForm?.(send, idx, waitId);
          void Promise.resolve(opts.answer?.(f.params) ?? { action: "cancel" }).then((result) => send({ jsonrpc: "2.0", id: f.id, result }));
        }
        if (f.id !== undefined && f.method === undefined) waiting.get(f.id)?.();
      },
      runtime,
      context: (_cwd, issue) => {
        const idx = contextCalls++;
        opts.contexts?.push(issue);
        const injected = opts.contextError?.(idx) ?? null;
        if (injected !== null) return Effect.fail(injected);
        return Effect.succeed({ doctrine: opts.doctrine ?? "Test (test@000000000000)", policy: null, profiles: BUILTIN_PROFILES, surfaces: null, surfacesProblem: null, changed: [] });
      },
      signedIn: opts.signedIn ?? true,
      ...(opts.signUrlHosts === undefined ? {} : { signUrlHosts: opts.signUrlHosts }),
      ...(opts.doorPromptTimeoutMs === undefined ? {} : { doorPromptTimeoutMs: opts.doorPromptTimeoutMs }),
      workspace: () => Effect.succeed({ repos: [{ path: "/w/api", repository: "acme/api" }, { path: "/w/web", repository: "acme/web" }], extra: ["/elsewhere/lib"] }),
      ...(opts.snapshotHead === undefined ? {} : { snapshotHead: opts.snapshotHead }),
      recordDoor: opts.recordDoor ?? ((door) => Effect.sync(() => (recorded.push(door), { ok: true, message: `A door-signoff receipt was recorded on ${door.issue}.` }))),
      reviewer: { scope: () => Effect.die("a review is not this role's"), tree: () => Effect.succeed(""), publish: () => Effect.succeed("") },
      ...(opts.registry === undefined ? {} : { registry: opts.registry }),
      ...(opts.stall === undefined ? {} : { stall: opts.stall }),
      unpromptedIdleMs: 30,
      warn: (line) => void warnings.push(line),
      trace: () => {},
    }),
  );
  const sid = opts.sessionId ?? "fake_1";
  const mcpServers = (opts.servers ?? ["linear_workbench"]).map((name) => ({ type: "http", name, url: "http://127.0.0.1:9/mcp", headers: [] }));
  await request(1, "initialize", { protocolVersion: 1, clientCapabilities: opts.forms ? { elicitation: { form: {} } } : {} });
  if (opts.pipelineOpenDelayMs !== undefined && opts.prompts.length > 0) {
    const openDone = request(2, opts.openMethod ?? "session/new", opts.openMethod === "session/load" ? { sessionId: sid, cwd: "/w", mcpServers } : { cwd: "/w", mcpServers });
    const firstPrompt = request(3, "session/prompt", { sessionId: sid, prompt: [{ type: "text", text: "Host instructions." }, { type: "text", text: opts.prompts[0]! }] });
    await Promise.all([openDone, firstPrompt]);
    for (let i = 1; i < opts.prompts.length; i++) {
      await Bun.sleep(opts.gapsMs?.[i - 1] ?? 0);
      await request(3 + i, "session/prompt", { sessionId: sid, prompt: [{ type: "text", text: "Host instructions." }, { type: "text", text: opts.prompts[i]! }] });
    }
  } else {
    await request(2, opts.openMethod ?? "session/new", opts.openMethod === "session/load" ? { sessionId: sid, cwd: "/w", mcpServers } : { cwd: "/w", mcpServers });
    for (const [i, text] of opts.prompts.entries()) {
      if (i > 0) await Bun.sleep(opts.gapsMs?.[i - 1] ?? 0);
      await request(3 + i, "session/prompt", { sessionId: sid, prompt: [{ type: "text", text: "Host instructions." }, { type: "text", text }] });
    }
  }
  await Promise.all(extraWaits);
  host.end();
  await proxy;
  return { frames, forms, backend, recorded, toRuntime, warnings };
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

describe("eris acp: the issue a prompt's policy is read for", () => {
  // admits: integration: a loop read under the checkout's policy, or under one a later prompt names, runs another scope's doctrine than its issue's; seen on what the proxy asks the context for.
  it("reads a loop's policy for its first issue, or the one its record holds, and a TPM's for none", async () => {
    const turn = async (ctx: TurnContext) => reply(ctx, "ok\n");
    const loop: Array<string | undefined> = [];
    await drive({ role: "loop", forms: false, prompts: ["Fix ABC-9 now", "and look at ABC-10 too"], turn, contexts: loop });
    expect(loop).toEqual(["ABC-9", "ABC-9"]);
    const resumed: Array<string | undefined> = [];
    const registry: ProxyRegistry = { opened: () => {}, closed: () => {}, prompted: () => Effect.succeed(null), issueOf: () => "ABC-3" };
    await drive({ role: "loop", forms: false, openMethod: "session/load", prompts: ["carry on with ABC-10"], turn, registry, contexts: resumed });
    expect(resumed).toEqual(["ABC-3"]);
    const tpm: Array<string | undefined> = [];
    await drive({ role: "tpm", forms: false, prompts: ["Dispatch ABC-1"], turn, contexts: tpm });
    expect(tpm).toEqual([undefined]);
  });
});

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

describe("eris acp: batched reports and turns the runtime starts itself", () => {
  const CLOSING = "If there is nothing for you to act on or say to the user, stay silent by responding with only `<!-- linear:status:quiet -->`.";

  // admits: integration: reports that finished together reach the proxy as one prompt; an error in the second was answered quietly because only the first set the must-notify flag; seen on the notice and the missing quiet marker in the frames the host gets.
  it("notifies when the second report of a batched prompt is an error", async () => {
    const batch = `Child agent "api" (ses_1) finished its turn:\n\nDone.\n\n${CLOSING}\nChild agent "web" (ses_2) stopped with an error: boom\n\n${CLOSING}`;
    const h = await drive({ role: "tpm", forms: true, prompts: [batch], turn: async (ctx) => reply(ctx, `noted\n${QUIET_MARKER}\n`) });
    expect(JSON.stringify(h.frames)).toContain("web stopped with an error, so this turn will notify you");
    expect(said(h, 2, 3)).not.toContain(QUIET_MARKER);
  });

  // admits: integration: after a background job ends, OpenCode speaks with no host prompt open and sends no end-of-turn frame; the filter took the quiet marker out and nothing put it back, so the worker heard a reply meant to be quiet; seen on the text the host gets between two prompts.
  it("puts the quiet marker back on a message the runtime started itself", async () => {
    const h = await drive({
      role: "loop",
      forms: false,
      prompts: ["go", "next"],
      gapsMs: [150],
      turn: async (ctx, n) => {
        if (n === 0) setTimeout(() => ctx.update({ sessionUpdate: "agent_message_chunk", messageId: "bg", content: { type: "text", text: `job done\n${QUIET_MARKER}\n` } }), 20);
        return reply(ctx, "ok\n");
      },
    });
    expect(said(h, 3, 4)).toContain(`job done\n`);
    expect(said(h, 3, 4)).toBe(`job done\n\n\n${QUIET_MARKER}\nok\n`);
  });

  // admits: integration: an `eris-choice:` line in a message the runtime started itself was taken out and never asked; seen as a question in the chat between two prompts.
  it("asks a choice named in a message the runtime started itself", async () => {
    const h = await drive({
      role: "loop",
      forms: false,
      prompts: ["go", "next"],
      gapsMs: [150],
      turn: async (ctx, n) => {
        if (n === 0) setTimeout(() => ctx.update({ sessionUpdate: "agent_message_chunk", messageId: "bg", content: { type: "text", text: `eris-choice: {"question":"Ship it?","options":["Yes","No"]}\n${QUIET_MARKER}\n` } }), 20);
        return reply(ctx, "ok\n");
      },
    });
    const between = said(h, 3, 4);
    expect(between).toContain("Ship it?");
    expect(between).not.toContain(QUIET_MARKER);
  });
});

describe("eris acp tpm reflexes", () => {
  const childFinished = (body: string): string => `Child agent "api" (ses_1) finished its turn:\n\n${body}`;

  // admits: integration: the first prompt a TPM session sends the runtime must carry the audit instruction (with the criteria step only when the host gave a `linear` server) and the zero-comment rule, because the agent has nothing else telling it to audit.
  it("tells a TPM to audit before it plans, and to pass review criteria only when it can read them", async () => {
    const withLinear = await drive({ role: "tpm", forms: true, servers: ["linear_workbench", "linear"], prompts: ["Plan the initiative I-28"], turn: async (ctx) => reply(ctx, "ok\n") });
    const brief = withLinear.backend.prompts[0]!.prompt[0]!.text ?? "";
    expect(brief).toContain("run `eris tpm audit --output json`");
    expect(brief).toContain("--review-criteria <file>");
    expect(brief).toContain("`tpm-apply` is yours to repair, `operator-harmonize` and `operator-decision` are the user's");
    expect(brief).toContain("Post no comment on a Linear project, initiative or issue about an audit finding.");
    expect(withLinear.backend.prompts[0]!.prompt[1]!.text).toContain("eris tpm audit --initiative <ref> --output json");
    const without = await drive({ role: "tpm", forms: true, prompts: ["hello"], turn: async (ctx) => reply(ctx, "ok\n") });
    expect(without.backend.prompts[0]!.prompt[0]!.text).toContain("run `eris tpm audit --output json`");
    expect(without.backend.prompts[0]!.prompt[0]!.text).not.toContain("--review-criteria <file>");
  });

  // admits: integration: the Workbench worker attaches a project as `Context: <url>` and the TPM skipped its Turn-1 audit because only initiatives were read; observed on the turn note the runtime is sent.
  it("tells a TPM to audit an attached project on its first turn, by the slug in the URL", async () => {
    const h = await drive({ role: "tpm", forms: true, prompts: [`Review this\nContext: ${TRACKER}/acme/project/poteto-rungs-beadbeadbead`], turn: async (ctx) => reply(ctx, "ok\n") });
    const blocks = h.backend.prompts[0]!.prompt.map((b) => b.text ?? "");
    expect(blocks[1]).toContain("eris tpm audit --project <slug> --output json");
    expect(blocks[1]).toContain("poteto-rungs-beadbeadbead");
    expect(blocks[0]).toContain("never its short `P-` key");
    const bare = await drive({ role: "tpm", forms: true, prompts: ["hello"], turn: async (ctx) => reply(ctx, "ok\n") });
    expect(bare.backend.prompts[0]!.prompt.map((b) => b.text ?? "").join("")).not.toContain("--project <slug>");
  });

  // admits: integration: the Workbench worker attaches an initiative as a Linear URL (sometimes in an earlier context block) and the gateway rejects full URLs with HTTP 400; observed on the turn note the runtime is sent.
  it("tells a TPM to audit an attached initiative URL by its slug across prompt blocks", async () => {
    const h = await drive({
      role: "tpm",
      forms: true,
      prompts: [`Context: ${TRACKER}/acme/initiative/cloud-launch-a1b2c3d4e5f6\n\nPlease close out the 90% projects.`],
      turn: async (ctx) => reply(ctx, "ok\n"),
    });
    const blocks = h.backend.prompts[0]!.prompt.map((b) => b.text ?? "");
    expect(blocks[1]).toContain("eris tpm audit --initiative <ref> --output json");
    expect(blocks[1]).toContain("cloud-launch-a1b2c3d4e5f6");
    expect(blocks[1]).not.toContain(`${TRACKER}/acme/initiative/cloud-launch-a1b2c3d4e5f6`);
  });

  // admits: an agent that asks "say the word" in prose instead of an Approve/Skip button, one that backticks a Linear key into grey code, or one that packs multiple full-title chips inline; all are fixed by the brief, observed on the brief the runtime is sent.
  it("briefs a TPM to ask by eris-choice, leave Linear references out of backticks, and put multiple chips one per bullet", async () => {
    const h = await drive({ role: "tpm", forms: true, prompts: ["hello"], turn: async (ctx) => reply(ctx, "ok\n") });
    const brief = h.backend.prompts[0]!.prompt[0]!.text ?? "";
    expect(brief).toContain("you must write `eris-choice: <the question>`");
    expect(brief).toContain("never ask in prose");
    expect(brief).toContain("never in backticks");
    expect(brief).toContain("put each on its own bullet item");
  });

  // admits: a Workbench reply that shows `ABC-1` as grey code, or a key split across streamed chunks that is lost; observed on the chunks the host receives.
  it("streams the agent's issue keys to the host as Linear URLs, outside code fences", async () => {
    const h = await drive({
      role: "tpm",
      forms: true,
      prompts: [`See\nContext: ${TRACKER}/acme/issue/ABC-1`],
      turn: async (ctx) => {
        for (const t of ["Next: `ABC", "-12` and ABC-13.\n```\nABC-", "2\n```\n"]) ctx.update({ sessionUpdate: "agent_message_chunk", messageId: "m", content: { type: "text", text: t } });
        return "end_turn";
      },
    });
    expect(said(h, 2, 3)).toBe(`Next: ${TRACKER}/acme/issue/ABC-12 and ${TRACKER}/acme/issue/ABC-13.\n\`\`\`\nABC-2\n\`\`\`\n`);
  });

  // admits: integration: a child's clean finish must stay quiet while a turn that names a debt check must notify, whatever marker the agent wrote; the guard is in the proxy so a drifting prompt cannot unmute it.
  it("breaks quiet when a child's report leaves an audit check that needs the user", async () => {
    const h = await drive({
      role: "tpm",
      forms: true,
      prompts: [childFinished("done"), childFinished("done too"), childFinished("done three"), childFinished("done four")],
      turn: async (ctx, n) => reply(ctx, [`clean\n${QUIET_MARKER}\n`, `Repaired a missing capture.\n${QUIET_MARKER}\n`, `container-complete-unclosed: the project is 100% done.\n${QUIET_MARKER}\n`, `stale-session on a child.\n${QUIET_MARKER}\n`][n]!),
    });
    expect(said(h, 2, 3)).toContain(QUIET_MARKER);
    expect(said(h, 3, 4)).toContain(QUIET_MARKER);
    expect(said(h, 4, 5)).not.toContain(QUIET_MARKER);
    expect(said(h, 4, 5)).toContain("container-complete-unclosed");
    expect(said(h, 5, 6)).not.toContain(QUIET_MARKER);
    expect(JSON.stringify(h.frames)).toContain("the audit found container-complete-unclosed");
  });
});

describe("empty child reports", () => {
  const finished = (body: string): string => `Child agent "api" (ses_1) finished its turn:${body}`;

  // admits: algorithmic: an empty finish and a substantive one share a header, so the split is the only thing telling a background wait from a hand-back; a body of whitespace must count as empty and an error or question must never.
  it("tells an empty finished report from a substantive one", () => {
    expect(childReport(finished(""))).toEqual({ kind: "result", name: "api", id: "ses_1", empty: true });
    expect(childReport(finished("\n\n  \n"))).toEqual({ kind: "result", name: "api", id: "ses_1", empty: true });
    expect(childReport(finished("\n\nOpened the pull request."))).toEqual({ kind: "result", name: "api", id: "ses_1", empty: false });
    expect(childReport('Child agent "api" (ses_1) stopped with an error:')).toEqual({ kind: "error", name: "api", id: "ses_1", empty: false });
  });

  // admits: integration: the guard must reach the runtime in the prompt the TPM actually reads, only for an empty finish, and the brief must carry the standing rule; a quiet turn after it must still notify nobody, on the marker that keeps the worker listening while that child is owed a report.
  it("reminds the TPM to check list_agents on an empty finish, and only then", async () => {
    const h = await drive({
      role: "tpm",
      forms: true,
      prompts: [finished(""), finished("\n\nOpened the pull request.")],
      turn: async (ctx) => reply(ctx, `waiting\n${QUIET_MARKER}\n`),
    });
    const [empty, full] = h.backend.prompts.map((p) => p.prompt.map((b) => b.text ?? ""));
    expect(empty![0]).toContain("`list_agents`");
    expect(empty![0]).toContain("never `message_agent`");
    const guard = empty!.find((t) => t.startsWith("[eris turn]")) ?? "";
    expect(guard).toContain("list_agents");
    expect(guard).toContain("finished its turn with no text");
    expect(full!.some((t) => t.includes("finished its turn with no text"))).toBe(false);
    expect(said(h, 2, 3)).toContain(WAITING_MARKER);
    expect(said(h, 3, 4)).toContain(QUIET_MARKER);
  });

  // admits: integration: project and initiative URLs inside a child agent's completion report must not trigger `[eris turn] The user attached ...` and force redundant re-audits in the parent TPM.
  it("does not treat project or initiative URLs inside a child report as user-attached containers", async () => {
    const report = finished(
      `\n\nAudited ${TRACKER}/acme/project/alpha-111111111111 under ${TRACKER}/acme/initiative/road-222222222222.`,
    );
    const h = await drive({
      role: "tpm",
      forms: true,
      prompts: [report],
      turn: async (ctx) => reply(ctx, `ok\n${QUIET_MARKER}\n`),
    });
    const blocks = h.backend.prompts[0]!.prompt.map((b) => b.text ?? "");
    expect(blocks.some((t) => t.includes("The user attached"))).toBe(false);
    expect(blocks.some((t) => t.includes("The user named"))).toBe(false);
    expect(blocks[0]).toContain('`relation: "child"` (or `"sibling"` when you are yourself a child agent');
  });

  // admits: integration: reloading a session via `session/load` in a fresh proxy process must not re-inject an unchanged `[eris session]` preamble, and must still re-brief when the doctrine changes.
  it("skips duplicate [eris session] brief on session/load when unchanged, and re-briefs if doctrine changed", async () => {
    const sb = sandbox("eris-acp-reload-");
    try {
      const makeReg = () =>
        workbenchRegistry({
          home: sb.dir,
          role: "tpm",
          runtime: "opencode",
          env: {},
          runner: { run: async () => ({ kind: "ok", code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }) },
          now: () => 1_700_000_000_000,
        });
      const first = await drive({ role: "tpm", forms: true, prompts: ["initial turn"], turn: async (ctx) => reply(ctx, "ok"), registry: makeReg() });
      expect(first.backend.prompts[0]!.prompt.some((b) => (b.text ?? "").startsWith("[eris session]"))).toBe(true);

      const resumed = await drive({
        role: "tpm",
        forms: true,
        openMethod: "session/load",
        sessionId: "fake_1",
        prompts: ["continue after reconnect"],
        turn: async (ctx) => reply(ctx, "ok"),
        registry: makeReg(),
      });
      expect(resumed.backend.prompts[0]!.prompt.some((b) => (b.text ?? "").startsWith("[eris session]"))).toBe(false);

      const changed = await drive({
        role: "tpm",
        forms: true,
        openMethod: "session/load",
        sessionId: "fake_1",
        doctrine: "Other (other@111111111111)",
        prompts: ["after doctrine change"],
        turn: async (ctx) => reply(ctx, "ok"),
        registry: makeReg(),
      });
      expect(changed.backend.prompts[0]!.prompt.some((b) => (b.text ?? "").startsWith("[eris session]"))).toBe(true);
    } finally {
      sb.cleanup();
    }
  });
});

describe("receipt-free choices", () => {
  const ask = (...lines: string[]) => async (ctx: TurnContext, n: number) => reply(ctx, n === 0 ? `${lines.join("\n")}\n` : `${ctx.prompt.prompt[0]!.text}\n`);
  const approve = () => ({ action: "accept", content: { choice: "approve" } });

  // admits: integration: a choice line must end in a two-button form, the answer must reach the agent before the host's prompt is answered, and no answer may record a receipt (the proxy's `recordDoor` stays unused); this spans both peers.
  it("asks Approve/Skip, tells the agent the answer and records nothing", async () => {
    const yes = await drive({ role: "tpm", forms: true, prompts: ["go"], turn: ask("eris-choice: Resolve the empty review Epic?"), answer: approve });
    expect(yes.forms).toHaveLength(1);
    expect(yes.forms[0].message).toContain("Resolve the empty review Epic?");
    expect(yes.forms[0].requestedSchema.properties.choice.oneOf.map((o: any) => o.title)).toEqual(["Approve", "Skip"]);
    expect(yes.backend.prompts[1]!.prompt[0]!.text).toContain("The user approved it in a form");
    expect(yes.backend.prompts[1]!.prompt[0]!.text).toContain("records no gate receipt");
    expect(yes.recorded).toEqual([]);
    expect(said(yes, 2, 3)).not.toContain("eris-choice");
    expect(yes.frames.find((f) => f.id === 3).result.stopReason).toBe("end_turn");

    const skip = await drive({ role: "tpm", forms: true, prompts: ["go"], turn: ask("eris-choice: Run the harmonize?"), answer: () => ({ action: "accept", content: { choice: "skip" } }) });
    expect(skip.backend.prompts[1]!.prompt[0]!.text).toContain("The user skipped it");
    expect(skip.recorded).toEqual([]);

    const ignored = await drive({ role: "tpm", forms: true, prompts: ["go"], turn: ask("eris-choice: Run the harmonize?"), answer: () => ({ action: "cancel" }) });
    expect(said(ignored, 2, 3)).toContain("Needs your answer** (the form was not answered)");
    expect(ignored.recorded).toEqual([]);
  });

  // admits: boundary: more than three questions in a turn must not open more than three forms, a multi-way pick must not open one at all (the U4 default), and a host with no forms must get chat only; each of those breaks a different host.
  it("caps forms at three a turn and puts picks and form-less hosts in the chat", async () => {
    const five = await drive({ role: "tpm", forms: true, prompts: ["go"], turn: ask("eris-choice: one?", "eris-choice: two?", "eris-choice: three?", "eris-choice: four?", "eris-choice: pick | alpha | beta | gamma"), answer: approve });
    expect(five.forms).toHaveLength(3);
    expect(said(five, 2, 3)).toContain("(too many forms in one turn): four?");
    expect(said(five, 2, 3)).toContain("(a pick among several): pick\n  1. alpha\n  2. beta\n  3. gamma");
    expect(five.recorded).toEqual([]);

    const none = await drive({ role: "tpm", forms: false, prompts: ["go"], turn: ask("eris-choice: one?") });
    expect([none.forms, none.recorded]).toEqual([[], []]);
    expect(said(none, 2, 3)).toContain("(this app cannot show a form): one?");
  });

  // admits: boundary: a question carrying a credential must be refused before it reaches the host or the chat, since both are outbound text.
  it("does not show a question that holds a credential", async () => {
    const token = `${"ghp"}_${"a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"}`;
    const h = await drive({ role: "tpm", forms: true, prompts: ["go"], turn: ask(`eris-choice: Use ${token} to push?`), answer: approve });
    expect(h.forms).toEqual([]);
    expect(JSON.stringify(h.frames)).not.toContain(token);
  });
});

describe("one-way doors", () => {
  const doorTurn = async (ctx: TurnContext, n: number) => reply(ctx, n === 0 ? "Ready.\neris-door: ABC-1 merge the auth change (sign: https://dash.sibylline.group/mandate/requests/r1)\n" : `${ctx.prompt.prompt[0]!.text}\n`);

  // admits: integration: a door line must end in a form, an approval must reach the agent before the host's prompt is answered, and only an approval may record a receipt; this is a multi-step exchange across both peers.
  it("asks the host, tells the agent, and records a sign-off only on approve", async () => {
    const approve = await drive({ role: "loop", forms: true, prompts: ["ship ABC-1"], turn: doorTurn, answer: () => ({ action: "accept", content: { decision: "approve" } }) });
    expect(approve.forms).toHaveLength(1);
    expect(approve.forms[0].message).toContain("merge the auth change");
    expect(approve.forms[0].message).toContain("https://dash.sibylline.group/mandate/requests/r1");
    expect(approve.recorded.map((d) => [d.issue, d.what])).toEqual([["ABC-1", "merge the auth change"]]);
    expect(approve.backend.prompts).toHaveLength(2);
    expect(approve.backend.prompts[1]!.prompt[0]!.text).toContain("The user approved it in a form. A door-signoff receipt was recorded on ABC-1.");
    expect(approve.frames.find((f) => f.id === 3).result.stopReason).toBe("end_turn");
    expect(said(approve, 2, 3)).not.toContain("eris-door");

    const deny = await drive({ role: "loop", forms: true, prompts: ["ship ABC-1"], turn: doorTurn, answer: () => ({ action: "accept", content: { decision: "deny" } }) });
    expect(deny.recorded).toEqual([]);
    expect(deny.backend.prompts[1]!.prompt[0]!.text).toContain("The user denied it");

    const ignored = await drive({ role: "loop", forms: true, prompts: ["ship ABC-1"], turn: doorTurn, answer: () => ({ action: "cancel" }) });
    expect([ignored.recorded, ignored.backend.prompts.length]).toEqual([[], 1]);
    expect(said(ignored, 2, 3)).toContain("Needs your sign-off** (the form was not answered)");
  });

  // admits: integration: a host that cannot show a form must get the question in the chat, with no form sent and nothing recorded, or the turn hangs on a request it cannot answer.
  it("asks in the chat when the host has no forms", async () => {
    const h = await drive({ role: "loop", forms: false, prompts: ["ship ABC-1"], turn: doorTurn });
    expect([h.forms, h.recorded, h.backend.prompts.length]).toEqual([[], [], 1]);
    expect(said(h, 2, 3)).toContain("**Needs your sign-off** (this app cannot show a form): merge the auth change (ABC-1).");
  });

  // admits: integration: when recording a door-signoff fails while signed in (or on an unlock action, secret, missing issue, or non-git dir), followUp must refuse to say "Go ahead" and instruct the agent not to take the step, and recordSignoff must return structured { ok: false }.
  it("fails closed in followUp and recordSignoff when door-signoff recording fails or names an unlock action", async () => {
    /** When followUp ignores a failed door-signoff recording, the agent is told "Go ahead" without a recorded receipt — observed across the proxy doorLoop, followUp output, and real recordSignoff calls. */
    const failedProxy = await drive({
      role: "loop",
      forms: true,
      prompts: ["ship ABC-1"],
      turn: doorTurn,
      answer: () => ({ action: "accept", content: { decision: "approve" } }),
      recordDoor: () => Effect.succeed({ ok: false, message: "Recording the door-signoff receipt on ABC-1 failed." }),
    });
    expect(failedProxy.backend.prompts).toHaveLength(2);
    const failedText = failedProxy.backend.prompts[1]!.prompt[0]!.text;
    expect(failedText).not.toContain("Go ahead");
    expect(failedText).toContain("Do not take that step");
    expect(failedText).toContain("Recording the door-signoff receipt on ABC-1 failed.");

    // Direct followUp with omitted or ok=false result refuses "Go ahead".
    const door: Door = { issue: "ABC-1", what: "merge", signUrl: undefined };
    expect(followUp(door, "approved")).not.toContain("Go ahead");
    expect(followUp(door, "approved", { ok: false, message: "failed" })).not.toContain("Go ahead");
    expect(followUp(door, "approved", { ok: false, message: "failed" })).toContain("Do not take that step");

    // Standalone (signed out) keeps intentional no-receipt approval flow for non-unlock doors,
    // but still blocks unlock doors and credentials before showing any form.
    const standalone = await drive({
      role: "loop",
      forms: true,
      signedIn: false,
      prompts: ["ship ABC-1"],
      turn: doorTurn,
      answer: () => ({ action: "accept", content: { decision: "approve" } }),
    });
    expect(standalone.backend.prompts[1]!.prompt[0]!.text).toContain("Go ahead with that step");

    const standaloneUnlock = await drive({
      role: "loop",
      forms: true,
      signedIn: false,
      prompts: ["ship ABC-1"],
      turn: async (ctx, n) => reply(ctx, n === 0 ? "Ready.\neris-door: ABC-1 merge\n" : `${ctx.prompt.prompt[0]!.text}\n`),
      answer: () => ({ action: "accept", content: { decision: "approve" } }),
    });
    expect(standaloneUnlock.forms).toEqual([]);
    expect(standaloneUnlock.backend.prompts).toHaveLength(2);
    expect(standaloneUnlock.backend.prompts[1]!.prompt[0]!.text).not.toContain("Go ahead");
    expect(standaloneUnlock.backend.prompts[1]!.prompt[0]!.text).toContain("Do not take that step");

    const secretToken = `${"ghp"}_${"a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"}`;
    const secretDoor = await drive({
      role: "loop",
      forms: true,
      signedIn: true,
      prompts: ["ship ABC-1"],
      turn: async (ctx, n) => reply(ctx, n === 0 ? `Ready.\neris-door: ABC-1 use ${secretToken}\n` : `${ctx.prompt.prompt[0]!.text}\n`),
      answer: () => ({ action: "accept", content: { decision: "approve" } }),
    });
    expect(secretDoor.forms).toEqual([]);
    expect(JSON.stringify(secretDoor.frames)).not.toContain(secretToken);

    const secretSignUrl = await drive({
      role: "loop",
      forms: true,
      signedIn: true,
      prompts: ["ship ABC-1"],
      turn: async (ctx, n) => reply(ctx, n === 0 ? `Ready.\neris-door: ABC-1 publish (sign: https://dash.example.com/r1?token=${secretToken})\n` : `${ctx.prompt.prompt[0]!.text}\n`),
      answer: () => ({ action: "accept", content: { decision: "approve" } }),
    });
    expect(secretSignUrl.forms).toEqual([]);
    expect(JSON.stringify(secretSignUrl.frames)).not.toContain(secretToken);

    // Direct recordSignoff checks: missing issue, credential leak, unlock actions (including Unicode/spacing variants, with no .git/eris note written), and non-git dir.
    const sb = sandbox("eris-acp-doors-");
    try {
      const git = { runner: nodeRunner, env: { ...process.env, HOME: sb.dir } };
      const noIssue = await Effect.runPromise(recordSignoff({ door: { issue: undefined, what: "publish", signUrl: undefined }, cwd: sb.dir, git, env: git.env }));
      expect(noIssue.ok).toBe(false);

      const secretHit = await Effect.runPromise(recordSignoff({ door: { issue: "ABC-1", what: `use ${secretToken}`, signUrl: undefined }, cwd: sb.dir, git, env: git.env }));
      expect(secretHit.ok).toBe(false);

      const nonGit = await Effect.runPromise(recordSignoff({ door: { issue: "ABC-1", what: "publish package", signUrl: undefined }, cwd: sb.dir, git, env: git.env }));
      expect(nonGit.ok).toBe(false);

      const repo = join(sb.dir, "repo");
      mkdirSync(repo);
      Bun.spawnSync(["git", "init", "-q", "-b", "main"], { cwd: repo });
      for (const what of ["merge", "deploy", "effect", "MERGE", "mer\u200Bge", "\uFF4D\uFF45\uFF52\uFF47\uFF45", "door : merge", "note\ndoor: merge", "note\rdoor: deploy"]) {
        const res = await Effect.runPromise(recordSignoff({ door: { issue: "ABC-1", what, signUrl: undefined }, cwd: repo, git, env: git.env }));
        expect(res.ok).toBe(false);
        expect(res.message).toContain("committed, pushed artifact on the PR branch");
      }
      // Invalid issue keys must fail closed before join/CLI execution, and HEAD drift across form wait must refuse.
      for (const badIssue of ["../../escape", "../evil", "ABC-1/../../x", "--flag", "abc-1", ""]) {
        const res = await Effect.runPromise(recordSignoff({ door: { issue: badIssue, what: "publish package", signUrl: undefined }, cwd: repo, git, env: git.env }));
        expect(res.ok, badIssue).toBe(false);
        expect(res.message).toContain("issue key is invalid");
      }
      const emptyWhat = await Effect.runPromise(recordSignoff({ door: { issue: "ABC-1", what: "   ", signUrl: undefined }, cwd: repo, git, env: git.env }));
      expect(emptyWhat.ok).toBe(false);

      writeFileSync(join(repo, "a.txt"), "v1\n");
      Bun.spawnSync(["git", "-c", "user.email=t@e", "-c", "user.name=t", "add", "."], { cwd: repo });
      Bun.spawnSync(["git", "-c", "user.email=t@e", "-c", "user.name=t", "commit", "-qm", "c1"], { cwd: repo });
      const head1 = await Effect.runPromise(headShaOf(git, repo));
      expect(head1).toMatch(/^[0-9a-f]{40}$/);
      writeFileSync(join(repo, "a.txt"), "v2\n");
      Bun.spawnSync(["git", "-c", "user.email=t@e", "-c", "user.name=t", "add", "."], { cwd: repo });
      Bun.spawnSync(["git", "-c", "user.email=t@e", "-c", "user.name=t", "commit", "-qm", "c2"], { cwd: repo });
      const headMoved = await Effect.runPromise(recordSignoff({ door: { issue: "ABC-1", what: "publish package", signUrl: undefined }, cwd: repo, git, env: git.env, expectedHead: head1 }));
      expect(headMoved.ok).toBe(false);
      expect(headMoved.message).toContain("HEAD");
      const nullHead = await Effect.runPromise(recordSignoff({ door: { issue: "ABC-1", what: "publish package", signUrl: undefined }, cwd: repo, git, env: git.env, expectedHead: null }));
      expect(nullHead.ok).toBe(false);
      expect(nullHead.message).toContain("HEAD");
      expect(existsSync(join(repo, ".git", "eris", "ABC-1"))).toBe(false);
    } finally {
      sb.cleanup();
    }
  });

  // admits: algorithmic: parseDoor previously fell back to raw text.trim() when a stripped credential-bearing sign: URL left rest empty, re-exposing credentials in door.what.
  it("parseDoor never re-exposes stripped credential-bearing sign URLs in door.what", () => {
    /** When parseDoor falls back to text.trim() or key-only text, a bare or key-only credential-bearing sign: URL leaks verbatim into door.what or bypasses empty-description checks — observed directly on parseDoor output. */
    const bare = parseDoor("sign: https://user:secretpass@example.com/r1");
    expect(bare).toEqual({ issue: undefined, what: "", signUrl: undefined });
    const keyed = parseDoor("ABC-1 (sign: https://user:secretpass@example.com/r1)");
    expect(keyed).toEqual({ issue: "ABC-1", what: "", signUrl: undefined });
    const keyOnly = parseDoor("ABC-1");
    expect(keyOnly).toEqual({ issue: "ABC-1", what: "", signUrl: undefined });
    const nonHttps = parseDoor("ABC-1 publish (sign: http://user:secretpass@example.com/r1)");
    expect(nonHttps).toEqual({ issue: "ABC-1", what: "publish", signUrl: undefined });
    const doubleSign = parseDoor("sign: https://user:secretpass@example.com/r1 (sign: https://dash.example.com/r2)");
    expect(doubleSign).toEqual({ issue: undefined, what: "", signUrl: undefined });
  });

  // admits: integration: multi-door turns previously dropped doors 2..N, loop sessions did not check door.issue === s.issue, askDoor did not verify HEAD across its wait, and unprompted/prompted doorLoop did not hold s.checking against concurrent session/prompt frames.
  it("handles multi-door turns, loop issue binding, HEAD drift across askDoor, and concurrent prompts during unprompted doorLoop", async () => {
    /** When doorLoop drops doors 2..N or choices, accepts cross-issue or unbound doors in loop sessions, ignores HEAD drift or null HEAD across askDoor, or leaves s.checking unset during door rounds, approvals are dropped, mis-attributed, or interleaved — observed on proxy frames, forms, and prompt ordering. */
    // 1. Multi-door turn: 2 doors in one turn both show forms and record; 4 doors show 3 forms + 1 chat question; cancelled door drains remaining choices to chat.
    const twoDoors = await drive({
      role: "loop",
      forms: true,
      prompts: ["Fix ABC-1"],
      turn: async (ctx, n) => reply(ctx, n === 0 ? "eris-door: ABC-1 publish pkg-a\neris-door: ABC-1 publish pkg-b\n" : "noted.\n"),
      answer: () => ({ action: "accept", content: { decision: "approve" } }),
    });
    expect(twoDoors.forms).toHaveLength(2);
    expect(twoDoors.recorded.map((d) => d.what)).toEqual(["publish pkg-a", "publish pkg-b"]);
    expect(twoDoors.backend.prompts).toHaveLength(3);

    const fourDoors = await drive({
      role: "loop",
      forms: true,
      prompts: ["Fix ABC-1"],
      turn: async (ctx, n) =>
        reply(
          ctx,
          n === 0
            ? "eris-door: ABC-1 step-1\neris-door: ABC-1 step-2\neris-door: ABC-1 step-3\neris-door: ABC-1 step-4\n"
            : "noted.\n",
        ),
      answer: () => ({ action: "accept", content: { decision: "approve" } }),
    });
    expect(fourDoors.forms).toHaveLength(3);
    expect(fourDoors.recorded.map((d) => d.what)).toEqual(["step-1", "step-2", "step-3"]);
    expect(said(fourDoors, 2, 3)).toContain("Needs your sign-off** (too many forms in one turn): step-4 (ABC-1).");

    const doorThenChoiceCancel = await drive({
      role: "loop",
      forms: true,
      prompts: ["Fix ABC-1"],
      turn: async (ctx, n) => reply(ctx, n === 0 ? "eris-door: ABC-1 step-1\neris-choice: Keep cache?\n" : "noted.\n"),
      answer: () => ({ action: "cancel" }),
    });
    expect(said(doorThenChoiceCancel, 2, 3)).toContain("Needs your sign-off** (the form was not answered): step-1 (ABC-1).");
    expect(said(doorThenChoiceCancel, 2, 3)).toContain("Needs your answer** (the form was not answered): Keep cache?");

    // 2. Bound loop session (s.issue = ABC-1) refuses doors targeting another issue or omitting the issue key; unbound loop session (s.issue = undefined) fails closed too.
    const wrongIssue = await drive({
      role: "loop",
      forms: true,
      prompts: ["Fix ABC-1"],
      turn: async (ctx, n) => reply(ctx, n === 0 ? "eris-door: ABC-2 publish release\neris-door: publish unnamed\n" : `${ctx.prompt.prompt[0]!.text}\n`),
      answer: () => ({ action: "accept", content: { decision: "approve" } }),
    });
    expect(wrongIssue.forms).toEqual([]);
    expect(wrongIssue.recorded).toEqual([]);
    expect(wrongIssue.backend.prompts).toHaveLength(3);
    expect(wrongIssue.backend.prompts[1]!.prompt[0]!.text).toContain("bound to ABC-1, not ABC-2");
    expect(wrongIssue.backend.prompts[2]!.prompt[0]!.text).toContain("bound to ABC-1; name ABC-1");

    const unboundLoop = await drive({
      role: "loop",
      forms: true,
      prompts: ["continue without key"],
      turn: async (ctx, n) => reply(ctx, n === 0 ? "eris-door: ABC-1 publish release\n" : `${ctx.prompt.prompt[0]!.text}\n`),
      answer: () => ({ action: "accept", content: { decision: "approve" } }),
    });
    expect(unboundLoop.forms).toEqual([]);
    expect(unboundLoop.recorded).toEqual([]);
    expect(unboundLoop.backend.prompts[1]!.prompt[0]!.text).toContain("not bound to an issue yet");

    // 3. HEAD moving (or unresolved null HEAD) across the askDoor form wait blocks approval without recording.
    let snapCalls = 0;
    const headDrift = await drive({
      role: "loop",
      forms: true,
      prompts: ["Fix ABC-1"],
      turn: async (ctx, n) => reply(ctx, n === 0 ? "eris-door: ABC-1 publish release\n" : `${ctx.prompt.prompt[0]!.text}\n`),
      snapshotHead: () => Effect.sync(() => (snapCalls++ === 0 ? "a".repeat(40) : "b".repeat(40))),
      answer: () => ({ action: "accept", content: { decision: "approve" } }),
    });
    expect(headDrift.forms).toHaveLength(1);
    expect(headDrift.recorded).toEqual([]);
    expect(headDrift.backend.prompts[1]!.prompt[0]!.text).toContain("HEAD");
    expect(headDrift.backend.prompts[1]!.prompt[0]!.text).toContain("Do not take that step");

    const nullSnap = await drive({
      role: "loop",
      forms: true,
      prompts: ["Fix ABC-1"],
      turn: async (ctx, n) => reply(ctx, n === 0 ? "eris-door: ABC-1 publish release\n" : `${ctx.prompt.prompt[0]!.text}\n`),
      snapshotHead: () => Effect.succeed(null),
      answer: () => ({ action: "accept", content: { decision: "approve" } }),
    });
    expect(nullSnap.recorded).toEqual([]);
    expect(nullSnap.backend.prompts[1]!.prompt[0]!.text).toContain("Do not take that step");

    // 4. Unprompted doorLoop holds s.checking so a concurrent host session/prompt waits until the door form and follow-up finish.
    const unpromptedHold = await drive({
      role: "loop",
      forms: true,
      prompts: ["Fix ABC-1", "concurrent-host-prompt"],
      gapsMs: [120],
      turn: async (ctx, n) => {
        if (n === 0) {
          setTimeout(() => ctx.update({ sessionUpdate: "agent_message_chunk", messageId: "bg-door", content: { type: "text", text: "eris-door: ABC-1 publish bg\n" } }), 10);
        }
        return reply(ctx, `turn-${n}\n`);
      },
      answer: async () => {
        await Bun.sleep(180);
        return { action: "accept", content: { decision: "approve" } };
      },
    });
    expect(unpromptedHold.forms).toHaveLength(1);
    expect(unpromptedHold.recorded.map((d) => d.what)).toEqual(["publish bg"]);
    expect(unpromptedHold.backend.prompts.map((p) => p.prompt.at(-1)!.text)).toEqual([
      "Fix ABC-1",
      expect.stringContaining("The user approved it in a form."),
      "concurrent-host-prompt",
    ]);

    // 5. Prompted doorRound holds s.checking so two concurrent host prompts queue serially through their full turns (including doors emitted by queued-1) without interleaving or wiping s.doors.
    const promptedHold = await drive({
      role: "loop",
      forms: true,
      prompts: ["Fix ABC-1"],
      turn: async (ctx, n) => {
        if (n === 0) return reply(ctx, "eris-door: ABC-1 publish one\neris-door: ABC-1 publish two\n");
        if (n === 3) {
          await Bun.sleep(40);
          return reply(ctx, "eris-door: ABC-1 publish queued-1\n");
        }
        return reply(ctx, `turn-${n}\n`);
      },
      onForm: (send, idx, waitId) => {
        if (idx === 0) {
          void waitId(901);
          void waitId(902);
          send({ jsonrpc: "2.0", id: 901, method: "session/prompt", params: { sessionId: "fake_1", prompt: [{ type: "text", text: "queued-1" }] } });
          send({ jsonrpc: "2.0", id: 902, method: "session/prompt", params: { sessionId: "fake_1", prompt: [{ type: "text", text: "queued-2" }] } });
        }
      },
      answer: async () => {
        await Bun.sleep(40);
        return { action: "accept", content: { decision: "approve" } };
      },
    });
    expect(promptedHold.forms).toHaveLength(3);
    expect(promptedHold.recorded.map((d) => d.what)).toEqual(["publish one", "publish two", "publish queued-1"]);
    expect(promptedHold.backend.prompts.map((p) => p.prompt.at(-1)!.text)).toEqual([
      "Fix ABC-1",
      expect.stringContaining("publish one"),
      expect.stringContaining("publish two"),
      "queued-1",
      expect.stringContaining("publish queued-1"),
      "queued-2",
    ]);

    // 6. A defect inside a queued prompt's doorRound still refuses P1, resolves turnDone, and unblocks P2 (no FIFO deadlock).
    let defectSnap = 0;
    const defectRecovery = await drive({
      role: "loop",
      forms: true,
      prompts: ["Fix ABC-1"],
      snapshotHead: () => {
        defectSnap++;
        if (defectSnap === 3) return Effect.die(new Error("boom"));
        return Effect.succeed("a".repeat(40));
      },
      turn: async (ctx, n) => {
        if (n === 0) return reply(ctx, "eris-door: ABC-1 publish initial\n");
        if (n === 2) return reply(ctx, "eris-door: ABC-1 publish will-defect\n");
        return reply(ctx, `turn-${n}\n`);
      },
      onForm: (send, idx, waitId) => {
        if (idx === 0) {
          void waitId(911);
          void waitId(912);
          send({ jsonrpc: "2.0", id: 911, method: "session/prompt", params: { sessionId: "fake_1", prompt: [{ type: "text", text: "queued-defect-p1" }] } });
          send({ jsonrpc: "2.0", id: 912, method: "session/prompt", params: { sessionId: "fake_1", prompt: [{ type: "text", text: "queued-after-defect-p2" }] } });
        }
      },
      answer: async () => {
        await Bun.sleep(20);
        return { action: "accept", content: { decision: "approve" } };
      },
    });
    expect(defectRecovery.frames.find((f) => f.id === 911)?.error?.message).toContain("door round ended unexpectedly");
    expect(defectRecovery.frames.find((f) => f.id === 912)?.result?.stopReason).toBe("end_turn");
    expect(defectRecovery.backend.prompts.map((p) => p.prompt.at(-1)!.text)).toContain("queued-after-defect-p2");
  });

  // admits: algorithmic: safeUrl/signHostsForGateway/doorPreflight must restrict Mandate sign: URLs to configured allow-listed hosts without query, fragment, userinfo, or port spoofing, and still fail closed on credentials in stripped sign URLs.
  it("enforces Mandate signing host allow-list on signUrl across parseDoor, doorPreflight, and runProxy", async () => {
    /** When safeUrl accepts arbitrary https:// hosts or query/fragment strings, an agent can phish the operator into approving on an attacker-controlled host — observed on parseDoor, signHostsForGateway, doorPreflight, and proxy forms. */
    expect([...DEFAULT_SIGN_HOSTS]).toEqual(["dash.sibylline.group"]);
    expect([...signHostsForGateway(undefined)]).toEqual(["dash.sibylline.group"]);
    expect([...signHostsForGateway("https://api.sibylline.group")]).toEqual(["dash.sibylline.group"]);
    expect([...signHostsForGateway("https://mandate.corp.example:8443/v1")]).toEqual(["mandate.corp.example:8443"]);
    for (const badGw of ["http://127.0.0.1:8787", "https://user:pass@mandate.corp.example", "https://mandate.corp.example?x=1", "https://mandate.corp.example#frag", "not-a-url", null]) {
      expect([...signHostsForGateway(badGw)], String(badGw)).toEqual([]);
    }

    // resolveLogin fails closed (gatewayUrl: null -> empty signing host allow-list) on malformed yaks.json or invalid ERIS_ORG.
    const cfgSb = sandbox("eris-acp-login-");
    try {
      mkdirSync(join(cfgSb.dir, ".eris"), { recursive: true, mode: 0o700 });
      writeFileSync(join(cfgSb.dir, ".eris", "yaks.json"), "{not-json", { mode: 0o600 });
      const badFile = await Effect.runPromise(resolveLogin({}, cfgSb.dir, cfgSb.dir));
      expect(badFile).toEqual({ signedIn: false, gatewayUrl: null });
      expect([...signHostsForGateway(badFile.gatewayUrl)]).toEqual([]);

      writeFileSync(join(cfgSb.dir, ".eris", "yaks.json"), "{}", { mode: 0o600 });
      const badOrg = await Effect.runPromise(resolveLogin({ ERIS_ORG: "not-a-ulid" }, cfgSb.dir, cfgSb.dir));
      expect(badOrg).toEqual({ signedIn: false, gatewayUrl: null });
      expect([...signHostsForGateway(badOrg.gatewayUrl)]).toEqual([]);
    } finally {
      cfgSb.cleanup();
    }

    const okDefault = parseDoor("ABC-1 publish release (sign: https://dash.sibylline.group/mandate/requests/r1)");
    expect(okDefault).toEqual({ issue: "ABC-1", what: "publish release", signUrl: "https://dash.sibylline.group/mandate/requests/r1" });

    for (const badSign of [
      "https://evil.example.com/mandate/requests/r1",
      "https://dash.example.com/mandate/requests/r1",
      "https://dash.sibylline.group:8443/mandate/requests/r1",
      "https://dash.sibylline.group.evil.com/mandate/requests/r1",
      "https://dash.sibylline.group./mandate/requests/r1",
      "https://dash.sibylline.group/mandate/requests/r1?x=1",
      "https://dash.sibylline.group/mandate/requests/r1#frag",
      "https://dash.sibylline.group/mandate/requests/r1?",
      "https://dash.sibylline.group/mandate/requests/r1#",
      "https://dash.sibylline.group\\@evil.com/x",
      "https://dash.sibylline.group/mandate/requests/../../logout",
      "https://dash.sibylline.group/mandate/%2e%2e/logout",
    ]) {
      expect(parseDoor(`ABC-1 publish release (sign: ${badSign})`), badSign).toEqual({ issue: "ABC-1", what: "publish release", signUrl: undefined });
    }
    // Trailing punctuation and inline sign: tokens are still stripped so phishing links never leak into door.what.
    expect(parseDoor("ABC-1 Deploy (sign: https://evil.example/phish).")).toEqual({ issue: "ABC-1", what: "Deploy.", signUrl: undefined });
    expect(parseDoor("ABC-1 sign: https://evil.example/phish before deploy")).toEqual({ issue: "ABC-1", what: "before deploy", signUrl: undefined });
    expect(parseDoor("ABC-1 Deploy (sign: https://dash.sibylline.group/mandate/requests/r1).")).toEqual({
      issue: "ABC-1",
      what: "Deploy.",
      signUrl: "https://dash.sibylline.group/mandate/requests/r1",
    });
    expect(parseDoor("ABC-1 publish (sign: javascript:alert(1))").what).not.toContain("javascript:");
    // Any unsafe sign: poisons the whole line even when paired with an allow-listed host.
    expect(parseDoor("ABC-1 publish (sign: https://evil.example.com/r1) (sign: https://dash.sibylline.group/mandate/requests/r2)")).toEqual({
      issue: "ABC-1",
      what: "publish",
      signUrl: undefined,
    });

    // Direct doorPreflight also strips disallowed signUrl on hand-constructed Door objects and rejects secrets in raw sign URLs.
    const directPf = doorPreflight({ issue: "ABC-1", what: "publish", signUrl: "https://evil.example.com/mandate/requests/r1" });
    expect(directPf).toEqual({ kind: "ok", what: "publish", signUrl: undefined });

    // Custom configured gateway host via proxy signUrlHosts permits only that host and strips the default host.
    const customHosts = signHostsForGateway("https://mandate.corp.example");
    const customAllowed = await drive({
      role: "loop",
      forms: true,
      signUrlHosts: customHosts,
      prompts: ["ship ABC-1"],
      turn: async (ctx, n) =>
        reply(
          ctx,
          n === 0
            ? "eris-door: ABC-1 publish one (sign: https://mandate.corp.example/mandate/requests/r1)\neris-door: ABC-1 publish two (sign: https://dash.sibylline.group/mandate/requests/r2)\n"
            : "ok\n",
        ),
      answer: () => ({ action: "accept", content: { decision: "approve" } }),
    });
    expect(customAllowed.forms).toHaveLength(2);
    expect(customAllowed.forms[0].message).toContain("https://mandate.corp.example/mandate/requests/r1");
    expect(customAllowed.forms[1].message).not.toContain("dash.sibylline.group");
  });

  // admits: integration: a session/prompt pipelined ahead of session/new resolving must still mark s.inTurn = true inside prompt() (preventing false unprompted release mid-turn) and reset s.inTurn = false on early refusal.
  it("marks s.inTurn on pipelined session/prompt ahead of session/new and resets on early refusal", async () => {
    /** When fromHost looks up sessions.get(sessionId) before opening resolves, s is undefined and s.inTurn stays false for the first turn, causing unprompted idle timers to fire mid-turn — observed across a pipelined session/new + session/prompt exchange. */
    let formShownBeforeTurnDone = false;
    let turnDone = false;
    const pipelined = await drive({
      role: "loop",
      forms: true,
      pipelineOpenDelayMs: 40,
      prompts: ["Fix ABC-1"],
      turn: async (ctx, n) => {
        if (n === 0) {
          ctx.update({ sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text: "eris-door: ABC-1 publish pipelined\n" } });
          // Wait longer than unpromptedIdleMs (30ms): if s.inTurn were false, unprompted() would fire mid-turn.
          await Bun.sleep(90);
          turnDone = true;
          return "end_turn";
        }
        return reply(ctx, "done\n");
      },
      onForm: () => {
        if (!turnDone) formShownBeforeTurnDone = true;
      },
      answer: () => ({ action: "accept", content: { decision: "approve" } }),
    });
    expect(formShownBeforeTurnDone).toBe(false);
    expect(pipelined.forms).toHaveLength(1);
    expect(pipelined.recorded.map((d) => d.what)).toEqual(["publish pipelined"]);

    // Early refusal on a pipelined first prompt must clear s.inTurn = false so subsequent prompts / unprompted messages are not wedged.
    const refusedThenOk = await drive({
      role: "loop",
      forms: true,
      pipelineOpenDelayMs: 30,
      prompts: ["Fix ABC-1", "Fix ABC-1 retry"],
      contextError: (idx) => (idx === 0 ? ErisError.precondition("acp-doctrine-invalid", { what: "bad doctrine", fix: "fix", docs: "docs/ERRORS.md#acp-doctrine-invalid" }) : null),
      turn: async (ctx) => reply(ctx, "recovered\n"),
    });
    expect(refusedThenOk.frames.find((f) => f.id === 3)?.error?.message).toContain("acp-doctrine-invalid");
    expect(refusedThenOk.frames.find((f) => f.id === 4)?.result?.stopReason).toBe("end_turn");
  });

  // admits: integration: doorLoop ownPrompt calls must time out with session/cancel, drain remaining doors/choices, warn, clean ownPrompts, and release s.checking so queued host prompts run (both prompted and unprompted).
  it("bounds doorLoop ownPrompt with timeout, cancels hung runtime turn, and unblocks queued host prompts", async () => {
    /** When doorLoop awaits ownPrompt without a timeout, a hung runtime reply to a door follow-up holds s.checking indefinitely and deadlocks queued host prompts — observed on prompted and unprompted door rounds with a hanging follow-up turn. */
    const promptedHang = await drive({
      role: "loop",
      forms: true,
      doorPromptTimeoutMs: 80,
      prompts: ["Fix ABC-1"],
      turn: async (ctx, n) => {
        if (n === 0) return reply(ctx, "eris-door: ABC-1 publish first\neris-door: ABC-1 publish second\n");
        if (n === 1) {
          // Hang longer than doorPromptTimeoutMs on the door follow-up prompt.
          await Bun.sleep(400);
          return reply(ctx, "too late\n");
        }
        return reply(ctx, `after-timeout-${n}\n`);
      },
      onForm: (send, idx, waitId) => {
        if (idx === 0) {
          void waitId(951);
          send({ jsonrpc: "2.0", id: 951, method: "session/prompt", params: { sessionId: "fake_1", prompt: [{ type: "text", text: "queued-after-timeout" }] } });
        }
      },
      answer: () => ({ action: "accept", content: { decision: "approve" } }),
    });
    expect(promptedHang.toRuntime.some((f) => f.method === "session/cancel" && f.params?.sessionId === "fake_1")).toBe(true);
    expect(promptedHang.warnings.some((w) => w.includes("did not finish the door follow-up in time"))).toBe(true);
    expect(promptedHang.frames.find((f) => f.id === 3)?.error?.message).toContain("did not finish the door follow-up in time");
    // Second door from turn 0 must be drained to chat instead of silently dropped or stalling.
    expect(said(promptedHang, 2, 3)).toContain("Needs your sign-off** (the previous step failed): publish second (ABC-1).");
    // Queued host prompt 951 must be unblocked and finish cleanly.
    expect(promptedHang.frames.find((f) => f.id === 951)?.result?.stopReason).toBe("end_turn");
    expect(promptedHang.backend.prompts.map((p) => p.prompt.at(-1)!.text)).toContain("queued-after-timeout");

    // Unprompted door round timeout surfaces the error in chat and releases s.checking for the next host prompt.
    const unpromptedHang = await drive({
      role: "loop",
      forms: true,
      doorPromptTimeoutMs: 80,
      prompts: ["Fix ABC-1", "after-unprompted-timeout"],
      gapsMs: [120],
      turn: async (ctx, n) => {
        if (n === 0) {
          setTimeout(() => ctx.update({ sessionUpdate: "agent_message_chunk", messageId: "bg-hang", content: { type: "text", text: "eris-door: ABC-1 publish bg-hang\n" } }), 10);
          return reply(ctx, "turn-0\n");
        }
        if (n === 1) {
          await Bun.sleep(400);
          return reply(ctx, "bg-late\n");
        }
        return reply(ctx, "recovered-host\n");
      },
      answer: () => ({ action: "accept", content: { decision: "approve" } }),
    });
    expect(unpromptedHang.toRuntime.some((f) => f.method === "session/cancel" && f.params?.sessionId === "fake_1")).toBe(true);
    expect(unpromptedHang.frames.find((f) => f.id === 4)?.result?.stopReason).toBe("end_turn");
    expect(said(unpromptedHang, 3, 4)).toContain("did not finish the door follow-up in time");

    // Unprompted blocked unlock door that emits QUIET_MARKER before timing out must NOT append QUIET_MARKER after the error notice,
    // and late chunks emitted during cancel drain must be dropped without bleeding into the next prompt.
    const quietBlockedHang = await drive({
      role: "loop",
      forms: true,
      doorPromptTimeoutMs: 80,
      prompts: ["Fix ABC-1", "clean-next-prompt"],
      gapsMs: [120],
      turn: async (ctx, n) => {
        if (n === 0) {
          setTimeout(() => ctx.update({ sessionUpdate: "agent_message_chunk", messageId: "bg-unlock", content: { type: "text", text: "eris-door: ABC-1 merge\n" } }), 10);
          return reply(ctx, "turn-0\n");
        }
        if (n === 1) {
          ctx.update({ sessionUpdate: "agent_message_chunk", messageId: "m-quiet", content: { type: "text", text: `${QUIET_MARKER}\n` } });
          setTimeout(() => ctx.update({ sessionUpdate: "agent_message_chunk", messageId: "m-late", content: { type: "text", text: "eris-door: ABC-1 stale-late-door\n" } }), 100);
          await Bun.sleep(120);
          return "end_turn";
        }
        return reply(ctx, "next-turn-ok\n");
      },
    });
    expect(quietBlockedHang.forms).toEqual([]);
    const betweenUnprompted = said(quietBlockedHang, 3, 4);
    expect(betweenUnprompted).toContain("did not finish the door follow-up in time");
    expect(betweenUnprompted).not.toContain(QUIET_MARKER);
    expect(quietBlockedHang.frames.find((f) => f.id === 4)?.result?.stopReason).toBe("end_turn");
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

describe("a child that stalls without reporting", () => {
  const CLOSING = "If there is nothing for you to act on or say to the user, stay silent by responding with only `<!-- linear:status:quiet -->`.";
  const STALL = { afterMs: 150, tickMs: 20, checkMs: 2_000 };
  /** A turn that starts a child the way OpenCode reports it: a script's tool call, with the MCP calls it made beside its output. */
  const spawn = (ctx: TurnContext, name: string): void =>
    ctx.update({
      sessionUpdate: "tool_call_update",
      toolCallId: `call_${name}`,
      status: "completed",
      content: [],
      rawOutput: { metadata: { toolCalls: [{ tool: "linear_workbench.spawn_agent", status: "completed", input: { target: "eris-loop", name, task: "ABC-1: fix it" } }] } },
    });

  // admits: algorithmic: the worker closes every report prompt with its own line and sends reports that ended together as one prompt (44 of 44 and 21 of 44 in recorded sessions); reading either as the child's text loses an empty finish or a second child.
  it("reads every report in a prompt, past the worker's closing line", () => {
    const text = `Child agent "api" (ses_1) finished its turn:\n\n\n\n${CLOSING}\nChild agent "web" (ses_2) stopped with an error: boom\n\n${CLOSING}`;
    expect(childReports(text)).toEqual([
      { kind: "result", name: "api", id: "ses_1", empty: true },
      { kind: "error", name: "web", id: "ses_2", empty: false },
    ]);
    expect(childReports(`Please look at this:\n${text}`)).toEqual([]);
  });

  // admits: integration: a child started in one turn and silent past the deadline must bring the agent a check between prompts, the turn that started it must leave the worker listening, and a check that names the child must reach the user with no marker; seen on the frames the host gets.
  it("checks on a silent child past the deadline and tells the user when it stalled", async () => {
    const h = await drive({
      role: "tpm",
      forms: true,
      stall: STALL,
      gapsMs: [500],
      prompts: ["Dispatch ABC-1", "thanks"],
      turn: async (ctx, n) => {
        if (n === 0) spawn(ctx, "abc-1-fix");
        return reply(ctx, ["Started abc-1-fix.\n", '"abc-1-fix" is still working after 0 minutes with no report: it has stalled. I can message it.\n', "ok\n"][n]!);
      },
    });
    const check = h.backend.prompts[1]!.prompt.map((b) => b.text ?? "").join("");
    expect(check).toContain("Stall check");
    expect(check).toContain('"abc-1-fix"');
    expect(check).toContain("`list_agents`");
    expect(said(h, 2, 3)).toContain(WAITING_MARKER);
    const between = said(h, 3, 4);
    expect(between).toContain("has stalled");
    expect(between).not.toContain(QUIET_MARKER);
    expect(between).not.toContain(WAITING_MARKER);
    expect(h.backend.prompts).toHaveLength(3);
  });

  // admits: integration: a child that reports in time, or that list_agents shows idle, must cost no notification; a stall check whose agent wrote the quiet marker must stay quiet and leave the worker listening only while another child is watched.
  it("stays quiet when the child reported in time, or the check finds it idle", async () => {
    const h = await drive({
      role: "tpm",
      forms: true,
      stall: { ...STALL, afterMs: 300 },
      gapsMs: [50, 700],
      prompts: ["Dispatch ABC-1 and ABC-2", `Child agent "abc-2" (ses_2) finished its turn:\n\nOpened the pull request.\n\n${CLOSING}`, "thanks"],
      turn: async (ctx, n) => {
        if (n === 0) (spawn(ctx, "abc-1"), spawn(ctx, "abc-2"));
        return reply(ctx, [`Started both.\n`, `${QUIET_MARKER}\n`, `${QUIET_MARKER}\n`, "ok\n"][n]!);
      },
    });
    const checks = h.backend.prompts.filter((p) => p.prompt.some((b) => b.text?.includes("Stall check")));
    expect(checks).toHaveLength(1);
    expect(checks[0]!.prompt[0]!.text).toContain('"abc-1"');
    expect(checks[0]!.prompt[0]!.text).not.toContain('"abc-2"');
    expect(said(h, 3, 4)).toContain(WAITING_MARKER);
    expect(said(h, 4, 5)).toContain(QUIET_MARKER);
    expect(said(h, 4, 5)).not.toContain(WAITING_MARKER);
  });

  // admits: integration: a turn that tells the user a child's news and starts the next one must still notify; a waiting marker added to it would hide that news. The proxy adds the marker, so only its output shows it.
  it("adds no marker to a reply to a child's report that also starts a child", async () => {
    const h = await drive({
      role: "tpm",
      forms: true,
      prompts: [`Child agent "abc-1" (ses_1) finished its turn:\n\nOpened the pull request.\n\n${CLOSING}`],
      turn: async (ctx) => (spawn(ctx, "abc-2"), reply(ctx, "ABC-1 is ready to merge. Started abc-2.\n")),
    });
    expect(said(h, 2, 3)).toBe("ABC-1 is ready to merge. Started abc-2.\n");
  });

  // admits: integration: a host prompt arriving mid-check must not interleave with it (two turns in one runtime session), and a check the agent never finishes must still reach the user; seen on prompt order and on eris's own notice.
  it("holds a host prompt until the check ends, and tells the user itself when the check fails", async () => {
    const h = await drive({
      role: "tpm",
      forms: true,
      stall: { ...STALL, checkMs: 250 },
      gapsMs: [220],
      prompts: ["Dispatch ABC-1", "status?"],
      turn: async (ctx, n) => {
        if (n === 0) spawn(ctx, "abc-1");
        if (n === 1) await Bun.sleep(600);
        return reply(ctx, ["Started.\n", "late\n", "all good\n"][n]!);
      },
    });
    expect(h.backend.prompts.map((p) => p.prompt.at(-1)!.text)).toEqual([expect.stringContaining("Dispatch"), expect.stringContaining("Stall check"), "status?"]);
    expect(said(h, 3, 4)).toContain('No report from "abc-1"');
    expect(said(h, 3, 4)).toContain("all good");
  });
});
