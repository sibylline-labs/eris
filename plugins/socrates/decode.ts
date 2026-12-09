/**
 * decode.ts — one value through one contract schema, for the `eris socrates` verbs: the value with
 * unknown keys dropped, or each problem as a path and a line that says what was wanted. A rejected
 * value is never repeated in a problem.
 */

import * as Result from "effect/Result";
import type * as Schema from "effect/Schema";
import { HeraSchema } from "@sibylline-labs/hera/schema";

export interface Issue {
  readonly path: readonly PropertyKey[];
  readonly message: string;
}

export type Decoded<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly issues: readonly Issue[] };

/** The contract's own checks say "must be …", which is the whole message. An optional field's adds `| undefined`, which a flag or a file cannot give. */
const wanted = (i: { readonly expected: string; readonly message: string }): string => (i.expected.startsWith("must ") ? i.expected : i.message).replace(/ \| undefined$/, "");

export function decode<S extends Schema.Top>(schema: S, input: unknown): Decoded<S["Type"]> {
  const r = HeraSchema.decodeResult(schema, input);
  if (Result.isSuccess(r)) return { ok: true, value: r.success };
  return { ok: false, issues: r.failure.issues.map((i) => ({ path: i.path, message: wanted(i) })) };
}
