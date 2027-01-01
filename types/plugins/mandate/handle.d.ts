/**
 * handle.ts — the confined mandate-handle readers (`mnd_<org>_<secret>`): the one module of this plugin
 * that reads `ERIS_MANDATE`, `--mandate` or `--parent` raw, shape-checks it, wraps it in
 * `effect/Redacted`, and tests whether a text leaks a bearer without handing `Redacted.value` to any
 * caller (rules `mandate-handle-confined`, `mandate-handle-single-reader`). `eris gate skip|record
 * --mandate` reads its own in plugins/gate/mandate.ts.
 */
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { ErisError } from "@sibylline-labs/hera/cli";
/** The env var a session hands its handle in when it passes no `--mandate`. */
export declare const MANDATE_ENV = "ERIS_MANDATE";
/** Result of reading a mandate handle from `--mandate` or `ERIS_MANDATE`. */
export type MandateHandleRead = {
    readonly _tag: "present";
    readonly mandateHandle: Redacted.Redacted<string>;
    /** The org the handle routes to (`mnd_<org>_…`): public, so a caller can refuse to send it to another org's gateway. */
    readonly orgId: string;
} | {
    readonly _tag: "missing";
} | {
    readonly _tag: "malformed";
};
/**
 * Read a `mnd_<org>_<secret>` handle from `--mandate` (takes precedence, even if empty) or
 * `ERIS_MANDATE`. The raw value is read, shape-checked and wrapped in `Redacted` only here
 * (rule `mandate-handle-confined`).
 */
export declare function mandateHandleFromInput(flags: {
    readonly "--mandate"?: string | undefined;
}, env: Readonly<Record<string, string | undefined>>): MandateHandleRead;
/** Whether `--mandate` was passed at all, without reading its value. */
export declare const mandateFlagGiven: (flags: {
    readonly "--mandate"?: string | undefined;
}) => boolean;
/**
 * Read a `mnd_<org>_<secret>` handle from explicit `--mandate` only, ignoring ambient `ERIS_MANDATE`.
 * Used by `eris mandate policy set`, where an unrelated loop/gate handle in the environment must not
 * be sent as an `org:configure?surface=mandate` approval. Confined here (`mandate-handle-single-reader`).
 */
export declare function mandateFlagOnlyFromInput(flags: {
    readonly "--mandate"?: string | undefined;
}): MandateHandleRead;
/**
 * Read the parent handle `eris mandate mint` attenuates from `--parent` (takes precedence, even if
 * empty) or `ERIS_MANDATE`. Shape-checked and wrapped in `Redacted` only here (rule
 * `mandate-handle-confined`).
 */
export declare function mandateParentFromInput(flags: {
    readonly "--parent"?: string | undefined;
}, env: Readonly<Record<string, string | undefined>>): MandateHandleRead;
/**
 * Resolve a `MandateHandleRead` into a redacted handle or a typed `ErisError` precondition failure.
 * `verb` and `where` name the caller in the refusal (default: `mandate use`, `--mandate or ERIS_MANDATE`).
 */
export declare function requireMandateHandle(read: MandateHandleRead, verb?: string, where?: string): Effect.Effect<Redacted.Redacted<string>, ErisError>;
/**
 * Whether `text` contains the raw handle or its 43-character secret suffix.
 * Confined here so no caller needs a second `Redacted.value` unwrap (`mandate-handle-confined`).
 */
export declare function containsMandateHandle(text: string, mandateHandle: Redacted.Redacted<string>): boolean;
/**
 * Whether `text` contains any of `bearers` (an `mnd_` handle or an `mct_` claim token): the whole
 * value or its 43-character secret. The leak guard for a service answer, which may carry only the
 * one bearer it was built to return (`mandate-contract-mismatch` otherwise). Confined
 * here so no caller needs a second `Redacted.value` unwrap (`mandate-handle-confined`).
 */
export declare function containsBearer(text: string, bearers: ReadonlyArray<Redacted.Redacted<string>>): boolean;
/** Whether a text holds anything shaped like a handle or claim token, for a reply read with no bearer to compare against. */
export declare const containsBearerShape: (text: string) => boolean;
