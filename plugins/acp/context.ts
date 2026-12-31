/**
 * context.ts — what a prompt is answered under: the doctrine in force for the session's directory,
 * its work profiles, the registered surfaces the change crosses, and whether anyone is signed in.
 *
 * Invariants:
 *  - nothing here pulls: the org's tree is read as it was pulled, and the gateway is asked only when the
 *    org holds a floor or an override that may govern the session. Signed in means a login on this
 *    machine resolves;
 *  - the doctrine is the first of `--doctrine`, the org's pulled tree, `doctrine.md` at the repository
 *    root, the built-in defaults. One that exists and does not read is `acp-doctrine-invalid`, never
 *    skipped for the next;
 *  - a `.claude/surfaces.yml` that does not validate escalates: which surfaces a change crosses is then
 *    unknown.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { ErisError, fn } from "@sibylline-labs/hera/cli";
import {
  activePosture,
  BUILTIN_PROFILES,
  citePosture,
  type ContractFailure,
  type GateDoctrinePolicy,
  type GateProfile,
  invalidDoctrine,
  issuesText,
  matchSurfaces,
  readDoctrineFile,
  readProfiles,
  type SurfacesFile,
  validateSurfacesYaml,
} from "eris/gates-contract";
import { readYaksFileConfig, repoRoot, resolveOrgBearer, resolveOrgSelectionSync, resolveUrl, runGit, selectOrgConfig, type GitCtx, statusPorcelain, type VerbContext } from "../../src/cli/gateway";
import type { AcpDefaults } from "./index";

export interface ContextInput {
  readonly ctx: VerbContext;
  readonly defaults: AcpDefaults;
  readonly git: GitCtx;
  readonly home: string;
  /** The session's directory. */
  readonly cwd: string;
  readonly doctrineFlag?: string | undefined;
  /** The issue the session works, once a prompt has named it. */
  readonly issue?: string | undefined;
}

export interface SessionContext {
  /** The posture's citation, or what stands in for one. */
  readonly doctrine: string;
  readonly policy: GateDoctrinePolicy | null;
  readonly profiles: Readonly<Record<string, GateProfile>>;
  /** The repository's registered surfaces; null when it registers none. */
  readonly surfaces: SurfacesFile | null;
  /** Why `.claude/surfaces.yml` could not be read, when it could not. */
  readonly surfacesProblem: string | null;
  /** Repository-relative paths that differ from the branch point, untracked files included. */
  readonly changed: ReadonlyArray<string>;
}

const invalid = (f: ContractFailure): ErisError =>
  ErisError.precondition("acp-doctrine-invalid", { what: `${f.slug}: ${f.what}`, fix: f.fix, docs: "docs/ERRORS.md#acp-doctrine-invalid" });

export interface LoginState {
  readonly signedIn: boolean;
  /** Configured gateway URL (`undefined` when unconfigured standalone default; `null` when config/org selection failed and must fail closed). */
  readonly gatewayUrl: string | null | undefined;
}

/** Resolve login state and the configured gateway URL for `cwd` (`resolveOrgBearer` when signed in, else `resolveUrl`; config/org-selection failures return `gatewayUrl: null` to fail closed). Reads local config/env only. */
export const resolveLogin = fn("Acp.resolveLogin")(function* (env: VerbContext["env"], home: string, cwd: string): Effect.fn.Return<LoginState> {
  const envCopy = { ...env };
  const bearer = yield* Effect.promise(() => resolveOrgBearer({ home, env: envCopy, cwd, surface: "tracker" }));
  if (!("reason" in bearer)) return { signedIn: true, gatewayUrl: bearer.value.url };
  const file = yield* Effect.promise(() => readYaksFileConfig(home));
  if ("reason" in file) return { signedIn: false, gatewayUrl: null };
  const selection = resolveOrgSelectionSync(envCopy, cwd, home, { surface: "tracker" });
  if ("reason" in selection) return { signedIn: false, gatewayUrl: null };
  const selected = selectOrgConfig(file.value, selection.value, envCopy);
  if ("reason" in selected) return { signedIn: false, gatewayUrl: null };
  return { signedIn: false, gatewayUrl: resolveUrl(selected.value.config, envCopy).value };
});

/** Whether a login on this machine resolves for `cwd`. Reads the credentials file only. */
export const signedIn = fn("Acp.signedIn")(function* (env: VerbContext["env"], home: string, cwd: string) {
  return (yield* resolveLogin(env, home, cwd)).signedIn;
});

const policyFiles = fn("Acp.policyFiles")(function* (input: ContextInput, root: string) {
  if (input.doctrineFlag !== undefined) return { doctrine: input.doctrineFlag, profiles: undefined, named: true };
  const pulled = input.defaults.pulled === undefined ? null : yield* Effect.promise(() => input.defaults.pulled!(input.ctx, { cwd: input.cwd, home: input.home, issue: input.issue }));
  if (pulled !== null && !pulled.ok) return yield* invalid(pulled.failure);
  if (pulled !== null && pulled.value !== null) return { doctrine: pulled.value.doctrineFile, profiles: pulled.value.profilesFile, named: true };
  return { doctrine: join(root, "doctrine.md"), profiles: undefined, named: false };
});

/** The doctrine and profiles in force for a directory. */
export const loadDoctrine = fn("Acp.loadDoctrine")(function* (input: ContextInput, root: string) {
  const files = yield* policyFiles(input, root);
  const read = readDoctrineFile(files.doctrine);
  if (!read.ok) return yield* invalid(read.failure);
  if (read.value === null) {
    if (files.named) return yield* ErisError.precondition("acp-doctrine-invalid", { what: `${files.doctrine}: no such file`, fix: "Pass --doctrine a doctrine file, or leave it out.", docs: "docs/ERRORS.md#acp-doctrine-invalid" });
    return { doctrine: "built-in defaults", policy: null, profiles: BUILTIN_PROFILES };
  }
  const problem = invalidDoctrine(files.doctrine, read.value);
  if (problem !== null) return yield* invalid(problem);
  const profiles = readProfiles(files.profiles);
  if (!profiles.ok) return yield* invalid(profiles.failure);
  const posture = activePosture(read.value);
  return { doctrine: posture === undefined ? "no active posture" : citePosture(posture), policy: posture?.policy ?? null, profiles: profiles.value };
});

const BASES = ["origin/HEAD", "origin/main", "origin/master"] as const;

/** The paths changed since the branch point; empty outside a repository. */
const changedPaths = fn("Acp.changedPaths")(function* (git: GitCtx, root: string) {
  const out = new Set<string>();
  for (const base of BASES) {
    const r = yield* Effect.promise(() => runGit(git, root, ["-c", "core.quotePath=false", "diff", "--name-only", "--no-renames", `${base}...HEAD`]));
    if (r.kind !== "ok") continue;
    for (const p of r.stdout.toString("utf8").split("\n")) if (p !== "") out.add(p);
    break;
  }
  // `XY path`, or `XY old -> new` for a rename: both sides changed.
  for (const line of (yield* statusPorcelain(git, root)) ?? []) for (const p of line.slice(3).split(" -> ")) out.add(p);
  return [...out].sort();
});

function readSurfaces(root: string): Pick<SessionContext, "surfaces" | "surfacesProblem"> {
  const file = join(root, ".claude", "surfaces.yml");
  if (!existsSync(file)) return { surfaces: null, surfacesProblem: null };
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return { surfaces: null, surfacesProblem: "unreadable" };
  }
  const r = validateSurfacesYaml(text);
  return r.ok ? { surfaces: r.value, surfacesProblem: null } : { surfaces: null, surfacesProblem: issuesText(r.issues) };
}

/** Everything a prompt in `input.cwd` is answered under. */
export const loadContext = fn("Acp.loadContext")(function* (input: ContextInput) {
  const root = yield* repoRoot(input.git, input.cwd);
  const doctrine = yield* loadDoctrine(input, root ?? input.cwd);
  const surfaces = root === null ? { surfaces: null, surfacesProblem: null } : readSurfaces(root);
  const changed = root === null || surfaces.surfaces === null ? [] : yield* changedPaths(input.git, root);
  return { ...doctrine, ...surfaces, changed } satisfies SessionContext;
});

/**
 * Why this work is escalated, or null. Crossing a registered surface holds the posture's
 * `one-way-door` trigger: a change nobody has classified is read as one-way, as a merge reads it.
 */
export function escalation(c: SessionContext, mentioned: ReadonlyArray<string>): string | null {
  if (!(c.policy?.escalate_on ?? ["one-way-door"]).includes("one-way-door")) return null;
  if (c.surfacesProblem !== null) return `.claude/surfaces.yml does not read (${c.surfacesProblem}), so the surfaces this crosses are unknown`;
  if (c.surfaces === null) return null;
  const crossed = matchSurfaces(c.surfaces, [...c.changed, ...mentioned]).map((s) => s.name);
  return crossed.length === 0 ? null : `crosses the registered surface${crossed.length === 1 ? "" : "s"} ${crossed.join(", ")}`;
}
