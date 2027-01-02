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
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { rateLimitedText } from "../../src/cli/gateway";

export const DEMETER_PROMPT_MAX = 32_768;
/** The start-run door caps the whole body in bytes, so a prompt within its character cap can still be too big. */
export const DEMETER_API_BODY_MAX_BYTES = 64 * 1024;
export const DEMETER_SUBJECT_MAX = 255;
export const DEMETER_SUBJECTS_MAX = 16;
export const DEMETER_LABELS_MAX = 16;
export const DEMETER_ACTIONS_MAX = 8;
export const DEMETER_RUN_BUDGET_MAX_USD = 100;
export const DEMETER_RUNS_LIMIT_MAX = 50;
export const DEMETER_IDEMPOTENCY_KEY_MAX = 128;
export const DEMETER_COOLDOWN_MIN_S = 60;
export const DEMETER_COOLDOWN_MAX_S = 86_400;
export const DEMETER_COOLDOWN_DEFAULT_S = 900;

export const DEMETER_RUN_STATUSES = [
  "queued",
  "forking",
  "granting",
  "running",
  "waiting_human",
  "paused",
  "budget_exceeded",
  "cancelled",
  "settling",
  "succeeded",
  "failed",
] as const;

export const DEMETER_TRIGGER_EVENT_TYPES = ["linear.issue", "logfire.alert"] as const;
export type DemeterTriggerEventType = (typeof DEMETER_TRIGGER_EVENT_TYPES)[number];
export const DEMETER_TRIGGER_PRESETS = ["yak-backlog-pickup", "logfire-alert-triage"] as const;
export type DemeterTriggerPreset = (typeof DEMETER_TRIGGER_PRESETS)[number];
/** What a preset fills when the matching flag is absent. Labels are names here, resolved to ids before the create. */
export const PRESET_DEFAULTS: Readonly<
  Record<
    DemeterTriggerPreset,
    {
      readonly name: string;
      readonly event_type: DemeterTriggerEventType;
      readonly actions: ReadonlyArray<string>;
      readonly labels_any: ReadonlyArray<string>;
      readonly labels_none: ReadonlyArray<string>;
    }
  >
> = {
  "yak-backlog-pickup": {
    name: "Yak backlog pickup",
    event_type: "linear.issue",
    actions: ["create"],
    labels_any: ["Yak"],
    labels_none: ["routine:skip"],
  },
  "logfire-alert-triage": { name: "Logfire alert triage", event_type: "logfire.alert", actions: ["fired"], labels_any: [], labels_none: [] },
};

/** `GET /v1/yaks/discovery[?team_id=]`, the fields label resolution reads: the teams, and the chosen team's team and workspace labels. */
export const LinearLabelCatalog = Schema.Struct({
  teams: Schema.Array(Schema.Struct({ id: Schema.String, key: Schema.String, name: Schema.String })),
  team_id: Schema.NullOr(Schema.String),
  labels: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, isGroup: Schema.Boolean })),
});
export type LinearLabelCatalog = typeof LinearLabelCatalog.Type;

/** A bare ULID, as the Demeter wire writes member ids (`HeraSchema.MemberId` requires `mem_`). */
const BareUlid = Schema.String.check(Schema.isPattern(/^[0-9A-HJKMNP-TV-Z]{26}$/, { expected: "a bare ULID" }));

export const DemeterRun = Schema.Struct({
  run_id: Schema.String,
  org_id: HeraSchema.OrgId,
  repo: Schema.String,
  status: Schema.String,
  member_id: Schema.NullOr(BareUlid),
  budget_micro_usd: Schema.Number,
  spent_micro_usd: Schema.Number,
  inference_micro_usd: Schema.Number,
  compute_micro_usd: Schema.Number,
  error_code: Schema.NullOr(Schema.String),
  /** The run's newest words, and the first pull request they name; null until it has some, absent from an older server. */
  summary: Schema.optionalKey(Schema.NullOr(Schema.String)),
  pr_url: Schema.optionalKey(Schema.NullOr(Schema.String)),
  created_at: Schema.String,
  updated_at: Schema.String,
});
export type DemeterRun = typeof DemeterRun.Type;

export const DemeterRunPage = Schema.Struct({ runs: Schema.Array(DemeterRun), next_cursor: Schema.NullOr(Schema.String) });
export type DemeterRunPage = typeof DemeterRunPage.Type;

export const DemeterTriggerSpec = Schema.StructWithRest(
  Schema.Struct({ name: Schema.String, repo: Schema.String, preset: Schema.String, enabled: Schema.Boolean }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);
export type DemeterTriggerSpec = typeof DemeterTriggerSpec.Type;

export const DemeterTriggerRecord = Schema.Struct({
  trigger_id: Schema.String,
  trigger: DemeterTriggerSpec,
  created_at: Schema.String,
  updated_at: Schema.String,
});
export type DemeterTriggerRecord = typeof DemeterTriggerRecord.Type;
export const DemeterTriggerList = Schema.Array(DemeterTriggerRecord);

export const DemeterTriggerDeleted = Schema.Struct({ deleted: Schema.Boolean });

export const DemeterTemplate = Schema.Struct({
  template_id: Schema.String,
  repo: Schema.String,
  status: Schema.String,
  step: Schema.NullOr(Schema.String),
  error_code: Schema.NullOr(Schema.String),
  warmed_at: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  updated_at: Schema.String,
  /** The digest of the base image the template was built from; absent or null until the build records it. */
  base_image_digest: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** The eris version in that image. */
  eris_version: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** Whether a newer base image is out; absent when the server could not tell. */
  stale: Schema.optionalKey(Schema.Boolean),
});
export type DemeterTemplate = typeof DemeterTemplate.Type;
export const DemeterTemplateList = Schema.Array(DemeterTemplate);

/** `GET` and `PUT /settings`: whether the org's Linear session runs attest their checks. */
export const DemeterSettings = Schema.Struct({ attest_linear_sessions: Schema.Boolean });
export type DemeterSettings = typeof DemeterSettings.Type;

export const DemeterGithubInstallation = Schema.Struct({
  installation_id: Schema.Number,
  account: Schema.String,
  bound_at: Schema.String,
  suspended: Schema.Boolean,
  installed_repos: Schema.Array(Schema.String),
  allowed_repos: Schema.Array(Schema.String),
});
export type DemeterGithubInstallation = typeof DemeterGithubInstallation.Type;

export const DemeterGithubView = Schema.Struct({
  installation: Schema.NullOr(DemeterGithubInstallation),
  installations: Schema.optionalKey(Schema.Array(DemeterGithubInstallation)),
  installed_repos: Schema.optionalKey(Schema.Array(Schema.String)),
  allowed_repos: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type DemeterGithubView = typeof DemeterGithubView.Type;

/** Every bound GitHub App installation in `view`, falling back to `installation` for older servers. */
export const githubInstallationsOf = (view: DemeterGithubView): ReadonlyArray<DemeterGithubInstallation> =>
  view.installations ?? (view.installation === null ? [] : [view.installation]);

// --- egress connectors ---------------------------------------------------------------------

export const CONNECTOR_AUTHS = ["gcp-wif", "oidc-bearer", "static-bearer", "static-header"] as const;
export const CONNECTOR_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as const;
/** What starts a run: a person or a token, or a bus event a trigger matches. */
export const DEMETER_RUN_TRIGGERS = ["manual", "linear.issue", "logfire.alert", "gh.issue_comment", "gh.pull_request"] as const;
export const CONNECTOR_HOSTS_MAX = 8;
export const CONNECTOR_PATHS_MAX = 16;
export const CONNECTOR_REPOS_MAX = 64;
export const CONNECTOR_ENV_MAX = 32;
export const CONNECTOR_SECRET_MAX = 8192;

const Rest = [Schema.Record(Schema.String, Schema.Unknown)] as const;
const ruleFields = {
  host: Schema.String,
  methods: Schema.Array(Schema.String),
  exact_paths: Schema.optionalKey(Schema.Array(Schema.String)),
  path_prefixes: Schema.Array(Schema.String),
};
const connectorFields = {
  connector_id: Schema.String,
  slug: Schema.String,
  /** Its kind, and the fields that kind has; a kind the server adds later still lists. */
  auth: Schema.StructWithRest(Schema.Struct({ kind: Schema.String }), [Schema.Record(Schema.String, Schema.Unknown)]),
  rules: Schema.Array(Schema.Struct(ruleFields)),
  projection: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  repos: Schema.Array(Schema.String),
  triggers: Schema.Array(Schema.String),
  has_secret: Schema.Boolean,
  secret_version: Schema.Number,
  version: Schema.Number,
  created_at: Schema.String,
  updated_at: Schema.String,
};
export const DemeterConnector = Schema.Struct(connectorFields);
export type DemeterConnector = typeof DemeterConnector.Type;
export const DemeterConnectorList = Schema.Array(DemeterConnector);

/** One connector, with what an OIDC kind's provider must accept (null for a static kind). */
export const DemeterConnectorView = Schema.Struct({
  ...connectorFields,
  trust: Schema.NullOr(Schema.Struct({ issuer: Schema.String, audience: Schema.String, subjects: Schema.Array(Schema.String) })),
});
export type DemeterConnectorView = typeof DemeterConnectorView.Type;

/** A connector read to be edited and sent back whole. Never printed: `DemeterConnectorView` is. */
export const DemeterConnectorSource = Schema.StructWithRest(
  Schema.Struct({
    ...connectorFields,
    rules: Schema.Array(Schema.StructWithRest(Schema.Struct(ruleFields), Rest)),
    projection: Schema.optionalKey(
      Schema.StructWithRest(
        Schema.Struct({
          env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
          kubeconfig: Schema.optionalKey(Schema.StructWithRest(Schema.Struct({ cluster_name: Schema.String, server_host: Schema.String }), Rest)),
        }),
        Rest,
      ),
    ),
  }),
  Rest,
);
export type DemeterConnectorSource = typeof DemeterConnectorSource.Type;

/** `POST /connectors/:slug/test`: the checks run in order and stop at the first that fails. */
export const DemeterConnectorTest = Schema.Struct({
  ok: Schema.Boolean,
  checks: Schema.Array(Schema.Struct({ check: Schema.String, ok: Schema.Boolean, error_code: Schema.NullOr(Schema.String), latency_ms: Schema.Number })),
  repo: Schema.String,
  hint: Schema.NullOr(Schema.String),
});
export type DemeterConnectorTest = typeof DemeterConnectorTest.Type;

export const DemeterInstallStart = Schema.Struct({ authorize_url: Schema.String, state: Schema.String });

/** `POST /runs/:id/attach`: the password is wrapped `Redacted` at the gateway, the one place it is read. */
export const DemeterAttachReply = Schema.Struct({
  token: Schema.String.check(Schema.isPattern(/^[\x21-\x7e]{16,512}$/, { expected: "a printable attach token" })),
  expires_at: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}T[0-9:.+Z-]{1,24}$/, { expected: "an ISO-8601 time" })),
});

/** The only shape of a server error code a message may quote. */
export const SERVER_CODE = /^[a-z][a-z0-9_]{0,63}$/;

const precondition = (slug: string, what: string, fix: string, cause?: string): ErisError =>
  ErisError.precondition(slug, { what, fix, docs: `docs/ERRORS.md#${slug}`, ...(cause === undefined ? {} : { cause }) });

export const demeterLoginRequired = (code: string): ErisError =>
  precondition("eris-login-required", `the Demeter API rejected the stored login token (${code})`, "Run 'eris login' to sign in.");

export const demeterEntitlementLapsed = (op: string, code: string): ErisError =>
  precondition(
    "demeter-entitlement-lapsed",
    `the Demeter API refused ${op}: the org's demeter entitlement does not admit it (HTTP 402, ${code})`,
    "Enable or renew the org's Demeter entitlement. If Demeter was never enabled ('none'), all calls including reads return 402; if it lapsed after being enabled, reads, cancel, triggers delete and connect-github unbind stay open.",
  );

export const demeterForbidden = (op: string, code: string): ErisError =>
  precondition(
    "demeter-forbidden",
    `the Demeter API forbade ${op} (HTTP 403, ${code})`,
    "Sign in with 'eris login' as a human member; GitHub, trigger, template, connector and settings verbs need the admin role.",
  );

/** `cause` is the server's code, for a caller that acts on one. */
export const demeterRefused = (op: string, status: number, code: string): ErisError =>
  precondition(
    "demeter-refused",
    `the Demeter API refused ${op} (HTTP ${status}, ${code})`,
    "Check the arguments and the code against docs/DEMETER.md; a 404 can also mean the route is not deployed yet.",
    code,
  );

export const demeterRateLimited = (op: string, retryAfterMs: number | null): ErisError =>
  precondition("demeter-rate-limited", `the Demeter API rate-limited ${op} (HTTP 429, ${rateLimitedText({ retryAfterMs })})`, "Wait, then run the command again.");

export const demeterUnreachable = (what: string): ErisError =>
  precondition(
    "demeter-unreachable",
    what,
    "Check connectivity to the gateway and retry. A write may have reached the server: read the state back first (for run, 'eris demeter runs').",
  );

export const demeterContractMismatch = (what: string): ErisError =>
  precondition("demeter-contract-mismatch", what, "Upgrade eris, or check the deployed Demeter version against docs/DEMETER.md.");

export const demeterTriggerNotFound = (id: string): ErisError =>
  precondition("demeter-refused", `no trigger ${id} in this org (trigger_not_found)`, "Run 'eris demeter triggers list' to see the trigger ids.");

export const demeterLabelLookup = (what: string): ErisError =>
  precondition(
    "demeter-label-lookup",
    `the Linear label lookup failed: ${what}. No trigger was written`,
    "Check 'eris yak discover labels --team <KEY>' (it needs an admin and the org's Eris Yaks Linear connection), or pass label ids with no --team.",
  );

export const demeterLabelUnresolved = (what: string): ErisError =>
  precondition(
    "demeter-label-unresolved",
    `${what}. No trigger was written`,
    "Run 'eris yak discover labels --team <KEY>', then pass a name that matches one label, or the label's id.",
  );

export const demeterConnectorBusy = (op: string): ErisError =>
  precondition(
    "demeter-connector-busy",
    `the Demeter API is still deleting an earlier secret of this connector, so ${op} did not finish (connector_busy)`,
    "Run the same command again in half a minute. After a delete the connector is already gone, and only its sealed secret is left to remove.",
  );

export const demeterVersionConflict = (op: string, code: string): ErisError =>
  precondition(
    "demeter-version-conflict",
    `someone else saved this record after eris read it, so ${op} changed nothing (HTTP 412, ${code})`,
    "Run the same command again: it reads the record as it is now and shows the change against that.",
  );

/** What to do about a failed check, by its code. */
const TEST_FIXES: Readonly<Record<string, string>> = {
  wif_audience_rejected: "Google rejected the audience. Check that --audience names the provider you created, and that the provider lists no other allowed audience.",
  wif_token_rejected: "Google did not accept this identity. Check the provider's issuer and its org_id condition against 'eris demeter connectors get <name>'.",
  sa_impersonation_denied: "Google did not let this identity act as the service account. Run the binding command 'eris demeter connectors get <name>' prints; a new binding takes a few minutes to apply.",
  connector_secret_missing: "No secret is held. Store one with 'eris demeter connectors rotate-secret <name>'.",
  ssrf_blocked: "A host or path is one Demeter never reaches. Use a public DNS name over HTTPS.",
  host_not_allowed: "The connector does not reach that host. Add its exact name.",
  egress_upstream_failed: "A host did not answer over TLS. Check its name, and that it has a valid public certificate.",
};

export const demeterConnectorTestFailed = (slug: string, check: string, code: string): ErisError =>
  precondition(
    "demeter-connector-test-failed",
    `connector ${slug} failed its ${check} check (${code})`,
    TEST_FIXES[code] ?? "Run the test again in a moment. If it keeps failing, report the code.",
  );
