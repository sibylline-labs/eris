/**
 * stop.ts — `eris loop stop`: stop a loop session, release its claim and move its issue back to Todo.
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
/** Stop the session `ref` names; the receipt line. */
export declare function stopLoop(run: Run, ref: string | undefined): Promise<string>;
