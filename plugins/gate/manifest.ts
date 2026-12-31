/**
 * manifest.ts — the root manifest (`eris.config.ts` or `eris.yaml`) as a gate reads it: from the
 * working tree, or from a commit's tree.
 *
 * What it declares (ratchets, frontend roots, discover paths) decides what a gate checks, so a
 * manifest that is a symlink, a gitlink, unreadable, or one of two is refused, never read as absent.
 */

import { lstatSync, readFileSync } from "node:fs";
import { MANIFEST_FILES, type ManifestFileName, TWO_MANIFESTS } from "../../src/cli/plugin";
import { type Git, ok, run } from "./git";

export interface RootManifest {
  readonly name: ManifestFileName;
  readonly text: string;
}

/** Stops the caller's gate with its own slug. */
export type Refuse = (what: string) => never;

function only(found: readonly RootManifest[], refuse: Refuse): RootManifest | null {
  return found.length > 1 ? refuse(TWO_MANIFESTS) : (found[0] ?? null);
}

/** The working tree's root manifest, or null when there is none. */
export function headManifest(top: string, refuse: Refuse): RootManifest | null {
  const found: RootManifest[] = [];
  for (const name of MANIFEST_FILES) {
    const path = `${top}/${name}`;
    try {
      if (!lstatSync(path).isFile()) return refuse(`${name} is not a regular file`);
      found.push({ name, text: readFileSync(path, "utf8") });
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === undefined) throw e;
      if (code !== "ENOENT") return refuse(`${name} could not be read: ${(e as Error).message}`);
    }
  }
  return only(found, refuse);
}

/** The root manifest committed at `rev`, or null when there is none. */
export async function manifestAt(g: Git, top: string, rev: string, refuse: Refuse): Promise<RootManifest | null> {
  const at = rev.slice(0, 12);
  const ls = await run(g, top, ["ls-tree", "-z", rev, "--", ...MANIFEST_FILES]);
  if (!ok(ls)) return refuse(`git could not list the root manifest at ${at}`);
  const found: RootManifest[] = [];
  for (const rec of ls.stdout.toString("utf8").split("\0")) {
    if (rec === "") continue;
    const tab = rec.indexOf("\t");
    const name = MANIFEST_FILES.find((file) => file === rec.slice(tab + 1));
    if (name === undefined) continue;
    if (rec.startsWith("120000 ") || rec.startsWith("160000 ")) return refuse(`${name} at ${at} is a symlink or gitlink`);
    if (!rec.slice(0, tab).includes(" blob ")) return refuse(`${name} at ${at} is not a regular file`);
    const shown = await run(g, top, ["show", `${rev}:${name}`]);
    if (!ok(shown)) return refuse(`git could not read ${name} at ${at}`);
    found.push({ name, text: shown.stdout.toString("utf8") });
  }
  return only(found, refuse);
}
