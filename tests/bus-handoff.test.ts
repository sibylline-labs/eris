/**
 * A session moving between this machine and another: a real `startBus` daemon against the loopback hub's
 * ownership rules (tests/helpers/bus-hub.ts), with an OpenCode-shaped session (its local key is its bus
 * session id) on `bus.sock`. The session's own socket is the oracle for what was delivered here, the hub
 * for what the next owner would be sent.
 */

import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { requestBus } from "../plugins/bus/client";
import { startBus } from "../plugins/bus/daemon";
import type { BusHandle, StartBusOptions } from "../plugins/bus/daemon";
import type { LocalReply, LocalRequest } from "../plugins/bus/local-wire";
import { PRESETS, PRIOR_PRESETS } from "../plugins/bus/subscription-filter";
import { busEnvelope } from "./helpers/bus-fixtures";
import { sandbox } from "./helpers/blackbox";
import type { Sandbox } from "./helpers/blackbox";
import { startBusHub } from "./helpers/bus-hub";
import type { BusHub } from "./helpers/bus-hub";

setDefaultTimeout(60_000);

const S = "ses_move";
const GLOB = "linear:issue:*";
const token = `sib_test_${crypto.randomUUID().replaceAll("-", "")}`;

let sb: Sandbox;
let hub: BusHub;
let bus: BusHandle | null = null;
let logText = "";
const closers: (() => void)[] = [];

async function until(predicate: () => boolean | Promise<boolean>, label: string): Promise<void> {
  const end = Date.now() + 4000;
  while (!(await predicate())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}; log:\n${logText}`);
    await Bun.sleep(10);
  }
}

async function startDaemon(extra: Partial<StartBusOptions> = {}): Promise<BusHandle> {
  const before = logText.split('"bus.connected"').length;
  bus = await Effect.runPromise(
    startBus({
      dir: join(sb.home, ".eris"),
      identity: { version: "v9.9.9", build: "build-a", exe: "/opt/eris/bin/eris" },
      login: { url: hub.url, token },
      stderr: (chunk) => void (logText += chunk),
      backoff: () => 10,
      hostname: "test-host",
      ...extra,
    }),
  );
  await until(() => logText.split('"bus.connected"').length > before, "the hub connection");
  return bus;
}

async function call(request: LocalRequest): Promise<LocalReply> {
  if (bus === null) throw new Error("no daemon");
  const reply = await requestBus(bus.socketPath, request);
  if (Result.isFailure(reply)) throw new Error(`requestBus failed: ${JSON.stringify(reply.failure)}`);
  return reply.success;
}

interface Host {
  readonly events: number[];
  readonly messages: number[];
}

/** An OpenCode host: one connection attached as `(pid, S)`, bound to the channel with itself as the push target. */
async function host(pid = process.pid): Promise<Host> {
  const got: Host = { events: [], messages: [] };
  let attached = false;
  let partial = "";
  const socket = await Bun.connect({
    unix: bus?.socketPath ?? "",
    socket: {
      open: (s) => void s.write(`${JSON.stringify({ op: "attach", pid, session_key: S })}\n`),
      data: (_s, chunk) => {
        partial += chunk.toString();
        const lines = partial.split("\n");
        partial = lines.pop() ?? "";
        for (const line of lines) {
          const reply = JSON.parse(line) as { op: string; id: number; c_seq: number };
          if (reply.op === "attached") attached = true;
          if (reply.op === "event") got.events.push(reply.id);
          if (reply.op === "channel_event") got.messages.push(reply.c_seq);
        }
      },
    },
  });
  closers.push(() => socket.end());
  await until(() => attached, "the attach");
  await call({ op: "channel_bind", session: S, runtime: "opencode", agent: "tpm", ancestry: [pid], session_key: S });
  return got;
}

/** Subscribe, and wait for a subject to reach the hub: its cursor starts at the head of that moment. */
async function subscribe(pattern: string): Promise<void> {
  await call({ op: "subscribe", ancestry: [process.pid], session_key: S, pattern, from_now: true });
  if (!pattern.startsWith("exclude:")) await hub.until(() => hub.eventSession(S)?.patterns.includes(pattern) === true, `the hub's ${pattern}`);
}
const ack = (id: number) => call({ op: "ack", ancestry: [process.pid], session_key: S, id });
const stateOf = async (): Promise<string> => {
  const status = await call({ op: "status" });
  return status.op === "status" ? (status.handoffs?.find((h) => h.session === S)?.state ?? "local") : status.op;
};
const message = (cSeq: number) =>
  hub.sendRaw(
    JSON.stringify({
      t: "channel_event",
      c_seq: cSeq,
      session: S,
      from: "operator",
      sent_at: "2026-11-18T10:00:00.000Z",
      message: { channel: "bus-channel@1", kind: "agent.nudge", to: `session:${S}`, delivery: "steer", body: `m${cSeq}` },
    }),
  );
const attaches = () => hub.memberFrames.filter((f) => f.t === "session_attach" && f.session === S).length;
const push = (n: number) => hub.push(busEnvelope(n));

beforeEach(() => {
  sb = sandbox("eris-bus-handoff-");
  hub = startBusHub();
  logText = "";
});

afterEach(async () => {
  for (const close of closers.splice(0)) close();
  await bus?.stop();
  bus = null;
  hub.stop();
  sb.cleanup();
});

describe("a session moving between machines", () => {
  // admits: integration: across the ownership change an event is lost (nobody is sent it) or repeated (both are, or the laptop replays what the other owner acked); only the running daemon against the hub's rules shows it
  it("delivers every event and message once across local, away and local again", async () => {
    await startDaemon();
    const s = await host();
    await subscribe(GLOB);
    push(1);
    await until(() => s.events.length === 1, "event 1");
    await ack(1);
    await hub.until(() => hub.eventSession(S)?.cursor === 1, "the mirrored cursor");

    expect(await call({ op: "session_pause", session: S })).toEqual({ op: "session_state", session: S, state: "paused" });
    push(2);
    message(1);
    await until(() => logText.includes('"bus.channel_frame"'), "the held message");
    expect(s).toEqual({ events: [1], messages: [] });

    expect(hub.takeSession(S)).toEqual([2]);
    await until(async () => (await stateOf()) === "away", "away");
    push(3);
    push(4);
    hub.ackAway(S, 3);
    const before = attaches();
    await call({ op: "channel_bind", session: S, runtime: "opencode", ancestry: [process.pid], session_key: S });
    expect(attaches()).toBe(before);

    expect(await call({ op: "session_resume", session: S })).toMatchObject({ state: "local" });
    await until(() => s.events.length === 2, "the event the other machine did not ack");
    message(1);
    push(5);
    await until(() => s.events.length === 3 && s.messages.length === 1, "what came after the return");
    expect(s).toEqual({ events: [1, 4, 5], messages: [1] });
    expect(hub.memberFrames.filter((f) => f.t === "session_attach").at(-1)).toMatchObject({ agent: "tpm" });
    await ack(4);
    await ack(5);
    await hub.until(() => hub.eventSession(S)?.cursor === 5, "the cursor after the return");
  });

  // admits: integration: a laptop that slept through the handover frame reconnects and, by attaching what it last held, takes the session back from the cloud while both run
  it("never attaches a paused session on reconnect, and reads the roster to learn it is away", async () => {
    await startDaemon();
    await host();
    await subscribe(GLOB);
    await call({ op: "session_pause", session: S });
    const before = attaches();
    hub.drop();
    await hub.until(() => hub.hellos.length === 2, "the reconnect");
    hub.takeSession(S);
    hub.sendRaw(
      JSON.stringify({
        t: "roster",
        sessions: [{ session: S, runtime: "opencode", caller_session: null, state: "idle", attached_at: "2026-11-18T10:00:00.000Z", last_active_at: "2026-11-18T10:00:00.000Z" }],
      }),
    );
    await until(async () => (await stateOf()) === "away", "away from the roster");
    hub.drop();
    await hub.until(() => hub.hellos.length === 3, "a second reconnect");
    await stateOf();
    expect(attaches()).toBe(before);
  });

  // admits: integration: the laptop was off while the other owner acked; its log replay brings those events after the return, and delivering them repeats work the cloud did
  it("does not deliver replayed events the other owner acked after a restart while away", async () => {
    await startDaemon();
    await host();
    await subscribe(GLOB);
    await call({ op: "session_pause", session: S });
    hub.takeSession(S);
    await until(async () => (await stateOf()) === "away", "away");
    for (const close of closers.splice(0)) close();
    await bus?.stop();
    push(1);
    push(2);
    hub.ackAway(S, 1);
    await startDaemon();
    const s = await host();
    expect(await stateOf()).toBe("away");
    await call({ op: "session_resume", session: S });
    push(3);
    await until(() => s.events.length === 2, "the owed and the new event");
    expect(s.events).toEqual([2, 3]);
    await call({ op: "ack_all", ancestry: [process.pid], session_key: S });
    // The log also brings one the hub does not owe the session: it is neither delivered nor pending.
    const seq = hub.push(busEnvelope(4), { deliver: false });
    hub.sendRaw(JSON.stringify({ t: "event", seq, envelope: busEnvelope(4) }));
    await hub.until(() => hub.cursor() === seq, "the log ack");
    expect(await call({ op: "pending", ancestry: [process.pid], session_key: S })).toMatchObject({ events: [], more: 0 });
    expect(s.events).toEqual([2, 3]);
  });

  // admits: algorithmic: the hub's acks are cumulative and local acks are not; sending the highest acked id settles an event or message the session never handled, and the next owner never sees it
  it("sends the hub only the acks with nothing unhandled below them", async () => {
    await startDaemon();
    const s = await host();
    await subscribe(GLOB);
    for (const n of [1, 2, 3]) push(n);
    for (const n of [1, 2]) message(n);
    await until(() => s.events.length === 3 && s.messages.length === 2, "the deliveries");
    await ack(1);
    await ack(3);
    await call({ op: "channel_ack", session: S, c_seqs: [2] });
    // A later frame on the same socket: every ack sent before it has reached the hub.
    await subscribe("executor:*");
    expect(hub.eventSession(S)?.cursor).toBe(1);
    expect(hub.memberFrames.filter((f) => f.t === "channel_ack")).toEqual([]);
    await ack(2);
    await call({ op: "channel_ack", session: S, c_seqs: [1] });
    await hub.until(() => hub.memberFrames.some((f) => f.t === "channel_ack"), "the message ack");
    expect(hub.memberFrames.filter((f) => f.t === "event_ack").map((f) => f.seq)).toEqual([1, 3]);
    expect(hub.memberFrames.filter((f) => f.t === "channel_ack").map((f) => f.c_seq)).toEqual([2]);
  });

  // admits: integration: the mover failed or died, so nobody took the session; without a catch-up (or an end to the pause) it stays deaf
  it.each([
    ["a resume", {}],
    ["an abandoned pause", { pauseMaxMs: 300 }],
  ])("delivers what was held after %s", async (label, extra) => {
    await startDaemon(extra);
    const s = await host();
    await subscribe(GLOB);
    await call({ op: "session_pause", session: S });
    push(1);
    message(1);
    await until(() => logText.includes('"bus.channel_frame"'), "the held message");
    expect(s).toEqual({ events: [], messages: [] });
    if (label === "a resume") await call({ op: "session_resume", session: S });
    await until(() => s.events.length === 1 && s.messages.length === 1, "the held deliveries");
    expect(await stateOf()).toBe("local");
  });

  // admits: integration: the filter and the pattern set on the hub drift from the session's, so the next owner is woken by what the session excluded or unwatched
  it("keeps the hub's patterns and filter in step, starting each at the head once", async () => {
    await startDaemon();
    await host();
    await subscribe(GLOB);
    await subscribe("exclude:type=gh.check_suite");
    await subscribe("executor:*");
    await call({ op: "unwatch", ancestry: [process.pid], session_key: S, pattern: GLOB });
    await hub.until(() => hub.eventSession(S)?.patterns.join() === "executor:*", "the remaining pattern");
    const frames = hub.memberFrames.filter((f) => String(f.t).startsWith("event_")).map(({ session: _s, ...f }) => f);
    expect(frames).toEqual([
      { t: "event_subscribe", patterns: [GLOB], from_now: true },
      { t: "event_subscribe", patterns: [GLOB], exclude_types: ["gh.check_suite"] },
      { t: "event_subscribe", patterns: ["executor:*"], exclude_types: ["gh.check_suite"], from_now: true },
      { t: "event_unsubscribe", patterns: [GLOB] },
    ]);
  });

  // admits: integration: a session holding `--preset tpm` or `tpm-intake` (as expanded when it subscribed, or as expanded now) is synced to the hub with that preset without wasting a hub pattern slot on `host:notice:*`; prior expansions without `host:notice:*` and sessions muted with `!host:notice:*` mirror `host.notice` into `exclude_types` so hub handoff matches the local daemon
  it.each([
    ["tpm", "the current expansion", PRESETS.tpm, ["gh.check_suite", "gh.workflow_run"]],
    ["tpm", "the first earlier expansion", PRIOR_PRESETS.tpm[0]!, ["gh.check_suite", "gh.workflow_run", "host.notice"]],
    ["tpm", "the latest earlier expansion", PRIOR_PRESETS.tpm.at(-1)!, ["gh.check_suite", "gh.workflow_run", "host.notice"]],
    ["tpm-intake", "the current expansion", PRESETS["tpm-intake"], ["gh.check_suite", "gh.workflow_run"]],
    ["tpm-intake", "the latest earlier expansion", PRIOR_PRESETS["tpm-intake"].at(-1)!, ["gh.check_suite", "gh.workflow_run", "host.notice"]],
  ] as const)("syncs preset %s to the hub for %s, beside an --exclude it cannot apply", async (preset, _label, terms, excludeTypes) => {
    await startDaemon();
    await host();
    for (const term of terms) {
      await call({ op: "subscribe", ancestry: [process.pid], session_key: S, pattern: term, from_now: true });
    }
    await subscribe("exclude:facts.changed=delegate");
    await subscribe(GLOB);
    await hub.until(() => hub.eventSession(S)?.patterns.join() === GLOB, "the pattern");
    const frames = hub.memberFrames.filter((f) => f.t === "event_subscribe").map(({ session: _s, ...f }) => f);
    expect(frames.at(-1)).toEqual({
      t: "event_subscribe",
      patterns: [GLOB],
      preset,
      exclude_types: [...excludeTypes],
      from_now: true,
    });
  });

  // admits: integration: muting preset-included `host:notice:*` with `!host:notice:*` or `unwatch` locally must sync `host.notice` into hub `exclude_types` so a moved session stays quiet on host notices
  it("syncs host.notice into exclude_types on the hub when a preset session mutes !host:notice:*", async () => {
    await startDaemon();
    await host();
    for (const term of PRESETS.tpm) {
      await call({ op: "subscribe", ancestry: [process.pid], session_key: S, pattern: term, from_now: true });
    }
    await subscribe(GLOB);
    await call({ op: "subscribe", ancestry: [process.pid], session_key: S, pattern: "!host:notice:*", from_now: true });
    await hub.until(
      () =>
        hub.memberFrames.some(
          (f) => f.t === "event_subscribe" && Array.isArray(f.exclude_types) && f.exclude_types.includes("host.notice"),
        ),
      "the muted host.notice exclude_types frame",
    );
    const frames = hub.memberFrames.filter((f) => f.t === "event_subscribe").map(({ session: _s, ...f }) => f);
    expect(frames.at(-1)).toEqual({
      t: "event_subscribe",
      patterns: [GLOB],
      preset: "tpm",
      exclude_types: ["gh.check_suite", "gh.workflow_run", "host.notice"],
    });
  });

  // admits: integration: a preset-only session (`--preset tpm` with no extra subject) still mirrors `host:notice:*` to the hub, and narrowing `host:notice:*` to an explicit `host:notice:<topic>/<host>` subject does not add `host.notice` to `exclude_types`
  it("mirrors preset-only sessions and preserves narrowed host:notice subjects during hub sync", async () => {
    await startDaemon();
    await host();
    for (const term of PRESETS.tpm) {
      await call({ op: "subscribe", ancestry: [process.pid], session_key: S, pattern: term, from_now: true });
    }
    await hub.until(() => hub.eventSession(S)?.patterns.join() === "host:notice:*", "preset-only host:notice:* mirrored");
    await call({ op: "unwatch", ancestry: [process.pid], session_key: S, pattern: "host:notice:*" });
    await call({ op: "subscribe", ancestry: [process.pid], session_key: S, pattern: "host:notice:change/mini", from_now: true });
    await hub.until(() => hub.eventSession(S)?.patterns.join() === "host:notice:change/mini", "narrowed host:notice pattern");
    const frames = hub.memberFrames.filter((f) => f.t === "event_subscribe").map(({ session: _s, ...f }) => f);
    expect(frames.at(-1)).toEqual({
      t: "event_subscribe",
      patterns: ["host:notice:change/mini"],
      preset: "tpm",
      exclude_types: ["gh.check_suite", "gh.workflow_run"],
      from_now: true,
    });
  });

  // admits: boundary-io: the argv-to-socket path a mover runs: the state on stdout, and a slug it can tell "not on the bus" by
  it("pauses and resumes through the CLI", async () => {
    const run = (args: string[]) => sb.run(["bus", ...args], { env: { ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: hub.url }, timeoutMs: 20_000 });
    const absent = await run(["pause", "--channel-session", S]);
    expect([absent.status, absent.stdout]).toEqual([3, ""]);
    expect(absent.stderr).toContain("slug: bus-not-running");
    await startDaemon();
    expect((await run(["pause", "--channel-session", S])).stderr).toContain("slug: bus-channel-unbound");
    await host();
    expect((await run(["pause", "--channel-session", S])).stdout).toBe(`${S}\tpaused\n`);
    expect((await run(["status"])).stdout).toContain(`handoffs 1\n  ${S}\tpaused\n`);
    expect(JSON.parse((await run(["resume", "--channel-session", S, "--output", "json"])).stdout)).toEqual({ session: S, state: "local" });
  });
});
