/**
 * mandate-issue.ts — `eris mandate request | mint | revoke`:
 * the verbs that open a passkey root, attenuate a child handle and end a mandate.
 *
 *   eris mandate request --scope <sri>... [--expires <dur>] [--max-uses <n>] [--max-depth <n>] [--wait [--timeout <dur>]]
 *   eris mandate mint --scope <sri>... [--parent <mnd_ handle>] [--expires <dur>] [--max-uses <n>] [--max-depth <n>] [--session <id>]
 *   eris mandate revoke <mandate_id> [--mandate <mnd_ handle> [--session <id>]] [--invalidate]
 *
 * Each runs on `HeraCli.verb` over a `MandateAdapter` layer, the way `mandate use` does.
 *
 * Bearer handling: handles and claim tokens stay `Redacted` from the adapter to
 * `handoff.ts`, the one place either is printed (the verb's stdout payload). A claim is
 * never retried, since a lost answer may already have minted the handle: the next claim is
 * `mandate-already-claimed`. `--wait` therefore polls only while the answer is `pending`.
 *
 * Every argument a verb can refuse locally (scopes, bounds, `--timeout` without `--wait`,
 * `--invalidate`) is refused before the `eris login` layer is read, so a signed-out caller with a
 * bad argument gets `mandate-usage`, not `eris-login-required`.
 *
 * Exit status: 0 done; 2 `mandate-usage` (nothing sent); 3 precondition or refusal (not signed in,
 * missing/malformed handle, missing session, a service refusal, rate limited, unreachable, contract
 * mismatch, `--invalidate`), with empty stdout; 124 `--wait` ended before the signer approved.
 */

import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { ErisError, HeraCli, decodeResult, fn } from "@sibylline-labs/hera/cli";
import {
  MandateChildTerms,
  MandateId,
  MandateMaxDepth,
  MandateMaxUses,
  canonicalMandateScope,
  MandateRequestCreate,
  type MandatePrincipal,
  type MandateScope,
  type MandateSessionId,
} from "./wire";
import { ok, parseDuration } from "../../src/cli/gateway";
import {
  MandateAdapter,
  mandateInvalidateUnsupported,
  mandateRequestTimeout,
  toErisError,
  type MandateAdapterShape,
} from "./adapter";
import { emitBearerJson, emitBearerLine } from "./handoff";
import { mandateHandleFromInput, mandateParentFromInput, requireMandateHandle } from "./handle";
import { heraCtx } from "../../src/cli/gateway";
import { usageLine } from "./verbs";
import type { VerbContext } from "../../src/cli/gateway";
import {
  CanonicalScopeArg,
  hasSecretPrefix,
  safeSessionArg,
  liveLayer,
  readMandateArgs,
  resolveMandateSession,
  scrubDiagnostic,
  type MandateDeps,
  type MandateNow,
} from "./common";

/** The deps the issue verbs add over `MandateDeps`: a clock and a poll interval (tests). */
export interface MandateIssueDeps extends MandateDeps {
  /** Milliseconds since the epoch. */
  now?: MandateNow;
  /** `request --wait`'s poll interval in ms (default 2000). */
  pollMs?: number;
}

const POLL_MS = 2000;
/** A root's default life, a child's default life. */
const ROOT_EXPIRES = "24h";
const CHILD_EXPIRES = "1h";

const DURATION_HELP = "<n>s, <n>m or <n>h";
const DurationArg = Schema.String.check(Schema.isPattern(/^[1-9][0-9]*(s|m|h)$/, { expected: DURATION_HELP }));
const CountArg = Schema.String.check(Schema.isPattern(/^[0-9]{1,5}$/, { expected: "a whole number" }));

const REQUEST_HELP = `Usage: ${usageLine("mandate request")}

Ask a member to sign a passkey root for the scopes given. The request prints its id, the sign URL
the member opens, the one-time claim token and when it expires. With --wait the verb polls until
the member approves, then prints the minted mnd_ handle alone (capture it:
ERIS_MANDATE=$(eris mandate request --scope <sri> --wait)).

Flags:
  --scope <sri>          Required, repeatable. Canonical sr:us:mandate:<domain>:<action>[?k=v]
  --expires <dur>        Root lifetime once signed: ${DURATION_HELP} (default ${ROOT_EXPIRES})
  --max-uses <n>         Uses the whole tree may spend (default 1)
  --max-depth <n>        Hops it may still delegate (default 0, execute-only)
  --wait                 Poll for the handle and print it (sign URL goes to stderr)
  --timeout <dur>        With --wait, stop after ${DURATION_HELP} (default: the request's expiry)
  --output json          Without --wait: {request_id, sign_url, claim_token, expires_at}.
                         With --wait: {mandate_id, handle}.

A claim is never retried: if the answer is lost the handle is lost with it (request again).
The claim token and the handle are never written to stderr, logs or error messages.

Exit status: 0 printed; 2 invalid arguments (mandate-usage, nothing sent); 3 not signed in,
refused, rate limited, unreachable or contract mismatch, with no payload on stdout; 124 --wait
ended unsigned (mandate-request-timeout).
See docs/MANDATE.md.
`;

const MINT_HELP = `Usage: ${usageLine("mandate mint")}

Attenuate a parent handle into a child handle for a subagent or loop. The child is pinned to its
caller: the member behind an 'eris login' user token, or the presenting session for a service token
(the service says which). It can only narrow the parent (scope, uses,
depth, lifetime); the service refuses anything wider (mandate-widened). Prints the child mnd_
handle alone.

Flags:
  --scope <sri>          Required, repeatable. Canonical sr:us:mandate:<domain>:<action>[?k=v]
  --parent <handle>      The parent mnd_<org>_<secret> handle (default: ERIS_MANDATE)
  --expires <dur>        Child lifetime: ${DURATION_HELP} (default ${CHILD_EXPIRES})
  --max-uses <n>         Uses the child may spend (default 1)
  --max-depth <n>        Hops the child may still delegate (default 0)
  --session <id>         Presenting session id (default: session:<CLAUDE_CODE_SESSION_ID> or
                         session:<OPENCODE_SESSION_ID>)
  --output json          {mandate_id, handle, claims}

Exit status: 0 minted; 2 invalid arguments (mandate-usage); 3 not signed in, missing/malformed
handle, missing session, refused, rate limited, unreachable or contract mismatch.
See docs/MANDATE.md.
`;

const REVOKE_HELP = `Usage: ${usageLine("mandate revoke")}

End a mandate and every live child (mode=end). Nothing already spent is undone.

  <mandate_id>           The mandate to end (its public id, not a handle)
  --mandate <handle>     Revoke as the holder of this node or an ancestor (default: ERIS_MANDATE);
                         needs the presenting session. Without a handle the login's member revokes,
                         which the service allows an owner or the root's signer.
  --session <id>         Presenting session id for a holder revoke (default: session:<CLAUDE_CODE_SESSION_ID>)
  --invalidate           Refused (mandate-invalidate-unsupported): the service has no such mode
  --output json          {revoked: [<mandate_id>...]}

Prints one ended mandate id per line.

Exit status: 0 ended; 2 invalid arguments (mandate-usage); 3 not signed in, missing/malformed
handle, missing session, refused, rate limited, unreachable, contract mismatch or --invalidate.
See docs/MANDATE.md.
`;

const clock = (deps: MandateIssueDeps): MandateNow => deps.now ?? (() => Date.now());

const usageRefusal = (path: "mandate request" | "mandate mint" | "mandate revoke", what: string) =>
  ErisError.usage("mandate-usage", {
    what: `${path}: ${scrubDiagnostic(what)}`,
    fix: `Run 'eris ${path} --help' (${usageLine(path)}).`,
    docs: "docs/ERRORS.md#mandate-usage",
  });

type Verb = "mandate request" | "mandate mint" | "mandate revoke";

interface Terms {
  readonly exp: number;
  readonly maxUses: number;
  readonly maxDepth: number;
  /** Canonical, in the contract's key order: what the service stores and the signer sees. */
  readonly scopes: [MandateScope, ...MandateScope[]];
}

/**
 * The scopes (canonicalized, as `mandate use` does), `--max-uses`, `--max-depth` and `--expires` of a
 * request or a child, checked against the contract's bounds, or the usage error that names the flag.
 * Pure: it reads no login and sends nothing.
 */
function termsOf(
  path: "mandate request" | "mandate mint",
  flags: { scope: ReadonlyArray<string>; maxUses?: string | undefined; maxDepth?: string | undefined; expires?: string | undefined },
  nowMs: number,
  defaultExpires: string,
): Terms | ErisError {
  const scopes: MandateScope[] = [];
  for (const raw of flags.scope) {
    const canonical = hasSecretPrefix(raw) ? null : canonicalMandateScope(raw);
    if (canonical === null) return usageRefusal(path, "--scope is not a canonical sr:us:mandate:<domain>:<action>[?k=v] scope");
    scopes.push(canonical as MandateScope);
  }
  const [first, ...rest] = scopes;
  if (first === undefined) return usageRefusal(path, "--scope is required");
  const uses = decodeResult(MandateMaxUses, flags.maxUses === undefined ? 1 : Number(flags.maxUses));
  const depth = decodeResult(MandateMaxDepth, flags.maxDepth === undefined ? 0 : Number(flags.maxDepth));
  const lifeMs = parseDuration(flags.expires ?? defaultExpires);
  if (uses._tag !== "Success") return usageRefusal(path, "--max-uses must be a whole number from 1 to 10000");
  if (depth._tag !== "Success") return usageRefusal(path, "--max-depth must be a whole number from 0 to 16");
  if (lifeMs === null) return usageRefusal(path, `--expires must be ${DURATION_HELP}`);
  return { maxUses: uses.success, maxDepth: depth.success, exp: Math.floor((nowMs + lifeMs) / 1000), scopes: [first, ...rest] };
}

/** Print a refusal decided before any login is read, with the exit code the verb's failure block carries. */
function refuseEarly(path: Verb, err: ErisError, ctx: VerbContext, deps: MandateDeps): Promise<number> {
  return HeraCli.verb({
    name: `eris ${path}`,
    slug: "mandate-usage",
    handler: () =>
      fn("MandateCli.refuse")(function* () {
        return yield* err;
      })(),
  }).run(undefined, heraCtx(ctx, deps.cwd));
}

const RequestArgs = Schema.Struct({
  scope: Schema.NonEmptyArray(CanonicalScopeArg),
  expires: Schema.optionalKey(DurationArg),
  maxUses: Schema.optionalKey(CountArg),
  maxDepth: Schema.optionalKey(CountArg),
  wait: Schema.Boolean,
  timeout: Schema.optionalKey(DurationArg),
});

export async function runMandateRequest(args: string[], ctx: VerbContext, deps: MandateIssueDeps = {}): Promise<number> {
  const parsed = readMandateArgs("mandate request", args, ctx, REQUEST_HELP);
  if (Result.isFailure(parsed)) return parsed.failure;
  if (parsed.success === null) return 0;
  const f = parsed.success.flags;
  const now = clock(deps);
  const pollMs = deps.pollMs ?? POLL_MS;
  const wait = f["--wait"] === true;
  const raw = {
    scope: f["--scope"] ?? [],
    wait,
    ...(f["--expires"] !== undefined ? { expires: f["--expires"] } : {}),
    ...(f["--max-uses"] !== undefined ? { maxUses: f["--max-uses"] } : {}),
    ...(f["--max-depth"] !== undefined ? { maxDepth: f["--max-depth"] } : {}),
    ...(f["--timeout"] !== undefined ? { timeout: f["--timeout"] } : {}),
  };
  if (!wait && raw.timeout !== undefined) return refuseEarly("mandate request", usageRefusal("mandate request", "--timeout needs --wait"), ctx, deps);
  const terms = termsOf("mandate request", raw, now(), ROOT_EXPIRES);
  if (terms instanceof ErisError) return refuseEarly("mandate request", terms, ctx, deps);
  const body = decodeResult(MandateRequestCreate, { terms: { exp: terms.exp, max_depth: terms.maxDepth, max_uses: terms.maxUses, scopes: terms.scopes } });
  if (body._tag !== "Success") {
    return refuseEarly("mandate request", usageRefusal("mandate request", "the scopes, expiry, uses or depth are outside what a mandate allows"), ctx, deps);
  }
  const verb = HeraCli.verb({
    name: "eris mandate request",
    slug: "mandate-usage",
    args: RequestArgs,
    layer: liveLayer(ctx, deps),
    handler: (a, hctx) =>
      fn("MandateCli.request")(function* () {
        const api: MandateAdapterShape = yield* MandateAdapter.current;
        const opened = yield* Effect.mapError(api.requestRoot({ terms: body.success.terms }), toErisError);
        if (!a.wait) {
          if (hctx.isJson) {
            yield* emitBearerJson(hctx, {
              request_id: opened.requestId,
              sign_url: opened.signUrl,
              claim_token: opened.claimToken,
              expires_at: opened.expiresAt,
            });
          } else {
            yield* emitBearerLine(hctx, [opened.requestId, opened.signUrl, opened.claimToken, opened.expiresAt]);
            ok(`mandate request ${opened.requestId} opened; the signer opens ${opened.signUrl}`, ctx.stderr);
          }
          return;
        }
        ctx.stderr.write(`sign: ${opened.signUrl}\n`);
        const waitMs = a.timeout === undefined ? null : parseDuration(a.timeout);
        const deadline = Math.min(opened.expiresAt * 1000, waitMs === null ? Infinity : now() + waitMs);
        for (;;) {
          const claim = yield* Effect.mapError(api.claim({ requestId: opened.requestId, claimToken: opened.claimToken }), toErisError);
          if (claim._tag === "minted") {
            if (hctx.isJson) yield* emitBearerJson(hctx, { mandate_id: claim.mandateId, handle: claim.mandateHandle });
            else {
              yield* emitBearerLine(hctx, [claim.mandateHandle]);
              ok(`mandate ${claim.mandateId} minted from request ${opened.requestId}`, ctx.stderr);
            }
            return;
          }
          // Sleep the poll interval, or what is left of the wait when that is shorter; poll once more at the deadline, then stop.
          const remaining = deadline - now();
          if (remaining <= 0) return yield* mandateRequestTimeout(opened.requestId);
          yield* Effect.sleep(Duration.millis(Math.min(pollMs, remaining)));
        }
      })(),
  });
  return verb.run(raw, heraCtx(ctx, deps.cwd));
}

const MintArgs = Schema.Struct({
  scope: Schema.NonEmptyArray(CanonicalScopeArg),
  session: Schema.optionalKey(safeSessionArg()),
  expires: Schema.optionalKey(DurationArg),
  maxUses: Schema.optionalKey(CountArg),
  maxDepth: Schema.optionalKey(CountArg),
});

export async function runMandateMint(args: string[], ctx: VerbContext, deps: MandateIssueDeps = {}): Promise<number> {
  const parsed = readMandateArgs("mandate mint", args, ctx, MINT_HELP);
  if (Result.isFailure(parsed)) return parsed.failure;
  if (parsed.success === null) return 0;
  const f = parsed.success.flags;
  const parentRead = mandateParentFromInput(f, ctx.env);
  const now = clock(deps);
  const raw = {
    scope: f["--scope"] ?? [],
    ...(f["--session"] !== undefined ? { session: f["--session"] } : {}),
    ...(f["--expires"] !== undefined ? { expires: f["--expires"] } : {}),
    ...(f["--max-uses"] !== undefined ? { maxUses: f["--max-uses"] } : {}),
    ...(f["--max-depth"] !== undefined ? { maxDepth: f["--max-depth"] } : {}),
  };
  const terms = termsOf("mandate mint", raw, now(), CHILD_EXPIRES);
  if (terms instanceof ErisError) return refuseEarly("mandate mint", terms, ctx, deps);
  const childTerms = (principal: MandatePrincipal) =>
    decodeResult(MandateChildTerms, { exp: terms.exp, max_depth: terms.maxDepth, max_uses: terms.maxUses, scopes: terms.scopes, principal });
  // The bounds are the contract's whatever the principal is, so a stand-in principal proves them before any login is read.
  if (childTerms({ _tag: "session", session_id: "session:bounds" })._tag !== "Success") {
    return refuseEarly("mandate mint", usageRefusal("mandate mint", "the scopes, expiry, uses or depth are outside what a mandate allows"), ctx, deps);
  }
  const verb = HeraCli.verb({
    name: "eris mandate mint",
    slug: "mandate-usage",
    args: MintArgs,
    layer: liveLayer(ctx, deps),
    handler: (a, hctx) =>
      fn("MandateCli.mint")(function* () {
        const parentMandateHandle = yield* requireMandateHandle(parentRead, "mandate mint", "--parent or ERIS_MANDATE");
        const session = resolveMandateSession(a.session, ctx.env);
        if (session === null) {
          return yield* ErisError.precondition("mandate-session-required", {
            what: "mandate mint: no presenting session id is available (neither --session nor CLAUDE_CODE_SESSION_ID / OPENCODE_SESSION_ID)",
            fix: "Run inside a Claude Code / OpenCode session, or pass --session <id> (e.g. a CI run id).",
            docs: "docs/ERRORS.md#mandate-session-required",
          });
        }
        const api = yield* MandateAdapter.current;
        // A child is pinned to its caller: the member behind an 'eris login' user token, the session for a service token.
        const principal = yield* Effect.mapError(api.callerPrincipal(session), toErisError);
        const child = childTerms(principal);
        if (child._tag !== "Success") return yield* usageRefusal("mandate mint", "the scopes, expiry, uses or depth are outside what a mandate allows");
        const minted = yield* Effect.mapError(api.mintChild({ parentMandateHandle, session, child: child.success }), toErisError);
        if (hctx.isJson) yield* emitBearerJson(hctx, { mandate_id: minted.mandateId, handle: minted.mandateHandle, claims: minted.claims });
        else {
          yield* emitBearerLine(hctx, [minted.mandateHandle]);
          ok(`mandate ${minted.mandateId} minted (child of ${minted.claims.parent?.id ?? "?"}, expires ${minted.claims.exp})`, ctx.stderr);
        }
      })(),
  });
  return verb.run(raw, heraCtx(ctx, deps.cwd));
}

const RevokeArgs = Schema.Struct({
  id: MandateId,
  session: Schema.optionalKey(safeSessionArg()),
  invalidate: Schema.Boolean,
});

export async function runMandateRevoke(args: string[], ctx: VerbContext, deps: MandateIssueDeps = {}): Promise<number> {
  const parsed = readMandateArgs("mandate revoke", args, ctx, REVOKE_HELP);
  if (Result.isFailure(parsed)) return parsed.failure;
  if (parsed.success === null) return 0;
  const f = parsed.success.flags;
  const handleRead = mandateHandleFromInput(f, ctx.env);
  const [id = ""] = parsed.success.pos;
  if (f["--invalidate"] === true) return refuseEarly("mandate revoke", mandateInvalidateUnsupported(), ctx, deps);
  if (decodeResult(MandateId, id)._tag !== "Success") {
    return refuseEarly("mandate revoke", usageRefusal("mandate revoke", "<mandate_id> is a mandate's public id (a 26-character ULID), not a handle"), ctx, deps);
  }
  const verb = HeraCli.verb({
    name: "eris mandate revoke",
    slug: "mandate-usage",
    args: RevokeArgs,
    layer: liveLayer(ctx, deps),
    handler: (a, hctx) =>
      fn("MandateCli.revoke")(function* () {
        const api = yield* MandateAdapter.current;
        let holder: { mandateHandle: Redacted.Redacted<string>; session: MandateSessionId } | undefined;
        if (handleRead._tag !== "missing") {
          const mandateHandle = yield* requireMandateHandle(handleRead, "mandate revoke");
          const session = resolveMandateSession(a.session, ctx.env);
          if (session === null) {
            return yield* ErisError.precondition("mandate-session-required", {
              what: "mandate revoke: a holder revoke needs the presenting session (neither --session nor CLAUDE_CODE_SESSION_ID / OPENCODE_SESSION_ID)",
              fix: "Run inside a Claude Code / OpenCode session, or pass --session <id>.",
              docs: "docs/ERRORS.md#mandate-session-required",
            });
          }
          holder = { mandateHandle, session };
        }
        const ended = yield* Effect.mapError(api.revoke({ mandateId: a.id, ...(holder !== undefined ? { holder } : {}) }), toErisError);
        if (hctx.isJson) hctx.stdout(`${JSON.stringify({ revoked: ended })}\n`);
        else hctx.stdout(ended.map((id) => `${id}\n`).join(""));
        if (!hctx.isJson) ok(`mandate ${a.id} ended (${ended.length} node${ended.length === 1 ? "" : "s"})`, ctx.stderr);
      })(),
  });
  const raw = {
    id,
    invalidate: false, // --invalidate was refused above
    ...(f["--session"] !== undefined ? { session: f["--session"] } : {}),
  };
  return verb.run(raw, heraCtx(ctx, deps.cwd));
}
