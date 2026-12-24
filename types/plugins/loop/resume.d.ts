/**
 * resume.ts — `eris loop resume`: continue a loop session with a prompt, holding its claim again.
 *
 * Claim rules, for a session named `eris-loop-<slug>-<issue>` (or a build's legacy prefix):
 *  - the ledger's claim for the issue is bound to this very session → re-bind that claim id to the
 *    resumed session;
 *  - otherwise reserve a fresh claim before resuming and bind it after; another holder is
 *    `linear-issue-claimed` (exit 3) and nothing resumes; `--unclaimed`, or a slug the build marks
 *    claimless, skips the reserve;
 *  - a fresh reservation whose resume fails is released (`aborted`);
 *  - the continuation prompt carries the claim and hand-back lines, so the session's hand-back
 *    releases the claim it now holds.
 *
 * The session is a legacy Claude job, a Rex-hosted session, or a supplied runtime's (sessions.ts):
 *  - a live Rex-hosted session receives the continuation via `rex send` + `rex send-key enter`; an exited or
 *    closed Rex-hosted Claude session opens a new Rex window (`claude --resume <id> <prompt>`),
 *    rewrites its Rex index record, and re-binds the claim with the new coordinates;
 *  - a legacy Claude job or supplied runtime resumes through its own runtime (re-attaching in Rex
 *    if its Rex window exited);
 *  - `--all` resumes every failed loop session (legacy, Rex, supplied runtimes) whose issue is
 *    open; every issue is read before anything is resumed.
 */
import { type Run } from "./deps";
export interface ResumeInput {
    readonly ref: string | undefined;
    readonly all: boolean;
    readonly prompt: string | undefined;
    readonly unclaimed: boolean;
}
/** Resume the session `ref` names, or every failed loop session on an open issue with `--all`; one receipt line each. */
export declare function resumeLoop(run: Run, input: ResumeInput): Promise<ReadonlyArray<string>>;
