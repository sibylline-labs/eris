/**
 * ci.ts — the pure core of `eris gate ci`: one required check driven by the org's hosted policy and
 * settings, never by a local doctrine file.
 *
 *   - `PullRequestEvent`: the fields of GitHub's `pull_request` event the check reads, decoded
 *     strictly (extra keys allowed), so a malformed event fails closed (`gate-ci-event-invalid`).
 *   - `issueKeyFrom`: the PR's issue key, from the head ref first, then the title.
 *   - `decideCi`: the route. A key runs the ticketed legs (profile when `check_profile_in_ci: on`,
 *     monotone, unlock); no key and an allowlisted author, or `untracked_prs: warn|allow`, runs
 *     the surfaces and monotone legs (no registered surface may change untracked, and no
 *     monotone-governed file — registry, vocabularies, review skills, or ratchets — may widen);
 *     no key under `block` fails `gate-issue-missing`.
 *   - `postureFromBundle`: the hosted bundle's doctrine, read as `readDoctrine` reads a file.
 *   - `getOnlyFetch`: the fetch the verb's one gateway endpoint is built on; a non-GET is refused
 *     before the network and reported to the caller, so the verb cannot write whatever the client exposes.
 */
import * as Schema from "effect/Schema";
import { type DoctrineRead, type GateDoctrinePolicy, type GateProfile, type GateReceipt, type GatesCiSettings, type GatesOrgBundle } from "../../packages/gates-contract/src/index";
import { SCOPE_GATE } from "./slice";
export { SCOPE_GATE };
/** The `pull_request` event fields `gate ci` reads; every other key is allowed and ignored. */
export declare const PullRequestEvent: Schema.Struct<{
    readonly pull_request: Schema.Struct<{
        readonly number: Schema.optionalKey<Schema.Number>;
        readonly title: Schema.String;
        readonly head: Schema.Struct<{
            readonly ref: Schema.String;
            readonly sha: Schema.String;
        }>;
        readonly base: Schema.Struct<{
            readonly sha: Schema.String;
            readonly repo: Schema.optionalKey<Schema.Struct<{
                readonly full_name: Schema.String;
            }>>;
        }>;
        readonly user: Schema.Struct<{
            readonly login: Schema.String;
        }>;
        readonly labels: Schema.optionalKey<Schema.$Array<Schema.Struct<{
            readonly name: Schema.String;
        }>>>;
    }>;
}>;
export type PullRequestEvent = typeof PullRequestEvent.Type;
/** Stop with `gate-ci-event-invalid` naming `what`. */
export declare function eventInvalid(what: string): never;
/** The event file's text, decoded, or `gate-ci-event-invalid` naming why. */
export declare function decodeEvent(where: string, text: string): PullRequestEvent;
/** Where a PR's issue key came from. */
export type KeySource = "ref" | "title" | "none";
/** The issue key and where it was read: the head ref's `<team>-<n>` segment first, then the title. */
export declare function issueKeyFrom(ref: string, title: string): {
    readonly key: string | null;
    readonly from: KeySource;
};
export type Leg = "profile" | "monotone" | "unlock" | "surfaces";
/** The route a PR takes: the ticketed legs, the untracked surfaces + monotone legs (with an optional WARN line), or a refusal. */
export type CiRoute = {
    readonly kind: "ticketed";
    readonly key: string;
    readonly legs: readonly Leg[];
} | {
    readonly kind: "untracked";
    readonly warn: string | null;
    readonly why: "bot" | "warn" | "allow";
    readonly legs: readonly Leg[];
} | {
    readonly kind: "missing";
};
export declare function decideCi(input: {
    readonly key: string | null;
    readonly author: string;
    readonly ci: GatesCiSettings;
}): CiRoute;
export declare function issueMissing(ref: string, title: string): never;
export interface UntrackedDoorHits {
    readonly reached?: readonly {
        readonly surface: string;
        readonly door: string;
    }[] | undefined;
    readonly changed?: readonly string[] | undefined;
}
export declare function untrackedSurface(author: string, hits: readonly string[], doors?: UntrackedDoorHits): never;
/** The hosted bundle's doctrine, read exactly as a pulled `doctrine.md` is. */
export declare function postureFromBundle(bundle: GatesOrgBundle): DoctrineRead;
/** The `understand-scope` escalation trigger that marks a change as a one-way door. */
export declare const ONE_WAY_DOOR_TRIGGER: "one-way-door";
/**
 * Parse held `trigger:` / `triggers:` declarations from evidence lines, including Markdown
 * blockquotes/bullets/numbered/quoted/parenthesized lines, multi-trigger lists, and inline
 * `trigger:` annotations on structured `key: value` lines (scanning every occurrence on a line).
 * Returns lowercased kebab-case trigger tokens; `trigger: none ...` / `trigger: no ...` yields none.
 */
export declare function parseTriggerLines(lines: ReadonlyArray<string>): string[];
/** Parse `profile: <name>` declarations from already-cleaned evidence lines (first kebab-case token, lowercased, stripping surrounding Markdown emphasis). */
export declare function parseProfileLines(lines: ReadonlyArray<string>): string[];
/** Verified inline text evidence on a non-SKIPPED `understand-scope` receipt; fails closed (`gate-check-failed`) if any text item does not match its recorded sha256 digest. */
export declare function verifiedScopeTexts(r: GateReceipt, issue: string): string[];
/**
 * Whether `candidate` is strictly stricter than `base`:
 * - when both are built-in routing work profiles (`ROUTING_PROFILES`: `spine` < `deep`), by rank;
 * - otherwise, when both exist in `profiles`, when `candidate` requires every gate `base` requires
 *   at an effective mode (including `policy.profile_gates`) at least as strict as `base`'s, forbids
 *   every gate `base` forbids, and strictly adds at least one required/forbidden gate or stricter
 *   effective gate mode.
 * Close profiles (e.g. `terminus`), custom profiles that lower a `profile_gates` raise on `base`,
 * and unknown custom names therefore never replace a work profile.
 */
export declare function profileStrictlyHigher(candidate: string, base: string, profiles: Readonly<Record<string, GateProfile>>, policy?: GateDoctrinePolicy | null | undefined): boolean;
export interface CiProfileInput {
    readonly issue: string;
    readonly policy: GateDoctrinePolicy | null | undefined;
    readonly profiles: Readonly<Record<string, GateProfile>>;
    /** Issue receipts ordered oldest-first by server `created_at` (tie-broken by listing order). */
    readonly receipts: ReadonlyArray<GateReceipt>;
    readonly receiptAt?: ReadonlyMap<GateReceipt, string> | undefined;
    /** Optional verified artifact bytes per `understand-scope` receipt, read only when its inline text evidence carries no `profile:` line (`null` records an unverifiable artifact and fails closed). */
    readonly artifactBytes?: ReadonlyMap<GateReceipt, Uint8Array | null> | undefined;
    readonly proseCutoverAt?: string | undefined;
    readonly requireMandate?: boolean | undefined;
}
export interface ResolvedCiProfile {
    readonly name: string;
    readonly source: "default" | "understand-scope" | "escalate-on";
    /** Every contributing profile (`profile_default`, accepted `understand-scope` escalations, and `"deep"` when `escalate_on` fires), so `profile_gates` raises join monotonically. */
    readonly profiles: readonly string[];
    /** Monotonic union of required gates across `profiles` (empty when `missing` is set). */
    readonly require: readonly string[];
    /** Monotonic union of forbidden gates across `profiles` (empty when `missing` is set). */
    readonly forbid: readonly string[];
    /** First contributing profile absent from `input.profiles`, when the org bundle omits a required default or escalated profile (caller fails closed with `gate-profile-unknown`). */
    readonly missing?: {
        readonly name: string;
        readonly source: "default" | "understand-scope" | "escalate-on";
    } | undefined;
}
/**
 * Resolve the effective work profile and monotonic gate set for `eris gate ci`'s `profile` leg:
 * starts from the active posture's `profile_default` (default `spine`), joins any stricter profile
 * recorded on a non-SKIPPED `understand-scope` receipt for `issue` (failing closed on tampered inline
 * text digests or unverifiable artifact bytes), and unconditionally joins `deep` when the issue's
 * effective `user_impact` (folded across all classed receipts on `issue`) matches `policy.escalate_on`
 * (failing closed if `deep` is absent from `profiles`).
 */
export declare function resolveCiProfile(input: CiProfileInput): ResolvedCiProfile;
/** A request the GET-only fetch refused: its method and its URL without the query. */
export interface WriteRefusal {
    readonly method: string;
    readonly url: string;
}
/** The `gate-ci-write-refused` block for `r`. */
export declare const writeRefused: (r: WriteRefusal) => import("../../packages/gates-contract/src/index").ContractFailure;
/**
 * `inner` (default the global fetch) for GET only: any other method is told to `onRefuse` and rejected
 * without calling `inner`. The gates client reads any rejection as unreachable, so the caller keeps
 * what `onRefuse` was told and stops with `gate-ci-write-refused` itself.
 */
export declare function getOnlyFetch(inner: typeof globalThis.fetch | undefined, onRefuse: (method: string, url: string) => void): typeof globalThis.fetch;
