/**
 * The `bus.sock` NDJSON protocol: `eris bus run` decodes every request line strictly
 * before it acts on it, and the session client decodes every reply line the same way.
 */

import { describe, expect, it } from "bun:test";
import * as Result from "effect/Result";
import {
  ACK_MANY_MAX,
  LOCAL_LINE_MAX,
  LOCAL_ROSTER_MAX,
  PENDING_MAX,
  SESSION_KEY_MAX,
  decodeLocalReply,
  decodeLocalRequest,
  encodeLocal,
} from "../plugins/bus/local-wire";
import type { LocalReply, LocalRequest } from "../plugins/bus/local-wire";
import { BUS_ROSTER_MAX, decodeBusServerFrameV3 } from "eris/bus-contract";
import { HUB_FRAME_MAX_BYTES } from "../plugins/bus/hub";
import { busEnvelope } from "./helpers/bus-fixtures";

const line = (value: unknown): string => JSON.stringify(value);

describe("local protocol requests", () => {
  // admits: a well-formed request from `eris bus subscribe`/`ack` or the shim is refused, so the
  // verb fails bus-not-running-shaped against a live daemon; a runtime decode property
  it("decodes each request the clients send", () => {
    const requests: LocalRequest[] = [
      { op: "attach", pid: 4242 },
      { op: "subscribe", ancestry: [4243, 4242, 1], pattern: "linear:issue:*" },
      { op: "ack", ancestry: [4243], id: 17 },
      { op: "ack_many", ancestry: [4243], ids: [17, 18, 19] },
      { op: "pending", ancestry: [4243, 4242] },
      { op: "attach", pid: 4242, session_key: "ses_01JC2Z.a:b-c" },
      { op: "subscribe", ancestry: [4243, 4242], pattern: "linear:issue:*", from_now: true },
      { op: "subscribe", ancestry: [4243, 4242], pattern: "linear:issue:*", from_now: false },
      { op: "subscribe", ancestry: [4243, 4242], session_key: "ses_a", pattern: "linear:issue:*" },
      { op: "ack", ancestry: [4243], session_key: "ses_a", id: 17 },
      { op: "ack_many", ancestry: [4243], session_key: "ses_a", ids: [17] },
      { op: "pending", ancestry: [4243], session_key: "ses_a" },
      { op: "unwatch", ancestry: [4243, 4242], pattern: "linear:issue:ABC-1" },
      { op: "unwatch", ancestry: [4243], session_key: "ses_a", all: true },
    ];
    for (const request of requests) {
      expect(Result.getOrThrow(decodeLocalRequest(encodeLocal(request).trimEnd()))).toEqual(request);
    }
  });

  // admits: an unbounded or loosely typed line reaches the session table (a parked key, a float or
  // unsafe pid, an empty or 65-hop ancestry, an oversize pattern or line); the line is `unknown`
  // input from any local process, which no type can bound
  it.each([
    ["an undeclared key", line({ op: "attach", pid: 1, extra: true }), "schema"],
    ["a pending request with a pattern", line({ op: "pending", ancestry: [1], pattern: "linear:issue:*" }), "schema"],
    ["a pending request with an empty ancestry", line({ op: "pending", ancestry: [] }), "schema"],
    ["pid 0", line({ op: "attach", pid: 0 }), "schema"],
    ["a fractional pid", line({ op: "attach", pid: 1.5 }), "schema"],
    ["an unsafe pid", line({ op: "attach", pid: Number.MAX_SAFE_INTEGER + 2 }), "schema"],
    ["a string pid", line({ op: "attach", pid: "1" }), "schema"],
    ["an empty ancestry", line({ op: "ack", ancestry: [], id: 1 }), "schema"],
    ["a 65-hop ancestry", line({ op: "ack", ancestry: Array.from({ length: 65 }, (_, i) => i + 1), id: 1 }), "schema"],
    ["an oversize pattern", line({ op: "subscribe", ancestry: [1], pattern: `linear:${"a".repeat(250)}*` }), "schema"],
    ["a string from_now", line({ op: "subscribe", ancestry: [1], pattern: "linear:*", from_now: "true" }), "schema"],
    ["a numeric from_now", line({ op: "subscribe", ancestry: [1], pattern: "linear:*", from_now: 1 }), "schema"],
    ["a null from_now", line({ op: "subscribe", ancestry: [1], pattern: "linear:*", from_now: null }), "schema"],
    ["an ack_many with no ids", line({ op: "ack_many", ancestry: [1], ids: [] }), "schema"],
    ["an ack_many over ACK_MANY_MAX ids", line({ op: "ack_many", ancestry: [1], ids: Array.from({ length: ACK_MANY_MAX + 1 }, (_, i) => i + 1) }), "schema"],
    ["an ack_many with a fractional id", line({ op: "ack_many", ancestry: [1], ids: [1.5] }), "schema"],
    ["an unknown op", line({ op: "unsubscribe", ancestry: [1], pattern: "linear:*" }), "schema"],
    ["a non-JSON line", "{op:attach}", "not_json"],
    ["an empty session_key", line({ op: "attach", pid: 1, session_key: "" }), "schema"],
    ["a session_key over SESSION_KEY_MAX", line({ op: "attach", pid: 1, session_key: "k".repeat(SESSION_KEY_MAX + 1) }), "schema"],
    ["a session_key with a space", line({ op: "ack", ancestry: [1], session_key: "ses a", id: 1 }), "schema"],
    ["a session_key with a slash", line({ op: "pending", ancestry: [1], session_key: "ses/a" }), "schema"],
    ["a numeric session_key", line({ op: "subscribe", ancestry: [1], session_key: 7, pattern: "linear:*" }), "schema"],
    ["a null session_key", line({ op: "attach", pid: 1, session_key: null }), "schema"],
    ["an unwatch with neither pattern nor all", line({ op: "unwatch", ancestry: [1] }), "schema"],
    ["an unwatch with both pattern and all", line({ op: "unwatch", ancestry: [1], pattern: "linear:issue:*", all: true }), "schema"],
    ["an unwatch with all: false", line({ op: "unwatch", ancestry: [1], all: false }), "schema"],
    ["a line over LOCAL_LINE_MAX bytes", line({ op: "attach", pid: 1, pad: "é".repeat(LOCAL_LINE_MAX / 2) }), "oversize"],
  ] as const)("refuses %s", (_name, raw, reason) => {
    const result = decodeLocalRequest(raw);
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) expect(result.failure).toBe(reason);
  });
});

describe("local protocol replies", () => {
  // admits: a reply the daemon writes (an event line above all) does not decode on the session
  // side, so the shim drops every pushed event; encode and decode are two code paths
  it("round-trips every reply the daemon writes", () => {
    const replies: LocalReply[] = [
      { op: "attached", pid: 4242 },
      { op: "attached", pid: 4242, session_key: "ses_a" },
      { op: "subscribed", pid: 4242, pattern: "linear:issue:*" },
      { op: "subscribed", pid: 4242, session_key: "ses_a", pattern: "linear:issue:*" },
      { op: "subscribed", pid: 4242, pattern: "linear:issue:*", stale_ms: 48_000 },
      { op: "subscribed", pid: 4242, pattern: "linear:issue:*", hub_terminal: "unsubscribed" },
      { op: "acked", id: 17, state: "handled" },
      { op: "acked", id: 17, state: "already" },
      { op: "acked_many", handled: 2, already: 1, unknown: [99] },
      { op: "acked_many", handled: 0, already: 0, unknown: [] },
      { op: "event", id: 17, envelope: busEnvelope(17) },
      { op: "pending", events: [{ id: 17, envelope: busEnvelope(17) }], more: 0 },
      { op: "pending", events: [], more: 3, stale_ms: 60_000 },
      { op: "pending", events: [], more: 0, hub_terminal: "refused" },
      { op: "unwatched", pid: 4242, removed: ["linear:issue:ABC-1"] },
      { op: "unwatched", pid: 4242, session_key: "ses_a", removed: [], stale_ms: 12_000 },
      { op: "unwatched", pid: 4242, removed: ["linear:issue:ABC-1"], hub_terminal: "unsubscribed" },
      { op: "unwatched", pid: 4242, removed: [], hub_terminal: "refused" },
      { op: "error", code: "too_many_patterns" },
      {
        op: "status",
        pid: 1,
        version: "v0.0.0",
        build: null,
        exe: "/usr/local/bin/eris",
        started_at: "2026-11-11T10:00:00.000Z",
        hub: "connected",
        sessions: [
          { pid: 10, patterns: [] },
          { pid: 10, session_key: "ses_a", patterns: ["linear:issue:*"] },
        ],
        channel_sessions: [
          { session: "ses_legacy", runtime: "opencode" },
          { session: "ses_live", runtime: "opencode", pid: 10, push_live: true, unshown_wakes: 0 },
          { session: "0b1f6c2e-3d4a-4b5c-8d6e-7f8091a2b3c4", runtime: "claude-code", pid: null, push_live: false, unshown_wakes: 3 },
        ],
      },
      {
        op: "status",
        pid: 1,
        version: "v0.0.0",
        build: null,
        exe: "/usr/local/bin/eris",
        started_at: "2026-11-11T10:00:00.000Z",
        hub: "refused",
        hub_refusal: { status: 403, code: "scope_denied", at: "2026-11-12T10:00:00.000Z" },
        sessions: [],
      },
      {
        op: "status",
        pid: 1,
        version: "v0.0.0",
        build: null,
        exe: "/usr/local/bin/eris",
        started_at: "2026-11-11T10:00:00.000Z",
        hub: "refused",
        hub_refusal: { status: 401, at: "2026-11-12T10:00:00.000Z" },
        sessions: [],
      },
    ];
    for (const reply of replies) {
      const encoded = encodeLocal(reply);
      expect(encoded.endsWith("\n")).toBe(true);
      expect(Result.getOrThrow(decodeLocalReply(encoded.trimEnd()))).toEqual(reply);
    }
    const refused = { op: "status", pid: 1, version: "v", build: null, exe: "e", started_at: "t", hub: "refused", sessions: [] };
    expect(Result.isFailure(decodeLocalReply(line({ ...refused, hub_refusal: { status: 0, at: "t" } })))).toBe(true);
    expect(Result.isFailure(decodeLocalReply(line({ ...refused, hub_refusal: { status: 403 } })))).toBe(true);
    expect(Result.isFailure(decodeLocalReply(line({ ...refused, channel_sessions: [{ session: "ses_x", runtime: "opencode", pid: 0 }] })))).toBe(true);
    expect(Result.isFailure(decodeLocalReply(line({ ...refused, channel_sessions: [{ session: "ses_x", runtime: "opencode", unshown_wakes: -1 }] })))).toBe(true);
    expect(Result.isSuccess(decodeLocalReply(line(refused)))).toBe(true);
    expect(Result.isFailure(decodeLocalReply(line({ op: "error", code: "nope" })))).toBe(true);
    expect(Result.isFailure(decodeLocalReply(line({ op: "attached", pid: 1, session_key: "" })))).toBe(true);
    expect(Result.isFailure(decodeLocalReply(line({ op: "pending", events: [], more: 0, stale_ms: 0 })))).toBe(true);
    expect(Result.isFailure(decodeLocalReply(line({ op: "subscribed", pid: 1, pattern: "linear:issue:*", stale_ms: -5 })))).toBe(true);
    expect(Result.isFailure(decodeLocalReply(line({ op: "subscribed", pid: 1, pattern: "linear:issue:*", hub_terminal: "connecting" })))).toBe(true);
    expect(Result.isFailure(decodeLocalReply(line({ op: "unwatched", pid: 1, removed: [], hub_terminal: "connecting" })))).toBe(true);
  });

  // admits: a pending reply past the cap or with a negative remainder decodes, so a hostile or
  // newer daemon overruns the verb's output bound; the bound is a runtime property of the line
  it("refuses a pending reply over PENDING_MAX events or with a negative remainder", () => {
    const event = { id: 1, envelope: busEnvelope(1) };
    expect(Result.isFailure(decodeLocalReply(line({ op: "pending", events: Array(PENDING_MAX + 1).fill(event), more: 0 })))).toBe(true);
    expect(Result.isFailure(decodeLocalReply(line({ op: "pending", events: [], more: -1 })))).toBe(true);
    expect(Result.isSuccess(decodeLocalReply(line({ op: "pending", events: Array(PENDING_MAX).fill(event), more: 0 })))).toBe(true);
  });
});

describe("ack_many line size", () => {
  // admits: ACK_MANY_MAX ids of the widest legal digits plus the widest ancestry and session key exceed
  // LOCAL_LINE_MAX, so a legal batch is refused `oversize` by the daemon; byte arithmetic no type holds.
  it("fits the widest legal ack_many request under LOCAL_LINE_MAX", () => {
    const widest: LocalRequest = {
      op: "ack_many",
      ancestry: Array.from({ length: 64 }, () => Number.MAX_SAFE_INTEGER),
      session_key: "k".repeat(SESSION_KEY_MAX),
      ids: Array.from({ length: ACK_MANY_MAX }, (_, i) => Number.MAX_SAFE_INTEGER - i),
    };
    expect(Buffer.byteLength(encodeLocal(widest).trimEnd(), "utf8")).toBeLessThanOrEqual(LOCAL_LINE_MAX);
  });
});

describe("roster size", () => {
  /** BUS_ROSTER_MAX sessions, each field at its contract regex's longest legal value. */
  const widestRoster = Array.from({ length: BUS_ROSTER_MAX }, (_, i) => ({
    session: String(i).padStart(128, "s"),
    runtime: "claude-code",
    agent: "a".repeat(64),
    repo: `${"o".repeat(39)}/${"r".repeat(100)}`,
    issue: `${"A".repeat(10)}-${"1".repeat(10)}`,
    lane: "l".repeat(64),
    caller_session: String(i).padStart(128, "c"),
    state: "wedged",
    attached_at: "2026-11-18T18:00:00.000Z",
    last_active_at: "2026-11-18T18:00:00.000Z",
  }));

  // admits: algorithmic: a full roster of the widest legal entries exceeds HUB_FRAME_MAX_BYTES, so the
  // daemon drops the hub's roster frame (checked before parse) and `eris bus roster` never sees a full
  // org; byte arithmetic over the contract's regex bounds, which no type holds.
  it("fits the widest legal roster frame under HUB_FRAME_MAX_BYTES", () => {
    const frame = { t: "roster", sessions: widestRoster };
    expect(Result.isSuccess(decodeBusServerFrameV3(frame))).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(frame), "utf8")).toBeLessThanOrEqual(HUB_FRAME_MAX_BYTES);
  });

  // admits: algorithmic: the daemon's `roster` reply carrying that full roster is longer than the cap
  // `eris bus roster` decodes it under, so the verb reports a bad reply for a full org; byte arithmetic
  // over the same regex bounds.
  it("decodes the widest legal roster reply under LOCAL_ROSTER_MAX", () => {
    const reply = encodeLocal({ op: "roster", hub: "handing_over", received_at: "2026-11-18T18:00:00.000Z", sessions: widestRoster } as LocalReply).trimEnd();
    expect(Result.isSuccess(decodeLocalReply(reply, LOCAL_ROSTER_MAX))).toBe(true);
  });
});
