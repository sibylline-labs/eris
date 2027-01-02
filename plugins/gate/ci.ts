/**
 * ci.ts — the pure core of `eris gate ci`: one required check driven by the org's hosted policy and
 * settings, never by a local doctrine file.
 *
 *   - `PullRequestEvent`: the fields of GitHub's `pull_request` event the check reads, decoded
 *     strictly (extra keys allowed), so a malformed event fails closed (`gate-ci-event-invalid`).
 *   - `issueKeyFrom`: the PR's issue key, from the head ref first, then the title.
 *   - `decideCi`: the route. A key runs the ticketed legs (profile when `check_profile_in_ci: on`,
 *     monotone, unlock); no key and an allowlisted author, or `untracked_prs: warn|allow`, runs
 *     the surfaces and monotone legs (no registered surface may change untracked, and no
 *     monotone-governed file — registry, vocabularies, review skills, or ratchets — may widen);
 *     no key under `block` fails `gate-issue-missing`.
 *   - `postureFromBundle`: the hosted bundle's doctrine, read as `readDoctrine` reads a file.
 *   - `getOnlyFetch`: the fetch the verb's one gateway endpoint is built on; a non-GET is refused
 *     before the network and reported to the caller, so the verb cannot write whatever the client exposes.
 */

import * as Schema from "effect/Schema";
import {
  decodeResult,
  type DoctrineRead,
  type GateDoctrinePolicy,
  type GateEscalation,
  gateMode,
  type GateMode,
  type GateProfile,
  type GateReceipt,
  type GatesCiSettings,
  type GatesOrgBundle,
  joinGateMode,
  readDoctrine,
  renderBundle,
  ROUTING_PROFILES,
  type RoutingProfile,
  sha256Hex,
} from "eris/gates-contract";
import { block, precondition, stop } from "./failure";
import { effectiveClass } from "./floor";
import { evidenceLines } from "./shape";
import { SCOPE_GATE } from "./slice";

export { SCOPE_GATE };

const Sha = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/i, { expected: "a full 40-hex commit sha" }));

/** The `pull_request` event fields `gate ci` reads; every other key is allowed and ignored. */
export const PullRequestEvent = Schema.Struct({
  pull_request: Schema.Struct({
    number: Schema.optionalKey(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1))),
    title: Schema.String,
    head: Schema.Struct({ ref: Schema.String, sha: Sha }),
    base: Schema.Struct({ sha: Sha, repo: Schema.optionalKey(Schema.Struct({ full_name: Schema.String })) }),
    user: Schema.Struct({ login: Schema.String }),
    labels: Schema.optionalKey(Schema.Array(Schema.Struct({ name: Schema.String }))),
  }),
});
export type PullRequestEvent = typeof PullRequestEvent.Type;

/** Positive pull request number (1..10 digits, no leading zero). */
export const PR_NUMBER_RE = /^[1-9][0-9]{0,9}$/;
const REPO_SLUG_RE = /^[A-Za-z0-9_.][A-Za-z0-9_.-]*\/[A-Za-z0-9_.][A-Za-z0-9_.-]*$/;

/** True when `slug` is a clean two-segment `owner/repo` identifier with no dot-traversal or leading dash. */
export function isValidRepoSlug(slug: string): boolean {
  if (!REPO_SLUG_RE.test(slug)) return false;
  const [owner, name] = slug.split("/");
  return owner !== undefined && name !== undefined && owner !== "." && owner !== ".." && name !== "." && name !== "..";
}

/** Stop with `gate-ci-event-invalid` naming `what`. */
export function eventInvalid(what: string, fix = 'Run gate ci on a pull_request event: --event "$GITHUB_EVENT_PATH" (from a workflow triggered by pull_request) or --pr <N>. '): never {
  return precondition("gate-ci-event-invalid", what, fix.trimEnd());
}

function decodePullRequestEvent(where: string, raw: unknown, fix?: string): PullRequestEvent {
  const decoded = decodeResult(PullRequestEvent, raw);
  if (decoded._tag === "Success") return decoded.success;
  const first = decoded.failure.issues[0];
  return eventInvalid(`${where}: not a pull_request event (${first === undefined ? "undecodable" : `${first.path.join(".") || "event"}: ${first.message}`})`, fix);
}

/** The event file's text, decoded, or `gate-ci-event-invalid` naming why. */
export function decodeEvent(where: string, text: string): PullRequestEvent {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return eventInvalid(`${where}: not JSON`);
  }
  return decodePullRequestEvent(where, raw);
}

/** A single pull request JSON object from `gh api repos/<owner>/<repo>/pulls/<N>`, wrapped and decoded through `PullRequestEvent`. */
export function decodePrPayload(where: string, text: string): PullRequestEvent {
  const fix = "Check 'gh auth status' and that the pull request exists, then re-run 'eris gate ci --pr <N>'.";
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return eventInvalid(`${where}: not JSON`, fix);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return eventInvalid(`${where}: expected a pull request JSON object`, fix);
  }
  return decodePullRequestEvent(where, { pull_request: raw }, fix);
}

const REF_KEY = /(?:^|\/)([a-z]{2,5}-[0-9]+)(?:-|$)/i;
const TITLE_KEY = /\b([A-Z]{2,5}-[0-9]+)\b/;

/** Where a PR's issue key came from. */
export type KeySource = "ref" | "title" | "none";

/** The issue key and where it was read: the head ref's `<team>-<n>` segment first, then the title. */
export function issueKeyFrom(ref: string, title: string): { readonly key: string | null; readonly from: KeySource } {
  const r = REF_KEY.exec(ref);
  if (r !== null) return { key: r[1]!.toUpperCase(), from: "ref" };
  const t = TITLE_KEY.exec(title);
  return t !== null ? { key: t[1]!, from: "title" } : { key: null, from: "none" };
}

export type Leg = "profile" | "monotone" | "unlock" | "surfaces";

/** The route a PR takes: the ticketed legs, the untracked surfaces + monotone legs (with an optional WARN line), or a refusal. */
export type CiRoute =
  | { readonly kind: "ticketed"; readonly key: string; readonly legs: readonly Leg[] }
  | { readonly kind: "untracked"; readonly warn: string | null; readonly why: "bot" | "warn" | "allow"; readonly legs: readonly Leg[] }
  | { readonly kind: "missing" };

export function decideCi(input: { readonly key: string | null; readonly author: string; readonly ci: GatesCiSettings }): CiRoute {
  if (input.key !== null) {
    return { kind: "ticketed", key: input.key, legs: [...(input.ci.check_profile_in_ci === "on" ? (["profile"] as const) : []), "monotone", "unlock"] };
  }
  if (input.ci.bot_allowlist.includes(input.author)) return { kind: "untracked", warn: null, why: "bot", legs: ["surfaces", "monotone"] };
  switch (input.ci.untracked_prs) {
    case "block":
      return { kind: "missing" };
    case "warn":
      return {
        kind: "untracked",
        warn: "WARN gate ci: the PR names no issue key (untracked_prs: warn); only its surfaces and monotone bar are checked",
        why: "warn",
        legs: ["surfaces", "monotone"],
      };
    case "allow":
      return { kind: "untracked", warn: null, why: "allow", legs: ["surfaces", "monotone"] };
  }
}

export function issueMissing(ref: string, title: string): never {
  return precondition(
    "gate-issue-missing",
    `the PR names no issue key (head ref ${ref}, title ${JSON.stringify(title)}), and the org's untracked_prs is block`,
    "Put the issue key in the PR title (ABC-123: ...) or the branch name (<you>/abc-123-...); a title edit re-runs the check.",
  );
}

export interface UntrackedDoorHits {
  readonly reached?: readonly { readonly surface: string; readonly door: string }[] | undefined;
  readonly changed?: readonly string[] | undefined;
}

export function untrackedSurface(author: string, hits: readonly string[], doors: UntrackedDoorHits = {}): never {
  const reached = doors.reached ?? [];
  const changed = doors.changed ?? [];
  const parts: string[] = [];
  if (hits.length > 0) parts.push(`changes ${hits.length} path(s) on a registered surface or its registry: ${hits.join(", ")}`);
  if (reached.length > 0) parts.push(`reaches ${reached.length} linked door(s): ${reached.map((r) => `${r.door} (${r.surface})`).join(", ")}`);
  if (changed.length > 0) parts.push(`alters ${changed.length} linked door(s): ${changed.join(", ")}`);
  const detail = parts.length > 0 ? parts.join("; ") : "touches a registered surface";
  return precondition(
    "gate-ci-bot-surface",
    `the untracked PR by ${author} ${detail}`,
    "A surface change needs an issue: put its key in the PR title or branch so the ticketed legs (profile, monotone, unlock) run.",
  );
}

/** The hosted bundle's doctrine, read exactly as a pulled `doctrine.md` is. */
export function postureFromBundle(bundle: GatesOrgBundle): DoctrineRead {
  return readDoctrine(renderBundle(bundle)["doctrine.md"] ?? "");
}

/** The `understand-scope` escalation trigger that marks a change as a one-way door. */
export const ONE_WAY_DOOR_TRIGGER = "one-way-door" as const;

const PROFILE_LINE = /^[*_]{0,3}profile[*_]{0,3}:\s*(.+)$/i;
const KEY_VALUE_LINE = /^[*_]{0,3}([a-z][a-z0-9_-]*)[*_]{0,3}[ \t]*:[ \t]*[*_]{0,3}(.+)$/i;
const INLINE_TRIGGER_KEY = /(^|[^a-z0-9_-])[*_]{0,3}triggers?[*_]{0,3}[ \t]*:[ \t]*[*_]{0,3}/gi;
const FIELD_SEPARATOR_BEFORE = /(?:[,;|—–(]|\s+--?)[ \t*_]*$/;
const LINE_SPLIT = /\r\n|[\r\n\u2028\u2029]/;
const KEBAB_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const NEGATION_LEAD_WORDS = new Set(["no", "not"]);
const METADATA_KEYS = new Set([
  "note",
  "notes",
  "reason",
  "rationale",
  "why",
  "comment",
  "comments",
  "context",
  "surface",
  "surfaces",
  "profile",
  "scope",
  "impact",
  "user_impact",
  "user-impact",
  "door",
  "pr",
  "issue",
  "commit",
  "head",
  "branch",
  "recorded-at",
  "actor",
  "verdict",
]);
const METADATA_CLAUSE = /^[*_]{0,3}([a-z][a-z0-9_-]*)[*_]{0,3}[ \t]*:[*_]{0,3}[ \t]+/i;
const TRIGGER_CONNECTORS = new Set(["and"]);
const SEMI_DELIMS = new Set([";"]);
const LIST_DELIMS = new Set([",", "+", "&", "|", "/"]);

/** Strip Markdown blockquote/list prefixes, backticks, and symmetric outer quotes or parens from one trigger-candidate line. */
function normalizeTriggerLine(line: string): string {
  let cur = line.replace(/`/g, "").trim();
  for (;;) {
    const next = cur
      .replace(/^>\s*/, "")
      .replace(/^[-*+]\s+/, "")
      .replace(/^\d+[.)]\s+/, "")
      .trim();
    if (next === cur) break;
    cur = next;
  }
  for (;;) {
    if ((cur.startsWith('"') && cur.endsWith('"')) || (cur.startsWith("'") && cur.endsWith("'"))) {
      cur = cur.slice(1, -1).trim();
      continue;
    }
    const unwrapped = unwrapOuterParens(cur);
    if (unwrapped !== cur) {
      cur = unwrapped;
      continue;
    }
    break;
  }
  return cur;
}

/** Replace unmatched `(` and `)` characters with spaces in O(n) so an unclosed outer `(` cannot hide later list items or balanced inner pairs. */
function cleanUnbalancedParens(s: string): string {
  const drop = new Uint8Array(s.length);
  const stack: number[] = [];
  let hasUnmatched = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === "(") {
      stack.push(i);
    } else if (ch === ")") {
      if (stack.length > 0) stack.pop();
      else {
        drop[i] = 1;
        hasUnmatched = true;
      }
    }
  }
  if (stack.length === 0 && !hasUnmatched) return s;
  for (const idx of stack) drop[idx] = 1;
  let out = "";
  for (let i = 0; i < s.length; i++) {
    out += drop[i] === 1 ? " " : s[i]!;
  }
  return out;
}

/** Return the prefix of `s` before the first top-level dash separator (`—`, `–`, or whitespace-framed `-`/`--`). */
function beforeTopLevelDash(s: string): string {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      if (depth > 0) depth--;
    } else if (depth === 0) {
      if (ch === "—" || ch === "–") return s.slice(0, i);
      if (ch === "-" && i > 0 && /\s/.test(s[i - 1]!)) {
        const dashEnd = s[i + 1] === "-" ? i + 2 : i + 1;
        if (dashEnd < s.length && /\s/.test(s[dashEnd]!)) return s.slice(0, i);
      }
    }
  }
  return s;
}

/** Unwrap matching outer `(...)` in O(n) when the whole string is enclosed in balanced outer pairs. */
function unwrapOuterParens(s: string): string {
  const cur = s.trim();
  if (!cur.startsWith("(") || !cur.endsWith(")")) return cur;
  const stack: number[] = [];
  const pair = new Map<number, number>();
  for (let i = 0; i < cur.length; i++) {
    if (cur[i] === "(") stack.push(i);
    else if (cur[i] === ")" && stack.length > 0) pair.set(stack.pop()!, i);
  }
  let lo = 0;
  let hi = cur.length - 1;
  while (lo < hi && cur[lo] === "(" && pair.get(lo) === hi) {
    lo++;
    hi--;
    while (lo <= hi && /\s/.test(cur[lo]!)) lo++;
    while (hi >= lo && /\s/.test(cur[hi]!)) hi--;
  }
  return lo === 0 && hi === cur.length - 1 ? cur : cur.slice(lo, hi + 1);
}

/** Split `s` on single-character delimiters in `delims` only outside balanced `(...)`. */
function splitTopLevel(s: string, delims: ReadonlySet<string>): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === "(") depth++;
    else if (ch === ")" && depth > 0) depth--;
    else if (depth === 0 && delims.has(ch)) {
      parts.push(s.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(s.slice(start));
  return parts;
}

/** Strip parenthetical `(...)` spans and any unmatched `)` in a single O(n) pass. */
function stripParentheticals(s: string): string {
  let depth = 0;
  let out = "";
  for (const ch of s) {
    if (ch === "(") {
      if (depth === 0) out += " ";
      depth++;
    } else if (ch === ")") {
      if (depth > 0) depth--;
    } else if (depth === 0) {
      out += ch;
    }
  }
  return out;
}

/** Clean whitespace-separated words in one colon-free trigger segment. */
function segmentWords(text: string): string[] {
  return text
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/^[*_["'(]+/, "").replace(/[*_\])"']+$/, "").toLowerCase())
    .filter((w) => w !== "");
}

/** Parse kebab-case trigger tokens from the payload after `trigger:` / `triggers:`. */
function parseTriggerValue(raw: string): string[] {
  const balanced = cleanUnbalancedParens(raw).trim();
  const unwrapped = unwrapOuterParens(balanced.replace(/^[\s*_["']+|[\s*_\]["']+$/g, ""));
  if (unwrapped === "") return [];
  const out: string[] = [];
  let sawAny = false;
  const semiClauses = splitTopLevel(unwrapped, SEMI_DELIMS);
  for (let ci = 0; ci < semiClauses.length; ci++) {
    const clause = semiClauses[ci]!.trim();
    if (clause === "") continue;
    // Skip subsequent `;`-separated clauses that open a known non-trigger metadata field (e.g. `; note: ...`, `; surfaces: auth`),
    // while keeping colon-bearing triggers (e.g. `; U2:auth`, `; held: one-way-door`, `; cross-repo-seam: eris`).
    if (ci > 0) {
      const meta = METADATA_CLAUSE.exec(clause);
      if (meta !== null && METADATA_KEYS.has(meta[1]!.toLowerCase())) continue;
    }
    for (const rawPart of splitTopLevel(clause, LIST_DELIMS)) {
      const beforeDash = beforeTopLevelDash(rawPart).trim().replace(/^[\s*_["']+|[\s*_\]["']+$/g, "");
      const partUnwrapped = unwrapOuterParens(beforeDash);
      const subParts = partUnwrapped !== beforeDash ? splitTopLevel(partUnwrapped, LIST_DELIMS) : [partUnwrapped];
      for (const subPart of subParts) {
        const withoutParens = stripParentheticals(subPart);
        const head = (withoutParens.split(/\.(?:\s|$)/)[0] ?? "").trim().replace(/^[\s*_["']+|[\s*_\]["']+$/g, "");
        if (head === "") continue;
        const colonIdx = head.indexOf(":");
        const pieces = colonIdx === -1 ? [head] : [head.slice(0, colonIdx), head.slice(colonIdx + 1)];
        for (let pi = 0; pi < pieces.length; pi++) {
          const words = segmentWords(pieces[pi]!);
          if (words.length === 0) continue;
          if (pi === 0 && words[0] === "none") {
            if (!sawAny) return [];
            continue;
          }
          if (NEGATION_LEAD_WORDS.has(words[0]!)) {
            sawAny = true;
            continue;
          }
          sawAny = true;
          for (const w of words) {
            if (TRIGGER_CONNECTORS.has(w)) continue;
            if (KEBAB_NAME.test(w)) out.push(w);
          }
        }
      }
    }
  }
  return out;
}

/** Collect every inline `trigger:` / `triggers:` match in `rest`, optionally requiring a preceding field separator. */
function inlineTriggerMatches(rest: string, requireSeparator: boolean): Array<{ readonly start: number; readonly end: number }> {
  const matches: Array<{ readonly start: number; readonly end: number }> = [];
  INLINE_TRIGGER_KEY.lastIndex = 0;
  for (;;) {
    const m = INLINE_TRIGGER_KEY.exec(rest);
    if (m === null) break;
    const lead = m[1] ?? "";
    const beforeTrigger = rest.slice(0, m.index + lead.length);
    if (!requireSeparator || FIELD_SEPARATOR_BEFORE.test(beforeTrigger)) {
      matches.push({ start: m.index, end: m.index + m[0].length });
    }
  }
  return matches;
}

/**
 * Parse held `trigger:` / `triggers:` declarations from evidence lines, including Markdown
 * blockquotes/bullets/numbered/quoted/parenthesized lines, multi-trigger lists, and inline
 * `trigger:` annotations on structured `key: value` lines (scanning every occurrence on a line).
 * Returns lowercased kebab-case trigger tokens; `trigger: none ...` / `trigger: no ...` yields none.
 */
export function parseTriggerLines(lines: ReadonlyArray<string>): string[] {
  const triggers: string[] = [];
  for (const rawLine of lines) {
    for (const subLine of rawLine.split(LINE_SPLIT)) {
      const norm = normalizeTriggerLine(subLine);
      if (norm === "") continue;
      const kv = KEY_VALUE_LINE.exec(norm);
      if (kv === null) continue;
      const key = kv[1]!.toLowerCase();
      const rest = kv[2]!;
      if (key === "trigger" || key === "triggers") {
        const extra = inlineTriggerMatches(rest, true);
        if (extra.length === 0) {
          triggers.push(...parseTriggerValue(rest));
        } else {
          triggers.push(...parseTriggerValue(rest.slice(0, extra[0]!.start)));
          for (let i = 0; i < extra.length; i++) {
            const sliceEnd = i + 1 < extra.length ? extra[i + 1]!.start : rest.length;
            triggers.push(...parseTriggerValue(rest.slice(extra[i]!.end, sliceEnd)));
          }
        }
        continue;
      }
      const inline = inlineTriggerMatches(rest, key !== "profile");
      for (let i = 0; i < inline.length; i++) {
        const sliceEnd = i + 1 < inline.length ? inline[i + 1]!.start : rest.length;
        triggers.push(...parseTriggerValue(rest.slice(inline[i]!.end, sliceEnd)));
      }
    }
  }
  return triggers;
}

/** Parse `profile: <name>` declarations from already-cleaned evidence lines (first kebab-case token, lowercased, stripping surrounding Markdown emphasis). */
export function parseProfileLines(lines: ReadonlyArray<string>): string[] {
  const names: string[] = [];
  for (const line of lines) {
    const m = PROFILE_LINE.exec(line);
    if (m === null) continue;
    const raw = m[1]!.replace(/^[\s*_]+/, "");
    const tok = (raw.split(/[\s(:,;).—–]+/)[0] ?? "").replace(/[*_]+$/, "").toLowerCase();
    if (KEBAB_NAME.test(tok)) names.push(tok);
  }
  return names;
}

/** Verified inline text evidence on a non-SKIPPED `understand-scope` receipt; fails closed (`gate-check-failed`) if any text item does not match its recorded sha256 digest. */
export function verifiedScopeTexts(r: GateReceipt, issue: string): string[] {
  const texts: string[] = [];
  for (const [i, e] of r.evidence.entries()) {
    if (e.kind !== "text") continue;
    if (sha256Hex(e.content) !== e.sha256) {
      stop(
        block(
          "gate-check-failed",
          `${SCOPE_GATE} receipt on ${issue} has evidence[${i}] (text) that does not match its sha256`,
          `Inspect the ${SCOPE_GATE} receipt on ${issue}; tampered receipt evidence cannot establish the work profile.`,
          3,
        ),
      );
    }
    texts.push(e.content);
  }
  return texts;
}

const modeCovers = (a: GateMode, b: GateMode): boolean => joinGateMode(a, b) === a;

/**
 * Whether `candidate` is strictly stricter than `base`:
 * - when both are built-in routing work profiles (`ROUTING_PROFILES`: `spine` < `deep`), by rank;
 * - otherwise, when both exist in `profiles`, when `candidate` requires every gate `base` requires
 *   at an effective mode (including `policy.profile_gates`) at least as strict as `base`'s, forbids
 *   every gate `base` forbids, and strictly adds at least one required/forbidden gate or stricter
 *   effective gate mode.
 * Close profiles (e.g. `terminus`), custom profiles that lower a `profile_gates` raise on `base`,
 * and unknown custom names therefore never replace a work profile.
 */
export function profileStrictlyHigher(
  candidate: string,
  base: string,
  profiles: Readonly<Record<string, GateProfile>>,
  policy?: GateDoctrinePolicy | null | undefined,
): boolean {
  if (candidate === base) return false;
  const candIdx = ROUTING_PROFILES.indexOf(candidate as RoutingProfile);
  const baseIdx = ROUTING_PROFILES.indexOf(base as RoutingProfile);
  if (candIdx !== -1 && baseIdx !== -1) return candIdx > baseIdx;
  const candP = Object.hasOwn(profiles, candidate) ? profiles[candidate] : undefined;
  const baseP = Object.hasOwn(profiles, base) ? profiles[base] : undefined;
  if (candP === undefined || baseP === undefined) return false;
  const candReq = new Set(candP.require);
  const baseReq = new Set(baseP.require);
  const candForbid = new Set(candP.forbid);
  const baseForbid = new Set(baseP.forbid);
  let modeStricter = false;
  for (const g of baseReq) {
    if (!candReq.has(g)) return false;
    const candMode = gateMode(policy, g, candidate);
    const baseMode = gateMode(policy, g, base);
    if (!modeCovers(candMode, baseMode)) return false;
    if (candMode !== baseMode) modeStricter = true;
  }
  const coversForbid = [...baseForbid].every((g) => candForbid.has(g));
  return coversForbid && (candReq.size > baseReq.size || candForbid.size > baseForbid.size || modeStricter);
}

export interface CiProfileInput {
  readonly issue: string;
  readonly policy: GateDoctrinePolicy | null | undefined;
  readonly profiles: Readonly<Record<string, GateProfile>>;
  /** Issue receipts ordered oldest-first by server `created_at` (tie-broken by listing order). */
  readonly receipts: ReadonlyArray<GateReceipt>;
  readonly receiptAt?: ReadonlyMap<GateReceipt, string> | undefined;
  /** Optional verified artifact bytes per `understand-scope` receipt, read only when its inline text evidence carries no `profile:` line (`null` records an unverifiable artifact and fails closed). */
  readonly artifactBytes?: ReadonlyMap<GateReceipt, Uint8Array | null> | undefined;
  readonly proseCutoverAt?: string | undefined;
  readonly requireMandate?: boolean | undefined;
}

export interface ResolvedCiProfile {
  readonly name: string;
  readonly source: "default" | "understand-scope" | "escalate-on";
  /** Every contributing profile (`profile_default`, accepted `understand-scope` escalations, and `"deep"` when `escalate_on` fires), so `profile_gates` raises join monotonically. */
  readonly profiles: readonly string[];
  /** Monotonic union of required gates across `profiles` (empty when `missing` is set). */
  readonly require: readonly string[];
  /** Monotonic union of forbidden gates across `profiles` (empty when `missing` is set). */
  readonly forbid: readonly string[];
  /** First contributing profile absent from `input.profiles`, when the org bundle omits a required default or escalated profile (caller fails closed with `gate-profile-unknown`). */
  readonly missing?: { readonly name: string; readonly source: "default" | "understand-scope" | "escalate-on" } | undefined;
}

/**
 * Resolve the effective work profile and monotonic gate set for `eris gate ci`'s `profile` leg:
 * starts from the active posture's `profile_default` (default `spine`), joins any stricter profile
 * recorded on a non-SKIPPED `understand-scope` receipt for `issue` (failing closed on tampered inline
 * text digests or unverifiable artifact bytes), and unconditionally joins `deep` when the issue's
 * effective `user_impact` (folded across all classed receipts on `issue`) matches `policy.escalate_on`
 * (failing closed if `deep` is absent from `profiles`).
 */
export function resolveCiProfile(input: CiProfileInput): ResolvedCiProfile {
  const defaultName = input.policy?.profile_default ?? "spine";
  const active: Array<{ readonly name: string; readonly source: "default" | "understand-scope" | "escalate-on" }> = [{ name: defaultName, source: "default" }];
  let best: { readonly name: string; readonly source: "default" | "understand-scope" | "escalate-on" } = active[0]!;
  const scopeReceipts = input.receipts.filter((r) => r.issue === input.issue && r.gate === SCOPE_GATE && r.verdict !== "SKIPPED");
  for (const r of scopeReceipts) {
    const inlineTexts = verifiedScopeTexts(r, input.issue);
    let names = parseProfileLines(evidenceLines(inlineTexts));
    if (names.length === 0) {
      if (input.artifactBytes !== undefined) {
        const bytes = input.artifactBytes.get(r);
        if (bytes === null || bytes === undefined) {
          stop(
            block(
              "gate-check-failed",
              `${SCOPE_GATE} receipt on ${input.issue} carries no inline profile: line and its artifact bytes could not be verified`,
              `Re-record ${SCOPE_GATE} on ${input.issue} with an inline 'profile: <name>' evidence line or a stored artifact copy.`,
              3,
            ),
          );
        }
        names = parseProfileLines(evidenceLines([], bytes));
      }
    }
    for (const candidate of names) {
      if (profileStrictlyHigher(candidate, defaultName, input.profiles, input.policy)) {
        if (!active.some((a) => a.name === candidate)) {
          active.push({ name: candidate, source: "understand-scope" });
        }
        if (best.name === defaultName || profileStrictlyHigher(candidate, best.name, input.profiles, input.policy)) {
          best = { name: candidate, source: "understand-scope" };
        }
      }
    }
  }
  const escalateOn: ReadonlyArray<GateEscalation> = input.policy?.escalate_on ?? [];
  const classed = input.receipts.filter((r) => r.issue === input.issue && r.user_impact !== undefined);
  if (classed.length > 0 && escalateOn.length > 0) {
    const { cls } = effectiveClass(classed, {
      issue: input.issue,
      receiptAt: input.receiptAt,
      proseCutoverAt: input.proseCutoverAt,
      requireMandate: input.requireMandate,
    });
    if (cls !== undefined && cls !== "U0" && (escalateOn as readonly string[]).includes(cls)) {
      if (!active.some((a) => a.name === "deep")) {
        active.push({ name: "deep", source: "escalate-on" });
        best = { name: "deep", source: "escalate-on" };
      }
    }
  }
  const profiles = active.map((a) => a.name);
  const missing = active.find((a) => !Object.hasOwn(input.profiles, a.name));
  if (missing !== undefined) {
    return { name: best.name, source: best.source, profiles, require: [], forbid: [], missing };
  }
  const reqSeen = new Set<string>();
  const require: string[] = [];
  const forbidSeen = new Set<string>();
  const forbid: string[] = [];
  for (const a of active) {
    const p = input.profiles[a.name]!;
    for (const g of p.require) {
      if (!reqSeen.has(g)) {
        reqSeen.add(g);
        require.push(g);
      }
    }
    for (const g of p.forbid) {
      if (!forbidSeen.has(g)) {
        forbidSeen.add(g);
        forbid.push(g);
      }
    }
  }
  return { name: best.name, source: best.source, profiles, require, forbid };
}

/** A request the GET-only fetch refused: its method and its URL without the query. */
export interface WriteRefusal {
  readonly method: string;
  readonly url: string;
}

/** The `gate-ci-write-refused` block for `r`. */
export const writeRefused = (r: WriteRefusal) =>
  block(
    "gate-ci-write-refused",
    `gate ci refused a ${r.method} to ${r.url}: it reads the gateway and writes nothing`,
    "Report it: a gate ci leg tried to write. The check's client is GET-only, and nothing was sent.",
    3,
  );

/**
 * `inner` (default the global fetch) for GET only: any other method is told to `onRefuse` and rejected
 * without calling `inner`. The gates client reads any rejection as unreachable, so the caller keeps
 * what `onRefuse` was told and stops with `gate-ci-write-refused` itself.
 */
// lift-candidate: read-only-http — refuse non-GET before the network
export function getOnlyFetch(inner: typeof globalThis.fetch | undefined, onRefuse: (method: string, url: string) => void): typeof globalThis.fetch {
  const base = inner ?? globalThis.fetch;
  const guarded = (input: Parameters<typeof globalThis.fetch>[0], init?: Parameters<typeof globalThis.fetch>[1]): Promise<Response> => {
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (method !== "GET") {
      const url = (input instanceof Request ? input.url : String(input)).split("?")[0]!;
      onRefuse(method, url);
      return Promise.reject(new Error(`gate ci refused a ${method} to ${url}`));
    }
    return base(input, init);
  };
  return guarded as typeof globalThis.fetch;
}
