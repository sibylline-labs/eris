/**
 * host.ts — another machine's Rex server as the place a loop runs: `--host`'s value, the check that the
 * host can take a launch, and one command run there with its output read back (docs/LOOP.md#hosts).
 *
 * A command runs in a session of its own on the host, through the user's login shell, so it finds the
 * programs a terminal there would. The terminal is also the way back: the wrapper prints the exit
 * status, stdout and stderr on one marked line, base64, which no wrapping or control character can
 * alter.
 *
 * Invariants:
 *  - a label is looked up in `rex hosts list` before it reaches `-S`: `-S` reads a label it does not know
 *    as a network address and dials it;
 *  - `local` and `demeter` are reserved, so a Rex host with either label is never reached by it;
 *  - no credential goes to the host: its own `eris login` and environment serve what runs there;
 *  - a command is sent once. When its result is lost, its session is left open and the caller is told how
 *    to look at it, since what it did is unknown.
 */

import { randomBytes } from "node:crypto";
import * as Schema from "effect/Schema";
import { childDetail, childEnv, type Run, runChild, which } from "./deps";
import { block, launchFailed, stop, usage } from "./failure";
import { CreatedSession, decodeOr, parseJson, REX_MIN_VERSION, rexCall, versionIn, versionOk } from "./rex";

/** Where a loop runs when `--host` is absent: this machine. */
export const HOST_LOCAL = "local";
/** Reserved for cloud runs; this build has no backend for it. */
const HOST_DEMETER = "demeter";
/** `rex hosts` tries every endpoint within its own `--timeout` (10 s), so this bounds a stuck CLI. */
const HOSTS_TIMEOUT_MS = 15_000;

/** A Rex host that answered and can take a launch. */
export interface RemoteHost {
  readonly bin: string;
  /** The label as the host list spells it: what `-S` and the pointer record name. */
  readonly label: string;
}

/** What a command on the host said. */
export interface HostRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

const HostList = Schema.Struct({ hosts: Schema.Array(Schema.Struct({ host: Schema.Struct({ label: Schema.String }) })) });
const HostChecks = Schema.Struct({
  hosts: Schema.Array(Schema.Struct({ label: Schema.String, status: Schema.String, detail: Schema.optionalKey(Schema.String) })),
});
const Whoami = Schema.Struct({ rex_version: Schema.String });

/** `--host`'s Rex host label, or null for this machine. */
export function normaliseHost(raw: string | undefined): string | null {
  const label = (raw ?? HOST_LOCAL).trim();
  if (label === "" || label.length > 128 || /[\r\n]/.test(label)) usage(`--host ${JSON.stringify(raw)} must be 'local' or the label of a Rex host ('rex hosts list')`);
  const word = label.toLowerCase();
  if (word === HOST_DEMETER) usage("--host demeter: this build cannot run a loop on Demeter", "Launch with --host local or a Rex host's label, or start a cloud run with 'eris demeter run'.");
  return word === HOST_LOCAL ? null : label;
}

/** The host cannot take a launch (exit 3): nothing was claimed. */
export const unusable = (what: string, fix: string): never => stop(block("loop-host-unusable", what, fix, 3));

/** The listed Rex host `label` names, reachable and new enough, or a refusal. */
export async function resolveHost(run: Run, label: string): Promise<RemoteHost> {
  const bin = which("rex", childEnv(run.env, run.scrub));
  if (bin === null) return unusable(`--host ${label} needs the rex CLI, and rex is not on PATH`, `Install Rex ${REX_MIN_VERSION} or later, or launch with --host local.`);
  const ask = async <S extends Schema.Top>(what: string, schema: S, args: readonly string[]): Promise<S["Type"]> => {
    const r = await runChild(run, [bin, ...args], { timeoutMs: HOSTS_TIMEOUT_MS });
    const value = r.kind === "exited" && r.code === 0 ? decodeOr(schema, parseJson(r.stdout)) : null;
    if (value !== null) return value;
    const why = r.kind === "failed" ? r.why : r.code !== 0 ? `failed (rc=${r.code}): ${childDetail(r).split("\n")[0] ?? ""}` : "printed no JSON this build can read";
    return unusable(`--host ${label}: ${what} ${why}`, `Run '${what}' by hand, fix what it names, then re-run.`);
  };
  const known = (await ask("rex hosts list", HostList, ["hosts", "list", "--json", "--autostart=false"])).hosts.map((h) => h.host.label);
  const named = known.find((l) => l === label) ?? known.find((l) => l.toLowerCase() === label.toLowerCase());
  if (named === undefined) {
    return stop(
      block(
        "loop-host-unknown",
        `--host ${JSON.stringify(label)} is not one of your Rex hosts (${known.length === 0 ? "none are listed" : known.join(", ")})`,
        "Pass a label 'rex hosts list' prints, or add the host with 'rex hosts add <label> <endpoint>'.",
        2,
      ),
    );
  }
  const check = (await ask(`rex hosts check ${named}`, HostChecks, ["hosts", "check", named, "--json", "--autostart=false"])).hosts.find((h) => h.label === named);
  if (check?.status !== "reachable") {
    return unusable(
      `--host ${named} cannot be reached: ${check?.status ?? "no answer"}${check?.detail !== undefined ? ` (${check.detail})` : ""}`,
      `Wake the machine or start its Rex server, see 'rex hosts check ${named}', then re-run.`,
    );
  }
  // A reachable host carries a detail only when its address now answers as another machine.
  if (check.detail !== undefined && check.detail !== "") {
    return unusable(`--host ${named} may not be the machine you added: ${check.detail}`, `Confirm the machine, then update the host with 'rex hosts edit ${named}'.`);
  }
  const who = await ask(`rex -S ${named} whoami`, Whoami, ["-S", named, "--autostart=false", "whoami", "--json"]);
  const version = versionIn(who.rex_version);
  if (version === null || !versionOk(version)) return unusable(`--host ${named} runs Rex ${who.rex_version}; loops need ${REX_MIN_VERSION} or later`, `Update Rex on ${named}, then re-run.`);
  return { bin, label: named };
}

/** Run `"$@"` and print `<marker> <status> o<stdout> e<stderr> .`, both base64, on one line. */
const CAPTURE = `t=$(mktemp -d) || exit 1
m=$1; shift
"$@" >"$t/o" 2>"$t/e" </dev/null; r=$?
printf '\\n%s %s o%s e%s .\\n' "$m" "$r" "$(base64 <"$t/o" | tr -d '\\n')" "$(base64 <"$t/e" | tr -d '\\n')"
rm -rf "$t"`;

const text = (b64: string): string => Buffer.from(b64, "base64").toString("utf8");

/**
 * Run `argv` on the host to completion within `timeoutS` and read back what it said. `lost` words the
 * refusal when no result came back, from why and the command that shows the terminal.
 */
export async function runOnHost(run: Run, host: RemoteHost, argv: readonly string[], timeoutS: number, lost: (why: string, look: string) => never): Promise<HostRun> {
  const nonce = randomBytes(8).toString("hex");
  const marker = `eris-host-${nonce}`;
  const label = `eris-launch-${nonce}`;
  const options = { exit: { on_completion: false }, command: ["/bin/sh", "-c", CAPTURE, "sh", marker, ...argv] };
  const payload = JSON.stringify({ label, idempotency_key: label, initial_windows: [{ window_label: label, layout: { block: { flavor: "com.superlogical.terminal.shell", options } } }] });
  const created = decodeOr(CreatedSession, parseJson(await rexCall(run, host.bin, host.label, ["api", "call", "session.create", "-"], "api call session.create", payload)));
  const session = created?.session_id;
  const blockId = created?.initial_windows?.[0]?.block_ids?.[0];
  if (session === undefined || typeof blockId !== "string") return launchFailed(`rex session.create on ${host.label} named no session or block`);
  const on = [host.bin, "-S", host.label, "--autostart=false"];
  const at = ["-s", session, "-b", blockId];
  // The wait's own status is the terminal's; what decides is the marked line, read whatever the wait said.
  const waited = await runChild(run, [...on, "wait", blockId, "-s", session, "--for", `${timeoutS}s`], { timeoutMs: (timeoutS + 15) * 1000 });
  const screen = await runChild(run, [...on, "capture", ...at, "--unwrap"], { timeoutMs: HOSTS_TIMEOUT_MS });
  const m = screen.kind === "exited" ? new RegExp(`${marker} (\\d+) o([A-Za-z0-9+/=]*) e([A-Za-z0-9+/=]*) \\.`).exec(screen.stdout) : null;
  if (m === null) {
    const said = waited.kind === "failed" ? waited.why : childDetail(waited).split("\n")[0] ?? "";
    return lost(`${host.label} did not report back${said === "" ? "" : ` (${said})`}`, `rex -S ${host.label} capture -s ${session} -b ${blockId}`);
  }
  const ended = await runChild(run, [...on, "kill", session], { timeoutMs: HOSTS_TIMEOUT_MS });
  if (ended.kind === "failed" || ended.code !== 0) run.warn(`eris loop: the finished session ${label} is still open on ${host.label}; end it with 'rex -S ${host.label} kill ${label}'`);
  return { code: Number(m[1]), stdout: text(m[2]!), stderr: text(m[3]!) };
}
