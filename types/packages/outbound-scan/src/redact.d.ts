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
export declare const REDACTION_CLASSES: readonly ["pem", "jwt", "sib-token", "sibdc-code", "oly-token", "mandate-handle", "bus-lease", "oauth-refresh", "oauth-code", "attach-token", "mandate-claim", "aws-key", "github-token", "slack-token", "google-api-key", "sk-key", "auth-header", "gcp-private-key", "conn-string", "assignment"];
export type RedactionClass = (typeof REDACTION_CLASSES)[number];
/** Options for `redact`. `skip` names classes the pass does not apply: their
 *  text stays as written, and a later class may still match it. */
export interface RedactOptions {
    skip?: ReadonlySet<RedactionClass>;
}
export interface ErisCredential {
    readonly cls: RedactionClass;
    /** What every credential of this format starts with, in its one spelling. */
    readonly prefix: string;
    /** The regex source of one whole credential, prefix included. */
    readonly source: string;
}
export declare const ERIS_CREDENTIALS: readonly ErisCredential[];
/**
 * Redact secret material from a single string. Pure, synchronous, no I/O.
 *
 * Each match is replaced with `«redacted:<class>»`. `counts` names every
 * `RedactionClass` (zero when unmatched — never an absent key) and `total` is
 * their total. Idempotent: redacting the output of `redact()` again returns the
 * same text with every count at zero (file header, "FIXED POINT").
 */
export declare function redact(text: string, opts?: RedactOptions): RedactionResult;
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
export declare function formatRedactionSummary(summary: {
    count: number;
    classes: RedactionClass[];
}): string;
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
export declare function redactDeep<T>(value: T): DeepRedactionResult<T>;
