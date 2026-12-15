#!/usr/bin/env bun
/**
 * yak.ts — the `eris yak` CLI core.
 *
 * `plugins/yak/handlers.ts` is the thin dispatcher in front of it (group
 * usage, the unknown-verb block, the per-call env). Every actual
 * behaviour — argv parsing, input resolution, identity/provenance,
 * redaction, submission, and the receipt/failure/warn rendering — lives
 * here and in the modules this file composes
 * (`plugins/yak/yak-identity.ts`, `plugins/yak/yak-context.ts`,
 * `plugins/yak/yak-submit.ts`, `ts/lib/eris-fail.ts`).
 *
 * The whole orchestration is `runYak()`, a PURE function of its inputs
 * (argv, env, and a handful of injectable I/O dependencies) that returns
 * `{stdout, stderr, exitCode}` as plain strings rather than writing to the
 * real streams or calling `process.exit` itself. That is what makes the
 * full outcome table (fresh 200 / replay / 400 / 401 / 404 / timeout /
 * connection-refused / every misuse case) testable in `bun:test` with an
 * injected `fetchImpl`, without spawning a real `bun` subprocess per case
 * — and it is what lets a test assert directly that stdout carries only
 * the payload (`docs/OUTPUT-CONTRACT.md` §1), because the two streams are
 * genuinely separate strings here, not shared process fds a test would
 * have to intercept. The `import.meta.main` guard below is the only place
 * that touches the real world.
 *
 * The misuse-vs-environment exit split is enforced entirely in this file's outcome
 * mapping: an agent-misuse outcome (bad argv, unreadable/missing
 * input, a stdin TTY with no pipe, an over-bound field) renders the
 * `eris-fail.ts` four-line block and exits 1; every environment/config/
 * transport outcome (unresolved token/url/device-id, an unreachable or
 * non-2xx endpoint, a timeout) renders one concise `WARN` and exits 0 — the
 * operator's problem, never the task's.
 */
import { type Flag } from "../../src/cli/plugin";
import plugin from "./index";
import { type TextInputDeps } from "./yak-submit";
import type { ApplyHook, HookOutcome } from "./extension";
import type { YakVerb } from "../../packages/yak-contract/src/index";
export type ArgvMisuseSlug = "yak-unknown-verb" | "yak-unknown-flag" | "yak-positional-arg" | "yak-flag-missing-value";
/** The WARN a delivered yak raises when its org has no destination. */
export type ParkedSlug = "yak-parked-unconfigured";
export interface ParsedFlags {
    summary?: string;
    bodyInline?: string;
    bodyFile?: string;
    evidenceInline?: string;
    evidenceFile?: string;
    /** a repro command to attach to this yak, stored with the
     *  cluster it lands on (`provenance.repro.command` on the wire — see
     *  `plugins/yak/yak-submit.ts`'s `SubmitParams.repro`). Inline text only, like
     *  `--summary` — no `--repro-file`/stdin variant, since a repro is a
     *  command, not a document. Parsed uniformly across all three verbs
     *  (like every other flag here) rather than gated to `issue` alone: the
     *  parser has no per-verb flag sets today, and an improvement
     *  `suggest` or a harness `fatal` can just as usefully carry one. */
    repro?: string;
    /** zero or more `--repo <owner/name>` target-repo hints, in the
     *  order given — repeatable, unlike every other flag here, so a report
     *  that spans repos can name each one (`provenance.repo.target_repos` on
     *  the wire — see `plugins/yak/yak-submit.ts`'s `SubmitParams.repoHints`).
     *  `undefined` (never `[]`) when `--repo` was never passed at all — that
     *  absence is what lets `submitYak` fall back to auto-deriving a hint
     *  from the invoking process's own git remote instead. */
    repoHints?: string[];
    noRedact: boolean;
    /** `--vendor`: file into the vendor's tenant, a report about eris itself. */
    vendor: boolean;
    /** The values of the flags an extension added, by flag name. Absent when nothing extends the verb. */
    added?: Readonly<Record<string, unknown>>;
}
/** A distribution's extension of the filing verb that is running (./points.ts). */
export interface FilingExtension {
    readonly rows: typeof plugin.rows;
    readonly added: readonly Flag[];
    readonly bind: ((flags: Readonly<Record<string, unknown>>) => Promise<HookOutcome<ApplyHook>>) | undefined;
}
export type ArgvOutcome = {
    kind: "help";
    verb?: YakVerb;
} | {
    kind: "misuse";
    reason: string;
    slug: ArgvMisuseSlug;
    verb?: YakVerb;
    fix?: string;
} | {
    kind: "ok";
    verb: YakVerb;
    flags: ParsedFlags;
};
/**
 * `--output` is deliberately NOT a flag this parser knows: it is the
 * global `--output json|text` selector, parsed once and STRIPPED before
 * dispatch by `src/cli/output.ts` in the real `eris` entrypoint
 * (`docs/OUTPUT-CONTRACT.md` §2) — by the time `plugins/yak/handlers.ts`
 * calls `runYak`, it is already gone from argv. The resolved format instead
 * reaches the core as `ERIS_OUTPUT` in THIS SINGLE invocation's environment
 * (never a persistent exported var — `docs/OUTPUT-CONTRACT.md` §2 is
 * explicit that there is deliberately no such env var for a user's shell
 * to set; the dispatcher sets it per call). Passing `--output` here would
 * therefore either shadow a flag with no local meaning or silently do
 * nothing on the one path that matters (through `eris`) while working only
 * when yak.ts is invoked directly — worse than refusing it as unknown.
 */
export declare function parseArgv(argv: string[], extension?: FilingExtension): ArgvOutcome;
export interface RunYakOptions {
    argv: string[];
    env?: Record<string, string | undefined>;
    cwd?: string;
    ppid?: number;
    /** Home directory identity/config files resolve under — defaults to the
     *  real `homedir()`. Overridden in tests so nothing ever touches this
     *  machine's real `~/.eris`. */
    home?: string;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    isStdinTTY?: TextInputDeps["isStdinTTY"];
    readStdin?: TextInputDeps["readStdin"];
    readFile?: TextInputDeps["readFile"];
    extension?: FilingExtension;
}
export interface RunYakResult {
    stdout: string;
    stderr: string;
    exitCode: number;
}
/**
 * Run the full `eris yak` pipeline and return `{stdout, stderr, exitCode}`
 * — never writes to a real stream, never calls `process.exit`. Every
 * dependency that touches the outside world (env, fs, stdin, network,
 * `~/.eris`) is injectable via `opts`, defaulting to the real thing.
 */
export declare function runYak(opts: RunYakOptions): Promise<RunYakResult>;
