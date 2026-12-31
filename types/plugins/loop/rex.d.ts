/**
 * rex.ts — Rex as `eris loop`'s terminal multiplexer (docs/LOOP.md#rex). A loop on Rex runs in its
 * own Rex window, so an operator can open it, watch it and intervene directly; the bus stays the
 * only structured wake and hand-back plane, and Rex owns the PTY alone.
 *
 * The multiplexer is chosen per launch (`--multiplexer auto|rex|legacy`, default `auto`): Rex when
 * its CLI is on the scrubbed PATH, `rex whoami --autostart=false --json` answers and the version is
 * at least `REX_MIN_VERSION`; else the headless launch. `auto` falls back silently when no `rex` is
 * installed and with one WARN line when Rex is too old or unreachable; `rex` refuses
 * (`loop-launch-failed`) before anything is claimed.
 *
 * A Rex session is recorded in an index, `~/.eris/loop/rex/sessions/<id>.json`, holding the
 * immutable coordinates `{server, session_id, window_id, block_id}`: every later verb addresses the
 * block by those full ids, never by a mutable label.
 *
 * The container session loops open their windows in is remembered by id per (server, label), in
 * `~/.eris/loop/rex/containers/<hash>.json`, because anything running inside it can rename it. The
 * label finds it only when the remembered id is absent or no longer listed.
 *
 * Invariants:
 *  - every `rex` call goes through `runChild` (a deadline, the scrubbed env), passes
 *    `--autostart=false` so probing or reading never boots a stopped server, and names the server
 *    (`-S`) the coordinates were taken on;
 *  - window creation calls the Rex control API (`session.create` / `session.new_window`) on stdin
 *    with `idempotency_key`, `shell: "none"`, `login: false`, `exit: { on_completion: false }` and
 *    `focus: false` (on `new_window`), so retries are idempotent and exit codes stay exact;
 *  - a Rex terminal's saved `options.env` is explicitly not for secrets: the child's env goes to an
 *    owner-only file the wrapper sources and removes before it execs, never to argv or Rex options;
 *  - the index is written whole (temp file + rename) and owner-only; a record that does not decode
 *    reads as absent;
 *  - with an empty index no verb runs `rex`, so an operator without Rex never meets it.
 */
import * as Schema from "effect/Schema";
import { RexCoords } from "./claims";
import { type Run } from "./deps";
export { RexCoords };
/** The oldest Rex server a loop runs on. */
export declare const REX_MIN_VERSION = "1.0.0";
/** The Rex session loops open their windows in, unless `--rex-session` names another. */
export declare const REX_SESSION_DEFAULT = "eris-loops";
/** The env var set inside every Rex window `openRexWindow` creates, naming its shared container session. */
export declare const REX_LOOP_SESSION_ENV = "ERIS_LOOP_REX_SESSION";
/** The wrapper's exit status when the env file cannot be read. */
export declare const ENV_FILE_EXIT = 97;
export declare const MULTIPLEXERS: readonly ["auto", "rex", "legacy"];
export type Multiplexer = (typeof MULTIPLEXERS)[number];
/** One loop session on Rex, as the index keeps it. */
export declare const RexRecord: Schema.Struct<{
    /** The session id the verbs name it by: claude's `--session-id`, or the supplied runtime's id. */
    readonly id: Schema.String;
    readonly name: Schema.String;
    readonly runtime: Schema.String;
    readonly cwd: Schema.String;
    readonly model: Schema.String;
    readonly created_at: Schema.String;
    readonly rex: Schema.Struct<{
        readonly server: Schema.String;
        readonly session_id: Schema.String;
        readonly window_id: Schema.String;
        readonly block_id: Schema.String;
    }>;
    /** The Rex session label the window was opened in, so a recreated window lands in the same session. */
    readonly rex_session: Schema.optionalKey<Schema.String>;
}>;
export type RexRecord = typeof RexRecord.Type;
/** A healthy Rex: its CLI and the server it answered from. */
export interface RexHost {
    readonly bin: string;
    readonly server: string;
    readonly version: string;
}
export type RexProbe = {
    readonly ok: true;
    readonly host: RexHost;
} | {
    readonly ok: false;
    readonly absent: boolean;
    readonly why: string;
};
export declare const Created: Schema.Struct<{
    readonly window_id: Schema.NullOr<Schema.String>;
    readonly block_ids: Schema.NullOr<Schema.$Array<Schema.NullOr<Schema.String>>>;
}>;
export declare const CreatedSession: Schema.Struct<{
    readonly session_id: Schema.String;
    readonly initial_windows: Schema.optionalKey<Schema.NullOr<Schema.$Array<Schema.Struct<{
        readonly window_id: Schema.NullOr<Schema.String>;
        readonly block_ids: Schema.NullOr<Schema.$Array<Schema.NullOr<Schema.String>>>;
    }>>>>;
}>;
export declare const decodeOr: <S extends Schema.Top>(schema: S, raw: unknown) => S["Type"] | null;
export declare function parseJson(text: string): unknown;
/** The first `x.y.z[-pre]` in `raw`, or null. */
export declare const versionIn: (raw: string) => string | null;
/** Whether `version` is at least `REX_MIN_VERSION` in semver order (`1.0.2-preview.2` is; `1.0.0-rc.1` is not). */
export declare function versionOk(version: string): boolean;
/** Probe the `rex` on the scrubbed PATH: absent, unreachable, too old, or healthy. */
export declare function probeRex(run: Run): Promise<RexProbe>;
/** `--multiplexer`'s value, normalised; anything else is `loop-usage`. */
export declare function normaliseMultiplexer(raw: string | undefined): Multiplexer;
/** `--rex-session`'s label: one line of 1-128 characters, `eris-loops` when absent. */
export declare function normaliseRexSession(raw: string | undefined): string;
/** The Rex a launch runs on (null: the headless launch), per `--multiplexer`. */
export declare function resolveMultiplexer(run: Run, mode: Multiplexer): Promise<RexHost | null>;
export declare const rexDir: (home: string) => string;
/** Write `path` whole (temp file + rename) in `dir`, owner-only (dir 0700, file 0600). */
export declare function writeOwnerOnly(dir: string, path: string, text: string): void;
/** Record a Rex session; a failure only warns (the session runs, and `rex` still lists its window). */
export declare function writeRexRecord(run: Run, record: RexRecord): void;
export declare function dropRexRecord(home: string, id: string): void;
/** Every decodable record in the index, sorted by file name. */
export declare function listRexRecords(home: string): ReadonlyArray<RexRecord>;
/** The records `ref` names, in the first tier that matches: id (or block id), then exact name, then a loop's issue key. */
export declare function matchRexRecords(home: string, ref: string, legacyPrefixes: ReadonlyArray<string>, records?: ReadonlyArray<RexRecord>): ReadonlyArray<RexRecord>;
/** The index's record for a session id, or null. */
export declare const rexRecordFor: (home: string, id: string) => RexRecord | null;
/** The `rex` CLI to address a recorded block with: the PATH's, else `loop-launch-failed`. */
export declare function rexBin(run: Run): string;
/** `rex -S <server> <args>`'s stdout; a call that fails is `loop-launch-failed`. */
export declare function rexCall(run: Run, bin: string, server: string, args: readonly string[], what: string, input?: string): Promise<string>;
/** Every name the env file must `unset` so the Rex server's own env cannot leak into the loop child. */
export declare function rexUnsetNames(rawEnv: Readonly<Record<string, string | undefined>>, scrub: ReadonlyArray<string>, child: Readonly<Record<string, string>>): ReadonlyArray<string>;
/** The env file's text: an `export` per name the child gets, an `unset` per name it must not inherit from the server. */
export declare function envFileText(env: Readonly<Record<string, string>>, unset: ReadonlyArray<string>): string;
/** The wrapper: source the env file, remove it, exec the command. A file that cannot be read ends the terminal with `ENV_FILE_EXIT`. */
export declare const WRAPPER = ". \"$0\" || exit 97; rm -f \"$0\"; exec \"$@\"";
export interface RexOpen {
    readonly host: RexHost;
    /** The Rex session label the window opens in. */
    readonly sessionLabel: string;
    readonly windowLabel: string;
    readonly cwd: string;
    readonly argv: readonly string[];
    /** The child's env: the scrubbed caller env plus the build's names. */
    readonly env: Readonly<Record<string, string>>;
    /** Names the child must not inherit from the Rex server's own env. */
    readonly unset: ReadonlyArray<string>;
    /** Rex 1.0 idempotency key (<= 128 bytes) for `session.create` / `session.new_window`. */
    readonly idempotencyKey: string;
}
/**
 * Open a window running `argv` in the container session for `sessionLabel` (the remembered one, else
 * the one so labelled, else a new one), kept
 * open after the program exits (`exit.on_completion: false`), started directly (`shell: "none"`,
 * `login: false`), unfocused (`focus: false`), and idempotent (`idempotency_key`); returns the
 * immutable coordinates `{server, session_id, window_id, block_id}`.
 */
export declare function openRexWindow(run: Run, o: RexOpen): Promise<RexCoords>;
/** A Rex block's state: `live` (with the program's reported state, when it reports one), `exited`, `closed`, or `unknown` when Rex did not answer. */
export type RexBlockState = {
    readonly kind: "live";
    readonly program: string | null;
} | {
    readonly kind: "exited";
    readonly code: number | null;
} | {
    readonly kind: "closed";
} | {
    readonly kind: "unknown";
    readonly why: string;
};
export declare function rexBlockState(run: Run, coords: RexCoords): Promise<RexBlockState>;
/** The state word status and the session list show: the program's own when it reports one. */
export declare const rexStateWord: (s: RexBlockState) => string;
/** `rex: <session> · <window> · <block> · <state>`: the line status prints for a Rex session. */
export declare const rexLine: (c: RexCoords, s: RexBlockState) => string;
/** Send `text` on stdin via `rex send`, then press Enter via `rex send-key enter` (Rex 1.0 GA removed `--submit`). */
export declare function rexSubmit(run: Run, coords: RexCoords, text: string): Promise<void>;
/**
 * Close the block, ending its program; a block already gone counts as closed. With `interrupt: true`
 * (`loop stop`), sends `ctrl+c` best-effort and pauses briefly before closing the block.
 */
export declare function rexClose(run: Run, coords: RexCoords, opts?: {
    readonly interrupt?: boolean;
}): Promise<void>;
/**
 * The label of the Rex app running on this machine, or null when there is not exactly one. An app has the
 * same label on every server it is attached to, and here it is the one attached over the local socket.
 */
export declare function thisMachinesApp(run: Run): Promise<string | null>;
/** Focus the block on the server, then ask a connected Rex app to show its session and window: the one labelled `app`, else the only one. */
export declare function rexOpenInApp(run: Run, coords: RexCoords, app?: string): Promise<void>;
