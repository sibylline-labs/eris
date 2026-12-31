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
import { type VerbContext } from "../../src/cli/plugin";
import type { YakExtensions } from "./points";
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
/** The yak plugin, running `opts.afterLogin` after a successful `eris login`, its verbs extended by `opts.extends`. */
export declare function yakPlugin(opts?: YakPluginOptions): import("../../src/sdk").ErisPlugin<{
    readonly yak: {
        readonly impl: "ts";
        readonly summary: "Land a durable observation with a Yaks endpoint (issue, suggest, fatal)";
    };
    readonly "yak fatal": {
        readonly summary: "The harness itself is broken";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--summary";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "Required, <= 200 chars: the report in one line";
        }, {
            readonly name: "--body";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "What happened; required unless --body-file is given";
        }, {
            readonly name: "--body-file";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "path|-";
            readonly summary: "The body from a file, or from stdin with -";
        }, {
            readonly name: "--evidence";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "Supporting output, <= 20000 chars";
        }, {
            readonly name: "--evidence-file";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "path|-";
            readonly summary: "The evidence from a file, or from stdin with -";
        }, {
            readonly name: "--repro";
            readonly takesValue: true;
            readonly valueName: "command";
            readonly summary: "A command that reproduces this, <= 2000 chars, stored with the cluster";
        }, {
            readonly name: "--repo";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "owner/name";
            readonly summary: "A repo this report concerns; derived from the git remote when omitted";
        }, {
            readonly name: "--no-redact";
            readonly takesValue: false;
            readonly summary: "Skip the secret-scrub pass (loud warning)";
        }, {
            readonly name: "--vendor";
            readonly takesValue: false;
            readonly summary: "File a report about eris itself (an eris verb or a file under ~/.eris/harness, named in the report) into the vendor's tracker, not your workspace";
        }];
        readonly example: "eris yak fatal --summary \"every eris command exits 1 before it runs\" --body \"eris --version prints a stack trace on this machine\"";
    };
    readonly "yak issue": {
        readonly summary: "A harness/tooling defect, confirmed or suspected";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--summary";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "Required, <= 200 chars: the report in one line";
        }, {
            readonly name: "--body";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "What happened; required unless --body-file is given";
        }, {
            readonly name: "--body-file";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "path|-";
            readonly summary: "The body from a file, or from stdin with -";
        }, {
            readonly name: "--evidence";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "Supporting output, <= 20000 chars";
        }, {
            readonly name: "--evidence-file";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "path|-";
            readonly summary: "The evidence from a file, or from stdin with -";
        }, {
            readonly name: "--repro";
            readonly takesValue: true;
            readonly valueName: "command";
            readonly summary: "A command that reproduces this, <= 2000 chars, stored with the cluster";
        }, {
            readonly name: "--repo";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "owner/name";
            readonly summary: "A repo this report concerns; derived from the git remote when omitted";
        }, {
            readonly name: "--no-redact";
            readonly takesValue: false;
            readonly summary: "Skip the secret-scrub pass (loud warning)";
        }, {
            readonly name: "--vendor";
            readonly takesValue: false;
            readonly summary: "File a report about eris itself (an eris verb or a file under ~/.eris/harness, named in the report) into the vendor's tracker, not your workspace";
        }];
        readonly example: "eris yak issue --summary \"a hook blocks a legal edit\" --body \"the pre-edit hook refused a change the rule allows\" --repro \"<the command>\"";
    };
    readonly "yak suggest": {
        readonly summary: "An improvement to the harness: a missing capability or a better way of working";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--summary";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "Required, <= 200 chars: the report in one line";
        }, {
            readonly name: "--body";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "What happened; required unless --body-file is given";
        }, {
            readonly name: "--body-file";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "path|-";
            readonly summary: "The body from a file, or from stdin with -";
        }, {
            readonly name: "--evidence";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "Supporting output, <= 20000 chars";
        }, {
            readonly name: "--evidence-file";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "path|-";
            readonly summary: "The evidence from a file, or from stdin with -";
        }, {
            readonly name: "--repro";
            readonly takesValue: true;
            readonly valueName: "command";
            readonly summary: "A command that reproduces this, <= 2000 chars, stored with the cluster";
        }, {
            readonly name: "--repo";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "owner/name";
            readonly summary: "A repo this report concerns; derived from the git remote when omitted";
        }, {
            readonly name: "--no-redact";
            readonly takesValue: false;
            readonly summary: "Skip the secret-scrub pass (loud warning)";
        }, {
            readonly name: "--vendor";
            readonly takesValue: false;
            readonly summary: "File a report about eris itself (an eris verb or a file under ~/.eris/harness, named in the report) into the vendor's tracker, not your workspace";
        }];
        readonly example: "eris yak suggest --summary \"a --dry-run flag for eris yak\" --body \"I wanted to see the payload before it was sent\"";
    };
    readonly "yak status": {
        readonly summary: "Whether this org has a destination for its yaks, and how many it holds; with an id, where one vendor report stands";
        readonly json: true;
        readonly pos: readonly ["id?"];
        readonly usage: "[<vendor-report-id>]";
        readonly example: "eris yak status 01M75PC29DE94YJYJHQZNJ4M47";
    };
    readonly "yak reports": {
        readonly summary: "This org's own vendor reports with their Linear state";
        readonly json: true;
        readonly example: "eris yak reports";
    };
    readonly "yak clusters": {
        readonly summary: "This org's most-reported recent yak clusters, most sightings first";
        readonly json: true;
        readonly usage: "[--days 7|30] [--limit <1..50>] [--min-sightings <n>]";
        readonly flags: readonly [{
            readonly name: "--days";
            readonly takesValue: true;
            readonly valueName: "7|30";
            readonly summary: "The window to rank over, in days";
        }, {
            readonly name: "--limit";
            readonly takesValue: true;
            readonly valueName: "1..50";
            readonly summary: "The most clusters to read";
        }, {
            readonly name: "--min-sightings";
            readonly takesValue: true;
            readonly valueName: "n";
            readonly summary: "Keep clusters with at least n sightings in the window";
        }];
        readonly example: "eris yak clusters --days 7 --min-sightings 6";
    };
    readonly "yak metrics": {
        readonly summary: "This org's daily yak intake over a window, by verb, with totals by delivery state";
        readonly json: true;
        readonly usage: "[--days 7|30|90]";
        readonly flags: readonly [{
            readonly name: "--days";
            readonly takesValue: true;
            readonly valueName: "7|30|90";
            readonly summary: "The window to count over, in days (30 by default)";
        }];
        readonly example: "eris yak metrics --days 7";
    };
    readonly "yak show": {
        readonly summary: "One yak cluster, or one observation, in full";
        readonly json: true;
        readonly pos: readonly ["id?"];
        readonly usage: "<cluster-or-observation-id>";
        readonly example: "eris yak show 01M75PC29DE94YJYJHQZNJ4M47";
    };
    readonly "yak retry": {
        readonly summary: "Requeue one failed observation (an org admin's)";
        readonly json: true;
        readonly pos: readonly ["id?"];
        readonly usage: "<observation-id>";
        readonly example: "eris yak retry 01M75PC29DE94YJYJHQZNJ4M47";
    };
    readonly "yak checkpoint": {
        readonly summary: "Record where a vendor report stands (the vendor's own org)";
        readonly json: true;
        readonly pos: readonly ["id?"];
        readonly usage: "<vendor-report-id> --stage <stage> --note <text> [--release <v>] [--command <cmd>] [--reason <text>]";
        readonly flags: readonly [{
            readonly name: "--stage";
            readonly takesValue: true;
            readonly valueName: "stage";
            readonly summary: "Where the report stands: triaged, fix-started, pr-open, merged, released, fixed or wont-fix";
        }, {
            readonly name: "--note";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "What changed, 1 to 500 characters";
        }, {
            readonly name: "--release";
            readonly takesValue: true;
            readonly valueName: "v";
            readonly summary: "The release the fix ships in, up to 80 characters; fixed needs it";
        }, {
            readonly name: "--command";
            readonly takesValue: true;
            readonly valueName: "cmd";
            readonly summary: "What the filer runs to get the fix, up to 200 characters; fixed needs it";
        }, {
            readonly name: "--reason";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "Why it will not be fixed, up to 500 characters; wont-fix needs it";
        }];
        readonly example: "eris yak checkpoint 01M75PC29DE94YJYJHQZNJ4M47 --stage fixed --note \"shipped\" --release 0.42.0 --command \"eris update\"";
    };
    readonly "yak ready": {
        readonly summary: "Whether this machine can file yaks, and when to file; always exits 0 (a SessionStart hook runs it)";
        readonly json: true;
    };
    readonly "yak discover": {
        readonly summary: "The Linear teams, projects, states and labels this org can file yaks into";
        readonly json: true;
        readonly pos: readonly ["kind?"];
        readonly usage: "[teams|projects|states|labels] [--team <id|key|name>]";
        readonly complete: readonly [readonly ["teams", "projects", "states", "labels"]];
        readonly flags: readonly [{
            readonly name: "--team";
            readonly takesValue: true;
            readonly valueName: "id|key|name";
            readonly summary: "The Linear team to list under";
        }];
    };
    readonly "yak config": {
        readonly summary: "Read or set where this org's yaks are filed (get, set)";
    };
    readonly "yak config get": {
        readonly summary: "Show where this org's yaks are filed";
        readonly json: true;
    };
    readonly "yak config set": {
        readonly summary: "Set where this org's yaks are filed (an org admin's)";
        readonly json: true;
        readonly usage: "--team <id|key|name> [--project <id|name|none>] [--state <id|name|none>] [--labels <id|name,...>] [--auto-route-projects <true|false>] [--component-label-group <id|name|none>] [--verb-label <verb>=<id|name|none>]... [--new-issue-cap <n>] [--new-issue-window-minutes <n>] [--comments-per-cluster-cap <n>] [--fatal-urgent <true|false>] [--vendor-team <id|key|name|none>] [--vendor-project <id|name|none>] [--vendor-state <id|name|none>]";
        readonly flags: readonly [{
            readonly name: "--team";
            readonly takesValue: true;
            readonly valueName: "id|key|name";
            readonly summary: "The Linear team yaks are filed into";
        }, {
            readonly name: "--project";
            readonly takesValue: true;
            readonly valueName: "id|name|none";
            readonly summary: "The project to file into; none clears it";
        }, {
            readonly name: "--state";
            readonly takesValue: true;
            readonly valueName: "id|name|none";
            readonly summary: "The state a filed yak starts in; none clears it";
        }, {
            readonly name: "--labels";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "id|name,...";
            readonly summary: "Labels to put on a filed yak; none clears them";
        }, {
            readonly name: "--auto-route-projects";
            readonly takesValue: true;
            readonly valueName: "true|false";
            readonly summary: "Route a founding yak with no explicit project across the team's open projects";
        }, {
            readonly name: "--component-label-group";
            readonly takesValue: true;
            readonly valueName: "id|name|none";
            readonly summary: "The label group whose one child may be put on a founding yak; none clears it";
        }, {
            readonly name: "--verb-label";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "verb=id|name|none";
            readonly summary: "The label a verb's yaks carry (issue, suggest or fatal); none clears that verb's";
        }, {
            readonly name: "--new-issue-cap";
            readonly takesValue: true;
            readonly valueName: "n";
            readonly summary: "The most new issues filed per window";
        }, {
            readonly name: "--new-issue-window-minutes";
            readonly takesValue: true;
            readonly valueName: "n";
            readonly summary: "The window --new-issue-cap counts over, in minutes";
        }, {
            readonly name: "--comments-per-cluster-cap";
            readonly takesValue: true;
            readonly valueName: "n";
            readonly summary: "The most comments added to one cluster's issue";
        }, {
            readonly name: "--fatal-urgent";
            readonly takesValue: true;
            readonly valueName: "true|false";
            readonly summary: "File a fatal yak's issue as urgent";
        }, {
            readonly name: "--vendor-team";
            readonly takesValue: true;
            readonly valueName: "id|key|name|none";
            readonly summary: "The team other orgs' --vendor reports are filed into; none files them with this org's own";
        }, {
            readonly name: "--vendor-project";
            readonly takesValue: true;
            readonly valueName: "id|name|none";
            readonly summary: "The vendor team's project to file into; none clears it";
        }, {
            readonly name: "--vendor-state";
            readonly takesValue: true;
            readonly valueName: "id|name|none";
            readonly summary: "The state a filed vendor report starts in; none clears it";
        }];
    };
    readonly login: {
        readonly impl: "ts";
        readonly summary: "Sign this machine in to your org (device code); org, socrates, doctrine, gate, loop and yak all use this sign-in";
        readonly usage: "[--url <url>] [--org <id>] [--no-browser]";
        readonly flags: readonly [{
            readonly name: "--url";
            readonly takesValue: true;
            readonly valueName: "url";
            readonly summary: "The yak service endpoint to sign in to";
        }, {
            readonly name: "--org";
            readonly takesValue: true;
            readonly valueName: "id";
            readonly summary: "The org id to sign in to (the id eris whoami prints)";
        }, {
            readonly name: "--no-browser";
            readonly takesValue: false;
            readonly summary: "Print the sign-in link instead of opening a browser";
        }];
    };
    readonly logout: {
        readonly impl: "ts";
        readonly summary: "Revoke this directory's org's token and remove it from ~/.eris/yaks.json";
    };
    readonly org: {
        readonly impl: "ts";
        readonly summary: "This org's members, Linear and GitHub connections, webhooks, billing, and deletion (members, invites, connect-linear, github, connect-github, disconnect-github, webhooks, billing, delete)";
    };
    readonly "org members": {
        readonly summary: "List this org's members, deactivate one, or grant or revoke admin (an org admin's)";
        readonly json: true;
        readonly pos: readonly ["action?", "first?", "second?"];
        readonly usage: "[deactivate <member-id> | admin grant|revoke <member-id>]";
        readonly complete: readonly [readonly ["deactivate", "admin"]];
    };
    readonly "org invites": {
        readonly summary: "List this org's invites, invite a GitHub user, or revoke a pending invite (an org admin's)";
        readonly json: true;
        readonly pos: readonly ["action?", "arg?"];
        readonly usage: "[create <github-username> [--role member|admin] | revoke <invite-id>]";
        readonly complete: readonly [readonly ["create", "revoke"]];
        readonly flags: readonly [{
            readonly name: "--role";
            readonly takesValue: true;
            readonly valueName: "role";
            readonly summary: "The role the invite grants: member (default) or admin";
        }];
        readonly example: "eris org invites create octocat --role member";
    };
    readonly "org connect-linear": {
        readonly summary: "Connect this org's Linear workspace through the browser, then wait until it reads connected (an org admin's)";
        readonly json: true;
        readonly usage: "[--no-browser]";
        readonly flags: readonly [{
            readonly name: "--no-browser";
            readonly takesValue: false;
            readonly summary: "Print the link instead of opening a browser";
        }];
        readonly example: "eris org connect-linear --no-browser";
    };
    readonly "org github": {
        readonly summary: "Show the GitHub App installation bound to this org, and the App's install link (an org admin's)";
        readonly json: true;
        readonly example: "eris org github";
    };
    readonly "org connect-github": {
        readonly summary: "Install the platform's GitHub App on a GitHub org you own and bind it, proven with your gh token (an org admin's)";
        readonly json: true;
        readonly usage: "--account <github-org> [--no-browser]";
        readonly flags: readonly [{
            readonly name: "--account";
            readonly takesValue: true;
            readonly valueName: "github-org";
            readonly summary: "The GitHub organization to install the App on";
        }, {
            readonly name: "--no-browser";
            readonly takesValue: false;
            readonly summary: "Print the link instead of opening a browser";
        }];
        readonly example: "eris org connect-github --account acme";
    };
    readonly "org disconnect-github": {
        readonly summary: "Unbind this org's GitHub App installation (an org admin's)";
        readonly json: true;
        readonly example: "eris org disconnect-github";
    };
    readonly "org billing": {
        readonly summary: "Print a Stripe Checkout or Billing Portal URL for this org, or read its inference spend (checkout, portal, inference)";
    };
    readonly "org billing inference": {
        readonly summary: "This UTC month's inference spend and remaining credit for this org (any member's)";
        readonly json: true;
        readonly example: "eris org billing inference";
    };
    readonly "org billing checkout": {
        readonly summary: "Print a Stripe Checkout URL for this org's subscription; pay on Stripe's page (an org admin's)";
        readonly json: true;
        readonly example: "eris org billing checkout";
    };
    readonly "org billing portal": {
        readonly summary: "Print a Stripe Billing Portal URL for this org (an org admin's)";
        readonly json: true;
        readonly example: "eris org billing portal";
    };
    readonly "org webhooks": {
        readonly summary: "Print, rotate or revoke this org's Logfire or Executor webhook credentials (an org admin's)";
        readonly json: true;
        readonly pos: readonly ["source", "action?"];
        readonly usage: "logfire [revoke] | executor [rotate|revoke|delivery]";
        readonly complete: readonly [readonly ["logfire", "executor"], readonly ["rotate", "revoke", "delivery"]];
        readonly example: "eris org webhooks logfire";
    };
    readonly "org delete": {
        readonly summary: "Export this org's data (--export) or delete this org immediately (--confirm <workspace>); an org admin's";
        readonly json: true;
        readonly usage: "--export | --confirm <workspace>";
        readonly flags: readonly [{
            readonly name: "--confirm";
            readonly takesValue: true;
            readonly valueName: "workspace";
            readonly summary: "Delete this org immediately and irreversibly; names the workspace to confirm";
        }, {
            readonly name: "--export";
            readonly takesValue: false;
            readonly summary: "Export the org's profile, members and token metadata as JSON";
        }];
        readonly example: "eris org delete --export > org-export.json";
    };
    readonly slack: {
        readonly impl: "ts";
        readonly summary: "Link or unlink the Slack account you answer asks from (link, unlink)";
    };
    readonly "slack link": {
        readonly summary: "Link your Slack account from the link Slack sent you: shows whose account it is, then --confirm binds it";
        readonly json: true;
        readonly pos: readonly ["link?"];
        readonly usage: "<link-url> [--confirm]";
        readonly flags: readonly [{
            readonly name: "--confirm";
            readonly takesValue: false;
            readonly summary: "Bind the Slack account the link is for to your member";
        }];
        readonly example: "eris slack link 'https://dash.sibylline.group/slack/link?code=…'";
    };
    readonly "slack unlink": {
        readonly summary: "Remove your Slack link";
        readonly json: true;
        readonly example: "eris slack unlink";
    };
    readonly events: {
        readonly impl: "ts";
        readonly summary: "This org's archived events, and the operator's parked lines (list, parked)";
    };
    readonly "events list": {
        readonly summary: "This org's archived events for a product and UTC day";
        readonly json: true;
        readonly usage: "--product <product> [--day <YYYY-MM-DD>] [--cursor <c>] [--limit <1..500>]";
        readonly flags: readonly [{
            readonly name: "--product";
            readonly takesValue: true;
            readonly valueName: "product";
            readonly summary: "The product whose archived events to list";
        }, {
            readonly name: "--day";
            readonly takesValue: true;
            readonly valueName: "YYYY-MM-DD";
            readonly summary: "The UTC day to list";
        }, {
            readonly name: "--cursor";
            readonly takesValue: true;
            readonly valueName: "c";
            readonly summary: "Continue from the next cursor a previous listing printed";
        }, {
            readonly name: "--limit";
            readonly takesValue: true;
            readonly valueName: "1..500";
            readonly summary: "How many events to list, 1 to 500";
        }];
        readonly example: "eris events list --product yak --day 2026-11-18";
    };
    readonly "events parked": {
        readonly summary: "The lines the archive parked as invalid for a UTC day (the operator org's)";
        readonly json: true;
        readonly usage: "[--day <YYYY-MM-DD>] [--cursor <c>] [--limit <1..500>]";
        readonly flags: readonly [{
            readonly name: "--day";
            readonly takesValue: true;
            readonly valueName: "YYYY-MM-DD";
            readonly summary: "The UTC day to list";
        }, {
            readonly name: "--cursor";
            readonly takesValue: true;
            readonly valueName: "c";
            readonly summary: "Continue from the next cursor a previous listing printed";
        }, {
            readonly name: "--limit";
            readonly takesValue: true;
            readonly valueName: "1..500";
            readonly summary: "How many lines to list, 1 to 500";
        }];
    };
    readonly whoami: {
        readonly impl: "ts";
        readonly summary: "Show the org this directory acts as, why, and where its token comes from (never the token)";
        readonly json: true;
    };
    readonly tokens: {
        readonly impl: "ts";
        readonly summary: "List, create and revoke this org's API tokens (ls, create, revoke)";
    };
    readonly "tokens ls": {
        readonly summary: "List this org's tokens: name, kind, scope, created, last used (never a secret)";
        readonly json: true;
    };
    readonly "tokens create": {
        readonly summary: "Mint a service token; its sib_ secret is printed once, on stdout only";
        readonly json: true;
        readonly usage: "--name <name> --scope <product:access> [--scope <product:access>...] [--expires <30d|90d|1y|instant>]";
        readonly flags: readonly [{
            readonly name: "--name";
            readonly takesValue: true;
            readonly valueName: "name";
            readonly summary: "A name for the token";
        }, {
            readonly name: "--scope";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "product:access";
            readonly summary: "A product:access scope the token holds";
        }, {
            readonly name: "--expires";
            readonly takesValue: true;
            readonly valueName: "30d|90d|1y|instant";
            readonly summary: "When the token stops working: a lifetime, or a future UTC instant (2027-06-30T00:00:00Z); never when absent";
        }];
        readonly example: "eris tokens create --name ci --scope yak:write";
    };
    readonly "tokens revoke": {
        readonly summary: "Revoke a token by id";
        readonly json: true;
        readonly pos: readonly ["id?"];
        readonly usage: "<id>";
    };
}>;
declare const _default: import("../../src/sdk").ErisPlugin<{
    readonly yak: {
        readonly impl: "ts";
        readonly summary: "Land a durable observation with a Yaks endpoint (issue, suggest, fatal)";
    };
    readonly "yak fatal": {
        readonly summary: "The harness itself is broken";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--summary";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "Required, <= 200 chars: the report in one line";
        }, {
            readonly name: "--body";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "What happened; required unless --body-file is given";
        }, {
            readonly name: "--body-file";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "path|-";
            readonly summary: "The body from a file, or from stdin with -";
        }, {
            readonly name: "--evidence";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "Supporting output, <= 20000 chars";
        }, {
            readonly name: "--evidence-file";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "path|-";
            readonly summary: "The evidence from a file, or from stdin with -";
        }, {
            readonly name: "--repro";
            readonly takesValue: true;
            readonly valueName: "command";
            readonly summary: "A command that reproduces this, <= 2000 chars, stored with the cluster";
        }, {
            readonly name: "--repo";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "owner/name";
            readonly summary: "A repo this report concerns; derived from the git remote when omitted";
        }, {
            readonly name: "--no-redact";
            readonly takesValue: false;
            readonly summary: "Skip the secret-scrub pass (loud warning)";
        }, {
            readonly name: "--vendor";
            readonly takesValue: false;
            readonly summary: "File a report about eris itself (an eris verb or a file under ~/.eris/harness, named in the report) into the vendor's tracker, not your workspace";
        }];
        readonly example: "eris yak fatal --summary \"every eris command exits 1 before it runs\" --body \"eris --version prints a stack trace on this machine\"";
    };
    readonly "yak issue": {
        readonly summary: "A harness/tooling defect, confirmed or suspected";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--summary";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "Required, <= 200 chars: the report in one line";
        }, {
            readonly name: "--body";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "What happened; required unless --body-file is given";
        }, {
            readonly name: "--body-file";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "path|-";
            readonly summary: "The body from a file, or from stdin with -";
        }, {
            readonly name: "--evidence";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "Supporting output, <= 20000 chars";
        }, {
            readonly name: "--evidence-file";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "path|-";
            readonly summary: "The evidence from a file, or from stdin with -";
        }, {
            readonly name: "--repro";
            readonly takesValue: true;
            readonly valueName: "command";
            readonly summary: "A command that reproduces this, <= 2000 chars, stored with the cluster";
        }, {
            readonly name: "--repo";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "owner/name";
            readonly summary: "A repo this report concerns; derived from the git remote when omitted";
        }, {
            readonly name: "--no-redact";
            readonly takesValue: false;
            readonly summary: "Skip the secret-scrub pass (loud warning)";
        }, {
            readonly name: "--vendor";
            readonly takesValue: false;
            readonly summary: "File a report about eris itself (an eris verb or a file under ~/.eris/harness, named in the report) into the vendor's tracker, not your workspace";
        }];
        readonly example: "eris yak issue --summary \"a hook blocks a legal edit\" --body \"the pre-edit hook refused a change the rule allows\" --repro \"<the command>\"";
    };
    readonly "yak suggest": {
        readonly summary: "An improvement to the harness: a missing capability or a better way of working";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--summary";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "Required, <= 200 chars: the report in one line";
        }, {
            readonly name: "--body";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "What happened; required unless --body-file is given";
        }, {
            readonly name: "--body-file";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "path|-";
            readonly summary: "The body from a file, or from stdin with -";
        }, {
            readonly name: "--evidence";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "Supporting output, <= 20000 chars";
        }, {
            readonly name: "--evidence-file";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "path|-";
            readonly summary: "The evidence from a file, or from stdin with -";
        }, {
            readonly name: "--repro";
            readonly takesValue: true;
            readonly valueName: "command";
            readonly summary: "A command that reproduces this, <= 2000 chars, stored with the cluster";
        }, {
            readonly name: "--repo";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "owner/name";
            readonly summary: "A repo this report concerns; derived from the git remote when omitted";
        }, {
            readonly name: "--no-redact";
            readonly takesValue: false;
            readonly summary: "Skip the secret-scrub pass (loud warning)";
        }, {
            readonly name: "--vendor";
            readonly takesValue: false;
            readonly summary: "File a report about eris itself (an eris verb or a file under ~/.eris/harness, named in the report) into the vendor's tracker, not your workspace";
        }];
        readonly example: "eris yak suggest --summary \"a --dry-run flag for eris yak\" --body \"I wanted to see the payload before it was sent\"";
    };
    readonly "yak status": {
        readonly summary: "Whether this org has a destination for its yaks, and how many it holds; with an id, where one vendor report stands";
        readonly json: true;
        readonly pos: readonly ["id?"];
        readonly usage: "[<vendor-report-id>]";
        readonly example: "eris yak status 01M75PC29DE94YJYJHQZNJ4M47";
    };
    readonly "yak reports": {
        readonly summary: "This org's own vendor reports with their Linear state";
        readonly json: true;
        readonly example: "eris yak reports";
    };
    readonly "yak clusters": {
        readonly summary: "This org's most-reported recent yak clusters, most sightings first";
        readonly json: true;
        readonly usage: "[--days 7|30] [--limit <1..50>] [--min-sightings <n>]";
        readonly flags: readonly [{
            readonly name: "--days";
            readonly takesValue: true;
            readonly valueName: "7|30";
            readonly summary: "The window to rank over, in days";
        }, {
            readonly name: "--limit";
            readonly takesValue: true;
            readonly valueName: "1..50";
            readonly summary: "The most clusters to read";
        }, {
            readonly name: "--min-sightings";
            readonly takesValue: true;
            readonly valueName: "n";
            readonly summary: "Keep clusters with at least n sightings in the window";
        }];
        readonly example: "eris yak clusters --days 7 --min-sightings 6";
    };
    readonly "yak metrics": {
        readonly summary: "This org's daily yak intake over a window, by verb, with totals by delivery state";
        readonly json: true;
        readonly usage: "[--days 7|30|90]";
        readonly flags: readonly [{
            readonly name: "--days";
            readonly takesValue: true;
            readonly valueName: "7|30|90";
            readonly summary: "The window to count over, in days (30 by default)";
        }];
        readonly example: "eris yak metrics --days 7";
    };
    readonly "yak show": {
        readonly summary: "One yak cluster, or one observation, in full";
        readonly json: true;
        readonly pos: readonly ["id?"];
        readonly usage: "<cluster-or-observation-id>";
        readonly example: "eris yak show 01M75PC29DE94YJYJHQZNJ4M47";
    };
    readonly "yak retry": {
        readonly summary: "Requeue one failed observation (an org admin's)";
        readonly json: true;
        readonly pos: readonly ["id?"];
        readonly usage: "<observation-id>";
        readonly example: "eris yak retry 01M75PC29DE94YJYJHQZNJ4M47";
    };
    readonly "yak checkpoint": {
        readonly summary: "Record where a vendor report stands (the vendor's own org)";
        readonly json: true;
        readonly pos: readonly ["id?"];
        readonly usage: "<vendor-report-id> --stage <stage> --note <text> [--release <v>] [--command <cmd>] [--reason <text>]";
        readonly flags: readonly [{
            readonly name: "--stage";
            readonly takesValue: true;
            readonly valueName: "stage";
            readonly summary: "Where the report stands: triaged, fix-started, pr-open, merged, released, fixed or wont-fix";
        }, {
            readonly name: "--note";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "What changed, 1 to 500 characters";
        }, {
            readonly name: "--release";
            readonly takesValue: true;
            readonly valueName: "v";
            readonly summary: "The release the fix ships in, up to 80 characters; fixed needs it";
        }, {
            readonly name: "--command";
            readonly takesValue: true;
            readonly valueName: "cmd";
            readonly summary: "What the filer runs to get the fix, up to 200 characters; fixed needs it";
        }, {
            readonly name: "--reason";
            readonly takesValue: true;
            readonly valueName: "text";
            readonly summary: "Why it will not be fixed, up to 500 characters; wont-fix needs it";
        }];
        readonly example: "eris yak checkpoint 01M75PC29DE94YJYJHQZNJ4M47 --stage fixed --note \"shipped\" --release 0.42.0 --command \"eris update\"";
    };
    readonly "yak ready": {
        readonly summary: "Whether this machine can file yaks, and when to file; always exits 0 (a SessionStart hook runs it)";
        readonly json: true;
    };
    readonly "yak discover": {
        readonly summary: "The Linear teams, projects, states and labels this org can file yaks into";
        readonly json: true;
        readonly pos: readonly ["kind?"];
        readonly usage: "[teams|projects|states|labels] [--team <id|key|name>]";
        readonly complete: readonly [readonly ["teams", "projects", "states", "labels"]];
        readonly flags: readonly [{
            readonly name: "--team";
            readonly takesValue: true;
            readonly valueName: "id|key|name";
            readonly summary: "The Linear team to list under";
        }];
    };
    readonly "yak config": {
        readonly summary: "Read or set where this org's yaks are filed (get, set)";
    };
    readonly "yak config get": {
        readonly summary: "Show where this org's yaks are filed";
        readonly json: true;
    };
    readonly "yak config set": {
        readonly summary: "Set where this org's yaks are filed (an org admin's)";
        readonly json: true;
        readonly usage: "--team <id|key|name> [--project <id|name|none>] [--state <id|name|none>] [--labels <id|name,...>] [--auto-route-projects <true|false>] [--component-label-group <id|name|none>] [--verb-label <verb>=<id|name|none>]... [--new-issue-cap <n>] [--new-issue-window-minutes <n>] [--comments-per-cluster-cap <n>] [--fatal-urgent <true|false>] [--vendor-team <id|key|name|none>] [--vendor-project <id|name|none>] [--vendor-state <id|name|none>]";
        readonly flags: readonly [{
            readonly name: "--team";
            readonly takesValue: true;
            readonly valueName: "id|key|name";
            readonly summary: "The Linear team yaks are filed into";
        }, {
            readonly name: "--project";
            readonly takesValue: true;
            readonly valueName: "id|name|none";
            readonly summary: "The project to file into; none clears it";
        }, {
            readonly name: "--state";
            readonly takesValue: true;
            readonly valueName: "id|name|none";
            readonly summary: "The state a filed yak starts in; none clears it";
        }, {
            readonly name: "--labels";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "id|name,...";
            readonly summary: "Labels to put on a filed yak; none clears them";
        }, {
            readonly name: "--auto-route-projects";
            readonly takesValue: true;
            readonly valueName: "true|false";
            readonly summary: "Route a founding yak with no explicit project across the team's open projects";
        }, {
            readonly name: "--component-label-group";
            readonly takesValue: true;
            readonly valueName: "id|name|none";
            readonly summary: "The label group whose one child may be put on a founding yak; none clears it";
        }, {
            readonly name: "--verb-label";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "verb=id|name|none";
            readonly summary: "The label a verb's yaks carry (issue, suggest or fatal); none clears that verb's";
        }, {
            readonly name: "--new-issue-cap";
            readonly takesValue: true;
            readonly valueName: "n";
            readonly summary: "The most new issues filed per window";
        }, {
            readonly name: "--new-issue-window-minutes";
            readonly takesValue: true;
            readonly valueName: "n";
            readonly summary: "The window --new-issue-cap counts over, in minutes";
        }, {
            readonly name: "--comments-per-cluster-cap";
            readonly takesValue: true;
            readonly valueName: "n";
            readonly summary: "The most comments added to one cluster's issue";
        }, {
            readonly name: "--fatal-urgent";
            readonly takesValue: true;
            readonly valueName: "true|false";
            readonly summary: "File a fatal yak's issue as urgent";
        }, {
            readonly name: "--vendor-team";
            readonly takesValue: true;
            readonly valueName: "id|key|name|none";
            readonly summary: "The team other orgs' --vendor reports are filed into; none files them with this org's own";
        }, {
            readonly name: "--vendor-project";
            readonly takesValue: true;
            readonly valueName: "id|name|none";
            readonly summary: "The vendor team's project to file into; none clears it";
        }, {
            readonly name: "--vendor-state";
            readonly takesValue: true;
            readonly valueName: "id|name|none";
            readonly summary: "The state a filed vendor report starts in; none clears it";
        }];
    };
    readonly login: {
        readonly impl: "ts";
        readonly summary: "Sign this machine in to your org (device code); org, socrates, doctrine, gate, loop and yak all use this sign-in";
        readonly usage: "[--url <url>] [--org <id>] [--no-browser]";
        readonly flags: readonly [{
            readonly name: "--url";
            readonly takesValue: true;
            readonly valueName: "url";
            readonly summary: "The yak service endpoint to sign in to";
        }, {
            readonly name: "--org";
            readonly takesValue: true;
            readonly valueName: "id";
            readonly summary: "The org id to sign in to (the id eris whoami prints)";
        }, {
            readonly name: "--no-browser";
            readonly takesValue: false;
            readonly summary: "Print the sign-in link instead of opening a browser";
        }];
    };
    readonly logout: {
        readonly impl: "ts";
        readonly summary: "Revoke this directory's org's token and remove it from ~/.eris/yaks.json";
    };
    readonly org: {
        readonly impl: "ts";
        readonly summary: "This org's members, Linear and GitHub connections, webhooks, billing, and deletion (members, invites, connect-linear, github, connect-github, disconnect-github, webhooks, billing, delete)";
    };
    readonly "org members": {
        readonly summary: "List this org's members, deactivate one, or grant or revoke admin (an org admin's)";
        readonly json: true;
        readonly pos: readonly ["action?", "first?", "second?"];
        readonly usage: "[deactivate <member-id> | admin grant|revoke <member-id>]";
        readonly complete: readonly [readonly ["deactivate", "admin"]];
    };
    readonly "org invites": {
        readonly summary: "List this org's invites, invite a GitHub user, or revoke a pending invite (an org admin's)";
        readonly json: true;
        readonly pos: readonly ["action?", "arg?"];
        readonly usage: "[create <github-username> [--role member|admin] | revoke <invite-id>]";
        readonly complete: readonly [readonly ["create", "revoke"]];
        readonly flags: readonly [{
            readonly name: "--role";
            readonly takesValue: true;
            readonly valueName: "role";
            readonly summary: "The role the invite grants: member (default) or admin";
        }];
        readonly example: "eris org invites create octocat --role member";
    };
    readonly "org connect-linear": {
        readonly summary: "Connect this org's Linear workspace through the browser, then wait until it reads connected (an org admin's)";
        readonly json: true;
        readonly usage: "[--no-browser]";
        readonly flags: readonly [{
            readonly name: "--no-browser";
            readonly takesValue: false;
            readonly summary: "Print the link instead of opening a browser";
        }];
        readonly example: "eris org connect-linear --no-browser";
    };
    readonly "org github": {
        readonly summary: "Show the GitHub App installation bound to this org, and the App's install link (an org admin's)";
        readonly json: true;
        readonly example: "eris org github";
    };
    readonly "org connect-github": {
        readonly summary: "Install the platform's GitHub App on a GitHub org you own and bind it, proven with your gh token (an org admin's)";
        readonly json: true;
        readonly usage: "--account <github-org> [--no-browser]";
        readonly flags: readonly [{
            readonly name: "--account";
            readonly takesValue: true;
            readonly valueName: "github-org";
            readonly summary: "The GitHub organization to install the App on";
        }, {
            readonly name: "--no-browser";
            readonly takesValue: false;
            readonly summary: "Print the link instead of opening a browser";
        }];
        readonly example: "eris org connect-github --account acme";
    };
    readonly "org disconnect-github": {
        readonly summary: "Unbind this org's GitHub App installation (an org admin's)";
        readonly json: true;
        readonly example: "eris org disconnect-github";
    };
    readonly "org billing": {
        readonly summary: "Print a Stripe Checkout or Billing Portal URL for this org, or read its inference spend (checkout, portal, inference)";
    };
    readonly "org billing inference": {
        readonly summary: "This UTC month's inference spend and remaining credit for this org (any member's)";
        readonly json: true;
        readonly example: "eris org billing inference";
    };
    readonly "org billing checkout": {
        readonly summary: "Print a Stripe Checkout URL for this org's subscription; pay on Stripe's page (an org admin's)";
        readonly json: true;
        readonly example: "eris org billing checkout";
    };
    readonly "org billing portal": {
        readonly summary: "Print a Stripe Billing Portal URL for this org (an org admin's)";
        readonly json: true;
        readonly example: "eris org billing portal";
    };
    readonly "org webhooks": {
        readonly summary: "Print, rotate or revoke this org's Logfire or Executor webhook credentials (an org admin's)";
        readonly json: true;
        readonly pos: readonly ["source", "action?"];
        readonly usage: "logfire [revoke] | executor [rotate|revoke|delivery]";
        readonly complete: readonly [readonly ["logfire", "executor"], readonly ["rotate", "revoke", "delivery"]];
        readonly example: "eris org webhooks logfire";
    };
    readonly "org delete": {
        readonly summary: "Export this org's data (--export) or delete this org immediately (--confirm <workspace>); an org admin's";
        readonly json: true;
        readonly usage: "--export | --confirm <workspace>";
        readonly flags: readonly [{
            readonly name: "--confirm";
            readonly takesValue: true;
            readonly valueName: "workspace";
            readonly summary: "Delete this org immediately and irreversibly; names the workspace to confirm";
        }, {
            readonly name: "--export";
            readonly takesValue: false;
            readonly summary: "Export the org's profile, members and token metadata as JSON";
        }];
        readonly example: "eris org delete --export > org-export.json";
    };
    readonly slack: {
        readonly impl: "ts";
        readonly summary: "Link or unlink the Slack account you answer asks from (link, unlink)";
    };
    readonly "slack link": {
        readonly summary: "Link your Slack account from the link Slack sent you: shows whose account it is, then --confirm binds it";
        readonly json: true;
        readonly pos: readonly ["link?"];
        readonly usage: "<link-url> [--confirm]";
        readonly flags: readonly [{
            readonly name: "--confirm";
            readonly takesValue: false;
            readonly summary: "Bind the Slack account the link is for to your member";
        }];
        readonly example: "eris slack link 'https://dash.sibylline.group/slack/link?code=…'";
    };
    readonly "slack unlink": {
        readonly summary: "Remove your Slack link";
        readonly json: true;
        readonly example: "eris slack unlink";
    };
    readonly events: {
        readonly impl: "ts";
        readonly summary: "This org's archived events, and the operator's parked lines (list, parked)";
    };
    readonly "events list": {
        readonly summary: "This org's archived events for a product and UTC day";
        readonly json: true;
        readonly usage: "--product <product> [--day <YYYY-MM-DD>] [--cursor <c>] [--limit <1..500>]";
        readonly flags: readonly [{
            readonly name: "--product";
            readonly takesValue: true;
            readonly valueName: "product";
            readonly summary: "The product whose archived events to list";
        }, {
            readonly name: "--day";
            readonly takesValue: true;
            readonly valueName: "YYYY-MM-DD";
            readonly summary: "The UTC day to list";
        }, {
            readonly name: "--cursor";
            readonly takesValue: true;
            readonly valueName: "c";
            readonly summary: "Continue from the next cursor a previous listing printed";
        }, {
            readonly name: "--limit";
            readonly takesValue: true;
            readonly valueName: "1..500";
            readonly summary: "How many events to list, 1 to 500";
        }];
        readonly example: "eris events list --product yak --day 2026-11-18";
    };
    readonly "events parked": {
        readonly summary: "The lines the archive parked as invalid for a UTC day (the operator org's)";
        readonly json: true;
        readonly usage: "[--day <YYYY-MM-DD>] [--cursor <c>] [--limit <1..500>]";
        readonly flags: readonly [{
            readonly name: "--day";
            readonly takesValue: true;
            readonly valueName: "YYYY-MM-DD";
            readonly summary: "The UTC day to list";
        }, {
            readonly name: "--cursor";
            readonly takesValue: true;
            readonly valueName: "c";
            readonly summary: "Continue from the next cursor a previous listing printed";
        }, {
            readonly name: "--limit";
            readonly takesValue: true;
            readonly valueName: "1..500";
            readonly summary: "How many lines to list, 1 to 500";
        }];
    };
    readonly whoami: {
        readonly impl: "ts";
        readonly summary: "Show the org this directory acts as, why, and where its token comes from (never the token)";
        readonly json: true;
    };
    readonly tokens: {
        readonly impl: "ts";
        readonly summary: "List, create and revoke this org's API tokens (ls, create, revoke)";
    };
    readonly "tokens ls": {
        readonly summary: "List this org's tokens: name, kind, scope, created, last used (never a secret)";
        readonly json: true;
    };
    readonly "tokens create": {
        readonly summary: "Mint a service token; its sib_ secret is printed once, on stdout only";
        readonly json: true;
        readonly usage: "--name <name> --scope <product:access> [--scope <product:access>...] [--expires <30d|90d|1y|instant>]";
        readonly flags: readonly [{
            readonly name: "--name";
            readonly takesValue: true;
            readonly valueName: "name";
            readonly summary: "A name for the token";
        }, {
            readonly name: "--scope";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "product:access";
            readonly summary: "A product:access scope the token holds";
        }, {
            readonly name: "--expires";
            readonly takesValue: true;
            readonly valueName: "30d|90d|1y|instant";
            readonly summary: "When the token stops working: a lifetime, or a future UTC instant (2027-06-30T00:00:00Z); never when absent";
        }];
        readonly example: "eris tokens create --name ci --scope yak:write";
    };
    readonly "tokens revoke": {
        readonly summary: "Revoke a token by id";
        readonly json: true;
        readonly pos: readonly ["id?"];
        readonly usage: "<id>";
    };
}>;
export default _default;
