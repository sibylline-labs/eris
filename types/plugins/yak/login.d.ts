/**
 * login.ts — `eris login` and `eris logout`, loaded only when one dispatches
 * (the manifest is ./index.ts).
 *
 * `eris login` is an RFC 8628 device-authorization client. It starts a grant at
 * `<url>/v1/device/code`, shows the user code and the verification URI (and
 * opens a browser when it can), then polls `<url>/v1/device/token` until the
 * code is approved, denied or expired. The bearer it is handed goes into
 * `~/.eris/yaks.json`, the one file `eris yak` reads (./yak-identity.ts), with
 * the url beside it. The url comes from `resolveUrl`, the one resolver `eris
 * yak` also reads: `--url`, else `ERIS_YAKS_URL`, else the file's own `url`,
 * else `DEFAULT_YAKS_URL`, so there is always an endpoint (the parser refuses
 * an empty `--url`).
 *
 * The file holds one bearer per org (src/runtime/credentials.ts). A login to
 * the org already in the default slot, or a first login, fills the default
 * slot as it always has; a login to another org (the org inside the minted
 * `sib_<org>_…` bearer) is added beside it under `orgs`, and the default is
 * left alone. The file is read again after approval, just before the write,
 * so another login that finished while this one waited is merged, not lost.
 *
 * `eris logout` removes the token of the org this directory acts as (the
 * default unless `ERIS_ORG` or an `eris.yaml` `repo.org` selects another) and
 * keeps the default's url. It first asks the endpoint to revoke that token
 * (`DELETE /v1/org/tokens/self`, which revokes the bearer it is sent and takes no
 * id), then deletes it here whatever the answer. When the revoke is not
 * confirmed, the command warns that the token stays valid (`logout-not-revoked`).
 *
 * Invariants:
 *   - Neither the device code nor the bearer is ever written to stdout or
 *     stderr. The user code is the one value shown, and it is not a secret on
 *     its own.
 *   - Logout sends the stored bearer only to the url stored beside it (the built-in
 *     default when there is none), never to `ERIS_YAKS_URL`, and never sends or
 *     revokes `ERIS_YAKS_TOKEN`.
 *   - A grant that does not end approved writes nothing: the file is replaced
 *     once, after a token has been received, through `writeYaksFileConfig`
 *     (created 0600, renamed into place).
 *   - The poll interval only grows: `slow_down` raises it for every later poll
 *     (to the interval it carries, else by 5 s); a 429 waits out `retry-after`
 *     for one poll. The code's `expires_in` ends the loop locally even if the
 *     server never says `expired_token`.
 *   - Three error shapes are read: Hera's RFC 7807 problem+json (top-level
 *     `code` and `detail`; the gateway's 429 and 503), RFC 6749's
 *     `{error: "<code>"}` (every 400) and the legacy `{error: {code, message}}`. A 5xx or a dropped
 *     connection while polling is retried up to `MAX_TRANSIENT` times in a
 *     row, so a blip after the user approved does not throw the approval away.
 *   - Text from the server is shown only after control characters are
 *     stripped, so a response cannot drive the terminal.
 */
import { type VerbContext } from "../../src/cli/gateway";
/** The `docs/ERRORS.md` slugs this module raises (`tests/errors-doc.test.ts`). */
export type LoginSlug = "login-unreachable" | "login-refused" | "login-denied" | "login-expired" | "login-env-token-overrides" | "login-org-differs" | "login-org-mismatch" | "login-url-refused" | "logout-not-revoked";
export declare const LOGIN_USAGE = "Usage: eris login [--url <url>] [--org <id>] [--no-browser]\n\nSign this machine in with a device code: approve the code shown here in your\nbrowser, and the token is written to ~/.eris/yaks.json (mode 0600), where\n'eris yak' reads it. ERIS_YAKS_TOKEN, when set, still wins over the file.\n\nOne machine can be signed in to several orgs. The token belongs to the org\nyou are signed in to in the browser when you approve. The first login, or a\nlogin to the same org, is this machine's default org; a login to another org\nis added beside it. A repo acts as another org when its eris.yaml names it\n(repo: {org: <org id>}) or ERIS_ORG is set; 'eris whoami' shows which.\n\n  --org <id>     the org you expect to land on (the id 'eris whoami' prints):\n                 a login that ends in another org is refused and writes nothing\n  --url <url>    the endpoint (default: $ERIS_YAKS_URL, then the url\n                 already in ~/.eris/yaks.json, then https://api.sibylline.group)\n  --no-browser   print the link without trying to open a browser\n";
export declare const LOGOUT_USAGE = "Usage: eris logout\n\nRevoke the token of the org this directory acts as (the default org, unless\nERIS_ORG or the repo's eris.yaml selects another) and remove it from\n~/.eris/yaks.json, keeping the default org's url. The token is removed even when\nthe endpoint cannot be reached or refuses; it then stays valid, and logout says\nso: revoke it with 'eris tokens revoke <id>' (ids: 'eris tokens ls') after\nsigning in again, or under Settings > API Tokens.\n";
export interface LoginDeps {
    home?: string;
    /** The directory whose org selection applies; the process's cwd when absent. */
    cwd?: string;
    hostname?: () => string;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
    /** Open `url` in a browser, best effort. The default does so only when
     *  stderr is a terminal. */
    openBrowser?: (url: string) => Promise<void>;
    /** Run after the token is written and the success line printed; its outcome never changes the exit. */
    afterLogin?: (ctx: VerbContext) => Promise<void>;
}
/** True when `text` (raw, control/format-stripped, percent-decoded, or alphanumeric-compacted case-insensitively) carries a credential prefix or echoes any live secret or 10-char window of its secret body. */
export declare function containsSecretEcho(text: string, liveSecrets: readonly string[]): boolean;
/**
 * Parse and validate an RFC 8628 verification URI (`verification_uri` or `verification_uri_complete`):
 * permits `https:` (or `http:` on `localhost`, `127.0.0.1`, or `[::1]` only) with no control chars,
 * whitespace, backslashes, or embedded userinfo, while preserving query parameters.
 */
export declare function validateVerificationUri(raw: string): string | null;
export interface OpenBrowserOptions {
    readonly isTTY?: boolean;
    readonly platform?: NodeJS.Platform;
    readonly run?: (cmd: string[], cwd: string, timeoutMs: number, opts?: {
        readonly env?: Readonly<Record<string, string>>;
    }) => Promise<unknown>;
}
export declare function defaultOpenBrowser(url: string, env?: Readonly<Record<string, string | undefined>>, opts?: OpenBrowserOptions): Promise<void>;
export declare function runLogin(args: string[], ctx: VerbContext, deps?: LoginDeps): Promise<number>;
export declare function runLogout(args: string[], ctx: VerbContext, deps?: Pick<LoginDeps, "home" | "cwd">): Promise<number>;
