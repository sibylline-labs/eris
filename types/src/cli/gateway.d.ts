/**
 * gateway.ts — the handler SDK: what a plugin's handler code shares when it calls the gateway on the
 * `eris login` bearer. It carries the plugin SDK (src/cli/plugin.ts) and adds the login credential as
 * an Effect, the `HeraCli` run ctx, argv helpers bound to a plugin's rows, the diagnostics, the
 * subprocess runner and a few git reads.
 *
 * Invariants:
 *  - Only handler modules import this. It loads `@sibylline-labs/hera`, so a manifest
 *    (`<plugin>/index.ts`), which is read at shell start, imports src/cli/plugin instead
 *    (`plugin-manifest-lazy-handlers`).
 *  - A bearer is resolved by `resolveOrgBearer` alone: the org this directory acts as, its own URL,
 *    `https:` or loopback `http:` only. No failure falls back to another org's bearer.
 *  - `heraCtx` is the one run ctx: `isJson` always follows the global `--output`.
 *  - `httpAnswer` never follows a redirect: a 307 would send the request again, body included, to
 *    whatever host the reply names.
 */
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { ErisError, type HeraCliCtxInput } from "@sibylline-labs/hera/cli";
import type { ContractFailure } from "../../packages/gates-contract/src/index";
import type { DemeterAdapterShape } from "../../plugins/demeter/service";
import type { MandateClaimInput, MandateClaimOutcome, MandateRequestInput, MandateRequestOpened } from "../../plugins/mandate/service";
import type { MandateRequestContext, MandateScope } from "../../plugins/mandate/wire";
import type { Runner, RunResult } from "../runtime/process";
import { type ArgSinks, type OrgSelection, type OrgSurface, type ReadOptions, type Row, type VerbContext } from "./plugin";
export * from "./plugin";
export { claimActiveText, clearWorkbenchSessions, findWorker, heldLoopClaim, matchWorkbenchSessions, openWorkbenchSession, pruneWorkbenchSessions, readWorkbenchSessions, removeWorkbenchSession, rexBlockAlive, SESSION_IDLE_MS, sessionsDir, touchWorkbenchSession, WORKER_BIN, workerCheckout, type Exec, type HeldLoopClaim, type WorkbenchSession, } from "../runtime/workbench-sessions";
export { info, ok, warn } from "../runtime/logging";
export { BUILD_ID, isCompiled, VERSION } from "../runtime/home";
export { checkForUpdate, DOCTOR_TIMEOUT_MS, updateTarget, type UpdateStatus } from "./update-check";
export { childEnv, nodeRunner, spawnDetached } from "../runtime/process";
export type { Runner } from "../runtime/process";
export { eachLine, openDuplex, type Duplex, type Line } from "../runtime/duplex";
export { lintSkills } from "../runtime/skills-lint";
export { missingBootstrap } from "../runtime/repo-bootstrap";
export { acquireDirLock, type DirLock, releaseDirLock } from "../../ts/lib/dir-lock";
type Env = Readonly<Record<string, string | undefined>>;
type Rows = Readonly<Record<string, Row>>;
/** The direct subs of group `G` in rows `R`. */
export type SubIn<R extends Rows, G extends string> = {
    [K in keyof R & string]: K extends `${G} ${infer S}` ? (S extends `${string} ${string}` ? never : S) : never;
}[keyof R & string];
/** A group's first word: none, help, one of its subs, or anything else. */
export type BoundGroupArgs<R extends Rows, G extends string> = {
    readonly kind: "bare";
} | {
    readonly kind: "help";
} | {
    readonly kind: "sub";
    readonly sub: SubIn<R, G>;
    readonly rest: string[];
} | {
    readonly kind: "unknown";
    readonly sub: string;
};
/** The argv helpers over one plugin's rows, typed from their literal declarations. */
export declare function bindRows<const R extends Rows>(rows: R): {
    readVerbArgs: <P extends keyof R & string>(path: P, argv: readonly string[], io: ArgSinks, opts?: ReadOptions) => import("./args").RowArgs<R[P]> | null;
    usageLine: (path: keyof R & string) => string;
    groupArgs: <G extends keyof R & string>(group: G, argv: readonly string[]) => BoundGroupArgs<R, G>;
};
/** `HeraCli.verb(...).run`'s ctx for `ctx`, rooted at `cwd`. */
export declare function heraCtx(ctx: VerbContext, cwd?: string): HeraCliCtxInput;
/** A contract client's outcome as an Effect: its value, or its failure under the same slug, text and exit. */
export declare function fromOutcome<A>(o: {
    readonly ok: true;
    readonly value: A;
} | {
    readonly ok: false;
    readonly failure: ContractFailure;
}): Effect.Effect<A, ErisError>;
export type { MandateClaimInput, MandateClaimOutcome, MandateRequestContext, MandateRequestInput, MandateRequestOpened, MandateScope };
/** The mandate root-request and claim calls shared across plugins through the handler SDK. */
export interface MandateRequestGateway {
    readonly requestRoot: (input: MandateRequestInput) => Effect.Effect<MandateRequestOpened, ErisError>;
    readonly claim: (input: MandateClaimInput) => Effect.Effect<MandateClaimOutcome, ErisError>;
}
/**
 * Live mandate root-request and claim client over `plugins/mandate/gateway.ts`, loaded lazily so
 * plugins outside `plugins/mandate/` share its bearer confinement, echo checks and error mapping
 * without importing across plugin boundaries. Refuses any non-https, non-loopback `baseUrl`
 * (`login-url-refused`) before a bearer can leave the process.
 */
export declare const mandateRequestGateway: (opts: {
    readonly baseUrl: string;
    readonly token: string;
    readonly fetch?: typeof globalThis.fetch | undefined;
}) => Effect.Effect<MandateRequestGateway, ErisError, never>;
export type { DemeterRun } from "../../plugins/demeter/contract";
export type { DemeterModel, DemeterStartRunBody } from "../../plugins/demeter/service";
/** Demeter's run calls and the bounds of a start, for a plugin that starts and tends runs. */
export type DemeterRunsGateway = Pick<DemeterAdapterShape, "startRun" | "getRun" | "cancelRun">;
/** The bounds of a run start (`plugins/demeter/run-start.ts`), read before any request or credential. */
export declare const demeterRunRules: () => Promise<typeof import("../../plugins/demeter/run-start")>;
/** The live run calls of `plugins/demeter/gateway.ts`, loaded lazily: one client, with its bearer confinement and error mapping, for every plugin. */
export declare const demeterRunsGateway: (opts: {
    readonly baseUrl: string;
    readonly token: string;
    readonly fetch?: typeof globalThis.fetch | undefined;
}) => Effect.Effect<DemeterRunsGateway, never, never>;
/**
 * Build a validated bearer-free `MandateRequestContext` from a pending change summary and the
 * caller's session/Rex environment (`CLAUDE_CODE_SESSION_ID` / `OPENCODE_SESSION_ID`, `REX_BLOCK` /
 * `REX_SESSION`). Control characters and bearer prefixes are stripped or replaced with
 * `fallbackSummary`; invalid optional fields are omitted rather than failing the request.
 */
export declare const buildMandateRequestContext: (input: {
    readonly summary: string;
    readonly fallbackSummary: string;
    readonly env: Env;
}) => Effect.Effect<{
    readonly summary?: string | undefined;
    readonly session?: string | undefined;
    readonly rex_target?: string | undefined;
} | undefined, never, never>;
/** `90s`, `30m`, `2h` as milliseconds; anything else is null. */
export declare function parseDuration(raw: string): number | null;
/** The credential a gateway call presents: the `eris login` token, or the service token from the environment. */
export declare const LoginBearer: Schema.TaggedStruct<"LoginBearer", {
    readonly token: Schema.Redacted<Schema.String>;
}>;
export type LoginBearer = typeof LoginBearer.Type;
export declare const loginBearer: (token: string) => LoginBearer;
/** The `authorization` header for a credential: the one place the login token is unwrapped. */
export declare function authorization(auth: LoginBearer): string;
/** No login, an unreadable credentials file, or a token the gateway rejected (401). */
export declare function loginRequired(what: string): ErisError;
export interface LoginCredential {
    readonly token: string;
    readonly url: string;
    /** The org the bearer acts as; `null` when the bearer carries no org id. */
    readonly org: string | null;
    /** Whether that org is the machine's default. */
    readonly isDefault: boolean;
    readonly selection: OrgSelection;
}
/** The bearer and host for the org `cwd` acts as, or the resolver's own refusal. */
export declare const loginCredential: (env: Readonly<Record<string, string | undefined>>, home: string, cwd?: string | undefined, opts?: {
    readonly surface?: OrgSurface;
} | undefined) => Effect.Effect<{
    token: string;
    url: string;
    org: string | null;
    isDefault: boolean;
    selection: OrgSelection;
}, ErisError, never>;
/**
 * A layer built on the login credential, read when the verb's layer is built: a verb decodes and
 * refuses its arguments before any credential is read.
 */
export declare function loginLayer<A>(env: Env, home: string, build: (login: LoginCredential) => Layer.Layer<A>, cwd?: string, opts?: {
    readonly surface?: OrgSurface;
}): Layer.Layer<A, ErisError>;
/** `rate-limited (retry after 30s)`, whole seconds rounded up; no window is invented when the server named none. */
export declare function rateLimitedText(r: {
    readonly retryAfterMs: number | null;
}): string;
/** Why a bearer may not go to `url` (named `label` in the text), or null when it may: `https:`, or `http:` on a loopback host, with no userinfo, query, fragment, or control characters. */
export declare function bearerOriginProblem(url: string, label: string): string | null;
/** Precondition refusal for a URL rejected by `bearerOriginProblem` / `bearerUrlRefusal` (exit 3). */
export declare function loginUrlRefused(what: string): ErisError;
export interface HttpAsk {
    readonly method: "GET" | "POST" | "PUT" | "DELETE";
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body?: string | undefined;
    /** The whole exchange: connect, headers and body. */
    readonly timeoutMs: number;
    readonly maxBytes: number;
    /** The fetch under the request: a test's; the global one when absent. */
    readonly fetch?: typeof globalThis.fetch | undefined;
}
/** A reply of any status, or why there was none. `truncated`: the body passed `maxBytes` and `text` is its start. */
export type HttpAnswer = {
    readonly kind: "answer";
    readonly status: number;
    readonly statusText: string;
    readonly headers: Headers;
    readonly text: string;
    readonly truncated: boolean;
} | {
    readonly kind: "timeout";
} | {
    readonly kind: "unreachable";
    readonly message: string;
};
/** One request through `HeraHttp`, for a caller that maps refusals itself: every status is an answer. Never throws. */
export declare function httpAnswer(ask: HttpAsk): Promise<HttpAnswer>;
/** `text` as JSON, or undefined when it is not. */
export declare function jsonOf(text: string): unknown;
export * from "./checks-contract";
export { type CheckFinding, type CheckResult, type CheckRunDeps, type NoteCheck, sendCheckRun, withCheckRun } from "./check-run";
/** `env` without a capability its holder alone may spend: what a process that outlives or serves another session gets. */
export declare function withoutCapabilities(env: Env): Record<string, string | undefined>;
/** `env` without any eris, gateway, or opencode bearer/secret: what a program with credentials of its own (git, gh, opencode) runs with. */
export declare function withoutBearers(env: Env): Record<string, string | undefined>;
/** Minimal allowlisted env for launching a desktop browser (`open` / `xdg-open`): never inherits tokens or secrets. */
export declare function browserEnv(env: Env): Record<string, string>;
/** The org an env bearer names, never the bearer: null when `ERIS_YAKS_TOKEN` is unset, empty or names none. */
export declare function envTokenOrg(env: Env): string | null;
/** The argv that starts this eris again, before its verb: the binary, or this bun on the same entry with no env file or config. */
export declare function selfArgv(): string[];
/** The file this eris runs from: the binary when compiled, else the entry script. */
export declare function selfExe(): string;
export interface GitCtx {
    readonly runner: Runner;
    readonly env: Env;
}
/** `git -C <dir> …`, or plain `git …` for an empty dir. */
export declare function runGit(g: GitCtx, dir: string, args: readonly string[]): Promise<RunResult>;
/** The enclosing checkout's top level, or null. */
export declare const repoRoot: (g: GitCtx, dir?: string | undefined) => Effect.Effect<string | null, never, never>;
/** `git status --porcelain`'s lines, untracked files included; null when git failed. */
export declare const statusPorcelain: (g: GitCtx, dir: string) => Effect.Effect<string[] | null, never, never>;
/**
 * `owner/name` from a hosted remote URL (https, ssh://, scp-like `[user@]host:`), or null. The path
 * must be exactly `owner/name`, or end `/git/owner/name` (a git proxy); a local path has no owner.
 */
export declare function remoteSlug(url: string): string | null;
