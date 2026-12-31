/**
 * claims.ts — a loop's tracker claim and the ledger that names it on this machine.
 *
 * The gateway is the authority (one live claim per org and issue), reached through the gates client.
 * The ledger `~/.eris/loop/claims/<ISSUE>.json` records which claim id this machine holds for an issue
 * (issue, claim_id, loop, runtime, session_id, claimed_at), so stop, reap and a forced relaunch can name
 * the claim they release.
 *
 * A build may name legacy ledger directories (`LoopDefaults.legacy.claimDirs`); a `Ledger` is the
 * primary directory then those, and the verbs reach the ledger only through it
 * (`loop-ledger-every-dir`, rules/). The home-based helpers see the primary directory alone.
 *
 * Invariants:
 *  - the ledger is written whole (temp file + rename in its own directory), owner-only (dir 0700, file 0600);
 *  - every write goes to the primary directory; a legacy directory is read, and a record in it is
 *    removed once released or re-bound, never rewritten;
 *  - a record that does not decode reads as no record (it holds no claim id this machine can use);
 *  - a read takes the first directory whose record decodes, primary first;
 *  - a drop removes a record only while it names that claim id, in whichever directory holds it, so a
 *    forced successor survives;
 *  - `bindClaim` records the session in the ledger before it binds, so reap can release a claim whose bind failed;
 *  - a claim failure other than `linear-issue-claimed` and a reservation whose ledger write fails each
 *    best-effort release the reservation (`aborted`) by its claim id before the verb stops.
 */
import * as Schema from "effect/Schema";
import { type GatesEndpoint } from "../../packages/gates-contract/src/index";
/** How long a bind waits before its one re-send when the reply adopted no tracker agent session. */
export declare const BIND_SESSION_WAIT_MS = 3000;
/** The built-in runtime, the one a claim records unless the launch names another. */
export declare const RUNTIME = "claude";
/** Immutable Rex terminal coordinates persisted in the claim ledger and Rex session index. */
export declare const RexCoords: Schema.Struct<{
    readonly server: Schema.String;
    readonly session_id: Schema.String;
    readonly window_id: Schema.String;
    readonly block_id: Schema.String;
}>;
export type RexCoords = typeof RexCoords.Type;
export declare const ClaimRecord: Schema.Struct<{
    readonly issue: Schema.String;
    readonly claim_id: Schema.String;
    readonly loop: Schema.String;
    readonly runtime: Schema.String;
    readonly session_id: Schema.NullOr<Schema.String>;
    readonly claimed_at: Schema.String;
    /** Where the session runs when it is not this machine: `demeter`, for a cloud run. */
    readonly host: Schema.optionalKey<Schema.String>;
    readonly multiplexer: Schema.optionalKey<Schema.Literals<readonly ["rex", "legacy"]>>;
    readonly rex: Schema.optionalKey<Schema.Struct<{
        readonly server: Schema.String;
        readonly session_id: Schema.String;
        readonly window_id: Schema.String;
        readonly block_id: Schema.String;
    }>>;
}>;
export type ClaimRecord = typeof ClaimRecord.Type;
export type Warn = (line: string) => void;
export declare const claimsDir: (home: string) => string;
export declare const claimPath: (home: string, issue: string) => string;
/** The slug as the gateway's `loop` field admits it (`[a-z0-9][a-z0-9-]*`): `_` reads as `-`. */
export declare const claimLoopName: (slug: string) => string;
/** The ledger directories a verb reads, the primary one (every write's) first. */
export interface Ledger {
    readonly dirs: readonly [string, ...string[]];
}
/** The ledger under `home`: `~/.eris/loop/claims`, then each legacy directory (`[]` for none). */
export declare const ledgerOf: (home: string, legacyDirs: ReadonlyArray<string>) => Ledger;
/** `<dir>/<ISSUE>.json`: one ledger directory's record for an issue. */
export declare const recordPath: (dir: string, issue: string) => string;
/** The record `<dir>/<issue>.json` holds, or null when there is none (or it does not decode). */
export declare function readClaimIn(dir: string, issue: string): ClaimRecord | null;
/** The primary directory's claim for `issue`, or null when there is none (or it does not decode). */
export declare const readClaim: (home: string, issue: string) => ClaimRecord | null;
/** A claim the ledger holds, and the directory whose file holds it. */
export interface HeldClaim {
    readonly record: ClaimRecord;
    readonly dir: string;
}
/** The ledger's claim for `issue`: the first directory whose record decodes, primary first; null when none does. */
export declare function heldClaim(ledger: Ledger, issue: string): HeldClaim | null;
/** Write the primary directory's entry whole and owner-only; `loop-claim-ledger-unwritable` when it cannot be. */
export declare const writeClaim: (home: string, record: ClaimRecord) => void;
/** Remove the primary directory's entry only while it still names `claimId`. */
export declare const dropClaim: (home: string, issue: string, claimId: string) => void;
/** Remove the entry naming `claimId` from every ledger directory that holds it. */
export declare function dropHeldClaim(ledger: Ledger, issue: string, claimId: string): void;
/**
 * Strip `rex` and `multiplexer` from the local claim record for `issue` while it is bound to
 * `sessionId`. Used when a detachable runtime's Rex UI pane is closed (`close-ui`) or stays
 * headless on `resume`, so Workbench's claim guard never treats the closed Rex block as a dead
 * loop. A write failure only warns.
 */
export declare function clearClaimRex(ledger: Ledger, issue: string, sessionId: string, warn?: Warn): void;
export interface Reserved {
    readonly claimId: string;
    /** The org's live policy sha the claim reply carried, when it carried one. */
    readonly bundleSha?: string;
}
/**
 * Reserve `issue` for a new loop before it spawns, and record it in the ledger. Another holder is
 * `linear-issue-claimed` (exit 3): nothing is written. Any other claim failure (a mid-reserve 503
 * after the gateway wrote the reserved row) and a ledger that cannot be written each best-effort
 * release the reservation by its claim id (`aborted`, which deletes only a row naming that id) and
 * stop with the original failure, so no claim is left that this machine cannot name. `claimId` names the
 * reservation when the caller must know its id beforehand (a cloud start repeated under one id).
 */
export declare function reserveClaim(ep: GatesEndpoint, input: {
    ledger: Ledger;
    issue: string;
    slug: string;
    runtime: string;
    now: number;
    claimId?: string | undefined;
    host?: string | undefined;
}): Promise<Reserved>;
/**
 * Bind the reservation to the spawned session. The ledger learns the session first, in the primary
 * directory (a legacy record of the same claim is then removed); a failed bind only warns. When the
 * reply adopted no tracker agent session, wait and re-send the bind once: an issue delegated before
 * opens no new agent session on the first write, and the holder's re-sent bind does.
 */
export declare function bindClaim(ep: GatesEndpoint, input: {
    ledger: Ledger;
    issue: string;
    claimId: string;
    slug: string;
    runtime: string;
    session: string;
    multiplexer?: "rex" | "legacy" | undefined;
    rex?: RexCoords | undefined;
    sleep: (ms: number) => Promise<void>;
    warn: Warn;
}): Promise<void>;
/** Release `claimId`, warning on failure; true once the gateway answered (the ledger entry is then dropped). */
export declare function releaseClaim(ep: GatesEndpoint, input: {
    ledger: Ledger;
    issue: string;
    claimId: string;
    outcome: "handed_back" | "aborted";
    body: string;
    warn: Warn;
}): Promise<boolean>;
