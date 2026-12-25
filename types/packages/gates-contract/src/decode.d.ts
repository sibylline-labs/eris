/**
 * decode.ts — value-stripping synchronous Schema decode for the contract.
 *
 * `decodeResult` strips object keys the Schema does not declare; `decodeResultStrict` refuses
 * them with an `UnexpectedKey` issue (path segment `$key`), for operator-authored config. A
 * failure carries structural issues only: the path, an issue code, the `expected` text a check
 * declares, and a static message. The rejected value is never echoed, and neither is a record key
 * that came from the input (it renders as `$key`), so a problem line never repeats a secret a user
 * pasted into a policy.
 *
 * The problem text (`Expected <expected>`, `Missing required key`, `Expected any of: …`) is the
 * text every doctrine problem line prints, so it is fixed here and not left to Effect's own
 * formatter, whose wording can change between releases.
 */
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
export type IssueCode = "InvalidType" | "InvalidValue" | "MissingKey" | "UnexpectedKey" | "Filter" | "Encoding" | "Forbidden" | "Composite" | "AnyOf" | "OneOf";
/** One value-stripped problem: where, what kind, what the Schema expected, and the line a human reads. */
export interface DecodeIssue {
    readonly path: ReadonlyArray<PropertyKey>;
    readonly code: IssueCode;
    readonly expected: string;
    readonly message: string;
}
/** A failed decode: every issue, and their one-line summary. */
export interface DecodeFailure {
    readonly message: string;
    readonly issues: ReadonlyArray<DecodeIssue>;
}
export type DecodeResult<A> = Result.Result<A, DecodeFailure>;
/** A path as a reader writes it: `a.b`, `a[0]`, `a["kebab-key"]`. */
export declare function formatIssuePath(path: ReadonlyArray<PropertyKey>): string;
/** Decode `input` through `schema`, stripping undeclared keys; never throws. */
export declare function decodeResult<S extends Schema.Top>(schema: S, input: unknown): DecodeResult<S["Type"]>;
/** `decodeResult` that refuses any undeclared key (`$key: Unexpected key in object`). */
export declare function decodeResultStrict<S extends Schema.Top>(schema: S, input: unknown): DecodeResult<S["Type"]>;
