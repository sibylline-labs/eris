/**
 * launch.ts — `eris loop launch`: start an org-authored loop on an issue in a Rex window (default
 * when Rex >= 1.0 is healthy, `--multiplexer auto|rex|legacy`) or as a detached headless session,
 * holding the issue's claim until its hand-back.
 *
 * Order: normalise every operand (`--runtime` and its flags, `--multiplexer`, `--rex-session`, the
 * runtime's `prepare` last) → `claude` on PATH (built-in runtime) → resolve multiplexer (refusing
 * `--multiplexer rex` before any request or claim) → resolve a yak id → the `--stack-on` PR, read
 * with `gh` in `--cwd` → the live-session check over legacy Claude, Rex and every supplied runtime
 * (unless `--force`, and held against a second launch of the same loop until this one ends) → the review round cap (review-cap.ts) → one WARN naming the repo bootstrap parts `--cwd` lacks → `--force` releases
 * the ledger's prior claim → reserve the claim (unless `--unclaimed` or a claimless slug) → the
 * org's tree, pulled when the claim names a newer bundle → the body of the loop from the policy that governs the issue → the prompt (the build's lines after the `Hand-back:` line) → spawn (in Rex or
 * headless) → bind (persisting Rex coordinates when on Rex) → In Progress → the receipt.
 *
 * `--host auto` stops there too: place.ts picks a host and calls this launch again with its name.
 * `--host <rex-host>` stops after the operands and this machine's live check: that host's eris runs the
 * order above, and this machine keeps a pointer (delegate.ts). `--host demeter` runs the whole order here,
 * with a cloud run (cloud.ts) in place of the spawn, and also keeps a pointer.
 *
 * Invariants:
 *  - any failure after the reserve releases it (`aborted`, the reason as its body) before the verb stops;
 *  - an unclaimed launch writes no tracker state: the In Progress move follows the claim;
 *  - a launch with `--max-loops` holds one of this machine's slots from before the claim until its session
 *    exists, or is refused with nothing claimed (capacity.ts);
 *  - a runtime flag is accepted only with the runtime that declares it;
 *  - the ledger and the receipt name the runtime the session runs on;
 *  - a cloud run gets nothing from this process's env and no `launchEnv`: it takes a prompt, never a credential;
 *  - a `--stack-on` PR that is not open in the `--cwd` repo is refused before the live check and the claim;
 *  - the receipt is `delegated <ISSUE>[ (yak <8>)] → loop <slug> · <session>[ · model <model>][ · stacked on #<n>][ · on <host>]`.
 */

import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import * as Effect from "effect/Effect";
import type { GatesEndpoint } from "eris/gates-contract";
import { missingBootstrap } from "../../src/cli/gateway";
import { readLoopBody } from "./body";
import { bindClaim, heldClaim, releaseClaim, type Reserved, reserveClaim, type RexCoords, RUNTIME } from "./claims";
import { claudeOnPath, liveSessions, spawnClaude, wakeSettings } from "./claude";
import { normaliseMaxLoops, readHostsPolicy, rexLoops, takeSlot, type Ticket, holdLaunch } from "./capacity";
import { attemptFor, type CloudPlan, CLOUD_RUNTIME, cloudHostLine, cloudNote, cloudPointers, planCloud, refuseLiveCloud, settleAttempt, startCloud } from "./cloud";
import { childEnv, endpoint, type Run, runtimeEnv, treeOf } from "./deps";
import { launchOnHost } from "./delegate";
import { block, launchFailed, LoopFailure, stop, unwrap, usage } from "./failure";
import { HOST_AUTO, HOST_DEMETER, normaliseHost } from "./host";
import { checkCwd, HAND_BACK_MAX, ISSUE_RE, loopOf, normaliseCaller, normaliseCallerSession, normaliseContext, normaliseModel, normaliseReportTo, normaliseSlug, sessionName, sessionRoot } from "./names";
import { launchAuto, type Placement } from "./place";
import { dropPointer, writePointer } from "./pointers";
import { type ComposePromptInput, composePrompt, rexSessionLine } from "./prompt";
import {
  normaliseMultiplexer,
  normaliseRexSession,
  openRexWindow,
  resolveMultiplexer,
  type RexHost,
  rexStateWord,
  rexUnsetNames,
  writeRexRecord,
} from "./rex";
import type { LoopRuntime, LoopRuntimeFlags } from "./runtime";
import { normaliseStackOn, resolveStackOn, type StackOn } from "./stack";
import { deriveLoopProfile } from "./profile";
import { refuseReviewCap } from "./review-cap";
import { resolveTarget } from "./target";
import { startIssue } from "./transitions";

export interface LaunchInput {
  readonly loop: string | undefined;
  readonly issue: string | undefined;
  readonly cwd: string | undefined;
  readonly model: string | undefined;
  readonly reportTo: string | undefined;
  readonly caller: string | undefined;
  readonly context: string | undefined;
  readonly force: boolean;
  readonly unclaimed: boolean;
  /** `--stack-on`: the open PR, in the `--cwd` repo, the loop branches from. */
  readonly stackOn?: string | undefined;
  /** `--runtime`: `claude` (the default) or a runtime the build supplies. */
  readonly runtime?: string | undefined;
  /** The runtime-declared launch flags, by name (`--pool`), as passed (absent: undefined). */
  readonly runtimeFlags?: LoopRuntimeFlags | undefined;
  /** `--host`: `local` (the default), the label of the Rex host the launch runs on, `demeter`, or `auto`. */
  readonly host?: string | undefined;
  /** `--budget-usd`: a cloud run's spend cap; refused anywhere else. */
  readonly budgetUsd?: string | undefined;
  /** `--max-loops`: refuse when the machine that would run the loop already runs this many. */
  readonly maxLoops?: string | undefined;
  /** `--allow-cloud-overflow`: `--host auto` may start a paid cloud run when no host has room. */
  readonly allowCloudOverflow?: boolean | undefined;
  /** `--caller-session`: the bus session the hand-back wakes, for a launch that does not run in the launcher's own env. */
  readonly callerSession?: string | undefined;
  /** `--multiplexer`: `auto` (default), `rex`, or `legacy`. */
  readonly multiplexer?: string | undefined;
  /** `--rex-session`: the Rex session label loop windows open in (`eris-loops` by default). */
  readonly rexSession?: string | undefined;
}

export interface Launched {
  readonly issue: string;
  readonly slug: string;
  readonly session: string;
  readonly runtime: string;
  /** The model the session runs ("" when the runtime names none). */
  readonly model: string;
  readonly claimId?: string;
  readonly yak?: string;
  readonly stackOn?: StackOn;
  readonly rex?: RexCoords;
  /** Where the loop runs, when it is not this machine: a Rex host, which `rex.server` then names too, or `demeter`. */
  readonly host?: string;
  /** What `--host auto` measured and chose. */
  readonly placement?: Placement;
}

/** `delegated <ISSUE>[ (yak <8>)] → loop <slug> · <session>[ · model <model>][ · stacked on #<n>][ · on <host>]`. */
export const launchReceipt = (r: Launched): string =>
  `delegated ${r.issue}${r.yak !== undefined ? ` (yak ${r.yak.slice(0, 8)})` : ""} → loop ${r.slug} · ${r.session}${r.model !== "" ? ` · model ${r.model}` : ""}${r.stackOn !== undefined ? ` · stacked on #${r.stackOn.pr}` : ""}${r.host !== undefined ? ` · on ${r.host}` : ""}`;

/** A reserve refused for any reason but another holder says the launch can run unclaimed. */
function withUnclaimedFix(e: unknown): never {
  if (e instanceof LoopFailure && e.failure.slug !== "linear-issue-claimed" && e.failure.slug !== "loop-claim-ledger-unwritable") {
    throw new LoopFailure({ ...e.failure, what: `could not claim the issue (${e.failure.slug}: ${e.failure.what})`, fix: `${e.failure.fix} Or relaunch with --unclaimed to run the loop with no claim.` });
  }
  throw e;
}

/** The runtime `--runtime` names (null: the built-in `claude`); any other name is `loop-usage`. */
function runtimeNamed(run: Run, raw: string | undefined): LoopRuntime | null {
  const name = raw ?? RUNTIME;
  if (name === RUNTIME) return null;
  const rt = run.runtimes.find(([n]) => n === name)?.[1];
  if (rt === undefined) usage(`--runtime ${JSON.stringify(raw)} is not a runtime this build runs (${[RUNTIME, ...run.runtimes.map(([n]) => n)].join(", ")})`);
  return rt;
}

/** The selected runtime's flags, by name; a flag passed for another runtime is `loop-usage`. */
function flagsFor(run: Run, runtime: string, rt: LoopRuntime | null, passed: LoopRuntimeFlags): LoopRuntimeFlags {
  const declared = rt?.flags ?? [];
  for (const [flag, value] of Object.entries(passed)) {
    if (value === undefined || declared.some((f) => f.name === flag)) continue;
    const owners = run.runtimes.filter(([, r]) => (r.flags ?? []).some((f) => f.name === flag)).map(([n]) => n);
    usage(`${flag} is read only by --runtime ${owners.join(" or ")}, not ${runtime}`, `Drop ${flag}, or relaunch with --runtime ${owners[0] ?? "<name>"}.`);
  }
  return Object.fromEntries(declared.map((f) => [f.name, Object.hasOwn(passed, f.name) ? passed[f.name] : undefined]));
}

/** Live Rex-hosted Claude loop sessions on `issue` (with `slug`, only that loop's); never runs `rex` when the index is empty. */
async function liveRexSessions(run: Run, issue: string, slug?: string): Promise<ReadonlyArray<string>> {
  const loops = await rexLoops(run, (l) => l.issue === issue && (slug === undefined || l.slug === slug));
  return loops.flatMap(({ rec, state, claimed }) => (state.kind === "live" && (state.program !== "done" || claimed) ? [`${rec.id} · ${rec.name} · ${rexStateWord(state)}`] : []));
}

/** Refuse while a session on this machine is at work on `issue`: any loop's, or for an unclaimed launch only `slug`'s. */
async function refuseLive(run: Run, issue: string, slug: string, unclaimed: boolean, cwd: string): Promise<void> {
  // An unclaimed follow-on loop only collides with its own slug; a claimed launch with any loop on the issue.
  const only = unclaimed ? slug : undefined;
  const live = [...liveSessions(run.home, run.legacyPrefixes, issue, only), ...(await liveRexSessions(run, issue, only))];
  for (const [, r] of run.runtimes) live.push(...(await r.live(runtimeEnv(run, cwd), issue, only)));
  if (live.length > 0) usage(`${issue} already has a live loop session: ${live.join("; ")}`, "Message it, stop it ('eris loop stop <id>'), or relaunch with --force.");
}

/** Whether `--host auto` may start a cloud run, from the flag or `hosts.json`; a flag that could do nothing is refused. */
function overflowAllowed(run: Run, input: LaunchInput, place: string | null): boolean {
  const asked = input.allowCloudOverflow ?? false;
  if (asked && place !== HOST_AUTO) usage("--allow-cloud-overflow is read only with --host auto", "Drop it, or launch with --host auto.");
  if (place !== HOST_AUTO) return false;
  // The cloud runs one runtime, so a launch that did not name it never changes agent to get there.
  if (input.runtime === CLOUD_RUNTIME) return asked || readHostsPolicy(run.home).cloudOverflow;
  if (asked) usage(`--allow-cloud-overflow needs --runtime ${CLOUD_RUNTIME}: a cloud run cannot run ${input.runtime ?? RUNTIME}`, `Drop it, or pass --runtime ${CLOUD_RUNTIME}.`);
  return false;
}

export async function launchLoop(run: Run, input: LaunchInput): Promise<Launched> {
  const held: Pick<Ticket, "drop">[] = [];
  try {
    return await launchHolding(run, input, held);
  } finally {
    for (const t of held) t.drop();
  }
}

/** The launch, adding to `held` what it reserves on this machine. */
async function launchHolding(run: Run, input: LaunchInput, held: Pick<Ticket, "drop">[]): Promise<Launched> {
  if (input.loop === undefined || input.issue === undefined) usage("launch requires <loop> <ISSUE|YAK-ID>");
  if (input.cwd === undefined) usage("launch requires --cwd <abs>: the target repo the session runs in");
  const slug = normaliseSlug(input.loop);
  const place = normaliseHost(input.host);
  const inCloud = place === HOST_DEMETER;
  const auto = place === HOST_AUTO;
  const hostLabel = inCloud || auto ? null : place;
  const overflow = overflowAllowed(run, input, place);
  const maxLoops = normaliseMaxLoops(input.maxLoops);
  if (inCloud && maxLoops !== undefined) usage("--max-loops caps a machine's loops, and a cloud run is on none", "Drop --max-loops.");
  if (!inCloud && !overflow && input.budgetUsd !== undefined) {
    usage("--budget-usd caps a cloud run's spend, and is read only with --host demeter, or --host auto when it may overflow there", "Drop --budget-usd, or launch with --host demeter.");
  }
  // On another host, `--cwd` is resolved there (delegate.ts).
  const cwd = hostLabel === null ? checkCwd(input.cwd, run.home) : input.cwd;
  // Where the session starts (repo.session_root); the org, policy, origin and env still read the repo, `cwd`.
  const root = place === null ? sessionRoot(cwd, run.home) : cwd;
  const context = normaliseContext(input.context);
  const reportTo = normaliseReportTo(input.reportTo);
  const caller = normaliseCaller(input.caller);
  const callerSession = normaliseCallerSession(input.callerSession);
  const stackPr = normaliseStackOn(input.stackOn);
  const multiplexer = normaliseMultiplexer(input.multiplexer);
  const rexSession = normaliseRexSession(input.rexSession);
  const cloud: CloudPlan | null = inCloud
    ? await planCloud(run, { cwd, runtime: input.runtime, runtimeFlags: input.runtimeFlags ?? {}, model: input.model, budgetUsd: input.budgetUsd, multiplexer, rexSession: input.rexSession, callerSession })
    : null;
  const runtime = cloud !== null ? CLOUD_RUNTIME : (input.runtime ?? RUNTIME);
  // This build may run no local loop on the cloud's runtime: with overflow allowed, the cloud is then the only place.
  const cloudOnly = overflow && !run.runtimes.some(([n]) => n === CLOUD_RUNTIME);
  const rt = cloud !== null || cloudOnly ? null : runtimeNamed(run, input.runtime);
  const flags = cloud !== null ? {} : flagsFor(run, runtime, rt, input.runtimeFlags ?? {});
  const unclaimed = input.unclaimed || (run.defaults.claimless ?? []).includes(slug);
  if (auto) {
    if (rt === null && !cloudOnly) normaliseModel(input.model);
    const { allowCloudOverflow: _, budgetUsd, ...rest } = input;
    return launchAuto(run, {
      cwd,
      runtime,
      maxLoops,
      overflow,
      cloudOnly,
      place: (host, cap) => launchLoop(run, { ...rest, host, ...(host === HOST_DEMETER ? { budgetUsd, maxLoops: undefined } : { maxLoops: cap?.toString() }) }),
    });
  }
  if (hostLabel !== null) {
    if (!isAbsolute(cwd)) usage(`--cwd ${JSON.stringify(cwd)} must be an absolute path`);
    const model = rt === null ? normaliseModel(input.model) : input.model;
    if (!input.force && ISSUE_RE.test(input.issue.trim())) await refuseLive(run, input.issue.trim().toUpperCase(), slug, unclaimed, run.cwd);
    return launchOnHost(run, { label: hostLabel, slug, issue: input.issue, cwd, runtime, model, flags, multiplexer, rexSession, reportTo, caller, callerSession, context, stackPr, force: input.force, unclaimed: input.unclaimed, maxLoops });
  }
  const model = cloud !== null ? cloud.model : rt === null ? normaliseModel(input.model) : (await rt.prepare(runtimeEnv(run, cwd), { model: input.model, flags })).model;
  const claude = rt === null && cloud === null ? claudeOnPath(run) : null;
  let host: RexHost | null = null;
  if (rt !== null && rt.attach === undefined) {
    if (multiplexer === "rex") {
      stop(
        block(
          "loop-launch-failed",
          `--multiplexer rex: runtime '${runtime}' does not support attaching a Rex terminal`,
          "Relaunch with --multiplexer auto or legacy, or use a runtime that supports Rex attach.",
          1,
        ),
      );
    }
  } else if (cloud !== null || (rt !== null && rt.defaultHeadless === true && multiplexer === "auto")) {
    host = null;
  } else {
    host = await resolveMultiplexer(run, multiplexer);
  }
  const { issue, yak } = await resolveTarget(run, input.issue, cwd);
  const stackOn = stackPr === undefined ? undefined : await resolveStackOn(run, stackPr, cwd);
  // Held before the check, so a second launch finds either this reservation or the session it leaves.
  if (!input.force) held.push(holdLaunch(run, issue, slug));
  if (!input.force) await refuseLive(run, issue, slug, unclaimed, cwd);
  if (cloud !== null && !input.force) await refuseLiveCloud(run, issue, unclaimed ? slug : undefined);
  await refuseReviewCap(run, { slug, issue, cwd });
  if (maxLoops !== undefined) held.push(await takeSlot(run, maxLoops));
  const attempt = cloud !== null ? attemptFor(run, issue, slug, input.force) : undefined;
  // A warning, never a refusal: the loop that adds the missing parts is launched here too.
  const missing = await Effect.runPromise(missingBootstrap(cwd));
  if (missing.length > 0) run.warn(`eris loop: ${cwd} lacks ${missing.join(", ")}; add them before feature loops run there (docs/LOOP.md#repo-bootstrap)`);
  let ep: GatesEndpoint | undefined;
  let reserved: Reserved | undefined;
  if (!unclaimed) {
    ep = await endpoint(run, cwd);
    const prior = input.force ? heldClaim(run.ledger, issue) : null;
    if (prior !== null) {
      await releaseClaim(ep, { ledger: run.ledger, issue, claimId: prior.record.claim_id, outcome: "aborted", body: "eris loop: superseded by a forced relaunch on this issue.", warn: run.warn });
    }
    reserved = await reserveClaim(ep, { ledger: run.ledger, issue, slug, runtime, now: run.now(), claimId: attempt?.id, host: cloud !== null ? HOST_DEMETER : undefined }).catch(withUnclaimedFix);
  }
  const claimId = reserved?.claimId;
  const name = sessionName(slug, issue);
  let session: string;
  let rex: RexCoords | undefined;
  let started: Awaited<ReturnType<typeof startCloud>> | undefined;
  try {
    const tree = await treeOf(run.defaults, run, { cwd, claimSha: reserved?.bundleSha, issue });
    const body = readLoopBody(tree, slug);
    const derived = await deriveLoopProfile(run, { body, tree, issue, cwd, ep });
    const windowLabel = `${slug}-${issue}`;
    const header: ComposePromptInput = {
      slug,
      issue,
      body,
      context,
      ...(derived !== null ? { profile: derived.line } : {}),
      yak,
      reportTo,
      caller,
      model,
      claimId,
      stackOn,
      ...(host !== null ? { rexLine: rexSessionLine(rexSession, windowLabel) } : {}),
      // A cloud run starts in its own checkout, so `repo.session_root` names nothing there.
      ...(cloud !== null ? { hostLine: cloudHostLine(stackOn !== undefined) } : root !== cwd ? { repo: cwd, root } : {}),
    };
    const prompt = composePrompt(header, run.defaults.promptLines?.({ ...header, cwd, tree }) ?? []);
    const env = cloud !== null ? {} : {
      ...(run.defaults.launchEnv === undefined ? {} : unwrap(await run.defaults.launchEnv(run.ctx, { issue, slug, cwd, runtime }))),
      // Named outright, so it holds over whatever a build reads from this process's own env.
      ...(callerSession !== undefined ? { ERIS_CALLER_SESSION: callerSession } : {}),
    };
    const mergedEnv = { ...childEnv(run.env, run.scrub), ...env };
    const unset = rexUnsetNames(run.env, run.scrub, mergedEnv);
    const createdAt = new Date(run.now()).toISOString().replace(/\.\d{3}Z$/, "+00:00");
    if (cloud !== null && attempt !== undefined) {
      started = await startCloud(run, { plan: cloud, attempt, issue, slug, cwd, prompt });
      session = started.run.run_id;
    } else if (rt === null && host !== null) {
      const id = randomUUID();
      const argv = [claude!, "--session-id", id, "--name", name, "--model", model, ...wakeSettings(), prompt];
      const coords = await openRexWindow(run, {
        host,
        sessionLabel: rexSession,
        windowLabel,
        cwd: root,
        argv,
        env: mergedEnv,
        unset,
        idempotencyKey: `eris-loop:${claimId ?? id}`,
      });
      writeRexRecord(run, { id, name, runtime, cwd: root, model, created_at: createdAt, rex: coords, rex_session: rexSession });
      session = id;
      rex = coords;
    } else if (rt === null) {
      session = await spawnClaude(run, { claude: claude!, prompt, name, cwd: root, model, env });
    } else {
      session = await rt.spawn(runtimeEnv(run, cwd, env), { prompt, name, cwd: root, model, flags });
      if (host !== null && rt.attach !== undefined) {
        const attachArgv = rt.attach(runtimeEnv(run, root, env), { id: session, cwd: root });
        if (attachArgv !== null) {
          try {
            const coords = await openRexWindow(run, {
              host,
              sessionLabel: rexSession,
              windowLabel,
              cwd: root,
              argv: attachArgv,
              env: mergedEnv,
              unset,
              idempotencyKey: `eris-loop:${claimId ?? `${runtime}-${session}`}`,
            });
            writeRexRecord(run, { id: session, name, runtime, cwd: root, model, created_at: createdAt, rex: coords, rex_session: rexSession });
            rex = coords;
          } catch (attachErr) {
            if (multiplexer === "rex") throw attachErr;
            const why = attachErr instanceof LoopFailure ? attachErr.failure.what : (attachErr as Error).message;
            run.warn(`eris loop: could not open Rex window for ${runtime} session ${session} (${why}); continuing headless`);
          }
        } else if (multiplexer === "rex") {
          launchFailed(`--multiplexer rex: runtime '${runtime}' returned no command to attach in Rex`);
        } else {
          run.warn(`eris loop: runtime '${runtime}' returned no command to attach in Rex; continuing headless`);
        }
      }
    }
  } catch (e) {
    if (ep !== undefined && claimId !== undefined) {
      const why = e instanceof LoopFailure ? e.failure.what : String(e);
      await releaseClaim(ep, { ledger: run.ledger, issue, claimId, outcome: "aborted", body: `eris loop: the launch failed before the loop started: ${why}`.slice(0, HAND_BACK_MAX), warn: run.warn });
    }
    throw e;
  }
  if (ep !== undefined && claimId !== undefined) {
    await bindClaim(ep, {
      ledger: run.ledger,
      issue,
      claimId,
      slug,
      runtime,
      session,
      ...(rex !== undefined ? { multiplexer: "rex" as const, rex } : {}),
      sleep: run.sleep,
      warn: run.warn,
    });
    await startIssue(ep, issue, run.warn);
  }
  if (started !== undefined) {
    // An unforced launch is refused while an earlier run of this loop is at work, so that one has ended.
    if (!input.force) for (const p of cloudPointers(run.home)) if (p.name === name && p.session_id !== session) dropPointer(run.home, p.session_id);
    writePointer(run, {
      issue,
      loop: slug,
      name,
      runtime,
      model,
      session_id: session,
      host: HOST_DEMETER,
      cwd,
      ...(started.org !== undefined ? { org: started.org } : {}),
      created_at: new Date(run.now()).toISOString().replace(/\.\d{3}Z$/, "+00:00"),
      ...(claimId !== undefined ? { claim_id: claimId } : {}),
    });
    settleAttempt(run, issue, slug);
    run.ctx.stderr.write(cloudNote(started.run, reportTo ?? issue));
  }
  return {
    issue,
    slug,
    session,
    runtime,
    model,
    ...(claimId !== undefined ? { claimId } : {}),
    ...(yak !== undefined ? { yak } : {}),
    ...(stackOn !== undefined ? { stackOn } : {}),
    ...(rex !== undefined ? { rex } : {}),
    ...(cloud !== null ? { host: HOST_DEMETER } : {}),
  };
}
