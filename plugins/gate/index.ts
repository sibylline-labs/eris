/**
 * The gate plugin's manifest: `eris gate record`, `skip`, `check` and `ci`, and `eris surface lock`, `unlock` and
 * `digest`, as registry rows plus a lazy handler thunk (docs/dev/PLUGINS.md, docs/GATE.md). The verbs write and read gate receipts through the
 * gates client (docs/dev/GATES-CLIENT.md) on the `eris login` bearer; `ci` only reads.
 *
 * `gatePlugin(defaults)` is the same plugin with what a build supplies: the door-class ladder file
 * `check` reads (none: U0/U1 at R2, U2/U3 at R1), the org's pulled, verified policy tree, whose doctrine
 * and profiles are read when `--doctrine` and `--profiles` are absent and whose bundle sha the receipt
 * routes send, `reviews` (review-skill registry and freshness reader), `resolveActor` (custom actor
 * attribution), `burdenSurfaces` (whole-estate surface crossing resolver), `receiptLink` (optional
 * permalink rendered in receipt comments), `extraSecretRules` (secret rules of its own, run beside the
 * built-in scan), and `subcommands` (distribution `eris gate <sub>` verbs,
 * layered over the default overridable subcommands `monotone`, `schema`, and `linear-review`). The
 * default export has no distribution overrides.
 *
 * Invariants:
 *  - `gateRows(defaults)` is the one place the rows are built: the manifest composes them and the
 *    handler parses with them, so every subcommand (default or distribution) is parsed by the same row;
 *  - no distribution subcommand shadows a built-in gate subcommand (`record`, `skip`, `check`, `ci`);
 *  - `monotone`, `schema`, and `linear-review` are included by default and run with the build's
 *    `GateDefaults`, while a distribution may override any of them through `GateDefaults.subcommands`.
 */

import type { ContractFailure, GatesEndpoint, Outcome, GateActor, GateDoctrine, GateReviewReport, ReviewMainState, UClass } from "eris/gates-contract";
import type { ExtraSecretRules } from "eris/outbound-scan";
import { definePlugin, type Row, type VerbContext, type VerbHandler } from "../../src/cli/plugin";
import type { LinearReviewDeps } from "./linear-review";
import type { GateDeps } from "./gate";
import type { ParityDeps } from "./parity";
import type { LaunchRound, RemediateOptions } from "./subcommands";

/** The org's pulled tree, verified: its doctrine and profiles files, and the bundle sha they hash to. */
export interface PulledTree {
  readonly doctrineFile: string;
  readonly profilesFile: string;
  readonly bundleSha: string;
  /** How a build that resolves scoped policy chose these files; a receipt recorded on them carries it. */
  readonly resolution?: PolicyResolution | undefined;
  /** Set when these files are an earlier policy, kept for an issue that was in flight before the org tightened it. */
  readonly grandfathered?: Grandfathered | undefined;
  /** Whether `file` is the org's own policy on this machine: a `--doctrine` naming one reads `doctrineFile`, so it cannot pick another scope's. */
  readonly owns?: ((file: string) => boolean) | undefined;
}

/** The scope whose policy governs, and how many of its dials the org's floor holds. */
export type PolicyResolution = Required<Pick<GateDoctrine, "scope" | "clamped_count">> & Pick<GateDoctrine, "mode">;

/** An issue in flight across a raise: its first receipt, the posture it keeps and the one a new issue runs. */
export interface Grandfathered {
  readonly started_at: string;
  readonly posture: string;
  readonly live_posture: string;
}

/** What `GateDefaults.pulled` is asked for: optional directory and home overrides, and the issue the verb names. */
export interface PulledTreeRequest {
  /** The issue the verb acts on, which decides the scope in a build that resolves one. */
  readonly issue?: string | undefined;
  /** The verb judges `issue`'s receipts, so a policy kept for it governs even where nothing scoped may. */
  readonly inFlight?: true | undefined;
  readonly cwd?: string | undefined;
  readonly home?: string | undefined;
}

/** What `main` holds for one review report, as a distribution's freshness reader answers it. */
export interface ReviewFreshness {
  readonly main: ReviewMainState;
  /** The vocabulary's class ids at `main`, when it was read. */
  readonly classes?: readonly string[] | undefined;
  /** Diagnostics for stderr (for example, a failed fetch). */
  readonly notes?: readonly string[] | undefined;
}

/** What a distribution's review-freshness reader receives for one report during `check` or `ci`. */
export interface ReviewFreshnessRequest {
  readonly report: GateReviewReport;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The primary local checkout of `report.target.repo`, or null when none is found. */
  readonly targetRoot: () => Promise<string | null>;
  /** Per-check cache shared across every report judged in one run. */
  readonly cache: Map<string, unknown>;
}

/**
 * What a build supplies to judge `review-report@1` evidence. Absent (the public default),
 * `eris gate check` reads any receipt carrying a review report as `blocking` and says why.
 */
export interface GateReviews {
  /**
   * The review skill names this distribution registers. When supplied, a review report naming any
   * other skill reads `blocking` (an empty list qualifies none). When omitted, only a bar's
   * merge-base `review_skills` (during `gate ci` / `--unlock`) restricts the skill name.
   */
  readonly skills?:
    | ReadonlyArray<string>
    | ((ctx: { readonly cwd: string; readonly env: Readonly<Record<string, string | undefined>> }) => ReadonlyArray<string> | Promise<ReadonlyArray<string>>);
  /** Read `main`'s digest and class list for the report's skill and vocabulary. */
  readonly freshness: (req: ReviewFreshnessRequest) => ReviewFreshness | Promise<ReviewFreshness>;
}

/** Actor resolution result for a gate or surface receipt. */
export interface ResolvedGateActor {
  readonly actor: string;
  readonly actorInfo?: GateActor | undefined;
}

/** What a distribution's actor resolver receives. */
export interface GateActorRequest {
  readonly flag?: string | undefined;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** Surfaces crossed by a diff since `base`, for `gate check --burden`. */
export interface BurdenCrossed {
  readonly changed: ReadonlyArray<string>;
  readonly surfaces: ReadonlyArray<string>;
  readonly known: ReadonlyArray<string>;
}

/** What a distribution's burden surface resolver receives. */
export interface BurdenSurfacesRequest {
  readonly cwd: string;
  /** The ref the change is measured from, at its merge-base with HEAD (or `headSha` when supplied). */
  readonly base: string;
  /** Explicit target PR head commit SHA (full 40-hex) when supplied; defaults to checkout working tree against HEAD. */
  readonly headSha?: string | undefined;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** What a distribution's change-impact reader receives. */
export interface ChangeImpactRequest {
  readonly cwd: string;
  /** The ref the change is measured from, at its merge-base with HEAD (or `headSha` when supplied). */
  readonly base: string;
  /** Explicit target PR head commit SHA (full 40-hex) when supplied; defaults to checkout HEAD. */
  readonly headSha?: string | undefined;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** What a change owes by the external doors (public APIs, webhooks, callbacks) it reaches. */
export interface ChangeImpact {
  /** The lowest user-impact class the change may claim without a human grant; absent: no claim. */
  readonly floor?: UClass | undefined;
  /** Why the floor holds, in one line (for example, the door that reaches the change). */
  readonly reason?: string | undefined;
  /** The doors the change adds or widens to outside callers: each owes `first-contact` at `deployed`. */
  readonly ingress: ReadonlyArray<string>;
  /** What the change must not merge with, one line each (for example, a door that lost its auth). */
  readonly refusals: ReadonlyArray<string>;
  /** Replaced or retired targets detected from the diff: each owes `replaces:` (or `replaces: none <reason>`) and `parity` when active. */
  readonly replaces?: ReadonlyArray<string> | undefined;
  /**
   * Every external door declared on either side of the change, with what the change does to it; read by
   * `check --unlock merge` when the registry links doors (`entrypoints:`). Absent: the build reports none.
   */
  readonly doors?: ReadonlyArray<ChangeDoor> | undefined;
}

/** One external door, as the change since `base` meets it. */
export interface ChangeDoor {
  /** The door's graph id, `srn:door:<host-service>/<door>` (or `srn:entrypoint:<host-service>/<door>`). */
  readonly id: string;
  /** Set when the door reaches a service owning a changed runtime file: that service and file, one line. */
  readonly reaches?: string | undefined;
  /**
   * Every changed file, on either side of the change, that a service the door reaches owns, bundles (a shared
   * package it imports) or is configured by, repo-relative. `check --unlock merge` lets the reviews of the surfaces
   * that own these files stand for the one that links the door. Absent, the linking surface owes its own review.
   */
  readonly through?: ReadonlyArray<string> | undefined;
  /**
   * Every other changed file, each one the build knows to be in no such service. A changed file in neither list is one
   * the build cannot place, and then no other surface's review stands.
   */
  readonly clear?: ReadonlyArray<string> | undefined;
  /** What the change does to the door's own declaration; absent: nothing. */
  readonly change?: "added" | "removed" | "changed" | undefined;
}

/** Optional permalink noted on stderr after a receipt records. */
export interface ReceiptLink {
  /** Builds the link URL for the receipt's record sha256. */
  readonly url: (recordSha256: string) => string;
  /** Optional stderr INFO suffix (for example `, View <url>`). */
  readonly note?: ((url: string) => string) | undefined;
  /** Called when the store replied with a different `recordSha256` than predicted. */
  readonly onMismatch?: ((url: string, storeSha256: string | undefined) => void) | undefined;
}

/** One extra `eris gate <sub>` subcommand a distribution composes under `eris gate`. */
export interface GateSubcommand {
  /** The registry row for `gate <sub>`. */
  readonly row: Row;
  /** Optional usage-list line printed under `Commands:` in `eris gate --help`. */
  readonly usageLine?: string | undefined;
  /** The subcommand's handler, receiving the args after `<sub>`. */
  readonly run: VerbHandler;
}

/** An ask a gate verb raises itself (notice.ts): an unlocked announcement, or a remediation hand-off. */
export interface OperatorNotice {
  readonly issue: string;
  readonly question: string;
  readonly blocking: boolean;
  readonly door: "one-way" | "two-way";
  readonly options: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  readonly links: ReadonlyArray<string>;
  readonly headSha?: string | undefined;
  readonly actor: string;
  readonly actorInfo?: GateActor | undefined;
}

/** What `GateDefaults.obligations` reads. */
export interface ObligationsRequest {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** One `pragma-dst-obligation@1`: a property the change's declarations require a deterministic-simulation suite to prove. */
export interface DstObligation {
  /** `sha256hex(kind \n service \n subject)`, the id an attestation answers. */
  readonly obligationId: string;
  readonly kind: string;
  readonly service: string;
  readonly subject: string;
  /** The seeds a pull request's run must cover. */
  readonly minSeedsCi: number;
}

/** What a build supplies the gate verbs. */
export interface GateDefaults {
  /** Creates one ask on the gate store's host and bearer; absent raises none. */
  readonly raiseAsk?: (ep: GatesEndpoint, notice: OperatorNotice) => Promise<Outcome<{ readonly id: string }>>;
  /** The door-class ladder `check` reads with no `--ladder` (static path or per-context resolver); absent, U0/U1 read R2 and U2/U3 read R1. */
  readonly ladderFile?: string | ((ctx: VerbContext) => string | undefined);
  /** The org's pulled tree (null: none pulled), or the failure that refuses an edited one. */
  readonly pulled?: (ctx: VerbContext, req?: PulledTreeRequest) => Promise<{ readonly ok: true; readonly value: PulledTree | null } | { readonly ok: false; readonly failure: ContractFailure }>;
  /** Review-report judging (registered review skills + `main` freshness reader); absent, reports read `blocking`. */
  readonly reviews?: GateReviews;
  /** Custom actor resolution; absent uses public `resolveActor`. */
  readonly resolveActor?: (req: GateActorRequest) => Promise<ResolvedGateActor>;
  /** Whole-estate surface resolver for `gate check --burden`; absent reads root `eris.yaml` only. */
  readonly burdenSurfaces?: (req: BurdenSurfacesRequest) => Promise<BurdenCrossed>;
  /** What the change owes by the external doors it reaches, for `record` and a floor check; null: no claim. Absent reads none. */
  readonly changeImpact?: (req: ChangeImpactRequest) => Promise<ChangeImpact | null>;
  /** The simulation-test obligations the checkout's declarations owe, printed by `gate ci`; absent prints none. A failure fails `gate ci`: an obligation that cannot be read is not one that is absent. */
  readonly obligations?: (req: ObligationsRequest) => Promise<readonly DstObligation[]>;
  /** Optional receipt permalink renderer; absent records with no link. */
  readonly receiptLink?: (ctx: VerbContext) => ReceiptLink | null;
  /**
   * Secret rules a distribution adds to the built-in scan of what a receipt carries: given a text, the ids
   * of the rules that match it. It can only refuse more. One that throws refuses the receipt. Absent adds none.
   */
  readonly extraSecretRules?: ExtraSecretRules;
  /** Extra `gate <sub>` verbs composed under `eris gate`; keys are bare subcommand names (`demote`, `remediate`, ...). */
  readonly subcommands?: Readonly<Record<string, GateSubcommand>>;
  /** Optional override for the `gate` group row summary (for example, listing distribution subcommands). */
  readonly gateSummary?: string;
}

const named = (valueName: string | undefined) => (valueName ? { valueName } : {});
const v = <const N extends `--${string}`>(name: N, summary: string, valueName?: string) => ({ name, takesValue: true, summary, ...named(valueName) }) as const;
const f = <const N extends `--${string}`>(name: N, summary: string, valueName?: string) => ({ name, takesValue: true, file: true, summary, ...named(valueName) }) as const;
const r = <const N extends `--${string}`>(name: N, summary: string, valueName?: string) => ({ name, takesValue: true, repeatable: true, summary, ...named(valueName) }) as const;
const rf = <const N extends `--${string}`>(name: N, summary: string, valueName?: string) => ({ name, takesValue: true, repeatable: true, file: true, summary, ...named(valueName) }) as const;
const b = <const N extends `--${string}`>(name: N, summary: string) => ({ name, takesValue: false, summary }) as const;

/** Public `eris gate` subcommands included by default on every `gatePlugin(defaults)` and overridable through `GateDefaults.subcommands`. */
export const DEFAULT_GATE_SUBCOMMAND_ROWS = {
  "gate monotone": {
    summary: "Exit 3 when the surfaces.yml diff, a surface vocabulary or a review skill widens the bar (tighter passes)",
    flags: [v("--base", "The ref to compare against, at its merge-base with HEAD", "ref"), v("--registry", "The surfaces registry file; .claude/surfaces.yml by default", "file"), v("--issue", "The issue whose passing surface-widen receipt lets a wider diff through", "KEY")],
    usage: "--base <ref> [--registry <file>] [--issue <KEY>]",
  },
  "gate schema": {
    summary: "Print the --profiles (default), ladder, review-report or surfaces file contract as JSON Schema",
    pos: ["contract?"],
    usage: "[profiles|ladder|review-report|surfaces]",
  },
  "gate linear-review": {
    summary: "Request a Linear Review of a PR head (once per head), wait for it, and record the head-bound linear-review receipt",
    json: true,
    flags: [
      v("--issue", "The issue the receipt is recorded on", "KEY"),
      v("--pr", "The pull request number", "N"),
      v("--repo", "The repository; this checkout's origin by default", "owner/repo"),
      b("--wait", "Poll until the review completes (the default)"),
      b("--no-wait", "Read once: record a completed review, else exit 3"),
      v("--timeout", "Seconds to wait (600 by default)", "sec"),
      v("--poll", "Seconds between reads (15 by default)", "sec"),
      b("--no-request", "Never post the request: wait for a run asked for another way"),
      b("--dry-run", "Say what it would do; post and record nothing"),
      v("--actor", "Who is recording the receipt", "who"),
    ],
    usage: "--issue <KEY> --pr <N> [--repo <owner/repo>] [--wait|--no-wait] [--timeout <sec>] [--poll <sec>] [--no-request] [--dry-run] [--actor <who>]",
  },
  "gate parity": {
    summary: "Run an ephemeral differential comparison of --old vs --new over a JSONL corpus and emit a parity artifact",
    json: true,
    flags: [
      v("--old", "Command producing the incumbent output for each corpus record", "cmd"),
      v("--new", "Command producing the replacement output for each corpus record", "cmd"),
      f("--corpus", "JSONL or line-delimited corpus file (one record per non-empty line)", "file.jsonl"),
      v("--mode", "Comparison mode: identical (exit 3 on diff) or redesign (report diffs for waiver)", "identical|redesign"),
      v("--normalize", "Optional command normalizing both outputs via stdin before comparing", "cmd"),
      f("--out", "Write a ready-to-record markdown parity artifact to this path", "path"),
      v("--input-mode", "How each corpus record is fed to --old/--new: stdin (default) or arg", "stdin|arg"),
      v("--timeout", "Per-command timeout in seconds (30 by default)", "sec"),
    ],
    usage: "--old <cmd> --new <cmd> --corpus <file.jsonl> --mode identical|redesign [--normalize <cmd>] [--out <path>] [--input-mode stdin|arg] [--timeout <sec>]",
  },
} as const;

/** The rows of `eris gate monotone`, `schema`, `linear-review` and `remediate` (`monotone`, `schema` and `linear-review` are included by default and overridable; `remediate` composes through `GateDefaults.subcommands`). */
export const GATE_SUBCOMMAND_ROWS = {
  ...DEFAULT_GATE_SUBCOMMAND_ROWS,
  "gate remediate": {
    summary: "Launch the doctrine's bounded remediation round for a failing gate, or hand off at max_rounds",
    flags: [v("--issue", "The issue whose gate failed", "KEY"), v("--on", "Which failure to remediate: final-gates-fail or unlock-gate-fail", "final-gates-fail|unlock-gate-fail"), v("--doctrine", "The doctrine file; the pulled org doctrine when a build supplies it", "file"), v("--cwd", "The directory the remediation round runs in", "dir"), v("--actor", "Who is recording the round", "who")],
    usage: "--issue <KEY> --on final-gates-fail|unlock-gate-fail [--doctrine <file>] [--cwd <dir>] [--actor <who>]",
  },
} as const;

export type GateSubcommandPath = keyof typeof GATE_SUBCOMMAND_ROWS;

const ROWS = {
  gate: { impl: "ts", summary: "Gate receipts on tracker issues (record, skip, check, monotone, schema, linear-review, parity, ci); not feature flags" },
  surface: { impl: "ts", summary: "The per-surface kill switch and the unlock roll-up (lock, unlock, digest)" },
  "gate record": {
    summary: "Append a gate-receipt@v2 comment to an issue (or gate-receipt@v3 when stamped with --mandate)",
    flags: [
      v("--issue", "The issue the receipt is appended to (required)", "KEY"),
      v("--verdict", "PASS, AMENDED or BLOCKING; derived from a review report when omitted"),
      f("--artifact", "The file the receipt hashes and names (required unless --review-report is passed)", "path"),
      r("--rubric", "A rubric the artifact was judged against, repeated for each", "name@version"),
      f("--doctrine", "The doctrine file whose active posture the receipt snapshots", "path"),
      v("--impact", "Propose the issue's user-impact class"),
      v("--base", "The ref the change's crossed surfaces, and in a build that computes it its impact, are measured from; origin/main by default", "ref"),
      v("--authorized", "The grant behind the receipt; the only way to lower a U2 or U3 class", "grant"),
      v("--mandate", "A signed mandate handle for a door sign-off, a lowered class or a refuted finding", "handle"),
      v("--why", "Why this receipt was recorded (appended as a single-line 'why: <reason>' evidence entry)", "reason"),
      r("--evidence", "A line of supporting evidence, repeated for each", "text"),
      rf("--log", "A log file carried as evidence, repeated for each"),
      rf("--test-run", "A test-run file carried as evidence, repeated for each"),
      rf("--e2e", "An end-to-end run file carried as evidence, repeated for each"),
      rf("--review-report", "A review-report@1 file carried as evidence, repeated for each"),
      rf("--screenshot", "A screenshot uploaded as evidence, repeated for each"),
      rf("--video", "A video uploaded as evidence, repeated for each"),
      v("--actor", "Who is recording the receipt; resolved from the session by default", "who"),
      b("--no-comment", "Store the receipt without posting a Linear receipt comment"),
    ],
    pos: ["gate?"],
    usage:
      "<gate> --issue <KEY> [--verdict PASS|AMENDED|BLOCKING] (--artifact <path> | --review-report <file>...) [--rubric <name@version>]... [--doctrine <path>] [--impact U0|U1|U2|U3] [--base <ref>] [--authorized <grant>] [--mandate <handle>] [--why <reason>] [--evidence <text>]... [--log|--test-run|--e2e|--screenshot|--video <file>]... [--actor <who>] [--no-comment]",
  },
  "gate skip": {
    summary: "Append a SKIPPED gate receipt that names its reason and the grant (human, doctrine, repo, or signed mandate) behind it",
    flags: [v("--issue", "The issue the skip is recorded on (required)", "KEY"), v("--reason", "Why the gate is not run, 12 characters or more", "why"), v("--authorized", "The grant behind the skip: a human grant, doctrine:<posture> or repo:no-eris-yaml", "grant"), v("--mandate", "A signed mandate handle; ERIS_MANDATE when --authorized is absent", "handle"), f("--artifact", "The file the skip receipt hashes and names (required)", "path"), f("--doctrine", "The doctrine file a doctrine grant is read against", "path"), v("--impact", "Propose the issue's user-impact class"), v("--actor", "Who is recording the skip; resolved from the session by default", "who")],
    pos: ["gate?"],
    usage: "<gate> --issue <KEY> --reason <why> (--authorized <grant> | --mandate <handle>) --artifact <path> [--doctrine <path>] [--impact U0|U1|U2|U3] [--actor <who>]",
  },
  "gate ci": {
    summary: "The required PR check: route a pull_request event by issue key and run the gate legs under the org's hosted policy, GET-only",
    flags: [
      f("--event", "The pull_request event file; $GITHUB_EVENT_PATH by default", "file"),
      v("--pr", "Fetch the pull request from GitHub via gh api instead of reading --event", "N"),
      v("--repo", "The repository (owner/repo) for --pr; this checkout's origin by default", "owner/repo"),
      v("--registry", "The surfaces registry file; .claude/surfaces.yml by default", "path"),
    ],
    usage: "[--event <file> | --pr <N> [--repo <owner/repo>]] [--registry <path>]",
  },
  "gate check": {
    summary: "Exit non-zero unless every named gate's latest receipt passes, or (--unlock) a one-way action is unlocked or human-signed",
    flags: [
      v("--issue", "The issue whose receipts are read (required)", "KEY"),
      v("--gates", "The gates that must pass"),
      v("--profile", "A work profile whose required gates must pass", "name"),
      f("--profiles", "A YAML map of profile name to gate list, instead of the org's", "file"),
      f("--doctrine", "The doctrine file; the pulled org doctrine when a build supplies it", "file"),
      f("--ladder", "The rung ladder file; the build's own by default", "file"),
      v("--expect", "Re-read until a listing holds every one of these comment ids"),
      b("--ids", "Append each gate row's receipt comment id (or -) as a 4th TSV column"),
      f("--burden", "A rubric of the evidence the changed surfaces owe (needs --base)", "rubric.yaml"),
      v("--base", "The ref changes are measured from (--burden, frontend roots, a computed impact); origin/main by default", "ref"),
      v("--pr", "Also read the open blocking asks bound to this pull request; with --unlock, verify HEAD matches the PR head and --base its target branch, and bind linear-review receipts (required when linear-review sits in the bar)", "N"),
      b("--asks", "Print the open blocking asks bound to the issue"),
      b("--dry-run", "Print the skips a profile would record and record nothing"),
      v("--effort", "The least review effort a report must record", "low|medium|high|xhigh|max"),
      v("--repo", "The repository a review report's target (and --pr asks / --unlock origin) must match", "owner/repo"),
      v("--head-sha", "The commit a review report's target must match", "sha"),
      v("--diff-sha256", "The diff digest a review report's target must match", "sha256"),
      v("--unlock", "Check that a one-way action is unlocked or human-signed", "merge|deploy|effect"),
      v("--registry", "The surfaces registry file; .claude/surfaces.yml by default", "file"),
      v("--target", "The repo a deploy unlock is for", "owner/repo"),
      v("--effect-kind", "The kind of effect an effect unlock is for", "kind"),
      b("--announce", "Record idempotent unlocked-<action> receipts on each crossed ledger"),
    ],
    usage:
      "--issue <KEY> (--gates <a,b,...> | --profile <name> [--profiles <file>] | --unlock merge|deploy|effect [--base <ref>] [--repo <owner/repo>] [--head-sha <sha>] [--registry <file>] [--target <owner/repo>] [--effect-kind <kind>] [--announce]) [--doctrine <file>] [--ladder <file>] [--expect <comment-id,...>] [--ids] [--burden <rubric.yaml> --base <ref>] [--base <ref>] [--pr <N>] [--asks] [--dry-run] [--effort low|medium|high|xhigh|max] [--repo <owner/repo>] [--head-sha <sha>] [--diff-sha256 <sha256>]",
  },
  "surface lock": {
    summary: "Stop a surface from unlocking any one-way action: a human write, recorded on the surface's ledger issue",
    flags: [v("--reason", "Why the surface is locked", "why"), v("--authorized", "The human grant behind the lock", "grant"), f("--registry", "The surfaces registry file; .claude/surfaces.yml by default", "path"), v("--actor", "Who is recording the lock; resolved from the session by default", "who")],
    pos: ["name?"],
    usage: "<name> --reason <why> --authorized <grant> [--registry <path>] [--actor <who>]",
  },
  "surface unlock": {
    summary: "Lift a surface lock: a human or passkey-mandate write, recorded on the surface's ledger issue",
    flags: [
      v("--reason", "Why the lock is lifted", "why"),
      v("--authorized", "The human grant behind lifting the lock (context only beside --mandate)", "grant"),
      v("--mandate", "A direct-root passkey mandate handle covering surface:unlock on this surface and ledger", "handle"),
      f("--registry", "The surfaces registry file; .claude/surfaces.yml by default", "path"),
      v("--actor", "Who is recording the unlock; resolved from the session by default", "who"),
    ],
    pos: ["name?"],
    usage: "<name> (--authorized <grant> | --mandate <handle>) [--reason <why>] [--registry <path>] [--actor <who>]",
  },
  "surface digest": {
    summary: "One row per registry surface of the unlocked one-way actions in a window, then one '@digest' line",
    flags: [v("--since", "The window to count unlocks over, <n>h or <n>d (24h by default)"), f("--registry", "The surfaces registry file; .claude/surfaces.yml by default", "path")],
    usage: "[--since <n>h|<n>d] [--registry <path>]",
  },
} as const;

const DEFAULT_ROWS = { ...ROWS, ...DEFAULT_GATE_SUBCOMMAND_ROWS } as const;

export type GateRows = typeof DEFAULT_ROWS;

/** Built-in `eris gate` subcommands that no distribution subcommand may shadow. */
const BUILT_IN_GATE_SUBS: ReadonlySet<string> = new Set(["record", "skip", "check", "ci"]);

/**
 * The plugin's rows for what the build supplies: built-in rows and default overridable subcommands
 * (`monotone`, `schema`, `linear-review`), plus any distribution subcommands (which may override the
 * defaults) and optional group summary override. Throws on a subcommand colliding with a built-in
 * gate verb.
 */
export function gateRows(defaults: Pick<GateDefaults, "subcommands" | "gateSummary"> = {}): GateRows {
  const subs = Object.entries(defaults.subcommands ?? {});
  if (subs.length === 0 && defaults.gateSummary === undefined) return DEFAULT_ROWS;
  const rows: Record<string, Row> = { ...DEFAULT_ROWS };
  if (defaults.gateSummary !== undefined) rows.gate = { ...ROWS.gate, summary: defaults.gateSummary };
  for (const [sub, def] of subs) {
    if (BUILT_IN_GATE_SUBS.has(sub)) throw new Error(`gate subcommand '${sub}' is built in and cannot be replaced`);
    if (!/^[a-z][a-z0-9-]*$/.test(sub)) throw new Error(`gate subcommand '${sub}' must be kebab-case`);
    rows[`gate ${sub}`] = def.row;
  }
  return rows as unknown as GateRows;
}

/** `eris gate linear-review`'s handler with distribution defaults and optional test deps; its code loads on the first call. */
export function linearReviewHandler(defaults: GateDefaults = {}, deps: LinearReviewDeps = {}): VerbHandler {
  return async (args, ctx) => (await import("./linear-review")).linearReviewHandler(defaults, deps)(args, ctx);
}

/** `eris gate parity`'s handler with distribution defaults and optional test deps; its code loads on the first call. */
export function parityHandler(defaults: GateDefaults = {}, deps: ParityDeps = {}): VerbHandler {
  return async (args, ctx) => (await import("./parity")).parityHandler(defaults, deps)(args, ctx);
}

/**
 * `eris gate remediate`'s handler, launching each round through `launch`; compose it under
 * `GateDefaults.subcommands` with the row `GATE_SUBCOMMAND_ROWS["gate remediate"]`. Its code loads on the first call.
 */
export function remediateHandler(defaults: GateDefaults, launch: LaunchRound, deps: GateDeps = {}, opts: RemediateOptions = {}): VerbHandler {
  return async (args, ctx) => (await import("./subcommands")).remediateHandler(defaults, launch, deps, opts)(args, ctx);
}

/** The gate plugin, with what the build supplies. */
export function gatePlugin(defaults: GateDefaults = {}) {
  return definePlugin({
    name: "gate",
    rows: gateRows(defaults),
    handlers: {
      gate: async () => (await import("./gate")).gateHandler(defaults),
      surface: async () => (await import("./surface-verb")).surfaceHandler(defaults),
    },
  });
}

export default gatePlugin();
