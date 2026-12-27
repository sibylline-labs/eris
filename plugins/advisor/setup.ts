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

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const SUPPORTED_HARNESSES = ["claude", "opencode", "cursor", "codex"] as const;
export type HarnessName = (typeof SUPPORTED_HARNESSES)[number];

export const MCP_SERVER_NAME = "eris-advisor";
const CODEX_START = "# >>> eris-advisor";
const CODEX_END = "# <<< eris-advisor";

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

export type SetupFailure = { readonly ok: false; readonly path: string; readonly reason: string };

export function harnessConfigPath(home: string, harness: HarnessName): string {
  switch (harness) {
    case "claude":
      return join(home, ".claude.json");
    case "opencode":
      return join(home, ".config", "opencode", "opencode.json");
    case "cursor":
      return join(home, ".cursor", "mcp.json");
    case "codex":
      return join(home, ".codex", "config.toml");
  }
}

export function isHarnessDetected(home: string, harness: HarnessName): boolean {
  switch (harness) {
    case "claude":
      return existsSync(join(home, ".claude.json")) || existsSync(join(home, ".claude"));
    case "opencode":
      return existsSync(join(home, ".config", "opencode")) || existsSync(join(home, ".opencode"));
    case "cursor":
      return existsSync(join(home, ".cursor"));
    case "codex":
      return existsSync(join(home, ".codex"));
  }
}

function readJsonObject(path: string): { readonly ok: true; readonly data: Record<string, unknown>; readonly existed: boolean } | SetupFailure {
  if (!existsSync(path)) return { ok: true, data: {}, existed: false };
  try {
    const raw = readFileSync(path, "utf8");
    const parsed: unknown = raw.trim() === "" ? {} : JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { ok: false, path, reason: `${path} must hold a JSON object` };
    }
    return { ok: true, data: parsed as Record<string, unknown>, existed: true };
  } catch (err) {
    return { ok: false, path, reason: `${path} is not valid JSON (${err instanceof Error ? err.message : String(err)})` };
  }
}

function writeAtomic(path: string, content: string): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.eris-advisor.${process.pid}.${Date.now()}.tmp`);
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, path);
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function isObjectRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Determine whether `eris-advisor` is already registered in a harness config. */
export function inspectHarnesses(home: string): readonly HarnessStatus[] {
  return SUPPORTED_HARNESSES.map((harness) => {
    const path = harnessConfigPath(home, harness);
    const detected = isHarnessDetected(home, harness);
    if (!existsSync(path)) return { harness, path, detected, configured: false };
    if (harness === "codex") {
      try {
        const text = readFileSync(path, "utf8");
        const configured = text.includes("[mcp_servers.eris-advisor]") || text.includes('[mcp_servers."eris-advisor"]');
        return { harness, path, detected, configured };
      } catch {
        return { harness, path, detected, configured: false };
      }
    }
    const read = readJsonObject(path);
    if (!read.ok) return { harness, path, detected, configured: false };
    if (harness === "opencode") {
      const mcp = isObjectRecord(read.data.mcp) ? read.data.mcp : null;
      const servers = mcp !== null && isObjectRecord(mcp.servers) ? mcp.servers : null;
      const configured = (servers !== null && MCP_SERVER_NAME in servers) || (mcp !== null && MCP_SERVER_NAME in mcp);
      return { harness, path, detected, configured };
    }
    const servers = isObjectRecord(read.data.mcpServers) ? read.data.mcpServers : null;
    return { harness, path, detected, configured: servers !== null && MCP_SERVER_NAME in servers };
  });
}

function codexBlock(command: string): string {
  return [
    CODEX_START,
    `[mcp_servers."${MCP_SERVER_NAME}"]`,
    `command = ${JSON.stringify(command)}`,
    'args = ["advisor", "mcp"]',
    CODEX_END,
  ].join("\n");
}

function stripCodexBlock(text: string): { readonly text: string; readonly removed: boolean } {
  const startIdx = text.indexOf(CODEX_START);
  if (startIdx >= 0) {
    const endIdx = text.indexOf(CODEX_END, startIdx);
    if (endIdx >= 0) {
      const before = text.slice(0, startIdx).replace(/\n+$/, "");
      const after = text.slice(endIdx + CODEX_END.length).replace(/^\n+/, "");
      const joined = [before, after].filter((s) => s !== "").join("\n\n");
      return { text: joined === "" ? "" : `${joined}\n`, removed: true };
    }
  }
  return { text, removed: false };
}

/** Register `eris-advisor` in one harness config. */
export function wireHarness(
  home: string,
  harness: HarnessName,
  opts: { readonly command?: string | undefined; readonly dryRun: boolean },
): { readonly ok: true; readonly result: HarnessAction } | SetupFailure {
  const path = harnessConfigPath(home, harness);
  const command = opts.command ?? "eris";

  if (harness === "codex") {
    const existing = existsSync(path) ? readFileSync(path, "utf8") : "";
    const block = codexBlock(command);
    if (existing.includes(block)) {
      return { ok: true, result: { harness, path, action: "unchanged" } };
    }
    const stripped = stripCodexBlock(existing);
    const hadRawSection = !stripped.removed && (existing.includes("[mcp_servers.eris-advisor]") || existing.includes('[mcp_servers."eris-advisor"]'));
    if (hadRawSection) {
      return { ok: true, result: { harness, path, action: "unchanged", detail: "manual [mcp_servers.eris-advisor] entry already present" } };
    }
    const next = stripped.text.trim() === "" ? `${block}\n` : `${stripped.text.replace(/\n+$/, "")}\n\n${block}\n`;
    if (!opts.dryRun) writeAtomic(path, next);
    return { ok: true, result: { harness, path, action: stripped.removed ? "updated" : "configured" } };
  }

  const read = readJsonObject(path);
  if (!read.ok) return read;
  const root: Record<string, unknown> = { ...read.data };

  if (harness === "opencode") {
    const entry = { type: "local", command: [command, "advisor", "mcp"] };
    const prevMcp = isObjectRecord(root.mcp) ? { ...root.mcp } : {};
    // OpenCode V2 uses `mcp.servers.<name>`; legacy V1 configs put entries directly under `mcp.<name>`.
    const useFlatV1 = !("servers" in prevMcp) && Object.values(prevMcp).some((v) => isObjectRecord(v) && typeof v.type === "string");
    if (useFlatV1) {
      const prevEntry = prevMcp[MCP_SERVER_NAME];
      if (sameJson(prevEntry, entry)) return { ok: true, result: { harness, path, action: "unchanged" } };
      prevMcp[MCP_SERVER_NAME] = entry;
      root.mcp = prevMcp;
      if (!opts.dryRun) writeAtomic(path, `${JSON.stringify(root, null, 2)}\n`);
      return { ok: true, result: { harness, path, action: prevEntry !== undefined ? "updated" : "configured" } };
    }
    const prevServers = isObjectRecord(prevMcp.servers) ? { ...prevMcp.servers } : {};
    const prevEntry = prevServers[MCP_SERVER_NAME];
    if (sameJson(prevEntry, entry)) return { ok: true, result: { harness, path, action: "unchanged" } };
    prevServers[MCP_SERVER_NAME] = entry;
    prevMcp.servers = prevServers;
    root.mcp = prevMcp;
    if (!opts.dryRun) writeAtomic(path, `${JSON.stringify(root, null, 2)}\n`);
    return { ok: true, result: { harness, path, action: prevEntry !== undefined ? "updated" : "configured" } };
  }

  // Claude Code (~/.claude.json) & Cursor (~/.cursor/mcp.json)
  const entry = harness === "claude" ? { type: "stdio", command, args: ["advisor", "mcp"] } : { command, args: ["advisor", "mcp"] };
  const prevServers = isObjectRecord(root.mcpServers) ? { ...root.mcpServers } : {};
  const prevEntry = prevServers[MCP_SERVER_NAME];
  if (sameJson(prevEntry, entry)) return { ok: true, result: { harness, path, action: "unchanged" } };
  prevServers[MCP_SERVER_NAME] = entry;
  root.mcpServers = prevServers;
  if (!opts.dryRun) writeAtomic(path, `${JSON.stringify(root, null, 2)}\n`);
  return { ok: true, result: { harness, path, action: prevEntry !== undefined ? "updated" : "configured" } };
}

/** Remove `eris-advisor` from one harness config without touching any other entry. */
export function unwireHarness(
  home: string,
  harness: HarnessName,
  opts: { readonly dryRun: boolean },
): { readonly ok: true; readonly result: HarnessAction } | SetupFailure {
  const path = harnessConfigPath(home, harness);
  if (!existsSync(path)) {
    return { ok: true, result: { harness, path, action: "not-configured" } };
  }

  if (harness === "codex") {
    const existing = readFileSync(path, "utf8");
    const stripped = stripCodexBlock(existing);
    if (!stripped.removed) return { ok: true, result: { harness, path, action: "not-configured" } };
    if (!opts.dryRun) writeAtomic(path, stripped.text);
    return { ok: true, result: { harness, path, action: "removed" } };
  }

  const read = readJsonObject(path);
  if (!read.ok) return read;
  const root: Record<string, unknown> = { ...read.data };

  if (harness === "opencode") {
    if (!isObjectRecord(root.mcp)) return { ok: true, result: { harness, path, action: "not-configured" } };
    const mcp = { ...root.mcp };
    let removed = false;
    if (isObjectRecord(mcp.servers) && MCP_SERVER_NAME in mcp.servers) {
      const servers = { ...mcp.servers };
      delete servers[MCP_SERVER_NAME];
      mcp.servers = servers;
      removed = true;
    }
    if (MCP_SERVER_NAME in mcp) {
      delete mcp[MCP_SERVER_NAME];
      removed = true;
    }
    if (!removed) return { ok: true, result: { harness, path, action: "not-configured" } };
    root.mcp = mcp;
    if (!opts.dryRun) writeAtomic(path, `${JSON.stringify(root, null, 2)}\n`);
    return { ok: true, result: { harness, path, action: "removed" } };
  }

  if (!isObjectRecord(root.mcpServers) || !(MCP_SERVER_NAME in root.mcpServers)) {
    return { ok: true, result: { harness, path, action: "not-configured" } };
  }
  const servers = { ...root.mcpServers };
  delete servers[MCP_SERVER_NAME];
  root.mcpServers = servers;
  if (!opts.dryRun) writeAtomic(path, `${JSON.stringify(root, null, 2)}\n`);
  return { ok: true, result: { harness, path, action: "removed" } };
}

/** Parse repeated `--harness` flags into concrete harness names (`null` on unknown name). */
export function resolveTargetHarnesses(home: string, rawFlags: readonly string[]): readonly HarnessName[] | null {
  if (rawFlags.length === 0) {
    const detected = SUPPORTED_HARNESSES.filter((h) => isHarnessDetected(home, h));
    return detected.length > 0 ? detected : ["claude", "opencode"];
  }
  const out = new Set<HarnessName>();
  for (const item of rawFlags) {
    for (const piece of item.split(",")) {
      const lower = piece.trim().toLowerCase();
      if (lower === "") continue;
      if (lower === "all") {
        for (const h of SUPPORTED_HARNESSES) out.add(h);
        continue;
      }
      if ((SUPPORTED_HARNESSES as readonly string[]).includes(lower)) {
        out.add(lower as HarnessName);
      } else {
        return null;
      }
    }
  }
  return [...out];
}
