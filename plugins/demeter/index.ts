/**
 * `eris demeter`: the operator surface over Demeter's cloud agent runs (demeter.ts, docs/DEMETER.md).
 */
import { definePlugin } from "../../src/cli/plugin";

const b = <const N extends `--${string}`>(name: N, summary: string) => ({ name, takesValue: false, summary }) as const;
const r = <const N extends `--${string}`>(name: N, summary: string, valueName?: string) =>
  ({ name, takesValue: true, repeatable: true, summary, ...(valueName ? { valueName } : {}) }) as const;
const v = <const N extends `--${string}`>(name: N, summary: string, valueName?: string) =>
  ({ name, takesValue: true, summary, ...(valueName ? { valueName } : {}) }) as const;
const SECRET_HINT = "a secret is read from stdin or a hidden prompt, never from an argument";
const YES = { name: "--yes", takesValue: false, alias: "-y", summary: "Confirm the change" } as const;
const DRY_RUN = { name: "--dry-run", takesValue: false, summary: "Print the change and send nothing" } as const;

export default definePlugin({
  name: "demeter",
  rows: {
    demeter: {
      impl: "ts",
      summary: "Operate Demeter cloud agent runs (connect-github, templates, triggers, connectors, run, runs, get, cancel, attach)",
    },
    "demeter connect-github": { summary: "Bind Demeter GitHub App installations and choose allowed repos" },
    "demeter connect-github status": { summary: "Show every bound installation and its installed and allowed repos", json: true, usage: "[--output json]" },
    "demeter connect-github start": {
      summary: "Print GitHub's install (or authorize) URL and the signed state to exchange",
      json: true,
      flags: [v("--mode", "install (default) or authorize", "install|authorize")],
      usage: "[--mode install|authorize] [--output json]",
    },
    "demeter connect-github exchange": {
      summary: "Finish the bind with the code and state GitHub's callback carried",
      json: true,
      flags: [
        v("--code", "The code GitHub's callback carried", "code"),
        v("--state", "The state GitHub's callback carried", "state"),
        v("--cookie-state", "The state that start printed, not the callback's", "state printed by start"),
        v("--installation-id", "The GitHub App installation id", "n"),
      ],
      usage: "--code <code> --state <state> --cookie-state <state printed by start> [--installation-id <n>] [--output json]",
    },
    "demeter connect-github repos": {
      summary: "Replace the allowed-repo list across every bound organization; with no repos, --yes clears it",
      json: true,
      flags: [YES],
      pos: ["repos..."],
      usage: "<owner/repo>... | --yes [--output json]",
    },
    "demeter connect-github unbind": {
      summary: "Unbind one installation (--installation-id) or every bound installation and revoke its minted tokens",
      json: true,
      flags: [v("--installation-id", "Unbind only this GitHub App installation id; omit to unbind every installation", "n"), YES],
      usage: "--installation-id <n> | --yes [--output json]",
    },
    "demeter templates": { summary: "Manage the paused per-repo template checkpoints" },
    "demeter templates list": { summary: "List the org's templates", json: true, usage: "[--output json]" },
    "demeter templates warm": { summary: "Start a template for a repo, or answer the live one", json: true, pos: ["repo"], usage: "<owner/repo> [--output json]" },
    "demeter templates refresh": { summary: "Build a new template generation beside the warm one", json: true, pos: ["repo"], usage: "<owner/repo> [--output json]" },
    "demeter triggers": { summary: "Manage the bus triggers that start runs" },
    "demeter triggers list": { summary: "List the org's triggers", json: true, usage: "[--output json]" },
    "demeter triggers create": {
      summary: "Create a trigger from the yak-backlog-pickup or logfire-alert-triage preset",
      json: true,
      flags: [
        v("--name", "The trigger's name; the preset's default when omitted", "name"),
        v("--repo", "The repo the trigger's runs work in (required)", "owner/repo"),
        v("--preset", "yak-backlog-pickup or logfire-alert-triage (required)", "yak-backlog-pickup|logfire-alert-triage"),
        r("--event-type", "Fire on this bus event type; replaces the preset's", "linear.issue|logfire.alert"),
        r("--subject", "Fire only on subjects matching this glob", "glob"),
        r("--label", "Fire when the issue has any of these labels", "name|id"),
        r("--labels-none", "Skip when the issue has any of these labels", "name|id"),
        v("--team", "The team key that resolves label names to ids", "KEY"),
        v("--project-slug", "Fire only on this Logfire project (adds logfire:project:<slug>)", "slug"),
        r("--action", "Fire only on this event action; replaces the preset's", "name"),
        v("--cooldown-seconds", "Seconds between runs, 60 to 86400 (900 by default)", "60-86400"),
        r("--clear", "Send none in place of the preset's default", "labels-none|actions"),
        b("--disabled", "Create the trigger turned off"),
      ],
      usage:
        "--repo <owner/repo> --preset yak-backlog-pickup|logfire-alert-triage [--name <name>] [--team <KEY>] [--label <name|id>]... [--labels-none <name|id>]... [--project-slug <slug>] [--event-type linear.issue|logfire.alert]... [--subject <glob>]... [--action <name>]... [--cooldown-seconds <60-86400>] [--clear labels-none|actions]... [--disabled] [--output json]",
    },
    "demeter triggers update": {
      summary: "Change the fields you name on a trigger; the change is printed before it is sent",
      json: true,
      pos: ["triggerId"],
      flags: [
        v("--name", "The trigger's name", "name"),
        v("--repo", "The repo the trigger's runs work in", "owner/repo"),
        v("--preset", "The instructions its runs get; no other field changes with it", "yak-backlog-pickup|logfire-alert-triage"),
        r("--event-type", "Fire on this bus event type; replaces the list", "linear.issue|logfire.alert"),
        r("--subject", "Fire only on subjects matching this glob; replaces the list", "glob"),
        r("--label", "Fire when the issue has any of these labels; replaces the list", "name|id"),
        r("--labels-none", "Skip when the issue has any of these labels; replaces the list", "name|id"),
        v("--team", "The team key that resolves label names to ids", "KEY"),
        r("--action", "Fire only on this event action; replaces the list", "name"),
        v("--cooldown-seconds", "Seconds between runs, 60 to 86400", "60-86400"),
        r("--clear", "Empty this list", "subjects|labels|labels-none|actions"),
        DRY_RUN,
      ],
      usage:
        "<triggerId> [--name <name>] [--repo <owner/repo>] [--preset yak-backlog-pickup|logfire-alert-triage] [--event-type linear.issue|logfire.alert]... [--subject <glob>]... [--team <KEY>] [--label <name|id>]... [--labels-none <name|id>]... [--action <name>]... [--cooldown-seconds <60-86400>] [--clear subjects|labels|labels-none|actions]... [--dry-run] [--output json]",
    },
    "demeter triggers enable": { summary: "Turn a trigger on", json: true, pos: ["triggerId"], usage: "<triggerId> [--output json]" },
    "demeter triggers disable": { summary: "Turn a trigger off", json: true, pos: ["triggerId"], usage: "<triggerId> [--output json]" },
    "demeter triggers delete": { summary: "Delete a trigger", json: true, flags: [YES], pos: ["triggerId"], usage: "<triggerId> --yes [--output json]" },
    "demeter connectors": { summary: "Manage the outside services runs may call, and how they sign in to each" },
    "demeter connectors list": { summary: "List the org's connectors", json: true, usage: "[--output json]" },
    "demeter connectors get": {
      summary: "Show a connector, with the trust its provider needs and, for Google Cloud, the commands that set it up",
      json: true,
      pos: ["name"],
      usage: "<name> [--output json]",
    },
    "demeter connectors create": {
      summary: "Add a connector; a static secret is read from stdin or a hidden prompt, never from an argument",
      json: true,
      pos: ["name"],
      extraHint: SECRET_HINT,
      flags: [
        v("--auth", "How it signs in (required); gcp-wif and oidc-bearer store no secret", "gcp-wif|oidc-bearer|static-bearer|static-header"),
        v("--audience", "The audience: the full Google provider resource name for gcp-wif, the API's own value for oidc-bearer", "audience"),
        v("--service-account", "The Google service account to act as (gcp-wif)", "email"),
        r("--scope", "A Google OAuth scope to ask for (gcp-wif); the server's defaults when omitted", "url"),
        v("--ttl-seconds", "The token's lifetime, 30 to 300 (oidc-bearer; 60 by default)", "30-300"),
        v("--header-name", "The header that carries the secret (static-header)", "name"),
        r("--host", "An exact public host it may reach (required); every host gets the same methods and paths", "host"),
        r("--method", "An HTTP method it may use (required)", "GET|HEAD|POST|PUT|PATCH|DELETE"),
        r("--path-prefix", "A path prefix it may reach; / is every path", "/path"),
        r("--exact-path", "An exact path it may reach", "/path"),
        r("--repo", "A repo whose runs may use it", "owner/repo"),
        b("--all-repos", "Every repo's runs may use it"),
        r("--trigger", "A kind of run that may use it: manual, or a bus event type", "manual|linear.issue|logfire.alert|gh.issue_comment|gh.pull_request"),
        b("--all-triggers", "Every kind of run may use it"),
        r("--env", "A non-secret variable to set in the sandbox", "NAME=value"),
        v("--kube-cluster", "Write a kubeconfig for this cluster name; its server is --kube-host", "name"),
        v("--kube-host", "The cluster's host, one of --host; the only --host when omitted", "host"),
        v("--kube-namespace", "The kubeconfig's default namespace", "name"),
      ],
      usage:
        "<name> --auth gcp-wif|oidc-bearer|static-bearer|static-header --host <host>... --method <METHOD>... (--path-prefix </path> | --exact-path </path>)... (--repo <owner/repo>... | --all-repos) (--trigger <kind>... | --all-triggers) [--audience <audience>] [--service-account <email>] [--scope <url>]... [--ttl-seconds <30-300>] [--header-name <name>] [--env <NAME=value>]... [--kube-cluster <name>] [--kube-host <host>] [--kube-namespace <name>] [--output json]",
    },
    "demeter connectors update": {
      summary: "Change the fields you name on a connector; the change, and what happens to its secret, is printed before it is sent",
      json: true,
      pos: ["name"],
      extraHint: SECRET_HINT,
      flags: [
        v("--auth", "Sign in another way; a static secret is kept between static kinds, and deleted (with --yes) by the others", "gcp-wif|oidc-bearer|static-bearer|static-header"),
        v("--audience", "The audience (gcp-wif, oidc-bearer)", "audience"),
        v("--service-account", "The Google service account to act as (gcp-wif)", "email"),
        r("--scope", "A Google OAuth scope to ask for (gcp-wif); replaces the list", "url"),
        v("--ttl-seconds", "The token's lifetime, 30 to 300 (oidc-bearer)", "30-300"),
        v("--header-name", "The header that carries the secret (static-header)", "name"),
        r("--host", "An exact public host it may reach; replaces the list, and a host already on it keeps its own methods and paths", "host"),
        r("--method", "An HTTP method it may use, on every host; replaces the list", "GET|HEAD|POST|PUT|PATCH|DELETE"),
        r("--path-prefix", "A path prefix it may reach, on every host; with --exact-path, replaces every path", "/path"),
        r("--exact-path", "An exact path it may reach, on every host; with --path-prefix, replaces every path", "/path"),
        r("--repo", "A repo whose runs may use it; replaces the list", "owner/repo"),
        b("--all-repos", "Every repo's runs may use it"),
        r("--trigger", "A kind of run that may use it; replaces the list", "manual|linear.issue|logfire.alert|gh.issue_comment|gh.pull_request"),
        b("--all-triggers", "Every kind of run may use it"),
        r("--env", "A non-secret variable to set in the sandbox; replaces them all", "NAME=value"),
        v("--kube-cluster", "The kubeconfig's cluster name", "name"),
        v("--kube-host", "The cluster's host, one of the connector's hosts", "host"),
        v("--kube-namespace", "The kubeconfig's default namespace", "name"),
        r("--clear", "Empty this field; scopes go back to the server's defaults", "env|kubeconfig|scopes"),
        DRY_RUN,
        { name: "--yes", takesValue: false, alias: "-y", summary: "Allow an edit that deletes the sealed secret" },
      ],
      usage:
        "<name> [--auth gcp-wif|oidc-bearer|static-bearer|static-header] [--audience <audience>] [--service-account <email>] [--scope <url>]... [--ttl-seconds <30-300>] [--header-name <name>] [--host <host>]... [--method <METHOD>]... [--path-prefix </path>]... [--exact-path </path>]... [--repo <owner/repo>... | --all-repos] [--trigger <kind>... | --all-triggers] [--env <NAME=value>]... [--kube-cluster <name>] [--kube-host <host>] [--kube-namespace <name>] [--clear env|kubeconfig|scopes]... [--dry-run] [--yes] [--output json]",
    },
    "demeter connectors rotate-secret": {
      summary: "Replace a static connector's secret, read from stdin or a hidden prompt",
      json: true,
      pos: ["name"],
      extraHint: SECRET_HINT,
      usage: "<name> [--output json]",
    },
    "demeter connectors test": {
      summary: "Sign in as a run would and check each host answers; a failed check exits 3",
      json: true,
      pos: ["name"],
      flags: [v("--repo", "The repo to test as; required when the connector allows every repo", "owner/repo")],
      usage: "<name> [--repo <owner/repo>] [--output json]",
    },
    "demeter connectors delete": { summary: "Delete a connector and its sealed secret", json: true, flags: [YES], pos: ["name"], usage: "<name> --yes [--output json]" },
    "demeter run": {
      summary: "Dispatch a cloud agent run now",
      json: true,
      flags: [
        v("--repo", "The repo the run works in (required)", "owner/repo"),
        v("--issue", "The issue to work; alone it is the whole prompt", "KEY"),
        v("--profile", "The profile named in the prompt's first lines", "name"),
        v("--prompt", "The prompt text", "text"),
        v("--budget-usd", "The run's spend cap, at most 100; the server's default when omitted", "n"),
        v("--idempotency-key", "Answers the run already started under this key instead of starting another", "key"),
      ],
      usage: "--repo <owner/repo> (--prompt <text> | --issue <KEY>) [--profile <name>] [--budget-usd <n>] [--idempotency-key <key>] [--output json]",
    },
    "demeter runs": {
      summary: "List runs, newest first",
      json: true,
      flags: [
        v("--status", "Only runs in this status", "status"),
        v("--limit", "How many runs to list, 1 to 50", "1-50"),
        v("--cursor", "Continue from the next cursor a previous listing printed", "cursor"),
      ],
      usage: "[--status <status>] [--limit <1-50>] [--cursor <cursor>] [--output json]",
    },
    "demeter get": { summary: "Show one run, with its summary and pull request", json: true, pos: ["runId"], usage: "<runId> [--output json]" },
    "demeter cancel": { summary: "Cancel a run", json: true, pos: ["runId"], usage: "<runId> [--output json]" },
    "demeter attach": { summary: "Mint a 15-minute password and open the run's OpenCode session", pos: ["runId"], usage: "<runId>" },
  },
  handlers: {
    demeter: async () => (await import("./demeter")).runDemeter,
  },
});
