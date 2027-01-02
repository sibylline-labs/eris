/**
 * gate.ts — `eris gate record | skip | check | ci` (plus any distribution subcommands): the command
 * line, read from `gateRows(defaults)`, handed to the engines (record.ts, check.ts, unlock.ts,
 * ci-verb.ts) over the gates client.
 *
 * Every failure below the command line is one thrown `GateFailure`, caught once here and written as its
 * slugged block, so the exit code is the failure's own (2 for a wrong command line, 3 for anything the
 * verb needs that is missing or does not hold). A missing required flag, or two flags that exclude
 * each other, is refused before anything is read, exit 1.
 *
 * Auth and host come from `eris login` (the org this directory acts as); no eris.yaml is needed. With
 * the org's policy pulled, `--doctrine` and `--profiles` default to its verified tree, its bundle sha
 * rides every receipt call, and a reply marking it stale prints one WARN naming `eris doctrine pull`.
 * An edited tree fails `doctrine-local-modified` before anything is sent.
 */

import { homedir } from "node:os";
import { resolve } from "node:path";
import {
  COPY_MAX_BYTES,
  type ContractFailure,
  GATE_LOWER_IMPACT_VERB,
  GATE_REVIEW_EFFORTS,
  GATE_USER_IMPACTS,
  GATE_VERDICTS,
  type GateReviewEffort,
  type GateUserImpact,
  type GateVerdict,
  type GatesEndpoint,
  isBlankGrant,
  isValidTargetRepo,
  listReceipts,
  readDoctrineFile,
  readProfiles,
  type RetryOpts,
  retryRateLimited,
  sameActor,
  UNLOCK_ACTIONS,
} from "eris/gates-contract";
import { CliExit, groupArgs, readArgs, renderFailureBlock, type Row, type VerbContext, type VerbHandler } from "../../src/cli/plugin";
import { detectRuntimeSession, resolveActor } from "./actor";
import { FINAL_GATES, targetRoot } from "./artifact";
import { owedWarning, readBurdenRubric } from "./burden";
import { checkGates, grandfatheredRow, listingReceiptsWithAt } from "./check";
import { assertValidListing, GateFailure, precondition, stop, unwrap, usage } from "./failure";
import { type Git, liveGit, memoReads, originSlug } from "./git";
import { ingressEvidence, isFloorGate, parseReplacesLines, refuseBelowFloor, replacesEvidence } from "./impact";
import { DEFAULT_GATE_SUBCOMMAND_ROWS, type GateDefaults, type GateRows, gateRows, type PulledTree, type ReceiptLink, type ResolvedGateActor } from "./index";
import { readLadder } from "./ladder";
import type { UnlockAction } from "./ledger";
import { resolveMandateRecord, resolveMandateSkip } from "./mandate";
import { type EvidenceInput, pinArtifact, readReviewReportFile, recordGate, skipGate, timedStep, validateRecordPreflight, type WriteRun } from "./record";
import { evidenceLines } from "./shape";
import { storeEndpoint } from "./store";
import { discoverPathsSurfaces } from "./surfaces";
import { checkUnlock, PRINTABLE_ASCII } from "./unlock";

/** What the network, the clock and the waits are in a test; the process's own when absent. */
export interface GateDeps {
  readonly home?: string;
  readonly cwd?: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => Date;
  /** How a wait is slept (a 429 retry, an `--expect` re-read). */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly jitter?: () => number;
  /** The `--expect` re-read waits (default about 31 s across 8 reads). */
  readonly expectDelaysMs?: ReadonlyArray<number>;
}

const NO_ORG_POLICY = "(no org policy pulled)";

function gateUsage(defaults: GateDefaults): string {
  const defaultSubs: Record<string, { readonly row: Row; readonly usageLine?: string | undefined }> = {
    monotone: { row: DEFAULT_GATE_SUBCOMMAND_ROWS["gate monotone"] },
    schema: { row: DEFAULT_GATE_SUBCOMMAND_ROWS["gate schema"] },
    "linear-review": { row: DEFAULT_GATE_SUBCOMMAND_ROWS["gate linear-review"] },
    parity: { row: DEFAULT_GATE_SUBCOMMAND_ROWS["gate parity"] },
  };
  const extra = Object.entries({ ...defaultSubs, ...(defaults.subcommands ?? {}) }).map(([sub, def]) =>
    def.usageLine !== undefined ? `  ${def.usageLine}` : `  ${sub.padEnd(7)} ${def.row.usage ?? ""}\n                          ${def.row.summary}`,
  );
  return `Usage: eris gate <command>

Gate receipts: one gate-receipt@v2 comment per gate run on a tracker issue,
written by 'record' and 'skip' and read back by 'check'.

Commands:
  record <gate> --issue <KEY> [--verdict PASS|AMENDED|BLOCKING] (--artifact <path> | --review-report <file>...)
                          Hash the artifact and append the receipt comment
  skip   <gate> --issue <KEY> --reason <why> (--authorized <grant> | --mandate <handle>) --artifact <path>
                          Append a SKIPPED receipt naming the grant or mandate behind it
  check  --issue <KEY> --gates <a,b,...> | --profile <name> [--expect <id,...>] [--ids]
                          Exit 3 unless every gate's latest receipt passes
  check  --issue <KEY> --unlock merge|deploy|effect [--base <ref>]
                          Exit 3 unless the one-way action is unlocked or human-signed
${extra.length > 0 ? `${extra.join("\n")}\n` : ""}  ci     [--event <file>] [--registry <path>]
                          The required PR check under the org's hosted policy
                          (GET-only: it records nothing)

Receipts are written and read through the gateway's gate-receipt routes,
signed in with 'eris login' (run it once per machine; ERIS_YAKS_TOKEN, a sib_
service token, wins when set). Host: ERIS_YAKS_URL, else the login's url, else
the gateway default. No eris.yaml is needed. See docs/GATE.md.
`;
}

type Sub = "gate record" | "gate skip" | "gate check";
const line = (rows: GateRows, path: Sub) => `eris ${path} ${rows[path].usage}`;

const recordUsage = (rows: GateRows) => `Usage: ${line(rows, "gate record")}

Store one gate-receipt@v2 record and append its comment to <KEY>: the
verdict's template, then the store's footer naming the record. 'eris gate
check' reads the record, never the comment. The body is always rendered from
the receipt; no flag takes comment text.

  <gate>         The gate's kebab-case name (plan-review, posture-check, ...)
  --issue        The issue key (ABC-123)
  --verdict      PASS, AMENDED or BLOCKING (a skip is 'eris gate skip'; optional
                 with --review-report, which derives PASS or BLOCKING from the
                 report's findings and actor binding)
  --artifact     The file the gate judged; its sha256 is recorded, and 'check'
                 fails a PASS/AMENDED receipt whose artifact has since changed.
                 Required unless --review-report is passed (defaults to the first report).
                 Inside a git checkout with a hosted origin it is recorded as
                 repo + branch + commit sha + repo-relative path, so 'check'
                 finds it from any directory; an in-repo artifact that is not
                 committed at HEAD and pushed to origin is refused ('commit and
                 push first', exit 3). Other files stay file artifacts.
                 PASS/AMENDED also carry a gzip copy of its bytes in the record
                 (up to 48 KiB encoded; none when the secret scan matches, with
                 a WARN naming the rule), which 'check' re-hashes once the file
                 itself is gone
  --rubric       A rubric the gate applied (name@version); repeat for several
  --doctrine     A doctrine file; its active posture is snapshotted (default:
                 the org's pulled doctrine.md, when one is pulled)
  --impact       The user-impact class: U0, U1, U2 or U3. A build that computes
                 the change's class refuses a lower one with no human grant
  --base         The ref such a build measures the change from (origin/main), and
                 the ref understand-scope counts crossed surfaces from
  --authorized   The human grant behind this receipt ('<name> asked: ...').
                 Lowering a U2/U3 class takes this or a mandate. Beside
                 --mandate, recorded as context; the stamp authorizes.
  --mandate      A mandate handle (mnd_<org>_<secret>), presented from a
                 session:<id> actor: the gateway spends one use and stamps
                 gate-receipt@v3. It covers a door sign-off (door-signoff with
                 --evidence 'door: <door>', remediate, surface-widen,
                 bleed-reducing), a stale review (--evidence
                 'door: review-stale:<gate>'), a refuted finding on
                 --review-report, or else the class --impact names. All but the
                 last need a direct passkey root. ERIS_MANDATE is read only for
                 a refuted finding, when --authorized is absent
  --why          Why this receipt was recorded, appended as a 'why: <reason>'
                 text evidence line (sanitized single-line; rejected if empty
                 or secret-bearing). When omitted on a merge commit (2+
                 parents) for a gate the issue already has a receipt for,
                 auto-infers 'why: main-merge (<12-hex HEAD sha>)'
  --evidence     One text evidence line; repeat for several. A passing
                 understand-scope that crosses more than 3 surfaces of
                 .claude/surfaces.yml, by the branch's changes or a
                 'surfaces: <name>, ...' line, is refused without a
                 'carve-override: <why>' line
  --log, --test-run, --e2e
                 A text file (at most 16 KiB) carried inline with its sha256
  --review-report
                 A review-report@1 file (YAML frontmatter + prose body, no
                 verdict key); validated, frontmatter stored in the record,
                 prose and findings summary rendered to the comment
  --screenshot, --video
                 An image (.png .jpg .jpeg .gif .webp) or video (.mp4 .webm
                 .mov), at most 25 MiB, uploaded to the store's private asset
                 storage; 'check' re-reads the stored asset's digest
  --actor        Who ran the gate (default: the Claude Code or OpenCode
                 session, else git's user.email; refused with --review-report
                 and whenever it differs from an active runtime session)
  --no-comment   Store the receipt without posting a Linear receipt comment
                 (sends no_comment: true on POST /v1/gates/receipts). 'eris
                 gate check' reads the stored receipt and still passes

stdout: the new comment's id (or stored receipt id with --no-comment).
`;

const skipUsage = (rows: GateRows) => `Usage: ${line(rows, "gate skip")}

Append one SKIPPED comment to <KEY> that records why the gate is not run, the
grant behind the decision, and who recorded it. Pass --authorized, or present a
signed mandate handle (--mandate or ERIS_MANDATE, which the gateway spends one
use of and stamps as gate-receipt@v3). Without either, nothing is sent (exit 2).
'check' counts the skip as satisfied, except toward the user-impact floor: a
skipped requirement never meets it.

  <gate>         The gate not run (sdk-check, e2e, ...)
  --issue        The issue key (ABC-123)
  --reason       Why the gate is not run (12 characters or more)
  --authorized   The grant: a human one ('<name> asked: <request>'), recorded
                 as given; exactly doctrine:<posture>, which needs --doctrine
                 and holds only when that posture sets gates.<gate>: off; or
                 exactly repo:no-eris-yaml for define-future in a git repo with
                 no root eris.yaml (exit 3 otherwise). A grant starting
                 'doctrine' or 'repo' in any other spelling is refused (exit 3).
                 Beside --mandate, recorded as context; the stamp authorizes.
  --mandate      A mandate handle (mnd_<org>_<secret>; else ERIS_MANDATE when
                 --authorized is absent). Presented from a session:<id> actor;
                 the gateway spends one use and stamps gate-receipt@v3.
  --artifact     The file the skip is about (a plan, say); its sha256 is recorded
  --doctrine     A doctrine file (the 'eris doctrine check' format; default:
                 the org's pulled doctrine.md)
  --impact       The user-impact class: U0, U1, U2 or U3
  --actor        Who recorded the skip (default: as for 'record')

stdout: the new comment's id.
`;

const checkUsage = (rows: GateRows) => `Usage: ${line(rows, "gate check")}

Read <KEY>'s receipts and print one line per gate, '<gate>\\t<status>\\t<verdict>'.
The latest receipt per gate (by the store's time) decides: missing,
bad-digest (evidence no longer matches its sha256), blocking (a BLOCKING
verdict, a failing review report, or review-report evidence in a build with no
registered review skills), review-stale (the review skill or vocabulary moved on
main or could not be verified, with no human grant), unresolved (the artifact's
repo has no checkout here or in ~/.eris/clones.json) or drift (artifact or
review target changed after PASS/AMENDED; when the artifact cannot be read at
all, a carried copy that still re-hashes passes instead) or unauthorized-skip (a
SKIPPED with no grant) or doctrine-stale (a doctrine skip the active posture no
longer bears out) exit 3; pass, skipped and deferred exit 0.

Naming final-gates or user-impact also checks the user-impact floor and prints
'@floor\\t<pass|unmet|unclassified>\\t<class>': each requirement of the issue's
class (U1 revert-path; U2 + zero-downtime, e2e; U3 + rollback-rehearsal) needs
a passing receipt for the gate of that name, and prints as its own gate row
before '@floor'. SKIPPED never meets the floor. Then '@door\\t<rung>\\t<class>'.
An issue whose receipts declare an ingress ('ingress: <name>') also prints a
first-contact row: deferred here until it passes, and owed by --gates deployed.
An issue with a remediate receipt prints '@remediate\\t<ok|pending|violated|hand-off>\\tround <n>/<max>':
violated (broken actor separation, reused launch head, or a remediation diff
widening a surface) and hand-off (max_rounds reached without a human-granted
remediate PASS) exit 3; ok and pending exit 0.

  --gates        The gates to check, comma-separated
  --profile      Check the gates a work profile requires instead (built in:
                 spine, deep; else the org's pulled profiles.yaml); exactly
                 one of --gates, --profile and --unlock
  --profiles     A YAML map of profile name to gate list, read instead. An
                 entry may be '{ require: [...], forbid: [...] }': a forbidden
                 gate prints '<gate>\\tabsent\\t-', or '<gate>\\tforbidden\\t<verdict>'
                 (exit 3) when any receipt for it is on the issue
  --unlock       Evaluate one-way unlock for merge, deploy or effect against
                 .claude/surfaces.yml at the merge-base of --base (default
                 origin/main) and HEAD; exclusive with --gates, --profile and
                 --burden. --target <owner/repo> is required for deploy;
                 --effect-kind <kind> for effect; --announce records
                 unlocked-<action> receipts when the action unlocks
  --registry     The surfaces registry path for --unlock and the tier-1 reviews (default .claude/surfaces.yml)
  --target       For --unlock deploy: owner/repo of the deployed system
  --effect-kind  For --unlock effect: the effect kind
  --announce     For --unlock: record unlocked-<action> receipts on crossed ledgers
  --ladder       The door-class ladder (default: the build's, else none: U0/U1
                 at R2, U2/U3 at R1). The class is the U-class crossing each
                 --burden surface, its rung the ladder's, raised by the active
                 posture's lifts when the latest bleed-reducing receipt passes,
                 then capped by its ceilings (and U3 never above R1). R0 exits 3
                 unless a door-signoff receipt passes with a human --authorized
                 grant; R1 (human after) and R2 (auto) pass
  --doctrine     The doctrine file (default: the org's pulled doctrine.md; none
                 pulled: no doctrine, so no gate is skipped). With --profile,
                 each gate's mode comes from its active posture: an 'off' gate
                 with no receipt gets a SKIPPED recorded by
                 doctrine:<posture>@<hash>, a 'once-at-end' gate reads
                 'deferred' until final-gates is checked, and define-future with
                 no receipt in a git repo with no root eris.yaml gets a SKIPPED
                 recorded by repo:no-eris-yaml. Any doctrine or repo:no-eris-yaml
                 skip counts only while that condition still holds (else
                 doctrine-stale, exit 3). On a floor check (final-gates,
                 user-impact, or --profile), the posture's
                 policy.user_impact[class] also raises the floor
  --expect       Comment ids 'eris gate record' printed. The store's reads lag
                 its writes, so check re-reads (about 30 s) until one listing
                 holds every id, and exits 3 (gate-receipt-unseen) if none does
  --ids          Append each gate row's matched receipt comment id (or '-') as
                 a 4th TSV column ('<gate>\\t<status>\\t<verdict>\\t<id>'), so
                 callers can rebuild --expect without listing comments.
                 Meta rows (@floor, @door, @asks, burden, ...) are unchanged.
                 Cannot be used with --unlock
  --burden       A rubric YAML ('surfaces:' map of surface to evidence kinds).
                 The paths changed since --base resolve to surfaces through
                 discover.paths; check prints 'burden\\t<pass|unmet>\\t<kinds>'
                 and exits 3 unless the passing receipts carry every kind those
                 surfaces require
  --base         The ref the change forked from (origin/main): what --burden,
                 --unlock, the frontend roots and a computed impact measure, and
                 where the commits a final-gates receipt may name start
  --pr           With a terminal gate (final-gates): also read the open
                 blocking asks bound to this pull request number. With
                 --unlock: verify HEAD matches the PR head via gh and --base
                 is on the branch it targets (refusing otherwise), bind
                 external PR-scoped review gates (linear-review) to this PR
                 (required when linear-review sits in the bar), and name the
                 PR in a linear-review dispatch row
  --asks         Read the asks whatever the gates, and print the result as one
                 JSON line ('{"asks":{...}}') after the rows
  --dry-run      Observe only: with --profile, a gate the posture sets 'off' (or
                 define-future in a repo with no root eris.yaml) prints
                 '<gate>\\tskipped\\t<reason>' and passes, and no SKIPPED receipt
                 is recorded. Refused with --unlock (omit --announce to observe
                 --unlock without writing)
  --effort       Minimum effort required of review-report@1 evidence
                 (low, medium, high, xhigh or max)
  --repo         Expected <owner>/<repo> slug to bind review-report@1 target.repo
                 (and --pr asks context) on standalone --gates/--profile checks
                 without affecting cross-repo checks when omitted; with --unlock,
                 must match the checkout's hosted origin
  --head-sha     PR head commit sha to check review-report@1 targets, the branch
                 a final-gates receipt was recorded on, or --unlock against
                 (default: checkout HEAD of the target repo)
  --diff-sha256  PR diff sha256 to check review-report@1 targets against
                 (default: merge-base diff to the target head)

Naming final-gates also reads the issue's open blocking asks and prints
'@asks\\t<clear|open>\\t<n>' last: any open blocking ask exits 3, named on
stderr. An asks API that cannot be read exits 3 (asks-store-unreachable,
asks-store-forbidden, asks-contract-mismatch, asks-rate-limited): it is
never read as no asks.
`;

/** Refuse the command line before anything is read: the block, exit 1. */
function refuse(rows: GateRows, ctx: VerbContext, what: string, path: Sub): never {
  ctx.stderr.write(renderFailureBlock({ slug: "gate-usage", what, fix: `usage: ${line(rows, path)}`, docs: "docs/ERRORS.md#gate-usage" }, ctx.erisDir));
  throw new CliExit(1);
}

function required(rows: GateRows, ctx: VerbContext, path: Sub, missing: readonly string[]): void {
  if (missing.length > 0) refuse(rows, ctx, `${path}: missing ${missing.join(", ")}`, path);
}

/** Everything a sub-verb shares: the context, the pulled tree (or null), and how to reach the store. */
export interface Verb {
  readonly ctx: VerbContext;
  readonly deps: GateDeps;
  readonly cwd: string;
  readonly home: string;
  readonly g: Git;
  readonly now: Date;
  readonly pulled: PulledTree | null;
  readonly extraSecretRules: GateDefaults["extraSecretRules"];
  readonly endpoint: () => Promise<GatesEndpoint>;
  readonly retry: (delaysMs: ReadonlyArray<number>, maxWaitMs: number, onRetry?: (waitMs: number, attempt: number) => void) => RetryOpts;
}

/** Fallback waits (ms) across 3 retries when a 429 on a write carries no `Retry-After`; at most 15 s each. */
export const RECORD_RETRY_DELAYS_MS: ReadonlyArray<number> = [1000, 2000, 4000];
export const RECORD_RETRY_MAX_WAIT_MS = 15_000;
/** Fallback waits (ms) across 5 retries of a receipt read: about 95 s; at most 60 s each. */
export const CHECK_RATE_LIMIT_DELAYS_MS: ReadonlyArray<number> = [5000, 10_000, 20_000, 30_000, 30_000];
export const CHECK_RATE_LIMIT_MAX_WAIT_MS = 60_000;

/** What a sub-verb shares; `issue` is the one it names, which a build that scopes policy resolves the tree by. */
export async function verbFor(ctx: VerbContext, defaults: GateDefaults, deps: GateDeps, issue?: string): Promise<Verb> {
  const cwd = deps.cwd ?? process.cwd();
  const home = deps.home ?? ctx.env.HOME ?? homedir();
  let pulled: PulledTree | null = null;
  if (defaults.pulled !== undefined) {
    const p = await defaults.pulled(ctx, { cwd, home, issue, inFlight: true });
    if (!p.ok) stop(p.failure);
    pulled = p.value;
  }
  let ep: GatesEndpoint | undefined;
  const sleep = deps.sleep ?? ((ms: number) => Bun.sleep(ms));
  const jitter = deps.jitter ?? Math.random;
  return {
    ctx,
    deps,
    cwd,
    home,
    g: liveGit(ctx.env),
    now: (deps.now ?? (() => new Date()))(),
    pulled,
    extraSecretRules: defaults.extraSecretRules,
    endpoint: async () =>
      (ep ??= await storeEndpoint({
        home,
        env: ctx.env,
        cwd,
        fetch: deps.fetch,
        policySha: pulled?.bundleSha,
        onStale: (live) =>
          ctx.stderr.write(`WARN this machine's copy of the org's policy is not the live one${live !== null ? ` (live bundle ${live})` : ""}: run 'eris doctrine pull'\n`),
      })),
    retry: (delaysMs, maxWaitMs, onRetry) => ({ delaysMs, maxWaitMs, sleep, jitter, onRetry }),
  };
}

/** The doctrine a verb reads: its `--doctrine`, else the pulled tree's. A flag naming the org's own policy means the resolved one. */
export function doctrineFileOf(pulled: PulledTree | null, flag: string | undefined, cwd: string): string | undefined {
  if (flag === undefined || pulled?.owns?.(resolve(cwd, flag)) === true) return pulled?.doctrineFile;
  return flag;
}

const rateLimitNote = (progress: (line: string) => void) => (waitMs: number, attempt: number) =>
  progress(`gate record: rate-limited (attempt ${attempt}), retrying in ${Math.ceil(waitMs / 1000)}s...`);

export const writeRun = async (v: Verb, g = v.g): Promise<WriteRun> => {
  const progress = (line: string) => v.ctx.stderr.write(`${line}\n`);
  return {
    ep: await timedStep({ progress }, "the gateway endpoint (credentials and discovery)", () => v.endpoint()),
    g,
    cwd: v.cwd,
    now: v.now,
    pulled: v.pulled,
    retry: v.retry(RECORD_RETRY_DELAYS_MS, RECORD_RETRY_MAX_WAIT_MS, rateLimitNote(progress)),
    progress,
    extraSecretRules: v.extraSecretRules,
  };
};

/**
 * Resolve actor through `defaults.resolveActor` when supplied, else public `resolveActor`.
 * Inside an active runtime session (`CLAUDE_CODE_SESSION_ID` or `OPENCODE_SESSION_ID`), refuses
 * ambiguous dual-session environments, refuses any `--actor` that differs from the runtime session,
 * canonicalises matching spellings to the live session identity, and verifies any custom
 * `defaults.resolveActor` still resolves to the active runtime session.
 */
export async function resolveActorWith(defaults: GateDefaults, input: { readonly flag?: string | undefined; readonly g: Git; readonly cwd: string }): Promise<ResolvedGateActor> {
  const detected = detectRuntimeSession(input.g.env);
  if (detected.kind === "ambiguous") {
    precondition(
      "gate-actor-override",
      "both CLAUDE_CODE_SESSION_ID and OPENCODE_SESSION_ID are set without a single active runtime marker",
      "Unset the inherited session variable so exactly one runtime session is active, then re-run.",
    );
  }
  const live = detected.kind === "claude" || detected.kind === "opencode" ? detected.actor : undefined;
  let flag = input.flag;
  if (flag !== undefined) {
    const trimmed = flag.trim();
    if (live !== undefined) {
      if (isBlankGrant(trimmed) || !sameActor(trimmed, live)) {
        precondition(
          "gate-actor-override",
          "--actor cannot differ from the active runtime session",
          "Omit --actor to record as the active runtime session, or run the command from the actor's own session.",
        );
      }
      flag = undefined;
    } else if (isBlankGrant(trimmed)) {
      usage("--actor is blank", "Pass a non-empty actor identity or omit --actor.");
    }
  }
  if (defaults.resolveActor !== undefined) {
    const resolved = await defaults.resolveActor({ flag, cwd: input.cwd, env: input.g.env });
    if (live !== undefined && (isBlankGrant(resolved.actor) || !sameActor(resolved.actor, live))) {
      precondition(
        "gate-actor-override",
        `resolved actor ${resolved.actor || "(blank)"} does not match the active runtime session ${live}`,
        "Fix the distribution resolveActor hook so active runtime sessions resolve to the live session identity.",
      );
    }
    return resolved;
  }
  return resolveActor({ ...input, flag });
}

/** Optional INFO-line suffix and mismatch notification for a `ReceiptLink`. */
export function linkNote(link: ReceiptLink | null, res: { readonly linkUrl?: string | undefined; readonly linkMismatch?: true | undefined; readonly recordSha256?: string | undefined }): string {
  if (link === null || res.linkUrl === undefined) return "";
  if (res.linkMismatch === true) link.onMismatch?.(res.linkUrl, res.recordSha256);
  return link.note !== undefined ? link.note(res.linkUrl) : "";
}

function verdictOf(raw: string): GateVerdict {
  return (GATE_VERDICTS as readonly string[]).includes(raw) ? (raw as GateVerdict) : usage(`--verdict ${raw}: not PASS, AMENDED or BLOCKING`, "Pass --verdict PASS|AMENDED|BLOCKING.");
}

function impactOf(raw: string | undefined): GateUserImpact | undefined {
  if (raw === undefined) return undefined;
  return (GATE_USER_IMPACTS as readonly string[]).includes(raw) ? (raw as GateUserImpact) : usage(`--impact ${raw}: not a user-impact class`, "Pass --impact U0, U1, U2 or U3.");
}

function effortOf(raw: string | undefined): GateReviewEffort | undefined {
  if (raw === undefined) return undefined;
  return (GATE_REVIEW_EFFORTS as readonly string[]).includes(raw) ? (raw as GateReviewEffort) : usage(`--effort ${raw}: not a review effort`, "Pass --effort low, medium, high, xhigh or max.");
}

const FILE_EVIDENCE = ["log", "test-run", "e2e", "review-report", "screenshot", "video"] as const;

function copyWarn(v: Verb, artifact: string, res: Awaited<ReturnType<typeof recordGate>>): void {
  if (res.copied === "not-text") v.ctx.stderr.write(`WARN ${artifact}: no copy carried: not UTF-8 text (or binary), so the secret scan cannot read it; check needs the live file\n`);
  if (res.copied === "secret") v.ctx.stderr.write(`WARN ${artifact}: no copy carried: the secret scan matched ${res.secretRules.join(", ")}; check needs the live file\n`);
  if (res.copied === "too-large") {
    const bound = res.receipt.evidence.some((e) => e.kind === "text" && "content" in e && e.content.startsWith("diff-rebuild: "));
    v.ctx.stderr.write(
      `WARN ${artifact}: no copy carried (encoded past ${COPY_MAX_BYTES} bytes); ${bound ? "check re-derives it from the recorded base and head" : "check needs the live file"}\n`,
    );
  }
  if (res.unboundDoorSignoff === true) {
    v.ctx.stderr.write(
      `WARN ${res.receipt.gate}: --artifact ${artifact} is not a committed git file at HEAD; 'eris gate check --unlock' rejects file artifacts as stale-head. Commit and push the note on the PR branch if this sign-off is for an unlock check.\n`,
    );
  }
}

/** Say, while it can be put right, that check will not be able to hold a final-gates receipt to its pull request's branch. */
function branchWarn(v: Verb, res: Awaited<ReturnType<typeof recordGate>>): void {
  const at = res.recordedAt;
  if (res.receipt.gate !== FINAL_GATES || res.receipt.verdict === "BLOCKING") return;
  if (at === undefined) {
    v.ctx.stderr.write(`WARN ${res.receipt.gate}: not recorded in a checkout with a hosted origin, so the receipt names no commit and check cannot hold it to a branch\n`);
    return;
  }
  if (at.branch === undefined) {
    v.ctx.stderr.write(`WARN ${res.receipt.gate}: HEAD is detached, so the receipt names no branch and check cannot hold it to one; check out the pull request's branch and record it again\n`);
  } else if (at.unsure.length > 0) {
    v.ctx.stderr.write(`WARN ${res.receipt.gate}: recorded as ${at.branch}; if the pull request's branch is ${at.unsure.join(" or ")}, track it, push, and record it again, or 'eris gate ci' reads the receipt as another branch's\n`);
  }
}

const storedNote = (sha: string | undefined) => (sha !== undefined ? `, stored record ${sha.slice(0, 12)}` : "");

async function runRecord(rows: GateRows, args: string[], ctx: VerbContext, defaults: GateDefaults, deps: GateDeps): Promise<number> {
  const a = readArgs(rows, "gate record", args, ctx, { help: recordUsage(rows) });
  if (a === null) return 0;
  const [gate = ""] = a.pos;
  const fl = a.flags;
  const reports = fl["--review-report"] ?? [];
  required(rows, ctx, "gate record", [
    ...(gate === "" ? ["<gate>"] : []),
    ...(fl["--issue"] === undefined ? ["--issue"] : []),
    ...(fl["--verdict"] === undefined && reports.length === 0 ? ["--verdict"] : []),
    ...(fl["--artifact"] === undefined && reports.length === 0 ? ["--artifact"] : []),
  ]);
  if (reports.length > 0 && fl["--actor"] !== undefined) {
    precondition(
      "gate-actor-override",
      "--actor cannot be passed with --review-report: a review report's recording actor is bound to the runtime session (or local user) that runs the command",
      "Run 'eris gate record <gate> --issue <KEY> --review-report <file>' from the reviewer's own session without --actor.",
    );
  }
  const say = { progress: (l: string) => ctx.stderr.write(`${l}\n`) };
  const v = await timedStep(say, "the org's pulled policy", () => verbFor(ctx, defaults, deps, fl["--issue"]));
  const verdict = fl["--verdict"] === undefined ? undefined : verdictOf(fl["--verdict"]);
  if (verdict === "SKIPPED") usage("gate record: --verdict SKIPPED is not recorded here", `A skip names its grant: ${line(rows, "gate skip")}`);
  const artifact = fl["--artifact"] ?? reports[0]!;
  const who = await timedStep(say, "the recording actor's identity", () => resolveActorWith(defaults, { flag: fl["--actor"], g: v.g, cwd: v.cwd }));
  const parsedReports = new Map<string, ReturnType<typeof readReviewReportFile>>();
  const readReportsOnce = () =>
    reports.map((p) => {
      let cached = parsedReports.get(p);
      if (cached === undefined) {
        cached = readReviewReportFile(v.cwd, p);
        parsedReports.set(p, cached);
      }
      return cached.report;
    });
  const impact = impactOf(fl["--impact"]);
  const given = fl["--evidence"] ?? [];
  const presented = resolveMandateRecord({
    flags: fl,
    env: ctx.env,
    gate,
    evidence: given,
    impact,
    issue: fl["--issue"]!,
    actor: who.actor,
    actorInfo: who.actorInfo,
    verdict,
    hasReports: reports.length > 0,
    readReports: readReportsOnce,
  });
  const link = defaults.receiptLink?.(ctx) ?? null;
  validateRecordPreflight(
    { gate, issue: fl["--issue"]!, actor: who.actor, authorized: fl["--authorized"], why: fl["--why"] },
    v.extraSecretRules,
  );
  const pinnedArtifact = await pinArtifact({ g: v.g, cwd: v.cwd, progress: say.progress }, artifact, { gate });
  const change =
    defaults.changeImpact !== undefined && (impact !== undefined || isFloorGate(gate))
      ? await timedStep(say, "the change-impact diff against the base", () => defaults.changeImpact!({ cwd: v.cwd, base: fl["--base"] ?? "origin/main", env: ctx.env }))
      : null;
  const waiverEvidence = refuseBelowFloor(impact, change, fl["--authorized"], {
    given,
    hasMandate: presented?.mode === "acceptance" && presented.verb === GATE_LOWER_IMPACT_VERB,
  });
  let addedReplaces: string[] = [];
  if (isFloorGate(gate) && (change?.replaces?.length ?? 0) > 0) {
    const givenDecl = parseReplacesLines(evidenceLines(given));
    if (!(givenDecl.noneDeclared && givenDecl.targets.size === 0)) {
      const ep = await v.endpoint();
      const listing = unwrap(await retryRateLimited(() => listReceipts(ep, fl["--issue"]!), v.retry(RECORD_RETRY_DELAYS_MS, RECORD_RETRY_MAX_WAIT_MS, rateLimitNote(say.progress))));
      assertValidListing(fl["--issue"]!, listing.invalid, "check prior replaces declarations fail-open", "running 'eris gate record'");
      const prior = listingReceiptsWithAt(listing.receipts, fl["--issue"]!);
      const priorForIssue = prior.receipts.filter((r) => r.issue === fl["--issue"]!);
      addedReplaces = replacesEvidence(change, given, priorForIssue, prior.receiptAt);
    }
  }
  const texts = [...given, ...waiverEvidence, ...(isFloorGate(gate) ? [...ingressEvidence(change, given), ...addedReplaces] : [])];
  const evidence: EvidenceInput[] = [
    ...texts.map((content): EvidenceInput => ({ kind: "text", content })),
    ...FILE_EVIDENCE.flatMap((kind) => (fl[`--${kind}`] ?? []).map((path): EvidenceInput => ({ kind, path }))),
  ];
  const res = await recordGate(await writeRun(v), {
    gate,
    issue: fl["--issue"]!,
    ...(verdict !== undefined ? { verdict } : {}),
    artifact,
    pinnedArtifact,
    rubrics: fl["--rubric"] ?? [],
    doctrine: doctrineFileOf(v.pulled, fl["--doctrine"], v.cwd),
    impact,
    authorized: fl["--authorized"],
    ...(fl["--why"] !== undefined ? { why: fl["--why"] } : {}),
    evidence,
    base: fl["--base"],
    ...(parsedReports.size > 0 ? { parsedReports } : {}),
    actor: who.actor,
    actorInfo: who.actorInfo,
    receiptLink: link,
    ...(fl["--no-comment"] === true ? { noComment: true } : {}),
    ...(presented?.mode === "acceptance" ? { mandate: presented.mandate, mandateVerb: presented.verb } : {}),
    ...(presented?.mode === "explicit"
      ? {
          mandate: presented.mandate,
          mandateEndorsement: { mode: "explicit" as const, finding: presented.finding, findingId: presented.findingId, scope: presented.scope },
        }
      : {}),
    ...(presented?.mode === "env"
      ? {
          mandateEndorsement: {
            mode: "env" as const,
            resolveMandate: presented.resolveMandate,
            finding: presented.finding,
            findingId: presented.findingId,
            scope: presented.scope,
          },
        }
      : {}),
  });
  ctx.stdout.write(`${res.commentId}\n`);
  copyWarn(v, artifact, res);
  branchWarn(v, res);
  if (res.owedLacking !== undefined && res.owedLacking.length > 0) {
    ctx.stderr.write(`${owedWarning(res.receipt.gate, res.owedLacking)}\n`);
  }
  if (addedReplaces.length > 0) {
    ctx.stderr.write(`WARN gate record: appended ${addedReplaces.join(", ")} (parity receipt now owed)\n`);
  }
  if (fl["--no-comment"] === true && res.commentPosted !== false) {
    ctx.stderr.write("WARN gate record: --no-comment requested, but the gateway did not confirm comment_posted: false (a Linear comment may have been posted)\n");
  }
  const stampNote = res.mandateStamped === true ? `, mandate stamped, record ${res.recordSha256?.slice(0, 12)}` : storedNote(res.recordSha256);
  const noCommentNote = res.commentPosted === false ? ", no Linear comment posted" : "";
  ctx.stderr.write(`INFO ✓ recorded ${res.receipt.gate} ${res.receipt.verdict} on ${res.receipt.issue} (artifact sha256 ${res.receipt.artifact.sha256.slice(0, 12)}${stampNote}${noCommentNote}${linkNote(link, res)})\n`);
  return 0;
}

async function runSkip(rows: GateRows, args: string[], ctx: VerbContext, defaults: GateDefaults, deps: GateDeps): Promise<number> {
  const a = readArgs(rows, "gate skip", args, ctx, { help: skipUsage(rows) });
  if (a === null) return 0;
  const [gate = ""] = a.pos;
  const fl = a.flags;
  required(rows, ctx, "gate skip", [...(gate === "" ? ["<gate>"] : []), ...(["--issue", "--reason", "--artifact"] as const).filter((k) => fl[k] === undefined)]);
  const v = await verbFor(ctx, defaults, deps, fl["--issue"]);
  const who = await resolveActorWith(defaults, { flag: fl["--actor"], g: v.g, cwd: v.cwd });
  const impact = impactOf(fl["--impact"]);
  if (defaults.changeImpact !== undefined && impact !== undefined) {
    const say = { progress: (l: string) => ctx.stderr.write(`${l}\n`) };
    const change = await timedStep(say, "the change-impact diff against the base", () => defaults.changeImpact!({ cwd: v.cwd, base: "origin/main", env: ctx.env }));
    refuseBelowFloor(impact, change, undefined, { forSkip: true });
  }
  const mandate = resolveMandateSkip({ flags: fl, env: ctx.env, gate, issue: fl["--issue"]!, actor: who.actor });
  const link = defaults.receiptLink?.(ctx) ?? null;
  const res = await skipGate(await writeRun(v), {
    gate,
    issue: fl["--issue"]!,
    reason: fl["--reason"]!,
    authorized: fl["--authorized"],
    artifact: fl["--artifact"]!,
    doctrine: doctrineFileOf(v.pulled, fl["--doctrine"], v.cwd),
    impact,
    actor: who.actor,
    actorInfo: who.actorInfo,
    receiptLink: link,
    ...(mandate !== undefined ? { mandate } : {}),
  });
  ctx.stdout.write(`${res.commentId}\n`);
  const note = mandate !== undefined ? `mandate stamped, record ${res.recordSha256?.slice(0, 12)}` : `authorized: ${res.receipt.authorized}`;
  ctx.stderr.write(`INFO ✓ recorded ${res.receipt.gate} SKIPPED on ${res.receipt.issue} (${note}${linkNote(link, res)})\n`);
  return 0;
}

/** A profile by name, or `gate-profile-unknown` naming the profiles there are. */
function profileGates(profiles: Readonly<Record<string, { readonly require: readonly string[]; readonly forbid: readonly string[] }>>, name: string) {
  const profile = Object.hasOwn(profiles, name) ? profiles[name] : undefined;
  return profile ?? usage(`--profile ${name}: no such profile`, `Name one of: ${Object.keys(profiles).sort().join(", ") || "(none)"}.`, "gate-profile-unknown");
}

function defaultLadder(defaults: GateDefaults, ctx: VerbContext): string | undefined {
  return typeof defaults.ladderFile === "function" ? defaults.ladderFile(ctx) : defaults.ladderFile;
}

async function runCheck(rows: GateRows, args: string[], ctx: VerbContext, defaults: GateDefaults, deps: GateDeps): Promise<number> {
  const a = readArgs(rows, "gate check", args, ctx, { help: checkUsage(rows) });
  if (a === null) return 0;
  const fl = a.flags;
  const list = (raw: string | undefined) => (raw ?? "").split(",").map((x) => x.trim()).filter((x) => x !== "");
  const repoFlag = fl["--repo"];
  if (repoFlag !== undefined && !isValidTargetRepo(repoFlag)) {
    refuse(rows, ctx, `gate check: --repo takes a hosted <owner>/<repo> slug, got '${repoFlag}'`, "gate check");
  }
  if (fl["--unlock"] !== undefined) {
    required(rows, ctx, "gate check", fl["--issue"] === undefined ? ["--issue"] : []);
    const action = fl["--unlock"];
    if (fl["--gates"] !== undefined || fl["--profile"] !== undefined || fl["--burden"] !== undefined) {
      refuse(rows, ctx, "gate check: --unlock is exclusive with --gates, --profile and --burden", "gate check");
    }
    if (fl["--ids"] === true) {
      refuse(rows, ctx, "gate check: --ids cannot be used with --unlock", "gate check");
    }
    if (fl["--dry-run"] === true) {
      refuse(rows, ctx, "gate check: --dry-run observes a --gates or --profile check; omit --announce to observe --unlock without writing", "gate check");
    }
    if (!(UNLOCK_ACTIONS as readonly string[]).includes(action)) refuse(rows, ctx, `gate check: --unlock ${action}: not merge, deploy or effect`, "gate check");
    const rawTarget = fl["--target"];
    const rawEffectKind = fl["--effect-kind"];
    const target = rawTarget?.trim();
    const effectKind = rawEffectKind?.trim();
    if (action === "deploy" && (rawTarget === undefined || target === undefined || isBlankGrant(rawTarget) || !PRINTABLE_ASCII.test(rawTarget))) {
      refuse(rows, ctx, "gate check: --unlock deploy needs --target <owner/repo> (the repo that owns the deployed system)", "gate check");
    }
    if (action === "effect" && (rawEffectKind === undefined || effectKind === undefined || isBlankGrant(rawEffectKind) || !PRINTABLE_ASCII.test(rawEffectKind) || !/[a-z0-9]/i.test(effectKind))) {
      refuse(rows, ctx, "gate check: --unlock effect needs --effect-kind <kind>", "gate check");
    }
    const unlockPr = fl["--pr"];
    if (unlockPr !== undefined && !/^[1-9][0-9]{0,9}$/.test(unlockPr)) refuse(rows, ctx, `gate check: --pr takes a pull request number, got '${unlockPr}'`, "gate check");
    const v = await verbFor(ctx, defaults, deps, fl["--issue"]);
    const g = memoReads(v.g);
    if (repoFlag !== undefined) {
      const origin = await originSlug(g, v.cwd);
      if (origin === null) {
        stop({
          slug: "gate-unlock-unresolved",
          what: `--repo ${repoFlag}: this checkout has no hosted origin to verify against`,
          fix: "Run check --unlock from a checkout whose origin points to the target repository.",
          docs: "docs/ERRORS.md#gate-unlock-unresolved",
          exit: 3,
        });
      }
      if (origin.toLowerCase() !== repoFlag.toLowerCase()) {
        stop({
          slug: "gate-unlock-unresolved",
          what: `expected repo ${repoFlag} does not match checkout origin ${origin}`,
          fix: "Run check --unlock from a checkout of the target repository.",
          docs: "docs/ERRORS.md#gate-unlock-unresolved",
          exit: 3,
        });
      }
    }
    const doctrineFile = doctrineFileOf(v.pulled, fl["--doctrine"], v.cwd);
    let doctrineRead = null;
    if (doctrineFile !== undefined) {
      const read = readDoctrineFile(doctrineFile);
      if (!read.ok) stop({ ...read.failure, fix: "Check the file's permissions, or pass --doctrine <path>." });
      if (read.value === null) {
        stop({
          slug: "doctrine-file-missing",
          what: `${doctrineFile}: doctrine file does not exist`,
          fix: "Check the path passed to --doctrine, or re-run 'eris doctrine pull'.",
          docs: "docs/ERRORS.md#doctrine-file-missing",
          exit: 3,
        });
      }
      doctrineRead = read.value;
    }
    const ep = await v.endpoint();
    if (v.pulled?.grandfathered !== undefined) ctx.stdout.write(`${grandfatheredRow(v.pulled.grandfathered)}\n`);
    const delays = CHECK_RATE_LIMIT_DELAYS_MS;
    const readRetry = v.retry(delays, CHECK_RATE_LIMIT_MAX_WAIT_MS, (waitMs, attempt) =>
      ctx.stderr.write(`WARN rate-limited the receipt read; retry ${attempt}/${delays.length} in ${Math.round(waitMs / 1000)}s\n`),
    );
    const who = fl["--announce"] === true ? await resolveActorWith(defaults, { flag: undefined, g: v.g, cwd: v.cwd }) : undefined;
    const link = fl["--announce"] === true ? (defaults.receiptLink?.(ctx) ?? null) : null;
    await checkUnlock({
      ep,
      issue: fl["--issue"]!,
      action: action as UnlockAction,
      base: fl["--base"] ?? "origin/main",
      ...(repoFlag !== undefined ? { repo: repoFlag } : {}),
      ...(fl["--head-sha"] !== undefined ? { headSha: fl["--head-sha"] } : {}),
      ...(unlockPr !== undefined ? { pr: Number(unlockPr) } : {}),
      registry: fl["--registry"] ?? ".claude/surfaces.yml",
      registryExplicit: fl["--registry"] !== undefined,
      ...(target !== undefined ? { target } : {}),
      ...(effectKind !== undefined ? { effectKind } : {}),
      expect: list(fl["--expect"]),
      expectDelaysMs: deps.expectDelaysMs,
      sleep: deps.sleep ?? ((ms: number) => Bun.sleep(ms)),
      cwd: v.cwd,
      g,
      doctrine: { file: doctrineFile ?? NO_ORG_POLICY, read: doctrineRead },
      ...(defaults.reviews !== undefined ? { reviews: defaults.reviews } : {}),
      ...(defaults.changeImpact !== undefined ? { changeImpact: defaults.changeImpact } : {}),
      now: v.now,
      readRetry,
      ...(who !== undefined
        ? {
            announce: {
              actor: who.actor,
              actorInfo: who.actorInfo,
              writeRetry: v.retry(RECORD_RETRY_DELAYS_MS, RECORD_RETRY_MAX_WAIT_MS),
              receiptLink: link,
              raiseAsk: defaults.raiseAsk,
            },
          }
        : {}),
      out: (l) => ctx.stdout.write(`${l}\n`),
      warn: (l) => ctx.stderr.write(`${l}\n`),
    });
    return 0;
  }

  required(rows, ctx, "gate check", [...(fl["--issue"] === undefined ? ["--issue"] : []), ...(fl["--gates"] === undefined && fl["--profile"] === undefined ? ["--gates or --profile"] : [])]);
  if (fl["--gates"] !== undefined && fl["--profile"] !== undefined) refuse(rows, ctx, "gate check: --gates and --profile are exclusive", "gate check");
  if (fl["--burden"] !== undefined && fl["--base"] === undefined) refuse(rows, ctx, "gate check: --burden needs --base", "gate check");
  const prFlag = fl["--pr"];
  if (prFlag !== undefined && !/^[1-9][0-9]{0,9}$/.test(prFlag)) refuse(rows, ctx, `gate check: --pr takes a pull request number, got '${prFlag}'`, "gate check");
  const v = await verbFor(ctx, defaults, deps, fl["--issue"]);
  const profile = fl["--profile"];
  let chosen = { require: list(fl["--gates"]) as readonly string[], forbid: [] as readonly string[] };
  if (profile !== undefined) {
    const profiles = readProfiles(fl["--profiles"] ?? v.pulled?.profilesFile);
    if (!profiles.ok) stop(profiles.failure);
    chosen = profileGates(profiles.value, profile);
  }
  const g = memoReads(v.g);
  const burdenFlag = fl["--burden"];
  const base = fl["--base"];
  const headSha = fl["--head-sha"];
  const burden =
    burdenFlag === undefined || base === undefined
      ? undefined
      : {
          rubric: readBurdenRubric(burdenFlag),
          crossing: async () => {
            if (headSha !== undefined && !/^[0-9a-f]{40}$/i.test(headSha)) {
              precondition(
                "gate-burden-unresolved",
                `--head-sha '${headSha.slice(0, 40)}' is not a full 40-hex commit sha`,
                'Pass the PR head\'s full sha: --head-sha "$(git rev-parse HEAD)".',
              );
            }
            let burdenCwd = v.cwd;
            if (repoFlag !== undefined) {
              const resolved = await targetRoot(g, v.cwd, repoFlag);
              if (resolved === null) {
                precondition(
                  "gate-burden-unresolved",
                  `--repo ${repoFlag}: no checkout of ${repoFlag} here or in ~/.eris/clones.json`,
                  "Run check --burden --repo from a checkout of that repository, or list its clone in ~/.eris/clones.json.",
                );
              }
              burdenCwd = resolved;
            }
            const normalizedHead = headSha?.toLowerCase();
            return defaults.burdenSurfaces !== undefined
              ? defaults.burdenSurfaces({ cwd: burdenCwd, base, ...(normalizedHead !== undefined ? { headSha: normalizedHead } : {}), env: g.env })
              : discoverPathsSurfaces(g, burdenCwd, base, normalizedHead);
          },
        };
  const doctrineFile = doctrineFileOf(v.pulled, fl["--doctrine"], v.cwd);
  const ladderFile = fl["--ladder"] !== undefined ? resolve(v.cwd, fl["--ladder"]) : defaultLadder(defaults, ctx);
  const doctrineRead = (file: string) => () => {
    const read = readDoctrineFile(file);
    if (!read.ok) stop({ ...read.failure, fix: "Check the file's permissions, or pass --doctrine <path>." });
    if (read.value === null) {
      stop({
        slug: "doctrine-file-missing",
        what: `${file}: doctrine file does not exist`,
        fix: "Check the path passed to --doctrine, or re-run 'eris doctrine pull'.",
        docs: "docs/ERRORS.md#doctrine-file-missing",
        exit: 3,
      });
    }
    return read.value;
  };
  const requiredEffort = effortOf(fl["--effort"]);
  const diffSha256 = fl["--diff-sha256"];
  const ep = await v.endpoint();
  if (v.pulled?.grandfathered !== undefined) ctx.stdout.write(`${grandfatheredRow(v.pulled.grandfathered)}\n`);
  const delays = CHECK_RATE_LIMIT_DELAYS_MS;
  const asksOrigin = prFlag !== undefined ? await originSlug(g, v.cwd) : null;
  await checkGates({
    ep,
    issue: fl["--issue"]!,
    gates: chosen.require,
    forbid: chosen.forbid,
    cwd: v.cwd,
    g,
    out: (l) => ctx.stdout.write(`${l}\n`),
    warn: (l) => ctx.stderr.write(`${l}\n`),
    expect: list(fl["--expect"]),
    expectDelaysMs: deps.expectDelaysMs,
    ...(fl["--ids"] === true ? { ids: true } : {}),
    sleep: deps.sleep ?? ((ms: number) => Bun.sleep(ms)),
    readRetry: v.retry(delays, CHECK_RATE_LIMIT_MAX_WAIT_MS, (waitMs, attempt) =>
      ctx.stderr.write(`WARN rate-limited the receipt read; retry ${attempt}/${delays.length} in ${Math.round(waitMs / 1000)}s\n`),
    ),
    writeRetry: v.retry(RECORD_RETRY_DELAYS_MS, RECORD_RETRY_MAX_WAIT_MS),
    burden,
    pulled: v.pulled,
    extraSecretRules: defaults.extraSecretRules,
    ...(doctrineFile !== undefined ? { doctrine: { file: doctrineFile, read: doctrineRead(doctrineFile) } } : {}),
    ladder: { read: () => (ladderFile === undefined ? null : readLadder(ladderFile)) },
    ...(defaults.changeImpact !== undefined ? { changeImpact: defaults.changeImpact } : {}),
    applyModes: profile !== undefined,
    ...(profile !== undefined ? { profile } : {}),
    ...(fl["--dry-run"] === true ? { readOnly: true as const } : {}),
    ...(defaults.reviews !== undefined ? { reviews: defaults.reviews } : {}),
    ...(requiredEffort !== undefined ? { requiredEffort } : {}),
    ...(headSha !== undefined || diffSha256 !== undefined || base !== undefined || repoFlag !== undefined
      ? { head: { headSha, diffSha256, base, ...(repoFlag !== undefined ? { repo: repoFlag } : {}) } }
      : {}),
    ...(fl["--registry"] !== undefined ? { registry: fl["--registry"] } : {}),
    now: v.now,
    asks: {
      ...(prFlag !== undefined
        ? {
            pr: Number(prFlag),
            repo: repoFlag ?? asksOrigin ?? undefined,
            repoTrusted: repoFlag === undefined || (asksOrigin !== null && asksOrigin.toLowerCase() === repoFlag.toLowerCase()),
          }
        : {}),
      json: fl["--asks"] === true,
    },
  });
  return 0;
}

/** The `eris gate` group: dispatch, then one place that renders a failure. */
export function gateHandler(defaults: GateDefaults = {}, deps: GateDeps = {}): VerbHandler {
  const rows = gateRows(defaults);
  return async (args, ctx) => {
    const g = groupArgs(rows, "gate", args);
    if (g.kind === "bare" || g.kind === "help") {
      ctx.stdout.write(gateUsage(defaults));
      return 0;
    }
    if (g.kind === "unknown") {
      ctx.stderr.write(`ERROR Unknown gate command: ${g.sub}\n`);
      return 1;
    }
    try {
      if (g.sub === "record") return await runRecord(rows, g.rest, ctx, defaults, deps);
      if (g.sub === "skip") return await runSkip(rows, g.rest, ctx, defaults, deps);
      if (g.sub === "ci") return await (await import("./ci-verb")).runCi(g.rest, ctx, defaults, deps);
      if (g.sub === "check") return await runCheck(rows, g.rest, ctx, defaults, deps);
      const custom = defaults.subcommands !== undefined && Object.hasOwn(defaults.subcommands, g.sub) ? defaults.subcommands[g.sub] : undefined;
      if (custom !== undefined) return await custom.run(g.rest, ctx);
      if (g.sub === "linear-review") return await (await import("./linear-review")).linearReviewHandler(defaults, deps)(g.rest, ctx);
      if (g.sub === "parity") return await (await import("./parity")).parityHandler(defaults, deps)(g.rest, ctx);
      if (g.sub === "monotone") return await (await import("./subcommands")).monotoneHandler(defaults, deps)(g.rest, ctx);
      if (g.sub === "schema") return await (await import("./subcommands")).schemaHandler(defaults, deps)(g.rest, ctx);
      ctx.stderr.write(`ERROR Unknown gate command: ${g.sub}\n`);
      return 1;
    } catch (e) {
      if (!(e instanceof GateFailure)) throw e;
      const f: ContractFailure = e.failure;
      ctx.stderr.write(renderFailureBlock({ slug: f.slug, what: f.what, fix: f.fix, docs: f.docs }, ctx.erisDir));
      return f.exit;
    }
  };
}
