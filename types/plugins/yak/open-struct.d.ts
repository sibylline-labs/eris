/** open-struct.ts — an object schema that keeps the keys it does not name. A plain `Schema.Struct` drops them. */
import * as Schema from "effect/Schema";
export declare const openStruct: <const F extends Schema.Struct.Fields>(fields: F) => Schema.StructWithRest<Schema.Struct<F>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
