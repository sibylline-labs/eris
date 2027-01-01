/**
 * verb-common.ts — what the `eris bus` verbs share: the `HeraCli.verb` context, the operand schemas, the
 * bus directory, the ensure step (start a daemon nobody owns when none answers), and one
 * request to `bus.sock` with every way it can fail mapped to a slug.
 *
 * A daemon `{op:"error"}` reply arrives as a reply (client.ts), so the mapping of
 * daemon codes to slugs lives here, next to the transport failures.
 */

import { homedir } from "node:os";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { ErisError, fn } from "@sibylline-labs/hera/cli";
import { readEnv, warn } from "../../src/cli/gateway";
import { ownAncestry } from "./ancestry";
import { SUBJECT_MAX } from "eris/bus-contract";
import { requestBus } from "./client";
import { BUS_DIRECT_ENV } from "./direct";
import { HUB_CONTESTED_FIX, HUB_LIVENESS_BOUND_MS, HUB_REFUSED_FIX, HUB_UNSUBSCRIBED_FIX } from "./hub";
import { busTarget, daemonEnv, ensureBus, selfIdentity } from "./singleton";
import type { BusTarget, Ensured } from "./singleton";
import { loginCredential } from "../../src/cli/gateway";
import { SESSION_KEY_PATTERN, keyField } from "./local-wire";
import type { LocalErrorCode, LocalReply, LocalRequest, LocalStatus } from "./local-wire";
import type { VerbContext } from "../../src/cli/gateway";

export { busTarget, daemonEnv };
export type { BusTarget };

/**
 * Warn on stderr about the daemon's hub link, from a `subscribed`, `unwatched`, or `pending` reply: at once when it is
 * terminal (the daemon will not reconnect, and says why and what to run), else when its last frame or pong is older than
 * the liveness bound (the daemon is reconnecting).
 */
export function warnHub(reply: { readonly stale_ms?: number; readonly hub_terminal?: "refused" | "unsubscribed" }, stderr: VerbContext["stderr"]): void {
  if (reply.hub_terminal === "refused") {
    warn(`the bus hub link is down for good: the hub refused this machine's login and eris bus run does not retry; ${HUB_REFUSED_FIX}`, stderr);
    return;
  }
  if (reply.hub_terminal === "unsubscribed") {
    warn(`the bus hub link is down for good: the hub removed this machine and eris bus run does not reconnect; ${HUB_UNSUBSCRIBED_FIX}`, stderr);
    return;
  }
  warnStale(reply.stale_ms, stderr);
}

/** The `docs/ERRORS.md` heading for a store that refuses events. */
export const STORE_FAULT_SLUG = "bus-store-unwritable";

/** What an operator does about a store that refuses events with `code`; the daemon retries on its own. */
export function storeFaultFix(code: string, db: string): string {
  if (code.startsWith("SQLITE_FULL")) return `free disk space on the volume that holds ${db}`;
  if (/^SQLITE_(?:READONLY|PERM|CANTOPEN|AUTH)/.test(code)) return `make ${db} and its directory yours to write (ls -l ${db}*)`;
  if (/^SQLITE_(?:BUSY|LOCKED)/.test(code)) return `close whatever else has ${db} open (lsof ${db})`;
  if (/^SQLITE_(?:CORRUPT|NOTADB)/.test(code)) return `stop the daemon, then move ${db} and its -wal and -shm files aside to start a fresh store`;
  return `check the disk and the permissions of ${db}`;
}

/** Warn on stderr, from the status the ensure step read, when no events reach this machine: its store refuses them, or another machine uses its id. */
function warnFaults(status: LocalStatus | null, db: string, stderr: VerbContext["stderr"]): void {
  const fault = status?.store_fault;
  if (fault !== undefined) warn(`eris bus run cannot store events (${fault.code} since ${fault.since}), so none arrive; ${storeFaultFix(fault.code, db)}`, stderr);
  if (status?.hub_contested !== undefined) {
    warn(`another machine connects to the bus with this machine's id (since ${status.hub_contested.since}), so events are missed; ${HUB_CONTESTED_FIX}`, stderr);
  }
}

/** Warn on stderr when the daemon's last hub frame or pong is older than the liveness bound. */
function warnStale(staleMs: number | undefined, stderr: VerbContext["stderr"]): void {
  if (staleMs === undefined) return;
  const age = staleMs >= 1000 ? `${Math.round(staleMs / 1000)} s` : `${staleMs} ms`;
  warn(`the bus hub link is stale (last frame ${age} ago; bound ${Math.round(HUB_LIVENESS_BOUND_MS / 1000)} s); eris bus run is reconnecting`, stderr);
}

/** A PID or an event id as typed: a positive integer below 10^15 (inside the safe-integer range). */
export const PositiveIntArg = (expected: string) => Schema.String.check(Schema.isPattern(/^[1-9][0-9]{0,14}$/, { expected }));
export const SessionArg = Schema.optionalKey(PositiveIntArg("--session as a positive PID"));
/** `--session-key`: the wire's `SessionKey` shape, refused at decode (exit 2) before any socket opens. */
export const SessionKeyArg = Schema.optionalKey(
  Schema.String.check(Schema.isPattern(SESSION_KEY_PATTERN, { expected: "--session-key as 1-128 characters of A-Z a-z 0-9 . _ : -" })),
);

/**
 * The `--session` and `--session-key` operands as typed, for a verb's args struct. With neither flag the key
 * defaults from `ERIS_BUS_SESSION_KEY`, else, inside OpenCode (`OPENCODE=1` and no `CLAUDECODE`), from
 * `OPENCODE_SESSION_ID`, so a `shell` call binds to its own keyed session. The key is decoded with the
 * flag's own pattern, so a bad env value is refused (exit 2) like a bad flag.
 */
export function sessionFlags(
  flags: Readonly<Record<string, string | undefined>>,
  env: Readonly<Record<string, string | undefined>>,
): { session?: string; sessionKey?: string } {
  const session = flags["--session"];
  const sessionKey = flags["--session-key"] ?? (session === undefined ? envSessionKey(env) : undefined);
  return { ...(session !== undefined ? { session } : {}), ...(sessionKey !== undefined ? { sessionKey } : {}) };
}

/** The session key the environment names, or undefined: `ERIS_BUS_SESSION_KEY`, else an OpenCode session's id. */
function envSessionKey(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const explicit = env.ERIS_BUS_SESSION_KEY?.trim();
  if (explicit !== undefined && explicit !== "") return explicit;
  const runtime = runtimeSession(env);
  return runtime?.runtime === "opencode" && env.OPENCODE === "1" ? runtime.session : undefined;
}

/**
 * The session of the runtime this process runs in, or null. A shell can hold the id of a runtime it is not in (one
 * started from the other, or a host that resumed it), so `CLAUDECODE`, then `OPENCODE=1`, decides, and an id alone
 * decides only when it is the only one. `register` and the session verbs both ask here, so neither takes a leaked id.
 */
export function runtimeSession(
  env: Readonly<Record<string, string | undefined>>,
): { readonly session: string; readonly runtime: "claude-code" | "opencode" } | null {
  const claude = env.CLAUDE_CODE_SESSION_ID?.trim() ?? "";
  const opencode = env.OPENCODE_SESSION_ID?.trim() ?? "";
  const inClaude = (env.CLAUDECODE ?? "") !== "";
  if (opencode !== "" && !inClaude && (env.OPENCODE === "1" || claude === "")) return { session: opencode, runtime: "opencode" };
  return claude === "" ? null : { session: claude, runtime: "claude-code" };
}

/** Which session a request names: the ancestry (or `--session`'s PID) and, for a keyed session, its key. */
export function sessionTarget(args: { readonly session?: string; readonly sessionKey?: string }): { ancestry: number[]; session_key?: string } {
  return { ancestry: ancestryFor(args.session), ...keyField(args.sessionKey) };
}

/** The `--session` and `--session-key` lines every session verb's HELP carries. */
export const SESSION_FLAGS_HELP = `  --session      The session's PID. Without it, the first PID in this process's
                 ancestry that has an attached session
  --session-key  The session's key, for a host that runs several sessions in
                 one process (opencode serve). Without it (and without
                 --session), $ERIS_BUS_SESSION_KEY, else inside OpenCode
                 $OPENCODE_SESSION_ID; with none, only a keyless session
                 matches. With a key, only the session with that key`;

export const PatternArg = Schema.String.check(
  Schema.isPattern(/\S/, { expected: "<subject|glob>" }),
  Schema.isMaxLength(SUBJECT_MAX, { expected: `a pattern of at most ${SUBJECT_MAX} characters` }),
);

/** `--session`'s PID alone, else this process's ancestry (itself first). */
export function ancestryFor(session: string | undefined): number[] {
  return session !== undefined ? [Number(session)] : ownAncestry();
}

/** `busTarget` for a verb's context. */
export function busTargetFor(ctx: VerbContext): Effect.Effect<BusTarget, ErisError> {
  return busTarget(ctx.env, ctx.env.HOME ?? homedir());
}

/** How long a request right after a fresh start waits for its session to (re-)attach. */
export const SESSION_SETTLE_MS = 5000;

/**
 * Make sure a daemon answers, starting one detached (after the login check) when none does; a
 * daemon this eris does not replace on its own is a `WARN` on stderr, or goes to `onWarning`.
 */
export function ensureFor(ctx: VerbContext, onWarning?: (ensured: Ensured) => void): Effect.Effect<Ensured, ErisError> {
  return Effect.flatMap(busTargetFor(ctx), (target) => ensureAt(ctx, target, onWarning));
}

/** `ERIS_BUS_DIRECT=1` runs no daemon: a verb that needs one refuses rather than starting it. */
function refuseUnderDirect(ctx: VerbContext): Effect.Effect<void, ErisError> {
  if (readEnv(ctx.env, BUS_DIRECT_ENV) !== "1") return Effect.void;
  return Effect.fail(
    ErisError.precondition("bus-direct-mode", {
      what: `${BUS_DIRECT_ENV}=1 connects straight to the gateway with a lease and runs no local bus daemon, and this command talks to one`,
      fix: `Unset ${BUS_DIRECT_ENV} to use the local daemon (eris bus run), or use a command that speaks the direct transport.`,
      docs: docs("bus-direct-mode"),
    }),
  );
}

/** `ensureFor` for a target already resolved, so one verb never acts on two orgs' buses. */
function ensureAt(ctx: VerbContext, target: BusTarget, onWarning?: (ensured: Ensured) => void): Effect.Effect<Ensured, ErisError> {
  const home = ctx.env.HOME ?? homedir();
  return Effect.andThen(refuseUnderDirect(ctx), () => ensureAtChecked(ctx, target, home, onWarning));
}

function ensureAtChecked(ctx: VerbContext, target: BusTarget, home: string, onWarning?: (ensured: Ensured) => void): Effect.Effect<Ensured, ErisError> {
  return Effect.tap(
    ensureBus({
      paths: target.paths,
      env: daemonEnv(target, ctx.env),
      self: selfIdentity(),
      beforeSpawn: Effect.asVoid(loginCredential(ctx.env, home)),
    }),
    (ensured) =>
      Effect.sync(() => {
        if (onWarning === undefined) warnFaults(ensured.status, target.paths.db, ctx.stderr);
        if (ensured.warning === undefined) return;
        if (onWarning !== undefined) onWarning(ensured);
        else warn(ensured.warning, ctx.stderr);
      }),
  );
}

const docs = (slug: string) => `docs/ERRORS.md#${slug}`;

/** `bus-unknown-event` naming each id the store does not hold (none when the request named no id). */
export function unknownEventRefusal(ids: readonly number[]): ErisError {
  return ErisError.precondition("bus-unknown-event", {
    what: `the bus store holds no event ${ids.join(", ")}`.trimEnd(),
    fix: "Ack an id a session received (the event line's id); eris bus run stores only what the hub pushed to it.",
    docs: docs("bus-unknown-event"),
  });
}

const REFUSALS: Record<LocalErrorCode, (req: LocalRequest) => ErisError> = {
  no_session: (req) =>
    ErisError.precondition("bus-no-session", {
      what: `${"ancestry" in req && req.ancestry !== undefined && req.ancestry.length === 1 ? `no session is attached under PID ${req.ancestry[0]}` : "no session is attached under any PID in this process's ancestry"}${"session_key" in req && req.session_key !== undefined ? ` with session key ${req.session_key}` : ""}`,
      fix: "Run this from inside the session (its shim attaches under its parent PID), or pass --session <pid> (and --session-key <key> for a keyed session) for an attached session.",
      docs: docs("bus-no-session"),
    }),
  bad_pattern: () =>
    ErisError.precondition("bus-bad-pattern", {
      what: "the daemon refused the pattern: it is neither a bus subject nor a gh:/linear:/logfire:/yak:/executor:/demeter:/gates: prefix ending in its only *",
      fix: "Pass a subject (linear:issue:ABC-1, linear:document:<slug>, logfire:project:<slug>, executor:app:<slug>, executor:event:<app>.<event>, demeter:run:<ulid>, demeter:template:<ulid>, gates:policy:<slug>, ci:run:<id>) or a glob (linear:issue:*, linear:document:*, logfire:alert:*, executor:*, demeter:*, gates:*, ci:*); see docs/BUS.md#patterns.",
      docs: docs("bus-bad-pattern"),
    }),
  unknown_event: (req) => unknownEventRefusal("id" in req && typeof req.id === "number" ? [req.id] : []),
  too_many_sessions: () => limit("the daemon already holds as many sessions as it is set to", "Close sessions you no longer need, or raise the limit this machine holds (eris bus status shows it): eris bus run --max-sessions <n> --detach."),
  too_many_patterns: () => limit("the session already holds its 32 patterns"),
  bad_request: () => protocol("the daemon refused this request line"),
  unbound: (req) =>
    ErisError.precondition("bus-channel-unbound", {
      what: `the bus daemon holds no channel binding for session ${"session" in req ? req.session : "(none named)"}`,
      fix: "Bind it first: eris bus bind --channel-session <id> (the eris-bus plugin's hook does this on every prompt), then retry.",
      docs: docs("bus-channel-unbound"),
    }),
};

function limit(what: string, fix = "Drop finished patterns with 'eris bus unwatch <subject|glob>...' (or '--all'), or use a broader glob."): ErisError {
  return ErisError.precondition("bus-limit", {
    what,
    fix,
    docs: docs("bus-limit"),
  });
}

function protocol(what: string): ErisError {
  return ErisError.precondition("bus-protocol", {
    what: `${what}: the running eris bus run and this eris disagree on the bus.sock protocol`,
    fix: "Replace the running daemon with this eris: eris bus run --replace --detach",
    docs: docs("bus-protocol"),
  });
}

/** One request to the daemon, its reply checked as `op`: what `busSession` hands a verb. */
export type BusSend = <Op extends LocalReply["op"]>(request: LocalRequest, op: Op) => Effect.Effect<Extract<LocalReply, { op: Op }>, ErisError>;

/**
 * Resolve the bus target and make sure a daemon answers (`ensureAt`) once, then return the sender a
 * verb uses for every request it makes, so a variadic verb opens one `status` probe and emits one
 * daemon-mismatch `WARN` however many requests it sends. When this call started or
 * replaced the daemon, a `no_session` refusal is retried until one `SESSION_SETTLE_MS` window,
 * shared by every request: the session's channel re-attaches on its own backoff.
 */
export const busSession = fn("BusCli.session")(function* (ctx: VerbContext) {
  const target = yield* busTargetFor(ctx);
  const ensured = yield* ensureAt(ctx, target);
  const sock = target.paths.socket;
  const until = ensured.action === "found" ? null : Date.now() + SESSION_SETTLE_MS;
  const send: BusSend = (request, op) => {
    const attempt = (): ReturnType<typeof askAt<typeof op>> =>
      until === null
        ? askAt(sock, request, op)
        : Effect.catch(askAt(sock, request, op), (err: ErisError) =>
            err.slug === "bus-no-session" && Date.now() < until ? Effect.flatMap(Effect.sleep("250 millis"), attempt) : Effect.fail(err),
          );
    return attempt();
  };
  return send;
});

/** `busSession`, then one request: the single-request form of the verbs' sender. */
export function ask<Op extends LocalReply["op"]>(
  ctx: VerbContext,
  request: LocalRequest,
  op: Op,
): Effect.Effect<Extract<LocalReply, { op: Op }>, ErisError> {
  return Effect.flatMap(busSession(ctx), (send) => send(request, op));
}

/** One request to the daemon on `sock`, its reply checked as `op`. */
export function askAt<Op extends LocalReply["op"]>(
  sock: string,
  request: LocalRequest,
  op: Op,
): Effect.Effect<Extract<LocalReply, { op: Op }>, ErisError> {
  return Effect.flatMap(Effect.promise(() => requestBus(sock, request)), (result): Effect.Effect<Extract<LocalReply, { op: Op }>, ErisError> => {
    if (Result.isFailure(result)) {
      const f = result.failure;
      if (f.reason === "refused") return Effect.fail(REFUSALS[f.code](request));
      if (f.reason === "bad_reply") return Effect.fail(protocol("the daemon answered with a line this eris cannot read"));
      return Effect.fail(
        ErisError.precondition("bus-not-running", {
          what: `nothing answered on ${sock} (${f.reason === "not_running" ? "no daemon listens there" : f.reason === "timeout" ? "no answer within 5 s" : "the connection closed before an answer"})`,
          fix: "Start the daemon: eris bus run --detach",
          docs: docs("bus-not-running"),
        }),
      );
    }
    const reply = result.success;
    if (reply.op === "error") return Effect.fail(REFUSALS[reply.code](request));
    if (reply.op !== op) return Effect.fail(protocol(`the daemon answered '${reply.op}' to '${request.op}'`));
    return Effect.succeed(reply as Extract<LocalReply, { op: Op }>);
  });
}
