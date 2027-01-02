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

import { ENTRY_HANDLE_ID, ENTRY_TITLE_MAX_LENGTH, LINE_BREAK, entryTitleLine, parseTitle, type Title } from "./doc-surgery";

/**
 * How a doc entry is identified. Either a readable ID, which goes in the title line (`` - `ACME-P3` Title ``), or
 * an 8-hex content hash, which goes in the last nested bullet (`hash: <8 hex>`). Both are supported so that the
 * identity scheme can be chosen without changing a caller.
 */
export type EntryHandle = { id: string } | { hash: string };

export type Link = { label: string; url: string };

/** A calendar date as `YYYY-MM-DD`, with the cycle active when the entry was written, if any. */
export type EntryDate = { date: string; cycle?: number };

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
  reviewed?: { issue: Link; approvedBy?: string };
};

export type PracticeEntry = Omit<DecisionEntry, "scope" | "reviewed">;

export type PrdEntry = {
  prd: Link;
  /** The first and last decision IDs the PRD locked; equal when it locked one. */
  decisions: { first: string; last: string };
  /** The display name of the person who confirmed the decisions, rendered as an @-mention. */
  confirmedBy: string;
  /** Locked decisions that touch another project, each with a link to that project. */
  crossProject: readonly { decision: string; project: Link }[];
};

/**
 * One authoritative site a conflict links. `decisions` are the register IDs it involves at that site; they render
 * before the link, never inside its label, because Linear rewrites a doc link into a chip and the resolver reads
 * the IDs from the rest of the bullet line.
 */
export type ConflictSite = Link & { decisions?: readonly string[] };

export type ConflictEntry = {
  title: string;
  summary: string;
  /** Every authoritative site involved: docs, register rows, issues, Canon, code. At least two. */
  sites: readonly ConflictSite[];
  /** A resolution a reviewer can accept, when one can be proposed. */
  proposedResolution?: string;
};

export type IssueEntry = { title: string; description: string };

export type EntryRenderReason =
  | "title-multiline"
  | "title-too-long"
  | "title-autolinkable"
  | "field-multiline"
  | "field-empty"
  | "bad-link"
  | "bad-date"
  | "bad-handle"
  | "too-few-sites"
  | "bad-decision";

export class EntryRenderError extends Error {
  constructor(
    readonly reason: EntryRenderReason,
    detail: string,
  ) {
    super(`${reason}: ${detail}`);
    this.name = "EntryRenderError";
  }
}

export { ENTRY_TITLE_MAX_LENGTH };

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"] as const;

const HANDLE_ID_EXACT = new RegExp(`^${ENTRY_HANDLE_ID}$`);

/**
 * A register ID: an uppercase prefix of one or more segments, then a segment of letters and a number (`ACME-K11`,
 * `ACME-BILL-K4`, `SAAS-P3`), or a dash between the letters segment and the number (`NFR-FAILCLOSED-1`). The
 * resolver matches register rows and Plan bullets by this shape.
 */
export const DECISION_ID = "[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-[A-Z]+-?[1-9][0-9]*";
const DECISION_ID_EXACT = new RegExp(`^${DECISION_ID}$`);

/**
 * A register ID as a structured site or range line cites it: any `DECISION_ID`, or a single-prefix register ID that
 * may be zero-padded (a short letter prefix, a dash, `0*<n>`). Wider than `DECISION_ID` on purpose: bare prose is scanned with
 * `DECISION_ID`, where a tracker key must not read as a register ID, while a line that is
 * structurally a site or range line has no such ambiguity.
 */
export const REGISTER_SITE_ID = `(?:${DECISION_ID}|[A-Z][A-Z0-9]*-0*[1-9][0-9]*)`;

/** A v3 doc's entry hash: 8 lowercase hex characters. Legacy hashes stay readable as IDs, so a conflict site may cite one. */
export const LEGACY_ENTRY_ID = "[0-9a-f]{8}";
const SITE_ID_EXACT = new RegExp(`^(?:${REGISTER_SITE_ID}|${LEGACY_ENTRY_ID})$`);

/** Single-line review footer for issue entries: the reply lands on this issue, never on a linked one. */
const ANSWER_HERE = "Answer on this issue. A comment here is authoritative, and Socrates carries it to every linked site.";

// ---------------------------------------------------------------------------
// doc entries
// ---------------------------------------------------------------------------

declare const rendered: unique symbol;
/**
 * An entry block rendered by code (`renderDecision` / `renderPractice`), or derived from one by `foldedEntryMd` /
 * `demotedEntryMd`. `append_entry` and `supersede_entry` take only this, so a hand-built body does not type-check.
 */
export type RenderedEntry = string & { readonly [rendered]: true };

export function renderDecision(entry: DecisionEntry): RenderedEntry {
  return renderDocEntry(entry, [`scope: ${singleLine("scope", entry.scope)}`], entry.reviewed);
}

export function renderPractice(entry: PracticeEntry): RenderedEntry {
  return renderDocEntry(entry, []);
}

function renderDocEntry(entry: PracticeEntry, kindFields: readonly string[], reviewed?: DecisionEntry["reviewed"]): RenderedEntry {
  const title = checkTitle(entry.title);
  const handle = checkHandle(entry.handle);
  const titleLine = entryTitleLine("id" in handle ? handle.id : null, title);
  const fields = [
    singleLine("statement", entry.statement),
    ...kindFields,
    `source: ${renderSourceLink(entry.source)}`,
    ...(reviewed === undefined ? [] : [renderReviewed(reviewed)]),
    formatEntryDate(entry.date),
    `superseded-by: ${entry.supersededBy === undefined ? "-" : singleLine("supersededBy", entry.supersededBy)}`,
    ...("hash" in handle ? [`hash: ${handle.hash}`] : []),
  ];
  return [titleLine, ...fields.map((field) => `  - ${field}`)].join("\n") as RenderedEntry;
}

function renderReviewed({ issue, approvedBy }: NonNullable<DecisionEntry["reviewed"]>): string {
  const link = renderSourceLink(issue);
  if (approvedBy === undefined) return `reviewed: ${link}`;
  const approver = singleLine("reviewed.approvedBy", approvedBy);
  if (approver === "") throw new EntryRenderError("field-empty", "reviewed.approvedBy must not be empty; omit it when the approver is unknown");
  return `reviewed: ${link} · approved by ${approver}`;
}

// ---------------------------------------------------------------------------
// issue entries
// ---------------------------------------------------------------------------

export function renderPrdEntry(entry: PrdEntry): IssueEntry {
  const first = singleLine("decisions.first", entry.decisions.first);
  const last = singleLine("decisions.last", entry.decisions.last);
  const range = first === last ? `decision \`${first}\` was` : `decisions \`${first}\`–\`${last}\` were`;
  const title = checkTitle(`PRD authored: ${singleLine("prd.label", entry.prd.label)}`);
  const lines = [
    `PRD authored: ${renderSourceLink(entry.prd)}; ${range} discussed and confirmed by @${singleLine("confirmedBy", entry.confirmedBy)}.`,
  ];
  if (entry.crossProject.length > 0) {
    lines.push("", "Decisions that touch other projects:");
    for (const { decision, project } of entry.crossProject) {
      lines.push(`- \`${singleLine("crossProject.decision", decision)}\`: ${renderLink(project)}`);
    }
  }
  lines.push("", ANSWER_HERE);
  return { title, description: lines.join("\n") };
}

export function renderConflictEntry(entry: ConflictEntry): IssueEntry {
  const title = checkTitle(entry.title);
  if (entry.sites.length < 2) {
    throw new EntryRenderError("too-few-sites", `a conflict links at least two sites, got ${entry.sites.length}`);
  }
  const lines = [entry.summary.trim(), "", "Authoritative sites:", ...entry.sites.map(renderSite)];
  if (entry.proposedResolution !== undefined) {
    lines.push("", "Proposed resolution:", "", entry.proposedResolution.trim());
  }
  lines.push("", ANSWER_HERE);
  return { title, description: lines.join("\n") };
}

function renderSite(site: ConflictSite): string {
  const decisions = (site.decisions ?? []).map((id) => {
    if (!SITE_ID_EXACT.test(id)) throw new EntryRenderError("bad-decision", `${JSON.stringify(id)} is not a register ID such as ACME-K11, or an 8-hex legacy entry ID`);
    return `\`${id}\``;
  });
  return decisions.length === 0 ? `- ${renderLink(site)}` : `- ${decisions.join(", ")} in ${renderLink(site)}`;
}

// ---------------------------------------------------------------------------
// fields
// ---------------------------------------------------------------------------

/** `YYYY-MON-DD [cycle N]`, or `YYYY-MON-DD` with no cycle. */
export function formatEntryDate({ date, cycle }: EntryDate): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const [year, month, day] = match === null ? [0, 0, 0] : [Number(match[1]), Number(match[2]), Number(match[3])];
  if (match === null || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    throw new EntryRenderError("bad-date", `${JSON.stringify(date)} is not a calendar date as YYYY-MM-DD`);
  }
  if (cycle !== undefined && !(Number.isSafeInteger(cycle) && cycle >= 0)) {
    throw new EntryRenderError("bad-date", `cycle ${cycle} is not a non-negative integer`);
  }
  const label = `${match[1]}-${MONTHS[month - 1]}-${match[3]}`;
  return cycle === undefined ? label : `${label} [cycle ${cycle}]`;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/** The entry-title rule `applyOps` and the submit server enforce (`parseTitle`), raised as an `EntryRenderError`. */
function checkTitle(title: string): Title {
  const parsed = parseTitle(title);
  if (parsed.ok) return parsed.title;
  const reason = parsed.refusal.kind === "bad-title" ? parsed.refusal.reason : "too-long";
  if (reason === "multi-line") throw new EntryRenderError("title-multiline", "an entry title is one line");
  if (reason === "autolinkable") {
    throw new EntryRenderError("title-autolinkable", "an entry title names something Linear autolinks: put a dotted name in backticks");
  }
  throw new EntryRenderError(
    "title-too-long",
    `an entry title is 1 to ${ENTRY_TITLE_MAX_LENGTH} characters, got ${title.trim().length}`,
  );
}

function checkHandle(handle: EntryHandle): EntryHandle {
  if ("id" in handle) {
    if (!HANDLE_ID_EXACT.test(handle.id)) {
      throw new EntryRenderError("bad-handle", `${JSON.stringify(handle.id)} is not an entry ID such as ACME-P3`);
    }
    return handle;
  }
  if (!/^[0-9a-f]{8}$/.test(handle.hash)) {
    throw new EntryRenderError("bad-handle", `${JSON.stringify(handle.hash)} is not 8 lowercase hex characters`);
  }
  return handle;
}

/** A field rendered inside one nested bullet: a line break would end the bullet early. */
function singleLine(field: string, value: string): string {
  if (LINE_BREAK.test(value)) throw new EntryRenderError("field-multiline", `${field} must be one line`);
  return value.trim();
}

/**
 * Whether `text` ends with an odd run of backslashes. In CommonMark, a trailing `\` escapes the closing `]` of `[label](url)`,
 * turning the link into plain text, whereas an even run (`\\`) escapes the backslash itself and leaves `]` intact.
 */
export function hasOddTrailingBackslash(text: string): boolean {
  let count = 0;
  for (let i = text.length - 1; i >= 0 && text[i] === "\\"; i--) count++;
  return count % 2 === 1;
}

/**
 * Whether `text` contains an unescaped CommonMark backtick run that lacks a matching equal-length closing run.
 * In CommonMark §6.1, code spans outrank `[label](url)` links, so an unmatched run inside `Link.label` can pair
 * across `](url)` with a backtick run in `Link.url` or surrounding template text and swallow the link into `<code>`.
 */
export function hasUnmatchedBackticks(text: string): boolean {
  let i = 0;
  while (i < text.length) {
    if (text[i] === "\\" && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (text[i] === "`") {
      let len = 0;
      while (i + len < text.length && text[i + len] === "`") len++;
      let k = i + len;
      let matched = false;
      while (k < text.length) {
        if (text[k] === "`") {
          let closeLen = 0;
          while (k + closeLen < text.length && text[k + closeLen] === "`") closeLen++;
          k += closeLen;
          if (closeLen === len) {
            matched = true;
            break;
          }
        } else {
          k++;
        }
      }
      if (!matched) return true;
      i = k;
      continue;
    }
    i++;
  }
  return false;
}

/**
 * A candidate's `source` is any absolute http(s) URL, and RFC 3986 allows ( ) < > ` in one, while raw `\`, `` ` ``,
 * and `< >` break or escape CommonMark link destinations (`\)`, unenclosed destinations, code spans). Both doc-entry
 * `source` and PRD-entry `prd` (which `issueEntryOf` builds from `candidate.source`) percent-encode them idempotently:
 * links embedded inside a `statement` (`crossProject` and `conflict.sites`) are the author's own Markdown, and raw
 * `( ) < > \ `` ` `` there are a refusal, not a rewrite.
 */
function encodeLinkDestination(url: string): string {
  return url.replace(/[()<>\\`]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function renderSourceLink({ label, url }: Link): string {
  if (!/^https?:\/\/[^\s\u0000-\u001f\u007f]+$/.test(url)) {
    throw new EntryRenderError("bad-link", `link url ${JSON.stringify(url)} must be an http(s) URL with no spaces or control characters`);
  }
  return renderLink({ label, url: encodeLinkDestination(url) });
}

function renderLink({ label, url }: Link): string {
  const trimmed = label.trim();
  if (
    LINE_BREAK.test(label) ||
    /[[\]<>]/.test(label) ||
    trimmed.length === 0 ||
    hasOddTrailingBackslash(trimmed) ||
    hasUnmatchedBackticks(trimmed)
  ) {
    throw new EntryRenderError(
      "bad-link",
      `link label ${JSON.stringify(label)} must be one line with no brackets, angle brackets, unmatched backticks, or odd trailing backslash`,
    );
  }
  if (!/^https?:\/\/[^\s\u0000-\u001f\u007f()<>\\`]+$/.test(url)) {
    throw new EntryRenderError(
      "bad-link",
      `link url ${JSON.stringify(url)} must be an http(s) URL with no spaces, control characters, backslashes, backticks, or parentheses`,
    );
  }
  return `[${trimmed}](${url})`;
}
