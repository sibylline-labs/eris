/**
 * usage.ts — the help lines of the flags an extension adds (./points.ts), laid out in the column
 * the verb's own prose uses.
 */

import { type Flag, flagLabel } from "../../src/cli/plugin";

/** The description width the yak usage texts keep. */
const WIDTH = 60;

function wrap(text: string): string[] {
  const lines = [""];
  for (const word of text.split(" ")) {
    const last = lines[lines.length - 1]!;
    if (last !== "" && last.length + 1 + word.length > WIDTH) lines.push(word);
    else lines[lines.length - 1] = last === "" ? word : `${last} ${word}`;
  }
  return lines;
}

/** Each flag as `  --name <value>` and its summary from `column`, wrapped. */
export function flagLines(flags: readonly Flag[], column: number): string {
  return flags
    .flatMap((f) => wrap(f.summary ?? "").map((line, i) => `  ${(i === 0 ? flagLabel(f) : "").padEnd(column)}${line}\n`))
    .join("");
}
