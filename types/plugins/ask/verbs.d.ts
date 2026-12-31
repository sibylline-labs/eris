/** verbs.ts — the argv helpers over this plugin's own rows. */
export declare const readVerbArgs: <P extends "ask" | "ask wait" | "ask show" | "ask list" | "ask withdraw" | "ask stats">(path: P, argv: readonly string[], io: import("../../src/sdk").ArgSinks, opts?: import("../../src/sdk").ReadOptions) => import("../../src/sdk").RowArgs<{
    readonly ask: {
        readonly impl: "ts";
        readonly summary: "Ask the operator a question as a tracked record (wait, show, list, withdraw, stats); prints the ask id";
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--option";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--recommend";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--blocking";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--door";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--pr";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--link";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--sign-url";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["question?"];
        readonly usage: "\"<question>\" --issue <KEY> [--option <id>[=<label>]]... [--recommend <id>] [--blocking] [--door one-way|two-way] [--pr <N>] [--link <https-url>]... [--sign-url <https-url>] [--actor <who>]";
    };
    readonly "ask wait": {
        readonly summary: "Block until an ask is answered; print the option id or text (exit 3 withdrawn, 4 held, 124 on --timeout)";
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["id?"];
        readonly usage: "<id> [--timeout <n>s|<n>m|<n>h]";
    };
    readonly "ask show": {
        readonly summary: "Print one ask: its state, answer or hold reason";
        readonly json: true;
        readonly pos: readonly ["id?"];
        readonly usage: "<id>";
    };
    readonly "ask list": {
        readonly summary: "List asks, one tab-separated row each";
        readonly flags: readonly [{
            readonly name: "--open";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--open] [--issue <KEY>]";
    };
    readonly "ask withdraw": {
        readonly summary: "Withdraw an open or held ask; --note is posted in the withdrawal reply on its Linear issue";
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--note";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["id?"];
        readonly usage: "<id> [--note <text>]";
    };
    readonly "ask stats": {
        readonly summary: "Ask counts, joins, states, time-to-answer and timeouts per issue";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--since";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--since <n>d|<n>h]";
    };
}[P]> | null, usageLine: (path: "ask" | "ask wait" | "ask show" | "ask list" | "ask withdraw" | "ask stats") => string, groupArgs: <G extends "ask" | "ask wait" | "ask show" | "ask list" | "ask withdraw" | "ask stats">(group: G, argv: readonly string[]) => import("../../src/cli/gateway").BoundGroupArgs<{
    readonly ask: {
        readonly impl: "ts";
        readonly summary: "Ask the operator a question as a tracked record (wait, show, list, withdraw, stats); prints the ask id";
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--option";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--recommend";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--blocking";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--door";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--pr";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--link";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--sign-url";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["question?"];
        readonly usage: "\"<question>\" --issue <KEY> [--option <id>[=<label>]]... [--recommend <id>] [--blocking] [--door one-way|two-way] [--pr <N>] [--link <https-url>]... [--sign-url <https-url>] [--actor <who>]";
    };
    readonly "ask wait": {
        readonly summary: "Block until an ask is answered; print the option id or text (exit 3 withdrawn, 4 held, 124 on --timeout)";
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["id?"];
        readonly usage: "<id> [--timeout <n>s|<n>m|<n>h]";
    };
    readonly "ask show": {
        readonly summary: "Print one ask: its state, answer or hold reason";
        readonly json: true;
        readonly pos: readonly ["id?"];
        readonly usage: "<id>";
    };
    readonly "ask list": {
        readonly summary: "List asks, one tab-separated row each";
        readonly flags: readonly [{
            readonly name: "--open";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--open] [--issue <KEY>]";
    };
    readonly "ask withdraw": {
        readonly summary: "Withdraw an open or held ask; --note is posted in the withdrawal reply on its Linear issue";
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--note";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["id?"];
        readonly usage: "<id> [--note <text>]";
    };
    readonly "ask stats": {
        readonly summary: "Ask counts, joins, states, time-to-answer and timeouts per issue";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--since";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--since <n>d|<n>h]";
    };
}, G>;
