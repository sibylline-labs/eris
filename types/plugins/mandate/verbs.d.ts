/** verbs.ts — the argv helpers over this plugin's own rows. */
import { type SubIn } from "../../src/cli/gateway";
import plugin from "./index";
export declare const readVerbArgs: <P extends "mandate" | "mandate use" | "mandate request" | "mandate mint" | "mandate revoke" | "mandate inspect" | "mandate list" | "mandate status" | "mandate tree" | "mandate signers" | "mandate signers list" | "mandate signers revoke" | "mandate break-glass" | "mandate break-glass veto" | "mandate requests" | "mandate requests list" | "mandate requests reject" | "mandate policy" | "mandate policy get" | "mandate policy set" | "mandate passkeys" | "mandate passkeys remove">(path: P, argv: readonly string[], io: import("../../src/sdk").ArgSinks, opts?: import("../../src/sdk").ReadOptions) => import("../../src/sdk").RowArgs<{
    readonly mandate: {
        readonly impl: "ts";
        readonly summary: "Spend, request, attenuate, revoke and administer mandate authority online (use, request, mint, revoke, inspect, list, status, tree, signers, break-glass, requests, policy, passkeys)";
    };
    readonly "mandate use": {
        readonly summary: "Spend one use of a Mandate handle for a canonical scope; prints the use id (or MandateUseGranted under --output json)";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--scope";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--scope <sri> [--mandate <mnd_ handle>] [--session <id>] [--output json]";
    };
    readonly "mandate request": {
        readonly summary: "Ask a member to sign a passkey root for the given scopes; --wait polls until the handle is minted and prints it";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--scope";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--expires";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--max-uses";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--max-depth";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--wait";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--scope <sri>... [--expires <n>s|<n>m|<n>h] [--max-uses <n>] [--max-depth <n>] [--wait [--timeout <n>s|<n>m|<n>h]] [--output json]";
    };
    readonly "mandate mint": {
        readonly summary: "Attenuate a parent handle into a child handle for a subagent or loop; prints the child handle";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--parent";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--scope";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--expires";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--max-uses";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--max-depth";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--scope <sri>... [--parent <mnd_ handle>] [--expires <n>s|<n>m|<n>h] [--max-uses <n>] [--max-depth <n>] [--session <id>] [--output json]";
    };
    readonly "mandate revoke": {
        readonly summary: "End a mandate and every live child; a handle holder passes --mandate and its session";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--invalidate";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly pos: readonly ["id?"];
        readonly usage: "<mandate_id> [--mandate <mnd_ handle>] [--session <id>] [--invalidate] [--output json]";
    };
    readonly "mandate inspect": {
        readonly summary: "Read one mandate's scopes, expiry, uses and revocation; spends nothing";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["id?"];
        readonly usage: "[<mandate_id> | --mandate <mnd_ handle>] [--session <id>] [--output json]";
    };
    readonly "mandate list": {
        readonly summary: "List the mandates this login may read: id, revoked, expiry, uses and scopes; spends nothing";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--session <id>] [--output json]";
    };
    readonly "mandate status": {
        readonly summary: "Show the org's mandate governance state, active break-glass, and your signer roles and passkeys; spends nothing";
        readonly json: true;
        readonly usage: "[--output json]";
    };
    readonly "mandate tree": {
        readonly summary: "Show the mandates this login may read as a parent-to-child delegation tree; spends nothing";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--session <id>] [--output json]";
    };
    readonly "mandate signers": {
        readonly summary: "List and revoke org mandate signer grants (list, revoke)";
    };
    readonly "mandate signers list": {
        readonly summary: "List the org's signer grants (owner, admin, auditor); spends nothing";
        readonly json: true;
        readonly usage: "[--output json]";
    };
    readonly "mandate signers revoke": {
        readonly summary: "Revoke a signer grant and end mandates signed under it";
        readonly json: true;
        readonly pos: readonly ["grant_id"];
        readonly usage: "<grant_id> [--output json]";
    };
    readonly "mandate break-glass": {
        readonly summary: "Veto a pending mandate break-glass request (veto)";
    };
    readonly "mandate break-glass veto": {
        readonly summary: "Veto a pending break-glass request for the org";
        readonly json: true;
        readonly pos: readonly ["break_glass_id"];
        readonly usage: "<break_glass_id> [--output json]";
    };
    readonly "mandate requests": {
        readonly summary: "List and reject pending mandate root requests (list, reject)";
    };
    readonly "mandate requests list": {
        readonly summary: "List mandate root requests visible to signers; spends nothing";
        readonly json: true;
        readonly usage: "[--output json]";
    };
    readonly "mandate requests reject": {
        readonly summary: "Reject a pending mandate root request";
        readonly json: true;
        readonly pos: readonly ["request_id"];
        readonly usage: "<request_id> [--output json]";
    };
    readonly "mandate policy": {
        readonly summary: "Read and update the org's mandate policy (get, set)";
    };
    readonly "mandate policy get": {
        readonly summary: "Show the org's mandate policy ceilings, defaults, browser rules and version history; spends nothing";
        readonly json: true;
        readonly usage: "[--output json]";
    };
    readonly "mandate policy set": {
        readonly summary: "Save the org's mandate policy; widening hands off to passkey approval in the browser";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--file";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--ceiling-exp";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--ceiling-max-depth";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--ceiling-max-uses";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--default-exp";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--default-max-depth";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--default-max-uses";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--browser-mode";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--browser-deny";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly name: "--clear-browser-deny";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--expected-version";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--no-wait";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--no-open";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "(--file <path> | [--ceiling-exp <dur|unset>] [--ceiling-max-depth <n|unset>] [--ceiling-max-uses <n|unset>] [--default-exp <dur|unset>] [--default-max-depth <n|unset>] [--default-max-uses <n|unset>] [--browser-mode off|audit|enforce] [--browser-deny <entry>... | --clear-browser-deny]) [--expected-version <n>] [--dry-run] [--mandate <mnd_ handle>] [--session <id>] [--no-wait] [--no-open] [--timeout <dur>] [--output json]";
    };
    readonly "mandate passkeys": {
        readonly summary: "Manage your enrolled mandate passkeys (remove)";
    };
    readonly "mandate passkeys remove": {
        readonly summary: "Remove one of your enrolled passkeys by credential id";
        readonly json: true;
        readonly pos: readonly ["credential_id"];
        readonly usage: "<credential_id> [--output json]";
    };
}[P]> | null, usageLine: (path: "mandate" | "mandate use" | "mandate request" | "mandate mint" | "mandate revoke" | "mandate inspect" | "mandate list" | "mandate status" | "mandate tree" | "mandate signers" | "mandate signers list" | "mandate signers revoke" | "mandate break-glass" | "mandate break-glass veto" | "mandate requests" | "mandate requests list" | "mandate requests reject" | "mandate policy" | "mandate policy get" | "mandate policy set" | "mandate passkeys" | "mandate passkeys remove") => string, groupArgs: <G extends "mandate" | "mandate use" | "mandate request" | "mandate mint" | "mandate revoke" | "mandate inspect" | "mandate list" | "mandate status" | "mandate tree" | "mandate signers" | "mandate signers list" | "mandate signers revoke" | "mandate break-glass" | "mandate break-glass veto" | "mandate requests" | "mandate requests list" | "mandate requests reject" | "mandate policy" | "mandate policy get" | "mandate policy set" | "mandate passkeys" | "mandate passkeys remove">(group: G, argv: readonly string[]) => import("../../src/cli/gateway").BoundGroupArgs<{
    readonly mandate: {
        readonly impl: "ts";
        readonly summary: "Spend, request, attenuate, revoke and administer mandate authority online (use, request, mint, revoke, inspect, list, status, tree, signers, break-glass, requests, policy, passkeys)";
    };
    readonly "mandate use": {
        readonly summary: "Spend one use of a Mandate handle for a canonical scope; prints the use id (or MandateUseGranted under --output json)";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--scope";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--scope <sri> [--mandate <mnd_ handle>] [--session <id>] [--output json]";
    };
    readonly "mandate request": {
        readonly summary: "Ask a member to sign a passkey root for the given scopes; --wait polls until the handle is minted and prints it";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--scope";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--expires";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--max-uses";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--max-depth";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--wait";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--scope <sri>... [--expires <n>s|<n>m|<n>h] [--max-uses <n>] [--max-depth <n>] [--wait [--timeout <n>s|<n>m|<n>h]] [--output json]";
    };
    readonly "mandate mint": {
        readonly summary: "Attenuate a parent handle into a child handle for a subagent or loop; prints the child handle";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--parent";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--scope";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--expires";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--max-uses";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--max-depth";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--scope <sri>... [--parent <mnd_ handle>] [--expires <n>s|<n>m|<n>h] [--max-uses <n>] [--max-depth <n>] [--session <id>] [--output json]";
    };
    readonly "mandate revoke": {
        readonly summary: "End a mandate and every live child; a handle holder passes --mandate and its session";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--invalidate";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly pos: readonly ["id?"];
        readonly usage: "<mandate_id> [--mandate <mnd_ handle>] [--session <id>] [--invalidate] [--output json]";
    };
    readonly "mandate inspect": {
        readonly summary: "Read one mandate's scopes, expiry, uses and revocation; spends nothing";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["id?"];
        readonly usage: "[<mandate_id> | --mandate <mnd_ handle>] [--session <id>] [--output json]";
    };
    readonly "mandate list": {
        readonly summary: "List the mandates this login may read: id, revoked, expiry, uses and scopes; spends nothing";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--session <id>] [--output json]";
    };
    readonly "mandate status": {
        readonly summary: "Show the org's mandate governance state, active break-glass, and your signer roles and passkeys; spends nothing";
        readonly json: true;
        readonly usage: "[--output json]";
    };
    readonly "mandate tree": {
        readonly summary: "Show the mandates this login may read as a parent-to-child delegation tree; spends nothing";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--session <id>] [--output json]";
    };
    readonly "mandate signers": {
        readonly summary: "List and revoke org mandate signer grants (list, revoke)";
    };
    readonly "mandate signers list": {
        readonly summary: "List the org's signer grants (owner, admin, auditor); spends nothing";
        readonly json: true;
        readonly usage: "[--output json]";
    };
    readonly "mandate signers revoke": {
        readonly summary: "Revoke a signer grant and end mandates signed under it";
        readonly json: true;
        readonly pos: readonly ["grant_id"];
        readonly usage: "<grant_id> [--output json]";
    };
    readonly "mandate break-glass": {
        readonly summary: "Veto a pending mandate break-glass request (veto)";
    };
    readonly "mandate break-glass veto": {
        readonly summary: "Veto a pending break-glass request for the org";
        readonly json: true;
        readonly pos: readonly ["break_glass_id"];
        readonly usage: "<break_glass_id> [--output json]";
    };
    readonly "mandate requests": {
        readonly summary: "List and reject pending mandate root requests (list, reject)";
    };
    readonly "mandate requests list": {
        readonly summary: "List mandate root requests visible to signers; spends nothing";
        readonly json: true;
        readonly usage: "[--output json]";
    };
    readonly "mandate requests reject": {
        readonly summary: "Reject a pending mandate root request";
        readonly json: true;
        readonly pos: readonly ["request_id"];
        readonly usage: "<request_id> [--output json]";
    };
    readonly "mandate policy": {
        readonly summary: "Read and update the org's mandate policy (get, set)";
    };
    readonly "mandate policy get": {
        readonly summary: "Show the org's mandate policy ceilings, defaults, browser rules and version history; spends nothing";
        readonly json: true;
        readonly usage: "[--output json]";
    };
    readonly "mandate policy set": {
        readonly summary: "Save the org's mandate policy; widening hands off to passkey approval in the browser";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--file";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--ceiling-exp";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--ceiling-max-depth";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--ceiling-max-uses";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--default-exp";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--default-max-depth";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--default-max-uses";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--browser-mode";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--browser-deny";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly name: "--clear-browser-deny";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--expected-version";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--no-wait";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--no-open";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "(--file <path> | [--ceiling-exp <dur|unset>] [--ceiling-max-depth <n|unset>] [--ceiling-max-uses <n|unset>] [--default-exp <dur|unset>] [--default-max-depth <n|unset>] [--default-max-uses <n|unset>] [--browser-mode off|audit|enforce] [--browser-deny <entry>... | --clear-browser-deny]) [--expected-version <n>] [--dry-run] [--mandate <mnd_ handle>] [--session <id>] [--no-wait] [--no-open] [--timeout <dur>] [--output json]";
    };
    readonly "mandate passkeys": {
        readonly summary: "Manage your enrolled mandate passkeys (remove)";
    };
    readonly "mandate passkeys remove": {
        readonly summary: "Remove one of your enrolled passkeys by credential id";
        readonly json: true;
        readonly pos: readonly ["credential_id"];
        readonly usage: "<credential_id> [--output json]";
    };
}, G>;
/** A command path this plugin's rows declare. */
export type VerbPath = keyof typeof plugin.rows & string;
export type SubOf<G extends VerbPath> = SubIn<typeof plugin.rows, G>;
