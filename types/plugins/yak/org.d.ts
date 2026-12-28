/**
 * org.ts — `eris org members` and `eris org members deactivate <id>`: the org's
 * members, listed and (by an admin) deactivated, over the gateway's bearer
 * routes `GET /v1/org/members` and `POST /v1/org/members/:id/deactivate`.
 * Loaded only when `eris org` dispatches (the manifest is ./index.ts).
 * `eris org delete --export` exports this org's profile, members, and token metadata to JSON
 * (`GET /v1/org/{me,members,tokens}`) without deleting anything; `eris org delete --confirm <workspace>`
 * triggers immediate, irreversible org deletion over `POST /v1/org/deletion`.
 * `eris org billing checkout|portal` prints a Stripe Checkout or Billing Portal URL for the org
 * (`POST /v1/org/billing/checkout|portal`); the CLI never takes payment details.
 * `eris org connect-linear` has an admin's bearer mint an org-bound install link
 * (`POST /v1/org/linear/connect`), hands it to the browser, and polls `GET /v1/org/me` until
 * `linear.status` reads `connected`.
 * `eris org connect-github --account <github-org>` opens the platform GitHub App's install page,
 * waits until `gh api orgs/<github-org>/installations` lists the App, then binds that installation
 * over `POST /v1/github/installation`, sending the caller's own `gh auth token` once as the proof that
 * they own the GitHub org (the server lists the installation with it and keeps nothing).
 * `eris org github` reads the binding (`GET /v1/github`); `eris org disconnect-github` retires it.
 * `eris org webhooks logfire` prints the org's Logfire alert webhook URL (`GET
 * /v1/org/webhooks/logfire`), and `eris org webhooks logfire revoke` replaces it with a new one
 * (`POST /v1/org/webhooks/logfire/revoke`); the old URL stops working at once.
 * `eris org webhooks executor` prints the org's Executor MCP Events webhook URL and Standard
 * Webhooks signing secret (`GET /v1/org/webhooks/executor`), `rotate` issues a new signing secret
 * on the same URL with a 5-minute overlap (`POST /v1/org/webhooks/executor/rotate`), `revoke`
 * replaces both URL and secret at once (`POST /v1/org/webhooks/executor/revoke`), and `delivery`
 * reads the last delivery stamp (`GET /v1/org/webhooks/executor/delivery`).
 *
 * The routes answer success as plain JSON and every refusal as problem+json
 * with a top-level `code` (`admin_required`, `member_not_found`,
 * `cannot_deactivate_self`, `invalid_token`).
 *
 * Invariants:
 *   - The bearer and url come from `resolveOrgBearer` with the caller's `cwd`, the
 *     resolver every org-bound command uses, so a repo that selects org B acts
 *     on org B. The bearer and the GitHub token are never written to either stream.
 *   - Authorisation is the server's. The role is not pre-checked here: a 403
 *     `admin_required` is rendered as the `org-admin-required` refusal, and a
 *     stale role cannot make the CLI refuse or allow wrongly.
 *   - Every failure is the slugged block on stderr, nothing on stdout, exit 1.
 *     Under `--output json` a success prints the server's body, bare; `webhooks logfire` adds
 *     `url`, the path joined to the org's url, since the path alone is not an address.
 *   - One request, bounded by `ORG_TIMEOUT_MS` over the whole exchange. `connect-linear` is a
 *     sequence of such requests whose wait ends at the link's expiry, never later than `MAX_WAIT_MS`.
 *   - The link the server minted is opened only when it is a validated https (or loopback http) url, and is printed on
 *     stderr alone (stdout is the payload).
 */
import { type VerbContext } from "../../src/cli/gateway";
import * as Schema from "effect/Schema";
export type OrgSlug = "org-unauthorized" | "org-admin-required" | "org-member-not-found" | "org-cannot-deactivate-self" | "org-unavailable" | "org-unknown-verb" | "org-member-id-missing" | "org-scope-denied" | "org-delete-flags" | "org-confirmation-mismatch" | "org-workspace-name-unknown" | "org-tokens-revoked" | "org-connect-unconfigured" | "org-connect-timeout" | "org-linear-workspace-missing" | "org-admin-action-invalid" | "org-last-admin" | "org-github-unconfigured" | "org-github-account-invalid" | "org-gh-unavailable" | "org-github-not-owner" | "org-github-timeout" | "org-github-unproven" | "org-github-bound-elsewhere" | "org-github-org-bound" | "org-bus-lapsed" | "org-billing-unavailable" | "org-billing-nothing-to-bill" | "org-invite-action-invalid" | "org-invite-id-missing" | "org-invite-not-found" | "org-invite-not-pending" | "org-invite-already-pending" | "org-invitee-is-member" | "org-invite-limit" | "org-github-user-not-found" | "org-github-username-invalid";
export declare const ORG_USAGE = "Usage: eris org <command>\n\nCommands:\n  members                        List this org's members: name, email, role, status, seats, id\n  members deactivate <member-id> Deactivate a member (an org admin's)\n  members admin grant <member-id>  Make a member an admin (an org admin's)\n  members admin revoke <member-id> Demote an admin to member (an org admin's)\n  invites                        List this org's invites: GitHub user, role, status, expiry, id (an org admin's)\n  invites create <github-user> [--role member|admin]\n                                 Invite a GitHub user to join this org (an org admin's)\n  invites revoke <invite-id>     Revoke a pending invite (an org admin's)\n  delete --export                Export org settings, members and token metadata as JSON before deleting\n  delete --confirm <workspace>   Immediately and irreversibly delete this org (an org admin's)\n  connect-linear [--no-browser]  Connect this org's Linear workspace through the browser (an org admin's)\n  github                         Show the GitHub App installation this org's bus receives events from\n  connect-github --account <org> [--no-browser]\n                                 Install the GitHub App on a GitHub org you own and bind it (an org admin's)\n  disconnect-github              Unbind this org's GitHub App installation (an org admin's)\n  billing checkout               Print a Stripe Checkout URL for this org's subscription (an org admin's)\n  billing portal                 Print a Stripe Billing Portal URL for this org (an org admin's)\n  webhooks logfire [revoke]      Print this org's Logfire alert webhook URL, or replace it (an org admin's)\n  webhooks executor [rotate|revoke|delivery]\n                                 Print this org's Executor webhook URL and signing secret, rotate, revoke, or check last delivery (an org admin's)\n\nThe org is the one this directory acts as ('eris whoami').\n";
export declare const MEMBERS_USAGE = "Usage: eris org members [deactivate <member-id> | admin grant|revoke <member-id>]\n\nList the members of the org this directory acts as: name (else the email's\nlocal part), email, role, status, seats and the member id. 'eris --output json org members'\nprints the server's body.\n\n  eris org members deactivate <member-id>   deactivate a member: their sessions,\n  CLI tokens and seats end now. Only an org admin may; anyone else is refused\n  (org-admin-required). The id is the memberId in 'eris org members'. You\n  cannot deactivate yourself.\n\n  eris org members admin grant <member-id>    make a member an admin at once\n  eris org members admin revoke <member-id>   demote an admin to member; refused\n  while it would leave the org no other active admin (org-last-admin)\n  Both are an org admin's and print the member's role afterwards; the server\n  decides who may, never this command.\n";
export declare const INVITES_USAGE = "Usage: eris org invites [create <github-username> [--role member|admin] | revoke <invite-id>]\n\nList the invites of the org this directory acts as: GitHub user, role, status,\nexpiry and the invite id. 'eris --output json org invites' prints the server's body.\n\n  eris org invites create <github-username> [--role member|admin]\n  invite a GitHub user to join this org (default role: member). The invite lasts\n  7 days; the user accepts it in the dashboard. Prints the invite.\n\n  eris org invites revoke <invite-id>   revoke a pending invite. The id is the ID\n  column of 'eris org invites'.\n\nAll three are an org admin's: anyone else is refused (org-admin-required). The\nserver decides who may, never this command. Declining is the invitee's, in the browser.\n";
export declare const CONNECT_USAGE = "Usage: eris org connect-linear [--no-browser]\n\nConnect (or reconnect) the Linear workspace of the org this directory acts as. An org\nadmin's bearer mints a short-lived, single-use link bound to the org; this opens it in the\nbrowser (or only prints it under --no-browser), then waits until the org reports Linear as\nconnected. An org that is already connected says so and mints nothing, and one with no Linear\nworkspace yet is sent to the dashboard's Settings (org-linear-workspace-missing). Anyone but an org\nadmin is refused before the browser is opened (org-admin-required). The link stops working\nafter 10 minutes; run the command again for a new one. 'eris --output json org connect-linear'\nprints the org's own body once connected.\n";
export declare const GITHUB_CONNECT_USAGE = "Usage: eris org connect-github --account <github-org> [--no-browser]\n\nBind a GitHub App installation to the org this directory acts as, so GitHub pull request,\nreview, comment and CI events reach its bus (a product the org needs: 'eris whoami' lists it). Opens the platform\nApp's install page in the browser (or only prints it under --no-browser); install it on\n<github-org>. It then waits until 'gh api orgs/<github-org>/installations' lists the App,\nand binds that installation. The bind sends your own 'gh auth token' once, as proof that you\nown <github-org>: the server lists the installation with it through GitHub's owner-only API\nand keeps nothing. Needs the GitHub CLI ('gh'), signed in as an owner of <github-org>, and an\norg admin's eris login. GitHub organizations only; a personal account cannot be proven.\n'eris --output json org connect-github' prints the server's body once bound.\n";
export declare const BILLING_USAGE = "Usage: eris org billing checkout | portal | inference\n\n  checkout   print a Stripe Checkout URL for this org's subscription\n  portal     print a Stripe Billing Portal URL for this org\n  inference  print this month's inference spend and remaining credit (any member's)\n\ncheckout and portal are an org admin's. Open the printed URL in a browser and pay or manage billing on Stripe's page: eris never\ntakes card details and opens nothing itself. Each run opens a new session; the URL is short-lived and meant\nfor one person. 'eris --output json org billing checkout' prints the server's body ({url}). A platform with\nbilling off answers org-billing-unavailable.\n";
export declare const BILLING_CHECKOUT_USAGE = "Usage: eris org billing checkout\n\nPrint a Stripe Checkout URL for this org's subscription. An org admin's. Open the URL in a browser and pay on\nStripe's page: eris never takes card details and opens nothing itself. Each run opens a new, short-lived\nsession. 'eris --output json org billing checkout' prints the server's body ({url}). A platform with billing\noff answers org-billing-unavailable.\n";
export declare const BILLING_PORTAL_USAGE = "Usage: eris org billing portal\n\nPrint a Stripe Billing Portal URL for this org's customer, to manage its subscription and payment method on\nStripe's page. An org admin's. eris never takes card details and opens nothing itself. Each run opens a new,\nshort-lived session. 'eris --output json org billing portal' prints the server's body ({url}). A platform\nwith billing off answers org-billing-unavailable.\n";
export declare const BILLING_INFERENCE_USAGE = "Usage: eris org billing inference\n\nPrint this org's inference spend this UTC month and its remaining credit: '<period>\\t<spend USD>\\t<credit USD|->'.\nAny member's. An org with no Stripe customer has nothing to read: it prints 'no inference spend' and\n'eris --output json org billing inference' prints {inference: null}. JSON: {inference: {period, spendMicroUsd,\ncreditCents} | null}. A platform with billing off answers org-billing-unavailable.\n";
export declare const WEBHOOKS_USAGE = "Usage: eris org webhooks logfire [revoke] | executor [rotate|revoke|delivery]\n\nPrint the webhook credentials that post this org's Logfire alerts or Executor MCP Events\nonto its bus. Treat printed URLs and signing secrets as credentials: keep them out of chat\nand logs.\n\n  eris org webhooks logfire          print the Logfire alert webhook URL and last delivery\n  eris org webhooks logfire revoke   replace the Logfire URL at once and print the new one\n  eris org webhooks executor         print the Executor webhook URL and whsec_ signing secret\n  eris org webhooks executor rotate  issue a new signing secret on the same URL (5-min overlap)\n  eris org webhooks executor revoke  replace both Executor URL and signing secret immediately\n  eris org webhooks executor delivery  print the latest Executor webhook delivery status\n\nAll are an org admin's (org-admin-required otherwise); the dashboard's Webhooks section shows\nthe same credentials. 'eris --output json org webhooks logfire' prints {url, path, generation,\nlast_delivery}; 'eris --output json org webhooks executor' prints {url, path, secret, generation,\nsecretGeneration, last_delivery} (last_delivery is absent when the server does not report it).\n";
export declare const GITHUB_USAGE = "Usage: eris org github\n\nShow the GitHub App installation bound to the org this directory acts as, and the App's\ninstall link. An org admin's. 'eris --output json org github' prints the server's body.\n";
export declare const GITHUB_DISCONNECT_USAGE = "Usage: eris org disconnect-github\n\nUnbind the org's GitHub App installation: its events stop reaching the bus. The installation\nstays held by this org, so another org cannot take it; uninstall the App on GitHub to remove\nit there. An org admin's. 'eris --output json org disconnect-github' prints the server's body.\n";
export declare const DELETE_USAGE = "Usage: eris org delete --export | --confirm <workspace>\n\n  --export                export this org's profile, members and token metadata to JSON\n                          without deleting anything. To save audit events too, run\n                          'eris events list --product accounts'. Delivered issues and living\n                          docs remain in your Linear workspace.\n  --confirm <workspace>   delete this org immediately. The name must be the org's workspace\n                          name exactly; a wrong name is refused and nothing is deleted.\n                          Only an org admin may.\n\nDeletion starts immediately and cannot be cancelled. Every token the org holds, this\nmachine's included, is revoked at once. Export your data first with '--export'.\n'eris --output json org delete' prints bare JSON.\n";
export interface OrgDeps {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    home?: string;
    /** The directory whose `eris.yaml` selects the org; the process's cwd when absent. */
    cwd?: string;
    /** Hands a url to the operating system's browser opener. */
    openBrowser?: (url: string) => Promise<void>;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    /** Time between asks of `connect-linear`'s wait. */
    pollMs?: number;
    /** Runs the GitHub CLI; `gh` on the caller's PATH (`ctx.env`) when absent. */
    runGh?: (args: readonly string[]) => Promise<GhResult>;
    /** How long one `gh` run may take before it is killed. */
    ghTimeoutMs?: number;
}
/** What one `gh` run answered; `code` -1 when it could not be started. */
export interface GhResult {
    code: number;
    stdout: string;
    stderr: string;
}
export interface Failure {
    slug: OrgSlug | string;
    what: string;
    fix?: string;
}
/** A success carries the org's url (`base`, no trailing slash) the request went to. */
type Outcome<T> = {
    ok: true;
    value: T;
    base: string;
} | {
    ok: false;
    failure: Failure;
};
type Action = "grant admin" | "revoke admin" | "deactivate a member" | "delete the org" | "export org data" | "connect Linear" | "connect GitHub" | "disconnect GitHub" | "read the Logfire webhook URL" | "revoke the Logfire webhook URL" | "read the Executor webhook credentials" | "rotate the Executor webhook signing secret" | "revoke the Executor webhook URL" | "read the Executor webhook delivery status" | "open Stripe billing" | "read inference spend" | "list invites" | "create an invite" | "revoke an invite";
/** One bounded request with the org's bearer; the body parsed against `schema`. */
export declare function request<S extends Schema.Top>(method: "GET" | "POST" | "DELETE", path: string, schema: S, ctx: VerbContext, deps: OrgDeps, opts?: {
    body?: unknown;
    action?: Action;
    refuse?: (status: number, code: string | undefined, target: string, retryAfter: string | null) => Failure | null;
    rejectEcho?: (value: S["Type"]) => readonly string[];
}): Promise<Outcome<S["Type"]>>;
export declare function fail(ctx: VerbContext, failure: Failure): number;
/** A server string for a terminal: control and invisible Unicode format characters (escapes, newlines, bidi overrides) become `?`. */
export declare const plain: (text: string) => string;
export declare function runOrg(args: string[], ctx: VerbContext, deps?: OrgDeps): Promise<number>;
export {};
