/**
 * The npm tarball: what `npm publish` would put on the registry, read from
 * `npm pack --dry-run --json` (the file list npm itself computed, offline).
 *
 * The package is source, run by bun: `exports` and `bin` name .ts files, and
 * the failure blocks a run prints name docs under the package root. So the
 * tarball is judged by what a consumer's install can resolve, not by a
 * hand-kept list of what it ought to hold.
 */

import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { diffTypes, emitTypes } from "../scripts/emit-types";
import { checkoutOnly, REPO } from "./helpers/blackbox";
import { erisPaths } from "./helpers/tsconfig-paths";

// npm's cold start alone can pass bun's 5s default on a CI runner.
setDefaultTimeout(120_000);

/** Long enough for a cold npm, short enough that a hung one fails inside the test's own timeout. */
const NPM_DEADLINE_MS = 90_000;

type ExportEntry = string | { types?: string; default: string };

interface Manifest {
  exports: Record<string, ExportEntry>;
  bin?: Record<string, string>;
  repository?: { type?: string; url?: string };
}

const manifest = (): Manifest => JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as Manifest;
const defaultTarget = (entry: ExportEntry): string => (typeof entry === "string" ? entry : entry.default);
const allTargets = (entry: ExportEntry): string[] => (typeof entry === "string" ? [entry] : [...(entry.types ? [entry.types] : []), entry.default]);

/** The tarball's file list, as npm computes it. `--offline` makes any registry read fail instead of hang. */
function packedFiles(): Set<string> {
  const r = spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"], { cwd: REPO, encoding: "utf8", timeout: NPM_DEADLINE_MS });
  if (r.status !== 0) throw new Error(`npm pack --dry-run exited ${r.status ?? r.signal}\n${r.stdout}\n${r.stderr}`);
  const [pack] = JSON.parse(r.stdout) as [{ files: { path: string }[] }];
  return new Set(pack.files.map((f) => f.path));
}

describe.skipIf(checkoutOnly("npm packs the checkout's package.json; a compiled binary has none"))("the npm tarball", () => {
  let packed: Set<string> | undefined;
  const files = () => (packed ??= packedFiles());

  it("holds every file a consumer's install resolves: each exports target (types and default), the bin, and the contract's JSON Schema", () => {
    /** When an `exports` or `bin` target (or the yak-contract schema its package exports) is missing from the tarball, `bun add @sibylline-labs/eris` installs a package whose `eris/sdk` or `eris/yak-contract` import or `eris` command does not resolve, or whose Yaks wire contract ships without the JSON Schema non-TypeScript consumers validate against. Observed at the file list `npm pack --dry-run --json` computes. */
    const m = manifest();
    for (const [key, entry] of Object.entries(m.exports)) {
      expect(typeof entry === "object" && typeof entry.types === "string" && entry.types.endsWith(".d.ts"), `exports[${key}] must declare a .d.ts types target`).toBe(true);
    }
    const targets = [...Object.values(m.exports).flatMap(allTargets), ...Object.values(m.bin ?? {}), "packages/yak-contract/schema/yak-v2.schema.json"].map((t) => t.replace(/^\.\//, ""));
    // Positive controls: the manifest names the command and several targets, so the filter below reads something.
    expect(Object.keys(m.bin ?? {})).toEqual(["eris"]);
    expect(targets.length).toBeGreaterThan(2);
    expect(targets.filter((t) => !files().has(t))).toEqual([]);
  });

  it("holds the license files and the docs a failure block names, and none of the repository's own tooling", () => {
    /** When the tarball carries the suite, the CI workflows or scratch data, every install ships them; when it drops `docs/` or LICENSE/NOTICE, a failure block's `docs:` line names a file that is not there and the Apache terms ride without their notice. Observed at the same npm file list. */
    for (const f of ["LICENSE", "NOTICE", "README.md", "package.json", "docs/ERRORS.md"]) expect(files().has(f)).toBe(true);
    const own = [...files()].filter((f) => /^(tests|scripts|rules|rule-tests|\.github|data|examples|packaging)\//.test(f) || /^(eris|install\.sh|bun\.lock|sgconfig\.yml|CLAUDE\.md|AGENTS\.md)$/.test(f));
    expect(own).toEqual([]);
  });

  it("names this repository as its source, in the form npm publishes, so a trusted publish from it is accepted", () => {
    /** When `repository.url` names another repository (a fork, a rename), the registry rejects the release job's trusted publish, after the GitHub release is out; when it is in a form npm rewrites, every publish warns that package.json was auto-corrected. Observed at the manifest: npm normalizes https://github.com/sibylline-labs/eris to exactly this string. */
    expect(manifest().repository).toEqual({ type: "git", url: "git+https://github.com/sibylline-labs/eris.git" });
  });

  it("reports the version the release stamped into package.json, once installed from the tarball", () => {
    /** When the version comes only from a build's baked tag, every npm install reports `eris dev`, and a user cannot say which release they run — observed by packing the real tarball, stamping a version into it as the release job's `npm version` does, and running its `bin`. */
    mkdirSync(join(REPO, ".scratch"), { recursive: true });
    const dir = mkdtempSync(join(REPO, ".scratch", "pack-"));
    try {
      const pack = spawnSync("npm", ["pack", "--ignore-scripts", "--offline", "--pack-destination", dir], { cwd: REPO, encoding: "utf8", timeout: NPM_DEADLINE_MS });
      expect(pack.status).toBe(0);
      const tgz = join(dir, pack.stdout.trim().split("\n").pop()!);
      expect(spawnSync("tar", ["-xzf", tgz, "-C", dir]).status).toBe(0);
      const installed = join(dir, "package");
      const pkg = JSON.parse(readFileSync(join(installed, "package.json"), "utf8")) as { version: string };
      // PAIRED: unstamped, the package says nothing of a release, so it reports dev.
      expect(pkg.version).toBe("0.0.0");
      // The dependencies an install would have fetched; this test stays offline.
      symlinkSync(join(REPO, "node_modules"), join(installed, "node_modules"));
      const version = () => spawnSync("bun", [join(installed, "bin", "eris.ts"), "--version"], { cwd: dir, encoding: "utf8" });
      expect(version().stdout).toBe("eris dev (sibylline-labs/eris)\n");
      writeFileSync(join(installed, "package.json"), JSON.stringify({ ...pkg, version: "1.2.3" }));
      expect({ status: version().status, stdout: version().stdout }).toEqual({ status: 0, stdout: "eris v1.2.3 (sibylline-labs/eris)\n" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves `eris/<subpath>` in this tree to exactly the files `exports` names, so a test that passes here passes in a dependent repository", () => {
    /** When `exports` gains, moves or drops a subpath and tsconfig `paths` (which stands in for a dependent repository's node_modules/eris here) is not updated with it, a test or example passes against a file the published package does not expose, or the reverse — observed as the two lists differing. */
    const subpaths = Object.entries(manifest().exports).filter(([key]) => key !== ".");
    expect(subpaths.length).toBeGreaterThan(2);
    expect(erisPaths()).toEqual(Object.fromEntries(subpaths.map(([key, target]) => [`eris/${key.slice(2)}`, [defaultTarget(target)]])));
  });

  // admits: boundary-io: committed types/ drift silently from .ts sources when a PR updates exported types without re-running `bun run emit-types`; static typechecking of the repo cannot catch stale generated declarations.
  it("ships up-to-date declarations under types/ with zero unrewritten eris/* path aliases", () => {
    const expected = emitTypes();
    expect(diffTypes(expected)).toEqual({ missing: [], extra: [], changed: [] });
    const stray = [...expected.entries()]
      .filter(([, text]) => /(?:from|import\()\s*["']eris\//.test(text))
      .map(([path]) => path);
    expect(stray).toEqual([]);
  });

  // admits: integration: only an isolated tsc run against the unpacked tarball with its own package.json, no eris/* paths, noUncheckedIndexedAccess, and skipLibCheck=false proves consumers resolve types/ rather than type-checking eris source.
  it("typechecks an external consumer importing @sibylline-labs/eris/sdk from the packed tarball without eris/* tsconfig paths", () => {
    mkdirSync(join(REPO, ".scratch"), { recursive: true });
    const dir = mkdtempSync(join(REPO, ".scratch", "consumer-tsc-"));
    try {
      const pack = spawnSync("npm", ["pack", "--ignore-scripts", "--offline", "--pack-destination", dir], { cwd: REPO, encoding: "utf8", timeout: NPM_DEADLINE_MS });
      expect(pack.status).toBe(0);
      const tgz = join(dir, pack.stdout.trim().split("\n").pop()!);
      expect(spawnSync("tar", ["-xzf", tgz, "-C", dir]).status).toBe(0);

      const nm = join(dir, "node_modules");
      mkdirSync(join(nm, "@sibylline-labs"), { recursive: true });
      spawnSync("mv", [join(dir, "package"), join(nm, "@sibylline-labs", "eris")]);
      for (const dep of ["effect", "@modelcontextprotocol", "yaml", "bun-types", "@types"]) {
        if (existsSync(join(REPO, "node_modules", dep))) symlinkSync(join(REPO, "node_modules", dep), join(nm, dep));
      }
      symlinkSync(join(REPO, "node_modules", "@sibylline-labs", "hera"), join(nm, "@sibylline-labs", "hera"));

      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "consumer", private: true, type: "module" }));
      writeFileSync(
        join(dir, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            target: "ES2022",
            module: "ESNext",
            moduleResolution: "bundler",
            lib: ["ES2022", "DOM"],
            types: ["bun-types", "node"],
            strict: true,
            noUncheckedIndexedAccess: true,
            noEmit: true,
            skipLibCheck: false,
          },
          include: ["app.ts"],
        }),
      );
      writeFileSync(
        join(dir, "app.ts"),
        [
          'import { resolveOrgBearer, runProgram, PLUGINS, gatePlugin, loopPlugin, build } from "@sibylline-labs/eris/sdk";',
          'import type { GateDefaults, LoopDefaults, VerbContext } from "@sibylline-labs/eris/sdk";',
          'import { buildInChild } from "@sibylline-labs/eris/sdk/testing";',
          'import { YakSubmission } from "@sibylline-labs/eris/yak-contract";',
          'import { readDoctrine } from "@sibylline-labs/eris/gates-contract";',
          'import { BusEnvelope } from "@sibylline-labs/eris/bus-contract";',
          'import { score } from "@sibylline-labs/eris/socrates-core";',
          'import { redactDeep } from "@sibylline-labs/eris/yak-redact";',
          'import { scanStrings } from "@sibylline-labs/eris/outbound-scan";',
          "export const used = { resolveOrgBearer, runProgram, PLUGINS, gatePlugin, loopPlugin, build, buildInChild, YakSubmission, readDoctrine, BusEnvelope, score, redactDeep, scanStrings };",
          "export type UsedTypes = [GateDefaults, LoopDefaults, VerbContext];",
          "export async function bearerSlug(): Promise<string> {",
          '  const r = await resolveOrgBearer({ home: "/nonexistent", env: {}, cwd: "/" });',
          '  return "reason" in r ? r.slug : r.value.token;',
          "}",
        ].join("\n"),
      );

      // Write stdout to a regular file: capturing large tsc --listFiles output over a pipe can truncate under bun on Linux.
      const listOut = join(dir, "tsc-files.txt");
      const outFd = openSync(listOut, "w");
      let tsc;
      try {
        tsc = spawnSync(process.execPath, [join(REPO, "node_modules", "typescript", "bin", "tsc"), "-p", join(dir, "tsconfig.json"), "--listFiles"], { cwd: dir, encoding: "utf8", stdio: ["ignore", outFd, "pipe"] });
      } finally {
        closeSync(outFd);
      }
      const lines = readFileSync(listOut, "utf8").split("\n");
      expect({ error: tsc.error?.message, status: tsc.status, diagnostics: lines.filter((l) => l.includes("error TS")), stderr: tsc.stderr }).toEqual({ error: undefined, status: 0, diagnostics: [], stderr: "" });
      // Paired positive control: tsc resolved the emitted declaration, not the raw .ts source.
      expect(lines).toContain(join(nm, "@sibylline-labs", "eris", "types", "src", "sdk.d.ts"));
      expect(lines).not.toContain(join(nm, "@sibylline-labs", "eris", "src", "sdk.ts"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
