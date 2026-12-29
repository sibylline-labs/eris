/**
 * route.ts — tending a loop that runs on another host (docs/LOOP.md#loops-on-another-host): which refs
 * name one, `status`, `open`, `resume` and `stop` run there by that host's own eris, and
 * `reap --host <label|all>`. A pointer to a cloud run goes to cloud-verbs.ts instead.
 *
 * Invariants:
 *  - a verb asks `remoteLoop` before it looks for a session here, so a ref for a loop on a host never
 *    reaches this machine's stop, resume or claim ledger;
 *  - a Rex host's eris does the whole verb: nothing here writes tracker state or a claim;
 *  - the host is sent the session id the pointer holds, never the ref, so it cannot pick another session;
 *  - a verb runs in the checkout the loop was launched in, which picks the org it acts as;
 *  - a host that cannot be reached, or whose result is lost, changes no pointer. A pointer goes only when
 *    the host stopped the session, or says it is stopped or that it has no such session.
 */

import * as Schema from "effect/Schema";
import { resolveOrgSelectionSync } from "../../src/cli/plugin";
import { RexCoords } from "./claims";
import { sessionAmbiguous } from "./claude";
import { cloudOpen, cloudResume, cloudStatus, cloudStop, reapCloud } from "./cloud-verbs";
import type { Run } from "./deps";
import { block, launchFailed, LoopFailure, stop, usage } from "./failure";
import { erisOnHost, HOST_ALL, HOST_AUTO, HOST_DEMETER, type HostReply, type HostVerb, listHosts, normaliseHost, type RemoteHost, resolveHost, runOnHost } from "./host";
import { normaliseResumePrompt } from "./names";
import type { Opened } from "./open";
import { dropPointer, listPointers, type LoopPointer, matchPointers, writePointer } from "./pointers";
import { reapLoops, type ReapMode } from "./reap";
import type { ResumeInput } from "./resume";
import { decodeOr, parseJson, thisMachinesApp } from "./rex";
import { isWorking, matchSessions, sessionIdOf, sessionStateOf } from "./sessions";

/** A loop on another host, and the finished sessions here that the same ref names. */
export interface RemoteLoop {
  readonly pointer: LoopPointer;
  readonly alsoHere: ReadonlyArray<string>;
}

/**
 * The loop on another host that `ref` names, or null when the ref is this machine's to resolve. A ref that
 * names one here too is ambiguous; a verb that only `reads` goes to the host unless the one here is working.
 */
export async function remoteLoop(run: Run, ref: string | undefined, reads: boolean): Promise<RemoteLoop | null> {
  const clean = ref?.trim() ?? "";
  const named = matchPointers(run.home, clean);
  if (named.length === 0) return null;
  const here = await matchSessions(run, clean);
  // A host can be this very machine under a label: its session is then the one here.
  const away = named.filter((p) => !here.some((s) => sessionIdOf(s) === p.session_id));
  if (away.length === 0) return null;
  const rivals = reads ? here.filter(isWorking) : here;
  if (away.length + rivals.length > 1) sessionAmbiguous(clean, [...rivals.map(sessionIdOf), ...away.map((p) => `${p.session_id} on ${p.host}`)]);
  return { pointer: away[0]!, alsoHere: here.map((s) => `${sessionIdOf(s)} ${sessionStateOf(s)}`) };
}

const Lines = Schema.Struct({ lines: Schema.Array(Schema.String) });
const OpenReply = Schema.Struct({ session: Schema.String, name: Schema.String, rex: RexCoords });

/** The host, or its refusal with what that means for a verb nobody has sent yet. */
async function reach(run: Run, label: string, who: string): Promise<RemoteHost> {
  try {
    return await resolveHost(run, label, who);
  } catch (e) {
    if (e instanceof LoopFailure) throw new LoopFailure({ ...e.failure, what: `${e.failure.what}. Nothing was changed, and whether anything still runs there is unknown` });
    throw e;
  }
}

/** Run `eris loop <words>` for the pointer's session, in its checkout on its host. */
async function onHost(run: Run, p: LoopPointer, verb: string, flags: ReadonlyArray<string>, timeoutS: number, unknown: string): Promise<{ readonly host: RemoteHost; readonly stdout: string }> {
  const host = await reach(run, p.host, `${p.host}, where the loop on ${p.issue} runs,`);
  const reply = await erisOnHost(run, host, { what: `the ${verb}`, argv: ["eris", "loop", verb, p.session_id, ...flags], cwd: p.cwd, timeoutS, unknown });
  if (reply.ok) return { host, stdout: reply.stdout };
  if (reply.failure.slug !== "loop-session-not-found") return stop(reply.failure);
  return stop({ ...reply.failure, fix: `The session is gone from ${p.host}. 'eris loop reap --host ${p.host}' forgets it here.` });
}

/** The lines of a `{lines}` reply; one that cannot be read leaves the outcome `unknown`. */
const linesOf = (host: string, stdout: string, unknown: string): ReadonlyArray<string> =>
  decodeOr(Lines, parseJson(stdout))?.lines ?? launchFailed(`${host} printed no reply this build can read: ${unknown}`);

/** The host's status text, with a `host:` line after its first. */
export async function remoteStatus(run: Run, { pointer: p, alsoHere }: RemoteLoop): Promise<string> {
  if (p.host === HOST_DEMETER) return cloudStatus(run, p, alsoHere);
  const { host, stdout } = await onHost(run, p, "status", [], 60, "nothing was changed");
  const [first = "", ...rest] = stdout.split("\n");
  return [first, `host: ${host.label}`, ...(alsoHere.length > 0 ? [`also here: ${alsoHere.join(", ")}`] : []), ...rest].join("\n");
}

/** Open the loop's window on its host in this machine's Rex app, or the one labelled `app`. */
export async function remoteOpen(run: Run, { pointer: p }: RemoteLoop, app: string | undefined): Promise<Opened> {
  if (p.host === HOST_DEMETER) return cloudOpen(run, p, app);
  const here = app ?? (await thisMachinesApp(run));
  if (here === null) run.warn(`eris loop: could not tell which Rex app is this machine's, so ${p.host} uses the only one attached to it; name one with --app ('rex -S ${p.host} client ls')`);
  const { host, stdout } = await onHost(run, p, "open", [...(here === null ? [] : [`--app=${here}`]), "--output=json"], 90, "a window may have been opened there");
  const reply = decodeOr(OpenReply, parseJson(stdout));
  if (reply === null) return launchFailed(`${host.label} printed no reply this build can read: a window may have been opened there`);
  const rex = { ...reply.rex, server: host.label };
  writePointer(run, { ...p, rex });
  return { session: reply.session, name: reply.name, rex, host: host.label };
}

/** Stop the loop on its host, which releases the claim and moves the issue; the pointer then goes. */
export async function remoteStop(run: Run, { pointer: p }: RemoteLoop, force: boolean): Promise<string> {
  if (p.host === HOST_DEMETER) return cloudStop(run, p, force);
  const unknown = "the loop may have been stopped there";
  const { host, stdout } = await onHost(run, p, "stop", [...(force ? ["--force"] : []), "--output=json"], 180, unknown);
  const [line = `stopped ${p.name} · ${p.session_id}`] = linesOf(host.label, stdout, unknown);
  dropPointer(run.home, p.session_id);
  return `${line} · on ${host.label}`;
}

/** Continue the loop on its host. A runtime that continues under a new session id moves the pointer to it. */
export async function remoteResume(run: Run, { pointer: p }: RemoteLoop, input: ResumeInput): Promise<ReadonlyArray<string>> {
  if (input.all) usage("pass either a session ref or --all, not both");
  if (p.host === HOST_DEMETER) return cloudResume(p);
  const unknown = "the loop may be running again there";
  const flags = [...(input.prompt === undefined ? [] : [`--prompt=${normaliseResumePrompt(input.prompt)}`]), ...(input.unclaimed ? ["--unclaimed"] : []), "--output=json"];
  const { host, stdout } = await onHost(run, p, "resume", flags, 300, unknown);
  const lines = linesOf(host.label, stdout, unknown);
  const session = / · (\S+)$/.exec(lines[0] ?? "")?.[1];
  if (session !== undefined && session !== p.session_id) {
    writePointer(run, { ...p, session_id: session });
    dropPointer(run.home, p.session_id);
  }
  return lines.map((l) => `${l} · on ${host.label}`);
}

// ---------------------------------------------------------------------------------------------- reap

/** Print `gone <id>` for each session this machine's eris shows as stopped or does not know. Any other answer says nothing. */
const GONE = `for id in "$@"; do
  if out=$(eris loop status "$id" 2>/dev/null); then
    case $(printf '%s\\n' "$out" | head -n 1) in *" · stopped") printf 'gone %s\\n' "$id" ;; esac
  elif eris loop status "$id" 2>&1 >/dev/null | grep -qx 'slug: loop-session-not-found'; then
    printf 'gone %s\\n' "$id"
  fi
done
exit 0`;

/** Drop each pointer to a session the host says has ended; one line each. */
async function forgetEnded(run: Run, host: RemoteHost): Promise<ReadonlyArray<string>> {
  const pointers = listPointers(run.home).filter((p) => p.host === host.label);
  if (pointers.length === 0) return [];
  let said: string;
  try {
    said = (await runOnHost(run, host, ["/bin/sh", "-c", GONE, "sh", ...pointers.map((p) => p.session_id)], 30 + 15 * pointers.length, (why) => launchFailed(why))).stdout;
  } catch (e) {
    if (!(e instanceof LoopFailure)) throw e;
    run.warn(`eris loop: ${e.failure.what}, so every pointer to ${host.label} is kept`);
    return [];
  }
  const gone = new Set(said.split("\n").flatMap((l) => (l.startsWith("gone ") ? [l.slice("gone ".length)] : [])));
  return pointers
    .filter((p) => gone.has(p.session_id))
    .map((p) => {
      dropPointer(run.home, p.session_id);
      return `forgot ${p.issue} → loop ${p.loop} · ${p.session_id}: it has ended`;
    });
}

type ReapInput = ReapMode & { readonly repos: ReadonlyArray<string> };

/** Run the host's own reap, as the org this directory names, then drop the pointers it leaves with no session. */
async function sweep(run: Run, label: string, who: string, o: ReapInput): Promise<{ readonly lines: ReadonlyArray<string> } | Extract<HostReply, { ok: false }>> {
  const org = resolveOrgSelectionSync(run.env, run.cwd, run.home, { surface: "tracker" });
  if ("reason" in org) return stop({ slug: org.slug, what: org.reason, fix: org.fix, docs: `docs/ERRORS.md#${org.slug}`, exit: 3 });
  const host = await reach(run, label, who);
  const verb: HostVerb = {
    what: "the reap",
    argv: [
      ...(org.value.org === null ? [] : ["env", `ERIS_ORG=${org.value.org}`]),
      "eris",
      "loop",
      "reap",
      ...(o.dryRun ? ["--dry-run"] : []),
      ...(o.worktreesOnly ? ["--worktrees-only"] : []),
      ...o.repos.map((r) => `--repo=${r}`),
      "--output=json",
    ],
    cwd: null,
    timeoutS: 1800,
    unknown: "the reap may still be running there",
  };
  const reply = await erisOnHost(run, host, verb);
  if (!reply.ok) return reply;
  const lines = linesOf(host.label, reply.stdout, verb.unknown);
  const forgot = o.dryRun || o.worktreesOnly ? [] : await forgetEnded(run, host);
  return { lines: [...forgot, ...lines].map((l) => `${host.label}: ${l}`) };
}

export interface Reaped {
  readonly lines: ReadonlyArray<string>;
  /** The hosts that were not swept, each already warned about. */
  readonly missed: ReadonlyArray<string>;
}

/** This machine's own reap, after the cloud loops whose claims it holds; `complete` is false when one was left as it was. */
async function reapHere(run: Run, o: ReapInput): Promise<{ readonly lines: ReadonlyArray<string>; readonly complete: boolean }> {
  const here = await reapLoops(run, o);
  const cloud = o.worktreesOnly ? { lines: [], complete: true } : await reapCloud(run, o.dryRun);
  return { lines: [...cloud.lines, ...here], complete: cloud.complete };
}

/** `eris loop reap [--host <local|label|demeter|all>]`: this machine (the default), one host, the cloud loops alone, or this machine and then every host. */
export async function reapHosts(run: Run, raw: string | undefined, o: ReapInput): Promise<Reaped> {
  const label = normaliseHost(raw);
  if (label === null) return { lines: (await reapHere(run, o)).lines, missed: [] };
  if (label === HOST_AUTO) usage("--host auto picks a machine for a launch, and names none to reap", "Pass --host all to reap every machine.");
  if (label === HOST_DEMETER) {
    if (o.worktreesOnly || o.repos.length > 0) usage("--worktrees-only and --repo have no effect on demeter: a cloud run leaves no worktree", "Drop them, or reap this machine or a Rex host.");
    const { lines, complete } = await reapCloud(run, o.dryRun);
    return { lines, missed: complete ? [] : [HOST_DEMETER] };
  }
  if (label.toLowerCase() !== HOST_ALL) {
    const r = await sweep(run, label, `--host ${label}`, o);
    return "lines" in r ? { lines: r.lines, missed: [] } : stop(r.failure);
  }
  if (o.repos.length > 0) usage("--repo names a path on one machine, so it cannot go with --host all", "Reap one host at a time with --repo.");
  const pointed = new Set(listPointers(run.home).map((p) => p.host));
  // Listed before anything is swept, so a missing rex refuses with nothing done.
  const labels = [...new Set([...(await listHosts(run, "--host all")).labels, ...pointed])].filter((l) => l.toLowerCase() !== HOST_DEMETER);
  const here = await reapHere(run, o);
  const lines = [...here.lines];
  const missed: string[] = here.complete ? [] : [HOST_DEMETER];
  for (const host of labels) {
    try {
      const r = await sweep(run, host, host, o);
      if ("lines" in r) lines.push(...r.lines);
      else if (r.noEris && !pointed.has(host)) lines.push(`${host}: skipped, it has no eris`);
      else stop(r.failure);
    } catch (e) {
      if (!(e instanceof LoopFailure)) throw e;
      run.warn(`eris loop: ${host} was not swept: ${e.failure.what}`);
      missed.push(host);
    }
  }
  return { lines, missed };
}

/** The failure for the hosts a `--host all` reap did not sweep, raised after the lines for those it did. */
export const missedHosts = (missed: ReadonlyArray<string>): never =>
  stop(block("loop-host-unusable", `${missed.length} host${missed.length === 1 ? " was" : "s were"} not swept: ${missed.join(", ")}`, "Read the WARN line for each, fix what it names, then re-run with --host <label>.", 3));
