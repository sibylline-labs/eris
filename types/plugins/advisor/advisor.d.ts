/**
 * advisor.ts — `eris advisor`: cross-harness, zero-Eris-auth second-opinion advisor
 * (docs/ADVISOR.md).
 *
 * Subcommands:
 *   ask        — consult the advisor model once from CLI or shell
 *   mcp        — run the stdio MCP server exposing the read-only `advisor` tool
 *   status     — show active config, detected backends and wired harnesses
 *   set        — persist defaults in ~/.eris/advisor.json (no secrets stored)
 *   on / off   — toggle the advisor on or off
 *   setup      — wire `eris advisor mcp` into detected harnesses + install `eris-advisor` skill
 *   uninstall  — remove `eris advisor` MCP registrations from harnesses
 */
import { type Runner, type VerbContext, type VerbHandler } from "../../src/cli/gateway";
export interface AdvisorDeps {
    readonly cwd?: string | undefined;
    readonly fetch?: typeof globalThis.fetch | undefined;
    readonly runner?: Runner | undefined;
    readonly which?: ((bin: string) => string | null) | undefined;
    readonly stdinText?: (() => Promise<string>) | undefined;
    readonly mcpCommand?: string | undefined;
    readonly installSkill?: ((ctx: VerbContext) => Promise<{
        readonly ok: boolean;
        readonly detail: string;
    }>) | undefined;
}
export declare function advisorHandler(deps?: AdvisorDeps): VerbHandler;
export declare const runAdvisor: VerbHandler;
