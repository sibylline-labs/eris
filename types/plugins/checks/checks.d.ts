/**
 * checks.ts — `eris checks report` and `eris checks stats`, loaded only when `eris checks` dispatches.
 *
 *   eris checks report --tool <name> --verdict pass|fail [--slug <slug>=<n>]... [--duration-ms <n>]
 *   eris checks stats [--repo <owner/name>] [--days <n>] [--source all|local|ci] [--output json]
 *
 * Invariants:
 *  - `report` sends through the client eris's own checks use (`sendCheckRun`), so it exits 0 whether or
 *    not the run was recorded: a CI step never fails because metrics were down. Bad arguments exit 2.
 *  - `stats` fails closed: with no login, a refusal or a reply off the contract, stdout stays empty.
 *  - `stats` reads on the `eris login` bearer, never on `ERIS_CHECKS_TOKEN`, which may only upload.
 */
import { type CheckRunDeps, ChecksSummary, type VerbContext } from "../../src/cli/gateway";
export declare const CHECKS_USAGE = "Usage: eris checks <command>\n\nCommands:\n  report  Record the verdict of a check eris does not run itself, such as a CI script's\n  stats   What ran, what failed, and what was caught and then fixed\n\neris's own checks report themselves. Set ERIS_QUIET_NOTICES=1 to silence the\nwarning a run prints when it could not be recorded.\n\nRun 'eris checks <command> --help' for its flags.\n";
/** `eris checks ...`: the group's usage, or one of its verbs. `deps` is what a test substitutes. */
export declare function runChecks(args: string[], ctx: VerbContext, deps?: CheckRunDeps): Promise<number>;
/** The text rendering of a summary. */
export declare function statsText(s: ChecksSummary, repo?: string): string;
