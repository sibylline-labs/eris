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
import type { ContractFailure, GatesEndpoint, Outcome, GateActor, GateDoctrine, GateReviewReport, ReviewMainState, UClass } from "../../packages/gates-contract/src/index";
import type { ExtraSecretRules } from "../../packages/outbound-scan/src/index";
import { type Row, type VerbContext, type VerbHandler } from "../../src/cli/plugin";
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
    readonly skills?: ReadonlyArray<string> | ((ctx: {
        readonly cwd: string;
        readonly env: Readonly<Record<string, string | undefined>>;
    }) => ReadonlyArray<string> | Promise<ReadonlyArray<string>>);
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
    readonly options: ReadonlyArray<{
        readonly id: string;
        readonly label: string;
    }>;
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
    readonly raiseAsk?: (ep: GatesEndpoint, notice: OperatorNotice) => Promise<Outcome<{
        readonly id: string;
    }>>;
    /** The door-class ladder `check` reads with no `--ladder` (static path or per-context resolver); absent, U0/U1 read R2 and U2/U3 read R1. */
    readonly ladderFile?: string | ((ctx: VerbContext) => string | undefined);
    /** The org's pulled tree (null: none pulled), or the failure that refuses an edited one. */
    readonly pulled?: (ctx: VerbContext, req?: PulledTreeRequest) => Promise<{
        readonly ok: true;
        readonly value: PulledTree | null;
    } | {
        readonly ok: false;
        readonly failure: ContractFailure;
    }>;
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
/** Public `eris gate` subcommands included by default on every `gatePlugin(defaults)` and overridable through `GateDefaults.subcommands`. */
export declare const DEFAULT_GATE_SUBCOMMAND_ROWS: {
    readonly "gate monotone": {
        readonly summary: "Exit 3 when the surfaces.yml diff, a surface vocabulary or a review skill widens the bar (tighter passes)";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--base";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--base";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--base <ref> [--registry <file>] [--issue <KEY>]";
    };
    readonly "gate schema": {
        readonly summary: "Print the --profiles (default), ladder, review-report or surfaces file contract as JSON Schema";
        readonly pos: readonly ["contract?"];
        readonly usage: "[profiles|ladder|review-report|surfaces]";
    };
    readonly "gate linear-review": {
        readonly summary: "Request a Linear Review of a PR head (once per head), wait for it, and record the head-bound linear-review receipt";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--pr";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--pr";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--wait";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--no-wait";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--poll";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--poll";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--no-request";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--issue <KEY> --pr <N> [--repo <owner/repo>] [--wait|--no-wait] [--timeout <sec>] [--poll <sec>] [--no-request] [--dry-run] [--actor <who>]";
    };
    readonly "gate parity": {
        readonly summary: "Run an ephemeral differential comparison of --old vs --new over a JSONL corpus and emit a parity artifact";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--old";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--old";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--new";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--new";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--corpus";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--corpus";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--mode";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--mode";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--normalize";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--normalize";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--out";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--out";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--input-mode";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--input-mode";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--old <cmd> --new <cmd> --corpus <file.jsonl> --mode identical|redesign [--normalize <cmd>] [--out <path>] [--input-mode stdin|arg] [--timeout <sec>]";
    };
};
/** The rows of `eris gate monotone`, `schema`, `linear-review` and `remediate` (`monotone`, `schema` and `linear-review` are included by default and overridable; `remediate` composes through `GateDefaults.subcommands`). */
export declare const GATE_SUBCOMMAND_ROWS: {
    readonly "gate remediate": {
        readonly summary: "Launch the doctrine's bounded remediation round for a failing gate, or hand off at max_rounds";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--on";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--on";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--cwd";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--cwd";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--issue <KEY> --on final-gates-fail|unlock-gate-fail [--doctrine <file>] [--cwd <dir>] [--actor <who>]";
    };
    readonly "gate monotone": {
        readonly summary: "Exit 3 when the surfaces.yml diff, a surface vocabulary or a review skill widens the bar (tighter passes)";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--base";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--base";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--base <ref> [--registry <file>] [--issue <KEY>]";
    };
    readonly "gate schema": {
        readonly summary: "Print the --profiles (default), ladder, review-report or surfaces file contract as JSON Schema";
        readonly pos: readonly ["contract?"];
        readonly usage: "[profiles|ladder|review-report|surfaces]";
    };
    readonly "gate linear-review": {
        readonly summary: "Request a Linear Review of a PR head (once per head), wait for it, and record the head-bound linear-review receipt";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--pr";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--pr";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--wait";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--no-wait";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--poll";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--poll";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--no-request";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--issue <KEY> --pr <N> [--repo <owner/repo>] [--wait|--no-wait] [--timeout <sec>] [--poll <sec>] [--no-request] [--dry-run] [--actor <who>]";
    };
    readonly "gate parity": {
        readonly summary: "Run an ephemeral differential comparison of --old vs --new over a JSONL corpus and emit a parity artifact";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--old";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--old";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--new";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--new";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--corpus";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--corpus";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--mode";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--mode";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--normalize";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--normalize";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--out";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--out";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--input-mode";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--input-mode";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--old <cmd> --new <cmd> --corpus <file.jsonl> --mode identical|redesign [--normalize <cmd>] [--out <path>] [--input-mode stdin|arg] [--timeout <sec>]";
    };
};
export type GateSubcommandPath = keyof typeof GATE_SUBCOMMAND_ROWS;
declare const DEFAULT_ROWS: {
    readonly "gate monotone": {
        readonly summary: "Exit 3 when the surfaces.yml diff, a surface vocabulary or a review skill widens the bar (tighter passes)";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--base";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--base";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--base <ref> [--registry <file>] [--issue <KEY>]";
    };
    readonly "gate schema": {
        readonly summary: "Print the --profiles (default), ladder, review-report or surfaces file contract as JSON Schema";
        readonly pos: readonly ["contract?"];
        readonly usage: "[profiles|ladder|review-report|surfaces]";
    };
    readonly "gate linear-review": {
        readonly summary: "Request a Linear Review of a PR head (once per head), wait for it, and record the head-bound linear-review receipt";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--pr";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--pr";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--wait";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--no-wait";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--poll";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--poll";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--no-request";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--issue <KEY> --pr <N> [--repo <owner/repo>] [--wait|--no-wait] [--timeout <sec>] [--poll <sec>] [--no-request] [--dry-run] [--actor <who>]";
    };
    readonly "gate parity": {
        readonly summary: "Run an ephemeral differential comparison of --old vs --new over a JSONL corpus and emit a parity artifact";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--old";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--old";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--new";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--new";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--corpus";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--corpus";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--mode";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--mode";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--normalize";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--normalize";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--out";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--out";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--input-mode";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--input-mode";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--old <cmd> --new <cmd> --corpus <file.jsonl> --mode identical|redesign [--normalize <cmd>] [--out <path>] [--input-mode stdin|arg] [--timeout <sec>]";
    };
    readonly gate: {
        readonly impl: "ts";
        readonly summary: "Gate receipts on tracker issues (record, skip, check, monotone, schema, linear-review, parity, ci); not feature flags";
    };
    readonly surface: {
        readonly impl: "ts";
        readonly summary: "The per-surface kill switch and the unlock roll-up (lock, unlock, digest)";
    };
    readonly "gate record": {
        readonly summary: "Append a gate-receipt@v2 comment to an issue (or gate-receipt@v3 when stamped with --mandate)";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--verdict";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--verdict";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--artifact";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--artifact";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--rubric";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--rubric";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--impact";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--impact";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--base";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--base";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--authorized";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--authorized";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--why";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--why";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--evidence";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--evidence";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--log";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--log";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--test-run";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--test-run";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--e2e";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--e2e";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--review-report";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--review-report";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--screenshot";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--screenshot";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--video";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--video";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--no-comment";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly pos: readonly ["gate?"];
        readonly usage: "<gate> --issue <KEY> [--verdict PASS|AMENDED|BLOCKING] (--artifact <path> | --review-report <file>...) [--rubric <name@version>]... [--doctrine <path>] [--impact U0|U1|U2|U3] [--base <ref>] [--authorized <grant>] [--mandate <handle>] [--why <reason>] [--evidence <text>]... [--log|--test-run|--e2e|--screenshot|--video <file>]... [--actor <who>] [--no-comment]";
    };
    readonly "gate skip": {
        readonly summary: "Append a SKIPPED gate receipt that names its reason and the grant (human, doctrine, repo, or signed mandate) behind it";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--reason";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--reason";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--authorized";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--authorized";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--artifact";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--artifact";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--impact";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--impact";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["gate?"];
        readonly usage: "<gate> --issue <KEY> --reason <why> (--authorized <grant> | --mandate <handle>) --artifact <path> [--doctrine <path>] [--impact U0|U1|U2|U3] [--actor <who>]";
    };
    readonly "gate ci": {
        readonly summary: "The required PR check: route a pull_request event by issue key and run the gate legs under the org's hosted policy, GET-only";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--event";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--event";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--event <file>] [--registry <path>]";
    };
    readonly "gate check": {
        readonly summary: "Exit non-zero unless every named gate's latest receipt passes, or (--unlock) a one-way action is unlocked or human-signed";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--gates";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--gates";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--profile";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--profile";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--profiles";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--profiles";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--ladder";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--ladder";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--expect";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--expect";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--ids";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--burden";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--burden";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--base";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--base";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--pr";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--pr";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--asks";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--effort";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--effort";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--head-sha";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--head-sha";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--diff-sha256";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--diff-sha256";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--unlock";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--unlock";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--target";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--target";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--effect-kind";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--effect-kind";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--announce";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "--issue <KEY> (--gates <a,b,...> | --profile <name> [--profiles <file>] | --unlock merge|deploy|effect [--base <ref>] [--repo <owner/repo>] [--head-sha <sha>] [--registry <file>] [--target <owner/repo>] [--effect-kind <kind>] [--announce]) [--doctrine <file>] [--ladder <file>] [--expect <comment-id,...>] [--ids] [--burden <rubric.yaml> --base <ref>] [--base <ref>] [--pr <N>] [--asks] [--dry-run] [--effort low|medium|high|xhigh|max] [--repo <owner/repo>] [--head-sha <sha>] [--diff-sha256 <sha256>]";
    };
    readonly "surface lock": {
        readonly summary: "Stop a surface from unlocking any one-way action: a human write, recorded on the surface's ledger issue";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--reason";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--reason";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--authorized";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--authorized";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["name?"];
        readonly usage: "<name> --reason <why> --authorized <grant> [--registry <path>] [--actor <who>]";
    };
    readonly "surface unlock": {
        readonly summary: "Lift a surface lock: a human or passkey-mandate write, recorded on the surface's ledger issue";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--reason";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--reason";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--authorized";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--authorized";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["name?"];
        readonly usage: "<name> (--authorized <grant> | --mandate <handle>) [--reason <why>] [--registry <path>] [--actor <who>]";
    };
    readonly "surface digest": {
        readonly summary: "One row per registry surface of the unlocked one-way actions in a window, then one '@digest' line";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--since";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--since";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }];
        readonly usage: "[--since <n>h|<n>d] [--registry <path>]";
    };
};
export type GateRows = typeof DEFAULT_ROWS;
/**
 * The plugin's rows for what the build supplies: built-in rows and default overridable subcommands
 * (`monotone`, `schema`, `linear-review`), plus any distribution subcommands (which may override the
 * defaults) and optional group summary override. Throws on a subcommand colliding with a built-in
 * gate verb.
 */
export declare function gateRows(defaults?: Pick<GateDefaults, "subcommands" | "gateSummary">): GateRows;
/** `eris gate linear-review`'s handler with distribution defaults and optional test deps; its code loads on the first call. */
export declare function linearReviewHandler(defaults?: GateDefaults, deps?: LinearReviewDeps): VerbHandler;
/** `eris gate parity`'s handler with distribution defaults and optional test deps; its code loads on the first call. */
export declare function parityHandler(defaults?: GateDefaults, deps?: ParityDeps): VerbHandler;
/**
 * `eris gate remediate`'s handler, launching each round through `launch`; compose it under
 * `GateDefaults.subcommands` with the row `GATE_SUBCOMMAND_ROWS["gate remediate"]`. Its code loads on the first call.
 */
export declare function remediateHandler(defaults: GateDefaults, launch: LaunchRound, deps?: GateDeps, opts?: RemediateOptions): VerbHandler;
/** The gate plugin, with what the build supplies. */
export declare function gatePlugin(defaults?: GateDefaults): import("../../src/sdk").ErisPlugin<{
    readonly "gate monotone": {
        readonly summary: "Exit 3 when the surfaces.yml diff, a surface vocabulary or a review skill widens the bar (tighter passes)";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--base";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--base";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--base <ref> [--registry <file>] [--issue <KEY>]";
    };
    readonly "gate schema": {
        readonly summary: "Print the --profiles (default), ladder, review-report or surfaces file contract as JSON Schema";
        readonly pos: readonly ["contract?"];
        readonly usage: "[profiles|ladder|review-report|surfaces]";
    };
    readonly "gate linear-review": {
        readonly summary: "Request a Linear Review of a PR head (once per head), wait for it, and record the head-bound linear-review receipt";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--pr";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--pr";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--wait";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--no-wait";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--poll";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--poll";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--no-request";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--issue <KEY> --pr <N> [--repo <owner/repo>] [--wait|--no-wait] [--timeout <sec>] [--poll <sec>] [--no-request] [--dry-run] [--actor <who>]";
    };
    readonly "gate parity": {
        readonly summary: "Run an ephemeral differential comparison of --old vs --new over a JSONL corpus and emit a parity artifact";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--old";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--old";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--new";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--new";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--corpus";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--corpus";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--mode";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--mode";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--normalize";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--normalize";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--out";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--out";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--input-mode";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--input-mode";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--old <cmd> --new <cmd> --corpus <file.jsonl> --mode identical|redesign [--normalize <cmd>] [--out <path>] [--input-mode stdin|arg] [--timeout <sec>]";
    };
    readonly gate: {
        readonly impl: "ts";
        readonly summary: "Gate receipts on tracker issues (record, skip, check, monotone, schema, linear-review, parity, ci); not feature flags";
    };
    readonly surface: {
        readonly impl: "ts";
        readonly summary: "The per-surface kill switch and the unlock roll-up (lock, unlock, digest)";
    };
    readonly "gate record": {
        readonly summary: "Append a gate-receipt@v2 comment to an issue (or gate-receipt@v3 when stamped with --mandate)";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--verdict";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--verdict";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--artifact";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--artifact";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--rubric";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--rubric";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--impact";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--impact";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--base";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--base";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--authorized";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--authorized";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--why";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--why";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--evidence";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--evidence";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--log";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--log";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--test-run";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--test-run";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--e2e";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--e2e";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--review-report";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--review-report";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--screenshot";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--screenshot";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--video";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--video";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--no-comment";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly pos: readonly ["gate?"];
        readonly usage: "<gate> --issue <KEY> [--verdict PASS|AMENDED|BLOCKING] (--artifact <path> | --review-report <file>...) [--rubric <name@version>]... [--doctrine <path>] [--impact U0|U1|U2|U3] [--base <ref>] [--authorized <grant>] [--mandate <handle>] [--why <reason>] [--evidence <text>]... [--log|--test-run|--e2e|--screenshot|--video <file>]... [--actor <who>] [--no-comment]";
    };
    readonly "gate skip": {
        readonly summary: "Append a SKIPPED gate receipt that names its reason and the grant (human, doctrine, repo, or signed mandate) behind it";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--reason";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--reason";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--authorized";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--authorized";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--artifact";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--artifact";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--impact";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--impact";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["gate?"];
        readonly usage: "<gate> --issue <KEY> --reason <why> (--authorized <grant> | --mandate <handle>) --artifact <path> [--doctrine <path>] [--impact U0|U1|U2|U3] [--actor <who>]";
    };
    readonly "gate ci": {
        readonly summary: "The required PR check: route a pull_request event by issue key and run the gate legs under the org's hosted policy, GET-only";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--event";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--event";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--event <file>] [--registry <path>]";
    };
    readonly "gate check": {
        readonly summary: "Exit non-zero unless every named gate's latest receipt passes, or (--unlock) a one-way action is unlocked or human-signed";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--gates";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--gates";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--profile";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--profile";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--profiles";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--profiles";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--ladder";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--ladder";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--expect";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--expect";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--ids";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--burden";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--burden";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--base";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--base";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--pr";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--pr";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--asks";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--effort";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--effort";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--head-sha";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--head-sha";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--diff-sha256";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--diff-sha256";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--unlock";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--unlock";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--target";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--target";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--effect-kind";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--effect-kind";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--announce";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "--issue <KEY> (--gates <a,b,...> | --profile <name> [--profiles <file>] | --unlock merge|deploy|effect [--base <ref>] [--repo <owner/repo>] [--head-sha <sha>] [--registry <file>] [--target <owner/repo>] [--effect-kind <kind>] [--announce]) [--doctrine <file>] [--ladder <file>] [--expect <comment-id,...>] [--ids] [--burden <rubric.yaml> --base <ref>] [--base <ref>] [--pr <N>] [--asks] [--dry-run] [--effort low|medium|high|xhigh|max] [--repo <owner/repo>] [--head-sha <sha>] [--diff-sha256 <sha256>]";
    };
    readonly "surface lock": {
        readonly summary: "Stop a surface from unlocking any one-way action: a human write, recorded on the surface's ledger issue";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--reason";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--reason";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--authorized";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--authorized";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["name?"];
        readonly usage: "<name> --reason <why> --authorized <grant> [--registry <path>] [--actor <who>]";
    };
    readonly "surface unlock": {
        readonly summary: "Lift a surface lock: a human or passkey-mandate write, recorded on the surface's ledger issue";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--reason";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--reason";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--authorized";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--authorized";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["name?"];
        readonly usage: "<name> (--authorized <grant> | --mandate <handle>) [--reason <why>] [--registry <path>] [--actor <who>]";
    };
    readonly "surface digest": {
        readonly summary: "One row per registry surface of the unlocked one-way actions in a window, then one '@digest' line";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--since";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--since";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }];
        readonly usage: "[--since <n>h|<n>d] [--registry <path>]";
    };
}>;
declare const _default: import("../../src/sdk").ErisPlugin<{
    readonly "gate monotone": {
        readonly summary: "Exit 3 when the surfaces.yml diff, a surface vocabulary or a review skill widens the bar (tighter passes)";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--base";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--base";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--base <ref> [--registry <file>] [--issue <KEY>]";
    };
    readonly "gate schema": {
        readonly summary: "Print the --profiles (default), ladder, review-report or surfaces file contract as JSON Schema";
        readonly pos: readonly ["contract?"];
        readonly usage: "[profiles|ladder|review-report|surfaces]";
    };
    readonly "gate linear-review": {
        readonly summary: "Request a Linear Review of a PR head (once per head), wait for it, and record the head-bound linear-review receipt";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--pr";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--pr";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--wait";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--no-wait";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--poll";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--poll";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--no-request";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--issue <KEY> --pr <N> [--repo <owner/repo>] [--wait|--no-wait] [--timeout <sec>] [--poll <sec>] [--no-request] [--dry-run] [--actor <who>]";
    };
    readonly "gate parity": {
        readonly summary: "Run an ephemeral differential comparison of --old vs --new over a JSONL corpus and emit a parity artifact";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--old";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--old";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--new";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--new";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--corpus";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--corpus";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--mode";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--mode";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--normalize";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--normalize";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--out";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--out";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--input-mode";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--input-mode";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--timeout";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--old <cmd> --new <cmd> --corpus <file.jsonl> --mode identical|redesign [--normalize <cmd>] [--out <path>] [--input-mode stdin|arg] [--timeout <sec>]";
    };
    readonly gate: {
        readonly impl: "ts";
        readonly summary: "Gate receipts on tracker issues (record, skip, check, monotone, schema, linear-review, parity, ci); not feature flags";
    };
    readonly surface: {
        readonly impl: "ts";
        readonly summary: "The per-surface kill switch and the unlock roll-up (lock, unlock, digest)";
    };
    readonly "gate record": {
        readonly summary: "Append a gate-receipt@v2 comment to an issue (or gate-receipt@v3 when stamped with --mandate)";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--verdict";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--verdict";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--artifact";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--artifact";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--rubric";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--rubric";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--impact";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--impact";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--base";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--base";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--authorized";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--authorized";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--why";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--why";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--evidence";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--evidence";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--log";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--log";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--test-run";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--test-run";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--e2e";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--e2e";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--review-report";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--review-report";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--screenshot";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--screenshot";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--video";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--video";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--no-comment";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly pos: readonly ["gate?"];
        readonly usage: "<gate> --issue <KEY> [--verdict PASS|AMENDED|BLOCKING] (--artifact <path> | --review-report <file>...) [--rubric <name@version>]... [--doctrine <path>] [--impact U0|U1|U2|U3] [--base <ref>] [--authorized <grant>] [--mandate <handle>] [--why <reason>] [--evidence <text>]... [--log|--test-run|--e2e|--screenshot|--video <file>]... [--actor <who>] [--no-comment]";
    };
    readonly "gate skip": {
        readonly summary: "Append a SKIPPED gate receipt that names its reason and the grant (human, doctrine, repo, or signed mandate) behind it";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--reason";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--reason";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--authorized";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--authorized";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--artifact";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--artifact";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--impact";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--impact";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["gate?"];
        readonly usage: "<gate> --issue <KEY> --reason <why> (--authorized <grant> | --mandate <handle>) --artifact <path> [--doctrine <path>] [--impact U0|U1|U2|U3] [--actor <who>]";
    };
    readonly "gate ci": {
        readonly summary: "The required PR check: route a pull_request event by issue key and run the gate legs under the org's hosted policy, GET-only";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--event";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--event";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--event <file>] [--registry <path>]";
    };
    readonly "gate check": {
        readonly summary: "Exit non-zero unless every named gate's latest receipt passes, or (--unlock) a one-way action is unlocked or human-signed";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--gates";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--gates";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--profile";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--profile";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--profiles";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--profiles";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--ladder";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--ladder";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--expect";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--expect";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--ids";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--burden";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--burden";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--base";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--base";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--pr";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--pr";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--asks";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--effort";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--effort";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--head-sha";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--head-sha";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--diff-sha256";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--diff-sha256";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--unlock";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--unlock";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--target";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--target";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--effect-kind";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--effect-kind";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--announce";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "--issue <KEY> (--gates <a,b,...> | --profile <name> [--profiles <file>] | --unlock merge|deploy|effect [--base <ref>] [--repo <owner/repo>] [--head-sha <sha>] [--registry <file>] [--target <owner/repo>] [--effect-kind <kind>] [--announce]) [--doctrine <file>] [--ladder <file>] [--expect <comment-id,...>] [--ids] [--burden <rubric.yaml> --base <ref>] [--base <ref>] [--pr <N>] [--asks] [--dry-run] [--effort low|medium|high|xhigh|max] [--repo <owner/repo>] [--head-sha <sha>] [--diff-sha256 <sha256>]";
    };
    readonly "surface lock": {
        readonly summary: "Stop a surface from unlocking any one-way action: a human write, recorded on the surface's ledger issue";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--reason";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--reason";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--authorized";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--authorized";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["name?"];
        readonly usage: "<name> --reason <why> --authorized <grant> [--registry <path>] [--actor <who>]";
    };
    readonly "surface unlock": {
        readonly summary: "Lift a surface lock: a human or passkey-mandate write, recorded on the surface's ledger issue";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--reason";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--reason";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--authorized";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--authorized";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--mandate";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--actor";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["name?"];
        readonly usage: "<name> (--authorized <grant> | --mandate <handle>) [--reason <why>] [--registry <path>] [--actor <who>]";
    };
    readonly "surface digest": {
        readonly summary: "One row per registry surface of the unlocked one-way actions in a window, then one '@digest' line";
        readonly flags: readonly [{
            readonly valueName: string;
            readonly name: "--since";
            readonly takesValue: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--since";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName: string;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        } | {
            readonly valueName?: undefined;
            readonly name: "--registry";
            readonly takesValue: true;
            readonly file: true;
            readonly summary: string;
        }];
        readonly usage: "[--since <n>h|<n>d] [--registry <path>]";
    };
}>;
export default _default;
