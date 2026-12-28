/**
 * subcommands.ts — `eris gate monotone`, `schema` and `remediate`, composed under `eris gate` through
 * `GateDefaults.subcommands` (plugins/index.ts; rows in index.ts).
 *
 * They sit on that seam, not in the plugin's built-in list, so a distribution that composes its own
 * subcommand of the same name keeps it. Each runs as an Effect; its `ErisError` crosses to the gate
 * handler as the `GateFailure` that handler renders, slug, text and exit unchanged.
 */
import { type VerbContext, type VerbHandler } from "../../src/cli/gateway";
import { type GateDeps } from "./gate";
import { type GateDefaults } from "./index";
/** One remediation round's launch, as `eris loop launch` takes it. */
export interface RoundLaunch {
    readonly loop: string;
    readonly issue: string;
    readonly cwd: string;
    readonly runtime?: string | undefined;
    readonly model: string | undefined;
    readonly runtimeFlags?: Readonly<Record<string, string>>;
    readonly reportTo: string;
    readonly caller: string;
    readonly context: string;
    readonly force: boolean;
    readonly unclaimed: boolean;
}
/** Launches a round's loop session and answers its id; a refusal is thrown. */
export type LaunchRound = (ctx: VerbContext, input: RoundLaunch, where: {
    readonly home: string;
    readonly cwd: string;
}) => Promise<{
    readonly session: string;
}>;
/** The door-class ladder file as Draft 2020-12 JSON Schema, plus the class grammar and default rungs. */
export declare function ladderJsonSchema(): Record<string, unknown>;
/** `GateProfiles` as Draft 2020-12 JSON Schema (`eris gate schema profiles`). */
export declare function profilesJsonSchema(): Record<string, unknown>;
/**
 * `SurfacesFile` as a Draft 2020-12 JSON Schema document, plus `x-eris-surfaces`
 * carrying the regex patterns and defaults that JSON Schema alone does not state.
 */
export declare function surfacesJsonSchema(): Record<string, unknown>;
/** `GateReviewReportV1` as Draft 2020-12 JSON Schema plus `x-eris-review-report` contract metadata. */
export declare function reviewReportJsonSchema(): Record<string, unknown>;
/** Build-level options for `remediateHandler`. */
export interface RemediateOptions {
    /** Runtimes this build can launch; absent leaves `remediate.runtime.default` unchanged. */
    readonly runtimes?: ReadonlyArray<string> | undefined;
}
/** `eris gate remediate`, with what the build supplies; `deps` is what a test substitutes. */
export declare function remediateHandler(defaults: GateDefaults, launch: LaunchRound, deps?: GateDeps, opts?: RemediateOptions): VerbHandler;
/** `eris gate schema`, with what the build supplies; `deps` is what a test substitutes. */
export declare function schemaHandler(defaults?: GateDefaults, deps?: GateDeps): VerbHandler;
/** `eris gate monotone`, with what the build supplies; `deps` is what a test substitutes. */
export declare function monotoneHandler(defaults?: GateDefaults, deps?: GateDeps): VerbHandler;
/** The three handlers, with what the build supplies; `deps` is what a test substitutes. */
export declare function gateSubcommands(defaults: GateDefaults, launch: LaunchRound, deps?: GateDeps): Readonly<Record<"monotone" | "schema" | "remediate", VerbHandler>>;
