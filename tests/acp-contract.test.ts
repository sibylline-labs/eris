/**
 * The ACP contract (`plugins/acp/contract.ts`), its sanitizer (`plugins/acp/sanitizer.ts`) and the
 * in-memory fakes (`plugins/acp/fakes.ts`). Frame and answer shapes follow what a Workbench coding
 * worker sends on the wire: a session's MCP servers arrive with bearer headers, a form is answered
 * `accept` with the chosen const, and an unanswered form is `cancel`.
 *
 * Token-shaped values are assembled at run time, so no literal trips a secret scanner.
 */

import { describe, expect, it } from "bun:test";
import * as Result from "effect/Result";
import { decodeFrame, doorSignoffForm, readDoorSignoff, WORKBENCH_FIELD_KEYS } from "../plugins/acp/contract";
import { connectFakes, FakeAcpBackend, FakeAcpClient, FakeRpcError } from "../plugins/acp/fakes";
import { ACP_REDACTED, AcpSanitizer } from "../plugins/acp/sanitizer";

const GH = ["ghp", "_", "R7b2kQ9xZt4mW8vN1cY6pL3sH5dJ0fA2gE9u"].join("");
const BEARER = ["lin", "_oauth_", "8f3c1e9a7b2d4f6e0a1c3b5d7e9f1a2b3c4d5e6f7a8b9c0d"].join("");
const AWS = ["AKIA", "Z7Q2", "X9VB", "4MNT", "8KLP"].join("");

const sessionNew = {
  jsonrpc: "2.0",
  id: 2,
  method: "session/new",
  params: {
    cwd: "/work/repo",
    mcpServers: [{ type: "http", name: "linear", url: "http://127.0.0.1:64917/mcp", headers: [{ name: "Authorization", value: `Bearer ${BEARER}` }] }],
    additionalDirectories: ["/work/repo/.git"],
  },
};
const prompt = {
  jsonrpc: "2.0",
  id: 3,
  method: "session/prompt",
  params: { sessionId: "s1", prompt: [{ type: "text", text: `deploy with GITHUB_TOKEN=${GH} and key ${AWS}` }], _meta: { env: { apiKey: "plain-looking-value" } } },
};

describe("AcpSanitizer", () => {
  // admits: boundary-io: a seeded credential in a header, a prompt or a secret-named field must never reach a trace or a public write; the scan is regex over untrusted text, which no type checks.
  it("scrubs seeded credentials from a trace and refuses them outbound", () => {
    const traced = JSON.stringify([AcpSanitizer.trace(sessionNew).value, AcpSanitizer.traceLine(JSON.stringify(prompt)).value]);
    for (const secret of [GH, BEARER, AWS, "plain-looking-value"]) expect(traced).not.toContain(secret);
    expect(traced).toContain(ACP_REDACTED);
    expect(traced).toContain('"cwd":"/work/repo"');
    expect(AcpSanitizer.trace(sessionNew).counts.header).toBe(1);
    expect(AcpSanitizer.traceLine(`not json ${GH}`).value).toEqual({ unparsed: true, bytes: GH.length + 9 });

    const out = AcpSanitizer.outbound({ summary: "receipt", evidence: `token ${GH}` });
    expect(out.kind).toBe("secret");
    expect(JSON.stringify(out)).not.toContain(GH);
    expect(out.kind === "secret" ? out.hits.map((h) => h.field) : []).toContain("evidence");
    expect(AcpSanitizer.outbound({ summary: "clean text" })).toMatchObject({ kind: "clean", fields: { summary: "clean text" } });
  });
});

describe("door sign-off forms", () => {
  // admits: boundary-io: the host's answer is untrusted JSON; only an exact approve may read as a human sign-off, and the answer shapes here are the ones a Workbench host returned live (accept with the const, cancel when the user typed a chat message instead).
  it("reads only an exact approve as approved", () => {
    expect(readDoorSignoff({ action: "accept", content: { decision: "approve" } })).toBe("approved");
    expect(readDoorSignoff({ action: "accept", content: { decision: "deny" } })).toBe("denied");
    expect(readDoorSignoff({ action: "decline" })).toBe("denied");
    for (const a of [{ action: "cancel" }, { action: "accept", content: { decision: "approve anyway" } }, { action: "accept", content: { decision: "Approve" } }, { action: "accept" }, { action: "accept", content: null }, null, "approve", { action: "accept", content: { decision: ["approve"] } }]) {
      expect({ a, read: readDoorSignoff(a) }).toEqual({ a, read: "cancelled" });
    }
    const form = doorSignoffForm("s1", "Merge the auth change?");
    for (const field of Object.values(form.requestedSchema.properties)) for (const k of Object.keys(field)) expect(WORKBENCH_FIELD_KEYS as readonly string[]).toContain(k);
  });
});

describe("decodeFrame", () => {
  // admits: boundary-io: stdio lines from a host or runtime are untrusted; anything that is not a JSON-RPC 2.0 frame must fail without echoing the line, which may carry a bearer.
  it("decodes frames and refuses non-frames without quoting them", () => {
    expect(Result.isSuccess(decodeFrame(JSON.stringify(sessionNew)))).toBe(true);
    expect(Result.isSuccess(decodeFrame('{"jsonrpc":"2.0","id":2,"error":{"code":-32602,"message":"Only forms of choice and free-text fields are supported"}}'))).toBe(true);
    for (const bad of [`{"jsonrpc":"1.0","id":1,"method":"x","token":"${GH}"}`, `oops ${GH}`, "[]"]) {
      const r = decodeFrame(bad);
      expect(Result.isFailure(r)).toBe(true);
      expect(Result.isFailure(r) ? r.failure : "").not.toContain(GH);
    }
  });
});

describe("FakeAcpClient ↔ FakeAcpBackend", () => {
  // admits: integration: the fakes are what every role's tests run on; a session must open, switch model, stream updates and carry a door form through the real codec, or those tests pass against a wire no host speaks.
  it("runs a session with a config change, an update stream and a door form", async () => {
    const backend = new FakeAcpBackend({
      configOptions: [{ id: "model", name: "Model", type: "select", currentValue: "auto", options: [{ value: "auto", name: "Auto (Doctrine)" }, { value: "opus", name: "Opus" }] }],
      onPrompt: async (ctx) => {
        ctx.update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "doctrine: rapid-prototype" } });
        const answer = await ctx.elicit(doorSignoffForm(ctx.sessionId, "Merge the one-way change?"));
        ctx.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: readDoorSignoff(answer) } });
        return "end_turn";
      },
    });
    const approve = connectFakes(new FakeAcpClient({ onElicit: async () => ({ action: "accept", content: { decision: "approve" } }) }), backend).client;
    expect(await approve.initialize()).toMatchObject({ protocolVersion: 1 });
    const { sessionId, configOptions } = await approve.newSession("/work/repo");
    expect(configOptions?.[0]?.currentValue).toBe("auto");
    expect(await approve.setConfigOption(sessionId, "model", "opus")).toMatchObject({ configOptions: [{ currentValue: "opus" }] });
    await expect(approve.setConfigOption(sessionId, "model", "nope")).rejects.toBeInstanceOf(FakeRpcError);
    expect(await approve.prompt(sessionId, "ship it")).toEqual({ stopReason: "end_turn" });
    expect(approve.updates.map((u) => u.update.sessionUpdate)).toEqual(["agent_thought_chunk", "agent_message_chunk"]);
    expect(approve.updates[1]?.update).toMatchObject({ content: { text: "approved" } });
    await approve.close(sessionId);
    await expect(approve.prompt(sessionId, "again")).rejects.toBeInstanceOf(FakeRpcError);

    const nobody = connectFakes(new FakeAcpClient(), backend).client;
    const s2 = await nobody.newSession("/work/repo");
    await nobody.prompt(s2.sessionId, "ship it");
    expect(nobody.forms).toHaveLength(1);
    expect(nobody.updates.at(-1)?.update).toMatchObject({ content: { text: "cancelled" } });
  });
});
