/**
 * redact.ts — our redaction pass, run over every outbound text: a Yak
 * submission (plugins/yak/yak-submit.ts) and a Socrates candidate, after the
 * gitleaks scan (./scan.ts). Exported as `eris/yak-redact` too, so a server
 * re-runs the same rules.
 *
 * Agent-authored Yak bodies are free text persisted server-side and posted
 * to an issue tracker. Redaction belongs in this CLI, which sees the material
 * first: nothing on the server can un-see it. An agent reporting a broken
 * harness may paste an env dump.
 *
 * PURE: no I/O, no filesystem, no network, no config load, no added latency.
 * `redact()` runs on `summary` / `body` / `evidence` BEFORE key derivation
 * so the Actor's re-derived key agrees with the
 * client's — deriving from unredacted text would guarantee a mismatch on
 * every report.
 *
 * TWENTY CLASSES, applied in a fixed pipeline order, most-specific first.
 * Order is load-bearing for four reasons:
 *
 *   1. A JSON-embedded GCP private key ("private_key":"-----BEGIN...") is
 *      also a syntactic match for the generic PEM-block pattern (`[\s\S]*?`
 *      matches escaped `\n` sequences same as it matches real newlines). The
 *      GCP-specific pass runs first so that case is classified and redacted
 *      as `gcp-private-key`, not `pem`, and is never double-counted by the
 *      generic pass that follows.
 *   2. `auth-header` runs before `assignment`, because "Authorization: Bearer
 *      …" is ALSO a syntactic match for the generic NAME:value scrub (`AUTH`
 *      is in the assignment name list and `Authorization` starts with it).
 *      Running auth-header first means the marker is in place before
 *      `assignment`'s pass ever sees that text, so it is classified once, as
 *      the more specific class.
 *   3. The credentials eris is handed (`ERIS_CREDENTIALS`, `sib-token` first)
 *      run right after `jwt`, before `aws-key`, `github-token` and `sk-key`. A
 *      token's base64url secret can itself contain `-sk-`
 *      (where `\bsk-` holds after the `-`) or `ghp_…`, so any of those classes
 *      running first would replace only the embedded run and leave
 *      `sib_<orgId>_<head>` in plaintext. It also runs before `assignment`, so
 *      `ERIS_TOKEN=sib_…` is classified once, as the more specific class.
 *   4. `aws-key`'s key-id regex runs twice: right after those credentials, and
 *      again after `conn-string`, just before `assignment`. A marker is
 *      non-word on both sides and carries a `:`, and a pass that runs after
 *      another one meets that pass's markers. Each single position breaks
 *      `redact()`'s idempotence:
 *        - early only: `AWS_KEY_ID_RE` is `\b`-anchored, so a key id glued to a
 *          later class's match (`AKIA…ghp_…`, or a 31-character conn-string
 *          scheme) finds no boundary, and that class's marker hands it one on
 *          a second pass;
 *        - late only: a key id that is a conn-string's user
 *          (`scheme://AKIA…@host`) leaves conn-string no `:` until the key-id
 *          marker supplies one on a second pass, and an earlier unanchored or
 *          case-insensitive class (`google-api-key` inside an
 *          `aws_secret_access_key` value, `auth-header` on `…AUTHORIZATION:`)
 *          takes part of an id before it is seen.
 *      The early run catches every id that already has its boundaries, so
 *      the classes after it see a marker. The late run catches the ids that a
 *      later marker gave a boundary. `assignment` cannot split an id: its
 *      name needs a `\b` at the identifier's start.
 *
 * MARKER GUARD. Each pass runs sequentially over the STRING RESULT of the
 * previous pass, and the `«redacted:<class>»` marker matches none of the
 * patterns below by its own shape (verified in tests/yak-redact.test.ts —
 * idempotence and "marker is never re-matched"). Four passes are the
 * exception: each takes an arbitrary run as the value at a position —
 * `assignment` (after the operator), `auth-header` (the credential after the
 * scheme), `gcp-private-key` (the JSON string) and `conn-string` (the password
 * in the userinfo) — and a marker a pass left at that position, its own
 * included, is exactly such a run. A pass
 * may decline such a value, so that the more specific class stays the only
 * one classified and counted, only where declining leaves in place nothing
 * but the marker and text that cannot be secret:
 *
 *   - `assignment` declines a value that is EXACTLY one marker (`MARKER`):
 *     bare or alone in matching quotes, and ending where an unquoted value
 *     would end, or at the backtick that closes its code span. The name stays,
 *     as it does for any redacted value.
 *   - `auth-header` declines a credential that is exactly one marker, ending
 *     at whitespace, after a known scheme word (`AUTH_DECLINED`). `assignment`
 *     must honour that too, or it would take `Authorization` as a governed
 *     name and `Bearer` as its value (`AUTH_DECLINED_RE`).
 *   - `gcp-private-key` declines a JSON string value that is exactly one
 *     marker; it takes any string, so it would otherwise re-match its own.
 *   - `conn-string` never declines: its scheme and host runs have no fixed
 *     edge, so with no separator around the span they can carry secret text.
 *
 * A quoted value runs on over any text glued after its closing quote, up to
 * where an unquoted value would end: in sh, `token="abc"def` is the one value
 * `abcdef`, so the glued text may be secret. Stopping at the quote would also
 * leave `«redacted:assignment»def`, which a second pass redacts again.
 *
 * A value that runs on past a marker (`«redacted:sk-key»` followed by the tail
 * of a key longer than that class's cap, or by `.`, `%21`, `:x-oauth-…`) is
 * NOT declined: the run is redacted and both classes are counted. That
 * over-counts, but declining on the marker alone would ship the tail.
 * `assignment` also redacts every assignment that begins inside such a value
 * (`assignmentRanges`), so a tail cannot swallow an adjacent `"name": value`.
 * No bespoke "already redacted" bookkeeping is needed.
 *
 * NO CATASTROPHIC BACKTRACKING. This runs on agent-authored text of
 * arbitrary shape mid-task, so every pattern here is either a fixed-literal
 * scan, a single unambiguous character class with a quantifier, or the
 * standard `(?:[^"\\]|\\.)*` safe-JSON-string idiom (mutually exclusive
 * alternatives, no ambiguity for the engine to search). None of them nest a
 * quantified group inside another quantified group over an unbounded class —
 * the shape that produces exponential blowup. `ASSIGNMENT_RE`'s NAME group is
 * `[A-Za-z0-9_]{0,60}WORD[A-Za-z0-9_]{0,60}` — two BOUNDED, non-nested
 * quantifiers either side of a fixed-literal alternation, not a lookahead —
 * so a worst-case backtrack is O(60) per candidate `\b` position, never
 * exponential in input length. See the "pathological input" tests for the
 * exercised worst cases. No pattern carries a lookbehind either: the bun this
 * repo pins cannot compile one to native code, so the whole pattern would run
 * in the regex interpreter, about ten times slower on every input
 * (`rules/regex-no-lookbehind.yml`).
 *
 * NAME MATCHING (`ASSIGNMENT_RE`): the governed word must appear ANYWHERE inside the identifier token —
 * prefix, suffix, or infix, `_`-delimited or not — not just as the token's
 * own prefix. `_` is a `\w` character, so `\bTOKEN` never matches the
 * `TOKEN` in `GITHUB_TOKEN` (no boundary between `_` and `T`); the original
 * prefix-only pattern therefore missed the dominant real-world shape,
 * `*_TOKEN` / `*_SECRET` / `*_API_KEY` (`DATABASE_PASSWORD`, `CLERK_API_KEY`,
 * `ERIS_YAKS_TOKEN` — this CLI's own bearer — among others). The fix wraps
 * the alternation in a bounded `[A-Za-z0-9_]{0,60}` on each side instead of
 * anchoring it to the start, and the surrounding `\b`s still require the
 * WHOLE token to be an identifier (no partial match inside a longer
 * non-identifier run) — outer boundaries are unaffected by *where* in the
 * token the word sits. Case-insensitive (`gi`), which is what catches the
 * lowercase `aws_session_token` shape.
 *
 * NAME MATCHING — HYPHENATED NAMES (fixed, the same class of miss one
 * separator over): `[A-Za-z0-9_]` excludes `-`, so `x-api-key`,
 * `api-key`, and `private-key` — the standard HTTP-header and YAML-config
 * spelling — broke into non-governed halves at the hyphen (`api`/`key`,
 * `private`/`key`; neither half alone is a governed word) and shipped in
 * plaintext, even though the underscore-joined spelling (`API_KEY`,
 * `PRIVATE_KEY`) already matched. The prefix/suffix class is now
 * `[A-Za-z0-9_-]`, and the two-word alternatives (`PRIVATE_KEY`, `API_KEY`,
 * `ACCESS_KEY`, `CLIENT_SECRET`) use `[_-]` in place of a literal `_` for
 * their internal separator, so both spellings match. The single-word
 * governed terms (SECRET, TOKEN, AUTH, …) already matched a hyphenated
 * neighbor by accident before this fix — they stand alone as their own
 * hyphen-bounded identifier regardless of what the surrounding class
 * allows — which is why `client-secret`/`access-token` were never in the
 * leak list, only the two-word phrases were.
 *
 * `.` is deliberately NOT added to this class, despite being another
 * realistic dotted-config-key separator (`service.api.key`). Unlike `-`,
 * `.` is also the sentence-ending and file-extension character, and this
 * codebase's own convention — used throughout this file's comments and
 * `docs/YAK.md` — is `word.ext: description` (`yak-redact.ts: the
 * redaction pass`). Merging across `.` would turn every such reference
 * whose filename happens to start with a governed word (`auth.md: …`,
 * `token.ts: …`) into a false-positive `NAME: value` match, which is a
 * common and realistic yak-report shape, not a contrived one. `-` doesn't
 * carry that collision (English prose runs `word-word`, not
 * `sentence.-next`), so it clears the bar `.` doesn't. If a dotted-config
 * shape becomes a real, observed miss, it needs its own scoped pattern
 * (e.g. anchored to a known key vocabulary) rather than widening this
 * general-purpose class further.
 *
 * LONG RUNS: most patterns bound the run they take, and no bound may decide
 * what ships. Lifting a bound in place is not the fix: the longer match would
 * swallow a name glued to the credential (`<credential>password= <secret>`),
 * and that name's value would ship. So every pass keeps its bounded match, and
 * what lies past a bound is redacted as well, on top of everything the passes
 * find:
 *
 *   - A pass that stops at its bound leaves a mark after its marker
 *     (`BoundedRun`). The rest of the run stays in the text while the later
 *     passes look for names and secrets in it, and is dropped at the end.
 *   - A shape whose bound falls before its end (a URL's password, a JWT's
 *     payload, a governed name) does not match at all when it is longer.
 *     `longRuns` finds those without a bound.
 *   - An `assignment` value is scanned for a second time without the
 *     `VALUE_BOUND`, only in a text longer than it.
 *
 * `writeRanges` redacts the union of all of these and the `assignment` values.
 * The secrets in `ERIS_CREDENTIALS` are not bounded runs: their issuer fixes
 * the length, and text glued after one is other text.
 *
 * MINIMUM UNQUOTED VALUE LENGTH (fixed, found while rebuilding the negative
 * corpus): the unquoted value alternative requires >= 4 non-whitespace
 * chars, not >= 1. No real credential this pass targets is 1-3 characters;
 * requiring 4 is what keeps `Session: 3 of 4 workers failed to start` from
 * matching as `Session: «redacted:assignment»` (captured value `"3"`) while
 * costing nothing against any real secret shape — every positive fixture in
 * the test file is one to three orders of magnitude longer than 4 chars.
 * Quoted values keep no minimum: an explicit `"…"` or `'…'` is already a
 * stronger structural signal of an intentional value than bare unquoted text
 * is, so a short quoted value (`"token": "x"` in a JSON fixture) is left
 * alone by this rule (it may still be caught by GCP's own JSON-string
 * pattern where relevant).
 *
 * THE NAME: VALUE TRADE-OFF (deliberate, NOT "fixed" — a structural ambiguity,
 * not a bug): `seed: 4815162342 (deterministic replay)` and
 * `- SECRET_SCANNING: enabled` are syntactically indistinguishable from a
 * real `SEED=<wallet-seed>` or `CLIENT_SECRET: <credential>` assignment —
 * both are `NAME` `[:=]` `value`, and this pass has no semantic model of
 * "this NAME is a log field, that NAME is a credential." The minimum-length
 * fix above removes the cheapest false positives (single-digit/short
 * values); it does NOT and cannot resolve this class, because a real seed
 * or session value can legitimately be exactly as long as a fake one. The
 * deliberate choice: keep matching. A false positive here costs one line's
 * readability (the marker plus the surrounding sentence are still legible,
 * and `--no-redact` exists for exactly this complaint); a miss costs a
 * leaked credential. Those costs are not symmetric, so this pass is tuned
 * toward over-redaction on ambiguous `NAME: value` shapes rather than
 * under-redaction. See `tests/yak-redact.test.ts`'s "documented trade-off"
 * block, which pins this as intended behavior so a future reader sees it was
 * decided, not missed.
 *
 * PROSE-COLLIDING NAMES: the trade-off above holds for credential
 * names (SECRET, TOKEN, PASSWORD, PASSWD, PRIVATE_KEY, API_KEY, CREDENTIAL,
 * ACCESS_KEY, MNEMONIC, and CLIENT_SECRET through SECRET). AUTH, SESSION, SEED
 * and COOKIE are different: as infixes they sit inside ordinary English words
 * that end a clause with `:` (`authorized: /pls`, `TPM session: filing …`), so
 * any `x: y` matched and report prose was mangled, on the client and in every
 * server that imports this module. A name that reads as a word (letters only,
 * not all upper-case) whose governed words are only those four is redacted
 * only when its unquoted value is secret-shaped (`isSecretShaped`: 16+
 * characters, or 8+ with a digit, markers not counted), which a generated session id, cookie,
 * numeric seed or bearer clears and an English word, a slash command or a
 * ticket id does not. A config-key spelling (`SEED`, `BASIC_AUTH_PASS`,
 * `session-key`) is not prose and keeps the 4-character rule. A quoted value
 * and a value led by an earlier class's marker are redacted as before: a quote
 * is a structural signal, and the marker-tail rules (MARKER GUARD) must not be
 * reopened. A declined value is scanned again from its start, so an
 * assignment inside it (`auth:token=…`, `?auth=ok&token=…`) is still found.
 * What ships under such a word-name: a digit-free value of up to 15
 * characters, or one of up to 7 with a digit (`session: hunter`,
 * `seed: 1234567`).
 *
 * POST-WHITESPACE STOPWORDS: prose naming an omitted or empty assignment
 * (`omitted DST_SEED= from the repro command`, `left API_KEY= without a value`)
 * puts whitespace after `=` or `:` before the next English word. When the
 * operator ends in whitespace (`\s$`) and the unquoted value is an exact
 * lowercase English preposition or function stopword of 4+ letters
 * (`POST_WHITESPACE_STOPWORDS`), `assignment` declines it and rescans from the
 * value's start so any assignment after it still redacts. Direct attachments
 * (`DST_SEED=from`, `KEY=secretvalue`), quoted values (`DST_SEED= "from"`),
 * mixed/upper case (`DST_SEED= From`, `DST_SEED= FROM`), compounds or
 * punctuation (`DST_SEED= from1`, `DST_SEED= from_key`, `` `DST_SEED= from` ``),
 * and non-stopwords (`DST_SEED= secretvalue`, `token: brief`,
 * `- SECRET_SCANNING: enabled`) all stay redacted. Documented gap accepted: an
 * unquoted, whitespace-separated secret whose entire value is one exact
 * lowercase English stopword from that closed list.
 *
 * AUTHOR NAMES: `author`, `authored-by` and `authority`, alone or after `co-`, name
 * a person or an issuer, so `AUTH` does not govern them (`isAuthor`). The
 * exemption is the whole identifier: `MINT_AUTHORITY` holds a signing key, and
 * `AUTHOR_KEY`, `authorized` and `Authorization` stay governed too. An assignment
 * inside such a value is still redacted, and so is a value with text glued after
 * a marker, which may be the tail of a secret.
 *
 * RECOVERY PHRASES: an unquoted value ends at whitespace, so it is one word of a
 * wallet's 12 to 24. After a name holding MNEMONIC or SEED, `phraseRanges` takes
 * a run of 12 or more words of 3 to 8 letters as one value, the shape of every
 * word in the English BIP39 list. It has no upper bound (LONG RUNS). It is a
 * scan of its own, joined to the others' ranges, so it can only hide more. What
 * keeps prose out: a shorter or longer word, any punctuation and a blank line
 * end the run, and so do `the`, `and` and `for`, which the list does not hold.
 *
 * CODE SPANS AND PLACEHOLDERS: reports are Markdown, and an unquoted value, an
 * `auth-header` credential and a `conn-string` host all run to whitespace, so
 * these passes read two pieces of writing as secret text.
 *
 *   - The backtick that closes a code span. It is kept only when it closes a
 *     span opened before the match and nothing but closing punctuation follows
 *     it in the run (`closingBacktick`), so a backtick inside a value
 *     (``PASSWORD=ab`cd``) is still redacted with the whole value. `assignment`
 *     keeps that backtick and that punctuation. `auth-header` and
 *     `conn-string` take the whole run, and only the backtick is written back,
 *     once `assignment` has settled which text is kept (`OwedBacktick`): the
 *     backtick that seemed to open the span may sit in a value it redacts.
 *     It is judged at the end of the run, however far past the pattern's bound
 *     that is, and over all of the run, so a backtick at the bound is not a close.
 *   - A value that is only `<placeholder>` parts (`session:<member>:<grant>`).
 *     Any other text in the value (`<placeholder>x`) and it is redacted whole.
 *
 * For `assignment`, both are decided after the value is matched and after the
 * prose check, which still counts the backtick, so neither rule lets a value
 * through that check.
 *
 * FIXED POINT: a marker can complete a match for a class that already ran. In
 * `scheme://u:token=a/b,c@db` the `/` stops `conn-string` until `assignment`
 * replaces `a/b`. So `redact()` repeats the pipeline until a round changes
 * nothing, which makes it idempotent whatever the passes compose to. It ends:
 * a round that changes the text leaves fewer characters outside the markers or
 * fewer markers, or fills an empty `private_key` that then holds one, and no
 * pass adds either. Text with a redaction takes two rounds, the last one empty,
 * and nested shapes take three or four.
 *
 * AUTH SCHEME (fixed): `AUTH_HEADER_RE` matched only `Bearer|Token`, so
 * `Authorization: Basic <base64>` fell through to the generic `assignment`
 * pass, which eats only the scheme word (`AUTH` is a governed name) and
 * ships the base64 credential in plaintext. The pattern now matches ANY
 * RFC-7235-shaped scheme token (`Basic`, `Bearer`, `Digest`, `Token`,
 * `AWS4-HMAC-SHA256`, …) — always anchored to a literal `Authorization:`
 * prefix, so this cannot fire on ordinary prose that happens to contain the
 * word "authorization".
 *
 * SK- WORD BOUNDARY (fixed): `SK_KEY_RE` had no boundary before
 * `sk-`, so it matched mid-word inside `risk-assessment-methodology`,
 * `disk-cache-manager-impl`, and any other hyphenated word with `sk-`
 * inside it — a real path or a real sentence, mangled. A leading `\b` fixes
 * this: `\b` between two `\w` characters (the `i` and `s` in `risk`) never
 * holds, so `\bsk-` cannot start mid-identifier; it still matches happily
 * after whitespace, `=`, a quote, or the start of the string, which is
 * every real `sk-…` key's actual context.
 */


export interface RedactionResult {
  text: string;
  counts: Record<RedactionClass, number>;
  total: number;
}

/** Every class, in a fixed order — the single source of truth for the
 *  `RedactionClass` vocabulary and for what a fresh `counts` record looks
 *  like. A caller that takes a class from outside (an override flag) parses
 *  it against this tuple. */
export const REDACTION_CLASSES = [
  "pem",
  "jwt",
  "sib-token",
  "sibdc-code",
  "oly-token",
  "mandate-handle",
  "bus-lease",
  "oauth-refresh",
  "oauth-code",
  "attach-token",
  "mandate-claim",
  "aws-key",
  "github-token",
  "slack-token",
  "google-api-key",
  "sk-key",
  "auth-header",
  "gcp-private-key",
  "conn-string",
  "assignment",
] as const;

export type RedactionClass = (typeof REDACTION_CLASSES)[number];

/** Options for `redact`. `skip` names classes the pass does not apply: their
 *  text stays as written, and a later class may still match it. */
export interface RedactOptions {
  skip?: ReadonlySet<RedactionClass>;
}

function emptyCounts(): Record<RedactionClass, number> {
  const counts = {} as Record<RedactionClass, number>;
  for (const c of REDACTION_CLASSES) counts[c] = 0;
  return counts;
}

function marker(cls: RedactionClass): string {
  return `«redacted:${cls}»`;
}

// Regex source for exactly one `marker()` output: every RedactionClass name is
// lowercase words joined by `-`, at most 40 chars. The three guards in the file
// header's "MARKER GUARD" decline a value only when it is this and nothing
// more. tests/yak-redact.test.ts holds every class's marker to it.
const MARKER = "«redacted:[a-z-]{1,40}»";

/** The run a bounded pattern ends in (file header, "LONG RUNS"). */
interface BoundedRun {
  /** Left after the marker when the run goes on past the pattern's bound. It is
   *  a Unicode noncharacter, reserved for a program's internal use: no pattern
   *  matches it as part of a token, and it is a `\b` edge as the marker is. */
  mark: string;
  /** One character of the run. */
  char: RegExp;
  /** The rest of the run, over what later passes left in it. */
  rest: RegExp;
}

const MARKS = "\\uFDD0-\\uFDD7";
const MARK_RE = new RegExp(`[${MARKS}]`);
const ALL_MARKS_RE = new RegExp(`[${MARKS}]+`, "g");
const NOT_MARKS_RE = new RegExp(`[^${MARKS}]+`, "g");
const MARKED_RE = new RegExp(`»([${MARKS}]+)`, "g");

const BOUNDED_RUNS: Partial<Record<RedactionClass, BoundedRun>> = Object.fromEntries(
  Object.entries({
    jwt: "[A-Za-z0-9_-]",
    "aws-key": "[A-Za-z0-9/+=]",
    "github-token": "[A-Za-z0-9]",
    "slack-token": "[A-Za-z0-9-]",
    "google-api-key": "[A-Za-z0-9_-]",
    "sk-key": "[A-Za-z0-9_-]",
    "auth-header": "[^\\s]",
    "conn-string": "[^\\s/]",
  } satisfies Partial<Record<RedactionClass, string>>).map(([cls, char], i) => [
    cls,
    { mark: String.fromCharCode(0xfdd0 + i), char: new RegExp(char), rest: new RegExp(`(?:${char}|${MARKER}|[${MARKS}])*`, "y") },
  ]),
);

// --- pass definitions ------------------------------------------------------
//
// Each pass is a (RedactionClass, RegExp) pair. `re` must carry the `g` flag.
// `replace(text, counts)` runs the pass once over `text`, incrementing
// `counts[cls]` per match, and returns the transformed text. Passes that need
// to preserve surrounding structure (a capture group they must keep) supply
// a `build` function instead of relying on whole-match replacement.

interface Pass {
  cls: RedactionClass;
  re: RegExp;
  /** Given the match, return the literal replacement string. Defaults to the
   *  bare class marker (whole match replaced). */
  build?: (m: RegExpExecArray) => string;
}

// PEM private-key blocks: BEGIN...END, non-greedy across the body so a file
// with multiple keys yields one match — and one count — per key.
const PEM_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;

// JWTs: three dot-separated base64url segments, header always starts "eyJ"
// (base64 of `{"`). Bounded segment lengths — no unbounded nested repetition.
const JWT_RE = /eyJ[A-Za-z0-9_-]{10,500}\.[A-Za-z0-9_-]{10,500}\.[A-Za-z0-9_-]{10,500}/g;

// The credentials eris is handed: the login token, its device code, and what the
// mandate, bus, OAuth and demeter attach routes mint. scan.ts reads this same list to refuse
// them, so a format added here is both refused and redacted.
//
// Contract-shaped on purpose, not a generic prefix + run: the issuer pins each
// shape, and a generic run would eat prose identifiers such as
// `sib_service_token_rotation_policy`. The id part (a 26-character Crockford
// ULID, or the device code's 8-letter user code, 20 upper-case consonants) accepts
// either case so a lower-cased paste still redacts (this pass is tuned toward
// over-redaction). The secret is exactly `{43}`: the issuer formats and parses
// only 32 random bytes as 43 base64url characters, so a longer run is a whole
// token with other text glued straight onto it (`<token>Authorization: …`,
// `<token>PASSWORD=…`). That text belongs to the later passes, which need its
// leading letters as their anchor; a wider run would swallow them and ship what
// follows. No leading `\b`: `x_sib_…` still redacts, and the fixed structure is
// what blocks false positives. Ordered ahead of the classes whose shapes a
// secret can contain (file header, reason 3).
const ID = "[0-9A-Za-z]{26}";
const SECRET = "[A-Za-z0-9_-]{43}";

export interface ErisCredential {
  readonly cls: RedactionClass;
  /** What every credential of this format starts with, in its one spelling. */
  readonly prefix: string;
  /** The regex source of one whole credential, prefix included. */
  readonly source: string;
}

export const ERIS_CREDENTIALS: readonly ErisCredential[] = [
  // The bearer `eris login` stores and `eris tokens create` mints.
  { cls: "sib-token", prefix: "sib_", source: `sib_${ID}_${SECRET}` },
  // What `eris login` polls with. An approved code redeems a fresh `sib_` bearer
  // for whoever polls first, so it is a credential for its ten-minute life.
  { cls: "sibdc-code", prefix: "sibdc_", source: `sibdc_[A-Za-z]{8}_${SECRET}` },
  // An older spelling of the `sib_` bearer.
  { cls: "oly-token", prefix: "oly_", source: `oly_${ID}_${SECRET}` },
  { cls: "mandate-handle", prefix: "mnd_", source: `mnd_${ID}_${SECRET}` },
  { cls: "bus-lease", prefix: "obl_", source: `obl_${ID}_${SECRET}` },
  { cls: "oauth-refresh", prefix: "sor_", source: `sor_${ID}_${SECRET}` },
  { cls: "oauth-code", prefix: "soc_", source: `soc_${ID}_${SECRET}` },
  // The password `eris demeter attach` hands opencode.
  { cls: "attach-token", prefix: "dat_", source: `dat_${ID}_${SECRET}` },
  // Carries no id, so its shape is the loosest here and could start inside
  // another format's secret: it runs last.
  { cls: "mandate-claim", prefix: "mct_", source: `mct_${SECRET}` },
];
const ERIS_CREDENTIAL_PASSES = ERIS_CREDENTIALS.map((c) => ({ cls: c.cls, re: new RegExp(c.source, "g") }));

// AWS: access-key ids (AKIA/ASIA + 16 alnum) and the aws_secret_access_key
// assignment, as two independent matches under one class.
const AWS_KEY_ID_RE = /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g;
const AWS_SECRET_RE =
  /aws_secret_access_key\s*[:=]\s*['"]?[A-Za-z0-9/+=]{20,80}['"]?/gi;

// GitHub fine-grained/classic tokens: gh[pousr]_<alnum>{36,}.
const GITHUB_TOKEN_RE = /gh[pousr]_[A-Za-z0-9]{36,255}/g;

// Slack tokens: xox[baprs]-<alnum/hyphen>{10,}.
const SLACK_TOKEN_RE = /xox[baprs]-[A-Za-z0-9-]{10,128}/g;

// Google API keys: AIza + 35 fixed chars (39 total, per Google's own format).
const GOOGLE_API_KEY_RE = /AIza[0-9A-Za-z_-]{35}/g;

// OpenAI/Anthropic-style secret keys: sk-, sk-ant-, sk-proj-, etc. `\b`
// before `sk-` is load-bearing (see file header, "SK- WORD BOUNDARY") — it
// is what stops this from matching mid-word inside `risk-…`/`disk-…`/`task-…`.
const SK_KEY_RE = /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,120}/g;

// Authorization headers: any scheme token + bounded credential, applied
// before the generic `assignment` pass so "Authorization: <scheme> …" is
// classified once here (see file header, "AUTH SCHEME") — not just Bearer
// and Token, so `Authorization: Basic …` no longer falls through to the
// generic pass and ships its base64 credential unredacted.
//
// The guard declines a header whose scheme is a known scheme word and whose
// credential is exactly one EARLIER class's marker, ending at whitespace or the
// end of input (file header, "MARKER GUARD"): `Authorization: Bearer
// «redacted:github-token»` stays as it is, scheme visible, instead of
// collapsing to `«redacted:auth-header»` with both classes counted. Anything
// after the marker in the same run (`«redacted:sk-key»<tail of an over-long
// key>`) is not declined: the whole header is redacted. Nor is an unknown
// scheme word, because `AUTH_SCHEME` also matches a raw key sent with no
// scheme (`Authorization: sk_live_… «redacted:jwt»`), and declining would ship
// it. The lookahead is fixed literals plus bounded classes, so it adds no
// backtracking. `assignment` must leave that same declined shape alone too
// (`AUTH_DECLINED_RE`), so both build it from `AUTH_DECLINED` and cannot drift.
const AUTH_SCHEME = "[A-Za-z][A-Za-z0-9._-]{0,40}";
const AUTH_DECLINED = `(?:Bearer|Basic|Token|Digest|Negotiate|NTLM|OAuth|DPoP)\\s+${MARKER}(?!\\S)`;
const AUTH_HEADER_RE = new RegExp(
  `Authorization:\\s*(?!${AUTH_DECLINED})${AUTH_SCHEME}\\s+[^\\s\\r\\n]{1,2048}`,
  "gi",
);

// GCP service-account "private_key" JSON field: the standard safe JSON-string
// idiom for the value, so the surrounding quotes and key name survive and
// only the material is replaced. It declines a value that is exactly one
// marker (file header, "MARKER GUARD"), or it would re-match its own output.
const GCP_PRIVATE_KEY_RE = new RegExp(`("private_key"\\s*:\\s*")(?!${MARKER}")((?:[^"\\\\]|\\\\.)*)(")`, "g");

// Connection strings with an inline password: proto://user:pass@host. Every
// character class excludes the next delimiter, so there is no ambiguity for
// the engine to backtrack through.
//
// No marker guard (file header, "MARKER GUARD"): a password that is an earlier
// class's marker is redacted again, with the scheme, user and host, and both
// classes are counted. Declining it would leave the span's own runs as they
// are, and with no separator around it those runs can carry secret text: the
// scheme run takes letters before `postgres`, and the host run takes a key
// pasted straight after `@db`.
const CONN_STRING_RE =
  /[a-zA-Z][a-zA-Z0-9+.-]{0,30}:\/\/[^\s:@/]{1,255}:[^\s@/]{1,255}@[^\s/]{1,255}/g;

// The shapes above without the bounds that stop a match short of its end (file
// header, "LONG RUNS"). Each stays linear: a character class still excludes the
// delimiter after it, and the scheme keeps its bound because no part of it is
// secret. A JWT is matched in code (`longJwts`), since a pattern would rescan
// the text from every `eyJ`.
const LONG_RES: ReadonlyArray<[RedactionClass, RegExp]> = [
  ["aws-key", /\b(?:AKIA|ASIA)[0-9A-Z]{16,}[A-Za-z0-9_-]*/g],
  ["auth-header", new RegExp(`Authorization:\\s*(?!${AUTH_DECLINED})[A-Za-z][A-Za-z0-9._-]*\\s+[^\\s]+`, "gi")],
  ["conn-string", /[a-zA-Z][a-zA-Z0-9+.-]{0,30}:\/\/[^\s:@/]+:[^\s@/]+@[^\s/]+/g],
];
const JWT_SEGMENT_RE = new RegExp(`(?:[A-Za-z0-9_-]|${MARKER}|[${MARKS}])+`, "g");

// Key-name assignments: NAME=value / NAME: value, case-insensitive, where
// NAME contains one of the governed words ANYWHERE in the identifier — see
// file header, "NAME MATCHING". The operator must follow only optional
// whitespace — prose like "the auth token was missing" never reaches an
// `=`/`:` and so never matches. The value is captured separately (quoted or
// a bounded non-whitespace run) so only the VALUE is replaced, keeping the
// variable name visible for triage.
//
// Group 1 is `[A-Za-z0-9_-]{0,60}` + the governed-word alternation +
// `[A-Za-z0-9_-]{0,60}` — bounded prefix AND suffix, so `SECRET_KEY`,
// `DATABASE_PASSWORD`, `ERIS_YAKS_TOKEN`, and `x-api-key` all capture their
// FULL identifier, not just the governed word itself; losing either bounded
// run from the capture would silently truncate the name in the rebuilt
// replacement. `-` is in the class (file header, "NAME MATCHING —
// HYPHENATED NAMES") for the standard HTTP-header/YAML-config spelling; the
// two-word alternatives (`PRIVATE[_-]KEY`, `API[_-]KEY`, `ACCESS[_-]KEY`,
// `CLIENT[_-]SECRET`) allow `_` OR `-` as their internal separator so
// `private-key` and `x-api-key` match the same as `PRIVATE_KEY` and
// `API_KEY` do — a literal underscore in the alternation would never match
// a hyphenated spelling no matter how permissive the surrounding class is.
//
// The value alternatives are bounded to `VALUE_BOUND` chars (file header, "LONG
// RUNS") and the unquoted alternative requires >= 4 chars (file header,
// "MINIMUM UNQUOTED VALUE LENGTH").
//
// The guard directly after the operator stops this pass from treating an
// EARLIER pass's marker as its "value": without it, "credentials:
// «redacted:aws-key»" (the aws-key pass having already run) would match here
// too — CREDENTIAL is a governed name, the marker has no internal whitespace
// so it satisfies the unquoted-value alternative, and the text would be
// reclassified/reprocessed as `assignment`, breaking both idempotence and the
// count for the class that actually caught it. It declines only a value that
// is EXACTLY one marker (file header, "MARKER GUARD"): unquoted and ending
// where the unquoted value would end, or alone inside a matching pair of
// quotes with nothing glued after the closing one. A value that runs on past the marker (`«redacted:sk-key»<tail>`) is
// redacted whole.
//
// `AUTH_DECLINED_RE` is the same guard for the one header `auth-header` owns.
// When `auth-header` declines `Authorization: Bearer «redacted:github-token»`
// (credential exactly a marker), this pass would otherwise read the `AUTH`
// infix in `Authorization` as a governed name and `Bearer` as its value,
// leaving `Authorization: «redacted:assignment» «redacted:github-token»`. It
// applies only to an unquoted name ending in `Authorization` (so
// `Proxy-Authorization` is covered, and an ordinary `password: hunter2
// «redacted:…»` is not), and it is `AUTH_HEADER_RE`'s declined shape exactly:
// colon directly after the name, then `AUTH_DECLINED`.
// The replace callback checks it, sticky, at the matched name: a lookbehind
// in `ASSIGNMENT_RE` would keep the pinned bun from compiling the pattern to
// native code, about ten times slower on every input (`regex-no-lookbehind`).
const AUTH_DECLINED_RE = new RegExp(`authorization:\\s*${AUTH_DECLINED}`, "iy");
const AUTHORIZATION = "authorization";
const GOVERNED_WORD =
  "(?:SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE[_-]KEY|API[_-]KEY|CREDENTIAL|ACCESS[_-]KEY|CLIENT[_-]SECRET|MNEMONIC|SEED|SESSION|COOKIE|AUTH)";
const GOVERNED_NAME = `[A-Za-z0-9_-]{0,60}${GOVERNED_WORD}[A-Za-z0-9_-]{0,60}`;
// Names that hold AUTH and no credential (file header, "AUTHOR NAMES").
const AUTHOR_NAME = "(?:author|authored-by|authority)(?![A-Za-z0-9_-])";
const AUTHOR_NAME_RE = new RegExp(`^(?:co-)?${AUTHOR_NAME}`, "i");
// A marker right before a name took the start of it, so what is left is not the whole identifier.
const CUT_NAME_RE = new RegExp(`»[${MARKS}]*-*$`);

// The NAME side is TWO alternatives, not one pattern with an optional
// quote — see file header, "JSON/QUOTED NAME MATCHING" for why a single
// `["']?` can't do this safely. `(?<q>["'])…\k<q>` requires the SAME quote
// character to close (so `"token'` never matches), and the unquoted
// alternative keeps its own `\b` pair — a quoted match doesn't need `\b`
// at all, because the quote character is itself an unambiguous delimiter
// no ordinary prose produces around a bare identifier.
const VALUE_BOUND = 20_000;
const quotedValue = (max: number | ""): string => `"(?:[^"\\\\\\r\\n]|\\\\.){0,${max}}"|'(?:[^'\\\\\\r\\n]|\\\\.){0,${max}}'`;
const assignmentRe = (name: string, valueGuard: string, ledValue = "", max: number | "" = VALUE_BOUND): RegExp => new RegExp(
  `(?:(?<q>["'])(?<qname>${name})\\k<q>|\\b(?<uname>${name})\\b)` +
    // The quoted exact-marker alternatives (not just a bare marker) are
    // what make this guard work with the quoted-value alternative
    // below: an EARLIER pass (sk-key, jwt, gcp-private-key, …) that fires
    // on a value embedded in `"api_key": "sk-ant-…"` leaves that marker
    // wrapped in its ORIGINAL quotes — `"api_key": "«redacted:sk-key»"` —
    // untouched by that pass (it only ever replaces the material INSIDE
    // the quotes, never the quotes themselves). Without the quoted
    // alternatives, the guard only sees a `"` immediately after the operator
    // (not the marker glyph itself), lets the quoted-value alternative consume
    // the whole `"«redacted:sk-key»"` span, and reclassifies it as the
    // generic `assignment` — corrupting a MORE specific classification
    // into a less specific one, silently, for any class that can appear
    // as a governed key's JSON value.
    `(?<sep>\\s*[:=]\\s*)${valueGuard}` +
    `(?<value>${ledValue}${quotedValue(max)}|[^\\s,}\\]]{4,${max}})`,
  "gi",
);

// Declines only a value that is exactly a marker; redacts one that runs on past it.
const EXACT_MARKER_GUARD = `(?!(?:${MARKER}|"${MARKER}"|'${MARKER}')(?![^\\s,}\\]]))`;

/** The patterns one scan for assignments runs, over the names it reads. */
interface AssignmentScan {
  bounded: RegExp;
  /** The same, except a value that starts with a marker matches only its opening
   *  quote and `«redacted:` (group `led`), so `assignmentRanges` can work out its
   *  extent in code and keep scanning inside it. */
  led: RegExp;
  /** The same with no bound on the value, for a text longer than the bound. */
  long: RegExp;
}
const assignmentScan = (name: string): AssignmentScan => ({
  bounded: assignmentRe(name, EXACT_MARKER_GUARD),
  led: assignmentRe(name, EXACT_MARKER_GUARD, `(?<led>['"]?«redacted:)|`),
  long: assignmentRe(name, EXACT_MARKER_GUARD, "", ""),
});
const GOVERNED_SCAN = assignmentScan(GOVERNED_NAME);
// Passes over an author name, so it reads the value after one as text. A `\b` also falls before the
// hyphen of `co-author`, so the name is refused from there too.
const PAST_AUTHORS_SCAN = assignmentScan(`(?!(?:(?:co)?-)?${AUTHOR_NAME})${GOVERNED_NAME}`);
// An identifier too long for `GOVERNED_NAME`'s bounds, and what follows one that names a value. The
// bare value needs only enough of its start to judge it: `valueEnd` finds where it ends.
const LONG_NAME_RE = /[A-Za-z0-9_-]{61,}/g;
const GOVERNED_WORD_RE = new RegExp(GOVERNED_WORD, "i");
const LONG_NAME_VALUE_RE = new RegExp(`["']?(?<sep>\\s*[:=]\\s*)${EXACT_MARKER_GUARD}(?<value>${quotedValue("")}|[^\\s,}\\]]{4,64})`, "y");
const QUOTED_VALUE_RE = new RegExp(quotedValue(VALUE_BOUND), "y");
const MARKER_LED_RE = /['"]?«redacted:/y;

// A governed name with one of these words is a credential name whatever its
// value looks like (file header, "PROSE-COLLIDING NAMES"). A name with only
// AUTH, SESSION, SEED or COOKIE needs a secret-shaped value as well.
const CREDENTIAL_NAME_RE =
  /SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE[_-]KEY|API[_-]KEY|CREDENTIAL|ACCESS[_-]KEY|MNEMONIC/i;
const DIGIT_RE = /[0-9]/;
const MARKER_GLOBAL_RE = new RegExp(MARKER, "g");
// A marker with text glued after it: the text may be the tail of the secret.
const MARKER_TAIL_RE = new RegExp(`${MARKER}(?!$)`);
// A name that reads as an English word: letters only, at least one lower-case.
const WORD_NAME_RE = /^[A-Za-z]*[a-z][A-Za-z]*$/;

/** True when an unquoted value could be a secret: 16+ characters, or 8+ with a
 *  digit, not counting any marker inside it. An English word, a slash command
 *  or a short ticket id is neither. A marker is excluded so that redaction is
 *  idempotent: the rescan of a declined value only ever swaps text for
 *  markers, which cannot make the value secret-shaped on a second pass. A
 *  marker with a tail never reaches here (`isProseAssignment`), so no tail
 *  of an over-long secret is discounted. */
function isSecretShaped(value: string): boolean {
  const residue = value.replace(MARKER_GLOBAL_RE, "");
  return residue.length >= 16 || (residue.length >= 8 && DIGIT_RE.test(residue));
}

/** True when the match is a prose-colliding word name (`authorized: brief`,
 *  `session: filing`) whose unquoted, non-marker value is not secret-shaped.
 *  The caller rescans from the value's start, so nothing inside it is lost. */
function isProseAssignment(groups: AssignmentGroups): boolean {
  if (groups.led !== undefined) return false;
  const name = groups.uname ?? groups.qname ?? "";
  if (!WORD_NAME_RE.test(name) || CREDENTIAL_NAME_RE.test(name)) return false;
  const first = groups.value[0];
  if (first === '"' || first === "'" || groups.value.startsWith("«redacted:")) return false;
  if (MARKER_TAIL_RE.test(groups.value)) return false;
  return !isSecretShaped(groups.value);
}

// Trailing whitespace on the assignment separator (`= `, `: `, `=\n`).
const TRAILING_WS_RE = /\s$/;

// Closed set of 4+-letter lowercase English prepositions and grammatical
// stopwords (shorter words already sit below the 4-char unquoted minimum).
// None contains a governed word; config/boolean/status words (`enabled`,
// `brief`, `true`, `false`, `null`, `none`, `empty`) are deliberately excluded.
const POST_WHITESPACE_STOPWORDS: ReadonlySet<string> = new Set([
  // Prepositions
  "about", "above", "across", "after", "against", "along", "among", "around",
  "before", "behind", "below", "beneath", "beside", "between", "beyond",
  "during", "except", "from", "inside", "into", "near", "onto", "outside",
  "over", "past", "since", "through", "throughout", "toward", "towards",
  "under", "until", "upon", "with", "within", "without",
  // Conjunctions and subordinators
  "although", "because", "both", "either", "neither", "once", "than", "that",
  "then", "though", "unless", "when", "where", "whereas", "whether", "while",
  // Pronouns, demonstratives, and determiners
  "another", "each", "every", "here", "many", "more", "most", "much", "other",
  "same", "some", "such", "their", "them", "there", "these", "they", "this",
  "those", "what", "which", "whom", "whose",
  // Auxiliaries and function adverbs
  "already", "also", "always", "been", "being", "could", "does", "else", "even",
  "have", "instead", "just", "might", "must", "never", "only", "shall", "should",
  "still", "very", "were", "will", "would",
]);

/** True when an unquoted value after whitespace following `=` or `:` is an
 *  exact lowercase English preposition or function stopword (file header,
 *  "POST-WHITESPACE STOPWORDS"). Quoted values, direct attachments (`KEY=from`),
 *  mixed/upper case, and marker-led values all return false. */
function isPostWhitespaceStopword(groups: AssignmentGroups): boolean {
  if (groups.led !== undefined) return false;
  return TRAILING_WS_RE.test(groups.sep) && POST_WHITESPACE_STOPWORDS.has(groups.value);
}

/** True when `assignment` declines the match as prose and rescans from `valueStart`. */
function isDeclinedProseValue(groups: AssignmentGroups): boolean {
  return isProseAssignment(groups) || isPostWhitespaceStopword(groups);
}

// A value that is only documentation placeholders (`<grant>`, `<owning-member>:<grant>`), bare or
// alone in matching quotes (file header, "CODE SPANS AND PLACEHOLDERS"). Letters only, short words:
// a digit, a long run or any other text beside the brackets makes it a value.
const PLACEHOLDER = "<[A-Za-z]{1,20}(?:-[A-Za-z]{1,20}){0,5}>";
const PLACEHOLDERS = `${PLACEHOLDER}(?::${PLACEHOLDER}){0,7}`;
// A value `assignment` keeps: exactly one marker, or only placeholders.
const KEPT_VALUE_RE = new RegExp(`^(?<q>["']?)(?:${MARKER}|${PLACEHOLDERS})\\k<q>$`);
// What may follow a code span's closing backtick up to the value's end.
const CLOSING_PUNCTUATION_RE = /^[.;:!?)>"'*_|]*$/;
const VALUE_END_RE = /[\s,}\]]/;

// A recovery phrase after its name (file header, "RECOVERY PHRASES"). Up to three characters of
// punctuation may open it: a backtick, a YAML block's `|` or `>-`, a quote that its line does not close.
// From the 13th word on, a word before an operator is the next assignment's name.
const PHRASE_NAME_RE = /MNEMONIC|SEED/i;
const IDENTIFIER_RE = /[A-Za-z0-9_-]+/g;
const PHRASE_WORD = "(?!(?:the|and|for)(?![A-Za-z]))[A-Za-z]{3,8}(?![A-Za-z])";
const PHRASE_GAP = "(?:[^\\S\\r\\n]+|[^\\S\\r\\n]*\\r?\\n[^\\S\\r\\n]*)";
const PHRASE_RE = new RegExp(
  `["']?\\s*[:=]\\s*(?:[^\\sA-Za-z0-9]{1,3}\\s+)?` +
    `(?<phrase>[^\\sA-Za-z0-9]{0,3}${PHRASE_WORD}(?:${PHRASE_GAP}${PHRASE_WORD}){11}(?:${PHRASE_GAP}${PHRASE_WORD}(?!\\s*[:=]))*)`,
  "iy",
);
// Text glued to a phrase that holds an operator.
const PHRASE_TAIL_RE = /[^\s,}\]:=]*[:=]/y;

/** Where, in a run a pass redacts, the backticks sit that close a code span
 *  opened before it by `fence` backticks, or -1. Only the first backticks of
 *  that length can close it, and only closing punctuation may follow them: any
 *  other text may be the rest of a secret. */
function closingBacktick(run: string, fence: number): number {
  for (const ticks of run.matchAll(/`+/g)) {
    if (ticks[0].length !== fence) continue;
    const closes = ticks.index > 0 && CLOSING_PUNCTUATION_RE.test(run.slice(ticks.index + fence));
    return closes ? ticks.index : -1;
  }
  return -1;
}

/** The text `auth-header` or `conn-string` took, up to its bound, kept to judge
 *  whether the run it starts ends in the backticks that close a code span. `at`
 *  is the position right after its marker, before any mark. */
interface OwedBacktick {
  at: number;
  run: string;
}

const TICK_OR_LINE_END_RE = /[`\r\n]/;

/** `text[start, end)` as it stood before the passes that left `owed` in it: each
 *  run is put back after its marker, and the marks are dropped. */
function asTaken(text: string, start: number, end: number, owed: readonly OwedBacktick[]): string {
  let out = "";
  let last = start;
  for (const { at, run } of owed) {
    out += text.slice(last, at) + run;
    last = at;
  }
  return (out + text.slice(last, end)).replace(ALL_MARKS_RE, "");
}

/** Follows the Markdown code span open at a position, over the text the pass
 *  KEEPS: a backtick inside a redacted value is not in the output, so it must
 *  not count, or a second pass would see other spans. Moves forward only, so
 *  the whole text costs O(n). */
class CodeSpans {
  /** Backticks in the run that opened the current span; 0 outside a span. */
  private fence = 0;
  private pos = 0;
  private readonly text: string;
  constructor(text: string) {
    this.text = text;
  }

  /** Reads the kept text up to `end`. A blank line ends a paragraph, and with it any span. */
  read(end: number): void {
    const re = /`+|\n[ \t\r]*(?=\n)/g;
    const kept = this.text.slice(this.pos, end);
    for (let m = re.exec(kept); m !== null; m = re.exec(kept)) {
      if (m[0][0] !== "`") this.fence = 0;
      else if (this.fence === 0) this.fence = m[0].length;
      else if (this.fence === m[0].length) this.fence = 0;
    }
    this.pos = end;
  }

  /** Passes over a value the pass redacts. */
  skip(end: number): void {
    this.pos = end;
  }

  /** Where the value at `start` ends: before the backticks that close the span
   *  open there, when only closing punctuation follows them, else at `end`.
   *  Any other text after the backticks may be the rest of a secret. */
  valueEnd(start: number, end: number): number {
    if (this.fence === 0) return end;
    if (end < this.text.length && !VALUE_END_RE.test(this.text[end])) return end;
    const closing = closingBacktick(this.text.slice(start, end), this.fence);
    return closing === -1 ? end : start + closing;
  }

  /** The backticks to write back after a run redacted to its end: those that close
   *  the span open there, else none. A run that crosses a line gives none, since a
   *  blank line may have ended the span. A `,`, `}` or `]` at the end is not judged,
   *  since a value ends before one. */
  close(run: string): string {
    if (this.fence === 0 || /[\r\n]/.test(run)) return "";
    let end = run.length;
    while (end > 0 && ",}]".includes(run[end - 1])) end--;
    if (closingBacktick(run.slice(0, end), this.fence) === -1) return "";
    const ticks = "`".repeat(this.fence);
    this.fence = 0;
    return ticks;
  }
}

/** What stands in for a match: its class's marker, then the mark of every run that
 *  still has to be finished after it, its own (`goesOn`) included. */
function replaceMatch(cls: RedactionClass, match: string, after = " ", run?: BoundedRun): { replacement: string; goesOn: boolean } {
  // An earlier pass's mark inside the match still has a run to finish after it.
  const marks = MARK_RE.test(match) ? match.replace(NOT_MARKS_RE, "") : "";
  const goesOn = run !== undefined && run.char.test(match[match.length - 1]) && run.char.test(after);
  return { replacement: `${marker(cls)}${marks}${goesOn ? run.mark : ""}`, goesOn };
}

function runWholeMatchPass(
  text: string,
  cls: RedactionClass,
  re: RegExp,
  counts: Record<RedactionClass, number>,
  run?: BoundedRun,
): string {
  re.lastIndex = 0;
  return text.replace(re, (match: string, start: number) => {
    counts[cls]++;
    return replaceMatch(cls, match, text[start + match.length], run).replacement;
  });
}

/** `runWholeMatchPass` for `auth-header` and every pass after it: also moves the
 *  `owed` positions along with the text, and adds one for each match that may
 *  have taken a closing backtick, or that goes on past its bound. `re` has no
 *  capture group. */
function runOwingPass(
  text: string,
  cls: RedactionClass,
  re: RegExp,
  counts: Record<RedactionClass, number>,
  owed: readonly OwedBacktick[],
  run?: BoundedRun,
): { text: string; owed: OwedBacktick[] } {
  const moved: OwedBacktick[] = [];
  let next = 0;
  let shift = 0;
  re.lastIndex = 0;
  const out = text.replace(re, (match: string, start: number) => {
    const end = start + match.length;
    for (; next < owed.length && owed[next].at <= start; next++) moved.push({ at: owed[next].at + shift, run: owed[next].run });
    const inside = next;
    while (next < owed.length && owed[next].at <= end) next++;
    const { replacement, goesOn } = replaceMatch(cls, match, text[end], run);
    if (goesOn || next > inside || TICK_OR_LINE_END_RE.test(match)) {
      moved.push({ at: start + shift + marker(cls).length, run: asTaken(text, start, end, owed.slice(inside, next)) });
    }
    shift += replacement.length - match.length;
    counts[cls]++;
    return replacement;
  });
  for (; next < owed.length; next++) moved.push({ at: owed[next].at + shift, run: owed[next].run });
  return { text: out, owed: moved };
}

/** Text to redact: a class's match, or the rest of a run whose marker stands right before it. */
interface Range {
  start: number;
  end: number;
  cls: RedactionClass | "rest";
  /** An `assignment` value that ends at `end` whatever is glued after it. */
  exact?: boolean;
}

/** Every JWT, whatever the length of its segments: three runs of token
 *  characters joined by single dots, the first holding an `eyJ`. */
function longJwts(text: string): Range[] {
  const found: Range[] = [];
  if (!text.includes("eyJ")) return found;
  // A marker in a segment is not counted: one that a later pass left there cannot make text a JWT.
  const size = (segment: string): number => segment.replace(MARKER_GLOBAL_RE, "").length;
  const runs = [...text.matchAll(JWT_SEGMENT_RE)].map((m) => ({ start: m.index, end: m.index + m[0].length, eyJ: m[0].indexOf("eyJ"), text: m[0] }));
  for (let i = 0; i + 2 < runs.length; i++) {
    const [header, payload, signature] = [runs[i], runs[i + 1], runs[i + 2]];
    if (header.eyJ === -1 || text[header.end] !== "." || payload.start !== header.end + 1) continue;
    if (text[payload.end] !== "." || signature.start !== payload.end + 1) continue;
    if (size(header.text.slice(header.eyJ)) < 13 || size(payload.text) < 10 || size(signature.text) < 10) continue;
    found.push({ start: header.start + header.eyJ, end: signature.end, cls: "jwt" });
  }
  return found;
}

/** What the bounded passes left in place: the rest of each marked run, and the
 *  shapes a bound kept from matching (file header, "LONG RUNS"). */
function longRuns(text: string, on: (cls: RedactionClass) => boolean): Range[] {
  const found: Range[] = [];
  const read = new Map<BoundedRun, number>();
  for (const m of text.matchAll(MARKED_RE)) {
    const from = m.index + m[0].length;
    for (const run of Object.values(BOUNDED_RUNS)) {
      // A mark inside a run already read to its end adds nothing, and reading it again is quadratic.
      if (!m[1].includes(run.mark) || from <= (read.get(run) ?? -1)) continue;
      run.rest.lastIndex = from;
      run.rest.test(text);
      read.set(run, run.rest.lastIndex);
      found.push({ start: m.index + 1, end: run.rest.lastIndex, cls: "rest" });
    }
  }
  if (on("jwt")) for (const jwt of longJwts(text)) found.push(jwt);
  for (const [cls, re] of LONG_RES) {
    if (on(cls)) for (const m of text.matchAll(re)) found.push({ start: m.index, end: m.index + m[0].length, cls });
  }
  return found;
}

interface AssignmentGroups {
  q?: string;
  qname?: string;
  uname?: string;
  sep: string;
  value: string;
  led?: string;
}

/** True when the match is `Authorization: <scheme> <marker>`, a header
 *  auth-header declined: it is left whole and uncounted (AUTH_DECLINED_RE). */
function isDeclinedAuthHeader(text: string, m: { index: number }, groups: AssignmentGroups): boolean {
  if (groups.uname === undefined || !groups.uname.toLowerCase().endsWith(AUTHORIZATION)) return false;
  AUTH_DECLINED_RE.lastIndex = m.index + groups.uname.length - AUTHORIZATION.length;
  return AUTH_DECLINED_RE.test(text);
}

/** True when the match is an author name and its value (file header, "AUTHOR
 *  NAMES"). Text glued after a marker may be the tail of a secret, so a value
 *  that holds any is not one. */
function isAuthor(text: string, m: { index: number }, groups: AssignmentGroups): boolean {
  if (groups.led !== undefined || !AUTHOR_NAME_RE.test(groups.uname ?? groups.qname ?? "")) return false;
  return !MARKER_TAIL_RE.test(groups.value) && !CUT_NAME_RE.test(text.slice(Math.max(0, m.index - 12), m.index));
}

/** For each index, the first index at or after it that ends an unquoted value
 *  (whitespace, `,`, `}`, `]`), or `text.length`. */
function unquotedValueEnds(text: string): Int32Array {
  const ends = new Int32Array(text.length + 1);
  ends[text.length] = text.length;
  for (let i = text.length - 1; i >= 0; i--) ends[i] = VALUE_END_RE.test(text[i]) ? i : ends[i + 1];
  return ends;
}

/**
 * The values the `assignment` pass redacts. Only the VALUE is replaced; the name
 * stays for triage.
 *
 * A value that starts with a marker and runs on past it
 * (`«redacted:sk-key»<tail of an over-long key>`) is ambiguous: its tail may
 * be the rest of a secret, or, with no whitespace in between, the start of the
 * next assignment (`"authorization": "Basic …"`, `auth: '…'`). Redacting the
 * run as one value covers the first reading but swallows the second one's
 * name, so its value would ship. Declining it covers the second and ships the
 * tail. So when the plain scan (`bounded`) meets such a value, a second
 * scan (`led`) records each marker-led value's full extent AND
 * keeps scanning inside it, and `writeRanges` redacts the union of both scans'
 * values.
 *
 * Linear: a text with no marker-led value is scanned once. In the second scan
 * a marker-led value's regex match stops after `«redacted:`; its unquoted
 * extent is a table lookup, and its quoted extent ends at the next matching
 * quote, so the extents cost O(n) in total.
 *
 * The value of an author name is left out, and the text is scanned again without
 * those names, which finds an assignment inside such a value. The first scan still
 * steps over the value: a name in it can take the text up to the next name as its
 * own value, and what follows that next name would ship.
 */
function assignmentRanges(text: string): Range[] {
  const { ranges, authors } = scanAssignments(text, GOVERNED_SCAN);
  return authors ? [...ranges, ...scanAssignments(text, PAST_AUTHORS_SCAN).ranges] : ranges;
}

function scanAssignments(text: string, scan: AssignmentScan): { ranges: Range[]; authors: boolean } {
  const ranges: Range[] = [];
  let authors = false;
  const add = (start: number, end: number): void => void ranges.push({ start, end, cls: "assignment" });
  let markerLed = false;
  let ends: Int32Array | undefined;
  // Where the value that matched up to `end` stops: text glued to it is part of it.
  const valueEnd = (end: number): number => {
    if (end === text.length || VALUE_END_RE.test(text[end])) return end;
    ends ??= unquotedValueEnds(text);
    return ends[end];
  };
  for (const re of text.length > VALUE_BOUND ? [scan.bounded, scan.long] : [scan.bounded]) {
    re.lastIndex = 0;
    for (let m = re.exec(text); m !== null; m = re.exec(text)) {
      const groups = m.groups as unknown as AssignmentGroups;
      if (isDeclinedAuthHeader(text, m, groups)) continue;
      const end = m.index + m[0].length;
      const valueStart = end - groups.value.length;
      if (isDeclinedProseValue(groups)) {
        re.lastIndex = valueStart;
        continue;
      }
      MARKER_LED_RE.lastIndex = valueStart;
      if (MARKER_LED_RE.test(text)) markerLed = true;
      if (isAuthor(text, m, groups)) authors = true;
      else add(valueStart, valueEnd(end));
    }
  }
  for (const name of text.matchAll(LONG_NAME_RE)) {
    if (!GOVERNED_WORD_RE.test(name[0])) continue;
    LONG_NAME_VALUE_RE.lastIndex = name.index + name[0].length;
    const m = LONG_NAME_VALUE_RE.exec(text);
    if (m === null) continue;
    const groups = { ...m.groups, uname: name[0] } as unknown as AssignmentGroups;
    if (isDeclinedAuthHeader(text, name, groups) || isDeclinedProseValue(groups)) continue;
    const end = m.index + m[0].length;
    add(end - groups.value.length, valueEnd(end));
  }
  if (markerLed) {
    const unquotedEnds = (ends ??= unquotedValueEnds(text));
    scan.led.lastIndex = 0;
    for (let m = scan.led.exec(text); m !== null; m = scan.led.exec(text)) {
      const groups = m.groups as unknown as AssignmentGroups;
      if (isDeclinedAuthHeader(text, m, groups)) continue;
      const end = m.index + m[0].length;
      const valueStart = end - groups.value.length;
      if (isDeclinedProseValue(groups)) {
        scan.led.lastIndex = valueStart;
        continue;
      }
      if (isAuthor(text, m, groups)) continue;
      if (groups.led === undefined) {
        add(valueStart, valueEnd(end));
        continue;
      }
      // The extent the plain scan's value alternatives would give it.
      QUOTED_VALUE_RE.lastIndex = valueStart;
      const extent = QUOTED_VALUE_RE.test(text)
        ? valueEnd(QUOTED_VALUE_RE.lastIndex)
        : unquotedEnds[valueStart];
      add(valueStart, extent);
    }
  }
  return { ranges, authors };
}

/** The unquoted recovery phrases after a MNEMONIC or SEED name of any length. Text
 *  glued to the last word goes with it, unless it could hold the next name. */
function phraseRanges(text: string): Range[] {
  const found: Range[] = [];
  if (!PHRASE_NAME_RE.test(text)) return found;
  for (const name of text.matchAll(IDENTIFIER_RE)) {
    if (!PHRASE_NAME_RE.test(name[0])) continue;
    PHRASE_RE.lastIndex = name.index + name[0].length;
    const phrase = PHRASE_RE.exec(text)?.groups?.phrase;
    if (phrase === undefined) continue;
    const end = PHRASE_RE.lastIndex;
    PHRASE_TAIL_RE.lastIndex = end;
    found.push({ start: end - phrase.length, end, cls: "assignment", exact: PHRASE_TAIL_RE.test(text) });
  }
  return found;
}

/** Writes the pipeline's output: redacts the union of `ranges`, and writes back
 *  each `owed` backtick that closes a span in the kept text. Each overlapping or
 *  touching run of ranges becomes one marker, of its most specific class, and one
 *  count per class in it, less a code span's closing backtick, unless it is an
 *  `assignment` value to keep (file header, "CODE SPANS AND PLACEHOLDERS"). That
 *  is settled here, on the merged runs in text order, because it depends on which
 *  backticks the output keeps. The rest of a run already has its marker, so it is
 *  dropped, and only here is the end of that run known. */
function writeRanges(text: string, ranges: Range[], owed: readonly OwedBacktick[], counts: Record<RedactionClass, number>): string {
  ranges.sort((a, b) => a.start - b.start);
  const spans = new CodeSpans(text);
  let out = "";
  let last = 0;
  let next = 0;
  const settleOwed = (before: number): void => {
    for (; next < owed.length && owed[next].at < before; next++) {
      const { at, run } = owed[next];
      spans.read(at);
      if (at < text.length && !/\s/.test(text[at])) continue;
      out += text.slice(last, at) + spans.close(run);
      last = at;
    }
  };
  for (let i = 0; i < ranges.length; ) {
    const start = ranges[i].start;
    let end = ranges[i].end;
    const classes = new Set<Range["cls"]>();
    for (; i < ranges.length && ranges[i].start <= end; i++) {
      end = Math.max(end, ranges[i].end);
      classes.add(ranges[i].cls);
      if (ranges[i].exact && ranges[i].end === end) continue;
      // A value runs to its end past any marker in it (file header, "MARKER GUARD").
      if (classes.has("assignment")) while (end < text.length && !VALUE_END_RE.test(text[end])) end++;
    }
    settleOwed(start);
    spans.read(start);
    let to = next;
    while (to < owed.length && owed[to].at <= end) to++;
    // A header or a URL is redacted to its end, and at most its backtick comes back.
    const whole = to > next || classes.has("auth-header") || classes.has("conn-string");
    if (!whole) end = spans.valueEnd(start, end);
    if (classes.size === 1 && classes.has("assignment") && KEPT_VALUE_RE.test(text.slice(start, end))) continue;
    const taken = owed.slice(next, to);
    next = to;
    const ends = end === text.length || VALUE_END_RE.test(text[end]);
    const ticks = whole && ends ? spans.close(asTaken(text, start, end, taken)) : "";
    spans.skip(end);
    const matched = REDACTION_CLASSES.filter((cls) => classes.has(cls));
    for (const cls of matched) counts[cls]++;
    out += `${text.slice(last, start)}${MARK_RE.test(text[start]) ? "" : marker(matched[0])}${ticks}`;
    last = end;
  }
  settleOwed(Infinity);
  return out + text.slice(last);
}

// --- the pipeline, most-specific class first (see file header) -----------------

function runPipeline(input: string, skip: ReadonlySet<RedactionClass>): { text: string; counts: Record<RedactionClass, number> } {
  const counts = emptyCounts();
  let text = input;
  const on = (cls: RedactionClass): boolean => !skip.has(cls);

  // gcp-private-key BEFORE the generic pem pass (reason 1, file header).
  GCP_PRIVATE_KEY_RE.lastIndex = 0;
  if (on("gcp-private-key")) text = text.replace(GCP_PRIVATE_KEY_RE, (_whole, prefix: string, _value: string, suffix: string) => {
    counts["gcp-private-key"]++;
    return `${prefix}${marker("gcp-private-key")}${suffix}`;
  });

  if (on("pem")) text = runWholeMatchPass(text, "pem", PEM_RE, counts);
  if (on("jwt")) text = runWholeMatchPass(text, "jwt", JWT_RE, counts, BOUNDED_RUNS["jwt"]);

  // Our own credentials BEFORE aws-key / github-token / sk-key (reason 3, file header).
  for (const { cls, re } of ERIS_CREDENTIAL_PASSES) if (on(cls)) text = runWholeMatchPass(text, cls, re, counts);

  // aws-key: the key id and the secret assignment, before github-token,
  // slack-token, google-api-key, sk-key and auth-header, none of which then
  // takes part of either. The key id runs again below (reason 4, file header).
  if (on("aws-key")) text = runWholeMatchPass(text, "aws-key", AWS_KEY_ID_RE, counts);
  if (on("aws-key")) text = runWholeMatchPass(text, "aws-key", AWS_SECRET_RE, counts, BOUNDED_RUNS["aws-key"]);

  if (on("github-token")) text = runWholeMatchPass(text, "github-token", GITHUB_TOKEN_RE, counts, BOUNDED_RUNS["github-token"]);
  if (on("slack-token")) text = runWholeMatchPass(text, "slack-token", SLACK_TOKEN_RE, counts, BOUNDED_RUNS["slack-token"]);
  if (on("google-api-key")) text = runWholeMatchPass(text, "google-api-key", GOOGLE_API_KEY_RE, counts, BOUNDED_RUNS["google-api-key"]);
  if (on("sk-key")) text = runWholeMatchPass(text, "sk-key", SK_KEY_RE, counts, BOUNDED_RUNS["sk-key"]);

  // auth-header BEFORE assignment (reason 2, file header).
  let owed: OwedBacktick[] = [];
  if (on("auth-header")) ({ text, owed } = runOwingPass(text, "auth-header", AUTH_HEADER_RE, counts, owed, BOUNDED_RUNS["auth-header"]));

  if (on("conn-string")) ({ text, owed } = runOwingPass(text, "conn-string", CONN_STRING_RE, counts, owed, BOUNDED_RUNS["conn-string"]));

  // aws-key, key id again: a later class's marker can hand an id glued to it
  // the `\b` it lacked above (reason 4, file header).
  if (on("aws-key")) ({ text, owed } = runOwingPass(text, "aws-key", AWS_KEY_ID_RE, counts, owed));

  // assignment last: the catch-all, most likely to overlap an already-handled
  // class's surface text if run earlier.
  //
  // Named groups, not positional args: the NAME side is an alternation
  // (quoted vs. unquoted — see ASSIGNMENT_RE's definition), so exactly one
  // of `qname`/`uname` is defined per match and the other is `undefined`.
  // A quoted match reconstructs `q + qname + q` (the quotes are part of the
  // preserved NAME text, same as the original design preserved an unquoted
  // name verbatim); an unquoted match reconstructs `uname` alone.
  //
  // The rest of every long run is redacted here too (file header, "LONG RUNS").
  text = writeRanges(text, [...longRuns(text, on), ...(on("assignment") ? [...assignmentRanges(text), ...phraseRanges(text)] : [])], owed, counts);

  return { text, counts };
}

/**
 * Redact secret material from a single string. Pure, synchronous, no I/O.
 *
 * Each match is replaced with `«redacted:<class>»`. `counts` names every
 * `RedactionClass` (zero when unmatched — never an absent key) and `total` is
 * their total. Idempotent: redacting the output of `redact()` again returns the
 * same text with every count at zero (file header, "FIXED POINT").
 */
export function redact(text: string, opts: RedactOptions = {}): RedactionResult {
  const skip = opts.skip ?? new Set<RedactionClass>();
  const counts = emptyCounts();
  let total = 0;
  for (;;) {
    const round = runPipeline(text, skip);
    if (round.text === text) return { text, counts, total };
    text = round.text;
    for (const c of REDACTION_CLASSES) {
      counts[c] += round.counts[c];
      total += round.counts[c];
    }
  }
}

/**
 * Render one concise stderr line for a redaction pass's count/class
 * breakdown — `docs/YAK.md` promises this on stderr in text mode, not
 * only in `--output json`'s `redactions` field. Pure formatting, no policy: the caller decides WHEN to emit this
 * (`yak.ts` only calls it in text mode, and only when there is something to
 * report) — this function does not gate on `count` itself, so it stays a
 * formatter, not a decision.
 *
 * Takes the `{count, classes}` shape structurally (matches
 * `yak-submit.ts`'s `RedactionSummary` without importing it — this module
 * stays dependency-free by design, file header "PURE") rather than a full
 * `RedactionResult`, since the caller already has the summarized shape and
 * re-deriving classes from `counts` would be a second implementation of
 * `summarizeRedactionCounts` living in the wrong module.
 */
export function formatRedactionSummary(summary: { count: number; classes: RedactionClass[] }): string {
  const noun = summary.count === 1 ? "redaction" : "redactions";
  return `${summary.count} ${noun}: ${summary.classes.join(", ")}\n`;
}

/**
 * Result shape for `redactDeep()` — same `counts`/`total` contract as
 * `RedactionResult`, but `value` is the redacted structure rather than a
 * single string.
 */
export interface DeepRedactionResult<T> {
  value: T;
  counts: Record<RedactionClass, number>;
  total: number;
}

/**
 * Redact every object key and string leaf in an arbitrary JSON-ish value
 * (objects, arrays, strings, and pass-through primitives), accumulating one
 * combined `counts`/`total` across the whole tree. The keys count because
 * provenance is an open struct: a server that re-runs this pass reads whatever
 * keys a client sent, and an extension names its own.
 *
 * For provenance: `provenance.git.origin_url` can carry a token
 * embedded in the URL, and this is the one function that needs to reach it
 * without the caller hand-walking the shape.
 *
 * `undefined` leaves pass through as `undefined` rather than being coerced to
 * a string — this is what keeps an absent `evidence` field absent rather than
 * becoming the four-character string `"undefined"` (the absent-vs-empty
 * discipline the submission core one layer up depends on).
 */
export function redactDeep<T>(value: T): DeepRedactionResult<T> {
  const counts = emptyCounts();

  function text(s: string): string {
    const r = redact(s);
    for (const c of REDACTION_CLASSES) counts[c] += r.counts[c];
    return r.text;
  }

  function walk(v: unknown): unknown {
    if (typeof v === "string") return text(v);
    if (Array.isArray(v)) {
      return v.map(walk);
    }
    if (v !== null && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        const redacted = text(k);
        // Two keys can redact to the same text; numbering the later one keeps its entry.
        let key = redacted;
        for (let n = 2; Object.hasOwn(out, key); n++) key = `${redacted} (${n})`;
        out[key] = walk(val);
      }
      return out;
    }
    // numbers, booleans, null, undefined — pass through unchanged.
    return v;
  }

  const redactedValue = walk(value) as T;
  const total = REDACTION_CLASSES.reduce((acc, c) => acc + counts[c], 0);
  return { value: redactedValue, counts, total };
}
