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
      summary:
        "Spend, request, attenuate, revoke and administer mandate authority online (use, request, mint, revoke, inspect, list, status, tree, signers, break-glass, requests, policy, passkeys)",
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
    "mandate status": {
      summary: "Show the org's mandate governance state, active break-glass, and your signer roles and passkeys; spends nothing",
      json: true,
      usage: "[--output json]",
    },
    "mandate tree": {
      summary: "Show the mandates this login may read as a parent-to-child delegation tree; spends nothing",
      json: true,
      flags: [SESSION],
      usage: "[--session <id>] [--output json]",
    },
    "mandate signers": {
      summary: "List and revoke org mandate signer grants (list, revoke)",
    },
    "mandate signers list": {
      summary: "List the org's signer grants (owner, admin, auditor); spends nothing",
      json: true,
      usage: "[--output json]",
    },
    "mandate signers revoke": {
      summary: "Revoke a signer grant and end mandates signed under it",
      json: true,
      pos: ["grant_id"],
      usage: "<grant_id> [--output json]",
    },
    "mandate break-glass": {
      summary: "Veto a pending mandate break-glass request (veto)",
    },
    "mandate break-glass veto": {
      summary: "Veto a pending break-glass request for the org",
      json: true,
      pos: ["break_glass_id"],
      usage: "<break_glass_id> [--output json]",
    },
    "mandate requests": {
      summary: "List and reject pending mandate root requests (list, reject)",
    },
    "mandate requests list": {
      summary: "List mandate root requests visible to signers; spends nothing",
      json: true,
      usage: "[--output json]",
    },
    "mandate requests reject": {
      summary: "Reject a pending mandate root request",
      json: true,
      pos: ["request_id"],
      usage: "<request_id> [--output json]",
    },
    "mandate policy": {
      summary: "Read and update the org's mandate policy (get, set)",
    },
    "mandate policy get": {
      summary: "Show the org's mandate policy ceilings, defaults, browser rules and version history; spends nothing",
      json: true,
      usage: "[--output json]",
    },
    "mandate policy set": {
      summary: "Save the org's mandate policy; widening hands off to passkey approval in the browser",
      json: true,
      flags: [
        v("--file", "Read a full MandateOrgPolicy JSON document from this path (or '-' for stdin)", "path"),
        v("--ceiling-exp", "Ceiling lifetime (<n>s|<n>m|<n>h, integer seconds, or unset)", "dur|unset"),
        v("--ceiling-max-depth", "Ceiling delegation depth (0 to 16, or unset)", "n|unset"),
        v("--ceiling-max-uses", "Ceiling uses (1 to 10000, or unset)", "n|unset"),
        v("--default-exp", "Default lifetime (<n>s|<n>m|<n>h, integer seconds, or unset)", "dur|unset"),
        v("--default-max-depth", "Default delegation depth (0 to 16, or unset)", "n|unset"),
        v("--default-max-uses", "Default uses (1 to 10000, or unset)", "n|unset"),
        v("--browser-mode", "Browser policy mode: off, audit, or enforce", "off|audit|enforce"),
        r("--browser-deny", "Deny entry for browser_deny (repeatable; replaces the list)", "entry"),
        b("--clear-browser-deny", "Empty browser_deny"),
        v("--expected-version", "Optimistic concurrency version (defaults to the current policy version)", "n"),
        b("--dry-run", "Print the candidate policy and send nothing"),
        v("--mandate", "Explicit pre-minted org:configure?surface=mandate handle (ignores ambient ERIS_MANDATE)", "mnd_ handle"),
        SESSION,
        b("--no-wait", "Refuse widening immediately instead of opening a browser passkey approval request"),
        b("--no-open", "Print the passkey sign URL to stderr without auto-opening a browser"),
        v("--timeout", "How long to wait for passkey approval (60s to 3600s; default 5m)", "dur"),
      ],
      usage:
        "(--file <path> | [--ceiling-exp <dur|unset>] [--ceiling-max-depth <n|unset>] [--ceiling-max-uses <n|unset>] [--default-exp <dur|unset>] [--default-max-depth <n|unset>] [--default-max-uses <n|unset>] [--browser-mode off|audit|enforce] [--browser-deny <entry>... | --clear-browser-deny]) [--expected-version <n>] [--dry-run] [--mandate <mnd_ handle>] [--session <id>] [--no-wait] [--no-open] [--timeout <dur>] [--output json]",
    },
    "mandate passkeys": {
      summary: "Manage your enrolled mandate passkeys (remove)",
    },
    "mandate passkeys remove": {
      summary: "Remove one of your enrolled passkeys by credential id",
      json: true,
      pos: ["credential_id"],
      usage: "<credential_id> [--output json]",
    },
  },
  handlers: {
    mandate: async () => (await import("./mandate")).runMandate,
  },
});
