/**
 * points.ts — where a distribution's extension runs inside the yak verbs.
 *
 * `yakPlugin({ extends })` (./index.ts) takes `HeraCli.extension` specs: flags that join a verb's
 * help, help JSON, completion and parse, and hooks registered on the points below with
 * `HeraCli.on`. The verb keeps its parsing, redaction, request and rendering; a hook only sees and
 * hands back the value of its point.
 *
 * Data and types alone: `eris/sdk` exports it, so it loads on every command line.
 */

import type { HeraCliExtensionSpec, HeraCliHookPoint } from "@sibylline-labs/hera/cli/manifest";
import type { YakVerb } from "eris/yak-contract";

/** The verbs an extension may add to: those that run the points. */
export type YakExtendedPath = "yak fatal" | "yak issue" | "yak suggest" | "yak clusters";

// The spec's flag map is existential here: each entry's hooks are typed against their own flags.
export type YakExtensions = Readonly<Partial<Record<YakExtendedPath, HeraCliExtensionSpec<any>>>>;

/** What a delivered yak prints, for an extension to add to. */
export interface YakReceiptView {
  /** The endpoint's receipt as it answered, unknown fields included. Untrusted: decode what you read. */
  readonly receipt: unknown;
  /** Fields added to the `--output json` record; the record's own fields win. */
  readonly record: Readonly<Record<string, unknown>>;
  /** Said in parentheses after `recorded: <id>` in text. */
  readonly note?: string;
  /** Each a `WARN` on stderr in text mode; nothing in JSON, where `record` carries the facts. */
  readonly warnings: readonly { readonly slug: string; readonly what: string }[];
}

export interface YakRankedCluster {
  readonly id: string;
  readonly kind: string;
  readonly summary: string;
  readonly recent_count: number;
  readonly total_count: number;
  readonly last_seen: string;
  readonly issue_identifier: string | null;
  readonly recent_by_status: { readonly filed: number; readonly pending: number; readonly failed: number };
}

/** The ranking `eris yak clusters` is about to print. */
export interface YakClustersView {
  readonly days: number;
  /** A cluster may gain fields; JSON prints them. */
  readonly clusters: readonly YakRankedCluster[];
  /** Columns the text table shows after `issue`, one cell per cluster in order; a missing cell prints `-`. */
  readonly columns: readonly { readonly title: string; readonly cells: readonly string[] }[];
  /** The `INFO` line when no cluster is left. */
  readonly empty: string;
}

const point = <T>(name: string): HeraCliHookPoint<T> => ({ _tag: "HeraCliHookPoint", name });

/** A filing verb's argv is parsed and nothing else has happened: a failure refuses the command as misuse, exit 1. */
export const YAK_FILING = point<{ readonly verb: YakVerb }>("yak.filing");
/** The wire body, redacted, keyed and validated. An added field is scrubbed and sent; a changed contract field is not. */
export const YAK_SUBMISSION = point<Readonly<Record<string, unknown>>>("yak.submission");
/** The yak is delivered. A failure here is a `WARN`: the yak is stored, so the exit stays 0. */
export const YAK_RECEIPT = point<YakReceiptView>("yak.receipt");
/** The ranking is read and `--min-sightings` applied. A failure prints no ranking, exit 1. */
export const YAK_CLUSTERS = point<YakClustersView>("yak.clusters");
