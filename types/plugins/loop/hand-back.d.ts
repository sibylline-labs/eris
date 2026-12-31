/**
 * hand-back.ts — `eris loop hand-back`: post a loop's hand-back as the org's app. With `--claim` (the
 * id the prompt's `Claim:` line carries) it is the release response of that claim; otherwise, or when
 * the claim no longer holds the issue, it is a comment on the issue. `--report-to` also comments there.
 *
 * Invariants:
 *  - the body is refused before anything is sent: blank, over `HAND_BACK_MAX` characters, or holding a
 *    secret the outbound scan matches, a build's own rules (`LoopDefaults.extraSecretRules`) included
 *    (`loop-secret-detected`, the same scan `gate record` runs); a scan that throws refuses it too;
 *  - a release that answered (released or not) drops the ledger entry while it still names the claim,
 *    in whichever ledger directory holds it;
 *    a stale claim (`superseded`, `not_claimed`) or a failed release falls back to the comment;
 *  - each target gets one write, retried only on a 429 (shed before the route ran, so never doubled),
 *    bounded; a target that got nothing fails the verb `loop-hand-back-failed` (exit 1) after every
 *    receipt line for what landed was printed.
 */
import { type Run } from "./deps";
export declare const HAND_BACK_OUTCOMES: readonly ["handed_back", "aborted"];
export interface HandBackInput {
    readonly issue: string | undefined;
    readonly claim: string | undefined;
    readonly reportTo: string | undefined;
    readonly outcome: string | undefined;
    readonly body: string;
}
export interface HandBackResult {
    /** One receipt line per write that landed. */
    readonly lines: ReadonlyArray<string>;
    /** The targets that got nothing. */
    readonly failed: ReadonlyArray<string>;
}
/** Post the hand-back; the receipt lines and the targets that got nothing. */
export declare function handBack(run: Run, input: HandBackInput): Promise<HandBackResult>;
