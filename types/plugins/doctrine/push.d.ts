/**
 * push.ts — `eris doctrine push`: save the org's locally edited policy tree as its hosted policy over the
 * gates client (docs/dev/GATES-CLIENT.md), then swap in the saved bundle as a verified tree.
 *
 * Invariants:
 *  - The live policy is read first, and a push is refused (`doctrine-push-stale`) unless its `bundle_sha` is
 *    the tree manifest's: the edits were made on that base, so saving them over a newer save would revert it.
 *  - A tree whose files decode to the base bundle saves nothing: the live policy is re-materialized.
 *  - An edited tree holding a secret the outbound scan matches is refused before the save and before any
 *    approval request: the gateway keeps every saved version.
 *  - The save is sent once. On any refusal the tree is left exactly as the operator left it.
 *  - `ERIS_GATES_APPROVAL`, when set, is shape-checked before any request and rides only as the PUT body's
 *    `mandate_handle`: it is a bearer capability, so no output, failure or log line carries it.
 */
import { type ContractFailure, type MandateHandle, type Outcome } from "../../packages/gates-contract/src/index";
import { type VerbContext } from "../../src/cli/plugin";
import { type ApprovalFailure } from "./approval";
import { type PullDeps } from "./pull";
export type DoctrinePushOutcome<A> = {
    readonly ok: true;
    readonly value: A;
} | {
    readonly ok: false;
    readonly failure: ContractFailure | ApprovalFailure;
};
export declare const PUSH_USAGE = "Usage: eris doctrine push [--no-wait] [--no-open] [--output json]\n\nSave the org's policy as you edited it under ~/.eris/doctrine/<orgId>/\n(doctrine.md, profiles.yaml, overrides.yaml, mandated.yaml, loops/<slug>.md; manifest.json\nis read for the base only) with PUT /v1/gates/policy on the 'eris login' bearer of an org\nadmin, then replace the tree with the saved bundle, verified (so 'eris doctrine\ncheck' passes). The saved files are re-rendered from the bundle, so YAML\ncomments and layout are normalized. An unedited tree saves nothing.\n\nWhen the org has a Mandate, a save that loosens its policy needs a passkey\napproval. Unless ERIS_GATES_APPROVAL is set or --no-wait is passed, eris opens\na one-use approval request, prints the sign URL to stderr (opening a browser on\na TTY unless --no-open), waits for the passkey signature, and resends the save\nonce with the claimed handle held in memory only. You can also get a handle at\nhttps://dash.sibylline.group/gates/approve and rerun with ERIS_GATES_APPROVAL=<handle> eris doctrine\npush (it covers one save, is spent only on a save that needs it, and is never\nprinted).\n\nFlags:\n  --no-wait   Do not open or wait for a passkey approval request on a widening refusal\n  --no-open   Print the passkey approval link without opening a browser\n\nRefused, with the tree left as it is, when the live policy moved since your\npull (doctrine-push-stale), when the tree holds a file a bundle does not carry\nor does not decode (doctrine-push-invalid), when an edited file holds a\nsecret (gate-secret-detected, exit 2), when the save needs an approval or\nthe one sent was refused (doctrine-push-needs-approval), when an approval wait\ntimes out (mandate-request-timeout, exit 124), or when the bearer is\nnot an org admin's (doctrine-push-refused). Prints\n'<orgId>\\t<bundle_sha>\\t<version|unchanged>', then on stderr 'INFO changed: ...'\nand, for a widening, 'INFO widened (<auth_mode>): ...'; JSON:\n{ org, bundle_sha, version, saved_at, dir, pushed, widened, reasons, auth_mode, changed }.\n";
/** What a push did: the org, the bundle now live, the version it made (null when nothing was saved), the tree swapped in, and how the save was judged. */
export interface Pushed {
    readonly org: string;
    readonly bundle_sha: string;
    readonly version: number | null;
    readonly saved_at: string | null;
    readonly dir: string;
    readonly pushed: boolean;
    /** Whether the save loosened the policy; null when nothing was saved or the gateway did not say. */
    readonly widened: boolean | null;
    readonly reasons: readonly string[];
    /** What authorised the save; null when nothing was saved or the gateway did not say. */
    readonly auth_mode: string | null;
    /** The parts of the base the save changed; empty when nothing was saved. */
    readonly changed: readonly string[];
}
/** `ERIS_GATES_APPROVAL` as a handle; undefined when unset or blank; the refusal when it is not handle-shaped. */
export declare function approvalFrom(env: Readonly<Record<string, string | undefined>>, target?: "policy" | "settings"): Outcome<MandateHandle | undefined>;
/** Push the tree of the org this directory acts as: the live bundle it now holds, or the failure. */
export declare function pushOrg(ctx: VerbContext, deps?: PullDeps): Promise<DoctrinePushOutcome<Pushed>>;
/** `eris doctrine push`. */
export declare function runPush(args: string[], ctx: VerbContext, deps?: PullDeps): Promise<number>;
