/**
 * fakes.ts — an in-memory ACP host and agent, for tests of every `eris acp` role without a live
 * model or process. `connectFakes()` joins a `FakeAcpClient` (the host side: a coding worker) to a
 * `FakeAcpBackend` (the agent side: a runtime) through a pipe that encodes and decodes every frame
 * with the contract's codec, so a frame the contract refuses fails the test that sent it.
 *
 * Invariants:
 *  - Every frame crosses as one encoded line and is decoded on the far side; nothing is passed by
 *    reference.
 *  - A request to an unknown method answers `methodNotFound`; a client with no elicitation handler
 *    answers `cancel`, as a host with nobody watching does.
 */

import * as Result from "effect/Result";
import {
  ACP_ERRORS,
  ACP_PROTOCOL_VERSION,
  type AcpFrame,
  type ConfigOption,
  decodeFrame,
  type ElicitationCreateParams,
  encodeFrame,
  isNotification,
  isRequest,
  type PromptParams,
  type PromptResult,
  type SessionUpdateParams,
} from "./contract";

type Handler = (method: string, params: unknown) => Promise<unknown>;
type Notify = (method: string, params: unknown) => void;

/** One side of the pipe: sends requests and notifications, answers the other side's requests. */
class Peer {
  private next = 1;
  private readonly waiting = new Map<string | number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  /** Every line this side sent, in order: what a trace of the wire would hold. */
  readonly sent: string[] = [];
  other: { receive(line: string): Promise<void> } | undefined;

  constructor(
    private readonly handle: Handler,
    private readonly notified: Notify,
  ) {}

  request(method: string, params: unknown): Promise<unknown> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.send({ jsonrpc: "2.0", method, params });
  }

  private send(frame: AcpFrame): void {
    const line = encodeFrame(frame);
    this.sent.push(line);
    const to = this.other;
    if (to === undefined) throw new Error("fake ACP peer is not connected");
    queueMicrotask(() => void to.receive(line.trimEnd()));
  }

  /** Take one line from the other side. */
  async receive(line: string): Promise<void> {
    const r = decodeFrame(line);
    if (Result.isFailure(r)) throw new Error(`fake ACP peer received a bad frame: ${r.failure}`);
    const f = r.success;
    if (isRequest(f)) {
      try {
        this.send({ jsonrpc: "2.0", id: f.id, result: await this.handle(f.method, f.params) });
      } catch (e) {
        const code = e instanceof FakeRpcError ? e.code : ACP_ERRORS.internal;
        this.send({ jsonrpc: "2.0", id: f.id, error: { code, message: e instanceof Error ? e.message : "error" } });
      }
    } else if (isNotification(f)) this.notified(f.method, f.params);
    else {
      const w = this.waiting.get(f.id ?? "");
      if (w === undefined) return;
      this.waiting.delete(f.id ?? "");
      if ("error" in f) w.reject(new FakeRpcError(f.error.code, f.error.message));
      else w.resolve(f.result);
    }
  }
}

/** A JSON-RPC error a fake raises or receives. */
export class FakeRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
    this.name = "FakeRpcError";
  }
}

/** What a scripted turn may do while it runs. */
export interface TurnContext {
  readonly sessionId: string;
  readonly prompt: PromptParams;
  /** Stream one `session/update` to the client. */
  update(update: SessionUpdateParams["update"]): void;
  /** Ask the client a form; resolves to its answer. */
  elicit(params: ElicitationCreateParams): Promise<unknown>;
}

export interface FakeBackendOptions {
  readonly name?: string;
  readonly configOptions?: ReadonlyArray<ConfigOption>;
  /** Extra `sessionCapabilities` the backend advertises (`additionalDirectories: {}`, say). */
  readonly sessionCapabilities?: Readonly<Record<string, unknown>>;
  /** The turn: defaults to one `agent_message_chunk` echoing the prompt, then `end_turn`. */
  readonly onPrompt?: (ctx: TurnContext) => Promise<PromptResult["stopReason"]>;
}

/** The agent side: answers `initialize`, `session/*`, and runs a scripted turn per prompt. */
export class FakeAcpBackend {
  readonly peer: Peer;
  readonly sessions = new Map<string, { configOptions: ConfigOption[]; closed: boolean; opened: Record<string, unknown> }>();
  /** Every prompt the backend was sent, in order. */
  readonly prompts: PromptParams[] = [];
  private count = 0;

  constructor(private readonly opts: FakeBackendOptions = {}) {
    this.peer = new Peer((m, p) => this.handle(m, p), () => {});
  }

  private async handle(method: string, params: unknown): Promise<unknown> {
    const p = (params ?? {}) as Record<string, any>;
    switch (method) {
      case "initialize":
        return { protocolVersion: ACP_PROTOCOL_VERSION, agentCapabilities: { loadSession: false, mcpCapabilities: { http: true }, sessionCapabilities: { close: {}, delete: {}, ...this.opts.sessionCapabilities } }, agentInfo: { name: this.opts.name ?? "fake", version: "0" } };
      case "session/new": {
        const sessionId = `fake_${++this.count}`;
        const configOptions = (this.opts.configOptions ?? []).map((o) => ({ ...o, options: [...o.options] }));
        this.sessions.set(sessionId, { configOptions, closed: false, opened: p });
        return { sessionId, configOptions };
      }
      case "session/load": {
        const sessionId = typeof p.sessionId === "string" ? p.sessionId : `fake_${++this.count}`;
        const configOptions = (this.opts.configOptions ?? []).map((o) => ({ ...o, options: [...o.options] }));
        this.sessions.set(sessionId, { configOptions, closed: false, opened: p });
        return { configOptions };
      }
      case "session/set_config_option": {
        const s = this.session(p.sessionId);
        const opt = s.configOptions.find((o) => o.id === p.configId);
        if (opt === undefined || !opt.options.some((v) => v.value === p.value)) throw new FakeRpcError(ACP_ERRORS.invalidParams, `no ${p.configId} value ${p.value}`);
        s.configOptions = s.configOptions.map((o) => (o.id === p.configId ? { ...o, currentValue: p.value } : o));
        return { configOptions: s.configOptions };
      }
      case "session/prompt": {
        const prompt = p as PromptParams;
        this.session(prompt.sessionId);
        this.prompts.push(prompt);
        const ctx: TurnContext = {
          sessionId: prompt.sessionId,
          prompt,
          update: (update) => this.peer.notify("session/update", { sessionId: prompt.sessionId, update }),
          elicit: (form) => this.peer.request("elicitation/create", form),
        };
        const turn = this.opts.onPrompt ?? (async (c: TurnContext) => (c.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: c.prompt.prompt.map((b) => b.text ?? "").join("") } }), "end_turn" as const));
        return { stopReason: await turn(ctx) };
      }
      case "session/close":
      case "session/delete":
        this.session(p.sessionId).closed = true;
        return {};
      default:
        throw new FakeRpcError(ACP_ERRORS.methodNotFound, `method not found: ${method}`);
    }
  }

  private session(id: unknown) {
    const s = typeof id === "string" ? this.sessions.get(id) : undefined;
    if (s === undefined || s.closed) throw new FakeRpcError(ACP_ERRORS.invalidParams, "unknown session");
    return s;
  }
}

export interface FakeClientOptions {
  /** Advertise form elicitation (default true). */
  readonly forms?: boolean;
  /** How the human answers a form; absent, every form is cancelled. */
  readonly onElicit?: (params: ElicitationCreateParams) => Promise<unknown>;
}

/** The host side: a coding worker that opens sessions, prompts them and collects their updates. */
export class FakeAcpClient {
  readonly peer: Peer;
  readonly updates: SessionUpdateParams[] = [];
  readonly forms: ElicitationCreateParams[] = [];

  constructor(private readonly opts: FakeClientOptions = {}) {
    this.peer = new Peer(
      (m, p) => this.handle(m, p),
      (m, p) => {
        if (m === "session/update") this.updates.push(p as SessionUpdateParams);
      },
    );
  }

  private async handle(method: string, params: unknown): Promise<unknown> {
    if (method === "elicitation/create") {
      const form = params as ElicitationCreateParams;
      this.forms.push(form);
      return this.opts.onElicit === undefined ? { action: "cancel" } : this.opts.onElicit(form);
    }
    throw new FakeRpcError(ACP_ERRORS.methodNotFound, `Client method not supported: ${method}`);
  }

  initialize(): Promise<unknown> {
    return this.peer.request("initialize", { protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: this.opts.forms === false ? {} : { elicitation: { form: {} } }, clientInfo: { name: "fake-host" } });
  }

  newSession(cwd: string, mcpServers: ReadonlyArray<unknown> = []): Promise<{ sessionId: string; configOptions?: ConfigOption[] }> {
    return this.peer.request("session/new", { cwd, mcpServers }) as Promise<{ sessionId: string; configOptions?: ConfigOption[] }>;
  }

  prompt(sessionId: string, text: string): Promise<PromptResult> {
    return this.peer.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] }) as Promise<PromptResult>;
  }

  setConfigOption(sessionId: string, configId: string, value: string): Promise<unknown> {
    return this.peer.request("session/set_config_option", { sessionId, configId, value });
  }

  close(sessionId: string): Promise<unknown> {
    return this.peer.request("session/close", { sessionId });
  }
}

/** A client and a backend joined by an in-memory pipe. */
export function connectFakes(client: FakeAcpClient, backend: FakeAcpBackend): { client: FakeAcpClient; backend: FakeAcpBackend } {
  client.peer.other = backend.peer;
  backend.peer.other = client.peer;
  return { client, backend };
}
