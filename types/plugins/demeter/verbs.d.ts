/** verbs.ts — the argv helpers over this plugin's own rows. */
import { type SubIn } from "../../src/cli/gateway";
import plugin from "./index";
export declare const readVerbArgs: <P extends "demeter" | "demeter connect-github" | "demeter connect-github status" | "demeter connect-github start" | "demeter connect-github exchange" | "demeter connect-github repos" | "demeter connect-github unbind" | "demeter templates" | "demeter templates list" | "demeter templates warm" | "demeter templates refresh" | "demeter settings" | "demeter settings get" | "demeter settings set" | "demeter triggers" | "demeter triggers list" | "demeter triggers create" | "demeter triggers update" | "demeter triggers enable" | "demeter triggers disable" | "demeter triggers delete" | "demeter connectors" | "demeter connectors list" | "demeter connectors get" | "demeter connectors create" | "demeter connectors update" | "demeter connectors rotate-secret" | "demeter connectors test" | "demeter connectors delete" | "demeter run" | "demeter runs" | "demeter get" | "demeter cancel" | "demeter attach">(path: P, argv: readonly string[], io: import("../../src/sdk").ArgSinks, opts?: import("../../src/sdk").ReadOptions) => import("../../src/sdk").RowArgs<{
    readonly demeter: {
        readonly impl: "ts";
        readonly summary: "Operate Demeter cloud agent runs (connect-github, templates, triggers, connectors, settings, run, runs, get, cancel, attach)";
    };
    readonly "demeter connect-github": {
        readonly summary: "Bind Demeter GitHub App installations and choose allowed repos";
    };
    readonly "demeter connect-github status": {
        readonly summary: "Show every bound installation and its installed and allowed repos";
        readonly json: true;
        readonly usage: "[--output json]";
    };
    readonly "demeter connect-github start": {
        readonly summary: "Print GitHub's install (or authorize) URL and the signed state to exchange";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--mode";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--mode install|authorize] [--output json]";
    };
    readonly "demeter connect-github exchange": {
        readonly summary: "Finish the bind with the code and state GitHub's callback carried";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--code";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--state";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--cookie-state";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--installation-id";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--code <code> --state <state> --cookie-state <state printed by start> [--installation-id <n>] [--output json]";
    };
    readonly "demeter connect-github repos": {
        readonly summary: "Replace the allowed-repo list across every bound organization; with no repos, --yes clears it";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--yes";
            readonly takesValue: false;
            readonly alias: "-y";
            readonly summary: "Confirm the change";
        }];
        readonly pos: readonly ["repos..."];
        readonly usage: "<owner/repo>... | --yes [--output json]";
    };
    readonly "demeter connect-github unbind": {
        readonly summary: "Unbind one installation (--installation-id) or every bound installation and revoke its minted tokens";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--installation-id";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--yes";
            readonly takesValue: false;
            readonly alias: "-y";
            readonly summary: "Confirm the change";
        }];
        readonly usage: "--installation-id <n> | --yes [--output json]";
    };
    readonly "demeter templates": {
        readonly summary: "Manage the paused per-repo template checkpoints";
    };
    readonly "demeter templates list": {
        readonly summary: "List the org's templates";
        readonly json: true;
        readonly usage: "[--output json]";
    };
    readonly "demeter templates warm": {
        readonly summary: "Start a template for a repo, or answer the live one";
        readonly json: true;
        readonly pos: readonly ["repo"];
        readonly usage: "<owner/repo> [--output json]";
    };
    readonly "demeter templates refresh": {
        readonly summary: "Build a new template generation beside the warm one";
        readonly json: true;
        readonly pos: readonly ["repo"];
        readonly usage: "<owner/repo> [--output json]";
    };
    readonly "demeter settings": {
        readonly summary: "Read and change the org's Demeter settings";
    };
    readonly "demeter settings get": {
        readonly summary: "Show whether Linear session runs attest their checks";
        readonly json: true;
        readonly usage: "[--output json]";
    };
    readonly "demeter settings set": {
        readonly summary: "Turn attesting on or off for Linear session runs";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--attest-linear-sessions";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--attest-linear-sessions on|off [--output json]";
    };
    readonly "demeter triggers": {
        readonly summary: "Manage the bus triggers that start runs";
    };
    readonly "demeter triggers list": {
        readonly summary: "List the org's triggers";
        readonly json: true;
        readonly usage: "[--output json]";
    };
    readonly "demeter triggers create": {
        readonly summary: "Create a trigger from the yak-backlog-pickup or logfire-alert-triage preset";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--name";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--preset";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--event-type";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--subject";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--label";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--labels-none";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--team";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--project-slug";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--action";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--cooldown-seconds";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--clear";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--attest-on-complete";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--disabled";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "--repo <owner/repo> --preset yak-backlog-pickup|logfire-alert-triage [--name <name>] [--team <KEY>] [--label <name|id>]... [--labels-none <name|id>]... [--project-slug <slug>] [--event-type linear.issue|logfire.alert]... [--subject <glob>]... [--action <name>]... [--cooldown-seconds <60-86400>] [--clear labels-none|actions]... [--attest-on-complete on|off] [--disabled] [--output json]";
    };
    readonly "demeter triggers update": {
        readonly summary: "Change the fields you name on a trigger; the change is printed before it is sent";
        readonly json: true;
        readonly pos: readonly ["triggerId"];
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--name";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--preset";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--event-type";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--subject";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--label";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--labels-none";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--team";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--action";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--cooldown-seconds";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--attest-on-complete";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--clear";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: "Print the change and send nothing";
        }];
        readonly usage: "<triggerId> [--name <name>] [--repo <owner/repo>] [--preset yak-backlog-pickup|logfire-alert-triage] [--event-type linear.issue|logfire.alert]... [--subject <glob>]... [--team <KEY>] [--label <name|id>]... [--labels-none <name|id>]... [--action <name>]... [--cooldown-seconds <60-86400>] [--attest-on-complete on|off] [--clear subjects|labels|labels-none|actions]... [--dry-run] [--output json]";
    };
    readonly "demeter triggers enable": {
        readonly summary: "Turn a trigger on";
        readonly json: true;
        readonly pos: readonly ["triggerId"];
        readonly usage: "<triggerId> [--output json]";
    };
    readonly "demeter triggers disable": {
        readonly summary: "Turn a trigger off";
        readonly json: true;
        readonly pos: readonly ["triggerId"];
        readonly usage: "<triggerId> [--output json]";
    };
    readonly "demeter triggers delete": {
        readonly summary: "Delete a trigger";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--yes";
            readonly takesValue: false;
            readonly alias: "-y";
            readonly summary: "Confirm the change";
        }];
        readonly pos: readonly ["triggerId"];
        readonly usage: "<triggerId> --yes [--output json]";
    };
    readonly "demeter connectors": {
        readonly summary: "Manage the outside services runs may call, and how they sign in to each";
    };
    readonly "demeter connectors list": {
        readonly summary: "List the org's connectors";
        readonly json: true;
        readonly usage: "[--output json]";
    };
    readonly "demeter connectors get": {
        readonly summary: "Show a connector, with the trust its provider needs and, for Google Cloud, the commands that set it up";
        readonly json: true;
        readonly pos: readonly ["name"];
        readonly usage: "<name> [--output json]";
    };
    readonly "demeter connectors create": {
        readonly summary: "Add a connector; a static secret is read from stdin or a hidden prompt, never from an argument";
        readonly json: true;
        readonly pos: readonly ["name"];
        readonly extraHint: "a secret is read from stdin or a hidden prompt, never from an argument";
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--auth";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--audience";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--service-account";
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
            readonly name: "--ttl-seconds";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--header-name";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--host";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--method";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--path-prefix";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--exact-path";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly name: "--all-repos";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--trigger";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly name: "--all-triggers";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--env";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--kube-cluster";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--kube-host";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--kube-namespace";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "<name> --auth gcp-wif|oidc-bearer|static-bearer|static-header --host <host>... --method <METHOD>... (--path-prefix </path> | --exact-path </path>)... (--repo <owner/repo>... | --all-repos) (--trigger <kind>... | --all-triggers) [--audience <audience>] [--service-account <email>] [--scope <url>]... [--ttl-seconds <30-300>] [--header-name <name>] [--env <NAME=value>]... [--kube-cluster <name>] [--kube-host <host>] [--kube-namespace <name>] [--output json]";
    };
    readonly "demeter connectors update": {
        readonly summary: "Change the fields you name on a connector; the change, and what happens to its secret, is printed before it is sent";
        readonly json: true;
        readonly pos: readonly ["name"];
        readonly extraHint: "a secret is read from stdin or a hidden prompt, never from an argument";
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--auth";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--audience";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--service-account";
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
            readonly name: "--ttl-seconds";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--header-name";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--host";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--method";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--path-prefix";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--exact-path";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly name: "--all-repos";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--trigger";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly name: "--all-triggers";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--env";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--kube-cluster";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--kube-host";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--kube-namespace";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--clear";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: "Print the change and send nothing";
        }, {
            readonly name: "--yes";
            readonly takesValue: false;
            readonly alias: "-y";
            readonly summary: "Allow an edit that deletes the sealed secret";
        }];
        readonly usage: "<name> [--auth gcp-wif|oidc-bearer|static-bearer|static-header] [--audience <audience>] [--service-account <email>] [--scope <url>]... [--ttl-seconds <30-300>] [--header-name <name>] [--host <host>]... [--method <METHOD>]... [--path-prefix </path>]... [--exact-path </path>]... [--repo <owner/repo>... | --all-repos] [--trigger <kind>... | --all-triggers] [--env <NAME=value>]... [--kube-cluster <name>] [--kube-host <host>] [--kube-namespace <name>] [--clear env|kubeconfig|scopes]... [--dry-run] [--yes] [--output json]";
    };
    readonly "demeter connectors rotate-secret": {
        readonly summary: "Replace a static connector's secret, read from stdin or a hidden prompt";
        readonly json: true;
        readonly pos: readonly ["name"];
        readonly extraHint: "a secret is read from stdin or a hidden prompt, never from an argument";
        readonly usage: "<name> [--output json]";
    };
    readonly "demeter connectors test": {
        readonly summary: "Sign in as a run would and check each host answers; a failed check exits 3";
        readonly json: true;
        readonly pos: readonly ["name"];
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "<name> [--repo <owner/repo>] [--output json]";
    };
    readonly "demeter connectors delete": {
        readonly summary: "Delete a connector and its sealed secret";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--yes";
            readonly takesValue: false;
            readonly alias: "-y";
            readonly summary: "Confirm the change";
        }];
        readonly pos: readonly ["name"];
        readonly usage: "<name> --yes [--output json]";
    };
    readonly "demeter run": {
        readonly summary: "Dispatch a cloud agent run now";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--profile";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--prompt";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--budget-usd";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--idempotency-key";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--repo <owner/repo> (--prompt <text> | --issue <KEY>) [--profile <name>] [--budget-usd <n>] [--idempotency-key <key>] [--output json]";
    };
    readonly "demeter runs": {
        readonly summary: "List runs, newest first";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--status";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--limit";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--cursor";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--status <status>] [--limit <1-50>] [--cursor <cursor>] [--output json]";
    };
    readonly "demeter get": {
        readonly summary: "Show one run, with its summary and pull request";
        readonly json: true;
        readonly pos: readonly ["runId"];
        readonly usage: "<runId> [--output json]";
    };
    readonly "demeter cancel": {
        readonly summary: "Cancel a run";
        readonly json: true;
        readonly pos: readonly ["runId"];
        readonly usage: "<runId> [--output json]";
    };
    readonly "demeter attach": {
        readonly summary: "Mint a 15-minute password and open the run's OpenCode session";
        readonly pos: readonly ["runId"];
        readonly usage: "<runId>";
    };
}[P]> | null, usageLine: (path: "demeter" | "demeter connect-github" | "demeter connect-github status" | "demeter connect-github start" | "demeter connect-github exchange" | "demeter connect-github repos" | "demeter connect-github unbind" | "demeter templates" | "demeter templates list" | "demeter templates warm" | "demeter templates refresh" | "demeter settings" | "demeter settings get" | "demeter settings set" | "demeter triggers" | "demeter triggers list" | "demeter triggers create" | "demeter triggers update" | "demeter triggers enable" | "demeter triggers disable" | "demeter triggers delete" | "demeter connectors" | "demeter connectors list" | "demeter connectors get" | "demeter connectors create" | "demeter connectors update" | "demeter connectors rotate-secret" | "demeter connectors test" | "demeter connectors delete" | "demeter run" | "demeter runs" | "demeter get" | "demeter cancel" | "demeter attach") => string, groupArgs: <G extends "demeter" | "demeter connect-github" | "demeter connect-github status" | "demeter connect-github start" | "demeter connect-github exchange" | "demeter connect-github repos" | "demeter connect-github unbind" | "demeter templates" | "demeter templates list" | "demeter templates warm" | "demeter templates refresh" | "demeter settings" | "demeter settings get" | "demeter settings set" | "demeter triggers" | "demeter triggers list" | "demeter triggers create" | "demeter triggers update" | "demeter triggers enable" | "demeter triggers disable" | "demeter triggers delete" | "demeter connectors" | "demeter connectors list" | "demeter connectors get" | "demeter connectors create" | "demeter connectors update" | "demeter connectors rotate-secret" | "demeter connectors test" | "demeter connectors delete" | "demeter run" | "demeter runs" | "demeter get" | "demeter cancel" | "demeter attach">(group: G, argv: readonly string[]) => import("../../src/cli/gateway").BoundGroupArgs<{
    readonly demeter: {
        readonly impl: "ts";
        readonly summary: "Operate Demeter cloud agent runs (connect-github, templates, triggers, connectors, settings, run, runs, get, cancel, attach)";
    };
    readonly "demeter connect-github": {
        readonly summary: "Bind Demeter GitHub App installations and choose allowed repos";
    };
    readonly "demeter connect-github status": {
        readonly summary: "Show every bound installation and its installed and allowed repos";
        readonly json: true;
        readonly usage: "[--output json]";
    };
    readonly "demeter connect-github start": {
        readonly summary: "Print GitHub's install (or authorize) URL and the signed state to exchange";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--mode";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--mode install|authorize] [--output json]";
    };
    readonly "demeter connect-github exchange": {
        readonly summary: "Finish the bind with the code and state GitHub's callback carried";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--code";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--state";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--cookie-state";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--installation-id";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--code <code> --state <state> --cookie-state <state printed by start> [--installation-id <n>] [--output json]";
    };
    readonly "demeter connect-github repos": {
        readonly summary: "Replace the allowed-repo list across every bound organization; with no repos, --yes clears it";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--yes";
            readonly takesValue: false;
            readonly alias: "-y";
            readonly summary: "Confirm the change";
        }];
        readonly pos: readonly ["repos..."];
        readonly usage: "<owner/repo>... | --yes [--output json]";
    };
    readonly "demeter connect-github unbind": {
        readonly summary: "Unbind one installation (--installation-id) or every bound installation and revoke its minted tokens";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--installation-id";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--yes";
            readonly takesValue: false;
            readonly alias: "-y";
            readonly summary: "Confirm the change";
        }];
        readonly usage: "--installation-id <n> | --yes [--output json]";
    };
    readonly "demeter templates": {
        readonly summary: "Manage the paused per-repo template checkpoints";
    };
    readonly "demeter templates list": {
        readonly summary: "List the org's templates";
        readonly json: true;
        readonly usage: "[--output json]";
    };
    readonly "demeter templates warm": {
        readonly summary: "Start a template for a repo, or answer the live one";
        readonly json: true;
        readonly pos: readonly ["repo"];
        readonly usage: "<owner/repo> [--output json]";
    };
    readonly "demeter templates refresh": {
        readonly summary: "Build a new template generation beside the warm one";
        readonly json: true;
        readonly pos: readonly ["repo"];
        readonly usage: "<owner/repo> [--output json]";
    };
    readonly "demeter settings": {
        readonly summary: "Read and change the org's Demeter settings";
    };
    readonly "demeter settings get": {
        readonly summary: "Show whether Linear session runs attest their checks";
        readonly json: true;
        readonly usage: "[--output json]";
    };
    readonly "demeter settings set": {
        readonly summary: "Turn attesting on or off for Linear session runs";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--attest-linear-sessions";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--attest-linear-sessions on|off [--output json]";
    };
    readonly "demeter triggers": {
        readonly summary: "Manage the bus triggers that start runs";
    };
    readonly "demeter triggers list": {
        readonly summary: "List the org's triggers";
        readonly json: true;
        readonly usage: "[--output json]";
    };
    readonly "demeter triggers create": {
        readonly summary: "Create a trigger from the yak-backlog-pickup or logfire-alert-triage preset";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--name";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--preset";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--event-type";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--subject";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--label";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--labels-none";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--team";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--project-slug";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--action";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--cooldown-seconds";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--clear";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--attest-on-complete";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--disabled";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "--repo <owner/repo> --preset yak-backlog-pickup|logfire-alert-triage [--name <name>] [--team <KEY>] [--label <name|id>]... [--labels-none <name|id>]... [--project-slug <slug>] [--event-type linear.issue|logfire.alert]... [--subject <glob>]... [--action <name>]... [--cooldown-seconds <60-86400>] [--clear labels-none|actions]... [--attest-on-complete on|off] [--disabled] [--output json]";
    };
    readonly "demeter triggers update": {
        readonly summary: "Change the fields you name on a trigger; the change is printed before it is sent";
        readonly json: true;
        readonly pos: readonly ["triggerId"];
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--name";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--preset";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--event-type";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--subject";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--label";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--labels-none";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--team";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--action";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--cooldown-seconds";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--attest-on-complete";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--clear";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: "Print the change and send nothing";
        }];
        readonly usage: "<triggerId> [--name <name>] [--repo <owner/repo>] [--preset yak-backlog-pickup|logfire-alert-triage] [--event-type linear.issue|logfire.alert]... [--subject <glob>]... [--team <KEY>] [--label <name|id>]... [--labels-none <name|id>]... [--action <name>]... [--cooldown-seconds <60-86400>] [--attest-on-complete on|off] [--clear subjects|labels|labels-none|actions]... [--dry-run] [--output json]";
    };
    readonly "demeter triggers enable": {
        readonly summary: "Turn a trigger on";
        readonly json: true;
        readonly pos: readonly ["triggerId"];
        readonly usage: "<triggerId> [--output json]";
    };
    readonly "demeter triggers disable": {
        readonly summary: "Turn a trigger off";
        readonly json: true;
        readonly pos: readonly ["triggerId"];
        readonly usage: "<triggerId> [--output json]";
    };
    readonly "demeter triggers delete": {
        readonly summary: "Delete a trigger";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--yes";
            readonly takesValue: false;
            readonly alias: "-y";
            readonly summary: "Confirm the change";
        }];
        readonly pos: readonly ["triggerId"];
        readonly usage: "<triggerId> --yes [--output json]";
    };
    readonly "demeter connectors": {
        readonly summary: "Manage the outside services runs may call, and how they sign in to each";
    };
    readonly "demeter connectors list": {
        readonly summary: "List the org's connectors";
        readonly json: true;
        readonly usage: "[--output json]";
    };
    readonly "demeter connectors get": {
        readonly summary: "Show a connector, with the trust its provider needs and, for Google Cloud, the commands that set it up";
        readonly json: true;
        readonly pos: readonly ["name"];
        readonly usage: "<name> [--output json]";
    };
    readonly "demeter connectors create": {
        readonly summary: "Add a connector; a static secret is read from stdin or a hidden prompt, never from an argument";
        readonly json: true;
        readonly pos: readonly ["name"];
        readonly extraHint: "a secret is read from stdin or a hidden prompt, never from an argument";
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--auth";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--audience";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--service-account";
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
            readonly name: "--ttl-seconds";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--header-name";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--host";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--method";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--path-prefix";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--exact-path";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly name: "--all-repos";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--trigger";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly name: "--all-triggers";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--env";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--kube-cluster";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--kube-host";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--kube-namespace";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "<name> --auth gcp-wif|oidc-bearer|static-bearer|static-header --host <host>... --method <METHOD>... (--path-prefix </path> | --exact-path </path>)... (--repo <owner/repo>... | --all-repos) (--trigger <kind>... | --all-triggers) [--audience <audience>] [--service-account <email>] [--scope <url>]... [--ttl-seconds <30-300>] [--header-name <name>] [--env <NAME=value>]... [--kube-cluster <name>] [--kube-host <host>] [--kube-namespace <name>] [--output json]";
    };
    readonly "demeter connectors update": {
        readonly summary: "Change the fields you name on a connector; the change, and what happens to its secret, is printed before it is sent";
        readonly json: true;
        readonly pos: readonly ["name"];
        readonly extraHint: "a secret is read from stdin or a hidden prompt, never from an argument";
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--auth";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--audience";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--service-account";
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
            readonly name: "--ttl-seconds";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--header-name";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--host";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--method";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--path-prefix";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--exact-path";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly name: "--all-repos";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--trigger";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly name: "--all-triggers";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--env";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--kube-cluster";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--kube-host";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--kube-namespace";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--clear";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: "Print the change and send nothing";
        }, {
            readonly name: "--yes";
            readonly takesValue: false;
            readonly alias: "-y";
            readonly summary: "Allow an edit that deletes the sealed secret";
        }];
        readonly usage: "<name> [--auth gcp-wif|oidc-bearer|static-bearer|static-header] [--audience <audience>] [--service-account <email>] [--scope <url>]... [--ttl-seconds <30-300>] [--header-name <name>] [--host <host>]... [--method <METHOD>]... [--path-prefix </path>]... [--exact-path </path>]... [--repo <owner/repo>... | --all-repos] [--trigger <kind>... | --all-triggers] [--env <NAME=value>]... [--kube-cluster <name>] [--kube-host <host>] [--kube-namespace <name>] [--clear env|kubeconfig|scopes]... [--dry-run] [--yes] [--output json]";
    };
    readonly "demeter connectors rotate-secret": {
        readonly summary: "Replace a static connector's secret, read from stdin or a hidden prompt";
        readonly json: true;
        readonly pos: readonly ["name"];
        readonly extraHint: "a secret is read from stdin or a hidden prompt, never from an argument";
        readonly usage: "<name> [--output json]";
    };
    readonly "demeter connectors test": {
        readonly summary: "Sign in as a run would and check each host answers; a failed check exits 3";
        readonly json: true;
        readonly pos: readonly ["name"];
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "<name> [--repo <owner/repo>] [--output json]";
    };
    readonly "demeter connectors delete": {
        readonly summary: "Delete a connector and its sealed secret";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--yes";
            readonly takesValue: false;
            readonly alias: "-y";
            readonly summary: "Confirm the change";
        }];
        readonly pos: readonly ["name"];
        readonly usage: "<name> --yes [--output json]";
    };
    readonly "demeter run": {
        readonly summary: "Dispatch a cloud agent run now";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--profile";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--prompt";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--budget-usd";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--idempotency-key";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--repo <owner/repo> (--prompt <text> | --issue <KEY>) [--profile <name>] [--budget-usd <n>] [--idempotency-key <key>] [--output json]";
    };
    readonly "demeter runs": {
        readonly summary: "List runs, newest first";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--status";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--limit";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--cursor";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--status <status>] [--limit <1-50>] [--cursor <cursor>] [--output json]";
    };
    readonly "demeter get": {
        readonly summary: "Show one run, with its summary and pull request";
        readonly json: true;
        readonly pos: readonly ["runId"];
        readonly usage: "<runId> [--output json]";
    };
    readonly "demeter cancel": {
        readonly summary: "Cancel a run";
        readonly json: true;
        readonly pos: readonly ["runId"];
        readonly usage: "<runId> [--output json]";
    };
    readonly "demeter attach": {
        readonly summary: "Mint a 15-minute password and open the run's OpenCode session";
        readonly pos: readonly ["runId"];
        readonly usage: "<runId>";
    };
}, G>;
/** A command path this plugin's rows declare. */
export type VerbPath = keyof typeof plugin.rows & string;
export type SubOf<G extends VerbPath> = SubIn<typeof plugin.rows, G>;
