/**
 * mandate-common.ts — what every `eris mandate <verb>` shares: the test
 * seams, the diagnostic scrubber, the scope and session argument schemas, the presenting-session
 * resolver, the `eris login` layer and the argument-refusal wrapper.
 *
 * Invariants:
 *  - Diagnostics scrub `mnd_`/`mct_` tokens and flatten newlines, so an argument error never echoes
 *    a bearer a caller pasted into the wrong flag.
 *  - No bearer is read here: handles come from `handle.ts`, claim tokens never from argv.
 */
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as Layer from "effect/Layer";
import { ErisError } from "@sibylline-labs/hera/cli";
import { MandateSessionId } from "./wire";
import { MandateAdapter } from "./adapter";
import { readVerbArgs, type VerbPath } from "./verbs";
import type { VerbContext } from "../../src/cli/gateway";
export interface MandateDeps {
    /** A `MandateAdapter` layer to run on instead of the `eris login` gateway (tests). */
    layer?: Layer.Layer<MandateAdapter>;
    /** Working directory override for org selection (`repo.org` in nearest `eris.yaml`). */
    cwd?: string;
    /** Fetch override for the live gateway adapter (tests). */
    fetchImpl?: typeof globalThis.fetch;
}
/** A clock the wait loops read, in ms (tests). */
export type MandateNow = () => number;
export declare const hasSecretPrefix: (s: string) => boolean;
/** Scrub `mnd_`/`mct_` tokens and flatten newlines/control chars so diagnostics stay single-line and handle-free. */
export declare function scrubDiagnostic(text: string): string;
export declare const CanonicalScopeArg: Schema.String;
export declare const safeSessionArg: () => Schema.String;
/**
 * Resolve the presenting session id for a mandate use: `--session` if given,
 * else `session:${CLAUDE_CODE_SESSION_ID}`, else `session:${OPENCODE_SESSION_ID}`
 * (matching `eris gate skip` so both derive the same single-session lock key).
 * Validates against `MandateSessionId`, rejects any `mnd_`/`mct_` secret prefix,
 * and returns `null` when absent or invalid.
 */
export declare function resolveMandateSession(flagSession: MandateSessionId | undefined, env: Readonly<Record<string, string | undefined>>): MandateSessionId | null;
export declare function liveLayer(ctx: Pick<VerbContext, "env">, deps: MandateDeps): Layer.Layer<MandateAdapter, ErisError>;
type ReadArgs<P extends VerbPath> = NonNullable<ReturnType<typeof readVerbArgs<P>>>;
/**
 * `readVerbArgs` for a mandate-spending verb: an argument error is scrubbed and written as a `slug`
 * (default `mandate-usage`) failure block, and the failure carries exit 2 (nothing was sent).
 * `success` is null after `--help`.
 */
export declare function readMandateArgs<P extends VerbPath>(path: P, args: string[], ctx: VerbContext, help: string, slug?: string): Result.Result<ReadArgs<P> | null, number>;
export {};
