/** `eris org-skills`: install the org's skills repo for your coding agents (org-skills.ts, docs/ORG-SKILLS.md). */

import { definePlugin } from "../../src/cli/plugin";

const b = <const N extends `--${string}`>(name: N, summary: string) => ({ name, takesValue: false, summary }) as const;

export default definePlugin({
  name: "org-skills",
  rows: {
    "org-skills": { impl: "ts", summary: "Your org's skills repo (Gates skills_repo): install it into ~/.claude, ~/.agents and ~/.config/opencode" },
    "org-skills install": {
      summary: "Fetch the org's skills repo into ~/.eris/skills/<orgId>/, lint it, and link it (refuses a home bound to another org)",
      json: true,
      flags: [
        b("--project", "Install into this repository's .claude/ only"),
        b("--switch-global", "Re-point a home linked to another org at this one"),
      ],
      usage: "[--project | --switch-global]",
      example: "eris org-skills install",
    },
  },
  handlers: {
    "org-skills": async () => (await import("./org-skills")).runOrgSkills,
  },
});
