/**
 * settings.ts — `eris settings notifications`, loaded only when `eris settings` dispatches.
 *
 * Reads the signed-in member's channel preferences (GET /v1/doorbell/preferences), or changes the
 * channels named by flags (PUT, the named channels and no other) and prints the preferences as
 * stored. The server acts for the member the Bearer verifies; this verb names no member.
 *
 * Invariants:
 *   - A channel flag takes `on` or `off` and nothing else; a bad value, or a repeated flag, is
 *     refused before any request.
 *   - A PUT body holds exactly the channels the command line named. No flag means GET.
 *   - The Bearer goes only to the URL `eris login` wrote, https or loopback (`bearerOriginProblem`);
 *     no redirect is followed.
 *   - A reply is read only through `DoorbellPreferences`; a refusal through `DoorbellProblem`.
 *     Nothing else reaches stdout. A failure is a slugged block on stderr and exit 1.
 *   - Server text is shown only after control characters are stripped.
 */
import { type VerbContext } from "../../src/cli/gateway";
export declare const SETTINGS_USAGE = "Usage: eris settings <command>\n\nCommands:\n  notifications  Show which channels notify you (push, Slack, email), or turn one on or off\n\n--output json prints each command's JSON form.\n\nRun 'eris settings <command> --help' for its flags.\n";
export declare const NOTIFICATIONS_USAGE = "Usage: eris settings notifications [--push on|off] [--slack on|off] [--email on|off]\n\nWith no flag, show your channels: whether push, Slack and email are on, how many\nof your devices take Web Push, and whether push is configured here. With one or\nmore flags, change those channels and no others, then show the result.\n\n--output json prints {push, slack, email, devices, push_configured}.\n\n  --push on|off   browser and app Web Push notifications\n  --slack on|off  Slack notifications\n  --email on|off  email notifications\n\nDevices are added from the dash: https://dash.sibylline.group/settings\nSign in first with 'eris login'. A service token cannot read or change these.\n";
export interface SettingsDeps {
    home?: string;
    fetch?: typeof fetch;
    cwd?: string;
}
/** `eris settings ...`: the group's usage, or its one verb. */
export declare function runSettings(args: string[], ctx: VerbContext, deps?: SettingsDeps): Promise<number>;
