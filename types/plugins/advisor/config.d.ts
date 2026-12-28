/**
 * config.ts — persistent local configuration for `eris advisor` at `~/.eris/advisor.json`.
 *
 * Invariants:
 *  - Zero Eris/Olympus login required; no secrets or API keys are ever stored in this file.
 *  - Written atomically (write temp + rename) with mode `0600`.
 *  - Unknown or malformed config fails explicitly with `advisor-config-invalid` instead of
 *    silently resetting user settings.
 *  - Friendly model aliases (`opus`, `fable`, `sonnet`, `haiku`) map cleanly to concrete IDs
 *    for direct HTTP APIs while passing through verbatim for CLIs that resolve aliases natively.
 */
import * as Schema from "effect/Schema";
export declare const ADVISOR_BACKENDS: readonly ["auto", "anthropic", "openai", "openrouter", "gemini", "claude", "opencode", "codex"];
export type AdvisorBackend = (typeof ADVISOR_BACKENDS)[number];
export type ConcreteBackend = Exclude<AdvisorBackend, "auto">;
export declare const CONCRETE_BACKENDS: readonly ConcreteBackend[];
export declare const DEFAULT_MODEL = "opus";
export declare const DEFAULT_MAX_TOKENS = 4096;
export declare const MIN_MAX_TOKENS = 128;
export declare const MAX_MAX_TOKENS = 64000;
export declare const AdvisorBackendSchema: Schema.Literals<readonly ["auto", "anthropic", "openai", "openrouter", "gemini", "claude", "opencode", "codex"]>;
export declare const AdvisorConfigSchema: Schema.Struct<{
    readonly enabled: Schema.optionalKey<Schema.Boolean>;
    readonly model: Schema.optionalKey<Schema.String>;
    readonly backend: Schema.optionalKey<Schema.Literals<readonly ["auto", "anthropic", "openai", "openrouter", "gemini", "claude", "opencode", "codex"]>>;
    readonly limit: Schema.optionalKey<Schema.Number>;
    readonly maxTokens: Schema.optionalKey<Schema.Number>;
    readonly allowSubagents: Schema.optionalKey<Schema.Boolean>;
    readonly baseUrl: Schema.optionalKey<Schema.NullOr<Schema.String>>;
}>;
export interface AdvisorConfig {
    readonly enabled: boolean;
    readonly model: string;
    readonly backend: AdvisorBackend;
    readonly limit: number;
    readonly maxTokens: number;
    readonly allowSubagents: boolean;
    readonly baseUrl: string | null;
}
export declare const DEFAULT_ADVISOR_CONFIG: AdvisorConfig;
export declare function advisorConfigPath(home: string): string;
export type ConfigLoadResult = {
    readonly ok: true;
    readonly config: AdvisorConfig;
    readonly exists: boolean;
    readonly path: string;
} | {
    readonly ok: false;
    readonly path: string;
    readonly reason: string;
};
/** Read `~/.eris/advisor.json`, falling back to defaults only when the file does not exist. */
export declare function loadAdvisorConfig(home: string): ConfigLoadResult;
/** Write `~/.eris/advisor.json` atomically with mode 0600. */
export declare function saveAdvisorConfig(home: string, config: AdvisorConfig): string;
/** Validate a backend name string. */
export declare function parseBackend(raw: string): AdvisorBackend | null;
/** Validate an integer within [min, max]. */
export declare function parseBoundedInt(raw: string, min: number, max: number): number | null;
/** Resolve a user-facing alias or full model ID for a concrete backend. */
export declare function resolveModelForBackend(model: string, backend: ConcreteBackend): string;
/** Check whether a user-supplied model string is safe to pass as an identifier. */
export declare function isValidModelName(raw: string): boolean;
