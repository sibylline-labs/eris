/**
 * schema.ts — the `policy:` contract as a JSON Schema (draft 2020-12) document, generated from the
 * Schema at run time, with each knob's explanation merged in as `x-eris-explain` and the floor as
 * data under `x-eris-floor`: the user-impact requirements no posture can lower, and the gates no
 * posture can turn off. JSON Schema cannot state the floor itself; `eris doctrine check` enforces it.
 */
export declare function policyJsonSchema(): Record<string, unknown>;
