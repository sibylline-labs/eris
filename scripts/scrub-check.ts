/**
 * scrub-check.ts — fail when the tree carries something a public repo must not:
 * a private organisation reference, an internal host, a secret-store path, a
 * personal email, a tracker, register, review or private-document label, a
 * commit SHA from outside this repository, or a token-shaped literal that a
 * secret scanner would flag.
 *
 *   bun scripts/scrub-check.ts                    scan every tracked or
 *                                                 untracked, not-ignored file,
 *                                                 as it is in the working tree
 *   bun scripts/scrub-check.ts --history          also scan every blob and
 *                                                 commit message reachable
 *                                                 from HEAD; refuses a shallow
 *                                                 clone, whose history is cut
 *   bun scripts/scrub-check.ts --denylist FILE    also flag each term in FILE
 *   bun scripts/scrub-check.ts --pr-event FILE    also scan the pull request in the
 *                                                 GitHub event payload FILE: its title,
 *                                                 body and the merge subject GitHub
 *                                                 would default to, branch slug and all.
 *                                                 On a `pull_request` run it defaults to
 *                                                 $GITHUB_EVENT_PATH
 *
 * Exits 1 and prints `path:line: [rule] text` for each hit; exits 0 when clean;
 * exits 2 when it cannot scan what was asked.
 *
 * Every rule here is a generic pattern. Names a maintainer wants kept out go in
 * a denylist file kept outside this repository: one term per line, `#` starts a
 * comment. A term matches case-insensitively as a whole word, not inside a
 * longer run of letters and digits, so `acme` flags `ACME_TOKEN` and `acme-api`
 * but not `acmeish`. CI runs without a denylist.
 *
 * Test fixtures that need a token-shaped value build it at runtime by string
 * concatenation, so the source never holds the literal a scanner matches.
 */

import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

const SELF = "scripts/scrub-check.ts";
/** Files whose text is detection patterns, not prose: this script and the gitleaks rules
 *  scripts/vendor-gitleaks.ts generates. Only the denylist runs over them. */
const PATTERN_FILES = new Set([SELF, "packages/outbound-scan/src/gitleaks-rules.ts"]);

/** Files allowed to name the public contact domain and the copyright holder. The eris-yaks skill
 *  points an agent at the hosted install steps and the dash, both on that domain. */
const CONTACT_FILES = new Set(["README.md", "CONTRIBUTING.md", "SECURITY.md", "skills/eris-yaks/SKILL.md"]);
const LICENCE_FILES = new Set(["LICENSE", "NOTICE"]);
/** The public product hosts, allowed in any file: the Yaks endpoint (eris's built-in default URL), the
 *  dash (whose pages a fix line sends the operator to), the public docs site, and the hosted MCP endpoint. */
const PUBLIC_HOSTS = new Set(["api.sibylline.group", "dash.sibylline.group", "docs.sibylline.group", "mcp.sibylline.group"]);
/** The public mailboxes, allowed only in the contact files. */
const CONTACT_ADDRESSES = new Set(["security@sibylline.group", "support@sibylline.group"]);

/** Generated files whose content another file already carries. */
const SKIP = new Set(["bun.lock"]);

/** Example domains a fixture may use in an email address (RFC 2606, RFC 6761). */
const EXAMPLE_DOMAIN = /(^|\.)(example\.(com|org|net)|example|test|invalid|localhost)$/i;

/** Public standards written `ABC-123`, `ABC` as the placeholder, and public GitHub pull-request receipt keys (`PR-123`); any other such label is a tracker key. */
const STANDARD_PREFIXES = new Set(["ABC", "PR", "RFC", "UTF", "SHA", "ISO", "CVE", "CWE", "EIP", "ERC"]);

const RECEIPT_ATTESTATION_JWS_RE = /"attestation"\s*:\s*"(eyJ[A-Za-z0-9_-]{10,})\.([A-Za-z0-9_-]{10,})\.([A-Za-z0-9_-]{10,})"/g;

/** Signed ES256 MandateStamp attestations in `.gates/receipts/*.json` are public JWS proofs verified against `.gates/jwks.json`, not bearer tokens. */
function isReceiptAttestationJws(m: RegExpExecArray, path: string, line: string): boolean {
  if (!path.startsWith(".gates/receipts/") || !path.endsWith(".json") || !m[0].startsWith("eyJ")) return false;
  const pos = m.index;
  const end = pos + m[0].length;
  for (const att of line.matchAll(RECEIPT_ATTESTATION_JWS_RE)) {
    const valStart = att.index! + att[0].indexOf(att[1]!);
    const valEnd = att.index! + att[0].length - 1;
    if (pos < valStart || end > valEnd) continue;
    try {
      const header = JSON.parse(Buffer.from(att[1]!, "base64url").toString("utf8")) as unknown;
      if (
        typeof header === "object" &&
        header !== null &&
        (header as { alg?: unknown }).alg === "ES256" &&
        typeof (header as { kid?: unknown }).kid === "string" &&
        (header as { kid: string }).kid.length > 0
      ) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

/** Public autonomy-rung enum values (`GateRung`), allowed only in the doctrine contract, the doctrine and gate plugins, docs and fixtures. */
const GATE_RUNG_LITERALS = new Set(["R0", "R1", "R2"]);
const DOCTRINE_RUNG_PREFIXES = [
  "packages/gates-contract/",
  "plugins/doctrine/",
  "plugins/gate/",
  "types/packages/gates-contract/",
  "types/plugins/doctrine/",
  "types/plugins/gate/",
  "types/plugins/acp/context.d.ts",
  "tests/fixtures/doctrine/",
  "examples/distribution/assets/ladder.yaml",
];
const isDoctrineRungPath = (path: string) =>
  path === "docs/DOCTRINE.md" || DOCTRINE_RUNG_PREFIXES.some((p) => path.startsWith(p));

/** The SHAs a file may cite: this repository's own commits and the workflows' action pins. */
export type KnownShas = ReadonlySet<string>;

type Rule = { id: string; re: RegExp; allow?: (match: RegExpExecArray, path: string, line: string, known: KnownShas) => boolean };

const RULES: Rule[] = [
  {
    // The public org (`sibylline-labs`) is fine anywhere; the contact domain only
    // in the contact files, save the public endpoint host; the copyright holder only in the licence files. A commit
    // message (`path` empty) may also run the org into the next word: GitHub's
    // default merge message names the head branch, whose slug drops the `/` of an
    // `org/repo` it quotes (`sibylline-labsyak`).
    id: "private-org",
    re: /sibylline/gi,
    allow: (m, path, line) => {
      const rest = line.slice(m.index + m[0].length);
      if (/^-labs\b/i.test(rest)) return true;
      if (/^-labs\w/i.test(rest)) return path === "";
      if (/^\\?\.group\b/i.test(rest)) {
        // A host written inside a regex literal escapes its dots (`dash\.sibylline\.group`).
        const host = (/[\w.\\-]*$/.exec(line.slice(0, m.index))![0] + m[0] + ".group").replaceAll("\\", "");
        return CONTACT_FILES.has(path) || PUBLIC_HOSTS.has(host.toLowerCase());
      }
      if (/^ labs\b/i.test(rest)) return LICENCE_FILES.has(path);
      return false;
    },
  },
  { id: "tracker-workspace", re: /linear\.app\//gi },
  { id: "internal-host", re: /\.svc\.cluster\.local|workers\.dev|\.run\.app\b|\.cloudfunctions\.net|\.appspot\.com/gi },
  { id: "bucket-path", re: /\b(gs|s3):\/\//gi },
  {
    id: "secret-store-path",
    re: /projects\/[^/\s]+\/secrets|secretmanager\.googleapis|gcloud secrets|keyRings\/|cryptoKeys\/|vault:\/\/|secret\/data\//gi,
  },
  {
    id: "email",
    re: /[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})\b/g,
    allow: (m, path) => {
      const [whole, domain] = m;
      if (whole.startsWith("git@")) return true;
      if (EXAMPLE_DOMAIN.test(domain!)) return true;
      return CONTACT_ADDRESSES.has(whole.toLowerCase()) && CONTACT_FILES.has(path);
    },
  },
  { id: "tracker-label", re: /\b([A-Z]{2,6})-\d+\b/g, allow: (m) => STANDARD_PREFIXES.has(m[1]!) },
  { id: "requirements-label", re: /\bPRD-[A-Z0-9]/g },
  // A decision, requirement, finding or review label from a private register:
  // D42, R97, F31, F7q, M58, Decision Z, Claim 64, round-7 #9.
  {
    id: "register-label",
    re: /\b[DRFM]\d{1,2}[a-z]?\b|\bDecision [A-Z]\b|\bClaim \d+\b/g,
    allow: (m, path) => GATE_RUNG_LITERALS.has(m[0]) && isDoctrineRungPath(path),
  },
  { id: "review-round", re: /\bround-\d\b/gi },
  { id: "private-pr", re: /\bPR #\d+/g },
  // A section or phase of a plan the reader cannot open. A `§N` or `§N.M` alone is
  // fine: docs/OUTPUT-CONTRACT.md numbers its sections that way.
  { id: "private-plan", re: /\bplan\b[^.\n]{0,4}§|\bPhase[- ]\d\b|\bthe plan(?:'s)?\b|dispatch prompt|task handoff/gi },
  // A section of a document this repo does not hold: a lettered `§0b` / `§0b.5`,
  // or a named `§ Gotchas` / `§Repro`. Link a public section by its anchor instead.
  { id: "private-section", re: /§\s*\d+[a-z]\b|§\s?[A-Z][a-z]+/g },
  {
    // A commit SHA, abbreviated (7-12) or full (40), cited as provenance. One this repo can
    // resolve, or a workflow's action pin, is fine; any other names a commit the
    // reader cannot open.
    id: "private-sha",
    re: /(?<![-0-9A-Za-z])(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])(?:[0-9a-f]{40}|[0-9a-f]{7,12})(?![-0-9A-Za-z])/g,
    allow: (m, _path, _line, known) => {
      const sha = m[0];
      for (const k of known) if (k.startsWith(sha)) return true;
      return false;
    },
  },
  {
    id: "token-shaped",
    re: new RegExp(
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
    ),
    allow: (m, path, line) => isReceiptAttestationJws(m, path, line),
  },
];

/** The denylist rule for `terms`: each a case-insensitive whole-word match. */
export function denylistRule(terms: readonly string[]): Rule | undefined {
  const words = terms.map((t) => t.trim()).filter((t) => t !== "" && !t.startsWith("#"));
  if (words.length === 0) return undefined;
  const alternation = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return { id: "denylist", re: new RegExp(`(?<![A-Za-z0-9])(?:${alternation})(?![A-Za-z0-9])`, "gi") };
}

export type Hit = { where: string; rule: string; text: string };

export interface ScanOptions {
  /** Where a hit is reported (default: `path`). */
  where?: string;
  /** SHAs a file may cite (default: none). */
  known?: KnownShas;
  /** Extra rules, e.g. the denylist. */
  extra?: readonly Rule[];
  /** Skip the built-in rules (this script's own source holds their patterns). */
  extraOnly?: boolean;
}

/** Every hit in one file's text. `path` is repo-relative, or empty for a commit message (it decides the allowlists). */
export function scan(path: string, text: string, opts: ScanOptions = {}): Hit[] {
  const { where = path, known = new Set<string>(), extra = [], extraOnly = false } = opts;
  const rules = extraOnly ? extra : [...RULES, ...extra];
  const hits: Hit[] = [];
  text.split("\n").forEach((line, i) => {
    const at = `${where}:${i + 1}`;
    for (const rule of rules) {
      for (const m of line.matchAll(rule.re)) {
        if (!rule.allow?.(m as RegExpExecArray, path, line, known)) hits.push({ where: at, rule: rule.id, text: line.trim() });
      }
    }
  });
  return hits;
}

/** A branch slug is lowercase (`user/abc-123-title`), which the case-sensitive `tracker-label` rule misses:
 *  a tracker key leading a path segment of the head ref, in any case. */
const BRANCH_TRACKER_KEY: Rule = {
  id: "tracker-label",
  re: /(?<=\/)([a-z]{2,6})-\d+(?=[-_/]|\s|$)/gi,
  allow: (m) => STANDARD_PREFIXES.has(m[1]!.toUpperCase()),
};

/** The text of a pull request that lands in `git log` or on the public page: the merge subject GitHub
 *  defaults to (it embeds the head branch), the title (the squash subject) and the body. */
export function prMetadata(event: unknown): { where: string; text: string; extra?: Rule[] }[] | undefined {
  type Head = { ref?: unknown; label?: unknown; repo?: { full_name?: unknown } | null; user?: { login?: unknown } | null };
  const pr = (event as { pull_request?: { number?: number; title?: unknown; body?: unknown; head?: Head } } | null)?.pull_request;
  const head = pr?.head;
  if (!pr || !head || typeof head.ref !== "string" || head.ref.trim() === "") return undefined;
  // A field that is present must be well formed, else the payload is unscannable: null and undefined
  // mean "absent" (a deleted fork), anything else malformed returns `false`.
  const ownerOf = (v: unknown, sep?: string): string | null | false => {
    if (v === undefined || v === null) return null;
    if (typeof v !== "string") return false;
    const owner = sep === undefined ? v : v.includes(sep) ? v.split(sep)[0]! : undefined;
    return owner === undefined || owner.trim() === "" ? false : owner;
  };
  const obj = (v: unknown) => v === undefined || v === null || (typeof v === "object" && !Array.isArray(v));
  if (!obj(head.repo) || !obj(head.user)) return undefined;
  const found = [ownerOf(head.repo?.full_name, "/"), ownerOf(head.user?.login), ownerOf(head.label, ":")];
  if (found.includes(false)) return undefined;
  const owner = found.find((o): o is string => o !== null);
  if (owner === undefined) return undefined;
  const { title, body } = pr;
  if ((title !== undefined && typeof title !== "string") || (body !== undefined && body !== null && typeof body !== "string")) return undefined;
  return [
    { where: "pull request merge subject", extra: [BRANCH_TRACKER_KEY], text: `Merge pull request #${pr.number} from ${owner}/${head.ref}` },
    { where: "pull request title", text: title ?? "" },
    { where: "pull request body", text: body ?? "" },
  ];
}

class Unscannable extends Error {}

function scanPullRequest(file: string, extra: readonly Rule[], known: KnownShas): Hit[] | undefined {
  let event: unknown;
  try {
    event = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Unscannable(`cannot read ${file} as JSON: ${(e as Error).message}`);
  }
  const parts = prMetadata(event);
  // path "" is a commit message's allowlist: the title and merge subject become commits.
  return parts?.flatMap((p) => scan("", p.text, { where: p.where, known, extra: [...extra, ...(p.extra ?? [])] }));
}

function gitBytes(args: readonly string[], input?: string): Buffer {
  const r = spawnSync("git", args, { input, maxBuffer: 1 << 30 });
  if (r.error) throw new Error(`git ${args.join(" ")}: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString("utf8")}`);
  return r.stdout;
}

const git = (...args: string[]): string => gitBytes(args).toString("utf8");

const WORKFLOWS = ".github/workflows";

/** Every `uses: owner/action@<sha>` pin in a workflow's text. */
const actionPins = (text: string): string[] => [...text.matchAll(/\buses:\s*\S+@([0-9a-f]{40})\b/g)].map((m) => m[1]!);

/** This repository's commits reachable from HEAD, plus every action pin its workflows hold now. */
function knownShas(): Set<string> {
  const known = new Set(git("rev-list", "HEAD").split("\n").filter(Boolean));
  if (existsSync(WORKFLOWS)) {
    for (const f of readdirSync(WORKFLOWS)) for (const pin of actionPins(readFileSync(join(WORKFLOWS, f), "utf8"))) known.add(pin);
  }
  return known;
}

const isText = (buf: Buffer) => !buf.subarray(0, 8000).includes(0);

function scanTree(known: KnownShas, extra: readonly Rule[]): Hit[] {
  return git("ls-files", "-z", "--cached", "--others", "--exclude-standard")
    .split("\0")
    // Regular files only, never through a symlink: a link to a directory cannot be
    // read, and a link's target may sit outside the tree this gate speaks for.
    .filter((p) => p && !SKIP.has(p) && lstatSync(p, { throwIfNoEntry: false })?.isFile())
    .flatMap((p) => {
      const buf = readFileSync(p);
      return isText(buf) ? scan(p, buf.toString("utf8"), { known, extra, extraOnly: PATTERN_FILES.has(p) }) : [];
    });
}

/** Each object's type and bytes, in the order asked, from one `git cat-file --batch`. Its reply per
 *  object is `<sha> <type> <size>\n<bytes>\n`; any other header (a missing object) throws. */
function* readObjects(shas: readonly string[]): Generator<{ type: string; bytes: Buffer }> {
  const out = gitBytes(["cat-file", "--batch"], shas.map((s) => `${s}\n`).join(""));
  let at = 0;
  for (const sha of shas) {
    const eol = out.indexOf(10, at);
    const header = out.toString("utf8", at, eol === -1 ? out.length : eol);
    const [got, type, size] = header.split(" ");
    const end = eol + 1 + Number(size);
    if (got !== sha || !type || !Number.isInteger(end) || out[end] !== 10) throw new Error(`git cat-file --batch: cannot read ${sha}: ${JSON.stringify(header)}`);
    yield { type, bytes: out.subarray(eol + 1, end) };
    at = end + 1;
  }
}

/** Every blob a workflow path has held, read from each commit's own diff: `rev-list --objects` names a blob by one path only, which may be a copy's. The flags that a user's `log.*` config could turn off are spelled out. */
function workflowBlobs(): string[] {
  const raw = git("log", "--full-history", "--root", "--diff-merges=separate", "--raw", "--no-abbrev", "--no-renames", "--format=", "HEAD", "--", WORKFLOWS);
  return [...new Set([...raw.matchAll(/^:\d{6} 100\d{3} [0-9a-f]+ ([0-9a-f]+) /gm)].map((m) => m[1]!))];
}

/** Every blob and commit message reachable from HEAD, once each. A pin a workflow has since moved off is still in them, so each one it ever held is known here. */
function scanHistory(now: KnownShas, extra: readonly Rule[]): Hit[] {
  const hits: Hit[] = [];
  const paths = new Map<string, string>();
  for (const row of git("rev-list", "--objects", "HEAD").split("\n")) {
    const [sha, path] = row.split(" ");
    if (sha && path && !paths.has(sha) && !SKIP.has(path)) paths.set(sha, path);
  }
  const known = new Set(now);
  for (const { bytes } of readObjects(workflowBlobs())) for (const pin of actionPins(bytes.toString("utf8"))) known.add(pin);
  const objects = readObjects([...paths.keys()]);
  for (const [sha, path] of paths) {
    const { type, bytes } = objects.next().value!;
    if (type !== "blob" || bytes.includes(0)) continue;
    hits.push(...scan(path, bytes.toString("utf8"), { where: `${sha.slice(0, 10)}:${path}`, known, extra, extraOnly: PATTERN_FILES.has(path) }));
  }
  // A commit message cannot hold a NUL, so NUL splits the hashes from the messages.
  const log = git("log", "--format=%H%x00%B%x00", "HEAD").split("\0");
  for (let i = 0; i + 1 < log.length; i += 2) {
    hits.push(...scan("", log[i + 1]!, { where: `commit ${log[i]!.trim().slice(0, 10)}`, known, extra }));
  }
  return hits;
}

function main(): number {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: { history: { type: "boolean", default: false }, denylist: { type: "string" }, "pr-event": { type: "string" } },
    strict: true,
  });
  if (values.history && git("rev-parse", "--is-shallow-repository").trim() === "true") {
    console.error("scrub-check: this clone is shallow, so --history cannot see every commit; fetch the full history (actions/checkout: fetch-depth: 0)");
    return 2;
  }
  const extra: Rule[] = [];
  if (values.denylist !== undefined) {
    if (!existsSync(values.denylist)) {
      console.error(`scrub-check: no denylist at ${values.denylist}`);
      return 2;
    }
    const rule = denylistRule(readFileSync(values.denylist, "utf8").split("\n"));
    if (rule) extra.push(rule);
  }
  const onPullRequest = Bun.env.GITHUB_EVENT_NAME === "pull_request";
  const eventFile = values["pr-event"] ?? (onPullRequest ? Bun.env.GITHUB_EVENT_PATH : undefined);
  if (onPullRequest && !eventFile) {
    console.error("scrub-check: this is a pull_request run but GITHUB_EVENT_PATH is unset or empty, so the pull request cannot be scanned");
    return 2;
  }
  const known = knownShas();
  let prHits: Hit[] = [];
  if (eventFile !== undefined) {
    if (!existsSync(eventFile)) {
      console.error(`scrub-check: no event payload at ${eventFile}`);
      return 2;
    }
    let scanned: Hit[] | undefined;
    try {
      scanned = scanPullRequest(eventFile, extra, known);
    } catch (e) {
      if (!(e instanceof Unscannable)) throw e;
      console.error(`scrub-check: ${e.message}`);
      return 2;
    }
    if (!scanned) {
      console.error(`scrub-check: ${eventFile} holds no usable pull_request (a head ref, an owner, and a string title and body)`);
      return 2;
    }
    prHits = scanned;
  }
  const hits = [...prHits, ...(values.history ? [...scanTree(known, extra), ...scanHistory(known, extra)] : scanTree(known, extra))];
  for (const h of hits) console.log(`${h.where}: [${h.rule}] ${h.text}`);
  console.error(hits.length ? `scrub-check: ${hits.length} hit(s)` : "scrub-check: clean");
  return hits.length ? 1 : 0;
}

if (import.meta.main) process.exit(main());
