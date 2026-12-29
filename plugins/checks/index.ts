/**
 * The checks plugin's manifest: `eris checks report` and `eris checks stats` (docs/CHECKS.md).
 *
 * Data plus a lazy handler thunk: nothing here loads Effect or Hera.
 */

import { definePlugin } from "../../src/cli/plugin";

const v = <const N extends `--${string}`>(name: N, valueName: string, summary: string) => ({ name, takesValue: true, valueName, summary }) as const;

export default definePlugin({
  name: "checks",
  rows: {
    checks: { impl: "ts", summary: "Report a check's verdict, and see what your checks caught (report, stats)" },
    "checks report": {
      summary: "Record the verdict of a check eris does not run itself, such as a CI script's",
      usage: "--tool <name> --verdict pass|fail [--slug <slug>=<n>]... [--duration-ms <n>]",
      flags: [
        v("--tool", "name", "The check's name, lower case (required)"),
        v("--verdict", "pass|fail", "What the check decided (required)"),
        { name: "--slug", takesValue: true, repeatable: true, valueName: "slug=n", summary: "A kebab-case finding slug and how often it was found; repeat for each" },
        v("--duration-ms", "n", "How long the check took, in milliseconds"),
      ],
    },
    "checks stats": {
      summary: "Runs, passes and failures by check and source, the top finding slugs, and what was caught then fixed",
      json: true,
      usage: "[--repo <owner/name>] [--days <n>] [--source all|local|ci] [--output json]",
      flags: [
        v("--repo", "owner/name", "Only this repository's runs"),
        v("--days", "n", "How many days back, 1 to 90 (default 7)"),
        v("--source", "all|local|ci", "Only runs from CI, or only local ones (default all)"),
      ],
    },
  },
  handlers: {
    checks: async () => (await import("./checks")).runChecks,
  },
  jsonFix: "  eris checks stats                        {contract, days, totals, by_tool, by_source, top_slugs, catches}\n",
});
