/** `eris gates`: scaffold a repository's Gates CI check (init.ts, docs/GATES.md). */

import { definePlugin } from "../../src/cli/plugin";

export default definePlugin({
  name: "gates",
  rows: {
    gates: { impl: "ts", summary: "Scaffold this repository's Gates CI check (init) and read the org's Gates data (recent, attestations, show, usage, retention, archive, linear-teams, linear-projects); not gate receipts, see 'eris gate'" },
    "gates init": {
      summary: "Scaffold the repo's Gates CI check: repo.org, .claude/surfaces.yml, .github/workflows/gates.yml (idempotent)",
      flags: [
        { name: "--org", takesValue: true, valueName: "ulid", summary: "The org id; the signed-in org when omitted" },
        { name: "--apply-ruleset", takesValue: false, summary: "Also create a repository ruleset requiring the 'gates' check" },
        { name: "--dry-run", takesValue: false, summary: "Print what would be written or created; change nothing" },
        { name: "--no-workbench", takesValue: false, summary: "Do not offer to register the Eris agents with the Linear coding worker" },
      ],
      usage: "[--org <ulid>] [--apply-ruleset] [--dry-run] [--no-workbench]",
    },
    "gates recent": {
      summary: "The org's newest confirmed gate receipts, newest first (GET /v1/gates/receipts/recent)",
      json: true,
      flags: [{ name: "--limit", takesValue: true, valueName: "1..50", summary: "The most receipts to read (20 by default)" }],
      usage: "[--limit <1..50>]",
    },
    "gates attestations": {
      summary: "The org's newest CI check results, newest first (GET /v1/gates/attestations)",
      json: true,
      flags: [{ name: "--limit", takesValue: true, valueName: "1..100", summary: "The most results to read" }],
      usage: "[--limit <1..100>]",
    },
    "gates show": {
      summary: "One stored receipt, doctrine snapshot, review report or artifact copy, read by its sha",
      json: true,
      pos: ["kind?", "sha?"],
      usage: "<receipt|doctrine|review|artifact> <sha>",
      complete: [["receipt", "doctrine", "review", "artifact"]],
    },
    "gates usage": { summary: "The org's metered Gates calls this month against what its seats include and its cap (GET /v1/gates/usage)", json: true },
    "gates retention": {
      summary: "Show the org's forensic retention window, or set it (an org admin's); a set prints the change before it sends",
      json: true,
      flags: [{ name: "--dry-run", takesValue: false, summary: "On 'set', print the change and send nothing" }],
      pos: ["action?", "window?"],
      usage: "[show | set <off|1y|3y|7y> [--dry-run]]",
      complete: [["show", "set"], ["off", "1y", "3y", "7y"]],
    },
    "gates archive": {
      summary: "One page of the receipts recorded inside the retention window, oldest first, each with its stored text (GET /v1/gates/archive)",
      json: true,
      flags: [
        { name: "--after", takesValue: true, valueName: "cursor", summary: "The cursor a previous page's 'next' named" },
        { name: "--limit", takesValue: true, valueName: "1..50", summary: "The most receipts in the page (20 by default)" },
      ],
      usage: "[--after <cursor>] [--limit <1..50>]",
    },
    "gates linear-teams": {
      summary: "The org's tracker teams, for a policy scope override (GET /v1/linear/teams)",
      json: true,
      flags: [{ name: "--refresh", takesValue: false, summary: "Skip the gateway's 10-minute cache" }],
      usage: "[--refresh]",
    },
    "gates linear-projects": { summary: "The org's tracker projects, for a policy scope override (GET /v1/linear/projects)", json: true },
  },
  handlers: {
    gates: async () => (await import("./gates")).runGates,
  },
});
