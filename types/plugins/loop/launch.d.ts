/**
 * launch.ts — `eris loop launch`: start an org-authored loop on an issue in a Rex window (default
 * when Rex >= 1.0 is healthy, `--multiplexer auto|rex|legacy`) or as a detached headless session,
 * holding the issue's claim until its hand-back.
 *
 * Order: normalise every operand (`--runtime` and its flags, `--multiplexer`, `--rex-session`, the
 * runtime's `prepare` last) → `claude` on PATH (built-in runtime) → resolve multiplexer (refusing
 * `--multiplexer rex` before any request or claim) → resolve a yak id → the `--stack-on` PR, read
 * with `gh` in `--cwd` → the live-session check over legacy Claude, Rex and every supplied runtime
 * (unless `--force`, and held against a second launch of the same loop until this one ends) → the review round cap (review-cap.ts) → one WARN naming the repo bootstrap parts `--cwd` lacks → `--force` releases
 * the ledger's prior claim → reserve the claim (unless `--unclaimed` or a claimless slug) → the
 * org's tree, pulled when the claim names a newer bundle → the body of the loop from the policy that governs the issue → the prompt (the build's lines after the `Hand-back:` line) → spawn (in Rex or
 * headless) → bind (persisting Rex coordinates when on Rex) → In Progress → the receipt.
 *
 * `--host auto` stops there too: place.ts picks a host and calls this launch again with its name.
 * `--host <rex-host>` stops after the operands and this machine's live check: that host's eris runs the
 * order above, and this machine keeps a pointer (delegate.ts). `--host demeter` runs the whole order here,
 * with a cloud run (cloud.ts) in place of the spawn, and also keeps a pointer.
 *
 * Invariants:
 *  - any failure after the reserve releases it (`aborted`, the reason as its body) before the verb stops;
 *  - an unclaimed launch writes no tracker state: the In Progress move follows the claim;
 *  - a launch with `--max-loops` holds one of this machine's slots from before the claim until its session
 *    exists, or is refused with nothing claimed (capacity.ts);
 *  - a runtime flag is accepted only with the runtime that declares it;
 *  - the ledger and the receipt name the runtime the session runs on;
 *  - a cloud run gets nothing from this process's env and no `launchEnv`: it takes a prompt, never a credential;
 *  - a `--stack-on` PR that is not open in the `--cwd` repo is refused before the live check and the claim;
 *  - the receipt is `delegated <ISSUE>[ (yak <8>)] → loop <slug> · <session>[ · model <model>][ · stacked on #<n>][ · on <host>]`.
 */
import { type RexCoords } from "./claims";
import { type Run } from "./deps";
import { type Placement } from "./place";
import type { LoopRuntimeFlags } from "./runtime";
import { type StackOn } from "./stack";
export interface LaunchInput {
    readonly loop: string | undefined;
    readonly issue: string | undefined;
    readonly cwd: string | undefined;
    readonly model: string | undefined;
    readonly reportTo: string | undefined;
    readonly caller: string | undefined;
    readonly context: string | undefined;
    readonly force: boolean;
    readonly unclaimed: boolean;
    /** `--stack-on`: the open PR, in the `--cwd` repo, the loop branches from. */
    readonly stackOn?: string | undefined;
    /** `--runtime`: `claude` (the default) or a runtime the build supplies. */
    readonly runtime?: string | undefined;
    /** The runtime-declared launch flags, by name (`--pool`), as passed (absent: undefined). */
    readonly runtimeFlags?: LoopRuntimeFlags | undefined;
    /** `--host`: `local` (the default), the label of the Rex host the launch runs on, `demeter`, or `auto`. */
    readonly host?: string | undefined;
    /** `--budget-usd`: a cloud run's spend cap; refused anywhere else. */
    readonly budgetUsd?: string | undefined;
    /** `--max-loops`: refuse when the machine that would run the loop already runs this many. */
    readonly maxLoops?: string | undefined;
    /** `--allow-cloud-overflow`: `--host auto` may start a paid cloud run when no host has room. */
    readonly allowCloudOverflow?: boolean | undefined;
    /** `--caller-session`: the bus session the hand-back wakes, for a launch that does not run in the launcher's own env. */
    readonly callerSession?: string | undefined;
    /** `--multiplexer`: `auto` (default), `rex`, or `legacy`. */
    readonly multiplexer?: string | undefined;
    /** `--rex-session`: the Rex session label loop windows open in (`eris-loops` by default). */
    readonly rexSession?: string | undefined;
}
export interface Launched {
    readonly issue: string;
    readonly slug: string;
    readonly session: string;
    readonly runtime: string;
    /** The model the session runs ("" when the runtime names none). */
    readonly model: string;
    readonly claimId?: string;
    readonly yak?: string;
    readonly stackOn?: StackOn;
    readonly rex?: RexCoords;
    /** Where the loop runs, when it is not this machine: a Rex host, which `rex.server` then names too, or `demeter`. */
    readonly host?: string;
    /** What `--host auto` measured and chose. */
    readonly placement?: Placement;
}
/** `delegated <ISSUE>[ (yak <8>)] → loop <slug> · <session>[ · model <model>][ · stacked on #<n>][ · on <host>]`. */
export declare const launchReceipt: (r: Launched) => string;
export declare function launchLoop(run: Run, input: LaunchInput): Promise<Launched>;
