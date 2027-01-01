/**
 * tier-one.ts — whether a doctrine posture may turn a review off for this change. A posture's `off` on a
 * gate in `TIER_ONE_GATES` holds only for a change shown to touch no tier-1 surface, so `gate check`
 * asks here before it skips one, and before it accepts a skip a posture granted earlier.
 *
 * Invariants:
 *  - The mechanism is held, never a posture's name: every posture is judged alike.
 *  - The registry is read at the merge-base, the base's tip and the head, so a branch cannot unregister the
 *    surface it changes. The head's can only add a crossing: one the base lacks never clears a change.
 *  - An estate (a root `eris.config.ts`, `eris.yaml` or `pragma.ts` on any of those sides) whose base has no
 *    registry cannot say what is tier-1, so its changes are held, all but gate notes and the registry itself.
 *    A repo that is no estate is not.
 *  - What cannot be read is held: no checkout, no base, a git failure, a registry that does not decode, a
 *    registry the caller names that no side has.
 *  - Without an explicit head both the commits and the working tree count, so neither hides the other.
 *  - A registry the caller names is read beside the default one, never in its place.
 *  - No committed change is not held (a merged branch, a run that edits no file), but it is `empty`, never
 *    clear: it proves nothing about a branch checked from somewhere else, and the caller says so.
 */

import { posix } from "node:path";
import * as Effect from "effect/Effect";
import { fn } from "@sibylline-labs/hera/cli";
import type { SurfacesFile } from "eris/gates-contract";
import { targetRoot } from "./artifact";
import type { CheckInput } from "./check";
import { defaultTip } from "./contained";
import { GateFailure } from "./failure";
import { changedPaths, forkOf, type Git, NOTE_PREFIX, ok, repoRoot, revParse, run, untrackedFiles } from "./git";
import { changedBetween } from "./monotone";
import { matchSurfaces } from "./registry";
import { registryAt } from "./unlock";

/** The gates no posture may turn off on a tier-1 change. */
export const TIER_ONE_GATES: ReadonlyArray<string> = ["plan-review", "adversarial-review"];

const DEFAULT_REGISTRY = ".claude/surfaces.yml";
const ESTATE_FILES = ["eris.config.ts", "eris.yaml", "pragma.ts"] as const;
const SHOWN = 3;

/**
 * Why the two reviews cannot be turned off for a change: it touches a registered surface, its base and head have
 * several merge-bases (`ambiguous`: one of them may show a crossing another hides), nothing says which paths are
 * tier-1, or it cannot be read. `empty` holds nothing.
 */
export interface TierOneHold {
  readonly kind: "crossed" | "ambiguous" | "unregistered" | "unread" | "empty";
  readonly why: string;
}

/** A path as one printable word group: a file name's newline must not start a line of the failure block. */
const shown = (path: string): string => path.replace(/[\x00-\x1f\x7f]+/g, " ");

const held = (why: string): TierOneHold => ({ kind: "unread", why });

/** The first estate file in `rev`'s root, or null; throws when git cannot list it. */
async function estateFileAt(g: Git, top: string, rev: string): Promise<string | null> {
  const r = await run(g, top, ["ls-tree", "--name-only", rev, "--", ...ESTATE_FILES]);
  if (!ok(r)) throw new Error(`git could not list the root of ${rev.slice(0, 12)}`);
  return r.stdout.toString("utf8").split("\n").find((l) => l !== "") ?? null;
}

interface RegistryRead {
  readonly path: string;
  readonly file: SurfacesFile;
}

/** Every registry `paths` name at `revs`, and why each one that is there could not be read: a crossing the others prove still counts. */
async function registriesAt(g: Git, top: string, revs: ReadonlyArray<string>, paths: ReadonlyArray<string>): Promise<{ readonly read: RegistryRead[]; readonly failed: unknown[] }> {
  const reads = await Promise.allSettled([...new Set(revs)].flatMap((rev) => paths.map(async (path) => ({ path, file: await registryAt(g, top, rev, path) }))));
  return {
    read: reads.flatMap((r) => (r.status === "fulfilled" && r.value.file !== null ? [{ path: r.value.path, file: r.value.file }] : [])),
    failed: reads.flatMap((r) => (r.status === "rejected" ? [r.reason] : [])),
  };
}

/** The registered surfaces `changed` touches under `registries`, or null for none. */
function crossing(registries: ReadonlyArray<RegistryRead>, changed: ReadonlyArray<string>): TierOneHold | null {
  const hits = registries.flatMap((r) => matchSurfaces(r.file, changed));
  if (hits.length === 0) return null;
  const names = [...new Set(hits.map((h) => h.name))].sort();
  const files = [...new Set(hits.flatMap((h) => h.matched_files))].sort();
  return { kind: "crossed", why: `the change touches registered surface(s) ${names.join(", ")} (${files.slice(0, SHOWN).map(shown).join(", ")}${files.length > SHOWN ? ", ..." : ""})` };
}

async function readHold(input: Pick<CheckInput, "g" | "cwd" | "head" | "registry">): Promise<TierOneHold | null> {
  const { g, cwd, head } = input;
  const registry = posix.normalize(input.registry ?? DEFAULT_REGISTRY);
  const top = head?.repo === undefined ? await repoRoot(g, cwd) : await targetRoot(g, cwd, head.repo);
  if (top === null) return held(head?.repo === undefined ? `${cwd} is not a git checkout, so the change cannot be read` : `there is no checkout of ${head.repo} to read the change from`);
  const tip = head?.base === undefined ? await defaultTip(g, top) : await revParse(g, head.base, top);
  if (tip === null) return held(head?.base === undefined ? "origin's default branch is not known here; pass --base" : `base ${head.base} names no commit in this checkout`);
  const at = await revParse(g, head?.headSha ?? "HEAD", top);
  if (at === null) return held(`${head?.headSha ?? "HEAD"} names no commit in this checkout`);
  const left = await forkOf(g, top, tip, at);
  if (left.sha === undefined) return left.fix === undefined ? held(`the base ${left.why} in this checkout`) : { kind: "ambiguous", why: `the base ${left.why}: merge the base into the branch` };
  const fork = left.sha;

  const [committed, ...uncommitted] = await Promise.all([changedBetween(g, top, fork, at), ...(head?.headSha !== undefined ? [] : [changedPaths(g, top, fork), untrackedFiles(g, top)])]);
  if (committed === undefined || committed === null || uncommitted.some((l) => l === null)) return held("git could not list what the change touches");
  const changed = [...new Set([...committed, ...uncommitted.flatMap((l) => l ?? [])])];

  // A crossing any registry proves comes before a failure to read another: a broken copy must not mask it.
  const paths = [...new Set([DEFAULT_REGISTRY, registry])];
  const [onBase, onHead] = await Promise.all([registriesAt(g, top, [fork, tip], paths), registriesAt(g, top, [at], paths)]);
  const [base, added] = [onBase.read, onHead.read];
  const crossed = crossing(base, changed) ?? crossing(added, changed);
  if (crossed !== null) return crossed;
  const failed = [...onBase.failed, ...onHead.failed];
  if (failed.length > 0) throw failed[0];
  if (registry !== DEFAULT_REGISTRY && ![...base, ...added].some((r) => r.path === registry)) return held(`--registry ${shown(registry)} names no file on the base or the head`);

  const unseen: TierOneHold | null =
    committed.length > 0 ? null : { kind: "empty", why: `no committed change from the base is seen at ${at.slice(0, 12)}; check from the change's own branch, or pass --head-sha` };
  if (base.length > 0 || changed.every((p) => paths.includes(p) || p.startsWith(NOTE_PREFIX))) return unseen;
  const manifest = (await Promise.all([fork, tip, at].map((rev) => estateFileAt(g, top, rev)))).find((f) => f !== null);
  if (manifest === undefined) return unseen;
  return { kind: "unregistered", why: `the repo has a root ${manifest} and no ${registry} on its base, so nothing says whether the change is tier-1 ('eris gates init' writes a starter)` };
}

/** Why the change keeps `TIER_ONE_GATES` whatever the posture says, or null when a posture may turn them off. */
export const tierOneHold = fn("Gate.tierOneHold")(function* (input: Pick<CheckInput, "g" | "cwd" | "head" | "registry">) {
  return yield* Effect.tryPromise({ try: () => readHold(input), catch: (e) => e }).pipe(
    Effect.catch((e) => Effect.succeed(held(`the change could not be judged: ${e instanceof GateFailure ? e.failure.what : e instanceof Error ? e.message : String(e)}`))),
  );
});
