/**
 * stop.ts — `eris loop stop`: stop a loop session, release its claim and move its issue back to Todo.
 *
 * A tpm loop is refused first (`loop-tpm-open-prs`, exit 3, nothing stopped) while its project still has
 * open pull requests nobody else will land (open-prs.ts), unless `--force`. What that check could not
 * read warns and never holds up the stop: an operator offline must still be able to stop a broken TPM.
 * No other loop, and no forced stop, makes a request for it.
 *
 * Order: the runtime stop (a failure stops here, nothing released) → when the ledger's claim for the
 * issue is bound to this very session, release it (`aborted`; a failed release warns, the gateway's
 * expiry clears it) and move the issue to Todo while it is In Progress → the receipt. A session that
 * holds no claim (an unclaimed loop, another session's claim, none) touches neither: the claim and the
 * issue's status belong to whoever holds the claim. The session is a legacy Claude job, a Rex-hosted
 * session, or a supplied runtime's (sessions.ts); the owning runtime stops it (sending Ctrl+C and
 * closing the Rex block when hosted in Rex).
 *
 * Receipt: `stopped <ISSUE> → loop <slug> · <id>` for a loop session, else `stopped <name|id> · <id>`.
 */
import { type Run } from "./deps";
export declare const STOP_RELEASE_BODY = "eris loop: stopped by the operator.";
/** `<verb> <ISSUE> → loop <slug> · <id>` for a loop session, else `<verb> <name|id> · <id>`. */
export declare function sessionReceipt(verb: string, id: string, name: string, legacyPrefixes: ReadonlyArray<string>): string;
/** Refuse to stop the tpm loop on `issue` while pull requests it manages are open and not handed on. */
export declare function refuseOpenPrs(run: Run, issue: string): Promise<void>;
/** Stop the session `ref` names; the receipt line. `force` skips the tpm loop's open-PR check. */
export declare function stopLoop(run: Run, ref: string | undefined, opts?: {
    readonly force?: boolean;
}): Promise<string>;
