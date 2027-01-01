/**
 * slice.ts — the size guard on an `understand-scope` receipt: a change that crosses more than
 * `MAX_CROSSED_SURFACES` registered surfaces is split before code is written, or recorded with a
 * `carve-override: <why>` evidence line.
 *
 * Invariants:
 *  - The crossing is the union of what the branch already changes (`--base`, else `origin/main`, to HEAD
 *    and to the working tree, untracked files included, so neither hides the other) and the registered names on a `surfaces:` evidence line,
 *    so a scope recorded before any code is still held to the surfaces it plans to touch.
 *  - The registry is read at the fork, the base's tip, HEAD and in the working tree, so no edit to
 *    `.claude/surfaces.yml`, committed or not, hides a surface another side registers. A registry that does not validate refuses.
 *  - With no `--base` and no `origin/main` to measure from, only the declared names count, and `say` is told.
 *  - A name neither registry holds is never counted. A repo with no registry crosses nothing.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { matchSurfaces, type SurfacesFile } from "eris/gates-contract";
import { precondition, usage } from "./failure";
import { changedPaths, forkOf, type Git, repoRoot, revParse, untrackedFiles } from "./git";
import { changedBetween } from "./monotone";
import { issuesText, surfacesInvalid, validateSurfacesYaml } from "./registry";
import { evidenceLines } from "./shape";
import { registryAt } from "./unlock";

/** The gate this guard holds. */
export const SCOPE_GATE = "understand-scope";
/** The most registered surfaces one change may cross without a `carve-override:`. */
export const MAX_CROSSED_SURFACES = 3;

const REGISTRY = ".claude/surfaces.yml";
const DEFAULT_BASE = "origin/main";
const SURFACES_KEY = /^surfaces:/i;
const OVERRIDE_KEY = /^carve-override:/i;
/** A reason shorter than this names nothing a reviewer can check. */
const MIN_REASON = 12;

/** The names on each `surfaces:` line, split on commas and whitespace. */
export function declaredSurfaces(texts: ReadonlyArray<string>): string[] {
  const named = evidenceLines(texts)
    .filter((l) => SURFACES_KEY.test(l))
    .flatMap((l) => l.replace(SURFACES_KEY, "").split(/[\s,;()]+/));
  return [...new Set(named.map((n) => n.toLowerCase()).filter((n) => n !== ""))];
}

/** The help text's `<why ...>` left unfilled: the whole reason in one pair of brackets, not a type like `Result<T>` named in it. */
const PLACEHOLDER = /^<[^<>]*>$/;

/** Whether an evidence line says, in words a reviewer can check, why the change is not split. */
export function carveOverridden(texts: ReadonlyArray<string>): boolean {
  return evidenceLines(texts)
    .filter((l) => OVERRIDE_KEY.test(l))
    .map((l) => l.replace(OVERRIDE_KEY, "").trim())
    .some((why) => why.length >= MIN_REASON && !PLACEHOLDER.test(why));
}

function worktreeRegistry(top: string): SurfacesFile | null {
  const path = join(top, REGISTRY);
  if (!existsSync(path)) return null;
  const v = validateSurfacesYaml(readFileSync(path, "utf8"));
  return v.ok ? v.value : surfacesInvalid(REGISTRY, issuesText(v.issues));
}

export interface SliceInput {
  readonly g: Git;
  readonly cwd: string;
  readonly base?: string | undefined;
  /** The receipt's text evidence. */
  readonly texts: ReadonlyArray<string>;
  readonly say?: ((line: string) => void) | undefined;
}

/** The registered surfaces a change crosses, sorted: those its branch already touches and those `texts` declare. */
export async function crossedSurfaces(input: SliceInput): Promise<string[]> {
  const top = await repoRoot(input.g, input.cwd);
  if (top === null) return [];
  const left = await forkOf(input.g, top, input.base ?? DEFAULT_BASE, "HEAD");
  if (left.sha === undefined && left.fix !== undefined) return precondition("gate-mega-slice-uncarved", `${input.base ?? DEFAULT_BASE} ${left.why}, so the surfaces this branch crosses are unknown`, left.fix);
  const fork = left.sha ?? null;
  if (fork === null && input.base !== undefined) usage(`--base ${input.base}: names no commit this branch shares history with`, "Name the branch this change forked from, fetched first in a shallow clone.");
  // A repo with no commit yet has no HEAD to read: its working tree is the only side.
  const head = await revParse(input.g, "HEAD", top);
  const revs = [...(fork === null ? [] : [fork, input.base ?? DEFAULT_BASE]), ...(head === null ? [] : [head])];
  const committedRegistries = await Promise.all(revs.map((rev) => registryAt(input.g, top, rev, REGISTRY)));
  const registries = [worktreeRegistry(top), ...committedRegistries].filter((r) => r !== null);
  if (registries.length === 0) return [];
  if (fork === null) input.say?.(`WARN gate record: ${DEFAULT_BASE} shares no commit with this branch, so only the surfaces a 'surfaces:' line names are counted; pass --base <ref>`);
  const [committed, tracked, untracked] =
    fork === null ? [[], [], []] : await Promise.all([changedBetween(input.g, top, fork, "HEAD"), changedPaths(input.g, top, fork), untrackedFiles(input.g, top)]);
  if (committed === null || tracked === null || untracked === null) return precondition("gate-mega-slice-uncarved", "git could not list what this branch changes, so the surfaces it crosses are unknown", "Re-run; check 'git status' works in this checkout.");
  const changed = [...new Set([...committed, ...tracked, ...untracked])];
  const declared = declaredSurfaces(input.texts);
  const crossed = registries.flatMap((r) => [...matchSurfaces(r, changed).map((s) => s.name), ...declared.filter((name) => Object.hasOwn(r.surfaces, name))]);
  return [...new Set(crossed)].sort();
}

/** Stops with `gate-mega-slice-uncarved` when the change crosses too many surfaces and no `carve-override:` line says why. */
export async function refuseMegaSlice(input: SliceInput): Promise<void> {
  if (carveOverridden(input.texts)) return;
  const crossed = await crossedSurfaces(input);
  if (crossed.length <= MAX_CROSSED_SURFACES) return;
  precondition(
    "gate-mega-slice-uncarved",
    `this change crosses ${crossed.length} registered surfaces (${crossed.join(", ")}); one pull request may cross ${MAX_CROSSED_SURFACES}`,
    "Split the work into one pull request per surface or two and record each one's scope, or say why it cannot be split:\n" +
      `  --evidence "carve-override: <why, ${MIN_REASON} characters or more>"\n` +
      "On a branch stacked on another, pass --base <that branch> so only this branch's changes count.",
  );
}
