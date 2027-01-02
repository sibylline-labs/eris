/**
 * The `/v1/demeter` and `/v1/demeter/github` wire as eris reads it. `GET /runs` answers `{ runs, next_cursor }`.
 *
 * Invariants:
 *  - A status or code the server may grow decodes as a string: a new run state never turns a
 *    working call into a contract mismatch.
 *  - A trigger spec, and a connector read to be edited, keep every field the server sent, so replacing one loses none.
 *  - Errors are `ErisError` preconditions (exit 3). No message carries a response body: only a
 *    server code that matches `SERVER_CODE` is quoted.
 */
import * as Schema from "effect/Schema";
import { ErisError } from "@sibylline-labs/hera/cli";
export declare const DEMETER_PROMPT_MAX = 32768;
/** The start-run door caps the whole body in bytes, so a prompt within its character cap can still be too big. */
export declare const DEMETER_API_BODY_MAX_BYTES: number;
export declare const DEMETER_SUBJECT_MAX = 255;
export declare const DEMETER_SUBJECTS_MAX = 16;
export declare const DEMETER_LABELS_MAX = 16;
export declare const DEMETER_ACTIONS_MAX = 8;
export declare const DEMETER_RUN_BUDGET_MAX_USD = 100;
export declare const DEMETER_RUNS_LIMIT_MAX = 50;
export declare const DEMETER_IDEMPOTENCY_KEY_MAX = 128;
export declare const DEMETER_COOLDOWN_MIN_S = 60;
export declare const DEMETER_COOLDOWN_MAX_S = 86400;
export declare const DEMETER_COOLDOWN_DEFAULT_S = 900;
export declare const DEMETER_RUN_STATUSES: readonly ["queued", "forking", "granting", "running", "waiting_human", "paused", "budget_exceeded", "cancelled", "settling", "succeeded", "failed"];
export declare const DEMETER_TRIGGER_EVENT_TYPES: readonly ["linear.issue", "logfire.alert"];
export type DemeterTriggerEventType = (typeof DEMETER_TRIGGER_EVENT_TYPES)[number];
export declare const DEMETER_TRIGGER_PRESETS: readonly ["yak-backlog-pickup", "logfire-alert-triage"];
export type DemeterTriggerPreset = (typeof DEMETER_TRIGGER_PRESETS)[number];
/** What a preset fills when the matching flag is absent. Labels are names here, resolved to ids before the create. */
export declare const PRESET_DEFAULTS: Readonly<Record<DemeterTriggerPreset, {
    readonly name: string;
    readonly event_type: DemeterTriggerEventType;
    readonly actions: ReadonlyArray<string>;
    readonly labels_any: ReadonlyArray<string>;
    readonly labels_none: ReadonlyArray<string>;
}>>;
/** `GET /v1/yaks/discovery[?team_id=]`, the fields label resolution reads: the teams, and the chosen team's team and workspace labels. */
export declare const LinearLabelCatalog: Schema.Struct<{
    readonly teams: Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly key: Schema.String;
        readonly name: Schema.String;
    }>>;
    readonly team_id: Schema.NullOr<Schema.String>;
    readonly labels: Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
        readonly isGroup: Schema.Boolean;
    }>>;
}>;
export type LinearLabelCatalog = typeof LinearLabelCatalog.Type;
export declare const DemeterRun: Schema.Struct<{
    readonly run_id: Schema.String;
    readonly org_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"OrgId">;
    readonly repo: Schema.String;
    readonly status: Schema.String;
    readonly member_id: Schema.NullOr<Schema.String>;
    readonly budget_micro_usd: Schema.Number;
    readonly spent_micro_usd: Schema.Number;
    readonly inference_micro_usd: Schema.Number;
    readonly compute_micro_usd: Schema.Number;
    readonly error_code: Schema.NullOr<Schema.String>;
    /** The run's newest words, and the first pull request they name; null until it has some, absent from an older server. */
    readonly summary: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly pr_url: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly created_at: Schema.String;
    readonly updated_at: Schema.String;
}>;
export type DemeterRun = typeof DemeterRun.Type;
export declare const DemeterRunPage: Schema.Struct<{
    readonly runs: Schema.$Array<Schema.Struct<{
        readonly run_id: Schema.String;
        readonly org_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"OrgId">;
        readonly repo: Schema.String;
        readonly status: Schema.String;
        readonly member_id: Schema.NullOr<Schema.String>;
        readonly budget_micro_usd: Schema.Number;
        readonly spent_micro_usd: Schema.Number;
        readonly inference_micro_usd: Schema.Number;
        readonly compute_micro_usd: Schema.Number;
        readonly error_code: Schema.NullOr<Schema.String>;
        /** The run's newest words, and the first pull request they name; null until it has some, absent from an older server. */
        readonly summary: Schema.optionalKey<Schema.NullOr<Schema.String>>;
        readonly pr_url: Schema.optionalKey<Schema.NullOr<Schema.String>>;
        readonly created_at: Schema.String;
        readonly updated_at: Schema.String;
    }>>;
    readonly next_cursor: Schema.NullOr<Schema.String>;
}>;
export type DemeterRunPage = typeof DemeterRunPage.Type;
export declare const DemeterTriggerSpec: Schema.StructWithRest<Schema.Struct<{
    readonly name: Schema.String;
    readonly repo: Schema.String;
    readonly preset: Schema.String;
    readonly enabled: Schema.Boolean;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export type DemeterTriggerSpec = typeof DemeterTriggerSpec.Type;
export declare const DemeterTriggerRecord: Schema.Struct<{
    readonly trigger_id: Schema.String;
    readonly trigger: Schema.StructWithRest<Schema.Struct<{
        readonly name: Schema.String;
        readonly repo: Schema.String;
        readonly preset: Schema.String;
        readonly enabled: Schema.Boolean;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
    readonly created_at: Schema.String;
    readonly updated_at: Schema.String;
}>;
export type DemeterTriggerRecord = typeof DemeterTriggerRecord.Type;
export declare const DemeterTriggerList: Schema.$Array<Schema.Struct<{
    readonly trigger_id: Schema.String;
    readonly trigger: Schema.StructWithRest<Schema.Struct<{
        readonly name: Schema.String;
        readonly repo: Schema.String;
        readonly preset: Schema.String;
        readonly enabled: Schema.Boolean;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
    readonly created_at: Schema.String;
    readonly updated_at: Schema.String;
}>>;
export declare const DemeterTriggerDeleted: Schema.Struct<{
    readonly deleted: Schema.Boolean;
}>;
export declare const DemeterTemplate: Schema.Struct<{
    readonly template_id: Schema.String;
    readonly repo: Schema.String;
    readonly status: Schema.String;
    readonly step: Schema.NullOr<Schema.String>;
    readonly error_code: Schema.NullOr<Schema.String>;
    readonly warmed_at: Schema.NullOr<Schema.String>;
    readonly created_at: Schema.String;
    readonly updated_at: Schema.String;
    /** The digest of the base image the template was built from; absent or null until the build records it. */
    readonly base_image_digest: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    /** The eris version in that image. */
    readonly eris_version: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    /** Whether a newer base image is out; absent when the server could not tell. */
    readonly stale: Schema.optionalKey<Schema.Boolean>;
}>;
export type DemeterTemplate = typeof DemeterTemplate.Type;
export declare const DemeterTemplateList: Schema.$Array<Schema.Struct<{
    readonly template_id: Schema.String;
    readonly repo: Schema.String;
    readonly status: Schema.String;
    readonly step: Schema.NullOr<Schema.String>;
    readonly error_code: Schema.NullOr<Schema.String>;
    readonly warmed_at: Schema.NullOr<Schema.String>;
    readonly created_at: Schema.String;
    readonly updated_at: Schema.String;
    /** The digest of the base image the template was built from; absent or null until the build records it. */
    readonly base_image_digest: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    /** The eris version in that image. */
    readonly eris_version: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    /** Whether a newer base image is out; absent when the server could not tell. */
    readonly stale: Schema.optionalKey<Schema.Boolean>;
}>>;
/** `GET` and `PUT /settings`: whether the org's Linear session runs attest their checks. */
export declare const DemeterSettings: Schema.Struct<{
    readonly attest_linear_sessions: Schema.Boolean;
}>;
export type DemeterSettings = typeof DemeterSettings.Type;
export declare const DemeterGithubInstallation: Schema.Struct<{
    readonly installation_id: Schema.Number;
    readonly account: Schema.String;
    readonly bound_at: Schema.String;
    readonly suspended: Schema.Boolean;
    readonly installed_repos: Schema.$Array<Schema.String>;
    readonly allowed_repos: Schema.$Array<Schema.String>;
}>;
export type DemeterGithubInstallation = typeof DemeterGithubInstallation.Type;
export declare const DemeterGithubView: Schema.Struct<{
    readonly installation: Schema.NullOr<Schema.Struct<{
        readonly installation_id: Schema.Number;
        readonly account: Schema.String;
        readonly bound_at: Schema.String;
        readonly suspended: Schema.Boolean;
        readonly installed_repos: Schema.$Array<Schema.String>;
        readonly allowed_repos: Schema.$Array<Schema.String>;
    }>>;
    readonly installations: Schema.optionalKey<Schema.$Array<Schema.Struct<{
        readonly installation_id: Schema.Number;
        readonly account: Schema.String;
        readonly bound_at: Schema.String;
        readonly suspended: Schema.Boolean;
        readonly installed_repos: Schema.$Array<Schema.String>;
        readonly allowed_repos: Schema.$Array<Schema.String>;
    }>>>;
    readonly installed_repos: Schema.optionalKey<Schema.$Array<Schema.String>>;
    readonly allowed_repos: Schema.optionalKey<Schema.$Array<Schema.String>>;
}>;
export type DemeterGithubView = typeof DemeterGithubView.Type;
/** Every bound GitHub App installation in `view`, falling back to `installation` for older servers. */
export declare const githubInstallationsOf: (view: DemeterGithubView) => ReadonlyArray<DemeterGithubInstallation>;
export declare const CONNECTOR_AUTHS: readonly ["gcp-wif", "oidc-bearer", "static-bearer", "static-header"];
export declare const CONNECTOR_METHODS: readonly ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"];
/** What starts a run: a person or a token, or a bus event a trigger matches. */
export declare const DEMETER_RUN_TRIGGERS: readonly ["manual", "linear.issue", "logfire.alert", "gh.issue_comment", "gh.pull_request"];
export declare const CONNECTOR_HOSTS_MAX = 8;
export declare const CONNECTOR_PATHS_MAX = 16;
export declare const CONNECTOR_REPOS_MAX = 64;
export declare const CONNECTOR_ENV_MAX = 32;
export declare const CONNECTOR_SECRET_MAX = 8192;
export declare const DemeterConnector: Schema.Struct<{
    connector_id: Schema.String;
    slug: Schema.String;
    /** Its kind, and the fields that kind has; a kind the server adds later still lists. */
    auth: Schema.StructWithRest<Schema.Struct<{
        readonly kind: Schema.String;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
    rules: Schema.$Array<Schema.Struct<{
        host: Schema.String;
        methods: Schema.$Array<Schema.String>;
        exact_paths: Schema.optionalKey<Schema.$Array<Schema.String>>;
        path_prefixes: Schema.$Array<Schema.String>;
    }>>;
    projection: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Unknown>>;
    repos: Schema.$Array<Schema.String>;
    triggers: Schema.$Array<Schema.String>;
    has_secret: Schema.Boolean;
    secret_version: Schema.Number;
    version: Schema.Number;
    created_at: Schema.String;
    updated_at: Schema.String;
}>;
export type DemeterConnector = typeof DemeterConnector.Type;
export declare const DemeterConnectorList: Schema.$Array<Schema.Struct<{
    connector_id: Schema.String;
    slug: Schema.String;
    /** Its kind, and the fields that kind has; a kind the server adds later still lists. */
    auth: Schema.StructWithRest<Schema.Struct<{
        readonly kind: Schema.String;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
    rules: Schema.$Array<Schema.Struct<{
        host: Schema.String;
        methods: Schema.$Array<Schema.String>;
        exact_paths: Schema.optionalKey<Schema.$Array<Schema.String>>;
        path_prefixes: Schema.$Array<Schema.String>;
    }>>;
    projection: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Unknown>>;
    repos: Schema.$Array<Schema.String>;
    triggers: Schema.$Array<Schema.String>;
    has_secret: Schema.Boolean;
    secret_version: Schema.Number;
    version: Schema.Number;
    created_at: Schema.String;
    updated_at: Schema.String;
}>>;
/** One connector, with what an OIDC kind's provider must accept (null for a static kind). */
export declare const DemeterConnectorView: Schema.Struct<{
    readonly trust: Schema.NullOr<Schema.Struct<{
        readonly issuer: Schema.String;
        readonly audience: Schema.String;
        readonly subjects: Schema.$Array<Schema.String>;
    }>>;
    readonly connector_id: Schema.String;
    readonly slug: Schema.String;
    readonly auth: Schema.StructWithRest<Schema.Struct<{
        readonly kind: Schema.String;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
    readonly rules: Schema.$Array<Schema.Struct<{
        host: Schema.String;
        methods: Schema.$Array<Schema.String>;
        exact_paths: Schema.optionalKey<Schema.$Array<Schema.String>>;
        path_prefixes: Schema.$Array<Schema.String>;
    }>>;
    readonly projection: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Unknown>>;
    readonly repos: Schema.$Array<Schema.String>;
    readonly triggers: Schema.$Array<Schema.String>;
    readonly has_secret: Schema.Boolean;
    readonly secret_version: Schema.Number;
    readonly version: Schema.Number;
    readonly created_at: Schema.String;
    readonly updated_at: Schema.String;
}>;
export type DemeterConnectorView = typeof DemeterConnectorView.Type;
/** A connector read to be edited and sent back whole. Never printed: `DemeterConnectorView` is. */
export declare const DemeterConnectorSource: Schema.StructWithRest<Schema.Struct<{
    readonly rules: Schema.$Array<Schema.StructWithRest<Schema.Struct<{
        host: Schema.String;
        methods: Schema.$Array<Schema.String>;
        exact_paths: Schema.optionalKey<Schema.$Array<Schema.String>>;
        path_prefixes: Schema.$Array<Schema.String>;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>>;
    readonly projection: Schema.optionalKey<Schema.StructWithRest<Schema.Struct<{
        readonly env: Schema.optionalKey<Schema.$Record<Schema.String, Schema.String>>;
        readonly kubeconfig: Schema.optionalKey<Schema.StructWithRest<Schema.Struct<{
            readonly cluster_name: Schema.String;
            readonly server_host: Schema.String;
        }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>>;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>>;
    readonly connector_id: Schema.String;
    readonly slug: Schema.String;
    readonly auth: Schema.StructWithRest<Schema.Struct<{
        readonly kind: Schema.String;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
    readonly repos: Schema.$Array<Schema.String>;
    readonly triggers: Schema.$Array<Schema.String>;
    readonly has_secret: Schema.Boolean;
    readonly secret_version: Schema.Number;
    readonly version: Schema.Number;
    readonly created_at: Schema.String;
    readonly updated_at: Schema.String;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export type DemeterConnectorSource = typeof DemeterConnectorSource.Type;
/** `POST /connectors/:slug/test`: the checks run in order and stop at the first that fails. */
export declare const DemeterConnectorTest: Schema.Struct<{
    readonly ok: Schema.Boolean;
    readonly checks: Schema.$Array<Schema.Struct<{
        readonly check: Schema.String;
        readonly ok: Schema.Boolean;
        readonly error_code: Schema.NullOr<Schema.String>;
        readonly latency_ms: Schema.Number;
    }>>;
    readonly repo: Schema.String;
    readonly hint: Schema.NullOr<Schema.String>;
}>;
export type DemeterConnectorTest = typeof DemeterConnectorTest.Type;
export declare const DemeterInstallStart: Schema.Struct<{
    readonly authorize_url: Schema.String;
    readonly state: Schema.String;
}>;
/** `POST /runs/:id/attach`: the password is wrapped `Redacted` at the gateway, the one place it is read. */
export declare const DemeterAttachReply: Schema.Struct<{
    readonly token: Schema.String;
    readonly expires_at: Schema.String;
}>;
/** The only shape of a server error code a message may quote. */
export declare const SERVER_CODE: RegExp;
export declare const demeterLoginRequired: (code: string) => ErisError;
export declare const demeterEntitlementLapsed: (op: string, code: string) => ErisError;
export declare const demeterForbidden: (op: string, code: string) => ErisError;
/** `cause` is the server's code, for a caller that acts on one. */
export declare const demeterRefused: (op: string, status: number, code: string) => ErisError;
export declare const demeterRateLimited: (op: string, retryAfterMs: number | null) => ErisError;
export declare const demeterUnreachable: (what: string) => ErisError;
export declare const demeterContractMismatch: (what: string) => ErisError;
export declare const demeterTriggerNotFound: (id: string) => ErisError;
export declare const demeterLabelLookup: (what: string) => ErisError;
export declare const demeterLabelUnresolved: (what: string) => ErisError;
export declare const demeterConnectorBusy: (op: string) => ErisError;
export declare const demeterVersionConflict: (op: string, code: string) => ErisError;
export declare const demeterConnectorTestFailed: (slug: string, check: string, code: string) => ErisError;
