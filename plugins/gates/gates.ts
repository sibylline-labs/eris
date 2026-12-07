/** gates.ts — the `eris gates <command>` dispatcher. */

import { sanitizeDisplay, type VerbHandler } from "../../src/cli/gateway";
import { runGatesInit } from "./init";
import { groupArgs } from "./verbs";

const USAGE = `Usage: eris gates <command>

Commands:
  init [--org <ulid>] [--apply-ruleset] [--dry-run]
                          Scaffold this repository's Gates CI check

Gate receipts are 'eris gate'. See docs/GATES.md.
`;

export const runGates: VerbHandler = async (args, ctx) => {
  const g = groupArgs("gates", args);
  switch (g.kind) {
    case "sub":
      return runGatesInit(g.rest, ctx);
    case "unknown":
      ctx.stderr.write(`ERROR Unknown gates command: ${sanitizeDisplay(g.sub)}\n`);
      return 1;
    default:
      ctx.stdout.write(USAGE);
      return 0;
  }
};
