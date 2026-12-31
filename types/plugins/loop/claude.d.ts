/**
 * claude.ts — the Claude Code background-job runtime of `eris loop`. A job is
 * `~/.claude/jobs/<id>/state.json`; `claude --bg` prints `backgrounded · <id> · <name>` once the job is
 * registered, so a launch never backgrounds anything itself.
 *
 * Invariants:
 *  - a ref resolves by id (job id, `sessionId`, `resumeSessionId`), then exact name (any case), then
 *    the issue key in an `eris-loop-<slug>-<issue>` name (or a build's legacy prefix); the first tier
 *    with a match decides (sessions.ts adds a supplied runtime's matches to it);
 *  - every JSON read from disk or from claude is decoded from `unknown`; a state file that does not
 *    decode reads as an empty state (the job is still found by its id);
 *  - every claude child goes through `runChild` (a deadline, `childEnv`);
 *  - Claude Code's background daemon starts a session from the env of whichever `claude --bg` started
 *    the daemon, not this one's, so a launch and a resume restate the session's identity names in
 *    `--settings` env, blank when unset; a secret's value is never put in argv;
 *  - every launch and every resume that adds its own `--settings` carries `WAKE_HOOKS`, so an idle loop
 *    session gets a turn when a bus event it subscribed to arrives.
 */
import * as Schema from "effect/Schema";
import { type Run } from "./deps";
export declare const jobsDir: (home: string) => string;
/** The fields of a job's `state.json` eris reads; the rest are ignored. */
export declare const JobState: Schema.Struct<{
    readonly state: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly name: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly sessionId: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly resumeSessionId: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly respawnFlags: Schema.optionalKey<Schema.NullOr<Schema.$Array<Schema.Unknown>>>;
    readonly cwd: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly detail: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly needs: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly createdAt: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly updatedAt: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly linkScanPath: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly fan: Schema.optionalKey<Schema.Unknown>;
}>;
export type JobState = typeof JobState.Type;
export interface ClaudeJob {
    /** The job directory's name: the id `claude stop` takes. */
    readonly id: string;
    readonly dir: string;
    readonly state: JobState;
}
/** A job state in which the session no longer works its issue. */
export declare const FINISHED_JOB_STATES: ReadonlySet<string>;
export declare const trimmed: (v: string | null | undefined) => string;
/** A job's decoded `state.json`, or null when it is absent or does not decode. */
export declare function readJobState(dir: string): JobState | null;
/** Every job under `~/.claude/jobs` with a `state.json`, sorted by id. */
export declare function listJobs(home: string): ReadonlyArray<ClaudeJob>;
/** The jobs `ref` names in the first tier that matches (id, then exact name, then issue key), empty when none. */
export declare function matchJobs(home: string, ref: string, legacyPrefixes: ReadonlyArray<string>): ReadonlyArray<ClaudeJob>;
export declare function sessionAmbiguous(ref: string, ids: ReadonlyArray<string>): never;
/** No session matched; `runtimes` names the supplied runtimes that were asked too. */
export declare function sessionNotFound(ref: string, home: string, runtimes?: ReadonlyArray<string>): never;
/** The `claude` CLI on PATH, or `loop-usage`. */
export declare function claudeOnPath(run: Run): string;
/** `--settings` for a session Rex hosts: its env comes from the wrapper, so only the hooks are named. */
export declare const wakeSettings: () => string[];
/** `claude --bg <prompt> --name <name> --model <m>` in `cwd`; the new session's id. */
export declare function spawnClaude(run: Run, input: {
    claude: string;
    prompt: string;
    name: string;
    cwd: string;
    model: string;
    env?: Readonly<Record<string, string>>;
}): Promise<string>;
/**
 * Resume a finished job with `prompt`: refuse a working job, stop it unless already stopped (best
 * effort), then `claude --bg --resume <session> <prompt> ...respawnFlags` in the job's cwd when it is
 * still a directory, else `fallbackCwd`. The resumed session's id.
 */
export declare function resumeClaude(run: Run, job: ClaudeJob, prompt: string, fallbackCwd: string, extraEnv?: Readonly<Record<string, string>>): Promise<string>;
export declare function refuseWorking(job: ClaudeJob): never;
/** `claude stop <id>`, unless the job is already stopped; a failed stop is `loop-launch-failed`. */
export declare function stopClaude(run: Run, job: ClaudeJob): Promise<void>;
/** A `claude agents --json` row, as far as eris reads it (interactive rows carry no `id` or `state`). */
export declare const AgentRow: Schema.Struct<{
    readonly id: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly name: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly state: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly kind: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly cwd: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly sessionId: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly status: Schema.optionalKey<Schema.NullOr<Schema.String>>;
}>;
export type AgentRow = typeof AgentRow.Type;
export interface ClaudeAgents {
    /** False when claude is absent or its listing could not be read: "no rows" is then unknown, not empty. */
    readonly listed: boolean;
    readonly rows: ReadonlyArray<AgentRow>;
}
/** The background sessions `claude agents --json` lists; rows that do not decode are dropped. */
export declare function claudeAgents(run: Run): Promise<ClaudeAgents>;
/** Each local loop session on `issue` still at work, as `<id> · <name> · <state>`; with `slug`, only that loop's. */
export declare function liveSessions(home: string, legacyPrefixes: ReadonlyArray<string>, issue: string, slug?: string): ReadonlyArray<string>;
