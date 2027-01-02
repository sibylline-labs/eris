/**
 * landing.ts — when a receipt recorded before a merge of the base still speaks for the head, and
 * whether a bound receipt was judged against the bar the head is held to.
 *
 * A receipt is a judgement of a change under a bar. Merging the base moves neither exactly when every
 * input of that judgement is the same at both commits, so `gateBoundToHead` proves each input and
 * refuses on the first it cannot prove:
 *
 *   history     the branch took only clean two-parent merges of commits on the target's own first-parent
 *               chain, and commits that change nothing outside `NOTE_PREFIX`;
 *   the change  the net entries (modes, blobs, paths) against the one merge-base are the same, and no
 *               step of the target since the earlier merge-base touched one of those paths;
 *   the bar     no such step touched the registry, a vocabulary, a review skill, the gate policy or the
 *               root manifest, so nothing the change edits was reclassified;
 *               The branch's own gate notes are held to the same: a class list may sit among them;
 *   doors       no registry links an external door. Which doors reached the change earlier cannot be
 *               read back, and any base file can be what makes one reach it.
 *
 * The target's steps run to its tip, not to what the branch merged: CI judges the merge into that tip.
 */

import { posix } from "node:path";
import { type GateReceipt, GATES_POLICY_FILE, type GatesPolicyFile, isGateReviewReportEvidence, matchGatesPolicy, type SurfacesFile, validateGatesPolicyYaml, WIDER_PATH } from "eris/gates-contract";
import { MANIFEST_FILES } from "../../src/cli/plugin";
import { GateFailure, precondition } from "./failure";
import { type CommitBound, commitBoundToHead, firstParentsTo, FULL_SHA, type Git, isCleanMerge, netEntries, NOTE_PREFIX, ok, revParse, run, soleMergeBase, steppedPaths } from "./git";
import { DOOR_SIGNOFF } from "./ladder";
import { changedBetween, inSkillDir } from "./monotone";
import { issuesText, matchSurfaces, surfacesInvalid, validateSurfacesYaml, vocabularyPath } from "./registry";

/** The branch a verified pull request lands on: its tip's full sha, and the registry path the bar is read from. */
export interface Landing {
  readonly tip: string;
  readonly registry: string;
}

/** What a review report itself says it was judged by; neither need be in any registry. */
export interface JudgedBy {
  readonly vocabulary: string;
  readonly skill: string;
}

/** The gates whose receipt judges the branch's own change, and so can outlive a merge of the base. */
export const MERGE_CARRIED_GATES: ReadonlySet<string> = new Set([DOOR_SIGNOFF, "posture-check", "adversarial-review"]);

/**
 * The registry committed at `rev`, decoded; null only when `rev`'s tree has no such path. Any other git
 * failure refuses (`gate-unlock-unresolved`): read as "no registry", it would pass a surface diff.
 */
export async function registryAt(g: Git, top: string, rev: string, path: string): Promise<SurfacesFile | null> {
  const listed = await run(g, top, ["ls-tree", "--name-only", rev, "--", path]);
  if (!ok(listed)) return precondition("gate-unlock-unresolved", `git could not list ${path} at ${rev}`, "Re-run; check 'git ls-tree' works in this checkout.");
  if (listed.stdout.toString("utf8").trim() === "") return null;
  const shown = await run(g, top, ["show", `${rev}:${path}`]);
  if (!ok(shown)) return precondition("gate-unlock-unresolved", `git could not read ${path} at ${rev}`, "Re-run; check 'git show' works in this checkout.");
  const v = validateSurfacesYaml(shown.stdout.toString("utf8"));
  return v.ok ? v.value : surfacesInvalid(`${path} at ${rev === "HEAD" ? rev : rev.slice(0, 12)}`, issuesText(v.issues));
}

/** Each external door a registry links (`entrypoints:`), to the surface that links it. */
export function linkedDoors(registry: SurfacesFile | null): Map<string, string> {
  const out = new Map<string, string>();
  for (const [name, spec] of Object.entries(registry?.surfaces ?? {})) for (const id of spec.entrypoints ?? []) out.set(id, name);
  return out;
}

/** Those of `changed` that are `gates.yaml` or a `class_taxonomy` declared in any of `policies`. */
export function gatesPolicyGovernancePaths(policies: ReadonlyArray<GatesPolicyFile | null>, changed: readonly string[]): string[] {
  const files = new Set<string>([posix.normalize(GATES_POLICY_FILE)]);
  for (const policy of policies) {
    if (policy === null) continue;
    for (const spec of Object.values(policy.surfaces)) files.add(posix.normalize(spec.class_taxonomy));
  }
  return changed.filter((p) => files.has(p));
}

/**
 * The changed paths that set the bar rather than cross it: the registry, a vocabulary a surface points
 * at, or a registered review skill's directory or a file under it, on either registry side. Spellings
 * are normalised (`./x` is `x`) to match git's changed paths.
 */
export function governancePaths(registry: string, sides: ReadonlyArray<SurfacesFile | null>, changed: readonly string[]): string[] {
  const files = new Set([posix.normalize(registry)]);
  const skills: string[] = [];
  for (const reg of sides) {
    if (reg === null) continue;
    for (const [name, spec] of Object.entries(reg.surfaces)) files.add(posix.normalize(vocabularyPath(name, spec)));
    skills.push(...Object.keys(reg.review_skills ?? {}));
  }
  return changed.filter((p) => files.has(p) || skills.some((s) => inSkillDir(p, s)));
}

/** What each review report on `receipt` names; none for a receipt that carries no report. */
export const judgedBy = (receipt: Pick<GateReceipt, "evidence">): JudgedBy[] =>
  receipt.evidence.filter(isGateReviewReportEvidence).map(({ report: { reviewer } }) => ({ vocabulary: reviewer.vocabulary.path, skill: reviewer.skill.name }));

/** Those of `paths` a report names as what it was judged by; case is ignored, as a checkout may ignore it. */
const namedBy = (by: readonly JudgedBy[], paths: readonly string[]): string[] =>
  paths.filter((p) => by.some((b) => p.toLowerCase() === posix.normalize(b.vocabulary).toLowerCase() || inSkillDir(p, b.skill)));

/** Why an edit of the class list a report names could not be told by its path, or null when it could: a spelling git never prints, or a symlink on the way to it at `rev`. */
async function unnamedList(g: Git, top: string, rev: string, by: readonly JudgedBy[]): Promise<string | null> {
  for (const { vocabulary } of by) {
    const path = posix.normalize(vocabulary);
    if (/^\/|^\.\.?(?:\/|$)|\/$|\\|^\s|\s$|[\x00-\x1f\x7f]/.test(path)) return `its report names a class list by a path git does not use (${JSON.stringify(vocabulary)})`;
    const parts = path.split("/");
    const steps = parts.map((_, i) => parts.slice(0, i + 1).join("/"));
    const listed = await run(g, top, ["ls-tree", "-z", rev, "--", ...steps]);
    if (!ok(listed)) return `git could not read ${path}`;
    if (listed.stdout.toString("utf8").split("\0").some((r) => /^1[26]0000 /.test(r) && steps.includes(r.slice(r.indexOf("\t") + 1)))) return `its report names a class list through a symlink or submodule (${path})`;
  }
  return null;
}

/** Those of `paths` that say what a change is judged by: `governancePaths`, the gate policy and vocabularies `WIDER_PATH` names, the root manifest, and what the report names. */
export function barPaths(registry: string, sides: ReadonlyArray<SurfacesFile | null>, paths: readonly string[], by: readonly JudgedBy[] = []): string[] {
  const governed = new Set([...governancePaths(registry, sides, paths), ...namedBy(by, paths)]);
  return paths.filter((p) => governed.has(p) || WIDER_PATH.test(p) || (MANIFEST_FILES as readonly string[]).includes(p));
}

/** `path`'s tree record (mode, blob) at `rev`, empty when absent; null when git failed. */
async function recordAt(g: Git, top: string, rev: string, path: string): Promise<string | null> {
  const r = await run(g, top, ["ls-tree", "-z", rev, "--", posix.normalize(path)]);
  return ok(r) ? r.stdout.toString("latin1") : null;
}

const utf8 = (raw: string): string => Buffer.from(raw, "latin1").toString("utf8");
const some = (paths: readonly string[]): string => `${paths.slice(0, 3).join(", ")}${paths.length > 3 ? `, and ${paths.length - 3} more` : ""}`;

const mergesMore = (sha: string): string => `${sha.slice(0, 12)} merges more than the target's own commits (fetch the target if it has moved)`;

/** Where `lc` and `lh` left the target, and the commits on its own history (`own`) from the first of those to its tip; or why that cannot be told. */
async function targetSince(g: Git, top: string, tip: string, lc: string, lh: string): Promise<{ readonly forkThen: string; readonly forkNow: string; readonly own: ReadonlySet<string> } | string> {
  const [forkThen, forkNow] = await Promise.all([soleMergeBase(g, top, tip, lc), soleMergeBase(g, top, tip, lh)]);
  if (forkThen === null || forkNow === null) return "the branch and its target have no single merge-base";
  const landed = await firstParentsTo(g, top, tip, forkThen);
  if (landed === null) return "the merge-base is not on the target's own history (one of the branch's commits landed on its own)";
  return { forkThen, forkNow, own: new Set([forkThen, ...landed.map(([sha]) => sha!)]) };
}

/** Why a receipt at `lc` does not speak for `lh` across the merges between them, or null when it does; undefined when none is there to judge. */
async function carryGap(g: Git, top: string, lc: string, lh: string, at: Landing, by: readonly JudgedBy[]): Promise<string | null | undefined> {
  const since = await firstParentsTo(g, top, lh, lc);
  if (since === null || !since.some((row) => row.length > 2)) return undefined;
  const tip = at.tip.toLowerCase();
  const target = await targetSince(g, top, tip, lc, lh);
  if (typeof target === "string") return target;
  const { forkThen, forkNow, own } = target;
  for (const [sha, first, second, ...more] of since) {
    const name = sha!.slice(0, 12);
    if (second === undefined) {
      const code = await netEntries(g, top, first!, sha!);
      if (code === null) return `git could not read ${name}`;
      if (code.size > 0) return `${name} changed code (${some([...code.keys()].map(utf8))})`;
    } else if (more.length > 0 || !own.has(second)) return mergesMore(sha!);
    else if (!(await isCleanMerge(g, top, sha!, first!, second))) return `${name} is not git's clean merge of its two sides`;
  }

  const [then, now, touched] = await Promise.all([netEntries(g, top, forkThen, lc), netEntries(g, top, forkNow, lh), steppedPaths(g, top, forkThen, tip)]);
  if (then === null || now === null || touched === null) return "git could not compare the change on both sides of the merge";
  const moved = [...new Set([...then.keys(), ...now.keys()])].filter((p) => then.get(p) !== now.get(p));
  if (moved.length > 0) return `a merge of the target moved ${some(moved.map(utf8))} of this change`;
  const shared = touched.filter((p) => then.has(p));
  if (shared.length > 0) return `the target has since changed ${some(shared.map(utf8))}, which this change edits`;

  const sides = [await registryAt(g, top, forkThen, at.registry), await registryAt(g, top, lh, at.registry)];
  const bar = barPaths(at.registry, sides, touched.map(utf8), by);
  if (bar.length > 0) return `the target has since changed what it is judged by (${some(bar)})`;
  if (sides.some((r) => linkedDoors(r).size > 0)) return `${at.registry} links external doors, and which of them reached the change then is not known`;
  return null;
}

/**
 * Why the branch's own commits since `lc` changed what a receipt there was judged by, or null when they did not.
 * They change no code by then, but `NOTE_PREFIX` can hold a class list. A review report is checked against the
 * class list at its own commit, so nothing downstream would see the edit. With no landing, only what the report
 * names is known to have judged it.
 */
async function ownBarGap(g: Git, top: string, lc: string, lh: string, at: Landing | undefined, by: readonly JudgedBy[]): Promise<string | null> {
  const since = await firstParentsTo(g, top, lh, lc);
  if (since === null) return "git could not list the commits since";
  const unnamed = await unnamedList(g, top, lc, by);
  if (unnamed !== null) return unnamed;
  const edited = new Set<string>();
  for (const [sha, first, second] of since) {
    if (second !== undefined) continue;
    const paths = await changedBetween(g, top, first!, sha!);
    if (paths === null) return `git could not read ${sha!.slice(0, 12)}`;
    for (const p of paths) edited.add(p);
  }
  if (edited.size === 0) return null;
  let bar = namedBy(by, [...edited]);
  if (at !== undefined) bar = barPaths(at.registry, [await registryAt(g, top, at.tip, at.registry), await registryAt(g, top, lh, at.registry)], [...edited], by);
  return bar.length === 0 ? null : `the branch has since changed what it is judged by (${some(bar)})`;
}

/**
 * Whether `gate`'s receipt, recorded at `commit`, is bound to `head`: `commitBoundToHead`, or, for a gate
 * in `MERGE_CARRIED_GATES` on a verified pull request (`landing`), every input the file header lists held
 * across the merges of the base since. Any gate's receipt is unbound, merge or no merge, once
 * the branch has edited what it is judged by: what its report names (`by`), and with a `landing` the whole bar.
 */
export async function gateBoundToHead(g: Git, top: string, gate: string, commit: string, head: string, landing: Landing | undefined, by: readonly JudgedBy[] = []): Promise<CommitBound> {
  const strict = await commitBoundToHead(g, top, commit, head);
  if ((landing === undefined && (by.length === 0 || !strict.bound)) || commit.toLowerCase() === head.toLowerCase() || ![commit, head].every((s) => FULL_SHA.test(s))) return strict;
  if (landing !== undefined && !FULL_SHA.test(landing.tip)) return { bound: false, why: `the target's tip '${landing.tip.slice(0, 40)}' is not a full 40-hex commit sha` };
  const [lc, lh] = [commit.toLowerCase(), head.toLowerCase()];
  const at = `recorded at ${commit.slice(0, 12)}`;
  try {
    if (!strict.bound) {
      if (landing === undefined || !MERGE_CARRIED_GATES.has(gate)) return strict;
      const gap = await carryGap(g, top, lc, lh, landing, by);
      if (gap === undefined) return strict;
      if (gap !== null) return { ...strict, why: `${at}, before a merge of the base, and ${gap}` };
    }
    const gap = await ownBarGap(g, top, lc, lh, landing, by);
    return gap === null ? { bound: true } : { bound: false, why: `${at}, and ${gap}`, sameCode: true };
  } catch (e) {
    if (!(e instanceof GateFailure)) throw e;
    return { ...strict, bound: false, why: `${at}, and ${e.failure.what}` };
  }
}

/**
 * Why a review of one surface, recorded at `commit`, no longer answers for it at `head`, or null when it does.
 * The caller has shown that the surface's own files and doors are as they were; this holds the rest of what
 * `gateBoundToHead` holds, for a history in which other code did change:
 *
 *   history   a merge since is read past only into a verified target (`landing`), and only of its own commits.
 *             It need not be git's clean merge: like any other commit since, it may change code off the surface;
 *   the bar   neither the target, once merged, nor any commit of the branch touched what the review was judged by,
 *             even to put it back, nor did the target touch a file of the surface that the change edits.
 */
export async function surfaceReviewGap(
  g: Git,
  top: string,
  commit: string,
  head: string,
  at: { readonly landing: Landing | undefined; readonly registry: string; readonly by: readonly JudgedBy[]; readonly ofSurface: (paths: readonly string[]) => readonly string[] },
): Promise<string | null> {
  const [lc, lh] = [commit.toLowerCase(), head.toLowerCase()];
  if (lc === lh) return null;
  try {
    return await reviewGap(g, top, lc, lh, at);
  } catch (e) {
    if (!(e instanceof GateFailure)) throw e;
    return e.failure.what;
  }
}

async function reviewGap(g: Git, top: string, lc: string, lh: string, at: Parameters<typeof surfaceReviewGap>[4]): Promise<string | null> {
  const since = await firstParentsTo(g, top, lh, lc);
  if (since === null) return "it is not on the head's first-parent history";
  const unnamed = await unnamedList(g, top, lc, at.by);
  if (unnamed !== null) return unnamed;
  const tip = at.landing?.tip.toLowerCase();
  const sides = await Promise.all([lc, lh, ...(tip === undefined ? [] : [tip])].map((rev) => registryAt(g, top, rev, at.registry)));
  const merges = since.filter((row) => row.length > 2);
  if (merges.length > 0) {
    if (tip === undefined) return `a merge (${merges[0]![0]!.slice(0, 12)}) came after it, and there is no verified target to read past it (a merge into one is checked with --pr <N>)`;
    const target = await targetSince(g, top, tip, lc, lh);
    if (typeof target === "string") return target;
    for (const [sha, , second, ...more] of merges) if (more.length > 0 || !target.own.has(second!)) return mergesMore(sha!);
    const [then, touched] = await Promise.all([changedBetween(g, top, target.forkThen, lc), steppedPaths(g, top, target.forkThen, tip)]);
    if (then === null || touched === null) return "git could not read what the target changed since";
    const bar = barPaths(at.registry, sides, touched.map(utf8), at.by);
    if (bar.length > 0) return `the target has since changed what it is judged by (${some(bar)})`;
    const shared = at.ofSurface(touched.map(utf8).filter((p) => then.includes(p)));
    if (shared.length > 0) return `the target has since changed ${some(shared)}, which this change edits`;
  }
  const edited = new Set<string>();
  for (const [sha, first] of since) {
    const paths = await changedBetween(g, top, first!, sha!);
    if (paths === null) return `git could not read ${sha!.slice(0, 12)}`;
    for (const p of paths) edited.add(p);
  }
  const bar = barPaths(at.registry, sides, [...edited], at.by);
  return bar.length === 0 ? null : `the branch has since changed what it is judged by (${some(bar)})`;
}

/**
 * What a change of `paths` between two commits is held to, each with the class lists it may be judged by: every surface
 * and the changed file that crosses it, every one of `doors` and the surface that links it at `from`, and every
 * governance file it sets. Null when git failed.
 */
async function crossings(g: Git, top: string, registry: string, from: string, to: string, paths: readonly string[], doors: readonly string[]): Promise<Map<string, Set<string>> | null> {
  const at = new Map<string, Set<string>>();
  const add = (key: string, value: string) => void at.set(key, (at.get(key) ?? new Set()).add(value));
  const [base, head] = [await registryAt(g, top, from, registry), await registryAt(g, top, to, registry)];
  for (const [rev, reg] of [[from, base], [to, head]] as const) {
    for (const s of reg === null ? [] : matchSurfaces(reg, paths)) {
      const list = await recordAt(g, top, rev, s.class_taxonomy);
      if (list === null) return null;
      for (const file of s.matched_files) add(`surface ${s.name} over ${file}`, `${s.class_taxonomy}\0${list}`);
    }
  }
  const linked = linkedDoors(base);
  for (const id of doors) {
    const name = linked.get(id);
    if (name === undefined) continue;
    const path = vocabularyPath(name, base!.surfaces[name]!);
    const list = await recordAt(g, top, from, path);
    if (list === null) return null;
    add(`surface ${name} through ${id}`, `${path}\0${list}`);
  }
  for (const p of governancePaths(registry, [base, head], paths)) {
    const file = await recordAt(g, top, to, p);
    if (file === null) return null;
    add(`governance file ${p}`, file);
  }
  for (const [rev, reg] of [[from, base], [to, head]] as const) {
    const policyFile = await recordAt(g, top, rev, GATES_POLICY_FILE);
    if (policyFile === null) return null;
    if (policyFile === "") continue;
    if (policyFile.startsWith("120000 ") || policyFile.startsWith("160000 ")) return null;
    if (rev === from) add(`gate policy ${GATES_POLICY_FILE}`, policyFile);
    const shown = await run(g, top, ["show", `${rev}:${GATES_POLICY_FILE}`]);
    if (!ok(shown)) return null;
    const parsed = validateGatesPolicyYaml(shown.stdout.toString("utf8"));
    if (!parsed.ok) return null;
    const crossedNames = reg === null ? [] : matchSurfaces(reg, paths).map((s) => s.name);
    for (const m of matchGatesPolicy(parsed.value, { changedFiles: paths, crossedSurfaces: crossedNames })) {
      for (const s of m.surfaces) {
        if (!Object.hasOwn(parsed.value.surfaces, s.name)) continue;
        const tax = parsed.value.surfaces[s.name]!.class_taxonomy;
        const list = await recordAt(g, top, rev, tax);
        if (list === null) return null;
        add(`gate policy surface ${s.name}`, `${tax}\0${list}`);
      }
    }
  }
  return at;
}

/**
 * Why a receipt recorded at `commit` was not judged against all the head is held to, or null when it was.
 * The bar is read at `fork`, the merge-base of the target's tip and the checkout, which in CI's merge checkout
 * is newer than the one the branch was cut from: a surface, class list or door link registered since then is
 * one the receipt never saw. `doors` are the linked doors that cross a surface at the head.
 */
export async function unjudgedCrossing(
  g: Git,
  top: string,
  commit: string,
  at: { readonly tip: string; readonly fork: string; readonly registry: string; readonly doors: readonly string[] },
): Promise<string | null> {
  if ((await revParse(g, "HEAD", top)) === commit) return null;
  const again = "merge the base into the branch if it is behind, then record it again";
  const unread = `what it was judged against at ${commit.slice(0, 12)} could not be read: ${again}`;
  const forkThen = await soleMergeBase(g, top, at.tip, commit);
  if (forkThen === null) return unread;
  const [signed, held] = [await changedBetween(g, top, forkThen, commit), await changedBetween(g, top, at.fork, "HEAD")];
  if (signed === null || held === null) return unread;
  // A gate note may follow the receipt, so it is read as if it had been there: only a surface registered since is new to it.
  const noted = [...new Set([...signed, ...held.filter((p) => p.startsWith(NOTE_PREFIX))])];
  const [then, now] = [await crossings(g, top, at.registry, forkThen, commit, noted, at.doors), await crossings(g, top, at.registry, at.fork, "HEAD", held, at.doors)];
  if (then === null || now === null) return unread;
  const gone = [...now].filter(([key, values]) => [...values].some((v) => then.get(key)?.has(v) !== true)).map(([key]) => key);
  return gone.length === 0 ? null : `it was recorded at ${commit.slice(0, 12)}, before ${some(gone)} read as it does here: ${again}`;
}
