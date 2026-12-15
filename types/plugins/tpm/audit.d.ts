/**
 * audit.ts — `eris tpm audit`: build one snapshot from the scope's read legs (an offline
 * `--snapshot` file, the local repos, and, when signed in, the gateway's Linear and Socrates reads),
 * run the engine over it and print the report.
 *
 * Invariants:
 *  - nothing is written anywhere: every leg is a read;
 *  - unreadable input or a failed required leg never prints a report: it exits 2 (`tpm-audit-bad-input`,
 *    `tpm-audit-truncated`) or 3 (`tpm-audit-leg-failed`, `eris-login-required`), never 0;
 *  - an optional leg that is not read is named in `skipped_legs` with one WARN line, and `--strict`
 *    makes any such skip exit 2;
 *  - `--snapshot` is audited at its own `taken_at`, so the same file always gives the same report.
 */
import { type Runner, type VerbContext, type VerbHandler } from "../../src/cli/gateway";
import { type TpmReviewCriterion } from "./contract";
import { type TpmDefaults } from "./index";
export interface TpmDeps {
    readonly runner?: Runner;
    readonly now?: () => Date;
    readonly fetch?: typeof globalThis.fetch;
}
/** Review Criteria as Linear MCP lists them: an array, or `{criteria|reviewCriteria|nodes: [...]}`; each with a name, an enabled flag and the repos it covers. */
export declare function criteriaOf(raw: unknown): TpmReviewCriterion[] | string;
export declare function runAudit(args: string[], ctx: VerbContext, defaults?: TpmDefaults, deps?: TpmDeps): Promise<number>;
/** The `eris tpm <command>` dispatcher. */
export declare function tpmHandler(defaults: TpmDefaults, deps?: TpmDeps): VerbHandler;
