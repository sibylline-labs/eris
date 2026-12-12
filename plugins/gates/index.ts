/** `eris gates`: scaffold a repository's Gates CI check (init.ts, docs/GATES.md). */

import { definePlugin } from "../../src/cli/plugin";

export default definePlugin({
  name: "gates",
  rows: {
    gates: { impl: "ts", summary: "Scaffold this repository's Gates CI check (init); not gate receipts, see 'eris gate'" },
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
  },
  handlers: {
    gates: async () => (await import("./gates")).runGates,
  },
});
