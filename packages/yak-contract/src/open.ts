/**
 * An object schema that keeps the keys it does not name. The contract's plain
 * `Schema.Struct` drops them.
 */

import * as Schema from "effect/Schema";

export const openStruct = <const F extends Schema.Struct.Fields>(fields: F) => Schema.StructWithRest(Schema.Struct(fields), [Schema.Record(Schema.String, Schema.Unknown)]);
