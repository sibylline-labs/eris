/**
 * names.ts — `eris loop`'s operand caps, patterns and normalisers. Every operand is normalised before
 * any claim, request or spawn; a refusal is `loop-usage` (exit 2).
 *
 * Invariants:
 *  - a slug never holds `/`, `\` or `..` (checked before anything is stripped), so it is one safe path
 *    segment and one session-name word;
 *  - `sessionName` is the name `SESSION_RE` reads back, so stop, status and the live check find a
 *    loop by its issue;
 *  - `loopOf` also reads a build's legacy prefixes (`LoopDefaults.legacy`), passed by every caller, so a
 *    loop started under an older name is still found by its issue; nothing is ever named with one.
 */

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import * as Schema from "effect/Schema";
import { BusSessionId } from "eris/bus-contract";
import { MANIFEST_FILES, parseManifestText, shownWord } from "../../src/cli/plugin";
import { usage } from "./failure";

/** The loop that manages a project's issues and lands their pull requests; it is idle between wakes. */
export const TPM_SLUG = "tpm";

/** A loop body's cap. The prompt is one argv word; macOS caps argv plus environ at 1 MiB. */
export const BODY_MAX_BYTES = 256 * 1024;
export const CONTEXT_MAX = 1024;
export const CALLER_MAX = 128;
export const SLUG_MAX = 64;
/** A hand-back's cap: what the tracker's comment route takes. */
export const HAND_BACK_MAX = 65536;

export const ISSUE_RE = /^[A-Za-z]+-[0-9]+$/;
export const CLAIM_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
/** A `claude --model` value: an alias or a full model name, never starting with `-` (claude would read a flag). */
export const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,127}$/;
/** A loop's session name, `eris-loop-<slug>-<issue>`: captures the slug and the issue. */
export const SESSION_RE = /^eris-loop-([a-z0-9_-]+)-([a-z]+-[0-9]+)$/i;

export const DEFAULT_RESUME_PROMPT = "Continue from where you left off in your worktree without repeating completed work.";

const chars = (s: string): number => [...s].length;
/** Collapse every whitespace run to one space and trim: one line. */
export const oneLine = (raw: string): string => raw.split(/\s+/).filter((w) => w !== "").join(" ");

export function normaliseSlug(raw: string): string {
  if (raw.includes("/") || raw.includes("\\") || raw.includes("..")) usage(`loop name ${JSON.stringify(shownWord(raw))} must not contain '/', '\\' or '..'`);
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9_-]/g, "");
  if (slug === "") usage(`loop name ${JSON.stringify(shownWord(raw))} has no usable characters (keeps a-z, 0-9, '_', '-')`);
  if (slug.length > SLUG_MAX) usage(`loop name ${JSON.stringify(shownWord(raw))} is over ${SLUG_MAX} characters`);
  return slug;
}

export function normaliseIssue(raw: string): string {
  const issue = raw.trim();
  if (!ISSUE_RE.test(issue)) usage(`issue ${JSON.stringify(shownWord(raw))} must be an issue key like ABC-123 (or a yak id)`);
  return issue.toUpperCase();
}

export function normaliseContext(raw: string | undefined): string | undefined {
  const context = oneLine(raw ?? "");
  if (chars(context) > CONTEXT_MAX) usage(`--context is over ${CONTEXT_MAX} characters; keep it to one line`);
  return context === "" ? undefined : context;
}

export function normaliseReportTo(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const key = raw.trim();
  if (!ISSUE_RE.test(key)) usage(`--report-to ${JSON.stringify(raw)} must be an issue key (ABC-123); a session name goes stale`);
  return key.toUpperCase();
}

export function normaliseCaller(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  if (raw.includes("\0")) usage("--caller must not contain a NUL byte");
  const caller = oneLine(raw);
  if (chars(caller) > CALLER_MAX) usage(`--caller is over ${CALLER_MAX} characters; pass the bare session name`);
  return caller === "" ? undefined : caller;
}

/** `--caller-session`: the bus session id the hand-back wakes. */
export function normaliseCallerSession(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const id = raw.trim();
  if (!Schema.is(BusSessionId)(id)) usage(`--caller-session ${JSON.stringify(shownWord(raw))} must be a bus session id`);
  return id;
}

/** `--model` is required: without it the session would inherit whatever model the machine's settings name. */
export function normaliseModel(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === "") usage("--model is required (an alias such as sonnet or opus, or a full model name)");
  const model = raw.trim();
  if (!MODEL_RE.test(model)) usage(`--model ${JSON.stringify(raw)} must be a model alias (sonnet, opus) or a full model name`);
  return model;
}

export function normaliseResumePrompt(raw: string | undefined): string {
  if (raw === undefined) return DEFAULT_RESUME_PROMPT;
  if (raw.includes("\0")) usage("--prompt must not contain a NUL byte");
  const prompt = oneLine(raw);
  if (prompt === "") usage("--prompt must not be empty");
  if (chars(prompt) > CONTEXT_MAX) usage(`--prompt is over ${CONTEXT_MAX} characters; keep it to one line`);
  return prompt;
}

/** `--cwd`: an absolute, existing directory that is not `$HOME` (an untrusted workspace there fails the session). */
export function checkCwd(raw: string, home: string): string {
  if (!isAbsolute(raw)) usage(`--cwd ${JSON.stringify(raw)} must be an absolute path`);
  let dir = false;
  try {
    dir = statSync(raw).isDirectory();
  } catch {
    dir = false;
  }
  if (!dir) usage(`--cwd ${JSON.stringify(raw)} is not an existing directory`);
  let same: boolean;
  try {
    same = realpathSync(raw) === realpathSync(home);
  } catch (e) {
    return usage(`--cwd ${JSON.stringify(raw)} cannot be resolved: ${(e as Error).message}`);
  }
  if (same) usage("--cwd must be the target repo, never $HOME (an untrusted workspace there fails the session)");
  return raw;
}

/** The main checkout a repo dir belongs to: a worktree's `.git` file names `<main>/.git/worktrees/<n>`; anything else is its own. */
export function mainCheckout(repo: string): string {
  let git: string;
  try {
    if (!statSync(join(repo, ".git")).isFile()) return repo;
    git = readFileSync(join(repo, ".git"), "utf8");
  } catch {
    return repo;
  }
  const m = /^gitdir:\s*(.+)$/m.exec(git);
  if (m === null) return repo;
  const gitdir = resolve(repo, m[1]!.trim());
  const at = gitdir.lastIndexOf(`${sep}.git${sep}worktrees${sep}`);
  return at < 0 ? repo : gitdir.slice(0, at);
}

/**
 * The directory a loop session starts in: `repo.session_root` in `<repo>`'s manifest, else `repo`.
 * A relative value resolves against the repo's main checkout (so `..` names one dir from a worktree
 * too), `~/` against `home`. The root must exist, must be the main checkout or an ancestor of it, and
 * must sit below `home` (never `home` or above it): a repo's manifest cannot move a session out of its
 * own tree.
 */
export function sessionRoot(repo: string, home: string): string {
  const name = MANIFEST_FILES.find((file) => existsSync(join(repo, file)));
  if (name === undefined) return repo;
  const manifest = join(repo, name);
  let raw: string;
  try {
    raw = readFileSync(manifest, "utf8");
  } catch {
    return repo;
  }
  let parsed: unknown;
  try {
    parsed = parseManifestText(name, raw);
  } catch (e) {
    return usage(`${manifest} cannot be parsed to read repo.session_root: ${(e as Error).message}`, `Fix ${manifest}, then re-run.`);
  }
  const block = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>).repo : undefined;
  if (block === null || typeof block !== "object" || Array.isArray(block) || !Object.hasOwn(block, "session_root")) return repo;
  const value = (block as Record<string, unknown>).session_root;
  const fix = `Set repo.session_root in ${manifest} to the repo's checkout or a directory above it (below $HOME), or remove it.`;
  if (typeof value !== "string" || value.trim() === "") return usage(`repo.session_root in ${manifest} must be a path`, fix);
  const main = mainCheckout(repo);
  const v = value.trim();
  const root = v === "~" ? home : v.startsWith("~/") ? join(home, v.slice(2)) : resolve(main, v);
  let real: string;
  let realMain: string;
  let realHome: string;
  try {
    if (!statSync(root).isDirectory()) throw new Error("not a directory");
    real = realpathSync(root);
    realMain = realpathSync(main);
    realHome = realpathSync(home);
  } catch {
    return usage(`repo.session_root ${JSON.stringify(v)} in ${manifest} is not an existing directory (${root})`, fix);
  }
  const within = (child: string, parent: string): boolean => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
  if (!within(realMain, real)) return usage(`repo.session_root ${root} in ${manifest} is not ${main} or a directory above it`, fix);
  if (!within(real, realHome) || real === realHome) return usage(`repo.session_root ${root} in ${manifest} is $HOME or above it (an untrusted workspace there fails the session)`, fix);
  return root;
}

/** The loop's session name: `eris-loop-<slug>-<issue lower>`. */
export const sessionName = (slug: string, issue: string): string => `eris-loop-${slug}-${issue.toLowerCase()}`;

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The slug and issue (upper-case) a session name carries, or null for a session that is not a loop's.
 * Reads `eris-loop-<slug>-<issue>` and `<prefix><slug>-<issue>` for each legacy prefix (`[]` for none).
 */
export function loopOf(name: string, legacyPrefixes: ReadonlyArray<string>): { readonly slug: string; readonly issue: string } | null {
  const clean = name.trim();
  for (const re of [SESSION_RE, ...legacyPrefixes.filter((p) => p !== "").map((p) => new RegExp(`^${escapeRe(p)}([a-z0-9_-]+)-([a-z]+-[0-9]+)$`, "i"))]) {
    const m = re.exec(clean);
    if (m !== null) return { slug: m[1]!.toLowerCase(), issue: m[2]!.toUpperCase() };
  }
  return null;
}
