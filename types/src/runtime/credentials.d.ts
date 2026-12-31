/**
 * credentials.ts — the one place eris reads and writes the `eris login`
 * credential: `~/.eris/yaks.json` holding `{ url?, token?, orgs? }` at mode
 * 0600, and the resolvers every client that sends that bearer uses (`eris
 * yak`, `eris login`, `eris socrates`). Plugins reach it through the SDK
 * (src/cli/plugin.ts).
 *
 * One file holds a bearer per org. The top-level `{ url, token }` is the
 * DEFAULT org, the org a directory acts as when nothing selects another, and
 * it is what a single-org file already holds. `orgs` maps each other org's id
 * (the ULID inside its `sib_<org>_<secret>` bearer) to its own `{ url, token }`.
 * The org for a directory is `ERIS_ORG`, else `repo.org` in the nearest
 * `eris.yaml` that names one (up to the checkout root), else the default
 * (`resolveOrgSelection`). `selectOrgConfig` narrows the file to that org's
 * flat `{ url, token }`, so `resolveYaksBearer` and `resolveUrl` read one org
 * at a time, and `resolveOrgBearer` does both steps.
 *
 * Invariants:
 *   - A group- or world-readable file is refused before a byte of it is read,
 *     so a permissive file's token never reaches a log line or an error.
 *   - No failure message carries the token's value.
 *   - The URL resolves in one order, `--url` → `ERIS_YAKS_URL` → the file's
 *     `url` → `DEFAULT_YAKS_URL`, so every command sends the bearer to the same
 *     place (the `yaks-url-single-resolver` rule holds it).
 *   - The bearer leaves only as a `YaksBearer`, which carries its URL: an
 *     `ERIS_YAKS_TOKEN` bearer pairs with a URL someone named, never with
 *     `DEFAULT_YAKS_URL`, which only the `eris login` file's bearer may use (the
 *     type holds it; `yaks-token-single-resolver` holds the env read).
 *   - The bearer leaves `resolveOrgBearer` only for an `https:` URL, or `http:`
 *     on localhost, 127.0.0.1 or [::1], with no embedded userinfo, query
 *     string, fragment, or control characters (`login-url-refused` otherwise),
 *     whichever source named the URL, so no client sends it in cleartext or to
 *     a malformed target.
 *   - A selected org that holds no bearer fails closed (`org-not-signed-in`),
 *     never falling back to the default org's bearer; an `orgs` entry whose key
 *     is not its own token's org is dropped on read, so a key never routes
 *     another org's bearer.
 *   - Every function returns a typed outcome, `{ value }` or `{ reason, slug }`,
 *     and never throws.
 */
/** `{ value }` on success, `{ reason, slug }` on failure: `"reason" in outcome` tells them apart. */
export type CredentialOutcome<T, TSlug extends string> = {
    value: T;
} | {
    reason: string;
    slug: TSlug;
};
export declare function yaksConfigPath(home?: string): string;
/** One org's sign-in: the bearer and the endpoint it goes to. */
export type YaksOrgEntry = {
    url?: string;
    token?: string;
};
/** `url`/`token` are the default org; `orgs` keys every other org by its id. */
export type YaksFileConfig = {
    url?: string;
    token?: string;
    orgs?: Readonly<Record<string, YaksOrgEntry>>;
};
export declare function isOrgId(value: unknown): value is string;
/** The org a `sib_<org>_<secret>` bearer claims, or `null` for any other shape. The server checks the claim; here it only picks which slot the bearer lives in. */
export declare function tokenOrg(token: string | undefined): string | null;
/**
 * Read `~/.eris/yaks.json`. An ABSENT file is not an error — `{ value: {} }`
 * lets `ERIS_YAKS_TOKEN`/`ERIS_YAKS_URL` alone supply what's needed. A group-
 * or world-READABLE file is refused before a single byte of its content is
 * read: `fs.stat` runs, the mode bits are checked, and only then does
 * `fs.readFile` run — so a permissive file's token can never reach a log
 * line or an error message by construction, not by discipline.
 */
export declare function readYaksFileConfig(home?: string): Promise<CredentialOutcome<YaksFileConfig, "yak-config-permissive" | "yak-config-malformed">>;
/**
 * `readYaksFileConfig` for a caller that cannot await (a synchronous resolver
 * deep in a command): the same mode check before any byte is read, the same
 * parse, the same outcomes.
 */
export declare function readYaksFileConfigSync(home?: string): CredentialOutcome<YaksFileConfig, "yak-config-permissive" | "yak-config-malformed">;
/**
 * Replace `~/.eris/yaks.json` with `config`, whole. The temp file sits in the
 * same directory and is CREATED at 0600 (`wx`: it never exists readable, and
 * an existing path is never followed), then renamed over the destination, so
 * a reader sees the old file or the new one and never a half-written or
 * readable one. `~/.eris` is created 0700 when absent. The failure names the
 * path, never a field's value. Returns the path written.
 */
export declare function writeYaksFileConfig(config: YaksFileConfig, home?: string): Promise<CredentialOutcome<string, "yak-config-unwritable">>;
/** Where a Yaks endpoint lives when nothing names another one. */
export declare const DEFAULT_YAKS_URL = "https://api.sibylline.group";
/**
 * The one Yaks base URL resolver, for `eris login` and every yak client:
 * `--url` (the caller passes the flag's value) → `ERIS_YAKS_URL` env →
 * `yaks.json`'s `url` → `DEFAULT_YAKS_URL`. An empty value at any step falls
 * through to the next, so a URL always resolves; `source` says which step won.
 */
export type YaksUrlSource = "flag" | "env" | "config" | "default";
export declare function resolveUrl(fileConfig: YaksFileConfig, env?: Record<string, string | undefined>, flag?: string): {
    value: string;
    source: YaksUrlSource;
};
/** Where the bearer came from: `ERIS_YAKS_TOKEN`, or the `token` in `yaks.json`. */
export type YaksTokenSource = "env" | "config";
/**
 * The bearer and the URL it is sent to, resolved together. The `env` arm cannot
 * hold `urlSource: "default"`, so a token set for one endpoint is never sent
 * to the built-in host by omission.
 */
export type YaksBearer = {
    token: string;
    tokenSource: "config";
    url: string;
    urlSource: YaksUrlSource;
} | {
    token: string;
    tokenSource: "env";
    url: string;
    urlSource: Exclude<YaksUrlSource, "default">;
};
/** Which source would supply the bearer, without the bearer: `null` when none does. */
export declare function yaksTokenSource(fileConfig: YaksFileConfig, env?: Record<string, string | undefined>): YaksTokenSource | null;
/**
 * The one bearer resolver for every client that sends it: `ERIS_YAKS_TOKEN` →
 * `yaks.json`'s `token`, paired with `resolveUrl`'s URL. An env bearer with no
 * named URL fails `yak-url-unresolved` before any request. Neither failure
 * carries a token value; `fix` is the line a failure block prints.
 */
export declare function resolveYaksBearer(fileConfig: YaksFileConfig, env?: Record<string, string | undefined>, flag?: string): {
    value: YaksBearer;
} | {
    reason: string;
    slug: "eris-login-required" | "yak-url-unresolved";
    fix: string;
};
/** Which org surface a command acts on: `"default"` (`repo.org`) or `"tracker"` (`repo.tracker_org`, else `repo.org`). */
export type OrgSurface = "default" | "tracker";
/** Which org a directory acts as, and why: `ERIS_ORG`, `repo.org` / `repo.tracker_org` in a manifest (`path` names it, an `eris.config.ts` included), or the default. */
export type OrgSelection = {
    readonly org: string;
    readonly source: "env";
} | {
    readonly org: string;
    readonly source: "eris.yaml";
    readonly path: string;
    readonly field?: "repo.tracker_org";
} | {
    readonly org: null;
    readonly source: "default";
};
export type OrgSlug = "org-not-signed-in" | "org-selector-invalid" | "org-token-mismatch";
/** Why the bearer may not be sent to `url` (cleartext, non-URL, non-canonical slashes/whitespace, embedded userinfo, query string, fragment, or control characters), or `null` when it may. */
export declare function bearerUrlRefusal(url: string, label?: string): string | null;
/** The exit a failure slug carries: a signed-out machine is 3 in every verb, anything else a plain failure, 1. */
export declare function exitForSlug(slug: string): 1 | 3;
/** The slugs `resolveOrgBearer` names that keep their own `docs/ERRORS.md` heading in a verb that otherwise reads any other miss as a login to run. */
export declare const RESOLVER_OWN_HEADING_SLUGS: ReadonlySet<string>;
/** A refused selection; `fix` is the line a failure block prints. Never carries a token. */
export type OrgFailure = {
    reason: string;
    slug: OrgSlug;
    fix: string;
};
/**
 * The org this directory acts as: `ERIS_ORG` when set, else `repo.tracker_org`
 * (when `opts.surface === "tracker"` and set) or `repo.org` in the nearest
 * manifest (`eris.config.ts` or `eris.yaml`) at or above `cwd` that names one,
 * stopping at the enclosing checkout's root (a `.git` entry), the home
 * directory (its own manifest and everything above it are never read) and a
 * hard depth bound, else the default org. A manifest inside a `node_modules`
 * tree is a dependency's, never the repo's, so it is not read. A malformed id,
 * or a manifest on the walk that cannot be read or parsed, fails
 * `org-selector-invalid`: a broken manifest might be the one selecting an org,
 * so it is never skipped. So does a `.git` on the walk that cannot be
 * inspected: whether the walk has left the checkout is then unknown.
 */
export declare function resolveOrgSelection(env: Record<string, string | undefined>, cwd: string, home?: string, opts?: {
    readonly surface?: OrgSurface;
}): Promise<{
    value: OrgSelection;
} | OrgFailure>;
/** `resolveOrgSelection` for a synchronous caller: the same walk, the same outcomes. */
export declare function resolveOrgSelectionSync(env: Record<string, string | undefined>, cwd: string, home?: string, opts?: {
    readonly surface?: OrgSurface;
}): {
    value: OrgSelection;
} | OrgFailure;
/** One org's flat `{ url, token }` view of the file, ready for `resolveYaksBearer` / `resolveUrl`. */
export type OrgView = {
    readonly config: YaksFileConfig;
    readonly org: string | null;
    readonly isDefault: boolean;
};
/**
 * Narrow the file to the selected org. The default selection is the file's
 * top-level `{ url, token }`, exactly as a single-org file reads. A selected org
 * is the top-level entry when the default token is that org's, else its `orgs`
 * entry (taking the default's `url` when it holds none), else
 * `org-not-signed-in`: never the default org's bearer. With
 * `ERIS_YAKS_TOKEN` set, a selected org must be that token's own org
 * (`org-token-mismatch` otherwise, including a token whose org cannot be read).
 */
export declare function selectOrgConfig(file: YaksFileConfig, selection: OrgSelection, env?: Record<string, string | undefined>): {
    value: OrgView;
} | OrgFailure;
/**
 * The file after signing in with `token`: the default slot when the file has
 * no default yet, when either bearer's org cannot be read (a single-org file
 * behaves as it always has), or when `token` is the default org's; otherwise
 * the token's own `orgs` entry, leaving the default alone. `replaced` says the
 * slot already held a different bearer.
 */
export declare function addOrgLogin(file: YaksFileConfig, url: string, token: string): {
    config: YaksFileConfig;
    org: string | null;
    asDefault: boolean;
    replaced: boolean;
};
/** The file after signing the selected org out: the default's token goes (its url stays), or the org's entry. */
export declare function removeOrgLogin(file: YaksFileConfig, selection: OrgSelection): {
    config: YaksFileConfig;
    removed: boolean;
};
/** A resolved bearer plus the org it acts as and why that org was chosen. */
export type OrgBearer = YaksBearer & {
    readonly org: string | null;
    readonly isDefault: boolean;
    readonly selection: OrgSelection;
};
/**
 * The one bearer resolver for a command running in `cwd`: read the file,
 * choose the org (`resolveOrgSelection`), narrow to it (`selectOrgConfig`),
 * then `resolveYaksBearer` on that org's view, then refuse a URL the bearer
 * would cross in cleartext (`login-url-refused`), so no caller sends it there.
 * Every failure names its fix and carries no token.
 */
export declare function resolveOrgBearer(opts: {
    home: string;
    env: Record<string, string | undefined>;
    cwd: string;
    flag?: string;
    surface?: OrgSurface;
}): Promise<{
    value: OrgBearer;
} | {
    reason: string;
    slug: OrgSlug | "yak-config-permissive" | "yak-config-malformed" | "eris-login-required" | "yak-url-unresolved" | "login-url-refused";
    fix: string;
}>;
/**
 * The bearer a check run is reported with (src/cli/check-run.ts): `ERIS_CHECKS_TOKEN` when set, an
 * upload-only service token for CI, else `resolveOrgBearer`'s. The checks token takes the
 * `ERIS_YAKS_TOKEN` path, so it too is refused without a named URL, over cleartext, or for another org.
 */
export declare function resolveChecksBearer(opts: Parameters<typeof resolveOrgBearer>[0]): ReturnType<typeof resolveOrgBearer>;
