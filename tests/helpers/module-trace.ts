/**
 * module-trace.ts — a bun preload that records every module the process loads.
 *
 * `bun --preload tests/helpers/module-trace.ts src/main.ts <argv>` writes one absolute path per line to the
 * file named by `ERIS_MODULE_TRACE` when the process exits. tests/startup-budget.test.ts reads it.
 */

import { plugin } from "bun";
import { writeFileSync } from "node:fs";

const seen: string[] = [];
plugin({
  name: "module-trace",
  setup(build) {
    build.onLoad({ filter: /.*/ }, (args) => {
      seen.push(args.path);
      // Returning nothing hands the module on to bun's own loader.
      return undefined as never;
    });
  },
});

process.on("exit", () => {
  const out = process.env.ERIS_MODULE_TRACE;
  if (out) writeFileSync(out, `${seen.join("\n")}\n`);
});
