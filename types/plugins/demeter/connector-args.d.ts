/** connector-args.ts: the arguments `connectors create` and `connectors update` share, and how a sign-in goes on the wire. */
import * as Schema from "effect/Schema";
import { CONNECTOR_AUTHS } from "./adapter";
export declare const Slug: Schema.String;
export type AuthName = (typeof CONNECTOR_AUTHS)[number];
/** Whether a sign-in keeps a sealed secret, by its flag value or its wire kind. */
export declare const isStatic: (auth: string) => boolean;
/** Which flags belong to which way of signing in: a flag for another is refused, not dropped. */
export declare const AUTH_FLAGS: Readonly<Record<AuthName, {
    readonly takes: ReadonlyArray<AuthField>;
    readonly needs: ReadonlyArray<AuthField>;
}>>;
export declare const AUTH_FIELDS: {
    readonly audience: "--audience";
    readonly serviceAccount: "--service-account";
    readonly scopes: "--scope";
    readonly ttl: "--ttl-seconds";
    readonly headerName: "--header-name";
};
export type AuthField = keyof typeof AUTH_FIELDS;
export declare const connectorArgs: {
    slug: Schema.String;
    audience: Schema.optionalKey<Schema.String>;
    serviceAccount: Schema.optionalKey<Schema.String>;
    scopes: Schema.$Array<Schema.String>;
    ttl: Schema.optionalKey<Schema.String>;
    headerName: Schema.optionalKey<Schema.String>;
    hosts: Schema.$Array<Schema.String>;
    methods: Schema.$Array<Schema.Literals<readonly ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]>>;
    prefixes: Schema.$Array<Schema.String>;
    exact: Schema.$Array<Schema.String>;
    repos: Schema.$Array<Schema.String>;
    allRepos: Schema.Boolean;
    triggers: Schema.$Array<Schema.Literals<readonly ["manual", "linear.issue", "logfire.alert", "gh.issue_comment", "gh.pull_request"]>>;
    allTriggers: Schema.Boolean;
    env: Schema.$Array<Schema.String>;
    kubeCluster: Schema.optionalKey<Schema.String>;
    kubeHost: Schema.optionalKey<Schema.String>;
    kubeNamespace: Schema.optionalKey<Schema.String>;
};
interface ConnectorFlags {
    readonly "--auth": string | undefined;
    readonly "--audience": string | undefined;
    readonly "--service-account": string | undefined;
    readonly "--scope": ReadonlyArray<string>;
    readonly "--ttl-seconds": string | undefined;
    readonly "--header-name": string | undefined;
    readonly "--host": ReadonlyArray<string>;
    readonly "--method": ReadonlyArray<string>;
    readonly "--path-prefix": ReadonlyArray<string>;
    readonly "--exact-path": ReadonlyArray<string>;
    readonly "--repo": ReadonlyArray<string>;
    readonly "--all-repos": boolean;
    readonly "--trigger": ReadonlyArray<string>;
    readonly "--all-triggers": boolean;
    readonly "--env": ReadonlyArray<string>;
    readonly "--kube-cluster": string | undefined;
    readonly "--kube-host": string | undefined;
    readonly "--kube-namespace": string | undefined;
}
export declare const rawConnector: (slug: string | undefined, f: ConnectorFlags) => Readonly<Record<string, unknown>>;
export interface SignIn {
    readonly audience?: string;
    readonly serviceAccount?: string;
    readonly scopes: ReadonlyArray<string>;
    readonly ttl?: string;
    readonly headerName?: string;
}
/** The sign-in fields the flags give, as the wire names them. */
export declare const givenAuth: (a: SignIn) => Readonly<Record<string, unknown>>;
/** A whole sign-in from flags already checked against `AUTH_FLAGS`. */
export declare const authOf: (auth: AuthName, a: SignIn) => {
    readonly kind: string;
    readonly [field: string]: unknown;
};
export declare const envOf: (pairs: ReadonlyArray<string>) => Readonly<Record<string, string>>;
export {};
