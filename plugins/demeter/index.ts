/**
 * `eris demeter`: the operator surface over Demeter's cloud agent runs (demeter.ts, docs/DEMETER.md).
 */
import { definePlugin } from "../../src/cli/plugin";

const b = <const N extends `--${string}`>(name: N) => ({ name, takesValue: false }) as const;
const r = <const N extends `--${string}`>(name: N) => ({ name, takesValue: true, repeatable: true }) as const;
const v = <const N extends `--${string}`>(name: N) => ({ name, takesValue: true }) as const;
const YES = { name: "--yes", takesValue: false, alias: "-y" } as const;

export default definePlugin({
  name: "demeter",
  rows: {
    demeter: {
      impl: "ts",
      summary: "Operate Demeter cloud agent runs (connect-github, templates, triggers, run, runs, cancel, attach)",
    },
    "demeter connect-github": { summary: "Bind the Demeter GitHub App installation and choose its allowed repos" },
    "demeter connect-github status": { summary: "Show the bound installation and its installed and allowed repos", json: true, usage: "[--output json]" },
    "demeter connect-github start": {
      summary: "Print GitHub's install (or authorize) URL and the signed state to exchange",
      json: true,
      flags: [v("--mode")],
      usage: "[--mode install|authorize] [--output json]",
    },
    "demeter connect-github exchange": {
      summary: "Finish the bind with the code and state GitHub's callback carried",
      json: true,
      flags: [v("--code"), v("--state"), v("--cookie-state"), v("--installation-id")],
      usage: "--code <code> --state <state> --cookie-state <state printed by start> [--installation-id <n>] [--output json]",
    },
    "demeter connect-github repos": {
      summary: "Replace the allowed-repo list; with no repos, --yes clears it",
      json: true,
      flags: [YES],
      pos: ["repos..."],
      usage: "<owner/repo>... | --yes [--output json]",
    },
    "demeter connect-github unbind": {
      summary: "Unbind the installation and revoke its minted tokens",
      json: true,
      flags: [YES],
      usage: "--yes [--output json]",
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
      flags: [v("--name"), v("--repo"), v("--preset"), r("--event-type"), r("--subject"), r("--label"), r("--labels-none"), v("--team"), v("--project-slug"), r("--action"), v("--cooldown-seconds"), b("--disabled")],
      usage:
        "--repo <owner/repo> --preset yak-backlog-pickup|logfire-alert-triage [--name <name>] [--team <KEY>] [--label <name|id>]... [--labels-none <name|id>]... [--project-slug <slug>] [--event-type linear.issue|logfire.alert]... [--subject <glob>]... [--action <name>]... [--cooldown-seconds <60-86400>] [--disabled] [--output json]",
    },
    "demeter triggers enable": { summary: "Turn a trigger on", json: true, pos: ["triggerId"], usage: "<triggerId> [--output json]" },
    "demeter triggers disable": { summary: "Turn a trigger off", json: true, pos: ["triggerId"], usage: "<triggerId> [--output json]" },
    "demeter triggers delete": { summary: "Delete a trigger", json: true, flags: [YES], pos: ["triggerId"], usage: "<triggerId> --yes [--output json]" },
    "demeter run": {
      summary: "Dispatch a cloud agent run now",
      json: true,
      flags: [v("--repo"), v("--issue"), v("--profile"), v("--prompt"), v("--budget-usd"), v("--idempotency-key")],
      usage: "--repo <owner/repo> (--prompt <text> | --issue <KEY>) [--profile <name>] [--budget-usd <n>] [--idempotency-key <key>] [--output json]",
    },
    "demeter runs": {
      summary: "List runs, newest first",
      json: true,
      flags: [v("--status"), v("--limit"), v("--cursor")],
      usage: "[--status <status>] [--limit <1-50>] [--cursor <cursor>] [--output json]",
    },
    "demeter cancel": { summary: "Cancel a run", json: true, pos: ["runId"], usage: "<runId> [--output json]" },
    "demeter attach": { summary: "Mint a 15-minute password and open the run's OpenCode session", pos: ["runId"], usage: "<runId>" },
  },
  handlers: {
    demeter: async () => (await import("./demeter")).runDemeter,
  },
});
