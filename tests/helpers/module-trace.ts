/**
 * module-trace.ts — a bun preload that records every module the process loads.
 *
 * `bun --preload tests/helpers/module-trace.ts src/main.ts <argv>` writes one absolute path per line to the
 * file named by `ERIS_MODULE_TRACE` when the process exits. tests/startup-budget.test.ts reads it.
 */

import { plugin } from "bun";
import { readFileSync, writeFileSync } from "node:fs";

const LOADERS = { ".ts": "ts", ".tsx": "tsx", ".js": "js", ".mjs": "js", ".cjs": "js", ".jsx": "jsx" } as const;
const seen: string[] = [];
plugin({
  name: "module-trace",
  setup(build) {
    build.onLoad({ filter: /\.(?:[cm]?[jt]s|[jt]sx)$/ }, (args) => {
      seen.push(args.path);
      // bun 1.4 refuses a hook that returns nothing, so the module is handed back as it is on disk.
      return { contents: readFileSync(args.path, "utf8"), loader: LOADERS[args.path.slice(args.path.lastIndexOf(".")) as keyof typeof LOADERS] };
    });
  },
});

process.on("exit", () => {
  const out = process.env.ERIS_MODULE_TRACE;
  if (out) writeFileSync(out, `${seen.join("\n")}\n`);
});
