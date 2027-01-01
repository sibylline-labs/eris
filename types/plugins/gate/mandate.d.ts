/**
 * mandate.ts — local validation for `eris gate skip --mandate`, `eris gate record --mandate`,
 * `eris surface unlock --mandate`, and `ERIS_MANDATE`.
 *
 * Invariants:
 *  - This module never spends a mandate use and never calls a mandate service. The gates store
 *    spends one use atomically with the Receipt v3 stamp when `POST /v1/gates/receipts` carries
 *    `mandate_handle`.
 *  - This is the single file that reads `ERIS_MANDATE` and `flags["--mandate"]` (enforced by
 *    `mandate-handle-single-reader`).
 *  - It validates only what is known locally: handle shape (`mnd_<26-ULID>_<43-b64url>`),
 *    presenting session (`session:<id>`), and the act's canonical scope: `gate:skip`,
 *    `review:endorse`, `door:signoff`, `gate:lower_impact` or `surface:unlock`. The store reads
 *    the same act from the receipt, so a record that names no single act is refused before
 *    anything is sent.
 *  - The validated `MandateHandle` is immediately wrapped in `effect/Redacted` and unwrapped only in
 *    `packages/gates-contract/src/client.ts` (enforced by `mandate-handle-confined`). No refusal
 *    ever echoes the handle (enforced by `mandate-handle-unprinted`).
 */
import * as Redacted from "effect/Redacted";
import { DOOR_SIGNOFF_VERB, GATE_LOWER_IMPACT_VERB, type GateActor, type GateReviewFinding, type GateReviewReport, type GateUserImpact, type GateVerdict, type MandateHandle, SURFACE_UNLOCK_VERB } from "../../packages/gates-contract/src/index";
/** The gate whose passing human-signed receipt approves wider monotone rows. */
export declare const SURFACE_WIDEN = "surface-widen";
/** Whether Mandate or prose cutover is active for a receipt write or unlock fix hint (fail-closed on missing/malformed server Date). */
export type ProseCutoverState = {
    readonly active: false;
} | {
    readonly active: true;
    readonly reason: "mandate-active";
} | {
    readonly active: true;
    readonly reason: "server-time-missing";
    readonly cutoverAt: string;
} | {
    readonly active: true;
    readonly reason: "past-cutover";
    readonly cutoverAt: string;
};
/**
 * Evaluate whether prose-only `--authorized` grants are retired on this org.
 * Fails closed when `mandateActive` is true, when any known server/receipt/client timestamp is at
 * or after `proseCutoverAt`, or when `proseCutoverAt` is set without a valid HTTP `Date` header.
 */
export declare function proseCutoverState(input: {
    readonly mandateActive?: boolean | undefined;
    readonly proseCutoverAt?: string | undefined;
    readonly serverTime?: string | undefined;
    readonly receiptCreatedAt?: Iterable<string> | undefined;
    readonly now: Date;
}): ProseCutoverState;
/** Exact `eris mandate request` and `eris gate record --mandate` commands for a `door:signoff` cutover gate. */
export declare function doorSignoffMandateCommands(input: {
    readonly gate: string;
    readonly issue: string;
    readonly door?: string | undefined;
    readonly verdict?: "PASS" | "AMENDED" | undefined;
    readonly artifact?: string | undefined;
    readonly hardRule?: string | undefined;
    readonly reviewReport?: boolean | undefined;
}): {
    readonly scope: string;
    readonly requestCmd: string;
    readonly recordCmd: string;
};
/** Exact `eris mandate request` and `eris gate record --mandate` commands for a `gate:lower_impact` cutover lowering. */
export declare function lowerImpactMandateCommands(input: {
    readonly gate: string;
    readonly issue: string;
    readonly impact: GateUserImpact;
    readonly verdict?: "PASS" | "AMENDED" | undefined;
    readonly artifact?: string | undefined;
}): {
    readonly scope: string;
    readonly requestCmd: string;
    readonly recordCmd: string;
};
/** The authority verb `eris gate skip --mandate` presents. */
export declare const MANDATE_VERB = "gate:skip";
/** The authority verb `eris gate record --review-report --mandate` presents. */
export declare const MANDATE_RECORD_VERB = "review:endorse";
/** The authority verb `eris surface unlock --mandate` presents. */
export declare const MANDATE_SURFACE_UNLOCK_VERB = "surface:unlock";
/** The env var a session hands its handle in when it passes no `--mandate` (and no `--authorized`). */
export declare const MANDATE_ENV = "ERIS_MANDATE";
/** Canonical mandate scope for skipping `gate` on `issue`, or null when the target cannot form one. */
export declare function mandateScope(gate: string, issue: string): string | null;
export interface MandateSkipInput {
    readonly flags: {
        readonly "--mandate"?: string | undefined;
        readonly "--authorized"?: string | undefined;
    };
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly gate: string;
    readonly issue: string;
    readonly actor: string;
}
/**
 * Resolve and locally validate the mandate handle for `eris gate skip`, returning a redacted
 * `MandateHandle` when mandate mode applies or `undefined` otherwise.
 *
 * Precedence:
 *  - Explicit `--mandate` always enters mandate mode (even when empty, which fails closed with
 *    `mandate-handle-malformed`, and even beside `--authorized`, which becomes non-authoritative context).
 *  - `ERIS_MANDATE` enters mandate mode only when `--authorized` is absent and the env value is
 *    non-blank (an empty/whitespace `ERIS_MANDATE` is treated as unset).
 */
export declare function resolveMandateSkip(input: MandateSkipInput): Redacted.Redacted<MandateHandle> | undefined;
/** A human acceptance a passing record makes, and the verb a mandate covers it with. */
export type AcceptanceVerb = typeof DOOR_SIGNOFF_VERB | typeof GATE_LOWER_IMPACT_VERB;
/** Every non-skip, non-`review:endorse` mandate verb a receipt write can stamp. */
export type ReceiptMandateVerb = AcceptanceVerb | typeof SURFACE_UNLOCK_VERB;
export interface MandateRecordInput {
    readonly flags: {
        readonly "--mandate"?: string | undefined;
        readonly "--authorized"?: string | undefined;
    };
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly gate: string;
    /** The `--evidence` lines, which name the door a sign-off covers. */
    readonly evidence: ReadonlyArray<string>;
    readonly impact?: GateUserImpact | undefined;
    readonly issue: string;
    readonly actor: string;
    readonly actorInfo?: GateActor | undefined;
    readonly verdict?: GateVerdict | undefined;
    readonly hasReports: boolean;
    /** Lazily reads and parses the `--review-report` files once, only when mandate resolution needs them. */
    readonly readReports: () => ReadonlyArray<GateReviewReport>;
}
export type MandateRecordResolution = {
    readonly mode: "acceptance";
    readonly mandate: Redacted.Redacted<MandateHandle>;
    readonly verb: AcceptanceVerb;
    readonly scope: string;
} | {
    readonly mode: "explicit";
    readonly mandate: Redacted.Redacted<MandateHandle>;
    readonly finding: GateReviewFinding;
    readonly findingId: string;
    readonly scope: string;
} | {
    readonly mode: "env";
    /** Deferred handle+session validator, invoked only after `recordGate` confirms the refutation is not already endorsed. */
    readonly resolveMandate: () => Redacted.Redacted<MandateHandle>;
    readonly finding: GateReviewFinding;
    readonly findingId: string;
    readonly scope: string;
};
export declare function resolveMandateRecord(input: MandateRecordInput): MandateRecordResolution | undefined;
export interface MandateSurfaceUnlockInput {
    readonly flags: {
        readonly "--mandate"?: string | undefined;
        readonly "--authorized"?: string | undefined;
    };
    readonly surface: string;
    readonly actor: string;
    /** Lazily resolves the surface's ledger from the registry, only when `--mandate` is presented. */
    readonly resolveLedger: () => string;
}
/** Locally verify the presenting session and canonical `surface:unlock` scope for `(surface, ledger)`. */
export declare function assertMandateSurfaceUnlockTarget(actor: string, surface: string, ledger: string): void;
/**
 * Resolve and locally validate an explicit `--mandate` handle for `eris surface unlock`, returning
 * a redacted `MandateHandle` when mandate mode applies or `undefined` otherwise.
 *
 * Precedence:
 *  - Explicit `--mandate` always enters mandate mode (validating handle shape, session actor,
 *    and surface-name syntax before reading the registry or making any request; `--authorized`
 *    beside it is context only).
 *  - Ambient `ERIS_MANDATE` is never read: `surface:unlock` requires a direct human passkey root,
 *    never a session's delegated child mandate.
 */
export declare function resolveMandateSurfaceUnlock(input: MandateSurfaceUnlockInput): Redacted.Redacted<MandateHandle> | undefined;
