/**
 * When `plugins/mandate/wire.ts`, a vendored copy of `mandate-contract/v1`, drifts from what the service
 * sends: a reply key it starts or stops requiring, or a scope it canonicalises differently, so a mandate
 * granted for a scope no longer covers it. The expected keys are written by hand. The service's source
 * is not in this repo, so nothing here compares the two.
 */

import { describe, expect, it } from "bun:test";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import { canonicalMandateScope, MandateClaimPending, MandateMinted, MandateNodeClaims, MandateNodeRead, MandateRequestCreated, MandateScope, MandateUseGranted, parseMandateHandle } from "../plugins/mandate/wire";

const required = (schema: Schema.Top): string[] => {
  const ast = SchemaAST.toEncoded(schema.ast);
  if (!SchemaAST.isObjects(ast)) throw new Error("not an object schema");
  return ast.propertySignatures.filter((p) => !SchemaAST.isOptional(p.type)).map((p) => String(p.name));
};

describe("mandate-contract/v1, as the client reads it", () => {
  it("requires exactly the keys each reply carries", () => {
    /** When a reply schema starts requiring a key the service does not send: every call then exits 3 as a contract mismatch. */
    expect(Object.fromEntries(Object.entries({ MandateMinted, MandateNodeClaims, MandateNodeRead, MandateRequestCreated, MandateClaimPending, MandateUseGranted }).map(([k, s]) => [k, required(s)]))).toEqual({
      MandateMinted: ["_tag", "mandate_id", "handle", "digest", "claims"],
      MandateNodeClaims: ["id", "parent", "root_id", "iat", "exp", "max_depth", "max_uses", "scopes", "principal", "holder_session"],
      MandateNodeRead: ["claims", "digest", "revoked", "uses_spent", "uses"],
      MandateRequestCreated: ["request_id", "sign_url", "claim_token", "expires_at"],
      MandateClaimPending: ["_tag", "request_id", "expires_at"],
      MandateUseGranted: ["_tag", "id", "use_id", "root_id", "scope", "chain_digest", "attestation", "used_at"],
    });
  });

  it("canonicalises parameter order and refuses wildcards, duplicates and bearers", () => {
    /** When two spellings of one scope stop meeting at one literal, or a bearer fits inside a scope that is shown and stored. */
    const canonical = "sr:us:mandate:surface:widen?surface=auth&work_ref=linear:ABC-1";
    expect(canonicalMandateScope("sr:us:mandate:surface:widen?work_ref=linear:ABC-1&surface=auth")).toBe(canonical);
    expect(canonicalMandateScope("sr:us:mandate:deploy:prod?apps=a,b")).toBe("sr:us:mandate:deploy:prod?apps=a,b");
    for (const bad of ["sr:us:mandate:surface:*", "sr:us:mandate:a:b?k=*", "sr:us:mandate:a:b?k=1&k=2", "sr:us:mandate:a:b?", "sr:us:mandate:a", "sr:us:mandate:a:b?k=MND_x", null]) {
      expect([bad, canonicalMandateScope(bad)]).toEqual([bad, null]);
    }
    expect(Result.isFailure(Schema.decodeUnknownResult(MandateScope)("sr:us:mandate:a:b?z=1&a=2"))).toBe(true);
  });

  it("parses a whole handle and nothing else", () => {
    /** When a truncated or padded handle is read as whole and presented. */
    const org = "01JZ8K3M4N5P6Q7R8S9T0V1W2Z";
    const secret = "A".repeat(43);
    const handle = ["mnd", org, secret].join("_");
    expect(parseMandateHandle(handle)).toEqual({ orgId: org, secret });
    for (const bad of [handle.slice(0, -1), `${handle}A`, ` ${handle}`, `${handle}\n`, handle.replace("mnd", "mct"), undefined]) expect(parseMandateHandle(bad)).toBeNull();
  });
});
