/**
 * client.ts — the client every eris verb that reaches the hosted gates API goes through
 * (docs/dev/GATES-CLIENT.md). It takes the `eris login` url and bearer the caller resolved, sends one
 * request per call, and hands back a decoded reply or a slugged `ContractFailure`. It never reads a
 * file or the environment, prints, or exits.
 *
 * Invariants:
 *   - The bearer goes only to `https:`, or `http:` on localhost, 127.0.0.1 or [::1]: `gatesEndpoint`
 *     refuses any other URL (`login-url-refused`) before an endpoint, and so a request, exists.
 *   - One attempt per request, with a deadline over the whole exchange and a cap on the reply; no
 *     retry hides a failure from the caller.
 *   - A reply body is `unknown` until its Schema decodes it. A body that does not decode, a reply
 *     over the cap, or a status the route does not answer with is `gate-contract-mismatch`.
 *   - A policy bundle is trusted only when `computeGatesBundleSha` over the decoded values equals the
 *     `bundle_sha` the server named.
 *   - No failure carries the bearer.
 */
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { GatesBundleSha, type GatesOrgBundle, GatesResolveReply, GatesSettings } from "./bundle";
import { type LinearClaim, TRANSITION_STATE_TYPES } from "./linear";
import { type ContractFailure, type Outcome } from "./failure";
import { GATES_ASSET_HOST } from "./receipt";
export { GATES_ASSET_HOST };
export declare const POLICY_PATH = "/v1/gates/policy";
export declare const SETTINGS_PATH = "/v1/gates/settings";
/** The policy that governs one issue and repo: `?issue=&repo=`. */
export declare const POLICY_RESOLVE_PATH = "/v1/gates/policy/resolve";
export declare const RECEIPTS_PATH = "/v1/gates/receipts";
export declare const DOCTRINE_COMMENTS_PATH = "/v1/gates/doctrine-comments";
export declare const ASSETS_PATH = "/v1/gates/assets";
export declare const ARTIFACTS_PATH = "/v1/gates/artifacts";
export declare const ASKS_PATH = "/v1/asks";
/** The contract version each receipt-route reply carries: receipts v1, assets v1.1, artifacts v1.2. */
export declare const GATES_RECEIPTS_CONTRACT_VERSION = "gates-contract/v1";
export declare const GATES_ASSETS_CONTRACT_VERSION = "gates-contract/v1.1";
export declare const GATES_ARTIFACTS_CONTRACT_VERSION = "gates-contract/v1.2";
/** The request header naming the bundle this machine pulled, and the reply headers that judge it. */
export declare const X_ERIS_POLICY_SHA = "x-eris-policy-sha";
export declare const X_GATES_POLICY_SHA = "x-gates-policy-sha";
export declare const X_GATES_POLICY_STALE = "x-gates-policy-stale";
/** Where the gates API is and the bearer it takes; made only by `gatesEndpoint`. */
export interface GatesEndpoint {
    readonly base: string;
    readonly token: string;
    readonly fetch: typeof globalThis.fetch;
    readonly timeoutMs: number;
    /** Sent as `x-eris-policy-sha` on the receipt routes; absent for an org not yet pulled. */
    readonly policySha?: string | undefined;
    readonly onStale?: ((liveSha: string | null) => void) | undefined;
    /** Whether `onStale` has fired: it fires once per endpoint, however many receipt calls run. */
    readonly stale: {
        told: boolean;
    };
}
export interface GatesEndpointOptions {
    /** The fetch every request goes through (a test's loopback server); the global fetch when absent. */
    readonly fetch?: typeof globalThis.fetch;
    readonly timeoutMs?: number;
    /** The pulled bundle's sha, sent as `x-eris-policy-sha` on the receipt routes. */
    readonly policySha?: string | undefined;
    /** Told once when a receipt reply carries `x-gates-policy-stale: soft|hard`, with the live sha when the reply names one. */
    readonly onStale?: ((liveSha: string | null) => void) | undefined;
}
/** The `docs/ERRORS.md` slugs the client returns (`tests/errors-doc.test.ts`). */
export type GatesClientSlug = "login-url-refused" | "eris-login-required" | "gate-store-forbidden" | "gate-store-unreachable" | "gate-contract-mismatch" | "doctrine-out-of-date" | "doctrine-push-refused" | "doctrine-push-needs-approval" | "doctrine-push-stale" | "doctrine-push-invalid" | "linear-issue-not-found" | "linear-issue-claimed" | "linear-state-not-found" | "linear-rate-limited" | "yak-unresolved" | "asks-store-forbidden" | "asks-store-unreachable" | "asks-contract-mismatch" | "asks-rate-limited" | "mandate-agent-root" | "mandate-widened" | "mandate-out-of-path" | "mandate-expired" | "mandate-not-covered" | "mandate-exhausted" | "mandate-unknown-mandate" | "mandate-revoked" | "mandate-org-mismatch" | "mandate-session-required" | "mandate-act-unsupported" | "mandate-handle-in-receipt" | "mandate-client-supplied" | "mandate-unavailable" | "gate-skip-prose-retired";
/** The endpoint for `url` and `token`, or `login-url-refused` when the URL would carry the bearer in cleartext or carries userinfo, query, fragment, or control characters. */
export declare function gatesEndpoint(url: string, token: string, opts?: GatesEndpointOptions): Outcome<GatesEndpoint>;
/** The policy `scopes` may govern could not be resolved, so no policy is read: never the org default. */
export declare const scopeUnresolved: (scopes: readonly string[], why: string, fix: string, exit?: ContractFailure["exit"]) => ContractFailure;
/** The org's policy bundle and settings, as one sha-verified pair. */
export interface PulledPolicy {
    readonly bundle: GatesOrgBundle;
    readonly settings: GatesSettings;
    readonly bundle_sha: GatesBundleSha;
}
/**
 * The org's policy bundle and settings (`GET /v1/gates/policy` and `/settings`). The two reads are one
 * bundle only when both name the same `bundle_sha`: a save landing between them is read once more,
 * then refused (`gate-store-unreachable`). The pair's recomputed sha must equal the server's
 * (`gate-contract-mismatch`), so a bundle is never trusted on the server's word.
 */
export declare function fetchOrgPolicy(ep: GatesEndpoint): Promise<Outcome<PulledPolicy>>;
/** Where work runs: the issue or Linear project it is for, and the checkout's `owner/name`. */
export interface GatesWorkplace {
    readonly issue?: string | undefined;
    /** The Linear project's UUID. */
    readonly project?: string | undefined;
    readonly repo?: string | undefined;
}
/**
 * The parts of `bundle` that may govern work at `at` in place of the org default: `mandated`, then
 * override keys. An issue's project and teams are Linear's to say, so with an issue named every
 * `linear:` key may; any `srn:` (or unrecognized) scope key cannot be resolved locally and always
 * governs so 404 fallback fails closed. Empty: the org default governs.
 */
export declare function governingScopes(bundle: GatesOrgBundle, at: GatesWorkplace): string[];
/** The policy that governs one change, and how the server chose it (null: a server that resolves no scopes). */
export interface ResolvedPolicy extends PulledPolicy {
    readonly resolution: GatesResolveReply["resolution"] | null;
}
/**
 * The policy for `issue` in `repo` (`GET /v1/gates/policy/resolve`) and the org's settings, as one version:
 * the server applies the winning scope's override and the org's floor, so this client needs neither's rules.
 * `bundle_sha` names the whole org policy, which a resolved bundle does not hash to; the bundle is decoded
 * strictly instead, so a key this client cannot enforce is refused, never dropped.
 *
 * A server without the route answers 404 `not_found` and is read through `fetchOrgPolicy`: the org default
 * when nothing scoped may govern `at`, else `doctrine-scope-unresolved` naming what may.
 */
export declare function fetchResolvedPolicy(ep: GatesEndpoint, at: {
    readonly issue?: string | undefined;
    readonly repo?: string | undefined;
}): Promise<Outcome<ResolvedPolicy>>;
/** The version a policy save made, how the gateway judged it, and the parts of the base it changed. */
export interface SavedPolicy {
    readonly version: number;
    readonly bundle_sha: GatesBundleSha;
    readonly saved_at: string;
    /** Whether the save loosened the policy; null when the gateway did not say. */
    readonly widened: boolean | null;
    /** Why the gateway judged the save a widening, one phrase each. */
    readonly reasons: readonly string[];
    /** What authorised the save (`cli`, `portal_admin`, `mandate_passkey`, `seed`); null when the gateway did not say. */
    readonly auth_mode: string | null;
    /** `bundleChanges(base, bundle)`: the parts of the base the save changed. */
    readonly changed: readonly string[];
}
declare const MandateHandleBrand: unique symbol;
/** A passkey approval handle, `mnd_<orgUlid>_<43 base64url>`: a bearer capability, never printed or logged. */
export type MandateHandle = string & {
    readonly [MandateHandleBrand]: true;
};
/** `raw` as a `MandateHandle` when it has the handle's shape, else null. Never echoes `raw`. */
export declare function parseMandateHandle(raw: string): MandateHandle | null;
/** The dash page that mints a policy-save approval. */
export declare const GATES_APPROVE_URL = "https://dash.sibylline.group/gates/approve";
/** A passkey approval handle, plain (`MandateHandle`) or `Redacted`, unwrapped only inside this client. */
export type ApprovalMandateHandle = MandateHandle | Redacted.Redacted<MandateHandle> | Redacted.Redacted<string>;
/** What a policy save sends beside the bundle: the base it was edited on, and an approval when the operator has one. */
export interface PolicySave {
    /** The live bundle the edits were made on; `changed` is taken against it. */
    readonly base: GatesOrgBundle;
    /** Sent as the body's `mandate_handle`; the gateway spends it only on a save it would otherwise refuse as a widening. */
    readonly mandateHandle?: ApprovalMandateHandle | undefined;
}
/**
 * Save `bundle` as the org's policy (`PUT /v1/gates/policy`, `{ bundle, mandate_handle? }`). Sent once and
 * never retried: a retry is the caller's decision, after it reads the live policy again.
 */
export declare function putOrgPolicy(ep: GatesEndpoint, bundle: GatesOrgBundle, save: PolicySave): Promise<Outcome<SavedPolicy>>;
export declare const POLICY_HISTORY_PATH = "/v1/gates/policy/history";
/** One stored policy version: who saved it (`auth_mode`), whether it loosened the policy, and the settings it held. */
export interface PolicyVersion {
    readonly version: number;
    readonly bundle_sha: GatesBundleSha;
    readonly saved_at: string;
    readonly widened: boolean | null;
    readonly reasons: readonly string[];
    readonly auth_mode: string | null;
    readonly settings: GatesSettings;
}
/** Every stored policy version, oldest first (`GET /v1/gates/policy/history`). */
export declare function fetchPolicyHistory(ep: GatesEndpoint): Promise<Outcome<readonly PolicyVersion[]>>;
export declare const GATES_USAGE_PATH = "/v1/gates/usage";
export declare const GATES_RETENTION_PATH = "/v1/gates/retention";
export declare const GATES_ARCHIVE_PATH = "/v1/gates/archive";
export declare const GATES_RECENT_RECEIPTS_PATH = "/v1/gates/receipts/recent";
export declare const GATES_ATTESTATIONS_PATH = "/v1/gates/attestations";
export declare const GATES_RECORDS_PATH = "/v1/gates/records";
export declare const GATES_DOCTRINE_PATH = "/v1/gates/doctrine";
export declare const GATES_REVIEWS_PATH = "/v1/gates/reviews";
export declare const LINEAR_TEAMS_PATH = "/v1/linear/teams";
export declare const LINEAR_PROJECTS_PATH = "/v1/linear/projects";
/** The forensic retention windows, in the order the gateway lists them. */
export declare const FORENSIC_RETENTION: readonly ["off", "1y", "3y", "7y"];
export type ForensicRetention = (typeof FORENSIC_RETENTION)[number];
declare const RetentionReply: Schema.Struct<{
    readonly window: Schema.Literals<readonly ["off", "1y", "3y", "7y"]>;
    readonly updated_at: Schema.NullOr<Schema.String>;
}>;
declare const UsageReply: Schema.Struct<{
    readonly period: Schema.Unknown;
    readonly calls: Schema.Number;
    readonly included_calls: Schema.Number;
    readonly seats: Schema.Number;
    readonly spend_cap_calls: Schema.NullOr<Schema.Number>;
}>;
/** The org's forensic retention window, and when it was last set (null while it never was). */
export type GatesRetention = typeof RetentionReply.Type;
/** The org's Gates calls this month against what its seats include and its cap. */
export type GatesUsage = typeof UsageReply.Type;
/**
 * One GET of an org-level Gates or tracker route whose body the verbs pass through: a JSON object, else
 * `gate-contract-mismatch`. `refusals` names a gateway answer a verb explains better than the generic
 * refusal, keyed `<status> <code>`.
 */
export declare function readGatesObject(ep: GatesEndpoint, path: string, what: string, refusals?: Readonly<Record<string, ContractFailure>>): Promise<Outcome<Readonly<Record<string, unknown>>>>;
/** `GET /v1/gates/retention`. */
export declare function fetchGatesRetention(ep: GatesEndpoint): Promise<Outcome<GatesRetention>>;
/** `GET /v1/gates/usage`. */
export declare function fetchGatesUsage(ep: GatesEndpoint): Promise<Outcome<GatesUsage>>;
/** `PUT /v1/gates/retention` (`{ window }`), sent once and never retried; the gateway answers only an org admin. */
export declare function putGatesRetention(ep: GatesEndpoint, window: ForensicRetention): Promise<Outcome<GatesRetention>>;
/** What a settings save sends beside the settings: the version it was edited on, and an approval when the operator has one. */
export interface SettingsSave {
    /** The stored version the edit was made on; the gateway refuses the save (409) when a newer one exists. */
    readonly expectedVersion: number;
    readonly mandateHandle?: ApprovalMandateHandle | undefined;
}
/** The version a settings save made, and how the gateway judged it. */
export interface SavedSettings {
    readonly version: number;
    readonly bundle_sha: GatesBundleSha;
    readonly saved_at: string;
    readonly widened: boolean | null;
    readonly reasons: readonly string[];
    readonly auth_mode: string | null;
}
/**
 * Save `settings` as the org's settings (`PUT /v1/gates/settings`, `{ settings, expected_version, mandate_handle? }`).
 * Sent once and never retried.
 */
export declare function putOrgSettings(ep: GatesEndpoint, settings: GatesSettings, save: SettingsSave): Promise<Outcome<SavedSettings>>;
/** A gzip+base64 copy of a posture section, as the doctrine-comment route stores it. */
export interface PostureSnapshot {
    readonly sha256: string;
    readonly encoding: "gzip+base64";
    readonly content: string;
    readonly bytes: number;
}
/** What `postDoctrineComment` sends: a new comment, or an update of `replaceCommentId` in place. */
export interface DoctrineCommentWrite {
    readonly issue: string;
    readonly commentId: string;
    readonly replaceCommentId?: string | undefined;
    readonly body: string;
    readonly fromSnapshot: PostureSnapshot;
    readonly toSnapshot: PostureSnapshot;
}
export interface DoctrineCommentWritten {
    readonly id: string;
    readonly issue: string;
    readonly body: string;
    readonly createdAt: string;
    readonly coalesced: boolean;
}
/** The open issues among `candidates`, else every open issue holding a gate receipt (`GET /v1/gates/doctrine-comments`). */
export declare function listOpenIssues(ep: GatesEndpoint, candidates?: ReadonlyArray<string>): Promise<Outcome<ReadonlyArray<string>>>;
/** Post one doctrine-change comment, or coalesce into `replaceCommentId` (`POST /v1/gates/doctrine-comments`). One attempt: a retry reuses the same comment id. */
export declare function postDoctrineComment(ep: GatesEndpoint, write: DoctrineCommentWrite): Promise<Outcome<DoctrineCommentWritten>>;
/** One stored record on an issue: the comment it was published as, when, its marker version, and its payload undecoded. */
export interface ListedReceipt {
    readonly id: string;
    /** The server's timestamp: the only clock receipts are ordered by. */
    readonly createdAt: string;
    readonly version: "v1" | "v2";
    readonly payload: unknown;
}
export interface ReceiptListingRead {
    readonly receipts: ReadonlyArray<ListedReceipt>;
    /** Records the store itself could not read as a marker. */
    readonly invalid: number;
    /** Whether the org has Mandate active, when reported by the gateway. */
    readonly mandateActive?: boolean | undefined;
    /** The org's cutover off prose skip authority (ISO UTC), when the gateway names one: an unstamped skip created at or after it grants nothing. */
    readonly proseCutoverAt?: string | undefined;
    /** Server UTC time parsed from the HTTP `Date` response header (ISO-8601 UTC), `""` when present but malformed, or omitted when no `Date` header was sent. */
    readonly serverTime?: string | undefined;
}
/** Every receipt record on `issue` (`GET /v1/gates/receipts?issue=`), payloads undecoded: `decodePayload` reads each. */
export declare function listReceipts(ep: GatesEndpoint, issue: string): Promise<Outcome<ReceiptListingRead>>;
/**
 * The codes the gates store answers a receipt carrying `mandate_handle` with, at their HTTP statuses.
 * Each `what` is fixed text: no refusal echoes the handle.
 */
export declare const MANDATE_STORE_CODES: {
    readonly agent_root: {
        readonly status: 403;
        readonly slug: "mandate-agent-root";
        readonly what: "a root mandate needs a member's passkey; an agent cannot mint one";
    };
    readonly widened: {
        readonly status: 403;
        readonly slug: "mandate-widened";
        readonly what: "the child mandate is not inside its parent";
    };
    readonly mandate_out_of_path: {
        readonly status: 403;
        readonly slug: "mandate-out-of-path";
        readonly what: "the mandate is bound to another session";
    };
    readonly expired: {
        readonly status: 403;
        readonly slug: "mandate-expired";
        readonly what: "the mandate has expired";
    };
    readonly not_covered: {
        readonly status: 403;
        readonly slug: "mandate-not-covered";
        readonly what: "no scope on the mandate covers this gate act";
    };
    readonly exhausted: {
        readonly status: 403;
        readonly slug: "mandate-exhausted";
        readonly what: "the mandate has no uses left";
    };
    readonly unknown_mandate: {
        readonly status: 404;
        readonly slug: "mandate-unknown-mandate";
        readonly what: "no mandate matches the handle";
    };
    readonly revoked: {
        readonly status: 401;
        readonly slug: "mandate-revoked";
        readonly what: "the mandate was revoked";
    };
    readonly org_mismatch: {
        readonly status: 401;
        readonly slug: "mandate-org-mismatch";
        readonly what: "the handle belongs to another org than this login";
    };
    readonly mandate_session_required: {
        readonly status: 422;
        readonly slug: "mandate-session-required";
        readonly what: "a mandate is presented from a session: --actor must be session:<id>";
    };
    readonly mandate_act_unsupported: {
        readonly status: 422;
        readonly slug: "mandate-act-unsupported";
        readonly what: "the store stamps a mandate only on a skip, a door sign-off, a lowered impact class, a surface lock lift (surface:unlock) or a review-report endorsement (review:endorse)";
    };
    readonly handle_in_receipt: {
        readonly status: 422;
        readonly slug: "mandate-handle-in-receipt";
        readonly what: "the receipt or its prose carries a mandate handle";
    };
    readonly mandate_client_supplied: {
        readonly status: 422;
        readonly slug: "mandate-client-supplied";
        readonly what: "the receipt carries its own mandate stamp; only the store writes one";
    };
    readonly mandate_unavailable: {
        readonly status: 503;
        readonly slug: "mandate-unavailable";
        readonly what: "the mandate service is unavailable, so nothing was stamped or stored";
    };
};
export type MandateStoreCode = keyof typeof MANDATE_STORE_CODES;
export declare const isMandateStoreCode: (code: string) => code is MandateStoreCode;
/** The `mandate-*` failure slug for one store refusal code. */
export declare function mandateRefusalSlug(code: MandateStoreCode): (typeof MANDATE_STORE_CODES)[MandateStoreCode]["slug"];
/** A refused mandate use on a receipt write (exit 3): nothing was stored. */
export declare function mandateRefused(code: MandateStoreCode): ContractFailure;
/** What `appendReceipt` sends: the caller's comment id (the gateway dedupes a retried write on it), the receipt, its prose, an optional redacted mandate handle, and whether to skip posting a Linear comment. */
export interface ReceiptAppend {
    readonly commentId: string;
    readonly issue: string;
    readonly receipt: unknown;
    readonly prose: string;
    /** A validated `mnd_` handle for the store to spend one use of and stamp the record `gate-receipt@v3` with; unwrapped only here into the JSON request body. */
    readonly mandateHandle?: Redacted.Redacted<MandateHandle> | undefined;
    /** When true, request that the store record the receipt without posting a Linear comment (omitted from the wire body when false or undefined). */
    readonly noComment?: boolean | undefined;
}
export interface AppendedReceipt {
    readonly id: string;
    readonly createdAt: string;
    /** The sha256 the store keyed the record under, when the reply names it. */
    readonly recordSha256?: string;
    /** Whether the store posted a Linear receipt comment, when the reply reports it (`false` when stored with `no_comment: true`). */
    readonly commentPosted?: boolean;
}
/** Store one receipt and publish its comment (`POST /v1/gates/receipts`). One attempt: a retry is the caller's, with the same comment id. */
export declare function appendReceipt(ep: GatesEndpoint, append: ReceiptAppend): Promise<Outcome<AppendedReceipt>>;
export interface AssetUpload {
    readonly name: string;
    readonly contentType: string;
    readonly bytes: Uint8Array;
}
export interface StoredAsset {
    readonly assetUrl: string;
    readonly sha256: string;
    readonly bytes: number;
}
/** Upload one media file (`POST /v1/gates/assets`, raw bytes). Never retried: the store keeps every upload as a new asset. */
export declare function uploadAsset(ep: GatesEndpoint, file: AssetUpload): Promise<Outcome<StoredAsset>>;
/** A stored asset's digest, or `Gone` when the store holds no asset at the URL. */
export type AssetDigest = {
    readonly _tag: "Digest";
    readonly sha256: string;
    readonly bytes: number;
    readonly contentType: string;
} | {
    readonly _tag: "Gone";
    readonly why: string;
};
/** The digest of the asset stored at `assetUrl` (`GET /v1/gates/assets/digest?url=`); 404 `asset_not_found` is `Gone`. */
export declare function assetDigest(ep: GatesEndpoint, assetUrl: string): Promise<Outcome<AssetDigest>>;
/** An artifact copy the store holds under its sha256, or `NotStored`. */
export type StoredCopyRead = {
    readonly _tag: "Stored";
    readonly copy: {
        readonly sha256: string;
        readonly encoding: "gzip+base64";
        readonly content: string;
        readonly bytes: number;
    };
} | {
    readonly _tag: "NotStored";
    readonly why: string;
};
/** The artifact copy stored under `sha256` (`GET /v1/gates/artifacts/<sha256>`); 404 `artifact_not_found` is `NotStored`. */
export declare function artifactCopy(ep: GatesEndpoint, sha256: string): Promise<Outcome<StoredCopyRead>>;
/** The most rows one asks page holds; a listing follows `next` past it. */
export declare const ASKS_LIST_MAX = 100;
/** The most pages one listing walks before it is refused, so a listing that never ends cannot hold the caller. */
export declare const ASKS_MAX_PAGES = 100;
export declare const ASK_DOORS: readonly ["one-way", "two-way"];
export declare const ASK_STATES: readonly ["open", "answered", "expired", "withdrawn", "held"];
/** The fields of an `ask@1` record the gate verbs read; the rest of the record is not decoded. */
export declare const AskRow: Schema.Struct<{
    readonly id: Schema.String;
    readonly question: Schema.String;
    readonly door: Schema.Literals<readonly ["one-way", "two-way"]>;
    readonly blocking: Schema.Boolean;
    readonly state: Schema.Literals<readonly ["open", "answered", "expired", "withdrawn", "held"]>;
    readonly binds: Schema.Struct<{
        readonly issue: Schema.String;
        readonly pr: Schema.optionalKey<Schema.Number>;
        readonly repo: Schema.optionalKey<Schema.String>;
    }>;
}>;
export type AskRow = typeof AskRow.Type;
/** A listing filter; an absent member does not filter. */
export interface AskQuery {
    readonly issue?: string | undefined;
    readonly state?: (typeof ASK_STATES)[number] | undefined;
    readonly blocking?: boolean | undefined;
    /** Only asks whose `binds.pr` is this number; asks bound to no PR are left out. */
    readonly pr?: number | undefined;
    /** The page size; every page is read whatever it is. */
    readonly limit?: number | undefined;
}
/**
 * Every ask matching `q` (`GET /v1/asks?issue=&state=&blocking=&pr=&limit=&cursor=`), following `next`
 * until it is null. Any page that fails, fails the whole read.
 */
export declare function listAsks(ep: GatesEndpoint, q: AskQuery): Promise<Outcome<ReadonlyArray<AskRow>>>;
/** An issue as a loop reads it: its key, state and parent. */
export interface LinearIssueState {
    readonly identifier: string;
    readonly state: {
        readonly name: string;
        readonly type: string;
    };
    readonly parent: {
        readonly identifier: string;
        readonly state: {
            readonly name: string;
            readonly type: string;
        };
    } | null;
}
/** What `claimIssue` sends: a reserve (no `sessionId`), or the same `claimId` with one to bind it. */
export interface LinearClaimRequest {
    readonly claimId: string;
    readonly loop: string;
    readonly runtime: string;
    readonly sessionId?: string | undefined;
}
export interface ClaimedIssue {
    readonly claim: LinearClaim;
    readonly delegateStatus: string;
    /** The org's live policy sha, when the gateway sends it. */
    readonly bundleSha?: string;
}
export interface LinearReleaseRequest {
    readonly claimId: string;
    readonly outcome: "handed_back" | "aborted";
    /** The hand-back (or the abort reason); absent, the gateway writes its own line. */
    readonly body?: string | undefined;
}
export interface ReleasedClaim {
    readonly released: boolean;
    readonly reason?: string;
}
export interface LinearStateTarget {
    readonly type: (typeof TRANSITION_STATE_TYPES)[number];
    readonly name?: string | undefined;
}
/** The issue's state and its parent's (`GET /v1/linear/issues/{key}`). */
export declare function getIssue(ep: GatesEndpoint, key: string): Promise<Outcome<LinearIssueState>>;
/**
 * Reserve `key` for a loop, or bind (refresh) the caller's reservation to a session
 * (`POST /v1/linear/issues/{key}/claim`). Another `claimId`'s live claim is `linear-issue-claimed`,
 * naming the holder when its fields decode cleanly and reflect no bearer. One attempt.
 */
export declare function claimIssue(ep: GatesEndpoint, key: string, req: LinearClaimRequest): Promise<Outcome<ClaimedIssue>>;
/** Release `claimId`'s claim on `key` (`POST .../release`); a stale id answers `released: false` with its reason. One attempt. */
export declare function releaseIssue(ep: GatesEndpoint, key: string, req: LinearReleaseRequest): Promise<Outcome<ReleasedClaim>>;
/** Post one comment on `key` as the org's app (`POST .../comments`). One attempt. */
export declare function commentIssue(ep: GatesEndpoint, key: string, body: string): Promise<Outcome<{
    readonly id: string;
}>>;
/** Move `key` to a state of `to.type` (named `to.name` when given) (`POST .../transition`). A team with no such state is `linear-state-not-found`. */
export declare function transitionIssue(ep: GatesEndpoint, key: string, to: LinearStateTarget): Promise<Outcome<LinearIssueState>>;
/**
 * The issue key yak `id` was filed under, on the same host and bearer: `GET /<v>/yaks/observations/<id>`
 * names its cluster, and `GET /<v>/yaks/clusters/<cluster>` its current issue (a ULID reads `/v1`, a
 * UUID `/v0`). A redirect is never followed. Both `id`, `cluster_id`, and the returned issue key are
 * validated fail-closed before follow-up requests or returning to the caller.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/yak
 *   gated_by: srn:contract:olympus/object/token
 */
export declare function resolveYakIssue(ep: GatesEndpoint, id: string): Promise<Outcome<string>>;
