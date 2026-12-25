/**
 * reads.ts — `eris gates recent | attestations | show | usage | retention | archive | linear-teams |
 * linear-projects`: the org's Gates reads, and the one write among them (the forensic retention window),
 * over the gates client on the `eris login` bearer (docs/GATES.md).
 *
 * Invariants:
 *  - Every verb reads only: `retention set` is the one write, and it prints `<old> -> <new>` on stderr
 *    before it sends, sends once, and sends nothing when the window already holds or `--dry-run` is given.
 *  - A reply is passed through as the gateway sent it (`--output json`), or rendered from its documented
 *    fields; the CLI restates no route shape beyond the retention and usage replies the client decodes.
 *  - The gateway decides who may read or save: a refusal is the failure block, never a local role check.
 */
import { type VerbContext } from "../../src/cli/plugin";
/** What the network and the directory are in a test; the process's own when absent. */
export interface ReadsDeps {
    readonly home?: string;
    readonly cwd?: string;
    readonly fetch?: typeof globalThis.fetch;
}
export declare const runRecent: (args: string[], ctx: VerbContext, deps?: ReadsDeps) => Promise<number>;
export declare const runAttestations: (args: string[], ctx: VerbContext, deps?: ReadsDeps) => Promise<number>;
export declare function runShow(args: string[], ctx: VerbContext, deps?: ReadsDeps): Promise<number>;
export declare function runUsage(args: string[], ctx: VerbContext, deps?: ReadsDeps): Promise<number>;
export declare function runRetention(args: string[], ctx: VerbContext, deps?: ReadsDeps): Promise<number>;
export declare function runArchive(args: string[], ctx: VerbContext, deps?: ReadsDeps): Promise<number>;
export declare function runLinear(kind: "teams" | "projects", args: string[], ctx: VerbContext, deps?: ReadsDeps): Promise<number>;
