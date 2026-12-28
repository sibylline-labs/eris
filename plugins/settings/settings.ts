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

import { homedir } from "node:os";
import * as Result from "effect/Result";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { bearerOriginProblem, CliExit, exitForSlug, groupArgs, httpAnswer, jsonOf, readArgs, renderFailureBlock, resolveOrgBearer, type OrgSlug, type VerbContext } from "../../src/cli/gateway";
import { type Channel, CHANNELS, DoorbellPreferences, DoorbellProblem, PREFERENCES_PATH } from "./contract";
import plugin from "./index";

const REQUEST_TIMEOUT_MS = 30_000;
const REPLY_MAX_BYTES = 1024 * 1024;
const SETTINGS_URL = "https://dash.sibylline.group/settings";

export const SETTINGS_USAGE = `Usage: eris settings <command>

Commands:
  notifications  Show which channels notify you (push, Slack, email), or turn one on or off

--output json prints each command's JSON form.

Run 'eris settings <command> --help' for its flags.
`;

export const NOTIFICATIONS_USAGE = `Usage: eris settings notifications [--push on|off] [--slack on|off] [--email on|off]

With no flag, show your channels: whether push, Slack and email are on, how many
of your devices take Web Push, and whether push is configured here. With one or
more flags, change those channels and no others, then show the result.

--output json prints {push, slack, email, devices, push_configured}.

  --push on|off   browser and app Web Push notifications
  --slack on|off  Slack notifications
  --email on|off  email notifications

Devices are added from the dash: ${SETTINGS_URL}
Sign in first with 'eris login'. A service token cannot read or change these.
`;

export interface SettingsDeps {
  home?: string;
  fetch?: typeof fetch;
  cwd?: string;
}

/** The `docs/ERRORS.md` slugs this verb raises (`tests/errors-doc.test.ts`), beside the resolver's own. */
type SettingsSlug = "settings-unknown-verb" | "settings-flag-invalid" | "settings-unreachable" | "settings-refused" | "settings-bad-response";
type Slug = SettingsSlug | OrgSlug | "login-url-refused" | "yak-config-permissive" | "yak-config-malformed" | "eris-login-required" | "yak-url-unresolved";

function fail(ctx: VerbContext, slug: Slug, what: string, fix: string): never {
  ctx.stderr.write(renderFailureBlock({ slug, what, fix }, ctx.erisDir));
  throw new CliExit(exitForSlug(slug));
}

/** Drop control characters, so text a server sent cannot drive the terminal. */
const printable = (text: string): string => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");

/** `eris settings ...`: the group's usage, or its one verb. */
export async function runSettings(args: string[], ctx: VerbContext, deps: SettingsDeps = {}): Promise<number> {
  const g = groupArgs(plugin.rows, "settings", args);
  if ((g.kind === "bare" || g.kind === "help") && ctx.format === "json") {
    ctx.stderr.write(renderFailureBlock({ slug: "output-json-unsupported", what: "eris settings has no JSON rendering", fix: "use: eris --output json settings notifications" }, ctx.erisDir));
    throw new CliExit(1);
  }
  if (g.kind === "bare" || g.kind === "help") {
    ctx.stdout.write(SETTINGS_USAGE);
    return 0;
  }
  if (g.kind === "unknown") fail(ctx, "settings-unknown-verb", `unknown settings command '${printable(g.sub)}'`, "use: notifications\nrun 'eris settings --help' for the command list");
  return runNotifications(g.rest, ctx, deps);
}

/** The patch the flags name: `on` is true, `off` is false, anything else a failure. */
function patchOf(ctx: VerbContext, flags: Readonly<Record<string, string | boolean | readonly string[] | undefined>>): Partial<Record<Channel, boolean>> {
  const patch: Partial<Record<Channel, boolean>> = {};
  for (const channel of CHANNELS) {
    const value = flags[`--${channel}`];
    if (value === undefined) continue;
    if (value !== "on" && value !== "off") fail(ctx, "settings-flag-invalid", `--${channel} takes on or off`, `use: eris settings notifications --${channel} on|off`);
    patch[channel] = value === "on";
  }
  return patch;
}

async function runNotifications(args: string[], ctx: VerbContext, deps: SettingsDeps): Promise<number> {
  const a = readArgs(plugin.rows, "settings notifications", args, ctx, { help: NOTIFICATIONS_USAGE });
  if (a === null) return 0;
  const patch = patchOf(ctx, a.flags);
  const changing = Object.keys(patch).length > 0;

  const home = deps.home ?? ctx.env.HOME ?? homedir();
  const bearer = await resolveOrgBearer({ home, env: ctx.env, cwd: deps.cwd ?? process.cwd() });
  if ("reason" in bearer) fail(ctx, bearer.slug, bearer.reason, bearer.fix);
  const base = bearer.value.url.replace(/\/+$/, "");
  const originProblem = bearerOriginProblem(base, "the gateway URL");
  if (originProblem !== null) fail(ctx, "login-url-refused", originProblem, "set ERIS_YAKS_URL to the gateway's https URL (http only for localhost, 127.0.0.1 or [::1]), or run 'eris login' again");

  const url = `${base}${PREFERENCES_PATH}`;
  const headers = { accept: "application/json, application/problem+json", authorization: `Bearer ${bearer.value.token}` };
  const sent = await httpAnswer({
    ...(changing ? { method: "PUT", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(patch) } : { method: "GET", headers }),
    url,
    timeoutMs: REQUEST_TIMEOUT_MS,
    maxBytes: REPLY_MAX_BYTES,
    fetch: deps.fetch,
  });
  if (sent.kind !== "answer") {
    const why = sent.kind === "timeout" ? `no answer within ${REQUEST_TIMEOUT_MS / 1000}s` : printable(sent.message);
    fail(ctx, "settings-unreachable", `cannot reach ${url}: ${why}`, "check the url and your connection, then run the command again");
  }
  const body = jsonOf(sent.text);
  const ok = sent.status >= 200 && sent.status <= 299;
  const prefs = ok ? HeraSchema.decodeResult(DoorbellPreferences, body) : null;
  if (prefs !== null && Result.isSuccess(prefs)) {
    render(ctx, prefs.success);
    return 0;
  }
  const problem = ok ? null : HeraSchema.decodeResult(DoorbellProblem, body);
  if (problem !== null && Result.isSuccess(problem)) refuse(ctx, problem.success, changing);
  fail(ctx, "settings-bad-response", `${url} answered HTTP ${sent.status} with a body that is not your notification preferences`, "check the url points at the gateway eris login wrote");
}

function refuse(ctx: VerbContext, problem: DoorbellProblem, changing: boolean): never {
  const subject = changing ? "the notification change" : "the notification settings";
  const code = problem.code === undefined ? "" : `, ${printable(problem.code)}`;
  const detail = problem.detail === undefined ? "" : `: ${printable(problem.detail)}`;
  const what = `the endpoint refused ${subject}${detail} (HTTP ${problem.status}${code})`;
  const fix =
    problem.status === 401
      ? "run 'eris login' to sign this machine in again"
      : problem.status === 403
        ? "sign in as a member with 'eris login'; a service token cannot read or change a member's notifications"
        : problem.status === 400
          ? "pass --push, --slack or --email with on or off"
          : `check ${subject}, then run the command again`;
  fail(ctx, "settings-refused", what, fix);
}

const word = (on: boolean): string => (on ? "on" : "off");

function render(ctx: VerbContext, p: DoorbellPreferences): void {
  if (ctx.format === "json") {
    ctx.stdout.write(`${JSON.stringify(p)}\n`);
    return;
  }
  const push = !p.push_configured ? `${word(p.push)} (not available here yet)` : `${word(p.push)} (${p.devices === 1 ? "1 device" : `${p.devices} devices`})`;
  ctx.stdout.write(`push   ${push}\nslack  ${word(p.slack)}\nemail  ${word(p.email)}\n`);
  if (p.push_configured && p.devices === 0) ctx.stdout.write(`\nNo device takes push yet: open ${SETTINGS_URL} in a browser to add this one.\n`);
}
