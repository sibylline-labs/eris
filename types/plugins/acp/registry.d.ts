/**
 * registry.ts — what `eris acp` records about each Workbench session for `eris loop`
 * (`~/.eris/workbench/sessions/`, src/runtime/workbench-sessions.ts), and the guard that keeps a
 * Workbench loop off an issue a loop already holds.
 *
 * Invariants:
 *  - a session is recorded when it opens and removed when the host closes it; every prompt refreshes
 *    it, and a record idle for seven days is pruned when any agent starts;
 *  - the registry is advisory: a record that cannot be written never stops a session;
 *  - a loop session's first prompt that names an issue (`ABC-123`) is checked against this machine's
 *    claim ledger. A held claim refuses the prompt (`loop-claim-active`) unless its Rex block is
 *    provably gone; a claim with no Rex block, or one Rex could not answer for, refuses too. The
 *    issue is recorded only once the prompt is let through, so a refused session asks again;
 *  - only a loop session is checked, and only for the first issue it names.
 */
import type { AcpRole } from "../../packages/gates-contract/src/index";
import { type Runner } from "../../src/cli/gateway";
import type { ProxyRegistry } from "./proxy";
export interface RegistryInput {
    readonly home: string;
    readonly role: AcpRole;
    readonly runtime: string;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly runner: Runner;
    readonly now: () => number;
}
export declare function workbenchRegistry(i: RegistryInput): ProxyRegistry;
