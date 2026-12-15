/**
 * slack.ts — `eris slack link <link-url> [--confirm]` and `eris slack unlink`: bind or remove the
 * Slack account the signed-in member answers asks from, over the Bearer routes
 * `POST /v1/asks/slack/link/preview`, `/slack/link` and `/slack/unlink`. Loaded only when `eris slack`
 * dispatches (the manifest is ./index.ts).
 *
 * The link URL is the one Slack showed the Slack user when they pressed an ask button
 * (`<dash>/slack/link?code=…`); a code is minted only by that press, so this verb consumes it and mints
 * nothing. Without `--confirm` it reads whom the code would bind (the Slack account's name) and binds
 * nothing; with `--confirm` it binds the signed-in member to that account.
 *
 * Invariants:
 *   - The bearer comes from `resolveOrgBearer` (see org.ts); the bearer and the code are never written to
 *     either stream, and a refusal names neither.
 *   - The member and org are the server's, from the bearer; the request body carries the code alone.
 *   - A failure is the slugged block on stderr, nothing on stdout, exit 1. Under `--output json` a
 *     success prints the server's body, bare.
 */
import { type VerbContext } from "../../src/cli/plugin";
import { type OrgDeps } from "./org";
export type SlackSlug = "slack-code-missing" | "slack-code-invalid" | "slack-link-not-url" | "slack-code-unknown" | "slack-already-linked" | "slack-unavailable" | "slack-member-required" | "slack-scope-denied" | "slack-unknown-verb" | "slack-rate-limited";
export declare const SLACK_USAGE = "Usage: eris slack <command>\n\nCommands:\n  link <link-url> [--confirm]  Show the Slack account a link would bind to you; --confirm binds it\n  unlink                            Remove your Slack link\n\nThe org and member are the ones this directory acts as ('eris whoami').\n";
export declare const LINK_USAGE = "Usage: eris slack link <link-url> [--confirm]\n\nLink your Slack account so an ask you answer in Slack is answered as you. In Slack, press an ask\nbutton: Slack replies, only to you, with a one-time 'Link Slack account' link (it works once, for\n10 minutes). Give that link's full URL to this command; a bare code is not accepted.\n\n  eris slack link <link-url>             shows whose Slack account the link is for, and binds nothing\n  eris slack link <link-url> --confirm   binds that Slack account to you\n\nCheck the name before you confirm: a link made for someone else's Slack account would bind that\naccount to you. A service token cannot link (slack-member-required); sign in with 'eris login'.\n'eris --output json slack link' prints the server's body.\n";
export declare const UNLINK_USAGE = "Usage: eris slack unlink\n\nRemove the Slack account linked to you; 'unlinked: 0' says there was none. To link another account,\nunlink first, then press an ask button in Slack for a new link. 'eris --output json slack unlink'\nprints the server's body.\n";
/** The code a link's full URL carries, or the reason it names none. Never echoes the input: a link is a live single-use secret. */
export declare function codeOf(input: string): {
    ok: true;
    code: string;
} | {
    ok: false;
    slug: SlackSlug;
    what: string;
};
export declare function runSlack(args: string[], ctx: VerbContext, deps?: OrgDeps): Promise<number>;
