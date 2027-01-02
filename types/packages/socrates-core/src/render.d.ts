/**
 * Entry rendering: every entry body is produced here from fixed templates, never written freehand by a model.
 *
 * Rendering is pure string assembly from literals and inputs (no clock, no locale, no map iteration), so the same
 * input renders byte-identically every time. Inputs that would break an entry's shape are refused with a typed
 * `EntryRenderError`, never silently rewritten, because matching and hashing run on the rendered text.
 *
 * Two kinds live in living docs as nested-bullet blocks: `decision` and `practice`. Two are Linear issues and
 * render as `{ title, description }`: `prd` and `conflict`.
 */
import { ENTRY_TITLE_MAX_LENGTH } from "./doc-surgery";
/**
 * How a doc entry is identified. Either a readable ID, which goes in the title line (`` - `ACME-P3` Title ``), or
 * an 8-hex content hash, which goes in the last nested bullet (`hash: <8 hex>`). Both are supported so that the
 * identity scheme can be chosen without changing a caller.
 */
export type EntryHandle = {
    id: string;
} | {
    hash: string;
};
export type Link = {
    label: string;
    url: string;
};
/** A calendar date as `YYYY-MM-DD`, with the cycle active when the entry was written, if any. */
export type EntryDate = {
    date: string;
    cycle?: number;
};
export type DecisionEntry = {
    handle: EntryHandle;
    title: string;
    statement: string;
    scope: string;
    source: Link;
    date: EntryDate;
    /** The handle of the entry that replaced this one; rendered as `-` when absent. */
    supersededBy?: string;
    /**
     * Where the decision was reviewed: the review issue's link and, when known, the human approver. Rendered as one
     * `reviewed:` bullet directly after `source:`. `approvedBy` follows `singleLine`: one line, trimmed, and refused
     * when empty or whitespace-only (omit it instead). Practices carry no review, so `PracticeEntry` omits this.
     */
    reviewed?: {
        issue: Link;
        approvedBy?: string;
    };
};
export type PracticeEntry = Omit<DecisionEntry, "scope" | "reviewed">;
export type PrdEntry = {
    prd: Link;
    /** The first and last decision IDs the PRD locked; equal when it locked one. */
    decisions: {
        first: string;
        last: string;
    };
    /** The display name of the person who confirmed the decisions, rendered as an @-mention. */
    confirmedBy: string;
    /** Locked decisions that touch another project, each with a link to that project. */
    crossProject: readonly {
        decision: string;
        project: Link;
    }[];
};
/**
 * One authoritative site a conflict links. `decisions` are the register IDs it involves at that site; they render
 * before the link, never inside its label, because Linear rewrites a doc link into a chip and the resolver reads
 * the IDs from the rest of the bullet line.
 */
export type ConflictSite = Link & {
    decisions?: readonly string[];
};
export type ConflictEntry = {
    title: string;
    summary: string;
    /** Every authoritative site involved: docs, register rows, issues, Canon, code. At least two. */
    sites: readonly ConflictSite[];
    /** A resolution a reviewer can accept, when one can be proposed. */
    proposedResolution?: string;
};
export type IssueEntry = {
    title: string;
    description: string;
};
export type EntryRenderReason = "title-multiline" | "title-too-long" | "title-autolinkable" | "field-multiline" | "field-empty" | "bad-link" | "bad-date" | "bad-handle" | "too-few-sites" | "bad-decision";
export declare class EntryRenderError extends Error {
    readonly reason: EntryRenderReason;
    constructor(reason: EntryRenderReason, detail: string);
}
export { ENTRY_TITLE_MAX_LENGTH };
/**
 * A register ID: an uppercase prefix of one or more segments, then a segment of letters and a number (`ACME-K11`,
 * `ACME-BILL-K4`, `SAAS-P3`), or a dash between the letters segment and the number (`NFR-FAILCLOSED-1`). The
 * resolver matches register rows and Plan bullets by this shape.
 */
export declare const DECISION_ID = "[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-[A-Z]+-?[1-9][0-9]*";
/**
 * A register ID as a structured site or range line cites it: any `DECISION_ID`, or a single-prefix register ID that
 * may be zero-padded (a short letter prefix, a dash, `0*<n>`). Wider than `DECISION_ID` on purpose: bare prose is scanned with
 * `DECISION_ID`, where a tracker key must not read as a register ID, while a line that is
 * structurally a site or range line has no such ambiguity.
 */
export declare const REGISTER_SITE_ID = "(?:[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-[A-Z]+-?[1-9][0-9]*|[A-Z][A-Z0-9]*-0*[1-9][0-9]*)";
/** A v3 doc's entry hash: 8 lowercase hex characters. Legacy hashes stay readable as IDs, so a conflict site may cite one. */
export declare const LEGACY_ENTRY_ID = "[0-9a-f]{8}";
declare const rendered: unique symbol;
/**
 * An entry block rendered by code (`renderDecision` / `renderPractice`), or derived from one by `foldedEntryMd` /
 * `demotedEntryMd`. `append_entry` and `supersede_entry` take only this, so a hand-built body does not type-check.
 */
export type RenderedEntry = string & {
    readonly [rendered]: true;
};
export declare function renderDecision(entry: DecisionEntry): RenderedEntry;
export declare function renderPractice(entry: PracticeEntry): RenderedEntry;
export declare function renderPrdEntry(entry: PrdEntry): IssueEntry;
export declare function renderConflictEntry(entry: ConflictEntry): IssueEntry;
/** `YYYY-MON-DD [cycle N]`, or `YYYY-MON-DD` with no cycle. */
export declare function formatEntryDate({ date, cycle }: EntryDate): string;
/**
 * Whether `text` ends with an odd run of backslashes. In CommonMark, a trailing `\` escapes the closing `]` of `[label](url)`,
 * turning the link into plain text, whereas an even run (`\\`) escapes the backslash itself and leaves `]` intact.
 */
export declare function hasOddTrailingBackslash(text: string): boolean;
/**
 * Whether `text` contains an unescaped CommonMark backtick run that lacks a matching equal-length closing run.
 * In CommonMark §6.1, code spans outrank `[label](url)` links, so an unmatched run inside `Link.label` can pair
 * across `](url)` with a backtick run in `Link.url` or surrounding template text and swallow the link into `<code>`.
 */
export declare function hasUnmatchedBackticks(text: string): boolean;
