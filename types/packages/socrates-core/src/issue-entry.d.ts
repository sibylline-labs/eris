/**
 * Issue entries from a candidate: a `prd` or `conflict` candidate's statement is a fixed markdown grammar, parsed
 * here into a `PrdEntry` or `ConflictEntry` and rendered by `render.ts`. The client checks a statement with
 * `issueEntryOf` before it leaves the machine, and the server files exactly what it returns, so both read one
 * grammar.
 *
 * PRD statement, in this order (blank lines ignored):
 *
 *     Decisions: `ACME-K1`–`ACME-K57`             (en dash, `-` or `..`; one ID when the PRD locked one)
 *     Confirmed by: dana                           (a leading @ is dropped)
 *     Decisions that touch other projects:         (optional)
 *     - `ACME-K4`: [Accounts](https://…)
 *
 * The PRD link is the candidate's title and source.
 *
 * Conflict statement:
 *
 *     <summary: one or more lines>
 *
 *     Authoritative sites:
 *     - [Label](https://…)
 *     - `ACME-K11`, `ACME-K12` in [PRD — Acme](https://…)
 *     - `NFR-FAILCLOSED-1` in [Canon](https://…)
 *
 *     Proposed resolution:                         (optional)
 *
 *     <text>
 *
 * Invariants:
 *  - Parsing is strict: a line the grammar does not place is refused with the reason, never dropped.
 *  - Every site ID is a register ID (`REGISTER_SITE_ID`) or an 8-hex legacy entry ID, the shapes the resolver reads back.
 *  - The answer-here footer is the renderer's: a statement that carries it is refused.
 */
import { type ConflictEntry, type IssueEntry, type Link, type PrdEntry } from "./render";
export type IssueEntryKind = "prd" | "conflict";
export type IssueEntryCandidate = {
    kind: IssueEntryKind;
    title: string;
    statement: string;
    source: string;
};
export type Parsed<T> = {
    ok: true;
    value: T;
} | {
    ok: false;
    reason: string;
};
/** A PRD candidate's statement as the entry it renders, with the PRD itself linked as `prd`. */
export declare function parsePrdStatement(statement: string, prd: Link): Parsed<PrdEntry>;
/** A conflict candidate's statement as the entry it renders, titled `title`. */
export declare function parseConflictStatement(statement: string, title: string): Parsed<ConflictEntry>;
/** The issue a `prd` or `conflict` candidate files as, or why its statement cannot be filed. */
export declare function issueEntryOf(candidate: IssueEntryCandidate): Parsed<IssueEntry>;
