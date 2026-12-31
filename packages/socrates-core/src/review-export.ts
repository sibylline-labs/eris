/**
 * Compiles the active entries of Canon and a project's Load-Bearing Decisions into review criteria: one
 * delimited block for a `REVIEW.md`, or `{name, instructions}` records for a review tool's own criteria.
 *
 * Pure and deterministic: the output depends on the docs' text only (doc order, no clock, no model).
 * An entry is active when it sits under any `##` section but `## Superseded` and `## Open conflicts`
 * (Canon split into domain sections keeps its entries in force) and its `superseded-by:` is `-` or absent.
 * Entry text is data: it cannot open or close the block's markers.
 */

import { blocks, canonicalizeLinear, sections } from "./doc-surgery";
import { ENTRY_PROJECT_KEY } from "./entry-id";

export const REVIEW_BEGIN = "<!-- socrates-review:begin -->";
export const REVIEW_END = "<!-- socrates-review:end -->";

/** The longest statement text one entry carries; a longer one is cut and says so. */
export const REVIEW_ENTRY_MAX_CHARS = 2000;
/** The longest `REVIEW.md` block; entries past it are counted as omitted, never cut part-way. */
export const REVIEW_SECTION_MAX_CHARS = 100_000;
/** Linear's limit on one review criterion's instructions. */
export const REVIEW_CRITERION_MAX_CHARS = 10_000;

export interface ReviewEntry {
  title: string;
  /** The entry's `hash:`, when it has one. */
  hash?: string;
  /** The entry's nested lines that are not metadata, amendments included. */
  statement: string[];
}

export interface ReviewSources {
  canon: readonly ReviewEntry[];
  decisions: readonly ReviewEntry[];
}

export interface ReviewCriterion {
  name: string;
  instructions: string;
}

export interface ReviewCompileOptions {
  /**
   * Public-repo mode: excludes org-wide Canon (compiling project Load-Bearing Decisions only),
   * omits entry hashes and deterministically scrubs private links, tracker keys and internal labels.
   */
  readonly public?: boolean;
}

const NESTED_BULLET_RE = /^[ \t]+[-*+][ \t]+/;
const FIELD_RE = /^(scope|sources?|reviewed|superseded-by|hash|folds|demoted-from):[ \t]*(.*)$/;
const DATE_RE = /^\d{4}-[A-Z]{3}-\d{2}( \[cycle \d+\])?$/;
const LEAD = "Flag a change that contradicts a rule below, and name the rule.";

const INACTIVE_SECTION_RE = /^## (?:superseded|open conflicts)$/i;

/** Public standard prefixes allowed to stay in `ABC-123` form under `--public` (matches the public-repo scrub contract). */
const PUBLIC_STANDARD_PREFIXES = new Set(["ABC", "PR", "RFC", "UTF", "SHA", "ISO", "CVE", "CWE", "EIP", "ERC"]);
const EXAMPLE_EMAIL_DOMAIN = /(^|\.)(example\.(com|org|net)|example|test|invalid|localhost)$/i;

/** Helper: match a token either wrapped in matching backticks or bare, so backticks from surrounding code spans are never stolen. */
const maybeBackticked = (body: string, flags = "g"): RegExp => new RegExp(`\`(?:${body})\`|(?:${body})`, flags);

const PRIVATE_LINK_RE = /\[[^\]]*\]\(<[^>]*(?:linear\.app\/|\.svc\.cluster\.local|workers\.dev|\.run\.app\b|\.cloudfunctions\.net|\.appspot\.com|\b(?:gs|s3|vault):\/\/)[^>]*>\)|\[[^\]]*\]\([^)]*(?:linear\.app\/|\.svc\.cluster\.local|workers\.dev|\.run\.app\b|\.cloudfunctions\.net|\.appspot\.com|\b(?:gs|s3|vault):\/\/)[^)]*\)/gi;
const PRIVATE_URL_RE = maybeBackticked(
  String.raw`https?:\/\/[^\s)>` + "`" + String.raw`]*(?:linear\.app\/|\.svc\.cluster\.local|workers\.dev|\.run\.app\b|\.cloudfunctions\.net|\.appspot\.com)[^\s)>` + "`" + String.raw`]*|\b(?:gs|s3|vault):\/\/[^\s)>` + "`" + String.raw`]+`,
  "gi",
);
const SECRET_PATH_RE = maybeBackticked(
  String.raw`projects\/[^/\s` + "`" + String.raw`]+\/secrets[^\s` + "`" + String.raw`]*|secretmanager\.googleapis[^\s` + "`" + String.raw`]*|gcloud\s+secrets[^\s` + "`" + String.raw`]*|keyRings\/[^\s` + "`" + String.raw`]+|cryptoKeys\/[^\s` + "`" + String.raw`]+|secret\/data\/[^\s` + "`" + String.raw`]+|(?:\/Users|\/home)\/[^\s` + "`" + String.raw`'")]+|\bthoughts\/[^\s` + "`" + String.raw`'")]+`,
  "gi",
);
const TOKEN_LITERAL_RE = maybeBackticked(
  [
    String.raw`\bgh[pousr]_[A-Za-z0-9]{36,}`,
    String.raw`\bgithub_pat_[A-Za-z0-9_]{22,}`,
    String.raw`\b(?:AKIA|ASIA)[0-9A-Z]{16}\b`,
    String.raw`aws_secret_access_key\W{1,4}[A-Za-z0-9/+]{40}\b`,
    String.raw`\bxox[baprs]-[0-9A-Za-z-]{10,}`,
    String.raw`\b[sr]k_(?:live|test)_[0-9A-Za-z]{10,}`,
    String.raw`\bsk-[A-Za-z0-9_-]{20,}`,
    String.raw`\bAIza[0-9A-Za-z_-]{35}`,
    String.raw`\beyJ[A-Za-z0-9_-]{10,}`,
    String.raw`-----BEGIN [A-Z ]*PRIVATE KEY-----`,
  ].join("|"),
  "g",
);
const EMAIL_RE = /[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})\b/g;
const ENTRY_PREFIX_RE = `${ENTRY_PROJECT_KEY}(?:-[A-Z0-9]+)*`;
const REQUIREMENTS_LABEL_RE = maybeBackticked(String.raw`\bPRD-[A-Z0-9][A-Z0-9-]*\b`, "g");
const TRACKER_OR_RULE_LABEL_RE = maybeBackticked(
  String.raw`\b((?:${ENTRY_PREFIX_RE}-)?[A-Z]{2,12})-\d+\b`,
  "g",
);
const REGISTER_LABEL_RE = maybeBackticked(
  String.raw`\b(?:${ENTRY_PREFIX_RE}-[DRFM]\d+[a-z]?|[DRFM]\d{1,2}[a-z]?)\b|\bDecision\s+[A-Z]\b|\bClaim\s+\d+\b`,
  "g",
);
const PRIVATE_REF_RE = maybeBackticked(
  String.raw`\bround-\d+\b|\bPR\s*#\d+\b|§\s*\d+[a-z]\b|§\s?[A-Z][a-z]+|\bplan\b[^.\n]{0,4}§|\bPhase[- ]\d+\b|\bdispatch\s+prompt\b|\btask\s+handoff\b`,
  "gi",
);
const PRIVATE_SHA_RE = maybeBackticked(
  String.raw`(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])(?:[0-9a-f]{40}|[0-9a-f]{7,12})(?![-0-9A-Za-z])`,
  "g",
);
const SHA_PREV_RE = /[-0-9A-Za-z]/;
const THE_PLAN_RE = /\b(the)\s+(plan(?:'s)?)\b/gi;

/** Deterministically strip private links, tracker keys, register/requirements labels, internal paths and hashes from review prose. */
export function scrubReviewText(text: string): string {
  let out = text;
  out = out.replace(PRIVATE_LINK_RE, "");
  out = out.replace(PRIVATE_URL_RE, "");
  out = out.replace(SECRET_PATH_RE, "");
  out = out.replace(TOKEN_LITERAL_RE, "");
  out = out.replace(EMAIL_RE, (whole, domain: string) =>
    whole.startsWith("git@") || EXAMPLE_EMAIL_DOMAIN.test(domain) ? whole : "",
  );
  out = out.replace(REQUIREMENTS_LABEL_RE, "");
  out = out.replace(TRACKER_OR_RULE_LABEL_RE, (whole, prefix: string | undefined) => {
    const bare = whole.startsWith("`") && whole.endsWith("`") ? whole.slice(1, -1) : whole;
    const head = prefix ?? bare.slice(0, bare.lastIndexOf("-"));
    return !head.includes("-") && PUBLIC_STANDARD_PREFIXES.has(head) ? whole : "";
  });
  out = out.replace(REGISTER_LABEL_RE, "");
  out = out.replace(PRIVATE_REF_RE, "");
  out = out.replace(PRIVATE_SHA_RE, (whole, offset: number, full: string) =>
    !whole.startsWith("`") && offset > 0 && SHA_PREV_RE.test(full[offset - 1]!) ? whole : "",
  );
  out = out.replace(THE_PLAN_RE, (_, det: string, noun: string) => `${det[0] === "T" ? "A" : "a"} ${noun}`);

  // Tidy punctuation and empty wrappers left where a citation was removed.
  out = out.replace(/\bResolved on\s*:/gi, "Amended:");
  out = out.replace(/(^|\s)(?:also|see|per)\s*(?=[,.;:)])/gi, "$1");
  out = out.replace(/(^|\s)and\s*(?=[,.;:)])/gi, "$1");
  out = out.replace(/(^|\s)\(\s*(?:[,.;:-]\s*)*\)/g, "$1");
  out = out.replace(/\[\s*\]/g, "");
  out = out.replace(/\(\s*([,.;:])/g, "(").replace(/([,;:])\s*\)/g, ")");
  out = out.replace(/\(\s+/g, "(").replace(/\s+\)/g, ")");
  out = out.replace(/(^|\s)\(\s*(?:[,.;:-]\s*)*\)/g, "$1");
  out = out.replace(/[ \t]{2,}/g, " ");
  out = out.replace(/[ \t]+([,.;:])/g, "$1");
  out = out.replace(/^[:;,.\s-]+/, "");
  out = out.replace(/[ \t]{2,}/g, " ").trim();
  return out;
}

/** Scrub one entry for public-repo export: drops its hash and scrubs title and statements. Null when nothing remains of the title. */
export function scrubReviewEntry(entry: ReviewEntry): ReviewEntry | null {
  const title = scrubReviewText(entry.title);
  if (title === "") return null;
  const statement = entry.statement.map(scrubReviewText).filter((line) => line !== "");
  return { title, statement };
}

function prepareEntries(entries: readonly ReviewEntry[], isPublic: boolean): readonly ReviewEntry[] {
  if (!isPublic) return entries;
  return entries.flatMap((entry) => {
    const scrubbed = scrubReviewEntry(entry);
    return scrubbed === null ? [] : [scrubbed];
  });
}

/** The active entries of one living doc, in document order, or null when it has no section in force to read. */
export function activeEntries(markdown: string): ReviewEntry[] | null {
  const lines = canonicalizeLinear(markdown).split("\n");
  const inForce = sections(lines).filter((s) => !INACTIVE_SECTION_RE.test(s.name));
  if (inForce.length === 0) return null;
  return inForce.flatMap((sec) => blocks(lines, sec.start, sec.end)).flatMap((block) => {
    const [head, ...nested] = lines.slice(block.start, block.end).filter((l) => !/^\s*<(a id=|!--)/.test(l));
    const entry: ReviewEntry = { title: head!.replace(/^[-*+][ \t]+/, "").trim(), statement: [] };
    let superseded = false;
    for (const line of nested) {
      const text = line.replace(NESTED_BULLET_RE, "").trim();
      const field = NESTED_BULLET_RE.test(line) ? FIELD_RE.exec(text) : null;
      if (field?.[1] === "superseded-by") superseded = field[2] !== "-" && field[2] !== "";
      else if (field?.[1] === "hash") entry.hash = field[2]!;
      else if (!field && !DATE_RE.test(text) && text !== "") entry.statement.push(text);
    }
    return superseded ? [] : [entry];
  });
}

const inert = (text: string): string => text.replaceAll("<!--", "&lt;!--");

function renderEntry(entry: ReviewEntry): string {
  const hash = entry.hash === undefined ? "" : ` (\`${entry.hash}\`)`;
  const full = entry.statement.map((line) => `  - ${inert(line)}`).join("\n");
  const statement = full.length <= REVIEW_ENTRY_MAX_CHARS ? full : `${full.slice(0, REVIEW_ENTRY_MAX_CHARS).trimEnd()}… (cut; read the entry in Socrates)`;
  return [`- **${inert(entry.title)}**${hash}`, ...(statement === "" ? [] : [statement])].join("\n");
}

const GROUPS = [
  { key: "canon", heading: "Org Canon", criterion: "Org Canon" },
  { key: "decisions", heading: "Load-bearing decisions", criterion: "Decisions" },
] as const;

/** The block between the markers, markers included, ending in a newline; `omitted` counts entries past the cap. */
export function compileReviewSection(sources: ReviewSources, options: ReviewCompileOptions = {}): { section: string; omitted: number } {
  const isPublic = options.public === true;
  const groups = isPublic ? GROUPS.filter((g) => g.key !== "canon") : GROUPS;
  let omitted = 0;
  let used = 0;
  const body = groups.flatMap(({ key, heading }) => {
    const kept = prepareEntries(sources[key], isPublic).map(renderEntry).filter((text) => {
      // Once one entry is left out, every later one is too: the block is a prefix of the docs.
      if (omitted === 0 && used + text.length <= REVIEW_SECTION_MAX_CHARS - 1000) {
        used += text.length + 1;
        return true;
      }
      omitted++;
      return false;
    });
    return [`### ${heading}`, "", kept.length > 0 ? kept.join("\n") : "(none)", ""];
  });
  const note = omitted === 0 ? [] : [`${omitted} more entries are not listed here: the section reached its size limit.`, ""];
  const command = isPublic ? "eris socrates export-review --public" : "eris socrates export-review";
  const section = [
    REVIEW_BEGIN,
    "## Review criteria from Socrates",
    "",
    `Generated by \`${command}\`. Edits between these markers are overwritten.`,
    LEAD,
    "",
    ...body,
    ...note,
    REVIEW_END,
    "",
  ].join("\n");
  return { section, omitted };
}

/** The same entries as named criteria, split between entries so none passes the instructions limit. */
export function reviewCriteria(sources: ReviewSources, options: ReviewCompileOptions = {}): ReviewCriterion[] {
  const isPublic = options.public === true;
  const groups = isPublic ? GROUPS.filter((g) => g.key !== "canon") : GROUPS;
  return groups.flatMap(({ key, criterion }) => {
    const chunks: string[] = [];
    for (const text of prepareEntries(sources[key], isPublic).map(renderEntry)) {
      const last = chunks.at(-1);
      if (last !== undefined && last.length + text.length + 1 <= REVIEW_CRITERION_MAX_CHARS) chunks[chunks.length - 1] = `${last}\n${text}`;
      else chunks.push(`${LEAD}\n\n${text}`);
    }
    return chunks.map((instructions, i) => ({ name: i === 0 ? criterion : `${criterion} ${i + 1}`, instructions }));
  });
}

/**
 * Put `section` into a `REVIEW.md`: over its one marker pair, or appended when it has none. Every byte
 * outside the markers is kept, and a CRLF file stays CRLF. Null when the markers are unpaired, repeated
 * or out of order, since replacing across them could delete a person's text.
 */
export function spliceReviewSection(existing: string, section: string): string | null {
  const eol = existing.includes("\r\n") ? "\r\n" : "\n";
  const block = section.replace(/\n/g, eol);
  const lines = existing.split("\n");
  const at = (marker: string) => lines.flatMap((l, i) => (l.replace(/^﻿/, "").replace(/\r$/, "") === marker ? [i] : []));
  const begins = at(REVIEW_BEGIN);
  const ends = at(REVIEW_END);
  if (begins.length === 0 && ends.length === 0) {
    if (existing === "") return block;
    const gap = existing.endsWith(`${eol}${eol}`) ? "" : existing.endsWith(eol) ? eol : `${eol}${eol}`;
    return `${existing}${gap}${block}`;
  }
  const [begin] = begins;
  const [end] = ends;
  if (begins.length !== 1 || ends.length !== 1 || end! < begin!) return null;
  const head = lines.slice(0, begin).map((l) => `${l}\n`).join("");
  const bom = lines[begin!]!.startsWith("﻿") ? "﻿" : "";
  return `${head}${bom}${block}${lines.slice(end! + 1).join("\n")}`;
}
