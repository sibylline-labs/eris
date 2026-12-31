/**
 * host.ts — another machine's Rex server as the place a loop runs: `--host`'s value, the check that the
 * host answers, one command run there with its output read back, and one eris verb run there with its
 * refusal kept as this verb's own (docs/LOOP.md#hosts).
 *
 * A command runs in a session of its own on the host, through the user's login shell, so it finds the
 * programs a terminal there would. The terminal is also the way back: the wrapper prints the exit
 * status, stdout and stderr on one marked line, base64, which no wrapping or control character can
 * alter.
 *
 * Invariants:
 *  - a label is looked up in `rex hosts list` before it reaches `-S`: `-S` reads a label it does not know
 *    as a network address and dials it;
 *  - `local`, `demeter` and `auto` are reserved, so a Rex host with such a label is never reached by it;
 *    `demeter` is a cloud run (cloud.ts) and `auto` a choice among hosts (place.ts), which no function below
 *    serves;
 *  - no credential goes to the host: its own `eris login` and environment serve what runs there;
 *  - a command is sent once. When its result is lost, its session is left open and the caller is told how
 *    to look at it, since what it did is unknown;
 *  - a host's refusal keeps its slug and exit code, and its WARN lines are relayed.
 */
import { type Run } from "./deps";
import { type LoopBlock } from "./failure";
/** Where a loop runs when `--host` is absent: this machine. */
export declare const HOST_LOCAL = "local";
/** A Demeter cloud run (cloud.ts): not a Rex host. */
export declare const HOST_DEMETER = "demeter";
/** The least loaded machine with room (place.ts): not a Rex host. */
export declare const HOST_AUTO = "auto";
/** Every machine, for a verb that takes more than one. */
export declare const HOST_ALL = "all";
/** A Rex host that answered and can run a loop. */
export interface RemoteHost {
    readonly bin: string;
    /** The label as the host list spells it: what `-S` and the pointer record name. */
    readonly label: string;
}
/** What a command on the host said. */
export interface HostRun {
    readonly code: number;
    readonly stdout: string;
    readonly stderr: string;
}
/** `--host`'s Rex host label, `HOST_DEMETER` for a cloud run, `HOST_AUTO` for the least loaded machine, or null for this one. */
export declare function normaliseHost(raw: string | undefined): string | null;
/** The host cannot be used (exit 3): nothing was sent to it. */
export declare const unusable: (what: string, fix: string) => never;
/** The labels of the Rex hosts this machine lists, and the CLI that listed them. */
export declare function listHosts(run: Run, who: string): Promise<{
    readonly bin: string;
    readonly labels: ReadonlyArray<string>;
}>;
/** The listed Rex host `label` names, reachable and new enough, or a refusal in which `who` names it. */
export declare function resolveHost(run: Run, label: string, who?: string): Promise<RemoteHost>;
/** The listed host `named`, reachable within `reachS` seconds and new enough, or a refusal in which `who` names it. */
export declare function readyHost(run: Run, bin: string, named: string, who: string, reachS?: number): Promise<RemoteHost>;
/**
 * Run `argv` on the host to completion within `timeoutS` and read back what it said. `lost` words the
 * refusal when no result came back, from why and the command that shows the terminal.
 */
export declare function runOnHost(run: Run, host: RemoteHost, argv: readonly string[], timeoutS: number, lost: (why: string, look: string) => never): Promise<HostRun>;
/** One eris verb to run on a host. */
export interface HostVerb {
    /** What the verb is, in a refusal: `the stop`. */
    readonly what: string;
    readonly argv: readonly string[];
    /** The directory it runs in, which picks the org it acts as; null for the host's home. */
    readonly cwd: string | null;
    readonly timeoutS: number;
    /** What may have happened when no result comes back. */
    readonly unknown: string;
}
/** What the verb printed, or the host's refusal; `noEris` when there is no eris to refuse. */
export type HostReply = {
    readonly ok: true;
    readonly stdout: string;
} | {
    readonly ok: false;
    readonly failure: LoopBlock;
    readonly noEris: boolean;
};
/** The verb's result never came back: `loop-launch-failed`, saying what may have happened and where to look. */
export declare const lostVerb: (host: RemoteHost, v: Pick<HostVerb, "unknown">, why: string, look: string) => never;
/** Run one eris verb on the host, once, relaying its WARN lines. */
export declare function erisOnHost(run: Run, host: RemoteHost, v: HostVerb): Promise<HostReply>;
