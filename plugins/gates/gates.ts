/** gates.ts — the `eris gates <command>` dispatcher. */

import { sanitizeDisplay, type VerbHandler } from "../../src/cli/gateway";
import { runGatesInit } from "./init";
import { groupArgs } from "./verbs";

const USAGE = `Usage: eris gates <command>

Commands:
  init [--org <ulid>] [--apply-ruleset] [--dry-run]
                          Scaffold this repository's Gates CI check
  recent [--limit <1..50>]            The org's newest gate receipts
  attestations [--limit <1..100>]     The org's newest CI check results
  show <receipt|doctrine|review|artifact> <sha>
                          One stored record, read by its sha
  usage                   This month's metered calls against the seats and cap
  retention [show | set <off|1y|3y|7y> [--dry-run]]
                          The forensic retention window; a set shows the change first
  archive [--after <cursor>] [--limit <1..50>]
                          One page of the forensic archive
  linear-teams [--refresh]            The org's tracker teams
  linear-projects                     The org's tracker projects

Gate receipts are 'eris gate'. See docs/GATES.md.
`;

export const runGates: VerbHandler = async (args, ctx) => {
  const g = groupArgs("gates", args);
  switch (g.kind) {
    case "sub": {
      if (g.sub === "init") return runGatesInit(g.rest, ctx);
      const reads = await import("./reads");
      if (g.sub === "recent") return reads.runRecent(g.rest, ctx);
      if (g.sub === "attestations") return reads.runAttestations(g.rest, ctx);
      if (g.sub === "show") return reads.runShow(g.rest, ctx);
      if (g.sub === "usage") return reads.runUsage(g.rest, ctx);
      if (g.sub === "retention") return reads.runRetention(g.rest, ctx);
      if (g.sub === "archive") return reads.runArchive(g.rest, ctx);
      return reads.runLinear(g.sub === "linear-teams" ? "teams" : "projects", g.rest, ctx);
    }
    case "unknown":
      ctx.stderr.write(`ERROR Unknown gates command: ${sanitizeDisplay(g.sub)}\n`);
      return 1;
    default:
      ctx.stdout.write(USAGE);
      return 0;
  }
};
