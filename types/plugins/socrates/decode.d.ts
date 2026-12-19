/**
 * decode.ts — one value through one contract schema, for the `eris socrates` verbs: the value with
 * unknown keys dropped, or each problem as a path and a line that says what was wanted. A rejected
 * value is never repeated in a problem.
 */
import type * as Schema from "effect/Schema";
export interface Issue {
    readonly path: readonly PropertyKey[];
    readonly message: string;
}
export type Decoded<T> = {
    readonly ok: true;
    readonly value: T;
} | {
    readonly ok: false;
    readonly issues: readonly Issue[];
};
export declare function decode<S extends Schema.Top>(schema: S, input: unknown): Decoded<S["Type"]>;
