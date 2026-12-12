/**
 * proxy.ts — the session between a host (a Workbench coding worker) and a runtime (`opencode acp`).
 *
 * Every frame passes through. Four things are changed on the way:
 *  - `initialize`'s answer names the Eris agent;
 *  - any `configOptions` gain `Auto (Doctrine)` as the model list's first entry, current until the
 *    operator picks a model;
 *  - a prompt is routed (model, effort and profile from the doctrine and the operator's words) and,
 *    when its brief is new, carries it;
 *  - an `eris-stage:` line in the agent's message becomes a `plan` update.
 *
 * Invariants:
 *  - a line nothing changed is forwarded as it came, so a field the contract does not know survives;
 *  - the proxy's own requests to the runtime carry ids starting `eris:`, and their answers never reach
 *    the host;
 *  - every request the host sent is answered: by the runtime, by the proxy, or with an error when the
 *    runtime ends first;
 *  - the proxy asks the host for nothing, so an agent being discovered never opens a form;
 *  - the profile only rises within a session;
 *  - a doctrine that does not read fails the prompt, not the session: it is read again on the next one.
 */

import type { Readable } from "node:stream";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Result from "effect/Result";
import { ErisError, fn } from "@sibylline-labs/hera/cli";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { type AcpRole, parseRoutingOverride, resolveExecutionPolicy, type RoutingProfile } from "eris/gates-contract";
import { type Duplex, eachLine, type Line } from "../../src/cli/gateway";
import { brief } from "./brief";
import { escalation, type SessionContext } from "./context";
import {
  ACP_ERRORS,
  ACP_FRAME_MAX_BYTES,
  type AcpFrame,
  acpTargetName,
  type ConfigOption,
  decodeFrame,
  encodeFrame,
  InitializeResult,
  isRequest,
  isResponse,
  type JsonRpcFailure,
  type JsonRpcId,
  type JsonRpcRequest,
  type JsonRpcSuccess,
  NewSessionParams,
  PromptParams,
  SessionIdParams,
  SessionUpdateParams,
  SetConfigOptionParams,
} from "./contract";
import { AUTO_MODEL, configOptionsOf, effortOption, hostOptions, matchModel, modelOption, operatorText, pathsIn } from "./routing";
import { planUpdate, type Stage, StageFilter, stagesOf } from "./stages";

/** The requests that open a session. */
const OPENS = new Set(["session/new", "session/load", "session/resume", "session/fork"]);
/** How long the runtime has to answer a setting the proxy changes before a prompt. */
const SETTING_TIMEOUT_MS = 15_000;

const readInitialize = HeraSchema.decodeResult(InitializeResult);
const readNewSession = HeraSchema.decodeResult(NewSessionParams);
const readPrompt = HeraSchema.decodeResult(PromptParams);
const readSessionId = HeraSchema.decodeResult(SessionIdParams);
const readSetOption = HeraSchema.decodeResult(SetConfigOptionParams);
const readUpdate = HeraSchema.decodeResult(SessionUpdateParams);

export interface ProxyInput {
  readonly role: AcpRole;
  readonly version: string;
  readonly runtimeLabel: string;
  readonly host: Readable;
  readonly toHost: (line: string) => void;
  readonly runtime: Duplex;
  /** What a prompt in `cwd` is answered under; read again for each prompt. */
  readonly context: (cwd: string) => Effect.Effect<SessionContext, ErisError>;
  readonly signedIn: boolean;
  readonly warn: (line: string) => void;
  /** Sees every line each way, as it was sent. */
  readonly trace: (direction: "host>eris" | "eris>runtime" | "runtime>eris" | "eris>host", line: string) => void;
}

interface Session {
  readonly cwd: string;
  readonly servers: ReadonlyArray<string>;
  /** The runtime's options as it last reported them. */
  options: ReadonlyArray<ConfigOption>;
  /** The model the runtime chose before anyone asked for one. */
  runtimeModel: string | undefined;
  /** What the operator picked in the host, and asked for in words; the later of the two wins. */
  pickedModel: string | undefined;
  spokenModel: string | undefined;
  effort: string | undefined;
  profile: RoutingProfile;
  stages: ReadonlyArray<Stage>;
  stage: string | null;
  runtimePlans: boolean;
  readonly filter: StageFilter;
  /** The last message chunk's other fields, for text let go after it. */
  lastChunk: Readonly<Record<string, unknown>>;
  briefed: string | null;
}

const newSession = (cwd: string, servers: ReadonlyArray<string>): Session => ({
  cwd,
  servers,
  options: [],
  runtimeModel: undefined,
  pickedModel: undefined,
  spokenModel: undefined,
  effort: undefined,
  profile: "spine",
  stages: [],
  stage: null,
  runtimePlans: false,
  filter: new StageFilter(),
  lastChunk: {},
  briefed: null,
});

const okOr = <A, E>(r: Result.Result<A, E>): A | null => (Result.isFailure(r) ? null : r.success);
/** The id of a request too long to read, from its first bytes. */
const idIn = (head: string): JsonRpcId | null => {
  const m = /"id"\s*:\s*(\d+|"[^"\\]{1,128}")/.exec(head)?.[1];
  return m === undefined ? null : (JSON.parse(m) as JsonRpcId);
};

/** Run the session until either side ends. Fails with `acp-runtime-exited` when the runtime ends first. */
export const runProxy = fn("Acp.proxy")(function* (io: ProxyInput) {
  const sessions = new Map<string, Session>();
  const asked = new Map<JsonRpcId, JsonRpcRequest>();
  const own = new Map<JsonRpcId, Deferred.Deferred<JsonRpcSuccess | JsonRpcFailure>>();
  /** Sessions being opened: a prompt waits for them, so it never runs before its session's options are known. */
  const opening = new Map<JsonRpcId, Deferred.Deferred<void>>();
  let nextOwn = 1;

  const hostLine = (line: string): void => {
    io.trace("eris>host", line);
    io.toHost(line);
  };
  const runtimeLine = (line: string): void => {
    io.trace("eris>runtime", line);
    io.runtime.write(line);
  };
  const toHost = (frame: AcpFrame): void => hostLine(encodeFrame(frame));
  const answer = (id: JsonRpcId, result: unknown): void => {
    asked.delete(id);
    toHost({ jsonrpc: "2.0", id, result });
  };
  const refuse = (id: JsonRpcId | null, code: number, message: string): void => {
    if (id !== null) asked.delete(id);
    toHost({ jsonrpc: "2.0", id, error: { code, message } });
  };
  const update = (sessionId: string, u: Record<string, unknown> & { readonly sessionUpdate: string }): void => toHost({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: u } });
  const thought = (sessionId: string, text: string): void => update(sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: `${text}\n` } });

  // --- settings the proxy changes itself ---------------------------------------------------------

  /** Set one runtime option; the reason when it did not take. */
  const setOption = fn("Acp.setOption")(function* (sessionId: string, s: Session, configId: string, value: string) {
    const id = `eris:${nextOwn++}`;
    const reply = yield* Deferred.make<JsonRpcSuccess | JsonRpcFailure>();
    own.set(id, reply);
    runtimeLine(encodeFrame({ jsonrpc: "2.0", id, method: "session/set_config_option", params: { sessionId, configId, value } }));
    const got = yield* Effect.timeoutOption(Deferred.await(reply), SETTING_TIMEOUT_MS);
    own.delete(id);
    if (got._tag === "None") return "the runtime did not answer";
    if ("error" in got.value) return got.value.error.message;
    s.options = configOptionsOf(got.value.result) ?? s.options;
    return null;
  });

  // --- prompts -----------------------------------------------------------------------------------

  /** Route a prompt, then send it on with its brief. */
  const prompt = fn("Acp.prompt")(function* (frame: JsonRpcRequest, params: PromptParams, line: string) {
    const { sessionId } = params;
    for (const d of [...opening.values()]) yield* Effect.timeoutOption(Deferred.await(d), SETTING_TIMEOUT_MS);
    const s = sessions.get(sessionId) ?? newSession(process.cwd(), []);
    sessions.set(sessionId, s);
    const read = yield* Effect.result(io.context(s.cwd));
    if (Result.isFailure(read)) return refuse(frame.id, ACP_ERRORS.internal, `${read.failure.slug}: ${read.failure.what} ${read.failure.fix}`);
    const c = read.success;
    const said = operatorText(params);
    const models = modelOption(s.options)?.options.map((o) => o.value) ?? [];
    const override = parseRoutingOverride(said, { models });
    const why = escalation(c, pathsIn(said));
    const exec = resolveExecutionPolicy({ policy: c.policy, role: io.role, escalated: why !== null || s.profile === "deep", override });
    const rose = exec.profile !== s.profile;
    s.profile = exec.profile;
    const notes = exec.refused.map((r) => `${r.field}: kept ${r.kept}, not ${r.asked} (${r.why})`);

    const spoken = matchModel(override.model, models, s.runtimeModel);
    if (spoken !== undefined) s.spokenModel = spoken;
    const routed = override.model === undefined ? exec.model : (c.policy?.routing?.roles?.[io.role]?.model ?? c.policy?.routing?.model);
    const fromDoctrine = matchModel(routed, models, s.runtimeModel);
    if (routed !== undefined && fromDoctrine === undefined) notes.push(`the doctrine's model ${routed} is not in ${io.runtimeLabel}'s list`);
    if (exec.runtime !== undefined && exec.runtime !== "opencode") notes.push(`${exec.runtime} cannot run a session here yet, so this runs on ${io.runtimeLabel}`);
    const model = s.spokenModel ?? s.pickedModel ?? fromDoctrine ?? s.runtimeModel;
    const option = modelOption(s.options);
    if (option !== undefined && model !== undefined && model !== option.currentValue) {
      const failed = yield* setOption(sessionId, s, option.id, model);
      if (failed !== null) notes.push(`could not switch to ${model}: ${failed}`);
    }
    if (override.effort !== undefined) s.effort = override.effort;
    const effort = s.effort ?? exec.effort;
    const efforts = effortOption(s.options);
    if (effort !== undefined && efforts !== undefined && effort !== efforts.currentValue) {
      const failed = efforts.options.some((o) => o.value === effort) ? yield* setOption(sessionId, s, efforts.id, effort) : `${modelOption(s.options)?.currentValue ?? "this model"} does not offer it`;
      if (failed !== null) notes.push(`could not set effort ${effort}: ${failed}`);
    }

    const stages = io.role === "loop" ? stagesOf(c.profiles[exec.profile]?.require ?? [], c.policy) : [];
    const text = brief({ exec, doctrine: c.doctrine, stages, surfaces: c.surfaces, servers: s.servers, signedIn: io.signedIn });
    const fresh = text !== s.briefed;
    if (fresh || notes.length > 0) {
      const running = modelOption(s.options)?.currentValue;
      const because = why !== null && rose ? ` (${why})` : "";
      thought(sessionId, [`Eris: ${c.doctrine}, ${exec.profile} profile${because}${running === undefined ? "" : `, ${running}`}.`, ...notes].join("\n"));
    }
    if (!fresh) return runtimeLine(line);
    s.briefed = text;
    s.stages = stages;
    if (stages.length > 0 && !s.runtimePlans) update(sessionId, planUpdate(stages, s.stage));
    runtimeLine(encodeFrame({ ...frame, params: { ...params, prompt: [{ type: "text", text }, ...params.prompt] } }));
  });

  // --- host to runtime ---------------------------------------------------------------------------

  const fromHost = fn("Acp.fromHost")(function* (l: Line) {
    if (l.kind === "tooLong") return refuse(idIn(l.head), ACP_ERRORS.invalidRequest, `the message is over ${ACP_FRAME_MAX_BYTES} bytes`);
    if (l.text.trim() === "") return;
    const line = `${l.text}\n`;
    io.trace("host>eris", line);
    const decoded = decodeFrame(l.text);
    if (Result.isFailure(decoded)) return refuse(idIn(l.text.slice(0, 512)), ACP_ERRORS.invalidRequest, decoded.failure);
    const frame = decoded.success;
    if (!isRequest(frame)) return runtimeLine(line);
    asked.set(frame.id, frame);
    if (OPENS.has(frame.method)) opening.set(frame.id, yield* Deferred.make<void>());
    if (frame.method === "session/prompt") {
      const params = okOr(readPrompt(frame.params));
      if (params !== null) return yield* prompt(frame, params, line);
    }
    if (frame.method === "session/set_config_option") {
      const params = okOr(readSetOption(frame.params));
      const s = params === null ? undefined : sessions.get(params.sessionId);
      if (params !== null && s !== undefined) {
        if (params.configId === modelOption(s.options)?.id) {
          s.spokenModel = undefined;
          s.pickedModel = params.value === AUTO_MODEL ? undefined : params.value;
          // The runtime has no such model: the next prompt routes one.
          if (params.value === AUTO_MODEL) return answer(frame.id, { configOptions: hostOptions(s.options, undefined) });
        } else if (params.configId === effortOption(s.options)?.id) s.effort = params.value;
      }
    }
    runtimeLine(line);
  });

  // --- runtime to host ---------------------------------------------------------------------------

  /** A result that reports a session's options, as the host should see it. */
  const withOptions = (req: JsonRpcRequest, result: unknown): unknown => {
    const options = configOptionsOf(result);
    const opened = okOr(readNewSession(req.params));
    const sessionId = okOr(readSessionId(result))?.sessionId ?? okOr(readSessionId(req.params))?.sessionId;
    if (sessionId === undefined) return result;
    let s = sessions.get(sessionId);
    if (s === undefined && opened !== null) {
      s = newSession(opened.cwd, opened.mcpServers.map((m) => m.name));
      sessions.set(sessionId, s);
    }
    if (options === null || s === undefined) return result;
    s.options = options;
    s.runtimeModel ??= modelOption(options)?.currentValue;
    return { ...(result as object), configOptions: hostOptions(options, s.pickedModel) };
  };

  const moveTo = (sessionId: string, s: Session, reached: ReadonlyArray<string>): void => {
    for (const id of reached) {
      s.stage = id;
      if (s.stages.length > 0 && !s.runtimePlans) update(sessionId, planUpdate(s.stages, id));
    }
  };
  /** Send the text a filter let go, in the shape of the chunk it came in, then move the live plan. */
  const release = (sessionId: string, s: Session, got: { readonly text: string; readonly stages: ReadonlyArray<string> }): void => {
    if (got.text !== "") update(sessionId, { ...s.lastChunk, sessionUpdate: "agent_message_chunk", content: { type: "text", text: got.text } });
    moveTo(sessionId, s, got.stages);
  };

  const sessionUpdate = (params: SessionUpdateParams, line: string): void => {
    const { sessionId, update: u } = params;
    const s = sessions.get(sessionId);
    if (s === undefined) return hostLine(line);
    const content = u.content as { readonly type?: unknown; readonly text?: unknown } | undefined;
    if (u.sessionUpdate === "agent_message_chunk" && content?.type === "text" && typeof content.text === "string") {
      if (u.messageId !== s.lastChunk.messageId) release(sessionId, s, s.filter.flush());
      s.lastChunk = u;
      const got = s.filter.push(content.text);
      if (got.text === content.text) return hostLine(line);
      return release(sessionId, s, got);
    }
    // Usage and title updates arrive mid-message; anything else ends the text before it.
    if (u.sessionUpdate !== "usage_update" && u.sessionUpdate !== "session_info_update") release(sessionId, s, s.filter.flush());
    if (u.sessionUpdate === "plan") s.runtimePlans = true;
    const options = u.sessionUpdate === "config_option_update" ? configOptionsOf(u) : null;
    if (options === null) return hostLine(line);
    s.options = options;
    update(sessionId, { ...u, configOptions: hostOptions(options, s.pickedModel) });
  };

  /** Pass the runtime's answer to `req` on, as the host should see it. */
  const answered = (req: JsonRpcRequest, frame: JsonRpcSuccess | JsonRpcFailure, line: string): void => {
    if ("error" in frame) return hostLine(line);
    if (req.method === "initialize") {
      const r = okOr(readInitialize(frame.result));
      return r === null ? hostLine(line) : toHost({ ...frame, result: { ...r, agentInfo: { name: acpTargetName(io.role), version: io.version } } });
    }
    const result = withOptions(req, frame.result);
    return result === frame.result ? hostLine(line) : toHost({ ...frame, result });
  };

  const fromRuntime = fn("Acp.fromRuntime")(function* (l: Line) {
    if (l.kind === "tooLong") {
      io.warn(`${io.runtimeLabel} sent a message over ${ACP_FRAME_MAX_BYTES} bytes; it was dropped`);
      const id = idIn(l.head);
      if (id !== null && asked.has(id)) refuse(id, ACP_ERRORS.internal, `${io.runtimeLabel}'s answer is over ${ACP_FRAME_MAX_BYTES} bytes`);
      return;
    }
    if (l.text.trim() === "") return;
    const line = `${l.text}\n`;
    io.trace("runtime>eris", line);
    const decoded = decodeFrame(l.text);
    if (Result.isFailure(decoded)) return io.warn(`${io.runtimeLabel} sent a line that is not ACP; it was dropped`);
    const frame = decoded.success;
    if (isResponse(frame)) {
      const waiting = frame.id === null ? undefined : own.get(frame.id);
      if (waiting !== undefined) return void (yield* Deferred.succeed(waiting, frame));
      if (typeof frame.id === "string" && frame.id.startsWith("eris:")) return;
      const req = frame.id === null ? undefined : asked.get(frame.id);
      if (req === undefined) return hostLine(line);
      const opened = opening.get(req.id);
      opening.delete(req.id);
      if (req.method === "session/prompt") {
        const sessionId = okOr(readSessionId(req.params))?.sessionId;
        const s = sessionId === undefined ? undefined : sessions.get(sessionId);
        if (s !== undefined) release(sessionId!, s, s.filter.flush());
      }
      asked.delete(req.id);
      answered(req, frame, line);
      if (opened !== undefined) yield* Deferred.succeed(opened, undefined);
      return;
    }
    if (!isRequest(frame) && frame.method === "session/update") {
      const params = okOr(readUpdate(frame.params));
      if (params !== null) return sessionUpdate(params, line);
    }
    hostLine(line);
  });

  // --- the two directions ------------------------------------------------------------------------

  const inbound = yield* Effect.forkChild(eachLine(io.runtime.stdout, ACP_FRAME_MAX_BYTES, fromRuntime));
  const hostEnded = eachLine(io.host, ACP_FRAME_MAX_BYTES, fromHost).pipe(Effect.as("host" as const));
  const first = yield* Effect.raceFirst(hostEnded, Fiber.join(inbound).pipe(Effect.as("runtime" as const)));
  if (first === "host") {
    // What the runtime still says after its input closes belongs to the host.
    io.runtime.closeInput();
    yield* Effect.timeoutOption(Fiber.join(inbound), SETTING_TIMEOUT_MS);
    return;
  }
  const end = yield* Effect.timeoutOption(Effect.promise(() => io.runtime.ended), SETTING_TIMEOUT_MS);
  const how = end._tag === "None" ? "closed its output" : end.value.signal !== null ? `was ended by ${end.value.signal}` : `exited with status ${end.value.code}`;
  for (const id of [...asked.keys()]) refuse(id, ACP_ERRORS.internal, `acp-runtime-exited: ${io.runtimeLabel} ${how}`);
  return yield* ErisError.precondition("acp-runtime-exited", {
    what: `${io.runtimeLabel} ${how} while the session was open`,
    fix: "Run 'opencode acp' in the same directory to see why it stops; 'opencode auth list' shows whether it is signed in.",
    docs: "docs/ERRORS.md#acp-runtime-exited",
  });
});
