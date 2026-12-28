/**
 * The tpm plugin's manifest: `eris tpm audit`, a read-only hygiene audit of Linear initiatives and
 * projects, their Socrates loop and the review setup of the repos that serve them (docs/TPM.md).
 * Data plus a lazy handler thunk: nothing here loads the engine or an adapter.
 */

import type { Outcome } from "eris/gates-contract";
import { definePlugin, type VerbContext } from "../../src/cli/plugin";

/** What a build supplies: the org's pulled, verified doctrine. Without it, `./doctrine.md` in the repo is read. */
export interface TpmDefaults {
  /** The policy that governs `project` (a UUID), or the checkout without one; null when no org resolves or none is pulled. Never pulls. */
  readonly pulled?: (ctx: VerbContext, req: { readonly cwd: string; readonly home: string; readonly project?: string | undefined }) => Promise<Outcome<{ readonly doctrineFile: string } | null>>;
}

const ROWS = {
  tpm: { impl: "ts", summary: "TPM hygiene: a read-only audit of initiatives, projects, Socrates capture and review setup (audit)" },
  "tpm audit": {
    summary: "Audit one initiative, project or repo for hygiene findings; reads only, writes nothing anywhere",
    json: true,
    flags: [
      { name: "--initiative", takesValue: true, valueName: "ref", summary: "An initiative by UUID, slug or short key (I-28); walks its sub-initiatives and projects" },
      { name: "--project", takesValue: true, valueName: "ref", summary: "One project by UUID or exact name" },
      { name: "--repo", takesValue: true, file: true, valueName: "path", summary: "One local repository (the default: the enclosing checkout, or the repos under this folder)" },
      { name: "--snapshot", takesValue: true, file: true, valueName: "file", summary: "Audit a saved tpm-audit/v1 snapshot offline instead of reading anything" },
      { name: "--review-criteria", takesValue: true, file: true, valueName: "file", summary: "Workspace Review Criteria as JSON (Linear MCP list_review_criteria)" },
      { name: "--closing-project", takesValue: true, repeatable: true, valueName: "ref", summary: "A project about to be marked Completed (id or name); flags what would be stranded in it" },
      { name: "--exclude-project", takesValue: true, repeatable: true, valueName: "ref", summary: "A project (id or exact name) another TPM owns; its issues, review Epics and findings are left out (repeatable)" },
      { name: "--skip-review-files", takesValue: false, summary: "Leave out the review findings that ask for git-file edits (.gitattributes, REVIEW.md)" },
      { name: "--strict", takesValue: false, summary: "Exit 2 when any read leg was skipped" },
    ],
    usage: "[--initiative <ref> | --project <ref> | --repo <path> | --snapshot <file>] [--review-criteria <file>] [--closing-project <ref>]... [--exclude-project <ref>]... [--skip-review-files] [--strict]",
  },
} as const;

const JSON_FIX = `  eris tpm audit   {version, taken_at, scope, findings: [{id, family, bucket, ref, evidence, fix, url?}],
                    unresolved?: [{ref, missing, why}], skipped_legs: [{leg, reason}], strict, exit}
`;

/** The tpm plugin, reading the org's doctrine through `defaults.pulled` when a build supplies it. */
export function tpmPlugin(defaults: TpmDefaults = {}) {
  return definePlugin({
    name: "tpm",
    rows: ROWS,
    handlers: {
      tpm: async () => (await import("./audit")).tpmHandler(defaults),
    },
    jsonFix: JSON_FIX,
  });
}

export const TPM_ROWS = ROWS;
export default tpmPlugin();
