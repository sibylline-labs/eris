/**
 * remediate.ts — judging a doctrine remediation loop in `eris gate check`: pure state machine and
 * row grader live in `eris/gates-contract`, this module adds `gitSurfaceBar` (git diff check).
 */

import { posix } from "node:path";
import {
  type DatedReport,
  type Finding,
  handOffStands,
  inSkillDir,
  independence,
  latestReport,
  neededPaths,
  REMEDIATE_GATE,
  type RemediateRow,
  remediateRow,
  remediationSpan,
  type RemediationState,
  type RemediationStateOptions,
  reportsOf,
  ReviewReportLike,
  ROUND_EVIDENCE,
  type Round,
  RoundRecord,
  roundOf,
  stateOf,
  type SurfaceBar,
  type SurfacesFile,
  validateSurfacesYaml,
  WIDER_PATH,
} from "eris/gates-contract";
import { type Git, ok } from "./git";

export {
  type DatedReport,
  type Finding,
  handOffStands,
  independence,
  latestReport,
  REMEDIATE_GATE,
  type RemediateRow,
  remediateRow,
  remediationSpan,
  type RemediationState,
  type RemediationStateOptions,
  reportsOf,
  ReviewReportLike,
  ROUND_EVIDENCE,
  type Round,
  RoundRecord,
  roundOf,
  stateOf,
  type SurfaceBar,
  WIDER_PATH,
};

const HEX_SHA = /^[0-9a-f]{7,64}$/i;
const REGISTRY_CONTROL = /[\u0000-\u001f\u007f]/;
const DEFAULT_REGISTRY = ".claude/surfaces.yml";

export interface GitSurfaceBarOptions {
  /** Repo-relative surfaces registry path (default `.claude/surfaces.yml`). */
  readonly registry?: string | undefined;
}

/** Normalize a safe repo-relative POSIX registry path, or null when escaping, absolute, trailing-slashed, or malformed. */
function normalizeRegistryPath(raw: string): string | null {
  if (raw === "" || raw.startsWith("/") || raw.endsWith("/") || raw.includes("\\") || REGISTRY_CONTROL.test(raw)) return null;
  if (raw.split("/").some((seg) => seg === "..")) return null;
  const norm = posix.normalize(raw);
  if (norm === "" || norm === "." || norm === ".." || norm.startsWith("../") || norm.startsWith("/") || norm.endsWith("/") || /^-/.test(norm)) return null;
  return norm;
}

function pathAncestors(normPath: string): string[] {
  const parts = normPath.split("/").filter(Boolean);
  const out: string[] = [];
  for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join("/"));
  return out;
}

type RegRead = { readonly kind: "ok"; readonly reg: SurfacesFile | null } | { readonly kind: "fail"; readonly why: string };

/** Read and validate the configured registry blob at `rev`, failing closed on symlinks, gitlinks, non-files, or invalid YAML. */
async function readRegistryAt(g: Git, top: string, rev: string, normRegistry: string): Promise<RegRead> {
  const exact = [...pathAncestors(normRegistry), normRegistry];
  const ls = await g.run(["git", "-C", top, "ls-tree", "-z", "--full-tree", rev, "--", ...exact], { timeoutMs: 30_000 });
  if (!ok(ls)) return { kind: "fail", why: `git ls-tree ${rev.slice(0, 12)} -- ${normRegistry} failed in ${top}` };
  let isBlob = false;
  for (const rec of ls.stdout.toString("utf8").split("\0")) {
    if (rec === "") continue;
    if (rec.startsWith("120000 ") || rec.startsWith("160000 ")) {
      return { kind: "fail", why: `${normRegistry} (or an ancestor) is a symlink or gitlink at ${rev.slice(0, 12)}` };
    }
    const tab = rec.indexOf("\t");
    if (tab !== -1 && rec.slice(tab + 1) === normRegistry) {
      if (!rec.slice(0, tab).includes(" blob ")) {
        return { kind: "fail", why: `${normRegistry} is not a regular file at ${rev.slice(0, 12)}` };
      }
      isBlob = true;
    }
  }
  if (!isBlob) return { kind: "ok", reg: null };
  const shown = await g.run(["git", "-C", top, "show", `${rev}:${normRegistry}`], { timeoutMs: 30_000 });
  if (!ok(shown)) return { kind: "fail", why: `git show ${rev.slice(0, 12)}:${normRegistry} failed in ${top}` };
  const validated = validateSurfacesYaml(shown.stdout.toString("utf8"));
  if (!validated.ok) return { kind: "fail", why: `${normRegistry} is invalid at ${rev.slice(0, 12)}` };
  return { kind: "ok", reg: validated.value };
}

/**
 * The conservative bar: any change to `.claude/surfaces.yml`, `gates.yaml`, `.gates/jwks.json`,
 * surface vocabularies, review/audit skill directories, or the configured `--registry` (and its
 * declared `class_taxonomy` / `review_skills` paths) between the span's ends needs a human,
 * whichever dimension it changes. A diff or registry read git cannot compute fails closed.
 */
export function gitSurfaceBar(g: Git, cwd: string, options?: GitSurfaceBarOptions): SurfaceBar {
  const rawRegistry = options?.registry ?? DEFAULT_REGISTRY;
  return {
    wider: async (span) => {
      const fail = [`git diff ${span.base.slice(0, 12)}..${span.head.slice(0, 12)} failed in ${cwd}; a human signs the remediation diff`];
      const normRegistry = normalizeRegistryPath(rawRegistry);
      if (normRegistry === null) return [`invalid --registry path ${rawRegistry}; a human signs the remediation diff`];
      if (!HEX_SHA.test(span.base) || !HEX_SHA.test(span.head)) return fail;
      const topRes = await g.run(["git", "-C", cwd, "rev-parse", "--show-toplevel"], { timeoutMs: 30_000 });
      const top = ok(topRes) ? topRes.stdout.toString("utf8").trim() : "";
      if (top === "") return fail;
      const res = await g.run(
        [
          "git",
          "-C",
          top,
          "-c",
          "core.quotePath=false",
          "-c",
          "diff.relative=false",
          "diff",
          "--name-only",
          "--no-renames",
          "-z",
          "--no-ext-diff",
          "--ignore-submodules=none",
          `${span.base}..${span.head}`,
          "--",
        ],
        { timeoutMs: 30_000 },
      );
      if (!ok(res)) return fail;
      const changed = res.stdout
        .toString("utf8")
        .split("\0")
        .filter((p) => p !== "");
      if (changed.length === 0) return [];
      const [baseReg, headReg] = await Promise.all([
        readRegistryAt(g, top, span.base, normRegistry),
        readRegistryAt(g, top, span.head, normRegistry),
      ]);
      const governedExact = new Set<string>([normRegistry]);
      const governedSkills = new Set<string>();
      for (const read of [baseReg, headReg]) {
        if (read.kind !== "ok" || read.reg === null) continue;
        for (const p of neededPaths(read.reg)) governedExact.add(posix.normalize(p));
        for (const skill of Object.keys(read.reg.review_skills ?? {})) governedSkills.add(skill);
      }
      const skills = [...governedSkills];
      const hits = changed.filter((p) => WIDER_PATH.test(p) || governedExact.has(p) || skills.some((s) => inSkillDir(p, s)));
      if (hits.length > 0) return hits;
      if (baseReg.kind === "fail") return [`${baseReg.why}; a human signs the remediation diff`];
      if (headReg.kind === "fail") return [`${headReg.why}; a human signs the remediation diff`];
      return [];
    },
  };
}
