/**
 * ci-verb.ts — `eris gate ci`: the one required check a repo's CI runs on a pull request. The routing
 * and its pure parts are ci.ts; this file wires the I/O.
 *
 * It reads the `pull_request` event (`--event`, default `$GITHUB_EVENT_PATH`), the hosted policy that
 * governs the PR's issue and repo (`fetchResolvedPolicy`) and the org's settings on the `eris login` bearer (`ERIS_YAKS_TOKEN` + `ERIS_YAKS_URL` on a runner), and decides
 * under the live hosted posture: a locally pulled tree is never read. One endpoint is built per run, on
 * `getOnlyFetch`, and every gateway call goes through it, so the verb writes nothing: an `off` gate
 * prints `skipped` (`CheckInput.readOnly`), never a receipt. A refused non-GET is held and stops the
 * verb with `gate-ci-write-refused`, before any failure the client made of it.
 *
 * Each leg runs and prints `@ci\t<leg>\t<pass|fail|skipped>` after its rows; the verb then fails with
 * the first failing leg's failure, so one run names every gap.
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { posix, resolve } from "node:path";
import { activePosture, type ContractFailure, decodeListedReceipt, fetchResolvedPolicy, type GateReceipt, gateProfilesOf, type GatesEndpoint, GATES_POLICY_FILE, type GatesPolicyFile, invalidDoctrine, matchGatesPolicy, parseTimestampNs, type RetryOpts } from "eris/gates-contract";
import { readArgs, type VerbContext } from "../../src/cli/plugin";
import { checkGates, grandfatheredRow, readListing, recordedBytes } from "./check";
import { decideCi, decodeEvent, decodePrPayload, eventInvalid, getOnlyFetch, issueKeyFrom, issueMissing, isValidRepoSlug, parseProfileLines, postureFromBundle, PR_NUMBER_RE, type PullRequestEvent, resolveCiProfile, untrackedSurface, verifiedScopeTexts, type WriteRefusal, writeRefused } from "./ci";
import { originHost } from "./contained";
import { assertValidListing, GateFailure, stop, unwrap, usage } from "./failure";
import { forkOf, type Git, liveGit, memoReads, ok, originSlug, repoRoot, revParse } from "./git";
import plugin, { type GateDefaults, type ObligationsRequest } from "./index";
import { gatesPolicyGovernancePaths } from "./landing";
import { assertRegularGovernanceTree, changedBetween, judgeMonotone } from "./monotone";
import { matchSurfaces, surfacesInvalid } from "./registry";
import { evidenceLines } from "./shape";
import { type StoreOptions, storeEndpoint } from "./store";
import { assertRegularGatesPolicyTree, checkUnlock, gatesPolicyAt, humanSignoff, linkedDoors, type Reached, readLinkedDoors, registryAt, verifiedHeadSha } from "./unlock";

/**
 * Print each obligation the checkout owes, after the legs. The rows state what a simulation run must
 * attest; nothing here judges that one did. Returns the failure of a read that could not complete.
 */
async function printObligations(read: GateDefaults["obligations"], req: ObligationsRequest, out: (l: string) => void): Promise<ContractFailure | undefined> {
  if (read === undefined) return undefined;
  try {
    for (const o of await read(req)) out(["@obligation", o.obligationId, o.kind, o.service, o.subject, String(o.minSeedsCi)].map((c) => c.replace(/\s+/g, " ")).join("\t"));
    return undefined;
  } catch (e) {
    if (!(e instanceof GateFailure)) throw e;
    return e.failure;
  }
}

/** What the verb takes from the caller in a test; the process's own when absent. */
export interface CiDeps {
  readonly home?: string;
  readonly cwd?: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => Date;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly jitter?: () => number;
}

const CI_USAGE = `Usage: eris gate ci ${plugin.rows["gate ci"].usage}

The required CI check: read the pull_request event, fetch the org's hosted
policy and settings on the eris login bearer (ERIS_YAKS_TOKEN + ERIS_YAKS_URL
in CI), and run the legs the settings route the PR to. The policy is the one
that governs the PR's issue and repo: the org's override for that project, team
or repo when it has one, held to the org's floor. An issue in flight before the
org tightened its policy keeps the one it was working under. Every request is a
GET; nothing is recorded. Prints '@policy\\t<bundle_sha>\\t<active posture>',
'@scope\\t<scope key|org>\\t<complete|layer|->\\t<fields the floor holds|->',
'@grandfathered\\t<first receipt>\\t<posture kept> -> <live posture>' when one is kept,
'@issue\\t<KEY|->\\t<ref|title|none>', each leg's rows, then
'@ci\\t<leg>\\t<pass|fail|skipped>'. Exit 0 only when every leg passes.
A build that reads simulation-test obligations also prints, last, one
'@obligation\\t<id>\\t<kind>\\t<service>\\t<subject>\\t<min seeds>' per property the
checkout's declarations owe, and fails when they cannot be read.

  A PR with an issue key (head ref '<you>/abc-123-...', else the title) runs:
    profile   the escalated profile recorded by the issue's understand-scope
              receipt (or triggered by the issue's effective user_impact
              matching escalate_on), joined monotonically with the hosted
              posture's profile_default (default spine) so neither gates nor
              profile_gates raises drop, checked as 'gate check --profile --dry-run'
              does: a gate the posture sets off reads skipped (when
              settings.ci.check_profile_in_ci is on)
    monotone  the registry, its vocabularies and review skills, and every JSON
              file the root eris.yaml lists under ratchets:, at the merge-base
              against the head; a wider row passes only when the issue's
              surface-widen receipt carries it with a human grant
    unlock    whether the merge may proceed without a human on each crossed
              surface, else a human door-signoff bound to the head that
              carries 'door: merge'
  A PR with no key: an author on settings.ci.bot_allowlist, or untracked_prs
  warn (a WARN line) or allow, runs the surfaces and monotone legs, failing
  (gate-ci-bot-surface) when its merge-base diff touches a registered surface,
  the registry, or a linked external door (entrypoints:), and
  (gate-monotone-wider) when any monotone-governed file (registry, vocabularies,
  review skills, or eris.yaml ratchets) widens; untracked_prs block fails
  (gate-issue-missing).

  --event      The pull_request event JSON (default $GITHUB_EVENT_PATH)
  --pr         Fetch the pull request via gh api instead of reading --event
  --repo       Repository (owner/repo) for --pr (default: checkout origin)
  --registry   The surfaces registry, repo-relative (default .claude/surfaces.yml)

See docs/GATE.md#ci.
`;

/** Deadline for fetching a single pull request via `gh api`. */
const GH_TIMEOUT_MS = 30_000;

/** Fallback waits (ms) across 5 retries of a receipt read: about 95 s; at most 60 s each. */
const READ_DELAYS_MS: ReadonlyArray<number> = [5000, 10_000, 20_000, 30_000, 30_000];
const READ_MAX_WAIT_MS = 60_000;

/**
 * The gates endpoint on the directory's login, its fetch GET-only, and `held`, which stops with
 * `gate-ci-write-refused` once any request was refused. The client reads a refused request as
 * unreachable, so `held` runs after every call and before any client failure is reported.
 */
export async function getOnlyEndpoint(o: Omit<StoreOptions, "fetch" | "policySha" | "onStale"> & { readonly fetch?: typeof globalThis.fetch | undefined }): Promise<{ readonly ep: GatesEndpoint; readonly held: () => void }> {
  let refused: WriteRefusal | undefined;
  const held = () => {
    if (refused !== undefined) stop(writeRefused(refused));
  };
  const ep = await storeEndpoint({ home: o.home, env: o.env, cwd: o.cwd, fetch: getOnlyFetch(o.fetch, (method, url) => void (refused ??= { method, url })) });
  return { ep, held };
}

/** The surfaces leg: the PR's merge-base diff matched against the registry at its fork, base tip, and head, plus any external doors the base registry links. */
async function surfacesLeg(
  g: Git,
  cwd: string,
  registry: string,
  registryExplicit: boolean,
  ev: PullRequestEvent,
  out: (l: string) => void,
  changeImpact?: GateDefaults["changeImpact"],
): Promise<void> {
  const unresolved = (what: string, fix = "Check out the PR with fetch-depth: 0 so its base and head commits are present."): never => stop({ slug: "gate-unlock-unresolved", what, fix, docs: "docs/ERRORS.md#gate-unlock-unresolved", exit: 3 });
  const top = await repoRoot(g, cwd);
  if (top === null) return unresolved(`${cwd} is not inside a git checkout`);
  const { base, head } = ev.pull_request;
  const tip = await revParse(g, base.sha, top);
  if (tip === null) return unresolved(`base ${base.sha}: does not name a commit in this checkout`);
  const at = await forkOf(g, top, tip, head.sha);
  if (at.sha === undefined) return unresolved(`base ${base.sha.slice(0, 12)} ${at.why}`, at.fix);
  const fork = at.sha;
  // A commit range, never the worktree: a pull_request checkout is the merge commit.
  const changed = await changedBetween(g, top, fork, head.sha);
  if (changed === null) return unresolved("git could not list the PR's changes");
  await assertRegularGovernanceTree(g, top, fork, "merge-base", registry, null);
  if (tip !== fork) await assertRegularGovernanceTree(g, top, tip, "base", registry, null);
  await assertRegularGovernanceTree(g, top, head.sha, "head", registry, null);
  const baseReg = await registryAt(g, top, fork, registry);
  const tipReg = tip === fork ? baseReg : await registryAt(g, top, tip, registry);
  const headReg = await registryAt(g, top, head.sha, registry);
  if (registryExplicit && baseReg === null && tipReg === null && headReg === null) {
    surfacesInvalid(registry, "does not exist at merge-base, base, or head (explicit --registry must name a file)");
  }
  const basePolicy = await gatesPolicyAt(g, top, fork, "merge-base");
  const tipPolicy = tip === fork ? basePolicy : await gatesPolicyAt(g, top, tip, "base");
  const headPolicy = await gatesPolicyAt(g, top, head.sha, "head");
  await assertRegularGatesPolicyTree(g, top, fork, "merge-base", basePolicy);
  if (tip !== fork) await assertRegularGatesPolicyTree(g, top, tip, "base", tipPolicy);
  await assertRegularGatesPolicyTree(g, top, head.sha, "head", headPolicy);
  const sides = tip === fork ? [baseReg, headReg] : [baseReg, tipReg, headReg];
  const policySides = (tip === fork ? [basePolicy, headPolicy] : [basePolicy, tipPolicy, headPolicy]).filter((p): p is GatesPolicyFile => p !== null);
  const normRegistry = posix.normalize(registry);
  const hits = new Set(changed.filter((p) => p === normRegistry));
  const crossedNames = new Set<string>();
  for (const reg of sides) {
    if (reg === null) continue;
    for (const s of matchSurfaces(reg, changed)) {
      crossedNames.add(s.name);
      for (const f of s.matched_files) hits.add(f);
    }
  }
  if (policySides.length > 0) {
    for (const p of gatesPolicyGovernancePaths(policySides, changed)) hits.add(p);
    const prLabels = ev.pull_request.labels?.map((l) => l.name);
    for (const policy of policySides) {
      for (const m of matchGatesPolicy(policy, { changedFiles: changed, crossedSurfaces: [...crossedNames], branch: ev.pull_request.head.ref, labels: prLabels })) {
        for (const f of m.matched_files) hits.add(f);
        if (m.matched_files.length === 0) hits.add(GATES_POLICY_FILE);
      }
    }
  }
  // Read linked doors from `tipReg` (current target base tip, matching `base: tip` passed to changeImpact),
  // so an untracked PR branched before `main` linked a door cannot bypass `gate-ci-bot-surface`.
  const linked = linkedDoors(tipReg);
  let doorFacts: { readonly reached: Reached[]; readonly changed: string[] } = { reached: [], changed: [] };
  if (linked.size > 0) {
    const checkout = await revParse(g, "HEAD", top);
    if (checkout === null) return unresolved("HEAD does not resolve");
    await verifiedHeadSha(g, top, head.sha, checkout, tip);
    doorFacts = await readLinkedDoors(linked, changeImpact, { cwd, base: tip, headSha: head.sha.toLowerCase(), env: g.env }, registry);
  }
  const sorted = [...hits].sort();
  for (const f of sorted) out(`@surface-path\t${f}`);
  for (const r of doorFacts.reached) out(`@reach\t${r.surface}\t${r.door}\t${r.via}`);
  for (const id of doorFacts.changed) out(`@entrypoint-changed\t${linked.get(id)!}\t${id}`);
  if (sorted.length > 0 || doorFacts.reached.length > 0 || doorFacts.changed.length > 0) {
    untrackedSurface(ev.pull_request.user.login, sorted, doorFacts);
  }
}

type TicketedLeg = "profile" | "monotone" | "unlock";

/** `eris gate ci`. */
export async function runCi(args: string[], ctx: VerbContext, defaults: GateDefaults = {}, deps: CiDeps = {}): Promise<number> {
  const a = readArgs(plugin.rows, "gate ci", args, ctx, { help: CI_USAGE });
  if (a === null) return 0;
  const cwd = deps.cwd ?? process.cwd();
  const home = deps.home ?? ctx.env.HOME ?? homedir();
  const out = (l: string) => void ctx.stdout.write(`${l}\n`);
  const warn = (l: string) => void ctx.stderr.write(`${l}\n`);
  const registry = a.flags["--registry"] ?? ".claude/surfaces.yml";
  const registryExplicit = a.flags["--registry"] !== undefined;
  const eventFlag = a.flags["--event"];
  const prFlag = a.flags["--pr"];
  const repoFlag = a.flags["--repo"];
  if (prFlag !== undefined && eventFlag !== undefined) {
    usage("gate ci: --pr and --event are mutually exclusive", "Pass either --pr <N> or --event <file>, not both.");
  }
  if (prFlag === undefined && repoFlag !== undefined) {
    usage("gate ci: --repo requires --pr", "Pass --pr <N> alongside --repo <owner/repo>.");
  }
  if (prFlag !== undefined && !PR_NUMBER_RE.test(prFlag)) {
    usage(`gate ci: --pr ${prFlag}: not a positive pull request number`, "Pass --pr <N> with a positive integer.");
  }
  if (repoFlag !== undefined && !isValidRepoSlug(repoFlag)) {
    usage(`gate ci: --repo ${repoFlag}: not owner/repo`, "Pass --repo <owner/repo>.");
  }
  const g = memoReads(liveGit(ctx.env));
  const localOrigin = await originSlug(g, cwd);
  let targetRepo: string | undefined;
  let ev: PullRequestEvent;
  if (prFlag !== undefined) {
    if (repoFlag !== undefined && localOrigin !== null && repoFlag.toLowerCase() !== localOrigin.toLowerCase()) {
      stop({
        slug: "gate-unlock-unresolved",
        what: `--repo ${repoFlag} does not match checkout origin ${localOrigin}`,
        fix: "Check out the PR's own repository before running 'eris gate ci'.",
        docs: "docs/ERRORS.md#gate-unlock-unresolved",
        exit: 3,
      });
    }
    const slug = repoFlag ?? localOrigin;
    if (slug === null) {
      stop({
        slug: "gate-unlock-unresolved",
        what: `--pr ${prFlag}: this checkout has no hosted origin to resolve pull request #${prFlag}`,
        fix: "Run from a checkout whose origin points to GitHub, or pass --repo <owner/repo>.",
        docs: "docs/ERRORS.md#gate-unlock-unresolved",
        exit: 3,
      });
    }
    targetRepo = slug;
    const top = await repoRoot(g, cwd);
    const host = top !== null && localOrigin !== null && localOrigin.toLowerCase() === slug.toLowerCase() ? await originHost(g, top) : undefined;
    const res = await g.run(["gh", "api", ...(host !== undefined ? ["--hostname", host] : []), `repos/${slug}/pulls/${prFlag}`], { timeoutMs: GH_TIMEOUT_MS });
    if (!ok(res)) {
      const detail = res.kind === "exit" ? `exit ${res.code}: ${res.stderr.toString("utf8").replace(/[\s\x00-\x1f\x7f]+/g, " ").trim().slice(0, 300)}` : res.kind;
      eventInvalid(`${slug}#${prFlag}: gh api failed (${detail})`, `Check 'gh auth status' and that pull request #${prFlag} exists on ${slug}, then re-run.`);
    }
    ev = decodePrPayload(`${slug}#${prFlag}`, res.stdout.toString("utf8"));
  } else {
    const eventFile = eventFlag ?? ctx.env.GITHUB_EVENT_PATH ?? "";
    if (eventFile === "") eventInvalid("no --event and no GITHUB_EVENT_PATH: there is no pull_request event to read");
    let text: string;
    try {
      text = readFileSync(resolve(cwd, eventFile), "utf8");
    } catch {
      return eventInvalid(`${eventFile}: cannot read the event file`);
    }
    ev = decodeEvent(eventFile, text);
  }

  const { ep, held } = await getOnlyEndpoint({ home, env: ctx.env, cwd, fetch: deps.fetch });
  const pr = ev.pull_request;
  const { key, from } = issueKeyFrom(pr.head.ref, pr.title);
  const eventRepo = pr.base.repo?.full_name;
  if (eventRepo !== undefined && localOrigin !== null && eventRepo.toLowerCase() !== localOrigin.toLowerCase()) {
    stop({
      slug: "gate-unlock-unresolved",
      what: `pull_request base repo ${eventRepo} does not match checkout origin ${localOrigin}`,
      fix: "Check out the PR's own repository before running 'eris gate ci'.",
      docs: "docs/ERRORS.md#gate-unlock-unresolved",
      exit: 3,
    });
  }
  const repo = eventRepo ?? targetRepo ?? localOrigin ?? undefined;
  const policy = await fetchResolvedPolicy(ep, { issue: key ?? undefined, repo });
  held();
  const pulled = unwrap(policy);
  const { resolution } = pulled;
  const hostedName = `the org's hosted policy ${pulled.bundle_sha}${resolution !== null && resolution.matched_scope !== "org" ? ` for ${resolution.matched_scope}` : ""}`;
  const read = postureFromBundle(pulled.bundle);
  const bad = invalidDoctrine(hostedName, read);
  if (bad !== null) stop(bad);
  const posture = activePosture(read);
  out(`@policy\t${pulled.bundle_sha}\t${posture?.slug ?? "-"}`);
  if (resolution !== null) out(`@scope\t${resolution.matched_scope}\t${resolution.mode ?? "-"}\t${resolution.clamped_fields.join(",") || "-"}`);
  if (resolution?.grandfathered !== undefined) out(grandfatheredRow({ ...resolution.grandfathered, posture: resolution.active_posture }));
  out(`@issue\t${key ?? "-"}\t${from}`);
  const route = decideCi({ key, author: pr.user.login, ci: pulled.settings.ci });
  if (route.kind === "missing") return issueMissing(pr.head.ref, pr.title);
  if (route.kind === "untracked") {
    if (route.warn !== null) warn(route.warn);
    const untrackedLegs: Record<"surfaces" | "monotone", () => Promise<unknown>> = {
      surfaces: () => surfacesLeg(g, cwd, registry, registryExplicit, ev, out, defaults.changeImpact),
      monotone: () =>
        judgeMonotone({
          cwd,
          base: pr.base.sha,
          headRev: pr.head.sha,
          registry,
          registryExplicit,
          g,
          out: (l) => out(`@monotone\t${l}`),
          err: warn,
        }),
    };
    let first: ContractFailure | undefined;
    for (const leg of ["surfaces", "monotone"] as const) {
      if (!route.legs.includes(leg)) {
        out(`@ci\t${leg}\tskipped`);
        continue;
      }
      let failed: ContractFailure | undefined;
      try {
        await untrackedLegs[leg]();
      } catch (e) {
        if (!(e instanceof GateFailure)) throw e;
        failed = e.failure;
      }
      held();
      out(`@ci\t${leg}\t${failed === undefined ? "pass" : "fail"}`);
      first ??= failed;
    }
    held();
    const unread = await printObligations(defaults.obligations, { cwd, env: ctx.env }, out);
    first ??= unread;
    if (first !== undefined) stop(first);
    return 0;
  }

  const now = (deps.now ?? (() => new Date()))();
  const sleep = deps.sleep ?? ((ms: number) => Bun.sleep(ms));
  const readRetry: RetryOpts = {
    delaysMs: READ_DELAYS_MS,
    maxWaitMs: READ_MAX_WAIT_MS,
    sleep,
    jitter: deps.jitter ?? Math.random,
    onRetry: (waitMs, attempt) => warn(`WARN the gateway rate-limited a receipt read; retry ${attempt}/${READ_DELAYS_MS.length} in ${Math.round(waitMs / 1000)}s`),
  };
  const doctrine = { file: hostedName, read: () => read };
  const legs: Record<TicketedLeg, () => Promise<unknown>> = {
    profile: async () => {
      const profiles = gateProfilesOf(pulled.bundle.profiles);
      const listing = await readListing({ ep, issue: route.key, sleep, readRetry });
      assertValidListing(route.key, listing.invalid, "judge gates fail-open", "running 'eris gate ci'");
      const decodedRows = listing.receipts.map((row) => unwrap(decodeListedReceipt(row, route.key)));
      if (listing.proseCutoverAt !== undefined && parseTimestampNs(listing.proseCutoverAt) === null) {
        return stop({
          slug: "gate-contract-mismatch",
          what: `prose_cutover_at on ${route.key} is not a valid ISO-8601 timestamp`,
          fix: "Update eris ('eris update'); if it persists, the gateway and this client disagree on the gates contract.",
          docs: "docs/ERRORS.md#gate-contract-mismatch",
          exit: 3,
        });
      }
      const ordered = decodedRows
        .map((d, idx) => ({ d, idx }))
        .filter(({ d }) => d.receipt.issue === route.key)
        .sort((a, b) => (a.d.atNs < b.d.atNs ? -1 : a.d.atNs > b.d.atNs ? 1 : a.idx - b.idx));
      const orderedReceipts: GateReceipt[] = [];
      const receiptAt = new Map<GateReceipt, string>();
      const artifactBytes = new Map<GateReceipt, Uint8Array | null>();
      for (const { d } of ordered) {
        const r = d.receipt;
        orderedReceipts.push(r);
        receiptAt.set(r, d.at);
        if (r.gate !== "understand-scope" || r.verdict === "SKIPPED") continue;
        const inlineTexts = verifiedScopeTexts(r, route.key);
        if (parseProfileLines(evidenceLines(inlineTexts)).length > 0) continue;
        const bytes = await recordedBytes(ep, g, cwd, route.key, r.artifact, readRetry);
        artifactBytes.set(r, bytes);
      }
      const resolved = resolveCiProfile({
        issue: route.key,
        policy: posture?.policy,
        profiles,
        receipts: orderedReceipts,
        receiptAt,
        artifactBytes,
        proseCutoverAt: listing.proseCutoverAt,
        requireMandate: listing.mandateActive === true,
      });
      if (resolved.missing !== undefined) {
        const origin =
          resolved.missing.source === "default"
            ? "the hosted posture's profile_default"
            : resolved.missing.source === "understand-scope"
              ? "the issue's understand-scope profile"
              : "the hosted posture's escalated profile";
        return stop({
          slug: "gate-profile-unknown",
          what: `${origin} ${resolved.missing.name}: no such profile in the org's policy`,
          fix: `Name one of: ${Object.keys(profiles).sort().join(", ") || "(none)"}.`,
          docs: "docs/ERRORS.md#gate-profile-unknown",
          exit: 2,
        });
      }
      return checkGates({
        ep,
        issue: route.key,
        gates: resolved.require,
        forbid: resolved.forbid,
        listing,
        cwd,
        g,
        out,
        warn,
        sleep,
        readRetry,
        writeRetry: readRetry,
        doctrine,
        applyModes: true,
        profile: resolved.name,
        profiles: resolved.profiles,
        readOnly: true,
        ...(defaults.reviews !== undefined ? { reviews: defaults.reviews } : {}),
        ...(defaults.changeImpact !== undefined ? { changeImpact: defaults.changeImpact } : {}),
        registry,
        head: { headSha: pr.head.sha, base: pr.base.sha, branch: pr.head.ref, ...(pr.number !== undefined ? { landing: { tip: pr.base.sha, registry } } : {}), ...(repo !== undefined ? { repo } : {}) },
        now,
        ...(pr.number !== undefined || repo !== undefined
          ? { asks: { ...(pr.number !== undefined ? { pr: pr.number } : {}), ...(repo !== undefined ? { repo, repoTrusted: true } : {}) } }
          : {}),
      });
    },
    monotone: () =>
      judgeMonotone({
        cwd,
        base: pr.base.sha,
        headRev: pr.head.sha,
        registry,
        registryExplicit,
        issue: route.key,
        g,
        out: (l) => out(`@monotone\t${l}`),
        err: warn,
        signoff: (issue) =>
          humanSignoff({ ep, g, cwd, readRetry, reviews: defaults.reviews, head: { headSha: pr.head.sha, base: pr.base.sha, ...(repo !== undefined ? { repo } : {}) } }, issue, "surface-widen"),
      }),
    unlock: () =>
      checkUnlock({
        ep,
        issue: route.key,
        action: "merge",
        base: pr.base.sha,
        ...(repo !== undefined ? { repo } : {}),
        ...(defaults.changeImpact !== undefined ? { changeImpact: defaults.changeImpact } : {}),
        headSha: pr.head.sha,
        ...(pr.head.ref !== undefined ? { headBranch: pr.head.ref } : {}),
        ...(pr.labels !== undefined ? { labels: pr.labels.map((l) => l.name) } : {}),
        ...(pr.number !== undefined ? { pr: pr.number, prHeadVerified: true } : {}),
        registry,
        registryExplicit,
        cwd,
        g,
        doctrine: { file: hostedName, read },
        ...(defaults.reviews !== undefined ? { reviews: defaults.reviews } : {}),
        now,
        readRetry,
        out,
        warn,
      }),
  };
  let first: ContractFailure | undefined;
  for (const leg of ["profile", "monotone", "unlock"] as const) {
    if (!route.legs.includes(leg)) {
      out(`@ci\t${leg}\tskipped`);
      continue;
    }
    let failed: ContractFailure | undefined;
    try {
      await legs[leg]();
    } catch (e) {
      if (!(e instanceof GateFailure)) throw e;
      failed = e.failure;
    }
    held();
    out(`@ci\t${leg}\t${failed === undefined ? "pass" : "fail"}`);
    first ??= failed;
  }
  held();
  const unread = await printObligations(defaults.obligations, { cwd, env: ctx.env }, out);
  first ??= unread;
  if (first !== undefined) stop(first);
  return 0;
}
