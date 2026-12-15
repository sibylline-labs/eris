/**
 * resolve.ts — `eris socrates resolve <epic>`, loaded only when `eris socrates
 * resolve` dispatches (./submit.ts routes the group).
 *
 * Asks the endpoint to resolve one closed review Epic and prints its receipt:
 * what was applied, what was carried over and to which Epic. The server does
 * every Linear read and write; this verb names the Epic and, with --amend, the
 * edits to make to Done children before they are written.
 *
 * Invariants:
 *   - Nothing leaves the machine before `eris/outbound-scan` has run over the
 *     body: a gitleaks hit refuses it (`socrates-secret-detected`).
 *   - The request body is `SocratesResolveRequest`'s parse; the reply is read
 *     only through `SocratesResolveResponse` (./client.ts owns the exchange).
 *   - The Epic is required. The contract's request needs it, and the client
 *     holds no Linear access to find closed Epics itself; the Epic's path
 *     comment names the exact command.
 *   - A repeat run prints the server's stored receipt. The client keeps no
 *     state and cannot tell a first run from a repeat.
 *   - An amendment is never assumed applied: a resolved receipt that does not
 *     name every amended child fails (`socrates-amend-ignored`), since a server
 *     without amendments resolves the Epic with the filed text instead.
 */
import { type VerbContext } from "../../src/cli/plugin";
import { type SocratesDeps } from "./client";
export declare const RESOLVE_USAGE: string;
export declare function runResolve(args: string[], ctx: VerbContext, deps?: SocratesDeps): Promise<number>;
