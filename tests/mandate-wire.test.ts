/**
 * When `plugins/mandate/wire.ts`, a vendored copy of `mandate-contract/v1`, drifts from what the service
 * sends: a reply key it starts or stops requiring, or a scope it canonicalises differently, so a mandate
 * granted for a scope no longer covers it. The expected keys are written by hand. The service's source
 * is not in this repo, so nothing here compares the two.
 */

import { describe, expect, it } from "bun:test";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import { buildMandateRequestContext, loginBearer } from "../src/cli/gateway";
import { gatewayMandateShape } from "../plugins/mandate/gateway";
import {
  BreakGlassView,
  canonicalMandateScope,
  MANDATE_REQUEST_CONTEXT_SUMMARY_MAX,
  MandateBreakGlassVetoed,
  MandateClaimPending,
  MandateCredentialId,
  MandateMeStatus,
  MandateMinted,
  MandateNodeClaims,
  MandateNodeRead,
  MandateOrgPolicy,
  MandatePasskeyRemoved,
  MandatePasskeyView,
  MandatePolicySaved,
  MandatePolicyVersion,
  MandatePolicyView,
  MandateRequestContext,
  MandateRequestCreate,
  MandateRequestCreated,
  MandateRequestRejected,
  MandateRequestsList,
  MandateRequestView,
  MandateResourceId,
  MandateSignerRevoked,
  MandateSignersList,
  MandateSignUrl,
  MandateScope,
  MandateStatus,
  MandateUseGranted,
  parseMandateHandle,
  SignerGrantView,
} from "../plugins/mandate/wire";
import { startRegistry } from "./helpers/loopback";
import { makeMandateFake } from "./helpers/mandate-fake";
import { mandateGatewayAnswer, mandateGatewayState } from "./helpers/mandate-gateway";

const required = (schema: Schema.Top): string[] => {
  const ast = SchemaAST.toEncoded(schema.ast);
  if (!SchemaAST.isObjects(ast)) throw new Error("not an object schema");
  return ast.propertySignatures.filter((p) => !SchemaAST.isOptional(p.type)).map((p) => String(p.name));
};

describe("mandate-contract/v1, as the client reads it", () => {
  it("requires exactly the keys each reply carries", () => {
    /** When a reply schema starts requiring a key the service does not send: every call then exits 3 as a contract mismatch. */
    expect(
      Object.fromEntries(
        Object.entries({
          MandateMinted,
          MandateNodeClaims,
          MandateNodeRead,
          MandateRequestCreated,
          MandateClaimPending,
          MandateUseGranted,
          MandatePasskeyView,
          BreakGlassView,
          MandateMeStatus,
          MandateStatus,
          SignerGrantView,
          MandateSignersList,
          MandateSignerRevoked,
          MandateBreakGlassVetoed,
          MandateRequestView,
          MandateRequestsList,
          MandateRequestRejected,
          MandateOrgPolicy,
          MandatePolicyVersion,
          MandatePolicyView,
          MandatePolicySaved,
          MandatePasskeyRemoved,
        }).map(([k, s]) => [k, required(s)]),
      ),
    ).toEqual({
      MandateMinted: ["_tag", "mandate_id", "handle", "digest", "claims"],
      MandateNodeClaims: ["id", "parent", "root_id", "iat", "exp", "max_depth", "max_uses", "scopes", "principal", "holder_session"],
      MandateNodeRead: ["claims", "digest", "revoked", "uses_spent", "uses"],
      MandateRequestCreated: ["request_id", "sign_url", "claim_token", "expires_at"],
      MandateClaimPending: ["_tag", "request_id", "expires_at"],
      MandateUseGranted: ["_tag", "id", "use_id", "root_id", "scope", "chain_digest", "attestation", "used_at"],
      MandatePasskeyView: ["credential_id", "created_at"],
      BreakGlassView: ["id", "status", "initiated_at", "completes_at", "notified_at", "vetoed_at", "vetoed_by", "completed_at", "target_member_ids"],
      MandateMeStatus: [
        "member_id",
        "owner",
        "passkeys",
        "keys",
        "pending_owner",
        "admin_signer",
        "auditor",
        "break_glass_target",
        "can_enrol",
        "can_sign",
        "can_veto_break_glass",
      ],
      MandateStatus: ["has_owner", "two_owner_ratchet", "active_owner_count", "frozen", "break_glass", "me"],
      SignerGrantView: [
        "id",
        "kind",
        "grantor_member_id",
        "grantee_member_id",
        "ceiling",
        "exp",
        "status",
        "active",
        "created_at",
        "revoked_at",
        "revoked_by",
      ],
      MandateSignersList: ["grants"],
      MandateSignerRevoked: ["id", "status", "ended"],
      MandateBreakGlassVetoed: ["id", "status", "vetoed_at"],
      MandateRequestView: ["request_id", "status", "terms", "iat", "expires_at", "mandate_id"],
      MandateRequestsList: ["requests"],
      MandateRequestRejected: ["_tag", "request_id"],
      MandateOrgPolicy: ["ceilings", "defaults", "browser_mode", "browser_deny"],
      MandatePolicyVersion: ["version", "saved_at", "saved_by", "widened", "reasons", "use_id"],
      MandatePolicyView: ["version", "saved_at", "policy", "history"],
      MandatePolicySaved: ["version", "widened", "reasons", "use_id"],
      MandatePasskeyRemoved: ["removed"],
    });
  });

  // admits: algorithmic: verifies MandateResourceId and MandateCredentialId reject bearer prefixes, control bytes, empty values, and overlong inputs.
  it("validates MandateResourceId and MandateCredentialId bounds and rejects bearer prefixes", () => {
    /** When a resource id or credential id admits bearer-shaped input or control chars, a pasted handle or control sequence could reach a URL path or error line. */
    const okRes = (v: string) => Result.isSuccess(Schema.decodeUnknownResult(MandateResourceId)(v));
    const okCred = (v: string) => Result.isSuccess(Schema.decodeUnknownResult(MandateCredentialId)(v));
    const org = "01JZ8K3M4N5P6Q7R8S9T0V1W2Z";
    const sampleHandle = ["mnd", org, "A".repeat(43)].join("_");
    const sampleToken = ["mct", "B".repeat(43)].join("_");

    expect(okRes("sg_01JZ8K3M4N5P6Q7R8S9T0V1W21")).toBe(true);
    expect(okRes("bg:01JZ8K3M4N5P6Q7R8S9T0V1W21")).toBe(true);
    for (const bad of ["", "a".repeat(129), "../escape", "with space", sampleHandle, sampleToken, "MND_abc"]) {
      expect([bad, okRes(bad)]).toEqual([bad, false]);
    }

    expect(okCred("cred_backup_yubikey")).toBe(true);
    expect(okCred("a".repeat(1024))).toBe(true);
    for (const bad of ["", "a".repeat(1025), "line\nbreak", "esc\u001b[31m", sampleHandle, sampleToken, "mCt_abc"]) {
      expect([bad, okCred(bad)]).toEqual([bad, false]);
    }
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

  // admits: algorithmic: a sign_url the contract refuses (port above 65535, `..` segment) decodes as granted, so a link a signer is sent can leave its path; observed here at the decode of MandateRequestCreated.
  it("refuses a sign_url port above 65535 or a `..` path segment, and accepts a plain https link", () => {
    const ok = (url: string) => Result.isSuccess(Schema.decodeUnknownResult(MandateSignUrl)(url));
    expect(ok("https://sign.example.com/requests/abc")).toBe(true);
    expect(ok("https://sign.example.com:65535/requests/abc")).toBe(true);
    expect(ok("https://sign.example.com:65536/requests/abc")).toBe(false);
    expect(ok("https://sign.example.com:99999/requests/abc")).toBe(false);
    expect(ok("https://sign.example.com/requests/../abc")).toBe(false);
    expect(ok("https://sign.example.com/requests/..")).toBe(false);
    expect(ok("https://sign.example.com/requests/mnd_abc")).toBe(false);
  });

  // admits: algorithmic: verifies case-insensitive bearer lookaheads, C0/DEL/C1 control-char exclusion, 280-char summary bound, and strict session/block rex_target grammar that static types cannot enforce.
  it("validates MandateRequestContext and rejects bearer prefixes, control bytes, overlong summaries and arbitrary URLs", () => {
    /** When MandateRequestContext admits a bearer prefix, control escape or URL, the approval ceremony displays untrusted links or persists secrets in context metadata. */
    const decodeCtx = Schema.decodeUnknownResult(MandateRequestContext, { onExcessProperty: "error" });
    const decodeCreate = Schema.decodeUnknownResult(MandateRequestCreate, { onExcessProperty: "error" });
    const org = "01JZ8K3M4N5P6Q7R8S9T0V1W2Z";
    const sampleHandle = ["mnd", org, "A".repeat(43)].join("_");
    const sampleToken = ["mct", "B".repeat(43)].join("_");
    const full = {
      summary: "Push Gates policy: posture rapid-prototype changed",
      session: "session:ses_abc123",
      rex_target: "block:01a28c28-5c3d-70e6-ac7c-7a962997dfac",
    };

    for (const good of [
      full,
      { summary: "a".repeat(MANDATE_REQUEST_CONTEXT_SUMMARY_MAX) },
      { session: "ses_bare.1-2:3" },
      { rex_target: "session:01a28c1e-80e0-7f3e-b58c-151d81ba91de" },
      { rex_target: `block:${"a".repeat(64)}` },
      {},
    ]) {
      expect([good, Result.isSuccess(decodeCtx(good))]).toEqual([good, true]);
    }

    for (const bad of [
      { summary: "" },
      { summary: "a".repeat(MANDATE_REQUEST_CONTEXT_SUMMARY_MAX + 1) },
      { summary: "line1\nline2" },
      { summary: "esc\u001b[31mred" },
      { summary: "del\u007fchar" },
      { summary: "csi\u009b31mred" },
      { summary: `contains ${sampleHandle}` },
      { summary: `contains ${sampleHandle.toUpperCase()}` },
      { summary: `contains ${sampleToken}` },
      { summary: `contains ${"McT"}_mixed` },
      { session: sampleHandle },
      { session: sampleToken },
      { session: "has space" },
      { rex_target: "https://dash.example/mandate" },
      { rex_target: "raycast://script-commands/rex-goto?target=block:1" },
      { rex_target: "window:01a292da-8dc0-7ce8-80db-e561988718cf" },
      { rex_target: "block:foo_bar" },
      { rex_target: `block:${"a".repeat(65)}` },
      { summary: "ok", extra: "nope" },
    ]) {
      expect([bad, Result.isFailure(decodeCtx(bad))]).toEqual([bad, true]);
    }

    const terms = { exp: 1_800_000_000, max_depth: 0, max_uses: 1, scopes: ["sr:us:mandate:org:configure?surface=gates"] };
    const withCtx = decodeCreate({ terms, ttl_seconds: 300, context: full });
    expect(Result.isSuccess(withCtx)).toBe(true);
    if (Result.isSuccess(withCtx)) {
      expect(withCtx.success.ttl_seconds).toBe(300);
      expect(withCtx.success.context).toEqual(full);
    }
    const bare = decodeCreate({ terms });
    expect(Result.isSuccess(bare) && !("context" in bare.success) && !("ttl_seconds" in bare.success)).toBe(true);
  });

  // admits: boundary-io: verifies gatewayMandateShape.requestRoot serializes optional ttl_seconds and context over real loopback HTTP and omits them when absent.
  it("gateway requestRoot forwards ttl_seconds and context on POST /v1/mandates/requests and omits them when unset", async () => {
    /** When gateway requestRoot drops context or ttl_seconds, or sends undefined keys, the passkey ceremony loses pending change details or fails strict server validation: observed on the loopback POST bodies. */
    const org = "01JZ8K3M4N5P6Q7R8S9T0V1W2Z";
    const nowS = 1_794_400_000;
    const fake = makeMandateFake({ orgId: org, now: () => nowS });
    const state = mandateGatewayState(org, fake, "tok");
    const reg = await startRegistry(mandateGatewayAnswer(state));
    try {
      const api = gatewayMandateShape({ baseUrl: reg.url, auth: loginBearer("tok") });
      const terms = { exp: nowS + 300, max_depth: 0, max_uses: 1, scopes: ["sr:us:mandate:org:configure?surface=gates" as MandateScope] as [MandateScope] };
      const context = {
        summary: "Push Gates policy: active",
        session: "session:ses_wire_1",
        rex_target: "block:01a28c28-5c3d-70e6-ac7c-7a962997dfac",
      };
      await Effect.runPromise(api.requestRoot({ terms, ttlSeconds: 300, context }));
      await Effect.runPromise(api.requestRoot({ terms }));

      const bodies = reg.requests.map((r) => JSON.parse(r.body) as Record<string, unknown>);
      expect(bodies[0]).toEqual({ terms, ttl_seconds: 300, context });
      expect(bodies[1]).toEqual({ terms });
      expect(Object.keys(bodies[1]!)).toEqual(["terms"]);
    } finally {
      await reg.close();
    }
  });

  // admits: algorithmic: verifies buildMandateRequestContext prevents session: double-prefixing, falls back when CLAUDE_CODE_SESSION_ID is invalid, avoids lone UTF-16 surrogates on truncation, and replaces mnd_/mct_ summaries with fallbackSummary.
  it("buildMandateRequestContext normalizes session prefixes, falls back on invalid session, truncates safely across UTF-16 surrogates, and strips bearer summaries", async () => {
    // 1. Does not double-prefix session: when already prefixed on CLAUDE_CODE_SESSION_ID or OPENCODE_SESSION_ID.
    const c1 = await Effect.runPromise(
      buildMandateRequestContext({
        summary: "Push Gates policy",
        fallbackSummary: "Fallback",
        env: { CLAUDE_CODE_SESSION_ID: "session:ses_already_prefixed" },
      }),
    );
    expect(c1?.session).toBe("session:ses_already_prefixed");

    const c2 = await Effect.runPromise(
      buildMandateRequestContext({
        summary: "Push Gates policy",
        fallbackSummary: "Fallback",
        env: { OPENCODE_SESSION_ID: "session:ses_opencode_prefixed" },
      }),
    );
    expect(c2?.session).toBe("session:ses_opencode_prefixed");

    // 2. Invalid CLAUDE_CODE_SESSION_ID (spaces or bearer prefix) falls back to OPENCODE_SESSION_ID.
    const c3 = await Effect.runPromise(
      buildMandateRequestContext({
        summary: "Push Gates policy",
        fallbackSummary: "Fallback",
        env: { CLAUDE_CODE_SESSION_ID: "invalid with spaces", OPENCODE_SESSION_ID: "ses_valid_fallback" },
      }),
    );
    expect(c3?.session).toBe("session:ses_valid_fallback");

    // 3. Summary truncation strips trailing lone UTF-16 high surrogate before appending ellipsis.
    const rocketAtBoundary = `${"a".repeat(MANDATE_REQUEST_CONTEXT_SUMMARY_MAX - 2)}🚀tail`;
    const c4 = await Effect.runPromise(
      buildMandateRequestContext({
        summary: rocketAtBoundary,
        fallbackSummary: "Fallback",
        env: {},
      }),
    );
    expect(c4?.summary).toBe(`${"a".repeat(MANDATE_REQUEST_CONTEXT_SUMMARY_MAX - 2)}…`);
    expect(/[\uD800-\uDFFF]/.test(c4?.summary ?? "")).toBe(false);

    // 4. mnd_ or mct_ prefix (any case) in summary falls back to fallbackSummary.
    for (const poisoned of ["Push mnd_01JZ8K3M4N5P6Q7R8S9T0V1W2Z_secret", "Push MCT_secret_token"]) {
      const c5 = await Effect.runPromise(
        buildMandateRequestContext({
          summary: poisoned,
          fallbackSummary: "Safe fallback summary",
          env: {},
        }),
      );
      expect(c5?.summary).toBe("Safe fallback summary");
    }
  });
});
