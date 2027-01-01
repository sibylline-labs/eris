/**
 * handle.ts — the confined mandate-handle readers (`mnd_<org>_<secret>`): the one module of this plugin
 * that reads `ERIS_MANDATE`, `--mandate` or `--parent` raw, shape-checks it, wraps it in
 * `effect/Redacted`, and tests whether a text leaks a bearer without handing `Redacted.value` to any
 * caller (rules `mandate-handle-confined`, `mandate-handle-single-reader`). `eris gate skip|record
 * --mandate` reads its own in plugins/gate/mandate.ts.
 */

import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { ErisError } from "@sibylline-labs/hera/cli";
import { parseMandateHandle } from "./wire";
import { readEnv } from "../../src/cli/gateway";

/** The env var a session hands its handle in when it passes no `--mandate`. */
export const MANDATE_ENV = "ERIS_MANDATE";

/** Result of reading a mandate handle from `--mandate` or `ERIS_MANDATE`. */
export type MandateHandleRead =
  | {
      readonly _tag: "present";
      readonly mandateHandle: Redacted.Redacted<string>;
      /** The org the handle routes to (`mnd_<org>_…`): public, so a caller can refuse to send it to another org's gateway. */
      readonly orgId: string;
    }
  | { readonly _tag: "missing" }
  | { readonly _tag: "malformed" };

function readHandle(raw: string): MandateHandleRead {
  const parsed = parseMandateHandle(raw);
  return parsed === null ? { _tag: "malformed" } : { _tag: "present", mandateHandle: Redacted.make(raw), orgId: parsed.orgId };
}

/**
 * Read a `mnd_<org>_<secret>` handle from `--mandate` (takes precedence, even if empty) or
 * `ERIS_MANDATE`. The raw value is read, shape-checked and wrapped in `Redacted` only here
 * (rule `mandate-handle-confined`).
 */
export function mandateHandleFromInput(
  flags: { readonly "--mandate"?: string | undefined },
  env: Readonly<Record<string, string | undefined>>,
): MandateHandleRead {
  const flag = flags["--mandate"];
  const raw = flag !== undefined ? flag : readEnv(env, MANDATE_ENV);
  if (raw === undefined || raw === "") return { _tag: "missing" };
  return readHandle(raw);
}

/** Whether `--mandate` was passed at all, without reading its value. */
export const mandateFlagGiven = (flags: { readonly "--mandate"?: string | undefined }): boolean => flags["--mandate"] !== undefined;

/**
 * Read a `mnd_<org>_<secret>` handle from explicit `--mandate` only, ignoring ambient `ERIS_MANDATE`.
 * Used by `eris mandate policy set`, where an unrelated loop/gate handle in the environment must not
 * be sent as an `org:configure?surface=mandate` approval. Confined here (`mandate-handle-single-reader`).
 */
export function mandateFlagOnlyFromInput(flags: { readonly "--mandate"?: string | undefined }): MandateHandleRead {
  const flag = flags["--mandate"];
  if (flag === undefined || flag === "") return { _tag: "missing" };
  return readHandle(flag);
}

/**
 * Read the parent handle `eris mandate mint` attenuates from `--parent` (takes precedence, even if
 * empty) or `ERIS_MANDATE`. Shape-checked and wrapped in `Redacted` only here (rule
 * `mandate-handle-confined`).
 */
export function mandateParentFromInput(
  flags: { readonly "--parent"?: string | undefined },
  env: Readonly<Record<string, string | undefined>>,
): MandateHandleRead {
  const flag = flags["--parent"];
  const raw = flag !== undefined ? flag : readEnv(env, MANDATE_ENV);
  if (raw === undefined || raw === "") return { _tag: "missing" };
  return readHandle(raw);
}

/**
 * Resolve a `MandateHandleRead` into a redacted handle or a typed `ErisError` precondition failure.
 * `verb` and `where` name the caller in the refusal (default: `mandate use`, `--mandate or ERIS_MANDATE`).
 */
export function requireMandateHandle(
  read: MandateHandleRead,
  verb = "mandate use",
  where = "--mandate or ERIS_MANDATE",
): Effect.Effect<Redacted.Redacted<string>, ErisError> {
  if (read._tag === "missing") {
    return Effect.fail(
      ErisError.precondition("mandate-handle-missing", {
        what: `${verb}: no mandate handle was supplied in ${where}`,
        fix: `Pass the handle in ${where} and re-run.`,
        docs: "docs/ERRORS.md#mandate-handle-missing",
      }),
    );
  }
  if (read._tag === "malformed") {
    return Effect.fail(
      ErisError.precondition("mandate-handle-malformed", {
        what: `${verb}: the mandate handle is not a mnd_<org>_<secret> handle`,
        fix: `Pass the handle the mandate's holder gave you, unchanged, in ${where}.`,
        docs: "docs/ERRORS.md#mandate-handle-malformed",
      }),
    );
  }
  return Effect.succeed(read.mandateHandle);
}

/**
 * Whether `text` contains the raw handle or its 43-character secret suffix.
 * Confined here so no caller needs a second `Redacted.value` unwrap (`mandate-handle-confined`).
 */
export function containsMandateHandle(text: string, mandateHandle: Redacted.Redacted<string>): boolean {
  const raw = Redacted.value(mandateHandle);
  if (text.includes(raw)) return true;
  const parsed = parseMandateHandle(raw);
  return parsed !== null && text.includes(parsed.secret);
}

/** A mandate bearer's secret segment: the last 43 characters of `mnd_<org>_<secret>` or `mct_<secret>`. */
const SECRET_LEN = 43;

/**
 * Whether `text` contains any of `bearers` (an `mnd_` handle or an `mct_` claim token): the whole
 * value or its 43-character secret. The leak guard for a service answer, which may carry only the
 * one bearer it was built to return (`mandate-contract-mismatch` otherwise). Confined
 * here so no caller needs a second `Redacted.value` unwrap (`mandate-handle-confined`).
 */
export function containsBearer(text: string, bearers: ReadonlyArray<Redacted.Redacted<string>>): boolean {
  return bearers.some((bearer) => {
    const raw = Redacted.value(bearer);
    return text.includes(raw) || (raw.length >= SECRET_LEN && text.includes(raw.slice(-SECRET_LEN)));
  });
}

/** Whether a text holds anything shaped like a handle or claim token, for a reply read with no bearer to compare against. */
export const containsBearerShape = (text: string): boolean => /(?:mnd|mct)_[A-Za-z0-9_-]{26,}/i.test(text);
