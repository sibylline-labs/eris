/**
 * The tpm plugin's manifest: `eris tpm audit`, a read-only hygiene audit of Linear initiatives and
 * projects, their Socrates loop and the review setup of the repos that serve them (docs/TPM.md).
 * Data plus a lazy handler thunk: nothing here loads the engine or an adapter.
 */
import type { Outcome } from "../../packages/gates-contract/src/index";
import { type VerbContext } from "../../src/cli/plugin";
/** What a build supplies: the org's pulled, verified doctrine. Without it, `./doctrine.md` in the repo is read. */
export interface TpmDefaults {
    /** The policy that governs `project` (a UUID), or the checkout without one; null when no org resolves or none is pulled. Never pulls. */
    readonly pulled?: (ctx: VerbContext, req: {
        readonly cwd: string;
        readonly home: string;
        readonly project?: string | undefined;
    }) => Promise<Outcome<{
        readonly doctrineFile: string;
    } | null>>;
}
/** The tpm plugin, reading the org's doctrine through `defaults.pulled` when a build supplies it. */
export declare function tpmPlugin(defaults?: TpmDefaults): import("../../src/sdk").ErisPlugin<{
    readonly tpm: {
        readonly impl: "ts";
        readonly summary: "TPM hygiene: a read-only audit of initiatives, projects, Socrates capture and review setup (audit)";
    };
    readonly "tpm audit": {
        readonly summary: "Audit one initiative, project or repo for hygiene findings; reads only, writes nothing anywhere";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--initiative";
            readonly takesValue: true;
            readonly valueName: "ref";
            readonly summary: "An initiative by UUID, slug or short key (I-28); walks its sub-initiatives and projects";
        }, {
            readonly name: "--project";
            readonly takesValue: true;
            readonly valueName: "ref";
            readonly summary: "One project by UUID or exact name";
        }, {
            readonly name: "--repo";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "path";
            readonly summary: "One local repository (the default: the enclosing checkout, or the repos under this folder)";
        }, {
            readonly name: "--snapshot";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "file";
            readonly summary: "Audit a saved tpm-audit/v1 snapshot offline instead of reading anything";
        }, {
            readonly name: "--review-criteria";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "file";
            readonly summary: "Workspace Review Criteria as JSON (Linear MCP list_review_criteria)";
        }, {
            readonly name: "--closing-project";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "ref";
            readonly summary: "A project about to be marked Completed (id or name); flags what would be stranded in it";
        }, {
            readonly name: "--exclude-project";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "ref";
            readonly summary: "A project (id or exact name) another TPM owns; its issues, review Epics and findings are left out (repeatable)";
        }, {
            readonly name: "--skip-review-files";
            readonly takesValue: false;
            readonly summary: "Leave out the review findings that ask for git-file edits (.gitattributes, REVIEW.md)";
        }, {
            readonly name: "--strict";
            readonly takesValue: false;
            readonly summary: "Exit 2 when any read leg was skipped";
        }];
        readonly usage: "[--initiative <ref> | --project <ref> | --repo <path> | --snapshot <file>] [--review-criteria <file>] [--closing-project <ref>]... [--exclude-project <ref>]... [--skip-review-files] [--strict]";
    };
}>;
export declare const TPM_ROWS: {
    readonly tpm: {
        readonly impl: "ts";
        readonly summary: "TPM hygiene: a read-only audit of initiatives, projects, Socrates capture and review setup (audit)";
    };
    readonly "tpm audit": {
        readonly summary: "Audit one initiative, project or repo for hygiene findings; reads only, writes nothing anywhere";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--initiative";
            readonly takesValue: true;
            readonly valueName: "ref";
            readonly summary: "An initiative by UUID, slug or short key (I-28); walks its sub-initiatives and projects";
        }, {
            readonly name: "--project";
            readonly takesValue: true;
            readonly valueName: "ref";
            readonly summary: "One project by UUID or exact name";
        }, {
            readonly name: "--repo";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "path";
            readonly summary: "One local repository (the default: the enclosing checkout, or the repos under this folder)";
        }, {
            readonly name: "--snapshot";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "file";
            readonly summary: "Audit a saved tpm-audit/v1 snapshot offline instead of reading anything";
        }, {
            readonly name: "--review-criteria";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "file";
            readonly summary: "Workspace Review Criteria as JSON (Linear MCP list_review_criteria)";
        }, {
            readonly name: "--closing-project";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "ref";
            readonly summary: "A project about to be marked Completed (id or name); flags what would be stranded in it";
        }, {
            readonly name: "--exclude-project";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "ref";
            readonly summary: "A project (id or exact name) another TPM owns; its issues, review Epics and findings are left out (repeatable)";
        }, {
            readonly name: "--skip-review-files";
            readonly takesValue: false;
            readonly summary: "Leave out the review findings that ask for git-file edits (.gitattributes, REVIEW.md)";
        }, {
            readonly name: "--strict";
            readonly takesValue: false;
            readonly summary: "Exit 2 when any read leg was skipped";
        }];
        readonly usage: "[--initiative <ref> | --project <ref> | --repo <path> | --snapshot <file>] [--review-criteria <file>] [--closing-project <ref>]... [--exclude-project <ref>]... [--skip-review-files] [--strict]";
    };
};
declare const _default: import("../../src/sdk").ErisPlugin<{
    readonly tpm: {
        readonly impl: "ts";
        readonly summary: "TPM hygiene: a read-only audit of initiatives, projects, Socrates capture and review setup (audit)";
    };
    readonly "tpm audit": {
        readonly summary: "Audit one initiative, project or repo for hygiene findings; reads only, writes nothing anywhere";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--initiative";
            readonly takesValue: true;
            readonly valueName: "ref";
            readonly summary: "An initiative by UUID, slug or short key (I-28); walks its sub-initiatives and projects";
        }, {
            readonly name: "--project";
            readonly takesValue: true;
            readonly valueName: "ref";
            readonly summary: "One project by UUID or exact name";
        }, {
            readonly name: "--repo";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "path";
            readonly summary: "One local repository (the default: the enclosing checkout, or the repos under this folder)";
        }, {
            readonly name: "--snapshot";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "file";
            readonly summary: "Audit a saved tpm-audit/v1 snapshot offline instead of reading anything";
        }, {
            readonly name: "--review-criteria";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "file";
            readonly summary: "Workspace Review Criteria as JSON (Linear MCP list_review_criteria)";
        }, {
            readonly name: "--closing-project";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "ref";
            readonly summary: "A project about to be marked Completed (id or name); flags what would be stranded in it";
        }, {
            readonly name: "--exclude-project";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "ref";
            readonly summary: "A project (id or exact name) another TPM owns; its issues, review Epics and findings are left out (repeatable)";
        }, {
            readonly name: "--skip-review-files";
            readonly takesValue: false;
            readonly summary: "Leave out the review findings that ask for git-file edits (.gitattributes, REVIEW.md)";
        }, {
            readonly name: "--strict";
            readonly takesValue: false;
            readonly summary: "Exit 2 when any read leg was skipped";
        }];
        readonly usage: "[--initiative <ref> | --project <ref> | --repo <path> | --snapshot <file>] [--review-criteria <file>] [--closing-project <ref>]... [--exclude-project <ref>]... [--skip-review-files] [--strict]";
    };
}>;
export default _default;
