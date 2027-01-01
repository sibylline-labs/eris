/**
 * monotone.ts — the monotone surface bar: pure classification comes from `eris/gates-contract`; this
 * module adds the git merge-base/working-tree reader (`readMonotoneSides`) and CLI/CI judge
 * (`judgeMonotone`). The reader also reads the root `eris.yaml`'s `ratchets:` and each declared JSON
 * file on both sides; anything it cannot read as declared stops with `gate-ratchet-invalid`.
 */

import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join, posix } from "node:path";
import {
  AUDIT_TTL,
  CLASS_HEADING,
  classIds,
  classifyClasses,
  classifyMonotone,
  classifySurface,
  contentTag,
  DEFAULT_AUDIT_TTL,
  DEFAULT_CHANGE_BUDGET,
  DEFAULT_SEVERITY_FLOOR,
  type Dim,
  doorSignoffScope,
  EFFORTS,
  type FileState,
  inSkillDir,
  isSafeSurfaceGlob,
  type MonotoneScope,
  type MonotoneSide,
  type MonotoneSignoff,
  type MonotoneVerdict,
  named,
  type RatchetFile,
  type RatchetSide,
  neededPaths,
  rowLine,
  skillDir,
  type SurfaceEntry,
  type SurfacesFile,
  uncovered,
} from "eris/gates-contract";
import { MANIFEST_FILES, type ManifestFileName, manifestSyntax, parseManifestText, TWO_MANIFESTS } from "../../src/cli/plugin";
import { precondition } from "./failure";
import { changedPaths, forkOf, type Git, ok, repoRoot, revParse, run, untrackedFiles } from "./git";
import { doorSignoffMandateCommands, SURFACE_WIDEN } from "./mandate";
import { issuesText, surfacesInvalid, validateSurfacesYaml } from "./registry";

export {
  CLASS_HEADING,
  classIds,
  classifyClasses,
  classifyMonotone,
  classifySurface,
  contentTag,
  type Dim,
  EFFORTS,
  type FileState,
  inSkillDir,
  type MonotoneScope,
  type MonotoneSide,
  type MonotoneVerdict,
  named,
  neededPaths,
  rowLine,
  skillDir,
  uncovered,
};

export type Signoff = MonotoneSignoff;

const ttlHours = (ttl: string): number => {
  if (!AUDIT_TTL.test(ttl)) return NaN;
  const ms = Number(ttl.slice(0, -1)) * (ttl.endsWith("d") ? 86_400_000 : 3_600_000);
  return Number.isSafeInteger(ms) && ms > 0 ? ms / 3_600_000 : NaN;
};

/** A newly added surface qualifies as strictly tighter only when it keeps one-way actions human-signed and thresholds at or tighter than defaults. */
function isStrictlyTighterAddedSurface(spec: SurfaceEntry | undefined): boolean {
  if (spec === undefined) return false;
  const u = spec.one_way_unlock;
  if (u !== undefined && Object.values(u).some((v) => v !== undefined)) return false;
  if (spec.ledger !== undefined) return false;
  if ((spec.severity_floor ?? DEFAULT_SEVERITY_FLOOR) !== DEFAULT_SEVERITY_FLOOR) return false;
  const addedTtl = ttlHours(spec.audit_ttl ?? DEFAULT_AUDIT_TTL);
  const defaultTtl = ttlHours(DEFAULT_AUDIT_TTL);
  if (!Number.isFinite(addedTtl) || !Number.isFinite(defaultTtl) || addedTtl > defaultTtl) return false;
  const budget = spec.change_budget ?? DEFAULT_CHANGE_BUDGET;
  if (!Number.isSafeInteger(budget) || budget < 1 || budget > DEFAULT_CHANGE_BUDGET) return false;
  return spec.paths.length > 0 && spec.paths.every(isSafeSurfaceGlob);
}

/** A newly created vocabulary or checklist qualifies as strictly tighter only when it carries valid class headings (no empty or non-class top headings). */
function isStrictlyTighterAddedClasses(d: Dim, sides: Pick<MonotoneSides, "base" | "head"> | undefined): boolean {
  if (d.detail === "added (no classes)" || sides === undefined) return false;
  let file: FileState | undefined;
  if (d.scope === "vocabulary") {
    file = sides.head.files.get(d.subject);
  } else if (d.scope === "review-skill") {
    const skills = sides.head.registry?.review_skills;
    const checklist = skills !== undefined && Object.hasOwn(skills, d.subject) ? skills[d.subject]?.checklist : undefined;
    if (checklist !== undefined) file = sides.head.files.get(`${skillDir(d.subject)}${checklist}`);
  }
  if (file?.kind !== "text") return false;
  return classifyClasses({ kind: "text", text: "" }, file).verdict === "tighter";
}

/**
 * True when a governance diff strictly tightens the bar for `--unlock`: zero `wider` rows across
 * every scope (including `ratchet`), at least one `tighter` row on a governance scope (`surface`,
 * `vocabulary`, or `review-skill`), no `review-skill` `entry` registration (review skills are
 * human-registered), no newly added surface setting `one_way_unlock`, `ledger`, or thresholds
 * looser than defaults, no newly created zero-class/non-class vocabulary or checklist, and only
 * positive repo-relative added path globs. A ratchet-only tighten or no-op edit returns false.
 */
export function isStrictlyTighterGovernance(rows: ReadonlyArray<Dim>, sides?: Pick<MonotoneSides, "base" | "head">): boolean {
  if (!rows.every((d) => d.verdict !== "wider")) return false;
  if (!rows.some((d) => d.verdict === "tighter" && d.scope !== "ratchet")) return false;
  for (const d of rows) {
    if (d.scope === "review-skill" && d.field === "entry") return false;
    if (d.scope === "surface" && d.field === "surface" && d.verdict === "tighter") {
      const surfaces = sides?.head.registry?.surfaces;
      const spec = surfaces !== undefined && Object.hasOwn(surfaces, d.subject) ? surfaces[d.subject] : undefined;
      if (!isStrictlyTighterAddedSurface(spec)) return false;
    }
    if (d.scope === "surface" && d.field === "paths" && d.verdict === "tighter") {
      if (sides === undefined) return false;
      const baseSurfaces = sides.base.registry?.surfaces;
      const headSurfaces = sides.head.registry?.surfaces;
      const basePaths = new Set(baseSurfaces !== undefined && Object.hasOwn(baseSurfaces, d.subject) ? (baseSurfaces[d.subject]?.paths ?? []) : []);
      const headPaths = headSurfaces !== undefined && Object.hasOwn(headSurfaces, d.subject) ? headSurfaces[d.subject]?.paths : undefined;
      if (headPaths === undefined) return false;
      const added = headPaths.filter((p) => !basePaths.has(p));
      if (added.length === 0 || !added.every(isSafeSurfaceGlob)) return false;
    }
    if ((d.scope === "vocabulary" || d.scope === "review-skill") && d.verdict === "tighter" && d.detail.startsWith("added (")) {
      if (!isStrictlyTighterAddedClasses(d, sides)) return false;
    }
  }
  return true;
}

/** Every path committed between `fromRev` and `toRev` (deletes, both sides of a rename, and submodule gitlink updates), or null when git failed. */
export async function changedBetween(g: Git, top: string, fromRev: string, toRev: string): Promise<string[] | null> {
  if (fromRev === "" || /^-/.test(fromRev) || toRev === "" || /^-/.test(toRev)) return null;
  const r = await run(g, top, ["-c", "core.quotePath=false", "diff", "--name-only", "--no-renames", "-z", "--no-ext-diff", "--ignore-submodules=none", fromRev, toRev, "--"]);
  return ok(r) ? r.stdout.toString("utf8").split("\0").filter((p) => p !== "") : null;
}

function unresolved(what: string, fix: string): never {
  return precondition("gate-monotone-unresolved", what, fix);
}

export interface MonotoneSides {
  readonly top: string;
  readonly fork: string;
  readonly headTip: string;
  readonly base: MonotoneSide;
  readonly head: MonotoneSide;
  readonly changed: ReadonlyArray<string>;
}

function ratchetInvalid(what: string): never {
  return precondition(
    "gate-ratchet-invalid",
    what,
    "Fix the file so it parses (JSON for a ratchet, YAML for eris.yaml), or list only existing repo-relative files under the root manifest's `ratchets:`; a ratchet that cannot be read is never read as unchanged.",
  );
}

/** Drop a leading UTF-8 byte-order mark, which editors may save and neither parser accepts as content. */
const unBom = (t: string): string => (t.charCodeAt(0) === 0xfeff ? t.slice(1) : t);

/** A repo-relative path a ratchet may name: no absolute path, no `..` or `.` segment, no backslash. */
const RATCHET_PATH = /^(?!\/)(?!.*(?:^|\/)\.{1,2}(?:\/|$))(?!.*\\)[^\u0000]+$/;

/** The `ratchets:` list of one side's root manifest, read through `at` (no manifest, or none listed: `[]`). */
async function declaredRatchets(label: string, at: (path: string) => Promise<FileState>): Promise<string[]> {
  const found: { name: ManifestFileName; text: string }[] = [];
  for (const file of MANIFEST_FILES) {
    const state = await at(file);
    if (state.kind === "symlink") return ratchetInvalid(`${file} (${label}) is a symlink; the root ${file} must be a regular file`);
    if (state.kind === "text") found.push({ name: file, text: state.text });
  }
  if (found.length > 1) return ratchetInvalid(`${label}: ${TWO_MANIFESTS}`);
  if (found[0] === undefined) return [];
  const { name, text } = found[0];
  let doc: unknown;
  try {
    doc = parseManifestText(name, text);
  } catch (e) {
    return ratchetInvalid(`${name} (${label}) is ${manifestSyntax(name)}: ${e instanceof Error ? e.message : "parse failed"}`);
  }
  const list = typeof doc === "object" && doc !== null && !Array.isArray(doc) ? (doc as Record<string, unknown>).ratchets : undefined;
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list) || !list.every((p): p is string => typeof p === "string" && RATCHET_PATH.test(p)) || new Set(list).size !== list.length) {
    return ratchetInvalid(`${name} (${label}): ratchets must be a list of unique repo-relative file paths (no absolute path, '.' or '..' segment)`);
  }
  return list;
}

/** One declared ratchet file on one side, parsed. */
function ratchetFile(label: string, path: string, state: FileState): RatchetFile {
  if (state.kind === "absent") return { kind: "absent" };
  if (state.kind === "symlink") return ratchetInvalid(`${path} (${label}) is a symlink; a ratchet must be a regular file`);
  try {
    return { kind: "json", value: JSON.parse(unBom(state.text)) };
  } catch (e) {
    return ratchetInvalid(`${path} (${label}) is not JSON: ${e instanceof Error ? e.message : "parse failed"}`);
  }
}

function decodeSide(label: string, path: string, text: string | null): SurfacesFile | null {
  if (text === null) return null;
  const v = validateSurfacesYaml(text);
  return v.ok ? v.value : surfacesInvalid(`${path} (${label})`, issuesText(v.issues));
}

/** Every ancestor directory prefix of a repo-relative path (`a/b/c` -> `["a", "a/b"]`). */
function ancestorPrefixes(path: string): string[] {
  const parts = posix.normalize(path).split("/").filter(Boolean);
  const out: string[] = [];
  for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join("/"));
  return out;
}

/** Every governance path (registry, vocabularies, registered skill dirs/checklists) and their ancestor directories. */
function governanceTreePaths(registry: string, reg: SurfacesFile | null): { readonly exact: string[]; readonly skills: string[] } {
  const exact = new Set<string>();
  const add = (p: string) => {
    const n = posix.normalize(p);
    if (n === "." || n === "") return;
    for (const dir of ancestorPrefixes(n)) exact.add(dir);
    exact.add(n);
  };
  add(registry);
  if (reg !== null) {
    for (const p of neededPaths(reg)) add(p);
    for (const name of Object.keys(reg.review_skills ?? {})) add(`skills/${name}`);
  }
  return { exact: [...exact].sort(), skills: Object.keys(reg?.review_skills ?? {}).sort() };
}

/**
 * Refuse (`gate-surfaces-invalid`) when `registry`, any vocabulary, any registered skill directory,
 * any file under a registered skill, or any ancestor directory along those paths is a symlink in `rev`.
 * Uses git tree entries only, so standing working-tree differences never trigger false positives.
 */
export async function assertRegularGovernanceTree(
  g: Git,
  top: string,
  rev: string,
  label: string,
  registry: string,
  reg: SurfacesFile | null,
): Promise<void> {
  const { exact, skills } = governanceTreePaths(registry, reg);
  if (exact.length > 0) {
    const ls = await run(g, top, ["ls-tree", "-z", rev, "--", ...exact]);
    if (!ok(ls)) return unresolved(`git ls-tree ${rev} failed`, "Re-run; check 'git ls-tree' works in this checkout.");
    for (const rec of ls.stdout.toString("utf8").split("\0")) {
      if (!rec.startsWith("120000 ") && !rec.startsWith("160000 ")) continue;
      const tab = rec.indexOf("\t");
      const path = tab === -1 ? rec : rec.slice(tab + 1);
      surfacesInvalid(
        `${path} (${label})`,
        rec.startsWith("160000 ") ? "a gitlink/submodule; governance paths and their parent directories must be regular files/directories" : "a symlink; governance paths and their parent directories must not be symlinks",
      );
    }
  }
  for (const name of skills) {
    const ls = await run(g, top, ["ls-tree", "-r", "-z", rev, "--", `skills/${name}`]);
    if (!ok(ls)) return unresolved(`git ls-tree -r ${rev} -- skills/${name} failed`, "Re-run; check 'git ls-tree' works in this checkout.");
    for (const rec of ls.stdout.toString("utf8").split("\0")) {
      if (!rec.startsWith("120000 ") && !rec.startsWith("160000 ")) continue;
      const tab = rec.indexOf("\t");
      const path = tab === -1 ? rec : rec.slice(tab + 1);
      surfacesInvalid(
        `${path} (${label})`,
        rec.startsWith("160000 ") ? "a gitlink/submodule inside a registered review skill; skill files must be regular files" : "a symlink inside a registered review skill; skill files must be regular files",
      );
    }
  }
}

/** True when a filesystem error means the path or a parent segment simply does not exist. */
function isMissingFsError(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** Refuse (`gate-surfaces-invalid`) when any ancestor prefix or review-skill working-tree entry is a symlink or nested git repo. */
function assertRegularWorkingTreeAncestors(top: string, registry: string, reg: SurfacesFile | null): void {
  const dirs = new Set<string>();
  const add = (p: string) => {
    for (const d of ancestorPrefixes(p)) dirs.add(d);
  };
  add(registry);
  if (reg !== null) {
    for (const p of neededPaths(reg)) add(p);
    for (const name of Object.keys(reg.review_skills ?? {})) {
      add(`skills/${name}`);
      dirs.add(`skills/${name}`);
    }
  }
  for (const d of [...dirs].sort()) {
    let isLink = false;
    try {
      isLink = lstatSync(join(top, d)).isSymbolicLink();
    } catch (e) {
      if (!isMissingFsError(e)) unresolved(`cannot stat ${d} (working tree): ${e instanceof Error ? e.message : String(e)}`, "Fix filesystem permissions or symlink loops on governance paths and re-run.");
    }
    if (isLink) {
      surfacesInvalid(`${d} (working tree)`, "a symlink; governance paths and their parent directories must not be symlinks");
    }
    let hasDotGit = false;
    try {
      lstatSync(join(top, d, ".git"));
      hasDotGit = true;
    } catch (e) {
      if (!isMissingFsError(e)) unresolved(`cannot stat ${d}/.git (working tree): ${e instanceof Error ? e.message : String(e)}`, "Fix filesystem permissions on governance paths and re-run.");
    }
    if (hasDotGit) {
      surfacesInvalid(`${d} (working tree)`, "a gitlink/submodule; governance paths and their parent directories must be regular files/directories");
    }
  }
  const walkSkill = (relDir: string, depth: number): void => {
    if (depth > 32) unresolved(`review skill directory ${relDir} (working tree) exceeds maximum nesting depth`, "Flatten nested directories inside the registered review skill and re-run.");
    let entries;
    try {
      entries = readdirSync(join(top, relDir), { withFileTypes: true });
    } catch (e) {
      if (isMissingFsError(e)) return;
      unresolved(`cannot read ${relDir} (working tree): ${e instanceof Error ? e.message : String(e)}`, "Fix filesystem permissions on governance paths and re-run.");
    }
    for (const ent of entries) {
      const rel = `${relDir}/${ent.name}`;
      if (ent.isSymbolicLink()) {
        surfacesInvalid(`${rel} (working tree)`, "a symlink inside a registered review skill; skill files must be regular files");
      }
      if (ent.name === ".git") {
        surfacesInvalid(`${rel} (working tree)`, "a gitlink/submodule inside a registered review skill; skill files must be regular files");
      }
      if (ent.isDirectory()) walkSkill(rel, depth + 1);
    }
  };
  for (const name of Object.keys(reg?.review_skills ?? {}).sort()) {
    walkSkill(`skills/${name}`, 0);
  }
}

/** Refuse (`gate-ratchet-invalid`) when any ancestor directory (or staged ratchet/eris.yaml entry in working-tree mode) is a symlink or gitlink/submodule. */
async function assertRegularRatchetAncestors(g: Git, top: string, rev: string | null, label: string, ratchets: readonly string[]): Promise<void> {
  const dirs = new Set<string>();
  for (const p of ratchets) for (const d of ancestorPrefixes(p)) dirs.add(d);
  const sorted = [...dirs].sort();
  if (rev !== null) {
    if (sorted.length === 0) return;
    const ls = await run(g, top, ["--literal-pathspecs", "ls-tree", "-z", rev, "--", ...sorted]);
    if (!ok(ls)) return unresolved(`git ls-tree ${rev} failed`, "Re-run; check 'git ls-tree' works in this checkout.");
    for (const rec of ls.stdout.toString("utf8").split("\0")) {
      if (!rec.startsWith("120000 ") && !rec.startsWith("160000 ")) continue;
      const tab = rec.indexOf("\t");
      const path = tab === -1 ? rec : rec.slice(tab + 1);
      if (!dirs.has(path)) continue;
      ratchetInvalid(
        `${path} (${label}) is a ${rec.startsWith("160000 ") ? "gitlink/submodule" : "symlink"}; ratchet ancestor directories must not be symlinks or submodules`,
      );
    }
    return;
  }
  const indexTargets = new Set<string>([...MANIFEST_FILES, ...sorted]);
  for (const p of ratchets) {
    const norm = posix.normalize(p);
    if (norm !== "" && norm !== ".") indexTargets.add(norm);
  }
  const sortedTargets = [...indexTargets].sort();
  const ls = await run(g, top, ["--literal-pathspecs", "ls-files", "--stage", "-z", "--", ...sortedTargets]);
  if (!ok(ls)) return unresolved("git ls-files --stage failed", "Re-run; check 'git ls-files' works in this checkout.");
  for (const rec of ls.stdout.toString("utf8").split("\0")) {
    if (!rec.startsWith("120000 ") && !rec.startsWith("160000 ")) continue;
    const tab = rec.indexOf("\t");
    const path = tab === -1 ? rec : rec.slice(tab + 1);
    if (!indexTargets.has(path)) continue;
    ratchetInvalid(
      `${path} (${label}) is a ${rec.startsWith("160000 ") ? "gitlink/submodule" : "symlink"}; ratchet files, the root manifest, and their ancestor directories must not be symlinks or submodules`,
    );
  }
  for (const d of sorted) {
    let isLink = false;
    try {
      isLink = lstatSync(join(top, d)).isSymbolicLink();
    } catch (e) {
      if (!isMissingFsError(e)) unresolved(`cannot stat ${d} (${label}): ${e instanceof Error ? e.message : String(e)}`, "Fix filesystem permissions or symlink loops on ratchet paths and re-run.");
    }
    if (isLink) {
      ratchetInvalid(`${d} (${label}) is a symlink; ratchet ancestor directories must not be symlinks or submodules`);
    }
    let hasDotGit = false;
    try {
      lstatSync(join(top, d, ".git"));
      hasDotGit = true;
    } catch (e) {
      if (!isMissingFsError(e)) unresolved(`cannot stat ${d}/.git (${label}): ${e instanceof Error ? e.message : String(e)}`, "Fix filesystem permissions on ratchet paths and re-run.");
    }
    if (hasDotGit) {
      ratchetInvalid(`${d} (${label}) is a gitlink/submodule; ratchet ancestor directories must not be symlinks or submodules`);
    }
  }
}

/**
 * The merge-base side (blobs at the fork of `base` and `headRev ?? HEAD`) and the head side
 * (committed git tree when `headRev` is supplied, else the working tree) of the registry and every
 * file it points at, plus the changed paths.
 */
export async function readMonotoneSides(input: {
  readonly cwd: string;
  readonly base: string;
  readonly headRev?: string | undefined;
  readonly registry: string;
  readonly registryExplicit?: boolean | undefined;
  readonly g: Git;
}): Promise<MonotoneSides> {
  const { g, headRev } = input;
  const top = await repoRoot(g, input.cwd);
  if (top === null) return unresolved(`${input.cwd} is not inside a git checkout`, "Run gate ci from a checkout of the changed repo.");
  const tip = await revParse(g, input.base, top);
  if (tip === null) return unresolved(`base ${input.base}: does not name a commit in this checkout`, "Check out the PR with fetch-depth: 0 so its base commit is present.");
  const targetRev = headRev ?? "HEAD";
  const headTip = await revParse(g, targetRev, top);
  if (headTip === null) return unresolved(`head ${targetRev}: does not name a commit in this checkout`, "Check out the PR with fetch-depth: 0 so its head commit is present.");
  const at = await forkOf(g, top, tip, headTip);
  if (at.sha === undefined) return unresolved(`base ${input.base}: ${at.why}`, at.fix ?? "Check out the PR with fetch-depth: 0 so its base and head share history.");
  const fork = at.sha;

  const failed = (what: string) => unresolved(what, "Re-run; check 'git status' works in this checkout.");
  const canonicalGitPath = (path: string): string | null => {
    const norm = posix.normalize(path);
    return norm === "" || norm === "." || norm.startsWith("/") || norm.endsWith("/") || norm === ".." || norm.startsWith("../") ? null : norm;
  };
  const atRevBytes = async (rev: string, path: string): Promise<{ readonly kind: "absent" } | { readonly kind: "symlink"; readonly target: string } | { readonly kind: "bytes"; readonly bytes: Buffer }> => {
    const norm = canonicalGitPath(path);
    if (norm === null) return surfacesInvalid(path, "must be a repo-relative path inside the checkout");
    const ls = await run(g, top, ["ls-tree", "-z", rev, "--", norm]);
    if (!ok(ls)) return failed(`git ls-tree ${rev} -- ${norm} failed`);
    const entry = ls.stdout.toString("utf8").split("\0")[0] ?? "";
    if (entry === "") return { kind: "absent" };
    const tab = entry.indexOf("\t");
    if (tab === -1) return failed(`unexpected git ls-tree output for ${norm} (${rev})`);
    const header = entry.slice(0, tab);
    if (!/^(?:100644|100755|120000) blob [0-9a-f]{40,}$/.test(header) || entry.slice(tab + 1) !== norm) {
      return failed(`${norm} (${rev}) is not a regular file`);
    }
    const shownBlob = await run(g, top, ["show", `${rev}:${norm}`]);
    if (!ok(shownBlob)) return failed(`git show ${rev}:${norm} failed`);
    return header.startsWith("120000 ") ? { kind: "symlink", target: shownBlob.stdout.toString("utf8") } : { kind: "bytes", bytes: shownBlob.stdout };
  };
  const atRev = async (rev: string, path: string): Promise<FileState> => {
    const r = await atRevBytes(rev, path);
    return r.kind === "bytes" ? { kind: "text", text: r.bytes.toString("utf8") } : r;
  };
  const atBase = (path: string): Promise<FileState> => atRev(fork, path);
  const atWorktreeBytes = (path: string): { readonly kind: "absent" } | { readonly kind: "symlink"; readonly target: string } | { readonly kind: "bytes"; readonly bytes: Buffer } => {
    const norm = canonicalGitPath(path);
    if (norm === null) return surfacesInvalid(path, "must be a repo-relative path inside the checkout");
    const abs = join(top, norm);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(abs);
    } catch (e) {
      if (isMissingFsError(e)) return { kind: "absent" };
      return failed(`cannot stat ${norm} (working tree): ${e instanceof Error ? e.message : String(e)}`);
    }
    if (st.isSymbolicLink()) {
      try {
        return { kind: "symlink", target: readlinkSync(abs) };
      } catch (e) {
        if (isMissingFsError(e)) return { kind: "absent" };
        return failed(`cannot read symlink ${norm} (working tree): ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (!st.isFile()) return failed(`${norm} (working tree) is not a regular file`);
    try {
      return { kind: "bytes", bytes: readFileSync(abs) };
    } catch (e) {
      if (isMissingFsError(e)) return { kind: "absent" };
      return failed(`cannot read ${norm} (working tree): ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const atWorktree = (path: string): FileState => {
    const r = atWorktreeBytes(path);
    return r.kind === "bytes" ? { kind: "text", text: r.bytes.toString("utf8") } : r;
  };
  const headLabel = headRev ?? "working tree";
  const atHead = async (path: string): Promise<FileState> => (headRev !== undefined ? atRev(headRev, path) : atWorktree(path));

  const assertRegularIndex = async (reg: SurfacesFile | null): Promise<void> => {
    const { exact, skills } = governanceTreePaths(input.registry, reg);
    if (exact.length > 0) {
      const exactSet = new Set(exact);
      const ls = await run(g, top, ["--literal-pathspecs", "ls-files", "--stage", "-z", "--", ...exact]);
      if (!ok(ls)) return unresolved("git ls-files --stage failed", "Re-run; check 'git ls-files' works in this checkout.");
      for (const rec of ls.stdout.toString("utf8").split("\0")) {
        if (!rec.startsWith("120000 ") && !rec.startsWith("160000 ")) continue;
        const tab = rec.indexOf("\t");
        const path = tab === -1 ? rec : rec.slice(tab + 1);
        if (!exactSet.has(path)) continue;
        surfacesInvalid(
          `${path} (${headLabel})`,
          rec.startsWith("160000 ") ? "a gitlink/submodule; governance paths and their parent directories must be regular files/directories" : "a symlink; governance paths and their parent directories must not be symlinks",
        );
      }
    }
    for (const name of skills) {
      const ls = await run(g, top, ["--literal-pathspecs", "ls-files", "--stage", "-z", "--", `skills/${name}`]);
      if (!ok(ls)) return unresolved(`git ls-files --stage -- skills/${name} failed`, "Re-run; check 'git ls-files' works in this checkout.");
      for (const rec of ls.stdout.toString("utf8").split("\0")) {
        if (!rec.startsWith("120000 ") && !rec.startsWith("160000 ")) continue;
        const tab = rec.indexOf("\t");
        const path = tab === -1 ? rec : rec.slice(tab + 1);
        surfacesInvalid(
          `${path} (${headLabel})`,
          rec.startsWith("160000 ") ? "a gitlink/submodule inside a registered review skill; skill files must be regular files" : "a symlink inside a registered review skill; skill files must be regular files",
        );
      }
    }
  };

  if (canonicalGitPath(input.registry) === null) return surfacesInvalid(input.registry, "must be a repo-relative path inside the checkout");
  await assertRegularGovernanceTree(g, top, fork, "merge-base", input.registry, null);
  if (headRev !== undefined) await assertRegularGovernanceTree(g, top, headRev, headLabel, input.registry, null);
  else {
    await assertRegularIndex(null);
    assertRegularWorkingTreeAncestors(top, input.registry, null);
  }
  const regBase = await atBase(input.registry);
  const regHead = await atHead(input.registry);
  if (regBase.kind === "symlink" || regHead.kind === "symlink") return surfacesInvalid(input.registry, "a symlink; the registry must be a regular file");
  if (input.registryExplicit === true && regBase.kind === "absent" && regHead.kind === "absent") {
    surfacesInvalid(input.registry, `does not exist in merge-base or ${headLabel} (explicit --registry must name a file)`);
  }
  const baseReg = decodeSide("merge-base", input.registry, regBase.kind === "text" ? regBase.text : null);
  const headReg = decodeSide(headLabel, input.registry, regHead.kind === "text" ? regHead.text : null);

  if (baseReg !== null) await assertRegularGovernanceTree(g, top, fork, "merge-base", input.registry, baseReg);
  if (headReg !== null) {
    if (headRev !== undefined) await assertRegularGovernanceTree(g, top, headRev, headLabel, input.registry, headReg);
    else {
      await assertRegularIndex(headReg);
      assertRegularWorkingTreeAncestors(top, input.registry, headReg);
    }
  }

  const paths = [...new Set([...neededPaths(baseReg), ...neededPaths(headReg)])].sort();
  const baseFiles = new Map<string, FileState>();
  const headFiles = new Map<string, FileState>();
  for (const p of paths) {
    const bf = await atBase(p);
    const hf = await atHead(p);
    if (bf.kind === "symlink") surfacesInvalid(`${p} (merge-base)`, "a symlink; governance paths must be regular files");
    if (hf.kind === "symlink") surfacesInvalid(`${p} (${headLabel})`, "a symlink; governance paths must be regular files");
    baseFiles.set(p, bf);
    headFiles.set(p, hf);
  }
  const declaredBase = await declaredRatchets("merge-base", atBase);
  const declaredHead = await declaredRatchets(headLabel, atHead);
  const allRatchets = [...new Set([...declaredBase, ...declaredHead])].sort();
  await assertRegularRatchetAncestors(g, top, fork, "merge-base", allRatchets);
  await assertRegularRatchetAncestors(g, top, headRev ?? null, headLabel, allRatchets);
  const ratchetBase = new Map<string, RatchetFile>();
  const ratchetHead = new Map<string, RatchetFile>();
  for (const p of allRatchets) {
    const b = ratchetFile("merge-base", p, await atBase(p));
    const h = ratchetFile(headLabel, p, await atHead(p));
    if (declaredBase.includes(p) && declaredHead.includes(p) && b.kind === "absent" && h.kind === "absent") {
      return ratchetInvalid(`${p} is declared under the root manifest's ratchets: but exists on neither side`);
    }
    ratchetBase.set(p, b);
    ratchetHead.set(p, h);
  }
  const ratchets = (declared: string[], files: Map<string, RatchetFile>): RatchetSide => ({ declared, files });

  let changed: string[];
  if (headRev !== undefined) {
    const committed = await changedBetween(g, top, fork, headRev);
    if (committed === null) return failed("git could not list the changes");
    changed = [...new Set(committed)].sort();
  } else {
    const tracked = await changedPaths(g, top, fork);
    const untracked = await untrackedFiles(g, top);
    if (tracked === null || untracked === null) return failed("git could not list the changes");
    changed = [...new Set([...tracked, ...untracked])].sort();
  }
  const skills = [...new Set([...Object.keys(baseReg?.review_skills ?? {}), ...Object.keys(headReg?.review_skills ?? {})])];
  const digests = new Map<string, string>();
  for (const p of changed.filter((c) => skills.some((s) => inSkillDir(c, s)))) {
    const f = headRev !== undefined ? await atRevBytes(headRev, p) : atWorktreeBytes(p);
    digests.set(p, f.kind === "bytes" ? contentTag(f.bytes) : contentTag(f));
  }
  return {
    top,
    fork,
    headTip,
    base: { registry: baseReg, files: baseFiles, ratchets: ratchets(declaredBase, ratchetBase) },
    head: { registry: headReg, files: headFiles, digests, ratchets: ratchets(declaredHead, ratchetHead) },
    changed,
  };
}

/** Uncommitted working-tree edits or untracked files (gitignored included) on any monotone-governed path (registry, vocabularies, review skills, eris.yaml, ratchets). */
async function dirtyMonotoneGoverned(g: Git, sides: MonotoneSides, registry: string): Promise<string[]> {
  const dirtyTree = await changedPaths(g, sides.top, "HEAD");
  const untracked = await untrackedFiles(g, sides.top);
  if (dirtyTree === null || untracked === null) {
    return unresolved("git could not check working tree against HEAD", "Re-run; check 'git status' works in this checkout.");
  }
  const exact = new Set<string>([
    posix.normalize(registry),
    ...MANIFEST_FILES,
    ...neededPaths(sides.base.registry).map((p) => posix.normalize(p)),
    ...neededPaths(sides.head.registry).map((p) => posix.normalize(p)),
    ...(sides.base.ratchets?.declared ?? []).map((p) => posix.normalize(p)),
    ...(sides.head.ratchets?.declared ?? []).map((p) => posix.normalize(p)),
  ]);
  const skills = [...new Set([...Object.keys(sides.base.registry?.review_skills ?? {}), ...Object.keys(sides.head.registry?.review_skills ?? {})])];
  const targets = [...exact, ...skills.map((s) => `skills/${s}`)];
  let ignoredUntracked: string[] = [];
  if (targets.length > 0) {
    const r = await run(g, sides.top, ["--literal-pathspecs", "ls-files", "--others", "-z", "--", ...targets]);
    if (!ok(r)) return unresolved("git could not check ignored untracked governance files", "Re-run; check 'git ls-files' works in this checkout.");
    ignoredUntracked = r.stdout.toString("utf8").split("\0").filter((p) => p !== "");
  }
  const dirty = [...new Set([...dirtyTree, ...untracked, ...ignoredUntracked])].sort();
  return dirty.filter((p) => exact.has(p) || skills.some((s) => inSkillDir(p, s)));
}

/**
 * The monotone verdict: print every changed row, pass when none widens, or when `issue`'s human
 * `surface-widen` receipt is head-bound and carries every wider row verbatim (and in working-tree
 * mode, all governance edits are committed at `HEAD`); else stop with `gate-monotone-wider`.
 */
export async function judgeMonotone(input: {
  readonly cwd: string;
  readonly base: string;
  readonly headRev?: string | undefined;
  readonly registry: string;
  readonly registryExplicit?: boolean | undefined;
  readonly issue?: string | undefined;
  readonly g: Git;
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  readonly signoff?: ((issue: string, head: { readonly headSha: string; readonly base: string }) => Promise<Signoff>) | undefined;
}): Promise<void> {
  const sides = await readMonotoneSides(input);
  const changed = classifyMonotone(sides.base, sides.head, sides.changed).filter((d) => d.verdict !== "same");
  for (const d of changed) input.out(rowLine(d));
  const wider = changed.filter((d) => d.verdict === "wider");
  input.err(`monotone: ${changed.length - wider.length} tighter, ${wider.length} wider (against ${sides.fork.slice(0, 12)})`);
  if (wider.length === 0) return;
  const safeIssue = input.issue !== undefined && doorSignoffScope(SURFACE_WIDEN, input.issue) !== null ? input.issue : undefined;
  let gap = "no --issue";
  if (input.issue !== undefined && input.signoff !== undefined) {
    const dirty = input.headRev === undefined ? await dirtyMonotoneGoverned(input.g, sides, input.registry) : [];
    if (dirty.length > 0) {
      gap = `working tree has uncommitted governance change(s) (${dirty.join(", ")}); commit them before approving with surface-widen`;
    } else {
      const s = await input.signoff(input.issue, { headSha: sides.headTip, base: input.base });
      const missed = s.why === null && s.bytes !== undefined ? uncovered(wider, new TextDecoder().decode(s.bytes)) : wider;
      const issueLabel = safeIssue ?? "<KEY>";
      if (s.why === null && missed.length === 0) {
        input.err(`WARN monotone: ${wider.length} wider row(s) approved by ${issueLabel}'s surface-widen receipt (human grant)`);
        return;
      }
      gap = s.why !== null ? `${issueLabel}'s surface-widen receipt: ${s.why}` : `${issueLabel}'s surface-widen artifact lacks ${missed.length} wider row(s)`;
    }
  }
  const cmds = doorSignoffMandateCommands({
    gate: SURFACE_WIDEN,
    issue: safeIssue ?? "<KEY>",
    door: SURFACE_WIDEN,
    verdict: "PASS",
    artifact: "<that file>",
  });
  precondition(
    "gate-monotone-wider",
    `${wider.length} dimension(s) widen the surface bar (${gap}): ${named(wider, "; ")}`,
    "Tighten instead, or have a human approve the widening:\n" +
      "  save the '@monotone' rows this run printed, without the '@monotone<TAB>' prefix, to a file, then commit and push it;\n" +
      `  under Mandate / past prose cutover: ${cmds.requestCmd}\n` +
      `  ${cmds.recordCmd}\n` +
      '  (or before prose cutover: --authorized "<name> asked: <request>"; a doctrine: grant never approves a widening);\n' +
      "  then re-run the check.",
  );
}
