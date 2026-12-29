/**
 * delegate.ts — `eris loop launch --host <rex-host>`: run the whole launch on another machine and keep
 * a pointer to it here (docs/LOOP.md#hosts).
 *
 * Order: the host is found and answers (host.ts) → the repo's checkout there is found → that host's
 * `eris loop launch` runs with every operand → its reply is read → the pointer is written.
 *
 * Invariants:
 *  - the host's eris is the only one that claims, spawns, binds and moves the issue; nothing here
 *    writes tracker state or this machine's claim ledger;
 *  - a checkout stands for `--cwd` only when its `origin` is the same repo; a path that does not exist
 *    here is the operator's word for a directory on the host and is passed as it is;
 *  - every refusal before the launch command is sent leaves no claim anywhere;
 *  - the host's failure keeps its slug and exit code; its WARN lines are relayed;
 *  - an origin's userinfo is dropped on the host, before anything is printed.
 */
import { type Run } from "./deps";
import type { Launched } from "./launch";
import type { LoopRuntimeFlags } from "./runtime";
/** The launch's operands, normalised, for the host's `eris loop launch`. */
export interface HostLaunch {
    readonly label: string;
    readonly slug: string;
    /** The issue key or yak id as typed: the host resolves it. */
    readonly issue: string;
    readonly cwd: string;
    readonly runtime: string;
    readonly model: string | undefined;
    readonly flags: LoopRuntimeFlags;
    readonly multiplexer: string;
    readonly rexSession: string;
    readonly reportTo: string | undefined;
    readonly caller: string | undefined;
    readonly callerSession: string | undefined;
    readonly context: string | undefined;
    readonly stackPr: number | undefined;
    readonly force: boolean;
    readonly unclaimed: boolean;
}
/** A remote URL as `host/path`, lowercase, less its scheme, userinfo, port and `.git`: one key for the ssh and https forms of a repo. */
export declare function originKey(url: string): string | null;
/** Launch the loop on the Rex host `o.label` and record where it runs. */
export declare function launchOnHost(run: Run, o: HostLaunch): Promise<Launched>;
