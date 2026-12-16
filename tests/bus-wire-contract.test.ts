/**
 * When `packages/bus-contract` stops matching the hub's frames: a server frame eris cannot read, or a
 * client frame the hub's strict decoder refuses. Observed by decoding each frame. The hub's source is
 * not in this repo, so nothing here compares the two.
 */

import { describe, expect, it, setDefaultTimeout } from "bun:test";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import {
  BUS_CI_EVENTS_PATH,
  BUS_SERVICE_TOKEN_HEADER,
  BusServerFrame,
  decodeBusClientFrame,
  decodeBusClientFrameV3,
  decodeBusServerFrameV3,
} from "eris/bus-contract";
import type { BusClientFrame } from "eris/bus-contract";

/** The tracker host an envelope URL must name; `acme` is no real workspace. */
const TRACKER = "https://linear.app";
setDefaultTimeout(60_000);

const ENVELOPE = {
  envelope: "bus-envelope@1",
  type: "linear.issue",
  action: "update",
  subjects: ["linear:issue:ABC-3607", "linear:team:ABC"],
  actor: "cbeb2b49-4949-432d-83ac-e03c02c91079",
  actor_trust: "operator",
  url: `${TRACKER}/acme/issue/ABC-3607`,
  occurred_at: "2026-11-04T10:00:00Z",
  delivery_id: "8f2c1a8e-6f0b-4b7e-9c3d-2a1b0c9d8e7f",
  facts: { state_type: "started" },
};

describe("ci wire constants", () => {
  // admits: boundary-io: eris and the hub disagree on the CI report route or the service-token header name; a literal only the exchange shows
  it("names the CI report route and the service token header the gateway sets", () => {
    expect(BUS_CI_EVENTS_PATH).toBe("/v1/bus/ci-events");
    expect(BUS_SERVICE_TOKEN_HEADER).toBe("x-bus-service-token");
  });
});

describe("bus-wire@3 contract", () => {
  // admits: an upstream change makes a server frame eris reads undecodable by the tolerant reader
  // the hub client uses; a runtime decode property
  it("decodes every server frame eris reads", () => {
    const decode = Schema.decodeUnknownResult(BusServerFrame);
    const frames = [
      { t: "hello", seq_head: 3, cursor: 2, floor: 0 },
      { t: "replayed", through: 3, floor: 0, more: false },
      { t: "event", seq: 3, envelope: ENVELOPE },
      { t: "acked", cursor: 3 },
      { t: "error", code: "ack_beyond_head" },
    ] as const;
    for (const frame of frames) {
      const result = decode(frame);
      expect(Result.isSuccess(result)).toBe(true);
      expect(Result.getOrThrow(result).t).toBe(frame.t);
    }
    expect(Result.isFailure(decode({ t: "event", seq: 0, envelope: ENVELOPE }))).toBe(true);
    expect(Result.isFailure(decode({ t: "hello", seq_head: 3, cursor: 2 }))).toBe(true);
  });

  // admits: the hub refuses the ack eris sends (bad_frame) after an upstream tightening; the hub's
  // strict decoder is the oracle, a runtime property
  it("accepts the ack frame eris sends under the hub's strict decoder", () => {
    const ack: BusClientFrame = { t: "ack", seq: 3 };
    const result = decodeBusClientFrame(JSON.parse(JSON.stringify(ack)));
    expect(Result.getOrThrow(result)).toEqual({ t: "ack", seq: 3 });
    expect(Result.isFailure(decodeBusClientFrame({ t: "ack", seq: 3, extra: 1 }))).toBe(true);
  });

  // admits: the hub refuses the replay frame eris sends at hello, so a reconnecting machine can
  // never fetch what it missed; the hub's strict decoder is the oracle
  it("accepts the replay frame eris sends under the hub's strict decoder", () => {
    const replay: BusClientFrame = { t: "replay", after: 0 };
    const result = decodeBusClientFrame(JSON.parse(JSON.stringify(replay)));
    expect(Result.getOrThrow(result)).toEqual({ t: "replay", after: 0 });
  });

  // admits: an upstream change makes a channel frame the hub sends to a `@3` client undecodable, so
  // the hub client would log `bus.frame_refused` for it (the roster reaches every member socket once
  // the channel flag is on); a runtime decode property
  it("decodes the channel and roster server frames and the widened error codes", () => {
    const decode = decodeBusServerFrameV3;
    const message = { channel: "bus-channel@1", kind: "agent.handback", to: "issue:ABC-1", delivery: "queue", body: "done" };
    const frames = [
      { t: "channel_event", c_seq: 1, session: "s1", from: "operator", sent_at: "2026-11-18T10:00:00Z", message },
      { t: "roster", sessions: [{ session: "s1", runtime: "sdk", caller_session: null, state: "idle", attached_at: "2026-11-18T10:00:00Z" }] },
      { t: "error", code: "scope_denied", ref: "pub-1" },
      { t: "error", code: "session_unknown" },
    ] as const;
    for (const frame of frames) expect(Result.getOrThrow(decode(frame)).t).toBe(frame.t);
    expect(Result.isFailure(decode({ t: "error", code: "nope" }))).toBe(true);
  });

  // admits: the hub refuses a channel frame eris sends over a direct socket after an upstream
  // tightening; the hub's strict decoder is the oracle
  it("accepts the channel client frames a direct session sends under the hub's strict decoder", () => {
    const message = { channel: "bus-channel@1", kind: "agent.nudge", to: "session:s2", delivery: "queue", body: "hi", reply_to: null };
    const frames = [
      { t: "session_attach", session: "s1", runtime: "sdk", agent: "worker", repo: "acme/app", issue: "ABC-5030" },
      { t: "subscribe", session: "s1", patterns: ["session:s1", "issue:ABC-5030"] },
      { t: "publish", id: "pub-1", session: "s1", message },
      { t: "channel_ack", session: "s1", c_seq: 1 },
      { t: "session_detach", session: "s1" },
    ] as const;
    for (const frame of frames) expect(Result.getOrThrow(decodeBusClientFrameV3(JSON.parse(JSON.stringify(frame)))).t).toBe(frame.t);
    expect(Result.isFailure(decodeBusClientFrameV3({ t: "subscribe", session: "s1", patterns: [] }))).toBe(true);
    expect(Result.isFailure(decodeBusClientFrameV3({ t: "publish", id: "p", session: "s1", message, extra: 1 }))).toBe(true);
  });
});
