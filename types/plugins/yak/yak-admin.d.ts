/**
 * yak-admin.ts — `eris yak status`, `eris yak discover` and `eris yak config
 * get|set`: an org's destination for its yaks, read and set from the CLI.
 * Loaded only when one of them dispatches (the manifest is ./index.ts).
 *
 * The server answers `GET /v1/yaks/status`, `GET /v1/yaks/discovery`, and
 * `GET`/`PUT /v1/yaks/config` (shapes: `eris/yak-contract`, admin.ts). An org
 * with no config accepts yaks and parks them, so these verbs are how an agent
 * gets from `eris login` to yaks that file.
 *
 * `eris yak ready` is the exception to the failure rule below: it is what a
 * coding agent's SessionStart hook runs, so it reports every state on stdout
 * and exits 0 (`Promise<0>`), stderr empty.
 *
 * Invariants:
 *   - Unlike `eris yak issue|suggest|fatal`, every failure here (`ready` aside) is the §4
 *     block on stderr, nothing on stdout, exit 1: a config command that
 *     reported success it did not have leaves the org parked.
 *   - Under `--output json` stdout is the server's body, bare: the status, the
 *     discovery, the config read, or the stored config a set answered.
 *   - `config set` sends only the keys it was given. A name is resolved to its
 *     Linear id against discovery (a team by id, key or name; a project, state
 *     or label by id or name), case-insensitively, and must match exactly one.
 *     Every value resolves through discovery, a UUID included, so a set never
 *     stores an id the workspace does not list (or a group label, which Linear
 *     will not apply). `none` clears a project or state, and the labels.
 *   - The server replaces a map or object whole, so `config set` merges a verb
 *     label or a vendor project or state over the stored value before it sends
 *     it. A write by another admin between that read and the PUT is overwritten.
 *   - The bearer is read through the SDK's resolvers, the ones `eris yak` uses,
 *     and is never written to either stream.
 *   - One request at a time, each bounded by `ADMIN_TIMEOUT_MS` over the whole
 *     exchange, headers and body.
 */
import { type VerbContext } from "../../src/cli/gateway";
import { YakStatus } from "../../packages/yak-contract/src/index";
import * as Schema from "effect/Schema";
export type YakAdminSlug = "yak-admin-required" | "yak-admin-unavailable" | "yak-team-not-found" | "yak-linear-disconnected" | "yak-config-invalid" | "yak-config-set-empty" | "yak-config-no-match" | "yak-config-bad-value" | "yak-discover-unknown-kind";
/** Where an admin can set the destination without the CLI: the dashboard's
 *  page (the eris-yaks skill gives its full address). */
export declare const DASH_CONFIG_PAGE = "the dashboard's /yak/config page";
export interface AdminDeps {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    home?: string;
    /** The directory whose `eris.yaml` selects the org; the process's cwd when absent. */
    cwd?: string;
}
export interface Failure {
    slug: string;
    what: string;
    fix?: string;
}
export type Outcome<T> = {
    ok: true;
    value: T;
} | {
    ok: false;
    failure: Failure;
};
export interface Endpoint {
    url: string;
    token: string;
}
export declare function resolveEndpoint(env: Record<string, string | undefined>, home: string, cwd: string): Promise<Outcome<Endpoint>>;
/**
 * The problem body's `code`: top level (RFC 7807, as Hera sends it), else the legacy `{error: {code}}`
 * shape. A code that is not a short snake_case word is dropped, so a server cannot put text of its
 * choosing (escape sequences, a credential) into a failure block; the refusal then maps to its
 * status's generic slug.
 */
export declare function problemCode(body: unknown): string | undefined;
/** One bounded request; the body parsed against `schema`. */
export declare function request<S extends Schema.Top>(ep: Endpoint, method: "GET" | "PUT" | "POST" | "DELETE", path: string, schema: S, deps: AdminDeps, body?: unknown, refuse?: (status: number, code: string | undefined, target: string) => Failure): Promise<Outcome<S["Type"]>>;
/** Where the verbs write: the payload, the block, the exit code. */
export declare function fail(ctx: VerbContext, failure: Failure): number;
export declare function emitJson(ctx: VerbContext, value: unknown): number;
/** Columns, two spaces apart, the last unpadded. */
export declare function table(rows: readonly (readonly string[])[]): string;
export declare const home: (ctx: VerbContext, deps: AdminDeps) => string;
/** The org's status, or null when it could not be read: the parked-yak check
 *  after a submit (./yak.ts) calls it and stays silent on null. */
/**
 * The org's intake status.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/yak
 *   gated_by: srn:contract:olympus/object/token
 */
export declare function readStatus(url: string, token: string, deps: AdminDeps): Promise<YakStatus | null>;
/** `GET /v1/org/me`: the caller's member and org, read through the same bounded request as the admin verbs. Fields beyond the three named pass through untouched, so `--output json` can print the body as-is. */
declare const OrgMe: Schema.StructWithRest<Schema.Struct<{
    readonly orgId: Schema.String;
    readonly memberId: Schema.String;
    readonly role: Schema.String;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export type OrgMe = typeof OrgMe.Type;
/**
 * The signed-in org.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/org
 *   gated_by: srn:contract:olympus/object/token
 */
export declare function readOrgMe(url: string, token: string, deps: AdminDeps): Promise<Outcome<OrgMe>>;
export declare function runStatus(args: string[], ctx: VerbContext, deps?: AdminDeps): Promise<number>;
/** `eris --output json yak ready`. `configured` and `last_filed_issue_identifier`
 *  are null when the status was not read; `fix` is null only when ready. */
export interface YakReadiness {
    ready: boolean;
    signed_in: boolean;
    endpoint: "ok" | "refused" | "unreachable" | "skipped";
    configured: boolean | null;
    last_filed_issue_identifier: string | null;
    fix: string | null;
}
export declare function runReady(args: string[], ctx: VerbContext, deps?: AdminDeps): Promise<0>;
export declare function runDiscover(args: string[], ctx: VerbContext, deps?: AdminDeps): Promise<number>;
export declare function runConfigGet(args: string[], ctx: VerbContext, deps?: AdminDeps): Promise<number>;
export declare function runConfigSet(args: string[], ctx: VerbContext, deps?: AdminDeps): Promise<number>;
export {};
