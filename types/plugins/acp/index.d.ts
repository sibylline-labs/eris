/**
 * The acp plugin's manifest: `eris acp <tpm|loop|review>`, the agent a Workbench coding worker starts
 * over stdio (docs/WORKBENCH.md). Rows plus a lazy handler thunk (docs/dev/PLUGINS.md).
 *
 * `acpPlugin(defaults)` is the same plugin with what a build supplies: the org's pulled, verified
 * policy tree. The default export has none, so it reads a repository's own `doctrine.md` or the
 * built-in defaults.
 */
import type { Outcome } from "../../packages/gates-contract/src/index";
import { type VerbContext } from "../../src/cli/plugin";
/** The org's pulled tree, verified: its doctrine and its profiles. */
export interface AcpPolicyTree {
    readonly doctrineFile: string;
    readonly profilesFile: string;
}
export interface AcpDefaults {
    /** The policy that governs `issue`, or the checkout when the session has none yet; null when no org resolves or none is pulled. Never pulls. */
    readonly pulled?: (ctx: VerbContext, req: {
        readonly cwd: string;
        readonly home: string;
        readonly issue?: string | undefined;
    }) => Promise<Outcome<AcpPolicyTree | null>>;
    /** The repositories the Linear coding worker already knows on this machine (its known checkouts); empty when unknown. */
    readonly checkouts?: (env: VerbContext["env"]) => Promise<ReadonlyArray<string>>;
}
export declare function acpPlugin(defaults?: AcpDefaults): import("../../src/sdk").ErisPlugin<{
    readonly acp: {
        readonly impl: "ts";
        readonly summary: "The Eris agents a Linear Workbench worker runs over stdio (loop, tpm, review); 'eris workbench setup' registers them";
    };
    readonly "acp loop": {
        readonly summary: "Work one issue: the doctrine picks the model and profile, and its plan streams to the host";
        readonly flags: readonly [{
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "file";
            readonly summary: "Read this doctrine file instead of the org's or the repository's";
        }, {
            readonly name: "--trace";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "file";
            readonly summary: "Append every frame to this file, credentials removed";
        }, {
            readonly name: "--runtime";
            readonly takesValue: true;
            readonly valueName: "claude|opencode";
            readonly summary: "Run sessions on this coding agent instead of the one the doctrine or the machine picks";
        }];
        readonly usage: "[--doctrine <file>] [--trace <file>] [--runtime claude|opencode]";
    };
    readonly "acp tpm": {
        readonly summary: "Coordinate a project's work in the folder the session opened";
        readonly flags: readonly [{
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "file";
            readonly summary: "Read this doctrine file instead of the org's or the repository's";
        }, {
            readonly name: "--trace";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "file";
            readonly summary: "Append every frame to this file, credentials removed";
        }, {
            readonly name: "--runtime";
            readonly takesValue: true;
            readonly valueName: "claude|opencode";
            readonly summary: "Run sessions on this coding agent instead of the one the doctrine or the machine picks";
        }];
        readonly usage: "[--doctrine <file>] [--trace <file>] [--runtime claude|opencode]";
    };
    readonly "acp review": {
        readonly summary: "Review a pull request without changing it: the doctrine picks an adversarial review, a Linear Review, both or none";
        readonly flags: readonly [{
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "file";
            readonly summary: "Read this doctrine file instead of the org's or the repository's";
        }, {
            readonly name: "--trace";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "file";
            readonly summary: "Append every frame to this file, credentials removed";
        }, {
            readonly name: "--runtime";
            readonly takesValue: true;
            readonly valueName: "claude|opencode";
            readonly summary: "Run sessions on this coding agent instead of the one the doctrine or the machine picks";
        }];
        readonly usage: "[--doctrine <file>] [--trace <file>] [--runtime claude|opencode]";
    };
}>;
declare const _default: import("../../src/sdk").ErisPlugin<{
    readonly acp: {
        readonly impl: "ts";
        readonly summary: "The Eris agents a Linear Workbench worker runs over stdio (loop, tpm, review); 'eris workbench setup' registers them";
    };
    readonly "acp loop": {
        readonly summary: "Work one issue: the doctrine picks the model and profile, and its plan streams to the host";
        readonly flags: readonly [{
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "file";
            readonly summary: "Read this doctrine file instead of the org's or the repository's";
        }, {
            readonly name: "--trace";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "file";
            readonly summary: "Append every frame to this file, credentials removed";
        }, {
            readonly name: "--runtime";
            readonly takesValue: true;
            readonly valueName: "claude|opencode";
            readonly summary: "Run sessions on this coding agent instead of the one the doctrine or the machine picks";
        }];
        readonly usage: "[--doctrine <file>] [--trace <file>] [--runtime claude|opencode]";
    };
    readonly "acp tpm": {
        readonly summary: "Coordinate a project's work in the folder the session opened";
        readonly flags: readonly [{
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "file";
            readonly summary: "Read this doctrine file instead of the org's or the repository's";
        }, {
            readonly name: "--trace";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "file";
            readonly summary: "Append every frame to this file, credentials removed";
        }, {
            readonly name: "--runtime";
            readonly takesValue: true;
            readonly valueName: "claude|opencode";
            readonly summary: "Run sessions on this coding agent instead of the one the doctrine or the machine picks";
        }];
        readonly usage: "[--doctrine <file>] [--trace <file>] [--runtime claude|opencode]";
    };
    readonly "acp review": {
        readonly summary: "Review a pull request without changing it: the doctrine picks an adversarial review, a Linear Review, both or none";
        readonly flags: readonly [{
            readonly name: "--doctrine";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "file";
            readonly summary: "Read this doctrine file instead of the org's or the repository's";
        }, {
            readonly name: "--trace";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "file";
            readonly summary: "Append every frame to this file, credentials removed";
        }, {
            readonly name: "--runtime";
            readonly takesValue: true;
            readonly valueName: "claude|opencode";
            readonly summary: "Run sessions on this coding agent instead of the one the doctrine or the machine picks";
        }];
        readonly usage: "[--doctrine <file>] [--trace <file>] [--runtime claude|opencode]";
    };
}>;
export default _default;
