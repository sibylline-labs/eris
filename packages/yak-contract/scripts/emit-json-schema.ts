/**
 * Emits schema/yak-v2.schema.json from the contract's Schemas: the contract for
 * consumers that are not TypeScript. The file is committed, and the repo's
 * tests fail when it differs from a fresh emit. Re-emit with `bun run
 * emit-schema` in this package.
 *
 * An object accepts unknown keys here, as the decoder does (it strips them): a
 * payload that still carries a dropped field such as `reporter` is valid.
 */

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as JsonSchema from "effect/JsonSchema";
import * as Schema from "effect/Schema";
import { YakCluster, YakObservation, YakReceipt, YakSubmission } from "../src/index";

export const SCHEMA_FILE = fileURLToPath(new URL("../schema/yak-v2.schema.json", import.meta.url));

export function buildJsonSchema(): string {
  const defs = { YakSubmission, YakReceipt, YakObservation, YakCluster };
  const definitions: Record<string, unknown> = {};
  for (const [name, schema] of Object.entries(defs)) {
    // A named leaf (a Hera id) is emitted as a `$ref` beside its own definition, so both are kept.
    const doc = JsonSchema.toDocumentDraft07(Schema.toJsonSchemaDocument(schema));
    Object.assign(definitions, doc.definitions, { [name]: doc.schema });
  }
  return `${JSON.stringify({ $schema: JsonSchema.META_SCHEMA_URI_DRAFT_07, title: "Eris Yaks wire contract v2", $ref: "#/definitions/YakSubmission", definitions }, null, 2)}\n`;
}

if (import.meta.main) writeFileSync(SCHEMA_FILE, buildJsonSchema());
