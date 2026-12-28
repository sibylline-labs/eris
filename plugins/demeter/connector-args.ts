/** connector-args.ts: the arguments `connectors create` and `connectors update` share, and how a sign-in goes on the wire. */

import * as Schema from "effect/Schema";
import { CONNECTOR_AUTHS, CONNECTOR_ENV_MAX, CONNECTOR_HOSTS_MAX, CONNECTOR_METHODS, CONNECTOR_PATHS_MAX, CONNECTOR_REPOS_MAX, DEMETER_RUN_TRIGGERS } from "./adapter";
import { IntText, present, Repeated, Repo, Text } from "./call";

export const Slug = Schema.String.check(
  Schema.makeFilter((s: string) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s), { expected: "a connector name of lowercase letters, digits and inner hyphens, at most 63" }),
);
const PathText = Schema.String.check(Schema.makeFilter((s: string) => /^\/\S{0,1023}$/.test(s), { expected: "a path that starts with /" }));
const EnvPair = Schema.String.check(Schema.makeFilter((s: string) => /^[A-Z_][A-Z0-9_]{0,63}=/.test(s) && !s.includes("\n"), { expected: "--env as NAME=value, with NAME in capitals" }));

export type AuthName = (typeof CONNECTOR_AUTHS)[number];

/** Whether a sign-in keeps a sealed secret, by its flag value or its wire kind. */
export const isStatic = (auth: string): boolean => /^static[-_]/.test(auth);

/** Which flags belong to which way of signing in: a flag for another is refused, not dropped. */
export const AUTH_FLAGS: Readonly<Record<AuthName, { readonly takes: ReadonlyArray<AuthField>; readonly needs: ReadonlyArray<AuthField> }>> = {
  "gcp-wif": { takes: ["audience", "serviceAccount", "scopes"], needs: ["audience", "serviceAccount"] },
  "oidc-bearer": { takes: ["audience", "ttl"], needs: ["audience"] },
  "static-bearer": { takes: [], needs: [] },
  "static-header": { takes: ["headerName"], needs: ["headerName"] },
};
export const AUTH_FIELDS = { audience: "--audience", serviceAccount: "--service-account", scopes: "--scope", ttl: "--ttl-seconds", headerName: "--header-name" } as const;
export type AuthField = keyof typeof AUTH_FIELDS;

export const connectorArgs = {
  slug: Slug,
  audience: Schema.optionalKey(Text("--audience", 512)),
  serviceAccount: Schema.optionalKey(Text("--service-account", 256)),
  scopes: Repeated(Text("--scope", 256), "--scope", 8),
  ttl: Schema.optionalKey(IntText("--ttl-seconds", 30, 300)),
  headerName: Schema.optionalKey(Text("--header-name", 64)),
  hosts: Repeated(Text("--host", 253), "--host", CONNECTOR_HOSTS_MAX),
  methods: Repeated(Schema.Literals(CONNECTOR_METHODS), "--method", CONNECTOR_METHODS.length),
  prefixes: Repeated(PathText, "--path-prefix", CONNECTOR_PATHS_MAX),
  exact: Repeated(PathText, "--exact-path", CONNECTOR_PATHS_MAX),
  repos: Repeated(Repo, "--repo", CONNECTOR_REPOS_MAX),
  allRepos: Schema.Boolean,
  triggers: Repeated(Schema.Literals(DEMETER_RUN_TRIGGERS), "--trigger", DEMETER_RUN_TRIGGERS.length),
  allTriggers: Schema.Boolean,
  env: Repeated(EnvPair, "--env", CONNECTOR_ENV_MAX),
  kubeCluster: Schema.optionalKey(Text("--kube-cluster", 128)),
  kubeHost: Schema.optionalKey(Text("--kube-host", 253)),
  kubeNamespace: Schema.optionalKey(Text("--kube-namespace", 63)),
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

export const rawConnector = (slug: string | undefined, f: ConnectorFlags): Readonly<Record<string, unknown>> => ({
  slug,
  auth: f["--auth"],
  audience: f["--audience"],
  serviceAccount: f["--service-account"],
  scopes: f["--scope"],
  ttl: f["--ttl-seconds"],
  headerName: f["--header-name"],
  hosts: f["--host"],
  methods: f["--method"],
  prefixes: f["--path-prefix"],
  exact: f["--exact-path"],
  repos: f["--repo"].map((repo) => repo.toLowerCase()),
  allRepos: f["--all-repos"],
  triggers: f["--trigger"],
  allTriggers: f["--all-triggers"],
  env: f["--env"],
  kubeCluster: f["--kube-cluster"],
  kubeHost: f["--kube-host"],
  kubeNamespace: f["--kube-namespace"],
});

export interface SignIn {
  readonly audience?: string;
  readonly serviceAccount?: string;
  readonly scopes: ReadonlyArray<string>;
  readonly ttl?: string;
  readonly headerName?: string;
}

/** The sign-in fields the flags give, as the wire names them. */
export const givenAuth = (a: SignIn): Readonly<Record<string, unknown>> =>
  present({
    audience: a.audience,
    service_account_email: a.serviceAccount,
    scopes: a.scopes.length === 0 ? undefined : a.scopes,
    ttl_seconds: a.ttl === undefined ? undefined : Number(a.ttl),
    header_name: a.headerName,
  });

/** A whole sign-in from flags already checked against `AUTH_FLAGS`. */
export const authOf = (auth: AuthName, a: SignIn): { readonly kind: string; readonly [field: string]: unknown } => ({
  kind: auth.replace("-", "_"),
  ...(auth === "oidc-bearer" ? { ttl_seconds: 60 } : {}),
  ...givenAuth(a),
});

export const envOf = (pairs: ReadonlyArray<string>): Readonly<Record<string, string>> =>
  Object.fromEntries(pairs.map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]));
