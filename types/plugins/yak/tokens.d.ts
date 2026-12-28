/**
 * tokens.ts — `eris tokens ls|create|revoke`: an org's API tokens, managed
 * from the CLI. Loaded only when `eris tokens` dispatches (the manifest is
 * ./index.ts).
 *
 * The gateway answers `GET`/`POST /v1/org/tokens` and
 * `DELETE /v1/org/tokens/:id` for a signed-in member's bearer (the same routes
 * the dashboard's Settings > API Tokens page drives). `create` mints a service
 * token only: a user token comes from `eris login`'s device code, never from a
 * bearer. The admin-only mint, the scope check and the 3-free cap are the
 * server's; this file reports them.
 *
 * Invariants:
 *   - The plaintext secret is written to stdout exactly once, by `create`, as
 *     the only line in text mode and as the single minted body in JSON. It is
 *     never written to stderr, never inside a failure block, and never by `ls`
 *     or `revoke`.
 *   - Every response is parsed against a schema that drops unknown keys, so a
 *     field the server should not send (a hash, a secret) is never re-printed.
 *   - A failure block carries the status and the server's problem `code` only
 *     (when it is a snake_case word), never the response body.
 *   - Every failure is the §4 block on stderr, nothing on stdout, exit 1.
 *   - The bearer is read through `resolveOrgBearer` with the caller's cwd, so
 *     a repo that selects org B manages org B's tokens.
 */
import { type VerbContext } from "../../src/cli/plugin";
import { type AdminDeps } from "./yak-admin";
export type TokensSlug = "tokens-admin-required" | "tokens-expires-invalid" | "tokens-forbidden" | "tokens-id-required" | "tokens-invalid-spec" | "tokens-name-invalid" | "tokens-name-required" | "tokens-not-found" | "tokens-scope-invalid" | "tokens-scope-required" | "tokens-service-limit" | "tokens-unavailable" | "tokens-unknown-command";
export declare const TOKENS_USAGE = "Usage: eris tokens <command>\n\nCommands:\n  ls                                     List this org's tokens: id, name, kind, scope, created,\n                                         last used (never a secret)\n  create --name <name> --scope <p:a>...  Mint a service token; its sib_ secret is the only line on\n                                         stdout and is shown once. <p:a> is product:access\n                                         (access: read, write or admin); repeat --scope.\n                                         --expires <30d|90d|1y|instant> ends it then; without it\n                                         the token never expires.\n  revoke <id>                            Revoke a token\n\nCreating a service token needs an org admin's login ('eris login'); an org on the free tier\nholds at most 3 live service tokens. Run 'eris tokens <command> --help' for a command's flags.\n";
export declare function runTokens(args: string[], ctx: VerbContext, deps?: AdminDeps): Promise<number>;
