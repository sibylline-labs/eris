/** replace.ts — write over a file through a sibling temp file and a rename, keeping the file's mode. */

import { randomBytes } from "node:crypto";
import { chmodSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** Replace `file`'s content. A failure leaves the original as it was, removes the temp file and throws. */
export function replaceKeepingMode(file: string, text: string): void {
  const mode = statSync(file).mode & 0o7777;
  const tmp = join(dirname(file), `.${basename(file)}.${randomBytes(6).toString("hex")}`);
  try {
    writeFileSync(tmp, text, { flag: "wx", mode: 0o600 });
    chmodSync(tmp, mode);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}
