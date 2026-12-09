/** A contract Schema's verdict on a value, for the suites that pin what a contract accepts. */

import * as Result from "effect/Result";
import type * as Schema from "effect/Schema";
import { HeraSchema } from "@sibylline-labs/hera/schema";

/** Whether `schema` decodes `input`, unknown keys dropped. */
export const accepts = (schema: Schema.Top, input: unknown): boolean => Result.isSuccess(HeraSchema.decodeResult(schema, input));

/** Whether `schema` decodes `input` when a key it does not name is refused. */
export const acceptsExactly = (schema: Schema.Top, input: unknown): boolean => Result.isSuccess(HeraSchema.decodeResultStrict(schema, input));
