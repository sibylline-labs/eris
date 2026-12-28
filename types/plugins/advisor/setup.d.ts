/**
 * setup.ts — wire and unwire `eris advisor mcp` across coding harnesses:
 *   - Claude Code (`~/.claude.json` → `mcpServers["eris-advisor"]`)
 *   - OpenCode (`~/.config/opencode/opencode.json` → `mcp.servers["eris-advisor"]` or `mcp["eris-advisor"]`)
 *   - Cursor (`~/.cursor/mcp.json` → `mcpServers["eris-advisor"]`)
 *   - Codex (`~/.codex/config.toml` → `[mcp_servers.eris-advisor]`)
 *
 * Invariants:
 *  - Every edit is idempotent: re-running reports `unchanged` and touches nothing.
 *  - Unrelated settings and other MCP servers in the user's config files are preserved verbatim.
 *  - Malformed existing JSON is refused (`advisor-setup-failed`) rather than overwritten.
 *  - Writes are atomic (temp file + rename) and `--dry-run` mutates nothing.
 */
export declare const SUPPORTED_HARNESSES: readonly ["claude", "opencode", "cursor", "codex"];
export type HarnessName = (typeof SUPPORTED_HARNESSES)[number];
export declare const MCP_SERVER_NAME = "eris-advisor";
export interface HarnessStatus {
    readonly harness: HarnessName;
    readonly path: string;
    readonly detected: boolean;
    readonly configured: boolean;
}
export interface HarnessAction {
    readonly harness: HarnessName;
    readonly path: string;
    readonly action: "configured" | "updated" | "unchanged" | "removed" | "not-configured" | "skipped";
    readonly detail?: string | undefined;
}
export type SetupFailure = {
    readonly ok: false;
    readonly path: string;
    readonly reason: string;
};
export declare function harnessConfigPath(home: string, harness: HarnessName): string;
export declare function isHarnessDetected(home: string, harness: HarnessName): boolean;
/** Determine whether `eris-advisor` is already registered in a harness config. */
export declare function inspectHarnesses(home: string): readonly HarnessStatus[];
/** Register `eris-advisor` in one harness config. */
export declare function wireHarness(home: string, harness: HarnessName, opts: {
    readonly command?: string | undefined;
    readonly dryRun: boolean;
}): {
    readonly ok: true;
    readonly result: HarnessAction;
} | SetupFailure;
/** Remove `eris-advisor` from one harness config without touching any other entry. */
export declare function unwireHarness(home: string, harness: HarnessName, opts: {
    readonly dryRun: boolean;
}): {
    readonly ok: true;
    readonly result: HarnessAction;
} | SetupFailure;
/** Parse repeated `--harness` flags into concrete harness names (`null` on unknown name). */
export declare function resolveTargetHarnesses(home: string, rawFlags: readonly string[]): readonly HarnessName[] | null;
