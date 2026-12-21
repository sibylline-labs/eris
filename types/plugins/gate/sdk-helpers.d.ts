/**
 * sdk-helpers.ts — programmatic entry points over the gate plugin's engines, exported lazily through
 * `eris/sdk` so a distribution's extra `gate` subcommands (`remediate`, `demote`, `monotone`,
 * `ladder`, ...) read and write receipts through the same store, retry, actor, link and policy-sha
 * path as public `eris gate` with zero duplicated gate code.
 */
import { type ListedReceipt } from "../../packages/gates-contract/src/index";
import type { VerbContext } from "../../src/cli/plugin";
import { type GateDeps } from "./gate";
import type { GateDefaults } from "./index";
import { readLadder } from "./ladder";
import { type Signoff } from "./monotone";
import { type Recorded, type RecordInput } from "./record";
import { type HumanSignoffHead } from "./unlock";
export type { HumanSignoffHead };
/** Input for programmatic `recordGateReceipt` (actor and receiptLink default from `GateDefaults`). */
export type GateRecordReceiptInput = Omit<RecordInput, "actor" | "actorInfo" | "receiptLink"> & {
    readonly actor?: string | undefined;
    readonly actorInfo?: RecordInput["actorInfo"];
};
/** Input for programmatic `judgeGateMonotone`. */
export interface GateMonotoneInput {
    readonly base: string;
    readonly headRev?: string | undefined;
    readonly registry: string;
    readonly registryExplicit?: boolean | undefined;
    readonly issue?: string | undefined;
    readonly out: (line: string) => void;
    readonly err: (line: string) => void;
}
/** Record one gate receipt programmatically using `defaults`'s pulled tree, actor resolver, and receipt link. */
export declare function recordGateReceipt(ctx: VerbContext, defaults: GateDefaults, input: GateRecordReceiptInput, deps?: GateDeps): Promise<Recorded>;
/** List an issue's gate receipts programmatically with the gate plugin's store auth, policy-sha and 429 retry. */
export declare function listGateReceipts(ctx: VerbContext, defaults: GateDefaults, issue: string, deps?: GateDeps): Promise<{
    readonly receipts: ReadonlyArray<ListedReceipt>;
    readonly invalid: number;
}>;
/** Read the latest passing human-granted receipt for `gate` on `issue` (for example `surface-widen`), bound to `head` (or checkout `HEAD` when omitted). */
export declare function gateHumanSignoff(ctx: VerbContext, defaults: GateDefaults, issue: string, gate: string, deps?: GateDeps, head?: HumanSignoffHead): Promise<Signoff>;
/** Run the monotone surface bar check against `input.base`, optionally verifying a head-bound `surface-widen` on `input.issue`. */
export declare function judgeGateMonotone(ctx: VerbContext, defaults: GateDefaults, input: GateMonotoneInput, deps?: GateDeps): Promise<void>;
/** Read and validate a door-class ladder YAML file, or null when the file does not exist (`GateFailure` on invalid). */
export { readLadder as readGateLadder };
