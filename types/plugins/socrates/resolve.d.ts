/**
 * resolve.ts — `eris socrates resolve <epic>`, loaded only when `eris socrates
 * resolve` dispatches (./submit.ts routes the group).
 *
 * Asks the endpoint to resolve one closed review Epic and prints its receipt:
 * what was applied, what was carried over and to which Epic. With no Epic it
 * asks the endpoint to resolve every closed Epic it has no receipt for, and
 * prints one receipt per Epic. The server does
 * every Linear read and write; this verb names the Epic and, with --amend, the
 * edits to make to Done children before they are written.
 *
 * Invariants:
 *   - Nothing leaves the machine before `eris/outbound-scan` has run over the
 *     body: a gitleaks hit refuses it (`socrates-secret-detected`).
 *   - The request body is `SocratesResolveRequest`'s parse; the reply is read
 *     only through `SocratesResolveResponse` (./client.ts owns the exchange).
 *   - The client holds no Linear access, so it never finds closed Epics
 *     itself: a named Epic is the contract's request, and a bare run sends the
 *     sweep request, which names none and lets the server find them. The Epic's
 *     path comment still names the exact command.
 *   - A bare run stops calling when the server says nothing remains, or when a
 *     call resolved nothing (the Epics left are ones it skipped), so a run
 *     always ends; `--amend` needs an Epic, since an amendment names a child of one.
 *   - Only an Epic the server reports `failed` fails the run; one it left
 *     alone as open, too large, being settled or gone is printed and exits 0.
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
