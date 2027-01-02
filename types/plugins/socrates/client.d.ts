/**
 * client.ts — the one exchange every `eris socrates` verb that calls the
 * endpoint makes: the `eris login` url and bearer from the SDK's credential
 * resolvers, one POST, and a body read only through the route's decoder.
 *
 * Invariants:
 *   - The request body is whatever the caller parsed through the route's
 *     request schema; this module adds nothing to it. A GET carries a query
 *     and never a body, and the type of `SocratesCall` keeps the two apart.
 *   - A response body is read only through the route's decoder: a reply
 *     returns, a problem+json error becomes a failure block, and anything else
 *     is `socrates-bad-response`. No untyped JSON reaches a caller.
 *   - One request, no retry. The deadline covers the whole exchange, headers
 *     and body.
 *   - A failure is a slugged block on stderr and exit 1, with nothing on
 *     stdout. A 402's subscribe link is the block's `fix:` line. The one
 *     exception is an ambiguous Linear name (409 `linear_ref_ambiguous`): a
 *     `WARN` naming the candidates and exit 0, because the user's next step is
 *     to retype the name, not to repair anything.
 *   - Text a server sent is shown only after control characters are stripped;
 *     markdown keeps its newlines and tabs (`printableMarkdown`).
 */
import type * as Schema from "effect/Schema";
import { type OrgSlug, type VerbContext } from "../../src/cli/gateway";
import type { SocratesProblem } from "./socrates-contract.v1";
/** The `docs/ERRORS.md` slugs the socrates plugin raises (`tests/errors-doc.test.ts`). */
export type SocratesSlug = "socrates-unknown-verb" | "socrates-answers-invalid" | "socrates-flag-required" | "socrates-candidate-invalid" | "socrates-secret-detected" | "socrates-override-invalid" | "socrates-unreachable" | "socrates-not-entitled" | "socrates-refused" | "socrates-bad-response" | "socrates-not-a-repo" | "socrates-cursor-invalid" | "socrates-discover-invalid" | "socrates-repo-policy-invalid" | "socrates-repo-policy-looser" | "socrates-stamp-required" | "socrates-unfit-invalid" | "socrates-unfit-unsupported" | "socrates-evidence-file-invalid" | "socrates-evidence-invalid" | "socrates-policy-not-cached" | "socrates-ref-ambiguous" | "socrates-amend-invalid" | "socrates-amend-ignored" | "socrates-resolve-failed" | "socrates-export-refused" | "socrates-export-drifted" | "socrates-issue-no-project" | "socrates-dream-failed" | "socrates-dream-pending";
export interface SocratesDeps {
    home?: string;
    fetch?: typeof fetch;
    /** Where `discover` looks for the repo; the process's cwd when absent. */
    cwd?: string;
    /** What `--evidence-file <path>` reads; a file's text, `Bun.file(path).text()` when absent. */
    readFile?: (path: string) => Promise<string>;
    /** What `--evidence-file -` reads; all of `process.stdin` as text when absent. */
    readStdin?: () => Promise<string>;
    /** Whether stdin is a terminal, checked before `--evidence-file -` reads it; `process.stdin.isTTY` when absent. */
    isStdinTTY?: () => boolean;
    /** How `dream` waits between reads of a run; `Bun.sleep` when absent. */
    sleep?: (ms: number) => Promise<void>;
}
/** Drop control characters, so text a server sent cannot drive the terminal. */
export declare function printable(text: string): string;
/** The line that says the review Epic's verbosity cap holds a candidate, and until when, in UTC:
 *  `held by the verbosity cap until Nov-12 00:00Z`. */
export declare function heldLine(heldUntil: string): string;
/**
 * Drop control characters from markdown a server sent, keeping `\n` and `\t`. A carriage return
 * (alone or before a newline) becomes a newline, since a bare one rewrites the line it follows.
 */
export declare function printableMarkdown(text: string): string;
export declare function fail(ctx: VerbContext, slug: SocratesSlug | OrgSlug | "yak-config-permissive" | "yak-config-malformed" | "eris-login-required" | "yak-url-unresolved" | "login-url-refused", what: string, fix: string): never;
/** What every route call carries, whatever its method. */
interface SocratesCallBase<T> {
    path: string;
    /** The route's response union: its reply, or the gateway's problem+json. */
    decoder: Schema.Codec<T | SocratesProblem, unknown>;
    /** What the endpoint refused, for the failure line: "the candidate". */
    subject: string;
    /** The `fix:` line for a refusal that is neither 401 nor 402, by HTTP status. */
    refusalFix?: (status: number, problem: SocratesProblem) => string | undefined;
    /** A write that a `linear_ref_ambiguous` answer leaves undone is a failure, not the shared warning: the candidates ride the `fix:` line. */
    ambiguousFails?: boolean;
    /** The `fix:` line for a body that does not decode, by HTTP status. */
    badResponseFix?: (status: number) => string | undefined;
    /** How long to wait for the reply; 30 seconds when absent. */
    timeoutMs?: number;
    /** The `fix:` line when no reply arrives in time; the unreachable fix when absent. */
    timeoutFix?: string;
}
/** What one route sends and how its refusals read: a GET carries a query, a POST or PUT a body. */
export type SocratesCall<T> = (SocratesCallBase<T> & {
    method: "GET";
    query: Readonly<Record<string, string>>;
}) | (SocratesCallBase<T> & {
    /** The route's method; `POST` when absent. */
    method?: "POST" | "PUT";
    body: unknown;
});
/** One exchange's outcome: the route's reply, or the gateway's problem+json. */
export type SocratesOutcome<T> = {
    kind: "reply";
    reply: T;
} | {
    kind: "problem";
    problem: SocratesProblem;
};
/** The failure block for a refusal: the subscribe link, then a login, then the setting's link, then the route's own fix. */
export declare function refuse(ctx: VerbContext, problem: SocratesProblem, call: Pick<SocratesCallBase<unknown>, "subject" | "refusalFix" | "ambiguousFails">): never;
/** The endpoint's base url and the `eris login` bearer. */
export interface SocratesEndpoint {
    base: string;
    token: string;
}
/** The url and bearer `eris login` wrote (or ERIS_YAKS_URL / ERIS_YAKS_TOKEN); a failure block when none resolves. */
export declare function socratesEndpoint(ctx: VerbContext, deps: SocratesDeps): Promise<SocratesEndpoint>;
/**
 * Send the call (a POST unless the call says GET or PUT) with the endpoint's bearer and return the decoded outcome: the reply, or the gateway's refusal.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/socrates
 *   gated_by: srn:contract:olympus/object/token
 */
export declare function sendSocrates<T extends object>(ctx: VerbContext, deps: SocratesDeps, endpoint: SocratesEndpoint, call: SocratesCall<T>): Promise<SocratesOutcome<T>>;
/** `sendSocrates`, with a refusal printed as a failure block. */
export declare function postSocrates<T extends object>(ctx: VerbContext, deps: SocratesDeps, endpoint: SocratesEndpoint, call: SocratesCall<T>): Promise<T>;
export {};
