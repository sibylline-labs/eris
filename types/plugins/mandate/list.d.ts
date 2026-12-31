/**
 * list.ts — `eris mandate list`: the mandates this login may read. It spends nothing.
 *
 *   eris mandate list [--session <id>] [--output json]
 *
 * Invariants:
 *  - It presents the login only: no handle is read, so an ambient `ERIS_MANDATE` is never sent.
 *  - `--output json` prints the service's list without each node's `jws`: the wire schema does not
 *    decode it. The adapter refuses a reply holding anything shaped like a handle or claim token.
 *
 * Exit status: 0 printed; 2 `mandate-usage` (nothing sent); 3 a precondition or a refusal, with empty stdout.
 */
import { type VerbContext } from "../../src/cli/gateway";
import { type MandateDeps } from "./common";
import type { MandateList } from "./wire";
/** The text rendering: one tab-separated line per mandate. */
export declare function listLines(list: MandateList): string[];
export declare function runMandateList(args: string[], ctx: VerbContext, deps?: MandateDeps): Promise<number>;
