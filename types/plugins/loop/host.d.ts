/**
 * host.ts — another machine's Rex server as the place a loop runs: `--host`'s value, the check that the
 * host can take a launch, and one command run there with its output read back (docs/LOOP.md#hosts).
 *
 * A command runs in a session of its own on the host, through the user's login shell, so it finds the
 * programs a terminal there would. The terminal is also the way back: the wrapper prints the exit
 * status, stdout and stderr on one marked line, base64, which no wrapping or control character can
 * alter.
 *
 * Invariants:
 *  - a label is looked up in `rex hosts list` before it reaches `-S`: `-S` reads a label it does not know
 *    as a network address and dials it;
 *  - `local` and `demeter` are reserved, so a Rex host with either label is never reached by it;
 *  - no credential goes to the host: its own `eris login` and environment serve what runs there;
 *  - a command is sent once. When its result is lost, its session is left open and the caller is told how
 *    to look at it, since what it did is unknown.
 */
import { type Run } from "./deps";
/** Where a loop runs when `--host` is absent: this machine. */
export declare const HOST_LOCAL = "local";
/** A Rex host that answered and can take a launch. */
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
/** `--host`'s Rex host label, or null for this machine. */
export declare function normaliseHost(raw: string | undefined): string | null;
/** The host cannot take a launch (exit 3): nothing was claimed. */
export declare const unusable: (what: string, fix: string) => never;
/** The listed Rex host `label` names, reachable and new enough, or a refusal. */
export declare function resolveHost(run: Run, label: string): Promise<RemoteHost>;
/**
 * Run `argv` on the host to completion within `timeoutS` and read back what it said. `lost` words the
 * refusal when no result came back, from why and the command that shows the terminal.
 */
export declare function runOnHost(run: Run, host: RemoteHost, argv: readonly string[], timeoutS: number, lost: (why: string, look: string) => never): Promise<HostRun>;
