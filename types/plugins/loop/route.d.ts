/**
 * route.ts — tending a loop that runs on another host (docs/LOOP.md#loops-on-another-host): which refs
 * name one, `status`, `open`, `resume` and `stop` run there by that host's own eris, and
 * `reap --host <label|all>`. A pointer to a cloud run goes to cloud-verbs.ts instead.
 *
 * Invariants:
 *  - a verb asks `remoteLoop` before it looks for a session here, so a ref for a loop on a host never
 *    reaches this machine's stop, resume or claim ledger;
 *  - a Rex host's eris does the whole verb: nothing here writes tracker state or a claim;
 *  - the host is sent the session id the pointer holds, never the ref, so it cannot pick another session;
 *  - a verb runs in the checkout the loop was launched in, which picks the org it acts as;
 *  - a host that cannot be reached, or whose result is lost, changes no pointer. A pointer goes only when
 *    the host stopped the session, or says it is stopped or that it has no such session.
 */
import type { Run } from "./deps";
import type { Opened } from "./open";
import { type LoopPointer } from "./pointers";
import { type ReapMode } from "./reap";
import type { ResumeInput } from "./resume";
/** A loop on another host, and the finished sessions here that the same ref names. */
export interface RemoteLoop {
    readonly pointer: LoopPointer;
    readonly alsoHere: ReadonlyArray<string>;
}
/**
 * The loop on another host that `ref` names, or null when the ref is this machine's to resolve. A ref that
 * names one here too is ambiguous; a verb that only `reads` goes to the host unless the one here is working.
 */
export declare function remoteLoop(run: Run, ref: string | undefined, reads: boolean): Promise<RemoteLoop | null>;
/** The host's status text, with a `host:` line after its first. */
export declare function remoteStatus(run: Run, { pointer: p, alsoHere }: RemoteLoop): Promise<string>;
/** Open the loop's window on its host in this machine's Rex app, or the one labelled `app`. */
export declare function remoteOpen(run: Run, { pointer: p }: RemoteLoop, app: string | undefined): Promise<Opened>;
/** Stop the loop on its host, which releases the claim and moves the issue; the pointer then goes. */
export declare function remoteStop(run: Run, { pointer: p }: RemoteLoop, force: boolean): Promise<string>;
/** Continue the loop on its host. A runtime that continues under a new session id moves the pointer to it. */
export declare function remoteResume(run: Run, { pointer: p }: RemoteLoop, input: ResumeInput): Promise<ReadonlyArray<string>>;
type ReapInput = ReapMode & {
    readonly repos: ReadonlyArray<string>;
};
export interface Reaped {
    readonly lines: ReadonlyArray<string>;
    /** The hosts that were not swept, each already warned about. */
    readonly missed: ReadonlyArray<string>;
}
/** `eris loop reap [--host <local|label|demeter|all>]`: this machine (the default), one host, the cloud loops alone, or this machine and then every host. */
export declare function reapHosts(run: Run, raw: string | undefined, o: ReapInput): Promise<Reaped>;
/** The failure for the hosts a `--host all` reap did not sweep, raised after the lines for those it did. */
export declare const missedHosts: (missed: ReadonlyArray<string>) => never;
export {};
