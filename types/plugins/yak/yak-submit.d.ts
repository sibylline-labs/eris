/**
 * yak-submit.ts — input resolution + the submission core for `eris yak`.
 *
 * Two independently-testable halves:
 *
 *   `resolveTextInputs` — turns the parsed `--summary`/`--body`/
 *   `--body-file`/`--evidence`/`--evidence-file` flags into three raw
 *   strings, reading file/stdin BYTES DIRECTLY (never through a bash
 *   variable — the `$(cmd)`-strips-trailing-newlines trap would silently
 *   change the idempotency key derived from those bytes). Catches every
 *   "agent misuse" input shape: missing required fields, mutually-exclusive
 *   sources, an unreadable file, and `--body-file -` with no pipe, which
 *   must fail immediately rather than hang forever on a read that will
 *   never return.
 *
 *   `submitYak` — the pipeline in this EXACT order, which is load-bearing,
 *   not incidental:
 *
 *     1. (caller) resolve inputs — done by `resolveTextInputs`, above
 *     2. redact summary/body/evidence/provenance (BEFORE key
 *        derivation, so the Actor's re-derived key agrees with ours —
 *        deriving from unredacted text guarantees a mismatch on every
 *        report)
 *     3. derive the idempotency key from the REDACTED payload
 *     4. omit `evidence` entirely when the (redacted) bytes are empty —
 *        `evidence: ""` and `evidence` absent derive DIFFERENT keys
 *        under `JSON.stringify` (frozen as a key vector in
 *        `tests/yak-contract-v2.test.ts`, and held at this seam by the
 *        "evidence '' ... SAME key" test in `tests/yak-submit.test.ts`),
 *        so treating an empty upload the same as no upload at all is what
 *        keeps two submissions of "no evidence" deduping against each
 *        other
 *     5. validate locally against the contract package's schema BEFORE the
 *        request (an over-bound field is a local, actionable
 *        exit-1 error naming the field/length/max — never a silent
 *        server-side truncation, which would desync the stored payload
 *        from the key we already derived from it), then measure the
 *        serialised body's UTF-8 bytes against the contract's
 *        `YAK_REQUEST_MAX_BYTES`: an over-cap body is the endpoint's 413
 *        rung (`yak-payload-too-large`, WARN) taken locally, with nothing sent
 *     6. one bounded POST through `HeraHttp` (30s), no retry — a retry loop is
 *        latency an agent pays mid-task
 *     7. compare our derived key against the receipt's `idempotency_key`
 *        and flag a mismatch — the ONLY drift signal available, since the
 *        contract has no mismatch field on the receipt itself
 *
 * Every failure this module can produce is typed and NEVER throws or
 * exits — same `{ value } | { reason, slug }` discriminant
 * `plugins/yak/yak-identity.ts` already established
 * (`IdentityOutcome`/`IdentityOk`/`IdentityFailure`, reused here rather
 * than re-invented), plus a third `SubmitResult` branch (`"delivered"`)
 * for the one case that isn't a failure at all. Mapping a result to an
 * exit code, stdout/stderr, and `--output json`'s bare record is
 * `yak.ts`'s job (the agent-misuse-vs-environment split) — this
 * module only classifies.
 */
import * as Schema from "effect/Schema";
import { YAK_REPO_HINT_MAX_LENGTH, YAK_REPO_HINTS_MAX_COUNT, type YakVerb, type YakProvenance, type YakRoute } from "../../packages/yak-contract/src/index";
import { type RedactionClass } from "../../packages/outbound-scan/src/index";
import type { ApplyHook } from "./extension";
import type { IdentityOutcome } from "./yak-identity";
/**
 * A permissive twin of the contract package's `YakReceipt`
 * (`@sibylline-labs/yak-contract`, `packages/yak-contract/src/v2.ts`) that
 * accepts ANY `contract_version` string, not only the exact literal this CLI
 * currently emits.
 *
 * `YakReceipt.contract_version` is
 * the literal `YAKS_CONTRACT_VERSION`. The REQUEST side already avoids this
 * trap — `ACCEPTED_YAKS_VERSIONS` is a tuple specifically so a version bump
 * is additive, per that file's own comment. The RESPONSE side has
 * no such tuple, because a receipt "carries the one version that produced
 * it" (same file) — that's a true statement about the SERVER's write, but
 * this CLIENT re-parses that same literal on READ. The moment an Actor ships
 * 2.1.0, every successful, DURABLY-STORED delivery would fail
 * the `YakReceipt` decode here and report `delivered: false` — turning a
 * contract_version bump into a false failure for every observation already
 * accepted server-side. Leniency belongs on the reader, not the contract:
 * this widens only the one field a version bump changes, and
 * changes nothing else `YakReceipt` already validates (`id`,
 * `idempotency_key`, `replay` all stay exactly as strict).
 */
declare const LenientYakReceipt: Schema.Struct<{
    readonly contract_version: Schema.String;
    readonly id: Schema.String;
    readonly idempotency_key: Schema.String;
    readonly replay: Schema.Boolean;
}>;
/** The shape `submitYak` actually returns on delivery — `YakReceipt` with
 *  `contract_version` widened to `string` (see `LenientYakReceipt` above).
 *  Structurally compatible with the package's `YakReceipt` everywhere a
 *  `string` is expected, which is everywhere this repo reads the field. */
export type YakReceiptResponse = typeof LenientYakReceipt.Type;
export type InputMisuseSlug = "yak-summary-required" | "yak-body-required" | "yak-body-conflicting-source" | "yak-evidence-conflicting-source" | "yak-body-file-unreadable" | "yak-evidence-file-unreadable" | "yak-stdin-is-a-tty" | "yak-stdin-conflict";
export interface RawTextInputs {
    summary?: string;
    bodyInline?: string;
    bodyFile?: string;
    evidenceInline?: string;
    evidenceFile?: string;
}
export interface ResolvedTextInputs {
    summary: string;
    body: string;
    /** Absent when no `--evidence`/`--evidence-file` was given AT ALL. An
     *  `--evidence-file` that resolves to zero bytes is normalized to
     *  absent too, one level up in `submitYak` (step 4, post-redaction) —
     *  not here, because redaction never turns empty into non-empty or vice
     *  versa (a class marker only ever replaces a MATCH), so doing the
     *  empty-check on raw vs. redacted bytes is equivalent; the actual
     *  normalization runs after redaction. */
    evidence?: string;
}
export interface TextInputDeps {
    /** Reads a file's bytes as UTF-8 text, unmodified — no trim, no
     *  newline normalization. Default: `Bun.file(path).text()`. */
    readFile: (path: string) => Promise<string>;
    /** Reads all of stdin as UTF-8 text, unmodified. Default: drains
     *  `process.stdin` via async iteration. It does not `.trim()` —
     *  trimming would change the bytes the idempotency key is derived from. */
    readStdin: () => Promise<string>;
    /** Whether stdin is a terminal — checked before ever attempting to
     *  read it for `--body-file -`/`--evidence-file -`, so a forgotten pipe
     *  fails immediately instead of hanging. Default:
     *  `Boolean(process.stdin.isTTY)`. */
    isStdinTTY: () => boolean;
}
/**
 * Resolve `summary`/`body`/`evidence` from the parsed flags. Required-field
 * and mutual-exclusion checks run BEFORE any file/stdin I/O so a doomed
 * call never blocks on a read it was always going to reject — in
 * particular, the `--body-file - && --evidence-file -` conflict is
 * checked first so neither read is ever attempted (only one stdin
 * exists to give either of them).
 */
export declare function resolveTextInputs(raw: RawTextInputs, depsOverrides?: Partial<TextInputDeps>): Promise<IdentityOutcome<ResolvedTextInputs, InputMisuseSlug>>;
export interface RedactionSummary {
    count: number;
    classes: RedactionClass[];
    /** True when `--no-redact` was set for THIS submission — the scrub pass
     *  never ran at all. Always present, never inferred from `count === 0`:
     *  a skipped pass and a pass that ran and found nothing both leave
     *  `count` at zero, and without this field the two are indistinguishable
     *  on the wire (output-contract fix — `--output json` used to
     *  print the `--no-redact` WARN on stderr as the only record of the
     *  skip; suppressing that line unconditionally would have silently lost
     *  the fact for every `--output json` caller). */
    skipped: boolean;
}
/** One bounded request, no retry: 30s, the same bound as a
 *  `curl --max-time 30` call to the endpoint. */
export declare const DEFAULT_SUBMIT_TIMEOUT_MS = 30000;
/** Warn-class slugs (environment/config/transport — never the
 *  agent's fault, so `yak.ts` maps every one of these to `WARN` + exit 0,
 *  never the exit-1 failure block). The network-outcome ones come from a fetch outcome this module
 *  observes directly. `yak-identity-id-too-long` and `yak-redaction-overflow`
 *  are both over-length failures on
 *  step 5, and both were previously misclassified as agent misuse even
 *  though neither is caused by anything the `eris yak` invocation itself
 *  controls — `device_id`/`execution_id` are resolved from an env var or a
 *  state file the caller never sees, and a redaction-caused overflow means
 *  the caller's ORIGINAL text was in bounds until our own scrub pass grew
 *  it past the limit. */
export type SubmitWarnSlug = "yak-unreachable" | "yak-timeout" | "yak-unauthorized" | "yak-not-entitled" | "yak-payload-too-large" | "yak-transport-error" | "yak-identity-id-too-long" | "yak-redaction-overflow" | "login-url-refused";
export type SubmitMisuseSlug = "yak-summary-too-long" | "yak-body-too-long" | "yak-evidence-too-long" | "yak-repro-too-long" | "yak-repo-too-long" | "yak-repo-hints-too-many" | "yak-payload-invalid";
/**
 * Local length ceiling for `--repro <command>`. `repro` rides
 * inside `provenance` (see `SubmitParams.repro`), which the contract
 * validates only for its two typed keys (`repo.target_repos`,
 * `execution.rung`) — "never validated as a gate" is `YakProvenance`'s own
 * documented posture for the rest, because it's enrichment, not payload. A
 * repro command is agent-authored free text
 * like `summary`/`body`/`evidence`, though, so it gets the same local
 * courtesy bound those three get (`docs/YAK.md`: "over-length fields fail
 * locally... rather than letting the server truncate silently") even though
 * nothing server-side would ever truncate it — this is about keeping a
 * pasted multi-command script or a stray heredoc out of the server storage this
 * repo doesn't control, not about the wire contract. Sized well above any
 * real repro invocation (a shell one-liner, a short pytest/vitest selector,
 * an `eris`/`curl` repro command) while still well under `YAK_BODY_MAX_LENGTH`
 * (4,000) — a repro is a command, not a narrative.
 */
export declare const YAK_REPRO_MAX_LENGTH = 2000;
/**
 * Bounds for `--repo <owner/name>` target-repo hints (repeatable —
 * see `SubmitParams.repoHints`). A hint rides inside
 * `provenance.repo.target_repos`, which the contract package types and
 * bounds (`YakRepoProvenance`): the same constants are re-exported here so
 * this file's local check and the contract's wire check are one number, not
 * two that can drift. The local check still runs first so an over-bound hint
 * fails with an actionable `--repo` message rather than a generic
 * `yak-payload-invalid`. A hint is a short `owner/name` identifier (this CLI
 * never validates it against a live repo list — see that field's own
 * docstring), so 200 chars is generous headroom over any real one, and 20
 * hints is generous headroom over any single report that genuinely spans
 * that many repos.
 */
export { YAK_REPO_HINT_MAX_LENGTH, YAK_REPO_HINTS_MAX_COUNT };
export type SubmitResult = {
    status: "delivered";
    receipt: YakReceiptResponse;
    /** The receipt's JSON before the schema dropped what it does not know, for `YAK_RECEIPT`. */
    rawReceipt: unknown;
    idempotencyKey: string;
    /** True when our LOCALLY-derived key disagrees with the receipt's
     *  authoritative one — the only canonicalization-drift signal this
     *  contract exposes. Still a successful delivery; `yak.ts` surfaces this
     *  as an additional warning, not a different exit code. */
    keyMismatch: boolean;
    redaction: RedactionSummary;
} | {
    status: "warn";
    slug: SubmitWarnSlug;
    reason: string;
    redaction?: RedactionSummary;
    /** Present whenever the key was already derived before the warn
     *  fired (every network-outcome warn below) — absent for warns
     *  raised earlier in the pipeline (token/url unresolved), where no
     *  payload was ever built. */
    idempotencyKey?: string;
} | {
    status: "misuse";
    /** This module's own, or the slug an extension's `YAK_SUBMISSION` hook failed with. */
    slug: SubmitMisuseSlug | (string & {});
    reason: string;
    fix?: string;
    /** Always present: every `SubmitMisuseSlug` this module raises is a
     *  validation failure on step 5, which runs AFTER key
     *  derivation (step 3) — the key exists, it just describes a
     *  payload the schema rejected. */
    idempotencyKey: string;
    /** Also always present, for the same reason: step 5 runs AFTER step
     *  2 (redact). `yak-summary-too-long` /
     *  `yak-body-too-long` / `yak-evidence-too-long`'s own `reason` text
     *  says "redaction may have grown it; check with --no-redact" — that
     *  claim needs the actual count/classes sitting beside it, on the
     *  SAME outcome, or the message tells the reader to check evidence
     *  the misuse result never carried. */
    redaction: RedactionSummary;
};
export interface SubmitParams {
    verb: YakVerb;
    summary: string;
    body: string;
    /** Raw (pre-redaction) evidence text, or absent for "no evidence was
     *  given at all". An empty string here (an `--evidence-file` that
     *  resolved to zero bytes) is normalized to absent AFTER redaction —
     *  see step 4 in the file header. */
    evidence?: string;
    /** Raw (pre-redaction) `--repro <command>` text, or absent when
     *  no repro was given — a yak is not required to carry one. Redacted the
     *  same as `evidence` (a repro command can itself embed a credential, e.g.
     *  `curl -H "Authorization: Bearer …"`), bounded the same way (see
     *  `YAK_REPRO_MAX_LENGTH` below) and normalized empty-after-redaction to
     *  absent (the same rule `evidence` already follows). It is NOT part of
     *  the `YakSubmission` shape — the wire contract is the workspace package
     *  `@sibylline-labs/yak-contract`, which this CLI consumes and does not
     *  extend on its own — so it rides inside `provenance`
     *  instead, which `YakProvenance`'s open struct was built to carry
     *  exactly this kind of forward-compatible, not-yet-contracted field (see
     *  that type's own docstring: "a CLI that learns an unforeseen provenance
     *  category does not have to wait on a contract bump to send it"). Lands on
     *  the wire as `provenance.repro.command`. This CLI never executes it —
     *  submission is the whole of this module's contract with the string; any
     *  rerun is the Yaks endpoint's concern, sandboxed on that side
     *  (docs/YAK.md#repro). */
    repro?: string;
    /** Raw (pre-redaction) `--repo <owner/name>` hints, repeatable
     *  — zero or more target-repo hints naming the repo(s) this report
     *  concerns, so a dispatch/triage flow can read a target repo directly
     *  off the rendered issue instead of running a code search across the
     *  whole org. Redacted the same as
     *  `repro` and bounded the same way (see `YAK_REPO_HINT_MAX_LENGTH` /
     *  `YAK_REPO_HINTS_MAX_COUNT` below). NOT validated against a live repo
     *  list — an opaque hint, exactly like `repro` is an opaque command: this
     *  CLI never confirms the named repo actually exists.
     *
     *  When absent or empty (no `--repo` given at all), `submitYak`
     *  auto-derives a single hint from `provenance.git.origin_url` — the same
     *  git remote `plugins/yak/yak-context.ts::gatherGit` already probes for every
     *  submission — so an agent filing from inside a repo checkout gets a
     *  hint without passing anything. Explicit `--repo` always wins over that
     *  derivation; the two are never merged together. It is NOT part of the
     *  `YakSubmission` top-level shape — like `repro`, it rides inside
     *  `provenance`, but unlike `repro` it lands in the ALREADY-typed `repo`
     *  category (`YakProvenance.repo`, which `yak-context.ts::gatherRepo`
     *  already populates with `service`) rather than a new catchall key — a
     *  target-repo hint is repo-scoped provenance, not a new kind of fact. Lands on the wire as
     *  `provenance.repo.target_repos` (an array, even for one hint: a report
     *  that spans repos carries more than one).
     *  This CLI never validates any of it beyond the local length/count
     *  bounds; a dispatch/triage flow reads it off the rendered issue, which
     *  the Actor owns (docs/YAK.md's own "everything after the receipt...
     *  belongs to the Actor, not this CLI"). */
    repoHints?: string[];
    /** `--no-redact` skips the scrub entirely, with a loud
     *  warning — printing that warning is `yak.ts`'s job; this module just
     *  honours the flag. */
    noRedact: boolean;
    /** `--vendor` files into the vendor's tenant: a report about eris itself.
     *  Absent: the caller's own workspace. */
    route?: YakRoute;
    deviceId: string;
    executionId: string;
    provenance?: YakProvenance;
    /** The resolved Yaks endpoint base URL (no trailing slash required — this
     *  module strips one if present) and bearer token. Both are ALREADY
     *  resolved by the time this is called: `yak.ts` maps a token/url
     *  resolution failure to a warn outcome itself, using
     *  `plugins/yak/yak-identity.ts`'s own typed failures, before this function
     *  is ever invoked. */
    url: string;
    token: string;
    /** Injectable for tests — defaults to the global `fetch`. */
    fetchImpl?: typeof fetch;
    /** A distribution's extension hooks (./points.ts); absent when nothing extends the verb. */
    hook?: ApplyHook;
    timeoutMs?: number;
}
/**
 * The submission pipeline (see file header for the exact, load-bearing
 * step order). Never throws — every failure mode, local or remote, comes
 * back as a typed `SubmitResult`.
 */
export declare function submitYak(params: SubmitParams): Promise<SubmitResult>;
export interface YakOutputRecord {
    verb: YakVerb;
    /** The field to branch on — NEVER `id == null` (same absent-vs-empty
     *  discipline as `config show`'s tri-state `state` field). */
    delivered: boolean;
    id?: string;
    idempotency_key?: string;
    replay?: boolean;
    contract_version?: string;
    /** Present only when `delivered: true` — mirrors `SubmitResult`'s own
     *  `keyMismatch` (output-contract fix). Before this field
     *  existed, the only place the mismatch showed up was a `yak-key-mismatch`
     *  WARN on stderr; suppressing every diagnostic under `--output json`
     *  (this fix's whole point) would have made a canonicalization-drift
     *  signal undetectable by a machine caller, since `idempotency_key` here
     *  is the RECEIPT's key, never the locally-derived one the mismatch is
     *  measured against. */
    key_mismatch?: boolean;
    /** Present only when `delivered: true` and the org's status answered after
     *  the submit: `false` means the yak is parked until an admin sets a
     *  destination (text mode's `yak-parked-unconfigured` WARN). */
    configured?: boolean;
    redactions: RedactionSummary;
    error?: {
        slug: string;
        reason: string;
    };
}
export declare function toOutputRecord(verb: YakVerb, result: SubmitResult): YakOutputRecord;
