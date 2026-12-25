/**
 * connectors.ts: `eris demeter connectors <command>`, the outside services a run may call and how it signs in to each.
 *
 * Invariants:
 *  - A secret is read by `secret.ts` after the arguments decode and goes into one request body. No flag or operand takes
 *    one, and nothing prints one.
 *  - A connector covers every repo, or every kind of run, only when `--all-repos` or `--all-triggers` says so.
 *  - `test` prints its checks on stdout and exits 3 when one failed.
 */

import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type { ErisError } from "@sibylline-labs/hera/cli";
import type { VerbContext } from "../../src/cli/gateway";
import {
  CONNECTOR_AUTHS,
  CONNECTOR_ENV_MAX,
  CONNECTOR_HOSTS_MAX,
  CONNECTOR_METHODS,
  CONNECTOR_PATHS_MAX,
  CONNECTOR_REPOS_MAX,
  type DemeterAdapterShape,
  type DemeterConnector,
  type DemeterConnectorTest,
  type DemeterConnectorView,
  DEMETER_RUN_TRIGGERS,
  demeterConnectorTestFailed,
} from "./adapter";
import { call, type DemeterDeps, IntText, Repeated, Repo, rows, Text } from "./call";
import { readSecret } from "./secret";
import { readVerbArgs, type SubOf } from "./verbs";

const Slug = Schema.String.check(
  Schema.makeFilter((s: string) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s), { expected: "a connector name of lowercase letters, digits and inner hyphens, at most 63" }),
);
const PathText = Schema.String.check(Schema.makeFilter((s: string) => /^\/\S{0,1023}$/.test(s), { expected: "a path that starts with /" }));
const EnvPair = Schema.String.check(Schema.makeFilter((s: string) => /^[A-Z_][A-Z0-9_]{0,63}=/.test(s) && !s.includes("\n"), { expected: "--env as NAME=value, with NAME in capitals" }));

const isStatic = (auth: string): boolean => auth.startsWith("static-");

/** Which flags belong to which way of signing in: a flag for another is refused, not dropped. */
const AUTH_FLAGS: Readonly<Record<(typeof CONNECTOR_AUTHS)[number], { readonly takes: ReadonlyArray<string>; readonly needs: ReadonlyArray<string> }>> = {
  "gcp-wif": { takes: ["audience", "serviceAccount", "scopes"], needs: ["audience", "serviceAccount"] },
  "oidc-bearer": { takes: ["audience", "ttl"], needs: ["audience"] },
  "static-bearer": { takes: [], needs: [] },
  "static-header": { takes: ["headerName"], needs: ["headerName"] },
};
const AUTH_FIELDS = ["audience", "serviceAccount", "scopes", "ttl", "headerName"] as const;

const CreateArgs = Schema.Struct({
  slug: Slug,
  auth: Schema.Literals(CONNECTOR_AUTHS),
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
}).check(
  Schema.makeFilter((a) => AUTH_FLAGS[a.auth].needs.every((field) => a[field as (typeof AUTH_FIELDS)[number]] !== undefined), {
    expected: "--audience and --service-account for gcp-wif, --audience for oidc-bearer, --header-name for static-header",
  }),
  Schema.makeFilter((a) => AUTH_FIELDS.every((field) => AUTH_FLAGS[a.auth].takes.includes(field) || a[field] === undefined || (field === "scopes" && a.scopes.length === 0)), {
    expected: "only the sign-in flags its --auth takes",
  }),
  Schema.makeFilter((a) => a.hosts.length > 0 && a.methods.length > 0 && a.prefixes.length + a.exact.length > 0, { expected: "at least one --host, one --method, and one --path-prefix or --exact-path" }),
  Schema.makeFilter((a) => a.allRepos !== a.repos.length > 0, { expected: "either --repo <owner/repo> or --all-repos" }),
  Schema.makeFilter((a) => a.allTriggers !== a.triggers.length > 0, { expected: "either --trigger <kind> or --all-triggers" }),
  Schema.makeFilter((a) => (a.kubeCluster === undefined ? a.kubeHost === undefined && a.kubeNamespace === undefined : a.hosts.length === 1 || a.kubeHost !== undefined), {
    expected: "--kube-cluster with --kube-host or --kube-namespace, and --kube-host when there are several --host",
  }),
);

function authOf(a: typeof CreateArgs.Type): Readonly<Record<string, unknown>> {
  switch (a.auth) {
    case "gcp-wif":
      return { kind: "gcp_wif", audience: a.audience, service_account_email: a.serviceAccount, ...(a.scopes.length === 0 ? {} : { scopes: a.scopes }) };
    case "oidc-bearer":
      return { kind: "oidc_bearer", audience: a.audience, ttl_seconds: a.ttl === undefined ? 60 : Number(a.ttl) };
    case "static-bearer":
      return { kind: "static_bearer" };
    case "static-header":
      return { kind: "static_header", header_name: a.headerName };
  }
}

/** The connector a create posts, without its secret. */
function specOf(a: typeof CreateArgs.Type): Readonly<Record<string, unknown>> {
  const env = Object.fromEntries(a.env.map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]));
  const kubeconfig =
    a.kubeCluster === undefined ? undefined : { cluster_name: a.kubeCluster, server_host: a.kubeHost ?? a.hosts[0], ...(a.kubeNamespace === undefined ? {} : { default_namespace: a.kubeNamespace }) };
  const projection = { ...(a.env.length === 0 ? {} : { env }), ...(kubeconfig === undefined ? {} : { kubeconfig }) };
  return {
    slug: a.slug,
    auth: authOf(a),
    rules: a.hosts.map((host) => ({ host, methods: a.methods, ...(a.exact.length === 0 ? {} : { exact_paths: a.exact }), path_prefixes: a.prefixes })),
    ...(Object.keys(projection).length === 0 ? {} : { projection }),
    repos: a.allRepos ? ["*"] : a.repos,
    triggers: a.allTriggers ? ["*"] : a.triggers,
  };
}

// --- text renderings ---------------------------------------------------------------------------

const credential = (c: DemeterConnector): string => (c.auth.kind.startsWith("static_") ? `secret v${c.secret_version}` : "no stored secret");
const connectorRow = (c: DemeterConnector): string[] => [c.slug, c.auth.kind, credential(c), c.rules.map((rule) => rule.host).join(","), c.repos.join(","), c.triggers.join(",")];

const PROVIDER = /^\/\/iam\.googleapis\.com\/(projects\/\d+\/locations\/global\/workloadIdentityPools\/[a-z0-9-]+)\/providers\/([a-z0-9-]+)$/;
const ACCOUNT = /^[a-z0-9-]+@([a-z0-9-]+)\.iam\.gserviceaccount\.com$/;
const SUBJECT = /^org:([0-9A-HJKMNP-TV-Z]{26}):repo:(\*|[a-z0-9._/-]+):connector:([a-z0-9-]+)$/;

/**
 * The Google Cloud commands that make a `gcp_wif` connector's trust, one a line. The provider's condition names the org,
 * because every org shares the issuer. Empty when a value has an unexpected shape: no server text reaches a command
 * unless it matches.
 */
export function googleSetup(view: DemeterConnectorView): ReadonlyArray<string> {
  const provider = PROVIDER.exec(view.trust?.audience ?? "");
  const email = String(view.auth["service_account_email"] ?? "");
  const account = ACCOUNT.exec(email);
  const subjects = (view.trust?.subjects ?? []).map((subject) => SUBJECT.exec(subject));
  const issuer = view.trust?.issuer ?? "";
  const first = subjects[0];
  if (view.auth.kind !== "gcp_wif" || provider === null || account === null || first === undefined || !/^https:\/\/[a-z0-9./-]+$/.test(issuer)) return [];
  const pool = provider[1]!;
  const members: string[] = [];
  for (const subject of subjects) {
    if (subject === null) return [];
    members.push(subject[2] === "*" ? `principalSet://iam.googleapis.com/${pool}/attribute.connector_slug/${subject[3]}` : `principal://iam.googleapis.com/${pool}/subject/${subject[0]}`);
  }
  return [
    `gcloud services enable iam.googleapis.com sts.googleapis.com iamcredentials.googleapis.com --project="${account[1]}"`,
    `gcloud iam workload-identity-pools create "${pool}" --display-name="Demeter runs"`,
    `gcloud iam workload-identity-pools providers create-oidc "${pool}/providers/${provider[2]}" --issuer-uri="${issuer}" --attribute-mapping="google.subject=assertion.sub,attribute.connector_slug=assertion.connector_slug" --attribute-condition="assertion.org_id == '${first![1]}'"`,
    ...members.map((member) => `gcloud iam service-accounts add-iam-policy-binding "${email}" --project="${account[1]}" --role="roles/iam.workloadIdentityUser" --member="${member}"`),
  ];
}

const viewText = (view: DemeterConnectorView): string =>
  rows([
    ["name", view.slug],
    ["auth", view.auth.kind],
    ["credential", credential(view)],
    ...view.rules.map((rule) => ["reaches", rule.host, rule.methods.join(","), [...(rule.exact_paths ?? []).map((path) => `=${path}`), ...rule.path_prefixes].join(",")]),
    ["repos", view.repos.join(",")],
    ["triggers", view.triggers.join(",")],
    ...(view.trust === null ? [] : [["issuer", view.trust.issuer], ["audience", view.trust.audience], ...view.trust.subjects.map((subject) => ["subject", subject])]),
    ...googleSetup(view).map((line) => ["setup", line]),
  ]);

const testText = (result: DemeterConnectorTest): string => rows(result.checks.map((c) => [c.check, c.ok ? "ok" : "failed", c.error_code ?? "-", `${c.latency_ms}ms`]));

// --- the verbs -----------------------------------------------------------------------------------

/** Add the connector, then read it back: the read carries the trust an OIDC provider needs. */
const create = (api: DemeterAdapterShape, a: typeof CreateArgs.Type, deps: DemeterDeps): Effect.Effect<DemeterConnector | DemeterConnectorView, ErisError> => {
  const secret: Effect.Effect<Redacted.Redacted<string> | null, ErisError> = isStatic(a.auth) ? readSecret(deps.readSecret) : Effect.succeed(null);
  return secret.pipe(
    Effect.flatMap((held) => api.createConnector(specOf(a), held)),
    // The connector exists by now, so a failed read is not a failed create.
    Effect.flatMap((made) => (isStatic(a.auth) ? Effect.succeed(made) : api.getConnector(made.slug).pipe(Effect.orElseSucceed(() => made)))),
  );
};

async function runTest(rest: string[], ctx: VerbContext, deps: DemeterDeps): Promise<number> {
  const path = "demeter connectors test";
  const a = readVerbArgs(path, rest, ctx);
  if (a === null) return 0;
  return call(ctx, deps, {
    path,
    args: Schema.Struct({ slug: Slug, repo: Schema.optionalKey(Repo) }),
    raw: { slug: a.pos[0], repo: a.flags["--repo"]?.toLowerCase() },
    send: (api, p) => api.testConnector(p.slug, p.repo),
    text: testText,
    failed: (result, p) => {
      if (result.ok) return null;
      const check = result.checks.find((c) => !c.ok);
      return demeterConnectorTestFailed(p.slug, check?.check ?? "connector", check?.error_code ?? "unknown");
    },
  });
}

export async function runConnectors(sub: SubOf<"demeter connectors">, rest: string[], ctx: VerbContext, deps: DemeterDeps): Promise<number> {
  switch (sub) {
    case "list": {
      if (readVerbArgs("demeter connectors list", rest, ctx) === null) return 0;
      return call(ctx, deps, { path: "demeter connectors list", args: Schema.Struct({}), raw: {}, send: (api) => api.listConnectors(), text: (list) => rows(list.map(connectorRow)) });
    }
    case "get": {
      const a = readVerbArgs("demeter connectors get", rest, ctx);
      if (a === null) return 0;
      return call(ctx, deps, { path: "demeter connectors get", args: Schema.Struct({ slug: Slug }), raw: { slug: a.pos[0] }, send: (api, p) => api.getConnector(p.slug), text: viewText });
    }
    case "create": {
      const a = readVerbArgs("demeter connectors create", rest, ctx);
      if (a === null) return 0;
      const f = a.flags;
      return call(ctx, deps, {
        path: "demeter connectors create",
        args: CreateArgs,
        raw: {
          slug: a.pos[0],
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
        },
        send: (api, p) => create(api, p, deps),
        text: (made, note) => {
          note(`next: eris demeter connectors test ${made.slug}${made.repos[0] === "*" ? " --repo <owner/repo>" : ""}`);
          return "trust" in made ? viewText(made) : rows([connectorRow(made)]);
        },
      });
    }
    case "rotate-secret": {
      const a = readVerbArgs("demeter connectors rotate-secret", rest, ctx);
      if (a === null) return 0;
      return call(ctx, deps, {
        path: "demeter connectors rotate-secret",
        args: Schema.Struct({ slug: Slug }),
        raw: { slug: a.pos[0] },
        send: (api, p) => Effect.flatMap(readSecret(deps.readSecret), (secret) => api.rotateConnectorSecret(p.slug, secret)),
        text: (c) => rows([connectorRow(c)]),
      });
    }
    case "test":
      return runTest(rest, ctx, deps);
    case "delete": {
      const a = readVerbArgs("demeter connectors delete", rest, ctx);
      if (a === null) return 0;
      return call(ctx, deps, {
        path: "demeter connectors delete",
        args: Schema.Struct({ slug: Slug, yes: Schema.Literal(true) }),
        raw: { slug: a.pos[0], yes: a.flags["--yes"] },
        send: (api, p) => api.deleteConnector(p.slug),
        // Repeating a delete that answered `connector_busy` finds the connector gone: the state asked for, so exit 0.
        text: (r) => (r.deleted ? "deleted\n" : "already gone\n"),
      });
    }
  }
}
