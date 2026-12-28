/**
 * gate.ts — `eris gate record | skip | check | ci` (plus any distribution subcommands): the command
 * line, read from `gateRows(defaults)`, handed to the engines (record.ts, check.ts, unlock.ts,
 * ci-verb.ts) over the gates client.
 *
 * Every failure below the command line is one thrown `GateFailure`, caught once here and written as its
 * slugged block, so the exit code is the failure's own (2 for a wrong command line, 3 for anything the
 * verb needs that is missing or does not hold). A missing required flag, or two flags that exclude
 * each other, is refused before anything is read, exit 1.
 *
 * Auth and host come from `eris login` (the org this directory acts as); no eris.yaml is needed. With
 * the org's policy pulled, `--doctrine` and `--profiles` default to its verified tree, its bundle sha
 * rides every receipt call, and a reply marking it stale prints one WARN naming `eris doctrine pull`.
 * An edited tree fails `doctrine-local-modified` before anything is sent.
 */
import { type GatesEndpoint, type RetryOpts } from "../../packages/gates-contract/src/index";
import { type VerbContext, type VerbHandler } from "../../src/cli/plugin";
import { type Git } from "./git";
import { type GateDefaults, type PulledTree, type ReceiptLink, type ResolvedGateActor } from "./index";
import { type WriteRun } from "./record";
/** What the network, the clock and the waits are in a test; the process's own when absent. */
export interface GateDeps {
    readonly home?: string;
    readonly cwd?: string;
    readonly fetch?: typeof globalThis.fetch;
    readonly now?: () => Date;
    /** How a wait is slept (a 429 retry, an `--expect` re-read). */
    readonly sleep?: (ms: number) => Promise<void>;
    readonly jitter?: () => number;
    /** The `--expect` re-read waits (default about 31 s across 8 reads). */
    readonly expectDelaysMs?: ReadonlyArray<number>;
}
/** Everything a sub-verb shares: the context, the pulled tree (or null), and how to reach the store. */
export interface Verb {
    readonly ctx: VerbContext;
    readonly deps: GateDeps;
    readonly cwd: string;
    readonly home: string;
    readonly g: Git;
    readonly now: Date;
    readonly pulled: PulledTree | null;
    readonly extraSecretRules: GateDefaults["extraSecretRules"];
    readonly endpoint: () => Promise<GatesEndpoint>;
    readonly retry: (delaysMs: ReadonlyArray<number>, maxWaitMs: number, onRetry?: (waitMs: number, attempt: number) => void) => RetryOpts;
}
/** Fallback waits (ms) across 3 retries when a 429 on a write carries no `Retry-After`; at most 15 s each. */
export declare const RECORD_RETRY_DELAYS_MS: ReadonlyArray<number>;
export declare const RECORD_RETRY_MAX_WAIT_MS = 15000;
/** Fallback waits (ms) across 5 retries of a receipt read: about 95 s; at most 60 s each. */
export declare const CHECK_RATE_LIMIT_DELAYS_MS: ReadonlyArray<number>;
export declare const CHECK_RATE_LIMIT_MAX_WAIT_MS = 60000;
/** What a sub-verb shares; `issue` is the one it names, which a build that scopes policy resolves the tree by. */
export declare function verbFor(ctx: VerbContext, defaults: GateDefaults, deps: GateDeps, issue?: string): Promise<Verb>;
/** The doctrine a verb reads: its `--doctrine`, else the pulled tree's. A flag naming the org's own policy means the resolved one. */
export declare function doctrineFileOf(pulled: PulledTree | null, flag: string | undefined, cwd: string): string | undefined;
export declare const writeRun: (v: Verb, g?: Git) => Promise<WriteRun>;
/**
 * Resolve actor through `defaults.resolveActor` when supplied, else public `resolveActor`.
 * Inside an active runtime session (`CLAUDE_CODE_SESSION_ID` or `OPENCODE_SESSION_ID`), refuses
 * ambiguous dual-session environments, refuses any `--actor` that differs from the runtime session,
 * canonicalises matching spellings to the live session identity, and verifies any custom
 * `defaults.resolveActor` still resolves to the active runtime session.
 */
export declare function resolveActorWith(defaults: GateDefaults, input: {
    readonly flag?: string | undefined;
    readonly g: Git;
    readonly cwd: string;
}): Promise<ResolvedGateActor>;
/** Optional INFO-line suffix and mismatch notification for a `ReceiptLink`. */
export declare function linkNote(link: ReceiptLink | null, res: {
    readonly linkUrl?: string | undefined;
    readonly linkMismatch?: true | undefined;
    readonly recordSha256?: string | undefined;
}): string;
/** The `eris gate` group: dispatch, then one place that renders a failure. */
export declare function gateHandler(defaults?: GateDefaults, deps?: GateDeps): VerbHandler;
