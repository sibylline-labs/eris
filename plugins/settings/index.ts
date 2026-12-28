/**
 * The settings plugin's manifest: `eris settings notifications`, the signed-in member's own
 * notification channel preferences (docs/SETTINGS.md).
 *
 * Data plus a lazy handler thunk: nothing here loads Effect or Hera.
 */

import { definePlugin } from "../../src/cli/plugin";

const channel = <const N extends `--${string}`>(name: N, what: string) =>
  ({ name, takesValue: true, valueName: "on|off", summary: `Turn ${what} on or off` }) as const;

export default definePlugin({
  name: "settings",
  rows: {
    settings: { impl: "ts", summary: "Read and change your own settings (notifications)" },
    "settings notifications": {
      summary: "Show which channels notify you (push, Slack, email), or turn one on or off",
      json: true,
      usage: "[--push on|off] [--slack on|off] [--email on|off] [--output json]",
      flags: [
        channel("--push", "browser and app Web Push notifications"),
        channel("--slack", "Slack notifications"),
        channel("--email", "email notifications"),
      ],
    },
  },
  handlers: {
    settings: async () => (await import("./settings")).runSettings,
  },
  jsonFix: "  eris settings notifications              {push, slack, email, devices, push_configured}\n",
});
