/**
 * scan.ts — what runs over text before eris sends it anywhere.
 *
 * Two layers, in this order:
 *
 *   1. The secret scan: the vendored gitleaks rules (gitleaks-rules.ts) and the
 *      credentials eris is handed (`ERIS_CREDENTIALS`, redact.ts). A hit can never be
 *      overridden. The caller refuses and sends nothing.
 *   2. Our redaction classes (redact.ts): a match becomes `«redacted:<class>»`
 *      unless the caller allows that class. An allowed class is an override,
 *      and `prepareOutbound` reports what it let through so the caller can file
 *      it.
 *
 * Invariants:
 *   - A hit names the field and the rule, never the matched text, so a refusal
 *     cannot print the secret it refused.
 *   - A rule runs only on text holding one of its keywords (lowercase), and is
 *     compiled on first use, so most rules never compile for a given input.
 *   - A credential of ours is matched by its whole shape alone: the vendored
 *     allowlist (stopwords, placeholders) never exempts one.
 *   - `scanStrings` walks every object key and string leaf of a value. A caller
 *     runs it over the request body it is about to send, so a field added later
 *     is scanned without being named here.
 *   - The path that names a hit is built from the object's keys, so a key that
 *     matches a rule is withheld from every path that runs through it.
 *   - Extra rules only add: the built-in ones run on every text whatever the
 *     extra ones answer. One that throws, or answers no list, throws out of the
 *     scan, so a caller never reads that text as clean.
 */
import { type RedactionClass } from "./redact";
export interface SecretHit {
    /** The field (or the dotted path of a key or string leaf) the secret sits in; a key that holds one reads `(withheld)`. */
    readonly field: string;
    /** The gitleaks rule id, or the redaction class of one of our own credentials. */
    readonly rule: string;
}
/** Rules a distribution adds to the built-in ones: the ids of those that match `text`, `[]` for none. */
export type ExtraSecretRules = (text: string) => ReadonlyArray<string>;
/** The rules that fire on `text`, by id. */
export declare function secretRules(text: string): string[];
/** Every secret in every named field. */
export declare function scanSecrets(fields: Readonly<Record<string, string | undefined>>): SecretHit[];
/** Every secret in every object key and string leaf of `value`, each named by its dotted path; `extra` adds rules to the built-in ones. */
export declare function scanStrings(value: unknown, path?: string, extra?: ExtraSecretRules): SecretHit[];
export declare function isRedactionClass(s: string): s is RedactionClass;
/** A class the caller allowed that matched, and where. */
export interface Override {
    readonly class: RedactionClass;
    readonly field: string;
    readonly count: number;
}
export type Outbound<F extends string> = {
    readonly kind: "secret";
    readonly hits: readonly SecretHit[];
} | {
    readonly kind: "clean";
    readonly fields: Readonly<Record<F, string | undefined>>;
    /** What was redacted: the total and the classes, in pipeline order. */
    readonly redactions: {
        readonly count: number;
        readonly classes: readonly RedactionClass[];
    };
    /** What an allowed class let through, one entry per class and field. */
    readonly overrides: readonly Override[];
};
/**
 * Scan `fields` for secrets; if there are none, redact them, leaving the text
 * of every class in `allow` as written. A secret hit returns before any
 * redaction runs: `allow` cannot reach it.
 */
export declare function prepareOutbound<F extends string>(fields: Readonly<Record<F, string | undefined>>, allow?: ReadonlySet<RedactionClass>): Outbound<F>;
