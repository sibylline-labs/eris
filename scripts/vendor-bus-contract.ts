/**
 * vendor-bus-contract.ts — refresh `packages/bus-contract` from the service's contract sources.
 *
 *   bun scripts/vendor-bus-contract.ts <checkout> [<sha>]
 *
 * Reads `bus-envelope.ts`, `bus-wire.ts` and `bus-event-filter.ts` at `<sha>` (default: the checkout's
 * `origin/main`) from `<checkout>/packages/contracts/src`, maps their import paths to this package's file
 * names, removes tracker and internal references from comments (this tree is public), writes the three
 * files, and writes `vendored.json`: per file, the sha256 of the source's code and of the vendored code, both
 * with comments removed. They are equal, so the code is the source's and only prose differs; the source commit
 * is not recorded here (a private commit this tree cannot resolve). `tests/bus-contract-pin.test.ts` recomputes
 * the vendored digest, so a hand edit to the code fails there.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

export const VENDORED = [
  { source: "bus-envelope", name: "envelope" },
  { source: "bus-wire", name: "wire" },
  { source: "bus-event-filter", name: "event-filter" },
] as const;

const IMPORT = /"\.\/(?:bus-)?(envelope|wire|channel|event-filter)"/g;

/** The code of a module with every comment removed and import paths in this package's names. */
export function codeOf(source: string): string {
  const file = ts.createSourceFile("module.ts", source, ts.ScriptTarget.Latest, true);
  return ts.createPrinter({ removeComments: true }).printFile(file).replace(IMPORT, '"./$1"');
}

export const codeDigest = (source: string): string => createHash("sha256").update(codeOf(source)).digest("hex");

const COMMENT_LINE = /^\s*(?:\/\*\*?|\*|\/\/)/;
const REFERENCE = /\b(?:SKW|ENG|HYP|FLUID)-\d+\b|\bPRD-[A-Z]+(?: [A-Z]\d+(?:, ?[A-Z]\d+)*)?|\bNFR-[A-Z]+-\d+|-?\b[DRFM]\d{1,2}[a-z]?\b/g;
const TRAILING = / \/\/ .*$/;

/** The source with its own tracker and internal references taken out of comment lines. */
export function scrub(source: string): string {
  return source
    .split("\n")
    .map((line) => {
      if (COMMENT_LINE.test(line)) return clean(line);
      const tail = TRAILING.exec(line);
      return tail === null ? line : line.slice(0, tail.index) + clean(tail[0]);
    })
    .join("\n");
}

function clean(line: string): string {
  return line
    .replace(REFERENCE, "")
    .replace(/\(\s*(?:[,;]\s*)*\)/g, "")
    .replace(/\(\s*[,;]\s*/g, "(")
    .replace(/\s*[,;]\s*\)/g, ")")
    .replace(/\s+([,.;:])/g, "$1")
    .replace(/(\S) {2,}/g, "$1 ")
    .replace(/`apps\/(?:bus|events|gateway)`(?: `[^`]*`)?/g, "the hub")
    .replace(/apps\/(?:bus|events|gateway)/g, "the hub");
}

function main(): number {
  const [checkout, rev = "origin/main"] = Bun.argv.slice(2);
  if (checkout === undefined) {
    console.error("usage: bun scripts/vendor-bus-contract.ts <checkout> [<sha>]");
    return 2;
  }
  const git = (...args: string[]): string => {
    const r = spawnSync("git", ["-C", checkout, ...args], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout;
  };
  const sha = git("rev-parse", rev).trim();
  const source: Record<string, string> = {};
  const vendored: Record<string, string> = {};
  for (const { source: from, name } of VENDORED) {
    const text = git("show", `${sha}:packages/contracts/src/${from}.ts`);
    const out = scrub(text).replace(IMPORT, '"./$1"');
    writeFileSync(join("packages/bus-contract/src", `${name}.ts`), out);
    source[name] = codeDigest(text);
    vendored[name] = codeDigest(out);
  }
  writeFileSync("packages/bus-contract/vendored.json", `${JSON.stringify({ source_code_sha256: source, code_sha256: vendored }, null, 2)}\n`);
  console.log(`vendored ${VENDORED.length} files from ${sha}`);
  return 0;
}

if (import.meta.main) process.exit(main());
