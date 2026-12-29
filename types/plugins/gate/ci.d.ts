/**
 * ci.ts — the pure core of `eris gate ci`: one required check driven by the org's hosted policy and
 * settings, never by a local doctrine file.
 *
 *   - `PullRequestEvent`: the fields of GitHub's `pull_request` event the check reads, decoded
 *     strictly (extra keys allowed), so a malformed event fails closed (`gate-ci-event-invalid`).
 *   - `issueKeyFrom`: the PR's issue key, from the head ref first, then the title, then the body.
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
import { type DoctrineRead, type GatesCiSettings, type GatesOrgBundle } from "../../packages/gates-contract/src/index";
/** The `pull_request` event fields `gate ci` reads; every other key is allowed and ignored. */
export declare const PullRequestEvent: Schema.Struct<{
    readonly pull_request: Schema.Struct<{
        readonly number: Schema.optionalKey<Schema.Number>;
        readonly title: Schema.String;
        readonly body: Schema.optionalKey<Schema.NullOr<Schema.String>>;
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
    }>;
}>;
export type PullRequestEvent = typeof PullRequestEvent.Type;
/** Stop with `gate-ci-event-invalid` naming `what`. */
export declare function eventInvalid(what: string): never;
/** The event file's text, decoded, or `gate-ci-event-invalid` naming why. */
export declare function decodeEvent(where: string, text: string): PullRequestEvent;
/** Where a PR's issue key came from. */
export type KeySource = "ref" | "title" | "body" | "none";
/** The issue key and where it was read: the head ref's `<team>-<n>` segment (any case, ended by `-`, `/` or the end) first, then the title, then a `Part of|Closes|Fixes|Related to <KEY>` line of the body. */
export declare function issueKeyFrom(ref: string, title: string, body?: string | null): {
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
