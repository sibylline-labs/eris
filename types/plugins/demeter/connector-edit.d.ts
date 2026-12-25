/**
 * connector-edit.ts: `eris demeter connectors update`, a whole-record replace built from the connector as read.
 *
 * Invariants:
 *  - A field no flag names goes back exactly as read, one this build does not know included.
 *  - The PUT carries the version read, so an edit someone else saved in between is refused, not overwritten.
 *  - What happens to a sealed secret is stated before the PUT. The service keeps it when the edit omits it and both
 *    sign-ins are static; it deletes it when the new sign-in uses none, which needs `--yes`; and it has none to keep
 *    when the old sign-in used none, so one is read. No secret is printed.
 *  - A new host copies the other hosts' methods and paths only when they all agree.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ErisError } from "@sibylline-labs/hera/cli";
import { type DemeterAdapterShape, type DemeterConnector, type DemeterConnectorView } from "./adapter";
import { type DemeterDeps } from "./call";
import { type DryRun } from "./edit";
export declare const UpdateArgs: Schema.Struct<{
    readonly auth: Schema.optionalKey<Schema.Literals<readonly ["gcp-wif", "oidc-bearer", "static-bearer", "static-header"]>>;
    readonly clear: Schema.$Array<Schema.Literals<readonly ["env", "kubeconfig", "scopes"]>>;
    readonly dryRun: Schema.Boolean;
    readonly yes: Schema.Boolean;
    readonly slug: Schema.String;
    readonly audience: Schema.optionalKey<Schema.String>;
    readonly serviceAccount: Schema.optionalKey<Schema.String>;
    readonly scopes: Schema.$Array<Schema.String>;
    readonly ttl: Schema.optionalKey<Schema.String>;
    readonly headerName: Schema.optionalKey<Schema.String>;
    readonly hosts: Schema.$Array<Schema.String>;
    readonly methods: Schema.$Array<Schema.Literals<readonly ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]>>;
    readonly prefixes: Schema.$Array<Schema.String>;
    readonly exact: Schema.$Array<Schema.String>;
    readonly repos: Schema.$Array<Schema.String>;
    readonly allRepos: Schema.Boolean;
    readonly triggers: Schema.$Array<Schema.Literals<readonly ["manual", "linear.issue", "logfire.alert", "gh.issue_comment", "gh.pull_request"]>>;
    readonly allTriggers: Schema.Boolean;
    readonly env: Schema.$Array<Schema.String>;
    readonly kubeCluster: Schema.optionalKey<Schema.String>;
    readonly kubeHost: Schema.optionalKey<Schema.String>;
    readonly kubeNamespace: Schema.optionalKey<Schema.String>;
}>;
export declare const pathsText: (rule: DemeterConnector["rules"][number]) => string;
type SecretPlan = NonNullable<DryRun["secret"]>;
export declare const secretText: (plan: SecretPlan, version: number) => string;
/** A connector whose provider trusts it by name reads back with that trust. It is saved by now, so a failed read is not a failed write. */
export declare const withTrust: (api: DemeterAdapterShape, made: DemeterConnector) => Effect.Effect<DemeterConnector | DemeterConnectorView, ErisError>;
export declare const updateConnector: (api: DemeterAdapterShape, a: {
    readonly env: readonly string[];
    readonly slug: string;
    readonly clear: readonly ("env" | "scopes" | "kubeconfig")[];
    readonly scopes: readonly string[];
    readonly repos: readonly string[];
    readonly exact: readonly string[];
    readonly methods: readonly ("GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD")[];
    readonly triggers: readonly ("manual" | "linear.issue" | "gh.pull_request" | "gh.issue_comment" | "logfire.alert")[];
    readonly yes: boolean;
    readonly hosts: readonly string[];
    readonly prefixes: readonly string[];
    readonly allRepos: boolean;
    readonly allTriggers: boolean;
    readonly dryRun: boolean;
    readonly ttl?: string | undefined;
    readonly audience?: string | undefined;
    readonly auth?: "gcp-wif" | "oidc-bearer" | "static-bearer" | "static-header" | undefined;
    readonly serviceAccount?: string | undefined;
    readonly headerName?: string | undefined;
    readonly kubeCluster?: string | undefined;
    readonly kubeHost?: string | undefined;
    readonly kubeNamespace?: string | undefined;
}, deps: DemeterDeps, note: (line: string) => void) => Effect.Effect<{
    readonly slug: string;
    readonly version: number;
    readonly updated_at: string;
    readonly created_at: string;
    readonly repos: readonly string[];
    readonly rules: readonly {
        readonly host: string;
        readonly methods: readonly string[];
        readonly path_prefixes: readonly string[];
        readonly exact_paths?: readonly string[] | undefined;
    }[];
    readonly connector_id: string;
    readonly auth: {
        readonly [x: string]: unknown;
        readonly kind: string;
    };
    readonly triggers: readonly string[];
    readonly has_secret: boolean;
    readonly secret_version: number;
    readonly projection?: {
        readonly [x: string]: unknown;
    } | undefined;
} | {
    dry_run: true;
    changes: readonly import("./edit").Change[];
    secret: SecretPlan;
}, ErisError, never>;
export {};
