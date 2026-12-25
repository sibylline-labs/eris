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
import { ErisError, fn } from "@sibylline-labs/hera/cli";
import { CONNECTOR_AUTHS, type DemeterAdapterShape, type DemeterConnector, type DemeterConnectorSource, type DemeterConnectorView } from "./adapter";
import { type DemeterDeps, Repeated, usageError } from "./call";
import { AUTH_FIELDS, AUTH_FLAGS, type AuthField, authOf, connectorArgs, envOf, givenAuth, isStatic } from "./connector-args";
import { changeLine, changesOf, type DryRun, type Facts, NO_CHANGE } from "./edit";
import { readSecret } from "./secret";

const CLEARABLE = ["env", "kubeconfig", "scopes"] as const;

export const UpdateArgs = Schema.Struct({
  ...connectorArgs,
  auth: Schema.optionalKey(Schema.Literals(CONNECTOR_AUTHS)),
  clear: Repeated(Schema.Literals(CLEARABLE), "--clear", CLEARABLE.length),
  dryRun: Schema.Boolean,
  yes: Schema.Boolean,
}).check(
  Schema.makeFilter((a) => !(a.allRepos && a.repos.length > 0), { expected: "either --repo <owner/repo> or --all-repos" }),
  Schema.makeFilter((a) => !(a.allTriggers && a.triggers.length > 0), { expected: "either --trigger <kind> or --all-triggers" }),
  Schema.makeFilter(({ slug: _slug, dryRun: _dryRun, yes: _yes, ...fields }) => Object.values(fields).some((v) => (Array.isArray(v) ? v.length > 0 : v !== undefined && v !== false)), {
    expected: "at least one flag that names a change",
  }),
);
type Update = typeof UpdateArgs.Type;
type Rule = DemeterConnectorSource["rules"][number];
type Auth = DemeterConnectorSource["auth"];
type Projection = NonNullable<DemeterConnectorSource["projection"]>;

const refuse = (what: string): Effect.Effect<never, ErisError> => Effect.fail(usageError(`${what}; nothing was changed`, "demeter connectors update"));

function nextAuth(held: Auth, a: Update): Effect.Effect<Auth, ErisError> {
  const given = (Object.keys(AUTH_FIELDS) as AuthField[]).filter((field) => (field === "scopes" ? a.scopes.length > 0 : a[field] !== undefined));
  const clearScopes = a.clear.includes("scopes");
  if (a.auth === undefined && given.length === 0 && !clearScopes) return Effect.succeed(held);
  const heldName = CONNECTOR_AUTHS.find((name) => name.replace("-", "_") === held.kind);
  const auth = a.auth ?? heldName;
  if (auth === undefined) return refuse(`this eris does not know the connector's sign-in (${held.kind})`);
  const { takes, needs } = AUTH_FLAGS[auth];
  const stray = given.find((field) => !takes.includes(field)) ?? (clearScopes && !takes.includes("scopes") ? "scopes" : undefined);
  if (stray !== undefined) return refuse(`${AUTH_FIELDS[stray]} does not belong to the ${auth} sign-in`);
  if (auth !== heldName) {
    const missing = needs.filter((field) => !given.includes(field));
    return missing.length === 0 ? Effect.succeed(authOf(auth, a)) : refuse(`--auth ${auth} also needs ${missing.map((field) => AUTH_FIELDS[field]).join(" and ")}`);
  }
  const { scopes, ...rest } = held;
  return Effect.succeed({ ...rest, kind: held.kind, ...(scopes === undefined || clearScopes ? {} : { scopes }), ...givenAuth(a) });
}

function nextRules(held: ReadonlyArray<Rule>, a: Update): Effect.Effect<ReadonlyArray<Rule>, ErisError> {
  const applied = held.map((rule): Rule => {
    const { exact_paths, path_prefixes, ...rest } = rule;
    const paths =
      a.prefixes.length + a.exact.length > 0
        ? { ...(a.exact.length === 0 ? {} : { exact_paths: a.exact }), path_prefixes: a.prefixes }
        : { ...(exact_paths === undefined ? {} : { exact_paths }), path_prefixes };
    return { ...rest, host: rule.host, methods: a.methods.length === 0 ? rule.methods : a.methods, ...paths };
  });
  if (a.hosts.length === 0) return Effect.succeed(applied);
  const [first, ...others] = applied.map((rule) => ({ ...rule, host: "" }));
  const shared = first !== undefined && others.every((rule) => Bun.deepEquals(rule, first)) ? first : undefined;
  const rules: Rule[] = [];
  for (const host of a.hosts) {
    const kept = applied.find((rule) => rule.host === host);
    if (kept === undefined && shared === undefined) return refuse(`the connector's hosts differ in what they allow, so ${host} has none to copy: pass --method and a path, which then apply to every host`);
    rules.push(kept ?? { ...shared!, host });
  }
  return Effect.succeed(rules);
}

function nextProjection(held: Projection | undefined, rules: ReadonlyArray<Rule>, a: Update): Effect.Effect<Projection | undefined, ErisError> {
  const { env: heldEnv, kubeconfig: heldKube, ...rest } = held ?? {};
  const env = a.env.length > 0 ? envOf(a.env) : a.clear.includes("env") ? undefined : heldEnv;
  const base = a.clear.includes("kubeconfig") ? undefined : heldKube;
  const cluster_name = a.kubeCluster ?? base?.cluster_name;
  let kubeconfig = base;
  if (a.kubeCluster !== undefined || a.kubeHost !== undefined || a.kubeNamespace !== undefined) {
    const server_host = a.kubeHost ?? base?.server_host ?? (rules.length === 1 ? rules[0]!.host : undefined);
    if (cluster_name === undefined) return refuse("the connector writes no kubeconfig, so --kube-host and --kube-namespace need --kube-cluster");
    if (server_host === undefined) return refuse("--kube-cluster needs --kube-host when the connector has several hosts");
    kubeconfig = { ...base, cluster_name, server_host, ...(a.kubeNamespace === undefined ? {} : { default_namespace: a.kubeNamespace }) };
  }
  if (kubeconfig !== undefined && !rules.some((rule) => rule.host === kubeconfig.server_host)) {
    return refuse(`the kubeconfig's server ${kubeconfig.server_host} is not one of the connector's hosts: pass --kube-host, or --clear kubeconfig`);
  }
  const next = { ...rest, ...(env === undefined ? {} : { env }), ...(kubeconfig === undefined ? {} : { kubeconfig }) };
  return Effect.succeed(Object.keys(next).length === 0 ? undefined : next);
}

/** The body the edit sends: the connector as read, less what the server owns, with the named fields changed. */
const nextConnector = fn("Demeter.nextConnector")(function* (held: DemeterConnectorSource, a: Update) {
  const { connector_id: _id, has_secret: _has, secret_version: _sealed, version: _version, created_at: _created, updated_at: _updated, trust: _trust, secret: _secret, projection: heldProjection, ...spec } = held;
  const auth = yield* nextAuth(held.auth, a);
  const rules = yield* nextRules(held.rules, a);
  const projection = yield* nextProjection(heldProjection, rules, a);
  return {
    ...spec,
    auth,
    rules,
    ...(projection === undefined ? {} : { projection }),
    repos: a.allRepos ? ["*"] : a.repos.length > 0 ? a.repos : held.repos,
    triggers: a.allTriggers ? ["*"] : a.triggers.length > 0 ? a.triggers : held.triggers,
  };
});

export const pathsText = (rule: DemeterConnector["rules"][number]): string => [...(rule.exact_paths ?? []).map((path) => `=${path}`), ...rule.path_prefixes].join(",");

function factsOf(c: { readonly auth: Auth; readonly rules: ReadonlyArray<Rule>; readonly projection?: Projection; readonly repos: ReadonlyArray<string>; readonly triggers: ReadonlyArray<string> }): Facts {
  const { kind, ...auth } = c.auth;
  const under = (name: string, fields: object | undefined): Array<[string, unknown]> => Object.entries(fields ?? {}).map(([key, value]) => [`${name} ${key}`, value]);
  return new Map<string, unknown>([
    ["auth", kind],
    ...under("auth", auth),
    ...c.rules.map((rule): [string, unknown] => [`reaches ${rule.host}`, `${rule.methods.join(",")} ${pathsText(rule)}`]),
    ["repos", c.repos],
    ["triggers", c.triggers],
    ...under("env", c.projection?.env),
    ...under("kubeconfig", c.projection?.kubeconfig),
  ]);
}

type SecretPlan = NonNullable<DryRun["secret"]>;

/** What the replace does to the sealed secret, as the service decides it. */
function secretPlan(held: DemeterConnectorSource, next: string): SecretPlan {
  if (next === held.auth.kind && held.has_secret) return "kept";
  if (isStatic(next)) return held.has_secret && isStatic(held.auth.kind) ? "kept" : "needed";
  return held.has_secret ? "deleted" : "none";
}

export const secretText = (plan: SecretPlan, version: number): string =>
  ({
    none: "none",
    kept: `kept (v${version})`,
    needed: "needed: the new sign-in uses one and none is held, so it is read from stdin or a hidden prompt",
    deleted: `v${version} will be deleted for good: the new sign-in uses none`,
  })[plan];

/** A connector whose provider trusts it by name reads back with that trust. It is saved by now, so a failed read is not a failed write. */
export const withTrust = (api: DemeterAdapterShape, made: DemeterConnector): Effect.Effect<DemeterConnector | DemeterConnectorView, ErisError> =>
  isStatic(made.auth.kind) ? Effect.succeed(made) : api.getConnector(made.slug).pipe(Effect.orElseSucceed(() => made));

export const updateConnector = fn("DemeterCli.updateConnector")(function* (api: DemeterAdapterShape, a: Update, deps: DemeterDeps, note: (line: string) => void) {
  const held = yield* api.readConnector(a.slug);
  const next = yield* nextConnector(held, a);
  const changes = changesOf(factsOf(held), factsOf(next));
  const plan = secretPlan(held, next.auth.kind);
  if (changes.length === 0) note(NO_CHANGE);
  if (a.dryRun) return { dry_run: true, changes, secret: plan } satisfies DryRun;
  if (changes.length === 0) return yield* api.getConnector(a.slug);
  for (const change of changes) note(changeLine(change));
  if (plan !== "none") note(`secret: ${secretText(plan, held.secret_version)}`);
  if (plan === "deleted" && !a.yes) {
    return yield* ErisError.usage("demeter-usage", {
      what: `this edit deletes the sealed secret of connector ${a.slug}, which cannot be read back; nothing was changed`,
      fix: "Run it again with --yes to delete the secret, or keep a static --auth.",
      docs: "docs/ERRORS.md#demeter-usage",
    });
  }
  const secret = plan === "needed" ? yield* readSecret(deps.readSecret) : null;
  return yield* withTrust(api, yield* api.replaceConnector(a.slug, held.version, next, secret));
});
