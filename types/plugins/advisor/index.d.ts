/**
 * The advisor plugin's manifest: `eris advisor`, a cross-harness, zero-Eris-auth
 * second-opinion advisor (docs/ADVISOR.md).
 *
 * Data plus a lazy handler thunk: nothing here loads Effect, Hera, MCP or fs.
 */
export declare const ADVISOR_ROWS: {
    readonly advisor: {
        readonly impl: "ts";
        readonly summary: "Consult a stronger advisor model mid-task across harnesses — no Eris login required (ask, mcp, status, set, on, off, setup, uninstall)";
    };
    readonly "advisor ask": {
        readonly summary: "Ask the advisor model for strategic guidance on a plan, recurring error, or finished work";
        readonly json: true;
        readonly pos: readonly ["question?"];
        readonly flags: readonly [{
            readonly file?: boolean | undefined;
            readonly name: "--model";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--backend";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--context";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--file";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--transcript";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly name: "--diff";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--stdin";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--max-tokens";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--base-url";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly name: "--no-redact";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "[<question>] [--model <model>] [--backend <name>] [--context <text>] [--file <path>]... [--transcript <path>] [--session <id>] [--diff] [--stdin] [--max-tokens <n>] [--base-url <url>] [--no-redact]";
    };
    readonly "advisor mcp": {
        readonly summary: "Run the stdio MCP server exposing the read-only 'advisor' tool to any coding harness";
        readonly flags: readonly [{
            readonly file?: boolean | undefined;
            readonly name: "--model";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--backend";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--limit";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--max-tokens";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--base-url";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }];
        readonly usage: "[--model <model>] [--backend <name>] [--limit <n>] [--max-tokens <n>] [--base-url <url>]";
    };
    readonly "advisor status": {
        readonly summary: "Show the active advisor model, backend, limits, detected backends and wired harnesses";
        readonly json: true;
        readonly flags: readonly [];
        readonly usage: "";
    };
    readonly "advisor set": {
        readonly summary: "Save default advisor model, backend, session cap or subagent policy to ~/.eris/advisor.json";
        readonly json: true;
        readonly pos: readonly ["model?"];
        readonly flags: readonly [{
            readonly file?: boolean | undefined;
            readonly name: "--backend";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--limit";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--max-tokens";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--subagents";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--base-url";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }];
        readonly usage: "[<model>] [--backend <name>] [--limit <n>] [--max-tokens <n>] [--subagents on|off] [--base-url <url>]";
    };
    readonly "advisor on": {
        readonly summary: "Turn the advisor on using the saved model (default: opus)";
        readonly json: true;
        readonly flags: readonly [];
        readonly usage: "";
    };
    readonly "advisor off": {
        readonly summary: "Turn the advisor off without removing your harness setup";
        readonly json: true;
        readonly flags: readonly [];
        readonly usage: "";
    };
    readonly "advisor setup": {
        readonly summary: "Wire 'eris advisor mcp' into detected coding harnesses (Claude Code, OpenCode, Cursor, Codex) and install the eris-advisor skill";
        readonly json: true;
        readonly flags: readonly [{
            readonly file?: boolean | undefined;
            readonly name: "--harness";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--model";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--backend";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly name: "--no-skill";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "[--harness <name>]... [--model <model>] [--backend <name>] [--no-skill] [--dry-run]";
    };
    readonly "advisor uninstall": {
        readonly summary: "Remove 'eris advisor' MCP entries from coding harnesses";
        readonly json: true;
        readonly flags: readonly [{
            readonly file?: boolean | undefined;
            readonly name: "--harness";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "[--harness <name>]... [--dry-run]";
    };
};
declare const _default: import("../../src/sdk").ErisPlugin<{
    readonly advisor: {
        readonly impl: "ts";
        readonly summary: "Consult a stronger advisor model mid-task across harnesses — no Eris login required (ask, mcp, status, set, on, off, setup, uninstall)";
    };
    readonly "advisor ask": {
        readonly summary: "Ask the advisor model for strategic guidance on a plan, recurring error, or finished work";
        readonly json: true;
        readonly pos: readonly ["question?"];
        readonly flags: readonly [{
            readonly file?: boolean | undefined;
            readonly name: "--model";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--backend";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--context";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--file";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--transcript";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly name: "--diff";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--stdin";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--max-tokens";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--base-url";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly name: "--no-redact";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "[<question>] [--model <model>] [--backend <name>] [--context <text>] [--file <path>]... [--transcript <path>] [--session <id>] [--diff] [--stdin] [--max-tokens <n>] [--base-url <url>] [--no-redact]";
    };
    readonly "advisor mcp": {
        readonly summary: "Run the stdio MCP server exposing the read-only 'advisor' tool to any coding harness";
        readonly flags: readonly [{
            readonly file?: boolean | undefined;
            readonly name: "--model";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--backend";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--limit";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--max-tokens";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--base-url";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }];
        readonly usage: "[--model <model>] [--backend <name>] [--limit <n>] [--max-tokens <n>] [--base-url <url>]";
    };
    readonly "advisor status": {
        readonly summary: "Show the active advisor model, backend, limits, detected backends and wired harnesses";
        readonly json: true;
        readonly flags: readonly [];
        readonly usage: "";
    };
    readonly "advisor set": {
        readonly summary: "Save default advisor model, backend, session cap or subagent policy to ~/.eris/advisor.json";
        readonly json: true;
        readonly pos: readonly ["model?"];
        readonly flags: readonly [{
            readonly file?: boolean | undefined;
            readonly name: "--backend";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--limit";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--max-tokens";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--subagents";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--base-url";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }];
        readonly usage: "[<model>] [--backend <name>] [--limit <n>] [--max-tokens <n>] [--subagents on|off] [--base-url <url>]";
    };
    readonly "advisor on": {
        readonly summary: "Turn the advisor on using the saved model (default: opus)";
        readonly json: true;
        readonly flags: readonly [];
        readonly usage: "";
    };
    readonly "advisor off": {
        readonly summary: "Turn the advisor off without removing your harness setup";
        readonly json: true;
        readonly flags: readonly [];
        readonly usage: "";
    };
    readonly "advisor setup": {
        readonly summary: "Wire 'eris advisor mcp' into detected coding harnesses (Claude Code, OpenCode, Cursor, Codex) and install the eris-advisor skill";
        readonly json: true;
        readonly flags: readonly [{
            readonly file?: boolean | undefined;
            readonly name: "--harness";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--model";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly file?: boolean | undefined;
            readonly name: "--backend";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly name: "--no-skill";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "[--harness <name>]... [--model <model>] [--backend <name>] [--no-skill] [--dry-run]";
    };
    readonly "advisor uninstall": {
        readonly summary: "Remove 'eris advisor' MCP entries from coding harnesses";
        readonly json: true;
        readonly flags: readonly [{
            readonly file?: boolean | undefined;
            readonly name: "--harness";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "[--harness <name>]... [--dry-run]";
    };
}>;
export default _default;
