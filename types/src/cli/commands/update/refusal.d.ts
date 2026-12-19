/**
 * refusal.ts — how `eris update` stops: a `Refusal` carries the failure block's
 * input, thrown from wherever the cause is found and rendered once by the verb
 * (src/cli/commands/update.ts), so a failure is one block and nothing cascades.
 */
import type { ErisFailureInput } from "../../../../ts/lib/eris-fail";
export declare class Refusal extends Error {
    readonly input: ErisFailureInput;
    constructor(input: ErisFailureInput);
}
/** An error's own words on one line, fit to print in a failure block. */
export declare function reasonOf(e: unknown): string;
