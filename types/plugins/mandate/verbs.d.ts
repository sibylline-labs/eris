/** verbs.ts — the argv helpers over this plugin's own rows. */
import { type SubIn } from "../../src/cli/gateway";
import plugin from "./index";
export declare const readVerbArgs: <P extends "mandate" | "mandate use" | "mandate request" | "mandate mint" | "mandate revoke" | "mandate inspect" | "mandate list">(path: P, argv: readonly string[], io: import("../../src/sdk").ArgSinks, opts?: import("../../src/sdk").ReadOptions) => import("../../src/sdk").RowArgs<{
    readonly mandate: {
        readonly impl: "ts";
        readonly summary: "Spend, request, attenuate, revoke and read mandate authority online (use, request, mint, revoke, inspect, list)";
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
}[P]> | null, usageLine: (path: "mandate" | "mandate use" | "mandate request" | "mandate mint" | "mandate revoke" | "mandate inspect" | "mandate list") => string, groupArgs: <G extends "mandate" | "mandate use" | "mandate request" | "mandate mint" | "mandate revoke" | "mandate inspect" | "mandate list">(group: G, argv: readonly string[]) => import("../../src/cli/gateway").BoundGroupArgs<{
    readonly mandate: {
        readonly impl: "ts";
        readonly summary: "Spend, request, attenuate, revoke and read mandate authority online (use, request, mint, revoke, inspect, list)";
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
}, G>;
/** A command path this plugin's rows declare. */
export type VerbPath = keyof typeof plugin.rows & string;
export type SubOf<G extends VerbPath> = SubIn<typeof plugin.rows, G>;
