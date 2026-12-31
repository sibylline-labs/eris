/**
 * host.ts — another machine's Rex server as the place a loop runs: `--host`'s value, the check that the
 * host answers, one command run there with its output read back, and one eris verb run there with its
 * refusal kept as this verb's own (docs/LOOP.md#hosts).
 *
 * A command runs in a session of its own on the host, through the user's login shell, so it finds the
 * programs a terminal there would. The terminal is also the way back: the wrapper prints the exit
 * status, stdout and stderr on one marked line, base64, which no wrapping or control character can
 * alter.
 *
 * Invariants:
 *  - a label is looked up in `rex hosts list` before it reaches `-S`: `-S` reads a label it does not know
 *    as a network address and dials it;
 *  - `local`, `demeter` and `auto` are reserved, so a Rex host with such a label is never reached by it;
 *    `demeter` is a cloud run (cloud.ts) and `auto` a choice among hosts (place.ts), which no function below
 *    serves;
 *  - no credential goes to the host: its own `eris login` and environment serve what runs there;
 *  - a command is sent once. When its result is lost, its session is left open and the caller is told how
 *    to look at it, since what it did is unknown;
 *  - a host's refusal keeps its slug and exit code, and its WARN lines are relayed.
 */

import { randomBytes } from "node:crypto";
import * as Schema from "effect/Schema";
import { childDetail, childEnv, type Run, runChild, which } from "./deps";
import { block, type LoopBlock, stop, usage } from "./failure";
import { CreatedSession, decodeOr, parseJson, REX_MIN_VERSION, versionIn, versionOk } from "./rex";

/** Where a loop runs when `--host` is absent: this machine. */
export const HOST_LOCAL = "local";
/** A Demeter cloud run (cloud.ts): not a Rex host. */
export const HOST_DEMETER = "demeter";
/** The least loaded machine with room (place.ts): not a Rex host. */
export const HOST_AUTO = "auto";
/** Every machine, for a verb that takes more than one. */
export const HOST_ALL = "all";
/** `rex hosts` tries every endpoint within its own `--timeout` (10 s), so this bounds a stuck CLI. */
const HOSTS_TIMEOUT_MS = 15_000;

/** A Rex host that answered and can run a loop. */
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

/** `--host`'s Rex host label, `HOST_DEMETER` for a cloud run, `HOST_AUTO` for the least loaded machine, or null for this one. */
export function normaliseHost(raw: string | undefined): string | null {
  const label = (raw ?? HOST_LOCAL).trim();
  if (label === "" || label.length > 128 || /[\r\n]/.test(label)) usage(`--host ${JSON.stringify(raw)} must be 'local' or the label of a Rex host ('rex hosts list'), 'demeter' or 'auto'`);
  const word = label.toLowerCase();
  if (word === HOST_DEMETER || word === HOST_AUTO) return word;
  return word === HOST_LOCAL ? null : label;
}

/** The host cannot be used (exit 3): nothing was sent to it. */
export const unusable = (what: string, fix: string): never => stop(block("loop-host-unusable", what, fix, 3));

/** `rex <words> --json`'s reply, or a refusal that `who` cannot be used. */
async function ask<S extends Schema.Top>(run: Run, bin: string, who: string, schema: S, words: readonly string[]): Promise<S["Type"]> {
  const r = await runChild(run, [bin, "--autostart=false", ...words, "--json"], { timeoutMs: HOSTS_TIMEOUT_MS });
  const value = r.kind === "exited" && r.code === 0 ? decodeOr(schema, parseJson(r.stdout)) : null;
  if (value !== null) return value;
  const what = `rex ${words.join(" ")}`;
  const why = r.kind === "failed" ? r.why : r.code !== 0 ? `failed (rc=${r.code}): ${childDetail(r).split("\n")[0] ?? ""}` : "printed no JSON this build can read";
  return unusable(`${who}: ${what} ${why}`, `Run '${what}' by hand, fix what it names, then re-run.`);
}

/** The labels of the Rex hosts this machine lists, and the CLI that listed them. */
export async function listHosts(run: Run, who: string): Promise<{ readonly bin: string; readonly labels: ReadonlyArray<string> }> {
  const bin = which("rex", childEnv(run.env, run.scrub));
  if (bin === null) return unusable(`${who} needs the rex CLI, and rex is not on PATH`, `Install Rex ${REX_MIN_VERSION} or later, then re-run.`);
  return { bin, labels: (await ask(run, bin, who, HostList, ["hosts", "list"])).hosts.map((h) => h.host.label) };
}

/** The listed Rex host `label` names, reachable and new enough, or a refusal in which `who` names it. */
export async function resolveHost(run: Run, label: string, who = `--host ${label}`): Promise<RemoteHost> {
  const { bin, labels } = await listHosts(run, who);
  const named = labels.find((l) => l === label) ?? labels.find((l) => l.toLowerCase() === label.toLowerCase());
  if (named === undefined) {
    return stop(
      block(
        "loop-host-unknown",
        `${who} is not one of your Rex hosts (${labels.length === 0 ? "none are listed" : labels.join(", ")})`,
        "Pass a label 'rex hosts list' prints, or add the host with 'rex hosts add <label> <endpoint>'.",
        2,
      ),
    );
  }
  return readyHost(run, bin, named, who);
}

/** The listed host `named`, reachable within `reachS` seconds and new enough, or a refusal in which `who` names it. */
export async function readyHost(run: Run, bin: string, named: string, who: string, reachS?: number): Promise<RemoteHost> {
  const check = (await ask(run, bin, who, HostChecks, ["hosts", "check", named, ...(reachS === undefined ? [] : [`--timeout=${reachS}s`])])).hosts.find((h) => h.label === named);
  if (check?.status !== "reachable") {
    return unusable(
      `${who} cannot be reached: ${check?.status ?? "no answer"}${check?.detail !== undefined ? ` (${check.detail})` : ""}`,
      `Wake the machine or start its Rex server, see 'rex hosts check ${named}', then re-run.`,
    );
  }
  // A reachable host carries a detail only when its address now answers as another machine.
  if (check.detail !== undefined && check.detail !== "") {
    return unusable(`${who} may not be the machine you added: ${check.detail}`, `Confirm the machine, then update the host with 'rex hosts edit ${named}'.`);
  }
  const version = versionIn((await ask(run, bin, who, Whoami, ["-S", named, "whoami"])).rex_version);
  if (version === null || !versionOk(version)) return unusable(`${who} runs Rex ${version ?? "of no known version"}; loops need ${REX_MIN_VERSION} or later`, `Update Rex on ${named}, then re-run.`);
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
  const label = `eris-run-${nonce}`;
  const options = { exit: { on_completion: false }, command: ["/bin/sh", "-c", CAPTURE, "sh", marker, ...argv] };
  const payload = JSON.stringify({ label, idempotency_key: label, initial_windows: [{ window_label: label, layout: { block: { flavor: "com.superlogical.terminal.shell", options } } }] });
  const sent = await runChild(run, [host.bin, "-S", host.label, "--autostart=false", "api", "call", "session.create", "-"], { timeoutMs: HOSTS_TIMEOUT_MS, input: payload });
  const created = sent.kind === "exited" && sent.code === 0 ? decodeOr(CreatedSession, parseJson(sent.stdout)) : null;
  const session = created?.session_id;
  const blockId = created?.initial_windows?.[0]?.block_ids?.[0];
  if (session === undefined || typeof blockId !== "string") {
    // The connection may have dropped after the host took the command, so this is a lost result too.
    const said = sent.kind === "failed" ? sent.why : (childDetail(sent).split("\n")[0] ?? "");
    return lost(`${host.label} did not say it started the command${said === "" ? "" : ` (${said})`}`, `rex -S ${host.label} session ls`);
  }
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

/** `<dir> <command...>`: run the command in `dir` (the home directory when blank), or say which of the two is missing. */
const ENTER = `[ -z "$1" ] || cd "$1" 2>/dev/null || exit 96
shift
command -v eris >/dev/null 2>&1 || exit 95
exec "$@"`;
const NO_DIR = 96;
const NO_ERIS = 95;

/** One eris verb to run on a host. */
export interface HostVerb {
  /** What the verb is, in a refusal: `the stop`. */
  readonly what: string;
  readonly argv: readonly string[];
  /** The directory it runs in, which picks the org it acts as; null for the host's home. */
  readonly cwd: string | null;
  readonly timeoutS: number;
  /** What may have happened when no result comes back. */
  readonly unknown: string;
}

/** What the verb printed, or the host's refusal; `noEris` when there is no eris to refuse. */
export type HostReply = { readonly ok: true; readonly stdout: string } | { readonly ok: false; readonly failure: LoopBlock; readonly noEris: boolean };

/** The host's failure as this verb's own: the slug and fix its block names, else its last words. */
function refusalOf(host: string, v: HostVerb, r: HostRun): LoopBlock {
  if (r.code === NO_ERIS) return block("loop-host-unusable", `${host} has no eris on its login shell's PATH`, `Install eris on ${host} and run 'eris login' there, then re-run.`, 3);
  if (r.code === NO_DIR) return block("loop-host-unusable", `${host} no longer has ${v.cwd ?? ""}, the checkout the loop was launched in`, `Restore the checkout on ${host}, or run the verb there.`, 3);
  const exit = r.code === 2 || r.code === 3 ? r.code : 1;
  const m = /^ERROR ([\s\S]*?)\nslug: ([a-z0-9-]+)\n((?:fix: .*\n)*)/m.exec(r.stderr);
  // A flag or verb its parser does not know is refused before anything runs there.
  const unread = m === null ? /^ERROR Unknown (?:flag '(--[a-z-]+)'|loop command: ([a-z-]+))/m.exec(r.stderr) : null;
  if (unread !== null) return block("loop-host-unusable", `eris on ${host} is too old for ${v.what}: it does not know ${unread[1] ?? `'eris loop ${unread[2]!}'`}`, `Run 'eris update' on ${host}, then re-run.`, 3);
  if (m === null) {
    const said = (r.stderr.trim() || r.stdout.trim()).slice(-2000);
    return block("loop-launch-failed", `${v.what} on ${host} failed (rc=${r.code})${said === "" ? "" : `: ${said}`}`, `Run 'eris doctor' on ${host}, fix what it names, then re-run.`, exit);
  }
  const fix = m[3]!.split("\n").flatMap((l) => (l.startsWith("fix: ") ? [l.slice("fix: ".length)] : [])).join("\n");
  return { slug: m[2]!, what: `on ${host}: ${m[1]!}`, fix: fix === "" ? `Fix it on ${host}, then re-run.` : `On ${host}: ${fix}`, docs: `docs/ERRORS.md#${m[2]!}`, exit };
}

/** The verb's result never came back: `loop-launch-failed`, saying what may have happened and where to look. */
export const lostVerb = (host: RemoteHost, v: Pick<HostVerb, "unknown">, why: string, look: string): never =>
  stop(block("loop-launch-failed", `${why}: ${v.unknown}`, `Look before you run it again: '${look}', then 'eris loop status' on ${host.label}.`, 1));

/** Run one eris verb on the host, once, relaying its WARN lines. */
export async function erisOnHost(run: Run, host: RemoteHost, v: HostVerb): Promise<HostReply> {
  const r = await runOnHost(run, host, ["/bin/sh", "-c", ENTER, "sh", v.cwd ?? "", ...v.argv], v.timeoutS, (why, look) => lostVerb(host, v, why, look));
  for (const line of r.stderr.split("\n")) if (line.startsWith("WARN ")) run.warn(`${host.label}: ${line.slice("WARN ".length)}`);
  return r.code === 0 ? { ok: true, stdout: r.stdout } : { ok: false, failure: refusalOf(host.label, v, r), noEris: r.code === NO_ERIS };
}
