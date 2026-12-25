/**
 * org-tree.ts — an org's pulled policy bundle on this machine:
 * `~/.eris/doctrine/<orgId>/{manifest.json,doctrine.md,profiles.yaml,overrides.yaml,mandated.yaml,loops/<slug>.md}`
 * (docs/dev/GATES-CLIENT.md#the-pulled-tree).
 *
 * Invariants:
 *  - `<orgId>` is a symlink to a complete, verified tree `.<orgId>.<bundle_sha>.<pid>.<hex>/`; a pull
 *    swaps it with one `rename`, so a reader sees the old tree or the new one, never neither.
 *  - A tree is written, then read back through `verifyTree`, before the swap: the files on disk
 *    reproduce the server's `bundle_sha`, or nothing is swapped in.
 *  - `verifyTree` reads only the tree: the file set and each file's sha256 against `manifest.json`,
 *    then `computeGatesBundleSha` over the decoded bundle and the manifest's settings.
 *  - The org id is a bare ULID (`isOrgId`), so it is one safe path segment, before any path is joined.
 *  - The manifest's bytes and the files' bytes are a shared format: another eris build reading the
 *    same `~/.eris/doctrine` verifies a tree this one wrote.
 *  - Two pulls at once each stage their own directory; the link always names one complete tree. A
 *    swap never removes the tree it replaced at once: a reader that resolved the link just before
 *    still reads it whole. Trees the link no longer names are removed once older than `GRACE_MS`, by
 *    whichever pull swaps next, so an abandoned staging directory does not accumulate either.
 *  - A pull never replaces a tree whose files differ from its manifest unless asked (`force`): the
 *    edits are the operator's, and the pull that discards them cannot be told from the one that
 *    saves them (`treeIsEdited`).
 */

import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import * as Schema from "effect/Schema";
import {
  BUNDLE_DOCTRINE_FILE,
  BUNDLE_FILES_TEXT,
  BUNDLE_LOOPS_DIR,
  bundleFromFiles,
  computeGatesBundleSha,
  type ContractFailure,
  decodeOrgBundleStrict,
  decodeResult,
  GATES_POLICY_CONTRACT_VERSION,
  GatesBundleSha,
  GatesOrgBundle,
  GatesSettings,
  isBundleFile,
  type Outcome,
  type PulledPolicy,
  renderBundle,
} from "eris/gates-contract";
import { isOrgId } from "../../src/cli/plugin";

const OrgId = Schema.String.check(Schema.makeFilter((s) => isOrgId(s), { expected: "a 26-character org ULID" }));

export const DoctrineManifest = Schema.Struct({
  contract: Schema.Literal(GATES_POLICY_CONTRACT_VERSION),
  org: OrgId,
  bundle_sha: GatesBundleSha,
  settings: GatesSettings,
  /** Each materialized file's sha256, by its path relative to the tree. */
  files: Schema.Record(Schema.String, Schema.String),
  pulled_at: Schema.String,
});
export type DoctrineManifest = typeof DoctrineManifest.Type;

/** A verified tree: where it is (resolved once, so every read sees one tree) and its manifest. */
export interface OrgTree {
  readonly org: string;
  readonly dir: string;
  readonly manifest: DoctrineManifest;
}

const MANIFEST = "manifest.json";

/** How long a tree the link no longer names stays on disk, so a reader that resolved it before the swap can finish. */
export const GRACE_MS = 10 * 60_000;

export const doctrineRoot = (home: string): string => join(home, ".eris", "doctrine");

/** The org's tree as a path (a symlink when pulled). */
export const orgPath = (home: string, org: string): string => join(doctrineRoot(home), org);

export function localModified(org: string, what: string): ContractFailure {
  return {
    slug: "doctrine-local-modified",
    what: `~/.eris/doctrine/${org}/: ${what}, so it no longer matches the org's policy this machine pulled`,
    fix: "Run 'eris doctrine push' to save the edits as the org's policy, or 'eris doctrine pull --force' to discard them and restore the org's policy.",
    docs: "docs/ERRORS.md#doctrine-local-modified",
    exit: 3,
  };
}

const sha256 = (bytes: Uint8Array | string): string => createHash("sha256").update(bytes).digest("hex");

/** Every file in a tree but the manifest, by relative path (a directory other than `loops/` lists as itself). */
function listTree(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === MANIFEST) continue;
    if (e.isDirectory() && e.name === BUNDLE_LOOPS_DIR) for (const l of readdirSync(join(dir, BUNDLE_LOOPS_DIR))) out.push(`${BUNDLE_LOOPS_DIR}/${l}`);
    else out.push(e.name);
  }
  return out.sort();
}

/** Verify a tree offline against its manifest: the manifest when it holds, else `doctrine-local-modified`. */
export async function verifyTree(dir: string, org: string): Promise<Outcome<DoctrineManifest>> {
  const modified = (what: string): Outcome<never> => ({ ok: false, failure: localModified(org, what) });
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(dir, MANIFEST), "utf8"));
  } catch {
    return modified(`${MANIFEST} is unreadable`);
  }
  const decoded = decodeResult(DoctrineManifest, raw);
  if (decoded._tag !== "Success") return modified(`${MANIFEST} is not a manifest`);
  const manifest = decoded.success;
  if (manifest.org !== org) return modified(`${MANIFEST} names org ${manifest.org}`);
  let present: string[];
  try {
    present = listTree(dir);
  } catch {
    return modified("its files are unreadable");
  }
  const expected = Object.keys(manifest.files).sort();
  const extra = present.find((p) => !Object.hasOwn(manifest.files, p));
  if (extra !== undefined) return modified(`${extra} was added`);
  const gone = expected.find((p) => !present.includes(p));
  if (gone !== undefined) return modified(`${gone} was removed`);
  const files: Record<string, string> = {};
  for (const rel of expected) {
    let bytes: Buffer;
    try {
      bytes = readFileSync(join(dir, rel));
    } catch {
      return modified(`${rel} is unreadable`);
    }
    if (sha256(bytes) !== manifest.files[rel]) return modified(`${rel} was edited`);
    files[rel] = bytes.toString("utf8");
  }
  const input = bundleFromFiles(files);
  if ("bad" in input) return modified(input.bad);
  const bundle = decodeResult(GatesOrgBundle, input.value);
  if (bundle._tag !== "Success") return modified("its files no longer decode as a policy bundle");
  const sha = await computeGatesBundleSha(bundle.success, manifest.settings);
  if (sha !== manifest.bundle_sha) return modified(`its bundle hashes to ${sha}, not ${manifest.bundle_sha}`);
  return { ok: true, value: manifest };
}

/** An edited tree's bundle: the manifest it was pulled on, the bundle its files hold, and that bundle's sha over the manifest's settings. */
export interface LocalBundle {
  readonly manifest: DoctrineManifest;
  readonly bundle: GatesOrgBundle;
  readonly bundle_sha: string;
}

function pushInvalid(org: string, what: string): ContractFailure {
  return {
    slug: "doctrine-push-invalid",
    what: `~/.eris/doctrine/${org}/: ${what}, so it cannot be pushed`,
    fix: "Fix or remove the named file ('eris doctrine check --file <doctrine.md>' names doctrine problems), then 'eris doctrine push' again; or run 'eris doctrine pull --force' to discard local edits.",
    docs: "docs/ERRORS.md#doctrine-push-invalid",
    exit: 3,
  };
}

function pushUnsupportedKeys(org: string, keys: readonly string[]): ContractFailure {
  return {
    slug: "doctrine-push-invalid",
    what: `~/.eris/doctrine/${org}/: unsupported key(s) not carried by the policy bundle contract (${keys.join(", ")}) — pushing would drop them`,
    fix: "Remove the unsupported key(s) from the named file, then run 'eris doctrine push' again; or run 'eris doctrine pull --force' to discard local edits.",
    docs: "docs/ERRORS.md#doctrine-push-invalid",
    exit: 3,
  };
}

/**
 * Read an edited tree for a push, trusting none of its file hashes: the manifest (for the base `bundle_sha`
 * and the settings), then every file, decoded strictly against `GatesOrgBundle` so unknown policy or profile
 * keys are refused rather than stripped and discarded on re-materialization. A file a bundle would not carry
 * is refused rather than dropped, because the swap after a push removes the old tree and everything in it.
 */
export async function readLocalBundle(dir: string, org: string): Promise<Outcome<LocalBundle>> {
  const invalid = (what: string): Outcome<never> => ({ ok: false, failure: pushInvalid(org, what) });
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(dir, MANIFEST), "utf8"));
  } catch {
    return invalid(`${MANIFEST} is unreadable`);
  }
  const decoded = decodeResult(DoctrineManifest, raw);
  if (decoded._tag !== "Success") return invalid(`${MANIFEST} is not a manifest`);
  const manifest = decoded.success;
  if (manifest.org !== org) return invalid(`${MANIFEST} names org ${manifest.org}`);
  let present: string[];
  try {
    present = listTree(dir);
  } catch {
    return invalid("its files are unreadable");
  }
  const stray = present.find((p) => !isBundleFile(p));
  if (stray !== undefined) return invalid(`${stray} is not part of a policy bundle (${BUNDLE_FILES_TEXT})`);
  const files: Record<string, string> = {};
  for (const rel of present) {
    try {
      files[rel] = readFileSync(join(dir, rel), "utf8");
    } catch {
      return invalid(`${rel} is unreadable`);
    }
  }
  const input = bundleFromFiles(files);
  if ("bad" in input) return invalid(input.bad);
  const bundle = decodeOrgBundleStrict(input.value, input.extraKeys);
  if (!bundle.ok) {
    if (bundle.unsupportedKeys.length > 0) return { ok: false, failure: pushUnsupportedKeys(org, bundle.unsupportedKeys) };
    return invalid("its files do not decode as a policy bundle");
  }
  return { ok: true, value: { manifest, bundle: bundle.bundle, bundle_sha: await computeGatesBundleSha(bundle.bundle, manifest.settings) } };
}

/** The org's verified tree, null when it has none; `doctrine-local-modified` when it was edited. */
export async function orgTree(home: string, org: string): Promise<Outcome<OrgTree | null>> {
  const link = orgPath(home, org);
  try {
    lstatSync(link);
  } catch {
    return { ok: true, value: null };
  }
  let dir: string;
  try {
    dir = realpathSync(link);
  } catch {
    return { ok: false, failure: localModified(org, "its link names no tree") };
  }
  const verified = await verifyTree(dir, org);
  return verified.ok ? { ok: true, value: { org, dir, manifest: verified.value } } : verified;
}

/** Whether the org's linked tree exists and differs from its manifest: edits a pull would discard. A missing or dangling link holds none. */
export async function treeIsEdited(home: string, org: string): Promise<boolean> {
  const tree = await orgTree(home, org);
  return !tree.ok && tree.failure.slug === "doctrine-local-modified" && !tree.failure.what.includes("its link names no tree");
}

/** Remove the org's staged, replaced and linking entries under `root` that are not `keep` and are older than `GRACE_MS`. */
function pruneStale(root: string, org: string, keep: string, nowMs: number): void {
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith(`.${org}.`) || name === keep || name === `${keep}.link` || name === `${keep}.replaced`) continue;
    try {
      if (nowMs - lstatSync(join(root, name)).mtimeMs > GRACE_MS) rmSync(join(root, name), { recursive: true, force: true });
    } catch {
      // another pull removed it first
    }
  }
}

/**
 * Write a pulled bundle as a new tree, verify it, and swap the org's link onto it. A tree that does
 * not reproduce `bundle_sha` is removed and refused (`gate-contract-mismatch`); the old tree stays.
 * The old tree's contents are never read here; `pullOrg` decides whether an edited one may be replaced.
 */
export async function materialize(home: string, org: string, pulled: PulledPolicy, now: Date): Promise<Outcome<string>> {
  const root = doctrineRoot(home);
  const staged = join(root, `.${org}.${pulled.bundle_sha}.${process.pid}.${randomBytes(4).toString("hex")}`);
  const files = renderBundle(pulled.bundle);
  const manifest: DoctrineManifest = {
    contract: GATES_POLICY_CONTRACT_VERSION,
    org,
    bundle_sha: pulled.bundle_sha,
    settings: pulled.settings,
    files: Object.fromEntries(Object.entries(files).map(([rel, body]) => [rel, sha256(body)])),
    pulled_at: now.toISOString(),
  };
  const unwritable = (e: unknown): Outcome<never> => {
    rmSync(staged, { recursive: true, force: true });
    return {
      ok: false,
      failure: {
        slug: "doctrine-pull-unwritable",
        what: `cannot write ${staged}: ${(e as Error).message}`,
        fix: `Make ${root} writable by you (it is created 0700), then run 'eris doctrine pull' again.`,
        docs: "docs/ERRORS.md#doctrine-pull-unwritable",
        exit: 3,
      },
    };
  };
  try {
    mkdirSync(join(staged, BUNDLE_LOOPS_DIR), { recursive: true, mode: 0o700 });
    chmodSync(root, 0o700);
    for (const [rel, body] of Object.entries(files)) writeFileSync(join(staged, rel), body, { mode: 0o600 });
    writeFileSync(join(staged, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  } catch (e) {
    return unwritable(e);
  }
  const verified = await verifyTree(staged, org);
  if (!verified.ok) {
    rmSync(staged, { recursive: true, force: true });
    return {
      ok: false,
      failure: {
        slug: "gate-contract-mismatch",
        what: `the pulled bundle ${pulled.bundle_sha} does not survive the round trip to disk (${verified.failure.what})`,
        fix: "Update eris ('eris update'); if it persists, the bundle holds text this client cannot write as files: report it.",
        docs: "docs/ERRORS.md#gate-contract-mismatch",
        exit: 3,
      },
    };
  }
  // lift-candidate: atomic-dir-swap — stage dir, verify, rename into place, keep previous on failure
  const link = orgPath(home, org);
  try {
    try {
      if (!lstatSync(link).isSymbolicLink()) renameSync(link, `${staged}.replaced`);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    const next = `${staged}.link`;
    symlinkSync(basename(staged), next);
    renameSync(next, link);
    pruneStale(root, org, basename(staged), Date.now());
  } catch (e) {
    return unwritable(e);
  }
  return { ok: true, value: staged };
}

/** The doctrine file through the org's link, as `doctrine path` prints it. */
export const linkedDoctrineFile = (home: string, org: string): string => join(orgPath(home, org), BUNDLE_DOCTRINE_FILE);

/** Whether `file` lies inside the doctrine store: a pulled tree is changed in the org's Gates settings, never edited in place. */
export function inDoctrineStore(home: string, file: string): boolean {
  const root = doctrineRoot(home);
  let real = file;
  try {
    real = realpathSync(file);
  } catch {
    real = file;
  }
  return real.startsWith(`${root}/`) || (existsSync(root) && real.startsWith(`${realpathSync(root)}/`));
}
