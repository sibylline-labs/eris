/**
 * linear.ts — the gateway's `/v1/linear` replies (`linear-contract/v1`) that eris reads, and the yak
 * lookup's two replies, vendored beside the receipt schemas (docs/dev/GATES-CLIENT.md). Each reply is
 * decoded leniently: a key a Schema does not name is dropped, so the gateway may add fields; a reply
 * without its `contract_version` does not decode.
 */
import * as Schema from "effect/Schema";
export declare const LINEAR_PATH = "/v1/linear";
export declare const LINEAR_CONTRACT_VERSION = "linear-contract/v1";
/** `GET /v1/linear/issues/{key}` and `POST .../transition`. */
export declare const LinearIssueReply: Schema.Struct<{
    readonly issue: Schema.Struct<{
        readonly identifier: Schema.String;
        readonly state: Schema.Struct<{
            readonly name: Schema.String;
            readonly type: Schema.String;
        }>;
        readonly parent: Schema.optionalKey<Schema.NullOr<Schema.Struct<{
            readonly identifier: Schema.String;
            readonly state: Schema.Struct<{
                readonly name: Schema.String;
                readonly type: Schema.String;
            }>;
        }>>>;
    }>;
    readonly contract_version: Schema.Literal<"linear-contract/v1">;
}>;
/** A claim as the gateway answers it: never its `claim_id`, which is the holder's guard. */
export declare const LinearClaim: Schema.Struct<{
    readonly issue: Schema.String;
    readonly loop: Schema.String;
    readonly runtime: Schema.String;
    readonly session_id: Schema.NullOr<Schema.String>;
    readonly pr_url: Schema.NullOr<Schema.String>;
    readonly claimed_at: Schema.String;
    readonly expires_at: Schema.String;
    readonly agent_session_id: Schema.NullOr<Schema.String>;
}>;
export type LinearClaim = typeof LinearClaim.Type;
/** `POST .../claim`: the claim, what the bind did (an open string), and the org's live policy sha when sent. */
export declare const LinearClaimReply: Schema.Struct<{
    readonly claim: Schema.Struct<{
        readonly issue: Schema.String;
        readonly loop: Schema.String;
        readonly runtime: Schema.String;
        readonly session_id: Schema.NullOr<Schema.String>;
        readonly pr_url: Schema.NullOr<Schema.String>;
        readonly claimed_at: Schema.String;
        readonly expires_at: Schema.String;
        readonly agent_session_id: Schema.NullOr<Schema.String>;
    }>;
    readonly delegate_status: Schema.String;
    readonly bundle_sha: Schema.optionalKey<Schema.String>;
    readonly contract_version: Schema.Literal<"linear-contract/v1">;
}>;
/** Who holds a claimed issue, as the 409 `issue_already_claimed` names it in `fields.holder`. */
export declare const LinearClaimHolder: Schema.Struct<{
    readonly loop: Schema.String;
    readonly runtime: Schema.String;
    readonly session_id: Schema.NullOr<Schema.String>;
    readonly claimed_at: Schema.String;
    readonly expires_at: Schema.String;
}>;
/** `POST .../release`: released, or why not (`superseded`, `not_claimed`; an open string). */
export declare const LinearReleaseReply: Schema.Struct<{
    readonly released: Schema.Boolean;
    readonly reason: Schema.optionalKey<Schema.String>;
    readonly contract_version: Schema.Literal<"linear-contract/v1">;
}>;
/** `POST .../comments`. */
export declare const LinearCommentReply: Schema.Struct<{
    readonly comment: Schema.Struct<{
        readonly id: Schema.String;
    }>;
    readonly contract_version: Schema.Literal<"linear-contract/v1">;
}>;
/** The state types a transition may name. */
export declare const TRANSITION_STATE_TYPES: readonly ["triage", "backlog", "unstarted", "started"];
/** The yak routes a yak id is resolved through: the observation's cluster, then the cluster's issue. */
export declare const YakObservationReply: Schema.Struct<{
    readonly cluster_id: Schema.optionalKey<Schema.NullOr<Schema.String>>;
}>;
export declare const YakClusterReply: Schema.Struct<{
    readonly current_issue_identifier: Schema.optionalKey<Schema.NullOr<Schema.String>>;
}>;
/** A yak id: a 26-character ULID (read on `/v1`) or a 36-character UUID (read on `/v0`). */
export declare const YAK_ULID_RE: RegExp;
export declare const YAK_UUID_RE: RegExp;
