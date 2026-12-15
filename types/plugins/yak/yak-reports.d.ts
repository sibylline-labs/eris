/**
 * yak-reports.ts — `eris yak reports`: the caller's org's own `--vendor` yak
 * reports with their Linear state; and `eris yak status <id>`: one of them with
 * its checkpoints. Loaded only when one of them dispatches (the manifest is
 * ./index.ts).
 *
 * The gateway answers `GET /v1/yaks/vendor-reports` for any authenticated
 * bearer, on the same product row as `eris yak status`. The dashboard's
 * `/v1/portal/yak/vendor-reports` is the session-only twin of the same read
 * and takes no bearer, so it is not used here. Which reports the caller sees
 * is the server's: it selects the rows the caller's org submitted.
 *
 * Invariants:
 *   - The request goes only to the url and bearer `resolveEndpoint` returns
 *     for the directory's selected org, never to a url built here.
 *   - The body is parsed against a schema that drops unknown keys, so a field
 *     the server adds is not re-printed in either rendering.
 *   - A report's summary is the org's own text but arrives as data: it is
 *     printed on one line with control characters removed.
 *   - A report id is checked before it enters the path, so a dot segment never
 *     reaches fetch (which would resolve it onto another route).
 *   - Every failure is the failure block on stderr, nothing on stdout, exit 1.
 */
import { type VerbContext } from "../../src/cli/plugin";
import * as Schema from "effect/Schema";
import { type AdminDeps, type Failure } from "./yak-admin";
export type YakReportsSlug = "yak-reports-forbidden" | "yak-reports-unavailable" | "yak-reports-unconfigured" | "vendor-report-not-found";
/** A checkpoint on a vendor report, as `GET /v1/yaks/vendor-reports/:id` and the checkpoint POST answer it. */
export declare const Checkpoint: Schema.Struct<{
    readonly id: Schema.String;
    readonly stage: Schema.String;
    readonly note: Schema.String;
    readonly release: Schema.optional<Schema.String>;
    readonly command: Schema.optional<Schema.String>;
    readonly reason: Schema.optional<Schema.String>;
    readonly created_at: Schema.String;
}>;
/** The shape of an id `eris yak issue --vendor` prints. */
export declare const REPORT_ID: RegExp;
export declare const reportNotFound: (what: string) => Failure;
/** One line: whitespace runs collapse to a space and other control characters are dropped. */
export declare const oneLine: (text: string) => string;
export declare function runReports(args: string[], ctx: VerbContext, deps?: AdminDeps): Promise<number>;
/** `eris yak status <id>`: one vendor report, its state and its checkpoints, the last one's next step after them. */
export declare function runReport(id: string, ctx: VerbContext, deps?: AdminDeps): Promise<number>;
