/**
 * process.ts — the subprocess adapter.
 *
 * Every external binary the TS side runs goes through a `Runner`, so tests
 * inject a fake (`createFakeRunner`, testing/fake-runner.ts) instead of stubbing
 * PATH, and the safety rules live in ONE place:
 *
 *   - argv arrays only, never a shell string (`shell` is never set).
 *   - stdout/stderr captured as Buffers. The ONLY stderr a result exposes is
 *     the one passed through `redact`, so a caller echoing it into a failure
 *     block cannot leak what the hook removes (a tool's `--log-http` mode
 *     streams request bodies to stderr).
 *   - `BUN_CONFIG_VERBOSE_FETCH` is stripped from every child env: under it
 *     bun prints request bodies and `Authorization` headers to stderr.
 *   - an explicit timeout on every call; on expiry the WHOLE tree dies.
 *   - the result distinguishes ok / exit / signal / timeout / spawn-failed,
 *     so "could not tell" never reads as a clean non-zero.
 *
 * WHY THE TREE IS ENUMERATED:
 * a child spawned `detached` leads its own process group, but that is not
 * sufficient — any wrapped tool may `setpgid` into a group of its own (GNU
 * `timeout` does), and a group kill cannot reach it. It then reparents to
 * PID 1 holding the capture pipe, and the reader never sees EOF. So the tree
 * is read out of ONE `ps` snapshot taken BEFORE the first signal (a killed
 * parent's children reparent within milliseconds and become unreachable by
 * ppid), and every group found is signalled except our own, then every pid.
 * TERM first; KILL after `killGraceMs`; and if the pipes still have not closed
 * after that, they are destroyed and the result says so (`forcedClose`), so
 * the call always settles and a leaked kill is never reported as clean.
 *
 * WHY A SIGNAL REGISTRY: a `detached` child is outside the terminal's
 * foreground group, so a Ctrl-C no longer reaches it — bun would die and the
 * child would run on under PID 1 holding the pipe (an orphan seen in practice). While
 * any child is live, SIGINT/SIGTERM/SIGHUP are forwarded to every tracked
 * tree, and when ours is the only listener the signal is re-raised so the
 * default 128+n death is preserved. `detached: false` opts out, for a child
 * that must share the caller's group and owns its own signal handling.
 */
export interface RunOptions {
    /** Hard deadline in ms. Required: an unbounded wait is how CLIs hang. */
    timeoutMs: number;
    /** TERM → KILL escalation delay once the deadline fires. Default 2000. */
    killGraceMs?: number;
    cwd?: string;
    /** Child env. Defaults to process.env. BUN_CONFIG_VERBOSE_FETCH is always removed. */
    env?: Record<string, string | undefined>;
    /** Written to the child's stdin, which is then closed. Absent → stdin is /dev/null. */
    input?: string | Buffer;
    /** Applied to captured stderr before it is exposed on the result. */
    redact?: (stderr: string) => string;
    /** Own process group (default true). See the file header before turning it off. */
    detached?: boolean;
}
interface Captured {
    stdout: Buffer;
    /** Already redacted. There is no raw copy. */
    stderr: Buffer;
}
export type RunResult = (Captured & {
    kind: "ok";
    code: 0;
}) | (Captured & {
    kind: "exit";
    code: number;
}) | (Captured & {
    kind: "signal";
    signal: string;
}) | (Captured & {
    kind: "timeout";
    timeoutMs: number;
    /** TERM was not enough; the tree was sent KILL. */
    escalated: boolean;
    /** The pipes were still open after KILL and were destroyed. Something
     *  outside the enumerated tree may still hold them. */
    forcedClose: boolean;
}) | (Captured & {
    kind: "spawn-failed";
    errno: string;
    message: string;
});
export interface Runner {
    run(argv: readonly string[], opts: RunOptions): Promise<RunResult>;
}
export declare function childEnv(env?: Readonly<Record<string, string | undefined>>): Record<string, string>;
/** `env` without a capability its holder alone may spend: what a process that outlives or serves another session gets. */
export declare function withoutCapabilities(env: Readonly<Record<string, string | undefined>>): Record<string, string | undefined>;
/** `env` without any eris, gateway, or opencode bearer/secret: what a program with credentials of its own (git, gh, opencode) runs with. */
export declare function withoutBearers(env: Readonly<Record<string, string | undefined>>): Record<string, string | undefined>;
/**
 * Spawn a fire-and-forget detached child (for example a desktop browser opener) using an argv
 * array only, `shell: false`, `stdio: "ignore"`, `detached: true`, and `child.unref()`, so it
 * never blocks the caller or inherits pipes/signals. Swallows spawn errors best-effort.
 */
export declare function spawnDetached(argv: readonly string[], opts?: {
    readonly env?: Record<string, string | undefined>;
    readonly cwd?: string;
}): boolean;
/**
 * Signal every process in the trees rooted at `roots`, plus `known` pids
 * enumerated earlier (they may have reparented to PID 1 since). Groups first
 * (reaching anything spawned into a target's group after the snapshot), never
 * our own group or 0/1; then every pid. Returns the pids it found, for a later
 * escalation to include.
 */
export declare function signalTree(roots: Iterable<number>, sig: NodeJS.Signals | readonly NodeJS.Signals[], known?: Iterable<number>): Set<number>;
export declare const nodeRunner: Runner;
export interface RunJob {
    argv: readonly string[];
    opts: RunOptions;
}
/**
 * Run `jobs` at most N in flight, results in input order. N is
 * `ERIS_BATCH_CONCURRENCY`, CLAMPED to 8 when unset/invalid (src/runtime/batch.ts)
 * — a typo must never turn a batch into an unbounded fan-out.
 */
export declare function runMany(jobs: readonly RunJob[], opts?: {
    runner?: Runner;
    env?: Record<string, string | undefined>;
}): Promise<RunResult[]>;
export {};
