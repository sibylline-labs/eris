/** `eris gates`: scaffold a repository's Gates CI check (init.ts, docs/GATES.md). */

import { definePlugin } from "../../src/cli/plugin";

export default definePlugin({
  name: "gates",
  rows: {
    gates: { impl: "ts", summary: "Scaffold this repository's Gates CI check (init); not gate receipts, see 'eris gate'" },
    "gates init": {
      summary: "Scaffold the repo's Gates CI check: repo.org, .claude/surfaces.yml, .github/workflows/gates.yml (idempotent)",
      flags: [
        { name: "--org", takesValue: true },
        { name: "--apply-ruleset", takesValue: false },
        { name: "--dry-run", takesValue: false },
      ],
      usage: "[--org <ulid>] [--apply-ruleset] [--dry-run]",
    },
  },
  handlers: {
    gates: async () => (await import("./gates")).runGates,
  },
});
