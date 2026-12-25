/**
 * inspect.ts — `eris mandate inspect`: read one mandate and what it has spent. It spends nothing.
 *
 *   eris mandate inspect <mandate_id> [--session <id>]      by public id, as the login sees it
 *   eris mandate inspect [--mandate <mnd_ handle>] [--session <id>]   the mandate a handle holds
 *
 * Invariants:
 *  - An id wins over `ERIS_MANDATE` in the environment, so naming a mandate never presents a handle;
 *    an id beside an explicit `--mandate` is refused, since the two may name different mandates.
 *  - The handle stays `Redacted` and only the service's public view is printed. The adapter refuses a
 *    reply that echoes the handle it was sent.
 *
 * Exit status: 0 printed; 2 `mandate-usage` (nothing sent); 3 a precondition or a refusal, with empty stdout.
 */
import { type VerbContext } from "../../src/cli/gateway";
import { type MandateDeps } from "./common";
import { type MandateNodeRead } from "./wire";
/** The text rendering: one tab-separated line per fact. */
export declare function inspectLines(node: MandateNodeRead): string[];
export declare function runMandateInspect(args: string[], ctx: VerbContext, deps?: MandateDeps): Promise<number>;
