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
 * permalink rendered in receipt comments), and `subcommands` (distribution `eris gate <sub>` verbs,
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
import type { ContractFailure, GateActor, GateReviewReport, ReviewMainState } from "../../packages/gates-contract/src/index";
import { type Row, type VerbContext, type VerbHandler } from "../../src/cli/plugin";
import type { LinearReviewDeps } from "./linear-review";
/** The org's pulled tree, verified: its doctrine and profiles files, and the bundle sha they hash to. */
export interface PulledTree {
    readonly doctrineFile: string;
    readonly profilesFile: string;
    readonly bundleSha: string;
}
/** Optional directory and home overrides handed to `GateDefaults.pulled`. */
export interface PulledTreeRequest {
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
    readonly base: string;
    readonly env: Readonly<Record<string, string | undefined>>;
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
/** What a build supplies the gate verbs. */
export interface GateDefaults {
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
    /** Optional receipt permalink renderer; absent records with no link. */
    readonly receiptLink?: (ctx: VerbContext) => ReceiptLink | null;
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
    readonly gate: {
        readonly impl: "ts";
        readonly summary: "Gate receipts on tracker issues (record, skip, check, monotone, schema, linear-review, ci); not feature flags";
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
        }];
        readonly pos: readonly ["gate?"];
        readonly usage: "<gate> --issue <KEY> [--verdict PASS|AMENDED|BLOCKING] [--artifact <path>] [--rubric <name@version>]... [--doctrine <path>] [--impact U0|U1|U2|U3] [--authorized <grant>] [--mandate <handle>] [--evidence <text>]... [--log|--test-run|--e2e|--review-report|--screenshot|--video <file>]... [--actor <who>]";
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
        readonly usage: "--issue <KEY> (--gates <a,b,...> | --profile <name> [--profiles <file>] | --unlock merge|deploy|effect [--base <ref>] [--head-sha <sha>] [--registry <file>] [--target <owner/repo>] [--effect-kind <kind>] [--announce]) [--doctrine <file>] [--ladder <file>] [--expect <comment-id,...>] [--burden <rubric.yaml> --base <ref>] [--pr <N>] [--asks] [--dry-run] [--effort low|medium|high|max] [--head-sha <sha>] [--diff-sha256 <sha256>]";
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
        readonly summary: "Lift a surface lock: a human write, recorded on the surface's ledger issue";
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
        readonly usage: "<name> --authorized <grant> [--reason <why>] [--registry <path>] [--actor <who>]";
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
    readonly gate: {
        readonly impl: "ts";
        readonly summary: "Gate receipts on tracker issues (record, skip, check, monotone, schema, linear-review, ci); not feature flags";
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
        }];
        readonly pos: readonly ["gate?"];
        readonly usage: "<gate> --issue <KEY> [--verdict PASS|AMENDED|BLOCKING] [--artifact <path>] [--rubric <name@version>]... [--doctrine <path>] [--impact U0|U1|U2|U3] [--authorized <grant>] [--mandate <handle>] [--evidence <text>]... [--log|--test-run|--e2e|--review-report|--screenshot|--video <file>]... [--actor <who>]";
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
        readonly usage: "--issue <KEY> (--gates <a,b,...> | --profile <name> [--profiles <file>] | --unlock merge|deploy|effect [--base <ref>] [--head-sha <sha>] [--registry <file>] [--target <owner/repo>] [--effect-kind <kind>] [--announce]) [--doctrine <file>] [--ladder <file>] [--expect <comment-id,...>] [--burden <rubric.yaml> --base <ref>] [--pr <N>] [--asks] [--dry-run] [--effort low|medium|high|max] [--head-sha <sha>] [--diff-sha256 <sha256>]";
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
        readonly summary: "Lift a surface lock: a human write, recorded on the surface's ledger issue";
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
        readonly usage: "<name> --authorized <grant> [--reason <why>] [--registry <path>] [--actor <who>]";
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
    readonly gate: {
        readonly impl: "ts";
        readonly summary: "Gate receipts on tracker issues (record, skip, check, monotone, schema, linear-review, ci); not feature flags";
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
        }];
        readonly pos: readonly ["gate?"];
        readonly usage: "<gate> --issue <KEY> [--verdict PASS|AMENDED|BLOCKING] [--artifact <path>] [--rubric <name@version>]... [--doctrine <path>] [--impact U0|U1|U2|U3] [--authorized <grant>] [--mandate <handle>] [--evidence <text>]... [--log|--test-run|--e2e|--review-report|--screenshot|--video <file>]... [--actor <who>]";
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
        readonly usage: "--issue <KEY> (--gates <a,b,...> | --profile <name> [--profiles <file>] | --unlock merge|deploy|effect [--base <ref>] [--head-sha <sha>] [--registry <file>] [--target <owner/repo>] [--effect-kind <kind>] [--announce]) [--doctrine <file>] [--ladder <file>] [--expect <comment-id,...>] [--burden <rubric.yaml> --base <ref>] [--pr <N>] [--asks] [--dry-run] [--effort low|medium|high|max] [--head-sha <sha>] [--diff-sha256 <sha256>]";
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
        readonly summary: "Lift a surface lock: a human write, recorded on the surface's ledger issue";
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
        readonly usage: "<name> --authorized <grant> [--reason <why>] [--registry <path>] [--actor <who>]";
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
