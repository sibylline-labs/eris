/**
 * A `gh` on PATH that answers one call, the open pull request listing `--unlock merge` reads, from a
 * TSV file (`<number> <head> <base> <commit,...> <head-ref> <cross-repo> <author-type> <author-login>` per line, `gh api --jq`'s own output shape). Any other call,
 * and a listing whose file is absent, exits 4 as a `gh` with no login does.
 */

import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface FakeGh {
  /** PATH with the fake first. */
  readonly path: string;
  /** The rows the next listing prints; null makes it fail. */
  list(rows: ReadonlyArray<readonly [number: number, head: string, commits: ReadonlyArray<string>, base?: string]> | null): void;
}

export function fakeGh(dir: string): FakeGh {
  const bin = join(dir, "fake-gh");
  const file = join(bin, "open-prs.tsv");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "gh"), `#!/bin/sh\nif [ "$1 $2" = "api graphql" ] && [ -f '${file}' ]; then cat '${file}'; exit 0; fi\necho "gh auth login" >&2\nexit 4\n`);
  chmodSync(join(bin, "gh"), 0o755);
  const list: FakeGh["list"] = (rows) => {
    if (rows === null) rmSync(file, { force: true });
    else writeFileSync(file, rows.map(([n, head, commits, base = "main"]) => `${n}\t${head}\t${base}\t${commits.join(",")}\tfeat\tfalse\tUser\tdev\n`).join(""));
  };
  list([]);
  return { path: `${bin}:${process.env.PATH ?? ""}`, list };
}
