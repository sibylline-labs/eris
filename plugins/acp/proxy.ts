/**
 * proxy.ts — the session between a host (a Workbench coding worker) and a runtime (`opencode acp`, or
 * Claude Code's ACP adapter).
 *
 * Every frame passes through. These things are changed on the way:
 *  - `initialize`'s answer names the Eris agent;
 *  - a TPM's `session/new` gains the known checkouts outside its folder as `additionalDirectories`, when
 *    the runtime takes them;
 *  - any `configOptions` gain `Auto (Doctrine)` as the model list's first entry, current until the
 *    operator picks a model;
 *  - a prompt is routed (model, effort and profile from the doctrine and the operator's words) and,
 *    when its brief is new, carries it;
 *  - a reviewer's prompt is routed to a review mechanism too (`resolveReviewMechanism`): `none` is answered
 *    here with the reason, once per commit, and what its agent finds is posted when the turn ends (review.ts);
 *  - an `eris-stage:` line in the agent's message becomes a `plan` update;
 *  - an `eris-door:` line ends in a form to the host once the turn is over, and the answer goes back to
 *    the agent in a follow-up prompt before the host's prompt is answered (doors.ts);
 *  - an `eris-choice:` line becomes a two-button form like a door, but nothing is recorded: the answer only
 *    goes back to the agent (choices.ts);
 *  - the worker's quiet marker is taken out of the message and put back at the end, unless the prompt
 *    was a child's error or question report, or a TPM's own text names an audit check that needs the
 *    operator (`QUIET_BREAKERS`);
 *  - a TPM's children are watched (stall.ts): while one is owed a report, a quiet turn, or an
 *    operator's turn that started one, ends on the worker's waiting marker, so the worker keeps listening; past the
 *    doctrine's deadline the proxy prompts the agent to look at it with `list_agents`.
 *
 * Invariants:
 *  - a line nothing changed is forwarded as it came, so a field the contract does not know survives;
 *  - the proxy's own requests to the runtime carry ids starting `eris:`, and their answers never reach
 *    the host;
 *  - every request the host sent is answered: by the runtime, by the proxy, or with an error when the
 *    runtime ends first;
 *  - the proxy asks the host only for a door the agent named during a prompt, so an agent being
 *    discovered never opens a form; its requests to the host carry ids starting `eris:`, and their
 *    answers never reach the runtime;
 *  - a review being posted is finished, and its prompt answered, before the proxy ends, whichever side
 *    closed first: cut off, it would leave a review posted and nobody told;
 *  - the profile only rises within a session;
 *  - a stall check never runs during a host prompt, and a host prompt that arrives during one waits for it;
 *  - a stall check ends quiet only when the agent wrote the quiet marker and named none of the late
 *    children; one that fails or times out is told to the operator by eris itself;
 *  - a doctrine that does not read fails the prompt, not the session: it is read again on the next one.
 */

import { createHash } from "node:crypto";
import type { Readable } from "node:stream";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Result from "effect/Result";
import { ErisError, fn } from "@sibylline-labs/hera/cli";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { type AcpRole, ADVERSARIAL_REVIEW_GATE, effectiveTpmPolicy, parseRoutingOverride, resolveExecutionPolicy, resolveReviewMechanism, type ReviewMechanism, type RoutingProfile } from "eris/gates-contract";
import { type Duplex, eachLine, type Line } from "../../src/cli/gateway";
import { brief, turnNote } from "./brief";
import { escalation, type SessionContext } from "./context";
import { chatChoice, type Choice, CHOICE_FORM_TIMEOUT_MS, choiceFollowUp, choiceForm, CHOICES_PER_PROMPT, isBinary, parseChoice, readChoice, shown, type ChoiceAnswer } from "./choices";
import { chatQuestion, type Door, doorBlocked, doorPreflight, type DoorRecordResult, DOOR_FORM_TIMEOUT_MS, DOORS_PER_PROMPT, followUp, formMessage, parseDoor } from "./doors";
import {
  ACP_ERRORS,
  ACP_FRAME_MAX_BYTES,
  type AcpFrame,
  acpTargetName,
  type ConfigOption,
  decodeFrame,
  type DoorSignoff,
  doorSignoffForm,
  InitializeParams,
  encodeFrame,
  InitializeResult,
  isNotification,
  isRequest,
  isResponse,
  type JsonRpcFailure,
  type JsonRpcId,
  type JsonRpcRequest,
  type JsonRpcSuccess,
  NewSessionParams,
  PromptParams,
  promptText,
  readDoorSignoff,
  SessionIdParams,
  supportsFormElicitation,
  SessionUpdateParams,
  SetConfigOptionParams,
} from "./contract";
import { LinearMentions, workspaceIn } from "./mentions";
import { AUTO_MODEL, configOptionsOf, effortOption, hostOptions, matchModel, modelOption, operatorText, pathsIn } from "./routing";
import { type PullRef, pullRefIn, type ReviewScope } from "./pull-request";
import type { PublishInput } from "./review";
import { planUpdate, QUIET_MARKER, type Stage, StageFilter, stagesOf, type Taken, WAITING_MARKER } from "./stages";
import { type LateChild, STALL_CHECK_TIMEOUT_MS, STALL_TICK_MS, stallNotice, stallPrompt, StallWatch } from "./stall";
import { breakerIn, childReports, initiativeRefs, issueIn, projectRefs, splitWords, type Workspace, type WorkspaceRepo, workerWrote } from "./tpm";

/** The requests that open a session. */
const OPENS = new Set(["session/new", "session/load", "session/resume", "session/fork"]);
/** How long the runtime has to answer a setting the proxy changes before a prompt. */
const SETTING_TIMEOUT_MS = 15_000;
/** How long `doorLoop` waits for the runtime to finish a door/choice follow-up prompt before cancelling the turn. */
export const DOOR_PROMPT_TIMEOUT_MS = 10 * 60_000;
/** Bounded grace window after `session/cancel` to drain a timed-out `doorLoop` follow-up before releasing `s.checking`. */
const CANCEL_DRAIN_MS = 2_000;

const readInitialize = HeraSchema.decodeResult(InitializeResult);
const readInitializeParams = HeraSchema.decodeResult(InitializeParams);
const readNewSession = HeraSchema.decodeResult(NewSessionParams);
const readPrompt = HeraSchema.decodeResult(PromptParams);
const readSessionId = HeraSchema.decodeResult(SessionIdParams);
const readSetOption = HeraSchema.decodeResult(SetConfigOptionParams);
const readUpdate = HeraSchema.decodeResult(SessionUpdateParams);

/** Where a session is recorded for `eris loop` to see (src/runtime/workbench-sessions.ts), and the check that keeps two loops off one issue. */
export interface ProxyRegistry {
  /** A session opened in `cwd`. */
  readonly opened: (sessionId: string, cwd: string) => void;
  /** The host closed (archived) the session. */
  readonly closed: (sessionId: string) => void;
  /** A prompt arrived with `text`: the refusal to answer it with (`loop-claim-active`), or null to run it. */
  readonly prompted: (sessionId: string, text: string) => Effect.Effect<string | null>;
  /** The SHA-256 digest of the last `[eris session]` brief sent into `sessionId`, or null if none. */
  readonly briefHash?: (sessionId: string) => string | null;
  /** The issue a loop's session was recorded on, or null: it outlives this process. */
  readonly issueOf?: (sessionId: string) => string | null;
  /** Persist the SHA-256 digest of the `[eris session]` brief just sent into `sessionId`. */
  readonly briefed?: (sessionId: string, briefSha: string) => void;
}

/** What a review session reads and posts (pull-request.ts, review.ts). */
export interface ProxyReviewer {
  readonly scope: (cwd: string, ref: PullRef | undefined, c: SessionContext) => Effect.Effect<ReviewScope>;
  /** The checkout's state, to tell whether the review changed it. */
  readonly tree: (cwd: string) => Effect.Effect<string>;
  /** Post the finished review; the message for the operator. */
  readonly publish: (cwd: string, p: PublishInput) => Effect.Effect<string>;
}

export interface ProxyInput {
  readonly role: AcpRole;
  readonly version: string;
  readonly runtimeName: string;
  readonly runtimeLabel: string;
  readonly host: Readable;
  readonly toHost: (line: string) => void;
  readonly runtime: Duplex;
  /** What a prompt in `cwd`, on `issue` when the session has one, is answered under; read again for each prompt. */
  readonly context: (cwd: string, issue?: string) => Effect.Effect<SessionContext, ErisError>;
  readonly signedIn: boolean;
  /** A TPM's repositories and the checkouts outside its folder. */
  readonly workspace: (cwd: string) => Effect.Effect<Workspace>;
  /** Current git HEAD SHA for `cwd` (or null), snapshotted before showing a door form and verified after. */
  readonly snapshotHead?: (cwd: string) => Effect.Effect<string | null>;
  /** Record `door-signoff` for a door the operator approved; structured pass/fail and line to tell the agent. */
  readonly recordDoor: (door: Door, cwd: string, expectedHead?: string | null) => Effect.Effect<DoorRecordResult>;
  readonly reviewer: ProxyReviewer;
  readonly warn: (line: string) => void;
  readonly registry?: ProxyRegistry;
  /** A TPM's child deadline and how often it is looked at; absent, the doctrine's `policy.tpm.child_stall_minutes` and `STALL_TICK_MS`. */
  readonly stall?: { readonly afterMs: number; readonly tickMs: number; readonly checkMs: number };
  /** Allowed `https:` hosts (`host` or `host:port`) for Mandate `sign:` URLs in `eris-door:` lines; defaults to `DEFAULT_SIGN_HOSTS`. */
  readonly signUrlHosts?: ReadonlySet<string> | ReadonlyArray<string> | undefined;
  /** How long `doorLoop` waits for the runtime to finish a follow-up prompt before cancelling it; absent, `DOOR_PROMPT_TIMEOUT_MS`. */
  readonly doorPromptTimeoutMs?: number | undefined;
  /** How long a message the runtime started itself may stay silent before it counts as ended; absent, `UNPROMPTED_IDLE_MS`. */
  readonly unpromptedIdleMs?: number;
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
  /** Rewrites issue keys in the agent's text to Linear URLs once the workspace is known. */
  readonly mentions: LinearMentions;
  /** The last message chunk's other fields, for text let go after it. */
  lastChunk: Readonly<Record<string, unknown>>;
  briefed: string | null;
  repos: ReadonlyArray<WorkspaceRepo> | undefined;
  /** This turn's doors, as the agent wrote them. */
  doors: string[];
  /** This turn's choices, as the agent wrote them. */
  choices: string[];
  /** This turn's text so far, to tell whether a quiet turn may stay quiet. */
  said: string;
  /** This turn's message carried the quiet marker. */
  quiet: boolean;
  /** Why this turn must notify the operator, when it must. */
  loud: string | null;
  /** A reviewer's session: what the operator named, the review under way, and this turn's findings. */
  pull: PullRef | undefined;
  /** The issue under work: a reviewer's is the last one named, a loop's the first; a TPM has none. */
  issue: string | undefined;
  askedReview: ReviewMechanism | undefined;
  reviewing: { readonly scope: ReviewScope; readonly before: string } | null;
  /** The commit the operator was told gets no review. */
  skipped: string | null;
  findings: string[];
  reviewed: boolean;
  /** Findings the last turn named and never finished: the agent is told on the next prompt to write them again. */
  dropped: number;
  /** A host prompt or one of the proxy's own is running. */
  inTurn: boolean;
  /** Counts the runtime's own messages and host prompts, so an idle timer knows whether it is still the latest. */
  idleGen: number;
  /** A TPM's children owed a report, and how long each may stay silent. */
  readonly watch: StallWatch;
  stallMs: number;
  /** The operator wrote this turn's prompt, so a turn that started a child may end on the waiting marker. */
  attended: boolean;
  /** A stall check or door round is running; host prompts queue behind it. */
  checking: Deferred.Deferred<void> | undefined;
  /** True while draining a timed-out `doorLoop` follow-up after `session/cancel`; late chunks are dropped. */
  draining: boolean;
  /** The host prompts currently queued behind `checking`, in arrival order. */
  readonly held: JsonRpcId[];
}

const newSession = (cwd: string, servers: ReadonlyArray<string>, role: AcpRole): Session => ({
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
  filter: new StageFilter(role === "review"),
  mentions: new LinearMentions(),
  lastChunk: {},
  briefed: null,
  repos: undefined,
  doors: [],
  choices: [],
  said: "",
  quiet: false,
  loud: null,
  pull: undefined,
  issue: undefined,
  askedReview: undefined,
  reviewing: null,
  skipped: null,
  findings: [],
  reviewed: false,
  dropped: 0,
  inTurn: false,
  idleGen: 0,
  watch: new StallWatch(),
  stallMs: effectiveTpmPolicy(null).child_stall_minutes * 60_000,
  attended: false,
  checking: undefined,
  draining: false,
  held: [],
});

/** How much of a turn's text is kept to look for a check that breaks quiet. */
const SAID_MAX = 64_000;
/** How long the runtime's own message may stay silent before it counts as ended. */
const UNPROMPTED_IDLE_MS = 400;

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
  /** A TPM's repositories, found when its session was asked for, by that request's id. */
  const workspaces = new Map<JsonRpcId, ReadonlyArray<WorkspaceRepo>>();
  /** The proxy's own requests to the host (door forms), by id. */
  const hostOwn = new Map<JsonRpcId, Deferred.Deferred<JsonRpcSuccess | JsonRpcFailure>>();
  /** The door and choice forms waiting on each session, so a cancel ends them. */
  const doorWaits = new Map<string, Deferred.Deferred<void>>();
  /** The proxy's own prompts to the runtime, by id: their session's text is flushed when they end. */
  const ownPrompts = new Map<JsonRpcId, string>();
  /** Completion signals for held host prompts, resolved when their full turn (including any door/publish round) ends. */
  const turnDone = new Map<JsonRpcId, Deferred.Deferred<void>>();
  /** Reviews being posted. They outlive the runtime's stream, so they are forked detached and awaited at the end. */
  const publishing = new Set<Fiber.Fiber<void>>();
  let nextOwn = 1;
  let hostForms = false;
  let runtimeDirs = false;
  const services = yield* Effect.context<never>();

  const finishTurn = (id: JsonRpcId): void => {
    const done = turnDone.get(id);
    if (done === undefined) return;
    turnDone.delete(id);
    Deferred.doneUnsafe(done, Effect.void);
  };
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
    finishTurn(id);
  };
  const refuse = (id: JsonRpcId | null, code: number, message: string): void => {
    if (id !== null) asked.delete(id);
    toHost({ jsonrpc: "2.0", id, error: { code, message } });
    if (id !== null) finishTurn(id);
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

  /** Send the runtime a prompt of the proxy's own; its answer frame. Cleans up `own`/`ownPrompts` on interruption or timeout. */
  const ownPrompt = fn("Acp.ownPrompt")(function* (sessionId: string, text: string) {
    const id = `eris:${nextOwn++}`;
    const reply = yield* Deferred.make<JsonRpcSuccess | JsonRpcFailure>();
    own.set(id, reply);
    ownPrompts.set(id, sessionId);
    runtimeLine(encodeFrame({ jsonrpc: "2.0", id, method: "session/prompt", params: { sessionId, prompt: [{ type: "text", text }] } }));
    return yield* Deferred.await(reply).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          own.delete(id);
          ownPrompts.delete(id);
        }),
      ),
    );
  });

  const doorPromptTimeoutMs =
    io.doorPromptTimeoutMs !== undefined && Number.isFinite(io.doorPromptTimeoutMs) && io.doorPromptTimeoutMs > 0
      ? io.doorPromptTimeoutMs
      : DOOR_PROMPT_TIMEOUT_MS;

  /** Bounded `ownPrompt` for `doorLoop`: on expiry flushes prior text, marks `s.draining`, cancels the runtime turn, awaits a bounded cancel drain so late chunks do not bleed into the next turn, warns, and fails the round so `s.checking` never wedges. */
  const doorOwnPrompt = fn("Acp.doorOwnPrompt")(function* (sessionId: string, text: string): Effect.fn.Return<JsonRpcSuccess | JsonRpcFailure> {
    const id = `eris:${nextOwn++}`;
    const reply = yield* Deferred.make<JsonRpcSuccess | JsonRpcFailure>();
    own.set(id, reply);
    ownPrompts.set(id, sessionId);
    runtimeLine(encodeFrame({ jsonrpc: "2.0", id, method: "session/prompt", params: { sessionId, prompt: [{ type: "text", text }] } }));
    return yield* Effect.gen(function* () {
      const got = yield* Effect.timeoutOption(Deferred.await(reply), doorPromptTimeoutMs);
      if (got._tag === "Some") return got.value;
      const s = sessions.get(sessionId);
      if (s !== undefined) {
        release(sessionId, s, s.filter.flush(), true);
        s.draining = true;
      }
      runtimeLine(encodeFrame({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } }));
      const drainMs = Math.min(CANCEL_DRAIN_MS, Math.max(50, doorPromptTimeoutMs));
      yield* Effect.timeoutOption(Deferred.await(reply), drainMs);
      if (s !== undefined) s.filter.flush();
      const message = `${io.runtimeLabel} did not finish the door follow-up in time`;
      io.warn(message);
      return { jsonrpc: "2.0" as const, id: null, error: { code: ACP_ERRORS.internal, message } };
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          own.delete(id);
          ownPrompts.delete(id);
          const s = sessions.get(sessionId);
          if (s !== undefined) s.draining = false;
        }),
      ),
    );
  });

  /** Ask the host to sign a door; `cancelled` on any answer that is not a decision, a timeout or a cancel. */
  const askDoor = fn("Acp.askDoor")(function* (sessionId: string, door: Door) {
    const id = `eris:${nextOwn++}`;
    const reply = yield* Deferred.make<JsonRpcSuccess | JsonRpcFailure>();
    const cancelled = yield* Deferred.make<void>();
    hostOwn.set(id, reply);
    doorWaits.set(sessionId, cancelled);
    toHost({ jsonrpc: "2.0", id, method: "elicitation/create", params: doorSignoffForm(sessionId, formMessage(door)) });
    const got = yield* Effect.raceFirst(Deferred.await(reply).pipe(Effect.map((r) => ("error" in r ? null : r.result))), Deferred.await(cancelled).pipe(Effect.as(null))).pipe(
      Effect.timeoutOption(DOOR_FORM_TIMEOUT_MS),
    );
    hostOwn.delete(id);
    doorWaits.delete(sessionId);
    return got._tag === "None" ? ("cancelled" as DoorSignoff) : readDoorSignoff(got.value);
  });

  /** Ask the host a yes/no choice; `cancelled` on any answer that is not a decision, a timeout or a cancel. */
  const askChoice = fn("Acp.askChoice")(function* (sessionId: string, choice: Choice) {
    const id = `eris:${nextOwn++}`;
    const reply = yield* Deferred.make<JsonRpcSuccess | JsonRpcFailure>();
    const cancelled = yield* Deferred.make<void>();
    hostOwn.set(id, reply);
    doorWaits.set(sessionId, cancelled);
    toHost({ jsonrpc: "2.0", id, method: "elicitation/create", params: choiceForm(sessionId, choice) });
    const got = yield* Effect.raceFirst(Deferred.await(reply).pipe(Effect.map((r) => ("error" in r ? null : r.result))), Deferred.await(cancelled).pipe(Effect.as(null))).pipe(
      Effect.timeoutOption(CHOICE_FORM_TIMEOUT_MS),
    );
    hostOwn.delete(id);
    doorWaits.delete(sessionId);
    return got._tag === "None" ? ("cancelled" as ChoiceAnswer) : readChoice(got.value);
  });

  /** The review this prompt gets: what it is of, the mechanism, and the checkout as it was. */
  const reviewFor = fn("Acp.reviewFor")(function* (s: Session, c: SessionContext, raw: string, asked: ReviewMechanism | undefined) {
    const named = pullRefIn(raw);
    if (named !== null) s.pull = named;
    s.askedReview = asked ?? s.askedReview;
    const scope = yield* io.reviewer.scope(s.cwd, s.pull, c);
    const resolution = resolveReviewMechanism({ policy: c.policy, door: scope.door, surfaces: scope.surfaces.map((x) => x.name), override: { review: s.askedReview } });
    s.findings = [];
    s.reviewed = false;
    s.reviewing = resolution.gates.includes(ADVERSARIAL_REVIEW_GATE) ? { scope, before: yield* io.reviewer.tree(s.cwd) } : null;
    return { scope, resolution, issue: s.issue };
  });

  // --- prompts -----------------------------------------------------------------------------------

  /** Route a prompt, then send it on with its brief. Queues behind an active `s.checking` round if one started while awaiting `opening`. */
  const prompt = fn("Acp.prompt")(function* (frame: JsonRpcRequest, params: PromptParams, line: string, claim: { value: boolean }): Effect.fn.Return<void> {
    const { sessionId } = params;
    for (const d of [...opening.values()]) yield* Effect.timeoutOption(Deferred.await(d), SETTING_TIMEOUT_MS);
    const s = sessions.get(sessionId) ?? newSession(process.cwd(), [], io.role);
    if (!sessions.has(sessionId)) {
      s.briefed = io.registry?.briefHash?.(sessionId) ?? null;
      sessions.set(sessionId, s);
    }
    if (!claim.value && s.checking !== undefined) {
      const prev = s.checking;
      const next = Deferred.makeUnsafe<void>();
      s.checking = next;
      s.held.push(frame.id);
      yield* Effect.forkChild(heldPrompt(frame, params, line, s, prev, next));
      return;
    }
    s.inTurn = true;
    s.idleGen++;
    claim.value = true;
    const raw = params.prompt.filter((b) => b.type === "text").at(-1)?.text ?? "";
    const refusal = io.registry === undefined ? null : yield* io.registry.prompted(sessionId, raw);
    if (refusal !== null) return refuse(frame.id, ACP_ERRORS.internal, refusal);
    if (io.role === "review") s.issue = issueIn(raw) ?? s.issue;
    if (io.role === "loop") s.issue ??= io.registry?.issueOf?.(sessionId) ?? issueIn(raw);
    const read = yield* Effect.result(io.context(s.cwd, s.issue));
    if (Result.isFailure(read)) return refuse(frame.id, ACP_ERRORS.internal, `${read.failure.slug}: ${read.failure.what} ${read.failure.fix}`);
    const c = read.success;
    s.watch.started = false;
    s.attended = io.role === "tpm" && !workerWrote(raw);
    s.stallMs = io.stall?.afterMs ?? effectiveTpmPolicy(c.policy).child_stall_minutes * 60_000;
    s.doors = [];
    s.choices = [];
    s.said = "";
    s.quiet = false;
    s.mentions.setWorkspace(workspaceIn(promptText(params)));
    const reports = childReports(raw);
    const report = reports[0] ?? null;
    if (io.role === "tpm") s.watch.reported(reports, Date.now());
    // Reports that finish together arrive as one prompt: an error or a question in any of them must notify.
    const urgent = reports.find((r) => r.kind !== "result");
    s.loud = urgent === undefined ? null : `${urgent.name} ${urgent.kind === "error" ? "stopped with an error" : "waits on the user"}`;
    const models = modelOption(s.options)?.options.map((o) => o.value) ?? [];
    // A child's report is the worker's text, not the operator's: nothing in it routes this session.
    const words = report === null ? operatorText(params) : "";
    const split = io.role === "tpm" ? splitWords(words, models, s.runtimeModel) : { own: words, children: [] };
    const said = split.own;
    const override = parseRoutingOverride(said, { models });
    const why = escalation(c, pathsIn(said));
    const exec = resolveExecutionPolicy({ policy: c.policy, role: io.role, escalated: why !== null || s.profile === "deep", override });
    const rose = exec.profile !== s.profile;
    s.profile = exec.profile;
    const notes = exec.refused.map((r) => `${r.field}: kept ${r.kept}, not ${r.asked} (${r.why})`);

    const review = io.role === "review" ? yield* reviewFor(s, c, report === null ? raw : "", override.review) : undefined;
    if (review !== undefined) {
      notes.push(...review.resolution.refused.map((r) => `${r.field}: kept ${r.kept}, not ${r.asked} (${r.why})`));
      const { pr } = review.scope;
      if (review.resolution.mechanism === "none" && pr !== null && s.skipped !== pr.headSha) {
        s.skipped = pr.headSha;
        say(sessionId, s, `No review of ${pr.url} at ${pr.headSha.slice(0, 12)}: ${review.resolution.source === "override" ? "you asked for none" : `${c.doctrine} asks for none on a reversible change`}, and ${review.scope.why}. Ask for an adversarial review or a Linear Review to run one anyway.\n`);
        return answer(frame.id, { stopReason: "end_turn" });
      }
      if (pr !== null) notes.push(`${review.resolution.mechanism} review of ${pr.url} (${review.resolution.source}; ${review.scope.why})`);
    }

    const spoken = matchModel(override.model, models, s.runtimeModel);
    if (spoken !== undefined) s.spokenModel = spoken;
    const routed = override.model === undefined ? exec.model : (c.policy?.routing?.roles?.[io.role]?.model ?? c.policy?.routing?.model);
    const fromDoctrine = matchModel(routed, models, s.runtimeModel);
    if (routed !== undefined && fromDoctrine === undefined) notes.push(`the doctrine's model ${routed} is not in ${io.runtimeLabel}'s list`);
    if (exec.runtime !== undefined && exec.runtime !== io.runtimeName) notes.push(`the doctrine or your words ask for ${exec.runtime}, but this session runs on ${io.runtimeLabel}: a runtime is chosen when the agent starts`);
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

    const stages = io.role === "loop" ? stagesOf(c.profiles[exec.profile]?.require ?? [], c.policy, exec.profile) : [];
    if (io.role === "tpm" && s.repos === undefined) s.repos = (yield* io.workspace(s.cwd)).repos;
    const text = brief({ exec, doctrine: c.doctrine, stages, surfaces: c.surfaces, servers: s.servers, signedIn: io.signedIn, ...(s.repos === undefined ? {} : { repos: s.repos }), ...(review === undefined ? {} : { review }) });
    const redo =
      s.dropped === 0 ? "" : `[eris turn]\nYour last turn named ${s.dropped} finding${s.dropped === 1 ? "" : "s"} and no \`eris-review: done\`, so nothing was posted. Write every finding line again in this turn before \`eris-review: done\`.\n[end of eris turn]`;
    s.dropped = 0;
    const attached = report === null ? promptText(params) : "";
    const note = redo !== "" ? redo : io.role === "tpm" ? turnNote({ initiatives: initiativeRefs(attached), projects: projectRefs(attached), children: split.children, signedIn: io.signedIn, ...(report?.empty === true ? { emptyFinish: report.name } : {}) }) : "";
    const briefSha = createHash("sha256").update(text).digest("hex");
    const fresh = briefSha !== s.briefed;
    if (split.children.length > 0) notes.push(...split.children.map((ch) => `${ch.issue}: ${ch.words}`));
    if (s.loud !== null) notes.push(`${s.loud}, so this turn will notify you`);
    if (fresh || notes.length > 0) {
      const running = modelOption(s.options)?.currentValue;
      const because = why !== null && rose ? ` (${why})` : "";
      thought(sessionId, [`Eris: ${c.doctrine}, ${exec.profile} profile${because}${running === undefined ? "" : `, ${running}`}.`, ...notes].join("\n"));
    }
    if (!fresh && note === "") return runtimeLine(line);
    const added = [...(fresh ? [text] : []), ...(note === "" ? [] : [note])].map((t) => ({ type: "text", text: t }));
    if (fresh) {
      s.briefed = briefSha;
      io.registry?.briefed?.(sessionId, briefSha);
      s.stages = stages;
      if (stages.length > 0 && !s.runtimePlans) update(sessionId, planUpdate(stages, s.stage));
    }
    runtimeLine(encodeFrame({ ...frame, params: { ...params, prompt: [...added, ...params.prompt] } }));
  });

  /** Run a host prompt with its session marked busy from before its policy is read, so no stall check starts under it. */
  const turn = fn("Acp.turn")(function* (frame: JsonRpcRequest, params: PromptParams, line: string, s: Session | undefined) {
    const claim = { value: false };
    if (s !== undefined) {
      s.inTurn = true;
      s.idleGen++;
      claim.value = true;
    }
    yield* prompt(frame, params, line, claim).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          const active = s ?? sessions.get(params.sessionId);
          if (claim.value && active !== undefined && !asked.has(frame.id) && active.checking === undefined) active.inTurn = false;
        }),
      ),
    );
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
    if (isResponse(frame) && typeof frame.id === "string" && frame.id.startsWith("eris:")) {
      const waiting = hostOwn.get(frame.id);
      return void (waiting === undefined ? undefined : yield* Deferred.succeed(waiting, frame));
    }
    if (isNotification(frame) && frame.method === "session/cancel") {
      const sessionId = okOr(readSessionId(frame.params))?.sessionId;
      const waiting = sessionId === undefined ? undefined : doorWaits.get(sessionId);
      if (waiting !== undefined) yield* Deferred.succeed(waiting, undefined);
      const held = sessionId === undefined ? undefined : sessions.get(sessionId);
      if (held !== undefined && held.held.length > 0) {
        for (const id of held.held.splice(0)) answer(id, { stopReason: "cancelled" });
        const runtimeBusy = [...ownPrompts.values()].includes(sessionId!) || (held.inTurn && waiting === undefined);
        if (!runtimeBusy) return;
      }
    }
    if (!isRequest(frame)) return runtimeLine(line);
    asked.set(frame.id, frame);
    if (frame.method === "initialize") {
      const init = okOr(readInitializeParams(frame.params));
      hostForms = init !== null && supportsFormElicitation(init);
    }
    if (frame.method === "session/new" && io.role === "tpm") {
      const params = okOr(readNewSession(frame.params));
      if (params !== null) {
        const ws = yield* io.workspace(params.cwd);
        workspaces.set(frame.id, ws.repos);
        const dirs = [...new Set([...(params.additionalDirectories ?? []), ...ws.extra])];
        if (runtimeDirs && dirs.length > (params.additionalDirectories ?? []).length) {
          opening.set(frame.id, yield* Deferred.make<void>());
          return runtimeLine(encodeFrame({ ...frame, params: { ...(frame.params as object), additionalDirectories: dirs } }));
        }
      }
    }
    if (frame.method === "session/close") {
      const closing = okOr(readSessionId(frame.params))?.sessionId;
      if (closing !== undefined) io.registry?.closed(closing);
      if (closing !== undefined) sessions.get(closing)?.watch.clear();
    }
    if (OPENS.has(frame.method)) opening.set(frame.id, yield* Deferred.make<void>());
    if (frame.method === "session/prompt") {
      const params = okOr(readPrompt(frame.params));
      if (params !== null) {
        let s = sessions.get(params.sessionId);
        if (s === undefined && opening.size > 0) {
          for (const d of [...opening.values()]) yield* Effect.timeoutOption(Deferred.await(d), SETTING_TIMEOUT_MS);
          s = sessions.get(params.sessionId);
        }
        if (s?.checking !== undefined) {
          const prev = s.checking;
          const next = Deferred.makeUnsafe<void>();
          s.checking = next;
          s.held.push(frame.id);
          return void (yield* Effect.forkChild(heldPrompt(frame, params, line, s, prev, next)));
        }
        return yield* turn(frame, params, line, s);
      }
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
      s = newSession(opened.cwd, opened.mcpServers.map((m) => m.name), io.role);
      s.repos = workspaces.get(req.id);
      if (req.method === "session/load" || req.method === "session/resume") {
        s.briefed = io.registry?.briefHash?.(sessionId) ?? null;
      }
      sessions.set(sessionId, s);
      io.registry?.opened(sessionId, opened.cwd);
    }
    workspaces.delete(req.id);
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
  const release = (sessionId: string, s: Session, got: Taken, end = false): void => {
    const shown = s.mentions.push(got.text) + (end ? s.mentions.flush() : "");
    if (shown !== "") update(sessionId, { ...s.lastChunk, sessionUpdate: "agent_message_chunk", content: { type: "text", text: shown } });
    moveTo(sessionId, s, got.stages);
    s.doors.push(...got.doors);
    s.choices.push(...got.choices);
    s.said = (s.said + got.text).slice(-SAID_MAX);
    s.findings.push(...got.findings);
    if (got.reviewed) s.reviewed = true;
    if (got.quiet) s.quiet = true;
    if (s.inTurn) return;
    if (end) return unprompted(sessionId, s);
    if (!s.quiet && s.doors.length === 0 && s.choices.length === 0) return;
    // The runtime sends no end-of-message frame outside a prompt: a message that goes silent has ended.
    const gen = ++s.idleGen;
    Effect.runForkWith(services)(
      Effect.sleep(io.unpromptedIdleMs ?? UNPROMPTED_IDLE_MS).pipe(
        Effect.map(() => {
          if (s.idleGen === gen && !s.inTurn && s.checking === undefined) release(sessionId, s, s.filter.flush(), true);
        }),
      ),
    );
  };
  /**
   * A message the runtime began on its own (a background job ended after the turn) has no host prompt and no
   * end-of-turn frame: its message end stands in for one, so the quiet marker is put back and a door or choice is asked.
   */
  const unprompted = (sessionId: string, s: Session): void => {
    if (s.inTurn || s.checking !== undefined || (!s.quiet && s.doors.length === 0 && s.choices.length === 0)) return;
    if (s.doors.length > 0 || s.choices.length > 0) {
      const done = Deferred.makeUnsafe<void>();
      s.inTurn = true;
      s.checking = done;
      s.loud = null;
      s.quiet = false;
      const round = doorLoop(sessionId, s, { jsonrpc: "2.0", id: "eris:unprompted", result: {} }).pipe(
        Effect.map((last) => {
          if ("error" in last) {
            s.quiet = false;
            say(sessionId, s, `\n\n${last.error.message}.\n`);
          } else {
            endQuiet(sessionId, s);
          }
        }),
        Effect.ensuring(
          Effect.gen(function* () {
            s.inTurn = false;
            if (s.checking === done) s.checking = undefined;
            yield* Deferred.succeed(done, undefined);
          }),
        ),
      );
      Effect.runForkWith(services)(round);
      return;
    }
    s.quiet = false;
    if (s.loud === null) say(sessionId, s, `\n\n${endMarker(s)}\n`);
  };
  const say = (sessionId: string, s: Session, text: string): void => update(sessionId, { ...s.lastChunk, sessionUpdate: "agent_message_chunk", content: { type: "text", text } });

  /** The end of a host prompt's turn: the quiet marker back when the turn may end quietly, then the answer. */
  const endTurn = (req: JsonRpcRequest, sessionId: string, s: Session, frame: JsonRpcSuccess | JsonRpcFailure): void => {
    s.inTurn = false;
    if ("error" in frame) {
      s.quiet = false;
      return refuse(req.id, frame.error.code, frame.error.message);
    }
    endQuiet(sessionId, s);
    answer(req.id, frame.result);
  };

  /** The end of a turn with nobody to answer: the quiet marker back when it may end quietly. */
  const endQuiet = (sessionId: string, s: Session): void => {
    const listens = s.attended && s.watch.started && !s.said.includes(WAITING_MARKER);
    if ((s.quiet || listens) && s.loud === null && io.role === "tpm") {
      const breaker = breakerIn(s.said);
      if (breaker !== null) {
        s.loud = `the audit found ${breaker}`;
        thought(sessionId, `Eris: ${s.loud}, so this turn will notify you.`);
      }
    }
    if (s.loud === null && (s.quiet || listens)) say(sessionId, s, `\n\n${endMarker(s)}\n`);
    s.quiet = false;
  };

  /** The marker a turn that may end quietly ends on: waiting while a child is owed a report, so the worker hears a stall check. */
  const endMarker = (s: Session): string => (io.role === "tpm" && s.watch.size > 0 ? WAITING_MARKER : QUIET_MARKER);

  /** Have the agent look at the children past their deadline, between host prompts, and end the check as it must. */
  const stallCheck = fn("Acp.stallCheck")(function* (sessionId: string, s: Session, late: ReadonlyArray<LateChild>, done: Deferred.Deferred<void>) {
    yield* Effect.gen(function* () {
      s.doors = [];
      s.choices = [];
      s.said = "";
      s.quiet = false;
      s.loud = null;
      const got = yield* Effect.timeoutOption(ownPrompt(sessionId, stallPrompt(late, QUIET_MARKER)), io.stall?.checkMs ?? STALL_CHECK_TIMEOUT_MS);
      if (got._tag === "None") runtimeLine(encodeFrame({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } }));
      const failed = got._tag === "None" ? "it did not answer in time" : "error" in got.value ? got.value.error.message : !s.quiet && s.said.trim() === "" ? "it said nothing" : null;
      for (const d of s.doors) {
        const parsed = parseDoor(d, io.signUrlHosts);
        const pf = doorPreflight(parsed, { raw: d, allowedSignHosts: io.signUrlHosts });
        if (pf.kind === "credential") say(sessionId, s, "\n\nThe agent named a step that looked like it held a credential, so it was not shown.\n");
        else if (pf.kind === "ok" && pf.what.trim() !== "") say(sessionId, s, chatQuestion({ ...parsed, what: pf.what, signUrl: pf.signUrl }, "a stall check cannot show a form"));
      }
      for (const raw of s.choices) {
        const choice = shown(parseChoice(raw));
        if (choice !== null) say(sessionId, s, chatChoice(choice, "a stall check cannot show a form"));
      }
      const named = late.filter((l) => s.said.includes(l.name)).map((l) => l.name);
      if (failed !== null) say(sessionId, s, `\n\n${stallNotice(late, failed)}\n`);
      else if (s.quiet && named.length === 0 && s.doors.length === 0 && s.choices.length === 0) say(sessionId, s, `\n\n${endMarker(s)}\n`);
    }).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          s.doors = [];
          s.choices = [];
          s.quiet = false;
          s.inTurn = false;
          if (s.checking === done) s.checking = undefined;
          yield* Deferred.succeed(done, undefined);
        }),
      ),
    );
  });

  /** Look for a TPM's children past their deadline, every `tickMs`, and check each idle session that has one. */
  const stallTicker = Effect.gen(function* () {
    for (;;) {
      yield* Effect.sleep(io.stall?.tickMs ?? STALL_TICK_MS);
      for (const [sessionId, s] of sessions) {
        // Nothing may yield between reading that the session is idle and marking it busy.
        const done = yield* Deferred.make<void>();
        if (s.inTurn || s.checking !== undefined) continue;
        const late = s.watch.takeLate(Date.now(), s.stallMs);
        if (late.length === 0) continue;
        s.inTurn = true;
        s.checking = done;
        yield* stallCheck(sessionId, s, late, done);
      }
    }
  });

  /** A host prompt that arrived during a stall check or door round: run it serially through its full turn (including any door round) before waking the next queued prompt, unless cancelled meanwhile. */
  const heldPrompt = fn("Acp.heldPrompt")(function* (
    frame: JsonRpcRequest,
    params: PromptParams,
    line: string,
    s: Session,
    prev: Deferred.Deferred<void>,
    next: Deferred.Deferred<void>,
  ) {
    yield* Effect.gen(function* () {
      yield* Deferred.await(prev);
      const idx = s.held.indexOf(frame.id);
      if (idx !== -1) s.held.splice(idx, 1);
      if (!asked.has(frame.id)) return;
      const done = Deferred.makeUnsafe<void>();
      turnDone.set(frame.id, done);
      yield* turn(frame, params, line, s);
      if (asked.has(frame.id)) yield* Deferred.await(done);
    }).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          const idx = s.held.indexOf(frame.id);
          if (idx !== -1) s.held.splice(idx, 1);
          turnDone.delete(frame.id);
          if (s.checking === next) s.checking = undefined;
          yield* Deferred.succeed(next, undefined);
        }),
      ),
    );
  });

  /** Ask the host about each door and choice the turn named, tell the agent the answer, and end the host's prompt. */
  const doorRound = fn("Acp.doorRound")(function* (
    req: JsonRpcRequest,
    sessionId: string,
    s: Session,
    first: JsonRpcSuccess | JsonRpcFailure,
    done: Deferred.Deferred<void> | undefined,
  ) {
    yield* doorLoop(sessionId, s, first).pipe(
      Effect.map((last) => endTurn(req, sessionId, s, last)),
      Effect.ensuring(
        Effect.gen(function* () {
          s.inTurn = false;
          if (asked.has(req.id)) refuse(req.id, ACP_ERRORS.internal, "door round ended unexpectedly");
          finishTurn(req.id);
          if (done !== undefined) {
            if (s.checking === done) s.checking = undefined;
            yield* Deferred.succeed(done, undefined);
          }
        }),
      ),
    );
  });

  const loopIssueMismatch = (s: Session, door: Door): string | null => {
    if (io.role !== "loop") return null;
    if (s.issue === undefined) return "This loop session is not bound to an issue yet; name the issue in a prompt before requesting a door sign-off.";
    if (door.issue === s.issue) return null;
    return door.issue === undefined
      ? `This loop session is bound to ${s.issue}; name ${s.issue} on the eris-door: line to request a door sign-off.`
      : `This loop session is bound to ${s.issue}, not ${door.issue}; a loop session cannot sign a door on another issue.`;
  };

  const MAX_DOOR_STEPS = DOORS_PER_PROMPT * 4;
  const doorLoop = fn("Acp.doorLoop")(function* (sessionId: string, s: Session, first: JsonRpcSuccess | JsonRpcFailure) {
    let last = first;
    let forms = 0;
    let blocked = 0;
    const drainDoorsToChat = (why: string): void => {
      while (s.doors.length > 0) {
        const rawDoor = s.doors.shift()!;
        const door = parseDoor(rawDoor, io.signUrlHosts);
        const preflight = doorPreflight(door, { raw: rawDoor, allowedSignHosts: io.signUrlHosts });
        if (preflight.kind === "credential") {
          say(sessionId, s, "\n\nThe agent named a step that looked like it held a credential, so it was not shown.\n");
          continue;
        }
        if (preflight.kind === "unlock" || preflight.what.trim() === "" || loopIssueMismatch(s, door) !== null) continue;
        say(sessionId, s, chatQuestion({ ...door, what: preflight.what, signUrl: preflight.signUrl }, why));
      }
    };
    const drainChoicesToChat = (why: string): void => {
      while (s.choices.length > 0) {
        const choice = shown(parseChoice(s.choices.shift()!));
        if (choice === null) {
          say(sessionId, s, "\n\nThe agent asked a question that looked like it held a credential, so it was not shown.\n");
          continue;
        }
        say(sessionId, s, chatChoice(choice, why));
      }
    };
    for (let step = 0; step < MAX_DOOR_STEPS && !("error" in last) && (s.doors.length > 0 || s.choices.length > 0); step++) {
      if (s.doors.length === 0) {
        const text = yield* choiceRound(sessionId, s);
        if (text === null) break;
        last = yield* doorOwnPrompt(sessionId, text);
        continue;
      }
      const rawDoor = s.doors.shift()!;
      const door = parseDoor(rawDoor, io.signUrlHosts);
      const preflight = doorPreflight(door, { raw: rawDoor, allowedSignHosts: io.signUrlHosts });
      if (preflight.kind === "credential") {
        say(sessionId, s, "\n\nThe agent named a step that looked like it held a credential, so it was not shown.\n");
        continue;
      }
      if (preflight.kind === "unlock") {
        if (blocked >= DOORS_PER_PROMPT) continue;
        blocked++;
        last = yield* doorOwnPrompt(sessionId, doorBlocked(door, preflight.message));
        continue;
      }
      if (preflight.what.trim() === "") {
        say(sessionId, s, "\n\nThe agent named a step with no description, so no form was shown.\n");
        continue;
      }
      const cleanDoor: Door = { ...door, what: preflight.what, signUrl: preflight.signUrl };
      const mismatch = loopIssueMismatch(s, cleanDoor);
      if (mismatch !== null) {
        if (blocked >= DOORS_PER_PROMPT) continue;
        blocked++;
        last = yield* doorOwnPrompt(sessionId, doorBlocked(cleanDoor, mismatch));
        continue;
      }
      s.loud = s.loud ?? "a step that cannot be undone waits on you";
      if (!hostForms || forms >= DOORS_PER_PROMPT) {
        say(sessionId, s, chatQuestion(cleanDoor, hostForms ? "too many forms in one turn" : "this app cannot show a form"));
        continue;
      }
      forms++;
      const beforeHead = io.snapshotHead === undefined ? undefined : yield* io.snapshotHead(s.cwd);
      const decision = yield* askDoor(sessionId, cleanDoor);
      thought(sessionId, `Eris: ${cleanDoor.what}: ${decision}.`);
      if (decision === "cancelled") {
        say(sessionId, s, chatQuestion(cleanDoor, "the form was not answered"));
        drainDoorsToChat("the form was not answered");
        drainChoicesToChat("the form was not answered");
        break;
      }
      let recorded: DoorRecordResult | undefined;
      if (decision === "approved") {
        const afterHead = io.snapshotHead === undefined ? undefined : yield* io.snapshotHead(s.cwd);
        if (beforeHead !== undefined && (beforeHead === null || afterHead === null || afterHead !== beforeHead)) {
          recorded = { ok: false, message: "The repository HEAD could not be verified or changed while waiting for sign-off, so no door-signoff receipt was recorded." };
        } else if (io.signedIn) {
          recorded = yield* io.recordDoor(cleanDoor, s.cwd, beforeHead);
        } else {
          recorded = { ok: true, message: "Nobody is signed in to eris here, so no door-signoff receipt was recorded." };
        }
      }
      last = yield* doorOwnPrompt(sessionId, followUp(cleanDoor, decision, recorded));
    }
    const drainWhy = "error" in last ? "the previous step failed" : "too many forms in one turn";
    if (s.doors.length > 0) drainDoorsToChat(drainWhy);
    if (s.choices.length > 0) drainChoicesToChat(drainWhy);
    return last;
  });

  /** Put each choice the turn named to the host, or the chat; the agent's follow-up prompt text, or null when none was asked. */
  const choiceRound = fn("Acp.choiceRound")(function* (sessionId: string, s: Session) {
    const batch = s.choices.map(parseChoice);
    s.choices = [];
    s.loud = s.loud ?? "a choice waits on you";
    const answered: Array<{ choice: Choice; answer: ChoiceAnswer | "chat" }> = [];
    let forms = 0;
    for (const raw of batch) {
      const choice = shown(raw);
      if (choice === null) {
        say(sessionId, s, "\n\nThe agent asked a question that looked like it held a credential, so it was not shown.\n");
        continue;
      }
      if (!hostForms || !isBinary(choice) || forms >= CHOICES_PER_PROMPT) {
        say(sessionId, s, chatChoice(choice, !hostForms ? "this app cannot show a form" : !isBinary(choice) ? "a pick among several" : "too many forms in one turn"));
        answered.push({ choice, answer: "chat" });
        continue;
      }
      forms++;
      const answer = yield* askChoice(sessionId, choice);
      thought(sessionId, `Eris: ${choice.question}: ${answer}.`);
      if (answer === "cancelled") say(sessionId, s, chatChoice(choice, "the form was not answered"));
      answered.push({ choice, answer: answer === "cancelled" ? "chat" : answer });
    }
    return answered.length === 0 ? null : choiceFollowUp(answered);
  });

  /** Post the review the turn finished, say so, and end the host's prompt. */
  const publishRound = fn("Acp.publishRound")(function* (req: JsonRpcRequest, sessionId: string, s: Session, frame: JsonRpcSuccess, reviewing: NonNullable<Session["reviewing"]>) {
    yield* Effect.gen(function* () {
      const lines = s.findings;
      s.findings = [];
      s.reviewed = false;
      const said = yield* io.reviewer.publish(s.cwd, { ...reviewing, lines, agent: io.runtimeName, model: modelOption(s.options)?.currentValue, issue: io.signedIn ? s.issue : undefined });
      say(sessionId, s, `\n\n${said}\n`);
      endTurn(req, sessionId, s, frame);
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          s.inTurn = false;
          if (asked.has(req.id)) refuse(req.id, ACP_ERRORS.internal, "review publish ended unexpectedly");
          finishTurn(req.id);
        }),
      ),
    );
  });

  const sessionUpdate = (params: SessionUpdateParams, line: string): void => {
    const { sessionId, update: u } = params;
    const s = sessions.get(sessionId);
    if (s === undefined) return hostLine(line);
    const content = u.content as { readonly type?: unknown; readonly text?: unknown } | undefined;
    if (u.sessionUpdate === "agent_message_chunk" && content?.type === "text" && typeof content.text === "string") {
      if (s.draining) return;
      if (u.messageId !== s.lastChunk.messageId) release(sessionId, s, s.filter.flush(), true);
      s.lastChunk = u;
      const got = s.filter.push(content.text);
      if (got.text === content.text && !s.mentions.active) {
        s.said = (s.said + got.text).slice(-SAID_MAX);
        return hostLine(line);
      }
      return release(sessionId, s, got);
    }
    // Usage and title updates arrive mid-message; anything else ends the text before it.
    if (u.sessionUpdate !== "usage_update" && u.sessionUpdate !== "session_info_update") release(sessionId, s, s.filter.flush(), true);
    if (u.sessionUpdate === "plan") s.runtimePlans = true;
    if (io.role === "tpm" && (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update")) s.watch.saw(u, Date.now());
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
      runtimeDirs = r?.agentCapabilities?.sessionCapabilities?.additionalDirectories !== undefined;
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
      const ownSession = frame.id === null ? undefined : ownPrompts.get(frame.id);
      if (ownSession !== undefined) {
        ownPrompts.delete(frame.id!);
        const s = sessions.get(ownSession);
        if (s !== undefined && !s.draining) release(ownSession, s, s.filter.flush(), true);
      }
      if (waiting !== undefined) return void (yield* Deferred.succeed(waiting, frame));
      if (typeof frame.id === "string" && frame.id.startsWith("eris:")) return;
      const req = frame.id === null ? undefined : asked.get(frame.id);
      if (req === undefined) return hostLine(line);
      const opened = opening.get(req.id);
      opening.delete(req.id);
      if (req.method === "session/prompt") {
        const sessionId = okOr(readSessionId(req.params))?.sessionId;
        const s = sessionId === undefined ? undefined : sessions.get(sessionId);
        if (s !== undefined) {
          release(sessionId!, s, s.filter.flush(), true);
          if (s.reviewed && s.reviewing !== null && !("error" in frame)) return void publishing.add(yield* Effect.forkDetach(publishRound(req, sessionId!, s, frame, s.reviewing)));
          if (s.findings.length > 0 && s.reviewing !== null) {
            say(sessionId!, s, `\n\n**No review was posted**: the agent named ${s.findings.length} finding${s.findings.length === 1 ? "" : "s"} but did not finish the review. Ask it to finish; it will be told to write them all again.\n`);
            s.dropped = s.findings.length;
          }
          s.findings = [];
          if (s.doors.length > 0 || s.choices.length > 0) {
            const done = s.checking === undefined ? Deferred.makeUnsafe<void>() : undefined;
            if (done !== undefined) s.checking = done;
            return void (yield* Effect.forkChild(doorRound(req, sessionId!, s, frame, done)));
          }
          if (s.quiet || s.watch.started) return endTurn(req, sessionId!, s, frame);
          s.inTurn = false;
        }
      }
      asked.delete(req.id);
      answered(req, frame, line);
      finishTurn(req.id);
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
  if (io.role === "tpm") yield* Effect.forkChild(stallTicker);
  const hostEnded = eachLine(io.host, ACP_FRAME_MAX_BYTES, fromHost).pipe(Effect.as("host" as const));
  const first = yield* Effect.raceFirst(hostEnded, Fiber.join(inbound).pipe(Effect.as("runtime" as const)));
  if (first === "host") {
    // What the runtime still says after its input closes belongs to the host.
    io.runtime.closeInput();
    yield* Effect.timeoutOption(Fiber.join(inbound), SETTING_TIMEOUT_MS);
    yield* Fiber.awaitAll(publishing);
    return;
  }
  const end = yield* Effect.timeoutOption(Effect.promise(() => io.runtime.ended), SETTING_TIMEOUT_MS);
  yield* Fiber.awaitAll(publishing);
  const how = end._tag === "None" ? "closed its output" : end.value.signal !== null ? `was ended by ${end.value.signal}` : `exited with status ${end.value.code}`;
  for (const id of [...asked.keys()]) refuse(id, ACP_ERRORS.internal, `acp-runtime-exited: ${io.runtimeLabel} ${how}`);
  return yield* ErisError.precondition("acp-runtime-exited", {
    what: `${io.runtimeLabel} ${how} while the session was open`,
    fix: `Start ${io.runtimeLabel} by hand in the same directory to see why it stops, and check it is signed in ('opencode auth list', or 'claude' for Claude Code).`,
    docs: "docs/ERRORS.md#acp-runtime-exited",
  });
});
