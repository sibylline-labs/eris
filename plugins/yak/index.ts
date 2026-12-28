/**
 * The yak plugin's manifest: `eris yak issue|suggest|fatal`; `eris yak status`, `ready`,
 * `discover` and `config get|set`, which read and set the org's destination; and
 * `eris login` / `eris logout`, which manage the bearer `eris yak` reads, and
 * `eris whoami`, which says which org's bearer a directory uses; `eris tokens
 * ls|create|revoke`, which manage the org's API tokens; and `eris org members
 * [deactivate <id>]` and `eris org delete --export|--confirm`, as registry rows plus handler thunks (docs/dev/PLUGINS.md).
 *
 * Read on every command line, `eris completion` included: rows are inline
 * data, and the handler module loads only when `eris yak` dispatches.
 */

import { definePlugin, extendRow, type Row, type VerbContext, type VerbHandler } from "../../src/cli/plugin";
import type { YakExtendedPath, YakExtensions } from "./points";

/**
 * What runs after a successful `eris login`, given the login's context. It never changes the login's
 * exit: it reports its own outcome on stderr. A build composes one in (`plugins/index.ts` pulls the
 * org's policy); with none, a login only writes the token.
 */
export type AfterLogin = (ctx: VerbContext) => Promise<void>;

export interface YakPluginOptions {
  /** Loaded on dispatch only, like a handler, so the manifest stays data plus thunks. */
  readonly afterLogin?: () => Promise<AfterLogin>;
  /**
   * Flags and hooks this build adds to the filing verbs and `yak clusters`, each a
   * `HeraCli.extension` spec (docs/dev/PLUGINS.md#extending-the-yak-verbs). Its hooks load on dispatch.
   */
  readonly extends?: YakExtensions;
}

/** The one grammar the three verbs share. */
const YAK_FLAGS = [
  { name: "--summary", takesValue: true, valueName: "text", summary: "Required, <= 200 chars: the report in one line" },
  { name: "--body", takesValue: true, valueName: "text", summary: "What happened; required unless --body-file is given" },
  { name: "--body-file", takesValue: true, file: true, valueName: "path|-", summary: "The body from a file, or from stdin with -" },
  { name: "--evidence", takesValue: true, valueName: "text", summary: "Supporting output, <= 20000 chars" },
  { name: "--evidence-file", takesValue: true, file: true, valueName: "path|-", summary: "The evidence from a file, or from stdin with -" },
  { name: "--repro", takesValue: true, valueName: "command", summary: "A command that reproduces this, <= 2000 chars, stored with the cluster" },
  { name: "--repo", takesValue: true, repeatable: true, valueName: "owner/name", summary: "A repo this report concerns; derived from the git remote when omitted" },
  { name: "--no-redact", takesValue: false, summary: "Skip the secret-scrub pass (loud warning)" },
  { name: "--vendor", takesValue: false, summary: "File a report about eris itself (an eris verb or a file under ~/.eris/harness, named in the report) into the vendor's tracker, not your workspace" },
] as const;

/** The yak plugin, running `opts.afterLogin` after a successful `eris login`, its verbs extended by `opts.extends`. */
export function yakPlugin(opts: YakPluginOptions = {}) {
  const base = basePlugin(opts);
  if (opts.extends === undefined) return base;
  const { extends: specs } = opts;
  const rows: Record<string, Row> = { ...base.rows };
  for (const path of Object.keys(specs) as YakExtendedPath[]) {
    const spec = specs[path];
    if (spec !== undefined) rows[path] = extendRow(path, base.rows[path], spec);
  }
  return {
    ...base,
    rows: rows as typeof base.rows,
    handlers: {
      ...base.handlers,
      yak: async (): Promise<VerbHandler> => {
        const { runYakVerb } = await import("./handlers");
        return (args: string[], ctx: VerbContext) => runYakVerb(args, ctx, { extended: { rows: rows as typeof base.rows, specs } });
      },
    },
  };
}

function basePlugin(opts: YakPluginOptions) {
  return definePlugin({
    name: "yak",
    rows: {
      yak: { impl: "ts", summary: "Land a durable observation with a Yaks endpoint (issue, suggest, fatal)" },
      "yak fatal": {
        summary: "The harness itself is broken",
        json: true,
        flags: YAK_FLAGS,
        example: `eris yak fatal --summary "every eris command exits 1 before it runs" --body "eris --version prints a stack trace on this machine"`,
      },
      "yak issue": {
        summary: "A harness/tooling defect, confirmed or suspected",
        json: true,
        flags: YAK_FLAGS,
        example: `eris yak issue --summary "a hook blocks a legal edit" --body "the pre-edit hook refused a change the rule allows" --repro "<the command>"`,
      },
      "yak suggest": {
        summary: "An improvement to the harness: a missing capability or a better way of working",
        json: true,
        flags: YAK_FLAGS,
        example: `eris yak suggest --summary "a --dry-run flag for eris yak" --body "I wanted to see the payload before it was sent"`,
      },
      "yak status": {
        summary: "Whether this org has a destination for its yaks, and how many it holds; with an id, where one vendor report stands",
        json: true,
        pos: ["id?"],
        usage: "[<vendor-report-id>]",
        example: "eris yak status 01M75PC29DE94YJYJHQZNJ4M47",
      },
      "yak reports": {
        summary: "This org's own vendor reports with their Linear state",
        json: true,
        example: "eris yak reports",
      },
      "yak clusters": {
        summary: "This org's most-reported recent yak clusters, most sightings first",
        json: true,
        usage: "[--days 7|30] [--limit <1..50>] [--min-sightings <n>]",
        flags: [
          { name: "--days", takesValue: true, valueName: "7|30", summary: "The window to rank over, in days" },
          { name: "--limit", takesValue: true, valueName: "1..50", summary: "The most clusters to read" },
          { name: "--min-sightings", takesValue: true, valueName: "n", summary: "Keep clusters with at least n sightings in the window" },
        ],
        example: "eris yak clusters --days 7 --min-sightings 6",
      },
      "yak metrics": {
        summary: "This org's daily yak intake over a window, by verb, with totals by delivery state",
        json: true,
        usage: "[--days 7|30|90]",
        flags: [{ name: "--days", takesValue: true, valueName: "7|30|90", summary: "The window to count over, in days (30 by default)" }],
        example: "eris yak metrics --days 7",
      },
      "yak show": {
        summary: "One yak cluster, or one observation, in full",
        json: true,
        pos: ["id?"],
        usage: "<cluster-or-observation-id>",
        example: "eris yak show 01M75PC29DE94YJYJHQZNJ4M47",
      },
      "yak retry": {
        summary: "Requeue one failed observation (an org admin's)",
        json: true,
        pos: ["id?"],
        usage: "<observation-id>",
        example: "eris yak retry 01M75PC29DE94YJYJHQZNJ4M47",
      },
      "yak checkpoint": {
        summary: "Record where a vendor report stands (the vendor's own org)",
        json: true,
        pos: ["id?"],
        usage: "<vendor-report-id> --stage <stage> --note <text> [--release <v>] [--command <cmd>] [--reason <text>]",
        flags: [
          { name: "--stage", takesValue: true, valueName: "stage", summary: "Where the report stands: triaged, fix-started, pr-open, merged, released, fixed or wont-fix" },
          { name: "--note", takesValue: true, valueName: "text", summary: "What changed, 1 to 500 characters" },
          { name: "--release", takesValue: true, valueName: "v", summary: "The release the fix ships in, up to 80 characters; fixed needs it" },
          { name: "--command", takesValue: true, valueName: "cmd", summary: "What the filer runs to get the fix, up to 200 characters; fixed needs it" },
          { name: "--reason", takesValue: true, valueName: "text", summary: "Why it will not be fixed, up to 500 characters; wont-fix needs it" },
        ],
        example: `eris yak checkpoint 01M75PC29DE94YJYJHQZNJ4M47 --stage fixed --note "shipped" --release 0.42.0 --command "eris update"`,
      },
      "yak ready": { summary: "Whether this machine can file yaks, and when to file; always exits 0 (a SessionStart hook runs it)", json: true },
      "yak discover": {
        summary: "The Linear teams, projects, states and labels this org can file yaks into",
        json: true,
        pos: ["kind?"],
        usage: "[teams|projects|states|labels] [--team <id|key|name>]",
        complete: [["teams", "projects", "states", "labels"]],
        flags: [{ name: "--team", takesValue: true, valueName: "id|key|name", summary: "The Linear team to list under" }],
      },
      "yak config": { summary: "Read or set where this org's yaks are filed (get, set)" },
      "yak config get": { summary: "Show where this org's yaks are filed", json: true },
      "yak config set": {
        summary: "Set where this org's yaks are filed (an org admin's)",
        json: true,
        usage: "--team <id|key|name> [--project <id|name|none>] [--state <id|name|none>] [--labels <id|name,...>] [--auto-route-projects <true|false>] [--component-label-group <id|name|none>] [--verb-label <verb>=<id|name|none>]... [--new-issue-cap <n>] [--new-issue-window-minutes <n>] [--comments-per-cluster-cap <n>] [--fatal-urgent <true|false>] [--vendor-team <id|key|name|none>] [--vendor-project <id|name|none>] [--vendor-state <id|name|none>]",
        flags: [
          { name: "--team", takesValue: true, valueName: "id|key|name", summary: "The Linear team yaks are filed into" },
          { name: "--project", takesValue: true, valueName: "id|name|none", summary: "The project to file into; none clears it" },
          { name: "--state", takesValue: true, valueName: "id|name|none", summary: "The state a filed yak starts in; none clears it" },
          { name: "--labels", takesValue: true, repeatable: true, valueName: "id|name,...", summary: "Labels to put on a filed yak; none clears them" },
          { name: "--auto-route-projects", takesValue: true, valueName: "true|false", summary: "Route a founding yak with no explicit project across the team's open projects" },
          { name: "--component-label-group", takesValue: true, valueName: "id|name|none", summary: "The label group whose one child may be put on a founding yak; none clears it" },
          { name: "--verb-label", takesValue: true, repeatable: true, valueName: "verb=id|name|none", summary: "The label a verb's yaks carry (issue, suggest or fatal); none clears that verb's" },
          { name: "--new-issue-cap", takesValue: true, valueName: "n", summary: "The most new issues filed per window" },
          { name: "--new-issue-window-minutes", takesValue: true, valueName: "n", summary: "The window --new-issue-cap counts over, in minutes" },
          { name: "--comments-per-cluster-cap", takesValue: true, valueName: "n", summary: "The most comments added to one cluster's issue" },
          { name: "--fatal-urgent", takesValue: true, valueName: "true|false", summary: "File a fatal yak's issue as urgent" },
          { name: "--vendor-team", takesValue: true, valueName: "id|key|name|none", summary: "The team other orgs' --vendor reports are filed into; none files them with this org's own" },
          { name: "--vendor-project", takesValue: true, valueName: "id|name|none", summary: "The vendor team's project to file into; none clears it" },
          { name: "--vendor-state", takesValue: true, valueName: "id|name|none", summary: "The state a filed vendor report starts in; none clears it" },
        ],
      },
      login: {
        impl: "ts",
        summary: "Sign this machine in to your org (device code); org, socrates, doctrine, gate, loop and yak all use this sign-in",
        usage: "[--url <url>] [--org <id>] [--no-browser]",
        flags: [
          { name: "--url", takesValue: true, valueName: "url", summary: "The yak service endpoint to sign in to" },
          { name: "--org", takesValue: true, valueName: "id", summary: "The org id to sign in to (the id eris whoami prints)" },
          { name: "--no-browser", takesValue: false, summary: "Print the sign-in link instead of opening a browser" },
        ],
      },
      logout: { impl: "ts", summary: "Revoke this directory's org's token and remove it from ~/.eris/yaks.json" },
      org: { impl: "ts", summary: "This org's members, Linear and GitHub connections, webhooks, billing, and deletion (members, invites, connect-linear, github, connect-github, disconnect-github, webhooks, billing, delete)" },
      "org members": {
        summary: "List this org's members, deactivate one, or grant or revoke admin (an org admin's)",
        json: true,
        pos: ["action?", "first?", "second?"],
        usage: "[deactivate <member-id> | admin grant|revoke <member-id>]",
        complete: [["deactivate", "admin"]],
      },
      "org invites": {
        summary: "List this org's invites, invite a GitHub user, or revoke a pending invite (an org admin's)",
        json: true,
        pos: ["action?", "arg?"],
        usage: "[create <github-username> [--role member|admin] | revoke <invite-id>]",
        complete: [["create", "revoke"]],
        flags: [{ name: "--role", takesValue: true, valueName: "role", summary: "The role the invite grants: member (default) or admin" }],
        example: "eris org invites create octocat --role member",
      },
      "org connect-linear": {
        summary: "Connect this org's Linear workspace through the browser, then wait until it reads connected (an org admin's)",
        json: true,
        usage: "[--no-browser]",
        flags: [{ name: "--no-browser", takesValue: false, summary: "Print the link instead of opening a browser" }],
        example: "eris org connect-linear --no-browser",
      },
      "org github": {
        summary: "Show the GitHub App installation bound to this org, and the App's install link (an org admin's)",
        json: true,
        example: "eris org github",
      },
      "org connect-github": {
        summary: "Install the platform's GitHub App on a GitHub org you own and bind it, proven with your gh token (an org admin's)",
        json: true,
        usage: "--account <github-org> [--no-browser]",
        flags: [
          { name: "--account", takesValue: true, valueName: "github-org", summary: "The GitHub organization to install the App on" },
          { name: "--no-browser", takesValue: false, summary: "Print the link instead of opening a browser" },
        ],
        example: "eris org connect-github --account acme",
      },
      "org disconnect-github": {
        summary: "Unbind this org's GitHub App installation (an org admin's)",
        json: true,
        example: "eris org disconnect-github",
      },
      "org billing": { summary: "Print a Stripe Checkout or Billing Portal URL for this org, or read its inference spend (checkout, portal, inference)" },
      "org billing inference": {
        summary: "This UTC month's inference spend and remaining credit for this org (any member's)",
        json: true,
        example: "eris org billing inference",
      },
      "org billing checkout": {
        summary: "Print a Stripe Checkout URL for this org's subscription; pay on Stripe's page (an org admin's)",
        json: true,
        example: "eris org billing checkout",
      },
      "org billing portal": {
        summary: "Print a Stripe Billing Portal URL for this org (an org admin's)",
        json: true,
        example: "eris org billing portal",
      },
      "org webhooks": {
        summary: "Print, rotate or revoke this org's Logfire or Executor webhook credentials (an org admin's)",
        json: true,
        pos: ["source", "action?"],
        usage: "logfire [revoke] | executor [rotate|revoke|delivery]",
        complete: [["logfire", "executor"], ["rotate", "revoke", "delivery"]],
        example: "eris org webhooks logfire",
      },
      "org delete": {
        summary: "Export this org's data (--export) or delete this org immediately (--confirm <workspace>); an org admin's",
        json: true,
        usage: "--export | --confirm <workspace>",
        flags: [
          { name: "--confirm", takesValue: true, valueName: "workspace", summary: "Delete this org immediately and irreversibly; names the workspace to confirm" },
          { name: "--export", takesValue: false, summary: "Export the org's profile, members and token metadata as JSON" },
        ],
        example: "eris org delete --export > org-export.json",
      },
      slack: { impl: "ts", summary: "Link or unlink the Slack account you answer asks from (link, unlink)" },
      "slack link": {
        summary: "Link your Slack account from the link Slack sent you: shows whose account it is, then --confirm binds it",
        json: true,
        pos: ["link?"],
        usage: "<link-url> [--confirm]",
        flags: [{ name: "--confirm", takesValue: false, summary: "Bind the Slack account the link is for to your member" }],
        example: "eris slack link 'https://dash.sibylline.group/slack/link?code=…'",
      },
      "slack unlink": {
        summary: "Remove your Slack link",
        json: true,
        example: "eris slack unlink",
      },
      events: { impl: "ts", summary: "This org's archived events, and the operator's parked lines (list, parked)" },
      "events list": {
        summary: "This org's archived events for a product and UTC day",
        json: true,
        usage: "--product <product> [--day <YYYY-MM-DD>] [--cursor <c>] [--limit <1..500>]",
        flags: [
          { name: "--product", takesValue: true, valueName: "product", summary: "The product whose archived events to list" },
          { name: "--day", takesValue: true, valueName: "YYYY-MM-DD", summary: "The UTC day to list" },
          { name: "--cursor", takesValue: true, valueName: "c", summary: "Continue from the next cursor a previous listing printed" },
          { name: "--limit", takesValue: true, valueName: "1..500", summary: "How many events to list, 1 to 500" },
        ],
        example: "eris events list --product yak --day 2026-11-18",
      },
      "events parked": {
        summary: "The lines the archive parked as invalid for a UTC day (the operator org's)",
        json: true,
        usage: "[--day <YYYY-MM-DD>] [--cursor <c>] [--limit <1..500>]",
        flags: [
          { name: "--day", takesValue: true, valueName: "YYYY-MM-DD", summary: "The UTC day to list" },
          { name: "--cursor", takesValue: true, valueName: "c", summary: "Continue from the next cursor a previous listing printed" },
          { name: "--limit", takesValue: true, valueName: "1..500", summary: "How many lines to list, 1 to 500" },
        ],
      },
      whoami: { impl: "ts", summary: "Show the org this directory acts as, why, and where its token comes from (never the token)", json: true },
      tokens: { impl: "ts", summary: "List, create and revoke this org's API tokens (ls, create, revoke)" },
      "tokens ls": { summary: "List this org's tokens: name, kind, scope, created, last used (never a secret)", json: true },
      "tokens create": {
        summary: "Mint a service token; its sib_ secret is printed once, on stdout only",
        json: true,
        usage: "--name <name> --scope <product:access> [--scope <product:access>...] [--expires <30d|90d|1y|instant>]",
        flags: [
          { name: "--name", takesValue: true, valueName: "name", summary: "A name for the token" },
          { name: "--scope", takesValue: true, repeatable: true, valueName: "product:access", summary: "A product:access scope the token holds" },
          { name: "--expires", takesValue: true, valueName: "30d|90d|1y|instant", summary: "When the token stops working: a lifetime, or a future UTC instant (2027-06-30T00:00:00Z); never when absent" },
        ],
        example: "eris tokens create --name ci --scope yak:write",
      },
      "tokens revoke": { summary: "Revoke a token by id", json: true, pos: ["id?"], usage: "<id>" },
    },
    handlers: {
      yak: async () => (await import("./handlers")).runYakVerb,
      login: async () => {
        const { runLogin } = await import("./login");
        const afterLogin = opts.afterLogin === undefined ? undefined : await opts.afterLogin();
        return afterLogin === undefined ? runLogin : (args: string[], ctx: VerbContext) => runLogin(args, ctx, { afterLogin });
      },
      logout: async () => (await import("./login")).runLogout,
      whoami: async () => (await import("./whoami")).runWhoami,
      tokens: async () => (await import("./tokens")).runTokens,
      org: async () => (await import("./org")).runOrg,
      slack: async () => (await import("./slack")).runSlack,
      events: async () => (await import("./events")).runEvents,
    },
    jsonFix: `  eris yak issue|suggest|fatal             {verb, delivered, id?, idempotency_key?, replay?,
                                            contract_version?, key_mismatch?, configured?,
                                            redactions, error?}
                                            (nothing on stderr, unlike every other surface here)
  eris yak status                          {configured, observation_count, last_filed_issue_identifier}
  eris yak status <id>                     {id, summary, issue_identifier, issue_url, state: {name, type},
                                            submitted_at, checkpoints: [{id, stage, note, release?,
                                            command?, reason?, created_at}]}
  eris yak reports                         {reports: [{id, summary, issue_identifier, issue_url,
                                            state: {name, type}, submitted_at}]}
  eris yak clusters                        {days, clusters: [{id, kind, summary, recent_count, total_count,
                                            last_seen, issue_identifier, recent_by_status: {filed, pending,
                                            failed}}]}
  eris yak retry <id>                      {requeued, status}
  eris yak checkpoint <id>                 {checkpoint: {id, stage, note, release?, command?, reason?,
                                            created_at}, replay}
  eris events list                         {events: [{event_id, org_id, product, stream, seq, type,
                                            occurred_at, actor, payload}], next_cursor}
  eris events parked                       {lines: [{message_id, enqueued_at, attempts?, body, ...}],
                                            next_cursor}
  eris yak show <id>                       a cluster {id, kind, canonical_summary, observation_count,
                                            first_seen, last_seen, current_issue_identifier, issue_history,
                                            observations} or an observation {id, verb, route, summary, source,
                                            received_at, status, cluster_id, delivered_at, attempts,
                                            last_error, data}
  eris yak ready                           {ready, signed_in, endpoint, configured,
                                            last_filed_issue_identifier, fix}
  eris yak discover                        {teams, team_id, projects, workflow_states, labels,
                                            default_state_id}
  eris yak config get                      {configured, config?, updated_at?, updated_by?}
  eris yak config set                      {config, updated_at, updated_by}
  eris tokens ls                           {tokens: [{id, name, kind, scopes, memberId?, device?,
                                            createdAt, lastUsedAt, expiresAt?}], entitled,
                                            serviceTokens: {live, limit}}
  eris tokens create                       {token, tokenId, name, scopes, expiresAt?}
                                            (the one place the sib_ secret is printed)
  eris tokens revoke                       {tokenId}
  eris org members                         {members: [{memberId, name, email, role, status, seats}]}
  eris org members deactivate <id>         {memberId, status}
  eris org members admin grant|revoke <id> {memberId, role, roleSource}
  eris org invites                         {invites: [{id, githubUserId, githubLogin, role, status, invitedByMemberId, createdAt, expiresAt, decidedAt}]}
  eris org invites create <user>           the invite, as listed
  eris org invites revoke <invite-id>      the invite, status revoked
  eris org connect-linear                  the org's body from GET /v1/org/me once Linear reads connected
                                            ({orgId, memberId, role, linear: {status}, ...})
  eris org github                          {installation: {installation_id, bound_at} | null, app: {id, slug, install_url} | null}
  eris org connect-github --account <org>  the same body, once bound
  eris org disconnect-github               the same body, installation null
  eris org billing checkout|portal         {url}
  eris org billing inference               {inference: {period, spendMicroUsd, creditCents} | null}
  eris yak metrics                         {days, series: [{day, issue, suggest, fatal}], totals: {received, filed, pending, failed}}
  eris org webhooks logfire [revoke]       {url, path, generation, last_delivery} (url is the webhook address; last_delivery {at, status} | null, read only)
  eris org webhooks executor [rotate|revoke|delivery]
                                           {url, path, secret, generation, secretGeneration, last_delivery?} (delivery prints {last})
  eris slack link <link-url>               {slackUserId, slackTeamId, realName, displayName} (binds nothing)
  eris slack link <link-url> --confirm     {linked, slackUserId, slackTeamId}
  eris slack unlink                        {unlinked}
  eris org delete --export                 {exportedAt, org, members, tokens}
  eris org delete --confirm <name>         {dueAt, cause}
  eris whoami                              {org, source, path?, default, token_source, url,
                                            signed_in, default_org, file}
`,
  });
}

export default yakPlugin();
