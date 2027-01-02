/**
 * Surgery on a Socrates living-doc body, and the one pipe that writes it back.
 *
 * Linear takes a document's content only as a whole markdown body, with no partial
 * patch and no compare-and-swap. So a write is: fetch, splice locally, re-fetch and
 * check the body is unchanged, write the full body, re-fetch and verify. Every
 * guard runs before the write: a frozen doc, a truncated fetch, a trailing base
 * read missing known written entries, a splice that would drop an entry or a
 * register row, and a bad title all refuse with a typed `Refusal`, and nothing
 * reaches the port's `write`.
 *
 * Entry identity is injected (`EntryIdentity`): this module never decides how an
 * entry is named, only that every named entry of the live doc survives.
 *
 * Web APIs only: the consumer is a Cloudflare Worker.
 */
import type { RenderedEntry } from "./render";
/** Why a splice or a write did not happen. Every member is terminal for its call. */
export type Refusal = {
    kind: "frozen";
} | {
    kind: "truncated";
    marker: string;
} | {
    kind: "shrink";
    missingIds: string[];
    missingRowKeys: string[];
} | {
    kind: "bad-title";
    reason: "empty" | "multi-line" | "too-long" | "autolinkable";
    title: string;
} | {
    kind: "bad-entry";
    reason: string;
} | {
    kind: "unidentified-entry";
} | {
    kind: "section-not-found";
    section: string;
} | {
    kind: "entry-not-found";
    id: string;
} | {
    kind: "ambiguous-entry";
    id: string;
    count: number;
} | {
    kind: "row-not-found";
    decisionId: string;
} | {
    kind: "ambiguous-row";
    decisionId: string;
    count: number;
} | {
    kind: "bad-row";
    reason: string;
} | {
    kind: "anchor-not-found";
} | {
    kind: "ambiguous-anchor";
    count: number;
} | {
    kind: "doc-not-found";
    docId: string;
} | {
    kind: "stale-base";
    missingIds: string[];
} | {
    kind: "changed-before-write";
} | {
    kind: "verify-failed";
    missingIds: string[];
    unexpectedIds: string[];
    missingRowKeys: string[];
    unexpectedRowKeys: string[];
} | {
    kind: "existence-check-failed";
    reason: string;
};
/** One splice. Ops apply in order, each to the body the previous one produced. */
export type SurgeryOp = 
/** Insert a rendered entry at the top of `section` (null: the top of a sectionless doc). */
{
    op: "append_entry";
    section: string | null;
    entryMd: RenderedEntry;
}
/**
 * Move entry `targetId` out of the active section that holds it to the top of `## Superseded`, re-rendered as
 * `supersededEntryMd` when given, with its `superseded-by:` field set to `supersededBy` when given. `newEntryMd`,
 * the entry that replaces it, goes to the top of `section` (the target's own section when omitted); without one the
 * entry is retired, and an entry already under `## Superseded` is skipped.
 */
 | {
    op: "supersede_entry";
    targetId: string;
    newEntryMd?: RenderedEntry;
    section?: string;
    supersededEntryMd?: RenderedEntry;
    supersededBy?: string;
}
/** Replace the narrative under `section` (up to the next heading or `---`). */
 | {
    op: "replace_section";
    section: string;
    bodyMd: string;
}
/** Replace the one register-table row keyed `` `decisionId` ``. */
 | {
    op: "replace_register_row";
    decisionId: string;
    rowMd: string;
}
/** Replace text that occurs exactly once in the body. */
 | {
    op: "patch_prose";
    oldString: string;
    newString: string;
};
/** Names an entry. `entryId` sees one entry block (its title bullet and nested lines) and returns its own ID, or null. */
export interface EntryIdentity {
    entryId(block: string): string | null;
}
declare const verified: unique symbol;
/** A body that passed every guard. Only this module mints one, so only the guarded pipes can reach `write`/`create`. */
export type VerifiedBody = string & {
    readonly [verified]: true;
};
declare const titled: unique symbol;
/** An entry title that is one line of 1–80 characters with nothing Linear autolinks. Only `parseTitle` mints one. */
export type Title = string & {
    readonly [titled]: true;
};
declare const docTitled: unique symbol;
/** A Linear document title that is one non-empty line of 1–500 characters. Only `parseDocTitle` mints one. */
export type DocTitle = string & {
    readonly [docTitled]: true;
};
export interface FetchedDoc {
    readonly id: string;
    readonly title: string;
    readonly body: string;
}
export interface DocParent {
    readonly kind: "project" | "initiative" | "issue" | "team";
    readonly id: string;
}
/** The Linear client, injected so a caller can drive it with a leased token. `findByTitle` throws when it cannot tell. */
export interface LinearDocPort {
    fetch(docId: string): Promise<FetchedDoc | null>;
    write(docId: string, body: VerifiedBody): Promise<void>;
    findByTitle(parent: DocParent, title: DocTitle | Title): Promise<FetchedDoc | null>;
    create(parent: DocParent, title: DocTitle | Title, body: VerifiedBody): Promise<FetchedDoc>;
}
export interface OpReceipt {
    op: SurgeryOp["op"];
    id?: string;
}
export interface SkippedOp {
    op: SurgeryOp["op"];
    id: string;
    reason: "seen-already";
}
type Refused = {
    ok: false;
    refusal: Refusal;
};
export type ApplyResult = {
    ok: true;
    body: string;
    applied: OpReceipt[];
    skipped: SkippedOp[];
} | Refused;
export type WriteResult = {
    ok: true;
    status: "written" | "unchanged";
    applied: OpReceipt[];
    skipped: SkippedOp[];
    bodySha256: string;
    canonicalMatch: boolean;
} | {
    ok: false;
    written: boolean;
    refusal: Refusal;
};
export interface WriteDocOptions {
    /**
     * Entry IDs known to have been written to this doc before this call. When the
     * fetched base body is missing any of them (a trailing read), `writeDoc` refuses
     * with `stale-base` before splicing or writing.
     */
    readonly knownEntryIds?: readonly string[];
}
export type EnsureResult = {
    ok: true;
    status: "exists" | "created";
    doc: FetchedDoc;
} | Refused;
/** The longest entry title, counted on the bare title: an entry's readable-ID handle is not part of it. */
export declare const ENTRY_TITLE_MAX_LENGTH = 80;
/** The longest Linear document title. Matches `SOCRATES_DOC_TITLE_MAX_LENGTH` in the socrates v1 contract. */
export declare const DOC_TITLE_MAX_LENGTH = 500;
/** Every character a renderer or a Linear body treats as a line end: a title or row that carries one is not one line. */
export declare const LINE_BREAK: RegExp;
/** A readable entry ID as an entry's title line carries it (`ACME-P3`, `ACME-K10`). */
export declare const ENTRY_HANDLE_ID = "[A-Z][A-Z0-9]*-[A-Z]+[1-9][0-9]*";
/** Reverse Linear's observed save-time rewrites, then normalise blank lines and the trailing newline. */
export declare function canonicalizeLinear(body: string): string;
/** Parse an entry title. Linear autolinks a bare `name.tld`, after which the stored title never matches the sent one. */
export declare function parseTitle(raw: string): {
    ok: true;
    title: Title;
} | Refused;
/** Parse a Linear document title. Document titles are plain-text headings, not markdown, so they take no autolink check and use `DOC_TITLE_MAX_LENGTH`. */
export declare function parseDocTitle(raw: string): {
    ok: true;
    title: DocTitle;
} | Refused;
/** An entry's top bullet line: the readable-ID handle in a code span, then the title. */
export declare function entryTitleLine(handleId: string | null, title: Title): string;
/** Read the text of an entry's top bullet (after `- `): strip a leading readable-ID handle, then parse the bare title. */
export declare function parseEntryTitleLine(text: string): {
    ok: true;
    handleId: string | null;
    title: Title;
} | Refused;
interface Section {
    name: string;
    header: number;
    /** First line after the header. */
    start: number;
    /** One past the last line: the next heading, a `---` footer rule, or the end. */
    end: number;
}
interface Block {
    start: number;
    end: number;
}
export declare function sections(lines: string[]): Section[];
/** Entry blocks in `[start, end)`: an optional anchor line, a top-level bullet, and every indented or comment line after it. */
export declare function blocks(lines: string[], start: number, end: number): Block[];
/** An entry as a doc holds it: its block, the section it sits in, and whether it is in force there. */
export interface HeldEntry {
    readonly md: string;
    readonly section: string;
    readonly active: boolean;
}
/** The entry `id` names: the one in force, else the newest one under `## Superseded`, else null. An ID two active entries share is refused. */
export declare function findEntry(body: string, id: string, identity: EntryIdentity): {
    ok: true;
    entry: HeldEntry | null;
} | Refused;
/**
 * The copy of entry block `md` (one read from a doc, already rendered by code there) another doc takes: every field kept, in force again (`superseded-by: -`), and a
 * `demoted-from:` field naming where it came from. `handleId` gives it a readable ID of the destination's, in place
 * of any it had; without one it keeps its own. `from` is one line.
 */
export declare function demotedEntryMd(md: string, { from, handleId }: {
    readonly from: string;
    readonly handleId?: string;
}): RenderedEntry;
/** The entry `md` that folds the entry `foldedMd`, known as `foldedId`, into one: a `folds:` field names it and each issue an amendment on it was resolved on. */
export declare function foldedEntryMd(md: RenderedEntry, folded: {
    readonly id: string;
    readonly md: string;
}): RenderedEntry;
/**
 * Apply `ops` to `body`, purely. A frozen or truncated body refuses before any op runs;
 * the result refuses if it lost an entry ID or a register-row key the input held.
 */
export declare function applyOps(body: string, ops: readonly SurgeryOp[], identity: EntryIdentity): ApplyResult;
/**
 * Fetch `docId`, check it is writable and carries every entry ID in `options.knownEntryIds`,
 * apply `ops`, re-fetch and check nothing changed, write the full body, then re-fetch and
 * verify every entry ID and register-row key the write carried is stored, and nothing else
 * appeared. Byte equality is reported (`canonicalMatch`), never required: Linear rewrites
 * markdown on save.
 */
export declare function writeDoc(port: LinearDocPort, docId: string, ops: readonly SurgeryOp[], identity: EntryIdentity, options?: WriteDocOptions): Promise<WriteResult>;
/**
 * Return the doc titled exactly `title` under `parent`, creating it only when the
 * lookup succeeded and found none. A lookup that fails refuses: read as "absent", a
 * transient error would mint a duplicate.
 */
export declare function ensureDoc(port: LinearDocPort, parent: DocParent, title: DocTitle | Title, initialBody: string): Promise<EnsureResult>;
export {};
