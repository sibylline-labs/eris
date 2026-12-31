/** `eris mandate`: spend, request, attenuate, revoke and read mandate authority online, for hooks, CI and agent sessions (docs/MANDATE.md). */

import { definePlugin } from "../../src/cli/plugin";

const b = <const N extends `--${string}`>(name: N, summary: string) => ({ name, takesValue: false, summary }) as const;
const r = <const N extends `--${string}`>(name: N, summary: string, valueName?: string) =>
  ({ name, takesValue: true, repeatable: true, summary, ...(valueName ? { valueName } : {}) }) as const;
const v = <const N extends `--${string}`>(name: N, summary: string, valueName?: string) =>
  ({ name, takesValue: true, summary, ...(valueName ? { valueName } : {}) }) as const;

const MANDATE = v("--mandate", "The mandate handle; ERIS_MANDATE when omitted", "mnd_ handle");
const SESSION = v("--session", "The presenting session id; the agent session's own when omitted", "id");
const SCOPE = r("--scope", "A mandate scope literal (sr:us:mandate:<domain>:<action>)", "sri");
const EXPIRES = (what: string) => v("--expires", what);
const MAX_USES = v("--max-uses", "How many times the mandate may be spent (1 to 10000)", "n");
const MAX_DEPTH = v("--max-depth", "How deep it may be attenuated (0 to 16; 0 is execute-only)", "n");

/** What `mandateClient()` answers: the module client.ts. */
export type MandateClient = typeof import("./client");

/** The client `eris mandate` calls the mandate service through, for a distribution verb that holds a handle; it loads Effect and Hera on the first call. */
export async function mandateClient(): Promise<MandateClient> {
  return import("./client");
}

export default definePlugin({
  name: "mandate",
  rows: {
    mandate: {
      impl: "ts",
      summary: "Spend, request, attenuate, revoke and read mandate authority online (use, request, mint, revoke, inspect, list)",
    },
    "mandate use": {
      summary: "Spend one use of a Mandate handle for a canonical scope; prints the use id (or MandateUseGranted under --output json)",
      json: true,
      flags: [MANDATE, v("--scope", "The scope to spend one use of (required)", "sri"), SESSION],
      usage: "--scope <sri> [--mandate <mnd_ handle>] [--session <id>] [--output json]",
    },
    "mandate request": {
      summary: "Ask a member to sign a passkey root for the given scopes; --wait polls until the handle is minted and prints it",
      json: true,
      flags: [
        SCOPE,
        EXPIRES("The root's life once signed (24h by default)"),
        MAX_USES,
        MAX_DEPTH,
        b("--wait", "Poll until the member signs, then print the minted handle"),
        v("--timeout", "Stop waiting after this long (needs --wait)"),
      ],
      usage:
        "--scope <sri>... [--expires <n>s|<n>m|<n>h] [--max-uses <n>] [--max-depth <n>] [--wait [--timeout <n>s|<n>m|<n>h]] [--output json]",
    },
    "mandate mint": {
      summary: "Attenuate a parent handle into a child handle for a subagent or loop; prints the child handle",
      json: true,
      flags: [
        v("--parent", "The parent handle to attenuate; ERIS_MANDATE when omitted", "mnd_ handle"),
        SCOPE,
        EXPIRES("The child's life (1h by default)"),
        MAX_USES,
        MAX_DEPTH,
        SESSION,
      ],
      usage:
        "--scope <sri>... [--parent <mnd_ handle>] [--expires <n>s|<n>m|<n>h] [--max-uses <n>] [--max-depth <n>] [--session <id>] [--output json]",
    },
    "mandate revoke": {
      summary: "End a mandate and every live child; a handle holder passes --mandate and its session",
      json: true,
      flags: [MANDATE, SESSION, b("--invalidate", "Refused: the service has no such mode")],
      pos: ["id?"],
      usage: "<mandate_id> [--mandate <mnd_ handle>] [--session <id>] [--invalidate] [--output json]",
    },
    "mandate inspect": {
      summary: "Read one mandate's scopes, expiry, uses and revocation; spends nothing",
      json: true,
      flags: [MANDATE, SESSION],
      pos: ["id?"],
      usage: "[<mandate_id> | --mandate <mnd_ handle>] [--session <id>] [--output json]",
    },
    "mandate list": {
      summary: "List the mandates this login may read: id, revoked, expiry, uses and scopes; spends nothing",
      json: true,
      flags: [SESSION],
      usage: "[--session <id>] [--output json]",
    },
  },
  handlers: {
    mandate: async () => (await import("./mandate")).runMandate,
  },
});
