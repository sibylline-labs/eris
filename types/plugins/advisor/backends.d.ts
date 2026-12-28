/**
 * backends.ts — model execution backends for `eris advisor`.
 *
 * Zero Eris/Olympus authentication is ever used. Every call uses either:
 *  - the user's own provider API key via `httpAnswer` (HeraHttp):
 *      `anthropic` (with ephemeral prompt caching), `openai` (or any OpenAI-compatible
 *      `OPENAI_BASE_URL` / `--base-url`), `openrouter`, `gemini`; or
 *  - the user's own local coding-agent CLI subscription via `nodeRunner` (`withoutBearers`):
 *      `claude` (`claude -p --tools "" --strict-mcp-config --no-session-persistence`),
 *      `opencode` (`opencode run --format json --archived`),
 *      `codex` (`codex exec --sandbox read-only`).
 *
 * Invariants:
 *  - No raw `fetch()` calls: every HTTP call goes through `httpAnswer` (`HeraHttp`).
 *  - Every custom `baseUrl` is checked with `bearerOriginProblem` (`https:` or loopback `http:` only).
 *  - Every API key is read via `readEnv` and never logged, printed, or written to disk.
 *  - Subprocess backends run with `withoutBearers(env)` and without `CLAUDECODE` so nested
 *    consultations from inside Claude Code succeed cleanly and never inherit Eris bearers.
 */
import { type Runner } from "../../src/cli/gateway";
import { type AdvisorBackend, type ConcreteBackend } from "./config";
import { type AdvisorPromptParts } from "./prompt";
type Env = Readonly<Record<string, string | undefined>>;
export declare const ADVISOR_TIMEOUT_MS = 180000;
export declare const ADVISOR_MAX_BYTES: number;
export interface BackendDeps {
    readonly env: Env;
    readonly cwd: string;
    readonly fetch?: typeof globalThis.fetch | undefined;
    readonly runner?: Runner | undefined;
    readonly which?: ((bin: string) => string | null) | undefined;
    readonly timeoutMs?: number | undefined;
}
export interface AdvisorUsage {
    readonly inputTokens?: number | undefined;
    readonly outputTokens?: number | undefined;
    readonly cacheReadTokens?: number | undefined;
    readonly cacheCreationTokens?: number | undefined;
    readonly costUsd?: number | undefined;
}
export interface AdvisorCallResult {
    readonly backend: ConcreteBackend;
    readonly model: string;
    readonly advice: string;
    readonly usage: AdvisorUsage;
    readonly cached: boolean;
}
export type AdvisorCallOutcome = {
    readonly ok: true;
    readonly result: AdvisorCallResult;
} | {
    readonly ok: false;
    readonly slug: "advisor-backend-missing" | "advisor-call-failed" | "advisor-usage";
    readonly what: string;
    readonly fix: string;
};
export interface BackendProbe {
    readonly backend: ConcreteBackend;
    readonly available: boolean;
    readonly via: string;
}
/** Detect which backends are currently ready on this machine (no network calls). */
export declare function detectBackends(deps: Pick<BackendDeps, "env" | "which">): readonly BackendProbe[];
/** Resolve which concrete backend to run for `(requested, model)`. */
export declare function resolveBackend(requested: AdvisorBackend, model: string, deps: Pick<BackendDeps, "env" | "which">): {
    readonly ok: true;
    readonly backend: ConcreteBackend;
} | {
    readonly ok: false;
    readonly what: string;
    readonly fix: string;
};
/** Parse the final JSON result object emitted by `claude -p --output-format json` (tolerating leading warning lines). */
export declare function parseClaudePrintJson(stdout: string): Record<string, unknown> | null;
/** Parse OpenCode `--format json` NDJSON output into assistant text. */
export declare function parseOpencodeJsonLines(stdout: string): string;
/** Invoke the resolved advisor backend with the given prompt parts. */
export declare function invokeAdvisor(input: {
    readonly requestedBackend: AdvisorBackend;
    readonly requestedModel: string;
    readonly maxTokens: number;
    readonly baseUrl: string | null;
    readonly parts: AdvisorPromptParts;
    readonly deps: BackendDeps;
}): Promise<AdvisorCallOutcome>;
/** Format a compact one-line usage footer (`claude-opus-4-6 · anthropic · read 12.4k (82% cached) · wrote 180`). */
export declare function formatUsageFooter(r: AdvisorCallResult): string;
export {};
