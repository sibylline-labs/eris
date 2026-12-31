/**
 * mandate-common.ts — what every `eris mandate <verb>` shares: the test
 * seams, the diagnostic scrubber, the scope and session argument schemas, the presenting-session
 * resolver, the `eris login` layer and the argument-refusal wrapper.
 *
 * Invariants:
 *  - Diagnostics scrub `mnd_`/`mct_` tokens and flatten newlines, so an argument error never echoes
 *    a bearer a caller pasted into the wrong flag.
 *  - No bearer is read here: handles come from `handle.ts`, claim tokens never from argv.
 */

import { homedir } from "node:os";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as Layer from "effect/Layer";
import { ErisError, decodeResult } from "@sibylline-labs/hera/cli";
import { MandateSessionId, canonicalMandateScope } from "./wire";
import { readEnv, renderFailureBlock, sanitizeDisplay } from "../../src/cli/gateway";
import { MandateAdapter, gatewayMandate, loginBearer } from "./adapter";
import { loginLayer } from "../../src/cli/gateway";
import { readVerbArgs, usageLine, type VerbPath } from "./verbs";
import type { VerbContext } from "../../src/cli/gateway";

export interface MandateDeps {
  /** A `MandateAdapter` layer to run on instead of the `eris login` gateway (tests). */
  layer?: Layer.Layer<MandateAdapter>;
  /** Working directory override for org selection (`repo.org` in nearest `eris.yaml`). */
  cwd?: string;
  /** Fetch override for the live gateway adapter (tests). */
  fetchImpl?: typeof globalThis.fetch;
}


/** A clock the wait loops read, in ms (tests). */
export type MandateNow = () => number;

export const hasSecretPrefix = (s: string): boolean => /(?:mnd|mct)_/i.test(s);

/** Scrub `mnd_`/`mct_` tokens and flatten newlines/control chars so diagnostics stay single-line and handle-free. */
export function scrubDiagnostic(text: string): string {
  return sanitizeDisplay(text)
    .replace(/[\r\n]+/g, " ")
    .replace(/(?:mnd|mct)_[A-Za-z0-9_-]+/gi, "[REDACTED]");
}

export const CanonicalScopeArg = Schema.String.check(
  Schema.makeFilter((s: string) => canonicalMandateScope(s) !== null && !hasSecretPrefix(s), {
    expected: "a canonical sr:us:mandate:<domain>:<action>[?k=v] scope",
  }),
);

export const safeSessionArg = () =>
  MandateSessionId.check(
    Schema.makeFilter((s: string) => !hasSecretPrefix(s), {
      expected: "a MandateSessionId without a mandate handle or claim token",
    }),
  );

/**
 * Resolve the presenting session id for a mandate use: `--session` if given,
 * else `session:${CLAUDE_CODE_SESSION_ID}`, else `session:${OPENCODE_SESSION_ID}`
 * (matching `eris gate skip` so both derive the same single-session lock key).
 * Validates against `MandateSessionId`, rejects any `mnd_`/`mct_` secret prefix,
 * and returns `null` when absent or invalid.
 */
export function resolveMandateSession(
  flagSession: MandateSessionId | undefined,
  env: Readonly<Record<string, string | undefined>>,
): MandateSessionId | null {
  if (flagSession !== undefined) return hasSecretPrefix(flagSession) ? null : flagSession;
  const claudeId = readEnv(env, "CLAUDE_CODE_SESSION_ID");
  const candidate =
    claudeId !== undefined && claudeId !== ""
      ? `session:${claudeId}`
      : (() => {
          const opencodeId = readEnv(env, "OPENCODE_SESSION_ID");
          return opencodeId !== undefined && opencodeId !== "" ? `session:${opencodeId}` : undefined;
        })();
  if (candidate === undefined || hasSecretPrefix(candidate)) return null;
  const decoded = decodeResult(MandateSessionId, candidate);
  return decoded._tag === "Success" ? decoded.success : null;
}

export function liveLayer(ctx: Pick<VerbContext, "env">, deps: MandateDeps): Layer.Layer<MandateAdapter, ErisError> {
  if (deps.layer !== undefined) return deps.layer;
  const home = readEnv(ctx.env, "HOME") ?? homedir();
  const cwd = deps.cwd ?? process.cwd();
  return loginLayer(
    ctx.env,
    home,
    (login) => gatewayMandate({ baseUrl: login.url, auth: loginBearer(login.token), fetch: deps.fetchImpl }),
    cwd,
    { surface: "tracker" },
  );
}


type ReadArgs<P extends VerbPath> = NonNullable<ReturnType<typeof readVerbArgs<P>>>;

/**
 * `readVerbArgs` for a mandate-spending verb: an argument error is scrubbed and written as a `slug`
 * (default `mandate-usage`) failure block, and the failure carries exit 2 (nothing was sent).
 * `success` is null after `--help`.
 */
export function readMandateArgs<P extends VerbPath>(
  path: P,
  args: string[],
  ctx: VerbContext,
  help: string,
  slug = "mandate-usage",
): Result.Result<ReadArgs<P> | null, number> {
  let refusal: string | null = null;
  const parsed = Result.try(() =>
    readVerbArgs(path, args, ctx, {
      help,
      refuse: (e, what) => {
        refusal = scrubDiagnostic(what);
        // Stop readVerbArgs ahead of its exit-1 raw diagnostic; caught by Result.try below.
        throw e;
      },
    }),
  );
  if (Result.isFailure(parsed)) {
    ctx.stderr.write(
      renderFailureBlock(
        {
          slug,
          what: `${path}: ${refusal ?? "invalid arguments"}`,
          fix: `Run 'eris ${path} --help' (${usageLine(path)}).`,
          docs: `docs/ERRORS.md#${slug}`,
        },
        ctx.erisDir,
      ),
    );
    return Result.fail(2);
  }
  return Result.succeed(parsed.success as ReadArgs<P> | null);
}
