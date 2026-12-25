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
import type { Readable } from "node:stream";
import * as Effect from "effect/Effect";
import { ErisError } from "@sibylline-labs/hera/cli";
import { type AcpRole } from "../../packages/gates-contract/src/index";
import { type Duplex } from "../../src/cli/gateway";
import { type SessionContext } from "./context";
import { type Door, type DoorRecordResult } from "./doors";
import { type PullRef, type ReviewScope } from "./pull-request";
import type { PublishInput } from "./review";
import { type Workspace } from "./tpm";
/** How long `doorLoop` waits for the runtime to finish a door/choice follow-up prompt before cancelling the turn. */
export declare const DOOR_PROMPT_TIMEOUT_MS: number;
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
    readonly stall?: {
        readonly afterMs: number;
        readonly tickMs: number;
        readonly checkMs: number;
    };
    /** Allowed `https:` hosts (`host` or `host:port`) for Mandate `sign:` URLs in `eris-door:` lines; defaults to `DEFAULT_SIGN_HOSTS`. */
    readonly signUrlHosts?: ReadonlySet<string> | ReadonlyArray<string> | undefined;
    /** How long `doorLoop` waits for the runtime to finish a follow-up prompt before cancelling it; absent, `DOOR_PROMPT_TIMEOUT_MS`. */
    readonly doorPromptTimeoutMs?: number | undefined;
    /** How long a message the runtime started itself may stay silent before it counts as ended; absent, `UNPROMPTED_IDLE_MS`. */
    readonly unpromptedIdleMs?: number;
    /** Sees every line each way, as it was sent. */
    readonly trace: (direction: "host>eris" | "eris>runtime" | "runtime>eris" | "eris>host", line: string) => void;
}
/** Run the session until either side ends. Fails with `acp-runtime-exited` when the runtime ends first. */
export declare const runProxy: (io: ProxyInput) => Effect.Effect<undefined, ErisError, never>;
