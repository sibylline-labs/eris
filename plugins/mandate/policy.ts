/**
 * policy.ts — `eris mandate policy get|set`: read and update the org's mandate policy.
 *
 *   eris mandate policy get [--output json]
 *   eris mandate policy set (--file <path> | <field-flags>...) [--expected-version <n>] [--dry-run]
 *                           [--mandate <mnd_ handle>] [--session <id>] [--no-wait] [--no-open] [--timeout <dur>]
 *                           [--output json]
 *
 * Invariants:
 *  - Tightening (or non-widening) saves succeed directly on `PUT /v1/mandates/policy` for org admins.
 *  - Widening saves receive `403 policy_widening_requires_passkey` and hand off to a browser passkey
 *    ceremony (`POST /v1/mandates/requests` for `sr:us:mandate:org:configure?surface=mandate` ->
 *    `GET /v1/mandates/requests/:id/claim` -> single resend `PUT /v1/mandates/policy`), never bypassing approval.
 *  - Ambient `ERIS_MANDATE` is intentionally ignored; only an explicit `--mandate` flag is read
 *    (through `mandateFlagOnlyFromInput` in `handle.ts`) and kept `Redacted` until the single unwrap in `gateway.ts`.
 *  - `sign_url` is strictly validated against the expected `https:` origin and `/mandate/requests/`
 *    prefix (no userinfo, query, or fragment) before printing or launching a browser.
 *  - Never silently retries a mutation or drops `expected_version` on `409 policy_version_conflict`.
 *
 * Exit status: 0 done; 2 `mandate-usage` (nothing sent); 3 precondition/refusal; 124 approval wait timed out.
 */

import { readFileSync } from "node:fs";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { decodeResult, ErisError, fn, HeraCli } from "@sibylline-labs/hera/cli";
import {
  browserEnv,
  buildMandateRequestContext,
  heraCtx,
  info,
  ok,
  parseDuration,
  readEnv,
  renderFailureBlock,
  spawnDetached,
  type VerbContext,
} from "../../src/cli/gateway";
import { MandateAdapter, mandateContractMismatch, mandateRequestTimeout, toErisError } from "./adapter";
import {
  hasSecretPrefix,
  liveLayer,
  type MandateDeps,
  type MandateNow,
  readMandateArgs,
  resolveMandateSession,
  safeSessionArg,
  scrubDiagnostic,
} from "./common";
import { containsBearerShape, mandateFlagGiven, mandateFlagOnlyFromInput, requireMandateHandle } from "./handle";
import { groupArgs, usageLine, type VerbPath } from "./verbs";
import {
  MandateBrowserMode,
  MandateMaxDepth,
  MandateMaxUses,
  MandateOrgPolicy,
  MandatePolicyExpSeconds,
  type MandatePolicyBounds,
  type MandatePolicySaved,
  type MandatePolicyView,
  type MandateScope,
  type MandateSessionId,
} from "./wire";

/** The single-use scope required by `PUT /v1/mandates/policy` when widening. */
export const MANDATE_CONFIGURE_SCOPE = "sr:us:mandate:org:configure?surface=mandate" as MandateScope;

const DEFAULT_SIGN_URL_ORIGIN = "https://dash.sibylline.group";
const DEFAULT_POLL_MS = 2_000;
const APPROVAL_TTL_DEFAULT_S = 300;
const APPROVAL_TTL_MIN_S = 60;
const APPROVAL_TTL_MAX_S = 3_600;

export interface MandatePolicyDeps extends MandateDeps {
  /** Clock in milliseconds since the epoch (tests). */
  now?: MandateNow;
  /** Poll interval in ms for passkey approval handoff (default 2000). */
  pollMs?: number;
  /** Custom sleep for deterministic poll tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Expected `https:` origin for `sign_url` validation (tests; default https://dash.sibylline.group). */
  signUrlOrigin?: string;
  /** Override stderr TTY detection for auto-open browser tests. */
  isTTY?: () => boolean;
  /** Override platform detection for auto-open browser tests. */
  platform?: NodeJS.Platform;
  /** Intercept browser launch in tests. */
  openBrowser?: (url: string, env: Record<string, string>) => void | Promise<void>;
  /** Supply stdin content for `--file -` in tests. */
  stdinText?: () => string;
}

const POLICY_USAGE = `Usage: eris mandate policy <command>

Read and update the org's mandate policy.

Commands:
  get [--output json]           Show ceilings, defaults, browser rules and version history
  set [flags] [--output json]   Save a new policy (widening hands off to passkey approval)

See docs/MANDATE.md.
`;

const POLICY_GET_HELP = `Usage: ${usageLine("mandate policy get")}

Show the org's mandate policy ceilings, defaults, browser mode/deny rules and
version history. Reading spends nothing, and ERIS_MANDATE is ignored.

  --output json          {version, saved_at, policy: {ceilings, defaults, browser_mode, browser_deny}, history}

Exit status: 0 printed; 2 invalid arguments (mandate-usage); 3 not signed in, refused,
unreachable or contract mismatch.
See docs/MANDATE.md.
`;

const POLICY_SET_HELP = `Usage: ${usageLine("mandate policy set")}

Save the org's mandate policy. Tightening succeeds directly for org admins;
widening requires a passkey-signed sr:us:mandate:org:configure?surface=mandate
approval and automatically hands off to the browser unless --no-wait or --mandate
is given. Ambient ERIS_MANDATE is ignored.

Input (pass --file OR one or more field flags):
  --file <path>                Full MandateOrgPolicy JSON file (or '-' for stdin)
  --ceiling-exp <dur|unset>    Ceiling expiry (<n>s|<n>m|<n>h, integer seconds, or unset)
  --ceiling-max-depth <n|unset> Ceiling delegation depth (0-16, or unset)
  --ceiling-max-uses <n|unset> Ceiling uses (1-10000, or unset)
  --default-exp <dur|unset>    Default expiry (<n>s|<n>m|<n>h, integer seconds, or unset)
  --default-max-depth <n|unset> Default delegation depth (0-16, or unset)
  --default-max-uses <n|unset> Default uses (1-10000, or unset)
  --browser-mode <mode>        Browser policy mode: off, audit, or enforce
  --browser-deny <entry>       Browser deny entry (repeatable; replaces the list)
  --clear-browser-deny         Empty browser_deny

Execution & approval:
  --expected-version <n>       Optimistic concurrency version (default: current version)
  --dry-run                    Print the candidate policy without saving
  --mandate <mnd_ handle>      Explicit pre-minted approval handle (no browser handoff)
  --session <id>               Presenting session id
  --no-wait                    Refuse widening immediately (mandate-policy-widening-requires-passkey)
  --no-open                    Print the sign URL without auto-opening a browser
  --timeout <dur>              Approval wait limit: 60s to 3600s (default 5m)
  --output json                {version, widened, reasons, use_id} (or {dry_run, expected_version, policy})

Exit status: 0 saved; 2 invalid arguments (mandate-usage); 3 not signed in, refused,
version conflict, unreachable or contract mismatch; 124 passkey approval timed out.
See docs/MANDATE.md.
`;

const yn = (v: boolean): string => (v ? "yes" : "no");
const row = (field: string, ...values: ReadonlyArray<string | number>): string => [field, ...values].join("\t");

function usageRefusal(path: VerbPath, what: string): ErisError {
  return ErisError.usage("mandate-usage", {
    what: `${path}: ${scrubDiagnostic(what)}`,
    fix: `Run 'eris ${path} --help' (${usageLine(path)}).`,
    docs: "docs/ERRORS.md#mandate-usage",
  });
}

function refuseEarly(path: VerbPath, err: ErisError, ctx: VerbContext, deps: MandateDeps): Promise<number> {
  return HeraCli.verb({
    name: `eris ${path}`,
    slug: "mandate-usage",
    handler: () =>
      fn("MandateCli.refuse")(function* () {
        return yield* err;
      })(),
  }).run(undefined, heraCtx(ctx, deps.cwd));
}

function policyFieldLines(p: MandateOrgPolicy): string[] {
  return [
    row("browser_mode", p.browser_mode),
    row("browser_deny", p.browser_deny.length === 0 ? "none" : p.browser_deny.join(",")),
    row("ceiling.exp_seconds", p.ceilings.exp_seconds ?? "unset"),
    row("ceiling.max_depth", p.ceilings.max_depth ?? "unset"),
    row("ceiling.max_uses", p.ceilings.max_uses ?? "unset"),
    row("default.exp_seconds", p.defaults.exp_seconds ?? "unset"),
    row("default.max_depth", p.defaults.max_depth ?? "unset"),
    row("default.max_uses", p.defaults.max_uses ?? "unset"),
  ];
}

/** Text rendering for `eris mandate policy get`. */
export function policyGetLines(view: MandatePolicyView): string[] {
  return [
    row("version", view.version),
    row("saved_at", view.saved_at ?? "-"),
    ...policyFieldLines(view.policy),
    ...view.history.map((h) =>
      row("history", h.version, h.saved_at, h.saved_by, h.widened ? "widened" : "tightened", h.use_id ?? "-", h.reasons.length === 0 ? "-" : h.reasons.join("; ")),
    ),
  ];
}

/** Text rendering for `eris mandate policy set`. */
export function policySavedLines(saved: MandatePolicySaved): string[] {
  return [
    row("version", saved.version),
    row("widened", yn(saved.widened)),
    row("use_id", saved.use_id ?? "-"),
    ...saved.reasons.map((r) => row("reason", r)),
  ];
}

// --- argument parsing helpers --------------------------------------------------------------------

type FieldPatch<T> = { readonly kind: "set"; readonly value: T } | { readonly kind: "unset" };

interface PolicyFieldEdits {
  readonly ceilingExp?: FieldPatch<number>;
  readonly ceilingMaxDepth?: FieldPatch<number>;
  readonly ceilingMaxUses?: FieldPatch<number>;
  readonly defaultExp?: FieldPatch<number>;
  readonly defaultMaxDepth?: FieldPatch<number>;
  readonly defaultMaxUses?: FieldPatch<number>;
  readonly browserMode?: MandateOrgPolicy["browser_mode"];
  readonly browserDeny?: readonly string[];
}

function parseExpPatch(raw: string, flag: string): FieldPatch<number> | ErisError {
  if (raw === "unset") return { kind: "unset" };
  if (/^[1-9][0-9]*$/.test(raw)) {
    const n = Number(raw);
    const decoded = decodeResult(MandatePolicyExpSeconds, n);
    if (decoded._tag === "Success") return { kind: "set", value: decoded.success };
  }
  const ms = parseDuration(raw);
  if (ms !== null) {
    const secs = Math.floor(ms / 1000);
    const decoded = decodeResult(MandatePolicyExpSeconds, secs);
    if (decoded._tag === "Success") return { kind: "set", value: decoded.success };
  }
  return usageRefusal("mandate policy set", `${flag} must be <n>s|<n>m|<n>h, a positive integer number of seconds, or 'unset'`);
}

function parseBoundedPatch(raw: string, flag: string, schema: typeof MandateMaxDepth | typeof MandateMaxUses, desc: string): FieldPatch<number> | ErisError {
  if (raw === "unset") return { kind: "unset" };
  if (!/^(?:0|[1-9][0-9]*)$/.test(raw)) return usageRefusal("mandate policy set", `${flag} must be ${desc}, or 'unset'`);
  const decoded = decodeResult(schema, Number(raw));
  if (decoded._tag !== "Success") return usageRefusal("mandate policy set", `${flag} must be ${desc}, or 'unset'`);
  return { kind: "set", value: decoded.success };
}

function applyBounds(base: MandatePolicyBounds, exp?: FieldPatch<number>, depth?: FieldPatch<number>, uses?: FieldPatch<number>): MandatePolicyBounds {
  const nextExp = exp === undefined ? base.exp_seconds : exp.kind === "unset" ? undefined : exp.value;
  const nextDepth = depth === undefined ? base.max_depth : depth.kind === "unset" ? undefined : depth.value;
  const nextUses = uses === undefined ? base.max_uses : uses.kind === "unset" ? undefined : uses.value;
  return {
    ...(nextExp !== undefined ? { exp_seconds: nextExp } : {}),
    ...(nextDepth !== undefined ? { max_depth: nextDepth } : {}),
    ...(nextUses !== undefined ? { max_uses: nextUses } : {}),
  };
}

function applyPolicyEdits(base: MandateOrgPolicy, edits: PolicyFieldEdits): MandateOrgPolicy {
  return {
    ceilings: applyBounds(base.ceilings, edits.ceilingExp, edits.ceilingMaxDepth, edits.ceilingMaxUses),
    defaults: applyBounds(base.defaults, edits.defaultExp, edits.defaultMaxDepth, edits.defaultMaxUses),
    browser_mode: edits.browserMode ?? base.browser_mode,
    browser_deny: edits.browserDeny !== undefined ? [...edits.browserDeny] : [...base.browser_deny],
  };
}

function readPolicyFile(filePath: string, deps: MandatePolicyDeps): MandateOrgPolicy | ErisError {
  let rawText: string;
  try {
    rawText = filePath === "-" ? (deps.stdinText ? deps.stdinText() : readFileSync(0, "utf8")) : readFileSync(filePath, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return usageRefusal("mandate policy set", `cannot read --file ${filePath}: ${msg}`);
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText) as unknown;
  } catch {
    return usageRefusal("mandate policy set", `--file ${filePath} is not valid JSON`);
  }
  const decoded = Schema.decodeUnknownResult(MandateOrgPolicy, { onExcessProperty: "error" })(parsedJson);
  if (decoded._tag !== "Success") {
    return usageRefusal("mandate policy set", `--file ${filePath} does not match MandateOrgPolicy ({ceilings, defaults, browser_mode, browser_deny})`);
  }
  if (containsBearerShape(JSON.stringify(decoded.success))) {
    return usageRefusal("mandate policy set", `--file ${filePath} must not contain a mandate handle or claim token`);
  }
  return decoded.success;
}

// --- browser passkey handoff helpers -------------------------------------------------------------

function validateSignUrl(signUrl: string, expectedOrigin: string): boolean {
  let parsed: URL;
  let expected: URL;
  try {
    parsed = new URL(signUrl);
    expected = new URL(expectedOrigin);
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" &&
    expected.protocol === "https:" &&
    parsed.origin === expected.origin &&
    parsed.username === "" &&
    parsed.password === "" &&
    parsed.search === "" &&
    parsed.hash === "" &&
    parsed.pathname.startsWith("/mandate/requests/")
  );
}

const nonEmptyEnv = (env: VerbContext["env"], key: string): boolean => (readEnv(env, key)?.trim() ?? "") !== "";

function canAutoOpenBrowser(env: VerbContext["env"], platform: NodeJS.Platform): boolean {
  if (nonEmptyEnv(env, "SSH_CONNECTION") || nonEmptyEnv(env, "SSH_CLIENT") || nonEmptyEnv(env, "SSH_TTY")) return false;
  if (platform === "linux" && !nonEmptyEnv(env, "DISPLAY") && !nonEmptyEnv(env, "WAYLAND_DISPLAY")) return false;
  return true;
}

function browserCommand(url: string, platform: NodeJS.Platform): readonly string[] | null {
  if (platform === "darwin") return ["open", url];
  if (platform === "linux") return ["xdg-open", url];
  return null;
}

const openApprovalBrowser = fn("MandatePolicy.openApprovalBrowser")(function* (
  url: string,
  noOpen: boolean,
  ctx: VerbContext,
  deps: MandatePolicyDeps,
): Effect.fn.Return<void> {
  if (noOpen) return;
  const tty = deps.isTTY !== undefined ? deps.isTTY() : Boolean(process.stderr.isTTY);
  if (!tty) return;
  const platform = deps.platform ?? process.platform;
  if (!canAutoOpenBrowser(ctx.env, platform)) return;
  const env = browserEnv(ctx.env);
  if (deps.openBrowser !== undefined) {
    yield* Effect.promise(() => Promise.resolve().then(() => deps.openBrowser!(url, env)).catch(() => undefined));
    return;
  }
  const cmd = browserCommand(url, platform);
  if (cmd === null) return;
  spawnDetached(cmd, { env });
});

// --- handlers ------------------------------------------------------------------------------------

async function runPolicyGet(args: string[], ctx: VerbContext, deps: MandatePolicyDeps): Promise<number> {
  const parsed = readMandateArgs("mandate policy get", args, ctx, POLICY_GET_HELP);
  if (Result.isFailure(parsed)) return parsed.failure;
  if (parsed.success === null) return 0;
  const verb = HeraCli.verb({
    name: "eris mandate policy get",
    slug: "mandate-usage",
    layer: liveLayer(ctx, deps),
    handler: (_a, hctx) =>
      fn("MandateCli.policyGet")(function* () {
        const api = yield* MandateAdapter.current;
        const view = yield* Effect.mapError(api.getPolicy(), toErisError);
        hctx.stdout(hctx.isJson ? `${JSON.stringify(view)}\n` : `${policyGetLines(view).join("\n")}\n`);
      })(),
  });
  return verb.run(undefined, heraCtx(ctx, deps.cwd));
}

const PolicySetArgs = Schema.Struct({
  session: Schema.optionalKey(safeSessionArg()),
});

async function runPolicySet(args: string[], ctx: VerbContext, deps: MandatePolicyDeps): Promise<number> {
  const parsed = readMandateArgs("mandate policy set", args, ctx, POLICY_SET_HELP);
  if (Result.isFailure(parsed)) return parsed.failure;
  if (parsed.success === null) return 0;
  const f = parsed.success.flags;

  // Validate --timeout if provided.
  let ttlS = APPROVAL_TTL_DEFAULT_S;
  if (f["--timeout"] !== undefined) {
    const ms = parseDuration(f["--timeout"]);
    const secs = ms === null ? NaN : Math.floor(ms / 1000);
    if (!Number.isSafeInteger(secs) || secs < APPROVAL_TTL_MIN_S || secs > APPROVAL_TTL_MAX_S) {
      return refuseEarly(
        "mandate policy set",
        usageRefusal("mandate policy set", `--timeout must be between ${APPROVAL_TTL_MIN_S}s and ${APPROVAL_TTL_MAX_S}s (<n>s|<n>m|<n>h)`),
        ctx,
        deps,
      );
    }
    ttlS = secs;
  }

  // Validate --expected-version if provided.
  let explicitExpectedVersion: number | undefined;
  if (f["--expected-version"] !== undefined) {
    const rawVer = f["--expected-version"];
    if (!/^(?:0|[1-9][0-9]*)$/.test(rawVer) || !Number.isSafeInteger(Number(rawVer))) {
      return refuseEarly("mandate policy set", usageRefusal("mandate policy set", "--expected-version must be a non-negative integer"), ctx, deps);
    }
    explicitExpectedVersion = Number(rawVer);
  }

  const fileFlag = f["--file"];
  const browserDenyFlag = f["--browser-deny"];
  const clearBrowserDeny = f["--clear-browser-deny"] === true;
  const hasFieldFlags =
    f["--ceiling-exp"] !== undefined ||
    f["--ceiling-max-depth"] !== undefined ||
    f["--ceiling-max-uses"] !== undefined ||
    f["--default-exp"] !== undefined ||
    f["--default-max-depth"] !== undefined ||
    f["--default-max-uses"] !== undefined ||
    f["--browser-mode"] !== undefined ||
    (browserDenyFlag !== undefined && browserDenyFlag.length > 0) ||
    clearBrowserDeny;

  if (fileFlag !== undefined && hasFieldFlags) {
    return refuseEarly(
      "mandate policy set",
      usageRefusal("mandate policy set", "--file cannot be combined with individual policy field flags"),
      ctx,
      deps,
    );
  }
  if (fileFlag === undefined && !hasFieldFlags) {
    return refuseEarly(
      "mandate policy set",
      usageRefusal("mandate policy set", "pass --file <path> or at least one policy field flag to change"),
      ctx,
      deps,
    );
  }
  if (clearBrowserDeny && browserDenyFlag !== undefined && browserDenyFlag.length > 0) {
    return refuseEarly("mandate policy set", usageRefusal("mandate policy set", "--browser-deny and --clear-browser-deny cannot be combined"), ctx, deps);
  }

  let filePolicy: MandateOrgPolicy | undefined;
  let fieldEdits: PolicyFieldEdits | undefined;
  if (fileFlag !== undefined) {
    const loaded = readPolicyFile(fileFlag, deps);
    if (loaded instanceof ErisError) return refuseEarly("mandate policy set", loaded, ctx, deps);
    filePolicy = loaded;
  } else {
    const edits: {
      ceilingExp?: FieldPatch<number>;
      ceilingMaxDepth?: FieldPatch<number>;
      ceilingMaxUses?: FieldPatch<number>;
      defaultExp?: FieldPatch<number>;
      defaultMaxDepth?: FieldPatch<number>;
      defaultMaxUses?: FieldPatch<number>;
      browserMode?: MandateOrgPolicy["browser_mode"];
      browserDeny?: readonly string[];
    } = {};
    if (f["--ceiling-exp"] !== undefined) {
      const r = parseExpPatch(f["--ceiling-exp"], "--ceiling-exp");
      if (r instanceof ErisError) return refuseEarly("mandate policy set", r, ctx, deps);
      edits.ceilingExp = r;
    }
    if (f["--ceiling-max-depth"] !== undefined) {
      const r = parseBoundedPatch(f["--ceiling-max-depth"], "--ceiling-max-depth", MandateMaxDepth, "an integer from 0 to 16");
      if (r instanceof ErisError) return refuseEarly("mandate policy set", r, ctx, deps);
      edits.ceilingMaxDepth = r;
    }
    if (f["--ceiling-max-uses"] !== undefined) {
      const r = parseBoundedPatch(f["--ceiling-max-uses"], "--ceiling-max-uses", MandateMaxUses, "an integer from 1 to 10000");
      if (r instanceof ErisError) return refuseEarly("mandate policy set", r, ctx, deps);
      edits.ceilingMaxUses = r;
    }
    if (f["--default-exp"] !== undefined) {
      const r = parseExpPatch(f["--default-exp"], "--default-exp");
      if (r instanceof ErisError) return refuseEarly("mandate policy set", r, ctx, deps);
      edits.defaultExp = r;
    }
    if (f["--default-max-depth"] !== undefined) {
      const r = parseBoundedPatch(f["--default-max-depth"], "--default-max-depth", MandateMaxDepth, "an integer from 0 to 16");
      if (r instanceof ErisError) return refuseEarly("mandate policy set", r, ctx, deps);
      edits.defaultMaxDepth = r;
    }
    if (f["--default-max-uses"] !== undefined) {
      const r = parseBoundedPatch(f["--default-max-uses"], "--default-max-uses", MandateMaxUses, "an integer from 1 to 10000");
      if (r instanceof ErisError) return refuseEarly("mandate policy set", r, ctx, deps);
      edits.defaultMaxUses = r;
    }
    if (f["--browser-mode"] !== undefined) {
      const modeRes = decodeResult(MandateBrowserMode, f["--browser-mode"]);
      if (modeRes._tag !== "Success") {
        return refuseEarly("mandate policy set", usageRefusal("mandate policy set", "--browser-mode must be off, audit, or enforce"), ctx, deps);
      }
      edits.browserMode = modeRes.success;
    }
    if (clearBrowserDeny) {
      edits.browserDeny = [];
    } else if (browserDenyFlag !== undefined && browserDenyFlag.length > 0) {
      for (const entry of browserDenyFlag) {
        if (entry.trim() === "" || /[\u0000-\u001F\u007F-\u009F]/.test(entry) || hasSecretPrefix(entry)) {
          return refuseEarly(
            "mandate policy set",
            usageRefusal("mandate policy set", "--browser-deny entries must be non-empty, control-free strings holding no bearer"),
            ctx,
            deps,
          );
        }
      }
      edits.browserDeny = browserDenyFlag;
    }
    fieldEdits = edits;
  }

  const dryRun = f["--dry-run"] === true;
  const noWait = f["--no-wait"] === true;
  const noOpen = f["--no-open"] === true;
  const explicitMandate = mandateFlagGiven(f);
  const handleRead = explicitMandate ? mandateFlagOnlyFromInput(f) : ({ _tag: "missing" } as const);

  const nowMs = deps.now ?? (() => Date.now());
  const pollMs = deps.pollMs ?? DEFAULT_POLL_MS;
  const expectedOrigin = deps.signUrlOrigin ?? DEFAULT_SIGN_URL_ORIGIN;

  const verb = HeraCli.verb({
    name: "eris mandate policy set",
    slug: "mandate-usage",
    args: PolicySetArgs,
    layer: liveLayer(ctx, deps),
    handler: (a, hctx) =>
      fn("MandateCli.policySet")(function* () {
        const api = yield* MandateAdapter.current;

        // Read current policy when applying field edits, or when --expected-version is omitted.
        let candidate: MandateOrgPolicy;
        let expectedVersion: number;
        if (filePolicy !== undefined && explicitExpectedVersion !== undefined) {
          candidate = filePolicy;
          expectedVersion = explicitExpectedVersion;
        } else {
          const current = yield* Effect.mapError(api.getPolicy(), toErisError);
          candidate = filePolicy !== undefined ? filePolicy : applyPolicyEdits(current.policy, fieldEdits!);
          expectedVersion = explicitExpectedVersion ?? current.version;
        }

        if (dryRun) {
          if (hctx.isJson) {
            hctx.stdout(`${JSON.stringify({ dry_run: true, expected_version: expectedVersion, policy: candidate })}\n`);
          } else {
            hctx.stdout(`${[row("expected_version", expectedVersion), ...policyFieldLines(candidate)].join("\n")}\n`);
            info("dry-run: no changes sent", ctx.stderr);
          }
          return;
        }

        const emitSaved = (saved: MandatePolicySaved) => {
          if (hctx.isJson) {
            hctx.stdout(`${JSON.stringify(saved)}\n`);
          } else {
            hctx.stdout(`${policySavedLines(saved).join("\n")}\n`);
            ok(`mandate policy saved (version ${saved.version}, ${saved.widened ? "widened" : "tightened"})`, ctx.stderr);
          }
        };

        // Explicit --mandate: single PUT with handle + session, fail closed without browser handoff.
        if (explicitMandate) {
          const approvedHandle = yield* requireMandateHandle(handleRead, "mandate policy set", "--mandate");
          const session = resolveMandateSession(a.session, ctx.env);
          if (session === null) {
            return yield* ErisError.precondition("mandate-session-required", {
              what: "mandate policy set: --mandate requires a presenting session id (neither --session nor CLAUDE_CODE_SESSION_ID / OPENCODE_SESSION_ID)",
              fix: "Run inside a Claude Code / OpenCode session, or pass --session <id>.",
              docs: "docs/ERRORS.md#mandate-session-required",
            });
          }
          const saved = yield* Effect.mapError(
            api.savePolicy({ policy: candidate, expectedVersion, approval: { mandateHandle: approvedHandle, session } }),
            toErisError,
          );
          emitSaved(saved);
          return;
        }

        // First attempt: passkey-free PUT (succeeds for tightening / non-widening edits).
        const first = yield* Effect.result(Effect.mapError(api.savePolicy({ policy: candidate, expectedVersion }), toErisError));
        if (Result.isSuccess(first)) {
          emitSaved(first.success);
          return;
        }
        if (first.failure.slug !== "mandate-policy-widening-requires-passkey" || noWait) {
          return yield* first.failure;
        }

        // Widening requires passkey approval: open request, validate sign_url, wait for claim, single resend PUT.
        const context = yield* buildMandateRequestContext({
          summary: `Save Mandate org policy (version ${expectedVersion}, browser_mode=${candidate.browser_mode})`,
          fallbackSummary: "Save Mandate org policy",
          env: ctx.env,
        });
        const startedAtMs = nowMs();
        const clientDeadlineMs = startedAtMs + ttlS * 1000;
        const exp = Math.floor(startedAtMs / 1000) + ttlS;
        const opened = yield* Effect.mapError(
          api.requestRoot({
            terms: { exp, max_depth: 0, max_uses: 1, scopes: [MANDATE_CONFIGURE_SCOPE] },
            ttlSeconds: ttlS,
            ...(context !== undefined ? { context } : {}),
          }),
          toErisError,
        );

        if (!validateSignUrl(opened.signUrl, expectedOrigin)) {
          return yield* mandateContractMismatch(
            `the mandate API returned a sign_url outside ${expectedOrigin}/mandate/requests/ (or with userinfo, query, or fragment), so it was neither printed nor opened`,
          );
        }

        ctx.stderr.write(`Passkey approval required. Open to sign:\n  ${opened.signUrl}\nWaiting for approval...\n`);
        yield* openApprovalBrowser(opened.signUrl, noOpen, ctx, deps);

        for (;;) {
          const claimed = yield* Effect.mapError(api.claim({ requestId: opened.requestId, claimToken: opened.claimToken }), toErisError);
          if (claimed._tag === "minted") {
            const resendSession: MandateSessionId =
              resolveMandateSession(a.session, ctx.env) ?? (`cli:mandate-policy:${opened.requestId}` as MandateSessionId);
            const saved = yield* Effect.mapError(
              api.savePolicy({
                policy: candidate,
                expectedVersion,
                approval: { mandateHandle: claimed.mandateHandle, session: resendSession },
              }),
              toErisError,
            );
            emitSaved(saved);
            return;
          }
          const deadlineMs = Math.min(clientDeadlineMs, opened.expiresAt * 1000, claimed.expiresAt * 1000);
          const remaining = deadlineMs - nowMs();
          if (remaining <= 0) return yield* mandateRequestTimeout(opened.requestId);
          const waitMs = Math.min(pollMs, remaining);
          if (deps.sleep !== undefined) yield* Effect.promise(() => deps.sleep!(waitMs));
          else yield* Effect.sleep(Duration.millis(waitMs));
        }
      })(),
  });

  return verb.run({ ...(f["--session"] !== undefined ? { session: f["--session"] } : {}) }, heraCtx(ctx, deps.cwd));
}

export async function runMandatePolicy(args: string[], ctx: VerbContext, deps: MandatePolicyDeps = {}): Promise<number> {
  const g = groupArgs("mandate policy", args);
  switch (g.kind) {
    case "bare":
    case "help":
      ctx.stdout.write(POLICY_USAGE);
      return 0;
    case "sub":
      return g.sub === "get" ? runPolicyGet(g.rest, ctx, deps) : runPolicySet(g.rest, ctx, deps);
    case "unknown":
      ctx.stderr.write(
        renderFailureBlock(
          {
            slug: "mandate-usage",
            what: `Unknown mandate policy command: ${scrubDiagnostic(g.sub)}`,
            fix: "Run 'eris mandate policy --help' to list the mandate policy commands.",
            docs: "docs/ERRORS.md#mandate-usage",
          },
          ctx.erisDir,
        ),
      );
      return 2;
  }
}
