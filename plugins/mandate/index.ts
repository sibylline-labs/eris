/** `eris mandate`: spend, request, attenuate, revoke and read mandate authority online, for hooks, CI and agent sessions (docs/MANDATE.md). */

import { definePlugin } from "../../src/cli/plugin";

const b = <const N extends `--${string}`>(name: N) => ({ name, takesValue: false }) as const;
const r = <const N extends `--${string}`>(name: N) => ({ name, takesValue: true, repeatable: true }) as const;
const v = <const N extends `--${string}`>(name: N) => ({ name, takesValue: true }) as const;

export default definePlugin({
  name: "mandate",
  rows: {
    mandate: {
      impl: "ts",
      summary: "Spend, request, attenuate, revoke and read mandate authority online (use, request, mint, revoke, inspect)",
    },
    "mandate use": {
      summary: "Spend one use of a Mandate handle for a canonical scope; prints the use id (or MandateUseGranted under --output json)",
      json: true,
      flags: [v("--mandate"), v("--scope"), v("--session")],
      usage: "--scope <sri> [--mandate <mnd_ handle>] [--session <id>] [--output json]",
    },
    "mandate request": {
      summary: "Ask a member to sign a passkey root for the given scopes; --wait polls until the handle is minted and prints it",
      json: true,
      flags: [r("--scope"), v("--expires"), v("--max-uses"), v("--max-depth"), b("--wait"), v("--timeout")],
      usage:
        "--scope <sri>... [--expires <n>s|<n>m|<n>h] [--max-uses <n>] [--max-depth <n>] [--wait [--timeout <n>s|<n>m|<n>h]] [--output json]",
    },
    "mandate mint": {
      summary: "Attenuate a parent handle into a child handle for a subagent or loop; prints the child handle",
      json: true,
      flags: [v("--parent"), r("--scope"), v("--expires"), v("--max-uses"), v("--max-depth"), v("--session")],
      usage:
        "--scope <sri>... [--parent <mnd_ handle>] [--expires <n>s|<n>m|<n>h] [--max-uses <n>] [--max-depth <n>] [--session <id>] [--output json]",
    },
    "mandate revoke": {
      summary: "End a mandate and every live child; a handle holder passes --mandate and its session",
      json: true,
      flags: [v("--mandate"), v("--session"), b("--invalidate")],
      pos: ["id?"],
      usage: "<mandate_id> [--mandate <mnd_ handle>] [--session <id>] [--invalidate] [--output json]",
    },
    "mandate inspect": {
      summary: "Read one mandate's scopes, expiry, uses and revocation; spends nothing",
      json: true,
      flags: [v("--mandate"), v("--session")],
      pos: ["id?"],
      usage: "[<mandate_id> | --mandate <mnd_ handle>] [--session <id>] [--output json]",
    },
  },
  handlers: {
    mandate: async () => (await import("./mandate")).runMandate,
  },
});
