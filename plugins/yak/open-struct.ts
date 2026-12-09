/** open-struct.ts — an object schema that keeps the keys it does not name. A plain `Schema.Struct` drops them. */

import * as Schema from "effect/Schema";

// lift-candidate: open-struct — a struct that passes unnamed keys through
export const openStruct = <const F extends Schema.Struct.Fields>(fields: F) => Schema.StructWithRest(Schema.Struct(fields), [Schema.Record(Schema.String, Schema.Unknown)]);
