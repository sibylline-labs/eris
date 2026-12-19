/**
 * sanitizer.ts — AcpSanitizer, the one funnel every ACP frame passes before it leaves the process
 * anywhere but the stdio peer it was meant for: a trace file, a thought chunk shown to a user, a
 * gate receipt, a pull request comment.
 *
 * Two modes, per the redaction policy:
 *  - `trace`: scrub in place and keep going. Header values, secret-named fields, every gitleaks hit
 *    and every redaction class become markers; the frame's shape is kept so the trace still reads.
 *  - `outbound`: fail closed. A gitleaks hit refuses the write and names the field and rule, never
 *    the text; with none, the redaction classes run (eris/outbound-scan `prepareOutbound`).
 *
 * Invariants:
 *  - Nothing this module returns carries a matched secret, and a refusal names only field paths and
 *    rule ids.
 *  - A frame is walked whole, so a field a host adds later is scrubbed without being named here.
 */
import { type Outbound } from "../../packages/outbound-scan/src/index";
/** A key whose value is a credential by name. */
export declare const SECRET_FIELD: RegExp;
/** The marker a value scrubbed by name, header or gitleaks rule becomes. */
export declare const ACP_REDACTED = "\u00ABredacted:acp\u00BB";
/** How many values a scrub replaced, by reason. */
export interface ScrubCounts {
    readonly field: number;
    readonly header: number;
    readonly secret: number;
    readonly classes: number;
}
export interface Scrubbed<T> {
    readonly value: T;
    readonly counts: ScrubCounts;
}
export declare const AcpSanitizer: {
    /** A frame for a trace or a log: scrubbed in place, never refused. */
    readonly trace: <T>(frame: T) => Scrubbed<T>;
    /** A frame from the wire, scrubbed for a trace: a line that is not a frame keeps only its length. */
    readonly traceLine: (line: string) => Scrubbed<unknown>;
    /** Text bound for a public write (a receipt, a comment, diff evidence): refused on any secret. */
    readonly outbound: <F extends string>(fields: Readonly<Record<F, string | undefined>>) => Outbound<F>;
};
