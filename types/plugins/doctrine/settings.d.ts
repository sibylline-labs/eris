/**
 * settings.ts — `eris doctrine settings` and `eris doctrine history`: the org's Gates settings and the
 * stored versions of its policy, over the gates client (docs/dev/GATES-CLIENT.md).
 *
 * Invariants:
 *  - A `set` edits the settings of the newest stored version and sends them with that version as
 *    `expected_version`, so a save landing in between is refused (`doctrine-push-stale`), never overwritten.
 *  - A `set` that leaves the settings as they are sends nothing.
 *  - `ERIS_GATES_APPROVAL`, when set, rides only as the PUT body's `mandate_handle` (see push.ts): no
 *    output, failure or log line carries it.
 *  - A key or value holding a secret the outbound scan matches is refused before any request.
 *  - The save is sent once; a refusal changes nothing.
 */
import { GatesSettings, type Outcome } from "../../packages/gates-contract/src/index";
import { type VerbContext } from "../../src/cli/plugin";
import { type PullDeps } from "./pull";
import { type DoctrinePushOutcome } from "./push";
export declare const SETTINGS_USAGE = "Usage: eris doctrine settings [show | set <key> <value>] [--no-wait] [--no-open] [--output json]\n\nShow the org's Gates settings (GET /v1/gates/settings), or set one key with\nPUT /v1/gates/settings on the 'eris login' bearer of an org admin. Keys:\n  skills_repo               owner/repo the org's skills install from, or 'unset'\n  staleness                 soft | hard\n  ci.check_profile_in_ci    on | off\n  ci.untracked_prs          block | warn | allow\n  ci.bot_allowlist          comma-separated GitHub logins ('dependabot[bot]'), or 'none'\n  spend_cap_calls           most Gates API calls a month (a positive integer), or 'unset'\n  approval_ttl_seconds      default CLI passkey approval lifetime in seconds (60-3600, or 5m/15m/30m/1h), or 'unset'\n\nWhen the org has a Mandate, a save that loosens its settings needs a passkey\napproval. Unless ERIS_GATES_APPROVAL is set or --no-wait is passed, eris opens\na one-use approval request, prints the sign URL to stderr (opening a browser on\na TTY unless --no-open), waits for the passkey signature, and resends the save\nonce with the claimed handle held in memory only. You can also get a handle at\nhttps://dash.sibylline.group/gates/approve and rerun with ERIS_GATES_APPROVAL=<handle> eris doctrine\nsettings set <key> <value> (defaults to 5 minutes unless approval_ttl_seconds is\nset, covers one save, and is never printed). Setting a key to the value it holds\nsaves nothing. A save changes the org's bundle_sha: run 'eris doctrine pull'\nbefore the next 'eris doctrine push'.\n\nFlags:\n  --no-wait   On 'set', do not open or wait for a passkey approval request on a widening refusal\n  --no-open   On 'set', print the passkey approval link without opening a browser\n\nShow prints '<key>\\t<value>' per key; JSON: { org, bundle_sha, settings }.\nSet prints '<orgId>\\t<bundle_sha>\\t<version|unchanged>', then on stderr\n'INFO changed: <key>' and, for a loosening, 'INFO widened (<auth_mode>): ...';\nJSON: { org, bundle_sha, version, saved_at, pushed, widened, reasons, auth_mode, changed, settings }.\nRefusals: doctrine-push-refused (not an org admin's bearer), doctrine-push-needs-approval,\nmandate-request-timeout (exit 124), doctrine-push-stale (the settings moved since they were\nread), doctrine-push-invalid, gate-secret-detected (the key or value holds a secret, exit 2).\n";
export declare const HISTORY_USAGE = "Usage: eris doctrine history [--output json]\n\nList every stored version of the org's policy (GET /v1/gates/policy/history),\noldest first: '<version>\\t<saved_at>\\t<auth_mode>\\t<widened|->\\t<bundle_sha>'. auth_mode says\nwho saved it (cli, portal_admin, mandate_passkey or seed). JSON: { org, versions: [{ version,\nbundle_sha, saved_at, widened, reasons, auth_mode, settings }] }.\n";
/** `settings` with `key` set to the text `value`, decoded through the contract's Schema: the new settings, or the usage failure. */
export declare function applySetting(settings: GatesSettings, key: string, value: string): Outcome<GatesSettings>;
/** What a `set` did. */
export interface SettingsSet {
    readonly org: string;
    readonly bundle_sha: string;
    readonly version: number | null;
    readonly saved_at: string | null;
    readonly pushed: boolean;
    readonly widened: boolean | null;
    readonly reasons: readonly string[];
    readonly auth_mode: string | null;
    readonly changed: readonly string[];
    readonly settings: GatesSettings;
}
/** Set `key` on the org this directory acts as: the save's outcome, or the failure. */
export declare function setSetting(ctx: VerbContext, deps: PullDeps, key: string, value: string): Promise<DoctrinePushOutcome<SettingsSet>>;
/** `eris doctrine settings`. */
export declare function runSettings(args: string[], ctx: VerbContext, deps?: PullDeps): Promise<number>;
/** `eris doctrine history`. */
export declare function runHistory(args: string[], ctx: VerbContext, deps?: PullDeps): Promise<number>;
