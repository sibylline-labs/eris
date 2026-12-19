/**
 * `eris demeter`: the operator surface over Demeter's cloud agent runs (demeter.ts, docs/DEMETER.md).
 */
import { definePlugin } from "../../src/cli/plugin";

const b = <const N extends `--${string}`>(name: N, summary: string) => ({ name, takesValue: false, summary }) as const;
const r = <const N extends `--${string}`>(name: N, summary: string, valueName?: string) =>
  ({ name, takesValue: true, repeatable: true, summary, ...(valueName ? { valueName } : {}) }) as const;
const v = <const N extends `--${string}`>(name: N, summary: string, valueName?: string) =>
  ({ name, takesValue: true, summary, ...(valueName ? { valueName } : {}) }) as const;
const YES = { name: "--yes", takesValue: false, alias: "-y", summary: "Confirm the change" } as const;

export default definePlugin({
  name: "demeter",
  rows: {
    demeter: {
      impl: "ts",
      summary: "Operate Demeter cloud agent runs (connect-github, templates, triggers, run, runs, cancel, attach)",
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
        b("--disabled", "Create the trigger turned off"),
      ],
      usage:
        "--repo <owner/repo> --preset yak-backlog-pickup|logfire-alert-triage [--name <name>] [--team <KEY>] [--label <name|id>]... [--labels-none <name|id>]... [--project-slug <slug>] [--event-type linear.issue|logfire.alert]... [--subject <glob>]... [--action <name>]... [--cooldown-seconds <60-86400>] [--disabled] [--output json]",
    },
    "demeter triggers enable": { summary: "Turn a trigger on", json: true, pos: ["triggerId"], usage: "<triggerId> [--output json]" },
    "demeter triggers disable": { summary: "Turn a trigger off", json: true, pos: ["triggerId"], usage: "<triggerId> [--output json]" },
    "demeter triggers delete": { summary: "Delete a trigger", json: true, flags: [YES], pos: ["triggerId"], usage: "<triggerId> --yes [--output json]" },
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
    "demeter cancel": { summary: "Cancel a run", json: true, pos: ["runId"], usage: "<runId> [--output json]" },
    "demeter attach": { summary: "Mint a 15-minute password and open the run's OpenCode session", pos: ["runId"], usage: "<runId>" },
  },
  handlers: {
    demeter: async () => (await import("./demeter")).runDemeter,
  },
});
