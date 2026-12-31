/**
 * check-run.ts — reports a check's verdict to `POST /v1/checks/runs` (docs/CHECKS.md).
 *
 * A check's body calls `note` once it has a verdict, once per check when it runs several; `withCheckRun`
 * times the body and sends the runs together when it ends. A body that never calls `note` (help, a usage error, a failed precondition) reached no
 * verdict and sends nothing.
 *
 * Invariants:
 *  - Reporting never changes a check: `withCheckRun` answers the body's own status, or throws what the
 *    body threw, and `sendCheckRun` never throws.
 *  - One attempt, and at most `CHECK_UPLOAD_TIMEOUT_MS` for the whole exchange.
 *  - A run that was not recorded is one WARN on stderr, however many runs met the same reason, and none
 *    under `ERIS_QUIET_NOTICES=1`.
 *  - One run per check name: a second note for the same `tool` replaces the first.
 *  - The bearer is `resolveChecksBearer`'s, sent to the URL paired with it and never past a redirect.
 */
import { type Runner } from "../runtime/process";
import { type CheckSource, type CheckVerdict } from "./checks-contract";
import { type VerbContext } from "./gateway";
export declare const CHECK_UPLOAD_TIMEOUT_MS = 1500;
/** One thing that made a check fail, `count` times (default 1). A finding with no slug counts in the total alone. */
export interface CheckFinding {
    readonly slug: string | null;
    readonly count?: number | undefined;
}
/** What a check decided. */
export interface CheckResult {
    /** The check's name, `eris-<command>` for eris's own. */
    readonly tool: string;
    readonly verdict: CheckVerdict;
    /** What made it fail, and only that: a warning listed here would read as caught once the check passes. */
    readonly findings: readonly CheckFinding[];
}
export type NoteCheck = (result: CheckResult) => void;
/** What a test substitutes; each field defaults to the process's own. */
export interface CheckRunDeps {
    readonly home?: string | undefined;
    readonly cwd?: string | undefined;
    readonly fetch?: typeof globalThis.fetch | undefined;
    readonly runner?: Runner | undefined;
}
type Env = VerbContext["env"];
/** Who ran the check: CI, a coding agent's session, or a person. */
export declare function checkSource(env: Env): CheckSource;
/** Send one run, and WARN when it was not recorded. Never throws. */
export declare function sendCheckRun(ctx: VerbContext, result: CheckResult, durationMs: number, deps?: CheckRunDeps): Promise<void>;
/** Run a check and report each verdict it notes. Answers the body's status, or throws what the body threw. */
export declare function withCheckRun(ctx: VerbContext, body: (note: NoteCheck) => Promise<number>, deps?: CheckRunDeps): Promise<number>;
export {};
